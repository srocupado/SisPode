// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: /espiao on|off — liga e desliga o espião do Plenário (bot/src/cosevespiao.js).
//
// Pedido de 04/12/2026: o espião manda ao privado do administrador o estado bruto dos sinais do Plenário
// (ex.: "📦 sessao-atual (cru, HTTP 200): {...}") e só desligava editando o .env e reiniciando o bot.
// Agora há o comando /espiao on|off: vale na hora e a escolha fica gravada para as próximas subidas.
// Uso: node testes/bot-espiao.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { criarControleEspiao, iniciarEspiaoCosev } = require(path.join(RAIZ, 'bot', 'src', 'cosevespiao.js'));

function cenario(padrao, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espiao-'))) {
  const c = { dir, iniciados: 0, parados: 0 };
  c.ctl = criarControleEspiao({ dir, padrao, iniciar: () => { c.iniciados++; return { parar() { c.parados++; } }; } });
  return c;
}

(async () => {
  console.log('== 1. na subida do bot ==');
  let c = cenario(true);
  ok(c.ctl.arrancar() === true && c.iniciados === 1 && c.ctl.ligado(), 'sem escolha gravada e BOT_COSEV_ESPIAO=1 no .env: sobe ligado, como antes');
  c = cenario(false);
  ok(c.ctl.arrancar() === false && c.iniciados === 0 && !c.ctl.ligado(), 'sem escolha gravada e sem a variável: sobe desligado, como antes');

  console.log('\n== 2. /espiao off e /espiao on ==');
  c = cenario(true); c.ctl.arrancar();
  ok(c.ctl.definir(false) === false && c.parados === 1 && !c.ctl.ligado(), '/espiao off para o espião na hora');
  ok(c.ctl.definir(false) === false && c.parados === 1, 'off de novo não faz nada');
  ok(c.ctl.definir(true) === true && c.iniciados === 2 && c.ctl.ligado(), '/espiao on sobe o espião na hora');
  ok(c.ctl.definir(true) === true && c.iniciados === 2, 'on de novo não sobe um segundo espião (não duplica mensagens)');

  console.log('\n== 3. a escolha vale depois de reiniciar ==');
  c.ctl.definir(false);
  let d = cenario(true, c.dir);
  ok(d.ctl.arrancar() === false && d.iniciados === 0, 'desligado pelo comando: continua desligado na próxima subida, mesmo com BOT_COSEV_ESPIAO=1 no .env');
  d.ctl.definir(true);
  d = cenario(false, c.dir);
  ok(d.ctl.arrancar() === true && d.iniciados === 1, 'ligado pelo comando: continua ligado na próxima subida, mesmo sem a variável no .env');
  fs.writeFileSync(path.join(c.dir, 'espiao.json'), '{ quebrado');
  ok(cenario(true, c.dir).ctl.arrancar() === true, 'arquivo da escolha ilegível: vale o .env');

  console.log('\n== 4. depois de parar, nada mais é enviado ==');
  const envios = [];
  const real = global.fetch;
  let soltar; const trava = new Promise(r => { soltar = r; });
  global.fetch = async () => { await trava; return { ok: true, status: 200, text: async () => '{"sessaoAtual":{"numSessao":1,"nomSessao":"X"}}', json: async () => ({ sessaoAtual: { numSessao: 1, nomSessao: 'X' } }) }; };
  const e = iniciarEspiaoCosev({ api: { sendMessage: async (id, t) => { envios.push(t); } }, admin: '1', log: () => {} });
  e.parar();                                   // /espiao off com uma consulta ainda em curso
  soltar();
  await new Promise(r => setTimeout(r, 200));
  global.fetch = real;
  ok(envios.length === 0, 'a consulta que já estava em curso quando o espião foi desligado não manda mensagem');

  console.log('\n== 5. o comando no bot ==');
  const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
  const cmd = idx.slice(idx.indexOf("bot.command('espiao'"), idx.indexOf("bot.command('espiao'") + 900);
  ok(/String\(ctx\.from\.id\) !== ADMIN_USER_ID\) return;/.test(cmd) && /controleEspiao\.definir\(arg === 'on'\)/.test(cmd), 'só o administrador usa; on/off chamam o controle');
  // 04/12/2026: o comando estava registrado DEPOIS do tratador de texto livre; o /espiao off caía na conversa
  // com a IA, que respondeu "Comando '/espiao' desativado. Monitoramento de pauta interrompido." sem desligar nada.
  const textoLivre = idx.indexOf("\nbot.on('message:text'");
  const comandos = [...idx.matchAll(/\nbot\.command\(/g)].map(m => m.index);
  ok(textoLivre > 0 && comandos.length > 30 && comandos.every(p => p < textoLivre), 'todo comando do bot é registrado ANTES do tratador de texto livre (senão vira conversa com a IA)');
  ok(idx.includes("command: 'espiao'") && idx.includes("'/espiao — (admin)"), 'está no menu do administrador e no /ajuda');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
