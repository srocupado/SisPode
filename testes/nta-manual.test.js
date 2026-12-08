// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// NTA elaborada à mão pela equipe (08/12/2026, PL 6155/2026): o registro em /pareceres traz o documento pronto
// em `html` e `manual: true`. O botão "Abrir NTA" abre esse documento como está; não há relatório de conferência,
// e o botão dele some. As NTAs geradas por IA seguem o caminho de sempre.
// 08/12/2026 (5.0.12): (1) gerar pela extensão no lugar em que há NTA manual pergunta antes e guarda cópia;
// (2) o documento é limpo antes de ser exibido; (3) o roteiro ferramentas/nta-manual.js grava com conferência.
// Uso: node testes/nta-manual.test.js
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'analise.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado em analise.js: ' + re); return m[0]; };

let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

function janela() {
  const w = { closed: false, escrito: '', impresso: 0, ouvintes: {},
    document: { readyState: 'complete', open() {}, close() {}, write(h) { w.escrito += h; } },
    addEventListener(ev, fn) { w.ouvintes[ev] = fn; }, focus() {}, print() { w.impresso++; } };
  return w;
}
const toasts = [];
let ultima = null, gerado = 0;
// O banco de mentira dos testes de geração e do roteiro: caminho → valor, com PUT e GET como o Firebase responde.
const BANCO = 'https://plenario-podemos-default-rtdb.firebaseio.com';
function bancoFalso(inicial = {}) {
  const d = { ...inicial }, pedidos = [];
  const ler = cam => { if (cam in d) return d[cam]; const partes = cam.split('/'); for (let i = partes.length - 1; i > 0; i--) { const pai = partes.slice(0, i).join('/'); if (pai in d) return partes.slice(i).reduce((o, k) => (o == null ? null : o[k] ?? null), d[pai]); } return null; };
  const fetchFn = async (url, o = {}) => {
    const u = decodeURIComponent(String(url).replace(BANCO, '').replace(/\.json(\?.*)?$/, '')), raso = /shallow=true/.test(url);
    pedidos.push(`${o.method || 'GET'} ${u}`);
    if (fetchFn.falhar && fetchFn.falhar(o.method || 'GET', u)) return { ok: false, status: 503, json: async () => null };
    if (o.method === 'PUT') { d[u] = JSON.parse(o.body); return { ok: true, status: 200, json: async () => d[u] }; }
    if (raso) { const pref = u + '/', ks = {}; Object.keys(d).filter(k => k.startsWith(pref)).forEach(k => { ks[k.slice(pref.length).split('/')[0]] = true; }); return { ok: true, status: 200, json: async () => (Object.keys(ks).length ? ks : null) }; }
    return { ok: true, status: 200, json: async () => ler(u) };
  };
  return { d, pedidos, fetchFn };
}

const estado = { pauta: { id: 'nota-pl-6155-2026' } };
let respostaConfirm = true; const perguntas = [];
let bancoGer = bancoFalso();
const A = new Function('window', 'mostrarToast', 'setTimeout', 'formatDataHora', 'itemAindaAtivo', 'document', 'htmlParecerPE5', 'carregarLogoDataUrl', 'limparHtmlNtaManual', 'state', 'FIREBASE_URL', 'fetch', 'confirm', `
  ${trecho(/const PARECER_PATH = [^\n]*\n/)}
  ${trecho(/const chaveParecerDaPauta = [^\n]*\n/)}
  ${trecho(/const PARECER_ANTERIOR_PATH = [^\n]*\n/)}
  ${trecho(/async function conferirNtaManualAntesDeGerar\([\s\S]*?\n}/)}
  ${trecho(/async function guardarNtaAnterior\([\s\S]*?\n}/)}
  ${trecho(/function abrirParecerManual\([\s\S]*?\n}/)}
  ${trecho(/async function abrirParecerEspecialista\([\s\S]*?\n}/)}
  ${trecho(/function atualizarBotaoParecer\([\s\S]*?\n}/)}
  return { abrirParecerManual, abrirParecerEspecialista, atualizarBotaoParecer, conferirNtaManualAntesDeGerar, guardarNtaAnterior };
`)({ open: () => (ultima = janela()) }, (m, t) => toasts.push([m, t]), fn => fn(), d => d, () => true,
  { querySelector: () => null }, () => { gerado++; return '<html>IA</html>'; }, async () => null, h => h.replace('<body>', '<body><!--limpo-->'),
  estado, BANCO, (u, o) => bancoGer.fetchFn(u, o), m => { perguntas.push(m); return respostaConfirm; });

(async () => {
  console.log('\nAbrir a NTA manual');
  const manual = { manual: true, versao: 'manual', html: '<!doctype html><html><body>NTA PL 6155</body></html>', meta: { em: 'x', manual: true } };
  await A.abrirParecerEspecialista({ parecer: manual });
  ok(ultima && ultima.escrito === manual.html.replace('<body>', '<body><!--limpo-->'), 'escreve o documento salvo, depois da limpeza, sem passar pelo gerador');
  ok(gerado === 0, 'não chama o htmlParecerPE5');
  ok(ultima.impresso === 1, 'abre a impressão uma vez só');

  ultima = null;
  await A.abrirParecerEspecialista({ parecer: manual }, 'conferencia');
  ok(!ultima && /não tem relatório de conferência/.test(toasts.at(-1)[0]), 'conferência: avisa e não abre janela');

  console.log('\nBotões do card');
  const btn = { style: {}, title: '', textContent: '' }, btnC = { style: {} };
  const card = { querySelector: s => (s.includes('btn-abrir-conferencia') ? btnC : btn) };
  A.atualizarBotaoParecer({ parecerMeta: { em: '2026-12-08', por: 'Equipe', manual: true } }, card);
  ok(btn.style.display === 'inline-flex' && /elaborada pela equipe/.test(btn.title) && !/undefined/.test(btn.title), 'NTA manual: botão aparece, sem "com undefined" no título');
  ok(btnC.style.display === 'none', 'NTA manual: botão da conferência escondido');
  A.atualizarBotaoParecer({ parecerMeta: { em: '2026-12-08', por: 'Equipe', modelo: 'm', pontos: 0 } }, card);
  ok(btnC.style.display === 'inline-flex' && /gerada em/.test(btn.title), 'NTA gerada por IA: segue como antes');

  // ---------- gerar pela extensão onde há NTA manual ----------
  console.log('\nGerar pela extensão no lugar em que há NTA elaborada pela equipe');
  const it = { chave: 'PL-6155-2026', sigla: 'PL', numero: '6155', ano: '2026' };
  const CH = 'nota-pl-6155-2026__PL-6155-2026', regManual = { manual: true, html: '<html>…</html>', meta: { em: '2026-12-08T12:55:00.000Z', por: 'Equipe', manual: true } };
  bancoGer = bancoFalso({ [`/pareceres/${CH}`]: regManual });
  respostaConfirm = false; perguntas.length = 0;
  ok(await A.conferirNtaManualAntesDeGerar(it) === null && perguntas.length === 1 && /elaborada pela equipe para PL 6155\/2026/.test(perguntas[0]) && /SUBSTITUI/.test(perguntas[0]), 'nota individual com NTA manual: pergunta antes, e "não" cancela');
  ok(!bancoGer.pedidos.some(p => p.startsWith('PUT')), 'cancelar não grava nada');
  respostaConfirm = true;
  const dest = await A.conferirNtaManualAntesDeGerar(it);
  ok(dest && dest.manual === true && dest.chave === CH, '"sim": segue, com a chave em que a NTA gerada será gravada');
  const carimbo = await A.guardarNtaAnterior(CH);
  ok(carimbo && !/[.:]/.test(carimbo) && JSON.stringify(bancoGer.d[`/pareceres_anteriores/${CH}/${carimbo}`]) === JSON.stringify(regManual), 'a NTA manual é copiada inteira para /pareceres_anteriores (carimbo sem "." nem ":")');
  bancoGer.fetchFn.falhar = (m, u) => m === 'PUT' && u.startsWith('/pareceres_anteriores');
  let erroCopia = ''; try { await A.guardarNtaAnterior(CH); } catch (e) { erroCopia = e.message; }
  ok(/cópia: HTTP 503/.test(erroCopia), 'cópia que o banco recusa vira erro (e a geração não começa)');
  ok(/if \(destino\.manual\) \{\s*try \{ await guardarNtaAnterior\(destino\.chave\); \}\s*catch \(e\) \{[^\n]*return; \}/.test(src), 'gerarParecerEspecialista: sem cópia, não gera');
  ok(/const destino = await conferirNtaManualAntesDeGerar\(it\);\s*if \(!destino\) return;/.test(src) && /fetch\(PARECER_PATH\(destino\.chave\), \{\s*method: 'PUT'/.test(src), 'a conferência vem antes de tudo, e a gravação usa a mesma chave conferida');

  perguntas.length = 0;
  estado.pauta.id = '09-12-2026';
  const destPauta = await A.conferirNtaManualAntesDeGerar(it);
  ok(destPauta && destPauta.manual === false && destPauta.chave === '09-12-2026__PL-6155-2026' && !perguntas.length, 'numa pauta do Plenário a NTA gerada vai para a chave da pauta: não pergunta e não toca na manual');
  bancoGer = bancoFalso({ '/pareceres/09-12-2026__PL-6155-2026': { versao: 5, meta: { em: 'x', modelo: 'm', versao: 5 } } });
  ok((await A.conferirNtaManualAntesDeGerar(it)).manual === false && !perguntas.length, 'regerar por cima de NTA da própria extensão: como antes, sem pergunta');
  bancoGer.fetchFn.falhar = () => true; toasts.length = 0;
  ok(await A.conferirNtaManualAntesDeGerar(it) === null && /Não consegui conferir/.test(toasts.at(-1)[0]), 'banco fora do ar na conferência: não gera e avisa');
  estado.pauta.id = 'nota-pl-6155-2026';

  // ---------- o roteiro de gravação (ferramentas/nta-manual.js) ----------
  console.log('\nRoteiro de gravação da NTA manual');
  const R = require(path.join(__dirname, '..', 'ferramentas', 'nta-manual.js'));
  const doc = '<!doctype html><html><head><meta charset="utf-8"><title>NTA — PL 1/2026</title><style>body{}</style></head><body>' + '<p>texto</p>'.repeat(60) + '</body></html>';
  ok(R.chaveDaNta('PL-6155-2026') === CH && R.chaveDaNta('PL-6155-2026', '09-12-2026') === '09-12-2026__PL-6155-2026', 'chave: a das notas individuais (a mesma da extensão) ou a da pauta');
  ok(R.chaveDaNta('PL-6155-2026') === new Function('return ' + trecho(/chave => `nota-\$\{String\(chave\)\.toLowerCase\(\)\}__\$\{chave\}`/))()('PL-6155-2026'), 'igual a chaveParecerIndividual de analise.js');
  let erroChave = ''; try { R.chaveDaNta('pl 6155/2026'); } catch (e) { erroChave = e.message; } ok(/fora do padrão/.test(erroChave), 'chave fora do padrão é recusada');
  ok(R.problemasDoHtml(doc).length === 0, 'documento limpo: sem problemas');
  const sujo = doc.replace('<body>', '<body><script>x()</script><meta http-equiv="refresh" content="0;url=http://x"><form><input></form><iframe src="http://x"></iframe><img src="https://x/a.png"><p onclick="z()">a</p><a href="javascript:x()">b</a>');
  ok(R.problemasDoHtml(sujo).length === 7, `script, redirecionamento, formulário, página embutida, imagem externa, evento e "javascript:" são apontados (${R.problemasDoHtml(sujo).length})`);
  const b1 = bancoFalso({ '/analises_avulsas/PL-1-2026': { sigla: 'PL' } });
  const agora = new Date('2026-12-08T15:00:00.123Z');
  const g1 = await R.gravar({ chave: 'PL-1-2026', html: doc, por: 'Equipe', fetchFn: b1.fetchFn, agora });
  const salvo = b1.d['/pareceres/nota-pl-1-2026__PL-1-2026'];
  ok(g1.chaveNta === 'nota-pl-1-2026__PL-1-2026' && !g1.copia && salvo.manual === true && salvo.html === doc && salvo.meta.manual === true && salvo.meta.em === agora.toISOString() && salvo.meta.por === 'Equipe' && salvo.versao !== 5, 'grava o registro que a extensão abre (manual, html, meta.em/por) e confere');
  let e2 = null; try { await R.gravar({ chave: 'PL-1-2026', html: doc + ' ', por: 'Outro', fetchFn: b1.fetchFn }); } catch (e) { e2 = e; }
  ok(e2 && e2.jaExiste && /Nada foi gravado/.test(e2.message) && b1.d['/pareceres/nota-pl-1-2026__PL-1-2026'].html === doc, 'já existe NTA: não grava por cima sem --substituir');
  const b2 = bancoFalso({ '/pareceres/nota-pl-2-2026__PL-2-2026': { versao: 5, doc: { a: 1 }, meta: { em: '2026-12-01T10:00:00.000Z', por: 'Ana', modelo: 'm', versao: 5 } } });
  const g2 = await R.gravar({ chave: 'PL-2-2026', html: doc, por: 'Equipe', substituir: true, fetchFn: b2.fetchFn, agora });
  ok(g2.copia === '/pareceres_anteriores/nota-pl-2-2026__PL-2-2026/2026-12-08T15-00-00-123Z' && b2.d[g2.copia].doc.a === 1 && b2.d['/pareceres/nota-pl-2-2026__PL-2-2026'].manual === true, 'com --substituir: a NTA gerada pela extensão é guardada inteira antes de ser trocada');
  ok(b2.pedidos.findIndex(p => p.startsWith('PUT /pareceres_anteriores')) < b2.pedidos.findIndex(p => p === 'PUT /pareceres/nota-pl-2-2026__PL-2-2026') && g2.temNotaIndividual === false, 'a cópia vem antes da troca; e avisa que a proposição não está nas notas individuais');
  const b3 = bancoFalso({ '/pareceres/nota-pl-3-2026__PL-3-2026': { versao: 5, meta: { em: 'e', versao: 5 } } });
  b3.fetchFn.falhar = (m, u) => m === 'PUT' && u.startsWith('/pareceres_anteriores');
  let e3 = ''; try { await R.gravar({ chave: 'PL-3-2026', html: doc, por: 'Equipe', substituir: true, fetchFn: b3.fetchFn }); } catch (e) { e3 = e.message; }
  ok(/HTTP 503/.test(e3) && b3.d['/pareceres/nota-pl-3-2026__PL-3-2026'].versao === 5, 'cópia recusada: a NTA que estava lá não é trocada');
  let e4 = ''; try { await R.gravar({ chave: 'PL-4-2026', html: sujo, por: 'Equipe', fetchFn: bancoFalso().fetchFn }); } catch (e) { e4 = e.message; }
  ok(/não pode ser gravado/.test(e4), 'documento com script ou redirecionamento não é gravado');
  const v = await R.ver({ chave: 'PL-2-2026', pauta: '09-12-2026', fetchFn: b2.fetchFn });
  ok(v.meta === null && v.outras.join() === 'nota-pl-2-2026__PL-2-2026', '"ver": diz o que há no lugar pedido e em outros lugares');

  // ---------- a limpeza do documento, no Chromium ----------
  console.log('\nLimpeza do documento antes de exibir (Chromium)');
  let chromium; try { ({ chromium } = require('playwright')); } catch (_) { console.log('  (playwright indisponível: bloco não executado)'); }
  if (chromium) {
    const nav = await chromium.launch(); const pg = await nav.newPage();
    await pg.setContent('<!doctype html><html><body></body></html>');
    const fn = trecho(/const NTA_MANUAL_TAGS_FORA = [^\n]*\n/) + trecho(/function limparHtmlNtaManual\([\s\S]*?\n}/);
    const limpar = h => pg.evaluate(([fn, h]) => new Function(fn + '; return limparHtmlNtaManual;')()(h), [fn, h]);
    const hostil = `<!doctype html><html><head><meta charset="utf-8"><title>T</title><meta http-equiv="refresh" content="0;url=https://example.com/"><base href="https://example.com/"><link rel="stylesheet" href="https://example.com/x.css"><style>.pe-caixa{background:#f4f8fc}</style></head>
      <body onload="x()"><script>alert(1)</script><iframe src="https://example.com/"></iframe><form action="https://example.com/"><input name="senha"><button>ok</button></form>
      <object data="x"></object><embed src="x"><img id="i1" src="data:image/png;base64,AAAA" onerror="x()"><img id="i2" src="data:text/html,<b>x</b>">
      <a id="a1" href="javascript:alert(1)">a</a><a id="a2" href=" JaVaScRiPt:alert(1)">b</a><a id="a3" href="https://www.camara.leg.br/x">fonte</a><a id="a4" href="#s_1">âncora</a>
      <div class="pe-caixa" style="color:#0a4a7a"><h2 id="s_1">Seção</h2><table class="pe"><tr><td>célula</td></tr></table></div><svg><script>alert(2)</script><a xlink:href="javascript:alert(3)"><text>t</text></a></svg></body></html>`;
    const limpo = await limpar(hostil);
    await pg.setContent(limpo);
    const r = await pg.evaluate(() => ({ fora: document.querySelectorAll('script,iframe,form,input,button,object,embed,base,link,meta[http-equiv]').length,
      eventos: [...document.querySelectorAll('*')].filter(e => [...e.attributes].some(a => a.name.startsWith('on'))).length,
      i1: document.querySelector('#i1').getAttribute('src'), i2: document.querySelector('#i2').getAttribute('src'),
      a1: document.querySelector('#a1').getAttribute('href'), a2: document.querySelector('#a2').getAttribute('href'),
      a3: [document.querySelector('#a3').getAttribute('href'), document.querySelector('#a3').target, document.querySelector('#a3').rel], a4: document.querySelector('#a4').getAttribute('href'),
      svg: document.querySelector('svg a').getAttribute('xlink:href'), titulo: document.title, estilo: document.querySelectorAll('style').length, caixa: !!document.querySelector('.pe-caixa table.pe td'), cor: document.querySelector('.pe-caixa').getAttribute('style'), charset: !!document.querySelector('meta[charset]') }));
    ok(r.fora === 0 && r.eventos === 0, `script, página embutida, formulário, <base>, <link> e redirecionamento saem; nenhum atributo de evento (${r.fora}, ${r.eventos})`);
    ok(r.a1 === null && r.a2 === null && r.svg === null && r.i2 === null, 'endereços "javascript:" (também com espaço e maiúsculas, e no SVG) e data: que não é imagem saem');
    ok(r.i1 === 'data:image/png;base64,AAAA' && r.a4 === '#s_1' && r.a3[0] === 'https://www.camara.leg.br/x' && r.a3[1] === '_blank' && /noopener/.test(r.a3[2]), 'ficam a imagem embutida, a âncora do índice e o link da fonte (que abre em outra aba)');
    ok(r.titulo === 'T' && r.estilo === 1 && r.caixa && r.cor === 'color:#0a4a7a' && r.charset && limpo.startsWith('<!doctype html>'), 'ficam título, estilo, quadros, tabelas e o charset');
    await nav.close();
  }

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
  process.exit(falhas ? 1 : 0);
})();
