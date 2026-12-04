// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// Medidas Provisórias: leitura da MP na página do Planalto, prazos de
// tramitação e os textos do aviso. Portado do bot Concierge (dou_monitor.py e
// dou_planalto.py), que roda essa rotina desde 2026.
//
// A fonte é o PLANALTO, por uma propriedade que índice de Diário Oficial não
// tem: a URL é determinística e a numeração é sequencial —
//     …/2026/mpv/mpv1404.htm → 200      …/mpv1406.htm → 404
// Então "saiu MP nova?" vira "existe a MP seguinte à última que conheço?":
// não depende de data nem de edição (normal ou extra).
//
// Regra herdada: a identidade da MP vem DA MP (título e rodapé da página),
// nunca do pedido. MP assinada em 31/12 sai no DOU de 1º/1; a data do título
// é a da assinatura, a do rodapé é a da publicação — e os prazos contam da
// publicação.

const PLANALTO = 'https://www.planalto.gov.br';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
// O Planalto pendura a conexão por dezenas de segundos quando está caindo.
const TIMEOUT_MS = 15000;
// Teto do texto mandado à IA. MP comum tem de 5 a 60 mil caracteres.
const MAX_TEXTO = 200000;

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const semAcento = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** "Não sei": o Planalto respondeu, mas não dá para dizer se a MP existe
 *  (página de bloqueio/erro com status 200, página de outro número, rede).
 *  NUNCA pode virar "não há MP nova". */
class MPInconclusiva extends Error {}

// ---------- datas (sempre "AAAA-MM-DD", sem fuso) ----------

function iso(ano, mes, dia) {
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null;
  return d.toISOString().slice(0, 10);
}
const partes = d => String(d).split('-').map(Number);
function somarDias(d, n) {
  const [a, m, dia] = partes(d);
  return new Date(Date.UTC(a, m - 1, dia + n)).toISOString().slice(0, 10);
}
const br = d => { const [a, m, dia] = partes(d); return `${String(dia).padStart(2, '0')}/${String(m).padStart(2, '0')}/${a}`; };
function dataExtenso(d) {
  const [a, m, dia] = partes(d);
  return `${dia === 1 ? '1º' : dia} de ${MESES[m - 1]} de ${a}`;
}
/** Hoje em Brasília, "AAAA-MM-DD". */
function hojeBrasilia(agora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora);
}
/** 1404 → "1.404". */
function numFmt(numero) {
  const n = parseInt(String(numero).replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? n.toLocaleString('pt-BR') : String(numero);
}

// ---------- prazos ----------
// Recesso parlamentar (CF art. 57: sessão legislativa de 2/2 a 17/7 e de 1/8 a
// 22/12) → recesso de 18 a 31 de julho e de 23/dez a 1º/fev. No recesso os
// prazos CONSTITUCIONAIS da MP ficam suspensos: a eficácia pelo art. 62, § 4º,
// e o sobrestamento (§ 6º) pela prática do Congresso (as tabelas oficiais já
// descontam o recesso). O prazo de emendas (Res. 1/2002-CN) é regimental e
// corre em dias corridos.

function emRecesso(d) {
  const [, m, dia] = partes(d);
  if (m === 7) return dia >= 18;
  if (m === 12) return dia >= 23;
  if (m === 1) return true;
  if (m === 2) return dia === 1;
  return false;
}

/** `pub` + `dias`, sem contar os dias de recesso. */
function prazoSuspensoNoRecesso(pub, dias) {
  let d = pub, contados = 0;
  while (contados < dias) {
    d = somarDias(d, 1);
    if (!emRecesso(d)) contados++;
  }
  return d;
}

/** Prazos a partir da publicação no DOU. */
function prazos(pub) {
  return {
    eficaciaFim: prazoSuspensoNoRecesso(pub, 59),     // 60 dias, contado o da publicação
    sobrestamento: prazoSuspensoNoRecesso(pub, 45),
    // 6 dias contados da publicação (Res. 1/2002-CN, art. 4º, § 1º); o dia da
    // publicação não conta: DOU de 23/06 → emendas até 29/06.
    emendasFim: somarDias(pub, 6),
  };
}

// ---------- página do Planalto ----------

function periodoPlanalto(ano) {
  const ini = Math.floor((ano - 1991) / 4) * 4 + 1991;
  return `${ini}-${ini + 3}`;
}

function urlMP(numero, ano) {
  return `${PLANALTO}/ccivil_03/_ato${periodoPlanalto(ano)}/${ano}/mpv/mpv${numero}.htm`;
}

/** A página do Planalto NÃO declara charset: hoje é ISO-8859-1. Tenta UTF-8
 *  estrito primeiro (se um dia mudarem) e cai no Latin-1. Decodificar errado
 *  produz "PROVIS�RIA", o título não casa e a MP fica invisível. */
function decodificar(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (_) { return new TextDecoder('latin1').decode(buf); }
}

const ENTIDADES = {
  nbsp: ' ', quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", ordm: 'º', ordf: 'ª', sect: '§',
  deg: '°', ndash: '–', mdash: '—', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hellip: '…',
  ccedil: 'ç', Ccedil: 'Ç', ntilde: 'ñ', Ntilde: 'Ñ', middot: '·', para: '¶', laquo: '«', raquo: '»',
  frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³', euro: '€', times: '×', copy: '©',
};
for (const [nome, marca] of [['acute', '́'], ['grave', '̀'], ['circ', '̂'], ['tilde', '̃'], ['uml', '̈']]) {
  for (const v of 'aeiouAEIOU') ENTIDADES[v + nome] = (v + marca).normalize('NFC');
}

function textoDeHtml(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h\d|li|table|blockquote|center|pre)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m, n) => (n in ENTIDADES ? ENTIDADES[n] : m));
}

// Título dentro da página: "MEDIDA PROVISÓRIA Nº 1.391, DE 11 DE SETEMBRO DE
// 2026" — vem QUEBRADO em várias linhas, então a busca é no texto com os
// espaços normalizados. O dia 1º vem com ordinal ("DE 1º DE AGOSTO").
const TITULO_RE = new RegExp(
  'MEDIDA\\s+PROVIS[ÓO]RIA\\s+N[ºo°.\\s]*(?<num>[\\d.]+)\\s*,?\\s*DE\\s+' +
  '(?<dia>\\d{1,2})\\s*[ºo°]?\\s+DE\\s+(?<mes>[A-Za-zÀ-ÿ]+)\\s+DE\\s+(?<ano>\\d{4})', 'i');
// Rodapé: "Este texto não substitui o publicado no DOU de 9.10.2026" (às
// vezes "de 1º.8.2026 - Edição extra"). É a data de PUBLICAÇÃO.
const PUBLICADO_RE = /publicad[oa]\s+no\s+D\.?\s*O\.?\s*U\.?\s+de\s+(\d{1,2})\s*[ºo°]?\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})(\s*[-–—]?\s*Edi[çc][ãa]o\s+extra)?/i;
// Links que o Planalto põe entre o título e a ementa ("Exposição de motivos",
// "Convertida na Lei nº…", "Texto compilado"): não são a ementa.
const ANOTACOES_RE = /^(?:\s*(?:Exposi[çc][ãa]o\s+de\s+motivos|Texto\s+compilado|Texto\s+para\s+impress[ãa]o|Produ[çc][ãa]o\s+de\s+efeitos?|Vig[êe]ncia(?:\s+encerrada)?|Convertida\s+na\s+Lei\s+n[ºo°.\s]*[\d.]+\s*,\s*de\s+\d{4}|\(Vide[^)]*\)))+\s*/i;
const INICIO_DO_ATO_RE = /\s(O\s+PRESIDENTE|A\s+PRESIDENTA|O\s+VICE)\b/i;

/**
 * Lê a página de uma MP. null = a página não é uma MP (o Planalto às vezes
 * responde 200 com página de erro) — sem o título, NÃO se inventa MP.
 * @returns {{numero, ano, titulo, ementa, texto, dataAssinatura, dataPublicacao, edicao, textoCortado}|null}
 */
function lerPagina(conteudo) {
  const html = Buffer.isBuffer(conteudo) || conteudo instanceof Uint8Array ? decodificar(conteudo) : String(conteudo || '');
  const linhas = textoDeHtml(html).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const plano = linhas.join(' ');
  const m = TITULO_RE.exec(plano);
  if (!m) return null;
  const mes = MESES.map(semAcento).indexOf(semAcento(m.groups.mes)) + 1;
  const ano = +m.groups.ano;
  const dataAssinatura = mes ? iso(ano, mes, +m.groups.dia) : null;
  // Ementa: o que vem depois do título e antes do "O PRESIDENTE…" que abre o ato.
  const depois = plano.slice(m.index + m[0].length).replace(/^[\s.,;]+/, '');
  const fim = INICIO_DO_ATO_RE.exec(' ' + depois);
  const ementa = (fim ? depois.slice(0, Math.max(0, fim.index - 1)) : depois.slice(0, 1200))
    .replace(ANOTACOES_RE, '').replace(/^[\s.,;]+|[\s.,;]+$/g, '');
  const pub = PUBLICADO_RE.exec(plano);
  const dataPublicacao = (pub && iso(+pub[3], +pub[2], +pub[1])) || dataAssinatura;
  // O texto para a IA começa no título (antes dele é navegação da página).
  let texto = linhas.join('\n').replace(/[\s*]+$/, '');
  const noTitulo = texto.search(/MEDIDA\s+PROVIS[ÓO]RIA\s+N/i);
  if (noTitulo > 0) texto = texto.slice(noTitulo);
  const textoCortado = texto.length > MAX_TEXTO;
  return {
    numero: m.groups.num.replace(/\D/g, ''),
    ano,
    titulo: m[0].replace(/\s+/g, ' ').trim(),
    ementa,
    texto: textoCortado ? texto.slice(0, MAX_TEXTO) : texto,
    textoCortado,
    dataAssinatura,
    dataPublicacao,
    // Sem o rodapé, a data é a da assinatura: o DOU é desse dia ou de depois.
    dataPublicacaoConfirmada: !!(pub && iso(+pub[3], +pub[2], +pub[1])),
    edicao: pub && pub[4] ? 'Extra' : 'Normal',
  };
}

async function baixar(url, { fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ctrl.signal, redirect: 'follow',
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml', 'Accept-Language': 'pt-BR,pt;q=0.9' },
    });
    const corpo = res.status === 404 ? null : Buffer.from(await res.arrayBuffer());
    return { status: res.status, corpo };
  } catch (e) {
    throw new MPInconclusiva(e.name === 'AbortError'
      ? `o Planalto não respondeu em ${timeoutMs / 1000}s` : `falha de rede no Planalto (${e.message})`);
  } finally { clearTimeout(timer); }
}

/**
 * MP pelo número, direto do Planalto. null = não existe (404).
 * Qualquer outra coisa que não seja a MP pedida levanta MPInconclusiva:
 * rede, status diferente de 200/404, página 200 que não é MP (visto ao vivo
 * em 11/11/2026: "Acesso Negado!" com status 200 para TODOS os números) ou
 * página do número X servindo a MP Y.
 */
async function buscarMP(numero, ano, opts = {}) {
  const num = String(numero).replace(/\D/g, '');
  const url = urlMP(num, ano);
  const { status, corpo } = await baixar(url, opts);
  if (status === 404) return null;
  if (status !== 200) throw new MPInconclusiva(`o Planalto respondeu ${status} para a MP ${num}/${ano}`);
  const mp = lerPagina(corpo);
  if (!mp) throw new MPInconclusiva(`a página da MP ${num}/${ano} veio sem o título de MP (bloqueio ou erro do Planalto?)`);
  if (mp.numero !== num) throw new MPInconclusiva(`a página da MP ${num}/${ano} trouxe a MP ${mp.numero}`);
  return { ...mp, url };
}

/** A MP `numero` em qualquer das pastas de `anos` (a numeração NÃO reinicia
 *  na virada do ano, mas a pasta do Planalto sim). null = não existe. */
async function buscarMPnosAnos(numero, anos, opts = {}) {
  for (const ano of [...new Set(anos)]) {
    const mp = await buscarMP(numero, ano, opts);
    if (mp) return mp;
  }
  return null;
}

// Teto por sonda. Na prática são 1 ou 2 MPs novas por vez; o teto existe para
// o caso de o bot ter ficado dias fora.
const MAX_NOVAS = 12;
// 404 seguidos que encerram a varredura. Dois, e não um: se o Planalto
// demorar a publicar UMA página no meio, parar no primeiro 404 esconderia as
// seguintes.
const MAX_404_SEGUIDOS = 2;
// Quantos números ABAIXO da régua a sonda re-confere (buracos).
const JANELA_BURACOS = 15;

/**
 * MPs que existem no Planalto e ainda não são conhecidas: as de número ACIMA
 * de `ultimo` e os BURACOS logo abaixo dele (número que não está em
 * `conhecidas`).
 *
 * Lista vazia é evidência POSITIVA de ausência, então só sai com garantias:
 *  - CONTROLE: a página da própria `ultimo` tem de responder como MP nesta
 *    mesma sonda — prova que o site está servindo MPs agora;
 *  - só 404 conta como falta (buscarMP levanta no resto).
 * Falha de rede / MPInconclusiva sobem: Planalto fora é "não sei".
 */
async function sondarNovas(ultimo, anos, { conhecidas = null, ...opts } = {}) {
  const achadas = [];
  if (!(await buscarMPnosAnos(ultimo, anos, opts))) {
    throw new MPInconclusiva(`controle falhou: a MP ${ultimo} (já conhecida) não foi achada no Planalto`);
  }
  if (conhecidas && conhecidas.size) {
    const piso = Math.max(Math.min(...conhecidas), ultimo - JANELA_BURACOS);
    for (let n = piso; n < ultimo; n++) {
      if (conhecidas.has(n)) continue;
      const mp = await buscarMPnosAnos(n, anos, opts);
      if (mp) achadas.push(mp);
    }
  }
  let n = ultimo, faltas = 0;
  while (achadas.length < MAX_NOVAS && faltas < MAX_404_SEGUIDOS) {
    n++;
    const mp = await buscarMPnosAnos(n, anos, opts);
    if (!mp) { faltas++; continue; }
    faltas = 0;
    achadas.push(mp);
  }
  return achadas;
}

// ---------- textos do aviso ----------

const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Aviso da MP (HTML do Telegram): título, DOU, resumo, prazos e o link. */
function cardMP(mp, nota = null) {
  const p = prazos(mp.dataPublicacao);
  const resumo = (nota && (nota.sintese || nota.p1_contexto || nota.ementa)) || mp.ementa || '(sem ementa)';
  return [
    `📄 <b>Medida Provisória nº ${numFmt(mp.numero)}, de ${mp.ano}</b>`,
    `<i>Diário Oficial de ${br(mp.dataPublicacao)}${mp.dataPublicacaoConfirmada === false ? ' (data da assinatura — o Planalto ainda não informou a da publicação)' : ''}</i>`,
    '',
    escHtml(String(resumo).split(/\n\s*\n/)[0]),
    '',
    '⏱️ <b>Prazos</b>',
    `• Emendas até <b>${br(p.emendasFim)}</b> (23h59min)`,
    `• Sobrestamento de pauta a partir de ${br(p.sobrestamento)}`,
    `• Eficácia até ${br(p.eficaciaFim)} (prorrogável +60 dias)`,
    '',
    `<a href="${escHtml(mp.url || urlMP(mp.numero, mp.ano))}">texto no Planalto</a>`,
  ].join('\n');
}

/** Aviso para o grupo de WhatsApp dos deputados, pronto para copiar e colar
 *  (negrito do WhatsApp: *…*). Texto da Liderança. */
function mensagemGrupo(mp, nota = null) {
  const p = prazos(mp.dataPublicacao);
  const ementa = String(mp.ementa || (nota && nota.ementa) || '').trim().replace(/[\s.;]+$/, '');
  return 'Senhoras Deputadas e Senhores Deputados,\n\n' +
    'A Assessoria desta Liderança encaminha Nota Técnica elaborada a respeito da ' +
    `*Medida Provisória nº ${numFmt(mp.numero)}/${mp.ano} (${ementa}).*\n\n` +
    'O prazo para apresentação de emenda a essa Medida Provisória será do dia ' +
    `*${br(mp.dataPublicacao)} até ${br(p.emendasFim)}.*\n\n` +
    'Respeitosamente,\nLIDERANÇA DO PODEMOS';
}

const nomeArquivo = mp => `NOTA_TÉCNICA_-_MPV_nº_${mp.numero}_de_${mp.ano}.docx`;

/** "1404", "1.404", "1404/2026", "MP 1.404 de 2026", "mpv1404" → { numero, ano|null }. */
function lerPedido(texto) {
  const m = /(\d{1,2}\.?\d{3}|\d{1,4})(?:\s*(?:\/|,?\s*de\s+)\s*(\d{4}))?/i.exec(String(texto || ''));
  if (!m) return null;
  const numero = m[1].replace(/\D/g, '');
  if (!+numero) return null;
  return { numero: String(+numero), ano: m[2] ? +m[2] : null };
}

module.exports = {
  MPInconclusiva, urlMP, periodoPlanalto, lerPagina, textoDeHtml, buscarMP, buscarMPnosAnos, sondarNovas,
  prazos, emRecesso, prazoSuspensoNoRecesso, somarDias, br, dataExtenso, hojeBrasilia, numFmt,
  cardMP, mensagemGrupo, nomeArquivo, lerPedido, escHtml,
  _teste: { MAX_NOVAS, MAX_404_SEGUIDOS, JANELA_BURACOS, MAX_TEXTO },
};
