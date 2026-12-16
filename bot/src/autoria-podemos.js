// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// AUTORIA E RELATORIA DO PODEMOS no título dos itens (14/12/2026; pedido da Liderança). O mesmo texto da mensagem
// dos apelidos do painel (analise.js, condicaoPodemosNoTitulo):
//   "PL 5389/2019, DE AUTORIA DO DEP. MARRECA FILHO"  ·  "PLP 131/2026, RELATADO PELO DEP. MARANGONI"
//   "…, DE AUTORIA DA DEP. X E RELATADO PELO DEP. Y"
// Autoria = 1º signatário (ordemAssinatura 1) ou signatário único do Podemos — coautoria fica de fora. Relatoria =
// relator do Podemos em Plenário (não se aplica à urgência). Gênero pelo cadastro da Câmara (siglaSexo=F).
// Qualquer falha de consulta = sem condição no título (o anúncio nunca deixa de sair por isto).

const API = 'https://dadosabertos.camara.leg.br/api/v2';

async function getJson(url, ms = 10000) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

// Bancada do Podemos (ids) e deputadas (ids): uma consulta por hora.
let _bancada = null, _bancadaEm = 0;
async function bancada() {
  if (_bancada && Date.now() - _bancadaEm < 3600e3) return _bancada;
  const [todos, fem] = await Promise.all([
    getJson(`${API}/deputados?siglaPartido=PODE&itens=100`),
    getJson(`${API}/deputados?siglaPartido=PODE&siglaSexo=F&itens=100`),
  ]);
  const ids = new Set((todos.dados || []).map(d => String(d.id)));
  if (!ids.size) throw new Error('bancada vazia');
  _bancada = { ids, idsF: new Set((fem.dados || []).map(d => String(d.id))), porNome: new Map((todos.dados || []).map(d => [chaveNome(d.nome), String(d.id)])) };
  _bancadaEm = Date.now();
  return _bancada;
}

const chaveNome = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const idDaUri = uri => (/\/deputados\/(\d+)/.exec(String(uri || '')) || [])[1] || '';
const maiusc = n => String(n || '').trim().toLocaleUpperCase('pt-BR');

/** Texto da condição: ", DE AUTORIA DO DEP. X E RELATADO PELA DEP. Y" — ou ''. autor/relator: { nome, feminino }. */
function textoCondicao({ autor, relator } = {}) {
  const partes = [];
  if (autor && autor.nome) partes.push(`DE AUTORIA ${autor.feminino ? 'DA' : 'DO'} DEP. ${maiusc(autor.nome)}`);
  if (relator && relator.nome) partes.push(`RELATADO ${relator.feminino ? 'PELA' : 'PELO'} DEP. ${maiusc(relator.nome)}`);
  return partes.length ? `, ${partes.join(' E ')}` : '';
}

/** O 1º signatário do Podemos entre os autores da API (ou o signatário único), ou null. */
function autorPrincipal(autores, ids) {
  const lista = autores || [];
  const temOrdem = lista.some(a => Number.isFinite(Number(a.ordemAssinatura)));
  const a = temOrdem ? lista.find(x => Number(x.ordemAssinatura) === 1) : (lista.length === 1 ? lista[0] : null);
  const id = a && idDaUri(a.uri);
  return id && ids.has(id) ? { id, nome: a.nome } : null;
}

/**
 * A condição de um item da pauta do anúncio ({ sigla, numero, ano, alvo?, relatorId?, relator?, relPartido? }).
 * A autoria é a da matéria votada (na urgência, a do projeto urgenciado).
 */
async function condicaoDoItem(it) {
  let b;
  try { b = await bancada(); } catch (_) { return ''; }
  const alvo = it.alvo || it;
  let autor = null, relator = null;
  try {
    const j = await getJson(`${API}/proposicoes?siglaTipo=${alvo.sigla}&numero=${alvo.numero}&ano=${alvo.ano}&itens=5`);
    const lista = j.dados || [];
    const p = alvo.sigla === 'REQ' && lista.length > 1 ? null : lista[0];   // REQ homônimo: não escolhe
    if (p) {
      const a = autorPrincipal((await getJson(`${API}/proposicoes/${p.id}/autores`)).dados, b.ids);
      if (a) autor = { nome: a.nome, feminino: b.idsF.has(a.id) };
    }
  } catch (_) { /* sem autoria no título */ }
  if (!it.alvo) {
    const rid = it.relatorId ? String(it.relatorId) : '';
    if (rid && b.ids.has(rid)) relator = { nome: it.relator, feminino: b.idsF.has(rid) };
    else if (!rid && it.relator) {   // página da sessão: nome e partido do relator, sem o id
      const pid = b.porNome.get(chaveNome(it.relator));
      if (pid || /^PODE$/i.test(it.relPartido || '')) relator = { nome: it.relator, feminino: !!(pid && b.idsF.has(pid)) };
    }
  }
  return textoCondicao({ autor, relator });
}

module.exports = { condicaoDoItem, textoCondicao, autorPrincipal, bancada, _limpar: () => { _bancada = null; } };
