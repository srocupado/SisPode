// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// Redação da Nota Técnica de Medida Provisória pela IA, na chave de quem pede.
// Portado do bot Concierge (dou_monitor.py), com o MESMO prompt (mp-prompt.js).
//
// Duas fases: (1) pesquisa de contexto na web — curta, "melhor esforço": se
// falhar, a nota sai só com o texto da MP; (2) redação ESTRUTURADA, em JSON
// validado pelo provedor (as partes da nota, que mp-docx.js monta em Word).
//
// REDE: se a nota estruturada não sai (erro, resposta vazia, cortada ou fora do
// esquema), a redação é refeita no formato CLÁSSICO de cinco parágrafos, com a
// mesma pesquisa. A MP não fica sem análise por causa do formato — e quem
// chama fica sabendo qual formato saiu (`formato`), para avisar o leitor.

const { SISTEMA, SISTEMA_CLASSICO, ESQUEMA, ESQUEMA_CLASSICO, META_PROCESSO } = require('./mp-prompt');
const { estruturada } = require('./mp-docx');
const { PROVEDORES, extrairJson } = require('./ia');

const BASES = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
};
const ANTHROPIC_VER = '2023-06-01';
// A nota estruturada é longa (de 4 a 8 mil tokens) e modelo com raciocínio
// leva minutos. Abaixo do teto de 300 s do fetch do Node.
const TIMEOUT_REDACAO_MS = 280000;
const TIMEOUT_CLASSICA_MS = 180000;
const TIMEOUT_PESQUISA_MS = 90000;
const MAX_SAIDA = 16384;
// Texto da MP mandado à IA (≈ 30 mil tokens). MP comum tem de 5 a 60 mil caracteres.
const MAX_TEXTO_PROMPT = 120000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- esquemas ----------

/** Saída estruturada estrita (Anthropic, OpenAI): todo objeto com
 *  additionalProperties=false e TODOS os campos obrigatórios — os opcionais
 *  voltam vazios. */
function esquemaEstrito(s) {
  if (s.type === 'object') {
    return { ...s,
      properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, esquemaEstrito(v)])),
      required: Object.keys(s.properties), additionalProperties: false };
  }
  if (s.type === 'array') return { ...s, items: esquemaEstrito(s.items) };
  return s;
}

/** O esquema no formato do Gemini. `propertyOrdering`: sem ele a API devolve
 *  os campos em ordem alfabética. */
function esquemaGemini(s) {
  const desc = s.description ? { description: s.description } : {};
  if (s.type === 'object') {
    return { type: 'OBJECT', ...desc,
      properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, esquemaGemini(v)])),
      required: [...(s.required || [])], propertyOrdering: Object.keys(s.properties) };
  }
  if (s.type === 'array') return { type: 'ARRAY', ...desc, items: esquemaGemini(s.items) };
  return { type: 'STRING', ...desc };
}

// ---------- prompt do usuário ----------

function mensagemDoUsuario(mp, dossie, classico) {
  const texto = String(mp.texto || '');
  const cortado = texto.length > MAX_TEXTO_PROMPT || mp.textoCortado;
  return `MP nº ${mp.numero}/${mp.ano} — Edição ${mp.edicao || 'não identificada'} do DOU de ${mp.dataPublicacao}\n` +
    `Ementa: ${mp.ementa}\n` +
    `URL: ${mp.url || 'N/A'}\n\n` +
    '=== DOSSIÊ DE PESQUISA (contexto; use só o que tiver fonte) ===\n' +
    `${dossie || '(pesquisa web indisponível — baseie-se apenas no texto da MP e NÃO mencione essa ausência na nota)'}\n\n` +
    '=== TEXTO INTEGRAL DA MP ===\n' +
    `${texto.slice(0, MAX_TEXTO_PROMPT) || 'Não disponível'}\n` +
    (cortado ? '(texto cortado por tamanho: analise o que está acima, sem mencionar o corte na nota)\n' : '') + '\n' +
    (classico ? 'Emita a nota técnica seguindo a estrutura de 5 parágrafos.'
      : 'Emita a nota técnica preenchendo cada parte da estrutura da nota.');
}

const promptPesquisa = mp =>
  `Em no máximo 2 buscas rápidas, traga o contexto essencial da Medida Provisória nº ${mp.numero}/${mp.ano} ` +
  `(DOU ${mp.dataPublicacao}). Ementa: ${mp.ementa}\n` +
  'Foco: por que foi editada e valores/impacto, se houver cobertura. Responda em 3-6 tópicos curtos com fonte. ' +
  "Se não achar nada relevante (MP nova costuma não ter), responda só 'sem cobertura web ainda'.";

// ---------- filtro de meta-processo ----------
// A regra de prompt proíbe a nota de falar do dossiê/da pesquisa; este filtro
// é a rede para quando o modelo desobedece: frase que menciona o aparato é
// aparada — primeiro tentando cortar só a oração final que traz o marcador,
// senão a frase inteira.

// Fim de frase: pontuação, espaço e maiúscula. "art. 5º", "Lei nº 11.977" e
// "R$ 1.305.000.000,00" não casam (depois do ponto vem dígito/minúscula).
const FIM_DE_FRASE = /(?<=[.!?])\s+(?=[A-ZÀ-Ü])/;
const FRONTEIRAS_DE_ORACAO = [', ', '; ', ' — ', ' – '];
// NFD (não NFKD): cada letra acentuada vira UMA letra — as posições no texto
// normalizado são as mesmas do original.
const semAcento = s => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC').toLowerCase();

function apararFraseMeta(frase) {
  const norm = semAcento(frase);
  const achados = META_PROCESSO.map(m => norm.indexOf(m)).filter(p => p >= 0);
  if (!achados.length) return frase;
  const pos = Math.min(...achados);
  const corte = Math.max(...FRONTEIRAS_DE_ORACAO.map(sep => norm.lastIndexOf(sep, pos - 1)));
  if (corte >= 30) {
    const cabeca = frase.slice(0, corte).replace(/[\s,;—–]+$/, '');
    if (!META_PROCESSO.some(m => semAcento(cabeca).includes(m))) return cabeca + '.';
  }
  return null;
}

function filtrarTexto(texto) {
  return texto.split('\n').map(linha => {
    let mexeu = false;
    const frases = [];
    for (const frase of linha.split(FIM_DE_FRASE)) {
      const aparada = apararFraseMeta(frase);
      if (aparada !== frase) mexeu = true;
      if (aparada !== null) frases.push(aparada);
    }
    return mexeu ? frases.join(' ').trim() : linha;
  }).join('\n');
}

function filtrarNo(no, onde, avisos) {
  if (typeof no === 'string') {
    const novo = no ? filtrarTexto(no) : no;
    if (novo !== no) avisos.push(onde);
    return novo;
  }
  if (Array.isArray(no)) return no.map(x => filtrarNo(x, onde, avisos));
  if (no && typeof no === 'object') {
    return Object.fromEntries(Object.entries(no).map(([k, v]) => [k, filtrarNo(v, `${onde}.${k}`, avisos)]));
  }
  return no;
}

/** Apara, em todos os textos da nota (inclusive linhas de quadro), o que fala
 *  do processo de pesquisa. A ementa é texto oficial e não passa pelo filtro. */
function filtrarMetaProcesso(nota, log = console.warn) {
  const avisos = [];
  const out = {};
  for (const [campo, valor] of Object.entries(nota)) {
    out[campo] = campo === 'ementa' ? valor : filtrarNo(valor, campo, avisos);
  }
  if (avisos.length) log(`mp: a nota mencionava o processo de pesquisa em ${[...new Set(avisos)].join(', ')}; trecho aparado`);
  return out;
}

/** A resposta do modelo dá uma nota? Estruturada: tem ao menos um dos blocos
 *  do formato novo. Clássica: tem os dois primeiros parágrafos. */
function notaServe(nota, { classico = false } = {}) {
  if (!nota || typeof nota !== 'object' || Array.isArray(nota)) return false;
  const txt = c => typeof nota[c] === 'string' && nota[c].trim();
  if (txt('p1_contexto') && txt('p2_dispositivos')) return true;
  return !classico && estruturada(nota);
}

// ---------- HTTP ----------

class ErroIA extends Error {
  constructor(msg, { status = 0, passageiro = false } = {}) { super(msg); this.status = status; this.passageiro = passageiro; }
}

/** POST com teto de tempo. Levanta ErroIA; `passageiro` = vale repetir (rede,
 *  429, 5xx). Tempo esgotado NÃO é passageiro aqui: repetir uma redação de
 *  minutos dobraria a espera — quem chama cai na rede (formato clássico). */
async function postJson(url, { headers, body, timeoutMs, fetchImpl = fetch }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    } catch (e) {
      if (e.name === 'AbortError') throw new ErroIA(`o provedor não respondeu em ${Math.round(timeoutMs / 1000)}s`);
      throw new ErroIA(`falha de rede (${e.message})`, { passageiro: true });
    }
    let json = null;
    try { json = await res.json(); } catch (e) {
      if (e.name === 'AbortError') throw new ErroIA(`o provedor não respondeu em ${Math.round(timeoutMs / 1000)}s`);
    }
    if (res.ok && json) return json;
    const det = json?.error?.message || json?.error?.type || (typeof json?.error === 'string' ? json.error : '') || `HTTP ${res.status}`;
    throw new ErroIA(det, { status: res.status, passageiro: res.status === 429 || res.status >= 500 });
  } finally { clearTimeout(timer); }
}

/** Repete uma vez o que é passageiro (rede, 429, 5xx). */
async function comRepeticao(fn, ctx) {
  try { return await fn(); }
  catch (e) {
    if (!e.passageiro) throw e;
    await ctx.esperar(ctx.pausaMs);
    return fn();
  }
}

// Claude com raciocínio adaptativo (4.6 em diante, Fable, Mythos): usa a versão
// nova da ferramenta de busca — mesma regra da extensão (ia-comum.js).
function claudeAdaptativo(modelo) {
  const m = String(modelo || '');
  if (/claude-(fable|mythos)/.test(m)) return true;
  let r = m.match(/claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d+))?/);
  if (!r) { r = m.match(/claude-(\d+)-(\d+)-/); if (!r) return false; }
  return +r[1] >= 5 || (+r[1] === 4 && +(r[2] || 0) >= 6);
}

// ---------- os três provedores ----------

const textoGemini = j => (j.candidates?.[0]?.content?.parts || [])
  .filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('').trim();

async function chamarGemini(perfil, ctx, montarCorpo, timeoutMs) {
  const padrao = PROVEDORES.gemini.modeloPadrao;
  const chamar = (modelo, corpo) => comRepeticao(() => postJson(
    `${ctx.bases.gemini}/v1beta/models/${modelo}:generateContent`,
    { headers: { 'x-goog-api-key': perfil.apiKey }, body: corpo, timeoutMs, fetchImpl: ctx.fetchImpl }), ctx);
  const comModelo = async modelo => {
    // "minimal" primeiro: em JSON estruturado o raciocínio automático consome
    // o teto de saída e a resposta vem cortada. Nem todo modelo aceita o
    // nível: no 400, desce para "low" e depois para o padrão do modelo.
    const niveis = ['minimal', 'low', null];
    for (let k = 0; k < niveis.length; k++) {
      try { return await chamar(modelo, montarCorpo(niveis[k])); }
      catch (e) { if (e.status !== 400 || k === niveis.length - 1 || /no longer available/i.test(e.message)) throw e; }
    }
  };
  const modelo = perfil.modelo || padrao;
  try { return await comModelo(modelo); }
  catch (e) {
    // O Google aposenta modelos para chaves novas; perfil antigo guarda o modelo.
    if (modelo !== padrao && /no longer available/i.test(e.message || '')) return comModelo(padrao);
    throw e;
  }
}

const PROVEDOR = {
  gemini: {
    async pesquisar(mp, perfil, ctx) {
      const j = await chamarGemini(perfil, ctx, () => ({
        contents: [{ role: 'user', parts: [{ text: promptPesquisa(mp) }] }],
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 2000 },
      }), TIMEOUT_PESQUISA_MS);
      return textoGemini(j);
    },
    async redigir(mp, dossie, perfil, classico, ctx) {
      const j = await chamarGemini(perfil, ctx, nivel => ({
        systemInstruction: { parts: [{ text: classico ? SISTEMA_CLASSICO : SISTEMA }] },
        contents: [{ role: 'user', parts: [{ text: mensagemDoUsuario(mp, dossie, classico) }] }],
        generationConfig: {
          maxOutputTokens: MAX_SAIDA,
          responseMimeType: 'application/json',
          responseSchema: esquemaGemini(classico ? ESQUEMA_CLASSICO : ESQUEMA),
          ...(nivel ? { thinkingConfig: { thinkingLevel: nivel } } : {}),
        },
      }), classico ? TIMEOUT_CLASSICA_MS : TIMEOUT_REDACAO_MS);
      if (String(j.candidates?.[0]?.finishReason || '').toUpperCase() === 'MAX_TOKENS') ctx.log('mp: nota cortada pelo limite de saída (Gemini)');
      return extrairJson(textoGemini(j));
    },
  },

  anthropic: {
    cab: perfil => ({ 'x-api-key': perfil.apiKey, 'anthropic-version': ANTHROPIC_VER }),
    async pesquisar(mp, perfil, ctx) {
      const modelo = perfil.modelo || PROVEDORES.anthropic.modeloPadrao;
      const j = await comRepeticao(() => postJson(`${ctx.bases.anthropic}/v1/messages`, {
        headers: this.cab(perfil), timeoutMs: TIMEOUT_PESQUISA_MS, fetchImpl: ctx.fetchImpl,
        body: {
          model: modelo, max_tokens: 4096,
          // Teto BAIXO de buscas e sem leitura de páginas: MP recém-publicada
          // quase não tem cobertura, e busca sem teto estoura o tempo.
          tools: [{ type: claudeAdaptativo(modelo) ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: 2 }],
          messages: [{ role: 'user', content: promptPesquisa(mp) }],
        },
      }), ctx);
      if (j.stop_reason === 'max_tokens') ctx.log('mp: pesquisa web cortada no teto de saída (Claude)');
      return (j.content || []).filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n').trim();
    },
    async redigir(mp, dossie, perfil, classico, ctx) {
      const modelo = perfil.modelo || PROVEDORES.anthropic.modeloPadrao;
      const esquema = classico ? ESQUEMA_CLASSICO : ESQUEMA;
      const usuario = mensagemDoUsuario(mp, dossie, classico);
      const base = {
        model: modelo, max_tokens: MAX_SAIDA,
        system: [{ type: 'text', text: classico ? SISTEMA_CLASSICO : SISTEMA, cache_control: { type: 'ephemeral' } }],
      };
      const enviar = corpo => comRepeticao(() => postJson(`${ctx.bases.anthropic}/v1/messages`, {
        headers: this.cab(perfil), body: corpo, fetchImpl: ctx.fetchImpl,
        timeoutMs: classico ? TIMEOUT_CLASSICA_MS : TIMEOUT_REDACAO_MS }), ctx);
      let j;
      try {
        j = await enviar({ ...base,
          tools: [{ name: 'nota_tecnica', description: 'Emite o conteúdo estruturado da Nota Técnica da Medida Provisória.', input_schema: esquema }],
          tool_choice: { type: 'tool', name: 'nota_tecnica' },
          messages: [{ role: 'user', content: usuario + ' Chame a ferramenta nota_tecnica.' }] });
      } catch (e) {
        if (e.status !== 400 || !/tool_choice/.test(e.message)) throw e;
        // Opus 5.5 e Fable recusam ferramenta FORÇADA (400). A mesma nota sai
        // por saída estruturada, com o mesmo esquema.
        ctx.log(`mp: ${modelo} recusou a ferramenta forçada; nota por JSON estruturado`);
        j = await enviar({ ...base,
          output_config: { format: { type: 'json_schema', schema: esquemaEstrito(esquema) } },
          messages: [{ role: 'user', content: usuario }] });
        if (j.stop_reason !== 'end_turn') ctx.log(`mp: nota terminou com stop_reason=${j.stop_reason} (Claude)`);
        return extrairJson((j.content || []).filter(b => b.type === 'text').map(b => b.text).join(''));
      }
      if (j.stop_reason === 'max_tokens') ctx.log('mp: nota cortada pelo limite de saída (Claude)');
      const uso = (j.content || []).find(b => b.type === 'tool_use');
      return uso ? uso.input : null;
    },
  },

  openai: {
    cab: perfil => ({ Authorization: `Bearer ${perfil.apiKey}` }),
    saida(j) {
      if (typeof j.output_text === 'string' && j.output_text) return j.output_text.trim();
      const partes = [];
      for (const it of j.output || []) for (const c of it.content || []) if (c.type === 'output_text' && c.text) partes.push(c.text);
      return partes.join('').trim();
    },
    async pesquisar(mp, perfil, ctx) {
      const j = await comRepeticao(() => postJson(`${ctx.bases.openai}/v1/responses`, {
        headers: this.cab(perfil), timeoutMs: TIMEOUT_PESQUISA_MS, fetchImpl: ctx.fetchImpl,
        body: { model: perfil.modelo || PROVEDORES.openai.modeloPadrao, tools: [{ type: 'web_search' }],
          input: [{ role: 'user', content: [{ type: 'input_text', text: promptPesquisa(mp) }] }], max_output_tokens: 4096 },
      }), ctx);
      return this.saida(j);
    },
    async redigir(mp, dossie, perfil, classico, ctx) {
      const j = await comRepeticao(() => postJson(`${ctx.bases.openai}/v1/responses`, {
        headers: this.cab(perfil), fetchImpl: ctx.fetchImpl,
        timeoutMs: classico ? TIMEOUT_CLASSICA_MS : TIMEOUT_REDACAO_MS,
        body: {
          model: perfil.modelo || PROVEDORES.openai.modeloPadrao,
          instructions: classico ? SISTEMA_CLASSICO : SISTEMA,
          input: [{ role: 'user', content: [{ type: 'input_text', text: mensagemDoUsuario(mp, dossie, classico) }] }],
          max_output_tokens: MAX_SAIDA,
          text: { format: { type: 'json_schema', name: 'nota_tecnica', strict: true,
            schema: esquemaEstrito(classico ? ESQUEMA_CLASSICO : ESQUEMA) } },
        },
      }), ctx);
      if (j.status === 'incomplete') ctx.log(`mp: nota incompleta (${j.incomplete_details?.reason || 'sem motivo'}) (OpenAI)`);
      return extrairJson(this.saida(j));
    },
  },
};

// ---------- a nota ----------

/**
 * Gera a nota da MP na chave de `perfil` ({ provedor, apiKey, modelo }).
 * NÃO levanta por falha de IA: devolve o que conseguiu e diz o que houve.
 *
 * @returns {{ nota: object|null, formato: 'estruturada'|'classica'|null,
 *             pesquisa: boolean, erros: string[] }}
 *   formato null = nenhuma das duas redações saiu (o Word sai só com os
 *   prazos e a ementa — quem chama AVISA).
 */
async function gerarNota(mp, perfil, opts = {}) {
  const ctx = {
    bases: { ...BASES, ...(opts.bases || {}) },
    fetchImpl: opts.fetchImpl || fetch,
    esperar: opts.esperar || sleep,
    pausaMs: opts.pausaMs ?? 5000,
    log: opts.log || (m => console.warn(m)),
  };
  const aoMudarFase = opts.onFase || (() => {});
  const prov = PROVEDOR[perfil?.provedor];
  if (!prov) throw new Error(`Provedor de IA desconhecido: ${perfil?.provedor}`);
  if (!perfil.apiKey) throw new Error('Sem chave de IA configurada.');
  const erros = [];

  // Fase 1 — pesquisa: UMA vez; o dossiê serve às duas tentativas de redação.
  let dossie = '';
  if (opts.pesquisar !== false) {
    await aoMudarFase('pesquisa');
    try { dossie = await prov.pesquisar(mp, perfil, ctx); }
    catch (e) { ctx.log(`mp: pesquisa web indisponível para a MP ${mp.numero} (${e.message}); seguindo sem dossiê`); }
  }

  let chaveRecusada = false;
  const redigir = async classico => {
    try { return await prov.redigir(mp, dossie, perfil, classico, ctx); }
    catch (e) {
      if (e.status === 401 || e.status === 403 || /api key not valid|invalid x-api-key|incorrect api key/i.test(e.message)) chaveRecusada = true;
      erros.push(`${classico ? 'clássica' : 'estruturada'}: ${e.message}`);
      ctx.log(`mp: falha na nota ${classico ? 'clássica' : 'estruturada'} da MP ${mp.numero}/${mp.ano}: ${e.message}`);
      return null;
    }
  };
  const fechar = (nota, formato) => ({
    nota: nota ? filtrarMetaProcesso(nota, ctx.log) : null, formato, pesquisa: !!dossie, erros });

  // Fase 2 — redação estruturada; se não sair, a clássica.
  await aoMudarFase('redacao');
  const nota = await redigir(false);
  if (notaServe(nota)) return fechar(nota, estruturada(nota) ? 'estruturada' : 'classica');
  // Chave recusada: a segunda redação falharia igual.
  if (chaveRecusada) return fechar(null, null);
  ctx.log(`mp: a nota estruturada não saiu para a MP ${mp.numero}/${mp.ano}; refazendo no formato clássico`);
  await aoMudarFase('classica');
  const classica = await redigir(true);
  if (notaServe(classica, { classico: true })) return fechar(classica, 'classica');
  return fechar(null, null);
}

module.exports = {
  gerarNota, filtrarMetaProcesso, notaServe, esquemaEstrito, esquemaGemini, mensagemDoUsuario,
  _teste: { postJson, ErroIA, claudeAdaptativo, apararFraseMeta, PROVEDOR, MAX_TEXTO_PROMPT },
};
