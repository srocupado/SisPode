// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Lista lateral do módulo Destaques pela urgência (17/12/2026; pedido da equipe, "na hora H"):
//   • no topo, os itens com destaque ATIVO, na ordem da pauta — vermelho com destaque ativo por fazer, verde com
//     todos feitos (feito = explicação e orientação preenchidas);
//   • abaixo, em cinza, os itens sem destaque ou com todos inativos; o item cujo último destaque ativo é votado desce.
// Uso: node testes/destaques-lista-urgencia.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'panel.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { parseHTML } = require(path.join(RAIZ, 'bot', 'node_modules', 'linkedom'));
const { document } = parseHTML('<!doctype html><html><body><div id="lista-proposicoes"></div><div id="busca-wrapper"></div><div id="add-prop-wrapper"></div></body></html>');
const app = { sessaoAtual: null, proposicaoAtiva: null, buscaProposicoes: '' };
const F = new Function('document', 'app', 'limparEmentaCamara', `
  ${trecho(/function destaqueFeito\(d\) \{[\s\S]*?\n}/)}
  ${trecho(/function estadoDestaquesItem\(p\) \{[\s\S]*?\n}/)}
  ${trecho(/function ordenarProposicoesPorDestaque\(props\) \{[\s\S]*?\n}/)}
  ${trecho(/function renderizarProposicoesSidebar\(\) \{[\s\S]*?\n}/)}
  ${trecho(/function destacarTermo\(texto, termo\) \{[\s\S]*?\n}/)}
  return { destaqueFeito, estadoDestaquesItem, renderizarProposicoesSidebar };`)(document, app, s => s || '');
const dest = (ativo, explicacao = '', orientacao = '') => ({ ativo, explicacao, orientacao });
const prop = (chave, destaques) => ({ chave, ementa: 'Ementa ' + chave, idCamara: 1, destaques });
app.sessaoAtual = { proposicoes: [
  prop('PL 1/2026', []),                                              // sem destaque
  prop('PL 2/2026', [dest(true, 'expl', 'SIM'), dest(true)]),         // pendente
  prop('PL 3/2026', [dest(false, 'x', 'NÃO'), dest(false)]),          // todos inativos
  prop('PL 4/2026', [dest(true, 'expl', 'NÃO'), dest(false)]),        // pronto
  prop('MPV 5/2026', [dest(true, '  ', 'SIM')]),                       // explicação em branco: por fazer
] };
const chaves = () => [...document.querySelectorAll('.prop-item')].map(e => e.getAttribute('data-chave'));
const classe = ch => document.querySelector(`.prop-item[data-chave="${ch}"]`).getAttribute('class');
const cont = ch => document.querySelector(`.prop-item[data-chave="${ch}"] .prop-item-count`).textContent;

F.renderizarProposicoesSidebar();
ok(chaves().join() === 'PL 2/2026,PL 4/2026,MPV 5/2026,PL 1/2026,PL 3/2026', `com destaque ativo no topo, cada grupo na ordem da pauta (${chaves().join(' · ')})`);
ok(/prop-pendente/.test(classe('PL 2/2026')) && cont('PL 2/2026') === '1/2 feitos', 'destaque ativo por fazer: vermelho, "1/2 feitos"');
ok(/prop-pronto/.test(classe('PL 4/2026')) && cont('PL 4/2026') === '1/1 feitos', 'todos os ativos feitos: verde (o inativo não conta)');
ok(/prop-pendente/.test(classe('MPV 5/2026')), 'explicação só com espaços não conta como feita');
ok(/prop-sem/.test(classe('PL 1/2026')) && /prop-sem/.test(classe('PL 3/2026')) && cont('PL 3/2026') === '0/2', 'sem destaque ou todos inativos: embaixo, em cinza');
ok(document.querySelector('.prop-separador')?.textContent === 'Sem destaque ativo', 'separador entre os grupos');
// o último ativo do PL 2 é feito; o do PL 4 é votado → o PL 4 desce
const p2 = app.sessaoAtual.proposicoes[1]; p2.destaques[1].explicacao = 'agora'; p2.destaques[1].orientacao = 'Liberado';
app.sessaoAtual.proposicoes[3].destaques[0].ativo = false;
F.renderizarProposicoesSidebar();
ok(/prop-pronto/.test(classe('PL 2/2026')) && cont('PL 2/2026') === '2/2 feitos', 'feito o último destaque: o item fica verde');
ok(chaves().join() === 'PL 2/2026,MPV 5/2026,PL 1/2026,PL 3/2026,PL 4/2026', `todos os destaques do item inativos: ele desce para o grupo de baixo, na ordem da pauta (${chaves().join(' · ')})`);
app.buscaProposicoes = 'mpv';
F.renderizarProposicoesSidebar();
ok(chaves().join() === 'MPV 5/2026' && !document.querySelector('.prop-separador'), 'a busca continua filtrando, sem separador vazio');
ok(/async function salvarDestaque\(sessao, prop, d\) \{\n\s+\/\/ a cor e a posição[^\n]*\n\s+try \{ if \(sessao === app\.sessaoAtual\) renderizarProposicoesSidebar\(\)/.test(src), 'salvar o destaque (inclusive o salvamento automático) atualiza a lista na hora');
const css = fs.readFileSync(path.join(RAIZ, 'panel.css'), 'utf8');
ok(/\.prop-item\.prop-pendente \{[^}]*#e05252/.test(css) && /\.prop-item\.prop-pronto \{[^}]*#2fb36f/.test(css) && /\.prop-item\.prop-sem \{[^}]*opacity/.test(css), 'cores no CSS: vermelho, verde e cinza');
console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
