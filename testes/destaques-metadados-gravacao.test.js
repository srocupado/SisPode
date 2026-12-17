// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Ao abrir o módulo de Destaques, a busca de ementa/autor/situação dos itens (~30 s) gravava a SESSÃO INTEIRA no
// Firebase (PUT): a explicação que um colega salvasse nesse meio-tempo era apagada. Agora vai só um PATCH com
// idCamara, ementa, autor e statusDesc de cada proposição, achada pela chave no servidor (17/12/2026).
// Uso: node testes/destaques-metadados-gravacao.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'panel.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const chamadas = []; let existe = true, remotas = null;
const fetchStub = async (url, op = {}) => {
  chamadas.push({ url, metodo: op.method || 'GET', corpo: op.body ? JSON.parse(op.body) : null });
  if (url.includes('shallow=true')) return { ok: true, json: async () => (existe ? { id: true, proposicoes: true } : null) };
  if (url.endsWith('/proposicoes.json')) return { ok: true, json: async () => JSON.parse(JSON.stringify(remotas)) };
  return { ok: true, json: async () => ({}) };
};
const F = new Function('fetch', `
  const FIREBASE_URL = 'https://fb';
  ${trecho(/async function fbSalvar\(sessao\) \{[\s\S]*?\n}/)}
  ${trecho(/function fbEntradas\(lista\) \{[\s\S]*?\n}/)}
  ${trecho(/function fbProximaPosicao\(lista\) \{[\s\S]*?\n}/)}
  ${trecho(/const CAMPOS_METADADOS_PROPOSICAO[\s\S]*?\nasync function fbSalvarMetadados\(sess\) \{[\s\S]*?\n}/)}
  return { fbSalvarMetadados };`)(fetchStub);

const sess = { id: 'pauta-17-12-2026', proposicoes: [
  { chave: 'PL-1-2026', idCamara: 11, ementa: 'Ementa 1', autor: 'Dep. A', statusDesc: 'Pronta', destaques: [{ numero: 'DTQ 1', explicacao: 'cópia velha' }] },
  { chave: 'PL-2-2026', idCamara: null, ementa: null, autor: null, statusDesc: null, destaques: [] },
  { chave: 'PL-9-2026', idCamara: 99, ementa: 'Nova', autor: 'Dep. Z', statusDesc: 'x', destaques: [] },
] };
remotas = [
  { chave: 'PL-1-2026', idCamara: null, ementa: null, destaques: [{ numero: 'DTQ 1', explicacao: 'gravada agora por um colega' }] },
  { chave: 'PL-2-2026', idCamara: 22, ementa: 'Já no servidor' },
];
(async () => {
  await F.fbSalvarMetadados(sess);
  const escritas = chamadas.filter(c => c.metodo !== 'GET');
  ok(escritas.length === 1 && escritas[0].metodo === 'PATCH' && escritas[0].url === 'https://fb/sessoes/pauta-17-12-2026.json', 'um PATCH no nó da sessão, nenhum PUT da sessão inteira');
  const c = escritas[0]?.corpo || {};
  ok(c['proposicoes/0/idCamara'] === 11 && c['proposicoes/0/ementa'] === 'Ementa 1' && c['proposicoes/0/autor'] === 'Dep. A' && c['proposicoes/0/statusDesc'] === 'Pronta', 'ementa, autor, situação e id vão campo a campo');
  ok(!Object.keys(c).some(k => /destaques/.test(k)), 'destaques (e a explicação do colega) não são tocados');
  ok(!Object.keys(c).some(k => k.startsWith('proposicoes/1/')), 'busca que falhou (campos vazios) não apaga o que o servidor tem');
  ok(c['proposicoes/2']?.chave === 'PL-9-2026', 'proposição que não está no servidor entra no fim da lista');
  chamadas.length = 0; remotas = [{ ...sess.proposicoes[0] }, remotas[1], { ...sess.proposicoes[2] }];
  await F.fbSalvarMetadados(sess);
  ok(!chamadas.some(x => x.metodo !== 'GET'), 'nada mudou: nenhuma escrita');
  chamadas.length = 0; existe = false;
  await F.fbSalvarMetadados(sess);
  ok(chamadas.some(x => x.metodo === 'PUT' && x.url === 'https://fb/sessoes/pauta-17-12-2026.json'), 'sessão que ainda não está no servidor: gravada inteira');
  ok(!/await Promise\.all\(sess\.proposicoes\.map[\s\S]{0,1200}?await salvarSessao\(sess\);/.test(trecho(/async function carregarMetadadosProposicoes\(\) \{[\s\S]*?\n}/))
     && /fbSalvarMetadados\(sess\)/.test(src), 'abrir o módulo não grava mais a sessão inteira');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
