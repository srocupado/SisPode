// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: redação da Nota Técnica de Medida Provisória pela IA (bot/src/mp-nota.js).
//
// A nota é redigida na chave de quem pede, em duas fases — pesquisa de contexto na web (melhor esforço) e
// redação ESTRUTURADA em JSON validado pelo provedor — com uma REDE: se a estruturada não sai, a redação é
// refeita no formato clássico de cinco parágrafos, e quem chama fica sabendo qual formato saiu.
//
// Sem rede: o `fetch` é dublado e o teste confere o corpo REAL de cada pedido (os três provedores).
// O que NÃO está coberto aqui: a resposta de um modelo de verdade (não há chave de API nos testes).
// Uso: node testes/bot-mp-nota.test.js
const path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { gerarNota, filtrarMetaProcesso, notaServe, esquemaEstrito, esquemaGemini, mensagemDoUsuario, _teste } = require(path.join(RAIZ, 'bot', 'src', 'mp-nota.js'));
const { SISTEMA, SISTEMA_CLASSICO, ESQUEMA, ESQUEMA_CLASSICO } = require(path.join(RAIZ, 'bot', 'src', 'mp-prompt.js'));

const MP = { numero: '1404', ano: 2026, dataPublicacao: '2026-12-04', edicao: 'Normal', ementa: 'Linhas de financiamento ao setor aéreo.',
  url: 'https://www.planalto.gov.br/x', texto: 'MEDIDA PROVISÓRIA Nº 1.404\nArt. 1º ...' };
const CLASSICA = { ementa: 'e', p1_contexto: 'c', p2_dispositivos: 'd', p3_continuacao: '', p4_sintese: '', p5_fechamento: '' };
const ESTRUTURADA = { ementa: 'e', sintese: 's', p1_contexto: 'c',
  eixos: [{ eixo: 'Crédito', dispositivo: 'art. 2º', conteudo: 'x' }], pontos_atencao: [{ titulo: 'Risco', texto: 'y' }],
  secoes: [{ titulo: 'Linha', dispositivos: 'art. 2º', abertura: 'a', quadro: [{ aspecto: 'Teto', onde: '§ 1º', regra: 'r' }], fecho: '' }] };

const resp = (status, corpo) => ({ ok: status >= 200 && status < 300, status, json: async () => corpo });
// Provedor de mentira: `respostas` na ordem dos pedidos; cada uma é [status, corpo], Error (rede) ou função(corpoDoPedido).
function provedor(respostas) {
  const pedidos = [];
  const fetchImpl = async (url, init) => {
    const corpo = JSON.parse(init.body);
    pedidos.push({ url, headers: init.headers, corpo });
    let r = respostas.shift();
    if (typeof r === 'function') r = r(corpo);
    if (r === undefined) throw new Error('pedido além do esperado: ' + url);
    if (r instanceof Error) throw r;
    return resp(r[0], r[1]);
  };
  return { pedidos, fetchImpl };
}
const avisos = [];
const base = p => ({ fetchImpl: p.fetchImpl, esperar: async () => {}, log: m => avisos.push(m) });
const gem = txt => [200, { candidates: [{ content: { parts: [{ thought: true, text: 'pensando' }, { text: txt }] }, finishReason: 'STOP' }] }];
const claudeTool = nota => [200, { content: [{ type: 'tool_use', name: 'nota_tecnica', input: nota }], stop_reason: 'tool_use' }];
const claudeTxt = (txt, stop = 'end_turn') => [200, { content: [{ type: 'text', text: txt }], stop_reason: stop }];
const objetos = function* (s) { if (s.type === 'object') { yield s; for (const v of Object.values(s.properties)) yield* objetos(v); } else if (s.type === 'array') yield* objetos(s.items); };

(async () => {
  console.log('== 1. prompt e esquemas ==');
  ok(SISTEMA.includes('REGRA DE IMPACTO') && SISTEMA.includes('ESTRUTURA DA NOTA') && SISTEMA.includes('COESÃO') && SISTEMA.includes('Sujeito sempre explícito') &&
     SISTEMA.includes('ASSIM NÃO') && SISTEMA.includes('SÉRIE DE MPs 2026'), 'prompt da nota estruturada: regra de impacto, estrutura, regra de coesão (com exemplos) e a série de MPs');
  ok(SISTEMA_CLASSICO.includes('ESTRUTURA (5 parágrafos)') && SISTEMA_CLASSICO.includes('REGRA DE IMPACTO') && !SISTEMA_CLASSICO.includes('ESTRUTURA DA NOTA'), 'prompt clássico: os cinco parágrafos');
  const est = esquemaEstrito(ESQUEMA);
  ok([...objetos(est)].length === 6 && [...objetos(est)].every(o => o.additionalProperties === false && o.required.join() === Object.keys(o.properties).join()),
    'esquema estrito: additionalProperties=false e todos os campos obrigatórios em CADA nível (raiz, eixos, pontos, atos, seção, linha de quadro)');
  const g = esquemaGemini(ESQUEMA);
  ok(g.type === 'OBJECT' && g.propertyOrdering.join() === Object.keys(ESQUEMA.properties).join() && g.properties.secoes.type === 'ARRAY' &&
     g.properties.secoes.items.properties.quadro.items.propertyOrdering.join() === 'aspecto,onde,regra' && g.properties.regulamentacao.items.type === 'STRING' &&
     g.required.join() === ESQUEMA.required.join(), 'esquema do Gemini: aninhado, com a ordem dos campos (sem ela a API devolve em ordem alfabética)');
  const u = mensagemDoUsuario(MP, 'dossiê X', false);
  ok(u.startsWith('MP nº 1404/2026 — Edição Normal do DOU de 2026-12-04\n') && u.includes('dossiê X') && u.includes('=== TEXTO INTEGRAL DA MP ===\nMEDIDA PROVISÓRIA Nº 1.404') &&
     u.endsWith('preenchendo cada parte da estrutura da nota.') && mensagemDoUsuario(MP, '', true).endsWith('estrutura de 5 parágrafos.') &&
     mensagemDoUsuario(MP, '', false).includes('pesquisa web indisponível'), 'mensagem do usuário: identificação, dossiê, texto integral e o pedido de cada formato');
  const longo = mensagemDoUsuario({ ...MP, texto: 'x'.repeat(_teste.MAX_TEXTO_PROMPT + 50) }, '', false);
  ok(longo.includes('texto cortado por tamanho') && !longo.includes('x'.repeat(_teste.MAX_TEXTO_PROMPT + 1)), 'MP muito longa: o texto é cortado e a IA é avisada');

  console.log('\n== 2. Gemini ==');
  let p = provedor([gem('• contexto com fonte'), gem(JSON.stringify(ESTRUTURADA))]);
  let r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k-gem', modelo: 'gemini-x' }, base(p));
  ok(r.formato === 'estruturada' && r.pesquisa === true && JSON.stringify(r.nota) === JSON.stringify(ESTRUTURADA) && r.erros.length === 0, 'pesquisa + nota estruturada');
  const [pq, rd] = p.pedidos;
  ok(pq.url.endsWith('/v1beta/models/gemini-x:generateContent') && pq.headers['x-goog-api-key'] === 'k-gem' && JSON.stringify(pq.corpo.tools) === '[{"google_search":{}}]' &&
     pq.corpo.contents[0].parts[0].text.includes('Medida Provisória nº 1404/2026'), 'pesquisa: busca do Google ligada, na chave e no modelo do usuário');
  ok(rd.corpo.systemInstruction.parts[0].text === SISTEMA && rd.corpo.generationConfig.responseMimeType === 'application/json' &&
     rd.corpo.generationConfig.responseSchema.properties.secoes.type === 'ARRAY' && rd.corpo.generationConfig.thinkingConfig.thinkingLevel === 'minimal' &&
     rd.corpo.contents[0].parts[0].text.includes('• contexto com fonte') && !rd.corpo.tools, 'redação: prompt da nota estruturada, JSON com o esquema aninhado, raciocínio mínimo, dossiê no pedido');
  p = provedor([gem(''), [400, { error: { message: 'Thinking level MINIMAL is not supported for this model' } }], [400, { error: { message: 'thinking_level low unsupported' } }], gem(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, base(p));
  ok(r.formato === 'estruturada' && r.pesquisa === false && p.pedidos.slice(1).map(x => x.corpo.generationConfig.thinkingConfig?.thinkingLevel).join() === 'minimal,low,',
    'modelo que recusa o nível de raciocínio: desce para "low" e depois para o padrão, sem derrubar a nota');
  p = provedor([gem('d'), gem('{"ementa": "e", "sintese": "cortou aq'), gem(JSON.stringify(CLASSICA))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, base(p));
  ok(r.formato === 'classica' && r.nota.p2_dispositivos === 'd' && p.pedidos.length === 3 && p.pedidos[2].corpo.systemInstruction.parts[0].text === SISTEMA_CLASSICO &&
     Object.keys(p.pedidos[2].corpo.generationConfig.responseSchema.properties).join() === Object.keys(ESQUEMA_CLASSICO.properties).join() &&
     p.pedidos[2].corpo.contents[0].parts[0].text.endsWith('estrutura de 5 parágrafos.'), 'JSON cortado na estruturada → REDE: refaz no formato clássico, sem refazer a pesquisa');
  p = provedor([[400, { error: { message: 'model gemini-velho is no longer available to new users' } }], gem(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k', modelo: 'gemini-velho' }, { ...base(p), pesquisar: false });
  ok(r.formato === 'estruturada' && p.pedidos.length === 2 && p.pedidos[0].url.includes('gemini-velho') && p.pedidos[1].url.includes('gemini-3.1-flash-lite'),
    'modelo aposentado pelo Google: refaz no modelo padrão');

  console.log('\n== 3. Claude ==');
  p = provedor([claudeTxt('• contexto'), claudeTool(ESTRUTURADA)]);
  r = await gerarNota(MP, { provedor: 'anthropic', apiKey: 'sk-ant', modelo: 'claude-sonnet-5' }, base(p));
  ok(r.formato === 'estruturada' && r.pesquisa && p.pedidos.every(x => x.url.endsWith('/v1/messages') && x.headers['x-api-key'] === 'sk-ant' && x.headers['anthropic-version']), 'pesquisa + nota pela ferramenta forçada');
  ok(JSON.stringify(p.pedidos[0].corpo.tools) === '[{"type":"web_search_20260209","name":"web_search","max_uses":2}]' && p.pedidos[0].corpo.max_tokens >= 4096, 'pesquisa: busca na web com teto de 2 usos');
  ok(JSON.stringify(p.pedidos[1].corpo.tool_choice) === '{"type":"tool","name":"nota_tecnica"}' && p.pedidos[1].corpo.tools[0].input_schema.properties.secoes &&
     p.pedidos[1].corpo.system[0].text === SISTEMA && p.pedidos[1].corpo.system[0].cache_control && p.pedidos[1].corpo.max_tokens === 16384, 'redação: ferramenta com o esquema da nota estruturada');
  ok(_teste.claudeAdaptativo('claude-opus-5-5') && _teste.claudeAdaptativo('claude-fable-5-2') && _teste.claudeAdaptativo('claude-sonnet-4-6') && !_teste.claudeAdaptativo('claude-haiku-4-5') && !_teste.claudeAdaptativo('claude-3-7-sonnet-x'),
    'versão da busca: a nova nos modelos de raciocínio adaptativo (4.6 em diante), a anterior nos demais');
  p = provedor([claudeTxt('d'), [400, { error: { type: 'invalid_request_error', message: 'tool_choice: type "tool" and "any" are not supported for this model.' } }], claudeTxt(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'anthropic', apiKey: 'k', modelo: 'claude-opus-5-5' }, base(p));
  const jsonPed = p.pedidos[2].corpo;
  ok(r.formato === 'estruturada' && !jsonPed.tools && !jsonPed.tool_choice && jsonPed.output_config.format.type === 'json_schema' &&
     jsonPed.output_config.format.schema.additionalProperties === false && jsonPed.output_config.format.schema.required.length === Object.keys(ESQUEMA.properties).length,
    'modelo que recusa ferramenta forçada (Opus 5.5, Fable): a mesma nota por JSON estruturado, esquema estrito');
  p = provedor([claudeTxt('d'), claudeTxt('não consegui'), claudeTool(CLASSICA)]);
  r = await gerarNota(MP, { provedor: 'anthropic', apiKey: 'k' }, base(p));
  ok(r.formato === 'classica' && p.pedidos.length === 3 && p.pedidos[2].corpo.tools[0].input_schema.properties.p2_dispositivos && !p.pedidos[2].corpo.tools[0].input_schema.properties.secoes,
    'resposta sem nota → REDE: formato clássico');
  p = provedor([claudeTxt('d'), [529, { error: { message: 'Overloaded' } }], claudeTool(ESTRUTURADA)]);
  r = await gerarNota(MP, { provedor: 'anthropic', apiKey: 'k' }, base(p));
  ok(r.formato === 'estruturada' && p.pedidos.length === 3 && p.pedidos[2].corpo.tools[0].input_schema.properties.secoes, 'sobrecarga passageira (529): repete o MESMO pedido antes de cair na rede');
  p = provedor([[401, { error: { message: 'invalid x-api-key' } }], [401, { error: { message: 'invalid x-api-key' } }]]);
  r = await gerarNota(MP, { provedor: 'anthropic', apiKey: 'errada' }, base(p));
  ok(r.nota === null && r.formato === null && p.pedidos.length === 2 && /invalid x-api-key/.test(r.erros[0]), 'chave recusada: não insiste no formato clássico (falharia igual) e devolve o motivo');

  console.log('\n== 4. OpenAI ==');
  const oai = txt => [200, { output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: txt }] }] }];
  p = provedor([oai('• contexto'), oai(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'openai', apiKey: 'sk-o', modelo: 'gpt-x' }, base(p));
  const fo = p.pedidos[1].corpo;
  ok(r.formato === 'estruturada' && p.pedidos.every(x => x.url.endsWith('/v1/responses') && x.headers.Authorization === 'Bearer sk-o') && JSON.stringify(p.pedidos[0].corpo.tools) === '[{"type":"web_search"}]' &&
     fo.instructions === SISTEMA && fo.text.format.type === 'json_schema' && fo.text.format.strict === true && fo.text.format.schema.additionalProperties === false && fo.model === 'gpt-x' && fo.temperature === undefined,
    'pesquisa com busca na web + nota por JSON estruturado estrito (sem "temperature", que modelo de raciocínio recusa)');

  console.log('\n== 5. o que não pode derrubar a nota ==');
  p = provedor([new Error('ECONNRESET'), new Error('ECONNRESET'), gem(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, base(p));
  ok(r.formato === 'estruturada' && r.pesquisa === false, 'pesquisa fora do ar: a nota sai só com o texto da MP (e `pesquisa` diz que não houve)');
  p = provedor([gem('d'), [500, {}], [500, {}], [500, {}], [500, {}]]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, base(p));
  ok(r.nota === null && r.formato === null && r.erros.length === 2 && /estruturada: /.test(r.erros[0]) && /clássica: /.test(r.erros[1]), 'nenhuma das duas redações sai: nota nula, com os dois motivos (o Word sai só com prazos e ementa)');
  p = provedor([gem(JSON.stringify(ESTRUTURADA))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, { ...base(p), pesquisar: false });
  ok(r.formato === 'estruturada' && p.pedidos.length === 1, 'pesquisa desligada por quem chama: uma chamada só');
  const fases = [];
  p = provedor([gem('d'), gem('{}'), gem(JSON.stringify(CLASSICA))]);
  await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, { ...base(p), onFase: f => fases.push(f) });
  ok(fases.join() === 'pesquisa,redacao,classica', 'as fases são informadas a quem chama (para a mensagem de andamento)');
  let erro = null;
  try { await gerarNota(MP, { provedor: 'outro', apiKey: 'k' }, {}); } catch (e) { erro = e; }
  ok(erro && /desconhecido/.test(erro.message), 'provedor desconhecido: erro claro');
  ok(notaServe(ESTRUTURADA) && notaServe(CLASSICA) && notaServe({ secoes: [{ titulo: 'x' }] }) && !notaServe({ ementa: 'e', p1_contexto: 'só objetivos' }) &&
     !notaServe({}) && !notaServe(null) && !notaServe('x') && !notaServe({ secoes: [{ titulo: 'x' }] }, { classico: true }), 'o que conta como nota aproveitável em cada formato');

  console.log('\n== 6. a nota não fala do processo de pesquisa ==');
  const meta = 'Não há cobertura jornalística sobre o tema até o momento.';
  const suja = { ementa: 'Ementa oficial que cita o dossiê do processo.', sintese: 'Abre crédito extraordinário.',
    p1_contexto: 'Primeiro parágrafo limpo.\n\nSegundo parágrafo limpo. ' + meta,
    eixos: [{ eixo: 'Crédito', dispositivo: 'art. 1º', conteudo: 'Abre crédito de R$ 10.000.000.000,00. ' + meta }],
    secoes: [{ titulo: 'Crédito', dispositivos: 'art. 1º', abertura: 'O art. 1º reforça a política setorial de preços, sem que o dossiê disponibilize dados quantitativos.',
      quadro: [{ aspecto: 'Fonte', onde: 'Anexo', regra: 'Superávit financeiro. O dossiê não informa o órgão.' }], fecho: '' }],
    regulamentacao: ['portaria do MME;', 'As fontes consultadas não indicam outro ato.'] };
  const log = [];
  const limpa = filtrarMetaProcesso(suja, m => log.push(m));
  const semEmenta = JSON.stringify({ ...limpa, ementa: '' });
  ok(!/dossi[êe]|cobertura|fontes consultadas/i.test(semEmenta), 'dossiê, cobertura e fontes consultadas saem de todos os campos, inclusive linha de quadro e lista');
  ok(limpa.p1_contexto === 'Primeiro parágrafo limpo.\n\nSegundo parágrafo limpo.' && limpa.eixos[0].conteudo === 'Abre crédito de R$ 10.000.000.000,00.' &&
     limpa.secoes[0].quadro[0].regra === 'Superávit financeiro.' && limpa.regulamentacao[0] === 'portaria do MME;', 'o conteúdo fica, e a quebra de parágrafo não se perde');
  ok(limpa.secoes[0].abertura === 'O art. 1º reforça a política setorial de preços.', 'frase com começo legítimo: corta só a oração que fala do dossiê');
  ok(limpa.ementa === suja.ementa && suja.p1_contexto.includes(meta), 'a ementa (texto oficial) não passa pelo filtro, e a nota original não é alterada');
  ok(log.length === 1 && /p1_contexto/.test(log[0]) && /secoes\.quadro\.regra/.test(log[0]), 'o que foi aparado fica registrado');
  p = provedor([gem(JSON.stringify(suja))]);
  r = await gerarNota(MP, { provedor: 'gemini', apiKey: 'k' }, { ...base(p), pesquisar: false });
  ok(!/dossi/i.test(JSON.stringify({ ...r.nota, ementa: '' })), 'o filtro é aplicado na nota que sai do gerador');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
