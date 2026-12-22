// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
/* ============================================================
   DESTAQUES LEGISLATIVOS – PODEMOS
   Lógica Principal (sem inline handlers — compatível com CSP MV3)
   ============================================================ */

'use strict';

// ---------- CONFIGURAÇÕES ----------
const API_BASE      = 'https://dadosabertos.camara.leg.br/api/v2';
const PPLEN_BASE    = 'https://www.camara.leg.br/pplen/destaques.html';
const GEMINI_BASE   = 'https://generativelanguage.googleapis.com/v1beta/models';
const FIREBASE_URL  = 'https://plenario-podemos-default-rtdb.firebaseio.com';
const COD_ORGAO     = 180;

// Situações em que o destaque NÃO está mais pendente de votação. "Aprovado" e
// "mantido o texto" são resultados de votação já ocorrida e faltavam aqui: o
// destaque continuava na aba de ativos com a etiqueta "Ativo" (e a cor de
// concluído do mapa abaixo), e a assessoria preparava orientação para votação
// que já tinha acontecido — varredura de 15/09/2026.
const SITUACOES_INATIVAS = ['retirado', 'prejudicado', 'rejeitado', 'aprovado', 'mantido o texto',
  'não admitido', 'nao admitido', 'inadmitido', 'não admitida', 'nao admitida'];

const SITUACAO_CLASSES = {
  'retirado':        'status-retirado',
  'prejudicado':     'status-prejudicado',
  'rejeitado':       'status-rejeitado',
  'aprovado':        'status-aprovado',
  'mantido o texto': 'status-mantido',
  'não admitido':    'status-rejeitado',
  'nao admitido':    'status-rejeitado',
};

// ---------- PROVEDORES DE IA ----------
// Cada provedor encapsula suas particularidades (auth, formato de body,
// PDF inline, listagem de modelos, extração de texto da resposta).
// `montarRequest({prompt, pdfs, modelo, apiKey})` retorna {url, headers, body}.
// `extrairTexto(json)` retorna a string bruta que será passada a JSON.parse
// (com fallback tolerante na função `gerarAnalise`).
const PROVEDORES = {
  gemini: {
    id:    'gemini',
    label: 'Google Gemini',
    regexChave:  /^[\w.-]{20,}$/,
    placeholderChave: 'AIzaSy... ou AQ....',
    hintChave:   'Obtenha em aistudio.google.com → Get API key',
    modelosFallback: [
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro',   displayName: 'Gemini 2.5 Pro'   },
    ],
    async listarModelos(apiKey) {
      const res = await fetch(`${GEMINI_BASE}?pageSize=50`, { headers: { 'x-goog-api-key': apiKey } });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || `Erro HTTP ${res.status}`);
      return (json.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent')
                  && (m.name || '').includes('gemini'))
        .map(m => ({
          id:          (m.name || '').replace(/^models\//, ''),
          displayName: m.displayName || m.name,
        }));
    },
    montarRequest({ prompt, pdfs, modelo, apiKey }) {
      const parts = [];
      for (const p of pdfs) {
        parts.push({ inline_data: {
          mime_type: p.mimeType || 'application/pdf',
          data:      arrayBufferToBase64(p.buffer),
        }});
      }
      parts.push({ text: prompt });
      return {
        url: `${GEMINI_BASE}/${modelo}:generateContent`,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: {
          contents: [{ parts }],
          generationConfig: {
            maxOutputTokens:  1500,
            responseMimeType: 'application/json',
          },
        },
      };
    },
    extrairTexto(json) {
      return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    },
    extrairErro(json, status) {
      return json.error?.message || `Erro HTTP ${status}`;
    },
  },

  openai: {
    id:    'openai',
    label: 'OpenAI (ChatGPT)',
    regexChave:  /^sk-[\w-]{20,}$/,
    placeholderChave: 'sk-...',
    hintChave:   'Obtenha em platform.openai.com/api-keys',
    // Prefixos de modelos relevantes para análise multimodal
    prefixosModelos: ['gpt-5', 'gpt-4.1', 'gpt-4o', 'o4'],
    modelosFallback: [
      { id: 'gpt-5',     displayName: 'GPT-5' },
      { id: 'gpt-4.1',   displayName: 'GPT-4.1' },
      { id: 'gpt-4o',    displayName: 'GPT-4o' },
    ],
    async listarModelos(apiKey) {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${apiKey}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error?.message || `Erro HTTP ${res.status}`);

      const lista = (json.data || [])
        .map(m => m.id)
        .filter(id => this.prefixosModelos.some(p => id.startsWith(p)));

      if (!lista.length) return this.modelosFallback;
      return lista.map(id => ({ id, displayName: id }));
    },
    montarRequest({ prompt, pdfs, modelo, apiKey }) {
      const content = [];
      for (const p of pdfs) {
        const base64 = arrayBufferToBase64(p.buffer);
        content.push({
          type:      'input_file',
          filename:  'documento.pdf',
          file_data: `data:${p.mimeType || 'application/pdf'};base64,${base64}`,
        });
      }
      content.push({ type: 'input_text', text: prompt });

      return {
        url: 'https://api.openai.com/v1/responses',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type':  'application/json',
        },
        body: {
          model: modelo,
          input: [{ role: 'user', content }],
          text:  { format: { type: 'json_object' } },
          temperature:       0,
          max_output_tokens: 1500,
        },
      };
    },
    extrairTexto(json) {
      // Responses API: output[].content[] com itens type:'output_text'
      const output = json.output || [];
      for (const item of output) {
        for (const c of (item.content || [])) {
          if (c.type === 'output_text' && c.text) return c.text.trim();
        }
      }
      // Fallback: campo direto "output_text" agregado pela SDK
      return (json.output_text || '').trim();
    },
    extrairErro(json, status) {
      return json.error?.message || `Erro HTTP ${status}`;
    },
  },

  anthropic: {
    id:    'anthropic',
    label: 'Anthropic (Claude)',
    regexChave:  /^sk-ant-[\w-]{20,}$/,
    placeholderChave: 'sk-ant-...',
    hintChave:   'Obtenha em console.anthropic.com → Settings → API Keys',
    // Lista de fallback (usada offline ou se a API falhar); o botão
    // "Carregar modelos" busca a lista ao vivo em GET /v1/models.
    modelosFallback: [
      { id: 'claude-opus-4-8',           displayName: 'Claude Opus 4.8'   },
      { id: 'claude-opus-4-7',           displayName: 'Claude Opus 4.7'   },
      { id: 'claude-sonnet-4-6',         displayName: 'Claude Sonnet 4.6' },
      { id: 'claude-haiku-4-5-20251001', displayName: 'Claude Haiku 4.5'  },
    ],
    async listarModelos(apiKey) {
      const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      const lista = (j.data || []).map(m => ({ id: m.id, displayName: m.display_name || m.id }));
      return lista.length ? lista : this.modelosFallback;
    },
    montarRequest({ prompt, pdfs, modelo, apiKey }) {
      const content = [];
      for (const p of pdfs) {
        content.push({
          type:   'document',
          source: {
            type:       'base64',
            media_type: p.mimeType || 'application/pdf',
            data:       arrayBufferToBase64(p.buffer),
          },
        });
      }
      // Reforça instrução de JSON puro no prompt (Anthropic não tem flag
      // nativa equivalente a responseMimeType; parsing tolerante cuida do resto)
      const promptComJSON = prompt
        + '\n\nIMPORTANTE: responda APENAS com JSON válido no formato'
        + ' {"votoSim":"","votoNao":"","explicacao":""} — sem markdown,'
        + ' sem fences ```, sem texto antes ou depois do JSON.';
      content.push({ type: 'text', text: promptComJSON });

      return {
        url: 'https://api.anthropic.com/v1/messages',
        headers: {
          'x-api-key':         apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
          'Content-Type':      'application/json',
        },
        body: {
          model:       modelo,
          max_tokens:  1500,
          messages: [{ role: 'user', content }],
        },
      };
    },
    extrairTexto(json) {
      // Messages API: content[] com itens type:'text'
      for (const item of (json.content || [])) {
        if (item.type === 'text' && item.text) return item.text.trim();
      }
      return '';
    },
    extrairErro(json, status) {
      return json.error?.message || json.error?.type || `Erro HTTP ${status}`;
    },
  },
};

// ---------- ESTADO ----------
let app = {
  sessaoAtual:     null,
  proposicaoAtiva: null,
  destinqueAtivo:  null,
  filtroAtual:     'ativos',
  buscaProposicoes:'',
  toastTimer:      null,
  syncTimer:       null,
  sessaoParaApagar: null,   // ID da sessão aguardando confirmação de exclusão
  config: {
    provedor:    'gemini',
    apiKey:      '',
    modelo:      'gemini-2.5-flash-preview-04-17',
    profundidade:'resumo',
  },
};

// ---------- INICIALIZAÇÃO ----------
document.addEventListener('DOMContentLoaded', () => {
  configurarPDF();

  // A navegação da home vem PRIMEIRO, e de propósito.
  //
  // registrarEventos() faz ~40 getElementById().addEventListener() em sequência,
  // sem guarda. Um único elemento ausente — um panel.html defasado depois de uma
  // atualização parcial da pasta da extensão — lança TypeError e mata todo o
  // resto da função. Como renderHomeGrid() ficava no fim dela, o efeito era o
  // pior possível: a tela abria normal e NENHUM card respondia ao clique, sem
  // erro visível. "Cliquei no módulo e não aconteceu nada" é exatamente a cara
  // desse defeito. Renderizando a home antes, a navegação sobrevive à falha.
  try { renderHomeGrid(); } catch (e) { console.error('[painel] home:', e); }

  try {
    registrarEventos();
  } catch (e) {
    // E o que falhar depois disso é DITO, não engolido: silêncio aqui manda o
    // usuário clicar num botão morto sem nunca saber por quê.
    console.error('[painel] registrarEventos parou em:', e);
    avisarFalhaDeBoot(e);
  }

  carregarConfiguracao();
  carregarHistorico();
  // Pré-carrega o histórico na sidebar sem sair da home
});

/**
 * Banner de falha de inicialização. Aparece na própria tela porque o console da
 * extensão exige abrir chrome://extensions → Erros, e ninguém faz isso antes de
 * reportar "não acontece nada".
 */
function avisarFalhaDeBoot(erro) {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;padding:10px 16px;'
    + 'background:#7a1f1f;color:#fff;font-size:12.5px;line-height:1.5;font-family:inherit';
  el.textContent = 'Falha ao inicializar o painel: ' + (erro?.message || erro)
    + ' — a pasta da extensão pode estar com arquivos de versões diferentes. Recarregue em chrome://extensions após copiar todos os arquivos.';
  document.body.appendChild(el);
}

function configurarPDF() {
  if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('libs/pdf.worker.min.js');
  }
}

// ============================================================
//  REGISTRO CENTRALIZADO DE EVENTOS (sem onclick no HTML)
// ============================================================
function registrarEventos() {

  // Botão Voltar ao Início
  document.getElementById('btn-voltar-home')
    .addEventListener('click', voltarHome);

  // Botão Nova Sessão
  document.getElementById('btn-nova-sessao')
    .addEventListener('click', abrirModalNovaSessao);

  // Botão Atualizar Destaques
  document.getElementById('btn-atualizar')
    .addEventListener('click', atualizarDestaques);

  // Botão Criar Sessão
  document.getElementById('btn-criar-sessao')
    .addEventListener('click', criarSessao);

  // Botão Exportar Word
  document.getElementById('btn-exportar-docx')
    .addEventListener('click', exportarDocx);

  // Botão Exportar WhatsApp
  document.getElementById('btn-exportar-whatsapp')
    .addEventListener('click', exportarWhatsapp);

  // Configurações
  document.getElementById('btn-configuracoes')
    .addEventListener('click', abrirConfiguracoes);

  document.getElementById('btn-salvar-config')
    .addEventListener('click', salvarConfiguracao);

  document.getElementById('btn-testar-ia')
    .addEventListener('click', testarConexaoIA);

  document.getElementById('btn-carregar-modelos')
    .addEventListener('click', carregarModelosDisponiveis);

  document.getElementById('btn-toggle-key')
    .addEventListener('click', () => {
      const input = document.getElementById('config-api-key');
      input.type  = input.type === 'password' ? 'text' : 'password';
    });

  // Troca de provedor: limpa chave/modelo, atualiza hint e placeholder
  document.getElementById('config-provedor')
    .addEventListener('change', () => aoTrocarProvedor({ limparChave: true }));

  // Sub-painéis do Orçamento. Com `?.` porque estes botões são novos: numa pasta
  // com panel.html antigo, exigi-los derrubava todo o registro seguinte.
  document.getElementById('btn-sub-emendas')
    ?.addEventListener('click', () => abrirSubpainelOrcamento('emendas.html'));
  document.getElementById('btn-sub-notas')
    ?.addEventListener('click', () => abrirSubpainelOrcamento('orcamento-notas.html'));
  document.getElementById('btn-sub-portarias')
    ?.addEventListener('click', () => abrirSubpainelOrcamento('portarias.html'));
  // Sub-painéis de Comissões (Gestão / Pautas), pelo mesmo motivo.
  document.getElementById('btn-sub-gestao')
    ?.addEventListener('click', () => abrirSubpainelComissoes('comissoes.html'));
  document.getElementById('btn-sub-pautas-comissoes')
    ?.addEventListener('click', () => abrirSubpainelComissoes('pautas-comissoes.html'));

  // Fechar modais via data-fecha
  document.querySelectorAll('[data-fecha]').forEach(btn => {
    btn.addEventListener('click', () => fecharModal(btn.dataset.fecha));
  });

  // Fechar modal clicando no overlay
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', e => {
      if (e.target === overlay) fecharModal(overlay.id);
    });
  });

  // Filtros de destaques
  document.querySelectorAll('.filtro-tab').forEach(tab => {
    tab.addEventListener('click', () => filtrarDestaques(tab.dataset.filtro, tab));
  });

  // Upload na tela inicial
  const inputPdf  = document.getElementById('input-pdf');
  const uploadArea = document.getElementById('upload-area');

  inputPdf.addEventListener('change', e => {
    if (e.target.files[0]) processarPdfInicial(e.target.files[0]);
  });

  uploadArea.addEventListener('dragover', e => {
    e.preventDefault();
    uploadArea.classList.add('drag-over');
  });
  uploadArea.addEventListener('dragleave', () => uploadArea.classList.remove('drag-over'));
  uploadArea.addEventListener('drop', e => {
    e.preventDefault();
    uploadArea.classList.remove('drag-over');
    const file = e.dataTransfer.files[0];
    if (file && file.type === 'application/pdf') processarPdfInicial(file);
    else mostrarToast('Selecione um arquivo PDF válido.', 'erro');
  });

  // Upload no modal
  document.getElementById('input-pdf-modal')
    .addEventListener('change', e => {
      if (e.target.files[0]) processarPdfModal(e.target.files[0]);
    });

  document.getElementById('select-pauta-plenario')
    ?.addEventListener('change', e => {
      if (e.target.value) importarPautaPlenario(e.target.value);
    });

  // Busca de proposições
  const inputBusca  = document.getElementById('busca-proposicoes');
  const btnLimpar   = document.getElementById('btn-limpar-busca');

  inputBusca.addEventListener('input', () => {
    app.buscaProposicoes = inputBusca.value.trim().toLowerCase();
    btnLimpar.style.display = app.buscaProposicoes ? 'block' : 'none';
    renderizarProposicoesSidebar();
  });

  btnLimpar.addEventListener('click', () => {
    inputBusca.value       = '';
    app.buscaProposicoes   = '';
    btnLimpar.style.display = 'none';
    inputBusca.focus();
    renderizarProposicoesSidebar();
  });

  // Delegação de eventos: lista de proposições na sidebar
  document.getElementById('lista-proposicoes')
    .addEventListener('click', e => {
      const item = e.target.closest('.prop-item');
      if (item) selecionarProposicao(item.dataset.chave);
    });

  // Adicionar proposição manualmente
  document.getElementById('btn-add-prop')
    .addEventListener('click', adicionarProposicaoManual);
  document.getElementById('add-prop-input')
    .addEventListener('keydown', e => { if (e.key === 'Enter') adicionarProposicaoManual(); });

  // Delegação de eventos: histórico (carregar ou apagar)
  document.getElementById('lista-historico')
    .addEventListener('click', e => {
      // Verifica se clicou no botão de apagar — tem prioridade
      const deleteBtn = e.target.closest('.hist-item-delete');
      if (deleteBtn) {
        e.stopPropagation();
        abrirModalApagarSessao(deleteBtn.dataset.id, deleteBtn.dataset.titulo);
        return;
      }
      const item = e.target.closest('.hist-item');
      if (item) restaurarSessao(item.dataset.id);
    });

  // Confirmação de exclusão
  document.getElementById('btn-confirmar-apagar')
    .addEventListener('click', async () => {
      if (app.sessaoParaApagar) {
        await apagarSessao(app.sessaoParaApagar);
        fecharModal('modal-apagar-sessao');
        app.sessaoParaApagar = null;
      }
    });

  // Delegação de eventos: chips de proposição no modal (remover)
  document.getElementById('lista-proposicoes-modal')
    .addEventListener('click', e => {
      const btn = e.target.closest('.prop-chip-remove');
      if (btn) removerProposicaoPDF(btn.dataset.chave);
    });

  // Delegação de eventos: cards de destaque
  // O card INATIVO também abre — em consulta. Enquanto ele não abria, o voto,
  // a explicação e a orientação que a assessoria escreveu desapareciam no
  // instante em que o destaque era votado: a situação virava "aprovado", o
  // destaque saía dos ativos e o trabalho ficava sem como ser lido.
  document.getElementById('lista-destaques')
    .addEventListener('click', e => {
      const card = e.target.closest('.destaque-card');
      if (card) abrirDestaque(parseInt(card.dataset.index));
    });

  // Delegação: botões dentro do modal de destaque (dinâmico)
  document.getElementById('modal-destaque-body')
    .addEventListener('click', e => {
      if (e.target.closest('#btn-gerar-ia'))        gerarExplicacaoIA();
      if (e.target.closest('#btn-salvar-destaque')) salvarDestaqueManual();
      if (e.target.closest('#btn-toggle-manual'))   toggleManualIA();
      if (e.target.closest('#btn-limpar-manual'))   limparManualIA();
    });

  // Botão sincronização manual Firebase
  document.getElementById('btn-sync-manual')
    .addEventListener('click', sincronizarAgora);

  // Conferir na Câmara os destaques de todos os itens da sessão (17/12/2026)
  document.getElementById('btn-atualizar-todos')
    ?.addEventListener('click', () => atualizarDestaquesDeTodos({ manual: true }));
  document.getElementById('dest-auto-seg')
    ?.addEventListener('change', e => mudarIntervaloDestaques(e.target.value));

  // A home já foi renderizada no boot, antes destes registros — ver o comentário
  // no DOMContentLoaded. Não repetir aqui: duplicaria os listeners dos cards.

  // ── Aviso de versão desatualizada ──
  document.getElementById('btn-recarregar-ext')
    ?.addEventListener('click', () => {
      try { chrome.runtime.reload(); } catch (_) { location.reload(); }
    });
  // O rodapé exibe a versão DO MANIFEST, não um texto fixo — o texto fixo
  // ficou para trás num bump e fez a instalação parecer 3.1.5 sendo 3.2.0.
  try {
    const el = document.getElementById('versao-local');
    if (el) { const mf = chrome.runtime.getManifest(); el.textContent = 'v' + (mf.version_name || mf.version); }   // version_name: "4.1.8-1" (o Chrome só aceita números em version)
  } catch (_) { /* fora da extensão, fica o texto do HTML */ }
  verificarVersao();
  // A checagem única na abertura deixa aba antiga sem aviso para sempre —
  // MEDIDO em uso real: bump publicado e o usuário, com o painel aberto de
  // antes, não viu nada. Rechecagem a cada 30 min e ao voltar para a aba.
  setInterval(verificarVersao, 30 * 60e3);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) verificarVersao();
  });
}

// ---------- UPLOAD E PARSING DO PDF ----------

// Tela inicial: abre modal e pre-carrega o arquivo
function processarPdfInicial(file) {
  abrirModalNovaSessao();
  // Pequeno delay para o modal terminar de renderizar
  setTimeout(() => processarPdfModal(file), 100);
}

async function processarPdfModal(file) {
  const uploadInline = document.getElementById('upload-inline');
  const uploadText   = document.getElementById('upload-inline-text');

  uploadText.textContent = 'Lendo PDF...';
  uploadInline.classList.add('tem-arquivo');

  try {
    // Usa o parser de pauta compartilhado (pauta-parser.js) — mesmo do módulo
    // de Análise. Reconhece os dois formatos (compacto e extenso) e devolve os
    // itens da pauta sem capturar apensados/citações soltas no texto.
    const texto = await extrairTextoPdf(await file.arrayBuffer());
    let parsed = parsearPauta(texto);
    // Também aceita o PDF gerado pelo módulo de Plenário (formato próprio, com
    // as proposições na forma curta) — fallback quando o parser oficial não
    // reconhece nenhum item.
    if (!parsed.itens.length) {
      const plen = parsearPautaPlenarioExportada(texto);
      if (plen.itens.length) parsed = plen;
    }
    const props = parsed.itens.map(it => ({
      sigla:  it.sigla,
      numero: /^\d+$/.test(String(it.numero)) ? parseInt(it.numero, 10) : it.numero,
      ano:    parseInt(it.ano, 10),
      chave:  `${it.sigla} ${it.numero}/${it.ano}`,
      // Categoria do item (ex.: 'redacao_final') para sinalizar na UI.
      tipoCategoria:     it.tipoCategoria,
      // Ementa do PDF (exibida de imediato) e, para requerimentos de urgência,
      // o projeto cuja urgência é pedida — usado para buscar dados na API.
      ementaPauta:       it.ementa || null,
      projetoUrgenciado: it.projetoUrgenciado || null,
    }));

    if (props.length === 0) {
      mostrarToast('Nenhuma proposição encontrada no PDF.', 'aviso');
      uploadText.textContent = 'Clique para selecionar o PDF';
      uploadInline.classList.remove('tem-arquivo');
      return;
    }

    // Sugerir título da sessão pela data extraída pelo parser (cabeçalho da
    // pauta), e não pela 1ª data avulsa do texto — que no formato extenso é
    // uma data de tramitação (ex.: aprovação de urgência), não a da sessão.
    const tituloInput = document.getElementById('sessao-titulo');
    if (!tituloInput.value) {
      if (parsed.periodo) tituloInput.value = `Sessão de ${parsed.periodo}`;
      else if (parsed.titulo) tituloInput.value = parsed.titulo;   // PDF do Plenário traz o nome da pauta
    }

    uploadText.textContent = `${file.name} — ${props.length} proposição(ões) encontrada(s)`;
    window._proposicoesPDF = props;
    renderizarProposicoesPDF(props);
    document.getElementById('btn-criar-sessao').disabled = false;

  } catch (err) {
    console.error('Erro ao ler PDF:', err);
    mostrarToast('Erro ao ler o PDF. Tente novamente.', 'erro');
    uploadText.textContent = 'Clique para selecionar o PDF';
    uploadInline.classList.remove('tem-arquivo');
  }
}

// A extração de texto e o parsing da pauta vivem em pauta-parser.js
// (extrairTextoPdf / parsearPauta), compartilhados com o módulo de Análise.

function renderizarProposicoesPDF(props) {
  const lista = document.getElementById('lista-proposicoes-modal');
  const sec   = document.getElementById('proposicoes-encontradas');

  lista.innerHTML = props.map(p => `
    <div class="prop-chip">
      ${p.chave}
      <span class="prop-chip-remove" data-chave="${p.chave}" title="Remover">×</span>
    </div>
  `).join('');

  sec.style.display = 'block';
}

function removerProposicaoPDF(chave) {
  window._proposicoesPDF = (window._proposicoesPDF || []).filter(p => p.chave !== chave);
  const chip = document.querySelector(`.prop-chip-remove[data-chave="${chave}"]`);
  if (chip) chip.closest('.prop-chip').remove();
  if (!window._proposicoesPDF.length) {
    document.getElementById('btn-criar-sessao').disabled = true;
  }
}

// ---------- SESSÃO ----------
async function criarSessao() {
  const titulo = document.getElementById('sessao-titulo').value.trim()
    || `Sessão de ${new Date().toLocaleDateString('pt-BR')}`;

  const props  = window._proposicoesPDF || [];
  if (!props.length) { mostrarToast('Nenhuma proposição para criar a sessão.', 'aviso'); return; }

  const sessao = {
    id:          Date.now().toString(),
    titulo,
    data:        new Date().toISOString(),
    proposicoes: props.map(p => ({
      ...p,
      idCamara:   null,
      ementa:     null,
      autor:      null,
      statusDesc: null,
      destaques:  [],
      ultimaSync: null,
    })),
  };

  fecharModal('modal-nova-sessao');
  window._proposicoesPDF = [];

  await salvarSessao(sessao);
  await carregarSessao(normalizarSessao(sessao));
}

async function carregarSessao(sessao) {
  app.sessaoAtual      = sessao;
  app.proposicaoAtiva  = null;
  app.buscaProposicoes = '';
  const inputBusca = document.getElementById('busca-proposicoes');
  if (inputBusca) inputBusca.value = '';
  const btnLimpar = document.getElementById('btn-limpar-busca');
  if (btnLimpar) btnLimpar.style.display = 'none';

  const info = document.getElementById('sessao-info');
  info.textContent = sessao.titulo;
  info.classList.remove('empty');

  // Exibir barra de sync
  const syncBar = document.getElementById('sync-bar');
  if (syncBar) syncBar.style.display = 'flex';

  mostrarTela('tela-destaques');
  renderizarProposicoesSidebar();
  mostrarToast('Sessão carregada. Buscando dados das proposições...', 'sucesso');
  // contagem da conferência de destaques já visível; a 1ª rodada pega os itens que já têm id da Câmara
  reiniciarTimerDestaques({ logo: true });

  await carregarMetadadosProposicoes();
  // itens que só agora ganharam id da Câmara e ainda não foram conferidos: rodada logo (ou logo após a atual)
  if (app.sessaoAtual === sessao && alvosConferencia(sessao).some(p => !p.ultimaSync)) app.proximaConferencia = Date.now();
  await carregarHistorico();

  // Iniciar sincronização automática com Firebase (a cada 20s)
  iniciarSyncAutomatico();
}

// Operações assíncronas que escrevem em app.sessaoAtual: enquanto > 0, o sync
// automático adia a troca do objeto da sessão (senão a operação em voo gravaria
// num objeto órfão e o resultado se perderia no próximo salvamento).
let _opsSessaoEmVoo = 0;

async function carregarMetadadosProposicoes() {
  const sess = app.sessaoAtual;
  _opsSessaoEmVoo++;
  try {
    await Promise.all(sess.proposicoes.map(async prop => {
      try {
        // Requerimento de urgência (ex.: "REQ s/nº") não tem ficha própria;
        // busca-se o projeto cuja urgência é solicitada.
        const alvo = prop.projetoUrgenciado || prop;
        const data = await buscarProposicaoAPI(alvo.sigla, alvo.numero, alvo.ano);
        if (data) {
          prop.idCamara   = data.id;
          prop.ementa     = data.ementa;
          prop.autor      = data.autor;
          prop.statusDesc = data.statusDesc;
        }
      } catch (e) {
        console.warn(`Erro ao buscar ${prop.chave}:`, e.message);
      }
    }));
    // Só os dados da Câmara, campo a campo (17/12/2026): antes era um PUT da sessão inteira, e a explicação que um
    // colega gravasse durante esta busca (~30 s) era apagada pela cópia desatualizada.
    await salvarSessaoLocal(sess);
    fbSalvarMetadados(sess)
      .then(() => atualizarStatusSync('ok'))
      .catch(e => { console.warn('Firebase indisponível:', e.message); atualizarStatusSync('offline'); });
  } finally {
    _opsSessaoEmVoo--;
  }
  renderizarProposicoesSidebar();
}

const CAMPOS_METADADOS_PROPOSICAO = ['idCamara', 'ementa', 'autor', 'statusDesc'];
/**
 * Grava no Firebase só ementa, autor, situação e id da Câmara de cada proposição, num PATCH multi-caminho no nó da
 * sessão, achando cada uma pela chave na versão do servidor. Sessão que não está no servidor: grava inteira (não há
 * trabalho de ninguém a perder). Proposição que não está no servidor: entra no fim da lista, sem tocar nas outras.
 */
async function fbSalvarMetadados(sess) {
  const base = `${FIREBASE_URL}/sessoes/${encodeURIComponent(sess.id)}`;
  const rs = await fetch(`${base}.json?shallow=true`);
  if (!rs.ok) throw new Error(`Firebase HTTP ${rs.status}`);
  if (!(await rs.json())) return fbSalvar(sess);
  const rp = await fetch(`${base}/proposicoes.json`);
  if (!rp.ok) throw new Error(`Firebase HTTP ${rp.status}`);
  const remotas = await rp.json();
  const porChave = new Map(fbEntradas(remotas).filter(([, p]) => p && p.chave).map(([k, p]) => [p.chave, [k, p]]));
  const upd = {};
  let prox = fbProximaPosicao(remotas);
  for (const p of sess.proposicoes) {
    if (!p || !p.chave) continue;
    const r = porChave.get(p.chave);
    if (!r) { upd[`proposicoes/${prox++}`] = p; continue; }
    const [k, rem] = r;
    for (const c of CAMPOS_METADADOS_PROPOSICAO) {
      if (p[c] == null) continue;   // a busca falhou: não apaga o que o servidor tem
      if (rem[c] !== p[c]) upd[`proposicoes/${k}/${c}`] = p[c];
    }
  }
  if (!Object.keys(upd).length) return;
  const r = await fetch(`${base}.json`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(upd) });
  if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
}

async function adicionarProposicaoManual() {
  const input = document.getElementById('add-prop-input');
  const texto = input.value.trim().toUpperCase();
  const m = texto.match(/^([A-Z]+)\s+(\d+)[\/\s](\d{4})$/);
  if (!m) {
    mostrarToast('Formato inválido. Use: PL 1234/2025', 'erro');
    return;
  }
  const [, sigla, numero, ano] = m;
  const chave = `${sigla} ${numero}/${ano}`;
  const sess  = app.sessaoAtual;
  if (!sess) { mostrarToast('Nenhuma sessão ativa.', 'aviso'); return; }
  if (sess.proposicoes.some(p => p.chave === chave)) {
    mostrarToast(`${chave} já está na lista.`, 'aviso');
    return;
  }
  const prop = {
    sigla, numero: parseInt(numero, 10), ano: parseInt(ano, 10), chave,
    idCamara: null, ementa: null, autor: null, statusDesc: null,
    destaques: [], ultimaSync: null,
  };
  sess.proposicoes.push(prop);
  input.value = '';
  renderizarProposicoesSidebar();
  mostrarToast(`${chave} adicionada. Buscando dados...`, 'sucesso');
  _opsSessaoEmVoo++;
  try {
    try {
      const data = await buscarProposicaoAPI(sigla, parseInt(numero, 10), parseInt(ano, 10));
      if (data) {
        prop.idCamara   = data.id;
        prop.ementa     = data.ementa;
        prop.autor      = data.autor;
        prop.statusDesc = data.statusDesc;
      }
    } catch (e) {
      console.warn(`Erro ao buscar ${chave}:`, e.message);
    }
    // Só a proposição nova (e os dados da Câmara) vão ao servidor (22/12/2026): o PUT da sessão inteira apagava o que
    // os colegas tivessem gravado desde a última sincronização.
    await salvarSessaoLocal(sess);
    try { await fbSalvarMetadados(sess); atualizarStatusSync('ok'); }
    catch (e) { console.warn('Firebase indisponível:', e.message); atualizarStatusSync('offline'); }
  } finally {
    _opsSessaoEmVoo--;
  }
  renderizarProposicoesSidebar();
}

// ---------- API CÂMARA ----------
// Decretos legislativos aparecem na API sob a sigla antiga PDC ou a atual PDL
// conforme a época; tentamos ambas antes de desistir.
const SIGLAS_EQUIVALENTES = { PDL: ['PDL', 'PDC'], PDC: ['PDC', 'PDL'] };

// Ementa vinda do Senado chega à Câmara com "?" no lugar do espaço depois de "nº" ("Lei Complementar nº?200" —
// é assim na própria API, PLP 299/2026, 23/11/2026): o espaço especial do Senado se perdeu na conversão.
// Só o "?" COLADO entre um caractere e um dígito é trocado: interrogação de verdade vem seguida de espaço.
// Depois de "nº", também o "?" seguido de espaço ("nº? 224", quando a quebra de linha vira espaço).
const limparEmentaCamara = s => (s == null ? s : String(s).replace(/(\bn[º°o]s?\.?)\?\s*(?=\d)/gi, '$1 ').replace(/(?<=[^\s?])\?(?=\d)/g, ' ').replace(/[\u00a0\u202f]/g, ' '));

async function buscarProposicaoAPI(sigla, numero, ano) {
  const tentativas = SIGLAS_EQUIVALENTES[sigla] || [sigla];
  let item = null;
  for (const s of tentativas) {
    const url = `${API_BASE}/proposicoes?siglaTipo=${s}&numero=${numero}&ano=${ano}&itens=1`;
    const res = await fetch(url);
    if (!res.ok) continue;
    const json = await res.json();
    item = json.dados?.[0];
    if (item) break;
  }
  if (!item) return null;

  let autor = null;
  try {
    const resA = await fetch(`${API_BASE}/proposicoes/${item.id}/autores`);
    if (resA.ok) {
      const jA = await resA.json();
      if (jA.dados?.[0]) autor = jA.dados[0].nome;
    }
  } catch (_) {}

  return {
    id:         item.id,
    ementa:     limparEmentaCamara(item.ementa),
    autor,
    statusDesc: item.statusProposicao?.descricaoSituacao || null,
  };
}

// ---------- DESTAQUES ----------
// Requerimento de urgência (17/12/2026; REQ 4689/2026, urgência do PL 2338/2023): o item usa o id do projeto
// urgenciado para mostrar a ementa e o autor (o "REQ s/nº" nem tem ficha própria), mas requerimento não recebe
// destaque — os destaques que viriam por esse id são do projeto, que tem o próprio item na pauta. O REQ não
// carrega destaques e fica no grupo de baixo da lista lateral.
function ehRequerimentoUrgencia(p) {
  return !!(p && (p.projetoUrgenciado || String(p.sigla || '').toUpperCase() === 'REQ'));
}
function rotuloProjetoUrgenciado(p) {
  const u = p?.projetoUrgenciado;
  return u?.sigla ? `${u.sigla} ${u.numero}/${u.ano}` : 'projeto';
}

async function buscarDestaques(idCamara) {
  const url = `${PPLEN_BASE}?codOrgao=${COD_ORGAO}&codProposicao=${idCamara}`;
  const res  = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseDestaques(await res.text());
}

function parseDestaques(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const destaques = [];

  doc.querySelectorAll('table').forEach(tabela => {
    tabela.querySelectorAll('tr').forEach(row => {
      const cells  = Array.from(row.querySelectorAll('td'));
      if (cells.length < 3) return;

      const textos = cells.map(c => c.textContent.trim());
      if (!/^(DTQ|EMC|DVT|DVS)\s*\d+/i.test(textos[0])) return;

      const situacaoRaw  = textos[textos.length - 1] || '';
      const situacaoNorm = situacaoRaw.toLowerCase();
      const ativo = !SITUACOES_INATIVAS.some(s => situacaoNorm.includes(s));

      // Captura título completo + URL do destaque: o link na linha contém o nome inteiro
      // (ex: "Destaque para Votação em Separado do inciso II do art. 19 do PL 3278/2021,
      // com fins de supressão") tanto no texto da âncora quanto no parâmetro filename= da URL.
      const linkEl = row.querySelector('a[href]');
      let tituloLink = '';
      let urlLink = '';
      if (linkEl) {
        urlLink = resolverUrlCamara(linkEl.getAttribute('href'));
        tituloLink = linkEl.textContent.trim();
        if (!tituloLink || tituloLink.length < 20) {
          try {
            const u = new URL(linkEl.getAttribute('href'), 'https://www.camara.leg.br');
            const fn = u.searchParams.get('filename');
            if (fn) tituloLink = decodeURIComponent(fn).replace(/\+/g, ' ');
          } catch (_) { /* href malformado: ignora */ }
        }
      }

      destaques.push({
        numero:    textos[0],
        autoria:   textos[1] || '',
        descricao: textos[2] || '',
        tipo:      textos[3] || '',
        tituloLink,
        urlLink,
        situacao:  situacaoRaw || 'Pendente',
        ativo,
      });
    });
  });

  return destaques;
}

// ---------- SELEÇÃO DE PROPOSIÇÃO ----------
function selecionarProposicao(chave) {
  const prop = app.sessaoAtual?.proposicoes.find(p => p.chave === chave);
  if (!prop) return;

  app.proposicaoAtiva = prop;
  // proposição salva antes de 23/11/2026 guarda a ementa como a Câmara a serve ("nº?200")
  if (prop.ementa) prop.ementa = limparEmentaCamara(prop.ementa);
  mostrarTela('tela-destaques');

  document.querySelectorAll('.prop-item').forEach(el =>
    el.classList.toggle('active', el.dataset.chave === chave)
  );

  document.getElementById('prop-badge').textContent  = prop.chave;
  document.getElementById('prop-ementa').textContent = prop.ementa || 'Buscando informações...';
  document.getElementById('prop-meta').textContent   =
    [prop.autor, prop.statusDesc].filter(Boolean).join(' · ');

  document.getElementById('btn-atualizar').disabled = !prop.idCamara || ehRequerimentoUrgencia(prop);

  renderizarDestaques();
  if (prop.idCamara && !prop.ultimaSync && !ehRequerimentoUrgencia(prop)) atualizarDestaques();
}

async function atualizarDestaques() {
  const prop = app.proposicaoAtiva;
  if (!prop?.idCamara) {
    mostrarToast('Proposição sem ID na API. Dados indisponíveis.', 'aviso');
    return;
  }
  if (ehRequerimentoUrgencia(prop)) {
    mostrarToast(`Requerimento de urgência não recebe destaque. Os destaques estão no ${rotuloProjetoUrgenciado(prop)}.`, 'aviso');
    return;
  }

  const btn = document.getElementById('btn-atualizar');
  btn.disabled = true;
  btn.innerHTML = `<span class="loading-spinner"></span> Atualizando...`;

  _opsSessaoEmVoo++;
  try {
    // O mesmo caminho da conferência automática (22/12/2026): no servidor vão só os campos da Câmara, desta proposição.
    // Antes era um PUT da sessão inteira, que apagava a explicação que um colega tivesse gravado em outro destaque.
    const sess = app.sessaoAtual;
    const novos = await buscarDestaques(prop.idCamara);
    const quando = new Date().toISOString();
    let gravou = true;
    try { await gravarDestaquesOficiais(sess.id, new Map([[prop.chave, novos]]), quando, { completa: { sess, prop: { ...prop, destaques: novos, ultimaSync: quando } } }); atualizarStatusSync('ok'); }
    catch (e) { gravou = false; console.warn('Firebase indisponível:', e.message); atualizarStatusSync('offline'); }
    // a sessão pode ter sido trocada pela sincronização manual por outro objeto com o mesmo id
    const atual = app.sessaoAtual?.id === sess.id ? app.sessaoAtual : sess;
    const alvo = atual.proposicoes.find(p => p && p.chave === prop.chave) || prop;
    mesclarDestaquesOficiais(alvo, novos, quando);
    await salvarSessaoLocal(atual);
    renderizarDestaques();
    renderizarProposicoesSidebar();
    const todos = alvo.destaques.filter(Boolean), ativos = todos.filter(d => d.ativo).length;
    if (!gravou) mostrarToast('Destaques atualizados só neste computador: o Firebase não respondeu.', 'aviso');
    else if (!novos.length && todos.length) mostrarToast(`A página da Câmara veio sem destaques: mantive os ${todos.length} que já estavam aqui.`, 'aviso');
    else mostrarToast(`${todos.length} destaques carregados (${ativos} ativos).`, 'sucesso');
  } catch (err) {
    console.error(err);
    mostrarToast('Erro ao buscar destaques. Verifique a conexão.', 'erro');
  } finally {
    _opsSessaoEmVoo--;
    btn.disabled = false;
    btn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <polyline points="23 4 23 10 17 10"/>
        <polyline points="1 20 1 14 7 14"/>
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
      </svg> Atualizar Destaques`;
  }
}

// ---------- ATUALIZAÇÃO AUTOMÁTICA DOS DESTAQUES (17/12/2026) ----------
// Antes, a Câmara só era consultada ao abrir a proposição pela 1ª vez ou no botão "Atualizar Destaques": um PL que
// ninguém abriu ficava embaixo, cinza, mesmo com destaque protocolado. Agora, com o módulo aberto, todos os itens da
// sessão são conferidos a cada 2 minutos (tempo configurável, campo ao lado do botão) e no botão "Atualizar todos",
// um de cada vez.
// No Firebase vão só os campos que vêm da Câmara (situação, autoria, descrição…), caminho por caminho, num PATCH
// só — nunca a sessão inteira —, para não apagar a explicação, os votos e a orientação que um colega acabou de
// gravar. Destaque novo entra no fim da lista; o que sumiu da página fica inativo ("Não localizado"); página vazia
// para um item que já tinha destaques é tratada como falha da Câmara e não muda nada.
const INTERVALO_DESTAQUES_MS = 2 * 60e3;   // padrão (120 s)
// Tempo configurável no campo ao lado do botão (17/12/2026): por pessoa, salvo em app.config (chrome.storage);
// 0 desliga o automático; fora disso, entre 10 s e 600 s. O tempo conta a partir do FIM da rodada anterior (uma rodada
// de ~45 itens leva 15–25 s), então rodadas nunca se sobrepõem, mesmo com 10 s.
const INTERVALO_DESTAQUES_MIN_S = 10, INTERVALO_DESTAQUES_MAX_S = 600;
function normalizarIntervaloDestaquesSeg(v) {
  if (v === '' || v == null) return INTERVALO_DESTAQUES_MS / 1000;
  const n = Math.round(Number(String(v).replace(',', '.')));
  if (!Number.isFinite(n)) return INTERVALO_DESTAQUES_MS / 1000;
  if (n <= 0) return 0;
  return Math.min(INTERVALO_DESTAQUES_MAX_S, Math.max(INTERVALO_DESTAQUES_MIN_S, n));
}
function intervaloDestaquesSeg() { return normalizarIntervaloDestaquesSeg(app.config?.intervaloDestaquesSeg); }
function textoIntervaloDestaques() {
  const seg = intervaloDestaquesSeg();
  return seg ? `a cada ${seg} s` : 'automático desligado';
}
/**
 * Contagem regressiva da conferência (17/12/2026): um relógio de 1 s mostra "Próxima conferência em m:ss" e dispara
 * a rodada no zero. A próxima conta do FIM da rodada (atualizarDestaquesDeTodos). `logo` = primeira rodada em 3 s.
 * Ligado já ao abrir a sessão — antes, só depois de buscar ementa e autor de todos os itens (~30 s sem nada na tela).
 */
function reiniciarTimerDestaques({ logo = false } = {}) {
  if (app.destaquesTimeout) { clearTimeout(app.destaquesTimeout); app.destaquesTimeout = null; }
  const seg = intervaloDestaquesSeg();
  app.proximaConferencia = Date.now() + (logo ? 3000 : seg * 1000);
  if (!app.destaquesTimer) app.destaquesTimer = setInterval(tiqueDestaquesAutomatico, 1000);
  tiqueDestaquesAutomatico();
}
function textoContagem(restanteMs) {
  const t = Math.max(0, Math.ceil(restanteMs / 1000));
  const mmss = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  const hh = _ultimaConferenciaTodos
    ? _ultimaConferenciaTodos.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : null;
  return `Próxima conferência na Câmara em ${mmss}` + (hh ? ` · última às ${hh}` : '');
}
/** Campo "a cada [N] s": normaliza, salva na configuração da pessoa e religa o timer na hora. */
async function mudarIntervaloDestaques(valor) {
  const seg = normalizarIntervaloDestaquesSeg(valor);
  app.config.intervaloDestaquesSeg = seg;
  const campo = document.getElementById('dest-auto-seg');
  if (campo) campo.value = seg;
  try { await new Promise(r => chrome.storage.local.set({ config: app.config }, r)); } catch (_) {}
  if (app.destaquesTimer) reiniciarTimerDestaques();   // já mostra a nova contagem
  else mostrarEstadoConferencia(textoConferencia(), _atualizandoTodos);
  mostrarToast(seg ? `Destaques conferidos na Câmara a cada ${seg} s.` : 'Atualização automática desligada; use "Atualizar todos".', 'sucesso');
}
function textoConferencia() {
  const hh = _ultimaConferenciaTodos
    ? _ultimaConferenciaTodos.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : null;
  return hh ? `Destaques conferidos na Câmara às ${hh} (${textoIntervaloDestaques()})` : `Câmara: ${textoIntervaloDestaques()}`;
}
const CAMPOS_OFICIAIS_DESTAQUE = ['autoria', 'descricao', 'tipo', 'tituloLink', 'urlLink', 'situacao', 'ativo'];
let _atualizandoTodos = false;
let _ultimaConferenciaTodos = null;

/** Sessão de hoje, de amanhã ou dos últimos 2 dias (as antigas não são conferidas sozinhas; o botão vale sempre). */
function sessaoRecente(sess, agora = new Date()) {
  const d = String(sess?.data || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return true;
  return d >= new Date(agora.getTime() - 2 * 864e5).toISOString().slice(0, 10);
}

/** Itens conferidos na Câmara: com id e que não sejam requerimento de urgência. */
function alvosConferencia(sess) {
  return (sess?.proposicoes || []).filter(p => p && p.idCamara && !ehRequerimentoUrgencia(p));
}

/**
 * Caminhos a gravar (PATCH multi-caminho no nó da sessão) para levar os destaques da Câmara (`novos`) à
 * proposição `pKey` do servidor, cujos destaques são `remotos`. Só os campos oficiais; anotações da equipe intactas.
 */
function planoDestaquesOficiais(pKey, remotos, novos) {
  const upd = {}, base = `proposicoes/${pKey}/destaques`;
  const ents = fbEntradas(remotos).filter(([, x]) => x);
  if (!novos.length) return upd;   // página vazia: falha da Câmara, ou nada a fazer
  const porNum = new Map(ents.map(([k, x]) => [String(x.numero), [k, x]]));
  let prox = fbProximaPosicao(remotos);
  const vistos = new Set();
  for (const n of novos) {
    vistos.add(String(n.numero));
    const r = porNum.get(String(n.numero));
    if (!r) { upd[`${base}/${prox++}`] = n; continue; }
    const [k, x] = r;
    for (const c of CAMPOS_OFICIAIS_DESTAQUE) {
      const v = n[c] ?? '';
      if ((x[c] ?? '') !== v) upd[`${base}/${k}/${c}`] = v;
    }
    if (x.naoLocalizado) upd[`${base}/${k}/naoLocalizado`] = null;
  }
  for (const [k, x] of ents) {
    if (!vistos.has(String(x.numero)) && !x.naoLocalizado) {
      upd[`${base}/${k}/ativo`] = false;
      upd[`${base}/${k}/naoLocalizado`] = true;
    }
  }
  return upd;
}

/** O mesmo plano aplicado na cópia local (objetos alterados no lugar: o destaque aberto no modal segue válido). */
function mesclarDestaquesOficiais(prop, novos, quando) {
  if (!Array.isArray(prop.destaques)) prop.destaques = [];
  if (novos.length) {
    const porNum = new Map(prop.destaques.filter(Boolean).map(d => [String(d.numero), d]));
    const vistos = new Set();
    for (const n of novos) {
      vistos.add(String(n.numero));
      const d = porNum.get(String(n.numero));
      if (!d) { prop.destaques.push({ ...n }); continue; }
      for (const c of CAMPOS_OFICIAIS_DESTAQUE) d[c] = n[c] ?? '';
      delete d.naoLocalizado;
    }
    for (const d of prop.destaques) {
      if (d && !vistos.has(String(d.numero)) && !d.naoLocalizado) { d.ativo = false; d.naoLocalizado = true; }
    }
  }
  prop.ultimaSync = quando;
}

/**
 * Leva ao Firebase os destaques lidos na Câmara (`novosPorChave`: chave da proposição → lista), num PATCH multi-caminho
 * só com os campos oficiais. Devolve quantas proposições mudaram. `completa` ({ sess, prop }; só no botão "Atualizar
 * Destaques"): sessão ou proposição que ainda não está no servidor é gravada; a conferência automática não recria o que
 * alguém apagou.
 */
async function gravarDestaquesOficiais(sessId, novosPorChave, quando, { completa = null } = {}) {
  const base = `${FIREBASE_URL}/sessoes/${encodeURIComponent(sessId)}`;
  const rp = await fetch(`${base}/proposicoes.json`);
  if (!rp.ok) throw new Error(`Firebase HTTP ${rp.status}`);
  const remotas = await rp.json();
  const upd = {};
  let mudaram = 0, achou = false;
  for (const [pKey, pr] of fbEntradas(remotas)) {
    if (!pr || !novosPorChave.has(pr.chave)) continue;
    achou = true;
    const plano = planoDestaquesOficiais(pKey, pr.destaques, novosPorChave.get(pr.chave));
    if (Object.keys(plano).length) { Object.assign(upd, plano); mudaram++; }
    if (completa || !pr.ultimaSync || Object.keys(plano).length) upd[`proposicoes/${pKey}/ultimaSync`] = quando;
  }
  if (completa && !achou) {
    const rs = await fetch(`${base}.json?shallow=true`);
    if (!rs.ok) throw new Error(`Firebase HTTP ${rs.status}`);
    if (!(await rs.json())) { await fbSalvar({ ...completa.sess, proposicoes: completa.sess.proposicoes.map(p => (p && p.chave === completa.prop.chave ? completa.prop : p)) }); return 1; }
    upd[`proposicoes/${fbProximaPosicao(remotas)}`] = completa.prop;
    mudaram = 1;
  }
  if (Object.keys(upd).length) {
    const r = await fetch(`${base}.json`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(upd) });
    if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
  }
  return mudaram;
}

function mostrarEstadoConferencia(texto, girando) {
  const t = document.getElementById('dest-auto-texto');
  if (t) t.textContent = texto;
  const b = document.getElementById('btn-atualizar-todos');
  if (b) { b.disabled = !!girando; b.classList.toggle('girando', !!girando); }
}

/** Confere na Câmara os destaques de todos os itens da sessão aberta. `manual` = botão "Atualizar todos". */
async function atualizarDestaquesDeTodos({ manual = false } = {}) {
  const sess = app.sessaoAtual;
  if (!sess || _atualizandoTodos) return null;
  _atualizandoTodos = true;
  const res = { conferidas: 0, mudaram: 0, falhas: 0 };
  try {
    const alvos = alvosConferencia(sess);
    const novosPorChave = new Map();
    for (const p of alvos) {
      if (app.sessaoAtual?.id !== sess.id) return null;   // trocou de sessão no meio
      mostrarEstadoConferencia(`Conferindo destaques na Câmara… ${novosPorChave.size + res.falhas + 1}/${alvos.length}`, true);
      try { novosPorChave.set(p.chave, await buscarDestaques(p.idCamara)); res.conferidas++; }
      catch (e) { res.falhas++; console.warn(`Destaques de ${p.chave}:`, e.message); }
      await new Promise(r => setTimeout(r, 250));
    }
    if (app.sessaoAtual?.id !== sess.id) return null;
    const quando = new Date().toISOString();

    _opsSessaoEmVoo++;
    try {
      // Servidor: só os campos oficiais, num PATCH multi-caminho
      res.mudaram = await gravarDestaquesOficiais(sess.id, novosPorChave, quando);
      // Cópia local (a sessão pode ter sido trocada pelo sync de 20 s por outro objeto com o mesmo id)
      const atual = app.sessaoAtual;
      if (atual?.id === sess.id) {
        for (const p of atual.proposicoes) {
          if (p && novosPorChave.has(p.chave)) mesclarDestaquesOficiais(p, novosPorChave.get(p.chave), quando);
        }
        await salvarSessaoLocal(atual);
        renderizarProposicoesSidebar();
        if (app.proposicaoAtiva && document.getElementById('modal-destaque')?.style.display === 'none') renderizarDestaques();
      }
    } finally {
      _opsSessaoEmVoo--;
    }
    _ultimaConferenciaTodos = new Date();
    if (manual) {
      mostrarToast(`${res.conferidas} proposições conferidas na Câmara; ${res.mudaram} com destaque novo ou mudado`
        + (res.falhas ? `; ${res.falhas} sem resposta` : '') + '.', res.falhas ? 'aviso' : 'sucesso');
    }
    return res;
  } catch (e) {
    console.warn('Atualização dos destaques:', e.message);
    if (manual) mostrarToast('Não foi possível atualizar os destaques agora. Tente de novo.', 'erro');
    return null;
  } finally {
    _atualizandoTodos = false;
    app.proximaConferencia = Date.now() + intervaloDestaquesSeg() * 1000;   // conta do fim da rodada
    mostrarEstadoConferencia(textoConferencia(), false);
    if (app.destaquesTimer) tiqueDestaquesAutomatico();
  }
}

/** Tique dos 2 minutos: só com a aba visível e sessão recente. */
function tiqueDestaquesAutomatico() {
  if (!app.sessaoAtual || _atualizandoTodos) return;   // em rodada, o texto é o "Conferindo… n/N"
  if (!intervaloDestaquesSeg()) return mostrarEstadoConferencia(textoConferencia(), false);
  if (!sessaoRecente(app.sessaoAtual)) return mostrarEstadoConferencia('Sessão antiga: conferência na Câmara só pelo botão', false);
  const restante = (app.proximaConferencia || 0) - Date.now();
  if (restante > 0) return mostrarEstadoConferencia(textoContagem(restante), false);
  if (document.hidden) return;   // aba escondida: espera no zero e confere ao voltar
  atualizarDestaquesDeTodos();
}


// ---------- RENDERIZAÇÃO ----------
// Lista lateral pela urgência (17/12/2026; pedido da equipe, "na hora H"): no topo, os itens com destaque ATIVO —
// vermelho enquanto houver destaque ativo sem explicação e votos Sim/Não (a IA ainda não gerou), verde quando todos estão feitos —; abaixo, em
// cinza, os itens sem destaque ou com todos inativos (retirados, prejudicados, votados). Dentro de cada grupo, a ordem
// da pauta. Feito = explicação e orientação preenchidas.
function destaqueFeito(d) {
  // feito = análise gerada: a IA preencheu explicação, voto Sim e voto Não (a orientação não é exigida — pedido de 17/12/2026)
  const t = v => !!String(v || '').trim();
  return t(d?.explicacao) && t(d?.votoSim) && t(d?.votoNao);
}
function estadoDestaquesItem(p) {
  if (ehRequerimentoUrgencia(p)) return { ativos: 0, feitos: 0, estado: 'sem', requerimento: true };
  const ativos = (Array.isArray(p?.destaques) ? p.destaques : []).filter(d => d.ativo);
  const feitos = ativos.filter(destaqueFeito).length;
  return { ativos: ativos.length, feitos, estado: !ativos.length ? 'sem' : feitos === ativos.length ? 'pronto' : 'pendente' };
}
/** Ordem da lista: itens com destaque ativo primeiro, os demais depois — cada grupo na ordem da pauta. */
function ordenarProposicoesPorDestaque(props) {
  const com = [], sem = [];
  for (const p of props) (estadoDestaquesItem(p).ativos ? com : sem).push(p);
  return { com, sem };
}

function renderizarProposicoesSidebar() {
  const lista    = document.getElementById('lista-proposicoes');
  const busca    = document.getElementById('busca-wrapper');
  const addProp  = document.getElementById('add-prop-wrapper');
  const sess     = app.sessaoAtual;

  if (!sess?.proposicoes.length) {
    lista.innerHTML = `<div class="empty-state"><p>Nenhuma proposição carregada</p></div>`;
    busca.style.display   = 'none';
    addProp.style.display = 'none';
    const barra0 = document.getElementById('dest-auto-bar');
    if (barra0) barra0.style.display = 'none';
    return;
  }

  // Mostrar campo de busca e campo de adição quando há sessão
  busca.style.display   = 'block';
  addProp.style.display = 'block';
  const barra = document.getElementById('dest-auto-bar');
  if (barra) barra.style.display = 'flex';
  const campoSeg = document.getElementById('dest-auto-seg');
  if (campoSeg && document.activeElement !== campoSeg) campoSeg.value = intervaloDestaquesSeg();
  const textoBarra = document.getElementById('dest-auto-texto');
  if (textoBarra && !_atualizandoTodos) textoBarra.textContent = textoConferencia();

  // Filtrar pelo termo de busca
  const termo = app.buscaProposicoes;
  const filtradas = termo
    ? sess.proposicoes.filter(p =>
        p.chave.toLowerCase().includes(termo) ||
        (p.ementa || p.ementaPauta || '').toLowerCase().includes(termo) ||
        (p.autor  || '').toLowerCase().includes(termo)
      )
    : sess.proposicoes;

  if (!filtradas.length) {
    lista.innerHTML = `<div class="busca-nenhum">Nenhuma proposição encontrada para "<strong>${termo}</strong>"</div>`;
    return;
  }

  const { com, sem } = ordenarProposicoesPorDestaque(filtradas);
  const linha = p => {
    const dests    = Array.isArray(p.destaques) ? p.destaques : [];
    const nTotal   = dests.length;
    const st       = estadoDestaquesItem(p);
    const contagem = st.requerimento ? '–' : st.ativos ? `${st.feitos}/${st.ativos} feitos` : nTotal > 0 ? `0/${nTotal}` : (p.idCamara ? '–' : '?');
    const dica     = st.estado === 'pendente' ? `${st.ativos - st.feitos} destaque(s) ativo(s) sem análise gerada`
                   : st.estado === 'pronto' ? 'Todos os destaques ativos estão com a análise gerada'
                   : st.requerimento ? `Requerimento de urgência: não recebe destaque (os destaques estão no ${rotuloProjetoUrgenciado(p)})`
                   : nTotal ? 'Nenhum destaque ativo (retirados, prejudicados ou já votados)' : 'Sem destaques';

    // Ementa da API; se ainda não veio, usa a ementa extraída do PDF; só então
    // "Carregando…". Evita o estado "Carregando…" eterno quando a API não acha.
    const ementaBase = limparEmentaCamara(p.ementa || p.ementaPauta) || 'Carregando...';
    const ementa = termo ? destacarTermo(ementaBase, termo) : ementaBase;
    // Redação Final: sinaliza que não é votação de mérito de destaque.
    const rfTag = p.tipoCategoria === 'redacao_final'
      ? '<span class="prop-item-rf" title="Apreciação do texto final — não é votação de mérito de destaque">Redação Final</span>'
      : '';

    return `
    <div class="prop-item prop-${st.estado} ${app.proposicaoAtiva?.chave === p.chave ? 'active' : ''}" data-chave="${p.chave}" title="${dica}">
      <span class="prop-item-badge">${p.chave}</span>${rfTag}
      <span class="prop-item-nome">${ementa}</span>
      <span class="prop-item-count">${contagem}</span>
    </div>`;
  };
  lista.innerHTML = com.map(linha).join('')
    + (com.length && sem.length ? '<div class="prop-separador">Sem destaque ativo</div>' : '')
    + sem.map(linha).join('');
}

// Destaca visualmente o termo buscado no texto
function destacarTermo(texto, termo) {
  if (!termo) return texto;
  const re = new RegExp(`(${termo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return texto.replace(re, '<mark style="background:#fef08a;border-radius:2px;padding:0 1px">$1</mark>');
}

function renderizarDestaques() {
  const prop  = app.proposicaoAtiva;
  const lista = document.getElementById('lista-destaques');

  if (!prop) {
    lista.innerHTML = `<div class="empty-state"><p>Selecione uma proposição</p></div>`;
    return;
  }

  // requerimento de urgência: os destaques gravados antes desta correção eram do projeto urgenciado
  const todos  = ehRequerimentoUrgencia(prop) ? [] : (Array.isArray(prop.destaques) ? prop.destaques : []);
  const ativos = todos.filter(d => d.ativo);
  const exibir = app.filtroAtual === 'ativos' ? ativos : todos;

  document.getElementById('badge-ativos').textContent = ativos.length;
  document.getElementById('badge-todos').textContent  = todos.length;

  const ua = document.getElementById('ultima-atualizacao');
  ua.textContent = prop.ultimaSync
    ? `Atualizado: ${new Date(prop.ultimaSync).toLocaleTimeString('pt-BR', {hour:'2-digit',minute:'2-digit'})}`
    : '';

  if (ehRequerimentoUrgencia(prop)) {
    lista.innerHTML = `<div class="empty-state"><p>Requerimento de urgência não recebe destaque. Os destaques estão no ${rotuloProjetoUrgenciado(prop)}.</p></div>`;
    return;
  }
  if (!exibir.length) {
    lista.innerHTML = prop.ultimaSync
      ? `<div class="empty-state"><p>Nenhum destaque ${app.filtroAtual === 'ativos' ? 'ativo' : ''} para esta proposição.</p></div>`
      : `<div class="empty-state"><p>Clique em "Atualizar Destaques" para buscar os dados.</p></div>`;
    return;
  }

  lista.innerHTML = exibir.map((d, i) => {
    const statusClass = SITUACAO_CLASSES[(d.situacao || '').toLowerCase()] || 'status-outro';
    const ativoClass  = d.ativo ? '' : 'inativo';
    const statusLabel = d.ativo ? 'Ativo' : (d.naoLocalizado ? 'Não localizado' : d.situacao);

    return `
    <div class="destaque-card ${ativoClass}" data-index="${i}">
      <div class="destaque-card-header">
        <span class="destaque-numero">${d.numero}</span>
        <span class="destaque-partido">${d.autoria}</span>
        <span class="destaque-status ${statusClass}">${statusLabel}</span>
      </div>
      <div class="destaque-card-body">
        <div class="destaque-descricao">${d.descricao || '–'}</div>
        ${d.tipo ? `<div class="destaque-tipo">Tipo: ${d.tipo}</div>` : ''}
      </div>
    </div>`;
  }).join('');
}

// ---- Autosave do modal de destaque ----
// Timer/flush globais: trocar de destaque ou fechar o modal grava imediatamente
// a edição pendente do destaque ANTERIOR. Antes, o timer de 800 ms lia os campos
// por getElementById no disparo — se o modal já tivesse sido recriado para outro
// destaque, os valores do novo eram gravados no objeto antigo (e no Firebase).
let _destaqueSaveTimer = null;
let _destaqueSaveFlush = null;

function flushSalvamentoDestaque() {
  if (_destaqueSaveTimer) { clearTimeout(_destaqueSaveTimer); _destaqueSaveTimer = null; }
  const gravar = _destaqueSaveFlush;
  _destaqueSaveFlush = null;
  if (gravar) gravar();
}

function abrirDestaque(index) {
  // Edição pendente do destaque anterior? Grava antes de reaproveitar os IDs do modal.
  flushSalvamentoDestaque();

  const todosRaw = Array.isArray(app.proposicaoAtiva.destaques) ? app.proposicaoAtiva.destaques : [];
  const todos = app.filtroAtual === 'ativos'
    ? todosRaw.filter(d => d.ativo)
    : todosRaw;

  const d = todos[index];
  if (!d) return;

  app.destinqueAtivo = d;
  const body = document.getElementById('modal-destaque-body');
  // Destaque encerrado (ou que saiu da página da Câmara) abre em CONSULTA: o
  // que a assessoria escreveu continua legível depois da votação. Sem edição,
  // porque a anotação de um destaque já votado é registro do que foi
  // orientado, não rascunho — e sem edição não há autosave a registrar.
  const somenteLeitura = !d.ativo;
  body.innerHTML = renderizarCardCompleto(d, app.proposicaoAtiva, { somenteLeitura });
  document.getElementById('modal-destaque').style.display = 'flex';
  if (somenteLeitura) return;

  const badge  = document.getElementById('badge-salvo');
  const sessao = app.sessaoAtual;
  const prop   = app.proposicaoAtiva;
  // Referências capturadas AGORA: se o corpo do modal for recriado para outro
  // destaque, estes nós ficam órfãos mas seguem com os valores deste destaque.
  const campos = {
    votoSim:    document.getElementById('campo-voto-sim'),
    votoNao:    document.getElementById('campo-voto-nao'),
    explicacao: document.getElementById('campo-explicacao'),
    orientacao: document.getElementById('campo-orientacao'),
  };

  const gravar = () => {
    d.votoSim    = campos.votoSim?.value    ?? d.votoSim;
    d.votoNao    = campos.votoNao?.value    ?? d.votoNao;
    d.explicacao = campos.explicacao?.value ?? d.explicacao;
    d.orientacao = campos.orientacao?.value ?? d.orientacao;
    salvarDestaque(sessao, prop, d)
      .then(() => {
        badge.classList.add('visivel');
        setTimeout(() => badge.classList.remove('visivel'), 2000);
      })
      .catch(() => { /* status offline já sinalizado em salvarDestaque */ });
  };

  function agendarSalvamento() {
    clearTimeout(_destaqueSaveTimer);
    badge.classList.remove('visivel');
    _destaqueSaveFlush = gravar;
    _destaqueSaveTimer = setTimeout(() => {
      _destaqueSaveTimer = null;
      _destaqueSaveFlush = null;
      gravar();
    }, 800);
  }

  Object.values(campos).forEach(el => el?.addEventListener('input', agendarSalvamento));
}

function renderizarCardCompleto(d, prop, { somenteLeitura = false } = {}) {
  const votoSim    = esc(d.votoSim    || '');
  const votoNao    = esc(d.votoNao    || '');
  const explicacao = esc(d.explicacao || '');
  const orientacao = esc(d.orientacao || '');

  const isRF = prop.tipoCategoria === 'redacao_final';
  const avisoRF = isRF
    ? `<div class="aviso-rf">⚠ Item de <b>Redação Final</b> (RICD, art. 83, I): apreciação do texto final já aprovado — não é votação de mérito de destaque.</div>`
    : '';

  // O modo consulta diz POR QUE está fechado — o analista precisa saber se o
  // destaque foi votado ou se apenas sumiu da página da Câmara.
  const ro = somenteLeitura ? ' readonly' : '';
  const ph = t => somenteLeitura ? '(não preenchido)' : t;
  const avisoInativo = !somenteLeitura ? '' : d.naoLocalizado
    ? `<div class="aviso-inativo">🔒 <b>Somente consulta.</b> Este destaque não apareceu na última atualização
         da página da Câmara. O texto abaixo foi preservado como a assessoria o escreveu.</div>`
    : `<div class="aviso-inativo">🔒 <b>Somente consulta.</b> Destaque encerrado${d.situacao ? ` — <b>${esc(String(d.situacao))}</b>` : ''}.
         O texto abaixo é o registro do que a assessoria orientou e não é mais editável.</div>`;

  return `
  <div class="card-completo">
    <div class="card-completo-header">
      <div class="prop-titulo">${isRF ? '<span class="prop-item-rf">Redação Final</span> ' : ''}${prop.chave} – ${prop.ementa || prop.ementaPauta || ''}</div>
      <div class="dest-subtitulo">${d.numero} – ${d.autoria}</div>
    </div>
    ${avisoRF}
    ${avisoInativo}

    <div class="card-completo-descricao">
      ${d.descricao || '–'}
      ${d.tipo ? `<br><small style="color:var(--cinza-texto)">Tipo regimental: ${d.tipo}</small>` : ''}
    </div>

    ${prop.idCamara
      ? `<div class="destaque-camara-link">
           <a href="https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${prop.idCamara}"
              target="_blank" rel="noopener">Ver proposição na Câmara ↗</a>
         </div>`
      : ''}

    ${somenteLeitura ? '' : `
    <div class="ia-toolbar">
      <button id="btn-salvar-destaque" class="btn btn-outline btn-sm">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
        Salvar
      </button>
      ${app.config.apiKey
        ? `<button id="btn-gerar-ia" class="btn btn-ia btn-sm">
             <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 17.93V18a1 1 0 0 0-2 0v1.93A8 8 0 0 1 4.07 13H6a1 1 0 0 0 0-2H4.07A8 8 0 0 1 11 4.07V6a1 1 0 0 0 2 0V4.07A8 8 0 0 1 19.93 11H18a1 1 0 0 0 0 2h1.93A8 8 0 0 1 13 19.93z"/></svg>
             Gerar Análise
           </button>`
        : `<span class="ia-sem-chave">Configure a chave de API em ⚙ Configurações</span>`
      }
    </div>

    ${app.config.apiKey ? (
      ehDestaquePreferencia(d) ? `
    <div id="ia-manual-area" class="ia-manual-area ia-manual-preferencia">
      <p class="ia-manual-hint">
        <strong>Destaque de Preferência detectado.</strong> Anexe os 2 PDFs abaixo para comparação:
      </p>
      <div class="ia-manual-inputs">
        <label class="ia-manual-label">
          <span>📄 PDF que recebe preferência no destaque:</span>
          <input type="file" id="ia-manual-pdf-pref" accept=".pdf" class="ia-manual-file">
        </label>
        <label class="ia-manual-label" style="margin-top:8px">
          <span>📄 PDF a ser comparado com o do destaque:</span>
          <input type="file" id="ia-manual-pdf-comp" accept=".pdf" class="ia-manual-file">
        </label>
        <button id="btn-limpar-manual" class="btn-link-discreto" style="margin-top:4px;font-size:11px">
          🗑 Limpar entrada manual
        </button>
      </div>
    </div>
    ` : `
    <div class="ia-manual-toggle">
      <button id="btn-toggle-manual" class="btn-link-discreto">
        ✏️ Inserir texto ou PDF manualmente
      </button>
    </div>
    <div id="ia-manual-area" style="display:none" class="ia-manual-area">
      <p class="ia-manual-hint">
        O conteúdo fornecido aqui tem <strong>prioridade</strong> sobre a busca automática.
        Cole o texto do dispositivo ou anexe o PDF do substitutivo.
      </p>
      <div class="ia-manual-inputs">
        <label class="ia-manual-label">
          <span>📄 Anexar PDF</span>
          <input type="file" id="ia-manual-pdf" accept=".pdf" class="ia-manual-file">
        </label>
        <label class="ia-manual-label" style="margin-top:8px">
          <span>📝 Ou colar texto</span>
          <textarea id="ia-manual-texto"
            class="campo-editavel ia-manual-textarea"
            placeholder="Cole aqui o texto do artigo, capítulo ou dispositivo a ser analisado..."></textarea>
        </label>
        <button id="btn-limpar-manual" class="btn-link-discreto" style="margin-top:4px;font-size:11px">
          🗑 Limpar entrada manual
        </button>
      </div>
    </div>
    `) : ''}
    `}

    <div class="votos-grid">
      <div class="voto-sim">
        <div class="voto-label">Voto SIM</div>
        <textarea id="campo-voto-sim" class="campo-editavel"${ro}
          placeholder="${ph('Descreva o efeito do voto SIM...')}">${votoSim}</textarea>
      </div>
      <div class="voto-nao">
        <div class="voto-label">Voto NÃO</div>
        <textarea id="campo-voto-nao" class="campo-editavel"${ro}
          placeholder="${ph('Descreva o efeito do voto NÃO...')}">${votoNao}</textarea>
      </div>
    </div>

    <div class="explicacao-section">
      <div class="explicacao-label">Explicação</div>
      <textarea id="campo-explicacao" class="campo-editavel"${ro}
        style="min-height:90px; background:var(--cinza-bg);"
        placeholder="${ph("Clique em 'Gerar Análise' ou escreva manualmente...")}">${explicacao}</textarea>
    </div>

    <div class="orientacao-section">
      <span class="orientacao-label">Orientação:</span>
      <input id="campo-orientacao" class="orientacao-input" type="text"${ro}
        placeholder="${ph('Ex: FAVORÁVEL, CONTRÁRIO, LIBERADO...')}"
        value="${orientacao}">
      ${somenteLeitura ? '' : '<span class="salvo-badge" id="badge-salvo">✓ Salvo</span>'}
    </div>
  </div>`;
}

// Escapa HTML para usar em templates
function esc(str) {
  return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ============================================================
//  CONFIGURAÇÕES E INTEGRAÇÃO COM PROVEDORES DE IA
// ============================================================

async function carregarConfiguracao() {
  return new Promise(resolve => {
    chrome.storage.local.get('config', data => {
      if (data.config) Object.assign(app.config, data.config);

      // Migração silenciosa: config legada (geminiKey) → schema atual (apiKey + provedor)
      // Não removemos `geminiKey` da config nesta etapa para permitir downgrade indolor.
      if (app.config.geminiKey && !app.config.apiKey) {
        app.config.apiKey   = app.config.geminiKey;
        app.config.provedor = app.config.provedor || 'gemini';
        chrome.storage.local.set({ config: app.config });
        console.log('[config] migração silenciosa: geminiKey → apiKey (provedor=gemini)');
      }
      if (!app.config.provedor) app.config.provedor = 'gemini';

      resolve();
    });
  });
}

async function salvarConfiguracao() {
  const provedorId = document.getElementById('config-provedor').value;
  const key        = document.getElementById('config-api-key').value.trim();
  const modelo     = document.getElementById('config-modelo').value;
  const profund    = document.getElementById('config-profundidade').value;
  const status     = document.getElementById('config-status-ia');

  const provedor = PROVEDORES[provedorId] || PROVEDORES.gemini;
  if (key && !provedor.regexChave.test(key)) {
    status.textContent  = `⚠ Formato de chave inválido para ${provedor.label}.`;
    status.className    = 'config-status erro';
    status.style.display = 'block';
    return;
  }

  app.config.provedor     = provedorId;
  app.config.apiKey       = key;
  app.config.modelo       = modelo;
  app.config.profundidade = profund;
  // Limpa campo legado após salvar pelo novo schema
  delete app.config.geminiKey;

  await new Promise(r => chrome.storage.local.set({ config: app.config }, r));

  fecharModal('modal-configuracoes');
  mostrarToast('Configurações salvas com sucesso!', 'sucesso');
}

async function abrirConfiguracoes() {
  document.getElementById('config-provedor').value     = app.config.provedor    || 'gemini';
  document.getElementById('config-api-key').value   = app.config.apiKey      || '';
  document.getElementById('config-profundidade').value = app.config.profundidade || 'resumo';
  document.getElementById('config-status-ia').style.display   = 'none';
  document.getElementById('modelos-status').style.display      = 'none';
  document.getElementById('modal-configuracoes').style.display = 'flex';

  // Atualiza placeholder e hint conforme o provedor atual (sem limpar a chave salva)
  aoTrocarProvedor({ limparChave: false });

  // Se já tem chave salva, carrega a lista de modelos automaticamente
  if (app.config.apiKey) {
    await carregarModelosDisponiveis();
  }
}

/** Atualiza UI do modal quando o usuário troca o provedor.
 *  - Atualiza placeholder do input e hint abaixo.
 *  - Limpa o select de modelos (precisa carregar de novo).
 *  - Se `limparChave` (mudança manual), também esvazia o input. */
function aoTrocarProvedor({ limparChave }) {
  const id       = document.getElementById('config-provedor').value;
  const provedor = PROVEDORES[id];
  if (!provedor) return;

  const input = document.getElementById('config-api-key');
  input.placeholder = provedor.placeholderChave || 'Cole aqui sua chave';
  if (limparChave) input.value = '';

  const hint = document.getElementById('config-hint-chave');
  if (hint) hint.textContent = provedor.hintChave || '';

  const select = document.getElementById('config-modelo');
  select.innerHTML = '<option value="">— clique em "Carregar disponíveis" —</option>';

  const status = document.getElementById('modelos-status');
  if (status) status.style.display = 'none';
  const statusIA = document.getElementById('config-status-ia');
  if (statusIA) statusIA.style.display = 'none';
}

async function carregarModelosDisponiveis() {
  const key    = document.getElementById('config-api-key').value.trim() || app.config.apiKey;
  const select = document.getElementById('config-modelo');
  const status = document.getElementById('modelos-status');
  const btn    = document.getElementById('btn-carregar-modelos');

  const provedorId = document.getElementById('config-provedor').value || app.config.provedor;
  const provedor   = PROVEDORES[provedorId] || PROVEDORES.gemini;

  if (!key) {
    status.textContent   = 'Cole sua chave de API primeiro.';
    status.style.display = 'block';
    return;
  }

  btn.textContent      = '⏳ Carregando...';
  btn.disabled         = true;
  status.style.display = 'none';

  try {
    const modelos = (await provedor.listarModelos(key))
      .sort((a, b) => (b.id || '').localeCompare(a.id || '')); // mais recentes primeiro

    if (!modelos.length) throw new Error('Nenhum modelo compatível encontrado.');

    const modeloSalvo = app.config.modelo;
    select.innerHTML = modelos.map(m => {
      const selected = m.id === modeloSalvo ? 'selected' : '';
      return `<option value="${m.id}" ${selected}>${m.displayName || m.id}</option>`;
    }).join('');
    if (!select.value) select.selectedIndex = 0;

    status.textContent   = `✓ ${modelos.length} modelos carregados. Selecione o desejado.`;
    status.style.color   = 'var(--verde-dark)';
    status.style.display = 'block';

  } catch (err) {
    status.textContent   = `✗ ${err.message}`;
    status.style.color   = 'var(--vermelho)';
    status.style.display = 'block';
  } finally {
    btn.textContent  = '↻ Carregar disponíveis';
    btn.disabled     = false;
  }
}

async function testarConexaoIA() {
  const key    = document.getElementById('config-api-key').value.trim();
  const modelo = document.getElementById('config-modelo').value;
  const status = document.getElementById('config-status-ia');

  const provedorId = document.getElementById('config-provedor').value || app.config.provedor;
  const provedor   = PROVEDORES[provedorId] || PROVEDORES.gemini;

  if (!key) {
    status.textContent   = 'Cole sua chave de API antes de testar.';
    status.className     = 'config-status erro';
    status.style.display = 'block';
    return;
  }

  status.textContent   = `⏳ Testando conexão com ${provedor.label}...`;
  status.className     = 'config-status teste';
  status.style.display = 'block';

  const modeloEfetivo = (modelo && modelo.trim()) || provedor.modelosFallback?.[0]?.id;
  if (!modeloEfetivo) {
    status.textContent   = `Nenhum modelo disponível para ${provedor.label}.`;
    status.className     = 'config-status erro';
    return;
  }

  try {
    const { url, headers, body } = provedor.montarRequest({
      prompt: 'Responda apenas: OK',
      pdfs:   [],
      modelo: modeloEfetivo,
      apiKey: key,
    });
    const res  = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(provedor.extrairErro(json, res.status));

    status.textContent  = '✓ Conexão bem-sucedida! A IA está pronta para uso.';
    status.className    = 'config-status ok';
  } catch (err) {
    status.textContent  = `✗ Erro: ${err.message}`;
    status.className    = 'config-status erro';
  }
}

// ---------- BUSCA TEXTO DA EMENDA ----------
const CODETABS_PANEL = 'https://api.codetabs.com/v1/proxy?quest=';

/** Faz fetch e retorna o objeto Response (tenta direto, depois codetabs apenas para HTML) */
async function fetchCamaraResponse(url) {
  try {
    const r = await fetch(url, { redirect: 'follow' });
    if (r.ok) return r;
  } catch (_) {}
  // codetabs só funciona bem para HTML; não usar para PDF
  const ct = url.toLowerCase();
  if (!ct.includes('.pdf') && !ct.includes('pdf')) {
    try {
      const r = await fetch(CODETABS_PANEL + encodeURIComponent(url));
      if (r.ok) return r;
    } catch (_) {}
  }
  return null;
}

/** Faz fetch e retorna texto (HTML) com fallback codetabs */
async function fetchCamara(url) {
  const r = await fetchCamaraResponse(url);
  if (!r) return null;
  try { return await r.text(); } catch (_) { return null; }
}

/** Remove lixo de PDFs: watermarks impressas lateralmente, caracteres isolados, etc. */
function limparTextoPDF(texto) {
  return texto
    // Remove linhas com apenas 1-2 chars (watermarks giradas viram letras soltas)
    .split('\n')
    .filter(linha => {
      const l = linha.trim();
      // Mantém linhas com 3+ chars OU linhas vazias que separam parágrafos
      return l.length === 0 || l.length >= 3;
    })
    // Remove blocos de letras/números separados por espaço (ex: "N E L P - 0 1 4 8 0")
    .join('\n')
    .replace(/\b([A-Z0-9] ){4,}/g, '')
    // Remove URLs de autenticação
    .replace(/https?:\/\/infoleg-autenticidade[^\s]*/g, '')
    .replace(/Assinado eletronicamente[^\n]*/g, '')
    .replace(/Para verificar as assinaturas[^\n]*/g, '')
    // Comprime espaços múltiplos
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extrai texto limpo de uma URL — suporta HTML e PDF (via pdfjsLib).
 *  @param {string} url
 *  @param {Response|null} preResponse  Response já obtida (evita segundo fetch) */
// Busca documento da Câmara. Default: retorna pdfBuffer (envio inline ao Gemini).
// Fallback: se for HTML, extrai texto via fetchTextoIntegra.
// `infoExtra` é mesclado no retorno (tipo, referenciaLeg, etc).
// ── Emendas de MEDIDA PROVISÓRIA: a fonte é o Congresso, não a Câmara ──────
// MPV tramita na Comissão Mista, e as emendas ficam no acervo do Senado /
// Congresso Nacional — NÃO na página prop_emendas da Câmara.
// MEDIDO em 01/09/2026 com a MPV 1357/2026: a página da Câmara veio só com o
// esqueleto (0 emendas) e a API da Câmara relaciona DTQ/REQ/RPD, nenhuma EMC;
// o Senado devolve 112 emendas (nº 1..112, contíguas, todas da CMMPV
// 1357/2026), cada uma com autor, partido e o PDF em sdleg-getter.
// A numeração do Senado é a mesma que os destaques de Plenário citam.
// As funções de acesso ao Senado (senadoCodigoMateria, senadoEmendas,
// resolverDocumentosMPV…) vivem em mpv.js, carregado antes deste script e
// compartilhado com o módulo de Análise de Pauta.

/**
 * Texto de uma emenda de MPV, pelo número que o destaque cita.
 * Devolve o mesmo formato de buscarDocumento (com pdfBuffer) mais autoria — ou
 * null, DECLARANDO no console por que não achou. Nunca devolve outra emenda
 * "parecida": o destaque é sobre um número, e número errado é análise errada.
 */
async function buscarEmendaMPVnoSenado(prop, numEmenda) {
  if (!numEmenda) {
    console.warn('[IA] MPV: destaque sem número de emenda identificável — não dá para escolher no acervo do Senado.');
    return null;
  }
  let codigo = null;
  try { codigo = await senadoCodigoMateria(prop.sigla, prop.numero, prop.ano); }
  catch (e) { console.warn('[IA] MPV: Senado não respondeu à pesquisa da matéria:', e.message); return null; }
  if (!codigo) { console.warn(`[IA] MPV: ${prop.chave || prop.sigla} não localizada no Senado.`); return null; }

  let emendas;
  try { emendas = await senadoEmendas(codigo); }
  catch (e) { console.warn('[IA] MPV: Senado não respondeu à lista de emendas:', e.message); return null; }
  console.log(`[IA] MPV: ${emendas.length} emenda(s) no Senado (matéria ${codigo})`);

  // O MESMO número pode voltar mais de uma vez, e o segundo documento pode NEM
  // SER uma emenda. MEDIDO em 02/09/2026 na MPV 1357/2026: /materia/emendas
  // devolve dois documentos com o nº 13 — a Emenda nº 13 do Dep. Da Vitoria
  // (PP) e, na posição ANTERIOR, o "PROJETO DE LEI DE CONVERSÃO Nº 13, DE
  // 2026" (5 páginas), com autoria "Comissão", publicado no dia em que a
  // Comissão Mista concluiu. A numeração do PLV e a das emendas são sequências
  // independentes, e nada impede que colidam.
  //
  // `find` pegava a primeira e, sem dizer nada, um destaque à emenda nº 13
  // receberia o PLV INTEIRO no lugar da emenda — o analista leria uma
  // orientação sobre o substitutivo achando que era sobre a emenda.
  //
  // Regra: o destaque de Plenário é sobre a emenda do PARLAMENTAR, então vence
  // o candidato com partido; a escolha vai DECLARADA no console e no rótulo
  // que a IA recebe. Empate entre parlamentares não se resolve por chute:
  // devolve null e diz por quê.
  const candidatos = emendas.filter(e => e.numero === numEmenda);
  if (!candidatos.length) {
    console.warn(`[IA] MPV: emenda nº ${numEmenda} não existe entre as ${emendas.length} do Senado (nº ${Math.min(...emendas.map(e => e.numero))}..${Math.max(...emendas.map(e => e.numero))}).`);
    return null;
  }
  let alvo = candidatos[0];
  let ambiguidade = null;
  if (candidatos.length > 1) {
    const deParlamentar = candidatos.filter(e => e.partido);
    if (deParlamentar.length === 1) {
      alvo = deParlamentar[0];
      ambiguidade = `${candidatos.length} documentos com o nº ${numEmenda} no Senado (${candidatos.map(e => e.autor || 'sem autor').join('; ')}); usado o de autoria parlamentar (${alvo.autor}).`;
      console.warn(`[IA] MPV: ${ambiguidade}`);
    } else {
      console.warn(`[IA] MPV: emenda nº ${numEmenda} está AMBÍGUA no Senado — ${candidatos.length} documentos (${candidatos.map(e => e.autor || 'sem autor').join('; ')}). Não dá para escolher sem risco de anexar o texto errado.`);
      return null;
    }
  }
  if (!alvo.url) { console.warn(`[IA] MPV: emenda nº ${numEmenda} sem PDF no Senado.`); return null; }
  console.log(`[IA] MPV: emenda nº ${numEmenda} — ${alvo.autor}${alvo.partido ? ` (${alvo.partido})` : ''} — ${alvo.url}`);
  const info = await buscarDocumento(alvo.url, {
    tipo: 'emenda', fonte: 'Senado/Congresso Nacional',
    numeroEmenda: alvo.numero, autorEmenda: alvo.autor, partidoEmenda: alvo.partido,
    ambiguidade,
  });
  if (!info) console.warn(`[IA] MPV: PDF da emenda nº ${numEmenda} não pôde ser baixado (${alvo.url}).`);
  return info;
}

/**
 * O PLV (Projeto de Lei de Conversão) de uma MPV — o "substitutivo" que a
 * Comissão Mista adota e que o Plenário vota. Um DVS "no substitutivo" ou "no
 * art. X do PLV" é sobre ESTE texto, não sobre a MPV original.
 *
 * MEDIDO em 01/09/2026 com a MPV 1366/2026 (PLV 10/2026):
 *   Câmara  /proposicoes/{mpv}/relacionadas traz o PLV (siglaTipo PLV) e o
 *           inteiro teor é PDF em prop_mostrarintegra (11 páginas);
 *   Senado  /materia/textos/{codigo} traz "Texto final da Comissão - PLV
 *           10/2026" (o mesmo texto, 11 páginas) — serve de fallback quando a
 *           Câmara ainda não autuou o PLV.
 * Com a MPV 1357/2026 (sem PLV até essa data) os dois lados devolvem nada —
 * e aí a resposta certa é "não há PLV", nunca o texto original da MPV.
 */
async function buscarPLVdaMPV(prop) {
  // Câmara (relacionadas → inteiro teor) e, na falta, Senado ("Texto final da
  // Comissão - PLV n/ano"): a resolução é a de mpv.js, que DECLARA em `avisos`
  // por que não achou — e "não achou" é null, nunca o texto original da MPV.
  const r = await resolverDocumentosMPV({ idCamara: prop.idCamara, sigla: prop.sigla, numero: prop.numero, ano: prop.ano, chave: prop.chave });
  // Problema de fonte é warn; MPV ainda sem PLV é tramitação normal e vai a log
  // (warn aqui enchia a página de Erros da extensão com o caso comum).
  for (const a of r.avisos) console.warn('[IA] MPV:', a);
  for (const n of (r.notas || [])) console.log('[IA] MPV:', n);
  if (!r.plv) return null;
  return { rotulo: r.plv.rotulo, url: r.plv.url, fonte: r.plv.fonte, id: r.plv.id };
}

async function buscarDocumento(url, infoExtra = {}) {
  if (!url) return null;
  try {
    const r = await fetchCamaraResponse(url);
    if (!r) return null;
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (/pdf/.test(ct)) {
      const pdfBuffer = await r.arrayBuffer();
      if (pdfBuffer.byteLength > 0) {
        console.log('[IA] PDF inline pronto:',
          (pdfBuffer.byteLength / 1024).toFixed(0), 'KB | url:', url);
        return { pdfBuffer, ...infoExtra };
      }
      return null;
    }
    // HTML: fallback para extração de texto
    const textoCompleto = await fetchTextoIntegra(url, r.clone());
    if (textoCompleto && textoCompleto.length > 100) {
      console.log('[IA] HTML extraído:', textoCompleto.length, 'chars | url:', url);
      return { textoCompleto, ...infoExtra };
    }
    return null;
  } catch (e) {
    console.warn('[IA] buscarDocumento falhou:', e);
    return null;
  }
}

/**
 * PDF do destaque pela página "Destaques" da proposição (prop_destaques?idProposicao=…): a página que o módulo
 * lê (pplen/destaques.html) lista número, autor e descrição, mas NÃO traz o link do PDF (PLP 299/2026,
 * 23/11/2026). Casa pelo número ("DTQ 1 => PLP 299/2026"). '' se não achar.
 */
async function urlPdfDoDestaque(d, prop) {
  const num = String(d?.numero || '').replace(/\s+/g, ' ').trim();
  if (!num || !prop?.idCamara) return '';
  try {
    const html = await fetchCamara(`https://www.camara.leg.br/proposicoesWeb/prop_destaques?idProposicao=${prop.idCamara}`);
    if (!html) return '';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const re = new RegExp(`^${num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*')}\\s*(=>|$)`, 'i');
    for (const tr of doc.querySelectorAll('tr')) {
      const primeira = (tr.querySelector('td')?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!re.test(primeira)) continue;
      const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
      if (a) return resolverUrlCamara(a.getAttribute('href'));
    }
  } catch (e) { console.warn('[IA] PDF do destaque não localizado:', e.message); }
  return '';
}

/**
 * O parecer de Plenário (PRLP) traz um substitutivo? Lê o PDF inteiro (o substitutivo vem no fim) e procura o
 * título em maiúsculas — "SUBSTITUTIVO AO PROJETO DE LEI Nº…", "SUBEMENDA SUBSTITUTIVA…". "SUBSTITUTIVO DO SENADO
 * FEDERAL AO PROJETO" é o nome do texto examinado, não um substitutivo do relator (PLP 68/2024, PRLP 4).
 * Devolve { proprio, adota } — adota: aprova "na forma do substitutivo" de outro — ou null se não deu para ler.
 */
const RE_TITULO_SUBSTITUTIVO = /SUBSTITUTIVO(?:\s+GLOBAL)?(?:\s+DE\s+PLEN[ÁA]RIO)?\s+(?:AO|À|AOS|ÀS)\s+(?:PROJETOS?|PROPOSTAS?|MEDIDA)|SUBEMENDA\s+SUBSTITUTIVA/;
function textoTrazSubstitutivo(texto) {
  const t = String(texto || '').replace(/\s+/g, ' ');
  return { proprio: RE_TITULO_SUBSTITUTIVO.test(t), adota: /na\s+forma\s+d[oae]s?\s+(?:[^.;]{0,60}\s)?substitutiv/i.test(t) };
}
async function parecerTrazSubstitutivo(url) {
  try {
    const r = await fetchCamaraResponse(url);
    if (!r || typeof pdfjsLib === 'undefined' || typeof pdfjsLib.getDocument !== 'function') return null;
    const pdf = await pdfjsLib.getDocument({ data: await r.arrayBuffer() }).promise;
    let texto = '';
    for (let i = 1; i <= Math.min(pdf.numPages, 300); i++) {
      const c = await (await pdf.getPage(i)).getTextContent();
      texto += c.items.map(it => it.str).join(' ') + '\n';
    }
    if (texto.replace(/\s+/g, '').length < 200) return null;   // PDF de imagem: não dá para afirmar
    return textoTrazSubstitutivo(texto);
  } catch (e) {
    console.warn('[IA] parecerTrazSubstitutivo falhou:', e);
    return null;
  }
}

async function fetchTextoIntegra(url, preResponse = null) {
  const r = preResponse !== null ? preResponse : await fetchCamaraResponse(url);
  if (!r) return null;

  const ct = r.headers.get('content-type') || '';
  const isPDF = ct.includes('pdf') || /\.pdf(\?|$)/i.test(url);
  console.log('[IA] fetchTextoIntegra url:', url, '| content-type:', ct, '| isPDF:', isPDF);

  // ── PDF: usa pdfjsLib (já carregado pela extensão) ──────────────────
  if (isPDF) {
    if (typeof pdfjsLib === 'undefined') {
      console.warn('[IA] pdfjsLib não disponível');
      return null;
    }
    try {
      const buffer = await r.arrayBuffer();
      console.log('[IA] PDF buffer size:', buffer.byteLength, 'bytes');
      const pdf    = await pdfjsLib.getDocument({
        data: buffer,
        cMapUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: 'https://unpkg.com/pdfjs-dist@3.11.174/standard_fonts/',
      }).promise;
      console.log('[IA] PDF páginas:', pdf.numPages);
      let linhas   = [];
      let totalItens = 0;
      const paginas = Math.min(pdf.numPages, 30);
      for (let i = 1; i <= paginas; i++) {
        try {
          const page    = await pdf.getPage(i);
          const content = await page.getTextContent();
          totalItens += content.items.length;
          // Log diagnóstico da pág 1: distingue CMap (itens com str vazio) vs imagem (0 itens)
          if (i === 1) {
            console.log('[IA] pág 1 — itens:', content.items.length,
              '| amostra:', JSON.stringify(content.items.slice(0, 3).map(it => ({ str: it.str, w: it.width }))));
          }
          // Agrupa itens por linha usando a coordenada Y
          let ultimoY = null;
          let linhaAtual = [];
          for (const item of content.items) {
            const y = Math.round(item.transform?.[5] || 0);
            if (ultimoY !== null && Math.abs(y - ultimoY) > 3) {
              linhas.push(linhaAtual.join(''));
              linhaAtual = [];
            }
            linhaAtual.push(item.str);
            ultimoY = y;
          }
          if (linhaAtual.length) linhas.push(linhaAtual.join(''));
        } catch (pageErr) {
          console.warn('[IA] erro na página', i, ':', pageErr.message);
        }
      }
      console.log('[IA] total itens em', paginas, 'páginas:', totalItens);
      const bruto = linhas.join('\n');
      console.log('[IA] PDF bruto length:', bruto.length);
      const limpo = limparTextoPDF(bruto);
      console.log('[IA] PDF limpo length:', limpo.length);
      // Limite alto: PLs longos têm ~75k chars e dispositivos podem estar bem
      // no meio do texto. Gemini 2.5 Flash suporta ~1M tokens — 120k chars
      // (~30k tokens) é seguro e cobre praticamente todos os PLs.
      return limpo.length > 50 ? limpo.slice(0, 120000) : null;
    } catch (e) {
      console.error('[IA] pdfjsLib ERRO:', e.message, e);
      return null;
    }
  }

  // ── HTML / texto ─────────────────────────────────────────────────────
  try {
    const html = await r.text();
    const doc  = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,header,footer,nav,aside,form,.header,.footer').forEach(el => el.remove());
    const texto = (doc.body?.textContent || '').replace(/\s{2,}/g, ' ').trim();
    return texto.length > 100 ? texto.slice(0, 120000) : null;
  } catch (_) { return null; }
}

/** Resolve href relativo para URL absoluta da Câmara */
function resolverUrlCamara(href) {
  if (!href) return null;
  if (href.startsWith('http')) return href;
  if (href.startsWith('/')) return 'https://www.camara.leg.br' + href;
  return 'https://www.camara.leg.br/proposicoesWeb/' + href;
}

// Identifica Destaque de Preferência (comparação entre 2 textos do mesmo art.).
// Esse caso depende de upload manual de 2 PDFs (não há busca automática confiável).
function ehDestaquePreferencia(d) {
  if (!d) return false;
  const txt = `${d.descricao || ''} ${d.tipo || ''} ${d.tituloLink || ''}`;
  return /destaque\s+de\s+prefer[êe]ncia/i.test(txt);
}

async function buscarTextoEmenda(d, prop) {
  if (!prop.idCamara) return null;
  try {
    // Concatena descricao + tipo + tituloLink: o detalhamento do destaque
    // (ex: "do inciso II do art. 19 do PL...") pode estar em qualquer um deles.
    // O título do link (texto da âncora ou filename= da URL) costuma ter o nome
    // completo, inclusive quando descricao/tipo são curtos.
    const descricao = `${d.descricao || ''} ${d.tipo || ''} ${d.tituloLink || ''}`.trim();
    console.log('[IA] texto combinado p/ classificação:', descricao);

    // ── Classificação do tipo de destaque ────────────────────────────
    // Extrai número de emenda (máx 3 dígitos para evitar anos/números de PL)
    const numEmendaMatch =
      descricao.match(/(?:emenda)\s*[nº°\.]?\s*(\d{1,3})\b(?!\s*\/\s*\d{4})/i) ||
      descricao.match(/\bemp\s*[nº°\.]?\s*(\d{1,3})\b/i) ||
      descricao.match(/\bn[º°\.\s]+(\d{1,3})\b/i);
    const numEmenda = numEmendaMatch ? parseInt(numEmendaMatch[1]) : null;

    // ── Extração de referências legislativas ─────────────────────────

    // Padrão "constante no Art. X do substitutivo/emenda" → artigo DENTRO do documento
    // Ex: "artigo 92, constante no artigo 2° do substitutivo adotado pela CCJC"
    // "que consta do Art 1º" (DVS do PLP 299/2026, 23/11/2026) é o mesmo que "constante do art. 1º"
    const constanteMatch =
      descricao.match(/constante\s+(?:n[ao]\s+|d[ao]\s+)?art(?:igo)?\.?\s*(\d+\s*[°º]?)/i) ||
      descricao.match(/(?:que\s+)?consta\s+(?:d[ao]|n[ao])\s+art(?:igo)?\.?\s*(\d+\s*[°º]?)/i) ||
      descricao.match(/alterado\s+pelo?\s+art(?:igo)?\.?\s*(\d+\s*[°º]?)\s+da\s+subemenda\s+substitutiva/i) ||
      descricao.match(/alterado\s+pelo?\s+art(?:igo)?\.?\s*(\d+\s*[°º]?)\s+do\s+substitutivo/i) ||
      descricao.match(/art(?:igo)?\.?\s*(\d+\s*[°º]?)\s+da\s+subemenda\s+substitutiva/i) ||
      descricao.match(/art(?:igo)?\.?\s*(\d+\s*[°º]?)\s+do\s+substitutivo/i);
    const artNoDoc = constanteMatch ? constanteMatch[1].trim().replace(/[°º]/g, '°') : null;

    // Artigo da lei original sendo alterada (primeiro mencionado na descrição)
    // "Art. 6º-F" é o art. 6º-F, não o 6º (DVS do PLP 299/2026, 23/11/2026): a letra fica na referência.
    // A letra só vale colada ao número e em maiúscula: "art. 5º - a fim de suprimir" não é o art. 5º-A.
    const artMatch  = descricao.match(/art(?:igo)?\.?\s*(\d+)\s*[°º]?(?:-([A-Za-z])(?![A-Za-zÀ-ú]))?/i);
    const numArtigo = artMatch ? parseInt(artMatch[1]) : null;
    const letraArt  = artMatch && artMatch[2] && artMatch[2] === artMatch[2].toUpperCase() ? artMatch[2] : '';
    const rotuloArt = artMatch ? `${artMatch[1]}${parseInt(artMatch[1]) < 10 ? 'º' : ''}${letraArt ? '-' + letraArt : ''}` : null;
    // a lei que o dispositivo altera, quando a descrição a nomeia ("da Lei Complementar nº 200 de 2023")
    // "Projeto de Lei nº 3278/2021" é a proposição, não uma lei; a data pode vir por extenso ("de 30 de agosto de 2023").
    const leiMatch  = descricao.match(/(?<!projetos?\s+de\s+)\b(Lei(?:\s+Complementar)?|Decreto-Lei)\s+n?[º°o.]*\s*(\d[\d.]*\d|\d)(?:\s*,?\s*de\s+(?:\d{1,2}[º°]?\s+de\s+[a-zç]+\s+de\s+)?(\d{4})|\/(\d{4}))/i);
    const leiAlvo   = leiMatch ? `${/complementar/i.test(leiMatch[1]) ? 'Lei Complementar' : leiMatch[1]} nº ${leiMatch[2]}/${leiMatch[3] || leiMatch[4]}` : null;

    // Inciso referenciado (romano)
    const incisoMatch = descricao.match(/inciso\s+([IVXLCDM]+)/i);
    const numInciso   = incisoMatch ? incisoMatch[1].toUpperCase() : null;

    // Parágrafo referenciado
    const parMatch = descricao.match(/[§]\s*(\d+)[°º]?|par[áa]grafo\s+(\d+)/i);
    const numPar   = parMatch ? (parMatch[1] || parMatch[2]) : null;

    // Capítulo referenciado (romano ou árabe)
    const capMatch    = descricao.match(/cap[íi]tulo\s+([IVXLCDM]+|\d+)/i);
    const numCapitulo = capMatch ? capMatch[1].toUpperCase() : null;

    // Título/seção referenciado
    const tituloMatch = descricao.match(/t[íi]tulo\s+([IVXLCDM]+|\d+)/i);
    const numTitulo   = tituloMatch ? tituloMatch[1].toUpperCase() : null;

    // ── Monta referenciaLeg ───────────────────────────────────────────
    // Quando há "constante no Art. X": Art. X é onde buscar no documento;
    // numArtigo + inciso descrevem o que está sendo votado (para contexto da IA).
    let referenciaLeg;
    if (artNoDoc) {
      // Ex: "Artigo 2° do substitutivo (trata do Artigo 92, Inciso IV)"; sem substitutivo na descrição, o artigo
      // é do texto em votação ("§ 5º do art. 5º da LC 200/2023, que consta do art. 1º" — PLP 299/2026)
      const alvo    = !numArtigo ? null
                    : numPar && !numInciso ? `§ ${numPar}º do Artigo ${rotuloArt}`
                    : `Artigo ${rotuloArt}${numInciso ? `, Inciso ${numInciso}` : ''}`;
      const sufPar  = numPar && numInciso ? ` e § ${numPar}°` : '';
      const doc     = /substitutiv/i.test(descricao) ? 'do substitutivo' : 'do texto em votação';
      referenciaLeg = `Artigo ${artNoDoc} ${doc}`
                    + (alvo ? ` — que altera o ${alvo}${sufPar} da ${leiAlvo || 'lei original'}` : '');
    } else {
      const sufixoArt = numInciso ? `, Inciso ${numInciso}`
                      : numPar    ? `, § ${numPar}°`
                      : '';
      referenciaLeg = numArtigo  ? `Artigo ${rotuloArt}${sufixoArt}${leiAlvo ? ` da ${leiAlvo}` : ''}`
                    : numCapitulo ? `Capítulo ${numCapitulo}`
                    : numTitulo   ? `Título ${numTitulo}`
                    : null;
    }

    // ── Classificação do tipo de DVS ──────────────────────────────────
    // Destaque de Preferência (Senado): prefere art. da redação final aprovada pelo Senado
    // sobre o art. correspondente no substitutivo da Câmara.
    // Ex: "Destaque de Preferência para o art. 30, constante na redação final aprovada
    // pelo Senado Federal, com vistas a sua aprovação e inclusão no substitutivo apresentado
    // pelo Relator ao PL 3278/2021"
    const isDestaquePreferencia = /destaque\s+de\s+prefer[êe]ncia/i.test(descricao)
      && /(reda[çc][ãa]o\s+final|senado)/i.test(descricao);

    // Substitutivo adotado por comissão: "substitutivo adotado pela CCJC/CFT/..."
    const isSubstColegiado = !isDestaquePreferencia
      && /substitutivo\s+adotado|emenda\s+adotada/i.test(descricao);

    // Subemenda Substitutiva de Plenário: referencia explicitamente "SUBEMENDA SUBSTITUTIVA"
    // O documento correto é o PRLE (Parecer Preliminar às Emendas) mais recente.
    const isSubemendaSubstitutiva = !isDestaquePreferencia && !isSubstColegiado
      && /subemenda\s+substitutiva/i.test(descricao);

    // SSP de plenário / DVS genérico no substitutivo (não é subemenda substitutiva)
    const isDVSSubstitutivo = !isDestaquePreferencia && !isSubstColegiado && !isSubemendaSubstitutiva
      && /subst|submenda|subemenda/i.test(descricao);

    // Emenda específica numerada
    const isEmendaEspecifica = !isDestaquePreferencia
      && /\bemenda\b/i.test(descricao) && !isDVSSubstitutivo && !isSubstColegiado && !isSubemendaSubstitutiva;

    // DVS/DTQ de dispositivo do PL original (não classificado nos casos acima)
    // Ex: "Destaque para Votação em Separado do inciso II do art. 19 do PL 3278/2021, com fins de supressão"
    const isDVSPLOriginal = !!referenciaLeg
      && !isDestaquePreferencia
      && !isSubstColegiado
      && !isSubemendaSubstitutiva
      && !isDVSSubstitutivo
      && !isEmendaEspecifica
      && /destaque|dvs|dtq|separado|supress|suprim/i.test(descricao);

    console.log('[IA] tipo: colegiado=', isSubstColegiado, '| subemenda_subst=', isSubemendaSubstitutiva,
                '| SSP=', isDVSSubstitutivo, '| emenda=', isEmendaEspecifica,
                '| pl_orig=', isDVSPLOriginal, '| pref_senado=', isDestaquePreferencia,
                '| ref=', referenciaLeg);

    // ── CASO MPV-SENADO: a MPV voltou do Senado com emenda(s) ao PLV (17/12/2026, MPV 1393/2026) ──
    // Nesta fase o Plenário vota SÓ as emendas do Senado; o restante do PLV já foi decidido. Todo destaque da MPV é
    // sobre elas — buscar "a emenda nº N" no acervo da Comissão Mista daria a emenda de um parlamentar, votada na
    // primeira passagem pela Câmara. O documento é a EMS (Câmara, relacionadas da MPV).
    if (String(prop.sigla || '').toUpperCase() === 'MPV' && typeof resolverDocumentosMPV === 'function') {
      let r = null;
      try { r = await resolverDocumentosMPV({ idCamara: prop.idCamara, sigla: prop.sigla, numero: prop.numero, ano: prop.ano, chave: prop.chave }); }
      catch (e) { console.warn('[IA] MPV: resolução dos documentos falhou:', e.message); }
      if (r && r.ems) {
        console.log(`[IA] Caso MPV-Senado: a MPV voltou do Senado — destaque sobre a ${r.ems.rotulo} (${r.ems.url})`);
        const info = await buscarDocumento(r.ems.url, { tipo: 'emenda', emendaSenado: true, emsRotulo: r.ems.rotulo, especie: r.ems.especie || '',
          plvRotulo: r.plv?.rotulo || '', autografoUrl: r.autografoCamara?.url || '', numArtigo, numInciso, numPar, referenciaLeg });
        if (info) return info;
        console.warn(`[IA] Caso MPV-Senado: o PDF da ${r.ems.rotulo} não pôde ser baixado — sem documento para analisar.`);
        return null;   // não cair nas emendas da Comissão Mista: seria o documento errado
      }
    }

    // ── CASO 0: Substitutivo/Emenda adotado por comissão ─────────────
    // Fluxo: prop_pareceres_substitutivos_votos → fichadetramitacao (adotado) → prop_mostrarintegra
    if (isSubstColegiado) {
      // Extrai o nome/sigla do colegiado da descrição — ex: "adotado pela CCJC" → "CCJC"
      const colegiaoMatch = descricao.match(
        /(?:adotado|adotada)\s+pela?\s+([A-ZÁÉÍÓÚÀÃÕ]{2,10}(?:\s+[A-ZÁÉÍÓÚÀÃÕ]{2,})*)/i
      );
      const nomeColegiado = colegiaoMatch
        ? colegiaoMatch[1].trim().toUpperCase().split(/\s+/)[0] // pega só a sigla (1ª palavra)
        : null;

      console.log('[IA] Caso 0: colegiado detectado =', nomeColegiado || '(não identificado)');

      const urlPar  = `https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${prop.idCamara}`;
      const htmlPar = await fetchCamara(urlPar);
      console.log('[IA] prop_pareceres fetch:', htmlPar ? htmlPar.length + ' chars' : 'falhou');

      /** Dado um doc HTML, devolve o primeiro link prop_mostrarintegra/codteor encontrado */
      function extrairLinkInteiro(docHtml) {
        const a = docHtml.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
        return a ? resolverUrlCamara(a.getAttribute('href')) : null;
      }

      /**
       * Percorre o doc buscando o elemento "adotado".
       * Se nomeColegiado informado: tenta primeiro filtrar pela sigla; se não achar, cai no geral.
       * Retorna { direto, fichaUrl } ou null.
       */
      function encontrarAdotado(docHtml, sigla) {
        const seletores = ['tr', 'li', 'div', 'p'];
        const padrao    = /adotado\s+pelo\s+colegiado|adotada\s+pelo\s+colegiado|adotado|adotada/i;

        function extrairDeEl(el) {
          const direto = el.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
          if (direto) return { direto: resolverUrlCamara(direto.getAttribute('href')), fichaUrl: null };
          const ficha = el.querySelector('a[href*="fichadetramitacao"]');
          if (ficha) return { fichaUrl: resolverUrlCamara(ficha.getAttribute('href')), direto: null };
          return null;
        }

        // Passagem 1: com filtro de sigla do colegiado (se disponível)
        if (sigla) {
          for (const sel of seletores) {
            for (const el of docHtml.querySelectorAll(sel)) {
              const txt = el.textContent;
              if (!padrao.test(txt)) continue;
              if (!txt.toUpperCase().includes(sigla)) continue;
              const r = extrairDeEl(el);
              if (r) {
                console.log('[IA] adotado filtrado por colegiado', sigla, ':', r);
                return r;
              }
            }
          }
          console.log('[IA] colegiado', sigla, 'não encontrado — ampliando busca');
        }

        // Passagem 2: qualquer elemento marcado como "adotado" (sem filtro de sigla)
        for (const sel of seletores) {
          for (const el of docHtml.querySelectorAll(sel)) {
            if (!padrao.test(el.textContent)) continue;
            const r = extrairDeEl(el);
            if (r) {
              console.log('[IA] adotado sem filtro de colegiado:', r);
              return r;
            }
          }
        }
        return null;
      }

      let linkAdotado = null;

      if (htmlPar) {
        const docPar = new DOMParser().parseFromString(htmlPar, 'text/html');
        const achado = encontrarAdotado(docPar, nomeColegiado);

        console.log('[IA] resultado encontrarAdotado:', achado);

        if (achado?.direto) {
          linkAdotado = achado.direto;

        } else if (achado?.fichaUrl) {
          // Passo 2: segue fichadetramitacao para achar o inteiro teor
          console.log('[IA] seguindo fichadetramitacao:', achado.fichaUrl);
          const htmlFicha = await fetchCamara(achado.fichaUrl);
          console.log('[IA] ficha fetch:', htmlFicha ? htmlFicha.length + ' chars' : 'falhou');
          if (htmlFicha) {
            const docFicha = new DOMParser().parseFromString(htmlFicha, 'text/html');
            linkAdotado = extrairLinkInteiro(docFicha);
            console.log('[IA] inteiro teor na ficha:', linkAdotado);
          }
        }
      }

      if (linkAdotado) {
        console.log('[IA] Caso 0: buscando documento adotado:', linkAdotado);
        const info = await buscarDocumento(linkAdotado, { tipo: 'substitutivo', numArtigo, referenciaLeg });
        if (info) return info;
      }

      console.warn('[IA] Caso 0 falhou — documento adotado não encontrado.');
      return null; // não cai em casos de emenda: seria documento errado
    }

    // ── CASO 1-MPV: DVS no PLV (o "substitutivo" da Medida Provisória) ────
    // Em MPV, o substitutivo é o PLV adotado pela Comissão Mista, e ele não
    // está na página de pareceres da Câmara (o caminho do CASO 1). O texto do
    // destaque pode dizer "substitutivo", "PLV", "lei de conversão" ou "texto
    // do relator/da comissão" — todos apontam para o mesmo documento.
    const ehMPV   = String(prop.sigla || '').toUpperCase() === 'MPV';
    const citaPLV = /\bPLV\b|lei\s+de\s+convers[ãa]o|texto\s+(?:final\s+)?d[ao]\s+(?:comiss[ãa]o|relator)/i.test(descricao);
    if (ehMPV && (isDVSSubstitutivo || citaPLV) && !isEmendaEspecifica) {
      console.log('[IA] Caso 1-MPV: DVS no PLV — localizando o Projeto de Lei de Conversão');
      const plv = await buscarPLVdaMPV(prop);
      if (plv) {
        console.log(`[IA] Caso 1-MPV: ${plv.rotulo} — ${plv.fonte} — ${plv.url}`);
        const info = await buscarDocumento(plv.url, { tipo: 'substitutivo', numArtigo, referenciaLeg, plv: plv.rotulo, fonte: plv.fonte });
        if (info) return info;
        console.warn(`[IA] Caso 1-MPV: o PDF do ${plv.rotulo} não pôde ser baixado (${plv.url}).`);
      } else {
        console.warn('[IA] Caso 1-MPV: o destaque fala em substitutivo/PLV, mas nenhum PLV foi localizado (Câmara e Senado). Sem documento para analisar.');
      }
      return null;   // NÃO cair no texto original da MPV: seria o documento errado
    }

    // ── CASO 1: DVS no substitutivo ──────────────────────────────────────
    if (isDVSSubstitutivo) {
      const isRelator = /relator/i.test(descricao);

      // ── CASO 1a: substitutivo do relator → pareceres page diretamente ──
      if (isRelator) {
        console.log('[IA] Caso 1a: substitutivo do relator — buscando em pareceres');
        const urlPar1a = `https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${prop.idCamara}`;
        const htmlPar1a = await fetchCamara(urlPar1a);
        if (htmlPar1a) {
          const docPar1a = new DOMParser().parseFromString(htmlPar1a, 'text/html');
          let link1a = null;

          // Helper: extrai codteor da URL (IDs são sequenciais → maior = mais recente)
          const extraiCodteor = href => {
            const m = (href || '').match(/codteor=(\d+)/i);
            return m ? parseInt(m[1], 10) : 0;
          };
          const escolheMaisRecente = candidatos => {
            if (!candidatos.length) return null;
            candidatos.sort((a, b) => b.codteor - a.codteor);
            if (candidatos.length > 1) {
              console.log(`[IA] Caso 1a: ${candidatos.length} candidatos — usando codteor=${candidatos[0].codteor} (mais recente)`);
            }
            return resolverUrlCamara(candidatos[0].href);
          };

          // 1ª tentativa: links cujo filename casa com SBT ou PRLP (padrão Câmara)
          const cand1 = [];
          for (const a of docPar1a.querySelectorAll('a[href*="prop_mostrarintegra"], a[href*="codteor"]')) {
            const href = a.getAttribute('href') || '';
            if (/filename[=+%]*(SBT|PRLP)/i.test(href)) {
              cand1.push({ href, codteor: extraiCodteor(href) });
            }
          }
          link1a = escolheMaisRecente(cand1);

          // 2ª tentativa: linha que contém "substitut" mas NÃO só "parecer" — evita Parecer do Relator
          if (!link1a) {
            const cand2 = [];
            for (const row of docPar1a.querySelectorAll('tr, li, p')) {
              const txt = row.textContent;
              if (/substitut/i.test(txt) && !/^\s*parecer\s*$/i.test(txt)) {
                const a = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
                if (a) {
                  const href = a.getAttribute('href') || '';
                  cand2.push({ href, codteor: extraiCodteor(href) });
                }
              }
            }
            link1a = escolheMaisRecente(cand2);
          }

          // 3ª tentativa: qualquer linha com "relator" + link (última opção)
          if (!link1a) {
            const cand3 = [];
            for (const row of docPar1a.querySelectorAll('tr, li, p')) {
              if (/relator/i.test(row.textContent)) {
                const a = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
                if (a) {
                  const href = a.getAttribute('href') || '';
                  cand3.push({ href, codteor: extraiCodteor(href) });
                }
              }
            }
            link1a = escolheMaisRecente(cand3);
          }

          console.log('[IA] Caso 1a link:', link1a);
          if (link1a) {
            const info = await buscarDocumento(link1a, { tipo: 'substitutivo', numArtigo, referenciaLeg });
            if (info) return info;
          }
        }
        console.warn('[IA] Caso 1a falhou — substitutivo do relator não encontrado.');
        return null;
      }

      // ── CASO 1b: SSP → busca na página de emendas ────────────────────
      console.log('[IA] Caso 1b: DVS SSP — buscando SSP na página de emendas');

      const urlPag = `https://www.camara.leg.br/proposicoesWeb/prop_emendas?idProposicao=${prop.idCamara}&subst=0`;
      const htmlPag = await fetchCamara(urlPag);
      console.log('[IA] prop_emendas fetch:', htmlPag ? htmlPag.length + ' chars' : 'falhou');

      let linkSSP = null;

      if (htmlPag) {
        const docPag  = new DOMParser().parseFromString(htmlPag, 'text/html');
        const linkEls = Array.from(
          docPag.querySelectorAll('a[href*="prop_mostrarintegra"], a[href*="codteor"]')
        );
        const todosLinks = linkEls.map(a => ({
          href: resolverUrlCamara(a.getAttribute('href')),
          text: a.textContent.trim(),
        })).filter(l => l.href);

        console.log('[IA] todos os links:', todosLinks);

        // 1ª tentativa: link cujo href contém "SSP" no filename
        linkSSP = todosLinks.find(l => /[=+]SSP[+%]/i.test(l.href))?.href || null;

        // 2ª tentativa: a linha que É um substitutivo — pelas colunas "Emenda" e "Tipo de Emenda", não pela ementa.
        // Emenda de Plenário cuja ementa cita "o Substitutivo" não é o substitutivo: no PL 4675/2025 (03/12/2026) o
        // DTQ 2 foi analisado contra a EMP 4 ("…na forma proposta pelo Substitutivo…") e saiu "não encontrado".
        if (!linkSSP) {
          for (const row of docPag.querySelectorAll('tr')) {
            const rt = Array.from(row.querySelectorAll('td')).slice(0, 2).map(td => td.textContent).join(' ');
            console.log('[IA] row texto (100):', rt.slice(0, 100).replace(/\s+/g,' '));
            if (/substitut/i.test(rt)) {
              const el = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
              if (el) { linkSSP = resolverUrlCamara(el.getAttribute('href')); break; }
            }
          }
        }

        // Sem "3ª tentativa" de último link — link aleatório causaria busca em documento errado
      }

      if (linkSSP) {
        console.log('[IA] Caso 1b: buscando SSP:', linkSSP);
        const info = await buscarDocumento(linkSSP, { tipo: 'substitutivo', numArtigo, referenciaLeg });
        if (info) return info;
        console.warn('[IA] Caso 1b: SSP fetch falhou.');
      }

      // Fallback: descrição pode não mencionar "relator" mas o substitutivo está nos pareceres.
      // Também cobre o caso em que não há SSP e o documento correto é o substitutivo do relator.
      console.log('[IA] Caso 1b fallback → tentando prop_pareceres como substitutivo do relator');
      {
        const urlFb  = `https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${prop.idCamara}`;
        const htmlFb = await fetchCamara(urlFb);
        if (htmlFb) {
          const docFb           = new DOMParser().parseFromString(htmlFb, 'text/html');
          const extraiCodteorFb = href => { const m = (href || '').match(/codteor=(\d+)/i); return m ? parseInt(m[1], 10) : 0; };
          const candFb = [];
          for (const a of docFb.querySelectorAll('a[href*="prop_mostrarintegra"], a[href*="codteor"]')) {
            const href = a.getAttribute('href') || '';
            if (/filename[=+%]*(SBT|PRLP)/i.test(href)) candFb.push({ href, codteor: extraiCodteorFb(href) });
          }
          if (!candFb.length) {
            for (const row of docFb.querySelectorAll('tr, li, p')) {
              if (/substitut/i.test(row.textContent)) {
                const a = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
                if (a) candFb.push({ href: a.getAttribute('href'), codteor: extraiCodteorFb(a.getAttribute('href')) });
              }
            }
          }
          if (candFb.length) {
            candFb.sort((a, b) => b.codteor - a.codteor);
            const linkFb = resolverUrlCamara(candFb[0].href);
            console.log('[IA] Caso 1b fallback: link =', linkFb);
            const info = await buscarDocumento(linkFb, { tipo: 'substitutivo', numArtigo, referenciaLeg });
            if (info) return info;
          }
        }
        console.warn('[IA] Caso 1b fallback falhou — nenhum substitutivo encontrado.');
      }
    }

    // ── CASO 5: Subemenda Substitutiva ──────────────────────────────────
    // O texto está no PRLE (Parecer Preliminar às Emendas de Plenário) mais recente,
    // acessível em prop_pareceres_substitutivos_votos.
    if (isSubemendaSubstitutiva) {
      console.log('[IA] Caso 5: Subemenda Substitutiva — buscando PRLE mais recente');
      const urlPar5 = `https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${prop.idCamara}`;
      const htmlPar5 = await fetchCamara(urlPar5);
      console.log('[IA] Caso 5 prop_pareceres fetch:', htmlPar5 ? htmlPar5.length + ' chars' : 'falhou');
      if (htmlPar5) {
        const docPar5 = new DOMParser().parseFromString(htmlPar5, 'text/html');
        const extraiCodteor5 = href => { const m = (href || '').match(/codteor=(\d+)/i); return m ? parseInt(m[1], 10) : 0; };
        const cands5 = [];

        // 1ª tentativa: link com "PRLE" no filename (Parecer Preliminar às Emendas)
        for (const a of docPar5.querySelectorAll('a[href*="prop_mostrarintegra"], a[href*="codteor"]')) {
          const href = a.getAttribute('href') || '';
          if (/filename[=+%]*(PRLE)/i.test(href)) cands5.push({ href, codteor: extraiCodteor5(href) });
        }

        // 2ª tentativa: linha que menciona "emenda" ou "subemenda" na tabela
        if (!cands5.length) {
          for (const row of docPar5.querySelectorAll('tr, li, p')) {
            if (/emenda[s]?\s+de\s+plen[áa]rio|parecer.*emenda|subemenda/i.test(row.textContent)) {
              const a = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
              if (a) cands5.push({ href: a.getAttribute('href'), codteor: extraiCodteor5(a.getAttribute('href')) });
            }
          }
        }

        if (cands5.length) {
          cands5.sort((a, b) => b.codteor - a.codteor); // mais recente primeiro
          const link5 = resolverUrlCamara(cands5[0].href);
          console.log('[IA] Caso 5: PRLE encontrado:', link5);
          const info = await buscarDocumento(link5, { tipo: 'prle', numArtigo, referenciaLeg });
          if (info) return info;
        }
      }
      console.warn('[IA] Caso 5 falhou — PRLE não encontrado.');
      return null;
    }

    // ── CASO 4: Destaque de Preferência ─────────────────────────────
    // Exige upload manual de 2 PDFs (o texto que recebe preferência + o texto
    // a ser comparado). A busca automática é frágil pois os documentos podem
    // estar em locais variados (tramitações, pareceres com nomes diferentes).
    // Retorna sinal específico para que gerarExplicacaoIA mostre toast claro.
    if (isDestaquePreferencia) {
      console.log('[IA] Caso 4: Destaque de Preferência — aguardando upload manual de 2 PDFs');
      return { tipo: 'destaque_preferencia_manual', referenciaLeg };
    }

    // ── CASO 3: DVS/DTQ de dispositivo do PL original ────────────────
    // 1º tenta PDF do próprio destaque (d.urlLink): contém transcrição literal
    // do dispositivo + justificativa do partido. Fallback: urlInteiroTeor.
    if (isDVSPLOriginal) {
      // MPV: se a Comissão Mista adotou um PLV, é o PLV que está em votação no
      // Plenário — um DVS "do art. X" sem dizer de qual texto é, na prática,
      // sobre o PLV. Só cai no texto original da MPV quando o destaque cita a
      // MPV explicitamente ou quando não existe PLV. A escolha fica no console.
      if (ehMPV && !/\bMPV\b|medida\s+provis[óo]ria/i.test(descricao)) {
        const plv = await buscarPLVdaMPV(prop);
        if (plv) {
          console.log(`[IA] Caso 3-MPV: destaque de dispositivo sem citar o texto; existe ${plv.rotulo} adotado — assumindo que o DVS é sobre ele (${plv.fonte}).`);
          const info = await buscarDocumento(plv.url, { tipo: 'substitutivo', numArtigo, numInciso, numPar, referenciaLeg, plv: plv.rotulo, fonte: plv.fonte, assumidoPLV: true });
          if (info) return info;
          console.warn(`[IA] Caso 3-MPV: PDF do ${plv.rotulo} indisponível — caindo no texto original da MPV.`);
        } else {
          console.log('[IA] Caso 3-MPV: sem PLV adotado — o DVS é sobre o texto original da MPV.');
        }
      }
      // Dispositivo "apresentado ao PL" sem citar o texto original: presume-se o substitutivo mais recente —
      // o maior codteor entre SBT e PRLP. O PRLP só vale se o PDF dele TROUXER um substitutivo (título
      // "SUBSTITUTIVO AO PROJETO…"): o do PLP 299/2026 aprova o texto do Senado sem emendas e era lido como
      // substitutivo — "Art. 6º-F não encontrado" (23/11/2026). A lista da Câmara não decide: o PL 5229/2025 tem
      // substitutivo dentro do PRLP 4 sem "SBT" registrado; o PL 4822/2025 tem SBT 1 em arquivo à parte.
      // PRLP sem substitutivo próprio que aprova "na forma do substitutivo" de comissão → o último SBT.
      if (!ehMPV && !/original/i.test(descricao)) {
        const htmlSbt = await fetchCamara(`https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${prop.idCamara}`);
        if (htmlSbt) {
          const cod = href => { const m = (href || '').match(/codteor=(\d+)/i); return m ? parseInt(m[1], 10) : 0; };
          const links = Array.from(new DOMParser().parseFromString(htmlSbt, 'text/html').querySelectorAll('a[href*="codteor"]'))
            .map(a => a.getAttribute('href') || '').filter(h => /filename[=+%]*(SBT|PRLP)/i.test(h))
            .sort((a, b) => cod(b) - cod(a) || (/filename[=+%]*SBT/i.test(b) ? 1 : 0) - (/filename[=+%]*SBT/i.test(a) ? 1 : 0));
          const ehSbt = h => /filename[=+%]*SBT/i.test(h);
          let sbt = links[0] || null;
          if (sbt && !ehSbt(sbt)) {
            const q = await parecerTrazSubstitutivo(resolverUrlCamara(sbt));
            if (q && !q.proprio) {   // q nulo (PDF ilegível): fica o parecer, como antes
              const anterior = q.adota ? links.find(ehSbt) : null;
              console.log(`[IA] Caso 3: o parecer mais recente não traz substitutivo${anterior ? ' e aprova na forma de um — último SBT' : ' — vale o texto da proposição'}.`);
              sbt = anterior || null;
            }
          }
          if (sbt) {
            console.log('[IA] Caso 3: DVS de dispositivo sem citar o texto — último substitutivo:', resolverUrlCamara(sbt));
            const info = await buscarDocumento(resolverUrlCamara(sbt), { tipo: 'substitutivo', numArtigo, numInciso, numPar, referenciaLeg });
            if (info) return info;
          }
        }
      }
      console.log('[IA] Caso 3: DVS de dispositivo do PL original');
      // Matéria vinda do Senado (Câmara como revisora): o inteiro teor na Câmara é o texto APROVADO PELO SENADO —
      // no PLP 299/2026, o substitutivo do Senado —, e é ele que está em votação.
      const doSenado = /^\s*Senado\s+Federal/i.test(prop.autor || '');
      const infoBase = { tipo: 'pl_original', numArtigo, numInciso, numPar, referenciaLeg, ...(doSenado ? { textoDoSenado: true } : {}) };

      // O PDF do destaque NÃO traz o texto do dispositivo: só o pedido ("destaque do § 5º do art. 5º…") e, às
      // vezes, a justificação (PLP 299/2026: DTQ 1 com uma página de pedido, DTQ 2 com a justificação). Antes ele
      // era o documento lido, e a IA não achava o dispositivo. Agora o documento é o texto em votação (inteiro
      // teor) e o destaque vai junto, como texto auxiliar.
      let textoDestaque = '';
      const urlDestaque = d.urlLink || await urlPdfDoDestaque(d, prop);
      if (urlDestaque) {
        try { textoDestaque = String((await fetchTextoIntegra(urlDestaque)) || '').trim(); } catch (_) { textoDestaque = ''; }
      }
      const comDestaque = textoDestaque.length >= 100 ? { textoDestaque: textoDestaque.slice(0, 12000) } : {};

      let urlInteiroTeor = null;
      try {
        const respApi = await fetch(`${API_BASE}/proposicoes/${prop.idCamara}`);
        if (respApi.ok) urlInteiroTeor = (await respApi.json())?.dados?.urlInteiroTeor || null;
      } catch (e) {
        console.warn('[IA] Caso 3 — fetch da API falhou:', e);
      }
      if (!urlInteiroTeor) {
        // API fora do ar: o link do inteiro teor pelo webservice do portal
        try {
          const xml = await fetchCamara(`https://www.camara.leg.br/SitCamaraWS/Proposicoes.asmx/ObterProposicaoPorID?IdProp=${prop.idCamara}`);
          const m = String(xml || '').match(/<LinkInteiroTeor>\s*([^<\s]+)\s*</i);
          if (m) urlInteiroTeor = m[1].replace(/&amp;/g, '&').replace(/^http:/, 'https:');
        } catch (_) { /* segue sem */ }
      }
      if (urlInteiroTeor) {
        const info = await buscarDocumento(urlInteiroTeor, { ...infoBase, ...comDestaque });
        if (info) return info;
      }
      // sem o inteiro teor, fica o PDF do destaque (como antes) — melhor que nada, e a explicação avisa
      if (urlDestaque) {
        const info = await buscarDocumento(urlDestaque, infoBase);
        if (info) return info;
      }

      console.warn('[IA] Caso 3 falhou — documento não encontrado.');
      return null;
    }

    // ── CASO 2: Destaque de emenda específica → busca na página de emendas ──
    async function buscarNaPaginaEmendas(subst) {
      const url = `https://www.camara.leg.br/proposicoesWeb/prop_emendas?idProposicao=${prop.idCamara}&subst=${subst}`;
      const html = await fetchCamara(url);
      console.log('[IA] prop_emendas subst=' + subst + ':', html ? `${html.length} chars` : 'falhou');
      if (!html) return null;

      const doc = new DOMParser().parseFromString(html, 'text/html');
      const linkEls = Array.from(doc.querySelectorAll('a[href*="prop_mostrarintegra"], a[href*="codteor"]'));
      const links = linkEls.map(a => resolverUrlCamara(a.getAttribute('href'))).filter(Boolean);
      console.log('[IA] links subst=' + subst + ':', links.length, links);
      if (!links.length) return null;

      let alvo = null;
      if (numEmenda) {
        for (const row of doc.querySelectorAll('tr')) {
          if (new RegExp(`\\b0*${numEmenda}\\b(?![\\d/])`).test(row.textContent)) {
            const el = row.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
            if (el) { alvo = resolverUrlCamara(el.getAttribute('href')); break; }
          }
        }
        if (!alvo && links[numEmenda - 1]) alvo = links[numEmenda - 1];
      }
      if (!alvo && links.length === 1) alvo = links[0];
      if (!alvo) alvo = links[0];
      return alvo;
    }

    if (isEmendaEspecifica || !isDVSSubstitutivo) {
      // Medida Provisória: as emendas estão no Senado/Congresso, não na Câmara.
      // Vai lá primeiro; se não achar, DECLARA (no console) e ainda tenta a
      // página da Câmara — que, medida em 01/09/2026, vem vazia para MPV, mas
      // custa nada e não esconde um caso em que a Câmara passe a publicar.
      if (ehMPV) {
        console.log('[IA] Caso 2-MPV: emenda de Medida Provisória — buscando no acervo do Senado/Congresso');
        const infoSenado = await buscarEmendaMPVnoSenado(prop, numEmenda);
        if (infoSenado) return infoSenado;
        console.warn('[IA] Caso 2-MPV: Senado não resolveu; tentando a página da Câmara (normalmente vazia para MPV).');
      }
      const isSubemenda = /sub\s*emenda|subemenda/i.test(descricao);
      const ordemSubst  = isSubemenda ? [1, 0] : [0, 1];
      let linkAlvo = null;
      for (const subst of ordemSubst) {
        linkAlvo = await buscarNaPaginaEmendas(subst);
        if (linkAlvo) break;
      }

      if (linkAlvo) {
        console.log('[IA] Caso 2: buscando emenda em:', linkAlvo);
        const info = await buscarDocumento(linkAlvo, { tipo: 'emenda' });
        if (info) return info;
      }
    }

    console.warn('[IA] nenhum texto encontrado para a emenda.');
    return null;
  } catch (e) {
    console.warn('Erro ao buscar texto da emenda:', e);
    return null;
  }
}

// ── Entrada manual de texto/PDF para análise IA ──────────────────────

function toggleManualIA() {
  const area = document.getElementById('ia-manual-area');
  const btn  = document.getElementById('btn-toggle-manual');
  if (!area) return;
  const visivel = area.style.display !== 'none';
  area.style.display = visivel ? 'none' : 'block';
  if (btn) btn.textContent = visivel
    ? '✏️ Inserir texto ou PDF manualmente'
    : '✏️ Ocultar entrada manual';
}

function limparManualIA() {
  ['ia-manual-texto', 'ia-manual-pdf', 'ia-manual-pdf-pref', 'ia-manual-pdf-comp']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
  mostrarToast('Entrada manual limpa.', 'info');
}

/** Retorna a entrada manual do usuário como infoEmenda, ou null se vazia.
 *  - Destaque de Preferência: 2 PDFs (preferência + comparado)
 *  - Demais casos: PDF único OU texto colado (PDF tem prioridade) */
async function lerEntradaManual() {
  // Modo Destaque de Preferência: lê os 2 inputs específicos
  const pdfPref = document.getElementById('ia-manual-pdf-pref');
  const pdfComp = document.getElementById('ia-manual-pdf-comp');
  if (pdfPref || pdfComp) {
    let pdfPreferencia = null, pdfComparado = null;
    try {
      if (pdfPref?.files?.length > 0) {
        pdfPreferencia = await pdfPref.files[0].arrayBuffer();
        console.log('[IA][manual] PDF preferência:', pdfPref.files[0].name, pdfPreferencia.byteLength, 'bytes');
      }
      if (pdfComp?.files?.length > 0) {
        pdfComparado = await pdfComp.files[0].arrayBuffer();
        console.log('[IA][manual] PDF comparado:', pdfComp.files[0].name, pdfComparado.byteLength, 'bytes');
      }
    } catch (e) {
      console.warn('[IA][manual] erro ao ler PDFs de preferência:', e);
    }
    if (pdfPreferencia || pdfComparado) {
      return {
        tipo: 'destaque_preferencia',
        pdfPreferencia,
        pdfComparado,
        referenciaLeg: null,
      };
    }
    // Inputs existiam mas estavam vazios → cai pelo fluxo abaixo (que provavelmente
    // também retornará null porque os inputs antigos nem estão no DOM)
  }

  const pdfInput   = document.getElementById('ia-manual-pdf');
  const textoInput = document.getElementById('ia-manual-texto');

  // PDF anexado tem prioridade máxima
  if (pdfInput?.files?.length > 0) {
    const file = pdfInput.files[0];
    console.log('[IA][manual] PDF selecionado:', file.name, file.size, 'bytes');
    try {
      const pdfBuffer = await file.arrayBuffer();
      return { pdfBuffer, tipo: 'substitutivo', numArtigo: null, referenciaLeg: null };
    } catch (e) {
      console.warn('[IA][manual] erro ao ler PDF:', e);
    }
  }

  // Texto colado
  const texto = textoInput?.value?.trim();
  if (texto) {
    console.log('[IA][manual] texto colado:', texto.length, 'chars');
    return { textoCompleto: texto, tipo: 'emenda', numArtigo: null, referenciaLeg: null };
  }

  return null; // nenhuma entrada manual
}

/** Converte ArrayBuffer em string Base64 (em chunks para evitar stack overflow em PDFs grandes) */
function arrayBufferToBase64(buffer) {
  const bytes     = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32 KB
  const parts     = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

/** Chama o provedor de IA ativo e retorna {votoSim, votoNao, explicacao}.
 *  Normaliza infoEmenda em array de PDFs (0, 1 ou 2) e delega construção
 *  da request ao provedor. JSON.parse tolerante com fallback para texto puro. */
async function gerarAnalise({ prompt, infoEmenda, modelo, apiKey, provedorId = 'gemini' }) {
  const provedor = PROVEDORES[provedorId];
  if (!provedor) throw new Error(`Provedor desconhecido: ${provedorId}`);

  // Fallback: usuário trocou de provedor sem escolher modelo no select
  const modeloEfetivo = (modelo && modelo.trim()) || provedor.modelosFallback?.[0]?.id;
  if (!modeloEfetivo) throw new Error(`Nenhum modelo disponível para ${provedor.label}.`);

  const pdfs = [];
  if (infoEmenda?.tipo === 'destaque_preferencia') {
    if (infoEmenda.pdfPreferencia) pdfs.push({ buffer: infoEmenda.pdfPreferencia, mimeType: 'application/pdf' });
    if (infoEmenda.pdfComparado)   pdfs.push({ buffer: infoEmenda.pdfComparado,   mimeType: 'application/pdf' });
  } else if (infoEmenda?.pdfBuffer) {
    pdfs.push({ buffer: infoEmenda.pdfBuffer, mimeType: 'application/pdf' });
  }

  const { url, headers, body } = provedor.montarRequest({ prompt, pdfs, modelo: modeloEfetivo, apiKey });
  console.log(`[IA] request ${provedor.label}: ${pdfs.length} PDF(s) + ${prompt.length} chars de prompt`);

  const res  = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(provedor.extrairErro(json, res.status));

  const textoRaw = provedor.extrairTexto(json);
  if (!textoRaw) throw new Error('Resposta vazia da IA.');

  try {
    return JSON.parse(textoRaw);
  } catch (_) {
    // Fallback tolerante: extrai primeiro objeto JSON (útil para fences ```json)
    const match = textoRaw.match(/\{[\s\S]*\}/);
    if (match) {
      try { return JSON.parse(match[0]); } catch (_) {}
    }
    return { votoSim: '', votoNao: '', explicacao: textoRaw };
  }
}

/** O destaque (sessão, proposição e número) é o que está aberto no modal agora? */
function destaqueNoModal(sessId, chaveProp, numero) {
  return document.getElementById('modal-destaque')?.style.display !== 'none' && app.sessaoAtual?.id === sessId
    && app.proposicaoAtiva?.chave === chaveProp && String(app.destinqueAtivo?.numero) === String(numero);
}

/**
 * Guarda a análise que a IA devolveu (22/12/2026). A geração leva de segundos a minutos, e nesse meio-tempo a pessoa
 * pode ter aberto outro destaque, fechado o modal (a sincronização troca então os objetos da sessão) ou mudado de
 * sessão, e um colega pode ter gravado outros destaques. Por isso:
 *   - o resultado vai para o destaque EM QUE A GERAÇÃO COMEÇOU, achado de novo pela chave e pelo número;
 *   - os campos da tela só mudam se é esse o destaque aberto;
 *   - no Firebase vão só os campos gerados desse destaque, nunca a sessão inteira.
 * Devolve true se o Firebase confirmou a gravação.
 */
async function guardarAnaliseGerada(sessao, prop, d, gerado) {
  const mesma = app.sessaoAtual?.id === sessao.id;
  const atual = mesma ? app.sessaoAtual : sessao;
  const pAtual = atual.proposicoes.find(p => p && p.chave === prop.chave) || prop;
  const dAtual = (pAtual.destaques || []).find(x => x && String(x.numero) === String(d.numero)) || d;
  const aberto = destaqueNoModal(sessao.id, prop.chave, d.numero);
  for (const x of new Set([d, dAtual, ...(aberto ? [app.destinqueAtivo] : [])])) Object.assign(x, gerado);
  if (aberto) {
    for (const [campo, id] of [['votoSim', 'campo-voto-sim'], ['votoNao', 'campo-voto-nao'], ['explicacao', 'campo-explicacao']]) {
      const el = document.getElementById(id);
      if (el && campo in gerado) el.value = gerado[campo];
    }
  }
  _opsSessaoEmVoo++;   // a sincronização de 20 s espera a gravação
  try {
    await salvarSessaoLocal(atual);
    // o destaque gerado muda a cor (e a posição) do item na lista lateral na hora
    try { if (mesma) { renderizarProposicoesSidebar(); renderizarDestaques(); } } catch (_) {}
    // Uma falha de rede passageira não pode custar a análise: sem gravar, a próxima sincronização traria o destaque vazio.
    for (let tentativa = 1; ; tentativa++) {
      try { await fbSalvarDestaque(atual, pAtual, dAtual, Object.keys(gerado)); break; }
      catch (e) { if (tentativa >= 3) throw e; await new Promise(r => setTimeout(r, 1500 * tentativa)); }
    }
    atualizarStatusSync('ok');
    return true;
  } catch (e) {
    console.warn('Firebase indisponível:', e.message);
    atualizarStatusSync('offline');
    return false;
  } finally { _opsSessaoEmVoo--; }
}

async function gerarExplicacaoIA() {
  const d      = app.destinqueAtivo;
  const prop   = app.proposicaoAtiva;
  const sessao = app.sessaoAtual;
  if (!d || !prop || !sessao) return;

  const key = app.config.apiKey;
  if (!key) {
    mostrarToast('Configure a chave de API em ⚙ Configurações.', 'aviso');
    return;
  }

  const btn      = document.getElementById('btn-gerar-ia');
  const iconeIA  = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 17.93V18a1 1 0 0 0-2 0v1.93A8 8 0 0 1 4.07 13H6a1 1 0 0 0 0-2H4.07A8 8 0 0 1 11 4.07V6a1 1 0 0 0 2 0V4.07A8 8 0 0 1 19.93 11H18a1 1 0 0 0 0 2h1.93A8 8 0 0 1 13 19.93z"/></svg>`;

  if (btn) {
    btn.disabled  = true;
    btn.innerHTML = `<span class="loading-spinner"></span> Buscando texto da emenda...`;
  }

  try {
    // 1. Entrada manual tem prioridade absoluta
    const entradaManual = await lerEntradaManual();
    let infoEmenda;
    let propAnalise = prop;   // a proposição que a análise descreve (outra só no destaque cruzado)

    if (entradaManual) {
      infoEmenda = entradaManual;
      if (infoEmenda.tipo === 'destaque_preferencia') {
        const partes = [];
        if (infoEmenda.pdfPreferencia) partes.push(`preferência ${(infoEmenda.pdfPreferencia.byteLength / 1024).toFixed(0)} KB`);
        if (infoEmenda.pdfComparado)   partes.push(`comparado ${(infoEmenda.pdfComparado.byteLength / 1024).toFixed(0)} KB`);
        mostrarToast(`✓ PDFs de preferência (${partes.join(' + ')}) — enviando ao ${PROVEDORES[app.config.provedor]?.label || 'IA'}`, 'sucesso');
      } else if (infoEmenda.pdfBuffer) {
        mostrarToast(`✓ PDF manual (${(infoEmenda.pdfBuffer.byteLength / 1024).toFixed(0)} KB) — enviando ao ${PROVEDORES[app.config.provedor]?.label || 'IA'}`, 'sucesso');
      } else {
        mostrarToast(`✓ Texto manual (${(infoEmenda.textoCompleto || '').length} chars)`, 'sucesso');
      }
      console.log('[IA] usando entrada manual, tipo:', infoEmenda.tipo);
    } else {
      // 2. Busca automática. Antes, a rotina SEPARADA do destaque que cita outra proposição (destaques-cruzados.js,
      // 11/12/2026): devolve null para todo destaque comum, e aí a busca é a de sempre, sem nenhuma mudança.
      const cruzado = typeof destaqueCruzadoBuscar === 'function'
        ? await destaqueCruzadoBuscar(d, prop).catch(e => { console.warn('[cruzado] falhou:', e); return null; })
        : null;
      if (cruzado) { infoEmenda = cruzado.infoEmenda; propAnalise = cruzado.prop; }
      else infoEmenda = await buscarTextoEmenda(d, prop);
      if (infoEmenda?.textoCompleto) {
        mostrarToast(`✓ Texto extraído (${infoEmenda.textoCompleto.length} chars, tipo: ${infoEmenda.tipo})`, 'sucesso');
        console.log('[IA] TEXTO ENVIADO À IA (primeiros 600):\n', infoEmenda.textoCompleto.slice(0, 600));
      } else if (infoEmenda?.pdfBuffer) {
        mostrarToast(`✓ PDF capturado (${(infoEmenda.pdfBuffer.byteLength / 1024).toFixed(0)} KB) — enviando ao ${PROVEDORES[app.config.provedor]?.label || 'IA'}`, 'sucesso');
        console.log('[IA] PDF inline_data pronto:', infoEmenda.pdfBuffer.byteLength, 'bytes | referência:', infoEmenda.referenciaLeg);
      } else if (infoEmenda?.tipo === 'destaque_preferencia_manual') {
        mostrarToast('⚠ Destaque de Preferência: anexe os 2 PDFs (preferência + comparado) na entrada manual.', 'aviso');
        if (btn) {
          btn.disabled  = false;
          btn.innerHTML = `${iconeIA} Gerar Análise`;
        }
        return;
      } else {
        mostrarToast('⚠ Sem texto da emenda — IA usará conhecimento geral', 'aviso');
      }
    }

    if (btn) btn.innerHTML = `<span class="loading-spinner"></span> Gerando análise...`;

    const prompt    = montarPrompt(d, propAnalise, infoEmenda);
    const resultado = await gerarAnalise({
      prompt,
      infoEmenda,
      modelo:     app.config.modelo,
      apiKey:     key,
      provedorId: app.config.provedor || 'gemini',
    });

    // Converte bullets em lista formatada com "• "
    function formatarExplicacao(texto) {
      if (!texto) return '';

      // Caso 1: separador explícito por pipe "|" → une em parágrafo
      if (texto.includes('|')) {
        const frases = texto.split('|')
          .map(s => s.trim().replace(/^[•\-\*]\s*/, '').replace(/\.\s*$/, ''))
          .filter(Boolean);
        return frases.join('. ') + '.';
      }

      // Caso 2: bullets implícitos separados por ".,Verbo"
      if (/\.,\s*[A-Z]/.test(texto)) {
        const frases = texto.split(/\.,\s*(?=[A-Z])/)
          .map(s => s.trim())
          .filter(Boolean);
        return frases.join('. ') + '.';
      }

      // Caso 3: múltiplas linhas → une em parágrafo
      const linhas = texto.split(/\n+/).map(s => s.trim().replace(/^[•\-\*]\s*/, '')).filter(Boolean);
      if (linhas.length > 1) {
        return linhas.join(' ');
      }

      return texto;
    }

    // Vai para o destaque em que a geração começou, mesmo que outro esteja aberto agora (guardarAnaliseGerada)
    const gerado = {
      ...(resultado.votoSim ? { votoSim: resultado.votoSim } : {}),
      ...(resultado.votoNao ? { votoNao: resultado.votoNao } : {}),
      ...(resultado.explicacao ? { explicacao: formatarExplicacao(resultado.explicacao) } : {}),
      ...(propAnalise !== prop && d.analisadoSobre ? { analisadoSobre: d.analisadoSobre } : {}),
    };
    const salvou = await guardarAnaliseGerada(sessao, prop, d, gerado);
    const qual = destaqueNoModal(sessao.id, prop.chave, d.numero) ? '' : ` (${d.numero} do ${prop.chave})`;
    if (salvou) mostrarToast(`Análise gerada com sucesso!${qual}`, 'sucesso');
    else mostrarToast(`Análise gerada${qual}, mas salva só neste computador: o Firebase não respondeu. Abra o destaque e clique em Salvar.`, 'aviso');

  } catch (err) {
    console.error('Erro IA:', err);
    mostrarToast(`Erro ao gerar: ${err.message}`, 'erro');
  } finally {
    if (btn) {
      btn.disabled  = false;
      btn.innerHTML = `${iconeIA} Gerar Análise`;
    }
  }
}

function montarPrompt(d, prop, infoEmenda) {
  const instrucaoExplicacao = {
    resumo: `2 frases no máximo. Diga o que muda na prática: o que a lei passa a proibir, autorizar ou exigir. Sem processo legislativo, sem contexto introdutório.`,

    completo: `3 frases no máximo cobrindo as alterações materiais principais. Para cada mudança: o que o texto passa a dizer e quem é afetado. Sem introduções nem linguagem processual.`,

    argumentos: `2 frases descrevendo a mudança, seguidas de "Favorável: [argumento curto]" e "Contrário: [argumento curto]". Total máximo: 4 linhas.`,
  }[app.config.profundidade] || `2 frases diretas sobre o que muda na prática, sem linguagem processual.`;

  // ── Determina o modo de operação ─────────────────────────────────────
  const temTexto         = !!(infoEmenda?.textoCompleto);
  const temPDFInline     = !!(infoEmenda?.pdfBuffer);          // PDF único inline
  const isPreferencia    = infoEmenda?.tipo === 'destaque_preferencia';
  const temPDFPreferencia = !!(infoEmenda?.pdfPreferencia);
  const temPDFComparado   = !!(infoEmenda?.pdfComparado);
  const tem2PDFs         = isPreferencia && (temPDFPreferencia || temPDFComparado);
  // Referência legislativa: "Artigo 20", "Capítulo VIII", "Título III", etc.
  const referenciaLeg = infoEmenda?.referenciaLeg || (infoEmenda?.numArtigo ? `Artigo ${infoEmenda.numArtigo}` : null);

  // Nome amigável do tipo de documento (independente de ser PDF ou texto)
  // Emenda de MPV vem do Senado com número e autoria resolvidos — vão no
  // rótulo, para a análise saber de QUEM é a emenda (inclusive se é do
  // Podemos) sem precisar adivinhar pelo PDF.
  const autoriaDoc = infoEmenda?.emendaSenado
    // emenda do Senado ao PLV (a MPV voltou do Senado): o rótulo diz o que está em votação
    ? ` DO SENADO FEDERAL AO ${infoEmenda.plvRotulo || 'PLV'} (${infoEmenda.emsRotulo}) — a MPV voltou do Senado e a Câmara vota agora só esta(s) emenda(s): aprová-la(s) retira ou altera o que ela(s) dispõe(m) no PLV aprovado pela Câmara; rejeitá-la(s) mantém o texto da Câmara`
    : infoEmenda?.autorEmenda
    ? ` Nº ${infoEmenda.numeroEmenda} — autoria: ${infoEmenda.autorEmenda}${infoEmenda.partidoEmenda ? ` (${infoEmenda.partidoEmenda})` : ''}${infoEmenda.fonte ? ` — fonte: ${infoEmenda.fonte}` : ''}${infoEmenda.ambiguidade ? ` — ATENÇÃO: ${infoEmenda.ambiguidade}` : ''}`
    : infoEmenda?.plv
      // PLV de MPV: o rótulo diz QUAL texto está sendo lido e, se a escolha
      // foi por inferência (destaque sem citar o texto), diz isso também.
      ? ` (${infoEmenda.plv} — Projeto de Lei de Conversão adotado pela Comissão Mista; fonte: ${infoEmenda.fonte || 'Câmara'}${infoEmenda.assumidoPLV ? '; o destaque não nomeia o texto — assumido que é sobre o PLV, por ser o texto em votação' : ''})`
      : '';
  const tipoDoc = (infoEmenda?.tipo === 'emenda'      ? 'EMENDA'
               : infoEmenda?.tipo === 'substitutivo' ? 'SUBSTITUTIVO'
               : infoEmenda?.tipo === 'pl_original'  ? (infoEmenda.textoDoSenado ? 'TEXTO APROVADO PELO SENADO FEDERAL (o texto em votação na Câmara, Casa revisora)' : 'PROJETO DE LEI ORIGINAL')
               : isPreferencia                       ? 'DESTAQUE DE PREFERÊNCIA'
               : 'DOCUMENTO') + autoriaDoc;

  const blocoFonte = temTexto ? `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
DOCUMENTO FONTE — TEXTO DO ${tipoDoc}
Leia atentamente antes de responder. Sua análise deve ser baseada EXCLUSIVAMENTE neste texto.
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${infoEmenda.textoCompleto}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
FIM DO DOCUMENTO FONTE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
` : '';

  // Texto do próprio destaque (pedido e justificação do autor), quando o documento principal é o texto em votação.
  const blocoDestaque = infoEmenda?.textoDestaque ? `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TEXTO DO PRÓPRIO DESTAQUE — pedido e justificação do autor (NÃO é o texto do dispositivo; use para saber o que se pede e por quê)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${infoEmenda.textoDestaque}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
` : '';

  // ── Instrução de base para a tarefa ──────────────────────────────────
  const instrucaoBase = tem2PDFs
    ? `com base EXCLUSIVAMENTE nos PDFs anexados — NÃO use conhecimento prévio, treinamento ou informações externas`
    : temPDFInline
      ? `com base EXCLUSIVAMENTE no PDF do ${tipoDoc} fornecido nesta mensagem — NÃO use conhecimento prévio, treinamento ou informações externas ao PDF`
      : temTexto
        ? 'EXCLUSIVAMENTE no documento fonte acima — NÃO use conhecimento prévio, treinamento ou informações externas ao texto fornecido'
        : 'no seu conhecimento sobre este projeto';

  // ── Aviso de PDF inline (aparece antes da tarefa) ────────────────────
  const avisPDF = tem2PDFs ? `
DESTAQUE DE PREFERÊNCIA — comparação entre dois textos.
${temPDFPreferencia ? '1) PDF nº 1 (anexado primeiro) — TEXTO QUE RECEBE A PREFERÊNCIA no destaque. É o texto cuja redação se quer prevalecer.\n' : ''}${temPDFComparado ? '2) PDF nº 2 (anexado em seguida) — TEXTO A SER COMPARADO com o do destaque. É a redação que seria substituída/preterida caso a preferência seja aprovada.\n' : ''}Leia integralmente os PDFs antes de responder e identifique as diferenças entre as duas redações${referenciaLeg ? ` do ${referenciaLeg.toUpperCase()}` : ''}.
` : temPDFInline ? `
O arquivo PDF anexado a esta mensagem é o texto integral do ${tipoDoc} referenciado no destaque. Leia o PDF integralmente antes de responder.
` : '';

  // ── Regra crítica da explicação ──────────────────────────────────────
  const fonteRef     = tem2PDFs ? 'PDFs anexados' : temPDFInline ? 'PDF anexado' : 'documento fonte acima';
  const temFonte     = temTexto || temPDFInline || tem2PDFs;
  const isPLOriginal = infoEmenda?.tipo === 'pl_original';
  const isSubstitutivo = infoEmenda?.tipo === 'substitutivo';
  const isEmenda     = infoEmenda?.tipo === 'emenda';
  const eSupressivo  = isPLOriginal && /supress|suprim/i.test(d.descricao || '');
  const regraExplicacao = !temFonte
    ? `
REGRA CRÍTICA — SEM DOCUMENTO FONTE:
→ Nenhum documento foi anexado/extraído para este destaque.
→ Se a descrição menciona um dispositivo específico (artigo/inciso/§/capítulo) e você NÃO tem certeza absoluta do conteúdo desse dispositivo no projeto original, retorne em "explicacao": "⚠ Texto do dispositivo não disponível. Cole o texto manualmente para análise precisa."
→ É preferível admitir falta de informação a alucinar dispositivos inexistentes.
→ NÃO invente conteúdo normativo, números de artigos, incisos ou parágrafos.`
    : tem2PDFs
    ? `
REGRA CRÍTICA PARA A EXPLICAÇÃO (Destaque de Preferência — comparação entre dois textos):
→ Você recebeu DOIS PDFs. O PDF nº 1 é o TEXTO QUE RECEBE A PREFERÊNCIA (redação que se quer prevalecer). O PDF nº 2 é o TEXTO A SER COMPARADO (redação que seria substituída/preterida).
${referenciaLeg ? `→ Localize EXATAMENTE o ${referenciaLeg.toUpperCase()} em AMBOS os PDFs.\n` : '→ Localize o(s) dispositivo(s) destacado(s) em AMBOS os PDFs.\n'}→ Sua "explicacao" deve: (a) descrever o conteúdo normativo concreto do texto que recebe a preferência (PDF nº 1) — o que determina/autoriza/proíbe, quem é afetado, condições e exceções; (b) apontar as DIFERENÇAS em relação ao texto comparado (PDF nº 2) — o que muda, o que se acrescenta, o que se suprime; (c) usar verbos normativos como "estabelece", "determina", "autoriza", "proíbe", "veda", "exige".
${temPDFPreferencia && temPDFComparado ? '' : temPDFPreferencia
  ? '→ Apenas o PDF nº 1 (que recebe preferência) foi anexado. Descreva apenas o conteúdo desse texto; informe na própria explicação que o PDF comparativo não foi anexado.\n'
  : '→ Apenas o PDF nº 2 (a comparar) foi anexado. Descreva apenas o conteúdo desse texto; informe na própria explicação que o PDF da preferência não foi anexado.\n'}→ Se NÃO conseguir localizar o dispositivo nos PDFs anexados, retorne em "explicacao": "⚠ Dispositivo não localizado nos PDFs anexados. Verifique se os arquivos corretos foram enviados."
→ NÃO invente, NÃO infira, NÃO use conhecimento externo aos PDFs anexados.`
    : isPLOriginal && referenciaLeg
    ? `
REGRA CRÍTICA PARA A EXPLICAÇÃO (DVS de dispositivo do ${infoEmenda.textoDoSenado ? 'texto aprovado pelo Senado' : 'PL original'}):
→ Este destaque trata especificamente do ${referenciaLeg.toUpperCase()} do ${infoEmenda.textoDoSenado ? 'texto aprovado pelo Senado Federal, que é o texto em votação na Câmara (não há substitutivo da Câmara: nos campos de voto, escreva "texto do Senado", nunca "substitutivo do relator")' : 'projeto original'}.
→ Localize EXATAMENTE o ${referenciaLeg.toUpperCase()} no ${fonteRef}.
→ Descreva o conteúdo normativo concreto desse dispositivo: o que determina/autoriza/proíbe/regula, quem é afetado, quais condições e exceções existem.
→ Use verbos normativos: "estabelece", "determina", "autoriza", "proíbe", "veda", "exige".
${eSupressivo ? '→ O destaque é SUPRESSIVO: descreva o conteúdo atual do dispositivo, deixando claro que o destaque propõe REMOVÊ-LO do projeto.\n' : ''}→ Se NÃO conseguir localizar o ${referenciaLeg.toUpperCase()} no ${fonteRef}, retorne em "explicacao": "⚠ Dispositivo ${referenciaLeg} não localizado no texto do PL. Cole o texto manualmente para análise precisa."
→ NÃO invente, NÃO infira, NÃO use conhecimento externo ao ${fonteRef}.`
    : isSubstitutivo && referenciaLeg
    ? `
REGRA CRÍTICA PARA A EXPLICAÇÃO:
→ ATENÇÃO: o ${fonteRef} pode conter o PARECER DO RELATOR (texto narrativo, análise, justificativa) seguido do SUBSTITUTIVO (texto normativo do projeto). Ignore integralmente a parte narrativa do parecer e analise APENAS o texto do substitutivo. O substitutivo geralmente começa após um cabeçalho como "SUBSTITUTIVO", "SUBSTITUTIVO AO PROJETO DE LEI" ou "PROJETO DE LEI Nº .../...".
→ Localize o ${referenciaLeg.toUpperCase()} dentro do texto do substitutivo (não nas considerações do relator).
→ Descreva EXATAMENTE o que esse trecho diz: quem é afetado, o que é autorizado/proibido/determinado, quais condições e exceções existem.
→ Cada frase deve descrever um aspecto concreto do conteúdo normativo desse trecho.
→ Se o ${referenciaLeg.toUpperCase()} aparecer apenas no parecer (citado pelo relator) mas NÃO existir no texto do substitutivo, retorne em "explicacao": "⚠ ${referenciaLeg.toUpperCase()} não encontrado no texto do substitutivo. Cole o texto manualmente para análise precisa."
→ NÃO invente, NÃO infira, NÃO use conhecimento externo ao ${fonteRef}.`
    : isEmenda
    ? `
REGRA CRÍTICA PARA A EXPLICAÇÃO:
→ PRIORIDADE 1 — Se o documento contiver uma seção "JUSTIFICATIVA" (ou "Justificação"): baseie a explicação PRINCIPALMENTE nessa seção, pois ela articula diretamente os objetivos e efeitos práticos da emenda
→ PRIORIDADE 2 — Se não houver seção de justificativa: analise o DISPOSITIVO (corpo normativo) e descreva o que o texto da lei PASSA A DIZER ou DEIXA DE DIZER — novas proibições, direitos, obrigações, supressões
→ Mencione artigos/incisos afetados quando relevante e use verbos normativos: "proíbe", "determina", "veda", "amplia", "suprime", "restringe"
→ NÃO invente, NÃO infira, NÃO use conhecimento externo ao ${fonteRef}`
    : `
REGRA CRÍTICA PARA A EXPLICAÇÃO:
→ Cite APENAS o que está ESCRITO no ${fonteRef}
→ Para cada alteração, identifique o artigo/inciso e descreva o que o texto PASSOU A DIZER
→ Use verbos concretos: "passa a proibir", "determina que", "veda", "amplia", "suprime", "restringe"
→ NÃO invente, NÃO infira, NÃO use conhecimento externo ao ${fonteRef}`;

  return `Você é um assessor legislativo da Câmara dos Deputados do Brasil. Seja direto e objetivo — o deputado precisa entender o essencial em segundos.
${blocoFonte}${avisPDF}${blocoDestaque}
TAREFA: Analise o destaque abaixo ${instrucaoBase}.

DESTAQUE A ANALISAR:
- Proposição: ${prop.chave} — ${prop.ementa || ''}
- Destaque: ${d.numero} | Autoria: ${d.autoria}
- Descrição: ${d.descricao || ''}
- Tipo regimental: ${d.tipo || 'não informado'}

INSTRUÇÕES PARA CADA CAMPO DO JSON:

"votoSim": [máx. 15 palavras] Efeito prático de votar SIM. Em DVS: SIM = rejeita o destaque, mantém ${infoEmenda?.textoDoSenado ? 'o dispositivo no texto aprovado pelo Senado' : 'o texto do relator/substitutivo'}.

"votoNao": [máx. 15 palavras] Efeito prático de votar NÃO. Em DVS: NÃO = aprova o destaque (suprime/altera o dispositivo destacado).

"explicacao": ${instrucaoExplicacao}
${regraExplicacao}

PROIBIDO em qualquer campo:
- "a aprovação do destaque implica...", "o destaque visa...", "caso aprovado..."
- Qualquer linguagem sobre processo legislativo
- Afirmações que não têm base no documento fonte

Responda APENAS com JSON válido, sem markdown:
{"votoSim": "...", "votoNao": "...", "explicacao": "..."}`;
}

// ---------- EXPORTAÇÃO WHATSAPP ----------
/**
 * A mensagem do destaque para o WhatsApp (formato pedido pela Liderança em 10/12/2026): "VOTAÇÃO NOMINAL" sem os dois-pontos,
 * uma linha em branco e o cabeçalho do destaque em negrito. O WhatsApp só aplica o negrito se não houver espaço colado ao
 * asterisco e se o trecho ficar numa linha só: por isso o cabeçalho é aparado e tem as quebras de linha trocadas por espaço.
 */
function textoZapDestaque(d) {
  const cabecalho = [d.numero, d.autoria, d.descricao].map(x => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' - ');
  return [
    `*VOTAÇÃO NOMINAL*`,
    ``,
    cabecalho ? `*${cabecalho}*` : '',
    ``,
    d.explicacao ? d.explicacao : `_(explicação não preenchida)_`,
    ``,
    `*Orientação:* ${d.orientacao || ''}`,
  ].join('\n');
}

async function exportarWhatsapp() {
  const d    = app.destinqueAtivo;
  const prop = app.proposicaoAtiva;
  if (!d || !prop) return;

  const texto = textoZapDestaque(d);

  try {
    await navigator.clipboard.writeText(texto);
    mostrarToast('Texto copiado! Cole direto no WhatsApp.', 'sucesso');
  } catch (err) {
    // Fallback: exibe em alert para copiar manualmente
    prompt('Copie o texto abaixo e cole no WhatsApp:', texto);
  }
}

// ---------- EXPORTAÇÃO DOCX ----------
async function exportarDocx() {
  const d    = app.destinqueAtivo;
  const prop = app.proposicaoAtiva;
  if (!d || !prop) return;

  const btn = document.getElementById('btn-exportar-docx');
  btn.disabled  = true;
  btn.innerHTML = `<span class="loading-spinner"></span> Gerando...`;

  try {
    const {
      Document, Paragraph, TextRun, Table, TableRow, TableCell,
      AlignmentType, WidthType, BorderStyle, ShadingType, Packer
    } = docx;

    const corAzul          = '1a3f6f';
    const corVerde         = '00A859';
    const corVerdeClaro    = 'd1fae5';
    const corVermelhoClaro = 'fee2e2';
    const corCinza         = 'f5f6fa';

    const semBorda = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const bordas   = { top: semBorda, bottom: semBorda, left: semBorda, right: semBorda };
    const margem   = { top: 120, bottom: 120, left: 140, right: 140 };

    const documento = new Document({
      sections: [{
        children: [
          new Paragraph({
            children: [new TextRun({ text: 'Em apreciação no momento:', bold: true, size: 28 })],
            spacing: { after: 200 },
          }),

          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              // Cabeçalho azul
              new TableRow({ children: [
                new TableCell({
                  columnSpan: 2,
                  borders: bordas,
                  shading: { type: ShadingType.CLEAR, fill: corAzul },
                  margins: margem,
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [new TextRun({ text: `${prop.chave} – ${prop.ementa || ''}`, bold: true, color: 'FFFFFF', size: 22 })],
                    }),
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      spacing: { before: 60 },
                      children: [new TextRun({ text: `${d.numero} – ${d.autoria}`, bold: true, color: 'FFFFFF', size: 20 })],
                    }),
                  ],
                }),
              ]}),

              // Descrição
              new TableRow({ children: [
                new TableCell({
                  columnSpan: 2,
                  borders: bordas,
                  shading: { type: ShadingType.CLEAR, fill: 'FFFFFF' },
                  margins: margem,
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [new TextRun({ text: d.descricao || '', size: 20, italics: true })],
                    }),
                    d.tipo ? new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [new TextRun({ text: `Tipo regimental: ${d.tipo}`, size: 18, color: '6b7280' })],
                    }) : new Paragraph({ children: [] }),
                  ],
                }),
              ]}),

              // Voto SIM | Voto NÃO
              new TableRow({ children: [
                new TableCell({
                  borders: { ...bordas, right: { style: BorderStyle.SINGLE, size: 4, color: corVerde } },
                  shading: { type: ShadingType.CLEAR, fill: corVerdeClaro },
                  margins: margem,
                  children: [
                    new Paragraph({ children: [new TextRun({ text: 'Voto SIM:', bold: true, size: 20, color: '065f46' })] }),
                    new Paragraph({ spacing: { before: 60 }, children: [new TextRun({
                      text: d.votoSim || '(a ser preenchido)',
                      size: 18,
                      italics: !d.votoSim,
                      color: d.votoSim ? '065f46' : '6b7280',
                    })] }),
                    new Paragraph({ children: [new TextRun({ text: '' })], spacing: { after: 120 } }),
                  ],
                }),
                new TableCell({
                  borders: bordas,
                  shading: { type: ShadingType.CLEAR, fill: corVermelhoClaro },
                  margins: margem,
                  children: [
                    new Paragraph({ children: [new TextRun({ text: 'Voto NÃO:', bold: true, size: 20, color: '991b1b' })] }),
                    new Paragraph({ spacing: { before: 60 }, children: [new TextRun({
                      text: d.votoNao || '(a ser preenchido)',
                      size: 18,
                      italics: !d.votoNao,
                      color: d.votoNao ? '991b1b' : '6b7280',
                    })] }),
                    new Paragraph({ children: [new TextRun({ text: '' })], spacing: { after: 120 } }),
                  ],
                }),
              ]}),

              // Explicação
              new TableRow({ children: [
                new TableCell({
                  columnSpan: 2,
                  borders: bordas,
                  shading: { type: ShadingType.CLEAR, fill: corCinza },
                  margins: margem,
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: [new TextRun({ text: 'EXPLICAÇÃO', bold: true, size: 20, color: '6b7280' })],
                      spacing: { after: 80 },
                    }),
                    new Paragraph({
                      children: [new TextRun({
                        text: d.explicacao || '[Campo reservado para integração com IA]',
                        size: 18,
                        italics: !d.explicacao,
                        color: d.explicacao ? '1f2937' : 'aaaaaa',
                      })],
                    }),
                    new Paragraph({ children: [new TextRun({ text: '' })], spacing: { after: 200 } }),
                  ],
                }),
              ]}),

              // Orientação
              new TableRow({ children: [
                new TableCell({
                  columnSpan: 2,
                  borders: bordas,
                  shading: { type: ShadingType.CLEAR, fill: 'fffbeb' },
                  margins: margem,
                  children: [
                    new Paragraph({
                      children: [
                        new TextRun({ text: 'Orientação: ', bold: true, size: 22, color: '92400e' }),
                        new TextRun({ text: d.orientacao || '', bold: true, size: 22, color: '1f2937' }),
                      ],
                    }),
                  ],
                }),
              ]}),
            ],
          }),

          new Paragraph({
            spacing: { before: 200 },
            children: [new TextRun({
              text: `Gerado em: ${new Date().toLocaleString('pt-BR')} | Liderança do Podemos – Câmara dos Deputados`,
              size: 16, color: 'aaaaaa', italics: true,
            })],
          }),
        ],
      }],
    });

    const blob     = await Packer.toBlob(documento);
    const url      = URL.createObjectURL(blob);
    const link     = document.createElement('a');
    link.href      = url;
    link.download  = `Destaque_${d.numero.replace(/\s/g,'_')}_${prop.chave.replace(/[\s/]/g,'_')}.docx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    mostrarToast('Word exportado com sucesso!', 'sucesso');

  } catch (err) {
    console.error('Erro ao exportar DOCX:', err);
    mostrarToast('Erro ao gerar o Word. Veja o console (F12).', 'erro');
  } finally {
    btn.disabled  = false;
    btn.innerHTML = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
        <polyline points="7 10 12 15 17 10"/>
        <line x1="12" y1="15" x2="12" y2="3"/>
      </svg> Exportar Word`;
  }
}

// ---------- FILTROS ----------
function filtrarDestaques(filtro, el) {
  app.filtroAtual = filtro;
  document.querySelectorAll('.filtro-tab').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  renderizarDestaques();
}

// ============================================================
//  FIREBASE REALTIME DATABASE — REST API
// ============================================================

/** Salva uma sessão no Firebase */
async function fbSalvar(sessao) {
  const res = await fetch(`${FIREBASE_URL}/sessoes/${sessao.id}.json`, {
    method:  'PUT',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(sessao),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

/** Posições de uma lista do Firebase, que chega como array ou como objeto {"0":…}. */
function fbEntradas(lista) {
  if (!lista) return [];
  return Array.isArray(lista) ? lista.map((v, i) => [String(i), v]) : Object.entries(lista);
}

/** Próxima posição livre de uma lista do Firebase — acrescentar sem sobrescrever. */
function fbProximaPosicao(lista) {
  const ns = fbEntradas(lista).map(([k]) => Number(k)).filter(Number.isInteger);
  return ns.length ? Math.max(...ns) + 1 : 0;
}

/** Grava no Firebase APENAS os campos editáveis de um destaque (PATCH granular).
 *  Um PUT da sessão inteira aqui seria last-write-wins: dois usuários editando
 *  destaques diferentes ao mesmo tempo sobrescreveriam o trabalho um do outro.
 *
 *  A posição é procurada NA VERSÃO DO SERVIDOR, pela chave da proposição e pelo
 *  número do destaque — não pela posição na cópia local. Pela cópia local, se a
 *  lista tivesse mudado no servidor (outro analista atualizou os destaques), o
 *  texto ia parar no destaque errado; e quando a cópia local não achava o
 *  objeto, o código regravava a SESSÃO INTEIRA, que é o last-write-wins de que
 *  este PATCH existe para fugir. Agora, o que não existe no servidor é
 *  ACRESCENTADO no fim da lista, sem tocar em nada do que já está lá. */
async function fbSalvarDestaque(sessao, prop, d, nomes = ['votoSim', 'votoNao', 'explicacao', 'orientacao']) {
  const base = `${FIREBASE_URL}/sessoes/${sessao.id}`;
  // `nomes`: a análise da IA grava só o que gerou (a orientação que um colega escreveu nesse meio-tempo fica)
  const campos = Object.fromEntries(nomes.map(n => [n, d[n] || '']));
  const gravar = async (caminho, corpo, metodo = 'PATCH') => {
    const r = await fetch(`${base}/${caminho}.json`, {
      method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    });
    if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
  };

  const rs = await fetch(`${base}.json?shallow=true`);
  if (!rs.ok) throw new Error(`Firebase HTTP ${rs.status}`);
  // Sessão que ainda não existe no servidor: não há trabalho de ninguém a
  // sobrescrever, e gravá-la inteira é o único jeito de o destaque chegar lá.
  if (!(await rs.json())) return fbSalvar(sessao);

  const rp = await fetch(`${base}/proposicoes.json`);
  if (!rp.ok) throw new Error(`Firebase HTTP ${rp.status}`);
  const remotas = await rp.json();
  const pe = fbEntradas(remotas).find(([, p]) => p && p.chave === prop.chave);
  if (!pe) {
    // A proposição não está no servidor: entra no fim da lista, inteira.
    return gravar(`proposicoes/${fbProximaPosicao(remotas)}`, prop, 'PUT');
  }
  const [pKey, pRemota] = pe;
  const de = fbEntradas(pRemota.destaques).find(([, x]) => x && String(x.numero) === String(d.numero));
  if (!de) {
    // O destaque não está no servidor: entra no fim da lista de destaques dela.
    return gravar(`proposicoes/${pKey}/destaques/${fbProximaPosicao(pRemota.destaques)}`, d, 'PUT');
  }
  await gravar(`proposicoes/${pKey}/destaques/${de[0]}`, campos);
}

/** Salva localmente + PATCH granular do destaque no Firebase. */
async function salvarDestaque(sessao, prop, d) {
  // a cor e a posição do item na lista lateral acompanham o destaque feito (explicação e votos Sim/Não)
  try { if (sessao === app.sessaoAtual) renderizarProposicoesSidebar(); } catch (_) {}
  await salvarSessaoLocal(sessao);
  try {
    await fbSalvarDestaque(sessao, prop, d);
    atualizarStatusSync('ok');
  } catch (e) {
    console.warn('Firebase indisponível:', e.message);
    atualizarStatusSync('offline');
    throw e;
  }
}

/** Carrega todas as sessões do Firebase */
async function fbCarregarTodas() {
  const res = await fetch(`${FIREBASE_URL}/sessoes.json`);
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  const data = await res.json();
  return data ? Object.values(data).map(normalizarSessao) : [];
}

/** Carrega uma sessão específica do Firebase */
async function fbCarregarUma(id) {
  const res = await fetch(`${FIREBASE_URL}/sessoes/${id}.json`);
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  const data = await res.json();
  return data ? normalizarSessao(data) : null;
}

/**
 * Firebase apaga arrays vazios ao salvar (converte [] para null).
 * Esta função garante que todos os campos críticos sejam arrays válidos
 * independentemente do que vier do Firebase.
 */
function normalizarSessao(sessao) {
  if (!sessao) return sessao;
  if (!Array.isArray(sessao.proposicoes)) sessao.proposicoes = [];
  sessao.proposicoes = sessao.proposicoes.map(prop => {
    if (!prop) return prop;
    if (!Array.isArray(prop.destaques)) prop.destaques = [];
    // Re-avalia 'ativo' com base na situação para corrigir dados em cache.
    // Destaque preservado que não foi localizado no último scraping
    // (naoLocalizado) permanece inativo até reaparecer na página.
    prop.destaques = prop.destaques.map(d => {
      if (!d) return d;
      const sNorm = (d.situacao || '').toLowerCase();
      d.ativo = !d.naoLocalizado && !SITUACOES_INATIVAS.some(s => sNorm.includes(s));
      return d;
    });
    return prop;
  });
  return sessao;
}

// ============================================================
//  EXCLUSÃO DE SESSÃO
// ============================================================

/** Abre o modal de confirmação de exclusão */
function abrirModalApagarSessao(id, titulo) {
  app.sessaoParaApagar = id;
  const nomeEl = document.getElementById('apagar-sessao-nome');
  if (nomeEl) nomeEl.textContent = `"${titulo || 'Sessão sem título'}"`;
  document.getElementById('modal-apagar-sessao').style.display = 'flex';
}

/** Apaga uma sessão do Firebase via HTTP DELETE */
async function fbApagar(id) {
  const res = await fetch(`${FIREBASE_URL}/sessoes/${id}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase DELETE HTTP ${res.status}`);
}

/** Remove uma sessão do cache local (chrome.storage.local) */
async function apagarSessaoLocal(id) {
  return new Promise(resolve => {
    chrome.storage.local.get('sessoes', data => {
      const sessoes = data.sessoes || {};
      delete sessoes[id];
      chrome.storage.local.set({ sessoes }, resolve);
    });
  });
}

/**
 * Apaga sessão do Firebase + cache local, reseta a UI se for a sessão ativa,
 * e atualiza o histórico.
 */
async function apagarSessao(id) {
  const btn = document.getElementById('btn-confirmar-apagar');
  if (btn) { btn.disabled = true; btn.textContent = 'Apagando...'; }

  try {
    // Tenta remover do Firebase (pode falhar offline)
    try {
      await fbApagar(id);
    } catch (e) {
      console.warn('Firebase indisponível ao apagar; removendo apenas localmente:', e.message);
    }

    // Remove sempre do cache local
    await apagarSessaoLocal(id);

    // Se a sessão apagada era a ativa, volta para o estado vazio
    if (app.sessaoAtual?.id === id) {
      app.sessaoAtual     = null;
      app.proposicaoAtiva = null;
      pararSyncAutomatico();

      const syncBar = document.getElementById('sync-bar');
      if (syncBar) syncBar.style.display = 'none';

      const sessaoInfo = document.getElementById('sessao-info');
      if (sessaoInfo) {
        sessaoInfo.textContent = 'Nenhuma sessão carregada';
        sessaoInfo.classList.add('empty');
      }

      renderizarProposicoesSidebar();
      mostrarTela('tela-upload');
    }

    // Atualiza o histórico
    await carregarHistorico();
    mostrarToast('Sessão apagada com sucesso.', 'sucesso');

  } catch (err) {
    console.error('Erro ao apagar sessão:', err);
    mostrarToast('Erro ao apagar. Tente novamente.', 'erro');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg> Apagar definitivamente`;
    }
  }
}

// ---------- HISTÓRICO ----------

/** Salva sessão: primeiro local (rápido), depois Firebase (compartilhado) */
async function salvarSessao(sessao) {
  // 1. Salva localmente (instantâneo, para não travar a UI)
  await salvarSessaoLocal(sessao);
  // 2. Salva no Firebase em background
  fbSalvar(sessao)
    .then(() => atualizarStatusSync('ok'))
    .catch(e => {
      console.warn('Firebase indisponível:', e.message);
      atualizarStatusSync('offline');
    });
}

/** Salva explicitamente o destaque ativo (campos do modal → Firebase) */
async function salvarDestaqueManual() {
  const d = app.destinqueAtivo;
  if (!d || !app.sessaoAtual) return;

  const iconeSalvar = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`;
  const btn = document.getElementById('btn-salvar-destaque');
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="loading-spinner"></span> Salvando...`; }

  d.votoSim    = document.getElementById('campo-voto-sim')?.value   ?? d.votoSim;
  d.votoNao    = document.getElementById('campo-voto-nao')?.value   ?? d.votoNao;
  d.explicacao = document.getElementById('campo-explicacao')?.value ?? d.explicacao;
  d.orientacao = document.getElementById('campo-orientacao')?.value ?? d.orientacao;

  try {
    await salvarSessaoLocal(app.sessaoAtual);
    // PATCH só dos campos do destaque — não sobrescreve edições concorrentes
    // de outros usuários em outros destaques/proposições da sessão.
    await fbSalvarDestaque(app.sessaoAtual, app.proposicaoAtiva, d);
    atualizarStatusSync('ok');
    mostrarToast('Destaque salvo com sucesso!', 'sucesso');
    const badge = document.getElementById('badge-salvo');
    if (badge) {
      badge.classList.add('visivel');
      setTimeout(() => badge.classList.remove('visivel'), 2000);
    }
  } catch (err) {
    console.error('Erro ao salvar destaque:', err);
    atualizarStatusSync('offline');
    mostrarToast('Salvo localmente. Firebase indisponível.', 'aviso');
  } finally {
    if (btn) {
      btn.disabled  = false;
      btn.innerHTML = `${iconeSalvar} Salvar`;
    }
  }
}

/** Persiste sessão no chrome.storage.local (cache offline) */
async function salvarSessaoLocal(sessao) {
  return new Promise(resolve => {
    chrome.storage.local.get('sessoes', data => {
      const sessoes = data.sessoes || {};
      sessoes[sessao.id] = sessao;
      chrome.storage.local.set({ sessoes }, resolve);
    });
  });
}

/** Carrega histórico: tenta Firebase, cai para local se offline */
async function carregarHistorico() {
  let sessoes = [];
  let online  = true;

  try {
    sessoes = await fbCarregarTodas();
    // Atualiza cache local com dados do Firebase
    const mapa = {};
    sessoes.forEach(s => { mapa[s.id] = s; });
    await new Promise(r => chrome.storage.local.set({ sessoes: mapa }, r));
  } catch (e) {
    console.warn('Firebase offline, usando cache local:', e.message);
    online = false;
    sessoes = await new Promise(resolve => {
      chrome.storage.local.get('sessoes', data => {
        resolve(Object.values(data.sessoes || {}));
      });
    });
  }

  atualizarStatusSync(online ? 'ok' : 'offline');
  sessoes.sort(compararSessoesRecentes);

  const lista = document.getElementById('lista-historico');
  if (!sessoes.length) {
    lista.innerHTML = `<div class="empty-state"><p>Nenhuma sessão anterior</p></div>`;
    return;
  }

  lista.innerHTML = sessoes.slice(0, 10).map(s => `
    <div class="hist-item" data-id="${s.id}">
      <div class="hist-item-main">
        <div class="hist-item-titulo">${s.titulo}</div>
        <div class="hist-item-data">
          ${new Date(s.data).toLocaleDateString('pt-BR', {day:'2-digit', month:'2-digit', year:'numeric'})}
        </div>
      </div>
      <button class="hist-item-delete"
              data-id="${s.id}"
              data-titulo="${s.titulo.replace(/"/g, '&quot;')}"
              title="Apagar sessão">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          <path d="M10 11v6M14 11v6"/>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
        </svg>
      </button>
    </div>
  `).join('');
}

/** Restaura sessão: carrega do Firebase para obter dados mais recentes */
async function restaurarSessao(id) {
  let sessao = null;
  try {
    sessao = await fbCarregarUma(id);
  } catch (e) {
    console.warn('Firebase offline, restaurando do cache:', e.message);
  }

  // Fallback: cache local
  if (!sessao) {
    sessao = await new Promise(resolve => {
      chrome.storage.local.get('sessoes', data => resolve(data.sessoes?.[id] || null));
    });
  }

  if (sessao) await carregarSessao(sessao);
}

// ============================================================
//  SINCRONIZAÇÃO AUTOMÁTICA (Firebase polling)
// ============================================================

function iniciarSyncAutomatico() {
  pararSyncAutomatico();
  app.syncTimer = setInterval(async () => {
    if (!app.sessaoAtual) return;
    // Operação escrevendo na sessão (atualizar destaques, metadados, adicionar
    // proposição)? Adia o sync — substituir app.sessaoAtual agora faria a
    // operação em voo gravar num objeto órfão e o resultado se perder.
    if (_opsSessaoEmVoo > 0) return;
    // Se o modal de destaque está aberto o usuário pode estar editando — adia o sync
    // para evitar substituir app.sessaoAtual/proposicaoAtiva e tornar destinqueAtivo órfão
    if (document.getElementById('modal-destaque').style.display !== 'none') return;
    const sessaoAntes = app.sessaoAtual;
    try {
      const nova = await fbCarregarUma(app.sessaoAtual.id);
      if (!nova) return;

      // Confirma que o modal continua fechado após o await (pode ter aberto durante o fetch)
      if (document.getElementById('modal-destaque').style.display !== 'none') return;
      // Sessão trocada ou operação iniciada durante o fetch — descarta esta resposta
      if (app.sessaoAtual !== sessaoAntes || _opsSessaoEmVoo > 0) return;

      app.sessaoAtual = nova;
      await salvarSessaoLocal(nova);

      if (app.proposicaoAtiva) {
        const atualizada = nova.proposicoes.find(p => p.chave === app.proposicaoAtiva.chave);
        if (atualizada) app.proposicaoAtiva = atualizada;
      }

      renderizarProposicoesSidebar();
      renderizarDestaques();
      atualizarStatusSync('ok');
    } catch (e) {
      atualizarStatusSync('offline');
    }
  }, 20000); // a cada 20 segundos
  // destaques da Câmara: a contagem já foi ligada ao abrir a sessão (carregarSessao); ao voltar da home, religa
  if (!app.destaquesTimer) reiniciarTimerDestaques({ logo: true });
}

function pararSyncAutomatico() {
  if (app.syncTimer) {
    clearInterval(app.syncTimer);
    app.syncTimer = null;
  }
  if (app.destaquesTimer) { clearInterval(app.destaquesTimer); app.destaquesTimer = null; }
  if (app.destaquesTimeout) { clearTimeout(app.destaquesTimeout); app.destaquesTimeout = null; }
}

async function sincronizarAgora() {
  if (!app.sessaoAtual) return;
  const btn = document.getElementById('btn-sync-manual');
  if (btn) btn.classList.add('girando');
  atualizarStatusSync('sincronizando');

  // Salva o destaque ativo antes de sincronizar para não perder dados em edição
  const modalAberto = document.getElementById('modal-destaque').style.display !== 'none';
  if (modalAberto && app.destinqueAtivo) {
    await salvarDestaqueManual();
  }

  try {
    const nova = await fbCarregarUma(app.sessaoAtual.id);
    if (nova) {
      app.sessaoAtual = nova;
      await salvarSessaoLocal(nova);
      if (app.proposicaoAtiva) {
        const atualizada = nova.proposicoes.find(p => p.chave === app.proposicaoAtiva.chave);
        if (atualizada) {
          app.proposicaoAtiva = atualizada;
          if (!modalAberto) renderizarDestaques();
        }
      }
      renderizarProposicoesSidebar();
      atualizarStatusSync('ok');
      mostrarToast('Dados sincronizados com sucesso!', 'sucesso');
    }
  } catch (e) {
    atualizarStatusSync('offline');
    mostrarToast('Firebase indisponível. Usando dados locais.', 'aviso');
  } finally {
    if (btn) btn.classList.remove('girando');
  }
}

/** Atualiza a barra de status de sincronização */
function atualizarStatusSync(estado) {
  const bar   = document.getElementById('sync-bar');
  const texto = document.getElementById('sync-texto');
  if (!bar || !texto) return;

  // Só exibe a barra quando há uma sessão ativa
  if (!app.sessaoAtual) return;

  const agora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  bar.className = 'sync-bar';
  bar.style.display = 'flex';

  if (estado === 'ok') {
    bar.classList.add('ok');
    texto.textContent = `● Firebase · ${agora}`;
  } else if (estado === 'offline') {
    bar.classList.add('offline');
    texto.textContent = `○ Offline – dados locais`;
  } else if (estado === 'sincronizando') {
    bar.classList.add('sincronizando');
    texto.textContent = `⟳ Sincronizando...`;
  }
}

// ============================================================
//  NAVEGAÇÃO HOME
// ============================================================

const MODULES = [
  {
    id:     'destaques',
    titulo: 'Destaques Legislativos',
    desc:   'Analise e oriente a votação de destaques de projetos de lei nas sessões do Plenário.',
    cor:    'verde',
    icone:  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>',
    acao:   entrarDestaques,
  },
  {
    id:     'votacao',
    titulo: 'Painel de Votação',
    desc:   'Acompanhe os votos da bancada por votação nominal, gere imagens e analise o placar.',
    cor:    'teal',
    icone:  '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/><polyline points="7 11 10 8 13 10 17 6"/>',
    acao:   abrirVotacao,
  },
  {
    id:     'aderencia',
    titulo: 'Relatórios',
    desc:   'Seis relatórios: aderência do partido ao governo, como votou um deputado, produção legislativa, radar temático, deputados com projetos convertidos em lei e apuração eleitoral ao vivo do TSE.',
    cor:    'teal',
    icone:  '<line x1="19" y1="5" x2="5" y2="19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
    acao:   abrirAderencia,
  },
  {
    id:     'comissoes',
    titulo: 'Comissões',
    desc:   'Dois painéis: gestão das vagas da bancada (titulares, suplentes, pedidos, transferências) e pautas de cada comissão permanente, com calendário de reuniões e análise por IA do parecer em votação.',
    cor:    'teal',
    icone:  '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    acao:   abrirComissoes,
  },
  {
    id:     'analise',
    titulo: 'Análise de Pauta de Plenário',
    desc:   'Importe a Pauta da Semana e gere análise técnica por IA dos projetos e requerimentos, identificando autoria do Podemos.',
    cor:    'verde',
    icone:  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 13h6"/><path d="M9 17h4"/><circle cx="17.5" cy="17.5" r="2.5"/><line x1="19.3" y1="19.3" x2="21.5" y2="21.5"/>',
    acao:   abrirAnalise,
  },
  {
    id:     'notas',
    titulo: 'Notas Técnicas Individuais',
    desc:   'Nota técnica e NTA de proposições fora da pauta, de matérias do Senado e de textos sem número, com as notas de cada servidor. A nota é aproveitada quando a proposição entra na pauta do Plenário.',
    cor:    'verde',
    icone:  '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><circle cx="12" cy="13" r="2.2"/><path d="M8 19a4 4 0 0 1 8 0"/>',
    acao:   abrirNotasIndividuais,
  },
  {
    id:     'lideres',
    titulo: 'Reunião de Líderes',
    desc:   'Importe a lista de proposições do Colégio de Líderes e gere por IA a planilha de resumo — objetivo, justificativa, situação, comissões e relatoria de Plenário.',
    cor:    'vermelho',
    icone:  '<path d="M9 2h6a1 1 0 0 1 1 1v2H8V3a1 1 0 0 1 1-1z"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M8 11h8"/><path d="M8 15h5"/>',
    acao:   abrirLideres,
  },
  {
    id:     'ccjc',
    titulo: 'Pautas CCJC',
    desc:   'Gere resumos e análises dos projetos de lei da CCJC com IA, revise os textos e exporte a pauta em PDF.',
    cor:    'roxo',
    icone:  '<path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>',
    acao:   abrirCCJC,
  },
  {
    id:     'congresso',
    titulo: 'Pauta do Congresso Nacional',
    desc:   'Vetos em tramitação e pautas de Sessão Conjunta (vetos, PLNs e MPVs de crédito), com resumo e análise por IA.',
    cor:    'ambar',
    icone:  '<rect x="9.4" y="5" width="2.2" height="11.5" rx="0.3"/><rect x="12.4" y="5" width="2.2" height="11.5" rx="0.3"/><path d="M2 16.5 A 3.5 3.5 0 0 1 9 16.5 Z"/><path d="M15 13 A 3.5 3.5 0 0 0 22 13 Z"/>',
    acao:   abrirCongresso,
  },
  {
    id:     'emendas',
    titulo: 'Orçamento',
    desc:   'Três painéis: acompanhamento das emendas da bancada (proposto, empenhado e pago); notas técnicas das leis orçamentárias — LOA, LDO e PPA na Comissão Mista, com prazo de emendas e conferência da base normativa; e comparador de portarias, com nota técnica de como eram e como ficaram os procedimentos.',
    cor:    'verde',
    icone:  '<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    acao:   abrirEmendas,
  },
  {
    id:     'labs',
    titulo: 'Labs',
    desc:   'Área de desenvolvimento.',
    cor:    'roxo',
    icone:  '<path d="M9 2h6"/><path d="M10 2v6.5L4.5 18.5A2 2 0 0 0 6.3 21.5h11.4a2 2 0 0 0 1.8-3L14 8.5V2"/><line x1="7" y1="15" x2="17" y2="15"/>',
    acao:   abrirLabs,
  },
];

// Compara duas versões "x.y.z"; retorna >0 se a>b, <0 se a<b, 0 se iguais.
function compararVersoes(a, b) {
  const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// Compara a versão local da extensão com a "versão atual" publicada no Firebase
// (/app_versao_atual) e, se a remota for mais nova, exibe o aviso para atualizar.
async function verificarVersao() {
  let local;
  try { local = chrome.runtime.getManifest().version; } catch (_) { return; }

  let remota = null;
  try {
    const res = await fetch(`${FIREBASE_URL}/app_versao_atual.json`);
    if (res.ok) {
      const v = await res.json();
      remota = (v && typeof v === 'object') ? (v.versao || v.version) : v;
    }
  } catch (_) { return; }
  if (!remota) return;

  if (compararVersoes(remota, local) > 0) {
    const el = document.getElementById('versao-aviso');
    document.getElementById('versao-aviso-texto').textContent =
      `Nova versão disponível: ${remota}. Você está na ${local}. `
      + `Atualize os arquivos da extensão e clique em Recarregar (ou em chrome://extensions).`;
    if (el) el.style.display = 'flex';
  }
}

function renderHomeGrid() {
  const grid = document.getElementById('home-grid');
  grid.innerHTML = MODULES.map(m => `
    <button class="home-card" data-modulo="${m.id}">
      <div class="home-card-icon home-card-icon--${m.cor}">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          ${m.icone}
        </svg>
      </div>
      <div class="home-card-content">
        <span class="home-card-title">${m.titulo}</span>
        <span class="home-card-desc">${m.desc}</span>
      </div>
      <span class="home-card-arrow">→</span>
    </button>`).join('');

  grid.querySelectorAll('.home-card').forEach(btn => {
    const mod = MODULES.find(m => m.id === btn.dataset.modulo);
    btn.addEventListener('click', mod.acao);
  });
}

function voltarHome() {
  // Na home o painel de destaques não está visível — sem isso o setInterval
  // continuaria baixando a sessão inteira do Firebase a cada 20 s para sempre.
  pararSyncAutomatico();
  document.getElementById('tela-home').classList.remove('oculta');
}

async function entrarDestaques() {
  document.getElementById('tela-home').classList.add('oculta');

  // Se já há sessão carregada, só religa o sync (parado ao voltar à home)
  if (app.sessaoAtual) {
    iniciarSyncAutomatico();
    return;
  }

  // Tenta carregar a sessão mais recente automaticamente
  await carregarUltimaSessaoDisponivel();
}

/**
 * Carrega a sessão mais recente disponível (Firebase > cache local).
 * Se não encontrar nada, mantém a tela de upload para novos usuários.
 */
/**
 * Mais recente primeiro (17/12/2026): pela data; no mesmo dia (as sessões criadas da pauta levam todas o meio-dia do
 * dia), a criada/atualizada por último e, sem esse registro, o id maior — "pauta-17-12-2026-2a-sessao" vem antes de
 * "pauta-17-12-2026". Antes, com duas pautas no dia, o módulo abria a da manhã.
 */
function compararSessoesRecentes(a, b) {
  const d = new Date(b?.data || 0) - new Date(a?.data || 0);
  if (d) return d;
  const ma = String(a?.atualizadaEm || a?.criadaEm || ''), mb = String(b?.atualizadaEm || b?.criadaEm || '');
  if (ma !== mb) return mb < ma ? -1 : 1;
  return String(b?.id || '').localeCompare(String(a?.id || ''));
}

async function carregarUltimaSessaoDisponivel() {
  let sessoes = [];

  // 1ª tentativa: Firebase
  try {
    sessoes = await fbCarregarTodas();
  } catch (e) {
    console.warn('Firebase indisponível, tentando cache local:', e.message);
  }

  // 2ª tentativa: cache local
  if (!sessoes.length) {
    sessoes = await new Promise(resolve => {
      chrome.storage.local.get('sessoes', data => {
        resolve(Object.values(data.sessoes || {}));
      });
    });
  }

  if (!sessoes.length) return; // Primeira vez — mostra tela de upload normalmente

  // Ordena pela data mais recente e carrega
  sessoes.sort(compararSessoesRecentes);
  await carregarSessao(normalizarSessao(sessoes[0]));
}

function abrirVotacao() {
  const url = chrome.runtime.getURL('votacao.html');
  chrome.tabs.create({ url });
}

function abrirAderencia() {
  const url = chrome.runtime.getURL('aderencia.html');
  chrome.tabs.create({ url });
}

function abrirLabs() {
  const url = chrome.runtime.getURL('labs.html');
  chrome.tabs.create({ url });
}

// O card "Comissões" reúne dois sub-painéis: a Gestão (o Controle de Comissões
// original: vagas, titulares, suplentes) e as Pautas de Comissões (calendário
// de cada colegiado, pauta importada da Câmara e análise por IA).
function abrirComissoes() {
  const modal = document.getElementById('modal-comissoes');
  // Sem o modal (panel.html defasado), abre a Gestão, como antes — um clique
  // que não faz nada é o pior desfecho possível.
  if (!modal) { abrirSubpainelComissoes('comissoes.html'); return; }
  modal.style.display = 'flex';
}

function abrirSubpainelComissoes(arquivo) {
  const modal = document.getElementById('modal-comissoes');
  if (modal) modal.style.display = 'none';
  chrome.tabs.create({ url: chrome.runtime.getURL(arquivo) });
}

function abrirAnalise() {
  const url = chrome.runtime.getURL('analise.html');
  chrome.tabs.create({ url });
}

// Notas Técnicas Individuais: a página do Plenário em outro modo (notas-individuais.js).
function abrirNotasIndividuais() {
  chrome.tabs.create({ url: chrome.runtime.getURL('analise.html?modo=notas') });
}

function abrirCCJC() {
  const url = chrome.runtime.getURL('ccjc.html');
  chrome.tabs.create({ url });
}

function abrirLideres() {
  const url = chrome.runtime.getURL('lideres.html');
  chrome.tabs.create({ url });
}

// O card "Orçamento" reúne dois sub-painéis: o acompanhamento de emendas (o
// módulo original) e as notas técnicas das leis orçamentárias (LOA/LDO/PPA).
// São trabalhos distintos sobre o mesmo tema, e cada um tem tela própria.
function abrirEmendas() {
  const modal = document.getElementById('modal-orcamento');
  // Sem o modal (panel.html defasado), NÃO ficar em silêncio: cai no
  // comportamento anterior e abre o acompanhamento de emendas. Um clique que
  // não faz nada é o pior desfecho possível — o usuário não tem como saber se
  // errou o clique, se travou, ou se a extensão está desatualizada.
  if (!modal) { abrirSubpainelOrcamento('emendas.html'); return; }
  modal.style.display = 'flex';
}

function abrirSubpainelOrcamento(arquivo) {
  const modal = document.getElementById('modal-orcamento');
  if (modal) modal.style.display = 'none';
  chrome.tabs.create({ url: chrome.runtime.getURL(arquivo) });
}

function abrirCongresso() {
  const url = chrome.runtime.getURL('congresso.html');
  chrome.tabs.create({ url });
}

// ---------- UTILITÁRIOS ----------
function mostrarTela(id) {
  document.querySelectorAll('.tela').forEach(t => t.classList.remove('active'));
  document.getElementById(id)?.classList.add('active');
}

function abrirModalNovaSessao() {
  document.getElementById('sessao-titulo').value = '';
  document.getElementById('upload-inline-text').textContent = 'Clique para selecionar o PDF';
  document.getElementById('upload-inline').classList.remove('tem-arquivo');
  document.getElementById('proposicoes-encontradas').style.display = 'none';
  document.getElementById('lista-proposicoes-modal').innerHTML = '';
  document.getElementById('btn-criar-sessao').disabled = true;
  // Limpar input de arquivo para permitir re-selecionar o mesmo arquivo
  document.getElementById('input-pdf-modal').value = '';
  document.getElementById('input-pdf').value = '';
  window._proposicoesPDF = [];
  document.getElementById('modal-nova-sessao').style.display = 'flex';
  carregarPautasPlenario();
}

// ---------- IMPORTAR DE UMA PAUTA DO MÓDULO DE PLENÁRIO ----------
// As pautas produzidas pelo módulo de Análise de Plenário ficam no Firebase
// em /pautas. Aqui listamos as disponíveis e importamos seus itens para a
// criação de uma sessão de destaques (mesma estrutura gerada pelo PDF).
async function carregarPautasPlenario() {
  const sel = document.getElementById('select-pauta-plenario');
  if (!sel) return;
  sel.innerHTML = '<option value="">Carregando pautas do Plenário…</option>';
  try {
    const res = await fetch(`${FIREBASE_URL}/pautas.json?shallow=false`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const lista = data ? Object.entries(data).map(([id, p]) => ({ id, ...p })) : [];
    lista.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
    if (!lista.length) {
      sel.innerHTML = '<option value="">Nenhuma pauta do Plenário encontrada</option>';
      return;
    }
    const opts = ['<option value="">— Selecione uma pauta do Plenário —</option>'];
    for (const p of lista) {
      const nome = p.nome || p.periodo || p.titulo || p.id;
      const n    = (p.itens || []).length;
      opts.push(`<option value="${esc(p.id)}">${esc(nome)} (${n} ${n === 1 ? 'item' : 'itens'})</option>`);
    }
    sel.innerHTML = opts.join('');
  } catch (e) {
    sel.innerHTML = '<option value="">Erro ao listar pautas do Plenário</option>';
    console.warn('[plenario] falha ao listar pautas:', e.message);
  }
}

async function importarPautaPlenario(id) {
  const sel = document.getElementById('select-pauta-plenario');
  try {
    // A pauta gravada no Plenário já cria a sessão dela aqui (03/12/2026): abre a que existe, em vez de duplicar.
    const jaCriada = await fbCarregarUma(`pauta-${id}`).catch(() => null);
    if (jaCriada) {
      fecharModal('modal-nova-sessao');
      await carregarSessao(jaCriada);
      carregarHistorico();
      mostrarToast('Esta pauta já tem sessão: abri a que existe.', 'sucesso');
      return;
    }
    const res = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const pauta = await res.json();
    if (!pauta) throw new Error('Pauta não encontrada');

    // Mapeia os itens da pauta de Plenário para a estrutura de proposições
    // dos destaques — idêntica à produzida ao ler um PDF.
    const props = (pauta.itens || [])
      .filter(it => it && it.sigla && it.numero != null && it.ano != null)
      .map(it => ({
        sigla:  it.sigla,
        numero: /^\d+$/.test(String(it.numero)) ? parseInt(it.numero, 10) : it.numero,
        ano:    parseInt(it.ano, 10),
        chave:  it.chave || `${it.sigla} ${it.numero}/${it.ano}`,
        tipoCategoria:     it.tipoCategoria,
        ementaPauta:       it.ementa || null,
        projetoUrgenciado: it.projetoUrgenciado || null,
      }));

    if (!props.length) {
      mostrarToast('Nenhuma proposição encontrada nessa pauta.', 'aviso');
      return;
    }

    // Sugere o título da sessão pelo nome/período da pauta importada.
    const tituloInput = document.getElementById('sessao-titulo');
    const ref = pauta.nome || pauta.periodo || pauta.titulo;
    if (ref && !tituloInput.value) tituloInput.value = `Sessão — ${ref}`;

    window._proposicoesPDF = props;
    renderizarProposicoesPDF(props);
    document.getElementById('btn-criar-sessao').disabled = false;
    mostrarToast(`${props.length} proposição(ões) importada(s) da pauta do Plenário.`, 'sucesso');
  } catch (e) {
    console.error('Erro ao importar pauta do Plenário:', e);
    mostrarToast('Erro ao importar a pauta do Plenário.', 'erro');
    if (sel) sel.value = '';
  }
}

function fecharModal(id) {
  // Fechar o modal de destaque grava imediatamente qualquer edição pendente
  // (o timer de autosave de 800 ms pode ainda não ter disparado).
  if (id === 'modal-destaque') flushSalvamentoDestaque();
  const el = document.getElementById(id);
  if (el) el.style.display = 'none';
}

function mostrarToast(msg, tipo = '') {
  const toast = document.getElementById('toast');
  toast.textContent   = msg;
  toast.className     = `toast ${tipo}`;
  toast.style.display = 'block';
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => { toast.style.display = 'none'; }, 3500);
}
