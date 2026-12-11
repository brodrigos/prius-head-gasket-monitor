// Gera vigia.html: o painel em um arquivo (CSS e JS dentro; a fonte vem do
// mesmo site, porque não muda).
// Uso: node build-single.js
//
// O arquivo pronto vai para o mesmo site do GitHub Pages. No iPhone, ele abre
// no Bluefy e pode virar ícone na tela de início.

var fs = require('fs');
var path = require('path');
var execSync = require('child_process').execSync;

var root = __dirname;
var tmp = path.join(root, '.build');

function read(p) { return fs.readFileSync(path.join(root, p), 'utf8'); }
function write(p, text) { fs.writeFileSync(path.join(root, p), text); }

fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(path.join(tmp, 'js'), { recursive: true });

// 1. Tira o "?v=12" dos imports para o esbuild achar os arquivos.
['pids.js', 'elm327.js', 'app.js'].forEach(function (file) {
  var src = read('js/' + file).replace(/(from\s+'\.\/[\w.]+\.js)\?v=\d+'/g, "$1'");
  write('.build/js/' + file, src);
});

// 2. Junta e encurta o JavaScript.
execSync(
  'npx --yes esbuild@0.21.5 .build/js/app.js --bundle --minify --format=iife ' +
  '--target=es2018 --charset=utf8 --outfile=.build/app.min.js',
  { cwd: root, stdio: 'inherit' }
);
var js = read('.build/app.min.js');

// 3. Encurta o CSS e deixa a fonte no mesmo site (ela não muda).
var cssIn = read('css/style.css').replace(
  /url\("\.\.\/fonts\/DSEG7Classic-Bold\.woff"\)/,
  'url(PENDINGFONT)'
);
write('.build/style.css', cssIn);

execSync(
  'npx --yes esbuild@0.21.5 .build/style.css --minify --charset=utf8 ' +
  '--outfile=.build/style.min.css',
  { cwd: root, stdio: 'inherit' }
);

var css = read('.build/style.min.css').replace('PENDINGFONT', 'fonts/DSEG7Classic-Bold.woff');

// 4. Monta o HTML: o CSS e o JS entram no lugar das ligações externas.
var html = read('index.html')
  .replace('<link rel="stylesheet" href="css/style.css?v=10">', '<style>\n' + css + '\n</style>')
  .replace(
    /<script type="module" src="js\/app\.js\?v=12"[^>]*><\/script>/,
    '<script>\n' + js + '\n</script>'
  )
  .replace(/^.*id="btnTest".*\n/m, '')
  .replace(/^.*id="btnDiag".*\n/m, '')
  .replace("'v12 · Web Bluetooth: '", "'v12 único · Web Bluetooth: '");

// 5. Pede ao navegador para guardar a pagina (funciona sem internet depois).
var sw =
  '\n<script>\n' +
  'if (\'serviceWorker\' in navigator) {\n' +
  '  navigator.serviceWorker.register(\'sw.js\').catch(function () {});\n' +
  '}\n' +
  '</script>\n';

html = html.replace('</body>', sw + '</body>');

if (html.indexOf('js/app.js') >= 0) throw new Error('o HTML ainda tem script externo');
if (html.indexOf('PENDINGFONT') >= 0) throw new Error('a fonte não entrou no CSS');
if (html.indexOf('serviceWorker.register') < 0) throw new Error('o cache offline não entrou');

write('vigia.html', html);
console.log('vigia.html: ' + Buffer.byteLength(html) + ' bytes');
