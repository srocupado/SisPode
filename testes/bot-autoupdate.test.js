// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · /update: o parser da pauta (raiz do repo) vem junto, e a lista de
// arquivos aplicada decide se o mesmo commit precisa ser baixado de novo.
// Uso: node testes/bot-autoupdate.test.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..');
const A = require(path.join(RAIZ, 'bot', 'src', 'autoupdate.js'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const src = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'autoupdate.js'), 'utf8');
ok(/\{ repo: 'pauta-parser\.js', local: path\.join\('\.\.', 'pauta-parser\.js'\) \}/.test(src), 'a lista do /update traz o pauta-parser.js da raiz');
// o destino é o arquivo que o bot lê (bot/src/parser.js → ../../pauta-parser.js)
const BOT_DIR = path.join(RAIZ, 'bot');
ok(path.resolve(BOT_DIR, path.join('..', 'pauta-parser.js')) === path.resolve(BOT_DIR, 'src', '../../pauta-parser.js'), 'grava onde bot/src/parser.js lê');

const lista = [{ local: 'index.js' }, { local: 'package.json' }, { local: path.join('src', 'pauta.js') }, { local: path.join('..', 'pauta-parser.js') }];
ok(!A.jaAplicado({ sha: 'abc', msg: 'x' }, 'abc', lista), 'mesmo commit, versão antiga sem a lista (gravada pelo /update anterior) → baixa de novo e traz o parser');
ok(!A.jaAplicado({ sha: 'abc', arquivos: ['index.js', 'package.json', 'src/pauta.js'] }, 'abc', lista), 'mesmo commit, lista sem o parser → baixa de novo');
ok(A.jaAplicado({ sha: 'abc', arquivos: ['index.js', 'package.json', 'src/pauta.js', '../pauta-parser.js'], extensao: { gravados: 3 } }, 'abc', lista), 'mesmo commit com todos os arquivos e a extensão → "já atualizado" (o /update reentregue não reinicia o bot em laço)');
ok(!A.jaAplicado({ sha: 'abc', arquivos: ['index.js', 'package.json', 'src/pauta.js', '../pauta-parser.js'] }, 'abc', lista), 'mesmo commit sem a extensão aplicada (versão de antes) → baixa de novo e traz a extensão');
ok(!A.jaAplicado({ sha: 'velho', arquivos: ['index.js', 'package.json', 'src/pauta.js', '../pauta-parser.js'] }, 'abc', lista), 'commit novo → baixa');
ok(!A.jaAplicado(null, 'abc', lista), 'sem versão gravada → baixa');

// 12/12/2026: logo depois do merge, "?ref=main" devolveu o conteúdo do commit anterior; o bot gravou os
// arquivos velhos como se fossem da sha nova. Agora baixa pela sha e confere cada arquivo com o blob da árvore.
(async () => {
  const crypto = require('crypto');
  const blob = t => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(t)}\0`).update(t).digest('hex');
  const SHA = 'a'.repeat(40), urls = [];
  const atual = { 'bot/index.js': 'novo index', 'bot/package.json': '{}', 'bot/src/x.js': 'novo x', 'pauta-parser.js': 'p', 'zap-comum.js': 'z' };
  global.fetch = async u => {
    urls.push(u);
    const r = b => ({ ok: true, status: 200, json: async () => b, text: async () => b });
    if (/\/commits\/main$/.test(u)) return r({ sha: SHA, commit: { message: 'm', tree: { sha: 'T' } } });
    if (/\/contents\/bot\/src\?/.test(u)) return r([{ type: 'file', name: 'x.js' }]);
    if (/\/git\/trees\//.test(u)) return r({ tree: Object.entries(atual).map(([p, t]) => ({ path: p, type: 'blob', sha: blob(t) })) });
    const m = /\/contents\/(.+)\?ref=/.exec(u);
    return r(m[1] === 'bot/src/x.js' ? 'x VELHO (cache)' : atual[m[1]]);
  };
  process.env.GH_TOKEN = 't';
  delete require.cache[require.resolve(path.join(RAIZ, 'bot', 'src', 'autoupdate.js'))];
  const A2 = require(path.join(RAIZ, 'bot', 'src', 'autoupdate.js'));
  const r = await A2.aplicarUpdate({ forcar: true });
  ok(r.ok === false && /bot\/src\/x\.js veio diferente do commit/.test(r.erro), 'arquivo que não bate com o blob do commit → aborta sem gravar nada');
  ok(urls.filter(u => /\/contents\//.test(u)).every(u => u.includes(`ref=${SHA}`)), 'os arquivos são pedidos pela sha do commit, não por "?ref=main"');
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
