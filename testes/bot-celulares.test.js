// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · celulares da bancada na lista de quem falta votar (/celulares, 11/12/2026).
//
// O celular sai como TEXTO, ao lado do nome, no formato internacional com hífens (+55-DD-9XXXX-XXXX), que o
// Telegram torna tocável no celular (com espaços, não). Os números ficam só em bot/dados (o teste usa uma pasta temporária).
// Uso: node testes/bot-celulares.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const cfg = require(path.join(RAIZ, 'bot', 'src', 'config.js'));
cfg.DADOS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'celulares-'));
const C = require(path.join(RAIZ, 'bot', 'src', 'celulares.js'));
const F = require(path.join(RAIZ, 'bot', 'src', 'faltamvotar.js'));

console.log('== o número ==');
const casos = [['(98) 98765-4321', '+55 98 98765-4321'], ['98987654321', '+55 98 98765-4321'], ['+55 61 99876-5432', '+55 61 99876-5432'],
  ['55 61 99876 5432', '+55 61 99876-5432'], ['061 99876-5432', '+55 61 99876-5432'], ['(61) 3215-5876', '+55 61 3215-5876'],
  ['987654321', null], ['(61) 89876-5432', null], ['123', null]];
for (const [e, s] of casos) ok(C.normalizarNumero(e) === s, `"${e}" → ${s || 'recusado'}`);

console.log('\n== a lista colada ==');
const { itens, invalidas } = C.lerLista('Marreca Filho – (98) 98765-4321\n• Tiago Dimas (TO): 63 99876-5432\nSargento Portugal - 21987654321\n\nOlival Marques 91 98888 7777\nFulano sem número\nBeltrano – 1234');
ok(itens.length === 4 && itens[0].nome === 'Marreca Filho' && itens[1].nome === 'Tiago Dimas (TO)' && itens[3].nome === 'Olival Marques' && itens[3].numero === '+55 91 98888-7777',
  'aceita "–", ":", "-" ou só espaço antes do número, marcador no início e "(UF)" depois do nome');
ok(invalidas.length === 2 && /Fulano/.test(invalidas[0]) && /Beltrano/.test(invalidas[1]), 'linha sem número ou com número que não fecha volta como não entendida');

console.log('\n== conferência com a bancada ==');
const bancada = [{ nome: 'Marreca Filho', uf: 'MA' }, { nome: 'Tiago Dimas', uf: 'TO' }, { nome: 'Sargento Portugal', uf: 'RJ' }, { nome: 'Olival Marques', uf: 'PA' }];
const r = C.conferirComBancada([...itens, { nome: 'Fulano de Tal', numero: '+55 11 91234-5678' }], bancada);
ok(r.aceitos.length === 4 && r.aceitos[1].nome === 'Tiago Dimas (TO)' && r.aceitos[0].nome === 'Marreca Filho (MA)' && r.desconhecidos.map(d => d.nome).join() === 'Fulano de Tal',
  'o nome aceito passa a ser o da Câmara, com a UF; quem não está na bancada volta para conferir');
ok(C.conferirComBancada(itens, null).aceitos.length === 4, 'sem resposta da Câmara, grava como veio');
ok(C.chaveNome('Olíval MARQUES (PA)') === C.chaveNome('Olival Marques'), 'acento, maiúscula e UF não atrapalham o casamento com o painel');

console.log('\n== gravação local ==');
C.salvarCelulares(r.aceitos, 'Admin');
ok(C.numeroClicavel('+55 11 98733-4807') === '+55-11-98733-4807', 'na exibição, hífens no lugar dos espaços (formato que o Telegram torna clicável)');
ok(C.celularDe('Tiago Dimas (TO)') === '+55 63 99876-5432' && C.celularDe('Fulano (SP)') === '', 'o celular é achado pelo nome do painel ("Nome (UF)")');
ok(fs.existsSync(path.join(cfg.DADOS_DIR, 'celulares.json')), 'fica em bot/dados/celulares.json (fora do git e do Firebase)');
ok(C.removerCelular('Olival Marques') && C.celularDe('Olival Marques (PA)') === '' && !C.removerCelular('Olival Marques'), '/celular Nome apagar');

console.log('\n== na mensagem de quem falta votar ==');
const retrato = { aberta: true, prop: 'PEC 26/2026', total: 28, votaram: 25, naoVotaram: ['Marreca Filho (MA)', 'Olival Marques (PA)', 'Tiago Dimas (TO)'], casaRegistrou: 456, casaTotal: 513 };
const enc = F.formatarAcompanhamento(retrato, { estado: 'encerrada', titulo: 'PEC Nº 26/2026 - DTQ 10 - PSB', leituraDe: '12:18:28' });
ok(enc.endsWith('• Marreca Filho (MA) – +55-98-98765-4321\n• Olival Marques (PA)\n• Tiago Dimas (TO) – +55-63-99876-5432'), 'acompanhamento no grupo: o celular ao lado do nome; sem cadastro, o nome sozinho');
ok(/• Tiago Dimas \(TO\) – \+55-63-99876-5432/.test(F.formatarAcompanhamento(retrato, { hora: '12:10:00' })), 'também com a votação em curso');
ok(/• Tiago Dimas \(TO\) – \+55-63-99876-5432/.test(F.formatarFaltantes(retrato)) && /• Tiago Dimas \(TO\) – \+55-63-99876-5432/.test(F.formatarFaltantesTexto(retrato)), '/faltamvotar e a pergunta em texto livre também');
ok(!/[*_\[\]`]/.test(enc.split('\n').slice(-3).join('\n')), 'texto puro: nenhuma marcação que possa quebrar a edição da mensagem');

console.log('\n== a ligação no bot ==');
const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
const cmd = idx.slice(idx.indexOf('function soAdminNoPrivado'), idx.indexOf("bot.command('celular',") + 1500);
ok(/String\(ctx\.from\.id\) !== ADMIN_USER_ID/.test(cmd) && /ctx\.chat\.type !== 'private'/.test(cmd), 'só o administrador, só no privado');
ok(/bot\.command\('celulares'/.test(idx) && /bot\.command\('celular'/.test(idx) && /\{ command: 'celulares',/.test(idx) && /'\/celulares — \(admin, privado\)/.test(idx), 'comandos no bot, no menu do administrador e na ajuda');
ok(!/firebase|fbPut|fbPatch/i.test(fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'celulares.js'), 'utf8').replace(/\/\/.*$/gm, '')), 'o módulo não grava nada no Firebase');

fs.rmSync(cfg.DADOS_DIR, { recursive: true, force: true });
console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
