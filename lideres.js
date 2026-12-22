// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
/* ============================================================
   REUNIÃO DE LÍDERES – PODEMOS

   Recebe o PDF com a lista de proposições que o Colégio de Líderes vai
   avaliar para eventual inclusão na pauta do Plenário e devolve a planilha
   de resumo: uma linha por proposição, com objetivo, justificativa,
   situação, comissões e relatoria de Plenário.

   Divisão de trabalho deliberada — o que é FATO vem da fonte, o que é
   REDAÇÃO vem da IA:
     · o PDF da reunião manda no que entra na lista (número, proposição,
       autoria, regime);
     · a situação e a relatoria de Plenário são DERIVADAS das tramitações
       dos Dados Abertos por regra fixa, não pela IA — são campos em que
       um erro de leitura vira informação errada na mão do líder;
     · só o objetivo, a justificativa e a redação das comissões passam
       pela IA, sempre com o inteiro teor da proposição anexado.
   ============================================================ */

'use strict';

// ---------- CONSTANTES ----------
const API_BASE       = 'https://dadosabertos.camara.leg.br/api/v2';
const CODETABS       = 'https://api.codetabs.com/v1/proxy?quest=';
const WORKER         = 'https://shrill-resonance-4d17.vinicius-const.workers.dev/?url=';
const GEMINI_BASE    = 'https://generativelanguage.googleapis.com/v1beta/models';
const ANTHROPIC_BASE = 'https://api.anthropic.com/v1/messages';
const OPENAI_BASE    = 'https://api.openai.com/v1/responses';
const ANTHROPIC_VER  = '2023-06-01';
const FIREBASE_URL   = 'https://plenario-podemos-default-rtdb.firebaseio.com';

// Folgado de propósito: nos modelos com raciocínio, os tokens de pensamento
// saem deste mesmo orçamento — MEDIDO, 665 só de pensamento num resumo curto.
// Com 2048 a resposta vinha cortada no meio do JSON.
const MAX_OUT_TOKENS = 4096;
// Acima disto o inteiro teor vai como texto extraído, não como PDF: o corpo da
// requisição em base64 cresce ~33% e estoura o limite dos provedores.
const MAX_PDF_BYTES  = 8 * 1024 * 1024;
const MAX_TEXTO_TEOR = 120000;

// ---------- ESTADO ----------
let app = {
  reuniao:      null,   // { id, titulo, criada, itens: [...] }
  processando:  false,
  toastTimer:   null,
  selecionados: new Set(),
  instrucoes:   '',     // instruções adicionais compartilhadas (Firebase)
  abortar:      null,   // AbortController do lote em andamento
  config: { provedor: 'gemini', apiKey: '', modelo: 'gemini-2.5-flash' },
  sistema:  'analise',  // aba ativa: analise | demandas | email
  demandas: [],         // sistema 2 — registro de demandas (Firebase)
  demUrg: [],           // caixas de urgência marcadas: 'aprovada' | 'apresentado' | 'sem' (várias; nenhuma = sem filtro)
  demRel: [],           // caixas de relator de Plenário marcadas: 'com' | 'sem' (várias; nenhuma = sem filtro)
  demFiltro: 'todas',   // filtro das demandas: 'todas' | 'abertas' | 'atendidas' — começa SEMPRE em 'todas' (não é lembrado)
  selEmail: new Set(),  // sistema 3 — ids das demandas marcadas p/ e-mail
};

// ============================================================
//  INICIALIZAÇÃO
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('libs/pdf.worker.min.js');
  }
  registrarEventos();
  carregarConfiguracao();
  carregarHistorico();
  carregarInstrucoes().catch(e => console.warn('Instruções:', e.message));
  carregarDemandas();
});

function registrarEventos() {
  document.getElementById('btn-voltar-home').addEventListener('click', () => {
    chrome.tabs.update({ url: chrome.runtime.getURL('panel.html') });
  });

  document.getElementById('btn-nova-reuniao').addEventListener('click', abrirModalNovaReuniao);
  document.getElementById('btn-nova-reuniao-upload').addEventListener('click', abrirModalNovaReuniao);
  document.getElementById('btn-criar-reuniao').addEventListener('click', criarReuniao);

  document.getElementById('btn-configuracoes').addEventListener('click', abrirConfiguracoes);
  document.getElementById('btn-salvar-config').addEventListener('click', salvarConfiguracao);
  document.getElementById('btn-testar-ia').addEventListener('click', testarConexao);
  document.getElementById('btn-carregar-modelos').addEventListener('click', carregarModelosDisponiveis);
  document.getElementById('config-provedor').addEventListener('change', onProvedorChange);
  document.getElementById('btn-toggle-key').addEventListener('click', () => {
    const i = document.getElementById('config-api-key');
    i.type = i.type === 'password' ? 'text' : 'password';
  });

  document.getElementById('btn-resumir-todos').addEventListener('click', () => resumirLote(null));
  document.getElementById('btn-resumir-selecionados').addEventListener('click', () => resumirLote([...app.selecionados]));
  document.getElementById('btn-parar').addEventListener('click', () => app.abortar?.abort());
  document.getElementById('btn-salvar').addEventListener('click', salvarReuniao);
  document.getElementById('btn-excluir-reuniao').addEventListener('click', () => app.reuniao && apagarReuniao(app.reuniao.id, app.reuniao.titulo));
  document.getElementById('btn-exportar').addEventListener('click', exportarPlanilha);
  document.getElementById('btn-gerar-pdf').addEventListener('click', gerarPDF);
  document.getElementById('btn-whatsapp').addEventListener('click', copiarMensagemPodemos);
  document.getElementById('check-todos').addEventListener('change', e => marcarTodas(e.target.checked));

  // Rolagem horizontal por botão: com barras em modo overlay, a tabela larga
  // fica sem saída visível. Rola 70% da largura visível, deixando uma faixa de
  // sobreposição para não perder a referência.
  const rolar = dir => {
    const w = document.querySelector('.lid-tabela-wrap');
    if (w) w.scrollBy({ left: dir * w.clientWidth * 0.7, behavior: 'smooth' });
  };
  document.getElementById('btn-rolar-esq').addEventListener('click', () => rolar(-1));
  document.getElementById('btn-rolar-dir').addEventListener('click', () => rolar(1));

  // Busca na lista (sistema 1): filtra a cada tecla; Enter rola ao primeiro
  // resultado; Esc limpa (o type=search também tem o ✕ nativo).
  const busca = document.getElementById('lid-busca');
  busca.addEventListener('input', aplicarBuscaLista);
  busca.addEventListener('keydown', e => {
    if (e.key === 'Enter') irAoPrimeiroResultado();
    if (e.key === 'Escape') { busca.value = ''; aplicarBuscaLista(); }
  });

  document.getElementById('input-pdf-lideres').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (f) await processarPDFModal(f);
  });

  // Arrastar o PDF direto sobre a tela de upload
  const area = document.getElementById('upload-area');
  ['dragenter', 'dragover'].forEach(ev => area.addEventListener(ev, e => {
    e.preventDefault(); area.classList.add('drag-over');
  }));
  ['dragleave', 'drop'].forEach(ev => area.addEventListener(ev, e => {
    e.preventDefault(); area.classList.remove('drag-over');
  }));
  area.addEventListener('drop', async e => {
    const f = [...(e.dataTransfer?.files || [])].find(x => /\.pdf$/i.test(x.name));
    if (!f) return;
    abrirModalNovaReuniao();
    await processarPDFModal(f);
  });

  document.querySelectorAll('[data-fecha]').forEach(b =>
    b.addEventListener('click', () => fecharModal(b.dataset.fecha)));
  document.querySelectorAll('.modal-overlay').forEach(o =>
    o.addEventListener('click', e => { if (e.target === o) fecharModal(o.id); }));

  // Abas dos três sistemas
  document.querySelectorAll('.lid-aba').forEach(b =>
    b.addEventListener('click', () => mostrarSistema(b.dataset.sistema)));

  // Sistema 2 — demandas de deputados
  document.getElementById('btn-nova-demanda').addEventListener('click', abrirModalNovaDemanda);
  document.getElementById('btn-dem-buscar').addEventListener('click', buscarDadosDemanda);
  document.getElementById('btn-dem-registrar').addEventListener('click', registrarDemanda);
  document.getElementById('btn-relatorio-demandas').addEventListener('click', abrirModalRelatorio);
  // Os dois checkboxes se excluem: marcar um desmarca o outro (definirFiltroDemandas).
  document.getElementById('dem-so-abertas')?.addEventListener('change', e =>
    definirFiltroDemandas(e.target.checked ? 'abertas' : 'todas'));
  // Urgência e relator de Plenário: dá para marcar VÁRIAS caixas do mesmo grupo
  // (a tela e o PDF separam as proposições por grupo); os grupos se somam entre si.
  document.querySelectorAll('[data-dem-urg], [data-dem-rel]').forEach(el => el.addEventListener('change', lerCaixasDeGrupo));
  document.getElementById('dem-so-atendidas')?.addEventListener('change', e =>
    definirFiltroDemandas(e.target.checked ? 'atendidas' : 'todas'));
  document.getElementById('btn-rel-gerar').addEventListener('click', gerarRelatorioDemandas);
  const marcarRel = v => e => { e.preventDefault();
    document.querySelectorAll('#rel-deputados input').forEach(cb => { cb.checked = v; }); };
  document.getElementById('rel-todos').addEventListener('click', marcarRel(true));
  document.getElementById('rel-nenhum').addEventListener('click', marcarRel(false));
  document.getElementById('btn-confirmar-atender').addEventListener('click', confirmarAtender);
  document.getElementById('atender-reuniao').addEventListener('change', e => {
    document.getElementById('atender-outra-wrap').style.display = e.target.value === 'outra' ? '' : 'none';
  });

  // Sistema 3 — e-mail de demandas
  document.getElementById('btn-email-copiar').addEventListener('click', copiarEmailDemandas);
  document.getElementById('btn-email-outlook').addEventListener('click', abrirEmailNoOutlook);
  document.getElementById('btn-email-atualizar').addEventListener('click', atualizarSituacoesEmail);
}

function mostrarTela(id) {
  document.querySelectorAll('.tela').forEach(t => t.classList.remove('active'));
  document.getElementById(id)?.classList.add('active');
}
function fecharModal(id) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }

// ============================================================
//  LEITURA DO PDF DA REUNIÃO
//
//  O PDF é uma tabela de largura fixa (A4 paisagem, 841,92 pt) cujas colunas
//  se separam por posição horizontal — MEDIDO no documento de referência:
//    x=38 Num. · x=66 Proposição · x=129 Autoria · x=256 Regime · x=333 Descrição
//  A descrição quebra em várias linhas e o número do item aparece no MEIO do
//  bloco, não na primeira linha dele. Por isso não dá para ler "linha a linha":
//  recortamos por coluna e agrupamos os blocos entre os números.
// ============================================================
const CHAVES_COLUNA = ['num', 'prop', 'aut', 'reg', 'desc'];
// Grade medida na lista de 07/07/2026. Serve só de rede de segurança: a grade
// real é DETECTADA no documento, porque ela muda de uma reunião para outra —
// MEDIDO, a lista de 11/08/2026 usa 38 · 108 · 236 · 358 · 493 no lugar de
// 38 · 66 · 129 · 256 · 333, e com a grade fixa o regime do item 66 vazava
// inteiro para dentro da descrição, sem erro nenhum aparecer.
const COLUNAS_PADRAO = [38, 66, 129, 256, 333];

// QUANTAS colunas a tabela tem vem do CABEÇALHO do próprio documento. MEDIDO:
// a lista de 10/11/2026 passou a ter OITO colunas (… Descrição · Relator ·
// Parecer · Solicitações de Pauta); com o número fixo em cinco, a detecção
// elegia os x errados, caía na grade de reserva e o PDF inteiro virava zero
// proposição ("não reconhece o PDF"). Os títulos ficam CENTRALIZADOS nas
// colunas, então a posição deles não serve de borda — servem para contar e
// nomear; as bordas continuam vindo dos x onde o texto começa.
const ROTULOS_COLUNA = [
  ['num', /^n(?:um|º|°|o)\b/i], ['prop', /^proposi/i], ['aut', /^autori/i], ['reg', /^regime/i], ['desc', /^descri/i],
  ['relator', /^relator/i], ['parecer', /^parecer/i], ['solicitacoes', /^solicita/i],
];
/** Colunas nomeadas pelo cabeçalho da tabela ("Num. | Proposição | …"), da esquerda para a direita; null se não houver. */
function chavesDoCabecalho(paginas) {
  for (const items of paginas) {
    const porY = new Map();
    for (const it of items) {
      const t = it.str.trim();
      if (!t) continue;
      const y = Math.round(it.transform[5]);
      let k = y;
      for (const c of porY.keys()) if (Math.abs(c - y) <= 2) { k = c; break; }
      if (!porY.has(k)) porY.set(k, []);
      porY.get(k).push({ x: it.transform[4], t });
    }
    for (const frags of porY.values()) {
      if (!frags.some(f => /^proposi/i.test(f.t)) || !frags.some(f => /^descri/i.test(f.t))) continue;
      // Rótulo = fragmento que começa com maiúscula ("de Pauta" é continuação de "Solicitações").
      const rot = frags.filter(f => /^[A-ZÀ-Ú]/.test(f.t)).sort((a, b) => a.x - b.x);
      if (rot.length < CHAVES_COLUNA.length) continue;
      const chaves = rot.map((f, i) => (ROTULOS_COLUNA.find(([, re]) => re.test(f.t)) || [`col${i + 1}`])[0]);
      if (CHAVES_COLUNA.every(k => chaves.includes(k))) return chaves;
    }
  }
  return null;
}

/** A grade do documento: onde começa cada coluna (xs) e o nome dela (chaves).
 *  As colunas são de longe os x mais repetidos do documento — as quebras de
 *  linha da descrição ficam bem abaixo delas. Exige separação mínima para não
 *  eleger dois picos vizinhos da mesma coluna. */
function gradeDoDocumento(paginas) {
  const chavesCab = chavesDoCabecalho(paginas);
  const n = chavesCab ? chavesCab.length : CHAVES_COLUNA.length;
  const hist = new Map();
  for (const items of paginas) {
    for (const it of items) {
      if (!it.str.trim()) continue;
      const x = Math.round(it.transform[4]);
      hist.set(x, (hist.get(x) || 0) + 1);
    }
  }
  const picos = [];
  for (const [x] of [...hist].sort((a, b) => b[1] - a[1])) {
    if (picos.length === n) break;
    if (picos.every(p => Math.abs(p - x) >= 20)) picos.push(x);
  }
  picos.sort((a, b) => a - b);
  // Sem as colunas plausíveis o documento não é a tabela esperada; a grade
  // medida é melhor que uma detecção pela metade.
  const plausivel = picos.length === n && picos[0] < 80 && picos[n - 1] > 200;
  return plausivel ? { xs: picos, chaves: chavesCab || CHAVES_COLUNA.slice() }
    : { xs: COLUNAS_PADRAO.slice(), chaves: CHAVES_COLUNA.slice() };
}
/** Só os x da grade (compatível com quem já usava). */
function detectarColunas(paginas) { return gradeDoDocumento(paginas).xs; }

/** Agrupa os fragmentos de uma página em linhas e recorta cada linha nas cinco
 *  colunas da tabela. Cada fragmento cai na última coluna que começa à sua
 *  esquerda — é o que faz a continuação da descrição (bem à direita) voltar
 *  para a coluna de descrição. */
function linhasDaPagina(items, colunas, chaves = CHAVES_COLUNA) {
  const colunaDe = x => {
    let k = 0;
    for (let i = 0; i < colunas.length; i++) if (x >= colunas[i] - 2) k = i;
    return chaves[k];
  };
  const porY = new Map();
  for (const it of items) {
    if (!it.str) continue;
    const y = Math.round(it.transform[5]);
    // Tolerância de 2 pt: fragmentos da mesma linha às vezes diferem no baseline.
    let chave = y;
    for (const k of porY.keys()) if (Math.abs(k - y) <= 2) { chave = k; break; }
    if (!porY.has(chave)) porY.set(chave, []);
    porY.get(chave).push({ x: it.transform[4], s: it.str });
  }
  return [...porY.entries()].sort((a, b) => b[0] - a[0]).map(([y, frags]) => {
    frags.sort((a, b) => a.x - b.x);
    const cols = {};
    for (const k of new Set([...CHAVES_COLUNA, ...chaves])) cols[k] = '';
    // Junta sem separador: o PDF já emite os espaços como fragmentos próprios,
    // e é assim que "Paulo Abi" + "-" + "Ackel" volta a ser "Paulo Abi-Ackel".
    for (const f of frags) cols[colunaDe(f.x)] += f.s;
    // Título e cabeçalho de tabela vivem na coluna do número, que fora deles só
    // tem dígitos. MEDIDO: o cabeçalho "Num. | Proposição | ..." se repete no
    // MEIO das páginas (p. ex. y=429 da pág. 2), não apenas no topo — por isso
    // ele entra como separador de linha, e não como "tudo acima é lixo".
    const separador = /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(cols.num);
    return { y, cols, separador };
  });
}

/** Recorta a lista de linhas em itens da tabela. */
function partirEmItens(linhas) {
  // Âncora = a linha que traz o número do item. Exige conteúdo em outra coluna
  // para que um número de página solto não vire item.
  // MEDIDO na lista de 10/11/2026: o número fica centralizado na vertical e a
  // linha dele pode trazer só o regime (".") — por isso vale qualquer outra
  // coluna com conteúdo OU o número que continua a sequência (n = anterior + 1).
  // A numeração só cresce: página ou número solto fora de ordem não vira item.
  const ancoras = [];
  let ultimo = 0;
  linhas.forEach((l, i) => {
    if (l.separador || !/^\s*\d{1,3}\s*$/.test(l.cols.num)) return;
    const n = Number(l.cols.num);
    const outra = Object.entries(l.cols).some(([k, v]) => k !== 'num' && v.trim());
    if (n > ultimo && (n === ultimo + 1 || outra)) { ancoras.push(i); ultimo = n; }
  });
  if (!ancoras.length) return [];

  // Distância até a linha seguinte. Quebra de página e cabeçalho repetido são
  // fronteiras absolutas; dentro da página, a maior distância entre duas linhas
  // é o filete que separa as linhas da tabela.
  const dist = i => (linhas[i].pagina !== linhas[i + 1].pagina ||
                     linhas[i].separador || linhas[i + 1].separador)
    ? Infinity : linhas[i].y - linhas[i + 1].y;

  const cortes = [];
  for (let a = 0; a < ancoras.length - 1; a++) {
    let melhor = ancoras[a], melhorD = -1;
    for (let i = ancoras[a]; i < ancoras[a + 1]; i++) {
      const d = dist(i);
      if (d > melhorD) { melhorD = d; melhor = i; }
    }
    cortes.push(melhor + 1);
  }
  const ini = [0, ...cortes], fim = [...cortes, linhas.length];

  return ancoras.map((iAncora, k) => {
    const bloco = linhas.slice(ini[k], fim[k]).filter(l => !l.separador);
    const junta = key => bloco.map(l => l.cols[key] || '').filter(s => s.trim()).join(' ').replace(/\s+/g, ' ').trim();
    // Colunas além das cinco (Relator, Parecer, Solicitações de Pauta…): vão
    // em `extras`, com o nome do cabeçalho — nada da lista se perde.
    const extras = {};
    for (const k of Object.keys(linhas[iAncora].cols)) {
      if (CHAVES_COLUNA.includes(k)) continue;
      const v = junta(k);
      if (v) extras[k] = v;
    }
    return {
      num:       linhas[iAncora].cols.num.trim(),
      prop:      junta('prop'),
      autoria:   junta('aut'),
      regime:    junta('reg'),
      descricao: junta('desc'),
      extras,
    };
  });
}

async function lerListaDoPDF(file) {
  const buffer = await file.arrayBuffer();
  const pdf    = await pdfjsLib.getDocument({ data: buffer }).promise;

  // Duas passagens: a primeira só para descobrir onde ficam as colunas NESTE
  // documento, já que a grade muda de uma reunião para outra.
  const paginas = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    paginas.push((await (await pdf.getPage(p)).getTextContent()).items);
  }
  const grade = gradeDoDocumento(paginas);

  const linhas = [];
  paginas.forEach((items, i) => {
    for (const l of linhasDaPagina(items, grade.xs, grade.chaves)) linhas.push({ ...l, pagina: i + 1 });
  });
  const itens = partirEmItens(linhas);
  // O texto corrido do documento, para a conferência por IA (recuperarComIA).
  Object.defineProperty(itens, 'texto', { value: paginas.map(items => items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('')).join('\n'), enumerable: false });
  return itens;
}

/** Conferência da leitura — a ideia do módulo de Plenário: o documento diz o
 *  que TEM de sair (itens numerados 1..N, cada um com proposição), e o que não
 *  saiu vira aviso visível, nunca sumiço silencioso. Devolve a lista de
 *  problemas (vazia = leitura conferida). */
function conferirLeitura(itens) {
  const problemas = [];
  const nums = itens.map(i => Number(i.num)).filter(Number.isFinite);
  const max = Math.max(0, ...nums);
  const faltam = [];
  for (let n = 1; n <= max; n++) if (!nums.includes(n)) faltam.push(n);
  if (faltam.length) problemas.push(`item(ns) ${faltam.join(', ')} não lido(s)`);
  const semProp = itens.filter(i => !proposicoesDoItem(i).length).map(i => i.num);
  if (semProp.length) problemas.push(`sem proposição reconhecida no(s) item(ns) ${semProp.join(', ')}`);
  return problemas;
}

const AVISO_LIDO_POR_IA = 'Item lido pela IA a partir do PDF (a leitura por colunas falhou) — confira com a lista';

/** Números de item que a leitura não entregou direito: ausentes da sequência ou sem proposição. */
function itensAConferir(itens) {
  const nums = itens.map(i => Number(i.num)).filter(Number.isFinite);
  const out = [];
  for (let n = 1; n <= Math.max(0, ...nums); n++) if (!nums.includes(n)) out.push(n);
  for (const i of itens) if (!proposicoesDoItem(i).length) out.push(Number(i.num));
  return [...new Set(out)].sort((a, b) => a - b);
}

/** A proposição está ESCRITA no documento? ("PL 1234/2026" aceita "1.234/2026", "1234 / 2026"). Trava contra invenção da IA. */
function proposicaoNoTexto(chave, texto) {
  const m = /(\d+)\/(\d{4})$/.exec(chave);
  if (!m) return false;
  const t = String(texto || '').replace(/(\d)\.(?=\d{3}\b)/g, '$1').replace(/\s*\/\s*/g, '/');
  return new RegExp(`(^|\\D)${parseInt(m[1], 10)}/${m[2]}(\\D|$)`).test(t);
}

// ---------- PDF sem texto legível (08/12/2026) ----------
// A lista de 08/12/2026 chegou "impressa" em PDF pelo PDFCreator: as letras são desenhos (fontes Type 3) sem a
// tabela que diz qual caractere cada uma é. O leitor devolve só códigos ("PL 6155/2026" vinha como "%&'($))*+,+("),
// a leitura por colunas não acha nada e a conferência por IA também não, porque recebia esse mesmo texto e ainda
// exigia a proposição escrita nele. Nesse caso — e no do PDF digitalizado, sem texto nenhum — a IA recebe o
// PRÓPRIO PDF e lê as páginas como imagem. Sem texto para conferir, a trava contra invenção passa a ser a base da
// Câmara: a proposição tem de existir lá, e o começo da descrição lida tem de bater com a ementa dela (um dígito
// lido errado quase sempre dá uma proposição que existe, mas de outro assunto).
const AVISO_LIDO_COMO_IMAGEM = 'O PDF não tem texto legível: o item foi lido pela IA na imagem das páginas, e a proposição e a ementa foram conferidas na base da Câmara — confira o número com a lista';
const AVISO_IMAGEM_SEM_CAMARA = 'O PDF não tem texto legível: o item foi lido pela IA na imagem das páginas, e a base da Câmara não respondeu para conferir a proposição — confira o número com a lista';
const AVISO_IMAGEM_SEM_CONFERIR = 'O PDF não tem texto legível, e a descrição lida pela IA NÃO bate com a ementa desta proposição na Câmara — o número pode ter sido lido errado; confira com a lista';
const BLOCO_LEITURA_IMAGEM = 40;   // itens pedidos por chamada: a resposta de uma lista inteira não cabe no limite de saída

/** O texto que o leitor tirou do PDF serve para alguma coisa? Não serve o vazio (PDF digitalizado), o que vem com
 *  caracteres de controle no lugar das letras, nem o que não tem as palavras mais comuns de uma ementa. */
function textoIlegivel(texto) {
  const t = String(texto || '');
  const visiveis = t.replace(/\s/g, '').length;
  if (visiveis < 200) return true;
  const controle = (t.match(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g) || []).length;
  const comuns = (t.match(/(?:^|[^A-Za-zÀ-ÿ])(?:de|da|do|para|que|Lei|art|sobre|Altera|Institui|Dispõe)(?=[^A-Za-zÀ-ÿ]|$)/g) || []).length;
  return controle / visiveis > 0.02 || comuns < visiveis / 400;
}

/** A leitura não achou proposição nenhuma E o texto do PDF é ilegível. (Com letras trocadas por códigos, a leitura
 *  por colunas ainda devolve um ou outro "item" de lixo: por isso o teste é "nenhuma proposição", e não "nenhum item".) */
function pdfSemTextoLegivel(itens) {
  return !itens.some(i => proposicoesDoItem(i).length) && textoIlegivel(itens.texto);
}

/** O começo da descrição lida na imagem bate com a ementa oficial? Compara, sem acento, as palavras de três
 *  letras ou mais e os números de dois dígitos ou mais ("Lei nº 9.096" rende "lei" e "096"). */
function inicioConfere(inicio, ementa) {
  const pal = x => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(w => /^\d{2,}$/.test(w) || (w.length >= 3 && /[a-z]/.test(w)));
  const lidas = pal(inicio).slice(0, 10), oficiais = new Set(pal(ementa));
  if (lidas.length < 3 || !oficiais.size) return false;
  return lidas.filter(w => oficiais.has(w)).length / lidas.length >= 0.6;
}

/** A proposição ("PL 1234/2026") na base da Câmara: { id, ementa }; null se não existe; undefined se a consulta
 *  falhou (não se sabe — a API da Câmara recusa pedidos em rajada, por isso as novas tentativas). */
async function proposicaoNaCamara(chave) {
  const m = new RegExp(`^${RE_PROP.source}$`, 'i').exec(String(chave).trim());
  if (!m) return null;
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    if (tentativa) await new Promise(ok => setTimeout(ok, 700 * tentativa));
    try {
      const r = await fetch(`${API_BASE}/proposicoes?siglaTipo=${m[1].toUpperCase()}&numero=${parseInt(m[2], 10)}&ano=${m[3]}&itens=1`);
      if (!r.ok) continue;
      const d = ((await r.json()).dados || [])[0];
      return d ? { id: d.id, ementa: String(d.ementa || '').replace(/\s+/g, ' ').trim() } : null;
    } catch (_) { /* tenta de novo */ }
  }
  return undefined;
}

/** Lê a lista inteira na imagem das páginas. Devolve o mesmo que recuperarComIA, mais
 *  { imagem: true, semConferir: [n], parouEm } — parouEm: primeiro item do bloco em que a IA deixou de responder (0 = leu até o fim). */
async function lerListaComoImagem(itens, arquivo) {
  const doc = { kind: 'pdf', b64: bufParaBase64(await arquivo.arrayBuffer()), rotulo: 'Lista da Reunião de Líderes (PDF sem texto legível)' };
  const lidos = new Map();
  let ultimoInformado = 0, parouEm = 0;   // o número do último item da lista, segundo a IA; onde a leitura caiu
  for (let ini = 1; ini < 400; ini += BLOCO_LEITURA_IMAGEM) {
    const fim = ini + BLOCO_LEITURA_IMAGEM - 1;
    const prompt = `O PDF anexo é a lista da Reunião de Líderes da Câmara dos Deputados: uma tabela de itens numerados (em geral com as colunas Num., Proposição, Autoria, Regime e Descrição). O texto dele não pôde ser extraído pelo programa: LEIA AS PÁGINAS COMO IMAGEM.

Transcreva SOMENTE os itens de número ${ini} a ${fim} (se a lista terminar antes, pare onde ela termina). Para cada item:
- "num": o número do item;
- "celula": a célula Proposição exatamente como está escrita (ex.: "PL 1234/2026", "PL 6461/2019-EMS", "PL 1993/2021 (Principal: PL 215/2007)"); confira o número e o ano dígito a dígito;
- "autoria" e "regime": como escritos ("" se a célula estiver vazia ou só com um ponto);
- "inicio": as doze primeiras palavras da célula Descrição, como escritas.
Informe também, em "ultimo", o número do ÚLTIMO item da lista INTEIRA (na última página do PDF), e não o do último que você transcreveu aqui.
Não invente nada e não complete de memória: o que não der para ler fica de fora.

Responda APENAS com JSON, sem cercas de código: {"ultimo": 63, "itens": [{"num": 5, "celula": "PL 724/2003", "autoria": "...", "regime": "...", "inicio": "..."}]}`;
    let lista = null;
    for (let tentativa = 1; tentativa <= 2 && !lista; tentativa++) {
      try { lista = extrairJSON(await chamarIA(prompt, [doc])) || []; }
      catch (e) { console.warn(`[líderes] leitura do PDF como imagem falhou (itens ${ini} a ${fim}, tentativa ${tentativa}):`, e.message); }
    }
    if (!lista) { parouEm = ini; break; }
    if (!Array.isArray(lista)) {
      const u = Number(lista.ultimo);
      if (Number.isInteger(u) && u > 0 && u < 400) ultimoInformado = Math.max(ultimoInformado, u);
      lista = Array.isArray(lista.itens) ? lista.itens : [];
    }
    let novos = 0, maior = 0;
    for (const r of lista) {
      const n = Number(r && r.num);
      if (!Number.isInteger(n) || n < ini || n > fim || lidos.has(n)) continue;
      lidos.set(n, r); novos++; maior = Math.max(maior, n);
    }
    // A lista acaba no bloco que não chega ao último número pedido. Antes bastava a IA pular UM item no meio (39 dos 40)
    // para a leitura parar ali, e o resto da lista sumia sem aviso (22/12/2026).
    if (maior < fim && ultimoInformado <= fim) break;
    if (!novos) break;
  }
  // Conferência na Câmara, seis consultas por vez.
  const reUma = new RegExp(RE_PROP.source, 'gi');
  const chaveDe = x => { const m = new RegExp(`^${RE_PROP.source}$`, 'i').exec(x); return `${m[1].toUpperCase()} ${parseInt(m[2], 10)}/${m[3]}`; };
  const citadas = new Map();   // n → ["PL 1/2026", …], na ordem da célula
  for (const [n, r] of lidos) citadas.set(n, [...new Set((String(r.celula || '').replace(/(\d)\.(?=\d{3}\b)/g, '$1').match(reUma) || []).map(chaveDe))]);
  const todas = [...new Set([...citadas.values()].flat())], naCamara = new Map();
  for (let i = 0; i < todas.length; i += 4) await Promise.all(todas.slice(i, i + 4).map(async ch => naCamara.set(ch, await proposicaoNaCamara(ch))));
  const novos = [], semConferir = [], descartados = [];
  // Itens que a lista tem (até o último número lido ou informado) e a IA não transcreveu
  for (let n = 1; n <= Math.max(0, ultimoInformado, ...lidos.keys()); n++) if (lidos.size && !lidos.has(n)) descartados.push(n);
  for (const n of [...lidos.keys()].sort((a, b) => a - b)) {
    // Fica a proposição que existe na Câmara e a que não deu para consultar; sai só a que a Câmara diz não existir.
    const r = lidos.get(n), props = citadas.get(n).filter(ch => naCamara.get(ch) !== null);
    if (!props.length) { descartados.push(n); continue; }
    const conhecidas = props.filter(ch => naCamara.get(ch));
    const confere = conhecidas.some(ch => inicioConfere(r.inicio, naCamara.get(ch).ementa));
    if (!confere && conhecidas.length) semConferir.push(n);   // a Câmara respondeu, e a ementa é de outro assunto
    const celula = String(r.celula || '').replace(/(\d)\.(?=\d{3}\b)/g, '$1').replace(/\s+/g, ' ').trim();   // "1.993/2021" → "1993/2021"
    const todasExistem = citadas.get(n).length === props.length;
    novos.push({
      num: String(n), prop: todasExistem && celula ? celula : props.join(' '),
      autoria: String(r.autoria || '').trim(), regime: String(r.regime || '').trim(),
      // Sem texto no PDF, a descrição é a ementa oficial quando confere; senão, o que a IA leu, para a conferência à mão.
      descricao: confere ? (conhecidas.length > 1 ? conhecidas.map(ch => `${ch}: ${naCamara.get(ch).ementa}`).join(' ') : naCamara.get(conhecidas[0]).ementa) : `${String(r.inicio || '').trim()}…`,
      extras: {}, lidoPorIA: true, avisoLeitura: confere ? AVISO_LIDO_COMO_IMAGEM : conhecidas.length ? AVISO_IMAGEM_SEM_CONFERIR : AVISO_IMAGEM_SEM_CAMARA,
    });
  }
  Object.defineProperty(novos, 'texto', { value: itens.texto, enumerable: false });
  return { itens: novos, recuperados: novos.map(i => Number(i.num)), pendentes: [...new Set([...itensAConferir(novos), ...descartados])].sort((a, b) => a - b), imagem: true, semConferir, parouEm: lidos.size ? parouEm : 0 };
}

/** Conferência por IA — a mesma ideia das lacunas da pauta do Plenário:
 *  só os itens que a leitura não entregou vão para a IA, com o texto do PDF; a
 *  resposta só vira item se cada proposição estiver ESCRITA no documento, e o
 *  item volta marcado (lidoPorIA) para conferência. O que não passa continua
 *  como pendência visível. Devolve { itens, recuperados: [n], pendentes: [n] }. */
async function recuperarComIA(itens, faltam = itensAConferir(itens), arquivo = null) {
  // PDF sem texto legível: não há texto para mandar nem para conferir. A IA lê as páginas como imagem.
  if (arquivo && pdfSemTextoLegivel(itens)) return lerListaComoImagem(itens, arquivo);
  // Formato irreconhecível (nenhum item lido): a IA lê a lista INTEIRA — o
  // remetente da lista não segue padrão, e o layout muda de uma reunião para outra.
  const todos = !itens.length && !!String(itens.texto || '').trim();
  if (!faltam.length && !todos) return { itens, recuperados: [], pendentes: [] };
  const texto = String(itens.texto || '').slice(0, 60000);
  const prompt = `Abaixo está o texto extraído do PDF da lista da Reunião de Líderes da Câmara dos Deputados: uma tabela de itens numerados (em geral com as colunas Num., Proposição, Autoria, Regime, Descrição, às vezes outras; a ordem e o número de colunas variam). ${todos ? 'A extração por colunas não reconheceu o formato.' : `A extração por colunas falhou nos itens ${faltam.join(', ')}.`}

${todos ? 'Para CADA item numerado da tabela' : 'Para CADA um desses números de item'}, extraia SOMENTE o que está escrito no texto:
- "num": o número do item;
- "proposicoes": as proposições da célula Proposição, no formato "SIGLA NÚMERO/ANO" (ex.: "PL 1234/2026"; número sem pontos);
- "autoria", "regime", "descricao": como escritos na linha do item ("" se não houver).
Não invente nada; item que não estiver no texto fica de fora.

TEXTO:
${texto}

Responda APENAS com JSON, sem cercas de código: [{"num": 5, "proposicoes": ["PL 724/2003"], "autoria": "...", "regime": "...", "descricao": "..."}]`;
  let lista = [];
  try { lista = extrairJSON(await chamarIA(prompt)) || []; } catch (e) { console.warn('[líderes] conferência por IA falhou:', e.message); }
  if (!Array.isArray(lista)) lista = [];
  const porNum = new Map(itens.map(i => [Number(i.num), i]));
  const recuperados = [];
  for (const r of lista) {
    const n = Number(r && r.num);
    if (!(todos ? Number.isInteger(n) && n > 0 && n < 1000 : faltam.includes(n)) || recuperados.includes(n)) continue;
    const props = (Array.isArray(r.proposicoes) ? r.proposicoes : []).map(x => String(x).replace(/\s+/g, ' ').trim())
      .filter(x => new RegExp(`^${RE_PROP.source}$`, 'i').test(x) && proposicaoNoTexto(x, itens.texto));
    if (!props.length) continue;
    const antigo = porNum.get(n);
    porNum.set(n, {
      num: String(n), prop: props.join(' '),
      autoria: antigo?.autoria || String(r.autoria || '').trim(),
      regime: antigo?.regime || String(r.regime || '').trim(),
      descricao: antigo?.descricao || String(r.descricao || '').trim(),
      extras: antigo?.extras || {}, lidoPorIA: true,
    });
    recuperados.push(n);
  }
  const novos = [...porNum.values()].sort((a, b) => Number(a.num) - Number(b.num));
  Object.defineProperty(novos, 'texto', { value: itens.texto, enumerable: false });
  return { itens: novos, recuperados, pendentes: todos ? itensAConferir(novos) : faltam.filter(n => !recuperados.includes(n)) };
}

// Espécies que podem aparecer na coluna "Proposição".
const RE_PROP = /\b(PL|PLP|PEC|PDL|PDC|PDS|PRC|PLV|PLN|MPV|MSC|PDN|INC|SUG)\s*n?[º°.]*\s*(\d{1,5})\s*\/\s*(\d{4})\b/gi;

/** A posição está dentro de um "(Principal: …)" ainda aberto? */
function dentroDeParentesePrincipal(texto, pos) {
  const t = String(texto || '');
  const re = /\(\s*principal[^)]*\)?/gi;
  let m;
  while ((m = re.exec(t)) !== null) {
    const fim = m[0].endsWith(')') ? m.index + m[0].length : t.length;   // parêntese não fechado vale até o fim
    if (pos > m.index && pos < fim) return true;
  }
  return false;
}

/** O que a célula da lista traz ALÉM do número da proposição — na prática o
 *  "- EMS" que marca a matéria que voltou do Senado. É informação que a própria
 *  Liderança escreveu sobre o que está em jogo, e some se a interface mostrar
 *  só "PL 1242/2026". Genérico de propósito: marcador novo aparece sozinho. */
function marcadorDoItem(celula) {
  const resto = String(celula || '')
    .replace(/\((?:\s*principal[^)]*)\)/gi, '')   // "(Principal: PL 23/2026)" já vira campo próprio
    .replace(new RegExp(RE_PROP.source, 'gi'), '')
    .replace(/[\s\-–—:;,.()]+/g, ' ')
    .trim();
  return resto ? resto.toUpperCase() : '';
}

/** Uma linha da tabela pode carregar mais de uma proposição — o item traz a
 *  apensada e, entre parênteses, a principal. Cada uma vira uma linha da
 *  planilha, porque cada uma tem inteiro teor e tramitação próprios. */
function proposicoesDoItem(item) {
  const achados = [];
  const vistos  = new Set();
  let m;
  RE_PROP.lastIndex = 0;
  while ((m = RE_PROP.exec(item.prop)) !== null) {
    const chave = `${m[1].toUpperCase()} ${parseInt(m[2], 10)}/${m[3]}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    achados.push({
      chave,
      sigla:  m[1].toUpperCase(),
      numero: parseInt(m[2], 10),
      ano:    parseInt(m[3], 10),
      // "(Principal: PL 23/2026)" — a proposição citada DENTRO dos parênteses é
      // a principal; a que abre a célula é a que foi listada (apensada). Testar
      // se existe "(Principal" em qualquer ponto antes marcava as DUAS como
      // principal em "(Principal: PL 23/2026) PL 1242/2026", e o apensado saía
      // com o selo na tela, no PDF e na planilha (varredura de 14/09/2026).
      ehPrincipal: dentroDeParentesePrincipal(item.prop, m.index),
    });
  }
  return achados;
}

// ============================================================
//  MODAL NOVA REUNIÃO
// ============================================================
let _bufferPDF = null;

function abrirModalNovaReuniao() {
  _bufferPDF = null;
  document.getElementById('reuniao-titulo').value = '';
  document.getElementById('input-pdf-lideres').value = '';
  document.getElementById('upload-inline-lideres-text').textContent = 'Clique para selecionar o PDF';
  document.getElementById('itens-encontrados').style.display = 'none';
  document.getElementById('lista-itens-modal').innerHTML = '';
  document.getElementById('btn-criar-reuniao').disabled = true;
  document.getElementById('modal-nova-reuniao').style.display = 'flex';
}

async function processarPDFModal(file) {
  const label = document.getElementById('upload-inline-lideres-text');
  const cx    = document.getElementById('itens-encontrados');
  const lista = document.getElementById('lista-itens-modal');

  label.textContent = '⏳ Lendo PDF...';
  try {
    let itens = await lerListaDoPDF(file);
    // O que a leitura por colunas não entregou vai para a IA (se houver chave), com trava contra invenção.
    let viaIA = null;
    const semTexto = pdfSemTextoLegivel(itens);   // letras sem mapa de caracteres, ou PDF digitalizado
    if ((itensAConferir(itens).length || !itens.length || semTexto) && app.config.apiKey) {
      label.textContent = semTexto ? '⏳ Este PDF não tem texto legível. A IA está lendo as páginas como imagem (pode levar alguns minutos)...'
        : '⏳ Conferindo com a IA os itens que a leitura não entregou...';
      viaIA = await recuperarComIA(itens, undefined, file);
      itens = viaIA.itens;
    }
    const props = itens.flatMap(it => proposicoesDoItem(it).map(p => ({ ...p, item: it })));
    _bufferPDF = { nome: file.name, itens, props };

    if (!props.length) {
      label.textContent = semTexto
        ? (app.config.apiKey ? '⚠ Este PDF não tem texto legível (foi gerado como imagem ou por impressão), e a IA não conseguiu ler as páginas. Peça o arquivo original a quem enviou'
          : '⚠ Este PDF não tem texto legível (foi gerado como imagem ou por impressão). Com a chave de IA configurada (⚙ Configurações), a IA lê as páginas; ou peça o arquivo original a quem enviou')
        : app.config.apiKey ? '⚠ Nenhuma proposição encontrada no PDF (nem pela leitura por colunas, nem pela IA)'
          : '⚠ Nenhuma proposição encontrada no PDF — formato não reconhecido. Com a chave de IA configurada (⚙ Configurações), a IA lê a lista';
      cx.style.display = 'none';
      document.getElementById('btn-criar-reuniao').disabled = true;
      return;
    }

    const problemas = conferirLeitura(itens);
    const ia = viaIA?.imagem
      ? ` · PDF sem texto legível: lista lida pela IA na imagem das páginas e conferida na base da Câmara — confira os números com o documento${viaIA.semConferir.length ? `; descrição NÃO bate com a ementa no(s) item(ns) ${viaIA.semConferir.join(', ')}` : ''}${viaIA.pendentes.length ? `; item(ns) ${viaIA.pendentes.join(', ')} sem proposição confirmada` : ''}${viaIA.parouEm ? `; A LEITURA PAROU no item ${viaIA.parouEm - 1}: a IA não respondeu, e os itens do ${viaIA.parouEm} em diante NÃO foram lidos — carregue o PDF de novo antes de criar a reunião` : ''}`
      : viaIA?.recuperados.length ? ` · item(ns) ${viaIA.recuperados.join(', ')} lido(s) pela IA — confira` : '';
    label.textContent = problemas.length
      ? `⚠ ${file.name} — ${itens.length} itens, ${props.length} proposições${ia}. Confira: ${problemas.join('; ')}${app.config.apiKey ? '' : ' (com a chave de IA configurada, eu tentaria ler esses itens)'}`
      : `${ia ? '⚠' : '✓'} ${file.name} — ${itens.length} itens, ${props.length} proposições${ia}`;
    lista.innerHTML = props.map(p => `<span class="lid-tag">${esc(p.chave)}</span>`).join('');
    cx.style.display = 'block';
    document.getElementById('btn-criar-reuniao').disabled = false;

    // Sugere o título a partir do nome do arquivo ("2026.7.7 – Reunião de Líderes")
    const campo = document.getElementById('reuniao-titulo');
    if (!campo.value.trim()) {
      const m = file.name.match(/(\d{4})[.\-_](\d{1,2})[.\-_](\d{1,2})/);
      campo.value = m
        ? `Reunião de Líderes – ${String(m[3]).padStart(2, '0')}/${String(m[2]).padStart(2, '0')}/${m[1]}`
        : `Reunião de Líderes – ${new Date().toLocaleDateString('pt-BR')}`;
    }
  } catch (err) {
    label.textContent = `✗ Erro ao ler PDF: ${err.message}`;
    document.getElementById('btn-criar-reuniao').disabled = true;
  }
}

async function criarReuniao() {
  if (!_bufferPDF?.props?.length) return;

  const titulo = document.getElementById('reuniao-titulo').value.trim()
    || `Reunião de Líderes – ${new Date().toLocaleDateString('pt-BR')}`;

  app.reuniao = {
    id:     `lid-${Date.now()}`,
    titulo,
    arquivo: _bufferPDF.nome,
    criada: new Date().toISOString(),
    itens: _bufferPDF.props.map((p, i) => ({
      ordem:         i + 1,
      numItem:       p.item.num,
      chave:         p.chave,
      sigla:         p.sigla,
      numero:        p.numero,
      ano:           p.ano,
      ehPrincipal:   p.ehPrincipal,
      celulaProp:    p.item.prop,
      marcador:      marcadorDoItem(p.item.prop),
      autoriaPdf:    p.item.autoria,
      regimePdf:     p.item.regime,
      descricaoPdf:  p.item.descricao,
      extrasPdf:     p.item.extras || {},   // Relator / Parecer / Solicitações de Pauta, quando a lista traz
      lidoPorIA:     !!p.item.lidoPorIA,
      avisoTeor:     p.item.lidoPorIA ? (p.item.avisoLeitura || AVISO_LIDO_POR_IA) : '',
      idCamara:      null,
      ementa:        '',
      autoresApi:    [],
      urlInteiroTeor: null,
      objetivo:      '',
      justificativa: '',
      situacao:      '',
      comissoes:     '',
      relatoria:     '',
      comparativo:   '',
      apensacao:     '',
      papel:         null,
      autoriaPodemos: false,
      autoriaPrincipalPodemos: false,
      relatorPodemos: false,
      parecer:       '',
      senado:        '',
      parecerPlen:   null,
      emendaSenado:  null,
      cenario:       0,
      cenarioNome:   '',
      status:        'pendente',
      erro:          '',
    })),
  };

  fecharModal('modal-nova-reuniao');
  app.selecionados.clear();
  atualizarSidebar();
  renderizarTabela();
  mostrarTela('tela-lista');
  document.getElementById('lid-action-bar').style.display = 'flex';

  mostrarToast(`${app.reuniao.itens.length} proposições. Buscando dados na Câmara...`, '');
  await carregarDadosCamara(app.reuniao.itens);
  renderizarTabela();
  atualizarSidebar();
  // Salva já na importação: os dados apurados na Câmara (e o que veio da lista) não ficam só na tela.
  const salvo = await salvarReuniao({ auto: true }).catch(e => ({ ok: false, erro: e.message }));
  mostrarToast(`Dados carregados${salvo?.ok ? ' e reunião salva' : ''}. Clique em "Resumir Todas" para gerar os resumos por IA.`
    + (salvo && !salvo.ok ? ` (Firebase: ${salvo.erro} — salva só neste navegador)` : ''), salvo?.ok ? 'sucesso' : 'aviso');
}

// ============================================================
//  DADOS ABERTOS DA CÂMARA
// ============================================================
async function carregarDadosCamara(itens) {
  let feitos = 0;
  await mapLimit(itens, 6, async it => {
    try {
      await carregarDadosDaProposicao(it);
      it.status = it.status === 'ok' ? 'ok' : 'dados';
      it.erro = '';
    } catch (e) {
      it.erro = `Dados da Câmara: ${e.message}`;
      it.status = 'erro';
    }
    atualizarProgresso(++feitos, itens.length, 'Consultando a Câmara');
  });
  atualizarProgresso(0, 0);
}

// API de Dados Abertos FORA DO AR (10/11/2026: 503/504 o dia inteiro): a
// primeira consulta de cada item falhava e TODO resumo morria antes da IA —
// "peço para resumir e não vem nada". O webservice do portal
// (SitCamaraWS/ObterProposicao, o mesmo que o módulo de Plenário usa) segue no
// ar e dá o essencial para o resumo: id, ementa, autor com partido, situação e
// o inteiro teor. O que só a API dá (tramitação, relatoria, pareceres,
// apensados) fica declarado como NÃO APURADO, nunca como fato.
let _apiForaAte = 0;   // depois de uma falha, 2 min direto pelo portal (sem esperar a API em cada item)
const API_FORA_MS = 2 * 60e3;

async function carregarDadosDaProposicao(it) {
  let item;
  try {
    if (Date.now() < _apiForaAte) throw new Error('API de Dados Abertos fora do ar');
    const res = await fetch(`${API_BASE}/proposicoes?siglaTipo=${it.sigla}&numero=${it.numero}&ano=${it.ano}&itens=1`,
      typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(20000) } : {});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    item = (await res.json()).dados?.[0];
  } catch (e) {
    if (Date.now() >= _apiForaAte) _apiForaAte = Date.now() + API_FORA_MS;
    return carregarDadosPeloPortal(it, e);
  }
  if (!item) throw new Error('proposição não localizada');
  it.idCamara = item.id;
  it.dadosPeloPortal = false;

  // O endpoint de LISTA não traz urlInteiroTeor nem statusProposicao; o DETALHE traz.
  let detalhe = item;
  try {
    const rd = await fetch(`${API_BASE}/proposicoes/${item.id}`);
    if (rd.ok) detalhe = (await rd.json()).dados || item;
  } catch (_) {}
  it.ementa         = detalhe.ementa || item.ementa || '';
  it.urlInteiroTeor = detalhe.urlInteiroTeor || null;
  it.situacaoApi    = detalhe.statusProposicao?.descricaoSituacao || '';

  const autores = await autoresDetalhados(item.id);
  it.autoresApi = autores.map(a => a.nome).filter(Boolean).slice(0, 5);
  const podeAut = autores.filter(a => a.isPodemos);
  it.autoriaPodemos = podeAut.length > 0;
  it.autoresPodemos = podeAut.map(a => a.nome).filter(Boolean);
  // 1º signatário (ordemAssinatura = 1) = autoria; assinou depois = coautoria.
  const temOrdem = autores.some(a => Number.isFinite(Number(a.ordem)));
  it.autoriaPrincipalPodemos = temOrdem ? podeAut.some(a => Number(a.ordem) === 1) : podeAut.length > 0;
  it.autoresPodemosPapel = papeisPodemos(autores);

  const trams = await buscarTramitacoes(item.id);
  // Consulta falhada não vira fato: dizer "não há requerimento de urgência"
  // porque a API caiu seria informação errada na mesa do líder.
  if (!trams) {
    it.situacao  = 'Não apurada — a consulta de tramitação na Câmara falhou; refaça a busca antes de usar.';
    it.situacaoFalhou = true;
    it.relatoria = '';   // não apurada (a consulta falhou)
    it.despachos = it.despachos || [];
  } else {
    it.situacao  = situacaoDe(trams, it.regimePdf);
    it.situacaoFalhou = false;
    it.relatoria = await relatoriaDe(trams, detalhe.statusProposicao);
    it.despachos = despachosDeComissao(trams, detalhe.statusProposicao);
  }

  it.papel = await papelDe(detalhe, trams || []);
  it.apensadosPodemos = [];
  if (!it.papel.apensada && it.papel.temApensados) {
    const ap = await apensadosDoPodemos(item.id);
    it.apensadosPodemos = ap.achados;
    it.apensadosVarreduraLimitada = ap.truncado;
  }
  const req = await alvoDoREQ(it);
  it.apensacao = [frasePapel(it), fraseUrgenciaREQ(it, req),
    linhaApensadosPodemos(apensadosPodemosValidos(it), autoresDoApensado),
    it.apensadosVarreduraLimitada
      ? `Varredura de apensados limitada aos ${MAX_APENSADOS_VARRIDOS} mais recentes.` : '',
  ].filter(Boolean).join('\n');

  const relacionados = await buscarDocumentosRelacionados(item.id, it.sigla);
  it.parecerPlen  = parecerPlenarioDe(relacionados);
  it.emendaSenado = emendaSenadoDe(relacionados);
  it.sbtComissao  = substitutivoComissaoDe(relacionados);
  it.subemenda    = subemendaDe(relacionados);
  it.especial     = it.sigla === 'PEC'
    ? comUrl(relacionados.filter(d => ehComissaoEspecial(d) && ['PRL', 'SBT-A', 'SBT'].includes(d.tipo))) : [];
  it.cenario      = cenarioDe(it, relacionados);
  it.cenarioNome  = NOME_CENARIO[it.cenario] || '';
  it.parecerFato  = fraseDoParecer(it.parecerPlen);
  it.senadoFato   = fraseDaEmendaSenado(it.emendaSenado);
  if (!it.parecer) it.parecer = it.parecerFato;
  if (!it.senado)  it.senado  = it.senadoFato;
  // Designação antiga pode não ter ficado registrada como tramitação de PLEN;
  // o parecer nomeia o relator e serve de segunda via.
  if (it.relatoria === 'Sem indicação' && it.parecerPlen?.relator) {
    it.relatoria = `${it.parecerPlen.relator} (parecer de ${dataBR(it.parecerPlen.data)})`;
  }
  situacaoDaMpv(it);
  it.relatoria = comporRelatoria(it, it.relatoria);
  it.comissaoMistaPodemos = await comissaoMistaPodemos(it);
  it.solicitacaoPodemos = await solicitacaoPodemos(it);
  it.fatosV = FATOS_V;   // fatos apurados nesta versão (ver CURA DE REUNIÕES ANTIGAS)
}

/** Ficha da proposição no webservice do portal → campos (texto XML, sem DOM: roda igual no teste). */
function fichaDoPortal(xml) {
  const tag = t => { const m = new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`).exec(String(xml || '')); return m ? m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim() : ''; };
  const link = tag('LinkInteiroTeor');
  return {
    id: parseInt(tag('idProposicao'), 10) || null,
    ementa: tag('Ementa'), autor: tag('Autor'), partidoAutor: tag('partidoAutor'), ufAutor: tag('ufAutor'),
    situacao: tag('Situacao'), regime: tag('RegimeTramitacao'),
    despacho: tag('UltimoDespacho'), dataDespacho: (/<UltimoDespacho\s+Data="([^"]*)"/.exec(String(xml || '')) || [])[1] || '',
    urlInteiroTeor: link ? link.replace(/^https?:\/\/www\.camara\.(?:gov|leg)\.br\//i, 'https://www.camara.leg.br/') : null,
  };
}

// Busca do portal (busca-api, a mesma do módulo de Plenário): por proposição
// traz o id, a ementa, o inteiro teor, os AUTORES com partido e ordem de
// assinatura e o pai da apensação (codProposicaoApensadaPai) — o que permite
// montar a árvore de apensados e achar os de autoria do Podemos sem a API.
async function buscaPortal(q, { paginas = 1 } = {}) {
  const out = [];
  for (let pagina = 1; pagina <= paginas; pagina++) {
    const r = await fetch('https://www.camara.leg.br/busca-api/api/v1/busca/proposicoes/_search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ order: 'relevancia', pagina, q }),
      ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(15000) } : {}),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} na busca do portal`);
    const j = await r.json();
    const hits = ((j.hits || {}).hits || []).map(h => h._source || {});
    out.push(...hits);
    const total = Number(j.hits?.total?.value ?? j.hits?.total ?? 0);
    if (!hits.length || out.length >= total) break;
  }
  return out;
}
/** "Apensado ao PL 678/2024" / "Apensada à PEC 82/2007" → "PL 678/2024" (a situação do portal). */
const principalDaSituacao = sit => { const m = /^\s*apensad[oa]\s+(?:à|ao|a)\s+([A-Z]+\s+\d+\/\d{4})\s*$/i.exec(String(sit || '')); return m ? m[1].toUpperCase() : null; };
const urlTeorPortal = cod => (cod ? `https://www.camara.leg.br/proposicoesWeb/prop_mostrarintegra?codteor=${cod}` : null);
const autoresDaBusca = h => (h.autores || []).slice().sort((a, b) => (a.numSequencial || 99) - (b.numSequencial || 99));

/** Filhos diretos na busca do portal. DOIS critérios, porque nenhum basta sozinho —
 *  CONFERIDO em 10/11/2026: a PEC 17/2024 está "Apensada à PEC 82/2007", mas o
 *  codProposicaoApensadaPai dela vem 0, e a busca por esse campo só achava a
 *  PEC 452/2009; pela situação vêm as duas. */
async function filhosNoPortal(h) {
  const nome = `${String(h.siglaProposicao).toUpperCase()} ${h.numero}/${h.ano}`;
  const [porPai, porSituacao] = await Promise.all([
    buscaPortal(`codProposicaoApensadaPai:${h.id}`, { paginas: 5 }),
    buscaPortal(`situacaoProposicao:"${nome}"`, { paginas: 5 }),
  ]);
  return [...porPai, ...porSituacao.filter(x => principalDaSituacao(x.situacaoProposicao) === nome)];
}

/** Árvore de apensados pela busca do portal (nível a nível, até 6 níveis / 80 proposições). */
async function arvoreApensadosPortal(raiz) {
  const vistos = new Set([Number(raiz.id)]), out = [];
  let nivel = [raiz], truncado = false;
  for (let prof = 0; prof < 6 && nivel.length; prof++) {
    const filhos = (await Promise.all(nivel.map(filhosNoPortal))).flat();
    nivel = [];
    for (const h of filhos) {
      if (!h.id || vistos.has(h.id)) continue;
      if (out.length >= 80) { truncado = true; break; }
      vistos.add(h.id); nivel.push(h); out.push(h);
    }
  }
  return { apensados: out, truncado };
}

// ---------- Contingência dos FATOS pelo portal (API fora) ----------
// Situação da urgência, relatoria de Plenário e parecer de Plenário saem das
// MESMAS regras de sempre (situacaoDe, relatoriaDe, parecerPlenarioDe); muda
// só a fonte: a ficha de tramitação e o histórico de pareceres do portal,
// convertidos no formato da API. Conferido em 10/11/2026 no PL 4675/2025:
// "18/03/2026 Plenário ( PLEN ) Aprovado o requerimento nº 4612/2025 …
// urgência", "07/10/2025 Plenário ( PLEN ) Designado Relator, Dep. Aliel
// Machado (PV-PR)." e "PRLP 1 => PL 4675/2025 · 08/07/2026 · Aliel Machado".
const textoHtml = h => String(h || '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&([a-z]+);/gi, (m, n) => ({ aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', atilde: 'ã', otilde: 'õ', ccedil: 'ç', acirc: 'â', ecirc: 'ê', ocirc: 'ô', agrave: 'à', Aacute: 'Á', Eacute: 'É', Uacute: 'Ú', Ccedil: 'Ç', Atilde: 'Ã', ordm: 'º', amp: '&' })[n] || m)
  .replace(/\s+/g, ' ').trim();
const isoDeBR = d => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(d || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

/** Ficha de tramitação (HTML do portal) → tramitações no formato da API, em ordem cronológica. */
function tramitacoesDaFicha(html) {
  const out = [], vistos = new Set();
  for (const tr of String(html || '').split(/<tr\b/i).slice(1)) {
    const data = /<td[^>]*>\s*(\d{2}\/\d{2}\/\d{4})\s*<\/td>/i.exec(tr);
    const org = /<strong>([\s\S]*?)<\/strong>/i.exec(tr);
    const lis = [...tr.matchAll(/<li[^>]*class="[^"]*liTabelaTramitacoes[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)].map(m => textoHtml(m[1].replace(/<a[\s\S]*?<\/a>/gi, ' ')));
    if (!data || !org || !lis.length) continue;
    const orgao = textoHtml(org[1]);
    const sigla = (/\(\s*([A-Z0-9-]+)\s*\)\s*$/.exec(orgao) || [])[1] || '';
    const despacho = lis.filter(Boolean).join(' ');
    const teor = /href="([^"]*prop_mostrarintegra[^"]*)"/i.exec(tr);
    const chave = `${data[1]}|${sigla}|${despacho}`;
    if (!despacho || vistos.has(chave)) continue;   // a "Última Ação Legislativa" repete uma linha
    vistos.add(chave);
    out.push({
      dataHora: isoDeBR(data[1]), siglaOrgao: sigla, despacho,
      // A API classifica cada tramitação; o portal só traz o texto. As regras
      // de relatoria olham a classificação "Designação de Relator".
      // ("Aprovado o requerimento nº 4612/2025,do Sr. Fulano, que solicita urgência" — o "Sr." tem ponto,
      // e a regra pelo despacho exige texto sem ponto entre "requerimento" e "urgência").
      descricaoTramitacao: /^designad[oa]\s+relator/i.test(despacho) ? 'Designação de Relator'
        : /^aprovad[oa]\s+o\s+requerimento[\s\S]{0,200}?urg[êe]ncia/i.test(despacho) ? 'Aprovação de Urgência' : '',
      url: teor ? new URL(teor[1].replace(/&amp;/g, '&'), 'https://www.camara.leg.br/proposicoesWeb/').toString() : null,
    });
  }
  return out.sort((a, b) => a.dataHora.localeCompare(b.dataHora));
}

/** Peças da volta do Senado registradas na ficha, com o inteiro teor: EMS ("Apresentação da EMS n. …
 *  (Emenda/Substitutivo do Senado)"), autógrafo ("Apresentação do Autógrafo") e redação final
 *  ("Apresentação da RDF n. …") — conferido no PL 2979/2023. Os pareceres vêm do histórico de pareceres. */
function documentosDaFicha(trams) {
  const out = [];
  for (const t of trams || []) {
    if (!t.url) continue;
    // A volta do Senado tem três redações na ficha (conferidas em 10/11/2026):
    // "Apresentação da EMS n. …" (PL 2979/2023), "Recebido Ofício … que comunica que o
    // Senado Federal aprovou, em revisão, nos termos do substitutivo em anexo" (PL 3099/2019)
    // e "Apresentação do PL n. … pelo Senado Federal, que "Substitutivo do Senado …"" (PL 4558/2019).
    const voltaDoSenado = /Apresenta[çc][ãa]o d[ao]\s+EMS\b/i.test(t.despacho)
      || /Senado Federal aprovou[\s\S]{0,80}?(?:emenda|substitutivo)/i.test(t.despacho)
      || /pelo Senado Federal,?\s+que\s*["“]?\s*(?:Emendas?|Substitutivo) do Senado/i.test(t.despacho);
    const tipo = voltaDoSenado ? 'EMS'
      : /Apresenta[çc][ãa]o do\s+Aut[óo]grafo/i.test(t.despacho) ? 'AA'
      : /Apresenta[çc][ãa]o da\s+RDF\b/i.test(t.despacho) ? 'RDF' : null;
    if (tipo) out.push({ tipo, data: t.dataHora, orgao: t.siglaOrgao, ementa: t.despacho, url: t.url, apresentacaoEms: /Apresenta[çc][ãa]o d[ao]\s+EMS\b/i.test(t.despacho) });
  }
  // No mesmo dia a ficha pode trazer o ofício do Senado E a "Apresentação da EMS"
  // (PL 2979/2023, 16/07/2026): a peça a confrontar é a EMS, não o ofício.
  return out.filter(d => d.tipo !== 'EMS' || d.apresentacaoEms || !out.some(x => x.apresentacaoEms && x.data === d.data));
}

/** Histórico de Pareceres, Substitutivos e Votos (HTML do portal) → documentos no formato de buscarDocumentosRelacionados. */
function documentosDaPaginaPareceres(html) {
  const out = [];
  const secoes = String(html || '').split(/<h4[^>]*>/i).slice(1);
  for (const sec of secoes) {
    const titulo = textoHtml(sec.split(/<\/h4>/i)[0]);
    const orgao = (/\(\s*([A-Z0-9-]+)\s*\)\s*$/.exec(titulo) || [])[1] || '';
    for (const tr of sec.split(/<tr\b/i).slice(1)) {
      const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1]);
      if (tds.length < 5) continue;
      const tipo = (/^([A-Z][A-Z-]*)\s+\d/.exec(textoHtml(tds[0])) || [])[1];
      if (!tipo) continue;
      const link = /href="([^"]*prop_mostrarintegra[^"]*)"/i.exec(tds[4]);
      out.push({
        tipo, orgao, data: isoDeBR(textoHtml(tds[2])), autor: textoHtml(tds[3]),
        ementa: textoHtml(tds[4].replace(/<a[\s\S]*?<\/a>/gi, ' ')),
        url: link ? new URL(link[1].replace(/&amp;/g, '&'), 'https://www.camara.leg.br/proposicoesWeb/').toString() : null,
      });
    }
  }
  return out;
}

/** HTML de uma página da Câmara: direto e, sem CORS, pelos proxies dos outros painéis. `valido` confere que é a página certa. */
async function baixarHtmlCamara(url, valido) {
  const vias = [() => fetch(url, { redirect: 'follow' }), () => fetch(WORKER + encodeURIComponent(url)), () => fetch(CODETABS + encodeURIComponent(url))];
  for (const tentar of vias) {
    try {
      const r = await tentar();
      if (!r.ok) continue;
      const h = await r.text();
      if (valido(h)) return h;
    } catch (_) { /* próxima via */ }
  }
  return null;
}

/** Situação da urgência, relatoria e parecer de Plenário pelo portal. Devolve o que conseguiu apurar. */
async function apurarFatosPeloPortal(it) {
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  const [ficha, pareceres] = await Promise.all([
    baixarHtmlCamara(`${base}fichadetramitacao?idProposicao=${it.idCamara}`, h => /liTabelaTramitacoes/.test(h)),
    baixarHtmlCamara(`${base}prop_pareceres_substitutivos_votos?idProposicao=${it.idCamara}`, h => /Pareceres, Substitutivos e Votos/i.test(textoHtml(h.slice(0, 200000)))),
  ]);
  const trams = ficha ? tramitacoesDaFicha(ficha) : null;
  const apurado = { tramitacao: !!(trams && trams.length), pareceres: pareceres != null };
  // EMS/autógrafo/RDF (da ficha) + pareceres e substitutivos (do histórico): os documentos da API.
  const docs = [...(apurado.pareceres ? documentosDaPaginaPareceres(pareceres) : []), ...(apurado.tramitacao ? documentosDaFicha(trams) : [])];
  if (apurado.tramitacao) {
    it.situacao       = situacaoDe(trams, it.regimePdf);
    it.situacaoFalhou = false;
    it.relatoria      = await relatoriaDe(trams, null);
    it.despachos      = despachosDeComissao(trams, null);
  }
  if (apurado.tramitacao) {
    it.emendaSenado = emendaSenadoDe(docs);
    it.senadoFato   = fraseDaEmendaSenado(it.emendaSenado);
    it.senado       = it.senadoFato;
  }
  if (apurado.tramitacao || apurado.pareceres) {
    it.cenario     = cenarioDe(it, docs);
    it.cenarioNome = NOME_CENARIO[it.cenario] || '';
  }
  if (apurado.pareceres) {
    it.parecerPlen = parecerPlenarioDe(docs);
    it.sbtComissao = substitutivoComissaoDe(docs);
    it.subemenda   = subemendaDe(docs);
    it.especial    = it.sigla === 'PEC' ? comUrl(docs.filter(d => ehComissaoEspecial(d) && ['PRL', 'SBT-A', 'SBT'].includes(d.tipo))) : [];
    it.parecerFato = fraseDoParecer(it.parecerPlen);
    it.parecer     = it.parecerFato;
    if (it.relatoria === 'Sem indicação' && it.parecerPlen?.relator) {
      it.relatoria = `${it.parecerPlen.relator} (parecer de ${dataBR(it.parecerPlen.data)})`;
    }
  }
  if (apurado.tramitacao || apurado.pareceres) it.relatorPodemos = ehRelatorPodemos(it.relatoria);
  return apurado;
}

async function carregarDadosPeloPortal(it, erroApi) {
  let hit = null;
  try {
    hit = (await buscaPortal(`siglaProposicao:${it.sigla} AND numero:${parseInt(it.numero, 10)} AND ano:${it.ano}`))
      .find(h => String(h.siglaProposicao).toUpperCase() === it.sigla && Number(h.numero) === Number(it.numero) && Number(h.ano) === Number(it.ano)) || null;
  } catch (_) { /* segunda via: o webservice */ }
  let f = null;
  if (!hit) {
    const url = `https://www.camara.leg.br/SitCamaraWS/Proposicoes.asmx/ObterProposicao?tipo=${encodeURIComponent(it.sigla)}&numero=${it.numero}&ano=${it.ano}`;
    try {
      const r = await fetch(url, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(20000) } : {});
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      f = fichaDoPortal(await r.text());
    } catch (e) {
      throw new Error(`API da Câmara fora do ar (${erroApi.message}) e o portal também falhou (${e.message})`);
    }
    if (!f.id) throw new Error('proposição não localizada (API fora do ar; o portal não a encontrou)');
  }
  const naoApurado = 'Não apurada — a API de Dados Abertos da Câmara está fora do ar; refaça a busca quando ela voltar, antes de usar.';
  it.situacao       = naoApurado;
  it.situacaoFalhou = true;
  it.relatoria      = '';   // não apurada até a ficha do portal responder
  it.despachos      = [];
  it.parecerPlen = null; it.emendaSenado = null; it.sbtComissao = null; it.subemenda = null; it.especial = [];
  it.relatorPodemos = false;
  it.dadosPeloPortal = true;
  it.apensadosPodemos = [];
  it.apensadosVarreduraLimitada = false;

  if (hit) {
    it.idCamara       = hit.id;
    it.ementa         = hit.ementa || '';
    it.urlInteiroTeor = urlTeorPortal(hit.codArquivoTeor);
    it.situacaoApi    = hit.situacaoProposicao || '';
    const autores = autoresDaBusca(hit);
    it.autoresApi     = autores.map(a => a.nome + (a.siglaPartido ? ` (${a.siglaPartido}${a.siglaUF ? '-' + a.siglaUF : ''})` : '')).filter(Boolean).slice(0, 5);
    // O partido da busca é o da ÉPOCA da autoria: confere com a bancada de hoje (sem ela, fica o da busca).
    const bancadaHoje = await bancadaPodemos({ semApi: true }).catch(() => null);
    const naBancada = a => !bancadaHoje || bancadaHoje.has(nomeChave(a.nome));
    const pode = autores.filter(a => String(a.siglaPartido).toUpperCase() === SIGLA_PODEMOS && naBancada(a));
    it.autoriaPodemos = pode.length > 0;
    it.autoresPodemos = pode.map(a => a.nome);
    // 1º signatário (numSequencial = 1) = autoria; assinou depois = coautoria — o mesmo critério da API.
    it.autoriaPrincipalPodemos = pode.some(a => Number(a.numSequencial) === 1);
    it.autoresPodemosPapel = { autor: pode.filter(a => Number(a.numSequencial) === 1).map(a => a.nome), coautores: pode.filter(a => Number(a.numSequencial) !== 1).map(a => a.nome) };
    // Apensação e apensados do Podemos — apurados pela busca, como fato.
    let apensacaoFato = '';
    const principalSit = principalDaSituacao(hit.situacaoProposicao);
    if (hit.codProposicaoApensadaPai || principalSit) {
      it.papel = { apensada: true, principal: principalSit || (hit.txtNomeProposicaoApensadaPai || '').replace(/\s+/g, ' ').trim() || null };
    } else {
      let arv = null;
      try { arv = await arvoreApensadosPortal(hit); } catch (_) { /* fica não apurado */ }
      if (arv) {
        it.papel = { apensada: false, temApensados: arv.apensados.length > 0 };
        it.apensadosPodemos = arv.apensados
          .map(h => {
            const pode = autoresDaBusca(h).filter(a => String(a.siglaPartido).toUpperCase() === SIGLA_PODEMOS && naBancada(a));
            const primeiro = pode.filter(a => Number(a.numSequencial) === 1).map(a => a.nome);
            return { chave: `${String(h.siglaProposicao).toUpperCase()} ${h.numero}/${h.ano}`, autores: pode.map(a => a.nome), primeiroPodemos: primeiro.length > 0, autorPodemos: primeiro[0] || '' };
          })
          .filter(a => a.autores.length);
        it.apensadosVarreduraLimitada = arv.truncado;
      } else {
        it.papel = { apensada: false, temApensados: false, naoApurado: true };
        apensacaoFato = 'Apensados não apurados (API e busca do portal fora do ar).';
      }
    }
    it.apensacao = [apensacaoFato || frasePapel(it),
      linhaApensadosPodemos(apensadosPodemosValidos(it), autoresDoApensado),
      it.apensadosVarreduraLimitada ? 'Varredura de apensados limitada às 80 primeiras.' : '',
      '(Apensação pela busca do portal; API da Câmara fora do ar.)',
    ].filter(Boolean).join('\n');
  } else {
    it.idCamara       = f.id;
    it.ementa         = f.ementa;
    it.urlInteiroTeor = f.urlInteiroTeor;
    it.situacaoApi    = f.situacao;
    it.autoresApi     = f.autor ? [f.autor + (f.partidoAutor ? ` (${f.partidoAutor}${f.ufAutor ? '-' + f.ufAutor : ''})` : '')] : [];
    // O webservice só traz o 1º autor: Podemos nele é autoria; coautoria não é apurável aqui.
    it.autoriaPodemos = it.autoriaPrincipalPodemos = String(f.partidoAutor).toUpperCase() === SIGLA_PODEMOS;
    it.autoresPodemos = it.autoriaPodemos ? [f.autor] : [];
    // O webservice deixa idProposicaoPrincipal vazio mesmo em apensada (conferido no
    // PL 2561/2024): apensação NÃO se deduz daqui. Vai o último despacho, que é fato da fonte.
    it.papel     = { apensada: false, temApensados: false, naoApurado: true };
    it.apensacao = 'Apensação e apensados do Podemos NÃO apurados (API e busca do portal fora do ar).'
      + (f.despacho ? ` Último despacho no portal${f.dataDespacho ? ` (${f.dataDespacho})` : ''}: ${f.despacho}` : '');
  }
  it.cenario      = cenarioDe(it, []);
  it.cenarioNome  = NOME_CENARIO[it.cenario] || '';
  it.parecerFato  = 'Não apurado (API fora do ar).';
  it.senadoFato   = 'Não apurado (API fora do ar).';
  it.parecer      = it.parecerFato;
  it.senado       = it.senadoFato;
  // Situação da urgência, relatoria e parecer: contingência pela ficha e pelos pareceres do portal.
  let apurado = { tramitacao: false, pareceres: false };
  try { apurado = await apurarFatosPeloPortal(it); } catch (_) { /* ficam não apurados */ }
  it.portalApurou = apurado;
  situacaoDaMpv(it);
  it.relatoria = comporRelatoria(it, it.relatoria);
  it.comissaoMistaPodemos = await comissaoMistaPodemos(it);
  it.solicitacaoPodemos = await solicitacaoPodemos(it);
  it.fatosV = FATOS_V;   // fatos apurados nesta versão (ver CURA DE REUNIÕES ANTIGAS)
}

// ---------- AUTORIA E RELATORIA DO PODEMOS ----------
// Mesmo critério do módulo de Plenário (analise.js): partido do deputado na
// ficha dos Dados Abertos, sigla PODE.
const SIGLA_PODEMOS = 'PODE';
const _cacheDeputado = new Map();   // idDep → { nome, siglaPartido } — o mesmo autor assina várias

const _legislaturaHoje = (d = new Date()) => Math.floor(((d.getMonth() >= 1 ? d.getFullYear() : d.getFullYear() - 1) - 1795) / 4);   // 57ª desde 1º/fev/2023; em janeiro, a anterior
async function infoDeputado(idDep) {
  if (_cacheDeputado.has(idDep)) return _cacheDeputado.get(idDep);
  let info = null;
  try {
    const r = await fetch(`${API_BASE}/deputados/${idDep}`);
    if (r.ok) {
      const us = (await r.json()).dados?.ultimoStatus || {};
      // ex-deputado segue com o último partido na ficha da Câmara: só conta o da legislatura em curso
      const leg = Number(us.idLegislatura) || null;
      info = { nome: us.nome, siglaPartido: us.siglaPartido, siglaUf: us.siglaUf, foraDaLegislatura: !leg || leg < _legislaturaHoje() };
    }
  } catch (_) { /* fica sem partido */ }
  _cacheDeputado.set(idDep, info);
  return info;
}

/** Os nomes do Podemos entre os autores, separados em autor (1º signatário) e coautores — o critério do botão
 *  do Plenário. Sem ordem de assinatura não dá para distinguir: todos entram como autores. */
function papeisPodemos(autores) {
  const pode = (autores || []).filter(a => a.isPodemos && a.nome)
    .sort((x, y) => (Number(x.ordem) || 999) - (Number(y.ordem) || 999));
  if (!(autores || []).some(a => Number.isFinite(Number(a.ordem)))) return { autor: pode.map(a => a.nome), coautores: [] };
  return { autor: pode.filter(a => Number(a.ordem) === 1).map(a => a.nome), coautores: pode.filter(a => Number(a.ordem) !== 1).map(a => a.nome) };
}

async function autoresDetalhados(idProp) {
  let dados = [];
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idProp}/autores`);
    if (r.ok) dados = (await r.json()).dados || [];
  } catch (_) { return []; }
  const out = [];
  for (const a of dados) {
    const m = (a.uri || '').match(/\/deputados\/(\d+)/);
    if (!m) { out.push({ nome: a.nome, ordem: a.ordemAssinatura, isPodemos: false }); continue; }
    const info = await infoDeputado(m[1]);
    out.push({
      nome: a.nome || info?.nome,
      ordem: a.ordemAssinatura,
      isPodemos: info?.siglaPartido === SIGLA_PODEMOS && !info.foraDaLegislatura,
    });
  }
  return out;
}

// ---------- Apensados do Podemos ----------
// A lista da reunião nomeia o principal, mas um apensado do Podemos que ela
// NÃO nomeia é exatamente o que a Liderança precisa saber. O Plenário resolve
// a cadeia de apensamento inteira (raiz por raiz); aqui, com até 73 matérias e
// relacionadas na casa das centenas, a varredura é DELIBERADAMENTE menor:
//   · só roda quando as tramitações registram apensados (papelDe já detecta);
//   · só apensado DIRETO (uriPropPrincipal apontando para a matéria da lista —
//     cadeia A→B→principal fica de fora);
//   · teto de candidatos, DECLARADO na célula quando estourar.
const TIPOS_PROPOSICAO = new Set(['PL', 'PLP', 'PEC', 'PDL', 'PDC', 'PDS', 'PRC', 'MPV']);
const MAX_APENSADOS_VARRIDOS = 15;
const _cacheDetalheProp = new Map();

async function detalheProp(id) {
  if (_cacheDetalheProp.has(id)) return _cacheDetalheProp.get(id);
  let d = null;
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${id}`);
    if (r.ok) d = (await r.json()).dados || null;
  } catch (_) { /* fica sem */ }
  _cacheDetalheProp.set(id, d);
  return d;
}

async function apensadosDoPodemos(idCamara) {
  let rel = [];
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idCamara}/relacionadas`);
    if (r.ok) rel = (await r.json()).dados || [];
  } catch (_) { return { achados: [], truncado: false }; }

  const candidatos = rel.filter(x => TIPOS_PROPOSICAO.has(x.siglaTipo));
  // Os últimos são as apensações mais recentes — as mais prováveis de importar.
  const varridos = candidatos.slice(-MAX_APENSADOS_VARRIDOS);
  const achados = [];
  for (const r of varridos) {
    const d = await detalheProp(r.id);
    if (!d?.uriPropPrincipal) continue;
    if (Number(String(d.uriPropPrincipal).split('/').pop()) !== Number(idCamara)) continue;
    const autores = await autoresDetalhados(r.id);
    const pode = autores.filter(a => a.isPodemos);
    if (pode.length) {
      const primeiro = papeisPodemos(autores).autor;
      achados.push({ chave: `${r.siglaTipo} ${r.numero}/${r.ano}`, autores: pode.map(a => a.nome), primeiroPodemos: primeiro.length > 0, autorPodemos: primeiro[0] || '' });
    }
  }
  return { achados, truncado: candidatos.length > varridos.length };
}

/** A relatoria já sai formatada com o partido entre parênteses — "(PODE-MG)"
 *  vindo da ficha, do despacho ou da ementa do parecer. */
const ehRelatorPodemos = rel => /\(PODE(?:MOS)?\b/i.test(String(rel || ''));

// ---------- RELATORIA: DESIGNADO × PEDIDO (coluna "Relator" da lista) ----------
// Desde 10/11/2026 a lista traz a coluna Relator com dois tipos de informação
// que NÃO se confundem: "DESIGNAÇÃO: Aliel Machado (PV-PR), em 07/10/2025" (o
// relator já designado) e "PEDIDO: Julia Zanatta solicitou relatoria" /
// "PEDIDO: PCdoB indicou Lídice da Mata" (alguém pediu a relatoria; ninguém
// foi designado por isso). A coluna Relatoria de Plenário mostra os dois,
// rotulados. O designado vem da Câmara (tramitação); da lista só se a Câmara
// não tiver designação. A marca "Relatoria Podemos" olha SÓ o designado.
function relatoriaDaLista(celula) {
  const partes = String(celula || '').split(/\b(DESIGNA[ÇC][ÃA]O|PEDIDO)\s*:\s*/i);
  const out = { designacao: '', pedidos: [], outros: [] };
  // Sem DESIGNAÇÃO/PEDIDO: nas MPV a célula traz a COMISSÃO MISTA ("Presidente: Sen. … Relator: Dep. …")
  // — não é relatoria de Plenário, vai rotulada à parte e não vira "designado".
  const solto = String(partes[0] || '').replace(/\s+/g, ' ').trim();
  if (solto) out.outros.push(/presidente:|relator:/i.test(solto) ? `Comissão mista — ${solto.replace(/\s+(Relator(?:a)?:)/i, ' · $1')}` : solto);
  for (let i = 1; i < partes.length; i += 2) {
    const txt = String(partes[i + 1] || '').replace(/\s+/g, ' ').replace(/\(\s*([A-Z]+)\s*-\s*([A-Z]{2})\s*\)/g, '($1-$2)').trim().replace(/[;.,]\s*$/, '');
    if (!txt) continue;
    if (/^designa/i.test(partes[i])) out.designacao = txt;
    else out.pedidos.push(txt);
  }
  return out;
}
// ---------- COMISSÃO MISTA DE MPV com deputado do Podemos ----------
// A célula da MPV traz só o nome ("Presidente: Dep. Nely Aquino Relator: Sen. Leany
// Lemos"), sem partido: quem é do Podemos sai da BANCADA — pela API e, com ela fora,
// pelo webservice do portal (SitCamaraWS/ObterDeputados). Presidência ou relatoria
// de deputado do Podemos vira selo (pedido de 10/11/2026).
let _bancadaPodemos = null;   // { em, nomes: Set } — 30 min
const nomeChave = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
async function bancadaPodemos({ semApi = false } = {}) {   // semApi: a API já está fora (carregarDadosPeloPortal)
  if (_bancadaPodemos && Date.now() - _bancadaPodemos.em < 30 * 60e3) return _bancadaPodemos.nomes;
  let nomes = null;
  if (!semApi) try {
    const r = await fetch(`${API_BASE}/deputados?siglaPartido=${SIGLA_PODEMOS}&itens=100`, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(15000) } : {});
    if (r.ok) nomes = ((await r.json()).dados || []).map(d => d.nome);
  } catch (_) { /* webservice */ }
  if (!nomes?.length) {
    try {
      const r = await fetch('https://www.camara.leg.br/SitCamaraWS/Deputados.asmx/ObterDeputados', typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(20000) } : {});
      if (r.ok) nomes = String(await r.text()).split(/<deputado>/i).slice(1)
        .filter(b => new RegExp(`<partido>\\s*${SIGLA_PODEMOS}\\s*</partido>`, 'i').test(b))
        .map(b => (/<nomeParlamentar>([^<]*)</i.exec(b) || [])[1]).filter(Boolean);
    } catch (_) { /* fica sem bancada */ }
  }
  if (!nomes?.length) return null;
  _bancadaPodemos = { em: Date.now(), nomes: new Set(nomes.map(nomeChave)) };
  return _bancadaPodemos.nomes;
}
/** "Comissão mista — Presidente: Dep. Nely Aquino · Relator: Sen. Leany Lemos" → [{ papel, nome }] dos deputados. */
function papeisDeputadosComissaoMista(outros) {
  const out = [];
  for (const o of outros || []) {
    for (const m of String(o).matchAll(/(Vice-?Presidente|Presidente|Relator(?:a)?(?:\s+Revisor(?:a)?)?)\s*:\s*Dep(?:utad[oa])?\.\s*(.+?)(?=\s*[·;]|\s+(?:Vice-?Presidente|Presidente|Relator)|$)/gi)) {
      out.push({ papel: m[1].replace(/^vice-?presidente$/i, 'Vice-presidência').replace(/^presidente$/i, 'Presidência').replace(/^relator.*/i, 'Relatoria'), nome: m[2].trim() });
    }
  }
  return out;
}
/** Papéis do Podemos na comissão mista; null se a bancada não pôde ser consultada (não afirma nada). */
async function comissaoMistaPodemos(it) {
  const papeis = papeisDeputadosComissaoMista(relatoriaDaLista(it.extrasPdf?.relator).outros);
  if (!papeis.length) return [];
  const bancada = await bancadaPodemos();
  if (!bancada) return null;
  return papeis.filter(p => bancada.has(nomeChave(p.nome)));
}

// MEDIDA PROVISÓRIA não depende de requerimento: tramita em urgência
// constitucional (art. 62, CF — o regime que o portal dá: "Urgência (Art. 62,
// CF)"; na lista, "Urgência 62"). Buscar requerimento de urgência para MPV dava
// "Não apurada" com a API fora (a ficha da MPV é do Congresso, outro formato) e,
// com a API no ar, "sem requerimento localizado" — os dois errados (10/11/2026).
const SITUACAO_MPV = 'Urgência constitucional (art. 62 da CF) — medida provisória';
function situacaoDaMpv(it) {
  if (it.sigla !== 'MPV') return;
  it.situacao = SITUACAO_MPV;
  it.situacaoFalhou = false;
}

// ---------- SOLICITAÇÕES DE PAUTA (coluna da lista) ----------
// A coluna "Solicitações de Pauta" diz quem pediu a matéria em pauta: partidos e
// blocos ("PODEMOS", "Governo na CD", "Bancada Feminina"), deputados ("Julia
// Zanatta") e, às vezes, presa a uma proposição do item ("PL 68/2025: Bancada
// Feminina"). Pedido do Podemos — o partido ou um deputado da bancada — vira selo
// azul (pedido de 10/11/2026). Deputado é conferido na bancada (bancadaPodemos).
function solicitacoesDaLista(celula) {
  return String(celula || '').split(/\s*;\s*/).map(e => e.replace(/\s+/g, ' ').trim()).filter(Boolean).map(e => {
    const m = /^([A-Z]{2,5}\s+\d{1,5}\/\d{4})\s*:\s*(.+)$/.exec(e);
    return m ? { prop: m[1], quem: m[2] } : { prop: '', quem: e };
  });
}
const ehOPodemos = quem => /^(?:podemos|pode)$/i.test(nomeChave(quem)) || /\bpodemos\b/i.test(nomeChave(quem));
/** Pedidos de pauta do Podemos: [{ quem, prop, deputado }]; [] se nenhum. Sem a bancada, só o nome do partido é reconhecido. */
async function solicitacaoPodemos(it) {
  const sol = solicitacoesDaLista(it.extrasPdf?.solicitacoes);
  if (!sol.length) return [];
  const doPartido = sol.filter(x => ehOPodemos(x.quem)).map(x => ({ ...x, deputado: false }));
  const resto = sol.filter(x => !ehOPodemos(x.quem));
  let deps = [];
  if (resto.length) {
    const bancada = await bancadaPodemos();
    if (bancada) deps = resto.filter(x => bancada.has(nomeChave(x.quem))).map(x => ({ ...x, deputado: true }));
  }
  return [...doPartido, ...deps];
}
const rotuloPautaPodemos = lista => 'Pauta pedida pelo Podemos'
  + (() => {
    const det = lista.map(x => (x.deputado ? `Dep. ${x.quem}` : '') + (x.prop ? `${x.deputado ? ' ' : ''}(${x.prop})` : '')).filter(Boolean);
    return det.length ? `: ${det.join('; ')}` : '';
  })();

/** Texto da coluna a partir do fato apurado na Câmara (relatoriaDe: "Dep. X (P-UF)"; 'Sem indicação'; '' = não apurado). */
function comporRelatoria(it, fato) {
  const lista = relatoriaDaLista(it.extrasPdf?.relator);
  let designado = fato && fato !== 'Sem indicação' ? fato : '';
  if (!designado && lista.designacao) designado = `Dep. ${lista.designacao} (segundo a lista da reunião)`;
  it.relatorDesignado = designado;
  it.pedidosRelatoria = lista.pedidos;
  it.relatorPodemos = ehRelatorPodemos(designado);
  // MPV: a relatoria é da comissão mista (a lista traz "Presidente: … Relator: …").
  const mpvComissao = it.sigla === 'MPV' && lista.outros.length;
  const linhas = [designado ? `Designado: ${designado}`
    : mpvComissao ? 'Relatoria na comissão mista'
    : fato === '' ? 'Designação não apurada (consulta à Câmara falhou)' : 'Sem relator designado'];
  for (const p of lista.pedidos) linhas.push(`Pedido de relatoria: ${p}`);
  for (const o of lista.outros) linhas.push(o);
  return linhas.join('\n');
}

// ---------- DOCUMENTOS RELACIONADOS ----------
// O texto que está em jogo raramente é o que foi apresentado. A proposição
// caminha e cada etapa produz um documento próprio:
//   PRLP parecer do relator de Plenário    PPP  parecer proferido em Plenário
//   PRLE parecer às emendas                SBT  substitutivo de Plenário
//   SBT-A substitutivo adotado por comissão SSP subemenda substitutiva
//   RDF  redação final da Câmara           AA   autógrafo enviado ao Senado
//   EMS  emenda/substitutivo do Senado     PSS  parecer da Câmara à emenda
//   PRL  parecer do relator (comissão, inclusive Comissão Especial de PEC)
//
// OS CENÁRIOS SÃO OS MESMOS DO MÓDULO DE PLENÁRIO (analise.js,
// escolherDocumentos/classificarCenario) — mesma numeração e mesma ordem de
// prioridade, para que os dois painéis falem a mesma língua. A diferença é a
// FONTE: lá os documentos saem da raspagem das páginas de pareceres e emendas;
// aqui saem de /proposicoes/{id}/relacionadas, que MEDIDO expõe todos esses
// tipos (nas 68 da lista de 07/07/2026: PRLP 36, SBT-A 13, PPP 10, PRLE 4,
// RDF 4, EMS 3, SSP 1, AA 1, PSS 1).
const TIPOS_RELACIONADOS = new Set(['PPP', 'PRLP', 'PRLE', 'PRL', 'SBT', 'SBT-A',
                                    'SSP', 'RDF', 'AA', 'EMS', 'PSS']);
// Teto por proposição: o PL 462/2011 tem 11 documentos e cada um custa uma
// consulta de detalhe só para saber o órgão e a data.
const MAX_RELACIONADOS = 30;

async function buscarDocumentosRelacionados(idCamara, sigla, signal) {
  let rel;
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idCamara}/relacionadas`, { signal });
    if (!r.ok) return [];
    rel = (await r.json()).dados || [];
  } catch (_) { return []; }

  // Cada documento custa uma consulta de detalhe só para saber órgão e data.
  // PRL é de longe o tipo mais numeroso (64 nas 68 da lista) e só interessa em
  // PEC, onde a Comissão Especial é quem produz o texto operativo — fora daí
  // seriam ~60 consultas por nada.
  const interessa = x => TIPOS_RELACIONADOS.has(x.siglaTipo) && (x.siglaTipo !== 'PRL' || sigla === 'PEC');
  const docs = [];
  for (const d of rel.filter(interessa).slice(0, MAX_RELACIONADOS)) {
    try {
      const r = await fetch(`${API_BASE}/proposicoes/${d.id}`, { signal });
      if (!r.ok) continue;
      const det = (await r.json()).dados;
      docs.push({
        tipo:   d.siglaTipo,
        data:   (det.dataApresentacao || det.statusProposicao?.dataHora || '').slice(0, 10),
        orgao:  det.statusProposicao?.siglaOrgao || '',
        ementa: det.ementa || '',
        url:    det.urlInteiroTeor || null,
      });
    } catch (_) { /* um documento a menos */ }
  }
  return docs;
}

const maisNovo = lista => lista.slice().sort((a, b) => (a.data || '').localeCompare(b.data || '')).pop() || null;
const comUrl = lista => lista.filter(d => d.url);
// Comissão Especial: o órgão dela é codificado com o número da própria
// proposição (a da PEC 231/2019 é "PEC23119"), e não com sigla de comissão
// permanente.
const ehComissaoEspecial = d => /^[A-Z]{2,4}\d{3,}$/.test(d.orgao || '');

/** Cenário de tramitação — mesma numeração e mesma ordem de prioridade do
 *  módulo de Plenário (analise.js: classificarCenario). */
function cenarioDe(it, docs) {
  const tem = t => docs.some(d => d.tipo === t && d.url);
  const especial = comUrl(docs.filter(d => ehComissaoEspecial(d) && (d.tipo === 'PRL' || d.tipo === 'SBT-A' || d.tipo === 'SBT')));
  if (it.sigla === 'PEC' && especial.length) return 9;
  if (it.sigla === 'PDL' || it.sigla === 'PDC') return 10;
  if (tem('EMS')) return emendaSenadoDe(docs)?.parecerPos ? 7 : 6;
  if (tem('SSP')) return 5;
  // Exige o documento COM inteiro teor: um SBT registrado sem peça anexa não
  // sustenta o cenário 4, e declará-lo assim mesmo deixava textoEmVotacao sem
  // nada para devolver.
  const sbtUtil = docs.some(d => (d.tipo === 'SBT-A' || (d.tipo === 'SBT' && d.orgao === 'PLEN')) && d.url);
  if ((tem('PRLP') || tem('PPP')) && sbtUtil) return 4;
  if (tem('SBT-A')) return 2;
  if (tem('PRLP') || tem('PRLE') || tem('PPP')) return 3;
  return 1;
}

const NOME_CENARIO = {
  1:  'Cenário 1 — inteiro teor (sem parecer)',
  2:  'Cenário 2 — substitutivo de comissão (SBT-A)',
  3:  'Cenário 3 — parecer de plenário',
  4:  'Cenário 4 — parecer de plenário na forma do substitutivo',
  5:  'Cenário 5 — subemenda substitutiva (SSP)',
  6:  'Cenário 6 — retorno do Senado (EMS)',
  7:  'Cenário 7 — retorno do Senado com parecer da Câmara',
  9:  'Cenário 9 — PEC (parecer da Comissão Especial)',
  10: 'Cenário 10 — PDL (decreto legislativo)',
};

/** Parecer de Plenário: o que o separa do de comissão é o siglaOrgao, não o
 *  tipo. O PPP é o parecer efetivamente proferido; o PRLP é o do relator. */
function parecerPlenarioDe(docs) {
  const doPlenario = docs.filter(d => ['PPP', 'PRLP', 'PRLE', 'SBT'].includes(d.tipo) && d.orgao === 'PLEN');
  const pareceres0 = doPlenario.filter(d => d.tipo === 'PPP' || d.tipo === 'PRLP');
  if (!pareceres0.length) return null;

  // Só a leva mais recente: o parecer de Plenário costuma vir repartido em um
  // documento por comissão, todos do mesmo dia (o PL 4558/2019 tem três), e
  // parecer de uma rodada anterior de apreciação não descreve o texto de agora.
  const data = maisNovo(pareceres0).data;
  const leva = doPlenario.filter(d => d.data === data);
  const pareceres = leva.filter(d => d.tipo === 'PPP' || d.tipo === 'PRLP');
  return {
    data,
    pareceres,
    proferido: pareceres.some(p => p.tipo === 'PPP'),
    substitutivo: leva.find(d => d.tipo === 'SBT' && d.url) || null,
    relator: relatorDaEmenta(pareceres),
    relatorRotulo: pareceres.some(p => /\bRelatora\b/i.test(p.ementa || '')) ? 'relatora' : 'relator',
    // O de mérito é o que conclui pela aprovação — os demais tratam de
    // constitucionalidade e de adequação orçamentária.
    merito: pareceres.find(p => /na forma do substitutivo|pela aprova/i.test(p.ementa) && p.url)
            || comUrl(pareceres).pop() || null,
  };
}

/** Substitutivo adotado por comissão, e a subemenda de Plenário. */
const substitutivoComissaoDe = docs => maisNovo(comUrl(docs.filter(d => d.tipo === 'SBT-A')));
const subemendaDe            = docs => maisNovo(comUrl(docs.filter(d => d.tipo === 'SSP')));

/** Proposição que voltou do Senado (a lista marca esses itens com "- EMS").
 *  Interessa o PAR: o texto que SAIU da Câmara e o que VOLTOU do Senado — é a
 *  diferença entre os dois que o Plenário vai deliberar.
 *
 *  O texto que saiu é o AUTÓGRAFO (AA), como no módulo de Plenário; sem ele,
 *  a redação final (RDF); sem as duas, o inteiro teor serve de aproximação. */
function emendaSenadoDe(docs) {
  const ems = maisNovo(comUrl(docs.filter(d => d.tipo === 'EMS')));
  if (!ems) return null;
  const antes = t => maisNovo(comUrl(docs.filter(d => d.tipo === t && (d.data || '') <= (ems.data || ''))));
  // O parecer sobre as emendas do Senado tem de ser POSTERIOR a elas: um
  // parecer da primeira passagem nada tem a ver com o que o Senado mudou.
  const parecerPos = maisNovo(comUrl(docs.filter(d =>
    (d.tipo === 'PSS' || d.tipo === 'PRLP') && (d.data || '') > (ems.data || ''))));
  return {
    ems,
    autografo: antes('AA'),
    rdf: antes('RDF'),
    parecerPos,
    jaDeliberada: docs.some(d => d.tipo === 'RDF' && (d.data || '') > (ems.data || '')),
  };
}

/** A peça que representa o texto aprovado pela Câmara antes de ir ao Senado. */
function textoQueSaiuDaCamara(es) {
  if (es.autografo) return { doc: es.autografo, rotulo: `AUTÓGRAFO — texto aprovado pela Câmara em ${dataBR(es.autografo.data)} e enviado ao Senado` };
  if (es.rdf)       return { doc: es.rdf,       rotulo: `REDAÇÃO FINAL aprovada pela Câmara em ${dataBR(es.rdf.data)} — foi este o texto enviado ao Senado` };
  return null;
}

/** A parte factual da coluna "Emendas do Senado". O confronto entre as duas
 *  peças é redigido pela IA. */
function fraseDaEmendaSenado(es) {
  if (!es) return 'Não há emenda do Senado.';
  const saiu = textoQueSaiuDaCamara(es);
  const partes = [`Emenda/Substitutivo do Senado recebido em ${dataBR(es.ems.data)}`];
  partes.push(saiu
    ? `texto que saiu da Câmara: ${es.autografo ? 'autógrafo' : 'redação final'} de ${dataBR(saiu.doc.data)}`
    : 'texto aprovado pela Câmara não localizado — o confronto usa o inteiro teor original');
  if (es.parecerPos) partes.push(`parecer da Câmara à emenda em ${dataBR(es.parecerPos.data)}`);
  if (es.jaDeliberada) partes.push('há redação final POSTERIOR à emenda — conferir se a matéria já foi deliberada');
  return partes.join('; ') + '.';
}

function relatorDaEmenta(pareceres) {
  for (const p of pareceres) {
    const m = (p.ementa || '').match(/Relator(?:a)?,?\s*Dep\.?\s*([^(,;]+?)\s*\(([^)]+)\)/i);
    if (m) return `Dep. ${m[1].trim()} (${m[2].trim()})`;
  }
  // Pelo portal (API fora), o relator vem na coluna Autor do histórico de pareceres.
  const autor = pareceres.map(p => p.autor).find(Boolean);
  return autor ? `Dep. ${autor}` : '';
}

const dataBR = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '')
  ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : (iso || '');

/** A parte factual da coluna "Parecer de Plenário" — data, relator e se há
 *  substitutivo. A conclusão em si é redigida pela IA a partir dos pareceres. */
function fraseDoParecer(pp) {
  if (!pp) return 'Sem parecer proferido em Plenário.';
  const partes = [`Parecer proferido em Plenário em ${dataBR(pp.data)}`];
  if (pp.relator) partes.push(`${pp.relatorRotulo === 'relatora' ? 'pela relatora' : 'pelo relator'} ${pp.relator}`);
  partes.push(pp.substitutivo ? 'com substitutivo adotado' : 'sem substitutivo');
  return partes.join(', ') + '.';
}

/**
 * Tramitações da proposição. Devolve NULL quando a consulta falhou — falha e
 * lista vazia são coisas diferentes, e confundi-las custava caro: `situacaoDe([])`
 * responde "Não há requerimento de urgência apresentado.", de modo que uma
 * oscilação da API da Câmara apagava a urgência aprovada do registro, gravava
 * isso no Firebase da equipe e mandava a situação errada no e-mail ao
 * Presidente (varredura de 14/09/2026).
 */
async function buscarTramitacoes(idCamara) {
  if (!idCamara) return null;
  try {
    // Este endpoint NÃO aceita ?ordem/?itens (devolve 400). Vem em ordem
    // ascendente de sequência.
    const res = await fetch(`${API_BASE}/proposicoes/${idCamara}/tramitacoes`);
    if (!res.ok) return null;
    return (await res.json()).dados || [];
  } catch (_) { return null; }
}

// ---------- SITUAÇÃO (regra fixa, não IA) ----------
// As três formas de preenchimento vêm do modelo de resumo usado pela equipe:
//   urgência aprovada          → "Urgência aprovada (REQ. n/aaaa)"
//   requerimento sem aprovação → "Requerimento de urgência apresentado (REQ n. n/aaaa)"
//   nada                       → "Não há requerimento de urgência apresentado."
function situacaoDe(trams, regimePdf) {
  const rev = [...trams].reverse();
  const numReq = t => {
    const m = `${t.despacho || ''}`.match(/(?:requerimento|REQ)\.?\s*n?[º°.]*\s*(\d{1,5})\s*\/\s*(\d{4})/i);
    return m ? `${m[1]}/${m[2]}` : null;
  };

  for (const t of rev) {
    const desc = t.descricaoTramitacao || '';
    const desp = t.despacho || '';
    if (/aprova[çc][ãa]o de urg[êe]ncia/i.test(desc) ||
        /aprovad[oa]\s+o\s+requerimento[^.]{0,120}urg[êe]ncia/i.test(desp)) {
      const n = numReq(t);
      return n ? `Urgência aprovada (REQ. ${n})` : 'Urgência aprovada';
    }
  }
  // Requerimento apresentado, nas duas grafias do despacho: a de hoje ("Apresentação
  // do REQ n. 900/2026 (Requerimento de Urgência…") e a antiga ("Apresentação do
  // Requerimento de Urgência (Art. 155 do RICD) n. 2468/2015", PL 4744/2012).
  // Requerimento que o Plenário rejeitou não conta como pendente (REQ 894/2015).
  const rejeitados = new Set();
  for (const t of trams) {
    const r = `${t.despacho || ''}`.match(/Rejeitado o Requerimento(?: de Urg[êe]ncia)?\s*n?[º°.]*\s*(\d{1,5})\s*\/\s*(\d{4})/i);
    if (r) rejeitados.add(`${+r[1]}/${r[2]}`);
  }
  for (const t of rev) {
    const desp = t.despacho || '';
    const m = desp.match(/Apresenta[çc][ãa]o do REQ n\.?\s*(\d{1,5})\s*\/\s*(\d{4})\s*\(Requerimento de Urg[êe]ncia/i) ||
              desp.match(/Apresenta[çc][ãa]o do Requerimento de Urg[êe]ncia[\s\S]{0,60}?\bn\.\s*(\d{1,5})\s*\/\s*(\d{4})/i);
    if (m && !rejeitados.has(`${+m[1]}/${m[2]}`)) return `Requerimento de urgência apresentado (REQ n. ${m[1]}/${m[2]})`;
  }

  // Sem registro na API, vale o que está no PDF da reunião — mas só o trecho
  // que fala de urgência: a célula de regime às vezes traz o regime ordinário
  // e a urgência juntos ("Ordinário (Art. 151, III, RICD) (Urgência aprovada
  // em 26/05/2026)"), e copiar a célula inteira produziria uma situação sem pé
  // nem cabeça.
  const reg = regimePdf || '';
  const mAprov = reg.match(/urg[êe]ncia\s+aprovada(?:\s+em\s+\d{2}\/\d{2}\/\d{4})?/i);
  if (mAprov) return mAprov[0].charAt(0).toUpperCase() + mAprov[0].slice(1);
  const mReq = reg.match(/REQ\s*n?[º°.]*\s*(\d{1,5})\s*\/\s*(\d{4})/i);
  if (mReq) return `Requerimento de urgência apresentado (REQ n. ${mReq[1]}/${mReq[2]})`;
  // A lista diz "Urgência" e a API não tem requerimento nenhum: os dois se
  // contradizem, e afirmar "não há requerimento" seria escolher um lado.
  if (/urg[êe]ncia/i.test(reg)) {
    return 'Urgência indicada na lista da reunião; sem requerimento de urgência localizado nos Dados Abertos.';
  }
  return 'Não há requerimento de urgência apresentado.';
}

// ---------- RELATORIA DE PLENÁRIO (regra fixa, não IA) ----------
// Só conta designação feita NO PLENÁRIO: relator de comissão não é relator de
// Plenário, e o statusProposicao guarda o último relator seja de onde for.
async function relatoriaDe(trams, statusProp) {
  let designacao = null;
  for (const t of trams) {
    if (t.siglaOrgao !== 'PLEN') continue;
    if (!/designa[çc][ãa]o de relator/i.test(t.descricaoTramitacao || '')) continue;
    designacao = t;   // fica com a mais recente
  }
  if (!designacao) return 'Sem indicação';

  const desp = designacao.despacho || '';
  const m = desp.match(/Dep(?:utad[oa])?\.?\s*([^(,;]+?)\s*\(([^)]+)\)/i);
  const nomeDespacho = m ? m[1].trim() : '';
  const siglaDespacho = m ? m[2].trim().replace(/\s*\/\s*/, '-') : '';

  // O despacho abrevia o partido ("REPUBLIC-SP"); a ficha do deputado traz o
  // nome inteiro. Só usamos a ficha quando ela é do mesmo relator do despacho.
  const uri = statusProp?.uriUltimoRelator;
  if (uri) {
    try {
      const r = await fetch(uri);
      if (r.ok) {
        const d = (await r.json()).dados;
        const nome = d?.ultimoStatus?.nome || d?.nomeCivil || '';
        if (nome && (!nomeDespacho || mesmaPessoa(nome, nomeDespacho))) {
          const partido = formatarPartido(d.ultimoStatus?.siglaPartido || '');
          const uf = d.ultimoStatus?.siglaUf || '';
          return `Dep. ${nome}${partido ? ` (${partido}${uf ? '-' + uf : ''})` : ''}`;
        }
      }
    } catch (_) { /* fica com o despacho */ }
  }
  if (nomeDespacho) return `Dep. ${nomeDespacho}${siglaDespacho ? ` (${siglaDespacho})` : ''}`;
  return desp.trim() || 'Sem indicação';
}

const semAcento = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
function mesmaPessoa(a, b) {
  const na = semAcento(a), nb = semAcento(b);
  return na === nb || na.includes(nb) || nb.includes(na);
}
/** "REPUBLICANOS" → "Republicanos"; siglas curtas (PT, PSD, NOVO) ficam como estão. */
function formatarPartido(sigla) {
  const s = String(sigla || '').trim();
  if (s.length <= 5) return s;
  return s.charAt(0) + s.slice(1).toLowerCase();
}

// ---------- PRINCIPAL × APENSADO, E DE QUEM É A URGÊNCIA ----------
// Duas perguntas que decidem a conversa na reunião e que o número sozinho não
// responde: o projeto listado é o principal ou um apensado? E o requerimento
// de urgência foi apresentado para qual deles? MEDIDO no caso real: o REQ
// 1258/2026 pede urgência para o PL 101/2026 — o APENSADO —, não para o
// principal PL 23/2026. Tudo por regra fixa, sem IA.

/** Papel da proposição na árvore de apensação. uriPropPrincipal preenchido =
 *  ela é apensada; a existência de apensados dela sai das tramitações. */
async function papelDe(detalhe, trams, signal) {
  if (detalhe.uriPropPrincipal) {
    let principal = null;
    try {
      const r = await fetch(detalhe.uriPropPrincipal, { signal });
      if (r.ok) {
        const d = (await r.json()).dados;
        principal = `${d.siglaTipo} ${d.numero}/${d.ano}`;
      }
    } catch (_) { /* fica sem o nome */ }
    return { apensada: true, principal };
  }
  // "Apensação da proposição X a esta proposição", "Apense-se a este o PL
  // 1872/2026" e a grafia antiga "Apense-se a este(a) o(a) PL-1820/2023."
  // (PL 4744/2012, com dezenas de apensados).
  const temApensados = trams.some(t =>
    (/apensa[çc][ãa]o d/i.test(t.despacho || '') && /a esta proposi/i.test(t.despacho || '')) ||
    /apense-se a est[ea]\b/i.test(t.despacho || ''));
  return { apensada: false, temApensados };
}

/** Proposições citadas num texto, nas duas grafias correntes:
 *  "PL 641/2020" e "Projeto de Lei nº 2.338, de 2023". */
const NOMES_LONGOS = {
  'projeto de lei complementar': 'PLP', 'projeto de lei': 'PL',
  'proposta de emenda à constituição': 'PEC', 'projeto de decreto legislativo': 'PDL',
};
function propsCitadas(txt) {
  const out = [];
  let m;
  const re1 = /\b(PLP|PL|PEC|PDL|PDC|MPV|PDS|PRC)\s*n?[º°.]*\s*([\d.]{1,7})\s*(?:\/\s*|,?\s*de\s*)(\d{4})\b/gi;
  while ((m = re1.exec(txt))) out.push(`${m[1].toUpperCase()} ${parseInt(m[2].replace(/\./g, ''), 10)}/${m[3]}`);
  const re2 = /\b(Projeto de Lei Complementar|Projeto de Lei|Proposta de Emenda à Constituição|Projeto de Decreto Legislativo)\s*(?:n[º°.]*\s*)?([\d.]{1,7})\s*(?:\/\s*|,?\s*de\s*)(\d{4})\b/gi;
  while ((m = re2.exec(txt))) out.push(`${NOMES_LONGOS[m[1].toLowerCase()]} ${parseInt(m[2].replace(/\./g, ''), 10)}/${m[3]}`);
  return [...new Set(out)];
}

const reqDe = txt => {
  const m = String(txt || '').match(/REQ\.?\s*n?\.?\s*[º°]?\s*(\d{1,5})\s*\/\s*(\d{4})/i);
  return m ? { numero: +m[1], ano: +m[2], rotulo: `REQ ${+m[1]}/${m[2]}` } : null;
};

/** De quem é o requerimento de urgência da situação. Primeiro pela anotação da
 *  própria lista ("REQ 3787/2025 (PL 3967/2025)"); sem ela, pela ementa do REQ
 *  nos Dados Abertos, que nomeia a proposição pedida. */
async function alvoDoREQ(it, signal) {
  const req = reqDe(it.situacao) || reqDe(it.regimePdf);
  if (!req) return null;
  const anotacao = (it.regimePdf || '').match(new RegExp(
    `REQ\\s*n?[º°.]*\\s*${req.numero}\\s*\\/\\s*${req.ano}\\s*\\(([^)]+)\\)`, 'i'));
  let alvos = anotacao ? propsCitadas(anotacao[1]) : [];
  if (!alvos.length) {
    try {
      const r = await fetch(`${API_BASE}/proposicoes?siglaTipo=REQ&numero=${req.numero}&ano=${req.ano}&itens=1`, { signal });
      if (r.ok) alvos = propsCitadas(((await r.json()).dados?.[0]?.ementa) || '');
    } catch (_) { /* fica sem alvo */ }
  }
  return { ...req, alvos };
}

function frasePapel(it) {
  const p = it.papel;
  if (!p) return '';
  if (p.apensada) {
    // A lista às vezes declara outro principal — divergência aparece, não some.
    const decl = (it.celulaProp || '').match(/\(\s*principal:?\s*([^)]+)\)/i);
    const declarados = decl ? propsCitadas(decl[1]) : [];
    const div = p.principal && declarados.length && !declarados.includes(p.principal)
      ? ` — a lista indica ${declarados[0]} como principal` : '';
    return `Apensado ao ${p.principal || 'principal não identificado'}${div}.`;
  }
  return p.temApensados ? 'Principal (com apensados).' : 'Sem apensação.';
}

function fraseUrgenciaREQ(it, req) {
  if (!req) return '';
  if (!req.alvos.length) return `${req.rotulo}: proposição a que se refere não identificada — conferir.`;
  const alvo = req.alvos[0];
  if (alvo === it.chave) return `${req.rotulo} refere-se a este projeto${it.papel?.apensada ? ' (o apensado)' : ''}.`;
  if (it.papel?.principal && alvo === it.papel.principal) return `${req.rotulo} refere-se ao principal (${alvo}).`;
  return `${req.rotulo} refere-se ao ${alvo}.`;
}

// ---------- MATÉRIA-PRIMA DO CAMPO "COMISSÕES" ----------
// Não decide nada: recolhe os despachos de distribuição e o andamento por
// comissão para a IA redigir a frase com base em texto real.
const ORGAOS_NAO_COMISSAO = new Set(['PLEN', 'MESA', 'SGM', 'PR', 'SPL', 'CCP', 'CORD', 'SECGER', 'SECLEG', 'DETAQ']);

function despachosDeComissao(trams, statusProp) {
  const distribuicao = [];
  for (const t of trams) {
    const d = (t.despacho || '').trim();
    if (!d) continue;
    if (/^\s*(À|As|Às)\s+Comiss|^\s*Apense-se|distribu[ií](?:ção|do|da)\s+.{0,40}Comiss/i.test(d)) {
      distribuicao.push(`${(t.dataHora || '').slice(0, 10)} — ${d}`);
    }
  }
  // Andamento por comissão: última tramitação registrada em cada órgão colegiado.
  const porOrgao = new Map();
  for (const t of trams) {
    const sig = t.siglaOrgao;
    if (!sig || ORGAOS_NAO_COMISSAO.has(sig)) continue;
    porOrgao.set(sig, `${sig}: ${(t.dataHora || '').slice(0, 10)} — ${t.descricaoTramitacao || ''}${t.despacho ? ' · ' + t.despacho : ''}`);
  }
  return {
    distribuicao: distribuicao.slice(-6),
    comissoes:    [...porOrgao.values()],
    situacaoAtual: [statusProp?.siglaOrgao, statusProp?.descricaoSituacao, statusProp?.despacho]
      .filter(Boolean).join(' · '),
  };
}

// ============================================================
//  PROVEDORES DE IA (mesma configuração dos demais painéis)
// ============================================================
const PROVEDORES_META = {
  gemini: {
    label: 'Google Gemini',
    placeholderChave: 'AIzaSy... ou AQ....',
    hintChave: 'Obtenha em aistudio.google.com → Get API key',
    regexChave: /^[\w.-]{20,}$/,
    // gemini-2.5-flash não é mais liberado para chaves novas ("no longer
    // available to new users"), então o primeiro da lista é o apelido móvel,
    // que nunca fica para trás. Os fixos continuam disponíveis para quem já usa.
    modelosFallback: [
      { id: 'gemini-flash-latest', displayName: 'Gemini Flash (mais recente)' },
      { id: 'gemini-pro-latest',   displayName: 'Gemini Pro (mais recente)' },
      { id: 'gemini-2.5-flash',    displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro',      displayName: 'Gemini 2.5 Pro' },
    ],
    async listar(key) {
      const res = await fetch(`${GEMINI_BASE}?pageSize=50`, { headers: { 'x-goog-api-key': key } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      return (j.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && (m.name || '').includes('gemini'))
        .map(m => ({ id: (m.name || '').replace(/^models\//, ''), displayName: m.displayName || m.name }));
    },
  },
  openai: {
    label: 'OpenAI (ChatGPT)',
    placeholderChave: 'sk-...',
    hintChave: 'Obtenha em platform.openai.com/api-keys',
    regexChave: /^sk-[\w-]{20,}$/,
    modelosFallback: [
      { id: 'gpt-5',   displayName: 'GPT-5' },
      { id: 'gpt-4.1', displayName: 'GPT-4.1' },
      { id: 'gpt-4o',  displayName: 'GPT-4o' },
    ],
    async listar(key) {
      const res = await fetch('https://api.openai.com/v1/models', { headers: { 'Authorization': `Bearer ${key}` } });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      const prefs = ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o4', 'o3'];
      const ids = (j.data || []).map(m => m.id).filter(id => prefs.some(p => id.startsWith(p))).sort();
      return ids.length ? ids.map(id => ({ id, displayName: id })) : this.modelosFallback;
    },
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    placeholderChave: 'sk-ant-...',
    hintChave: 'Obtenha em console.anthropic.com → Settings → API Keys',
    regexChave: /^sk-ant-[\w-]{20,}$/,
    modelosFallback: [
      { id: 'claude-opus-4-8',   displayName: 'Claude Opus 4.8' },
      { id: 'claude-opus-4-7',   displayName: 'Claude Opus 4.7' },
      { id: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' },
      { id: 'claude-haiku-4-5',  displayName: 'Claude Haiku 4.5' },
    ],
    async listar(key) {
      const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
        headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VER, 'anthropic-dangerous-direct-browser-access': 'true' },
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      const lista = (j.data || []).map(m => ({ id: m.id, displayName: m.display_name || m.id }));
      return lista.length ? lista : this.modelosFallback;
    },
  },
};

function bufParaBase64(buf) {
  const u8 = new Uint8Array(buf);
  let bin = '';
  const CHUNK = 8192;
  for (let i = 0; i < u8.length; i += CHUNK) bin += String.fromCharCode(...u8.subarray(i, i + CHUNK));
  return btoa(bin);
}

/** Repete em 429/5xx; erro permanente (4xx) sobe na hora. */
async function fetchIA(url, init, signal) {
  const esperas = [0, 5000, 15000, 30000];
  let ultimo = null;
  for (let i = 0; i < esperas.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (esperas[i]) await sleep(esperas[i], signal);
    let res;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      ultimo = e; continue;
    }
    if (res.ok) return await res.json();
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      ultimo = new Error(`HTTP ${res.status}`);
      continue;
    }
    let det = null;
    try { det = await res.json(); } catch (_) {}
    throw new Error(det?.error?.message || `HTTP ${res.status}`);
  }
  throw ultimo || new Error('falhou após as tentativas');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const id = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** docs: [{ kind:'pdf', b64 } | { kind:'text', texto }] */
async function chamarIA(prompt, docs = [], signal) {
  const pid = app.config.apiKey ? (app.config.provedor || 'gemini') : '';
  if (!pid) throw new Error('Nenhuma chave de IA configurada. Configure em ⚙ Configurações.');
  if (pid === 'gemini')    return callGemini(prompt, docs, signal);
  if (pid === 'anthropic') return callAnthropic(prompt, docs, signal);
  return callOpenAI(prompt, docs, signal);
}

async function callGemini(prompt, docs, signal) {
  const modelo = app.config.modelo || 'gemini-flash-latest';
  const parts = [];
  // Cada peça vai precedida do rótulo: sem isso o modelo não distingue o texto
  // apresentado do substitutivo que o revogou.
  docs.forEach((d, i) => {
    parts.push({ text: `\n\n--- ${d.rotulo || `Documento ${i + 1}`} ---` });
    if (d.kind === 'pdf') parts.push({ inline_data: { mime_type: 'application/pdf', data: d.b64 } });
    else parts.push({ text: d.texto });
  });
  parts.push({ text: prompt });
  const j = await fetchIA(`${GEMINI_BASE}/${modelo}:generateContent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': app.config.apiKey },
    body: JSON.stringify({
      contents: [{ parts }],
      // responseMimeType tira as cercas de código e o texto de acompanhamento.
      generationConfig: { maxOutputTokens: MAX_OUT_TOKENS, responseMimeType: 'application/json' },
    }),
  }, signal);
  const cand = j.candidates?.[0];
  if (cand?.finishReason === 'MAX_TOKENS') throw new Error('resposta cortada pelo limite de tokens do modelo');
  if (cand?.finishReason && !['STOP', 'MAX_TOKENS'].includes(cand.finishReason)) {
    throw new Error(`resposta interrompida pelo provedor (${cand.finishReason})`);
  }
  return (cand?.content?.parts || []).map(p => p.text || '').join('').trim();
}

async function callAnthropic(prompt, docs, signal) {
  const modelo = app.config.modelo || 'claude-opus-4-8';
  const content = [];
  docs.forEach((d, i) => {
    content.push({ type: 'text', text: `--- ${d.rotulo || `Documento ${i + 1}`} ---` });
    if (d.kind === 'pdf') content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d.b64 } });
    else content.push({ type: 'text', text: d.texto });
  });
  content.push({ type: 'text', text: prompt });
  const j = await fetchIA(ANTHROPIC_BASE, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', 'x-api-key': app.config.apiKey,
      'anthropic-version': ANTHROPIC_VER, 'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: modelo, max_tokens: MAX_OUT_TOKENS, temperature: 0.2, messages: [{ role: 'user', content }] }),
  }, signal);
  return (j.content || []).map(c => c.text || '').join('').trim();
}

async function callOpenAI(prompt, docs, signal) {
  const modelo = app.config.modelo || 'gpt-4o';
  const content = [];
  docs.forEach((d, i) => {
    content.push({ type: 'input_text', text: `--- ${d.rotulo || `Documento ${i + 1}`} ---` });
    if (d.kind === 'pdf') content.push({ type: 'input_file', filename: `documento_${i + 1}.pdf`, file_data: `data:application/pdf;base64,${d.b64}` });
    else content.push({ type: 'input_text', text: d.texto });
  });
  content.push({ type: 'input_text', text: prompt });
  const j = await fetchIA(OPENAI_BASE, {
    method: 'POST', headers: { 'Authorization': `Bearer ${app.config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: modelo, input: [{ role: 'user', content }], temperature: 0.2,
      max_output_tokens: MAX_OUT_TOKENS, text: { format: { type: 'json_object' } },
    }),
  }, signal);
  if (j.output_text) return j.output_text.trim();
  for (const it of (j.output || [])) for (const c of (it.content || [])) if (c.type === 'output_text' && c.text) return c.text.trim();
  return '';
}

// ---------- INTEIRO TEOR ----------
// As páginas da Câmara nem sempre mandam cabeçalho CORS; por isso o download
// tenta direto, depois pelos dois proxies já usados nos outros painéis, e só
// aceita a resposta se os primeiros bytes forem "%PDF".
async function baixarPdfCamara(url, signal) {
  const vias = [
    () => fetch(url, { redirect: 'follow', signal }),
    () => fetch(WORKER + encodeURIComponent(url), { signal }),
    () => fetch(CODETABS + encodeURIComponent(url), { signal }),
  ];
  for (const tentar of vias) {
    try {
      const r = await tentar();
      if (!r.ok) continue;
      const buf = await r.arrayBuffer();
      const h = new Uint8Array(buf.slice(0, 5));
      if (h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46) return buf;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
    }
  }
  return null;
}

async function textoDoPdf(buf) {
  const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
  let t = '';
  for (let i = 1; i <= pdf.numPages && t.length < MAX_TEXTO_TEOR; i++) {
    const c = await (await pdf.getPage(i)).getTextContent();
    t += c.items.map(x => x.str).join(' ') + '\n';
  }
  return t.slice(0, MAX_TEXTO_TEOR);
}

/** Devolve { doc, texto }: `doc` é o que vai para a IA, `texto` é a mesma peça
 *  em texto puro, usada depois para conferir as citações do que ela escreveu. */
async function documentoDeUrl(url, rotulo, signal) {
  if (!url) return { doc: null, texto: '' };
  const buf = await baixarPdfCamara(url, signal);
  if (!buf) return { doc: null, texto: '' };

  let texto = '';
  try { texto = await textoDoPdf(buf); } catch (_) { /* PDF só de imagem */ }

  // Peça gigante (anexos, autógrafos): manda o texto, que cabe.
  if (buf.byteLength > MAX_PDF_BYTES) {
    return texto ? { doc: { kind: 'text', texto, rotulo }, texto } : { doc: null, texto: '' };
  }
  return { doc: { kind: 'pdf', b64: bufParaBase64(buf), rotulo }, texto };
}

/** O texto que o Plenário vai efetivamente deliberar, por cenário. É ele que o
 *  segundo lado do comparativo confronta com o inteiro teor.
 *
 *  Devolve null sempre que o documento do cenário não estiver ali. Isso não é
 *  zelo teórico: o cenário vem de uma leitura e o documento de outra, e uma
 *  reunião salva antes destes campos existirem chega aqui sem nenhum deles —
 *  era o que quebrava a exportação da planilha com "Cannot read properties of
 *  null (reading 'data')". */
function textoEmVotacao(it) {
  if (!it) return null;
  const pp = it.parecerPlen, es = it.emendaSenado;
  const peca = (doc, rotulo, nome) => doc && doc.url
    ? { doc, rotulo: rotulo(dataBR(doc.data)), nome } : null;

  switch (it.cenario) {
    case 6: case 7:
      return peca(es?.ems, d => `EMENDA/SUBSTITUTIVO DO SENADO recebido em ${d} — é o que voltou e será deliberado`,
                  'Substitutivo do Senado');
    case 5:
      return peca(it.subemenda, d => `SUBEMENDA SUBSTITUTIVA DE PLENÁRIO de ${d} — é ESTE o texto que vai a voto`,
                  'Subemenda substitutiva de Plenário');
    case 4:
      return peca(pp?.substitutivo, () => `SUBSTITUTIVO adotado em Plenário em ${dataBR(pp?.data)} — é ESTE o texto que vai a voto`,
                  'Substitutivo de Plenário')
          || peca(it.sbtComissao, d => `SUBSTITUTIVO adotado por comissão em ${d} — é ESTE o texto que vai a voto`,
                  'Substitutivo de comissão');
    case 2:
      return peca(it.sbtComissao, d => `SUBSTITUTIVO adotado por comissão em ${d} — é ESTE o texto que vai a voto`,
                  'Substitutivo de comissão');
    case 9:
      return peca((it.especial || []).find(d => d.tipo !== 'PRL'),
                  d => `SUBSTITUTIVO adotado pela Comissão Especial em ${d} — é ESTE o texto que vai a voto`,
                  'Substitutivo da Comissão Especial');
    default: return null;
  }
}

/** Monta o conjunto de peças que a IA vai ler e o texto-fonte contra o qual as
 *  citações serão conferidas.
 *
 *  Segue a prioridade de escolherDocumentos() do módulo de Plenário. O texto de
 *  partida vai SEMPRE: é dele que sai a justificativa do autor e é contra ele
 *  que o texto em votação é confrontado — sem os dois lados o analista não tem
 *  como orientar o líder ponto a ponto. */
async function reunirDocumentos(it, signal) {
  const docs = [];
  let fonte = '';
  const juntar = ({ doc, texto }) => { if (doc) docs.push(doc); fonte += '\n' + texto; };
  const pp = it.parecerPlen, es = it.emendaSenado;

  // Lado A — o texto de partida do confronto.
  const saiu = es && textoQueSaiuDaCamara(es);
  if (saiu) {
    juntar(await documentoDeUrl(saiu.doc.url, `Peça A: ${saiu.rotulo}.`, signal));
  }
  juntar(await documentoDeUrl(it.urlInteiroTeor,
    `Peça ${saiu ? 'A2' : 'A'}: inteiro teor do ${it.chave}, como APRESENTADO pelo autor (traz a justificativa).`, signal));
  const temOriginal = docs.length > 0;

  // Lado B — o texto em votação e o parecer que o sustenta.
  if (it.cenario === 6 || it.cenario === 7) {
    juntar(await documentoDeUrl(es.ems.url, `Peça B: ${textoEmVotacao(it).rotulo}.`, signal));
    if (es.parecerPos) {
      juntar(await documentoDeUrl(es.parecerPos.url,
        `Peça C: parecer da Câmara às emendas do Senado, de ${dataBR(es.parecerPos.data)} — diz o que o relator ACATA e o que REJEITA.`, signal));
    }
  } else {
    if (pp?.merito) {
      juntar(await documentoDeUrl(pp.merito.url,
        `Peça B: parecer de Plenário de ${dataBR(pp.data)}${pp.relator ? ` ${pp.relatorRotulo === 'relatora' ? 'pela relatora' : 'pelo relator'} ${pp.relator}` : ''}.`, signal));
    }
    const votacao = textoEmVotacao(it);
    if (votacao?.doc) juntar(await documentoDeUrl(votacao.doc.url, `Peça C: ${votacao.rotulo}.`, signal));
    if (it.cenario === 9) {
      for (const d of it.especial.filter(x => x.tipo === 'PRL').slice(-1)) {
        juntar(await documentoDeUrl(d.url, `Peça B: parecer do relator da Comissão Especial, de ${dataBR(d.data)}.`, signal));
      }
    }
  }
  return { docs, fonte: fonte.trim(), temOriginal };
}

// ---------- Conferência de citações (anti-alucinação) ----------
// Mesma heurística dos painéis de Plenário e da CCJC: se o resumo cita uma
// Lei/Decreto/EC/MP por número, esse número tem de aparecer na peça original.
// Não corrige nada — apenas marca para revisão humana.
function validarReferencias(textoGerado, textoFonte) {
  if (!textoFonte || textoFonte.length < 100) return [];
  const numerosFonte = new Set((textoFonte.match(/\d[\d.]*\d|\d/g) || []).map(s => s.replace(/\./g, '')));
  // "Projeto de Lei nº 1.400" NÃO é citação de lei — o lookbehind impede o
  // recorte de "Lei nº 1.400" do meio da expressão. CASO REAL (12/08/2026):
  // a nota do REQ 4027/2026 citava "Projeto de Lei nº 1.400/2015" e a
  // conferência acusava a inexistente "Lei nº 1.400". Cobre PL e PLP
  // ("Projeto de Lei Complementar nº…" casa o ramo da Lei Complementar).
  const re = /(?<!Projeto\s+de\s+)\b(Lei(?:\s+Complementar|\s+Delegada)?|Decreto(?:-Lei)?|Emenda\s+Constitucional|Medida\s+Provis[óo]ria)\s*(?:n?[º°o]?\.?\s*)?(\d[\d.]+\d|\d{3,})/gi;
  const suspeitas = [];
  const vistos = new Set();
  let m;
  while ((m = re.exec(textoGerado)) !== null) {
    const num = m[2].replace(/\./g, '');
    if (num.length < 4 || vistos.has(num)) continue;   // números curtos dão falso positivo demais
    vistos.add(num);
    if (!numerosFonte.has(num)) suspeitas.push(`${m[1].replace(/\s+/g, ' ')} nº ${m[2].trim()}`);
  }
  return suspeitas;
}

// ============================================================
//  RESUMO POR IA
// ============================================================
const REGRAS_RIGIDAS = `
REGRAS RÍGIDAS (cumprimento obrigatório):
- Baseie-se EXCLUSIVAMENTE no documento anexado e nos dados factuais deste prompt. Não recorra a conhecimento prévio.
- Não invente números de lei, artigos, decretos, datas, valores, nomes ou citações. Só mencione um dispositivo se ele aparecer literalmente no material.
- Se o documento anexado não trouxer a justificativa do autor, escreva exatamente "Justificativa não consta do inteiro teor disponível." — nunca preencha a lacuna com suposição.
- Não inclua recomendação de voto, juízo de mérito, elogio ou crítica à proposição.
- Responda APENAS com o objeto JSON pedido, sem texto antes ou depois e sem cercas de código.`;

// PEC, MPV e MSC são femininas; o resto é masculino. Sem isto o modelo escreve
// "O PEC 231/2019".
const ARTIGO_FEMININO = new Set(['PEC', 'MPV', 'MSC', 'SUG', 'INC', 'PDN']);
const artigoDe = sigla => ARTIGO_FEMININO.has(sigla) ? 'A' : 'O';

function montarPrompt(it) {
  const d = it.despachos || {};
  const pp = it.parecerPlen;
  const es = it.emendaSenado;
  const votacao = textoEmVotacao(it);
  const autoria = it.autoriaPdf || (it.autoresApi || []).join(', ') || 'não informada';

  const blocoParecer = pp ? `

PARECER DE PLENÁRIO — ${dataBR(pp.data)}${pp.relator ? ` · relator ${pp.relator}` : ''}${pp.substitutivo ? ' · COM SUBSTITUTIVO ADOTADO' : ''}
${pp.pareceres.map(p => `· ${p.ementa}`).join('\n')}` : '';

  const blocoSenado = es ? `

RETORNO DO SENADO — ${it.cenarioNome}
${it.senadoFato}
· ${es.ems.ementa}` : '';

  // O objetivo descreve SEMPRE o texto apresentado. Quem conta o que mudou é a
  // coluna própria — descrever o texto em votação aqui repetia a mesma
  // informação nas duas colunas.
  const instrucaoObjetivo = `Uma frase única, começando por \\"${artigoDe(it.sigla)} ${it.chave}, de autoria de ${autoria}, tem como objetivo …\\", descrevendo o que a proposição faz NO TEXTO APRESENTADO pelo autor — ignore aqui substitutivos e emendas, que vão em campo separado. Ajuste APENAS as preposições da autoria (de/do/da/dos/das) para a concordância correta, mantendo os nomes exatamente como estão. Cite as leis alteradas pelo nome usual quando houver (ex.: Lei de Responsabilidade Fiscal).`;

  // O analista precisa dos dois lados para orientar o líder ponto a ponto na
  // reunião, mas em reunião ninguém lê parágrafo: o campo é uma lista curta do
  // que MUDOU em relação ao inteiro teor, com teto de tamanho no próprio pedido
  // — sem o teto o modelo devolve dois parágrafos e o campo vira ilegível.
  const chaveComparativo = votacao ? `,
  "comparativo": "MUITO BREVE — no máximo 4 itens, cada um com no máximo 20 palavras, separados por ponto e vírgula, tudo numa linha só. Comece por \\"${votacao.nome}: \\" e liste apenas o que esse texto ALTERA, INCLUI ou SUPRIME em relação ao inteiro teor apresentado, usando esses verbos e citando o dispositivo quando couber. Não descreva o que ficou igual e não repita o objetivo. Só afirme mudança que você verifique confrontando as peças anexadas; se o confronto não for possível, escreva exatamente \\"Não foi possível cotejar as peças.\\"${es?.parecerPos ? ' Ao final, acrescente \\" | Parecer da Câmara: \\" e, em até 20 palavras, o que o relator ACATA e o que REJEITA.' : ''}"` : '';

  const chaveParecer = (pp && !es) ? `,
  "parecer": "Uma frase completando o registro do parecer de Plenário: por quais comissões o relator opinou e a conclusão de cada uma. Não repita a data nem o nome do relator, que já constam. Baseie-se apenas nos pareceres acima e nas peças anexadas."` : '';

  return `Você prepara o resumo das proposições que o Colégio de Líderes da Câmara dos Deputados vai avaliar para eventual inclusão na pauta do Plenário.

PROPOSIÇÃO: ${it.chave}
AUTORIA (lista da reunião): ${autoria}
AUTORIA (Dados Abertos): ${(it.autoresApi || []).join(', ') || 'não informada'}
EMENTA: ${it.ementa || it.descricaoPdf || 'não informada'}
SITUAÇÃO ATUAL: ${d.situacaoAtual || 'não informada'}

DESPACHOS DE DISTRIBUIÇÃO REGISTRADOS:
${(d.distribuicao || []).join('\n') || '(nenhum despacho de distribuição a comissões registrado)'}

ANDAMENTO POR COLEGIADO:
${(d.comissoes || []).join('\n') || '(nenhum registro em comissão)'}${blocoParecer}${blocoSenado}

As peças estão anexadas, cada uma precedida de um rótulo que diz o que ela é.

Devolva um JSON com exatamente estas chaves:

{
  "objetivo": "${instrucaoObjetivo}",
  "justificativa": "Um parágrafo curto começando por \\"Segundo a justificativa apresentada pelo autor, …\\", resumindo os motivos que o AUTOR da proposição apresenta no inteiro teor original — não os do relator. Se o inteiro teor não contiver justificativa, use a frase de abstenção prevista nas regras.",
  "comissoes": "Uma frase sobre as comissões competentes, indicando quais estão pendentes de parecer, com base APENAS nos despachos e no andamento acima. Se não houver despacho de distribuição registrado, escreva exatamente \\"Aguardando despacho do presidente.\\""${chaveComparativo}${chaveParecer}
}
${blocoInstrucoes()}${REGRAS_RIGIDAS}`;
}

function blocoInstrucoes() {
  const t = (app.instrucoes || '').trim();
  return t ? `\nINSTRUÇÕES ADICIONAIS DA EQUIPE (complementam, não substituem, o pedido acima):\n${t}\n` : '';
}

/** O modelo às vezes devolve o JSON entre cercas ou com texto em volta. */
function extrairJSON(texto) {
  const t = String(texto || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t); } catch (_) {}
  const i = t.indexOf('{'), f = t.lastIndexOf('}');
  if (i >= 0 && f > i) {
    try { return JSON.parse(t.slice(i, f + 1)); } catch (_) {}
  }
  // Mostra o começo do que veio: sem isto, "não veio em JSON" não diz se o
  // modelo recusou, devolveu vazio ou foi cortado.
  const amostra = t.slice(0, 120).replace(/\s+/g, ' ');
  throw new Error(`resposta da IA não veio em JSON${amostra ? ` — recebido: "${amostra}…"` : ' — resposta vazia'}`);
}

async function resumirProposicao(it, signal) {
  // Item lido pelo portal (API fora): tenta de novo pela API — se ela voltou, os fatos passam a ser apurados.
  if (!it.idCamara || it.dadosPeloPortal) await carregarDadosDaProposicao(it);

  const { docs, fonte, temOriginal } = await reunirDocumentos(it, signal);
  const resposta = await chamarIA(montarPrompt(it), docs, signal);
  const j = extrairJSON(resposta);

  it.objetivo      = String(j.objetivo || '').trim();
  it.justificativa = String(j.justificativa || '').trim();
  it.comissoes     = String(j.comissoes || '').trim();
  it.comparativo   = String(j.comparativo || '').trim();
  it.senado        = it.senadoFato;
  it.parecer = (it.parecerPlen && !it.emendaSenado)
    ? `${it.parecerFato} ${String(j.parecer || '').trim()}`.trim()
    : it.parecerFato;

  it.refsSuspeitas = validarReferencias(`${it.objetivo} ${it.justificativa} ${it.comparativo}`, fonte);
  const votacao = textoEmVotacao(it);
  const avisos = it.lidoPorIA ? [it.avisoTeor || AVISO_LIDO_POR_IA] : [];
  if (it.dadosPeloPortal) {
    const ap = it.portalApurou || {};
    const falta = [!ap.tramitacao && (it.sigla === 'MPV' ? 'relatoria de Plenário' : 'situação da urgência, relatoria e emendas do Senado'), !ap.pareceres && 'parecer de Plenário'].filter(Boolean);
    avisos.push(`API da Câmara fora do ar: dados lidos do portal da Câmara (ficha de tramitação, pareceres, busca)${falta.length ? `; NÃO apurado: ${falta.join(', ')} — refaça a busca quando a API voltar` : ''}`);
  }
  if (!temOriginal) {
    it.justificativa = 'Justificativa não consta do inteiro teor disponível.';
    avisos.push('Inteiro teor indisponível — resumo feito só com ementa e tramitação.');
  }
  if (it.emendaSenado && !textoQueSaiuDaCamara(it.emendaSenado)) {
    avisos.push('Texto aprovado pela Câmara não localizado — cotejo feito contra o inteiro teor original.');
  }
  if (it.refsSuspeitas.length) avisos.push(`Conferir no original: ${it.refsSuspeitas.join('; ')}`);
  it.avisoTeor = avisos.join(' · ');
  it.modelo = `${app.config.provedor}/${app.config.modelo}`;
  it.geradoEm = new Date().toISOString();
  it.status = 'ok';
  it.erro = '';
}

async function resumirLote(chaves) {
  if (app.processando) return;
  if (!app.reuniao?.itens?.length) return;
  if (!app.config.apiKey) {
    mostrarToast('Configure uma chave de IA em ⚙ Configurações.', 'erro');
    return;
  }
  const alvo = chaves?.length
    ? app.reuniao.itens.filter(i => chaves.includes(i.chave))
    : app.reuniao.itens;
  if (!alvo.length) return;

  app.processando = true;
  app.abortar = new AbortController();
  document.getElementById('btn-parar').style.display = '';
  ['btn-resumir-todos', 'btn-resumir-selecionados'].forEach(id => document.getElementById(id).disabled = true);

  let feitos = 0, erros = 0;
  // Duas por vez: cada chamada carrega um PDF inteiro e os provedores limitam
  // requisições por minuto — mais paralelismo só antecipa o 429.
  await mapLimit(alvo, 2, async it => {
    if (app.abortar.signal.aborted) return;
    try {
      await resumirProposicao(it, app.abortar.signal);
    } catch (e) {
      if (e.name === 'AbortError') return;
      it.status = 'erro';
      it.erro = e.message;
      erros++;
    }
    atualizarProgresso(++feitos, alvo.length, 'Resumindo');
    atualizarLinha(it);
    atualizarSidebar();
  });

  app.processando = false;
  document.getElementById('btn-parar').style.display = 'none';
  document.getElementById('btn-resumir-todos').disabled = false;
  atualizarBotaoSelecionadas();
  atualizarProgresso(0, 0);
  // Recolhe antes de redesenhar: as linhas que o usuário editou durante o lote
  // não foram atualizadas (atualizarLinha respeita o campo em foco) e o
  // redesenho as jogaria fora.
  coletarEdicoes();
  renderizarTabela();

  // Salvamento automático ao fim de todo lote (inclusive interrompido): um
  // resumo que ficou só na tela se perdia ao fechar a aba.
  const salvo = feitos ? await salvarReuniao({ auto: true }).catch(e => ({ ok: false, erro: e.message })) : null;
  const sufixo = !salvo ? '' : salvo.ok ? ' Salvo automaticamente.' : ` Salvo só neste navegador (Firebase: ${salvo.erro}) — clique em Salvar depois.`;
  if (app.abortar.signal.aborted) mostrarToast(`Interrompido. ${feitos} de ${alvo.length} concluídas.${sufixo}`, 'aviso');
  else if (erros) mostrarToast(`${feitos - erros} resumidas, ${erros} com erro.${sufixo}`, 'aviso');
  else mostrarToast(`${feitos} proposições resumidas.${sufixo}`, salvo && !salvo.ok ? 'aviso' : 'sucesso');
}

// ============================================================
//  TABELA
// ============================================================
const CAMPOS_EDITAVEIS = ['objetivo', 'justificativa', 'comparativo', 'situacao', 'apensacao', 'comissoes', 'relatoria', 'parecer', 'senado'];

function renderizarTabela() {
  const tbody = document.getElementById('lid-tbody');
  if (!app.reuniao) { tbody.innerHTML = ''; return; }
  tbody.innerHTML = app.reuniao.itens.map(linhaHTML).join('');

  tbody.querySelectorAll('.lid-check').forEach(cb => cb.addEventListener('change', e => {
    if (e.target.checked) app.selecionados.add(cb.dataset.chave);
    else app.selecionados.delete(cb.dataset.chave);
    cb.closest('tr').classList.toggle('lid-sel', e.target.checked);
    atualizarBotaoSelecionadas();
  }));

  tbody.querySelectorAll('.lid-edit').forEach(el => el.addEventListener('blur', () => {
    const it = app.reuniao.itens.find(x => x.chave === el.dataset.chave);
    if (it) it[el.dataset.campo] = el.textContent.trim();
  }));
  aplicarBuscaLista();   // linhas recriadas: o filtro ativo continua valendo
}

// ---------- BUSCA NA LISTA ----------
// Filtra a tabela e a barra lateral em tempo real. O alvo é o CONTEÚDO do
// item (número, proposição, autores, ementa e todos os campos do resumo), não
// só o que está visível — buscar "aposta" acha o item cuja ementa fala de
// apostas mesmo com a coluna fora da tela.
function textoBuscavelDoItem(it) {
  return semAcento([it.numItem, it.chave, it.celulaProp, it.autoriaPdf,
    (it.autoresApi || []).join(' '), it.ementa, it.objetivo, it.justificativa,
    it.comparativo, it.situacao, it.apensacao, it.comissoes, it.relatoria,
    it.parecer, it.senado, it.cenarioNome].filter(Boolean).join('\n'));
}

function aplicarBuscaLista() {
  const campo = document.getElementById('lid-busca');
  if (!campo || !app.reuniao) return;
  const bruto = campo.value.trim();
  const termo = semAcento(bruto);
  // "pl4822/25", "PL 4822 2025" → também batem com a chave "PL 4822/2025"
  const ref = refDemanda(bruto);
  const chaveRef = ref ? semAcento(ref.chave) : null;

  const itens = app.reuniao.itens;
  const bateCache = new Map();
  const bate = chave => {
    if (bateCache.has(chave)) return bateCache.get(chave);
    const it = itens.find(x => x.chave === chave);
    const alvo = it ? textoBuscavelDoItem(it) : '';
    const b = !termo || alvo.includes(termo) || (chaveRef !== null && alvo.includes(chaveRef));
    bateCache.set(chave, b);
    return b;
  };

  let visiveis = 0;
  document.querySelectorAll('#lid-tbody tr[data-chave]').forEach(tr => {
    const b = bate(tr.dataset.chave);
    tr.style.display = b ? '' : 'none';
    if (b) visiveis++;
  });
  document.querySelectorAll('#lista-itens .lid-item-side').forEach(el => {
    el.style.display = bate(el.dataset.chave) ? '' : 'none';
  });

  const st = document.getElementById('lid-action-status');
  if (st && termo) st.textContent = `${visiveis} de ${itens.length} proposições na busca`;
  else if (st) st.textContent = `${itens.length} proposições · ${itens.filter(i => i.status === 'ok').length} resumidas`;
}

/** Enter na busca: rola até o primeiro resultado visível. */
function irAoPrimeiroResultado() {
  document.querySelector('#lid-tbody tr[data-chave]:not([style*="none"])')
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function linhaHTML(it) {
  const marcada = app.selecionados.has(it.chave);
  const campo = (nome, rotulo) =>
    `<span class="lid-edit" contenteditable="true" data-chave="${esc(it.chave)}" data-campo="${nome}" data-vazio="${rotulo}">${esc(it[nome] || '')}</span>`;
  const link = it.urlInteiroTeor
    ? `<a class="lid-link" href="${esc(it.urlInteiroTeor)}" target="_blank" rel="noopener">inteiro teor ↗</a>` : '';
  const apenso = it.ehPrincipal ? '<span class="lid-apenso">principal</span>' : '';
  const etiquetas = etiquetasDe(it).map(t => `<span class="lid-marca">${esc(t)}</span>`).join('');
  const badgesPode =
    ((it.solicitacaoPodemos || []).length ? `<span class="lid-badge-pauta" title="Coluna Solicitações de Pauta da lista: ${esc(it.extrasPdf?.solicitacoes || '')}">${esc(rotuloPautaPodemos(it.solicitacaoPodemos))}</span>` : '') +
    (autoriaPodemosVale(it) ? `<span class="lid-badge-pode">★ ${rotuloAutoriaPodemosItem(it)} Podemos</span>` : '') +
    (it.relatorPodemos ? '<span class="lid-badge-rel">Relatoria Podemos</span>' : '') +
    (it.comissaoMistaPodemos || []).map(p => `<span class="lid-badge-rel" title="Na célula Relator da lista">${esc(rotuloComissaoMista(p))}</span>`).join('') +
    apensadosPodemosValidos(it).map(a => `<span class="lid-badge-apens">Apensado Podemos: ${esc(a.chave)}</span>`).join('');
  const erro = it.erro ? `<span class="lid-erro-msg">${esc(it.erro)}</span>` : '';
  const avisoTxt = avisosDe(it);
  const aviso = avisoTxt ? `<span class="lid-erro-msg" style="color:var(--amarelo)">${esc(avisoTxt)}</span>` : '';

  return `<tr class="${marcada ? 'lid-sel' : ''}" data-chave="${esc(it.chave)}">
    <td class="lid-c-check"><input type="checkbox" class="lid-check" data-chave="${esc(it.chave)}" ${marcada ? 'checked' : ''}></td>
    <td class="lid-c-num">${esc(it.numItem)}</td>
    <td class="lid-c-prop">
      ${esc(it.chave)}${etiquetas}${apenso}
      <span class="lid-badge ${it.status}">${rotuloStatus(it.status)}</span>
      ${badgesPode}
      ${link}${erro}${aviso}
    </td>
    <td class="lid-c-aut">${esc(it.autoriaPdf || (it.autoresApi || []).join(', '))}</td>
    <td class="lid-c-obj">${campo('objetivo', 'Objetivo')}</td>
    <td class="lid-c-just">${campo('justificativa', 'Justificativa')}</td>
    <td class="lid-c-comp">${campo('comparativo', '—')}</td>
    <td class="lid-c-sit">${campo('situacao', 'Situação')}</td>
    <td class="lid-c-ape">${campo('apensacao', 'Apensação')}</td>
    <td class="lid-c-com">${campo('comissoes', 'Comissões')}</td>
    <td class="lid-c-rel">${campo('relatoria', 'Relatoria')}</td>
    <td class="lid-c-par">${campo('parecer', 'Parecer de Plenário')}</td>
    <td class="lid-c-sen">${campo('senado', 'Emendas do Senado')}</td>
    <td class="lid-c-cen">${esc(it.cenarioNome || '')}</td>
  </tr>`;
}

const rotuloStatus = s => ({ pendente: 'pendente', dados: 'dados', ok: 'resumida', erro: 'erro' }[s] || s);

/** Etiquetas que acompanham o número da proposição. Vêm de duas origens que
 *  podem divergir: o marcador escrito na lista pela Liderança e o cenário
 *  apurado nos Dados Abertos. Quando divergem, as duas aparecem — esconder
 *  qualquer uma delas seria esconder a divergência. */
/** Alertas exibíveis. Reuniões salvas antes de o cenário virar coluna têm o
 *  texto dele gravado dentro do avisoTeor — na exibição ele sai daqui, senão
 *  voltaria a aparecer mesmo depois da mudança. */
function avisosDe(it) {
  return String(it.avisoTeor || '').split(' · ')
    .filter(a => a.trim() && !/^Cenário \d/.test(a.trim()))
    .join(' · ');
}

function etiquetasDe(it) {
  const out = [];
  if (it.marcador) out.push(it.marcador);
  const voltouDoSenado = it.cenario === 6 || it.cenario === 7;
  if (voltouDoSenado && !/EMS/.test(it.marcador || '')) out.push('EMS (apurado)');
  // Só afirma a ausência quando a fonte foi de fato consultada (com a API fora, a ficha do portal).
  const consultou = !it.dadosPeloPortal || it.portalApurou?.tramitacao;
  if (/EMS/.test(it.marcador || '') && it.cenario && !voltouDoSenado && consultou) out.push(`sem EMS ${it.dadosPeloPortal ? 'na ficha do portal' : 'nos dados abertos'}`);
  return out;
}

/** Redesenha só a linha alterada — com 80+ proposições, redesenhar a tabela
 *  inteira a cada resumo apagaria a edição em curso do usuário. */
function atualizarLinha(it) {
  const cb = document.querySelector(`.lid-check[data-chave="${cssEscape(it.chave)}"]`);
  const tr = cb?.closest('tr');
  if (!tr) return;
  const novo = document.createElement('tbody');
  novo.innerHTML = linhaHTML(it);
  const nova = novo.firstElementChild;
  // Não mexe na linha que está sendo editada neste momento.
  if (tr.contains(document.activeElement)) return;
  tr.replaceWith(nova);
  nova.querySelector('.lid-check')?.addEventListener('change', e => {
    if (e.target.checked) app.selecionados.add(it.chave); else app.selecionados.delete(it.chave);
    nova.classList.toggle('lid-sel', e.target.checked);
    atualizarBotaoSelecionadas();
  });
  nova.querySelectorAll('.lid-edit').forEach(el => el.addEventListener('blur', () => {
    it[el.dataset.campo] = el.textContent.trim();
  }));
}

const cssEscape = s => (window.CSS?.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

function marcarTodas(marcar) {
  app.selecionados.clear();
  if (marcar) app.reuniao?.itens.forEach(i => app.selecionados.add(i.chave));
  renderizarTabela();
  atualizarBotaoSelecionadas();
}

function atualizarBotaoSelecionadas() {
  const btn = document.getElementById('btn-resumir-selecionados');
  const n = app.selecionados.size;
  btn.disabled = n === 0 || app.processando;
  btn.querySelector('[data-role="sel-label"]').textContent =
    n ? `Resumir ${n} selecionada${n > 1 ? 's' : ''}` : 'Resumir selecionadas';
}

function atualizarSidebar() {
  const info = document.getElementById('reuniao-info');
  if (!app.reuniao) {
    info.className = 'sessao-info empty';
    info.innerHTML = '<span>Nenhuma reunião carregada</span>';
    document.getElementById('sidebar-itens-section').style.display = 'none';
    return;
  }
  const itens = app.reuniao.itens;
  const prontas = itens.filter(i => i.status === 'ok').length;
  info.className = 'sessao-info';
  // Se o título está sendo editado, não redesenha o bloco — a sidebar é
  // atualizada a cada item processado e apagaria o campo no meio da digitação.
  if (app._editandoTitulo) return;
  info.innerHTML = `<span class="lid-titulo-linha">
      <strong>${esc(app.reuniao.titulo)}</strong>
      <button id="btn-editar-titulo" class="lid-btn-lapis" title="Renomear a reunião">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>
        </svg>
      </button>
    </span>
    <span style="font-size:11px;color:var(--text-dim)">${itens.length} proposições · ${prontas} resumidas</span>`;
  document.getElementById('btn-editar-titulo').addEventListener('click', editarTituloReuniao);

  document.getElementById('sidebar-itens-section').style.display = '';
  document.getElementById('lista-itens').innerHTML = itens.map(i => `
    <div class="lid-item-side" data-chave="${esc(i.chave)}">
      <span class="pt ${i.status}"></span>
      <span class="num">${esc(i.numItem)}</span>
      <span>${esc(i.chave)}</span>
    </div>`).join('');

  document.getElementById('lista-itens').querySelectorAll('.lid-item-side').forEach(el => {
    el.addEventListener('click', () => {
      const cb = document.querySelector(`.lid-check[data-chave="${cssEscape(el.dataset.chave)}"]`);
      cb?.closest('tr')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  const st = document.getElementById('lid-action-status');
  st.textContent = `${itens.length} proposições · ${prontas} resumidas`;
  aplicarBuscaLista();   // a lista lateral acabou de ser recriada — refiltra
}

/** Troca o título por um campo de edição; Enter/clicar fora salva, Esc cancela.
 *  Salva direto no Firebase — renomear é ação explícita, não pode se perder. */
function editarTituloReuniao() {
  const info = document.getElementById('reuniao-info');
  if (!app.reuniao || app._editandoTitulo) return;
  app._editandoTitulo = true;
  const original = app.reuniao.titulo;
  info.innerHTML = '<input type="text" id="input-titulo-reuniao" class="form-input" style="font-size:13px;padding:5px 8px">';
  const campo = document.getElementById('input-titulo-reuniao');
  campo.value = original;
  campo.focus();
  campo.select();

  let terminado = false;
  const terminar = async (salvar) => {
    if (terminado) return;
    terminado = true;
    app._editandoTitulo = false;
    const novoTitulo = campo.value.trim();
    if (salvar && novoTitulo && novoTitulo !== original) {
      app.reuniao.titulo = novoTitulo;
      atualizarSidebar();
      await salvarReuniao();
      carregarHistorico();
    } else {
      atualizarSidebar();
    }
  };
  campo.addEventListener('keydown', e => {
    if (e.key === 'Enter') terminar(true);
    if (e.key === 'Escape') terminar(false);
  });
  campo.addEventListener('blur', () => terminar(true));
}

function atualizarProgresso(feitos, total, rotulo = '') {
  const wrap = document.getElementById('lid-progresso-wrap');
  if (!total) { wrap.style.display = 'none'; return; }
  wrap.style.display = '';
  document.getElementById('lid-progresso-bar').style.width = `${Math.round(100 * feitos / total)}%`;
  document.getElementById('lid-progresso-label').textContent = `${rotulo} ${feitos}/${total}`;
}

// ============================================================
//  PLANILHA
// ============================================================
// ============================================================
//  MENSAGEM WHATSAPP — "Projetos do Podemos" (espelho do botão do Plenário)
// ============================================================
const itemDoPodemosLideres = it =>
  autoriaPodemosVale(it) || !!it.relatorPodemos || apensadosPodemosValidos(it).length > 0 || (it.comissaoMistaPodemos || []).length > 0
  || (it.solicitacaoPodemos || []).length > 0;
const rotuloComissaoMista = p => `${p.papel} da comissão mista: ${p.nome} (Podemos)`;

// ---------- Autoria do Podemos: recurso e PEC (02/12/2026) ----------
// A mensagem de WhatsApp separa autoria e coautoria do Podemos como o botão do Plenário, com os nomes da bancada em negrito.
//   · Recurso (item "REC 11/2026 (Principal: PL …)"): diz quem assinou o recurso e, em seguida, de quem é o projeto.
//     As assinaturas do recurso são buscadas na Câmara e ficam guardadas no item (recAut).
//   · PEC: precisa de 171 assinaturas, e assinar junto não é autoria que a Liderança queira destacar. PEC — a do
//     item ou a apensada — só conta como do Podemos quando o PRIMEIRO signatário é da bancada, e só ele é nomeado.
//     A regra vale na mensagem, nos selos da tabela, na coluna de apensação e no PDF.
//   · A autoria do requerimento de urgência chegou a sair na mensagem e foi retirada no mesmo dia, a pedido.
const recDe = txt => {
  const m = String(txt || '').match(/\bREC\.?\s*n?\.?\s*[º°]?\s*(\d{1,5})\s*\/\s*(\d{4})/i);
  return m ? { numero: +m[1], ano: +m[2], rotulo: `REC ${+m[1]}/${m[2]}` } : null;
};
const assinaturaVale = (guardada, ref) => !!guardada && !!ref && guardada.rotulo === ref.rotulo;
const assinouPodemos = a => !!a && ((a.autor || []).length > 0 || (a.coautores || []).length > 0);
const ehPEC = chave => /^PEC\b/i.test(String(chave || ''));
/** Autor (1º signatário) e coautores do Podemos na matéria do item. */
const papelPodemosDoItem = it => it.autoresPodemosPapel
  || (it.autoriaPrincipalPodemos === false ? { coautores: it.autoresPodemos || [] } : { autor: it.autoresPodemos || [] });
/** A autoria da matéria conta como do Podemos? Em PEC, só com o 1º signatário da bancada. */
const autoriaPodemosVale = it => !!it.autoriaPodemos && (!ehPEC(it.chave) || (papelPodemosDoItem(it).autor || []).length > 0);
/** Os nomes do selo de autoria: em PEC, só o 1º signatário. */
const nomesAutoriaPodemos = it => ehPEC(it.chave) ? (papelPodemosDoItem(it).autor || []) : (it.autoresPodemos || []);
const rotuloAutoriaPodemosItem = it => !ehPEC(it.chave) && it.autoriaPrincipalPodemos === false ? 'Coautoria' : 'Autoria';
/** Apensados que contam como do Podemos: PEC apensada só entra com o 1º signatário da bancada (não conferido = não entra). */
const apensadosPodemosValidos = it => (it.apensadosPodemos || []).filter(a => !ehPEC(a.chave) || a.primeiroPodemos === true);
const autoresDoApensado = a => ehPEC(a.chave) ? [a.autorPodemos].filter(Boolean) : (a.autores || []);
/** A linha "Apensado do Podemos: …" da coluna de apensação ('' sem apensados). */
const linhaApensadosPodemos = (lista, nomesDe) => lista.length
  ? `Apensado do Podemos: ${lista.map(a => `${a.chave} (${nomesDe(a).join(', ')})`).join('; ')}.` : '';
/** O item entra na mensagem: é do Podemos pela matéria, ou pelo recurso assinado pela bancada. */
const itemDoPodemosMensagem = it => itemDoPodemosLideres(it)
  || (assinaturaVale(it.recAut, recDe(it.celulaProp)) && assinouPodemos(it.recAut));

/** Assinaturas de uma proposição pelo número: [{ nome, ordem, isPodemos }] em ordem de assinatura.
 *  null = a Câmara não tem. Lança erro quando a consulta falha — "não achei" não é "não assinou". */
async function assinaturasPorNumero(sigla, numero, ano) {
  const r = await fetch(`${API_BASE}/proposicoes?siglaTipo=${sigla}&numero=${numero}&ano=${ano}&itens=5`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const achada = ((await r.json()).dados || [])[0];
  if (!achada) return null;
  const ra = await fetch(`${API_BASE}/proposicoes/${achada.id}/autores`);
  if (!ra.ok) throw new Error(`HTTP ${ra.status}`);
  const bancada = await bancadaPodemos();
  if (!bancada) throw new Error('bancada do Podemos não disponível');
  return ((await ra.json()).dados || []).filter(a => a.nome)
    .map(a => ({ nome: a.nome, ordem: a.ordemAssinatura, isPodemos: /\/deputados\/\d+/.test(a.uri || '') && bancada.has(nomeChave(a.nome)) }))
    .sort((x, y) => (Number(x.ordem) || 999) - (Number(y.ordem) || 999));
}

/** Busca o que a mensagem precisa e o item ainda não tem. Devolve { mudou, incertos: [o que não foi conferido] }. */
async function apurarAutoriasDaMensagem({ silencioso = false } = {}) {
  const itens = app.reuniao?.itens || [];
  const recursos = new Map();   // rótulo → { ref, itens } — apensado e principal dividem o mesmo recurso
  for (const it of itens) {
    const ref = recDe(it.celulaProp);
    if (!ref || assinaturaVale(it.recAut, ref)) continue;
    const t = recursos.get(ref.rotulo) || { ref, itens: [] };
    t.itens.push(it); recursos.set(ref.rotulo, t);
  }
  const pecs = new Map();       // "PEC 25/2022" → apensados (de itens diferentes) à espera do 1º signatário
  for (const it of itens) for (const a of (it.apensadosPodemos || [])) {
    if (ehPEC(a.chave) && a.primeiroPodemos === undefined) pecs.set(a.chave, [...(pecs.get(a.chave) || []), a]);
  }
  const semPapel = itens.filter(it => it.autoriaPodemos && it.idCamara && !it.autoresPodemosPapel);

  if (!silencioso && (recursos.size || pecs.size || semPapel.length)) mostrarToast('Conferindo as assinaturas na Câmara…', 'info');
  const incertos = [];
  let mudou = false;
  await mapLimit([...recursos.values()], 4, async t => {
    try {
      const ass = await assinaturasPorNumero('REC', t.ref.numero, t.ref.ano);
      // Recurso que a Câmara não tem fica registrado como conferido e sem assinaturas — senão seria buscado a cada cópia.
      const a = ass ? { rotulo: t.ref.rotulo, ...papeisPodemos(ass), primeiro: ass[0]?.nome || '', total: ass.length } : { rotulo: t.ref.rotulo, primeiro: '', total: 0 };
      for (const it of t.itens) it.recAut = a;
      mudou = true;
    } catch (_) { incertos.push(t.ref.rotulo); }
  });
  await mapLimit([...pecs.entries()], 4, async ([chave, aps]) => {
    try {
      const m = chave.match(/^PEC\s+(\d+)\/(\d{4})$/i);
      const ass = m ? await assinaturasPorNumero('PEC', m[1], m[2]) : null;
      const primeiro = papeisPodemos(ass || []).autor;
      for (const a of aps) { a.primeiroPodemos = primeiro.length > 0; a.autorPodemos = primeiro[0] || ''; }
      mudou = true;
    } catch (_) { incertos.push(chave); }
  });
  await mapLimit(semPapel, 6, async it => {
    const papel = papeisPodemos(await autoresDetalhados(it.idCamara));
    if (papel.autor.length || papel.coautores.length) { it.autoresPodemosPapel = papel; mudou = true; }
  });
  // Reunião salva antes da regra das PECs: a coluna de apensação ainda nomeia a PEC apensada com todos os
  // signatários do Podemos. Só a linha escrita pelo sistema é trocada; texto que o analista editou fica como está.
  for (const it of itens) {
    const todos = it.apensadosPodemos || [];
    if (!todos.some(a => ehPEC(a.chave)) || typeof it.apensacao !== 'string') continue;
    const antiga = linhaApensadosPodemos(todos, a => a.autores || []);
    const nova = linhaApensadosPodemos(apensadosPodemosValidos(it), autoresDoApensado);
    if (antiga === nova) continue;
    const linhasAp = it.apensacao.split('\n'), k = linhasAp.indexOf(antiga);
    if (k === -1) continue;
    if (nova) linhasAp[k] = nova; else linhasAp.splice(k, 1);
    it.apensacao = linhasAp.join('\n'); mudou = true;
  }
  return { mudou, incertos };
}

/** Confere as assinaturas que faltam e, se algo mudou, redesenha a tabela e salva. A tabela TEM de ser redesenhada:
 *  a próxima leitura das células editáveis devolveria ao item o texto antigo da coluna de apensação. */
async function completarAssinaturas({ silencioso = false } = {}) {
  const reuniao = app.reuniao;
  if (!reuniao?.itens?.length) return { mudou: false, incertos: [] };
  const foto = fotografarEdicoes();
  const r = await apurarAutoriasDaMensagem({ silencioso });
  if (r.mudou && app.reuniao === reuniao) {
    redesenharComEdicoes(foto);
    atualizarSidebar();
    await salvarReuniao({ auto: true }).catch(() => null);
  }
  return r;
}

function montarMensagemPodemos() {
  const itens = app.reuniao?.itens || [];
  // Um bloco por ITEM da lista: o item 12 tem duas proposições (apensado e
  // principal), mas na mensagem é uma entrada só, com a célula como está na
  // lista. Preferimos a linha que qualificou por autoria.
  const porItem = new Map();
  for (const it of itens.filter(itemDoPodemosMensagem)) {
    const atual = porItem.get(it.numItem);
    if (!atual || (autoriaPodemosVale(it) && !autoriaPodemosVale(atual))) porItem.set(it.numItem, it);
  }

  const neg = n => `*${String(n).trim()}*`;                 // nome de deputado do Podemos: negrito do WhatsApp
  const nomes = l => (l || []).map(neg).join(', ');
  /** "Autoria…: *Fulano*" / "Coautoria…: *Beltrano*" — só os nomes do Podemos, como no Plenário. */
  const linhasPodemos = (a, de) => [
    (a.autor || []).length ? `Autoria${de}: ${nomes(a.autor)}` : '',
    (a.coautores || []).length ? `Coautoria${de}: ${nomes(a.coautores)}` : ''].filter(Boolean);

  const blocos = [...porItem.values()].map(it => {
    // Negrito do WhatsApp (*texto*) na linha do item; o "* " inicial segue
    // sendo o marcador literal do formato combinado.
    const linhas = [`* *Item ${it.numItem} - ${it.celulaProp || it.chave}*`];

    // Recurso: na lista, a coluna de autoria desses itens traz quem assinou o RECURSO, não o projeto.
    const refRec = recDe(it.celulaProp);
    const rec = assinaturaVale(it.recAut, refRec) ? it.recAut : null;
    if (refRec) {
      if (assinouPodemos(rec)) linhas.push(...linhasPodemos(rec, ' do recurso'));
      else {
        const quem = it.autoriaPdf || (rec?.primeiro ? `${rec.primeiro}${rec.total > 1 ? ' e outros' : ''}` : '');
        if (quem) linhas.push(`Autoria do recurso: ${quem}`);
      }
    }
    // Matéria: depois do recurso, a linha diz de qual proposição é a autoria.
    const de = refRec ? ` do ${it.chave}` : '';
    const papel = papelPodemosDoItem(it);
    if (autoriaPodemosVale(it) && assinouPodemos(papel)) linhas.push(...linhasPodemos(ehPEC(it.chave) ? { autor: papel.autor } : papel, de));
    else linhas.push(`Autoria${de}: ${(refRec ? '' : it.autoriaPdf) || (it.autoresApi || []).join(', ') || 'não informada'}`);

    // A ementa da Câmara às vezes traz linha em branco ("…\n\nNOVA EMENTA: …"), que partia o bloco no WhatsApp.
    linhas.push(`Ementa: ${String(it.ementa || it.descricaoPdf || '(sem ementa)').replace(/\s+/g, ' ').trim()}`);
    // Mensagem vai para fora da equipe: o mesmo filtro do PDF (sem a falha da API da Câmara).
    if (it.situacao) linhas.push(`Situação: ${semFalhaDeApi(it.situacao)}`);
    for (const a of apensadosPodemosValidos(it)) {
      linhas.push(`Apensado do Podemos: ${a.chave} (${nomes(autoresDoApensado(a))})`);
    }
    if (it.relatorPodemos) linhas.push(`Relatoria de Plenário: ${neg(semFalhaDeApi(it.relatorDesignado || it.relatoria))}`);
    for (const p of (it.comissaoMistaPodemos || [])) linhas.push(`${p.papel} da comissão mista: ${neg(p.nome)} (Podemos)`);
    if ((it.solicitacaoPodemos || []).length) {
      const det = it.solicitacaoPodemos.map(x => (x.deputado ? `Dep. ${neg(x.quem)}` : '') + (x.prop ? `${x.deputado ? ' ' : ''}(${x.prop})` : '')).filter(Boolean);
      linhas.push('Pauta pedida pelo Podemos' + (det.length ? `: ${det.join('; ')}` : ''));
    }
    return linhas.join('\n');
  });

  if (!blocos.length) return null;
  return `PROJETOS DO PODEMOS PARA REUNIÃO DE LÍDERES\n\n${blocos.join('\n\n')}`;
}

/** Quantos itens a mensagem traz. A linha do item sai em negrito ("* *Item 30 - …*") desde que o formato ganhou
 *  o asterisco do WhatsApp; a contagem ainda procurava "* Item " e o aviso dizia "0 item(ns)" com a mensagem cheia. */
const itensNaMensagemPodemos = msg => (String(msg || '').match(/^\* \*?Item /gm) || []).length;

async function copiarMensagemPodemos() {
  if (!app.reuniao?.itens?.length) { mostrarToast('Nenhuma reunião carregada.', 'erro'); return; }
  // Reunião antiga sem os campos do Podemos: completa antes, senão a mensagem
  // sai vazia sem estar errada — só desinformada.
  if (app.reuniao.itens.some(camposNovosFaltando)) await completarDadosFaltantes();
  // Assinaturas dos recursos e 1º signatário das PECs apensadas: buscados aqui e guardados na reunião.
  const { incertos } = await completarAssinaturas();
  // Assinatura não conferida pode esconder um item do Podemos: a mensagem não sai como se tudo tivesse sido visto.
  const avisoIncertos = incertos.length
    ? ` ⚠ Não consegui conferir quem assinou ${incertos.join(', ')} — pode faltar item ou autoria. Copie de novo em instantes.` : '';
  const msg = montarMensagemPodemos();
  if (!msg) {
    mostrarToast('Nenhum item com autoria, apensado ou relatoria do Podemos nesta reunião.' + avisoIncertos, 'aviso');
    return;
  }
  const n = itensNaMensagemPodemos(msg);
  try {
    await navigator.clipboard.writeText(msg);
  } catch (_) {
    // fallback: alguns contextos negam o clipboard assíncrono
    const ta = document.createElement('textarea');
    ta.value = msg;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  mostrarToast(`✓ ${n} item(ns) do Podemos copiados — cole no WhatsApp.` + avisoIncertos, incertos.length ? 'aviso' : 'sucesso');
}

// ============================================================
//  PDF (via window.print, mesmo caminho do módulo de Plenário)
// ============================================================
async function carregarLogoDataUrl() {
  try {
    const res = await fetch(chrome.runtime.getURL('icons/podemos-logo.png'));
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onloadend = () => resolve(fr.result);
      fr.onerror   = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  } catch (_) { return null; }
}

/** As mesmas colunas da interface, MENOS "Emendas do Senado" — ela lista os
 *  documentos considerados, que interessam à revisão, não à reunião. */
/** O PDF vai para fora da equipe: nada de mensagem de falha da API da Câmara
 *  (pedido de 10/11/2026). Sai o aviso "API da Câmara fora do ar…", a nota de
 *  fonte da apensação e o "(API fora do ar)" dos campos não apurados — que
 *  continuam ditos "Não apurado(a).". A tela e a planilha mantêm a explicação. */
function semFalhaDeApi(txt) {
  return String(txt || '')
    .split(' · ').filter(a => !/^\s*API da Câmara fora do ar/i.test(a)).join(' · ')
    .split('\n').filter(l => !/^\(Apensação pela busca do portal; API da Câmara fora do ar\.\)$/.test(l.trim())).join('\n')
    .replace(/Não apurada — a API de Dados Abertos da Câmara está fora do ar; refaça a busca quando ela voltar, antes de usar\./g, 'Não apurada.')
    .replace(/Não apurada — a consulta de tramitação na Câmara falhou; refaça a busca antes de usar\./g, 'Não apurada.')
    .replace(/\s*\((?:API (?:e busca do portal )?fora do ar|consulta à Câmara falhou|principal não apurado — API fora do ar)\)/g, '')
    .replace(/\s*\(API da Câmara fora do ar \([^)]*\) e o portal também falhou \([^)]*\)\)/g, '')
    .trim();
}

function _htmlImpressaoLideres(reuniao, logoDataUrl) {
  const itens = reuniao.itens || [];
  const meta = `${esc(reuniao.titulo || '')} · ${itens.length} proposição(ões)`;

  const linhas = itens.map(it => {
    const marcas = etiquetasDe(it).map(t => `<span class="marca">${esc(t)}</span>`).join('');
    const apenso = it.ehPrincipal ? '<span class="apenso">principal</span>' : '';
    const avisoTxt = semFalhaDeApi(avisosDe(it));
    const aviso  = avisoTxt ? `<div class="aviso">${esc(avisoTxt)}</div>` : '';
    // Tarja amarela para autoria/relatoria do Podemos, com o selo textual junto
    // — numa impressão em preto e branco a tarja some, o selo fica.
    const doPode = itemDoPodemosLideres(it);
    // Cada selo nomeia o(a) deputado(a) do Podemos que dá o atributo — o selo
    // sem nome obrigava a caçar na linha quem era.
    const nomesAut = nomesAutoriaPodemos(it).join(', ');
    const selos =
      ((it.solicitacaoPodemos || []).length ? `<span class="selo-pauta">${esc(rotuloPautaPodemos(it.solicitacaoPodemos))}</span>` : '') +
      (autoriaPodemosVale(it) ? `<span class="selo-pode">★ ${rotuloAutoriaPodemosItem(it)} Podemos${nomesAut ? ': ' + esc(nomesAut) : ''}</span>` : '') +
      (it.relatorPodemos ? `<span class="selo-rel">Relatoria Podemos${(it.relatorDesignado || it.relatoria) ? ': ' + esc(it.relatorDesignado || it.relatoria) : ''}</span>` : '') +
      (it.comissaoMistaPodemos || []).map(p => `<span class="selo-rel">${esc(rotuloComissaoMista(p))}</span>`).join('') +
      apensadosPodemosValidos(it).map(a => `<span class="selo-apens">Apensado Podemos: ${esc(a.chave)}${autoresDoApensado(a).length ? ' (' + esc(autoresDoApensado(a).join(', ')) + ')' : ''}</span>`).join('');
    return `<tr${doPode ? ' class="pode"' : ''}>
      <td class="c-num">${esc(it.numItem)}</td>
      <td class="c-prop"><b>${esc(it.chave)}</b>${marcas}${apenso}${selos}${aviso}</td>
      <td>${esc(it.autoriaPdf || (it.autoresApi || []).join(', '))}</td>
      <td>${esc(it.objetivo)}</td>
      <td>${esc(it.justificativa)}</td>
      <td>${esc(it.comparativo || '')}</td>
      <td>${esc(semFalhaDeApi(it.situacao))}</td>
      <td>${esc(semFalhaDeApi(it.apensacao))}</td>
      <td>${esc(it.comissoes)}</td>
      <td>${esc(semFalhaDeApi(it.relatoria))}</td>
      <td>${esc(semFalhaDeApi(it.parecer))}</td>
    </tr>`;
  }).join('');

  // Cabeçalho no padrão do PDF do módulo de Plenário: espaçador + título
  // centrado + logo à direita, filete verde, linha de meta em itálico.
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>${esc(reuniao.titulo || 'Reunião de Líderes')}</title>
  <style>
    @page { size:A4 landscape; margin:9mm 9mm 11mm; @bottom-center { content: counter(page); font-size:8pt; color:#888; } }
    * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    body { font-family:'Segoe UI',Arial,sans-serif; color:#1a1a1a; margin:0; }
    .cab { display:flex; align-items:center; gap:16px; }
    .cab .tit { flex:1; text-align:center; }
    .cab .tit h1 { font-size:16pt; font-weight:700; color:#003c1f; margin:0; }
    .cab .tit p  { font-size:10pt; color:#003c1f; margin:2px 0 0; }
    .cab img { height:42px; }
    .cab .sp { width:42px; }
    .rule { border-bottom:2px solid #00A859; margin:6px 0 8px; }
    .meta { text-align:center; font-style:italic; font-size:9pt; color:#6b7280; margin-bottom:10px; }
    table { width:100%; border-collapse:collapse; table-layout:fixed; font-size:7pt; }
    th { background:#e7f4ec; color:#003c1f; font-weight:700; text-align:left;
         padding:3px 4px; border:1px solid #c4d6cb; }
    td { padding:3px 4px; border:1px solid #d7ded9; vertical-align:top; line-height:1.32; overflow-wrap:break-word; }
    /* Linha PODE quebrar entre páginas. Com break-inside:avoid, toda linha alta
       que não coubesse no espaço restante pulava inteira para a página seguinte
       e deixava meia página em branco — MEDIDO: só esta regra respondia por ~1/4
       das páginas do documento. O cabeçalho repete em cada página e as bordas
       seguram a leitura da linha partida. */
    thead { display:table-header-group; }
    /* Sem zebra: linha branca por padrão, e só a tarja amarela do Podemos
       marca linha — a alternância verde/branca disputava atenção com ela. */
    tbody tr.pode td { background:#fff3bf; }
    .selo-pode, .selo-rel, .selo-apens, .selo-pauta { display:block; width:fit-content; margin-top:3px; padding:0 5px;
      border-radius:4px; font-size:6.5pt; font-weight:700; }
    .selo-pode { color:#b3261e; border:1px solid #b3261e; }
    .selo-rel  { color:#0a4a7a; border:1px solid #0a4a7a; }
    .selo-pauta { color:#fff; background:#1d4ed8; border:1px solid #1d4ed8; }
    .selo-apens { color:#02484d; border:1px solid #02484d; }
    .c-num  { width:3%; text-align:center; color:#666; }
    .c-prop { width:8%; }
    .marca  { display:inline-block; margin-left:4px; padding:0 4px; border:1px solid #b48a0a;
              border-radius:4px; color:#8a6d00; font-size:6.5pt; font-weight:700; }
    .apenso { display:block; color:#666; font-size:6.5pt; }
    .aviso  { color:#a15c00; font-size:6.8pt; margin-top:3px; }
    .ft { margin-top:14px; padding-top:6px; border-top:1px solid #e5e7eb; font-size:8.5pt; color:#9ca3af; text-align:center; }
  </style></head><body>
    <div class="cab">
      <div class="sp"></div>
      <div class="tit"><h1>Reunião de Líderes</h1><p>Liderança do Podemos na Câmara dos Deputados</p></div>
      ${logoDataUrl ? `<img src="${logoDataUrl}" alt="">` : '<div class="sp"></div>'}
    </div>
    <div class="rule"></div>
    <div class="meta">${meta}</div>
    <table>
      <colgroup>
        <col style="width:3%"><col style="width:8%"><col style="width:8%">
        <col style="width:15%"><col style="width:15%"><col style="width:11%">
        <col style="width:8%"><col style="width:9%"><col style="width:8%"><col style="width:7%"><col style="width:8%">
      </colgroup>
      <thead><tr>
        <th>Nº</th><th>Proposição</th><th>Autoria</th><th>Objetivo</th><th>Justificativa</th>
        <th>O que mudou</th><th>Situação</th><th>Apensação e urgência</th><th>Comissões</th><th>Relatoria de Plenário</th><th>Parecer de Plenário</th>
      </tr></thead>
      <tbody>${linhas || '<tr><td colspan="11">Reunião vazia.</td></tr>'}</tbody>
    </table>
    <div class="ft">Documento produzido pela Assessoria Técnica da Liderança do Podemos na Câmara dos Deputados</div>
  </body></html>`;
}

async function gerarPDF() {
  if (!app.reuniao?.itens?.length) { mostrarToast('Nada para exportar.', 'erro'); return; }
  coletarEdicoes();
  // Seleção (vazio = todas), na ordem da tabela — como no módulo de Plenário.
  const itens = app.selecionados.size
    ? app.reuniao.itens.filter(i => app.selecionados.has(i.chave))
    : app.reuniao.itens;

  // Abre a janela já no gesto do clique (evita bloqueio de pop-up).
  const win = window.open('', '_blank', 'width=1100,height=720');
  if (!win) { mostrarToast('Permita pop-ups para exportar o PDF.', 'aviso'); return; }
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Gerando PDF…</title></head><body style="font-family:Segoe UI,Arial,sans-serif;color:#555;padding:48px;font-size:14px">Gerando o PDF…</body></html>');
  win.document.close();

  // Depois de abrir a janela (o pop-up exige o gesto do clique): reunião
  // antiga completa os campos do Podemos antes de imprimir, senão sai sem tarja.
  if (app.reuniao.itens.some(camposNovosFaltando)) await completarDadosFaltantes();
  await completarAssinaturas({ silencioso: true }).catch(() => null);   // PEC apensada: só com o 1º signatário do Podemos
  const logoDataUrl = await carregarLogoDataUrl();
  if (win.closed) return;
  win.document.open();
  win.document.write(_htmlImpressaoLideres({ ...app.reuniao, itens }, logoDataUrl));
  win.document.close();

  // Impressão NATIVA do Chrome, sem Paged.js (10/11/2026): o Paged.js pagina
  // sozinho e, ao partir a tabela, NÃO repete o cabeçalho das colunas — MEDIDO
  // numa reunião de 52 itens: cabeçalho só na página 1 e 26 páginas. Nativo, o
  // thead (display:table-header-group) repete em toda página, o número sai pelo
  // @page @bottom-center (Chrome 131+) e o mesmo documento cabe em 14 páginas.
  // Espera o logo carregar antes de abrir a impressão.
  const imgs = [...win.document.images];
  await Promise.race([
    Promise.all(imgs.map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; })))),
    new Promise(r => setTimeout(r, 5000)),
  ]);
  if (win.closed) return;
  try { win.focus(); win.print(); } catch (_) {}
  mostrarToast('Gerando PDF… escolha "Salvar como PDF" na janela.', '');
}

const ROTULO_EXTRA = { relator: 'Relator', parecer: 'Parecer', solicitacoes: 'Solicitações de Pauta' };
function exportarPlanilha() {
  if (!app.reuniao?.itens?.length) { mostrarToast('Nada para exportar.', 'erro'); return; }
  if (typeof XLSX === 'undefined') { mostrarToast('Biblioteca de planilha não carregada.', 'erro'); return; }

  // As oito primeiras colunas são o resumo em si. As três últimas existem para
  // conferência: quem revisa consegue voltar à fonte sem reabrir o PDF.
  const cab = ['Nº', 'Proposição', 'Autoria', 'Objetivo', 'Justificativa', 'O que mudou',
               'Situação', 'Apensação e urgência', 'Comissões', 'Relatoria de Plenário', 'Parecer de Plenário', 'Emendas do Senado',
               'Cenário', 'Alertas', 'Ementa', 'Célula da lista (PDF)', 'Regime (PDF)',
               'Inteiro teor', 'Texto em votação', 'Outras colunas da lista (PDF)'];
  const linhas = [cab, ...app.reuniao.itens.map(i => [
    i.numItem, [i.chave, ...etiquetasDe(i)].join(' – ') + (i.ehPrincipal ? ' (principal)' : ''),
    i.autoriaPdf || (i.autoresApi || []).join(', '),
    i.objetivo, i.justificativa, i.comparativo || '',
    i.situacao, i.apensacao || '', i.comissoes, i.relatoria, i.parecer || '', i.senado || '',
    i.cenarioNome || '', avisosDe(i) || i.erro || '',
    i.ementa, i.celulaProp || '', i.regimePdf || '', i.urlInteiroTeor || '',
    textoEmVotacao(i)?.doc?.url || '',
    Object.entries(i.extrasPdf || {}).map(([k, v]) => `${ROTULO_EXTRA[k] || k}: ${v}`).join(' · '),
  ])];

  const ws = XLSX.utils.aoa_to_sheet(linhas);
  ws['!cols'] = [{ wch: 5 }, { wch: 18 }, { wch: 28 }, { wch: 70 }, { wch: 70 }, { wch: 60 },
                 { wch: 34 }, { wch: 44 }, { wch: 40 }, { wch: 30 }, { wch: 50 }, { wch: 46 },
                 { wch: 34 }, { wch: 34 }, { wch: 60 }, { wch: 26 }, { wch: 24 },
                 { wch: 46 }, { wch: 46 }, { wch: 60 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Reunião de Líderes');

  const dia = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `reuniao-lideres-${dia}.xlsx`);
  mostrarToast('Planilha gerada.', 'sucesso');
}

// ============================================================
//  PERSISTÊNCIA (Firebase, com cópia local de segurança)
// ============================================================
async function fbSalvar(reuniao) {
  const res = await fetch(`${FIREBASE_URL}/lideres-reunioes/${reuniao.id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reuniao),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}
async function fbCarregar() {
  const res = await fetch(`${FIREBASE_URL}/lideres-reunioes.json`);
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  const d = await res.json();
  return d ? Object.values(d).filter(Boolean) : [];
}
async function fbApagar(id) {
  const res = await fetch(`${FIREBASE_URL}/lideres-reunioes/${id}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}
async function carregarInstrucoes() {
  const res = await fetch(`${FIREBASE_URL}/lideres_instrucoes.json`);
  if (!res.ok) return;
  app.instrucoes = (await res.json()) || '';
}
async function salvarInstrucoes(texto) {
  const res = await fetch(`${FIREBASE_URL}/lideres_instrucoes.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(texto || ''),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

const localSalvar = r => new Promise(res => chrome.storage.local.get('lideresReunioes', d => {
  const m = d.lideresReunioes || {}; m[r.id] = r;
  chrome.storage.local.set({ lideresReunioes: m }, res);
}));
const localCarregar = () => new Promise(res =>
  chrome.storage.local.get('lideresReunioes', d => res(Object.values(d.lideresReunioes || {}))));
const localApagar = id => new Promise(res => chrome.storage.local.get('lideresReunioes', d => {
  const m = d.lideresReunioes || {}; delete m[id];
  chrome.storage.local.set({ lideresReunioes: m }, res);
}));

/** Salva (local + Firebase). `auto`: chamado pelo fim de um lote — não mostra toast próprio e
 *  devolve o resultado para o toast do lote dizer se salvou. */
async function salvarReuniao({ auto = false } = {}) {
  if (!app.reuniao) return null;
  coletarEdicoes();
  app.reuniao.atualizada = new Date().toISOString();
  await localSalvar(app.reuniao);
  let res;
  try {
    await fbSalvar(app.reuniao);
    res = { ok: true };
    if (!auto) mostrarToast('Reunião salva e compartilhada com a equipe.', 'sucesso');
  } catch (e) {
    res = { ok: false, erro: e.message };
    if (!auto) mostrarToast(`Salva localmente. Firebase indisponível: ${e.message}`, 'aviso');
  }
  carregarHistorico();
  return res;
}

/** O contenteditable só grava no blur; salvar com o cursor dentro de um campo
 *  perderia a última edição. */
function coletarEdicoes() {
  document.querySelectorAll('.lid-edit').forEach(el => {
    const it = app.reuniao?.itens.find(x => x.chave === el.dataset.chave);
    if (it) it[el.dataset.campo] = el.textContent.trim();
  });
}

// Tarefa de fundo que muda os itens e depois redesenha a tabela (22/12/2026). Reler TODAS as células no fim devolvia aos
// itens o texto antigo por cima do dado novo da Câmara (reunião salva em versão anterior reabria com a situação velha);
// não reler nada descartava o que a pessoa tivesse digitado enquanto isso. Fotografa-se a tabela no começo e, no fim, só
// voltam as células que mudaram desde a foto.
const chaveCelula = el => `${el.dataset.chave}|${el.dataset.campo}`;
/** Recolhe o que está digitado e devolve a foto das células. */
function fotografarEdicoes() {
  coletarEdicoes();
  return new Map([...document.querySelectorAll('.lid-edit')].map(el => [chaveCelula(el), el.textContent]));
}
/** Recolhe só o que a pessoa mudou desde a foto e redesenha; quem está digitando continua na mesma célula e posição. */
function redesenharComEdicoes(foto) {
  document.querySelectorAll('.lid-edit').forEach(el => {
    if (foto.get(chaveCelula(el)) === el.textContent) return;
    const it = app.reuniao?.itens.find(x => x.chave === el.dataset.chave);
    if (it) it[el.dataset.campo] = el.textContent.trim();
  });
  const foco = document.activeElement?.classList?.contains('lid-edit') ? document.activeElement : null;
  const sel = foco && window.getSelection?.();
  let pos = -1;
  if (sel?.rangeCount && foco.contains(sel.focusNode)) {
    const r = document.createRange(); r.selectNodeContents(foco); r.setEnd(sel.focusNode, sel.focusOffset);
    pos = r.toString().length;
  }
  // `it` guarda o texto aparado: o espaço que a pessoa acabou de digitar no fim volta à célula, não se perde
  const texto = foco?.textContent, celula = foco && chaveCelula(foco);
  renderizarTabela();
  const novo = foco && [...document.querySelectorAll('.lid-edit')].find(el => chaveCelula(el) === celula);
  if (!novo) return;
  novo.textContent = texto;
  novo.focus();
  if (pos >= 0 && novo.firstChild) { const r = document.createRange(); r.setStart(novo.firstChild, Math.min(pos, texto.length)); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); }
}

async function carregarHistorico() {
  let reunioes = [];
  try { reunioes = await fbCarregar(); }
  catch (_) { reunioes = await localCarregar(); }
  reunioes.sort((a, b) => new Date(b.criada) - new Date(a.criada));
  // As reuniões também alimentam o histórico "entrou em lista?" das demandas
  // (sistema 2) — calculado na hora a partir daqui, nunca gravado na demanda:
  // campo gravado envelhece; quando a próxima lista for processada, o
  // histórico de todas as demandas atualiza sozinho.
  _reunioesCache = reunioes;
  if (app.sistema === 'demandas') renderizarDemandas();

  const lista = document.getElementById('lista-historico');
  if (!reunioes.length) {
    lista.innerHTML = '<div class="empty-state"><p>Nenhuma reunião anterior</p></div>';
    return;
  }
  lista.innerHTML = reunioes.slice(0, 15).map(r => {
    const total = (r.itens || []).length;
    const ok = (r.itens || []).filter(i => i.status === 'ok').length;
    return `<div class="hist-item" data-id="${esc(r.id)}">
      <div class="hist-item-main">
        <div class="hist-item-titulo">${esc(r.titulo)}</div>
        <div class="hist-item-data">${total} proposições · ${ok} resumidas</div>
      </div>
      <button class="hist-item-delete" data-id="${esc(r.id)}" title="Apagar reunião">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          <path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
        </svg>
      </button>
    </div>`;
  }).join('');

  lista.querySelectorAll('.hist-item').forEach(el => el.addEventListener('click', e => {
    if (!e.target.closest('.hist-item-delete')) restaurarReuniao(el.dataset.id, reunioes);
  }));
  lista.querySelectorAll('.hist-item-delete').forEach(btn => btn.addEventListener('click', e => {
    e.stopPropagation();
    apagarReuniao(btn.dataset.id, reunioes.find(r => r.id === btn.dataset.id)?.titulo);
  }));
}

/** Exclui a reunião (Firebase da equipe + cópia local) — pela lixeira do histórico
 *  ou pelo botão "Excluir reunião" da reunião aberta. Antes, a falha do Firebase
 *  era engolida e a tela dizia "apagada", mas a reunião voltava na próxima carga. */
async function apagarReuniao(id, titulo) {
  if (app.processando) { mostrarToast('Aguarde o resumo em andamento terminar (ou clique em Parar).', 'aviso'); return; }
  if (!confirm(`Excluir ${titulo ? `"${titulo}"` : 'esta reunião'} para toda a equipe? Não dá para desfazer.`)) return;
  let erroFb = null;
  try { await fbApagar(id); } catch (e) { erroFb = e; }
  if (erroFb) { mostrarToast(`Não excluí: o Firebase falhou (${erroFb.message}). Tente de novo.`, 'erro'); return; }
  await localApagar(id);
  if (app.reuniao?.id === id) {
    app.reuniao = null;
    app.selecionados.clear();
    atualizarSidebar();
    mostrarTela('tela-upload');
    document.getElementById('lid-action-bar').style.display = 'none';
  }
  carregarHistorico();
  mostrarToast('Reunião excluída.', '');
}

function restaurarReuniao(id, reunioes) {
  const r = reunioes.find(x => x.id === id);
  if (!r) return;
  app.reuniao = { ...r, itens: (r.itens || []).map(i => ({ ...i })) };
  app.selecionados.clear();
  atualizarSidebar();
  renderizarTabela();
  mostrarTela('tela-lista');
  document.getElementById('lid-action-bar').style.display = 'flex';
  // Reunião salva antes de um campo existir não tem o dado — cura sozinha. Depois dela, as assinaturas
  // (recurso e 1º signatário das PECs apensadas), para os selos já abrirem pela regra das PECs.
  (async () => { await completarDadosFaltantes(); await completarAssinaturas({ silencioso: true }); })().catch(() => {});
}

// ---------- CURA DE REUNIÕES ANTIGAS ----------
// Os campos do Podemos (autoria, apensados, relatoria) nasceram DEPOIS de
// reuniões já consultadas na Câmara, e o "Resumir" não reconsulta quem já tem
// idCamara — então, sem isto, badge, tarja do PDF e o botão de WhatsApp
// falhavam em silêncio em reunião antiga: os campos simplesmente não existiam.
//
// A detecção é por VERSÃO gravada no item (`fatosV`), não por "campo ausente":
// o Firebase não guarda lista vazia nem null, e os campos do Podemos quase
// sempre SÃO listas vazias (apensadosPodemos, comissaoMistaPodemos,
// solicitacaoPodemos). Testar `=== undefined` fazia TODA reunião reaberta
// parecer antiga: os itens eram reconsultados na Câmara a cada abertura e o que
// o analista tinha editado em situação, relatoria, apensação e parecer era
// sobrescrito (revisão de 11/11/2026). Suba FATOS_V quando um fato novo
// precisar ser apurado em reunião já salva.
const FATOS_V = 1;
const camposNovosFaltando = it => (it.fatosV || 0) < FATOS_V;
/** Faltam os fatos de BASE (só a Câmara dá)? Senão, basta completar o que se deriva da lista. */
const precisaConsultarCamara = it =>
  it.autoriaPodemos === undefined || it.papel === undefined
  // marcada como autoria do Podemos antes de os NOMES serem guardados
  || (it.autoriaPodemos === true && it.autoresPodemos === undefined);

/** Cura LEVE: completa o que vem da lista da reunião, sem consultar a proposição na
 *  Câmara e sem tocar em campo que o analista pode ter editado. */
async function curaLeve(it) {
  if (it.apensadosPodemos === undefined) it.apensadosPodemos = [];   // lista vazia que o Firebase não guardou
  // relatoria ainda no formato antigo (o fato cru): passa a designado × pedido
  if (it.relatorDesignado === undefined) it.relatoria = comporRelatoria(it, it.relatoria || '');
  // MPV gravada com "Não apurada" antes da regra da urgência constitucional; situação editada fica
  if (it.sigla === 'MPV' && /^Não apurada/.test(it.situacao || '')) situacaoDaMpv(it);
  it.comissaoMistaPodemos = await comissaoMistaPodemos(it);
  it.solicitacaoPodemos = await solicitacaoPodemos(it);
  it.fatosV = FATOS_V;
}

async function completarDadosFaltantes() {
  if (app._completando) return app._completando;      // uma cura por vez
  const alvo = (app.reuniao?.itens || []).filter(camposNovosFaltando);
  if (!alvo.length) return null;
  app._completando = (async () => {
    const foto = fotografarEdicoes();
    const pesados = alvo.filter(precisaConsultarCamara);
    const leves = alvo.filter(it => !pesados.includes(it));
    if (pesados.length) mostrarToast(`Reunião salva antes das marcações do Podemos — atualizando ${pesados.length} proposição(ões) na Câmara…`, '');
    for (const it of leves) { try { await curaLeve(it); } catch (_) { /* tenta de novo na próxima abertura */ } }
    let feitos = 0;
    await mapLimit(pesados, 6, async it => {
      // Recarrega os FATOS (situação, relatoria, apensação, Podemos). Os campos
      // de IA e as edições de objetivo/justificativa não são tocados.
      try { await carregarDadosDaProposicao(it); } catch (_) { /* mantém o que há */ }
      atualizarProgresso(++feitos, pesados.length, 'Atualizando dados');
    });
    atualizarProgresso(0, 0);
    redesenharComEdicoes(foto);
    atualizarSidebar();
    // Grava a marca de versão: sem salvar, a cura rodaria de novo na próxima abertura.
    const salvo = await salvarReuniao({ auto: true }).catch(() => null);
    if (pesados.length) mostrarToast(`Marcações do Podemos atualizadas${salvo?.ok ? ' e salvas' : '. Salve para compartilhar com a equipe'}.`, 'sucesso');
  })().finally(() => { app._completando = null; });
  return app._completando;
}

// ============================================================
//  NAVEGAÇÃO ENTRE OS TRÊS SISTEMAS (abas)
// ============================================================
// 1 Análise da Lista · 2 Demandas de Deputados · 3 E-mail de Demandas.
// A barra lateral muda de conteúdo com a aba (seções marcadas com
// data-sistema); a barra de ações pertence só ao sistema 1. Trocar de aba
// não descarta nada: cada sistema fica exatamente como estava.
function mostrarSistema(s) {
  app.sistema = s;
  document.querySelectorAll('.lid-aba').forEach(b => b.classList.toggle('on', b.dataset.sistema === s));
  document.querySelectorAll('.sidebar-section[data-sistema]').forEach(sec => {
    sec.style.display = sec.dataset.sistema === s ? '' : 'none';
  });
  document.getElementById('btn-nova-reuniao').style.display = s === 'analise' ? '' : 'none';
  if (s === 'analise') {
    mostrarTela(app.reuniao ? 'tela-lista' : 'tela-upload');
    document.getElementById('lid-action-bar').style.display = app.reuniao ? 'flex' : 'none';
    atualizarSidebar();   // a seção PROPOSIÇÕES tem regra própria de exibição
  } else {
    document.getElementById('lid-action-bar').style.display = 'none';
    if (s === 'demandas') { mostrarTela('tela-demandas'); renderizarDemandas(); }
    else                  { mostrarTela('tela-email');    renderizarEmail(); }
  }
}

// ============================================================
//  SISTEMA 2 — DEMANDAS DE DEPUTADOS
// ============================================================
// O analista digita SÓ tratamento, deputado, proposição e natureza da
// demanda. Autoria, ementa e situação vêm dos Dados Abertos pelas MESMAS
// regras fixas do sistema 1 (situacaoDe etc.) — campo digitado à mão
// envelhece e diverge da fonte. O registro vai ao Firebase
// (lideres-demandas), compartilhado com a equipe como as reuniões.

async function fbDemandasCarregar() {
  const res = await fetch(`${FIREBASE_URL}/lideres-demandas.json`);
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  const d = await res.json();
  return d ? Object.values(d).filter(Boolean) : [];
}
async function fbDemandaSalvar(dem) {
  const res = await fetch(`${FIREBASE_URL}/lideres-demandas/${dem.id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dem),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}
async function fbDemandaApagar(id) {
  const res = await fetch(`${FIREBASE_URL}/lideres-demandas/${id}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

async function carregarDemandas() {
  try { app.demandas = await fbDemandasCarregar(); }
  catch (e) { console.warn('Demandas:', e.message); return; }
  app.demandas.sort((a, b) => (a.registradaEm || '').localeCompare(b.registradaEm || ''));
  if (app.sistema === 'demandas') renderizarDemandas();
  if (app.sistema === 'email')    renderizarEmail();
}

/** "PLP 78/2025", "plp78/25" → { sigla, numero, ano, chave } — ou null.
 *  As siglas vão além das proposições da pauta: demanda de deputado também
 *  mira REQ, RCP (criação de CPI — caso real: RCP 2/2026, despacho do
 *  Presidente), RIC, REC e PFC. Sigla errada não passa de qualquer jeito:
 *  o registro exige que a busca na API dê certo. */
function refDemanda(texto) {
  const m = String(texto || '').match(
    /\b(PL|PLP|PEC|PDL|PDC|PDS|PRC|PLV|PLN|MPV|MSC|PDN|INC|SUG|REQ|RCP|RIC|REC|PFC|PRN)\s*\.?\s*n?[º°.]*\s*(\d{1,6})\s*[\/\s]\s*(\d{2,4})\b/i);
  if (!m) return null;
  let ano = parseInt(m[3], 10);
  if (m[3].length === 2) ano += ano < 50 ? 2000 : 1900;   // "…/25" digitado às pressas
  return { sigla: m[1].toUpperCase(), numero: parseInt(m[2], 10), ano,
           chave: `${m[1].toUpperCase()} ${parseInt(m[2], 10)}/${ano}` };
}

/** 1º signatário no padrão de registro da Liderança: "Bacelar PV/BA".
 *  Autor que não é deputado (Executivo, Senado) fica só com o nome. */
async function autoriaDemanda(idProp) {
  let dados = [];
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idProp}/autores`);
    if (r.ok) dados = (await r.json()).dados || [];
  } catch (_) { return ''; }
  if (!dados.length) return '';
  const ordenados = dados.slice().sort((a, b) => (a.ordemAssinatura || 99) - (b.ordemAssinatura || 99));
  const a = ordenados[0];
  const sufixo = dados.length > 1 ? ' e outros' : '';
  const m = (a.uri || '').match(/\/deputados\/(\d+)/);
  if (m) {
    const info = await infoDeputado(m[1]);
    if (info?.siglaPartido) {
      return `${a.nome || info.nome} ${info.siglaPartido}${info.siglaUf ? '/' + info.siglaUf : ''}${sufixo}`;
    }
  }
  return `${a.nome || ''}${sufixo}`.trim();
}

// ---------- Regime, relator e parecer (regra fixa, não IA) ----------
// Lidos da ficha (statusProposicao.regime) e da tramitação. O que importa é a
// comissão ONDE O PROJETO ESTÁ: a do último recebimento ou designação de
// relator — o statusProposicao.siglaOrgao não serve sozinho, porque aponta
// MESA ou CCP sempre que o último ato foi um requerimento ou uma publicação
// (PLP 78/2025 está na CTUR, e a ficha diz MESA). Das comissões por onde ele
// já passou, fica uma linha curta com o parecer de cada uma.
const _ORGAOS_SEM_RELATOR = new Set(['MESA', 'CCP', 'SGM', 'SECAP', 'COPER']);
const _dia = t => String(t?.dataHora || '').slice(0, 10);
const _ehDesignacao = t => t.codTipoTramitacao === '320' || /designa[çc][ãa]o de relator/i.test(t.descricaoTramitacao || '');
const _ehSaida = t => ['1250', '1255', '507'].includes(t.codTipoTramitacao) ||
  /sa[íi]da de relator|devolvida pel[oa] relator[a]? sem manifesta/i.test(`${t.descricaoTramitacao || ''} ${t.despacho || ''}`);
const _ehParecer = t => t.codTipoTramitacao === '322' || /^parecer do\(a\) relator/i.test(t.descricaoTramitacao || '');
const _ehAprovacao = t => t.codTipoTramitacao === '336' || /aprova[çc][ãa]o do parecer/i.test(t.descricaoTramitacao || '');
const _ehRejeicao = t => /rejei[çc][ãa]o do parecer/i.test(t.descricaoTramitacao || '');

/** "Designado Relator, Dep. Adriano do Baldy (PP-GO)." → "Dep. Adriano do Baldy (PP-GO)". */
function _deputadoDoDespacho(desp) {
  // O nome pode ter ponto ("Dep. Dr. Victor Linhalis (PODE-ES)"): o que
  // encerra o nome é o parêntese do partido, ou a vírgula quando não há.
  const m = String(desp || '').match(/Dep(?:utad[oa])?\.?\s*([^(,;]+?)\s*\(([^)]+)\)/i);
  if (m) return `Dep. ${m[1].trim()} (${m[2].trim().replace(/\s*\/\s*/, '-')})`;
  const s = String(desp || '').match(/Dep(?:utad[oa])?\.?\s*([^(,;]+)/i);
  return s ? `Dep. ${s[1].trim().replace(/\.$/, '')}` : '';
}

/** O voto do parecer em poucas palavras: "pela aprovação, com substitutivo". */
function _conclusaoParecer(desp) {
  const s = String(desp || '');
  // A conclusão é a do mérito sobre a própria proposição: a PRIMEIRA aprovação/
  // rejeição depois de "no mérito" (ou a primeira do texto). As seguintes costumam
  // ser sobre apensados, emendas ou o substitutivo de outra comissão — PL 5967/2023,
  // CSPCCO: "pela aprovação do PL 5967/2023 e do PL 876/2026, apensado, e pela
  // rejeição do Substitutivo da CTASP" (com a última, saía "pela rejeição").
  const im = s.search(/m[ée]rito/i);
  const todas = [...s.matchAll(/pela?\s+(aprova[çc][ãa]o|rejei[çc][ãa]o)/gi)];
  const merito = todas.find(m => im < 0 || m.index > im) || todas[0];
  if (!merito) return '';
  const voto = /rejei/i.test(merito[1]) ? 'pela rejeição' : 'pela aprovação';
  if (voto === 'pela rejeição' || !/substitutivo/i.test(s)) return voto;
  // "na forma do Substitutivo da Comissão de Cultura" — o substitutivo é de
  // outra comissão, e isso é o fato que interessa.
  const de = s.match(/na forma do substitutivo d[ao] (Comiss[ãa]o d[eao]s? [^.,;]+?|[A-Z]{3,})(?=[.,;]|$)/i);
  return de ? `${voto}, na forma do substitutivo da ${de[1].replace(/^Comiss[ãa]o/i, 'Comissão')}` : `${voto}, com substitutivo`;
}

/** Fatos de relatoria e parecer, por comissão, a partir da tramitação
 *  (ordem ascendente, como vem da API) e do statusProposicao da ficha. */
function tramiteDemanda(status, trams) {
  const lista = trams || [];
  // Fases: uma por órgão, na ordem em que o projeto passou por eles.
  const fases = new Map();
  const fase = o => {
    if (!fases.has(o)) fases.set(o, { orgao: o, ultimo: -1, designacoes: [], saidas: [], pareceres: [], aprovacoes: [], rejeicoes: [] });
    return fases.get(o);
  };
  lista.forEach((t, i) => {
    const o = t.siglaOrgao;
    if (!o || _ORGAOS_SEM_RELATOR.has(o)) return;
    const f = fase(o);
    const recebe = t.codTipoTramitacao === '500' || /^recebimento$/i.test(t.descricaoTramitacao || '');
    if (recebe || _ehDesignacao(t)) f.ultimo = i;
    if (_ehDesignacao(t)) f.designacoes.push(i);
    if (_ehSaida(t)) f.saidas.push(i);
    if (_ehParecer(t)) f.pareceres.push(i);
    if (_ehAprovacao(t)) f.aprovacoes.push(i);
    if (_ehRejeicao(t)) f.rejeicoes.push(i);
  });
  const comPasso = [...fases.values()].filter(f => f.ultimo >= 0);
  const st = status?.siglaOrgao;
  let atual = comPasso.length ? comPasso.reduce((a, b) => (b.ultimo > a.ultimo ? b : a)) : null;
  // Sem recebimento nem designação lidos, vale o órgão da ficha (PL 3932/2024:
  // urgência aprovada direto no Plenário).
  if (!atual && st && !_ORGAOS_SEM_RELATOR.has(st)) atual = fase(st);

  const parecerDe = f => {
    const ip = f.pareceres[f.pareceres.length - 1];
    if (ip === undefined) return null;
    const t = lista[ip];
    const ia = f.aprovacoes.find(i => i > ip);
    const ir = f.rejeicoes.find(i => i > ip);
    return {
      data: _dia(t),
      relator: _deputadoDoDespacho(t.despacho),
      relatora: /relatora/i.test(t.despacho || ''),
      conclusao: _conclusaoParecer(t.despacho),
      plenario: f.orgao === 'PLEN',
      aprovadoEm: ia !== undefined && (ir === undefined || ia > ir) ? _dia(lista[ia]) : '',
      rejeitadoEm: ir !== undefined && (ia === undefined || ir > ia) ? _dia(lista[ir]) : '',
    };
  };

  let relator = null, relatorSaiu = null, parecer = null;
  if (atual) {
    const id = atual.designacoes[atual.designacoes.length - 1];
    if (id !== undefined) {
      const t = lista[id];
      const nome = _deputadoDoDespacho(t.despacho);
      const saida = atual.saidas.find(i => i > id);
      if (saida === undefined) relator = { nome, desde: _dia(t), relatora: /relatora/i.test(t.despacho || '') };
      else relatorSaiu = { nome, em: _dia(lista[saida]) };
    }
    parecer = parecerDe(atual);
  }
  const anteriores = comPasso
    .filter(f => f !== atual)
    .map(f => ({ orgao: f.orgao, parecer: parecerDe(f) }))
    .filter(a => a.parecer)
    .map(a => ({ orgao: a.orgao, ...a.parecer }));

  // PLENÁRIO (07/12/2026): relator e pareceres do Plenário, esteja o projeto onde
  // estiver — é o que a aba Demandas mostra e filtra. Todos os pareceres ali
  // proferidos entram: o último é o vigente, os demais são os anteriores.
  const fp = fases.get('PLEN');
  let plenario = null;
  if (fp) {
    const p = { relator: null, relatorSaiu: null, parecer: parecerDe(fp), anteriores: [] };
    const id = fp.designacoes[fp.designacoes.length - 1];
    if (id !== undefined) {
      const t = lista[id];
      const nome = _deputadoDoDespacho(t.despacho);
      const saida = fp.saidas.find(i => i > id);
      if (saida === undefined) p.relator = { nome, desde: _dia(t), relatora: /relatora/i.test(t.despacho || '') };
      else p.relatorSaiu = { nome, em: _dia(lista[saida]) };
    }
    p.anteriores = fp.pareceres.slice(0, -1).map(i => ({
      data: _dia(lista[i]), relator: _deputadoDoDespacho(lista[i].despacho),
      relatora: /relatora/i.test(lista[i].despacho || ''), conclusao: _conclusaoParecer(lista[i].despacho),
    }));
    plenario = p;
  }

  return {
    regime: String(status?.regime || '').trim(),
    orgao: atual?.orgao || '',
    relator, relatorSaiu, parecer, anteriores, plenario,
  };
}

/** Relator e pareceres de PLENÁRIO de um `tramite`. O gravado antes de
 *  07/12/2026 não tem o campo `plenario`: aí vale o que ele diz do Plenário
 *  (a fase atual, se for o Plenário, ou o parecer de Plenário entre os
 *  anteriores). O Firebase não guarda null nem lista vazia. */
function plenarioDoTramite(tr) {
  if (!tr) return null;
  if (tr.plenario) return { relator: tr.plenario.relator || null, relatorSaiu: tr.plenario.relatorSaiu || null, parecer: tr.plenario.parecer || null, anteriores: tr.plenario.anteriores || [] };
  if (tr.orgao === 'PLEN') return { relator: tr.relator || null, relatorSaiu: tr.relatorSaiu || null, parecer: tr.parecer || null, anteriores: [] };
  return { relator: null, relatorSaiu: null, parecer: (tr.anteriores || []).find(a => a.plenario) || null, anteriores: [] };
}

/** Os fatos de tramiteDemanda em frases, as mesmas no cartão, no PDF e no
 *  e-mail. Demanda registrada antes deste campo (sem `tramite`) → null, e
 *  nada se mostra até o próximo ↻. O Firebase não guarda null nem lista
 *  vazia — campo ausente é tratado como "não há". */
function linhasTramite(tr) {
  if (!tr) return null;
  // Só o PLENÁRIO (07/12/2026, a pedido): relator designado em Plenário e
  // pareceres proferidos em Plenário. Relator e parecer de comissão não entram.
  const pl = plenarioDoTramite(tr);
  let relator;
  if (pl.relator) relator = `${pl.relator.nome || 'designado'}, desde ${dataBR(pl.relator.desde)}`;
  else if (pl.relatorSaiu) relator = `não designado — ${pl.relatorSaiu.nome || 'o relator anterior'} deixou a relatoria em ${dataBR(pl.relatorSaiu.em)}`;
  else relator = 'não designado';
  const frase = (p, comRelator) => {
    let f = `proferido em ${dataBR(p.data)}`;
    if (comRelator && p.relator) f += ` ${p.relatora ? 'pela' : 'pelo'} ${p.relator}`;
    if (p.conclusao) f += ` (${p.conclusao})`;
    return f;
  };
  let parecer;
  if (pl.parecer) {
    // Parecer de quem já não é o relator diz de quem é — senão parece do atual.
    const outro = !pl.relator || (pl.parecer.relator && pl.relator.nome !== pl.parecer.relator);
    parecer = frase(pl.parecer, outro);
  } else {
    parecer = 'não apresentado';
  }
  const anteriores = pl.anteriores.map(a => frase(a, true)).join('; ');
  // Apensado: relator e parecer são os do principal — e é preciso dizê-lo.
  if (tr.doPrincipal) {
    relator += ` (do principal, ${tr.doPrincipal})`;
    parecer += ` (do principal, ${tr.doPrincipal})`;
  }
  return { regime: tr.regime || 'não informado', relator, parecer, anteriores };
}

/** Situação da demanda: a regra de urgência do sistema 1 manda quando há
 *  sinal de urgência; quando NÃO há, a situação oficial da ficha é o fato
 *  útil — para um RCP aguardando despacho do Presidente, dizer "não há
 *  requerimento de urgência" é verdadeiro e inútil. A mesma regra no registro
 *  e no ↻: com regras diferentes, o ↻ trocava a situação oficial por "Não há
 *  requerimento…" e acendia "situação mudou" sem nada ter mudado. */
function situacaoDemanda(trams, status) {
  const sit = situacaoDe(trams, '');
  const oficial = String(status?.descricaoSituacao || '').trim();
  return /^Não há requerimento/.test(sit) && oficial ? oficial : sit;
}

/** As linhas de regime, relator e parecer em HTML, com a classe de cada
 *  lugar (prévia do registro, cartão, PDF). `negrito` = false no PDF, onde
 *  as demais linhas também vão sem negrito. */
function camposTramiteHTML(tr, classe, negrito = true) {
  const l = linhasTramite(tr);
  if (!l) return '';
  const v = x => negrito ? `<b>${esc(x)}</b>` : esc(x);
  return `<div class="${classe}">Regime de tramitação: ${v(l.regime)}</div>
    <div class="${classe}">Relator de Plenário: ${v(l.relator)}</div>
    <div class="${classe}">Parecer de Plenário: ${v(l.parecer)}</div>${l.anteriores
      ? `\n    <div class="${classe}">Pareceres de Plenário anteriores: ${esc(l.anteriores)}</div>` : ''}`;
}

// ---------- Tramitação em conjunto (regra fixa, não IA) ----------
// "Tramitando em Conjunto" é a situação oficial de todo apensado, e não diz o
// que importa: apensado a quem, qual é o principal (é ele que anda), e de quem
// é a urgência. A ficha do apensado aponta o pai DIRETO (uriPropPrincipal) — o
// PL 1872/2026 aponta o PL 3983/2023, que aponta o PL 3851/2021… —, então a
// cadeia é seguida até a proposição sem pai, que é o principal do conjunto.
const MAX_CADEIA_APENSACAO = 6;
const MAX_APENSADOS_URGENCIA = 30;

/** Proposições citadas num despacho, inclusive na grafia "PL-4744/2012". */
function refsDespacho(txt) {
  const out = [];
  for (const m of String(txt || '').matchAll(/\b(PLP|PLV|PL|PEC|PDL|PDC|PRC|MPV)\s*-?\s*n?[º°.]*\s*(\d[\d.]*)\s*\/\s*(\d{4})/gi)) {
    out.push(`${m[1].toUpperCase()} ${parseInt(m[2].replace(/\./g, ''), 10)}/${m[3]}`);
  }
  return out;
}

/** Apensados registrados nas tramitações do principal: os diretos ("Apense-se
 *  a este(a) o(a) PL-1820/2023", "Apensação do PL X a esta proposição") e os
 *  apensados aos apensados ("Apensação da proposição X à proposição Y"), menos
 *  os desapensados depois ("Retirado o PL 623/2015", código 104). */
function apensadosDe(trams) {
  const diretos = new Set(), todos = new Set();
  for (const t of trams || []) {
    const d = String(t.despacho || '');
    if (t.codTipoTramitacao === '104' || /desapensa/i.test(`${t.descricaoTramitacao || ''} ${d}`)) {
      for (const r of refsDespacho(d)) { diretos.delete(r); todos.delete(r); }
      continue;
    }
    let m = d.match(/apense-se a est[ea](?:\(a\))?\s+(?:o\(a\)|[oa])\s+(.+)/i) ||
            d.match(/apensa[çc][ãa]o d[oa]\s+(?:proposi[çc][ãa]o\s+)?(.+?)\s+a esta proposi/i);
    if (m) { const r = refsDespacho(m[1])[0]; if (r) { diretos.add(r); todos.add(r); } continue; }
    m = d.match(/apensa[çc][ãa]o da proposi[çc][ãa]o\s+(.+?)\s+[àa]\s+proposi[çc][ãa]o/i);
    if (m) { const r = refsDespacho(m[1])[0]; if (r) todos.add(r); }
  }
  return { diretos: [...diretos], todos: [...todos] };
}

/** Data do último despacho de apensação desta proposição (código 129). */
function dataApensacao(trams) {
  let data = '';
  for (const t of trams || []) {
    if (t.codTipoTramitacao === '129' || /^Apense-se [àa]/i.test(t.despacho || '')) data = String(t.dataHora || '').slice(0, 10);
    if (t.codTipoTramitacao === '104') data = '';
  }
  return data;
}

/** A urgência de uma proposição (a frase de situacaoDe) e PARA QUEM é o
 *  requerimento. O REQ aprovado num apensado aparece também na tramitação do
 *  principal ("Aprovado o requerimento nº 1258/2026, … que solicita urgência
 *  (art. 155) para o PL 101/2026" está nas duas): sem o alvo, os dois pareceriam
 *  ter urgência própria. O alvo sai do próprio despacho; sem ele, ''. */
function urgenciaDe(trams) {
  const urgencia = situacaoDe(trams || [], '');
  const alvoEm = txt => [...propsCitadas(txt), ...refsDespacho(txt)][0] || '';
  const rev = [...(trams || [])].reverse();
  let alvo = '';
  if (/^Urgência aprovada/.test(urgencia)) {
    // "…que solicita urgência (art. 155) para o PL 101/2026" ou, no principal,
    // "Alteração do Regime … em virtude da alteração do regime do PL 101/2026".
    const aprov = rev.filter(x => /aprova[çc][ãa]o de urg[êe]ncia/i.test(x.descricaoTramitacao || '') ||
                                  /aprovad[oa]\s+o\s+requerimento[^]{0,160}urg[êe]ncia/i.test(x.despacho || ''));
    for (const t of aprov) {
      const d = String(t.despacho || '');
      const m = d.match(/urg[êe]ncia[^]*?\bpara\s+(?:o|a)\s+([^]+)/i) || d.match(/altera[çc][ãa]o do regime d[oa]\s+([^]+)/i);
      if (m && (alvo = alvoEm(m[1]))) break;
    }
  } else {
    const r = urgencia.match(/REQ n\. (\d+)\/(\d{4})/);
    const t = r && rev.find(x => new RegExp(`(?:REQ|Requerimento)[^]{0,60}?n\\.\\s*${r[1]}\\s*\\/\\s*${r[2]}`, 'i').test(x.despacho || ''));
    const m = t && String(t.despacho).match(/\bque:?\s*([^]+)/i);
    alvo = m ? alvoEm(m[1]) : '';
  }
  return { urgencia, alvo };
}

const chaveDe = d => `${d.siglaTipo} ${d.numero}/${d.ano}`;
const idDaUri = uri => Number(String(uri || '').split('/').pop()) || null;

async function buscarDetalheProposicao(id) {
  if (!id) return null;
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${id}`);
    if (!r.ok) return null;
    return (await r.json()).dados || null;
  } catch (_) { return null; }
}

/** Algum apensado do conjunto com urgência APROVADA. Só se procura quando o
 *  regime do principal é de urgência e ele próprio não a tem aprovada — é o
 *  caso em que a urgência veio de um apensado. Teto declarado. */
async function urgenciaNosApensados(apensados) {
  const alvo = apensados.slice(-MAX_APENSADOS_URGENCIA);
  let achado = null;
  await mapLimit(alvo, 4, async chave => {
    if (achado) return;
    const m = chave.match(/^(\S+) (\d+)\/(\d{4})$/);
    try {
      const r = await fetch(`${API_BASE}/proposicoes?siglaTipo=${m[1]}&numero=${m[2]}&ano=${m[3]}&itens=1`);
      const id = r.ok ? (await r.json()).dados?.[0]?.id : null;
      const trams = id ? await buscarTramitacoes(id) : null;
      const u = trams ? situacaoDe(trams, '') : '';
      if (!achado && /^Urgência aprovada/.test(u)) achado = { chave, urgencia: u };
    } catch (_) { /* segue para o próximo */ }
  });
  return achado;
}

/** Situação, regime/relator/parecer e conjunto de uma demanda, a partir da
 *  ficha e das tramitações. Um apensado leva a situação, o regime, o relator e
 *  o parecer do PRINCIPAL (é o principal que anda), e a urgência de cada um.
 *  Consulta que falha lança erro — nada se inventa (o chamador mantém o que
 *  havia). */
async function apurarDemanda(detalhe, trams) {
  const status = detalhe.statusProposicao;
  if (detalhe.uriPropPrincipal) {
    const cadeia = [];
    let atual = detalhe;
    while (atual.uriPropPrincipal && cadeia.length < MAX_CADEIA_APENSACAO) {
      const pai = await buscarDetalheProposicao(idDaUri(atual.uriPropPrincipal));
      if (!pai) throw new Error('não consegui ler na Câmara a proposição a que esta está apensada. Tente de novo em instantes.');
      const tramsPai = await buscarTramitacoes(pai.id);
      if (!tramsPai) throw new Error(`não consegui ler a tramitação do ${chaveDe(pai)} (a que esta está apensada). Tente de novo em instantes.`);
      cadeia.push({ id: pai.id, chave: chaveDe(pai), ...urgenciaDe(tramsPai), detalhe: pai, trams: tramsPai });
      atual = pai;
    }
    const raiz = cadeia[cadeia.length - 1];
    const stRaiz = raiz.detalhe.statusProposicao || {};
    const conjunto = {
      papel: 'apensado',
      cadeia: cadeia.map(c => ({ id: c.id, chave: c.chave, urgencia: c.urgencia, alvo: c.alvo })),
      desde: dataApensacao(trams),
      propria: urgenciaDe(trams).urgencia,
      proprioAlvo: urgenciaDe(trams).alvo,
    };
    const algumaAprovada = [conjunto.propria, ...cadeia.map(c => c.urgencia)].some(u => /^Urgência aprovada/.test(u));
    if (/urg[êe]ncia/i.test(stRaiz.regime || '') && !algumaAprovada) {
      const outro = await urgenciaNosApensados(apensadosDe(raiz.trams).todos.filter(c => c !== chaveDe(detalhe)));
      if (outro) conjunto.outroApensado = outro;
    }
    const oficial = String(stRaiz.descricaoSituacao || '').trim() || situacaoDemanda(raiz.trams, stRaiz);
    return {
      situacao: `${oficial} (situação do principal, ${raiz.chave})`,
      tramite: { ...tramiteDemanda(stRaiz, raiz.trams), doPrincipal: raiz.chave },
      conjunto,
    };
  }
  const ap = apensadosDe(trams);
  let conjunto = null;
  if (ap.todos.length) {
    const u = urgenciaDe(trams);
    conjunto = { papel: 'principal', diretos: ap.diretos.length, total: ap.todos.length, propria: u.urgencia, proprioAlvo: u.alvo };
    if (/urg[êe]ncia/i.test(status?.regime || '') && !/^Urgência aprovada/.test(conjunto.propria)) {
      const outro = await urgenciaNosApensados(ap.todos);
      if (outro) conjunto.outroApensado = outro;
    }
  }
  return { situacao: situacaoDemanda(trams, status), tramite: tramiteDemanda(status, trams), conjunto };
}

/** A urgência de uma proposição em poucas palavras, a partir de situacaoDe. */
function urgenciaCurta(u, alvo = '', chave = '') {
  const s = String(u || '');
  const deOutro = alvo && chave && alvo !== chave;
  if (/^Urgência aprovada/.test(s)) {
    const req = (s.match(/\((REQ[^)]*)\)/) || [])[1];
    // O REQ foi aprovado para outra proposição do conjunto: este tramita em
    // urgência por arrastamento, não por requerimento próprio.
    if (deOutro) return `urgência por extensão — ${req ? `o ${req} foi aprovado` : 'a urgência foi aprovada'} para o ${alvo}`;
    return (alvo && alvo === chave ? 'urgência aprovada — requerimento próprio' : 'urgência aprovada') + s.slice('Urgência aprovada'.length);
  }
  const m = s.match(/^Requerimento de urgência apresentado (\(.+\))/);
  if (m) return `requerimento de urgência ${alvo && alvo === chave ? 'próprio ' : ''}apresentado${deOutro ? ` para o ${alvo}` : ''}, ainda não aprovado ${m[1]}`;
  return 'nenhum requerimento de urgência';
}

/** As linhas "Tramitação em conjunto" e "Urgência" (esta só quando diz algo
 *  que a situação não diz). Sem conjunto → null. */
function linhasConjunto(cj, chave) {
  if (!cj) return null;
  if (cj.papel === 'apensado') {
    const cadeia = cj.cadeia || [];
    const raiz = cadeia[cadeia.length - 1] || {};
    const desde = cj.desde ? ` desde ${dataBR(cj.desde)}` : '';
    const conjunto = cadeia.length <= 1
      ? `apensado ao ${raiz.chave || 'principal não identificado'} (o principal)${desde}`
      : `apensado ao ${cadeia[0].chave}${desde}, que também é apensado — cadeia até o principal: ${[chave, ...cadeia.map(c => c.chave)].join(' → ')} (principal)`;
    const partes = [`no principal (${raiz.chave}), ${urgenciaCurta(raiz.urgencia, raiz.alvo, raiz.chave)}`];
    for (const c of cadeia.slice(0, -1)) {
      if (!/^nenhum/.test(urgenciaCurta(c.urgencia))) partes.push(`no ${c.chave} (apensado intermediário), ${urgenciaCurta(c.urgencia, c.alvo, c.chave)}`);
    }
    partes.push(`neste (${chave}, o apensado), ${urgenciaCurta(cj.propria, cj.proprioAlvo, chave)}`);
    if (cj.outroApensado) partes.push(`no ${cj.outroApensado.chave} (outro apensado do conjunto), ${urgenciaCurta(cj.outroApensado.urgencia)}`);
    return { conjunto, urgencia: partes.join('; ') };
  }
  const n = cj.total || 0;
  const conjunto = `é o principal — ${n} ${n === 1 ? 'proposição apensada' : 'proposições apensadas'}` +
    (cj.diretos && cj.diretos < n ? ` (${cj.diretos} diretamente, as demais apensadas a elas)` : '');
  // Para o principal, a linha só aparece quando a urgência não é dele: veio
  // de um apensado (a situação já diz a urgência própria).
  const deApensado = cj.proprioAlvo && cj.proprioAlvo !== chave && !/^Não há/.test(cj.propria || '');
  const urgencia = cj.outroApensado
    ? `no apensado ${cj.outroApensado.chave}, ${urgenciaCurta(cj.outroApensado.urgencia)}; neste (${chave}, o principal), ${urgenciaCurta(cj.propria, cj.proprioAlvo, chave)}`
    : deApensado ? `neste (${chave}, o principal), ${urgenciaCurta(cj.propria, cj.proprioAlvo, chave)}` : '';
  return { conjunto, urgencia };
}

/** As linhas do conjunto em HTML (prévia, cartão, PDF). */
function camposConjuntoHTML(cj, chave, classe, negrito = true) {
  const l = linhasConjunto(cj, chave);
  if (!l) return '';
  const v = x => negrito ? `<b>${esc(x)}</b>` : esc(x);
  return `<div class="${classe}">Tramitação em conjunto: ${v(l.conjunto)}</div>${l.urgencia
    ? `\n    <div class="${classe}">Urgência: ${v(l.urgencia)}</div>` : ''}`;
}

/** Fatos da proposição para o registro — sem IA, direto da fonte. */
async function fatosDaDemanda(ref) {
  const res = await fetch(`${API_BASE}/proposicoes?siglaTipo=${ref.sigla}&numero=${ref.numero}&ano=${ref.ano}&itens=1`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const item = (await res.json()).dados?.[0];
  if (!item) throw new Error(`${ref.chave} não localizada nos Dados Abertos`);
  let detalhe = item;
  try {
    const rd = await fetch(`${API_BASE}/proposicoes/${item.id}`);
    if (rd.ok) detalhe = (await rd.json()).dados || item;
  } catch (_) { /* fica com o item da lista */ }
  const [autoria, trams] = await Promise.all([autoriaDemanda(item.id), buscarTramitacoes(item.id)]);
  // O registro da demanda só existe com os fatos apurados na fonte: sem
  // tramitação lida, não se inventa situação (o botão Registrar depende disto).
  if (!trams) throw new Error(`${ref.chave}: não consegui ler a tramitação na Câmara agora. Tente de novo em instantes.`);
  let apurado;
  try { apurado = await apurarDemanda(detalhe, trams); }
  catch (e) { throw new Error(`${ref.chave}: ${e.message}`); }
  return {
    idCamara: item.id,
    ementa:   detalhe.ementa || item.ementa || '',
    autoria,
    ...apurado,
  };
}

// ---------- Modal de registro ----------
// "Registrar" só habilita depois de "Buscar na Câmara" dar certo: demanda
// sem os fatos da fonte não entra — é a regra que impede o registro manual.
let _demandaPreparada = null;

function abrirModalNovaDemanda() {
  _demandaPreparada = null;
  ['dem-deputado', 'dem-prop', 'dem-natureza'].forEach(id => { document.getElementById(id).value = ''; });
  document.getElementById('dem-tratamento').value = 'Deputado';
  document.getElementById('dem-api-preview').style.display = 'none';
  document.getElementById('btn-dem-registrar').disabled = true;
  document.getElementById('modal-nova-demanda').style.display = 'flex';
  document.getElementById('dem-deputado').focus();
}

async function buscarDadosDemanda() {
  const ref = refDemanda(document.getElementById('dem-prop').value);
  if (!ref) return mostrarToast('Escreva a proposição como "PLP 78/2025".', 'erro');
  const btn  = document.getElementById('btn-dem-buscar');
  const prev = document.getElementById('dem-api-preview');
  btn.disabled = true; btn.textContent = 'Consultando…';
  try {
    const fatos = await fatosDaDemanda(ref);
    _demandaPreparada = { ...ref, ...fatos };
    prev.style.display = '';
    prev.innerHTML = `<div class="rot">${esc(ref.chave)} — dados da API da Câmara</div>
      <div class="campo-fixo">Autoria: <b>${esc(fatos.autoria || 'não informada')}</b></div>
      <div class="campo-fixo">Ementa: <b>${esc(fatos.ementa || '—')}</b></div>
      <div class="campo-fixo">Situação: <b>${esc(fatos.situacao)}</b></div>
      ${camposConjuntoHTML(fatos.conjunto, ref.chave, 'campo-fixo')}
      ${camposTramiteHTML(fatos.tramite, 'campo-fixo')}`;
    document.getElementById('btn-dem-registrar').disabled = false;
  } catch (e) {
    _demandaPreparada = null;
    prev.style.display = '';
    prev.innerHTML = `<div class="campo-fixo">Não consegui buscar: <b>${esc(e.message)}</b></div>`;
    document.getElementById('btn-dem-registrar').disabled = true;
  } finally {
    btn.disabled = false; btn.textContent = 'Buscar na Câmara';
  }
}

async function registrarDemanda() {
  const deputado = document.getElementById('dem-deputado').value.trim();
  const natureza = document.getElementById('dem-natureza').value.trim();
  if (!deputado) return mostrarToast('Informe quem demanda.', 'erro');
  if (!natureza) return mostrarToast('Informe a natureza da demanda.', 'erro');
  if (!_demandaPreparada) return mostrarToast('Busque a proposição na Câmara antes de registrar.', 'erro');
  // Se a proposição foi trocada depois da busca, os fatos não são dela.
  const refAtual = refDemanda(document.getElementById('dem-prop').value);
  if (!refAtual || refAtual.chave !== _demandaPreparada.chave) {
    return mostrarToast('A proposição mudou desde a busca — clique em "Buscar na Câmara" de novo.', 'erro');
  }
  const agora = new Date().toISOString();
  const dem = {
    id: `dem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    tratamento: document.getElementById('dem-tratamento').value,
    deputado, natureza,
    ..._demandaPreparada,
    situacaoRegistro: _demandaPreparada.situacao,  // congela p/ detectar mudança depois
    registradaEm: agora, atualizadaEm: agora,
  };
  app.demandas.push(dem);
  fecharModal('modal-nova-demanda');
  renderizarDemandas();
  try {
    await fbDemandaSalvar(dem);
    mostrarToast('Demanda registrada e compartilhada com a equipe.', 'sucesso');
  } catch (e) {
    mostrarToast(`Registrada só nesta tela — Firebase indisponível: ${e.message}`, 'aviso');
  }
}

// ---------- Histórico "entrou em lista do Colégio?" ----------
// Cruzamento da demanda com as listas já processadas no sistema 1 (as
// reuniões salvas). Cada proposição da lista vira um item próprio (inclusive
// apensados), então a comparação por chave cobre os dois papéis.
let _reunioesCache = null;   // preenchido por carregarHistorico

function historicoEmListas(chave, reunioes = _reunioesCache) {
  if (!reunioes) return null;    // ainda carregando
  const aparicoes = [];
  for (const r of reunioes) {
    const it = (r.itens || []).find(i => i.chave === chave);
    if (it) aparicoes.push({ id: r.id, titulo: r.titulo || '', criada: r.criada, numItem: it.numItem });
  }
  aparicoes.sort((a, b) => new Date(b.criada) - new Date(a.criada));
  return aparicoes;
}

// ---------- Listagem ----------
const grupoDemanda = d => `${d.tratamento || 'Deputado'} ${d.deputado}`.trim();
// Ordem alfabética pelo NOME: comparar o rótulo inteiro poria toda "Deputada"
// antes de todo "Deputado" — MEDIDO na captura de tela do teste de layout.
const ordemPorNome = (a, b) =>
  a.replace(/^Deputad[oa] /, '').localeCompare(b.replace(/^Deputad[oa] /, ''), 'pt-BR');

/** O filtro em vigor aplicado a uma lista de demandas. */
/** A urgência da proposição da demanda: 'aprovada' | 'apresentado' | 'sem'.
 *  Vale o CONJUNTO: urgência aprovada (ou requerimento apresentado) na própria
 *  proposição, no principal ou num apensado. Sai do que já está gravado na
 *  demanda (a situação e a tramitação em conjunto) — sem consulta à Câmara. */
function urgenciaDaDemanda(d) {
  const cj = d.conjunto || {};
  const frases = [d.situacao, cj.propria, ...(cj.cadeia || []).map(c => c.urgencia), cj.outroApensado?.urgencia].map(x => String(x || ''));
  if (frases.some(f => /^Urgência aprovada/.test(f))) return 'aprovada';
  if (frases.some(f => /^Requerimento de urgência apresentado/.test(f))) return 'apresentado';
  return 'sem';
}

/** Há relator designado em Plenário? true | false | null (demanda registrada
 *  antes de o sistema guardar relator e parecer: só o ↻ diz). */
function relatorPlenarioDaDemanda(d) {
  const pl = plenarioDoTramite(d.tramite);
  return pl ? !!pl.relator : null;
}

const FILTROS_URGENCIA = { aprovada: 'com urgência aprovada', apresentado: 'com requerimento de urgência apresentado', sem: 'sem requerimento de urgência' };
const FILTROS_RELATOR = { com: 'com relator designado em Plenário', sem: 'sem relator designado em Plenário' };

const ORDEM_URGENCIA = ['aprovada', 'apresentado', 'sem'];
const ORDEM_RELATOR = ['com', 'sem'];
const TITULOS_URGENCIA = { aprovada: 'Urgência aprovada', apresentado: 'Requerimento de urgência apresentado', sem: 'Sem requerimento de urgência' };
const TITULOS_RELATOR = { com: 'Com relator designado em Plenário', sem: 'Sem relator designado em Plenário' };
/** As caixas marcadas de um grupo, na ordem fixa. Aceita a lista ou um valor só ('aprovada'); 'todas'/'todos'/vazio = nenhuma. */
const marcadas = (v, ordem) => { const l = Array.isArray(v) ? v : [v]; return ordem.filter(x => l.includes(x)); };
const urgMarcadas = (v = app.demUrg) => marcadas(v, ORDEM_URGENCIA);
const relMarcados = (v = app.demRel) => marcadas(v, ORDEM_RELATOR);

/** O recorte da tela: atendimento ('todas' | 'abertas' | 'atendidas') E urgência
 *  E relator de Plenário. Os três se somam; dentro de urgência (e de relator)
 *  vale QUALQUER das caixas marcadas. Demanda sem o dado do relator fica fora
 *  de qualquer recorte de relator. */
function filtrarDemandas(ds, filtro = app.demFiltro, urg = app.demUrg, rel = app.demRel) {
  const us = urgMarcadas(urg), rs = relMarcados(rel);
  return ds.filter(d => {
    if (filtro === 'abertas' && d.atendimento) return false;
    if (filtro === 'atendidas' && !d.atendimento) return false;
    if (us.length && !us.includes(urgenciaDaDemanda(d))) return false;
    if (rs.length) {
      const r = relatorPlenarioDaDemanda(d);
      if (r === null || !rs.includes(r ? 'com' : 'sem')) return false;
    }
    return true;
  });
}

/** As faixas em que a tela e o PDF separam as demandas do recorte (pedido de
 *  07/12/2026): uma por caixa de urgência marcada e, dentro, uma por caixa de
 *  relator marcada; só relator marcado = faixas de relator. Nenhuma caixa
 *  marcada = [] (fica por deputado, como sempre). Faixa vazia não entra.
 *  → [{ titulo, demandas, sub: [{ titulo, demandas }] }] */
function faixasDoRecorte(ds, urg = app.demUrg, rel = app.demRel) {
  const us = urgMarcadas(urg), rs = relMarcados(rel);
  const porRel = l => rs.map(r => ({ titulo: TITULOS_RELATOR[r], demandas: l.filter(d => relatorPlenarioDaDemanda(d) === (r === 'com')) }))
    .filter(f => f.demandas.length);
  if (!us.length) return porRel(ds).map(f => ({ ...f, sub: [] }));
  return us.map(u => {
    const demandas = ds.filter(d => urgenciaDaDemanda(d) === u);
    return { titulo: TITULOS_URGENCIA[u], demandas, sub: porRel(demandas) };
  }).filter(f => f.demandas.length);
}

/** Os filtros de urgência e de relator em palavras ("com urgência aprovada ou sem requerimento de urgência, com relator…"). */
function descricaoDosGrupos(urg = app.demUrg, rel = app.demRel) {
  return [urgMarcadas(urg).map(u => FILTROS_URGENCIA[u]).join(' ou '), relMarcados(rel).map(r => FILTROS_RELATOR[r]).join(' ou ')]
    .filter(Boolean).join(', ');
}

/** O recorte em palavras ("só as demandas em aberto, com urgência aprovada"); '' = sem filtro. */
function descricaoDoRecorte() {
  return [{ abertas: 'só as demandas em aberto', atendidas: 'só as demandas atendidas' }[app.demFiltro], descricaoDosGrupos()]
    .filter(Boolean).join(', ');
}

function limparFiltrosDemandas() {
  app.demUrg = []; app.demRel = [];
  sincronizarCaixasDeGrupo();
  definirFiltroDemandas('todas');
}

/** Põe as caixas de urgência e de relator de acordo com o estado. */
function sincronizarCaixasDeGrupo() {
  document.querySelectorAll('[data-dem-urg]').forEach(el => { el.checked = urgMarcadas().includes(el.dataset.demUrg); });
  document.querySelectorAll('[data-dem-rel]').forEach(el => { el.checked = relMarcados().includes(el.dataset.demRel); });
}

/** Lê as caixas marcadas (várias por grupo) para o estado e redesenha. */
function lerCaixasDeGrupo() {
  app.demUrg = [...document.querySelectorAll('[data-dem-urg]')].filter(el => el.checked).map(el => el.dataset.demUrg);
  app.demRel = [...document.querySelectorAll('[data-dem-rel]')].filter(el => el.checked).map(el => el.dataset.demRel);
  renderizarDemandas();
}

/** Define o filtro ('todas' | 'abertas' | 'atendidas') e mantém os dois checkboxes em sincronia. */
function definirFiltroDemandas(filtro) {
  app.demFiltro = filtro === 'abertas' || filtro === 'atendidas' ? filtro : 'todas';
  const a = document.getElementById('dem-so-abertas');
  const t = document.getElementById('dem-so-atendidas');
  if (a) a.checked = app.demFiltro === 'abertas';
  if (t) t.checked = app.demFiltro === 'atendidas';
  renderizarDemandas();
}

function renderizarDemandas() {
  const wrap = document.getElementById('dem-wrap');
  const side = document.getElementById('dem-lista-deputados');
  if (!app.demandas.length) {
    side.innerHTML = '<div class="empty-state"><p>Nenhuma demanda registrada</p></div>';
    wrap.innerHTML = `<div class="empty-state"><p>Nenhuma demanda registrada ainda.<br>
      Use <strong>+ Nova demanda</strong> na barra lateral: você informa deputado, proposição e a natureza da demanda — autoria, ementa e situação vêm da API da Câmara.</p></div>`;
    return;
  }
  // Os grupos são de TODAS as demandas: a contagem "em aberto / total" de cada
  // deputado não pode mudar com o filtro. O filtro decide só o que se mostra.
  const grupos = new Map();
  for (const d of app.demandas) {
    const g = grupoDemanda(d);
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(d);
  }
  const abertasDe = ds => ds.filter(d => !d.atendimento);
  const filtro = app.demFiltro;
  // Com filtro ligado, deputado sem nenhuma demanda no recorte sai da lista.
  const nomes = [...grupos.keys()].sort(ordemPorNome).filter(n => filtrarDemandas(grupos.get(n)).length);
  const ocultas = app.demandas.length - filtrarDemandas(app.demandas).length;
  const soAtendimento = !urgMarcadas().length && !relMarcados().length;
  const recorte = descricaoDoRecorte();
  const vazioFiltro = soAtendimento ? {
    abertas:   `Nenhuma demanda em aberto — todas as ${app.demandas.length} registradas foram atendidas.`,
    atendidas: `Nenhuma demanda atendida ainda — as ${app.demandas.length} registradas estão em aberto.`,
  }[filtro] : `Nenhuma das ${app.demandas.length} demandas registradas está neste recorte (${recorte}).`;
  // Com o filtro de relator ligado, demanda antiga (sem relator e parecer gravados) não entra — e isso é dito.
  const semDado = relMarcados().length ? app.demandas.filter(d => relatorPlenarioDaDemanda(d) === null).length : 0;

  side.innerHTML = nomes.length ? nomes.map(n => {
    const ds = grupos.get(n);
    return `
    <div class="dem-side-dep" data-grupo="${esc(n)}" title="${abertasDe(ds).length} em aberto de ${ds.length}">
      <span>${esc(n.replace(/^Deputad[oa] /, ''))}</span>
      <span class="qtd"><b>${abertasDe(ds).length}</b> / ${ds.length}</span>
    </div>`;
  }).join('') : `<div class="empty-state"><p>${!soAtendimento ? 'Nenhuma demanda neste recorte' : filtro === 'atendidas' ? 'Nenhuma demanda atendida' : 'Nenhuma demanda em aberto'}</p></div>`;
  side.querySelectorAll('.dem-side-dep').forEach(el => el.addEventListener('click', () => {
    document.querySelector(`.dem-grupo[data-grupo="${cssEscape(el.dataset.grupo)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  // O aviso é o que impede o filtro ligado de passar despercebido: ele esconde
  // demandas, e quem esquece que ligou acha que o deputado tem menos pedidos.
  const oculto = filtro === 'abertas' ? `${ocultas} demanda(s) atendida(s) estão ocultas`
                                      : `${ocultas} demanda(s) em aberto estão ocultas`;
  const aviso = !recorte ? ''
    : soAtendimento
      ? (ocultas ? `<div class="dem-aviso-filtro">Filtro ligado: ${oculto}. O relatório em PDF segue o filtro. <a data-mostrar-todas>Mostrar todas</a></div>` : '')
      : `<div class="dem-aviso-filtro">Filtros ligados (${esc(recorte)}): ${app.demandas.length - ocultas} de ${app.demandas.length} demandas no recorte.` +
        (semDado ? ` ${semDado} demanda(s) antiga(s) ficam de fora por não terem o relator registrado — o ↻ do cartão busca na Câmara.` : '') +
        ' O relatório em PDF segue o filtro. <a data-mostrar-todas>Mostrar todas</a></div>';
  // Com caixa de urgência ou de relator marcada, a lista se separa em faixas
  // (grupo em cima, deputados dentro); sem nenhuma, fica por deputado.
  const porDeputado = ds => {
    const m = new Map();
    for (const d of ds) { const g = grupoDemanda(d); if (!m.has(g)) m.set(g, []); m.get(g).push(d); }
    return [...m.keys()].sort(ordemPorNome).map(n => `
    <div class="dem-grupo" data-grupo="${esc(n)}">
      <div class="dem-grupo-titulo">${esc(n)}</div>
      ${m.get(n).map(cardDemandaHTML).join('')}
    </div>`).join('');
  };
  const noRecorte = filtrarDemandas(app.demandas);
  const faixas = faixasDoRecorte(noRecorte);
  const qtd = n => `<small>${n} ${n === 1 ? 'proposição' : 'proposições'}</small>`;
  const corpo = !faixas.length ? porDeputado(noRecorte) : faixas.map(f => `
    <div class="dem-faixa">${esc(f.titulo)} ${qtd(f.demandas.length)}</div>
    ${f.sub.length ? f.sub.map(sf => `<div class="dem-subfaixa">${esc(sf.titulo)} ${qtd(sf.demandas.length)}</div>${porDeputado(sf.demandas)}`).join('') : porDeputado(f.demandas)}`).join('');
  wrap.innerHTML = aviso + (nomes.length ? corpo : `<div class="empty-state"><p>${vazioFiltro}</p></div>`);
  wrap.querySelector('[data-mostrar-todas]')?.addEventListener('click', limparFiltrosDemandas);

  wrap.querySelectorAll('[data-acao]').forEach(btn => btn.addEventListener('click', () => {
    const d = app.demandas.find(x => x.id === btn.dataset.id);
    if (!d) return;
    if (btn.dataset.acao === 'apagar')    apagarDemanda(d);
    if (btn.dataset.acao === 'atualizar') atualizarSituacaoDemanda(d).catch(e => mostrarToast(e.message, 'erro'));
    if (btn.dataset.acao === 'atender')   abrirModalAtender(d);
    if (btn.dataset.acao === 'reabrir')   reabrirDemanda(d);
  }));
  // Natureza editável direto no cartão (é o único campo que é do analista;
  // os demais são da fonte e não se editam — se envelheceram, atualiza ↻).
  wrap.querySelectorAll('.dem-nat').forEach(el => el.addEventListener('blur', async () => {
    const d = app.demandas.find(x => x.id === el.dataset.id);
    const novo = el.textContent.trim();
    if (!d || !novo || novo === d.natureza) { if (d) el.textContent = d.natureza; return; }
    d.natureza = novo;
    try { await fbDemandaSalvar(d); mostrarToast('Natureza atualizada.', 'sucesso'); }
    catch (e) { mostrarToast(`Não salvou no Firebase: ${e.message}`, 'aviso'); }
  }));
}

function cardDemandaHTML(d) {
  const mudou = d.situacaoRegistro && d.situacao !== d.situacaoRegistro;
  const ficha = d.idCamara
    ? ` · <a class="lid-link" href="https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${d.idCamara}" target="_blank">ficha na Câmara</a>` : '';
  const hist = historicoEmListas(d.chave);
  let listas;
  if (hist === null) {
    listas = '<span class="dem-listas-nunca">conferindo as listas…</span>';
  } else if (!hist.length) {
    listas = '<span class="dem-listas-nunca">não entrou em nenhuma lista até hoje</span>';
  } else {
    listas = hist.map(a =>
      `<span class="dem-pill-lista" title="Esteve na lista processada no sistema 1">${esc(a.titulo)} — item ${esc(a.numItem)}</span>`).join(' ');
  }
  const atend = d.atendimento
    ? `<span class="dem-pill-atendida" title="Marcada como atendida${d.atendimento.em ? ' em ' + dataBR(String(d.atendimento.em).slice(0, 10)) : ''}">✔ atendida — ${esc(d.atendimento.rotulo)}</span>`
    : '<span class="dem-pill-aberta">em aberto</span>';
  const btnAtend = d.atendimento
    ? `<button class="dem-btn-ico" data-acao="reabrir" data-id="${esc(d.id)}" title="Reabrir (desfazer o atendimento)">↩</button>`
    : `<button class="dem-btn-ico" data-acao="atender" data-id="${esc(d.id)}" title="Marcar como atendida">✓</button>`;
  return `<div class="dem-card">
    <div class="dem-card-topo">
      <strong>${esc(d.chave)}</strong>
      ${atend}
      ${mudou ? '<span class="dem-pill-mudou" title="A situação de hoje é diferente da do dia do registro">situação mudou desde o registro</span>' : ''}
      <span class="dem-card-acoes">
        ${btnAtend}
        <button class="dem-btn-ico" data-acao="atualizar" data-id="${esc(d.id)}" title="Reconsultar na Câmara a situação, o regime, o relator e o parecer">↻</button>
        <button class="dem-btn-ico" data-acao="apagar" data-id="${esc(d.id)}" title="Apagar demanda">🗑</button>
      </span>
    </div>
    <div class="dem-campo">Natureza da demanda: <span class="dem-nat" contenteditable="true" data-id="${esc(d.id)}">${esc(d.natureza)}</span></div>
    <div class="dem-campo">Autoria: <b>${esc(d.autoria || 'não informada')}</b></div>
    <div class="dem-campo">Ementa: ${esc(d.ementa || '—')}</div>
    <div class="dem-campo">Situação: <b>${esc(d.situacao)}</b></div>
    ${camposConjuntoHTML(d.conjunto, d.chave, 'dem-campo')}
    ${d.tramite ? camposTramiteHTML(d.tramite, 'dem-campo')
      : '<div class="dem-campo">Regime, relator e parecer: <span class="dem-listas-nunca">registrada antes destes campos — ↻ busca na Câmara</span></div>'}
    <div class="dem-campo">Listas do Colégio: ${listas}</div>
    <div class="dem-meta">Registrada em ${dataBR((d.registradaEm || '').slice(0, 10))}${ficha}</div>
  </div>`;
}

async function apagarDemanda(d) {
  if (!confirm(`Apagar a demanda de ${grupoDemanda(d)} sobre ${d.chave}?`)) return;
  app.demandas = app.demandas.filter(x => x.id !== d.id);
  app.selEmail.delete(d.id);
  renderizarDemandas();
  try { await fbDemandaApagar(d.id); }
  catch (e) { mostrarToast(`Apagada só nesta tela — Firebase indisponível: ${e.message}`, 'aviso'); }
}

/** Reconsulta a situação na Câmara; devolve true se mudou. */
async function atualizarSituacaoDemanda(d, { silencioso = false } = {}) {
  const [trams, detalhe] = await Promise.all([buscarTramitacoes(d.idCamara), buscarDetalheProposicao(d.idCamara)]);
  const status = detalhe?.statusProposicao;
  // Falha de consulta NÃO é "não há requerimento": sem isto, uma oscilação da
  // API sobrescrevia "Urgência aprovada (REQ. n/aaaa)" no Firebase da equipe e
  // ainda anunciava "situação atualizada". O mesmo vale para a ficha: sem ela
  // não há regime nem situação oficial, e o registro fica como estava.
  if (!trams || !status) throw new Error(`${d.chave}: a consulta à Câmara falhou — a situação registrada foi mantida.`);
  let apurado;
  try { apurado = await apurarDemanda(detalhe, trams); }
  catch (e) { throw new Error(`${d.chave}: ${e.message} A situação registrada foi mantida.`); }
  const nova = apurado.situacao, tramite = apurado.tramite, conjunto = apurado.conjunto;
  // Demanda de apensado registrada antes da leitura do conjunto ficou com
  // "Tramitando em Conjunto": trocar isso pela situação do principal é a mesma
  // situação dita direito, não mudança — a referência do registro acompanha.
  if (d.situacaoRegistro === 'Tramitando em Conjunto' && conjunto?.papel === 'apensado' && d.situacao === d.situacaoRegistro) {
    d.situacaoRegistro = nova;
    d.situacao = nova;
  }
  const mudou = nova !== d.situacao;
  // Relator, parecer e conjunto novos também se gravam, mas quem acende
  // "situação mudou" e conta no aviso do e-mail continua sendo só a situação.
  const tramiteMudou = JSON.stringify([linhasTramite(tramite), linhasConjunto(conjunto, d.chave)])
    !== JSON.stringify([linhasTramite(d.tramite), linhasConjunto(d.conjunto, d.chave)]);
  if (mudou || tramiteMudou) {
    d.situacao = nova;
    d.tramite = tramite;
    d.conjunto = conjunto;
    d.atualizadaEm = new Date().toISOString();
    try { await fbDemandaSalvar(d); } catch (_) { /* fica na tela */ }
  }
  if (!silencioso) {
    renderizarDemandas();
    mostrarToast(mudou ? `Situação de ${d.chave} atualizada.`
      : tramiteMudou ? `${d.chave}: conjunto, regime, relator ou parecer atualizado.`
      : `${d.chave}: nada mudou.`, mudou || tramiteMudou ? 'sucesso' : '');
  }
  return mudou;
}

// ---------- Atendimento da demanda ----------
// A marcação é MANUAL: entrar numa lista do Colégio nem sempre é o
// atendimento (demanda de relatoria ou de despacho se resolve fora dela).
// O que o sistema faz é SUGERIR: quando a proposição apareceu numa lista, a
// reunião mais recente vem pré-selecionada no modal.
let _demandaParaAtender = null;

function abrirModalAtender(d) {
  _demandaParaAtender = d;
  document.getElementById('atender-desc').textContent =
    `${d.chave} — ${d.natureza} (${grupoDemanda(d)})`;
  const sel = document.getElementById('atender-reuniao');
  const reunioes = (_reunioesCache || []).slice()
    .sort((a, b) => new Date(b.criada) - new Date(a.criada));
  sel.innerHTML = reunioes.map(r =>
    `<option value="${esc(r.id)}">${esc(r.titulo || r.id)}</option>`).join('') +
    '<option value="outra">Fora de lista / outro atendimento…</option>';
  const hist = historicoEmListas(d.chave) || [];
  sel.value = hist.length ? hist[0].id : (reunioes.length ? reunioes[0].id : 'outra');
  document.getElementById('atender-obs').value = '';
  document.getElementById('atender-outra-wrap').style.display = sel.value === 'outra' ? '' : 'none';
  document.getElementById('modal-atender').style.display = 'flex';
}

async function confirmarAtender() {
  const d = _demandaParaAtender;
  if (!d) return;
  const sel = document.getElementById('atender-reuniao');
  let atendimento;
  if (sel.value === 'outra') {
    const obs = document.getElementById('atender-obs').value.trim();
    if (!obs) return mostrarToast('Descreva como foi o atendimento (ex.: despacho, acordo, ofício).', 'erro');
    atendimento = { reuniaoId: null, rotulo: obs, em: new Date().toISOString() };
  } else {
    const r = (_reunioesCache || []).find(x => x.id === sel.value);
    if (!r) return mostrarToast('Reunião não encontrada — recarregue a página.', 'erro');
    atendimento = { reuniaoId: r.id, rotulo: r.titulo || r.id, em: new Date().toISOString() };
  }
  d.atendimento = atendimento;
  _demandaParaAtender = null;
  fecharModal('modal-atender');
  renderizarDemandas();
  try {
    await fbDemandaSalvar(d);
    mostrarToast(`${d.chave} marcada como atendida.`, 'sucesso');
  } catch (e) {
    mostrarToast(`Marcada só nesta tela — Firebase indisponível: ${e.message}`, 'aviso');
  }
}

async function reabrirDemanda(d) {
  if (!confirm(`Reabrir a demanda de ${grupoDemanda(d)} sobre ${d.chave}? A marcação de atendimento será desfeita.`)) return;
  d.atendimento = null;
  renderizarDemandas();
  try { await fbDemandaSalvar(d); mostrarToast(`${d.chave} reaberta.`, ''); }
  catch (e) { mostrarToast(`Reaberta só nesta tela — Firebase indisponível: ${e.message}`, 'aviso'); }
}

// ---------- Relatório (PDF) das demandas ----------
function separarDemandasRelatorio(demandas) {
  return {
    abertas:   (demandas || []).filter(d => !d.atendimento),
    atendidas: (demandas || []).filter(d => d.atendimento),
  };
}

function _blocoRelatorioHTML(d, reunioes) {
  const hist = historicoEmListas(d.chave, reunioes) || [];
  const listas = hist.length
    ? hist.map(a => `${a.titulo} (item ${a.numItem})`).join(' · ')
    : 'não entrou em lista do Colégio';
  const sit = (d.situacao || '').trim();
  return `<div class="dem">
    <div class="dem-t">${esc(d.chave)} — ${esc(d.natureza)}</div>
    <div class="dem-l">Registrada em ${dataBR((d.registradaEm || '').slice(0, 10))} · Autoria: ${esc(d.autoria || 'não informada')}</div>
    <div class="dem-l">Situação: ${esc(sit)}</div>
    ${camposConjuntoHTML(d.conjunto, d.chave, 'dem-l', false)}
    ${camposTramiteHTML(d.tramite, 'dem-l', false)}
    <div class="dem-l">Ementa: ${esc(d.ementa || '—')}</div>
    <div class="dem-l">Listas do Colégio: ${esc(listas)}</div>
    ${d.atendimento ? `<div class="dem-l dem-ok">✔ Atendida — ${esc(d.atendimento.rotulo)}${d.atendimento.em ? ` (marcada em ${dataBR(String(d.atendimento.em).slice(0, 10))})` : ''}</div>` : ''}
  </div>`;
}

// O relatório é organizado POR DEPUTADO (pedido do usuário): cada um com o
// próprio placar e, dentro, "Em aberto" antes de "Atendidas" — é o que cobra
// ação na conversa com o gabinete.
function _htmlRelatorioDemandas(demandas, logoDataUrl, reunioes, recorte = 'todas', outrosFiltros = '', faixas = []) {
  const { abertas, atendidas } = separarDemandasRelatorio(demandas);
  // Relatório recortado pelo filtro da tela diz que é recorte, no título e na
  // linha de totais — senão "Demandas de Deputados" com só as atendidas passa
  // por ser o quadro completo.
  // `outrosFiltros`: os filtros de urgência e de relator de Plenário, em palavras ("com urgência aprovada").
  const rotRecorte = [{ abertas: 'Somente demandas em aberto', atendidas: 'Somente demandas atendidas' }[recorte] || (outrosFiltros && !(faixas || []).length ? 'Somente demandas' : ''),
    // Com faixas, o título não repete os grupos: as próprias faixas e a linha de totais já dizem.
    (faixas || []).length ? '' : outrosFiltros].filter(Boolean).join(', ');
  const grupos = new Map();
  for (const d of demandas || []) {
    const g = grupoDemanda(d);
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push(d);
  }
  const nomes = [...grupos.keys()].sort(ordemPorNome);
  const secoesDe = lista => {
    const m = new Map();
    for (const d of lista) { const g = grupoDemanda(d); if (!m.has(g)) m.set(g, []); m.get(g).push(d); }
    return [...m.keys()].sort(ordemPorNome).map(n => secaoDep(n, m.get(n))).join('');
  };
  const secaoDep = (n, ds) => {
    const s = separarDemandasRelatorio(ds);
    const sub = (t, l) => l.length
      ? `<h3>${t} (${l.length})</h3>${l.map(d => _blocoRelatorioHTML(d, reunioes)).join('')}` : '';
    return `<section class="dep">
      <h2>${esc(n)} <span class="h2m">· ${ds.length} demanda(s)${recorte === 'todas' ? ` · ${s.abertas.length} em aberto` : ''}</span></h2>
      ${sub('Em aberto', s.abertas)}${sub('Atendidas', s.atendidas)}
    </section>`;
  };
  // `faixas` (faixasDoRecorte): com caixa de urgência ou de relator marcada, o
  // PDF se separa por grupo, como a tela; sem faixas, fica por deputado.
  const qtd = n => `<small>${n} ${n === 1 ? 'proposição' : 'proposições'}</small>`;
  const secoes = !(faixas || []).length ? secoesDe(demandas || []) : faixas.map(f => `
    <div class="faixa">${esc(f.titulo)} ${qtd(f.demandas.length)}</div>
    ${(f.sub || []).length ? f.sub.map(sf => `<div class="subfaixa">${esc(sf.titulo)} ${qtd(sf.demandas.length)}</div>${secoesDe(sf.demandas)}`).join('') : secoesDe(f.demandas)}`).join('');
  const hoje = new Date().toLocaleDateString('pt-BR');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
    <title>Demandas de Deputados — ${hoje}</title>
    <style>
    @page { size: A4; margin: 14mm 14mm 16mm;
      @bottom-center { content: counter(page); font-size: 8pt; color: #888; } }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Segoe UI', Arial, sans-serif; color: #1f2937; font-size: 9.5pt; line-height: 1.45; }
    .cab { display: flex; align-items: center; justify-content: space-between; }
    .cab img { height: 44px; } .sp { width: 44px; }
    .tit { text-align: center; }
    .tit h1 { font-size: 15pt; color: #046A38; }
    .tit p { font-size: 9pt; color: #6b7280; }
    .rule { height: 3px; background: #00A859; border-radius: 2px; margin: 8px 0 4px; }
    .meta { text-align: center; font-size: 8.5pt; color: #6b7280; margin-bottom: 12px; }
    h2 { font-size: 11.5pt; color: #046A38; margin: 14px 0 6px; border-bottom: 1px solid #d1d5db; padding-bottom: 3px; }
    .h2m { font-size: 8.5pt; color: #6b7280; font-weight: 400; }
    h3 { font-size: 9.5pt; color: #374151; margin: 8px 0 4px; }
    .dep h2 { page-break-after: avoid; }
    .faixa { background: #046A38; color: #fff; font-size: 11pt; font-weight: 700; padding: 5px 10px; border-radius: 4px; margin: 16px 0 4px; page-break-after: avoid; }
    .subfaixa { color: #046A38; font-size: 10pt; font-weight: 700; border-left: 4px solid #00A859; background: #eef8f2; padding: 3px 8px; margin: 10px 0 2px; page-break-after: avoid; }
    .faixa small, .subfaixa small { font-weight: 400; font-size: 8.5pt; opacity: .85; margin-left: 6px; }
    .dem { border: 1px solid #e5e7eb; border-radius: 6px; padding: 7px 10px; margin-bottom: 7px;
           page-break-inside: avoid; }
    .dem-t { font-weight: 700; font-size: 10pt; margin-bottom: 2px; }
    .dem-l { color: #374151; font-size: 8.8pt; }
    .dem-ok { color: #046A38; font-weight: 600; margin-top: 2px; }
    .vazio { color: #9ca3af; font-style: italic; margin-bottom: 8px; }
    .ft { margin-top: 14px; padding-top: 6px; border-top: 1px solid #e5e7eb; font-size: 8.5pt; color: #9ca3af; text-align: center; }
    </style></head><body>
    <div class="cab">
      <div class="sp"></div>
      <div class="tit"><h1>Demandas de Deputados${rotRecorte ? ` <span style="font-weight:400">— ${rotRecorte.toLowerCase()}</span>` : ''}</h1><p>Reunião de Líderes · Liderança do Podemos na Câmara dos Deputados</p></div>
      ${logoDataUrl ? `<img src="${logoDataUrl}" alt="">` : '<div class="sp"></div>'}
    </div>
    <div class="rule"></div>
    <div class="meta">Relatório de ${hoje} · ${nomes.length} deputado(s) · ${
      recorte === 'abertas' ? `${abertas.length} em aberto (as atendidas não entram neste relatório)`
      : recorte === 'atendidas' ? `${atendidas.length} atendida(s) (as em aberto não entram neste relatório)`
      : `${abertas.length} em aberto · ${atendidas.length} atendida(s)`}${outrosFiltros ? ` · recorte: ${esc(outrosFiltros)}` : ''}</div>
    ${secoes || '<p class="vazio">Nenhuma demanda selecionada.</p>'}
    <div class="ft">Documento produzido pela Assessoria Técnica da Liderança do Podemos na Câmara dos Deputados</div>
  </body></html>`;
}

/** Modal de escolha: quais deputados entram no relatório (todos marcados). */
function abrirModalRelatorio() {
  if (!app.demandas.length) return mostrarToast('Nenhuma demanda registrada.', 'erro');
  // O relatório segue o filtro da tela: só entram os deputados com demanda no
  // recorte, e o modal diz qual recorte é antes de gerar.
  const noRecorte = filtrarDemandas(app.demandas);
  if (!noRecorte.length) return mostrarToast(urgMarcadas().length || relMarcados().length ? 'Nenhuma demanda neste recorte para o relatório.'
    : app.demFiltro === 'atendidas' ? 'Nenhuma demanda atendida para o relatório.' : 'Nenhuma demanda em aberto para o relatório.', 'erro');
  const grupos = new Map();
  for (const d of noRecorte) {
    const g = grupoDemanda(d);
    grupos.set(g, (grupos.get(g) || 0) + 1);
  }
  const rec = document.getElementById('rel-recorte');
  if (rec) rec.innerHTML = !descricaoDoRecorte() ? ''
    : `<div class="rel-recorte">O relatório segue o filtro da tela: <b>${esc(descricaoDoRecorte())}</b>. Para o relatório completo, desligue os filtros.</div>`;
  document.getElementById('rel-deputados').innerHTML =
    [...grupos.keys()].sort(ordemPorNome).map(n => `
      <label class="email-side-item">
        <input type="checkbox" checked data-grupo="${esc(n)}">
        <span>${esc(n)} <small style="color:var(--text-dim)">· ${grupos.get(n)} demanda(s)</small></span>
      </label>`).join('');
  document.getElementById('modal-relatorio').style.display = 'flex';
}

async function gerarRelatorioDemandas() {
  const marcados = new Set([...document.querySelectorAll('#rel-deputados input:checked')]
    .map(cb => cb.dataset.grupo));
  const recorte = app.demFiltro;
  const selecionadas = filtrarDemandas(app.demandas, recorte).filter(d => marcados.has(grupoDemanda(d)));
  if (!selecionadas.length) return mostrarToast('Marque ao menos um deputado.', 'erro');

  // Janela aberta no gesto do clique (evita bloqueio de pop-up), como no gerarPDF.
  const win = window.open('', '_blank', 'width=900,height=720');
  if (!win) return mostrarToast('Permita pop-ups para gerar o relatório.', 'aviso');
  fecharModal('modal-relatorio');
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Gerando relatório…</title></head><body style="font-family:Segoe UI,Arial,sans-serif;color:#555;padding:48px;font-size:14px">Gerando o relatório…</body></html>');
  win.document.close();

  const logoDataUrl = await carregarLogoDataUrl();
  if (win.closed) return;
  win.document.open();
  win.document.write(_htmlRelatorioDemandas(selecionadas, logoDataUrl, _reunioesCache, recorte,
    descricaoDosGrupos(), faixasDoRecorte(selecionadas)));
  win.document.close();

  let impresso = false;
  const imprimir = () => { if (impresso || win.closed) return; impresso = true; try { win.focus(); win.print(); } catch (_) {} };
  win.PagedConfig = { auto: true, after: imprimir };
  const s = win.document.createElement('script');
  s.src = chrome.runtime.getURL('libs/paged.polyfill.js');
  s.onerror = imprimir;
  win.document.head.appendChild(s);
  setTimeout(imprimir, 15000);
  mostrarToast('Gerando relatório… escolha "Salvar como PDF" na janela.', '');
}

// ============================================================
//  SISTEMA 3 — E-MAIL DE DEMANDAS
// ============================================================
// Modelo do e-mail definido pela Liderança em 11/08/2026, montado por
// CÓDIGO — o mesmo princípio da mensagem do /ata: o padrão não depende de
// ninguém lembrar do modelo. Duas diferenças DELIBERADAS em relação ao
// registro do sistema 2: o e-mail NÃO agrupa por deputado demandante e NÃO
// leva a "Natureza da demanda" — quem pediu e por quê é registro interno da
// bancada; o destinatário recebe a lista de proposições prioritárias.
const EMAIL_ABERTURA =
  'Senhor Presidente,\n\n' +
  'Cumprimentando-o, remeto a lista de proposições prioritárias para a bancada do PODEMOS';

/** No e-mail a autoria vai só com o nome, como no modelo da Liderança:
 *  "Bacelar PV/BA e outros" → "Bacelar e outros". */
function autoriaSemPartido(autoria) {
  return String(autoria || '').replace(/\s+[^\s/]+\/[A-Z]{2}(?=( e outros)?$)/, '');
}

// Regime, relator e parecer vêm DEPOIS da situação, uma linha cada, com o
// mesmo ponto final; demanda registrada antes desses campos (sem `tramite`)
// sai exatamente no modelo de 11/08/2026 até o próximo ↻.
function blocoDemandaEmail(d) {
  const ponto = x => { const t = String(x || '').trim(); return /[.!?]$/.test(t) ? t : t + '.'; };
  const linhas = [`•\t${d.chave}`,
          `Autoria: ${autoriaSemPartido(d.autoria) || 'não informada'}`,
          `Ementa: ${d.ementa || '—'}`,
          `Situação: ${ponto(d.situacao)}`];
  const cj = linhasConjunto(d.conjunto, d.chave);
  if (cj) {
    linhas.push(`Tramitação em conjunto: ${ponto(cj.conjunto)}`);
    if (cj.urgencia) linhas.push(`Urgência: ${ponto(cj.urgencia)}`);
  }
  const tr = linhasTramite(d.tramite);
  if (tr) {
    linhas.push(`Regime de tramitação: ${ponto(tr.regime)}`,
                `Relator de Plenário: ${ponto(tr.relator)}`,
                `Parecer de Plenário: ${ponto(tr.parecer)}`);
    if (tr.anteriores) linhas.push(`Pareceres de Plenário anteriores: ${ponto(tr.anteriores)}`);
  }
  return linhas.join('\n');
}

/** E-mail completo no modelo da Liderança. A assinatura vem de
 *  liderDoPodemos(); sem ela, fica o marcador para o analista preencher —
 *  nunca um nome silenciosamente errado. */
function montarEmailDemandas(demandas, assinatura) {
  return [EMAIL_ABERTURA,
          demandas.map(blocoDemandaEmail).join('\n\n'),
          `Respeitosamente,\n\n${assinatura || '<Líder do PODEMOS>'}`].join('\n\n');
}

// ---------- Assinatura: o líder do Podemos, SEMPRE da API ----------
// /partidos/{id} → status.lider é mantido pela própria Câmara; nome fixo no
// código envelheceria na primeira troca de liderança. O tratamento
// (Deputado/Deputada) vem do campo sexo da ficha — não de chute pelo nome.
let _liderCache = null;
async function liderDoPodemos() {
  if (_liderCache) return _liderCache;
  const r1 = await fetch(`${API_BASE}/partidos?sigla=${SIGLA_PODEMOS}&itens=1`);
  if (!r1.ok) throw new Error(`HTTP ${r1.status}`);
  const partido = (await r1.json()).dados?.[0];
  if (!partido) throw new Error('partido não localizado');
  const r2 = await fetch(`${API_BASE}/partidos/${partido.id}`);
  if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
  const lider = (await r2.json()).dados?.status?.lider;
  if (!lider?.nome) throw new Error('líder não informado pela API');
  let tratamento = 'Deputado(a)';
  const m = (lider.uri || '').match(/\/deputados\/(\d+)/);
  if (m) {
    try {
      const r3 = await fetch(`${API_BASE}/deputados/${m[1]}`);
      if (r3.ok) {
        const sexo = (await r3.json()).dados?.sexo;
        if (sexo === 'F') tratamento = 'Deputada';
        else if (sexo === 'M') tratamento = 'Deputado';
      }
    } catch (_) { /* fica no neutro */ }
  }
  _liderCache = { nome: lider.nome, tratamento,
                  assinatura: `${tratamento} ${lider.nome}\nLíder do PODEMOS` };
  return _liderCache;
}

function demandasSelecionadas() {
  return app.demandas.filter(d => app.selEmail.has(d.id));
}

function renderizarEmail() {
  const side = document.getElementById('email-selecao');
  // Seleção só de demanda que ainda existe (pode ter sido apagada no sistema 2)
  app.selEmail = new Set([...app.selEmail].filter(id => app.demandas.some(d => d.id === id)));

  if (!app.demandas.length) {
    side.innerHTML = '<div class="empty-state"><p>Nenhuma demanda registrada</p></div>';
  } else {
    const grupos = new Map();
    for (const d of app.demandas) {
      const g = grupoDemanda(d);
      if (!grupos.has(g)) grupos.set(g, []);
      grupos.get(g).push(d);
    }
    side.innerHTML = [...grupos.keys()].sort(ordemPorNome).map(n => `
      <div class="email-side-dep">${esc(n.replace(/^Deputad[oa] /, ''))}</div>
      ${grupos.get(n).map(d => `
        <label class="email-side-item">
          <input type="checkbox" data-id="${esc(d.id)}" ${app.selEmail.has(d.id) ? 'checked' : ''}>
          <span>${esc(d.chave)}<br><small style="color:var(--text-dim)">${esc(d.natureza)}</small></span>
        </label>`).join('')}`).join('');
    side.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', () => {
      if (cb.checked) app.selEmail.add(cb.dataset.id); else app.selEmail.delete(cb.dataset.id);
      renderizarPreviaEmail();
    }));
  }
  renderizarPreviaEmail();
}

function renderizarPreviaEmail() {
  const sel    = demandasSelecionadas();
  const prev   = document.getElementById('email-preview');
  const status = document.getElementById('email-status');
  document.getElementById('btn-email-copiar').disabled = !sel.length;
  document.getElementById('btn-email-outlook').disabled = !sel.length;
  if (!sel.length) {
    status.textContent = app.demandas.length
      ? 'Nenhuma demanda selecionada' : 'Registre demandas na aba Demandas de Deputados';
    prev.textContent = 'Marque na barra lateral as demandas que devem entrar na mensagem.';
    return;
  }
  const deps = new Set(sel.map(grupoDemanda)).size;
  status.textContent = `${sel.length} demanda(s) de ${deps} deputado(s)`;
  prev.textContent = montarEmailDemandas(sel, _liderCache?.assinatura);
  // A assinatura chega da API depois do primeiro desenho; quando chegar,
  // redesenha — o marcador some sozinho.
  if (!_liderCache) liderDoPodemos().then(() => renderizarPreviaEmail()).catch(() => {});
}

async function atualizarSituacoesEmail() {
  const sel = demandasSelecionadas();
  if (!sel.length) return mostrarToast('Marque as demandas antes de atualizar.', 'erro');
  const btn = document.getElementById('btn-email-atualizar');
  btn.disabled = true;
  let mudadas = 0, falhas = 0;
  await mapLimit(sel, 4, async d => {
    try { if (await atualizarSituacaoDemanda(d, { silencioso: true })) mudadas++; }
    catch (_) { falhas++; }   // situação mantida; o aviso abaixo diz quantas não foram conferidas
  });
  btn.disabled = false;
  renderizarEmail();
  const parte = falhas ? ` ${falhas} não pôde(ram) ser conferida(s) na Câmara — a situação mostrada é a do registro.` : '';
  mostrarToast((mudadas
    ? `${mudadas} situação(ões) mudou(aram) desde o registro — confira os blocos.`
    : 'Nenhuma situação mudou.') + parte, (mudadas || falhas) ? 'aviso' : 'sucesso');
}

/** Texto final do e-mail: reconsulta a situação das selecionadas na Câmara
 *  (entre o registro e o envio a urgência pode ter sido aprovada — e-mail com
 *  situação velha é o defeito mais caro deste sistema) e busca a assinatura. */
async function prepararEmailFinal() {
  const sel = demandasSelecionadas();
  let mudadas = 0, falhas = 0;
  // Cada demanda é conferida por si: uma que falhe não pode calar as outras nem
  // sair como se tivesse sido reconsultada — e-mail com situação velha e sem
  // aviso é o defeito mais caro deste sistema.
  await mapLimit(sel, 4, async d => {
    try { if (await atualizarSituacaoDemanda(d, { silencioso: true })) mudadas++; }
    catch (_) { falhas++; }
  });
  let assinatura = _liderCache?.assinatura;
  if (!assinatura) {
    try { assinatura = (await liderDoPodemos()).assinatura; }
    catch (_) { /* fica o marcador — nunca um nome errado em silêncio */ }
  }
  renderizarEmail();
  const avisos = [];
  if (mudadas) avisos.push(`${mudadas} situação(ões) mudou(aram) desde o registro`);
  if (falhas) avisos.push(`${falhas} situação(ões) NÃO pôde(ram) ser conferida(s) na Câmara — vai a do dia do registro`);
  if (!assinatura) avisos.push('não consegui buscar o líder na API — a assinatura ficou como marcador');
  return { texto: montarEmailDemandas(demandasSelecionadas(), assinatura), avisos };
}

async function copiarEmailDemandas() {
  if (!demandasSelecionadas().length) return;
  const btn = document.getElementById('btn-email-copiar');
  btn.disabled = true; btn.textContent = 'Conferindo situações…';
  const { texto, avisos } = await prepararEmailFinal();
  await navigator.clipboard.writeText(texto);
  btn.disabled = false; btn.textContent = 'Copiar texto';
  mostrarToast(avisos.length
    ? `Copiado — atenção: ${avisos.join('; ')}.`
    : 'Texto copiado para a área de transferência.', avisos.length ? 'aviso' : 'sucesso');
}

// ---------- Abrir no Outlook (mailto:) ----------
// mailto: abre o CLIENTE PADRÃO da máquina (na Câmara, o Outlook) com o
// e-mail pronto — é o máximo que uma extensão consegue sem OAuth corporativo:
// ENVIAR sozinho exigiria Microsoft Graph com autorização da TI. O limite do
// mailto é o tamanho da URL (o Windows trunca na casa dos 2 mil caracteres, e
// ementa de lei estoura isso fácil); acima do limite, o corpo vai pela área
// de transferência e o Outlook abre só com o assunto — nunca truncado.
const ASSUNTO_EMAIL = 'Proposições prioritárias — bancada do PODEMOS';
const LIMITE_MAILTO = 1900;

function mailtoDoEmail(texto) {
  // Quebras como %0D%0A (RFC 6068) — só %0A alguns clientes ignoram.
  const url = `mailto:?subject=${encodeURIComponent(ASSUNTO_EMAIL)}` +
              `&body=${encodeURIComponent(String(texto).replace(/\r?\n/g, '\r\n'))}`;
  return { url, cabe: url.length <= LIMITE_MAILTO };
}

async function abrirEmailNoOutlook() {
  if (!demandasSelecionadas().length) return;
  const btn = document.getElementById('btn-email-outlook');
  btn.disabled = true;
  const { texto, avisos } = await prepararEmailFinal();
  const m = mailtoDoEmail(texto);
  if (m.cabe) {
    location.href = m.url;
  } else {
    await navigator.clipboard.writeText(texto);
    location.href = `mailto:?subject=${encodeURIComponent(ASSUNTO_EMAIL)}`;
    avisos.push('o corpo excede o limite do mailto — copiei o texto: cole no e-mail (Ctrl+V)');
  }
  btn.disabled = false;
  mostrarToast(avisos.length ? `Outlook aberto — atenção: ${avisos.join('; ')}.` : 'Outlook aberto com o e-mail pronto.',
    avisos.length ? 'aviso' : 'sucesso');
}

// ============================================================
//  CONFIGURAÇÕES (compartilhadas com os demais painéis)
// ============================================================
function carregarConfiguracao() {
  return new Promise(resolve => {
    chrome.storage.local.get('config', d => {
      if (d.config) Object.assign(app.config, d.config);
      resolve();
    });
  });
}

function onProvedorChange() {
  const p = PROVEDORES_META[document.getElementById('config-provedor').value];
  document.getElementById('config-api-key').placeholder = p.placeholderChave;
  document.getElementById('config-hint-chave').textContent = p.hintChave;
  popularSelectModelos();
}

function popularSelectModelos(selecionado) {
  const p = PROVEDORES_META[document.getElementById('config-provedor').value];
  const sel = document.getElementById('config-modelo');
  sel.innerHTML = p.modelosFallback.map(m => `<option value="${m.id}">${m.displayName}</option>`).join('');
  if (selecionado && p.modelosFallback.some(m => m.id === selecionado)) sel.value = selecionado;
  else if (app.config.modelo && p.modelosFallback.some(m => m.id === app.config.modelo)) sel.value = app.config.modelo;
}

async function carregarModelosDisponiveis() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim() || app.config.apiKey;
  const p = PROVEDORES_META[pid];
  const sel = document.getElementById('config-modelo');
  const st = document.getElementById('modelos-status');
  const btn = document.getElementById('btn-carregar-modelos');
  if (!key) { st.textContent = 'Cole a chave de API primeiro.'; st.style.color = 'var(--text-dim)'; st.style.display = 'block'; return; }
  btn.textContent = '↻ Carregando...'; btn.disabled = true; st.style.display = 'none';
  try {
    const lista = await p.listar(key);
    if (!lista.length) throw new Error('Nenhum modelo compatível encontrado.');
    const salvo = app.config.modelo;
    sel.innerHTML = lista.map(m => `<option value="${m.id}" ${m.id === salvo ? 'selected' : ''}>${m.displayName}</option>`).join('');
    if (!sel.value) sel.selectedIndex = 0;
    st.textContent = `✓ ${lista.length} modelo(s) carregado(s).`; st.style.color = '#3ad97d'; st.style.display = 'block';
  } catch (e) {
    st.textContent = `✗ ${e.message}`; st.style.color = 'var(--vermelho)'; st.style.display = 'block';
  } finally {
    btn.textContent = '↻ Carregar disponíveis'; btn.disabled = false;
  }
}

async function salvarConfiguracao() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim();
  const modelo = document.getElementById('config-modelo').value;
  const p = PROVEDORES_META[pid];
  const st = document.getElementById('config-status-ia');
  if (key && !p.regexChave.test(key)) {
    st.textContent = `⚠ Chave inválida para ${p.label}.`;
    st.className = 'config-status erro'; st.style.display = 'block';
    return;
  }
  app.config = { ...app.config, provedor: pid, apiKey: key, modelo };
  await new Promise(r => chrome.storage.local.set({ config: app.config }, r));

  const texto = document.getElementById('config-instrucoes').value.trim();
  if (texto !== (app.instrucoes || '').trim()) {
    app.instrucoes = texto;
    try { await salvarInstrucoes(texto); }
    catch (e) { mostrarToast(`Instruções não sincronizadas: ${e.message}`, 'aviso'); }
  }

  fecharModal('modal-configuracoes');
  mostrarToast(key ? 'Configurações salvas!' : 'Configurações salvas. Configure uma chave de IA para resumir.', key ? 'sucesso' : 'aviso');
}

async function testarConexao() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim() || app.config.apiKey;
  const modelo = document.getElementById('config-modelo').value || app.config.modelo;
  const st = document.getElementById('config-status-ia');
  const btn = document.getElementById('btn-testar-ia');
  if (!key) { st.textContent = 'Cole a chave de API antes de testar.'; st.className = 'config-status erro'; st.style.display = 'block'; return; }
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = 'Testando...';
  st.textContent = '⏳ Testando conexão...'; st.className = 'config-status teste'; st.style.display = 'block';
  try {
    await testarProvedor(pid, key, modelo);
    st.textContent = '✓ Conexão OK — provedor pronto.'; st.className = 'config-status ok';
  } catch (e) {
    st.textContent = `✗ Erro: ${e.message}`; st.className = 'config-status erro';
  } finally {
    btn.disabled = false; btn.textContent = orig;
  }
}

async function testarProvedor(pid, key, modelo) {
  let res;
  if (pid === 'gemini') {
    res = await fetch(`${GEMINI_BASE}/${modelo || 'gemini-2.5-flash'}:generateContent`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'Responda apenas: OK' }] }] }),
    });
  } else if (pid === 'anthropic') {
    res = await fetch(ANTHROPIC_BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': ANTHROPIC_VER, 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: modelo || 'claude-opus-4-8', max_tokens: 16, messages: [{ role: 'user', content: 'Responda apenas: OK' }] }),
    });
  } else {
    res = await fetch(OPENAI_BASE, {
      method: 'POST', headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelo || 'gpt-4o', input: 'Responda apenas: OK', max_output_tokens: 64 }),
    });
  }
  const j = await res.json().catch(() => null);
  if (!res.ok) throw new Error(j?.error?.message || `HTTP ${res.status}`);
}

async function abrirConfiguracoes() {
  const c = app.config || {};
  document.getElementById('config-provedor').value = c.provedor || 'gemini';
  document.getElementById('config-api-key').value = c.apiKey || '';
  onProvedorChange();
  popularSelectModelos(c.modelo);
  document.getElementById('config-status-ia').style.display = 'none';
  document.getElementById('modelos-status').style.display = 'none';
  document.getElementById('modal-configuracoes').style.display = 'flex';
  if (c.apiKey) carregarModelosDisponiveis();

  const ta = document.getElementById('config-instrucoes');
  const st = document.getElementById('instrucoes-status');
  st.textContent = 'Carregando…';
  try { await carregarInstrucoes(); st.textContent = ''; }
  catch (e) { st.textContent = `Não foi possível ler do Firebase: ${e.message}`; }
  ta.value = app.instrucoes || '';
}

// ============================================================
//  UTILITÁRIOS
// ============================================================
async function mapLimit(items, limit, fn) {
  let idx = 0;
  const worker = async () => {
    while (idx < items.length) {
      const i = idx++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function mostrarToast(msg, tipo = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `toast ${tipo}`;
  t.style.display = 'block';
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => { t.style.display = 'none'; }, 4500);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
