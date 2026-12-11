# Vigia da junta — Prius 2015

Painel OBD2 de tela cheia para iPhone, para acompanhar o motor depois de aplicar
selante de junta de cabeçote (tipo Blue Devil) em um Toyota Prius 2015 (motor
2ZR-FXE).

Roda no navegador **Bluefy** (Web Bluetooth no iOS 11 ou mais novo) e conversa
com o adaptador **Carista** por BLE. Não precisa de app nativo, de Mac nem de
Xcode. Serve para iPhone 6 com iOS 12.

## O que mostra

Uma tela só, pensada para o telefone na horizontal:

- **Temperatura do líquido de arrefecimento** (PID `05`) em tamanho grande. É a
  leitura principal.
- **Mistura curto prazo** (PID `06`) e **longo prazo** (PID `08`), em %.
- **Falhas de combustão** (modo `06`, MID `A1`, TID `0C`): total do ciclo de
  condução atual.
- **Faixa de alerta** no rodapé, com até dois avisos por vez.

Os números usam a fonte de sete segmentos DSEG7, no estilo do painel do carro.

## Limites de alerta

| Leitura | Amarelo | Vermelho |
| --- | --- | --- |
| Líquido de arrefecimento | 95 °C | 100 °C |
| Mistura (qualquer lado) | ±10 % | ±20 % |
| Falhas de combustão | 10 contas | 40 contas |

Mais duas regras:

- **Queda de 8 °C ou mais** em uma leitura vira aviso. É o sinal típico de bolha
  de ar ou de perda de líquido.
- Abaixo de **60 °C** o número fica azul (motor frio ou sensor aberto).

Os limites ficam em `LIMITS`, no topo de `js/app.js`.

## Requisitos

- iPhone com iOS 11 ou mais novo (testado no iPhone 6, iOS 12.5.7).
- Navegador Bluefy (Web Bluetooth). Safari do iOS não tem Web Bluetooth.
- Adaptador OBD2 com BLE: Carista OBD2 ou Carista EVO.
- A página precisa estar em **HTTPS**. GitHub Pages serve.

## Como usar

1. Publique esta pasta em um endereço HTTPS (GitHub Pages, por exemplo).
2. Abra o endereço no Bluefy.
3. Ligue a ignição do carro (posição READY).
4. Toque em **Conectar Carista** e escolha o adaptador na lista.
5. Vire o telefone para a horizontal.

Importante:

- **Não pareie** o adaptador em Ajustes > Bluetooth. A conexão GATT é feita
  dentro da página. Se ele estiver pareado, apague o pareamento.
- Deixe **Ajustes > Tela e Brilho > Bloqueio Automático** em **Nunca**.
- O botão **Modo demonstração** mostra a tela com valores simulados, sem carro.

## Ajuste no carro

Abra o painel `log` e depois o console do Web Inspector:

```js
__obd.probe('A1')      // mostra a resposta crua do modo 06 para um MID
__obd.tid(0x0B)        // passa a usar a media dos ultimos 10 ciclos
__obd.misfireMid('A2') // le outro MID como total de falhas
__obd.values           // leituras atuais
__obd.render()         // redesenha a tela
```

Se o carro não responder ao MID `A1`, o painel passa sozinho a somar os
cilindros (`A2` a `A5`) e escreve isso no log.

## PIDs usados

| O quê | Modo | PID / MID | Bytes | Fórmula |
| --- | --- | --- | --- | --- |
| Líquido de arrefecimento | 01 | `05` | 1 | byte − 40 |
| Mistura curto prazo | 01 | `06` | 1 | byte / 1,28 − 100 |
| Mistura longo prazo | 01 | `08` | 1 | byte / 1,28 − 100 |
| Falhas de combustão | 06 | MID `A1`, TID `0C` | 2 | contagem (UAS 0x24) |

Header CAN: `7E0` (módulo do motor).

## Estrutura

```
index.html                  tela do painel
css/style.css               layout deitado e em pé
js/app.js                   leitura em ciclo, desenho e alertas
js/pids.js                  PIDs e MIDs
js/elm327.js                BLE (GATT) e protocolo ELM327
fonts/DSEG7Classic-Bold.woff  fonte de sete segmentos (OFL)
```

## O que ainda falta testar

- Conexão BLE com o Carista dentro do carro.
- Resposta do modo `06` no Prius (MID e TID podem precisar de ajuste).

O resto foi conferido em navegador, com dados simulados.

## Aviso

Este painel é um auxiliar de leitura. Ele não substitui o diagnóstico de uma
oficina nem o teste de vazamento de combustão no reservatório.

## Licença

Código sob a licença MIT (veja `LICENSE`). A fonte DSEG7 Classic é de keshikan
(https://github.com/keshikan/DSEG) e usa a licença SIL Open Font License.
