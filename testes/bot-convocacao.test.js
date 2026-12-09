// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · aviso de CONVOCAÇÃO de sessão deliberativa e formato do WhatsApp.
//
// Pedido de 10/11/2026: quando o site publica a sessão deliberativa, o grupo
// recebe
//   ❗ *CONVOCAÇÃO DE SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA (10/11) – 13h55*
//
//   🗒️  *Pauta*  + os itens com o apelido      (pauta publicada)
//   🗒️  *Pauta a ser divulgada oportunamente.*  (sem pauta)
// e toda mensagem do bot sai como texto puro com os marcadores do WhatsApp.
//
// Fixtures: a agenda do Plenário de 10 a 20/11/2026 (portal), a página da
// sessão 83243 antes da pauta e a da 83159 (com itens), como o portal as serve.
// Nada sai para a rede: o fetch é trocado e o Firebase é um objeto em memória.
// Uso: node testes/bot-convocacao.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const FX = path.join(__dirname, 'fixtures', 'plenario');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const C = require(path.join(RAIZ, 'bot', 'src', 'convocacao.js'));
const W = require(path.join(RAIZ, 'bot', 'src', 'whatsapp.js'));
const P = require(path.join(RAIZ, 'bot', 'src', 'comissoes-portal.js'));
const agenda = fs.readFileSync(path.join(FX, 'agenda-2026-11-10a20.html'), 'utf8');
const semPauta = fs.readFileSync(path.join(FX, 'evento-83243-sem-pauta.html'), 'utf8');
const comPauta = fs.readFileSync(path.join(FX, 'evento-83159.html'), 'utf8');

console.log('== quais sessões anunciar ==');
const ag = P.parseAgendaPortal(agenda).map(e => ({ id: e.id, data: e.data, hora: e.hora, nome: e.tema, tipo: e.tipo, situacao: e.situacao }));
ok(ag.length === 10 && ag.every(e => /^2026-11-\d{2}$/.test(e.data)), 'a agenda do intervalo traz a data de cada sessão');
const alvo = ag.filter(e => C.ehSessaoDeliberativa(e) && C.ehConvocada(e, '2026-11-10T09:00'));
ok(alvo.length === 1 && alvo[0].id === 83243, 'só a deliberativa convocada (fora as solenes, as encerradas e as agendadas não deliberativas)');
ok(!alvo.filter(e => C.ehConvocada(e, '2026-11-10T14:00')).length, 'sessão que já devia ter começado não é anunciada');

console.log('\n== o texto ==');
const ev = alvo[0];
ok(C.cabecalho(ev) === '❗ *CONVOCAÇÃO DE SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA (10/11) – 13h55*', 'cabeçalho no formato pedido');
ok(C.cabecalho({ data: '2026-11-11', hora: '09:00', nome: 'Sessão Deliberativa Ordinária' }) === '❗ *CONVOCAÇÃO DE SESSÃO ORDINÁRIA – QUARTA-FEIRA (11/11) – 09h*', 'ordinária, quarta, hora cheia');
ok(C.montarMensagem(ev, []) === '❗ *CONVOCAÇÃO DE SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA (10/11) – 13h55*\n\n🗒️  *Pauta a ser divulgada oportunamente.*', 'sem pauta: o texto exato');
const itens = C.itensDoPortal(P.parseEventoPortal(comPauta));
ok(itens.length === 5 && itens[0].alvo && itens[0].alvo.sigla === 'PL' && itens[0].alvo.numero === '2167', 'requerimento de urgência aponta o projeto urgenciado');
ok(C.linhaItem(itens[0], 'Apelido', 1) === '1. Urgência ao PL 2167/2026 (Apelido)' && C.linhaItem(itens[2], 'Drones em presídios', 3) === '3. PL 5902/2023 (Drones em presídios)', 'linha do item: "o que será votado (apelido)", como no índice da extensão');
ok(C.apelidoFallback(itens[3].ementa) === 'Institui o Dia Nacional da Consolidação da Independência do…', 'apelido de reserva: a 1ª oração da ementa, cortada em 60 caracteres (a regra da extensão)');
const api = C.itensDaApi([
  { ordem: 2, titulo: 'PL 3220/2019', proposicao_: { siglaTipo: 'PL', numero: 3220, ano: 2019, ementa: 'Dispõe sobre postes.' } },
  { ordem: 1, titulo: 'REQ 4375/2026', proposicao_: { siglaTipo: 'REQ', numero: 4375, ano: 2026, ementa: 'Requer urgência para o Projeto de Lei nº 2.167, de 2026.' },
    proposicaoRelacionada_: { siglaTipo: 'PL', numero: '2167', ano: '2026', ementa: 'Cria o programa X.' } },
]);
ok(api.length === 2 && api[0].sigla === 'REQ' && api[0].alvo.numero === '2167' && api[0].alvo.ementa === 'Cria o programa X.' && api[1].ementa === 'Dispõe sobre postes.', 'pauta pela API: ordem, urgência e ementas');

console.log('\n== o ciclo do bot ==');
let pagina = semPauta;
const fb = {};
global.fetch = async (url, init = {}) => {
  url = String(url);
  const json = (o, s = 200) => ({ ok: s < 400, status: s, json: async () => o, text: async () => JSON.stringify(o) });
  const html = h => ({ ok: true, status: 200, text: async () => h });
  if (/firebaseio\.com/.test(url)) return json(null);
  if (url.startsWith('https://dadosabertos.camara.leg.br')) return json({}, 503);
  if (/\/agenda\?/.test(url)) return html(agenda);
  if (/evento-legislativo\/83243$/.test(url)) return html(pagina);
  if (/busca-api/.test(url)) return json({ hits: { hits: [{ _source: { numero: 2167, ano: 2026, ementa: 'Cria a Política Nacional de Cuidados Paliativos; e dá outras providências.' } }] } });
  return json({}, 404);
};
const env = [];
const gatilho = [];   // sessões entregues ao modo automático (/auto)
const cfg = {
  aoAnunciarComPauta: async ev => { gatilho.push(ev.id); if (gatilho.length) throw new Error('a rotina falhou'); },
  api: { sendMessage: async (chat, texto) => { env.push({ chat, texto }); return { message_id: env.length }; } },
  destino: () => 'GRUPO', perfilIA: () => null, agora: () => '2026-11-10T09:00',
  fbGet: async p => (p === '/bot/convocacoes' ? fb : null),
  fbPatch: async (p, v) => { fb[p.split('/').pop()] = v; return v; },
};
(async () => {
  let m = await C.tickConvocacoes(cfg);
  ok(m.length === 1 && env[0].chat === 'GRUPO' && /Pauta a ser divulgada oportunamente/.test(env[0].texto) && fb[83243] && fb[83243].comPauta === false, 'convocada sem pauta: avisa e registra');
  ok(env.length === 2 && env[1].chat === 'GRUPO' && env[1].texto === '*ATENÇÃO*❗️\n\n*Registro de presença e participação pelo app Infoleg*', 'semipresencial: em seguida, o aviso do app Infoleg (texto exato)');
  ok(!C.ehSemipresencial({ nome: 'Sessão Deliberativa Extraordinária', tipo: 'Sessão para a votação de propostas legislativas' }), 'presencial não recebe o aviso');
  env.splice(1, 1);   // daqui em diante só as convocações
  m = await C.tickConvocacoes(cfg);
  ok(m.length === 0 && env.length === 1, 'o tick seguinte não repete');
  ok(gatilho.length === 0, 'convocação SEM pauta não dispara o modo automático');
  pagina = comPauta;   // a pauta saiu
  m = await C.tickConvocacoes(cfg);
  const t = env[1] && env[1].texto;
  ok(m.length === 1 && /^❗ \*CONVOCAÇÃO DE SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA \(10\/11\) – 13h55\*\n\n🗒️  \*Pauta\*\n1\. /.test(t || ''), 'a pauta saiu: reenvia a convocação com a pauta');
  ok(/^1\. Urgência ao PL 2167\/2026 \(Cria a Política Nacional de Cuidados Paliativos\)$/m.test(t || '') && /^5\. PL 5815\/2025 \(/m.test(t || ''), 'itens numerados com apelido (sem IA: o de reserva; urgência pela ementa do projeto)');
  await new Promise(r => setTimeout(r, 20));
  ok(gatilho.join() === '83243', 'convocação COM pauta entrega a sessão ao modo automático — e a falha dele não derruba a convocação');
  m = await C.tickConvocacoes(cfg);
  ok(m.length === 0 && env.length === 2 && fb[83243].comPauta === true, 'com pauta enviada, não manda mais (e o reenvio com a pauta não repetiu o aviso do Infoleg)');
  const falhaFb = { ...cfg, fbGet: async () => { throw new Error('Firebase GET 503'); } };
  let erro = null; try { await C.tickConvocacoes({ ...falhaFb, agora: () => '2026-11-10T09:00' }); } catch (e) { erro = e.message; }
  ok(erro && env.length === 2, 'sem ler o registro, não envia (evita mensagem em dobro)');
  ok(gatilho.length === 1, 'e o modo automático é chamado uma vez por sessão');

  console.log('\n== pauta publicada com a sessão já em andamento (caso de 08/12/2026) ==');
  // A sessão de 08/12 foi anunciada sem pauta, abriu às 14h42 e a Ordem do Dia saiu às 16h59: o vigia só olhava
  // sessão por começar. Agora a anunciada sem pauta segue vigiada depois da hora marcada, até encerrar.
  const s = (situacao, hora = '13:55', data = '2026-12-08') => ({ id: 1, data, hora, situacao });
  ok(C.ehEmCurso(s('Em andamento'), '2026-12-08T16:59') && C.ehEmCurso(s('Em Andamento', ''), '2026-12-08T16:59'), 'sessão aberta (portal ou API): em curso');
  ok(C.ehEmCurso(s('Convocada'), '2026-12-08T14:10') && !C.ehEmCurso(s('Convocada'), '2026-12-08T13:00'), 'convocada cuja hora já passou e ainda não abriu: em curso; antes da hora, não (essa é a convocação comum)');
  ok(!['Encerrada', 'Cancelada', 'Desconvocada', 'Não realizada'].some(x => C.ehEmCurso(s(x), '2026-12-08T16:59')), 'encerrada, cancelada, desconvocada ou não realizada: fora');
  ok(!C.ehEmCurso(s('Em andamento', '13:55', '2026-12-07'), '2026-12-08T16:59') && !C.ehEmCurso(s('Convocada', '13:55', '2026-12-09'), '2026-12-08T16:59'), 'só a sessão de hoje');
  ok(C.montarPublicada({ data: '2026-12-08', hora: '13:55', nome: 'Sessão Deliberativa Extraordinária Semipresencial' }, ['1. PL 1/2026 (teste)', '2. PL 2/2026 (outro)'])
    === '❗ *PUBLICADA A ORDEM DO DIA – SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA (08/12)*\n\n🗒️  *Pauta*\n1. PL 1/2026 (teste)\n2. PL 2/2026 (outro)',
    'o aviso é "PUBLICADA A ORDEM DO DIA", no formato do WhatsApp (negrito com um asterisco), sem a hora da convocação');

  const fb2 = { 83243: { data: '2026-11-10', hora: '13:55', comPauta: false, enviadaEm: '2026-11-09T19:14:06.793Z' } };   // anunciada sem pauta na véspera
  const env2 = [], gat2 = [];
  const cfg2 = { ...cfg, agora: () => '2026-11-10T14:30',   // 13h55 já passou: para o vigia antigo, a sessão tinha sumido
    aoAnunciarComPauta: async ev => { gat2.push(ev.id); },
    api: { sendMessage: async (chat, texto) => { env2.push({ chat, texto }); return { message_id: env2.length }; } },
    fbGet: async p => (p === '/bot/convocacoes' ? fb2 : null), fbPatch: async (p, v) => { fb2[p.split('/').pop()] = v; return v; } };
  pagina = semPauta;
  m = await C.tickConvocacoes(cfg2);
  ok(m.length === 0 && env2.length === 0 && fb2[83243].comPauta === false, 'sessão em andamento e a pauta ainda não saiu: nada é enviado, e o vigia segue olhando');
  pagina = comPauta;   // 16h59: publicada a Ordem do Dia
  m = await C.tickConvocacoes({ ...cfg2, agora: () => '2026-11-10T16:59' });
  const t2 = env2[0] && env2[0].texto;
  ok(m.length === 1 && env2.length === 1 && env2[0].chat === 'GRUPO' && /^❗ \*PUBLICADA A ORDEM DO DIA – SESSÃO EXTRAORDINÁRIA – TERÇA-FEIRA \(10\/11\)\*\n\n🗒️  \*Pauta\*\n1\. /.test(t2 || ''),
    'a pauta saiu com a sessão em andamento: o grupo recebe "PUBLICADA A ORDEM DO DIA" com os itens');
  ok(!/CONVOCAÇÃO/.test(t2 || '') && /^5\. PL 5815\/2025 \(/m.test(t2 || ''), '…e não a convocação de novo; os itens vêm numerados, com apelido');
  ok(!env2.some(e => e.texto === C.AVISO_SEMIPRESENCIAL), 'o aviso do Infoleg não é repetido');
  await new Promise(r => setTimeout(r, 20));
  ok(gat2.join() === '83243', 'o modo automático é disparado (importação, notas, PDF, apelidos e itens do Podemos)');
  ok(fb2[83243].comPauta === true && fb2[83243].pautaComSessaoEmCurso === true, 'o registro passa a "com pauta"');
  m = await C.tickConvocacoes({ ...cfg2, agora: () => '2026-11-10T17:04' });
  await new Promise(r => setTimeout(r, 20));
  ok(m.length === 0 && env2.length === 1 && gat2.length === 1, 'uma vez por sessão: o tick seguinte não repete o aviso nem a rotina');
  const fb3 = {}, env3 = [];
  m = await C.tickConvocacoes({ ...cfg2, agora: () => '2026-11-10T16:59', api: { sendMessage: async (c, x) => { env3.push(x); return {}; } },
    fbGet: async p => (p === '/bot/convocacoes' ? fb3 : null), fbPatch: async (p, v) => { fb3[p.split('/').pop()] = v; return v; } });
  ok(m.length === 0 && env3.length === 0 && !fb3[83243], 'sessão em andamento que o bot nunca anunciou: sem aviso retroativo');

  console.log('\n== formato do WhatsApp ==');
  const md = W.payloadWhatsApp('sendMessage', { chat_id: 1, text: 'Anunciado o *PL 1/2026* — veja [a pauta](https://x.y/p)', parse_mode: 'Markdown' });
  ok(md.text === 'Anunciado o *PL 1/2026* — veja a pauta (https://x.y/p)' && !('parse_mode' in md), 'Markdown do Telegram: texto puro, asteriscos visíveis, link por extenso');
  const ht = W.payloadWhatsApp('sendMessage', { chat_id: 1, text: '📎 <b>Documentos de PL 1/2026</b> (2)\n• <a href="https://c.br/a?x=1&amp;y=2">Parecer</a>\n<i>nota</i> &lt;3', parse_mode: 'HTML' });
  ok(ht.text === '📎 *Documentos de PL 1/2026* (2)\n• Parecer (https://c.br/a?x=1&y=2)\n_nota_ <3' && !('parse_mode' in ht), 'HTML: <b>→*, <i>→_, link e entidades');
  const ia = W.payloadWhatsApp('sendMessage', { chat_id: 1, text: '## Resumo\nO **relator** votou.' });
  ok(ia.text === '*Resumo*\nO *relator* votou.', 'saída de IA: **negrito** e título viram o negrito do WhatsApp');
  const ed = W.payloadWhatsApp('editMessageText', { chat_id: 1, message_id: 2, text: '*ok*', parse_mode: 'Markdown' });
  ok(ed.text === '*ok*' && !ed.parse_mode, 'edição também');
  const cap = W.payloadWhatsApp('sendPhoto', { chat_id: 1, photo: 'x', caption: '<b>Placar</b>', parse_mode: 'HTML' });
  ok(cap.caption === '*Placar*' && !cap.parse_mode, 'legenda de foto também');
  const outro = { chat_id: 1, callback_query_id: 'z', text: 'Configure sua chave' };
  ok(W.payloadWhatsApp('answerCallbackQuery', outro) === outro, 'outros métodos passam intactos');

  const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
  ok(/bot\.api\.config\.use\(\(prev, method, payload, signal\) => prev\(method, payloadWhatsApp\(method, payload\), signal\)\)/.test(idx), 'index.js aplica o formato a toda chamada da API');
  ok(/iniciarConvocacoes\(\{/.test(idx), 'index.js liga a vigia de convocações');

  console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO FATAL:', e); process.exit(1); });
