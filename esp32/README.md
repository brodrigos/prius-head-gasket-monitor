# Painel OLED no ESP32 (sem internet, sem iPhone)

O ESP32 conecta no Carista por Bluetooth Low Energy e mostra a temperatura do
líquido de arrefecimento (PID 0105) num OLED I2C. Não precisa de celular nem
de internet.

Arquivo: `prius_oled/prius_oled.ino`

## Material

- ESP32 WROOM-32 (o de 30 pinos, com USB-C) — o mesmo da foto.
- OLED I2C de 4 pinos: GND, VDD, SCK, SDA (SSD1306, 128x64, endereço 0x3C).
- 4 jumpers fêmea-fêmea.

## Ligação

| OLED | ESP32 |
| ---- | ----- |
| GND  | GND   |
| VDD  | 3V3   |
| SDA  | GPIO 21 |
| SCK  | GPIO 22 |

No código, os pinos são `PIN_SDA 21` e `PIN_SCL 22`. Se usar outros pinos,
troque essas duas linhas. Não use TX/RX (GPIO 1 e 3): o USB usa esses pinos
para o Monitor Serial.

## Arduino IDE

1. Placa: **ESP32 Dev Module**.
2. Placa (pacote): "esp32 by Espressif Systems". O código tem ajuste para as
   versões 2.x e 3.x do pacote.
3. Bibliotecas: **Adafruit SSD1306**, **Adafruit GFX Library** e
   **Adafruit BusIO**.
4. Abra `prius_oled/prius_oled.ino`, compile e envie.
5. Monitor Serial em 115200 mostra o que o adaptador responde.

## Como usar no carro

1. Feche o app Carista no celular e afaste o celular do adaptador.
2. O Carista não pode estar pareado em Ajustes > Bluetooth.
3. Ligue a ignição (no Prius, pedale o freio até aparecer READY).
4. Ligue o ESP32. A tela mostra "Procurando Carista...", depois
   "Ligando ELM327..." e então a temperatura.

## O que a tela mostra

- Linha de cima: status ("Carista ok", "sem resposta", "Procurando Carista...")
  e a unidade °C.
- Número grande: temperatura do líquido em graus Celsius.
- 95 °C ou mais: o número pisca.
- 100 °C ou mais: a tela inverte (fundo claro) e pisca mais rápido.
- Sem leitura: `--`.

## Limites

- Só a temperatura. As misturas e as falhas ficam para depois.
- Se o OLED não mostrar nada, confira o endereço (0x3C) e a ligação I2C.
  Se aparecer lixo na tela, o display pode ser SH1106 em vez de SSD1306.
- O código foi compilado, mas não foi testado em carro nem no seu hardware.
