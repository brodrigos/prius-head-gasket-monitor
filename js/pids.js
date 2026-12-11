// Leituras do vigia da junta do cabecote (Prius 2015, motor 2ZR-FXE).
//
// Modo 01 (dados atuais): liquido de arrefecimento e correcoes de mistura.
// Modo 06 (resultado dos monitores): total de falhas de combustao.
//
// decode recebe os bytes de dados (sem o 41 e sem o PID).

export var PIDS = [
  { pid: '05', key: 'coolant', bytes: 1, min: 40, max: 130, decimals: 0,
    decode: function (d) { return d[0] - 40; } },
  { pid: '06', key: 'stft',    bytes: 1, min: -25, max: 25,  decimals: 1,
    // byte 0..255 -> -100..+99.2 %
    decode: function (d) { return d[0] / 1.28 - 100; } },
  { pid: '08', key: 'ltft',    bytes: 1, min: -25, max: 25,  decimals: 1,
    decode: function (d) { return d[0] / 1.28 - 100; } }
];

// MID A1 = dados gerais do monitor de falhas (soma de todos os cilindros).
export var MISFIRE_MID = 'A1';

// Se A1 nao responder, o painel soma os cilindros: A2 a A5.
export var MISFIRE_FALLBACK = ['A2', 'A3', 'A4', 'A5'];

// TID 0C = falhas do ciclo de conducao atual.
// TID 0B = media dos ultimos 10 ciclos (troque com __obd.tid(0x0B)).
export var MISFIRE_TID = 0x0C;
