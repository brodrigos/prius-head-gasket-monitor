// Cache do painel para abrir sem internet.
//
// Primeira abertura: precisa de internet. Depois disso o arquivo fica guardado
// e o navegador abre o vigia.html mesmo sem rede.
//
// Estrategia "rede primeiro": com internet a pagina vem nova e a copia e
// atualizada; sem internet vem a copia guardada.

var CACHE = 'vigia-cache-v1';
var PAGE = './vigia.html';
var FONT = './fonts/DSEG7Classic-Bold.woff';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll([PAGE, FONT]); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        if (key !== CACHE) return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req, { ignoreSearch: true }).then(function (hit) {
        return hit || caches.match(PAGE, { ignoreSearch: true });
      });
    })
  );
});
