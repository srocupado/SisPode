// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Atualização automática dos destaques (17/12/2026): com o módulo aberto, todos os itens da sessão são conferidos
// na Câmara a cada 2 minutos (e no botão "Atualizar todos"). No Firebase vão só os campos da Câmara, num PATCH
// multi-caminho — a explicação, os votos e a orientação de um colega nunca são sobrescritos.
// Uso: node testes/destaques-atualizacao-automatica.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'panel.js'), 'utf8');
const html = fs.readFileSync(path.join(RAIZ, 'panel.html'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const chamadas = [];
let camara = {}, remoto = null, falhaCamara = new Set();
const fetchStub = async (url, op = {}) => {
  chamadas.push({ url, metodo: op.method || 'GET', corpo: op.body ? JSON.parse(op.body) : null });
  if (url.endsWith('/proposicoes.json')) return { ok: true, json: async () => JSON.parse(JSON.stringify(remoto)) };
  return { ok: true, json: async () => ({}) };
};
const ctx = {
  app: { sessaoAtual: null, proposicaoAtiva: null },
  document: { hidden: false, getElementById: () => null },
  toasts: [], locais: 0, renders: 0,
};
const F = new Function('ctx', 'fetch', 'camara', 'falhaCamara', `
  const app = ctx.app, document = ctx.document, FIREBASE_URL = 'https://fb';
  let _opsSessaoEmVoo = 0;
  const buscarDestaques = async id => { if (falhaCamara.has(id)) throw new Error('HTTP 500'); return JSON.parse(JSON.stringify(camara[id] || [])); };
  const mostrarToast = (m, t) => ctx.toasts.push([t, m]);
  const salvarSessaoLocal = async () => { ctx.locais++; };
  const renderizarProposicoesSidebar = () => { ctx.renders++; };
  const renderizarDestaques = () => {};
  const setTimeout = (f) => f();
  ${trecho(/function ehRequerimentoUrgencia\(p\) \{[\s\S]*?\n}/)}
  ${trecho(/function fbEntradas\(lista\) \{[\s\S]*?\n}/)}
  ${trecho(/function fbProximaPosicao\(lista\) \{[\s\S]*?\n}/)}
  ${trecho(/const INTERVALO_DESTAQUES_MS[\s\S]*?\nfunction tiqueDestaquesAutomatico\(\) \{[\s\S]*?\n}/)}
  return { sessaoRecente, planoDestaquesOficiais, mesclarDestaquesOficiais, atualizarDestaquesDeTodos, INTERVALO_DESTAQUES_MS,
           ops: () => _opsSessaoEmVoo };`)(ctx, fetchStub, camara, falhaCamara);

ok(F.INTERVALO_DESTAQUES_MS === 120000, 'intervalo de 2 minutos');
const agora = new Date('2026-12-17T15:00:00Z');
ok(F.sessaoRecente({ data: '2026-12-17T12:00:00.000Z' }, agora) && F.sessaoRecente({ data: '2026-12-15T12:00:00.000Z' }, agora)
   && !F.sessaoRecente({ data: '2026-12-10T12:00:00.000Z' }, agora), 'conferência automática só para sessão de hoje ou dos 2 dias anteriores');

const D = (numero, situacao = 'Em tramitação', ativo = true, extra = {}) =>
  ({ numero, autoria: 'PL', descricao: 'Destaque ' + numero, tipo: '161, II', tituloLink: '', urlLink: '', situacao, ativo, ...extra });

// plano: muda situação, acrescenta novo, marca sumido, preserva anotações
const remotos = [D('DTQ 1', 'Em tramitação', true, { explicacao: 'do colega', votoSim: 's', votoNao: 'n', orientacao: 'SIM' }), D('DTQ 2'), D('DTQ 3')];
const plano = F.planoDestaquesOficiais('4', remotos, [D('DTQ 1', 'Retirado', false), D('DTQ 2'), D('DTQ 9')]);
ok(plano['proposicoes/4/destaques/0/situacao'] === 'Retirado' && plano['proposicoes/4/destaques/0/ativo'] === false, 'situação nova da Câmara vai para o servidor');
ok(!Object.keys(plano).some(k => /explicacao|voto|orientacao/.test(k)), 'explicação, votos e orientação nunca entram no plano');
ok(!Object.keys(plano).some(k => k.startsWith('proposicoes/4/destaques/1/')), 'destaque igual ao do servidor: nada a gravar');
ok(plano['proposicoes/4/destaques/3']?.numero === 'DTQ 9', 'destaque novo entra no fim da lista');
ok(plano['proposicoes/4/destaques/2/ativo'] === false && plano['proposicoes/4/destaques/2/naoLocalizado'] === true, 'destaque que sumiu da página fica inativo (não localizado)');
ok(Object.keys(F.planoDestaquesOficiais('4', remotos, [])).length === 0, 'página vazia para item que tinha destaques: falha da Câmara, nada muda');

// rodada completa
const sess = { id: 'pauta-17-12-2026', data: '2026-12-17T12:00:00.000Z', proposicoes: [
  { chave: 'PL-1-2026', sigla: 'PL', idCamara: 11, destaques: [], ultimaSync: null },
  { chave: 'PL-2-2026', sigla: 'PL', idCamara: 22, destaques: [D('DTQ 1', 'Em tramitação', true, { explicacao: 'local' })], ultimaSync: '2026-12-17T10:00:00Z' },
  { chave: 'REQ-4689-2026', sigla: 'REQ', idCamara: 22, projetoUrgenciado: { sigla: 'PL', numero: '2', ano: '2026' }, destaques: [] },
  { chave: 'PL-3-2026', sigla: 'PL', idCamara: null, destaques: [] },
  { chave: 'PL-4-2026', sigla: 'PL', idCamara: 44, destaques: [D('DTQ 1')], ultimaSync: '2026-12-17T10:00:00Z' },
] };
ctx.app.sessaoAtual = sess;
camara[11] = [D('DTQ 1')];
camara[22] = [D('DTQ 1', 'Mantido o Texto', false)];
falhaCamara.add(44);
remoto = [
  { chave: 'PL-1-2026', destaques: null, ultimaSync: null },
  { chave: 'PL-2-2026', destaques: [D('DTQ 1', 'Em tramitação', true, { explicacao: 'gravada agora por um colega' })], ultimaSync: 'x' },
  { chave: 'REQ-4689-2026', destaques: [] },
  { chave: 'PL-3-2026' },
  { chave: 'PL-4-2026', destaques: [D('DTQ 1')], ultimaSync: 'x' },
];
(async () => {
  const res = await F.atualizarDestaquesDeTodos({ manual: true });
  const consultas = chamadas.filter(c => !c.url.startsWith('https://fb'));
  ok(res && res.conferidas === 2 && res.falhas === 1, `confere só itens com id e que não são requerimento de urgência (${JSON.stringify(res)})`);
  const patches = chamadas.filter(c => c.metodo === 'PATCH');
  const puts = chamadas.filter(c => c.metodo === 'PUT');
  ok(patches.length === 1 && patches[0].url === 'https://fb/sessoes/pauta-17-12-2026.json' && !puts.length, 'um PATCH multi-caminho no nó da sessão, nenhum PUT da sessão inteira');
  const corpo = patches[0]?.corpo || {};
  ok(corpo['proposicoes/0/destaques/0']?.numero === 'DTQ 1' && corpo['proposicoes/0/ultimaSync'], 'PL sem destaques recebe o destaque novo');
  ok(corpo['proposicoes/1/destaques/0/situacao'] === 'Mantido o Texto' && !('proposicoes/1/destaques/0/explicacao' in corpo), 'situação atualizada sem tocar na explicação do colega');
  ok(!Object.keys(corpo).some(k => k.startsWith('proposicoes/2/') || k.startsWith('proposicoes/4/')), 'requerimento e item que falhou na Câmara ficam como estão');
  const p2 = sess.proposicoes[1].destaques[0];
  ok(p2.situacao === 'Mantido o Texto' && p2.ativo === false && p2.explicacao === 'local', 'cópia local atualizada no lugar, com as anotações');
  ok(sess.proposicoes[0].destaques.length === 1 && sess.proposicoes[0].ultimaSync, 'cópia local: destaque novo e data da conferência (abrir o PL não busca de novo)');
  ok(ctx.locais === 1 && ctx.renders >= 1 && F.ops() === 0, 'salva local, redesenha a lista e libera o sync de 20 s');
  ok(ctx.toasts.length === 1 && /2 proposições conferidas.*2 com destaque novo ou mudado.*1 sem resposta/.test(ctx.toasts[0][1]), `aviso do botão (${ctx.toasts[0]?.[1]})`);
  // segunda rodada sem mudanças: nada gravado
  chamadas.length = 0; remoto[0].destaques = [D('DTQ 1')]; remoto[0].ultimaSync = 'x'; remoto[1].destaques[0] = { ...remoto[1].destaques[0], situacao: 'Mantido o Texto', ativo: false };
  await F.atualizarDestaquesDeTodos();
  ok(!chamadas.some(c => c.metodo === 'PATCH'), 'nada mudou na Câmara: nenhuma escrita no Firebase');
  ok(ctx.toasts.length === 1, 'rodada automática não mostra aviso');
  // sessão trocada no meio
  chamadas.length = 0;
  const outra = { ...sess, id: 'outra' };
  const p = F.atualizarDestaquesDeTodos(); ctx.app.sessaoAtual = outra; await p;
  ok(!chamadas.some(c => c.metodo === 'PATCH'), 'sessão trocada no meio da conferência: nada é gravado');

  // ligações
  ok(/app\.destaquesTimer = setInterval\(tiqueDestaquesAutomatico, INTERVALO_DESTAQUES_MS\)/.test(src) && /clearInterval\(app\.destaquesTimer\)/.test(src), 'timer de 2 min liga com o sync e para ao voltar à home');
  ok(/if \(!app\.sessaoAtual \|\| document\.hidden \|\| !sessaoRecente\(app\.sessaoAtual\)\) return;/.test(src), 'automático só com a aba visível e sessão recente');
  ok(/id="btn-atualizar-todos"/.test(html) && /getElementById\('btn-atualizar-todos'\)\s*\n?\s*\?\.addEventListener\('click', \(\) => atualizarDestaquesDeTodos\(\{ manual: true \}\)\)/.test(src), 'botão "Atualizar todos" na lista lateral');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
