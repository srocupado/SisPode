// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
/* ============================================================
   DESTAQUES CRUZADOS — destaque cadastrado numa proposição que cita OUTRA (11/12/2026)

   Caso de origem: sessões de 10 e 11/12/2026. A PEC 26/2026 (ajuste fiscal) foi apensada à PEC 287/2016 e votada
   com preferência. A Câmara cadastrou os destaques na PEC 287 (a principal), mas o texto de cada um cita a PEC 26:
   "constante do art. 1º da PEC nº 26/2026", "incluído pelo art. 1º da Proposta de Emenda à Constituição nº 26".
   O fluxo normal (panel.js, buscarTextoEmenda) procura o documento na proposição da pauta e leu o substitutivo de
   2017 da PEC 287 — daí os "dispositivo não localizado". Segundo a Liderança, o caso aconteceu duas vezes na
   história da Câmara.

   Por isso a rotina é SEPARADA do fluxo normal, por decisão da Liderança: nada do que já funciona foi alterado.
   O panel.js só chama destaqueCruzadoBuscar() antes da busca normal; se ela devolver null (destaque comum, detecção
   desligada, usuário recusou, proposição citada não achada, documento indisponível), a análise segue exatamente
   como antes. Daqui só se chamam funções do painel que produzem a saída (buscarDocumento, parecerTrazSubstitutivo,
   fetchCamara, salvarSessaoLocal, fbEntradas, mostrarToast) — sem modificá-las.

   Fluxo:
   1. Detecção (pura): o texto do destaque cita uma proposição (PEC, PL, PLP, PDL, MPV, PLV, PRC) diferente da que
      está na pauta? Citação de LEI não conta ("Lei nº 9.504" não é proposição). "Apresentado a PEC 287/2016" é onde
      o destaque foi protocolado, não o alvo. MPV × PLV é o fluxo normal da Medida Provisória, não caso cruzado.
   2. A proposição citada é resolvida na API da Câmara; sem o ano (ou com o ano digitado errado: "PEC 26/20226",
      DTQ 17 de 10/12), o número é procurado entre as proposições apensadas/relacionadas à da pauta.
   3. Janela de confirmação, UMA vez por proposição da pauta: a escolha fica gravada na sessão (prop.cruzamentos)
      e vale para os demais destaques que citam a mesma proposição.
   4. Documento: o último substitutivo ou parecer com substitutivo da proposição citada; sem ele, o inteiro teor
      (para matéria do Senado, o texto aprovado pelo Senado). A análise sai pelo mesmo caminho de sempre (mesmo
      prompt, mesmo cartão, mesma gravação), com a proposição citada no lugar da da pauta.
   Desligar: chrome.storage.local { destaquesCruzadosDesligado: true } — pela opção que a janela oferece ou pela caixa
   "Detectar destaque que cita outra proposição" das Configurações, que também religa.
   ============================================================ */

'use strict';

const DC_ROTULO_SIGLA = { PEC: 'PEC', PLP: 'PLP', PLV: 'PLV', PDL: 'PDL', PDC: 'PDL', PRC: 'PRC', MPV: 'MPV', MP: 'MPV', PL: 'PL' };
// nomes por extenso, do mais longo para o mais curto ("Projeto de Lei Complementar" antes de "Projeto de Lei")
const DC_EXTENSO = [
  [/Proposta\s+de\s+Emenda\s+(?:à|a|ao)\s+Constitui[çc][ãa]o/i, 'PEC'],
  [/Projeto\s+de\s+Lei\s+Complementar/i, 'PLP'],
  [/Projeto\s+de\s+Lei\s+de\s+Convers[ãa]o/i, 'PLV'],
  [/Projeto\s+de\s+Decreto\s+Legislativo/i, 'PDL'],
  [/Projeto\s+de\s+Resolu[çc][ãa]o/i, 'PRC'],
  [/Medida\s+Provis[óo]ria/i, 'MPV'],
  [/Projeto\s+de\s+Lei/i, 'PL'],
];
const DC_RE_NUMERO = '\\s*(?:n\\.?\\s*[º°o]?|n[º°o]|nº)?\\.?\\s*(\\d{1,3}(?:\\.\\d{3})+|\\d{1,5})(?:-[A-Z])?(?:\\s*\\/\\s*(\\d{2,5})|\\s*,?\\s+de\\s+(\\d{4}))?';
const DC_RE_SIGLA = new RegExp(`\\b(PEC|PLP|PLV|PDL|PDC|PRC|MPV|PL)(?![A-Za-zÀ-ú])${DC_RE_NUMERO}`, 'g');

/** Ano da citação: "2026", "19" (→ 2019), "20226" (erro de digitação → null, resolvido pelas apensadas). */
function dcAno(a) {
  if (!a) return null;
  if (a.length === 4) return Number(a);
  if (a.length === 2) { const n = Number(a); return n <= (new Date().getFullYear() % 100) + 1 ? 2000 + n : 1900 + n; }
  return null;
}

/** Todas as citações de proposição no texto: [{ sigla, numero, ano|null, pos, protocolo }]. Pura. */
function dcCitacoes(texto) {
  const t = String(texto || '').replace(/\s+/g, ' ');
  const out = [];
  const anotar = (sigla, num, a1, a2, pos) => {
    const numero = Number(String(num).replace(/\./g, ''));
    if (!numero) return;
    const antes = t.slice(Math.max(0, pos - 30), pos);
    out.push({ sigla: DC_ROTULO_SIGLA[sigla] || sigla, numero, ano: dcAno(a1 || a2), pos,
      protocolo: /(?:apresentad[oa]s?|apensad[oa]s?)\s+(?:a|à|ao|à\s+a)\s*$/i.test(antes) });
  };
  for (const m of t.matchAll(DC_RE_SIGLA)) anotar(m[1].toUpperCase(), m[2], m[3], m[4], m.index);
  for (const [re, sigla] of DC_EXTENSO) {
    const g = new RegExp(re.source + DC_RE_NUMERO, 'gi');
    for (const m of t.matchAll(g)) {
      // "Projeto de Lei" dentro de "Projeto de Lei Complementar nº…" já foi contado pela forma mais longa
      if (out.some(c => c.pos === m.index)) continue;
      if (sigla === 'PL' && /^Projeto\s+de\s+Lei\s+(?:Complementar|de\s+Convers)/i.test(t.slice(m.index))) continue;
      anotar(sigla, m[1], m[2], m[3], m.index);
    }
  }
  return out.sort((a, b) => a.pos - b.pos);
}

const dcMesmaSigla = (a, b) => (DC_ROTULO_SIGLA[a] || a) === (DC_ROTULO_SIGLA[b] || b);
/** A citação é a própria proposição da pauta? Sem ano na citação, basta sigla e número. */
function dcEhAPropria(c, p) {
  if (!p || !p.sigla) return false;
  if (!dcMesmaSigla(c.sigla, String(p.sigla).toUpperCase()) || Number(c.numero) !== Number(p.numero)) return false;
  return !c.ano || Number(c.ano) === Number(p.ano);
}

/**
 * O destaque cita OUTRA proposição como alvo? Devolve { sigla, numero, ano|null } ou null. Pura.
 * `prop`: a proposição da pauta ({ sigla, numero, ano, projetoUrgenciado? }).
 */
function dcAlvo(d, prop) {
  if (!d || !prop) return null;
  const texto = `${d.descricao || ''} ${d.tipo || ''} ${d.tituloLink || ''}`;
  const proprias = [prop, prop.projetoUrgenciado].filter(Boolean);
  const siglaProp = String(prop.sigla || '').toUpperCase();
  for (const c of dcCitacoes(texto)) {
    if (c.protocolo) continue;
    if (proprias.some(p => dcEhAPropria(c, p))) continue;
    // Medida Provisória e o seu Projeto de Lei de Conversão: é o fluxo normal (Caso 3-MPV do panel.js)
    if ((siglaProp === 'MPV' || siglaProp === 'MP') && (c.sigla === 'PLV' || c.sigla === 'MPV')) continue;
    if (siglaProp === 'PLV' && c.sigla === 'MPV') continue;
    return { sigla: c.sigla, numero: c.numero, ano: c.ano };
  }
  return null;
}

/**
 * O dispositivo destacado, como o destaque o escreve ("inciso VI do § 21 do art. 166 da Constituição Federal,
 * constante do art. 1º da PEC nº 26/2026"): vai literal para a análise, que o procura no texto da proposição citada.
 */
function dcDispositivo(descricao) {
  let t = String(descricao || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^Destaque\s+para\s+vota[çc][ãa]o\s+em\s+separado\s*/i, '')
    .replace(/^[-–]?\s*Turno\s+\d\s*[-–]?\s*/i, '')
    .replace(/^d[oa]\(a\)\s*/i, '').replace(/^d[oa]s?\s+/i, '');
  t = t.replace(/\s*[-–]\s*\d[º°]\s*Turno\.?$/i, '')
    .replace(/,?\s*apresentad[oa]\s+(?:a|à|ao)\s+.*$/i, '')
    .replace(/,?\s*com\s+vistas?\s+[àa]\s+sua\s+supress[ãa]o\.?$/i, '')
    .replace(/[.\s]+$/, '');
  return /\bart(?:igo)?\.?\s*\d|§|inciso|al[íi]nea|express[ãa]o/i.test(t) ? t : null;
}

// ---------- Rede (só no painel) ----------

/** A proposição citada na API: { idCamara, sigla, numero, ano, chave, ementa, autor }. Sem ano, entre as relacionadas. */
async function dcResolver(alvo, prop) {
  let ano = alvo.ano;
  if (!ano && prop.idCamara) {
    try {
      const r = await fetch(`${API_BASE}/proposicoes/${prop.idCamara}/relacionadas`);
      if (r.ok) {
        const rel = ((await r.json()).dados || []).filter(x => dcMesmaSigla(String(x.siglaTipo || '').toUpperCase(), alvo.sigla) && Number(x.numero) === Number(alvo.numero));
        if (rel.length === 1) ano = Number(rel[0].ano);
        else if (rel.length > 1) console.warn('[cruzado] mais de uma proposição relacionada com o mesmo número — não escolho:', rel.map(x => `${x.siglaTipo} ${x.numero}/${x.ano}`));
      }
    } catch (e) { console.warn('[cruzado] relacionadas indisponíveis:', e.message); }
  }
  if (!ano) return null;
  const sigla = alvo.sigla;
  const data = await buscarProposicaoAPI(sigla, alvo.numero, ano).catch(() => null);   // PDL/PDC: a função já tenta as duas
  if (!data) return null;
  return { idCamara: data.id, sigla, numero: alvo.numero, ano, chave: `${sigla} ${alvo.numero}/${ano}`, ementa: data.ementa || '', autor: data.autor || '' };
}

/** O texto da proposição citada: último substitutivo (ou parecer com substitutivo); sem ele, o inteiro teor. */
async function dcDocumento(pa, referenciaLeg) {
  const doSenado = /^\s*Senado\s+Federal/i.test(pa.autor || '');
  const base = { numArtigo: null, numInciso: null, numPar: null, referenciaLeg, cruzado: pa.chave };
  try {
    const html = await fetchCamara(`https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${pa.idCamara}`);
    if (html) {
      const cod = h => { const m = (h || '').match(/codteor=(\d+)/i); return m ? parseInt(m[1], 10) : 0; };
      const ehSbt = h => /filename[=+%]*(SBT)/i.test(h);
      const links = Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('a[href*="codteor"]'))
        .map(a => a.getAttribute('href') || '').filter(h => /filename[=+%]*(SBT|PRLP)/i.test(h)).sort((a, b) => cod(b) - cod(a));
      let doc = links[0] || null;
      if (doc && !ehSbt(doc)) {
        const q = await parecerTrazSubstitutivo(resolverUrlCamara(doc));
        if (q && !q.proprio) doc = q.adota ? (links.find(ehSbt) || null) : null;
      }
      if (doc) {
        console.log('[cruzado] substitutivo da proposição citada:', resolverUrlCamara(doc));
        const info = await buscarDocumento(resolverUrlCamara(doc), { tipo: 'substitutivo', ...base });
        if (info) return info;
      }
    }
  } catch (e) { console.warn('[cruzado] pareceres indisponíveis:', e.message); }
  let url = null;
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${pa.idCamara}`);
    if (r.ok) url = (await r.json())?.dados?.urlInteiroTeor || null;
  } catch (_) { /* segue sem */ }
  if (!url) return null;
  console.log('[cruzado] inteiro teor da proposição citada:', url);
  return buscarDocumento(url, { tipo: 'pl_original', ...base, ...(doSenado ? { textoDoSenado: true } : {}) });
}

const dcChaveSegura = chave => String(chave || '').replace(/[.#$/[\]\s]+/g, '-');

/** Grava só a escolha desta proposição, sem regravar a sessão (22/12/2026: o PUT inteiro apagava o trabalho dos colegas). */
async function dcGravarEscolha(sessao, prop, chaveCruz, escolha) {
  await salvarSessaoLocal(sessao);
  const base = `${FIREBASE_URL}/sessoes/${encodeURIComponent(sessao.id)}/proposicoes`;
  const r = await fetch(`${base}.json`);
  if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
  const achada = fbEntradas(await r.json()).find(([, p]) => p && p.chave === prop.chave);
  if (!achada) return;   // ainda não está no servidor: vai com ela quando a análise for gravada
  const g = await fetch(`${base}/${achada[0]}/cruzamentos.json`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [chaveCruz]: escolha }) });
  if (!g.ok) throw new Error(`Firebase HTTP ${g.status}`);
}

async function dcDesligado() {
  try { return await new Promise(r => chrome.storage.local.get('destaquesCruzadosDesligado', x => r(!!x.destaquesCruzadosDesligado))); }
  catch (_) { return false; }
}

/** Janela de confirmação. Resolve 'usar' | 'manter' | 'desligar'. Sem inline handler (CSP MV3). */
function dcPerguntar(prop, pa) {
  return new Promise(resolve => {
    const fundo = document.createElement('div');
    fundo.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
    const caixa = document.createElement('div');
    caixa.style.cssText = 'background:#fff;color:#1a1a1a;max-width:520px;width:100%;border-radius:10px;padding:20px 22px;box-shadow:0 10px 30px rgba(0,0,0,.25);font-size:14px;line-height:1.5';
    const titulo = document.createElement('h3');
    titulo.style.cssText = 'margin:0 0 10px;font-size:16px;color:#006633';
    titulo.textContent = `Este destaque é sobre a ${pa.chave}`;
    const p1 = document.createElement('p');
    p1.style.margin = '0 0 8px';
    p1.textContent = `O destaque está cadastrado na ${prop.chave}, mas o texto dele cita a ${pa.chave}${pa.ementa ? ` (${pa.ementa.slice(0, 140)}${pa.ementa.length > 140 ? '…' : ''})` : ''}.`;
    const p2 = document.createElement('p');
    p2.style.margin = '0 0 14px';
    p2.textContent = `Posso buscar o texto da ${pa.chave} e fazer a análise sobre ele. A escolha vale para os demais destaques da ${prop.chave} que citam a ${pa.chave}.`;
    const linha = document.createElement('div');
    linha.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end';
    const botao = (rot, val, primario) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = rot;
      b.style.cssText = `padding:8px 12px;border-radius:6px;border:1px solid ${primario ? '#006633' : '#c8d0d8'};background:${primario ? '#006633' : '#fff'};color:${primario ? '#fff' : '#1a1a1a'};cursor:pointer;font-size:13px`;
      b.addEventListener('click', () => { fundo.remove(); resolve(val); });
      return b;
    };
    linha.append(botao('Desligar esta detecção', 'desligar'), botao(`Manter na ${prop.chave}`, 'manter'), botao(`Analisar na ${pa.chave}`, 'usar', true));
    caixa.append(titulo, p1, p2, linha);
    fundo.append(caixa);
    document.body.append(fundo);
  });
}

/**
 * Ponto de entrada (chamado pelo panel.js antes da busca normal). Devolve { infoEmenda, prop } para a análise usar a
 * proposição citada, ou null para seguir o fluxo normal. Nunca lança.
 */
async function destaqueCruzadoBuscar(d, prop) {
  try {
    const alvo = dcAlvo(d, prop);
    if (!alvo) return null;
    if (await dcDesligado()) { console.log('[cruzado] detecção desligada — fluxo normal'); return null; }
    const pa = await dcResolver(alvo, prop);
    if (!pa) { console.warn('[cruzado] proposição citada não localizada na Câmara:', alvo); return null; }
    prop.cruzamentos = prop.cruzamentos || {};
    // "PEC-26-2026": o Firebase não aceita "/" em nome de chave (a gravação da sessão com "PEC 26/2026" seria recusada)
    const chaveCruz = dcChaveSegura(pa.chave);
    let escolha = prop.cruzamentos[chaveCruz];
    if (!escolha) {
      escolha = await dcPerguntar(prop, pa);
      if (escolha === 'desligar') {
        try { chrome.storage.local.set({ destaquesCruzadosDesligado: true }); } catch (_) {}
        const caixa = document.getElementById('config-destaques-cruzados');
        if (caixa) caixa.checked = false;
        mostrarToast('Detecção de destaque cruzado desligada. A análise segue pelo fluxo normal.', 'info');
        return null;
      }
      prop.cruzamentos[chaveCruz] = escolha;
      try { await dcGravarEscolha(app.sessaoAtual, prop, chaveCruz, escolha); } catch (e) { console.warn('[cruzado] escolha não gravada (vale só nesta tela):', e.message); }
    }
    if (escolha !== 'usar') return null;
    const referenciaLeg = dcDispositivo(d.descricao);
    const info = await dcDocumento(pa, referenciaLeg);
    if (!info) {
      mostrarToast(`Não consegui o texto da ${pa.chave}: a análise segue pelo fluxo normal. Se preciso, use a entrada manual.`, 'aviso');
      return null;
    }
    d.analisadoSobre = pa.chave;
    mostrarToast(`Analisando sobre o texto da ${pa.chave} (destaque cadastrado na ${prop.chave}).`, 'sucesso');
    return { infoEmenda: info, prop: { ...prop, chave: pa.chave, ementa: pa.ementa, sigla: pa.sigla, numero: pa.numero, ano: pa.ano, idCamara: pa.idCamara, autor: pa.autor } };
  } catch (e) {
    console.warn('[cruzado] falhou — fluxo normal:', e);
    return null;
  }
}

// A caixa "Detectar destaque que cita outra proposição" das Configurações (panel.html) é desta rotina: ela mesma
// lê e grava a opção, para o panel.js não precisar saber dela. Marcar a caixa religa a detecção desligada na janela.
(function ligarCaixaDaConfiguracao() {
  if (typeof document === 'undefined' || typeof chrome === 'undefined' || !chrome.storage) return;
  const ligar = () => {
    const caixa = document.getElementById('config-destaques-cruzados');
    if (!caixa) return;
    dcDesligado().then(off => { caixa.checked = !off; });
    caixa.addEventListener('change', () => {
      try { chrome.storage.local.set({ destaquesCruzadosDesligado: !caixa.checked }); } catch (_) {}
    });
    // a janela de configurações é reaberta muitas vezes: a caixa reflete o estado atual a cada abertura
    const modal = document.getElementById('modal-configuracoes');
    if (modal && typeof MutationObserver === 'function') new MutationObserver(() => dcDesligado().then(off => { caixa.checked = !off; })).observe(modal, { attributes: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ligar); else ligar();
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { dcCitacoes, dcAlvo, dcDispositivo, dcAno, dcEhAPropria };
}
