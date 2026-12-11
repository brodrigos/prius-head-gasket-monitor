// Painel de vigia da junta do cabecote no Prius 2015 (tela deitada).
// Mostra a temperatura do liquido em tamanho grande, as correcoes de mistura
// (PIDs 06 e 08) e o total de falhas de combustao (modo 06, MID A1).

import { PIDS, MISFIRE_MID, MISFIRE_FALLBACK, MISFIRE_TID } from './pids.js?v=12';
import { Elm327, isWebBluetoothAvailable, requestDevice, rememberDevice, lastDeviceInfo, forgetDevice, rememberedDevice, parsePayload } from './elm327.js?v=11';

var HEADER = '7E0';   // modulo do motor

var LIMITS = {
  coolant: { hot: 100, warn: 95, cool: 60, drop: 8 },
  trim:    { alarm: 20, warn: 10 },
  misfire: { alarm: 40, warn: 10, scale: 40 }
};

var PIDS_BY_KEY = {};
PIDS.forEach(function (p) { PIDS_BY_KEY[p.key] = p; });

var state = {
  elm: null,
  running: false,
  demo: false,
  tid: MISFIRE_TID,
  misfireMid: MISFIRE_MID,
  misfireByCyl: false,   // true quando o carro nao responde ao MID A1
  supported: null,       // { '05': true, '08': false } lido do PID 0100
  cycles: 0,
  updates: 0,
  logLines: 0,
  drop: null             // { value: 12, at: Date.now() }
};

var values = { coolant: null, stft: null, ltft: null, misfire: null };

var demoTimer = null;

var ui = {
  dot: document.getElementById('connDot'),
  status: document.getElementById('statusText'),
  protocol: document.getElementById('protocol'),
  fps: document.getElementById('fps'),
  overlay: document.getElementById('overlay'),
  overlayMsg: document.getElementById('overlayMsg'),
  hint: document.getElementById('hint'),
  btnConnect: document.getElementById('btnConnect'),
  btnLast: document.getElementById('btnLast'),
  btnAll: document.getElementById('btnAll'),
  btnDemo: document.getElementById('btnDemo'),
  btnLog: document.getElementById('btnLog'),
  btnCloseLog: document.getElementById('btnCloseLog'),
  logPanel: document.getElementById('logPanel'),
  log: document.getElementById('log'),
  tempCard: document.getElementById('tempCard'),
  zone: document.getElementById('zone'),
  alertOk: document.getElementById('alertOk'),
  alertList: document.getElementById('alertList'),
  coolant: document.getElementById('coolant'),
  coolantBar: document.getElementById('coolantBar'),
  stft: document.getElementById('stft'),
  stftBar: document.getElementById('stftBar'),
  ltft: document.getElementById('ltft'),
  ltftBar: document.getElementById('ltftBar'),
  misfire: document.getElementById('misfire'),
  misfireBar: document.getElementById('misfireBar')
};

/* ---------------- status e log ---------------- */

function setStatus(kind, text) {
  ui.dot.className = 'dot ' + kind;
  ui.status.textContent = text;
}

function log(dir, text) {
  var line = document.createElement('span');
  if (dir === '>') line.className = 'cmd';
  else if (dir === 'err') line.className = 'err';

  var stamp = new Date();
  var hh = ('0' + stamp.getHours()).slice(-2);
  var mm = ('0' + stamp.getMinutes()).slice(-2);
  var ss = ('0' + stamp.getSeconds()).slice(-2);

  line.textContent = hh + ':' + mm + ':' + ss + ' ' + (dir ? dir + ' ' : '') + text + '\n';
  ui.log.appendChild(line);

  state.logLines += 1;
  if (state.logLines > 220) {
    ui.log.removeChild(ui.log.firstChild);
    state.logLines -= 1;
  }
  ui.log.scrollTop = ui.log.scrollHeight;
}

function clamp(n) {
  return Math.max(0, Math.min(100, n));
}

/* ---------------- temperatura ---------------- */

function drawCoolant() {
  var def = PIDS_BY_KEY.coolant;
  var v = values.coolant;

  if (v === null) {
    ui.coolant.textContent = '--';
    ui.tempCard.className = 'temp state-ok';
    ui.coolantBar.style.width = '0%';
    return;
  }

  ui.coolant.textContent = String(Math.round(v));
  ui.coolantBar.style.width = clamp((v - def.min) / (def.max - def.min) * 100) + '%';

  if (v >= LIMITS.coolant.hot) ui.tempCard.className = 'temp state-hot';
  else if (v >= LIMITS.coolant.warn) ui.tempCard.className = 'temp state-warm';
  else if (v < LIMITS.coolant.cool) ui.tempCard.className = 'temp state-cool';
  else ui.tempCard.className = 'temp state-ok';
}

// Faixa verde da zona normal (88 a 92 graus) dentro da escala do PID.
function drawZone() {
  var def = PIDS_BY_KEY.coolant;
  var span = def.max - def.min;
  var left = clamp((88 - def.min) / span * 100);
  var width = clamp((92 - 88) / span * 100);
  ui.zone.style.left = left + '%';
  ui.zone.style.width = Math.max(1.5, width) + '%';
}

/* ---------------- mistura e falhas ---------------- */

// Correcao de mistura: barra cresce do centro para os dois lados.
// unsupported: o carro respondeu que nao informa este PID.
function drawTrim(el, bar, v, unsupported) {
  if (v === null) {
    el.textContent = unsupported ? 'n/s' : '--';
    el.className = 'v';
    bar.style.width = '0%';
    bar.style.marginLeft = '50%';
    return;
  }

  el.textContent = v.toFixed(1);

  var abs = Math.abs(v);
  el.className = 'v' + (abs >= LIMITS.trim.alarm ? ' hot' : (abs >= LIMITS.trim.warn ? ' warm' : ''));

  var pct = Math.min(50, abs / LIMITS.trim.alarm * 50);
  bar.style.width = pct + '%';
  bar.style.marginLeft = (v < 0 ? 50 - pct : 50) + '%';
  bar.style.background = abs >= LIMITS.trim.alarm ? '#ff4d5e'
    : (abs >= LIMITS.trim.warn ? '#ffb020' : '#2ee6a8');
}

function drawMisfire() {
  var v = values.misfire;

  if (v === null) {
    ui.misfire.textContent = '--';
    ui.misfire.className = 'v';
    ui.misfireBar.style.width = '0%';
    ui.misfireBar.style.background = '#2ee6a8';
    return;
  }

  ui.misfire.textContent = String(v);

  if (v >= LIMITS.misfire.alarm) ui.misfire.className = 'v hot';
  else if (v >= LIMITS.misfire.warn) ui.misfire.className = 'v warm';
  else ui.misfire.className = 'v';

  ui.misfireBar.style.width = clamp(v / LIMITS.misfire.scale * 100) + '%';
  ui.misfireBar.style.background = v >= LIMITS.misfire.alarm ? '#ff4d5e'
    : (v >= LIMITS.misfire.warn ? '#ffb020' : '#2ee6a8');
}

/* ---------------- alertas na tela ---------------- */

function currentAlerts() {
  var out = [];
  var c = values.coolant;

  if (c !== null) {
    if (c >= LIMITS.coolant.hot) {
      out.push({ level: 'hot', text: 'Líquido a ' + Math.round(c) + ' °C. Encoste e desligue o motor.' });
    } else if (c >= LIMITS.coolant.warn) {
      out.push({ level: 'warm', text: 'Líquido a ' + Math.round(c) + ' °C. Acima do normal (88 a 92 °C).' });
    }
  }

  if (state.drop && Date.now() - state.drop.at < 60000) {
    out.push({ level: 'warm', text: 'Queda de ' + Math.round(state.drop.value) + ' °C de uma vez. Pode ser bolha de ar ou perda de líquido.' });
  }

  if (values.misfire !== null && values.misfire >= LIMITS.misfire.warn) {
    out.push({
      level: values.misfire >= LIMITS.misfire.alarm ? 'hot' : 'warm',
      text: 'Falhas de combustão: ' + values.misfire + ' contadas pelo carro (histórico). Confira a frio.'
    });
  }

  if (values.stft !== null && Math.abs(values.stft) >= LIMITS.trim.warn) {
    out.push({
      level: Math.abs(values.stft) >= LIMITS.trim.alarm ? 'hot' : 'warm',
      text: 'Mistura curto prazo em ' + values.stft.toFixed(1) + ' %.'
    });
  }

  if (values.ltft !== null && Math.abs(values.ltft) >= LIMITS.trim.warn) {
    out.push({
      level: Math.abs(values.ltft) >= LIMITS.trim.alarm ? 'hot' : 'warm',
      text: 'Mistura longo prazo em ' + values.ltft.toFixed(1) + ' %.'
    });
  }

  return out.slice(0, 2);
}

function drawAlerts() {
  var list = currentAlerts();

  ui.alertOk.className = list.length ? 'alert ok hidden' : 'alert ok';

  while (ui.alertList.firstChild) ui.alertList.removeChild(ui.alertList.firstChild);

  list.forEach(function (item) {
    var line = document.createElement('p');
    line.className = 'alert ' + item.level;
    line.textContent = item.text;
    ui.alertList.appendChild(line);
  });
}

/* ---------------- desenho completo ---------------- */

function render() {
  var sup = state.supported || {};
  drawCoolant();
  drawTrim(ui.stft, ui.stftBar, values.stft, sup['06'] === false);
  drawTrim(ui.ltft, ui.ltftBar, values.ltft, sup['08'] === false);
  drawMisfire();
  drawAlerts();
}

/* ---------------- ciclo de leitura ---------------- */

// Total de falhas: MID A1. Se o carro nao responder, soma os cilindros.
function readMisfire(el) {
  if (!state.misfireByCyl) {
    return el.readMode06(HEADER, state.misfireMid, state.tid, 3000).then(function (v) {
      if (v !== null) return v;
      state.misfireByCyl = true;
      log('info', 'MID ' + state.misfireMid + ' sem resposta. Soma dos cilindros a partir de agora.');
      return readMisfire(el);
    }, function () { return null; });
  }

  var total = 0;
  var any = false;
  var chain = Promise.resolve();

  MISFIRE_FALLBACK.forEach(function (mid) {
    chain = chain.then(function () {
      return el.readMode06(HEADER, mid, state.tid, 2500).then(function (n) {
        if (n !== null) { total += n; any = true; }
      }, function () {});
    });
  });

  return chain.then(function () { return any ? total : null; });
}

// Texto curto de uma resposta, para o log.
function clean(rx) {
  var text = String(rx || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text || 'nada';
}

// PIDs que o carro informa, lidos da mascara do PID 0100.
function readSupported(el) {
  return el.readExt(HEADER, 0x01, '00', 5000).then(function (bytes) {
    if (!bytes || bytes.length < 4) return;

    var map = {};
    PIDS.forEach(function (def) {
      var n = parseInt(def.pid, 16);
      map[def.pid] = (bytes[(n - 1) >> 3] & (0x80 >> ((n - 1) & 7))) !== 0;
    });

    state.supported = map;

    var names = PIDS.map(function (def) {
      return def.key + (map[def.pid] ? ' sim' : ' não');
    });
    log('info', 'O carro informa: ' + names.join(', ') + '.');
    render();
  }, function () {});
}

// Le um PID e registra a resposta crua no log durante os primeiros ciclos.
// No PID 08 (mistura longa) tenta uma segunda vez com espera maior.
function readOne(el, def) {
  var first = state.cycles < 2;
  var ms = first ? 4500 : 2200;

  return el.setHeader(HEADER).then(function () {
    return el.send('01' + def.pid, ms);
  }).then(function (rx) {
    if (first) log('info', '01' + def.pid + ' -> ' + clean(rx));
    var bytes = parsePayload(rx, 0x01, def.pid);
    if (bytes || def.pid !== '08' || state.cycles > 2) return bytes;

    return el.send('01' + def.pid, 5000).then(function (rx2) {
      log('info', '01' + def.pid + ' (2ª tentativa) -> ' + clean(rx2));
      return parsePayload(rx2, 0x01, def.pid);
    });
  });
}

function poll(el) {
  if (!state.running || state.elm !== el) return;

  var alive = function () {
    return state.running && state.elm === el;
  };

  var chain = Promise.resolve();

  PIDS.forEach(function (def) {
    chain = chain.then(function () {
      if (!alive()) return;
      if (state.supported && state.supported[def.pid] === false) return;

      return readOne(el, def).then(function (bytes) {
        if (!bytes || bytes.length < def.bytes) return;
        var v = def.decode(bytes);

        if (def.key === 'coolant') {
          var old = values.coolant;
          if (old !== null && old - v >= LIMITS.coolant.drop) {
            state.drop = { value: old - v, at: Date.now() };
          }
        }
        values[def.key] = v;
      }, function () {});
    });
  });

  chain = chain.then(function () {
    if (!alive()) return;
    if (state.cycles === 0) return readSupported(el);
  });

  chain = chain.then(function () {
    if (!alive()) return;
    return readMisfire(el).then(function (v) {
      if (v !== null) values.misfire = v;
    }, function () {});
  });

  chain.then(function () {
    if (!alive()) return;

    state.updates += 1;
    state.cycles += 1;
    render();

    setTimeout(function () { poll(el); }, 40);
  });
}

/* ---------------- conexao ---------------- */

function startSession(el, label) {
  state.elm = el;
  state.running = true;
  state.cycles = 0;
  ui.overlay.className = 'hidden';
  setStatus('live', label);
  ui.protocol.textContent = el.protocol || 'auto';
  log('info', 'Vigia: arrefecimento, mistura e falhas (modo 06, MID ' + state.misfireMid + ').');
  log('info', 'O modo 06 mostra contagens guardadas pelo carro, não uma falha agora.');
  poll(el);
}

function showOverlay(message, buttonLabel) {
  ui.overlayMsg.innerHTML = message;
  ui.btnConnect.textContent = buttonLabel || 'Conectar Carista';
  ui.overlay.className = '';
}

function clearValues() {
  values.coolant = null;
  values.stft = null;
  values.ltft = null;
  values.misfire = null;
  state.drop = null;
  render();
}

// Texto de ajuda conforme o erro que o navegador devolveu.
function hintFor(err) {
  var name = err && err.name ? String(err.name) : '';
  var msg = String(err && err.message ? err.message : err).toLowerCase();

  if (name === 'NotFoundError') {
    return 'O navegador não achou nenhum adaptador. Ligue o Bluetooth do iPhone e tente de novo.';
  }
  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return 'O iPhone bloqueou o Bluetooth para este navegador. Abra Ajustes > Bluefy e ligue o Bluetooth.';
  }
  if (name === 'NotSupportedError') {
    return 'Este navegador não tem Web Bluetooth. Abra a página no Bluefy.';
  }
  if (name === 'NetworkError') {
    return 'A conexão caiu no meio. Aproxime o telefone do adaptador e tente de novo.';
  }
  if (msg.indexOf('cancel') >= 0) {
    return 'A lista fechou sem escolha. Toque em Tentar de novo e escolha o Carista na lista.';
  }
  return 'Se a lista de aparelhos abriu e você não escolheu nenhum, toque em Tentar de novo. ' +
         'Se não abriu, confira: Bluetooth do iPhone ligado, ignição ligada, e o adaptador não pareado em Ajustes > Bluetooth.';
}

// Mostra o botao da ultima conexao, quando ja houve uma.
function drawLastButton() {
  var saved = lastDeviceInfo();
  if (!saved) { ui.btnLast.style.display = 'none'; return; }
  ui.btnLast.textContent = 'Reconectar ' + (saved.name || 'Carista');
  ui.btnLast.style.display = '';
}

function closeSession() {
  if (state.demo) stopDemo();
  if (state.elm) {
    state.running = false;
    state.elm.disconnect().catch(function () {});
    state.elm = null;
  }
}

function fail(err, step, deviceName) {
  var name = err && err.name ? String(err.name) : '';
  var msg = String(err && err.message ? err.message : err);
  var code = err && err.code ? ' (código ' + err.code + ')' : '';

  log('err', (step === 'conexao' ? 'conexao' : 'lista') + ': ' + name + ' ' + msg + code);
  setStatus('offline', 'Falha');

  var where = step === 'conexao'
    ? 'Falha ao conectar em ' + deviceName
    : 'Falha ao abrir a lista de aparelhos';

  var detail = (name ? name + ': ' : '') + msg + code;

  showOverlay(where + '<br><b>' + detail + '</b><br><br>' + hintFor(err), 'Tentar de novo');
}

// Liga com um aparelho ja escolhido (da lista ou da ultima conexao).
function openDevice(device) {
  var deviceName = device.name || 'sem nome';
  var el = new Elm327();

  el.onLog = function (dir, text) { log(dir, text); };
  el.onDisconnect = function () {
    state.running = false;
    clearValues();
    setStatus('offline', 'Desconectado');
    ui.protocol.textContent = '--';
    log('info', 'Conexão BLE perdida.');
    showOverlay('Conexão perdida. Ligue a ignição e tente de novo.', 'Reconectar');
    drawLastButton();
  };

  rememberDevice(device);

  setStatus('wait', 'Conectando ' + deviceName);
  log('info', 'Aparelho: ' + deviceName);

  return el.connect(device).then(function () {
    startSession(el, deviceName);
    drawLastButton();
  }, function (err) {
    fail(err, 'conexao', deviceName);
  });
}

function connect(acceptAll) {
  if (!isWebBluetoothAvailable()) {
    ui.hint.textContent = 'Este navegador não tem Web Bluetooth. Abra a página no Bluefy (iOS) ou no Chrome (Android/PC).';
    setStatus('offline', 'Sem Web Bluetooth');
    return;
  }

  closeSession();
  setStatus('wait', 'Escolhendo aparelho');

  requestDevice(acceptAll).then(function (device) {
    return openDevice(device);
  }, function (err) {
    fail(err, 'lista', '');
  });
}

// Tenta o ultimo aparelho sem abrir a lista. Se o navegador nao guardar
// aparelhos (Bluefy), abre a lista normal.
function reconnectLast() {
  if (!isWebBluetoothAvailable()) { connect(false); return; }

  closeSession();
  setStatus('wait', 'Procurando o último');

  rememberedDevice().then(function (device) {
    if (!device) {
      log('info', 'Sem aparelho guardado. Abrindo a lista.');
      return connect(false);
    }
    log('info', 'Reconectando sem abrir a lista.');
    return openDevice(device);
  }, function () {
    return connect(false);
  });
}

/* ---------------- modo demonstracao ---------------- */

function stopDemo() {
  state.demo = false;
  state.running = false;
  if (demoTimer) clearTimeout(demoTimer);
  demoTimer = null;
}

function startDemo() {
  stopDemo();
  state.demo = true;
  state.running = true;

  var t = 0;

  ui.overlay.className = 'hidden';
  setStatus('live', 'DEMO');
  ui.protocol.textContent = 'sim';
  log('info', 'Modo demonstração: valores simulados, sem carro.');

  var tick = function () {
    if (!state.demo) return;
    t += 0.2;

    values.coolant = 88.5 + 2.5 * Math.sin(t * 0.12);
    values.stft = 3.4 * Math.sin(t * 0.6);
    values.ltft = 4.2 + 1.4 * Math.sin(t * 0.08);
    values.misfire = Math.floor(t * 1.4);

    state.updates += 1;
    render();

    demoTimer = setTimeout(tick, 200);
  };

  tick();
}

/* ---------------- fps ---------------- */

setInterval(function () {
  ui.fps.textContent = state.updates + ' fps';
  state.updates = 0;
}, 1000);

/* ---------------- eventos ---------------- */

ui.btnConnect.addEventListener('click', function () { connect(false); });
ui.btnLast.addEventListener('click', reconnectLast);
ui.btnAll.addEventListener('click', function () { connect(true); });
ui.btnDemo.addEventListener('click', startDemo);

ui.btnLog.addEventListener('click', function () {
  ui.logPanel.className = 'open';
});
ui.btnCloseLog.addEventListener('click', function () {
  ui.logPanel.className = '';
});

document.addEventListener('visibilitychange', function () {
  if (document.hidden) {
    log('info', 'Pausa: página em segundo plano.');
  } else if (state.running && !state.demo) {
    log('info', 'Voltou ao primeiro plano.');
  }
});

window.addEventListener('error', function (ev) {
  log('err', 'Erro de script: ' + ev.message);
});

if (!isWebBluetoothAvailable()) {
  ui.hint.textContent = 'Este navegador não tem Web Bluetooth. Abra a página no Bluefy ou use Modo demonstração.';
}

drawZone();
render();
drawLastButton();

// Ajustes pelo console (Safari do Mac ou Web Inspector), para o teste no carro:
//   __obd.probe('A1')        -> mostra a resposta crua do modo 06 para esse MID
//   __obd.pid('08')          -> mostra a resposta crua de um PID de dados
//   __obd.tid(0x0B)          -> usa a media dos ultimos 10 ciclos
//   __obd.misfireMid('A2')   -> le outro MID como total de falhas
window.__obd = {
  state: state,
  values: values,
  log: log,
  render: render,
  probe: function (midHex) {
    if (!state.elm) { log('err', 'Conecte antes de ler.'); return; }
    var mid = String(midHex).toUpperCase();
    state.elm.send('ATSH ' + HEADER, 1500)
      .then(function () { return state.elm.send('06' + mid, 4000); })
      .then(function (rx) {
        log('info', '06' + mid + ' -> ' + String(rx).replace(/[\r\n]+/g, ' | ').trim());
      });
  },
  pid: function (pidHex) {
    if (!state.elm) { log('err', 'Conecte antes de ler.'); return; }
    var pid = String(pidHex).toUpperCase();
    state.elm.setHeader(HEADER)
      .then(function () { return state.elm.send('01' + pid, 5000); })
      .then(function (rx) {
        log('info', '01' + pid + ' -> ' + clean(rx));
      });
  },
  tid: function (n) {
    state.tid = n & 0xFF;
    log('info', 'TID do modo 06 agora é ' + state.tid.toString(16).toUpperCase() + '.');
  },
  misfireMid: function (midHex) {
    state.misfireMid = String(midHex).toUpperCase();
    state.misfireByCyl = false;
    values.misfire = null;
    log('info', 'Total de falhas agora lê o MID ' + state.misfireMid + '.');
    render();
  },
  forget: function () {
    forgetDevice();
    drawLastButton();
    log('info', 'Último aparelho apagado da memória.');
  }
};
