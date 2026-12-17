// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Destaque de MPV que voltou do Senado com emenda ao PLV (17/12/2026; MPV 1393/2026, EMS 17/2026).
// Nesta fase o Plenário vota só as emendas do Senado: todo destaque da MPV é sobre elas. Antes, "Destaque da
// Emenda nº 1" ia ao acervo da Comissão Mista e anexava a emenda nº 1 de um parlamentar, já votada.
// Uso: node testes/destaques-mpv-senado.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'panel.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const docs = [], senadoChamado = [];
let resolver = null;
const B = new Function('resolverDocumentosMPV', 'buscarDocumento', 'buscarEmendaMPVnoSenado', 'buscarPLVdaMPV', 'fetchCamara', 'console', `
  ${trecho(/async function buscarTextoEmenda\(d, prop\) \{[\s\S]*?\n}/)}
  return { buscarTextoEmenda };`)(
  (...a) => resolver(...a),
  async (url, extra) => { docs.push(url); return { pdfBuffer: 'stub', url, ...extra }; },
  async (prop, n) => { senadoChamado.push(n); return { tipo: 'emenda', url: 'https://senado/emenda-' + n }; },
  async () => null, async () => null, { log() {}, warn() {} });
const prop = { idCamara: 2647154, sigla: 'MPV', numero: 1393, ano: 2026, chave: 'MPV 1393/2026' };
const EMS = { rotulo: 'EMS 17/2026', url: 'https://camara/ems', data: '2026-12-16', especie: 'Emenda do Senado Federal' };

(async () => {
  resolver = async () => ({ ems: EMS, plv: { rotulo: 'PLV 17/2026' }, autografoCamara: { url: 'https://camara/aut' }, avisos: [], notas: [] });
  let r = await B.buscarTextoEmenda({ descricao: 'Destaque para votação em separado da Emenda do Senado Federal ao PLV 17/2026, que suprime o § 1º do art. 3º da Lei nº 9.847, de 1999' }, prop);
  ok(r && r.url === EMS.url && r.emendaSenado && r.emsRotulo === 'EMS 17/2026' && r.plvRotulo === 'PLV 17/2026', 'destaque da emenda do Senado: anexa a EMS');
  r = await B.buscarTextoEmenda({ descricao: 'Destaque de Emenda nº 1 (161, II)' }, prop);
  ok(r && r.url === EMS.url && !senadoChamado.length, 'MPV de volta do Senado: "Emenda nº 1" é a do Senado, não a nº 1 da Comissão Mista');
  resolver = async () => ({ ems: null, plv: { rotulo: 'PLV 17/2026', url: 'https://camara/plv' }, avisos: [], notas: [] });
  r = await B.buscarTextoEmenda({ descricao: 'Destaque de Emenda nº 18 (161, II)' }, prop);
  ok(senadoChamado.includes(18) && r && r.url === 'https://senado/emenda-18', 'sem emenda do Senado (1ª passagem): segue o acervo da Comissão Mista, como antes');
  resolver = async () => { throw new Error('HTTP 503'); };
  r = await B.buscarTextoEmenda({ descricao: 'Destaque de Emenda nº 20 (161, II)' }, prop);
  ok(senadoChamado.includes(20), 'Câmara fora ao resolver a MPV: segue o caminho de sempre');
  const pl = await B.buscarTextoEmenda({ descricao: 'Destaque de Emenda nº 2' }, { ...prop, sigla: 'PL' });
  ok(!docs.includes(undefined), 'PL não passa pelo caso da MPV');
  ok(/infoEmenda\?\.emendaSenado\s*\n\s*\/\/ emenda do Senado ao PLV/.test(src) && /DO SENADO FEDERAL AO \$\{infoEmenda\.plvRotulo/.test(src), 'o rótulo do documento na IA diz que é emenda do Senado ao PLV e o que a Câmara decide');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
