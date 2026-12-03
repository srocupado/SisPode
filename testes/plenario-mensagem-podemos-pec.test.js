// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Plenário · mensagem "Itens do Podemos na Pauta" — PEC só quando o PRIMEIRO signatário é do Podemos (03/12/2026).
//
// PEC tem ao menos 171 assinaturas, e quase toda PEC traz alguém do Podemos entre elas: a mensagem listava como
// "do Podemos" PEC de outro partido. É a mesma regra que o módulo de Líderes já aplicava (02/12/2026).
//
// O que este teste trava (sem rede; as funções saem do analise.js):
//   1. PEC de autoria: entra só com o 1º signatário do Podemos, e a mensagem cita só ele (sem "Coautoria");
//   2. PEC apensada: a mesma regra; o apensado que não é PEC continua como era;
//   3. relatoria do Podemos continua pondo o item na lista, com a autoria que a pauta traz;
//   4. o que não é PEC não muda; PEC sem a ordem de assinatura (dados antigos) fica como era.
// Uso: node testes/plenario-mensagem-podemos-pec.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
const fn = nome => trecho(new RegExp(`(?:async )?function ${nome}\\([\\s\\S]*?\\n}`));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const state = { pauta: { periodo: '03/12/2026', itens: [] } };
const M = new Function('state', 'apelidoFallback', `
  ${trecho(/const ehSiglaPEC = [^\n]+/)}
  ${trecho(/const linhasAutoriaPEC = [^\n]+/)}
  ${['tipoLabel', 'relatoriaPodemos', 'itemDoPodemos', 'pecDeOutroPrimeiroSignatario', 'autoriaPodemosNaMensagem', 'apensadosPodemosNaMensagem', 'dataPautaCurta',
    'autoresPodemosPorPapel', 'linhasAutoriaPodemos', 'autoriaMsg', 'autoriaApensadoMsg', 'ementaLimpa', 'montarMensagemPropPartido'].map(fn).join('\n')}
  return { itemDoPodemos, montarMensagemPropPartido };`)(state, () => '');

const aut = (nome, ordem, isPodemos) => ({ nome, ordem, isPodemos, siglaPartido: isPodemos ? 'PODE' : 'PSD' });
const item = (ordem, sigla, numero, enr, extra = {}) => ({ ordem, sigla, numero: String(numero), ano: '2025', apelido: `Apelido ${numero}`, autorTexto: 'do Sr. Fulano - PSD/MA e outros', enriquecimento: { status: 'ok', ...enr }, ...extra });
const msg = itens => { state.pauta.itens = itens; return M.montarMensagemPropPartido(); };
const bloco = (r, n) => r.texto.split('\n\n').find(b => b.includes(`Item ${n}.`)) || '';

console.log('== 1. PEC de autoria ==');
{
  const outro = item(1, 'PEC', 17, { autoriaPodemos: true, autores: [aut('Fulano', 1, false), aut('Renata Abreu', 4, true), aut('Fábio Macedo', 90, true)] });
  const nossa = item(2, 'PEC', 18, { autoriaPodemos: true, autores: [aut('Renata Abreu', 1, true), aut('Fábio Macedo', 12, true), aut('Beltrano', 2, false)] });
  const r = msg([outro, nossa]);
  ok(!M.itemDoPodemos(outro) && M.itemDoPodemos(nossa) && r.total === 1 && !/PEC 17\/2025/.test(r.texto), 'PEC com deputados do Podemos entre as assinaturas, mas 1º signatário de outro partido, não entra na lista');
  ok(bloco(r, 2) === '*▪️ Item 2. PEC 18/2025* (Apelido 18)\n*Autoria: Renata Abreu*', 'PEC cujo 1º signatário é do Podemos entra, e a mensagem cita só ele (sem a linha de coautoria)');
}

console.log('\n== 2. PEC apensada ==');
{
  const apPecOutro = { siglaTipo: 'PEC', numero: 25, ano: 2022, ementa: 'Altera o art. 100.', autoriaPodemos: true, autores: [aut('Hildo Rocha', 1, false), aut('Nely Aquino', 33, true)] };
  const apPecNossa = { siglaTipo: 'PEC', numero: 27, ano: 2023, ementa: 'Altera o art. 101.', autoriaPodemos: true, autores: [aut('Nely Aquino', 1, true), aut('Rafael Fera', 40, true)] };
  const apPl = { siglaTipo: 'PL', numero: 99, ano: 2024, ementa: 'Dispõe sobre coisa.', autoriaPodemos: true, autores: [aut('Sicrano', 1, false), aut('Tiago Dimas', 2, true)] };
  const soOutro = item(3, 'PEC', 231, { autoriaPodemos: false, autores: [aut('Fulano', 1, false)], apensadosPodemos: [apPecOutro] });
  const misto = item(4, 'PEC', 232, { autoriaPodemos: false, autores: [aut('Fulano', 1, false)], apensadosPodemos: [apPecOutro, apPecNossa] });
  const plComAp = item(5, 'PL', 300, { autoriaPodemos: false, autores: [aut('Fulano', 1, false)], apensadosPodemos: [apPl] });
  const r = msg([soOutro, misto, plComAp]);
  ok(!M.itemDoPodemos(soOutro) && r.total === 2 && !/PEC 231\/2025/.test(r.texto), 'item cujo único vínculo é PEC apensada de outro 1º signatário sai da lista');
  ok(bloco(r, 4) === '*▪️ Item 4. PEC 232/2025* (Apelido 232)\n*Autoria: do Sr. Fulano - PSD/MA e outros*\nApensado:\n* *PEC 27/2023* (Altera o art. 101)\n    *Autoria: Nely Aquino*',
    'das PECs apensadas, só a de 1º signatário do Podemos é listada, com o nome dele');
  ok(/\* \*PL 99\/2024\* \(Dispõe sobre coisa\)\n    \*Coautoria: Tiago Dimas\*/.test(bloco(r, 5)), 'apensado que não é PEC continua como era: coautoria do Podemos conta');
}

console.log('\n== 3. relatoria ==');
{
  const rel = item(6, 'PEC', 40, { autoriaPodemos: true, autores: [aut('Fulano', 1, false), aut('Renata Abreu', 4, true)] }, { relator: { nome: 'Dep. Rodrigo  Gambale', partido: 'PODE' } });
  const r = msg([rel]);
  ok(r.total === 1 && bloco(r, 6) === '*▪️ Item 6. PEC 40/2025* (Apelido 40)\n*Autoria: do Sr. Fulano - PSD/MA e outros*\n*Relatoria: Dep. Rodrigo Gambale*',
    'PEC relatada pelo Podemos continua na lista; a autoria mostrada é a da pauta, não os signatários do Podemos');
}

console.log('\n== 4. o que não muda ==');
{
  const pl = item(7, 'PL', 2475, { autoriaPodemos: true, autores: [aut('Célio Studart', 1, false), aut('Felipe Becari', 4, true), aut('Delegado Bruno Lima', 6, true)] });
  const plNosso = item(8, 'PLP', 10, { autoriaPodemos: true, autores: [aut('Renata Abreu', 1, true), aut('Fábio Macedo', 2, true)] });
  const pecSemOrdem = item(9, 'PEC', 50, { autoriaPodemos: true, autores: [{ nome: 'Renata Abreu', isPodemos: true }, { nome: 'Fulano', isPodemos: false }] });
  const r = msg([pl, plNosso, pecSemOrdem]);
  ok(r.total === 3 && /\*Coautoria: Felipe Becari, Delegado Bruno Lima\*/.test(bloco(r, 7)) && /\*Autoria: Renata Abreu\*\n\*Coautoria: Fábio Macedo\*/.test(bloco(r, 8)), 'projeto de lei: coautoria do Podemos continua contando, com as duas linhas');
  ok(/\*Autoria: Renata Abreu\*/.test(bloco(r, 9)), 'PEC sem a ordem de assinatura (dados antigos): não dá para saber quem assinou primeiro, fica como era');
  ok(/^\*Itens do Podemos na Pauta de 3\/12\/2026\*/.test(r.texto), 'o cabeçalho da mensagem é o de sempre');
}

console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
