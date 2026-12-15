// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
/* ============================================================
 *  MÓDULO: VETOS DO CONGRESSO NACIONAL
 *  - Lista os vetos em tramitação a partir do "Relatório Resumo de
 *    Vetos" oficial (PDF), reproduzindo as colunas e as cores
 *    (verde/azul) das linhas.
 *  - Ao abrir um veto, busca a página de detalhe, extrai os
 *    dispositivos vetados e gera, com IA, um resumo de cada um.
 *  - Busca geral em todo o conteúdo (metadados + textos + resumos).
 *  - Resumos compartilhados com a equipe via Firebase.
 * ============================================================ */

// ---------- Endpoints e constantes ----------
const FIREBASE_URL   = 'https://plenario-podemos-default-rtdb.firebaseio.com';
const PDF_VETOS_URL  = 'https://legis.senado.leg.br/siscon/api/portalcn/pdfVetosEmTramitacao';
const CODETABS       = 'https://api.codetabs.com/v1/proxy?quest=';
const ANTHROPIC_VER  = '2023-06-01';
const CACHE_TTL_MS   = 6 * 60 * 60 * 1000;   // re-baixa o PDF se o cache tiver +6h
const THROTTLE_MS    = 350;                  // intervalo entre downloads de detalhe
const CHUNK_DISP     = 15;                   // dispositivos por chamada de IA (parcela vetos grandes)
const PAUTAS_PATH    = 'congresso_pautas';       // pautas de Sessão Conjunta importadas (vetos + PLNs)
const PAUTAS_META    = 'congresso_pautas_meta';  // índice leve p/ a sidebar (sem baixar as pautas inteiras)
const PAUTA_BASE_URL = 'https://www.congressonacional.leg.br/sessoes/agenda-do-congresso-nacional/-/pauta/';
const AGENDA_URL     = 'https://www.congressonacional.leg.br/sessoes/agenda-do-congresso-nacional';
// Endpoint AJAX (Liferay) que devolve as sessões do mês; recebe ...&<NS>d=YYYY-MM-DD
const AGENDA_RESOURCE = AGENDA_URL + '?p_p_id=pautasessao_WAR_atividadeportlet&p_p_lifecycle=2&p_p_state=normal&p_p_mode=view&p_p_resource_id=agendaCongresso&p_p_cacheability=cacheLevelPage&p_p_col_id=column-1&p_p_col_count=1';
const AGENDA_NS      = '_pautasessao_WAR_atividadeportlet_';

// Faixas de x (em coordenadas do PDF, página com 595pt de largura) que
// delimitam cada coluna da tabela do relatório.
const COL = { materia: 84, assunto: 162, sobresta: 396, data: 452, qtd: 512 };

// Cores-alvo das linhas no PDF (RGB 0-255).
const COR_VERDE = [188, 255, 155];
const COR_AZUL  = [153, 204, 255];

// ---------- Metadados dos provedores de IA (compartilhado com os demais painéis) ----------
const PROVEDORES_META = {
  gemini: {
    label: 'Google Gemini',
    placeholderChave: 'AIzaSy... ou AQ....',
    hintChave: 'Obtenha em aistudio.google.com → Get API key',
    regexChave: /^[\w.-]{20,}$/,
    modelosFallback: [
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro',   displayName: 'Gemini 2.5 Pro' },
    ],
    async listar(key) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=50`, { headers: { 'x-goog-api-key': key } });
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
      const prefs = ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o4'];
      const ids = (j.data || []).map(m => m.id).filter(id => prefs.some(p => id.startsWith(p)));
      return ids.length ? ids.map(id => ({ id, displayName: id })) : this.modelosFallback;
    },
  },
  anthropic: {
    label: 'Anthropic (Claude)',
    placeholderChave: 'sk-ant-...',
    hintChave: 'Obtenha em console.anthropic.com → Settings → API Keys',
    regexChave: /^sk-ant-[\w-]{20,}$/,
    modelosFallback: [
      { id: 'claude-opus-4-8',           displayName: 'Claude Opus 4.8' },
      { id: 'claude-opus-4-7',           displayName: 'Claude Opus 4.7' },
      { id: 'claude-sonnet-4-6',         displayName: 'Claude Sonnet 4.6' },
      { id: 'claude-haiku-4-5-20251001', displayName: 'Claude Haiku 4.5' },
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

// ---------- Estado ----------
const app = {
  config: null,        // { provedor, apiKey, modelo }
  vetos: [],           // ver shape em construirVeto()
  busca: '',
  baixandoTodos: false,
  editando: null,      // { key, codigo, salvando, dirty, debounce, snapshot }
  ultimoSync: null,    // ISO da última gravação no Firebase
  perfis: [],          // [{ id, nome, texto, criadoPor, criadoEm, atualizadoEm }] — Firebase compartilhado
  perfilPadraoId: null,// id do perfil de prompt aplicado por padrão (compartilhado pela equipe)
  deputados: [],       // [{ id, nome, uf, partido, idCamara }] — bancada do partido (compartilhada com Comissões)
  sessoes: [],         // [{ id, nome, criadoEm, criadoPor, atualizadoEm, total, comResumo }] (metadados)
  sessaoAtiva: null,   // { id, nome } quando uma sessão salva está carregada (null = lista ao vivo)
  toastTimer: null,
  buscaTimer: null,
  saveTimer: null,
  sessaoSaveTimer: null,
  selecionados: new Set(),   // chaves de vetos marcados para exportar (vazio = exporta os visíveis)
};

let _abort = new AbortController();
let _iaInFlight = 0;                              // chamadas de IA em voo
let _gerarTodos = { rodando: false, cancelar: false };
function isAbort(e) { return e?.name === 'AbortError' || /aborted/i.test(e?.message || ''); }

// Renova o AbortController no início de uma nova operação, se o anterior foi
// abortado pelo "Parar". Chamar apenas em entry points disparados pelo usuário.
function resetAbort() {
  if (_abort.signal.aborted) _abort = new AbortController();
}

// ============================================================
//  BOOT
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('libs/pdf.worker.min.js');

  await carregarConfig();
  wireEventos();
  carregarBibliotecaPerfis().catch(e => console.warn('Perfis indisponíveis:', e.message));
  carregarSessoes().then(renderSidebar).catch(e => console.warn('Sessões indisponíveis:', e.message));
  carregarDeputados().catch(e => console.warn('Bancada indisponível:', e.message));

  // Render imediato a partir do cache local (se houver) e refresh em segundo plano.
  const cache = await carregarCacheLocal();
  if (cache?.vetos?.length) {
    app.vetos = cache.vetos;
    await mesclarResumosFirebase();
    renderLista();
    marcarSyncInicial();
    const velho = !cache.atualizadoEm || (Date.now() - new Date(cache.atualizadoEm).getTime() > CACHE_TTL_MS);
    if (velho) carregarListaVetos(false);
  } else {
    carregarListaVetos(false);
  }
});

function wireEventos() {
  document.getElementById('btn-voltar-home').addEventListener('click', () => {
    chrome.tabs.update({ url: chrome.runtime.getURL('panel.html') });
  });
  document.getElementById('btn-atualizar').addEventListener('click', () => carregarListaVetos(true));
  document.getElementById('btn-baixar-todos').addEventListener('click', toggleBaixarTodos);
  document.getElementById('btn-gerar-todos').addEventListener('click', toggleGerarTodos);
  document.getElementById('btn-parar').addEventListener('click', pararTudo);
  document.getElementById('btn-configuracoes').addEventListener('click', abrirConfig);

  document.querySelectorAll('[data-fecha]').forEach(b =>
    b.addEventListener('click', () => { document.getElementById(b.dataset.fecha).style.display = 'none'; }));

  // Config
  document.getElementById('config-provedor').addEventListener('change', onProvedorChange);
  document.getElementById('btn-carregar-modelos').addEventListener('click', carregarModelos);
  document.getElementById('btn-testar-conexao').addEventListener('click', testarConexao);
  document.getElementById('btn-salvar-config').addEventListener('click', salvarConfig);
  document.getElementById('btn-toggle-key').addEventListener('click', () => {
    const i = document.getElementById('config-api-key');
    i.type = i.type === 'password' ? 'text' : 'password';
  });

  // Perfis de prompt
  document.getElementById('perfil-select').addEventListener('change', refletirSelecaoPerfil);
  document.getElementById('btn-perfil-salvar').addEventListener('click', salvarPerfilNovo);
  document.getElementById('btn-perfil-atualizar').addEventListener('click', atualizarPerfil);
  document.getElementById('btn-perfil-excluir').addEventListener('click', excluirPerfil);
  document.getElementById('perfil-padrao').addEventListener('change', onPerfilPadraoToggle);

  // Sessões + exportação
  document.getElementById('btn-sessao-vivo').addEventListener('click', voltarAoVivo);
  document.getElementById('btn-importar-pauta').addEventListener('click', abrirModalImportar);
  document.getElementById('btn-importar-url').addEventListener('click', () => importarPauta(document.getElementById('import-url').value.trim()));
  document.getElementById('import-data').addEventListener('change', e => listarSessoesPorData(e.target.value));
  document.getElementById('btn-exportar-docx').addEventListener('click', exportarDocx);
  document.getElementById('btn-apelidos').addEventListener('click', copiarApelidos);
  document.getElementById('btn-exportar-pdf').addEventListener('click', exportarPdf);

  // Busca
  const busca = document.getElementById('cn-busca');
  busca.addEventListener('input', () => {
    clearTimeout(app.buscaTimer);
    app.buscaTimer = setTimeout(() => onBusca(busca.value), 180);
  });
  document.getElementById('cn-busca-clear').addEventListener('click', () => {
    busca.value = ''; onBusca('');
  });
}

// ============================================================
//  LISTA — download e parse do PDF oficial
// ============================================================
async function carregarListaVetos(forcar) {
  // Trava de segurança: com uma pauta aberta, atualizar a lista substituiria os
  // vetos da pauta pelos vetos AO VIVO — e qualquer resumo gerado em seguida
  // seria gravado na pauta (vazamento). Exige voltar aos vetos ao vivo antes.
  if (app.sessaoAtiva) {
    mostrarToast('Você está em uma pauta. Clique em "↺ Voltar aos vetos ao vivo" antes de atualizar a lista.', 'aviso');
    return;
  }
  const empty = document.getElementById('cn-empty');
  if (empty) empty.innerHTML = '<span class="cn-spinner"></span> Baixando o relatório de vetos do Congresso Nacional…';
  try {
    const buf = await baixarArrayBuffer(PDF_VETOS_URL);
    const novos = await parsePdfVetos(buf);
    if (!novos.length) throw new Error('Nenhum veto reconhecido no relatório.');

    // Preserva o que já tínhamos (detalhes/resumos) ao reprocessar o PDF.
    const antigos = new Map(app.vetos.map(v => [v.key, v]));
    app.vetos = novos.map(n => {
      const prev = antigos.get(n.key);
      return prev ? { ...n, ementa: prev.ementa, dispositivos: prev.dispositivos,
                      detalheCarregado: prev.detalheCarregado, aberto: prev.aberto } : n;
    });

    await mesclarResumosFirebase();
    renderLista();
    marcarSyncInicial();
    salvarCacheLocal();
  } catch (e) {
    console.error('[congresso] carregarListaVetos', e);
    if (!app.vetos.length) {
      const lista = document.getElementById('cn-lista');
      lista.innerHTML = `<div class="cn-empty">Não foi possível carregar os vetos.<br><small>${escapeHtml(e.message)}</small><br><br>
        <button id="cn-retry" class="btn btn-outline btn-sm">Tentar de novo</button></div>`;
      document.getElementById('cn-retry')?.addEventListener('click', () => carregarListaVetos(true));
    } else {
      mostrarToast('Falha ao atualizar a lista: ' + e.message, 'erro');
    }
  }
}

/**
 * Lê o PDF do relatório e devolve a lista de vetos com colunas + cor + link.
 * - colunas via posição x do texto; cor via amostragem do canvas renderizado;
 * - link de detalhe via anotações de hyperlink do próprio PDF.
 */
async function parsePdfVetos(arrayBuffer) {
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const registros = [];

  for (let pn = 1; pn <= pdf.numPages; pn++) {
    const page = await pdf.getPage(pn);
    const scale = 2;
    const viewport = page.getViewport({ scale });
    const W = Math.ceil(viewport.width), H = Math.ceil(viewport.height);

    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    await page.render({ canvasContext: ctx, viewport }).promise;
    const pixels = ctx.getImageData(0, 0, W, H).data;

    const tc = await page.getTextContent();
    const annots = (await page.getAnnotations()).filter(a =>
      /\/veto\/detalhe\/\d+/.test(a.url || a.unsafeUrl || ''));

    const itens = tc.items
      .filter(it => it.str && it.str.trim())
      .map(it => {
        const m = pdfjsLib.Util.transform(viewport.transform, it.transform);
        return { str: it.str.trim(), pdfx: it.transform[4], pdfy: it.transform[5], cy: m[5] };
      });

    // Âncoras: o pdf.js agrupa cada célula em um item, então a primeira
    // célula da linha vem como "VET 28/2026". Detecta esse padrão na coluna
    // do veto, de cima para baixo.
    const ancoras = itens
      .filter(it => /^VET\s+\d+\s*\/\s*\d{4}/.test(it.str) && it.pdfx < COL.materia)
      .sort((a, b) => b.pdfy - a.pdfy);

    for (let i = 0; i < ancoras.length; i++) {
      const yTopo = ancoras[i].pdfy;
      const yBase = i + 1 < ancoras.length ? ancoras[i + 1].pdfy : -Infinity;
      // Itens pertencentes a este registro (inclui linhas de "assunto" que quebram).
      const linha = itens.filter(it => it.pdfy <= yTopo + 4 && it.pdfy > yBase + 4);

      const cols = { veto: [], materia: [], assunto: [], sobresta: [], data: [], qtd: [] };
      for (const it of linha) cols[colDe(it.pdfx)].push(it);
      const txt = c => cols[c]
        .sort((a, b) => (b.pdfy - a.pdfy) || (a.pdfx - b.pdfx))
        .map(it => it.str).join(' ').replace(/\s+/g, ' ').trim();

      const vetoTxt = txt('veto');
      const m = vetoTxt.match(/(\d+)\s*\/\s*(\d{4})/);
      if (!m) continue;

      const sobrestaTxt = txt('sobresta');
      const dataTxt = (txt('data').match(/\d{2}\/\d{2}\/\d{4}/) || [''])[0];
      // Ignora as notas de rodapé do relatório ("* VET X/AAAA - N dispositivos já
      // apreciados."), que também começam com "VET" mas não têm coluna de sobrestamento/data.
      if (!/sim|n[ãa]o/i.test(sobrestaTxt) && !dataTxt) continue;

      const cor = corDaLinha(pixels, W, H, ancoras[i].cy);
      const link = acharLink(annots, yTopo);
      registros.push(construirVeto({
        numero: `${m[1]}/${m[2]}`, num: +m[1], ano: +m[2],
        materia: txt('materia'), assunto: txt('assunto'),
        sobresta: sobrestaTxt, data: dataTxt,
        qtdRaw: txt('qtd'), cor, detalheUrl: link,
      }));
    }
  }
  return registros;
}

function colDe(x) {
  if (x < COL.materia)  return 'veto';
  if (x < COL.assunto)  return 'materia';
  if (x < COL.sobresta) return 'assunto';
  if (x < COL.data)     return 'sobresta';
  if (x < COL.qtd)      return 'data';
  return 'qtd';
}

function corDaLinha(px, W, H, cy) {
  let verde = 0, azul = 0;
  const ys = [cy - 6, cy - 3, cy, cy + 3].map(y => Math.max(0, Math.min(H - 1, Math.round(y))));
  for (const y of ys) {
    for (let k = 0; k < 40; k++) {
      const x = Math.round(W * (0.05 + 0.9 * k / 39));
      const o = (y * W + x) * 4;
      const dg = (px[o] - COR_VERDE[0]) ** 2 + (px[o + 1] - COR_VERDE[1]) ** 2 + (px[o + 2] - COR_VERDE[2]) ** 2;
      const da = (px[o] - COR_AZUL[0])  ** 2 + (px[o + 1] - COR_AZUL[1])  ** 2 + (px[o + 2] - COR_AZUL[2])  ** 2;
      if (Math.min(dg, da) < 4900) { dg < da ? verde++ : azul++; }
    }
  }
  if (!verde && !azul) return '';
  return verde >= azul ? 'verde' : 'azul';
}

function acharLink(annots, y) {
  const a = annots.find(an => an.rect && an.rect[1] - 4 <= y && y <= an.rect[3] + 4);
  return a ? (a.url || a.unsafeUrl) : '';
}

function construirVeto(d) {
  const total = /total/i.test(d.qtdRaw);
  const qtdNum = total ? null : parseInt((d.qtdRaw.match(/\d+/) || [])[0], 10);
  return {
    key: `${d.num}-${d.ano}`,
    numero: d.numero, num: d.num, ano: d.ano,
    tipo: total ? 'Total' : 'Parcial',
    materia: d.materia,
    assunto: d.assunto || '(sem assunto)',
    sobresta: /sim/i.test(d.sobresta) ? 'Sim' : (/n[ãa]o/i.test(d.sobresta) ? 'Não' : ''),
    dataSobresta: d.data,
    qtdRaw: d.qtdRaw, qtdNum: Number.isFinite(qtdNum) ? qtdNum : null,
    cor: d.cor,
    detalheUrl: d.detalheUrl,
    ementa: '',
    dispositivos: [],          // [{ codigo, descricao, texto, situacao, resumo }]
    detalheCarregado: false,
    resumoMeta: null,          // { provedor, modelo, atualizadoEm, atualizadoPor }
    razoesPdfUrl: '',          // PDF "Razões do Veto" (Mensagem, autor Presidência da República)
    razoesTexto: '',           // texto extraído do PDF (transitório — não persistido)
    razoesGrupos: [],          // [{ codigos:[...], resumo }] — razões por grupo de dispositivos
    razoesProjeto: '',         // resumo único das razões (Veto Total)
    interessados: [],          // [{ id, nome, uf, posicao }] — deputados do partido com interesse no veto (posicao: 'derrubada' | 'manutencao' | '')
    aberto: false,
    resumindo: false,
    carregandoDetalhe: false,
  };
}

// ============================================================
//  DETALHE — página oficial de cada veto
// ============================================================
/**
 * O endereço da página do VETO. A pauta da sessão passou a trazer, em cada veto, o link da página de VOTAÇÃO
 * de um dispositivo — ".../veto/detalhe/18689/1" (pauta 607294, 09/12/2026) —, que não tem a tabela dos
 * dispositivos, nem a ementa, nem a Mensagem de veto. A página do veto é a mesma sem o último número.
 */
function urlDetalheVeto(url) {
  return String(url || '').replace(/(\/veto\/detalhe\/\d+)\/\d+(?=$|[?#])/, '$1');
}

async function carregarDetalhe(veto) {
  if (veto.detalheCarregado || veto.carregandoDetalhe) return;
  if (!veto.detalheUrl) throw new Error('Veto sem link de detalhe no relatório.');
  veto.detalheUrl = urlDetalheVeto(veto.detalheUrl);
  veto.carregandoDetalhe = true;
  try {
    const html = await fetchHtml(veto.detalheUrl);
    const { ementa, dispositivos, razoesPdfUrl } = parseDetalheHtml(html);
    // Página que não é a do veto (ou que mudou de forma): não marca como carregado — o card ficaria vazio
    // para sempre e o "Resumir todos" trataria o veto como pendente a cada clique.
    if (!dispositivos.length && !ementa && !razoesPdfUrl) throw new Error('A página do veto veio sem os dispositivos, a ementa e a Mensagem de veto.');
    // Preserva resumos já existentes ao recarregar os textos.
    const resumosPrev = new Map(veto.dispositivos.map(d => [d.codigo, d.resumo]));
    veto.dispositivos = dispositivos.map(d => ({ ...d, resumo: resumosPrev.get(d.codigo) || '' }));
    veto.ementa = ementa || veto.ementa;
    if (razoesPdfUrl) veto.razoesPdfUrl = razoesPdfUrl;
    veto.detalheCarregado = true;
    // Aplica resumos do Firebase que aguardavam o carregamento dos dispositivos.
    if (veto._resumosPendentes) {
      veto.dispositivos.forEach(d => {
        const r = veto._resumosPendentes[d.codigo.replace(/\./g, '_')];
        if (r && !d.resumo) d.resumo = r;
      });
      delete veto._resumosPendentes;
    }
  } finally {
    veto.carregandoDetalhe = false;
  }
}

function parseDetalheHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const dispositivos = [];

  const linhas = doc.querySelectorAll('table.cn-detalhe-veto--partes-vetadas tbody tr');
  linhas.forEach(tr => {
    const tds = tr.querySelectorAll('td');
    if (!tds.length) return;
    const td0 = tds[0];
    const texto = (td0.querySelector('p')?.textContent || '').replace(/\s+/g, ' ').trim();
    // "code - descrição" = texto direto da célula, sem os <a> e o <p>.
    const clone = td0.cloneNode(true);
    clone.querySelectorAll('a, p').forEach(n => n.remove());
    const cab = clone.textContent.replace(/\s+/g, ' ').trim();
    const mCod = cab.match(/(\d{1,3}\.\d{2}\.\d{3})/);
    if (!mCod) return;
    const codigo = mCod[1];
    const descricao = cab.replace(codigo, '').replace(/^\s*[-–]\s*/, '').trim();
    const situacao = (tds[1]?.textContent || '').replace(/\s+/g, ' ').trim();
    dispositivos.push({ codigo, descricao, texto, situacao, resumo: '' });
  });

  // Ementa: o portal expõe a ementa completa do projeto na meta sf_ementa.
  let ementa = (doc.querySelector('meta[name="sf_ementa"]')?.getAttribute('content') || '').replace(/\s+/g, ' ').trim();
  if (!ementa) {
    doc.querySelectorAll('dt').forEach(dt => {
      if (!ementa && /ementa/i.test(dt.textContent)) {
        const dd = dt.nextElementSibling;
        if (dd) ementa = dd.textContent.replace(/\s+/g, ' ').trim();
      }
    });
  }

  // PDF "Razões do Veto": é o documento sdleg-getter da aba Documentos cujo
  // autor é a Presidência da República (o próprio veto/Mensagem). O outro
  // documento costuma ser o "Calendário de tramitação" (autor Congresso).
  let razoesPdfUrl = '';
  const links = [...doc.querySelectorAll('a[href*="sdleg-getter/documento"]')];
  for (const a of links) {
    // Sobe até o "card" do documento (o ancestral que contém o campo "Autor").
    let ctx = '', el = a.parentElement;
    for (let k = 0; k < 6 && el; k++, el = el.parentElement) {
      ctx = el.textContent || '';
      if (/Autor/i.test(ctx)) break;
    }
    if (/Presid[êe]ncia da Rep[úu]blica/i.test(ctx)) { razoesPdfUrl = a.href; break; }
  }
  if (!razoesPdfUrl && links.length) razoesPdfUrl = links[0].href;  // fallback: 1º documento

  return { ementa, dispositivos, razoesPdfUrl };
}

async function fetchHtml(url) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: _abort.signal });
    if (r.ok) return await r.text();
  } catch (e) { if (isAbort(e)) throw e; }
  // Fallback via proxy CORS (apenas HTML).
  const r = await fetch(CODETABS + encodeURIComponent(url), { signal: _abort.signal });
  if (!r.ok) throw new Error(`Não foi possível acessar a página de detalhe (HTTP ${r.status}).`);
  return await r.text();
}

async function baixarArrayBuffer(url) {
  const r = await fetch(url, { redirect: 'follow', signal: _abort.signal });
  if (!r.ok) throw new Error(`HTTP ${r.status} ao baixar o relatório.`);
  return await r.arrayBuffer();
}

// ============================================================
//  IA — resumo de cada dispositivo
// ============================================================
/**
 * Resume os dispositivos de um veto em LOTES (CHUNK_DISP por chamada), para
 * não estourar o LLM em vetos grandes (ex.: 340 dispositivos). Persiste a cada
 * lote, então uma interrupção/recarga não perde o progresso.
 * @param {object} opts.apenasFaltantes  só resume dispositivos ainda sem resumo
 *   (retomada de onde parou). false = regera todos.
 * @returns {boolean} true se, ao final, todos os dispositivos têm resumo.
 */
/** Os textos que a IA escreveu para o veto, numa string (muda quando algum muda). */
function textosDoVeto(v) {
  return [v.resumoProjeto, v.razoesProjeto, ...(v.razoesGrupos || []).map(g => g && g.resumo), ...(v.dispositivos || []).map(d => d.resumo)]
    .filter(Boolean).join('\n');
}

/** Resume o veto e, se algum texto mudou (ou ainda não foi conferido), confere e verifica. */
async function resumirVeto(veto, opcoes = {}) {
  const antes = textosDoVeto(veto);
  const r = await resumirVetoPartes(veto, opcoes);
  const depois = textosDoVeto(veto);
  if (depois && !_abort.signal.aborted && (depois !== antes || !veto.verificacaoIA)) {
    try { await conferirEVerificarVeto(veto, opcoes); } catch (e) { if (!isAbort(e)) console.warn('Conferência do veto falhou:', e.message); }
  }
  return r;
}

/** (b) conferência sem IA + (e) verificação por IA dos textos do veto, contra as fontes que a IA recebeu. */
async function conferirEVerificarVeto(veto, { render = true } = {}) {
  try { await garantirRazoesTexto(veto); } catch (e) { if (isAbort(e)) throw e; }
  const ctxProj = `${veto.materia || ''}\n${veto.assunto || ''}\n${veto.ementa || ''}`;
  const descricoes = (veto.dispositivos || []).map(d => `${d.codigo} ${d.descricao || ''}`).join('\n');
  const refs = [];
  if (veto.resumoProjeto) refs.push(...conferirTextoCN(veto.resumoProjeto, ctxProj, 20).map(x => `Resumo do Projeto: ${x}`));
  const razoes = [veto.razoesProjeto, ...(veto.razoesGrupos || []).map(g => g && g.resumo)].filter(Boolean).join('\n');
  if (razoes && veto.razoesTexto) refs.push(...conferirTextoCN(razoes, `${veto.razoesTexto}\n${descricoes}\n${ctxProj}`).map(x => `Razões: ${x}`));
  for (const d of veto.dispositivos || []) {
    if (!d.resumo) continue;
    refs.push(...conferirTextoCN(d.resumo, `${d.descricao || ''}\n${d.texto || ''}\n${veto.materia || ''}\n${veto.assunto || ''}`, 20).map(x => `Dispositivo ${d.codigo}: ${x}`));
  }
  veto.refsSuspeitas = refs;
  delete veto.verificacaoIA;
  await persistirResumo(veto);
  if (render && !app.editando) renderLista();

  // Verificação por IA, em lotes: (1) resumo do projeto + razões, contra ementa e Mensagem de veto;
  // (2) resumos dos dispositivos, 40 por chamada, contra o texto vetado de cada um.
  const instantaneo = textosDoVeto(veto);
  const lotes = [];
  const saidasPR = [];
  if (veto.resumoProjeto) saidasPR.push({ onde: 'Resumo do Projeto', texto: veto.resumoProjeto });
  if (veto.razoesProjeto) saidasPR.push({ onde: 'Razões do veto', texto: veto.razoesProjeto });
  (veto.razoesGrupos || []).forEach(g => { if (g && g.resumo) saidasPR.push({ onde: `Razões (${(g.codigos || []).join(', ')})`, texto: g.resumo }); });
  if (saidasPR.length) lotes.push({
    fonteTexto: `Matéria: ${veto.materia || ''}\nAssunto: ${veto.assunto || ''}\nEmenta: ${veto.ementa || '(não disponível)'}\n\nDispositivos vetados:\n${descricoes}\n\nMensagem de veto (razões):\n${(veto.razoesTexto || '(não lida)').slice(0, 60000)}`,
    saidas: saidasPR,
  });
  const comResumo = (veto.dispositivos || []).filter(d => d.resumo);
  for (const grupo of chunk(comResumo, 40)) lotes.push({
    fonteTexto: `Matéria: ${veto.materia || ''} (${veto.assunto || ''})\n\n` + grupo.map(d => `• ${d.codigo} — ${d.descricao || ''}\n  Texto vetado: "${String(d.texto || d.descricao || '').slice(0, 1500)}"`).join('\n\n'),
    saidas: grupo.map(d => ({ onde: `Dispositivo ${d.codigo}`, texto: d.resumo })),
  });
  const itens = []; let modelo = '', falhou = '';
  veto._verificando = true; if (render && !app.editando) renderLista();
  try {
    for (const l of lotes) {
      const v = await verificarComIA({ ...l, pdfBuffers: [] });
      if (!v) return;   // "Parar tudo"
      modelo = v.modelo;
      if (v.falhou) { falhou = v.falhou; break; }
      itens.push(...(v.itens || []));
    }
  } finally { veto._verificando = false; if (render && !app.editando) renderLista(); }
  if (textosDoVeto(veto) !== instantaneo) return;   // regerado/editado durante a verificação: o resultado é de outro texto
  veto.verificacaoIA = falhou ? { modelo, em: new Date().toISOString(), falhou } : { modelo, em: new Date().toISOString(), itens: itens.slice(0, 20) };
  await persistirResumo(veto);
  if (render && !app.editando) renderLista();
}

async function resumirVetoPartes(veto, { silencioso = false, render = true, apenasFaltantes = true } = {}) {
  if (!app.config?.apiKey) {
    if (!silencioso) mostrarToast('Configure a chave de API em ⚙ Configurações.', 'aviso');
    return false;
  }
  resetAbort();
  if (!veto.detalheCarregado) await carregarDetalhe(veto);

  // Junto com os resumos: resumo do projeto (sintético) + razões do veto.
  await resumirProjeto(veto, { silencioso: true, render, force: !apenasFaltantes });
  await resumirRazoes(veto, { silencioso: true, render, force: !apenasFaltantes });

  if (!veto.dispositivos.length) {
    if (!silencioso) mostrarToast('Este veto não tem dispositivos para resumir.', 'aviso');
    return (veto.resumoProjeto || veto.razoesProjeto) ? true : false;
  }

  const alvo = apenasFaltantes ? veto.dispositivos.filter(d => !d.resumo) : veto.dispositivos.slice();
  if (!alvo.length) { if (!silencioso) mostrarToast('Este veto já está resumido.', 'sucesso'); return true; }
  const lotes = chunk(alvo, CHUNK_DISP);

  veto.resumindo = true;
  veto._progresso = { feito: 0, total: alvo.length };
  iaInc();
  if (render && !app.editando) renderLista();

  let feitos = 0, interrompido = false, erroMsg = '';
  try {
    for (let li = 0; li < lotes.length; li++) {
      if (_abort.signal.aborted) { interrompido = true; break; }
      const lote = lotes[li];
      let mapa;
      try {
        const texto = await chamarIAtexto({ ...app.config, prompt: promptResumo(veto, lote) });
        mapa = extrairJson(texto);
      } catch (e) {
        if (isAbort(e)) { interrompido = true; break; }
        erroMsg = e.message; break;  // falha de rede/API: para e deixa o restante para retomada
      }
      let aplicadosLote = 0;
      lote.forEach(d => {
        const r = mapa[d.codigo] || mapa[d.codigo.replace(/^0+/, '')];
        if (r) { d.resumo = String(r).trim(); aplicadosLote++; feitos++; }
      });
      veto.resumoMeta = { provedor: app.config.provedor, modelo: app.config.modelo, atualizadoEm: new Date().toISOString() };
      veto._progresso = { feito: feitos, total: alvo.length };
      await persistirResumo(veto);              // persistência incremental (resiste a interrupção)
      if (render && !app.editando) renderLista();
      if (aplicadosLote === 0) { erroMsg = 'a IA não retornou resumos reconhecíveis neste lote'; break; }
    }
  } finally {
    veto.resumindo = false;
    veto._progresso = null;
    iaDec();
    if (render && !app.editando) renderLista();
  }

  const faltam = veto.dispositivos.filter(d => !d.resumo).length;
  if (!silencioso) {
    if (faltam === 0) mostrarToast(`✓ VET ${veto.numero}: ${feitos} dispositivo(s) resumido(s)`, 'sucesso');
    else if (interrompido) mostrarToast(`Interrompido em VET ${veto.numero}: ${feitos} feito(s), ${faltam} restante(s). Use "Continuar" para retomar.`, 'aviso');
    else mostrarToast(`⚠ VET ${veto.numero}: ${feitos} feito(s), ${faltam} restante(s)${erroMsg ? ' — ' + erroMsg : ''}. Use "Continuar" para retomar.`, 'aviso');
  }
  return faltam === 0;
}

/** Salva o resumo no Firebase (com marcador de sync) e no cache local.
 *  Retorna true se a gravação no Firebase foi bem-sucedida. */
async function persistirResumo(veto) {
  // Defesa contra contaminação da pauta: com sessão ativa, só grava na pauta os
  // vetos que pertencem a ela; um veto fora da pauta (ex.: da lista ao vivo) não
  // é escrito no Firebase, apenas no cache local.
  if (app.sessaoAtiva && app.sessaoAtiva.vetoKeys && !app.sessaoAtiva.vetoKeys.has(veto.key)) {
    console.warn(`[congresso] veto ${veto.key} não pertence à pauta — não será gravado na sessão.`);
    salvarCacheLocal();
    return false;
  }
  atualizarStatusSync('sincronizando');
  let ok = false;
  try {
    if (app.sessaoAtiva) await fbSalvarVetoSessao(app.sessaoAtiva.id, veto);
    else await fbSalvarResumo(veto);
    atualizarStatusSync('ok');
    ok = true;
  } catch (e) {
    console.warn('Firebase resumo falhou:', e.message);
    atualizarStatusSync('offline');
  }
  salvarCacheLocal();
  return ok;
}

// ---------- Controle de IA em voo / botão Parar ----------
function iaInc() { _iaInFlight++; atualizarBotaoParar(); }
function iaDec() { _iaInFlight = Math.max(0, _iaInFlight - 1); atualizarBotaoParar(); }

function atualizarBotaoParar() {
  const b = document.getElementById('btn-parar');
  if (!b) return;
  const ativo = _iaInFlight > 0 || app.baixandoTodos || _gerarTodos.rodando;
  b.style.display = ativo ? 'inline-flex' : 'none';
}

// ---------- Marcador de sincronização com o Firebase ----------
function atualizarStatusSync(estado) {
  const el = document.getElementById('cn-sync');
  if (!el) return;
  el.style.display = 'inline-flex';
  el.className = 'cn-sync';
  if (estado === 'sincronizando') {
    el.classList.add('sincronizando');
    el.textContent = '⟳ Salvando no Firebase…';
  } else if (estado === 'offline') {
    el.classList.add('offline');
    el.textContent = '○ Offline — salvo localmente';
  } else { // ok
    app.ultimoSync = new Date().toISOString();
    el.classList.add('ok');
    const hora = new Date(app.ultimoSync).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    el.textContent = `● Firebase · salvo às ${hora}`;
  }
}

/** Mostra, no boot, o horário do último resumo salvo pela equipe (se houver). */
function marcarSyncInicial() {
  const datas = app.vetos.map(v => v.resumoMeta?.atualizadoEm).filter(Boolean).sort();
  if (!datas.length) return;
  const el = document.getElementById('cn-sync');
  if (!el) return;
  app.ultimoSync = datas[datas.length - 1];
  el.style.display = 'inline-flex';
  el.className = 'cn-sync ok';
  const d = new Date(app.ultimoSync);
  el.textContent = `● Firebase · equipe · ${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

// ---------- Gerar resumos de TODOS os vetos ----------
function toggleGerarTodos() {
  if (_gerarTodos.rodando) { pararTudo(); return; }
  gerarTodosResumos();
}

async function gerarTodosResumos() {
  if (!app.config?.apiKey) { mostrarToast('Configure a chave de API em ⚙ Configurações.', 'aviso'); return; }
  resetAbort();
  const vetosPend = app.vetos.filter(v =>
    v.detalheUrl && !(v.detalheCarregado && v.dispositivos.length && v.dispositivos.every(d => d.resumo)));
  // Pauta de sessão: os PLNs/MPVs entram também (antes só os vetos — numa pauta só de PLNs, o botão dizia
  // que não havia nada a resumir). Sem o parecer localizado, o PLN fica de fora (análise à mão).
  const plnsSessao = app.sessaoAtiva ? (app.sessaoAtiva.plns || []) : [];
  const plnsPend = plnsSessao.filter(p => !p.analise && p.parecerUrl);
  const semParecer = plnsSessao.filter(p => !p.analise && !p.parecerUrl).length;
  const avisoSemParecer = semParecer ? ` · ${semParecer} ${rotuloItensCN(plnsSessao)} sem parecer localizado (análise à mão)` : '';
  const pendentes = [...vetosPend.map(v => ({ veto: v })), ...plnsPend.map(p => ({ pln: p }))];
  if (!pendentes.length) {
    mostrarToast((app.sessaoAtiva ? 'Nada a resumir: os vetos e os PLNs/MPVs da pauta já têm resumo ou análise' : 'Todos os vetos já estão resumidos') + avisoSemParecer + '.',
      semParecer ? 'aviso' : 'sucesso');
    return;
  }

  _gerarTodos = { rodando: true, cancelar: false };
  setBtnGerar(true); atualizarBotaoParar();
  const wrap = document.getElementById('cn-progress-wrap');
  const bar = document.getElementById('cn-progress-bar');
  const label = document.getElementById('cn-progress-label');
  wrap.style.display = 'block';

  let ok = 0, falhas = 0;
  for (let i = 0; i < pendentes.length; i++) {
    if (_gerarTodos.cancelar) break;
    const { veto: v, pln: p } = pendentes[i];
    label.textContent = `Resumindo com IA… ${i + 1}/${pendentes.length} (${v ? 'VET ' + v.numero : p.sigla + ' ' + p.numero})` + (falhas ? ` · ${falhas} falha(s)` : '');
    try {
      const r = v ? await resumirVeto(v, { silencioso: true, render: false }) : await resumirPLN(p, { silencioso: true });
      r ? ok++ : falhas++;
    } catch (e) { if (isAbort(e)) break; falhas++; }
    bar.style.width = `${Math.round(((i + 1) / pendentes.length) * 100)}%`;
    if (!app.editando) renderLista();
    // .catch: o sleep rejeita se "Parar" for clicado durante o throttle;
    // o cancelamento é tratado pela checagem de _gerarTodos.cancelar no topo do loop
    if (i < pendentes.length - 1 && !_gerarTodos.cancelar) await sleep(THROTTLE_MS).catch(() => {});
  }

  _gerarTodos = { rodando: false, cancelar: false };
  setBtnGerar(false); atualizarBotaoParar();
  wrap.style.display = 'none';
  if (!app.editando) renderLista();
  mostrarToast(`✓ Resumos gerados (${ok})${falhas ? ` · ${falhas} falha(s)` : ''}${avisoSemParecer}`, falhas || semParecer ? 'aviso' : 'sucesso');
}

function setBtnGerar(rodando) {
  const b = document.getElementById('btn-gerar-todos');
  if (!b) return;
  b.innerHTML = rodando
    ? '<span class="cn-spinner"></span> Resumindo…'
    : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l1.9 5.8L20 9l-4.9 3.6L17 18l-5-3.5L7 18l1.9-5.4L4 9l6.1-.2z"/></svg> Resumir todos';
}

// Regra comum dos prompts do módulo (mesmo princípio da nota do Plenário): só o que a fonte diz.
const REGRA_FONTE_CN = 'Use SOMENTE as informações fornecidas. Não acrescente fatos, exemplos, órgãos, tributos, programas, siglas, valores, públicos ou efeitos que a fonte não traga — nem para explicar ou contextualizar; se a fonte não disser algo, não o diga.';

function promptResumo(veto, dispositivos = veto.dispositivos) {
  const lista = dispositivos.map(d =>
    `• Código ${d.codigo} — Dispositivo: ${d.descricao}\n  Texto vetado: "${(d.texto || d.descricao).slice(0, 1200)}"`
  ).join('\n\n');

  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

Abaixo estão dispositivos vetados do ${veto.tipo === 'Total' ? 'Veto Total' : 'Veto Parcial'} nº ${veto.numero}, referente à matéria ${veto.materia} (${veto.assunto}).

Para CADA dispositivo listado, escreva um resumo curto (1 a 2 frases), em português claro e objetivo, explicando o que o dispositivo vetado estabelecia — ou seja, o que deixa de valer com o veto. Use verbos normativos (estabelece, veda, autoriza, isenta, cria, altera...). Não recomende voto, não opine e não invente nada além do texto fornecido. ${REGRA_FONTE_CN} Um inciso ou parágrafo isolado muitas vezes não diz a que órgão, tributo ou programa se refere: nesse caso, descreva só o que o texto diz, sem completar com o nome que você supõe.

Responda EXCLUSIVAMENTE com um objeto JSON válido, sem cercas de código, no formato:
{"${dispositivos[0]?.codigo || '00.00.000'}": "resumo do dispositivo", ...}
Use exatamente os códigos abaixo como chaves e inclua TODOS eles.
${blocoPerfilPadrao()}
Dispositivos:
${lista}`;
}

/** Divide um array em lotes de tamanho n. */
function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/**
 * Gera o "Resumo do Projeto" (sintético) a partir da ementa/assunto.
 * Veto Total → resumo um pouco mais detalhado (3-4 linhas); demais → 1-2 linhas.
 */
async function resumirProjeto(veto, { silencioso = false, force = false, render = true } = {}) {
  if (!app.config?.apiKey) return false;
  if (veto.resumoProjeto && !force) return true;
  if (!veto.detalheCarregado) { try { await carregarDetalhe(veto); } catch (_) {} }

  // Sem ementa, o "resumo" seria escrito a partir do assunto (duas ou três palavras): é inventar. Fica em branco
  // para o analista escrever (✎).
  if (!String(veto.ementa || '').trim()) return false;
  veto.resumindoProjeto = true;
  iaInc();
  if (render && !app.editando) renderLista();
  try {
    const texto = await chamarIAtexto({ ...app.config, prompt: promptProjeto(veto) });
    let limpo = (texto || '').replace(/^["“]|["”]$/g, '').trim();
    if (!limpo) throw new Error('a IA não retornou o resumo do projeto');
    if (/\bSEM[_\s-]?INFORMA[ÇC][ÃA]O\b/i.test(limpo)) limpo = veto.ementa.trim();   // a ementa basta: vai ela, literal
    veto.resumoProjeto = limpo;
    veto.resumoMeta = { provedor: app.config.provedor, modelo: app.config.modelo, atualizadoEm: new Date().toISOString() };
    await persistirResumo(veto);
    return true;
  } catch (e) {
    if (isAbort(e)) return false;
    if (!silencioso) mostrarToast('Erro ao resumir o projeto: ' + e.message, 'erro');
    return false;
  } finally {
    veto.resumindoProjeto = false;
    iaDec();
    if (render && !app.editando) renderLista();
  }
}

function promptProjeto(veto) {
  const total = veto.tipo === 'Total';
  const tam = total ? '3 a 4 linhas' : '1 a 2 linhas';
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

Escreva um "Resumo do Projeto" MUITO sintético (até ${tam}), em português claro e direto, explicando o objetivo geral do projeto ${veto.materia} com base APENAS na ementa e no assunto abaixo. Foque no PROJETO como um todo (não nos dispositivos vetados). Não recomende voto e não opine. ${REGRA_FONTE_CN} A ementa costuma ser curta: se ela não disser a quem o projeto se destina ou o que muda na prática, NÃO deduza — escreva menos, mesmo que fique em uma frase. Se a ementa só cita dispositivos ("Altera o art. 5º da Lei nº…") sem dizer o conteúdo, responda apenas SEM_INFORMACAO.
Responda apenas com o texto do resumo, sem rótulos, sem aspas e sem listas.
${blocoPerfilPadrao()}
Assunto: ${veto.assunto || '(não informado)'}
Ementa: ${veto.ementa || '(ementa não disponível)'}`;
}

/** Instruções adicionais do perfil de prompt padrão da equipe (se houver). */
function instrucoesPerfilPadrao() {
  const p = (app.perfis || []).find(x => x.id === app.perfilPadraoId);
  return p?.texto || '';
}
function blocoPerfilPadrao() {
  const t = instrucoesPerfilPadrao();
  return t
    ? `\nINSTRUÇÕES ADICIONAIS DA EQUIPE (orientam a ênfase e o recorte, mas NÃO alteram o formato JSON nem as regras acima):\n${t}\n`
    : '';
}

// ---------- Conferência anti-alucinação (sem IA) ----------
// O mesmo padrão do módulo de Plenário (analise.js: validarReferencias + conferirCitacoes), com o que pesa
// aqui: VALORES EM R$ e códigos de AÇÃO orçamentária, que são o conteúdo das análises de PLN. Confere só o
// que é citável — lei, parlamentar, proposição, trecho entre aspas, sigla, valor, ação — contra o texto da
// fonte que a IA recebeu; palavras soltas não (no Plenário, 8 avisos falsos por nota).
const _cnPlano = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/([a-z])-\s+([a-z])/g, '$1$2').replace(/[^a-z0-9]+/g, ' ');
const _CN_TITULO_OU_LIGACAO = /^(deputad[oa]s?|dep|senador[a]?|sen|delegad[oa]|sargento|coronel|capit[aã]o|cabo|general|tenente|major|pastor[a]?|padre|professor[a]?|prof|dr[a]?|doutor[a]?|policial|bispo|de|da|do|dos|das|e)$/i;
const _CN_SIGLAS_SISTEMA = /^(PLN|PRN|PLP|PLV|PEC|PDL|MPV|VET|CMO|LOA|LDO|PPA|RICD|LRF|PRLP|PRLE)$/;
const _CN_ESCALA = { mil: 1e3, milhao: 1e6, milhoes: 1e6, bilhao: 1e9, bilhoes: 1e9, trilhao: 1e12, trilhoes: 1e12 };

/** Valores monetários da fonte (em reais): "13.186.131,00", "R$ 185,5 bilhões", "1.234.567". */
function cnValoresDaFonte(fonte) {
  const t = String(fonte || '');
  const vals = [];
  const num = s => +String(s).replace(/\./g, '').replace(',', '.');
  for (const m of t.matchAll(/(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+,\d+|\d{4,})\s*(mil\b|milh[õo]es|milh[ãa]o|bilh[õo]es|bilh[ãa]o|trilh[õo]es|trilh[ãa]o)?/gi)) {
    const esc = m[2] ? _CN_ESCALA[_cnPlano(m[2]).trim()] || 1 : 1;
    vals.push(num(m[1]) * esc);
  }
  return vals;
}

/** "R$ 185,5 bilhões" bate com algum valor da fonte arredondado na precisão citada? */
function cnValorNaFonte(txtNum, escala, valoresFonte) {
  const escN = escala ? (_CN_ESCALA[_cnPlano(escala).trim()] || 1) : 1;
  const v = +txtNum.replace(/\./g, '').replace(',', '.') * escN;
  const dec = (txtNum.split(',')[1] || '').length;
  const tol = escala ? 0.5 * escN / Math.pow(10, dec) + 1e-6 : 0.005;
  return valoresFonte.some(f => Math.abs(f - v) <= tol);
}

/** A sigla é a abreviação de um nome que a fonte traz por extenso? ("Conselho Nacional de Educação" → CNE) */
const _CN_LIGACAO = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'em', 'sobre', 'para', 'na', 'no', 'nas', 'nos']);
function cnSiglaPorExtenso(sigla, palavrasFonte) {
  const s = sigla.toLowerCase();
  for (let i = 0; i < palavrasFonte.length; i++) {
    if (palavrasFonte[i][0] !== s[0] || _CN_LIGACAO.has(palavrasFonte[i])) continue;
    let k = 1, j = i + 1;
    while (k < s.length && j < palavrasFonte.length && j - i < s.length * 3) {
      const w = palavrasFonte[j++];
      if (_CN_LIGACAO.has(w)) continue;
      if (w[0] !== s[k]) break;
      k++;
    }
    if (k === s.length) return true;
  }
  return false;
}

function conferirTextoCN(texto, fonte, minFonte = 80) {
  if (!texto || !fonte || String(fonte).trim().length < minFonte) return [];
  const t = String(texto);
  const F = ' ' + _cnPlano(fonte) + ' ';
  const out = [], vistos = new Set();
  const add = s => { if (!vistos.has(s)) { vistos.add(s); out.push(s); } };
  const numerosFonte = new Set((String(fonte).match(/\d[\d.]*\d|\d/g) || []).map(s => s.replace(/\./g, '')));
  const palavrasFonte = F.trim().split(' ');
  const setFonte = new Set(palavrasFonte);
  // 1) lei/decreto/MP/EC pelo número (como no Plenário: "Projeto de Lei nº" não é lei)
  for (const m of t.matchAll(/(?<!Projeto\s+de\s+)\b(Lei(?:\s+Complementar)?|Decreto(?:-Lei)?|Emenda\s+Constitucional|Medida\s+Provis[óo]ria)\s*(?:n?[º°o]?\.?\s*)?(\d[\d.]+\d|\d{3,})/gi)) {
    const n = m[2].replace(/\./g, '');
    if (n.length >= 4 && !numerosFonte.has(n)) add(`${m[1].replace(/\s+/g, ' ')} nº ${m[2]}`);
  }
  // 2) parlamentar: basta um dos nomes (fora títulos) estar na fonte
  for (const m of t.matchAll(/\b(?:Deputad[oa]s?|Senador[a]?|Dep\.|Sen\.)\s+((?:[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõçü]+\s?){1,4})/g)) {
    const nomes = m[1].trim().split(/\s+/).filter(x => x.length >= 3 && !_CN_TITULO_OU_LIGACAO.test(x));
    if (nomes.length && !nomes.some(p => F.includes(' ' + _cnPlano(p).trim() + ' '))) add(m[0].trim());
  }
  // 3) proposição citada
  for (const m of t.matchAll(/\b(PLN|PRN|PLP|PLV|PEC|PDL|MPV|PL)\s*(?:n[º°o.]*\s*)?(\d[\d.]*\d|\d)\s*(?:\/|,?\s*de\s+)(\d{2,4})\b/g)) {
    const num = m[2].replace(/\./g, '');
    if (!new RegExp(`(?<!\\d)${num.split('').join('\\.?')}(?!\\d)`).test(fonte)) add(`${m[1]} ${m[2]}/${m[3]}`);
  }
  // 4) aspas: as palavras do trecho têm de estar na fonte. Não se exige a sequência exata — nos PDFs do
  // Congresso (colunas, quebra de página) a citação fiel sai partida: "ação “00X3 -" | cabeçalho | "Compensação…".
  // Pares de aspas na ordem em que aparecem, parágrafo a parágrafo. O padrão antigo exigia de 6 a 200
  // caracteres DENTRO das aspas: pulava a citação curta (alínea "g") ou longa e casava o fecha-aspas de uma
  // com o abre-aspas da seguinte, acusando como citação o texto que estava FORA das aspas (PL 294/2015,
  // 19/11/2026). Parágrafo com número ímpar de aspas retas é ambíguo e não é conferido.
  const entreAspas = texto => {
    const achados = [];
    for (const par of String(texto || '').split(/\n+/)) {
      const semCurvas = par.replace(/“([^”]*)”/g, (_, q) => { achados.push(q); return ' '; });
      const retas = semCurvas.split('"');
      if (retas.length % 2 === 1) for (let i = 1; i < retas.length; i += 2) achados.push(retas[i]);
    }
    return achados.filter(q => q.length >= 6 && q.length <= 200);
  };
  for (const citado of entreAspas(t)) {
    const ws = _cnPlano(citado).trim().split(' ');
    const faltam = ws.filter(w => w.length >= 4 && !setFonte.has(w));
    if (ws.length >= 2 && faltam.length) add(`“${citado.trim()}” (entre aspas, com termo que não está na fonte: ${faltam.slice(0, 3).join(', ')})`);
  }
  // 5) sigla
  for (const s of new Set(t.match(/(?<![A-Za-zÀ-ÿ])[A-Z]{3,8}(?![A-Za-zÀ-ÿ])/g) || [])) {
    if (/^[IVXLCDM]+$/.test(s) || _CN_SIGLAS_SISTEMA.test(s)) continue;
    if (!new RegExp(`(?<![A-Za-z])${s}(?![A-Za-z])`).test(fonte) && !cnSiglaPorExtenso(s, palavrasFonte)) add(`sigla ${s}`);
  }
  // 6) valor em R$ (na precisão em que foi citado)
  const valores = cnValoresDaFonte(fonte);
  for (const m of t.matchAll(/R\$\s?(\d[\d.]*(?:,\d+)?)\s*(mil\b|milh[õo]es|milh[ãa]o|bilh[õo]es|bilh[ãa]o|trilh[õo]es|trilh[ãa]o)?/gi)) {
    if (!cnValorNaFonte(m[1], m[2], valores)) add(`valor ${m[0].trim()}`);
  }
  // 7) código de ação orçamentária ("Ação 21H0", "ação 00SR")
  for (const m of t.matchAll(/\ba[çc][ãa]o(?:\s+or[çc]ament[áa]ria)?\s+["“(]?([0-9][0-9A-Z]{3})\b/gi)) {
    if (!new RegExp(`(?<![0-9A-Za-z])${m[1]}(?![0-9A-Za-z])`, 'i').test(fonte)) add(`ação ${m[1]}`);
  }
  return out;
}

// ---------- Verificação por IA (2ª chamada) ----------
// Mesmo desenho do Plenário (analise.js: verificarNotaComIA): um segundo modelo lê a MESMA fonte e o texto
// gerado e aponta o que não tem respaldo. Modelo: o de versão mais alta fora da faixa econômica
// (escolherModelo, do parecer.js); sem a lista do provedor, o da configuração. Só ficam trechos que existem
// literalmente no texto conferido — o verificador também pode inventar.
let _modelosCN = null;
async function modeloDaVerificacaoCN() {
  const pid = app.config.provedor, padrao = app.config.modelo;
  try {
    if (!_modelosCN) _modelosCN = await PROVEDORES_META[pid].listar(app.config.apiKey);
    const esc = escolherModelo((_modelosCN || []).map(m => (typeof m === 'string' ? m : m.id)), { padraoDoUsuario: padrao });
    if (esc.modelo) return esc.modelo;
  } catch (e) { if (isAbort(e)) throw e; }
  return padrao;
}

function promptVerificacaoCN(fonteTexto, saidas) {
  return `Você é revisor(a) de textos técnicos legislativos. Os TEXTOS GERADOS abaixo foram escritos por outro modelo a partir da FONTE (texto abaixo e/ou documento anexo). Aponte as afirmações dos textos gerados que NÃO têm respaldo na fonte.

Aponte:
- fatos, nomes, números, valores, datas, órgãos, tributos, programas, siglas, leis ou dispositivos que não constam da fonte;
- exemplos, efeitos, públicos ou situações que o texto acrescenta e a fonte não menciona;
- valores somados, arredondados ou convertidos que não batem com a fonte;
- atribuições erradas (quem aprovou, propôs ou decidiu: relator × comissão × Plenário);
- contradições com a fonte.
Não aponte paráfrases fiéis nem conclusões que decorrem diretamente da fonte. Na dúvida, não aponte.

FONTE:
${fonteTexto}

TEXTOS GERADOS:
${saidas.map(s => `[${s.onde}]\n${s.texto}`).join('\n\n')}

Responda SOMENTE com JSON, sem cercas de código, no formato {"itens":[{"onde":"...","trecho":"...","motivo":"..."}]}:
- "onde": o rótulo entre colchetes do texto gerado em que está o trecho;
- "trecho": copie LITERALMENTE o trecho sem respaldo (de 3 a 25 palavras), sem alterar nada;
- "motivo": até 25 palavras, dizendo o que falta ou diverge na fonte.
Se tudo tiver respaldo, responda {"itens":[]}.`;
}

/** Lê a resposta do verificador; só ficam trechos que existem em algum dos textos conferidos. */
function lerVerificacaoCN(texto, saidas) {
  const j = lerJsonIA(texto, 'itens');   // tolera aspas internas sem escape e resposta cortada (parecer.js)
  const planos = saidas.map(s => ({ onde: s.onde, p: ' ' + _cnPlano(s.texto) + ' ' }));
  return (Array.isArray(j.itens) ? j.itens : []).map(x => {
    const trecho = String(x?.trecho || '').trim().slice(0, 400), p = _cnPlano(trecho).trim();
    if (p.length < 8) return null;
    const alvo = planos.find(s => s.onde === x?.onde && s.p.includes(' ' + p + ' ')) || planos.find(s => s.p.includes(' ' + p + ' '));
    return alvo ? { onde: alvo.onde, trecho, motivo: String(x?.motivo || '').trim().slice(0, 300) } : null;
  }).filter(Boolean).slice(0, 10);
}

/** Uma chamada de verificação. Devolve { modelo, em, itens } | { modelo, em, falhou } | null ("Parar tudo"). */
async function verificarComIA({ fonteTexto = '', saidas = [], pdfBuffers = [], marcar = () => {} }) {
  if (!app.config?.apiKey || !saidas.length) return null;
  let modelo = app.config.modelo;
  marcar(true); iaInc();
  try {
    modelo = await modeloDaVerificacaoCN();
    const prompt = promptVerificacaoCN(fonteTexto, saidas);
    const cfg = { ...app.config, modelo, prompt };
    // o raciocínio dos modelos maiores conta na saída: teto maior que o da análise, para o JSON não truncar
    const resp = pdfBuffers.length ? await chamarIApdf({ ...cfg, pdfBuffers, maxSaida: 8000 }) : await chamarIAtexto(cfg);
    return { modelo, em: new Date().toISOString(), itens: lerVerificacaoCN(resp, saidas) };
  } catch (e) {
    if (isAbort(e)) return null;
    return { modelo, em: new Date().toISOString(), falhou: String(e.message || e).slice(0, 200) };
  } finally { iaDec(); marcar(false); }
}

/** Avisos das duas camadas no card (veto ou PLN). */
function avisosConferenciaHtml(x) {
  const partes = [];
  const refs = x.refsSuspeitas ? aArray(x.refsSuspeitas) : [];
  if (refs.length) partes.push(`<div class="cn-aviso-conf">⚠ <strong>Conferência automática:</strong> ${refs.length === 1 ? 'o item a seguir não foi localizado' : 'os itens a seguir não foram localizados'} na fonte que a IA recebeu. Confira antes de usar (heurística; pode haver falso positivo): ${refs.map(escapeHtml).join('; ')}.</div>`);
  const vf = x.verificacaoIA;
  if (x._verificando) partes.push('<div class="cn-aviso-verif-info">Agente revisor conferindo…</div>');
  else if (vf && vf.falhou) partes.push(`<div class="cn-aviso-verif-info">Agente revisor${vf.modelo ? ` (${escapeHtml(vf.modelo)})` : ''}: revisão não concluída — ${escapeHtml(vf.falhou)}. Gere de novo para tentar outra vez.</div>`);
  else if (vf) {
    const itens = vf.itens ? aArray(vf.itens) : [];
    partes.push(itens.length
      ? `<div class="cn-aviso-verif">⚠ <strong>Agente revisor${vf.modelo ? ` (${escapeHtml(vf.modelo)})` : ''}:</strong> ${itens.length === 1 ? 'trecho' : 'trechos'} sem respaldo na fonte. Confira antes de usar:<ul>${itens.map(i => `<li>${i.onde ? `<em>${escapeHtml(i.onde)}:</em> ` : ''}“${escapeHtml(i.trecho)}”${i.motivo ? ` — ${escapeHtml(i.motivo)}` : ''}</li>`).join('')}</ul></div>`
      : `<div class="cn-aviso-verif-info">Agente revisor${vf.modelo ? ` (${escapeHtml(vf.modelo)})` : ''}: nenhum trecho sem respaldo apontado.</div>`);
  }
  return partes.join('');
}

// ---------- RAZÕES DO VETO (PDF da Mensagem) ----------
/** O texto de cada página do PDF, na ordem (a página sem texto vem vazia). */
async function extrairPaginasPdf(arrayBuffer) {
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const paginas = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    paginas.push(tc.items.map(it => it.str).join(' ').replace(/[ \t]{2,}/g, ' ').trim());
  }
  return paginas;
}
async function extrairTextoPdf(arrayBuffer) {
  return (await extrairPaginasPdf(arrayBuffer)).join('\n').trim();
}

async function garantirRazoesTexto(veto) {
  if (veto.razoesTexto) return true;
  if (!veto.razoesPdfUrl) return false;
  const buf = await baixarArrayBuffer(veto.razoesPdfUrl);
  veto.razoesTexto = await extrairTextoPdf(buf);
  return !!veto.razoesTexto;
}

/**
 * Resume as "Razões do Veto" (do PDF da Mensagem). Para Veto Total, um único
 * resumo (3-4 linhas). Para parcial, agrupa os dispositivos que compartilham a
 * mesma justificativa e resume cada grupo (1-2 linhas).
 */
async function resumirRazoes(veto, { silencioso = false, render = true, force = false } = {}) {
  if (!app.config?.apiKey) return false;
  const jaTem = veto.tipo === 'Total' ? !!veto.razoesProjeto : !!(veto.razoesGrupos && veto.razoesGrupos.length);
  if (jaTem && !force) return true;
  if (!veto.detalheCarregado) { try { await carregarDetalhe(veto); } catch (_) {} }
  if (!veto.razoesPdfUrl) { if (!silencioso) mostrarToast('Razões do veto não localizadas para este veto.', 'aviso'); return false; }

  veto.resumindoRazoes = true;
  iaInc();
  if (render && !app.editando) renderLista();
  try {
    if (!(await garantirRazoesTexto(veto))) throw new Error('não foi possível ler o PDF de razões');
    if (veto.tipo === 'Total') {
      const texto = await chamarIAtexto({ ...app.config, prompt: promptRazoesTotal(veto) });
      const limpo = (texto || '').replace(/^["“]|["”]$/g, '').trim();
      if (!limpo) throw new Error('a IA não retornou o resumo das razões');
      veto.razoesProjeto = limpo;
    } else {
      const grupos = [];
      let interrompido = false;
      for (const lote of chunk(veto.dispositivos, CHUNK_DISP)) {
        if (_abort.signal.aborted) { interrompido = true; break; }
        const arr = extrairJsonArray(await chamarIAtexto({ ...app.config, prompt: promptRazoesGrupos(veto, lote) }));
        for (const g of arr) {
          const codigos = (g.codigos || g.dispositivos || []).map(String);
          const resumo = String(g.resumo || g.razoes || '').trim();
          if (codigos.length && resumo) grupos.push({ codigos, resumo });
        }
      }
      if (!grupos.length) throw new Error('a IA não retornou razões reconhecíveis');
      // Parar no meio NÃO pode substituir razões completas por razões parciais:
      // ao contrário dos resumos de dispositivo, as razões não têm contador de
      // restantes nem botão "Continuar", então a perda seria silenciosa e
      // definitiva (varredura de 14/09/2026). Só grava o parcial quando não há
      // nada gravado ainda; do contrário, mantém o que existe.
      if (interrompido && veto.razoesGrupos && veto.razoesGrupos.length) {
        if (!silencioso) mostrarToast(`Interrompido: as razões anteriores do VET ${veto.numero} foram mantidas.`, 'aviso');
        return false;
      }
      veto.razoesGrupos = grupos;
      veto.razoesParciais = interrompido || undefined;
    }
    veto.resumoMeta = { provedor: app.config.provedor, modelo: app.config.modelo, atualizadoEm: new Date().toISOString() };
    await persistirResumo(veto);
    return true;
  } catch (e) {
    if (isAbort(e)) return false;
    if (!silencioso) mostrarToast('Erro ao resumir as razões: ' + e.message, 'erro');
    return false;
  } finally {
    veto.resumindoRazoes = false;
    iaDec();
    if (render && !app.editando) renderLista();
  }
}

function promptRazoesGrupos(veto, dispositivos) {
  const lista = dispositivos.map(d => `• ${d.codigo} — ${d.descricao}`).join('\n');
  const razoes = (veto.razoesTexto || '').slice(0, 60000);
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

O documento abaixo (Mensagem de veto) contém as "Razões do veto" do ${veto.numero}. Cada parágrafo "Razões do veto" justifica o veto a UM ou MAIS dispositivos. Associe cada dispositivo da lista (pela descrição legal) ao trecho correspondente do documento.

Tarefa: agrupe os dispositivos que compartilham a MESMA justificativa e, para cada grupo, escreva um resumo de 1 a 2 linhas das razões do veto, em português claro. Mencione "veto por arrastamento" quando o documento assim indicar. Não opine, não recomende voto e não invente nada além do documento. ${REGRA_FONTE_CN}

Responda EXCLUSIVAMENTE com um array JSON válido, sem cercas de código, no formato:
[{"codigos":["<código>","<código>"],"resumo":"<1 a 2 linhas>"}]
Use exatamente os códigos da lista abaixo como chaves; inclua todos que tiverem razões no documento.
${blocoPerfilPadrao()}
Dispositivos vetados:
${lista}

Documento (Razões do veto):
"""${razoes}"""`;
}

function promptRazoesTotal(veto) {
  const razoes = (veto.razoesTexto || '').slice(0, 60000);
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

O documento abaixo (Mensagem de veto) apresenta as razões do VETO TOTAL ao projeto ${veto.materia} (${veto.assunto}). Escreva um resumo de 3 a 4 linhas explicando, em português claro, os principais motivos do veto. Não opine, não recomende voto e não invente nada além do documento. ${REGRA_FONTE_CN}
Responda apenas com o texto do resumo, sem rótulos nem aspas.
${blocoPerfilPadrao()}
Documento (Razões do veto):
"""${razoes}"""`;
}

function extrairJsonArray(texto) {
  if (!texto) return [];
  let t = texto.replace(/```json/gi, '').replace(/```/g, '').trim();
  const i = t.indexOf('['), j = t.lastIndexOf(']');
  if (i >= 0 && j > i) t = t.slice(i, j + 1);
  try { const a = JSON.parse(t); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

/** Chamada de IA somente-texto (sem PDF), com a mesma matriz de 3 provedores. */
async function chamarIAtexto({ provedor, apiKey, modelo, prompt }) {
  if (provedor === 'gemini') {
    const m = modelo || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`;
    const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 8000 } };
    const j = await fetchIA(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify(body) });
    return j.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  }
  if (provedor === 'openai') {
    const m = modelo || 'gpt-4o';
    const body = { model: m, input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }], temperature: 0.2, max_output_tokens: 8000 };
    if (/^(o\d|gpt-5)/.test(m)) delete body.temperature;   // modelos de raciocínio recusam temperature (o verificador pode escolher um)
    const j = await fetchIA('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (j.output_text) return j.output_text.trim();
    for (const item of (j.output || [])) for (const c of (item.content || [])) if (c.type === 'output_text' && c.text) return c.text.trim();
    return '';
  }
  if (provedor === 'anthropic') {
    const m = modelo || 'claude-sonnet-4-6';
    const body = { model: m, max_tokens: 8000, messages: [{ role: 'user', content: prompt }] };
    const j = await fetchIA('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VER,
        'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    for (const item of (j.content || [])) if (item.type === 'text' && item.text) return item.text.trim();
    return '';
  }
  throw new Error(`Provedor desconhecido: ${provedor}`);
}

/** fetch para IA com retry/backoff em 429 e 5xx (5s/15s/30s). */
async function fetchIA(url, init) {
  const delays = [0, 5000, 15000, 30000];
  let ultima = null;
  for (let i = 0; i < delays.length; i++) {
    if (_abort.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (delays[i]) await sleep(delays[i]);
    let res;
    try { res = await fetch(url, { ...init, signal: _abort.signal }); }
    catch (e) { if (isAbort(e)) throw e; ultima = e; continue; }
    if (res.ok) return await res.json();
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      ultima = new Error(`HTTP ${res.status}`); continue;
    }
    let det; try { det = await res.json(); } catch (_) { det = null; }
    throw new Error(det?.error?.message || det?.error?.type || `HTTP ${res.status}`);
  }
  throw ultima || new Error('Falha após várias tentativas.');
}

/** Extrai o objeto JSON da resposta da IA, tolerando texto/cercas ao redor. */
function extrairJson(texto) {
  if (!texto) return {};
  let t = texto.replace(/```json/gi, '').replace(/```/g, '').trim();
  const ini = t.indexOf('{'), fim = t.lastIndexOf('}');
  if (ini >= 0 && fim > ini) t = t.slice(ini, fim + 1);
  try { return JSON.parse(t); } catch (_) {}
  // Fallback: pares "codigo": "resumo" linha a linha.
  const mapa = {};
  const re = /"?(\d{1,3}\.\d{2}\.\d{3})"?\s*[:\-–]\s*"?([^"\n]+?)"?\s*(?:,|\n|$)/g;
  let m; while ((m = re.exec(t))) mapa[m[1]] = m[2].trim();
  return mapa;
}

// ============================================================
//  BAIXAR TODOS (busca full-text)
// ============================================================
function toggleBaixarTodos() {
  if (app.baixandoTodos) { pararTudo(); return; }
  baixarTodosDetalhes();
}

function pararTudo() {
  _gerarTodos.cancelar = true;
  app.baixandoTodos = false;
  try { _abort.abort(); } catch (_) {}
  // NÃO recriar o controller aqui: operações em andamento checam
  // _abort.signal.aborted entre lotes e precisam ver o sinal abortado.
  // A renovação acontece em resetAbort(), no início da próxima operação.
  setBtnBaixar(false);
  setBtnGerar(false);
  document.getElementById('cn-progress-wrap').style.display = 'none';
  atualizarBotaoParar();
  mostrarToast('Operação interrompida.', 'aviso');
}

async function baixarTodosDetalhes() {
  const pendentes = app.vetos.filter(v => !v.detalheCarregado && v.detalheUrl);
  if (!pendentes.length) { mostrarToast('Todos os detalhes já foram baixados.', 'sucesso'); return; }
  resetAbort();

  app.baixandoTodos = true;
  setBtnBaixar(true);
  atualizarBotaoParar();
  const wrap = document.getElementById('cn-progress-wrap');
  const bar = document.getElementById('cn-progress-bar');
  const label = document.getElementById('cn-progress-label');
  wrap.style.display = 'block';

  let ok = 0, falhas = 0;
  for (let i = 0; i < pendentes.length; i++) {
    if (!app.baixandoTodos) break;
    const v = pendentes[i];
    try { await carregarDetalhe(v); ok++; }
    catch (e) { if (isAbort(e)) break; falhas++; console.warn('detalhe falhou', v.numero, e.message); }
    bar.style.width = `${Math.round(((i + 1) / pendentes.length) * 100)}%`;
    label.textContent = `Baixando detalhes… ${i + 1}/${pendentes.length}` + (falhas ? ` · ${falhas} falha(s)` : '');
    if (app.busca && !app.editando) renderLista();
    // .catch: o sleep rejeita se "Parar" for clicado durante o throttle;
    // o cancelamento é tratado pela checagem de app.baixandoTodos no topo do loop
    if (i < pendentes.length - 1) await sleep(THROTTLE_MS).catch(() => {});
  }

  app.baixandoTodos = false;
  setBtnBaixar(false);
  atualizarBotaoParar();
  wrap.style.display = 'none';
  salvarCacheLocal();
  if (!app.editando) renderLista();
  if (ok) mostrarToast(`✓ Detalhes baixados (${ok})${falhas ? ` · ${falhas} falha(s)` : ''}. Busca completa habilitada.`, falhas ? 'aviso' : 'sucesso');
}

function setBtnBaixar(rodando) {
  const b = document.getElementById('btn-baixar-todos');
  if (!b) return;
  b.innerHTML = rodando
    ? '<span class="cn-spinner"></span> Baixando…'
    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Baixar detalhes`;
}

// ============================================================
//  BUSCA
// ============================================================
function onBusca(valor) {
  if (app.editando) fecharEdicao(true);  // descarrega a edição em curso
  app.busca = valor.trim();
  document.getElementById('cn-busca-clear').style.display = app.busca ? 'block' : 'none';

  // "Busca em tudo": na primeira busca textual, garante o download de todos os
  // detalhes. Busca por número do veto não precisa (casa direto pelo nº).
  const ehBuscaNumero = /^(?:vet(?:o)?\s*)?\d{1,3}$/i.test(app.busca) || /^(?:vet(?:o)?\s*)?\d+\s*\/\s*\d{4}$/i.test(app.busca);
  if (app.busca && !ehBuscaNumero && !app.baixandoTodos && app.vetos.some(v => !v.detalheCarregado && v.detalheUrl)) {
    mostrarToast('Baixando os detalhes para a busca completa…', '');
    baixarTodosDetalhes();
  }
  renderLista();
}

function vetoCasaBusca(v, termo) {
  if (!termo) return true;
  const t = termo.trim();
  // Busca pelo número do veto, aceitando o prefixo "VET"/"VETO":
  // "VET 5/2025"/"5/2025" (exato) ou "VET 5"/"5"/"31" (nº do veto, 1–3 dígitos).
  const tn = t.replace(/^vet(?:o)?\s*/i, '');
  const mFull = tn.match(/^(\d+)\s*\/\s*(\d{4})$/);
  if (mFull) return v.num === +mFull[1] && v.ano === +mFull[2];
  const mNum = tn.match(/^(\d{1,3})$/);
  if (mNum) return v.num === +mNum[1];
  const campos = [`VET ${v.numero}`, v.numero, v.tipo, v.materia, v.assunto, v.ementa, v.sobresta,
    v.resumoProjeto, v.razoesProjeto,
    ...(v.razoesGrupos || []).map(g => g.resumo),
    ...(v.dispositivos || []).flatMap(d => [d.codigo, d.descricao, d.texto, d.resumo]),
    // Deputados marcados como interessados: buscar pelo NOME (ou UF) traz o veto.
    ...(v.interessados || []).flatMap(d => [d.nome, d.uf])];
  return normalizar(campos.join(' ')).includes(normalizar(t));
}

// ============================================================
//  RENDER
// ============================================================
function renderLista() {
  fecharSeletorInteressados();
  const lista = document.getElementById('cn-lista');
  const termo = app.busca;
  const filtrados = app.vetos.filter(v => vetoCasaBusca(v, termo));

  // Stats
  const stats = document.getElementById('cn-stats');
  const plnsVisiveis = app.sessaoAtiva ? (app.sessaoAtiva.plns || []).filter(p => plnCasaBusca(p, termo)) : [];
  if (app.sessaoAtiva) {
    const nPln = (app.sessaoAtiva.plns || []).length;
    stats.innerHTML = termo
      ? `<strong>${filtrados.length + plnsVisiveis.length}</strong> item(ns) para “${escapeHtml(termo)}” · pauta com ${app.vetos.length} veto(s) + ${nPln} ${rotuloItensCN(app.sessaoAtiva.plns)}`
      : `Pauta: <strong>${app.vetos.length}</strong> veto(s) + <strong>${nPln}</strong> ${rotuloItensCN(app.sessaoAtiva.plns)}`;
  } else {
    const totDisp = app.vetos.reduce((s, v) => s + (v.qtdNum || 0), 0);
    const comResumo = app.vetos.filter(v => v.dispositivos.some(d => d.resumo)).length;
    stats.innerHTML = termo
      ? `<strong>${filtrados.length}</strong> veto(s) encontrados para “${escapeHtml(termo)}” · de ${app.vetos.length} no total`
      : `<strong>${app.vetos.length}</strong> vetos em tramitação · ${totDisp} dispositivos · ${comResumo} com resumo de IA`;
  }
  atualizarBotaoWord();

  if (!app.vetos.length && !app.sessaoAtiva) {
    lista.innerHTML = '<div class="cn-empty" id="cn-empty"><span class="cn-spinner"></span> Carregando vetos…</div>';
    return;
  }

  // Auto-expande, durante a busca, os vetos cujo texto interno casou.
  if (termo) filtrados.forEach(v => {
    if (v.detalheCarregado && v.dispositivos.some(d =>
      normalizar([d.codigo, d.descricao, d.texto, d.resumo].join(' ')).includes(normalizar(termo)))) v.aberto = true;
  });

  let html = filtrados.map(v => renderVeto(v, termo)).join('');
  if (app.sessaoAtiva) html += renderPlnsSecao(termo);
  lista.innerHTML = html || '<div class="cn-empty">Nenhum item corresponde à busca.</div>';
  wireCards();
  if (app.sessaoAtiva) { wirePlnCards(); wireSelecaoPlns(); }
  wireInteresse();

  // Controles de seleção (quando há vetos ou PLNs visíveis para exportar)
  if (filtrados.length || plnsVisiveis.length) {
    stats.innerHTML += ` · <a href="#" id="cn-sel-todos">Selecionar todos${termo ? ' (visíveis)' : ''}</a>`
      + ` · <a href="#" id="cn-sel-limpar">Desmarcar todos</a><span id="cn-selnum"></span>`;
    document.getElementById('cn-sel-todos').addEventListener('click', e => {
      e.preventDefault();
      filtrados.forEach(v => app.selecionados.add(v.key));
      plnsVisiveis.forEach(p => app.selecionados.add(p.key));
      renderLista();
    });
    document.getElementById('cn-sel-limpar').addEventListener('click', e => {
      e.preventDefault(); app.selecionados.clear(); renderLista();
    });
  }
  atualizarSelecaoUI();
}

function atualizarBotaoApelidos() {
  const b = document.getElementById('btn-apelidos');
  if (!b) return;
  b.disabled = !app.sessaoAtiva;
  const n = app.selecionados.size;
  b.title = !app.sessaoAtiva ? 'Abra uma pauta de sessão: copia para o WhatsApp a lista dos itens com os apelidos'
    : n ? `Copia para o WhatsApp os ${n} item(ns) marcados, com os apelidos` : 'Copia para o WhatsApp a lista dos itens da pauta, com os apelidos';
}

function atualizarBotaoWord() {
  atualizarBotaoApelidos();
  const btn = document.getElementById('btn-exportar-docx');
  if (!btn) return;
  const n = app.selecionados.size;
  btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg> Word${n ? ` (${n})` : ''}`;
  btn.title = n ? `Exportar ${n} item(ns) selecionado(s) para Word` : 'Exportar os itens visíveis da pauta para Word (.docx)';
}

function toggleSelecao(key, checked) {
  if (checked) app.selecionados.add(key); else app.selecionados.delete(key);
  atualizarSelecaoUI();   // atualiza contador/botão sem re-renderizar toda a lista
}

function atualizarSelecaoUI() {
  atualizarBotaoWord();
  const n = app.selecionados.size;
  const num = document.getElementById('cn-selnum');
  if (num) num.innerHTML = n ? ` · <strong>${n}</strong> item(ns) selecionado(s) p/ exportar` : '';
}

function renderVeto(v, termo) {
  const badgeSobresta = v.sobresta === 'Sim'
    ? `<span class="cn-badge cn-badge--sobresta">Sobrestando a pauta${v.dataSobresta ? ' desde ' + v.dataSobresta : ''}</span>`
    : (v.sobresta === 'Não'
        ? `<span class="cn-badge cn-badge--prazo">Sobresta ${v.dataSobresta ? 'a partir de ' + v.dataSobresta : 'futuramente'}</span>`
        : '');
  const badgeQtd = v.tipo === 'Total'
    ? '<span class="cn-badge cn-badge--total">Veto Total</span>'
    : `<span class="cn-badge cn-badge--qtd">${v.qtdNum != null ? v.qtdNum : (v.qtdRaw || '?')} dispositivo${(v.qtdNum === 1) ? '' : 's'}</span>`;

  return `
    <div class="cn-veto cn-veto--${v.cor || ''} ${v.aberto ? 'aberto' : ''}" data-key="${v.key}">
      <div class="cn-veto-head" data-toggle="${v.key}">
        <label class="cn-veto-check" title="Selecionar para exportar"><input type="checkbox" data-sel="${v.key}" ${app.selecionados.has(v.key) ? 'checked' : ''}></label>
        <div class="cn-veto-num">VET ${marca(v.numero, termo)}<small>${v.tipo}</small></div>
        <div class="cn-veto-meta">
          <div class="cn-veto-assunto">${marca(v.assunto, termo)}</div>
          <div class="cn-veto-materia">${marca(v.materia, termo)}</div>
        </div>
        <div class="cn-veto-badges">${badgeSobresta}${badgeQtd}</div>
        <svg class="cn-veto-caret" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
      </div>
      ${renderInteresse(v.key, v.interessados)}
      ${v.aberto ? renderCorpo(v, termo) : ''}
    </div>`;
}

function renderResumoProjeto(v, termo) {
  if (v.resumindoProjeto) {
    return `<div class="cn-projeto-resumo"><strong>Resumo do Projeto:</strong> <span class="cn-spinner"></span> gerando…</div>`;
  }
  if (!v.detalheCarregado && !v.resumoProjeto) return '';   // ainda sem ementa carregada
  const val = `${v.key}|__projeto__`;
  const btnEditar = `<button class="cn-disp-edit-btn" data-editar="${val}" title="Editar o resumo do projeto">✎</button>`;
  const conteudo = v.resumoProjeto
    ? `<span class="cn-disp-resumo-txt">${marca(v.resumoProjeto, termo)}</span>`
    : `<span class="cn-disp-resumo-txt cn-projeto-vazio">${app.config?.apiKey ? '— (abra para gerar ou clique em ✎ para escrever)' : 'configure a IA para gerar, ou clique em ✎ para escrever'}</span>`;
  return `<div class="cn-projeto-resumo${v.resumoProjeto ? '' : ' vazio'}" data-resumo="${val}"><strong>Resumo do Projeto:</strong> ${conteudo}${btnEditar}</div>`;
}

// Indexa as razões por código: code -> { anchor, resumo, codigos }.
// O "anchor" é o primeiro dispositivo (na ordem da lista) de cada grupo —
// é nele que a razão (compartilhada) é exibida uma única vez.
function razoesIndex(veto) {
  const map = new Map();
  const ordem = (veto.dispositivos || []).map(d => d.codigo);
  (veto.razoesGrupos || []).forEach(g => {
    const cods = (g.codigos || []).filter(Boolean);
    if (!cods.length || !g.resumo) return;
    const ord = cods.slice().sort((a, b) => {
      const ia = ordem.indexOf(a), ib = ordem.indexOf(b);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    });
    const anchor = ord[0], tail = ord[ord.length - 1];
    cods.forEach(c => map.set(c, { anchor: c === anchor, tail: c === tail, resumo: g.resumo, codigos: cods }));
  });
  return map;
}

function renderRazoesDisp(v, d, i, razIdx, termo) {
  const rz = razIdx.get(d.codigo);
  if (rz && rz.anchor) {
    const val = `${v.key}|__razoesg__${d.codigo}`;
    const btnEditar = `<button class="cn-disp-edit-btn" data-editar="${val}" title="Editar as razões">✎</button>`;
    const cobre = rz.codigos.length > 1 ? ` (aplica-se a ${rz.codigos.join(', ')})` : '';
    return `<div class="cn-razoes" data-resumo="${val}"><strong>Razões do veto${cobre}:</strong> <span class="cn-disp-resumo-txt">${marca(rz.resumo, termo)}</span>${btnEditar}</div>`;
  }
  // Indicador único de "gerando" (apenas no 1º dispositivo) enquanto não há grupos.
  if (!razIdx.size && v.resumindoRazoes && i === 0) {
    return `<div class="cn-razoes vazio"><span class="cn-spinner"></span> Resumindo as razões do veto…</div>`;
  }
  return '';
}

function renderRazoesTotal(v, termo) {
  if (v.tipo !== 'Total') return '';
  if (v.resumindoRazoes && !v.razoesProjeto)
    return `<div class="cn-razoes"><strong>Razões do Veto:</strong> <span class="cn-spinner"></span> gerando…</div>`;
  if (!v.detalheCarregado && !v.razoesProjeto) return '';
  const val = `${v.key}|__razoes__`;
  const btnEditar = `<button class="cn-disp-edit-btn" data-editar="${val}" title="Editar as razões do veto">✎</button>`;
  const conteudo = v.razoesProjeto
    ? `<span class="cn-disp-resumo-txt">${marca(v.razoesProjeto, termo)}</span>`
    : `<span class="cn-disp-resumo-txt cn-projeto-vazio">${app.config?.apiKey ? '— (abra para gerar ou clique em ✎)' : 'configure a IA para gerar, ou clique em ✎'}</span>`;
  return `<div class="cn-razoes${v.razoesProjeto ? '' : ' vazio'}" data-resumo="${val}"><strong>Razões do Veto:</strong> ${conteudo}${btnEditar}</div>`;
}

function renderCorpo(v, termo) {
  let inner;
  if (v.carregandoDetalhe || (!v.detalheCarregado && !v.dispositivos.length)) {
    inner = '<div class="cn-disp-resumo vazio"><span class="cn-spinner"></span> Carregando dispositivos vetados…</div>';
  } else if (!v.dispositivos.length) {
    inner = '<div class="cn-disp-resumo vazio">Nenhum dispositivo vetado encontrado na página oficial.</div>';
  } else {
    const razIdx = razoesIndex(v);
    inner = v.dispositivos.map((d, i) => {
      const val = `${v.key}|${d.codigo}`;
      const btnEditar = `<button class="cn-disp-edit-btn" data-editar="${val}" title="Editar resumo">✎</button>`;
      const resumo = d.resumo
        ? `<div class="cn-disp-resumo" data-resumo="${val}"><span class="cn-disp-resumo-txt">${marca(d.resumo, termo)}</span>${btnEditar}</div>`
        : (v.resumindo
            ? '<div class="cn-disp-resumo vazio"><span class="cn-spinner"></span> Resumindo…</div>'
            : `<div class="cn-disp-resumo vazio" data-resumo="${val}"><span class="cn-disp-resumo-txt">Sem resumo de IA ainda.</span>${btnEditar}</div>`);
      const textoBloco = d.texto
        ? `<button class="cn-disp-toggle" data-texto="${v.key}|${d.codigo}">Ver texto do dispositivo vetado</button>
           <div class="cn-disp-texto" data-texto-box="${v.key}|${d.codigo}" style="display:none">${marca(d.texto, termo)}</div>`
        : '';
      return `<div class="cn-disp">
        <div class="cn-disp-top">
          <span class="cn-disp-cod">${marca(d.codigo, termo)}</span>
          <span class="cn-disp-desc">${marca(d.descricao, termo)}${d.situacao ? `<span class="cn-disp-situacao">${escapeHtml(d.situacao)}</span>` : ''}</span>
        </div>
        ${resumo}
        ${renderRazoesDisp(v, d, i, razIdx, termo)}
        ${textoBloco}
      </div>`;
    }).join('');
  }

  const metaIA = v.resumoMeta
    ? `<span style="font-size:11px;color:var(--text-dim)">Resumo: ${v.resumoMeta.provedor}${v.resumoMeta.modelo ? ' / ' + v.resumoMeta.modelo : ''}</span>` : '';
  const feitos = v.dispositivos.filter(d => d.resumo).length;
  const faltam = v.dispositivos.length - feitos;

  let botaoResumir;
  if (v.resumindo) {
    const p = v._progresso;
    botaoResumir = `<button class="btn btn-outline btn-sm" disabled><span class="cn-spinner"></span> Resumindo…${p ? ` ${p.feito}/${p.total}` : ''}</button>`;
  } else if (faltam > 0 && feitos > 0) {
    botaoResumir = `<button class="btn btn-primary btn-sm" data-resumir="${v.key}">↻ Continuar (${faltam} restante${faltam === 1 ? '' : 's'})</button>`;
  } else if (faltam > 0) {
    botaoResumir = `<button class="btn btn-outline btn-sm" data-resumir="${v.key}">✨ Resumir com IA</button>`;
  } else {
    botaoResumir = `<button class="btn btn-outline btn-sm" data-regerar="${v.key}">↻ Regerar resumos</button>`;
  }

  return `<div class="cn-veto-body">
    ${avisosConferenciaHtml(v)}
    ${v.ementa ? `<div class="cn-veto-ementa"><strong>Ementa:</strong> ${marca(v.ementa, termo)}</div>` : ''}
    ${renderResumoProjeto(v, termo)}
    ${renderRazoesTotal(v, termo)}
    <div class="cn-veto-acoes">
      ${botaoResumir}
      ${v.detalheUrl ? `<a class="btn btn-ghost btn-sm" href="${v.detalheUrl}" target="_blank" rel="noopener">Abrir página oficial ↗</a>` : ''}
      ${metaIA}
    </div>
    ${inner}
  </div>`;
}

function wireCards() {
  document.querySelectorAll('.cn-veto-head[data-toggle]').forEach(h =>
    h.addEventListener('click', () => toggleVeto(h.dataset.toggle)));
  document.querySelectorAll('input[data-sel]').forEach(cb => {
    cb.addEventListener('click', e => e.stopPropagation());          // não abrir/fechar o card
    cb.addEventListener('change', e => { e.stopPropagation(); toggleSelecao(cb.dataset.sel, cb.checked); });
  });
  document.querySelectorAll('[data-resumir]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      const v = app.vetos.find(x => x.key === b.dataset.resumir);
      if (v) resumirVeto(v, { apenasFaltantes: true });   // gera/retoma os faltantes
    }));
  document.querySelectorAll('[data-regerar]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      const v = app.vetos.find(x => x.key === b.dataset.regerar);
      if (v) resumirVeto(v, { apenasFaltantes: false });  // regera todos
    }));
  document.querySelectorAll('[data-texto]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      const box = b.nextElementSibling; // a div .cn-disp-texto vem logo após o botão
      if (box && box.classList.contains('cn-disp-texto')) {
        const vis = box.style.display !== 'none';
        box.style.display = vis ? 'none' : 'block';
        b.textContent = vis ? 'Ver texto do dispositivo vetado' : 'Ocultar texto do dispositivo vetado';
      }
    }));
  document.querySelectorAll('[data-editar]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      const [key, codigo] = b.dataset.editar.split('|');
      entrarEdicao(key, codigo);
    }));
}

async function toggleVeto(key) {
  if (app.editando) fecharEdicao(true);
  const v = app.vetos.find(x => x.key === key);
  if (!v) return;
  v.aberto = !v.aberto;
  renderLista();
  if (v.aberto && !v.detalheCarregado) {
    resetAbort();
    try {
      await carregarDetalhe(v);
      renderLista();
      salvarCacheLocal();
      // Ao abrir: gera o "Resumo do Projeto" (1 chamada barata, qualquer tamanho).
      // Os resumos dos dispositivos só são automáticos para vetos pequenos (≤25);
      // os grandes exigem clique explícito para evitar dezenas de chamadas.
      if (app.config?.apiKey) {
        const pequeno = v.dispositivos.length && v.dispositivos.length <= 25;
        if (pequeno && !v.dispositivos.some(d => d.resumo)) {
          resumirVeto(v, { silencioso: true });        // inclui o resumo do projeto
        } else if (!v.resumoProjeto) {
          resumirProjeto(v, { silencioso: true });     // ao menos o resumo do projeto
        }
      }
    } catch (e) {
      if (!isAbort(e)) { mostrarToast('Erro ao abrir o veto: ' + e.message, 'erro'); renderLista(); }
    }
  }
}

// ============================================================
//  EDIÇÃO INLINE DO RESUMO (com autosave no Firebase + cache)
// ============================================================
// Alvo da edição: dispositivo (por código), resumo do projeto ("__projeto__"),
// razões do veto total ("__razoes__") ou razões de um grupo ("__razoesg__<âncora>").
function grupoRazoesPorAnchor(veto, anchorCode) {
  const ordem = (veto.dispositivos || []).map(d => d.codigo);
  return (veto.razoesGrupos || []).find(g => {
    const cods = (g.codigos || []).filter(Boolean);
    const anchor = cods.slice().sort((a, b) => {
      const ia = ordem.indexOf(a), ib = ordem.indexOf(b);
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    })[0];
    return anchor === anchorCode;
  });
}
function alvoExiste(veto, codigo) {
  if (codigo === '__plnanalise__') return !!veto;
  if (codigo === '__projeto__' || codigo === '__razoes__') return true;
  if (codigo.startsWith('__razoesg__')) return !!grupoRazoesPorAnchor(veto, codigo.slice(11));
  return !!veto?.dispositivos.find(x => x.codigo === codigo);
}
function getResumoAlvo(veto, codigo) {
  if (codigo === '__plnanalise__') return veto.analise || '';
  if (codigo === '__projeto__') return veto.resumoProjeto || '';
  if (codigo === '__razoes__') return veto.razoesProjeto || '';
  if (codigo.startsWith('__razoesg__')) return grupoRazoesPorAnchor(veto, codigo.slice(11))?.resumo || '';
  return veto.dispositivos.find(x => x.codigo === codigo)?.resumo || '';
}
function setResumoAlvo(veto, codigo, valor) {
  if (codigo === '__plnanalise__') { veto.analise = valor; return; }
  if (codigo === '__projeto__') { veto.resumoProjeto = valor; return; }
  if (codigo === '__razoes__') { veto.razoesProjeto = valor; return; }
  if (codigo.startsWith('__razoesg__')) { const g = grupoRazoesPorAnchor(veto, codigo.slice(11)); if (g) g.resumo = valor; return; }
  const d = veto.dispositivos.find(x => x.codigo === codigo);
  if (d) d.resumo = valor;
}

// Resolve o alvo da edição: veto (lista/pauta) ou a análise de um PLN/MPV ("__plnanalise__").
function acharAlvo(key, codigo) {
  if (codigo === '__plnanalise__') return (app.sessaoAtiva?.plns || []).find(p => p.key === key);
  return app.vetos.find(v => v.key === key);
}
function marcarMetaAlvo(alvo, codigo) {
  const base = { provedor: (codigo === '__plnanalise__' ? alvo.analiseMeta : alvo.resumoMeta)?.provedor || app.config?.provedor || 'manual',
                 modelo: (codigo === '__plnanalise__' ? alvo.analiseMeta : alvo.resumoMeta)?.modelo,
                 atualizadoEm: new Date().toISOString(), editadoPor: 'equipe' };
  if (codigo === '__plnanalise__') alvo.analiseMeta = base; else alvo.resumoMeta = base;
}
async function persistirAlvo(alvo, codigo) {
  return codigo === '__plnanalise__' ? persistirPln(alvo) : persistirResumo(alvo);
}
async function persistirPln(pln) {
  if (!app.sessaoAtiva) return false;
  atualizarStatusSync('sincronizando');
  try { await fbSalvarPlnPauta(app.sessaoAtiva.id, pln); atualizarStatusSync('ok'); return true; }
  catch (e) { console.warn('Firebase PLN falhou:', e.message); atualizarStatusSync('offline'); return false; }
}

function entrarEdicao(key, codigo) {
  if (app.editando) fecharEdicao(true);
  const alvo = acharAlvo(key, codigo);
  if (!alvo || !alvoExiste(alvo, codigo)) return;
  const val = `${key}|${codigo}`;
  const div = document.querySelector(`[data-resumo="${val}"]`);
  if (!div) return;
  const atual = getResumoAlvo(alvo, codigo);

  app.editando = { key, codigo, salvando: false, dirty: false, debounce: null, snapshot: atual };
  atualizarBotaoParar();
  div.classList.remove('vazio');
  div.classList.add('editando');
  div.innerHTML = `
    <textarea class="cn-disp-edit" data-edit="${val}">${escapeHtml(atual)}</textarea>
    <div class="cn-disp-edit-bar">
      <span class="cn-disp-edit-status" data-edit-status></span>
      <button class="btn btn-ghost btn-sm" data-edit-cancel>Cancelar</button>
      <button class="btn btn-primary btn-sm" data-edit-save>Salvar</button>
    </div>`;
  const ta = div.querySelector('textarea');
  ta.addEventListener('input', agendarAutosaveEdit);
  ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); fecharEdicao(false); } });
  div.querySelector('[data-edit-cancel]').addEventListener('click', e => { e.stopPropagation(); fecharEdicao(false); });
  div.querySelector('[data-edit-save]').addEventListener('click', e => { e.stopPropagation(); fecharEdicao(true); });
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function agendarAutosaveEdit() {
  const e = app.editando;
  if (!e) return;
  e.dirty = true;
  if (e.debounce) clearTimeout(e.debounce);
  setEditStatus('editando…', 'var(--text-dim)');
  e.debounce = setTimeout(executarAutosaveEdit, 1500);
}

async function executarAutosaveEdit() {
  const e = app.editando;
  if (!e) return;
  const ta = document.querySelector(`[data-edit="${e.key}|${e.codigo}"]`);
  if (!ta) return;
  if (e.salvando) { e.debounce = setTimeout(executarAutosaveEdit, 400); return; }
  const alvo = acharAlvo(e.key, e.codigo);
  if (!alvo || !alvoExiste(alvo, e.codigo)) return;

  e.salvando = true; e.dirty = false;
  setEditStatus('salvando…', 'var(--text-dim)');
  setResumoAlvo(alvo, e.codigo, ta.value.trim());
  marcarMetaAlvo(alvo, e.codigo);
  const ok = await persistirAlvo(alvo, e.codigo);
  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  setEditStatus(ok ? `✓ salvo às ${hora}` : '⚠ salvo localmente (Firebase offline)', ok ? '#3ad97d' : '#f0c040');
  e.salvando = false;
  if (e.dirty && !e.debounce) e.debounce = setTimeout(executarAutosaveEdit, 1500);
}

function setEditStatus(texto, cor) {
  const el = document.querySelector('[data-edit-status]');
  if (!el) return;
  el.textContent = texto;
  el.style.color = cor || 'var(--text-dim)';
}

function fecharEdicao(salvar) {
  const e = app.editando;
  if (!e) return;
  if (e.debounce) { clearTimeout(e.debounce); e.debounce = null; }
  const ta = document.querySelector(`[data-edit="${e.key}|${e.codigo}"]`);
  const alvo = acharAlvo(e.key, e.codigo);
  app.editando = null;            // libera antes de re-renderizar
  if (alvo && alvoExiste(alvo, e.codigo)) {
    if (salvar && ta) {
      const valor = ta.value.trim();
      if (valor !== e.snapshot) {
        setResumoAlvo(alvo, e.codigo, valor);
        marcarMetaAlvo(alvo, e.codigo);
        persistirAlvo(alvo, e.codigo);
      }
    } else if (!salvar && getResumoAlvo(alvo, e.codigo) !== e.snapshot) {
      setResumoAlvo(alvo, e.codigo, e.snapshot);  // reverte (re-grava caso o autosave já tenha persistido)
      persistirAlvo(alvo, e.codigo);
    }
  }
  atualizarBotaoParar();
  renderLista();
}

// ============================================================
//  PERSISTÊNCIA — cache local + Firebase (resumos compartilhados)
// ============================================================
function salvarCacheLocal() {
  if (app.sessaoAtiva) return;   // em sessão salva, o estado vive no Firebase, não no cache da lista viva
  clearTimeout(app.saveTimer);
  app.saveTimer = setTimeout(() => {
    const lean = app.vetos.map(v => ({ ...v, aberto: false, resumindo: false, carregandoDetalhe: false }));
    chrome.storage.local.set({ cnVetosCache: { atualizadoEm: new Date().toISOString(), vetos: lean } });
  }, 400);
}

function carregarCacheLocal() {
  return new Promise(r => chrome.storage.local.get('cnVetosCache', d => r(d.cnVetosCache || null)));
}

async function fbSalvarResumo(veto) {
  const resumos = {};
  veto.dispositivos.forEach(d => { if (d.resumo) resumos[d.codigo.replace(/\./g, '_')] = d.resumo; });
  const temRazoes = (veto.razoesGrupos && veto.razoesGrupos.length) || veto.razoesProjeto;
  if (!Object.keys(resumos).length && !veto.resumoProjeto && !temRazoes) return;
  const body = {
    numero: veto.numero, ano: veto.ano, materia: veto.materia, assunto: veto.assunto,
    resumos, resumoProjeto: veto.resumoProjeto || null,
    razoesGrupos: (veto.razoesGrupos && veto.razoesGrupos.length) ? veto.razoesGrupos : null,
    razoesProjeto: veto.razoesProjeto || null,
    razoesPdfUrl: veto.razoesPdfUrl || null,
    refsSuspeitas: (veto.refsSuspeitas && veto.refsSuspeitas.length) ? veto.refsSuspeitas : null,
    verificacaoIA: veto.verificacaoIA || null,
    ...veto.resumoMeta,
  };
  const res = await fetch(`${FIREBASE_URL}/vetos_resumos/${veto.key}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Firebase PUT HTTP ${res.status}`);
}

async function mesclarResumosFirebase() {
  let dados = null;
  try {
    const res = await fetch(`${FIREBASE_URL}/vetos_resumos.json`);
    if (res.ok) dados = await res.json();
  } catch (e) { console.warn('Firebase indisponível:', e.message); }
  if (!dados) return;
  for (const v of app.vetos) aplicarResumoCompartilhado(v, dados[v.key]);
}

// Aplica em um veto o teor já analisado pela equipe (registro de vetos_resumos),
// sem sobrescrever o que o veto já tiver. Usado tanto na lista ao vivo quanto na
// importação de pauta (para herdar resumos/razões sem reanalisar).
function aplicarResumoCompartilhado(v, reg) {
  if (!reg) return;
  if (reg.provedor || reg.modelo || reg.atualizadoEm)
    v.resumoMeta = { provedor: reg.provedor, modelo: reg.modelo, atualizadoEm: reg.atualizadoEm };
  if (reg.interessados && !(v.interessados && v.interessados.length)) v.interessados = aArray(reg.interessados);
  if (reg.resumoProjeto && !v.resumoProjeto) v.resumoProjeto = reg.resumoProjeto;
  if (reg.razoesProjeto && !v.razoesProjeto) v.razoesProjeto = reg.razoesProjeto;
  if (Array.isArray(reg.razoesGrupos) && !(v.razoesGrupos && v.razoesGrupos.length)) v.razoesGrupos = reg.razoesGrupos.filter(Boolean);
  if (reg.razoesPdfUrl && !v.razoesPdfUrl) v.razoesPdfUrl = reg.razoesPdfUrl;
  if (reg.refsSuspeitas && !v.refsSuspeitas) v.refsSuspeitas = aArray(reg.refsSuspeitas);
  if (reg.verificacaoIA && !v.verificacaoIA) v.verificacaoIA = reg.verificacaoIA;
  if (!reg.resumos) return;
  // Se ainda não temos os dispositivos (sem detalhe), guarda os resumos para aplicar depois.
  if (v.dispositivos.length) {
    v.dispositivos.forEach(d => {
      const r = reg.resumos[d.codigo.replace(/\./g, '_')];
      if (r && !d.resumo) d.resumo = r;
    });
  } else {
    v._resumosPendentes = reg.resumos;
  }
}

// ============================================================
//  CONFIGURAÇÕES (provedor de IA — compartilhado com os demais painéis)
// ============================================================
function carregarConfig() {
  return new Promise(r => chrome.storage.local.get('config', d => { app.config = d.config || {}; r(); }));
}

function abrirConfig() {
  const c = app.config || {};
  document.getElementById('config-provedor').value = c.provedor || 'gemini';
  document.getElementById('config-api-key').value = c.apiKey || '';
  onProvedorChange();
  popularModelos(c.modelo);
  document.getElementById('config-status-ia').style.display = 'none';
  popularSelectPerfis(app.perfilPadraoId || '');
  refletirSelecaoPerfil();
  document.getElementById('perfil-status').textContent = '';
  document.getElementById('modal-configuracoes').style.display = 'flex';
}

function onProvedorChange() {
  const pid = document.getElementById('config-provedor').value;
  const p = PROVEDORES_META[pid];
  document.getElementById('config-api-key').placeholder = p.placeholderChave;
  document.getElementById('config-hint-chave').textContent = p.hintChave;
  popularModelos();
}

function popularModelos(selecionado) {
  const pid = document.getElementById('config-provedor').value;
  const sel = document.getElementById('config-modelo');
  const modelos = PROVEDORES_META[pid].modelosFallback;
  sel.innerHTML = modelos.map(m => `<option value="${m.id}">${m.displayName}</option>`).join('');
  const alvo = selecionado || (app.config?.provedor === pid ? app.config?.modelo : '');
  if (alvo && modelos.some(m => m.id === alvo)) sel.value = alvo;
}

async function carregarModelos() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim();
  const st = document.getElementById('modelos-status');
  if (!key) { st.textContent = 'Informe a chave primeiro.'; st.style.display = 'block'; return; }
  st.textContent = 'Carregando modelos…'; st.style.display = 'block';
  try {
    const lista = await PROVEDORES_META[pid].listar(key);
    const sel = document.getElementById('config-modelo');
    sel.innerHTML = lista.map(m => `<option value="${m.id}">${m.displayName}</option>`).join('');
    if (app.config?.modelo && lista.some(m => m.id === app.config.modelo)) sel.value = app.config.modelo;
    st.textContent = `✓ ${lista.length} modelo(s) disponível(is).`;
  } catch (e) { st.textContent = 'Erro: ' + e.message; }
}

async function testarConexao() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim();
  const modelo = document.getElementById('config-modelo').value;
  const st = document.getElementById('config-status-ia');
  const p = PROVEDORES_META[pid];
  st.style.display = 'block'; st.className = 'config-status teste'; st.textContent = 'Testando…';
  if (!p.regexChave.test(key)) { st.className = 'config-status erro'; st.textContent = `Chave inválida para ${p.label}.`; return; }
  try {
    const r = await chamarIAtexto({ provedor: pid, apiKey: key, modelo, prompt: 'Responda apenas com a palavra OK.' });
    st.className = 'config-status ok';
    st.textContent = r ? `✓ Conexão OK com ${p.label}.` : '✓ Conectado, mas a resposta veio vazia.';
  } catch (e) { st.className = 'config-status erro'; st.textContent = 'Falha: ' + e.message; }
}

async function salvarConfig() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim();
  const modelo = document.getElementById('config-modelo').value;
  const p = PROVEDORES_META[pid];
  if (!key) { mostrarToast('Informe a chave de API.', 'aviso'); return; }
  if (!p.regexChave.test(key)) { mostrarToast(`Chave inválida para ${p.label}.`, 'aviso'); return; }
  app.config = { ...(app.config || {}), provedor: pid, apiKey: key, modelo };
  delete app.config.geminiKey;
  await new Promise(r => chrome.storage.local.set({ config: app.config }, r));
  document.getElementById('modal-configuracoes').style.display = 'none';
  mostrarToast('✓ Configurações salvas', 'sucesso');
}

// ============================================================
//  PERFIS DE PROMPT (biblioteca compartilhada via Firebase)
// ============================================================
async function fbCarregarPerfis() {
  const res = await fetch(`${FIREBASE_URL}/vetos_prompts.json`);
  if (!res.ok) return [];
  const data = await res.json();
  if (!data) return [];
  return Object.entries(data).map(([id, p]) => ({ ...p, id }))
    .sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
}
async function fbSalvarPerfil(p) {
  const id = p.id || ('vp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const corpo = {
    nome: p.nome, texto: p.texto,
    criadoPor: p.criadoPor || 'equipe',
    criadoEm: p.criadoEm || new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };
  const res = await fetch(`${FIREBASE_URL}/vetos_prompts/${id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  return { ...corpo, id };
}
async function fbApagarPerfil(id) {
  const res = await fetch(`${FIREBASE_URL}/vetos_prompts/${id}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}
async function fbCarregarPerfilPadrao() {
  const res = await fetch(`${FIREBASE_URL}/vetos_prompt_padrao.json`);
  if (!res.ok) return null;
  return await res.json();
}
async function fbSalvarPerfilPadrao(id) {
  const res = await fetch(`${FIREBASE_URL}/vetos_prompt_padrao.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(id || null),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}
async function carregarBibliotecaPerfis() {
  const [lista, padraoId] = await Promise.all([fbCarregarPerfis(), fbCarregarPerfilPadrao()]);
  app.perfis = lista;
  app.perfilPadraoId = padraoId || null;
}

function popularSelectPerfis(selecionadoId = '') {
  const sel = document.getElementById('perfil-select');
  const opts = ['<option value="">— Novo perfil —</option>'].concat(
    (app.perfis || []).map(p => {
      const m = p.id === app.perfilPadraoId ? ' ★ (padrão)' : '';
      return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nome || '(sem nome)')}${m}</option>`;
    }));
  sel.innerHTML = opts.join('');
  sel.value = selecionadoId || '';
}
function refletirSelecaoPerfil() {
  const id = document.getElementById('perfil-select').value;
  const p = (app.perfis || []).find(x => x.id === id);
  const btnAtu = document.getElementById('btn-perfil-atualizar');
  const btnExc = document.getElementById('btn-perfil-excluir');
  const chk = document.getElementById('perfil-padrao');
  document.getElementById('perfil-nome').value = p?.nome || '';
  document.getElementById('perfil-texto').value = p?.texto || '';
  btnAtu.style.display = p ? 'inline-flex' : 'none';
  btnExc.style.display = p ? 'inline-flex' : 'none';
  chk.checked = !!p && app.perfilPadraoId === p.id;
}
function setPerfilStatus(texto, cor) {
  const el = document.getElementById('perfil-status');
  if (el) { el.textContent = texto || ''; el.style.color = cor || 'var(--text-dim)'; }
}
async function salvarPerfilNovo() {
  const nome = document.getElementById('perfil-nome').value.trim();
  const texto = document.getElementById('perfil-texto').value.trim();
  if (!nome) { setPerfilStatus('Dê um nome ao perfil.', '#f0c040'); return; }
  if (!texto) { setPerfilStatus('Escreva as instruções.', '#f0c040'); return; }
  setPerfilStatus('Salvando…');
  try {
    const salvo = await fbSalvarPerfil({ nome, texto });
    await carregarBibliotecaPerfis();
    popularSelectPerfis(salvo.id); refletirSelecaoPerfil();
    setPerfilStatus('✓ Perfil salvo.', '#3ad97d');
  } catch (e) { setPerfilStatus('Erro: ' + e.message, '#f05454'); }
}
async function atualizarPerfil() {
  const id = document.getElementById('perfil-select').value;
  if (!id) return;
  const nome = document.getElementById('perfil-nome').value.trim();
  const texto = document.getElementById('perfil-texto').value.trim();
  if (!nome || !texto) { setPerfilStatus('Nome e instruções são obrigatórios.', '#f0c040'); return; }
  const atual = (app.perfis || []).find(x => x.id === id);
  setPerfilStatus('Atualizando…');
  try {
    await fbSalvarPerfil({ id, nome, texto, criadoPor: atual?.criadoPor, criadoEm: atual?.criadoEm });
    await carregarBibliotecaPerfis();
    popularSelectPerfis(id); refletirSelecaoPerfil();
    setPerfilStatus('✓ Perfil atualizado.', '#3ad97d');
  } catch (e) { setPerfilStatus('Erro: ' + e.message, '#f05454'); }
}
async function excluirPerfil() {
  const id = document.getElementById('perfil-select').value;
  if (!id) return;
  if (!confirm('Excluir este perfil da biblioteca compartilhada? Isso afeta toda a equipe.')) return;
  setPerfilStatus('Excluindo…');
  try {
    await fbApagarPerfil(id);
    if (app.perfilPadraoId === id) { await fbSalvarPerfilPadrao(null); app.perfilPadraoId = null; }
    await carregarBibliotecaPerfis();
    popularSelectPerfis(''); refletirSelecaoPerfil();
    setPerfilStatus('Perfil excluído.', 'var(--text-dim)');
  } catch (e) { setPerfilStatus('Erro: ' + e.message, '#f05454'); }
}
async function onPerfilPadraoToggle() {
  const chk = document.getElementById('perfil-padrao');
  const id = document.getElementById('perfil-select').value;
  if (chk.checked) {
    if (!id) { chk.checked = false; setPerfilStatus('Salve o perfil antes de defini-lo como padrão.', '#f0c040'); return; }
    try { await fbSalvarPerfilPadrao(id); app.perfilPadraoId = id; popularSelectPerfis(id); setPerfilStatus('✓ Definido como padrão da equipe.', '#3ad97d'); }
    catch (e) { chk.checked = false; setPerfilStatus('Erro: ' + e.message, '#f05454'); }
  } else if (app.perfilPadraoId === id) {
    try { await fbSalvarPerfilPadrao(null); app.perfilPadraoId = null; popularSelectPerfis(id); setPerfilStatus('Padrão da equipe removido.', 'var(--text-dim)'); }
    catch (e) { chk.checked = true; setPerfilStatus('Erro: ' + e.message, '#f05454'); }
  }
}

// ============================================================
//  PAUTAS DE SESSÃO (agendas do CN: vetos + PLNs + MPVs) — Firebase
// ============================================================
function leanVeto(v) {
  const { aberto, resumindo, resumindoProjeto, resumindoRazoes, carregandoDetalhe,
          razoesTexto, _progresso, _resumosPendentes, _verificando, ...rest } = v;
  return rest;   // razoesTexto (PDF) é transitório — não vai pro Firebase/cache
}
function leanPln(p) {
  const { resumindoAnalise, aberto, _verificando, ...rest } = p;
  return rest;
}

// Lê SÓ o índice leve de metadados das pautas (não baixa as pautas inteiras).
async function fbCarregarSessoes() {
  const res = await fetch(`${FIREBASE_URL}/${PAUTAS_META}.json`);
  const data = res.ok ? await res.json() : null;
  if (!data) return [];
  return Object.entries(data).map(([id, s]) => ({ id, ...s }))
    .sort((a, b) => chaveDataSessao(b).localeCompare(chaveDataSessao(a)) || String(b.criadoEm || '').localeCompare(String(a.criadoEm || '')));
}
/**
 * Chave de ordenação da sessão: a data dela em AAAA-MM-DD. O campo `data` vem como "12/11/2026", e a
 * comparação do texto puro ordenava pelo DIA — "18/06/2026" ficava acima de "12/11/2026" (a mais antiga no
 * topo). Sem data, vale a de importação.
 */
function chaveDataSessao(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(s.data || ''));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(s.data || s.criadoEm || '').slice(0, 10);
}

async function fbSalvarPauta(pauta) {
  const vetosMap = {}; (pauta.vetos || []).forEach(v => { vetosMap[v.key] = leanVeto(v); });
  const plnsMap = {};  (pauta.plns  || []).forEach(p => { plnsMap[p.key]  = leanPln(p);  });
  const corpo = {
    nome: pauta.nome, data: pauta.data || '', pautaId: pauta.pautaId || '',
    criadoPor: 'equipe', criadoEm: pauta.criadoEm || new Date().toISOString(),
    atualizadoEm: new Date().toISOString(), vetos: vetosMap, plns: plnsMap,
  };
  const res = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${pauta.id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  fetch(`${FIREBASE_URL}/${PAUTAS_META}/${pauta.id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome: corpo.nome, data: corpo.data, criadoEm: corpo.criadoEm, atualizadoEm: corpo.atualizadoEm,
      totalVetos: Object.keys(vetosMap).length, totalPlns: Object.keys(plnsMap).length }),
  }).catch(() => {});
}

// Mantém o nome (usado por persistirResumo) — agora grava o veto na pauta ativa.
async function fbSalvarVetoSessao(id, veto) {
  const r = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${id}/vetos/${veto.key}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(leanVeto(veto)),
  });
  if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
  const agora = JSON.stringify(new Date().toISOString());
  fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${id}/atualizadoEm.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: agora }).catch(() => {});
  fetch(`${FIREBASE_URL}/${PAUTAS_META}/${id}/atualizadoEm.json`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: agora }).catch(() => {});
}

async function fbSalvarPlnPauta(id, pln) {
  const r = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${id}/plns/${pln.key}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(leanPln(pln)),
  });
  if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
}

async function fbApagarPauta(id) {
  const res = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${id}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  // O espelho de índice é best-effort nas GRAVAÇÕES, mas na exclusão não pode
  // ser: sobrando o registro em PAUTAS_META, a pauta reaparece na barra lateral
  // sem conteúdo nenhum (varredura de 14/09/2026). Aqui se espera e se avisa.
  try {
    const r = await fetch(`${FIREBASE_URL}/${PAUTAS_META}/${id}.json`, { method: 'DELETE' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    mostrarToast(`Pauta apagada, mas o índice não: ela pode reaparecer vazia na lista (${e.message}).`, 'aviso');
  }
}

async function carregarSessoes() {
  app.sessoes = await fbCarregarSessoes();
}

function renderSidebar() {
  const atual = document.getElementById('cn-sessao-atual');
  const btnVivo = document.getElementById('btn-sessao-vivo');
  if (app.sessaoAtiva) {
    atual.textContent = `📁 ${app.sessaoAtiva.nome}`;
    atual.classList.remove('empty');
    btnVivo.style.display = 'block';
  } else {
    atual.textContent = 'Vetos em tramitação (ao vivo)';
    btnVivo.style.display = 'none';
  }
  const lista = document.getElementById('cn-pautas-lista');
  if (!lista) return;
  if (!app.sessoes.length) {
    lista.innerHTML = '<div class="empty-state"><p>Nenhuma pauta importada</p></div>';
    return;
  }
  lista.innerHTML = app.sessoes.map(s => {
    const tot = `${s.totalVetos || 0} veto(s) · ${s.totalPlns || 0} PLN/MPV`;
    const ativa = app.sessaoAtiva?.id === s.id ? ' ativa' : '';
    return `<div class="cn-sessao-item${ativa}" data-pauta="${s.id}">
      <div class="cn-sessao-item-info">
        <div class="cn-sessao-item-nome">${escapeHtml(s.nome || '(sem nome)')}</div>
        <div class="cn-sessao-item-data">${escapeHtml(s.data || '')}${s.data ? ' · ' : ''}${tot}</div>
      </div>
      <button class="cn-sessao-item-del" data-pauta-del="${s.id}" title="Excluir pauta">✕</button>
    </div>`;
  }).join('');
  lista.querySelectorAll('[data-pauta]').forEach(el =>
    el.addEventListener('click', () => abrirPauta(el.dataset.pauta)));
  lista.querySelectorAll('[data-pauta-del]').forEach(b =>
    b.addEventListener('click', e => excluirPauta(b.dataset.pautaDel, e)));
}

async function abrirPauta(id) {
  if (app.editando) fecharEdicao(true);
  mostrarToast('Carregando pauta…', '');
  try {
    const res = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/${id}.json`);
    const s = res.ok ? await res.json() : null;
    if (!s) throw new Error('Pauta não encontrada.');
    // RTDB não guarda arrays vazios (voltam como undefined) e pode devolver
    // arrays como objeto — normaliza para evitar quebra no render/impressão.
    const arr = x => Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.values(x) : []);
    const vetos = (s.vetos ? Object.values(s.vetos) : []).map(v => ({
      ...v,
      dispositivos: arr(v.dispositivos),
      razoesGrupos: arr(v.razoesGrupos),
      interessados: arr(v.interessados),
      aberto: false, resumindo: false, carregandoDetalhe: false,
    }));
    vetos.sort((a, b) => (b.ano - a.ano) || (b.num - a.num));
    app.vetos = vetos;
    const plns = s.plns ? Object.values(s.plns) : [];
    plns.sort((a, b) => (a.sigla || '').localeCompare(b.sigla || '') || (a.num - b.num));
    app.sessaoAtiva = { id, nome: s.nome, data: s.data,
      vetoKeys: new Set(vetos.map(v => v.key)),   // só estes vetos podem ser gravados na pauta
      plns: plns.map(p => ({ ...p, interessados: arr(p.interessados), aberto: false, resumindoAnalise: false })) };
    app.selecionados.clear();
    renderSidebar();
    renderLista();
    mostrarToast(`Pauta "${s.nome}" carregada.`, 'sucesso');
  } catch (e) { mostrarToast('Erro ao carregar pauta: ' + e.message, 'erro'); }
}

async function voltarAoVivo() {
  if (app.editando) fecharEdicao(true);
  app.sessaoAtiva = null;
  renderSidebar();
  const cache = await carregarCacheLocal();
  if (cache?.vetos?.length) {
    app.vetos = cache.vetos.map(v => ({ ...v, aberto: false }));
    await mesclarResumosFirebase();
    renderLista();
    marcarSyncInicial();
  } else {
    carregarListaVetos(false);
  }
  mostrarToast('Voltou aos vetos em tramitação (ao vivo).', '');
}

async function excluirPauta(id, ev) {
  ev?.stopPropagation();
  const s = app.sessoes.find(x => x.id === id);
  if (!confirm(`Excluir a pauta "${s?.nome || id}"? Isso afeta toda a equipe.`)) return;
  try {
    await fbApagarPauta(id);
    if (app.sessaoAtiva?.id === id) await voltarAoVivo();
    await carregarSessoes();
    renderSidebar();
    mostrarToast('Pauta excluída.', '');
  } catch (e) { mostrarToast('Erro ao excluir: ' + e.message, 'erro'); }
}

// ---------- Importação da pauta (agenda do CN) ----------
function abrirModalImportar() {
  document.getElementById('import-url').value = '';
  setImportStatus('');
  document.getElementById('modal-importar').style.display = 'flex';
  const di = document.getElementById('import-data');
  di.value = new Date().toISOString().slice(0, 10);   // hoje
  listarSessoesPorData(di.value);
}
function setImportStatus(t, c) {
  const el = document.getElementById('import-status');
  if (el) { el.textContent = t || ''; el.style.color = c || 'var(--text-dim)'; }
}

function mesAnoLabel(iso) {
  const [a, m] = (iso || '').split('-');
  const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  return `${meses[(+m) - 1] || m}/${a}`;
}

// Lê as sessões do mês da data escolhida (endpoint da agenda) e lista as
// deliberativas (Conjuntas), destacando a do dia selecionado.
async function listarSessoesPorData(iso) {
  const box = document.getElementById('cn-sessoes-recentes');
  if (!iso) { box.innerHTML = '<div class="empty-state"><p>Escolha uma data.</p></div>'; return; }
  box.innerHTML = `<div class="empty-state"><p><span class="cn-spinner"></span> Buscando sessões de ${mesAnoLabel(iso)}…</p></div>`;
  try {
    const doc = new DOMParser().parseFromString(await fetchHtml(`${AGENDA_RESOURCE}&${AGENDA_NS}d=${iso}`), 'text/html');
    const ano = (iso.match(/^(\d{4})/) || [])[1] || '';
    const diaSel = iso.slice(5);   // "MM-DD"
    const itens = []; const vistos = new Set();
    doc.querySelectorAll('a[href*="/-/pauta/"]').forEach(a => {
      const m = (a.getAttribute('href') || '').match(/\/pauta\/(\d+)/); if (!m) return;
      const id = m[1]; if (vistos.has(id)) return;
      const linktxt = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (!/conjunta|deliberativa/i.test(linktxt)) return;   // só deliberativas (têm vetos/PLNs)
      const btxt = (a.closest('div')?.textContent || linktxt).replace(/\s+/g, ' ').trim();
      const dm = btxt.match(/\b(\d{2})\/(\d{2})\b/) || [];
      vistos.add(id);
      itens.push({
        id, ddmm: dm[0] || '',
        tipo: /conjunta/i.test(linktxt) ? 'Sessão Conjunta' : 'Sessão Deliberativa',
        // O número da sessão vem colado ao indicador ("23ª Sessão"). Sessão só convocada ainda não tem número, e o que
        // antecede "Sessão" é o horário: "10h00 Sessão Conjunta" saía como "00ª Sessão Conjunta" (pauta 608480, 10/12/2026).
        ordinal: (btxt.match(/(\d+)[^\s\d/]{1,2}\s*Sess/i) || [])[1] || '',
        status: (linktxt.match(/\b(Encerrada|Em andamento|Convocada|Aberta|Cancelada|Suspensa|Adiada)\b/i) || [])[1] || '',
        noDia: !!(dm[1] && dm[2] && `${dm[2]}-${dm[1]}` === diaSel),
      });
    });
    if (!itens.length) {
      box.innerHTML = `<div class="empty-state"><p>Nenhuma Sessão Conjunta em ${mesAnoLabel(iso)}. Tente outro mês ou cole a URL abaixo.</p></div>`;
      return;
    }
    itens.sort((a, b) => (a.ddmm || '').localeCompare(b.ddmm || ''));
    box.innerHTML = itens.map(s => `<div class="cn-sessao-item${s.noDia ? ' ativa' : ''}" data-rec="${s.id}">
      <div class="cn-sessao-item-info">
        <div class="cn-sessao-item-nome">${s.ordinal ? s.ordinal + 'ª ' : ''}${s.tipo}${s.status ? ' · ' + s.status : ''}</div>
        <div class="cn-sessao-item-data">${s.ddmm}${ano ? '/' + ano : ''} · pauta ${s.id}</div>
      </div>
    </div>`).join('');
    box.querySelectorAll('[data-rec]').forEach(el => el.addEventListener('click', () => importarPauta(el.dataset.rec)));
  } catch (e) {
    box.innerHTML = `<div class="empty-state"><p>Não foi possível listar (${escapeHtml(e.message)}). Cole a URL abaixo.</p></div>`;
  }
}

function labelAgenda(corpo) {
  const m = corpo.match(/^(?:\(MSG[^)]*\)\s*)?(.*?)\s*(?:Vota[çc][aã]o|Discuss[aã]o),\s*em turno/i);
  return (m ? m[1] : corpo).replace(/\s+/g, ' ').trim().slice(0, 160);
}

/**
 * PRN (Projeto de Resolução do Congresso Nacional): o corpo da pauta não traz rótulo antes de "Discussão" — o que
 * ele faz vem depois de "que": "…nº 1, de 2024, do Senador Eduardo Gomes e outros, que cria a Comissão Mista
 * Permanente…" (pauta 609730, 17/12/2026). Devolve { titulo, autor }.
 */
function labelPrn(corpo) {
  const m = String(corpo || '').replace(/\s+/g, ' ').match(/Projeto de Resolu[çc][ãa]o do Congresso Nacional n[ºo°.]*\s*\d+,?\s*de\s*\d{4},\s*(.*?),?\s+que\s+(.+)$/i);
  if (!m) return { titulo: '', autor: '' };
  const autor = m[1].replace(/^d[oa](?:\(a\))?\s*/i, '').replace(/^[\s,]+|[\s,]+$/g, '').trim();
  let t = m[2].replace(/\s*[×]\s.*$/, '').trim();
  const ponto = t.search(/\.(\s|$)/); if (ponto > 0) t = t.slice(0, ponto);
  t = _detalheCurto(t.replace(/[,;]?\s*e d[áa] outras provid[êe]ncias$/i, ''), 160);
  return { titulo: t ? t.charAt(0).toUpperCase() + t.slice(1) : '', autor };
}
/** Sigla do item pelo título da pauta ("PROJETO DE LEI DO CONGRESSO NACIONAL Nº 2, DE 2026" → PLN); '' se não for PLN/MPV/PRN. */
function siglaDoTituloCN(t) {
  if (/MEDIDA PROVIS/i.test(t)) return 'MPV';
  if (/PROJETO DE LEI DO CONGRESSO NACIONAL/i.test(t)) return 'PLN';
  if (/PROJETO DE RESOLU[ÇC][ÃA]O DO CONGRESSO NACIONAL/i.test(t)) return 'PRN';
  return '';
}

// Extrai os itens deliberativos (vetos + PLNs + MPVs + PRNs) da página da pauta. Os PRNs vão na mesma lista dos
// PLNs (`plns`, tipo "prn"): são matérias com página no Congresso e análise por IA, como eles — com prompt próprio.
function parsePautaHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const titulo = (doc.querySelector('h1')?.textContent || doc.title || 'Sessão Conjunta').replace(/\s+/g, ' ').trim();
  const data = (doc.body.textContent.match(/\b(\d{2}\/\d{2}\/\d{4})\b/) || [])[1] || '';
  const vetos = [], plns = []; const vistos = new Set();
  doc.querySelectorAll('.accordion-group').forEach(g => {
    const tit = g.querySelector('.titulo-materia'); if (!tit) return;
    const t = tit.textContent.replace(/\s+/g, ' ').trim();
    const corpo = (g.querySelector('.accordion-conteudo, .accordion-inner')?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!/em turno [úu]nico/i.test(corpo)) return;     // ignora sub-acordeões (votação por dispositivo etc.)
    const mnum = t.match(/N[ºo°]\s*(\d+)[,\s]+DE\s+(\d{4})/i); if (!mnum) return;
    const num = +mnum[1], ano = +mnum[2];
    if (/VETO/i.test(t)) {
      const key = `v${num}-${ano}`; if (vistos.has(key)) return; vistos.add(key);
      vetos.push({ numero: `${num}/${ano}`, num, ano, tipo: /TOTAL/i.test(t) ? 'Total' : 'Parcial',
        detalheUrl: urlDetalheVeto(g.querySelector('a[href*="veto/detalhe"]')?.href || ''), assunto: '' });
    } else if (siglaDoTituloCN(t)) {
      const sigla = siglaDoTituloCN(t);
      const key = `${sigla.toLowerCase()}-${num}-${ano}`; if (vistos.has(key)) return; vistos.add(key);
      const prn = sigla === 'PRN' ? labelPrn(corpo) : null;
      plns.push({ tipo: sigla.toLowerCase(), sigla, numero: `${num}/${ano}`, num, ano, key,
        titulo: prn ? prn.titulo : labelAgenda(corpo), materiaUrl: g.querySelector('a[href*="/materia/"]')?.href || '' });
    }
  });
  return { titulo, data, vetos, plns, cabecalho: itensDoCabecalho(doc.body.textContent, +(data.slice(-4)) || null) };
}

/**
 * Itens da pauta pelo CABEÇALHO da sessão. A convocação prévia sai, às vezes, só com ele — "Destinada à
 * deliberação dos Projetos de Lei do Congresso Nacional nºs 1, 3, 4, … 33 e 35 de 2026; e à eleição de membro
 * do Conselho de Comunicação Social." (pauta 596834, 11/11/2026) —, e as matérias uma a uma entram depois.
 * Formas medidas nas pautas 596834, 574056 e 538947: "do Veto nº 9 de 2023", "dos Vetos nºs 10 e 12 de 2024",
 * faixas ("22 a 25"), anos diferentes no mesmo trecho ("5 e 29 de 2025 e 31 de 2024"), dispositivos entre
 * parênteses (ignorados) e trecho sem o ano ("dos Vetos nºs 1, 2, 4 … 18;"), que fica com o ano do trecho
 * seguinte do mesmo tipo — ou, sem nenhum, com o da sessão (listado em `deduzidos`).
 * Devolve { vetos: [{ num, ano }], plns: [{ sigla, num, ano }], deduzidos: ['VET 1/2026', …] }.
 */
function itensDoCabecalho(texto, anoSessao) {
  const out = { vetos: [], plns: [], deduzidos: [] };
  const t = String(texto || '').replace(/\s+/g, ' ');
  const m = t.match(/Destinad[ao]\s+[àa]\s+delibera[çc][ãa]o\s+(.*?)(?:\s×|\sSess[õo]es do Congresso|\.\s|$)/i);
  if (!m) return out;
  const pend = { veto: [], pln: [], mpv: [], prn: [] };
  const vistos = new Set();
  const pôr = (tipo, num, ano, deduzido) => {
    const k = `${tipo}-${num}-${ano}`;
    if (vistos.has(k)) return;
    vistos.add(k);
    if (tipo === 'veto') out.vetos.push({ num, ano });
    else out.plns.push({ sigla: tipo.toUpperCase(), num, ano });
    if (deduzido) out.deduzidos.push(`${tipo === 'veto' ? 'VET' : tipo.toUpperCase()} ${num}/${ano}`);
  };
  let tipoAnterior = null;
  for (let trecho of m[1].split(';')) {
    trecho = trecho.replace(/\([^)]*\)/g, ' ');   // "(dispositivos 1 a 3, 5 a 53 …)"
    // por extenso ou abreviado: "dos PLNs nºs 2 (PLDO 2027), 5 … de 2026; e dos PRNs nºs 1 de 2024 e 1 de 2026" (pauta 609730)
    let tipo = /\bVetos?\b/i.test(trecho) ? 'veto' : /Projetos? de Lei do Congresso Nacional|\bPLNs?\b/i.test(trecho) ? 'pln'
      : /Medidas? Provis[óo]rias?|\bMPVs?\b/i.test(trecho) ? 'mpv'
      : /Projetos? de Resolu[çc][ãa]o do Congresso Nacional|\bPRNs?\b/i.test(trecho) ? 'prn' : null;
    // trecho que só continua a lista anterior: "dos Vetos nºs 14 de 2023 …; 18, 24 … e 39 de 2024; 13 … de 2025; e 1 … de 2026;"
    if (!tipo && /^\s*(?:e\s+)?\d/.test(trecho)) tipo = tipoAnterior;
    tipoAnterior = tipo;
    if (!tipo) continue;   // "eleição de membro do Conselho de Comunicação Social" etc.
    const re = /\bde\s+(\d{4})\b|(\d+)(?:\s+a\s+(\d+))?/g;
    let x;
    while ((x = re.exec(trecho))) {
      if (x[1]) { for (const n of pend[tipo].splice(0)) pôr(tipo, n, +x[1], false); continue; }
      const a = +x[2], b = x[3] ? +x[3] : a;
      if (b >= a && b - a <= 200) for (let n = a; n <= b; n++) pend[tipo].push(n);
    }
  }
  if (anoSessao) for (const tipo of Object.keys(pend)) for (const n of pend[tipo].splice(0)) pôr(tipo, n, anoSessao, true);
  return out;
}

/** Endereço da matéria (PLN/MPV) no site do Congresso, pelo código dela nos Dados Abertos do Senado (é o mesmo id). */
async function materiaUrlNoSenado(sigla, num, ano) {
  const r = await fetch(`https://legis.senado.leg.br/dadosabertos/materia/pesquisa/lista?sigla=${encodeURIComponent(sigla)}&numero=${num}&ano=${ano}`,
    { headers: { Accept: 'application/json' }, signal: _abort.signal });
  if (!r.ok) throw new Error(`HTTP ${r.status} nos Dados Abertos do Senado`);
  const achar = (o, k) => {
    if (o && typeof o === 'object') {
      if (k in o) return o[k];
      for (const v of Object.values(o)) { const y = achar(v, k); if (y !== undefined) return y; }
    }
    return undefined;
  };
  const lista = [].concat(achar(await r.json(), 'Materia') || []);
  const mat = lista.find(x => x && String(x.Sigla).toUpperCase() === sigla && +x.Numero === +num && +x.Ano === +ano);
  return mat && mat.Codigo ? `https://www.congressonacional.leg.br/materias/pesquisa/-/materia/${mat.Codigo}` : '';
}

/**
 * Reimportar a mesma pauta (a convocação prévia, depois a pauta completa) não pode apagar o que a equipe já
 * fez nela: as análises dos PLNs, os resumos e razões dos vetos e os deputados interessados ficam.
 */
function herdarDaPautaAnterior(item, antigo) {
  if (!antigo) return item;
  const arr = x => (Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.values(x) : []));
  for (const c of ['analise', 'analiseMeta', 'resumoProjeto', 'razoesProjeto', 'razoesPdfUrl', 'resumoMeta', 'refsSuspeitas', 'verificacaoIA']) {
    if (antigo[c] && !item[c]) item[c] = antigo[c];
  }
  if (!arr(item.interessados).length && arr(antigo.interessados).length) item.interessados = arr(antigo.interessados);
  if (!arr(item.razoesGrupos).length && arr(antigo.razoesGrupos).length) item.razoesGrupos = arr(antigo.razoesGrupos);
  const resumos = new Map(arr(antigo.dispositivos).filter(d => d && d.resumo).map(d => [d.codigo, d.resumo]));
  if (resumos.size) {
    if (arr(item.dispositivos).length) item.dispositivos.forEach(d => { if (!d.resumo && resumos.has(d.codigo)) d.resumo = resumos.get(d.codigo); });
    else { item.dispositivos = arr(antigo.dispositivos); if (antigo.detalheCarregado) item.detalheCarregado = true; }
  }
  return item;
}

async function parseMateria(url) {
  const doc = new DOMParser().parseFromString(await fetchHtml(url), 'text/html');
  const meta = n => (doc.querySelector(`meta[name="${n}"]`)?.getAttribute('content') || '').replace(/\s+/g, ' ').trim();
  const par = acharParecer(doc);
  // PRN de autoria coletiva traz em sf_autor os 117 nomes (PRN 1/2024): aí vale o resumido ("Senador Eduardo Gomes e outros")
  const autorCompleto = meta('sf_autor'), autorResumido = meta('sf_autor_resumido');
  return { ementa: meta('sf_ementa'), autor: (autorCompleto.length > 200 && autorResumido) ? autorResumido : (autorCompleto || autorResumido), apelido: meta('sf_apelido'), parecerUrl: par.url, parecerRotulo: par.rotulo };
}
// Escolhe, entre os documentos da matéria, o de maior conteúdo de MÉRITO para
// a IA analisar. Casa pelo rótulo do PRÓPRIO link (limpo: "Relatório
// Legislativo", "Parecer de Plenário", "Calendário"…), evitando o contexto do
// container, que "vazava" a palavra "parecer" do Calendário (cuja descrição
// fala em "encaminhamento do parecer") — causando análises do documento errado.
function acharParecerUrl(doc) { return acharParecer(doc).url; }
/** O documento escolhido e o RÓTULO dele ("Parecer de Plenário", "Relatório Legislativo"…): o prompt do PLN
 *  precisa saber se é parecer aprovado, parecer de Plenário ou relatório ainda não votado. */
function acharParecer(doc) {
  const links = [...doc.querySelectorAll('a[href*="sdleg-getter/documento"]')];
  if (!links.length) return { url: '', rotulo: '' };
  const rot = a => (a.textContent || '').replace(/\s+/g, ' ').trim();
  const txt = a => (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  // Nunca usar documentos procedimentais/sem mérito.
  const proibido = a => /calend[áa]rio|quadro comparativo|reda[çc][ãa]o/.test(txt(a));
  // Preferência decrescente de conteúdo de mérito.
  const criterios = [
    t => /parecer de plen[áa]rio/.test(t),
    t => /\bparecer\b|\bpar \d+\/\d{4}\b/.test(t),   // "PAR 63/2026 - Relatório Geral": o parecer da comissão
    t => /relat[óo]rio/.test(t),
    t => /nota informativa|nota t[ée]cnica/.test(t),
    t => /projeto de lei|projeto de resolu|^pln\b|^prn\b|texto inicial|avulso/.test(t),
  ];
  for (const ok of criterios) {
    const alvo = links.find(a => !proibido(a) && ok(txt(a)));
    if (alvo) return { url: alvo.href, rotulo: rot(alvo) };
  }
  const alvo = links.find(a => !proibido(a)) || links[0];
  return { url: alvo.href, rotulo: rot(alvo) };
}

/** O que o documento do PLN É, para a análise não atribuir à CMO o que ela não decidiu. CASO PARALELO no
 *  Plenário (PL 2475/2025): o parecer do relator em Plenário virou "a CCJC aprovou". */
function naturezaDocPln(rotulo) {
  const t = String(rotulo || '').toLowerCase();
  if (/parecer de plen[áa]rio/.test(t)) return 'O documento é PARECER DE PLENÁRIO: proferido em Plenário pelo(a) relator(a), em nome da CMO, porque a comissão não votou a matéria. Escreva "o(a) relator(a), em Plenário, pela CMO, …" — nunca "a CMO aprovou".';
  if (/\bparecer\b|\bpar \d+\/\d{4}\b/.test(t)) return 'O documento é um PARECER. Diga que a CMO o aprovou SOMENTE se o próprio documento declarar a aprovação; caso contrário, atribua a conclusão ao(à) relator(a).';
  if (/relat[óo]rio/.test(t)) return 'O documento é o RELATÓRIO do(a) relator(a), ainda não votado: trate tudo como PROPOSTA do(a) relator(a) ("o relator propõe") — nunca como decisão da CMO.';
  if (/nota (informativa|t[ée]cnica)/.test(t)) return 'O documento é NOTA TÉCNICA/INFORMATIVA de consultoria, não parecer: não atribua posição a relator(a) nem à CMO.';
  if (/projeto|texto inicial|avulso|^pln\b/.test(t)) return 'O documento é o TEXTO DO PROJETO (não há parecer anexado): descreva o que o projeto propõe, sem atribuir posição a relator(a) nem à CMO.';
  return 'Não afirme que a CMO ou o Plenário aprovou algo que o documento não declare; o que for do(a) relator(a), atribua a ele(a).';
}
/** O mesmo, para o PRN: projeto de resolução não passa pela CMO. */
function naturezaDocPrn(rotulo) {
  const t = String(rotulo || '').toLowerCase();
  if (/parecer de plen[áa]rio/.test(t)) return 'O documento é PARECER DE PLENÁRIO, proferido pelo(a) relator(a) em Plenário: escreva "o(a) relator(a), em Plenário, …" — nunca "o Congresso aprovou" nem "a comissão aprovou".';
  if (/\bparecer\b/.test(t)) return 'O documento é um PARECER. Diga que uma comissão o aprovou SOMENTE se o próprio documento declarar a aprovação; caso contrário, atribua a conclusão ao(à) relator(a).';
  if (/relat[óo]rio/.test(t)) return 'O documento é o RELATÓRIO do(a) relator(a), ainda não votado: trate o que ele muda como PROPOSTA do(a) relator(a) ("o relator propõe") — nunca como decisão de comissão ou do Plenário.';
  if (/projeto|texto inicial|avulso|^prn\b/.test(t)) return 'O documento é o TEXTO DO PROJETO (não há parecer anexado): descreva o que o projeto propõe, sem atribuir posição a relator(a) nem a comissão.';
  return 'Não afirme que uma comissão ou o Plenário aprovou algo que o documento não declare; o que for do(a) relator(a), atribua a ele(a).';
}

async function importarPauta(url) {
  const id = (String(url).match(/\/pauta\/(\d+)/) || String(url).match(/(\d{4,})/) || [])[1];
  if (!id) { setImportStatus('URL ou ID inválido.', '#f0c040'); return; }
  resetAbort();
  setImportStatus('Baixando a pauta…');
  try {
    const p = parsePautaHtml(await fetchHtml(PAUTA_BASE_URL + id));
    // O cabeçalho completa o que a página ainda não lista uma a uma (convocação prévia).
    const cab = p.cabecalho || { vetos: [], plns: [], deduzidos: [] };
    let doCabecalho = 0;
    for (const x of cab.vetos) {
      if (p.vetos.some(v => v.num === x.num && v.ano === x.ano)) continue;
      p.vetos.push({ numero: `${x.num}/${x.ano}`, num: x.num, ano: x.ano, tipo: '', detalheUrl: '', assunto: '' });
      doCabecalho++;
    }
    for (const x of cab.plns) {
      if (p.plns.some(q => q.sigla === x.sigla && q.num === x.num && q.ano === x.ano)) continue;
      p.plns.push({ tipo: x.sigla.toLowerCase(), sigla: x.sigla, numero: `${x.num}/${x.ano}`, num: x.num, ano: x.ano,
        key: `${x.sigla.toLowerCase()}-${x.num}-${x.ano}`, titulo: '', materiaUrl: '', doCabecalho: true });
      doCabecalho++;
    }
    if (!p.vetos.length && !p.plns.length) throw new Error('Nenhum veto/PLN encontrado nessa pauta, nem no cabeçalho da sessão (verifique se é uma Sessão Conjunta).');
    const total = p.vetos.length + p.plns.length; let feito = 0;
    // A mesma pauta já importada (a convocação prévia): o que a equipe fez nela fica.
    let anterior = null;
    try { const r = await fetch(`${FIREBASE_URL}/${PAUTAS_PATH}/p_${id}.json`); if (r.ok) anterior = await r.json(); } catch (_) {}
    const antigoDe = (grupo, key) => (anterior && anterior[grupo] ? anterior[grupo][key] : null) || null;

    // O Relatório oficial de Vetos em Tramitação (PDF) é a fonte autoritativa do
    // detalheUrl (+ cor/qtd/sobrestamento) de cada veto pautado: casamos por número.
    // O link que a página da pauta traz só vale para o veto que não está no relatório.
    let mapaVivo = new Map();
    try {
      const vivos = await parsePdfVetos(await baixarArrayBuffer(PDF_VETOS_URL));
      mapaVivo = new Map(vivos.map(v => [v.key, v]));
    } catch (e) { console.warn('[congresso] lista oficial de vetos indisponível no import:', e.message); }

    // Teor já analisado pela equipe (resumos/razões dos vetos ao vivo) para
    // herdar na pauta sem reanalisar — mesma chave (num-ano) dos vetos.
    let resumosVivos = {};
    try {
      const r = await fetch(`${FIREBASE_URL}/vetos_resumos.json`);
      if (r.ok) resumosVivos = (await r.json()) || {};
    } catch (e) { console.warn('[congresso] resumos compartilhados indisponíveis no import:', e.message); }

    const vetos = [];
    for (const it of p.vetos) {
      setImportStatus(`Carregando itens… ${++feito}/${total}`);
      const vivo = mapaVivo.get(`${it.num}-${it.ano}`);
      // Base: o veto da lista oficial (traz detalheUrl/cor/qtd/sobresta). Sem
      // correspondência, cai no stub mínimo a partir do que a pauta forneceu.
      const v = vivo
        ? { ...vivo, aberto: false, resumindo: false, carregandoDetalhe: false }
        : construirVeto({ numero: it.numero, num: it.num, ano: it.ano, materia: '', assunto: it.assunto || '', sobresta: '', data: '', qtdRaw: '', cor: '', detalheUrl: it.detalheUrl });
      if (it.tipo) v.tipo = it.tipo;          // a pauta confirma Total/Parcial
      if (it.assunto) v.assunto = it.assunto;
      if (it.detalheUrl && !v.detalheUrl) v.detalheUrl = it.detalheUrl;   // o da pauta, só na falta do oficial
      try { await carregarDetalhe(v); } catch (_) {}
      aplicarResumoCompartilhado(v, resumosVivos[v.key]);   // herda o teor já analisado
      // Assunto do card derivado da ementa (a agenda não traz um rótulo curto p/ vetos).
      if ((!v.assunto || v.assunto === '(sem assunto)') && v.ementa) v.assunto = v.ementa.replace(/^Veto\s+(parcial|total|integral)\s+aposto\s+ao\s+/i, '').slice(0, 140);
      herdarDaPautaAnterior(v, antigoDe('vetos', v.key));
      vetos.push(v);
    }
    const plns = [];
    for (const it of p.plns) {
      setImportStatus(`Carregando itens… ${++feito}/${total}`);
      const pln = { ...it, ementa: '', autor: '', parecerUrl: '', analise: '', analiseMeta: null, interessados: [], resumindoAnalise: false, aberto: false };
      // lida do cabeçalho: a página da matéria vem pelo código dela nos Dados Abertos do Senado
      if (!pln.materiaUrl) { try { pln.materiaUrl = await materiaUrlNoSenado(pln.sigla, pln.num, pln.ano); } catch (e) { if (isAbort(e)) throw e; } }
      if (pln.materiaUrl) { try { Object.assign(pln, await parseMateria(pln.materiaUrl)); } catch (_) {} }
      herdarDaPautaAnterior(pln, antigoDe('plns', pln.key));
      plns.push(pln);
    }
    setImportStatus('Salvando…');
    const pauta = { id: 'p_' + id, pautaId: id, nome: p.titulo + (p.data ? ` — ${p.data}` : ''), data: p.data, vetos, plns,
      criadoEm: (anterior && anterior.criadoEm) || new Date().toISOString() };
    await fbSalvarPauta(pauta);
    await carregarSessoes();
    document.getElementById('modal-importar').style.display = 'none';
    await abrirPauta(pauta.id);
    const semMateria = plns.filter(q => !q.materiaUrl).map(q => `${q.sigla} ${q.numero}`);
    mostrarToast(`✓ Pauta importada: ${p.vetos.length} veto(s) + ${p.plns.length} ${rotuloItensCN(p.plns)}`
      + (doCabecalho ? ` — ${doCabecalho} lido(s) do cabeçalho da sessão (a página ainda não lista as matérias uma a uma; importe de novo quando listar)` : '')
      + (cab.deduzidos.length ? ` · ano deduzido: ${cab.deduzidos.join(', ')}` : '')
      + (semMateria.length ? ` · sem a página da matéria: ${semMateria.join(', ')}` : '') + '.',
      doCabecalho || semMateria.length || cab.deduzidos.length ? 'aviso' : 'sucesso');
  } catch (e) { setImportStatus('Erro: ' + e.message, '#f05454'); }
}

// ---------- Análise de PLN/MPV por IA (lê o Parecer de Plenário) ----------
// ============================================================
//  DOCUMENTO GRANDE DEMAIS PARA IR COMO PDF
// ============================================================
// O parecer da CMO ao PLDO 2027 (PAR 63/2026, PLN 2/2026) tem 792 páginas: 28 de relatório e voto, o texto do
// substitutivo, os anexos, as listas de emendas, duas complementações de voto, o texto final e a página da
// conclusão. A API da Anthropic aceita 600 páginas de PDF por requisição (100 nos modelos de janela menor), a da
// OpenAI 100 e a do Gemini 1.000 — e a análise do PLN, um resumo de um ou dois parágrafos, não saía (10/12/2026).
//
// Quando o PDF não cabe, vai o TEXTO das páginas de mérito: a abertura (relatório e voto, até começar o texto
// normativo), as complementações de voto e a página em que a comissão declara o que aprovou. O texto normativo e os
// anexos ficam de fora, e isso é REGISTRADO na análise (quais páginas foram lidas, de quantas), em vez de suposto.
const LIMITE_PDF_BYTES_CN = 12 * 1024 * 1024;     // ~16 MB depois do base64 (o mesmo teto do módulo de Orçamento)
const RECORTE_MAX_CHARS = 400000;                 // ~100 mil tokens
const RECORTE_ABERTURA_CHARS = 250000, RECORTE_COMPL_CHARS = 120000, RECORTE_COMPL_PAGINAS = 25;

function limitePaginasPdf(provedor, modelo) {
  if (provedor === 'openai') return 100;
  if (provedor === 'anthropic') return /claude-(?:fable|mythos)|opus-(?:4-[6-9]|[5-9])|sonnet-(?:4-[6-9]|[5-9])|haiku-(?:5-5|[6-9])/.test(String(modelo || 'claude-sonnet-4-6')) ? 600 : 100;
  return 1000;
}
/** Por que o PDF não pode ir como arquivo ('' quando pode). */
function motivoDoRecorte({ paginas = 0, bytes = 0, provedor = '', modelo = '' } = {}) {
  const lim = limitePaginasPdf(provedor, modelo), m = [];
  if (paginas > lim) m.push(`o documento tem ${paginas} páginas e este provedor aceita no máximo ${lim} por arquivo`);
  if (bytes > LIMITE_PDF_BYTES_CN) m.push(`o PDF tem ${(bytes / 1048576).toFixed(1).replace('.', ',')} MB, acima do limite de envio`);
  return m.join('; ');
}
/** "1-29, 454-467 e 792" a partir de [1,2,…,29,454,…]. */
function faixasDePaginas(nums) {
  const f = []; let ini = null, ant = null;
  for (const n of [...new Set(nums)].sort((a, b) => a - b)) {
    if (ant !== null && n === ant + 1) { ant = n; continue; }
    if (ini !== null) f.push(ini === ant ? `${ini}` : `${ini}-${ant}`);
    ini = ant = n;
  }
  if (ini !== null) f.push(ini === ant ? `${ini}` : `${ini}-${ant}`);
  return f.length > 1 ? `${f.slice(0, -1).join(', ')} e ${f.at(-1)}` : (f[0] || '');
}
/**
 * As páginas de mérito de um parecer grande. Recebe o texto de cada página; não lê nem baixa nada (testável sem rede).
 * Os marcadores são os títulos em CAIXA ALTA — "COMPLEMENTAÇÃO DE VOTO", "ANEXO I" — e a fórmula "O Congresso Nacional
 * decreta"; a mesma palavra em minúscula no meio de um parágrafo é menção, não título.
 */
function recortarPaginasPln(paginas = []) {
  const n = paginas.length, P = i => String(paginas[i] || '');
  const normativo = i => /\bCONGRESSO\s+NACIONAL\s+decreta\b/i.test(P(i));
  const anexo = i => /(?:^|\s)(?:ANEXO\s+I|SUBSTITUTIVO)(?=\s|$)/.test(P(i));
  const escolhidas = new Set();
  // 1. a abertura: da capa até a página em que começa o texto normativo ou o primeiro anexo (ela entra: o voto costuma
  //    terminar nela). Sem marcador, vai o que couber.
  let fim = -1;
  for (let i = 1; i < n; i++) if (normativo(i) || anexo(i)) { fim = i; break; }
  let soma = 0;
  for (let i = 0; i < n && (fim < 0 || i <= fim); i++) {
    if (soma + P(i).length > RECORTE_ABERTURA_CHARS && escolhidas.size) break;
    escolhidas.add(i); soma += P(i).length;
  }
  const fimAbertura = Math.max(...escolhidas, 0);
  // 2. complementações de voto, adendos e erratas: da página do título até a véspera do texto normativo seguinte
  let somaC = 0;
  for (let i = fimAbertura + 1; i < n; i++) {
    if (escolhidas.has(i) || !/\bCOMPLEMENTA[ÇC][ÃA]O\s+D[EO]\s+VOTO\b|\bADENDO\b|\bERRATA\b/.test(P(i))) continue;
    for (let j = i, k = 0; j < n && k < RECORTE_COMPL_PAGINAS && !(j > i && normativo(j)); j++, k++) {
      if (somaC + P(j).length > RECORTE_COMPL_CHARS) break;
      if (!escolhidas.has(j)) { escolhidas.add(j); somaC += P(j).length; }
    }
  }
  // 3. a decisão: a página final em que a comissão declara o que aprovou ou rejeitou
  for (let i = Math.max(fimAbertura + 1, n - 2); i < n; i++) if (/\b(?:APROVOU|REJEITOU)\b/.test(P(i))) escolhidas.add(i);
  // teto geral: sai primeiro o fim da abertura
  const ordem = [...escolhidas].sort((a, b) => a - b);
  let total = ordem.reduce((t, i) => t + P(i).length, 0);
  for (let i = fimAbertura; total > RECORTE_MAX_CHARS && i > 0; i--) if (escolhidas.delete(i)) total -= P(i).length;
  const idx = [...escolhidas].sort((a, b) => a - b).filter(i => P(i).trim());
  return { paginas: idx.map(i => i + 1), faixas: faixasDePaginas(idx.map(i => i + 1)), total: n,
    texto: idx.map(i => `[página ${i + 1}]\n${P(i)}`).join('\n\n') };
}
/** O erro do provedor é de tamanho (páginas, bytes, janela de contexto)? Só nesse caso vale tentar de novo em texto. */
function erroDeTamanhoIA(e) {
  return /\bpages?\b|p[áa]ginas?|too (?:large|long|many)|exceed|maximum|context (?:window|length)|\btokens?\b|payload|request size|\b413\b/i.test(String(e?.message || e || ''));
}
/** O prompt do item: o do PRN (matéria interna do Congresso) ou o do PLN/MPV (orçamento). */
function promptItemCN(pln) { return pln && pln.sigla === 'PRN' ? promptPRN(pln) : promptPLN(pln); }
function promptPLNemTexto(pln, rec) {
  return `${promptItemCN(pln)}

ATENÇÃO — O DOCUMENTO NÃO VAI ANEXO. Ele tem ${rec.total} páginas e não pode ser enviado como arquivo. Abaixo está o TEXTO das páginas ${rec.faixas}: a abertura (relatório e voto), as complementações de voto e a decisão da comissão, quando existem. O texto normativo e os anexos NÃO foram enviados: não descreva o conteúdo deles além do que o relatório, o voto e as complementações dizem, e não afirme que algo "não consta do documento" por não estar nestas páginas.

<<<DOCUMENTO (páginas ${rec.faixas} de ${rec.total})>>>
${rec.texto}
<<<FIM DO DOCUMENTO>>>`;
}

async function resumirPLN(pln, { silencioso = false } = {}) {
  if (!app.config?.apiKey) { if (!silencioso) mostrarToast('Configure a chave de API em ⚙ Configurações.', 'aviso'); return false; }
  if (!pln.parecerUrl) { if (!silencioso) mostrarToast('Parecer de Plenário não localizado para este item.', 'aviso'); return false; }
  resetAbort();
  pln.resumindoAnalise = true; iaInc(); if (!app.editando) renderLista();
  try {
    const buf = await baixarArrayBuffer(pln.parecerUrl);
    // as páginas são lidas ANTES da chamada: é pela contagem delas que se sabe se o PDF cabe
    let paginasPdf = [];
    try { paginasPdf = await extrairPaginasPdf(buf.slice(0)); } catch (_) {}
    const textoPdf = paginasPdf.join('\n').trim();
    let leitura = null;   // null = o PDF foi como arquivo
    const emTexto = async motivo => {
      const rec = recortarPaginasPln(paginasPdf);
      if (rec.texto.trim().length < 300) throw new Error(`${motivo}, e o arquivo não tem texto que se possa extrair para enviar no lugar`);
      leitura = { modo: 'texto', paginas: rec.faixas, total: rec.total, motivo, texto: rec.texto };
      return chamarIAtexto({ ...app.config, prompt: promptPLNemTexto(pln, rec) });
    };
    const motivo = motivoDoRecorte({ paginas: paginasPdf.length, bytes: buf.byteLength, provedor: app.config.provedor, modelo: app.config.modelo });
    let texto;
    if (motivo) texto = await emTexto(motivo);
    else {
      try { texto = await chamarIApdf({ ...app.config, prompt: promptItemCN(pln), pdfBuffers: [buf] }); }
      catch (e) {
        // o provedor recusou o arquivo pelo tamanho (o limite dele mudou, ou as páginas não cabem na janela do modelo)
        if (isAbort(e) || !erroDeTamanhoIA(e) || textoPdf.length < 300) throw e;
        texto = await emTexto(`o provedor recusou o arquivo (${String(e.message || e).slice(0, 120)})`);
      }
    }
    const limpo = (texto || '').trim(); if (!limpo) throw new Error('a IA não retornou a análise');
    pln.analise = limpo;
    pln.analiseMeta = { provedor: app.config.provedor, modelo: app.config.modelo, atualizadoEm: new Date().toISOString(),
      ...(leitura ? { leitura: { modo: leitura.modo, paginas: leitura.paginas, total: leitura.total, motivo: leitura.motivo } } : {}) };
    const fontePln = textoPdf.trim().length >= 300 ? `${textoPdf}\n${pln.sigla} ${pln.numero}\n${pln.ementa || ''}\n${pln.apelido || ''}\n${pln.parecerRotulo || ''}` : '';
    pln.refsSuspeitas = conferirTextoCN(limpo, fontePln);
    delete pln.verificacaoIA;
    const salvarPln = async () => {
      if (!app.sessaoAtiva) return;
      atualizarStatusSync('sincronizando');
      try { await fbSalvarPlnPauta(app.sessaoAtiva.id, pln); atualizarStatusSync('ok'); }
      catch (_) { atualizarStatusSync('offline'); }
    };
    await salvarPln();
    pln.resumindoAnalise = false; if (!app.editando) renderLista();
    // 2ª chamada: o verificador lê o MESMO documento e aponta o que a análise diz sem respaldo nele
    const v = await verificarComIA({
      // em texto, o verificador lê o MESMO recorte: se recebesse o PDF, esbarraria no mesmo limite
      pdfBuffers: leitura ? [] : [buf],
      fonteTexto: `${pln.sigla} ${pln.numero}\nEmenta: ${pln.ementa || ''}\nApelido: ${pln.apelido || ''}\nDocumento${leitura ? ` (texto das páginas ${leitura.paginas} de ${leitura.total}; o restante não foi enviado, e a análise não pode ser cobrada pelo que só estaria lá)` : ' anexo'}: ${pln.parecerRotulo || 'parecer/relatório'}${leitura ? `\n\n${leitura.texto}` : ''}`,
      saidas: [{ onde: 'análise', texto: limpo }],
      marcar: on => { pln._verificando = on; if (!app.editando) renderLista(); },
    });
    if (v && pln.analise === limpo) { pln.verificacaoIA = v; await salvarPln(); }
    if (!silencioso) mostrarToast(`✓ ${pln.sigla} ${pln.numero} analisado`, 'sucesso');
    return true;
  } catch (e) {
    if (isAbort(e)) return false;
    if (!silencioso) mostrarToast('Erro ao analisar: ' + e.message, 'erro');
    return false;
  } finally { pln.resumindoAnalise = false; iaDec(); if (!app.editando) renderLista(); }
}

function promptPLN(pln) {
  const apel = (pln.apelido || '').replace(/\s+/g, ' ').trim();
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

Analise o documento anexo (${pln.parecerRotulo ? `"${pln.parecerRotulo}"` : 'Parecer/Relatório do relator'}) referente ao ${pln.sigla} nº ${pln.numero}.
Ementa: ${pln.ementa || '(não disponível)'}${apel ? `\nApelido/tema da matéria: ${apel}` : ''}
${blocoPerfilPadrao()}
Escreva um RESUMO TÉCNICO CURTO (1 a 2 parágrafos corridos, sem listas) explicando, com base no documento: o que o crédito/alteração faz, os órgãos/programas e valores envolvidos, a fonte de recursos, e o principal ponto de atenção. Não recomende voto, não opine e não invente nada além do documento. ${REGRA_FONTE_CN} Valores em reais: copie-os como estão no documento (sem somar, arredondar ou converter para "bilhões" por conta própria).
${naturezaDocPln(pln.parecerRotulo)}
Responda apenas com o texto do resumo, sem rótulos.`;
}

/**
 * PRN: projeto de resolução do Congresso — cria ou mantém comissão mista, altera o Regimento Comum ou outra resolução.
 * Não é orçamento: o prompt do PLN (créditos, ações, fonte de recursos) faria a IA procurar o que não existe.
 */
function promptPRN(pln) {
  const apel = (pln.apelido || '').replace(/\s+/g, ' ').trim();
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos no Congresso Nacional.

Analise o documento anexo (${pln.parecerRotulo ? `"${pln.parecerRotulo}"` : 'Parecer/Relatório do relator'}) referente ao PRN nº ${pln.numero} — Projeto de Resolução do Congresso Nacional (matéria interna do Congresso: comissões mistas, Regimento Comum, funcionamento das sessões conjuntas; não é matéria orçamentária).
Ementa: ${pln.ementa || '(não disponível)'}${pln.autor ? `\nAutoria: ${pln.autor}` : ''}${apel ? `\nApelido/tema da matéria: ${apel}` : ''}
${blocoPerfilPadrao()}
Escreva um RESUMO TÉCNICO CURTO (1 a 2 parágrafos corridos, sem listas) explicando, com base no documento: o que o projeto cria, mantém ou altera (a comissão, o dispositivo do Regimento Comum ou a resolução alterada); quando trata de comissão, a composição (quantos senadores e deputados, titulares e suplentes), as competências e o prazo de funcionamento; se prevê estrutura, cargos ou custo, e quem os suporta; o que o(a) relator(a) mudou, se o documento for parecer ou relatório; e o principal ponto de atenção. Se o documento não trouxer algum desses pontos, não o mencione. Não recomende voto, não opine e não invente nada além do documento. ${REGRA_FONTE_CN}
${naturezaDocPrn(pln.parecerRotulo)}
Responda apenas com o texto do resumo, sem rótulos.`;
}

async function chamarIApdf({ provedor, apiKey, modelo, prompt, pdfBuffers, maxSaida = 4000 }) {
  const b64 = (pdfBuffers || []).map(arrayBufferToBase64);
  if (provedor === 'gemini') {
    const m = modelo || 'gemini-2.5-flash';
    const parts = b64.map(d => ({ inline_data: { mime_type: 'application/pdf', data: d } })); parts.push({ text: prompt });
    const j = await fetchIA(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey }, body: JSON.stringify({ contents: [{ parts }], generationConfig: { maxOutputTokens: maxSaida } }) });
    return j.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  }
  if (provedor === 'openai') {
    const m = modelo || 'gpt-4o';
    const content = b64.map((d, i) => ({ type: 'input_file', filename: `doc_${i + 1}.pdf`, file_data: `data:application/pdf;base64,${d}` })); content.push({ type: 'input_text', text: prompt });
    const j = await fetchIA('https://api.openai.com/v1/responses',
      { method: 'POST', headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m, input: [{ role: 'user', content }], ...(/^(o\d|gpt-5)/.test(m) ? {} : { temperature: 0.2 }), max_output_tokens: maxSaida }) });
    if (j.output_text) return j.output_text.trim();
    for (const it of (j.output || [])) for (const c of (it.content || [])) if (c.type === 'output_text' && c.text) return c.text.trim();
    return '';
  }
  if (provedor === 'anthropic') {
    const m = modelo || 'claude-sonnet-4-6';
    const content = b64.map(d => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d } })); content.push({ type: 'text', text: prompt });
    const j = await fetchIA('https://api.anthropic.com/v1/messages',
      { method: 'POST', headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VER, 'anthropic-dangerous-direct-browser-access': 'true', 'Content-Type': 'application/json' }, body: JSON.stringify({ model: m, max_tokens: maxSaida, messages: [{ role: 'user', content }] }) });
    for (const it of (j.content || [])) if (it.type === 'text' && it.text) return it.text.trim();
    return '';
  }
  throw new Error('Provedor desconhecido: ' + provedor);
}

function arrayBufferToBase64(buf) {
  let bin = ''; const bytes = new Uint8Array(buf); const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

// ---------- Render dos cards de PLN/MPV/PRN ----------
/** "PLN/MPV", ou "PLN/MPV/PRN" quando a lista tem projeto de resolução (contadores e avisos). */
function rotuloItensCN(plns) { return (plns || []).some(p => p && p.sigla === 'PRN') ? 'PLN/MPV/PRN' : 'PLN/MPV'; }
/** Título da seção (tela, PDF e Word) conforme o que a pauta tem. */
function tituloSecaoPlns(plns) {
  const l = plns || [], prn = l.some(p => p && p.sigla === 'PRN'), outros = l.some(p => p && p.sigla !== 'PRN');
  if (!prn) return 'Projetos de Lei (PLNs) e MPVs de crédito';
  return outros ? 'Projetos de Lei (PLNs), MPVs de crédito e Projetos de Resolução (PRNs)' : 'Projetos de Resolução (PRNs)';
}
function plnCasaBusca(p, termo) {
  if (!termo) return true;
  const t = termo.trim();
  const mFull = t.match(/^(\d+)\s*\/\s*(\d{4})$/);
  if (mFull) return p.num === +mFull[1] && p.ano === +mFull[2];
  const mNum = t.match(/^(\d{1,3})$/);
  if (mNum) return p.num === +mNum[1];
  return normalizar([p.sigla, p.numero, p.titulo, p.ementa, p.autor, p.analise,
    // Deputados interessados: busca pelo nome também traz o PLN/MPV.
    ...(p.interessados || []).flatMap(d => [d.nome, d.uf])].join(' ')).includes(normalizar(t));
}
function renderPlnsSecao(termo) {
  const plns = (app.sessaoAtiva?.plns || []).filter(p => plnCasaBusca(p, termo));
  if (!plns.length) return '';
  // Caixa que marca/desmarca de uma vez os PLNs/MPVs da pauta (os visíveis, com busca ativa) para exportar.
  const marcados = plns.filter(p => app.selecionados.has(p.key)).length;
  const caixa = `<label class="cn-pln-sel-todos" title="Marcar ou desmarcar, para exportar, todos os PLNs/MPVs${termo ? ' visíveis' : ' da pauta'}">`
    + `<input type="checkbox" id="cn-sel-plns" data-parcial="${marcados > 0 && marcados < plns.length ? '1' : ''}"${marcados === plns.length ? ' checked' : ''}> Selecionar todos os ${plns.some(p => p.sigla === 'PRN') ? (plns.every(p => p.sigla === 'PRN') ? 'PRNs' : 'PLNs e PRNs') : 'PLNs'}${termo ? ' visíveis' : ''}</label>`;
  return `<div class="cn-pln-secao"><div class="cn-pln-secao-tit">${tituloSecaoPlns(plns)}${caixa}</div>${plns.map(p => renderPlnCard(p, termo)).join('')}</div>`;
}
/** Liga a caixa "Selecionar todos os PLNs" (estado parcial quando só parte está marcada). */
function wireSelecaoPlns() {
  const cx = document.getElementById('cn-sel-plns');
  if (!cx) return;
  cx.indeterminate = cx.dataset.parcial === '1';
  cx.addEventListener('change', () => {
    const plns = (app.sessaoAtiva?.plns || []).filter(p => plnCasaBusca(p, app.busca));
    plns.forEach(p => (cx.checked ? app.selecionados.add(p.key) : app.selecionados.delete(p.key)));
    renderLista();
  });
}
function renderPlnCard(p, termo) {
  const temAnalise = !!p.analise;
  const botao = p.resumindoAnalise
    ? `<button class="btn btn-outline btn-sm" disabled><span class="cn-spinner"></span> Analisando…</button>`
    : `<button class="btn btn-outline btn-sm" data-pln-analisar="${p.key}">${temAnalise ? '↻ Regerar análise' : '✨ Analisar com IA'}</button>`;
  const placeholder = p.parecerUrl ? 'Sem análise ainda — gere com IA ou escreva aqui.' : 'Parecer de Plenário não localizado — escreva a análise manualmente.';
  const analiseBloco = p.resumindoAnalise
    ? `<div class="cn-disp-resumo vazio"><span class="cn-spinner"></span> Lendo o Parecer de Plenário…</div>`
    : `<div class="cn-disp-resumo${temAnalise ? '' : ' vazio'}" data-resumo="${p.key}|__plnanalise__"><span class="cn-disp-resumo-txt">${temAnalise ? marca(p.analise, termo) : placeholder}</span><button class="cn-disp-edit-btn" data-editar="${p.key}|__plnanalise__" title="Editar análise">✎</button></div>`;
  const lt = p.analiseMeta?.leitura;
  const meta = p.analiseMeta ? `<span style="font-size:11px;color:var(--text-dim)">Análise: ${p.analiseMeta.provedor}${p.analiseMeta.modelo ? ' / ' + p.analiseMeta.modelo : ''}${lt && lt.modo === 'texto' ? ` · <span title="${escapeHtml(lt.motivo || '')}. O texto normativo e os anexos não foram enviados à IA.">lida em texto: páginas ${escapeHtml(lt.paginas || '')} de ${Number(lt.total) || '?'}</span>` : ''}</span>` : '';
  return `<div class="cn-veto cn-veto--ambar" data-key="${p.key}">
    <div class="cn-veto-head" style="cursor:default">
      <label class="cn-veto-check" title="Selecionar para exportar"><input type="checkbox" data-sel="${p.key}" ${app.selecionados.has(p.key) ? 'checked' : ''}></label>
      <div class="cn-veto-num">${p.sigla} ${marca(p.numero, termo)}<small>${p.tipo === 'mpv' ? 'MPV de crédito' : p.tipo === 'prn' ? 'Projeto de Resolução' : 'PLN'}</small></div>
      <div class="cn-veto-meta">
        <div class="cn-veto-assunto">${marca(p.titulo || '', termo)}</div>
        <div class="cn-veto-materia">${marca(p.autor || '', termo)}</div>
      </div>
    </div>
    ${renderInteresse(p.key, p.interessados)}
    <div class="cn-veto-body">
      ${p.ementa ? `<div class="cn-veto-ementa"><strong>Ementa:</strong> ${marca(p.ementa, termo)}</div>` : ''}
      <div class="cn-veto-acoes">
        ${botao}
        ${p.materiaUrl ? `<a class="btn btn-ghost btn-sm" href="${p.materiaUrl}" target="_blank" rel="noopener">Abrir matéria ↗</a>` : ''}
        ${p.parecerUrl ? `<a class="btn btn-ghost btn-sm" href="${p.parecerUrl}" target="_blank" rel="noopener">${escapeHtml(p.parecerRotulo || 'Parecer')} (PDF) ↗</a>` : ''}
        ${meta}
      </div>
      ${temAnalise && !p.resumindoAnalise ? avisosConferenciaHtml(p) : ''}
      ${analiseBloco}
    </div>
  </div>`;
}
function wirePlnCards() {
  document.querySelectorAll('[data-pln-analisar]').forEach(b =>
    b.addEventListener('click', () => {
      const p = (app.sessaoAtiva?.plns || []).find(x => x.key === b.dataset.plnAnalisar);
      if (p) resumirPLN(p);
    }));
}

// ============================================================
//  DEPUTADOS INTERESSADOS (por veto e por PLN)
// ============================================================
// Bancada do partido — fonte híbrida: lê o cadastro compartilhado /deputados
// (mantido pelo módulo de Comissões, populado da API da Câmara) e, se estiver
// vazio, busca direto da API da Câmara e popula. O marcador "interessados" é
// compartilhado pela equipe (vetos ao vivo) e herdado pela pauta de sessão.

// Deputados que a equipe ACOMPANHA mas NÃO vêm no filtro de "em exercício" da
// API (ex.: licenciados). São sempre garantidos na bancada, à parte do refresh.
// (id no padrão cam_<idCamara> para deduplicar caso voltem ao exercício.)
const DEPUTADOS_MANUAIS = [
  { id: 'cam_178989', nome: 'Renata Abreu', uf: 'SP', partido: 'PODE', idCamara: 178989 },
];

// Garante os deputados manuais na bancada em memória e no cadastro compartilhado.
async function garantirDeputadosManuais() {
  let mudou = false;
  for (const m of DEPUTADOS_MANUAIS) {
    if (app.deputados.some(d => d.id === m.id || (m.idCamara && d.idCamara === m.idCamara))) continue;
    app.deputados.push({ ...m });
    mudou = true;
    fetch(`${FIREBASE_URL}/deputados/${m.id}.json`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: m.nome, uf: m.uf, partido: m.partido, idCamara: m.idCamara }),
    }).catch(() => {});
  }
  if (mudou) app.deputados.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

async function fbCarregarDeputados() {
  try {
    const r = await fetch(`${FIREBASE_URL}/deputados.json`);
    if (!r.ok) return [];
    const data = await r.json();
    if (!data) return [];
    return Object.entries(data)
      .map(([id, d]) => ({ id, nome: d.nome || '(sem nome)', uf: d.uf || '', partido: d.partido || '', idCamara: d.idCamara }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  } catch { return []; }
}

async function buscarBancadaCamara() {
  let url = 'https://dadosabertos.camara.leg.br/api/v2/deputados?siglaPartido=PODE&itens=100&ordem=ASC&ordenarPor=nome';
  const out = [];
  while (url) {
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const data = await r.json();
    (data.dados || []).forEach(d => out.push({ id: `cam_${d.id}`, nome: d.nome, uf: d.siglaUf, partido: d.siglaPartido, idCamara: d.id }));
    url = (data.links || []).find(l => l.rel === 'next')?.href || '';
  }
  return out;
}

// Busca na API e faz upsert no cadastro compartilhado /deputados (preserva
// inclusões manuais, que têm outro padrão de id).
async function atualizarBancadaCamara() {
  const lista = await buscarBancadaCamara();
  await Promise.all(lista.map(d => fetch(`${FIREBASE_URL}/deputados/${d.id}.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nome: d.nome, uf: d.uf, partido: d.partido, idCamara: d.idCamara }),
  }).catch(() => {})));
  app.deputados = await fbCarregarDeputados();
  if (!app.deputados.length) app.deputados = lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  await garantirDeputadosManuais();
  return app.deputados;
}

async function carregarDeputados() {
  app.deputados = await fbCarregarDeputados();
  if (!app.deputados.length) {
    try { await atualizarBancadaCamara(); }
    catch (e) { console.warn('Bancada da Câmara indisponível:', e.message); }
  }
  await garantirDeputadosManuais();
}

function aArray(x) { return Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.values(x) : []); }

function itemPorKey(key) {
  const v = app.vetos.find(x => x.key === key);
  if (v) return { item: v, tipo: 'veto' };
  const p = (app.sessaoAtiva?.plns || []).find(x => x.key === key);
  if (p) return { item: p, tipo: 'pln' };
  return null;
}

function chipsInteresse(interessados) {
  const arr = aArray(interessados);
  if (!arr.length) return `<span class="cn-interesse-none">ninguém marcado</span>`;
  return arr.map(d => {
    const cls = d.posicao === 'derrubada' ? ' cn-interesse-chip--derrubar'
              : d.posicao === 'manutencao' ? ' cn-interesse-chip--manter' : '';
    const tag = d.posicao === 'derrubada' ? '<span class="cn-pos-tag cn-pos-tag--derrubar">derrubar</span>'
              : d.posicao === 'manutencao' ? '<span class="cn-pos-tag cn-pos-tag--manter">manter</span>' : '';
    return `<span class="cn-interesse-chip${cls}">${escapeHtml(d.nome || '')}${d.uf ? ` <small>${escapeHtml(d.uf)}</small>` : ''}${tag}</span>`;
  }).join('');
}

function renderInteresse(key, interessados) {
  return `<div class="cn-interesse" data-key="${key}">
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
    <span class="cn-interesse-titulo">Interessados:</span>
    <span class="cn-interesse-chips">${chipsInteresse(interessados)}</span>
    <button class="cn-interesse-btn" data-interesse="${key}" title="Marcar deputados do partido interessados neste item">marcar ▾</button>
  </div>`;
}

function wireInteresse() {
  document.querySelectorAll('[data-interesse]').forEach(b =>
    b.addEventListener('click', e => {
      e.stopPropagation();
      abrirSeletorInteressados(b.dataset.interesse, b);
    }));
}

function atualizarChipsInteresse(key) {
  const el = document.querySelector(`.cn-interesse[data-key="${CSS.escape(key)}"] .cn-interesse-chips`);
  const found = itemPorKey(key);
  if (el && found) el.innerHTML = chipsInteresse(found.item.interessados);
}

// ---------- Popover de seleção ----------
let _interesseTimers = {};

function fecharSeletorInteressados() {
  document.getElementById('cn-interesse-pop')?.remove();
  document.removeEventListener('click', onDocClickInteresse, true);
  document.removeEventListener('keydown', onKeydownInteresse, true);
}

function onDocClickInteresse(e) {
  if (e.target.closest('#cn-interesse-pop') || e.target.closest('[data-interesse]')) return;
  fecharSeletorInteressados();
}
function onKeydownInteresse(e) { if (e.key === 'Escape') fecharSeletorInteressados(); }

function popListaHtml(item, filtro, tipo) {
  const posPorId = new Map(aArray(item.interessados).map(d => [d.id, d.posicao || '']));
  const f = normalizar(filtro || '');
  const filtrados = app.deputados.filter(d => !f || normalizar(`${d.nome} ${d.uf} ${d.partido}`).includes(f));
  if (!filtrados.length) {
    return `<div class="cn-interesse-vazio">${app.deputados.length ? 'Nenhum nome para o filtro.' : 'Bancada não carregada — clique em “↻ bancada”.'}</div>`;
  }
  // A posição (derrubar/manter) só faz sentido para vetos — não para PLNs.
  const comPosicao = tipo === 'veto';
  return filtrados.map(d => {
    const marcado = posPorId.has(d.id);
    const pos = posPorId.get(d.id) || '';
    const seletorPos = comPosicao && marcado ? `
      <div class="cn-interesse-pos">
        <button type="button" class="cn-pos-btn cn-pos-btn--derrubar${pos === 'derrubada' ? ' ativo' : ''}" data-pos-dep="${escapeHtml(d.id)}" data-pos="derrubada">Derrubar</button>
        <button type="button" class="cn-pos-btn cn-pos-btn--manter${pos === 'manutencao' ? ' ativo' : ''}" data-pos-dep="${escapeHtml(d.id)}" data-pos="manutencao">Manter</button>
      </div>` : '';
    return `<div class="cn-interesse-opt-row">
      <label class="cn-interesse-opt">
        <input type="checkbox" data-dep="${escapeHtml(d.id)}" ${marcado ? 'checked' : ''}>
        <span>${escapeHtml(d.nome)}${d.uf ? ` <small>${escapeHtml(d.uf)}</small>` : ''}</span>
      </label>${seletorPos}
    </div>`;
  }).join('');
}

function abrirSeletorInteressados(key, btnEl) {
  const aberto = document.getElementById('cn-interesse-pop');
  if (aberto && aberto.dataset.key === key) { fecharSeletorInteressados(); return; }
  fecharSeletorInteressados();
  const found = itemPorKey(key);
  if (!found) return;
  const item = found.item;
  const tipo = found.tipo;

  const pop = document.createElement('div');
  pop.className = 'cn-interesse-pop';
  pop.id = 'cn-interesse-pop';
  pop.dataset.key = key;
  pop.innerHTML = `
    <div class="cn-interesse-pop-top">
      <input type="text" class="cn-interesse-busca" placeholder="Filtrar deputado…" autocomplete="off">
      <button class="cn-interesse-refresh" title="Atualizar a bancada pela API da Câmara">↻ bancada</button>
    </div>
    <div class="cn-interesse-lista">${popListaHtml(item, '', tipo)}</div>`;
  document.body.appendChild(pop);

  const r = btnEl.getBoundingClientRect();
  pop.style.top = Math.min(r.bottom + 4, window.innerHeight - pop.offsetHeight - 8) + 'px';
  pop.style.left = Math.min(r.left, window.innerWidth - pop.offsetWidth - 8) + 'px';

  const listaEl = pop.querySelector('.cn-interesse-lista');
  const buscaEl = pop.querySelector('.cn-interesse-busca');
  const refreshEl = pop.querySelector('.cn-interesse-refresh');

  buscaEl.addEventListener('input', () => { listaEl.innerHTML = popListaHtml(item, buscaEl.value, tipo); });
  listaEl.addEventListener('change', e => {
    const cb = e.target.closest('input[data-dep]');
    if (cb) { onInteresseToggle(key, cb.dataset.dep, cb.checked); listaEl.innerHTML = popListaHtml(item, buscaEl.value, tipo); }
  });
  listaEl.addEventListener('click', e => {
    const pb = e.target.closest('.cn-pos-btn');
    if (pb) { e.preventDefault(); onPosicaoToggle(key, pb.dataset.posDep, pb.dataset.pos); listaEl.innerHTML = popListaHtml(item, buscaEl.value, tipo); }
  });
  refreshEl.addEventListener('click', async () => {
    refreshEl.disabled = true; refreshEl.textContent = '↻ …';
    try { await atualizarBancadaCamara(); mostrarToast('Bancada atualizada.', 'sucesso'); }
    catch (err) { mostrarToast('Não foi possível atualizar a bancada: ' + err.message, 'erro'); }
    finally { refreshEl.disabled = false; refreshEl.textContent = '↻ bancada'; listaEl.innerHTML = popListaHtml(item, buscaEl.value, tipo); }
  });
  buscaEl.focus();

  setTimeout(() => {
    document.addEventListener('click', onDocClickInteresse, true);
    document.addEventListener('keydown', onKeydownInteresse, true);
  }, 0);
}

function onInteresseToggle(key, depId, checked) {
  const found = itemPorKey(key);
  if (!found) return;
  const item = found.item;
  item.interessados = aArray(item.interessados);
  if (checked) {
    if (!item.interessados.some(d => d.id === depId)) {
      const dep = app.deputados.find(d => d.id === depId);
      if (dep) item.interessados.push({ id: dep.id, nome: dep.nome, uf: dep.uf || '', posicao: '' });
    }
  } else {
    item.interessados = item.interessados.filter(d => d.id !== depId);
  }
  atualizarChipsInteresse(key);
  agendarPersistInteresse(key);
}

// Alterna a posição do interessado (derrubada/manutenção do veto). Clicar na
// posição já ativa a desmarca (volta a "sem posição definida").
function onPosicaoToggle(key, depId, pos) {
  const found = itemPorKey(key);
  if (!found) return;
  const item = found.item;
  item.interessados = aArray(item.interessados);
  const dep = item.interessados.find(d => d.id === depId);
  if (!dep) return;
  dep.posicao = (dep.posicao === pos) ? '' : pos;
  atualizarChipsInteresse(key);
  agendarPersistInteresse(key);
}

function agendarPersistInteresse(key) {
  clearTimeout(_interesseTimers[key]);
  _interesseTimers[key] = setTimeout(() => persistirInteresse(key), 600);
}

// Grava SÓ o nó `interessados` (PATCH cirúrgico) para não sobrescrever resumos
// já existentes. Live → vetos_resumos; sessão → dentro da pauta (veto ou PLN).
async function persistirInteresse(key) {
  const found = itemPorKey(key);
  if (!found) return;
  const { item, tipo } = found;
  const valor = aArray(item.interessados);
  let url;
  if (tipo === 'pln') {
    if (!app.sessaoAtiva) return;
    url = `${FIREBASE_URL}/${PAUTAS_PATH}/${app.sessaoAtiva.id}/plns/${key}/interessados.json`;
  } else if (app.sessaoAtiva) {
    if (app.sessaoAtiva.vetoKeys && !app.sessaoAtiva.vetoKeys.has(key)) { salvarCacheLocal(); return; }
    url = `${FIREBASE_URL}/${PAUTAS_PATH}/${app.sessaoAtiva.id}/vetos/${key}/interessados.json`;
  } else {
    url = `${FIREBASE_URL}/vetos_resumos/${key}/interessados.json`;
  }
  atualizarStatusSync('sincronizando');
  try {
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valor) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    atualizarStatusSync('ok');
  } catch (e) {
    console.warn('Interessados — gravação falhou:', e.message);
    atualizarStatusSync('offline');
  }
  salvarCacheLocal();
}

// ============================================================
//  EXPORTAÇÃO PARA WORD (.docx)
// ============================================================
async function carregarLogoBytes() {
  try {
    const r = await fetch(chrome.runtime.getURL('icons/podemos-logo.png'));
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch (_) { return null; }
}

// Conjunto de itens a exportar (compartilhado por Word e PDF, garantindo
// paridade): vetos marcados (ou os visíveis pelo filtro) + PLNs/MPVs da pauta.
// ---------- Apelidos (WhatsApp), no formato do módulo de Plenário ----------
// "▪️ *o que será votado* (apelido)", sem IA: o apelido é o oficial — o "Assunto" da lista de vetos do
// Congresso e o apelido curado da página de cada PLN/MPV (sf_apelido), usados como estão.

/** "Veto 14/2026 (parcial) ao PL 5582/2025" — o tipo e o projeto vetado, quando conhecidos. */
function tituloVetoApelido(v) {
  const tipo = /total/i.test(v.tipo || '') ? 'total' : /parcial/i.test(v.tipo || '') ? 'parcial' : '';
  const mat = String(v.materia || '').replace(/\s+/g, ' ').trim();
  const prep = /^(MPV|PEC)\b/i.test(mat) ? 'à' : 'ao';
  return `Veto ${v.numero}${tipo ? ` (${tipo})` : ''}${mat ? ` ${prep} ${mat}` : ''}`;
}

/** O que o PLN/MPV faz, sem o valor: "crédito suplementar", "altera a LOA 2026"; '' quando o apelido já diz. */
function tipoPlnApelido(p, apelido) {
  if (p && p.sigla === 'PRN') return '';   // projeto de resolução: o tema vem do apelido ou da ementa
  const e = String(p.ementa || '').replace(/\s+/g, ' ');
  const c = e.match(/cr[ée]ditos?\s+(suplementar|especial|extraordin[áa]rio)/i);
  if (c) return 'crédito ' + c[1].toLowerCase();
  const orc = (plnResumoOrcamentario({ ementa: e, apelido: '' }) || '').split(' · ')[0];
  if (!orc || /\b(LOA|LDO|PPA)\b/i.test(apelido)) return '';
  return orc.charAt(0).toLowerCase() + orc.slice(1);
}

/** A mensagem: vetos primeiro, depois PLNs/MPVs (a ordem da tela e do PDF). */
function montarMensagemApelidos(vetos, plns) {
  const linhas = [];
  for (const v of vetos) {
    const ap = String(v.assunto || '').replace(/\s+/g, ' ').trim();
    linhas.push(`▪️ *${tituloVetoApelido(v)}*${ap && ap !== '(sem assunto)' ? ` (${ap})` : ''}`);
  }
  for (const p of plns) {
    // PRN não tem apelido curado no site do Congresso: vale a ementa (sem o "e dá outras providências")
    const ap = String(p.apelido || (p.sigla === 'PRN' ? (p.ementa || p.titulo) : p.titulo) || '').replace(/\s+/g, ' ').replace(/[,;]?\s*e d[áa] outras provid[êe]ncias\.?$/i, '').replace(/\.$/, '').trim();
    const tipo = tipoPlnApelido(p, ap);
    linhas.push(`▪️ *${p.sigla} ${p.numero}*${tipo ? ` – ${tipo}` : ''}${ap ? ` (${ap})` : ''}`);
  }
  return { texto: linhas.join('\n'), total: linhas.length };
}

async function copiarParaAreaTransferencia(texto) {
  try { await navigator.clipboard.writeText(texto); return true; } catch (_) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) { return false; }
}

/** Copia a lista: os itens marcados; sem marcação, os da pauta (com busca ativa, os visíveis). */
async function copiarApelidos() {
  if (!app.sessaoAtiva) { mostrarToast('Abra uma pauta de sessão para copiar os apelidos.', 'aviso'); return; }
  const { vetos, plns } = _selecaoExport();
  const { texto, total } = montarMensagemApelidos(vetos, plns);
  if (!total) { mostrarToast('Nenhum item para copiar.', 'aviso'); return; }
  const ok = await copiarParaAreaTransferencia(texto);
  mostrarToast(ok ? `✓ ${total} apelido(s) copiados — cole no WhatsApp.` : 'Não foi possível copiar automaticamente. Verifique se a aba está ativa e tente de novo.',
    ok ? 'sucesso' : 'erro');
}

function _selecaoExport() {
  const termo = app.busca;
  const temSelecao = app.selecionados.size > 0;
  const vetos = temSelecao
    ? app.vetos.filter(v => app.selecionados.has(v.key))
    : app.vetos.filter(v => vetoCasaBusca(v, termo));
  // PLNs/MPVs têm seleção individual (mesmo Set dos vetos, chaves "pln-"/"mpv-"
  // não colidem com as dos vetos). Com qualquer item marcado, exporta só os PLNs
  // marcados; sem seleção, respeita o filtro de busca atual.
  const plns = app.sessaoAtiva
    ? (app.sessaoAtiva.plns || []).filter(p => temSelecao ? app.selecionados.has(p.key) : plnCasaBusca(p, termo))
    : [];
  return { vetos, plns };
}

// Garante que os vetos a exportar tenham os detalhes carregados (dispositivos +
// resumos/razões compartilhados do Firebase) — o mesmo que abrir cada veto faz.
async function _garantirDetalhes(vetos) {
  const pend = (vetos || []).filter(v => v.detalheUrl && !v.detalheCarregado);
  if (!pend.length) return;
  mostrarToast(`Carregando detalhes de ${pend.length} veto(s)…`, '');
  let i = 0;
  const worker = async () => {
    while (i < pend.length) {
      const v = pend[i++];
      try { await carregarDetalhe(v); }
      catch (e) { if (isAbort(e)) return; console.warn('detalhe falhou', v.numero, e.message); }
    }
  };
  // Concorrência limitada (mais rápido que sequencial; sem martelar o servidor).
  await Promise.all(Array.from({ length: Math.min(5, pend.length) }, worker));
  if (!app.editando) renderLista();
  salvarCacheLocal();
}

// PDF via impressão da própria janela, com o mesmo conteúdo/formato do Word.
// Usa Paged.js para paginar e calcular os números de página do índice
// (target-counter). Se a lib falhar, imprime mesmo assim (índice sem nº).
async function exportarPdf() {
  const { vetos, plns } = _selecaoExport();
  if (!vetos.length && !plns.length) { mostrarToast('Nenhum item para exportar.', 'aviso'); return; }
  // Abre a janela já no gesto do clique (evita bloqueio de pop-up); carrega os
  // detalhes em seguida e só então escreve o conteúdo definitivo.
  const win = window.open('', '_blank', 'width=900,height=720');
  if (!win) { mostrarToast('Permita pop-ups para gerar o PDF.', 'aviso'); return; }
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Gerando PDF…</title></head><body style="font-family:Segoe UI,Arial,sans-serif;color:#555;padding:48px;font-size:14px">Carregando os dados dos vetos e gerando o PDF…</body></html>');
  win.document.close();
  try { await _garantirDetalhes(vetos); } catch (_) {}
  if (win.closed) return;

  win.document.open();
  win.document.write(_htmlImpressaoPauta(vetos, plns));
  win.document.close();

  let impresso = false;
  const imprimir = () => { if (impresso || win.closed) return; impresso = true; try { win.focus(); win.print(); } catch (_) {} };
  win.PagedConfig = { auto: true, after: imprimir };   // Paged.js chama 'after' ao terminar de paginar
  const s = win.document.createElement('script');
  s.src = chrome.runtime.getURL('libs/paged.polyfill.js');
  s.onerror = imprimir;                 // fallback: imprime sem numeração se a lib não carregar
  win.document.head.appendChild(s);
  setTimeout(imprimir, 30000);          // rede de segurança (não corta a paginação de docs grandes)
  mostrarToast('Gerando PDF… escolha “Salvar como PDF” na janela.', '');
}

// Rótulo curto e informativo de um PLN/MPV para índices e cabeçalhos.
// A ementa (meta sf_ementa) é a fonte confiável — diz, p.ex., "crédito
// suplementar em favor do Ministério X" — então é preferida ao título da
// agenda (labelAgenda), que costuma vir truncado/ruidoso (ex.: "Presidência
// da República ("). O corpo do documento mantém a ementa completa abaixo.
// Resumo compacto de uma ementa de PLN/MPV de crédito (sem IA): essas ementas
// seguem um padrão fixo, então extrai-se "<tipo de crédito> · <órgão> · <valor>".
// Ex.: "Crédito suplementar · Ministério da Saúde · R$ 1.234.567,00".
// Retorna '' quando a ementa não casa o padrão (aí cai no truncamento normal).
function plnResumoCredito(ementa) {
  const e = (ementa || '').replace(/\s+/g, ' ').trim();
  if (!e) return '';
  const mTipo  = e.match(/cr[ée]ditos?\s+(suplementar|especial|extraordin[áa]rio)/i);
  const mValor = e.match(/no valor (?:global\s+|total\s+)?de\s+(R\$\s?[\d.][\d.,]*)/i);
  const mFav   = e.match(/em favor (?:de|do|da|dos|das)\s+(.+?)\s*[,.]?\s*(?:cr[ée]ditos?\b|no valor\b|para\b|$)/i);
  if (!mTipo && !mValor) return '';   // não parece ementa de crédito
  let orgao = (mFav?.[1] || '').replace(/[\s,;.]+$/, '').trim();
  if (orgao.length > 70) { const c = orgao.slice(0, 70); const s = c.lastIndexOf(' '); orgao = (s > 40 ? c.slice(0, s) : c) + '…'; }
  const tipo  = mTipo  ? 'Crédito ' + mTipo[1].toLowerCase() : '';
  const valor = mValor ? mValor[1].replace(/^R\$\s*/i, 'R$ ').replace(/[.,]+$/, '').trim() : '';
  return [tipo, orgao, valor].filter(Boolean).join(' · ');
}

// Encurta um trecho num limite de palavra (acrescenta … se cortar).
function _detalheCurto(s, max = 52) {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const c = t.slice(0, max), sp = c.lastIndexOf(' ');
  return (sp > max * 0.5 ? c.slice(0, sp) : c).replace(/[\s,;.:-]+$/, '') + '…';
}

// Resumo curto para alterações de leis orçamentárias (sem IA): reconhece
// LOA/LDO/PPA e devolve "<verbo> a/o SIGLA <ano> · <o que altera>"
// (ex.: "Altera a LDO 2026 · Copa do Mundo Feminina da FIFA 2027…").
// - ano: o do ORÇAMENTO, extraído de frases canônicas ("exercício financeiro
//   de AAAA" / "Lei Orçamentária de AAAA"), nunca a data de sanção da lei —
//   por isso distingue, p.ex., 2026 de 2027.
// - detalhe (o que altera): preferência para o "apelido" curado da matéria
//   (sf_apelido), que traz a substância mesmo quando a ementa é genérica; senão
//   o trecho após a identificação da lei; senão o objeto inicial ("Anexo X").
// Retorna '' quando não é lei orçamentária.
function plnResumoOrcamentario(p) {
  const e = (p.ementa || '').replace(/\s+/g, ' ').trim();
  if (!e) return '';
  const verbo = (e.match(/^([A-Za-zÀ-ú]+)/) || [])[1] || 'Altera';
  let sigla = '', artigo = 'a', ref = '', ancora = null;
  if (/plano plurianual|\bPPA\b/i.test(e)) {
    sigla = 'PPA'; artigo = 'o';
    ancora = e.match(/plano plurianual\D{0,8}(20\d{2})\s*[-–\/a\s]+\s*(20\d{2})/i);
    if (ancora) ref = `${ancora[1]}-${ancora[2]}`;
  } else if (/diretrizes\b[^.]*\bor[çc]ament|diretrizes para a elabora|\bLDO\b/i.test(e)) {
    sigla = 'LDO';
    ancora = e.match(/lei or[çc]ament[áa]ria de(?:\s+(20\d{2}))?/i); ref = ancora?.[1] || '';
  } else if (/estima a receita e fixa a despesa|lei or[çc]ament[áa]ria anual|\bLOA\b/i.test(e)) {
    sigla = 'LOA';
    ancora = e.match(/exerc[íi]cio financeiro de(?:\s+(20\d{2}))?/i); ref = ancora?.[1] || '';
  }
  if (!sigla) return '';
  let det = (p.apelido || '').replace(/\s+/g, ' ').trim();   // apelido curado = melhor detalhe
  if (!det && ancora) {
    det = e.slice(ancora.index + ancora[0].length)
      .replace(/^[\s,;.)]+/, '')
      .replace(/^(?:para|a fim de|com o objetivo de|de modo a|visando a?)\s+/i, '')
      .replace(/^(?:alterar|modificar|dispor sobre)\s+(?:o|a|os|as)\s+/i, '')
      .replace(/\s*,?\s*e d[áa] outras provid[êe]ncias.*$/i, '')
      .replace(/\s*,?\s*para os? fins? que especifica.*$/i, '')
      .replace(/[\s,;.]+$/, '').trim();
  }
  if (!det || det.length < 4) {
    const mAnexo = e.match(/\bAnexos?\s+[IVXLCDM\d]+(?:\s*(?:,|e)\s*[IVXLCDM\d]+)*/i);
    det = mAnexo ? mAnexo[0] : '';
  }
  det = _detalheCurto(det);
  return [verbo, artigo, sigla, ref].filter(Boolean).join(' ') + (det ? ` · ${det}` : '');
}

function plnRotulo(p, max = 140) {
  const resumoCredito = plnResumoCredito(p.ementa);
  if (resumoCredito) return resumoCredito;   // ementa de crédito → resumo enxuto
  const resumoOrcam = plnResumoOrcamentario(p);
  if (resumoOrcam) return resumoOrcam;        // LOA/LDO/PPA → sigla + ano + detalhe
  const apelido = (p.apelido || '').replace(/\s+/g, ' ').trim();
  if (apelido) return _detalheCurto(apelido, max);  // apelido curado da matéria
  const ementa = (p.ementa || '').replace(/\s+/g, ' ').trim();
  const titulo = (p.titulo || '').replace(/\s+/g, ' ').trim();
  // Aceita o título da agenda só se parecer uma frase útil (não "...(", etc.).
  const tituloBom = titulo.length >= 12 && /[a-zà-ú]{4,}/i.test(titulo) && !/\($/.test(titulo);
  const fonte = ementa || (tituloBom ? titulo : '');
  if (!fonte) return '';
  if (fonte.length <= max) return fonte;
  const corte = fonte.slice(0, max);
  const esp = corte.lastIndexOf(' ');
  return (esp > max * 0.6 ? corte.slice(0, esp) : corte).replace(/[\s,;.:-]+$/, '') + '…';
}

function _htmlImpressaoPauta(vetos, plns) {
  const esc = escapeHtml;
  const bm = chave => 'i_' + String(chave).replace(/[^\w]/g, '_');
  const logo = chrome.runtime.getURL('icons/podemos-logo.png');
  const meta = `${app.sessaoAtiva ? 'Sessão: ' + esc(app.sessaoAtiva.nome) + ' · ' : ''}${new Date().toLocaleDateString('pt-BR')} · ${vetos.length} veto(s)${plns.length ? ' · ' + plns.length + ' ' + rotuloItensCN(plns) : ''}`;

  const ixItem = (anchor, rotulo, cls) => `<li><a class="${cls}" href="#${anchor}"><span class="t">${rotulo}</span><span class="ld"></span></a></li>`;
  const clsVeto = v => v.cor === 'verde' ? 'ix-verde' : (v.cor === 'azul' ? 'ix-azul' : 'ix-veto');
  const temCor = vetos.some(v => v.cor === 'verde' || v.cor === 'azul');
  const indice = (vetos.length || plns.length) ? `
    <section class="indice">
      <h2>Índice</h2>
      ${temCor ? '<p class="ix-leg"><span class="dot az">●</span> Iniciado no Senado &nbsp;&nbsp; <span class="dot vd">●</span> Iniciado na Câmara</p>' : ''}
      <ul>
        ${vetos.map(v => ixItem(bm(v.key), `VET ${esc(v.numero)} — ${esc(v.tipo)}${v.assunto ? '  ·  ' + esc(v.assunto) : ''}`, clsVeto(v))).join('')}
        ${plns.map(p => { const rot = plnRotulo(p); return ixItem(bm(p.key), `${esc(p.sigla)} ${esc(p.numero)}${rot ? '  ·  ' + esc(rot) : ''}`, 'ix-pln'); }).join('')}
      </ul>
    </section>` : '';

  const vetosHtml = vetos.map(v => {
    const razIdx = razoesIndex(v);
    const corpo = (v.dispositivos || []).map(d => {
      let h = `<p class="disp"><span class="cod">${esc(d.codigo)} — </span><strong>Resumo:</strong> ${esc(d.resumo || '—')}</p>`;
      const rz = razIdx.get(d.codigo);
      if (rz) {   // razões do veto logo abaixo de cada dispositivo
        h += `<p class="raz raz-ind"><strong>Razões do veto:</strong> ${esc(rz.resumo)}</p>`;
      }
      return h;
    }).join('');
    const resumoProj = v.resumoProjeto ? `<p><strong>Resumo do Projeto:</strong> ${esc(v.resumoProjeto)}</p>` : '';
    const razTotal = (v.tipo === 'Total' && v.razoesProjeto) ? `<p class="raz"><strong>Razões do veto:</strong> ${esc(v.razoesProjeto)}</p>` : '';
    const vazio = (!(v.dispositivos || []).length && !(v.tipo === 'Total' && v.razoesProjeto))
      ? `<p class="vazio">(sem resumos — gere a análise antes de exportar)</p>` : '';
    return `<div class="bloco" id="${bm(v.key)}">
      <h3 class="item-h">VET ${esc(v.numero)} — ${esc(v.tipo)}${v.assunto ? '<span class="ass">  ·  ' + esc(v.assunto) + '</span>' : ''}</h3>
      ${resumoProj}${razTotal}${corpo}${vazio}
    </div>`;
  }).join('');

  const plnsHtml = plns.length ? `
    <h2 class="sec">${esc(tituloSecaoPlns(plns))}</h2>
    ${plns.map(p => { const rot = plnRotulo(p); return `
      <div class="bloco" id="${bm(p.key)}">
        <h3 class="item-h">${esc(p.sigla)} ${esc(p.numero)}${rot ? '<span class="ass">  ·  ' + esc(rot) + '</span>' : ''}</h3>
        ${p.autor ? `<p><strong>Autor:</strong> ${esc(p.autor)}</p>` : ''}
        ${p.ementa ? `<p><strong>Ementa:</strong> ${esc(p.ementa)}</p>` : ''}
        <p class="raz"><strong>Análise:</strong> ${p.analise ? esc(p.analise) : '<span class="vazio">(sem análise — gere ou escreva antes de exportar)</span>'}</p>
      </div>`; }).join('')}` : '';

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Pauta do Congresso Nacional</title>
  <style>
    @page { size:A4; margin:16mm; }
    * { box-sizing:border-box; margin:0; padding:0; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    body { font-family:'Segoe UI',Arial,sans-serif; color:#1a1a1a; }
    .cab { display:flex; align-items:center; gap:16px; }
    .cab .tit { flex:1; text-align:center; }
    .cab .tit h1 { font-size:16pt; font-weight:700; color:#003c1f; }
    .cab .tit p  { font-size:10pt; color:#003c1f; }
    .cab img { height:42px; }
    .cab .sp { width:42px; }
    .rule { border-bottom:2px solid #00A859; margin:6px 0 8px; }
    .meta { text-align:center; font-style:italic; font-size:9pt; color:#6b7280; margin-bottom:14px; }
    .indice { break-after:page; page-break-after:always; }
    .indice h2 { font-size:13pt; color:#003c1f; margin-bottom:8px; }
    .indice ul { list-style:none; }
    .indice li { font-size:10.5pt; margin-bottom:3px; }
    .indice a { display:flex; align-items:baseline; text-decoration:none; color:#178080; }
    .indice a.ix-pln { color:#b45309; }
    .indice a.ix-verde { color:#108a3c; }
    .indice a.ix-azul  { color:#155fbf; }
    .ix-leg { font-size:9pt; color:#6b7280; font-style:italic; margin-bottom:8px; }
    .ix-leg .dot { font-style:normal; }
    .ix-leg .dot.az { color:#155fbf; }
    .ix-leg .dot.vd { color:#108a3c; }
    .indice a .ld { flex:1 1 auto; border-bottom:1px dotted #b9c2cc; margin:0 5px; position:relative; top:-3px; }
    .indice a::after { content: target-counter(attr(href url), page); color:#444; white-space:nowrap; }
    .item-h { font-size:13pt; font-weight:700; border-bottom:1px solid #ccc; padding-bottom:3px; margin-top:18px; page-break-after:avoid; break-after:avoid; }
    .item-h .ass { font-weight:400; font-size:11pt; }
    .sec { font-size:13pt; color:#003c1f; border-bottom:2px solid #00A859; padding-bottom:3px; margin:26px 0 6px; page-break-after:avoid; break-after:avoid; }
    p { font-size:10.5pt; line-height:1.6; margin:8px 0; page-break-inside:avoid; break-inside:avoid; }
    .disp .cod { font-weight:700; color:#178080; }
    .raz strong { color:#b45309; }
    .raz-ind { padding-left:16px; }
    .vazio { color:#999; font-style:italic; }
    .ft { margin-top:24px; padding-top:8px; border-top:1px solid #e5e7eb; font-size:8.5pt; color:#9ca3af; text-align:center; }
  </style></head><body>
    <div class="cab">
      <div class="sp"></div>
      <div class="tit"><h1>Pauta do Congresso Nacional</h1><p>Liderança do Podemos na Câmara dos Deputados</p></div>
      <img src="${logo}" alt="">
    </div>
    <div class="rule"></div>
    <div class="meta">${meta}</div>
    ${indice}
    ${vetosHtml}
    ${plnsHtml}
    <div class="ft">Documento gerado pelo SisPode · Liderança do Podemos · Câmara dos Deputados</div>
  </body></html>`;
}

async function exportarDocx() {
  const { vetos, plns } = _selecaoExport();
  if (!vetos.length && !plns.length) { mostrarToast('Nenhum item para exportar.', 'aviso'); return; }
  if (typeof docx === 'undefined') { mostrarToast('Biblioteca de exportação não carregada.', 'erro'); return; }
  await _garantirDetalhes(vetos);

  mostrarToast('Gerando documento Word…', '');
  const {
    Document, Paragraph, TextRun, Packer, BorderStyle,
    Table, TableRow, TableCell, WidthType, AlignmentType, ImageRun, VerticalAlign,
    Bookmark, PageReference, InternalHyperlink, TabStopType, TabStopPosition, LeaderType, PageBreak,
  } = docx;
  const L15 = { line: 360, lineRule: 'auto' };  // entrelinhas 1,5 (240 = simples)
  const GAP_DISP = 480;                          // espaçamento 2,0 (duplo) entre dispositivos
  const NB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const SEM_BORDA = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };
  const bmId = chave => 'i_' + String(chave).replace(/[^\w]/g, '_');   // id de bookmark p/ o índice
  const logoBytes = await carregarLogoBytes();

  const filhos = [];

  // Cabeçalho institucional: [vazio | título centralizado | logo à direita]
  filhos.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: SEM_BORDA,
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 18, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({})] }),
      new TableCell({ width: { size: 64, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { ...L15 }, children: [new TextRun({ text: 'Pauta do Congresso Nacional', bold: true, size: 28, color: '003c1f' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { ...L15 }, children: [new TextRun({ text: 'Liderança do Podemos na Câmara dos Deputados', size: 20, color: '003c1f' })] }),
      ] }),
      new TableCell({ width: { size: 18, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [
        logoBytes
          ? new Paragraph({ alignment: AlignmentType.RIGHT, children: [new ImageRun({ data: logoBytes, type: 'png', transformation: { width: 104, height: 47 } })] })
          : new Paragraph({}),
      ] }),
    ] })],
  }));
  // Régua verde institucional + linha de metadados.
  filhos.push(new Paragraph({ spacing: { before: 40, after: 120 }, border: { bottom: { color: '00A859', space: 1, style: BorderStyle.SINGLE, size: 12 } }, children: [] }));
  filhos.push(new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { after: 220, ...L15 },
    children: [new TextRun({ text: `${app.sessaoAtiva ? 'Sessão: ' + app.sessaoAtiva.nome + ' · ' : ''}${new Date().toLocaleDateString('pt-BR')} · ${vetos.length} veto(s)${plns.length ? ' · ' + plns.length + ' ' + rotuloItensCN(plns) : ''}`, italics: true, size: 16, color: '6b7280' })],
  }));

  // Índice (sumário) com a página de cada item — os números são preenchidos
  // pelo Word ao abrir (features.updateFields). Cada entrada é um link interno
  // que salta para o bookmark correspondente.
  if (vetos.length || plns.length) {
    filhos.push(new Paragraph({ spacing: { before: 60, after: 40, ...L15 }, children: [new TextRun({ text: 'Índice', bold: true, size: 22, color: '003c1f' })] }));
    // Legenda das cores (casa iniciadora), quando há vetos classificados.
    if (vetos.some(v => v.cor === 'verde' || v.cor === 'azul')) {
      filhos.push(new Paragraph({ spacing: { after: 80, ...L15 }, children: [
        new TextRun({ text: '● ', bold: true, size: 16, color: '155fbf' }), new TextRun({ text: 'Iniciado no Senado     ', italics: true, size: 14, color: '6b7280' }),
        new TextRun({ text: '● ', bold: true, size: 16, color: '108a3c' }), new TextRun({ text: 'Iniciado na Câmara', italics: true, size: 14, color: '6b7280' }),
      ] }));
    }
    const corVeto = v => v.cor === 'verde' ? '108a3c' : (v.cor === 'azul' ? '155fbf' : '178080');
    const tabIndice = [{ type: TabStopType.RIGHT, position: TabStopPosition.MAX, leader: LeaderType.DOT }];
    const entradaIndice = (anchor, rotulo, cor) => new Paragraph({
      tabStops: tabIndice, spacing: { after: 40, ...L15 },
      children: [
        new InternalHyperlink({ anchor, children: [new TextRun({ text: rotulo, size: 18, color: cor })] }),
        new TextRun({ text: '\t', size: 18 }),
        new PageReference(anchor),
      ],
    });
    vetos.forEach(v => filhos.push(entradaIndice(bmId(v.key), `VET ${v.numero} — ${v.tipo}${v.assunto ? '  ·  ' + v.assunto : ''}`, corVeto(v))));
    plns.forEach(p => { const rot = plnRotulo(p); filhos.push(entradaIndice(bmId(p.key), `${p.sigla} ${p.numero}${rot ? '  ·  ' + rot : ''}`, 'b45309')); });
    filhos.push(new Paragraph({ children: [new PageBreak()] }));
  }

  vetos.forEach(v => {
    // Cabeçalho mínimo para identificar o veto.
    filhos.push(new Paragraph({
      spacing: { before: 360, after: 30, ...L15 },
      border: { bottom: { color: 'cccccc', space: 1, style: BorderStyle.SINGLE, size: 6 } },
      children: [
        new Bookmark({ id: bmId(v.key), children: [
          new TextRun({ text: `VET ${v.numero} — ${v.tipo}`, bold: true, size: 24 }),
          new TextRun({ text: v.assunto ? `  ·  ${v.assunto}` : '', size: 20 }),
        ] }),
      ],
    }));

    // Resumo do projeto (logo abaixo do cabeçalho do veto).
    if (v.resumoProjeto) {
      filhos.push(new Paragraph({ spacing: { before: 40, after: 40, ...L15 }, children: [new TextRun({ text: 'Resumo do Projeto: ', bold: true, size: 18 }), new TextRun({ text: v.resumoProjeto, size: 18 })] }));
    }

    // Veto total: as razões valem para o projeto inteiro.
    if (v.tipo === 'Total' && v.razoesProjeto) {
      filhos.push(new Paragraph({ spacing: { before: 60, ...L15 }, indent: { left: 567 }, children: [new TextRun({ text: 'Razões do veto: ', bold: true, size: 18, color: 'b45309' }), new TextRun({ text: v.razoesProjeto, size: 18 })] }));
    }

    const razIdx = razoesIndex(v);
    (v.dispositivos || []).forEach(d => {
      filhos.push(new Paragraph({
        spacing: { before: GAP_DISP, ...L15 },
        children: [
          new TextRun({ text: `${d.codigo} — `, bold: true, size: 20, color: '178080' }),
          new TextRun({ text: 'Resumo: ', bold: true, size: 18 }),
          new TextRun({ text: d.resumo || '—', size: 18 }),
        ],
      }));
      // Razões do veto logo abaixo de cada dispositivo (indentada).
      const rz = razIdx.get(d.codigo);
      if (rz) {
        filhos.push(new Paragraph({ spacing: { before: 60, ...L15 }, indent: { left: 567 }, children: [
          new TextRun({ text: 'Razões do veto: ', bold: true, size: 18, color: 'b45309' }),
          new TextRun({ text: rz.resumo, size: 18 }),
        ] }));
      }
    });
    if (!(v.dispositivos || []).length && !(v.tipo === 'Total' && v.razoesProjeto)) {
      filhos.push(new Paragraph({ spacing: { ...L15 }, children: [new TextRun({ text: '(sem resumos — gere a análise antes de exportar)', size: 16, italics: true, color: '999999' })] }));
    }
  });

  // Seção de PLNs / MPVs de crédito (quando uma pauta está ativa).
  if (plns.length) {
    filhos.push(new Paragraph({
      spacing: { before: 480, after: 80, ...L15 },
      border: { bottom: { color: '00A859', space: 1, style: BorderStyle.SINGLE, size: 8 } },
      children: [new TextRun({ text: tituloSecaoPlns(plns), bold: true, size: 22, color: '003c1f' })],
    }));
    plns.forEach(p => {
      const rot = plnRotulo(p);
      filhos.push(new Paragraph({
        spacing: { before: 300, after: 30, ...L15 },
        border: { bottom: { color: 'cccccc', space: 1, style: BorderStyle.SINGLE, size: 6 } },
        children: [
          new Bookmark({ id: bmId(p.key), children: [
            new TextRun({ text: `${p.sigla} ${p.numero}`, bold: true, size: 24 }),
            new TextRun({ text: rot ? `  ·  ${rot}` : '', size: 20 }),
          ] }),
        ],
      }));
      if (p.autor)  filhos.push(new Paragraph({ spacing: { ...L15 }, children: [new TextRun({ text: 'Autor: ', bold: true, size: 18 }), new TextRun({ text: p.autor, size: 18 })] }));
      if (p.ementa) filhos.push(new Paragraph({ spacing: { before: 20, ...L15 }, children: [new TextRun({ text: 'Ementa: ', bold: true, size: 18 }), new TextRun({ text: p.ementa, size: 18 })] }));
      filhos.push(new Paragraph({
        spacing: { before: 60, ...L15 },
        children: [
          new TextRun({ text: 'Análise: ', bold: true, size: 18, color: 'b45309' }),
          new TextRun({ text: p.analise || '(sem análise — gere ou escreva antes de exportar)', size: 18, italics: !p.analise, color: p.analise ? undefined : '999999' }),
        ],
      }));
    });
  }

  try {
    const blob = await Packer.toBlob(new Document({ features: { updateFields: true }, sections: [{ properties: {}, children: filhos }] }));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefixo = app.sessaoAtiva ? 'Pauta_Congresso' : 'Vetos_Congresso';
    const sufixo = app.sessaoAtiva ? '_' + app.sessaoAtiva.nome.replace(/[^\w]+/g, '_').slice(0, 40) : '';
    a.download = `${prefixo}${sufixo}_${new Date().toISOString().slice(0, 10)}.docx`;
    a.click();
    URL.revokeObjectURL(url);
    mostrarToast(`✓ Word gerado (${vetos.length} veto(s)${plns.length ? ' + ' + plns.length + ' ' + rotuloItensCN(plns) : ''}).`, 'sucesso');
  } catch (e) { console.error('[congresso] exportarDocx', e); mostrarToast('Erro ao gerar Word: ' + e.message, 'erro'); }
}

// ============================================================
//  UTILITÁRIOS
// ============================================================
function sleep(ms) {
  return new Promise((resolve, reject) => {
    if (_abort.signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const id = setTimeout(resolve, ms);
    _abort.signal.addEventListener('abort', () => { clearTimeout(id); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}

function normalizar(s) {
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Escapa o texto e destaca (<mark>) as ocorrências do termo de busca,
 *  de forma insensível a acentos/caixa. Mapeia os índices da versão
 *  normalizada de volta para o texto escapado original. */
function marca(texto, termo) {
  const esc = escapeHtml(texto);
  const tN = normalizar(termo);
  if (!tN) return esc;
  // String normalizada + mapa normIdx → idx no texto escapado.
  let norm = ''; const map = [];
  for (let i = 0; i < esc.length; i++) {
    const n = normalizar(esc[i]);
    for (let k = 0; k < n.length; k++) { norm += n[k]; map.push(i); }
  }
  map.push(esc.length);
  let out = '', last = 0, from = 0, pos;
  while ((pos = norm.indexOf(tN, from)) >= 0) {
    const ini = map[pos];
    const fim = map[Math.min(pos + tN.length, map.length - 1)];
    out += esc.slice(last, ini) + '<mark>' + esc.slice(ini, fim) + '</mark>';
    last = fim; from = pos + tN.length;
  }
  return out + esc.slice(last);
}

function mostrarToast(msg, tipo = '') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `toast ${tipo}`;
  toast.style.display = 'block';
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => { toast.style.display = 'none'; }, 4500);
}
