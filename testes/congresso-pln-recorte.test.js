// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Módulo do Congresso: PLN com parecer grande demais para ir como PDF.
//
// O caso: o parecer da CMO ao PLDO 2027 (PAR 63/2026, PLN 2/2026) tem 792 páginas — 28 de relatório e voto, o texto do
// substitutivo, anexos, listas de emendas, duas complementações de voto, o texto final e a página da conclusão. A API da
// Anthropic aceita 600 páginas de PDF por requisição, e a análise do PLN não saía (10/12/2026).
//
// O que este teste trava:
//   1. o limite de páginas de cada provedor, e o motivo dito por extenso;
//   2. o recorte: abertura (até começar o texto normativo), complementações de voto e a página da decisão — pelos títulos
//      em caixa alta, sem confundir com a menção em minúscula no meio do texto;
//   3. a análise em texto: o arquivo NÃO é enviado, o prompt avisa o que ficou de fora, o verificador lê o mesmo recorte,
//      e o registro diz quais páginas foram lidas (sem guardar o texto delas);
//   4. PDF dentro do limite continua indo como arquivo; recusa do provedor por tamanho cai para o texto; outro erro não;
//   5. "PAR 63/2026 - Relatório Geral" é o parecer da comissão, e não um relatório por votar.
// A estrutura do documento de teste é a do PAR 63/2026, conferida no PDF real (na extensão, com o pdf.js, o recorte
// dele sai "1-29, 454-467 e 792").
// Uso: node testes/congresso-pln-recorte.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const { DOMParser, parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const html = fs.readFileSync(path.join(RAIZ, 'congresso.html'), 'utf8');
const { document, window } = parseHTML(html);
const pedidos = [];
const ctx = {
  document, window, DOMParser, URL, console: { log() {}, warn() {}, error() {}, info() {} }, setTimeout, clearTimeout, AbortController,
  TextDecoder, TextEncoder, Blob, Event: window.Event, DOMException,
  chrome: { runtime: { getURL: p => p }, storage: { local: { get: (_k, cb) => cb && cb({}), set: () => {} } } },
  pdfjsLib: { GlobalWorkerOptions: {} }, localStorage: { getItem: () => null, setItem: () => {} }, confirm: () => true, alert: () => {},
  fetch: async (url, init = {}) => { pedidos.push({ m: init.method || 'GET', url: String(url), body: init.body }); return { ok: true, status: 200, json: async () => null }; },
};
ctx.globalThis = ctx; ctx.window = window;
vm.createContext(ctx);
new vm.Script(fs.readFileSync(path.join(RAIZ, 'parecer.js'), 'utf8')).runInContext(ctx);
new vm.Script(fs.readFileSync(path.join(RAIZ, 'congresso.js'), 'utf8')).runInContext(ctx);
const av = e => vm.runInContext(e, ctx);
ctx.__toasts = [];
av('mostrarToast = (m, t) => __toasts.push({ m, t }); sleep = async () => {};');

// O PAR 63/2026 em miniatura: o que cada página traz no alto (o resto é enchimento)
const ench = (n, t) => `${t} ${'Texto corrido da página, com valores e artigos. '.repeat(12)}(${n})`;
function par63() {
  const p = [];
  for (let n = 1; n <= 792; n++) {
    let t = 'art. 10. A execução orçamentária observará o disposto no Anexo III; e a complementação de voto.';
    if (n === 1) t = 'CONGRESSO NACIONAL PARECER (CN) Nº 63, DE 2026 Da COMISSÃO MISTA DE PLANOS, ORÇAMENTOS PÚBLICOS E FISCALIZAÇÃO, sobre Projeto de Lei do Congresso Nacional n° 2, de 2026';
    else if (n === 3) t = 'I. RELATÓRIO O projeto fixa a meta de resultado primário de R$ 73,2 bilhões para 2027.';
    else if (n === 28) t = 'II. VOTO Diante do exposto, somos pela aprovação do PLN 2/2026 na forma do substitutivo. Senador Eduardo Gomes, Relator';
    else if (n === 29) t = 'O CONGRESSO NACIONAL decreta: CAPÍTULO I DISPOSIÇÕES PRELIMINARES Art. 1º';
    else if (n === 148) t = 'ANEXO I RELAÇÃO DOS QUADROS ORÇAMENTÁRIOS CONSOLIDADOS';
    else if (n === 333) t = 'SUBSTITUTIVO AO ANEXO VIII PRIORIDADES E METAS';
    else if (n === 454) t = 'RELATORIA DO PROJETO DE LEI Nº 2/2026-CN – PLDO 2027 COMPLEMENTAÇÃO DE VOTO 2 Acolhe a emenda que eleva para R$ 41,5 bilhões a reserva.';
    else if (n === 465) t = 'RELATORIA DO PROJETO DE LEI Nº 2/2026-CN – PLDO 2027 COMPLEMENTAÇÃO DE VOTO Inclui o art. 132-A.';
    else if (n === 467) t = 'COMISSÃO MISTA DESTAQUE Nº 32 PLN 2/2026 (PLDO 2027)';
    else if (n === 468) t = 'PROJETO DE LEI Dispõe sobre as diretrizes. O CONGRESSO NACIONAL decreta: CAPÍTULO I';
    else if (n === 792) t = 'CONCLUSÃO A COMISSÃO MISTA, em 9 de dezembro de 2026, APROVOU o Relatório e as Complementações de Voto, do Relator Senador EDUARDO GOMES, nos termos do Substitutivo. Foi APROVADO o destaque de nº 32.';
    p.push(ench(n, t));
  }
  return p;
}

(async () => {
  console.log('\n== 1. o limite de cada provedor ==');
  const L = (p, m) => av(`limitePaginasPdf(${JSON.stringify(p)}, ${JSON.stringify(m)})`);
  ok(L('anthropic', 'claude-sonnet-5-5') === 600 && L('anthropic', 'claude-opus-5-5') === 600 && L('anthropic', 'claude-sonnet-4-6') === 600 && L('anthropic', 'claude-fable-5-2') === 600 && L('anthropic', '') === 600, 'Anthropic: 600 páginas nos modelos de janela grande (e no padrão do módulo)');
  ok(L('anthropic', 'claude-haiku-4-5') === 100 && L('anthropic', 'claude-sonnet-4-5') === 100, 'Anthropic: 100 páginas nos modelos de janela menor');
  ok(L('openai', 'gpt-5') === 100 && L('gemini', 'gemini-3.8-flash') === 1000, 'OpenAI: 100; Gemini: 1.000');
  const M = o => av(`motivoDoRecorte(${JSON.stringify(o)})`);
  ok(M({ paginas: 792, bytes: 9e6, provedor: 'anthropic', modelo: 'claude-sonnet-5-5' }) === 'o documento tem 792 páginas e este provedor aceita no máximo 600 por arquivo', 'PAR 63/2026 na Anthropic: o motivo diz as páginas e o limite');
  ok(M({ paginas: 792, bytes: 9e6, provedor: 'gemini', modelo: 'gemini-3.8-flash' }) === '' && M({ paginas: 452, bytes: 4.5e6, provedor: 'anthropic', modelo: 'claude-sonnet-5-5' }) === '', 'dentro do limite: sem motivo (o PDF vai como arquivo)');
  ok(/o PDF tem 22,0 MB, acima do limite de envio/.test(M({ paginas: 80, bytes: 22 * 1048576, provedor: 'gemini', modelo: 'x' })), 'arquivo pesado demais também vai em texto, com o tamanho dito');

  console.log('\n== 2. o recorte ==');
  ok(av('faixasDePaginas([3,1,2,2,10,792,11])') === '1-3, 10-11 e 792' && av('faixasDePaginas([5])') === '5' && av('faixasDePaginas([])') === '', 'faixas de páginas: "1-3, 10-11 e 792"');
  ctx.__pgs = par63();
  const r = av('recortarPaginasPln(__pgs)');
  ok(r.faixas === '1-29, 454-467 e 792' && r.total === 792 && r.paginas.length === 44, `PAR 63/2026: abertura, complementações e conclusão — ${r.faixas} (${r.paginas.length} de ${r.total})`);
  ok(/^\[página 1\]\nCONGRESSO NACIONAL PARECER/.test(r.texto) && /\[página 28\]\nII\. VOTO/.test(r.texto) && /\[página 454\]\n[^\n]*COMPLEMENTAÇÃO DE VOTO 2/.test(r.texto) && /\[página 792\]\nCONCLUSÃO/.test(r.texto), 'o texto leva o número de cada página');
  ok(!/\[página 30\]/.test(r.texto) && !/\[página 148\]/.test(r.texto) && !/\[página 333\]/.test(r.texto) && !/\[página 468\]/.test(r.texto) && !/\[página 500\]/.test(r.texto), 'o texto normativo, os anexos e o texto final ficam de fora');
  ok(r.texto.length < 400000, `cabe no teto (${r.texto.length} caracteres)`);
  // menção em minúscula não é título: sem os títulos em caixa alta, nenhuma página do meio entra
  ctx.__pgs2 = par63().map((t, i) => (i === 453 || i === 464) ? ench(i + 1, 'Conforme a complementação de voto e o adendo apresentados, e a errata publicada.') : t);
  ok(av('recortarPaginasPln(__pgs2)').faixas === '1-29 e 792', '"complementação de voto" em minúscula, no meio do texto, não puxa a página');
  // documento sem marcador nenhum: vai o que couber, do começo
  ctx.__pgs3 = Array.from({ length: 900 }, (_, i) => ench(i + 1, 'Demonstrativo de programação por órgão.').repeat(3));
  const r3 = av('recortarPaginasPln(__pgs3)');
  ok(r3.paginas[0] === 1 && r3.paginas.length > 10 && r3.paginas.length < 900 && r3.texto.length <= 260000 && /^1-\d+$/.test(r3.faixas), `sem títulos reconhecíveis: as primeiras páginas, até o teto (${r3.faixas})`);
  ok(av('recortarPaginasPln([])').texto === '' && av('recortarPaginasPln(["", "", ""])').texto === '', 'PDF sem texto (digitalizado): recorte vazio');

  console.log('\n== 3. a análise em texto ==');
  ctx.__ia = { chamadas: [], erroPdf: null };
  av(`
    chamarIAtexto = async (a) => { __ia.chamadas.push({ tipo: 'texto', ...a }); return /revisor\\(a\\) de textos/.test(a.prompt) ? '{"itens":[]}' : 'A comissão aprovou o relatório e as complementações de voto. A meta é de R$ 73,2 bilhões.'; };
    chamarIApdf = async (a) => { __ia.chamadas.push({ tipo: 'pdf', ...a }); if (__ia.erroPdf && !/revisor\\(a\\) de textos/.test(a.prompt)) throw __ia.erroPdf; return /revisor\\(a\\) de textos/.test(a.prompt) ? '{"itens":[]}' : 'Abre crédito de R$ 73,2 bilhões.'; };
    baixarArrayBuffer = async () => new ArrayBuffer(8); extrairPaginasPdf = async () => __pgsAtual;
    app.config = { provedor: 'anthropic', apiKey: 'k', modelo: 'claude-sonnet-5-5' };
    PROVEDORES_META.anthropic.listar = async () => [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }];
    app.sessaoAtiva = { id: 'p_1', plns: [], vetos: [], vetoKeys: new Set() };`);
  const pln = () => ({ key: 'pln-2-2026', sigla: 'PLN', numero: '2/2026', ementa: 'Dispõe sobre as diretrizes para a elaboração e a execução da Lei Orçamentária de 2027.', apelido: 'PLDO 2027', parecerRotulo: 'PAR 63/2026 - Relatório Geral', parecerUrl: 'https://x/par63.pdf' });
  ctx.__pgsAtual = par63(); ctx.__p = pln(); pedidos.length = 0;
  ok(await av('resumirPLN(__p, { silencioso: true })') === true, 'PLN 2/2026 na Anthropic: a análise sai');
  const red = ctx.__ia.chamadas.find(c => !/revisor/.test(c.prompt)), rev = ctx.__ia.chamadas.find(c => /revisor/.test(c.prompt));
  ok(ctx.__ia.chamadas.every(c => c.tipo === 'texto') && !ctx.__ia.chamadas.some(c => c.pdfBuffers && c.pdfBuffers.length), 'o arquivo NÃO é enviado: as duas chamadas (redator e verificador) vão em texto');
  ok(/O DOCUMENTO NÃO VAI ANEXO\. Ele tem 792 páginas/.test(red.prompt) && /páginas 1-29, 454-467 e 792/.test(red.prompt) && /O texto normativo e os anexos NÃO foram enviados/.test(red.prompt) && /\[página 28\]\nII\. VOTO/.test(red.prompt) && /\[página 792\]\nCONCLUSÃO/.test(red.prompt) && !/\[página 100\]/.test(red.prompt), 'o prompt avisa o que foi e o que não foi enviado, e traz as páginas do recorte');
  ok(/O documento é um PARECER\./.test(red.prompt) && !/ainda não votado/.test(red.prompt), 'o prompt trata o "PAR 63/2026 - Relatório Geral" como parecer (não como relatório por votar)');
  ok(rev && /texto das páginas 1-29, 454-467 e 792 de 792/.test(rev.prompt) && /\[página 454\]/.test(rev.prompt) && /não pode ser cobrada pelo que só estaria lá/.test(rev.prompt), 'o verificador lê o MESMO recorte, e sabe que o resto não foi enviado');
  const lt = ctx.__p.analiseMeta.leitura;
  ok(lt && lt.modo === 'texto' && lt.paginas === '1-29, 454-467 e 792' && lt.total === 792 && /792 páginas/.test(lt.motivo) && !('texto' in lt), 'o registro diz que foi lido em texto, quais páginas e por quê — sem guardar o texto');
  const gravados = pedidos.filter(x => x.m === 'PUT' && /plns\/pln-2-2026/.test(x.url));
  ok(gravados.length === 2 && /"leitura":\{"modo":"texto"/.test(gravados.at(-1).body) && gravados.at(-1).body.length < 3000, 'gravado no Firebase com a leitura registrada (e leve)');
  ok(Array.isArray(ctx.__p.refsSuspeitas) && ctx.__p.refsSuspeitas.length === 0, 'a conferência sem IA roda contra o documento INTEIRO (o valor citado está na página 3)');
  const card = av('renderPlnCard(__p, "")');
  ok(/lida em texto: páginas 1-29, 454-467 e 792 de 792/.test(card) && /title="o documento tem 792 páginas e este provedor aceita no máximo 600 por arquivo\. O texto normativo e os anexos não foram enviados à IA\."/.test(card), 'o card mostra que a análise foi feita em texto e de quais páginas, com o motivo na dica');

  console.log('\n== 4. quando o PDF vai como arquivo, e quando o provedor recusa ==');
  ctx.__pgsAtual = par63().slice(0, 452); ctx.__p = pln(); ctx.__ia.chamadas = [];
  await av('resumirPLN(__p, { silencioso: true })');
  ok(ctx.__ia.chamadas.length === 2 && ctx.__ia.chamadas.every(c => c.tipo === 'pdf' && c.pdfBuffers.length === 1) && !ctx.__p.analiseMeta.leitura && !/lida em texto/.test(av('renderPlnCard(__p, "")')), '452 páginas na Anthropic: o PDF vai como arquivo, como antes, e o card não fala em texto');
  av(`app.config = { provedor: 'gemini', apiKey: 'k', modelo: 'gemini-3.8-flash' }; PROVEDORES_META.gemini.listar = async () => [{ id: 'gemini-3.8-flash' }];`);
  ctx.__pgsAtual = par63(); ctx.__p = pln(); ctx.__ia.chamadas = [];
  await av('resumirPLN(__p, { silencioso: true })');
  ok(ctx.__ia.chamadas[0].tipo === 'pdf' && !ctx.__p.analiseMeta.leitura, '792 páginas no Gemini (limite de 1.000): o PDF vai como arquivo');
  ctx.__ia.erroPdf = new Error('The document has too many pages: the maximum number of pages is 500.'); ctx.__p = pln(); ctx.__ia.chamadas = [];
  ok(await av('resumirPLN(__p, { silencioso: true })') === true && ctx.__ia.chamadas[0].tipo === 'pdf' && ctx.__ia.chamadas[1].tipo === 'texto' && /o provedor recusou o arquivo \(The document has too many pages/.test(ctx.__p.analiseMeta.leitura.motivo), 'o provedor recusa o arquivo pelo tamanho: a análise é refeita em texto, e o motivo fica registrado');
  ctx.__ia.erroPdf = new Error('API key not valid. Please pass a valid API key.'); ctx.__p = pln(); ctx.__ia.chamadas = [];
  ok(await av('resumirPLN(__p, { silencioso: true })') === false && ctx.__ia.chamadas.length === 1 && !ctx.__p.analise, 'erro que não é de tamanho (chave inválida): não tenta em texto, e a análise não sai');
  ok(av('erroDeTamanhoIA(new Error("prompt is too long: 1203441 tokens > 1000000 maximum"))') && av('erroDeTamanhoIA(new Error("Request payload size exceeds the limit"))') && !av('erroDeTamanhoIA(new Error("HTTP 401"))') && !av('erroDeTamanhoIA(new Error("overloaded_error"))'), 'reconhece recusa por páginas, por janela de contexto e por tamanho da requisição; não confunde com 401 nem com sobrecarga');
  ctx.__ia.erroPdf = null;
  av(`app.config = { provedor: 'anthropic', apiKey: 'k', modelo: 'claude-sonnet-5-5' };`);
  ctx.__pgsAtual = Array.from({ length: 700 }, () => ''); ctx.__p = pln(); ctx.__ia.chamadas = []; ctx.__toasts.length = 0;
  ok(await av('resumirPLN(__p, { silencioso: false })') === false && ctx.__ia.chamadas.length === 0 && ctx.__toasts.some(t => /700 páginas/.test(t.m) && /não tem texto que se possa extrair/.test(t.m)), 'PDF digitalizado acima do limite: erro que diz o motivo, sem chamar a IA');

  console.log('\n== 5. o parecer da comissão ("PAR nn/aaaa") ==');
  ok(/^O documento é um PARECER\./.test(av('naturezaDocPln("PAR 63/2026 - Relatório Geral")')) && /^O documento é o RELATÓRIO/.test(av('naturezaDocPln("Relatório Geral - Complementação")')) && /PARECER DE PLENÁRIO/.test(av('naturezaDocPln("Parecer de Plenário")')), '"PAR 63/2026 - Relatório Geral" é parecer; "Relatório Geral - Complementação" segue sendo relatório');
  const docM = new DOMParser().parseFromString(`<html><body>
    <a href="https://legis.senado.gov.br/sdleg-getter/documento/download/compl">Relatório Geral - Complementação</a>
    <a href="https://legis.senado.gov.br/sdleg-getter/documento/download/par63">PAR 63/2026 - Relatório Geral</a>
    <a href="https://legis.senado.gov.br/sdleg-getter/documento/download/rel">Relatório Geral</a></body></html>`, 'text/html');
  ctx.__docM = docM;
  const ach = av('acharParecer(__docM)');
  ok(/par63$/.test(ach.url) && ach.rotulo === 'PAR 63/2026 - Relatório Geral', 'entre os documentos da matéria, o parecer da comissão vem antes da complementação do relatório, mesmo listado depois');

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
