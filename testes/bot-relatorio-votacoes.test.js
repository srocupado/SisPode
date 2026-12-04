// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: relatório em PDF das votações nominais, ao fim da Ordem do Dia (bot/src/relatorio-votacoes.js).
//
// Pedido de 04/12/2026: encerrada a Ordem do Dia, o bot pergunta ao administrador se gera o relatório; com o
// sim, posta no grupo do Plenário um PDF só com o relatório final (só o Podemos, só dados): como votou a bancada
// em relação ao Governo, uma linha por votação e a relação nominal — o voto de cada deputado em cada votação.
// (A 1ª versão trazia também o print de cada votação; a pedido, ficou só o relatório.) O resumo em texto da
// sessão continua saindo sozinho.
//
// Fixture: testes/fixtures/relatorio-votacoes/sessao-85631.json — o que o monitor gravou na sessão de 03/12/2026
// (as duas nominais do PL 4675/2025: o projeto, com o Governo orientando Não, e a Subemenda, orientando Sim).
// O PDF em si (Chromium) não é gerado aqui; o teste confere os números e o HTML que vira PDF.
// Uso: node testes/bot-relatorio-votacoes.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const R = require(path.join(RAIZ, 'bot', 'src', 'relatorio-votacoes.js'));
const SESSAO = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'relatorio-votacoes', 'sessao-85631.json'), 'utf8'));
const copia = o => JSON.parse(JSON.stringify(o));
const texto = html => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

console.log('== 1. as contas da sessão de 03/12/2026 ==');
const vot = R.ordenarPrints(SESSAO.prints);
const m = R.metricas(vot);
ok(vot.length === 2 && vot[0].id === '14049' && vot[1].id === '14050' && R.quantasVotacoes(SESSAO) === 2, 'duas nominais, na ordem em que foram votadas');
const [a, b] = m.linhas;
ok(a.gov === 'nao' && a.cont.sim === 14 && a.cont.nao === 12 && a.cont.ausente === 2 && a.votantes === 26 && a.alinhamento === 46 && a.coesao === 54 && a.presenca === 93 && a.maioria === 'sim' && a.maioriaComGoverno === false,
  'PL 4675/2025 (Governo: Não): 14 Sim, 12 Não, 2 ausentes → 46% com o Governo (12 de 26), coesão 54%, presença 93%; a maioria da bancada NÃO ficou com o Governo');
ok(b.gov === 'sim' && b.cont.sim === 16 && b.cont.nao === 10 && b.cont.abstencao === 1 && b.cont.ausente === 1 && b.votantes === 27 && b.alinhamento === 59 && b.coesao === 59 && b.presenca === 96 && b.maioriaComGoverno === true,
  'Subemenda (Governo: Sim): 16 Sim, 10 Não, 1 abstenção, 1 ausente → 59% com o Governo (16 de 27; a abstenção conta como voto dado em outra posição)');
const t = m.total;
ok(t.votacoes === 2 && t.comOrientacao === 2 && t.votosCom === 28 && t.votosContra === 25 && t.alinhamento === 53 && t.maioriaComGoverno === 1 && t.comMaioria === 2 && t.coesao === 57 && t.presenca === 95 && t.ausencias === 3,
  'sessão: alinhamento de 53% (28 de 53 votos), maioria com o Governo em 1 de 2, coesão 57%, presença 95%, 3 ausências');
const dep = n => m.deputados.find(d => d.nome === n);
ok(m.deputados.length === 28 && dep('Bruno Ganem').votos.join() === 'nao,sim' && dep('Bruno Ganem').alinhamento === 100 && dep('Bruno Ganem').com === 2,
  'por deputado: Bruno Ganem votou Não e Sim, as duas vezes com o Governo → 100%');
ok(dep('Antonio Carlos R.').votos.join() === 'nao,abstencao' && dep('Antonio Carlos R.').com === 1 && dep('Antonio Carlos R.').contra === 1 && dep('Antonio Carlos R.').alinhamento === 50,
  'Antonio Carlos R. (nome como o painel grava): Não (com o Governo) e abstenção (outra posição) → 50%');
ok(dep('Marangoni').votos.join() === 'ausente,sim' && dep('Marangoni').votou === 1 && dep('Marangoni').ausencias === 1 && dep('Marangoni').alinhamento === 100, 'ausência não conta contra: Marangoni faltou a uma e votou com o Governo na outra → 100%, 1 ausência');
ok(dep('Renata Abreu').votou === 0 && dep('Renata Abreu').ausencias === 2 && dep('Renata Abreu').alinhamento === null && m.deputados.at(-1).nome === 'Renata Abreu',
  'quem não votou em nenhuma não tem percentual e fica ao final');
ok(m.deputados.every((d, k, l) => k === 0 || (l[k - 1].alinhamento ?? -1) >= (d.alinhamento ?? -1)) && m.deputados.reduce((s, d) => s + d.com, 0) === 28 && m.deputados.reduce((s, d) => s + d.contra, 0) === 25,
  'deputados em ordem decrescente de alinhamento; a soma por deputado fecha com o total da sessão');

console.log('\n== 2. orientação que não entra na conta ==');
ok(R.classeDaOrientacao('Sim') === 'sim' && R.classeDaOrientacao('Não') === 'nao' && R.classeDaOrientacao('Obstrução') === 'obstrucao' &&
   R.classeDaOrientacao('Liberado') === null && R.classeDaOrientacao('') === null && R.classeDaOrientacao(undefined) === null, 'Sim, Não e Obstrução valem; "Liberado" e vazio, não');
const lib = copia(SESSAO); lib.prints['14049'].placar.orientGoverno = 'Liberado';
const ml = R.metricas(R.ordenarPrints(lib.prints));
ok(ml.linhas[0].alinhamento === null && ml.linhas[0].coesao === 54 && ml.total.comOrientacao === 1 && ml.total.alinhamento === 59 && ml.total.votosCom === 16 &&
   ml.deputados.find(d => d.nome === 'Bruno Ganem').com === 1, 'votação com o Governo "Liberado": sem percentual de alinhamento e fora do total (a coesão e a presença continuam)');
const sem = copia(SESSAO); for (const p of Object.values(sem.prints)) p.placar.orientGoverno = '';
const ms = R.metricas(R.ordenarPrints(sem.prints));
ok(ms.total.alinhamento === null && ms.total.comOrientacao === 0 && ms.total.coesao === 57, 'sessão inteira sem orientação do Governo: alinhamento sem número, o resto sai');
const emp = copia(SESSAO); emp.prints['14049'].placar.bancada = emp.prints['14049'].placar.bancada.slice(0, 4).map((d, k) => ({ ...d, classe: k < 2 ? 'sim' : 'nao' }));
ok(R.metricas(R.ordenarPrints(emp.prints)).linhas[0].maioria === null && R.metricas(R.ordenarPrints(emp.prints)).linhas[0].coesao === null, 'bancada empatada: sem posição majoritária (não se inventa maioria)');

console.log('\n== 3. o documento ==');
const html = R.htmlRelatorio(SESSAO), tx = texto(html);
ok((html.match(/<section class="pg/g) || []).length === 2 && !html.includes('<svg'), 'só o relatório: uma página de resumo e uma com a relação nominal — sem as páginas de print');
ok(html.indexOf('A bancada do Podemos em relação ao Governo') < html.indexOf('Votação do PL 4675/2025') && html.indexOf('Votação do PL 4675/2025') < html.indexOf('Subemenda ao PL 4675/2025') &&
   html.indexOf('Subemenda ao PL 4675/2025') < html.indexOf('Relação nominal'), 'indicadores, depois as votações na ordem da sessão, depois a relação nominal');
ok(/Sessão Deliberativa · 03\/12\/2026/.test(tx) && /1 Votação do PL 4675\/2025 · 16:19 166 × 277 Não 14 · 12 · 0 · 2 46% 54% 93%/.test(tx) && /2 Votação da Subemenda ao PL 4675\/2025 · 16:59 311 × 160 Sim 16 · 10 · 1 · 1 59% 59% 96%/.test(tx),
  'por votação: o placar do Plenário, a orientação do Governo, os votos da bancada e os três percentuais');
ok(/Deputado 1 2 Votou Com o Gov\. Outra pos\. Alinh\. Ausências/.test(tx) && /Bruno Ganem \(SP\) N S 2\/2 2 0 100%/.test(tx) && /Antonio Carlos R\. \(SP\) N Ab 2\/2 1 1 50%/.test(tx) && /Renata Abreu \(SP\) – – 0\/2 0 0 — 2/.test(tx),
  'relação nominal: uma coluna por votação (numeradas como no quadro), com o voto de cada deputado');
ok(/53% Alinhamento ao Governo/.test(tx) && /1 de 2 Maioria da bancada com o Governo/.test(tx) && /57% Coesão da bancada/.test(tx) && /95% Presença nas votações/.test(tx), 'os quatro indicadores do resumo');
ok(/Por votação/.test(tx) && /Relação nominal · o voto de cada deputado/.test(tx) && /Bruno Ganem \(SP\)/.test(tx) && /Renata Abreu \(SP\)/.test(tx) && /Como ler/.test(tx) && /"Liberado" e votação sem orientação não entram/.test(tx),
  'os dois quadros, com a legenda e a explicação das contas');
ok(!/consultor|leitura do/i.test(tx) && !/PSD|MDB|Republicanos/.test(tx), 'só dados e só o Podemos: sem texto de análise e sem outros partidos');
ok(html.includes('#0c1619') && html.includes('LIDERANÇA DO PODEMOS'), 'a identidade do print (fundo escuro, assinatura da Liderança)');
ok(R.htmlRelatorio({ dataISO: '2026-12-04', prints: {} }) === null && R.htmlRelatorio(null) === null && R.quantasVotacoes({}) === 0 &&
   R.htmlRelatorio({ prints: { 1: { ts: 1, placar: { bancada: [] } } } }) === null, 'sessão sem votação nominal registrada: não há relatório');
const x = copia(SESSAO); x.prints['14049'].placar.descricao = 'Votação <b>&</b> "teste"';
ok(R.htmlRelatorio(x).includes('Votação &lt;b&gt;&amp;&lt;/b&gt; &quot;teste&quot;'), 'texto com <, & e aspas não quebra o documento');
ok(R.nomeDoArquivo(SESSAO) === 'Votacoes_nominais_Podemos_2026-12-03.pdf', 'nome do arquivo com a data da sessão');

console.log('\n== 4. a pergunta ao administrador ==');
const idx = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');
const mon = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'monitor.js'), 'utf8');
ok((mon.match(/await enviar\('\*ENCERRADA A ORDEM DO DIA\*', \{ md: true \}\);\n\s+ofertarRelatorio\(s\);/g) || []).length === 2,
  'nos dois pontos em que o monitor anuncia o fim da Ordem do Dia, a oferta do relatório é disparada');
ok(/function ofertarRelatorio\(s\) \{\n\s+if \(!_cfg\.aoEncerrarOdd \|\| s\.cn\) return;/.test(mon) && /agendarResumo\(s, 'fim da ODD'\)/.test(mon),
  'sessão do Congresso fica de fora; o resumo em texto continua agendado como antes');
ok(/aoEncerrarOdd: oferecerRelatorioVotacoes/.test(idx), 'o bot entrega ao monitor a função que pergunta');
const oferta = idx.slice(idx.indexOf('async function oferecerRelatorioVotacoes'), idx.indexOf('const relatoriosEmCurso'));
ok(/if \(!n\) return;/.test(oferta) && /bot\.api\.sendMessage\(ADMIN_USER_ID,/.test(oferta) && /relv:s:\$\{eventoId\}/.test(oferta) && /relv:n:\$\{eventoId\}/.test(oferta),
  'a pergunta vai ao PRIVADO do administrador, com os botões de gerar ou não — e não é feita se a sessão não teve nominal');
const resp = idx.slice(idx.indexOf('bot.callbackQuery(/^relv:'), idx.indexOf('// ---------- FASE 1: /pauta'));
ok(/String\(ctx\.from\.id\) !== ADMIN_USER_ID\)/.test(resp) && /const destino = MONITOR_ENSAIO \? ADMIN_USER_ID : GRUPO_CHAT_ID;/.test(resp) && /sendDocument\(destino,/.test(resp) && /relatoriosEmCurso\.has\(eventoId\)/.test(resp),
  'só o administrador responde; o PDF vai ao mesmo destino do monitor (grupo; no ensaio, o privado dele); dois toques não geram dois relatórios');

console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
