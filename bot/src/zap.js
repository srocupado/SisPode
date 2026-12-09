// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// MENSAGEM DE WHATSAPP SOBRE O MÉRITO (/zap) — pedido de 08/12/2026.
//
// A equipe pedia à mão um resumo de WhatsApp da nota técnica: título, blocos por tema com emoji, tópicos curtos
// com os números e a assinatura da Assessoria. O bot passa a montar essa mensagem sozinho, de duas fontes:
//   1. /zap PL 1922/2022 — a nota salva no SisPode. Vale a mais completa que houver: a NTA (/pareceres), feita
//      pela equipe ou pela extensão; sem NTA, a nota técnica do item (/analises_pauta). Sem nota, não há
//      mensagem: escrever a partir da ementa daria um texto raso (o bot avisa e aponta o /analisar e o /avulsa).
//   2. PDF de nota técnica no grupo — sozinho quando o PDF traz o cabeçalho das nossas notas ("Nota Técnica" +
//      "Liderança do Podemos"); qualquer outro PDF só com a legenda "zap" (ou /zap em resposta ao arquivo), para
//      o bot não gastar chave com todo PDF que cair no grupo.
// Regras da mensagem (as mesmas da NTA): só o que está na nota, sem posição recomendada e sem avaliação de
// imprensa; formato do WhatsApp (*negrito* com um asterisco, _itálico_), sem tabela nem link.
// CONFERÊNCIA: todo número da mensagem tem de existir na nota. O que a IA trouxer de fora sai apontado num
// aviso à parte, para a equipe conferir antes de colar.
// CHAVES: as do revezamento do modo automático (/chavesauto), em rodízio; a que falhar passa a vez à seguinte.

const { fbGet, fbQuery } = require('./firebase');
const { chamarIAtexto } = require('./ia');
const { carregarAnaliseMaisRecente, extrairRefProposicao } = require('./perguntar');

const ASSINATURA = '_Assessoria Técnica da Liderança do Podemos_';
const MAX_FONTE = 150000;      // caracteres da nota que vão à IA (uma NTA de 30 páginas tem cerca de 70 mil)
const TAM_TELEGRAM = 3900;     // o Telegram corta em 4096; a mensagem longa sai em partes, sempre entre blocos

// ---------- Texto da fonte (puro) ----------

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function htmlParaTexto(html) {
  return String(html || '')
    .replace(/<(style|script|svg|head)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/table|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, n) => ENT[n])
    .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// NTA gerada pela extensão: o registro é estruturado (ficha, tese, alterações, direito comparado…), e quem o
// transforma em documento é a página. Para a mensagem basta o conteúdo: sai como linhas "campo: valor", sem os
// bastidores da geração (chamadas à IA, catálogo, conferência, o inteiro teor da proposição).
const NTA_FORA = new Set(['chamadas', 'catalogo', 'conferencia', 'apuracao', 'carimbo', 'texto', 'textoLimpo', 'textoAnalisado', 'validacao',
  'processo', 'rubrica', 'duracaoMs', 'meta', 'secoes', 'geradoEm', 'geradoPor', 'truncado', 'refeita', 'temSerie', 'versao', 'html', 'manual',
  'prompt', 'resposta', 'truncada', 'web', 'leiTentada', 'contraditorio']);
const NTA_ORDEM = ['ficha', 'situacao', 'tese', 'alteracoes', 'dossie', 'comparada', 'posicoes', 'jurisprudencia', 'infralegal', 'lentes', 'ressalvasValidade'];
function aplainar(v, nivel = 0, saida = []) {
  const rec = '  '.repeat(nivel);
  if (v == null || typeof v === 'boolean') return saida;
  if (typeof v !== 'object') { const s = String(v).trim(); if (s) saida.push(rec + s); return saida; }
  if (Array.isArray(v)) {
    for (const x of v) {
      if (x == null || typeof x === 'boolean') continue;
      if (typeof x !== 'object') { saida.push(`${rec}- ${String(x).trim()}`); continue; }
      saida.push(`${rec}-`); aplainar(x, nivel + 1, saida);
    }
    return saida;
  }
  for (const [k, x] of Object.entries(v)) {
    if (NTA_FORA.has(k) || x == null || typeof x === 'boolean' || x === '') continue;
    if (typeof x !== 'object') saida.push(`${rec}${k}: ${String(x).trim()}`);
    else { saida.push(`${rec}${k}:`); aplainar(x, nivel + 1, saida); }
  }
  return saida;
}
function textoDaNtaGerada(p) {
  const chaves = [...NTA_ORDEM.filter(k => k in (p || {})), ...Object.keys(p || {}).filter(k => !NTA_ORDEM.includes(k) && !NTA_FORA.has(k))];
  return chaves.map(k => { const l = aplainar(p[k], 1); return l.length ? `${k.toUpperCase()}\n${l.join('\n')}` : ''; }).filter(Boolean).join('\n\n');
}

/** O texto de um registro de /pareceres: a NTA da equipe (html) ou a da extensão (estruturada). */
function textoDaNta(p) {
  if (!p) return '';
  return p.html ? htmlParaTexto(p.html) : textoDaNtaGerada(p);
}

/**
 * PDF com o cabeçalho das nossas notas: o título começa por "Nota Técnica" (a NTA, a Nota Técnica curta, a de
 * MP, a avulsa do bot) e a linha seguinte traz a Liderança do Podemos. É o que dispara sozinho no grupo. Os
 * outros documentos da casa (pauta, quadro comparativo, briefing, relatório de conferência) não começam assim.
 */
function ehNotaDaCasa(texto) {
  const topo = String(texto || '').slice(0, 400);
  return /^\s*nota\s+t[ée]cnica/i.test(topo) && /lideran[çc]a\s+do\s+podemos/i.test(topo);
}

/** O PDF tem texto que dá para ler? (escaneado ou com fonte sem mapa de caracteres: não) */
function textoLegivel(texto) {
  const t = String(texto || '');
  const letras = (t.match(/\p{L}/gu) || []).length;
  if (letras < 400) return false;
  const comuns = (t.toLowerCase().match(/(?<![\p{L}])(de|da|do|que|para|com|não|os|em|ao|se)(?![\p{L}])/gu) || []).length;
  return comuns >= letras / 150;
}

// ---------- Pedido em texto livre ----------

const RE_ZAP = /(?<![\p{L}\d])zap(?![\p{L}\d])/iu;
const RE_MSG_WHATS = /(?<![\p{L}])(mensagem|msg|texto|resumo)\s+(?:d[eo]|para\s+o|para|pr[ao])\s+(whats\s*app|whats|wpp|zap)(?![\p{L}])/iu;
const RE_PEDE = /(?<![\p{L}])(mont[ae]r?|fa[zç]a?|fazer|ger[ae]r?|cri[ae]r?|prepar[ae]r?|escrev[ae]r?|redij[ae]|redigir|mand[ae]r?|envi[ae]r?|quero|queria|preciso|precisamos|solt[ae]r?|sai|sair)(?![\p{L}])/iu;
/**
 * "monta o zap do PL 1922/2022", "faz a mensagem de WhatsApp do PLP 42 de 2023": pedido da mensagem em texto
 * livre, reconhecido pelo código (sem gastar a chave de quem pede com a interpretação da frase).
 * → { temRef } ou null. Vale quando a frase fala em "zap" ou em mensagem/texto/resumo de WhatsApp E traz a
 * proposição ou um verbo de pedido; "me chama no zap" e "qual o WhatsApp do líder?" não são pedido.
 */
function pedidoDeZap(texto) {
  const t = String(texto || '');
  if (!RE_ZAP.test(t) && !RE_MSG_WHATS.test(t)) return null;
  const temRef = !!extrairRefProposicao(t);
  if (!temRef && !(RE_PEDE.test(t) && (RE_MSG_WHATS.test(t) || /(?<![\p{L}])(o|um|esse|este)\s+zap(?![\p{L}\d])/iu.test(t)))) return null;
  return { temRef };
}

// ---------- Prompt ----------

function montarPrompt({ rotulo, texto }) {
  return [
    'Você é assessor técnico da Liderança do Podemos na Câmara dos Deputados. Escreva UMA mensagem de WhatsApp que resuma o MÉRITO da proposição, usando SOMENTE a nota técnica abaixo.',
    '',
    'FORMATO (obrigatório, é o do WhatsApp):',
    '- 1ª linha: 📌 *Título curto da matéria* (o tipo e o número, se houver, e o assunto em poucas palavras).',
    '- 2ª linha: _identificação em itálico_ (Casa, número, autor, relator e data do texto, o que a nota trouxer, separados por " · ").',
    '- Depois, blocos por tema, separados por uma linha em branco. Cada bloco: uma linha com um emoji e o título em negrito (ex.: ✂️ *Emendas parlamentares*) e, abaixo, tópicos começando por "• ".',
    '- Cada tópico é uma frase curta e direta, com o dado concreto: valor, percentual, prazo, dispositivo, quem é atingido. Sem introdução e sem conclusão.',
    '- Negrito é *assim*, com UM asterisco de cada lado; itálico é _assim_. Não use **, #, tabela, link, lista numerada nem bloco de código.',
    `- Última linha, sozinha: ${ASSINATURA}`,
    '',
    'CONTEÚDO (obrigatório):',
    '- Só o que está na nota. Não acrescente fato, número, data, nome ou explicação que não esteja nela.',
    '- Copie os números exatamente como estão na nota (pode abreviar "bilhões" para "bi" e "milhões" para "mi"). Não arredonde nem faça conta nova.',
    '- NÃO recomende posição de voto nem diga se a matéria é boa ou ruim.',
    '- NÃO inclua avaliação, opinião ou interpretação de jornal, de colunista ou de entidade. Declaração de parlamentar citada na nota pode entrar, com o nome dele.',
    '- Comece pelo que a proposição faz e pelo que mais pesa; siga a ordem dos temas da nota. Se a nota tratar de tramitação, feche com um bloco 🗓️ *Tramitação*.',
    '- Tamanho: proporcional à nota. Nota curta, de 3 a 5 blocos; nota longa, até 12 blocos. De 2 a 8 tópicos por bloco. No máximo 6.000 caracteres.',
    '- Português do Brasil, em linguagem direta. Sem "vale destacar", "é importante notar", "em suma".',
    '',
    'Responda SÓ com a mensagem, sem comentário antes nem depois.',
    '',
    `MATÉRIA: ${rotulo || 'a identificada na nota'}`,
    '',
    '=== NOTA TÉCNICA ===',
    String(texto || '').slice(0, MAX_FONTE),
    '=== FIM DA NOTA ===',
  ].join('\n');
}

// ---------- Saída da IA → mensagem (puro) ----------

/** Acerta o que a IA costuma errar no formato: cercas de código, ** e #, marcador de tópico, assinatura. */
function limparMensagem(saida) {
  let s = String(saida || '').replace(/\r/g, '').trim();
  s = s.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '').trim();
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '*$1*').replace(/__([^_\n]+)__/g, '_$1_');
  s = s.split('\n').map(l => l
    .replace(/^\s*#{1,6}\s+(.*?)\s*$/, (_, t) => (/^\*.*\*$/.test(t) ? t : `*${t}*`))
    .replace(/^\s*[-*–]\s+(?!\*)/, '• ')
    .replace(/^\s*•\s*/, '• ')
    .replace(/[ \t]+$/, '')).join('\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  // a assinatura é sempre a nossa, uma vez, no fim
  s = s.split('\n').filter(l => !/assessoria\s+t[ée]cnica\s+da\s+lideran[çc]a/i.test(l)).join('\n').trim();
  return `${s}\n\n${ASSINATURA}`;
}

/** Parte a mensagem longa ENTRE blocos (linha em branco), para nenhum tema sair cortado no meio. */
function fatiarPorBlocos(texto, tam = TAM_TELEGRAM) {
  const partes = [];
  let atual = '';
  for (const bloco of String(texto || '').split(/\n{2,}/)) {
    if (atual && atual.length + 2 + bloco.length > tam) { partes.push(atual); atual = ''; }
    if (bloco.length > tam) {   // um bloco sozinho maior que o limite: aí parte por linha
      for (const linha of bloco.split('\n')) {
        if (atual && atual.length + 1 + linha.length > tam) { partes.push(atual); atual = ''; }
        atual = atual ? `${atual}\n${linha}` : linha.slice(0, tam);
      }
      continue;
    }
    atual = atual ? `${atual}\n\n${bloco}` : bloco;
  }
  if (atual) partes.push(atual);
  return partes;
}

// ---------- Conferência dos números (puro) ----------

const RE_NUM = /\d+(?:[.,/]\d+)*/g;
/** "1.234,50" → "1234.5"; "17,30" → "17.3"; "2027" → "2027". */
function canonico(tok) {
  let t = tok;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '');
  t = t.replace(',', '.');
  const n = Number(t);
  return Number.isFinite(n) ? String(n) : tok;
}
// A nota escreve por extenso o que a mensagem costuma trazer em algarismos: "dez metros cúbicos" → "10 m³",
// "05 de julho de 2023" → "05/07/2023". Os dois casos contam como presentes na nota.
const UNID = { um: 1, uma: 1, dois: 2, duas: 2, 'três': 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9 };
const EXT = { ...UNID, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100, cento: 100, duzentos: 200, trezentos: 300,
  quatrocentos: 400, quinhentos: 500, seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900, mil: 1000 };
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
function porExtenso(fonte) {
  const t = String(fonte || '').toLowerCase(), v = new Set();
  for (const m of t.matchAll(/(?<![\p{L}])([\p{L}]+)(?:\s+e\s+([\p{L}]+))?(?![\p{L}])/gu)) {
    if (!(m[1] in EXT)) continue;
    v.add(String(EXT[m[1]]));
    if (m[2] && EXT[m[1]] >= 20 && EXT[m[1]] < 100 && m[2] in UNID) v.add(String(EXT[m[1]] + UNID[m[2]]));
  }
  return v;
}
function datasPorExtenso(fonte) {
  const d = new Set();
  for (const m of String(fonte || '').toLowerCase().matchAll(new RegExp(`(\\d{1,2})º?\\s+de\\s+(${MESES.join('|')})(?:\\s+de\\s+(\\d{4}))?`, 'g'))) {
    const dia = +m[1], mes = MESES.indexOf(m[2]) + 1;
    d.add(`${dia}/${mes}`);
    if (m[3]) d.add(`${dia}/${mes}/${m[3]}`);
  }
  return d;
}
const semMilhar = t => String(t).replace(/(\d)\.(?=\d{3}(?!\d))/g, '$1');
/**
 * Números da mensagem que NÃO estão na nota. Os simples, pelo valor ("13" casa com "13,0" e com "treze"). Os
 * com barra: a data vale escrita assim ou por extenso na nota; o número de norma ou de proposição ("11.445/2007",
 * "PL 4983/2023") vale quando o número e o ano estão na nota. Inteiro de um algarismo não é conferido.
 */
function numerosFora(mensagem, fonte) {
  const F = String(fonte || ''), Fs = semMilhar(F);
  const valores = new Set((F.match(RE_NUM) || []).flatMap(t => (t.includes('/') ? t.split('/') : [t])).map(canonico));
  // valor por extenso em algarismos ("R$ 50.000.000.000,00") também vale abreviado: 50 (bi), 50.000 (mi)
  for (const v of [...valores]) {
    const n = Number(v);
    if (!(n >= 1000)) continue;
    for (const d of [1e3, 1e6, 1e9, 1e12]) { const q = n / d; if (q >= 1 && Number.isInteger(q * 100)) valores.add(String(q)); }
  }
  for (const v of porExtenso(F)) valores.add(v);
  const datas = datasPorExtenso(F);
  const fora = [];
  for (const tok of new Set(String(mensagem || '').match(RE_NUM) || [])) {
    if (tok.includes('/')) {
      const partes = tok.split('/');
      const comoData = partes.map((x, k) => (k < 2 ? String(+x) : x)).join('/');
      const normaOuProposicao = partes.length === 2 && /^\d{4}$/.test(partes[1]) && partes.every(x => valores.has(canonico(x)));
      if (!(Fs.includes(semMilhar(tok)) || datas.has(comoData) || normaOuProposicao)) fora.push(tok);
      continue;
    }
    if (/^\d$/.test(tok)) continue;
    if (!valores.has(canonico(tok))) fora.push(tok);
  }
  return fora;
}

// ---------- Chaves em rodízio ----------

let _vez = 0;
const reiniciarRoda = () => { _vez = 0; };   // para o teste
/**
 * Chama a IA na chave da vez; a que falhar passa à seguinte da roda. → { texto, dono, tentativas }.
 * chaves: [{ dono, provedor, apiKey, modelo }] (revezamento.chaves()).
 */
async function gerarComRoda(prompt, chaves, chamar = chamarIAtexto) {
  if (!chaves || !chaves.length) throw new Error('sem chave de IA no revezamento (o administrador precisa de uma chave no /config)');
  const inicio = _vez++ % chaves.length;
  const erros = [];
  for (let k = 0; k < chaves.length; k++) {
    const c = chaves[(inicio + k) % chaves.length];
    try {
      const texto = await chamar({ provedor: c.provedor, apiKey: c.apiKey, modelo: c.modelo, prompt, maxTokens: 6000 });
      if (texto && texto.trim()) return { texto, dono: c.dono, tentativas: k + 1 };
      erros.push(`${c.dono}: resposta vazia`);
    } catch (e) { erros.push(`${c.dono}: ${e.message}`); }
  }
  throw new Error(`a IA não respondeu em nenhuma chave da roda (${erros.join('; ')})`);
}

// ---------- Fonte: a nota salva no SisPode ----------

const dataDe = p => Date.parse((p && ((p.meta && p.meta.em) || p.geradoEm)) || '') || 0;
const diaBR = ms => (ms ? new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '');

/**
 * A nota mais completa da proposição: NTA (/pareceres, a mais recente entre a da pauta e a individual) e, sem
 * ela, a nota técnica do item. → { texto, origem } ou null. dep: { fbGet, fbQuery, analise } (para o teste).
 */
async function fonteDaProposicao(chave, dep = {}) {
  const ler = dep.fbGet || fbGet, consultar = dep.fbQuery || fbQuery, analise = dep.analise || carregarAnaliseMaisRecente;
  let nomes = [];
  try { nomes = Object.keys((await consultar('/pareceres', '?shallow=true')) || {}); } catch (_) {}
  const alvo = `__${chave}`.toUpperCase();
  let melhor = null;
  for (const nome of nomes.filter(n => n.toUpperCase().endsWith(alvo))) {
    let p = null;
    try { p = await ler(`/pareceres/${encodeURIComponent(nome)}`); } catch (_) {}
    if (p && (!melhor || dataDe(p) > dataDe(melhor))) melhor = p;
  }
  const textoNta = textoDaNta(melhor);
  if (textoNta.length > 400) {
    return { texto: textoNta, origem: `NTA salva no SisPode (${melhor.manual || melhor.html ? 'elaborada pela equipe' : 'gerada na extensão'}${dataDe(melhor) ? `, ${diaBR(dataDe(melhor))}` : ''})` };
  }
  const a = await analise(chave);
  const md = a ? String(a.markdown || htmlParaTexto(a.html) || '').replace(/\[\[[^\]\n]{0,60}\]\]/g, '').replace(/[ \t]+\n/g, '\n').trim() : '';   // sem os marcadores do editor ([[justify]], [[ACOLHIMENTO:…]])
  if (md.length > 200) {
    const quando = Date.parse(a.editadoEm || a.geradoEm || '') || 0;
    return { texto: md, origem: `nota técnica salva no SisPode${quando ? ` (${diaBR(quando)})` : ''}` };
  }
  return null;
}

// ---------- A mensagem ----------

/**
 * Da nota à mensagem. → { mensagem, partes, fora, dono, tentativas, cortada }.
 * cfg: { chaves: [...], chamar? }.
 */
async function mensagemDeMerito({ rotulo, texto }, cfg) {
  const fonte = String(texto || '');
  const r = await gerarComRoda(montarPrompt({ rotulo, texto: fonte }), cfg.chaves, cfg.chamar);
  const mensagem = limparMensagem(r.texto);
  // o número da própria matéria vem do rótulo (a nota técnica do item nem sempre o repete no texto)
  return { mensagem, partes: fatiarPorBlocos(mensagem), fora: numerosFora(mensagem, `${rotulo || ''}\n${fonte}`), dono: r.dono, tentativas: r.tentativas, cortada: fonte.length > MAX_FONTE };
}

/** O aviso que acompanha a mensagem quando há o que conferir (vazio = nada a avisar). */
function textoAvisos(r) {
  const L = [];
  if (r.fora && r.fora.length) L.push(`⚠ Confira antes de enviar: ${r.fora.length === 1 ? 'este número não está' : 'estes números não estão'} na nota: ${r.fora.slice(0, 20).join(', ')}${r.fora.length > 20 ? '…' : ''}.`);
  if (r.cortada) L.push('⚠ A nota é maior do que cabe numa chamada: a mensagem considerou só o começo dela.');
  return L.join('\n');
}

module.exports = {
  ASSINATURA, MAX_FONTE, htmlParaTexto, textoDaNtaGerada, textoDaNta, ehNotaDaCasa, textoLegivel, montarPrompt, limparMensagem,
  fatiarPorBlocos, numerosFora, canonico, gerarComRoda, reiniciarRoda, fonteDaProposicao, pedidoDeZap, mensagemDeMerito, textoAvisos,
};
