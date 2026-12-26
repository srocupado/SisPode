// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · MODO AUTOMÁTICO (/auto on | off) — pedido de 26/11/2026.
//
// Com o modo ligado, a convocação de sessão COM pauta dispara sozinha o que a equipe fazia com /importar,
// /analisar e /exportar: a pauta da sessão entra no SisPode, as matérias sem nota são analisadas na chave do
// administrador e o grupo recebe o PDF, a mensagem dos apelidos e os itens do Podemos. Desligado, nada muda.
//
// O que este teste trava (sem rede: o painel e o Firebase são de mentira):
//   1. liga/desliga gravado no Firebase; na dúvida (Firebase fora do ar), o modo conta como desligado;
//   2. a rotina: desligada não faz nada; ligada, chama o painel com a chave do admin e a sessão, manda o PDF, os
//      apelidos e os itens do Podemos, e fecha com o resumo; uma vez por sessão;
//   3. os desvios: PDF da pauta ainda não publicado (tenta de novo, depois avisa), painel ocupado (espera a vez),
//      administrador sem chave, erro no painel — sempre com aviso no grupo e sem derrubar o bot;
//   4. a ligação: comando /auto só do admin, gatilho na convocação, a mesma trava do /analisar, e o painel
//      importando pelo caminho do calendário do Plenário em modo automático (que nunca sobrescreve).
// Uso: node testes/bot-auto.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const A = require(path.join(RAIZ, 'bot', 'src', 'auto.js'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const EV = { id: 83300, data: '2026-11-26', hora: '10:00', nome: 'Sessão Deliberativa Extraordinária' };
const RESULTADO = {
  pautaId: '26-11-2026', titulo: 'Pauta — 26/11/2026', numItens: 6, existente: false, semChave: false, comNota: 6,
  responsaveis: [{ item: 'PL 724/2003', analista: 'Pedro Ribeiro' }, { item: 'PL 294/2015', analista: 'Pedro Ribeiro' }, { item: 'PL 3944/2023', analista: 'Suellen Ali' },
    { item: 'PL 3965/2024', analista: 'Pedro Ribeiro' }, { item: 'PDL 235/2025', analista: 'Daniel Roriz' }, { item: 'PDL 366/2025', analista: '' }],
  notas: { total: 6, ok: 6, erro: 0, gerando: 0, rodando: false },
  apelidos: '▪️ *PL 724/2003* (Veículos de tração em rodovias)\n▪️ *PL 294/2015* (Religiosos de matriz africana na Previdência)',
  podemos: { texto: '*Itens do Podemos na Pauta de 26/11/2026*\n\n*▪️ Item 2. PL 294/2015* (apelido)', total: 1 },
  incertos: [], pdf: Buffer.from('%PDF-1.7 de mentira'),
};

/** Ambiente de mentira: Firebase em memória, Telegram que só registra, painel que devolve o que o teste mandar. */
function ambiente({ ligado = true, respostas = [RESULTADO], ocupadoPor = 0, chave = 'k', fbFalha = false, falhaEnvio = null, registros = {} } = {}) {
  const fb = { '/bot/auto': ligado ? { ligado: true } : null, ...Object.fromEntries(Object.entries(registros).map(([id, r]) => [`/bot/auto_rotinas/${id}`, r])) }, env = [], edicoes = [], execs = [], esperas = [];
  let trava = false, ocupado = ocupadoPor, n = 0;
  const cfg = {
    api: {
      sendMessage: async (chat, texto) => { if (falhaEnvio && falhaEnvio.test(texto)) throw new Error('Bad Request: message is too long'); env.push({ tipo: 'msg', chat, texto }); return { message_id: env.length }; },
      editMessageText: async (chat, id, texto) => { edicoes.push({ chat, id, texto }); },
      sendDocument: async (chat, doc, extra) => { env.push({ tipo: 'doc', chat, doc, legenda: extra && extra.caption }); return { message_id: env.length }; },
    },
    destino: () => 'GRUPO',
    perfil: () => (chave ? { apiKey: chave, provedor: 'anthropic', modelo: 'm', nome: 'Admin' } : null),
    executar: async a => {
      execs.push({ ...a, travaFechada: trava });
      if (a.onProgress) { await a.onProgress({ fase: 'pauta' }); await a.onProgress({ fase: 'notas', titulo: 'Pauta — 26/11/2026', ok: 2, total: 6, erro: 0 }); }
      const r = respostas[Math.min(n++, respostas.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    },
    arquivo: (buf, nome) => ({ buf, nome }),
    travar: () => { if (ocupado > 0) { ocupado--; return false; } if (trava) return false; trava = true; return true; },
    destravar: () => { trava = false; },
    fbGet: async p => { if (fbFalha) throw new Error('Firebase GET 503'); if (p === '/bot/auto_rotinas') return Object.fromEntries(Object.entries(fb).filter(([k]) => k.startsWith('/bot/auto_rotinas/')).map(([k, v]) => [k.split('/').pop(), v])); return fb[p] === undefined ? null : fb[p]; },
    fbPatch: async (p, v) => { fb[p] = { ...(fb[p] || {}), ...v }; return v; },
    esperar: async ms => { esperas.push(ms); },
  };
  return { cfg, fb, env, edicoes, execs, esperas, travaAberta: () => !trava };
}

(async () => {
  console.log('== 1. liga e desliga ==');
  {
    const fb = {};
    const ler = async p => fb[p] || null, gravar = async (p, v) => { fb[p] = v; };
    ok(await A.autoLigado(ler) === false, 'sem registro, o modo está desligado (o padrão)');
    await A.setAutoLigado(true, 'Vinicius', gravar);
    ok(fb['/bot/auto'].ligado === true && fb['/bot/auto'].por === 'Vinicius' && /^\d{4}-\d\d-\d\dT/.test(fb['/bot/auto'].em) && await A.autoLigado(ler) === true, '/auto on fica gravado no Firebase (sobrevive à reinicialização do bot), com quem ligou e quando');
    await A.setAutoLigado(false, 'Vinicius', gravar);
    ok(await A.autoLigado(ler) === false && (await A.statusAuto(ler)).ligado === false, '/auto off desliga');
    ok(await A.autoLigado(async () => { throw new Error('503'); }) === false && (await A.statusAuto(async () => { throw new Error('503'); })).erro === '503', 'Firebase fora do ar: conta como desligado (não gasta a chave no escuro)');
  }

  console.log('\n== 2. a rotina ==');
  {
    const off = ambiente({ ligado: false });
    const r0 = await A.rotinaAuto(EV, off.cfg);
    ok(r0.pulou === 'desligado' && !off.env.length && !off.execs.length && !off.fb['/bot/auto_rotinas/83300'], 'desligado: nada é enviado, o painel não é aberto, nada é gravado — o bot fica como sempre foi');

    const a = ambiente();
    const r = await A.rotinaAuto(EV, a.cfg);
    ok(r.ok && r.pautaId === '26-11-2026' && a.execs.length === 1 && a.execs[0].perfil.apiKey === 'k' && JSON.stringify(a.execs[0].sessao) === '{"id":83300,"data":"2026-11-26","hora":"10:00"}', 'ligado: o painel roda uma vez, com a chave do administrador e a sessão convocada');
    ok(a.execs[0].travaFechada && a.travaAberta(), 'o painel roda com a trava fechada (um trabalho por vez) e a devolve no fim');
    ok(a.env.map(e => e.tipo).join() === 'msg,doc,msg,msg' && a.env.every(e => e.chat === 'GRUPO'), 'o grupo recebe, nesta ordem: o aviso de início, o PDF, os apelidos e os itens do Podemos');
    ok(/^⚙️ Modo automático: preparando a pauta da sessão de 26\/11, 10h — importação, notas das matérias pendentes, PDF, apelidos e itens do Podemos\./.test(a.env[0].texto), 'o aviso de início diz de que sessão é e o que vem');
    ok(a.env[1].doc.nome === 'Pauta  26112026.pdf' && a.env[1].doc.buf === RESULTADO.pdf && a.env[1].legenda === 'Pauta — 26/11/2026 — 6 itens · PDF institucional gerado pelo SisPode Bot', 'o PDF sai com o nome e a legenda do /pauta');
    ok(a.env[2].texto === RESULTADO.apelidos && a.env[3].texto === RESULTADO.podemos.texto, 'os apelidos e os itens do Podemos saem como a extensão os monta, prontos para colar no WhatsApp');
    const fim = a.edicoes.at(-1);
    ok(fim.id === 1 && /^✅ Modo automático — Pauta — 26\/11\/2026 \(6 itens\), sessão de 26\/11, 10h\.\n• Pauta: importada do site da Câmara\.\n• Notas: 6 de 6 com nota\.\n• Responsáveis: Daniel Roriz 1 · Pedro Ribeiro 3 · Suellen Ali 1 · sem responsável 1\.\n• Itens do Podemos: 1 \(mensagem abaixo\)\.\nO PDF é material de urgência: as notas geradas agora ainda não foram revisadas\.$/.test(fim.texto), 'o aviso de início vira o resumo: pauta, notas, carga de cada servidor, itens do Podemos e o lembrete de que as notas não foram revisadas');
    ok(a.edicoes.some(e => /gerando as notas… 2\/6/.test(e.texto)), 'durante a geração, o mesmo aviso mostra o andamento');
    const reg = a.fb['/bot/auto_rotinas/83300'];
    ok(reg && reg.pautaId === '26-11-2026' && reg.itens === 6 && reg.comNota === 6 && reg.iniciadaEm && reg.terminadaEm && !reg.erro, 'a rotina da sessão fica registrada');
    const r2 = await A.rotinaAuto(EV, a.cfg);
    ok(r2.pulou === 'já feita' && a.execs.length === 1 && a.env.length === 4, 'a mesma sessão não roda duas vezes (nem gasta a chave de novo)');
    const semFb = ambiente({ fbFalha: true });
    ok((await A.rotinaAuto(EV, semFb.cfg)).pulou === 'desligado' && !semFb.execs.length, 'sem ler o Firebase, não roda');
  }

  console.log('\n== 3. os desvios ==');
  {
    // a pauta da equipe já existia; sem itens do Podemos; nota que falhou; autoria não verificada
    const b = ambiente({ respostas: [{ ...RESULTADO, existente: true, comNota: 4, notas: { total: 6, ok: 4, erro: 2 }, podemos: { texto: '', total: 0 }, incertos: ['PL 724/2003'] }] });
    await A.rotinaAuto(EV, b.cfg);
    const t = b.edicoes.at(-1).texto;
    ok(b.env.map(e => e.tipo).join() === 'msg,doc,msg' && /• Pauta: já estava no SisPode — mantida como a equipe deixou\./.test(t) && /• Notas: 4 de 6 com nota — 2 sem nota \(2 falha\(s\) na geração\): gere no painel ou com \/analisar\./.test(t)
      && /• Itens do Podemos: nenhum de autoria, apensado ou relatoria\./.test(t) && /⚠ Autoria ou apensados NÃO verificados \(podem faltar entre os itens do Podemos\): PL 724\/2003\./.test(t),
      'pauta que já existia fica como a equipe deixou; sem item do Podemos não há a terceira mensagem; falha de nota e autoria não verificada são ditas no resumo');

    // administrador sem chave: importa e manda o material, sem gerar
    const c = ambiente({ chave: '', respostas: [{ ...RESULTADO, semChave: true, notas: null, comNota: 1 }] });
    await A.rotinaAuto(EV, c.cfg);
    ok(c.execs[0].perfil === null && !/notas das matérias pendentes/.test(c.env[0].texto) && /• Notas: não gerei \(o administrador está sem chave de IA no \/config\) — 1 de 6 já tinham nota\./.test(c.edicoes.at(-1).texto), 'administrador sem chave de IA: a pauta e o material saem, e o resumo diz que as notas não foram geradas');

    // o PDF da pauta ainda não está na página da sessão: tenta de novo a cada 5 minutos
    const d = ambiente({ respostas: [{ semPdf: true }, { semPdf: true }, RESULTADO] });
    const rd = await A.rotinaAuto(EV, d.cfg);
    ok(rd.ok && d.execs.length === 3 && d.esperas.join() === '300000,300000' && d.env.map(e => e.tipo).join() === 'msg,doc,msg,msg' && d.travaAberta(), 'PDF da pauta ainda fora da página da sessão: tenta de novo a cada cinco minutos, soltando o painel entre as tentativas');
    const e = ambiente({ respostas: [{ semPdf: true }] });
    const re = await A.rotinaAuto(EV, e.cfg);
    ok(re.erro && e.execs.length === 6 && e.env.length === 1 && /^⚠️ Modo automático: a Câmara ainda não pôs o PDF da pauta na página da sessão de 26\/11, 10h\./.test(e.edicoes.at(-1).texto) && e.fb['/bot/auto_rotinas/83300'].erro, 'depois de seis tentativas, avisa o grupo e desiste (o caminho manual continua valendo)');

    // painel ocupado por um /analisar: espera a vez
    const f = ambiente({ ocupadoPor: 3 });
    const rf = await A.rotinaAuto(EV, f.cfg);
    ok(rf.ok && f.esperas.join() === '30000,30000,30000' && f.execs.length === 1, 'painel ocupado (um /analisar em curso): espera a vez em vez de derrubar o trabalho do colega');
    const g = ambiente({ ocupadoPor: 1e6 });
    const rg = await A.rotinaAuto(EV, g.cfg);
    ok(rg.erro && !g.execs.length && /o painel ficou ocupado por mais de 40 minutos/.test(g.edicoes.at(-1).texto), 'painel ocupado por mais de 40 minutos: avisa e desiste');

    // erro no painel
    const h = ambiente({ respostas: [new Error('A extensão mudou — funções não encontradas no painel: importarPautaPdf')] });
    const rh = await A.rotinaAuto(EV, h.cfg);
    ok(rh.erro && h.travaAberta() && h.env.length === 1 && /^⚠️ Modo automático: não consegui preparar a pauta da sessão de 26\/11, 10h \(A extensão mudou[^)]*\)\. O que já foi feito está salvo\. Se a pauta já aparece no \/trocarpauta, termine com \/analisar e \/pauta; se não, comece por \/importar\.$/.test(h.edicoes.at(-1).texto) && /A extensão mudou/.test(h.fb['/bot/auto_rotinas/83300'].erro),
      'erro no painel: o grupo é avisado com a causa e o caminho manual, a trava é devolvida e nada estoura');
    ok(A.cargaResponsaveis([]) === '' && A.nomePdf('') === 'pauta.pdf' && /sessão de 26\/11\.$|sessão de 26\/11…$/.test(A.textoProgresso({ data: '2026-11-26' }, { fase: 'pauta' })), 'textos de reserva: sem responsáveis, sem título e sessão sem hora');
  }

  // Varredura de 26/11/2026.
  console.log('\n== 3b. mensagem longa, envio que falha e bot que reinicia no meio ==');
  {
    // (M3) pauta grande: a mensagem dos apelidos passa do limite do Telegram
    const longo = Array.from({ length: 80 }, (_, i) => `▪️ *PL ${1000 + i}/2026* (${'apelido bem comprido da matéria '.repeat(4).trim()})`).join('\n');
    const a = ambiente({ respostas: [{ ...RESULTADO, apelidos: longo }] });
    const r = await A.rotinaAuto(EV, a.cfg);
    const partes = a.env.filter(e => e.tipo === 'msg').slice(1, -1).map(e => e.texto);   // entre o aviso de início e os itens do Podemos
    ok(longo.length > 8000 && r.ok && partes.length >= 3 && partes.every(p => p.length <= 3900 && !p.startsWith('\n')) && partes.join('\n') === longo && a.env.at(-1).texto === RESULTADO.podemos.texto,
      `mensagem de apelidos de ${longo.length} caracteres: vai em ${partes.length} mensagens, cortadas em quebra de linha, sem perder nada — e os itens do Podemos saem depois`);
    ok(A.fatiar('abc').join() === 'abc' && A.fatiar('').length === 0 && A.fatiar('x'.repeat(5000)).every(p => p.length <= 3900), 'texto curto vai inteiro; texto sem quebra de linha também é cortado');
    // um envio que falha não desfaz o resto nem vira "não consegui preparar a pauta"
    const b = ambiente({ falhaEnvio: /^▪️ \*PL 724/ });
    const rb = await A.rotinaAuto(EV, b.cfg);
    const tb = b.edicoes.at(-1).texto;
    ok(rb.ok && rb.enviosFalhos.length === 1 && b.env.map(e => e.tipo).join() === 'msg,doc,msg' && b.env.at(-1).texto === RESULTADO.podemos.texto && /^✅ Modo automático/.test(tb) && /⚠ Não consegui mandar ao grupo: a mensagem dos apelidos \(Bad Request: message is too long\)\./.test(tb) && !/não consegui preparar/.test(tb),
      'apelidos recusados pelo Telegram: o PDF e os itens do Podemos saem assim mesmo, e o resumo diz o que não foi — em vez de "não consegui preparar a pauta"');
    ok(b.fb['/bot/auto_rotinas/83300'].terminadaEm && !b.fb['/bot/auto_rotinas/83300'].erro && b.fb['/bot/auto_rotinas/83300'].enviosFalhos.length === 1, 'e a rotina fica registrada como feita, com o envio que faltou');

    // (M4) o bot reiniciou no meio da rotina (uma atualização, por exemplo)
    const pela_metade = { data: '2026-11-26', hora: '10:00', iniciadaEm: '2026-11-25T23:50:00.000Z', tentativas: 1, statusChat: 'GRUPO', statusMid: 55 };
    const c = ambiente({ registros: { 83300: pela_metade } });
    ok((await A.rotinaAuto(EV, c.cfg)).pulou === 'já feita' && !c.execs.length, 'pelo gatilho normal, sessão já começada não roda de novo');
    const rc = await A.retomarRotinasInterrompidas({ ...c.cfg, agora: () => '2026-11-26T00:10' });
    ok(rc.length === 1 && rc[0].ok && c.execs.length === 1 && c.execs[0].sessao.id === '83300' && c.execs[0].sessao.data === '2026-11-26', 'na subida do bot, a rotina que ficou pela metade é retomada (a sessão ainda não começou)');
    ok(c.env.map(e => e.tipo).join() === 'doc,msg,msg' && c.edicoes.every(e => e.id === 55) && /\(Retomando: o bot reiniciou no meio\.\)$/.test(c.edicoes[0].texto) && /^✅ Modo automático/.test(c.edicoes.at(-1).texto),
      'sem mandar outro aviso: o "preparando…" que ficou no grupo é o que passa a ser atualizado, até virar o resumo');
    ok(c.fb['/bot/auto_rotinas/83300'].tentativas === 2 && c.fb['/bot/auto_rotinas/83300'].terminadaEm && (await A.retomarRotinasInterrompidas({ ...c.cfg, agora: () => '2026-11-26T00:20' })).length === 0 && c.execs.length === 1, 'a retomada acontece uma vez; rotina terminada não é retomada');
    const d = ambiente({ registros: { 83300: pela_metade } });
    const rd = await A.retomarRotinasInterrompidas({ ...d.cfg, agora: () => '2026-11-26T10:30' });
    ok(rd.length === 1 && rd[0].erro && !d.execs.length && !d.env.length && d.edicoes.length === 1 && d.edicoes[0].id === 55 && /^⚠️ Modo automático: a preparação da pauta da sessão de 26\/11, 10h foi interrompida e a sessão já começou\./.test(d.edicoes[0].texto) && d.fb['/bot/auto_rotinas/83300'].terminadaEm,
      'se a sessão já começou, não roda: só corrige o aviso que tinha ficado como "preparando…"');
    const e = ambiente({ registros: { 83300: { ...pela_metade, tentativas: 2 } } });
    const re = await A.retomarRotinasInterrompidas({ ...e.cfg, agora: () => '2026-11-26T00:10' });
    ok(re[0].erro === 'foi interrompida duas vezes' && !e.execs.length && /foi interrompida duas vezes/.test(e.edicoes[0].texto), 'interrompida pela segunda vez: desiste e avisa (não entra em laço de reinício)');
    const f = ambiente({ ligado: false, registros: { 83300: pela_metade } });
    ok((await A.retomarRotinasInterrompidas({ ...f.cfg, agora: () => '2026-11-26T00:10' })).length === 0 && !f.execs.length && !f.edicoes.length, 'com o modo desligado, nada é retomado');
    const g = ambiente();
    await A.rotinaAuto(EV, g.cfg);
    ok(g.fb['/bot/auto_rotinas/83300'].statusMid === 1 && g.fb['/bot/auto_rotinas/83300'].statusChat === 'GRUPO' && g.fb['/bot/auto_rotinas/83300'].tentativas === 1, 'a rotina guarda qual é a mensagem de aviso, para poder retomá-la');
  }

  // PAUTA REPUBLICADA (10/12/2026): a convocação chama a rotina de novo com `atualizar` quando entra ou sai matéria.
  console.log('\n== 3c. pauta republicada: atualização ==');
  {
    const feita = { data: '2026-11-26', hora: '10:00', iniciadaEm: '2026-11-25T23:00:00Z', terminadaEm: '2026-11-25T23:10:00Z', pautaId: '26-11-2026', statusChat: 'GRUPO', statusMid: 9, tentativas: 1 };
    const ATUAL = { ...RESULTADO, existente: true, atualizada: { entrou: ['PL 9999/2026'], saiu: ['PL 2611/2021'] } };
    const a = ambiente({ registros: { 83300: feita }, respostas: [ATUAL] });
    ok((await A.rotinaAuto(EV, a.cfg)).pulou === 'já feita' && !a.execs.length, 'sem `atualizar`, a sessão já preparada não roda de novo');
    const r = await A.rotinaAuto(EV, a.cfg, { atualizar: true });
    ok(r.ok && a.execs.length === 1 && a.execs[0].atualizar === true && a.execs[0].sessao.id === 83300, 'com `atualizar`, o painel roda de novo, em modo de atualização');
    ok(/^🔄 Modo automático: a pauta da sessão de 26\/11, 10h foi republicada — atualizo a pauta no SisPode, gero as notas das matérias novas/.test(a.env[0].texto) && a.env[0].texto !== undefined && !a.edicoes.some(e => e.id === 9),
      'o grupo recebe um aviso novo (o resumo da primeira rodada não é sobrescrito)');
    ok(a.env.map(e => e.tipo).join() === 'msg,doc,msg,msg', 'o material sai de novo: PDF, apelidos e itens do Podemos');
    ok(/\n• Pauta: atualizada no SisPode pela versão republicada — entrou PL 9999\/2026; saiu PL 2611\/2021\. Responsáveis e notas das demais matérias mantidos\.\n/.test(a.edicoes.at(-1).texto), 'o resumo diz o que entrou e o que saiu da pauta do SisPode');
    const reg = a.fb['/bot/auto_rotinas/83300'];
    ok(reg.atualizar === true && reg.atualizacoes === 1 && reg.terminadaEm && reg.terminadaEm !== feita.terminadaEm && reg.tentativas === 1, 'o registro conta a atualização e fecha de novo');

    const b = ambiente({ registros: { 83300: { ...feita, terminadaEm: undefined } }, respostas: [ATUAL] });
    delete b.fb['/bot/auto_rotinas/83300'].terminadaEm;
    let chamadas = 0;
    b.cfg.esperar = async () => { if (++chamadas === 2) b.fb['/bot/auto_rotinas/83300'].terminadaEm = '2026-11-25T23:30:00Z'; };
    const rb = await A.rotinaAuto(EV, b.cfg, { atualizar: true });
    ok(rb.ok && chamadas === 2 && b.execs.length === 1, 'rotina da mesma sessão ainda rodando: espera ela terminar e então atualiza');
    const c = ambiente({ registros: { 83300: feita } });
    c.fb['/bot/auto_rotinas/83300'] = { ...feita, terminadaEm: undefined }; delete c.fb['/bot/auto_rotinas/83300'].terminadaEm;
    let n = 0; c.cfg.esperar = async () => { n++; };
    ok((await A.rotinaAuto(EV, c.cfg, { atualizar: true })).pulou === 'em andamento' && n === 60 && !c.execs.length, '…por até 1 hora; depois disso, desiste sem rodar duas vezes ao mesmo tempo');
  }

  // A mesclagem do painel (worker.rotinaPautaDaSessao, `atualizar`), rodada com o caso de 10/12/2026: a pauta
  // salva tinha 30 itens; a republicada, 29 — a PEC 287/2016 subiu do 30º para o 7º item e o PL 2611/2021 saiu.
  console.log('\n== 3d. pauta republicada: a mesclagem no painel ==');
  {
    const vm = require('vm');
    const worker = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
    const ini = worker.indexOf('const pauta = await page.evaluate(') + 'const pauta = await page.evaluate('.length;
    const fn = worker.slice(ini, worker.indexOf('}, sessao || null, pdf, !!atualizar);') + 1);
    const chaves = ['REQ-4538-2026', 'REQ-4572-2026', 'REQ-4591-2026', 'PL-6461-2019', 'MSC-513-2026', 'PL-2611-2021', 'PL-1922-2022', 'PEC-287-2016'];
    const salva = { id: '10-12-2026', titulo: 'Pauta — 10/12/2026', sessaoOficial: { eventoId: '85715', url: 'https://x/codteor=3213900', data: '2026-12-10' },
      itens: chaves.map((c, i) => { const [sigla, numero, ano] = c.split('-'); return { chave: c, sigla, numero, ano, ordem: i + 1, ementa: 'antiga', analista: c === 'PL-1922-2022' ? '' : `Servidor ${i}`, vinculo: c.startsWith('REQ') ? 'x' : undefined }; }) };
    const novaOrdem = ['REQ-4538-2026', 'REQ-4572-2026', 'REQ-4591-2026', 'PEC-287-2016', 'PL-6461-2019', 'MSC-513-2026', 'PL-1922-2022', 'PL-9999-2026'];
    const gravadas = [];
    const ctx = vm.createContext({
      FIREBASE_URL: 'https://fb', state: { pauta: null }, console,
      fetch: async url => ({ ok: true, json: async () => (/\/pautas\.json$/.test(url) ? { '10-12-2026': salva, 'velha': { uploadedAt: '2026-11-01', itens: [{ chave: 'PL-9999-2026', analista: 'Herdeiro' }] } } : null) }),
      carregarConfig: async () => {}, carregarPautaPorId: async id => { ctx.state.pauta = JSON.parse(JSON.stringify(salva)); ctx.state.pauta.itens.forEach(it => { it.analise = null; it.enriquecimento = { status: 'pendente' }; }); },
      plenPdfDaSessao: async () => ({ buffer: new ArrayBuffer(4), url: 'https://x/codteor=3214038' }),
      extrairTextoPdf: async () => 'texto', recuperarLacunasImportacao: async () => null,
      parsearPauta: () => ({ itens: novaOrdem.map((c, i) => { const [sigla, numero, ano] = c.split('-'); return { sigla, numero, ano, ordem: i + 1, ementa: 'nova' }; }) }),
      normalizarItem: it => ({ ...it, chave: it.chave || `${it.sigla}-${it.numero}-${it.ano}`, enriquecimento: { status: 'pendente' }, analise: null, analiseStatus: 'sem_analise' }),
      carregarServidores: async () => ['Servidor 0', 'Servidor 1', 'Herdeiro'],
      herdarResponsaveis: (itens, pautas, srv) => { for (const it of itens) if (!it.analista && it.chave === 'PL-9999-2026') it.analista = 'Herdeiro'; },
      distribuirResponsaveis: itens => { for (const it of itens) if (!it.analista) it.analista = 'Sorteado'; },
      renderizarPauta: () => {}, enriquecerItens: () => {}, fbSalvarPauta: async p => { gravadas.push(JSON.parse(JSON.stringify(p))); },
      tipoLabel: s => s, sincronizarSessaoDestaques: async () => {},
    });
    const rodar = vm.runInContext(`(${fn})`, ctx);
    const r = await rodar({ id: 85715, data: '2026-12-10', hora: '16:00' }, null, true);
    const it = gravadas[0] && gravadas[0].itens;
    ok(r.existente === true && r.pautaId === '10-12-2026' && gravadas.length === 1 && it.map(x => x.chave).join() === novaOrdem.join(), 'a pauta salva da sessão passa a ter a lista e a ordem da versão republicada, com o mesmo id');
    ok(r.atualizada.entrou.join() === 'PL 9999/2026' && r.atualizada.saiu.join() === 'PL 2611/2021', 'a rotina devolve o que entrou e o que saiu');
    const por = Object.fromEntries(it.map(x => [x.chave, x]));
    ok(por['PEC-287-2016'].analista === 'Servidor 7' && por['REQ-4538-2026'].analista === 'Servidor 0' && por['REQ-4538-2026'].vinculo === 'x' && por['PEC-287-2016'].ordem === 4 && por['PEC-287-2016'].ementa === 'nova',
      'matéria que continua: mantém o responsável e o que a equipe pôs nela, e ganha a posição e os dados da versão nova');
    ok(por['PL-9999-2026'].analista === 'Herdeiro' && por['PL-1922-2022'].analista === 'Sorteado', 'matéria nova herda o responsável de quem já a acompanhava; sem responsável, vai ao sorteio');
    ok(gravadas[0].sessaoOficial.url === 'https://x/codteor=3214038' && gravadas[0].sessaoOficial.eventoId === '85715' && gravadas[0].atualizadaEm, 'a pauta passa a apontar para o PDF republicado e registra quando foi atualizada');
    gravadas.length = 0;
    const r2 = await rodar({ id: 85715, data: '2026-12-10', hora: '16:00' }, null, false);
    ok(r2.existente && !r2.atualizada && !gravadas.length, 'sem `atualizar`, a pauta salva fica como está (o comportamento de antes)');
    // 22/12/2026: matéria que a equipe incluiu à mão e que o PDF republicado não traz
    {
      const base = JSON.parse(JSON.stringify(salva.itens));
      const manual = (sigla, numero, ordem) => ({ chave: `${sigla}-${numero}-2026`, sigla, numero: String(numero), ano: '2026', ordem, analista: 'Maria', adicionadoManualmente: true });
      salva.itens.push(manual('PL', 7001, null), manual('PL', 7002, 2), manual('PL', 7003, 40), manual('PL', 9999, null));
      const m = await rodar({ id: 85715, data: '2026-12-10', hora: '16:00' }, null, true);
      const itens = gravadas[0].itens, pm = Object.fromEntries(itens.map(x => [x.chave, x]));
      ok(['PL-7001-2026', 'PL-7002-2026', 'PL-7003-2026'].every(c => pm[c] && pm[c].analista === 'Maria' && pm[c].adicionadoManualmente) && itens.length === novaOrdem.length + 3, 'matéria incluída à mão pela equipe continua na pauta republicada, com o responsável');
      ok(m.atualizada.saiu.join() === 'PL 2611/2021' && m.atualizada.mantidos.join() === 'PL 7001/2026,PL 7002/2026,PL 7003/2026', 'ela não é anunciada como "saiu"; vai na lista das mantidas');
      ok(pm['PL-7002-2026'].ordem === null && pm['PL-7003-2026'].ordem === 40, 'número já usado pela versão nova não se repete; número livre é respeitado');
      ok(pm['PL-9999-2026'].analista === 'Maria' && !pm['PL-9999-2026'].adicionadoManualmente && itens.filter(x => x.chave === 'PL-9999-2026').length === 1 && !m.atualizada.entrou.length, 'a que passou a constar do PDF deixa de ser "manual", sem duplicar e sem trocar de responsável');
      const txt = A.textoResumo(EV, { ...RESULTADO, atualizada: m.atualizada });
      ok(/saiu PL 2611\/2021\..*Mantive PL 7001\/2026, PL 7002\/2026, PL 7003\/2026, que a equipe incluiu à mão e não constam da versão republicada\./.test(txt), 'o resumo do grupo diz quais foram mantidas e por quê');
      salva.itens = base; gravadas.length = 0;
    }
    ctx.plenPdfDaSessao = async () => null;
    const r3 = await rodar({ id: 85715, data: '2026-12-10', hora: '16:00' }, null, true);
    ok(r3.existente && !r3.atualizada && !gravadas.length, 'sem o PDF novo na página da sessão, a pauta salva também fica como está');
  }

  console.log('\n== 4. a ligação com o bot e com a extensão ==');
  {
    const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8'), worker = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
    const conv = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'convocacao.js'), 'utf8'), an = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
    const cmd = idx.slice(idx.indexOf("bot.command('auto'"), idx.indexOf('// ---------- Corrigir uma mensagem publicada no grupo'));
    ok(/if \(String\(ctx\.from\.id\) !== ADMIN_USER_ID\) return ctx\.reply\('Só o administrador liga\/desliga o modo automático/.test(cmd) && /await setAutoLigado\(arg === 'on', nomeDe\(ctx\)\)/.test(cmd) && /const s = await statusAuto\(\);/.test(cmd), '/auto on|off é só do administrador (a chave é dele); sem argumento, mostra o estado');
    ok(/\{ command: 'auto', description: /.test(idx) && /'\/auto — modo automático:/.test(idx), 'o comando está no menu do administrador e na ajuda');
    const liga = idx.slice(idx.indexOf('const cfgAuto = {'), idx.indexOf("console.log('Monitor de sessão desativado"));
    ok(/perfil: \(\) => getPerfil\(ADMIN_USER_ID\)/.test(liga) && /executar: rotinaPautaDaSessao/.test(liga) && /destino: \(\) => \(MONITOR_ENSAIO \? ADMIN_USER_ID : GRUPO_CHAT_ID\)/.test(liga)
      && /travar: \(\) => \{ if \(_workerOcupado\) return false; _workerOcupado = true; return true; \}/.test(liga) && /destravar: \(\) => \{ _workerOcupado = false; \}/.test(liga) && /aoAnunciarComPauta: ev => rotinaAuto\(ev, cfgAuto\)/.test(liga) && /retomarRotinasInterrompidas\(cfgAuto\)/.test(liga),
      'o gatilho é a convocação com pauta: chave do admin, mesmo destino da convocação (grupo; em ensaio, o admin) e a mesma trava do /analisar');
    ok(/if \(linhas\.length && cfg\.aoAnunciarComPauta\) \{\s*Promise\.resolve\(\)\.then\(\(\) => cfg\.aoAnunciarComPauta\(ev\)\)\.catch\(/.test(conv), 'a convocação não espera a rotina (que leva minutos) nem cai se ela falhar');
    const rot = worker.slice(worker.indexOf('async function rotinaPautaDaSessao('), worker.indexOf('/** Renderiza o HTML de impressão'));
    ok(/String\(p\.sessaoOficial\?\.eventoId \|\| ''\) === String\(ev\.id\)/.test(rot) && /await carregarPautaPorId\(ja\[0\]\);/.test(rot) && rot.indexOf('carregarPautaPorId(ja[0])') < rot.indexOf('plenPdfDaSessao(ev.id)'), 'pauta desta sessão já importada pela equipe: é ela que vale, antes de baixar qualquer coisa');
    ok(/await importarPautaPdf\(pdf\.buffer, plenNomeArquivo\(ev\.data, [^)]*\),\s*\{ eventoId: String\(ev\.id\), url: pdf\.url, data: ev\.data \}, \{ automatico: true \}\)/.test(rot), 'senão, importa a pauta oficial pelo caminho do calendário do Plenário, em modo automático');
    ok(/if \(r !== 'existente'\) \{ try \{ await fbSalvarPauta\(state\.pauta\); \} catch \(e\) \{ return \{ erro: `a pauta foi lida, mas não consegui gravá-la no banco/.test(rot), 'a pauta importada só segue adiante depois de GRAVADA (o navegador fecha no fim do trabalho; antes a gravação não era aguardada)');
    ok(/if \(perfil\?\.apiKey\) \{[\s\S]*?gerarEAguardar\(page,/.test(rot) && /montarMensagemApelidos\(\)\.texto/.test(rot) && /podemos: montarMensagemPropPartido\(\)/.test(rot) && /_htmlImpressaoPautaPlenario\(state\.pauta, logo, false\)/.test(rot) && !/\beval\(/.test(rot),
      'o painel gera só com chave, e o material sai das funções da extensão (apelidos, itens do Podemos, PDF); sem eval, que a página da extensão proíbe');
    // tudo o que a rotina chama existe no painel
    const pag = an + ['plenario-calendario.js', 'ia-comum.js', 'pauta-parser.js'].map(a => fs.readFileSync(path.join(RAIZ, a), 'utf8')).join('\n');
    const nomes = ['importarPautaPdf', 'plenPdfDaSessao', 'plenNomeArquivo', 'montarMensagemApelidos', 'montarMensagemPropPartido', 'enriquecerItem', 'carregarPautaPorId', 'prepararApelidos', 'carregarLogoDataUrl', '_htmlImpressaoPautaPlenario', 'gerarTodasAsAnalises', 'carregarConfig', 'tipoLabel',
      // pauta republicada (atualização)
      'extrairTextoPdf', 'parsearPauta', 'normalizarItem', 'herdarResponsaveis', 'distribuirResponsaveis', 'carregarServidores', 'enriquecerItens', 'fbSalvarPauta', 'recuperarLacunasImportacao', 'renderizarPauta'];
    const faltam = nomes.filter(n => !new RegExp(`(?:async )?function ${n}\\(`).test(pag));
    ok(!faltam.length && /const enriquecimentoFalhou = /.test(an) && /<script src="plenario-calendario\.js">/.test(fs.readFileSync(path.join(RAIZ, 'analise.html'), 'utf8')) && /<script src="pauta-parser\.js">/.test(fs.readFileSync(path.join(RAIZ, 'analise.html'), 'utf8')), `as funções que a rotina chama existem na página do Plenário${faltam.length ? ' — faltam: ' + faltam.join(', ') : ''}`);
    const imp = an.slice(an.indexOf('async function importarPautaPdf('), an.indexOf('function normalizarItem('));
    ok(/if \(escolha && escolha\.existente\) \{[\s\S]*?await carregarPautaPorId\(escolha\.existente\);[\s\S]*?if \(!state\.pauta \|\| state\.pauta\.id !== escolha\.existente\) throw new Error\([^)]*\);\s*return 'existente';/.test(imp) && /return mesmaSessao \? \{ existente: idPauta \} : await proximoIdLivre\(idPauta\);/.test(an)
      && imp.indexOf('herdarResponsaveis(state.pauta.itens') > 0 && imp.indexOf('herdarResponsaveis(state.pauta.itens') < imp.indexOf('distribuirResponsaveis(state.pauta.itens'),
      'na extensão, a importação automática não pergunta nem sobrescreve; a pauta nova mantém o responsável de quem já acompanhava a matéria e sorteia o resto');
  }

  // PARECER NOVO (03/12/2026): depois de gerar ou aproveitar as notas, uma vez, a rotina confere as notas que já
  // existiam; onde saiu parecer novo, regera a nota (mesmo editada por servidor) e avisa no grupo o porquê.
  console.log('\n== 5. parecer novo: conferência, regeração e aviso ==');
  {
    const vm = require('vm');
    const W = require(path.join(RAIZ, 'bot', 'src', 'worker.js'));
    const DESDE = '2026-12-03T12:00:00.000Z';
    /** Painel de mentira: as funções que a rotina chama pelo nome, sobre uma pauta em memória. */
    const painel = ({ itens, novosDe = {}, inconclusas = [], estoura = [], geraErro = [], semChave = false }) => {
      const reg = { verificados: [], gerados: [], carregados: [] };
      const ctx = vm.createContext({
        state: { pauta: { itens } }, window: {}, Promise, String, Date,
        tipoLabel: s => s,
        fbCarregarAnalise: async it => { reg.carregados.push(it.chave); return it._noBanco || null; },
        verificarAtualizacaoItem: async it => {
          reg.verificados.push(it.chave);
          if (estoura.includes(it.chave)) throw new Error('Protocol error: timeout');
          if (inconclusas.includes(it.chave)) return { novos: [], inconclusa: true };
          return { novos: novosDe[it.chave] || [] };
        },
        _resumoNovos: novos => novos.map(n => `${n.rotulo}${n.data ? ' de ' + n.data.split('-').reverse().join('/') : ''}`).join('; '),
        gerarAnaliseItem: async (it, forcar) => {
          reg.gerados.push([it.chave, forcar]);
          if (semChave) return;                                   // o painel só mostra o aviso e volta
          if (geraErro.includes(it.chave)) throw new Error('HTTP 529 do provedor');
          it.analise = { markdown: 'nota nova', documentos: [{ tipo: 'parecer', url: 'novo' }], geradoEm: '2026-12-03T12:07:00.000Z' };
          it.analiseStatus = 'ok';
        },
      });
      const page = { evaluate: async (fn, arg) => vm.runInContext(`(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`, ctx) };
      return { page, reg, itens };
    };
    const nota = (extra = {}) => ({ markdown: 'nota da equipe', documentos: [{ tipo: 'parecer', url: 'velho' }], geradoEm: '2026-11-25T15:00:00.000Z', ...extra });
    const it = (sigla, numero, extra = {}) => ({ tipoCategoria: 'projeto', sigla, numero: String(numero), ano: '2025', chave: `${sigla}-${numero}-2025`, analiseStatus: 'ok', ...extra });
    const rapido = { desde: DESDE, esperaMs: 5, folgaMs: 0 };

    const P = painel({
      itens: [
        it('PL', 4675, { analise: nota({ editadoPor: 'Maria' }) }),                         // parecer novo, nota editada por servidora
        it('PL', 10, { analise: nota() }),                                                   // em dia
        it('PL', 20, { analise: nota({ geradoEm: '2026-12-03T12:03:00.000Z' }) }),           // gerada AGORA: acabou de ler a fonte
        it('REQ', 30, { tipoCategoria: 'requerimento', analise: nota() }),                   // o botão não confere requerimento
        it('PL', 40, { analise: nota({ docsDoAnalista: true }) }),                           // documento do analista: nada a comparar
        it('PL', 50, { analise: { markdown: 'à mão', manual: true, geradoEm: '2026-11-25T15:00:00.000Z' } }),   // nota escrita à mão
        it('PL', 60, { analise: null, analiseStatus: 'sem_analise', _noBanco: nota() }),     // nota da equipe ainda não lida do banco
        it('PL', 70, { analise: null, analiseStatus: 'sem_analise' }),                       // sem nota
      ],
      novosDe: { 'PL-4675-2025': [{ rotulo: 'PRLP nº 3', data: '2026-12-02' }], 'PL-60-2025': [{ rotulo: 'PRLP nº 2', data: '2026-12-01' }] },
    });
    const prog = [];
    const r = await W._teste.conferirPareceresNovos(P.page, { ...rapido, onProgress: p => prog.push(p) });
    ok(P.reg.verificados.join() === 'PL-4675-2025,PL-10-2025,PL-60-2025' && r.verificadas === 3,
      'confere só nota de projeto que já existia: fica de fora a gerada agora, a de requerimento, a de documento do analista, a escrita à mão e o item sem nota');
    ok(P.reg.carregados.join() === 'PL-60-2025,PL-70-2025' && P.itens[6].analise.geradoEm === '2026-12-03T12:07:00.000Z', 'a nota da equipe que o painel ainda não tinha lido do banco entra na conferência');
    ok(JSON.stringify(P.reg.gerados) === '[["PL-4675-2025",true],["PL-60-2025",true]]', 'onde saiu parecer novo, a nota é regerada (forçando: a que existe não é reaproveitada); a que está em dia fica como está');
    ok(JSON.stringify(r.novos) === '[{"item":"PL 4675/2025","parecer":"PRLP nº 3 de 02/12/2026","regerada":true,"editadaPor":"Maria"},{"item":"PL 60/2025","parecer":"PRLP nº 2 de 01/12/2026","regerada":true}]' && !r.inconclusas.length,
      'o retorno diz qual proposição, qual parecer novo e que a nota foi regerada — inclusive a editada por servidor, com o nome de quem editou');
    ok(JSON.stringify(prog) === '[{"regerando":"PL 4675/2025"},{"regerando":"PL 60/2025"}]', 'o progresso avisa qual nota está sendo regerada');

    const Q = painel({ itens: [it('PL', 1, { analise: nota() }), it('PL', 2, { analise: nota() }), it('PL', 3, { analise: nota() }), it('PL', 4, { analise: nota() })],
      novosDe: { 'PL-1-2025': [{ rotulo: 'PRLP nº 2', data: '2026-12-02' }], 'PL-4-2025': [{ rotulo: 'SBT-A nº 1', data: '' }] }, inconclusas: ['PL-2-2025'], estoura: ['PL-3-2025'], geraErro: ['PL-1-2025'] });
    const q = await W._teste.conferirPareceresNovos(Q.page, rapido);
    ok(q.inconclusas.join() === 'PL 2/2025,PL 3/2025', 'fonte que não respondeu (ou conferência que estourou) fica como "não verificada", não como "em dia"');
    ok(q.novos[0].regerada === false && /HTTP 529/.test(q.novos[0].erro) && q.novos[1].regerada === true && q.novos[1].parecer === 'SBT-A nº 1', 'falha ao regerar uma nota é dita e não impede as outras');
    const S = painel({ itens: [it('PL', 1, { analise: nota() })], novosDe: { 'PL-1-2025': [{ rotulo: 'PRLP nº 2', data: '2026-12-02' }] } });
    const s = await W._teste.conferirPareceresNovos(S.page, { ...rapido, regerar: false });
    ok(!S.reg.gerados.length && s.novos[0].regerada === false && s.novos[0].erro === 'sem chave de IA', 'administrador sem chave: o parecer novo é apontado, e a nota não é regerada');
    const T = painel({ itens: [it('PL', 1, { analise: nota() })], novosDe: { 'PL-1-2025': [{ rotulo: 'PRLP nº 2', data: '2026-12-02' }] }, semChave: true });
    const t = await W._teste.conferirPareceresNovos(T.page, rapido);
    ok(t.novos[0].regerada === false && t.novos[0].erro === 'a nota não foi gerada', 'geração que volta sem nota nova (a anterior continua lá) não é dada como regerada');

    // o aviso no grupo
    const L = A.linhasPareceresNovos(r);
    ok(L.length === 2 && L[0] === '🔄 Parecer novo — PL 4675/2025: PRLP nº 3 de 02/12/2026. Por isso a nota foi regerada sobre o texto novo (a anterior, editada por Maria, foi substituída).'
      && L[1] === '🔄 Parecer novo — PL 60/2025: PRLP nº 2 de 01/12/2026. Por isso a nota foi regerada sobre o texto novo.', 'o grupo é avisado de qual proposição teve parecer novo e de que foi por isso que a nota foi regerada');
    const Lq = A.linhasPareceresNovos(q);
    ok(/^⚠ Parecer novo — PL 1\/2025: PRLP nº 2 de 02\/12\/2026\. A nota NÃO foi regerada \(HTTP 529 do provedor\): regere no painel\.$/.test(Lq[0]) && /^⚠ Não consegui verificar se há parecer novo em: PL 2\/2025, PL 3\/2025/.test(Lq[2]),
      'o que não deu para regerar ou verificar também é dito');
    ok(!A.linhasPareceresNovos(null).length && !A.linhasPareceresNovos({ verificadas: 5, novos: [], inconclusas: [] }).length, 'sem parecer novo, o resumo não ganha linha nenhuma');
    const resumo = A.textoResumo(EV, { ...RESULTADO, atualizacoes: r });
    ok(resumo.split('\n').some(l => l.startsWith('🔄 Parecer novo — PL 4675/2025')) && resumo.indexOf('🔄 Parecer novo') > resumo.indexOf('• Itens do Podemos') && resumo.indexOf('🔄 Parecer novo') < resumo.indexOf('O PDF é material de urgência'), 'as linhas entram no resumo que fecha a rotina no grupo');
    ok(A.textoProgresso(EV, { fase: 'atualizacoes', titulo: 'Pauta — 03/12/2026' }) === '⚙️ Modo automático — Pauta — 03/12/2026: verificando se saiu parecer novo nas matérias que já tinham nota…'
      && A.textoProgresso(EV, { fase: 'atualizacoes', titulo: 'Pauta — 03/12/2026', regerando: 'PL 4675/2025' }) === '⚙️ Modo automático — Pauta — 03/12/2026: saiu parecer novo do PL 4675/2025 — regerando a nota…', 'o aviso de andamento diz que está verificando e qual nota está regerando');

    // a ligação: uma vez por rotina, depois das notas e antes do material; falha não derruba a rotina
    const worker = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
    const rot = worker.slice(worker.indexOf('async function rotinaPautaDaSessao('), worker.indexOf('/** Renderiza o HTML de impressão'));
    ok((rot.match(/conferirPareceresNovos\(/g) || []).length === 1 && rot.indexOf('gerarEAguardar(page,') < rot.indexOf('conferirPareceresNovos(') && rot.indexOf('conferirPareceresNovos(') < rot.indexOf("await fase('material'"),
      'a conferência roda uma vez só por rotina: depois de gerar (ou aproveitar) as notas e antes de montar o PDF');
    ok(/conferirPareceresNovos\(page, \{ desde: inicio, regerar: !!perfil\?\.apiKey,/.test(rot) && /catch \(e\) \{ atualizacoes = \{ verificadas: 0, novos: \[\], inconclusas: \[\], erro:/.test(rot) && /return \{ \.\.\.pauta, notas, atualizacoes,/.test(rot),
      'só regera com chave de IA; se a conferência falhar, o material sai do mesmo jeito e o resumo diz que ela não rodou');
    ok(/'verificarAtualizacaoItem', '_resumoNovos'/.test(worker) && /'gerarAnaliseItem'/.test(worker), 'as funções do painel que a conferência usa são conferidas ao abrir o painel');
    ok(/^⚠ A verificação de parecer novo não rodou \(tempo esgotado\)/.test(A.linhasPareceresNovos({ novos: [], inconclusas: [], erro: 'tempo esgotado' })[0]), 'conferência que não rodou é dita no resumo');
  }

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error('ERRO FATAL:', e); process.exit(1); });
