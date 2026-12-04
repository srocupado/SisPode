// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Bot: o Word da Nota Técnica de Medida Provisória (bot/src/mp-docx.js).
//
// A nota de MP sai em WORD — é revisada e alterada pela assessoria — no formato da Nota Técnica Analítica:
// frase-síntese, caixas "Prazos", "O que a MP faz" e "Pontos de atenção", objetivos, contexto, uma seção com
// quadro por instrumento, leitura de conjunto e as caixas "Regulamentação" e "Vigência".
//
// O montador foi portado do bot Concierge (nota_docx.py) e tem de dar o MESMO documento: o teste 1 confere o
// corpo contra a impressão digital do que o Concierge gera para a mesma nota (testes/fixtures/mp/nota-1404.json,
// a nota da MP 1.404/2026 aprovada como referência). Mudou o layout de propósito? Leve a mudança para o
// Concierge e atualize as impressões digitais.
// Uso: node testes/bot-mp-docx.test.js
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const { montarDocx, normalizarNota, estruturada, VIGENCIA_PADRAO, ASSINATURA, _teste } = require(path.join(RAIZ, 'bot', 'src', 'mp-docx.js'));
const NOTA = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'mp', 'nota-1404.json'), 'utf8'));
const MP = { numero: '1404', ano: 2026, dataPublicacao: '2026-12-04', edicao: 'Normal', ementa: 'Ementa da MP no Planalto.' };
const CLASSICA = { ementa: 'Ementa.', p1_contexto: 'Primeiro: contexto.', p2_dispositivos: 'Segundo: dispositivos.',
  p3_continuacao: 'Terceiro: continuação.', p4_sintese: 'Quarto: síntese.', p5_fechamento: 'Quinto: fechamento.' };

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const corpo = (mp, nota) => _teste.corpo(_teste.dadosDaMP(mp, nota), nota);
const texto = xml => (xml.match(/<w:t[^>]*>[^<]*<\/w:t>/g) || []).map(t => t.replace(/<[^>]+>/g, '')).join('')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// Cada trecho aparece DEPOIS do anterior (rótulo curto, como "Risco", repete no documento).
function ordem(t, trechos) {
  let pos = 0;
  for (const x of trechos) { const i = t.indexOf(x, pos); if (i < 0) return x; pos = i + x.length; }
  return null;
}
// XML bem formado: toda tag abre e fecha na ordem, e não sobra "<" ou "&" solto no texto.
function bemFormado(xml) {
  const pilha = [];
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<\?xml[^?]*\?>/g;
  let ult = 0, m;
  while ((m = re.exec(xml))) {
    const entre = xml.slice(ult, m.index);
    if (/</.test(entre) || /&(?!(amp|lt|gt|quot|apos);)/.test(entre)) return `texto inválido antes de ${m.index}`;
    ult = re.lastIndex;
    if (!m[2] || m[4]) continue;
    if (m[1]) { if (pilha.pop() !== m[2]) return `</${m[2]}> fora de ordem em ${m.index}`; }
    else pilha.push(m[2]);
  }
  if (xml.slice(ult).trim()) return 'sobra depois da última tag';
  return pilha.length ? `sem fechar: ${pilha.join(',')}` : null;
}
// Leitor de ZIP mínimo (diretório central), para conferir o pacote que o módulo grava.
function abrirZip(buf) {
  const fim = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const n = buf.readUInt16LE(fim + 10);
  let p = buf.readUInt32LE(fim + 16);
  const out = {};
  for (let i = 0; i < n; i++) {
    const metodo = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), tc = buf.readUInt32LE(p + 20), tn = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const nome = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const bruto = buf.slice(ini, ini + tc);
    const dados = metodo === 8 ? zlib.inflateRawSync(bruto) : bruto;
    out[nome] = { dados, crcOk: _teste.crc32(dados) === crc && dados.length === tn };
    p += 46 + nl + el + cl;
  }
  return out;
}
const linhasDe = tblXml => tblXml.split('<w:tr>').slice(1).map(l => texto(l));
// As tabelas de primeiro nível do corpo (as caixas e os quadros), como XML.
function tabelasDoCorpo(xml) {
  const out = [];
  let nivel = 0, ini = 0;
  for (const m of xml.matchAll(/<w:tbl>|<\/w:tbl>/g)) {
    if (m[0] === '<w:tbl>') { if (nivel++ === 0) ini = m.index; }
    else if (--nivel === 0) out.push(xml.slice(ini, m.index + 8));
  }
  return out;
}

console.log('== 1. mesmo documento que o Concierge ==');
ok(sha(corpo({ ...MP, ementa: 'x' }, NOTA)) === 'f7c35f9fac8a4b43a52e3c296a740a06df7e85b87f90774d32cf7c050e864a39',
  'nota estruturada de referência (MP 1.404/2026): corpo idêntico, byte a byte, ao que o Concierge monta');
ok(sha(corpo({ ...MP, ementa: 'x' }, null)) === 'bfdd619480dd90ce06440047963dc8e72eb60d3d3dfbe26f43ca3b831a06d1b2',
  'sem nota: corpo idêntico ao do Concierge');

console.log('\n== 2. a nota estruturada, na ordem do documento de referência ==');
const xml = corpo(MP, NOTA), t = texto(xml);
ok(bemFormado(xml) === null, 'XML bem formado' + (bemFormado(xml) ? ` (${bemFormado(xml)})` : ''));
const falta = ordem(t, [
  'Nota Técnica — Medida Provisória', 'Liderança do Podemos na Câmara dos Deputados',
  'MPV nº 1.404/2026 · publicada no Diário Oficial da União de 04/12/2026', NOTA.ementa, NOTA.sintese,
  'Prazos', 'Eficácia', '04/12/2026 a 14/03/2027', 'prorrogável por mais 60 dias', 'Sobrestamento', '28/02/2027',
  'Emendas', '04/12/2026 a 10/12/2026', 'Infoleg-Autenticador', '23h59min do dia 10/12/2026',
  'O que a MP faz', 'Eixo', 'Dispositivo', 'Conteúdo', 'Crédito', 'art. 2º', 'Renúncia de receita', NOTA.eixos_obs,
  'Pontos de atenção', 'Risco fiscal. ', 'Regulamentação. ',
  'Objetivos da Medida Provisória', 'A Medida Provisória (MP) nº 1.404', 'O próprio texto vincula',
  'Contexto', 'Ato', 'Data', 'Objeto', 'MP nº 1.340', '12 de março de 2026', NOTA.contexto_fecho,
  '1. Financiamento para capital de giro', '  art. 2º', 'Aspecto', 'Onde', 'Regra', 'Risco', '§ 1º', 'Condições financeiras',
  '2. Postergação de tarifas de navegação aérea', 'Primeira etapa', 'O efeito prático é um diferimento',
  '3. Redução do IRRF sobre arrendamento de aeronaves', '  arts. 4º e 5º', 'Revogação',
  'Leitura de conjunto e impacto fiscal', 'Sob o prisma fiscal',
  'Regulamentação de que a MP depende', 'A efetividade das medidas depende de regulamentação infralegal:',
  'resolução do Conselho Monetário Nacional', 'ato normativo da Secretaria Especial da Receita Federal',
  'Vigência', NOTA.vigencia, ASSINATURA]);
ok(falta === null, 'título, ementa, síntese, as cinco caixas e as seções, na ordem' + (falta ? ` — faltou ou saiu fora de ordem: "${falta}"` : ''));
ok(t.trim().endsWith(ASSINATURA) && xml.endsWith('</w:sectPr>') && (xml.match(/<w:sectPr>/g) || []).length === 1, 'termina na assinatura e na seção de página');
ok(xml.includes('r:embed="rIdLogo"'), 'o logo do Podemos vai no topo da 1ª página');

console.log('\n== 3. caixas que continuam na página seguinte ==');
// Nota real da MP 1.404 no Concierge (04/12/2026): 1ª e 2ª páginas com uma caixa cada e meia página em branco,
// porque cada caixa era uma célula indivisível. A caixa agora é uma tabela com uma linha por item.
const tabs = tabelasDoCorpo(xml);
const achar = ini => tabs.find(x => linhasDe(x)[0].startsWith(ini));
const eixos = achar('O que a MP faz'), pontos = achar('Pontos de atenção'), regul = achar('Regulamentação de que');
ok(linhasDe(pontos).length === NOTA.pontos_atencao.length && linhasDe(pontos)[0].startsWith('Pontos de atenção•Risco fiscal. ') && linhasDe(pontos)[1].startsWith('•Orçamento de 2027. '),
  '"Pontos de atenção": uma linha por ponto; o título vai na linha do 1º (não fica sozinho no pé da página)');
ok(linhasDe(regul).length === NOTA.regulamentacao.length && /infralegal:•resolução do Conselho/.test(linhasDe(regul)[0]), '"Regulamentação": uma linha por item');
ok(linhasDe(eixos).length === NOTA.eixos.length + 3 && linhasDe(eixos)[0] === 'O que a MP faz' && linhasDe(eixos)[1] === 'EixoDispositivoConteúdo' &&
   linhasDe(eixos)[2].startsWith('Créditoart. 2º') && linhasDe(eixos).at(-1) === NOTA.eixos_obs,
  '"O que a MP faz": caixa e quadro numa tabela só — título, cabeçalho, uma linha por eixo e o fecho');
ok(![eixos, pontos, regul].some(x => x.slice(7).includes('<w:tbl>')), 'nenhuma dessas caixas tem tabela dentro de célula');
const presas = eixos.split('<w:tr>').slice(1).map(l => l.includes('<w:keepNext/>'));
ok(JSON.stringify(presas) === JSON.stringify([true, true, false, false, true, false]), 'título → cabeçalho → 1ª linha, e última linha → fecho, não se separam');
ok((xml.match(/<w:tr>/g) || []).length === (xml.match(/<w:cantSplit\/>/g) || []).length, 'toda linha de tabela é indivisível: a quebra de página é sempre ENTRE linhas');
ok(!pontos.includes('<w:keepNext/>') && !regul.includes('<w:keepNext/>'), 'sem "manter com o próximo" nessas caixas (prenderia a caixa inteira)');

console.log('\n== 4. nota clássica, nota curta e nota nenhuma ==');
const tc = texto(corpo({ ...MP, edicao: 'Extra' }, CLASSICA));
ok(ordem(tc, ['Nota Técnica — Medida Provisória', 'Prazos', 'Infoleg-Autenticador',
  'A Edição Extra do Diário Oficial da União de 4 de dezembro de 2026 publicou a Medida Provisória nº 1.404/2026, que “Ementa.”.',
  'Objetivos da Medida Provisória', ...Object.values(CLASSICA).slice(1), 'Vigência', VIGENCIA_PADRAO, ASSINATURA]) === null &&
  !tc.includes('O que a MP faz') && !tc.includes('Pontos de atenção'), 'clássica: mesmo visual, os cinco parágrafos em texto corrido, sem as caixas de conteúdo');
const np = x => (x.match(/<w:p>/g) || []).length;
const curta = { ementa: CLASSICA.ementa, p1_contexto: CLASSICA.p1_contexto, p2_dispositivos: CLASSICA.p2_dispositivos };
ok(np(corpo(MP, CLASSICA)) - np(corpo(MP, curta)) === 3, 'MP curta: os parágrafos vazios não saem (não empurram a "Vigência" para outra página)');
const ts = texto(corpo(MP, null));
ok(ts.includes('Prazos') && ts.includes(MP.ementa) && ts.trim().endsWith(ASSINATURA) && bemFormado(corpo(MP, null)) === null, 'sem nota: prazos, ementa da MP e assinatura — documento válido');
ok(texto(corpo({ ...MP, numero: '1412', ano: 2027, dataPublicacao: '2027-01-04' }, NOTA)).includes('MPV nº 1.412/2027 · publicada no Diário Oficial da União de 04/01/2027'),
  'número, ano e data vêm da MP');

console.log('\n== 5. resposta malformada do modelo não derruba o documento ==');
const torta = { ementa: null, sintese: 42, eixos: 'Crédito: art. 2º', pontos_atencao: [null, 'solto', { titulo: 'Risco', texto: null }, { texto: 'Sem título.' }],
  p1_contexto: ['lista'], contexto_atos: { ato: 'x' }, secoes: ['solto', { titulo: 'Seção válida', quadro: 'não é lista' }, { quadro: [{ aspecto: 'Só aspecto' }, 7, {}] }, {}],
  regulamentacao: 'ato da Receita\n\nato do CMN', vigencia: { x: 1 } };
const tt = texto(corpo(MP, torta));
ok(bemFormado(corpo(MP, torta)) === null && ordem(tt, ['Pontos de atenção', 'Risco. ', 'Sem título.', '1. Seção válida', '2. Dispositivos', 'Só aspecto', 'ato da Receita', 'ato do CMN', VIGENCIA_PADRAO, ASSINATURA]) === null &&
   tt.includes(MP.ementa), 'tipo trocado, item solto e campo faltando: o que não serve some, o resto sai');
ok([null, 'texto', 3, [], [1, 2], { secoes: 5 }, { eixos: [[]] }].every(x => texto(corpo(MP, x)).includes(ASSINATURA)), 'qualquer lixo no lugar da nota: sai a nota-base');
ok(estruturada(NOTA) && !estruturada(CLASSICA) && !estruturada(null) && !estruturada({ secoes: [{}] }) && estruturada({ secoes: [{ titulo: 'x' }] }) &&
   normalizarNota({ regulamentacao: 'a\n\nb' }).regulamentacao.length === 2, '"estruturada" = tem seção, eixo ou ponto de atenção aproveitável');
const ruim = 'Alíquota < 3% & "termo" > mínimo.\u0007';
const xr = corpo(MP, { ...NOTA, sintese: ruim, eixos: [{ eixo: 'A & B', dispositivo: '<art>', conteudo: ruim }], regulamentacao: [ruim] });
ok(bemFormado(xr) === null && (xr.match(/Alíquota &lt; 3% &amp; "termo" &gt; mínimo\./g) || []).length === 3 && xr.includes('A &amp; B') && !xr.includes('\u0007'),
  'texto com <, & e caractere de controle é escapado/limpo (o Word recusaria o arquivo)');

console.log('\n== 6. o arquivo .docx ==');
const docx = montarDocx(MP, NOTA);
const z = abrirZip(docx);
ok(docx.slice(0, 2).toString() === 'PK' && Object.keys(z)[0] === '[Content_Types].xml' && Object.values(z).every(p => p.crcOk),
  'ZIP válido: [Content_Types].xml primeiro, todas as partes conferem (CRC e tamanho)');
ok(['_rels/.rels', 'word/document.xml', 'word/_rels/document.xml.rels', 'word/styles.xml', 'word/settings.xml', 'word/header1.xml', 'word/footer1.xml', 'word/media/logo.png']
  .every(n => z[n]), 'as partes do pacote: documento, estilos, configurações, cabeçalho, rodapé e o logo');
const doc = z['word/document.xml'].dados.toString('utf8'), rels = z['word/_rels/document.xml.rels'].dados.toString('utf8');
ok(Object.entries(z).filter(([n]) => /\.(xml|rels)$/.test(n)).every(([, p]) => bemFormado(p.dados.toString('utf8')) === null), 'todas as partes XML bem formadas');
ok([...doc.matchAll(/r:(?:id|embed)="([^"]+)"/g)].every(m => rels.includes(`Id="${m[1]}"`)), 'toda referência do documento (cabeçalho, rodapé, logo) existe nas relações');
ok(z['word/media/logo.png'].dados.equals(fs.readFileSync(path.join(RAIZ, 'icons', 'podemos-logo.png'))), 'o logo é o icons/podemos-logo.png do SisPode');
ok(z['word/footer1.xml'].dados.toString().includes(' PAGE ') && !z['word/header1.xml'].dados.toString().includes('<w:drawing>'), 'rodapé com o número da página; cabeçalho de página vazio');
ok(montarDocx(MP, NOTA).equals(docx), 'mesma nota, mesmo arquivo (sem data variável no ZIP)');
const zs = abrirZip(montarDocx(MP, NOTA, { logo: path.join(__dirname, 'nao-existe.png') }));
const docS = zs['word/document.xml'].dados.toString('utf8');
ok(!zs['word/media/logo.png'] && !docS.includes('<w:drawing>') && !docS.includes('rIdLogo') && !zs['word/_rels/document.xml.rels'].dados.toString().includes('rIdLogo') &&
   texto(docS).includes('Nota Técnica — Medida Provisória') && bemFormado(docS) === null,
  'bot instalado sem a pasta da extensão (sem o arquivo do logo): a nota sai sem o logo, em vez de não sair');
let erro = null;
const semRede = montarDocx(MP, { secoes: [{ titulo: 'x', get abertura() { throw new Error('falha simulada'); } }] }, { aoErro: e => { erro = e; } });
ok(erro && /falha simulada/.test(erro.message) && texto(abrirZip(semRede)['word/document.xml'].dados.toString('utf8')).includes('Prazos'),
  'erro no montador não deixa a MP sem documento: sai a nota-base e o erro é entregue a quem chamou');

console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
