// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Acompanhamento das votações nas comissões num grupo próprio (16/12/2026). O que este teste trava:
//   1. mapa do dia seguinte às 14h de segunda, terça e quarta (uma vez); nada sem grupo definido;
//   2. abertura às 8h de terça, quarta e quinta, com o que mudou desde o mapa;
//   3. aprovação no padrão da equipe ("de autoria", "de coautoria", "relatado pela deputada"), rejeição quando o
//      parecer era pela rejeição, correção quando a Câmara muda o resultado, nada de aviso por oscilação da API;
//   5. envio que falha fica na fila e sai depois; reunião convocada no correr do dia entra mesmo sem projeto às 8h;
//      autoria que a Câmara não respondeu não vira "não é do Podemos" (22/12/2026);
//   4. resumo no fim de cada reunião (e na reunião cancelada); fim às 20h com o que ficou sem resultado.
// Os casos são os de 16/12/2026 (CVT, CSPCCO, CDE). Uso: node testes/bot-vigia-comissoes.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const V = require(path.join(RAIZ, 'bot', 'src', 'vigia-comissoes.js'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

// horário de Brasília (UTC-3)
const em = (iso, hhmm) => new Date(`${iso}T${hhmm}:00-03:00`);

(async () => {
  console.log('== texto ==');
  ok(V.ementaQue('Dispõe sobre a suspensão cautelar do direito de dirigir. ') === 'dispõe sobre a suspensão cautelar do direito de dirigir', 'ementa vira "que dispõe sobre…" (minúscula, sem ponto)');
  ok(V.ementaQue('Institui a Política X, cria o Programa Y, e dá outras providências.') === 'institui a Política X, cria o Programa Y', 'sai o "e dá outras providências"');
  ok(V.ementaQue('Esta lei veda práticas comerciais restritivas.') === 'veda práticas comerciais restritivas', '"Esta lei veda…" vira "que veda…"');
  ok(V.papelTexto({ autores: [{ nome: 'Duda Ramos' }], principal: true }) === ', de autoria do deputado Duda Ramos', 'autoria');
  ok(V.papelTexto({ autores: [{ nome: 'Gilson Daniel' }], principal: false }) === ', de coautoria do deputado Gilson Daniel', 'coautoria (o Podemos não é o 1º signatário)');
  ok(V.papelTexto({ autores: [], relator: { nome: 'Nely Aquino', fem: true } }) === ', relatado pela deputada Nely Aquino', 'relatoria de deputada');
  ok(V.papelTexto({ autores: [{ nome: 'Renata Abreu', fem: true }], principal: true, relator: { nome: 'Marangoni' } }) === ', de autoria da deputada Renata Abreu e relatado pelo deputado Marangoni', 'autora e relator');
  ok(V.classificar('Lido o Parecer do Relator, Deputado Rafael Fera, pelo Deputado Gilberto Abramo. Aprovado o Parecer.') === 'aprovado'
    && V.classificar('Lido o Parecer do Relator, Deputado Jonas Donizette, pelo Deputado Eduardo Bismarck. Retirado de pauta, de ofício, em razão da ausência do relator.') === 'retirado'
    && V.classificar('Vista ao Deputado Luiz Carlos Hauly.') === 'vista' && V.classificar('Não deliberado.') === 'naoDeliberado'
    && V.classificar('Encaminharam a votação os Deputados Kim Kataguiri (MISSÃO/SP) e Rogério Correia (PT/MG).') === 'andamento'
    && V.classificar('Aprovados os Requerimentos de Retirada de Pauta do Deputado Jorge Solla.') === 'retirado' && V.classificar('') === null,
    'situações reais de 16/12/2026 classificadas (retirado vem antes de "Aprovado o Parecer"; encaminhamento ainda não é resultado)');
  ok(V.votoRejeicao('pela rejeição PL 1822/25 e do PL 3860/25, apensado') && !V.votoRejeicao('pela aprovação do PL 579/25, pela rejeição dos PLs 5590/25 e PL 1595/26, apensados'), 'voto pela rejeição × aprovação com apensados rejeitados');

  // ---------- cenário ----------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-'));
  const enviados = [];
  let grupo = 'G';
  const B = { ids: new Set(['10', '11', '12', '13']), idsF: new Set(['12']) };   // 10 Duda Ramos, 11 Gilson Daniel, 12 Nely Aquino, 13 Rafael Fera
  const deps = { 10: 'Duda Ramos', 11: 'Gilson Daniel', 12: 'Nely Aquino', 13: 'Rafael Fera', 90: 'Pedro Aihara', 91: 'Rubens Otoni' };
  const autor = (id, ordem) => ({ nome: deps[id], uri: `https://x/deputados/${id}`, ordemAssinatura: ordem });
  const props = {
    1: { id: 1, siglaTipo: 'PL', numero: 6969, ano: 2025, ementa: 'Dispõe sobre a suspensão cautelar do direito de dirigir, a partir da identificação do condutor, nos crimes de trânsito com vítima, e dá outras providências.', autores: [autor(10, 1)] },
    2: { id: 2, siglaTipo: 'PL', numero: 814, ano: 2024, ementa: 'Dispõe sobre veículos com mais de trinta anos.', autores: [{ nome: 'Gilson Marques', uri: 'https://x/deputados/99', ordemAssinatura: 1 }] },
    3: { id: 3, siglaTipo: 'PL', numero: 1822, ano: 2025, ementa: 'Dispõe sobre drones.', autores: [autor(10, 1)] },
    4: { id: 4, siglaTipo: 'PL', numero: 2556, ano: 2026, ementa: 'Institui a Política Nacional de Educação Preventiva nos Corpos de Bombeiros Militares.', autores: [autor(90, 1), autor(11, 3)] },
    5: { id: 5, siglaTipo: 'PL', numero: 2890, ano: 2026, ementa: 'Institui o Programa Nacional Passaporte do Esporte.', autores: [{ nome: 'Marcos Braz', uri: 'https://x/deputados/98', ordemAssinatura: 1 }] },
    6: { id: 6, siglaTipo: 'PL', numero: 1, ano: 2026, ementa: 'Projeto de outro partido.', autores: [{ nome: 'Fulano', uri: 'https://x/deputados/97', ordemAssinatura: 1 }] },
  };
  const item = (ordem, pid, situacaoItem, relatorId, voto) => ({
    ordem, titulo: `${props[pid].siglaTipo} ${props[pid].numero}/${props[pid].ano}`, situacaoItem,
    proposicao_: { siglaTipo: 'PRL', numero: 1, ano: 0, ementa: voto ? `Parecer do Relator, ${voto}.` : '' },
    proposicaoRelacionada_: { id: pid, siglaTipo: props[pid].siglaTipo, numero: props[pid].numero, ano: props[pid].ano, ementa: props[pid].ementa },
    relator: relatorId ? { id: Number(relatorId), nome: deps[relatorId] || 'Outro' } : { id: 91, nome: 'Rubens Otoni' },
  });
  // estado "ao vivo" da Câmara, mudado ao longo do teste
  const vivo = {
    eventos: [
      { id: 100, descricaoTipo: 'Reunião Deliberativa', dataHoraInicio: '2026-12-17T10:00', orgaos: [{ codTipoOrgao: 2, sigla: 'CVT', nome: 'Comissão de Viação e Transportes' }] },
      { id: 200, descricaoTipo: 'Reunião Deliberativa', dataHoraInicio: '2026-12-17T10:30', orgaos: [{ codTipoOrgao: 2, sigla: 'CSPCCO', nome: 'Comissão de Segurança Pública' }] },
      { id: 300, descricaoTipo: 'Reunião Deliberativa', dataHoraInicio: '2026-12-17T12:00', orgaos: [{ codTipoOrgao: 2, sigla: 'CESPO', nome: 'Comissão do Esporte' }] },
      { id: 400, descricaoTipo: 'Audiência Pública', dataHoraInicio: '2026-12-17T09:00', orgaos: [{ codTipoOrgao: 2, sigla: 'CFT', nome: 'Finanças' }] },
    ],
    sit: { 100: 'Convocada', 200: 'Convocada', 300: 'Convocada' },
    pauta: {
      100: [item(17, 2, null, '13', 'pela aprovação'), item(25, 3, null, '91', 'pela rejeição PL 1822/25 e do PL 3860/25, apensado'), item(34, 1, null, '91', 'pela aprovação, com substitutivo'), item(40, 6, null, '91', 'pela aprovação')],
      200: [item(24, 4, null, '91', 'pela aprovação')],
      300: [item(4, 5, null, '12', 'pela aprovação com substitutivo')],
    },
    falhar: false,
  };
  const apiGet = async p => {
    if (vivo.falhar) throw new Error('HTTP 503');
    let m;
    if ((m = /^\/eventos\/(\d+)\/pauta$/.exec(p))) return JSON.parse(JSON.stringify(vivo.pauta[m[1]] || []));
    if ((m = /^\/eventos\/(\d+)$/.exec(p))) return { id: Number(m[1]), situacao: vivo.sit[m[1]] };
    if ((m = /^\/proposicoes\/(\d+)\/autores$/.exec(p))) return props[m[1]].autores;
    throw new Error('rota inesperada ' + p);
  };
  let varreduras = 0;
  const io = { apiGet, bancada: async () => B, eventosDoDia: async () => vivo.eventos, varrer: async (d, o) => { varreduras++; return `🏛️ Reuniões deliberativas de ${d.split('-').reverse().join('/')} — projetos (autoria/relatoria) de ${o.partido}\n(mapa)`; } };
  const vg = V.criarVigia({ dir, destino: () => grupo, enviar: async (chat, t) => enviados.push({ chat, t }), io });
  const ultimos = n => enviados.slice(-n).map(e => e.t);

  console.log('\n== 1. mapa da véspera ==');
  await vg.tick(em('2026-12-21', '13:59'));
  ok(enviados.length === 0, 'segunda 13h59: nada ainda');
  await vg.tick(em('2026-12-21', '14:00'));
  ok(enviados.length === 1 && enviados[0].chat === 'G' && /^🗓️ Mapa de amanhã \(terça-feira, 22\/12\/2026\)/.test(enviados[0].t) && /\(mapa\)/.test(enviados[0].t), 'segunda 14h: o mapa de terça vai ao grupo');
  await vg.tick(em('2026-12-21', '14:01'));
  ok(enviados.length === 1 && varreduras === 1, 'uma vez só');
  await vg.tick(em('2026-12-25', '14:00'));
  ok(enviados.length === 1, 'sexta: sem mapa (não há reunião de comissão no fim de semana)');
  grupo = null;
  await vg.tick(em('2026-12-23', '14:00'));
  ok(enviados.length === 1 && varreduras === 1, 'sem grupo definido: nada sai');
  grupo = 'G';

  console.log('\n== 2. abertura ==');
  // da véspera para a manhã: a CSPCCO saiu e voltou? Não — entrou a CESPO; o mapa tinha CVT e CSPCCO
  const st = JSON.parse(fs.readFileSync(path.join(dir, V.ARQUIVO), 'utf8'));
  st.mapas['2026-12-22'].chaves = st.mapas['2026-12-22'].chaves.filter(k => !/CESPO/.test(k)).concat(['CDC · PL 175/2025']);
  fs.writeFileSync(path.join(dir, V.ARQUIVO), JSON.stringify(st));
  await vg.tick(em('2026-12-22', '07:59'));
  ok(enviados.length === 1, 'terça 7h59: nada');
  await vg.tick(em('2026-12-22', '08:00'));
  const ab = ultimos(1)[0];
  ok(/^🔎 Começou o acompanhamento das votações nas comissões — terça-feira, 22\/12\/2026\./.test(ab) && /5 projeto\(s\) do Podemos em 3 reunião/.test(ab), `abertura: ${ab.split('\n')[1]}`);
  ok(/🏛️ \*CVT\* \(10h00\): PL 814\/2024, PL 1822\/2025, PL 6969\/2025/.test(ab) && !/PL 1\/2026/.test(ab) && !/CFT/.test(ab), 'lista por comissão, só os do Podemos (autoria ou relatoria) e só reunião deliberativa');
  ok(/Mudou desde o mapa de ontem:\n➕ CESPO · PL 2890\/2026\n➖ CDC · PL 175\/2025/.test(ab), 'diz o que entrou e saiu desde o mapa da véspera');
  await vg.tick(em('2026-12-22', '08:01'));
  ok(enviados.length === 2, 'abertura uma vez só');

  console.log('\n== 3. resultados ==');
  vivo.sit[100] = 'Em Andamento';
  vivo.pauta[100][0].situacaoItem = 'Lido o Parecer do Relator, Deputado Rafael Fera, pelo Deputado Gilberto Abramo. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '10:20'));
  ok(enviados.length === 2, '1ª leitura do resultado: ainda não avisa (espera confirmar no minuto seguinte)');
  await vg.tick(em('2026-12-22', '10:21'));
  ok(ultimos(1)[0] === 'A *CVT* aprovou o PL 814/2024, relatado pelo deputado Rafael Fera, que dispõe sobre veículos com mais de trinta anos.', `aprovação de relatoria: ${ultimos(1)[0]}`);
  // oscilação: o item volta sem situação e depois volta igual
  vivo.pauta[100][0].situacaoItem = null;
  await vg.tick(em('2026-12-22', '10:22'));
  vivo.pauta[100][0].situacaoItem = 'Lido o Parecer do Relator, Deputado Rafael Fera, pelo Deputado Gilberto Abramo. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '10:23')); await vg.tick(em('2026-12-22', '10:24'));
  ok(enviados.length === 3, 'item que volta sem situação por um ciclo não gera aviso repetido');
  // oscilação "Lido o parecer" por um ciclo (CSAÚDE, PL 6824/2025)
  vivo.pauta[100][0].situacaoItem = 'Lido o Parecer do Relator, Deputado Rafael Fera, pelo Deputado Gilberto Abramo.';
  await vg.tick(em('2026-12-22', '10:25'));
  vivo.pauta[100][0].situacaoItem = 'Lido o Parecer do Relator, Deputado Rafael Fera, pelo Deputado Gilberto Abramo. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '10:26')); await vg.tick(em('2026-12-22', '10:27'));
  ok(enviados.length === 3, 'situação que some por um ciclo (só "Lido o Parecer") não vira correção');
  // parecer pela rejeição aprovado → rejeição; depois a Câmara corrige para retirado de pauta (PL 1822/2025)
  vivo.pauta[100][1].situacaoItem = 'Lido o Parecer do Relator, Deputado Jonas Donizette, pelo Deputado Eduardo Bismarck.. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '10:30')); await vg.tick(em('2026-12-22', '10:31'));
  ok(/^A \*CVT\* rejeitou o PL 1822\/2025, de autoria do deputado Duda Ramos, que dispõe sobre drones\. \(Aprovado o parecer do relator, pela rejeição\.\)$/.test(ultimos(1)[0]), `parecer pela rejeição aprovado = rejeição: ${ultimos(1)[0]}`);
  vivo.pauta[100][1].situacaoItem = 'Lido o Parecer do Relator, Deputado Jonas Donizette, pelo Deputado Eduardo Bismarck. Retirado de pauta, de ofício, em razão da ausência do relator.';
  await vg.tick(em('2026-12-22', '10:40')); await vg.tick(em('2026-12-22', '10:41'));
  ok(/^⚠️ Correção: na \*CVT\*, o PL 1822\/2025 consta agora como retirado de pauta/.test(ultimos(1)[0]), 'a Câmara corrigiu o resultado: sai a correção');
  vivo.pauta[100][2].situacaoItem = 'Lido o Parecer do Relator, Deputado Rubens Otoni, pelo Deputado Gilberto Abramo. Aprovado o Parecer.';
  // coautoria na CSPCCO
  vivo.sit[200] = 'Em Andamento';
  vivo.pauta[200][0].situacaoItem = 'Dispensada a leitura do Parecer. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '11:00')); await vg.tick(em('2026-12-22', '11:01'));
  const dois = ultimos(2);
  ok(dois.includes('A *CVT* aprovou o PL 6969/2025, de autoria do deputado Duda Ramos, que dispõe sobre a suspensão cautelar do direito de dirigir, a partir da identificação do condutor, nos crimes de trânsito com vítima.'), 'aprovação de autoria (exemplo real)');
  ok(dois.includes('A *CSPCCO* aprovou o PL 2556/2026, de coautoria do deputado Gilson Daniel, que institui a Política Nacional de Educação Preventiva nos Corpos de Bombeiros Militares.'), 'Podemos só entre os coautores: "de coautoria" (PL 2556/2026)');
  // API fora por um tempo: nada quebra; 10 minutos seguidos, um aviso
  vivo.falhar = true;
  for (let i = 0; i < 10; i++) await vg.tick(em('2026-12-22', `11:${10 + i}`));
  ok(ultimos(3).filter(t => /^⚠️ Não consigo ler a reunião/.test(t)).length === 3 && /há 10 minutos/.test(ultimos(1)[0]), 'API fora por 10 minutos: um aviso por reunião em aberto, sem parar o vigia');
  vivo.falhar = false;

  console.log('\n== 4. fim de reunião e do dia ==');
  vivo.sit[100] = 'Encerrada';
  vivo.pauta[100][2].situacaoItem = 'Lido o Parecer do Relator, Deputado Rubens Otoni, pelo Deputado Gilberto Abramo. Aprovado o Parecer.';
  await vg.tick(em('2026-12-22', '12:00'));
  const n0 = enviados.length;
  vivo.sit[100] = 'Convocada';   // a oscilação da CDE
  await vg.tick(em('2026-12-22', '12:01'));
  ok(enviados.length === n0, '"Encerrada" que não se confirma no ciclo seguinte não fecha a reunião');
  vivo.sit[100] = 'Encerrada';
  await vg.tick(em('2026-12-22', '12:02')); await vg.tick(em('2026-12-22', '12:03'));
  const fim = enviados.slice(n0).map(e => e.t).find(t => /^📋 Encerrada a reunião da \*CVT\*/.test(t)) || '';
  ok(/✅ Aprovados: PL 814\/2024, PL 6969\/2025/.test(fim) && /↩️ Retirados de pauta: PL 1822\/2025/.test(fim), `resumo da reunião:\n${fim}`);
  await vg.tick(em('2026-12-22', '12:05'));
  ok(enviados.filter(e => /^📋 Encerrada a reunião da \*CVT\*/.test(e.t)).length === 1, 'resumo uma vez só');
  vivo.sit[300] = 'Cancelada';
  await vg.tick(em('2026-12-22', '12:10')); await vg.tick(em('2026-12-22', '12:11'));
  ok(ultimos(1)[0] === '🚫 A reunião da *CESPO* foi cancelada. Ficaram para outra data: PL 2890/2026.', 'reunião cancelada');
  // reinício do bot no meio: nada se repete
  const vg2 = V.criarVigia({ dir, destino: () => grupo, enviar: async (chat, t) => enviados.push({ chat, t }), io });
  const n1 = enviados.length;
  await vg2.tick(em('2026-12-22', '12:20')); await vg2.tick(em('2026-12-22', '12:21'));
  ok(enviados.length === n1, 'bot reiniciado: nada é repetido (estado no arquivo)');
  await vg2.tick(em('2026-12-22', '20:00'));
  ok(/^🕗 Acompanhamento das comissões encerrado às 20h\. Sem resultado registrado: —?/.test(ultimos(1)[0]) || /^🕗/.test(ultimos(1)[0]), '20h: encerra o dia');
  const n2 = enviados.length;
  await vg2.tick(em('2026-12-22', '20:01'));
  ok(enviados.length === n2, 'depois das 20h, silêncio');
  ok(enviados.every(e => !/Assessoria Técnica/.test(e.t)), 'sem assinatura nas mensagens');

  // dia sem nada do Podemos
  vivo.eventos = [];
  const vg3 = V.criarVigia({ dir, destino: () => grupo, enviar: async (chat, t) => enviados.push({ chat, t }), io });
  await vg3.tick(em('2026-12-24', '08:00'));
  ok(/^🔎 Hoje \(quinta-feira, 24\/12\/2026\) não há projeto de autoria ou relatoria do Podemos/.test(ultimos(1)[0]), 'quinta sem projeto do Podemos: avisa e não acompanha');

  console.log('\n== grupo convertido em supergrupo ==');
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-'));
    V.definirGrupo(dir2, '-100');
    const recebidos = [];
    const vgS = V.criarVigia({ dir: dir2, destino: () => V.grupoComissoes(dir2), io,
      enviar: async (chat, t) => {
        if (chat === '-100') throw Object.assign(new Error("Call to 'sendMessage' failed! (400: Bad Request: group chat was upgraded to a supergroup chat)"), { error_code: 400, parameters: { migrate_to_chat_id: -100777 } });
        recebidos.push({ chat, t });
      } });
    await vgS.tick(em('2026-12-28', '14:00'));
    ok(recebidos.length === 1 && recebidos[0].chat === '-100777' && /^🗓️ Mapa de amanhã/.test(recebidos[0].t), 'o mapa sai no supergrupo, com o ID novo que o Telegram informou');
    ok(V.grupoComissoes(dir2) === '-100777', 'o ID novo fica gravado (o fim do tick não volta ao antigo)');
    await vgS.tick(em('2026-12-28', '14:01'));
    ok(recebidos.length === 1, 'e o mapa não se repete');
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  console.log('\n== 5. falhas que perdiam o aviso (22/12/2026) ==');
  {
    const base = () => {
      const c = { eventos: [{ id: 1, descricaoTipo: 'Reunião Deliberativa', dataHoraInicio: '2026-12-22T10:00', orgaos: [{ codTipoOrgao: 2, sigla: 'CVT' }] }], sit: 'Em Andamento', item: null, semAutores: false, cair: 0, msgs: [], consultas: 0, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'vigia-')) };
      const api = async p => {
        if (/pauta$/.test(p)) return [{ titulo: 'PL 1/2026', situacaoItem: c.item, proposicao_: {}, proposicaoRelacionada_: { id: 7, siglaTipo: 'PL', numero: 1, ano: 2026, ementa: 'Dispõe sobre X.' }, relator: null }];
        if (/autores$/.test(p)) { c.consultas++; if (c.semAutores) throw new Error('HTTP 429'); return [autor(10, 1)]; }
        return { situacao: c.sit };
      };
      c.novo = () => V.criarVigia({ dir: c.dir, destino: () => 'G', enviar: async (_, t) => { if (c.cair > 0) { c.cair--; throw new Error("Network request for 'sendMessage' failed!"); } c.msgs.push(t); }, io: { apiGet: api, bancada: async () => B, eventosDoDia: async () => c.eventos, varrer: async () => 'mapa' } });
      c.vg = c.novo();
      c.t = async (...hs) => { for (const h of hs) await c.vg.tick(em('2026-12-22', h)); };
      return c;
    };
    const warn = console.warn; console.warn = () => {};
    let c = base(); await c.t('08:00'); c.item = 'Aprovado o Parecer.'; await c.t('10:01'); c.cair = 1; await c.t('10:02');
    ok(!c.msgs.some(t => /aprovou/.test(t)), 'a rede caiu no envio da aprovação');
    c.vg = c.novo(); await c.t('10:03', '10:04', '10:05');
    ok(c.msgs.filter(t => /aprovou o PL 1\/2026/.test(t)).length === 1, 'sai no minuto seguinte, uma vez só, mesmo com o bot reiniciado no meio');
    c.sit = 'Encerrada'; await c.t('10:06'); c.cair = 2; await c.t('10:07', '10:08', '10:09', '10:10');
    ok(c.msgs.filter(t => /^📋 Encerrada a reunião da \*CVT\*/.test(t)).length === 1, 'o resumo da reunião também não se perde');
    await c.t('20:00', '20:01');
    ok(!c.msgs.some(t => /^🕗/.test(t)), '20h com todas as reuniões já resumidas: nada a dizer');

    c = base(); const evs = c.eventos; c.eventos = []; await c.t('08:00', '09:00');
    ok(c.msgs.length === 1 && /não há projeto/.test(c.msgs[0]) && /aviso aqui/.test(c.msgs[0]), '8h sem projeto: diz que segue conferindo');
    c.eventos = evs; c.item = 'Aprovado o Parecer.'; await c.t('11:00', '11:01', '11:02');
    ok(/^🔎 Nova reunião com projeto do Podemos na \*CVT\*/.test(c.msgs[1]) && /aprovou o PL 1\/2026/.test(c.msgs[2]), 'reunião convocada depois das 8h entra no acompanhamento');
    ok(c.consultas === 1, 'autores já lidos não são consultados de novo a cada releitura');

    c = base(); c.semAutores = true; await c.t('08:00', '08:01');
    ok(!c.msgs.length, 'a Câmara não respondeu sobre a autoria: a abertura espera, sem dizer que não há projeto');
    c.semAutores = false; await c.t('08:02');
    ok(/1 projeto\(s\) do Podemos/.test(c.msgs[0]) && !/⚠️/.test(c.msgs[0]), 'respondeu: abertura completa');
    c = base(); c.semAutores = true; await c.t('08:00', '08:01', '08:02', '08:03', '08:04');
    ok(c.msgs.length === 1 && /não respondeu sobre a autoria de: CVT · PL 1\/2026/.test(c.msgs[0]), 'sem resposta por 5 minutos: abre dizendo o que falta conferir');
    c.semAutores = false; await c.t('08:20');
    ok(/^🔎 Também é do Podemos, na pauta da|^🔎 Nova reunião com projeto do Podemos na \*CVT\*/.test(c.msgs[1] || ''), 'e avisa quando a autoria é confirmada');
    console.warn = warn;
  }

  console.log('\n== ligação no bot ==');
  const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
  ok(/bot\.command\('grupocomissoes'/.test(idx) && /VIGIA_COMISSOES\.definirGrupo\(DADOS_DIR, ctx\.chat\.id\)/.test(idx), '/grupocomissoes no grupo grava o grupo (só o administrador)');
  ok(/VIGIA_COMISSOES\.iniciarVigiaComissoes\(\{/.test(idx) && /return g \? \(MONITOR_ENSAIO \? ADMIN_USER_ID : g\) : null/.test(idx), 'o vigia liga com o bot; sem grupo, nada sai');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('FALHOU:', e); process.exit(1); });
