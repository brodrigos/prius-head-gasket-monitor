// Transporte BLE (GATT) + protocolo ELM327 para o adaptador Carista.
//
// O Carista OBD2 / Carista EVO usa o perfil serial generico "FFF0":
//   servico  0xFFF0
//   notify   0xFFF1  (dados vindos do adaptador)
//   write    0xFFF2  (comandos AT e PIDs)
//
// Escrito em ES2018: o WebKit do iOS 12 nao aceita campos privados de classe
// (#x), optional chaining (?.) nem nullish coalescing (??).

// Lista de servicos que o navegador deve liberar depois da escolha do aparelho.
var OPTIONAL_SERVICES = [
  0xfff0, 0xffe0, 0x18f0,
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb'
];

// UUIDs completos. Usados quando o navegador nao lista os servicos.
var KNOWN_SERVICE_UUIDS = [
  '0000fff0-0000-1000-8000-00805f9b34fb',
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '000018f0-0000-1000-8000-00805f9b34fb'
];

var RX_ERRORS = ['NODATA', 'NO DATA', 'UNABLE', 'CANERROR', 'BUSINIT',
                 'BUFFERFULL', 'ERROR', 'STOPPED', '?'];

export function isWebBluetoothAvailable() {
  return !!(navigator.bluetooth && navigator.bluetooth.requestDevice);
}

// Guarda o ultimo aparelho usado (id + nome) para reconectar sem lista.
var STORE_KEY = 'prius.monitor.lastDevice';

export function rememberDevice(device) {
  if (!device) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      id: device.id || '',
      name: device.name || ''
    }));
  } catch (e) {}
}

export function lastDeviceInfo() {
  try {
    var raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    var saved = JSON.parse(raw);
    if (!saved || (!saved.id && !saved.name)) return null;
    return saved;
  } catch (e) { return null; }
}

export function forgetDevice() {
  try { localStorage.removeItem(STORE_KEY); } catch (e) {}
}

// Aparelho ja autorizado, sem abrir a lista. So funciona onde existe
// navigator.bluetooth.getDevices(). O Bluefy nao tem: devolve null.
export function rememberedDevice() {
  var saved = lastDeviceInfo();
  if (!saved || !navigator.bluetooth.getDevices) return Promise.resolve(null);

  return navigator.bluetooth.getDevices().then(function (list) {
    var byId = null;
    var byName = null;

    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (saved.id && d.id === saved.id) byId = d;
      var n = String(d.name || '').toLowerCase();
      if (!byName && n.indexOf('carista') >= 0) byName = d;
    }

    return byId || byName || null;
  }, function () { return null; });
}

function isCancel(err) {
  var msg = String(err && err.message ? err.message : err).toLowerCase();
  var name = err && err.name ? String(err.name) : '';
  if (msg.indexOf('cancel') >= 0) return true;
  if (name === 'NotFoundError' && msg.indexOf('no device') >= 0) return true;
  return false;
}

// Abre a lista de aparelhos.
// 1) Com filtro: mostra so o Carista (Chrome no Android e no PC).
// 2) Sem filtro, com a lista de servicos (Bluefy recusa o filtro).
// 3) Sem nada: o Bluefy tambem recusa a lista de servicos (erro 2).
// Se o usuario fechar a lista, nao abre de novo.
export function requestDevice(acceptAll) {
  var withServices = { acceptAllDevices: true, optionalServices: OPTIONAL_SERVICES };
  var onlyCarista = {
    filters: [{ namePrefix: 'Carista' }, { name: 'Carista OBD2' }],
    optionalServices: OPTIONAL_SERVICES
  };

  var openAll = function () {
    return navigator.bluetooth.requestDevice(withServices).catch(function (err) {
      if (isCancel(err)) throw err;
      return navigator.bluetooth.requestDevice({ acceptAllDevices: true });
    });
  };

  if (acceptAll) return openAll();

  return navigator.bluetooth.requestDevice(onlyCarista).catch(function (err) {
    if (isCancel(err)) throw err;
    return openAll();
  });
}

export function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// Converte a resposta crua ("41 0C 1A F8", "0: 41 0C 1A F8", "SEARCHING...")
// nos bytes de dados que vem depois de 41 <pid>. Retorna null se nao houver dado.
export function parsePayload(text, mode, pid) {
  if (!text) return null;

  var upper = String(text).toUpperCase();
  for (var e = 0; e < RX_ERRORS.length; e++) {
    if (upper.indexOf(RX_ERRORS[e]) >= 0) return null;
  }

  var bytes = [];
  var lines = upper.split(/\r\n|\r|\n/);

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].replace(/^\s+|\s+$/g, '');
    if (!line) continue;

    var numbered = line.match(/^[0-9A-F]{1,2}\s*:(.*)$/);  // "0: 41 0C 1A F8"
    if (numbered) line = numbered[1];

    if (!/^[0-9A-F\s]+$/.test(line)) continue;             // texto: OK, ELM327 v1.5

    var hex = line.replace(/[^0-9A-F]/g, '');
    if (hex.length < 2) continue;
    if (hex.length % 2) hex = hex.substr(0, hex.length - 1);

    for (var k = 0; k + 1 < hex.length; k += 2) {
      bytes.push(parseInt(hex.substr(k, 2), 16));
    }
  }

  var responseMode = mode + 0x40;
  for (var s = 0; s + 1 < bytes.length; s++) {
    if (bytes[s] === responseMode && bytes[s + 1] === parseInt(pid, 16)) {
      return bytes.slice(s + 2);
    }
  }
  return null;
}

// "12.6V" -> 12.6
export function parseVoltage(text) {
  var m = String(text).match(/([0-9]+)\.([0-9]+)\s*V/);
  return m ? parseFloat(m[0]) : null;
}

export function Elm327() {
  this.device = null;
  this.server = null;
  this.chNotify = null;
  this.chWrite = null;
  this.buf = '';
  this.queue = [];
  this.busy = false;
  this.finish = null;
  this.protocol = '';
  this.header = null;
  this.idle = null;
  this.onValue = null;
  this.rxText = '';
  this.ready = false;
  this.onLog = function () {};
  this.onDisconnect = function () {};
}

Elm327.prototype.log = function (dir, text) {
  this.onLog(dir, text);
};

// "0000fff2" -> "FFF2", para caber no log e na tela.
function shortUuid(uuid) {
  var u = String(uuid).toLowerCase();
  if (u.length > 8 && u.indexOf('0000') === 0) return u.slice(4, 8).toUpperCase();
  return u.toUpperCase();
}

Elm327.prototype.connect = function (device) {
  var self = this;
  this.device = device;

  device.addEventListener('gattserverdisconnected', function () {
    self.ready = false;
    self.onDisconnect();
  });

  return this.openGatt();
};

// Todos os pares notify/write de um servico. O Carista expoe mais de uma
// caracteristica de escrita, e so uma delas chega ao adaptador: por isso os
// pares sao testados um por um depois.
Elm327.prototype.pairsFrom = function (chars) {
  var notifies = [];
  var writes = [];

  for (var i = 0; i < chars.length; i++) {
    var p = chars[i].properties || {};
    if (p.notify || p.indicate) notifies.push(chars[i]);
    if (p.write || p.writeWithoutResponse) writes.push(chars[i]);
  }

  var out = [];
  for (var w = 0; w < writes.length; w++) {
    for (var n = 0; n < notifies.length; n++) {
      out.push({ write: writes[w], notify: notifies[n] });
    }
  }
  return out;
};

// Liga as notificacoes e o listener de um par. Troca de par quando preciso.
Elm327.prototype.attachPair = function (pair) {
  var self = this;

  if (this.onValue && this.chNotify) {
    this.chNotify.removeEventListener('characteristicvaluechanged', this.onValue);
  }

  this.chNotify = pair.notify;
  this.chWrite = pair.write;
  this.buf = '';
  this.rxText = '';
  if (this.idle) { clearTimeout(this.idle); this.idle = null; }

  if (!this.onValue) {
    this.onValue = function (ev) { self.receive(ev.target.value); };
  }

  this.chNotify.addEventListener('characteristicvaluechanged', this.onValue);

  return this.chNotify.startNotifications().then(function () {
    return true;
  }, function (err) {
    self.log('err', 'notify: ' + String(err && err.message ? err.message : err));
    return false;
  });
};

// Testa um par: escreve ATI e espera texto de volta. Se nao vier, passa ao
// proximo par. O primeiro que responde fica sendo o canal serial.
Elm327.prototype.probePair = function (pairs, index) {
  var self = this;

  if (index >= pairs.length) {
    self.log('err', 'Nenhum par respondeu ao ATI. Usando o primeiro mesmo assim.');
    return self.attachPair(pairs[0]).then(function () { return self.init(); });
  }

  var pair = pairs[index];
  var label = shortUuid(pair.write.uuid) + ' → ' + shortUuid(pair.notify.uuid);

  var next = function () {
    return self.probePair(pairs, index + 1);
  };

  return self.attachPair(pair).then(function () {
    self.log('info', 'Testando ' + label);
    return self.writeLine('ATI');
  }).then(function () {
    return sleep(1400);
  }).then(function () {
    var got = String(self.rxText).toUpperCase();
    if (got.indexOf('ELM') >= 0 || got.indexOf('OK') >= 0 || got.indexOf('>') >= 0) {
      self.log('info', 'Par serial: ' + label);
      return self.init();
    }
    self.log('info', 'Sem resposta em ' + label + '.');
    return next();
  }, function (err) {
    self.log('err', 'Falha em ' + label + ': ' + String(err && err.message ? err.message : err));
    return next();
  });
};

// Descobre servico e caracteristicas. Usa o que o navegador listar e, se a
// lista vier vazia (acontece no Bluefy sem optionalServices), tenta os UUIDs
// conhecidos um por um.
Elm327.prototype.openGatt = function () {
  var self = this;
  this.buf = '';

  var addPairs = function (pairs, svc) {
    return svc.getCharacteristics().then(function (chars) {
      return pairs.concat(self.pairsFrom(chars));
    }, function () { return pairs; });
  };

  return this.device.gatt.connect()
    .then(function (server) {
      self.server = server;
      return server.getPrimaryServices().then(
        function (services) { return services; },
        function () { return []; }
      );
    })
    .then(function (services) {
      var uuids = [];
      for (var i = 0; i < services.length; i++) uuids.push(services[i].uuid);
      self.log('info', 'Serviços: ' + (uuids.length ? uuids.join(', ') : 'nenhum'));

      // Servico serial conhecido primeiro; servicos padrao (bateria, nome)
      // ficam de fora.
      var SERIAL = ['fff0', 'ffe0', '18f0'];
      var STANDARD = ['1800', '1801', '180a', '180f'];
      var isOne = function (uuid, list) {
        var u = String(uuid).toLowerCase();
        for (var i = 0; i < list.length; i++) {
          if (u.indexOf(list[i]) === 0) return true;
        }
        return false;
      };

      var ordered = [];

      services.forEach(function (svc) {
        if (isOne(svc.uuid, SERIAL)) ordered.push(svc);
      });
      services.forEach(function (svc) {
        if (!isOne(svc.uuid, SERIAL) && !isOne(svc.uuid, STANDARD)) ordered.push(svc);
      });

      var chain = Promise.resolve([]);

      ordered.forEach(function (svc) {
        chain = chain.then(function (pairs) { return addPairs(pairs, svc); });
      });

      KNOWN_SERVICE_UUIDS.forEach(function (uuid) {
        chain = chain.then(function (pairs) {
          return self.server.getPrimaryService(uuid).then(
            function (svc) { return addPairs(pairs, svc); },
            function () { return pairs; }
          );
        });
      });

      return chain;
    })
    .then(function (pairs) {
      var seen = {};
      var unique = [];

      pairs.forEach(function (p) {
        var key = shortUuid(p.write.uuid) + '>' + shortUuid(p.notify.uuid);
        if (seen[key]) return;
        seen[key] = true;
        unique.push(p);
      });

      self.log('info', 'Pares notify/write: ' + unique.length);

      if (!unique.length) throw new Error('Característica serial não encontrada neste aparelho');
      return self.probePair(unique, 0);
    });
};

Elm327.prototype.receive = function (value) {
  var text = '';
  var bytes = new Uint8Array(value.buffer);

  for (var i = 0; i < bytes.length; i++) {
    var c = bytes[i];
    if (c >= 32 && c < 127 || c === 13 || c === 10 || c === 62) {
      text += String.fromCharCode(c);
    }
  }

  this.buf += text;
  this.rxText += text;

  // '>' e o prompt do ELM327: fim da resposta.
  if (this.buf.indexOf('>') >= 0) {
    var body = this.buf.split('>')[0];
    this.buf = '';
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    this.log('<', body.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim());
    if (this.finish) this.finish(body);
    return;
  }

  // Alguns clones nao mandam o '>'. Fecha a resposta quando o silencio passa
  // de 1,2 s, para nao perder o texto que chegou.
  var self = this;
  if (this.idle) clearTimeout(this.idle);
  this.idle = setTimeout(function () {
    self.idle = null;
    if (!self.buf) return;
    var body = self.buf;
    self.buf = '';
    self.log('<', body.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim());
    if (self.finish) self.finish(body);
  }, 1200);
};

// Escreve o comando. Tenta com resposta e, se o aparelho recusar, sem resposta.
Elm327.prototype.writeLine = function (cmd) {
  var self = this;
  var ch = this.chWrite;

  // MTU padrao BLE: 20 bytes. Divide o comando para nao perder bytes.
  var chunks = [];
  for (var i = 0; i < cmd.length; i += 18) chunks.push(cmd.substr(i, 18));
  chunks[chunks.length - 1] += '\r';

  var writeOne = function (part) {
    var data = new Uint8Array(part.length);
    for (var k = 0; k < part.length; k++) data[k] = part.charCodeAt(k);

    var withResp = ch.writeValueWithResponse
      ? ch.writeValueWithResponse(data)
      : ch.writeValue(data);

    return withResp.catch(function (err) {
      if (!ch.writeValueWithoutResponse) throw err;
      self.log('err', 'write com resposta falhou, tentando sem resposta');
      return ch.writeValueWithoutResponse(data);
    });
  };

  var chain = Promise.resolve();

  chunks.forEach(function (part) {
    chain = chain.then(function () { return writeOne(part); });
  });

  return chain.then(function () {
    self.log('>', cmd);
  });
};

// Enfileira um comando e espera o prompt. Resolve com o texto da resposta.
Elm327.prototype.send = function (cmd, timeoutMs) {
  var self = this;
  return new Promise(function (resolve) {
    self.queue.push({ cmd: cmd, resolve: resolve, timeout: timeoutMs || 2500 });
    self.pump();
  });
};

Elm327.prototype.pump = function () {
  if (this.busy) return;
  var job = this.queue.shift();
  if (!job) return;

  var self = this;
  var settled = false;
  this.busy = true;
  this.buf = '';

  var done = function (text) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (self.idle) { clearTimeout(self.idle); self.idle = null; }
    self.finish = null;
    self.busy = false;
    job.resolve(text || '');
    self.pump();
  };

  var timer = setTimeout(function () {
    self.log('err', 'timeout ' + job.cmd);
    done('');
  }, job.timeout);

  this.finish = done;

  this.writeLine(job.cmd).catch(function (err) {
    self.log('err', String(err && err.message ? err.message : err));
    done('');
  });
};

// Texto curto de uma resposta, para caber na tela de erro.
function tidy(text, max) {
  var out = String(text || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  if (out.length > max) out = out.slice(0, max) + '…';
  return out;
}

// Sequencia de inicializacao do ELM327. Guarda a resposta de cada comando e,
// se os dados nao vierem, mostra no erro o que o adaptador respondeu.
Elm327.prototype.init = function () {
  var self = this;
  this.ready = false;

  var notes = [];
  var answered = 0;

  var at = function (cmd, ms) {
    return self.send(cmd, ms).then(function (rx) {
      var text = tidy(rx, 26);
      if (text) answered += 1;
      notes.push(cmd.replace(/ /g, ' ') + ': ' + (text || 'nada'));
      return text;
    });
  };

  // Ao ligar, o adaptador pode ignorar o primeiro comando. ATZ serve de teste
  // e de reinicio.
  var tryData = function (attempt) {
    return self.send('0100', 12000).then(function (rx) {
      var text = tidy(rx, 26);
      if (text) answered += 1;
      notes.push('0100: ' + (text || 'nada'));

      var data = parsePayload(rx, 0x01, '00');
      if (data && data.length >= 4) return true;
      if (attempt >= 2) return false;

      return sleep(1000).then(function () { return tryData(attempt + 1); });
    });
  };

  return this.send('ATZ', 6000)
    .then(function (rx) {
      var text = tidy(rx, 26);
      if (text) answered += 1;
      notes.push('ATZ: ' + (text || 'nada'));
      self.header = null;
      return sleep(1600);
    })
    // O reset reinicia o adaptador: garante as notificacoes de novo.
    .then(function () { return self.chNotify.startNotifications(); })
    .then(function () { return at('ATE0', 3000); })
    .then(function () { return at('ATL0', 3000); })
    .then(function () { return at('ATS0', 3000); })
    .then(function () { return at('ATI', 3000); })
    .then(function () { return at('ATSP0', 4000); })
    .then(function () { return tryData(1); })
    .then(function (ok) {
      if (!ok) {
        var tail = notes.slice(-4).join(' | ');
        var msg;

        if (answered === 0) {
          msg = 'O adaptador não respondeu a nenhum comando. Feche o app Carista, ' +
                'desligue e ligue a ignição e tente de novo. Teste: ' + tail;
        } else {
          msg = 'O carro não respondeu aos dados. Confira se a ignição está ligada ' +
                '(no Prius, aperte o pedal do freio até aparecer READY). Teste: ' + tail;
        }

        self.log('err', msg);
        throw new Error(msg);
      }
      return self.send('ATDPN');
    })
    .then(function (proto) {
      self.protocol = String(proto).replace(/[^0-9A]/gi, '') || 'auto';
      self.ready = true;
      self.log('info', 'Protocolo: ' + self.protocol);
      return true;
    });
};

// Define o header CAN (11 bits, ex.: '7E0' motor, '7E2' modulo hibrido).
// So envia ATSH quando o valor muda.
Elm327.prototype.setHeader = function (hex) {
  var self = this;
  if (!hex) return Promise.resolve(true);
  if (this.header === hex) return Promise.resolve(true);

  return this.send('ATSH ' + hex, 1500).then(function (rx) {
    if (/OK/i.test(rx)) {
      self.header = hex;
      return true;
    }
    self.header = null;
    return false;
  });
};

// Le um PID em qualquer header e modo (ex.: modo 0x21 no modulo hibrido).
Elm327.prototype.readExt = function (header, mode, pid, timeoutMs) {
  var self = this;
  var cmd = ('0' + mode.toString(16).toUpperCase()).slice(-2) + pid;

  return this.setHeader(header)
    .then(function () {
      return self.send(cmd, timeoutMs || 3000);
    })
    .then(function (rx) {
      return parsePayload(rx, mode, pid);
    });
};

// Decodifica um resultado do modo 06 (bytes depois de "46 <MID>").
// A resposta traz pares TID + UAS (unidade) + valor. Acha o TID pedido e le
// o valor. UAS >= 0x20 significa valor de 2 bytes (ex.: 0x24 = contagens).
export function decodeMode06(data, tid) {
  if (!data) return null;

  for (var i = 0; i + 1 < data.length; i++) {
    if (data[i] !== tid) continue;

    var uas = data[i + 1];
    if (uas >= 0x20) {
      if (i + 3 >= data.length) return null;
      return data[i + 2] * 256 + data[i + 3];
    }
    if (i + 2 >= data.length) return null;
    return data[i + 2];
  }
  return null;
}

// Le um monitor do modo 06 (ex.: MID A2 = falhas do cilindro 1).
Elm327.prototype.readMode06 = function (header, mid, tid, timeoutMs) {
  var self = this;
  var cmd = '06' + String(mid).toUpperCase();

  return this.setHeader(header)
    .then(function () {
      return self.send(cmd, timeoutMs || 4000);
    })
    .then(function (rx) {
      return decodeMode06(parsePayload(rx, 0x06, mid), tid);
    });
};

Elm327.prototype.readVoltage = function () {
  var self = this;
  return this.send('ATRV').then(function (rx) {
    return parseVoltage(rx);
  });
};

// Le um PID e devolve o array de bytes de dados, ou null.
Elm327.prototype.readPid = function (pidHex) {
  var self = this;
  return this.send('01' + pidHex, 2000).then(function (rx) {
    return parsePayload(rx, 0x01, pidHex);
  });
};

Elm327.prototype.disconnect = function () {
  var self = this;
  this.ready = false;
  if (!this.device || !this.device.gatt || !this.device.gatt.connected) {
    return Promise.resolve();
  }
  return this.device.gatt.disconnect();
};
