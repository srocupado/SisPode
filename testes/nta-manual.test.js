// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// NTA elaborada à mão pela equipe (08/12/2026, PL 6155/2026): o registro em /pareceres traz o documento pronto
// em `html` e `manual: true`. O botão "Abrir NTA" abre esse documento como está; não há relatório de conferência,
// e o botão dele some. As NTAs geradas por IA seguem o caminho de sempre.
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
const A = new Function('window', 'mostrarToast', 'setTimeout', 'formatDataHora', 'itemAindaAtivo', 'document', 'htmlParecerPE5', 'carregarLogoDataUrl', `
  ${trecho(/function abrirParecerManual\([\s\S]*?\n}/)}
  ${trecho(/async function abrirParecerEspecialista\([\s\S]*?\n}/)}
  ${trecho(/function atualizarBotaoParecer\([\s\S]*?\n}/)}
  return { abrirParecerManual, abrirParecerEspecialista, atualizarBotaoParecer };
`)({ open: () => (ultima = janela()) }, (m, t) => toasts.push([m, t]), fn => fn(), d => d, () => true,
  { querySelector: () => null }, () => { gerado++; return '<html>IA</html>'; }, async () => null);

(async () => {
  console.log('\nAbrir a NTA manual');
  const manual = { manual: true, versao: 'manual', html: '<!doctype html><html><body>NTA PL 6155</body></html>', meta: { em: 'x', manual: true } };
  await A.abrirParecerEspecialista({ parecer: manual });
  ok(ultima && ultima.escrito === manual.html, 'escreve o documento salvo, sem passar pelo gerador');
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

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
  process.exit(falhas ? 1 : 0);
})();
