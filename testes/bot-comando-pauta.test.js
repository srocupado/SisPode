// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: /pauta manda o PDF da pauta em uso (26/12/2026); a lista para escolher a pauta virou /trocarpauta.
// Quem digitava /pauta esperava o PDF. O /exportar segue valendo, fora do menu e da ajuda.
// Uso: node testes/bot-comando-pauta.test.js
const fs = require('fs'), path = require('path');
const ler = f => fs.readFileSync(path.join(__dirname, '..', 'bot', f), 'utf8');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const idx = ler('index.js');

// os registros de verdade: bot.command(<nome ou lista>, <função>)
const dono = {}, repetidos = [];
for (const m of idx.matchAll(/^bot\.command\((\[[^\]]+\]|'[^']+'),\s*([\w$]+|async)/gm)) {
  for (const [, nome] of m[1].matchAll(/'([^']+)'/g)) { if (dono[nome]) repetidos.push(nome); dono[nome] = m[2]; }
}
const corpo = nome => { const i = idx.indexOf(`async function ${nome}(`); return idx.slice(i, idx.indexOf('\n}', i)); };
ok(dono.pauta === 'cmdExportar' && /exportarPdfPauta\(/.test(corpo('cmdExportar')) && /replyWithDocument/.test(corpo('cmdExportar')), '/pauta gera e envia o PDF da pauta em uso');
ok(dono.exportar === 'cmdExportar', '/exportar, o nome antigo, continua funcionando');
ok(dono.trocarpauta === 'cmdTrocarPauta' && /pusar:/.test(corpo('cmdTrocarPauta')) && /'pbusca'/.test(corpo('cmdTrocarPauta')), '/trocarpauta lista as pautas para escolher e busca on-line');
ok(!repetidos.length, 'nenhum comando registrado duas vezes' + (repetidos.length ? ': ' + repetidos.join(', ') : ''));

const menu = [...idx.slice(idx.indexOf('const MENU_COMANDOS = ['), idx.indexOf('const MENU_REVISAR ')).matchAll(/command: '(\w+)',\s*description: '([^']+)'/g)].map(m => [m[1], m[2]]);
const d = Object.fromEntries(menu);
ok(/PDF/.test(d.pauta || '') && /Escolher outra pauta/.test(d.trocarpauta || '') && !d.exportar, 'menu do Telegram: /pauta é o PDF, /trocarpauta escolhe, /exportar não aparece');
ok(menu.every(([c, t]) => /^[a-z0-9_]{1,32}$/.test(c) && t.length <= 256), 'nomes e descrições nos limites do Telegram');
ok(/'\/pauta — PDF institucional/.test(idx) && /'\/trocarpauta — lista as pautas/.test(idx), 'a /ajuda explica os dois');

// nenhuma orientação ao usuário manda para o comando errado
const textos = ['index.js', 'src/auto.js', 'src/agente.js', 'GUIA-ANALISTA.md'].map(ler).join('\n').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l));
ok(!textos.some(l => /\/exportar\b/.test(l)), 'nenhuma mensagem ainda manda usar o /exportar');
ok(!textos.some(l => /(escolh|trocar de pauta|expirada|Buscar on-line)[^|]*[^r]\/pauta\b(?!`? \(PDF)/i.test(l) && !/toque numa para USAR|escolher qual usar/.test(l)), 'escolher ou trocar de pauta nunca aponta para o /pauta');
ok(/case 'escolher_pauta':\s*return cmdTrocarPauta/.test(idx) && /case 'exportar':\s*return cmdExportar/.test(idx), 'em linguagem natural, cada pedido vai para o comando certo');

console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
process.exit(falhas ? 1 : 0);
