// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Módulo de Congresso Nacional: PRN — Projeto de Resolução do Congresso Nacional (15/12/2026).
//
// A pauta da sessão conjunta de 17/12/2026 (609730) tem dois PRNs — item 45, PRN 1/2024 (cria a CMCIBER), e item 46,
// PRN 1/2026 (continuidade da CMCVM) — e o módulo descartava os dois sem aviso: a leitura da pauta só guardava
// veto, PLN e MPV, e o cabeçalho ("…; dos PLNs nºs 2 (PLDO 2027), 5 … de 2026; e dos PRNs nºs 1 de 2024 e 1 de
// 2026.") não reconhecia as formas abreviadas. A fixture é o recorte real da página (cabeçalho, PLN 5/2026 e os dois PRNs).
// O que este teste trava:
//   1. cabeçalho: PLNs e PRNs abreviados, e a lista de vetos que continua depois do ";" sem repetir "Vetos";
//   2. leitura da pauta: os PRNs entram (tipo "prn"), com o tema tirado do "que …" do corpo;
//   3. importação: página da matéria pelo código no Senado (sigla PRN), autor resumido quando a lista é enorme,
//      documento escolhido (Relatório Legislativo; sem ele, o texto inicial — nunca o quadro comparativo);
//   4. análise: prompt próprio (comissão, composição, competências, custo), sem o de crédito orçamentário;
//   5. exibição: rótulo do card, título da seção, contadores, apelidos do WhatsApp e PDF.
// Uso: node testes/congresso-prn.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const { DOMParser, parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const PAGINA = fs.readFileSync(path.join(__dirname, 'fixtures', 'cn-pauta-609730-prn.html'), 'utf8');
const html = fs.readFileSync(path.join(RAIZ, 'congresso.html'), 'utf8');
const { document, window } = parseHTML(html);
const rede = { senado: {}, paginas: {} };
const resp = (corpo, status = 200, texto = null) => ({ ok: status < 400, status, json: async () => corpo, text: async () => (texto != null ? texto : JSON.stringify(corpo)), arrayBuffer: async () => new ArrayBuffer(0) });
const ctx = {
  document, window, DOMParser, URL, console: { log() {}, warn() {}, error() {}, info() {} }, setTimeout, clearTimeout, AbortController,
  TextDecoder, TextEncoder, Blob, Event: window.Event,
  chrome: { runtime: { getURL: p => p }, storage: { local: { get: (_k, cb) => cb && cb({}), set: () => {} } } },
  pdfjsLib: { GlobalWorkerOptions: {} }, localStorage: { getItem: () => null, setItem: () => {} }, confirm: () => true, alert: () => {},
  fetch: async (url, init = {}) => {
    url = String(url);
    if (/firebaseio\.com/.test(url)) return resp(null);
    if (/legis\.senado\.leg\.br\/dadosabertos\/materia\/pesquisa\/lista/.test(url)) {
      const q = new URL(url).searchParams;
      const cod = rede.senado[`${q.get('sigla')}-${+q.get('numero')}-${q.get('ano')}`];
      return resp(cod ? { PesquisaBasicaMateria: { Materias: { Materia: [{ Codigo: cod, Sigla: q.get('sigla'), Numero: String(q.get('numero')).padStart(5, '0'), Ano: q.get('ano') }] } } } : { PesquisaBasicaMateria: {} });
    }
    if (rede.paginas[url] != null) return resp(null, 200, rede.paginas[url]);
    return resp({}, 404);
  },
};
ctx.globalThis = ctx; ctx.window = window;
vm.createContext(ctx);
new vm.Script(fs.readFileSync(path.join(RAIZ, 'congresso.js'), 'utf8')).runInContext(ctx);
const av = e => vm.runInContext(e, ctx);
const toasts = [];
av('mostrarToast = (m, t) => __toasts.push({ m, t })'); ctx.__toasts = toasts;
av('baixarArrayBuffer = async () => { throw new Error("sem a lista oficial no teste"); }');
av('carregarDetalhe = async () => {}');
av('abrirPauta = async () => {}');
av('carregarSessoes = async () => {}');
av('fbSalvarPauta = async p => { __salvo = p; }'); ctx.__salvo = null;

(async () => {
  console.log('== 1. cabeçalho ==');
  {
    const cab = PAGINA.match(/Destinad[ao] [^<]*/)[0];
    const r = av(`itensDoCabecalho(${JSON.stringify(cab)}, 2026)`);
    const pl = r.plns.map(p => `${p.sigla} ${p.num}/${p.ano}`).join();
    ok(pl === 'PLN 2/2026,PLN 5/2026,PLN 9/2026,PLN 21/2026,PLN 24/2026,PLN 31/2026,PLN 32/2026,PLN 34/2026,PRN 1/2024,PRN 1/2026', `"dos PLNs nºs …" e "dos PRNs nºs …": os oito PLNs e os dois PRNs (${pl})`);
    ok(!pl.includes('2027'), 'o "(PLDO 2027)" e o "(PLOA 2027)" entre parênteses não viram itens');
    const vs = r.vetos.map(v => `${v.num}/${v.ano}`);
    ok(r.vetos.length === 36 && ['14/2023', '46/2023', '18/2024', '39/2024', '13/2025', '48/2025', '1/2026', '50/2026'].every(x => vs.includes(x)) && !r.deduzidos.length,
      `os 36 vetos, inclusive os que continuam a lista depois do ";" sem repetir "Vetos" (antes: só os 2 de 2023) — ${r.vetos.length}`);
  }

  console.log('\n== 2. leitura da pauta ==');
  const p = av(`parsePautaHtml(${JSON.stringify(PAGINA)})`);
  {
    const keys = p.plns.map(x => x.key).join();
    ok(keys === 'pln-5-2026,prn-1-2024,prn-1-2026', `os dois PRNs entram, depois do PLN (${keys})`);
    const a = p.plns.find(x => x.key === 'prn-1-2024'), b = p.plns.find(x => x.key === 'prn-1-2026');
    ok(a.tipo === 'prn' && a.sigla === 'PRN' && a.numero === '1/2024' && /\/materia\/162284$/.test(a.materiaUrl), 'PRN 1/2024: tipo, sigla, número e página da matéria');
    ok(/^Cria a Comissão Mista Permanente para Proteção de Dados, Inteligência Artificial e Segurança Cibernética/.test(a.titulo), `tema tirado do "que …" do corpo (${a.titulo})`);
    ok(/^Dispõe sobre a continuidade do funcionamento da Comissão Permanente Mista de Combate à Violência contra a Mulher/.test(b.titulo), `PRN 1/2026 sem autor no corpo ("do(a) , que dispõe…"): o tema sai assim mesmo (${b.titulo})`);
    const l = av(`labelPrn('Discussão, em turno único, do Projeto de Resolução do Congresso Nacional nº 1, de 2024, do Senador Eduardo Gomes e outros, que cria a Comissão X. Parecer sob nº 1')`);
    ok(l.autor === 'Senador Eduardo Gomes e outros' && l.titulo === 'Cria a Comissão X', 'labelPrn: autor e tema, até o primeiro ponto');
  }

  console.log('\n== 3. importação ==');
  {
    const URL_PAUTA = 'https://www.congressonacional.leg.br/sessoes/agenda-do-congresso-nacional/-/pauta/609730';
    rede.paginas[URL_PAUTA] = PAGINA;
    const nomes = Array.from({ length: 117 }, (_, i) => `Deputado Federal Fulano ${i}`).join(',');
    const doc = (rotulo, n) => `<a href="https://legis.senado.leg.br/sdleg-getter/documento?dm=${n}">${rotulo}</a>`;
    rede.paginas['https://www.congressonacional.leg.br/materias/pesquisa/-/materia/162284'] = `<html><head><meta content="${nomes}" name="sf_autor"/><meta content="Senador Eduardo Gomes e outros" name="sf_autor_resumido"/><meta content="Cria a Comissão Mista Permanente para Proteção de Dados, Inteligência Artificial e Segurança Cibernética (CMCIBER) e dá outras providências." name="sf_ementa"/></head><body>${doc('Texto inicial', 1)}${doc('Relatório Legislativo', 2)}${doc('PRN 1/2024', 3)}</body></html>`;
    rede.paginas['https://www.congressonacional.leg.br/materias/pesquisa/-/materia/176681'] = `<html><head><meta content="Mesa do Congresso Nacional" name="sf_autor"/><meta content="Dispõe sobre a continuidade do funcionamento da Comissão Permanente Mista de Combate à Violência contra a Mulher – CMCVM." name="sf_ementa"/></head><body>${doc('Quadro Comparativo', 4)}${doc('Texto inicial', 5)}${doc('Avulso inicial da matéria', 6)}</body></html>`;
    await av(`importarPauta(${JSON.stringify(URL_PAUTA)})`);
    const s = ctx.__salvo, a = s.plns.find(x => x.key === 'prn-1-2024'), b = s.plns.find(x => x.key === 'prn-1-2026');
    ok(s.plns.length === 10 && s.plns.filter(x => x.sigla === 'PRN').length === 2, `pauta salva com os 2 PRNs (e os PLNs do cabeçalho): ${s.plns.length} itens`);
    ok(a.autor === 'Senador Eduardo Gomes e outros' && /CMCIBER/.test(a.ementa), 'autoria coletiva de 117 nomes: vale o resumo "Senador Eduardo Gomes e outros"');
    ok(a.parecerRotulo === 'Relatório Legislativo' && /dm=2$/.test(a.parecerUrl), 'PRN com relatório: a análise lê o Relatório Legislativo');
    ok(b.parecerRotulo === 'Texto inicial' && /dm=5$/.test(b.parecerUrl) && b.autor === 'Mesa do Congresso Nacional', 'PRN sem relatório: o texto inicial (nunca o quadro comparativo)');
    const t = toasts[toasts.length - 1];
    ok(/\+ 10 PLN\/MPV\/PRN/.test(t.m), `o aviso conta PLN/MPV/PRN (${t.m.slice(0, 80)}…)`);
  }

  console.log('\n== 4. análise ==');
  {
    const prn = { sigla: 'PRN', numero: '1/2024', ementa: 'Cria a CMCIBER.', autor: 'Senador Eduardo Gomes e outros', parecerRotulo: 'Relatório Legislativo' };
    const pr = av(`promptItemCN(${JSON.stringify(prn)})`);
    ok(/PRN nº 1\/2024 — Projeto de Resolução do Congresso Nacional/.test(pr) && /composição \(quantos senadores e deputados/.test(pr) && /competências e o prazo de funcionamento/.test(pr), 'prompt próprio: o que cria ou altera, composição, competências, prazo, custo');
    ok(!/o que o crédito\/alteração faz/.test(pr) && !/fonte de recursos/.test(pr) && !/CMO/.test(pr), 'sem o roteiro de crédito orçamentário e sem atribuir nada à CMO');
    ok(/RELATÓRIO do\(a\) relator\(a\), ainda não votado/.test(pr), 'relatório não votado: o que muda é proposta do relator');
    ok(/TEXTO DO PROJETO/.test(av(`promptItemCN(${JSON.stringify({ ...prn, parecerRotulo: 'Texto inicial' })})`)), 'texto inicial: descreve o que o projeto propõe');
    ok(/Valores em reais/.test(av(`promptItemCN(${JSON.stringify({ ...prn, sigla: 'PLN' })})`)), 'PLN continua com o prompt de orçamento');
    const r = av(`conferirTextoCN('O PRN 7/2024 cria a comissão.', 'Projeto de Resolução do Congresso Nacional nº 1, de 2024, cria a comissão. PRN 1/2024 '.repeat(10))`);
    ok(r.some(x => /PRN 7\/2024/.test(x)), 'a conferência aponta PRN citado que não está na fonte');
  }

  console.log('\n== 5. exibição ==');
  {
    const plns = [{ sigla: 'PLN', tipo: 'pln' }, { sigla: 'PRN', tipo: 'prn' }];
    ok(av(`tituloSecaoPlns(${JSON.stringify(plns)})`) === 'Projetos de Lei (PLNs), MPVs de crédito e Projetos de Resolução (PRNs)'
      && av(`tituloSecaoPlns([{ sigla: 'PRN' }])`) === 'Projetos de Resolução (PRNs)' && av(`tituloSecaoPlns([{ sigla: 'PLN' }])`) === 'Projetos de Lei (PLNs) e MPVs de crédito', 'título da seção conforme o que a pauta tem');
    av(`app.selecionados = new Set(); app.sessaoAtiva = { plns: ${JSON.stringify(ctx.__salvo.plns)} }`);
    const sec = av(`renderPlnsSecao('')`);
    ok(/Projetos de Resolução \(PRNs\)/.test(sec) && /PRN 1\/2024<small>Projeto de Resolução<\/small>/.test(sec.replace(/\s+/g, ' ').replace(/> /g, '>')) && /Selecionar todos os PLNs e PRNs/.test(sec), 'card "PRN 1/2024 · Projeto de Resolução" e caixa "Selecionar todos os PLNs e PRNs"');
    const msg = av(`montarMensagemApelidos([], app.sessaoAtiva.plns.filter(p => p.sigla === 'PRN'))`).texto;
    ok(msg.split('\n')[0] === '▪️ *PRN 1/2024* (Cria a Comissão Mista Permanente para Proteção de Dados, Inteligência Artificial e Segurança Cibernética (CMCIBER))'
      && /^▪️ \*PRN 1\/2026\* \(Dispõe sobre a continuidade/.test(msg.split('\n')[1]), `apelidos: PRN com a ementa, sem "e dá outras providências" nem "crédito"\n${msg}`);
    const pdf = av(`_htmlImpressaoPauta([], app.sessaoAtiva.plns)`);
    ok(/<h2 class="sec">Projetos de Lei \(PLNs\), MPVs de crédito e Projetos de Resolução \(PRNs\)<\/h2>/.test(pdf) && /10 PLN\/MPV\/PRN/.test(pdf), 'PDF: seção e contagem com os PRNs');
  }

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
