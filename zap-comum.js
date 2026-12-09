// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// MENSAGEM DE WHATSAPP SOBRE O MÉRITO — as regras, num arquivo só, para o BOT (/zap, bot/src/zap.js) e para a
// EXTENSÃO (botão "WhatsApp" do cartão da matéria, no Plenário e nas Notas Individuais; analise.js).
//
// Pedido de 08/12/2026 (bot) e de 09/12/2026 (extensão). A mensagem é o resumo que a equipe cola no WhatsApp:
// título com 📌, linha de identificação em itálico, blocos por tema (emoji + título em negrito), tópicos curtos
// com os números e a assinatura da Assessoria. Sai SEMPRE da nota salva (a NTA, se houver; senão a nota técnica).
// Aqui fica só o que é puro, sem rede nem tela: o texto da fonte, o prompt, o acerto do formato, a conferência
// dos números (todo número da mensagem tem de existir na nota) e o carimbo que diz se a nota mudou.
// No navegador o arquivo expõe `ZapComum`; no Node, `module.exports` — o mesmo arranjo do pauta-parser.js.
(function (raiz) {
  'use strict';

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

  // NTA gerada pela extensão: o registro é estruturado, e quem o transforma em documento é a página
  // (parecer-html.js e, na versão 5, pe5-html.js). Para a mensagem vai só o CONTEÚDO que o documento mostra ao
  // leitor, como linhas "campo: valor". Ficam de fora os bastidores da geração:
  //   · no topo do registro: as chamadas à IA, a leitura e a pesquisa brutas, a coleta, a conferência, o inteiro teor;
  //   · em qualquer nível: as referências de evidência, os identificadores e os links.
  // Até 09/12/2026 a lista de exclusão valia em todos os níveis, e "texto" (o inteiro teor, no topo) derrubava também
  // o "texto" de cada parágrafo da nota; e a leitura e a pesquisa da versão 5 entravam inteiras: a NTA do
  // PL 4675/2025 dava 260 mil caracteres, acima do que cabe numa chamada, com parte do conteúdo faltando.
  const NTA_FORA_TOPO = new Set(['chamadas', 'catalogo', 'conferencia', 'apuracao', 'carimbo', 'texto', 'textoLimpo', 'textoAnalisado', 'validacao',
    'processo', 'rubrica', 'duracaoMs', 'meta', 'secoes', 'geradoEm', 'geradoPor', 'truncado', 'refeita', 'temSerie', 'versao', 'html', 'manual',
    'contraditorio', 'leitura', 'pesquisa', 'coleta', 'revisao', 'inventario', 'trechos', 'escolha', 'consumo', 'cambio', 'modelo', 'sigla',
    'materia', 'ementa', 'doc']);
  const NTA_FORA_DENTRO = new Set(['ev', 'evidencias', 'evidenciasAcrescidas', 'id', 'iso', 'leiTentada', 'prompt', 'resposta', 'truncada', 'web', 'fonteLei', 'acesso']);
  const NTA_TEXTO_DE_LEI = new Set(['vigente', 'trecho', 'trechos']);   // transcrição de lei: a mensagem cita o dispositivo, não o texto
  const NTA_ORDEM = ['ficha', 'situacao', 'tese', 'alteracoes', 'dossie', 'comparada', 'posicoes', 'jurisprudencia', 'infralegal', 'lentes', 'ressalvasValidade'];
  const foraDentro = k => NTA_FORA_DENTRO.has(k) || /url/i.test(k);
  const encurtar = (t, max = 300) => { const x = String(t).replace(/\s+/g, ' ').trim(); return x.length <= max ? x : x.slice(0, max).replace(/\s+\S*$/, '') + '…'; };
  function aplainar(v, nivel = 0, saida = [], chave = '') {
    const rec = '  '.repeat(nivel);
    if (v == null || typeof v === 'boolean') return saida;
    if (typeof v !== 'object') { const s = String(v).trim(); if (s) saida.push(rec + s); return saida; }
    if (Array.isArray(v)) {
      for (const x of v) {
        if (x == null || typeof x === 'boolean') continue;
        if (typeof x !== 'object') { saida.push(`${rec}- ${NTA_TEXTO_DE_LEI.has(chave) ? encurtar(x) : String(x).trim()}`); continue; }
        saida.push(`${rec}-`); aplainar(x, nivel + 1, saida, chave);
      }
      return saida;
    }
    for (const [k, x] of Object.entries(v)) {
      if (foraDentro(k) || x == null || typeof x === 'boolean' || x === '') continue;
      if (typeof x !== 'object') saida.push(`${rec}${k}: ${NTA_TEXTO_DE_LEI.has(k) ? encurtar(x) : String(x).trim()}`);
      else { const antes = saida.length; saida.push(`${rec}${k}:`); aplainar(x, nivel + 1, saida, k); if (saida.length === antes + 1) saida.pop(); }
    }
    return saida;
  }
  const bloco = (titulo, v) => { const l = aplainar(v, 1); return l.length ? `${titulo}\n${l.join('\n')}` : ''; };
  const identificacao = p => bloco('IDENTIFICAÇÃO', { materia: typeof p.materia === 'string' ? p.materia : '', 'texto analisado': typeof p.textoAnalisado === 'string' ? p.textoAnalisado : '', ementa: typeof p.ementa === 'string' ? p.ementa : '' });

  /** Versão 5 (pe5-html.js): o documento é `doc`, mais o quadro das alterações, a linha do tempo e o bloco do partido. */
  function textoDaNtaV5(p) {
    const D = p.doc || {}, G = p.coleta || {};
    const ordem = ['abertura', 'materia', 'debate', 'internacional', 'analise', 'caminhos'];
    const secoes = [...ordem.filter(k => k in D), ...Object.keys(D).filter(k => !ordem.includes(k))];
    return [identificacao(p),
      ...secoes.map(k => bloco(k.toUpperCase(), D[k])),
      bloco('O QUE MUDA NA LEGISLAÇÃO', (p.alteracoes || []).map(a => ({ dispositivo: a.dispositivo, 'o que o texto faz': a.muda, 'o que vale hoje': a.vigente ? encurtar(a.vigente) : a.novo ? 'não existe hoje: dispositivo novo' : '' }))),
      bloco('TRAMITAÇÃO', (G.marcos || []).map(m => [m.data, m.orgao, m.fato].filter(Boolean).join(' · '))),
      bloco('O PARTIDO E A MATÉRIA', G.partido),
    ].filter(Boolean).join('\n\n');
  }
  function textoDaNtaGerada(p) {
    if (!p || typeof p !== 'object') return '';
    if (p.doc && typeof p.doc === 'object') return textoDaNtaV5(p);
    const chaves = [...NTA_ORDEM.filter(k => k in p), ...Object.keys(p).filter(k => !NTA_ORDEM.includes(k) && !NTA_FORA_TOPO.has(k) && !foraDentro(k))];
    return [identificacao(p), ...chaves.map(k => bloco(k.toUpperCase(), p[k]))].filter(Boolean).join('\n\n');
  }

  /** O texto de um registro de /pareceres: a NTA da equipe (html) ou a da extensão (estruturada). */
  function textoDaNta(p) {
    if (!p) return '';
    return p.html ? htmlParaTexto(p.html) : textoDaNtaGerada(p);
  }

  /** O texto da nota técnica do item (/analises_pauta): o markdown, sem os marcadores do editor ([[justify]], [[ACOLHIMENTO:…]]). */
  function textoDaNotaTecnica(a) {
    if (!a) return '';
    return String(a.markdown || htmlParaTexto(a.html) || '').replace(/\[\[[^\]\n]{0,60}\]\]/g, '').replace(/[ \t]+\n/g, '\n').trim();
  }

  /**
   * Qual nota serve de fonte quando a proposição tem as duas: a NTA e a nota técnica do item.
   * Vale a MAIS RECENTE (09/12/2026, à noite). Até então a NTA valia sempre, por ser a mais completa — e a nota técnica
   * regerada com o parecer novo do relator (PL 6155/2026, PRLP nº 2) ficava de fora: o botão seguia copiando a
   * mensagem tirada da NTA anterior ao parecer. Sem data em uma das duas, ou em empate, vale a NTA.
   * nta, nota: { texto, quando (ms) } ou null. → 'nta' | 'nota' | null.
   */
  function escolherFonte(nta, nota) {
    const temNta = !!(nta && String(nta.texto || '').length > 400), temNota = !!(nota && String(nota.texto || '').length > 200);
    if (!temNta) return temNota ? 'nota' : null;
    if (!temNota) return 'nta';
    return nota.quando && nta.quando && nota.quando > nta.quando ? 'nota' : 'nta';
  }
  /** Data (ms) de uma NTA de /pareceres e de uma nota técnica de /analises_pauta; 0 quando não há. */
  const quandoNta = p => Date.parse((p && ((p.meta && p.meta.em) || p.geradoEm)) || '') || 0;
  const quandoNota = a => Date.parse((a && (a.editadoEm || a.geradoEm)) || '') || 0;

  /**
   * Carimbo da fonte: muda quando o texto da nota muda. A mensagem salva guarda o carimbo da nota de que saiu;
   * carimbo diferente = a nota foi editada ou regerada depois, e a mensagem guardada já não a representa.
   * (FNV-1a de 32 bits sobre o texto sem diferença de espaços; não é segurança, é só detecção de mudança.)
   */
  function carimboDaFonte(texto) {
    const t = String(texto || '').replace(/\s+/g, ' ').trim();
    let h = 0x811c9dc5;
    for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return `${t.length.toString(36)}-${h.toString(36)}`;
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

  /** O aviso que acompanha a mensagem quando há o que conferir (vazio = nada a avisar). */
  function textoAvisos(r) {
    const L = [];
    if (r.fora && r.fora.length) L.push(`⚠ Confira antes de enviar: ${r.fora.length === 1 ? 'este número não está' : 'estes números não estão'} na nota: ${r.fora.slice(0, 20).join(', ')}${r.fora.length > 20 ? '…' : ''}.`);
    if (r.cortada) L.push('⚠ A nota é maior do que cabe numa chamada: a mensagem considerou só o começo dela.');
    return L.join('\n');
  }

  const api = { ASSINATURA, MAX_FONTE, TAM_TELEGRAM, htmlParaTexto, textoDaNtaGerada, textoDaNta, textoDaNotaTecnica, escolherFonte, quandoNta, quandoNota, carimboDaFonte,
    montarPrompt, limparMensagem, fatiarPorBlocos, numerosFora, canonico, textoAvisos };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.ZapComum = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
