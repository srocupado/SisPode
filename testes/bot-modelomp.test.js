// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · modelo de IA só para as notas de Medida Provisória (/modelomp, 11/12/2026).
//
// A nota de MP sai na chave do /config, no modelo do /modelomp se houver; sem ele, no do /modelo. O resto do bot
// segue no /modelo. Trocar de provedor (/config) apaga o /modelomp (o id é do provedor anterior).
// Uso: node testes/bot-modelomp.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

// o store grava em bot/dados: o teste troca a pasta por uma temporária antes de carregá-lo
const cfg = require(path.join(RAIZ, 'bot', 'src', 'config.js'));
cfg.DADOS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'modelomp-'));
const S = require(path.join(RAIZ, 'bot', 'src', 'store.js'));

console.log('== o perfil da nota de MP ==');
S.setPerfil(1, { nome: 'A', provedor: 'anthropic', modelo: 'claude-haiku-5-5', apiKey: 'sk-ant-x' });
ok(S.perfilMP(1).modelo === 'claude-haiku-5-5', 'sem /modelomp, a nota de MP sai no modelo do /modelo');
S.setPerfil(1, { modeloMP: 'claude-opus-5-5' });
const p = S.perfilMP(1);
ok(p.modelo === 'claude-opus-5-5' && p.apiKey === 'sk-ant-x' && p.provedor === 'anthropic', 'com /modelomp, a nota sai nesse modelo, na mesma chave e no mesmo provedor');
ok(S.getPerfil(1).modelo === 'claude-haiku-5-5', 'o resto do bot segue no modelo do /modelo');
S.setPerfil(1, { modeloMP: '' });
ok(S.perfilMP(1).modelo === 'claude-haiku-5-5', '/modelomp padrao volta ao modelo do /modelo');
S.setPerfil(1, { modeloMP: 'claude-opus-5-5' });
S.removerChave(1);
ok(!S.getPerfil(1).modeloMP && !S.getPerfil(1).apiKey, '/removerchave apaga também o modelo das notas de MP');
ok(S.perfilMP(999) === null, 'usuário sem perfil: nada');

console.log('\n== a ligação no bot ==');
const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
const cmdMp = idx.slice(idx.indexOf("bot.command('mp',"), idx.indexOf("bot.callbackQuery(/^mpn:"));
ok(/const perfil = perfilMP\(ctx\.from\.id\);/.test(cmdMp), '/mp usa o perfil da nota de MP');
ok(/perfilDe: perfilMP,/.test(idx), 'o botão "Gerar nota técnica" do aviso de MP nova (chave do administrador) também');
const cfgCmd = idx.slice(idx.indexOf('setPerfil(userId, {'), idx.indexOf('configPendente.delete(userId);'));
ok(/modeloMP: ''/.test(cfgCmd), 'novo /config (talvez outro provedor) apaga o modelo das notas de MP');
const cmd = idx.slice(idx.indexOf("bot.command('modelomp'"), idx.indexOf('// ---------- FASE 3a: /perguntar e /limpar'));
ok(/padr\[aã\]o\|geral\|limpar/.test(cmd) && /listarModelos\(p\.provedor, p\.apiKey\)/.test(cmd) && /!modelos\.some\(m => m\.id === arg\)/.test(cmd),
  '/modelomp: mostra, lista, volta ao padrão e só aceita modelo que a chave enxerga');
ok(/\{ command: 'modelomp',/.test(idx) && /'\/modelomp <id> — modelo só para as notas de MP/.test(idx), 'o comando está no menu e na ajuda');
ok(/Modelo das notas de MP: /.test(idx.slice(idx.indexOf("bot.command('minhachave'"), idx.indexOf("bot.command('removerchave'"))), '/minhachave mostra o modelo das notas de MP');

fs.rmSync(cfg.DADOS_DIR, { recursive: true, force: true });
console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
