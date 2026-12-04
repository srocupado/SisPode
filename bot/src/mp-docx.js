// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// O .docx da Nota Técnica de Medida Provisória, no formato da Nota Técnica
// Analítica da Liderança. Portado do bot Concierge (nota_docx.py).
//
// Sai em WORD de propósito: a nota é revisada e alterada pela assessoria antes
// de seguir. O arquivo é montado direto em WordprocessingML (sem biblioteca):
// este módulo escreve o corpo e as poucas partes fixas do pacote e fecha o ZIP.
//
// Duas formas de nota chegam aqui:
//  - ESTRUTURADA (a que a IA entrega): frase-síntese, "O que a MP faz",
//    "Pontos de atenção", objetivos, contexto, uma seção com quadro por
//    instrumento, leitura de conjunto, regulamentação e vigência;
//  - CLÁSSICA (ementa + cinco parágrafos, ou nota nenhuma): sai no mesmo
//    visual, em texto corrido — é a rede para quando a estruturada não sai.
//
// Módulo puro (sem rede, sem Telegram): recebe textos e devolve o arquivo.
// Todo texto que entra passa por `esc`.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { prazos, br, dataExtenso, numFmt } = require('./mp');

const FONTE = 'Segoe UI';
const VERDE_ESC = '003C1F', VERDE = '00A859', AZUL = '0A4A7A', CINZA = '6B7280', TEXTO = '1A1A1A';
const BORDA_QUADRO = 'C8D0D8', FUNDO_CAB = 'EEF3F8', FUNDO_CAIXA = 'F4F8FC';
const LARG = 11906 - 2 * 850;      // largura útil: A4 com margens laterais de 15 mm
const PAD = 170;                   // recuo interno das caixas
const INT = LARG - 2 * PAD;        // largura útil dentro de uma caixa
const LINHA = 348;                 // entrelinha de 1,45, a da NTA
const RESPIRO = 110;               // entre a borda da caixa e o conteúdo, em cima e embaixo

const VIGENCIA_PADRAO = 'A Medida Provisória entra em vigor na data de sua publicação.';
const ASSINATURA = 'Documento produzido pela Assessoria Técnica da Liderança do Podemos na Câmara dos Deputados';
const LOGO = path.join(__dirname, '..', '..', 'icons', 'podemos-logo.png');

const SECT =
  '<w:sectPr><w:headerReference w:type="default" r:id="rIdCab"/>' +
  '<w:footerReference w:type="default" r:id="rIdRod"/>' +
  '<w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="794" w:right="850" w:bottom="964" w:left="850" w:header="340" w:footer="400" w:gutter="0"/>' +
  '<w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr>';

// ---------- peças de WordprocessingML ----------

// Caracteres de controle não são XML válido: o Word recusa o arquivo inteiro.
const esc = s => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const fontes = `<w:rFonts w:ascii="${FONTE}" w:hAnsi="${FONTE}" w:cs="${FONTE}"/>`;

/** Um trecho de texto. `sz` em meios-pontos (22 = 11 pt). */
function r(texto, { sz = 22, b = false, i = false, cor = TEXTO, caps = false, esp = 0 } = {}) {
  let pr = fontes;
  if (b) pr += '<w:b/><w:bCs/>';
  if (i) pr += '<w:i/><w:iCs/>';
  if (caps) pr += '<w:caps/>';
  pr += `<w:color w:val="${cor}"/>`;
  if (esp) pr += `<w:spacing w:val="${esp}"/>`;
  pr += `<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`;
  return `<w:r><w:rPr>${pr}</w:rPr><w:t xml:space="preserve">${esc(texto)}</w:t></w:r>`;
}

/**
 * Um parágrafo. `recuo`: item de lista (marcador pendurado, em twips).
 * `segue`: não se separa do parágrafo seguinte (em tabela: a linha não se
 * separa da linha seguinte). `szMarca`: parágrafo vazio — o tamanho da marca
 * define a altura da linha.
 */
function p(runs = '', { jc = 'both', antes = 0, depois = 120, linha = 0, borda = null, segue = false, szMarca = 0, recuo = 0 } = {}) {
  let pr = '';
  if (segue) pr += '<w:keepNext/>';
  if (borda) {
    const [lado, tam, cor, espaco] = borda;
    pr += `<w:pBdr><w:${lado} w:val="single" w:sz="${tam}" w:space="${espaco}" w:color="${cor}"/></w:pBdr>`;
  }
  if (recuo) pr += `<w:tabs><w:tab w:val="left" w:pos="${recuo}"/></w:tabs>`;
  pr += `<w:spacing w:before="${antes}" w:after="${depois}"` + (linha ? ` w:line="${linha}" w:lineRule="auto"/>` : '/>');
  if (recuo) pr += `<w:ind w:left="${recuo}" w:hanging="${recuo}"/>`;
  pr += `<w:jc w:val="${jc}"/>`;
  if (szMarca) pr += `<w:rPr>${fontes}<w:sz w:val="${szMarca}"/><w:szCs w:val="${szMarca}"/></w:rPr>`;
  return `<w:p><w:pPr>${pr}</w:pPr>${runs}</w:p>`;
}

const bordas = (cor, tam, lados = ['top', 'left', 'bottom', 'right']) =>
  lados.map(l => `<w:${l} w:val="single" w:sz="${tam}" w:space="0" w:color="${cor}"/>`).join('');
const SEM_BORDA = ['top', 'left', 'bottom', 'right'].map(l => `<w:${l} w:val="nil"/>`).join('');
const FIM_DE_CELULA = p('', { depois: 0, szMarca: 2 });   // o Word exige parágrafo depois de tabela dentro de célula
const ESPACO = p('', { depois: 0, szMarca: 12 });         // respiro entre blocos (duas tabelas seguidas se fundiriam)

/** `moldura`: cor da borda de 1,5 pt em volta da tabela (sem linhas internas). */
function tbl(larguras, linhasXml, [t, e, b, d], moldura = '') {
  const soma = larguras.reduce((a, w) => a + w, 0);
  const borda = moldura
    ? `<w:tblBorders>${bordas(moldura, 12)}<w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>` : '';
  return `<w:tbl><w:tblPr><w:tblW w:w="${soma}" w:type="dxa"/>${borda}<w:tblLayout w:type="fixed"/><w:tblCellMar>` +
    `<w:top w:w="${t}" w:type="dxa"/><w:left w:w="${e}" w:type="dxa"/>` +
    `<w:bottom w:w="${b}" w:type="dxa"/><w:right w:w="${d}" w:type="dxa"/></w:tblCellMar>` +
    '<w:tblLook w:val="0000" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>' +
    `<w:tblGrid>${larguras.map(w => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${linhasXml}</w:tbl>`;
}

const tc = (largura, conteudo, props = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="${largura}" w:type="dxa"/>${props}</w:tcPr>${conteudo}</w:tc>`;
const mar = (t, e, b, d) =>
  `<w:tcMar><w:top w:w="${t}" w:type="dxa"/><w:left w:w="${e}" w:type="dxa"/>` +
  `<w:bottom w:w="${b}" w:type="dxa"/><w:right w:w="${d}" w:type="dxa"/></w:tcMar>`;
/** Uma linha de tabela que não se parte no meio entre duas páginas. */
const linhaTr = (celulasXml, cabecalho = false) =>
  `<w:tr><w:trPr><w:cantSplit/>${cabecalho ? '<w:tblHeader/>' : ''}</w:trPr>${celulasXml}</w:tr>`;

/** Tabela de UMA linha, que não se divide entre páginas (molduras, cartões).
 *  `celulas`: [[conteudo, props], …]. */
const tabela = (larguras, celulas, margens = [0, 0, 0, 0]) =>
  tbl(larguras, linhaTr(larguras.map((w, k) => tc(w, celulas[k][0], celulas[k][1])).join('')), margens);

const BORDA_DADO = `<w:tcBorders>${bordas(BORDA_QUADRO, 6)}</w:tcBorders>`;
const MAR_DADO = [60, 100, 60, 100];
const sombra = cor => `<w:shd w:val="clear" w:color="auto" w:fill="${cor}"/>`;

function celulasDoQuadro(larguras, textos, cabecalho, segue = false) {
  return larguras.map((w, n) => tc(w,
    p(r(textos[n] ?? '', { sz: 20, b: cabecalho || n === 0 }), { jc: 'left', depois: 0, linha: 300, segue }),
    BORDA_DADO + sombra(cabecalho ? FUNDO_CAB : 'FFFFFF'))).join('');
}

/** Quadro de dados da NTA: cabeçalho azul-claro (repetido se o quadro passar
 *  de página), 1ª coluna em negrito, linha que não se parte no meio. */
function quadro(larguras, cabecalho, linhas) {
  return tbl(larguras,
    linhaTr(celulasDoQuadro(larguras, cabecalho, true), true) +
    linhas.map(l => linhaTr(celulasDoQuadro(larguras, l, false))).join(''), MAR_DADO);
}

// Caixas azuis da NTA. São tabelas de VÁRIAS linhas (uma por bloco/item), cada
// linha indivisível: quando a caixa não cabe no resto da página, ela CONTINUA
// na página seguinte, quebrando entre um item e outro. Caixa inteira numa
// célula indivisível pulava toda para a página seguinte e deixava meia página
// em branco (nota da MP 1.404/2026 no Concierge: 1ª e 2ª páginas com uma caixa
// cada). O título vai na MESMA linha do 1º bloco, para não ficar sozinho no pé
// da página.
const tituloDeCaixa = (titulo, segue = false) =>
  p(r(titulo, { sz: 22, b: true, cor: AZUL, caps: true, esp: 6 }), { jc: 'left', depois: 60, segue });

/** Caixa azul: borda de 1,5 pt, fundo azul-claro e título em maiúsculas.
 *  `blocos`: cada um é uma linha da caixa; a caixa pode quebrar ENTRE blocos.
 *  Um bloco só = caixa indivisível. */
function caixa(titulo, blocos) {
  blocos = typeof blocos === 'string' ? [blocos] : (blocos.length ? [...blocos] : ['']);
  blocos[0] = tituloDeCaixa(titulo) + blocos[0];
  const ultimo = blocos.length - 1;
  return tbl([LARG], blocos.map((b, k) => linhaTr(tc(LARG, b,
    sombra(FUNDO_CAIXA) + mar(k === 0 ? RESPIRO : 0, PAD, k === ultimo ? RESPIRO : 0, PAD)))).join(''),
  [0, PAD, 0, PAD], AZUL);
}

/**
 * Caixa azul cujo conteúdo é um quadro de dados ("O que a MP faz"). Caixa e
 * quadro são UMA tabela só: colunas de respiro nas laterais e, no meio, as do
 * quadro — assim cada linha do quadro é uma linha comum de tabela e a caixa
 * quebra de página entre linhas. (Quadro DENTRO de uma célula da caixa não
 * quebra bem: ou a caixa pula inteira de página, ou o conteúdo é cortado.)
 * Título e cabeçalho levam "manter com o próximo": em tabela, a marca prende a
 * linha à seguinte. `larguras` somam INT.
 */
function caixaComQuadro(titulo, larguras, cabecalho, linhas, obs = '') {
  const cols = [PAD, ...larguras, PAD];
  const vazio = p('', { depois: 0, szMarca: 2 });
  const lado = tc(PAD, vazio, sombra(FUNDO_CAIXA) + mar(0, 0, 0, 0));
  const inteira = `<w:gridSpan w:val="${cols.length}"/>` + sombra(FUNDO_CAIXA);
  const fecho = paragrafosDe(obs).map(t => p(r(t), { depois: 0, linha: LINHA })).join('');
  let xml = linhaTr(tc(LARG, tituloDeCaixa(titulo, true), inteira + mar(RESPIRO, PAD, 0, PAD)));
  xml += linhaTr(lado + celulasDoQuadro(larguras, cabecalho, true, true) + lado);
  // a observação de fecho não fica sozinha na página seguinte: a última linha vai com ela
  xml += linhas.map((l, k) =>
    linhaTr(lado + celulasDoQuadro(larguras, l, false, !!fecho && k === linhas.length - 1) + lado)).join('');
  xml += linhaTr(tc(LARG, fecho || vazio, inteira + mar(fecho ? 80 : 0, PAD, RESPIRO, PAD)));
  return tbl(cols, xml, MAR_DADO, AZUL);
}

function tituloSecao(texto, dispositivos = '') {
  let runs = r(texto, { sz: 26, b: true, cor: VERDE_ESC });
  if (dispositivos) runs += r('  ' + dispositivos, { sz: 18, cor: CINZA });
  return p(runs, { jc: 'left', antes: 280, depois: 100, borda: ['bottom', 4, 'CCCCCC', 3], segue: true });
}

/** Um campo de texto em parágrafos (a IA separa com linha em branco). */
const paragrafosDe = texto => String(texto || '').split(/\s*\n\s*/).map(t => t.trim()).filter(Boolean);
const paragrafos = texto => paragrafosDe(texto).map(t => p(r(t), { depois: 120, linha: LINHA })).join('');

/** Item de lista com marcador pendurado (sem depender de numeração do Word). */
function item(runs, depois = 60) {
  const marcador = `<w:r><w:rPr>${fontes}<w:color w:val="${TEXTO}"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t>•</w:t><w:tab/></w:r>`;
  return p(marcador + runs, { depois, linha: LINHA, recuo: 300 });
}

// ---------- nota: forma canônica ----------

const s = v => (typeof v === 'string' ? v.trim() : '');

function lista(v, campos) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const d = Object.fromEntries(campos.map(c => [c, s(x[c])]));
    if (Object.values(d).some(Boolean)) out.push(d);
  }
  return out;
}

/**
 * A nota como o montador espera: todo campo presente e do tipo certo.
 * Resposta de modelo é dado não confiável — campo faltando, lista que veio
 * texto, item solto. Nada disso pode derrubar o documento: o que não serve
 * vira vazio e o bloco correspondente simplesmente não sai.
 */
function normalizarNota(nota) {
  const n = nota && typeof nota === 'object' && !Array.isArray(nota) ? nota : {};
  const secoes = [];
  for (const sec0 of Array.isArray(n.secoes) ? n.secoes : []) {
    if (!sec0 || typeof sec0 !== 'object' || Array.isArray(sec0)) continue;
    const sec = Object.fromEntries(['titulo', 'dispositivos', 'abertura', 'fecho'].map(c => [c, s(sec0[c])]));
    sec.quadro = lista(sec0.quadro, ['aspecto', 'onde', 'regra']);
    if (sec.titulo || sec.abertura || sec.quadro.length) secoes.push(sec);
  }
  let reg = n.regulamentacao;
  if (typeof reg === 'string') reg = paragrafosDe(reg);
  const out = Object.fromEntries([
    'ementa', 'sintese', 'p1_contexto', 'eixos_obs', 'contexto', 'contexto_fecho', 'leitura', 'vigencia',
    'p2_dispositivos', 'p3_continuacao', 'p4_sintese', 'p5_fechamento'].map(c => [c, s(n[c])]));
  out.eixos = lista(n.eixos, ['eixo', 'dispositivo', 'conteudo']);
  out.pontos_atencao = lista(n.pontos_atencao, ['titulo', 'texto']);
  out.contexto_atos = lista(n.contexto_atos, ['ato', 'data', 'objeto']);
  out.secoes = secoes;
  out.regulamentacao = Array.isArray(reg) ? reg.map(s).filter(Boolean) : [];
  return out;
}

/** A nota veio no formato novo? */
function estruturada(nota) {
  const n = normalizarNota(nota);
  return !!(n.secoes.length || n.eixos.length || n.pontos_atencao.length);
}

// ---------- blocos da nota ----------

function logo() {
  const cx = 104 * 9525, cy = 47 * 9525;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    '<wp:docPr id="1" name="Logo Podemos" descr="Podemos"/><wp:cNvGraphicFramePr>' +
    '<a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>' +
    '</wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr>' +
    '<pic:cNvPr id="1" name="podemos-logo.png"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>' +
    '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
}

function abertura(d, comLogo = true) {
  const centro = '<w:vAlign w:val="center"/>';
  const lado = 1760;
  const topo = tabela([lado, LARG - 2 * lado, lado], [
    [p('', { depois: 0 }), centro],
    [p(r('Nota Técnica — Medida Provisória', { sz: 32, b: true, cor: VERDE_ESC }), { jc: 'center', depois: 20 }) +
     p(r('Liderança do Podemos na Câmara dos Deputados', { sz: 20, cor: VERDE_ESC }), { jc: 'center', depois: 0 }), centro],
    [p(comLogo ? logo() : '', { jc: 'right', depois: 0 }), centro],
  ]);
  const regua = p('', { depois: 100, borda: ['bottom', 16, VERDE, 4], szMarca: 4 });
  const meta = p(r(`MPV nº ${d.num}/${d.ano} · publicada no Diário Oficial da União de ${d.dataPub}`,
    { sz: 18, i: true, cor: CINZA }), { jc: 'center', depois: 120 });
  const ementa = p(r(d.ementa, { sz: 19, cor: '444444' }), { jc: 'center', depois: 160, linha: 276 });
  return topo + regua + meta + ementa;
}

function caixaPrazos(d) {
  const cartao = (rotulo, valor, obs = '') => [
    p(r(rotulo, { sz: 17, b: true, cor: CINZA, caps: true, esp: 6 }), { jc: 'left', depois: 10 }) +
    p(r(valor, { sz: 22, b: true, cor: VERDE_ESC }), { jc: 'left', depois: obs ? 10 : 0 }) +
    (obs ? p(r(obs, { sz: 18, cor: '555555' }), { jc: 'left', depois: 0 }) : ''),
    `<w:tcBorders>${bordas(BORDA_QUADRO, 6)}</w:tcBorders>` + sombra('FFFFFF')];
  const vao = 120;
  const larg = Math.floor((INT - 2 * vao) / 3);
  const vazio = [p('', { depois: 0, szMarca: 2 }), `<w:tcBorders>${SEM_BORDA}</w:tcBorders>`];
  const cartoes = tabela([larg, vao, larg, vao, INT - 2 * larg - 2 * vao], [
    cartao('Eficácia', d.eficaciaRange, 'prorrogável por mais 60 dias'), vazio,
    cartao('Sobrestamento', d.sobrestamento), vazio,
    cartao('Emendas', d.emendasRange),
  ], [70, 110, 70, 110]);
  const verm = { sz: 21, cor: '5C120E' };
  const alerta = tabela([INT], [[
    p(r('Atenção! ', { ...verm, b: true }) +
      r('As emendas deverão ser enviadas pelo Infoleg-Autenticador até ', verm) +
      r(`23h59min do dia ${d.emendasFim}`, { ...verm, b: true }) + r('.', verm), { jc: 'left', depois: 0 }),
    `<w:tcBorders>${bordas('8A1C16', 12)}</w:tcBorders>` + sombra('FDF3F2')]], [90, 150, 90, 150]);
  return caixa('Prazos', cartoes + p('', { depois: 0, szMarca: 10 }) + alerta + FIM_DE_CELULA);
}

/** Caixa "Vigência" + assinatura, numa moldura sem borda que não se divide
 *  entre páginas (sem ela, a assinatura podia ficar sozinha na página seguinte). */
function fecho(vigencia) {
  const textos = paragrafosDe(vigencia);
  const cx = caixa('Vigência', (textos.length ? textos : [VIGENCIA_PADRAO])
    .map(t => p(r(t), { depois: 0, linha: LINHA })).join(''));
  const assinatura = p(r(ASSINATURA, { sz: 17, cor: '9CA3AF' }),
    { jc: 'center', antes: 360, depois: 0, borda: ['top', 4, 'E5E7EB', 8] });
  return tabela([LARG], [[cx + assinatura, `<w:tcBorders>${SEM_BORDA}</w:tcBorders>`]]);
}

/** Texto corrido: intro + "Objetivos" + os parágrafos que tiverem texto. */
function corpoClassico(d, n) {
  const intro = p(r(`${d.intro}“${d.ementa}”.`), { antes: 60, depois: 120, linha: LINHA });
  const textos = [n.p1_contexto || d.ementa, n.p2_dispositivos, n.p3_continuacao, n.p4_sintese, n.p5_fechamento,
    // nota que veio pela metade no formato novo: o que houver de texto corrido entra
    n.contexto, n.contexto_fecho, n.leitura];
  return intro + tituloSecao('Objetivos da Medida Provisória') + textos.filter(Boolean).map(paragrafos).join('');
}

function caixasDeAbertura(n) {
  let x = '';
  if (n.eixos.length) {
    const l1 = Math.floor(INT * 0.21), l2 = Math.floor(INT * 0.14);
    x += ESPACO + caixaComQuadro('O que a MP faz', [l1, l2, INT - l1 - l2], ['Eixo', 'Dispositivo', 'Conteúdo'],
      n.eixos.map(e => [e.eixo, e.dispositivo, e.conteudo]), n.eixos_obs);
  }
  if (n.pontos_atencao.length) {
    const ult = n.pontos_atencao.length - 1;
    x += ESPACO + caixa('Pontos de atenção', n.pontos_atencao.map((pt, k) => item(
      (pt.titulo ? r(pt.titulo.replace(/[.:\s]+$/, '') + '. ', { b: true }) : '') + r(pt.texto), k === ult ? 0 : 60)));
  }
  return x;
}

function secoesDaNota(n) {
  let x = '';
  if (n.p1_contexto) x += tituloSecao('Objetivos da Medida Provisória') + paragrafos(n.p1_contexto);
  if (n.contexto || n.contexto_atos.length || n.contexto_fecho) {
    x += tituloSecao('Contexto') + paragrafos(n.contexto);
    if (n.contexto_atos.length) {
      const l1 = Math.floor(LARG * 0.17), l2 = Math.floor(LARG * 0.21);
      x += quadro([l1, l2, LARG - l1 - l2], ['Ato', 'Data', 'Objeto'], n.contexto_atos.map(a => [a.ato, a.data, a.objeto]));
      x += p('', { depois: 0, szMarca: 12 });
    }
    x += paragrafos(n.contexto_fecho);
  }
  n.secoes.forEach((sec, k) => {
    x += tituloSecao(`${k + 1}. ${sec.titulo || 'Dispositivos'}`, sec.dispositivos) + paragrafos(sec.abertura);
    if (sec.quadro.length) {
      const l1 = Math.floor(LARG * 0.22), l2 = Math.floor(LARG * 0.11);
      x += quadro([l1, l2, LARG - l1 - l2], ['Aspecto', 'Onde', 'Regra'], sec.quadro.map(q => [q.aspecto, q.onde, q.regra]));
      x += p('', { depois: 0, szMarca: 12 });
    }
    x += paragrafos(sec.fecho);
  });
  // nota estruturada que ainda trouxe parágrafos do formato antigo: não se perde texto
  if (!n.secoes.length) x += [n.p2_dispositivos, n.p3_continuacao].filter(Boolean).map(paragrafos).join('');
  const leitura = [n.leitura, n.p4_sintese, n.p5_fechamento].filter(Boolean);
  if (leitura.length) x += tituloSecao('Leitura de conjunto e impacto fiscal') + leitura.map(paragrafos).join('');
  if (n.regulamentacao.length) {
    const ult = n.regulamentacao.length - 1;
    const itens = n.regulamentacao.map((t, k) => item(r(t), k === ult ? 0 : 60));
    const abre = p(r('A efetividade das medidas depende de regulamentação infralegal:'), { depois: 60, linha: LINHA });
    x += ESPACO + caixa('Regulamentação de que a MP depende', [abre + itens[0], ...itens.slice(1)]);
  }
  return x;
}

/** O conteúdo de <w:body>. `d`: num, ano, dataPub, ementa, intro, eficaciaRange,
 *  sobrestamento, emendasRange, emendasFim (tudo texto). */
function corpo(d, nota, { comLogo = true } = {}) {
  const n = normalizarNota(nota);
  let x = abertura(d, comLogo);
  if (n.secoes.length || n.eixos.length || n.pontos_atencao.length) {
    if (n.sintese) x += p(r(n.sintese, { sz: 27, b: true, cor: VERDE_ESC }), { jc: 'left', antes: 40, depois: 180, linha: LINHA });
    x += caixaPrazos(d) + caixasDeAbertura(n) + secoesDaNota(n);
  } else {
    x += caixaPrazos(d) + ESPACO + corpoClassico(d, n);
  }
  return x + ESPACO + fecho(n.vigencia) + p('', { depois: 0, szMarca: 2 }) + SECT;
}

// ---------- pacote .docx ----------

const NS_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const NS_R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const NS_WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function rodape() {
  const rpr = `<w:rPr>${fontes}<w:noProof/><w:color w:val="888888"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>`;
  return p(
    `<w:r>${rpr}<w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r>${rpr}<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
    `<w:r>${rpr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rpr}<w:t>1</w:t></w:r>` +
    `<w:r>${rpr}<w:fldChar w:fldCharType="end"/></w:r>`, { jc: 'center', depois: 0 });
}

function partesDoPacote(corpoXml, logoPng) {
  const partes = [
    ['[Content_Types].xml', XML +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
      '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
      '</Types>'],
    ['_rels/.rels', XML +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`],
    ['word/document.xml', XML + `<w:document ${NS_W} ${NS_R} ${NS_WP}><w:body>${corpoXml}</w:body></w:document>`],
    ['word/_rels/document.xml.rels', XML +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rIdEst" Type="${REL}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rIdCfg" Type="${REL}/settings" Target="settings.xml"/>` +
      `<Relationship Id="rIdCab" Type="${REL}/header" Target="header1.xml"/>` +
      `<Relationship Id="rIdRod" Type="${REL}/footer" Target="footer1.xml"/>` +
      (logoPng ? `<Relationship Id="rIdLogo" Type="${REL}/image" Target="media/logo.png"/>` : '') + '</Relationships>'],
    // Estilo-base igual ao do modelo institucional usado no Concierge: Calibri
    // 11, entrelinha 1,15 e 10 pt depois do parágrafo (cada parágrafo da nota
    // define o seu espaçamento; a entrelinha só é herdada onde não é dita).
    ['word/styles.xml', XML + `<w:styles ${NS_W}><w:docDefaults><w:rPrDefault><w:rPr>` +
      '<w:rFonts w:ascii="Calibri" w:eastAsia="Calibri" w:hAnsi="Calibri" w:cs="Times New Roman"/>' +
      '<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="pt-BR" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault/></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:style>' +
      '<w:style w:type="table" w:default="1" w:styleId="Tabelanormal"><w:name w:val="Normal Table"/>' +
      '<w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/>' +
      '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>' +
      '<w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>'],
    ['word/settings.xml', XML + `<w:settings ${NS_W}><w:defaultTabStop w:val="708"/><w:hyphenationZone w:val="425"/>` +
      '<w:characterSpacingControl w:val="doNotCompress"/><w:compat>' +
      '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>' +
      '</w:compat></w:settings>'],
    // cabeçalho de página vazio: o título da nota vai no corpo, só na 1ª página
    ['word/header1.xml', XML + `<w:hdr ${NS_W}>${p('', { depois: 0, szMarca: 2 })}</w:hdr>`],
    ['word/footer1.xml', XML + `<w:ftr ${NS_W}>${rodape()}</w:ftr>`],
  ];
  if (logoPng) partes.push(['word/media/logo.png', logoPng]);
  return partes;
}

// ZIP mínimo (só gravação). Data fixa: mesma nota, mesmo arquivo.
const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = TABELA_CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function zip(partes) {
  const HORA = 0, DATA = ((2026 - 1980) << 9) | (12 << 5) | 4;
  const locais = [], centrais = [];
  let pos = 0;
  for (const [nome, conteudo] of partes) {
    const dados = Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(conteudo, 'utf8');
    const nomeB = Buffer.from(nome, 'utf8');
    const comp = zlib.deflateRawSync(dados, { level: 9 });
    const usar = comp.length < dados.length;
    const corpoB = usar ? comp : dados;
    const cab = Buffer.alloc(30);
    cab.writeUInt32LE(0x04034b50, 0); cab.writeUInt16LE(20, 4); cab.writeUInt16LE(0x0800, 6);
    cab.writeUInt16LE(usar ? 8 : 0, 8); cab.writeUInt16LE(HORA, 10); cab.writeUInt16LE(DATA, 12);
    cab.writeUInt32LE(crc32(dados), 14); cab.writeUInt32LE(corpoB.length, 18); cab.writeUInt32LE(dados.length, 22);
    cab.writeUInt16LE(nomeB.length, 26); cab.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(usar ? 8 : 0, 10); cen.writeUInt16LE(HORA, 12); cen.writeUInt16LE(DATA, 14);
    cen.writeUInt32LE(crc32(dados), 16); cen.writeUInt32LE(corpoB.length, 20); cen.writeUInt32LE(dados.length, 24);
    cen.writeUInt16LE(nomeB.length, 28); cen.writeUInt32LE(pos, 42);
    locais.push(cab, nomeB, corpoB);
    centrais.push(cen, nomeB);
    pos += cab.length + nomeB.length + corpoB.length;
  }
  const dir = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(partes.length, 8); fim.writeUInt16LE(partes.length, 10);
  fim.writeUInt32LE(dir.length, 12); fim.writeUInt32LE(pos, 16);
  return Buffer.concat([...locais, dir, fim]);
}

// O logo é o da extensão (icons/podemos-logo.png, na raiz do repositório). Bot
// instalado sem a pasta da extensão não tem o arquivo: a nota sai sem o logo,
// em vez de não sair.
let _logo;
function lerLogo(caminho = LOGO) {
  if (caminho !== LOGO) { try { return fs.readFileSync(caminho); } catch (_) { return null; } }
  if (_logo === undefined) {
    try { _logo = fs.readFileSync(LOGO); }
    catch (e) { _logo = null; console.warn(`mp-docx: logo não encontrado (${LOGO}); a nota de MP sai sem ele`); }
  }
  return _logo;
}

/** Os dados da MP (objeto de mp.js) como o corpo espera. */
function dadosDaMP(mp, nota) {
  const pz = prazos(mp.dataPublicacao);
  const ementaDaNota = nota && typeof nota === 'object' && typeof nota.ementa === 'string' ? nota.ementa.trim() : '';
  const num = numFmt(mp.numero);
  return {
    num, ano: String(mp.ano), dataPub: br(mp.dataPublicacao),
    ementa: ementaDaNota || String(mp.ementa || '').trim(),
    intro: `A ${mp.edicao === 'Extra' ? 'Edição Extra' : 'Edição'} do Diário Oficial da União de ` +
      `${dataExtenso(mp.dataPublicacao)} publicou a Medida Provisória nº ${num}/${mp.ano}, que `,
    eficaciaRange: `${br(mp.dataPublicacao)} a ${br(pz.eficaciaFim)}`,
    sobrestamento: br(pz.sobrestamento),
    emendasRange: `${br(mp.dataPublicacao)} a ${br(pz.emendasFim)}`,
    emendasFim: br(pz.emendasFim),
  };
}

/**
 * O .docx da nota (Buffer). Nota no formato antigo, ou nota nenhuma, saem no
 * mesmo visual em texto corrido. Erro no montador não deixa a MP sem
 * documento: sai a nota-base (prazos + ementa) e o erro vai para `aoErro`.
 */
function montarDocx(mp, nota, { aoErro = e => console.error('mp-docx: falha ao montar o corpo da nota:', e), logo: caminhoDoLogo } = {}) {
  const d = dadosDaMP(mp, nota);
  const png = lerLogo(caminhoDoLogo);
  const opcoes = { comLogo: !!png };
  let corpoXml;
  try { corpoXml = corpo(d, nota, opcoes); }
  catch (e) { aoErro(e); corpoXml = corpo(d, null, opcoes); }
  return zip(partesDoPacote(corpoXml, png));
}

module.exports = {
  montarDocx, normalizarNota, estruturada, VIGENCIA_PADRAO, ASSINATURA,
  _teste: { corpo, dadosDaMP, zip, crc32, partesDoPacote, caixa, caixaComQuadro, quadro, esc },
};
