// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Reunião de Líderes · o que se digita enquanto uma tarefa de fundo consulta a Câmara (22/12/2026).
//
//  1. Conferência das assinaturas: a tabela era redesenhada no fim sem reler as células, e o texto digitado
//     durante a espera sumia.
//  2. Reunião salva em versão anterior: ao fim da consulta, TODAS as células antigas eram relidas por cima dos
//     dados novos — a situação voltava ao texto velho e era gravada assim.
// Sem rede. Uso: node testes/lideres-edicao-durante-consulta.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const { parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
const fonte = fs.readFileSync(path.join(RAIZ, 'lideres.js'), 'utf8');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

function montar() {
  const { document } = parseHTML('<!doctype html><html><body><table><tbody id="lid-tbody"></tbody></table></body></html>');
  const gravadas = [];
  const sb = {
    document, window: { getSelection: () => null }, console, setTimeout, clearTimeout, DOMException: globalThis.DOMException, XLSX: undefined, AbortSignal, AbortController, btoa: s => s,
    chrome: { runtime: { getURL: x => x }, storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() } } },
    pdfjsLib: { GlobalWorkerOptions: {} },
    fetch: async () => { throw new Error('sem rede no teste'); },
    __gravadas: gravadas,
  };
  const L = new Function(...Object.keys(sb), `${fonte}
    ; mostrarToast = () => {}; atualizarSidebar = () => {}; atualizarProgresso = () => {}; aplicarBuscaLista = () => {};
    salvarReuniao = async () => { __gravadas.push(JSON.parse(JSON.stringify(app.reuniao))); return { ok: true }; };
    return { app, renderizarTabela, completarAssinaturas, completarDadosFaltantes,
      trocar: o => { if (o.apurar) apurarAutoriasDaMensagem = o.apurar; if (o.carregar) carregarDadosDaProposicao = o.carregar; } };`)(...Object.values(sb));
  const item = n => ({ numItem: String(n), chave: `PL ${n}/2026`, celulaProp: `PL ${n}/2026`, sigla: 'PL', numero: n, ano: 2026, status: 'ok', ementa: 'e',
    objetivo: 'objetivo antigo', justificativa: '', comparativo: '', situacao: 'situação ANTIGA', apensacao: '', apensadosPodemos: [], autoresApi: [] });
  L.app.reuniao = { id: 'r', titulo: 't', criada: '2026-12-22T10:00:00Z', itens: [item(1), item(2)] };
  L.renderizarTabela();
  const celula = (n, campo) => [...document.querySelectorAll('.lid-edit')].find(e => e.dataset.chave === `PL ${n}/2026` && e.dataset.campo === campo);
  return { L, celula, gravadas };
}

(async () => {
  console.log('\n== 1. conferência das assinaturas ==');
  {
    const { L, celula, gravadas } = montar();
    let soltar; const espera = new Promise(r => { soltar = r; });
    L.trocar({ apurar: async () => { await espera; return { mudou: true, incertos: [] }; } });
    celula(1, 'justificativa').textContent = 'digitado antes';
    const p = L.completarAssinaturas({ silencioso: true });
    celula(2, 'objetivo').textContent = 'digitado durante';
    soltar(); await p;
    const [a, b] = L.app.reuniao.itens;
    ok(b.objetivo === 'digitado durante' && celula(2, 'objetivo').textContent === 'digitado durante', 'o texto digitado durante a espera continua no item e na tela');
    ok(a.justificativa === 'digitado antes', 'o que já estava digitado antes também');
    ok(gravadas.length === 1 && gravadas[0].itens[1].objetivo === 'digitado durante', 'e é o que vai para o banco');
  }

  console.log('\n== 2. reunião de versão anterior: os dados novos da Câmara ==');
  {
    const { L, celula, gravadas } = montar();
    let soltar; const espera = new Promise(r => { soltar = r; });
    L.trocar({ carregar: async it => { await espera; it.situacao = 'situação NOVA'; } });
    const p = L.completarDadosFaltantes();
    celula(1, 'objetivo').textContent = 'meu objetivo';
    celula(2, 'situacao').textContent = 'situação que eu escrevi';
    soltar(); await p;
    const [a, b] = L.app.reuniao.itens;
    ok(a.situacao === 'situação NOVA' && celula(1, 'situacao').textContent === 'situação NOVA', 'a situação nova não volta ao texto antigo da tela');
    ok(a.objetivo === 'meu objetivo', 'o que se digitou em outra célula durante a consulta fica');
    ok(b.situacao === 'situação que eu escrevi', 'na mesma célula, vale o que a pessoa escreveu durante a consulta');
    ok(gravadas.length === 1 && gravadas[0].itens[0].situacao === 'situação NOVA' && gravadas[0].itens[0].objetivo === 'meu objetivo', 'a reunião é gravada com as duas coisas');
  }

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
  process.exit(falhas ? 1 : 0);
})();
