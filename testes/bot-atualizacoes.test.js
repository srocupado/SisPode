// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · /atualizacoes (14/12/2026): o "Verificar atualizações" do painel pelo bot. Pedido da Liderança: "verifica se a
// atual pauta tem projetos desatualizados" caía na busca de pauta nova no site (verificar_pauta).
// Uso: node testes/bot-atualizacoes.test.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const A = require(path.join(RAIZ, 'bot', 'src', 'auto.js'));

const t1 = A.textoAtualizacoesPauta('Pauta X', { verificadas: 3, novos: [{ item: 'PL 1/2026', parecer: 'PRLP 2 (12/12/2026)', editadaPor: 'Fulana' }], inconclusas: ['PL 2/2026'], semNota: 1 });
ok(/⚠️ 1 de 3 nota\(s\) podem estar \*desatualizadas\*:\n• PL 1\/2026: PRLP 2 \(12\/12\/2026\) \(nota editada por Fulana\)/.test(t1), 'nota com parecer novo: lista a matéria e o documento novo');
ok(/Não consegui verificar.*PL 2\/2026/.test(t1) && /1 projeto\(s\) da pauta ainda sem nota/.test(t1), 'o que não deu para verificar e os projetos sem nota');
ok(/✅ As 4 notas de projeto estão em dia/.test(A.textoAtualizacoesPauta('P', { verificadas: 4, novos: [], inconclusas: [] })), 'tudo em dia');
ok(/Nenhuma nota de projeto/.test(A.textoAtualizacoesPauta('P', { verificadas: 0, novos: [], inconclusas: [] })), 'pauta sem nota de projeto');

const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
const ag = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'agente.js'), 'utf8');
const wk = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
ok(/bot\.command\('atualizacoes', cmdAtualizacoes\)/.test(idx) && /\{ command: 'atualizacoes'/.test(idx) && /'\/atualizacoes — /.test(idx), 'comando, menu e ajuda');
ok(/case 'verificar_atualizacoes': return cmdAtualizacoes\(ctx\)/.test(idx) && /'verificar_atualizacoes'/.test(ag) && /"verificar_atualizacoes" \{\}:.*desatualizad/.test(ag),
  'pergunta em texto livre ("projetos desatualizados?") tem ação própria no agente, separada de buscar pauta nova');
ok(/soVerificar: true/.test(wk) && /if \(soVerificar\) continue;/.test(wk), 'o worker só verifica: nada é regerado');
console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
