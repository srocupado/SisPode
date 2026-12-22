// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Destaques: a análise gerada pela IA e a gravação da sessão (22/12/2026). Três defeitos que este teste trava:
//   1. a geração gravava a SESSÃO INTEIRA (PUT) e apagava o que os colegas tivessem salvo enquanto o modal estava
//      aberto; o botão "Atualizar Destaques" e "adicionar proposição" faziam o mesmo;
//   2. com outro destaque aberto quando a IA respondia, o texto entrava nos campos dele e era salvo nele;
//   3. com o modal fechado, a sincronização trocava os objetos da sessão e a análise se perdia, com aviso de sucesso.
// Roda o panel.js inteiro com o panel.html (linkedom) e um Firebase em memória que recusa chave inválida, como o real.
// Uso: node testes/destaques-ia-gravacao.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const { parseHTML, DOMParser } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const copia = o => JSON.parse(JSON.stringify(o));

// ---------- Firebase em memória ----------
let db, escritas, fora = 0;
const partes = p => p.split('/').filter(Boolean);
const ler = p => partes(p).reduce((o, k) => (o == null ? null : o[k]), db) ?? null;
const por = (p, v) => { const ks = partes(p); let o = db; for (const k of ks.slice(0, -1)) o = o[k] = o[k] || {}; o[ks.at(-1)] = v; };
const chaveRuim = v => !!v && typeof v === 'object' && Object.entries(v).some(([k, x]) => /[.#$/[\]]/.test(k) || chaveRuim(x));
const resp = (o, status = 200) => ({ ok: status < 400, status, json: async () => copia(o ?? null), text: async () => JSON.stringify(o), headers: { get: () => 'application/json' } });
async function fetchFb(url, op = {}) {
  const u = new URL(String(url)), m = op.method || 'GET', p = decodeURIComponent(u.pathname).replace(/\.json$/, '');
  if (!/firebaseio/.test(u.host)) return resp(null, 503);
  if (m === 'GET') return resp(ler(p));
  if (fora > 0) { fora--; throw new TypeError('Failed to fetch'); }
  const corpo = JSON.parse(op.body || 'null');
  if (m === 'PUT' ? chaveRuim(corpo) : Object.values(corpo).some(chaveRuim)) return resp({ error: 'Invalid data; key' }, 400);
  escritas.push({ m, p, corpo });
  if (m === 'PUT') por(p, corpo); else for (const [k, v] of Object.entries(corpo)) por(`${p}/${k}`, v);
  return resp(corpo);
}

// ---------- o painel ----------
const { document, window, Event } = parseHTML(fs.readFileSync(path.join(RAIZ, 'panel.html'), 'utf8'));
const local = {};
const ctx = { document, window, DOMParser, Event, fetch: fetchFb, URL, TextDecoder, TextEncoder, AbortController, DOMException,
  pdfjsLib: { GlobalWorkerOptions: {} }, console: { log() {}, warn() {}, debug() {}, error() {}, info() {} },
  setTimeout: (f, ms) => setTimeout(f, Math.min(ms || 0, 5)), clearTimeout, setInterval: () => 0, clearInterval() {},
  btoa: s => Buffer.from(s, 'latin1').toString('base64'), localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  chrome: { storage: { local: { get: (_k, cb) => cb({ ...local }), set: (o, cb) => { Object.assign(local, copia(o)); cb && cb(); } } }, runtime: { getURL: p => p, getManifest: () => ({ version: '0' }) }, tabs: { create() {} } },
  alert() {}, confirm: () => false, prompt: () => null, docx: {} };
ctx.globalThis = ctx; vm.createContext(ctx);
vm.runInContext(['pauta-parser.js', 'mpv.js', 'panel.js', 'destaques-cruzados.js'].map(f => fs.readFileSync(path.join(RAIZ, f), 'utf8')).join('\n;\n'), ctx, { filename: 'painel.js' });
const av = e => vm.runInContext(e, ctx);
const espera = (ms = 40) => new Promise(r => setTimeout(r, ms));
const D = (numero, x = {}) => ({ numero, autoria: 'X', descricao: 'd', tipo: '', tituloLink: '', urlLink: '', situacao: 'Em tramitação', ativo: true, ...x });
const DEST = i => db.sessoes.s1.proposicoes[0].destaques[i];

async function comecar() {
  db = { sessoes: { s1: { id: 's1', titulo: 'T', data: new Date().toISOString(), proposicoes: [{ sigla: 'PL', numero: 1, ano: 2026, chave: 'PL 1/2026', idCamara: 1, ementa: 'E', ultimaSync: 'x', destaques: [D('DTQ 1'), D('DTQ 2')] }] } } };
  escritas = []; fora = 0;
  av(`app.config = { apiKey: 'k', provedor: 'gemini', modelo: 'm' };
    lerEntradaManual = async () => null; buscarTextoEmenda = async () => ({ tipo: 'emenda', textoCompleto: 't' });
    var __solta, __toasts = [], __camara = []; mostrarToast = (m, t) => __toasts.push([t, m]);
    gerarAnalise = () => new Promise((r, x) => { __solta = v => r(v || { votoSim: 'SIM-1', votoNao: 'NAO-1', explicacao: 'EXPLICACAO DO DTQ 1' }); });
    buscarDestaques = async () => JSON.parse(JSON.stringify(__camara));
    document.getElementById('modal-destaque').style.display = 'none';`);
  av('app').sessaoAtual = av('normalizarSessao')(copia(db.sessoes.s1));
  av(`app.filtroAtual = 'ativos'; app.proposicaoAtiva = app.sessaoAtual.proposicoes[0]; app.destinqueAtivo = null;`);
}
const soltar = async () => { av('__solta()'); await espera(80); };
const semPutDaSessao = () => !escritas.some(e => e.m === 'PUT' && e.p === '/sessoes/s1');

(async () => {
  console.log('== 1. o trabalho dos colegas ==');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera();
  Object.assign(DEST(1), { explicacao: 'DO COLEGA', votoSim: 's' }); DEST(0).orientacao = 'NÃO (colega)';
  db.sessoes.s1.proposicoes.push({ chave: 'PL 9/2026', destaques: [] });
  await soltar();
  ok(DEST(0).explicacao === 'EXPLICACAO DO DTQ 1' && DEST(0).votoSim === 'SIM-1' && DEST(0).votoNao === 'NAO-1', 'a análise gerada chega ao banco');
  ok(DEST(1).explicacao === 'DO COLEGA' && db.sessoes.s1.proposicoes.length === 2, 'a explicação e a proposição que os colegas gravaram durante a geração continuam lá');
  ok(DEST(0).orientacao === 'NÃO (colega)', 'a orientação escrita por um colega no mesmo destaque não é apagada');
  ok(semPutDaSessao() && escritas.length === 1, 'uma gravação só, do destaque gerado; nenhum PUT da sessão');
  ok(document.getElementById('campo-explicacao').value === 'EXPLICACAO DO DTQ 1' && /sucesso/.test(av('__toasts').at(-1)[1]), 'o destaque aberto mostra a análise');

  console.log('== 2. outro destaque aberto quando a IA responde ==');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera();
  av(`fecharModal('modal-destaque'); abrirDestaque(1)`); await soltar();
  ok(!document.getElementById('campo-explicacao').value && !document.getElementById('campo-voto-sim').value, 'os campos do DTQ 2 ficam como estavam');
  ok(DEST(0).explicacao === 'EXPLICACAO DO DTQ 1' && !DEST(1).explicacao, 'a análise vai para o DTQ 1, onde a geração começou');
  ok(/DTQ 1 do PL 1\/2026/.test(av('__toasts').at(-1)[1]), 'o aviso diz de qual destaque é a análise');

  console.log('== 3. modal fechado e sessão sincronizada antes da resposta ==');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera();
  av(`fecharModal('modal-destaque')`);
  const nova = av('normalizarSessao')(copia(db.sessoes.s1));   // o que a sincronização de 20 s faz
  av('app').sessaoAtual = nova; av('app').proposicaoAtiva = nova.proposicoes[0];
  await soltar();
  ok(nova.proposicoes[0].destaques[0].explicacao === 'EXPLICACAO DO DTQ 1', 'a análise aparece na tela');
  ok(DEST(0).explicacao === 'EXPLICACAO DO DTQ 1', 'e no banco');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera();
  av(`fecharModal('modal-destaque'); app.sessaoAtual = { id: 's2', titulo: 'Outra', proposicoes: [] }; app.proposicaoAtiva = null;`); await soltar();
  ok(DEST(0).explicacao === 'EXPLICACAO DO DTQ 1' && !db.sessoes.s2, 'com outra sessão aberta, a análise vai para a sessão de origem');

  console.log('== 4. Firebase fora ==');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera(); fora = 2; await soltar();
  ok(DEST(0).explicacao === 'EXPLICACAO DO DTQ 1' && /sucesso/.test(av('__toasts').at(-1)[1]), 'falha passageira: tenta de novo e grava');
  await comecar();
  av('abrirDestaque(0)'); av('void gerarExplicacaoIA()'); await espera(); fora = 9; await soltar();
  ok(!DEST(0).explicacao && av('__toasts').at(-1)[0] === 'aviso' && /só neste computador/.test(av('__toasts').at(-1)[1]), 'sem gravar, o aviso não diz que deu certo');
  ok(av('_opsSessaoEmVoo') === 0, 'a trava da sincronização é solta mesmo na falha');

  console.log('== 5. "Atualizar Destaques" e adicionar proposição ==');
  await comecar();
  DEST(1).explicacao = 'DO COLEGA'; db.sessoes.s1.proposicoes.push({ chave: 'PL 9/2026', destaques: [D('DTQ 1', { explicacao: 'COLEGA 9' })] });
  av('__camara = ' + JSON.stringify([D('DTQ 1', { situacao: 'Retirado', ativo: false }), D('DTQ 2'), D('DTQ 3')]));
  await av('atualizarDestaques()');
  ok(semPutDaSessao() && DEST(1).explicacao === 'DO COLEGA' && db.sessoes.s1.proposicoes[1].destaques[0].explicacao === 'COLEGA 9', 'o botão não toca no trabalho dos colegas');
  ok(DEST(0).situacao === 'Retirado' && DEST(0).ativo === false && DEST(2)?.numero === 'DTQ 3', 'situação nova e destaque novo entram');
  ok(av('app.proposicaoAtiva.destaques.length') === 3, 'e aparecem na tela');
  av('__camara = []'); await av('atualizarDestaques()');
  ok(av('app.proposicaoAtiva.destaques.length') === 3 && db.sessoes.s1.proposicoes[0].destaques.length === 3 && /veio sem destaques/.test(av('__toasts').at(-1)[1]), 'página vazia da Câmara não apaga a lista');
  await comecar();
  db.sessoes = {}; av('__camara = ' + JSON.stringify([D('DTQ 5')])); await av('atualizarDestaques()');
  ok(db.sessoes.s1?.proposicoes[0].destaques[0].numero === 'DTQ 5', 'sessão que ainda não está no servidor é gravada pelo botão');
  escritas = []; db.sessoes = {}; await av('atualizarDestaquesDeTodos()');
  ok(!escritas.length, 'a conferência automática não recria sessão apagada');
  await comecar();
  DEST(1).explicacao = 'DO COLEGA'; av(`buscarProposicaoAPI = async () => ({ id: 7, ementa: 'Nova', autor: 'Z', statusDesc: 'p' }); document.getElementById('add-prop-input').value = 'PL 7/2026';`);
  await av('adicionarProposicaoManual()');
  ok(semPutDaSessao() && DEST(1).explicacao === 'DO COLEGA' && db.sessoes.s1.proposicoes[1]?.chave === 'PL 7/2026' && db.sessoes.s1.proposicoes[1].ementa === 'Nova', 'proposição adicionada entra no fim, sem regravar a sessão');

  console.log('== 6. destaque que cita outra proposição ==');
  await comecar();
  DEST(1).explicacao = 'DO COLEGA';
  await av(`dcGravarEscolha(app.sessaoAtual, app.proposicaoAtiva, dcChaveSegura('PEC 26/2026'), 'usar')`);
  ok(db.sessoes.s1.proposicoes[0].cruzamentos?.['PEC-26-2026'] === 'usar' && DEST(1).explicacao === 'DO COLEGA' && semPutDaSessao(), 'a escolha é gravada com chave válida e sem regravar a sessão');

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
