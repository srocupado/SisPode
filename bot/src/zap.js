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
// As REGRAS da mensagem (texto da fonte, prompt, formato, conferência dos números) ficam em ../../zap-comum.js,
// na raiz do repositório, porque a extensão usa as mesmas no botão "WhatsApp" do cartão da matéria (09/12/2026).
// Aqui fica o que é só do bot: qual PDF dispara, o pedido em texto livre, as chaves em rodízio e a busca da nota.

const { fbGet, fbQuery, fbPut } = require('./firebase');
const { chamarIAtexto } = require('./ia');
const { carregarAnaliseMaisRecente, extrairRefProposicao } = require('./perguntar');

// O arquivo da raiz chega pelo /update junto com a extensão. Se faltar (pasta da extensão em outro lugar, ou um
// /update que ainda não o trouxe), o bot NÃO pode cair por isso: sobe, e só o /zap responde que falta o arquivo.
let _comum = null, _erroComum = '';
try { _comum = require('../../zap-comum.js'); } catch (e) { _erroComum = e.message; console.warn('[zap] não carreguei ../../zap-comum.js —', e.message); }
function comum() {
  if (!_comum) throw new Error('falta o arquivo zap-comum.js ao lado da pasta do bot — rode /update de novo');
  return _comum;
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
      if (texto && texto.trim()) return { texto, dono: c.dono, modelo: c.modelo || '', tentativas: k + 1 };
      erros.push(`${c.dono}: resposta vazia`);
    } catch (e) { erros.push(`${c.dono}: ${e.message}`); }
  }
  throw new Error(`a IA não respondeu em nenhuma chave da roda (${erros.join('; ')})`);
}

// ---------- Fonte: a nota salva no SisPode ----------

const dataDe = p => Date.parse((p && ((p.meta && p.meta.em) || p.geradoEm)) || '') || 0;
const diaBR = ms => (ms ? new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '');

/**
 * A nota que serve de fonte: entre a NTA (/pareceres, a mais recente entre a da pauta e a individual) e a nota
 * técnica do item, vale a MAIS RECENTE — a mesma escolha do botão do painel (escolherFonte, em zap-comum.js).
 * → { texto, tipo, origem } ou null. dep: { fbGet, fbQuery, analise } (para o teste).
 */
async function fonteDaProposicao(chave, dep = {}) {
  const C = comum();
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
  const a = await analise(chave);
  const textoNta = C.textoDaNta(melhor), md = C.textoDaNotaTecnica(a);
  const qNta = C.quandoNta(melhor), qNota = C.quandoNota(a);
  const rotuloNta = melhor ? `NTA salva no SisPode (${melhor.manual || melhor.html ? 'elaborada pela equipe' : 'gerada na extensão'}${qNta ? `, ${diaBR(qNta)}` : ''})` : '';
  const qual = C.escolherFonte({ texto: textoNta, quando: qNta }, { texto: md, quando: qNota });
  if (qual === 'nta') return { texto: textoNta, tipo: 'nta', origem: rotuloNta };
  // as duas podem ser do mesmo dia: na comparação, a hora vai junto
  const hora = ms => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (qual === 'nota') return { texto: md, tipo: 'nota', origem: textoNta.length > 400 ? `nota técnica salva no SisPode (${hora(qNota)}), mais recente que a NTA (${hora(qNta)})` : `nota técnica salva no SisPode${qNota ? ` (${diaBR(qNota)})` : ''}` };
  return null;
}

// ---------- A mensagem ----------

/**
 * Da nota à mensagem. → { mensagem, partes, fora, dono, tentativas, cortada }.
 * cfg: { chaves: [...], chamar? }.
 */
async function mensagemDeMerito({ rotulo, texto }, cfg) {
  const fonte = String(texto || '');
  const C = comum();
  const r = await gerarComRoda(C.montarPrompt({ rotulo, texto: fonte }), cfg.chaves, cfg.chamar);
  const mensagem = C.limparMensagem(r.texto);
  // o número da própria matéria vem do rótulo (a nota técnica do item nem sempre o repete no texto)
  return { mensagem, partes: C.fatiarPorBlocos(mensagem), fora: C.numerosFora(mensagem, `${rotulo || ''}\n${fonte}`), dono: r.dono, modelo: r.modelo || '', tentativas: r.tentativas, cortada: fonte.length > C.MAX_FONTE };
}

// ---------- A mensagem guardada (/mensagens_zap) ----------
// O botão "WhatsApp" do cartão, na extensão, guarda a mensagem que gerou em /mensagens_zap/{chave}, com o carimbo
// da nota de que saiu. O /zap aproveita (09/12/2026): se há mensagem guardada da MESMA nota, manda essa — sem
// chamar a IA, e o grupo recebe o mesmo texto que o analista copiou no painel. Carimbo diferente = a nota mudou
// depois: gera de novo e guarda a nova no lugar. Quando é o bot que gera, ele também guarda, e o botão do painel
// passa a copiar essa. Só para proposição; mensagem tirada de PDF não é guardada (não há chave de proposição).
const CAMINHO_MSG = chave => `/mensagens_zap/${encodeURIComponent(chave)}`;

/**
 * A mensagem de uma proposição: a guardada, se é da nota atual; senão gera (e guarda).
 * fonte: { texto, tipo, origem } (fonteDaProposicao). → o mesmo que mensagemDeMerito, mais
 * `guardada` ({ em, por } quando veio do banco; null quando foi gerada agora) e `naoGuardou` (motivo, se a gravação falhou).
 * cfg: { chaves, chamar?, fbGet?, fbPut? }. `regerar`: ignora a guardada.
 */
async function mensagemDaProposicao({ chave, rotulo, fonte, regerar = false, por = '' }, cfg = {}) {
  const C = comum();
  const ler = cfg.fbGet || fbGet, gravar = cfg.fbPut || fbPut;
  const carimbo = C.carimboDaFonte(fonte.texto);
  if (!regerar) {
    let salva = null;
    try { salva = await ler(CAMINHO_MSG(chave)); } catch (_) {}   // sem ler o banco, gera: melhor que não responder
    if (salva && salva.texto && salva.carimbo === carimbo) {
      return { mensagem: salva.texto, partes: C.fatiarPorBlocos(salva.texto), fora: salva.fora || [], cortada: !!salva.cortada,
        guardada: { em: salva.geradoEm || '', por: salva.geradoPor || '' }, naoGuardou: '' };
    }
  }
  const r = await mensagemDeMerito({ rotulo, texto: fonte.texto }, cfg);
  const registro = { texto: r.mensagem, carimbo, fonte: fonte.tipo || 'nota', origem: fonte.origem || '', geradoEm: new Date().toISOString(),
    geradoPor: por ? `${por} (bot)` : 'bot', modelo: r.modelo || '', ...(r.fora.length ? { fora: r.fora } : {}), ...(r.cortada ? { cortada: true } : {}) };
  let naoGuardou = '';
  try { await gravar(CAMINHO_MSG(chave), registro); } catch (e) { naoGuardou = e.message || 'falha na gravação'; }
  return { ...r, guardada: null, naoGuardou };
}

module.exports = {
  ...(_comum || {}),
  ehNotaDaCasa, textoLegivel, gerarComRoda, reiniciarRoda, fonteDaProposicao, pedidoDeZap, mensagemDeMerito, mensagemDaProposicao,
};
