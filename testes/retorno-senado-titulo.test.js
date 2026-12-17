// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Retorno do Senado no título do item (15/12/2026; pedido da equipe): o PL 6461/2019 voltou do Senado com
// emenda e a lista saía "▪️ *PL 6461/2019* (…)", mas o que se vota é a emenda do Senado — o título passa a ser
// "Emenda do Senado Federal ao PL 6461/2019" (apelidos, itens do Podemos, PDF e Word, e o bot, que usa as
// mesmas funções). A fonte é a tramitação da Câmara (tramitações reais em testes/fixtures).
// Uso: node testes/retorno-senado-titulo.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
const fn = nome => trecho(new RegExp(`(?:async )?function ${nome}\\([\\s\\S]*?\\n}`));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const fix = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `tramitacoes-${n}.json`), 'utf8'));

let respostas = {}, chamadas = 0;
const R = new Function('fetchJsonCamara', `
  const API_BASE = 'https://api';
  const tipoLabel = s => s;
  const ehMPV = it => it.sigla === 'MPV';
  ${['retornoSenadoDeTramitacoes', '_podeTerRetornoSenado', 'prepararRetornoSenado', 'especieRetornoSenado', 'rotuloProjetoVotado', 'tituloVotacao'].map(fn).join('\n')}
  return { retornoSenadoDeTramitacoes, prepararRetornoSenado, especieRetornoSenado, tituloVotacao };`)(async url => {
  chamadas++;
  const id = url.match(/proposicoes\/(\d+)\//)[1];
  if (respostas[id] instanceof Error) throw respostas[id];
  return { dados: respostas[id] || [] };
});

console.log('== tramitação → espécie ==');
const r6461 = R.retornoSenadoDeTramitacoes(fix('pl-6461-2019'));
ok(r6461 && r6461.especie === 'Emenda do Senado Federal' && r6461.data === '2026-12-04', `PL 6461/2019 ("em revisão e com emenda"): ${JSON.stringify(r6461)}`);
const r1242 = R.retornoSenadoDeTramitacoes(fix('pl-1242-2026'));
ok(r1242 && r1242.especie === 'Substitutivo do Senado Federal', `PL 1242/2026 ("nos termos do substitutivo"): ${JSON.stringify(r1242)}`);
const t2979 = fix('pl-2979-2023');
const r2979 = R.retornoSenadoDeTramitacoes(t2979.filter(t => t.sequencia < 78));
ok(r2979 && r2979.especie === 'Emenda do Senado Federal' && r2979.data === '2026-07-16', `PL 2979/2023 até a véspera da votação (ofício com emenda + "Apresentação da EMS"): ${JSON.stringify(r2979)}`);
ok(R.retornoSenadoDeTramitacoes(t2979) === null, 'PL 2979/2023 depois de 09/12 (emenda rejeitada, "Vai à sanção"): sem retorno pendente');
ok(R.retornoSenadoDeTramitacoes(fix('pl-2500-2025')) === null, 'PL 2500/2025 (acabou de ir ao Senado): sem retorno');
const t = (sequencia, despacho) => ({ sequencia, dataHora: '2026-01-0' + sequencia + 'T10:00', despacho });
ok(R.retornoSenadoDeTramitacoes([t(1, 'A matéria vai ao Senado Federal (PL 1-A/2026).'), t(2, 'Recebido o Ofício que comunica que o Senado Federal aprovou, em revisão e com emendas, o Projeto de Lei nº 1, de 2026, que "Dispõe sobre o substitutivo"')]).especie === 'Emendas do Senado Federal',
  '"com emendas" → plural (e "substitutivo" na ementa não engana)');
ok(R.retornoSenadoDeTramitacoes([t(1, 'A matéria vai ao Senado Federal.'), t(2, 'Apresentação da Emenda/Substitutivo do Senado n. 1/2026, pelo Senado Federal')]).especie === 'Emendas do Senado Federal',
  'só a apresentação da EMS, sem o ofício: "Emendas do Senado Federal"');
ok(R.retornoSenadoDeTramitacoes([t(1, 'A matéria vai ao Senado Federal.'), t(2, 'Recebido o Ofício: o Senado Federal aprovou, em revisão e com emenda, o Projeto de Lei'), t(3, 'Aprovada a Emenda do Senado. A matéria vai à sanção.')]) === null,
  'emenda já votada e projeto enviado à sanção: não conta');
ok(R.retornoSenadoDeTramitacoes([t(1, 'Apresentação da EMS n. 9/2010 pelo Senado Federal'), t(2, 'Remessa à sanção'), t(3, 'A matéria vai ao Senado Federal.')]) === null,
  'retorno antigo, anterior à última ida ao Senado: não conta');

console.log('\n== título ==');
const pl = (enr, extra = {}) => ({ tipoCategoria: 'projeto', sigla: 'PL', numero: '6461', ano: '2019', enriquecimento: enr, ...extra });
ok(R.tituloVotacao(pl({ retornoSenado: r6461 })) === 'Emenda do Senado Federal ao PL 6461/2019', 'PL 6461/2019 → "Emenda do Senado Federal ao PL 6461/2019"');
ok(R.tituloVotacao(pl({ retornoSenado: null })) === 'PL 6461/2019', 'sem retorno: "PL 6461/2019", como antes');
ok(R.tituloVotacao(pl({ emendasSenado: { ems: { url: 'x' } } })) === 'Emendas do Senado Federal ao PL 6461/2019', 'tramitação não apurada, mas a EMS achada ao gerar a nota: vale');
ok(R.tituloVotacao(pl({ retornoSenado: null, emendasSenado: { ems: { url: 'x' } } })) === 'PL 6461/2019', 'tramitação apurada sem retorno prevalece sobre a página de emendas');
ok(R.tituloVotacao({ tipoCategoria: 'redacao_final', sigla: 'PL', numero: '1', ano: '2026', enriquecimento: { retornoSenado: r6461 } }) === 'Redação Final do PL 1/2026', 'redação final segue como antes');
ok(R.tituloVotacao({ tipoCategoria: 'requerimento', sigla: 'REQ', numero: '1', ano: '2026', projetoUrgenciado: { sigla: 'PL', numero: '9', ano: '2026' }, enriquecimento: { retornoSenado: r6461 } }) === 'Urgência ao PL 9/2026', 'urgência segue como antes');
// MPV que volta do Senado com emenda ao PLV (17/12/2026): "aprovou, com emenda,o Projeto de Lei de Conversão" (sem espaço)
const rMpv = R.retornoSenadoDeTramitacoes(fix('mpv-1393-2026'));
ok(rMpv && rMpv.especie === 'Emenda do Senado Federal', `MPV 1393/2026 (PLV com emenda do Senado): ${JSON.stringify(rMpv)}`);
ok(R.tituloVotacao({ tipoCategoria: 'projeto', sigla: 'MPV', numero: '1393', ano: '2026', enriquecimento: { retornoSenado: rMpv } }) === 'Emenda do Senado Federal à MPV 1393/2026', 'MPV: "Emenda do Senado Federal à MPV 1393/2026"');
ok(R.tituloVotacao({ tipoCategoria: 'projeto', sigla: 'MPV', numero: '1', ano: '2026', enriquecimento: { mpv: { ems: { especie: 'Emendas do Senado Federal' } } } }) === 'Emendas do Senado Federal à MPV 1/2026', 'MPV com a EMS achada ao gerar a nota');
ok(R.tituloVotacao({ tipoCategoria: 'projeto', sigla: 'MPV', numero: '2', ano: '2026', enriquecimento: { retornoSenado: null } }) === 'MPV 2/2026', 'MPV sem retorno: como antes');
ok(R.tituloVotacao({ tipoCategoria: 'projeto', sigla: 'PEC', numero: '1', ano: '2026', enriquecimento: { emendasSenado: { ems: { url: 'x' } } } }) === 'PEC 1/2026', 'PEC: rito próprio, sem o prefixo');

(async () => {
  console.log('\n== apuração antes das mensagens ==');
  respostas = { 2234260: fix('pl-6461-2019'), 2515664: fix('pl-2500-2025') };
  const a = pl({ idProposicao: 2234260 }), b = pl({ idProposicao: 2515664 }, { numero: '2500', ano: '2025' }),
        c = pl({ idProposicao: 777 }, { numero: '7', ano: '2026' }), req = { tipoCategoria: 'requerimento', sigla: 'REQ', enriquecimento: { idProposicao: 5 } };
  respostas[777] = new Error('HTTP 503');
  await R.prepararRetornoSenado([a, b, c, req]);
  ok(chamadas === 3, `uma consulta por projeto (o requerimento não consulta): ${chamadas}`);
  ok(R.tituloVotacao(a) === 'Emenda do Senado Federal ao PL 6461/2019' && R.tituloVotacao(b) === 'PL 2500/2025', 'itens sem nota já saem com o título certo');
  ok(c.enriquecimento.retornoSenado === undefined && R.tituloVotacao(c) === 'PL 7/2026', 'consulta que falha: título como antes, e a falha não fica em cache');
  respostas[777] = [];
  await R.prepararRetornoSenado([a, b, c]);
  ok(chamadas === 4 && c.enriquecimento.retornoSenado === null, 'nova tentativa só para o que falhou');

  console.log('\n== ligações ==');
  ok(/async function prepararApelidos\(itens\) \{[\s\S]{0,300}await prepararRetornoSenado\(itens\)/.test(src), 'prepararApelidos apura o retorno antes (vale para copiar, PDF, Word e o bot)');
  ok(/▪️ Item \$\{it\.ordem \?\? '–'\}\. \$\{it\.tipoCategoria === 'projeto' \? rotuloProjetoVotado\(it\)/.test(src), 'mensagem dos itens do Podemos usa o mesmo rótulo');

  console.log('\n== bot: anúncio da convocação ==');
  const B = require(path.join(RAIZ, 'bot', 'src', 'retorno-senado.js'));
  const C = require(path.join(RAIZ, 'bot', 'src', 'convocacao.js'));
  const corpo = f => f.toString().replace(/\s+/g, ' ');
  ok(corpo(B.retornoSenadoDeTramitacoes) === corpo(new Function(`${fn('retornoSenadoDeTramitacoes')}; return retornoSenadoDeTramitacoes;`)()), 'a regra do bot é cópia idêntica da do painel');
  global.fetch = async url => {
    url = String(url);
    const json = o => ({ ok: true, status: 200, json: async () => o });
    if (/proposicoes\?siglaTipo=PL&numero=6461&ano=2019/.test(url)) return json({ dados: [{ id: 2234260 }] });
    if (/proposicoes\?siglaTipo=PL&numero=2500&ano=2025/.test(url)) return json({ dados: [{ id: 2515664 }] });
    if (/proposicoes\/2234260\/tramitacoes/.test(url)) return json({ dados: fix('pl-6461-2019') });
    if (/proposicoes\/2515664\/tramitacoes/.test(url)) return json({ dados: fix('pl-2500-2025') });
    return { ok: false, status: 503, json: async () => ({}) };
  };
  ok(await B.especieDoItem({ sigla: 'PL', numero: '6461', ano: '2019' }) === 'Emenda do Senado Federal', 'bot: PL 6461/2019 → Emenda do Senado Federal');
  ok(await B.especieDoItem({ sigla: 'PL', numero: '2500', ano: '2025' }) === '', 'bot: PL 2500/2025 → nada');
  ok(await B.especieDoItem({ sigla: 'PL', numero: '7', ano: '2026' }) === '', 'bot: Câmara fora → nada (o anúncio sai como antes)');
  ok(await B.especieDoItem({ sigla: 'REQ', numero: '1', ano: '2026', alvo: { sigla: 'PL', numero: '6461', ano: '2019' } }) === '', 'bot: urgência segue "Urgência ao PL …"');
  ok(C.linhaItem({ sigla: 'PL', numero: '6461', ano: '2019', retorno: 'Emenda do Senado Federal', condicao: '' }, 'Estatuto do Aprendiz', 8) === '8. Emenda do Senado Federal ao PL 6461/2019 (Estatuto do Aprendiz)', 'linha do anúncio');
  ok(C.linhaItem({ sigla: 'PL', numero: '1', ano: '2026', retorno: '' }, 'X', 1) === '1. PL 1/2026 (X)', 'sem retorno: como antes');

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
