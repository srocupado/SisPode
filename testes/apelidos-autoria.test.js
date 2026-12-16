// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Apelidos com a condição do Podemos no título (14/12/2026; pedido da Liderança):
//   ▪️ *PRC 71/2025, DE AUTORIA DO DEP. GILBERTO NASCIMENTO* (apelido) · ▪️ *PLP 131/2026, RELATADO PELO DEP. MARANGONI* (…)
// Autoria = 1º signatário ou signatário único do Podemos (coautoria fora); relatoria = relator do Podemos em
// Plenário; os dois juntos com "E"; "DA DEP." / "PELA DEP." para as deputadas. Painel (analise.js) e bot
// (anúncio da convocação, bot/src/autoria-podemos.js) com o mesmo texto.
// Uso: node testes/apelidos-autoria.test.js
const path = require('path'), fs = require('fs');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

console.log('== painel (mensagem dos apelidos) ==');
const src = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
const trecho = re => { const m = re.exec(src); if (!m) throw new Error('trecho não achado: ' + re); return m[0]; };
const state = { generoPodemos: null };
const P = new Function('state', `
  const tipoLabel = s => s;
  ${trecho(/function relatoriaPodemos\(it\) \{[\s\S]*?\n\}/)}
  ${trecho(/const _chaveNomeDep = [^\n]*/)}
  ${trecho(/function _ehDeputada\([\s\S]*?\n\}/)}
  ${trecho(/function autorPrincipalPodemos\([\s\S]*?\n\}/)}
  ${trecho(/function condicaoPodemosNoTitulo\([\s\S]*?\n\}/)}
  const ehMPV = it => it.sigla === 'MPV';
  ${trecho(/function _podeTerRetornoSenado\(it\) \{[\s\S]*?\n\}/)}
  ${trecho(/function especieRetornoSenado\(it\) \{[\s\S]*?\n\}/)}
  ${trecho(/function rotuloProjetoVotado\(it\) \{[\s\S]*?\n\}/)}
  ${trecho(/function tituloVotacao\(it\) \{[\s\S]*?\n\}/)}
  ${trecho(/function montarMensagemApelidos\(\) \{[\s\S]*?\n\}/)}
  return { condicaoPodemosNoTitulo, montarMensagemApelidos };`)(state);
state.generoPodemos = { idsF: new Set(['204512']), porNome: new Map([['renata abreu', '204512'], ['marangoni', '220648']]) };
const aut = (nome, ordem, isPodemos, id) => ({ nome, ordem, isPodemos, idDeputado: id });
state.pauta = { itens: [
  { tipoCategoria: 'requerimento', sigla: 'REQ', numero: '4635', ano: '2026', projetoUrgenciado: { sigla: 'PDL', numero: '1293', ano: '2026' }, analise: { apelido: 'Susta consulta pública' },
    enriquecimento: { autores: [aut('Gilson Daniel', 1, true, '220600')] } },
  { tipoCategoria: 'projeto', sigla: 'PL', numero: '5389', ano: '2019', analise: { apelido: 'Taxas metrológicas' },
    enriquecimento: { autores: [aut('Rubens Bueno', 1, false, '73466'), aut('Marreca Filho', 2, true, '204566')] } },
  { tipoCategoria: 'projeto', sigla: 'PLP', numero: '131', ano: '2026', relator: { nome: 'Marangoni', partido: 'PODE', uf: 'SP' }, analise: { apelido: 'Transição tributária' },
    enriquecimento: { autores: [aut('Carlos Henrique Gaguim', 1, false, '1')] } },
  { tipoCategoria: 'projeto', sigla: 'PL', numero: '1', ano: '2026', relator: { nome: 'Marangoni', partido: 'PODE' }, apelido: 'Teste',
    enriquecimento: { autores: [aut('Renata Abreu', 1, true, '204512'), aut('Fulano', 2, false, '9')] } },
  { tipoCategoria: 'redacao_final', sigla: 'PL', numero: '2', ano: '2026', relator: { nome: 'Renata Abreu', partido: 'PODE' }, apelido: 'Outro',
    enriquecimento: { autores: [aut('Beltrano', 1, false, '8')] } },
  { tipoCategoria: 'projeto', sigla: 'PL', numero: '3', ano: '2026', apelido: 'Sem ordem', enriquecimento: { autores: [{ nome: 'Gilberto Nascimento', isPodemos: true, idDeputado: '5' }] } },
] };
const L = P.montarMensagemApelidos().texto.split('\n');
ok(L[0] === '▪️ *Urgência ao PDL 1293/2026, DE AUTORIA DO DEP. GILSON DANIEL* (Susta consulta pública)', 'urgência: a autoria é a do projeto urgenciado (exemplo do PDL 1293/2026)');
ok(L[1] === '▪️ *PL 5389/2019* (Taxas metrológicas)', 'coautoria (o Podemos assina em 2º) fica de fora');
ok(L[2] === '▪️ *PLP 131/2026, RELATADO PELO DEP. MARANGONI* (Transição tributária)', 'relatoria do Podemos em Plenário');
ok(L[3] === '▪️ *PL 1/2026, DE AUTORIA DA DEP. RENATA ABREU E RELATADO PELO DEP. MARANGONI* (Teste)', 'autora e relator: os dois, com "DA DEP." para a deputada');
ok(L[4] === '▪️ *Redação Final do PL 2/2026, RELATADO PELA DEP. RENATA ABREU* (Outro)', 'relatora: "RELATADO PELA DEP."');
ok(L[5] === '▪️ *PL 3/2026, DE AUTORIA DO DEP. GILBERTO NASCIMENTO* (Sem ordem)', 'sem a ordem de assinatura na API: vale o signatário único do Podemos');
state.generoPodemos = null;
ok(P.condicaoPodemosNoTitulo(state.pauta.itens[3]) === ', DE AUTORIA DO DEP. RENATA ABREU E RELATADO PELO DEP. MARANGONI', 'sem o cadastro da Câmara (consulta falhou): "DO DEP." — o título sai do mesmo jeito');
ok(/await carregarGeneroPodemos\(\);\n\s+const \{ texto, total \} = montarMensagemApelidos\(\);/.test(src), 'o botão de copiar os apelidos lê o gênero antes de montar a mensagem');
ok(/carregarGeneroPodemos === 'function'\) await carregarGeneroPodemos\(\)/.test(fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8')), 'a rotina automática do bot também');

console.log('\n== bot (anúncio da convocação) ==');
const A = require(path.join(RAIZ, 'bot', 'src', 'autoria-podemos.js'));
ok(A.textoCondicao({ autor: { nome: 'Gilson Daniel' } }) === ', DE AUTORIA DO DEP. GILSON DANIEL', 'autoria');
ok(A.textoCondicao({ autor: { nome: 'Renata Abreu', feminino: true }, relator: { nome: 'Marangoni' } }) === ', DE AUTORIA DA DEP. RENATA ABREU E RELATADO PELO DEP. MARANGONI', 'autora e relator');
ok(A.textoCondicao({}) === '', 'sem Podemos: nada');
const ids = new Set(['204566', '204512']);
ok(A.autorPrincipal([{ ordemAssinatura: 2, nome: 'Marreca Filho', uri: '/deputados/204566' }, { ordemAssinatura: 1, nome: 'Rubens Bueno', uri: '/deputados/73466' }], ids) === null, 'bot: coautoria fica de fora');
ok(A.autorPrincipal([{ ordemAssinatura: 1, nome: 'Renata Abreu', uri: '/deputados/204512' }], ids).nome === 'Renata Abreu', 'bot: 1º signatário do Podemos');

(async () => {
  const resp = d => ({ ok: true, status: 200, json: async () => ({ dados: d }) });
  global.fetch = async url => {
    url = String(url);
    if (/siglaSexo=F/.test(url)) return resp([{ id: 204512, nome: 'Renata Abreu' }]);
    if (/deputados\?siglaPartido=PODE/.test(url)) return resp([{ id: 204512, nome: 'Renata Abreu' }, { id: 220648, nome: 'Marangoni' }, { id: 220600, nome: 'Gilson Daniel' }]);
    if (/proposicoes\?siglaTipo=PDL&numero=1293/.test(url)) return resp([{ id: 2660963 }]);
    if (/proposicoes\/2660963\/autores/.test(url)) return resp([{ ordemAssinatura: 1, nome: 'Gilson Daniel', uri: '/deputados/220600' }]);
    if (/proposicoes\?siglaTipo=PLP&numero=131/.test(url)) return resp([{ id: 2623565 }]);
    if (/proposicoes\/2623565\/autores/.test(url)) return resp([{ ordemAssinatura: 1, nome: 'Carlos Henrique Gaguim', uri: '/deputados/1' }]);
    if (/proposicoes\?siglaTipo=PL&numero=9/.test(url)) return resp([{ id: 9 }]);
    if (/proposicoes\/9\/autores/.test(url)) return resp([{ ordemAssinatura: 1, nome: 'Renata Abreu', uri: '/deputados/204512' }]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  A._limpar();
  ok(await A.condicaoDoItem({ sigla: 'REQ', numero: '4635', ano: '2026', alvo: { sigla: 'PDL', numero: '1293', ano: '2026' } }) === ', DE AUTORIA DO DEP. GILSON DANIEL', 'bot: urgência com a autoria do projeto urgenciado');
  ok(await A.condicaoDoItem({ sigla: 'PLP', numero: '131', ano: '2026', relator: 'Marangoni', relatorId: '220648' }) === ', RELATADO PELO DEP. MARANGONI', 'bot: relator do Podemos pela API (id)');
  ok(await A.condicaoDoItem({ sigla: 'PLP', numero: '131', ano: '2026', relator: 'Marangoni', relPartido: 'PODE' }) === ', RELATADO PELO DEP. MARANGONI', 'bot: relator do Podemos pela página da sessão (nome e partido)');
  ok(await A.condicaoDoItem({ sigla: 'PL', numero: '9', ano: '2026', relator: 'Renata Abreu', relPartido: 'PODE' }) === ', DE AUTORIA DA DEP. RENATA ABREU E RELATADO PELA DEP. RENATA ABREU', 'bot: deputada como autora e relatora');
  global.fetch = async () => { throw new Error('rede fora'); }; A._limpar();
  ok(await A.condicaoDoItem({ sigla: 'PL', numero: '9', ano: '2026' }) === '', 'bot: Câmara fora — o anúncio sai sem a condição');
  const C = require(path.join(RAIZ, 'bot', 'src', 'convocacao.js'));
  ok(C.linhaItem({ sigla: 'PRC', numero: '71', ano: '2025', condicao: ', DE AUTORIA DO DEP. GILBERTO NASCIMENTO' }, 'Bancada Cristã', 29) === '29. PRC 71/2025, DE AUTORIA DO DEP. GILBERTO NASCIMENTO (Bancada Cristã)', 'a linha do anúncio');
  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
