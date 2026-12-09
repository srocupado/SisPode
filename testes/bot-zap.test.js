// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: mensagem de WhatsApp sobre o mérito (/zap), a partir da nota salva no SisPode ou de um PDF de nota técnica
// (bot/src/zap.js).
//
// Pedido de 08/12/2026: a equipe pedia à mão o resumo de WhatsApp da NTA (título, blocos por tema com emoji,
// tópicos curtos com os números, assinatura da Assessoria). O bot passa a montar a mensagem: /zap PL 1/2026 usa a
// nota salva (a NTA, se houver; senão a nota técnica do item); PDF de nota técnica no grupo dispara sozinho quando
// tem o cabeçalho das nossas notas, e com a legenda "zap" nos demais. As chaves são as do revezamento do modo
// automático. Todo número da mensagem tem de existir na nota: o que vier de fora sai num aviso.
// A chamada de IA é simulada aqui; o teste confere as regras do prompt, o formato, a conferência e as ligações.
// Uso: node testes/bot-zap.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const Z = require(path.join(RAIZ, 'bot', 'src', 'zap.js'));
const INDEX = fs.readFileSync(path.join(RAIZ, 'bot', 'index.js'), 'utf8');

const NOTA = [
  'Nota Técnica Analítica (NTA)', 'Liderança do Podemos na Câmara dos Deputados', 'PEC 26/2026 (Senado Federal) · autuada em 08/12/2026',
  'O corte de 30% reduz as emendas de R$ 57,5 bilhões para cerca de R$ 40,3 bilhões. Cada deputado passaria de R$ 43,2 milhões para R$ 30,2 milhões, redução de R$ 13,0 milhões.',
  'A dívida bruta passou de 76,27% para 78,64% do PIB em 2025. O orçamento de 2027 está previsto para 17/12/2026.',
  'O faturamento mínimo é de R$ 50.000.000.000,00 (cinquenta bilhões de reais). São 1.234 municípios atingidos e 28 deputados do Podemos.',
].join('\n');
const MSG = [
  '📌 *PEC 26/2026 — Ajuste fiscal*', '_Senado · autuada em 08/12/2026_', '',
  '✂️ *Emendas parlamentares*', '• Corte de 30%: de R$ 57,5 bi para cerca de R$ 40,3 bi', '• Deputado: de R$ 43,2 mi para R$ 30,2 mi (−R$ 13 mi)', '',
  '📈 *Gatilho da dívida*', '• Dívida foi de 76,27% para 78,64% do PIB em 2025', '',
  '🗓️ *Tramitação*', '• Orçamento de 2027 previsto para 17/12', '', Z.ASSINATURA,
].join('\n');

console.log('== 1. de onde vem o texto da nota ==');
const html = '<style>.x{color:red}</style><h2>Síntese</h2><p>Corte de <b>30%</b> nas emendas &amp; nos fundos.</p><table><tr><th>Medida</th><th>Valor</th></tr><tr><td>Emendas</td><td>R$&nbsp;17,3 bilhões</td></tr></table><ul><li>Primeiro</li></ul><svg><text>fora</text></svg>';
const th = Z.htmlParaTexto(html);
ok(/Síntese\nCorte de 30% nas emendas & nos fundos\./.test(th) && /Emendas \| R\$ 17,3 bilhões/.test(th) && /• Primeiro/.test(th) && !/color|fora|</.test(th),
  'NTA da equipe (html): vira texto corrido, com as tabelas em linhas e sem estilo, desenho ou marcação');
const gerada = { ficha: { identificacao: 'PL 4675/2025', completa: true, valores: ['R$ 50 bilhões', 'R$ 5 bilhões'] }, tese: { sintese: 'A proposição cria regras para mercados digitais.' },
  alteracoes: [{ artigo: 'art. 47-C', vigente: 'sem regra', proposta: 'faturamento acima de R$ 50 bilhões' }],
  chamadas: [{ nome: 'x', prompt: 'PROMPT SECRETO', resposta: 'RESPOSTA BRUTA' }], texto: 'INTEIRO TEOR DA PROPOSIÇÃO', catalogo: { itens: 102 }, duracaoMs: 1998719, geradoPor: 'equipe' };
const tg = Z.textoDaNta(gerada);
ok(/FICHA\n\s+identificacao: PL 4675\/2025/.test(tg) && /TESE\n\s+sintese: A proposição cria regras/.test(tg) && /proposta: faturamento acima de R\$ 50 bilhões/.test(tg) && /- R\$ 5 bilhões/.test(tg),
  'NTA da extensão (estruturada): a ficha, a tese e as alterações saem como linhas "campo: valor"');
ok(!/PROMPT SECRETO|RESPOSTA BRUTA|INTEIRO TEOR|1998719|102|completa/.test(tg), '…sem os bastidores da geração (chamadas à IA, inteiro teor, catálogo, duração)');
ok(Z.textoDaNta({ html, ficha: { identificacao: 'x' } }) === th && Z.textoDaNta(null) === '', 'registro com html vale o html; registro vazio dá texto vazio');
// 09/12/2026: a exclusão do inteiro teor ("texto", no topo do registro) valia em todos os níveis e derrubava o texto
// de cada parágrafo da nota; e as referências de evidência, os identificadores e os links iam para a IA.
const comTexto = { ficha: { identificacao: 'PL 1/2026' }, texto: 'INTEIRO TEOR DA PROPOSIÇÃO',
  tese: { afirmacoes: [{ id: 'T1', secao: 'sintese', texto: 'A proposição cria a Superintendência Especial.', evidencias: ['F1', 'LV2'] }] },
  posicoes: [{ ator: 'Instituto Exemplo', o_que_defende: 'Defende prazo maior.', fonte_url: 'https://exemplo.org/nota', fonte_nome: 'Instituto Exemplo' }],
  alteracoes: [{ dispositivo: 'art. 5º', proposta: 'Inclui o inciso IV.', vigente: 'Art. 5º O Cade é constituído pelos seguintes órgãos. ' + 'Texto longo da lei em vigor. '.repeat(40), trecho: 'IV - Superintendência', urlLei: 'https://lei' }] };
const tc = Z.textoDaNta(comTexto);
ok(/texto: A proposição cria a Superintendência Especial\./.test(tc) && !/INTEIRO TEOR/.test(tc), 'o texto de cada parágrafo da nota ENTRA; o inteiro teor da proposição (campo "texto" do topo) continua fora');
ok(!/F1|LV2|\bT1\b|https?:|exemplo\.org/.test(tc) && /ator: Instituto Exemplo/.test(tc) && /o_que_defende: Defende prazo maior\./.test(tc), 'referências de evidência, identificadores e links ficam fora, em qualquer nível');
const lv = (tc.match(/vigente: (.*)/) || [])[1] || '';
ok(lv.length > 100 && lv.length <= 301 && lv.endsWith('…') && /proposta: Inclui o inciso IV\./.test(tc), 'transcrição de lei em vigor entra encurtada (a mensagem cita o dispositivo, não o texto da lei)');
ok(/^IDENTIFICAÇÃO\n/.test(Z.textoDaNta({ materia: 'PL 1/2026', textoAnalisado: 'PRLP nº 3 de 02/12/2026', ficha: { completa: true, dispositivo: 'x' } })) && /texto analisado: PRLP nº 3 de 02\/12\/2026/.test(Z.textoDaNta({ textoAnalisado: 'PRLP nº 3 de 02/12/2026', ficha: { dispositivo: 'x' } })),
  'a identificação (matéria, texto analisado, ementa) abre o texto');

// NTA da versão 5 (pe5-html.js): o documento é `doc`, mais o quadro das alterações, a linha do tempo e o bloco do
// partido. A leitura, a pesquisa e a coleta brutas não são documento: a NTA do PL 4675/2025 dava 260 mil caracteres.
const v5 = { versao: 5, materia: 'PL 4675/2025', textoAnalisado: 'PRLP nº 3 de 02/12/2026', ementa: 'Altera a Lei nº 12.529, de 2011.',
  doc: { caminhos: { acompanhar: ['Votação dos destaques'] }, materia: { faz: [{ titulo: 'Dois processos', dispositivos: 'arts. 47-C, 47-E', ev: ['B5', 'J13'], texto: 'O substitutivo abre dois processos em sequência.' }] },
    abertura: { frase: 'Permite ao Cade designar agentes de relevância sistêmica.', pontos: [{ gravidade: 'alta', titulo: 'Prazo', texto: 'Sem prazo para decidir.' }] } },
  alteracoes: [{ id: 'A1', dispositivo: 'art. 5º da Lei nº 12.529/2011', muda: 'Inclui a Superintendência Especial.', vigente: 'Art. 5º O Cade é constituído. ' + 'Lei em vigor. '.repeat(60), urlLei: 'https://lei', fonteLei: 'Portal da Câmara', novo: false, tipo: 'altera' },
    { id: 'A2', dispositivo: 'art. 47-C', muda: 'Cria a designação.', novo: true, tipo: 'acrescenta' }],
  coleta: { marcos: [{ data: '18/09/2025', orgao: 'MESA', fato: 'Apresentação do PL n. 4675/2025.', iso: '2025-09-18', tipo: 'apresentação' }],
    partido: { partido: 'PODE', deputados: 27, projetos: [{ id: 2641058, rotulo: 'PL 4374/2026', autores: ['Duda Ramos'], situacao: 'Aguardando Designação de Relator(a)' }] },
    votacoes: [{ descricao: 'BASTIDOR DA COLETA' }], status: { situacao: 'BASTIDOR DO STATUS' } },
  leitura: { resumo: 'BASTIDOR DA LEITURA '.repeat(5000) }, pesquisa: { noticias: [{ titulo: 'BASTIDOR DA PESQUISA', fonte_url: 'https://x' }] },
  chamadas: [{ nome: 'x', prompt: 'BASTIDOR DO PROMPT', resposta: 'BASTIDOR DA RESPOSTA' }], conferencia: { resumo: 'BASTIDOR DA CONFERÊNCIA' }, revisao: { observacoes: ['BASTIDOR DA REVISÃO'] },
  inventario: { lidos: ['BASTIDOR DO INVENTÁRIO'] }, escolha: { motivo: 'BASTIDOR DA ESCOLHA' }, modelo: 'modelo-x', duracaoMs: 1311754, geradoPor: 'equipe' };
const t5 = Z.textoDaNta(v5);
ok(/^IDENTIFICAÇÃO\n\s+materia: PL 4675\/2025\n\s+texto analisado: PRLP nº 3 de 02\/12\/2026\n\s+ementa: Altera a Lei/.test(t5), 'versão 5: abre pela identificação da matéria e do texto analisado');
ok(/texto: O substitutivo abre dois processos em sequência\./.test(t5) && /dispositivos: arts\. 47-C, 47-E/.test(t5) && /frase: Permite ao Cade/.test(t5) && /- Votação dos destaques/.test(t5)
  && t5.indexOf('ABERTURA') < t5.indexOf('MATERIA') && t5.indexOf('MATERIA') < t5.indexOf('CAMINHOS'), 'versão 5: entra o documento (`doc`), na ordem de leitura — abertura, matéria… caminhos —, com o texto de cada parágrafo');
ok(/O QUE MUDA NA LEGISLAÇÃO\n[\s\S]*dispositivo: art\. 5º da Lei nº 12\.529\/2011\n\s+o que o texto faz: Inclui a Superintendência Especial\.\n\s+o que vale hoje: Art\. 5º O Cade é constituído\.[^\n]{50,300}…/.test(t5)
  && /dispositivo: art\. 47-C\n\s+o que o texto faz: Cria a designação\.\n\s+o que vale hoje: não existe hoje: dispositivo novo/.test(t5), 'versão 5: quadro do que muda na legislação — o dispositivo, o que o texto faz e o que vale hoje (encurtado, ou "dispositivo novo")');
ok(/TRAMITAÇÃO\n\s+- 18\/09\/2025 · MESA · Apresentação do PL n\. 4675\/2025\./.test(t5) && /O PARTIDO E A MATÉRIA\n[\s\S]*rotulo: PL 4374\/2026/.test(t5) && /- Duda Ramos/.test(t5), 'versão 5: linha do tempo e bloco do partido, como no documento');
ok(!/BASTIDOR|B5|J13|\bA1\b|2641058|2025-09-18|https?:|Portal da Câmara|modelo-x|1311754/.test(t5), 'versão 5: leitura, pesquisa, coleta bruta, chamadas, conferência, revisão, evidências, identificadores e links ficam FORA');
ok(t5.length < 3000 && JSON.stringify(v5).length > 100000, `versão 5: um registro de ${JSON.stringify(v5).length} caracteres vira um texto de ${t5.length} — o tamanho segue o documento, não os bastidores`);


console.log('== 2. qual PDF dispara sozinho no grupo ==');
const cab = t => `${t}\nLiderança do Podemos na Câmara dos Deputados\nPL 1/2026 · texto analisado em 08/12/2026\n`;
ok(['Nota Técnica Analítica (NTA)', 'Nota Técnica', 'Nota Técnica — Medida Provisória', '  NOTA TÉCNICA'].every(t => Z.ehNotaDaCasa(cab(t))),
  'NTA, Nota Técnica curta e nota de MP da Liderança: reconhecidas pelo cabeçalho');
ok(!['Conferência da NTA', 'Quadro comparativo — PRLP nº 2 x PRLP nº 3', 'Briefing — PL 2366/2026', 'Mini dossiê — Ajuste fiscal', 'Pauta de Plenário'].some(t => Z.ehNotaDaCasa(cab(t) + 'Este relatório confere a nota técnica.')),
  'relatório de conferência, quadro comparativo, briefing, dossiê e pauta NÃO disparam (mesmo citando "nota técnica" no corpo)');
ok(!Z.ehNotaDaCasa('Nota Técnica nº 12/2026\nConsultoria Legislativa da Câmara dos Deputados\n') && !Z.ehNotaDaCasa('PROJETO DE LEI\n(Do senhor Fulano)\n'),
  'nota de outro órgão e inteiro teor de projeto não disparam: esses só com a legenda "zap"');
ok(Z.textoLegivel(NOTA.repeat(3)) && !Z.textoLegivel('\u0001\u0002 !"#$%&\'()*+ 0123 4567 89:; '.repeat(200)) && !Z.textoLegivel('Página 1') && !Z.textoLegivel('xkq zwv brt plm '.repeat(200)),
  'PDF escaneado ou com fonte sem mapa de caracteres é dado como ilegível (o bot avisa em vez de inventar)');

console.log('== 3. o prompt leva as regras da casa ==');
const pr = Z.montarPrompt({ rotulo: 'PEC 26/2026', texto: NOTA });
ok(/SOMENTE a nota técnica/.test(pr) && /NÃO recomende posição de voto/.test(pr) && /NÃO inclua avaliação, opinião ou interpretação de jornal/.test(pr) && /Declaração de parlamentar citada na nota pode entrar/.test(pr),
  'só o que está na nota; sem posição recomendada; sem avaliação de imprensa (declaração de parlamentar pode)');
ok(/UM asterisco de cada lado/.test(pr) && /Não use \*\*, #, tabela, link/.test(pr) && pr.includes(Z.ASSINATURA) && /📌 \*Título curto/.test(pr) && /"• "/.test(pr),
  'formato do WhatsApp: *negrito* com um asterisco, tópicos com "• ", título com 📌 e a assinatura da Assessoria');
ok(/Copie os números exatamente/.test(pr) && /Não arredonde nem faça conta nova/.test(pr) && pr.includes('MATÉRIA: PEC 26/2026') && pr.includes(NOTA), 'números copiados da nota, sem conta nova; a nota vai inteira');
const longa = 'a'.repeat(Z.MAX_FONTE + 5000);
ok(Z.montarPrompt({ rotulo: 'x', texto: longa }).length < Z.MAX_FONTE + 4000, `nota maior que ${Z.MAX_FONTE} caracteres é cortada no prompt`);

console.log('== 4. a saída da IA vira mensagem de WhatsApp ==');
const suja = '```\n## 📌 PEC 26/2026\n**Emendas** cortadas\n- item um\n* item dois\n– item três\n• item quatro   \n\n\n\n__itálico__\nAssessoria Técnica da Liderança do Podemos\n```';
const limpa = Z.limparMensagem(suja);
ok(limpa === `*📌 PEC 26/2026*\n*Emendas* cortadas\n• item um\n• item dois\n• item três\n• item quatro\n\n_itálico_\n\n${Z.ASSINATURA}`,
  'cerca de código, ** , ## e marcadores "-", "*" e "–" são acertados; sobra uma linha em branco entre blocos');
ok(Z.limparMensagem(MSG) === MSG && Z.limparMensagem(MSG.replace(Z.ASSINATURA, '')).endsWith('\n\n' + Z.ASSINATURA) && Z.limparMensagem(MSG + '\n' + Z.ASSINATURA).split(Z.ASSINATURA).length === 2,
  'mensagem já no formato não é mexida; a assinatura entra uma vez só, sempre no fim');
ok(Z.limparMensagem('*Título em negrito*\n• *Prazo:* 30 dias') === `*Título em negrito*\n• *Prazo:* 30 dias\n\n${Z.ASSINATURA}`, 'negrito de um asterisco no começo da linha não é confundido com tópico');
const partes = Z.fatiarPorBlocos(MSG, 150);
ok(partes.length > 1 && partes.every(p => p.length <= 150) && partes.join('\n\n') === MSG && partes.every(p => !/^• /.test(p)),
  'mensagem longa sai em partes cortadas ENTRE blocos: nenhum tema fica partido e nada se perde');
ok(Z.fatiarPorBlocos(MSG).length === 1 && Z.fatiarPorBlocos('').length === 0, 'mensagem que cabe sai inteira');
const blocoGrande = '⚖️ *Bloco*\n' + Array.from({ length: 30 }, (_, i) => `• tópico número ${i + 10} com texto`).join('\n');
const pg = Z.fatiarPorBlocos(blocoGrande, 200);
ok(pg.length > 1 && pg.every(p => p.length <= 200) && pg.join('\n') === blocoGrande, 'um bloco sozinho maior que o limite é partido por linha, sem perder tópico');

console.log('== 5. conferência dos números ==');
ok(Z.numerosFora(MSG, NOTA).length === 0, 'mensagem fiel à nota: nenhum número apontado ("13" casa com "13,0"; "17/12" com "17/12/2026")');
const inventada = MSG.replace('• Orçamento', '• Economia de R$ 91,7 bi até 2031, votação em 12/03/2029\n• Orçamento');
ok(JSON.stringify(Z.numerosFora(inventada, NOTA).sort()) === JSON.stringify(['12/03/2029', '2031', '91,7']), 'número, ano e data que não estão na nota são apontados');
ok(Z.numerosFora('• Faturamento acima de R$ 50 bi; 1.234 municípios; 28 deputados; 2 turnos', NOTA).length === 0,
  '"R$ 50.000.000.000,00" na nota vale "R$ 50 bi" na mensagem; milhar com ponto confere; inteiro de um algarismo não é conferido');
ok(JSON.stringify(Z.numerosFora('• Corte de 35% e R$ 57,6 bi', NOTA)) === JSON.stringify(['35', '57,6']), 'percentual trocado e valor arredondado diferente são apontados');
const NOTA2 = 'Altera a Lei nº 11.445, de 2007. O relator apresentou parecer em 05 de julho de 2023 e outro em 16 de setembro de 2025, com o apensado nº 4.983/2023. Assegura um mínimo mensal de dez metros cúbicos, notificação prévia de 30 dias e prazo de trinta e cinco dias.';
ok(Z.numerosFora('• Lei nº 11.445/2007 · parecer em 05/07/2023 e em 16/09/2025 · PL 4983/2023 · mínimo de 10 m³ · aviso 30 dias antes · prazo de 35 dias', NOTA2).length === 0,
  'o que a nota escreve por extenso vale em algarismos: "dez metros cúbicos" → 10 m³, "05 de julho de 2023" → 05/07/2023, "Lei nº 11.445, de 2007" → 11.445/2007, "nº 4.983/2023" → PL 4983/2023');
ok(JSON.stringify(Z.numerosFora('• parecer em 06/07/2023 · Lei nº 11.445/2009 · mínimo de 15 m³ · PL 4984/2023', NOTA2)) === JSON.stringify(['06/07/2023', '11.445/2009', '15', '4984/2023']),
  '…e data, ano de lei, volume ou número de projeto diferentes dos da nota continuam apontados');
ok(Z.canonico('1.234,50') === '1234.5' && Z.canonico('17,30') === '17.3' && Z.canonico('2027') === '2027', 'os números são comparados pelo valor, não pela grafia');

console.log('== 6. chaves do modo automático, em rodízio ==');
(async () => {
  const chaves = [{ dono: 'Admin', provedor: 'gemini', apiKey: 'A', modelo: 'm1' }, { dono: 'Ana', provedor: 'gemini', apiKey: 'B', modelo: 'm1' }, { dono: 'Rui', provedor: 'openai', apiKey: 'C', modelo: 'm2' }];
  const usadas = [];
  const chamar = async c => { usadas.push(c.apiKey); return MSG; };
  Z.reiniciarRoda();
  const r1 = await Z.gerarComRoda('p', chaves, chamar), r2 = await Z.gerarComRoda('p', chaves, chamar), r3 = await Z.gerarComRoda('p', chaves, chamar), r4 = await Z.gerarComRoda('p', chaves, chamar);
  ok(usadas.join('') === 'ABCA' && r1.dono === 'Admin' && r2.dono === 'Ana' && r3.dono === 'Rui' && r4.dono === 'Admin' && r1.tentativas === 1, 'cada mensagem sai numa chave da roda, a do administrador primeiro');
  Z.reiniciarRoda();
  const vistas = [];
  const falha = async c => { vistas.push(c.apiKey); if (c.apiKey === 'A') throw new Error('HTTP 429'); if (c.apiKey === 'B') return '   '; return MSG; };
  const rf = await Z.gerarComRoda('p', chaves, falha);
  ok(vistas.join('') === 'ABC' && rf.dono === 'Rui' && rf.tentativas === 3, 'chave que falha ou responde vazio passa a vez à seguinte');
  let e1 = null, e2 = null;
  try { await Z.gerarComRoda('p', chaves, async () => { throw new Error('fora do ar'); }); } catch (e) { e1 = e; }
  try { await Z.gerarComRoda('p', [], chamar); } catch (e) { e2 = e; }
  ok(e1 && /nenhuma chave da roda/.test(e1.message) && /Admin: fora do ar/.test(e1.message) && e2 && /sem chave de IA/.test(e2.message), 'todas falhando, ou roda vazia: erro claro, sem mensagem inventada');
  let passou = null;
  await Z.gerarComRoda('p', [chaves[2]], async c => { passou = c; return MSG; });
  ok(passou.provedor === 'openai' && passou.modelo === 'm2' && passou.prompt === 'p', 'a chamada leva o provedor e o modelo da chave da vez');

  console.log('== 7. a nota mais completa da proposição ==');
  const manual = { html: '<p>' + 'NTA da equipe sobre o PL 6155. '.repeat(30) + '</p>', manual: true, geradoEm: '2026-12-08T15:00:00Z', meta: { em: '2026-12-08T15:00:00Z' } };
  const antiga = { ficha: { identificacao: 'PL 6155/2026' }, tese: { sintese: 'NTA da extensão, mais antiga. '.repeat(30) }, geradoEm: '2026-12-01T10:00:00Z' };
  const banco = { 'nota-pl-6155-2026__PL-6155-2026': manual, '07-12-2026__PL-6155-2026': antiga, '07-12-2026__PL-155-2026': { html: '<p>' + 'outra proposição '.repeat(60) + '</p>', geradoEm: '2026-12-09T10:00:00Z' } };
  const dep = (b, analise = null) => ({ fbQuery: async () => Object.fromEntries(Object.keys(b).map(k => [k, true])), fbGet: async p => b[decodeURIComponent(p.replace('/pareceres/', ''))], analise: async () => analise });
  const f1 = await Z.fonteDaProposicao('PL-6155-2026', dep(banco));
  ok(f1 && /NTA da equipe sobre o PL 6155/.test(f1.texto) && /NTA salva no SisPode \(elaborada pela equipe, 08\/12\/2026\)/.test(f1.origem), 'duas NTAs da mesma proposição (a da pauta e a individual): vale a mais recente');
  ok(!/outra proposição/.test(f1.texto), 'o PL 155/2026 não é confundido com o PL 6155/2026');
  const f2 = await Z.fonteDaProposicao('PL-6155-2026', dep({ '07-12-2026__PL-6155-2026': antiga }));
  ok(f2 && /NTA da extensão, mais antiga/.test(f2.texto) && /gerada na extensão, 01\/12\/2026/.test(f2.origem), 'NTA gerada na extensão também serve de fonte');
  const nt = { markdown: '## Resumo\n[[ACOLHIMENTO:ACOLHIDO 4407/2026]] ' + 'Nota técnica do item. [[justify]] '.repeat(20), geradoEm: '2026-12-05T12:00:00Z' };
  const f3 = await Z.fonteDaProposicao('PL-1922-2022', dep(banco, nt));
  ok(f3 && /Nota técnica do item/.test(f3.texto) && !/\[\[/.test(f3.texto) && /nota técnica salva no SisPode \(05\/12\/2026\)/.test(f3.origem), 'sem NTA: vale a nota técnica do item, sem os marcadores do editor');
  ok((await Z.fonteDaProposicao('PL-9-2026', dep(banco))) === null, 'sem NTA e sem nota técnica: não há fonte (o bot avisa e aponta o /analisar e o /avulsa)');
  // 09/12/2026: a nota técnica do PL 6155/2026 foi regerada com o parecer do relator (PRLP nº 2), e a mensagem seguia
  // saindo da NTA, anterior ao parecer. Entre as duas, vale a mais recente.
  const ntDepois = { markdown: '## Pareceres\n' + 'Nota técnica regerada com o PRLP nº 2. '.repeat(20), geradoEm: '2026-12-09T21:15:39.517Z' };
  const f4 = await Z.fonteDaProposicao('PL-6155-2026', dep(banco, ntDepois));
  ok(f4 && f4.tipo === 'nota' && /regerada com o PRLP nº 2/.test(f4.texto) && /nota técnica salva no SisPode \(09\/12, 18:15\), mais recente que a NTA \(08\/12, 12:00\)/.test(f4.origem),
    'NTA e nota técnica na mesma proposição: vale a MAIS RECENTE — a nota regerada com o parecer novo passa à frente da NTA anterior, e a origem diz isso, com a hora');
  const ntAntes = { markdown: ntDepois.markdown, geradoEm: '2026-12-07T10:00:00.000Z' };
  const f5 = await Z.fonteDaProposicao('PL-6155-2026', dep(banco, ntAntes));
  ok(f5 && f5.tipo === 'nta' && /NTA da equipe sobre o PL 6155/.test(f5.texto), 'NTA mais nova que a nota técnica: vale a NTA');
  const f6 = await Z.fonteDaProposicao('PL-6155-2026', dep(banco, { markdown: ntDepois.markdown, editadoEm: '2026-12-09T22:00:00.000Z', geradoEm: '2026-12-01T10:00:00.000Z' }));
  ok(f6 && f6.tipo === 'nota', 'nota técnica EDITADA depois da NTA também passa à frente (conta a data da edição)');
  ok(Z.escolherFonte({ texto: 'x'.repeat(500), quando: 5 }, { texto: 'y'.repeat(300), quando: 0 }) === 'nta' && Z.escolherFonte({ texto: 'x'.repeat(500), quando: 0 }, { texto: 'y'.repeat(300), quando: 9 }) === 'nta'
    && Z.escolherFonte({ texto: 'x'.repeat(500), quando: 7 }, { texto: 'y'.repeat(300), quando: 7 }) === 'nta', 'sem data em uma das duas, ou em empate: vale a NTA');
  ok(Z.escolherFonte({ texto: '', quando: 9 }, { texto: 'y'.repeat(300), quando: 1 }) === 'nota' && Z.escolherFonte({ texto: 'x'.repeat(500), quando: 1 }, { texto: 'curta', quando: 9 }) === 'nta' && Z.escolherFonte(null, null) === null,
    'só uma das duas existe: vale a que existe; nenhuma: sem fonte');
  const semLista = { fbQuery: async () => { throw new Error('fora'); }, fbGet: async () => null, analise: async () => nt };
  ok(/Nota técnica do item/.test((await Z.fonteDaProposicao('PL-1-2026', semLista)).texto), 'lista de NTAs indisponível não impede o uso da nota técnica');

  console.log('== 8. da nota à mensagem ==');
  Z.reiniciarRoda();
  let promptVisto = '';
  const r = await Z.mensagemDeMerito({ rotulo: 'PEC 26/2026', texto: NOTA }, { chaves, chamar: async c => { promptVisto = c.prompt; return '```\n' + MSG.replace(Z.ASSINATURA, '') + '\n```'; } });
  ok(r.mensagem === MSG && r.partes.length === 1 && r.fora.length === 0 && r.dono === 'Admin' && !r.cortada && promptVisto.includes(NOTA) && Z.textoAvisos(r) === '',
    'mensagem fiel: sai limpa, numa parte, sem aviso');
  const rx = await Z.mensagemDeMerito({ rotulo: 'PEC 26/2026', texto: NOTA }, { chaves, chamar: async () => inventada });
  ok(rx.fora.length === 3 && /Confira antes de enviar: estes números não estão na nota: /.test(Z.textoAvisos(rx)) && /91,7/.test(Z.textoAvisos(rx)), 'número de fora da nota: a mensagem sai acompanhada do aviso com a lista');
  const rr = await Z.mensagemDeMerito({ rotulo: 'PL 1922/2022', texto: 'Nota do item, que não repete o próprio número. Tarifa limitada a 5% da renda e aviso de 30 dias.' }, { chaves, chamar: async () => '📌 *PL 1922/2022 — Saneamento*\n• Aviso de 30 dias' });
  ok(rr.fora.length === 0, 'o número da própria matéria (que vem do comando, não do texto da nota) não é apontado como de fora');
  const r1n = await Z.mensagemDeMerito({ rotulo: 'x', texto: NOTA }, { chaves, chamar: async () => MSG + '\n• Prazo de 999 dias' });
  ok(/este número não está na nota: 999\./.test(Z.textoAvisos(r1n)), 'um número só: aviso no singular');
  const rl = await Z.mensagemDeMerito({ rotulo: 'x', texto: NOTA + longa }, { chaves, chamar: async () => MSG });
  ok(rl.cortada && /considerou só o começo/.test(Z.textoAvisos(rl)), 'nota maior do que cabe numa chamada: a mensagem avisa que considerou só o começo');

  console.log('== 9. ligações no bot ==');
  ok(/bot\.command\('zap', ctx => cmdZap\(ctx, ctx\.match\)\)/.test(INDEX) && /\{ command: 'zap',/.test(INDEX) && /'\/zap PL 1234\/2026 — mensagem de WhatsApp sobre o MÉRITO/.test(INDEX), 'comando /zap registrado, no menu e na ajuda');
  ok(/const chaves = revezamento\.chaves\(\);[\s\S]{0,900}ZAP\.mensagemDaProposicao\(\{ chave, rotulo, fonte: \{ texto, tipo, origem \}, regerar, por: nomeDe\(ctx\) \}, \{ chaves \}\)\s*\n\s*: await ZAP\.mensagemDeMerito\(\{ rotulo, texto \}, \{ chaves \}\)/.test(INDEX), 'a mensagem sai nas chaves do revezamento do modo automático (proposição: com a mensagem guardada; PDF: sempre gerada)');
  const grupo = INDEX.slice(INDEX.indexOf('async function pautaPdfNoGrupo'), INDEX.indexOf('const ehPautaReconhecida'));
  ok(/isAutorizado\(ctx\.from\?\.id\)/.test(grupo) && grupo.indexOf('ZAP.ehNotaDaCasa(texto)') > 0 && grupo.indexOf('ZAP.ehNotaDaCasa(texto)') < grupo.indexOf('if (!auto) return;') && grupo.indexOf('if (!auto) return;') < grupo.indexOf('parsearPauta(texto)'),
    'PDF no grupo: a nota técnica é reconhecida antes da rotina de pauta, com o modo automático ligado ou não, e só de usuário autorizado');
  ok(/const pedeZap = LEGENDA_ZAP\.test\(ctx\.message\.caption \|\| ''\)/.test(grupo) && /if \(pedeZap \|\| ZAP\.ehNotaDaCasa\(texto\)\) return zapDoPdf\(ctx, doc, texto\)/.test(grupo), 'qualquer outro PDF só com a legenda "zap"');
  const LEG = /(^|[^\p{L}\d])\/?zap(?![\p{L}\d])/iu;
  ok(/const LEGENDA_ZAP = \/\(\^\|\[\^\\p\{L\}\\d\]\)\\\/\?zap\(\?!\[\\p\{L\}\\d\]\)\/iu;/.test(INDEX) && ['zap', 'ZAP', '/zap', 'faz o zap dessa nota', 'zap, por favor'].every(t => LEG.test(t)) && !['', 'zapata', 'whatszap', 'nota técnica'].some(t => LEG.test(t)),
    'a legenda vale como palavra inteira ("zap", "/zap"), não dentro de outra palavra');
  ok(/const respondido = ctx\.message\.reply_to_message && ctx\.message\.reply_to_message\.document;\s*\n\s*if \(!ref && ehPdfDoc\(respondido\)\) return zapDoPdf\(ctx, respondido\);/.test(INDEX), '/zap em resposta a um PDF usa o arquivo respondido — salvo se o pedido cita a proposição (no grupo, o texto livre responde a uma mensagem do bot, que pode ser o PDF da pauta)');
  ok(/if \(!ZAP\.textoLegivel\(texto\)\) \{\s*\n\s*return ctx\.reply\('Não consegui ler o texto desse PDF/.test(INDEX), 'PDF ilegível: o bot diz que não leu');
  ok(/não tem nota salva no SisPode, e a mensagem sai da nota\. Gere a nota antes: \/analisar/.test(INDEX), 'proposição sem nota: o bot avisa e aponta como gerar');
  ok(/for \(const parte of r\.partes\) await ctx\.reply\(parte\);/.test(INDEX) && /await ctx\.reply\(\[linhaFonte, ZAP\.textoAvisos\(r\)\]\.filter\(Boolean\)\.join\('\\n'\)\)/.test(INDEX) && /: `ℹ️ Fonte: \$\{origem\}\./.test(INDEX), 'a mensagem vai sozinha, pronta para copiar; a fonte e os avisos vão em mensagem à parte');
  const priv = INDEX.slice(INDEX.indexOf("bot.on('message:document'"), INDEX.indexOf("bot.on('message:document'") + 2500);
  ok(/if \(!paraAvulsa && \(LEGENDA_ZAP\.test\(ctx\.message\.caption \|\| ''\) \|\| ZAP\.ehNotaDaCasa\(texto\)\)\) return zapDoPdf\(ctx, doc, texto\);/.test(priv) && priv.indexOf('zapDoPdf') < priv.indexOf('const parsed = parsearPauta(texto)'),
    'no privado: PDF de nota (ou com a legenda) vira mensagem antes de ser tratado como pauta; o PDF do /avulsa segue como era');

  console.log('== 10. pedido em linguagem natural ==');
  const AG = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'agente.js'), 'utf8');
  const pede = ['monta o zap do PL 1922/2022', 'faz a mensagem de WhatsApp do PLP 42 de 2023', 'zap PL 1922/2022', 'gera a msg pro whats do projeto de lei 1922 de 2022',
    'quero o texto para o WhatsApp da PEC 26/2026', 'Zap do PL 4675/2025, por favor', 'resumo pro zap do PL 2427/2026'];
  ok(pede.every(f => { const p = Z.pedidoDeZap(f); return p && p.temRef; }), '"monta o zap do PL 1922/2022", "faz a mensagem de WhatsApp do PLP 42 de 2023", "resumo pro zap do PL…": pedido, com a proposição');
  ok(['faz o zap', 'monta um zap disso', 'preciso da mensagem de whatsapp'].every(f => { const p = Z.pedidoDeZap(f); return p && !p.temRef; }), 'pedido sem proposição ("faz o zap"): é pedido — o bot usa o item da conversa ou pergunta qual');
  ok(!['me chama no zap', 'qual o WhatsApp do líder?', 'manda no whatsapp do deputado a pauta', 'qual a nota do PL 1234/2025?', 'o zap caiu de novo', 'zapata votou?',
    'a mensagem de whatsapp do líder chegou?', 'quem falta votar?', 'PL 1922/2022 teve apensado acolhido?', ''].some(f => Z.pedidoDeZap(f)),
    '"me chama no zap", "qual o WhatsApp do líder?", "o zap caiu de novo" e perguntas comuns sobre proposição NÃO são pedido');
  ok(/if \(ZAP\.pedidoDeZap\(texto\)\) return cmdZap\(ctx, texto\);/.test(INDEX) && INDEX.indexOf('if (ZAP.pedidoDeZap(texto)) return cmdZap(ctx, texto);') < INDEX.indexOf('await conversar({ userId: ctx.from.id, perfil, texto')
    && INDEX.indexOf('if (ZAP.pedidoDeZap(texto)) return cmdZap(ctx, texto);') < INDEX.indexOf("'Entendo linguagem natural, mas para isso preciso da sua chave de IA"),
    'o pedido é atendido pelo código, antes da conversa com a IA — não gasta nem exige a chave de quem pede');
  ok(/- "zap" \{"pergunta":"PL 1234\/2026"\}: montar a MENSAGEM DE WHATSAPP sobre o mérito/.test(AG) && /'nota_avulsa', 'zap', 'exportar', 'ajuda'\]/.test(AG)
    && /case 'zap':\s+return cmdZap\(ctx, String\(decisao\.argumentos\.pergunta \|\| ''\)\);/.test(INDEX), 'frase que o código não reconhece: o agente conhece a ação "zap" e a despacha para a mesma rotina');
  ok(/Em linguagem natural: "monta o zap do PL 1234\/2026" \(no grupo, me mencionando\)/.test(INDEX), 'a ajuda explica o uso em linguagem natural');

  console.log('== 11. a mensagem guardada (a do botão "WhatsApp" do painel) ==');
  // O botão do cartão guarda a mensagem em /mensagens_zap/{chave} com o carimbo da nota. O /zap aproveita.
  const fonteP = { texto: NOTA, tipo: 'nota', origem: 'nota técnica salva no SisPode (08/12/2026)' };
  const carimboP = Z.carimboDaFonte(NOTA);
  const bancoMsg = { '/mensagens_zap/PEC-26-2026': { texto: MSG, carimbo: carimboP, fonte: 'nota', geradoEm: '2026-12-09T13:20:00.000Z', geradoPor: 'Pedro Ribeiro', modelo: 'm1' } };
  const gravadas = [];
  let chamadas = 0;
  const cfgP = { chaves, chamar: async () => { chamadas++; return MSG.replace('Ajuste fiscal', 'Ajuste fiscal (nova)'); },
    fbGet: async p => bancoMsg[p] || null, fbPut: async (p, v) => { gravadas.push(p); bancoMsg[p] = v; return v; } };
  Z.reiniciarRoda();   // a primeira geração deste bloco sai na chave do administrador (modelo m1)
  const g1 = await Z.mensagemDaProposicao({ chave: 'PEC-26-2026', rotulo: 'PEC 26/2026', fonte: fonteP, por: 'Vinicius L' }, cfgP);
  ok(chamadas === 0 && gravadas.length === 0 && g1.mensagem === MSG && g1.partes.length === 1 && g1.guardada && g1.guardada.por === 'Pedro Ribeiro' && g1.guardada.em === '2026-12-09T13:20:00.000Z',
    'há mensagem guardada da MESMA nota: o bot manda essa, sem chamar a IA — o grupo recebe o texto que o analista copiou no painel');
  const g0 = await Z.mensagemDaProposicao({ chave: 'PEC-26-2026', rotulo: 'PEC 26/2026', fonte: fonteP }, { ...cfgP, chaves: [] });
  ok(g0.mensagem === MSG && chamadas === 0, 'a guardada sai mesmo sem chave de IA no revezamento (só a geração depende de chave)');
  const g2 = await Z.mensagemDaProposicao({ chave: 'PEC-26-2026', rotulo: 'PEC 26/2026', fonte: { ...fonteP, texto: NOTA + '\nParágrafo novo, com prazo de 45 dias.' }, por: 'Vinicius L' }, cfgP);
  const regP = bancoMsg['/mensagens_zap/PEC-26-2026'];
  ok(chamadas === 1 && g2.guardada === null && /\(nova\)/.test(g2.mensagem) && gravadas.join() === '/mensagens_zap/PEC-26-2026' && regP.texto === g2.mensagem && regP.carimbo !== carimboP,
    'a nota mudou (carimbo diferente): gera de novo e guarda a nova no lugar da antiga');
  ok(regP.fonte === 'nota' && regP.geradoPor === 'Vinicius L (bot)' && regP.modelo === 'm1' && /^\d{4}-\d{2}-\d{2}T/.test(regP.geradoEm) && regP.origem === fonteP.origem && !('fora' in regP),
    'o registro do bot tem o mesmo formato do registro do painel: mensagem, carimbo, fonte, quem pediu, quando e modelo');
  const g3 = await Z.mensagemDaProposicao({ chave: 'PEC-26-2026', rotulo: 'PEC 26/2026', fonte: { ...fonteP, texto: NOTA + '\nParágrafo novo, com prazo de 45 dias.' }, regerar: true }, cfgP);
  ok(chamadas === 2 && g3.guardada === null && gravadas.length === 2 && bancoMsg['/mensagens_zap/PEC-26-2026'].geradoPor === 'bot', '"regerar": gera outra mesmo havendo guardada da mesma nota');
  const g4 = await Z.mensagemDaProposicao({ chave: 'PL-9-2026', rotulo: 'PL 9/2026', fonte: fonteP }, { ...cfgP, chamar: async () => MSG + '\n• Prazo de 999 dias' });
  ok(g4.fora.join() === '999' && bancoMsg['/mensagens_zap/PL-9-2026'].fora.join() === '999', 'sem mensagem guardada: gera e guarda, com a lista do que conferir');
  const g5 = await Z.mensagemDaProposicao({ chave: 'PL-9-2026', rotulo: 'PL 9/2026', fonte: fonteP }, cfgP);
  ok(g5.guardada && g5.fora.join() === '999' && /este número não está na nota: 999\./.test(Z.textoAvisos(g5)), 'a guardada com número a conferir sai de novo com o aviso');
  const g6 = await Z.mensagemDaProposicao({ chave: 'PL-8-2026', rotulo: 'PL 8/2026', fonte: fonteP }, { ...cfgP, fbGet: async () => { throw new Error('Firebase GET 503'); }, fbPut: async () => { throw new Error('Firebase PUT 503'); } });
  ok(g6.guardada === null && g6.mensagem && /503/.test(g6.naoGuardou), 'banco fora do ar: gera assim mesmo e diz que não conseguiu guardar');
  const semC = INDEX.slice(INDEX.indexOf('async function enviarZap'), INDEX.indexOf('/** O texto de um PDF que está no Telegram'));
  ok(/Mensagem já guardada no SisPode/.test(semC) && /Para gerar outra: \/zap \$\{rotulo\} regerar/.test(semC) && /return enviarZap\(ctx, \{ rotulo, texto: fonte\.texto, origem: fonte\.origem, chave, tipo: fonte\.tipo, regerar \}\);/.test(INDEX),
    'no chat: a linha da fonte diz que a mensagem já estava guardada, por quem e quando, e como gerar outra');
  ok(/return enviarZap\(ctx, \{ rotulo: nome\.replace\(\/\\\.pdf\$\/i, ''\), texto, origem: `PDF /.test(INDEX) && !/zapDoPdf[\s\S]{0,900}chave:/.test(INDEX.slice(INDEX.indexOf('async function zapDoPdf'), INDEX.indexOf('async function cmdZap'))),
    'mensagem tirada de PDF não usa nem grava a guardada (não há chave de proposição)');
  const RG = /(?<![\p{L}])(regerar|regere|gerar\s+de\s+novo|gere\s+de\s+novo|de\s+novo|outra)(?![\p{L}])/iu;
  ok(['PL 1922/2022 regerar', 'monta de novo o zap do PL 1922/2022', 'gera outra do PL 1/2026'].every(x => RG.test(x)) && !['PL 1922/2022', 'monta o zap do PL 1922/2022', 'zap da renovação do PL 1/2026'].some(x => RG.test(x)),
    '"regerar", "de novo" ou "outra" no pedido valem como gerar de novo; pedido comum aproveita a guardada');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
  process.exit(falhas ? 1 : 0);
})();
