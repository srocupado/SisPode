// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Sessão de TESTE do painel da Câmara (18/12/2026, "TESTE TESTE SESSÃO 999", nº 999): o bot anunciava como sessão
// aberta. Agora a leitura da sessão a trata como "sem sessão": sem aviso de abertura, presença, quórum ou faltantes.
// Uso: node testes/bot-cosev-sessao-teste.test.js
const path = require('path');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
let corpo = '';
global.fetch = async () => ({ ok: true, text: async () => corpo });
const C = require(path.join(__dirname, '..', 'bot', 'src', 'plenariocosev.js'));
const env = (nome, num) => JSON.stringify({ servico: 'sessao-atual', resultado: 0, mensagem: 'Solicitação processada com sucesso',
  sessaoAtual: { numSessao: num, nomSessao: nome, coCasa: 1, sqSessao: 34176, datInicio: '2026-12-18 10:47:30', mensagemPainel: '' } });
(async () => {
  ok(C.ehSessaoDeTeste('TESTE TESTE SESSÃO 999') && C.ehSessaoDeTeste('Sessão de teste') && C.ehSessaoDeTeste('SIMULAÇÃO DE VOTAÇÃO') && C.ehSessaoDeTeste('TREINAMENTO'), 'nomes de teste reconhecidos');
  ok(!C.ehSessaoDeTeste('EXTRAORDINÁRIA Nº 143 - 14/07/2026') && !C.ehSessaoDeTeste('SESSÃO DELIBERATIVA ORDINÁRIA') && !C.ehSessaoDeTeste('SOLENE - HOMENAGEM AO ATESTADO') && !C.ehSessaoDeTeste('CONTESTADO'), 'sessões reais não são confundidas');
  corpo = env('TESTE TESTE SESSÃO 999', 999);
  const t = await C.leituraDaSessao();
  ok(t.aberta === false && t.teste === true && t.numSessao === 999, 'sessão de teste: leitura diz "sem sessão aberta", marcada como teste');
  const t2 = await C.sessaoAtual();
  ok(t2 && t2.aberta === false, 'sessaoAtual (monitor e espião) também não a vê aberta');
  corpo = env('EXTRAORDINÁRIA Nº 143 - 14/07/2026', 143);
  const r = await C.leituraDaSessao();
  ok(r.aberta === true && r.numSessao === 143 && r.deliberativa === true && !r.teste, 'sessão real continua aberta');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
