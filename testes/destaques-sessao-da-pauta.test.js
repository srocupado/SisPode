// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Pauta do Plenário → sessão no módulo de Destaques (pedido de 03/12/2026).
//
// Pauta gravada no Plenário (pela extensão ou pelo bot, que usa o mesmo código) já nasce como sessão em
// /sessoes, sem ninguém precisar abrir o módulo de Destaques e importar a pauta à mão.
//
// O que este teste trava (sem rede: o Firebase é de mentira, em memória):
//   1. pauta nova cria UMA sessão, com id fixo, título, data da sessão e as proposições no formato do módulo;
//   2. pauta que muda: só os itens novos são acrescentados; nada é removido nem regravado (destaques ficam);
//   3. pauta de outro dia é outra sessão; nota avulsa e nota individual não criam sessão;
//   4. autosave não reconsulta o banco quando os itens não mudaram; falha do Firebase não derruba a gravação
//      da pauta; o módulo de Destaques abre a sessão que existe em vez de duplicar.
// Uso: node testes/destaques-sessao-da-pauta.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8');
const trecho = re => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0]; };
const fn = nome => trecho(new RegExp(`(?:async )?function ${nome}\\([\\s\\S]*?\\n}`));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

/** Firebase de mentira: guarda por caminho, responde a GET (inclusive ?shallow=true) e PUT. */
function banco({ falha = false } = {}) {
  const dados = {}, chamadas = [];
  const pega = cam => cam.split('/').filter(Boolean).reduce((o, k) => (o == null ? o : o[k]), dados);
  const poe = (cam, v) => { const ks = cam.split('/').filter(Boolean); let o = dados; for (const k of ks.slice(0, -1)) o = (o[k] = o[k] ?? {}); o[ks.at(-1)] = v; };
  const fetch = async (url, init = {}) => {
    const u = new URL(url), cam = decodeURIComponent(u.pathname).replace(/\.json$/, '');
    chamadas.push(`${init.method || 'GET'} ${cam}${u.search}`);
    if (falha) return { ok: false, status: 503, json: async () => null };
    if ((init.method || 'GET') === 'PUT') { poe(cam, JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({}) }; }
    const v = pega(cam);
    return { ok: true, status: 200, json: async () => (v === undefined ? null : u.searchParams.get('shallow') ? Object.fromEntries(Object.keys(v).map(k => [k, true])) : JSON.parse(JSON.stringify(v))) };
  };
  return { dados, chamadas, fetch };
}
const montar = fetch => new Function('fetch', 'FIREBASE_URL', `
  ${trecho(/const _destaquesSinc = [^\n]+/)}
  ${fn('tituloSessaoDestaques')}
  ${fn('destaquesPropsDaPauta')}
  ${fn('sincronizarSessaoDestaques')}
  return { sincronizarSessaoDestaques, destaquesPropsDaPauta };`)(fetch, 'https://fb');
const item = (sigla, numero, ano, extra = {}) => ({ ordem: 1, tipoCategoria: 'projeto', sigla, numero: String(numero), ano: String(ano), ementa: `Ementa do ${sigla} ${numero}`, chave: `${sigla}-${numero}-${ano}`, ...extra });
const pauta = (itens, extra = {}) => ({ id: '03-12-2026', nome: 'Pauta de 03/12/2026', periodo: '03/12/2026', sessaoOficial: { eventoId: '83400', data: '2026-12-03' }, itens, ...extra });

(async () => {
  console.log('== 1. pauta nova cria a sessão ==');
  {
    const B = banco(), S = montar(B.fetch);
    const r = await S.sincronizarSessaoDestaques(pauta([item('PL', 4675, 2025), item('REQ', 4599, 2026, { tipoCategoria: 'requerimento', projetoUrgenciado: { sigla: 'PL', numero: '4309', ano: '2021' } }), { sigla: '', numero: null, ano: null, ementa: 'comunicação' }]));
    const s = B.dados.sessoes && B.dados.sessoes['pauta-03-12-2026'];
    ok(r && r.criada === true && r.itens === 2 && s && Object.keys(B.dados.sessoes).length === 1, 'a pauta gravada cria uma sessão em /sessoes, com id fixo ("pauta-" + id da pauta)');
    ok(s.id === 'pauta-03-12-2026' && s.pautaId === '03-12-2026' && s.titulo === 'Sessão — Pauta de 03/12/2026' && s.data === '2026-12-03T12:00:00.000Z', 'título pelo nome da pauta e data do dia da sessão (é por ela que o bot acha a sessão na hora do destaque)');
    const p = s.proposicoes[0];
    ok(s.proposicoes.length === 2 && p.sigla === 'PL' && p.numero === 4675 && p.ano === 2025 && p.chave === 'PL-4675-2025' && p.ementaPauta === 'Ementa do PL 4675' && Array.isArray(p.destaques) && p.idCamara === null,
      'as proposições vão no formato do módulo (o mesmo de "importar pauta do Plenário"); item sem número fica de fora');
    ok(s.proposicoes[1].projetoUrgenciado.numero === '4309', 'o requerimento de urgência leva o projeto que ele urgencia');
    const semData = banco(), S2 = montar(semData.fetch);
    await S2.sincronizarSessaoDestaques({ id: '01-a-05-12-2026', periodo: '01 a 05/12/2026', itens: [item('PL', 1, 2026)] });
    const sd = semData.dados.sessoes['pauta-01-a-05-12-2026'];
    ok(sd.titulo === 'Sessão — 01 a 05/12/2026' && /^\d{4}-\d{2}-\d{2}T/.test(sd.data), 'pauta sem data de sessão: título pelo período e data de hoje');
    // duas pautas no mesmo dia (17/12/2026): o título da pauta distingue as sessões; criadaEm desempata a ordem
    const dois = banco(), S3 = montar(dois.fetch);
    await S3.sincronizarSessaoDestaques({ id: '17-12-2026-2a-sessao', periodo: '17/12/2026', titulo: 'Pauta — 17/12/2026 · 2ª sessão deliberativa (extraordinária)', sessaoOficial: { data: '2026-12-17' }, itens: [item('PL', 1, 2026)] });
    const s2 = dois.dados.sessoes['pauta-17-12-2026-2a-sessao'];
    ok(s2.titulo === 'Sessão — 17/12/2026 · 2ª sessão deliberativa (extraordinária)' && /^\d{4}-\d{2}-\d{2}T/.test(s2.criadaEm), `2ª sessão do dia com título próprio e data de criação (${s2.titulo})`);
  }

  console.log('\n== 2. pauta que muda: só acrescenta ==');
  {
    const B = banco(), S = montar(B.fetch);
    await S.sincronizarSessaoDestaques(pauta([item('PL', 1, 2026), item('PL', 2, 2026)]));
    // a equipe trabalhou na sessão: lançou destaque e a sincronização do módulo preencheu a proposição
    const sess = B.dados.sessoes['pauta-03-12-2026'];
    sess.titulo = 'Sessão renomeada pela equipe';
    sess.proposicoes[0].destaques = [{ numero: 'DTQ 1', explicacao: 'texto da equipe' }];
    sess.proposicoes[0].idCamara = 123;
    const r = await S.sincronizarSessaoDestaques(pauta([item('PL', 2, 2026), item('PL', 3, 2026)]));   // saiu o PL 1, entrou o PL 3
    const ps = B.dados.sessoes['pauta-03-12-2026'].proposicoes;
    ok(r.criada === false && r.acrescentados === 1 && Object.keys(ps).length === 3 && ps[2].chave === 'PL-3-2026', 'o item novo entra no fim da lista');
    ok(ps[0].chave === 'PL-1-2026' && ps[0].destaques[0].explicacao === 'texto da equipe' && ps[0].idCamara === 123 && B.dados.sessoes['pauta-03-12-2026'].titulo === 'Sessão renomeada pela equipe',
      'o item que saiu da pauta continua na sessão, com os destaques e o que a equipe lançou; o título não é regravado');
    ok(!B.chamadas.slice(-3).some(c => c === 'PUT /sessoes/pauta-03-12-2026'), 'a sessão existente nunca é regravada inteira (só a posição nova)');
    const r2 = await S.sincronizarSessaoDestaques(pauta([item('PL', 2, 2026), item('PL', 3, 2026), item('PL', 1, 2026)]));
    ok(r2.acrescentados === 0 && Object.keys(B.dados.sessoes['pauta-03-12-2026'].proposicoes).length === 3, 'item que volta à pauta não é duplicado');
    // o Firebase devolve a lista como objeto quando há buraco nas posições
    B.dados.sessoes['pauta-03-12-2026'].proposicoes = { 0: ps[0], 5: ps[1] };
    await S.sincronizarSessaoDestaques(pauta([item('PL', 9, 2026)]));
    ok(B.dados.sessoes['pauta-03-12-2026'].proposicoes[6].chave === 'PL-9-2026', 'lista com posições salteadas: o novo entra depois da maior, sem cair em cima de ninguém');
  }

  console.log('\n== 3. outra pauta, outra sessão; avulsa e individual ficam de fora ==');
  {
    const B = banco(), S = montar(B.fetch);
    await S.sincronizarSessaoDestaques(pauta([item('PL', 1, 2026)]));
    await S.sincronizarSessaoDestaques(pauta([item('PL', 7, 2026)], { id: '04-12-2026', nome: 'Pauta de 04/12/2026', sessaoOficial: { data: '2026-12-04' } }));
    ok(Object.keys(B.dados.sessoes).sort().join() === 'pauta-03-12-2026,pauta-04-12-2026' && B.dados.sessoes['pauta-03-12-2026'].proposicoes.length === 1, 'pauta de outro dia, com outro nome, é outra sessão: a do dia anterior não recebe os itens dela');
    const antes = B.chamadas.length;
    const a = await S.sincronizarSessaoDestaques({ id: 'avulsa-pl-1-2026', origem: 'avulsa', itens: [item('PL', 1, 2026)] });
    const n = await S.sincronizarSessaoDestaques({ id: 'notas-individuais', origem: 'avulsa', notaIndividual: true, itens: [item('PL', 1, 2026)] });
    const v = await S.sincronizarSessaoDestaques(pauta([], { id: 'vazia' }));
    ok(a === null && n === null && v === null && B.chamadas.length === antes, 'nota avulsa, nota individual e pauta sem itens não criam sessão nem consultam o banco');
  }

  console.log('\n== 4. autosave, falha e ligação ==');
  {
    const B = banco(), S = montar(B.fetch);
    const p = pauta([item('PL', 1, 2026)]);
    await S.sincronizarSessaoDestaques(p);
    const antes = B.chamadas.length;
    ok(await S.sincronizarSessaoDestaques(p) === null && await S.sincronizarSessaoDestaques(p) === null && B.chamadas.length === antes, 'gravações seguidas da mesma pauta, sem item novo (autosave), não voltam ao banco');
    const F = banco({ falha: true }), SF = montar(F.fetch);
    let erro = null; try { await SF.sincronizarSessaoDestaques(p); } catch (e) { erro = e; }
    F.chamadas.length = 0;
    let erro2 = null; try { await SF.sincronizarSessaoDestaques(p); } catch (e) { erro2 = e; }
    ok(erro && /HTTP 503/.test(erro.message) && erro2 && F.chamadas.length === 1, 'Firebase fora do ar: a função avisa e tenta de novo na próxima gravação (não marca como feito)');
    ok(/try \{ await sincronizarSessaoDestaques\(pauta\); \} catch \(e\) \{ console\.warn\(/.test(fn('_fbSalvarPautaExec')), 'a gravação da pauta chama a sincronização e não falha por causa dela');
    ok(/if \(pauta\?\.origem === 'avulsa'\) return;/.test(fn('fbSalvarPauta')), 'nota avulsa e individual nem chegam à gravação da pauta');
    const painel = fs.readFileSync(path.join(RAIZ, 'panel.js'), 'utf8');
    ok(/const jaCriada = await fbCarregarUma\(`pauta-\$\{id\}`\)\.catch\(\(\) => null\);\s*if \(jaCriada\) \{[\s\S]{0,200}await carregarSessao\(jaCriada\);/.test(painel), 'no módulo de Destaques, "importar pauta do Plenário" abre a sessão que já existe em vez de criar outra');
    const worker = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
    ok(/typeof sincronizarSessaoDestaques === 'function'\) \{ try \{ await sincronizarSessaoDestaques\(state\.pauta\); \}/.test(worker), 'bot: pauta que a equipe já tinha importado também ganha a sessão (a recém-importada ganha pela gravação)');
  }

  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
