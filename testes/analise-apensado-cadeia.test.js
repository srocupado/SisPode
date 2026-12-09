// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Plenário · apensado em cadeia com a API da Câmara recusando pedidos.
//
// 08/12/2026: o PL 4407/2026, do Dep. Duda Ramos (PODE-RR), está apensado ao PL 4983/2023, que está apensado ao
// PL 1922/2022. O card do PL 1922/2022 não trouxe o selo de apensado do Podemos. A pauta tinha 50 itens, a API de
// Dados Abertos respondeu HTTP 429 (pedidos em rajada) e a árvore de apensados caiu na busca do portal — que, só
// pelo campo codProposicaoApensadaPai, parava no PL 4983/2023: no índice, o campo do PL 4407/2026 vem 0. Como a
// busca devolveu "alguma coisa", o webservice (que trazia os três) nem era consultado, e nada acusava a falta.
//
// Três mudanças: (1) a busca do portal acha os filhos também pela situação ("Apensado ao PL 4983/2023"), como o
// módulo de Líderes já fazia; (2) com a API fora, as duas vias do portal são SOMADAS; (3) HTTP 429 da API é
// tentado de novo antes de cair no portal.
// Uso: node testes/analise-apensado-cadeia.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
const comum = fs.readFileSync(path.join(RAIZ, 'ia-comum.js'), 'utf8');
const trecho = (fonte, re) => { const m = fonte.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

// O índice da busca do portal como estava em 08/12/2026 (id, nome, pai pelo campo, situação).
const INDICE = [
  { id: 2395795, siglaProposicao: 'PL', numero: 4983, ano: 2023, codProposicaoApensadaPai: 2331573, situacaoProposicao: 'Apensado ao PL 1922/2022', ementa: 'bicas públicas', codArquivoTeor: 11 },
  { id: 2641094, siglaProposicao: 'PL', numero: 4407, ano: 2026, codProposicaoApensadaPai: 0, situacaoProposicao: 'Apensado ao PL 4983/2023', ementa: 'água potável em espaços públicos', codArquivoTeor: 22 },
  { id: 2642433, siglaProposicao: 'PL', numero: 4964, ano: 2026, codProposicaoApensadaPai: 0, situacaoProposicao: 'Apensado ao PL 4407/2026', ementa: 'bebedouros públicos', codArquivoTeor: 0 },
  { id: 999, siglaProposicao: 'PL', numero: 77, ano: 2020, codProposicaoApensadaPai: 0, situacaoProposicao: 'Aguardando parecer; cita o PL 4983/2023 na justificação', ementa: 'outra coisa' },
];
let consultas = [], buscaFora = false, soCampo = false;
const fetchBusca = async (url, init) => {
  const q = JSON.parse(init.body).q; consultas.push(q);
  if (buscaFora) return { ok: false, status: 503, json: async () => ({}) };
  let hits = [];
  const pai = /^codProposicaoApensadaPai:(\d+)$/.exec(q), sit = /^situacaoProposicao:"(.+)"$/.exec(q);
  if (pai) hits = INDICE.filter(x => x.codProposicaoApensadaPai === Number(pai[1]));
  else if (sit && !soCampo) hits = INDICE.filter(x => x.situacaoProposicao.includes(sit[1]));   // a busca é por texto: traz também quem só CITA o nome
  return { ok: true, status: 200, json: async () => ({ hits: { total: { value: hits.length }, hits: hits.map(h => ({ _source: h })) } }) };
};
let apiErro = null, wsResposta = null;
const A = new Function('fetch', 'fetchApensadosApi', 'fetchApensadosPortal', 'console', `
  ${trecho(src, /async function buscaPortalProposicoes\([\s\S]*?\n}/)}
  ${trecho(src, /const _urlTeor = [^\n]*\n/)}
  ${trecho(src, /const principalDaSituacaoPortal = [^\n]*\n/)}
  ${trecho(src, /async function filhosNaBuscaPortal\([\s\S]*?\n}/)}
  ${trecho(src, /async function fetchApensadosBusca\([\s\S]*?\n}/)}
  ${trecho(src, /async function fetchApensados\([\s\S]*?\n}/)}
  return { fetchApensadosBusca, fetchApensados, principalDaSituacaoPortal };
`)(fetchBusca, async () => { if (apiErro) throw new Error(apiErro); return [{ id: 1 }]; }, async () => { if (!wsResposta) throw new Error('webservice fora'); return wsResposta; }, { ...console, info() {} });
const nomes = l => l.map(a => `${a.siglaTipo} ${a.numero}/${a.ano}`).join(', ');

(async () => {
  console.log('\nA situação do portal');
  ok(A.principalDaSituacaoPortal('Apensado ao PL 4983/2023') === 'PL 4983/2023' && A.principalDaSituacaoPortal('Apensada à PEC 82/2007') === 'PEC 82/2007' && A.principalDaSituacaoPortal('Aguardando parecer; cita o PL 4983/2023') === null, '"Apensado ao PL 4983/2023" e "Apensada à PEC 82/2007" dão o pai; menção solta não dá');

  console.log('\nÁrvore pela busca do portal');
  const b = await A.fetchApensadosBusca(2331573, 'PL 1922/2022');
  ok(nomes(b) === 'PL 4983/2023, PL 4407/2026, PL 4964/2026', `a cadeia inteira aparece, inclusive o apensado ao apensado cujo campo de pai vem 0 (${nomes(b)})`);
  ok(!b.some(x => x.id === 999), 'quem só cita o nome da proposição na situação não entra');
  ok(b[1].urlInteiroTeor === 'https://www.camara.leg.br/proposicoesWeb/prop_mostrarintegra?codteor=22' && b[2].urlInteiroTeor === null, 'o inteiro teor vem do índice, quando há');
  ok(nomes(await A.fetchApensadosBusca(2331573)) === 'PL 4983/2023, PL 4407/2026, PL 4964/2026', 'sem o nome da proposição principal, o primeiro nível vem pelo campo e os seguintes pela situação');
  soCampo = true;
  ok(nomes(await A.fetchApensadosBusca(2331573, 'PL 1922/2022')) === 'PL 4983/2023', 'só pelo campo (o comportamento antigo), a árvore parava no primeiro nível: é o defeito de 08/12/2026');

  console.log('\nAPI fora: as duas vias do portal, somadas');
  apiErro = 'HTTP 429 em https://dadosabertos.camara.leg.br/api/v2/proposicoes/2331573/relacionadas';
  wsResposta = [{ id: 2395795, siglaTipo: 'PL', numero: '4983', ano: '2023', ementa: '', urlInteiroTeor: 'ws-4983' }, { id: 2641094, siglaTipo: 'PL', numero: '4407', ano: '2026', ementa: 'do webservice', urlInteiroTeor: 'ws-4407' },
    { id: 2642433, siglaTipo: 'PL', numero: '4964', ano: '2026', ementa: 'do webservice', urlInteiroTeor: 'ws-4964' }];
  const u = await A.fetchApensados(2331573, 'PL 1922/2022');
  ok(nomes(u) === 'PL 4983/2023, PL 4407/2026, PL 4964/2026', `a busca devolveu um e o webservice, três: valem os três, sem repetir (${nomes(u)})`);
  ok(u[0].ementa === 'bicas públicas' && u[0].urlInteiroTeor && u[1].ementa === 'do webservice', 'no que as duas trazem, fica o dado da busca; o que falta numa vem da outra');
  wsResposta = null;
  ok(nomes(await A.fetchApensados(2331573, 'PL 1922/2022')) === 'PL 4983/2023', 'webservice fora: vale o que a busca trouxer');
  soCampo = false; buscaFora = true; wsResposta = [{ id: 5, siglaTipo: 'PL', numero: '5', ano: '2020' }];
  ok(nomes(await A.fetchApensados(2331573, 'PL 1922/2022')) === 'PL 5/2020', 'busca fora: vale o que o webservice trouxer');
  wsResposta = null; let erro = '';
  try { await A.fetchApensados(2331573, 'PL 1922/2022'); } catch (e) { erro = e.message; }
  ok(/HTTP 429/.test(erro), 'as duas vias fora: sobe o erro da API, e o card fica com "apensados não verificados"');
  apiErro = null; buscaFora = false; consultas = [];
  ok((await A.fetchApensados(2331573, 'PL 1922/2022'))[0].id === 1 && consultas.length === 0, 'API respondendo: o portal nem é consultado');
  ok(/resolverApensados\(prop\.id, `\$\{alvo\.sigla\} \$\{alvo\.numero\}\/\$\{alvo\.ano\}`\)/.test(src) && /resolverApensados\(enr\.idProposicao, `\$\{alvoAp\.sigla\}/.test(src), 'o enriquecimento e a geração da nota passam o nome da proposição à busca');

  console.log('\nHTTP 429 da API é tentado de novo');
  const respostas = []; let pedidos = 0;
  const F = new Function('fetch', 'setTimeout', 'AbortSignal', `
    ${trecho(comum, /let _apiCamaraForaAte = 0;/)}
    ${trecho(comum, /const _comPrazo = [^\n]*\n/)}
    ${trecho(comum, /async function fetchJson\([\s\S]*?\n}/)}
    return fetchJson;
  `)(async () => { pedidos++; const st = respostas.shift() ?? 200; return { ok: st === 200, status: st, json: async () => ({ dados: 'ok' }) }; }, fn => { fn(); return 0; }, undefined);
  const API = 'https://dadosabertos.camara.leg.br/api/v2/proposicoes/1';
  respostas.push(429, 200); pedidos = 0;
  ok((await F(API)).dados === 'ok' && pedidos === 2, '429 e depois 200: a consulta sai na segunda tentativa');
  respostas.push(429, 429, 429); pedidos = 0; let e429 = '';
  try { await F(API); } catch (e) { e429 = e.message; }
  ok(/HTTP 429/.test(e429) && pedidos === 3, 'três 429 seguidos: desiste (e aí entram as vias do portal)');
  respostas.push(503); pedidos = 0; let e503 = '';
  try { await F(API); } catch (e) { e503 = e.message; }
  ok(/HTTP 503/.test(e503) && pedidos === 1, 'erro 5xx continua sem repetição');
  respostas.push(429); pedidos = 0; let eOutro = '';
  try { await F('https://outro.site/x'); } catch (e) { eOutro = e.message; }
  ok(/HTTP 429/.test(eOutro) && pedidos === 1, '429 de outro site não é repetido');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
