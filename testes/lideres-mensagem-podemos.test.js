// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Mensagem "Projetos do Podemos" da Reunião de Líderes (02/12/2026): autoria do recurso e do projeto, autoria ×
// coautoria do Podemos no padrão do Plenário, PEC só com o 1º signatário da bancada, nomes em negrito e ementa
// numa linha. A autoria do requerimento de urgência chegou a sair na mensagem e foi retirada no mesmo dia.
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
  { id: 4, siglaTipo: 'REC', numero: 11, ano: 2026, ementa: 'Recurso contra a tramitação conclusiva do Projeto de Lei nº 4.262/2023.' },
  { id: 7, siglaTipo: 'REC', numero: 12, ano: 2026, ementa: 'Recurso contra a tramitação conclusiva do PL 90/2026.' },
  { id: 25, siglaTipo: 'PEC', numero: 25, ano: 2022, ementa: 'PEC assinada por 188 deputados.' },
  { id: 26, siglaTipo: 'PEC', numero: 26, ano: 2022, ementa: 'PEC com o Podemos na frente.' },
];
const dep = (nome, ordem) => ({ nome, ordemAssinatura: ordem, uri: `https://dadosabertos.camara.leg.br/api/v2/deputados/${1000 + ordem}` });
const AUTORES = {
  4: [dep('Ana Pimentel', 1), dep('Alguém', 2), dep('Mais Um', 3)],
  7: [dep('Outro Autor', 1), dep('Rodrigo Gambale', 2)],                   // Podemos assina o recurso
  25: [dep('Hildo Rocha', 1), dep('Marreca Filho', 2), dep('Felipe Becari', 3)],   // Podemos só acompanha
  26: [dep('Delegado Palumbo', 1), dep('Marreca Filho', 2)],                // 1º signatário do Podemos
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
const ex = ['app', 'montarMensagemPodemos', 'apurarAutoriasDaMensagem', 'itensNaMensagemPodemos', 'itemDoPodemosLideres', 'papeisPodemos', 'linhaHTML', '_htmlImpressaoLideres'];
const L = new Function(...Object.keys(sb), `${fonte}\n; return { ${ex.join(', ')} };`)(...Object.values(sb));
let falhas = 0; const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const bloco = (msg, n) => (String(msg || '').split('\n\n').find(b => b.startsWith(`* *Item ${n} `)) || '');

(async () => {
  const item = (numItem, chave, extra = {}) => ({ numItem: String(numItem), chave, celulaProp: chave, ementa: 'Ementa.', fatosV: 1, apensadosPodemos: [], ...extra });
  L.app.reuniao = { id: 't', titulo: 'T', itens: [
    // 1: projeto com coautor do Podemos e requerimento de urgência na situação
    item(1, 'PL 10/2026', { autoriaPdf: 'Rubens Bueno e Marreca Filho', autoresApi: ['Marreca Filho', 'Rubens Bueno'], autoriaPodemos: true, autoriaPrincipalPodemos: false,
      autoresPodemos: ['Marreca Filho'], autoresPodemosPapel: { coautores: ['Marreca Filho'] }, situacao: 'Urgência aprovada (REQ. 100/2026)' }),
    // 2: nada do Podemos na matéria; o requerimento de urgência não põe o item na mensagem
    item(2, 'MSC 5/2026', { autoriaPdf: 'Poder Executivo', autoresApi: ['Poder Executivo'], autoriaPodemos: false, situacao: 'Requerimento de urgência apresentado (REQ n. 200/2026)' }),
    // 3: PEC em que o Podemos só assina junto — não é item do Podemos
    item(3, 'PEC 30/2026', { autoriaPdf: 'Hildo Rocha e outros', autoriaPodemos: true, autoriaPrincipalPodemos: false, autoresPodemos: ['Marreca Filho', 'Felipe Becari'],
      autoresPodemosPapel: { coautores: ['Marreca Filho', 'Felipe Becari'] }, situacao: 'Não há requerimento de urgência apresentado.' }),
    // 4: recurso; a coluna de autoria da lista é a do RECURSO, e o Podemos está no projeto
    item(4, 'PL 4262/2023', { celulaProp: 'REC 11/2026 (Principal: PL 4262/2023)', autoriaPdf: 'Ana Pimentel e outros', autoresApi: ['Felipe Becari', 'Marcelo Queiroz'],
      autoriaPodemos: true, autoriaPrincipalPodemos: false, autoresPodemos: ['Felipe Becari'], autoresPodemosPapel: { coautores: ['Felipe Becari'] },
      situacao: 'Não há requerimento de urgência apresentado.' }),
    // 5: Podemos autor do projeto; ementa com linha em branco; apensado comum
    item(5, 'PL 50/2026', { autoriaPdf: 'Delegado Palumbo', autoresApi: ['Delegado Palumbo'], autoriaPodemos: true, autoriaPrincipalPodemos: true, autoresPodemos: ['Delegado Palumbo'],
      autoresPodemosPapel: { autor: ['Delegado Palumbo'] }, ementa: 'Declara direitos.\n\nNOVA EMENTA: Dispõe sobre a atenção.', regimePdf: 'REQ 500/2026',
      situacao: 'Requerimento de urgência apresentado (REQ n. 500/2026)', apensadosPodemos: [{ chave: 'PL 808/2026', autores: ['Delegado Palumbo'] }] }),
    // 6: PEC de terceiros com duas PECs apensadas — numa o Podemos só acompanha, na outra é o 1º signatário
    item(6, 'PEC 60/2019', { autoriaPdf: 'Pedro Uczai e Reginaldo Lopes', autoriaPodemos: false, situacao: 'Não há requerimento de urgência apresentado.',
      apensacao: 'Sem apensação.\nApensado do Podemos: PEC 25/2022 (Marreca Filho, Felipe Becari); PEC 26/2022 (Delegado Palumbo, Marreca Filho).',
      apensadosPodemos: [{ chave: 'PEC 25/2022', autores: ['Marreca Filho', 'Felipe Becari'] }, { chave: 'PEC 26/2022', autores: ['Delegado Palumbo', 'Marreca Filho'] }] }),
    // 7: PEC de terceiros cuja única apensada tem o Podemos só como signatário — sai da mensagem
    item(7, 'PEC 70/2019', { autoriaPdf: 'Fulano', autoriaPodemos: false, apensadosPodemos: [{ chave: 'PEC 25/2022', autores: ['Marreca Filho', 'Felipe Becari'] }],
      apensacao: 'Principal (com apensados).\nApensado do Podemos: PEC 25/2022 (Marreca Filho, Felipe Becari).' }),
    // 8: PEC com o Podemos como 1º signatário e outro deputado da bancada assinando junto
    item(8, 'PEC 80/2026', { autoriaPdf: 'Delegado Palumbo e outros', autoriaPodemos: true, autoriaPrincipalPodemos: true, autoresPodemos: ['Delegado Palumbo', 'Marreca Filho'],
      autoresPodemosPapel: { autor: ['Delegado Palumbo'], coautores: ['Marreca Filho'] } }),
    // 9: recurso assinado por deputado do Podemos, projeto de terceiros
    item(9, 'PL 90/2026', { celulaProp: 'REC 12/2026 (Principal: PL 90/2026)', autoriaPdf: 'Outro Autor e outros', autoresApi: ['Autor do Projeto'], autoriaPodemos: false }),
    // 10: sem relação (mantém a numeração dos casos seguintes)
    item(10, 'PL 100/2026', { autoriaPdf: 'Sem Relação', autoriaPodemos: false }),
    // 11: a coluna de apensação foi editada pelo analista — não é reescrita
    item(11, 'PEC 110/2019', { autoriaPdf: 'Y', autoriaPodemos: false, apensadosPodemos: [{ chave: 'PEC 25/2022', autores: ['Marreca Filho'] }],
      apensacao: 'Texto do analista: Apensado do Podemos: PEC 25/2022 (Marreca Filho).' }),
  ] };
  const it = n => L.app.reuniao.itens[n - 1];

  console.log('== conferência ==');
  const r = await L.apurarAutoriasDaMensagem();
  ok(r.mudou && !r.incertos.length, 'recursos e PECs apensadas conferidos, nada incerto');
  ok(!chamadas.some(u => /siglaTipo=REQ/.test(u)), 'requerimento de urgência não é mais consultado');
  const msg = L.montarMensagemPodemos();
  ok(L.itensNaMensagemPodemos(msg) === 6 && [1, 4, 5, 6, 8, 9].every(n => bloco(msg, n)), `entram os itens 1, 4, 5, 6, 8 e 9 (${L.itensNaMensagemPodemos(msg)})`);
  ok(!bloco(msg, 2), 'requerimento de urgência não põe o item na mensagem');

  console.log('\n== requerimento de urgência fora da mensagem ==');
  ok(!/REQ \d+\/\d{4}:/.test(msg) && !/Autoria do REQ|Coautoria do REQ/.test(msg), 'nenhuma linha de autoria de requerimento');
  const b1 = bloco(msg, 1).split('\n');
  ok(b1[1] === 'Coautoria: *Marreca Filho*' && /^Situação: Urgência aprovada \(REQ\. 100\/2026\)$/.test(b1[3]), `projeto: só o nome do Podemos, como coautor e em negrito; a situação continua citando o requerimento (${b1[1]})`);

  console.log('\n== recurso ==');
  const b4 = bloco(msg, 4).split('\n');
  ok(b4[0] === '* *Item 4 - REC 11/2026 (Principal: PL 4262/2023)*' && b4[1] === 'Autoria do recurso: Ana Pimentel e outros' && b4[2] === 'Coautoria do PL 4262/2023: *Felipe Becari*',
     `autoria do recurso e, em seguida, a do projeto (${b4.slice(1, 3).join(' | ')})`);
  const b9 = bloco(msg, 9).split('\n');
  ok(b9[1] === 'Coautoria do recurso: *Rodrigo Gambale*' && b9[2] === 'Autoria do PL 90/2026: Autor do Projeto', `recurso assinado pelo Podemos põe o item na mensagem (${b9.slice(1, 3).join(' | ')})`);

  console.log('\n== PEC: só com o 1º signatário do Podemos ==');
  ok(!bloco(msg, 3), 'PEC em que o Podemos só assina junto não é item do Podemos');
  ok(!bloco(msg, 7), 'item cuja única ligação é PEC apensada assinada (não encabeçada) pelo Podemos sai da mensagem');
  const b6 = bloco(msg, 6);
  ok(/^Apensado do Podemos: PEC 26\/2022 \(\*Delegado Palumbo\*\)$/m.test(b6) && !/PEC 25\/2022/.test(b6) && !/Marreca/.test(b6), 'PEC apensada: só a encabeçada pelo Podemos, e só o 1º signatário é nomeado');
  const b8 = bloco(msg, 8).split('\n');
  ok(b8[1] === 'Autoria: *Delegado Palumbo*' && !/Coautoria/.test(bloco(msg, 8)), `PEC do item: só o 1º signatário, sem linha de coautoria (${b8[1]})`);

  console.log('\n== a regra das PECs na tabela, na coluna de apensação e no PDF ==');
  ok(!L.itemDoPodemosLideres(it(3)) && !L.itemDoPodemosLideres(it(7)) && L.itemDoPodemosLideres(it(6)) && L.itemDoPodemosLideres(it(8)),
     'item do Podemos (tarja do PDF): PEC só com o 1º signatário da bancada');
  const t3 = L.linhaHTML(it(3)), t6 = L.linhaHTML(it(6)), t7 = L.linhaHTML(it(7)), t8 = L.linhaHTML(it(8)), t1 = L.linhaHTML(it(1));
  ok(!/lid-badge-pode/.test(t3) && />★ Autoria Podemos</.test(t8), 'tabela: PEC assinada junto perde o selo; PEC encabeçada pelo Podemos tem "★ Autoria Podemos"');
  ok(/Apensado Podemos: PEC 26\/2022/.test(t6) && !/Apensado Podemos: PEC 25\/2022/.test(t6) && !/lid-badge-apens/.test(t7), 'tabela: selo de apensado só para a PEC encabeçada pelo Podemos');
  ok(/>★ Coautoria Podemos</.test(t1), 'tabela: projeto que não é PEC continua com o selo de coautoria');
  ok(it(6).apensacao === 'Sem apensação.\nApensado do Podemos: PEC 26/2022 (Delegado Palumbo).', `coluna de apensação reescrita só com a PEC que vale (${JSON.stringify(it(6).apensacao)})`);
  ok(it(7).apensacao === 'Principal (com apensados).', `…e a linha some quando nenhuma PEC apensada vale (${JSON.stringify(it(7).apensacao)})`);
  ok(it(11).apensacao === 'Texto do analista: Apensado do Podemos: PEC 25/2022 (Marreca Filho).', 'texto que o analista editou não é tocado');
  const pdf = L._htmlImpressaoLideres(L.app.reuniao, null);
  const linhaPdf = n => (pdf.split('<tr').find(l => new RegExp(`class="c-num">${n}<`).test(l)) || '');
  ok(!/class="pode"/.test(linhaPdf(3)) && !/class="pode"/.test(linhaPdf(7)) && /class="pode"/.test(linhaPdf(6)) && /class="pode"/.test(linhaPdf(8)), 'PDF: tarja só nas PECs que valem');
  ok(/★ Autoria Podemos: Delegado Palumbo</.test(linhaPdf(8)) && !/Marreca/.test(linhaPdf(8).split('selo-pode')[1] || ''), 'PDF: o selo da PEC nomeia só o 1º signatário');
  ok(/Apensado Podemos: PEC 26\/2022 \(Delegado Palumbo\)/.test(linhaPdf(6)) && !/PEC 25\/2022/.test(linhaPdf(6).split('selo-apens')[1] || ''), 'PDF: selo do apensado só para a PEC encabeçada, com o 1º signatário');

  console.log('\n== formato ==');
  const b5 = bloco(msg, 5).split('\n');
  ok(b5[1] === 'Autoria: *Delegado Palumbo*', `autor do Podemos em negrito (${b5[1]})`);
  ok(b5[2] === 'Ementa: Declara direitos. NOVA EMENTA: Dispõe sobre a atenção.', `ementa numa linha só (${b5[2]})`);
  ok(/^Apensado do Podemos: PL 808\/2026 \(\*Delegado Palumbo\*\)$/m.test(bloco(msg, 5)), 'apensado que não é PEC: como antes, com o nome em negrito');
  ok(!/\n\n\n/.test(msg) && msg.split('\n\n').length === 7, 'um bloco por item, sem linha em branco dentro do bloco');

  console.log('\n== guarda e reaproveita ==');
  chamadas = [];
  const r2 = await L.apurarAutoriasDaMensagem();
  ok(!r2.mudou && !chamadas.length, 'segunda cópia não consulta a Câmara de novo');

  console.log('\n== consulta que falha ==');
  L.app.reuniao.itens.push(item(12, 'PEC 99/2019', { autoriaPdf: 'X', autoriaPodemos: false, apensadosPodemos: [{ chave: 'PEC 77/2022', autores: ['Marreca Filho'] }] }));
  foraDoAr = new Set(['PEC 77/2022']);
  const r3 = await L.apurarAutoriasDaMensagem();
  ok(r3.incertos.join() === 'PEC 77/2022' && it(12).apensadosPodemos[0].primeiroPodemos === undefined && !bloco(L.montarMensagemPodemos(), 12),
     'falha vira aviso, nada é guardado e a PEC não conferida não entra como se fosse do Podemos');
  foraDoAr = new Set();
  await L.apurarAutoriasDaMensagem();
  ok(it(12).apensadosPodemos[0].primeiroPodemos === false, 'PEC que a Câmara não tem: conferida, sem 1º signatário do Podemos, e não é buscada a cada cópia');

  console.log('\n== autor × coautor ==');
  const p = L.papeisPodemos([{ nome: 'A', ordem: 2, isPodemos: true }, { nome: 'B', ordem: 1, isPodemos: true }, { nome: 'C', ordem: 3, isPodemos: false }]);
  ok(p.autor.join() === 'B' && p.coautores.join() === 'A', '1º signatário é autor; os demais do Podemos, coautores');
  ok(L.papeisPodemos([{ nome: 'A', isPodemos: true }]).autor.join() === 'A', 'sem ordem de assinatura: autor');

  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
