// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: o monitor confirma no DETALHE do evento a sessão que a lista ainda dá como não iniciada (bot/src/monitor.js).
//
// 04/12/2026, sessão 85651 (Extraordinária nº 196): a lista de eventos dos Dados Abertos, na consulta exata do
// monitor (idOrgao=180&itens=30), ficou respondendo "Convocada" depois de a sessão abrir (11h16) — a mesma
// consulta com itens=31 e o detalhe do evento já diziam "Em Andamento". O monitor só ativa a sessão quando a vê
// em andamento: o grupo ficou sem "ABERTA A SESSÃO" e sem "INICIADA A ORDEM DO DIA".
// Uso: node testes/bot-monitor-situacao.test.js
const path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { _testeEventos: { confirmarSituacoes } } = require(path.join(RAIZ, 'bot', 'src', 'monitor.js'));
const ev = (id, situacao) => ({ id, situacao, descricaoTipo: 'Sessão Deliberativa', dataHoraInicio: '2026-12-04T10:00' });

(async () => {
  const log = console.log; console.log = () => {};
  const pedidos = [];
  const detalhe = mapa => async id => { pedidos.push(id); const v = mapa[id]; if (v instanceof Error) throw v; return v === undefined ? null : { id, situacao: v }; };

  let r = await confirmarSituacoes([ev(85651, 'Convocada')], detalhe({ 85651: 'Em Andamento' }));
  const a = r[0].situacao === 'Em Andamento' && r[0].id === 85651 && r[0].dataHoraInicio === '2026-12-04T10:00';
  pedidos.length = 0;
  r = await confirmarSituacoes([ev(1, 'Em Andamento'), ev(2, 'Encerrada'), ev(3, 'Cancelada')], detalhe({ 1: 'Convocada', 2: 'Em Andamento' }));
  const b = r.map(e => e.situacao).join() === 'Em Andamento,Encerrada,Cancelada' && pedidos.length === 0;
  pedidos.length = 0;
  r = await confirmarSituacoes([ev(4, 'Convocada'), ev(5, 'Convocada'), ev(6, 'Agendada'), ev(7, '')], detalhe({ 4: 'Convocada', 5: new Error('HTTP 503'), 7: 'Encerrada' }));
  const c = r.map(e => e.situacao).join() === 'Convocada,Convocada,Agendada,Encerrada' && pedidos.join() === '4,5,6,7';
  console.log = log;

  ok(a, 'lista diz "Convocada" e o detalhe diz "Em Andamento": vale o detalhe (o caso de 04/12/2026) — os demais dados do evento não mudam');
  ok(b, 'evento que a lista já dá como em andamento, encerrado ou cancelado não é consultado de novo (nem "volta atrás")');
  ok(c, 'detalhe também "Convocada", fora do ar ou vazio: fica o que a lista disse; detalhe "Encerrada" vale');
  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
