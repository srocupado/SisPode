// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Módulo de Destaques: a mensagem que o botão do WhatsApp copia.
//
// Formato pedido pela Liderança em 10/12/2026 (antes saía "*VOTAÇÃO NOMINAL:*" e, na linha de baixo, o
// cabeçalho do destaque sem negrito):
//
//   *VOTAÇÃO NOMINAL*
//   (linha em branco)
//   *DTQ 1 - Fdr PSOL-REDE - Destaque para Votação em Separado do art. 13 do substitutivo, apresentado ao PL 5478/2025.*
//   (linha em branco)
//   explicação
//   (linha em branco)
//   *Orientação:* …
//
// Uso: node testes/destaque-zap.test.js
const fs = require('fs'), path = require('path');
const fonte = fs.readFileSync(path.join(__dirname, '..', 'panel.js'), 'utf8');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const m = fonte.match(/\nfunction textoZapDestaque\(d\) \{[\s\S]*?\n\}\n/);
ok(!!m, 'a função textoZapDestaque existe em panel.js');
const textoZapDestaque = m ? new Function(`${m[0]}; return textoZapDestaque;`)() : () => '';

console.log('\n== 1. o formato ==');
const d = { numero: 'DTQ 1', autoria: 'Fdr PSOL-REDE', descricao: 'Destaque para Votação em Separado do art. 13 do substitutivo, apresentado ao PL 5478/2025.',
  explicacao: 'O Ministério da Saúde pode gerenciar licitações para registro de preços de bens de saúde destinados a estados e municípios sem exigir quantitativo próprio.', orientacao: '' };
const t = textoZapDestaque(d), L = t.split('\n');
ok(L[0] === '*VOTAÇÃO NOMINAL*' && !/NOMINAL:/.test(t), '"VOTAÇÃO NOMINAL" em negrito, sem os dois-pontos');
ok(L[1] === '', 'linha em branco depois de "VOTAÇÃO NOMINAL"');
ok(L[2] === '*DTQ 1 - Fdr PSOL-REDE - Destaque para Votação em Separado do art. 13 do substitutivo, apresentado ao PL 5478/2025.*', 'cabeçalho do destaque (número, autoria e descrição) em negrito');
ok(L[3] === '' && L[4] === d.explicacao && L[5] === '' && L[6] === '*Orientação:* ' && L.length === 7, 'depois: linha em branco, a explicação, linha em branco e "Orientação:"');
ok(textoZapDestaque({ ...d, orientacao: 'NÃO' }).endsWith('\n*Orientação:* NÃO'), 'a orientação preenchida vai depois de "Orientação:"');

console.log('\n== 2. o negrito não quebra ==');
const sujo = textoZapDestaque({ numero: ' DTQ 2 ', autoria: 'PL', descricao: 'Destaque para votação\nem separado do art. 5º. ', explicacao: 'x' }).split('\n');
ok(sujo[2] === '*DTQ 2 - PL - Destaque para votação em separado do art. 5º.*', 'espaço nas pontas e quebra de linha na descrição: o cabeçalho fica numa linha, sem espaço colado ao asterisco');
const semDesc = textoZapDestaque({ numero: 'DTQ 3', autoria: 'Podemos', descricao: '', explicacao: 'x' }).split('\n');
ok(semDesc[2] === '*DTQ 3 - Podemos*', 'sem descrição: o cabeçalho não termina em " - " (o negrito não fecharia)');
ok(textoZapDestaque({ numero: 'DTQ 4', autoria: 'PT', descricao: 'y', explicacao: '' }).split('\n')[4] === '_(explicação não preenchida)_', 'sem explicação: o aviso de que falta preencher continua');

console.log('\n== 3. o botão usa a função ==');
ok(/async function exportarWhatsapp\(\) \{[\s\S]{0,200}const texto = textoZapDestaque\(d\);/.test(fonte) && !/VOTAÇÃO NOMINAL:/.test(fonte), 'exportarWhatsapp copia o texto de textoZapDestaque; o formato antigo saiu do arquivo');

console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
