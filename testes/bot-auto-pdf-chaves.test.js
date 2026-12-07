// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot · MODO AUTOMÁTICO — PDF de pauta mandado no grupo e revezamento de chaves (pedidos de 07/12/2026).
//
// O que este teste trava (sem rede: painel, Firebase e Telegram são de mentira):
//   1. PDF no grupo: a rotina recebe o PDF (não a sessão), diz no grupo de que pauta se trata, registra as
//      matérias preparadas; o mesmo PDF não roda duas vezes, mas o que falhou pode ser mandado de novo;
//   2. convocação depois do PDF: mesmas matérias → não repete (uma linha no grupo); matéria nova → roda e diz qual;
//   3. /chavesauto: quem pode entrar, marcar/desmarcar, a chave do admin sempre primeiro, e o MODELO do admin
//      nas chaves do mesmo provedor; a rotina só recebe a lista quando há mais de uma chave;
//   4. a troca dentro do painel: cada nota numa chave, em rodízio, com a contagem por chave;
//   5. a ligação no bot: comando antes do tratador de texto, PDF no grupo só de autorizado e com o modo ligado.
// Uso: node testes/bot-auto-pdf-chaves.test.js
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
const A = require(path.join(RAIZ, 'bot', 'src', 'auto.js'));
const { criarRevezamento } = require(path.join(RAIZ, 'bot', 'src', 'auto-chaves.js'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const RESULTADO = {
  pautaId: 'semana-08-12', titulo: 'Pauta da Semana — 8 a 10/12', numItens: 3, existente: false, semChave: false, comNota: 3,
  responsaveis: [{ item: 'PL 10/2025', analista: 'Pedro' }, { item: 'PLP 20/2025', analista: 'Suellen' }, { item: 'PEC 3/2026', analista: 'Pedro' }],
  notas: { total: 3, ok: 3, erro: 0, gerando: 0, rodando: false }, apelidos: 'apelidos', podemos: { texto: '', total: 0 }, incertos: [], pdf: Buffer.from('%PDF'),
};
function ambiente({ respostas = [RESULTADO], fb0 = {}, itensSessao = null, chaves = null } = {}) {
  const fb = { '/bot/auto': { ligado: true }, ...fb0 }, env = [], edicoes = [], execs = [];
  let trava = false, n = 0;
  const filhos = raiz => Object.fromEntries(Object.entries(fb).filter(([k]) => k.startsWith(raiz + '/')).map(([k, v]) => [k.slice(raiz.length + 1), v]));
  const cfg = {
    api: { sendMessage: async (chat, texto) => { env.push({ tipo: 'msg', chat, texto }); return { message_id: env.length }; },
      editMessageText: async (chat, id, texto) => { edicoes.push(texto); },
      sendDocument: async (chat, doc, extra) => { env.push({ tipo: 'doc', legenda: extra && extra.caption }); return { message_id: env.length }; } },
    destino: () => 'GRUPO', perfil: () => ({ apiKey: 'k-admin', provedor: 'gemini', modelo: 'gemini-pro', nome: 'Admin' }),
    ...(chaves ? { chaves: () => chaves } : {}),
    ...(itensSessao ? { itensDaSessao: async () => { if (itensSessao instanceof Error) throw itensSessao; return itensSessao; } } : {}),
    executar: async a => { execs.push(a); const r = respostas[Math.min(n++, respostas.length - 1)]; if (r instanceof Error) throw r; return r; },
    arquivo: (buf, nome) => ({ buf, nome }), travar: () => { if (trava) return false; trava = true; return true; }, destravar: () => { trava = false; },
    fbGet: async p => (p === '/bot/auto_rotinas' || p === '/bot/auto_pdfs' ? filhos(p) : fb[p] === undefined ? null : fb[p]),
    fbPatch: async (p, v) => { fb[p] = { ...(fb[p] || {}), ...v }; return v; }, esperar: async () => {},
  };
  return { cfg, fb, env, edicoes, execs };
}
const EV_PDF = () => ({ id: 'pdf-semana-08-12', data: '', hora: '', titulo: 'Pauta da Semana — 8 a 10/12', por: 'Vinicius', pdf: { base64: 'JVBERg==', nome: 'pauta.pdf' } });
const EV = { id: 85700, data: '2026-12-09', hora: '13:55' };

(async () => {
  console.log('== 1. PDF de pauta mandado no grupo ==');
  {
    const a = ambiente();
    const r = await A.rotinaAuto(EV_PDF(), a.cfg);
    ok(r.ok && a.execs.length === 1 && a.execs[0].pdf && a.execs[0].pdf.nome === 'pauta.pdf' && !a.execs[0].sessao, 'a rotina roda com o PDF enviado (não com a sessão da Câmara)');
    ok(/preparando a pauta enviada em PDF por Vinicius \(Pauta da Semana — 8 a 10\/12\)/.test(a.env[0].texto), `o grupo fica sabendo de que pauta se trata (${a.env[0].texto.slice(0, 90)}…)`);
    const fim = a.edicoes[a.edicoes.length - 1];
    ok(/PDF enviado por Vinicius no grupo/.test(fim) && /importada do PDF enviado no grupo/.test(fim) && !/site da Câmara/.test(fim), 'o resumo diz que a pauta veio do PDF do grupo');
    ok(a.env.some(e => e.tipo === 'doc'), 'e o material vai ao grupo como na convocação');
    const reg = a.fb['/bot/auto_pdfs/semana-08-12'];
    ok(reg && reg.pautaId === 'semana-08-12' && reg.itens.join() === 'PL 10/2025,PLP 20/2025,PEC 3/2026' && !!reg.em, 'as matérias preparadas ficam registradas');
    const r2 = await A.rotinaAuto(EV_PDF(), a.cfg);
    ok(r2.pulou === 'já feita' && a.execs.length === 1, 'o mesmo PDF mandado de novo não roda outra vez');
  }
  {
    const a = ambiente({ respostas: [new Error('painel caiu'), RESULTADO] });
    const r1 = await A.rotinaAuto(EV_PDF(), a.cfg);
    ok(r1.erro && /mande o PDF de novo/.test(a.edicoes[a.edicoes.length - 1]), 'falha: avisa e manda reenviar o PDF');
    const r2 = await A.rotinaAuto(EV_PDF(), a.cfg);
    ok(r2.ok && a.execs.length === 2, 'e o reenvio roda (o que falhou não fica travado)');
  }
  {
    const a = ambiente({ fb0: { '/bot/auto_rotinas/pdf-semana-08-12': { pdf: true, iniciadaEm: new Date().toISOString() } } });
    ok((await A.rotinaAuto(EV_PDF(), a.cfg)).pulou === 'em andamento' && !a.execs.length, 'PDF repetido enquanto a rotina dele roda: não começa outra');
    const feitas = await A.retomarRotinasInterrompidas({ ...a.cfg, agora: () => '2026-12-08T10:00' });
    ok(feitas.length === 1 && feitas[0].erro && a.fb['/bot/auto_rotinas/pdf-semana-08-12'].terminadaEm && !a.execs.length, 'bot reiniciou no meio: a rotina do PDF é fechada (o arquivo não fica guardado), sem retomar sozinha');
  }

  console.log('\n== 2. convocação depois do PDF ==');
  const PDFREG = { '/bot/auto_pdfs/semana-08-12': { pautaId: 'semana-08-12', titulo: 'Pauta da Semana — 8 a 10/12', itens: ['PL 10/2025', 'PLP 20/2025', 'PEC 3/2026'], em: new Date().toISOString() } };
  {
    const a = ambiente({ fb0: PDFREG, itensSessao: ['PL 10/2025', 'pec 3/2026'] });
    const r = await A.rotinaAuto(EV, a.cfg);
    ok(r.pulou === 'coberta pelo PDF' && !a.execs.length, 'pauta da sessão com as mesmas matérias do PDF: não repete (não gasta chave)');
    ok(a.env.length === 1 && /já foi preparada a partir do PDF enviado em \d\d\/\d\d/.test(a.env[0].texto), 'o grupo recebe uma linha dizendo por quê');
    ok((await A.rotinaAuto(EV, a.cfg)).pulou === 'já feita' && a.env.length === 1, 'e a sessão fica marcada (não avisa de novo)');
  }
  {
    const a = ambiente({ fb0: PDFREG, itensSessao: ['PL 10/2025', 'PL 999/2026'] });
    const r = await A.rotinaAuto(EV, a.cfg);
    ok(r.ok && a.execs.length === 1 && a.execs[0].sessao && a.execs[0].sessao.id === 85700, 'matéria que não estava no PDF: a rotina da sessão roda');
    ok(a.env.some(e => e.tipo === 'msg' && /matéria que não estava na pauta enviada em PDF: PL 999\/2026/.test(e.texto)), 'e o grupo fica sabendo qual é a matéria nova');
  }
  {
    const velho = { '/bot/auto_pdfs/x': { ...PDFREG['/bot/auto_pdfs/semana-08-12'], em: new Date(Date.now() - 20 * 86400e3).toISOString() } };
    const a = ambiente({ fb0: velho, itensSessao: ['PL 10/2025'] });
    ok((await A.rotinaAuto(EV, a.cfg)).ok && a.execs.length === 1, 'PDF de mais de 14 dias atrás não cobre a convocação');
    const b = ambiente({ fb0: PDFREG, itensSessao: new Error('API 504') });
    ok((await A.rotinaAuto(EV, b.cfg)).ok && b.execs.length === 1, 'sem conseguir ler a pauta da sessão para comparar: segue a rotina normal');
    const c = ambiente({ itensSessao: ['PL 10/2025'] });
    ok((await A.rotinaAuto(EV, c.cfg)).ok && c.env.filter(e => e.tipo === 'msg' && /enviada em PDF/.test(e.texto)).length === 0, 'sem PDF anterior: convocação como sempre');
  }

  console.log('\n== 3. /chavesauto: quem entra no revezamento ==');
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cha-'));
    const perfis = { 1: { nome: 'Admin', provedor: 'gemini', modelo: 'gemini-pro', apiKey: 'k1' }, 2: { nome: 'Pedro', provedor: 'gemini', modelo: 'gemini-flash', apiKey: 'k2' },
      3: { nome: 'Suellen', provedor: 'anthropic', modelo: 'claude-x', apiKey: 'k3' }, 4: { nome: 'Sem Chave' } };
    let autorizados = ['1', '2', '3', '4'];
    const R = criarRevezamento({ dadosDir: dir, admin: '1', getPerfil: id => perfis[id], idsAutorizados: () => autorizados });
    ok(R.candidatos().map(c => c.nome).join() === 'Pedro,Suellen', 'candidatos: autorizados com chave, fora o admin');
    ok(R.chaves().length === 1 && R.chaves()[0].apiKey === 'k1', 'ninguém marcado: só a chave do admin');
    ok(R.alternar('3') === true && R.alternar('2') === true && R.alternar('4') === null, 'marca quem tem chave; quem não tem não entra');
    const cs = R.chaves();
    ok(cs.map(c => c.apiKey).join() === 'k1,k3,k2', 'a roda: admin primeiro, depois os marcados');
    ok(cs[2].modelo === 'gemini-pro' && cs[1].modelo === 'claude-x', 'chave do mesmo provedor usa o MODELO do admin; a de outro provedor, o do dono');
    ok(JSON.parse(fs.readFileSync(path.join(dir, 'auto-chaves.json'), 'utf8')).ids.join() === '3,2' && !/k[123]/.test(fs.readFileSync(path.join(dir, 'auto-chaves.json'), 'utf8')), 'o arquivo guarda só os IDs — nenhuma chave');
    const p = R.painel();
    ok(p.botoes.length === 3 && /✅ Pedro/.test(p.botoes[0].texto) && p.botoes[0].dado === 'cha:u:2' && p.botoes[2].dado === 'cha:x' && /só para o modo automático/.test(p.texto), 'o painel lista os candidatos com a marca e o Concluir');
    autorizados = ['1', '3'];
    ok(R.chaves().map(c => c.apiKey).join() === 'k1,k3', 'quem perde a autorização sai da roda sozinho');
    ok(R.alternar('3') === false && R.chaves().length === 1, 'desmarcar tira a chave');
    delete perfis[1].apiKey;
    ok(R.chaves().length === 0 && /sem chave de IA/.test(R.painel().texto), 'admin sem chave: sem roda, e o painel avisa');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  {
    const duas = [{ dono: 'Admin', provedor: 'gemini', apiKey: 'k1', modelo: 'm' }, { dono: 'Pedro', provedor: 'gemini', apiKey: 'k2', modelo: 'm' }];
    const a = ambiente({ chaves: duas, respostas: [{ ...RESULTADO, revezamento: [{ dono: 'Admin', notas: 2 }, { dono: 'Pedro', notas: 1 }] }] });
    await A.rotinaAuto(EV, a.cfg);
    ok(a.execs[0].chaves && a.execs[0].chaves.length === 2, 'com mais de uma chave, a rotina entrega a roda ao painel');
    ok(/Chaves \(revezamento\): Admin 2 · Pedro 1/.test(a.edicoes[a.edicoes.length - 1]), 'e o resumo diz quantas notas saíram em cada chave');
    const c = ambiente({ respostas: [{ ...RESULTADO, comNota: 2, notas: { total: 3, ok: 2, erro: 1, segundaRodada: { tentadas: 2, recuperadas: 1 } }, revezamento: Object.assign([{ dono: 'Admin', notas: 3 }, { dono: 'Pedro', notas: 2 }], { socorros: 1 }) }] });
    await A.rotinaAuto(EV, c.cfg);
    const fimC = c.edicoes[c.edicoes.length - 1];
    ok(/Segunda tentativa: 1 de 2 nota\(s\) que tinham falhado saíram na nova rodada/.test(fimC) && /1 nota\(s\) falharam numa chave e foram tentadas em outra/.test(fimC) && /1 sem nota \(1 falha\(s\) na geração\)/.test(fimC),
       'o resumo conta a segunda tentativa, o socorro entre chaves e o que continuou sem nota');
    ok(/2 nota\(s\) falharam \(provedor de IA instável\) — tento de novo em 3 min/.test(A.textoProgresso(EV, { fase: 'notas', erro: 2, ok: 4, total: 6, aguardando2a: 3 })) &&
       /segunda tentativa das notas que falharam/.test(A.textoProgresso(EV, { fase: 'notas', segundaRodada: true, ok: 4, total: 6 })), 'e o grupo vê a espera e a segunda tentativa no aviso de progresso');
    const b = ambiente({ chaves: [duas[0]] });
    await A.rotinaAuto(EV, b.cfg);
    ok(!('chaves' in b.execs[0]) && !/revezamento/.test(b.edicoes[b.edicoes.length - 1]), 'só a chave do admin: nada muda');
  }

  console.log('\n== 4. a troca de chave dentro do painel ==');
  {
    const W = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
    const fonte = W.slice(W.indexOf('function instalarRevezamentoNaPagina'), W.indexOf('/* eslint-enable no-undef */', W.indexOf('function instalarRevezamentoNaPagina')));
    const usadas = [];
    const ctx = { config: { nomeUsuario: 'Admin (via bot)', provedor: 'gemini', apiKey: 'k1', modelo: 'm1' } };
    ctx.chrome = { storage: { local: { get: (k, cb) => cb({ config: ctx.config }), set: (o, cb) => { ctx.config = o.config; cb(); } } } };
    ctx.gerarAnaliseItem = async (it, forcar) => { usadas.push(`${it}:${ctx.config.apiKey}:${ctx.config.modelo}:${forcar ? 'f' : ''}`); return 'feito'; };
    ctx.globalThis = ctx; vm.createContext(ctx);
    vm.runInContext(fonte + '\ninstalarRevezamentoNaPagina([{ provedor: "gemini", apiKey: "k1", modelo: "m1" }, { provedor: "anthropic", apiKey: "k2", modelo: "m2" }]);', ctx);
    const r = await ctx.gerarAnaliseItem('a'); await ctx.gerarAnaliseItem('b', true); await ctx.gerarAnaliseItem('c');
    ok(usadas.join() === 'a:k1:m1:,b:k2:m2:f,c:k1:m1:' && r === 'feito', `cada nota numa chave, em rodízio, com os argumentos preservados (${usadas.join()})`);
    ok(ctx.__revezamento.usos.join() === '2,1' && ctx.config.nomeUsuario === 'Admin (via bot)', 'conta as notas por chave e mantém o resto da configuração');
    // nota que falha numa chave: uma tentativa em outra, de preferência de outro provedor
    const u2 = []; let falhar = new Set(['g1']);
    const c2 = { config: {} };
    c2.chrome = { storage: { local: { get: (k, cb) => cb({ config: c2.config }), set: (o, cb) => { c2.config = o.config; cb(); } } } };
    c2.gerarAnaliseItem = async it => { u2.push(`${it.n}:${c2.config.apiKey}`); it.analiseStatus = falhar.has(c2.config.apiKey) ? 'erro' : 'ok'; };
    c2.globalThis = c2; vm.createContext(c2);
    vm.runInContext(fonte + '\ninstalarRevezamentoNaPagina([{ provedor: "gemini", apiKey: "g1", modelo: "m" }, { provedor: "gemini", apiKey: "g2", modelo: "m" }, { provedor: "anthropic", apiKey: "a1", modelo: "c" }]);', c2);
    const i1 = { n: 1 }, i2 = { n: 2 };
    await c2.gerarAnaliseItem(i1); await c2.gerarAnaliseItem(i2);
    ok(u2.join() === '1:g1,1:a1,2:g2' && i1.analiseStatus === 'ok', `falhou no Gemini: tenta na chave de OUTRO provedor (${u2.join()})`);
    ok(c2.__revezamento.socorros === 1 && c2.__revezamento.usos.join() === '1,1,1', 'conta o socorro e o uso das duas chaves');
    falhar = new Set(['a1', 'g1', 'g2']); const i3 = { n: 3 }; u2.length = 0;
    await c2.gerarAnaliseItem(i3);
    ok(u2.length === 2 && i3.analiseStatus === 'erro', 'falhou também na outra: para em duas tentativas (não fica rodando a roda)');
    ok(/if \(notas\.erro > 0\) \{[\s\S]*?setTimeout\(r, ESPERA_2A_RODADA_MS\)[\s\S]*?notas = await gerarEAguardar\(/.test(W) && require(path.join(RAIZ, 'bot', 'src', 'worker.js'))._teste.ESPERA_2A_RODADA_MS === 180000,
       'segunda rodada: com nota falhada, espera 3 min e roda o "Gerar todas" de novo (só as sem nota)');
    ok(/page\.evaluate\(instalarRevezamentoNaPagina/.test(W) && /emRodizio = Array\.isArray\(chaves\) && chaves\.length > 1/.test(W), 'o painel só entra em rodízio com mais de uma chave');
    ok(/if \(pdfEnviado\) \{[\s\S]*?importarPautaPdf\(bytes\.buffer, [^)]*null, \{ automatico: true \}\)/.test(W), 'o PDF do grupo entra pela importação automática (que nunca sobrescreve)');
  }

  console.log('\n== 5. a ligação no bot ==');
  {
    const I = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
    ok(I.indexOf("bot.command('chavesauto'") > 0 && I.indexOf("bot.command('chavesauto'") < I.indexOf("bot.on('message:text'"), '/chavesauto registrado antes do tratador de texto (senão cai na IA)');
    ok(/bot\.command\('chavesauto', async ctx => \{\s*if \(String\(ctx\.from\.id\) !== ADMIN_USER_ID\) return;/.test(I) && /\^cha:\(u\|x\)/.test(I), 'só o admin abre o painel e mexe nos botões');
    const g = I.slice(I.indexOf('async function pautaPdfNoGrupo'), I.indexOf("bot.on('message:document'"));
    ok(/String\(ctx\.chat\.id\) !== String\(GRUPO_CHAT_ID\) \|\| !isAutorizado\(ctx\.from\?\.id\)/.test(g), 'PDF no grupo: só no grupo do Plenário e só de admin ou autorizado');
    ok(g.indexOf('await autoLigado()') > 0 && g.indexOf('await autoLigado()') < g.indexOf('ctx.getFile()'), 'com o modo desligado nem baixa o arquivo');
    ok(/if \(!ehPautaReconhecida\(parsed\)\) return;/.test(g) && !/Não identifiquei/.test(g), 'PDF que não é pauta: calado');
    ok(/if \(await pautaJaExiste\(docFb\.id\)\) \{\s*return ctx\.reply\(`📋 Essa pauta já está no SisPode/.test(g) && g.indexOf('pautaJaExiste') < g.indexOf('rotinaAuto('), 'pauta que já existe: só avisa, sem rodar a rotina');
    ok(/chaves: \(\) => revezamento\.chaves\(\)/.test(I) && /itensDaSessao: async id =>/.test(I) && /if \(!ehPrivado\(ctx\)\) return pautaPdfNoGrupo\(ctx\);/.test(I), 'a rotina recebe a roda de chaves e a pauta da sessão; documento no grupo vai para o tratador novo');
    ok(/\/chavesauto — \(admin\)/.test(I) && /command: 'chavesauto'/.test(I), 'o /chavesauto está na ajuda e no menu do admin');
  }

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
