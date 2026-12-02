// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Mensagem "Projetos do Podemos" da Reunião de Líderes (02/12/2026): autoria do requerimento de urgência e do
// recurso, autoria × coautoria do Podemos no padrão do Plenário, nomes da bancada em negrito e ementa numa linha.
// A Câmara é simulada: o teste confere a regra, não a rede.
//
// Uso: node testes/lideres-mensagem-podemos.test.js
const fs = require('fs'), path = require('path');
const pdfjs = require(path.join(__dirname, '..', 'bot', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.js'));
const fonte = fs.readFileSync(path.join(__dirname, '..', 'lideres.js'), 'utf8');
const elStub = () => ({ style: {}, textContent: '', value: '', classList: { add() {}, remove() {}, toggle() {} }, querySelectorAll: () => [], addEventListener() {} });

// ---- Câmara de mentira ----
const BANCADA = ['Felipe Becari', 'Delegado Palumbo', 'Marreca Filho', 'Rodrigo Gambale'];
const PROPS = [   // o que /proposicoes?siglaTipo=…&numero=…&ano=… devolve
  { id: 1, siglaTipo: 'REQ', numero: 100, ano: 2026, ementa: 'Requer regime de urgência para apreciação do Projeto de Lei 10/2026.' },
  { id: 2, siglaTipo: 'REQ', numero: 200, ano: 2026, ementa: 'Requer, nos termos do art. 155, urgência para a Mensagem nº 5, de 2026.' },
  // o mesmo número em comissões: só o de urgência interessa
  { id: 30, siglaTipo: 'REQ', numero: 37, ano: 2026, ementa: 'Requer a realização de audiência pública.' },
  { id: 31, siglaTipo: 'REQ', numero: 37, ano: 2026, ementa: 'Requer urgência para o Projeto de Lei nº 30, de 2026.' },
  { id: 4, siglaTipo: 'REC', numero: 11, ano: 2026, ementa: 'Recurso contra a tramitação conclusiva do Projeto de Lei nº 4.262/2023.' },
  { id: 5, siglaTipo: 'REQ', numero: 500, ano: 2026, ementa: 'Requer urgência para o PL 50/2026.' },
  { id: 6, siglaTipo: 'REQ', numero: 600, ano: 2026, ementa: 'Requer urgência para o PL 60/2026.' },
];
const dep = (nome, ordem) => ({ nome, ordemAssinatura: ordem, uri: `https://dadosabertos.camara.leg.br/api/v2/deputados/${1000 + ordem}` });
const AUTORES = {
  1: [dep('Fulano de Tal', 1), dep('Beltrano', 2)],                       // ninguém do Podemos
  2: [dep('Sicrano', 1), dep('Rodrigo Gambale', 2)],                      // Podemos coautor do requerimento
  30: [dep('Delegado Palumbo', 1)],                                        // o REQ errado (audiência): não pode ser lido
  31: [dep('Outro Deputado', 1)],
  4: [dep('Ana Pimentel', 1), dep('Alguém', 2), dep('Mais Um', 3)],
  5: [dep('Delegado Palumbo', 1), dep('Felipe Becari', 2), dep('Terceiro', 3)],   // Podemos autor e coautor
  6: [dep('Qualquer', 1)],
};
let foraDoAr = new Set(), chamadas = [];
const resp = (dados, okk = true) => ({ ok: okk, status: okk ? 200 : 503, json: async () => ({ dados }), text: async () => '' });
const fetchFalso = async (url, opt = {}) => {
  url = String(url); chamadas.push(url);
  if (opt.method && opt.method !== 'GET') return resp(null);                 // gravações: aceitas e ignoradas
  let m;
  if ((m = url.match(/proposicoes\?siglaTipo=(\w+)&numero=(\d+)&ano=(\d+)/))) {
    if (foraDoAr.has(`${m[1]} ${m[2]}/${m[3]}`)) return resp(null, false);
    return resp(PROPS.filter(p => p.siglaTipo === m[1] && p.numero === +m[2] && p.ano === +m[3]));
  }
  if ((m = url.match(/proposicoes\/(\d+)\/autores/))) return resp(AUTORES[m[1]] || []);
  if (/deputados\?siglaPartido=/.test(url)) return resp(BANCADA.map(nome => ({ nome })));
  return resp(null, false);
};
const sb = { document: { addEventListener() {}, getElementById: () => elStub(), querySelectorAll: () => [], querySelector: () => null, createElement: () => elStub(), body: { appendChild() {}, removeChild() {} } },
  chrome: { runtime: { getURL: x => x }, storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() } } },
  pdfjsLib: { GlobalWorkerOptions: {}, getDocument: pdfjs.getDocument }, window: {}, fetch: fetchFalso,
  btoa: s => Buffer.from(s, 'binary').toString('base64'), console, setTimeout, clearTimeout, DOMException: globalThis.DOMException, XLSX: undefined,
  navigator: { clipboard: { writeText: async () => {} } } };
const ex = ['app', 'montarMensagemPodemos', 'apurarAutoriasDaMensagem', 'itensNaMensagemPodemos', 'itemDoPodemosLideres', 'papeisPodemos'];
const L = new Function(...Object.keys(sb), `${fonte}\n; return { ${ex.join(', ')} };`)(...Object.values(sb));
let falhas = 0; const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const bloco = (msg, n) => (String(msg || '').split('\n\n').find(b => b.startsWith(`* *Item ${n} `)) || '');

(async () => {
  const item = (numItem, chave, extra = {}) => ({ numItem: String(numItem), chave, celulaProp: chave, ementa: 'Ementa.', fatosV: 1, apensadosPodemos: [], ...extra });
  L.app.reuniao = { id: 't', titulo: 'T', itens: [
    // 1: projeto do Podemos (coautor), requerimento de terceiros
    item(1, 'PL 10/2026', { autoriaPdf: 'Rubens Bueno e Marreca Filho', autoresApi: ['Marreca Filho', 'Rubens Bueno'], autoriaPodemos: true, autoriaPrincipalPodemos: false,
      autoresPodemos: ['Marreca Filho'], autoresPodemosPapel: { coautores: ['Marreca Filho'] }, situacao: 'Urgência aprovada (REQ. 100/2026)' }),
    // 2: mensagem do Executivo; só o requerimento tem assinatura do Podemos
    item(2, 'MSC 5/2026', { autoriaPdf: 'Poder Executivo', autoresApi: ['Poder Executivo'], autoriaPodemos: false, situacao: 'Requerimento de urgência apresentado (REQ n. 200/2026)' }),
    // 3: número de requerimento repetido em comissão; ninguém do Podemos no de urgência
    item(3, 'PL 30/2026', { autoriaPdf: 'Autor Qualquer', autoriaPodemos: false, situacao: 'Requerimento de urgência apresentado (REQ n. 37/2026)' }),
    // 4: recurso; a coluna de autoria da lista é a do RECURSO, e o Podemos está no projeto
    item(4, 'PL 4262/2023', { celulaProp: 'REC 11/2026 (Principal: PL 4262/2023)', autoriaPdf: 'Ana Pimentel e outros', autoresApi: ['Felipe Becari', 'Marcelo Queiroz'],
      autoriaPodemos: true, autoriaPrincipalPodemos: false, autoresPodemos: ['Felipe Becari'], autoresPodemosPapel: { coautores: ['Felipe Becari'] },
      situacao: 'Não há requerimento de urgência apresentado.' }),
    // 5: Podemos autor do projeto, autor e coautor do requerimento; ementa com linha em branco
    item(5, 'PL 50/2026', { autoriaPdf: 'Delegado Palumbo', autoresApi: ['Delegado Palumbo'], autoriaPodemos: true, autoriaPrincipalPodemos: true, autoresPodemos: ['Delegado Palumbo'],
      autoresPodemosPapel: { autor: ['Delegado Palumbo'] }, ementa: 'Declara direitos.\n\nNOVA EMENTA: Dispõe sobre a atenção.', regimePdf: 'REQ 500/2026',
      situacao: 'Requerimento de urgência apresentado (REQ n. 500/2026)', apensadosPodemos: [{ chave: 'PL 808/2026', autores: ['Delegado Palumbo'] }] }),
    // 6: nada do Podemos
    item(6, 'PL 60/2026', { autoriaPdf: 'Sem Relação', autoriaPodemos: false, situacao: 'Urgência aprovada (REQ. 600/2026)' }),
  ] };

  console.log('== antes de conferir as assinaturas ==');
  ok(L.itensNaMensagemPodemos(L.montarMensagemPodemos()) === 3, 'só os itens do Podemos pela matéria (1, 4 e 5)');

  console.log('\n== conferência ==');
  const r = await L.apurarAutoriasDaMensagem();
  ok(r.mudou && !r.incertos.length, 'assinaturas buscadas, nada incerto');
  const msg = L.montarMensagemPodemos();
  ok(L.itensNaMensagemPodemos(msg) === 4, 'o item 2 entra pelo requerimento de urgência assinado pelo Podemos');
  ok(!bloco(msg, 3) && !bloco(msg, 6), 'itens sem ligação com o Podemos continuam fora');
  ok(!L.itemDoPodemosLideres(L.app.reuniao.itens[1]), 'a tarja do PDF não muda: o item 2 só é do Podemos para a mensagem');

  console.log('\n== formato ==');
  const b1 = bloco(msg, 1).split('\n');
  ok(b1[1] === 'Autoria do REQ 100/2026: Fulano de Tal e outros', `requerimento de terceiros: 1º signatário "e outros" (${b1[1]})`);
  ok(b1[2] === 'Coautoria do PL 10/2026: *Marreca Filho*', `projeto: só o nome do Podemos, como coautor e em negrito (${b1[2]})`);
  const b2 = bloco(msg, 2).split('\n');
  ok(b2[1] === 'Coautoria do REQ 200/2026: *Rodrigo Gambale*' && b2[2] === 'Autoria do MSC 5/2026: Poder Executivo', `Podemos coautor do requerimento; autoria completa da matéria (${b2[1]} | ${b2[2]})`);
  const b4 = bloco(msg, 4).split('\n');
  ok(b4[0] === '* *Item 4 - REC 11/2026 (Principal: PL 4262/2023)*' && b4[1] === 'Autoria do recurso: Ana Pimentel e outros' && b4[2] === 'Coautoria do PL 4262/2023: *Felipe Becari*',
     `recurso: autoria do recurso e, em seguida, a do projeto (${b4.slice(1, 3).join(' | ')})`);
  const b5 = bloco(msg, 5).split('\n');
  ok(b5[1] === 'Autoria do REQ 500/2026: *Delegado Palumbo*' && b5[2] === 'Coautoria do REQ 500/2026: *Felipe Becari*' && b5[3] === 'Autoria do PL 50/2026: *Delegado Palumbo*',
     'Podemos autor e coautor do requerimento e autor do projeto: três linhas, só nomes da bancada');
  ok(b5[4] === 'Ementa: Declara direitos. NOVA EMENTA: Dispõe sobre a atenção.', `ementa numa linha só (${b5[4]})`);
  ok(/^Apensado do Podemos: PL 808\/2026 \(\*Delegado Palumbo\*\)$/m.test(bloco(msg, 5)), 'autor do apensado em negrito');
  ok(!/\n\n\n/.test(msg) && msg.split('\n\n').length === 5, 'um bloco por item, sem linha em branco dentro do bloco');

  console.log('\n== requerimento com número repetido ==');
  ok(L.app.reuniao.itens[2].reqUrgAut?.primeiro === 'Outro Deputado', 'vale o requerimento de URGÊNCIA, não o de comissão com o mesmo número');

  console.log('\n== guarda e reaproveita ==');
  chamadas = [];
  const r2 = await L.apurarAutoriasDaMensagem();
  ok(!r2.mudou && !chamadas.length, 'segunda cópia não consulta a Câmara de novo');
  L.app.reuniao.itens[5].situacao = 'Urgência aprovada (REQ. 500/2026)';   // a situação passou a citar outro requerimento
  await L.apurarAutoriasDaMensagem();
  ok(L.app.reuniao.itens[5].reqUrgAut.rotulo === 'REQ 500/2026' && !!bloco(L.montarMensagemPodemos(), 6), 'requerimento novo na situação: busca de novo, e o item entra');

  console.log('\n== consulta que falha ==');
  L.app.reuniao.itens.push(item(7, 'PL 70/2026', { autoriaPdf: 'X', autoriaPodemos: false, situacao: 'Requerimento de urgência apresentado (REQ n. 700/2026)' }));
  foraDoAr = new Set(['REQ 700/2026']);
  const r3 = await L.apurarAutoriasDaMensagem();
  ok(r3.incertos.join() === 'REQ 700/2026' && L.app.reuniao.itens[6].reqUrgAut === undefined, 'falha vira aviso e nada é guardado (não é "ninguém assinou")');
  foraDoAr = new Set();
  await L.apurarAutoriasDaMensagem();
  ok(L.app.reuniao.itens[6].reqUrgAut?.total === 0, 'requerimento que a Câmara não tem: conferido, sem assinaturas, e não é buscado a cada cópia');

  console.log('\n== autor × coautor ==');
  const p = L.papeisPodemos([{ nome: 'A', ordem: 2, isPodemos: true }, { nome: 'B', ordem: 1, isPodemos: true }, { nome: 'C', ordem: 3, isPodemos: false }]);
  ok(p.autor.join() === 'B' && p.coautores.join() === 'A', '1º signatário é autor; os demais do Podemos, coautores');
  ok(L.papeisPodemos([{ nome: 'A', isPodemos: true }]).autor.join() === 'A', 'sem ordem de assinatura: autor');

  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
