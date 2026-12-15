// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// SisPode — o que as telas de análise têm em comum: cliente de IA (Gemini,
// OpenAI, Anthropic, com streaming e retry), cancelamento global, download de
// PDF, markdown da nota, sanitização do HTML do editor, utilitários de tela e
// o CSS de impressão. Saiu do analise.js quando o módulo de Pautas de
// Comissões passou a precisar do mesmo cliente; é script clássico e vive no
// mesmo escopo global das páginas que o carregam (analise.html e
// pautas-comissoes.html) — carregue-o ANTES do script da tela.

const IA_REV = 'f4ae9448a321e1e97364ff634b802bb7953d8e2f1cc9d3bf4d0ae7d51f8b6494';
if (typeof globalThis !== 'undefined') globalThis.__spRev = IA_REV;

const PROVEDORES_META = {
  gemini: {
    label: 'Google Gemini',
    placeholderChave: 'AIzaSy... ou AQ....',
    hintChave: 'Obtenha em aistudio.google.com → Get API key',
    regexChave: /^[\w.-]{20,}$/,
    modelosFallback: [
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro',   displayName: 'Gemini 2.5 Pro' },
    ],
    async listar(key) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=50`, { headers: { 'x-goog-api-key': key } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      return (j.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && (m.name || '').includes('gemini'))
        .map(m => ({ id: (m.name || '').replace(/^models\//, ''), displayName: m.displayName || m.name }));
    },
  },
  openai: {
    label: 'OpenAI (ChatGPT)',
    placeholderChave: 'sk-...',
    hintChave: 'Obtenha em platform.openai.com/api-keys',
    regexChave: /^sk-[\w-]{20,}$/,
    modelosFallback: [
      { id: 'gpt-5',   displayName: 'GPT-5' },
      { id: 'gpt-4.1', displayName: 'GPT-4.1' },
      { id: 'gpt-4o',  displayName: 'GPT-4o' },
    ],
    async listar(key) {
      const res = await fetch('https://api.openai.com/v1/models', { headers: { 'Authorization': `Bearer ${key}` } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      const prefs = ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o4'];
      const ids = (j.data || []).map(m => m.id).filter(id => prefs.some(p => id.startsWith(p)));
      return ids.length ? ids.map(id => ({ id, displayName: id })) : this.modelosFallback;
    },
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    placeholderChave: 'sk-ant-...',
    hintChave: 'Obtenha em console.anthropic.com → Settings → API Keys',
    regexChave: /^sk-ant-[\w-]{20,}$/,
    modelosFallback: [
      { id: 'claude-opus-4-8',           displayName: 'Claude Opus 4.8' },
      { id: 'claude-opus-4-7',           displayName: 'Claude Opus 4.7' },
      { id: 'claude-sonnet-4-6',         displayName: 'Claude Sonnet 4.6' },
      { id: 'claude-haiku-4-5-20251001', displayName: 'Claude Haiku 4.5' },
    ],
    async listar(key) {
      const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      const lista = (j.data || []).map(m => ({ id: m.id, displayName: m.display_name || m.id }));
      return lista.length ? lista : this.modelosFallback;
    },
  },
};

// Retorna { text, truncated } onde truncated=true sinaliza que o modelo
// atingiu o limite de tokens de saída (não terminou a resposta).
/**
 * `opcoes` (só o Parecer de Especialista as usa): maxSaida — limite de tokens
 * de saída (padrão 12000; o parecer pede 32000, porque no Gemini o raciocínio
 * conta dentro do limite e 12000 truncava a redação); pensar: 'alto' — liga o
 * raciocínio no nível máximo em cada provedor (Gemini 3: thinkingLevel high;
 * Gemini 2.5: raciocínio padrão do modelo; Anthropic: extended thinking; OpenAI, modelos
 * de raciocínio: reasoning effort high); json: true — resposta em JSON (no Gemini, o modo de resposta JSON;
 * nos outros, só o pedido do prompt). Sem `opcoes`, a chamada é a da nota comum, intacta.
 */
/**
 * Modelos Claude com raciocínio adaptativo (thinking.type "adaptive" + output_config.effort):
 * família 4.6 em diante — Sonnet 4.6/5, Opus 4.6/4.7/4.8/5, Fable, Mythos. Antes disso (Haiku 4.5,
 * Sonnet 4.5, Opus 4.1, 3.7) o raciocínio é "enabled" com budget_tokens.
 */
function raciocinioAdaptativo(modelo) {
  const m = String(modelo || '');
  if (/claude-(fable|mythos)/.test(m)) return true;
  let r = m.match(/claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d+))?/);
  if (!r) { r = m.match(/claude-(\d+)-(\d+)-/); if (!r) return false; }
  const maior = +r[1], menor = +(r[2] || 0);
  return maior >= 5 || (maior === 4 && menor >= 6);
}

// Resposta SEM TEXTO é falha, não resultado. Os três provedores têm caminhos
// que devolvem HTTP 200 sem nenhum texto — bloqueio de conteúdo no Gemini
// (promptFeedback.blockReason, finishReason SAFETY/RECITATION), recusa na
// Anthropic, resposta incompleta na OpenAI, ou o teto de saída consumido
// inteiro pelo raciocínio. Devolver '' nesses casos fazia o chamador salvar
// uma análise VAZIA como pronta, com toast de sucesso e gravação no Firebase.
const MOTIVO_SEM_TEXTO = {
  SAFETY: 'o provedor barrou a resposta por política de conteúdo (SAFETY)',
  RECITATION: 'o provedor barrou a resposta por recitação de conteúdo protegido (RECITATION)',
  PROHIBITED_CONTENT: 'o provedor barrou a resposta por conteúdo proibido',
  BLOCKLIST: 'o provedor barrou a resposta por lista de bloqueio',
  SPII: 'o provedor barrou a resposta por dado pessoal sensível',
  OTHER: 'o provedor interrompeu a geração sem detalhar a causa',
  MAX_TOKENS: 'o limite de saída acabou antes de o modelo escrever qualquer texto (raciocínio longo demais para o teto)',
  REFUSAL: 'o modelo recusou a solicitação',
  INCOMPLETE: 'a resposta veio incompleta, sem texto',
  END_TURN: 'o modelo encerrou o turno sem escrever nada',
  PAUSE_TURN: 'a pesquisa foi pausada pelo provedor mais vezes do que o limite de retomadas e não chegou a escrever a resposta (buscas e leituras demais para um pedido só)',
  STOP: 'o modelo encerrou a geração sem escrever nada',
  COMPLETED: 'o provedor deu a resposta por concluída, mas ela não trazia texto',
};
function exigirTexto(texto, motivo) {
  if (texto) return texto;
  const chave = String(motivo || '').toUpperCase();
  const explicacao = MOTIVO_SEM_TEXTO[chave]
    || (motivo ? `o provedor informou "${motivo}"` : 'o provedor não informou a causa');
  throw new Error(`O modelo não devolveu texto: ${explicacao}. Nada foi salvo — tente de novo, troque de modelo ou ajuste as instruções.`);
}

// ============================================================
//  FONTES DA BUSCA NA WEB
// ============================================================
// Quando `web` está ligado, o provedor sai do material que a gente deu e vai
// buscar texto de estranho na internet. Num documento de conferência isso só se
// sustenta se der para conferir: de onde veio, de que veículo, de quando, e
// QUAIS BUSCAS foram feitas.
//
// Essa última é a menos óbvia e a mais importante. Procurar "PL 3626 críticas"
// devolve crítica; "PL 3626 benefícios" devolve o oposto. Quem escreve a
// consulta escreve a conclusão — então a consulta precisa aparecer para quem
// lê, e não ficar só dentro do modelo.
//
// Os três provedores devolvem isso em formatos diferentes:
//   Gemini    → candidates[].groundingMetadata.{groundingChunks,webSearchQueries}
//   OpenAI    → output[] com web_search_call (a consulta) e annotations
//               url_citation nos blocos de texto
//   Anthropic → content[] com server_tool_use (a consulta),
//               web_search_tool_result (os resultados) e citations no texto
//
// Aqui tudo vira a mesma forma: { url, titulo, veiculo, data, trecho }.
// O que o provedor não informa fica NULO — data que não veio não se inventa,
// porque uma defesa montada sobre cobertura de outro ano lê perfeitamente bem.

/** O domínio, que é o que identifica o veículo para quem lê. */
function iaVeiculo(url) {
  // www1/www25 são só o balanceamento do site (www25.senado.leg.br); o veículo é o resto.
  try { return new URL(url).hostname.replace(/^www\d*\./, ''); } catch (_) { return null; }
}

// Medido em 21/09/2026: o Gemini NÃO devolve a URL do artigo. Devolve sempre um
// redirecionador próprio — vertexaisearch.cloud.google.com/grounding-api-redirect/…
// — e põe o DOMÍNIO da origem no campo `title`. Sem tratar isso, todas as fontes
// de uma consulta apareceriam como sendo do mesmo veículo, "cloud.google.com",
// o que é pior do que não mostrar veículo nenhum.
//
// O redirecionador funciona no clique (302 para a URL real), mas não traz
// Access-Control-Allow-Origin, então a extensão não pode segui-lo para descobrir
// a URL verdadeira. Fica o link do redirecionador, e o veículo vindo do título.
const IA_REDIR = /(^|\.)vertexaisearch\.cloud\.google\.com$/i;
const IA_RE_DOMINIO = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i;

/** Normaliza uma fonte. Devolve null quando não há URL — fonte sem link não é fonte. */
function iaFonte(url, extra = {}) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  const lim = (v, n) => { const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return t ? t.slice(0, n) : null; };
  let titulo = lim(extra.titulo, 300);
  let veiculo = lim(extra.veiculo, 120) || iaVeiculo(u);
  // Quando o "título" é só um domínio, ele é o veículo e não o título. Vale para
  // o redirecionador do Gemini e para qualquer provedor que faça o mesmo.
  if (titulo && IA_RE_DOMINIO.test(titulo) && !titulo.includes(' ')) {
    if (!extra.veiculo) veiculo = titulo.replace(/^www\d*\./i, '');
    titulo = null;
  }
  if (veiculo && IA_REDIR.test(veiculo)) veiculo = null;   // redirecionador não é veículo
  return { url: u, titulo, veiculo, data: lim(extra.data, 40), trecho: lim(extra.trecho, 600) };
}

/** Junta preservando a ordem de chegada e sem repetir URL. */
function iaJuntarFontes(destino, novas) {
  for (const f of (novas || [])) {
    if (!f) continue;
    const ja = destino.find(x => x.url === f.url);
    // Uma URL pode voltar em blocos diferentes, cada um com um pedaço do que se
    // sabe dela. Completa-se o que faltava em vez de descartar o segundo.
    if (ja) {
      for (const k of ['titulo', 'data', 'trecho']) if (!ja[k] && f[k]) ja[k] = f[k];
      continue;
    }
    destino.push(f);
  }
  return destino;
}

/**
 * Junta os TRECHOS: o provedor diz qual fonte sustenta qual pedaço do texto.
 *
 * Isto vale mais do que pedir ao modelo que declare a fonte de cada afirmação.
 * Medido: num pedido curto — que é o único que faz o modelo buscar de verdade —
 * ele ignora a instrução de anotar o domínio linha a linha. Já o
 * `groundingSupports` vem do provedor, não do texto gerado, e diz a mesma coisa
 * sem depender de o modelo obedecer.
 */
function iaJuntarTrechos(destino, novos) {
  for (const t of (novos || [])) {
    if (!t || !t.texto || !(t.urls || []).length) continue;
    const texto = String(t.texto).replace(/\s+/g, ' ').trim();
    if (!texto) continue;
    const ja = destino.find(x => x.texto === texto);
    if (ja) { for (const u of t.urls) if (!ja.urls.includes(u)) ja.urls.push(u); continue; }
    destino.push({ texto, urls: t.urls.slice() });
  }
  return destino;
}

function iaJuntarBuscas(destino, novas) {
  for (const q of (novas || [])) {
    const t = String(q == null ? '' : q).replace(/\s+/g, ' ').trim();
    if (t && !destino.includes(t)) destino.push(t);
  }
  return destino;
}

/** Gemini: groundingMetadata de um candidato. */
function iaFontesGemini(gm, acc) {
  if (!gm) return acc;
  iaJuntarBuscas(acc.buscas, gm.webSearchQueries);
  const novas = (gm.groundingChunks || []).map(c =>
    iaFonte(c && c.web && c.web.uri, { titulo: c && c.web && c.web.title }));
  iaJuntarFontes(acc.fontes, novas);
  // groundingSupports amarra cada trecho do texto às fontes que o sustentam.
  for (const sup of (gm.groundingSupports || [])) {
    const texto = sup && sup.segment && sup.segment.text;
    if (!texto) continue;
    const urls = (sup.groundingChunkIndices || [])
      .map(i => novas[i] && novas[i].url).filter(Boolean);
    iaJuntarTrechos(acc.trechos, [{ texto, urls }]);
  }
  return acc;
}

/** Página que o modelo ABRIU E LEU (não só o resultado da busca): entra em `paginas` e nas fontes. */
function iaJuntarPagina(acc, url, meta) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return acc;
  acc.paginas = acc.paginas || [];
  if (!acc.paginas.includes(u)) acc.paginas.push(u);
  iaJuntarFontes(acc.fontes, [iaFonte(u, meta || {})]);
  return acc;
}

/** Gemini: páginas lidas pela ferramenta de contexto de URL (urlContextMetadata do candidato). */
function iaPaginasGemini(cand, acc) {
  const m = cand && (cand.urlContextMetadata || cand.url_context_metadata);
  for (const u of ((m && (m.urlMetadata || m.url_metadata)) || [])) {
    const st = String((u && (u.urlRetrievalStatus || u.url_retrieval_status)) || '');
    if (!st || /SUCCESS/i.test(st)) iaJuntarPagina(acc, u && (u.retrievedUrl || u.retrieved_url));
  }
  return acc;
}

/** OpenAI: itens de output da Responses API. */
function iaFontesOpenAI(output, acc) {
  for (const item of (output || [])) {
    if (item.type === 'web_search_call') {
      const q = (item.action && item.action.query) || item.query;
      iaJuntarBuscas(acc.buscas, Array.isArray(q) ? q : [q]);
      // Modelos de raciocínio abrem a página (open_page) e procuram nela (find_in_page): é leitura, não só busca.
      const a = item.action || {};
      if (/^(open_page|find_in_page|find)$/.test(String(a.type || '')) && a.url) iaJuntarPagina(acc, a.url);
      // Com include "web_search_call.action.sources", a lista completa do que a busca consultou.
      iaJuntarFontes(acc.fontes, (Array.isArray(a.sources) ? a.sources : []).map(f => iaFonte(f && f.url, { titulo: f && f.title })));
    }
    for (const c of (item.content || [])) {
      const cits = (c.annotations || []).filter(a => a && (a.type === 'url_citation' || a.url));
      iaJuntarFontes(acc.fontes, cits.map(a => iaFonte(a.url, { titulo: a.title })));
      // Trechos: a anotação da OpenAI delimita, por índice, o pedaço do texto
      // que aquela fonte sustenta. Sem isto, um levantamento feito pela OpenAI
      // ficaria sem saber qual fonte sustenta qual ponto — e, pela regra de
      // "afirmação sem fonte não entra", perderia todos eles.
      const txt = String(c.text || '');
      for (const a of cits) {
        const i = Number.isInteger(a.start_index) ? a.start_index : null;
        const f = Number.isInteger(a.end_index) ? a.end_index : null;
        // Sem posição, a citação não diz QUAL pedaço ela sustenta. Atribuir o
        // texto inteiro a ela fazia qualquer afirmação da resposta parecer
        // sustentada por essa fonte. A fonte continua listada (acima); o trecho
        // só entra quando o provedor delimita.
        if (i === null || f === null || f <= i) continue;
        iaJuntarTrechos(acc.trechos, [{ texto: txt.slice(i, f), urls: [a.url].filter(Boolean) }]);
      }
    }
  }
  return acc;
}

/** Anthropic: blocos de content de uma mensagem. */
function iaFontesAnthropic(blocos, acc) {
  for (const b of (blocos || [])) {
    if (!b) continue;
    if (b.type === 'server_tool_use' && b.input && b.input.query) {
      iaJuntarBuscas(acc.buscas, [b.input.query]);
    }
    if (b.type === 'web_search_tool_result') {
      const res = Array.isArray(b.content) ? b.content : [];
      iaJuntarFontes(acc.fontes, res.map(r =>
        iaFonte(r && r.url, { titulo: r && r.title, data: r && r.page_age })));
    }
    // Página aberta e lida (web_fetch). Falha de leitura vem como web_fetch_tool_result_error e não conta.
    if (b.type === 'web_fetch_tool_result' && b.content && b.content.type === 'web_fetch_result') {
      iaJuntarPagina(acc, b.content.url, { titulo: b.content.content && b.content.content.title, data: b.content.retrieved_at });
    }
    if (b.type === 'text') {
      iaJuntarFontes(acc.fontes, (b.citations || []).map(c =>
        iaFonte(c && c.url, { titulo: c && c.title, trecho: c && c.cited_text })));
      // A Anthropic já cita por trecho: o texto do bloco é sustentado pelas
      // fontes das citações dele.
      const urls = (b.citations || []).map(c => c && c.url).filter(Boolean);
      if (urls.length && b.text) iaJuntarTrechos(acc.trechos, [{ texto: b.text, urls }]);
    }
  }
  return acc;
}

// LEITURA DE PÁGINAS (25/11/2026). Com `opcoes.lerPaginas`, além de buscar o modelo abre e lê as páginas: web_fetch
// na Anthropic, contexto de URL no Gemini, e na OpenAI a busca com contexto alto (os modelos de raciocínio já abrem
// a página). Só com a busca, o modelo trabalhava com o resumo do buscador, e a NTA do PL 4675/2025 saiu com dois
// países e nenhuma decisão judicial. Tetos largos: são guarda contra laço, não limite de custo.
const IA_MAX_BUSCAS = 60, IA_MAX_PAGINAS = 40, IA_TOKENS_POR_PAGINA = 30000, IA_MAX_RETOMADAS = 12;

/**
 * Tenta `fn(nivel)` do nível mais completo ao mais simples. Se o provedor recusar o pedido (HTTP 400: ferramenta
 * que o modelo ou a conta não aceita), passa ao seguinte; se falhar a retomada de um turno pausado, vai direto ao
 * último, que é a busca curta de sempre. O recuo fica em `proc.avisos`, para a nota dizer que não houve leitura.
 */
async function iaTentarNiveis(niveis, proc, fn) {
  for (let i = 0; ;) {
    try { return await fn(niveis[i]); }
    catch (e) {
      const ultimo = niveis.length - 1;
      if (i >= ultimo || !(e && (e.status === 400 || e.retomada))) throw e;
      i = e.retomada ? ultimo : i + 1;
      // A tentativa descartada pode ter buscado e lido páginas antes de falhar (retomada recusada no meio): nada
      // disso sustenta a resposta da tentativa seguinte, então não pode constar como fonte nem como página lida dela.
      if (proc) for (const k of ['fontes', 'buscas', 'trechos', 'paginas']) if (Array.isArray(proc[k])) proc[k].length = 0;
      const aviso = e.retomada ? `A pesquisa longa não pôde ser retomada (${String(e.message || '').slice(0, 140)}); foi refeita com a busca curta, sem leitura de páginas.`
        : `O provedor recusou a leitura de páginas (${String(e.message || '').slice(0, 140)}); a pesquisa foi feita só com a busca.`;
      const aindaLe = /web_fetch|url_context|search_context_size/.test(JSON.stringify(niveis[i] || ''));   // o nível seguinte ainda lê páginas (outra versão da ferramenta): nada a avisar
      if (proc && Array.isArray(proc.avisos) && !aindaLe && !proc.avisos.includes(aviso)) proc.avisos.push(aviso);
    }
  }
}

/**
 * Anthropic em streaming: remonta os blocos de conteúdo a partir dos eventos. É preciso tê-los inteiros para
 * retomar um turno pausado (stop_reason "pause_turn": a pesquisa passou do limite de voltas do servidor e a
 * resposta tem de ser devolvida como veio para continuar) e para ler as citações, que chegam em deltas.
 */
function iaAnthropicDoSse(eventos) {
  const blocos = [], uso = {}; let parada = null;
  for (const ev of eventos || []) {
    const d = ev.dados || {};
    if (ev.evento === 'error' || d.type === 'error') throw new Error(d.error?.message || 'erro da Anthropic');
    if (d.type === 'message_start' && d.message?.usage) Object.assign(uso, d.message.usage);
    if (d.type === 'message_delta') { if (d.delta?.stop_reason) parada = d.delta.stop_reason; if (d.usage) Object.assign(uso, d.usage); }
    if (d.type === 'content_block_start' && d.content_block) {
      const b = JSON.parse(JSON.stringify(d.content_block));
      if (/tool_use$/.test(b.type)) b._json = '';
      if (Number.isInteger(d.index)) blocos[d.index] = b; else blocos.push(b);
    }
    if (d.type === 'content_block_delta' && d.delta) {
      const x = d.delta, comIndice = Number.isInteger(d.index);
      let b = comIndice ? blocos[d.index] : blocos[blocos.length - 1];
      // texto que chega sem o início do bloco (ou depois de um bloco de outro tipo) abre um bloco de texto
      if (x.type === 'text_delta' && (!b || b.type !== 'text')) { b = { type: 'text', text: '' }; if (comIndice) blocos[d.index] = b; else blocos.push(b); }
      if (!b) continue;
      if (x.type === 'text_delta') b.text = (b.text || '') + (x.text || '');
      else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + (x.thinking || '');
      else if (x.type === 'signature_delta') b.signature = (b.signature || '') + (x.signature || '');
      else if (x.type === 'input_json_delta') b._json = (b._json || '') + (x.partial_json || '');
      else if (x.type === 'citations_delta' && x.citation) (b.citations = b.citations || []).push(x.citation);
    }
  }
  const prontos = blocos.filter(Boolean);
  for (const b of prontos) {
    if (b._json !== undefined) { if (b._json.trim()) { try { b.input = JSON.parse(b._json); } catch (_) { /* fica o input do início do bloco */ } } delete b._json; }
  }
  return { blocos: prontos, parada, uso: Object.keys(uso).length ? uso : null };
}

async function chamarIA({ provedorId, apiKey, modelo, prompt, pdfBuffers, web, opcoes = {} }) {
  const pdfsBase64 = (pdfBuffers || []).map(b => arrayBufferToBase64(b));
  const maxSaida = opcoes.maxSaida || 12000;
  const pensarAlto = opcoes.pensar === 'alto';
  // Níveis intermediários (Parecer de Especialista refeito, 17/11/2026): 'medio' e 'baixo' pedem menos
  // raciocínio que 'alto' — o raciocínio é cobrado como saída e era a maior parte do custo do parecer.
  // Sem `pensar`, nada muda: vale o padrão do modelo, como sempre foi.
  const nivelPensar = ['alto', 'medio', 'baixo'].includes(opcoes.pensar) ? opcoes.pensar : '';
  // Streaming: sempre no raciocínio alto (a resposta leva minutos); e quando quem chama pede (`stream`).
  const emStream = pensarAlto || opcoes.stream === true;
  // Consumo real da chamada, quando o provedor informa: { entrada, saida, raciocinio, total }.
  const usoGemini = u => u ? { entrada: u.promptTokenCount || 0, saida: u.candidatesTokenCount || 0, raciocinio: u.thoughtsTokenCount || 0, total: u.totalTokenCount || 0 } : null;
  const usoOpenAI = u => u ? { entrada: u.input_tokens || 0, saida: u.output_tokens || 0, raciocinio: u.output_tokens_details?.reasoning_tokens || 0, total: u.total_tokens || 0 } : null;
  const usoAnthropic = u => u ? { entrada: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), saida: u.output_tokens || 0, raciocinio: 0, total: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0) } : null;
  // Sempre presente, mesmo sem `web`: quem chama não precisa se defender de
  // campo ausente, e lista vazia diz "não buscou" com clareza.
  // `paginas`: o que o modelo abriu e leu; `avisos`: recuo quando o provedor recusa a leitura de páginas.
  const proc = { fontes: [], buscas: [], trechos: [], paginas: [], avisos: [] };
  const lerPaginas = !!(web && opcoes.lerPaginas);

  if (provedorId === 'gemini') {
    const m = modelo || 'gemini-2.5-flash';
    // Com raciocínio (parecer) a resposta demora minutos; sem streaming o Chrome derruba a conexão
    // que fica sem receber byte algum. O streaming mantém bytes chegando; o texto é juntado no fim.
    const url = emStream
      ? `https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse`
      : `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
    const parts = pdfsBase64.map(d => ({ inline_data: { mime_type: 'application/pdf', data: d } }));
    parts.push({ text: prompt });
    const body = {
      contents: [{ parts }],
      // Com raciocínio ligado, o pensamento conta dentro de maxOutputTokens: o teto sobe.
      generationConfig: { maxOutputTokens: pensarAlto ? Math.min(65536, maxSaida * 2) : nivelPensar ? Math.min(65536, Math.round(maxSaida * 1.5)) : maxSaida },
    };
    // Gemini 3: thinkingLevel. O Google deprecou thinkingBudget e os parâmetros de amostragem
    // (temperature/topP/topK) no Gemini — os 2.5 ficam com o raciocínio padrão deles.
    // Linha Gemini 4: raciocínio e resposta dividem 65.536 tokens por resposta (acima disso só pela API nova,
    // em várias etapas). Medido em 21/11/2026 no Gemini 4 Carbon, em quatro chamadas da NTA do PLP 299/2026: no
    // nível alto o raciocínio usa de 41 a 45 mil tokens e sobram cerca de 20 mil para a resposta, que veio
    // cortada todas as vezes em que precisava de mais. Quando quem chama pede resposta longa, o nível é o
    // médio (o padrão do Carbon), que deixa espaço para ela.
    // Modo de resposta JSON (`opcoes.json`, as etapas da NTA que não buscam): o Gemini só consegue devolver JSON válido.
    // Sem ele, a redação da análise da NTA do PL 1893/2026 (15/12/2026, Gemini 4 Carbon) voltou inteira, mas com a
    // sintaxe quebrada, e a geração parou na 14ª chamada. Com busca (google_search) o Gemini não aceita o modo JSON.
    if (opcoes.json && !web) body.generationConfig.responseMimeType = 'application/json';
    const gemini4 = /gemini-4/.test(m);
    if (gemini4 && (pensarAlto || nivelPensar)) body.generationConfig.maxOutputTokens = 65536;
    if (pensarAlto && !/gemini-2\.5/.test(m)) body.generationConfig.thinkingConfig = { thinkingLevel: gemini4 && maxSaida > 20000 ? 'medium' : 'high' };
    // 'medium' só existe na linha flash; nos demais o degrau abaixo de 'high' é 'low'.
    else if (nivelPensar && !/gemini-2\.5/.test(m)) body.generationConfig.thinkingConfig = { thinkingLevel: nivelPensar === 'medio' && /flash/.test(m) ? 'medium' : 'low' };
    // No streaming, pede os resumos do raciocínio: sem eles o Gemini fica em silêncio enquanto pensa, e a
    // conexão cai antes do primeiro byte. Medido em 21/11/2026 (Gemini 4 Carbon, redação da NTA do PLP
    // 299/2026): mais de 5 minutos sem resposta, quatro tentativas perdidas. As partes de raciocínio chegam
    // marcadas com `thought` e são descartadas abaixo; o texto da resposta não muda.
    if (emStream && body.generationConfig.thinkingConfig) body.generationConfig.thinkingConfig.includeThoughts = true;
    // Grounding com Google Search; com leitura de páginas, também o contexto de URL (Tool.urlContext). A
    // documentação não diz se as duas ferramentas podem ir juntas no generateContent: se o Gemini recusar, vai só a busca.
    const niveisG = !web ? [null] : lerPaginas ? [[{ google_search: {} }, { url_context: {} }], [{ google_search: {} }]] : [[{ google_search: {} }]];
    return iaTentarNiveis(niveisG, proc, async tools => {
    if (tools) body.tools = tools;
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body) };
    if (emStream) {
      let texto = '', fim = '', uso = null;
      for (const ev of await fetchIASse(url, init)) {
        if (ev.dados?.error) throw new Error(ev.dados.error.message || 'erro do Gemini');
        const cand = ev.dados?.candidates?.[0];
        for (const pt of cand?.content?.parts || []) if (pt.text && !pt.thought) texto += pt.text;
        iaFontesGemini(cand?.groundingMetadata, proc); iaPaginasGemini(cand, proc);
        if (cand?.finishReason) fim = cand.finishReason;
        if (ev.dados?.usageMetadata) uso = ev.dados.usageMetadata;   // o último evento traz o total
      }
      return { text: exigirTexto(texto.trim(), fim), truncated: fim.toUpperCase() === 'MAX_TOKENS', usage: usoGemini(uso), ...proc };
    }
    const json = await fetchIA(url, init);
    const cand = json.candidates?.[0];
    // Com grounding o texto pode vir em vários parts — concatena todos.
    const texto = (cand?.content?.parts || []).map(p => p.text || '').join('').trim();
    iaFontesGemini(cand?.groundingMetadata, proc); iaPaginasGemini(cand, proc);
    return {
      text: exigirTexto(texto, json.promptFeedback?.blockReason || cand?.finishReason),
      truncated: (cand?.finishReason || '').toUpperCase() === 'MAX_TOKENS',
      usage: usoGemini(json.usageMetadata),
      ...proc,
    };
    });
  }

  if (provedorId === 'openai') {
    const m = modelo || 'gpt-4o';
    const content = pdfsBase64.map((d, i) => ({
      type: 'input_file',
      filename: `documento_${i + 1}.pdf`,
      file_data: `data:application/pdf;base64,${d}`,
    }));
    content.push({ type: 'input_text', text: prompt });
    const body = {
      model: m,
      input: [{ role: 'user', content }],
      temperature: 0.2,
      max_output_tokens: maxSaida,
    };
    // Modelos de raciocínio (o*, gpt-5*) não aceitam temperature — em NENHUMA chamada, não só nas de
    // raciocínio alto (a nota comum, o apelido e o chat também iam com 0.2) — e recebem o esforço.
    if (/^(o\d|gpt-5)/.test(m)) delete body.temperature;
    if (pensarAlto && /^(o\d|gpt-5)/.test(m)) { body.reasoning = { effort: 'high' }; body.max_output_tokens = maxSaida * 2; }   // o raciocínio conta no limite
    else if (nivelPensar && /^(o\d|gpt-5)/.test(m)) { body.reasoning = { effort: nivelPensar === 'medio' ? 'medium' : 'low' }; body.max_output_tokens = Math.round(maxSaida * 1.5); }
    // Busca web na Responses API. Com leitura de páginas: contexto de busca alto e a lista completa das fontes
    // consultadas (os modelos de raciocínio abrem a página por conta própria: open_page, find_in_page).
    const niveisO = !web ? [null] : lerPaginas ? [{ tools: [{ type: 'web_search', search_context_size: 'high' }], include: ['web_search_call.action.sources'] }, { tools: [{ type: 'web_search' }] }] : [{ tools: [{ type: 'web_search' }] }];
    return iaTentarNiveis(niveisO, proc, async nivel => {
    if (nivel) { body.tools = nivel.tools; if (nivel.include) body.include = nivel.include; else delete body.include; }
    if (emStream) {
      body.stream = true;
      let texto = '', fim = null;
      for (const ev of await fetchIASse('https://api.openai.com/v1/responses', { method: 'POST', headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })) {
        // O nome do evento vem na linha "event:", mas o próprio dado repete em "type".
        // Fica nos dois: se a linha "event:" não chegar, o texto não se perde.
        const tipo = ev.evento || ev.dados?.type || '';
        if (tipo === 'error') throw new Error(ev.dados?.error?.message || ev.dados?.message || 'erro da OpenAI');
        if (tipo === 'response.output_text.delta' && ev.dados?.delta) texto += ev.dados.delta;
        if (/^response\.(completed|incomplete|failed)$/.test(tipo)) fim = ev.dados?.response || null;
      }
      if (fim?.status === 'failed') throw new Error(fim.error?.message || 'resposta falhou');
      iaFontesOpenAI(fim?.output, proc);
      return {
        text: exigirTexto(texto.trim(), fim?.incomplete_details?.reason || fim?.status),
        truncated: fim?.status === 'incomplete' || fim?.incomplete_details?.reason === 'max_output_tokens',
        usage: usoOpenAI(fim?.usage),
        ...proc,
      };
    }
    const json = await fetchIA('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    // Concatena todo output_text (com web search há itens extras antes da mensagem final).
    let texto = '';
    for (const item of (json.output || [])) {
      for (const c of (item.content || [])) {
        if (c.type === 'output_text' && c.text) texto += (texto ? '\n' : '') + c.text;
      }
    }
    texto = texto.trim();
    if (!texto) texto = (json.output_text || '').trim();
    const trunc = (json.status === 'incomplete')
      || (json.incomplete_details?.reason === 'max_output_tokens');
    // Recusa da OpenAI vem como bloco "refusal", sem output_text.
    const recusa = (json.output || []).some(i => (i.content || []).some(c => c.type === 'refusal'));
    iaFontesOpenAI(json.output, proc);
    return { text: exigirTexto(texto, recusa ? 'refusal' : (json.incomplete_details?.reason || json.status)), truncated: trunc, usage: usoOpenAI(json.usage), ...proc };
    });
  }

  if (provedorId === 'anthropic') {
    const m = modelo || 'claude-sonnet-4-6';
    const content = pdfsBase64.map(d => ({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: d },
    }));
    content.push({ type: 'text', text: prompt });
    const body = {
      model: m,
      max_tokens: maxSaida,
      messages: [{ role: 'user', content }],
    };
    // Raciocínio: nos Claude 4.6 em diante (Sonnet 5, Opus 5, Fable) o modo é "adaptive" com o
    // esforço em output_config; budget_tokens é rejeitado com 400. Nos anteriores (Haiku 4.5, Sonnet 4.5,
    // 4.1, 3.7) vale o orçamento fixo. Nos dois casos o pensamento conta dentro de max_tokens, que sobe.
    // No modo adaptativo NÃO há orçamento de raciocínio: o modelo pensa quanto achar preciso, e isso sai do
    // mesmo max_tokens da resposta. Medido em 21/11/2026 (Opus 5.5, leitura da NTA do PLP 299/2026, esforço
    // alto): 42 mil tokens de raciocínio — com a folga antiga, de 16 mil, a resposta foi cortada no meio.
    // Por isso a folga dos adaptativos é larga (o teto desses modelos é 128 mil); só se paga o que for usado.
    if (pensarAlto) {
      if (raciocinioAdaptativo(m)) { body.thinking = { type: 'adaptive' }; body.output_config = { effort: 'high' }; body.max_tokens = Math.min(128000, maxSaida + 64000); }
      else { body.thinking = { type: 'enabled', budget_tokens: 16000 }; body.max_tokens = maxSaida + 16000; }
    } else if (nivelPensar) {
      const orc = nivelPensar === 'medio' ? 8000 : 4000;
      if (raciocinioAdaptativo(m)) { body.thinking = { type: 'adaptive' }; body.output_config = { effort: nivelPensar === 'medio' ? 'medium' : 'low' }; body.max_tokens = Math.min(128000, maxSaida + orc * 4); }
      else { body.thinking = { type: 'enabled', budget_tokens: orc }; body.max_tokens = maxSaida + orc; }
    }
    // Busca na web: tipo novo nos Claude 4.6 em diante; o básico nos anteriores. Com leitura de páginas, também o
    // web_fetch (o de filtragem dinâmica nos 4.6 em diante; se a API recusar, o básico; se recusar de novo, só a busca).
    const adapt = raciocinioAdaptativo(m);
    const busca = n => ({ type: adapt ? 'web_search_20260209' : 'web_search_20250305', name: 'web_search', max_uses: n });
    const nBuscas = Math.min(opcoes.maxBuscas ? IA_MAX_BUSCAS : 20, Math.max(1, opcoes.maxBuscas || 5));
    const leitura = tipo => ({ type: tipo, name: 'web_fetch', max_uses: Math.min(IA_MAX_PAGINAS, Math.max(1, opcoes.maxPaginas || 12)), max_content_tokens: IA_TOKENS_POR_PAGINA });
    const niveisA = !web ? [null] : !lerPaginas ? [[busca(nBuscas)]]
      : [...(adapt ? [[busca(nBuscas), leitura('web_fetch_20260209')]] : []), [busca(nBuscas), leitura('web_fetch_20250910')], [busca(nBuscas)], [busca(5)]];
    const cab = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json' };
    const url = 'https://api.anthropic.com/v1/messages';
    return iaTentarNiveis(niveisA, proc, async tools => {
      if (tools) body.tools = tools;
      if (emStream) body.stream = true;
      const mensagens = [{ role: 'user', content }], uso = {};
      let texto = '', parada = null;
      // Um turno com muitas buscas e leituras para com "pause_turn" (o servidor faz dez voltas por pedido): devolve-se
      // a resposta como veio, sem mensagem nova, e o servidor continua de onde parou.
      for (let volta = 0; volta <= IA_MAX_RETOMADAS; volta++) {
        body.messages = mensagens;
        let r;
        try {
          if (emStream) r = iaAnthropicDoSse(await fetchIASse(url, { method: 'POST', headers: cab, body: JSON.stringify(body) }));
          else { const json = await fetchIA(url, { method: 'POST', headers: cab, body: JSON.stringify(body) }); r = { blocos: json.content || [], parada: json.stop_reason, uso: json.usage || null }; }
        } catch (e) {
          if (volta > 0 && e && e.status >= 400 && e.status < 500) throw Object.assign(new Error(e.message), { retomada: true });
          throw e;
        }
        // Concatena todos os blocos de texto (com busca há blocos de busca no meio).
        const partes = r.blocos.filter(b => b.type === 'text' && b.text).map(b => b.text);
        // Entre uma volta e a seguinte vai uma quebra de linha (o texto de voltas diferentes saía colado: "…a lei.A nota…").
        // É seguro para o JSON: a pausa acontece entre blocos, nunca no meio de um valor de texto.
        if (partes.length) texto += (texto ? '\n' : '') + partes.join(emStream ? '' : '\n');
        iaFontesAnthropic(r.blocos, proc);
        for (const k of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) if (r.uso && r.uso[k]) uso[k] = (uso[k] || 0) + r.uso[k];
        parada = r.parada;
        if (parada !== 'pause_turn') break;
        mensagens.push({ role: 'assistant', content: r.blocos.filter(b => !(b.type === 'text' && !b.text)) });   // bloco de texto vazio é recusado na volta
      }
      if (parada === 'refusal') throw new Error('O modelo recusou a solicitação (stop_reason refusal).');
      return { text: exigirTexto(texto.trim(), parada), truncated: parada === 'max_tokens' || parada === 'pause_turn', usage: Object.keys(uso).length ? usoAnthropic(uso) : null, ...proc };
    });
  }

  throw new Error(`Provedor desconhecido: ${provedorId}`);
}

/**
 * Wrapper de fetch para chamadas de IA, com retry/backoff em erros 429
 * (rate limit) e 5xx transitórios. Tentativas: 1 inicial + 3 retries em
 * intervalos de 5s, 15s e 30s.
 */
// Queda de conexão DEPOIS de muito tempo no ar não é reenviada: o provedor já estava processando (e
// cobrando) o pedido, e reenviar três vezes multiplica o custo de uma chamada cara. Queda rápida (rede
// instável, DNS) continua sendo tentada de novo.
const IA_SEM_REENVIO_MS = 90000;
function erroConexaoLonga(ini) {
  return new Error(`A conexão com o provedor de IA caiu depois de ${Math.round((Date.now() - ini) / 1000)} segundos sem resposta. O pedido não foi reenviado, para não ser cobrado de novo; tente outra vez.`);
}

async function fetchIA(url, init) {
  const delays = [0, 5000, 15000, 30000];
  let ultimaErro = null;
  const signal = _abortAll.signal;
  for (let i = 0; i < delays.length; i++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (delays[i] > 0) await sleep(delays[i], signal);
    let res; const ini = Date.now();
    try {
      res = await fetch(url, { ...init, signal });
    } catch (e) {
      if (isAbortError(e)) throw e;
      if (Date.now() - ini > IA_SEM_REENVIO_MS) throw erroConexaoLonga(ini);
      ultimaErro = e;
      continue; // erro de rede → retry
    }
    if (res.ok) return await res.json();
    // 429 ou 5xx: vale tentar de novo
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      try {
        const txt = await res.text();
        ultimaErro = new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`);
      } catch (_) { ultimaErro = new Error(`HTTP ${res.status}`); }
      continue;
    }
    // 4xx (exceto 429): erro permanente
    let detalhe;
    try { detalhe = await res.json(); } catch (_) { detalhe = null; }
    const msg = detalhe?.error?.message || detalhe?.error?.type || `HTTP ${res.status}`;
    throw Object.assign(new Error(msg), { status: res.status });
  }
  throw ultimaErro || new Error('Falha após retries');
}

/** Texto SSE completo → [{ evento, dados }] (uma entrada por linha "data:" com JSON). */
function eventosSse(texto) {
  const out = [];
  let evento = null;
  for (const linhaBruta of String(texto || '').split(/\r?\n/)) {
    const linha = linhaBruta.trimEnd();
    if (!linha) { evento = null; continue; }
    if (linha.startsWith(':')) continue;
    if (linha.startsWith('event:')) { evento = linha.slice(6).trim(); continue; }
    if (linha.startsWith('data:')) {
      const d = linha.slice(5).trim();
      if (!d || d === '[DONE]') continue;
      try { out.push({ evento, dados: JSON.parse(d) }); } catch (_) { /* fragmento não-JSON: ignora */ }
    }
  }
  return out;
}

/**
 * Como fetchIA, mas para respostas em streaming (SSE): a conexão recebe bytes o tempo
 * todo, então o Chrome não a derruba nas chamadas de minutos com raciocínio. O corpo é
 * lido até o fim e devolvido como lista de eventos — a tela não precisa do incremental.
 */
async function fetchIASse(url, init) {
  const delays = [0, 5000, 15000, 30000];
  let ultimaErro = null;
  const signal = _abortAll.signal;
  for (let i = 0; i < delays.length; i++) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (delays[i] > 0) await sleep(delays[i], signal);
    let res; const ini = Date.now();
    try { res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Accept: 'text/event-stream' }, signal }); }
    catch (e) { if (isAbortError(e)) throw e; if (Date.now() - ini > IA_SEM_REENVIO_MS) throw erroConexaoLonga(ini); ultimaErro = e; continue; }
    if (res.ok) {
      let texto = '';
      if (res.body && res.body.getReader) {
        const leitor = res.body.getReader(); const dec = new TextDecoder();
        for (;;) { const { value, done } = await leitor.read(); if (done) break; texto += dec.decode(value, { stream: true }); }
        texto += dec.decode();
      } else texto = await res.text();
      return eventosSse(texto);
    }
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      try { const txt = await res.text(); ultimaErro = new Error(`HTTP ${res.status}: ${txt.slice(0, 200)}`); } catch (_) { ultimaErro = new Error(`HTTP ${res.status}`); }
      continue;
    }
    let detalhe; try { detalhe = await res.json(); } catch (_) { detalhe = null; }
    throw Object.assign(new Error(detalhe?.error?.message || detalhe?.error?.type || `HTTP ${res.status}`), { status: res.status });
  }
  throw ultimaErro || new Error('Falha após retries');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const id = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

let _abortAll = new AbortController();

let _iaInFlight = 0;

function iaInFlightInc() { _iaInFlight++; atualizarBotaoParar(); }

function iaInFlightDec() { _iaInFlight = Math.max(0, _iaInFlight - 1); atualizarBotaoParar(); }

function atualizarBotaoParar() {
  const btn = document.getElementById('btn-parar-todas');
  if (!btn) return;
  btn.style.display = _iaInFlight > 0 ? 'inline-flex' : 'none';
}

function isAbortError(e) {
  return e?.name === 'AbortError' || /aborted/i.test(e?.message || '');
}

// Renova o AbortController abortado pelo "Parar tudo" antes de uma nova operação.
function resetAbortAll() {
  if (_abortAll.signal.aborted) _abortAll = new AbortController();
}

async function baixarPdf(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: _abortAll.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.arrayBuffer();
  } catch (e) {
    if (isAbortError(e)) throw e;
    console.error('[baixarPdf] falhou', url, e);
    throw new Error(`Falha ao baixar documento (${e.message}). URL: ${url.slice(0, 90)}…`);
  }
}

// Reescopa os marcadores de tamanho [[N]]…[[/]] para que sobrevivam às
// fronteiras de bloco. O marcador é inline (vira <span>/run de Word); quando a
// seleção abrange vários parágrafos, listas ou um título "##", o tamanho se
// perdia a partir do bloco seguinte. Aqui reaplicamos o tamanho linha a linha —
// mantendo os títulos sem tamanho (preservam a hierarquia) e deixando prefixos
// estruturais (marca de alinhamento e marcador de lista "- ") fora do tamanho,
// para não quebrar a detecção de lista/alinhamento adiante.
function reescoparTamanho(md) {
  if (!md || !/\[\[(?:10\.5|12|14|16)\]\]/.test(md)) return md || '';
  const tokenRe = /\[\[(10\.5|12|14|16)\]\]|\[\[\/\]\]/g;
  let limpo = '';
  const sizes = [];
  let cur = null, last = 0, m;
  const push = (txt) => { for (let k = 0; k < txt.length; k++) { limpo += txt[k]; sizes.push(cur); } };
  while ((m = tokenRe.exec(md)) !== null) {
    if (m.index > last) push(md.slice(last, m.index));
    cur = (m[0] === '[[/]]') ? null : m[1];
    last = m.index + m[0].length;
  }
  if (last < md.length) push(md.slice(last));

  const reHeading = /^\s*#{1,3}\s+/;
  const rePrefixo = /^(\s*(?:\[\[(?:left|center|right|justify)\]\]\s*)?(?:[-*]\s+)?)/i;
  const linhas = limpo.split('\n');
  let pos = 0;
  const out = linhas.map((linha) => {
    const inicio = pos;
    pos += linha.length + 1;                 // +1 do "\n" consumido pelo split
    if (reHeading.test(linha)) return linha;  // título: sem tamanho (opção b)
    const pre = (linha.match(rePrefixo) || [''])[0];
    let res = pre, i = pre.length;
    while (i < linha.length) {
      const sz = sizes[inicio + i];
      let j = i;
      while (j < linha.length && sizes[inicio + j] === sz) j++;
      const trecho = linha.slice(i, j);
      res += sz ? `[[${sz}]]${trecho}[[/]]` : trecho;
      i = j;
    }
    return res;
  });
  return out.join('\n');
}

// Saneamento leve do HTML de uma nota (origem própria, mas a base é compartilhada):
// remove scripts/handlers e atributos perigosos.
function sanitizarNotaHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form').forEach(n => n.remove());
  doc.querySelectorAll('.ql-ui').forEach(n => n.remove());   // elementos auxiliares do Quill
  // Quill 2.0 usa <ol><li data-list="bullet"> para marcadores. Converte para
  // <ul>/<ol> padrão, que renderizam na tela, no PDF e no Word sem o CSS do Quill.
  doc.querySelectorAll('ol').forEach(ol => {
    const lis = [...ol.querySelectorAll(':scope > li')];
    const ehBullet = lis.length > 0 && lis.every(li => li.getAttribute('data-list') === 'bullet');
    if (ehBullet) {
      const ul = doc.createElement('ul');
      while (ol.firstChild) ul.appendChild(ol.firstChild);
      ol.replaceWith(ul);
    }
  });
  doc.querySelectorAll('li[data-list]').forEach(li => li.removeAttribute('data-list'));
  // Remove parágrafos vazios no fim (o Quill deixa um <p><br></p> de sobra).
  let ultimo;
  while ((ultimo = doc.body.lastElementChild) && ultimo.tagName === 'P'
         && !ultimo.textContent.trim() && !ultimo.querySelector('img')) ultimo.remove();
  // Remove handlers/atributos perigosos e classes do Quill.
  doc.querySelectorAll('*').forEach(el => {
    [...el.attributes].forEach(a => {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'src' || n === 'contenteditable'
          || (n === 'class' && /\bql-/.test(a.value))
          || (n === 'href' && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
    });
  });
  return doc.body.innerHTML;
}

function htmlParaTexto(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('p,div,h1,h2,h3,li,br').forEach(el => el.append('\n'));
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

// Remove de um HTML a seção cujo título casa o regex (até o próximo título).

/**
 * Padrão de FORMA da nota, aplicado à resposta do modelo antes de conferir e gravar (19/11/2026).
 * O prompt pede a forma, mas cada modelo tem o seu jeito: o claude-opus-5-5 abria a nota com
 * "# Nota Técnica: PL …" e usava lista dentro de lista. Aqui sai só o que é forma e não tira conteúdo:
 * a cerca de código em volta, o título solto antes da primeira seção, as linhas divisórias, o
 * segundo nível das listas (que passa ao primeiro), o negrito que rotula item de lista e as listas
 * nas seções que o padrão quer em parágrafo (Objetivo, Justificativa e Argumentos), cujos itens
 * viram um parágrafo. Texto sem seção "## " não é mexido no começo.
 */
function padronizarNota(md) {
  let t = String(md || '').replace(/\r\n?/g, '\n').trim();
  t = t.replace(/^```(?:markdown|md)?[ \t]*\n([\s\S]*?)\n```$/i, '$1').trim();
  const ini = t.search(/^## /m);
  if (ini > 0) {
    const soTitulo = t.slice(0, ini).split('\n').every(l => {
      const x = l.trim();
      return !x || /^#\s/.test(x) || /^[-*_]{3,}$/.test(x) || /^\*\*[^*]{1,160}\*\*$/.test(x);
    });
    if (soTitulo) t = t.slice(ini);
  }
  t = t.replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, '');
  t = t.replace(/^[ \t]{2,}[-*+][ \t]+/gm, '- ');
  t = t.replace(/^[*+][ \t]+/gm, '- ').replace(/^(- .+)\n\n+(?=- )/gm, '$1\n');   // um marcador só; itens sem linha em branco entre eles
  // Rótulo em negrito no começo do item ("- **Maio de 2021:** …") vira texto simples.
  t = t.replace(/^- \*\*([^*\n]{1,140})\*\*/gm, '- $1');
  // Seções em que o padrão não admite lista: os itens viram um parágrafo corrido, sem perder texto.
  const SEM_LISTA = /^##\s+(Objetivo|Justificativa|Argumentos favor[aá]veis e contr[aá]rios)\s*$/i;
  t = t.split(/^(?=## )/m).map(sec => SEM_LISTA.test(sec.split('\n', 1)[0].trim())
    ? sec.replace(/(?:^- .+(?:\n|$))+/gm, bloco => '\n' + bloco.trim().split('\n').map(l => l.replace(/^- /, '').trim()).join(' ') + '\n\n')
    : sec).join('');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

function renderMarkdown(md) {
  if (!md) return '';
  // Encurta referências longas a proposições ("Projeto de Lei nº 1234-G, de 12
  // de novembro de 2010" → "PL 1234/2010") antes de renderizar.
  md = encurtarProposicoes(md);
  md = reescoparTamanho(md);   // tamanho [[N]] sobrevive a títulos/parágrafos/listas
  // Escape básico
  let html = escapeHtml(md);
  // Um marcador de alinhamento colado antes de um título (ex.: ao justificar a
  // nota inteira) quebraria a detecção do heading e faria o "##" vazar. Títulos
  // não recebem alinhamento — removemos o marcador nesses casos.
  html = html.replace(/^[ \t]*\[\[(?:left|center|right|justify)\]\][ \t]*(?=#{1,3}\s)/gim, '');
  // Garante linha em branco após um título: sem ela, o corpo na linha seguinte
  // fica colado ao heading no mesmo bloco e não vira <p> (logo, não é alinhado).
  html = html.replace(/^(#{1,3}[ \t].+)\n(?!\n)/gm, '$1\n\n');
  // Headings
  html = html.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^#\s+(.+)$/gm, '<h1>$1</h1>');
  // Bold/italic
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  // Tamanho de fonte — marcador [[N]]…[[/]] da barra de formatação do editor
  html = html.replace(/\[\[(10\.5|12|14|16)\]\]([\s\S]*?)\[\[\/\]\]/g, '<span style="font-size:$1pt">$2</span>');
  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Listas
  html = html.replace(/(^|\n)(\s*[-*]\s+.+(?:\n\s*[-*]\s+.+)*)/g, (m, pre, bloco) => {
    const itens = bloco.split(/\n/).map(l => l.replace(/^\s*[-*]\s+/, '').trim()).filter(Boolean);
    // A lista vira bloco próprio: colada a uma linha de texto (ex.: "**Argumentos favoráveis:**" seguido dos
    // tópicos), ela ficava dentro do <p>, o que é HTML inválido e deixava uma linha em branco sobrando.
    return `${pre}${pre ? '\n' : ''}<ul>${itens.map(i => `<li>${i}</li>`).join('')}</ul>\n`;
  });
  // Quebras de parágrafo (com alinhamento por marcador [[left|center|right|justify]]
  // no início do bloco, inserido pela barra de formatação do editor).
  html = html.split(/\n{2,}/).map(b => {
    let t = b.trim();
    if (/^<(h\d|ul|ol|pre|blockquote)/.test(t)) return b;
    let style = '';
    const am = t.match(/^\[\[(left|center|right|justify)\]\]\s*/i);
    if (am) { style = ` style="text-align:${am[1].toLowerCase()}"`; t = t.slice(am[0].length); }
    return `<p${style}>${t.replace(/\n/g, '<br>')}</p>`;
  }).join('\n');
  return html;
}

async function carregarLogoDataUrl() {
  try {
    const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
      ? chrome.runtime.getURL('icons/podemos-logo.png')
      : 'icons/podemos-logo.png';
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onloadend = () => resolve(fr.result);
      fr.onerror   = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  } catch (e) {
    console.warn('Logo não carregada:', e.message);
    return null;
  }
}

// Encurta referências longas a proposições no corpo da nota — "Projeto de Lei
// nº 1234-G, de 12 de novembro de 2010" → "PL 1234/2010" — cobrindo sufixo de
// letra (-A/-G), data por extenso e a forma "nº X/AAAA". NÃO toca em "Lei nº…"
// (citações de normas vigentes ficam intactas).
function encurtarProposicoes(t) {
  if (!t) return t || '';
  const ano = '(?:\\s*[-–][A-Z]+)?\\s*(?:,?\\s*de\\s+(?:\\d{1,2}[ºo]?\\s+de\\s+[a-zà-ú]+\\s+de\\s+)?|\\/)\\s*(\\d{4})';
  const sub = (frase, sigla) => { t = t.replace(new RegExp(frase + '\\s+n?[º°o.\\s]*([\\d.]+)' + ano, 'gi'), (m, n, a) => `${sigla} ${n.replace(/\./g, '')}/${a}`); };
  sub('Projeto\\s+de\\s+Lei\\s+Complementar', 'PLP');
  sub('Projeto\\s+de\\s+Lei', 'PL');
  sub('Proposta\\s+de\\s+Emenda\\s+[àaÀA]\\s+Constitui[çc][ãa]o', 'PEC');
  sub('Projeto\\s+de\\s+Decreto\\s+Legislativo', 'PDL');
  sub('Medida\\s+Provis[óo]ria', 'MPV');
  sub('Projeto\\s+de\\s+Resolu[çc][ãa]o', 'PRC');
  return t;
}

// Remove uma seção "## <título>" inteira (até o próximo "## " ou o fim).

/**
 * CSS de impressão do Plenário — o formato da casa.
 *
 * Extraído para constante porque agora tem DOIS consumidores: a pauta
 * exportada e o Parecer de Especialista. Duplicar o bloco garantiria que os
 * dois divergissem na primeira vez que alguém ajustasse uma margem.
 *
 * O numero de pagina vem do @bottom-center, que e CSS Paged Media: quem o
 * renderiza e o paged.js, carregado antes de imprimir. O indice usa
 * target-counter, que so o paged.js resolve.
 */
const CSS_IMPRESSAO_PLENARIO = `    @page { size:A4; margin:16mm; @bottom-center { content: counter(page); font-size:9pt; color:#888; } }
    * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    body { font-family:'Segoe UI',Arial,sans-serif; color:#1a1a1a; margin:0; }
    .cab { display:flex; align-items:center; gap:16px; }
    .cab .tit { flex:1; text-align:center; }
    .cab .tit h1 { font-size:16pt; font-weight:700; color:#003c1f; margin:0; text-align:center; }
    .cab .tit p  { font-size:10pt; color:#003c1f; margin:2px 0 0; text-align:center; }
    .cab img { height:42px; }
    .cab .sp { width:42px; }
    .rule { border-bottom:2px solid #00A859; margin:6px 0 8px; }
    .meta { text-align:center; font-style:italic; font-size:9pt; color:#6b7280; margin-bottom:14px; }
    .indice { break-after:page; page-break-after:always; }
    .indice h2 { font-size:13pt; color:#003c1f; margin-bottom:4px; }
    .indice-legenda { font-size:9pt; font-style:italic; color:#555; margin:0 0 10px; }
    .indice-legenda b { font-style:normal; color:#006633; }
    .indice ul { list-style:none; margin:0; padding:0; }
    .indice li { font-size:12pt; margin-bottom:4px; }
    .indice a { display:flex; align-items:baseline; text-decoration:none; color:#003c1f; }
    .indice a .ld { flex:1 1 auto; border-bottom:1px dotted #b9c2cc; margin:0 5px; position:relative; top:-3px; }
    .indice a::after { content: target-counter(attr(href url), page); color:#444; white-space:nowrap; }
    .bloco { margin-bottom:8px; }
    .item-h { font-size:13pt; font-weight:700; color:#003c1f; border-bottom:1px solid #ccc; padding-bottom:3px; margin:18px 0 4px; page-break-after:avoid; break-after:avoid; }
    .item-meta { font-size:9pt; color:#555; margin-bottom:4px; }
    .badges { margin:2px 0 6px; font-size:9pt; }
    .responsavel { font-size:9pt; color:#444; margin:2px 0 2px; }
    .portal { font-size:9pt; margin:0 0 6px; }
    .portal a { color:#0a4a7a; text-decoration:none; font-weight:600; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; margin-right:4px; font-weight:600; }
    .badge-pode { background:#d3f5e2; color:#006633; }
    .badge-apens { background:#d8eef0; color:#02484d; }
    .badge-rel { background:#cfe8ff; color:#0a4a7a; }
    h2 { font-size:13pt; color:#003c1f; margin:14px 0 4px; page-break-after:avoid; break-after:avoid; }
    h3 { font-size:12pt; color:#155724; margin:10px 0 3px; }
    p { font-size:12pt; line-height:1.6; margin:6px 0; text-align:justify; hyphens:auto; orphans:2; widows:2; }
    ul { margin:4px 0 6px 18px; padding:0; }
    li { font-size:12pt; line-height:1.6; text-align:justify; margin:3px 0; }
    .pendente { color:#888; font-style:italic; background:#fafafa; border:1px dashed #ddd; padding:8px 10px; border-radius:4px; margin:6px 0; }
    .ft { margin-top:24px; padding-top:8px; border-top:1px solid #e5e7eb; font-size:8.5pt; color:#9ca3af; text-align:center; }
`;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
  }
  return btoa(parts.join(''));
}

// Sem prazo, uma API que trava (em vez de responder erro) deixava o card em
// "Verificando autoria..." indefinidamente (04/11/2026). 25 s e desiste; e,
// depois de um timeout dos Dados Abertos, as chamadas seguintes falham na hora
// por 60 s — senão cada etapa esperava os 25 s de novo (erro HTTP já é rápido).
let _apiCamaraForaAte = 0;
// Prazo do fetch (onde não há AbortSignal.timeout — ex.: sandbox dos testes —, sem prazo).
const _comPrazo = ms => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? { signal: AbortSignal.timeout(ms) } : {};
async function fetchJson(url) {
  const ehApi = /dadosabertos\.camara\.leg\.br/.test(url);
  if (ehApi && Date.now() < _apiCamaraForaAte) throw new Error('API de Dados Abertos da Câmara fora do ar');
  let res;
  let t0 = Date.now();
  // HTTP 429 é "devagar", não "fora do ar": a API da Câmara recusa pedidos em rajada (uma pauta de 50 itens dispara
  // centenas de uma vez). Antes, um 429 já mandava a consulta para as vias do portal, que são mais pobres — em
  // 08/12/2026 isso escondeu um apensado do Podemos. Agora espera um pouco e tenta de novo, até duas vezes.
  for (let tentativa = 0; ; tentativa++) {
    t0 = Date.now();
    try { res = await fetch(url, _comPrazo(25000)); }
    catch (e) { if (ehApi && e.name === 'TimeoutError') _apiCamaraForaAte = Date.now() + 60000; throw e; }
    if (!(ehApi && res.status === 429 && tentativa < 2)) break;
    await new Promise(ok => setTimeout(ok, 700 * (tentativa + 1) + Math.floor(Math.random() * 400)));
  }
  // 504 que demora (gateway esperando o serviço caído) também é "fora do ar";
  // 5xx rápido é falha pontual e não para as chamadas seguintes.
  if (!res.ok && ehApi && res.status >= 500 && Date.now() - t0 > 8000) _apiCamaraForaAte = Date.now() + 60000;
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
  return await res.json();
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDataHora(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function mostrarToast(msg, tipo = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast toast-${tipo}`;
  el.style.display = 'block';
  clearTimeout(mostrarToast._t);
  mostrarToast._t = setTimeout(() => { el.style.display = 'none'; }, 3500);
}
