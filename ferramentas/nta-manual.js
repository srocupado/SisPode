#!/usr/bin/env node
// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// NTA elaborada pela equipe (fora do gerador da extensão): conferir e gravar no banco de dados.
//
// A extensão grava a NTA que ela gera em /pareceres/{pauta}__{chave}. A NTA feita à mão vai para o mesmo nó,
// com `manual: true` e o documento pronto em `html`; o botão "Abrir NTA" (5.0.11 em diante) abre esse documento.
// Este roteiro existe para que a gravação não dependa de memória (08/12/2026): confere se já há NTA no lugar,
// não grava por cima sem `--substituir`, guarda a anterior em /pareceres_anteriores, grava e lê de volta.
//
// Uso:
//   node ferramentas/nta-manual.js ver PL-6155-2026
//   node ferramentas/nta-manual.js gravar PL-6155-2026 caminho/da/nta.html --por "Nome" [--ementa "…"]
//                                  [--pauta 09-12-2026] [--substituir]
//
// Sem --pauta, a NTA fica na chave das Notas Técnicas Individuais (nota-<chave>__<CHAVE>): é a que o card da nota
// individual abre e a que vale em qualquer pauta do Plenário que ainda não tenha NTA própria. Com --pauta, fica
// só naquela pauta.
//
// O documento (HTML): página completa, com a identidade da NTA (CSS_IMPRESSAO_PLENARIO, de ia-comum.js, e CSS_PE5,
// de pe5-html.js), o logo embutido (data:) e os números de página do índice já escritos — a extensão imprime pelo
// Chromium, que numera as páginas pelo @page mas não preenche o índice. Nada de script, formulário, página
// embutida ou redirecionamento: a extensão retira isso ao exibir, e este roteiro recusa antes de gravar.
'use strict';

const BANCO = 'https://plenario-podemos-default-rtdb.firebaseio.com';

/** PL-6155-2026 → a chave da NTA no banco. */
function chaveDaNta(chave, pauta) {
  if (!/^[A-Z]{2,5}-\d+-\d{4}$/.test(chave)) throw new Error(`chave fora do padrão (esperado, por exemplo, PL-6155-2026): "${chave}"`);
  return pauta ? `${pauta}__${chave}` : `nota-${chave.toLowerCase()}__${chave}`;
}

/** O que impede o documento de ser gravado. Lista vazia: pode gravar. */
function problemasDoHtml(html) {
  const p = [], h = String(html || '');
  if (h.length < 500) p.push('documento vazio ou curto demais');
  if (!/<title>[^<]+<\/title>/i.test(h)) p.push('sem <title> (é o nome do arquivo ao salvar em PDF)');
  if (!/<style[\s>]/i.test(h)) p.push('sem <style>: o documento precisa levar a identidade da NTA embutida');
  for (const [re, nome] of [[/<script[\s>]/i, '<script>'], [/<i?frame[\s>]/i, 'página embutida (<iframe>/<frame>)'], [/<(form|input|button|textarea|select)[\s>]/i, 'formulário'],
    [/<meta[^>]+http-equiv/i, '<meta http-equiv> (redirecionamento)'], [/<(object|embed|base|link)[\s>]/i, '<object>, <embed>, <base> ou <link>'],
    [/<[a-z][^>]*\son[a-z]+\s*=/i, 'atributo de evento (onclick, onload…)'], [/(href|src)\s*=\s*["']?\s*javascript:/i, 'endereço "javascript:"'],
    [/<img[^>]+src\s*=\s*["']?https?:/i, 'imagem buscada na internet (a extensão só mostra imagem embutida, data:)']]) if (re.test(h)) p.push(`contém ${nome}`);
  if (Buffer.byteLength(h, 'utf8') > 4 * 1024 * 1024) p.push('documento com mais de 4 MB');
  return p;
}

function montarRegistro({ chave, html, por, ementa, agora = new Date() }) {
  const em = agora.toISOString(), [sigla, numero, ano] = chave.split('-');
  return { versao: 'manual', manual: true, html, sigla: `${sigla} ${numero}/${ano}`, ementa: ementa || '', geradoEm: em, geradoPor: por,
    meta: { em, por, modelo: 'elaboração manual', pontos: 0, manual: true, versao: 'manual' } };
}

const descreverMeta = m => !m ? 'nenhuma NTA neste lugar'
  : m.manual ? `NTA elaborada pela equipe, de ${m.em}, por ${m.por || '?'}`
    : `NTA gerada pela extensão, de ${m.em}, por ${m.por || '?'}, com ${m.modelo || '?'}`;

async function json(fetchFn, url, opcoes) {
  const r = await fetchFn(url, opcoes);
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url.replace(BANCO, '')}`);
  return r.json();
}

/** O que há no banco para a proposição: a NTA no lugar pedido, as de outras pautas e a nota individual. */
async function ver({ chave, pauta, fetchFn = fetch }) {
  const ch = chaveDaNta(chave, pauta);
  const [meta, todas, notaInd] = await Promise.all([
    json(fetchFn, `${BANCO}/pareceres/${encodeURIComponent(ch)}/meta.json`),
    json(fetchFn, `${BANCO}/pareceres.json?shallow=true`),
    json(fetchFn, `${BANCO}/analises_avulsas/${encodeURIComponent(chave)}.json`),
  ]);
  return { chaveNta: ch, meta, outras: Object.keys(todas || {}).filter(k => k !== ch && k.split('__')[1] === chave), temNotaIndividual: !!notaInd };
}

/**
 * Grava a NTA manual. Não grava por cima de outra sem `substituir`; com ele, a anterior vai antes para
 * /pareceres_anteriores e a cópia é conferida. No fim, lê de volta e compara o documento.
 */
async function gravar({ chave, html, por, ementa, pauta, substituir = false, fetchFn = fetch, agora = new Date() }) {
  if (!por) throw new Error('informe quem elaborou a NTA (--por "Nome")');
  const problemas = problemasDoHtml(html);
  if (problemas.length) throw new Error('o documento não pode ser gravado: ' + problemas.join('; '));
  const antes = await ver({ chave, pauta, fetchFn });
  const ch = antes.chaveNta, base = `${BANCO}/pareceres/${encodeURIComponent(ch)}`;
  let copia = null;
  if (antes.meta) {
    if (!substituir) throw Object.assign(new Error(`já existe ${descreverMeta(antes.meta)} em /pareceres/${ch}. Nada foi gravado. Para trocar, repita com --substituir (a atual é guardada em cópia).`), { jaExiste: true });
    const atual = await json(fetchFn, `${base}.json`);
    const carimbo = agora.toISOString().replace(/[.:]/g, '-');
    const destino = `${BANCO}/pareceres_anteriores/${encodeURIComponent(ch)}/${carimbo}`;
    await json(fetchFn, `${destino}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(atual) });
    const conf = await json(fetchFn, `${destino}/meta.json`);
    if (!(conf && conf.em === antes.meta.em)) throw new Error('a cópia da NTA anterior não foi confirmada pelo banco; nada foi substituído');
    copia = `/pareceres_anteriores/${ch}/${carimbo}`;
  }
  const registro = montarRegistro({ chave, html, por, ementa, agora });
  await json(fetchFn, `${base}.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(registro) });
  const [metaLida, htmlLido] = await Promise.all([json(fetchFn, `${base}/meta.json`), json(fetchFn, `${base}/html.json`)]);
  if (!(metaLida && metaLida.manual && metaLida.em === registro.meta.em) || htmlLido !== html) throw new Error('gravei, mas o que o banco devolveu não confere com o documento: verifique /pareceres/' + ch);
  return { chaveNta: ch, copia, temNotaIndividual: antes.temNotaIndividual, outras: antes.outras, bytes: Buffer.byteLength(html, 'utf8') };
}

async function principal(argv) {
  const [acao, chave, ...resto] = argv;
  const opc = {}, soltos = [];
  for (let i = 0; i < resto.length; i++) {
    if (resto[i] === '--substituir') opc.substituir = true;
    else if (/^--(por|ementa|pauta)$/.test(resto[i])) opc[resto[i].slice(2)] = resto[++i];
    else soltos.push(resto[i]);
  }
  if (acao === 'ver' && chave) {
    const v = await ver({ chave, pauta: opc.pauta });
    console.log(`/pareceres/${v.chaveNta}: ${descreverMeta(v.meta)}`);
    console.log(v.outras.length ? `NTAs da mesma proposição em outros lugares: ${v.outras.join(', ')}` : 'Nenhuma NTA da proposição em outro lugar.');
    console.log(v.temNotaIndividual ? 'A proposição está nas Notas Técnicas Individuais.' : 'A proposição NÃO está nas Notas Técnicas Individuais.');
    return 0;
  }
  if (acao === 'gravar' && chave && soltos[0]) {
    const html = require('fs').readFileSync(soltos[0], 'utf8');
    const r = await gravar({ chave, html, ...opc });
    console.log(`Gravada e conferida: /pareceres/${r.chaveNta} (${Math.round(r.bytes / 1024)} KB).`);
    if (r.copia) console.log(`A NTA anterior ficou em ${r.copia}.`);
    if (!opc.pauta && !r.temNotaIndividual) console.log('Atenção: a proposição não está nas Notas Técnicas Individuais. A NTA aparece nas pautas do Plenário em que a proposição estiver (e que não tenham NTA própria); para aparecer no módulo de notas individuais, crie a nota lá.');
    if (r.outras.length) console.log(`Atenção: há NTA da proposição também em ${r.outras.join(', ')}. Nessas pautas o card abre a NTA da própria pauta, não esta.`);
    return 0;
  }
  console.log('Uso:\n  node ferramentas/nta-manual.js ver PL-6155-2026 [--pauta 09-12-2026]\n  node ferramentas/nta-manual.js gravar PL-6155-2026 nta.html --por "Nome" [--ementa "…"] [--pauta 09-12-2026] [--substituir]');
  return 1;
}

if (require.main === module) principal(process.argv.slice(2)).then(c => process.exit(c), e => { console.error('Erro: ' + e.message); process.exit(e.jaExiste ? 2 : 1); });

module.exports = { chaveDaNta, problemasDoHtml, montarRegistro, ver, gravar, descreverMeta };
