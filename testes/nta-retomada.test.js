// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// NTA que não morre em silêncio (15/12/2026).
//
// A NTA do PL 1893/2026 (Gemini 4 Carbon) parou na 14ª chamada: a redação da análise voltou inteira, mas com a
// sintaxe do JSON quebrada. O pipeline descartou a leitura, as sete pesquisas e as três redações já pagas, e o aviso
// durou 3,5 segundos depois de quase 20 minutos de geração. O que este teste trava:
//   1. o conserto mecânico do JSON (aspas e quebras de linha cruas dentro de texto, vírgula sobrando, barra solta);
//   2. o conserto por chamada (raciocínio baixo) quando o mecânico não basta; resposta truncada não é "consertada";
//   3. as chamadas sem busca pedem JSON (modo de resposta JSON do Gemini); as de busca, não;
//   4. a retomada: cada etapa cara é guardada; a geração seguinte começa da que faltou e soma o consumo anterior;
//   5. a tela: rascunho no Firebase, falha fixa na tela e registrada em /nta_falhas, botão "Retomar NTA".
// Uso: node testes/nta-retomada.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const PL = require(path.join(RAIZ, 'pe5-pipeline.js'));
const { gerarReferencia, FX } = require('./pe5-referencia.js');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

(async () => {
  console.log('== 1. conserto mecânico do JSON ==');
  {
    const J = PL.pe5ExtrairJson;
    ok(JSON.stringify(J('{"a": "o chamado "custo" do projeto", "b": [1, 2,]}')) === '{"a":"o chamado \\"custo\\" do projeto","b":[1,2]}', 'aspas retas dentro de texto e vírgula sobrando');
    ok(J('{"a": "linha 1\nlinha 2\tcom tab"}').a === 'linha 1\nlinha 2\tcom tab', 'quebra de linha e tabulação cruas dentro de texto');
    ok(J('{"a": "art. 5\\º da Lei"}').a === 'art. 5\\º da Lei', 'barra invertida solta');
    ok(J('{"a": "diz \"sem remuneração\", que foi", "c": true}').a === 'diz "sem remuneração", que foi', 'aspa seguida de vírgula e texto: é aspa do texto, não fim');
    ok(J('```json\n{"analise": {"t": "A Lei diz: "sem remuneração"."},}\n```').analise.t === 'A Lei diz: "sem remuneração".', 'cerca de código e vírgula antes de "}"');
    ok(J('{"a": "texto cortado no meio') === null && J('isto não é JSON') === null, 'o que não tem conserto continua null (truncado, prosa)');
    ok(JSON.stringify(J('{"a":"já válido","b":[{"c":"\\"ok\\""}]}')) === '{"a":"já válido","b":[{"c":"\\"ok\\""}]}', 'JSON válido passa intacto');
  }

  console.log('\n== 2 e 3. conserto por chamada; JSON pedido só sem busca ==');
  const R2 = JSON.parse(fs.readFileSync(path.join(FX, 'resposta-redacao-2.json'), 'utf8'));
  // a análise quebrada como o Gemini a devolveu: inteira, mas com um texto aberto que nada fecha (o conserto mecânico não resolve)
  const quebrada = JSON.stringify(R2).replace(/^\{/, '{"nota": "sem fechar, ');
  {
    const vistos = [];
    const { p } = await gerarReferencia({ onChamada: c => vistos.push(c), respostas: { 'redacao-2': quebrada, 'redacao-2-reparo': JSON.stringify(R2), 'redacao-2b': JSON.stringify(R2) } });
    const nomes = vistos.map(c => c.etapa);
    ok(!p.erro && p.doc && p.doc.analise && Object.keys(p.doc.analise).length > 0, `a análise com o JSON quebrado é consertada e a NTA sai (antes: "Não consegui interpretar a redação da análise.")${p.erro ? ' — ' + p.erro : ''}`);
    ok(nomes.includes('redacao-2-reparo') && vistos.find(c => c.etapa === 'redacao-2-reparo').pensar === 'baixo', 'o conserto é uma chamada de raciocínio baixo, registrada no consumo');
    ok(p.chamadas.some(c => c.nome === 'redacao-2-reparo'), 'a chamada de conserto entra na tabela de consumo');
    ok(vistos.filter(c => !c.web).every(c => c.json === true) && vistos.filter(c => c.web).every(c => c.json === false), 'as chamadas sem busca pedem JSON; as com busca, não (o Gemini não aceita o modo JSON com google_search)');
  }
  {
    const vistos = [];
    const { p } = await gerarReferencia({ onChamada: c => vistos.push(c.etapa), respostas: { 'redacao-2': quebrada } });
    ok(p.erro === 'Não consegui interpretar a redação da análise.' && p.etapa === 'redacao-2', 'sem conserto possível: o erro diz qual etapa caiu');
  }
  {
    const vistos = [];
    const io = { chamarModelo: null };
    const { ioDeReferencia, ctxDeReferencia } = require('./pe5-referencia.js');
    const r = ioDeReferencia({ onChamada: c => vistos.push(c.etapa) });
    const base = r.io.chamarModelo;
    io.chamarModelo = async a => (a.etapa === 'redacao-2' ? { text: '{"analise": {"x": "cortado', truncated: true, usage: { saida: 60000, raciocinio: 50000 } } : base(a));
    const p = await PL.gerarParecerPE5(ctxDeReferencia(), { ...r.io, ...io });
    ok(/veio truncada/.test(p.erro || '') && !vistos.includes('redacao-2-reparo'), 'resposta truncada não vai para o conserto: falta conteúdo, não sintaxe');
  }

  console.log('\n== 4. retomada ==');
  {
    const guardado = {}; let chamadasGuardadas = [];
    const salvarEtapa = async (nome, dados, chamadas) => { guardado[nome] = JSON.parse(JSON.stringify(dados)); chamadasGuardadas = JSON.parse(JSON.stringify(chamadas)); };
    const v1 = [];
    const a = await gerarReferencia({ onChamada: c => v1.push(c.etapa), respostas: { 'redacao-2': quebrada, 'redacao-2b': JSON.stringify(R2) }, io: { salvarEtapa } });
    ok(a.p.erro && ['leitura', 'pesquisa', 'redacao-1', 'redacao-1b', 'redacao-1c'].every(k => k in guardado) && !('redacao-2' in guardado), `a 1ª geração cai na análise; ficam guardadas a leitura, as pesquisas e as três primeiras redações (${Object.keys(guardado).join(', ')})`);
    const v2 = [];
    const b = await gerarReferencia({ onChamada: c => v2.push(c.etapa), ctx: { retomada: { ...guardado, chamadas: chamadasGuardadas } } });
    ok(!b.p.erro, `a retomada termina a NTA${b.p.erro ? ' — ' + b.p.erro : ''}`);
    ok(!v2.some(e => /^(leitura|pesquisa|redacao-1)/.test(e)) && v2.includes('redacao-2') && v2.includes('redacao-2b') && v2.includes('revisao'), `a retomada não paga de novo a leitura, as pesquisas nem as três primeiras redações (chamou: ${v2.join(', ')})`);
    ok(b.p.consumo.retomadas.join() === 'leitura,pesquisa,redacao-1,redacao-1b,redacao-1c' && b.p.consumo.anteriores === chamadasGuardadas.length && b.p.chamadas.filter(c => c.anterior).length === chamadasGuardadas.length,
      'o consumo soma as chamadas da tentativa anterior, marcadas, e diz quais etapas foram retomadas');
    const ref = await gerarReferencia({});
    ok(JSON.stringify(b.p.doc) === JSON.stringify(ref.p.doc), 'a NTA retomada é igual à gerada de uma vez');
    const c = await gerarReferencia({ io: { salvarEtapa: async () => { throw new Error('HTTP 500'); } } });
    ok(!c.p.erro, 'banco fora do ar: a geração segue (só não poderá ser retomada)');
  }

  console.log('\n== 4b. retomada no meio da pesquisa (16/12/2026) ==');
  {
    const { ioDeReferencia, ctxDeReferencia } = require('./pe5-referencia.js');
    const guardado = {}; let chamadasGuardadas = [];
    const salvarEtapa = async (nome, dados, chamadas) => { guardado[nome] = JSON.parse(JSON.stringify(dados)); chamadasGuardadas = JSON.parse(JSON.stringify(chamadas)); };
    const r = ioDeReferencia({});
    const base = r.io.chamarModelo;
    // a busca do histórico no Congresso não volta nunca (aba fechada, extensão recarregada): a geração morre ali
    const chamarModelo = a => (a.etapa === 'pesquisa-congresso' ? new Promise(() => {}) : base(a));
    PL.gerarParecerPE5(ctxDeReferencia(), { ...r.io, chamarModelo, salvarEtapa });
    const prontas = ['pesquisa-pistas', 'pesquisa-internacional', 'pesquisa-contexto', 'pesquisa-debate'];
    for (let i = 0; i < 200 && !prontas.every(k => k in guardado); i++) await new Promise(res => setTimeout(res, 25));
    const subs = Object.keys(guardado).filter(k => /^pesquisa-/.test(k));
    ok(prontas.every(k => k in guardado) && !('pesquisa' in guardado) && !('pesquisa-congresso' in guardado),
      `cada requisição da pesquisa fica guardada assim que volta, mesmo com a pesquisa inteira por terminar (${subs.join(', ')})`);
    ok(Object.values(guardado).every(v => !('avisosPaginas' in v) || Array.isArray(v.avisosPaginas)) && !JSON.stringify(guardado['pesquisa-internacional']).includes('"falhou"'), 'a busca guardada é a resposta já limpa (com os avisos de leitura de página)');
    const v2 = [];
    const b = await gerarReferencia({ onChamada: c => v2.push(c.etapa), ctx: { retomada: { ...guardado, chamadas: chamadasGuardadas } } });
    ok(!b.p.erro, `a retomada termina a NTA${b.p.erro ? ' — ' + b.p.erro : ''}`);
    ok(v2.includes('pesquisa-congresso') && !v2.some(e => e === 'leitura' || subs.includes(e)), `a retomada só refaz a busca que não voltou (chamou: ${v2.filter(e => /^pesquisa|^leitura/.test(e)).join(', ')})`);
    const ref = await gerarReferencia({});
    ok(JSON.stringify(b.p.doc) === JSON.stringify(ref.p.doc), 'a NTA retomada no meio da pesquisa é igual à gerada de uma vez');
    ok(b.p.consumo.retomadas.includes('pesquisa-pistas') && b.p.consumo.retomadas.includes('pesquisa-internacional'), 'o consumo diz quais requisições foram retomadas');
  }

  console.log('\n== 4c. busca que FALHOU não é guardada como pesquisa pronta (22/12/2026) ==');
  {
    const { ioDeReferencia, ctxDeReferencia } = require('./pe5-referencia.js');
    const rodar = async cai => {
      const g = {}; let ch = [];
      const salvarEtapa = async (n, d, c) => { g[n] = JSON.parse(JSON.stringify(d)); ch = JSON.parse(JSON.stringify(c)); };
      const r = ioDeReferencia({}), base = r.io.chamarModelo;
      let erro = ''; try { const p = await PL.gerarParecerPE5(ctxDeReferencia(), { ...r.io, salvarEtapa, chamarModelo: a => (cai(a.etapa) ? Promise.reject(new Error('HTTP 429 cota esgotada')) : base(a)) }); erro = p.erro || ''; } catch (e) { erro = e.message; }
      const v = []; const b = await gerarReferencia({ onChamada: c => v.push(c.etapa), ctx: { retomada: { ...g, chamadas: ch } } });
      return { g, erro, v, p: b.p };
    };
    const ref = await gerarReferencia({});
    const a = await rodar(e => /^pesquisa(?!-pistas)|^redacao/.test(e));
    ok(/429/.test(a.erro) && !('pesquisa' in a.g) && 'leitura' in a.g, `a cota acabou nas buscas: a pesquisa vazia não fica guardada (guardado: ${Object.keys(a.g).join(', ')})`);
    ok(!a.v.includes('leitura') && a.v.includes('pesquisa-internacional') && JSON.stringify(a.p.doc) === JSON.stringify(ref.p.doc) && a.p.pesquisa.debate.atores.length === ref.p.pesquisa.debate.atores.length, 'a retomada refaz as buscas, não a leitura, e a nota sai com os atores e os países');
    const b = await rodar(e => e === 'pesquisa-internacional' || /^redacao/.test(e));
    ok(!('pesquisa' in b.g) && 'pesquisa-contexto' in b.g && b.v.includes('pesquisa-internacional') && !b.v.includes('pesquisa-contexto'), 'caiu uma busca só: a retomada refaz essa e reaproveita as outras');
    ok(!JSON.stringify([a.p, b.p, a.g, b.g]).includes('_incompleta'), 'a marca interna não vai para a nota nem para o rascunho');
  }

  console.log('\n== 5. a tela ==');
  {
    const tela = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
    ok(/salvarEtapa: \(nome, dados, chamadas\) => \{\n\s+const vez = filaRascunho\.then/.test(tela) && /filaRascunho = vez\.catch/.test(tela), 'as gravações do rascunho vão em fila (as buscas terminam em paralelo; a lista de chamadas não volta atrás)');
    ok(/\[`etapas\/\$\{nome\}`\]: JSON\.stringify\(dados\)/.test(tela), 'cada etapa vai para /nta_rascunhos como texto JSON (o banco apaga listas vazias e recusa certas chaves)');
    ok(/if \(rasc && rasc\.meta\.assinatura !== assinatura\)/.test(tela) && /OK: retomar de onde parou/.test(tela), 'retomada só com os mesmos documentos, e perguntando');
    ok(/if \(p\.erro\) \{ pPipeline = p; throw/.test(tela) && /mostrarFalhaNta\(`A NTA de/.test(tela) && /fetch\(NTA_FALHAS_PATH, \{ method: 'POST'/.test(tela), 'a falha fica na tela até ser fechada e vai para /nta_falhas (antes: aviso de 3,5 s e nada gravado)');
    ok(/if \(salvoNoFirebase\) await apagarRascunhoNta\(destino\.chave\)/.test(tela) && /rotularBotaoNta\(it, interrompida, card\)/.test(tela) && /'↻ Retomar NTA'/.test(tela), 'NTA gravada apaga o rascunho; geração interrompida deixa o botão em "Retomar NTA"');
    // nomes das etapas e varredura dos rascunhos abandonados
    const N = new Function('fetch', `const FIREBASE_URL = 'https://fb';\n${tela.match(/const NOMES_ETAPA_NTA = [^\n]+/)[0]}\n${tela.match(/\/\/ Requisições da pesquisa guardadas[\s\S]*?\n\/\*\* Os documentos da geração/)[0].replace(/\/\*\* Os documentos da geração$/, '')}\nreturn { nomeEtapaNta, listaEtapasNta, limparRascunhosNtaAntigos };`);
    const apagados = [];
    const agora = Date.parse('2026-12-16T12:00:00Z');
    const metas = { 'a__PL-1-2026': '2026-12-15T10:00:00Z', 'b__PL-2-2026': '2026-12-01T10:00:00Z', 'c__PL-3-2026': null };
    const F = N(async (u, o) => {
      if (o && o.method === 'DELETE') { apagados.push(decodeURIComponent(u)); return { ok: true }; }
      if (/nta_rascunhos\.json\?shallow=true$/.test(u)) return { ok: true, json: async () => Object.fromEntries(Object.keys(metas).map(k => [k, true])) };
      const k = decodeURIComponent(u.match(/nta_rascunhos\/(.+)\/meta\/em\.json$/)[1]);
      return { ok: true, json: async () => metas[k] };
    });
    ok(F.nomeEtapaNta('pesquisa-debate-economia') === 'busca do debate (economia)' && F.nomeEtapaNta('pesquisa-complementar-2') === '2ª rodada complementar da pesquisa' && F.nomeEtapaNta('redacao-2') === 'redação da análise', 'nomes por extenso das requisições da pesquisa');
    ok(F.listaEtapasNta(['leitura', 'pesquisa-pistas', 'pesquisa']) === 'leitura dos documentos, pesquisas na internet' && F.listaEtapasNta(['leitura', 'pesquisa-pistas']) === 'leitura dos documentos, pistas de pesquisa', 'com a pesquisa inteira guardada, as requisições dela não se repetem na lista');
    const n = await F.limparRascunhosNtaAntigos(agora);
    ok(n === 1 && apagados.length === 1 && /b__PL-2-2026/.test(apagados[0]), `rascunho abandonado há mais de 7 dias sai do banco; o recente e o sem data ficam (apagados: ${apagados.join(', ')})`);
    await F.limparRascunhosNtaAntigos(agora);
    ok(apagados.length === 1, 'a varredura roda uma vez por sessão');
    ok(/limparRascunhosNtaAntigos\(\);   \/\/ em segundo plano/.test(tela), 'a varredura começa junto com a NTA, sem segurá-la');
    ok(!/apiKey/.test((tela.match(/const falha = \{[^\n]*\n[^\n]*/) || [''])[0]), 'o registro da falha não leva a chave de API');
    // mostrarFalhaNta numa página mínima
    const { parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
    const { document } = parseHTML('<!doctype html><html><body></body></html>');
    const fonte = tela.match(/function mostrarFalhaNta[\s\S]*?\n}\n/)[0];
    const ctx = { document }; vm.createContext(ctx); vm.runInContext(fonte, ctx);
    vm.runInContext('mostrarFalhaNta("A NTA de PL 1893/2026 não foi gerada.\\nParou em: redação da análise.")', ctx);
    const el = document.getElementById('an-nta-falha');
    ok(el && /PL 1893\/2026/.test(el.textContent) && el.querySelector('button'), 'o aviso fixo aparece, com botão de fechar');
  }

  console.log('\n== 6. o Gemini recebe o modo JSON ==');
  {
    const corpos = [];
    const ctx = { console: { log() {}, warn() {} }, setTimeout, clearTimeout, AbortController, TextDecoder, TextEncoder, btoa: s => Buffer.from(s, 'binary').toString('base64'), document: { getElementById: () => null }, window: {},
      fetch: async (u, i) => { corpos.push(JSON.parse(i.body)); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] }, finishReason: 'STOP' }], usageMetadata: {} }), text: async () => '{}' }; } };
    ctx.globalThis = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(RAIZ, 'ia-comum.js'), 'utf8'), ctx);
    await vm.runInContext("chamarIA({ provedorId: 'gemini', apiKey: 'k', modelo: 'gemini-4-carbon', prompt: 'p', opcoes: { json: true, pensar: 'baixo' } })", ctx);
    await vm.runInContext("chamarIA({ provedorId: 'gemini', apiKey: 'k', modelo: 'gemini-4-carbon', prompt: 'p', web: true, opcoes: { json: true, pensar: 'medio' } })", ctx);
    await vm.runInContext("chamarIA({ provedorId: 'gemini', apiKey: 'k', modelo: 'gemini-4-carbon', prompt: 'p' })", ctx);
    ok(corpos[0].generationConfig.responseMimeType === 'application/json', 'sem busca: responseMimeType application/json');
    ok(!corpos[1].generationConfig.responseMimeType && corpos[1].tools, 'com busca: sem o modo JSON');
    ok(!corpos[2].generationConfig.responseMimeType, 'as outras chamadas (sem `json`) não mudam');
  }

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
