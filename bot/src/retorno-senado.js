// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// RETORNO DO SENADO no título dos itens do anúncio da convocação (15/12/2026; pedido da equipe): projeto que voltou
// do Senado sai "Emenda do Senado Federal ao PL 6461/2019" — o que se vota é a matéria do Senado. A regra é a do
// painel (analise.js); retornoSenadoDeTramitacoes é cópia idêntica da de lá (testes/retorno-senado-titulo.test.js
// compara as duas). A pauta não marca o caso: a fonte é a tramitação da Câmara. Qualquer falha de consulta = o
// título sai como antes (o anúncio nunca deixa de sair por isto).

const API = 'https://dadosabertos.camara.leg.br/api/v2';

async function getJson(url, ms = 10000) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function retornoSenadoDeTramitacoes(trs) {
  const lista = [...(trs || [])].sort((a, b) => (a.sequencia ?? 0) - (b.sequencia ?? 0));
  const txt = t => `${t.descricaoTramitacao || ''} ${t.despacho || ''}`.replace(/\s+/g, ' ');
  let ida = -1;
  lista.forEach((t, i) => { if (/vai ao Senado Federal|Remessa ao Senado Federal/i.test(txt(t))) ida = i; });
  let ret = null;
  for (const t of lista.slice(ida + 1)) {
    const s = txt(t);
    if (/(remessa|vai)\s+à\s+sanção|transformad[oa]\s+n[oa]\s+(lei|norma)/i.test(s)) { ret = null; continue; }
    // "aprovou, com emenda,o Projeto de Lei de Conversão" (MPV 1393/2026): o espaço antes do "o" pode faltar
    const of = s.match(/Senado Federal aprovou,?\s*(.{0,120}?),?\s*o\s+Projeto/i);
    if (of) {
      const termos = of[1];
      const especie = /substitutivo/i.test(termos) ? 'Substitutivo do Senado Federal'
        : /emendas\b/i.test(termos) ? 'Emendas do Senado Federal'
        : /emenda\b/i.test(termos) ? 'Emenda do Senado Federal' : null;
      if (especie) { ret = { especie, data: String(t.dataHora || '').slice(0, 10) }; continue; }
    }
    if (!ret && /Apresentação d[ae]\s+(a\s+)?(EMS\b|Emenda\/Substitutivo do Senado)|Recebido o Autógrafo da EMS\b/i.test(s)) {
      ret = { especie: 'Emendas do Senado Federal', data: String(t.dataHora || '').slice(0, 10) };
    }
  }
  return ret;
}

/**
 * "Emenda do Senado Federal" / "Emendas …" / "Substitutivo …" do item do anúncio ({ sigla, numero, ano, alvo? }),
 * ou ''. Urgência (alvo), PEC e requerimento seguem como antes; a MPV que volta do Senado com emenda ao PLV entra.
 */
async function especieDoItem(it) {
  if (!it || it.alvo || ['PEC', 'REQ', 'REC'].includes(it.sigla)) return '';
  try {
    const lista = (await getJson(`${API}/proposicoes?siglaTipo=${it.sigla}&numero=${it.numero}&ano=${it.ano}&itens=5`)).dados || [];
    if (!lista[0]) return '';
    const r = retornoSenadoDeTramitacoes((await getJson(`${API}/proposicoes/${lista[0].id}/tramitacoes`, 15000)).dados);
    return r ? r.especie : '';
  } catch (_) { return ''; }
}

module.exports = { especieDoItem, retornoSenadoDeTramitacoes };
