// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Lista lateral do módulo Destaques pela urgência (17/12/2026; pedido da equipe, "na hora H"):
//   • no topo, os itens com destaque ATIVO, na ordem da pauta — vermelho com destaque ativo por fazer, verde com
//     todos feitos (feito = análise gerada pela IA = explicação, voto Sim e voto Não; a orientação não é exigida);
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
  ${trecho(/function ehRequerimentoUrgencia\(p\) \{[\s\S]*?\n}/)}
  ${trecho(/function rotuloProjetoUrgenciado\(p\) \{[\s\S]*?\n}/)}
  ${trecho(/function destaqueFeito\(d\) \{[\s\S]*?\n}/)}
  ${trecho(/function estadoDestaquesItem\(p\) \{[\s\S]*?\n}/)}
  ${trecho(/function ordenarProposicoesPorDestaque\(props\) \{[\s\S]*?\n}/)}
  ${trecho(/function renderizarProposicoesSidebar\(\) \{[\s\S]*?\n}/)}
  ${trecho(/function destacarTermo\(texto, termo\) \{[\s\S]*?\n}/)}
  return { destaqueFeito, estadoDestaquesItem, renderizarProposicoesSidebar };`)(document, app, s => s || '');
// destaque gerado pela IA: explicação + votos Sim/Não (sem orientação)
const dest = (ativo, explicacao = '', orientacao = '', votos = !!explicacao) => ({ ativo, explicacao, orientacao, votoSim: votos ? 'Mantém o texto' : '', votoNao: votos ? 'Suprime' : '' });
const prop = (chave, destaques) => ({ chave, ementa: 'Ementa ' + chave, idCamara: 1, destaques });
app.sessaoAtual = { proposicoes: [
  prop('PL 1/2026', []),                                              // sem destaque
  prop('PL 2/2026', [dest(true, 'expl', 'SIM'), dest(true)]),         // pendente
  prop('PL 3/2026', [dest(false, 'x', 'NÃO'), dest(false)]),          // todos inativos
  prop('PL 4/2026', [dest(true, 'expl'), dest(false)]),                // pronto: gerado pela IA, sem orientação
  prop('MPV 5/2026', [dest(true, '  ', 'SIM', true)]),                 // explicação em branco: por fazer
  prop('PL 6/2026', [dest(true, 'expl', 'SIM', false)]),               // sem os votos Sim/Não: por fazer
  // REQ 4689/2026 (16/12/2026): urgência do PL 2338/2023 — usa o id do PL e trazia o DTQ do PL
  { ...prop('REQ-4689-2026', [dest(true)]), sigla: 'REQ', projetoUrgenciado: { sigla: 'PL', numero: '2338', ano: '2023' } },
] };
const chaves = () => [...document.querySelectorAll('.prop-item')].map(e => e.getAttribute('data-chave'));
const classe = ch => document.querySelector(`.prop-item[data-chave="${ch}"]`).getAttribute('class');
const cont = ch => document.querySelector(`.prop-item[data-chave="${ch}"] .prop-item-count`).textContent;

F.renderizarProposicoesSidebar();
ok(chaves().join() === 'PL 2/2026,PL 4/2026,MPV 5/2026,PL 6/2026,PL 1/2026,PL 3/2026,REQ-4689-2026', `com destaque ativo no topo, cada grupo na ordem da pauta (${chaves().join(' · ')})`);
ok(/prop-pendente/.test(classe('PL 2/2026')) && cont('PL 2/2026') === '1/2 feitos', 'destaque ativo por fazer: vermelho, "1/2 feitos"');
ok(/prop-pronto/.test(classe('PL 4/2026')) && cont('PL 4/2026') === '1/1 feitos', 'todos os ativos gerados pela IA: verde, mesmo sem orientação (o inativo não conta)');
ok(/prop-pendente/.test(classe('MPV 5/2026')), 'explicação só com espaços não conta como feita');
ok(/prop-pendente/.test(classe('PL 6/2026')), 'explicação sem os votos Sim/Não ainda não é feito');
ok(/prop-sem/.test(classe('PL 1/2026')) && /prop-sem/.test(classe('PL 3/2026')) && cont('PL 3/2026') === '0/2', 'sem destaque ou todos inativos: embaixo, em cinza');
ok(/prop-sem/.test(classe('REQ-4689-2026')) && cont('REQ-4689-2026') === '–', 'requerimento de urgência: embaixo, em cinza, sem contagem — o destaque gravado nele era do PL urgenciado');
ok(/os destaques estão no PL 2338\/2023/i.test(document.querySelector('.prop-item[data-chave="REQ-4689-2026"]').getAttribute('title')), 'a dica do item aponta o projeto urgenciado');
ok(document.querySelector('.prop-separador')?.textContent === 'Sem destaque ativo', 'separador entre os grupos');
// o último ativo do PL 2 é feito; o do PL 4 é votado → o PL 4 desce
const p2 = app.sessaoAtual.proposicoes[1]; Object.assign(p2.destaques[1], { explicacao: 'agora', votoSim: 's', votoNao: 'n' });
app.sessaoAtual.proposicoes[3].destaques[0].ativo = false;
F.renderizarProposicoesSidebar();
ok(/prop-pronto/.test(classe('PL 2/2026')) && cont('PL 2/2026') === '2/2 feitos', 'feito o último destaque: o item fica verde');
ok(chaves().join() === 'PL 2/2026,MPV 5/2026,PL 6/2026,PL 1/2026,PL 3/2026,PL 4/2026,REQ-4689-2026', `todos os destaques do item inativos: ele desce para o grupo de baixo, na ordem da pauta (${chaves().join(' · ')})`);
app.buscaProposicoes = 'mpv';
F.renderizarProposicoesSidebar();
ok(chaves().join() === 'MPV 5/2026' && !document.querySelector('.prop-separador'), 'a busca continua filtrando, sem separador vazio');
ok(/mostrarToast\('Análise gerada com sucesso!'/.test(src) && /await salvarSessao\(app\.sessaoAtual\);\n[^\n]*\n\s+try \{ renderizarProposicoesSidebar\(\); \} catch \(_\) \{\}\n\s+mostrarToast\('Análise gerada com sucesso!'/.test(src), 'gerar a análise pela IA atualiza a lista na hora');
ok(/async function salvarDestaque\(sessao, prop, d\) \{\n\s+\/\/ a cor e a posição[^\n]*\n\s+try \{ if \(sessao === app\.sessaoAtual\) renderizarProposicoesSidebar\(\)/.test(src), 'salvar o destaque (inclusive o salvamento automático) atualiza a lista na hora');
ok(/if \(prop\.idCamara && !prop\.ultimaSync && !ehRequerimentoUrgencia\(prop\)\) atualizarDestaques\(\)/.test(src), 'o requerimento de urgência não busca destaques ao ser aberto');
ok(/if \(ehRequerimentoUrgencia\(prop\)\) \{\n\s+mostrarToast\(`Requerimento de urgência não recebe destaque/.test(src), 'nem pelo botão "Atualizar Destaques"');
ok(/const todos  = ehRequerimentoUrgencia\(prop\) \? \[\]/.test(src), 'na tela do requerimento, os destaques antigos (do projeto) não aparecem');
const css = fs.readFileSync(path.join(RAIZ, 'panel.css'), 'utf8');
ok(/\.prop-item\.prop-pendente \{[^}]*#e05252/.test(css) && /\.prop-item\.prop-pronto \{[^}]*#2fb36f/.test(css) && /\.prop-item\.prop-sem \{[^}]*opacity/.test(css), 'cores no CSS: vermelho, verde e cinza');
console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
