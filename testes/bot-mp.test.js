// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: Medidas Provisórias — leitura da MP no Planalto, prazos e a sonda de MP nova (bot/src/mp.js).
//
// Pedido de 04/12/2026: portar para o bot do SisPode a rotina de MP do bot Concierge. A fonte é o site do
// Planalto: a URL da MP é determinística e a numeração é sequencial, então "saiu MP nova?" vira "existe a MP
// seguinte à última que conheço?" — sem depender de data nem de edição do Diário Oficial.
//
// Fixtures (páginas REAIS do Planalto, baixadas em 04/12/2026, em ISO-8859-1 como o site serve):
//   testes/fixtures/mp/mpv1404.htm — MP 1.404, de 3/12/2026, DOU de 4/12/2026 (assinatura ≠ publicação);
//   testes/fixtures/mp/mpv1382.htm — MP 1.382, de 1º/8/2026, edição EXTRA, com o link "Exposição de motivos"
//                                    entre o título e a ementa.
// Uso: node testes/bot-mp.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const mp = require(path.join(RAIZ, 'bot', 'src', 'mp.js'));
const FIX = n => fs.readFileSync(path.join(__dirname, 'fixtures', 'mp', n));
const P1404 = FIX('mpv1404.htm'), P1382 = FIX('mpv1382.htm');
const levanta = async (fn, classe) => { try { await fn(); return false; } catch (e) { return e instanceof classe ? e.message : false; } };

// Planalto de mentira: { '2026/1404': Buffer | 'erro200' | 'rede' }; o que não está no mapa é 404.
function planalto(paginas, pedidos = []) {
  return async url => {
    const m = /\/(\d{4})\/mpv\/mpv(\d+)\.htm$/.exec(url);
    const chave = `${m[1]}/${m[2]}`;
    pedidos.push(chave);
    const p = paginas[chave];
    if (p === 'rede') throw new Error('ECONNRESET');
    if (p === undefined) return { status: 404, arrayBuffer: async () => Buffer.from('<html><title>Ocorreu um erro!</title></html>') };
    if (p === 'erro200') return { status: 200, arrayBuffer: async () => Buffer.from('<html><body>Acesso Negado!</body></html>') };
    if (typeof p === 'number') return { status: p, arrayBuffer: async () => Buffer.from('') };
    return { status: 200, arrayBuffer: async () => p };
  };
}
// Página de MP sintética, para os números que não têm fixture.
const pagina = (num, dia, mes, ano, pub, extra = '') => Buffer.from(
  `<html><body><p>MEDIDA PROVIS&Oacute;RIA N&ordm; ${num}, DE ${dia} DE ${mes} DE ${ano}</p><p>Abre cr&eacute;dito extraordin&aacute;rio.</p>` +
  `<p>O PRESIDENTE DA REP&Uacute;BLICA, no uso da atribui&ccedil;&atilde;o...</p><p>Art. 1&ordm; Fica aberto...</p>` +
  `<p>Este texto n&atilde;o substitui o publicado no DOU de ${pub}${extra}</p></body></html>`, 'latin1');

(async () => {
  console.log('== 1. a página real da MP 1.404 ==');
  const a = mp.lerPagina(P1404);
  ok(a && a.numero === '1404' && a.ano === 2026 && a.titulo === 'MEDIDA PROVISÓRIA Nº 1.404, DE 3 DE DEZEMBRO DE 2026',
    'número, ano e título saem do título da página (que vem quebrado em três linhas)');
  ok(a.dataAssinatura === '2026-12-03' && a.dataPublicacao === '2026-12-04' && a.dataPublicacaoConfirmada === true && a.edicao === 'Normal',
    'assinada em 3/12, publicada no DOU de 4/12 (data do rodapé): os prazos contam da publicação');
  ok(a.ementa.startsWith('Autoriza a União a destinar recursos para disponibilizar linhas de financiamento reembolsável') &&
     a.ementa.endsWith('IRRF incidente sobre as operações que menciona'), 'ementa inteira, com os acentos certos (página em ISO-8859-1 sem charset declarado)');
  ok(a.texto.startsWith('MEDIDA PROVISÓRIA Nº 1.404') && /Art\. 2º/.test(a.texto) && /Art\. 6º/.test(a.texto) && a.texto.endsWith('publicado no DOU de 4.12.2026') && !a.textoCortado,
    'texto para a IA: do título ao rodapé, sem a navegação da página');
  ok(!/<[a-z]|&[a-z#0-9]+;/i.test(a.texto) && a.texto.includes('“') && !/[\u0080-\u009f]/.test(a.texto),
    'sem tags nem entidades HTML no texto, e as aspas curvas da página (bytes 0x93/0x94) viram “ ”, não caracteres de controle');

  console.log('\n== 2. a página real da MP 1.382 (edição extra, dia 1º) ==');
  const b = mp.lerPagina(P1382);
  ok(b && b.numero === '1382' && b.dataAssinatura === '2026-08-01' && b.dataPublicacao === '2026-08-01',
    'dia "1º" com ordinal no título e no rodapé ("DOU de 1º.8.2026")');
  ok(b.edicao === 'Extra', 'rodapé "- Edição extra" → edição Extra');
  ok(b.ementa.startsWith('Altera a Lei nº 14.042, de 19 de agosto de 2020'), 'o link "Exposição de motivos" não entra na ementa');

  console.log('\n== 3. o que não é MP não vira MP ==');
  ok(mp.lerPagina(Buffer.from('<html><body>Acesso Negado!</body></html>')) === null, 'página de bloqueio (status 200) → null');
  ok(mp.lerPagina('') === null && mp.lerPagina(null) === null, 'vazio → null');
  const semRodape = mp.lerPagina(Buffer.from('<p>MEDIDA PROVISÓRIA Nº 1.500, DE 31 DE DEZEMBRO DE 2026</p><p>Institui programa.</p><p>O PRESIDENTE DA REPÚBLICA</p>', 'utf8'));
  ok(semRodape && semRodape.dataPublicacao === '2026-12-31' && semRodape.dataPublicacaoConfirmada === false,
    'sem o rodapé do DOU: vale a data da assinatura, marcada como NÃO confirmada (página em UTF-8 também é lida)');

  console.log('\n== 4. prazos (com a suspensão no recesso) ==');
  const pz = mp.prazos('2026-12-04');
  ok(pz.emendasFim === '2026-12-10' && pz.sobrestamento === '2027-02-28' && pz.eficaciaFim === '2027-03-14',
    'DOU de 04/12/2026: emendas até 10/12, sobrestamento em 28/02/2027, eficácia até 14/03/2027 (os mesmos do Concierge)');
  const meio = mp.prazos('2026-03-10');
  ok(meio.emendasFim === '2026-03-16' && meio.sobrestamento === mp.somarDias('2026-03-10', 45) && meio.eficaciaFim === mp.somarDias('2026-03-10', 59),
    'fora do recesso: dias corridos (emendas +6, sobrestamento +45, eficácia +59)');
  // Prazos OFICIAIS (legis.senado.leg.br, processo/prazo, lidos em 22/12/2026): o Congresso só os divulga no fim do
  // dia, depois do aviso; o cálculo tem de dar o mesmo. [MP, DOU, início e fim das emendas, fim da eficácia, dias]
  const oficiais = [
    ['1.408/2026 (véspera do recesso)', '2026-12-19', '2026-12-19', '2027-02-04', '2027-03-29', 60],
    ['1.405/2026 (sem recesso no prazo de emendas)', '2026-12-04', '2026-12-04', '2026-12-10', '2027-03-14', 60],
    ['1.407/2026', '2026-12-10', '2026-12-10', '2026-12-16', '2027-03-20', 60],
    ['1.329/2025 (véspera do recesso)', '2025-12-19', '2025-12-19', '2026-02-04'],
    ['1.331/2025 (no recesso; o 6º dia é sábado)', '2025-12-23', '2026-02-02', '2026-02-09', '2026-06-01', 120],
    ['1.335/2026 (no recesso, em janeiro)', '2026-01-23', '2026-02-02', '2026-02-09', '2026-06-01', 120],
    ['1.202/2023 (no recesso)', '2023-12-29', '2024-02-02', '2024-02-07', '2024-05-31', 120],
    ['1.286/2024 (2/2 foi domingo: a volta é dia 3)', '2024-12-31', '2025-02-03', '2025-02-10', '2025-06-02', 120],
    ['1.279/2024 (22/12 foi domingo: o dia 23 ainda conta)', '2024-12-17', '2024-12-17', '2024-12-23'],
    ['1.403/2026 (vence no domingo)', '2026-11-30', '2026-11-30', '2026-12-07'],
    ['1.206/2024 (vence no Carnaval)', '2024-02-06', '2024-02-06', '2024-02-15'],
    ['1.347/2026 (vence na quinta-feira santa)', '2026-03-27', '2026-03-27', '2026-04-06'],
    ['1.363/2026 (vence na sexta depois de Corpus Christi)', '2026-05-30', '2026-05-30', '2026-06-08'],
    ['1.350/2026 (vence em 21/4)', '2026-04-15', '2026-04-15', '2026-04-22'],
    ['1.306/2025 (véspera do recesso de julho)', '2025-07-17', '2025-07-17', '2025-08-06', '2025-11-13', 120],
    ['1.376/2026 (julho; 1º/8 foi sábado)', '2026-07-15', '2026-07-15', '2026-08-06', '2026-11-11', 120],
  ];
  for (const [nome, dou, ini, fim, efic, dias] of oficiais) {
    const z = mp.prazos(dou);
    // o oficial de MP já prorrogada é o dos 120 dias: sem recesso no meio, são 60 a mais que o calculado
    const eficOk = !efic || (dias === 60 ? z.eficaciaFim === efic : mp.somarDias(z.eficaciaFim, 60) === efic);
    ok(z.emendasIni === ini && z.emendasFim === fim && eficOk, `prazo oficial da MP ${nome}${z.emendasFim === fim ? '' : ` — deu ${z.emendasFim}, é ${fim}`}`);
  }
  ok(mp.prazos('2026-12-19').sobrestamento === '2027-03-15' && mp.prazos('2026-11-04').sobrestamento === '2026-12-19', 'sobrestamento: o oficial da 1.408 (15/03/2027) e o da 1.399 (19/12/2026)');
  const noRecesso = ['2026-12-23', '2026-12-31', '2027-01-15', '2027-02-01', '2027-02-02'].map(d => mp.prazos(d));
  ok(noRecesso.every(z => z.sobrestamento === '2027-03-19' && z.eficaciaFim === '2027-04-02' && z.emendasIni === '2027-02-02' && z.emendasFim === '2027-02-11'),
    'publicada em qualquer dia do recesso: os mesmos prazos de quem é publicada em 2/2 (emendas pulam o Carnaval de 2027)');
  ok(mp.emRecesso('2025-07-18') && mp.emRecesso('2026-12-23') && mp.emRecesso('2027-01-15') && mp.emRecesso('2027-02-01') &&
     !mp.emRecesso('2026-07-17') && mp.emRecesso('2026-08-02') && !mp.emRecesso('2026-08-03') && !mp.emRecesso('2025-08-01') && !mp.emRecesso('2026-12-22') && !mp.emRecesso('2027-02-02'),
    'recesso: 18 a 31/7 e 23/12 a 1º/2; a volta que cai em fim de semana passa ao dia útil');
  ok(mp.mensagemGrupo({ numero: '1409', ano: 2026, ementa: 'X.', dataPublicacao: '2026-12-29' }).includes('do dia *02/02/2027 até 11/02/2027.*'),
    'mensagem para os deputados de MP publicada no recesso: o prazo de emendas começa na volta, não na publicação');

  console.log('\n== 5. endereço e pedido ==');
  ok(mp.urlMP(1404, 2026) === 'https://www.planalto.gov.br/ccivil_03/_ato2023-2026/2026/mpv/mpv1404.htm', 'MP de 2026 → pasta _ato2023-2026');
  ok(mp.urlMP('1410', 2027).includes('/_ato2027-2030/2027/mpv/mpv1410.htm') && mp.periodoPlanalto(2022) === '2019-2022', 'MP de 2027 → pasta _ato2027-2030');
  const pd = t => JSON.stringify(mp.lerPedido(t));
  ok(pd('1404') === '{"numero":"1404","ano":null}' && pd('1.404/2026') === '{"numero":"1404","ano":2026}' &&
     pd('MP 1.404, de 2026') === '{"numero":"1404","ano":2026}' && pd('mpv 987') === '{"numero":"987","ano":null}' && pd('') === 'null' && pd('abc') === 'null',
    '"1404", "1.404/2026", "MP 1.404, de 2026" e "mpv 987" são entendidos; texto sem número, não');

  console.log('\n== 6. buscar uma MP ==');
  const ped = [];
  const f = planalto({ '2026/1404': P1404, '2026/1405': 'erro200', '2026/1406': 'rede', '2026/1407': 503, '2026/1408': P1404 }, ped);
  const m1 = await mp.buscarMP('1.404', 2026, { fetchImpl: f });
  ok(m1 && m1.numero === '1404' && m1.url === mp.urlMP(1404, 2026), 'MP existente: dados da página + o endereço');
  ok(await mp.buscarMP(1499, 2026, { fetchImpl: f }) === null, '404 → null (a única resposta que significa "não existe")');
  ok(/sem o título de MP/.test(await levanta(() => mp.buscarMP(1405, 2026, { fetchImpl: f }), mp.MPInconclusiva)), 'página 200 que não é MP → inconclusivo, NÃO "não existe"');
  ok(/falha de rede/.test(await levanta(() => mp.buscarMP(1406, 2026, { fetchImpl: f }), mp.MPInconclusiva)), 'rede caída → inconclusivo');
  ok(/respondeu 503/.test(await levanta(() => mp.buscarMP(1407, 2026, { fetchImpl: f }), mp.MPInconclusiva)), 'status 503 → inconclusivo');
  ok(/trouxe a MP 1404/.test(await levanta(() => mp.buscarMP(1408, 2026, { fetchImpl: f }), mp.MPInconclusiva)), 'página do número X servindo a MP Y → inconclusivo');
  ped.length = 0;
  const virada = planalto({ '2026/1410': pagina('1.410', '30', 'DEZEMBRO', '2026', '31.12.2026') }, ped);
  const m2 = await mp.buscarMPnosAnos(1410, [2027, 2026], { fetchImpl: virada });
  ok(m2 && m2.ano === 2026 && ped.join() === '2027/1410,2026/1410', 'virada de ano: procura na pasta de 2027 e acha na de 2026');

  console.log('\n== 7. a sonda de MP nova ==');
  const base = { '2026/1403': pagina('1.403', '30', 'NOVEMBRO', '2026', '30.11.2026'), '2026/1404': P1404,
    '2026/1405': pagina('1.405', '3', 'DEZEMBRO', '2026', '4.12.2026') };
  ped.length = 0;
  let r = await mp.sondarNovas(1403, [2026], { fetchImpl: planalto(base, ped) });
  ok(r.map(x => x.numero).join() === '1404,1405', 'régua na 1.403: acha a 1.404 e a 1.405');
  ok(ped.join() === '2026/1403,2026/1404,2026/1405,2026/1406,2026/1407', 'confere a própria régua (controle) e para depois de dois 404 seguidos');
  r = await mp.sondarNovas(1405, [2026], { fetchImpl: planalto(base) });
  ok(r.length === 0, 'régua na última: nenhuma nova (lista vazia com o controle respondendo)');
  ok(/controle falhou/.test(await levanta(() => mp.sondarNovas(1405, [2026], { fetchImpl: planalto({}) }), mp.MPInconclusiva)),
    'a régua não responde como MP → inconclusivo (site fora não vira "sem MP nova")');
  ok(await levanta(() => mp.sondarNovas(1403, [2026], { fetchImpl: planalto({ ...base, '2026/1404': 'erro200' }) }), mp.MPInconclusiva),
    'bloqueio no meio da sonda → inconclusivo');
  const comSalto = { ...base, '2026/1407': pagina('1.407', '5', 'DEZEMBRO', '2026', '5.12.2026') };
  delete comSalto['2026/1405'];
  r = await mp.sondarNovas(1403, [2026], { fetchImpl: planalto(comSalto) });
  ok(r.map(x => x.numero).join() === '1404', 'um 404 no meio não encerra; dois seguidos (1.405 e 1.406), sim — a 1.407 fica para a volta em que a 1.405 ou a 1.406 existirem');
  r = await mp.sondarNovas(1405, [2026], { fetchImpl: planalto(base), conhecidas: new Set([1403, 1405]) });
  ok(r.map(x => x.numero).join() === '1404', 'buraco abaixo da régua (a 1.404 nunca foi conhecida) é achado');
  ped.length = 0;
  r = await mp.sondarNovas(1405, [2027, 2026], { fetchImpl: planalto({ ...base, '2027/1406': pagina('1.406', '4', 'JANEIRO', '2027', '5.1.2027') }, ped) });
  ok(r.length === 1 && r[0].numero === '1406' && r[0].ano === 2027 && r[0].dataPublicacao === '2027-01-05', 'janeiro: a régua está na pasta de 2026 e a MP nova, na de 2027');

  console.log('\n== 8. os textos do aviso ==');
  const card = mp.cardMP(m1);
  ok(card.includes('<b>Medida Provisória nº 1.404, de 2026</b>') && card.includes('Diário Oficial de 04/12/2026') &&
     card.includes('Emendas até <b>10/12/2026</b> (23h59min)') && card.includes('a partir de 28/02/2027') && card.includes('Eficácia até 14/03/2027') &&
     card.includes(`<a href="${mp.urlMP(1404, 2026)}">texto no Planalto</a>`) && card.includes('Autoriza a União a destinar recursos'),
    'aviso: título, DOU, ementa, os três prazos e o link do Planalto');
  ok(mp.cardMP({ ...m1, ementa: 'A < B & C' }).includes('A &lt; B &amp; C'), 'ementa com < e & não quebra o HTML do aviso');
  ok(mp.cardMP(semRodape).includes('data da assinatura'), 'data não confirmada: o aviso diz que é a da assinatura');
  ok(mp.cardMP(m1, { sintese: 'Frase-síntese.', p1_contexto: 'x' }).includes('Frase-síntese.'), 'com a nota: o resumo do aviso é a frase-síntese');
  const grupo = mp.mensagemGrupo(m1);
  ok(grupo.startsWith('Senhoras Deputadas e Senhores Deputados,') && grupo.includes('*Medida Provisória nº 1.404/2026 (Autoriza a União') &&
     grupo.includes('IRRF incidente sobre as operações que menciona).*') && grupo.includes('do dia *04/12/2026 até 10/12/2026.*') && grupo.endsWith('LIDERANÇA DO PODEMOS'),
    'mensagem para o grupo dos deputados: número, ementa oficial e o prazo de emendas (negrito do WhatsApp)');
  ok(mp.nomeArquivo(m1) === 'NOTA_TÉCNICA_-_MPV_nº_1404_de_2026.docx' && mp.numFmt(987) === '987' && mp.dataExtenso('2026-08-01') === '1º de agosto de 2026',
    'nome do arquivo, milhar com ponto e data por extenso');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
