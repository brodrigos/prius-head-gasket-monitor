// Explorador BLE do adaptador OBD2.
//
// Serve para quando o painel conecta no aparelho mas nenhum comando AT volta.
// Mostra: servicos, caracteristicas (com propriedades), o que se le de cada
// caracteristica e os bytes que chegam quando se escreve "ATZ".
//
// Escrever a mesma coisa por varios caminhos (com resposta, sem resposta,
// com CR e com CR LF) mostra qual caminho o adaptador aceita.

var out = document.getElementById('out');
var btn = document.getElementById('btnGo');
var btnClear = document.getElementById('btnClear');

var bytesIn = 0;

function line(text) {
  out.textContent += text + '\n';
  out.scrollTop = out.scrollHeight;
}

function hex(bytes) {
  var parts = [];
  for (var i = 0; i < bytes.length; i++) {
    var h = bytes[i].toString(16).toUpperCase();
    parts.push(h.length < 2 ? '0' + h : h);
  }
  return parts.join(' ');
}

function ascii(bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) {
    var c = bytes[i];
    if (c === 13) s += '[CR]';
    else if (c === 10) s += '[LF]';
    else if (c >= 32 && c < 127) s += String.fromCharCode(c);
    else s += '.';
  }
  return s;
}

// "49535343-aca3-..." -> "4953-ACA3", para saber em qual caracteristica
// chegou cada resposta.
function tag(uuid) {
  var u = String(uuid).toUpperCase();
  var parts = u.split('-');
  if (parts.length > 1) return parts[0].slice(0, 4) + '-' + parts[1];
  return u;
}

function props(p) {
  var list = [];
  if (p.read) list.push('read');
  if (p.write) list.push('write');
  if (p.writeWithoutResponse) list.push('writeNR');
  if (p.notify) list.push('notify');
  if (p.indicate) list.push('indicate');
  return list.join(',') || 'nenhuma';
}

function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function toData(text) {
  var data = new Uint8Array(text.length);
  for (var i = 0; i < text.length; i++) data[i] = text.charCodeAt(i) & 0xff;
  return data;
}

// Tenta escrever. Devolve true se o navegador aceitou o envio.
function tryWrite(ch, text, withResponse) {
  var data = toData(text);
  var p;

  if (withResponse) {
    p = ch.writeValueWithResponse ? ch.writeValueWithResponse(data) : ch.writeValue(data);
  } else {
    p = ch.writeValueWithoutResponse ? ch.writeValueWithoutResponse(data) : ch.writeValue(data);
  }

  return p.then(function () { return true; }, function (err) {
    line('    recusou (' + (withResponse ? 'com' : 'sem') + ' resposta): ' + describe(err));
    return false;
  });
}

async function explore(device) {
  bytesIn = 0;
  line('Aparelho: ' + (device.name || 'sem nome'));

  device.addEventListener('gattserverdisconnected', function () {
    line('--- BLE caiu ---');
  });

  var server;
  try {
    server = await device.gatt.connect();
  } catch (e) {
    line('Falha no GATT: ' + describe(e));
    return;
  }

  line('GATT conectado.');

  var services = [];
  try {
    services = await server.getPrimaryServices();
  } catch (e) {
    line('getPrimaryServices falhou: ' + describe(e));
  }

  // Servicos que o navegador nao listou mas que existem no aparelho.
  var known = [
    '0000fff0-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '000018f0-0000-1000-8000-00805f9b34fb'
  ];
  var have = {};
  services.forEach(function (s) { have[String(s.uuid).toLowerCase()] = true; });

  for (var k = 0; k < known.length; k++) {
    if (have[known[k]]) continue;
    try {
      var extra = await server.getPrimaryService(known[k]);
      if (extra) {
        services.push(extra);
        line('+ serviço conhecido: ' + known[k]);
      }
    } catch (e) {
      line('- sem serviço ' + known[k].slice(4, 8) + ': ' + describe(e));
    }
  }

  var uuids = services.map(function (s) { return s.uuid; });
  line('Serviços: ' + services.length + (uuids.length ? ' — ' + uuids.join(' ') : ''));

  var writables = [];

  for (var i = 0; i < services.length; i++) {
    line('S ' + services[i].uuid);

    var chars = [];
    try {
      chars = await services[i].getCharacteristics();
    } catch (e) {
      line('  ! características: ' + describe(e));
    }

    for (var j = 0; j < chars.length; j++) {
      var ch = chars[j];
      var p = ch.properties || {};
      line('  C ' + ch.uuid + ' [' + props(p) + ']');

      if (p.write || p.writeWithoutResponse) writables.push(ch);

      if (p.notify || p.indicate) {
        (function (c) {
          c.addEventListener('characteristicvaluechanged', function (ev) {
            var v = new Uint8Array(ev.target.value.buffer);
            bytesIn += v.length;
            line('< ' + tag(c.uuid) + ' ' + hex(v) + '  "' + ascii(v) + '"');
          });
        })(ch);

        try {
          await ch.startNotifications();
          line('    notify ligado');
        } catch (e) {
          line('    notify falhou: ' + describe(e));
        }
      }

      if (p.read) {
        try {
          var rv = await ch.readValue();
          line('    read: ' + hex(new Uint8Array(rv.buffer)));
        } catch (e) { /* sem leitura */ }
      }
    }
  }

  line('Características de escrita: ' + writables.length);

  if (!writables.length) {
    line('Nenhuma característica aceita escrita. Este aparelho não parece serial.');
    return;
  }

  line('--- ATZ terminado em CR ---');
  for (var w = 0; w < writables.length; w++) {
    line('  ' + writables[w].uuid);
    var ok = await tryWrite(writables[w], 'ATZ\r', true);
    if (!ok) ok = await tryWrite(writables[w], 'ATZ\r', false);
    line('    enviado: ' + (ok ? 'sim' : 'não'));
  }

  await wait(4000);
  line('Bytes recebidos: ' + bytesIn);

  if (bytesIn === 0) {
    line('--- Sem resposta. Repetindo com CR LF ---');
    for (var n = 0; n < writables.length; n++) {
      var ok2 = await tryWrite(writables[n], 'ATZ\r\n', false);
      line('  ' + writables[n].uuid + ' enviado: ' + (ok2 ? 'sim' : 'não'));
    }
    await wait(3500);
    line('Bytes recebidos: ' + bytesIn);
  }

  if (bytesIn === 0) {
    line('--- Ainda nada. O adaptador não envia dados por BLE neste perfil,');
    line('    ou precisa estar desconectado de outro app (feche o OBD2 Scanner).');
    return;
  }

  line('--- ATI ---');
  for (var m = 0; m < writables.length; m++) {
    await tryWrite(writables[m], 'ATI\r', false);
  }
  await wait(2500);
  line('Bytes recebidos: ' + bytesIn);
  line('Fim. Tire uma foto desta tela.');
}

function describe(err) {
  if (!err) return 'erro vazio';
  var parts = [];
  if (err.name) parts.push(err.name);
  if (err.code !== undefined && err.code !== null) parts.push('código ' + err.code);
  if (err.message) parts.push(err.message);
  var text = parts.join(' ');
  return text || String(err);
}

// O Bluefy recusa a lista com servicos opcionais e devolve um erro numerico.
// O painel ja cai para a lista simples; aqui fazemos o mesmo.
function openList(options) {
  return navigator.bluetooth.requestDevice(options).catch(function (err) {
    var msg = String(err && err.message ? err.message : err).toLowerCase();
    if (msg.indexOf('cancel') >= 0) throw err;
    if (!options.optionalServices) throw err;
    line('Lista com serviços falhou (' + describe(err) + '). Abrindo sem serviços.');
    return navigator.bluetooth.requestDevice({ acceptAllDevices: true });
  });
}

function start(acceptAll) {
  if (!navigator.bluetooth || !navigator.bluetooth.requestDevice) {
    line('Sem Web Bluetooth neste navegador. Abra no Bluefy.');
    return;
  }

  btn.disabled = true;
  line('---');

  var options = { acceptAllDevices: true };
  if (acceptAll) {
    options.optionalServices = [
      0xfff0, 0xffe0, 0x18f0,
      '0000fff0-0000-1000-8000-00805f9b34fb',
      '0000ffe0-0000-1000-8000-00805f9b34fb',
      '000018f0-0000-1000-8000-00805f9b34fb'
    ];
  }

  openList(options).then(function (device) {
    line('Escolhido: ' + (device.name || 'sem nome'));
    return explore(device);
  }).catch(function (err) {
    line('Erro: ' + describe(err));
  }).then(function () {
    btn.disabled = false;
  });
}

btn.addEventListener('click', function () { start(true); });

btnClear.addEventListener('click', function () {
  out.textContent = '';
  bytesIn = 0;
});

line('Diagnóstico BLE. Toque em Explorar e escolha o Carista na lista.');
