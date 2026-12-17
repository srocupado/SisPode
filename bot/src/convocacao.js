// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// Convocação de SESSÃO DELIBERATIVA do Plenário → mensagem no grupo.
//
// Pedido de 10/11/2026: toda vez que o site da Câmara publicar uma sessão
// deliberativa convocada, o bot avisa o grupo no formato que a equipe cola no
// WhatsApp:
//
//   ❗ *CONVOCAÇÃO DE SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA (10/11) – 13h55*
//
//   🗒️  *Pauta*
//   1. PL 3220/2019 (apelido)
//   2. Urgência ao PL 2167/2026 (apelido)
//
// e, sem a pauta publicada, "🗒️  *Pauta a ser divulgada oportunamente.*".
// Sessão semipresencial ganha, em seguida, o aviso do registro pelo app Infoleg.
// Quando a pauta sai DEPOIS de um aviso sem pauta, a convocação é reenviada
// uma vez, já com a pauta.
// Pauta que sai com a SESSÃO JÁ EM ANDAMENTO (09/12/2026): a sessão de 08/12 foi anunciada sem pauta, abriu às
// 14h42 e a Ordem do Dia só foi publicada às 16h59 — o vigia só olhava sessão por começar, e ninguém avisou. A
// sessão anunciada sem pauta segue vigiada depois da hora marcada, até encerrar: saindo a pauta, o grupo recebe
// "PUBLICADA A ORDEM DO DIA" com os itens (não a convocação de novo) e o modo automático é disparado. Sessão em
// andamento que o bot nunca anunciou continua sem aviso retroativo.
// Pauta REPUBLICADA depois do anúncio (10/12/2026): a sessão de 10/12 foi anunciada às 00h35 com 30 itens e,
// horas depois, a Câmara republicou a Ordem do Dia — sessão às 16h, a PEC 287/2016 do 30º para o 7º item e o
// PL 2611/2021 fora. O vigia largava a sessão assim que a anunciava com pauta, e ninguém soube. Agora a sessão
// anunciada segue vigiada até encerrar: mudou a lista de itens (entrou, saiu, mudou de posição) ou o horário, o
// grupo recebe "PAUTA ATUALIZADA" com o que mudou e a pauta inteira, e o modo automático atualiza a pauta no
// SisPode e prepara as matérias novas. A mudança só é anunciada quando aparece igual em dois ciclos seguidos (uma
// leitura parcial da página não vira aviso), e lista vazia nunca conta como "saíram todos".
//
// Fontes: a agenda do portal (camara.leg.br/agenda, categoria Plenário, de hoje
// a +7 dias) e, se ela falhar, a API de Dados Abertos; a pauta pela página da
// sessão (camara.leg.br/evento-legislativo/{id}) e, sem itens lá, pela API.
// Apelido de cada item, na ordem: o salvo no SisPode (nota técnica ou pauta
// importada); o gerado por IA na chave do admin, com o MESMO prompt da extensão;
// o de reserva, tirado da ementa (o mesmo da extensão sem chave).
// Idempotência entre reinícios: /bot/convocacoes/{id} no Firebase. Sem
// conseguir ler esse registro, o tick não envia nada (melhor atrasar que
// mandar em dobro).

const PORTAL = require('./comissoes-portal');
const AUTORIA = require('./autoria-podemos');
const RETORNO = require('./retorno-senado');
const { fbGet, fbPatch } = require('./firebase');
const { carregarAnaliseMaisRecente } = require('./perguntar');
const { pautaAtualImportada } = require('./pauta');
const { chamarIAtexto } = require('./ia');

const API = 'https://dadosabertos.camara.leg.br/api/v2';
const POLL_MS = 5 * 60e3;
const DIAS_A_FRENTE = 7;
const DIAS = ['DOMINGO', 'SEGUNDA-FEIRA', 'TERÇA-FEIRA', 'QUARTA-FEIRA', 'QUINTA-FEIRA', 'SEXTA-FEIRA', 'SÁBADO'];

const isoSP = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
const somaDias = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/** Agora em São Paulo como 'AAAA-MM-DDTHH:MM' (comparável com o início da sessão). */
function agoraSP(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

// ---------- Texto (puro) ----------

/** Sessão DELIBERATIVA do Plenário (fora as não deliberativas: solenes, de debates…). */
function ehSessaoDeliberativa(ev) {
  const t = `${ev.nome || ''} ${ev.tipo || ''}`;
  return /deliberativa/i.test(t) && !/n[ãa]o\s+deliberativa/i.test(t);
}
/** Convocada e ainda por começar (nunca anuncia sessão em andamento, encerrada ou cancelada). */
function ehConvocada(ev, agora) {
  if (!/^(convocad|agendad|prevista)/i.test(String(ev.situacao || '').trim())) return false;
  return !!ev.data && `${ev.data}T${ev.hora || '23:59'}` > agora;
}
/**
 * Sessão de HOJE que já passou da hora marcada e não acabou: aberta, ou convocada à espera de abrir. É a janela
 * em que a pauta ainda pode sair e o anúncio de convocação já não cabe.
 */
function ehEmCurso(ev, agora) {
  if (!ev.data || ev.data !== String(agora).slice(0, 10)) return false;
  const sit = String(ev.situacao || '').trim();
  if (/^(encerrad|cancelad|desconvocad|n[ãa]o\s+realizad|adiad|suspens)/i.test(sit)) return false;
  if (/^em\s+andamento/i.test(sit)) return true;
  return !!ev.hora && `${ev.data}T${ev.hora}` <= agora;
}
function tipoSessao(nome) {
  if (/extraordin/i.test(nome || '')) return 'SESSÃO EXTRAORDINÁRIA';
  if (/ordin[áa]ria/i.test(nome || '')) return 'SESSÃO ORDINÁRIA';
  return 'SESSÃO DELIBERATIVA';
}
function horaBR(hora) {
  const m = /^(\d{2}):(\d{2})/.exec(hora || '');
  return m ? `${m[1]}h${m[2] === '00' ? '' : m[2]}` : '';
}
function diaDaSessao(ev) {
  const [a, m, d] = ev.data.split('-').map(Number);
  return `${DIAS[new Date(Date.UTC(a, m - 1, d)).getUTCDay()]} (${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')})`;
}
function cabecalho(ev) {
  const h = horaBR(ev.hora);
  return `❗ *CONVOCAÇÃO DE ${tipoSessao(ev.nome)} – ${diaDaSessao(ev)}${h ? ` – ${h}` : ''}*`;
}
/** A pauta saiu com a sessão já em andamento: não é mais convocação, é a Ordem do Dia publicada. */
function cabecalhoPublicada(ev) {
  return `❗ *PUBLICADA A ORDEM DO DIA – ${tipoSessao(ev.nome)} – ${diaDaSessao(ev)}*`;
}
function montarPublicada(ev, linhas) {
  return cabecalhoPublicada(ev) + '\n\n🗒️  *Pauta*\n' + linhas.join('\n');
}

/**
 * O que mudou entre duas listas de chaves (na ordem da pauta): { entrou, saiu, moveu: [{ chave, de, para }] }.
 * "Mudou de posição" é só a matéria que saiu da sequência das demais (fora da maior subsequência comum): um item
 * novo no meio empurra os de baixo uma casa, e isso não é mudança de posição deles. Posições começam em 1.
 */
function diferencaPauta(antes, depois) {
  antes = (antes || []).filter(Boolean); depois = (depois || []).filter(Boolean);
  const A = new Set(antes), D = new Set(depois);
  const entrou = depois.filter(c => !A.has(c)), saiu = antes.filter(c => !D.has(c));
  const ca = antes.filter(c => D.has(c)), cd = depois.filter(c => A.has(c));
  const L = Array.from({ length: ca.length + 1 }, () => new Array(cd.length + 1).fill(0));
  for (let i = ca.length - 1; i >= 0; i--) for (let j = cd.length - 1; j >= 0; j--)
    L[i][j] = ca[i] === cd[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const fixos = new Set();
  for (let i = 0, j = 0; i < ca.length && j < cd.length;) {
    if (ca[i] === cd[j]) { fixos.add(ca[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  const moveu = cd.filter(c => !fixos.has(c)).map(c => ({ chave: c, de: antes.indexOf(c) + 1, para: depois.indexOf(c) + 1 }));
  return { entrou, saiu, moveu };
}
const dataBR = iso => (iso ? iso.split('-').reverse().slice(0, 2).join('/') : '');
/**
 * Aviso de pauta republicada. `rotulos`: chave → "o que será votado (apelido)"; `antes`: { hora, data } do anúncio
 * anterior (só entra o que mudou e era conhecido); `linhas`: a pauta inteira, numerada (vazia = a lista não mudou).
 */
function montarAtualizada(ev, dif, { rotulos = {}, antes = {}, linhas = [] } = {}) {
  const h = horaBR(ev.hora);
  const partes = [];
  if (antes.data && ev.data && antes.data !== ev.data) partes.push(`📅 *Data alterada:* de ${dataBR(antes.data)} para ${dataBR(ev.data)}`);
  if (antes.hora && ev.hora && antes.hora !== ev.hora) partes.push(`🕒 *Horário alterado:* de ${horaBR(antes.hora)} para ${h}`);
  const r = c => rotulos[c] || c.replace(/^([A-Z]+)-(\d+)-(\d{4})$/, '$1 $2/$3');
  if (dif.entrou.length) partes.push('➕ *Entrou*\n' + dif.entrou.map(c => `• ${r(c)}`).join('\n'));
  if (dif.saiu.length) partes.push('➖ *Saiu*\n' + dif.saiu.map(c => `• ${r(c)}`).join('\n'));
  if (dif.moveu.length) partes.push('↕️ *Mudou de posição*\n' + dif.moveu.map(m => `• ${r(m.chave)}: do ${m.de}º para o ${m.para}º item`).join('\n'));
  if (linhas.length) partes.push('🗒️  *Pauta*\n' + linhas.join('\n'));
  else partes.push('🗒️  *A pauta não mudou.*');
  return `🔄 *PAUTA ATUALIZADA – ${tipoSessao(ev.nome)} – ${diaDaSessao(ev)}${h ? ` – ${h}` : ''}*\n\n` + partes.join('\n\n');
}
// Sessão SEMIPRESENCIAL (pedido de 10/11/2026): logo depois da convocação, um
// segundo aviso — presença e voto pelo app Infoleg. Vai só no 1º anúncio da
// sessão (o reenvio com a pauta não repete).
const AVISO_SEMIPRESENCIAL = '*ATENÇÃO*❗️\n\n*Registro de presença e participação pelo app Infoleg*';
const ehSemipresencial = ev => /semipresencial/i.test(`${ev.nome || ''} ${ev.tipo || ''}`);

/** A mensagem inteira. `linhas` vazio = pauta ainda não publicada. */
function montarMensagem(ev, linhas) {
  return cabecalho(ev) + '\n\n' + (linhas && linhas.length
    ? '🗒️  *Pauta*\n' + linhas.join('\n')
    : '🗒️  *Pauta a ser divulgada oportunamente.*');
}

// "Projeto de Lei nº 2.167, de 2026" → "PL 2167/2026" (a mesma normalização da extensão).
function normalizarReferencias(t) {
  return String(t || '')
    .replace(/Projeto de Lei\s+Complementar\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(\d{4})/gi, (_, n, a) => `PLP ${n.replace(/\./g, '')}/${a}`)
    .replace(/Projeto de Lei\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(\d{4})/gi, (_, n, a) => `PL ${n.replace(/\./g, '')}/${a}`)
    .replace(/\bLei\s+Complementar\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(?:\d{1,2}[ºo]?\s+de\s+\w+\s+de\s+)?(\d{4})/gi, (_, n, a) => `Lei Complementar ${n.replace(/\./g, '')}/${a}`)
    .replace(/\bLei\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(?:\d{1,2}[ºo]?\s+de\s+\w+\s+de\s+)?(\d{4})/gi, (_, n, a) => `Lei ${n.replace(/\./g, '')}/${a}`);
}
/** Requerimento de URGÊNCIA → a proposição urgenciada, lida da ementa (leitor único: comissoes-portal). */
function alvoDaUrgencia(sigla, ementa) {
  if (sigla !== 'REQ' || !/urg[êe]ncia/i.test(ementa || '')) return null;
  return PORTAL.proposicaoCitada(ementa);
}
const ref = (sigla, numero, ano) => `${sigla} ${numero}/${ano}`;
const chaveDe = r => `${r.sigla}-${r.numero}-${r.ano}`;

/** Itens da página da sessão (parseEventoPortal) → [{ sigla, numero, ano, ementa, alvo }]. */
function itensDoPortal(ev) {
  return (ev.itens || []).filter(i => i.sigla && i.numero && i.ano).map(i => ({
    sigla: i.sigla, numero: i.numero, ano: i.ano, ementa: i.ementa || '', alvo: alvoDaUrgencia(i.sigla, i.ementa),
    ...(i.relator ? { relator: i.relator, relPartido: i.relPartido || '' } : {}),
  }));
}
/** Itens de /eventos/{id}/pauta → mesmo formato. O título traz a matéria; a ementa vem da proposição que bate com ele. */
function itensDaApi(dados) {
  const out = [], vistos = new Set();
  for (const d of (dados || []).slice().sort((a, b) => (a.ordem || 0) - (b.ordem || 0))) {
    const t = /^([A-Z]+)\s+([\d.]+)\/(\d{4})/.exec(String(d.titulo || '').trim());
    const p0 = d.proposicao_ || {};
    const it = t ? { sigla: t[1], numero: t[2].replace(/\./g, ''), ano: t[3] }
      : { sigla: String(p0.siglaTipo || '').toUpperCase(), numero: String(p0.numero || ''), ano: String(p0.ano || '') };
    if (!it.sigla || !it.numero || !it.ano || it.ano === '0') continue;
    const k = chaveDe(it);
    if (vistos.has(k)) continue;
    vistos.add(k);
    const bate = p => p && p.siglaTipo === it.sigla && String(p.numero) === it.numero && String(p.ano) === it.ano;
    const p = [d.proposicao_, d.proposicaoRelacionada_].find(bate);
    it.ementa = p?.ementa || '';
    it.alvo = alvoDaUrgencia(it.sigla, it.ementa);
    const rel = d.proposicaoRelacionada_;
    // Requerimento sem a proposição na ementa: a urgenciada é a relacionada (como em odd.js).
    if (!it.alvo && it.sigla === 'REQ' && rel && rel.siglaTipo && /urg[êe]ncia|^$/i.test(it.ementa))
      it.alvo = { sigla: String(rel.siglaTipo).toUpperCase(), numero: String(rel.numero), ano: String(rel.ano), ementa: '' };
    if (it.alvo && rel && rel.siglaTipo === it.alvo.sigla && String(rel.numero) === it.alvo.numero && String(rel.ano) === it.alvo.ano) it.alvo.ementa = rel.ementa || '';
    if (d.relator && d.relator.nome) { it.relator = d.relator.nome; it.relatorId = d.relator.id || ''; }
    out.push(it);
  }
  return out;
}

/** "O que será votado (apelido)" — o mesmo título do índice da extensão. */
function linhaItem(it, apelido, n) {
  // it.retorno: "Emenda do Senado Federal" quando o projeto voltou do Senado (retorno-senado.js, 15/12/2026)
  const oQue = it.alvo ? `Urgência ao ${ref(it.alvo.sigla, it.alvo.numero, it.alvo.ano)}`
    : `${it.retorno ? `${it.retorno} ${it.sigla === 'MPV' ? 'à' : 'ao'} ` : ''}${ref(it.sigla, it.numero, it.ano)}`;
  // it.condicao: ", DE AUTORIA DO DEP. X" / ", RELATADO PELO DEP. Y" (autoria-podemos.js, 14/12/2026)
  return `${n}. ${oQue}${it.condicao || ''}${apelido ? ` (${apelido})` : ''}`;
}

// Apelido de reserva (sem IA): primeira oração da ementa, encurtada — o da extensão.
function apelidoFallback(ementa) {
  const e = normalizarReferencias(String(ementa || '').replace(/\s+/g, ' ').trim());
  if (!e) return '';
  const corte = (e.split(/[.;]/)[0] || e).trim();
  const max = 60;
  if (corte.length <= max) return corte.replace(/[\s,;.:-]+$/, '');
  const c = corte.slice(0, max), sp = c.lastIndexOf(' ');
  return (sp > max * 0.6 ? c.slice(0, sp) : c).replace(/[\s,;.:-]+$/, '') + '…';
}
// ---- Prompt do apelido: o MESMO em analise.js, ccjc.js e bot/src/convocacao.js (testes/apelido-fontes.test.js
// compara as três cópias). Até 11/11/2026 a IA recebia só a ementa oficial, e a ementa que só cita o dispositivo
// ("Acrescenta inciso V ao art. 141 do Decreto-Lei nº 2.848, de 1940" — PL 215/2015) a obrigava a adivinhar:
// saiu "Aumento de pena para crimes contra idosos" para um projeto sobre crimes contra a honra nas redes sociais.
// Agora vão também a ementa detalhada e a indexação da Câmara e, quando houver, o resumo da nota técnica; e a IA
// pode responder SEM_INFORMACAO em vez de inventar (quem chama cai no apelido de reserva).
function textoPromptApelido(rotulo, f) {
  const lim = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const fontes = [
    ['Ementa oficial', lim(f.ementa, 500)],
    ['Ementa detalhada (Câmara)', lim(f.ementaDetalhada, 500)],
    ['Indexação (Câmara)', lim(f.indexacao, 300)],
    ['Resumo da matéria (nota técnica)', lim(f.resumo, 900)],
  ].filter(([, v]) => v);
  return `Escreva um "apelido" curto (no máximo 8 palavras), em Português do Brasil, que capture o OBJETO/efeito principal da proposição ${rotulo}, para uso entre parênteses num índice de pauta. Descreva em linguagem direta o que a matéria faz ou cria (ex.: "Institui a política Mulheres em Movimento", "Cota de aprendizes para pessoas com deficiência", "Regime disciplinar para presos de alta periculosidade"). NÃO cite números de lei nem de proposição (não escreva "Lei 7405/1985" nem "PL 3801/2024") — foque no conteúdo, não na norma alterada. Não use aspas nem ponto final.\n\n`
    + 'Use SOMENTE as informações abaixo. A ementa oficial muitas vezes só cita o dispositivo alterado (ex.: "Acrescenta inciso V ao art. 141 do Decreto-Lei nº 2.848, de 1940") e não diz o que muda: NÃO deduza o conteúdo pelo número do artigo nem pelo que você sabe da lei alterada. Se as informações abaixo não disserem o que a matéria faz, responda exatamente SEM_INFORMACAO.\n\n'
    + 'Responda APENAS com o apelido (ou SEM_INFORMACAO).\n\n'
    + fontes.map(([k, v]) => `${k}: "${v}"`).join('\n');
}
const APELIDO_SEM_INFORMACAO = /\bSEM[_\s-]?INFORMA[ÇC][ÃA]O\b/i;

function promptApelido(r) {
  return textoPromptApelido(`${r.sigla} ${r.numero}/${r.ano}`, r);
}

// ---------- Rede ----------

async function getJson(url, ms = 15000) {
  const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Sessões do Plenário de hoje a +DIAS_A_FRENTE: [{ id, data, hora, nome, tipo, situacao }]. Portal primeiro; API se ele falhar. */
async function sessoesProximas(hoje) {
  const fim = somaDias(hoje, DIAS_A_FRENTE);
  try {
    // agenda paginada, pela fila do portal (ritmo e nova tentativa em 429)
    return (await PORTAL.agendaPortal({ de: hoje, ate: fim, categoria: 'Plenário' }, { fresco: true })).filter(e => /plen[áa]rio/i.test(e.orgao))
      .map(e => ({ id: e.id, data: e.data, hora: e.hora, nome: e.tema, tipo: e.tipo, situacao: e.situacao }));
  } catch (ePortal) {
    const j = await getJson(`${API}/eventos?idOrgao=180&dataInicio=${hoje}&dataFim=${fim}&itens=100`)
      .catch(eApi => { throw new Error(`agenda do portal (${ePortal.message}) e API (${eApi.message}) indisponíveis`); });
    return (j.dados || []).map(e => ({ id: e.id, data: String(e.dataHoraInicio || '').slice(0, 10), hora: String(e.dataHoraInicio || '').slice(11, 16),
      nome: String(e.descricao || e.descricaoTipo || '').split(/\r?\n/)[0], tipo: e.descricaoTipo || '', situacao: e.situacao || '' }));
  }
}

/**
 * Itens da pauta da sessão (vazio = não publicada) e a fonte deles. Página da sessão; sem itens nela, a API. Com
 * `apiPrimeiro`, a ordem se inverte: para conferir republicação, a ORDEM importa, e só a API a segue fielmente — em
 * 10/12/2026 a página da sessão listava a PEC 287/2016 em último lugar quando o PDF e a API já a punham em 7º.
 */
async function pautaDaSessaoComFonte(id, { apiPrimeiro = false } = {}) {
  const fontes = [
    ['portal', async () => itensDoPortal(await PORTAL.pautaEventoPortal(id, { fresco: true }))],
    ['api', async () => itensDaApi((await getJson(`${API}/eventos/${id}/pauta`)).dados)],
  ];
  if (apiPrimeiro) fontes.reverse();
  for (const [fonte, ler] of fontes) {
    try { const itens = await ler(); if (itens.length) return { itens, fonte }; } catch (_) {}
  }
  return { itens: [], fonte: '' };
}
async function pautaDaSessao(id) { return (await pautaDaSessaoComFonte(id)).itens; }

/**
 * Ficha de uma proposição para o apelido: { ementa, ementaDetalhada, indexacao }. API (lista + detalhe: só o
 * detalhe traz a ementa detalhada e a indexação); se fora, só a ementa, pela busca do portal. REQ com homônimos
 * (o mesmo número em vários órgãos) não escolhe: a ementa de um requerimento qualquer daria o apelido errado.
 */
async function fichaDe(r, { semPortal = false } = {}) {
  try {
    const j = await getJson(`${API}/proposicoes?siglaTipo=${r.sigla}&numero=${r.numero}&ano=${r.ano}&itens=100`, 10000);
    const lista = j.dados || [];
    const hit = r.sigla === 'REQ' && lista.length > 1 ? null : lista[0];
    if (hit) {
      const out = { ementa: hit.ementa || '', ementaDetalhada: '', indexacao: '' };
      try {
        const d = (await getJson(`${API}/proposicoes/${hit.id}`, 10000)).dados || {};
        out.ementaDetalhada = d.ementaDetalhada || ''; out.indexacao = d.keywords || '';
      } catch (_) {}
      return out;
    }
    if (lista.length) return {};
  } catch (_) {}
  return semPortal ? {} : { ementa: await ementaDoPortal(r) };
}

/** Ementa pela busca do portal (a API fora). */
async function ementaDoPortal(r) {
  try {
    const resp = await fetch('https://www.camara.leg.br/busca-api/api/v1/busca/proposicoes/_search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ order: 'relevancia', pagina: 1, q: `siglaProposicao:${r.sigla} AND numero:${parseInt(r.numero, 10)} AND ano:${r.ano}` }) });
    const h = (((await resp.json()).hits || {}).hits || []).map(x => x._source || {}).find(x => Number(x.numero) === Number(r.numero) && Number(x.ano) === Number(r.ano));
    return h?.ementa || '';
  } catch (_) { return ''; }
}

/** Apelido salvo no SisPode (nota técnica mais recente ou item da pauta importada). */
async function apelidoSalvo(chave, pautaImportada) {
  try { const a = await carregarAnaliseMaisRecente(chave); if (a?.apelido) return String(a.apelido).trim(); } catch (_) {}
  const it = (pautaImportada?.itens || []).find(x => (x.chave || `${x.sigla}-${x.numero}-${x.ano}`) === chave);
  return String(it?.apelido || it?.analise?.apelido || '').trim();
}

async function apelidoDoItem(it, { perfil, pautaImportada }) {
  const sujeito = it.alvo || it;
  let ap = await apelidoSalvo(chaveDe(it), pautaImportada);
  if (!ap && it.alvo) ap = await apelidoSalvo(chaveDe(it.alvo), pautaImportada);
  if (ap) return ap.replace(/^urg[êe]ncia:\s*/i, '');
  // a ementa da pauta muitas vezes só cita o dispositivo alterado: a ementa detalhada e a indexação dizem o conteúdo
  if (sujeito.ementaDetalhada === undefined) {
    const f = await fichaDe(sujeito, { semPortal: !!sujeito.ementa });   // com a ementa em mãos, o portal não acrescenta nada
    if (!sujeito.ementa && f.ementa) sujeito.ementa = f.ementa;
    sujeito.ementaDetalhada = f.ementaDetalhada || ''; sujeito.indexacao = f.indexacao || '';
  }
  if (perfil?.apiKey && (sujeito.ementa || sujeito.ementaDetalhada)) {
    try {
      const t = await chamarIAtexto({ provedor: perfil.provedor, apiKey: perfil.apiKey, modelo: perfil.modelo, prompt: promptApelido(sujeito), maxTokens: 200 });
      const limpo = normalizarReferencias(String(t || '').split('\n')[0].replace(/^["'\s*]+|["'\s.*]+$/g, '').trim());
      // SEM_INFORMACAO: as fontes não dizem o conteúdo — fica o de reserva, sem inventar
      if (limpo && !APELIDO_SEM_INFORMACAO.test(limpo)) return limpo;
    } catch (e) { console.warn(`[convocacao] apelido por IA de ${chaveDe(sujeito)} falhou: ${e.message}`); }
  }
  return apelidoFallback(sujeito.ementaDetalhada || sujeito.ementa || it.ementa);
}

async function linhasDaPauta(itens, opts) {
  const [aps] = await Promise.all([
    Promise.all(itens.map(it => apelidoDoItem(it, opts))),
    Promise.all(itens.map(async it => { if (it.condicao === undefined) it.condicao = await (opts && opts.condicao || AUTORIA.condicaoDoItem)(it).catch(() => ''); })),
    Promise.all(itens.map(async it => { if (it.retorno === undefined) it.retorno = await (opts && opts.retorno || RETORNO.especieDoItem)(it).catch(() => ''); })),
  ]);
  return itens.map((it, i) => linhaItem(it, aps[i], i + 1));
}

// ---------- Vigia ----------

let _cfg = null, _timer = null, _rodando = false;
// Mudança vista uma vez e ainda não anunciada: id → assinatura. Só vira aviso se o ciclo seguinte vir a mesma.
const _candidatas = new Map();
/** O que se guarda da pauta anunciada: chave e "o que será votado (apelido)" de cada item, na ordem. */
const registroItens = (itens, linhas) => itens.map((it, i) => ({ c: chaveDe(it), r: String((linhas && linhas[i]) || linhaItem(it, '', 0)).replace(/^\d+\.\s*/, '') }));

/**
 * Sessão já anunciada com pauta: a pauta (ou o horário) mudou? Devolve o texto enviado, ou null. Registro sem a
 * lista de itens (anúncio de antes desta versão) só ganha a lista, sem aviso — não há com o que comparar.
 */
async function vigiarAtualizacao(ev, ja, cfg, destino, gravar) {
  const id = String(ev.id);
  const { itens, fonte } = await pautaDaSessaoComFonte(ev.id, { apiPrimeiro: true });
  if (!itens.length) return null;   // fonte fora do ar ou página sem itens: nunca "saíram todos"
  const novas = itens.map(chaveDe);
  if (!Array.isArray(ja.itens)) {
    const base = { itens: registroItens(itens), hora: ev.hora || '', data: ev.data || '', fonte };
    _anunciadas.set(id, { ...ja, ...base });
    await gravar(`/bot/convocacoes/${ev.id}`, base).catch(e => console.warn(`[convocacao] base da pauta da sessão ${ev.id} não foi salva: ${e.message}`));
    return null;
  }
  const antes = ja.itens.map(x => x && x.c);
  const dif = diferencaPauta(antes, novas);
  // Lista lida de outra fonte que a do registro: a ordem das duas não é comparável (a página da sessão não segue a
  // ordem do PDF). Vale só o que entrou e o que saiu; sem isso, a lista registrada passa a ser a desta fonte, calada.
  const mesmaFonte = !ja.fonte || ja.fonte === fonte;
  if (!mesmaFonte) dif.moveu = [];
  const mudouItens = !!(dif.entrou.length || dif.saiu.length || dif.moveu.length);
  const mudouHora = !!(ja.hora && ev.hora && ja.hora !== ev.hora) || !!(ja.data && ev.data && ja.data !== ev.data);
  if (!mudouItens && !mudouHora) {
    _candidatas.delete(id);
    if (!mesmaFonte || !ja.fonte) {
      const base = { itens: registroItens(itens).map(x => ({ ...x, r: (ja.itens.find(y => y && y.c === x.c) || x).r })), fonte };
      _anunciadas.set(id, { ...ja, ...base });
      await gravar(`/bot/convocacoes/${ev.id}`, base).catch(() => {});
    }
    return null;
  }
  const assinatura = JSON.stringify([novas, ev.hora || '', ev.data || '', fonte]);
  if (_candidatas.get(id) !== assinatura) { _candidatas.set(id, assinatura); return null; }   // confirma no próximo ciclo
  _candidatas.delete(id);

  let linhas = [];
  if (mudouItens) {
    let pautaImportada = null;
    try { pautaImportada = await pautaAtualImportada(); } catch (_) {}
    linhas = await linhasDaPauta(itens, { perfil: cfg.perfilIA ? cfg.perfilIA() : null, pautaImportada });
  }
  const novo = registroItens(itens, linhas.length ? linhas : null);
  const rotulos = Object.fromEntries([...ja.itens.filter(x => x && x.c).map(x => [x.c, x.r]), ...(linhas.length ? novo.map(x => [x.c, x.r]) : [])]);
  const texto = montarAtualizada(ev, dif, { rotulos, antes: { hora: ja.hora, data: ja.data }, linhas });
  await cfg.api.sendMessage(destino, texto);
  const reg = { itens: linhas.length ? novo : ja.itens, hora: ev.hora || '', data: ev.data || '', fonte: linhas.length ? fonte : (ja.fonte || fonte), atualizadaEm: new Date().toISOString(), atualizacoes: (ja.atualizacoes || 0) + 1 };
  _anunciadas.set(id, { ...ja, ...reg });
  await gravar(`/bot/convocacoes/${ev.id}`, reg).catch(e => console.warn(`[convocacao] registro da atualização da sessão ${ev.id} não foi salvo: ${e.message}`));
  // Entrou ou saiu matéria: o modo automático atualiza a pauta no SisPode e prepara as novas. Só a ordem ou o
  // horário mudou: nada a refazer.
  if ((dif.entrou.length || dif.saiu.length) && cfg.aoAtualizarPauta) {
    Promise.resolve().then(() => cfg.aoAtualizarPauta(ev, dif)).catch(e => console.warn(`[convocacao] atualização da pauta da sessão ${ev.id} falhou: ${e.message}`));
  }
  console.log(`[convocacao] sessão ${ev.id}: pauta atualizada (entrou ${dif.entrou.length}, saiu ${dif.saiu.length}, mudou de posição ${dif.moveu.length}${mudouHora ? ', horário' : ''}).`);
  return texto;
}
// O que ESTE processo já anunciou: id → { comPauta }. O registro no Firebase cobre os
// reinícios; este cobre a gravação que falha — sem ele, mensagem enviada + gravação
// recusada = a mesma convocação de novo a cada 5 min (revisão de 11/11/2026).
const _anunciadas = new Map();

/**
 * Um ciclo: lê as sessões convocadas, envia o que falta. Devolve as mensagens
 * enviadas (para o teste e o log). cfg: { api, destino(), perfilIA(), agora?, fbGet?, fbPatch? }.
 */
async function tickConvocacoes(cfg = _cfg) {
  const destino = cfg.destino();
  if (!destino) return [];
  const agora = (cfg.agora || agoraSP)();
  const ler = cfg.fbGet || fbGet, gravar = cfg.fbPatch || fbPatch;
  const deliberativas = (await sessoesProximas(agora.slice(0, 10))).filter(ehSessaoDeliberativa);
  const porComecar = deliberativas.filter(e => ehConvocada(e, agora));
  const emCurso = deliberativas.filter(e => !ehConvocada(e, agora) && ehEmCurso(e, agora));
  if (!porComecar.length && !emCurso.length) return [];
  const reg = (await ler('/bot/convocacoes')) || {};   // falha aqui = nada enviado neste tick
  const enviadas = [];
  for (const ev of [...porComecar, ...emCurso]) {
    const andando = emCurso.includes(ev);
    const ja = reg[ev.id] || _anunciadas.get(String(ev.id));
    // anunciada com pauta: segue vigiada, para o caso de a Câmara republicar a pauta (o que este processo enviou por
    // último vale mais que o registro: a gravação dele pode ter falhado)
    if (ja && ja.comPauta) {
      try { const t = await vigiarAtualizacao(ev, { ...ja, ...(_anunciadas.get(String(ev.id)) || {}) }, cfg, destino, gravar); if (t) enviadas.push(t); }
      catch (e) { console.warn(`[convocacao] conferência da pauta da sessão ${ev.id} falhou: ${e.message}`); }
      continue;
    }
    if (andando && !ja) continue;   // sessão em andamento que o bot nunca anunciou: sem aviso retroativo
    const { itens, fonte } = await pautaDaSessaoComFonte(ev.id);
    if (ja && !itens.length) continue;   // já avisada sem pauta; a pauta ainda não saiu
    let pautaImportada = null;
    if (itens.length) { try { pautaImportada = await pautaAtualImportada(); } catch (_) {} }
    const linhas = itens.length ? await linhasDaPauta(itens, { perfil: cfg.perfilIA ? cfg.perfilIA() : null, pautaImportada }) : [];
    const texto = andando ? montarPublicada(ev, linhas) : montarMensagem(ev, linhas);
    await cfg.api.sendMessage(destino, texto);
    const base = linhas.length ? { itens: registroItens(itens, linhas), hora: ev.hora || '', data: ev.data || '', fonte } : {};
    _anunciadas.set(String(ev.id), { comPauta: linhas.length > 0, ...base });
    if (!ja && ehSemipresencial(ev)) {
      await cfg.api.sendMessage(destino, AVISO_SEMIPRESENCIAL)
        .catch(e => console.warn(`[convocacao] aviso de semipresencial da sessão ${ev.id} falhou: ${e.message}`));
    }
    await gravar(`/bot/convocacoes/${ev.id}`, { data: ev.data, hora: ev.hora, comPauta: linhas.length > 0, enviadaEm: new Date().toISOString(), ...base, ...(andando ? { pautaComSessaoEmCurso: true } : {}) })
      .catch(e => console.warn(`[convocacao] registro da sessão ${ev.id} não foi salvo: ${e.message}`));
    enviadas.push(texto);
    // Convocação COM pauta: é o gatilho do modo automático (/auto), que roda por conta própria — leva minutos e
    // não pode segurar o anúncio das outras sessões nem derrubar o tick se falhar.
    if (linhas.length && cfg.aoAnunciarComPauta) {
      Promise.resolve().then(() => cfg.aoAnunciarComPauta(ev)).catch(e => console.warn(`[convocacao] rotina da sessão ${ev.id} falhou: ${e.message}`));
    }
    console.log(andando ? `[convocacao] sessão ${ev.id} (${ev.data} ${ev.hora}): a pauta saiu com a sessão em andamento — Ordem do Dia anunciada (${linhas.length} itens).`
      : `[convocacao] sessão ${ev.id} (${ev.data} ${ev.hora}) anunciada ${linhas.length ? `com a pauta (${linhas.length} itens)` : 'sem pauta'}.`);
  }
  return enviadas;
}

function iniciarConvocacoes(cfg) {
  _cfg = cfg;
  clearInterval(_timer);
  const tick = async () => {
    if (_rodando) return;
    _rodando = true;
    try { await tickConvocacoes(); }
    catch (e) { console.warn('[convocacao] tick falhou:', e.message); }
    finally { _rodando = false; }
  };
  _timer = setInterval(tick, POLL_MS);
  tick();
}

module.exports = {
  iniciarConvocacoes, tickConvocacoes, AVISO_SEMIPRESENCIAL, ehSemipresencial,
  ehSessaoDeliberativa, ehConvocada, ehEmCurso, tipoSessao, cabecalho, cabecalhoPublicada, montarMensagem, montarPublicada, itensDoPortal, itensDaApi, alvoDaUrgencia,
  diferencaPauta, montarAtualizada,
  _limparMemoria: () => { _anunciadas.clear(); _candidatas.clear(); },   // só para os testes (simula o bot reiniciado)
  linhaItem, apelidoFallback, promptApelido, textoPromptApelido, APELIDO_SEM_INFORMACAO, apelidoDoItem, fichaDe, normalizarReferencias, agoraSP,
};
