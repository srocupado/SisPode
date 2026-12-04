// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: rotina das Medidas Provisórias — destinatários (/mpdestinos), sonda de MP nova, aviso e entrega da
// nota (bot/src/mp-rotina.js).
//
// Regras combinadas em 04/12/2026:
//  · só recebe aviso e nota de MP, além do administrador, quem ele marcar no /mpdestinos (usuários autorizados
//    e, se quiser, o grupo);
//  · MP nova: o aviso sai para o administrador e para os marcados; só o administrador recebe o botão de gerar
//    a nota — ela sai na chave dele e vai para ele e para a lista;
//  · a nota pedida por /mp sai na chave de quem pediu e vai só para quem pediu (isso fica no index.js).
// Premissa herdada do Concierge: não perder MP — "não consegui checar" nunca vira "não há MP nova", e falha
// não fica em silêncio.
// Tudo dublado (Telegram, Planalto, IA, relógio); o disco é uma pasta temporária.
// Uso: node testes/bot-mp-rotina.test.js
const fs = require('fs'), os = require('os'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { criarRotinaMP, ultimaMPnaCamara } = require(path.join(RAIZ, 'bot', 'src', 'mp-rotina.js'));
const { MPInconclusiva } = require(path.join(RAIZ, 'bot', 'src', 'mp.js'));

const ADMIN = '100', ANA = '201', BETO = '202', CARLA = '203', GRUPO = '-1009';
const mpDe = (numero, pub = '2026-12-04', extra = {}) => ({ numero: String(numero), ano: +pub.slice(0, 4), titulo: `MP ${numero}`,
  ementa: `Ementa da MP ${numero}.`, texto: 'Art. 1º', dataPublicacao: pub, dataPublicacaoConfirmada: true, edicao: 'Normal',
  url: `https://planalto/mpv${numero}.htm`, ...extra });

function mundo({ autorizados = [ANA, BETO], grupoId = GRUPO, perfis = { [ADMIN]: { provedor: 'gemini', apiKey: 'k-admin' } }, existentes = [1403, 1404, 1405], camara = { numero: '1403', ano: 2026 } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-rotina-'));
  const m = { dir, envios: [], bloqueados: new Set(), autorizados: [...autorizados], existentes: new Set(existentes), planalto: 'ok',
    relogio: new Date('2026-12-04T15:00:00Z'), notas: [], camara, log: [] };
  const checar = id => { if (m.bloqueados.has(String(id))) throw new Error('Forbidden: bot was blocked by the user'); };
  const api = {
    sendMessage: async (id, texto, extra = {}) => { checar(id); m.envios.push({ tipo: 'msg', id: String(id), texto, extra }); return { message_id: m.envios.length }; },
    sendDocument: async (id, arq, extra = {}) => { checar(id); m.envios.push({ tipo: 'doc', id: String(id), arq, extra }); return { message_id: m.envios.length }; },
  };
  const buscarMPnosAnos = async (numero, anos) => {
    if (m.planalto !== 'ok') throw new MPInconclusiva(m.planalto);
    return m.existentes.has(+numero) ? mpDe(numero) : null;
  };
  // Mesma lógica de bot/src/mp.js (testada em bot-mp.test.js), sobre o conjunto `existentes`.
  const sondarNovas = async (ultimo, anos, { conhecidas } = {}) => {
    if (m.planalto !== 'ok') throw new MPInconclusiva(m.planalto);
    if (!m.existentes.has(ultimo)) throw new MPInconclusiva('controle falhou');
    m.ultimaSonda = { ultimo, anos, conhecidas: conhecidas ? [...conhecidas] : null };
    const achadas = [];
    if (conhecidas) for (let n = Math.min(...conhecidas); n < ultimo; n++) if (!conhecidas.has(n) && m.existentes.has(n)) achadas.push(mpDe(n));
    for (let n = ultimo + 1, faltas = 0; faltas < 2; n++) { if (m.existentes.has(n)) { achadas.push(mpDe(n)); faltas = 0; } else faltas++; }
    return achadas;
  };
  m.rotina = criarRotinaMP({
    dir, api, adminId: ADMIN, grupoId, idsAutorizados: () => [ADMIN, ...m.autorizados],
    nomeDe: id => ({ [ANA]: 'Ana', [BETO]: 'Beto', [CARLA]: 'Carla' })[id] || '', perfilDe: id => perfis[id] || null,
    arquivo: (buf, nome) => ({ buf, nome }), agora: () => m.relogio, log: x => m.log.push(x),
    buscarMPnosAnos, sondarNovas, ultimaMPdaCamara: async () => { if (m.camara instanceof Error) throw m.camara; return m.camara; },
    gerarNota: async (mp, perfil, opts) => { m.notas.push({ mp: mp.numero, chave: perfil.apiKey }); if (opts.onFase) await opts.onFase('redacao'); return m.proxNota || { nota: { ementa: 'e', sintese: 's', secoes: [{ titulo: 'Seção', abertura: 'a' }] }, formato: 'estruturada', pesquisa: true, erros: [] }; },
    montarDocx: (mp, nota) => Buffer.from(`docx ${mp.numero} ${nota ? 'com nota' : 'sem nota'}`),
  });
  m.estado = () => JSON.parse(fs.readFileSync(path.join(dir, 'mp-estado.json'), 'utf8'));
  m.para = id => m.envios.filter(e => e.id === String(id));
  m.avanca = horas => { m.relogio = new Date(m.relogio.getTime() + horas * 3600000); };
  return m;
}

(async () => {
  console.log('== 1. /mpdestinos: quem recebe ==');
  let m = mundo();
  ok(m.rotina.destinatarios().join() === ADMIN, 'de início, só o administrador recebe');
  let p = m.rotina.painel();
  ok(p.botoes.map(l => l[0].texto).join('|') === '⬜ Ana|⬜ Beto|⬜ 👥 Grupo|Fechar' && p.botoes.map(l => l[0].dado).join() === `mpd:u:${ANA},mpd:u:${BETO},mpd:g,mpd:x` &&
     p.texto.includes('Marcados agora: 0') && !p.botoes.some(l => l[0].dado.includes(ADMIN)), 'painel: um botão por usuário autorizado e o grupo, todos desmarcados; o administrador não é opção (recebe sempre)');
  ok(m.rotina.alternar(ANA) === true && m.rotina.alternarGrupo() === true && m.rotina.destinatarios().join() === [ADMIN, ANA, GRUPO].join(), 'marcar Ana e o grupo: passam a receber');
  p = m.rotina.painel();
  ok(p.botoes[0][0].texto === '✅ Ana' && p.botoes[2][0].texto === '✅ 👥 Grupo' && p.texto.includes('Marcados agora: 2'), 'o painel mostra quem está marcado');
  ok(m.rotina.alternar(ANA) === false && m.rotina.destinatarios().join() === [ADMIN, GRUPO].join(), 'tocar de novo desmarca');
  m.rotina.alternar(BETO);
  m.autorizados = [ANA];                                            // Beto teve o acesso revogado
  ok(m.rotina.destinatarios().join() === [ADMIN, GRUPO].join() && !m.rotina.painel().botoes.some(l => /Beto/.test(l[0].texto)), 'usuário revogado sai da lista sozinho (e do painel)');
  ok(m.rotina.alternar(CARLA) === null && m.rotina.alternar(ADMIN) === null, 'não dá para marcar quem não é autorizado (nem o próprio administrador)');
  m.autorizados = [ANA, CARLA];
  ok(m.rotina.painel().botoes.some(l => l[0].texto === '⬜ Carla'), 'usuário novo entra desmarcado');
  const semGrupo = mundo({ grupoId: '' });
  semGrupo.rotina.alternarGrupo();
  ok(!semGrupo.rotina.painel().botoes.some(l => l[0].dado === 'mpd:g') && semGrupo.rotina.destinatarios().join() === ADMIN && semGrupo.rotina.painel().texto.includes('Não há grupo configurado'),
    'sem grupo configurado no bot: a opção não aparece');
  ok(mundo({ autorizados: ['300'] }).rotina.painel().botoes[0][0].texto === '⬜ ID 300', 'usuário sem nome registrado aparece pelo ID');

  console.log('\n== 2. primeira volta: ponto de partida, sem anunciar o que já existe ==');
  m = mundo();
  m.rotina.alternar(ANA);
  let r = await m.rotina.tick();
  ok(r.semeada === '1405' && r.novas.length === 0 && Object.keys(m.estado().conhecidas).join() === '1403,1404,1405', 'parte da última MP da Câmara (1.403) e registra o que já existe no Planalto (até a 1.405)');
  ok(m.envios.length === 1 && m.envios[0].id === ADMIN && /Monitor de Medidas Provisórias ligado/.test(m.envios[0].texto) && /nº 1\.405\/2026/.test(m.envios[0].texto) && m.para(ANA).length === 0,
    'nenhuma MP antiga é anunciada: só o administrador é informado de onde o monitor partiu');
  const fora = mundo({ camara: new Error('API fora') });
  r = await fora.rotina.tick();
  ok(r.inconclusiva && Object.keys(fora.estado().conhecidas).length === 0 && fora.envios.length === 0,
    'Câmara fora do ar na primeira volta: nada é registrado como conhecido; tenta de novo na próxima');

  console.log('\n== 3. MP nova: aviso ao administrador e aos marcados ==');
  m.envios.length = 0;
  r = await m.rotina.tick();
  ok(r.novas.length === 0 && m.envios.length === 0, 'sem MP nova: silêncio');
  m.existentes.add(1406);
  m.rotina.alternarGrupo();
  r = await m.rotina.tick();
  ok(r.novas.join() === '1406' && m.envios.map(e => e.id).join() === [ADMIN, ANA, GRUPO].join(), 'MP 1.406 publicada: aviso ao administrador, à Ana e ao grupo — o Beto, desmarcado, não recebe');
  const aAdmin = m.para(ADMIN)[0], aAna = m.para(ANA)[0];
  ok(/🆕/.test(aAdmin.texto) && /Medida Provisória nº 1\.406, de 2026/.test(aAdmin.texto) && /Emendas até <b>10\/12\/2026<\/b>/.test(aAdmin.texto) && aAdmin.extra.parse_mode === 'HTML', 'o aviso traz a MP, a ementa e os prazos');
  ok(aAdmin.extra.reply_markup.inline_keyboard[0][0].callback_data === 'mpn:1406:2026' && !aAna.extra.reply_markup && !m.para(GRUPO)[0].extra.reply_markup,
    'só o administrador recebe o botão "Gerar nota técnica"');
  ok(m.estado().conhecidas['1406'].avisados.join() === [ADMIN, ANA, GRUPO].join() && !m.estado().conhecidas['1406'].avisoPendente, 'a MP fica registrada como conhecida e avisada');
  m.envios.length = 0;
  await m.rotina.tick();
  ok(m.envios.length === 0, 'na volta seguinte a mesma MP não é anunciada de novo');
  m.existentes.add(1407); m.existentes.add(1408);
  r = await m.rotina.tick();
  ok(r.novas.join() === '1407,1408' && m.para(ADMIN).map(e => /1\.40(\d)/.exec(e.texto)[1]).join() === '7,8', 'duas MPs no mesmo dia: dois avisos, em ordem');

  console.log('\n== 4. falhas não ficam em silêncio ==');
  m.envios.length = 0;
  m.bloqueados.add(ANA);
  m.existentes.add(1409);
  await m.rotina.tick();
  const relato = m.para(ADMIN).find(e => /Não consegui entregar/.test(e.texto));
  ok(relato && /o aviso da MP nº 1\.409\/2026/.test(relato.texto) && /• Ana: Forbidden/.test(relato.texto), 'aviso que não chegou a alguém da lista: o administrador é informado, com o nome e o motivo');
  m.bloqueados.clear(); m.bloqueados.add(ADMIN);
  m.envios.length = 0;
  m.existentes.add(1410);
  await m.rotina.tick();
  ok(m.estado().conhecidas['1410'].avisoPendente === true && m.para(ANA).length === 1, 'aviso que não chegou ao ADMINISTRADOR: fica pendente (os demais receberam)');
  m.bloqueados.clear();
  m.envios.length = 0;
  await m.rotina.tick();
  ok(m.para(ADMIN).length === 1 && /1\.410/.test(m.para(ADMIN)[0].texto) && m.para(ANA).length === 0 && !m.estado().conhecidas['1410'].avisoPendente,
    'na volta seguinte o aviso pendente é refeito SÓ para o administrador (sem repetir aos demais)');

  console.log('\n== 5. Planalto fora do ar: "não sei" não vira "não há MP" ==');
  m.envios.length = 0;
  m.planalto = 'o Planalto não respondeu em 15s';
  r = await m.rotina.tick();
  ok(r.inconclusiva && m.envios.length === 0 && m.estado().sonda.falhaDesde && Object.keys(m.estado().conhecidas).length === 8, 'sonda inconclusiva: nada muda no que é conhecido; a falha é registrada');
  m.avanca(5); await m.rotina.tick();
  ok(m.envios.length === 0, 'com 5 horas de falha, ainda sem alarme');
  m.avanca(2); await m.rotina.tick();
  ok(m.envios.length === 1 && m.envios[0].id === ADMIN && /Não consigo checar se saiu MP nova/.test(m.envios[0].texto) && /não respondeu em 15s/.test(m.envios[0].texto), 'passadas 6 horas: o administrador é avisado, com o motivo');
  m.avanca(1); await m.rotina.tick();
  ok(m.envios.length === 1, 'o alarme não se repete a cada volta');
  m.planalto = 'ok'; m.existentes.add(1411);
  await m.rotina.tick();
  ok(m.envios.some(e => /voltou a responder/.test(e.texto)) && m.envios.some(e => /1\.411/.test(e.texto)) && !m.estado().sonda.falhaDesde, 'quando o Planalto volta: o administrador é avisado e a MP publicada no intervalo é anunciada');

  console.log('\n== 6. buracos e virada de ano ==');
  ok(m.ultimaSonda.conhecidas && m.ultimaSonda.conhecidas.length === 8, 'passadas 6 horas da última conferência, a sonda re-confere os números abaixo da régua');
  await m.rotina.tick();
  ok(m.ultimaSonda.conhecidas === null && m.ultimaSonda.ultimo === 1411, 'nas voltas seguintes, só os números acima da régua');
  m.relogio = new Date('2027-01-05T15:00:00Z');
  await m.rotina.tick();
  ok(m.ultimaSonda.anos.join() === '2027,2026', 'em janeiro: procura na pasta do ano novo e na do ano da última MP');

  console.log('\n== 7. nota da MP detectada (botão do administrador) ==');
  m = mundo();
  m.rotina.alternar(ANA); m.rotina.alternarGrupo();
  await m.rotina.tick();
  m.envios.length = 0;
  const fases = [];
  r = await m.rotina.notaParaLista('1405', 2026, { onFase: f => fases.push(f) });
  ok(r.ok && r.entregues === 3 && r.formato === 'estruturada' && m.notas.length === 1 && m.notas[0].chave === 'k-admin' && fases.join() === 'redacao', 'a nota sai na chave do ADMINISTRADOR, com o andamento informado');
  const docs = m.envios.filter(e => e.tipo === 'doc');
  ok(docs.map(e => e.id).join() === [ADMIN, ANA, GRUPO].join() && docs[0].arq.nome === 'NOTA_TÉCNICA_-_MPV_nº_1405_de_2026.docx' && docs[0].arq.buf.toString() === 'docx 1405 com nota' &&
     docs[0].extra.caption === '📎 Nota técnica — MP nº 1.405/2026', 'o Word vai para o administrador e para a lista do /mpdestinos');
  const grupos = m.envios.filter(e => e.tipo === 'msg' && /Senhoras Deputadas e Senhores Deputados/.test(e.texto));
  ok(grupos.length === 3 && /\*Medida Provisória nº 1\.405\/2026 \(Ementa da MP 1405\)\.\*/.test(grupos[0].texto), 'junto vai a mensagem pronta para o grupo dos deputados');
  ok(m.estado().conhecidas['1405'].notaEm, 'a MP fica marcada com a data da nota');
  m.proxNota = { nota: { ementa: 'e', p1_contexto: 'c', p2_dispositivos: 'd' }, formato: 'classica', pesquisa: false, erros: [] };
  m.envios.length = 0;
  await m.rotina.notaParaLista('1405', 2026);
  ok(/A nota estruturada \(com os quadros\) não saiu; segue em texto corrido/.test(m.envios[0].extra.caption) && /Sem pesquisa de contexto na internet/.test(m.envios[0].extra.caption),
    'nota que saiu em texto corrido, ou sem pesquisa: a legenda do arquivo AVISA');
  m.proxNota = { nota: null, formato: null, pesquisa: false, erros: ['estruturada: HTTP 500', 'clássica: quota exceeded'] };
  m.envios.length = 0;
  r = await m.rotina.notaParaLista('1405', 2026);
  ok(r.ok && m.envios[0].arq.buf.toString() === 'docx 1405 sem nota' && /SEM análise da IA/.test(m.envios[0].extra.caption) && /quota exceeded/.test(m.envios[0].extra.caption),
    'IA falhou nas duas redações: o Word sai com prazos e ementa, e a legenda diz que está SEM análise e por quê');
  m.proxNota = null;
  ok((await m.rotina.notaParaLista('1499', 2026)).motivo.includes('não está no Planalto'), 'MP inexistente: motivo claro, nada é enviado');
  const semChave = mundo({ perfis: {} });
  r = await semChave.rotina.notaParaLista('1405', 2026);
  ok(!r.ok && /chave de IA/.test(r.motivo) && semChave.notas.length === 0, 'administrador sem chave de IA: orienta a configurar');
  // duas vezes o botão: a segunda não dispara outra redação
  let soltar;
  const lento = mundo();
  await lento.rotina.tick();
  const trava = new Promise(res => { soltar = res; });
  const lentoRotina = criarRotinaMP({ dir: lento.dir, api: { sendMessage: async () => ({}), sendDocument: async () => ({}) }, adminId: ADMIN, idsAutorizados: () => [ADMIN],
    perfilDe: () => ({ provedor: 'gemini', apiKey: 'k' }), arquivo: b => b, buscarMPnosAnos: async n => mpDe(n), sondarNovas: async () => [],
    gerarNota: async () => { await trava; return { nota: null, formato: null, pesquisa: false, erros: [] }; }, montarDocx: () => Buffer.from('x'), log: () => {} });
  const primeira = lentoRotina.notaParaLista('1405', 2026);
  const segunda = await lentoRotina.notaParaLista('1405', 2026);
  soltar();
  ok(!segunda.ok && /já está sendo gerada/.test(segunda.motivo) && (await primeira).ok, 'botão tocado duas vezes: a segunda avisa que a nota já está sendo gerada');
  m.bloqueados.add(ANA);
  m.envios.length = 0;
  r = await m.rotina.notaParaLista('1405', 2026);
  ok(r.ok && r.entregues === 2 && m.envios.some(e => e.id === ADMIN && /Não consegui entregar a nota da MP nº 1\.405\/2026/.test(e.texto) && /Ana/.test(e.texto)),
    'nota que não chegou a alguém da lista: o administrador é informado');

  console.log('\n== 8. ressalvas e ponto de partida na Câmara ==');
  const res = m.rotina.ressalvas(mpDe(1405, '2026-12-03', { dataPublicacaoConfirmada: false, textoCortado: true }), { formato: 'estruturada', pesquisa: true, erros: [] });
  ok(res.length === 2 && /ainda não informou a data do Diário Oficial/.test(res[0]) && /03\/12\/2026 \(assinatura\)/.test(res[0]) && /muito longo/.test(res[1]),
    'data do DOU não confirmada e texto cortado: avisados na legenda');
  ok(m.rotina.ressalvas(mpDe(1405), { formato: 'estruturada', pesquisa: true, erros: [] }).length === 0, 'nota completa: legenda sem ressalva');
  const urls = [];
  const cam = corpo => async u => { urls.push(u); return { ok: true, status: 200, json: async () => corpo(u) }; };
  ok(JSON.stringify(await ultimaMPnaCamara(2026, cam(() => ({ dados: [{ numero: 1403, ano: 2026 }] })))) === '{"numero":"1403","ano":2026}' && /siglaTipo=MPV&ano=2026&ordem=DESC&ordenarPor=numero/.test(urls[0]),
    'última MP na Câmara: a de maior número do ano');
  ok(JSON.stringify(await ultimaMPnaCamara(2027, cam(u => ({ dados: /ano=2027/.test(u) ? [] : [{ numero: 1411, ano: 2026 }] })))) === '{"numero":"1411","ano":2026}', 'início de ano sem MP: vale a última do ano anterior');
  let erro = null;
  try { await ultimaMPnaCamara(2026, async () => ({ ok: false, status: 503 })); } catch (e) { erro = e; }
  ok(erro instanceof MPInconclusiva, 'API da Câmara fora: inconclusivo (não inventa ponto de partida)');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
