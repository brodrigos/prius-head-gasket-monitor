// prius_oled.ino
// ESP32 (WROOM-32) le a temperatura do liquido de arrefecimento do Prius pelo
// adaptador Carista (Bluetooth Low Energy) e mostra no OLED I2C.
//
// Placa no Arduino IDE: "ESP32 Dev Module"
// Pacote: "esp32 by Espressif Systems" (versao 2.0.x ou 3.x)
// Bibliotecas (Gerenciador de Bibliotecas): "Adafruit SSD1306",
// "Adafruit GFX Library" e "Adafruit BusIO". O Bluetooth ja vem no pacote esp32.
//
// Ligacao do OLED (4 pinos: GND VDD SCK SDA):
//   GND -> GND do ESP32
//   VDD -> 3V3 do ESP32
//   SDA -> GPIO21
//   SCK -> GPIO22   (SCK e o mesmo pino que SCL)
//
// Antes de ligar: o app Carista fechado, o Carista nao pareado em
// Ajustes > Bluetooth e o iPhone longe do adaptador. Ignicao ligada
// (no Prius, pedale o freio ate aparecer READY).
//
// O que o codigo faz (mesma sequencia do painel que funcionou no carro):
//   1. Procura o aparelho "Carista" por Bluetooth.
//   2. Conecta no servico FFF0 (aviso em FFF1, escrita em FFF2).
//   3. Manda ATZ, ATE0, ATL0, ATS0, ATI, ATSP0 e 0100 ate o carro responder.
//   4. Le o PID 0105 (temperatura) sem parar e mostra no OLED.
//
// Tecla de atalho: se o OLED nao mostrar nada, abra o Monitor Serial (115200)
// para ver o log das mensagens.

#include <Wire.h>
#include <Arduino.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <BLEDevice.h>
#include <BLEScan.h>
#include <BLEClient.h>
#include <BLEUtils.h>

// ---------------- OLED ----------------
#define OLED_ADDR 0x3C
#define OLED_W 128
#define OLED_H 64 // 128x64. Se o seu for 128x32, o layout precisa de ajuste
#define PIN_SDA 21
#define PIN_SCL 22

Adafruit_SSD1306 tela(OLED_W, OLED_H, &Wire, -1);

// ---------------- Carista (perfil serial FFF0) ----------------
#define UUID_SERVICO "0000fff0-0000-1000-8000-00805f9b34fb"
#define UUID_AVISO "0000fff1-0000-1000-8000-00805f9b34fb"
#define UUID_ESCRITA "0000fff2-0000-1000-8000-00805f9b34fb"

BLEClient *cliente = nullptr;
BLERemoteCharacteristic *chAviso = nullptr;
BLERemoteCharacteristic *chEscrita = nullptr;
BLEAdvertisedDevice *achado = nullptr;

// Texto que chega do adaptador. O aviso roda em outra tarefa do ESP32,
// por isso a copia protegida.
portMUX_TYPE muxRx = portMUX_INITIALIZER_UNLOCKED;
String rx = "";
volatile unsigned long rxUltimoMs = 0;

// ---------------- estado da tela ----------------
String linhaStatus = "Ligando...";
int tempC = 0;
bool tempValida = false;
int errosSeguidos = 0;

/* ---------------- tela ---------------- */

void desenharTela() {
  bool quente = tempValida && tempC >= 95;
  bool fervendo = tempValida && tempC >= 100;
  bool piscar = false;
  bool invertido = false;

  if (fervendo) {
    invertido = true;
    piscar = ((millis() / 250) % 2) == 1;
  } else if (quente) {
    piscar = ((millis() / 500) % 2) == 1;
  }

  tela.clearDisplay();
  if (invertido) tela.fillScreen(SSD1306_WHITE);
  tela.setTextColor(invertido ? SSD1306_BLACK : SSD1306_WHITE);

  // linha de cima: status e a unidade
  tela.setTextSize(1);
  tela.setCursor(0, 0);
  tela.print(linhaStatus);
  tela.setCursor(OLED_W - 13, 0);
  tela.print((char)247); // simbolo de grau
  tela.print("C");

  // numero grande no centro
  if (!piscar) {
    String s = tempValida ? String(tempC) : String("--");
    tela.setTextSize(5);
    int16_t x1, y1;
    uint16_t w, h;
    tela.getTextBounds(s, 0, 0, &x1, &y1, &w, &h);
    tela.setCursor((OLED_W - (int)w) / 2 - x1, 20);
    tela.print(s);
  }

  tela.display();
}

void mostrarStatus(const String &texto) {
  linhaStatus = texto;
  desenharTela();
  Serial.println(texto);
}

/* ---------------- Bluetooth ---------------- */

// Chamado quando o adaptador manda dados (notificacao do FFF1).
void aoReceber(BLERemoteCharacteristic *c, uint8_t *dados, size_t tam, bool isNotify) {
  portENTER_CRITICAL(&muxRx);
  for (size_t i = 0; i < tam; i++) {
    char ch = (char)dados[i];
    if ((ch >= 32 && ch < 127) || ch == '\r' || ch == '\n' || ch == '>') rx += ch;
  }
  rxUltimoMs = millis();
  portEXIT_CRITICAL(&muxRx);
}

String copiarRx() {
  portENTER_CRITICAL(&muxRx);
  String s = rx;
  portEXIT_CRITICAL(&muxRx);
  return s;
}

void limparRx() {
  portENTER_CRITICAL(&muxRx);
  rx = "";
  rxUltimoMs = 0;
  portEXIT_CRITICAL(&muxRx);
}

// Escreve o comando em pedacos de 18 bytes, com o '\r' no fim do ultimo.
// Usa escrita com resposta quando a caracteristica aceita; senao, sem resposta.
void enviarLinha(const String &cmd) {
  bool comResposta = chEscrita && chEscrita->canWrite();

  for (size_t pos = 0; pos < cmd.length(); pos += 18) {
    String parte = cmd.substring(pos, pos + 18);
    if (pos + 18 >= cmd.length()) parte += '\r';
    uint8_t *p = (uint8_t *)parte.c_str();
    size_t n = parte.length();
    chEscrita->writeValue(p, n, comResposta);
    delay(10);
  }
}

// Manda um comando e espera a resposta. Fecha no '>' ou quando o silencio
// passa de 1,2 s (igual ao painel). Devolve o texto da resposta.
String trocar(const String &cmd, unsigned long timeoutMs) {
  if (!cliente || !cliente->isConnected() || !chEscrita) return "";

  limparRx();
  enviarLinha(cmd);

  unsigned long t0 = millis();
  while (millis() - t0 < timeoutMs) {
    if (!cliente || !cliente->isConnected()) break;
    String s = copiarRx();
    int p = s.indexOf('>');
    if (p >= 0) return s.substring(0, p);
    unsigned long ultimo = rxUltimoMs;
    if (s.length() > 0 && ultimo && (millis() - ultimo) > 1200) return s;
    delay(10);
  }
  return copiarRx();
}

// Procura o aparelho "Carista" (ou qualquer um com servico serial FFF0).
// O pacote esp32 2.x entrega o aparelho por valor; o 3.x entrega por ponteiro.
class AoAchar : public BLEAdvertisedDeviceCallbacks {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  void onResult(BLEAdvertisedDevice *p) override {
    if (achado || !p) return;
    BLEAdvertisedDevice dev = *p;
#else
  void onResult(BLEAdvertisedDevice dev) override {
    if (achado) return;
#endif

    String nome = String(dev.getName().c_str());
    nome.toUpperCase();
    bool ehCarista = nome.indexOf("CARISTA") >= 0;

    bool temServico = false;
    if (dev.haveServiceUUID()) {
      BLEUUID u = dev.getServiceUUID();
      temServico = u.equals(BLEUUID("0000fff0-0000-1000-8000-00805f9b34fb")) ||
                   u.equals(BLEUUID("0000ffe0-0000-1000-8000-00805f9b34fb")) ||
                   u.equals(BLEUUID("000018f0-0000-1000-8000-00805f9b34fb"));
    }

    if (ehCarista || temServico) achado = new BLEAdvertisedDevice(dev);
  }
};

bool conectarCarista() {
  mostrarStatus("Procurando Carista...");

  achado = nullptr;
  BLEScan *scan = BLEDevice::getScan();
  scan->setAdvertisedDeviceCallbacks(new AoAchar());
  scan->setActiveScan(true);
  scan->setInterval(100);
  scan->setWindow(80);
  scan->start(6);
  scan->stop();
  scan->clearResults();

  if (!achado) {
    mostrarStatus("Carista nao achado");
    delay(1500);
    return false;
  }

  Serial.printf("Achei: %s\n", achado->getName().c_str());
  mostrarStatus("Conectando...");

  cliente = BLEDevice::createClient();
  if (!cliente->connect(achado)) {
    mostrarStatus("Falha ao conectar");
    delete cliente;
    cliente = nullptr;
    delay(1500);
    return false;
  }

  BLERemoteService *svc = cliente->getService(BLEUUID(UUID_SERVICO));
  if (!svc) {
    mostrarStatus("Servico FFF0 nao");
    cliente->disconnect();
    return false;
  }

  chAviso = svc->getCharacteristic(BLEUUID(UUID_AVISO));
  chEscrita = svc->getCharacteristic(BLEUUID(UUID_ESCRITA));
  if (!chAviso || !chEscrita) {
    mostrarStatus("Char FFF1/FFF2 nao");
    cliente->disconnect();
    return false;
  }

  chAviso->registerForNotify(aoReceber);
  delay(200);
  Serial.println("Conectado. Ligando o ELM327...");
  return true;
}

// Junta as linhas hexadecimais da resposta e procura "41 <pid> <dados>".
// Devolve quantos bytes de dado achou, ou -1.
int parsePid(const String &resposta, uint8_t pid, uint8_t *saida, int maxSaida) {
  String up = resposta;
  up.toUpperCase();

  if (up.indexOf("NODATA") >= 0 || up.indexOf("NO DATA") >= 0 ||
      up.indexOf("UNABLE") >= 0 || up.indexOf("CANERROR") >= 0 ||
      up.indexOf("BUSINIT") >= 0 || up.indexOf("BUFFERFULL") >= 0 ||
      up.indexOf("ERROR") >= 0 || up.indexOf("STOPPED") >= 0 ||
      up.indexOf('?') >= 0) {
    return -1;
  }

  uint8_t bytes[64];
  int nb = 0;

  up.replace("\r", "\n");
  int inicio = 0;
  while (inicio < (int)up.length()) {
    int fim = up.indexOf('\n', inicio);
    if (fim < 0) fim = up.length();
    String linha = up.substring(inicio, fim);
    inicio = fim + 1;
    linha.trim();
    if (linha.length() == 0) continue;

    // "0: 41 05 6E" -> tira o "0:"
    int doisPontos = linha.indexOf(':');
    if (doisPontos > 0 && doisPontos <= 3) linha = linha.substring(doisPontos + 1);

    String hex = "";
    bool valida = true;
    for (int k = 0; k < (int)linha.length(); k++) {
      char c = linha[k];
      if (c == ' ') continue;
      if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F')) hex += c;
      else { valida = false; break; }
    }
    if (!valida || hex.length() < 2) continue;
    if (hex.length() % 2) hex.remove(hex.length() - 1);

    for (int k = 0; k + 1 < (int)hex.length() && nb < 64; k += 2) {
      bytes[nb++] = (uint8_t)strtol(hex.substring(k, k + 2).c_str(), nullptr, 16);
    }
  }

  for (int s = 0; s + 2 < nb; s++) {
    if (bytes[s] == 0x41 && bytes[s + 1] == pid) {
      int m = nb - (s + 2);
      if (m > maxSaida) m = maxSaida;
      for (int k = 0; k < m; k++) saida[k] = bytes[s + 2 + k];
      return m;
    }
  }
  return -1;
}

// Sequencia do painel: ATZ, ATE0, ATL0, ATS0, ATI, ATSP0 e 0100 ate 3 vezes.
bool ligarAdaptador() {
  mostrarStatus("Ligando ELM327...");

  String r = trocar("ATZ", 6000);
  Serial.println("ATZ -> " + r);
  delay(1600); // o reset leva um tempo

  // Depois do reset, garante o aviso de novo.
  chAviso->registerForNotify(aoReceber);
  delay(200);

  const char *ats[] = {"ATE0", "ATL0", "ATS0", "ATI", "ATSP0"};
  for (int i = 0; i < 5; i++) {
    r = trocar(ats[i], 3000);
    Serial.println(String(ats[i]) + " -> " + r);
  }

  uint8_t d[8];
  bool ok = false;
  for (int t = 0; t < 3 && !ok; t++) {
    r = trocar("0100", 12000);
    Serial.println("0100 -> " + r);
    ok = parsePid(r, 0x00, d, 8) >= 4;
    if (!ok) delay(1000);
  }

  if (!ok) {
    mostrarStatus("Carro nao respondeu");
    return false;
  }

  r = trocar("ATDPN", 2000);
  Serial.println("ATDPN -> " + r);
  mostrarStatus("Carista ok");
  return true;
}

/* ---------------- Arduino ---------------- */

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\nPrius OLED: iniciando");

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);

  if (!tela.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("OLED nao respondeu no endereco 0x3C");
    for (;;) delay(1000);
  }
  tela.clearDisplay();
  tela.display();

  BLEDevice::init("PriusTemp");
  mostrarStatus("Procurando Carista...");
}

void loop() {
  // Sem conexao: (re)conecta e liga o adaptador.
  if (!cliente || !cliente->isConnected()) {
    if (cliente) {
      cliente->disconnect();
      delete cliente;
    }
    cliente = nullptr;
    chAviso = nullptr;
    chEscrita = nullptr;
    tempValida = false;
    errosSeguidos = 0;

    if (!conectarCarista()) {
      delay(1000);
      return;
    }
    if (!ligarAdaptador()) {
      delay(3000);
      return;
    }
  }

  // Leitura da temperatura: PID 0105, valor = primeiro byte - 40.
  String r = trocar("0105", 2000);
  uint8_t d[8];
  int n = parsePid(r, 0x05, d, 8);

  if (n >= 1) {
    tempC = (int)d[0] - 40;
    tempValida = true;
    errosSeguidos = 0;
    linhaStatus = "Carista ok";
  } else {
    errosSeguidos++;
    Serial.println("0105 sem dado: " + r);
    if (errosSeguidos >= 3) {
      tempValida = false;
      linhaStatus = "sem resposta";
    }
  }

  desenharTela();
  delay(200);
}
