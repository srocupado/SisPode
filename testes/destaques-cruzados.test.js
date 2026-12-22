// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Destaques cruzados (11/12/2026): destaque cadastrado numa proposição cujo texto cita OUTRA.
//
// Caso real: em 10 e 11/12/2026, a PEC 26/2026 (ajuste fiscal) foi apensada à PEC 287/2016 e votada com
// preferência. Os destaques ficaram cadastrados na PEC 287, mas citam a PEC 26 ("constante do art. 1º da PEC nº
// 26/2026"). O fluxo normal leu o substitutivo de 2017 da PEC 287 e não achou os dispositivos.
// A rotina nova é SEPARADA (destaques-cruzados.js): o panel.js só a chama antes da busca normal.
//
// Fixture: testes/fixtures/destaques/cruzados-historico.json — os destaques salvos no módulo de 10/11 a 11/12/2026
// (só os campos públicos da Câmara), para provar que a detecção não dispara em destaque comum.
// Uso: node testes/destaques-cruzados.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const { DOMParser, parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));

let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const D = require(path.join(RAIZ, 'destaques-cruzados.js'));
const HIST = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'destaques', 'cruzados-historico.json'), 'utf8')).destaques;

console.log('== detecção (pura) ==');
const P287 = { chave: 'PEC-287-2016', sigla: 'PEC', numero: 287, ano: 2016 };
const alvo = desc => D.dcAlvo({ descricao: desc }, P287);
const a1 = alvo('Destaque para Votação em Separado do inciso VI do § 21 do art. 166 da Constituição Federal, constante do art. 1º da PEC nº 26/2026, com vistas à sua supressão - 2º Turno.');
ok(a1 && a1.sigla === 'PEC' && a1.numero === 26 && a1.ano === 2026, '"constante do art. 1º da PEC nº 26/2026" → PEC 26/2026');
ok(JSON.stringify(alvo('Destaque para Votação em Separado do art. 5º da Proposta de Emenda à Constituição nº 26, de 2026.')) === '{"sigla":"PEC","numero":26,"ano":2026}', 'por extenso, "nº 26, de 2026"');
const semAno = alvo('Destaque para Votação em Separado do § 5º do art. 149 da Constituição Federal, incluído pelo art. 1º da Proposta de Emenda à Constituição nº 26 - 2º Turno.');
ok(semAno && semAno.numero === 26 && semAno.ano === null, 'sem o ano: número sem ano (resolvido depois pelas apensadas)');
const typo = alvo('Destaque para Votação em Separado do § 2º, do art. 2º da PEC 26/20226, apensada, com vista a sua supressão.');
ok(typo && typo.numero === 26 && typo.ano === null, 'ano digitado errado ("PEC 26/20226", DTQ 17 de 10/12): vira "sem ano", não outra proposição');
ok(alvo('Destaque para Votação em Separado do parágrafo 10 do art. 17 da Constituição Federal, constante do art. 1º da PEC nº 26/2026, com vistas à sua supressão, apresentado a PEC 287/2016').ano === 2026,
  'cita as duas: o alvo é a PEC 26; "apresentado a PEC 287/2016" é só onde foi protocolado');
ok(alvo('Destaque para Votação em Separado do § 5º-A do art. 100 da Constituição Federal, constante do art. 1º da Proposta de Emenda à Constituição nº 26, de 2026, apensada à Proposta de Emenda à Constituição nº 287, de 2016').numero === 26,
  '"apensada à PEC 287" não confunde');
ok(alvo('Destaque de Preferência da PEC 26/2026 apensada.').numero === 26, 'o próprio destaque de preferência da apensada');
ok(D.dcAlvo({ descricao: 'Destaque para Votação em Separado do Art. 434 da CLT, Decreto-lei nº 5.452, de 1º de maio de 1943, alterado pelo art. 3º do Substitutivo apresentado ao PL 6461/2019' }, { sigla: 'PL', numero: 6461, ano: 2019 }) === null,
  'cita a própria proposição e um decreto-lei: nada');
ok(D.dcAlvo({ descricao: 'Destaque de Emenda da EMP 9/2026.' }, { sigla: 'PL', numero: 896, ano: 2023 }) === null && D.dcAlvo({ descricao: 'Destaque do art. 16-C da Lei nº 9.504, de 1997' }, { sigla: 'PL', numero: 1, ano: 2026 }) === null,
  'emenda de Plenário e LEI citada não são proposição');
ok(D.dcAlvo({ descricao: 'Destaque do art. 3º do PLV nº 15, de 2025' }, { sigla: 'MPV', numero: 1303, ano: 2025 }) === null, 'MPV × PLV é o fluxo normal da Medida Provisória');
ok(D.dcAlvo({ descricao: 'Emenda de Plenário nº 30, apresentada ao PL 6461/19.' }, { sigla: 'PL', numero: 6461, ano: 2019 }) === null, 'ano com dois dígitos ("6461/19") é a mesma proposição');
ok(D.dcAlvo({ descricao: 'Destaque do art. 2º do Projeto de Lei nº 1.234, de 2024, apensado' }, { sigla: 'PL', numero: 999, ano: 2023 }).numero === 1234, 'PL apensado, com milhar ("1.234"), também é detectado');

console.log('\n== o histórico: nenhum falso positivo ==');
const detectados = HIST.filter(h => D.dcAlvo(h, h.prop));
const fora = detectados.filter(h => h.prop.chave !== 'PEC-287-2016');
const da287 = HIST.filter(h => h.prop.chave === 'PEC-287-2016');
ok(HIST.length >= 100 && !fora.length, `${HIST.length} destaques salvos de 10/11 a 11/12/2026: a detecção dispara só nos da PEC 287 (fora dela: ${fora.length})`);
ok(da287.length >= 25 && da287.every(h => { const a = D.dcAlvo(h, h.prop); return a && a.sigla === 'PEC' && a.numero === 26 && (a.ano === 2026 || a.ano === null); }),
  `os ${da287.length} destaques da PEC 287 (dois turnos) apontam todos para a PEC 26`);
ok(D.dcDispositivo('Destaque para Votação em Separado   Turno 2 do(a) inciso VI do § 21 do art. 166 da Constituição Federal, constante do art. 1º da PEC nº 26/2026, com vistas à sua supressão, apresentado a PEC 287/2016')
  === 'inciso VI do § 21 do art. 166 da Constituição Federal, constante do art. 1º da PEC nº 26/2026', 'o dispositivo destacado sai como o destaque o escreve, sem o "apresentado a" nem o "com vistas à supressão"');
ok(D.dcDispositivo('Destaque de Preferência da PEC 26/2026 apensada.') === null, 'preferência pela proposição inteira: sem dispositivo');

console.log('\n== a rotina no painel (vm, com o panel.js real) ==');
const pedidos = [];
let armazenado = {};
const pdfResp = (url, cod) => ({ ok: true, status: 200, url, headers: { get: h => (/content-type/i.test(h) ? 'application/pdf' : null) },
  arrayBuffer: async () => new TextEncoder().encode(`COD:${cod}`).buffer, clone() { return this; }, text: async () => '' });
const htmlResp = (url, corpo) => ({ ok: true, status: 200, url, headers: { get: h => (/content-type/i.test(h) ? 'text/html' : null) },
  text: async () => corpo, clone() { return this; }, arrayBuffer: async () => new TextEncoder().encode(corpo).buffer });
const json = o => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o), headers: { get: () => 'application/json' } });
const linha = (cod, nome) => `<tr><td><a href="prop_mostrarintegra?codteor=${cod}&amp;filename=${nome}">${nome}</a></td></tr>`;
const { document, window, Event } = parseHTML(fs.readFileSync(path.join(RAIZ, 'panel.html'), 'utf8'));
const ctx = {
  document, window, DOMParser, Event,
  pdfjsLib: { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'x', transform: [1, 0, 0, 1, 0, 0] }] }) }) }) }) },
  console: { log: () => {}, warn: () => {}, debug: () => {}, error: () => {}, info: () => {} },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
  fetch: async url => {
    const u = String(url); pedidos.push(u);
    if (/\/proposicoes\/2119881\/relacionadas/.test(u)) return json({ dados: [{ id: 2664325, siglaTipo: 'PEC', numero: 26, ano: 2026 }, { id: 2120000, siglaTipo: 'PEC', numero: 290, ano: 2016 }] });
    if (/\/proposicoes\?siglaTipo=PEC&numero=26&ano=2026/.test(u)) return json({ dados: [{ id: 2664325, ementa: 'Altera a Constituição Federal para dispor sobre transparência remuneratória…' }] });
    if (/\/proposicoes\/2664325\/autores/.test(u)) return json({ dados: [{ nome: 'Senado Federal - Jaques Wagner' }] });
    if (/\/proposicoes\/2664325$/.test(u)) return json({ dados: { urlInteiroTeor: 'https://www.camara.leg.br/proposicoesWeb/prop_mostrarintegra?codteor=3214278' } });
    if (/prop_pareceres_substitutivos_votos\?idProposicao=2664325/.test(u)) return htmlResp(u, `<table>${linha(3215016, 'DVT+1')}${linha(3215058, 'DVT+12')}</table>`);
    if (/prop_pareceres_substitutivos_votos\?idProposicao=2119881/.test(u)) return htmlResp(u, `<table>${linha(1547049, 'SBT+2+PEC28716')}${linha(1557096, 'SBT-A+1+PEC28716')}</table>`);
    const c = (u.match(/codteor=(\d+)/) || [])[1];
    if (c) return pdfResp(u, c);
    return { ok: false, status: 404, json: async () => ({}), text: async () => '', headers: { get: () => null } };
  },
  URL, TextDecoder, TextEncoder, AbortController, DOMException,
  btoa: s => Buffer.from(s, 'latin1').toString('base64'),
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  chrome: { storage: { local: { get: (_k, cb) => cb({ ...armazenado }), set: (o, cb) => { Object.assign(armazenado, o); cb && cb(); } } },
    runtime: { getURL: p => 'chrome-extension://x/' + p, getManifest: () => ({ version: '5.0.17' }), reload: () => {} }, tabs: { create: () => {} } },
  alert: () => {}, confirm: () => false, prompt: () => null, docx: {},
};
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(['pauta-parser.js', 'mpv.js', 'panel.js', 'destaques-cruzados.js'].map(f => fs.readFileSync(path.join(RAIZ, f), 'utf8')).join('\n;\n'), ctx, { filename: 'painel.js' });
const av = e => vm.runInContext(e, ctx);
av('app.sessaoAtual = { id: "teste", titulo: "Sessão — 10/12/2026", proposicoes: [] }; salvarSessaoLocal = async () => {}; dcGravarEscolha = async (s, p, k, e) => { globalThis.__escolha = [p.chave, k, e]; };');

/** Roda a rotina e responde a janela com `resposta` ('usar' | 'manter' | 'desligar'), se ela abrir. */
async function rodar(d, prop, resposta) {
  pedidos.length = 0;
  ctx.__d = d; ctx.__p = prop;
  const prom = av('destaqueCruzadoBuscar(__d, __p)');
  let abriu = false;
  for (let i = 0; i < 200 && !abriu; i++) {
    await new Promise(r => setTimeout(r, 2));
    const botoes = Array.from(document.querySelectorAll('button')).filter(b => /^(Analisar na|Manter na|Desligar esta)/.test(b.textContent));
    if (botoes.length === 3) {
      abriu = true;
      const alvoBotao = botoes.find(b => (resposta === 'usar' ? /^Analisar na/ : resposta === 'manter' ? /^Manter na/ : /^Desligar/).test(b.textContent));
      alvoBotao.dispatchEvent(new Event('click'));
    }
    if (!abriu && await Promise.race([prom.then(() => true), new Promise(r => setTimeout(() => r(false), 1))])) break;
  }
  return { r: await prom, abriu };
}
const lidoComo = (info, cod) => !!info && new TextDecoder().decode(info.pdfBuffer || new ArrayBuffer(0)).includes(`COD:${cod}`);

(async () => {
  const PLP299 = { chave: 'PLP 299/2026', sigla: 'PLP', numero: 299, ano: 2026, idCamara: 2655570 };
  const comum = await rodar({ numero: 'DTQ 2', descricao: 'Destaque para Votação em Separado do(a) Art. 6º-F, apresentado ao PLP 299/2026' }, PLP299, 'usar');
  ok(comum.r === null && !comum.abriu && !pedidos.length, 'destaque comum: devolve null na hora, sem janela e sem nenhum acesso à rede — o fluxo normal segue igual');

  const PEC287 = { chave: 'PEC-287-2016', sigla: 'PEC', numero: 287, ano: 2016, idCamara: 2119881, autor: 'Poder Executivo', ementa: 'Altera os arts. 37, 40, 109…', destaques: [] };
  const DTQ19 = { numero: 'DTQ 19', autoria: 'Fdr PSOL-REDE', tipo: '161, I',
    descricao: 'Destaque para Votação em Separado do inciso VI do § 21 do art. 166 da Constituição Federal, constante do art. 1º da PEC nº 26/2026, com vistas à sua supressão - 2º Turno.' };
  const x = await rodar(DTQ19, PEC287, 'usar');
  ok(x.abriu, 'destaque cruzado: a janela pergunta antes de mudar a análise');
  ok(x.r && lidoComo(x.r.infoEmenda, 3214278) && x.r.infoEmenda.tipo === 'pl_original' && x.r.infoEmenda.textoDoSenado === true,
    '"Analisar na PEC 26/2026": o documento é o inteiro teor da PEC 26 na Câmara (texto aprovado pelo Senado), não o substitutivo de 2017 da PEC 287');
  ok(!pedidos.some(u => /codteor=1557096|idProposicao=2119881/.test(u)), 'nada da PEC 287 é lido');
  ok(x.r.prop.chave === 'PEC 26/2026' && /transparência remuneratória/.test(x.r.prop.ementa) && x.r.infoEmenda.referenciaLeg === 'inciso VI do § 21 do art. 166 da Constituição Federal, constante do art. 1º da PEC nº 26/2026',
    'a análise descreve a PEC 26/2026 e procura o dispositivo como o destaque o escreve');
  ok(PEC287.cruzamentos && PEC287.cruzamentos['PEC-26-2026'] === 'usar' && DTQ19.analisadoSobre === 'PEC 26/2026', 'a escolha fica gravada na proposição da sessão, com chave que o Firebase aceita (sem "/")');
  ctx.__i = x.r.infoEmenda; ctx.__pa = x.r.prop; ctx.__d = DTQ19;
  const pr = av('montarPrompt(__d, __pa, __i)');
  ok(/Proposição: PEC 26\/2026 — Altera a Constituição Federal para dispor sobre transparência/.test(pr) && /TEXTO APROVADO PELO SENADO FEDERAL/.test(pr) && /INCISO VI DO § 21 DO ART\. 166/.test(pr),
    'o prompt (o de sempre, sem mudança) recebe a PEC 26, o texto do Senado e o dispositivo');

  const DTQ22 = { numero: 'DTQ 22', autoria: 'NOVO', tipo: '161, I', descricao: 'Destaque para Votação em Separado do § 5º do art. 149 da Constituição Federal, incluído pelo art. 1º da Proposta de Emenda à Constituição nº 26 - 2º Turno.' };
  const y = await rodar(DTQ22, PEC287, 'manter');
  ok(!y.abriu && y.r && lidoComo(y.r.infoEmenda, 3214278) && pedidos.some(u => /2119881\/relacionadas/.test(u)),
    'o destaque seguinte (sem o ano) não pergunta de novo: acha a PEC 26 entre as apensadas e lê o mesmo texto');

  const P2 = { ...PEC287, cruzamentos: undefined };
  const z = await rodar(DTQ19, P2, 'manter');
  ok(z.abriu && z.r === null && P2.cruzamentos['PEC-26-2026'] === 'manter', '"Manter na PEC 287": devolve null (fluxo normal) e lembra');
  const z2 = await rodar(DTQ22, P2, 'usar');
  ok(!z2.abriu && z2.r === null, '…e não pergunta de novo nos demais destaques');

  const P3 = { ...PEC287, cruzamentos: undefined };
  const w = await rodar(DTQ19, P3, 'desligar');
  ok(w.abriu && w.r === null && armazenado.destaquesCruzadosDesligado === true, '"Desligar esta detecção": grava a opção e segue o fluxo normal');
  const w2 = await rodar(DTQ19, { ...PEC287, cruzamentos: undefined }, 'usar');
  ok(!w2.abriu && w2.r === null, 'desligada, a detecção não abre janela em nenhuma proposição');
  const caixa = document.getElementById('config-destaques-cruzados');
  ok(caixa && !caixa.checked, 'a caixa das Configurações mostra a detecção desligada');
  caixa.checked = true; caixa.dispatchEvent(new Event('change'));
  ok(armazenado.destaquesCruzadosDesligado === false, 'marcar a caixa religa a detecção');
  const w3 = await rodar(DTQ19, { ...PEC287, cruzamentos: undefined }, 'usar');
  ok(w3.abriu && w3.r && lidoComo(w3.r.infoEmenda, 3214278), 'religada, volta a perguntar e a analisar na PEC 26');
  armazenado = {};

  console.log('\n== o panel.js só ganhou o ponto de entrada ==');
  const painel = fs.readFileSync(path.join(RAIZ, 'panel.js'), 'utf8');
  const ger = painel.slice(painel.indexOf('async function gerarExplicacaoIA('), painel.indexOf('function montarPrompt('));
  ok(/typeof destaqueCruzadoBuscar === 'function'/.test(ger) && /if \(cruzado\) \{ infoEmenda = cruzado\.infoEmenda; propAnalise = cruzado\.prop; \}\s*else infoEmenda = await buscarTextoEmenda\(d, prop\);/.test(ger)
    && /montarPrompt\(d, propAnalise, infoEmenda\)/.test(ger), 'gerarExplicacaoIA chama a rotina separada e, sem ela, a busca de sempre');
  ok(/<script src="panel\.js"><\/script>\s*<script src="destaques-cruzados\.js"><\/script>/.test(fs.readFileSync(path.join(RAIZ, 'panel.html'), 'utf8')), 'panel.html carrega o arquivo novo depois do panel.js');
  ok(!/destaqueCruzado|dcAlvo/.test(painel.slice(painel.indexOf('async function buscarTextoEmenda('), painel.indexOf('function toggleManualIA('))), 'buscarTextoEmenda não foi tocada');

  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO FATAL:', e); process.exit(1); });
