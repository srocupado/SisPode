// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Comissões — o cadastro compartilhado de deputados acompanha a bancada em
// exercício: quem sai (não reeleito na posse, troca de partido) sai do cadastro
// na atualização pela API, exceto quem ainda ocupa vaga em comissão, os
// incluídos à mão e as exceções fixas (licenciados acompanhados). Desde 15/12/2026 a atualização roda sozinha ao
// abrir o módulo, sem desfazer a edição manual (remoção à mão de quem está na API é respeitada).
// Uso: node testes/comissoes-cadastro.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'comissoes.js'), 'utf8');
const pega = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
const ctx = {};
vm.runInNewContext([
  pega(/const DEPS_SEMPRE_NO_CADASTRO = [^\n]+/), pega(/const DEPS_MINIMO_API = [^\n]+/),
  pega(/function depsForaDeExercicio\([\s\S]*?\n\}/), 'this.f = depsForaDeExercicio;'].join('\n'), ctx);
const f = ctx.f;
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const api = new Set(Array.from({ length: 27 }, (_, i) => 'cam_' + (1000 + i)));
const cad = {};
for (const id of api) cad[id] = { nome: id };
Object.assign(cad, { cam_1: { nome: 'Saiu A' }, cam_2: { nome: 'Saiu B, em comissão' }, cam_178989: { nome: 'Renata Abreu' }, manual_x: { nome: 'Incluído à mão' } });
const membros = { CCJC: { titulares: ['cam_1000'], suplentes: ['cam_2'] } };
const r = f(cad, api, membros);
ok(r.remover.join() === 'cam_1', 'quem saiu da bancada em exercício é removido');
ok(r.emComissao.join() === 'cam_2', 'quem ainda ocupa vaga em comissão fica (e é apontado)');
ok(!r.remover.includes('cam_178989') && !r.remover.includes('manual_x'), 'exceção fixa (licenciada acompanhada) e incluído à mão ficam');
const parcial = f(cad, new Set(['cam_1000', 'cam_1001']), membros);
ok(!parcial.remover.length && !parcial.emComissao.length, 'resposta da API pequena demais (falha parcial): ninguém sai');

// ---- Atualização automática ao abrir o módulo (15/12/2026) ----
// O Marreca Filho (PODE-MA) entrou em exercício e o Paulo Soares foi para a suplência (15/10/2026), mas o cadastro só
// mudava com o clique em "Importar da Câmara", e o registro de pedidos de vaga não oferecia o Marreca.
(async () => {
  const ctx2 = { console: { warn() {} }, toasts: [], gravados: [], apagados: [], document: { getElementById: () => null } };
  vm.runInNewContext([
    pega(/const DEPS_SEMPRE_NO_CADASTRO = [^\n]+/), pega(/const DEPS_MINIMO_API = [^\n]+/),
    pega(/function depsForaDeExercicio\([\s\S]*?\n\}/), pega(/const chaveNomeDep = [^\n]+/), pega(/function destinoDepNovo\([\s\S]*?\n\}/),
    pega(/async function importarDeputadosDaCamara\([\s\S]*?\n\}/),
    `var state = { deputados: {}, membros: {}, deputadosRemovidos: {} };
     async function salvarDeputado(id, dep) { gravados.push(id); state.deputados[id] = dep; }
     async function removerDeputadoDB(id) { delete state.deputados[id]; }
     async function fbDelete(p) { apagados.push(p); }
     function mostrarToast(m, t) { toasts.push({ m, t }); }
     function renderModalDeputadoLista() {} function renderSidebar() {}
     this.run = importarDeputadosDaCamara; this.state = state; this.destino = destinoDepNovo;`].join('\n'), ctx2);
  const nomes = ['Marreca Filho', ...Array.from({ length: 26 }, (_, i) => `Dep ${i}`), 'Renata Abreu'];
  const api = nomes.map((n, i) => ({ id: n === 'Marreca Filho' ? 204566 : n === 'Renata Abreu' ? 178989 : 2000 + i, nome: n, siglaUf: n === 'Marreca Filho' ? 'MA' : 'SP', siglaPartido: 'PODE' }));
  ctx2.fetch = async () => ({ ok: true, json: async () => ({ dados: api, links: [] }) });
  const S = ctx2.state;
  for (const d of api) if (d.id !== 204566) S.deputados['cam_' + d.id] = { nome: d.nome, uf: d.siglaUf, partido: 'PODE', idCamara: d.id };
  S.deputados.cam_154700 = { nome: 'Paulo Soares', uf: 'MA', partido: 'PODE', idCamara: 154700 };
  S.deputados.dep_1 = { nome: 'Incluído à mão', uf: 'DF' };
  const mudou = await ctx2.run(null, { auto: true });
  ok(mudou && S.deputados.cam_204566 && S.deputados.cam_204566.nome === 'Marreca Filho' && !S.deputados.cam_154700 && S.deputados.dep_1,
    'ao abrir o módulo: entra o Marreca Filho, sai o Paulo Soares (suplência), o incluído à mão fica');
  ok(ctx2.toasts.length === 1 && /entrou Marreca Filho/.test(ctx2.toasts[0].m) && /saiu Paulo Soares/.test(ctx2.toasts[0].m), `o aviso diz quem entrou e quem saiu (${ctx2.toasts[0] && ctx2.toasts[0].m})`);
  ctx2.toasts.length = 0;
  ok((await ctx2.run(null, { auto: true })) === false && ctx2.toasts.length === 0, 'abrir de novo sem mudança na Câmara: nada muda e nada é avisado');
  // remoção manual de quem está na API: a automática respeita; o botão traz de volta
  delete S.deputados.cam_2003; S.deputadosRemovidos.cam_2003 = { nome: 'Dep 3' };
  await ctx2.run(null, { auto: true });
  ok(!S.deputados.cam_2003, 'deputado da API removido à mão: a atualização automática não o traz de volta');
  await ctx2.run(null, {});
  ok(S.deputados.cam_2003 && !S.deputadosRemovidos.cam_2003 && ctx2.apagados.includes('/deputados-removidos/cam_2003'), '"Importar da Câmara" (clique) traz de volta e apaga a marca de removido');
  // incluído à mão com o mesmo nome e UF: não duplica
  delete S.deputados.cam_204566; S.deputados.dep_2 = { nome: 'MARRECA FILHO', uf: 'MA' };
  await ctx2.run(null, { auto: true });
  ok(!S.deputados.cam_204566 && S.deputados.dep_2, 'já incluído à mão com o mesmo nome e UF: não entra de novo (duplicaria nos pedidos e nas comissões)');
  // API fora do ar: em silêncio, nada muda
  ctx2.fetch = async () => ({ ok: false, status: 503 });
  const antes = JSON.stringify(S.deputados); ctx2.toasts.length = 0;
  ok((await ctx2.run(null, { auto: true })) === false && JSON.stringify(S.deputados) === antes && ctx2.toasts.length === 0, 'API fora do ar ao abrir: nada muda e não há aviso de erro');
  ok(/importarDeputadosDaCamara\(null, \{ auto: true \}\)/.test(src) && /fbPut\(`\/deputados-removidos\/\$\{id\}`/.test(src), 'a abertura do módulo chama a atualização automática, e o botão Remover registra a remoção manual');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})();
