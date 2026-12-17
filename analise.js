// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
/* ============================================================
   ANÁLISE DA PAUTA – PODEMOS
   Painel que importa a Pauta da Semana (PDF), identifica projetos
   e requerimentos, marca autoria do Podemos (principal e apensados),
   e gera análise técnica via IA sobre o parecer mais recente do
   relator; o requerimento de urgência, sobre os documentos do projeto-alvo.
   ============================================================ */

'use strict';

// ---------- CONFIGURAÇÕES ----------
const API_BASE     = 'https://dadosabertos.camara.leg.br/api/v2';
const FIREBASE_URL = 'https://plenario-podemos-default-rtdb.firebaseio.com';
const SIGLA_PODEMOS = 'PODE';
// Legislatura em curso: posse em 1º/fev de 2023 (57ª), 2027 (58ª)… — em janeiro ainda vale a anterior.
const legislaturaHoje = (d = new Date()) => Math.floor(((d.getMonth() >= 1 ? d.getFullYear() : d.getFullYear() - 1) - 1795) / 4);
/**
 * Autoria do Podemos pelo partido do deputado, SÓ para quem está na legislatura em curso. A Câmara congela o
 * partido de quem sai: o ex-deputado continua "PODE" na ficha (Dados Abertos, página e webservice) depois de ter
 * mudado de partido fora da Câmara. CASO REAL (23/11/2026): o Sargento Alexandre (56ª legislatura, hoje no
 * Avante) saiu como apensado do Podemos no PL 479/2015. Devolve { isPodemos, incerta, exPodemos }.
 */
function juizoPodemos(info) {
  const pode = !!info && String(info.siglaPartido || '').toUpperCase() === SIGLA_PODEMOS;
  if (!pode) return { isPodemos: false, incerta: false, exPodemos: false };
  if (info.foraDaLegislatura) return { isPodemos: false, incerta: false, exPodemos: true };
  if (info.legislaturaIncerta) return { isPodemos: false, incerta: true, exPodemos: false };
  return { isPodemos: true, incerta: false, exPodemos: false };
}


// ---------- PROVEDORES DE IA (listagem de modelos) ----------

// ---------- ESTADO ----------
const state = {
  config:    null,             // chrome.storage.local 'config'
  pauta:     null,             // { id, titulo, periodo, uploadedAt, uploadedBy, itens[], pdfBase64 }
  cacheAutoria: new Map(),     // idDeputado → { nome, siglaPartido, isPodemos }
  cacheProposicao: new Map(),  // "PL-488-2019" → { id, urlInteiroTeor, autores, apensados, relator }
  dirty:     false,            // há mudanças locais não persistidas no Firebase?
  ultimoSave: null,            // ISO da última gravação bem-sucedida
  syncTimer: null,             // setInterval do auto-save
  salvando:  false,            // evita gravações concorrentes
  promptsBiblioteca: [],       // [{ id, nome, texto, criadoPor, criadoEm, atualizadoEm }] — Firebase compartilhado
  promptPadraoId: null,        // id do prompt aplicado por padrão nas gerações (compartilhado pela equipe)
  interesse: null,             // { lista:[{id,nome}], dados:{idDep:{temas,perfil}}, carregado } — Firebase compartilhado
  selecionados: new Set(),     // chaves marcadas para o PDF (vazio = exporta todos)
  historico: { indice: null, notasShallow: null, notasFull: null },  // busca em pautas anteriores
};

const AUTO_SAVE_INTERVAL_MS = 10000;

// ============================================================
//  BOOT
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
  await carregarConfig();

  // Aviso se o usuário tentar sair com autosave pendente ou em voo — tanto o
  // das notas (Quill, _autosaveState) quanto o da própria pauta (state.dirty,
  // autosave de 10 s: adicionar/remover item, renomear etc.).
  window.addEventListener('beforeunload', (e) => {
    let pendente = state.dirty || state.salvando;
    if (!pendente) {
      for (const st of _autosaveState.values()) {
        if (st.debounceId || st.salvando || st.dirty) { pendente = true; break; }
      }
    }
    if (pendente) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  document.getElementById('btn-voltar').addEventListener('click', () => {
    history.length > 1 ? history.back() : window.close();
  });

  document.getElementById('input-pauta-pdf').addEventListener('change', onPdfSelecionado);
  document.getElementById('btn-pauta-manual').addEventListener('click', abrirModalPautaManual);
  document.getElementById('btn-diagnostico-fontes').addEventListener('click', diagnosticoFontes);
  document.getElementById('btn-pm-validar').addEventListener('click', validarRefsPautaManual);
  document.getElementById('btn-pm-criar').addEventListener('click', criarPautaManual);
  document.getElementById('btn-exportar-pdf').addEventListener('click', exportarPdf);
  document.getElementById('btn-exportar-docx').addEventListener('click', exportarDocx);
  document.getElementById('btn-salvar-firebase').addEventListener('click', salvarPautaManual);
  document.getElementById('btn-configuracoes').addEventListener('click', abrirConfig);
  document.getElementById('btn-adicionar-item').addEventListener('click', abrirModalAdicionar);
  document.getElementById('add-tipo').addEventListener('change', atualizarCampoUrgencia);
  document.getElementById('btn-gerar-todas').addEventListener('click', toggleGerarTodas);
  document.getElementById('btn-verificar-atualizacoes').addEventListener('click', verificarAtualizacoesPauta);
  document.getElementById('btn-prop-partido').addEventListener('click', copiarPropPartido);
  document.getElementById('btn-resumo-sessao').addEventListener('click', copiarResumoSessao);
  document.getElementById('btn-apelidos').addEventListener('click', copiarApelidos);
  document.getElementById('btn-parar-todas').addEventListener('click', pararTodasAnalises);
  document.getElementById('btn-confirmar-adicionar').addEventListener('click', confirmarAdicionar);
  document.getElementById('btn-salvar-detalhes').addEventListener('click', salvarDetalhesItem);
  document.getElementById('btn-confirmar-vincular').addEventListener('click', confirmarVincular);
  document.getElementById('btn-recategorizar').addEventListener('click', abrirRecategorizar);
  document.getElementById('btn-reverificar-falhas').addEventListener('click', reverificarFalhas);
  document.getElementById('btn-recat-auto').addEventListener('click', recatCorrigirAuto);
  document.getElementById('btn-recat-aplicar').addEventListener('click', aplicarRecategorizar);
  document.getElementById('btn-confirmar-remover').addEventListener('click', confirmarRemover);
  document.getElementById('btn-confirmar-apagar-pauta').addEventListener('click', confirmarApagarPauta);
  document.getElementById('busca-itens').addEventListener('input', () => {
    aplicarBuscaItens();          // filtra a pauta atual (instantâneo)
    agendarBuscaHistorico();      // busca nas pautas anteriores (debounce)
  });
  document.getElementById('btn-hist-abrir-pauta').addEventListener('click', abrirPautaDeOrigem);
  document.getElementById('btn-hist-trazer').addEventListener('click', trazerParaPautaAtual);

  // Renomear pauta (inline na barra superior)
  document.getElementById('btn-renomear-pauta').addEventListener('click', abrirRenomearPauta);
  const renInput = document.getElementById('pauta-rename-input');
  renInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); _renameCancel = false; renInput.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); _renameCancel = true; renInput.blur(); }
  });
  renInput.addEventListener('blur', () => {
    if (_renameCancel) { _renameCancel = false; fecharRenomearPauta(); }
    else salvarRenomearPauta();
  });

  // Modal de configurações: fechamento e ações
  document.querySelectorAll('[data-fecha]').forEach(b => {
    b.addEventListener('click', () => {
      const id = b.getAttribute('data-fecha');
      document.getElementById(id).style.display = 'none';
    });
  });
  document.getElementById('docan-arquivos').addEventListener('change', onDocanArquivos);
  document.getElementById('btn-docan-add-link').addEventListener('click', onDocanAddLink);
  document.getElementById('btn-docan-gerar').addEventListener('click', () => confirmarDocAnalista('nota'));
  document.getElementById('btn-docan-parecer').addEventListener('click', () => confirmarDocAnalista('parecer'));
  document.getElementById('btn-docan-livre').addEventListener('click', () => confirmarDocAnalista('livre'));
  document.getElementById('config-provedor').addEventListener('change', onProvedorChange);
  document.getElementById('btn-carregar-modelos').addEventListener('click', () => carregarModelos());
  // O aviso de faixa acompanha a escolha, e não só a abertura da tela.
  document.getElementById('config-modelo').addEventListener('change', avisarFaixaModelo);
  document.getElementById('btn-salvar-config').addEventListener('click', salvarConfig);
  document.getElementById('btn-toggle-key').addEventListener('click', () => {
    const inp = document.getElementById('config-api-key');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
  document.getElementById('btn-varrer-orfaos').addEventListener('click', () => varrerAnalisesOrfas(true));
  document.getElementById('btn-salvar-interesse').addEventListener('click', salvarInteresse);
  document.getElementById('config-interesse-ativo').addEventListener('change', onToggleInteresseAtivo);
  document.getElementById('btn-salvar-servidores').addEventListener('click', salvarServidores);
  document.getElementById('interesse-busca').addEventListener('input', filtrarInteresseBusca);
  document.querySelectorAll('.config-tab-btn').forEach(b => {
    b.addEventListener('click', () => selecionarAbaConfig(b.getAttribute('data-config-tab')));
  });

  // Modal "Reanalisar com IA" (prompt personalizado + biblioteca compartilhada)
  document.getElementById('reanalise-select').addEventListener('change', refletirSelecaoPrompt);
  document.getElementById('reanalise-padrao').addEventListener('change', onReanalisePadraoToggle);
  document.getElementById('btn-reanalise-salvar').addEventListener('click', salvarPromptNovo);
  document.getElementById('btn-reanalise-atualizar').addEventListener('click', atualizarPromptSelecionado);
  document.getElementById('btn-reanalise-excluir').addEventListener('click', excluirPromptSelecionado);
  document.getElementById('btn-reanalise-executar').addEventListener('click', executarReanalise);

  iniciarAutoSave();

  // Carrega a biblioteca de prompts compartilhada (não bloqueia a UI)
  carregarBibliotecaPrompts().catch(e => console.warn('Falha ao carregar prompts:', e.message));

  // Carrega os temas de interesse dos parlamentares (badge laranja) — não bloqueia
  carregarInteresse().catch(e => console.warn('Falha ao carregar interesses:', e.message));

  // Notas Técnicas Individuais (analise.html?modo=notas, notas-individuais.js): a mesma página, sem pauta —
  // a tela abre no acervo do servidor e cada nota é um item avulso, em memória.
  if (niModoAtivo()) {
    await niIniciar();
  } else {
    // Lista pautas no sidebar e carrega a mais recente
    await atualizarSidebarPautas();
    await carregarUltimaPauta();
    carregarServidores().catch(() => {});
  }

  // Varredura silenciosa de análises órfãs (sem bloquear UI)
  varrerAnalisesOrfas(false).catch(() => {});
});

// ============================================================
//  SERVIDORES RESPONSÁVEIS POR ANÁLISES (distribuição na importação)
// ============================================================
// Pedido da equipe (12/11/2026): ao importar a pauta, os itens são distribuídos ALEATORIAMENTE entre os
// servidores e o nome já entra no campo "Responsável". A lista é da equipe (Firebase), editável em
// Configurações → "Servidores responsáveis"; sem lista gravada, valem os três nomes abaixo.
const SERVIDORES_PADRAO = ['Pedro Ribeiro', 'Daniel Roriz', 'Suellen Ali'];
const SERVIDORES_PATH = `${FIREBASE_URL}/plenario_servidores.json`;

async function carregarServidores() {
  try {
    const r = await fetch(SERVIDORES_PATH);
    const v = r.ok ? await r.json() : null;
    const lista = (Array.isArray(v) ? v : Object.values(v || {})).map(s => String(s || '').trim()).filter(Boolean);
    state.servidores = lista.length ? lista : SERVIDORES_PADRAO.slice();
  } catch (_) {
    state.servidores = state.servidores || SERVIDORES_PADRAO.slice();
  }
  return state.servidores;
}

/**
 * Sorteia o responsável dos itens que ainda não têm um: embaralha os itens e entrega cada um ao servidor
 * com MENOS itens até ali (empate desfeito por uma ordem sorteada dos servidores) — aleatório, com cargas
 * iguais (diferença máxima de 1 item). MEDIDAS PROVISÓRIAS vão sempre para o servidor de MPV (Vinícius
 * Lára), se ele estiver na lista — e ele SÓ analisa MPs: fica fora do sorteio dos demais itens. Fora da
 * lista, a MPV entra no sorteio como qualquer item. `aleatorio` é injetável para teste.
 * Devolve quantos itens receberam responsável.
 */
const SERVIDOR_MPV = 'Vinícius Lára';
function distribuirResponsaveis(itens, servidores, aleatorio = Math.random) {
  const nomes = [...new Set((servidores || []).map(s => String(s || '').trim()).filter(Boolean))];
  const alvo = (itens || []).filter(it => !String(it.analista || '').trim());
  if (!nomes.length || !alvo.length) return 0;
  const embaralhar = arr => {
    for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(aleatorio() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    return arr;
  };
  const chave = n => String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const doMpv = nomes.find(n => chave(n) === chave(SERVIDOR_MPV));   // como está escrito na lista
  const restantes = [];
  let feitos = 0;
  for (const it of alvo) {
    if (doMpv && String(it.sigla || '').toUpperCase() === 'MPV') { it.analista = doMpv; feitos++; }
    else restantes.push(it);
  }
  // o servidor de MPV não entra no sorteio do resto
  const srv = embaralhar(nomes.filter(n => n !== doMpv));
  if (!srv.length) return feitos;   // só ele na lista: o resto fica sem responsável
  // A carga de cada servidor começa pelo que ele JÁ tem na pauta (itens herdados de pauta anterior ou postos à
  // mão): quem manteve quatro matérias de ontem não recebe as novas de hoje antes dos outros.
  const carga = new Map(srv.map(n => [n, (itens || []).filter(it => String(it.analista || '').trim() === n).length]));
  for (const it of embaralhar(restantes)) {
    const menor = srv.reduce((a, b) => (carga.get(b) < carga.get(a) ? b : a));
    it.analista = menor;
    carga.set(menor, carga.get(menor) + 1);
  }
  return feitos + restantes.length;
}

/**
 * RESPONSÁVEL FIXO POR PROPOSIÇÃO (26/11/2026). A matéria que volta à pauta fica com o servidor que já a
 * acompanhava. Antes, cada importação sorteava tudo de novo: em 54 reaparições de proposição entre pautas, o
 * responsável mudou em 38 (o PL 5542/2026 trocou de servidor quatro vezes em oito dias). Vale o responsável da
 * pauta MAIS RECENTE em que a proposição aparece com um — inclusive o trocado à mão no card e o da própria
 * pauta que está sendo reimportada. Só herda nome que ainda está na lista de servidores; os demais itens seguem
 * para o sorteio. Devolve quantos itens herdaram.
 */
function herdarResponsaveis(itens, pautas, servidores) {
  const chave = n => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const naLista = new Map((servidores || []).map(s => String(s || '').trim()).filter(Boolean).map(s => [chave(s), s]));
  const anteriores = Object.values(pautas || {}).filter(p => p && Array.isArray(p.itens))
    .sort((a, b) => String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || '')));   // a mais recente primeiro
  const dono = new Map();
  for (const p of anteriores) for (const it of p.itens) {
    const nome = naLista.get(chave(it && it.analista));
    if (it && it.chave && nome && !dono.has(it.chave)) dono.set(it.chave, nome);
  }
  let n = 0;
  for (const it of itens || []) {
    if (String(it.analista || '').trim() || !dono.has(it.chave)) continue;
    it.analista = dono.get(it.chave); n++;
  }
  return n;
}

async function carregarConfig() {
  state.config = await new Promise(r => {
    chrome.storage.local.get('config', d => r(d.config || {}));
  });
}

// ============================================================
//  UPLOAD E PARSING DO PDF
// ============================================================
async function onPdfSelecionado(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  ev.target.value = '';
  mostrarToast('Lendo PDF...', 'info');
  try {
    await importarPautaPdf(await file.arrayBuffer(), file.name);
  } catch (e) {
    console.error(e);
    mostrarToast('Erro ao processar o PDF: ' + e.message, 'erro');
  }
}

/**
 * Importa a pauta a partir do PDF: o que o usuário escolheu no computador ou o que o calendário baixou do site
 * da Câmara (plenario-calendario.js). O caminho é um só — leitura, lacunas, id, responsáveis, gravação —, para
 * a pauta do calendário sair igual à do PDF carregado à mão. `sessaoOficial` (opcional) fica gravada na pauta:
 * { eventoId, url, data } — a sessão e o link da pauta oficial de onde o PDF veio. (Não é `origem`: esse campo
 * já existe na pauta, como texto — 'avulsa' —, e é lido por fbSalvarPauta e pelo bot.) Erros sobem para quem chamou.
 * `opcoes.automatico` (modo /auto do bot, 26/11/2026): ninguém está na tela para responder. Havendo pauta salva
 * com o mesmo id, NUNCA é sobrescrita: se tem os mesmos itens, é ela que fica aberta (a função devolve
 * 'existente'); se os itens são outros, a importação vai para um id separado.
 */
async function importarPautaPdf(arrayBuffer, nomeArquivo, sessaoOficial = null, opcoes = {}) {
  const file = { name: nomeArquivo };   // mesmo nome que o PDF escolhido à mão usava
  const texto       = await extrairTextoPdf(arrayBuffer);
  const parsed      = parsearPauta(texto);

  // Item que o leitor não reconheceu (grafia nova da Câmara) não pode sumir
  // em silêncio: a numeração do próprio texto acusa a lacuna e o trecho vai
  // para a IA, com conferência no texto e na Câmara (pauta-parser.js).
  const lacunas = await recuperarLacunasImportacao(texto, parsed);
  // Itens que o PDF não numera (OBJ — eleição da Comissão Representativa, 17/12/2026) vêm da pauta oficial da API.
  if (sessaoOficial?.eventoId) await complementarItensPautaOficial(parsed, sessaoOficial.eventoId);

  if (!parsed.itens.length) {
    mostrarToast('Não foi possível identificar itens na pauta.', 'aviso');
    return;
  }

  // O id deriva do período (+ ordinal da sessão): subir outro PDF que caia no
  // MESMO id sobrescreveria a pauta da equipe (itens adicionados/removidos,
  // renomeação, responsáveis) sem aviso. Resolve antes de tocar em nada.
  const escolha = await resolverIdImportacao(gerarIdPauta(parsed.periodo, file.name, parsed.sessao), parsed, { ...opcoes, eventoId: sessaoOficial?.eventoId });
  if (escolha && escolha.existente) {   // modo automático: a pauta da equipe fica como está
    await carregarPautaPorId(escolha.existente);
    // carregarPautaPorId não lança se a leitura falhar (só avisa na tela): sem esta conferência, quem chamou
    // seguiria com a pauta que estava aberta ANTES, achando que é a desta sessão.
    if (!state.pauta || state.pauta.id !== escolha.existente) throw new Error(`não consegui abrir a pauta "${escolha.existente}", que já estava salva`);
    return 'existente';
  }
  const idPauta = escolha;
  if (!idPauta) {
    mostrarToast('Importação cancelada — a pauta existente foi mantida.', 'info');
    return;
  }

  state.pauta = {
    id:         idPauta,
    titulo:     parsed.titulo || 'Pauta da Semana',
    periodo:    parsed.periodo || '',
    sessao:     parsed.sessao || null,
    uploadedAt: new Date().toISOString(),
    uploadedBy: state.config?.nomeUsuario || 'equipe',
    pdfNome:    file.name,
    itens:      parsed.itens.map(normalizarItem),
    ...(lacunas ? { lacunas } : {}),
    ...(sessaoOficial ? { sessaoOficial } : {}),
  };
  // Responsáveis (já gravados com a pauta, logo abaixo): a proposição que já esteve em pauta fica com o servidor
  // que a acompanhava; só as demais são sorteadas entre os servidores da equipe.
  const servidores = await carregarServidores();
  let herdados = 0;
  try {
    const r = await fetch(`${FIREBASE_URL}/pautas.json`);
    if (r.ok) herdados = herdarResponsaveis(state.pauta.itens, await r.json(), servidores);
  } catch (_) { /* sem as pautas anteriores, todos os itens vão para o sorteio */ }
  const distribuidos = distribuirResponsaveis(state.pauta.itens, servidores);

  renderizarPauta();
  document.getElementById('btn-exportar-pdf').disabled = false;
  document.getElementById('btn-exportar-docx').disabled = false;
  document.getElementById('btn-salvar-firebase').disabled = false;
  document.getElementById('btn-adicionar-item').disabled = false;
  document.getElementById('btn-gerar-todas').disabled = false;
  document.getElementById('btn-verificar-atualizacoes').disabled = false;
  document.getElementById('btn-prop-partido').disabled = false;
  document.getElementById('btn-resumo-sessao').disabled = false;
  document.getElementById('btn-apelidos').disabled = false;
  document.getElementById('btn-recategorizar').disabled = false;
  state.ultimoSave = state.pauta.uploadedAt || new Date().toISOString();
  state.dirty = false;
  atualizarStatusSync('ok');

  if (lacunas?.pendentes.length) {
    mostrarToast(`⚠ ${parsed.itens.length} itens identificados — item(ns) ${lacunas.pendentes.map(p => p.ordem).join(', ')} ainda faltando: veja o aviso no topo da pauta.`, 'aviso');
  } else if (lacunas) {
    mostrarToast(`✓ ${parsed.itens.length} itens identificados (${lacunas.recuperados.length} recuperado(s) pela IA — confira)`, 'sucesso');
  } else {
    mostrarToast(`✓ ${parsed.itens.length} itens identificados${herdados ? ` · ${herdados} com o responsável da pauta anterior` : ''}${distribuidos ? ` · ${distribuidos} sorteado(s) entre ${state.servidores.length} servidores` : ''}`, 'sucesso');
  }

  // Enriquecimento assíncrono (autoria + apensados + parecer) para cada item
  enriquecerItens();

  // Marca como dirty e persiste imediatamente (auto-save tenta de novo se falhar)
  marcarSujo();
  fbSalvarPauta(state.pauta).catch(e => {
    console.warn('Firebase indisponível:', e.message);
    mostrarToast('⚠ Não foi possível salvar a pauta no Firebase', 'aviso');
  });
  return true;
}


/** Acrescenta a parsed.itens os itens que só a pauta oficial da API numera (complementarComPautaOficial). Falha da
 *  API não impede a importação: fica a pauta do PDF. Devolve quantos entraram. */
async function complementarItensPautaOficial(parsed, eventoId) {
  try {
    const j = await fetchJson(`${API_BASE}/eventos/${encodeURIComponent(eventoId)}/pauta`);
    const antes = parsed.itens.length;
    parsed.itens = complementarComPautaOficial(parsed.itens, j?.dados);
    const n = parsed.itens.length - antes;
    if (n) console.info(`[pauta] ${n} item(ns) da pauta oficial que o PDF não numera (OBJ)`);
    return n;
  } catch (e) {
    console.warn('[pauta] pauta oficial da API indisponível:', e.message);
    return 0;
  }
}

// ============================================================
//  LACUNAS DA PAUTA (detector + IA)
// ============================================================
/**
 * Detecta itens que o leitor não reconheceu e tenta recuperá-los pela IA.
 * Acrescenta os recuperados em parsed.itens (em ordem) e devolve o registro
 * que fica gravado na pauta — { faltando, recuperados, pendentes, em } — ou
 * null quando não houve lacuna.
 */
async function recuperarLacunasImportacao(texto, parsed) {
  const lac = detectarLacunasPauta(texto, parsed.itens);
  if (!lac.faltando.length) return null;
  await carregarConfig();
  let r;
  if (!state.config?.apiKey) {
    r = { recuperados: [], pendentes: lac.faltando.map(n => ({ ordem: n, motivo: 'sem chave de IA configurada para recuperar', lido: null })) };
  } else {
    mostrarToast(`Item(ns) ${lac.faltando.join(', ')} não reconhecido(s) pelo leitor — recuperando com IA…`, 'info');
    r = await recuperarLacunasPauta(lac, {
      chamarIA: async prompt => (await chamarIA({
        provedorId: state.config.provedor || 'gemini', apiKey: state.config.apiKey, modelo: state.config.modelo,
        prompt, pdfBuffers: [], opcoes: { maxSaida: 6000 },
      })).text,
      // requerimento homônimo (vários com o mesmo número) existe: a ambiguidade não é "a Câmara não confirmou"
      // 'sem-registro': a Câmara respondeu e não tem a proposição — o item entra como provisório (pauta-parser.js)
      confirmar: async ref => { try { await resolveProposicao(ref.sigla, ref.numero, ref.ano); return true; } catch (e) { return e.ambiguo ? true : e.naoEncontrada ? 'sem-registro' : false; } },
    });
  }
  // Não duplica proposição que o leitor já trouxe em outro número.
  const chaves = new Set(parsed.itens.map(i => i.chave || `${i.sigla}-${i.numero}-${i.ano}`));
  const novos = r.recuperados.filter(i => !chaves.has(i.chave || `${i.sigla}-${i.numero}-${i.ano}`));
  for (const i of r.recuperados) if (!novos.includes(i)) r.pendentes.push({ ordem: i.ordem, motivo: 'a IA leu uma proposição que já está em outro item', lido: `${i.sigla} ${i.numero}/${i.ano}` });
  parsed.itens.push(...novos);
  parsed.itens.sort((a, b) => (a.ordem ?? Infinity) - (b.ordem ?? Infinity));
  console.info(`[pauta] lacunas ${lac.faltando.join(',')}: recuperadas ${novos.map(i => i.ordem).join(',') || '—'}; pendentes ${r.pendentes.map(p => p.ordem).join(',') || '—'}`);
  return {
    faltando: lac.faltando,
    recuperados: novos.map(i => i.ordem),
    pendentes: r.pendentes.sort((a, b) => a.ordem - b.ordem),
    // Título como saiu no PDF e o desvio provável do padrão — para reportar à Câmara.
    diagnosticos: lac.diagnosticos,
    em: new Date().toISOString(),
  };
}

/** Texto para reportar a falta de padrão da pauta (botão "Copiar para reportar"). */
function textoReporteLacunas(pauta) {
  const L = pauta?.lacunas;
  if (!L || !L.diagnosticos) return '';
  const linhas = [`Pauta: ${pauta.nome || pauta.titulo || pauta.periodo || ''}${pauta.pdfNome ? ` (${pauta.pdfNome})` : ''}`,
    'Itens fora do padrão de divulgação da pauta:'];
  for (const n of L.faltando) {
    const d = L.diagnosticos[n];
    if (!d) continue;
    linhas.push(`- Item ${n}: publicado como "${d.titulo}". Motivo: ${d.motivo}.`);
  }
  return linhas.join('\n');
}

/** Aviso no topo da pauta: itens lidos pela IA e itens ainda faltando. */
function atualizarAvisoLacunas() {
  const el = document.getElementById('an-aviso-lacunas');
  if (!el) return;
  const L = state.pauta?.lacunas;
  const ordens = new Set((state.pauta?.itens || []).map(i => i.ordem));
  // Pendência resolvida (o item foi adicionado à mão) sai do aviso.
  const pend = (L?.pendentes || []).filter(p => !ordens.has(p.ordem));
  const recup = (L?.recuperados || []).filter(n => ordens.has(n));
  if (!L || L.dispensado || (!pend.length && !recup.length)) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const lista = ns => ns.length > 1 ? `${ns.slice(0, -1).join(', ')} e ${ns[ns.length - 1]}` : String(ns[0]);
  const partes = [];
  // Por que o leitor não leu: título publicado + desvio provável do padrão.
  const porque = n => {
    const d = L.diagnosticos?.[n];
    return d ? `<div style="margin:2px 0 4px 18px;font-size:11.5px;color:var(--text-dim)">Publicado como <i>“${escapeHtml(d.titulo)}”</i><br>Motivo provável: ${escapeHtml(d.motivo)}.</div>` : '';
  };
  // Lidos pela IA e ainda sem registro na Câmara entram como provisórios: o aviso diz isso, e não "confirmado".
  const provis = new Set((state.pauta?.itens || []).filter(i => i.provisorio).map(i => i.ordem));
  for (const [grupo, fim] of [[recup.filter(n => !provis.has(n)), g => `confirmado${g.length > 1 ? 's' : ''} na Câmara. Confira.`],
                              [recup.filter(n => provis.has(n)), g => `a Câmara ainda não registrou ${g.length > 1 ? 'as proposições' : 'a proposição'}: ${g.length > 1 ? 'entraram' : 'entrou'} como "aguardando registro" (veja o card).`]]) {
    if (!grupo.length) continue;
    partes.push(`🤖 <b>${grupo.length > 1 ? 'Itens' : 'Item'} ${lista(grupo)}</b> não ${grupo.length > 1 ? 'foram reconhecidos' : 'foi reconhecido'} pelo leitor da pauta e ${grupo.length > 1 ? 'foram lidos' : 'foi lido'} pela IA — ${fim(grupo)}` +
      grupo.map(n => L.diagnosticos?.[n] ? `<div style="margin-left:18px;font-size:11.5px"><b>Item ${n}</b></div>${porque(n)}` : '').join(''));
  }
  for (const p of pend) {
    partes.push(`⚠ <b>Item ${p.ordem}</b> não entrou na pauta: ${escapeHtml(p.motivo)}${p.lido ? ` (a IA leu <b>${escapeHtml(p.lido)}</b>)` : ''}. ` +
      `<button class="btn btn-outline btn-sm" data-lacuna-add="${p.ordem}" style="padding:1px 8px;font-size:11px">Adicionar à mão</button>` + porque(p.ordem));
  }
  const temDiag = L.faltando.some(n => L.diagnosticos?.[n]);
  el.innerHTML = partes.map(x => `<div>${x}</div>`).join('') +
    `<div style="margin-top:4px">` +
    (temDiag ? `<button class="btn btn-outline btn-sm" data-lacuna-reportar style="padding:1px 8px;font-size:11px" title="Copia data da pauta, títulos publicados e motivos — para reportar a falta de padrão na divulgação">📋 Copiar para reportar</button> ` : '') +
    `<button class="btn btn-ghost btn-sm" data-lacuna-dispensar style="padding:1px 8px;font-size:11px">Dispensar aviso</button></div>`;
  el.querySelector('[data-lacuna-reportar]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(textoReporteLacunas(state.pauta)); mostrarToast('Relatório copiado — cole no e-mail ou na mensagem para a Câmara.', 'sucesso'); }
    catch (e) { mostrarToast('Não consegui copiar: ' + e.message, 'erro'); }
  });
  el.style.display = '';
  el.querySelectorAll('[data-lacuna-add]').forEach(b => b.addEventListener('click', () => {
    const p = pend.find(x => x.ordem === Number(b.dataset.lacunaAdd));
    abrirModalAdicionar();
    document.getElementById('add-ordem').value = String(p.ordem);
    const m = /^([A-Z]+)\s+(\S+)\/(\d{4})$/.exec(p.lido || '');
    if (m) {
      const sel = document.getElementById('add-tipo');
      if ([...sel.options].some(o => o.value === m[1])) sel.value = m[1];
      // Número e ano só quando a leitura bateu com o texto da pauta (faltou só
      // a confirmação na Câmara); número reprovado pela conferência não entra.
      if (p.noTexto && m[2] !== 's/nº') {
        document.getElementById('add-numero').value = m[2];
        document.getElementById('add-ano').value = m[3];
      }
      atualizarCampoUrgencia();
    }
  }));
  el.querySelector('[data-lacuna-dispensar]').addEventListener('click', () => {
    L.dispensado = true;
    atualizarAvisoLacunas();
    marcarSujo();
  });
}

/**
 * Relator no formato da tela: { nome, partido, uf, data }. A Ordem do Dia que o
 * bot importava (bot/src/odd.js, até 28/10/2026) gravava só o NOME, como texto —
 * e a pauta mostrava "Relator: Dep. (undefined-undefined) — undefined" (PL
 * 68/2025 e outros). Aceita os dois formatos; campo ausente vira ''.
 */
function normalizarRelator(r) {
  if (!r) return null;
  if (typeof r === 'string') return r.trim() ? { nome: r.trim(), partido: '', uf: '', data: '' } : null;
  if (!r.nome) return null;
  return { nome: r.nome, partido: r.partido || '', uf: r.uf || '', data: r.data || '' };
}

/** "Dep. Fulana (PT-RN)", com " — data" se houver; só as partes que existem. */
function textoRelator(r, comData = false) {
  r = normalizarRelator(r);
  if (!r) return '';
  const sigla = [r.partido, r.uf].filter(Boolean).join('-');
  return `Dep. ${r.nome}${sigla ? ` (${sigla})` : ''}${comData && r.data ? ` — ${r.data}` : ''}`;
}

function normalizarItem(it) {
  return {
    ...it,
    relator: normalizarRelator(it.relator),
    // Respeita uma chave já definida pelo parser (ex.: requerimento s/nº, cuja
    // identidade deriva do projeto urgenciado); senão usa a chave padrão.
    chave: it.chave || `${it.sigla}-${it.numero}-${it.ano}`,
    enriquecimento: { status: 'pendente' }, // pendente | carregando | ok | erro
    analise:        null,
    analiseStatus:  'sem_analise',           // sem_analise | gerando | ok | erro
  };
}

/**
 * Decide sob qual id a importa\u00e7\u00e3o ser\u00e1 gravada, sem nunca apagar pauta alheia
 * em sil\u00eancio. Devolve o id a usar, ou null se o(a) analista cancelar.
 *
 * O ordinal da sess\u00e3o j\u00e1 separa as pautas do mesmo dia (ver gerarIdPauta), mas
 * ele nem sempre est\u00e1 no cabe\u00e7alho \u2014 pauta antiga, formato diferente, pauta
 * manual. Nesses casos a colis\u00e3o ainda acontece, e aqui ela vira uma escolha
 * expl\u00edcita em vez de perda de dados:
 *   \u00b7 itens IGUAIS   \u2192 \u00e9 reimporta\u00e7\u00e3o da mesma pauta (o fluxo de "reimportar
 *     depois de corrigir o parser"): confirma a substitui\u00e7\u00e3o, como sempre foi;
 *   \u00b7 itens DIFERENTES \u2192 provavelmente \u00e9 outra sess\u00e3o do mesmo dia: oferece
 *     salvar como pauta separada (padr\u00e3o), substituir, ou cancelar.
 */
async function resolverIdImportacao(idPauta, parsed, opcoes = {}) {
  let existente = null;
  try {
    const r = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(idPauta)}.json`);
    if (r.ok) existente = await r.json();
  } catch (_) { return idPauta; }   // Firebase fora do ar \u2014 segue sem a checagem
  if (!existente) return idPauta;

  const chaves = p => new Set((p.itens || []).map(it => it.chave).filter(Boolean));
  const antigas = chaves(existente);
  const novas   = chaves({ itens: parsed.itens.map(normalizarItem) });
  const iguais  = antigas.size === novas.size && [...novas].every(k => antigas.has(k));

  // Modo automático (bot): sem pergunta e sem sobrescrever. A pauta salva é a MESMA sessão — e é ela que vale —
  // quando tem os mesmos itens ou a maior parte deles (a equipe importou o PDF à mão e depois incluiu ou tirou um
  // item): antes, um item de diferença bastava para o bot criar uma segunda pauta da sessão ("…-2") e mandar ao
  // grupo o PDF dela. É OUTRA sessão — e vai para um id separado — quando veio de outra sessão oficial ou quando
  // quase nada coincide (duas sessões no mesmo dia, sem ordinal no cabeçalho).
  if (opcoes.automatico) {
    const evSalva = String(existente.sessaoOficial?.eventoId || ''), evNova = String(opcoes.eventoId || '');
    const emComum = [...novas].filter(k => antigas.has(k)).length;
    const mesmaSessao = antigas.size > 0 && !(evSalva && evNova && evSalva !== evNova)
      && (iguais || emComum >= Math.ceil(Math.min(antigas.size, novas.size) / 2));
    return mesmaSessao ? { existente: idPauta } : await proximoIdLivre(idPauta);
  }

  if (iguais) {
    return confirm(
      `J\u00e1 existe uma pauta salva para este per\u00edodo/arquivo, com os MESMOS itens.\n\n` +
      `Importar este PDF vai SOBRESCREVER a pauta existente, incluindo edi\u00e7\u00f5es ` +
      `feitas pela equipe (itens adicionados/removidos, renomea\u00e7\u00e3o, respons\u00e1veis).\n\n` +
      `Continuar e sobrescrever?`) ? idPauta : null;
  }

  const escolha = await perguntarColisaoPauta(existente, parsed);
  if (escolha === 'substituir') return idPauta;
  if (escolha === 'separada')   return await proximoIdLivre(idPauta);
  return null;
}

/**
 * Di\u00e1logo da colis\u00e3o: mostra as duas pautas lado a lado (nome, n\u00ba de itens e
 * as proposi\u00e7\u00f5es) para a escolha ser informada, n\u00e3o um "sim/n\u00e3o" \u00e0s cegas.
 * Resolve com 'separada' | 'substituir' | null (cancelado).
 */
function perguntarColisaoPauta(existente, parsed) {
  const modal = document.getElementById('modal-colisao-pauta');
  const lista = itens => (itens || []).slice(0, 12)
    .map(it => `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`).join(', ')
    + ((itens || []).length > 12 ? `, +${itens.length - 12}` : '');
  const coluna = (rotulo, titulo, itens, destaque) => `
    <div style="flex:1;min-width:200px;border:1px solid var(--borda, #333);border-left:3px solid ${destaque};border-radius:6px;padding:10px">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--text-dim);margin-bottom:4px">${rotulo}</div>
      <div style="font-weight:600;font-size:13px;margin-bottom:6px">${escapeHtml(titulo || '(sem t\u00edtulo)')}</div>
      <div style="font-size:12px;color:var(--text-dim);line-height:1.5">${(itens || []).length} itens \u00b7 ${escapeHtml(lista(itens))}</div>
    </div>`;
  document.getElementById('colisao-comparativo').innerHTML =
    coluna('J\u00e1 salva', existente.nome || existente.titulo || existente.periodo || existente.id, existente.itens, '#d68a00') +
    coluna('Sendo importada', parsed.titulo, parsed.itens, '#0a6cf0');

  modal.style.display = 'flex';
  return new Promise(resolve => {
    const fim = escolha => {
      modal.style.display = 'none';
      btnSep.removeEventListener('click', onSep);
      btnSub.removeEventListener('click', onSub);
      modal.querySelectorAll('[data-fecha="modal-colisao-pauta"]').forEach(b => b.removeEventListener('click', onCancel));
      resolve(escolha);
    };
    const btnSep = document.getElementById('btn-colisao-separada');
    const btnSub = document.getElementById('btn-colisao-substituir');
    const onSep = () => fim('separada');
    const onSub = () => fim(confirm(
      'Substituir apaga a pauta salva e as edi\u00e7\u00f5es da equipe nela (itens, renomea\u00e7\u00e3o, respons\u00e1veis).\n\nConfirma?')
      ? 'substituir' : null);
    const onCancel = () => fim(null);
    btnSep.addEventListener('click', onSep);
    btnSub.addEventListener('click', onSub);
    modal.querySelectorAll('[data-fecha="modal-colisao-pauta"]').forEach(b => b.addEventListener('click', onCancel));
  });
}

/** `02-09-2026` ocupado \u2192 `02-09-2026-2`, `-3`\u2026 O primeiro livre no Firebase. */
async function proximoIdLivre(base) {
  for (let n = 2; n <= 20; n++) {
    const cand = `${base}-${n}`;
    try {
      const r = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(cand)}.json?shallow=true`);
      if (r.ok && (await r.json()) === null) return cand;
    } catch (_) { return cand; }   // sem conseguir checar, o sufixo j\u00e1 basta
  }
  return `${base}-${Date.now()}`;
}

// O id vem do per\u00edodo (a data da sess\u00e3o). Quando h\u00e1 MAIS DE UMA sess\u00e3o no
// mesmo dia \u2014 02/09/2026 teve duas: a das 11h, com 1 item, e a 2\u00aa, com 7 \u2014, o
// per\u00edodo sozinho colide e a segunda importa\u00e7\u00e3o sobrescrevia a primeira. O
// ordinal da sess\u00e3o entra como sufixo. Como ele s\u00f3 aparece a partir da 2\u00aa
// sess\u00e3o, toda pauta j\u00e1 salva (todas primeiras sess\u00f5es) mant\u00e9m o id de sempre.
function gerarIdPauta(periodo, fileName, sessao) {
  const semId = (periodo || fileName || 'pauta').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  const ord = Number(sessao?.ordinal);
  const sufixo = Number.isFinite(ord) && ord > 1 ? `-${ord}a-sessao` : '';
  return (semId || 'pauta-' + Date.now()) + sufixo;
}

// ============================================================
//  RENDER
// ============================================================
function renderizarPauta() {
  // Descarta seleções de chaves que não existem mais (troca de pauta, remoção).
  const chavesAtuais = new Set(state.pauta.itens.map(it => it.chave));
  for (const k of state.selecionados) if (!chavesAtuais.has(k)) state.selecionados.delete(k);

  document.getElementById('pauta-titulo').textContent = state.pauta.nome || state.pauta.titulo;
  document.getElementById('btn-renomear-pauta').style.display = '';   // pauta carregada → permite renomear
  document.getElementById('pauta-meta').textContent =
    `${state.pauta.itens.length} itens · carregada em ${formatDataHora(state.pauta.uploadedAt)}`;

  const cont = document.getElementById('lista-itens');
  // A lista vai ser reconstruída: edições abertas morrem com o DOM antigo.
  // Sem esta limpeza, o estado órfão do autosave bloquearia a carga da análise
  // desse item na próxima seleção (o guard de "em edição" o pularia para sempre).
  for (const st of _autosaveState.values()) if (st.debounceId) clearTimeout(st.debounceId);
  _autosaveState.clear();
  cont.innerHTML = '';

  // Barra de seleção para o PDF (vazio = exporta todos).
  cont.insertAdjacentHTML('beforeend', `
    <div class="an-selbar">
      <span class="an-selbar-info" id="an-selbar-info"></span>
      <button class="btn btn-ghost btn-sm" id="an-sel-todos">Selecionar todos</button>
      <button class="btn btn-ghost btn-sm" id="an-sel-limpar">Limpar seleção</button>
    </div>
    <div class="an-aviso-vinculo" id="an-aviso-lacunas" style="display:none"></div>
    <div class="an-aviso-vinculo" id="an-aviso-vinculo" style="display:none"></div>`);
  atualizarAvisoLacunas();
  cont.querySelector('#an-sel-todos').addEventListener('click', () => {
    state.pauta.itens.forEach(it => state.selecionados.add(it.chave));
    document.querySelectorAll('.an-card').forEach(c => { const cb = c.querySelector('[data-role=sel-pdf]'); if (cb) { cb.checked = true; c.classList.add('sel-on'); } });
    atualizarSelecaoPdf();
  });
  cont.querySelector('#an-sel-limpar').addEventListener('click', () => {
    state.selecionados.clear();
    document.querySelectorAll('.an-card').forEach(c => { const cb = c.querySelector('[data-role=sel-pdf]'); if (cb) { cb.checked = false; c.classList.remove('sel-on'); } });
    atualizarSelecaoPdf();
  });

  // Seções, na ordem em que constam na pauta
  const rfs  = state.pauta.itens.filter(i => i.tipoCategoria === 'redacao_final');
  const reqs = state.pauta.itens.filter(i => i.tipoCategoria === 'requerimento');
  const projs = state.pauta.itens.filter(i => i.tipoCategoria === 'projeto');

  if (rfs.length) {
    cont.insertAdjacentHTML('beforeend', `<h2 class="an-secao-titulo">Redações Finais (${rfs.length})</h2>`);
    rfs.forEach(it => cont.appendChild(renderCard(it)));
  }
  if (reqs.length) {
    cont.insertAdjacentHTML('beforeend', `<h2 class="an-secao-titulo">Requerimentos de Urgência${reqs.some(i => i.sigla === 'REC') ? ' e Recursos' : ''} (${reqs.length})</h2>`);
    reqs.forEach(it => cont.appendChild(renderCard(it)));
  }
  if (projs.length) {
    cont.insertAdjacentHTML('beforeend', `<h2 class="an-secao-titulo">Projetos em Discussão (${projs.length})</h2>`);
    projs.forEach(it => cont.appendChild(renderCard(it)));
  }
  atualizarSelecaoPdf();
  atualizarAvisoVinculos();
}

// ---------- Renomear a pauta (nome editável, não-destrutivo) ----------
let _renameCancel = false;

function abrirRenomearPauta() {
  if (!state.pauta) return;
  const input = document.getElementById('pauta-rename-input');
  input.value = state.pauta.nome || state.pauta.titulo || '';
  document.getElementById('pauta-titulo').style.display = 'none';
  document.getElementById('btn-renomear-pauta').style.display = 'none';
  input.style.display = '';
  input.focus();
  input.select();
}

function fecharRenomearPauta() {
  document.getElementById('pauta-rename-input').style.display = 'none';
  document.getElementById('pauta-titulo').style.display = '';
  document.getElementById('btn-renomear-pauta').style.display = '';
}

async function salvarRenomearPauta() {
  if (!state.pauta) { fecharRenomearPauta(); return; }
  const novo = (document.getElementById('pauta-rename-input').value || '').trim();
  const atual = state.pauta.nome || state.pauta.titulo || '';
  if (novo && novo !== atual) {
    state.pauta.nome = novo;
    document.getElementById('pauta-titulo').textContent = novo;
    marcarSujo();
    try { await fbSalvarPauta(state.pauta); mostrarToast('Pauta renomeada.', 'sucesso'); }
    catch (e) { mostrarToast('Erro ao salvar o nome: ' + e.message, 'erro'); }
    atualizarSidebarPautas();
    state.historico.indice = null;   // invalida o cache da busca no histórico
  }
  fecharRenomearPauta();
}

// Atualiza o contador da barra de seleção e o rótulo do botão Exportar PDF.
// Seleção vazia = todos os itens entram no PDF (comportamento padrão).
function atualizarSelecaoPdf() {
  const n = state.selecionados.size;
  const total = state.pauta?.itens?.length || 0;
  const info = document.getElementById('an-selbar-info');
  if (info) {
    info.innerHTML = n
      ? `<b>${n}</b> de ${total} item(ns) selecionado(s) para o PDF`
      : `Nenhum item marcado — o PDF inclui <b>todos</b> os ${total}. Marque itens para exportar só eles.`;
  }
  const btn = document.getElementById('btn-exportar-pdf');
  if (btn) btn.lastChild.textContent = n ? ` Exportar PDF (${n})` : ' Exportar PDF';
}

function renderCard(it) {
  const isRF = it.tipoCategoria === 'redacao_final';
  const card = document.createElement('div');
  card.className = 'an-card';
  card.dataset.chave = it.chave;
  card.innerHTML = `
    <div class="an-card-head">
      <label class="an-card-sel" title="Incluir este item no PDF"><input type="checkbox" data-role="sel-pdf"></label>
      <div class="an-card-num">${it.ordem ?? '–'}</div>
      <div class="an-card-info">
        <div class="an-card-tipo">${tipoLabel(it.sigla)} ${it.numero}/${it.ano}${isRF ? ' · Redação Final' : ''}</div>
        <div class="an-card-ementa">${escapeHtml(it.ementa)}</div>
        <div class="an-card-meta">
          <span data-role="autor-linha">${(it.autorTexto || (it.enriquecimento?.autores || []).length) ? `<b>Autor:</b> ${htmlAutorRealcado(it)}` : ''}</span>
          ${it.relator ? `<span><b>Relator:</b> ${escapeHtml(textoRelator(it.relator, true))}</span>` : ''}
          <span data-role="urg-linha">${htmlLinhaUrgencia(it)}</span>
        </div>
        <div class="an-badges" data-rolebadges>
          ${it.temUrgencia ? `<span class="an-badge an-badge--urg">Urgência aprovada</span>` : ''}
          ${it.urgenciaCondicional ? `<span class="an-badge an-badge--neutro" title="A pauta diz &quot;SE APROVADO O REQUERIMENTO DE URGÊNCIA&quot;: a urgência ainda depende da aprovação desse requerimento">Urgência pendente de aprovação</span>` : ''}
          ${it.origemIA ? `<span class="an-badge an-badge--neutro" title="O leitor da pauta não reconheceu este item; ele foi lido pela IA no texto da pauta${it.provisorio ? ', mas a Câmara ainda não registrou a proposição' : ' e confirmado na Câmara'}. Confira número e categoria.">🤖 Lido pela IA</span>` : ''}
          <span class="an-badge an-badge--neutro" data-role="autoria-flag">Verificando autoria...</span>
        </div>
        <div class="an-prov" data-role="prov-linha" style="display:none"></div>
      </div>
    </div>
    <div class="an-card-actions">
      <button class="btn btn-primary btn-sm" data-role="btn-gerar">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 17.93V18a1 1 0 0 0-2 0v1.93A8 8 0 0 1 4.07 13H6a1 1 0 0 0 0-2H4.07A8 8 0 0 1 11 4.07V6a1 1 0 0 0 2 0V4.07A8 8 0 0 1 19.93 11H18a1 1 0 0 0 0 2h1.93A8 8 0 0 1 13 19.93z"/></svg>
        Gerar Análise
      </button>
      <button class="btn btn-outline btn-sm" data-role="btn-toggle" style="display:none">Ver análise</button>
      <button class="btn btn-outline btn-sm" data-role="btn-doc-proprio" title="Anexar o PDF ou o link do documento a analisar (quando a Câmara ainda não o tem, ou para analisar um documento específico), ou escrever a nota à mão">📎 Documento próprio</button>
      <button class="btn btn-outline btn-sm" data-role="btn-vincular" style="display:none" title="Vincular manualmente o projeto cuja urgência é pedida (útil quando a API da Câmara não resolveu)">🔗 Vincular projeto</button>
      <a class="btn btn-outline btn-sm" data-role="link-portal" target="_blank" rel="noopener" style="display:none" title="Abrir página da proposição na Câmara dos Deputados">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        Ver no portal
      </a>
      <label class="an-analista-label" title="Nome do(a) analista responsável pela nota — salvo com a análise e exibido no PDF">Responsável:
        <input type="text" class="an-analista-input" data-role="inp-analista" placeholder="nome do servidor">
      </label>
      <span class="an-analista-ok" data-role="analista-ok" title="Analista salvo">✓</span>
      <label class="an-revisado" data-role="revisado-label" title="Gere a nota para marcar a revisão">
        <input type="checkbox" data-role="chk-revisado" disabled> Revisada
      </label>
      <span class="an-analista-ok" data-role="revisado-ok" title="Revisão salva">✓</span>
      <button class="btn btn-ghost btn-sm" data-role="btn-remover" style="margin-left:auto;color:#ff8e8e" title="Remover item da pauta">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
        Remover
      </button>
    </div>
    <div class="an-analise" data-role="painel-analise">
      <div class="an-analise-head">
        <span class="an-analise-meta" data-role="analise-meta"></span>
        <button class="btn btn-outline btn-sm" data-role="btn-completar" style="display:none;color:#ffcc66" title="A análise foi truncada por limite de tokens — clique para continuar">Completar</button>
        <button class="btn btn-outline btn-sm" data-role="btn-editar">Editar</button>
        <button class="btn btn-primary btn-sm" data-role="btn-salvar-edicao" style="display:none">Salvar</button>
        <button class="btn btn-ghost btn-sm"   data-role="btn-cancelar-edicao" style="display:none">Cancelar</button>
        <span class="an-autosave-status" data-role="autosave-status" style="display:none;font-size:11px;color:#888;margin-left:6px"></span>
        <button class="btn btn-outline btn-sm" data-role="btn-reanalisar" title="Reanalisar aplicando um prompt personalizado da biblioteca">Reanalisar com IA</button>
        <button class="btn btn-outline btn-sm" data-role="btn-verificar-item" style="display:none" title="Reconsulta a tramitação e indica se o texto operativo (parecer/substitutivo/subemenda/emenda do Senado) foi superado por um documento mais recente">Verificar atualização</button>
        <button class="btn btn-outline btn-sm" data-role="btn-perguntar" title="Tirar dúvidas sobre a matéria com o Revisor (IA), com base na nota e nos documentos">💬 Pergunte ao Revisor</button>
        <button class="btn btn-whatsapp btn-sm" data-role="btn-zap" title="Copia a mensagem de WhatsApp sobre o mérito desta matéria, tirada da nota mais recente (a NTA ou a nota técnica): blocos por tema, tópicos curtos com os números. Na primeira vez a IA monta a mensagem, na sua chave; depois é só copiar. Se a nota mudar, o sistema pergunta se gera de novo. Shift+clique: gerar de novo.">WhatsApp</button>
        <button class="btn btn-outline btn-sm" data-role="btn-regerar">Regerar</button>
        <button class="btn btn-outline btn-sm" data-role="btn-parecer" style="color:#8fd0ff"
          title="Nota Técnica Analítica (NTA): estudo aprofundado da matéria, por lentes de especialista. Sob demanda: não entra no &quot;Gerar todas&quot;; um diálogo confirma provedor e modelo antes de gerar.">⚖ Nota Técnica Analítica (NTA)</button>
        <button class="btn btn-outline btn-sm" data-role="btn-abrir-parecer" style="display:none;color:#8fd0ff">📄 Abrir NTA</button>
        <button class="btn btn-outline btn-sm" data-role="btn-abrir-conferencia" style="display:none" title="Relatório de conferência da NTA (uso interno): rubrica automática, tese com evidências, o que foi descartado, modelo e consumo">🔍 Abrir conferência</button>
      </div>
      <div class="an-apelido-row" data-role="apelido-row" style="display:none">
        <label title="Descrição curta da matéria usada no índice, no PDF e nos botões de WhatsApp. Gerado por IA — edite se estiver impreciso.">Apelido</label>
        <input type="text" class="an-apelido-input" data-role="inp-apelido" placeholder="apelido curto da matéria (índice, PDF e WhatsApp)" maxlength="140">
        <button class="btn btn-outline btn-sm" data-role="btn-regerar-apelido" title="Gerar o apelido de novo pela IA (substitui o atual)">↻ Regerar</button>
        <span class="an-analista-ok" data-role="apelido-ok" title="Apelido salvo">✓</span>
      </div>
      <div class="an-analise-conteudo" data-role="analise-conteudo"></div>
      <div class="an-quill-wrap" data-role="quill-wrap" style="display:none">
        <div data-role="quill-editor"></div>
      </div>
      <div class="an-chat" data-role="chat-panel" style="display:none">
        <div class="an-chat-info">
          <span>Respostas com base na <b>nota</b> e nos <b>documentos da matéria</b> — confira sempre nos textos oficiais.</span>
          <span class="an-chat-acoes">
            <label class="an-chat-web" title="Permite ao Revisor consultar a internet (depende do modelo configurado; custo extra por busca)"><input type="checkbox" data-role="chat-web"> 🌐 acesso à internet</label>
            <button type="button" class="an-chat-limpar" data-role="chat-docs" title="Incluir no Revisor documentos da proposição que não entraram na nota">📎 Incluir mais documentos</button>
            <button type="button" class="an-chat-limpar" data-role="chat-limpar">Limpar</button>
          </span>
        </div>
        <div class="an-chat-extras" data-role="chat-extras" style="display:none"></div>
        <div class="an-chat-docs" data-role="chat-docs-panel" style="display:none"></div>
        <div class="an-chat-msgs" data-role="chat-msgs"></div>
        <div class="an-chat-input">
          <textarea class="an-chat-q" data-role="chat-q" rows="2" placeholder="Pergunte algo sobre a matéria… (Enter envia, Shift+Enter quebra linha)"></textarea>
          <button class="btn btn-primary btn-sm" data-role="chat-enviar">Enviar</button>
        </div>
      </div>
    </div>
  `;

  // MPV (Cenários 8a/8b) gera por IA como os demais projetos; a edição livre
  // fica como saída quando nenhum documento da MPV é localizado.
  const btnGerar = card.querySelector('[data-role=btn-gerar]');
  btnGerar.addEventListener('click', () => gerarAnaliseItem(it));
  card.querySelector('[data-role=btn-regerar]').addEventListener('click', () => gerarAnaliseItem(it, true));
  card.querySelector('[data-role=btn-reanalisar]').addEventListener('click', () => abrirModalReanalise(it));
  card.querySelector('[data-role=btn-verificar-item]').addEventListener('click', () => verificarAtualizacaoItemUI(it));
  card.querySelector('[data-role=btn-zap]').addEventListener('click', ev => copiarZapDoItem(it, ev.currentTarget, ev.shiftKey));
  card.querySelector('[data-role=btn-parecer]').addEventListener('click', () => gerarParecerEspecialista(it));
  card.querySelector('[data-role=btn-abrir-parecer]').addEventListener('click', () => abrirParecerSalvo(it));
  card.querySelector('[data-role=btn-abrir-conferencia]').addEventListener('click', () => abrirParecerSalvo(it, 'conferencia'));
  atualizarBotaoParecer(it, card);
  card.querySelector('[data-role=btn-toggle]').addEventListener('click', () => {
    const painel = card.querySelector('[data-role=painel-analise]');
    painel.classList.toggle('aberto');
  });
  card.querySelector('[data-role=btn-remover]').addEventListener('click', () => abrirModalRemover(it));
  // Vínculo manual do projeto da urgência — só faz sentido para requerimentos.
  const btnVinc = card.querySelector('[data-role=btn-vincular]');
  if (it.tipoCategoria === 'requerimento') btnVinc.style.display = 'inline-flex';
  btnVinc.addEventListener('click', () => abrirVincularProjeto(it));
  card.querySelector('[data-role=btn-editar]').addEventListener('click', () => entrarEdicaoAnalise(it));
  card.querySelector('[data-role=btn-doc-proprio]').addEventListener('click', () => abrirDocAnalista(it));
  atualizarBotaoDocProprio(it, card);
  card.querySelector('[data-role=btn-salvar-edicao]').addEventListener('click', () => salvarEdicaoAnalise(it));
  card.querySelector('[data-role=btn-cancelar-edicao]').addEventListener('click', () => sairEdicaoAnalise(it));
  card.querySelector('[data-role=btn-completar]').addEventListener('click', () => completarAnalise(it));

  // Analista responsável (campo livre ao lado de "Ver no portal"). Persiste no
  // documento da análise (quando existe) e no item da pauta. O "✓" pisca ao salvar.
  const inpAnalista = card.querySelector('[data-role=inp-analista]');
  const okAnalista  = card.querySelector('[data-role=analista-ok]');
  inpAnalista.value = it.analista || it.analise?.analista || '';
  inpAnalista.addEventListener('change', () => {
    const v = inpAnalista.value.trim();
    it.analista = v;
    if (it.analise) {
      it.analise.analista = v;
      fbSalvarAnalise(it)
        .then(() => { okAnalista.classList.add('show'); setTimeout(() => okAnalista.classList.remove('show'), 1500); })
        .catch(e => console.warn('Falha ao salvar analista:', e.message));
    }
    marcarSujo();
    if (state.pauta?.notaIndividual) niAoMudarResponsavel(it);
  });

  // "Revisada": o(a) responsável marca À MÃO depois de gerar e revisar a nota. Fica na própria nota
  // (it.analise.revisado = { por, em }): nota regerada ou completada volta a "não revisada".
  // SALVA NO CLIQUE (sem botão): o "✓" ao lado confirma a gravação; se ela falhar, a caixa volta ao
  // estado anterior e um aviso diz por quê — a tela nunca mostra "Revisada" sem estar salvo.
  const chkRevisado = card.querySelector('[data-role=chk-revisado]');
  const okRevisado  = card.querySelector('[data-role=revisado-ok]');
  chkRevisado.addEventListener('change', () => {
    if (!it.analise) { chkRevisado.checked = false; return; }
    const antes = it.analise.revisado;
    if (chkRevisado.checked) it.analise.revisado = { por: state.config?.nomeUsuario || it.analista || '', em: new Date().toISOString() };
    else delete it.analise.revisado;
    atualizarRevisado(it, card);
    fbSalvarAnalise(it)
      .then(() => { okRevisado.classList.add('show'); setTimeout(() => okRevisado.classList.remove('show'), 1500); })
      .catch(e => {
        if (it.analise) { if (antes) it.analise.revisado = antes; else delete it.analise.revisado; }
        atualizarRevisado(it, card);
        mostrarToast('Não foi possível salvar a revisão (a marcação foi desfeita): ' + e.message, 'erro');
      });
  });

  // Apelido da matéria (gerado por IA, editável). É a descrição curta usada no
  // índice, no PDF e nos botões de WhatsApp. Persiste na nota (it.analise.apelido)
  // e no item da sessão (it.apelido). O "✓" pisca ao salvar.
  const inpApelido = card.querySelector('[data-role=inp-apelido]');
  const okApelido  = card.querySelector('[data-role=apelido-ok]');
  inpApelido.addEventListener('change', () => {
    const v = inpApelido.value.trim();
    it.apelido = v;
    it.apelidoManual = !!v;   // digitado pela equipe: vai gravado no item da pauta (o de reserva, da ementa, não)
    if (it.analise) {
      it.analise.apelido = v;
      fbSalvarAnalise(it)
        .then(() => { okApelido.classList.add('show'); setTimeout(() => okApelido.classList.remove('show'), 1500); })
        .catch(e => console.warn('Falha ao salvar apelido:', e.message));
    }
    marcarSujo();
  });

  // Regerar o apelido pela IA (quando veio em branco ou impreciso). O apelido
  // novo entra no campo e é salvo pelo mesmo caminho da edição manual.
  const btnApelido = card.querySelector('[data-role=btn-regerar-apelido]');
  btnApelido.addEventListener('click', async () => {
    await carregarConfig();
    if (!state.config?.apiKey) { mostrarToast('Configure a chave de API no painel principal (Configurações).', 'aviso'); return; }
    const rotulo = btnApelido.textContent;
    btnApelido.disabled = true;
    btnApelido.textContent = '… gerando';
    resetAbortAll();
    try {
      const ap = await gerarApelidoIA(it, { provedorId: state.config.provedor || 'gemini', apiKey: state.config.apiKey, modelo: state.config.modelo });
      if (!ap) {
        mostrarToast('A IA não achou o conteúdo da matéria nas fontes (a ementa só cita o dispositivo alterado) — gere a nota ou escreva o apelido à mão.', 'aviso');
        return;
      }
      inpApelido.value = ap;
      inpApelido.dispatchEvent(new Event('change'));
    } catch (e) {
      if (!isAbortError(e)) { console.warn(`Apelido não gerado para ${it.chave}:`, e.message); mostrarToast('Apelido não gerado: ' + e.message, 'erro'); }
    } finally {
      btnApelido.disabled = false;
      btnApelido.textContent = rotulo;
    }
  });

  // O editor visual (Quill) é criado sob demanda em entrarEdicaoAnalise().

  // Chat "Perguntar à IA"
  card.querySelector('[data-role=btn-perguntar]').addEventListener('click', () => togglePerguntarIA(it));
  card.querySelector('[data-role=chat-enviar]').addEventListener('click', () => enviarPerguntaIA(it));
  card.querySelector('[data-role=chat-limpar]').addEventListener('click', () => limparChat(it));
  card.querySelector('[data-role=chat-docs]').addEventListener('click', () => toggleSeletorDocs(it));
  card.querySelector('[data-role=chat-web]').addEventListener('change', e => { (it._chat = it._chat || { mensagens: [], contexto: null }).web = e.target.checked; });
  card.querySelector('[data-role=chat-q]').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); enviarPerguntaIA(it); }
  });

  // Seleção para o PDF (vazio = todos). Reflete o estado e atualiza o contador.
  const selPdf = card.querySelector('[data-role=sel-pdf]');
  selPdf.checked = state.selecionados.has(it.chave);
  card.classList.toggle('sel-on', selPdf.checked);
  selPdf.addEventListener('change', () => {
    if (selPdf.checked) state.selecionados.add(it.chave);
    else state.selecionados.delete(it.chave);
    card.classList.toggle('sel-on', selPdf.checked);
    atualizarSelecaoPdf();
  });
  atualizarProvisorioCard(it, card);
  return card;
}

function atualizarLinkPortal(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const link = card.querySelector('[data-role=link-portal]');
  const id = it.enriquecimento?.idProposicao;
  if (!link || !id) return;
  link.href = `https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${id}`;
  link.style.display = 'inline-flex';
}

function tipoLabel(sigla) {
  return ({ PL: 'PL', PLP: 'PLP', PEC: 'PEC', PDL: 'PDL', MPV: 'MPV', PRC: 'PRC', REQ: 'REQ', MINUTA: 'Minuta' })[sigla] || sigla;
}

// Medida Provisória — Cenário 8.
//   8a: sem parecer da Comissão Mista (sem PLV) → a nota se baseia no texto
//       original editado pelo Executivo.
//   8b: com PLV → a nota relata as emendas acolhidas (pelo parecer) e compara
//       o PLV com o texto original.
//   "Cenário 8 (edição livre)" é o rótulo das notas manuais anteriores a
//   02/09/2026 e da saída quando nenhum documento da MPV é localizado; o
//   texto do rótulo é mantido porque há análises salvas com ele no Firebase.
// O acervo da MPV (emendas, relatório, PLV) é do Senado/Congresso — ver mpv.js.
const CENARIO_MPV    = 'Cenário 8 — Medida Provisória (edição livre)';
const CENARIO_MPV_8A = 'Cenário 8a — MPV (texto original do Executivo)';
const CENARIO_MPV_8B = 'Cenário 8b — MPV com PLV (Comissão Mista)';
// Ainda 8b, mas o PLV é PROPOSTA do(a) relator(a), não texto aprovado: o
// relatório traz o PLV anexo ao final e SEM número ("PROJETO DE LEI DE
// CONVERSÃO Nº , DE 2026" — medido na p.21 do relatório da MPV 1357/2026, de
// 02/09/2026), porque a numeração só vem quando a Comissão Mista aprova.
// A MPV voltou do Senado com emenda(s) ao PLV: a Câmara vota as emendas do Senado (17/12/2026, MPV 1393/2026).
const CENARIO_MPV_8C = 'Cenário 8c — MPV com emendas do Senado ao PLV';
const CENARIO_MPV_8B_PROPOSTO = 'Cenário 8b — MPV com PLV proposto pelo relator (Comissão Mista ainda não concluiu)';
const TIPOS_MPV = ['MPV_TEOR', 'PAR_CMMPV', 'PLV', 'RELATORIO_CMMPV'];
function ehMPV(it) {
  return it.tipoCategoria === 'projeto' && it.sigla === 'MPV';
}

// Projeto de Decreto Legislativo — Cenário 10. O texto votado é o próprio
// decreto (inteiro teor + justificação); a comissão dá a recomendação. (PDC é
// a nomenclatura antiga do PDL e aparece no dashboard compacto.)
function ehPDL(it) {
  return it.tipoCategoria === 'projeto' && (it.sigla === 'PDL' || it.sigla === 'PDC');
}
// Subtipo do PDL, derivado da ementa, para ajustar a ênfase da nota técnica.
// A forma do verbo sustar vai delimitada dos dois lados: "\bsust[ae]" casava
// "desenvolvimento SUSTEntável" e "SUSTAbilidade", e um PDL que aprova acordo
// internacional saía com o prompt inteiro de sustação de ato do Executivo.
const RE_SUSTACAO = /\bsust(?:a|ar|am|ou|ando|ad[oa]s?)\b|\bsusta[çc][ãa]o\b/;
function subtipoPDL(it) {
  const e = (it.ementa || '').toLowerCase();
  if (RE_SUSTACAO.test(e)) return 'sustacao';
  if (/acordo|tratado|conven[çc][ãa]o|protocolo|ato\s+internacional/.test(e)) return 'tratado';
  if (/outorg|concess|permiss|radiodifus|retransmiss|r[áa]dio|televis/.test(e)) return 'outorga';
  return 'generico';
}

// ============================================================
//  ENRIQUECIMENTO VIA API CÂMARA
//  Para cada item: resolve idProposicao → autores (autoria Podemos?)
//  → relacionadas (apensados, marcar quais são do Podemos)
//  → tramitações (URL do último parecer do relator).
// ============================================================
// O item ainda pertence à pauta em exibição? Trocar de pauta não cancela os
// fetches do enriquecimento anterior; esta guarda impede que um item órfão
// continue as etapas caras e escreva badges no card de um homônimo da pauta nova.
function itemAindaAtivo(it) {
  return !!state.pauta && state.pauta.itens.includes(it);
}

async function enriquecerItens() {
  for (const it of state.pauta.itens) {
    enriquecerItem(it).catch(e => {
      const msg = e?.message || String(e);
      console.warn(
        `Enriquecimento falhou para ${it.chave} (${it.sigla} ${it.numero}/${it.ano}): ${msg}`,
        '\n', e?.stack || ''
      );
      // Mantém o que já foi apurado (id, inteiro teor): falhar na autoria não
      // pode apagar o id e, com ele, a possibilidade de gerar a análise.
      it.enriquecimento = { ...(it.enriquecimento || {}), status: 'erro', erro: msg };
      atualizarBadgesCard(it);
    });
  }
}

// ============================================================
//  VÍNCULO REQUERIMENTO → PROJETO DA URGÊNCIA (três fontes)
//  O vínculo lido só do texto do PDF quebrou a cada grafia nova da Câmara
//  (12/08, 13/08, 01/09, 15/09, 13/10/2026), e em silêncio: o card virava
//  "Sem projeto associado". Agora ele é apurado em três fontes, nesta ordem
//  de prioridade:
//    1. a pauta estruturada da sessão nos Dados Abertos (/eventos/{id}/pauta,
//       campo proposicaoRelacionada_) — só existe no dia, quando a sessão é
//       criada;
//    2. a ficha do próprio requerimento (/proposicoes?siglaTipo=REQ…), cuja
//       ementa nomeia o projeto ("…regime de urgência do Projeto de Lei nº
//       1.381, de 2026") — existe desde a apresentação do REQ, antes do PDF;
//    3. o texto do PDF da pauta (o que o parser leu).
//  O vínculo feito à mão ("🔗 Vincular projeto") vale sobre todas. Fontes que
//  discordam viram aviso no card — nunca escolha calada.
// ============================================================
const mesmoAlvo = (a, b) => !!a && !!b && a.sigla === b.sigla &&
  String(a.numero) === String(b.numero) && String(a.ano) === String(b.ano);
const rotuloAlvo = a => (a ? `${a.sigla} ${a.numero}/${a.ano}` : '—');
const ROTULO_FONTE_VINCULO = { manual: 'vínculo manual', evento: 'pauta da sessão nos Dados Abertos',
  ficha: 'ficha do requerimento nos Dados Abertos', pdf: 'texto do PDF da pauta' };

/** Decide o vínculo a partir das fontes ({ manual, evento, ficha, pdf }, cada
 *  uma { sigla, numero, ano } ou null). Devolve { alvo, fonte, divergencia }:
 *  divergencia lista as fontes que apontam para outro projeto. */
function decidirVinculo(fontes) {
  const ordem = ['manual', 'evento', 'ficha', 'pdf'];
  const fonte = ordem.find(f => fontes[f]) || null;
  const alvo = fonte ? fontes[fonte] : null;
  const divergencia = alvo ? ordem.filter(f => f !== fonte && fontes[f] && !mesmoAlvo(fontes[f], alvo))
    .map(f => ({ fonte: f, alvo: fontes[f] })) : [];
  return { alvo, fonte, divergencia };
}

/** Pauta estruturada do Plenário numa data: Map 'REQ-numero-ano' → alvo.
 *  Uma consulta por data (cache); sessão ainda não criada → Map vazio. */
const _vinculosEvento = new Map();
function vinculosDoEvento(dataISO) {
  if (!dataISO) return Promise.resolve(new Map());
  if (!_vinculosEvento.has(dataISO)) {
    const p = (async () => {
      const mapa = new Map();
      const sessoes = await acharSessoesDeliberativas(dataISO);
      for (const s of sessoes) {
        const json = await fetchJson(`${API_BASE}/eventos/${s.id}/pauta`);
        for (const x of json.dados || []) {
          const p = x.proposicao_ || {}, r = x.proposicaoRelacionada_;
          if (!/^(REQ|REC)$/i.test(p.siglaTipo || '') || !r || !r.siglaTipo) continue;
          mapa.set(`${String(p.siglaTipo).toUpperCase()}-${p.numero}-${p.ano}`,
            { sigla: String(r.siglaTipo).toUpperCase(), numero: String(r.numero), ano: String(r.ano) });
        }
      }
      return mapa;
    })().catch(() => {   // falha não fica no cache — e volta MARCADA (não é "a sessão não tem o requerimento")
      _vinculosEvento.delete(dataISO);
      return Object.assign(new Map(), { falhou: true });
    });
    _vinculosEvento.set(dataISO, p);
  }
  return _vinculosEvento.get(dataISO);
}

/** Apura o vínculo de um requerimento nas três fontes e grava o resultado em
 *  it.projetoUrgenciado e it.vinculo. Devolve true se o vínculo mudou. */
async function apurarVinculoReq(it) {
  const antes = it.projetoUrgenciado ? { ...it.projetoUrgenciado } : null;
  const v = it.vinculo || {};
  if (v.fonte === 'manual') return false;
  // O que o PDF disse fica guardado à parte: depois da primeira apuração,
  // it.projetoUrgenciado já é a decisão, não a leitura do PDF.
  const pdf = 'pdf' in v ? v.pdf : (antes ? { sigla: antes.sigla, numero: String(antes.numero), ano: String(antes.ano) } : null);
  let ficha = null, fichaFalhou = false;
  if (/^\d+$/.test(String(it.numero))) {
    try { ficha = detectarProjetoUrgenciado((await resolveProposicao(it.sigla, it.numero, it.ano)).ementa); }
    // Fonte que FALHOU mantém o que ela já tinha dito: com a API e o portal fora, o vínculo apurado
    // na véspera virava null, e o auto-save gravava o requerimento sem projeto para toda a equipe
    // (revisão de 11/11/2026). Requerimento homônimo (ambíguo) não é falha de rede: fica sem ficha.
    catch (e) { fichaFalhou = true; if (!e.ambiguo) ficha = v.ficha || null; }
  }
  const mapaEvento = await vinculosDoEvento(dataPautaISO());
  const evento = mapaEvento.get(`${it.sigla}-${it.numero}-${it.ano}`) || (mapaEvento.falhou ? v.evento || null : null);
  const d = decidirVinculo({ evento, ficha, pdf });
  it.vinculo = { fonte: d.fonte, pdf, ficha, evento, divergencia: d.divergencia, fichaFalhou };
  if (d.alvo) {
    it.projetoUrgenciado = mesmoAlvo(d.alvo, antes) ? antes : { sigla: d.alvo.sigla, numero: String(d.alvo.numero), ano: String(d.alvo.ano) };
  } else {
    it.projetoUrgenciado = null;
  }
  return !mesmoAlvo(it.projetoUrgenciado, antes) && !!(it.projetoUrgenciado || antes);
}

/** Aviso no topo da lista: requerimentos que ficaram sem projeto depois das
 *  três fontes, e os que têm fontes discordando. Só conta o que já foi apurado. */
function atualizarAvisoVinculos() {
  const el = document.getElementById('an-aviso-vinculo');
  if (!el || !state.pauta) return;
  const reqs = state.pauta.itens.filter(i => i.tipoCategoria === 'requerimento' && i.vinculo);
  const sem = reqs.filter(i => !i.projetoUrgenciado);
  const div = reqs.filter(i => i.projetoUrgenciado && (i.vinculo.divergencia || []).length);
  const partes = [];
  if (sem.length) partes.push(`<b>${sem.length} requerimento(s) sem projeto vinculado</b> — nem o PDF nem os Dados Abertos o identificaram: ${sem.map(i => escapeHtml(`${i.sigla} ${i.numero}/${i.ano}`)).join(', ')}. Use 🔗 Vincular projeto no card.`);
  if (div.length) partes.push(`<b>${div.length} requerimento(s) com fontes divergentes</b> — confira no card: ${div.map(i => escapeHtml(`${i.sigla} ${i.numero}/${i.ano}`)).join(', ')}.`);
  el.innerHTML = partes.map(p => `<div>⚠ ${p}</div>`).join('');
  el.style.display = partes.length ? '' : 'none';
}

/** Redesenha a linha "Urgência p/" de um card e o aviso do topo. */
function atualizarLinhaUrgencia(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const el = card && card.querySelector('[data-role=urg-linha]');
  if (el) el.innerHTML = htmlLinhaUrgencia(it);
  atualizarAvisoVinculos();
}

/** Linha "Urgência p/" do card, com a fonte e, se houver, a divergência. */
function htmlLinhaUrgencia(it) {
  const a = it.projetoUrgenciado, v = it.vinculo || {};
  const rot = it.sigla === 'REC' ? 'Recurso sobre' : 'Urgência p/';   // o recurso é contra a apreciação conclusiva de um projeto
  if (!a) return it.tipoCategoria === 'requerimento' && it.vinculo ? `<b>${rot} </b> <span class="an-vinc-sem">projeto não identificado</span>` : '';
  // Recurso: o voto da CCJC que decide o documento da nota (ou o aviso, quando a nota cai no inteiro teor)
  const rec = it.sigla === 'REC' ? (it.enriquecimento || {}).recurso : null;
  const linhaRec = !rec ? '' : (rec.par ? ` <span class="an-vinc-fonte" title="${escapeHtml(rec.voto?.conclusao || '')}">· CCJC (PAR ${rec.par.seq}${rec.par.dataBR ? ' de ' + rec.par.dataBR : ''}): ${escapeHtml(rotuloVotoCCJC(rec))}</span>` : '')
    + (rec.aviso ? ` <span class="an-vinc-div">⚠ ${escapeHtml(rec.aviso)}</span>` : '');
  const fonte = v.fonte ? ` <span class="an-vinc-fonte" title="De onde veio o vínculo">(${escapeHtml(ROTULO_FONTE_VINCULO[v.fonte] || v.fonte)})</span>` : '';
  const div = (v.divergencia || []).length
    ? ` <span class="an-vinc-div" title="As fontes discordam — confira e, se preciso, use 🔗 Vincular projeto">⚠ ${v.divergencia.map(x => `${escapeHtml(ROTULO_FONTE_VINCULO[x.fonte] || x.fonte)} diz ${escapeHtml(rotuloAlvo(x.alvo))}`).join('; ')}</span>` : '';
  return `<b>${rot} </b> ${escapeHtml(rotuloAlvo(a))}${fonte}${div}${linhaRec}`;
}

// ============================================================
//  ITEM PROVISÓRIO: proposição que a Câmara ainda não registrou (senado-materia.js)
//  Caso do PLP 299/2026, em 17/11/2026: estava na pauta do Plenário antes de o Senado terminar de
//  votá-lo. O item entra na pauta como "aguardando registro na Câmara", com o que o Senado souber
//  (ementa, autor, situação, documentos); a análise usa os documentos do Senado; e o vínculo com a
//  Câmara é feito sozinho quando o registro aparecer (a cada carga da pauta, a cada 10 minutos com o
//  painel aberto, e no botão "Verificar registro").
// ============================================================
/** A Câmara respondeu e não tem a proposição: marca o item e consulta o Senado. */
async function tratarSemRegistro(it, alvo) {
  const antes = it.provisorio || null;
  const prov = { desde: antes?.desde || new Date().toISOString(), motivo: it.fonteSenado ? 'matéria do Senado' : 'sem registro na Câmara', ...(it.fonteSenado ? { fonteSenado: true } : {}), alvo: `${tipoLabel(alvo.sigla)} ${alvo.numero}/${alvo.ano}`, verificadoEm: new Date().toISOString() };
  if (senadoTemSigla(alvo.sigla)) {
    try { const sen = await senadoBuscar(alvo, fetchJson); if (sen) prov.senado = sen; }
    catch (e) { if (isAbortError(e)) throw e; prov.senadoErro = e.message; if (antes?.senado) prov.senado = antes.senado; }
  } else prov.semSenado = true;   // PRC, MSC, REQ, REC: não há o que consultar no Senado
  if (!itemAindaAtivo(it)) return;
  const ehReq = it.tipoCategoria === 'requerimento';
  if (prov.senado) {
    // Mesmo número não é garantia absoluta: se a ementa da pauta nada tem a ver com a do Senado, avisa.
    const cmp = senadoMesmaMateria(ehReq ? '' : it.ementa, prov.senado.ementa);
    if (!cmp.indefinido && !cmp.parecida) prov.conferir = true;
    // Completa o que a pauta não trouxe. O que foi digitado à mão não é tocado.
    if (!it.detalhesManuais) {
      if (ehReq) { if (it.projetoUrgenciado && !it.projetoUrgenciado.ementa) it.projetoUrgenciado.ementa = prov.senado.ementa; }
      else { if (!it.ementa) it.ementa = prov.senado.ementa; if (!it.autorTexto && prov.senado.autor) it.autorTexto = prov.senado.autor; }
    }
  }
  const resumo = p => p ? [p.senado?.situacao, p.senado?.ultimoAndamento?.texto, (p.senado?.documentos || []).map(d => d.url).join('|'), !!p.conferir, !!p.senadoErro].join('§') : null;
  const mudou = resumo(antes) !== resumo(prov);
  it.provisorio = prov;
  it.enriquecimento = { status: 'ok', semRegistro: true };
  atualizarBadgesCard(it);
  if (mudou) marcarSujo();
  if (!antes && !it.fonteSenado) mostrarToast(`⏳ ${prov.alvo}: a Câmara ainda não registrou a proposição — item marcado como "aguardando registro"${prov.senado ? '; dados e documentos lidos no Senado' : '; edite os detalhes à mão e anexe o documento, ou aguarde o registro'}.`, 'aviso');
}

/** A proposição apareceu na Câmara: desfaz o estado provisório, sem perder a análise já feita. */
function vincularRegistroCamara(it) {
  const prov = it.provisorio;
  if (!prov) return;
  delete it.provisorio;
  // Nota feita com documentos do Senado: fica marcada para conferência, porque o texto pode ter mudado.
  if (it.analise?.docsDoSenado) it.desatualizacao = { novos: [{ rotulo: 'registro da matéria na Câmara (a nota foi feita com documentos do Senado)', data: new Date().toISOString().slice(0, 10) }] };
  atualizarProvisorioCard(it);
  marcarSujo();
  mostrarToast(`✓ ${prov.alvo || `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`} foi registrado na Câmara — vínculo feito${it.analise?.docsDoSenado ? '; confira a nota, feita com documentos do Senado' : ''}.`, 'sucesso');
}

/** Linha do card do item provisório: o aviso, a situação no Senado e os botões. */
function atualizarProvisorioCard(it, card) {
  card = card || document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const el = card?.querySelector('[data-role=prov-linha]');
  if (!el) return;
  const prov = it.provisorio;
  if (!prov) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const id = prov.alvo || `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`;
  const sen = prov.senado;
  const doSenado = !!prov.fonteSenado;   // nota individual de matéria do Senado: não há registro na Câmara a aguardar
  el.innerHTML = (doSenado
      ? `<div>🏛 <b>${escapeHtml(NI_ROTULO_SENADO)}.</b> ${escapeHtml(sen && (sen.documentos || []).length ? `A análise usa os documentos do Senado (${sen.documentos.length}) e avisa que o texto pode mudar.` : prov.senadoErro ? `A consulta ao Senado falhou (${prov.senadoErro}). Use "Verificar registro" para tentar de novo, ou anexe o documento em "Documento próprio".` : 'O Senado não tem documento desta matéria que sirva à análise. Anexe o documento em "Documento próprio".')}</div>`
      : `<div>⏳ <b>${escapeHtml(PROVISORIO_ROTULO)}.</b> ${escapeHtml(provisorioAviso(prov, id))}</div>`) +
    (sen ? `<div style="margin-top:3px">${escapeHtml(senadoResumo(sen))}${sen.url ? ` · <a href="${escapeHtml(sen.url)}" target="_blank" rel="noopener">ver no Senado ↗</a>` : ''}</div>` : '') +
    (prov.conferir ? '<div style="margin-top:3px;color:#ffcc66">⚠ A ementa do Senado não se parece com a da pauta: confira se é a mesma matéria antes de usar os documentos.</div>' : '') +
    `<div style="margin-top:5px;display:flex;gap:6px;flex-wrap:wrap">
      <button class="btn btn-outline btn-sm" data-role="btn-prov-editar" title="Corrigir ou completar à mão a ementa, o autor e o relator deste item">✎ Editar detalhes</button>
      <button class="btn btn-outline btn-sm" data-role="btn-prov-verificar" title="Consulta de novo a Câmara e o Senado. O vínculo com a Câmara também é tentado sozinho, a cada 10 minutos e ao abrir a pauta.">↻ Verificar registro</button>
    </div>`;
  el.style.display = '';
  // ementa e autor podem ter sido completados pelo Senado
  const em = card.querySelector('.an-card-ementa'); if (em && it.ementa) em.textContent = it.ementa;
  const al = card.querySelector('[data-role=autor-linha]'); if (al && it.autorTexto) al.innerHTML = `<b>Autor:</b> ${htmlAutorRealcado(it)}`;
  el.querySelector('[data-role=btn-prov-editar]').addEventListener('click', () => abrirDetalhesItem(it));
  el.querySelector('[data-role=btn-prov-verificar]').addEventListener('click', async ev => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = '… verificando';
    try {
      await enriquecerItem(it);
      if (it.provisorio) mostrarToast(it.provisorio.fonteSenado ? `${id}: dados do Senado ${it.provisorio.senado ? 'atualizados' : 'não localizados'}.` : `${id}: ainda sem registro na Câmara${it.provisorio.senado ? '; dados do Senado atualizados' : ''}.`, 'info');
    } catch (e) { if (!isAbortError(e)) mostrarToast(`Não consegui verificar ${id}: ${e.message}`, 'erro'); }
    // o botão é redesenhado por atualizarProvisorioCard; se o item deixou de ser provisório, a linha some
  });
}

/** Editar à mão ementa, autor e relator do item (para o que a Câmara ainda não registrou). */
let _detItem = null;
function abrirDetalhesItem(it) {
  _detItem = it;
  document.getElementById('det-alvo').textContent = `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}${it.ordem ? ` — item ${it.ordem}` : ''}`;
  document.getElementById('det-ementa').value = it.ementa || '';
  document.getElementById('det-autor').value = it.autorTexto || '';
  document.getElementById('det-relator').value = it.relator ? textoRelator(it.relator, true) : '';
  document.getElementById('modal-detalhes-item').style.display = 'flex';
}
function salvarDetalhesItem() {
  const it = _detItem; if (!it) return;
  it.ementa = document.getElementById('det-ementa').value.replace(/\s+/g, ' ').trim().slice(0, 1200);
  it.autorTexto = document.getElementById('det-autor').value.replace(/\s+/g, ' ').trim().slice(0, 200);
  const rel = document.getElementById('det-relator').value.replace(/\s+/g, ' ').trim().slice(0, 160);
  // só troca o relator se o campo mudou: reescrever "Dep. Fulano (PARTIDO-UF)" como nome perderia partido e UF
  if (rel !== (it.relator ? textoRelator(it.relator, true) : '')) it.relator = normalizarRelator(rel);
  it.detalhesManuais = true;   // a consulta ao Senado não sobrescreve o que foi digitado
  document.getElementById('modal-detalhes-item').style.display = 'none';
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (card) { card.replaceWith(renderCard(it)); atualizarBadgesCard(it); if (it.analise) renderAnaliseCard(it); }
  marcarSujo();
  mostrarToast('Detalhes do item salvos.', 'sucesso');
}

// Com o painel aberto, tenta o vínculo com a Câmara a cada 10 minutos (e atualiza a situação no Senado).
if (typeof setInterval === 'function') {
  const _tProv = setInterval(() => {
    if (typeof state === 'undefined' || !state.pauta) return;
    for (const it of state.pauta.itens) if (it.provisorio && it.enriquecimento?.status !== 'carregando') enriquecerItem(it).catch(() => {});
  }, 10 * 60 * 1000);
  if (_tProv && _tProv.unref) _tProv.unref();
}

/** Selo "pode estar desatualizada" (resultado de "Verificar atualização", ou do vínculo de um item provisório). */
function _seloDesatualizada(it, cont) {
  const desat = it.desatualizacao;
  if (!desat?.novos?.length) return;
  const badge = document.createElement('span');
  badge.className = 'an-badge an-badge--desatual';
  badge.dataset.role = 'badge-extra';
  badge.title = 'Documento(s) mais recente(s) na tramitação: ' +
    desat.novos.map(n => `${n.rotulo}${n.data ? ' de ' + n.data.split('-').reverse().join('/') : ''}`).join('; ') +
    '. Considere regerar a análise.';
  badge.textContent = '⚠ Pode estar desatualizada';
  cont.appendChild(badge);
}

async function enriquecerItem(it) {
  if (!itemAindaAtivo(it)) return;
  it.enriquecimento = { status: 'carregando' };
  atualizarBadgesCard(it);

  // Requerimento: o projeto da urgência é apurado nas fontes antes de tudo
  // (o resto do enriquecimento usa esse projeto como alvo).
  if (it.tipoCategoria === 'requerimento') {
    const mudou = await apurarVinculoReq(it);
    if (!itemAindaAtivo(it)) return;
    if (mudou) marcarSujo();   // o auto-save grava a pauta
    atualizarLinhaUrgencia(it);
  }

  // Para requerimentos, o "projeto alvo" é o projeto cuja urgência é pedida.
  // Usamos esse projeto como base para autoria e apensados.
  const alvo = it.tipoCategoria === 'requerimento' && it.projetoUrgenciado
    ? it.projetoUrgenciado
    : { sigla: it.sigla, numero: it.numero, ano: it.ano };

  if (alvo.sigla === 'REQ') {
    // Requerimento sem projeto identificado — pula
    it.enriquecimento = { status: 'ok', semProjeto: true };
    atualizarBadgesCard(it);
    return;
  }
  // Notas individuais (notas-individuais.js). Texto sem número (minuta, anteprojeto): não existe em Casa
  // nenhuma; a análise é feita sobre o documento que o servidor anexar. Matéria do Senado: o mesmo número
  // pode ser OUTRA proposição na Câmara, então a Câmara nem é consultada — vale o que o Senado informar.
  if (it.textoProprio) {
    it.enriquecimento = { status: 'ok', textoProprio: true };
    atualizarBadgesCard(it);
    return;
  }
  if (it.fonteSenado) return tratarSemRegistro(it, alvo);

  // Rastreia a etapa atual para que uma falha aponte exatamente onde ocorreu.
  // prop é declarado FORA do try para continuar acessível nas buscas de parecer
  // de plenário / redação final mais abaixo.
  let etapa = 'resolveProposicao';
  let prop;
  try {
    prop = await resolveProposicao(alvo.sigla, alvo.numero, alvo.ano);
    it.enriquecimento.idProposicao = prop.id;
    it.enriquecimento.urlInteiroTeor = prop.urlInteiroTeor;
    if (it.provisorio) vincularRegistroCamara(it);   // estava aguardando registro: a Câmara agora tem a proposição
    // ementa detalhada e indexação da Câmara (só pela API; pelo portal ficam por buscar — contextoApelido)
    if (prop.ementaDetalhada != null) { it.enriquecimento.ementaDetalhada = prop.ementaDetalhada; it.enriquecimento.indexacao = prop.indexacao || ''; }
    // Para requerimento de urgência, guarda a ementa do PROJETO-ALVO no
    // projetoUrgenciado. Sem isso, o apelido era gerado a partir do texto do
    // próprio requerimento ("Requeiro urgência…") — daí o apelido errado.
    if (it.tipoCategoria === 'requerimento' && it.projetoUrgenciado && prop.ementa) {
      it.projetoUrgenciado.ementa = prop.ementa;
    }
    atualizarLinkPortal(it);

    if (!itemAindaAtivo(it)) return;  // pauta trocada durante o fetch — para aqui

    // Autoria principal
    etapa = 'autores';
    const autores = await fetchAutoresProposicao(prop.id);
    it.enriquecimento.autores = autores;
    const podeAut = autores.filter(a => a.isPodemos);
    it.enriquecimento.autoriaPodemos = podeAut.length > 0;
    // Nenhum autor do Podemos, mas algum não pôde ser consultado: o card diz
    // "não verificada" em vez de afirmar "não-Podemos".
    it.enriquecimento.autoriaIncerta = !podeAut.length && autores.some(a => a.autoriaIncerta);
    // Distingue autor principal (1º signatário, ordemAssinatura = 1) de coautor
    // (assina depois). Sem info de ordem (dados antigos), mantém o comportamento
    // antigo (autor).
    const temOrdem = autores.some(a => Number.isFinite(Number(a.ordem)));
    it.enriquecimento.autoriaPrincipalPodemos = temOrdem
      ? podeAut.some(a => Number(a.ordem) === 1)
      : podeAut.length > 0;

    // Apensados via API
    etapa = 'apensados';
    if (!itemAindaAtivo(it)) return;  // pauta trocada — evita a cadeia N+1 de relacionadas
    // Apensados só existem na API: falha aqui (API fora) não derruba a autoria
    // já apurada — o card mostrava "Autoria: não verificada" com a autoria
    // lida no portal (PL 2475/2025, 04/11/2026). Fica marcada para o
    // Reverificar; a geração tenta de novo sob demanda (escolherDocumentos).
    try {
      const apensados = await resolverApensados(prop.id, `${alvo.sigla} ${alvo.numero}/${alvo.ano}`);
      it.enriquecimento.apensados = apensados;
      it.enriquecimento.apensadosPodemos = apensados.filter(ap => ap.autoriaPodemos);
      const incertos = apensados.filter(ap => ap.autoriaIncerta).length;
      if (incertos) it.enriquecimento.apensadosFalha = `autoria de ${incertos} apensado(s) não verificada`;
      else delete it.enriquecimento.apensadosFalha;
    } catch (e) {
      if (isAbortError(e)) throw e;
      console.warn(`Apensados de ${alvo.sigla} ${alvo.numero}/${alvo.ano} não consultados:`, e.message);
      it.enriquecimento.apensadosFalha = e.message;
    }
  } catch (e) {
    // A Câmara respondeu e não tem a proposição: o item fica provisório, com o que o Senado souber dela.
    if (e.naoEncontrada && etapa === 'resolveProposicao') { await tratarSemRegistro(it, alvo); return; }
    // Anexa a etapa e a proposição-alvo à mensagem, sem perder o stack original.
    e.message = `[${etapa}] ${alvo.sigla} ${alvo.numero}/${alvo.ano}: ${e.message}`;
    throw e;
  }

  // URLs do(s) parecer(es) do relator de Plenário (para projetos)
  if (it.tipoCategoria === 'projeto') {
    try {
      it.enriquecimento.pareceresPlenario = await buscarPareceresPlenario(prop.id);
    } catch (e) {
      console.warn('Não encontrou pareceres de plenário:', e.message);
      it.enriquecimento.pareceresPlenario = { comissoes: [], prlp: null, prle: null, sbtA: null, autografo: null, prlEspecial: null, sbtAEspecial: null };
    }
  }

  // MPV: parecer da Comissão Mista (PAR), PLV e texto original — Câmara e
  // Senado/Congresso (mpv.js). Falha de fonte fica DECLARADA em `avisos`.
  if (ehMPV(it)) {
    if (!itemAindaAtivo(it)) return;
    it.enriquecimento.mpv = await resolverMPVDeclarando(it, prop.id);
  }

  // Documento da Redação Final (para itens dessa categoria)
  if (it.tipoCategoria === 'redacao_final') {
    try {
      it.enriquecimento.urlRedacaoFinal = await buscarRedacaoFinal(prop.id);
    } catch (e) {
      console.warn('Não encontrou Redação Final:', e.message);
      it.enriquecimento.urlRedacaoFinal = null;
    }
  }

  // Recurso: o último parecer da CCJC decide o documento da nota (apurarRecurso)
  if (it.sigla === 'REC' && it.tipoCategoria === 'requerimento' && it.projetoUrgenciado) {
    if (!itemAindaAtivo(it)) return;
    try { it.enriquecimento.recurso = await apurarRecurso(prop.id); }
    catch (e) { if (isAbortError(e)) throw e; console.warn('Recurso: parecer da CCJC não lido:', e.message); it.enriquecimento.recurso = { falha: true, aviso: 'parecer da CCJC não lido (' + e.message + ')' }; }
    atualizarLinhaUrgencia(it);
  }

  it.enriquecimento.status = 'ok';
  atualizarBadgesCard(it);
}

const cacheProp = state.cacheProposicao;
// Cache de detalhes de proposição (GET /proposicoes/{id}) reusado na detecção de
// apensados (cadeia de uriPropPrincipal) e no inteiro teor dos apensados.
const cacheDetalheProp = new Map();

// Siglas equivalentes na API da Câmara (nomenclatura antiga × atual): os
// decretos legislativos aparecem como PDC (antiga) ou PDL (atual) conforme a
// época, então tentamos ambas antes de desistir.
const SIGLAS_EQUIVALENTES = { PDL: ['PDL', 'PDC'], PDC: ['PDC', 'PDL'] };

// ---------- Diagnóstico de fontes ----------
// Roda NO NAVEGADOR DO ANALISTA — mede o que cada fonte responde a partir do
// ambiente real de produção (extensão + rede da Câmara), que é diferente de
// qualquer teste feito de fora. O resultado vai para a área de transferência
// para ser colado no suporte.
async function diagnosticoFontes() {
  const alvos = [
    ['API REST · lista',        `${API_BASE}/proposicoes?siglaTipo=PL&numero=1828&ano=2023&itens=1`],
    ['API REST · tramitações',  `${API_BASE}/proposicoes/2355883/tramitacoes`],
    ['API REST · autores',      `${API_BASE}/proposicoes/2355883/autores`],
    ['Portal · WS ObterProposicao', 'https://www.camara.leg.br/SitCamaraWS/Proposicoes.asmx/ObterProposicao?tipo=PL&numero=1828&ano=2023'],
    ['Portal · prop_autores',   'https://www.camara.leg.br/proposicoesWeb/prop_autores?idProposicao=2355883'],
    ['Portal · prop_pareceres', 'https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=2355883'],
    ['Portal · ficha',          'https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=2355883'],
    ['Proxy · codetabs',        'https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent('https://www.camara.leg.br/proposicoesWeb/prop_autores?idProposicao=2355883')],
    ['Proxy · worker',          'https://shrill-resonance-4d17.vinicius-const.workers.dev/?url=' + encodeURIComponent('https://www.camara.leg.br/proposicoesWeb/prop_autores?idProposicao=2355883')],
    ['Firebase',                `${FIREBASE_URL}/app_versao_atual.json`],
  ];
  const btn = document.getElementById('btn-diagnostico-fontes');
  btn.disabled = true;
  const linhas = [`SisPode ${chrome.runtime?.getManifest?.().version || '?'} · diagnóstico de fontes · ${new Date().toLocaleString('pt-BR')}`];
  for (const [nome, url] of alvos) {
    btn.textContent = `🩺 ${nome}…`;
    const t0 = Date.now();
    let resultado;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const r = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
      clearTimeout(timer);
      const corpo = await r.text();
      resultado = `HTTP ${r.status} · ${corpo.length} bytes · ${((Date.now() - t0) / 1000).toFixed(1)}s`;
    } catch (e) {
      resultado = `FALHOU: ${e.name === 'AbortError' ? 'sem resposta em 12s' : e.message} · ${((Date.now() - t0) / 1000).toFixed(1)}s`;
    }
    linhas.push(`${resultado.startsWith('HTTP 2') ? '✓' : '✗'} ${nome.padEnd(26)} ${resultado}`);
  }
  btn.disabled = false;
  btn.textContent = '🩺 Diagnóstico de fontes';
  const texto = linhas.join('\n');
  console.log('[diagnóstico]\n' + texto);
  const ok = await copiarParaAreaTransferencia(texto);
  mostrarToast(ok ? 'Diagnóstico copiado — cole na conversa do suporte.' : 'Diagnóstico no console (F12) — não consegui copiar.', ok ? 'sucesso' : 'aviso');
}

async function resolveProposicao(sigla, numero, ano) {
  const ck = `${sigla}-${numero}-${ano}`;
  if (cacheProp.has(ck)) return cacheProp.get(ck);

  const tentativas = SIGLAS_EQUIVALENTES[sigla] || [sigla];
  let hit = null, det;
  try {
    for (const s of tentativas) {
      const url = `${API_BASE}/proposicoes?siglaTipo=${encodeURIComponent(s)}&numero=${numero}&ano=${ano}&itens=100`;
      const json = await fetchJson(url);
      const dados = json.dados || [];
      hit = dados[0];
      // REQ: o mesmo número e ano existem em vários órgãos (MEDIDO em 11/11/2026: REQ 5/2026 devolve
      // 15 — sessão solene, audiência pública, moção…). O da pauta do Plenário é o de urgência; sem
      // exatamente um assim, a consulta é ambígua e NÃO escolhe (antes valia o primeiro da lista, e a
      // ementa de um homônimo podia apontar o projeto errado, com prioridade sobre o texto do PDF).
      if (s === 'REQ' && dados.length > 1) {
        const urg = dados.filter(d => /urg[êe]ncia/i.test(d.ementa || ''));
        if (urg.length !== 1) throw Object.assign(new Error(`${dados.length} requerimentos ${numero}/${ano} na Câmara — não dá para saber qual é o da pauta.`), { ambiguo: true });
        hit = urg[0];
      }
      if (hit) break;
    }
    // naoEncontrada: a API RESPONDEU e não tem a proposição (diferente de API fora do ar) — é o que permite
    // tratar o item como "aguardando registro na Câmara" em vez de erro.
    if (!hit) throw Object.assign(new Error(`Proposição ${sigla} ${numero}/${ano} não encontrada na API.`), { naoEncontrada: true });
    // Busca detalhe para pegar urlInteiroTeor e a ementa (usada no apelido do alvo)
    det = await fetchJson(`${API_BASE}/proposicoes/${hit.id}`);
  } catch (e) {
    if (e.ambiguo) throw e;   // a API respondeu; o portal teria a mesma ambiguidade
    // API de Dados Abertos fora do ar: o id e o inteiro teor saem do webservice
    // antigo, no portal (www.camara.leg.br). Com o id, pareceres, redação final
    // e documentos vêm do portal como sempre — a análise não fica bloqueada.
    const alt = await resolveProposicaoBusca(sigla, numero, ano).catch(() => null)
             || await resolveProposicaoPortal(sigla, numero, ano).catch(() => null);
    if (!alt) throw e;
    console.info(`[análise] API da Câmara falhou (${e.message}); ${sigla} ${numero}/${ano} resolvido pelo portal.`);
    cacheProp.set(ck, alt);
    return alt;
  }
  const obj = {
    id:             hit.id,
    ementa:         det.dados?.ementa || hit.ementa || '',
    urlInteiroTeor: det.dados?.urlInteiroTeor || null,
    // o conteúdo, quando a ementa só cita o dispositivo alterado (para o apelido)
    ementaDetalhada: det.dados?.ementaDetalhada || '',
    indexacao:      det.dados?.keywords || '',
  };
  cacheProp.set(ck, obj);
  return obj;
}

/** XML do webservice do portal (SitCamaraWS), com 3 tentativas: o portal também
 *  oscila (conexão recusada, 5xx) quando a API está fora e todos correm para ele. */
// Disjuntor: 504 lento ou timeout do webservice = serviço fora (05/11/2026:
// 504 depois de 30 s, três vezes por item, ~95 s até o card desistir). Nos 60 s
// seguintes as chamadas falham na hora e as outras fontes assumem.
let _wsPortalForaAte = 0;
async function fetchXmlPortal(url, tentativas = 3) {
  if (Date.now() < _wsPortalForaAte) throw new Error('webservice do portal fora do ar');
  let erro = null;
  for (let i = 0; i < tentativas; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 1000 * i));
    const t0 = Date.now();
    try {
      const r = await fetch(url, (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? { signal: AbortSignal.timeout(20000) } : {});
      if (r.status === 404) throw Object.assign(new Error('HTTP 404 no portal'), { definitivo: true });
      if (!r.ok) {
        erro = new Error(`HTTP ${r.status} no portal`);
        if (r.status >= 500 && Date.now() - t0 > 8000) { _wsPortalForaAte = Date.now() + 60000; break; }
        continue;
      }
      return new DOMParser().parseFromString(await r.text(), 'text/xml');
    } catch (e) {
      if (e.definitivo) throw e;
      erro = e;
      if (e.name === 'TimeoutError' || Date.now() - t0 > 8000) { _wsPortalForaAte = Date.now() + 60000; break; }
    }
  }
  throw erro || new Error('portal sem resposta');
}

// ---------- Busca do portal (busca-api) ----------
// O índice de proposições da busca do site da Câmara: serviço à parte da API de
// Dados Abertos e do SitCamaraWS — em 05/11/2026 os dois davam 504 e a busca
// respondia em 1 s. Aceita consulta por campo (Elasticsearch).
async function buscaPortalProposicoes(q, paginas = 1) {
  const out = [];
  for (let pagina = 1; pagina <= paginas; pagina++) {
    const r = await fetch('https://www.camara.leg.br/busca-api/api/v1/busca/proposicoes/_search', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order: 'relevancia', pagina, q }),
      ...((typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? { signal: AbortSignal.timeout(15000) } : {}),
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
const _urlTeor = cod => cod ? `https://www.camara.leg.br/proposicoesWeb/prop_mostrarintegra?codteor=${cod}` : null;

/** id, ementa e inteiro teor pela busca do portal (mesmo formato de resolveProposicao). */
async function resolveProposicaoBusca(sigla, numero, ano) {
  for (const sg of SIGLAS_EQUIVALENTES[sigla] || [sigla]) {
    const hits = await buscaPortalProposicoes(`siglaProposicao:${sg} AND numero:${parseInt(numero, 10)} AND ano:${ano}`);
    const x = hits.find(h => String(h.siglaProposicao).toUpperCase() === sg && Number(h.numero) === Number(numero) && Number(h.ano) === Number(ano));
    if (x && x.id) return { id: x.id, ementa: x.ementa || '', urlInteiroTeor: _urlTeor(x.codArquivoTeor) };
  }
  throw new Error('proposição não achada na busca do portal');
}

/** "Apensado ao PL 678/2024" / "Apensada à PEC 82/2007" → "PL 678/2024" (a situação que a busca do portal traz). */
const principalDaSituacaoPortal = sit => { const m = /^\s*apensad[oa]\s+(?:à|ao|a)\s+([A-Z]+)\s+(\d+\/\d{4})\s*$/i.exec(String(sit || '')); return m ? `${m[1].toUpperCase()} ${m[2]}` : null; };

/**
 * Filhos diretos de uma proposição na busca do portal. DOIS critérios, porque nenhum basta sozinho: o campo
 * codProposicaoApensadaPai vem 0 em parte das apensadas, e a situação ("Apensado ao PL 4983/2023") depende de
 * se saber o nome do pai. MEDIDO em 08/12/2026: o PL 4407/2026, do Dep. Duda Ramos (PODE-RR), está apensado ao
 * PL 4983/2023, que está apensado ao PL 1922/2022; só pelo campo, a árvore do PL 1922/2022 parava no PL 4983/2023,
 * e o apensado do Podemos não aparecia no card. (O módulo de Líderes já usava os dois critérios desde 10/11/2026.)
 */
async function filhosNaBuscaPortal(no) {
  const consultas = [buscaPortalProposicoes(`codProposicaoApensadaPai:${no.id}`, 5)];
  if (no.nome) consultas.push(buscaPortalProposicoes(`situacaoProposicao:"${no.nome}"`, 5).then(hs => hs.filter(x => principalDaSituacaoPortal(x.situacaoProposicao) === no.nome)));
  return (await Promise.all(consultas)).flat();
}

/** Árvore de apensados pela busca do portal, nível a nível. `rotulo` é o nome da proposição ("PL 1922/2022"), quando se sabe. */
async function fetchApensadosBusca(idProp, rotulo = '') {
  const vistos = new Set([Number(idProp)]), out = [];
  let nivel = [{ id: Number(idProp), nome: String(rotulo || '').replace(/\s+/g, ' ').trim().toUpperCase() }];
  for (let prof = 0; prof < 6 && nivel.length && out.length < 60; prof++) {
    const filhos = (await Promise.all(nivel.map(filhosNaBuscaPortal))).flat();
    nivel = [];
    for (const x of filhos) {
      if (!x.id || vistos.has(x.id)) continue;
      vistos.add(x.id);
      nivel.push({ id: x.id, nome: `${String(x.siglaProposicao || '').toUpperCase()} ${x.numero}/${x.ano}` });
      out.push({ id: x.id, siglaTipo: String(x.siglaProposicao || ''), numero: String(x.numero), ano: String(x.ano), ementa: x.ementa || '', urlInteiroTeor: _urlTeor(x.codArquivoTeor) });
    }
  }
  return out;
}

/** Webservice antigo do portal (SitCamaraWS/ObterProposicao): id, ementa e
 *  inteiro teor — o mesmo codteor da API, com o domínio antigo (camara.gov.br). */
async function resolveProposicaoPortal(sigla, numero, ano) {
  const xml = await fetchXmlPortal(`https://www.camara.leg.br/SitCamaraWS/Proposicoes.asmx/ObterProposicao?tipo=${encodeURIComponent(sigla)}&numero=${numero}&ano=${ano}`);
  const txt = tag => (xml.getElementsByTagName(tag)[0]?.textContent || '').trim();
  const id = parseInt(txt('idProposicao'), 10);
  if (!id) throw new Error('portal sem idProposicao');
  const link = txt('LinkInteiroTeor');
  return {
    id,
    ementa:         txt('Ementa'),
    urlInteiroTeor: link ? link.replace(/^https?:\/\/www\.camara\.gov\.br\//i, 'https://www.camara.leg.br/') : null,
  };
}

async function fetchAutoresProposicao(idProp) {
  let json;
  try {
    json = await fetchJson(`${API_BASE}/proposicoes/${idProp}/autores`);
  } catch (e) {
    // API fora do ar: lista de autores pela página do portal.
    const alt = await fetchAutoresPortal(idProp).catch(() => null);
    if (!alt) throw e;
    console.info(`[análise] autores de ${idProp} lidos no portal (API: ${e.message}).`);
    return alt;
  }
  const autores = json.dados || [];

  // Para autores que são deputados, busca partido atual
  const out = [];
  for (const a of autores) {
    const m = (a.uri || '').match(/\/deputados\/(\d+)/);
    if (m) {
      const idDep = m[1];
      const info  = await fetchInfoDeputado(idDep);
      // Falha na consulta NÃO é "não é do Podemos": fica registrada como
      // autoria não verificada, para o card não afirmar o que não apurou.
      const falhou = !!(info && info.falhou);
      const j = falhou ? { isPodemos: false, incerta: true, exPodemos: false } : juizoPodemos(info);
      out.push({
        idDeputado: idDep,
        nome:       a.nome || info?.nome,
        siglaPartido: info?.siglaPartido,
        siglaUf:    info?.siglaUf,
        tipo:       a.tipo,
        ordem:      a.ordemAssinatura,   // 1 = 1º signatário (autor principal); >1 = coautor
        proponente: a.proponente,
        isPodemos:  j.isPodemos,
        autoriaIncerta: j.incerta,
        ...(j.exPodemos ? { exPodemos: true, ultimaLegislatura: info.ultimaLegislatura || null } : {}),
      });
    } else {
      out.push({ nome: a.nome, tipo: a.tipo, ordem: a.ordemAssinatura, proponente: a.proponente, isPodemos: false });
    }
  }
  return out;
}

async function fetchInfoDeputado(idDep) {
  if (state.cacheAutoria.has(idDep)) return state.cacheAutoria.get(idDep);
  try {
    const json = await fetchJson(`${API_BASE}/deputados/${idDep}`);
    const us   = json.dados?.ultimoStatus || {};
    const leg  = Number(us.idLegislatura) || null;
    const info = {
      nome:        us.nome || json.dados?.nomeCivil,
      siglaPartido: us.siglaPartido,
      siglaUf:     us.siglaUf,
      ultimaLegislatura: leg,
      // sem a legislatura na ficha, não se afirma que o partido é o de hoje
      ...(leg ? (leg < legislaturaHoje() ? { foraDaLegislatura: true } : {}) : { legislaturaIncerta: true }),
    };
    state.cacheAutoria.set(idDep, info);
    return info;
  } catch (e) {
    // API fora: partido ATUAL pela lista de deputados em exercício do portal.
    const port = await deputadoPortal(idDep);
    if (port) return port;
    // Um 429 ou 5xx transitório num único deputado não pode contaminar a
    // sessão inteira: a falha NÃO é cacheada (a próxima geração tenta de novo)
    // e volta marcada, para o chamador não a ler como "não é do Podemos".
    console.warn(`Não consegui consultar o deputado ${idDep}:`, e.message);
    return { falhou: true };
  }
}

// ---------- Autoria pelo portal (fallback da API de Dados Abertos) ----------
// Deputados em exercício com o partido ATUAL (webservice SitCamaraWS/
// ObterDeputados, uma chamada para os 513). O id (ideCadastro) é o mesmo da API.
// Cacheado só o sucesso: falha volta a tentar na próxima consulta.
// Uma consulta em voo por vez: os itens da pauta enriquecem em paralelo e cada
// um baixava a lista (350 KB) antes de o cache existir — sob carga, parte falhava.
let _deputadosPortal = null;
function deputadosEmExercicioPortal() {
  if (!_deputadosPortal) _deputadosPortal = _baixarDeputadosPortal().catch(e => { _deputadosPortal = null; throw e; });
  return _deputadosPortal;
}
// Cópia no Firebase da lista de deputados em exercício: o partido ATUAL só vem
// da API ou do SitCamaraWS; com os dois fora (05/11/2026), vale a última cópia
// (gravada a cada leitura bem-sucedida; aceita até 45 dias — troca de partido
// fora da janela é rara, e a tela avisa a fonte).
const _CACHE_DEPUTADOS = `${FIREBASE_URL}/cache_camara/deputados_exercicio.json`;
let _cacheDeputadosGravado = false;
async function _baixarDeputadosPortal() {
  let mapa;
  try {
    mapa = await _baixarDeputadosWs();
  } catch (e) {
    const c = await fetch(_CACHE_DEPUTADOS).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!c || !Array.isArray(c.lista) || Date.now() - Date.parse(c.em) > 45 * 86400000) throw e;
    console.info(`[análise] deputados em exercício pela cópia de ${c.em} (portal: ${e.message}).`);
    return new Map(c.lista.map(([id, nome, partido, uf]) => [String(id), { nome, siglaPartido: partido, siglaUf: uf, fonte: 'portal' }]));
  }
  if (!_cacheDeputadosGravado) {
    _cacheDeputadosGravado = true;
    fetch(_CACHE_DEPUTADOS, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ em: new Date().toISOString(), lista: [...mapa].map(([id, d]) => [id, d.nome, d.siglaPartido, d.siglaUf]) }) }).catch(() => {});
  }
  return mapa;
}
async function _baixarDeputadosWs() {
  const xml = await fetchXmlPortal('https://www.camara.leg.br/SitCamaraWS/Deputados.asmx/ObterDeputados');
  const mapa = new Map();
  for (const d of xml.getElementsByTagName('deputado')) {
    const t = tag => (d.getElementsByTagName(tag)[0]?.textContent || '').trim();
    if (t('ideCadastro')) mapa.set(t('ideCadastro'), { nome: t('nomeParlamentar') || t('nome'), siglaPartido: t('partido'), siglaUf: t('uf'), fonte: 'portal' });
  }
  if (mapa.size < 400) throw new Error(`lista de deputados do portal incompleta (${mapa.size})`);
  return mapa;
}

/** Partido atual de UM deputado pelo portal: primeiro a lista de quem está em
 *  exercício; fora dela (ex-deputado), SitCamaraWS/ObterDetalhesDeputado, cujo
 *  partidoAtual equivale ao ultimoStatus da API. Null se o portal não responder. */
const _deputadoPortalCache = new Map();
async function deputadoPortal(idDep) {
  const id = String(idDep);
  const emExercicio = (await deputadosEmExercicioPortal().catch(() => null))?.get(id);
  if (emExercicio) return emExercicio;
  if (!_deputadoPortalCache.has(id)) {
    const pr = _detalheDeputadoPortal(id).then(info => { if (!info) _deputadoPortalCache.delete(id); return info; });
    _deputadoPortalCache.set(id, pr);   // falha sai do cache: a próxima consulta tenta de novo
  }
  return _deputadoPortalCache.get(id);
}
async function _detalheDeputadoPortal(id) {
  // 1º a página do deputado (www.camara.leg.br/deputados/{id}): HTML comum,
  // no ar quando API e SitCamaraWS caem (05/11/2026); traz "Partido: PODE - SP"
  // de quem está em exercício e o ÚLTIMO partido de quem saiu — que não é o de
  // hoje (o Sargento Alexandre segue "PODE" na página, já no Avante). Fora de
  // exercício, a legislatura vem do webservice: só a da legislatura em curso
  // vale como partido atual (suplente ou licenciado); a de antes, não.
  const pag = await _deputadoPaginaPortal(id);
  if (pag && pag.emExercicio) return pag;
  const url = `${FIREBASE_URL}/cache_camara/deputados_detalhe/${encodeURIComponent(id)}.json`;
  const comLeg = o => ({ ...o, ...(o.ultimaLegislatura ? (o.ultimaLegislatura < legislaturaHoje() ? { foraDaLegislatura: true } : {}) : { legislaturaIncerta: true }) });
  const info = await _detalheDeputadoWs(id);
  if (info) { fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...info, em: new Date().toISOString() }) }).catch(() => {}); return comLeg(info); }
  if (pag) return { ...pag, legislaturaIncerta: true };   // fora de exercício e sem a legislatura: partido atual não verificado
  const c = await fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);
  return c && c.siglaPartido ? comLeg({ nome: c.nome, siglaPartido: c.siglaPartido, siglaUf: c.siglaUf, ultimaLegislatura: c.ultimaLegislatura || null, fonte: 'portal' }) : null;
}
async function _deputadoPaginaPortal(id) {
  try {
    const html = await fetchHtmlCamara(`https://www.camara.leg.br/deputados/${encodeURIComponent(id)}`);
    if (!html) return null;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style').forEach(n => n.remove());
    const txt = (doc.body?.textContent || '').replace(/\s+/g, ' ');
    const m = txt.match(/Partido:\s*([A-Za-zÀ-ÿ]{2,20})\s*-\s*([A-Z]{2})\b/);
    if (!m) return null;
    const nome = (doc.querySelector('h1, .nome-deputado')?.textContent || '').replace(/\s+/g, ' ').trim();
    return { nome, siglaPartido: m[1], siglaUf: m[2], emExercicio: !/N[ãa]o est[áa] em exerc[íi]cio/i.test(txt), fonte: 'portal' };
  } catch (_) { return null; }
}
async function _detalheDeputadoWs(id) {
  try {
    const xml = await fetchXmlPortal(`https://www.camara.leg.br/SitCamaraWS/Deputados.asmx/ObterDetalhesDeputado?ideCadastro=${id}&numLegislatura=`);
    // Um bloco <Deputado> POR LEGISLATURA, cada um com o partido daquela época
    // (Lourival Gomes: PODE na 55ª, PP na 56ª): vale o da legislatura mais recente.
    const num = d => parseInt(d.getElementsByTagName('numLegislatura')[0]?.textContent, 10) || 0;
    const dep = [...xml.getElementsByTagName('Deputado')].sort((a, b) => num(b) - num(a))[0];
    const sigla = (dep?.getElementsByTagName('partidoAtual')[0]?.getElementsByTagName('sigla')[0]?.textContent || '').trim();
    if (!sigla) return null;
    const t = tag => (dep.getElementsByTagName(tag)[0]?.textContent || '').trim();
    return { nome: t('nomeParlamentarAtual') || t('nomeCivil'), siglaPartido: sigla, siglaUf: t('ufRepresentacaoAtual'), ultimaLegislatura: num(dep) || null, fonte: 'portal' };
  } catch (_) { return null; }
}

/**
 * Autores pela página do portal (prop_autores), no mesmo formato de
 * fetchAutoresProposicao. A ordem da lista é a de assinatura (1º = autor).
 * O partido impresso na página é o DA ÉPOCA da autoria — o atual vem de
 * deputadoPortal(); só fica "não verificado" quem o portal não informar.
 */
async function fetchAutoresPortal(idProp) {
  const html = await fetchHtmlCamara(`https://www.camara.leg.br/proposicoesWeb/prop_autores?idProposicao=${idProp}`);
  if (!html) throw new Error('página de autores do portal indisponível');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lis = [...doc.querySelectorAll('#content ul li')].filter(li => li.textContent.trim());
  if (!lis.length) throw new Error('página de autores do portal sem autores');
  return Promise.all(lis.map(async (li, i) => {
    const nomeTxt = li.textContent.replace(/\s+/g, ' ').trim();
    const nome = nomeTxt.replace(/\s+-\s+[^-]+\/[A-Z]{2}$/, '');
    const m = (li.querySelector('a')?.getAttribute('href') || '').match(/\/deputados\/(\d+)/);
    if (!m) return { nome, tipo: '', ordem: i + 1, proponente: i === 0 ? 1 : 0, isPodemos: false, fonte: 'portal' };
    const info = await deputadoPortal(m[1]);
    const j = info ? juizoPodemos(info) : { isPodemos: false, incerta: true, exPodemos: false };
    return {
      idDeputado: m[1], nome: info?.nome || nome, siglaPartido: info?.siglaPartido, siglaUf: info?.siglaUf,
      tipo: 'Deputado', ordem: i + 1, proponente: i === 0 ? 1 : 0,
      isPodemos: j.isPodemos,
      autoriaIncerta: j.incerta,
      ...(j.exPodemos ? { exPodemos: true, ultimaLegislatura: info.ultimaLegislatura || null } : {}),
      fonte: 'portal',
    };
  }));
}

async function fetchApensados(idProp, rotulo = '') {
  try {
    return await fetchApensadosApi(idProp);
  } catch (e) {
    // API fora (ou detalhe de alguma relacionada sem resposta): árvore de apensadas pelo portal, pelas DUAS vias
    // (busca e webservice), somadas. Antes valia a primeira que respondesse, e a busca, sozinha, devolvia a árvore
    // pela metade sem acusar nada (PL 1922/2022, 08/12/2026: com a API em HTTP 429, faltou o apensado do Podemos).
    const [busca, ws] = await Promise.all([fetchApensadosBusca(idProp, rotulo).catch(() => null), fetchApensadosPortal(idProp).catch(() => null)]);
    if (!busca && !ws) throw e;
    const porId = new Map();
    for (const x of [...(busca || []), ...(ws || [])]) {
      const id = Number(x.id), ja = porId.get(id);
      porId.set(id, ja ? { ...x, ...ja, ementa: ja.ementa || x.ementa, urlInteiroTeor: ja.urlInteiroTeor || x.urlInteiroTeor } : x);
    }
    console.info(`[análise] apensados de ${idProp} lidos no portal (API: ${e.message}); busca: ${busca ? busca.length : 'falhou'}, webservice: ${ws ? ws.length : 'falhou'}.`);
    return [...porId.values()];
  }
}

/** Proposição pelo id no webservice do portal (SitCamaraWS/ObterProposicaoPorID). */
async function obterProposicaoPortal(id) {
  const xml = await fetchXmlPortal(`https://www.camara.leg.br/SitCamaraWS/Proposicoes.asmx/ObterProposicaoPorID?IdProp=${id}`);
  const raiz = xml.documentElement;
  const txt = tag => ([...raiz.children].find(c => c.tagName === tag)?.textContent || '').trim();
  const nome = txt('nomeProposicao').match(/^(\S+)\s+(\d+)\/(\d{4})/);
  const link = txt('LinkInteiroTeor');
  const apensadas = [...(raiz.getElementsByTagName('apensadas')[0]?.getElementsByTagName('codProposicao') || [])]
    .map(c => Number(c.textContent.trim())).filter(Boolean);
  return {
    id: Number(txt('idProposicao')) || Number(id),
    siglaTipo: nome?.[1] || '', numero: nome?.[2] || '', ano: nome?.[3] || '',
    ementa: txt('Ementa'),
    urlInteiroTeor: link ? link.replace(/^https?:\/\/www\.camara\.gov\.br\//i, 'https://www.camara.leg.br/') : null,
    apensadas,
  };
}

/**
 * Apensados pelo portal: o bloco <apensadas> do webservice já traz a árvore da
 * principal (inclusive a apensada à apensada); percorre também as apensadas de
 * cada uma, sem repetir, para cobrir cadeias. Mesmo formato de fetchApensadosApi.
 */
async function fetchApensadosPortal(idProp) {
  const alvo = await obterProposicaoPortal(idProp);
  const vistos = new Set([Number(idProp)]);
  const fila = [...alvo.apensadas];
  const out = [];
  while (fila.length && out.length < 60) {
    const id = fila.shift();
    if (vistos.has(id)) continue;
    vistos.add(id);
    const d = await obterProposicaoPortal(id);
    out.push({ id: d.id, siglaTipo: d.siglaTipo, numero: d.numero, ano: d.ano, ementa: d.ementa, urlInteiroTeor: d.urlInteiroTeor });
    fila.push(...d.apensadas);
  }
  return out;
}

async function fetchApensadosApi(idProp) {
  const json = await fetchJson(`${API_BASE}/proposicoes/${idProp}/relacionadas`);
  const relacionadas = json.dados || [];
  if (!relacionadas.length) return [];

  // O endpoint /relacionadas nem sempre traz o tipo de relação (descricaoRelacao
  // costuma vir vazia), então não dá para filtrar apensamento por texto. A marca
  // confiável está no DETALHE de cada proposição: situação "Tramitando em
  // Conjunto" + uriPropPrincipal apontando para a cadeia de apensamento. Como o
  // apensamento pode ser em cadeia (A apensada a B, B apensada à principal),
  // resolvemos a RAIZ de cada candidata seguindo uriPropPrincipal até o topo e
  // só consideramos apensadas as que compartilham a mesma raiz da nossa matéria.
  const idDaUri = uri => uri ? Number(String(uri).split('/').pop()) : null;
  // Detalhe que não veio NÃO pode virar "não é apensada" (a lista sairia
  // incompleta em silêncio): a falha sobe e fetchApensados cai no portal.
  const detalhe = async (id) => {
    if (cacheDetalheProp.has(id)) return cacheDetalheProp.get(id);
    const d = (await fetchJson(`${API_BASE}/proposicoes/${id}`)).dados || null;
    cacheDetalheProp.set(id, d);
    return d;
  };
  const raiz = async (id, depth = 0) => {
    if (depth > 6) return id;
    const pai = idDaUri((await detalhe(id))?.uriPropPrincipal);
    return pai ? raiz(pai, depth + 1) : id;
  };

  const raizAlvo = await raiz(Number(idProp));
  const apensados = [];
  for (const r of relacionadas) {
    const d = await detalhe(r.id);
    if (!d) continue;
    const sit = ((d.statusProposicao || {}).descricaoSituacao || '').toLowerCase();
    const temPrincipal = !!d.uriPropPrincipal;
    if (!temPrincipal && !sit.includes('conjunto') && !sit.includes('apens')) continue;
    if (await raiz(r.id) !== raizAlvo) continue;   // pertence a outra cadeia
    apensados.push({
      id:             r.id,
      siglaTipo:      r.siglaTipo,
      numero:         r.numero,
      ano:            r.ano,
      ementa:         r.ementa || d.ementa,
      urlInteiroTeor: d.urlInteiroTeor || null,
    });
  }
  return apensados;
}

// Resolve os apensados de uma proposição já com a autoria de cada um (para
// marcar quais são do Podemos). Usado pelo enriquecimento e, sob demanda, por
// escolherDocumentos — assim o resumo do apensado sai mesmo que a nota seja
// gerada antes de o enriquecimento assíncrono terminar.
async function resolverApensados(idProp, rotulo = '') {
  const apensados = await fetchApensados(idProp, rotulo);
  for (const ap of apensados) {
    try {
      const aps = await fetchAutoresProposicao(ap.id);
      ap.autores = aps;
      ap.autoriaPodemos = aps.some(a => a.isPodemos);
      // nenhum autor do Podemos, mas algum não pôde ser consultado: fica NÃO VERIFICADA
      ap.autoriaIncerta = !ap.autoriaPodemos && aps.some(a => a.autoriaIncerta);
    } catch (e) {
      // "Não consegui apurar" não é "não é do Podemos": quem chama marca o item para o ↻ Reverificar
      // (antes o apensado sumia do selo, da nota e da mensagem, sem aviso — revisão de 11/11/2026).
      ap.autoriaPodemos = false;
      ap.autoriaIncerta = true;
    }
  }
  return apensados;
}

/**
 * Busca os pareceres do Relator de Plenário (PRLP e PRLE) da proposição.
 * Faz scraping da página "Histórico de Pareceres, Substitutivos e Votos"
 * (prop_pareceres_substitutivos_votos) — fonte canônica que lista PRLP /
 * PRLE explicitamente, ao contrário do endpoint /tramitacoes da API REST.
 */
// Considera válida a resposta se parece a página real da Câmara (e não uma
// página de erro/JSON que um proxy possa devolver com HTTP 200).
function _htmlCamaraValido(html) {
  if (!html || html.length < 500) return false;
  return html.includes('proposicoesWeb')
      || html.includes('prop_mostrarintegra')
      || html.includes('filename=')
      || /<!doctype html|<html[\s>]/i.test(html.slice(0, 600));
}

// Tira os atributos de evento (onclick="", onkeypress="" …) do HTML da Câmara
// antes de ele ir ao DOMParser: os links de inteiro teor da página de pareceres
// vêm com `onclick=""`, e o Chrome registrava "Executing inline event handler
// violates … Content Security Policy" em chrome://extensions a cada leitura
// (28/10/2026, buscarPareceresPlenario). Nada era executado — era só ruído no
// registro de erros —, e a leitura não usa esses atributos.
function semEventosInline(html) {
  // Só dentro das tags, atributo por atributo: um valor entre aspas é lido
  // inteiro, então "… onda=1" dentro de um title não vira atributo.
  return String(html).replace(/<[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>/g, tag =>
    tag.replace(/(\s+)([^\s=>"'\/]+)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"']+))?/g, (m, _esp, nome) => (/^on/i.test(nome) ? '' : m)));
}

// Baixa o HTML de uma página do portal da Câmara. As páginas proposicoesWeb
// nem sempre enviam cabeçalhos CORS, então o fetch direto pode falhar — nesse
// caso tentamos o codetabs e, por fim, o worker próprio (como os demais
// módulos do app). Retorna o HTML válido ou null se todas as vias falharem.
async function fetchHtmlCamara(url) {
  // Respeita o "Parar tudo": os fetches são abortáveis e, uma vez abortado,
  // não adianta tentar as demais vias.
  const signal = _abortAll.signal;
  const vias = [
    ['direto',   () => fetch(url, { redirect: 'follow', signal })],
    ['codetabs', () => fetch('https://api.codetabs.com/v1/proxy?quest=' + encodeURIComponent(url), { signal })],
    ['worker',   () => fetch('https://shrill-resonance-4d17.vinicius-const.workers.dev/?url=' + encodeURIComponent(url), { signal })],
  ];
  for (const [nome, tentar] of vias) {
    if (signal.aborted) break;
    try {
      const r = await tentar();
      const html = r.ok ? await r.text() : '';
      if (r.ok && _htmlCamaraValido(html)) return semEventosInline(html);
      console.debug(`[análise] página Câmara via ${nome}: status=${r.status} len=${html.length} (inválido)`);
    } catch (e) {
      if (isAbortError(e)) break;
      console.debug(`[análise] página Câmara via ${nome}: erro ${e.message}`);
    }
  }
  console.warn('[análise] não foi possível obter a página da Câmara (direto, codetabs e worker):', url);
  return null;
}

async function buscarPareceresPlenario(idProp) {
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  const html = await fetchHtmlCamara(`${base}prop_pareceres_substitutivos_votos?idProposicao=${idProp}`);
  // `falha: true` distingue "página não veio" de "proposição sem pareceres" —
  // quem verifica atualização precisa saber que NÃO conseguiu olhar a fonte,
  // em vez de tratar a falha como página vazia (e concluir "em dia").
  if (!html) return { comissoes: [], prlp: null, prle: null, sbtA: null, autografo: null, prlEspecial: null, sbtAEspecial: null, falha: true };

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const candidatos = [];
  for (const tr of doc.querySelectorAll('tr')) {
    const tds = tr.querySelectorAll('td');
    if (tds.length < 3) continue;

    // 1ª coluna: sigla — ex.: "PRLP 3 => PL 699/2023", "SBT-A 1 CCJC => PL .../...",
    // "AA 1 MESA => PL .../..." (AA = Autógrafo, texto aprovado pela Câmara),
    // "PAR 1 CCJC" (parecer da comissão), "PRL 6 CCJC" (parecer do relator de
    // comissão). SBT-A = substitutivo adotado por comissão (cenários 2 e 4).
    const siglaCellTxt = (tds[0].textContent || '').trim().replace(/\s+/g, ' ');
    const siglaMatch = siglaCellTxt.match(/^(SBT-A|PRLP|PRLE|AA|PAR|PRL)\s+(\d+)(?:\s+([A-Za-zÀ-Ú0-9]+))?/i);
    if (!siglaMatch) continue;

    // Procura coluna com data dd/mm/yyyy em qualquer célula (geralmente a 3ª)
    let dataBR = null;
    for (const td of tds) {
      const m = (td.textContent || '').match(/\b(\d{2}\/\d{2}\/\d{4})\b/);
      if (m) { dataBR = m[1]; break; }
    }

    // Link para inteiro teor — em qualquer célula
    const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
    let linkUrl = a ? a.getAttribute('href') : null;
    if (!linkUrl || linkUrl.startsWith('javascript:')) continue;
    // Resolve URLs relativas (href pode vir como "prop_mostrarintegra?..." ou
    // "../proposicoesWeb/...") usando a URL da página como base.
    try { linkUrl = new URL(linkUrl, base).toString(); } catch (_) { continue; }

    // Sigla do colegiado/comissão (ex.: CCJC, CSPCCO) quando for uma sigla de
    // letras (não o próprio tipo da proposição, ex.: "PEC00619", nem "MESA").
    const dono = (siglaMatch[3] || '').toUpperCase();
    const comissao = /^[A-ZÀ-Ú]{2,12}$/.test(dono) && !/^(PL|PLP|PEC|PDL|PDC|MPV|PRC|REQ|MSC|MESA)$/.test(dono) ? dono : null;
    // Comissão Especial: a sigla-dona é o código compacto da própria proposição
    // (ex.: "PEC00619" = PEC 6/2019; "PL629902" = PL 6299/2002; "PL233823" =
    // PL 2338/2023). Ocorre em PECs (onde é o parecer de mérito operativo) e em
    // certos PLs/PLPs (onde é mais uma etapa, ao lado do parecer de plenário).
    const especial = /^(PEC|PLP|PL)\d{3,}$/.test(dono);

    candidatos.push({
      sigla:      siglaMatch[1].toUpperCase(),
      sequencial: parseInt(siglaMatch[2], 10),
      comissao,
      especial,
      dataBR,
      data:       dataBR ? dataBR.split('/').reverse().join('-') : null,
      url:        linkUrl,
    });
  }

  // Mais recente primeiro (por data, depois por sequencial como desempate)
  candidatos.sort((a, b) =>
    (b.data || '').localeCompare(a.data || '') ||
    ((b.sequencial || 0) - (a.sequencial || 0))
  );

  // Um parecer por comissão por onde a proposição tramitou: usa o PRL (parecer
  // do relator) mais recente; só recorre ao PAR quando a comissão não tiver
  // nenhum PRL. candidatos já está em ordem decrescente de data.
  const porComissao = new Map();
  for (const c of candidatos) {
    if (c.sigla !== 'PAR' && c.sigla !== 'PRL') continue;
    // Comissões permanentes (sigla de letras) e a Comissão Especial (sigla =
    // código compacto da proposição). A Especial entra sob uma chave própria.
    const chave = c.comissao || (c.especial ? '__especial__' : null);
    if (!chave) continue;
    const prev = porComissao.get(chave);
    if (!prev || (c.sigla === 'PRL' && prev.sigla !== 'PRL')) {
      porComissao.set(chave, { ...c, comissao: c.comissao || 'Comissão Especial', especial: !!c.especial });
    }
  }
  // O PRL é o parecer que o(a) relator(a) APRESENTA; a comissão só o aprova quando sai o PAR (parecer da
  // comissão) ou o SBT-A (substitutivo adotado). CASO REAL (PL 294/2015, 19/11/2026): só havia PRL na CSSF
  // (2021) e na CPASF (2026, retirado de pauta), o programa chamou os dois de "Parecer da Comissão" e a
  // nota escreveu que as comissões "aprovaram um substitutivo". `votado: false` = há PRL sem PAR/SBT-A
  // da mesma comissão na data dele ou depois.
  for (const [chave, pc] of porComissao) {
    const daMesma = c => (c.comissao || (c.especial ? '__especial__' : null)) === chave;
    // A data do PRL é a da APRESENTAÇÃO do parecer, não a da aprovação. CASOS REAIS (19/11/2026): PL 2559/2022
    // (PRL de 20/03/2025, substitutivo adotado em 02/09/2025) e PL 2819/2020 (PRL de 03/10/2025, adotado em 2026):
    // as notas disseram que a comissão "aprovou em" na data do PRL. Guarda-se a data da deliberação — a do PAR,
    // de preferência; sem ele, a do SBT-A.
    const posterior = c => daMesma(c) && (!pc.data || !c.data || c.data >= pc.data);
    const deliberacao = candidatos.find(c => posterior(c) && c.sigla === 'PAR') || candidatos.find(c => posterior(c) && c.sigla === 'SBT-A');
    pc.votado = pc.sigla === 'PAR' || !!deliberacao;
    if (deliberacao?.dataBR) { pc.votadoEm = deliberacao.dataBR; pc.votadoPor = deliberacao.sigla; }
  }
  const comissoes = Array.from(porComissao.values())
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''));

  return {
    comissoes,
    prlp:        candidatos.find(c => c.sigla === 'PRLP')  || null,
    prle:        candidatos.find(c => c.sigla === 'PRLE')  || null,
    sbtA:        candidatos.find(c => c.sigla === 'SBT-A') || null,
    autografo:   candidatos.find(c => c.sigla === 'AA')    || null,
    // Último PRL (parecer do relator) da Comissão Especial — operativo p/ PECs.
    prlEspecial:  candidatos.find(c => c.sigla === 'PRL'   && c.especial) || null,
    // Substitutivo adotado pela Comissão Especial (texto consolidado da PEC).
    sbtAEspecial: candidatos.find(c => c.sigla === 'SBT-A' && c.especial) || null,
  };
}

/**
 * Localiza, na página de emendas da proposição, a Emenda/Substitutivo do
 * Senado (EMS — cenários 6/7) e a Subemenda Substitutiva de Plenário (SSP —
 * cenário 5) mais recentes. Retorna { ems, ssp } com a URL do inteiro teor de
 * cada uma (ou null). Varre subst=0 e subst=1 (as emendas podem estar em
 * qualquer das duas listas).
 */
async function buscarEmendasSenadoESSP(idProp) {
  const out = { ems: null, ssp: null };
  if (!idProp) return out;
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  for (const subst of [0, 1]) {
    const html = await fetchHtmlCamara(`${base}prop_emendas?idProposicao=${idProp}&subst=${subst}`);
    // `falha: true` distingue "página não veio" de "sem emendas do Senado", como em
    // buscarPareceresPlenario: sem a marca, a falha ficava em cache como "sem EMS" e o projeto que
    // voltou do Senado era analisado sobre o texto anterior (revisão de 11/11/2026).
    if (!html) { out.falha = true; continue; }
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const tr of doc.querySelectorAll('tr')) {
      const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
      if (!a) continue;
      let href = a.getAttribute('href');
      if (!href || href.startsWith('javascript:')) continue;
      try { href = new URL(href, base).toString(); } catch (_) { continue; }

      const fn      = decodeURIComponent(href).replace(/\+/g, ' ');
      const rowTxt  = (tr.textContent || '').replace(/\s+/g, ' ');
      const codteor = (href.match(/codteor=(\d+)/i) || [])[1];
      const seq     = codteor ? parseInt(codteor, 10) : 0;
      const dataBR  = (rowTxt.match(/\b(\d{2}\/\d{2}\/\d{4})\b/) || [])[1] || null;

      // EMS: filename "EMS ..." ou linha com "Senado Federal"/"Emenda/Substitutivo do Senado".
      const isEMS = /filename=\s*EMS\b/i.test(fn) || /senado\s+federal/i.test(rowTxt)
                 || /emenda.{0,3}substitutivo\s+do\s+senado/i.test(rowTxt);
      // SSP: filename "SSP ..." ou linha com "Subemenda Substitutiva".
      const isSSP = /filename=\s*SSP\b/i.test(fn) || /subemenda\s+substitutiva/i.test(rowTxt);

      if (isEMS && (!out.ems || seq > out.ems.seq)) out.ems = { url: href, seq, dataBR, data: parseDataBR(dataBR) };
      if (isSSP && (!out.ssp || seq > out.ssp.seq)) out.ssp = { url: href, seq, dataBR, data: parseDataBR(dataBR) };
    }
    if (out.ems && out.ssp) break; // ambos achados — não precisa varrer subst=1
  }
  return out;
}

// ---------- Listagem de TODOS os documentos (para o seletor do Revisor) ----------
// Lista todas as linhas do Histórico de Pareceres (não só as operativas).
async function listarDocsPareceres(idProp) {
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  const html = await fetchHtmlCamara(`${base}prop_pareceres_substitutivos_votos?idProposicao=${idProp}`);
  if (!html) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  for (const tr of doc.querySelectorAll('tr')) {
    const tds = tr.querySelectorAll('td');
    if (tds.length < 3) continue;
    const m = (tds[0].textContent || '').trim().replace(/\s+/g, ' ')
      .match(/^(SBT-A|PRLP|PRLE|AA|PAR|PRL)\s+(\d+)(?:\s+([A-Za-zÀ-Ú0-9]+))?/i);
    if (!m) continue;
    const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
    let href = a ? a.getAttribute('href') : null;
    if (!href || href.startsWith('javascript:')) continue;
    try { href = new URL(href, base).toString(); } catch (_) { continue; }
    let dataBR = null;
    for (const td of tds) { const dm = (td.textContent || '').match(/\b(\d{2}\/\d{2}\/\d{4})\b/); if (dm) { dataBR = dm[1]; break; } }
    const dono = (m[3] || '').toUpperCase();
    const comissao = /^[A-ZÀ-Ú]{2,12}$/.test(dono) && !/^(PL|PLP|PEC|PDL|PDC|MPV|PRC|REQ|MSC|MESA)$/.test(dono) ? dono : null;
    const especial = /^(PEC|PLP|PL)\d{3,}$/.test(dono);
    const sigla = m[1].toUpperCase();
    const nome  = sigla === 'AA' ? 'Autógrafo' : sigla;
    const orgao = comissao || (especial ? 'Comissão Especial' : (sigla === 'AA' ? 'Mesa' : 'Plenário'));
    out.push({ rotulo: `${nome} ${m[2]} — ${orgao}${dataBR ? ' · ' + dataBR : ''}`, url: href });
  }
  return out;
}

// Lista todas as emendas (página de emendas, subst=0 e 1).
async function listarEmendas(idProp) {
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  const out = [], vistos = new Set();
  for (const subst of [0, 1]) {
    const html = await fetchHtmlCamara(`${base}prop_emendas?idProposicao=${idProp}&subst=${subst}`);
    if (!html) continue;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const tr of doc.querySelectorAll('tr')) {
      const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
      if (!a) continue;
      let href = a.getAttribute('href');
      if (!href || href.startsWith('javascript:')) continue;
      try { href = new URL(href, base).toString(); } catch (_) { continue; }
      if (vistos.has(href)) continue; vistos.add(href);
      const fn = (() => { try { return decodeURIComponent(href).replace(/\+/g, ' '); } catch (_) { return href; } })();
      const fnm = (fn.match(/filename=([^&;]+)/i) || [])[1] || '';
      const rowTxt = (tr.textContent || '').replace(/\s+/g, ' ').trim();
      const dataBR = (rowTxt.match(/\b(\d{2}\/\d{2}\/\d{4})\b/) || [])[1] || '';
      let rotulo = (fnm.trim() || rowTxt.slice(0, 50))
        .replace(/\.(pdf|docx?|html?)$/i, '')
        .replace(/\s*=>.*$/, '')          // remove "=> PL .../..." do filename
        .trim().slice(0, 70) || 'Emenda';
      out.push({ rotulo: `${rotulo}${dataBR ? ' · ' + dataBR : ''}`, url: href });
    }
  }
  return out;
}

// Agrega os documentos da proposição que NÃO entraram na nota, por fonte.
async function listarDocumentosDisponiveis(it) {
  const enr = it.enriquecimento || {};
  const usados = new Set((it.analise?.documentos || []).map(d => d.url));
  const grupos = { Pareceres: [], Emendas: [], Textos: [] };
  if (enr.urlInteiroTeor)  grupos.Textos.push({ rotulo: 'Inteiro teor da proposição', url: enr.urlInteiroTeor });
  if (enr.urlRedacaoFinal) grupos.Textos.push({ rotulo: 'Redação Final', url: enr.urlRedacaoFinal });
  if (enr.idProposicao) {
    try { grupos.Pareceres = await listarDocsPareceres(enr.idProposicao); } catch (e) { console.warn('listarDocsPareceres:', e.message); }
    try { grupos.Emendas   = await listarEmendas(enr.idProposicao);     } catch (e) { console.warn('listarEmendas:', e.message); }
  }
  // Remove os já usados na nota e duplicatas por URL.
  const vistos = new Set();
  for (const k of Object.keys(grupos)) {
    grupos[k] = grupos[k].filter(d => d.url && !usados.has(d.url) && !vistos.has(d.url) && vistos.add(d.url));
  }
  return grupos;
}

/**
 * Localiza o documento da Redação Final na ficha de tramitação da proposição.
 * Procura na caixa "Documentos Anexos e Referenciados" o link cujo filename
 * começa com "REDACAO FINAL" (ou variação com Ç/cedilha). Retorna a URL
 * absoluta ou null se não encontrar.
 */
async function buscarRedacaoFinal(idProp) {
  const url = `https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${idProp}`;
  const html = await fetchHtmlCamara(url);
  if (!html) return null;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const candidatos = doc.querySelectorAll('a[href*="prop_mostrarintegra"]');
  for (const a of candidatos) {
    const href = a.getAttribute('href') || '';
    // O filename do link costuma vir como "REDACAO FINAL <SIGLA> <NUM>/<ANO>".
    // Casa também variações com Ç/Ã/cedilha e %20 já decodificados.
    const decoded = (() => { try { return decodeURIComponent(href); } catch (_) { return href; } })();
    if (!/filename=\s*REDA[ÇC][ÃA]?O\s+FINAL\b/i.test(decoded)) continue;
    let linkUrl = href;
    if (linkUrl.startsWith('javascript:')) continue;
    try {
      linkUrl = new URL(linkUrl, 'https://www.camara.leg.br/proposicoesWeb/').toString();
    } catch (_) { continue; }
    return linkUrl;
  }
  return null;
}

// ============================================================
//  RECURSO CONTRA APRECIAÇÃO CONCLUSIVA (REC)
// ============================================================
// O recurso leva ao Plenário um projeto que as comissões aprovaram (ou
// rejeitaram) em caráter conclusivo. A nota analisa o texto que as comissões
// aprovaram, lido no ÚLTIMO PARECER APROVADO DA CCJC (o PAR):
//  · voto só pela constitucionalidade, juridicidade e técnica legislativa →
//    o inteiro teor do projeto original;
//  · aprovação "na forma do Substitutivo da Comissão X" (com ou sem mérito na
//    CCJC) → o SBT-A da Comissão X, com a redação original para o cotejo;
//  · aprovação com emendas de outra comissão → o inteiro teor e o parecer
//    dessa comissão (onde estão as emendas);
//  · parecer contrário (inconstitucionalidade, injuridicidade, rejeição) ou
//    nenhum parecer da CCJC → o inteiro teor, com aviso no card.
// O parecer da CCJC vai sempre junto. MEDIDO em 03/11/2026 (pauta do dia):
// REC 68/2019 → PL 2.334/2019 ("opinou pela constitucionalidade, juridicidade
// e técnica legislativa") e REC 19/2022 → PL 3.083/2019 ("concluiu pela
// constitucionalidade, juridicidade, técnica legislativa e, no mérito, pela
// aprovação … na forma do Substitutivo da Comissão de Trabalho…").

/** A conclusão do PAR: "A Comissão …, em reunião …, opinou/concluiu pela …" até "nos termos do Parecer". */
function conclusaoParecerComissao(texto) {
  const t = String(texto || '').replace(/\s+/g, ' ');
  const m = t.match(/\b(?:opinou|concluiu|manifestou-se|deliberou)\b(?:\s+unanimemente)?\s+(?:pel[ao]s?\b[\s\S]*?)(?=,?\s+nos\s+termos\s+d[oa]|\.\s+(?:Estiveram|Registr|Compareceram|Sala\s+d)|$)/i);
  return m ? m[0].trim() : '';
}

/**
 * O voto aprovado pela CCJC e o documento que ele aponta.
 * comissoes: [{ sigla, nome }] (das linhas "Parecer de Comissão" da página de pareceres).
 * Devolve { tipo: 'cjtl'|'substitutivo'|'emendas'|'contrario'|'indefinido', comissao, conclusao }.
 */
function votoCCJC(texto, comissoes = []) {
  const conclusao = conclusaoParecerComissao(texto);
  const c = semAcento(conclusao).toLowerCase();
  const out = (tipo, comissao = null) => ({ tipo, comissao, conclusao });
  if (!c) return out('indefinido');
  if ((/pel[ao]s?\s+(?:inconstitucionalidade|injuridicidade)/.test(c) && !/pela\s+constitucionalidade/.test(c))
      || /merito,?\s+pela\s+rejeicao/.test(c)) return out('contrario');
  // A comissão citada: pelo nome por extenso (o mais longo primeiro — "de
  // Trabalho, de Administração…" contém vírgulas) ou pela sigla.
  const citada = palavra => {
    const lista = comissoes.slice().sort((a, b) => (b.nome || '').length - (a.nome || '').length);
    for (const k of lista) {
      const nome = semAcento(k.nome || '').toLowerCase();
      if ((nome && c.includes(`${palavra} da ${nome}`)) || (nome && c.includes(`${palavra} adotado pela ${nome}`))
          || new RegExp(`${palavra}s?\\s+d[ao]\\s+${k.sigla.toLowerCase()}\\b`).test(c)) return k.sigla;
    }
    return null;
  };
  if (/substitutivo/.test(c)) return out('substitutivo', citada('substitutivo') || 'CCJC');
  if (/\b(?:sub)?emendas?\b/.test(c)) return out('emendas', citada('emenda') || 'CCJC');
  if (/constitucionalidade/.test(c)) return out('cjtl');
  return out('indefinido');
}

/** Linhas da página "Pareceres, substitutivos e votos": { sigla, seq, dono, nome, dataBR, data, url }. */
function linhasPareceresCamara(html) {
  const base = 'https://www.camara.leg.br/proposicoesWeb/';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  for (const tr of doc.querySelectorAll('tr')) {
    const tds = [...tr.querySelectorAll('td')].map(td => (td.textContent || '').replace(/\s+/g, ' ').trim());
    if (tds.length < 3) continue;
    const m = tds[0].match(/^([A-Z]{2,5}(?:-A)?)\s+(\d+)\s+([A-Za-zÀ-Ú0-9]+)/);
    if (!m) continue;
    const a = tr.querySelector('a[href*="prop_mostrarintegra"], a[href*="codteor"]');
    let url = a ? a.getAttribute('href') : null;
    if (!url || url.startsWith('javascript:')) continue;
    try { url = new URL(url, base).toString(); } catch (_) { continue; }
    const dataBR = (tds.join(' ').match(/\b(\d{2}\/\d{2}\/\d{4})\b/) || [])[1] || null;
    out.push({ sigla: m[1].toUpperCase(), seq: parseInt(m[2], 10), dono: m[3].toUpperCase(), nome: tds[3] || '',
      dataBR, data: dataBR ? dataBR.split('/').reverse().join('-') : null, url });
  }
  return out;
}

/** Texto de um documento da Câmara: PDF (pdf.js) ou a página HTML dos pareceres antigos. */
async function textoDocumentoCamara(buf) {
  const ini = new Uint8Array(buf.slice(0, 5));
  if (String.fromCharCode(...ini) === '%PDF-') return { pdf: true, texto: await extrairTextoPdf(buf.slice(0)) };
  // Os PAR antigos (2019) vêm em HTML windows-1252.
  const html = new TextDecoder('windows-1252').decode(buf);
  return { pdf: false, texto: new DOMParser().parseFromString(html, 'text/html').body?.textContent || '' };
}

/**
 * Apura o recurso: o último PAR da CCJC, o voto e o documento que ele aponta.
 * Devolve { par, docCCJC, voto, alvo, aviso } ou { falha: true }.
 */
async function apurarRecurso(idProp) {
  const html = await fetchHtmlCamara(`https://www.camara.leg.br/proposicoesWeb/prop_pareceres_substitutivos_votos?idProposicao=${idProp}`);
  if (!html) return { falha: true, aviso: 'a página de pareceres da Câmara não respondeu' };
  const linhas = linhasPareceresCamara(html);
  const recente = l => l.slice().sort((a, b) => (b.data || '').localeCompare(a.data || '') || b.seq - a.seq)[0] || null;
  const par = recente(linhas.filter(l => l.sigla === 'PAR' && l.dono === 'CCJC'));
  if (!par) return { par: null, voto: null, aviso: 'sem parecer aprovado da CCJC — a nota usa o inteiro teor' };
  const { pdf, texto } = await textoDocumentoCamara(await baixarPdf(par.url));
  const comissoes = linhas.filter(l => l.sigla === 'PAR' && /^Comiss/i.test(l.nome)).map(l => ({ sigla: l.dono, nome: l.nome }));
  const voto = votoCCJC(texto, comissoes);
  // O PAR antigo em HTML não vai à IA (ela só lê PDF): vai o parecer do relator que a CCJC adotou.
  const docCCJC = pdf ? { ...par, rotulo: `Parecer aprovado da CCJC (PAR ${par.seq}${par.dataBR ? ' de ' + par.dataBR : ''})` }
    : (() => {
      const prl = recente(linhas.filter(l => l.sigla === 'PRL' && l.dono === 'CCJC' && (!par.data || !l.data || l.data <= par.data)));
      return prl ? { ...prl, rotulo: `Parecer do Relator na CCJC (PRL ${prl.seq}${prl.dataBR ? ' de ' + prl.dataBR : ''}), aprovado pela Comissão${par.dataBR ? ' em ' + par.dataBR : ''}` } : null;
    })();
  const nomeDe = sg => (comissoes.find(k => k.sigla === sg) || {}).nome || sg;
  let alvo = null, aviso = '';
  if (voto.tipo === 'substitutivo') {
    const sbt = recente(linhas.filter(l => l.sigla === 'SBT-A' && l.dono === voto.comissao));
    if (sbt) alvo = { tipo: 'SBT_A', url: sbt.url, rotulo: `Substitutivo adotado pela ${nomeDe(voto.comissao)} (SBT-A ${sbt.seq}${sbt.dataBR ? ' de ' + sbt.dataBR : ''}) — o texto aprovado, apontado no parecer da CCJC` };
    else aviso = `o parecer da CCJC aponta o substitutivo da ${voto.comissao}, mas o SBT-A não foi localizado — a nota usa o inteiro teor`;
  } else if (voto.tipo === 'emendas' && voto.comissao !== 'CCJC') {
    const pc = recente(linhas.filter(l => l.sigla === 'PRL' && l.dono === voto.comissao));
    if (pc) alvo = { tipo: 'PARECER_COMISSAO', url: pc.url, rotulo: `Parecer da Comissão ${voto.comissao}${pc.dataBR ? ' de ' + pc.dataBR : ''} — emendas apontadas no parecer da CCJC` };
  } else if (voto.tipo === 'contrario') {
    aviso = 'parecer da CCJC contrário (inconstitucionalidade, injuridicidade ou rejeição) — a nota usa o inteiro teor';
  } else if (voto.tipo === 'indefinido') {
    aviso = 'não consegui ler o voto no parecer da CCJC — a nota usa o inteiro teor';
  }
  return { par: { seq: par.seq, dataBR: par.dataBR, url: par.url }, docCCJC: docCCJC && { url: docCCJC.url, rotulo: docCCJC.rotulo }, voto, alvo, aviso };
}

/** O voto da CCJC numa frase curta, para o card. */
function rotuloVotoCCJC(r) {
  const v = r && r.voto;
  if (!v) return '';
  return { cjtl: 'só constitucionalidade, juridicidade e técnica legislativa', contrario: 'contrário',
    substitutivo: `na forma do Substitutivo da ${v.comissao}`, emendas: `com emendas${v.comissao !== 'CCJC' ? ' da ' + v.comissao : ''}`,
    indefinido: 'voto não identificado' }[v.tipo] || '';
}

function parseDataBR(s) {
  const m = (s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

// ---------- Reverificar (enriquecimento que falhou) ----------
// Falha de fonte (API da Câmara fora do ar, deputado não consultado) deixa a
// autoria "não verificada". Reverificar refaz o enriquecimento do item, sem
// recarregar a pauta nem tocar nas análises.
const enriquecimentoFalhou = it => !!(it.enriquecimento && (it.enriquecimento.status === 'erro' || it.enriquecimento.autoriaIncerta || it.enriquecimento.apensadosFalha));

function anexarBotaoReverificar(it, flag) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-outline btn-sm';
  b.dataset.role = 'badge-extra';           // removido junto com os badges ao recompor
  b.style.cssText = 'padding:1px 8px;font-size:11px';
  b.textContent = '↻ Reverificar';
  b.title = 'Consultar a Câmara de novo para este item';
  b.addEventListener('click', async () => {
    b.disabled = true; b.textContent = 'Reverificando…';
    const ok = await reverificarItem(it);
    mostrarToast(ok ? `✓ ${tipoLabel(it.sigla)} ${it.numero}/${it.ano} verificado` : `A Câmara ainda não respondeu para o ${tipoLabel(it.sigla)} ${it.numero}/${it.ano} — tente mais tarde.`, ok ? 'sucesso' : 'aviso');
  });
  flag.after(b);
}

async function reverificarItem(it) {
  if (typeof _apiCamaraForaAte !== 'undefined') _apiCamaraForaAte = 0;  // tentativa pedida: ignora a pausa da API
  _wsPortalForaAte = 0;
  const antes = it.enriquecimento || {};
  try {
    await enriquecerItem(it);
  } catch (e) {
    // Mantém o que a verificação anterior já tinha apurado (id, inteiro teor…).
    it.enriquecimento = { ...antes, ...(it.enriquecimento || {}), status: 'erro', erro: e?.message || String(e) };
    atualizarBadgesCard(it);
  }
  return !enriquecimentoFalhou(it);
}

async function reverificarFalhas() {
  const btn = document.getElementById('btn-reverificar-falhas');
  const alvos = (state.pauta?.itens || []).filter(enriquecimentoFalhou);
  if (!alvos.length) return atualizarBotaoReverificar();
  btn.disabled = true;
  let feitos = 0;
  btn.textContent = `↻ Reverificando 0/${alvos.length}…`;
  await _mapLimit(alvos, 2, async it => {
    await reverificarItem(it);
    btn.textContent = `↻ Reverificando ${++feitos}/${alvos.length}…`;
  });
  btn.disabled = false;
  const restam = alvos.filter(enriquecimentoFalhou).length;
  atualizarBotaoReverificar();
  mostrarToast(restam ? `${alvos.length - restam} de ${alvos.length} verificados; ${restam} ainda sem resposta da Câmara.` : `✓ ${alvos.length} item(ns) verificados.`, restam ? 'aviso' : 'sucesso');
}

/** O botão da barra só aparece quando há item com verificação falha. */
function atualizarBotaoReverificar() {
  const btn = document.getElementById('btn-reverificar-falhas');
  if (!btn || btn.disabled) return;   // em andamento: o próprio laço atualiza
  const n = (state.pauta?.itens || []).filter(enriquecimentoFalhou).length;
  btn.style.display = n ? '' : 'none';
  btn.textContent = `↻ Reverificar falhas (${n})`;
}

function atualizarBadgesCard(it) {
  atualizarBotaoReverificar();
  // Item de uma pauta que já foi trocada: não escreve no card (o seletor por
  // data-chave poderia casar com um item homônimo da pauta atual).
  if (!itemAindaAtivo(it)) return;
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const cont = card.querySelector('[data-rolebadges]');
  if (!cont) return;

  const flag = cont.querySelector('[data-role=autoria-flag]');
  // Remove badges de apensados/podemos prévios para recompor
  cont.querySelectorAll('[data-role=badge-extra]').forEach(b => b.remove());
  flag.title = '';

  const enr = it.enriquecimento;
  if (!enr || enr.status === 'pendente' || enr.status === 'carregando') {
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = enr?.status === 'carregando' ? 'Verificando autoria...' : 'Aguardando verificação';
    return;
  }
  // Proposição que a Câmara ainda não registrou: não há autoria nem apensados a apurar lá.
  if (enr.textoProprio) {   // nota individual de texto sem número: nada a apurar na Câmara
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = 'Texto sem número';
    flag.title = 'Minuta, anteprojeto ou outro texto que ainda não tem número: a análise é feita sobre o documento anexado em "Documento próprio".';
    return;
  }
  if (it.provisorio) {
    flag.className = it.provisorio.fonteSenado ? 'an-badge an-badge--rel' : 'an-badge an-badge--desatual';
    flag.textContent = it.provisorio.fonteSenado ? '🏛 ' + NI_ROTULO_SENADO : '⏳ ' + PROVISORIO_ROTULO;
    flag.title = it.provisorio.fonteSenado ? 'Nota individual de matéria que tramita no Senado: os dados e os documentos vêm de lá.' : provisorioAviso(it.provisorio, it.provisorio.alvo);
    atualizarProvisorioCard(it, card);
    _seloDesatualizada(it, cont);
    return;
  }
  atualizarProvisorioCard(it, card);   // deixou de ser provisório: a linha some
  if (enr.status === 'erro') {
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = 'Autoria: não verificada';
    flag.title = `A consulta à Câmara falhou: ${enr.erro || 'erro desconhecido'}`;
    anexarBotaoReverificar(it, flag);
    return;
  }
  if (enr.semProjeto) {
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = 'Sem projeto associado';
    return;
  }

  if (enr.autoriaPodemos) {
    flag.className = 'an-badge an-badge--pode';
    flag.textContent = `★ ${rotuloAutoriaPodemos(it)} Podemos`;
  } else if (enr.autoriaIncerta) {
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = 'Autoria: não verificada';
    flag.title = 'A consulta ao cadastro do(a) deputado(a) na API da Câmara falhou. Use ↻ Reverificar para tentar outra vez.';
    anexarBotaoReverificar(it, flag);
  } else {
    flag.className = 'an-badge an-badge--neutro';
    flag.textContent = 'Autoria: não-Podemos';
  }
  if (!enr.autoriaIncerta && (enr.autores || []).some(a => a.fonte === 'portal')) {
    flag.title = 'Autoria conferida no portal da Câmara (a API de Dados Abertos não respondeu); partido atual pelo cadastro de deputados do portal.';
  }
  if (enr.apensadosFalha && !enr.autoriaIncerta) {
    // Autoria apurada, apensados não (só a API os informa): botão para tentar de novo.
    flag.title = (flag.title ? flag.title + ' ' : '') + `Apensados não verificados por inteiro (${enr.apensadosFalha}) — use ↻ Reverificar.`;
    anexarBotaoReverificar(it, flag);
  }

  // Relatoria do Podemos em Plenário (badge azul claro)
  if (relatoriaPodemos(it)) {
    const badge = document.createElement('span');
    badge.className = 'an-badge an-badge--rel';
    badge.dataset.role = 'badge-extra';
    badge.textContent = 'R · Relatoria Podemos em Plenário';
    cont.appendChild(badge);
  }

  // Atualiza a linha "Autor:" com o nome do(s) deputado(s) do Podemos em
  // negrito + sublinhado (o card inicial é renderizado antes do enriquecimento).
  const autorLinha = card.querySelector('[data-role=autor-linha]');
  if (autorLinha && (it.autorTexto || (enr.autores || []).length)) {
    autorLinha.innerHTML = `<b>Autor:</b> ${htmlAutorRealcado(it)}`;
  }

  // Apensados Podemos — com sufixo de acolhimento (status sensível, só na tela)
  const statusAcolh = it.analise?.apensadosStatus || {};
  for (const ap of (enr.apensadosPodemos || [])) {
    const auts = (ap.autores || []).filter(a => a.isPodemos).map(a => a.nome).join(', ');
    const nivel = statusAcolh[`${ap.numero}-${ap.ano}`];
    const badge = document.createElement('span');
    badge.className = 'an-badge an-badge--apens' + (nivel ? ' an-badge--apens-' + nivel.toLowerCase() : '');
    badge.dataset.role = 'badge-extra';
    badge.textContent = `Apensado Podemos: ${ap.siglaTipo} ${ap.numero}/${ap.ano}${auts ? ' — ' + auts : ''}${nivel ? ` (${ACOLHIMENTO_ROTULO[nivel]})` : ''}`;
    cont.appendChild(badge);
  }

  // Badge único de interesse de parlamentares (tema conexo à matéria — laranja)
  const interessados = deputadosComInteresse(it);
  if (interessados.length) {
    const badge = document.createElement('span');
    badge.className = 'an-badge an-badge--interesse';
    badge.dataset.role = 'badge-extra';
    badge.textContent = interessados.length === 1
      ? `Matéria com campo de interesse do parlamentar ${interessados[0]}`
      : `Matéria com campo de interesse dos seguintes parlamentares: ${interessados.join(', ')}`;
    cont.appendChild(badge);
  }

  // Badge de nota possivelmente desatualizada: só aparece após o analista rodar
  // "Verificar atualizações" (sob demanda) — o resultado fica em it.desatualizacao.
  _seloDesatualizada(it, cont);
}

// ============================================================
//  TEMAS DE INTERESSE DOS PARLAMENTARES (badge laranja)
//  Lista de deputados do Podemos vem da API; os temas (por deputado,
//  separados por OR) ficam no Firebase, compartilhados com a equipe.
// ============================================================
async function fbCarregarTemasInteresse() {
  const res = await fetch(`${FIREBASE_URL}/deputados_interesse.json`);
  if (!res.ok) return {};
  const raw = (await res.json()) || {};
  // Normaliza: aceita o formato antigo (string = só temas) e o novo {temas, perfil}.
  const out = {};
  for (const [id, v] of Object.entries(raw)) {
    out[id] = (typeof v === 'string') ? { temas: v, perfil: '' } : { temas: v?.temas || '', perfil: v?.perfil || '' };
  }
  return out;
}

async function fbSalvarTemasInteresse(map) {
  const res = await fetch(`${FIREBASE_URL}/deputados_interesse.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(map),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

// Liga/desliga o marcador de interesse para toda a equipe. Desligado por padrão.
async function fbCarregarInteresseAtivo() {
  try {
    const res = await fetch(`${FIREBASE_URL}/deputados_interesse_ativo.json`);
    if (!res.ok) return false;
    return (await res.json()) === true;
  } catch { return false; }
}

async function fbSalvarInteresseAtivo(v) {
  const res = await fetch(`${FIREBASE_URL}/deputados_interesse_ativo.json`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(!!v),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

// Deputados a incluir manualmente além da lista ativa da API (ex.: afastados
// do mandato que ainda compõem a bancada e devem retomar).
const DEPUTADOS_EXTRA = [
  { id: '178989', nome: 'Renata Abreu' },   // SP — afastada, retorna em breve
];

async function carregarDeputadosPodemos() {
  const out = [];
  let url = `${API_BASE}/deputados?siglaPartido=${SIGLA_PODEMOS}&ordem=ASC&ordenarPor=nome&itens=100`;
  try {
    for (let pag = 0; pag < 5 && url; pag++) {   // segue a paginação (links rel=next)
      const json = await fetchJson(url);
      for (const d of (json.dados || [])) out.push({ id: String(d.id), nome: d.nome });
      url = (json.links || []).find(l => l.rel === 'next')?.href || null;
    }
  } catch (e) {
    // API fora: a bancada sai da lista de deputados em exercício do portal.
    const mapa = await deputadosEmExercicioPortal().catch(() => null);
    if (!mapa) throw e;
    out.length = 0;
    for (const [id, d] of mapa) if (d.siglaPartido === SIGLA_PODEMOS) out.push({ id, nome: d.nome });
    console.info(`[análise] bancada do Podemos lida no portal (API: ${e.message}).`);
  }
  // Acrescenta os extras (sem duplicar) e ordena por nome.
  for (const ex of DEPUTADOS_EXTRA) if (!out.some(d => d.id === ex.id)) out.push({ ...ex });
  out.sort((a, b) => a.nome.localeCompare(b.nome, 'pt'));
  return out;
}

async function carregarInteresse() {
  const [lista, dados, ativo] = await Promise.all([
    carregarDeputadosPodemos(), fbCarregarTemasInteresse(), fbCarregarInteresseAtivo(),
  ]);
  state.interesse = { lista, dados: dados || {}, ativo: !!ativo, carregado: true };
  atualizarTodosBadgesInteresse();
}

function _normTxt(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

// Termos de um campo "tema1 OR tema2 OR ..." (também aceita um por linha).
function _termosInteresse(temas) {
  return (temas || '')
    .split(/\s+OR\s+|\r?\n+/i)
    .map(t => _normTxt(t).trim())
    .filter(t => t.length >= 3);
}

// Texto da matéria onde os temas são procurados: ementa + título + nota gerada.
function _textoCasavel(it) {
  const alvo = _alvoItem(it);
  return _normTxt([alvo.ementa, it.ementa, tituloVotacao(it), it.analise?.markdown].filter(Boolean).join('  \n  '));
}

// Casa o termo como "palavra" (com fronteiras), evitando casar dentro de palavras.
function _casaTermo(texto, termo) {
  const esc = termo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try { return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).test(texto); }
  catch { return texto.includes(termo); }
}

// Peso IDF de cada termo: termo que muitos deputados têm vale pouco (genérico);
// termo distintivo vale muito. Cacheado no objeto de config.
function _pesosIdf(cfg) {
  if (cfg._idf) return cfg._idf;
  const df = new Map();
  let n = 0;
  for (const dep of cfg.lista) {
    const termos = new Set(_termosInteresse(cfg.dados?.[dep.id]?.temas));
    if (!termos.size) continue;
    n++;
    for (const t of termos) df.set(t, (df.get(t) || 0) + 1);
  }
  const idf = new Map();
  for (const [t, c] of df) idf.set(t, Math.max(0, Math.log((n || 1) / c)));   // termo presente em todos → peso 0
  cfg._idf = idf;
  return idf;
}

// Fallback por palavras (usado quando não há embeddings — ex.: Anthropic):
// soma dos pesos IDF dos temas que casam no texto (ementa + título + nota).
function deputadosComInteresseKeyword(it) {
  const cfg = state.interesse;
  if (!cfg || !cfg.lista?.length) return [];
  const texto = _textoCasavel(it);
  if (!texto) return [];
  const idf = _pesosIdf(cfg);
  const scored = [];
  for (const dep of cfg.lista) {
    const termos = _termosInteresse(cfg.dados?.[dep.id]?.temas);
    if (!termos.length) continue;
    let score = 0, hits = 0;
    for (const t of termos) if (_casaTermo(texto, t)) { score += (idf.get(t) ?? 0); hits++; }
    if (hits > 0 && score > 0) scored.push({ nome: dep.nome, score });
  }
  scored.sort((a, b) => b.score - a.score || a.nome.localeCompare(b.nome, 'pt'));
  return scored.slice(0, 2).map(d => d.nome);
}

// ---------- Similaridade semântica por EMBEDDINGS ----------
const EMB_MODELO = { gemini: 'gemini-embedding-001', openai: 'text-embedding-3-small' };
const INTERESSE_ZMIN = 1.0;   // z-score mínimo (destaque sobre o conjunto) p/ entrar no badge

function embeddingsDisponivel(prov) { return prov === 'gemini' || prov === 'openai'; }
function embModeloTag(prov) { return `${prov}:${EMB_MODELO[prov] || ''}`; }

// Embeda uma lista de textos e devolve os vetores na mesma ordem. taskType:
// 'RETRIEVAL_DOCUMENT' para os perfis, 'RETRIEVAL_QUERY' para a matéria (a
// assimetria melhora bastante a discriminação no Gemini). OpenAI ignora.
async function embTextos(textos, cfg, taskType) {
  const prov = cfg.provedorId;
  if (prov === 'gemini') {
    const m = EMB_MODELO.gemini;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${m}:embedContent`;
    // O Gemini só expõe embedContent (1 texto por chamada) de forma síncrona.
    return Promise.all(textos.map(async t => {
      const body = { content: { parts: [{ text: t }] }, taskType };
      const j = await fetchIA(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.apiKey }, body: JSON.stringify(body) });
      return j?.embedding?.values || null;
    }));
  }
  if (prov === 'openai') {
    const j = await fetchIA('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMB_MODELO.openai, input: textos }),
    });
    return (j.data || []).map(d => d.embedding);
  }
  throw new Error('Embeddings indisponíveis para o provedor ' + prov);
}

function cosseno(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return (na && nb) ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

// Vetores dos perfis dos deputados (perfil + temas), cacheados em memória por
// modelo+conteúdo. Recalcula ao trocar de provedor ou editar perfis.
async function garantirVetoresDeputados(cfg) {
  const cfgI = state.interesse;
  if (!cfgI?.lista?.length) return null;
  const deps = cfgI.lista.filter(d => { const x = cfgI.dados?.[d.id]; return x && ((x.perfil || '').trim() || (x.temas || '').trim()); });
  if (!deps.length) return null;
  const textoDe = d => { const x = cfgI.dados[d.id]; return `${(x.perfil || '').trim()} ${(x.temas || '').trim()}`.trim(); };
  const tag = embModeloTag(cfg.provedorId);
  const hash = deps.map(d => d.id + ':' + textoDe(d).length).join('|');
  if (cfgI._vetores && cfgI._vetTag === tag && cfgI._vetHash === hash) return cfgI._vetores;
  const vets = await embTextos(deps.map(textoDe), cfg, 'RETRIEVAL_DOCUMENT');
  const map = new Map();
  deps.forEach((d, i) => { if (vets[i]) map.set(d.id, { nome: d.nome, vetor: vets[i] }); });
  cfgI._vetores = map; cfgI._vetTag = tag; cfgI._vetHash = hash;
  return map;
}

// Top 2 deputados por similaridade semântica perfil×matéria, exigindo destaque
// sobre o conjunto (z-score >= INTERESSE_ZMIN) — evita forçar badge quando
// ninguém é claramente aderente.
async function determinarInteressados(it, cfg) {
  if (!state.interesse?.carregado) { try { await carregarInteresse(); } catch (_) {} }
  if (!embeddingsDisponivel(cfg.provedorId)) return deputadosComInteresseKeyword(it);
  let mapaVet;
  try { mapaVet = await garantirVetoresDeputados(cfg); }
  catch (e) { console.warn('[interesse] vetores falharam, fallback p/ palavras:', e.message); return deputadosComInteresseKeyword(it); }
  if (!mapaVet || !mapaVet.size) return [];
  const alvo = _alvoItem(it);
  const matTexto = [tituloVotacao(it), alvo.ementa || it.ementa || '', it.apelido || ''].filter(Boolean).join('. ').slice(0, 2000);
  let matVet;
  try { matVet = (await embTextos([matTexto], cfg, 'RETRIEVAL_QUERY'))[0]; }
  catch (e) { console.warn('[interesse] embedding da matéria falhou:', e.message); return deputadosComInteresseKeyword(it); }
  if (!matVet) return [];
  const sims = [];
  for (const [, o] of mapaVet) sims.push({ nome: o.nome, sim: cosseno(matVet, o.vetor) });
  const media = sims.reduce((a, s) => a + s.sim, 0) / sims.length;
  const dp = Math.sqrt(sims.reduce((a, s) => a + (s.sim - media) ** 2, 0) / sims.length) || 1e-9;
  sims.sort((a, b) => b.sim - a.sim);
  console.debug('[interesse] sims:', sims.slice(0, 6).map(s => `${s.nome}: ${s.sim.toFixed(3)} (z=${((s.sim - media) / dp).toFixed(2)})`).join(' | '));
  return sims.filter(s => (s.sim - media) / dp >= INTERESSE_ZMIN).slice(0, 2).map(s => s.nome);
}

// Exibido no badge — calculado na geração e salvo em it.analise.interessados.
// Só aparece quando o marcador está ligado nas configurações (desligado por padrão).
function deputadosComInteresse(it) {
  if (!state.interesse?.ativo) return [];
  return it.analise?.interessados || [];
}

function atualizarTodosBadgesInteresse() {
  for (const it of (state.pauta?.itens || [])) atualizarBadgesCard(it);
}

// Liga/desliga o marcador (compartilhado com a equipe) e atualiza os badges.
async function onToggleInteresseAtivo(e) {
  const ativo = !!e.target.checked;
  const stEl = document.getElementById('interesse-status');
  if (stEl) stEl.textContent = 'Salvando…';
  try {
    await fbSalvarInteresseAtivo(ativo);
    state.interesse = { ...(state.interesse || { lista: [], dados: {}, carregado: true }), ativo };
    atualizarTodosBadgesInteresse();
    if (stEl) stEl.textContent = ativo
      ? '✓ Marcador de interesse ligado para toda a equipe.'
      : '✓ Marcador de interesse desligado para toda a equipe.';
  } catch (err) {
    e.target.checked = !ativo;   // reverte o visual em caso de falha
    if (stEl) stEl.textContent = 'Erro ao salvar: ' + err.message;
  }
}

function renderInteresseConfig() {
  const chk = document.getElementById('config-interesse-ativo');
  if (chk) chk.checked = !!state.interesse?.ativo;
  const cont = document.getElementById('config-interesse-lista');
  if (!cont) return;
  const cfg = state.interesse;
  if (!cfg || !cfg.carregado) {
    cont.innerHTML = '<div class="config-desc">Carregando deputados…</div>';
    carregarInteresse().then(renderInteresseConfig).catch(() => {
      cont.innerHTML = '<div class="config-desc">Falha ao carregar a lista de deputados.</div>';
    });
    return;
  }
  if (!cfg.lista.length) { cont.innerHTML = '<div class="config-desc">Nenhum deputado do Podemos encontrado na API.</div>'; return; }
  cont.innerHTML = cfg.lista.map(dep => {
    const d = cfg.dados?.[dep.id] || {};
    return `
    <div class="form-group" data-dep-bloco="${escapeHtml(dep.id)}" data-dep-nome="${escapeHtml(dep.nome)}" style="margin-bottom:14px;border-bottom:1px solid var(--border-soft);padding-bottom:12px">
      <label style="font-size:13px;font-weight:600;color:var(--text)">${escapeHtml(dep.nome)}</label>
      <label style="font-size:11px;color:var(--text-dim);margin-top:6px;display:block">Perfil</label>
      <textarea class="form-input" data-dep-perfil="${escapeHtml(dep.id)}" rows="3"
        placeholder="perfil de interesse do parlamentar"
        style="resize:vertical">${escapeHtml(d.perfil || '')}</textarea>
      <label style="font-size:11px;color:var(--text-dim);margin-top:6px;display:block">Temas de interesse (separados por OR)</label>
      <textarea class="form-input" data-dep-temas="${escapeHtml(dep.id)}" rows="2"
        placeholder="temas separados por OR (ex.: saúde OR primeira infância)"
        style="resize:vertical">${escapeHtml(d.temas || '')}</textarea>
    </div>`;
  }).join('');
  filtrarInteresseBusca();   // reaplica a busca atual (se houver) à lista recém-montada
}

// Busca na aba de temas de interesse: filtra a lista de deputados pelos que têm
// o termo nos temas ou no perfil. Ex.: "saúde" → mostra só quem tem esse tema.
function filtrarInteresseBusca() {
  const inp  = document.getElementById('interesse-busca');
  const cont = document.getElementById('config-interesse-lista');
  const stEl = document.getElementById('interesse-busca-status');
  if (!cont) return;
  const termo = (inp?.value || '').trim();
  const q = _normTxt(termo);
  let visiveis = 0;
  const blocos = cont.querySelectorAll('[data-dep-bloco]');
  blocos.forEach(bloco => {
    if (!q) { bloco.style.display = ''; return; }
    const temas  = bloco.querySelector('[data-dep-temas]')?.value || '';
    const perfil = bloco.querySelector('[data-dep-perfil]')?.value || '';
    const nome   = bloco.getAttribute('data-dep-nome') || '';
    const casa = _normTxt(`${temas} ${perfil} ${nome}`).includes(q);
    bloco.style.display = casa ? '' : 'none';
    if (casa) visiveis++;
  });
  if (stEl) {
    stEl.textContent = !q ? ''
      : visiveis ? `${visiveis} deputado(s) com “${termo}”.`
      : `Nenhum deputado com “${termo}”.`;
  }
}

async function salvarInteresse() {
  const cont = document.getElementById('config-interesse-lista');
  const stEl = document.getElementById('interesse-status');
  if (!cont) return;
  const map = {};
  const garante = id => (map[id] || (map[id] = { temas: '', perfil: '' }));
  cont.querySelectorAll('textarea[data-dep-temas]').forEach(t => { garante(t.getAttribute('data-dep-temas')).temas = t.value.trim(); });
  cont.querySelectorAll('textarea[data-dep-perfil]').forEach(t => { garante(t.getAttribute('data-dep-perfil')).perfil = t.value.trim(); });
  for (const [id, v] of Object.entries(map)) if (!v.temas && !v.perfil) delete map[id];   // descarta vazios
  if (stEl) stEl.textContent = 'Salvando…';
  try {
    await fbSalvarTemasInteresse(map);
    state.interesse = { ...(state.interesse || { lista: [] }), dados: map, carregado: true };
    atualizarTodosBadgesInteresse();
    if (stEl) stEl.textContent = '✓ Perfis e temas salvos e compartilhados com a equipe.';
  } catch (e) {
    if (stEl) stEl.textContent = 'Erro ao salvar: ' + e.message;
  }
}

// Resolve os documentos da MPV sem nunca lançar: uma fonte fora do ar vira
// aviso (e enr.mpv.falha = true), para que a escolha de documentos e o botão
// "Verificar atualização" saibam distinguir "não existe" de "não consegui olhar".
//
// Só `avisos` (problemas) vai para console.warn. MPV sem PLV é o estado normal
// da maioria das MPVs em pauta (Cenário 8a) e sai em console.debug: como
// console.warn, ela aparecia na página de Erros da extensão — 4 linhas por
// MPV — dando aparência de defeito ao que é tramitação corrente.
async function resolverMPVDeclarando(it, idCamara) {
  try {
    const r = await resolverDocumentosMPV({ idCamara, sigla: it.sigla, numero: it.numero, ano: it.ano, chave: it.chave });
    r.falha = r.avisos.length > 0;
    for (const a of r.avisos) console.warn(`[MPV] ${it.chave}: ${a}`);
    for (const n of (r.notas || [])) console.debug(`[MPV] ${it.chave}: ${n}`);
    return r;
  } catch (e) {
    console.warn(`[MPV] ${it.chave}: resolução falhou:`, e.message);
    return { par: null, plv: null, relatorioSenado: null, original: null, temPLV: false, falha: true,
             avisos: [`Resolução dos documentos da MPV falhou (${e.message}).`], notas: [] };
  }
}

// Edição livre: cria uma análise de texto livre (manual, sem IA) e abre o editor em branco para o
// analista escrever. Nasceu como o Cenário 8 da MPV (nenhum documento localizado) e, desde
// 17/11/2026, vale para qualquer item cujo documento a Câmara ainda não tem — o PLP 299/2026 estava
// na pauta e ainda em votação no Senado. Se já houver análise, apenas reabre o editor. O autosave
// persiste no Firebase como qualquer outra nota.
async function iniciarAnaliseLivre(it, cenario) {
  const card     = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const painel   = card?.querySelector('[data-role=painel-analise]');
  if (painel) { painel.classList.add('aberto'); card.querySelector('[data-role=btn-toggle]').style.display = 'inline-flex'; }

  if (!it.analise) {
    it.analise = {
      markdown:    '',
      manual:      true,
      cenario:     cenario || (ehMPV(it) ? CENARIO_MPV : DOCAN_CENARIO_LIVRE),
      apelido:     it.apelido || '',
      analista:    it.analista || '',
      geradoEm:    new Date().toISOString(),
      geradoPor:   state.config?.nomeUsuario || 'equipe',
      parecerKey:  parecerKey(it),
    };
    it.analiseStatus = 'ok';
    // Grava o esqueleto já, para o autosave da edição ter base no Firebase.
    fbSalvarAnalise(it).catch(e => console.warn('Firebase save falhou:', e.message));
  }
  renderAnaliseCard(it);
  entrarEdicaoAnalise(it);
}
function iniciarAnaliseLivreMPV(it) { return iniciarAnaliseLivre(it, CENARIO_MPV); }

// ============================================================
//  DOCUMENTO PRÓPRIO: o(a) analista entrega o documento da análise (docs-analista.js)
// ============================================================
// Os arquivos ficam SÓ na memória desta aba (chave do item → documentos com os bytes). Não vão para o
// Firebase nem para o objeto do item, que é gravado inteiro com a pauta.
const _docsAnalista = new Map();
let _docanItem = null, _docanEntradas = [];

/** Documentos próprios guardados para o item nesta aba, ou os links da análise gravada. */
function docsProprios(it) {
  const g = _docsAnalista.get(it.chave);
  if (g) return g;
  const salvos = (it.analise?.documentos || []).filter(d => d && d.doAnalista);
  if (it.analise?.docsDoAnalista && docanSoLinks(it.analise.documentos)) return { docs: salvos.map(d => ({ ...d, buffer: null })), somarCamara: !!it.analise.somouCamara };
  return null;
}
/** Bytes de cada documento: o do(a) analista já está em memória (vai uma cópia, porque o leitor de PDF consome o buffer). */
function baixarDocumentos(docs) {
  return Promise.all(docs.map(d => d.buffer ? Promise.resolve(d.buffer.slice(0)) : baixarPdf(d.url)));
}
function atualizarBotaoDocProprio(it, card) {
  const b = (card || document.querySelector(`.an-card[data-chave="${it.chave}"]`))?.querySelector('[data-role=btn-doc-proprio]');
  if (!b) return;
  const n = _docsAnalista.get(it.chave)?.docs.length || 0;
  b.textContent = n ? `📎 Documento próprio (${n})` : '📎 Documento próprio';
}
function renderDocanLista() {
  const el = document.getElementById('docan-lista');
  if (!_docanEntradas.length) { el.innerHTML = '<div style="font-size:12px;color:var(--text-dim)">Nenhum documento adicionado.</div>'; return; }
  el.innerHTML = _docanEntradas.map((e, i) => `
    <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px;flex-wrap:wrap">
      <span style="flex:1;min-width:150px;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(e.url || e.nome)}">${e.origem === 'link' ? '🔗' : '📄'} ${escapeHtml(e.nome)}</span>
      <select class="form-input" data-docan-tipo="${i}" style="width:230px;padding:4px 6px;font-size:12px">${DOCAN_TIPOS.map(t => `<option value="${t.valor}"${t.valor === e.tipo ? ' selected' : ''}>${escapeHtml(t.rotulo)}</option>`).join('')}</select>
      <input type="text" class="form-input" data-docan-desc="${i}" value="${escapeHtml(e.descricao || '')}" placeholder="descrição (ex.: texto aprovado no Senado)" style="width:210px;padding:4px 6px;font-size:12px" maxlength="120">
      <button class="btn btn-ghost btn-sm" data-docan-rem="${i}" title="Tirar da lista" style="color:#ff8e8e">✕</button>
    </div>`).join('');
  el.querySelectorAll('[data-docan-tipo]').forEach(x => x.addEventListener('change', () => { _docanEntradas[+x.dataset.docanTipo].tipo = x.value; }));
  el.querySelectorAll('[data-docan-desc]').forEach(x => x.addEventListener('input', () => { _docanEntradas[+x.dataset.docanDesc].descricao = x.value; }));
  el.querySelectorAll('[data-docan-rem]').forEach(x => x.addEventListener('click', () => { _docanEntradas.splice(+x.dataset.docanRem, 1); renderDocanLista(); }));
}
function abrirDocAnalista(it, aviso = '') {
  _docanItem = it;
  // reabre com o que já estava anexado nesta aba, para ajustar sem anexar tudo de novo
  const g = _docsAnalista.get(it.chave);
  _docanEntradas = g ? g.entradas.map(e => ({ ...e })) : [];
  document.getElementById('docan-alvo').textContent = `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}${it.ordem ? ` — item ${it.ordem}` : ''}`;
  const av = document.getElementById('docan-aviso');
  av.textContent = aviso; av.style.display = aviso ? 'block' : 'none';
  document.getElementById('docan-arquivos').value = '';
  document.getElementById('docan-link').value = '';
  document.getElementById('docan-somar').checked = !!g?.somarCamara;
  const st = document.getElementById('docan-status'); st.style.color = '#ff8e8e'; st.textContent = '';
  renderDocanLista();
  document.getElementById('modal-doc-analista').style.display = 'flex';
}
/** Primeiro documento da lista entra como "texto em votação"; os seguintes, como apoio. O(a) analista ajusta. */
function tipoInicialDocan() { return _docanEntradas.some(e => e.tipo !== 'apoio') ? 'apoio' : 'texto'; }
async function onDocanArquivos(ev) {
  const st = document.getElementById('docan-status'); st.textContent = '';
  for (const f of [...(ev.target.files || [])]) {
    try { _docanEntradas.push({ origem: 'arquivo', nome: f.name, buffer: await f.arrayBuffer(), tipo: tipoInicialDocan(), descricao: '' }); }
    catch (e) { st.textContent = `Não consegui ler ${f.name}: ${e.message}`; }
  }
  ev.target.value = '';
  renderDocanLista();
}
function onDocanAddLink() {
  const inp = document.getElementById('docan-link'), st = document.getElementById('docan-status'), url = inp.value.trim();
  if (!docanLinkValido(url)) { st.textContent = 'Informe um link completo, começando por https://.'; return; }
  st.textContent = '';
  _docanEntradas.push({ origem: 'link', nome: docanNomeDoLink(url), url, tipo: tipoInicialDocan(), descricao: '' });
  inp.value = '';
  renderDocanLista();
}
/** acao: 'nota' (análise por IA), 'parecer' (Parecer de Especialista) ou 'livre' (escrever à mão). */
async function confirmarDocAnalista(acao) {
  const it = _docanItem; if (!it) return;
  const st = document.getElementById('docan-status'), fechar = () => { document.getElementById('modal-doc-analista').style.display = 'none'; };
  if (acao === 'livre') {
    if (it.analise && !it.analise.manual && !confirm('Este item já tem uma análise gerada. Abrir o editor para alterá-la à mão?')) return;
    fechar();
    return it.analise ? entrarEdicaoAnalise(it) : iniciarAnaliseLivre(it);
  }
  const { docs, erros } = docanMontar(_docanEntradas);
  if (erros.length) { st.style.color = '#ff8e8e'; st.textContent = erros.join(' '); return; }
  // Link: baixa agora, para o erro aparecer aqui (site fora da lista da extensão, página que não é
  // PDF) e não no meio da geração.
  st.style.color = 'var(--text-dim)'; st.textContent = 'Conferindo os documentos…';
  try {
    for (const d of docs) {
      if (d.buffer) continue;
      let buf;
      try { buf = await baixarPdf(d.url); } catch (e) { if (isAbortError(e)) throw e; throw new Error(`Não consegui baixar ${d.url.slice(0, 70)}. Baixe o PDF no navegador e anexe o arquivo.`); }
      if (!docanEhPdf(buf)) throw new Error(`O link ${d.url.slice(0, 70)} não devolveu um PDF. Baixe o documento e anexe o arquivo.`);
      d.buffer = buf;
    }
  } catch (e) { st.style.color = '#ff8e8e'; st.textContent = e.message; return; }
  st.textContent = '';
  const somarCamara = document.getElementById('docan-somar').checked;
  if (acao === 'nota' && it.analise && !confirm('Este item já tem uma análise. Gerar com os documentos anexados vai substituí-la. Continuar?')) return;
  _docsAnalista.set(it.chave, { docs, somarCamara, entradas: _docanEntradas.map(e => ({ ...e })) });
  atualizarBotaoDocProprio(it);
  fechar();
  if (acao === 'parecer') return gerarParecerEspecialista(it);
  return gerarAnaliseItem(it, true, { docsAnalista: docs, somarCamara });
}
/** Documentos da geração quando o(a) analista entregou os dele(a): os próprios e, se pedido, os da Câmara. */
async function documentosComAnalista(it, proprios) {
  let daCamara = [];
  if (proprios.somarCamara) {
    try { daCamara = await escolherDocumentos(it); }
    catch (e) { if (isAbortError(e)) throw e; console.warn('Documentos da Câmara não somados:', e.message); mostrarToast('Não consegui somar os documentos da Câmara; a análise usa só os anexados.', 'aviso'); }
  }
  return docanJuntar(proprios.docs, daCamara);
}

// ============================================================
//  GERAÇÃO DE ANÁLISE VIA IA
// ============================================================
async function gerarAnaliseItem(it, forcar = false, opts = {}) {
  // Regerar uma análise feita com documento próprio: usa os mesmos documentos. Os que vieram por
  // link são baixados de novo; os arquivos só existem na memória da aba em que foram anexados.
  if (!opts.docsAnalista && forcar && it.analise?.docsDoAnalista) {
    const g = docsProprios(it);
    if (!g) return abrirDocAnalista(it, 'Esta análise foi feita com arquivos anexados, que não ficam guardados. Anexe-os de novo para gerar outra vez.');
    opts = { ...opts, docsAnalista: g.docs, somarCamara: g.somarCamara };
  }
  if (opts.docsAnalista) forcar = true;      // o documento mudou: a análise em cache não serve
  resetAbortAll();
  await carregarConfig();
  if (!state.config?.apiKey) {
    mostrarToast('Configure a chave de API no painel principal (Configurações).', 'aviso');
    return;
  }

  // Instruções extras para a IA: vêm do diálogo "Reanalisar com IA" (opts)
  // ou, na ausência, do prompt-padrão compartilhado da equipe.
  let instrucoesExtra = opts.instrucoesExtra;
  let promptNome      = opts.promptNome || '';
  if (instrucoesExtra == null) {
    const pad = instrucoesPromptPadrao();
    instrucoesExtra = pad.texto;
    promptNome      = pad.nome;
  }

  const card    = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const btnGer  = card.querySelector('[data-role=btn-gerar]');
  const btnTog  = card.querySelector('[data-role=btn-toggle]');
  const painel  = card.querySelector('[data-role=painel-analise]');
  const conteudo = card.querySelector('[data-role=analise-conteudo]');
  const metaEl  = card.querySelector('[data-role=analise-meta]');

  // Aguarda enriquecimento concluir (para sabermos parecer/autoria).
  // O polling respeita o "Parar tudo" (senão continuaria por até 30 s
  // depois de o usuário cancelar, com o botão Parar já escondido).
  if (it.enriquecimento?.status === 'carregando' || it.enriquecimento?.status === 'pendente') {
    mostrarToast('Aguardando verificação de autoria/parecer...', 'info');
    let tries = 0;
    while ((it.enriquecimento?.status === 'carregando' || it.enriquecimento?.status === 'pendente') && tries++ < 60) {
      if (_abortAll.signal.aborted) return;  // "Parar tudo" — nenhuma UI foi mutada ainda
      await new Promise(r => setTimeout(r, 500));
    }
  }

  // Verifica cache no Firebase
  if (!forcar) {
    try {
      const cached = await fbCarregarAnalise(it);
      if (cached) {
        it.analise = cached;
        if (!it.apelido && cached.apelido) it.apelido = cached.apelido;
        completarApelidoFaltante(it);
        if (!it.analista && cached.analista) it.analista = cached.analista;
        it.analiseStatus = 'ok';
        renderAnaliseCard(it);
        return;
      }
    } catch (e) { /* ignora */ }
  }

  // Baixa o documento (parecer ou inteiro teor)
  painel.classList.add('aberto');
  btnTog.style.display = 'inline-flex';
  btnGer.disabled = true;
  btnGer.innerHTML = `<span class="an-spinner"></span> Buscando documento...`;
  conteudo.innerHTML = '<div class="an-progress"><span class="an-spinner"></span> Carregando documento...</div>';
  iaInFlightInc();
  it.analiseStatus = 'gerando';

  try {
    const docs = opts.docsAnalista ? await documentosComAnalista(it, { docs: opts.docsAnalista, somarCamara: opts.somarCamara }) : await escolherDocumentos(it);
    const comAnalista = docs.some(d => d.doAnalista);
    if (comAnalista) instrucoesExtra = [docanInstrucao(docs, { naCamara: !!it.enriquecimento?.idProposicao, identificacao: `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}` }), instrucoesExtra].filter(x => x && x.trim()).join('\n\n');
    // Documentos do Senado (matéria ainda sem registro na Câmara): a nota tem de dizer de onde vêm e que o texto pode mudar.
    const doSenado = !comAnalista && docs.some(d => d.doSenado);
    if (doSenado) instrucoesExtra = [senadoInstrucao(it.provisorio?.senado, it.provisorio?.alvo || `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`), instrucoesExtra].filter(x => x && x.trim()).join('\n\n');
    if (!docs.length && ehMPV(it)) {
      // Nem Câmara nem Senado entregaram documento algum da MPV: declara os
      // motivos e abre a edição livre (Cenário 8) em vez de fingir análise.
      const m = it.enriquecimento?.mpv || {};
      const motivos = [...(m.avisos || []), ...(m.notas || [])].join(' ');
      mostrarToast(`MPV sem documento localizado — ${motivos || 'fontes não responderam'}. Abrindo edição livre.`, 'aviso');
      btnGer.disabled = false;
      btnGer.innerHTML = iconeGerar() + ' Gerar Análise';
      it.analiseStatus = 'sem_analise';
      return iniciarAnaliseLivreMPV(it);
    }
    if (!docs.length) {
      const e = new Error(it.textoProprio ? 'Este texto não tem número: anexe o PDF ou o link dele em "📎 Documento próprio" para gerar a nota.'
        : it.provisorio?.fonteSenado ? 'O Senado não entregou documento desta matéria que sirva à análise. Anexe o documento em "📎 Documento próprio".'
        : it.provisorio
        ? `A Câmara ainda não tem registro de ${it.provisorio.alvo || 'esta proposição'}${it.provisorio.senado ? ', e o Senado não tem documento dela que sirva à análise' : it.provisorio.senadoErro ? ', e a consulta ao Senado falhou' : it.provisorio.semSenado ? ', e este tipo de proposição não tramita no Senado' : ', e o Senado também não'}.`
        : 'A Câmara ainda não tem documento desta matéria (parecer ou inteiro teor).');
      e.semDocumento = true; throw e;
    }

    // Requerimento de urgência e o projeto que ele urgencia costumam cair na
    // MESMA análise: desde 23/11/2026 o requerimento é analisado sobre os mesmos
    // documentos do projeto-alvo (escolherDocumentos), em qualquer cenário — os
    // dois leem os mesmos PDFs, e a segunda chamada à IA pagaria por um texto
    // que já existe. Reaproveita, desde que os documentos batam.
    if (!forcar && !comAnalista) {
      const irma = analiseIrmaAproveitavel(it, docs);
      if (irma) {
        aproveitarAnalise(it, irma, docs);
        return;
      }
    }

    // Baixa todos os PDFs em paralelo
    btnGer.innerHTML = `<span class="an-spinner"></span> Buscando ${docs.length} documento(s)...`;
    const pdfBuffers = await baixarDocumentos(docs);

    btnGer.innerHTML = `<span class="an-spinner"></span> Gerando análise...`;
    conteudo.innerHTML = '<div class="an-progress"><span class="an-spinner"></span> Enviando ao provedor de IA...</div>';

    // MPV com parecer/relatório: teor das acolhidas que o parecer não detalha, no Senado
    let teorEmendas = null;
    if (ehMPV(it) && docs.some(d => ['PAR_CMMPV', 'RELATORIO_CMMPV', 'PRLP'].includes(d.tipo))) {
      btnGer.innerHTML = `<span class="an-spinner"></span> Conferindo o teor das emendas acolhidas...`;
      try {
        teorEmendas = await teorEmendasAcolhidas(it, docs, pdfBuffers,
          (k, n) => { btnGer.innerHTML = `<span class="an-spinner"></span> Teor das emendas no Senado: ${k}/${n}...`; });
      } catch (e) {
        if (isAbortError(e)) throw e;
        console.warn('Teor das emendas acolhidas não buscado:', e.message);
      }
      btnGer.innerHTML = `<span class="an-spinner"></span> Gerando análise...`;
    }

    const prompt   = montarPrompt(it, docs, instrucoesExtra, { teorEmendas });
    let { text: markdown, truncated } = await chamarIA({
      provedorId: state.config.provedor || 'gemini',
      apiKey:     state.config.apiKey,
      modelo:     state.config.modelo,
      prompt,
      pdfBuffers,
    });

    // Auto-continuação: se truncou, faz UMA segunda chamada pedindo
    // para continuar exatamente de onde parou. Se ainda truncar, marca
    // truncada=true para o usuário usar "Completar" depois.
    if (truncated) {
      btnGer.innerHTML = `<span class="an-spinner"></span> Continuando análise truncada...`;
      try {
        const cont = await chamarIA({
          provedorId: state.config.provedor || 'gemini',
          apiKey:     state.config.apiKey,
          modelo:     state.config.modelo,
          prompt:     promptContinuar(markdown),
          pdfBuffers,
        });
        markdown = costurarContinuacao(markdown, cont.text);
        truncated = cont.truncated;
      } catch (e) {
        console.warn('Auto-continuação falhou:', e.message);
      }
    }

    markdown = padronizarNota(markdown);   // título solto, réguas e lista dentro de lista: fora, qualquer que seja o modelo

    // Última barreira antes de gravar: nota vazia NÃO é nota. O cliente de IA
    // já converte resposta sem texto em erro; isto cobre qualquer caminho que
    // chegue aqui com texto em branco, para não salvar no Firebase (e exportar
    // no PDF) um item que parece analisado e está vazio.
    if (!markdown || !markdown.trim()) throw new Error('O provedor devolveu uma análise vazia. Nada foi salvo — tente de novo.');

    const dadosPauta = dadosDaPautaParaConferencia(it, docs, { teorEmendas });
    const refsSuspeitas = [
      ...await calcularRefsSuspeitas(markdown, pdfBuffers, dadosPauta),
      ...await calcularEmendasSuspeitas(markdown, docs, pdfBuffers),
    ];

    // Apelido curto para o índice/títulos do PDF — gerado aqui, junto da nota
    // (1 chamada leve), e salvo no Firebase com a análise. Assim é computado
    // uma única vez e compartilhado com a equipe; o export não refaz chamadas.
    let apelido = '';
    try {
      apelido = await gerarApelidoIA(it, {
        provedorId: state.config.provedor || 'gemini',
        apiKey:     state.config.apiKey,
        modelo:     state.config.modelo,
      }, { nota: markdown });   // o objetivo da nota recém-gerada, lida dos documentos
    } catch (e) { if (isAbortError(e)) throw e; console.warn(`Apelido não gerado para ${it.chave}:`, e.message); }
    if (apelido) it.apelido = apelido;

    // Parlamentares com interesse na matéria — similaridade semântica (embeddings)
    // entre o perfil e a matéria; fallback por palavras quando não há embeddings.
    // Só calcula quando o marcador está ligado nas configurações (desligado por padrão).
    let interessados = [];
    if (!state.interesse?.carregado) { try { await carregarInteresse(); } catch (_) {} }
    if (state.interesse?.ativo) {
      try {
        interessados = await determinarInteressados(it, {
          provedorId: state.config.provedor || 'gemini',
          apiKey:     state.config.apiKey,
          modelo:     state.config.modelo,
        });
      } catch (e) { if (isAbortError(e)) throw e; console.warn('Interesse falhou:', e.message); }
    }

    it.analise = {
      markdown,
      truncada:    truncated,
      provedor:    state.config.provedor || 'gemini',
      modelo:      state.config.modelo,
      documentos:  comAnalista ? docanMetadados(docs) : docs.map(d => ({ tipo: d.tipo, rotulo: d.rotulo, url: d.url })),
      ...(comAnalista ? { docsDoAnalista: true, somouCamara: docs.some(d => !d.doAnalista) } : {}),
      ...(doSenado ? { docsDoSenado: true } : {}),
      cenario:     comAnalista ? docanCenario(docs) : doSenado ? SENADO_CENARIO : it.tipoCategoria === 'projeto' ? classificarCenario(docs)
        : it.sigla === 'REC' ? `Recurso — CCJC: ${rotuloVotoCCJC(it.enriquecimento?.recurso) || 'sem parecer'}` : '',
      apelido:     apelido || it.apelido || '',
      apensadosStatus: extrairStatusAcolhimento(markdown),
      interessados,
      geradoEm:    new Date().toISOString(),
      geradoPor:   state.config?.nomeUsuario || 'equipe',
      analista:    it.analista || '',   // preenchido manualmente no card
      parecerKey:  parecerKey(it),
      promptCustom: promptNome || null,
      refsSuspeitas,
      ...(teorEmendas ? { teorEmendas: { acolhidas: teorEmendas.acolhidas.length, doParecer: teorEmendas.doParecer,
        doSenado: teorEmendas.doSenado.map(e => e.n), semTeor: teorEmendas.semTeor } } : {}),
    };
    it.analiseStatus = 'ok';
    it.desatualizacao = null;   // recém-gerada com os docs atuais — sem alerta

    renderAnaliseCard(it);
    fbSalvarAnalise(it).then(() => { if (!it.analise.apelido) completarApelidoFaltante(it); })   // 2ª tentativa do apelido
      .catch(e => console.warn('Firebase save falhou:', e.message))
      .finally(() => verificarNotaComIA(it, pdfBuffers, dadosPauta));   // 2ª chamada: confere a nota contra os documentos
    mostrarToast('✓ Análise gerada', 'sucesso');
  } catch (e) {
    if (isAbortError(e)) {
      it.analiseStatus = 'sem_analise';
      conteudo.innerHTML = '<div class="an-analise-erro" style="color:#888;font-style:italic">Geração cancelada pelo usuário.</div>';
    } else {
      console.error(e);
      it.analiseStatus = 'erro';
      it.analiseErro = e.message;
      if (e.semDocumento) {
        // Sem documento na Câmara não é beco sem saída: o(a) analista entrega o documento ou escreve a nota.
        conteudo.innerHTML = `<div class="an-analise-erro">${escapeHtml(e.message)} Você pode anexar o documento (PDF ou link) e gerar a análise sobre ele, ou escrever a nota à mão.
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" data-role="btn-semdoc-anexar">📎 Anexar documento</button>
            <button class="btn btn-outline btn-sm" data-role="btn-semdoc-livre">✍ Escrever a nota à mão</button>
          </div></div>`;
        conteudo.querySelector('[data-role=btn-semdoc-anexar]').addEventListener('click', () => abrirDocAnalista(it));
        conteudo.querySelector('[data-role=btn-semdoc-livre]').addEventListener('click', () => iniciarAnaliseLivre(it));
      } else {
        conteudo.innerHTML = `<div class="an-analise-erro">Erro: ${escapeHtml(e.message)}</div>`;
      }
    }
    btnGer.disabled = false;
    btnGer.innerHTML = iconeGerar() + ' Gerar Análise';
  } finally {
    iaInFlightDec();
  }
}

/**
 * Lista de documentos a enviar à IA, com rótulo descritivo.
 * Para projetos: PRLP mais recente + PRLE mais recente (quando existir).
 * Para requerimento de urgência: os documentos do projeto-alvo, pelos mesmos cenários.
 * Fallback: inteiro teor do projeto se nenhum parecer for encontrado.
 */
function promptContinuar(parcial) {
  // Pega só o final do texto já gerado para dar contexto sem estourar
  // o input. Caracteres suficientes para o modelo reconhecer o "onde parou".
  const trecho = parcial.slice(-3000);
  return `A análise abaixo foi gerada mas foi truncada por limite de tokens. Continue EXATAMENTE de onde parou, **sem repetir** o que já está escrito. Não reescreva nenhum parágrafo anterior. Comece a continuação na próxima palavra/frase que faltou. Mantenha o mesmo estilo e formato do texto original (Markdown, parágrafos corridos, usando tópicos apenas onde já havia enumeração de emendas/dispositivos) e siga o roteiro de seções original. Não inclua frases de transição como "continuando" ou "como mencionado antes". Responda APENAS com a continuação.

--- TRECHO FINAL DO QUE JÁ FOI GERADO ---
${trecho}
--- FIM DO TRECHO ---`;
}

function costurarContinuacao(parcial, continuacao) {
  if (!continuacao) return parcial;
  const c = continuacao.trim();
  const fimParcial = parcial.slice(-400).toLowerCase();
  const inicioCont = c.slice(0, 400).toLowerCase();
  // Procura o MAIOR trecho repetido e o recorta. O passo de 10 que havia aqui
  // só acertava quando a repetição tinha exatamente 30, 40, … 200 caracteres:
  // em qualquer outro tamanho a comparação saía desalinhada e o trecho entrava
  // duas vezes na nota (e o trim() acima desloca mais um caractere quando o
  // modelo recomeça com espaço). Piso de 12 para não recortar por coincidência
  // ("de acordo com a", "nos termos do").
  const maxOverlap = Math.min(fimParcial.length, inicioCont.length);
  for (let n = maxOverlap; n >= 12; n--) {
    if (fimParcial.endsWith(inicioCont.slice(0, n))) {
      return parcial + c.slice(n);
    }
  }
  return parcial.replace(/\s+$/, '') + (c.startsWith('#') || c.startsWith('-') ? '\n\n' : ' ') + c;
}

async function completarAnalise(it) {
  if (!it.analise || !it.analise.truncada) return;
  resetAbortAll();
  await carregarConfig();
  if (!state.config?.apiKey) {
    mostrarToast('Configure a chave de API antes (⚙ Configurações).', 'aviso');
    return;
  }

  const card    = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const btn     = card.querySelector('[data-role=btn-completar]');
  btn.disabled = true;
  btn.innerHTML = '<span class="an-spinner"></span> Continuando...';
  iaInFlightInc();

  try {
    // Re-baixar os mesmos documentos (mantém o contexto consistente)
    const proprios = it.analise.docsDoAnalista ? docsProprios(it) : null;
    if (it.analise.docsDoAnalista && !proprios) { abrirDocAnalista(it, 'Esta análise foi feita com arquivos anexados, que não ficam guardados. Anexe-os de novo para completar a análise.'); return; }
    const docs = proprios ? await documentosComAnalista(it, proprios) : await escolherDocumentos(it);
    const pdfBuffers = await baixarDocumentos(docs);

    const cont = await chamarIA({
      provedorId: state.config.provedor || 'gemini',
      apiKey:     state.config.apiKey,
      modelo:     state.config.modelo,
      prompt:     promptContinuar(it.analise.markdown),
      pdfBuffers,
    });

    const markdownCompleto = padronizarNota(costurarContinuacao(it.analise.markdown, cont.text));
    const dadosPauta = dadosDaPautaParaConferencia(it, docs);
    const refsSuspeitas = [
      ...await calcularRefsSuspeitas(markdownCompleto, pdfBuffers, dadosPauta),
      ...await calcularEmendasSuspeitas(markdownCompleto, docs, pdfBuffers),
    ];
    // Nota já editada está em `formato: 'html'`, e é o html que a tela, o PDF e
    // o Word leem. Gravar só o markdown deixava a continuação invisível em toda
    // parte — e como `truncada` virava false, o botão "Completar" sumia e a nota
    // ficava truncada para sempre. Acrescenta ao html só o trecho novo,
    // preservando a formatação que o analista editou.
    const emHtml = notaEhHtml(it);
    const trechoNovo = markdownCompleto.slice(it.analise.markdown.length);
    it.analise = {
      ...it.analise,
      markdown:   markdownCompleto,
      ...(emHtml && trechoNovo.trim() ? { html: (it.analise.html || '') + renderMarkdown(trechoNovo) } : {}),
      truncada:   cont.truncated,
      refsSuspeitas,
      apensadosStatus: extrairStatusAcolhimento(markdownCompleto),
      editadoEm:  new Date().toISOString(),
      editadoPor: state.config?.nomeUsuario || 'equipe',
    };
    delete it.analise.verificacaoIA;   // a verificação anterior era do texto truncado
    delete it.analise.revisado;        // texto novo: a revisão anterior não o cobre
    renderAnaliseCard(it);
    await fbSalvarAnalise(it);
    mostrarToast(cont.truncated ? 'Continuação ainda truncada — clique de novo se quiser.' : '✓ Análise completada', cont.truncated ? 'aviso' : 'sucesso');
    verificarNotaComIA(it, pdfBuffers, dadosPauta);
  } catch (e) {
    if (isAbortError(e)) {
      mostrarToast('Continuação cancelada.', 'aviso');
    } else {
      mostrarToast('Erro ao completar: ' + e.message, 'erro');
    }
  } finally {
    iaInFlightDec();
    btn.disabled = false;
    btn.innerHTML = 'Completar';
  }
}

// Rótulo do cenário de tramitação, derivado dos documentos anexados — espelha
// a prioridade de escolherDocumentos/cenarioHint. Usado na meta do card (fase
// de homologação).
function classificarCenario(docs = []) {
  const has = t => docs.some(d => d.tipo === t);
  // MPV: com PLV em mãos (o PAR da Câmara o traz anexo) é 8b; só com o
  // relatório do relator, o PLV é proposta e o rótulo diz isso; só o texto do
  // Executivo é 8a.
  if (docs.some(d => d.tipo === 'EMS' && d.mpv)) return CENARIO_MPV_8C;
  if (TIPOS_MPV.some(has)) {
    if (has('PAR_CMMPV') || has('PLV')) return CENARIO_MPV_8B;
    if (has('RELATORIO_CMMPV') || has('PRLP')) return CENARIO_MPV_8B_PROPOSTO;
    return CENARIO_MPV_8A;
  }
  if (has('PRL_ESPECIAL') || has('SBT_A_ESPECIAL')) return 'Cenário 9 — PEC (parecer da Comissão Especial)';
  if (has('PDL_TEOR'))                 return has('PRLP') || has('SBT_A') ? 'Cenário 10 — PDL na forma do substitutivo/parecer de Plenário' : 'Cenário 10 — PDL (decreto legislativo)';
  if (has('EMS'))                      return has('PRLP') ? 'Cenário 7 — EMS + parecer do relator' : 'Cenário 6 — retorno do Senado (EMS)';
  if (has('SSP'))                      return 'Cenário 5 — subemenda substitutiva (SSP)';
  if (has('PRLP') && has('SBT_A'))     return 'Cenário 4 — PRLP na forma do SBT-A';
  if (has('SBT_A'))                    return 'Cenário 2 — substitutivo de comissão (SBT-A)';
  if (has('PRLP') || has('PRLE'))      return 'Cenário 3 — parecer de plenário (PRLP)';
  if (has('INTEIRO_TEOR') || has('REDACAO_ORIGINAL')) return 'Cenário 1 — inteiro teor (sem parecer)';
  return '';
}

// ---------- Detecção de nota desatualizada (texto operativo) ----------
// Considera "operativo" o que está em votação: parecer de plenário (PRLP/PRLE),
// substitutivo adotado por comissão (SBT-A), subemenda (SSP) e emendas do
// Senado (EMS). Pareceres de comissão e apensados NÃO marcam desatualização.
// Na MPV, o parecer da Comissão Mista (PAR, com o PLV anexo), o PLV avulso e o
// Relatório Legislativo do Senado são o texto operativo: uma nota 8a (só o
// texto do Executivo) fica desatualizada quando qualquer um deles surge.
const TIPOS_OPERATIVOS = ['EMS', 'SSP', 'PRLP', 'PRLE', 'SBT_A', 'PRL_ESPECIAL', 'SBT_A_ESPECIAL', 'PAR_CMMPV', 'PLV', 'RELATORIO_CMMPV'];

// Documentos operativos ATUAIS, lidos do enriquecimento (sem rede no nível
// automático; o nível "botão" garante que enr.emendasSenado foi buscado antes).
function operativosAtuais(it) {
  const enr = it.enriquecimento || {};
  const par = enr.pareceresPlenario || {};
  const es  = enr.emendasSenado || {};
  const out = [];
  const add = (tipo, o, rotulo) => { if (o && o.url) out.push({ tipo, url: o.url, data: o.data || null, rotulo }); };
  add('PRLP', par.prlp, 'parecer do relator (PRLP)');
  add('PRLE', par.prle, 'parecer às emendas (PRLE)');
  add('SBT_A', par.sbtA, 'substitutivo de comissão (SBT-A)');
  // Em PEC a Comissão Especial é o texto operativo; em PL/PLP ela é apenas mais
  // um parecer (PARECER_COMISSAO) e não dispara desatualização.
  add('PRL_ESPECIAL', it.sigla === 'PEC' ? par.prlEspecial : null, 'parecer do relator da Comissão Especial (PEC)');
  add('SBT_A_ESPECIAL', it.sigla === 'PEC' ? par.sbtAEspecial : null, 'substitutivo adotado pela Comissão Especial (PEC)');
  add('EMS', es.ems, 'emendas do Senado (EMS)');
  add('SSP', es.ssp, 'subemenda substitutiva (SSP)');
  // MPV — espelha escolherDocumentos: o PAR da Câmara já traz o PLV anexo, então
  // PLV avulso e relatório do Senado só contam quando não há PAR.
  if (ehMPV(it)) {
    const m = enr.mpv || {};
    add('PAR_CMMPV', m.par, `parecer da Comissão Mista (${m.par?.rotulo || 'PAR'})`);
    add('PLV', m.par ? null : m.plv, `Projeto de Lei de Conversão (${m.plv?.rotulo || 'PLV'})`);
    add('RELATORIO_CMMPV', m.par ? null : m.relatorioSenado, 'Relatório Legislativo da Comissão Mista (Senado)');
    add('EMS', m.ems, `emendas do Senado ao PLV (${m.ems?.rotulo || 'EMS'})`);
  }
  return out;
}

// Compara o texto operativo da análise salva com o atual. Retorna { novos: [...] }
// quando surgiu um documento operativo com URL nova E data posterior à do
// documento operativo mais recente que embasou a análise (a checagem de data
// evita falso positivo com documentos antigos não-operativos naquele cenário,
// ex.: PRLP anterior ao retorno do Senado). novos=[] → em dia. null → N/A.
function desatualizacaoOperativa(it) {
  if (!it.analise?.documentos || it.analise.docsDoAnalista) return null;
  // requerimento de urgência: o texto operativo é o do projeto-alvo
  if (ehUrgenciaComProjeto(it)) it = Object.assign(itemComoProjeto(it), { analise: it.analise });
  if (it.tipoCategoria !== 'projeto') return null;
  const salvos = it.analise.documentos.filter(d => TIPOS_OPERATIVOS.includes(d.tipo));
  const urlsSalvas = new Set(salvos.map(d => d.url));
  const datasSalvas = salvos
    .map(d => { const m = (d.rotulo || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; })
    .filter(Boolean)
    .sort();
  const dataMaxSalva = datasSalvas.length ? datasSalvas[datasSalvas.length - 1] : null;
  const novos = operativosAtuais(it).filter(d =>
    // `>=`, não `>`: versão nova publicada no MESMO dia (PRLP 3 depois do PRLP 2, comum durante a
    // sessão) tem URL nova e a mesma data — com `>` a verificação respondia "em dia" (revisão de 11/11/2026).
    d.url && !urlsSalvas.has(d.url) && (!dataMaxSalva || (d.data && d.data >= dataMaxSalva))
  );
  return { novos };
}

async function escolherDocumentos(it) {
  const enr  = it.enriquecimento || (it.enriquecimento = {});
  const docs = [];

  // O enriquecimento falhou antes de achar o id (API da Câmara fora do ar,
  // 04/11/2026): resolve aqui — resolveProposicao cai no portal se a API não
  // responder. Sem o id não há parecer, redação final nem inteiro teor.
  // Notas individuais: texto sem número não existe em Casa nenhuma (os documentos são os que o servidor
  // anexar), e a matéria do Senado usa SÓ os documentos de lá — na Câmara, o mesmo número pode ser outra proposição.
  if (it.textoProprio) return [];
  if (it.fonteSenado) return (it.provisorio?.senado?.documentos || []).map(d => ({ tipo: d.tipo, rotulo: d.rotulo, url: d.url, data: d.data, doSenado: true }));
  if (!enr.idProposicao) {
    const a = it.tipoCategoria === 'requerimento' && it.projetoUrgenciado ? it.projetoUrgenciado : it;
    if (a.sigla !== 'REQ') {
      try {
        const prop = await resolveProposicao(a.sigla, a.numero, a.ano);
        enr.idProposicao = prop.id;
        if (!enr.urlInteiroTeor) enr.urlInteiroTeor = prop.urlInteiroTeor;
      } catch (e) { if (isAbortError(e)) throw e; console.warn('Id da proposição não resolvido ao gerar:', e.message); }
    }
  }

  // Matéria que a Câmara ainda não registrou: os documentos são os do Senado (senado-materia.js). Sem
  // eles, a lista vai vazia e a geração oferece anexar o documento ou escrever a nota à mão.
  if (!enr.idProposicao && it.provisorio) {
    return (it.provisorio.senado?.documentos || []).map(d => ({ tipo: d.tipo, rotulo: d.rotulo, url: d.url, data: d.data, doSenado: true }));
  }

  // Requerimento de urgência: os documentos são os do projeto-alvo, pelos mesmos cenários (PRLP, SBT-A, SSP,
  // EMS, MPV, PEC, PDL). `p` é o item visto como projeto; o enriquecimento é o mesmo objeto.
  const p = ehUrgenciaComProjeto(it) ? itemComoProjeto(it) : it;
  if (p.tipoCategoria === 'projeto') {
    // Corrida ao gerar logo após importar (ou com a pauta recém-carregada do
    // Firebase): a espera de 30 s em gerarAnaliseItem pode estourar antes de o
    // enriquecimento chegar aos pareceres, que é sua última etapa. Sem isto o
    // item caía no ramo final e a nota saía sobre o inteiro teor, declarando
    // "Cenário 1 — sem parecer" quando havia PRLP/SBT-A. Resolve sob demanda,
    // como já se faz com MPV, EMS/SSP e apensados.
    // `semVotado`: lista lida por versão anterior (pauta já aberta ou vinda do Firebase), sem a marca de
    // parecer votado ou não — relê, para o rótulo do documento sair certo ao regerar a nota.
    const semVotado = (enr.pareceresPlenario?.comissoes || []).some(c => c.votado === undefined);
    if ((!enr.pareceresPlenario || enr.pareceresPlenario.falha || semVotado) && enr.idProposicao) {
      try { const lidos = await buscarPareceresPlenario(enr.idProposicao); if (!semVotado || !lidos.falha) enr.pareceresPlenario = lidos; }
      catch (e) { console.warn('Falha ao buscar pareceres de plenário sob demanda:', e.message); }
    }
    // Página de pareceres que não veio NÃO é "sem parecer": seguir daria uma
    // nota de Cenário 1 sobre o inteiro teor com PRLP/SBT-A publicados.
    if (enr.idProposicao && !ehMPV(p) && (!enr.pareceresPlenario || enr.pareceresPlenario.falha)) {
      throw new Error('Não consegui ler a página de pareceres na Câmara — tente de novo em instantes (sem ela a nota sairia como "sem parecer").');
    }
    const par = enr.pareceresPlenario || {};

    // Emendas do Senado (EMS) e Subemenda Substitutiva (SSP) vivem na página de
    // emendas — busca sob demanda (só ao gerar), com cache no próprio item.
    // PECs e PDLs seguem rito próprio (sem retorno do Senado).
    if (p.sigla !== 'PEC' && !ehPDL(p) && !ehMPV(p) && (enr.emendasSenado === undefined || enr.emendasSenado.falha) && enr.idProposicao) {
      try { enr.emendasSenado = await buscarEmendasSenadoESSP(enr.idProposicao); }
      catch (e) { console.warn('Falha ao buscar EMS/SSP:', e.message); enr.emendasSenado = { ems: null, ssp: null, falha: true }; }
      // Página de emendas que não veio NÃO é "sem emendas do Senado": seguir daria uma nota sobre o
      // texto anterior ao Senado. (Com a EMS em mãos o cenário já está definido, e a nota segue.)
      if (enr.emendasSenado.falha && !enr.emendasSenado.ems) {
        throw new Error('Não consegui ler a página de emendas na Câmara — tente de novo em instantes (sem ela, um projeto que voltou do Senado sairia analisado sobre o texto anterior).');
      }
    }
    const { ems = null, ssp = null } = enr.emendasSenado || {};

    const pe = par.prlEspecial;
    const se = par.sbtAEspecial;
    const rotuloPRLESP  = pe && `Parecer do Relator da Comissão Especial (PRL${pe.sequencial ? ' nº ' + pe.sequencial : ''}${pe.dataBR ? ' de ' + pe.dataBR : ''})`;
    const rotuloSBTAESP = se && `Substitutivo adotado pela Comissão Especial (SBT-A${se.sequencial ? ' nº ' + se.sequencial : ''}${se.dataBR ? ' de ' + se.dataBR : ''})`;
    const rotuloPRLP = par.prlp && `PRLP${par.prlp.sequencial ? ' nº ' + par.prlp.sequencial : ''}${par.prlp.dataBR ? ' de ' + par.prlp.dataBR : ''}`;
    const rotuloPRLE = par.prle && `PRLE${par.prle.sequencial ? ' nº ' + par.prle.sequencial : ''}${par.prle.dataBR ? ' de ' + par.prle.dataBR : ''}`;
    const rotuloSBTA = par.sbtA && `Substitutivo adotado por comissão (SBT-A${par.sbtA.sequencial ? ' nº ' + par.sbtA.sequencial : ''}${par.sbtA.comissao ? ' — ' + par.sbtA.comissao : ''}${par.sbtA.dataBR ? ' de ' + par.sbtA.dataBR : ''})`;
    const rotuloEMS  = ems && `Emendas do Senado (EMS)${ems.dataBR ? ' de ' + ems.dataBR : ''}`;
    const rotuloSSP  = ssp && `Subemenda Substitutiva de Plenário (SSP)${ssp.dataBR ? ' de ' + ssp.dataBR : ''}`;

    if (ehMPV(p)) {
      // ── Cenário 8 (MPV) ───────────────────────────────────────────────
      // O acervo é do Senado/Congresso (Comissão Mista) — ver mpv.js. Ordem:
      //  - PAR da Câmara: relatório + conclusão ("Emendas nºs … acolhidas") +
      //    PLV anexo, tudo num PDF → basta ele (o PLV avulso repetiria 11 págs);
      //  - sem PAR: Relatório Legislativo do Senado (o parecer) + PLV (texto
      //    final da Comissão ou PLV autuado na Câmara);
      //  - PRLP, se houver: parecer proferido em Plenário (sem precedente até
      //    02/09/2026 — entra para o caso de a Comissão Mista não deliberar);
      //  - texto original da MPV sempre (8a é só ele; em 8b é a base do cotejo).
      // Enriquecimento ainda sem mpv (corrida ao gerar logo após importar) →
      // resolve sob demanda, como EMS/SSP.
      // (cache de versão anterior, sem o campo `ems`, é refeito: a MPV pode ter voltado do Senado depois dele)
      if (enr.mpv === undefined || (enr.mpv && !('ems' in enr.mpv))) enr.mpv = await resolverMPVDeclarando(p, enr.idProposicao);
      const m = enr.mpv || {};
      const dataBR = o => o?.data ? ' de ' + o.data.split('-').reverse().join('/') : '';
      if (m.ems) {
        // ── Cenário 8c: a MPV voltou do Senado com emenda(s) ao PLV (17/12/2026: MPV 1393/2026, EMS 17/2026) ──
        // O que a Câmara vota são as emendas do Senado; o texto-base é o PLV que a Câmara aprovou (autógrafo). As
        // instruções da nota são as do retorno do Senado (cenários 6/7), com o aviso de que é MPV.
        docs.push({ tipo: 'EMS', mpv: true, rotulo: `${m.ems.especie || 'Emendas do Senado'} ao ${m.plv?.rotulo || 'Projeto de Lei de Conversão'} (${m.ems.rotulo}${dataBR(m.ems)})`, url: m.ems.url });
        if (par.prlp && par.prlp.data && m.ems.data && par.prlp.data >= m.ems.data) docs.push({ tipo: 'PRLP', rotulo: `Parecer proferido em Plenário sobre as emendas do Senado (${rotuloPRLP})`, url: par.prlp.url });
        if (m.autografoCamara) docs.push({ tipo: 'AUTOGRAFO', rotulo: `Autógrafo — ${m.plv?.rotulo || 'PLV'} aprovado pela Câmara${dataBR(m.autografoCamara)}`, url: m.autografoCamara.url });
        else if (m.plv) docs.push({ tipo: 'TEXTO_CAMARA', rotulo: `Projeto de Lei de Conversão (${m.plv.rotulo}${dataBR(m.plv)}) — texto da Comissão Mista (o aprovado pela Câmara pode ter mudanças de Plenário)`, url: m.plv.url });
      } else if (m.par) {
        docs.push({ tipo: 'PAR_CMMPV', rotulo: `Parecer da Comissão Mista (${m.par.rotulo}${dataBR(m.par)}) — relatório, conclusão e PLV anexo`, url: m.par.url });
      } else {
        if (m.relatorioSenado) docs.push({ tipo: 'RELATORIO_CMMPV', rotulo: `Relatório Legislativo da Comissão Mista (Senado${dataBR(m.relatorioSenado)})`, url: m.relatorioSenado.url });
        if (m.plv) docs.push({ tipo: 'PLV', rotulo: `Projeto de Lei de Conversão (${m.plv.rotulo}${dataBR(m.plv)}) — ${m.plv.fonte}`, url: m.plv.url });
      }
      if (!m.ems) {   // no 8c, o parecer de Plenário (se posterior à EMS) já entrou; o texto do Executivo não é mais a base
        if (par.prlp) docs.push({ tipo: 'PRLP', rotulo: `Parecer proferido em Plenário (${rotuloPRLP})`, url: par.prlp.url });
        const original = m.original?.url || enr.urlInteiroTeor;
        if (original) docs.push({ tipo: 'MPV_TEOR', rotulo: 'Texto original da Medida Provisória (inteiro teor)', url: original });
      }
    } else if (p.sigla === 'PEC') {
      // ── Cenário 9 (PEC) ───────────────────────────────────────────────
      // Proposta de Emenda à Constituição: o texto que vai a Plenário é o do
      // parecer de mérito da Comissão Especial. Anexa o ÚLTIMO PRL (parecer do
      // relator) dessa comissão como documento operativo e a redação original
      // para o cotejo. O parecer de admissibilidade da CCJC entra adiante (no
      // laço de pareceres das comissões).
      // Sem PRL da Especial, o parecer pode ter sido proferido DIRETAMENTE EM
      // PLENÁRIO — é o caso da PEC 45/2019 (reforma tributária), cuja página de
      // pareceres só traz PRLP 1 a 3 e SBT 1, sem nenhum PRL da Comissão
      // Especial. Até 14/09/2026 esse ramo descartava PRLP/PRLE e a nota saía
      // sobre o texto original afirmando que não havia parecer. Só restando o
      // inteiro teor é que a PEC está mesmo em fase de admissibilidade.
      if (pe) docs.push({ tipo: 'PRL_ESPECIAL', rotulo: rotuloPRLESP, url: pe.url });
      if (se) docs.push({ tipo: 'SBT_A_ESPECIAL', rotulo: rotuloSBTAESP, url: se.url });
      if (!pe && !se) {
        if (par.prlp) docs.push({ tipo: 'PRLP', rotulo: rotuloPRLP, url: par.prlp.url });
        if (par.prle) docs.push({ tipo: 'PRLE', rotulo: rotuloPRLE, url: par.prle.url });
        if (par.sbtA) docs.push({ tipo: 'SBT_A', rotulo: rotuloSBTA, url: par.sbtA.url });
      }
      if (enr.urlInteiroTeor) docs.push({ tipo: 'REDACAO_ORIGINAL', rotulo: 'Redação original (inteiro teor)', url: enr.urlInteiroTeor });
    } else if (ehPDL(p)) {
      // ── Cenário 10 (PDL) ──────────────────────────────────────────────
      // Decreto Legislativo: o texto votado é o próprio decreto (inteiro teor,
      // que inclui a justificação — descreve o ato aprovado/sustado). Os
      // pareceres das comissões entram adiante (laço de pareceres).
      if (enr.urlInteiroTeor) docs.push({ tipo: 'PDL_TEOR', rotulo: 'Inteiro teor do Decreto Legislativo (texto e justificação)', url: enr.urlInteiroTeor });
      // Quando há substitutivo adotado por comissão (SBT-A) ou parecer de Plenário (PRLP/PRLE), é ESSE o texto em
      // votação — e é o que desatualizacaoOperativa compara. CASO REAL (24/11/2026): PDL 366/2025 (tratado com a
      // Guiana) tem o SBT-A 1 da CCJC de 17/11/2026; a nota não o anexava, e o selo "Pode estar desatualizada"
      // voltava a cada verificação, mesmo com a nota regerada.
      if (par.prlp) docs.push({ tipo: 'PRLP', rotulo: rotuloPRLP, url: par.prlp.url });
      if (par.prle) docs.push({ tipo: 'PRLE', rotulo: rotuloPRLE, url: par.prle.url });
      if (par.sbtA) docs.push({ tipo: 'SBT_A', rotulo: rotuloSBTA, url: par.sbtA.url });
    } else if (ems) {
      // ── Cenários 6/7 (retorno do Senado) ──────────────────────────────
      // Fluxo: o projeto foi aprovado pela Câmara (casa iniciadora), seguiu ao
      // Senado (casa revisora) e retorna agora com emendas ou substitutivo do
      // Senado. O que a Câmara vota é a aceitação/rejeição dessas alterações.
      // Documentos relevantes:
      //  - EMS  : as emendas/substitutivo do Senado (texto operativo da votação);
      //  - PRLP : parecer do relator sobre as emendas do Senado (acatadas ×
      //    rejeitadas). SÓ é o parecer dessas emendas se for POSTERIOR ao EMS —
      //    um PRLP da 1ª passagem (anterior ao Senado) nada tem a ver com elas.
      //    Com PRLP pós-EMS → Cenário 7; sem ele → Cenário 6.
      //  - "texto aprovado pela Câmara" = o AUTÓGRAFO (sigla "AA ... MESA",
      //    descrição "Autógrafo", na página de Histórico de Pareceres) — é a
      //    redação que efetivamente saiu da Câmara rumo ao Senado, e cujo
      //    resumo dá ao analista a percepção do que foi enviado. Quando não
      //    houver Autógrafo, cai no inteiro teor (texto original) como aproximação.
      // O PRLE NÃO é anexado neste caso (não é o documento operativo).
      // `>=`: o parecer proferido no mesmo dia em que as emendas do Senado chegaram é o delas
      const prlpPosEMS = !!(par.prlp && par.prlp.data && ems.data && par.prlp.data >= ems.data);
      docs.push({ tipo: 'EMS', rotulo: rotuloEMS, url: ems.url });
      if (prlpPosEMS) docs.push({ tipo: 'PRLP', rotulo: rotuloPRLP, url: par.prlp.url });
      if (par.autografo) {
        docs.push({ tipo: 'AUTOGRAFO', rotulo: `Autógrafo — texto aprovado pela Câmara${par.autografo.dataBR ? ' de ' + par.autografo.dataBR : ''}`, url: par.autografo.url });
      } else if (enr.urlInteiroTeor) {
        docs.push({ tipo: 'TEXTO_CAMARA', rotulo: 'Texto aprovado pela Câmara (inteiro teor)', url: enr.urlInteiroTeor });
      }
    } else if (par.prlp || par.prle) {
      // Cenários 3/4/5: há parecer preliminar de plenário. Anexa PRLP/PRLE e,
      // quando existirem, o SBT-A adotado (cenário 4) e a SSP (cenário 5). A
      // redação original entra para o cotejo dispositivo a dispositivo.
      if (par.prlp) docs.push({ tipo: 'PRLP', rotulo: rotuloPRLP, url: par.prlp.url });
      if (par.prle) docs.push({ tipo: 'PRLE', rotulo: rotuloPRLE, url: par.prle.url });
      if (par.sbtA && !ssp) docs.push({ tipo: 'SBT_A', rotulo: rotuloSBTA, url: par.sbtA.url });
      if (ssp)      docs.push({ tipo: 'SSP',   rotulo: rotuloSSP,  url: ssp.url });
      if (enr.urlInteiroTeor) docs.push({ tipo: 'REDACAO_ORIGINAL', rotulo: 'Redação original (inteiro teor)', url: enr.urlInteiroTeor });
    } else if (par.sbtA) {
      // Cenário 2: substitutivo adotado por comissão, sem parecer de plenário.
      docs.push({ tipo: 'SBT_A', rotulo: rotuloSBTA, url: par.sbtA.url });
      if (enr.urlInteiroTeor) docs.push({ tipo: 'REDACAO_ORIGINAL', rotulo: 'Redação original (inteiro teor)', url: enr.urlInteiroTeor });
    } else if (ssp) {
      // Subemenda substitutiva sem PRLP/PRLE detectados.
      docs.push({ tipo: 'SSP', rotulo: rotuloSSP, url: ssp.url });
      if (enr.urlInteiroTeor) docs.push({ tipo: 'REDACAO_ORIGINAL', rotulo: 'Redação original (inteiro teor)', url: enr.urlInteiroTeor });
    } else if (enr.urlInteiroTeor) {
      // Cenário 1: sem parecer de comissão/plenário e sem substitutivo adotado.
      docs.push({ tipo: 'INTEIRO_TEOR', rotulo: 'Inteiro teor da proposição', url: enr.urlInteiroTeor });
    }

    // Pareceres das comissões por onde a proposição já tramitou (todos), em
    // ordem cronológica, anexados à chamada principal para que a IA compare os
    // substitutivos entre si e isole a contribuição de cada comissão. Inclui o
    // parecer da Comissão Especial (em PLs/PLPs) — na PEC, porém, a Especial é o
    // documento operativo (PRL_ESPECIAL) e não se repete aqui.
    // Na MPV o parecer da Comissão Mista já entrou acima (PAR/RELATORIO); a
    // página de pareceres da Câmara não é a fonte dela.
    const comissoesCron = ehMPV(p) ? [] : [...(par.comissoes || [])]
      .filter(pc => !(p.sigla === 'PEC' && pc.especial))
      .sort((a, b) => (a.data || '').localeCompare(b.data || ''));
    for (const pc of comissoesCron) {
      const nomeCom = pc.especial ? 'Comissão Especial' : `Comissão ${pc.comissao}`;
      const quando = pc.dataBR ? ' de ' + pc.dataBR : '';
      // `votado === false`: parecer apresentado pelo(a) relator(a) e não deliberado (ver buscarPareceresPlenario).
      // Enriquecimento antigo, sem o campo, fica com o rótulo de antes.
      const naoVotado = pc.votado === false;
      docs.push({
        tipo: 'PARECER_COMISSAO',
        rotulo: naoVotado ? `Parecer do(a) relator(a) na ${nomeCom}${quando} — ainda não votado pela comissão`
          // duas datas no rótulo quando diferem: a do parecer do(a) relator(a) e a da deliberação
          : pc.votadoEm && pc.dataBR && pc.votadoEm !== pc.dataBR
            ? `Parecer da ${nomeCom} — parecer do(a) relator(a) de ${pc.dataBR}; ${pc.votadoPor === 'SBT-A' ? 'substitutivo adotado pela comissão em' : 'aprovado pela comissão em'} ${pc.votadoEm}`
            : `Parecer da ${nomeCom}${quando}`,
        url: pc.url,
        ...(naoVotado ? { naoVotado: true } : {}),
      });
    }
  } else if (it.sigla === 'REC' && it.tipoCategoria === 'requerimento') {
    // Recurso: o documento vem do último parecer aprovado da CCJC (apurarRecurso).
    if (enr.recurso === undefined && enr.idProposicao) {
      try { enr.recurso = await apurarRecurso(enr.idProposicao); }
      catch (e) { if (isAbortError(e)) throw e; enr.recurso = { falha: true, aviso: 'parecer da CCJC não lido (' + e.message + ')' }; }
    }
    const r = enr.recurso || {};
    if (r.alvo && r.alvo.tipo === 'SBT_A') {
      docs.push({ tipo: 'SBT_A', rotulo: r.alvo.rotulo, url: r.alvo.url });
      if (enr.urlInteiroTeor) docs.push({ tipo: 'REDACAO_ORIGINAL', rotulo: 'Redação original (inteiro teor)', url: enr.urlInteiroTeor });
    } else if (enr.urlInteiroTeor) {
      docs.push({ tipo: 'INTEIRO_TEOR', rotulo: 'Inteiro teor da proposição', url: enr.urlInteiroTeor });
    }
    if (r.docCCJC) docs.push({ tipo: 'PARECER_COMISSAO', rotulo: r.docCCJC.rotulo, url: r.docCCJC.url });
    if (r.alvo && r.alvo.tipo === 'PARECER_COMISSAO') docs.push({ tipo: 'PARECER_COMISSAO', rotulo: r.alvo.rotulo, url: r.alvo.url });
  } else if (it.tipoCategoria === 'redacao_final') {
    // Redação Final: analisa o documento próprio (raspado da ficha de
    // tramitação na caixa "Documentos Anexos e Referenciados"). Cai no
    // inteiro teor se a Redação Final ainda não estiver publicada.
    if (enr.urlRedacaoFinal === undefined && enr.idProposicao) {
      // Enriquecimento interrompido (API fora) antes desta etapa: busca agora.
      try { enr.urlRedacaoFinal = await buscarRedacaoFinal(enr.idProposicao); }
      catch (e) { if (isAbortError(e)) throw e; console.warn('Redação Final não buscada:', e.message); }
    }
    if (enr.urlRedacaoFinal) {
      docs.push({ tipo: 'REDACAO_FINAL', rotulo: 'Redação Final', url: enr.urlRedacaoFinal });
    } else if (enr.urlInteiroTeor) {
      docs.push({ tipo: 'INTEIRO_TEOR', rotulo: 'Inteiro teor da proposição', url: enr.urlInteiroTeor });
    }
  } else {
    if (enr.urlInteiroTeor) docs.push({ tipo: 'INTEIRO_TEOR', rotulo: 'Inteiro teor da proposição', url: enr.urlInteiroTeor });
  }

  // Apensados podem ainda não ter sido resolvidos pelo enriquecimento assíncrono
  // (corrida quando a nota é gerada logo após carregar a pauta). Garante a
  // resolução sob demanda — mesmo padrão de EMS/SSP acima — para que o resumo
  // do apensado Podemos não fique faltando.
  if (enr.apensadosPodemos === undefined && enr.idProposicao) {
    try {
      const alvoAp = _alvoItem(it);
      const apensados = await resolverApensados(enr.idProposicao, `${alvoAp.sigla} ${alvoAp.numero}/${alvoAp.ano}`);
      enr.apensados = apensados;
      enr.apensadosPodemos = apensados.filter(ap => ap.autoriaPodemos);
      const incertos = apensados.filter(ap => ap.autoriaIncerta).length;
      if (incertos) enr.apensadosFalha = `autoria de ${incertos} apensado(s) não verificada`;
    } catch (e) { console.warn('Falha ao resolver apensados sob demanda:', e.message); }
  }

  // Apensado(s) de autoria do Podemos (qualquer cenário): anexa o inteiro teor
  // de cada um para que a nota traga um resumo próprio (tópico antes de
  // "Argumentos favoráveis e contrários"). A URL é buscada sob demanda e
  // cacheada no objeto do apensado, evitando refazer a chamada.
  for (const ap of (enr.apensadosPodemos || [])) {
    if (ap.urlInteiroTeor === undefined) {
      try {
        const det = await fetchJson(`${API_BASE}/proposicoes/${ap.id}`);
        ap.urlInteiroTeor = det.dados?.urlInteiroTeor || null;
      } catch (e) { ap.urlInteiroTeor = null; }
    }
    if (ap.urlInteiroTeor) {
      const auts = (ap.autores || []).filter(a => a.isPodemos).map(a => a.nome).join(', ');
      docs.push({
        tipo: 'APENSADO_PODEMOS',
        rotulo: `Apensado do Podemos — ${ap.siglaTipo} ${ap.numero}/${ap.ano}${auts ? ' (autoria: ' + auts + ')' : ''} — inteiro teor`,
        url: ap.urlInteiroTeor,
      });
    }
  }

  // No requerimento, o decreto legislativo é "o projeto" (a nota do requerimento usa o prompt geral, não o do PDL).
  if (p !== it) for (const d of docs) if (d.tipo === 'PDL_TEOR') { d.tipo = 'INTEIRO_TEOR'; d.rotulo = 'Inteiro teor da proposição'; }
  return docs;
}

// ============================================================
//  REAPROVEITAMENTO ENTRE REQUERIMENTO DE URGÊNCIA E PROJETO
// ============================================================
// Uma pauta traz, com frequência, o requerimento de urgência de um projeto e
// o próprio projeto. O requerimento NÃO tem texto próprio a analisar: o módulo
// o analisa sobre os documentos do projeto-alvo (ver escolherDocumentos; até
// 23/11/2026, só sobre o inteiro teor). As duas análises leem os MESMOS PDFs e
// a segunda chamada à IA é desperdício.
//
// O que NÃO se pode fazer é reaproveitar por identidade ("é o mesmo projeto").
// Uma análise salva antes de o parecer sair foi feita sobre o texto original e
// descreveria outra coisa. Seria o mesmo erro que desatualizacaoOperativa existe para pegar. Por
// isso a condição é a IGUALDADE DOS DOCUMENTOS, verificada pela URL, e não o
// parentesco entre os itens.

/** Os dois itens tratam da mesma proposição? (requerimento ↔ projeto urgenciado) */
function mesmaProposicao(a, b) {
  const alvo = it => it.tipoCategoria === 'requerimento' && it.projetoUrgenciado
    ? it.projetoUrgenciado
    : { sigla: it.sigla, numero: it.numero, ano: it.ano };
  const x = alvo(a), y = alvo(b);
  if (!x?.sigla || !y?.sigla) return false;
  return x.sigla === y.sigla && String(x.numero) === String(y.numero) && String(x.ano) === String(y.ano);
}

/** Conjunto de URLs de um rol de documentos, para comparar dois roles. */
function chaveDocumentos(docs = []) {
  return (docs || []).map(d => d.url).filter(Boolean).sort().join('|');
}

/**
 * Análise já pronta, em outro item da MESMA pauta, que leu exatamente os
 * mesmos documentos que `docs`. Devolve o item irmão, ou null.
 */
function analiseIrmaAproveitavel(it, docs) {
  if (!state.pauta || !docs.length) return null;
  const alvoDocs = chaveDocumentos(docs);
  for (const outro of state.pauta.itens) {
    if (outro === it) continue;
    if (!outro.analise || outro.analiseStatus !== 'ok') continue;
    if (outro.analise.manual) continue;                 // nota escrita à mão não se replica
    if (outro.analise.docsDoAnalista) continue;         // nem a feita sobre documento entregue pelo analista
    if (!mesmaProposicao(it, outro)) continue;
    if (chaveDocumentos(outro.analise.documentos) !== alvoDocs) continue;
    return outro;
  }
  return null;
}

/** Copia a análise do irmão para `it`, deixando a origem registrada. */
function aproveitarAnalise(it, irma, docs) {
  const rotuloIrma = `${tipoLabel(irma.sigla)} ${irma.numero}/${irma.ano}${irma.ordem ? ' (item ' + irma.ordem + ')' : ''}`;
  it.analise = {
    ...irma.analise,
    documentos:  docs.map(d => ({ tipo: d.tipo, rotulo: d.rotulo, url: d.url })),
    cenario:     it.tipoCategoria === 'projeto' ? classificarCenario(docs) : '',
    parecerKey:  parecerKey(it),
    analista:    it.analista || '',
    // Procedência explícita: quem lê a nota precisa saber que ela não foi
    // gerada para este item, e o card mostra isso na meta.
    reaproveitadaDe: rotuloIrma,
    reaproveitadaEm: new Date().toISOString(),
    editadoEm:   undefined,
    editadoPor:  undefined,
  };
  it.analiseStatus = 'ok';
  it.desatualizacao = null;
  // O apelido pode viver no item ou só na análise salva (é assim que ele volta
  // do Firebase) — aproveitar os dois evita outra chamada à IA só para renomear.
  const apelidoIrma = irma.apelido || irma.analise?.apelido;
  if (!it.apelido && apelidoIrma) it.apelido = apelidoIrma;
  renderAnaliseCard(it);
  fbSalvarAnalise(it).catch(e => console.warn('Firebase save falhou:', e.message));
  mostrarToast(`✓ Análise reaproveitada de ${rotuloIrma} — mesmos documentos, sem nova chamada à IA`, 'sucesso');
}

function parecerKey(it) {
  if (it.tipoCategoria === 'redacao_final') return 'redacao-final';
  if (it.tipoCategoria === 'requerimento') return 'inteiro-teor';
  if (it.relator?.data) return 'parecer-' + (parseDataBR(it.relator.data) || it.relator.data);
  return 'inteiro-teor';
}

// Seção "Argumentos favoráveis e contrários": é a única em que a nota pode ir além dos documentos — e era
// por ela que entravam fatos inventados. CASO REAL (11/11/2026): a nota do PL 2475/2025 (maus-tratos a
// animais) falou em "tração animal", que não aparece em nenhum dos 15 documentos da proposição; a emenda
// em discussão falava em "práticas agropecuárias com animais de produção". O raciocínio pode ser geral; os
// fatos, não.
const REGRA_ARGUMENTOS = 'Construa os argumentos a partir do que os documentos trazem (justificação, pareceres, votos, emendas e seus fundamentos). Os contrapontos que os documentos não trazem podem ser de ordem geral (custo, eficácia, proporcionalidade, segurança jurídica, impacto sobre quem é atingido), mas **não introduza fatos, exemplos, atividades, práticas, setores, grupos, casos, dados ou números que não apareçam nos documentos**: se o documento fala de uma categoria ("práticas agropecuárias", "pequenas empresas"), use a mesma categoria, sem acrescentar exemplos que ele não cita. Apresente cada argumento como ponderação, não como fato.';
// Forma da nota (19/11/2026). Medido nas notas salvas: com o MESMO prompt, o gemini-3.1-flash-lite começava em "## Objetivo",
// sem listas, com mediana de 4,5 mil caracteres; o claude-opus-5-5 punha título "# Nota Técnica: …" (8 de 11 notas),
// mediana de 15 itens de lista por nota e 9,3 mil caracteres. O pedido de "parágrafos corridos" não bastava.
const FORMATO_PADRAO_NOTA = 'FORMATO OBRIGATÓRIO — é o padrão das notas da Liderança; siga à risca, qualquer que seja o seu estilo habitual de resposta:\n- A resposta começa diretamente na linha da primeira seção ("## …"). Não escreva título geral (nenhuma linha com um só "#", nada como "Nota Técnica: PL …"), cabeçalho, saudação, introdução nem fecho.\n- Use só as seções pedidas, na ordem pedida, sem criar outras e sem subtítulos ("###").\n- O texto é em parágrafos corridos. Em regra, de um a três parágrafos por seção; não quebre o raciocínio em parágrafos de uma ou duas frases.\n- Lista só onde este enunciado autoriza, sempre em um único nível (nunca lista dentro de lista). Nunca use tabelas nem linhas divisórias ("---").\n- Negrito só onde este enunciado pede (os rótulos "Argumentos favoráveis:" e "Argumentos contrários:"); não use negrito para rotular itens de lista nem para destacar termos.\n- Seja sucinto: a nota é lida em poucos minutos e tem, em regra, de 600 a 900 palavras; passe disso só quando houver muitos dispositivos ou emendas a descrever. Não repita em uma seção o que já foi dito em outra.';

function montarPrompt(it, docs = [], instrucoesExtra = '', extras = {}) {
  const enr = it.enriquecimento || {};
  const apensadosPodemos = (enr.apensadosPodemos || []).map(ap => {
    const auts = (ap.autores || []).filter(a => a.isPodemos).map(a => a.nome).join(', ');
    return `- ${ap.siglaTipo} ${ap.numero}/${ap.ano}${auts ? ' (autor(es) Podemos: ' + auts + ')' : ''}`;
  }).join('\n');

  const contextoPodemos = [
    enr.autoriaPodemos ? '⚠ ATENÇÃO: O projeto principal é de autoria de deputado(a) do Podemos.' : null,
    enr.apensadosPodemos?.length ? `⚠ ATENÇÃO: Há apensado(s) de autoria Podemos:\n${apensadosPodemos}` : null,
  ].filter(Boolean).join('\n');

  // Seção própria para o(s) projeto(s) apensado(s) de autoria do Podemos, cujo
  // inteiro teor foi anexado (tipo APENSADO_PODEMOS). Entra ANTES de "Argumentos
  // favoráveis e contrários". Resume cada apensado para dar visibilidade ao que
  // a bancada propôs sobre o mesmo tema.
  // Apensados Podemos sem inteiro teor disponível: o resumo é feito pela ementa
  // (anexada inline no prompt), para nunca ficar "identificado mas sem resumo".
  const apensadosSemTeor = (enr.apensadosPodemos || []).filter(ap => !ap.urlInteiroTeor);
  const totalApens = (enr.apensadosPodemos || []).length;
  const plApens = totalApens > 1;
  // Quando há texto consolidado em votação (substitutivo de comissão/plenário,
  // subemenda ou redação final), pede-se à IA que avalie se a ideia do apensado
  // foi incorporada — os dois textos já estão na mesma chamada.
  const apensadoVsTexto = totalApens &&
    docs.some(d => ['SBT_A', 'PRLP', 'PRLE', 'SSP', 'REDACAO_FINAL', 'PRL_ESPECIAL', 'SBT_A_ESPECIAL', 'PAR_CMMPV', 'PLV'].includes(d.tipo));
  const instrIncorporacao = apensadoVsTexto
    ? ' Em seguida, como há texto consolidado em votação (substitutivo, subemenda ou redação final), acrescente para cada apensado **uma NOVA linha (um item de lista próprio, logo abaixo do resumo daquele apensado)** dedicada à avaliação de incorporação. Essa linha deve **começar EXATAMENTE** com o marcador `[[ACOLHIMENTO:NIVEL NUMERO/ANO]]`, em que NIVEL é uma destas três palavras — `ACOLHIDO` (ideia incorporada integralmente), `PARCIAL` (incorporada em parte) ou `NAO` (não incorporada) — e NUMERO/ANO é o número do próprio apensado (ex.: `[[ACOLHIMENTO:PARCIAL 1405/2026]]`). Logo após o marcador, escreva 1 a 2 frases justificando, apontando os dispositivos e, se o parecer/relatório mencionar o apensado, o que o(a) relator(a) decidiu; caso contrário, faça o cotejo entre o apensado e o texto em votação. Reproduza o marcador literalmente, sem alterar o formato, e **não** repita a conclusão de acolhimento na linha de resumo — ela vai apenas nesta linha do marcador.'
    : '';
  // Ementas dos apensados sem inteiro teor, fornecidas como base de resumo.
  const blocoEmentasApensados = apensadosSemTeor.length
    ? '\nApensado(s) Podemos SEM inteiro teor disponível — baseie o resumo na ementa abaixo:\n' +
      apensadosSemTeor.map(ap => {
        const auts = (ap.autores || []).filter(a => a.isPodemos).map(a => a.nome).join(', ');
        return `- ${ap.siglaTipo} ${ap.numero}/${ap.ano}${auts ? ' (' + auts + ')' : ''}: "${(ap.ementa || 'sem ementa disponível').slice(0, 500)}"`;
      }).join('\n') + '\n'
    : '';
  const secaoApensados = totalApens
    ? `\n## Projeto${plApens ? 's' : ''} apensado${plApens ? 's' : ''} de autoria do Podemos\nApresente **um tópico (item de lista com "-") para cada** projeto apensado de autoria do Podemos. Em cada tópico: comece identificando a proposição (sigla, número/ano) e o(s) deputado(s) do Podemos que a assina(m); em seguida, faça um **breve resumo** do objeto do projeto, do que ele propõe criar/alterar e de como se relaciona com a matéria principal em votação.${instrIncorporacao} Para os apensados cujo inteiro teor foi anexado (documentos "Apensado do Podemos ..."), baseie-se nesse inteiro teor; para os demais, baseie-se na ementa indicada abaixo.${blocoEmentasApensados} Não confunda o texto do apensado com o texto operativo principal.\n`
    : '';

  // Redação Final tem prompt próprio, mais enxuto: o documento já é o texto
  // final consolidado, não há parecer a resumir. O foco é o que se está
  // efetivamente votando e os pontos de atenção para a bancada.
  // PDL (Decreto Legislativo) — prompt próprio, com ênfase por subtipo
  // (sustação × outorga × ato internacional). Cenário 10.
  if (ehPDL(it)) return promptPDL(it, docs, instrucoesExtra);

  if (it.tipoCategoria === 'redacao_final') {
    // A Redação Final pode não estar publicada (ou a ficha de tramitação pode
    // não ter sido lida): nesse caso o seletor anexa o INTEIRO TEOR. O prompt
    // tem de dizer isso — afirmar ao modelo que o anexo "é a redação final
    // aprovada" quando é o texto original faz a nota descrever como consolidado
    // um texto que ainda vai mudar.
    const temRF = docs.some(d => d.tipo === 'REDACAO_FINAL');
    return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos na Câmara dos Deputados.

${temRF
  ? `Analise o documento anexo (Redação Final) referente à proposição **${tipoLabel(it.sigla)} ${it.numero}/${it.ano}**.`
  : `O item está na pauta como REDAÇÃO FINAL, mas o documento da Redação Final NÃO foi localizado. O que segue anexo é o INTEIRO TEOR da proposição **${tipoLabel(it.sigla)} ${it.numero}/${it.ano}** — o texto original, que pode divergir do que será votado. Analise o que está anexo, deixe claro na primeira frase que a Redação Final não foi localizada e que a descrição vale para o texto original, e NÃO afirme que algum trecho é a redação final aprovada nem descreva ajustes redacionais que não pode ver.`}

Ementa/descrição extraída da Pauta:
"${(it.ementa || '').slice(0, 800)}"

${contextoPodemos ? 'Contexto político:\n' + contextoPodemos + '\n' : ''}
Produza uma **breve análise** em **Português do Brasil**, formato **Markdown**, em **parágrafos corridos** (sem listas com bullets, sem itens marcados com "-" ou "*"), com as seguintes seções (use exatamente esses títulos com "##"):

## Resumo da Redação Final
Dois a três parágrafos descrevendo objetivamente o que o texto consolida: o objetivo central da proposição, as principais regras/obrigações que ela cria, altera ou revoga (cite artigos, leis e decretos referenciados), quem é afetado e como, e prazos/regras de vigência se previstos.${temRF ? ' Atente para o fato de que esta é a redação final aprovada — destaque eventuais ajustes redacionais notáveis em relação ao que se esperava (substitutivos adotados, emendas incorporadas), se o documento permitir identificá-los.' : ' Abra o resumo registrando que o documento da Redação Final não foi localizado e que o texto descrito é o inteiro teor original.'}
${secaoApensados}
${instrucoesExtra && instrucoesExtra.trim()
  ? `\nINSTRUÇÕES ADICIONAIS DO(A) ASSESSOR(A) (têm prioridade quanto à ênfase, à profundidade e aos recortes temáticos da análise, mas NÃO substituem a estrutura de seções acima nem as REGRAS RÍGIDAS abaixo):\n${instrucoesExtra.trim()}\n`
  : ''}
REGRAS RÍGIDAS:
- Use apenas informação contida no documento anexo. Não invente fatos.
- Se uma informação solicitada não constar no documento, escreva explicitamente "não consta no documento" em vez de supor ou recorrer a conhecimento externo.
- Não invente números de lei, artigos, decretos, datas, valores ou nomes. Só cite um dispositivo (lei, decreto, emenda, artigo) se ele aparecer literalmente no documento anexo.
- NÃO inclua recomendação de voto (favorável/contrário/abstenção).
- **NÃO use bullets, listas, "-", "*" ou numeração.** Toda a análise deve ser escrita em parágrafos corridos.
- Ao se referir à proposição, use SEMPRE a forma curta da sigla (ex.: **PL 1234/2010**, **PLP 41/2026**), nunca "Projeto de Lei nº 1234-G, de 12 de novembro de 2010".
- Mantenha o texto enxuto — é uma breve análise da redação final, não um parecer extenso.
- Responda em texto Markdown puro, sem cercas de código \`\`\`.`;
  }

  const pareceresLista = (it.pareceresComissao || []).map((p, i) =>
    `${i + 1}. **Comissão de ${p.comissao}** — ${p.posicao}${p.relator ? ` (${p.relator})` : ''}`
  ).join('\n');
  const blocoPareceres = pareceresLista
    ? `\nPareceres de comissão constantes na pauta (em ordem de tramitação):\n${pareceresLista}\n`
    : '';

  // Lista os documentos efetivamente anexados (PRLP, PRLE, SBT-A, SSP, EMS, inteiro teor)
  const docsLista = docs.map((d, i) => `Documento ${i + 1} — ${d.rotulo}`).join('\n');
  const blocoDocs = docsLista ? `\nDocumentos anexados a esta análise:\n${docsLista}\n` : '';

  // Flags dos tipos de documento anexados — orientam o cenário e o cotejo.
  const has        = t => docs.some(d => d.tipo === t);
  const hasEMS     = has('EMS');
  const hasSBTA    = has('SBT_A');
  const hasPRLP    = has('PRLP');
  const hasPRLE    = has('PRLE');
  const hasPRLESP  = has('PRL_ESPECIAL');
  const hasSBTAESP = has('SBT_A_ESPECIAL');
  const ehPEC      = hasPRLESP || hasSBTAESP;
  const hasSSP     = has('SSP');
  const hasRedacaoCamara = has('AUTOGRAFO') || has('TEXTO_CAMARA');
  const temOriginal = has('REDACAO_ORIGINAL') || hasRedacaoCamara;
  // MPV (Cenário 8): 8b quando há parecer da Comissão Mista / PLV (ou parecer
  // proferido em Plenário); 8a quando só há o texto do Executivo.
  const hasMPV     = TIPOS_MPV.some(has);
  // O PAR da Câmara traz o PLV anexo (medido no PAR 1/2026 da MPV 1366/2026),
  // então ele conta como texto do PLV em mãos; o Relatório Legislativo do
  // Senado, NÃO — ele pode ser um relatório ainda sem PLV proposto (caso real:
  // MPV 1357/2026 em 02/09/2026, relatório da Senadora relatora sem texto
  // final da Comissão). Sem essa distinção o prompt afirmava "o texto em
  // votação é o PLV" sem ter PLV algum anexado.
  const hasPLV     = has('PAR_CMMPV') || has('PLV');
  const hasParCM   = has('PAR_CMMPV') || has('RELATORIO_CMMPV');
  const mpv8b      = hasMPV && (hasPLV || hasParCM || hasPRLP);

  // Documento(s) operativo(s) da seção "Pareceres e substitutivos" — entra(m)
  // no título da seção para facilitar identificar versão/atualização do doc.
  // Prioridade: MPV → EMS → SSP → SBT-A → PRLP/PRLE → inteiro teor.
  const rotuloDe = tipo => docs.find(d => d.tipo === tipo)?.rotulo;
  let rotulosOperativos = [];
  if (hasMPV) {
    for (const t of ['PAR_CMMPV', 'RELATORIO_CMMPV', 'PLV', 'PRLP']) if (has(t)) rotulosOperativos.push(rotuloDe(t));
    if (!mpv8b) rotulosOperativos.push(rotuloDe('MPV_TEOR'));
  } else if (hasEMS) {
    rotulosOperativos.push(rotuloDe('EMS'));
    if (hasPRLP) rotulosOperativos.push(rotuloDe('PRLP'));
  } else if (hasSSP) {
    rotulosOperativos.push(rotuloDe('SSP'));
    if (hasPRLE) rotulosOperativos.push(rotuloDe('PRLE'));
  } else if (hasSBTA) {
    rotulosOperativos.push(rotuloDe('SBT_A'));
    if (hasPRLP) rotulosOperativos.unshift(rotuloDe('PRLP'));
  } else if (hasPRLP || hasPRLE) {
    if (hasPRLP) rotulosOperativos.push(rotuloDe('PRLP'));
    if (hasPRLE) rotulosOperativos.push(rotuloDe('PRLE'));
  } else if (ehPEC) {
    if (hasPRLESP)  rotulosOperativos.push(rotuloDe('PRL_ESPECIAL'));
    if (hasSBTAESP) rotulosOperativos.push(rotuloDe('SBT_A_ESPECIAL'));
  } else if (has('INTEIRO_TEOR')) {
    rotulosOperativos.push(rotuloDe('INTEIRO_TEOR'));
  }
  rotulosOperativos = rotulosOperativos.filter(Boolean);
  const anotacaoPareceres = rotulosOperativos.length ? ` (${rotulosOperativos.join('; ')})` : '';

  // Seção própria só nos cenários 6/7 (retorno do Senado): resume a redação que
  // a Câmara aprovou e enviou ao Senado (Autógrafo), dando ao analista a
  // percepção do que saiu da Câmara antes de descrever o que o Senado alterou.
  const secaoRedacaoCamara = (hasEMS && hasRedacaoCamara)
    ? `\n## Redação aprovada pela Câmara\nResuma, em parágrafos corridos, a redação que a Câmara aprovou e enviou ao Senado (documento "${has('AUTOGRAFO') ? 'Autógrafo' : 'Texto aprovado pela Câmara'}" anexado), para que o(a) analista tenha a percepção do que saiu da Câmara. Descreva o objeto e os pontos centrais desse texto-base, sobre o qual incidem as emendas do Senado.\n`
    : '';

  // Seção própria com o resumo dos pareceres das comissões por onde a
  // proposição já tramitou (documentos "Parecer da Comissão ..." anexados, em
  // ordem cronológica). A IA tem todos os pareceres na mesma chamada e deve
  // compará-los entre si para isolar a contribuição de cada comissão.
  const docsComissao = docs.filter(d => d.tipo === 'PARECER_COMISSAO');
  const secaoPareceresComissoes = docsComissao.length
    ? `\n## Pareceres das comissões\nApresente **um tópico (item de lista com "-") para cada comissão** por onde a proposição tramitou (documentos "Parecer da Comissão ..." e "Parecer do(a) relator(a) na Comissão ..." anexados), em **ordem cronológica de tramitação**. Cada tópico deve começar nomeando a comissão e o(a) relator(a) e trazer a conclusão com a data. **O rótulo do documento diz se a comissão deliberou.** Documento "Parecer da Comissão ...": a comissão votou; use o formato "A Comissão de <nome>, sob relatoria do(a) Deputado(a) <nome>, <aprovou a matéria | aprovou um substitutivo que…> em <data da aprovação>, <descrição do que aquela comissão alterou em relação ao texto que recebeu>" — e só afirme que aprovou se o próprio documento registrar a deliberação; se ele trouxer só o relatório e o voto do(a) relator(a), escreva que o(a) relator(a) apresentou o parecer. Documento "Parecer do(a) relator(a) na Comissão ... — ainda não votado pela comissão": a comissão NÃO deliberou; use o formato "Na Comissão de <nome>, o(a) relator(a), Deputado(a) <nome>, apresentou em <data> parecer <pela aprovação | pela rejeição>, <com substitutivo que…>, ainda não votado pela comissão". **Datas.** A data do parecer do(a) relator(a) é a da APRESENTAÇÃO, nunca a da aprovação. Quando o rótulo trouxer duas datas ("parecer do(a) relator(a) de … ; aprovado pela comissão em …" ou "substitutivo adotado pela comissão em …"), a aprovação é a SEGUNDA: escreva "o(a) relator(a) apresentou o parecer em <1ª data> e a comissão o aprovou em <2ª data>". Se o próprio documento da comissão registrar a data da reunião em que aprovou, use essa. Não fale em "redação final" de comissão. Escreva as datas no formato "20 de março de 2025" (dia e ano em algarismos), nunca com os números por extenso. A data de cada parecer é a que está no rótulo do documento, inteira: não combine o dia e o mês de uma fonte com o ano de outra, e não acrescente observações sobre a data (como "data de referência documental"). No caso do parecer não votado, nunca escreva que a comissão "aprovou", "adotou" ou "rejeitou", nem chame de substitutivo "aprovado" ou "adotado" pela comissão o que só consta do voto do(a) relator(a). Foque na **contribuição específica de cada comissão** (dispositivos que acrescentou, alterou ou suprimiu), comparando os pareceres/substitutivos entre si e SEM repetir o que já foi descrito para as comissões anteriores. Só atribua à comissão ou ao substitutivo o que NÃO estava no texto que ela recebeu: regra que já constava do projeto original foi mantida, não introduzida. Se uma comissão apenas aprovou sem mudanças de mérito, registre que aprovou na forma do texto recebido; se o parecer não votado apenas recomenda a aprovação do texto recebido, diga isso. **Não inclua nesta seção os pareceres proferidos em Plenário** (PRLP, PRLE — "Parecer de Plenário pelas Comissões…"): eles são do(a) relator(a) designado(a) em Plenário, não deliberação da comissão, e vão na seção "Pareceres e substitutivos". Comissão que só se manifesta por parecer de Plenário não "aprovou" nada: se quiser registrá-la aqui, diga que o parecer dela foi proferido em Plenário. Baseie-se exclusivamente nos documentos anexados.\n`
    : '';

  // Diretiva interna (NÃO deve ser reproduzida no texto): a partir dos
  // documentos anexados, diz à IA qual é o texto "operativo" a descrever.
  let cenarioHint;
  if (hasMPV && !mpv8b) {
    cenarioHint = `Trata-se de Medida Provisória AINDA SEM parecer da Comissão Mista e sem Projeto de Lei de Conversão (PLV): o texto em votação é o original editado pelo Poder Executivo (documento "Texto original da Medida Provisória" anexado). Registre que não há parecer nem PLV localizados e descreva o conteúdo da MPV tal como editada, citando a exposição de motivos se constar do documento. Não presuma emendas nem alterações: nada disso foi anexado.`;
  } else if (hasMPV) {
    cenarioHint = `Trata-se de Medida Provisória COM ${hasParCM ? 'parecer da Comissão Mista' : 'parecer'}${has('PLV') ? ' e Projeto de Lei de Conversão (PLV)' : ''} anexado(s)${has('PAR_CMMPV') ? ' — o documento "Parecer da Comissão Mista" contém o relatório do(a) relator(a), a conclusão (emendas acolhidas e rejeitadas) e, ao final, o texto do PLV' : ''}${hasPRLP ? '; há também parecer proferido em Plenário, que prevalece sobre o da Comissão se divergirem' : ''}. ${hasPLV
      ? 'O texto em votação é o PLV (o "substitutivo" da MPV), não o texto original.'
      : 'ATENÇÃO: o que está anexado é o RELATÓRIO do(a) relator(a), e a Comissão Mista ainda não deliberou sobre ele. O texto do Projeto de Lei de Conversão proposto costuma vir ANEXO AO FINAL do próprio relatório, em geral sem número ("PROJETO DE LEI DE CONVERSÃO Nº , DE 2026"), justamente porque a numeração só ocorre quando a Comissão aprova. Percorra o relatório inteiro, até a última página, à procura desse texto. Se o encontrar, trate-o SEMPRE como texto PROPOSTO pelo(a) relator(a) — nunca como aprovado — e diga isso ao(à) leitor(a) já na primeira menção. Se o relatório concluir pela aprovação da MPV sem PLV, ou se você não localizar o texto proposto, DIGA ISSO EXPLICITAMENTE e não descreva um PLV que não viu.'} Nesta seção, apresente o parecer: quem relatou, a conclusão (com quais emendas acolhidas — só os números aqui; o teor vai na seção própria) e os fundamentos do voto. Não descreva ainda o que mudou em relação ao texto original: há seção própria para isso.`;
  } else if (hasEMS) {
    cenarioHint = `${docs.some(d => d.tipo === 'EMS' && d.mpv) ? 'Trata-se de MEDIDA PROVISÓRIA que volta do Senado: a Câmara aprovou o Projeto de Lei de Conversão (PLV), o Senado o aprovou com alteração, e a Câmara vota agora SOMENTE as emendas do Senado ao PLV — aceitá-las ou rejeitá-las; o restante do PLV já está decidido. Se a emenda do Senado for supressiva, diga exatamente quais dispositivos do PLV ela retira e o que eles faziam, conforme o autógrafo da Câmara anexado. ' : ''}A proposição retornou do Senado Federal com emendas (documento "Emendas do Senado (EMS)" anexado). Se a emenda do Senado for um substitutivo integral, traga o conteúdo desse substitutivo do Senado em parágrafos corridos. Se houver emendas enumeradas, apresente-as em **tópicos** (lista com "-"), um tópico por emenda, no formato "EMS N – <resumo do que a emenda altera>".${hasPRLP ? ' Como há também o parecer do relator anexado, indique quais emendas/dispositivos foram ACATADOS e quais foram REJEITADOS pelo relator (igualmente em tópicos), pois a votação será feita em globo, por grupos (aprovadas × rejeitadas).' : ''}`;
  } else if (hasSSP) {
    cenarioHint = `Há subemenda substitutiva de plenário (SSP anexada) — é o texto mais recente e operativo (o que está sendo votado). Traga o conteúdo da subemenda substitutiva.${hasPRLE ? ' Use o parecer às emendas de plenário (PRLE) anexado para explicar o que a subemenda consolidou.' : ''}`;
  } else if (hasPRLP && hasSBTA) {
    cenarioHint = `O parecer preliminar de plenário (PRLP) aprova na forma do substitutivo adotado por comissão (documento "Substitutivo adotado por comissão (SBT-A)" anexado). Conforme o que o próprio PRLP declara, identifique qual comissão teve o substitutivo adotado e traga o conteúdo do texto desse SBT-A (e não de um substitutivo de plenário, que neste caso não existe).`;
  } else if (hasSBTA) {
    cenarioHint = `Há substitutivo adotado por comissão (SBT-A anexado), sem parecer preliminar de plenário. Traga o conteúdo do SBT-A da última comissão e cite, se for o caso, as comissões ainda pendentes de parecer.`;
  } else if (hasPRLP || hasPRLE) {
    cenarioHint = `Há parecer preliminar de plenário (PRLP) com substitutivo de plenário. Traga o conteúdo do substitutivo apresentado no último PRLP.${hasPRLP && hasPRLE ? ' Como há PRLP e PRLE anexados, descreva o conteúdo do PRLP (parecer original do relator) e, em seguida, o do PRLE (parecer reformulado às emendas), apontando o que mudou entre um e outro.' : ''}`;
  } else if (ehPEC) {
    cenarioHint = `Trata-se de Proposta de Emenda à Constituição (PEC). A PEC recebe parecer apenas da CCJC (admissibilidade) e da Comissão Especial (mérito); o texto que vai a Plenário é o do parecer da Comissão Especial.${hasPRLESP ? ' O parecer do relator da Comissão Especial (PRL) está anexado — traga o conteúdo do voto e do substitutivo por ele aprovado.' : ''}${hasSBTAESP ? ' O substitutivo adotado pela Comissão Especial (SBT-A) está anexado — é o texto consolidado da PEC; baseie nele a descrição das disposições.' : ''} Descreva as alterações ao texto constitucional. Quando o parecer da CCJC estiver anexado, trate-o como juízo de admissibilidade, não de mérito.`;
  } else {
    cenarioHint = `A proposição não tem parecer preliminar de plenário nem substitutivo de comissão adotado. Traga o conteúdo do projeto original.`;
  }

  // PRLP/PRLE: CASO REAL (PL 2475/2025, 11/11/2026) — a nota disse que "a CCJC aprovou um substitutivo
  // em 11/11", quando o PRLP 2 é o parecer do relator em Plenário PELAS comissões (CMADS e CCJC).
  if (hasPRLP || hasPRLE) {
    cenarioHint += ' ATENÇÃO À NATUREZA DO PARECER: o PRLP (parecer preliminar de plenário) e o PRLE (parecer às emendas de plenário) são pareceres do(a) relator(a) designado(a) em Plenário, proferidos em nome das comissões que ainda não se manifestaram ("Parecer de Plenário pelas Comissões de…"). A comissão NÃO deliberou nem aprovou esse parecer e o Plenário ainda vai votá-lo: escreva "o(a) relator(a), em Plenário, pelas Comissões de …, apresentou parecer / propôs substitutivo", nunca "a Comissão aprovou". O mesmo vale para o acolhimento ou a rejeição de emendas de plenário: é o parecer do(a) relator(a), não decisão da comissão.';
  }

  const naoVotados = docs.filter(d => d.tipo === 'PARECER_COMISSAO' && d.naoVotado);
  // O que se vota é o PROJETO ORIGINAL: não há parecer de Plenário, substitutivo adotado, emenda do Senado nem
  // subemenda. CASO REAL (PL 4887/2023, 19/11/2026): com o parecer não votado da relatora anexado, a seção pedia
  // "o conteúdo do parecer/substitutivo que está sendo votado" e a nota escreveu "o texto que está sendo votado,
  // conforme o substitutivo da relatora". Nesse caso as seções passam a nomear o projeto como o texto em votação.
  const soProjeto = !hasMPV && !hasEMS && !hasSSP && !hasSBTA && !hasPRLP && !hasPRLE && !ehPEC && has('INTEIRO_TEOR') && !(it.sigla === 'REC' && it.tipoCategoria === 'requerimento');
  const instrucaoPareceres = soProjeto
    ? `Nesta seção, diga que o texto em votação é o do projeto original (documento "${rotuloDe('INTEIRO_TEOR')}") e que não há parecer de Plenário nem substitutivo adotado por comissão, e resuma em um parágrafo o que o projeto dispõe.${naoVotados.length ? ` Em seguida, registre que há parecer de relator(a) em comissão ainda não votado (${naoVotados.map(d => `"${d.rotulo}"`).join(' e ')}) e, se ele trouxer substitutivo, diga em que o substitutivo difere do projeto — sempre como proposta do(a) relator(a).` : ''} Nunca escreva que o texto em votação é um substitutivo, nem "conforme o substitutivo".`
    : 'Nesta seção, descreva diretamente o conteúdo do parecer/substitutivo/emendas que está sendo votado, citando o(a) relator(a) e as comissões quando constarem nos documentos.';
  const perguntaDisposicoes = soProjeto
    ? `Quais são os pontos centrais do projeto original (documento "${rotuloDe('INTEIRO_TEOR')}"), que é o texto em votação? Descreva só o que está nesse documento.`
    : 'Quais são os pontos centrais do texto que está sendo votado (o substitutivo, a subemenda, o conjunto de emendas ou o próprio projeto, conforme o que foi anexado)?';
  if (naoVotados.length) {
    cenarioHint += ` ATENÇÃO À NATUREZA DO PARECER DE COMISSÃO: ${naoVotados.length === 1 ? 'o documento' : 'os documentos'} ${naoVotados.map(d => `"${d.rotulo}"`).join(' e ')} ${naoVotados.length === 1 ? 'é parecer apresentado' : 'são pareceres apresentados'} pelo(a) relator(a) e NÃO ${naoVotados.length === 1 ? 'foi votado' : 'foram votados'} pela comissão. Em toda a nota, escreva "o(a) relator(a), na Comissão de …, apresentou parecer / propôs substitutivo", nunca "a Comissão aprovou" nem "substitutivo aprovado (ou adotado) pela Comissão". O texto em votação continua sendo o indicado acima; o substitutivo do(a) relator(a) é proposta ainda não deliberada. NÃO MISTURE OS DOIS TEXTOS: nas seções "Objetivo", "Justificativa" e de principais disposições, descreva só o que está no texto em votação; o que só consta do parecer ou do substitutivo não votado (alcance maior ou menor, dispositivos novos, definições, prazos, sanções) não pode ser apresentado como conteúdo do projeto. Registre essas diferenças na seção "Pareceres das comissões", atribuídas ao(à) relator(a): "o substitutivo do(a) relator(a) estende…, acrescenta…, suprime…".`;
  }

  // Título da seção de disposições — adaptado ao que está efetivamente em
  // votação (evita afirmar "substitutivo" quando não há nenhum anexado).
  let tituloDisposicoes;
  if (hasMPV) {
    // Só afirma "PLV" (aprovado) no título quando o texto do PLV está em mãos;
    // com o relatório, o PLV é proposta e o título não pode sugerir outra coisa.
    tituloDisposicoes = !mpv8b ? 'Principais Disposições da Medida Provisória'
      : hasPLV ? 'Principais Disposições do Projeto de Lei de Conversão (PLV)'
      : 'Principais Disposições do texto proposto pelo(a) relator(a)';
  } else if (hasEMS) {
    tituloDisposicoes = 'Principais Disposições do texto em votação (emendas do Senado)';
  } else if (ehPEC) {
    tituloDisposicoes = 'Principais Disposições do texto aprovado pela Comissão Especial';
  } else if (hasSBTA || hasSSP || hasPRLP || hasPRLE) {
    tituloDisposicoes = 'Principais Disposições do último substitutivo apresentado';
  } else {
    tituloDisposicoes = 'Principais Disposições da proposição';
  }

  // Recurso contra apreciação conclusiva: o que vai ao Plenário é o projeto, no texto que as comissões aprovaram
  const rec = it.sigla === 'REC' && it.tipoCategoria === 'requerimento' ? (enr.recurso || {}) : null;
  const alvoRec = rec && it.projetoUrgenciado ? `${tipoLabel(it.projetoUrgenciado.sigla)} ${it.projetoUrgenciado.numero}/${it.projetoUrgenciado.ano}` : 'o projeto';
  if (rec) {
    const ccjc = rec.voto?.conclusao
      ? `Conclusão aprovada pela CCJC (PAR ${rec.par.seq}${rec.par.dataBR ? ' de ' + rec.par.dataBR : ''}): "${rec.voto.conclusao.slice(0, 900)}".`
      : 'Não foi localizado parecer aprovado da CCJC.';
    cenarioHint = `O item é o RECURSO ${it.numero}/${it.ano} contra a apreciação conclusiva das comissões sobre o ${alvoRec}: ele leva o projeto ao Plenário. ${ccjc} `
      + (hasSBTA
        ? 'O projeto foi aprovado na forma do substitutivo apontado nesse parecer (documento "Substitutivo adotado…" anexado): é esse o texto que o recurso leva ao Plenário. Traga o conteúdo do substitutivo, explique o que a CCJC decidiu e compare com a redação original.'
        : rec.voto?.tipo === 'contrario'
          ? 'O parecer da CCJC foi CONTRÁRIO: explique os fundamentos dele (documento do parecer da CCJC anexado) e traga o conteúdo do projeto original (inteiro teor), que é o que o recurso pede que o Plenário aprecie.'
          : 'Traga o conteúdo do projeto original (inteiro teor anexado) e explique o que a CCJC decidiu.');
  }

  // Requerimento de urgência: aprovada a urgência, o projeto vai a voto no texto indicado pelos documentos.
  if (ehUrgenciaComProjeto(it)) {
    const pu = it.projetoUrgenciado;
    cenarioHint = `O item é o REQUERIMENTO DE URGÊNCIA ${it.numero}/${it.ano} para o ${tipoLabel(pu.sigla)} ${pu.numero}/${pu.ano}. Aprovada a urgência, o projeto passa a tramitar em regime de urgência e é votado no texto indicado pelos documentos anexados; a nota descreve ESSE texto. ` + cenarioHint;
  }

  const tipoDoc = rec
    ? `documentos do ${alvoRec}, objeto do recurso: o texto aprovado pelas comissões e o parecer da CCJC`
    : it.tipoCategoria === 'requerimento'
    ? 'documentos do projeto cuja urgência é solicitada: o texto que será votado — parecer de Plenário, substitutivo adotado, subemenda ou emendas do Senado, quando houver — e a redação original'
    : 'documento(s) relevante(s) da proposição (parecer, substitutivo, emendas e/ou inteiro teor, conforme anexados)';

  // Seções próprias do Cenário 8b (MPV com parecer da Comissão Mista). A lista
  // de emendas acolhidas sai do PARECER (relatório/conclusão) — o corpo do PLV
  // não a traz. A IA lista; o JS depois só CONFERE os números citados contra o
  // texto do parecer (validarEmendasCitadas) e sinaliza o que não localizar.
  // Sem documento de PLV em mãos (só relatório), o texto fala em "texto
  // proposto pelo(a) relator(a)" — não se afirma um PLV que não foi anexado.
  // Teor das acolhidas que o parecer não detalha, lido do texto da própria emenda (Senado/Congresso)
  const teorSen = extras.teorEmendas?.doSenado || [];
  const blocoTeorEmendas = teorSen.length ? `
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TEOR DAS EMENDAS ACOLHIDAS — SENADO/CONGRESSO (texto das próprias emendas; o parecer só as cita por número)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${teorSen.map(e => `Emenda nº ${e.n}${e.autor ? ` — ${e.autor}${e.partido ? ` (${e.partido})` : ''}` : ''}:\n${e.texto}`).join('\n\n')}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
` : '';
  const rotuloParecerMPV = has('PAR_CMMPV') ? 'Parecer da Comissão Mista' : has('RELATORIO_CMMPV') ? 'Relatório Legislativo da Comissão Mista' : 'parecer';
  const textoNovoMPV = hasPLV ? 'o PLV' : 'o PLV proposto pelo(a) relator(a) (anexo ao final do relatório)';
  const secaoMPV = mpv8b
    ? `
## Emendas acolhidas
Com base exclusivamente na conclusão e no voto do(a) relator(a) constantes do documento "${rotuloParecerMPV}"${hasPRLP ? ' (e do parecer proferido em Plenário, se divergir)' : ''}, informe quais emendas ${hasPLV ? 'foram ACOLHIDAS (total ou parcialmente) e quais foram REJEITADAS' : 'o(a) relator(a) PROPÕE acolher (total ou parcialmente) e quais propõe rejeitar — escreva sempre no sentido de proposta, pois a Comissão Mista ainda não deliberou'}. Para as acolhidas, apresente **um tópico (item de lista com "-") por emenda**, no formato "Emenda nº N – <autor(a), se constar> – <breve resumo do teor acolhido e do que ele produz n${hasPLV ? 'o PLV' : 'o texto proposto'}>" (escreva o autor e o resumo sem os sinais "<" e ">"), citando o número EXATAMENTE como consta do parecer. ${blocoTeorEmendas ? 'Quando o parecer não detalhar o teor de uma emenda acolhida, use o texto da própria emenda no bloco "TEOR DAS EMENDAS ACOLHIDAS — SENADO/CONGRESSO" abaixo e resuma o que ela propõe; só se nenhum dos dois trouxer o teor, escreva "teor não detalhado".' : 'Se o parecer não detalhar o teor de uma emenda acolhida, escreva "teor não detalhado no parecer".'} As rejeitadas vão em um único parágrafo curto, só com os números (sem detalhar cada uma), salvo se o relatório destacar o motivo de alguma. Se o parecer não trouxer lista de emendas, diga isso explicitamente. NÃO deduza acolhimento comparando textos: só o que o parecer declarar.
${blocoTeorEmendas}
## O que mudou em relação ao texto original da MPV
Compare ${textoNovoMPV} com o texto original da Medida Provisória (documento "Texto original da Medida Provisória" anexado). Em parágrafos corridos e de forma resumida, aponte, em ordem de relevância, o que ${textoNovoMPV} INCLUIU, o que ALTEROU (com o sentido antes e depois) e o que SUPRIMIU em relação à MPV, citando os artigos afetados. Use o relatório do(a) relator(a) como guia do que mudou e por quê, mas confirme no cotejo dos dois textos; ao encontrar mudança que o relatório não explica, registre-a mesmo assim, anotando que o relatório não a justifica. Não repita aqui a lista de emendas da seção anterior.${hasPLV ? '' : ' Se o parecer não trouxer texto novo (concluir pela aprovação da MPV como editada) ou se o texto proposto não estiver no documento anexado, escreva que não há texto novo a cotejar — não descreva mudanças que você não conseguiu ler.'}
`
    : '';

  return `Você é um analista legislativo da Câmara dos Deputados especializado em análise de proposições legislativas. Sua tarefa é elaborar uma nota técnica sucinta, clara e objetiva, destinada a informar Deputados Federais sobre uma proposição legislativa.

Analise o(s) documento(s) anexo(s) (${tipoDoc}) referente(s) ${rec ? `ao **Recurso ${it.numero}/${it.ano}**, contra a apreciação conclusiva das comissões sobre o **${alvoRec}**` : `à proposição **${tipoLabel(it.sigla)} ${it.numero}/${it.ano}**`}.
${blocoDocs}

Ementa/descrição extraída da Pauta:
"${(it.ementa || '').slice(0, 800)}"
${blocoPareceres}
${FORMATO_PADRAO_NOTA}

Produza a nota técnica em **Português do Brasil**, formato **Markdown**, em **parágrafos corridos** (sem listas com bullets, sem itens marcados com "-" ou "*"), com as seguintes seções (use exatamente esses títulos com "##"):

## Objetivo
Parágrafo único, direto e em linguagem acessível, explicando o que a proposição faz. Deve responder à pergunta: "Do que trata este projeto?".

## Justificativa
Por que o tema é relevante? Qual problema a proposição pretende resolver? Fundamente na justificação do autor ou nos elementos do documento, sem recorrer a conhecimento externo.
${secaoRedacaoCamara}${secaoPareceresComissoes}
## Pareceres e substitutivos${anotacaoPareceres}
[INSTRUÇÃO INTERNA — não reproduza este texto, não mencione "cenário" e não classifique a proposição na resposta: ${cenarioHint}]

${instrucaoPareceres} Escreva a análise normalmente, sem fazer referência a estas instruções nem a números de cenário.${anotacaoPareceres ? ` Mantenha exatamente a anotação entre parênteses no título desta seção (${rotulosOperativos.join('; ')}), indicando qual(is) documento(s) embasou(aram) a análise.` : ''}

## ${tituloDisposicoes}
O que a proposição efetivamente muda ou cria? ${perguntaDisposicoes} ${temOriginal
  ? 'A redação original da proposição (ou o texto aprovado pela Câmara) está anexada. **Faça o cotejo com o texto operativo percorrendo dispositivo a dispositivo (artigos, parágrafos, incisos e alíneas), apontando o que foi INCLUÍDO, o que foi ALTERADO (com o teor antes e depois) e o que foi SUPRIMIDO.** Antes de escrever que o texto em votação "introduz", "cria", "acrescenta" ou "inclui" uma regra, localize o dispositivo correspondente na redação original: se a regra já está lá, escreva que o texto a MANTÉM (e diga o que mudou na redação, se mudou). Só chame de novo o que não existe na redação original. '
  : ''}Descreva concretamente o que muda na prática, evitando frases genéricas.
${secaoMPV}${secaoApensados}
## Argumentos favoráveis e contrários
Dois parágrafos corridos. O primeiro **começa exatamente com **Argumentos favoráveis:**** e reúne os argumentos que sustentam a aprovação; o segundo **começa exatamente com **Argumentos contrários:**** e reúne os que sustentam a rejeição. **Apresente SEMPRE os dois lados**, ainda que os documentos tragam apenas um. Não escreva "não constam argumentos contrários": elabore os contrapontos prováveis a partir do mérito e dos impactos. ${REGRA_ARGUMENTOS}
${instrucoesExtra && instrucoesExtra.trim()
  ? `\nINSTRUÇÕES ADICIONAIS DO(A) ASSESSOR(A) (têm prioridade quanto à ênfase, à profundidade e aos recortes temáticos da análise, mas NÃO substituem a estrutura de seções acima nem as REGRAS RÍGIDAS abaixo):\n${instrucoesExtra.trim()}\n`
  : ''}
PRINCÍPIOS A SEREM OBSERVADOS:
- Clareza: evitar termos técnicos sem explicação.
- Objetividade: focar no essencial para a tomada de decisão.
- Imparcialidade: apresentar fatos e impactos, sem posicionamento político.
- Fundamentação: embasar afirmações em normas, dados ou no próprio documento.

REGRAS RÍGIDAS:
- Use apenas informação contida nos documentos anexos. Não invente fatos — nem na seção "Argumentos favoráveis e contrários", em que só o raciocínio pode ser geral (veja a regra daquela seção).
- Se uma informação solicitada não constar nos documentos, escreva explicitamente "não consta no documento" em vez de supor ou recorrer a conhecimento externo. (Isso NÃO se aplica à seção "Argumentos favoráveis e contrários", que deve sempre trazer os dois lados.)
- Não acrescente exemplos, atividades, setores, grupos ou situações que os documentos não mencionam, nem para ilustrar.
- Não invente números de lei, artigos, decretos, datas, valores ou nomes. Só cite um dispositivo (lei, decreto, emenda, artigo) se ele aparecer literalmente nos documentos anexos.
- NÃO inclua recomendação de voto (favorável/contrário/abstenção).
- NÃO mencione no texto qual "cenário" foi identificado, não classifique a proposição por número de cenário e não reproduza as instruções deste enunciado — escreva apenas a nota técnica.
- Escreva em **parágrafos corridos**, SEM bullets ou listas, EXCETO (a) quando estiver enumerando dispositivos ou emendas (ex.: emendas do Senado, ou dispositivos acatados/rejeitados pelo relator), (b) na seção de projetos apensados de autoria do Podemos, (c) na seção "Pareceres das comissões" e (d) nas emendas acolhidas da seção "Emendas acolhidas": nesses casos, apresente-os em **tópicos** (lista com "-"), um item por dispositivo/emenda/apensado/comissão.
- Se identificar substitutivo, descreva detalhadamente as mudanças promovidas em relação ao texto original.
- Se identificar emendas, descreva o que cada emenda altera.
- Responda em texto Markdown puro, sem cercas de código \`\`\`.`;
}

// ---------- Prompt do PDL (Cenário 10), com ênfase por subtipo ----------
function promptPDL(it, docs = [], instrucoesExtra = '') {
  const enr = it.enriquecimento || {};
  const sub = subtipoPDL(it);
  const docsLista = docs.map((d, i) => `Documento ${i + 1} — ${d.rotulo}`).join('\n');
  const blocoDocs = docsLista ? `\nDocumentos anexados a esta análise:\n${docsLista}\n` : '';
  const temParecer = docs.some(d => d.tipo === 'PARECER_COMISSAO');
  // Texto em votação diferente do original: substitutivo adotado por comissão ou parecer de Plenário.
  const iSbt = docs.findIndex(d => d.tipo === 'SBT_A'), iPrlp = docs.findIndex(d => d.tipo === 'PRLP');
  const blocoSubst = iSbt >= 0 || iPrlp >= 0
    ? `\n⚠ TEXTO EM VOTAÇÃO: ${iPrlp >= 0 ? `há parecer de Plenário (Documento ${iPrlp + 1}, ${docs[iPrlp].rotulo})` : ''}${iPrlp >= 0 && iSbt >= 0 ? ' e ' : ''}${iSbt >= 0 ? `a comissão adotou um substitutivo (Documento ${iSbt + 1}, ${docs[iSbt].rotulo})` : ''}. O Plenário vota ${iPrlp >= 0 ? 'o texto do parecer de Plenário' : 'o substitutivo'}, não o decreto original: diga isso no Objetivo e, numa seção "## O que muda em relação ao texto original" (logo após o Objetivo), compare-o com o inteiro teor do decreto — o que foi acrescentado, retirado ou ressalvado. Se o texto for igual ao original no conteúdo, diga em uma frase.\n`
    : '';
  const contextoPodemos = enr.autoriaPodemos
    ? '⚠ ATENÇÃO: O Projeto de Decreto Legislativo é de autoria de deputado(a) do Podemos.\n' : '';
  const secaoParecer = temParecer
    ? '\n## Parecer da(s) comissão(ões)\nEm um parágrafo por comissão (documentos "Parecer da Comissão ..." e "Parecer do(a) relator(a) na Comissão ..." anexados), resuma a conclusão do(a) relator(a) e os fundamentos — em especial se recomenda a aprovação ou a rejeição do decreto legislativo, e eventuais ressalvas. Documento com o rótulo "ainda não votado pela comissão" é parecer só apresentado: diga que o(a) relator(a) o apresentou e que a comissão não o votou; nunca que a comissão aprovou.\n'
    : '';
  const instr = instrucoesExtra && instrucoesExtra.trim()
    ? `\nINSTRUÇÕES ADICIONAIS DO(A) ASSESSOR(A) (têm prioridade quanto à ênfase, mas NÃO substituem a estrutura nem as regras abaixo):\n${instrucoesExtra.trim()}\n`
    : '';

  const cabecalho = `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos na Câmara dos Deputados. Elabore uma nota técnica para informar Deputados Federais sobre o **Projeto de Decreto Legislativo (PDL) ${it.numero}/${it.ano}**.
${contextoPodemos}Analise o(s) documento(s) anexo(s) (inteiro teor do decreto, incluindo a justificação${temParecer ? ', e o(s) parecer(es) de comissão' : ''}${blocoSubst ? ', e o texto em votação' : ''}).
${blocoDocs}${blocoSubst}
Ementa/descrição extraída da Pauta:
"${(it.ementa || '').slice(0, 800)}"
`;

  let corpo;
  if (sub === 'outorga') {
    corpo = `Trata-se de PDL de OUTORGA de radiodifusão (concessão, permissão, autorização — ou sua renovação), matéria rotineira normalmente votada em bloco. Produza uma nota **CURTA e objetiva**, em **Português do Brasil**, **Markdown**, **parágrafos corridos** (sem bullets), com as seções (títulos com "##"):

## Objetivo
Em 1 ou 2 frases: a entidade outorgada (nome), o objeto (concessão/permissão/autorização ou renovação; rádio ou TV; tipo de serviço), o município/UF e o prazo, conforme constem do documento.
${secaoParecer}## Pontos de atenção
Apenas se houver algo fora do padrão (pendência, controvérsia, prazo já expirado). Sendo outorga de rotina sem ressalvas, registre que é matéria de outorga sem pontos controversos.`;
  } else if (sub === 'sustacao') {
    corpo = `Trata-se de PDL de SUSTAÇÃO de ato do Poder Executivo (art. 49, V, da Constituição: compete ao Congresso sustar atos normativos do Executivo que exorbitem do poder regulamentar ou dos limites de delegação legislativa). Produza a nota em **Português do Brasil**, **Markdown**, **parágrafos corridos** (sem bullets), com as seções (títulos "##"):

## Objetivo
O que o PDL pretende sustar (qual decreto/portaria/resolução e de qual órgão) e qual o efeito prático de sustá-lo.

## O ato que se pretende sustar
Com base na justificação do PDL (no inteiro teor anexado), descreva o que o ato do Executivo determina e por que o autor entende que ele exorbita o poder regulamentar ou os limites legais.
${secaoParecer}## Argumentos favoráveis e contrários
Dois parágrafos. O primeiro **começa exatamente com **Argumentos favoráveis:**** (a favor da sustação); o segundo **começa exatamente com **Argumentos contrários:**** (contra). Apresente SEMPRE os dois lados. ${REGRA_ARGUMENTOS}

## Pontos de atenção para o Podemos
Um parágrafo sobre as implicações para a bancada.`;
  } else if (sub === 'tratado') {
    corpo = `Trata-se de PDL que aprova ato internacional (acordo, tratado, convenção ou protocolo). Produza a nota em **Português do Brasil**, **Markdown**, **parágrafos corridos** (sem bullets), com as seções (títulos "##"):

## Objetivo
O instrumento internacional aprovado (partes e objeto) e o que sua aprovação implica para o Brasil.

## Principais pontos do acordo
Os compromissos centrais assumidos, conforme o texto/justificação anexados.
${secaoParecer}## Argumentos favoráveis e contrários
Dois parágrafos. O primeiro **começa exatamente com **Argumentos favoráveis:**** (a favor da aprovação); o segundo **começa exatamente com **Argumentos contrários:**** (contra). Apresente sempre os dois lados. ${REGRA_ARGUMENTOS}

## Pontos de atenção para o Podemos
Um parágrafo sobre as implicações para a bancada.`;
  } else {
    corpo = `Trata-se de Projeto de Decreto Legislativo. Produza a nota em **Português do Brasil**, **Markdown**, **parágrafos corridos** (sem bullets), com as seções (títulos "##"):

## Objetivo
O que o decreto legislativo dispõe e qual o seu efeito prático.

## Justificativa
Por que a matéria é relevante, com base na justificação anexada.
${secaoParecer}## Argumentos favoráveis e contrários
Dois parágrafos. O primeiro **começa exatamente com **Argumentos favoráveis:****; o segundo **começa exatamente com **Argumentos contrários:****. Apresente sempre os dois lados. ${REGRA_ARGUMENTOS}

## Pontos de atenção para o Podemos
Um parágrafo sobre as implicações para a bancada.`;
  }

  const regras = `
${FORMATO_PADRAO_NOTA}

PRINCÍPIOS: clareza, objetividade, imparcialidade e fundamentação no próprio documento.
REGRAS RÍGIDAS:
- Use apenas informação contida nos documentos anexos. Não invente fatos — nem na seção "Argumentos favoráveis e contrários", em que só o raciocínio pode ser geral (veja a regra daquela seção).
- Não acrescente exemplos, atividades, setores, grupos ou situações que os documentos não mencionam, nem para ilustrar.
- Se uma informação não constar, escreva "não consta no documento" em vez de supor.
- Não invente números de lei, decreto, portaria, datas, valores ou nomes que não estejam nos documentos.
- NÃO inclua recomendação de voto (favorável/contrário/abstenção).
- NÃO mencione "cenário" nem reproduza estas instruções — escreva apenas a nota técnica.
- Escreva em parágrafos corridos, sem bullets ou listas.
- Responda em Markdown puro, sem cercas de código \`\`\`.`;

  return `${cabecalho}
${corpo}
${instr}${regras}`;
}

// ---------- IA: chamada adaptada para resposta em Markdown ----------


// ---- Cancelamento global de IA ("Parar tudo") ----


function pararTodasAnalises() {
  if (_iaInFlight === 0 && !_gerarTodasState.rodando) return;
  _gerarTodasState.cancelar = true;
  try { _abortAll.abort(); } catch (_) {}
  // NÃO recriar o controller aqui: operações em voo leem _abortAll.signal entre
  // etapas (busca de documentos, polling de enriquecimento, retries) e precisam
  // ver o sinal abortado. A renovação acontece em resetAbortAll(), no início da
  // próxima operação disparada pelo usuário.
  mostrarToast('Cancelando análises em andamento...', 'aviso');
}


// ---------- Conferência automática de referências (anti-alucinação) ----------
// Heurística leve: extrai do texto gerado as citações de alta confiança
// (Lei, Lei Complementar, Decreto, Decreto-Lei, Emenda Constitucional, Medida
// Provisória) e verifica se o número citado aparece no texto-fonte. Citações
// não localizadas são sinalizadas para conferência manual. Não valida "art. X"
// (ruído alto) nem afirmações de mérito — é um filtro de números inventados.
function validarReferencias(markdown, textoFonte) {
  if (!textoFonte || textoFonte.length < 100) return []; // fonte indisponivel -> nao sinaliza
  // Conjunto de numeros presentes na fonte, sem separador de milhar ("9.999" -> "9999").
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
  while ((m = re.exec(markdown)) !== null) {
    const numNorm = m[2].replace(/\./g, '');
    if (numNorm.length < 4) continue; // ignora numeros curtos (alto risco de falso positivo)
    if (vistos.has(numNorm)) continue;
    vistos.add(numNorm);
    const tipo = m[1].replace(/\s+/g, ' ');
    if (!numerosFonte.has(numNorm)) suspeitas.push(`${tipo} nº ${m[2].trim()}`);
  }
  return suspeitas;
}

// Extrai o texto dos PDFs já baixados (cópia do buffer para não interferir
// com o pdf.js, que pode neutralizar o ArrayBuffer original). `dados`: o que a
// nota também recebeu fora dos PDFs (ementa, pareceres da pauta, rótulos) —
// conta como fonte, mas só quando os PDFs foram lidos: sem eles, a conferência
// acusaria tudo e não acusa nada.
async function calcularRefsSuspeitas(markdown, pdfBuffers, dados = '') {
  try {
    let fonte = '';
    for (const buf of (pdfBuffers || [])) {
      try { fonte += '\n' + await extrairTextoPdf(buf.slice(0)); } catch (_) {}
    }
    if (fonte.trim().length < 300) return [];
    fonte += '\n' + (dados || '');
    return [...validarReferencias(markdown, fonte), ...conferirCitacoes(markdown, fonte)];
  } catch (_) { return []; }
}

/** O que a nota recebeu além dos PDFs: entra na fonte das duas conferências. */
function dadosDaPautaParaConferencia(it, docs = [], extras = {}) {
  const enr = it.enriquecimento || {};
  const txt = x => (x == null ? '' : typeof x === 'string' ? x : JSON.stringify(x));
  const pu = it.projetoUrgenciado;
  return [
    `${it.sigla || ''} ${it.numero || ''}/${it.ano || ''}`, it.ementa, txt(it.autor), it.relator?.nome, enr.relator?.nome,
    pu ? `${pu.sigla || ''} ${pu.numero || ''}/${pu.ano || ''} ${pu.ementa || ''}` : '',
    ...(it.pareceresComissao || []).map(p => `Comissão de ${p.comissao || ''} — ${p.posicao || ''} ${p.relator || ''}`),
    ...(enr.apensadosPodemos || []).map(ap => `${ap.siglaTipo || ''} ${ap.numero || ''}/${ap.ano || ''} ${(ap.autores || []).map(a => a.nome).join(', ')} ${ap.ementa || ''}`),
    ...docs.map(d => d.rotulo),
    ...(extras.teorEmendas?.doSenado || []).map(e => `Emenda nº ${e.n} ${e.autor || ''} ${e.partido || ''} ${e.texto || ''}`),
    enr.recurso?.voto?.conclusao,
  ].filter(Boolean).join('\n');
}

// ---------- Conferência de citações (2ª camada, sem IA) ----------
// Medido em 12/11/2026 nas 187 notas salvas contra os 347 PDFs que cada uma leu:
// conferir PALAVRAS soltas da nota contra a fonte não serve — 8 avisos por nota
// (mediana), quase todos paráfrase ("respaldo", "maneira", "dezesseis"), e a
// frequência no português não separa "tração" (zipf 3,6) de "condizente" (3,0).
// O que tem ruído baixo é conferir o que é CITÁVEL: parlamentar citado(a),
// proposição citada, trecho entre aspas e sigla. Assim, 162 das 186 notas não
// acusam nada (p90 = 1 aviso), e os avisos são achados: o IPHAN trazido de fora
// na nota do PL 3507/2026, aspas que não reproduzem o documento. A invenção de
// conceito ("tração animal", PL 2475/2025) fica com a verificação por IA.
const _planoTexto = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/([a-z])-\s+([a-z])/g, '$1$2').replace(/[^a-z0-9]+/g, ' ');
const _TITULO_OU_LIGACAO = /^(deputad[oa]s?|dep|senador[a]?|delegad[oa]|sargento|coronel|capit[aã]o|cabo|general|tenente|subtenente|major|pastor[a]?|padre|professor[a]?|prof|dr[a]?|doutor[a]?|m[eé]dic[oa]|policial|soldado|bispo|mission[aá]ri[oa]|de|da|do|dos|das|e)$/i;

const _SIGLAS_DO_SISTEMA = /^(PLP|PLV|PEC|PDL|MPV|PLN|REQ|PRC|REC|PRLP|PRLE|PRL|SSP|SBT|EMS|EMP|EMC|CCJC|CFT|LOA|LDO|PPA|RICD)$/;

function conferirCitacoes(markdown, textoFonte) {
  if (!textoFonte || textoFonte.length < 300) return [];
  const F = ' ' + _planoTexto(textoFonte) + ' ';
  const md = String(markdown || '').replace(/^#+.*$/gm, ' ').replace(/\[\[[^\]]*\]\]/g, ' ');
  const out = [], vistos = new Set();
  const add = s => { if (!vistos.has(s)) { vistos.add(s); out.push(s); } };
  // 1) parlamentar: basta um dos nomes (fora títulos e ligações) estar na fonte
  for (const m of md.matchAll(/\b(?:Deputad[oa]s?|Senador[a]?|Dep\.)\s+((?:[A-ZÁÉÍÓÚÂÊÔÃÕÇ][a-záéíóúâêôãõçü]+\s?){1,4})/g)) {
    const nomes = m[1].trim().split(/\s+/).filter(x => x.length >= 3 && !_TITULO_OU_LIGACAO.test(x));
    if (nomes.length && !nomes.some(p => F.includes(' ' + _planoTexto(p).trim() + ' '))) add(m[0].trim());
  }
  // 2) proposição citada: o número tem de aparecer na fonte (com ou sem ponto de milhar)
  for (const m of md.matchAll(/\b(PLP|PLV|PEC|PDL|MPV|PLN|PL|REQ|PRC)\s*(?:n[º°o.]*\s*)?(\d[\d.]*\d|\d)\s*(?:\/|,?\s*de\s+)(\d{2,4})\b/g)) {
    const num = m[2].replace(/\./g, '');
    if (!new RegExp(`(?<!\\d)${num.split('').join('\\.?')}(?!\\d)`).test(textoFonte)) add(`${m[1]} ${m[2]}/${m[3]}`);
  }
  // 3) aspas: o que a nota põe entre aspas tem de estar assim na fonte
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
  for (const citado of entreAspas(md)) {
    const q = _planoTexto(citado).trim();
    if (q.split(' ').length >= 2 && !F.includes(' ' + q + ' ')) add(`“${citado.trim()}” (entre aspas, mas não está assim nos documentos)`);
  }
  // 4) sigla (3 a 8 maiúsculas) que a fonte não traz
  for (const s of new Set(md.match(/(?<![A-Za-zÀ-ÿ])[A-Z]{3,8}(?![A-Za-zÀ-ÿ])/g) || [])) {
    if (/^[IVXLCDM]+$/.test(s)) continue;   // numeral romano
    if (_SIGLAS_DO_SISTEMA.test(s)) continue;   // as que o próprio prompt e os rótulos dos documentos usam
    if (!new RegExp(`(?<![A-Za-z])${s}(?![A-Za-z])`).test(textoFonte)) add(`sigla ${s}`);
  }
  return out;
}

// ---------- Verificação por IA (2ª chamada) ----------
// Um segundo modelo lê os MESMOS documentos e a nota pronta e aponta o que não
// tem respaldo. CASO REAL (11/11/2026): a nota do PL 2475/2025 falou em "tração
// animal", que não está em nenhum dos 15 documentos — nenhuma conferência de
// texto pega invenção de conceito. O modelo é o de versão mais alta fora da faixa
// econômica (escolherModelo, a mesma regra do Parecer); sem a lista do provedor,
// o da configuração. Só ficam os trechos que existem literalmente na nota: o
// verificador também pode inventar. Corre depois que a nota aparece e é salva;
// não atrasa a nota nem a impede.
function promptVerificacao(markdown, dados) {
  return `Você é revisor(a) de notas técnicas legislativas. A NOTA abaixo foi escrita por outro modelo a partir dos documentos anexos (PDFs) e dos DADOS DA PAUTA transcritos em seguida. Sua tarefa é apontar as afirmações da nota que NÃO têm respaldo nesses documentos e dados.

Aponte:
- fatos, nomes, números, datas, valores, instituições, siglas, proposições ou dispositivos que não constam dos documentos;
- exemplos, atividades, práticas, setores, grupos ou situações que a nota acrescenta e os documentos não mencionam;
- atribuições erradas: quem apresentou, aprovou, propôs, acolheu ou rejeitou o quê (atenção: parecer do relator em Plenário não é deliberação de comissão);
- trechos que contradizem os documentos.

Não aponte: paráfrases fiéis; resumos e conclusões que decorrem dos documentos; na seção "Argumentos favoráveis e contrários", raciocínio geral (custo, eficácia, proporcionalidade, segurança jurídica, impacto) — nela, aponte só fatos, exemplos, instituições ou dados que não constam dos documentos. Na dúvida, não aponte.

DADOS DA PAUTA:
${(dados || '').slice(0, 6000)}

NOTA:
<<<
${markdown}
>>>

Responda SOMENTE com JSON válido, sem cercas de código, no formato {"itens":[{"trecho":"...","motivo":"..."}]} (dentro dos valores, escreva \\" no lugar de cada aspa dupla):
- "trecho": copie LITERALMENTE da nota o trecho sem respaldo (de 3 a 25 palavras), sem alterar nada;
- "motivo": até 25 palavras, dizendo o que falta ou o que diverge nos documentos.
Se nada faltar respaldo, responda {"itens":[]}.`;
}

/** Lê a resposta do verificador; só ficam trechos que existem na nota. */
function lerVerificacao(texto, markdown) {
  const j = lerJsonIA(texto, 'itens');   // tolera aspas internas sem escape e resposta cortada (parecer.js)
  const nota = ' ' + _planoTexto(markdown) + ' ';
  return (Array.isArray(j.itens) ? j.itens : [])
    .map(x => ({ trecho: String(x?.trecho || '').trim().slice(0, 400), motivo: String(x?.motivo || '').trim().slice(0, 300) }))
    .filter(x => { const p = _planoTexto(x.trecho).trim(); return p.length >= 8 && nota.includes(' ' + p + ' '); })
    .slice(0, 10);
}

// ---------- Correção automática dos trechos apontados (3ª chamada, só quando há apontamento) ----------
// O agente revisor aponta; o analista não deveria ter de reescrever à mão o que o próprio revisor consegue
// corrigir com os documentos abertos (20/11/2026: as notas do gemini-3.1-flash-lite saíam com cotejo errado —
// "o substitutivo introduz" o que já estava no projeto — e cada uma virava um aviso vermelho). O mesmo modelo
// da revisão reescreve SÓ as frases apontadas. O programa aplica a troca apenas quando a frase devolvida
// existe literalmente na nota, contém o trecho apontado e a frase nova já não o contém; o card mostra o
// antes e o depois de cada uma. O que não puder ser corrigido assim continua como aviso.
function promptCorrecao(markdown, itens, dados) {
  return `Você é o(a) revisor(a) de notas técnicas legislativas. A NOTA abaixo foi conferida contra os documentos anexos (PDFs) e os DADOS DA PAUTA, e os TRECHOS numerados foram apontados como sem respaldo. Corrija cada um.

Para cada trecho, reescreva a FRASE da nota que o contém, de acordo com os documentos:
- se os documentos dizem outra coisa, escreva o que eles dizem;
- se os documentos não tratam do assunto, reescreva a frase sem a afirmação — ou devolva "nova" vazia, para suprimir a frase;
- mude só o necessário: mantenha o estilo, o tempo verbal e a marcação Markdown da frase; não acrescente informação que não esteja nos documentos; não inclua recomendação de voto;
- a frase nova não pode repetir o trecho apontado;
- se, ao conferir nos documentos, o trecho estiver correto, não o inclua na resposta.

DADOS DA PAUTA:
${(dados || '').slice(0, 6000)}

NOTA:
<<<
${markdown}
>>>

TRECHOS APONTADOS:
${itens.map((x, i) => `${i + 1}. "${x.trecho}"${x.motivo ? ` — ${x.motivo}` : ''}`).join('\n')}

Responda SOMENTE com JSON válido, sem cercas de código, no formato {"correcoes":[{"n":1,"frase":"...","nova":"..."}]} (dentro dos valores, escreva \\" no lugar de cada aspa dupla):
- "n": o número do trecho;
- "frase": a frase inteira da nota que contém o trecho, copiada LITERALMENTE, da primeira letra ao ponto final, sem quebra de linha;
- "nova": a frase corrigida, em uma linha só.`;
}

/** Lê a resposta da correção: [{ n, frase, nova }]. */
function lerCorrecao(texto) {
  const j = lerJsonIA(texto, 'correcoes');
  return (Array.isArray(j.correcoes) ? j.correcoes : [])
    .map(c => ({ n: parseInt(c?.n, 10), frase: String(c?.frase || '').trim(), nova: String(c?.nova ?? '').trim() }))
    .filter(c => c.n >= 1 && c.frase);
}

/**
 * Aplica as correções que passam na conferência do programa. Devolve a nota nova, o que foi corrigido
 * (com antes e depois) e os apontamentos que ficaram pendentes.
 */
function aplicarCorrecoes(markdown, itens, correcoes) {
  let md = String(markdown || '');
  const corrigidos = [], pendentes = [];
  (itens || []).forEach((item, i) => {
    const c = (correcoes || []).find(x => x.n === i + 1);
    const alvo = _planoTexto(item.trecho).trim();
    const valida = c && c.frase !== c.nova
      && c.frase.length <= 1500 && !/\n/.test(c.frase) && !/^#/.test(c.frase) && md.includes(c.frase)   // a frase existe na nota, como está
      && (' ' + _planoTexto(c.frase) + ' ').includes(' ' + alvo + ' ')                                    // e é a que contém o trecho apontado
      && !/\n/.test(c.nova) && !/^#/.test(c.nova) && c.nova.length <= Math.max(400, c.frase.length * 2)
      && !(' ' + _planoTexto(c.nova) + ' ').includes(' ' + alvo + ' ');                                   // e a nova já não o contém
    if (!valida) { pendentes.push(item); return; }
    const pos = md.indexOf(c.frase);
    const resto = md.slice(pos + c.frase.length);
    md = (md.slice(0, pos) + c.nova + (c.nova ? resto : resto.replace(/^[ \t]+/, ''))).replace(/[ \t]{2,}/g, ' ').replace(/ +([.,;:])/g, '$1').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    corrigidos.push({ trecho: item.trecho, motivo: item.motivo || '', antes: c.frase.slice(0, 1500), depois: c.nova.slice(0, 1500) });
  });
  return { markdown: md.trim(), corrigidos, pendentes };
}

async function modeloDaVerificacao(pid, padrao) {
  try {
    const lista = await listarModelosDoProvedor(pid);
    const esc = escolherModelo((lista || []).map(m => (typeof m === 'string' ? m : m.id)), { padraoDoUsuario: padrao });
    if (esc.modelo) return esc.modelo;
  } catch (e) { if (isAbortError(e)) throw e; }
  return padrao;
}

async function verificarNotaComIA(it, pdfBuffers, dados) {
  const markdown = it.analise?.markdown;
  if (!markdown || !state.config?.apiKey) return;
  const pid = state.config.provedor || 'gemini';
  it._verificando = true;
  renderAnaliseCard(it);
  let v, modelo = state.config.modelo;
  iaInFlightInc();   // o "Parar tudo" aparece e alcança a verificação
  try {
    modelo = await modeloDaVerificacao(pid, state.config.modelo);
    const pedir = async sufixo => (await chamarIA({ provedorId: pid, apiKey: state.config.apiKey, modelo,
      prompt: promptVerificacao(markdown, dados) + sufixo, pdfBuffers, opcoes: { maxSaida: 4000 } })).text;
    let itens;
    try { itens = lerVerificacao(await pedir(''), markdown); }
    catch (e) {
      // Resposta ilegível mesmo com a leitura tolerante: pede de novo, uma vez. Erro do provedor (HTTP) não repete.
      if (isAbortError(e) || !/JSON/.test(String(e.message || e))) throw e;
      itens = lerVerificacao(await pedir('\n\nATENÇÃO: a sua resposta anterior não era JSON válido. Responda só com o JSON, em uma linha por item, e escreva \\" no lugar de cada aspa dupla que aparecer dentro de um valor.'), markdown);
    }
    v = { modelo, em: new Date().toISOString(), itens };
  } catch (e) {
    if (isAbortError(e)) { it._verificando = false; renderAnaliseCard(it); return; }
    v = { modelo, em: new Date().toISOString(), falhou: String(e.message || e).slice(0, 200) };
  } finally { iaInFlightDec(); }
  // Há apontamentos: o mesmo agente revisor corrige as frases (nota editada à mão não é mexida).
  let correcao = null;
  if (v.itens && v.itens.length && it.analise?.markdown === markdown && it.analise.formato !== 'html') {
    iaInFlightInc();
    try {
      const { text } = await chamarIA({ provedorId: pid, apiKey: state.config.apiKey, modelo,
        prompt: promptCorrecao(markdown, v.itens, dados), pdfBuffers, opcoes: { maxSaida: 4000 } });
      correcao = aplicarCorrecoes(markdown, v.itens, lerCorrecao(text));
    } catch (e) {
      if (isAbortError(e)) { it._verificando = false; renderAnaliseCard(it); return; }
      v.correcaoFalhou = String(e.message || e).slice(0, 200);   // os apontamentos ficam, como antes
    } finally { iaInFlightDec(); }
  }
  it._verificando = false;
  // a nota foi regerada ou completada enquanto a verificação corria: o resultado é de outro texto
  if (!it.analise || it.analise.markdown !== markdown) return;
  if (correcao && correcao.corrigidos.length) {
    v.corrigidos = correcao.corrigidos;
    v.itens = correcao.pendentes;
    it.analise.markdown = correcao.markdown;
    // a conferência de referências é do texto: refaz sobre a nota corrigida, sem perder os avisos de emendas
    if (typeof calcularRefsSuspeitas === 'function') {
      try {
        const doTexto = await calcularRefsSuspeitas(markdown, pdfBuffers, dados);
        const outras = (it.analise.refsSuspeitas || []).filter(r => !doTexto.includes(r));
        it.analise.refsSuspeitas = [...await calcularRefsSuspeitas(correcao.markdown, pdfBuffers, dados), ...outras];
      } catch (_) {}
    }
  }
  it.analise.verificacaoIA = v;
  renderAnaliseCard(it);
  fbSalvarAnalise(it).catch(e => console.warn('Firebase save (verificação) falhou:', e.message));
}

/** Avisos das duas camadas sobre a nota, no topo do card. Quem aponta e corrige é o "Agente revisor (<modelo>)". */
function avisoVerificacaoHtml(it) {
  if (it._verificando) return '<div class="an-aviso-verif" style="margin:0 0 12px;font-size:12px;color:#888;font-style:italic">Agente revisor conferindo a nota…</div>';
  const vf = it.analise?.verificacaoIA;
  if (!vf) return '';
  const quem = `Agente revisor${vf.modelo ? ` (${escapeHtml(vf.modelo)})` : ''}`;
  if (vf.falhou) return `<div class="an-aviso-verif" style="margin:0 0 12px;font-size:12px;color:#888">${quem}: revisão não concluída — ${escapeHtml(vf.falhou)}. Gere a análise de novo para tentar outra vez.</div>`;
  const itens = vf.itens || [], corrigidos = vf.corrigidos || [];
  if (!itens.length && !corrigidos.length) return `<div class="an-aviso-verif" style="margin:0 0 12px;font-size:12px;color:#888">${quem}: nenhum trecho sem respaldo apontado.</div>`;
  let html = '';
  if (corrigidos.length) {
    html += `<div class="an-aviso-verif an-aviso-corrigido" style="margin:0 0 12px;padding:10px 12px;border-left:3px solid #2b6cb0;background:#eaf3fb;border-radius:4px;font-size:13px;color:#1a3a5c">✔ <strong style="color:inherit">${quem}:</strong> ${corrigidos.length === 1 ? 'encontrou um trecho sem respaldo nos documentos e corrigiu a frase' : `encontrou ${corrigidos.length} trechos sem respaldo nos documentos e corrigiu as frases`}. A nota abaixo já está corrigida; confira:<ul style="margin:6px 0 0 18px;padding:0">${corrigidos.map(x => `<li>${x.motivo ? `${escapeHtml(x.motivo)}<br>` : ''}<span style="text-decoration:line-through;opacity:.75">${escapeHtml(x.antes)}</span><br>${x.depois ? `<span>${escapeHtml(x.depois)}</span>` : '<em>(frase suprimida)</em>'}</li>`).join('')}</ul></div>`;
  }
  if (itens.length) {
    html += `<div class="an-aviso-verif" style="margin:0 0 12px;padding:10px 12px;border-left:3px solid #c0392b;background:#fdecea;border-radius:4px;font-size:13px;color:#611a15">⚠ <strong style="color:inherit">${quem}:</strong> ${itens.length === 1 ? 'o trecho a seguir não tem' : 'os trechos a seguir não têm'} respaldo nos documentos${corrigidos.length || vf.correcaoFalhou ? ' e não pôde ser corrigido automaticamente' : ''}. Confira antes de usar:<ul style="margin:6px 0 0 18px;padding:0">${itens.map(x => `<li>“${escapeHtml(x.trecho)}”${x.motivo ? ` — ${escapeHtml(x.motivo)}` : ''}</li>`).join('')}</ul></div>`;
  }
  return html;
}

// ---------- MPV (8b): conferência das emendas citadas contra o parecer ----------
// A IA LÊ o parecer e lista as emendas acolhidas/rejeitadas; o JS não extrai a
// lista (o formato da conclusão varia e uma regex que "não pega" viraria
// omissão silenciosa) — ele apenas CONFERE que cada número que a nota cita na
// seção "Emendas acolhidas" aparece como emenda no texto do parecer, e sinaliza
// o que não localizar, no mesmo espírito de validarReferencias.
//
// Números de emenda citados num trecho: "Emenda nº 3", "Emendas nºs 3, 5 e 14",
// "Emendas de nºs 1 a 12", "EMENDAS Nos 3, 5" (º vira "o" na extração do PDF).
// Só o que vier logo após "Emenda(s) [nº(s)]"; anos (4 dígitos) ficam de fora.
function extrairNumerosEmendas(texto) {
  const nums = new Set();
  const re = /\bEmendas?\s+(?:de\s+)?(?:n[.º°o]*s?\.?\s*)?((?:\d{1,3}\b\s*(?:,|\be\b|\ba\b|\bat[ée]\b)?\s*)+)/gi;
  let m;
  while ((m = re.exec(texto)) !== null) {
    const run = m[1];
    const faixa = /(\d{1,3})\s*(?:a|at[ée])\s*(\d{1,3})/gi;
    let f;
    while ((f = faixa.exec(run)) !== null) {
      const a = +f[1], b = +f[2];
      if (b > a && b - a < 300) for (let i = a; i <= b; i++) nums.add(i);
    }
    for (const n of run.match(/\d{1,3}/g) || []) nums.add(+n);
  }
  return nums;
}

// ── Teor das emendas acolhidas (MPV com parecer/relatório) ───────────────
// Regra: o teor vem do PARECER do relator quando ele trata a emenda sozinho
// ("a Emenda nº 8, do Dep. X, propõe…"); quando o parecer só a cita dentro de
// uma lista de números ("acolhimento total ou parcial das Emendas nºs 1, 8,
// 10…"), o teor é buscado no texto da própria emenda, no Senado/Congresso.
// A lista de acolhidas tirada aqui serve SÓ para saber o que buscar: a IA
// continua listando as acolhidas a partir do parecer (validarEmendasCitadas
// confere); uma acolhida que esta leitura não pegue apenas fica sem o teor do
// Senado — não some da nota.

/** Números das emendas que o parecer ACOLHE (total ou parcialmente), pela frase em volta de cada lista. */
function emendasAcolhidasNoParecer(texto) {
  const t = String(texto || '').replace(/\s+/g, ' ');
  const nums = new Set();
  const re = /\bEmendas?\s+(?:de\s+)?(?:n[.º°o]*s?\.?\s*)?((?:\d{1,3}\b\s*(?:,|\be\b|\ba\b|\bat[ée]\b)?\s*)+)/gi;
  const ultimo = (s, termos) => Math.max(...termos.map(x => s.lastIndexOf(x)));
  let m;
  while ((m = re.exec(t)) !== null) {
    const antes = t.slice(Math.max(0, m.index - 160), m.index).toLowerCase()
      .replace(/n[ãa]o\s+(acolh|acat|aprov)/g, 'rejei');
    const depois = t.slice(m.index + m[0].length, m.index + m[0].length + 30).toLowerCase();
    const pos = ultimo(antes, ['acolh', 'acat', 'aprova']);
    const neg = ultimo(antes, ['rejei', 'inadmi', 'inadequa', 'exceção', 'excecao', 'prejudic', 'inconstitucional']);
    if (/^\s*,?\s*(acolhid|acatad|aprovad)/.test(depois) || (pos >= 0 && pos > neg)) {
      for (const n of extrairNumerosEmendas(m[0])) nums.add(n);
    }
  }
  return nums;
}

/** O parecer trata a emenda N sozinha ("Emenda nº N", fora de uma lista de números)? Então traz o teor dela. */
function teorDaEmendaNoParecer(texto, n) {
  const t = String(texto || '').replace(/\s+/g, ' ');
  return new RegExp(`\\bEmenda\\s+(?:n[.º°o]*\\.?\\s*)?0*${n}\\b(?!\\s*(?:,|\\be\\b|\\ba\\b)\\s*\\d)`, 'i').test(t);
}

/** Texto da emenda (PDF do Senado) enxuto: o dispositivo e o começo da justificação, sem cabeçalho nem assinatura. */
function resumirTextoEmenda(texto) {
  let t = String(texto || '').replace(/\s+/g, ' ')
    .replace(/(?:\.\s*){4,}/g, '… ')
    .replace(/\*CD\d+\*/g, ' ')
    .replace(/Assinad[oa] (?:eletronicamente|por chancela eletr[ôo]nica)\s+(?:pelo\(a\)|do\(a\))?.{0,80}?(?=Para verificar|\s*$)/gi, ' ')
    .replace(/Para verificar a assinatura, acesse \S+/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const ini = t.search(/\(\s*[àa]\s+MPV[^)]*\)/i);
  if (ini >= 0) t = t.slice(t.indexOf(')', ini) + 1).trim();
  const j = t.search(/JUSTIFICA[ÇC][ÃA]O/i);
  const disp = (j >= 0 ? t.slice(0, j) : t).trim().slice(0, 1500);
  const just = j >= 0 ? t.slice(j).replace(/^JUSTIFICA[ÇC][ÃA]O\s*/i, '').trim().slice(0, 500) : '';
  return disp + (just ? `\nJustificação (início): ${just}` : '');
}

/**
 * Para a nota de MPV com parecer/relatório: quais acolhidas o parecer detalha e,
 * das que não detalha, o texto da própria emenda (Senado/Congresso, até 6 PDFs
 * por vez). Devolve { acolhidas, doParecer, doSenado:[{n,autor,partido,texto}], semTeor } ou null.
 */
async function teorEmendasAcolhidas(it, docs, pdfBuffers, progresso = () => {}) {
  let parecer = '';
  for (let i = 0; i < docs.length; i++) {
    if (!['PAR_CMMPV', 'RELATORIO_CMMPV', 'PRLP'].includes(docs[i].tipo) || !pdfBuffers?.[i]) continue;
    try { parecer += '\n' + await extrairTextoPdf(pdfBuffers[i].slice(0)); } catch (_) {}
  }
  const acolhidas = [...emendasAcolhidasNoParecer(parecer)].sort((a, b) => a - b);
  if (!acolhidas.length) return null;
  const doParecer = acolhidas.filter(n => teorDaEmendaNoParecer(parecer, n));
  const faltam = acolhidas.filter(n => !doParecer.includes(n));
  const out = { acolhidas, doParecer, doSenado: [], semTeor: [] };
  if (!faltam.length) return out;
  const codigo = await senadoCodigoMateria(it.sigla || 'MPV', it.numero, it.ano);
  const porNum = new Map(codigo ? (await senadoEmendas(codigo)).map(e => [e.numero, e]) : []);
  const fila = faltam.slice();
  let feitas = 0;
  const trabalhador = async () => {
    while (fila.length) {
      const n = fila.shift(), e = porNum.get(n);
      if (!e || !e.url) { out.semTeor.push(n); continue; }
      try {
        // o Senado recusa um pedido de vez em quando: o download tenta de novo uma vez antes de dar a emenda como sem teor
        let pdf;
        try { pdf = await baixarPdf(e.url); }
        catch (er) { if (isAbortError(er)) throw er; await new Promise(r => setTimeout(r, 1500)); pdf = await baixarPdf(e.url); }
        const texto = resumirTextoEmenda(await extrairTextoPdf(pdf));
        if (texto.length > 40) out.doSenado.push({ n, autor: e.autor, partido: e.partido, texto });
        else out.semTeor.push(n);
      } catch (er) { if (isAbortError(er)) throw er; out.semTeor.push(n); }
      progresso(++feitas, faltam.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, faltam.length) }, trabalhador));
  out.doSenado.sort((a, b) => a.n - b.n);
  out.semTeor.sort((a, b) => a - b);
  return out;
}

function validarEmendasCitadas(markdown, textoParecer) {
  if (!textoParecer || textoParecer.length < 100) return [];   // parecer ilegível → não sinaliza
  const ini = markdown.search(/^##\s*Emendas acolhidas/m);
  if (ini < 0) return [];
  const resto = markdown.slice(ini + 1);
  const fim = resto.search(/^##\s/m);
  const secao = fim < 0 ? resto : resto.slice(0, fim);
  const citadas = [...extrairNumerosEmendas(secao)].sort((a, b) => a - b);
  if (!citadas.length) return [];
  const noParecer = extrairNumerosEmendas(textoParecer);
  return citadas
    .filter(n => !noParecer.has(n))
    .map(n => `Emenda nº ${n} (citada em "Emendas acolhidas", não localizada como emenda no texto do parecer)`);
}

// Só em MPV com parecer anexado (8b): junta o texto do(s) parecer(es) —
// PAR da Câmara, Relatório Legislativo do Senado, parecer de Plenário — e
// confere as emendas que a nota cita.
async function calcularEmendasSuspeitas(markdown, docs, pdfBuffers) {
  try {
    if (!(docs || []).some(d => TIPOS_MPV.includes(d.tipo))) return [];
    let fonte = '';
    for (let i = 0; i < docs.length; i++) {
      if (!['PAR_CMMPV', 'RELATORIO_CMMPV', 'PRLP'].includes(docs[i].tipo) || !pdfBuffers?.[i]) continue;
      try { fonte += '\n' + await extrairTextoPdf(pdfBuffers[i].slice(0)); } catch (_) {}
    }
    return validarEmendasCitadas(markdown, fonte);
  } catch (_) { return []; }
}

/** Estado da caixa "Revisada" do card: só com nota; o título diz quem marcou e quando. */
function atualizarRevisado(it, card) {
  const chk = card && card.querySelector('[data-role=chk-revisado]');
  if (!chk) return;
  const lbl = card.querySelector('[data-role=revisado-label]');
  const rev = it.analise && it.analise.revisado;
  chk.disabled = !it.analise;
  chk.checked = !!rev;
  lbl.classList.toggle('feito', !!rev);
  lbl.title = !it.analise ? 'Gere a nota para marcar a revisão'
    : rev ? `Revisada${rev.por ? ' por ' + rev.por : ''} em ${formatDataHora(rev.em)}`
    : 'Marque depois de revisar a nota gerada';
}

function renderAnaliseCard(it) {
  // O item ainda é da pauta aberta? Leitura no Firebase e geração por IA duram
  // minutos, e a mesma proposição aparece em pautas de semanas diferentes: sem
  // esta guarda, o resultado da pauta anterior era pintado no card homônimo da
  // pauta nova (a checagem de card existente não pega isso, porque o card
  // existe — é de outro item). Varredura de 15/09/2026.
  if (!itemAindaAtivo(it)) return;
  const card     = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const btnGer   = card.querySelector('[data-role=btn-gerar]');
  const btnTog   = card.querySelector('[data-role=btn-toggle]');
  const painel   = card.querySelector('[data-role=painel-analise]');
  const conteudo = card.querySelector('[data-role=analise-conteudo]');
  const metaEl   = card.querySelector('[data-role=analise-meta]');

  // Edição em andamento neste item (autosave ativo)? Então NÃO mexer na UI do
  // editor: as cargas assíncronas de análise (Firebase) re-renderizavam o card
  // e engoliam a edição aberta — o editor sumia no meio do trabalho.
  const emEdicao = _autosaveState.has(it.chave);

  painel.classList.add('aberto');
  btnTog.style.display = 'inline-flex';
  btnGer.style.display = 'none';
  card.querySelector('[data-role=btn-editar]').style.display = emEdicao ? 'none' : 'inline-flex';
  card.querySelector('[data-role=btn-completar]').style.display = it.analise.truncada ? 'inline-flex' : 'none';
  // Verificação de desatualização só faz sentido para projeto com documentos
  // rastreados — a nota manual (edição livre) não tem nenhum. Na MPV gerada
  // por IA, o botão é a varredura por PLV/parecer novo (8a → 8b).
  card.querySelector('[data-role=btn-verificar-item]').style.display =
    (it.tipoCategoria === 'projeto' && !it.analise.manual && !it.analise.docsDoAnalista) ? 'inline-flex' : 'none';
  // Nota manual: "Reanalisar" (instruções à IA) não se aplica. "Regerar" fica
  // disponível na MPV manual para migrar a nota antiga (edição livre) para a
  // geração por IA dos cenários 8a/8b.
  card.querySelector('[data-role=btn-reanalisar]').style.display = it.analise.manual ? 'none' : 'inline-flex';
  card.querySelector('[data-role=btn-regerar]').style.display    = (!it.analise.manual || ehMPV(it)) ? 'inline-flex' : 'none';

  // Análises manuais (Redação Final antiga ou MPV de edição livre) — sem
  // provedor/modelo/documentos. Para MPV mostra o rótulo do Cenário 8.
  if (it.analise.manual) {
    const baseManual = it.analise.cenario || 'Análise manual';
    metaEl.innerHTML = it.analise.editadoEm
      ? `${escapeHtml(baseManual)} · editada em ${formatDataHora(it.analise.editadoEm)}`
      : escapeHtml(baseManual);
  } else {
    const fonte = it.analise.editadoEm
      ? `Editada em ${formatDataHora(it.analise.editadoEm)} (gerada em ${formatDataHora(it.analise.geradoEm)})`
      : `Gerada em ${formatDataHora(it.analise.geradoEm)}`;
    // Lista de documentos analisados (PRLP / PRLE / inteiro teor / Redação Final)
    const docs = it.analise.documentos
      || (it.analise.urlDocumento ? [{ rotulo: 'documento analisado', url: it.analise.urlDocumento }] : []);
    const docsHtml = docs.length
      ? ' · ' + docs.map(d => d.url
          ? `<a href="${escapeHtml(d.url)}" target="_blank" rel="noopener" style="color:#0a6cf0;font-weight:600;text-decoration:underline">${escapeHtml(d.rotulo)}</a>`
          : `<span title="Arquivo anexado pelo(a) analista${d.arquivo ? ': ' + escapeHtml(d.arquivo) : ''}. O arquivo não fica guardado.">📎 ${escapeHtml(d.rotulo)}</span>`).join(' · ')
      : '';
    const promptHtml = it.analise.promptCustom
      ? ` · <span title="Prompt personalizado aplicado">prompt: ${escapeHtml(it.analise.promptCustom)}</span>`
      : '';
    // Cenário de tramitação detectado (fase de homologação): entre parênteses,
    // logo após o provedor/modelo e o horário de geração.
    const cenarioHtml = it.analise.cenario
      ? ` <span title="Cenário de tramitação em que a análise foi enquadrada">(${escapeHtml(it.analise.cenario)})</span>`
      : '';
    // Análise copiada de um item irmão (requerimento ↔ projeto urgenciado):
    // a procedência fica visível, senão a meta diria "gerada em" para um texto
    // que não foi gerado para este item.
    // (As notas marcadas "nota do acervo" vêm de um aviso que existiu em 25 e 26/11/2026 e foi retirado: não levam o selo.)
    const reapHtml = it.analise.reaproveitadaDe && !/^nota do acervo/.test(it.analise.reaproveitadaDe)
      ? ` · <span title="A análise foi reaproveitada porque os documentos analisados são exatamente os mesmos; nenhuma nova chamada à IA foi feita" style="color:#2fcf7a;font-weight:600">reaproveitada de ${escapeHtml(it.analise.reaproveitadaDe)}</span>`
      : '';
    metaEl.innerHTML = `${fonte} · ${it.analise.provedor}${it.analise.modelo ? ' / ' + it.analise.modelo : ''}${cenarioHtml}${reapHtml}${docsHtml}${promptHtml}`;
  }
  // Analista responsável na meta + sincroniza o campo do card (cache/regeração).
  const analista = it.analista || it.analise.analista || '';
  if (analista) metaEl.innerHTML += ` · <span title="Servidor responsável pela nota">Servidor responsável: <b>${escapeHtml(analista)}</b></span>`;
  const inpAnalista = card.querySelector('[data-role=inp-analista]');
  if (inpAnalista && inpAnalista.value !== analista) inpAnalista.value = analista;
  atualizarRevisado(it, card);
  // Campo do apelido (gerado por IA, editável) — mostra e sincroniza sem
  // atropelar o que o usuário estiver digitando.
  const inpApelido = card.querySelector('[data-role=inp-apelido]');
  const apRow = card.querySelector('[data-role=apelido-row]');
  if (inpApelido) {
    const apVal = it.apelido || it.analise?.apelido || '';
    if (document.activeElement !== inpApelido) inpApelido.value = apVal;
    if (apRow) apRow.style.display = 'flex';
  }

  const refs = it.analise.refsSuspeitas || [];
  const avisoRefs = refs.length
    ? `<div class="an-aviso-refs" style="margin:0 0 12px;padding:10px 12px;border-left:3px solid #d68a00;background:#fff8e6;border-radius:4px;font-size:13px;color:#5a4500">⚠ <strong style="color:inherit">Conferência automática de referências:</strong> a IA citou ${refs.length === 1 ? 'a referência' : 'as referências'} a seguir, mas ${refs.length === 1 ? 'ela não foi localizada' : 'elas não foram localizadas'} no texto dos documentos analisados. Confirme na fonte antes de usar — esta é uma heurística e pode haver falso positivo: ${refs.map(escapeHtml).join('; ')}.</div>`
    : '';
  conteudo.innerHTML = avisoVerificacaoHtml(it) + avisoRefs + notaDisplayHtml(it);
  if (!emEdicao) {
    conteudo.style.display = '';
    card.querySelector('[data-role=quill-wrap]').style.display = 'none';
  }
  // Recalcula os badges (inclui o de interesse de parlamentar, que considera o
  // texto da nota recém-gerada/editada).
  atualizarBadgesCard(it);
}

// Estado por-item para o autosave durante a edição.
// Chave: it.chave → { snapshot, debounceId, salvando, dirty, listener }
const _autosaveState = new Map();
const AUTOSAVE_DEBOUNCE_MS = 1500;

// Envolve a seleção do textarea com marcadores (negrito `**…**` ou tamanho
// `[[N]]…[[/]]`), reposiciona a seleção e dispara o autosave.
function envolverSelecao(editor, antes, depois) {
  const s = editor.selectionStart ?? editor.value.length;
  const e = editor.selectionEnd ?? s;
  const v = editor.value;
  editor.value = v.slice(0, s) + antes + v.slice(s, e) + depois + v.slice(e);
  editor.selectionStart = s + antes.length;
  editor.selectionEnd   = e + antes.length;
  editor.focus();
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

// Remove marcadores de tamanho da seleção (botão "normal"): tira o par que
// envolve a seleção e quaisquer marcadores soltos dentro dela.
function removerTamanhoSelecao(editor) {
  let s = editor.selectionStart ?? 0, e = editor.selectionEnd ?? 0;
  const v = editor.value;
  const abre = v.slice(0, s).match(/\[\[(?:10\.5|12|14|16)\]\]$/);
  const fecha = v.slice(e).match(/^\[\[\/\]\]/);
  let novo;
  if (abre && fecha) {
    novo = v.slice(0, s - abre[0].length) + v.slice(s, e) + v.slice(e + fecha[0].length);
  } else {
    const sel = v.slice(s, e).replace(/\[\[(?:10\.5|12|14|16)\]\]|\[\[\/\]\]/g, '');
    novo = v.slice(0, s) + sel + v.slice(e);
  }
  editor.value = novo;
  editor.focus();
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

// ============================================================
//  "PERGUNTAR À IA" — chat por nota (efêmero), ancorado na nota + documentos
// ============================================================
const CHAT_CTX_MAX = 60000;   // teto de caracteres do contexto (limita tokens)

function togglePerguntarIA(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const panel = card.querySelector('[data-role=chat-panel]');
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
  if (!it.analise) { mostrarToast('Gere a nota primeiro para poder perguntar.', 'aviso'); return; }
  it._chat = it._chat || { mensagens: [], contexto: null };
  panel.style.display = 'block';
  card.querySelector('[data-role=chat-web]').checked = !!it._chat.web;
  renderChat(it);
  renderExtras(it);
  card.querySelector('[data-role=chat-q]').focus();
}

function limparChat(it) {
  if (it._chat) it._chat.mensagens = [];
  renderChat(it);
}

function renderChat(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const box = card.querySelector('[data-role=chat-msgs]');
  const msgs = it._chat?.mensagens || [];
  let html = msgs.map(m => m.role === 'user'
    ? `<div class="an-chat-msg an-chat-msg--u">${escapeHtml(m.content)}</div>`
    : `<div class="an-chat-msg an-chat-msg--a">${renderMarkdown(m.content)}</div>`).join('');
  if (it._chat?.carregando) {
    html += `<div class="an-chat-msg an-chat-msg--a"><span class="an-spinner"></span> ${escapeHtml(it._chat._status || 'Consultando a IA…')}</div>`;
  }
  box.innerHTML = html || '<div class="an-chat-vazio">Faça uma pergunta sobre a matéria.</div>';
  box.scrollTop = box.scrollHeight;
}

function setChatStatus(it, s) { if (it._chat) { it._chat._status = s; renderChat(it); } }

// Monta (uma vez) o contexto: nota + texto dos documentos da matéria, truncado.
async function montarContextoChat(it) {
  if (it._chat.contexto) return it._chat.contexto;
  let ctx = `NOTA TÉCNICA JÁ PRODUZIDA:\n${notaTextoPlano(it) || '(sem nota)'}\n`;
  // Documento anexado pelo(a) analista não tem link: se ainda está na memória desta aba, entra por ela.
  const naAba = (_docsAnalista.get(it.chave)?.docs || []).filter(d => d.buffer);
  const docs = [...naAba, ...(it.analise?.documentos || []).filter(d => d && d.url && !naAba.some(m => m.url && m.url === d.url))];
  if (docs.length) {
    ctx += `\n=== DOCUMENTOS DA MATÉRIA ===\n`;
    for (const d of docs) {
      if (ctx.length > CHAT_CTX_MAX) break;
      try {
        const buf = d.buffer ? d.buffer : await baixarPdf(d.url);
        const txt = await extrairTextoPdf(buf.slice(0));
        ctx += `\n## ${d.rotulo}\n${txt}\n`;
      } catch (_) {
        ctx += `\n## ${d.rotulo}\n(não foi possível ler este documento)\n`;
      }
    }
  }
  it._chat.truncado = ctx.length > CHAT_CTX_MAX;
  it._chat.contexto = it._chat.truncado ? ctx.slice(0, CHAT_CTX_MAX) : ctx;
  return it._chat.contexto;
}

function montarPromptChat(it, novaPergunta) {
  const hist = (it._chat.mensagens || []).slice(0, -1)
    .map(m => `${m.role === 'user' ? 'PERGUNTA' : 'RESPOSTA'}: ${m.content}`).join('\n\n');
  return `Você é assessor(a) técnico(a) legislativo(a) da Liderança do Podemos na Câmara dos Deputados. Responda à NOVA PERGUNTA do(a) assessor(a) sobre a proposição **${tipoLabel(it.sigla)} ${it.numero}/${it.ano}**, baseando-se PRIORITARIAMENTE na nota técnica e nos documentos da matéria fornecidos abaixo.

REGRAS:
- Cite o dispositivo, artigo ou trecho do documento quando possível.
- Se a resposta NÃO constar nos documentos/nota, diga "não consta nos documentos" e, se útil, ofereça uma ponderação deixando claro que é inferência, não fato do documento.
- Não invente números de lei, dispositivos, datas, valores ou nomes.
- Responda em Português do Brasil, de forma direta e objetiva, em Markdown.${it._chat.web ? '\n- Você PODE consultar a internet para complementar a resposta. Ao usar informação da web, CITE a fonte (URL) e deixe explícito que veio da internet, separando-a do que consta nos documentos da matéria.' : ''}${it._chat.truncado ? '\n- Observação: os documentos foram truncados por tamanho; se algo não aparecer, registre que pode estar fora do trecho disponível.' : ''}

=== MATERIAL DA MATÉRIA ===
${it._chat.contexto}
${(it._chat.extras || []).length ? `\n=== DOCUMENTOS ADICIONAIS (incluídos a pedido — também são da matéria) ===\n${it._chat.extras.map(e => `\n## ${e.rotulo}${e.trunc ? ' (truncado)' : ''}\n${e.texto}`).join('\n')}\n` : ''}
${hist ? `\n=== CONVERSA ATÉ AQUI ===\n${hist}\n` : ''}
=== NOVA PERGUNTA ===
${novaPergunta}`;
}

async function enviarPerguntaIA(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const qEl = card.querySelector('[data-role=chat-q]');
  const q = (qEl.value || '').trim();
  if (!q) return;
  if (!state.config?.apiKey) { mostrarToast('Configure a chave de IA em ⚙ Configurações.', 'aviso'); return; }
  it._chat = it._chat || { mensagens: [], contexto: null };
  if (it._chat.carregando) return;
  resetAbortAll();
  it._chat.mensagens.push({ role: 'user', content: q });
  qEl.value = '';
  it._chat.carregando = true;
  it._chat._status = it._chat.contexto ? 'Consultando a IA…' : 'Preparando os documentos da matéria…';
  renderChat(it);
  iaInFlightInc();
  try {
    await montarContextoChat(it);
    setChatStatus(it, 'Consultando a IA…');
    const { text } = await chamarIA({
      provedorId: state.config.provedor || 'gemini',
      apiKey: state.config.apiKey,
      modelo: state.config.modelo,
      prompt: montarPromptChat(it, q),
      pdfBuffers: [],
      web: !!it._chat.web,
    });
    it._chat.mensagens.push({ role: 'assistant', content: (text || '').trim() || '(a IA não retornou resposta)' });
  } catch (e) {
    if (isAbortError(e)) it._chat.mensagens.push({ role: 'assistant', content: '(consulta cancelada)' });
    else {
      const dica = it._chat.web ? ' (com acesso à internet ligado — o modelo configurado pode não suportar busca web; tente desligar ou trocar de modelo)' : '';
      it._chat.mensagens.push({ role: 'assistant', content: 'Erro ao consultar a IA: ' + e.message + dica });
    }
  } finally {
    it._chat.carregando = false;
    it._chat._status = '';
    iaInFlightDec();
    renderChat(it);
  }
}

// ---------- Seletor de documentos extras para o Revisor ----------
const EXTRA_DOC_MAX = 50000;   // teto de caracteres por documento extra incluído

async function toggleSeletorDocs(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const panel = card.querySelector('[data-role=chat-docs-panel]');
  if (panel.style.display !== 'none') { panel.style.display = 'none'; return; }
  panel.style.display = 'block';
  panel.innerHTML = '<div class="an-chat-vazio"><span class="an-spinner"></span> Buscando documentos da proposição…</div>';
  let grupos;
  try { grupos = await listarDocumentosDisponiveis(it); }
  catch (e) { panel.innerHTML = `<div class="an-chat-vazio">Erro ao listar documentos: ${escapeHtml(e.message)}</div>`; return; }
  renderSeletorDocs(it, grupos);
}

function renderSeletorDocs(it, grupos) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const panel = card.querySelector('[data-role=chat-docs-panel]');
  const total = Object.values(grupos).reduce((n, a) => n + a.length, 0);
  if (!total) { panel.innerHTML = '<div class="an-chat-vazio">Não há outros documentos além dos já usados na nota.</div>'; return; }
  const jaAdd = new Set((it._chat?.extras || []).map(e => e.url));
  let html = '<div class="an-docs-titulo">Documentos da proposição que <b>não</b> entraram na nota — marque para incluir no Revisor:</div>';
  for (const [grupo, lista] of Object.entries(grupos)) {
    if (!lista.length) continue;
    html += `<div class="an-docs-grupo">${grupo}</div>`;
    html += lista.map(d => {
      const incl = jaAdd.has(d.url);
      return `<label class="an-docs-opt"><input type="checkbox" data-doc-url="${escapeHtml(d.url)}" data-doc-rotulo="${escapeHtml(d.rotulo)}" ${incl ? 'checked disabled' : ''}> <span>${escapeHtml(d.rotulo)}${incl ? ' <small>(já incluído)</small>' : ''}</span></label>`;
    }).join('');
  }
  html += `<div class="an-docs-acoes"><button class="btn btn-primary btn-sm" data-role="docs-add">Adicionar selecionados</button><button class="btn btn-ghost btn-sm" data-role="docs-fechar">Fechar</button></div>`;
  panel.innerHTML = html;
  panel.querySelector('[data-role=docs-add]').addEventListener('click', () => adicionarDocsExtras(it));
  panel.querySelector('[data-role=docs-fechar]').addEventListener('click', () => { panel.style.display = 'none'; });
}

async function adicionarDocsExtras(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const panel = card.querySelector('[data-role=chat-docs-panel]');
  const checks = [...panel.querySelectorAll('input[data-doc-url]:checked:not(:disabled)')];
  if (!checks.length) { panel.style.display = 'none'; return; }
  it._chat = it._chat || { mensagens: [], contexto: null };
  it._chat.extras = it._chat.extras || [];
  const btn = panel.querySelector('[data-role=docs-add]');
  btn.disabled = true; btn.textContent = 'Baixando…';
  let falhas = 0;
  for (const cb of checks) {
    const url = cb.dataset.docUrl, rotulo = cb.dataset.docRotulo;
    if (it._chat.extras.some(e => e.url === url)) continue;
    try {
      const buf = await baixarPdf(url);
      let texto = await extrairTextoPdf(buf.slice(0));
      const trunc = texto.length > EXTRA_DOC_MAX;
      if (trunc) texto = texto.slice(0, EXTRA_DOC_MAX);
      it._chat.extras.push({ rotulo, url, texto, trunc });
    } catch (e) { falhas++; console.warn('Falha ao incluir doc extra:', rotulo, e.message); }
  }
  panel.style.display = 'none';
  renderExtras(it);
  const n = it._chat.extras.length;
  mostrarToast(`📎 ${n} documento(s) no Revisor${falhas ? ` · ${falhas} falharam` : ''}.`, falhas ? 'aviso' : 'sucesso');
}

function renderExtras(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const box = card.querySelector('[data-role=chat-extras]');
  const extras = it._chat?.extras || [];
  if (!extras.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
  const chars = extras.reduce((n, e) => n + (e.texto || '').length, 0);
  box.style.display = '';
  box.innerHTML = `<span class="an-extras-lbl">📎 Incluídos (${extras.length} · ~${Math.round(chars / 1000)}k car.):</span> `
    + extras.map(e => `<span class="an-extra-chip" title="${escapeHtml(e.url)}">${escapeHtml(e.rotulo)}${e.trunc ? ' ✂' : ''}<button data-rem-extra="${escapeHtml(e.url)}" title="Remover">✕</button></span>`).join('');
  box.querySelectorAll('[data-rem-extra]').forEach(b => b.addEventListener('click', () => {
    it._chat.extras = (it._chat.extras || []).filter(e => e.url !== b.dataset.remExtra);
    renderExtras(it);
  }));
  if (chars > 150000) mostrarToast('Muitos documentos incluídos — as perguntas podem ficar caras/lentas. Remova o que não precisar.', 'aviso');
}

// Aplica alinhamento (bloco) aos parágrafos tocados pela seleção, via marcador
// [[left|center|right|justify]] no início de cada parágrafo (substitui o anterior).
function aplicarAlinhamento(editor, al) {
  const v = editor.value;
  const s = editor.selectionStart ?? 0, e = editor.selectionEnd ?? s;
  let ini = v.lastIndexOf('\n\n', Math.max(0, s - 1)); ini = ini < 0 ? 0 : ini + 2;
  let fim = v.indexOf('\n\n', e); fim = fim < 0 ? v.length : fim;
  const novo = v.slice(ini, fim).split(/\n\n/).map(p => {
    const semMarca = p.replace(/^\s*\[\[(?:left|center|right|justify)\]\]\s*/i, '');
    if (/^\s*#{1,3}\s/.test(semMarca)) return semMarca;   // títulos não recebem alinhamento
    return `[[${al}]]${semMarca}`;
  }).join('\n\n');
  editor.value = v.slice(0, ini) + novo + v.slice(fim);
  editor.selectionStart = ini; editor.selectionEnd = ini + novo.length;
  editor.focus();
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function entrarEdicaoAnalise(it) {
  if (!it.analise) return;
  if (typeof Quill === 'undefined') { mostrarToast('Editor não carregou — recarregue a extensão.', 'erro'); return; }
  const card     = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const conteudo = card.querySelector('[data-role=analise-conteudo]');
  const wrap     = card.querySelector('[data-role=quill-wrap]');
  const statusEl = card.querySelector('[data-role=autosave-status]');

  // Snapshot ANTES de mexer no estado (Cancelar reverte mesmo após autosaves).
  const snapshot = { ...it.analise };
  _autosaveState.set(it.chave, { snapshot, debounceId: null, salvando: false, dirty: false });

  const q = getQuill(card, it);
  // Conteúdo inicial em HTML: notas novas já são HTML; as antigas (markdown) são
  // convertidas (sem os marcadores sensíveis de acolhimento).
  const htmlInicial = notaEhHtml(it)
    ? sanitizarNotaHtml(it.analise.html || '')
    : renderMarkdown(mdSemAcolhimento(notaMd(it)));
  carregarHtmlNoQuill(card, q, htmlInicial);

  conteudo.style.display = 'none';
  wrap.style.display     = 'block';
  card.querySelector('[data-role=btn-editar]').style.display = 'none';
  card.querySelector('[data-role=btn-salvar-edicao]').style.display = 'inline-flex';
  card.querySelector('[data-role=btn-cancelar-edicao]').style.display = 'inline-flex';
  statusEl.style.display = 'inline';
  statusEl.textContent = '';
  statusEl.style.color = '#888';

  // Cursor no INÍCIO da nota: o focus() padrão restaurava a última posição de
  // cursor (fim de nota longa) e rolava a página para baixo ao abrir o editor.
  q.setSelection(0, 0, 'silent');
  sincronizarSeletorTamanho(card, q);
}

function agendarAutosave(it) {
  const st = _autosaveState.get(it.chave);
  if (!st) return;
  st.dirty = true;
  if (st.debounceId) clearTimeout(st.debounceId);
  setStatusAutosave(it, 'editando…', '#888');
  st.debounceId = setTimeout(() => executarAutosave(it), AUTOSAVE_DEBOUNCE_MS);
}

async function executarAutosave(it) {
  const st = _autosaveState.get(it.chave);
  if (!st) return;
  const card   = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card || !card._quill) return;
  const html = sanitizarNotaHtml(card._quill.root.innerHTML);
  if (!card._quill.getText().trim()) {
    setStatusAutosave(it, '⚠ vazio — não salvo', '#c08400');
    return;
  }
  if (st.salvando) {
    // Já tem um save em voo — reagenda para depois
    st.debounceId = setTimeout(() => executarAutosave(it), 400);
    return;
  }
  st.salvando = true;
  st.dirty = false;
  setStatusAutosave(it, 'salvando…', '#888');

  it.analise = {
    ...it.analise,
    formato:     'html',
    html,
    markdown:    htmlParaTexto(html),   // espelho em texto puro (busca/Revisor)
    editadoEm:   new Date().toISOString(),
    editadoPor:  state.config?.nomeUsuario || 'equipe',
  };

  try {
    await fbSalvarAnalise(it);
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setStatusAutosave(it, `✓ salvo às ${hora}`, '#0a8a3a');
  } catch (e) {
    console.warn('Autosave falhou:', e.message);
    setStatusAutosave(it, '⚠ erro — tentando de novo', '#c0392b');
    // Reagenda nova tentativa
    st.debounceId = setTimeout(() => executarAutosave(it), 5000);
  } finally {
    st.salvando = false;
    // Se mudou enquanto estávamos salvando, reagenda flush
    if (st.dirty && !st.debounceId) {
      st.debounceId = setTimeout(() => executarAutosave(it), AUTOSAVE_DEBOUNCE_MS);
    }
  }
}

function setStatusAutosave(it, texto, cor) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (!card) return;
  const el = card.querySelector('[data-role=autosave-status]');
  if (!el) return;
  el.textContent = texto;
  el.style.color = cor || '#888';
}

function limparEdicao(it) {
  const st = _autosaveState.get(it.chave);
  if (!st) return;
  if (st.debounceId) clearTimeout(st.debounceId);
  _autosaveState.delete(it.chave);   // o handler text-change do Quill só agenda se houver estado
}

function fecharEditorUI(card) {
  card.querySelector('[data-role=quill-wrap]').style.display = 'none';
  card.querySelector('[data-role=analise-conteudo]').style.display = '';
  card.querySelector('[data-role=btn-salvar-edicao]').style.display = 'none';
  card.querySelector('[data-role=btn-cancelar-edicao]').style.display = 'none';
  card.querySelector('[data-role=autosave-status]').style.display = 'none';
  card.querySelector('[data-role=btn-editar]').style.display = 'inline-flex';
}

function sairEdicaoAnalise(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  // Cancelar: reverte para o snapshot e re-grava no Firebase (para não
  // ficar persistido o estado intermediário que o autosave já enviou).
  const st = _autosaveState.get(it.chave);
  if (st && st.snapshot && it.analise && (it.analise.html !== st.snapshot.html || it.analise.markdown !== st.snapshot.markdown)) {
    it.analise = { ...st.snapshot };
    renderAnaliseCard(it);
    fbSalvarAnalise(it).catch(e => console.warn('Reverter no Firebase falhou:', e.message));
  }
  limparEdicao(it);
  fecharEditorUI(card);
}

async function salvarEdicaoAnalise(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const q    = card._quill;
  if (!q || !q.getText().trim()) { mostrarToast('Análise não pode ficar vazia.', 'aviso'); return; }
  const html = sanitizarNotaHtml(q.root.innerHTML);

  // Flush: cancela qualquer autosave pendente e grava agora.
  const st = _autosaveState.get(it.chave);
  if (st?.debounceId) { clearTimeout(st.debounceId); st.debounceId = null; }

  it.analise = {
    ...it.analise,
    formato:     'html',
    html,
    markdown:    htmlParaTexto(html),
    editadoEm:   new Date().toISOString(),
    editadoPor:  state.config?.nomeUsuario || 'equipe',
  };

  limparEdicao(it);
  fecharEditorUI(card);
  renderAnaliseCard(it);
  try {
    await fbSalvarAnalise(it);
    mostrarToast('✓ Análise atualizada', 'sucesso');
  } catch (e) {
    mostrarToast('Erro ao salvar no Firebase: ' + e.message, 'erro');
  }
}

// ============================================================
//  RENDER MARKDOWN MÍNIMO
// ============================================================

// ============================================================
//  EDITOR VISUAL (Quill) + NOTAS EM HTML
//  Notas novas são editadas/salvas em HTML (WYSIWYG). As antigas, em markdown,
//  continuam sendo exibidas/exportadas via renderMarkdown.
// ============================================================
let _quillPronto = false;
function prepararQuill() {
  if (_quillPronto || typeof Quill === 'undefined') return;
  // Tamanho e alinhamento como ESTILO INLINE (não classe) — assim o HTML salvo
  // já carrega font-size/text-align e renderiza igual na tela, no PDF e no Word.
  const Size = Quill.import('attributors/style/size');
  Size.whitelist = ['10.5pt', '12pt', '14pt', '16pt'];
  Quill.register(Size, true);
  const Align = Quill.import('attributors/style/align');
  Quill.register(Align, true);
  _quillPronto = true;
}

const QUILL_TOOLBAR = [
  [{ header: [2, 3, false] }],
  ['bold', 'italic'],
  [{ size: ['10.5pt', '12pt', '14pt', '16pt'] }],
  [{ align: [] }],                                  // esquerda (padrão) / centro / direita / justificado
  [{ list: 'ordered' }, { list: 'bullet' }],
  ['clean'],
];

// Cria (ou reaproveita) a instância do Quill do card.
function getQuill(card, it) {
  if (card._quill) return card._quill;
  prepararQuill();
  const el = card.querySelector('[data-role=quill-editor]');
  const q = new Quill(el, { theme: 'snow', placeholder: 'Edite a nota…', modules: { toolbar: QUILL_TOOLBAR } });
  // Garante a reimportação do tamanho (font-size inline) ao recarregar a nota —
  // mapeia o estilo de volta para o formato "size" do Quill.
  const SizeAttr = Quill.import('attributors/style/size');
  q.clipboard.addMatcher(Node.ELEMENT_NODE, (node, delta) => {
    const fs = node.style && node.style.fontSize;
    if (fs && SizeAttr.whitelist.includes(fs)) {
      delta.ops = delta.ops.map(op => (typeof op.insert === 'string'
        ? { ...op, attributes: { size: fs, ...(op.attributes || {}) } }
        : op));
    }
    return delta;
  });
  q.on('text-change', () => { if (!card._carregandoQuill && _autosaveState.has(it.chave)) agendarAutosave(it); });
  // Mantém o rótulo do seletor de tamanho refletindo o tamanho real onde está o
  // cursor (o <select> interno do Quill cairia na 1ª opção quando o texto está
  // no tamanho padrão). editor-change cobre digitação E movimentação do cursor.
  q.on('editor-change', () => sincronizarSeletorTamanho(card, q));
  card._quill = q;
  return q;
}

// Ajusta o data-value do rótulo do seletor de tamanho ao tamanho da seleção
// atual; sem tamanho explícito, remove o atributo (a CSS mostra "12pt (padrão)").
function sincronizarSeletorTamanho(card, q) {
  const lab = card.querySelector('.ql-picker.ql-size .ql-picker-label');
  if (!lab) return;
  const sel = q.getSelection();
  const size = (sel ? q.getFormat(sel.index, sel.length) : q.getFormat()).size;
  if (size) lab.setAttribute('data-value', size);
  else lab.removeAttribute('data-value');
}

// Carrega HTML no editor sem disparar autosave (durante a carga).
function carregarHtmlNoQuill(card, q, html) {
  card._carregandoQuill = true;
  try { q.setContents(q.clipboard.convert({ html: html || '<p></p>' })); }
  catch (_) { q.root.innerHTML = html || '<p></p>'; }
  card._carregandoQuill = false;
}


function removerSecaoHtml(html, tituloRe) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  for (const h of [...doc.body.querySelectorAll('h1,h2,h3')]) {
    if (!tituloRe.test(h.textContent || '')) continue;
    let n = h.nextElementSibling; h.remove();
    while (n && !/^H[1-3]$/.test(n.tagName)) { const x = n.nextElementSibling; n.remove(); n = x; }
    break;
  }
  return doc.body.innerHTML;
}

function notaEhHtml(it) { return it.analise?.formato === 'html'; }

// HTML para EXIBIR a nota na tela (com selo de acolhimento quando markdown).
function notaDisplayHtml(it) {
  if (notaEhHtml(it)) return sanitizarNotaHtml(it.analise.html || '');
  return renderNotaTela(notaMd(it));
}

// HTML para IMPRESSÃO (PDF/Word): sem marcadores sensíveis; RF sem "Pontos de atenção".
function notaHtmlImpressao(it) {
  if (notaEhHtml(it)) {
    let h = sanitizarNotaHtml(it.analise.html || '');
    if (it.tipoCategoria === 'redacao_final') h = removerSecaoHtml(h, /Pontos\s+de\s+aten[çc]/i);
    return h;
  }
  return renderMarkdown(mdSemAcolhimento(notaMd(it)));
}

// Texto puro da nota (Revisor/chat, busca no histórico).
function notaTextoPlano(it) {
  if (notaEhHtml(it)) return htmlParaTexto(it.analise.html || '');
  return mdSemAcolhimento(it.analise?.markdown || '');
}

// Há conteúdo de nota? (markdown legado ou HTML novo)
function temNota(it) { return !!(it.analise && (it.analise.html || it.analise.markdown)); }


// ---------- Status de acolhimento dos apensados (marcador da IA) ----------
// A IA marca, na linha de avaliação de incorporação de cada apensado, um token
// [[ACOLHIMENTO:NIVEL NUMERO/ANO]] (NIVEL ∈ ACOLHIDO/PARCIAL/NAO). É informação
// SENSÍVEL: aparece só na tela (selo + chip), nunca no PDF distribuível.
const ACOLHIMENTO_ROTULO = { ACOLHIDO: 'Acolhido', PARCIAL: 'Acolhido parcialmente', NAO: 'Não acolhido' };

// Regexes tolerantes a espaços/caixa para o marcador não vazar no PDF caso a IA
// varie levemente o formato.
const RE_ACOLH = /\[\[\s*ACOLHIMENTO\s*:\s*(ACOLHIDO|PARCIAL|NAO)\s+(\d+)\s*\/\s*(\d{4})\s*\]\]/gi;
const RE_ACOLH_LINHA = /\[\[\s*ACOLHIMENTO\s*:/i;

function extrairStatusAcolhimento(md) {
  const out = {};
  if (!md) return out;
  const re = new RegExp(RE_ACOLH.source, 'gi');
  let m;
  // Chave numero-ano (NÃO usar "/", proibido em chaves do Firebase RTDB → HTTP 400).
  while ((m = re.exec(md))) out[`${m[2]}-${m[3]}`] = m[1].toUpperCase();
  return out;
}

// Render para a TELA: o marcador vira um selo colorido "(status)".
function renderNotaTela(md) {
  return renderMarkdown(md).replace(new RegExp(RE_ACOLH.source, 'gi'), (m, nivel) => {
    const n = nivel.toUpperCase();
    return `<span class="an-acolh an-acolh--${n.toLowerCase()}">(${ACOLHIMENTO_ROTULO[n]})</span> `;
  });
}

// Para o PDF: remove integralmente as linhas que contêm o marcador (o status de
// acolhimento é sensível e não deve constar no documento distribuível).
/**
 * Tira o MARCADOR de acolhimento, preservando o texto da linha. O marcador é
 * sensível e não pode circular; a frase que vem depois dele ("a ideia do
 * apensado foi incorporada em parte: o art. 7º…") é justamente a avaliação que
 * a Liderança usa. Até 14/09/2026 esta função apagava a LINHA inteira, e como
 * o editor carrega o texto já sem ela e o autosave regrava o markdown a partir
 * do editor, a avaliação sumia do Firebase de forma permanente na primeira
 * edição da nota.
 */
function mdSemAcolhimento(md) {
  if (!md) return md || '';
  return md
    .replace(new RegExp(RE_ACOLH.source, 'gi'), '')
    .split('\n')
    .map(l => l.replace(/^(\s*[-*]\s*)\s+/, '$1'))   // o marcador saía logo após o hífen da lista
    .join('\n');
}

// ============================================================
//  GERAR ANÁLISE DE TODOS OS ITENS
// ============================================================
let _gerarTodasState = { rodando: false, cancelar: false };

function toggleGerarTodas() {
  if (_gerarTodasState.rodando) {
    _gerarTodasState.cancelar = true;
    return;
  }
  gerarTodasAsAnalises().catch(e => {
    console.error(e);
    mostrarToast('Erro: ' + e.message, 'erro');
  });
}

// Verifica UM item: garante EMS/SSP (cenários 5/6/7, que o enriquecimento padrão
// não busca), compara o texto operativo salvo com o atual e atualiza o badge.
// Guarda o resultado em it.desatualizacao. Retorna o resultado (ou null se N/A).
async function verificarAtualizacaoItem(it) {
  // Análise sobre documento entregue pelo(a) analista não tem o que comparar na Câmara.
  if (it.tipoCategoria !== 'projeto' || !it.analise?.documentos || it.analise.docsDoAnalista) return null;
  // Nota feita com documentos do Senado e matéria ainda sem registro: reconsulta (o que também tenta o
  // vínculo com a Câmara) e compara com os documentos que o Senado tem agora.
  if (it.provisorio && it.analise.docsDoSenado) {
    await enriquecerItem(it).catch(() => {});
    if (it.provisorio) {
      const salvas = new Set(it.analise.documentos.map(d => d.url));
      const novos = (it.provisorio.senado?.documentos || []).filter(d => d.url && !salvas.has(d.url)).map(d => ({ tipo: d.tipo, rotulo: d.rotulo, url: d.url, data: d.data }));
      const desatSen = { novos };
      if (it.provisorio.senadoErro && !novos.length) desatSen.inconclusa = true;
      it.desatualizacao = desatSen;
      atualizarBadgesCard(it);
      return desatSen;
    }
  }
  // Notas individuais de matéria do Senado ou de texto sem número: não há o que reconsultar na Câmara
  // (pelo mesmo número, ela devolveria outra proposição).
  if (it.fonteSenado || it.textoProprio) return null;
  const enr = it.enriquecimento || (it.enriquecimento = {});

  // RECONSULTA A FONTE antes de comparar. Até 12/08/2026 esta função comparava
  // a análise salva com o snapshot de pareceres guardado no enriquecimento —
  // feito na importação da pauta —, ou seja, verificava a nota contra ela
  // mesma: parecer publicado DEPOIS da importação era invisível e o botão
  // respondia "em dia" (caso real: PRLP 3 do PL 1828/2023, publicado no dia,
  // com a nota gerada sobre o PRLP 2).
  let fonteIndisponivel = false;
  if (!enr.idProposicao) {
    // O enriquecimento ainda não terminou (badge "Verificando autoria…") ou
    // falhou — MEDIDO em 12/08/2026: clicar em "Verificar atualização" nesse
    // estado pulava a reconsulta em silêncio e comparava contra um cache
    // vazio, respondendo "em dia". O botão resolve o id por conta própria:
    // verificar não pode depender de outra rotina ter terminado.
    try { enr.idProposicao = (await resolveProposicao(it.sigla, it.numero, it.ano)).id; }
    catch (_) { fonteIndisponivel = true; }
  }
  if (enr.idProposicao) {
    try {
      const frescos = await buscarPareceresPlenario(enr.idProposicao);
      if (frescos.falha) fonteIndisponivel = true;
      else enr.pareceresPlenario = frescos;   // o Reanalisar também passa a ver o novo
    } catch (_) { fonteIndisponivel = true; }

    if (ehMPV(it)) {
      // MPV: reconsulta Câmara e Senado por parecer da Comissão Mista / PLV —
      // é a varredura que promove uma nota 8a (texto do Executivo) a
      // "desatualizada" quando o PLV aparece. Fonte fora do ar sem achado novo
      // mantém o cache e marca a verificação como inconclusiva.
      const r = await resolverMPVDeclarando(it, enr.idProposicao);
      const achou = !!(r.par || r.plv || r.relatorioSenado);
      if (achou || !r.falha) enr.mpv = r;
      if (r.falha && !achou) fonteIndisponivel = true;
    } else if (it.sigla !== 'PEC' && !ehPDL(it)) {
      // Recarrega SEMPRE (não só quando undefined): as emendas do Senado podem
      // ter chegado depois do cache. Falhou → mantém o cache, não zera.
      // Página que não veio também é falha: a verificação fica inconclusiva em vez de "em dia".
      try {
        const es = await buscarEmendasSenadoESSP(enr.idProposicao);
        if (es.falha) fonteIndisponivel = true;
        if (!es.falha || es.ems || es.ssp || enr.emendasSenado === undefined) enr.emendasSenado = es;
      } catch (_) { fonteIndisponivel = true; }
    }
  }

  const desat = desatualizacaoOperativa(it) || { novos: [] };
  // Fonte fora do ar e nada novo no cache: o resultado é INCONCLUSIVO — dizer
  // "em dia" sem ter olhado a fonte foi exatamente o defeito original.
  if (fonteIndisponivel && !desat.novos.length) desat.inconclusa = true;
  // A nota foi feita com documentos do Senado e a matéria já está registrada na Câmara: mesmo sem parecer
  // novo lá, o texto pode ter mudado no caminho — a nota segue marcada para conferência.
  if (it.analise.docsDoSenado && !it.provisorio && !desat.novos.length && !desat.inconclusa) desat.novos = [{ rotulo: 'registro da matéria na Câmara (a nota foi feita com documentos do Senado)', data: '' }];
  it.desatualizacao = desat;
  atualizarBadgesCard(it);
  return desat;
}

// Resumo legível dos documentos novos detectados.
function _resumoNovos(novos) {
  return novos.map(n => `${n.rotulo}${n.data ? ' de ' + n.data.split('-').reverse().join('/') : ''}`).join('; ');
}

// Botão individual do card.
async function verificarAtualizacaoItemUI(it) {
  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const btn  = card?.querySelector('[data-role=btn-verificar-item]');
  if (!btn) return;
  const orig = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="an-spinner"></span> Verificando...';
  try {
    const desat = await verificarAtualizacaoItem(it);
    mostrarToast(
      desat?.novos?.length
        ? `⚠ Pode estar desatualizada — documento mais recente: ${_resumoNovos(desat.novos)}`
        : desat?.inconclusa
          ? '⚠ Não consegui consultar a página de pareceres agora — tente de novo em instantes.'
          : '✓ Nota em dia com o texto operativo (fonte reconsultada).',
      desat?.novos?.length || desat?.inconclusa ? 'aviso' : 'sucesso'
    );
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

// Botão global: verifica todos os projetos analisados e mostra um resumo.
async function verificarAtualizacoesPauta() {
  if (!state.pauta) return;
  const itens = (state.pauta.itens || []).filter(it => it.tipoCategoria === 'projeto' && it.analise?.documentos);
  if (!itens.length) { mostrarToast('Nenhuma análise de projeto para verificar.', 'info'); return; }

  const btn = document.getElementById('btn-verificar-atualizacoes');
  const orig = btn.innerHTML;
  btn.disabled = true;
  let feitos = 0, desatualizadas = 0, inconclusas = 0;
  try {
    for (const it of itens) {
      btn.innerHTML = `<span class="an-spinner"></span> Verificando ${++feitos}/${itens.length}...`;
      const desat = await verificarAtualizacaoItem(it);
      if (desat?.novos?.length) desatualizadas++;
      else if (desat?.inconclusa) inconclusas++;
    }
    const partes = [];
    if (desatualizadas) partes.push(`⚠ ${desatualizadas} de ${itens.length} nota(s) podem estar desatualizadas`);
    if (inconclusas) partes.push(`${inconclusas} não verificada(s) — fonte indisponível`);
    mostrarToast(
      partes.length ? partes.join('; ') + '.'
        : `✓ Todas as ${itens.length} notas estão em dia com o texto operativo (fonte reconsultada).`,
      partes.length ? 'aviso' : 'sucesso'
    );
  } finally {
    btn.disabled = false;
    btn.innerHTML = orig;
  }
}

async function gerarTodasAsAnalises() {
  if (!state.pauta) return;
  resetAbortAll();
  await carregarConfig();
  if (!state.config?.apiKey) {
    mostrarToast('Configure a chave de API antes (⚙ Configurações).', 'aviso');
    return;
  }

  // Apenas itens ainda sem análise (MPV incluída: cenários 8a/8b por IA).
  const pendentes = state.pauta.itens.filter(it => it.analiseStatus !== 'ok');
  if (!pendentes.length) {
    mostrarToast('Todos os itens já têm análise.', 'info');
    return;
  }

  _gerarTodasState = { rodando: true, cancelar: false };
  const btn = document.getElementById('btn-gerar-todas');
  const labelOriginal = btn.innerHTML;
  let ok = 0, truncadas = 0, falhas = 0, canceladas = 0;

  for (let i = 0; i < pendentes.length; i++) {
    if (_gerarTodasState.cancelar) { canceladas = pendentes.length - i; break; }
    const it = pendentes[i];
    btn.innerHTML = `<span class="an-spinner"></span> ${i + 1}/${pendentes.length} — Cancelar`;
    try {
      await gerarAnaliseItem(it);
      if (it.analiseStatus === 'ok') {
        ok++;
        if (it.analise?.truncada) truncadas++;
      } else if (_gerarTodasState.cancelar) {
        canceladas = pendentes.length - i; break;
      } else {
        falhas++;
      }
    } catch (e) {
      if (isAbortError(e) || _gerarTodasState.cancelar) {
        canceladas = pendentes.length - i; break;
      }
      console.warn(`Falha em ${it.chave}:`, e);
      falhas++;
    }
    if (i < pendentes.length - 1 && !_gerarTodasState.cancelar) {
      try { await sleep(1500, _abortAll.signal); }
      catch (e) { if (isAbortError(e)) { canceladas = pendentes.length - i - 1; break; } }
    }
  }

  _gerarTodasState = { rodando: false, cancelar: false };
  btn.innerHTML = labelOriginal;
  const partes = [`${ok} gerada(s)`];
  if (truncadas)  partes.push(`${truncadas} truncada(s) — use "Completar"`);
  if (falhas)     partes.push(`${falhas} falha(s)`);
  if (canceladas) partes.push(`${canceladas} cancelada(s)`);
  const tom = canceladas ? 'aviso' : (falhas || truncadas ? 'aviso' : 'sucesso');
  mostrarToast((canceladas ? 'Lote interrompido: ' : 'Lote concluído: ') + partes.join(' · '), tom);
}

// ============================================================
//  VARREDURA DE ANÁLISES ÓRFÃS
// ============================================================
/**
 * Remove análises de proposições que NÃO estão em NENHUMA pauta.
 *
 * IMPORTANTE (correção de perda de dados): a versão antiga comparava por
 * "chave|parecerKey", mas parecerKey(it) depende do ENRIQUECIMENTO do item
 * (relator.data). Numa pauta recém-carregada — ainda não enriquecida — a
 * parecerKey de um projeto de mérito volta como 'inteiro-teor' em vez de
 * 'parecer-DATA', não casava com a análise salva e ela era APAGADA como
 * "órfã". Por isso só os projetos de mérito sumiam (requerimentos têm
 * parecerKey estável). Agora a referência é só a CHAVE (a proposição): uma
 * análise só é órfã se a proposição não aparece em pauta nenhuma.
 *
 * Salvaguardas: aborta se as pautas não puderem ser lidas ou vierem VAZIAS
 * (nunca apaga quando não há com o que comparar), e um teto impede exclusão
 * em massa por estado inconsistente (a menos que o disparo seja manual).
 *
 * @param {boolean} verbose - se true mostra status no modal de Configurações.
 */
async function varrerAnalisesOrfas(verbose) {
  const stEl = document.getElementById('varrer-status');
  if (verbose && stEl) stEl.textContent = 'Coletando dados...';

  try {
    const [pautasRes, analisesRes, avulsasRes] = await Promise.all([
      fetch(`${FIREBASE_URL}/pautas.json`),
      // shallow=true: só as chaves do 1º nível ({ chave: true }) — é tudo o que a varredura usa. Com
      // shallow=false, cada abertura da página baixava o conteúdo de TODAS as notas da equipe.
      fetch(`${FIREBASE_URL}/analises_pauta.json?shallow=true`),
      // Notas AVULSAS (bot, /avulsa): a proposição não está em pauta nenhuma, e a nota não é órfã — o
      // registro em /analises_avulsas é a referência dela.
      fetch(`${FIREBASE_URL}/analises_avulsas.json?shallow=true`),
    ]);
    if (!avulsasRes.ok) {   // sem saber quais são avulsas, apagar seria apagar nota pedida por alguém
      if (verbose && stEl) stEl.textContent = '⚠️ Varredura abortada: registro de notas avulsas ilegível — nada foi removido.';
      return { removidas: 0, abortado: true };
    }
    const avulsas = (await avulsasRes.json()) || {};
    const pautas   = pautasRes.ok   ? (await pautasRes.json())   : null;
    const analises = analisesRes.ok ? (await analisesRes.json()) : null;
    if (!analises) {
      if (verbose && stEl) stEl.textContent = '✓ Nada para limpar.';
      return { removidas: 0 };
    }
    // Salvaguarda 1: sem pautas legíveis (rede/índice) ou banco de pautas
    // vazio → NÃO apaga nada (senão TODA análise viraria "órfã").
    const listaPautas = pautas ? Object.values(pautas).filter(p => p?.itens?.length) : [];
    if (!listaPautas.length) {
      const msg = 'Varredura abortada: nenhuma pauta legível — nada foi removido (proteção contra apagar tudo).';
      if (verbose && stEl) stEl.textContent = '⚠️ ' + msg;
      console.warn('[varredura] ' + msg);
      return { removidas: 0, abortado: true };
    }

    // Referência por CHAVE (proposição), não por parecerKey.
    const refs = new Set();
    for (const p of listaPautas) for (const it of (p.itens || [])) if (it?.chave) refs.add(it.chave);
    for (const ch of Object.keys(avulsas)) refs.add(ch);

    const chavesOrfas = Object.keys(analises).filter(ch => !refs.has(ch));

    // Salvaguarda 2: teto contra exclusão em massa. Se for apagar mais da
    // metade das análises, quase certamente é estado inconsistente — só segue
    // se o disparo for MANUAL (verbose) e explícito.
    const total = Object.keys(analises).length;
    if (!verbose && chavesOrfas.length > total * 0.5) {
      console.warn(`[varredura] abortada: apagaria ${chavesOrfas.length}/${total} análises (>50%) — provável estado inconsistente.`);
      return { removidas: 0, abortado: true };
    }

    // Apaga o nó inteiro da chave órfã (a proposição saiu de todas as pautas).
    const deletes = chavesOrfas.map(ch =>
      fetch(`${FIREBASE_URL}/analises_pauta/${encodeURIComponent(ch)}.json`, { method: 'DELETE' }).catch(() => {}));
    await Promise.all(deletes);

    if (verbose && stEl) {
      stEl.textContent = deletes.length
        ? `✓ ${deletes.length} análise(s) órfã(s) removida(s).`
        : '✓ Nenhuma análise órfã encontrada.';
    } else if (deletes.length) {
      console.log(`[varredura] removidas ${deletes.length} análise(s) de proposições fora de qualquer pauta`);
    }
    return { removidas: deletes.length };
  } catch (e) {
    if (verbose && stEl) stEl.textContent = `Erro: ${e.message}`;
    throw e;
  }
}

// ============================================================
//  SIDEBAR DE PAUTAS
// ============================================================
let _pautaParaApagar = null;

async function atualizarSidebarPautas() {
  if (niModoAtivo()) return;   // no módulo de notas individuais a barra lateral é a do acervo
  const cont = document.getElementById('sidebar-pautas');
  try {
    const res = await fetch(`${FIREBASE_URL}/pautas.json?shallow=false`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const lista = data ? Object.entries(data).map(([id, p]) => ({ id, ...p })) : [];
    lista.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));

    if (!lista.length) {
      cont.innerHTML = '<div style="padding:16px;color:var(--text-dim);font-size:12px">Nenhuma pauta salva. Carregue um PDF para começar.</div>';
      return;
    }

    const ativaId = state.pauta?.id;
    cont.innerHTML = lista.map(p => `
      <div class="an-pauta-item ${p.id === ativaId ? 'ativo' : ''}" data-pid="${escapeHtml(p.id)}">
        <div class="an-pauta-item-info">
          <!-- titulo antes de periodo: duas sessões do mesmo dia têm o MESMO
               período e apareciam com nome idêntico na lista; o título traz a
               sessão ("Pauta — 02/09/2026 · 2ª sessão deliberativa"). -->
          <div class="an-pauta-item-titulo">${escapeHtml(p.nome || p.titulo || p.periodo || p.id)}</div>
          <div class="an-pauta-item-meta">${(p.itens || []).length} itens · ${formatDataHora(p.uploadedAt)}</div>
        </div>
        <button class="an-pauta-item-apagar" data-pid="${escapeHtml(p.id)}" title="Apagar pauta">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        </button>
      </div>
    `).join('');

    cont.querySelectorAll('.an-pauta-item').forEach(el => {
      el.addEventListener('click', ev => {
        if (ev.target.closest('.an-pauta-item-apagar')) return;
        carregarPautaPorId(el.dataset.pid);
      });
    });
    cont.querySelectorAll('.an-pauta-item-apagar').forEach(btn => {
      btn.addEventListener('click', ev => {
        ev.stopPropagation();
        const p = lista.find(x => x.id === btn.dataset.pid);
        abrirModalApagarPauta(p);
      });
    });
  } catch (e) {
    cont.innerHTML = `<div style="padding:16px;color:#ff8e8e;font-size:12px">Erro ao listar: ${escapeHtml(e.message)}</div>`;
  }
}

async function carregarPautaPorId(id) {
  try {
    const res = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(id)}.json`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const pauta = await res.json();
    if (!pauta) throw new Error('Pauta não encontrada');
    state.pauta = {
      ...pauta,
      itens: (pauta.itens || []).map(it => ({
        ...it,
        relator: normalizarRelator(it.relator),
        enriquecimento: { status: 'pendente' },
        analise: null,
        analiseStatus: 'sem_analise',
      })),
    };
    pautaMarcarVista(state.pauta);
    renderizarPauta();
    document.getElementById('btn-exportar-pdf').disabled = false;
    document.getElementById('btn-exportar-docx').disabled = false;
    document.getElementById('btn-salvar-firebase').disabled = false;
    document.getElementById('btn-adicionar-item').disabled = false;
    document.getElementById('btn-gerar-todas').disabled = false;
    document.getElementById('btn-verificar-atualizacoes').disabled = false;
    document.getElementById('btn-prop-partido').disabled = false;
    document.getElementById('btn-resumo-sessao').disabled = false;
    document.getElementById('btn-apelidos').disabled = false;
    document.getElementById('btn-recategorizar').disabled = false;
    state.ultimoSave = state.pauta.uploadedAt || new Date().toISOString();
    state.dirty = false;
    atualizarStatusSync('ok');
    atualizarSidebarPautas();
    for (const it of state.pauta.itens) {
      fbCarregarAnalise(it).then(a => {
        // Chegada tardia (retry/rede lenta) com o item já em edição: não
        // sobrescrever a nota em curso nem re-renderizar (fecharia o editor).
        if (a && !_autosaveState.has(it.chave)) { it.analise = a; it.analiseStatus = 'ok'; renderAnaliseCard(it); completarApelidoFaltante(it); }
      }).catch(() => {});
      // Parecer de Especialista salvo nesta pauta: só a meta (poucos bytes) desce
      // agora; o documento inteiro desce ao clicar em "Abrir parecer".
      carregarMetaParecer(it);
    }
    enriquecerItens();
  } catch (e) {
    mostrarToast('Erro ao carregar pauta: ' + e.message, 'erro');
  }
}

function abrirModalApagarPauta(p) {
  _pautaParaApagar = p;
  document.getElementById('apagar-pauta-nome').textContent =
    `"${p.nome || p.periodo || p.titulo || p.id}" (${(p.itens || []).length} itens)`;
  document.getElementById('modal-apagar-pauta').style.display = 'flex';
}

async function confirmarApagarPauta() {
  if (!_pautaParaApagar) return;
  const id = _pautaParaApagar.id;
  const itens = _pautaParaApagar.itens || [];
  document.getElementById('modal-apagar-pauta').style.display = 'none';
  try {
    // 1. Apaga as análises dos itens desta pauta — mas SÓ das proposições que
    //    não aparecem em NENHUMA outra pauta. Antes apagava por
    //    /analises_pauta/{chave}/{parecerKey}, o que derrubava a análise
    //    compartilhada quando a mesma proposição estava em outra pauta (a
    //    parecerKey é a mesma). Agora consultamos as demais pautas primeiro.
    let outrasChaves = null;   // null = não foi possível ler → preserva tudo
    try {
      const resAll = await fetch(`${FIREBASE_URL}/pautas.json?shallow=false`);
      if (resAll.ok) {
        const todas = await resAll.json();
        outrasChaves = new Set();
        for (const [pid, p] of Object.entries(todas || {})) {
          if (pid === id) continue;                       // ignora a que será apagada
          for (const it of (p?.itens || [])) if (it?.chave) outrasChaves.add(it.chave);
        }
      }
    } catch (_) { /* outrasChaves fica null → não apaga nenhuma análise */ }

    // Só apaga se conseguimos confirmar as outras pautas (outrasChaves != null)
    // e a proposição não está em nenhuma delas.
    const deletes = outrasChaves
      ? itens
          .filter(it => it.chave && !outrasChaves.has(it.chave))
          .map(it => fetch(`${FIREBASE_URL}/analises_pauta/${encodeURIComponent(it.chave)}.json`, { method: 'DELETE' }).catch(() => {}))
      : [];
    await Promise.all(deletes);

    // 2. Apaga a pauta em si
    const res = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(id)}.json`, { method: 'DELETE' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (state.pauta?.id === id) {
      state.pauta = null;
      document.getElementById('lista-itens').innerHTML = '<div class="an-empty"><p>Pauta removida. Selecione outra ou carregue um novo PDF.</p></div>';
      document.getElementById('pauta-titulo').textContent = 'Nenhuma pauta carregada';
      document.getElementById('btn-renomear-pauta').style.display = 'none';
      document.getElementById('pauta-meta').textContent   = 'Selecione uma pauta no menu ou carregue um novo PDF';
      document.getElementById('btn-exportar-pdf').disabled    = true;
      document.getElementById('btn-exportar-docx').disabled   = true;
      document.getElementById('btn-salvar-firebase').disabled = true;
      document.getElementById('btn-adicionar-item').disabled  = true;
    }
    _pautaParaApagar = null;
    await atualizarSidebarPautas();
    mostrarToast('✓ Pauta apagada do Firebase', 'sucesso');
  } catch (e) {
    mostrarToast('Erro ao apagar: ' + e.message, 'erro');
  }
}

// ============================================================
//  FIREBASE — PAUTA + ANÁLISES
// ============================================================
let _pautaSaveEmVoo = null;  // PUT em andamento — serializa gravações concorrentes

// ITEM INCLUÍDO POR FORA (varredura de 26/11/2026). A pauta é gravada INTEIRA, a partir do que está na memória
// de quem salva. Um item posto no Firebase por outro caminho — o "Usar em pauta" das notas individuais, ou um
// colega com a mesma pauta aberta — sumia na primeira gravação de quem a tinha aberta desde antes. Agora, antes
// de gravar, o navegador confere o que há no Firebase: item que ele NUNCA viu nesta pauta é de fora e entra na
// gravação (e na tela). Item que ele já viu e que não está mais na memória foi removido aqui — continua removido.
const _pautaChavesVistas = new Map();   // id da pauta → Set das chaves que este navegador já viu nela no Firebase
const _pautaItensDeFora = new Map();    // id da pauta → itens de fora que ainda não entraram na tela (há nota em edição)
function pautaMarcarVista(pauta, extras = []) {
  if (!pauta || !pauta.id) return;
  _pautaChavesVistas.set(pauta.id, new Set([...(pauta.itens || []), ...extras].map(i => i && i.chave).filter(Boolean)));
}
/**
 * Devolve os itens de fora que precisam ir na gravação e ainda NÃO estão em `pauta.itens`. Com a tela livre
 * (nenhuma nota em edição), eles entram na pauta aberta — e a lista devolvida vem vazia, porque já estão nela.
 * Sem conseguir ler o Firebase, devolve só os que já tinham sido vistos e aguardavam a tela.
 */
async function itensIncluidosPorFora(pauta) {
  const vistas = _pautaChavesVistas.get(pauta.id);
  if (!vistas) return [];   // pauta que este navegador ainda não gravou nem abriu do Firebase: nada a conferir
  const pend = _pautaItensDeFora.get(pauta.id) || [];
  try {
    const r = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(pauta.id)}/itens.json`);
    const remoto = r.ok ? await r.json() : null;
    const lista = Array.isArray(remoto) ? remoto : Object.values(remoto || {});
    const locais = new Set((pauta.itens || []).map(i => i.chave));
    for (const i of lista) {
      if (!i || !i.chave || vistas.has(i.chave) || locais.has(i.chave)) continue;
      vistas.add(i.chave); pend.push(i);
    }
  } catch (_) { /* sem leitura: segue com o que já se sabia */ }
  if (!pend.length) return [];
  const fica = pend.filter(i => !(pauta.itens || []).some(l => l.chave === i.chave));
  if (pauta === state.pauta && _autosaveState.size === 0) {
    const novos = fica.map(i => ({ ...i, relator: normalizarRelator(i.relator), enriquecimento: { status: 'pendente' }, analise: null, analiseStatus: 'sem_analise' }));
    pauta.itens.push(...novos);
    _pautaItensDeFora.delete(pauta.id);
    if (novos.length) {
      renderizarPauta();
      for (const it of novos) {
        enriquecerItem(it).catch(() => {});
        fbCarregarAnalise(it).then(a => { if (a && !it.analise) { it.analise = a; it.analiseStatus = 'ok'; renderAnaliseCard(it); } }).catch(() => {});
      }
      mostrarToast(`${novos.length === 1 ? 'Um item foi incluído' : `${novos.length} itens foram incluídos`} nesta pauta por outra pessoa (ou pelas notas individuais): ${novos.map(it => `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`).join(', ')}.`, 'info');
    }
    return [];
  }
  // Há nota em edição: redesenhar a lista agora fecharia o editor. O item vai na gravação e entra na tela na
  // próxima gravação com a tela livre (ou ao recarregar a pauta).
  _pautaItensDeFora.set(pauta.id, fica);
  return fica;
}
let _dirtySeq = 0;           // incrementado a cada edição; detecta edição durante o PUT

async function fbSalvarPauta(pauta) {
  // A "pauta" de uma nota avulsa (bot, /avulsa) existe só na memória do worker: gravá-la criaria na lista
  // da equipe uma pauta de um item que ninguém importou.
  if (pauta?.origem === 'avulsa') return;
  // Serializa: se já há um PUT em voo (autosave × chamada direta), espera-o
  // terminar antes de gravar — evita dois PUTs do documento inteiro se cruzando.
  while (_pautaSaveEmVoo) {
    try { await _pautaSaveEmVoo; } catch (_) { /* o erro pertence à outra chamada */ }
  }
  _pautaSaveEmVoo = _fbSalvarPautaExec(pauta);
  try {
    await _pautaSaveEmVoo;
  } finally {
    _pautaSaveEmVoo = null;
  }
}

async function _fbSalvarPautaExec(pauta) {
  const dirtyAntes = _dirtySeq;   // edições até aqui entram neste PUT
  state.salvando = true;
  atualizarStatusSync('salvando');
  // Atualiza sidebar após salvamento (concorrente, não bloqueia)
  setTimeout(atualizarSidebarPautas, 300);
  let res;
  // Itens postos nesta pauta por outro caminho desde que ela foi aberta aqui: vão junto, para não sumirem.
  const deFora = await itensIncluidosPorFora(pauta).catch(() => []);
  try {
    // Salva sem o PDF binário inflando demais — guarda em campo separado.
    res = await fetch(`${FIREBASE_URL}/pautas/${pauta.id}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...pauta,
        // Itens enxutos para Firebase (sem campos transientes)
        itens: pauta.itens.map(it => ({
          ordem: it.ordem, tipoCategoria: it.tipoCategoria,
          sigla: it.sigla, numero: it.numero, ano: it.ano,
          ementa: it.ementa, autorTexto: it.autorTexto,
          apensadosTexto: it.apensadosTexto, relator: it.relator,
          temUrgencia: it.temUrgencia, urgenciaCondicional: it.urgenciaCondicional || null,
          projetoUrgenciado: it.projetoUrgenciado || null,
          vinculo: it.vinculo || null,
          origemIA: it.origemIA || null,
          // Aguardando registro na Câmara (com o que o Senado informou) e detalhes digitados à mão.
          provisorio: it.provisorio || null,
          detalhesManuais: it.detalhesManuais || null,
          // Vindos das notas individuais ("Usar em pauta"): matéria do Senado e texto sem número.
          fonteSenado: it.fonteSenado || null,
          textoProprio: it.textoProprio || null,
          // Digitados no card: sem eles aqui, o responsável e o apelido preenchidos ANTES de a nota
          // existir sumiam ao recarregar, com o indicador dizendo "Sincronizado" (revisão de 11/11/2026).
          // O apelido só vai quando foi digitado: o de reserva (da ementa) é cache da sessão, e gravado
          // impediria a IA de gerar o definitivo depois.
          analista: it.analista || null,
          apelido: it.apelidoManual ? (it.apelido || null) : null,
          apelidoManual: it.apelidoManual || null,
          chave: it.chave,
        })).concat(deFora),
      }),
    });
  } catch (e) {
    state.salvando = false;
    atualizarStatusSync('offline');
    throw e;
  }
  state.salvando = false;
  if (!res.ok) {
    atualizarStatusSync('offline');
    throw new Error(`Firebase HTTP ${res.status}`);
  }
  pautaMarcarVista(pauta, deFora);   // o Firebase agora tem exatamente isto
  // Só marca como limpo se NÃO houve edição durante o PUT — senão a mudança
  // ficaria "salva" sem ter sido, até (se) outra edição disparar novo save.
  if (_dirtySeq === dirtyAntes) state.dirty = false;
  state.ultimoSave = new Date().toISOString();
  state.historico.indice = null;   // invalida o cache da busca no histórico
  atualizarStatusSync(state.dirty ? 'pendente' : 'ok');
  // A pauta gravada já aparece como sessão no módulo de Destaques. Falha aqui não é falha da pauta.
  try { await sincronizarSessaoDestaques(pauta); } catch (e) { console.warn('Destaques: sessão da pauta não sincronizada:', e.message); }
}

// ============================================================
//  SESSÃO NO MÓDULO DE DESTAQUES (03/12/2026)
// ============================================================
// Pedido da Liderança: pauta criada no Plenário (pela extensão ou pelo bot, que usa este mesmo código) já nasce
// como sessão no módulo de Destaques, sem ninguém precisar abrir o módulo e importar a pauta à mão.
//   - uma sessão por pauta, com id fixo ("pauta-" + id da pauta): pauta de outro dia, com outro nome, é outra sessão;
//   - pauta que muda depois: só os itens novos são ACRESCENTADOS à sessão; nada é removido nem regravado (os
//     destaques lançados pela equipe ficam como estão);
//   - nota avulsa e nota individual não são pauta de Plenário e ficam de fora.
const _destaquesSinc = new Map();   // id da pauta → itens já levados à sessão (não reconsulta a cada autosave)

/**
 * Título da sessão de Destaques (17/12/2026): o título da pauta sem o "Pauta —" ("Sessão — 17/12/2026 · 2ª sessão
 * deliberativa (extraordinária)"). Antes era o período ("Sessão — 17/12/2026"), igual para as duas sessões do dia.
 */
function tituloSessaoDestaques(pauta) {
  const t = String(pauta?.titulo || '').replace(/^\s*Pauta\s*[—–-]\s*/i, '').trim();
  return `Sessão — ${t || pauta?.nome || pauta?.periodo || pauta?.id}`;
}

/** Os itens da pauta na forma em que o módulo de Destaques guarda as proposições (a mesma de "importar pauta do Plenário"). */
function destaquesPropsDaPauta(pauta) {
  return ((pauta && pauta.itens) || [])
    .filter(it => it && it.sigla && it.numero != null && it.ano != null)
    .map(it => ({
      sigla: it.sigla,
      numero: /^\d+$/.test(String(it.numero)) ? parseInt(it.numero, 10) : it.numero,
      ano: parseInt(it.ano, 10),
      chave: it.chave || `${it.sigla} ${it.numero}/${it.ano}`,
      tipoCategoria: it.tipoCategoria || null,
      ementaPauta: it.ementa || null,
      projetoUrgenciado: it.projetoUrgenciado || null,
      idCamara: null, ementa: null, autor: null, statusDesc: null, destaques: [], ultimaSync: null,
    }));
}

/**
 * Cria a sessão de Destaques da pauta ou acrescenta a ela os itens novos. Devolve null (nada a fazer),
 * { criada: true, itens } ou { criada: false, acrescentados }. Lança se o Firebase não responder.
 */
async function sincronizarSessaoDestaques(pauta) {
  if (!pauta || !pauta.id || pauta.origem === 'avulsa' || pauta.notaIndividual) return null;
  const props = destaquesPropsDaPauta(pauta);
  if (!props.length) return null;
  const norm = c => String(c || '').toUpperCase().replace(/[\s/]+/g, '-');
  const assinatura = props.map(p => norm(p.chave)).join('|');
  if (_destaquesSinc.get(pauta.id) === assinatura) return null;

  const id = `pauta-${pauta.id}`, base = `${FIREBASE_URL}/sessoes/${encodeURIComponent(id)}`;
  const gravar = async (url, corpo) => {
    const r = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
    if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
  };
  const rs = await fetch(`${base}.json?shallow=true`);
  if (!rs.ok) throw new Error(`Firebase HTTP ${rs.status}`);
  let resultado;
  if (!(await rs.json())) {
    // A data é a da sessão, quando a pauta a traz: é por ela que o bot acha a sessão do dia na hora do destaque.
    const dia = String(pauta.sessaoOficial?.data || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0]
      || (String(pauta.id).match(/^(\d{2})-(\d{2})-(\d{4})/) || []).slice(1).reverse().join('-');
    await gravar(`${base}.json`, {
      id, pautaId: pauta.id, titulo: tituloSessaoDestaques(pauta), criadaEm: new Date().toISOString(),
      data: dia ? `${dia}T12:00:00.000Z` : new Date().toISOString(), proposicoes: props,
    });
    resultado = { criada: true, itens: props.length };
  } else {
    const rp = await fetch(`${base}/proposicoes.json`);
    if (!rp.ok) throw new Error(`Firebase HTTP ${rp.status}`);
    const remotas = (await rp.json()) || [];
    const entradas = Array.isArray(remotas) ? remotas.map((v, i) => [String(i), v]) : Object.entries(remotas);
    const jaTem = new Set(entradas.map(([, p]) => norm(p && p.chave)));
    const posicoes = entradas.map(([k]) => Number(k)).filter(Number.isInteger);
    let prox = posicoes.length ? Math.max(...posicoes) + 1 : 0;
    const novos = props.filter(p => !jaTem.has(norm(p.chave)));
    for (const p of novos) await gravar(`${base}/proposicoes/${prox++}.json`, p);
    if (novos.length) await gravar(`${base}/atualizadaEm.json`, new Date().toISOString());
    resultado = { criada: false, acrescentados: novos.length };
  }
  _destaquesSinc.set(pauta.id, assinatura);
  return resultado;
}

function marcarSujo() {
  state.dirty = true;
  _dirtySeq++;
  atualizarStatusSync('pendente');
}

function atualizarStatusSync(estado) {
  const bar = document.getElementById('an-sync');
  const txt = bar?.querySelector('.an-sync-texto');
  if (!bar || !txt) return;
  if (!state.pauta) { bar.style.display = 'none'; return; }
  bar.style.display = 'inline-flex';
  bar.className = 'an-sync ' + estado;
  if (estado === 'ok') {
    const hh = new Date(state.ultimoSave || Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    txt.textContent = `Sincronizado às ${hh}`;
  } else if (estado === 'salvando') {
    txt.textContent = 'Sincronizando…';
  } else if (estado === 'offline') {
    txt.textContent = 'Offline — alterações em memória';
  } else if (estado === 'pendente') {
    txt.textContent = 'Alterações pendentes…';
  } else {
    txt.textContent = '';
  }
}

function iniciarAutoSave() {
  pararAutoSave();
  state.syncTimer = setInterval(autoSaveTick, AUTO_SAVE_INTERVAL_MS);
}
function pararAutoSave() {
  if (state.syncTimer) { clearInterval(state.syncTimer); state.syncTimer = null; }
}
async function autoSaveTick() {
  if (!state.pauta || !state.dirty || state.salvando) return;
  try {
    await fbSalvarPauta(state.pauta);
  } catch (e) {
    console.warn('Auto-save falhou:', e.message);
  }
}

async function carregarUltimaPauta() {
  try {
    // orderBy exige índice .indexOn:"uploadedAt" nas regras do RTDB; sem ele o
    // Firebase devolve 400 e a auto-carga falhava em silêncio. Fallback: baixa
    // tudo e ordena no cliente (mesma estratégia da barra lateral, que funciona
    // sem índice) — assim o painel sempre abre a pauta mais recente.
    let data = null;
    try {
      const res = await fetch(`${FIREBASE_URL}/pautas.json?orderBy="uploadedAt"&limitToLast=1`);
      if (res.ok) data = await res.json();
    } catch (_) { /* cai no fallback abaixo */ }
    let pauta = data ? Object.values(data)[0] : null;
    if (!pauta?.itens?.length) {
      const resAll = await fetch(`${FIREBASE_URL}/pautas.json?shallow=false`);
      if (!resAll.ok) return;
      const todas = await resAll.json();
      const lista = todas ? Object.values(todas).filter(p => p?.itens?.length) : [];
      lista.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
      pauta = lista[0] || null;
    }
    if (!pauta?.itens?.length) return;

    state.pauta = {
      ...pauta,
      itens: pauta.itens.map(it => ({
        ...it,
        relator: normalizarRelator(it.relator),
        enriquecimento: { status: 'pendente' },
        analise: null,
        analiseStatus: 'sem_analise',
      })),
    };
    pautaMarcarVista(state.pauta);
    renderizarPauta();
    document.getElementById('btn-exportar-pdf').disabled = false;
    document.getElementById('btn-exportar-docx').disabled = false;
    document.getElementById('btn-salvar-firebase').disabled = false;
    document.getElementById('btn-adicionar-item').disabled = false;
    document.getElementById('btn-gerar-todas').disabled = false;
    document.getElementById('btn-verificar-atualizacoes').disabled = false;
    document.getElementById('btn-prop-partido').disabled = false;
    document.getElementById('btn-resumo-sessao').disabled = false;
    document.getElementById('btn-apelidos').disabled = false;
    document.getElementById('btn-recategorizar').disabled = false;
    state.ultimoSave = state.pauta.uploadedAt || new Date().toISOString();
    state.dirty = false;
    atualizarStatusSync('ok');

    // Carrega análises existentes em paralelo
    for (const it of state.pauta.itens) {
      fbCarregarAnalise(it).then(a => {
        // Chegada tardia com o item já em edição: não sobrescrever a nota em
        // curso nem re-renderizar (fecharia o editor aberto).
        if (a && !_autosaveState.has(it.chave)) {
          it.analise = a;
          it.analiseStatus = 'ok';
          renderAnaliseCard(it);
          completarApelidoFaltante(it);
        }
      }).catch(() => {});
      // A NTA salva (só a meta): sem isto, a pauta aberta sozinha ao entrar ficava sem o botão "Abrir NTA"
      // até alguém clicar nela na lista de pautas.
      carregarMetaParecer(it);
    }

    enriquecerItens();
  } catch (e) {
    console.warn('Falha ao carregar última pauta:', e.message);
  }
}

function caminhoAnalise(it) {
  // Não usa idProposicao (pode ainda não ter sido resolvido); usa chave estável.
  return `${FIREBASE_URL}/analises_pauta/${encodeURIComponent(it.chave)}/${encodeURIComponent(parecerKey(it))}.json`;
}

async function fbCarregarAnalise(it) {
  const res = await fetch(caminhoAnalise(it));
  if (!res.ok) return null;
  return await res.json();
}

async function fbSalvarAnalise(it) {
  const res = await fetch(caminhoAnalise(it), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(it.analise),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  // Atualiza o indicador também para salvamentos de análise individual,
  // já que o usuário enxerga isso como um "save" do painel.
  state.ultimoSave = new Date().toISOString();
  atualizarStatusSync('ok');
}

// ============================================================
//  FIREBASE — BIBLIOTECA DE PROMPTS (compartilhada pela equipe)
// ============================================================
async function fbCarregarPrompts() {
  const res = await fetch(`${FIREBASE_URL}/prompts_analise.json`);
  if (!res.ok) return [];
  const data = await res.json();
  if (!data) return [];
  return Object.entries(data)
    .map(([id, p]) => ({ ...p, id }))
    .sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
}

async function fbSalvarPrompt(p) {
  const id = p.id || ('p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
  const corpo = {
    nome:         p.nome,
    texto:        p.texto,
    criadoPor:    p.criadoPor || state.config?.nomeUsuario || 'equipe',
    criadoEm:     p.criadoEm || new Date().toISOString(),
    atualizadoEm: new Date().toISOString(),
  };
  const res = await fetch(`${FIREBASE_URL}/prompts_analise/${encodeURIComponent(id)}.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
  return { ...corpo, id };
}

async function fbApagarPrompt(id) {
  const res = await fetch(`${FIREBASE_URL}/prompts_analise/${encodeURIComponent(id)}.json`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

async function fbCarregarPromptPadrao() {
  const res = await fetch(`${FIREBASE_URL}/prompts_analise_padrao.json`);
  if (!res.ok) return null;
  return await res.json(); // string com o id, ou null
}

async function fbSalvarPromptPadrao(id) {
  const res = await fetch(`${FIREBASE_URL}/prompts_analise_padrao.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(id || null),
  });
  if (!res.ok) throw new Error(`Firebase HTTP ${res.status}`);
}

// Carrega a biblioteca + o prompt-padrão (ambos compartilhados) para o estado.
async function carregarBibliotecaPrompts() {
  const [lista, padraoId] = await Promise.all([fbCarregarPrompts(), fbCarregarPromptPadrao()]);
  state.promptsBiblioteca = lista;
  state.promptPadraoId    = padraoId || null;
}

// Texto/nome do prompt-padrão atual (ou vazio se não houver).
function instrucoesPromptPadrao() {
  const id = state.promptPadraoId;
  if (!id) return { texto: '', nome: '' };
  const p = (state.promptsBiblioteca || []).find(x => x.id === id);
  return p ? { texto: p.texto || '', nome: p.nome || '' } : { texto: '', nome: '' };
}

// ============================================================
//  EXPORTAR PDF (via window.print da própria página)
// ============================================================

// ---------- Título "o que será votado" + apelido (para índice e cabeçalhos) ----------

// Normaliza referências legislativas para a forma curta usada no índice/títulos
// do PDF (NÃO altera o corpo das análises). Ex.:
//  "Projeto de Lei nº 3.801 de 2024" → "PL 3801/2024"
//  "Lei nº 7.405, de 12 de novembro de 1985" → "Lei 7405/1985"
function normalizarReferencias(texto) {
  if (!texto) return texto || '';
  let t = texto;
  t = t.replace(/Projeto de Lei\s+Complementar\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(\d{4})/gi, (m, n, a) => `PLP ${n.replace(/\./g, '')}/${a}`);
  t = t.replace(/Projeto de Lei\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(\d{4})/gi, (m, n, a) => `PL ${n.replace(/\./g, '')}/${a}`);
  t = t.replace(/\bLei\s+Complementar\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(?:\d{1,2}[ºo]?\s+de\s+\w+\s+de\s+)?(\d{4})/gi, (m, n, a) => `Lei Complementar ${n.replace(/\./g, '')}/${a}`);
  t = t.replace(/\bLei\s+n?[º°o.\s]*([\d.]+)[,\s]+de\s+(?:\d{1,2}[ºo]?\s+de\s+\w+\s+de\s+)?(\d{4})/gi, (m, n, a) => `Lei ${n.replace(/\./g, '')}/${a}`);
  return t;
}

function removerSecao(md, tituloRegex) {
  if (!md) return md || '';
  return md.replace(new RegExp('(?:^|\\n)\\s*##\\s*' + tituloRegex + '[^\\n]*\\n[\\s\\S]*?(?=\\n##\\s|$)', 'i'), '').trim();
}

// Markdown da nota pronto para exibição: na Redação Final, retira a seção
// "Pontos de atenção para o Podemos" (descontinuada nesse tipo).
function notaMd(it) {
  let md = it.analise?.markdown || '';
  if (it.tipoCategoria === 'redacao_final') md = removerSecao(md, 'Pontos\\s+de\\s+aten[çc][ãa]o');
  return md;
}

// Relatoria do Podemos em Plenário (o relator do item é deputado(a) do partido).
function relatoriaPodemos(it) {
  return /\bPODE\b/i.test(it.relator?.partido || '');
}

// ---------- Autoria e relatoria do Podemos no título dos apelidos (14/12/2026; pedido da Liderança) ----------
// "▪️ *PL 5389/2019, DE AUTORIA DO DEP. MARRECA FILHO* (apelido)": autoria = 1º signatário (ou signatário único)
// do Podemos — coautoria e autoria em apensado ficam de fora; relatoria = relator do Podemos em Plenário. Com os
// dois, "…, DE AUTORIA DO DEP. X E RELATADO PELO DEP. Y". O gênero ("DA DEP.", "PELA DEP.") vem do cadastro da
// Câmara: as deputadas do Podemos (siglaSexo=F), lidas uma vez por sessão do painel.
const _chaveNomeDep = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^(dep(utad[oa])?\.?\s+)/i, '').replace(/[^a-z0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
async function carregarGeneroPodemos() {
  if (state.generoPodemos) return state.generoPodemos;
  try {
    const [todos, fem] = await Promise.all([
      fetchJson(`${API_BASE}/deputados?siglaPartido=PODE&itens=100`),
      fetchJson(`${API_BASE}/deputados?siglaPartido=PODE&siglaSexo=F&itens=100`),
    ]);
    const idsF = new Set((fem.dados || []).map(d => String(d.id)));
    const porNome = new Map((todos.dados || []).map(d => [_chaveNomeDep(d.nome), String(d.id)]));
    state.generoPodemos = { idsF, porNome };
  } catch (e) {
    console.warn('Gênero das deputadas do Podemos não consultado (vai "DO DEP."):', e.message);
    return { idsF: new Set(), porNome: new Map() };   // não cacheia a falha
  }
  return state.generoPodemos;
}
function _ehDeputada(gen, { id, nome }) {
  if (!gen) return false;
  const k = id ? String(id) : gen.porNome.get(_chaveNomeDep(nome));
  return !!(k && gen.idsF.has(k));
}
// O 1º signatário do Podemos (ordemAssinatura 1). Sem a ordem na API (dados antigos), vale o autor do Podemos só
// quando ele é o único autor da proposição.
function autorPrincipalPodemos(it) {
  const aut = it.enriquecimento?.autores || [];
  const temOrdem = aut.some(a => Number.isFinite(Number(a.ordem)));
  return temOrdem ? aut.find(a => a.isPodemos && Number(a.ordem) === 1) || null
    : (aut.length === 1 && aut[0].isPodemos ? aut[0] : null);
}
function condicaoPodemosNoTitulo(it, gen = state.generoPodemos) {
  const maiusc = n => String(n || '').trim().toLocaleUpperCase('pt-BR');
  const partes = [];
  const a = autorPrincipalPodemos(it);
  if (a && a.nome) partes.push(`DE AUTORIA ${_ehDeputada(gen, { id: a.idDeputado, nome: a.nome }) ? 'DA' : 'DO'} DEP. ${maiusc(a.nome)}`);
  if (relatoriaPodemos(it) && it.relator?.nome) partes.push(`RELATADO ${_ehDeputada(gen, { nome: it.relator.nome }) ? 'PELA' : 'PELO'} DEP. ${maiusc(it.relator.nome)}`);
  return partes.length ? `, ${partes.join(' E ')}` : '';
}

// Requerimento de urgência com o projeto identificado (o recurso, REC, tem regra própria: apurarRecurso).
function ehUrgenciaComProjeto(it) {
  return !!(it && it.tipoCategoria === 'requerimento' && it.sigla !== 'REC' && it.projetoUrgenciado && it.projetoUrgenciado.sigla && it.projetoUrgenciado.sigla !== 'REQ');
}
// O requerimento "visto como" o projeto que ele urgencia: mesma sigla, número e ano do projeto, categoria de
// projeto e o MESMO objeto de enriquecimento (o que se apura nele fica no requerimento). Aprovada a urgência,
// vota-se o projeto no texto do parecer de Plenário, do substitutivo adotado ou das emendas do Senado; a nota do
// requerimento lia só o inteiro teor do projeto original (pedido da equipe, 23/11/2026).
function itemComoProjeto(it) {
  const a = it.projetoUrgenciado;
  return { ...it, sigla: a.sigla, numero: a.numero, ano: a.ano, tipoCategoria: 'projeto', enriquecimento: it.enriquecimento || (it.enriquecimento = {}) };
}

// Proposição "alvo" do item (para requerimento, é o projeto cuja urgência se pede).
function _alvoItem(it) {
  return (it.tipoCategoria === 'requerimento' && it.projetoUrgenciado) ? it.projetoUrgenciado : it;
}

// ---------- Retorno do Senado no título ----------
// Projeto que voltou do Senado com emenda(s) ou substitutivo: o que o Plenário vota é a matéria do Senado, não o
// projeto — o título diz "Emenda do Senado Federal ao PL 6461/2019" (pedido da equipe, 15/12/2026). A pauta da
// API não marca esse caso (o item vem só como "PL 6461/2019"); a fonte é a tramitação: depois da última ida ao
// Senado, o ofício "o Senado Federal aprovou, em revisão e com emenda(s) | nos termos do substitutivo" ou a
// "Apresentação de EMS". Matéria que já foi à sanção depois disso não conta.
function retornoSenadoDeTramitacoes(trs) {
  const lista = [...(trs || [])].sort((a, b) => (a.sequencia ?? 0) - (b.sequencia ?? 0));
  const txt = t => `${t.descricaoTramitacao || ''} ${t.despacho || ''}`.replace(/\s+/g, ' ');
  let ida = -1;
  lista.forEach((t, i) => { if (/vai ao Senado Federal|Remessa ao Senado Federal/i.test(txt(t))) ida = i; });
  let ret = null;
  for (const t of lista.slice(ida + 1)) {
    const s = txt(t);
    if (/(remessa|vai)\s+à\s+sanção|transformad[oa]\s+n[oa]\s+(lei|norma)/i.test(s)) { ret = null; continue; }
    // "aprovou, com emenda,o Projeto de Lei de Conversão" (MPV 1393/2026): o espaço antes do "o" pode faltar
    const of = s.match(/Senado Federal aprovou,?\s*(.{0,120}?),?\s*o\s+Projeto/i);
    if (of) {
      const termos = of[1];
      const especie = /substitutivo/i.test(termos) ? 'Substitutivo do Senado Federal'
        : /emendas\b/i.test(termos) ? 'Emendas do Senado Federal'
        : /emenda\b/i.test(termos) ? 'Emenda do Senado Federal' : null;
      if (especie) { ret = { especie, data: String(t.dataHora || '').slice(0, 10) }; continue; }
    }
    if (!ret && /Apresentação d[ae]\s+(a\s+)?(EMS\b|Emenda\/Substitutivo do Senado)|Recebido o Autógrafo da EMS\b/i.test(s)) {
      ret = { especie: 'Emendas do Senado Federal', data: String(t.dataHora || '').slice(0, 10) };
    }
  }
  return ret;
}

// Itens de projeto que podem ter voltado do Senado (a PEC segue rito próprio). A MPV volta quando o Senado emenda o
// PLV (17/12/2026: MPV 1393/2026).
function _podeTerRetornoSenado(it) {
  return it && it.tipoCategoria === 'projeto' && !it.textoProprio && it.sigla !== 'PEC';
}

// Apura (uma vez por item; a falha não fica em cache) o retorno do Senado dos projetos da lista. Roda antes de
// montar qualquer mensagem ou exportação (chamada por prepararApelidos), inclusive nos itens ainda sem nota.
async function prepararRetornoSenado(itens) {
  const pend = (itens || []).filter(it => _podeTerRetornoSenado(it) && it.enriquecimento?.idProposicao && it.enriquecimento.retornoSenado === undefined);
  await Promise.all(pend.map(async it => {
    try {
      const trs = (await fetchJsonCamara(`${API_BASE}/proposicoes/${it.enriquecimento.idProposicao}/tramitacoes`)).dados || [];
      it.enriquecimento.retornoSenado = retornoSenadoDeTramitacoes(trs);
    } catch (e) { console.warn(`Retorno do Senado não apurado para ${it.chave}:`, e.message); }
  }));
}

// "Emenda do Senado Federal" / "Emendas …" / "Substitutivo …" quando o item é a votação da matéria do Senado.
// Sem a tramitação apurada, a EMS achada ao gerar a nota (página de emendas) também vale.
function especieRetornoSenado(it) {
  if (!_podeTerRetornoSenado(it)) return null;
  const enr = it.enriquecimento || {};
  if (enr.retornoSenado) return enr.retornoSenado.especie;
  if (enr.retornoSenado === undefined && enr.emendasSenado?.ems) return 'Emendas do Senado Federal';
  if (enr.retornoSenado === undefined && enr.mpv?.ems) return enr.mpv.ems.especie || 'Emendas do Senado Federal';
  return null;
}

// "PL 6461/2019" ou, no retorno do Senado, "Emenda do Senado Federal ao PL 6461/2019".
function rotuloProjetoVotado(it) {
  const base = `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`;
  const esp = especieRetornoSenado(it);
  return esp ? `${esp} ${ehMPV(it) ? 'à' : 'ao'} ${base}` : base;   // à MPV, ao PL
}

// "O que será votado" — sem apelido.
function tituloVotacao(it) {
  if (it.tipoCategoria === 'requerimento') {
    const a = it.projetoUrgenciado;
    if (it.sigla === 'REC') return `Recurso ${it.numero}/${it.ano}` + (a ? ` (${tipoLabel(a.sigla)} ${a.numero}/${a.ano})` : '');
    return a ? `Urgência ao ${tipoLabel(a.sigla)} ${a.numero}/${a.ano}` : 'Requerimento de urgência';
  }
  if (it.tipoCategoria === 'redacao_final') return `Redação Final do ${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`;
  return rotuloProjetoVotado(it);
}

// Título completo: "o que será votado (apelido)". O apelido vem da geração da
// nota (salvo em it.analise.apelido) ou do cache de sessão (it.apelido).
function tituloComApelido(it) {
  const ap = (it.apelido || it.analise?.apelido || '').trim();
  return tituloVotacao(it) + (ap ? ` (${ap})` : '');
}

// Sufixo de autoria para o índice do PDF — "A" quando a matéria é de autoria de
// deputado(a) do Podemos e "AP" quando há apensado de autoria Podemos. Ambos
// podem aparecer: "PL 1234/2056 (apelido) — A, AP".
function sufixoAutoriaIndice(it) {
  const enr = it.enriquecimento || {};
  const tags = [];
  if (enr.autoriaPodemos) tags.push(enr.autoriaPrincipalPodemos === false ? 'CA' : 'A');
  if ((enr.apensadosPodemos || []).length) tags.push('AP');
  if (relatoriaPodemos(it)) tags.push('R');
  return tags.length ? ' — ' + tags.join(', ') : '';
}

// Rótulo do vínculo de autoria do Podemos com o projeto: distingue autor
// principal (1º signatário/proponente) de coautor. Retorna null se não houver.
// Dados antigos sem 'autoriaPrincipalPodemos' contam como autor (compat.).
function rotuloAutoriaPodemos(it) {
  const enr = it.enriquecimento || {};
  if (!enr.autoriaPodemos) return null;
  return enr.autoriaPrincipalPodemos === false ? 'Coautoria' : 'Autoria';
}

// Realça (negrito + sublinhado) o nome do(s) deputado(s) do Podemos na linha de
// autoria da nota. Retorna HTML já escapado. Quando não há texto de autoria da
// pauta, monta a linha a partir dos autores trazidos pela API.
function htmlAutorRealcado(it) {
  const enr = it.enriquecimento || {};
  let base = (it.autorTexto || '').trim();
  if (!base && (enr.autores || []).length) {
    base = enr.autores.map(a => a.nome).filter(Boolean).join(', ');
  }
  let html = escapeHtml(base);
  const podeNomes = (enr.autores || []).filter(a => a.isPodemos && a.nome).map(a => a.nome);
  for (const nome of podeNomes) {
    const nEsc = escapeHtml(nome).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp('(' + nEsc + ')', 'i'), '<u><strong>$1</strong></u>');
  }
  return html;
}

// Apelido de reserva (sem IA): primeira oração da ementa, encurtada e normalizada.
function apelidoFallback(it) {
  const alvo = _alvoItem(it);
  // a ementa detalhada da Câmara descreve o conteúdo; a oficial, muitas vezes, só o dispositivo alterado
  let e = normalizarReferencias((it.enriquecimento?.ementaDetalhada || alvo.ementa || it.ementa || '').replace(/\s+/g, ' ').trim());
  if (!e) return '';
  const corte = (e.split(/[.;]/)[0] || e).trim();
  const max = 60;
  if (corte.length <= max) return corte.replace(/[\s,;.:-]+$/, '');
  const c = corte.slice(0, max), sp = c.lastIndexOf(' ');
  return (sp > max * 0.6 ? c.slice(0, sp) : c).replace(/[\s,;.:-]+$/, '') + '…';
}

// ---- Prompt do apelido: o MESMO em analise.js, ccjc.js e bot/src/convocacao.js (testes/apelido-fontes.test.js
// compara as três cópias). Até 11/11/2026 a IA recebia só a ementa oficial, e a ementa que só cita o dispositivo
// ("Acrescenta inciso V ao art. 141 do Decreto-Lei nº 2.848, de 1940" — PL 215/2015) a obrigava a adivinhar:
// saiu "Aumento de pena para crimes contra idosos" para um projeto sobre crimes contra a honra nas redes sociais.
// Agora vão também a ementa detalhada e a indexação da Câmara e, quando houver, o resumo da nota técnica; e a IA
// pode responder SEM_INFORMACAO em vez de inventar (quem chama cai no apelido de reserva).
function textoPromptApelido(rotulo, f) {
  const lim = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const fontes = [
    ['Ementa oficial', lim(f.ementa, 500)],
    ['Ementa detalhada (Câmara)', lim(f.ementaDetalhada, 500)],
    ['Indexação (Câmara)', lim(f.indexacao, 300)],
    ['Resumo da matéria (nota técnica)', lim(f.resumo, 900)],
  ].filter(([, v]) => v);
  return `Escreva um "apelido" curto (no máximo 8 palavras), em Português do Brasil, que capture o OBJETO/efeito principal da proposição ${rotulo}, para uso entre parênteses num índice de pauta. Descreva em linguagem direta o que a matéria faz ou cria (ex.: "Institui a política Mulheres em Movimento", "Cota de aprendizes para pessoas com deficiência", "Regime disciplinar para presos de alta periculosidade"). NÃO cite números de lei nem de proposição (não escreva "Lei 7405/1985" nem "PL 3801/2024") — foque no conteúdo, não na norma alterada. Não use aspas nem ponto final.\n\n`
    + 'Use SOMENTE as informações abaixo. A ementa oficial muitas vezes só cita o dispositivo alterado (ex.: "Acrescenta inciso V ao art. 141 do Decreto-Lei nº 2.848, de 1940") e não diz o que muda: NÃO deduza o conteúdo pelo número do artigo nem pelo que você sabe da lei alterada. Se as informações abaixo não disserem o que a matéria faz, responda exatamente SEM_INFORMACAO.\n\n'
    + 'Responda APENAS com o apelido (ou SEM_INFORMACAO).\n\n'
    + fontes.map(([k, v]) => `${k}: "${v}"`).join('\n');
}
const APELIDO_SEM_INFORMACAO = /\bSEM[_\s-]?INFORMA[ÇC][ÃA]O\b/i;

function promptApelido(it, ctx = {}) {
  const alvo = _alvoItem(it);
  return textoPromptApelido(`${tipoLabel(alvo.sigla)} ${alvo.numero}/${alvo.ano}`, { ...ctx, ementa: alvo.ementa || it.ementa });
}

/** A seção "Objetivo" da nota técnica (o que a matéria faz, lido dos documentos), em texto corrido; '' se não houver. */
function objetivoDaNota(texto) {
  const t = String(texto || '').replace(/\[\[[^\]]{0,12}\]\]/g, '');
  const m = t.match(/(?:^|\n)[ \t]*(?:#{1,3}[ \t]*)?Objetivo[ \t]*:?[ \t]*\n+([\s\S]*?)(?=\n[ \t]*(?:#{1,3}[ \t]*)?(?:Justificativa|Principais|Parecer|Argumentos|Contexto|Tramita|Conclus|Hist[oó]rico|Apensad|An[aá]lise)\b|\n#{1,3}[ \t]|$)/i);
  return (m ? m[1] : '').replace(/\s+/g, ' ').trim();
}

/** O que vai à IA além da ementa: ementa detalhada e indexação (buscadas se faltarem) e o objetivo da nota. */
async function contextoApelido(it, nota) {
  const enr = it.enriquecimento || (it.enriquecimento = {});
  if (enr.ementaDetalhada === undefined) {
    try {
      if (enr.idProposicao) {
        const d = (await fetchJson(`${API_BASE}/proposicoes/${enr.idProposicao}`)).dados || {};
        enr.ementaDetalhada = d.ementaDetalhada || ''; enr.indexacao = d.keywords || '';
      } else {
        const a = _alvoItem(it);
        if (a.sigla && a.sigla !== 'REQ' && !it.fonteSenado && !it.textoProprio) {
          const p = await resolveProposicao(a.sigla, a.numero, a.ano);
          if (p.ementaDetalhada != null) { enr.ementaDetalhada = p.ementaDetalhada; enr.indexacao = p.indexacao || ''; }
        }
      }
    } catch (e) { if (isAbortError(e)) throw e; /* sem a ficha: segue com o que há — e a IA pode responder SEM_INFORMACAO */ }
  }
  const texto = nota != null ? nota : (it.analise ? notaTextoPlano(it) : '');
  return { ementaDetalhada: enr.ementaDetalhada || '', indexacao: enr.indexacao || '', resumo: objetivoDaNota(texto) };
}

/** Apelido pela IA; '' quando as fontes não dizem o conteúdo (SEM_INFORMACAO) — quem chama decide a reserva. */
async function gerarApelidoIA(it, cfg, opts = {}) {
  const ctx = await contextoApelido(it, opts.nota);
  const r = await chamarIA({ ...cfg, prompt: promptApelido(it, ctx), pdfBuffers: [] });
  const ap = (r.text || '').replace(/^["'\s]+|["'\s.]+$/g, '').trim();
  if (APELIDO_SEM_INFORMACAO.test(ap)) return '';
  return normalizarReferencias(ap);
}

// Nota salva com o apelido em branco: a chamada do apelido falhou quando a nota
// foi gerada (o erro era engolido) e nada tentava de novo — o card ficava sem
// apelido para sempre. MEDIDO em 03/11/2026: REQ 3.721/2026, nota das 12h10 com
// apelido "", os demais itens da pauta com apelido. Aqui o apelido é gerado em
// segundo plano e gravado só no campo `apelido` da nota (PATCH — não regrava a
// nota inteira). Uma tentativa por item por sessão, uma chamada por vez. Nota
// sem o campo (anterior ao apelido) fica como está: abrir uma pauta antiga não
// pode disparar dezenas de chamadas.
const _apelidoTentado = new Set();
let _filaApelido = Promise.resolve();
function completarApelidoFaltante(it) {
  const a = it.analise;
  if (!a || !('apelido' in a) || a.apelido || it.apelido || _apelidoTentado.has(it.chave)) return;
  _apelidoTentado.add(it.chave);
  _filaApelido = _filaApelido.then(async () => {
    if (!state.config) await carregarConfig();
    if (!state.config?.apiKey || it.analise !== a || a.apelido || it.apelido) return;
    try {
      const ap = await gerarApelidoIA(it, { provedorId: state.config.provedor || 'gemini', apiKey: state.config.apiKey, modelo: state.config.modelo });
      if (!ap || it.analise !== a || a.apelido || it.apelido) return;
      it.apelido = ap;
      a.apelido = ap;
      const r = await fetch(caminhoAnalise(it), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apelido: ap }) });
      if (!r.ok) throw new Error(`Firebase HTTP ${r.status}`);
      const inp = document.querySelector(`.an-card[data-chave="${it.chave}"] [data-role=inp-apelido]`);
      if (inp && document.activeElement !== inp) inp.value = ap;
    } catch (e) {
      if (!isAbortError(e)) console.warn(`Apelido não gerado para ${it.chave} (nova tentativa):`, e.message);
    }
  });
}

// Garante it.apelido para todos os itens: gera por IA quando há chave; senão usa
// o apelido de reserva da ementa. Cacheia em it.apelido para a sessão.
async function prepararApelidos(itens) {
  // O título de cada item ("Emenda do Senado Federal ao PL …") depende do retorno do Senado: apurado aqui, que
  // roda antes de toda mensagem e exportação (extensão e bot).
  try { await prepararRetornoSenado(itens); } catch (_) {}
  // Reaproveita o apelido já gerado com a nota (salvo em it.analise.apelido) —
  // não refaz chamada para esses itens.
  for (const it of itens) if (!it.apelido && it.analise?.apelido) it.apelido = it.analise.apelido;
  const cfg = { provedorId: state.config?.provedor || 'gemini', apiKey: state.config?.apiKey, modelo: state.config?.modelo };
  if (!cfg.apiKey) {
    for (const it of itens) if (!it.apelido) it.apelido = apelidoFallback(it);
    return;
  }
  const pend = itens.filter(it => !it.apelido);
  if (!pend.length) return;
  resetAbortAll();
  iaInFlightInc();
  try {
    let feitos = 0;
    await Promise.all(pend.map(async it => {
      try {
        it.apelido = (await gerarApelidoIA(it, cfg)) || apelidoFallback(it);
      } catch (e) {
        if (isAbortError(e)) throw e;
        it.apelido = apelidoFallback(it);
      }
      mostrarToast(`Gerando apelidos… ${++feitos}/${pend.length}`, 'info');
    }));
  } finally {
    iaInFlightDec();
  }
}


// HTML de impressão da pauta — cabeçalho institucional (padrão do módulo do
// Congresso), índice clicável com nº de página (Paged.js / target-counter) e os
// itens com título "o que será votado (apelido)".
function _htmlImpressaoPautaPlenario(pauta, logoDataUrl, renumerar, opts = {}) {
  const esc = escapeHtml;
  const bm  = chave => 'i_' + String(chave).replace(/[^\w]/g, '_');
  // NOTA AVULSA (bot, /avulsa): uma proposição fora da pauta, pedida por um servidor para o parlamentar.
  // Mesmo documento institucional, sem índice e sem o número de ordem — não há pauta.
  const avulsa = !!opts.avulsa;
  // Numeração: ao exportar um subconjunto selecionado, renumera de 1; do
  // contrário usa o nº da tela (it.ordem).
  // Item que o PDF da Câmara não numera (OBJ vindo da pauta oficial, 17/12/2026) sai sem número: com a posição
  // (i + 1), repetia o número do item seguinte ("4. OBJ 2/2026" e "4. PL 3024/2026").
  const num = (it, i) => (avulsa || (!renumerar && it.ordem == null && it.origemPautaOficial) ? '' : (renumerar ? i + 1 : (it.ordem ?? i + 1)) + '. ');
  const itens = pauta.itens || [];
  const placeholder = st => st === 'erro' ? 'Falha ao gerar análise.' : st === 'gerando' ? 'Análise em processamento.' : 'Análise não gerada.';
  // O título já inclui o período ("Pauta — <período>"); não repetir o período
  // nem o horário de geração.
  const meta = avulsa ? esc(opts.meta || '') : `${esc(pauta.nome || pauta.titulo || '')} · ${itens.length} item(ns)`;

  // Legenda das marcas — só lista as que de fato aparecem em algum item.
  const legItens = [];
  if (itens.some(it => it.enriquecimento?.autoriaPodemos && it.enriquecimento?.autoriaPrincipalPodemos !== false)) legItens.push('<b>A</b> = Autoria do Podemos');
  if (itens.some(it => it.enriquecimento?.autoriaPodemos && it.enriquecimento?.autoriaPrincipalPodemos === false)) legItens.push('<b>CA</b> = Coautoria do Podemos');
  if (itens.some(it => (it.enriquecimento?.apensadosPodemos || []).length)) legItens.push('<b>AP</b> = Autoria do Podemos em apensado');
  if (itens.some(it => relatoriaPodemos(it))) legItens.push('<b>R</b> = Relatoria do Podemos em Plenário');
  const legenda = legItens.length ? `<p class="indice-legenda">${legItens.join(' · ')}</p>` : '';

  const indice = itens.length && !avulsa ? `
    <section class="indice">
      <h2>Índice</h2>
      ${legenda}
      <ul>
        ${itens.map((it, i) => `<li><a href="#${bm(it.chave)}"><span class="t">${esc(num(it, i) + tituloComApelido(it))}${esc(sufixoAutoriaIndice(it))}</span><span class="ld"></span></a></li>`).join('')}
      </ul>
    </section>` : '';

  const itensHtml = itens.map((it, i) => {
    const autor   = it.autorTexto || (it.enriquecimento?.autores || []).length;
    const autorHtml = htmlAutorRealcado(it);
    const relator = it.relator ? ` · Relator: ${esc(textoRelator(it.relator))}` : '';
    const analista = it.analista || it.analise?.analista || '';
    const analistaHtml = analista ? `<div class="responsavel">Responsável: <b>${esc(analista)}</b></div>` : '';
    // Link para a ficha da proposição no portal da Câmara (logo abaixo do
    // Responsável). Usa o id resolvido no enriquecimento (para requerimento, é o
    // projeto cuja urgência se pede). Só aparece quando o id está disponível.
    const idProp = it.enriquecimento?.idProposicao;
    const portalHtml = idProp ? `<div class="portal"><a href="https://www.camara.leg.br/proposicoesWeb/fichadetramitacao?idProposicao=${idProp}">Ver no portal ↗</a></div>` : '';
    const badges  = `${it.enriquecimento?.autoriaPodemos ? `<span class="badge badge-pode">★ ${esc(rotuloAutoriaPodemos(it))} Podemos</span>` : ''}${(it.enriquecimento?.apensadosPodemos || []).map(ap => `<span class="badge badge-apens">Apensado Podemos: ${esc(ap.siglaTipo)} ${esc(ap.numero)}/${esc(ap.ano)}</span>`).join('')}${relatoriaPodemos(it) ? '<span class="badge badge-rel">Relatoria Podemos em Plenário</span>' : ''}`;
    const corpo   = temNota(it) ? notaHtmlImpressao(it) : `<div class="pendente">${placeholder(it.analiseStatus)}</div>`;
    return `<div class="bloco" id="${bm(it.chave)}">
      <h3 class="item-h">${esc(num(it, i) + tituloComApelido(it))}</h3>
      ${(autor || relator) ? `<div class="item-meta">${autorHtml}${relator}</div>` : ''}
      ${badges ? `<div class="badges">${badges}</div>` : ''}
      ${analistaHtml}
      ${portalHtml}
      ${corpo}
    </div>`;
  }).join('');

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>${esc(pauta.nome || pauta.titulo || 'Pauta de Plenário')}</title>
  <style>
${CSS_IMPRESSAO_PLENARIO}  </style></head><body>
    <div class="cab">
      <div class="sp"></div>
      <div class="tit"><h1>${avulsa ? 'Nota Técnica' : 'Pauta de Plenário'}</h1><p>Liderança do Podemos na Câmara dos Deputados</p></div>
      ${logoDataUrl ? `<img src="${logoDataUrl}" alt="">` : '<div class="sp"></div>'}
    </div>
    <div class="rule"></div>
    <div class="meta">${meta}</div>
    ${indice}
    ${itensHtml || '<p>Pauta vazia.</p>'}
    <div class="ft">Documento produzido pela Assessoria Técnica da Liderança do Podemos na Câmara dos Deputados</div>
  </body></html>`;
}

// ============================================================
//  "PROPOSIÇÕES DO PARTIDO" — mensagem p/ WhatsApp com os itens da pauta de
//  autoria do Podemos, com apensado(s) do Podemos ou de relatoria do Podemos.
// ============================================================

// Item entra na lista quando: é de autoria do Podemos, OU tem apensado(s) do
// Podemos, OU é de relatoria de deputado(a) do Podemos em Plenário.
function itemDoPodemos(it) {
  return autoriaPodemosNaMensagem(it) || apensadosPodemosNaMensagem(it).length > 0 || relatoriaPodemos(it);
}

// PEC na mensagem (03/12/2026; a mesma regra do módulo de Líderes): PEC tem ao menos 171 assinaturas, e quase
// toda PEC traz alguém do Podemos entre elas. Só entra como "do Podemos" — de autoria ou como apensada — a PEC
// cujo PRIMEIRO signatário é do partido, e a mensagem cita só ele. Sem a ordem de assinatura (dados antigos, ou
// autoria lida do portal), não dá para saber quem assinou primeiro: fica como era.
const ehSiglaPEC = s => String(s || '').toUpperCase() === 'PEC';
function pecDeOutroPrimeiroSignatario(sigla, autores = []) {
  if (!ehSiglaPEC(sigla) || !autores.some(a => Number.isFinite(Number(a.ordem)))) return false;
  return !autores.some(a => a.isPodemos && Number(a.ordem) === 1);
}
function autoriaPodemosNaMensagem(it) {
  const enr = it.enriquecimento || {};
  return !!enr.autoriaPodemos && !pecDeOutroPrimeiroSignatario(it.sigla, enr.autores || []);
}
function apensadosPodemosNaMensagem(it) {
  return (it.enriquecimento?.apensadosPodemos || []).filter(ap => !pecDeOutroPrimeiroSignatario(ap.siglaTipo, ap.autores || []));
}
/** PEC: só a linha do primeiro signatário ("Autoria: …"), sem a de coautoria. */
const linhasAutoriaPEC = (sigla, linhas) => (ehSiglaPEC(sigla) ? linhas.filter(l => l.startsWith('Autoria:')) : linhas);

// Data curta da pauta p/ o cabeçalho ("30/6/2026"): extrai dd/mm/aaaa do
// período/nome e remove os zeros à esquerda.
function dataPautaCurta() {
  const p = state.pauta || {};
  const fonte = String(p.periodo || p.nome || p.titulo || '');
  const m = fonte.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? `${+m[1]}/${+m[2]}/${m[3]}` : (fonte.trim() || '—');
}

// Autores do Podemos separados pela ordem de assinatura: o 1º signatário é o
// autor; do 2º em diante, coautores — o mesmo critério do badge "Coautoria"
// (autoriaPrincipalPodemos). Sem a ordem (dados antigos), todos contam como autor.
// MEDIDO em 03/11/2026: o PL 2475/2025 (1º signatário Célio Studart, PSD) saía
// na mensagem com "Autoria: Delegado Bruno Lima, Felipe Becari", que assinam em
// 6º e 4º, enquanto o badge já dizia "Coautoria".
function autoresPodemosPorPapel(autores = []) {
  const temOrdem = autores.some(a => Number.isFinite(Number(a.ordem)));
  const pode = autores.filter(a => a.isPodemos && a.nome)
    .sort((x, y) => (Number(x.ordem) || 999) - (Number(y.ordem) || 999));
  if (!temOrdem) return { autor: pode.map(a => a.nome), coautores: [] };
  return { autor: pode.filter(a => Number(a.ordem) === 1).map(a => a.nome),
    coautores: pode.filter(a => Number(a.ordem) !== 1).map(a => a.nome) };
}

/** As linhas "Autoria: …" / "Coautoria: …" dos autores do Podemos (vazio se não há). */
function linhasAutoriaPodemos(autores) {
  const { autor, coautores } = autoresPodemosPorPapel(autores);
  return [autor.length ? `Autoria: ${autor.join(', ')}` : '', coautores.length ? `Coautoria: ${coautores.join(', ')}` : ''].filter(Boolean);
}

// Autoria para a mensagem: se é autoria do Podemos, os nomes do Podemos, como
// autor (1º signatário) ou coautor; senão (ex.: item incluído por relatoria),
// usa o texto de autoria da pauta — que traz o partido/UF do autor de outra legenda.
// Devolve as linhas da mensagem.
function autoriaMsg(it) {
  const enr = it.enriquecimento || {};
  const pode = autoriaPodemosNaMensagem(it) ? linhasAutoriaPEC(it.sigla, linhasAutoriaPodemos(enr.autores || [])) : [];
  if (pode.length) return pode;
  if ((it.autorTexto || '').trim()) return [`Autoria: ${it.autorTexto.replace(/\s+/g, ' ').trim()}`];
  const todos = (enr.autores || []).map(a => a.siglaPartido ? `${a.nome} - ${a.siglaPartido}` : a.nome).filter(Boolean);
  return [`Autoria: ${todos.join(', ') || '—'}`];
}

// Autoria de um apensado: os nomes do Podemos (autor ou coautor) quando houver, senão todos.
function autoriaApensadoMsg(ap) {
  const pode = linhasAutoriaPEC(ap.siglaTipo, linhasAutoriaPodemos(ap.autores || []));
  if (pode.length) return pode;
  const todos = (ap.autores || []).map(a => a.nome).filter(Boolean).join(', ');
  return todos ? [`Autoria: ${todos}`] : [];
}

// Limpa a ementa para a mensagem: normaliza espaços e remove um parêntese
// aberto sem fechamento (e o que vier depois), artefato do recorte da ementa na
// pauta — ex.: "…pela aprovação, com Substitutivo (".
function ementaLimpa(t) {
  let e = (t || '').replace(/\s+/g, ' ').trim();
  const ab = e.lastIndexOf('(');
  if (ab !== -1 && e.indexOf(')', ab) === -1) e = e.slice(0, ab);
  return e.replace(/[\s;,.(]+$/, '').trim();   // tira pontuação solta no fim (inclui ponto final)
}

function montarMensagemPropPartido() {
  const itens = (state.pauta?.itens || []).filter(itemDoPodemos);
  if (!itens.length) return { texto: '', total: 0 };
  const b = s => `*${s}*`;   // negrito do WhatsApp
  const linhas = [b(`Itens do Podemos na Pauta de ${dataPautaCurta()}`)];
  for (const it of itens) {
    const apelido = (it.apelido || it.analise?.apelido || apelidoFallback(it) || '').trim();
    const apSuf = apelido ? ` (${apelido})` : '';
    linhas.push('');
    linhas.push(`${b(`▪️ Item ${it.ordem ?? '–'}. ${it.tipoCategoria === 'projeto' ? rotuloProjetoVotado(it) : `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`}`)}${apSuf}`);
    for (const l of autoriaMsg(it)) linhas.push(b(l));
    if (relatoriaPodemos(it) && it.relator?.nome) linhas.push(b(`Relatoria: ${it.relator.nome.replace(/\s+/g, ' ').trim()}`));
    const aps = apensadosPodemosNaMensagem(it);
    if (aps.length) {
      linhas.push(aps.length > 1 ? 'Apensados:' : 'Apensado:');
      for (const ap of aps) {
        const emAp = ementaLimpa(ap.ementa);   // apensados não têm apelido — usa a ementa
        linhas.push(`* ${b(`${ap.siglaTipo} ${ap.numero}/${ap.ano}`)}${emAp ? ` (${emAp})` : ''}`);
        for (const l of autoriaApensadoMsg(ap)) linhas.push(`    ${b(l)}`);
      }
    }
  }
  return { texto: linhas.join('\n'), total: itens.length };
}

async function copiarPropPartido() {
  if (!state.pauta) return;
  // Garante que autoria/apensados de todos os itens estejam resolvidos antes de
  // montar a lista (o enriquecimento é assíncrono; chamadas são cacheadas).
  const pendentes = (state.pauta.itens || []).filter(it => {
    const st = it.enriquecimento?.status;
    return st !== 'ok' && st !== 'erro';
  });
  if (pendentes.length) {
    mostrarToast('Verificando autoria dos itens…', 'info');
    await Promise.all(pendentes.map(it => enriquecerItem(it).catch(() => {})));
  }
  // Garante o apelido dos itens que entrarão na lista (reaproveita o da nota,
  // gera por IA se configurado, ou usa o fallback a partir da ementa).
  try { await prepararApelidos((state.pauta.itens || []).filter(itemDoPodemos)); } catch (_) {}
  const { texto, total } = montarMensagemPropPartido();
  // Item cuja autoria ou cujos apensados NÃO foram verificados (consulta que falhou) pode ser do Podemos
  // e estar fora da lista: a mensagem não pode sair como se a pauta inteira tivesse sido conferida
  // (revisão de 11/11/2026).
  const incertos = (state.pauta.itens || []).filter(enriquecimentoFalhou);
  const avisoIncertos = incertos.length
    ? ` ⚠ ${incertos.length} item(ns) com autoria ou apensados NÃO verificados — podem faltar na lista: ${incertos.map(it => `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`).join(', ')}. Use ↻ Reverificar e copie de novo.`
    : '';
  if (!total) {
    mostrarToast(incertos.length ? 'Nenhuma proposição do Podemos confirmada nesta pauta.' + avisoIncertos
      : 'Nenhuma proposição do Podemos (autoria, apensado ou relatoria) nesta pauta.', 'aviso');
    return;
  }
  const ok = await copiarParaAreaTransferencia(texto);
  mostrarToast(
    ok ? `✓ ${total} item(ns) do Podemos copiados — cole no WhatsApp.` + avisoIncertos
       : 'Não foi possível copiar automaticamente. Verifique se a aba está ativa e tente de novo.',
    ok ? (incertos.length ? 'aviso' : 'sucesso') : 'erro');
}

// ============================================================
//  "APELIDOS" — lista todos os itens da pauta com seus apelidos, no formato
//  "▪️ <o que será votado> (apelido)". Reaproveita o apelido da nota; se faltar,
//  gera por IA/fallback via prepararApelidos.
// ============================================================
function montarMensagemApelidos() {
  const itens = state.pauta?.itens || [];
  // Negrito (WhatsApp) em todo o título — "Urgência ao PL …", "Redação Final do
  // PL …", "PL …" — deixando só o apelido (entre parênteses) sem negrito.
  const linhas = itens.map(it => {
    const ap = (it.apelido || it.analise?.apelido || '').trim();
    return `▪️ *${tituloVotacao(it)}${condicaoPodemosNoTitulo(it)}*${ap ? ` (${ap})` : ''}`;
  });
  return { texto: linhas.join('\n'), total: itens.length };
}

async function copiarApelidos() {
  if (!state.pauta) return;
  const itens = state.pauta.itens || [];
  if (!itens.length) { mostrarToast('Pauta vazia.', 'aviso'); return; }
  // Resolve enriquecimento pendente (dá a ementa do projeto alvo às urgências,
  // o que melhora o apelido) e garante o apelido de cada item.
  const pend = itens.filter(it => { const st = it.enriquecimento?.status; return st !== 'ok' && st !== 'erro'; });
  if (pend.length) {
    mostrarToast('Preparando apelidos…', 'info');
    await Promise.all(pend.map(it => enriquecerItem(it).catch(() => {})));
  }
  try { await prepararApelidos(itens); } catch (_) {}
  await carregarGeneroPodemos();
  const { texto, total } = montarMensagemApelidos();
  const ok = await copiarParaAreaTransferencia(texto);
  mostrarToast(
    ok ? `✓ ${total} apelido(s) copiados — cole no WhatsApp.`
       : 'Não foi possível copiar automaticamente. Verifique se a aba está ativa e tente de novo.',
    ok ? 'sucesso' : 'erro');
}

// Copia texto para a área de transferência sem diálogos: tenta a Clipboard API
// e, se ela falhar (ex.: ativação por gesto expirou após o await), recorre ao
// textarea oculto + execCommand. Não usa window.prompt (suprimido fora da aba
// ativa).
async function copiarParaAreaTransferencia(texto) {
  try { await navigator.clipboard.writeText(texto); return true; } catch (_) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = texto;
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (_) { return false; }
}

// ============================================================
//  "RESUMO DA SESSÃO" — mensagem p/ WhatsApp com as matérias apreciadas no
//  Plenário (urgências aprovadas + projetos concluídos, com o destino). Os
//  resultados vêm da API de dados abertos: evento → votações → tramitação.
// ============================================================

// Data da pauta em ISO (AAAA-MM-DD), p/ consultar o evento da sessão.
function dataPautaISO() {
  const fontes = [state.pauta?.periodo, state.pauta?.nome, state.pauta?.titulo].map(x => String(x || ''));
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const MES = { janeiro: 1, fevereiro: 2, 'março': 3, marco: 3, abril: 4, maio: 5, junho: 6,
    julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
  const iso = (ano, mes, dia) => `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;

  // 1) Pauta SEMANAL (período por extenso, ex.: "13 A 17 DE JULHO DE 2026"):
  //    a sessão buscada é a de HOJE, se hoje cair dentro do intervalo; senão o
  //    primeiro dia. (Era o caso que quebrava: o período vinha por extenso e a
  //    função só entendia dd/mm/aaaa.)
  for (const f of fontes) {
    const t = f.toLowerCase();
    let e = t.match(/(\d{1,2})\s*(?:a|à|até)\s*(\d{1,2})\s*de\s*([a-zçã]+)\s*(?:de\s*)?(\d{4})/i);
    let ini = null, fim = null;
    if (e && MES[e[3]]) {
      ini = iso(+e[4], MES[e[3]], +e[1]); fim = iso(+e[4], MES[e[3]], +e[2]);
    } else {
      e = t.match(/(\d{1,2})\s*de\s*([a-zçã]+)\s*(?:a|à|até)\s*(\d{1,2})\s*de\s*([a-zçã]+)\s*(?:de\s*)?(\d{4})/i);
      if (e && MES[e[2]] && MES[e[4]]) {
        ini = iso(+e[5], MES[e[2]], +e[1]); fim = iso(+e[5], MES[e[4]], +e[3]);
      }
    }
    if (ini && fim) return (hoje >= ini && hoje <= fim) ? hoje : ini;
  }
  // 2) Data numérica em QUALQUER dos campos (período, nome, título) — o período
  //    pode não ter data enquanto o nome dado pela equipe tem.
  for (const f of fontes) {
    const m = f.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return null;
}

function _idDeUri(uri) { const m = String(uri || '').match(/(\d+)\s*$/); return m ? m[1] : null; }

// Sessões deliberativas do Plenário na data (pode haver mais de uma no dia).
async function acharSessoesDeliberativas(dataISO) {
  const json = await fetchJson(`${API_BASE}/eventos?dataInicio=${dataISO}&dataFim=${dataISO}&itens=100`);
  return (json.dados || []).filter(e =>
    /Sess[ãa]o\s+Deliberativa/i.test(e.descricaoTipo || '') &&
    (e.orgaos || []).some(o => o.sigla === 'PLEN'));
}

// Abrevia o nome de uma comissão (para o destino "Redação Final na …").
function siglaComissao(nome) {
  const n = (nome || '').replace(/\s+/g, ' ').trim();
  if (/Constitui[çc][ãa]o\s+e\s+Justi[çc]a/i.test(n)) return 'CCJC';
  return n.replace(/^Comiss[ãa]o\s+d[eo]\s+/i, '').trim() || 'comissão';
}

// Destino da matéria a partir dos despachos de tramitação DO DIA. É o sinal
// oficial de que a apreciação no Plenário concluiu — vale para qualquer rito
// (PL, PLP, PEC, PDL, PRC, MPV) e para RF votada no Plenário ou remetida a
// comissão. Retorna null quando não há despacho de conclusão (voto intermediário
// ou matéria que não concluiu no dia). MPV concluída sempre segue ao Senado.
// Classifica o destino da matéria a partir dos despachos do dia. É rito-agnóstico
// e guiado pelo TEMPLATE OFICIAL de roteamento do Plenário — o despacho
// "A matéria <verbo> <destino>." —, que marca a conclusão da apreciação.
// Robustez (validada em 30 sessões):
//  • pega o ÚLTIMO despacho de roteamento (uma PEC de 2 turnos tem, na ordem,
//    "A matéria vai ao segundo turno" e depois "A matéria vai ao Senado Federal");
//  • degradação graciosa: destino não mapeado vira "Encaminhada (…)" legível —
//    nunca descarta uma matéria aprovada e concluída;
//  • sinais fortes (Transformado em Lei/Decreto/Resolução, Promulgada) só como
//    reserva, quando não há o template.
function destinoDeConclusao(sigla, despachos) {
  const lista = (despachos || []).map(d => (d || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const txt = lista.join(' \n ');

  // Classifica UM despacho de roteamento "A matéria <verbo> <destino>".
  const classificarRoteamento = (frase) => {
    if (/san[çc][ãa]o/i.test(frase)) return 'Vai à sanção';
    if (/promulga/i.test(frase)) return 'Promulgada';
    if (/Senado/i.test(frase)) return /(?:retorna|volta)/i.test(frase) ? 'Retorna ao Senado' : 'Vai ao Senado';
    if (/C[âa]mara\s+dos\s+Deputados/i.test(frase)) return /(?:retorna|volta)/i.test(frase) ? 'Retorna à Câmara' : 'Vai à Câmara';
    if (/segundo\s+turno/i.test(frase)) return 'Aprovada em 1º turno';   // 2º turno ainda por vir
    const mRF = frase.match(/(?:à|a|ao)\s+(.+?),?\s+para\s+(?:elabora[çc][ãa]o\s+d[ae]\s+)?Reda[çc][ãa]o\s+Final/i);
    if (mRF) return 'Redação Final na ' + siglaComissao(mRF[1]);
    if (/Reda[çc][ãa]o\s+Final/i.test(frase)) return 'Redação Final na CCJC';
    const cauda = frase.replace(/^A\s+mat[ée]ria\s+/i, '').replace(/\s*\.\s*$/, '').trim();
    return 'Encaminhada (' + cauda + ')';   // legível — nunca descarta
  };

  // 1) Template oficial: usa o ÚLTIMO "A matéria <verbo> …" (roteamento final).
  const reRoteamento = /^A\s+mat[ée]ria\s+(?:vai|retorna|volta|segue|ser[áa]\s+\w+|é\s+\w+|foi\s+\w+)\b/i;
  let destino = null;
  for (const d of lista) if (reRoteamento.test(d)) destino = classificarRoteamento(d);

  // 2) Sem template: sinais fortes de conclusão (promulgação/sanção/lei/decreto).
  if (!destino) {
    if (/(?:^|\s)Promulgad[oa]\b|Transformad[oa]\s+em\s+Decreto\s+Legislativo|Transformad[oa]\s+n[ao]\s+Resolu[çc][ãa]o/i.test(txt)) destino = 'Promulgada';
    else if (/Transformad[oa]\s+n[ao]\s+Lei/i.test(txt)) destino = 'Vai à sanção';
    else {
      const mRF = txt.match(/(?:vai|encaminhad[oa]|remetid[oa])\s+(?:à|a|ao)\s+(.+?),?\s+para\s+(?:elabora[çc][ãa]o\s+d[ae]\s+)?Reda[çc][ãa]o\s+Final/i);
      if (mRF) destino = 'Redação Final na ' + siglaComissao(mRF[1]);
      else if (/para\s+(?:elabora[çc][ãa]o\s+d[ae]\s+)?Reda[çc][ãa]o\s+Final/i.test(txt)) destino = 'Redação Final na CCJC';
    }
  }

  if (destino && /^MPV$/i.test(sigla)) destino = 'Vai ao Senado';   // MPV aprovada na Câmara sempre vai ao Senado
  return destino;
}

// Proposições afetadas por uma votação: usa proposicaoObjeto quando presente
// (sem custo) e, quando nulo, o proposicoesAfetadas do detalhe da votação.
async function propsDaVotacao(v) {
  const mObj = String(v.proposicaoObjeto || '').match(/\b(PL|PLP|PEC|PDL|PDC|MPV|PRC|REQ|REC)\s+([\d.]+)\/(\d{4})\b/i);
  if (mObj) return [{ sigla: mObj[1].toUpperCase(), numero: mObj[2].replace(/\./g, ''), ano: mObj[3], id: _idDeUri(v.uriProposicaoObjeto) }];
  try {
    const af = (await fetchJsonCamara(`${API_BASE}/votacoes/${v.id}`)).dados?.proposicoesAfetadas || [];
    if (af.length) return af.map(p => ({ sigla: p.siglaTipo, numero: String(p.numero), ano: String(p.ano), id: _idDeUri(p.uri) }));
  } catch (_) {}
  // Nem objeto nem proposições afetadas: minutos depois da votação os Dados
  // Abertos ainda não preencheram — e o resumo do bot sai minutos depois do fim
  // da ODD. O id da votação começa pelo id da proposição votada ("2475487-76" →
  // 2475487). MEDIDO em 03/11/2026: o resumo saiu só com as urgências e o
  // PL 4674/2024 (aprovado às 16:58) chegou depois, numa mensagem à parte.
  const id = String(v.id || '').split('-')[0];
  if (!/^\d+$/.test(id)) return [];
  try {
    const d = (await fetchJsonCamara(`${API_BASE}/proposicoes/${id}`)).dados;
    return d?.siglaTipo ? [{ sigla: String(d.siglaTipo).toUpperCase(), numero: String(d.numero), ano: String(d.ano), id }] : [];
  } catch (_) { return []; }
}

// Ementa para a mensagem: normaliza espaços e remove um parêntese aberto sem
// fechamento (mantém o ponto final, como no padrão deste resumo).
function ementaTextoResumo(t) {
  let e = (t || '').replace(/\s+/g, ' ').trim();
  const ab = e.lastIndexOf('(');
  if (ab !== -1 && e.indexOf(')', ab) === -1) e = e.slice(0, ab).trim();
  return e;
}

const _ascVot = (a, b) => String(a.dataHoraRegistro || '').localeCompare(String(b.dataHoraRegistro || ''));

// fetch da API da Câmara com retry em 429/5xx e erros de rede (a API limita taxa).
async function fetchJsonCamara(url, tentativas = 4) {
  let erro = null;
  for (let i = 0; i < tentativas; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 400 * i));
    try {
      const res = await fetch(url, (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? { signal: AbortSignal.timeout(25000) } : {});
      if (res.ok) return await res.json();
      if (res.status === 429 || res.status >= 500) { erro = new Error(`HTTP ${res.status}`); continue; }
      throw new Error(`HTTP ${res.status} em ${url}`);
    } catch (e) { erro = e; }
  }
  throw erro || new Error('Falha ao consultar ' + url);
}

// Executa fn sobre items com no máximo `limite` chamadas simultâneas (evita o
// rate-limit da API). Preserva a ordem dos resultados.
async function _mapLimit(items, limite, fn) {
  const out = new Array(items.length);
  let i = 0;
  const worker = async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(limite, items.length || 1) }, worker));
  return out;
}

// Extrai a 1ª referência de proposição de um texto (ementa do REQ de urgência).
// Robusto às formas reais da Câmara, com o ano ligado por "/", ", de" ou " de":
//   "Projeto de Lei nº X, de AAAA"  ·  "PL nº 2.465/2026"  ·  "PL 2465/2026"
//   "PL nº 5.196 de 2025"  ·  "PL nº 4674, de 2024"  ·  "PL nº 957, de 2024"
//   "Mensagem nº 85/2023" (→ MSC)  ·  siglas PL/PLP/PEC/PDL/PDC/PRC/MPV/MSC/PLV/PLN.
// A âncora na sigla evita confundir com "Lei nº ..." (norma citada, não proposição).
function extrairRefProposicao(texto) {
  const t = encurtarProposicoes(texto || '');
  // separador do ano: "/", ", de", " de " (ou variações de espaço)
  const sep = '(?:\\s*\\/\\s*|\\s*,?\\s*de\\s+)';
  const re = new RegExp(
    '\\b(PLP|PLV|PLN|PDL|PDC|PRC|PEC|MPV|MSC|PL|Mensagem)\\s+n?[º°o.]*\\s*([\\d.]+)(?:-[A-Z]+)?' + sep + '(\\d{4})\\b',
    'i');
  const m = t.match(re);
  if (!m) return null;
  let sigla = m[1].toUpperCase();
  if (sigla === 'MENSAGEM') sigla = 'MSC';   // "Mensagem nº 85/2023" → MSC 85/2023
  if (sigla === 'PDC') sigla = 'PDL';        // PDC é a nomenclatura antiga do PDL
  return { sigla, numero: m[2].replace(/\./g, ''), ano: m[3] };
}

// RECURSO (REC) votado no Plenário — contra a apreciação conclusiva das
// comissões ("Recurso contra tramitação conclusiva do Projeto de Lei nº …") ou
// contra parecer terminativo. Decide o destino do projeto e ficava FORA do
// resumo (só entravam urgências e matérias aprovadas; REC era descartado) —
// 10/11/2026: "Rejeitado, simbolicamente, o Recurso 20/2024 (PL 2168/2021)" não
// aparecia. Rejeitado, prevalece a decisão da comissão; aprovado, o projeto vai
// ao Plenário. Com despacho de destino no dia ("Vai ao Senado"), vale ele.
// 'conclusivo' e 'terminativo' só quando a ementa DIZ; qualquer outro recurso (contra
// decisão da Presidência em questão de ordem…) ou ementa não lida é 'outro' — e não
// recebe frase de consequência, que seria falsa (revisão de 11/11/2026).
const tipoRecurso = ementa => (/terminativ/i.test(ementa || '') ? 'terminativo' : /conclusiv/i.test(ementa || '') ? 'conclusivo' : 'outro');
// Destino do PROJETO depois do recurso: só um roteamento concreto (Senado,
// sanção, promulgação…). "A matéria segue a tramitação inicialmente prevista" (o
// passo do REC 20/2024 rejeitado) cai em "Encaminhada (…)" e fica com a frase
// do resultado, que diz o mesmo de forma clara.
const destinoDoRecurso = (sigla, despachos) => { const d = destinoDeConclusao(sigla, despachos) || ''; return /^Encaminhada\b/.test(d) ? '' : d; };
function fraseResultadoRecurso(aprovado, tipo) {
  if (tipo !== 'conclusivo' && tipo !== 'terminativo') return '';
  if (aprovado) return 'O projeto vai à apreciação do Plenário';
  return tipo === 'terminativo' ? 'Prevalece o parecer terminativo da comissão' : 'Prevalece a apreciação conclusiva das comissões';
}

// Resumo da sessão: Dados Abertos primeiro; se a API falhar (05/11/2026: 504
// em tudo), a página da sessão no portal — que traz as matérias analisadas, o
// resultado e o "passo a passo" com o roteamento ("A matéria vai ao Senado").
async function coletarResumoSessao(dataISO) {
  let r = null, erroApi = null;
  try { r = await coletarResumoSessaoApi(dataISO); } catch (e) { erroApi = e; }
  if (r && !r.falhaApi) return r;
  try {
    const p = await coletarResumoSessaoPortal(dataISO);
    if (p.encontrouSessao || !r) {
      console.info(`[resumo] sessão de ${dataISO} lida no portal (API: ${erroApi ? erroApi.message : 'votações indisponíveis'}).`);
      return p;
    }
  } catch (e) {
    if (!r) throw erroApi || e;
  }
  return r;
}

/** Sessões deliberativas do Plenário no dia, pela agenda do portal: [{ id, nome }]. */
async function acharSessoesPortal(dataISO) {
  const br = dataISO.split('-').reverse().join('/');
  const q = encodeURIComponent(br);
  const html = await fetchHtmlCamara(`https://www.camara.leg.br/agenda?dataInicial__proxy=${q}&dataInicial=${q}&dataFinal__proxy=${q}&dataFinal=${q}&categorias=Plen%C3%A1rio`);
  if (!html) throw new Error('agenda do portal indisponível');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [], vistos = new Set();
  for (const a of doc.querySelectorAll('a[href*="evento-legislativo/"]')) {
    const id = (a.getAttribute('href').match(/evento-legislativo\/(\d+)/) || [])[1];
    const nome = (a.textContent || '').replace(/\s+/g, ' ').trim();
    if (!id || vistos.has(id) || !/Sess[ãa]o\s+Deliberativa/i.test(nome) || /N[ãa]o\s+Deliberativa/i.test(nome)) continue;
    vistos.add(id); out.push({ id, nome });
  }
  return out;
}

/** Matérias analisadas na página da sessão: [{ sigla, numero, ano, id, ementa, resultado, passos }]. */
async function materiasAnalisadasPortal(eventoId) {
  const html = await fetchHtmlCamara(`https://www.camara.leg.br/evento-legislativo/${eventoId}`);
  if (!html) throw new Error('página da sessão indisponível');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = [];
  for (const li of doc.querySelectorAll('.secao-ja-analisados li.l-pauta__item')) {
    const a = li.querySelector('a.item-pauta__proposicao');
    const m = (a?.textContent || '').replace(/\s+/g, ' ').match(/\b([A-Z]{2,4})\s+([\d.]+)\/(\d{4})/);
    if (!m) continue;
    const ementa = ((a.closest('.item-pauta')?.textContent || '').replace(a.textContent, '')).replace(/\s+/g, ' ').replace(/^\s*-\s*/, '').trim();
    const resultado = (li.querySelector('.texto-link')?.textContent || '').replace(/\s+/g, ' ').trim();
    const passos = [...li.querySelectorAll('.passo-a-passo__item p')].map(p => p.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const id = ((a.getAttribute('href') || '').match(/idProposicao=(\d+)/) || [])[1] || null;
    out.push({ sigla: m[1].toUpperCase(), numero: m[2].replace(/\./g, ''), ano: m[3], id, ementa, resultado, passos });
  }
  return out;
}

/** Mesmo formato de coletarResumoSessaoApi, a partir do portal. */
async function coletarResumoSessaoPortal(dataISO) {
  const sessoes = await acharSessoesPortal(dataISO);
  if (!sessoes.length) return { encontrouSessao: false };
  const materias = (await Promise.all(sessoes.map(s => materiasAnalisadasPortal(s.id)))).flat();
  const aprovada = m => /^aprovad/i.test(m.resultado);

  const urgencias = [], vistosU = new Set();
  for (const m of materias.filter(m => m.sigla === 'REQ' && aprovada(m) && /urg[êe]ncia/i.test(m.ementa))) {
    const ref = extrairRefProposicao(m.ementa);
    if (ref) {
      const k = `${ref.sigla}-${ref.numero}-${ref.ano}`;
      if (vistosU.has(k)) continue;
      vistosU.add(k);
      let ementa = '';
      try { ementa = (await resolveProposicaoBusca(ref.sigla, ref.numero, ref.ano)).ementa || ''; } catch (_) {}
      urgencias.push({ ...ref, ementa, resolvido: true });
    } else {
      urgencias.push({ sigla: 'REQ', numero: m.numero, ano: m.ano, ementa: m.ementa, resolvido: false });
    }
  }

  const concluidos = [], vistosC = new Set();
  for (const m of materias) {
    if (/^(REQ|REC)$/.test(m.sigla) || !aprovada(m)) continue;
    const k = `${m.sigla}-${m.numero}-${m.ano}`;
    if (vistosC.has(k)) continue;
    vistosC.add(k);
    concluidos.push({ sigla: m.sigla, numero: m.numero, ano: m.ano, id: m.id, ementa: m.ementa, destino: destinoDeConclusao(m.sigla, m.passos) || '' });
  }

  // Recursos votados (aprovados OU rejeitados): o projeto alvo vem da ementa do REC.
  const recursos = [], vistosR = new Set();
  for (const m of materias.filter(m => m.sigla === 'REC' && /^(aprovad|rejeitad)/i.test(m.resultado))) {
    const k = `${m.numero}/${m.ano}`;
    if (vistosR.has(k)) continue;
    vistosR.add(k);
    const alvo = extrairRefProposicao(m.ementa);
    let ementa = '';
    if (alvo) { try { ementa = (await resolveProposicaoBusca(alvo.sigla, alvo.numero, alvo.ano)).ementa || ''; } catch (_) {} }
    recursos.push({ numero: m.numero, ano: m.ano, alvo, ementa: ementa || m.ementa, aprovado: /^aprovad/i.test(m.resultado),
      tipo: tipoRecurso(m.ementa), destino: destinoDoRecurso(alvo?.sigla || 'PL', m.passos) });
  }
  return { encontrouSessao: true, urgencias, concluidos, recursos, semProposicao: 0, fonte: 'portal' };
}

async function coletarResumoSessaoApi(dataISO) {
  const sessoes = await acharSessoesDeliberativas(dataISO);
  if (!sessoes.length) return { encontrouSessao: false };

  // Junta as votações de todas as sessões deliberativas do dia.
  const votacoes = [];
  let falhaApi = false;
  for (const ev of sessoes) {
    try {
      const j = await fetchJsonCamara(`${API_BASE}/eventos/${ev.id}/votacoes`);
      votacoes.push(...(j.dados || []));
    } catch (_) { falhaApi = true; }
  }
  if (falhaApi && !votacoes.length) return { encontrouSessao: true, urgencias: [], concluidos: [], semProposicao: 0, falhaApi: true };

  // --- Urgências aprovadas (REQ) → PL correspondente (via ementa do REQ) ---
  const urgVot = votacoes
    .filter(v => v.aprovacao === 1 && /Requerimento\s+de\s+Urg[êe]ncia/i.test(v.descricao || '') && /^REQ\b/.test(v.proposicaoObjeto || ''))
    .sort(_ascVot);
  const urgRaw = await _mapLimit(urgVot, 4, async v => {
    // Referência do próprio REQ, para degradação graciosa (nunca perder a urgência).
    const reqRef = extrairRefProposicao(v.proposicaoObjeto || '') ||
      (m => m ? { sigla: m[1].toUpperCase(), numero: m[2].replace(/\./g, ''), ano: m[3] } : null)
        (String(v.proposicaoObjeto || '').match(/\b(REQ|REC)\s+([\d.]+)\/(\d{4})\b/i));
    let reqEmenta = '';
    try {
      const det = await fetchJsonCamara(`${API_BASE}/proposicoes/${_idDeUri(v.uriProposicaoObjeto)}`);
      reqEmenta = det.dados?.ementa || '';
      const ref = extrairRefProposicao(reqEmenta);
      if (ref) {
        let ementa = '';
        try {
          const pl = await fetchJsonCamara(`${API_BASE}/proposicoes?siglaTipo=${ref.sigla}&numero=${ref.numero}&ano=${ref.ano}`);
          ementa = pl.dados?.[0]?.ementa || '';
        } catch (_) {}
        return { ...ref, ementa, resolvido: true };
      }
    } catch (_) {}
    // Não localizamos o projeto alvo: mantemos a urgência na lista, identificada
    // pelo próprio requerimento e sua ementa (que descreve a matéria).
    return {
      sigla: reqRef?.sigla || 'REQ', numero: reqRef?.numero || '', ano: reqRef?.ano || '',
      ementa: reqEmenta, resolvido: false,
    };
  });
  const urgencias = [];
  const vistos = new Set();
  for (const u of urgRaw.filter(Boolean)) {
    const k = `${u.sigla}-${u.numero}-${u.ano}`;
    if (!vistos.has(k)) { vistos.add(k); urgencias.push(u); }
  }

  // --- Matérias concluídas + destino (DETECÇÃO GUIADA PELO DESPACHO OFICIAL) ---
  // Candidatas: toda proposição (não-REQ) votada e aprovada no evento. Uma
  // matéria só entra se sua tramitação registra, no dia, um despacho de
  // conclusão ("A matéria vai à/ao …", promulgação, sanção, Senado ou à comissão
  // para Redação Final). Isso é rito-agnóstico: PL, PLP, PEC, PDL, PRC, MPV, com
  // RF votada no Plenário ou remetida a comissão — sem depender do texto da
  // votação (que varia por rito).
  const votadasAsc = votacoes.filter(v => v.aprovacao === 1).sort(_ascVot);
  const propsPorVot = await _mapLimit(votadasAsc, 4, v => propsDaVotacao(v));
  // Votação aprovada (fora as urgências) sem proposição identificada: a matéria
  // ainda não pôde entrar — o bot segura o resumo por ela, como pelo destino.
  const semProposicao = votadasAsc.filter((v, i) => !urgVot.includes(v) && !(propsPorVot[i] || []).length).length;
  const candidatas = [];
  const vistosC = new Set();
  for (const p of propsPorVot.flat()) {
    if (!p || /^(REQ|REC)$/i.test(p.sigla)) continue;   // urgências são o bloco de cima
    const k = `${p.sigla}-${p.numero}-${p.ano}`;
    if (vistosC.has(k)) continue;
    vistosC.add(k);
    candidatas.push(p);
  }
  // Janela do dia da sessão (+1 dia para sessões que viram a madrugada). NÃO usa
  // ">= dataISO": isso puxava despachos de dias MUITO posteriores (ex.: PDL
  // "Transformado no Decreto Legislativo" 15 dias depois) e trocava o destino da
  // sessão ("Vai ao Senado") pelo desfecho futuro ("Promulgada").
  const proxDia = (() => { const d = new Date(dataISO + 'T00:00:00'); d.setDate(d.getDate() + 1); return d.toISOString().slice(0, 10); })();
  const noDia = t => { const dia = String(t.dataHora || '').slice(0, 10); return dia === dataISO || dia === proxDia; };
  const concluidos = (await _mapLimit(candidatas, 4, async c => {
    let trs = [];
    try { trs = (await fetchJsonCamara(`${API_BASE}/proposicoes/${c.id}/tramitacoes`)).dados || []; } catch (_) {}
    const despachos = trs.filter(noDia).map(t => t.despacho || '');
    const destino = destinoDeConclusao(c.sigla, despachos) || '';
    // Matéria APROVADA no dia entra mesmo sem despacho de conclusão registrado
    // (a tramitação demora mais que a votação para publicar — o resumo do bot
    // roda minutos após o fim da ODD e perdia o mérito recém-aprovado). A seta
    // de destino segue condicionada ao despacho oficial.
    let ementa = '';
    try { ementa = (await fetchJsonCamara(`${API_BASE}/proposicoes/${c.id}`)).dados?.ementa || ''; } catch (_) {}
    return { ...c, ementa, destino };
  })).filter(Boolean);

  // --- Recursos (REC) votados: aprovados OU rejeitados; a última votação de cada um vale ---
  const ultimaPorRec = new Map();
  for (const v of votacoes.slice().sort(_ascVot)) {
    const m = String(v.proposicaoObjeto || '').match(/^\s*REC\s+([\d.]+)\/(\d{4})\b/i);
    // Só a votação DO RECURSO ("Aprovado/Rejeitado o Recurso nº …"), com resultado
    // registrado: requerimento de retirada de pauta ou de adiamento sobre o mesmo REC
    // não é o recurso (revisão de 11/11/2026).
    if (!m || !/^\s*(?:Aprovad|Rejeitad)[oa]\s+o\s+Recurso\b/i.test(v.descricao || '') || (v.aprovacao !== 0 && v.aprovacao !== 1)) continue;
    ultimaPorRec.set(`${m[1].replace(/\./g, '')}/${m[2]}`, { v, numero: m[1].replace(/\./g, ''), ano: m[2] });
  }
  const recursos = await _mapLimit([...ultimaPorRec.values()], 4, async ({ v, numero, ano }) => {
    let ementaRec = '';
    try { ementaRec = (await fetchJsonCamara(`${API_BASE}/proposicoes/${_idDeUri(v.uriProposicaoObjeto)}`)).dados?.ementa || ''; } catch (_) {}
    const alvo = extrairRefProposicao(ementaRec);
    let ementa = '', destino = '';
    if (alvo) {
      try {
        const p = (await fetchJsonCamara(`${API_BASE}/proposicoes?siglaTipo=${alvo.sigla}&numero=${alvo.numero}&ano=${alvo.ano}`)).dados?.[0];
        ementa = p?.ementa || '';
        if (p?.id) {
          const trs = (await fetchJsonCamara(`${API_BASE}/proposicoes/${p.id}/tramitacoes`)).dados || [];
          destino = destinoDoRecurso(alvo.sigla, trs.filter(noDia).map(t => t.despacho || ''));
        }
      } catch (_) {}
    }
    return { numero, ano, alvo, ementa: ementa || ementaRec, aprovado: v.aprovacao === 1, tipo: tipoRecurso(ementaRec), destino };
  });

  return { encontrouSessao: true, urgencias, concluidos, recursos, semProposicao };
}

// Apelido da matéria a partir do item da pauta correspondente (casado por
// sigla/número/ano do projeto — para requerimento, o projeto urgenciado). Vazio
// se a matéria não estiver na pauta ou o item ainda não tiver apelido.
function apelidoDaPautaPorRef(sigla, numero, ano) {
  const alvo = `${String(sigla || '').toUpperCase()}-${String(numero || '').replace(/\./g, '')}-${ano}`;
  for (const it of (state.pauta?.itens || [])) {
    const a = _alvoItem(it);
    const k = `${String(a.sigla || '').toUpperCase()}-${String(a.numero || '').replace(/\./g, '')}-${a.ano}`;
    if (k === alvo) {
      const ap = (it.apelido || it.analise?.apelido || '').trim();
      if (ap) return ap;
    }
  }
  return '';
}

// Apelido direto do nó de análises (Firebase), por chave da matéria — cobre a
// rota do BOT (worker), em que as análises dos itens ainda não foram carregadas
// na memória, e matéria com análise que nem está na pauta em uso.
async function apelidoDeAnalisePorRef(sigla, numero, ano) {
  const chave = `${String(sigla || '').toUpperCase()}-${String(numero || '').replace(/\./g, '')}-${ano}`;
  try {
    const r = await fetch(`${FIREBASE_URL}/analises_pauta/${encodeURIComponent(chave)}.json`);
    if (!r.ok) return '';
    const nos = await r.json();
    if (!nos || typeof nos !== 'object') return '';
    let melhor = null;
    for (const a of Object.values(nos)) {
      if (!a?.apelido) continue;
      const t = a.editadoEm || a.geradoEm || '';
      if (!melhor || t > (melhor.editadoEm || melhor.geradoEm || '')) melhor = a;
    }
    return (melhor?.apelido || '').trim();
  } catch (_) { return ''; }
}

async function montarMensagemResumo(urgencias, concluidos, dataISO, recursos = []) {
  const b = s => `*${s}*`;   // negrito do WhatsApp (o "*" final não pode vir após espaço)
  // Cabeçalho com a DATA DA SESSÃO (não o período da pauta — o resumo é do dia).
  const dataBR = dataISO ? dataISO.split('-').reverse().join('/') : dataPautaCurta();
  const linhas = [`${b(`📌 Matérias apreciadas no Plenário da Câmara dos Deputados – ${dataBR}`)} `, ''];
  // Prefere o APELIDO do SisPode: do item da pauta em uso; senão do nó de
  // análises; só então a ementa da API como reserva.
  const descr = async (sigla, numero, ano, ementa) => {
    const t = apelidoDaPautaPorRef(sigla, numero, ano)
      || await apelidoDeAnalisePorRef(sigla, numero, ano)
      || ementaTextoResumo(ementa);
    return t ? ` (${t})` : '';
  };
  for (const u of urgencias) {
    const rotulo = (u.resolvido === false)
      ? 'Urgência aprovada'                                     // alvo não localizado: não perdemos o item
      : `Urgência ao ${tipoLabel(u.sigla)} ${u.numero}/${u.ano}`;
    linhas.push(`▪️ ${b(rotulo)}${await descr(u.sigla, u.numero, u.ano, u.ementa)}`);
  }
  for (const r of recursos || []) {
    const alvo = r.alvo ? ` (${tipoLabel(r.alvo.sigla)} ${r.alvo.numero}/${r.alvo.ano})` : '';
    const desc = r.alvo ? await descr(r.alvo.sigla, r.alvo.numero, r.alvo.ano, r.ementa) : '';
    const consequencia = r.destino || fraseResultadoRecurso(r.aprovado, r.tipo);
    linhas.push(`▪️ ${b(`Recurso ${r.numero}/${r.ano}${alvo} ${r.aprovado ? 'aprovado' : 'rejeitado'}`)}${desc}${consequencia ? ` ➡️ ${consequencia}` : ''}`);
  }
  for (const c of concluidos) {
    const seta = c.destino ? ` ➡️ ${c.destino}` : '';
    linhas.push(`▪️ ${b(`${tipoLabel(c.sigla)} ${c.numero}/${c.ano}`)}${await descr(c.sigla, c.numero, c.ano, c.ementa)}${seta}`);
  }
  return linhas.join('\n');
}

async function copiarResumoSessao() {
  if (!state.pauta) return;
  const dataISO = dataPautaISO();
  if (!dataISO) { mostrarToast('Não consegui identificar a data da pauta para buscar a sessão.', 'aviso'); return; }
  mostrarToast('Buscando resultados da sessão na Câmara…', 'info');
  let res;
  try { res = await coletarResumoSessao(dataISO); }
  catch (e) { mostrarToast('Erro ao buscar os resultados: ' + e.message, 'erro'); return; }
  if (!res.encontrouSessao) { mostrarToast(`Nenhuma sessão deliberativa do Plenário encontrada em ${dataPautaCurta()}.`, 'aviso'); return; }
  if (!res.urgencias.length && !res.concluidos.length && !(res.recursos || []).length) { mostrarToast('A sessão não tem matérias apreciadas registradas (ainda).', 'aviso'); return; }
  // Garante o apelido dos itens da pauta — o resumo usa o apelido (não a ementa)
  // quando a matéria está na pauta.
  try { await prepararApelidos(state.pauta.itens || []); } catch (_) {}
  const texto = await montarMensagemResumo(res.urgencias, res.concluidos, dataISO, res.recursos || []);
  const ok = await copiarParaAreaTransferencia(texto);
  const tot = res.urgencias.length + res.concluidos.length + (res.recursos || []).length;
  mostrarToast(
    ok ? `✓ Resumo da sessão (${tot} matéria(s)) copiado — cole no WhatsApp.`
       : 'Não foi possível copiar automaticamente. Verifique se a aba está ativa e tente de novo.',
    ok ? 'sucesso' : 'erro');
}

// ============================================================
//  EXPORTAÇÃO PARA WORD (.docx) — mesmo conteúdo do PDF
// ============================================================
async function carregarLogoBytes() {
  try {
    const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL)
      ? chrome.runtime.getURL('icons/podemos-logo.png') : 'icons/podemos-logo.png';
    const r = await fetch(url);
    if (!r.ok) return null;
    return new Uint8Array(await r.arrayBuffer());
  } catch (_) { return null; }
}

// Converte um trecho (com **negrito** e [[N]]tamanho[[/]]) em TextRuns do Word.
function runsInlineDocx(texto, baseHalfPt) {
  const { TextRun } = docx;
  const runs = [];
  const pushBold = (txt, sizeHp) => {
    const re = /\*\*([^*]+)\*\*/g; let l = 0, m;
    while ((m = re.exec(txt)) !== null) {
      if (m.index > l) runs.push(new TextRun({ text: txt.slice(l, m.index), size: sizeHp }));
      runs.push(new TextRun({ text: m[1], bold: true, size: sizeHp }));
      l = m.index + m[0].length;
    }
    if (l < txt.length) runs.push(new TextRun({ text: txt.slice(l), size: sizeHp }));
  };
  const sizeRe = /\[\[(10\.5|12|14|16)\]\]([\s\S]*?)\[\[\/\]\]/g;
  let last = 0, m;
  while ((m = sizeRe.exec(texto)) !== null) {
    if (m.index > last) pushBold(texto.slice(last, m.index), baseHalfPt);
    pushBold(m[2], Math.round(parseFloat(m[1]) * 2));   // pt → meios-pontos (10,5 → 21)
    last = m.index + m[0].length;
  }
  if (last < texto.length) pushBold(texto.slice(last), baseHalfPt);
  if (!runs.length) runs.push(new TextRun({ text: '', size: baseHalfPt }));
  return runs;
}

// Converte a nota em HTML (editor Quill) em parágrafos do Word. Anda pelos
// blocos (p, h2/h3, li) e pelos inline (strong/em/span[font-size]).
function htmlParaDocx(html) {
  const { Paragraph, TextRun, AlignmentType } = docx;
  const L15 = { line: 360, lineRule: 'auto' };
  const BASE = 24;   // 12pt em meios-pontos
  const alinhar = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');

  // pt (ex.: "14pt") → meios-pontos; px como reserva (1pt ≈ 1.333px).
  const tamHalfPt = (styleFontSize) => {
    if (!styleFontSize) return null;
    const mpt = styleFontSize.match(/([\d.]+)\s*pt/i);
    if (mpt) return Math.round(parseFloat(mpt[1]) * 2);
    const mpx = styleFontSize.match(/([\d.]+)\s*px/i);
    if (mpx) return Math.round((parseFloat(mpx[1]) / 1.3333) * 2);
    return null;
  };

  // Gera TextRuns andando recursivamente nos nós inline, herdando negrito/itálico/tamanho.
  const runsDe = (node, herda) => {
    const runs = [];
    node.childNodes.forEach(ch => {
      if (ch.nodeType === 3) {   // texto
        const txt = ch.textContent;
        if (txt) runs.push(new TextRun({ text: txt, bold: herda.bold, italics: herda.italic, size: herda.size }));
        return;
      }
      if (ch.nodeType !== 1) return;
      const tag = ch.tagName.toLowerCase();
      if (tag === 'br') { runs.push(new TextRun({ break: 1 })); return; }
      const novo = { ...herda };
      if (tag === 'strong' || tag === 'b') novo.bold = true;
      if (tag === 'em' || tag === 'i') novo.italic = true;
      const fs = tamHalfPt(ch.style?.fontSize);
      if (fs) novo.size = fs;
      runs.push(...runsDe(ch, novo));
    });
    return runs;
  };

  const alignDe = el => alinhar[(el.style?.textAlign || '').toLowerCase()] || AlignmentType.JUSTIFIED;
  const out = [];
  const blocos = doc.body.querySelectorAll(':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > ul, :scope > ol, :scope > blockquote');
  blocos.forEach(el => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'ul' || tag === 'ol') {
      el.querySelectorAll(':scope > li').forEach(li => {
        const runs = runsDe(li, { bold: false, italic: false, size: BASE });
        out.push(new Paragraph({ bullet: { level: 0 }, alignment: AlignmentType.JUSTIFIED, spacing: { after: 40, ...L15 }, children: runs.length ? runs : [new TextRun({ text: '', size: BASE })] }));
      });
      return;
    }
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      out.push(new Paragraph({ spacing: { before: 220, after: 60, ...L15 }, children: [new TextRun({ text: (el.textContent || '').trim(), bold: true, size: 26, color: '155724' })] }));
      return;
    }
    const runs = runsDe(el, { bold: false, italic: false, size: BASE });
    out.push(new Paragraph({ alignment: alignDe(el), spacing: { after: 140, ...L15 }, children: runs.length ? runs : [new TextRun({ text: '', size: BASE })] }));
  });
  if (!out.length) out.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
  return out;
}

// Converte a nota (Markdown com nossos marcadores) em parágrafos do Word.
function mdParaDocx(md) {
  const { Paragraph, TextRun, AlignmentType } = docx;
  const L15 = { line: 360, lineRule: 'auto' };
  const BASE = 24;   // 12pt (meios-pontos) — fonte padrão da nota
  const alinhar = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED };
  const texto = reescoparTamanho(encurtarProposicoes(mdSemAcolhimento(md || '')))
    .replace(/^(#{1,3}[ \t].+)\n(?!\n)/gm, '$1\n\n');   // título sempre em bloco próprio
  const out = [];
  for (const bloco of texto.split(/\n{2,}/)) {
    let b = bloco.trim();
    if (!b) continue;
    // Tira o marcador de alinhamento ANTES de detectar o título — senão um
    // título justificado (ex.: nota toda justificada) viraria parágrafo com "##".
    let alignment = AlignmentType.JUSTIFIED;
    const am = b.match(/^\[\[(left|center|right|justify)\]\]\s*/i);
    if (am) { alignment = alinhar[am[1].toLowerCase()]; b = b.slice(am[0].length); }
    const h = b.match(/^(#{1,3})\s+(.+)$/);
    if (h) {
      out.push(new Paragraph({ spacing: { before: 220, after: 60, ...L15 }, children: [new TextRun({ text: h[2].replace(/\*\*/g, '').trim(), bold: true, size: 26, color: '155724' })] }));
      continue;
    }
    const linhas = b.split(/\n/);
    if (linhas.length && linhas.every(l => /^\s*[-*]\s+/.test(l))) {
      for (const l of linhas) out.push(new Paragraph({ bullet: { level: 0 }, alignment: AlignmentType.JUSTIFIED, spacing: { after: 40, ...L15 }, children: runsInlineDocx(l.replace(/^\s*[-*]\s+/, ''), BASE) }));
      continue;
    }
    out.push(new Paragraph({ alignment, spacing: { after: 140, ...L15 }, children: runsInlineDocx(b.replace(/\n/g, ' '), BASE) }));
  }
  if (!out.length) out.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
  return out;
}

async function exportarDocx() {
  if (!state.pauta) return;
  if (typeof docx === 'undefined') { mostrarToast('Biblioteca de exportação Word não carregada.', 'erro'); return; }
  const itens = state.selecionados.size
    ? state.pauta.itens.filter(it => state.selecionados.has(it.chave))
    : state.pauta.itens;
  if (!itens.length) { mostrarToast('Nenhum item selecionado para o Word.', 'aviso'); return; }

  mostrarToast('Gerando documento Word…', 'info');
  try { await carregarConfig(); } catch (_) {}
  try { await prepararApelidos(itens); } catch (_) {}

  const {
    Document, Paragraph, TextRun, Packer, BorderStyle,
    Table, TableRow, TableCell, WidthType, AlignmentType, ImageRun, VerticalAlign,
    TableOfContents, HeadingLevel, PageBreak, Footer, PageNumber,
  } = docx;

  // Rodapé com o número da página (campo PAGE, centralizado — igual ao PDF). O
  // campo PAGE é recalculado pelo Word a cada renderização, sozinho, sem F9 nem
  // prompt (diferente dos campos de índice); funciona em qualquer visualizador.
  const rodapePagina = new Footer({ children: [new Paragraph({
    alignment: AlignmentType.CENTER,
    children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '888888' })],
  })] });
  const L15 = { line: 360, lineRule: 'auto' };
  const NB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const SEM_BORDA = { top: NB, bottom: NB, left: NB, right: NB, insideHorizontal: NB, insideVertical: NB };
  const renumerar = itens.length < (state.pauta.itens?.length || 0);   // subconjunto → índice começa em 1
  const num = (it, i) => ((renumerar ? i + 1 : (it.ordem ?? i + 1)) + '. ');
  const placeholder = st => st === 'erro' ? 'Falha ao gerar análise.' : st === 'gerando' ? 'Análise em processamento.' : 'Análise não gerada.';
  const logoBytes = await carregarLogoBytes();
  const nomePauta = state.pauta.nome || state.pauta.titulo || 'Pauta de Plenário';
  const filhos = [];

  // Cabeçalho institucional: [vazio | título centralizado | logo]
  filhos.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, borders: SEM_BORDA,
    rows: [new TableRow({ children: [
      new TableCell({ width: { size: 18, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({})] }),
      new TableCell({ width: { size: 64, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { ...L15 }, children: [new TextRun({ text: 'Pauta de Plenário', bold: true, size: 28, color: '003c1f' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { ...L15 }, children: [new TextRun({ text: 'Liderança do Podemos na Câmara dos Deputados', size: 20, color: '003c1f' })] }),
      ] }),
      new TableCell({ width: { size: 18, type: WidthType.PERCENTAGE }, borders: SEM_BORDA, verticalAlign: VerticalAlign.CENTER, children: [
        logoBytes ? new Paragraph({ alignment: AlignmentType.RIGHT, children: [new ImageRun({ data: logoBytes, type: 'png', transformation: { width: 104, height: 47 } })] }) : new Paragraph({}),
      ] }),
    ] })],
  }));
  filhos.push(new Paragraph({ spacing: { before: 40, after: 120 }, border: { bottom: { color: '00A859', space: 1, style: BorderStyle.SINGLE, size: 12 } }, children: [] }));
  filhos.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 220, ...L15 }, children: [new TextRun({ text: `${nomePauta} · ${itens.length} item(ns)`, italics: true, size: 16, color: '6b7280' })] }));

  // Índice: SUMÁRIO NATIVO DO WORD (campo TOC), não mais um índice "manual".
  // Por que mudou: o índice manual usava um campo PAGEREF por linha; a Microsoft
  // documenta que campos PAGEREF avulsos NÃO são recalculados de forma confiável
  // ao abrir (mostram "1" até um F9) — era a causa do "tudo página 1". Já o campo
  // TOC é o mecanismo nativo de sumário: o Word o repagina como um bloco só ao
  // abrir/atualizar e exibe o botão "Atualizar Sumário". Os itens são cabeçalhos
  // Heading 1; "TOC \o 1-1 \h" monta cada linha (título clicável + nº de página).
  // Obs.: nº de página no Word depende do motor de layout do Word — nenhum
  // gerador de .docx (navegador) tem como pré-calcular a paginação do Word; por
  // isso o índice paginado 100% garantido continua sendo o do PDF.
  const legParts = [];
  if (itens.some(it => it.enriquecimento?.autoriaPodemos && it.enriquecimento?.autoriaPrincipalPodemos !== false)) legParts.push('A = Autoria do Podemos');
  if (itens.some(it => it.enriquecimento?.autoriaPodemos && it.enriquecimento?.autoriaPrincipalPodemos === false)) legParts.push('CA = Coautoria do Podemos');
  if (itens.some(it => (it.enriquecimento?.apensadosPodemos || []).length)) legParts.push('AP = Autoria do Podemos em apensado');
  if (itens.some(it => relatoriaPodemos(it))) legParts.push('R = Relatoria do Podemos em Plenário');
  filhos.push(new Paragraph({ spacing: { before: 60, after: 40, ...L15 }, children: [new TextRun({ text: 'Índice', bold: true, size: 22, color: '003c1f' })] }));
  if (legParts.length) filhos.push(new Paragraph({ spacing: { after: 40, ...L15 }, children: [new TextRun({ text: legParts.join(' · '), italics: true, size: 14, color: '6b7280' })] }));
  filhos.push(new Paragraph({ spacing: { after: 120, ...L15 }, children: [new TextRun({ text: 'Para carregar os números de página: clique com o botão direito no índice → "Atualizar campo" (ou selecione tudo e tecle F9). No PDF o índice já sai paginado.', italics: true, size: 14, color: '6b7280' })] }));
  filhos.push(new TableOfContents('Índice', { hyperlink: true, headingStyleRange: '1-1' }));
  filhos.push(new Paragraph({ children: [new PageBreak()] }));

  // Itens — o título é um cabeçalho Heading 1 (é o que o campo TOC coleta).
  itens.forEach((it, i) => {
    filhos.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 360, after: 40, ...L15 },
      border: { bottom: { color: 'cccccc', space: 1, style: BorderStyle.SINGLE, size: 6 } },
      children: [
        new TextRun({ text: num(it, i) + tituloComApelido(it), bold: true, size: 26, color: '003c1f' }),
      ],
    }));
    const metaParts = [];
    const autor = it.autorTexto || (it.enriquecimento?.autores || []).map(a => a.nome).filter(Boolean).join(', ') || '';
    if (autor) metaParts.push('Autor: ' + autor);
    if (it.relator) metaParts.push(`Relator: ${textoRelator(it.relator)}`);
    if (metaParts.length) filhos.push(new Paragraph({ spacing: { after: 20, ...L15 }, children: [new TextRun({ text: metaParts.join(' · '), size: 16, color: '555555' })] }));
    const badges = [];
    if (it.enriquecimento?.autoriaPodemos) badges.push(`★ ${rotuloAutoriaPodemos(it)} Podemos`);
    (it.enriquecimento?.apensadosPodemos || []).forEach(ap => badges.push(`Apensado Podemos: ${ap.siglaTipo} ${ap.numero}/${ap.ano}`));
    if (relatoriaPodemos(it)) badges.push('Relatoria Podemos em Plenário');
    if (badges.length) filhos.push(new Paragraph({ spacing: { after: 20, ...L15 }, children: [new TextRun({ text: badges.join('   |   '), bold: true, size: 16, color: '02484d' })] }));
    const resp = it.analista || it.analise?.analista || '';
    if (resp) filhos.push(new Paragraph({ spacing: { after: 40, ...L15 }, children: [new TextRun({ text: 'Responsável: ', bold: true, size: 16 }), new TextRun({ text: resp, size: 16 })] }));
    if (temNota(it)) {
      const paras = notaEhHtml(it) ? htmlParaDocx(notaHtmlImpressao(it)) : mdParaDocx(notaMd(it));
      paras.forEach(p => filhos.push(p));
    } else {
      filhos.push(new Paragraph({ spacing: { ...L15 }, children: [new TextRun({ text: placeholder(it.analiseStatus), italics: true, size: 18, color: '999999' })] }));
    }
  });

  filhos.push(new Paragraph({ spacing: { before: 360 }, alignment: AlignmentType.CENTER, border: { top: { color: 'e5e7eb', space: 1, style: BorderStyle.SINGLE, size: 6 } }, children: [new TextRun({ text: 'Documento produzido pela Assessoria Técnica da Liderança do Podemos na Câmara dos Deputados', size: 14, color: '9ca3af' })] }));

  try {
    const blob = await Packer.toBlob(new Document({ features: { updateFields: true }, sections: [{ properties: {}, footers: { default: rodapePagina }, children: filhos }] }));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Pauta_Plenario_${nomePauta.replace(/[^\w]+/g, '_').slice(0, 40)}_${new Date().toISOString().slice(0, 10)}.docx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    mostrarToast('✓ Word gerado. O índice é um Sumário do Word: clique nele com o botão direito → "Atualizar campo" (ou Ctrl+A e F9) para carregar as páginas. Índice já paginado: use o PDF.', 'sucesso');
  } catch (e) {
    mostrarToast('Erro ao gerar Word: ' + e.message, 'erro');
  }
}

async function exportarPdf() {
  if (!state.pauta) return;
  // Seleção (vazio = todos). Mantém a ordem original da pauta.
  const itensExport = state.selecionados.size
    ? state.pauta.itens.filter(it => state.selecionados.has(it.chave))
    : state.pauta.itens;
  if (!itensExport.length) {
    mostrarToast('Nenhum item selecionado para o PDF.', 'aviso');
    return;
  }
  const pautaExport = { ...state.pauta, itens: itensExport };
  const renumerar = itensExport.length < (state.pauta.itens?.length || 0);   // subconjunto → índice começa em 1
  // Abre a janela já no gesto do clique (evita bloqueio de pop-up).
  const win = window.open('', '_blank', 'width=900,height=720');
  if (!win) {
    mostrarToast('Permita pop-ups para exportar o PDF.', 'aviso');
    return;
  }
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Gerando PDF…</title></head><body style="font-family:Segoe UI,Arial,sans-serif;color:#555;padding:48px;font-size:14px">Preparando os apelidos e gerando o PDF…</body></html>');
  win.document.close();

  // Gera/cacheia os apelidos (por IA, se houver chave) e carrega a logo.
  try { await carregarConfig(); } catch (_) {}
  try { await prepararApelidos(itensExport); } catch (_) {}
  if (win.closed) return;
  const logoDataUrl = await carregarLogoDataUrl();

  win.document.open();
  const optsPdf = state.pauta.notaIndividual ? { avulsa: true, meta: `Proposição fora da pauta · ${new Date().toLocaleDateString('pt-BR')}` } : {};
  win.document.write(_htmlImpressaoPautaPlenario(pautaExport, logoDataUrl, renumerar, optsPdf));
  win.document.close();

  // Paged.js pagina e calcula os nº de página do índice (target-counter).
  let impresso = false;
  const imprimir = () => { if (impresso || win.closed) return; impresso = true; try { win.focus(); win.print(); } catch (_) {} };
  win.PagedConfig = { auto: true, after: imprimir };
  const s = win.document.createElement('script');
  s.src = chrome.runtime.getURL('libs/paged.polyfill.js');
  s.onerror = imprimir;                 // imprime sem numeração se a lib falhar
  win.document.head.appendChild(s);
  setTimeout(imprimir, 30000);          // rede de segurança para pautas grandes
  mostrarToast('Gerando PDF… escolha “Salvar como PDF” na janela.', 'info');
}

// ============================================================
//  UTIL
// ============================================================


function iconeGerar() {
  return '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm1 17.93V18a1 1 0 0 0-2 0v1.93A8 8 0 0 1 4.07 13H6a1 1 0 0 0 0-2H4.07A8 8 0 0 1 11 4.07V6a1 1 0 0 0 2 0V4.07A8 8 0 0 1 19.93 11H18a1 1 0 0 0 0 2h1.93A8 8 0 0 1 13 19.93z"/></svg>';
}

function iconeEditar() {
  return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';
}

// ============================================================
//  CONFIGURAÇÕES (provedor IA)
// ============================================================
/**
 * Chave de um provedor. A configuração guardava UMA chave (a do provedor da
 * nota comum); o diálogo do parecer oferece os três provedores, então as
 * chaves passaram a ser guardadas por provedor em `chaves`. A antiga
 * `apiKey` continua valendo para o seu provedor — sem migração.
 */
function chaveDoProvedor(pid, cfg = state.config || {}) {
  return (cfg.chaves && cfg.chaves[pid]) || (cfg.provedor === pid ? cfg.apiKey : '') || '';
}

function abrirConfig() {
  const c = state.config || {};
  document.getElementById('config-provedor').value = c.provedor || 'gemini';
  document.getElementById('config-api-key').value  = chaveDoProvedor(c.provedor || 'gemini', c);
  onProvedorChange();
  popularSelectModelos(c.modelo);
  renderInteresseConfig();
  carregarServidores().then(l => { document.getElementById('config-servidores').value = l.join('\n'); }).catch(() => {});
  selecionarAbaConfig('ia');
  document.getElementById('modal-configuracoes').style.display = 'flex';
  // Havendo chave, busca a lista AO VIVO em segundo plano. A lista de reserva
  // é do dia em que o código foi escrito; deixar o analista escolher a partir
  // dela é oferecer um catálogo vencido — e foi assim que o modelo dele podia
  // ser trocado em silêncio ao salvar.
  if (c.apiKey) carregarModelos({ silencioso: true }).catch(() => {});
}

/** Grava a lista de servidores (um por linha) — vale para a equipe toda. */
async function salvarServidores() {
  const st = document.getElementById('servidores-status');
  const lista = [...new Set(document.getElementById('config-servidores').value.split('\n').map(s => s.trim()).filter(Boolean))];
  if (!lista.length) { st.textContent = 'Informe ao menos um nome.'; return; }
  st.textContent = 'Salvando…';
  try {
    const r = await fetch(SERVIDORES_PATH, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lista) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.servidores = lista;
    st.textContent = `✓ ${lista.length} servidor(es) salvos para a equipe.`;
  } catch (e) { st.textContent = 'Não foi possível salvar: ' + e.message; }
}

// Alterna entre as abas do modal de Configurações (Provedor de IA / Temas).
function selecionarAbaConfig(aba) {
  document.querySelectorAll('.config-tab-btn').forEach(b => {
    b.classList.toggle('is-active', b.getAttribute('data-config-tab') === aba);
  });
  document.querySelectorAll('[data-config-panel]').forEach(p => {
    p.style.display = p.getAttribute('data-config-panel') === aba ? '' : 'none';
  });
}

function onProvedorChange() {
  const pid = document.getElementById('config-provedor').value;
  const p   = PROVEDORES_META[pid];
  const inp = document.getElementById('config-api-key');
  inp.placeholder = p.placeholderChave;
  document.getElementById('config-hint-chave').textContent = p.hintChave;
  // Ao trocar o provedor, o campo mostra a chave guardada DELE (ou fica vazio).
  inp.value = chaveDoProvedor(pid);
  popularSelectModelos();
}

const ROTULO_FAIXA = {
  superior:         'faixa superior',
  intermediaria:    'faixa intermediária',
  economica:        'faixa econômica',
  nao_identificada: 'faixa não identificada',
  outra_modalidade: 'outra modalidade — não redige texto',
};

// Faixa que o parecer.js conheça e esta tela não cai no texto de "não
// identificada", que é justamente o caso de convenção de nomes nova. Sem isto,
// uma faixa nova quebrava a montagem inteira do seletor.
function rotuloFaixa(f) { return ROTULO_FAIXA[f] || ROTULO_FAIXA.nao_identificada; }

/**
 * Preenche o seletor de modelos.
 *
 * TRÊS COISAS QUE ESTA FUNÇÃO PRECISA FAZER, e a versão anterior não fazia:
 *
 * 1. NUNCA DESCARTAR O MODELO SALVO. A lista de reserva é fixa no código e
 *    envelhece: hoje ela só tem gemini-2.5-flash e 2.5-pro, e o
 *    gemini-3.1-flash-lite que a equipe usa não está nela. Como o <select> não
 *    aceita um valor que não existe entre as <option>, ele caía no primeiro
 *    item — e o Salvar gravava ESSE. Medido: abrir as Configurações só para
 *    conferir a chave e clicar em Salvar trocava o modelo do analista sem
 *    aviso. Agora o modelo salvo entra na lista mesmo quando não é ofertado.
 *
 * 2. DIZER A FAIXA de cada modelo. A classificação já existia e era usada só
 *    pelo Parecer; quem escolhe o modelo da análise comum é que precisa dela.
 *
 * 3. ORDENAR pela faixa, para os adequados aparecerem primeiro.
 */
function popularSelectModelos(selecionado, lista) {
  const pid = document.getElementById('config-provedor').value;
  const p   = PROVEDORES_META[pid];
  const sel = document.getElementById('config-modelo');
  const alvo = selecionado || (state.config?.provedor === pid ? state.config?.modelo : '') || '';

  const bruta = (lista && lista.length ? lista : p.modelosFallback)
    .map(m => ({ id: m.id, displayName: m.displayName || m.id }));

  // (0) modelo de imagem, voz, vídeo ou embedding fica fora da escolha, pela
  // mesma regra do Parecer: ele não redige. A lista viva do Gemini traz vários
  // deles com generateContent, e oferecê-los é oferecer uma análise que não sai.
  const modelos = bruta.filter(m => faixaDoModelo(m.id) !== 'outra_modalidade');

  // (1) o modelo salvo entra de qualquer jeito.
  if (alvo && !modelos.some(m => m.id === alvo)) {
    modelos.push({ id: alvo, displayName: alvo, naoListado: !bruta.some(m => m.id === alvo) });
  }

  // (3) ordena por faixa; dentro da faixa, o mais novo primeiro.
  const peso = { superior: 3, nao_identificada: 2, intermediaria: 1, economica: 0, outra_modalidade: -1 };
  modelos.sort((a, b) => ((peso[faixaDoModelo(b.id)] ?? 2) - (peso[faixaDoModelo(a.id)] ?? 2))
    || (versaoDoModelo(b.id) - versaoDoModelo(a.id)));

  // (2) cada opção diz a sua faixa.
  sel.innerHTML = modelos.map(m => {
    const f = faixaDoModelo(m.id);
    const extra = m.naoListado ? ', salvo — não ofertado pelo provedor agora' : '';
    return `<option value="${escapeHtml(m.id)}">${escapeHtml(m.displayName)} — ${rotuloFaixa(f)}${extra}</option>`;
  }).join('');
  if (alvo) sel.value = alvo;
  avisarFaixaModelo();
  // O seletor do Parecer de Especialista usa a mesma lista: "Automático" mais
  // os modelos, com os econômicos desabilitados e o motivo. O fixado é por provedor.
  const selP = document.getElementById('config-modelo-parecer');
  if (selP) {
    const fixado = (state.config?.modeloParecer || {})[pid] || '';
    const rk = ranquearModelos(modelos.map(m => m.id));
    selP.innerHTML = '<option value="">Automático — o melhor do provedor no momento</option>' + rk.map(m =>
      `<option value="${escapeHtml(m.id)}"${m.elegivel ? '' : ' disabled'}>${escapeHtml(m.id)} — ${ROTULO_FAIXA[m.faixa]}${m.elegivel ? '' : ' (não disponível para a NTA)'}</option>`).join('');
    selP.value = rk.some(m => m.id === fixado && m.elegivel) ? fixado : '';
  }
}

/**
 * (4) Diz o que a faixa escolhida significa para o trabalho.
 * Não impede nada: a faixa econômica é boa e barata para resumo de pauta. O
 * que ela não sustenta é a análise densa — e é isso que precisa estar dito
 * na hora da escolha, não descoberto depois numa nota fraca.
 */
function avisarFaixaModelo() {
  const el = document.getElementById('config-faixa-aviso');
  if (!el) return;
  const id = document.getElementById('config-modelo').value;
  if (!id) { el.style.display = 'none'; return; }
  const f = faixaDoModelo(id);
  const avisos = {
    superior: ['#2fcf7a', 'Faixa superior: adequada para análise densa e para a Nota Técnica Analítica (NTA).'],
    intermediaria: ['#8da3a8', 'Faixa intermediária: dá conta do resumo de pauta. Para análise densa, prefira a superior.'],
    economica: ['#d68a00', 'Faixa econômica: rápida e barata, boa para resumo de pauta. Tende a completar lacuna com o plausível, '
      + 'o que enfraquece análise densa — e a Nota Técnica Analítica (NTA) recusa rodar nesta faixa, escolhendo sozinho um modelo superior.'],
    nao_identificada: ['#8da3a8', 'Faixa não identificada pela convenção de nomes conhecida. O modelo funciona; só não dá para dizer se é adequado à análise densa.'],
    outra_modalidade: ['#d68a00', 'Este é um modelo de imagem, voz, vídeo ou embedding: ele não redige texto. '
      + 'Nenhuma análise sai com ele — troque por um modelo de texto.'],
  };
  // Faixa desconhecida desta tela não pode derrubar a montagem do seletor.
  const txt = avisos[f] || avisos.nao_identificada;
  el.style.color = txt[0];
  el.textContent = txt[1];
  el.style.display = 'block';
}

async function carregarModelos({ silencioso = false } = {}) {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim() || (silencioso ? state.config?.apiKey : '');
  const p   = PROVEDORES_META[pid];
  const stEl = document.getElementById('modelos-status');
  if (!key) {
    if (!silencioso) { stEl.textContent = 'Informe a chave primeiro.'; stEl.style.display = 'block'; }
    return;
  }
  stEl.textContent = silencioso ? 'Buscando a lista atual do provedor…' : 'Carregando modelos...';
  stEl.style.display = 'block';
  try {
    const lista = await p.listar(key);
    // A montagem passa por popularSelectModelos: é ela que preserva o modelo
    // salvo, rotula a faixa e ordena. Repetir a montagem aqui era o que fazia
    // a lista ao vivo perder essas três coisas.
    popularSelectModelos(document.getElementById('config-modelo').value || state.config?.modelo, lista);
    // Conta o que entrou no campo, não o que veio do provedor: dizer "40
    // modelos" quando o seletor mostra 22 faz procurar o que não está lá.
    const texto = lista.filter(m => faixaDoModelo(m.id) !== 'outra_modalidade');
    const sup = texto.filter(m => faixaDoModelo(m.id) === 'superior').length;
    stEl.textContent = `✓ ${texto.length} modelo(s) de texto, ${sup} de faixa superior`
      + (lista.length > texto.length ? ` (${lista.length - texto.length} de imagem, voz ou embedding ficaram de fora).` : '.');
  } catch (e) {
    // Em modo silencioso a lista de reserva já está na tela; dizer que a busca
    // falhou importa, porque o que se vê passa a ser catálogo possivelmente
    // vencido — e não o que a chave realmente oferece.
    stEl.textContent = silencioso
      ? `Não consegui buscar a lista do provedor (${e.message}). O que aparece abaixo é a lista de reserva do programa, que pode estar desatualizada.`
      : `Erro: ${e.message}`;
  }
}

async function salvarConfig() {
  const pid = document.getElementById('config-provedor').value;
  const key = document.getElementById('config-api-key').value.trim();
  const modelo = document.getElementById('config-modelo').value;
  const p = PROVEDORES_META[pid];
  if (!key) { mostrarToast('Informe a chave de API.', 'aviso'); return; }
  if (!p.regexChave.test(key)) {
    mostrarToast(`Chave inválida para ${p.label}.`, 'aviso');
    return;
  }
  const chaves = { ...((state.config || {}).chaves || {}) };
  // A chave antiga (única) entra no mapa do seu provedor, se ainda não estiver lá.
  if (state.config?.apiKey && state.config?.provedor && !chaves[state.config.provedor]) chaves[state.config.provedor] = state.config.apiKey;
  chaves[pid] = key;
  const modeloParecer = { ...((state.config || {}).modeloParecer || {}) };
  const selP = document.getElementById('config-modelo-parecer');
  if (selP) { if (selP.value) modeloParecer[pid] = selP.value; else delete modeloParecer[pid]; }
  state.config = { ...(state.config || {}), provedor: pid, apiKey: key, modelo, chaves, modeloParecer };
  delete state.config.geminiKey;
  await new Promise(r => chrome.storage.local.set({ config: state.config }, r));
  document.getElementById('modal-configuracoes').style.display = 'none';
  mostrarToast('✓ Configurações salvas', 'sucesso');
}

// ============================================================
//  REANALISAR COM IA (prompt personalizado + biblioteca)
// ============================================================
let _reanaliseItem = null;

function setReanaliseStatus(texto, cor) {
  const el = document.getElementById('reanalise-status');
  if (!el) return;
  el.textContent = texto || '';
  el.style.color = cor || 'var(--text-dim)';
}

function popularSelectPrompts(selecionadoId = '') {
  const sel = document.getElementById('reanalise-select');
  if (!sel) return;
  const opcoes = ['<option value="">— Novo / instruções avulsas —</option>'].concat(
    (state.promptsBiblioteca || []).map(p => {
      const marca = p.id === state.promptPadraoId ? ' ★ (padrão)' : '';
      return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.nome || '(sem nome)')}${marca}</option>`;
    })
  );
  sel.innerHTML = opcoes.join('');
  sel.value = selecionadoId || '';
}

// Reflete na UI o prompt selecionado no dropdown (texto, nome, botões, padrão).
function refletirSelecaoPrompt() {
  const id     = document.getElementById('reanalise-select').value;
  const chk    = document.getElementById('reanalise-padrao');
  const btnAtu = document.getElementById('btn-reanalise-atualizar');
  const btnExc = document.getElementById('btn-reanalise-excluir');
  const p = (state.promptsBiblioteca || []).find(x => x.id === id);
  if (p) {
    document.getElementById('reanalise-texto').value = p.texto || '';
    document.getElementById('reanalise-nome').value  = p.nome || '';
    btnAtu.style.display = 'inline-flex';
    btnExc.style.display = 'inline-flex';
    chk.checked = (state.promptPadraoId === p.id);
  } else {
    btnAtu.style.display = 'none';
    btnExc.style.display = 'none';
    chk.checked = false;
  }
}

async function abrirModalReanalise(it) {
  _reanaliseItem = it;
  document.getElementById('reanalise-alvo').textContent = `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}`;
  setReanaliseStatus('');
  document.getElementById('reanalise-texto').value = '';
  document.getElementById('reanalise-nome').value  = '';
  document.getElementById('reanalise-padrao').checked = false;
  document.getElementById('btn-reanalise-atualizar').style.display = 'none';
  document.getElementById('btn-reanalise-excluir').style.display = 'none';
  document.getElementById('modal-reanalise').style.display = 'flex';

  // Recarrega a biblioteca para refletir o que a equipe salvou.
  try { await carregarBibliotecaPrompts(); } catch (e) { /* usa o que houver em memória */ }
  // Pré-seleciona o prompt-padrão da equipe, se houver.
  popularSelectPrompts(state.promptPadraoId || '');
  refletirSelecaoPrompt();
}

async function salvarPromptNovo() {
  const nome  = document.getElementById('reanalise-nome').value.trim();
  const texto = document.getElementById('reanalise-texto').value.trim();
  if (!nome)  { setReanaliseStatus('Dê um nome ao prompt para salvá-lo.', '#c08400'); return; }
  if (!texto) { setReanaliseStatus('Escreva as instruções antes de salvar.', '#c08400'); return; }
  setReanaliseStatus('Salvando…');
  try {
    const salvo = await fbSalvarPrompt({ nome, texto });
    await carregarBibliotecaPrompts();
    popularSelectPrompts(salvo.id);
    refletirSelecaoPrompt();
    setReanaliseStatus('✓ Prompt salvo na biblioteca.', '#0a8a3a');
  } catch (e) {
    setReanaliseStatus('Erro ao salvar: ' + e.message, '#c0392b');
  }
}

async function atualizarPromptSelecionado() {
  const id = document.getElementById('reanalise-select').value;
  if (!id) return;
  const nome  = document.getElementById('reanalise-nome').value.trim();
  const texto = document.getElementById('reanalise-texto').value.trim();
  if (!nome || !texto) { setReanaliseStatus('Nome e instruções são obrigatórios.', '#c08400'); return; }
  const atual = (state.promptsBiblioteca || []).find(x => x.id === id);
  setReanaliseStatus('Atualizando…');
  try {
    await fbSalvarPrompt({ id, nome, texto, criadoPor: atual?.criadoPor, criadoEm: atual?.criadoEm });
    await carregarBibliotecaPrompts();
    popularSelectPrompts(id);
    refletirSelecaoPrompt();
    setReanaliseStatus('✓ Prompt atualizado.', '#0a8a3a');
  } catch (e) {
    setReanaliseStatus('Erro ao atualizar: ' + e.message, '#c0392b');
  }
}

async function excluirPromptSelecionado() {
  const id = document.getElementById('reanalise-select').value;
  if (!id) return;
  if (!confirm('Excluir este prompt da biblioteca compartilhada? Isso afeta toda a equipe.')) return;
  setReanaliseStatus('Excluindo…');
  try {
    await fbApagarPrompt(id);
    if (state.promptPadraoId === id) {
      await fbSalvarPromptPadrao(null);
      state.promptPadraoId = null;
    }
    await carregarBibliotecaPrompts();
    popularSelectPrompts('');
    document.getElementById('reanalise-texto').value = '';
    document.getElementById('reanalise-nome').value  = '';
    refletirSelecaoPrompt();
    setReanaliseStatus('Prompt excluído.', '#888');
  } catch (e) {
    setReanaliseStatus('Erro ao excluir: ' + e.message, '#c0392b');
  }
}

// Define/remove o prompt-padrão compartilhado quando a caixa é marcada.
async function onReanalisePadraoToggle() {
  const chk = document.getElementById('reanalise-padrao');
  const id  = document.getElementById('reanalise-select').value;
  if (chk.checked) {
    if (!id) {
      chk.checked = false;
      setReanaliseStatus('Salve o prompt na biblioteca antes de defini-lo como padrão.', '#c08400');
      return;
    }
    try {
      await fbSalvarPromptPadrao(id);
      state.promptPadraoId = id;
      popularSelectPrompts(id);
      setReanaliseStatus('✓ Definido como padrão da equipe.', '#0a8a3a');
    } catch (e) {
      chk.checked = false;
      setReanaliseStatus('Erro ao definir padrão: ' + e.message, '#c0392b');
    }
  } else if (state.promptPadraoId && state.promptPadraoId === id) {
    try {
      await fbSalvarPromptPadrao(null);
      state.promptPadraoId = null;
      popularSelectPrompts(id);
      setReanaliseStatus('Padrão da equipe removido.', '#888');
    } catch (e) {
      chk.checked = true;
      setReanaliseStatus('Erro ao remover padrão: ' + e.message, '#c0392b');
    }
  }
}

function executarReanalise() {
  const it = _reanaliseItem;
  if (!it) return;
  const texto = document.getElementById('reanalise-texto').value.trim();
  if (!texto) { setReanaliseStatus('Escreva instruções ou selecione um prompt salvo.', '#c08400'); return; }
  const id = document.getElementById('reanalise-select').value;
  const p  = (state.promptsBiblioteca || []).find(x => x.id === id);
  // Nome registrado na análise: o do prompt salvo (se não foi editado) ou "personalizado".
  const promptNome = (p && (p.texto || '') === texto) ? p.nome : 'personalizado';
  document.getElementById('modal-reanalise').style.display = 'none';
  gerarAnaliseItem(it, true, { instrucoesExtra: texto, promptNome });
}

// ============================================================
//  BUSCA NA PAUTA
// ============================================================
function aplicarBuscaItens() {
  const q = (document.getElementById('busca-itens').value || '').toLowerCase().trim();
  const cards = document.querySelectorAll('.an-card');
  let visiveis = 0;
  cards.forEach(card => {
    if (!q) { card.style.display = ''; visiveis++; return; }
    const it = (state.pauta?.itens || []).find(x => x.chave === card.dataset.chave);
    if (!it) { card.style.display = 'none'; return; }
    const hay = [
      it.sigla, `${it.sigla} ${it.numero}/${it.ano}`, it.chave,
      it.numero, it.ano, it.ementa, it.autorTexto,
      it.relator ? `${it.relator.nome} ${it.relator.partido} ${it.relator.uf}` : '',
      ...(it.apensadosTexto || []).map(a => `${a.sigla} ${a.numero}/${a.ano}`),
    ].join(' ').toLowerCase();
    const match = hay.includes(q);
    card.style.display = match ? '' : 'none';
    if (match) visiveis++;
  });
  // Esconde também os títulos de seção que ficaram sem itens visíveis
  document.querySelectorAll('.an-secao-titulo').forEach(h => {
    let temVisivel = false;
    let n = h.nextElementSibling;
    while (n && !n.classList.contains('an-secao-titulo')) {
      if (n.classList.contains('an-card') && n.style.display !== 'none') { temVisivel = true; break; }
      n = n.nextElementSibling;
    }
    h.style.display = temVisivel || !q ? '' : 'none';
  });
}

// ============================================================
//  BUSCA NO HISTÓRICO (pautas anteriores)
// ============================================================
let _histTimer = null;
let _histNoTexto = false;   // toggle "buscar no texto das notas"

function agendarBuscaHistorico() {
  clearTimeout(_histTimer);
  _histTimer = setTimeout(executarBuscaHistorico, 300);
}

// Carrega (uma vez) o índice do histórico: itens de todas as pautas salvas
// + a lista de chaves que têm nota. As notas completas só são puxadas quando
// a busca no texto é ativada (carregarNotasCompletas).
async function carregarHistoricoBase() {
  if (state.historico.indice) return state.historico.indice;
  const [rp, rn] = await Promise.all([
    fetch(`${FIREBASE_URL}/pautas.json?shallow=false`),
    fetch(`${FIREBASE_URL}/analises_pauta.json?shallow=true`),
  ]);
  const pautas = rp.ok ? await rp.json() : null;
  const notas  = rn.ok ? await rn.json() : null;
  state.historico.notasShallow = notas || {};
  state.historico.indice = construirIndiceHistorico(pautas, notas);
  return state.historico.indice;
}

function construirIndiceHistorico(pautasMap, notasShallow) {
  const idx = new Map();   // chave -> { chave, sigla, numero, ano, ementa, autorTexto, tipoCategoria, pautas:[], temNota }
  for (const [pid, p] of Object.entries(pautasMap || {})) {
    for (const it of (p.itens || [])) {
      if (!it.chave) continue;
      let e = idx.get(it.chave);
      if (!e) {
        e = { chave: it.chave, sigla: it.sigla, numero: it.numero, ano: it.ano,
              ementa: it.ementa || '', autorTexto: it.autorTexto || '', tipoCategoria: it.tipoCategoria || 'projeto', pautas: [] };
        idx.set(it.chave, e);
      }
      if (it.ementa && !e.ementa) e.ementa = it.ementa;
      e.pautas.push({ id: pid, periodo: p.nome || p.periodo || p.titulo || pid, uploadedAt: p.uploadedAt });
    }
  }
  for (const e of idx.values()) e.temNota = !!(notasShallow && notasShallow[e.chave]);
  return idx;
}

async function carregarNotasCompletas() {
  if (state.historico.notasFull) return state.historico.notasFull;
  const r = await fetch(`${FIREBASE_URL}/analises_pauta.json`);
  state.historico.notasFull = r.ok ? (await r.json()) || {} : {};
  return state.historico.notasFull;
}

async function executarBuscaHistorico() {
  const cont = document.getElementById('an-historico');
  if (!cont) return;
  const q = (document.getElementById('busca-itens').value || '').toLowerCase().trim();
  if (q.length < 2) { cont.style.display = 'none'; cont.innerHTML = ''; return; }
  cont.style.display = '';
  cont.innerHTML = '<div class="an-hist-loading">Buscando no histórico…</div>';
  let indice;
  try {
    indice = await carregarHistoricoBase();
    if (_histNoTexto) await carregarNotasCompletas();
  } catch (e) {
    cont.innerHTML = `<div class="an-hist-loading">Erro ao carregar o histórico: ${escapeHtml(e.message)}</div>`;
    return;
  }
  // Se a busca mudou enquanto carregava, descarta este resultado.
  if ((document.getElementById('busca-itens').value || '').toLowerCase().trim() !== q) return;

  const naAtual = new Set((state.pauta?.itens || []).map(i => i.chave));
  const matches = [];
  for (const e of indice.values()) {
    if (naAtual.has(e.chave)) continue;   // já está na pauta aberta (listada acima)
    const metaHay = `${e.sigla} ${e.numero}/${e.ano} ${e.sigla}${e.numero} ${e.ementa} ${e.autorTexto}`.toLowerCase();
    let hit = metaHay.includes(q);
    if (!hit && _histNoTexto) {
      const versoes = state.historico.notasFull?.[e.chave];
      if (versoes) hit = Object.values(versoes).some(n =>
        (n?.markdown || '').toLowerCase().includes(q) || (n?.apelido || '').toLowerCase().includes(q));
    }
    if (hit) {
      e._ultima = e.pautas.reduce((m, p) => Math.max(m, new Date(p.uploadedAt || 0).getTime()), 0);
      matches.push(e);
    }
  }
  matches.sort((a, b) => b._ultima - a._ultima);
  renderHistorico(matches, q);
}

function renderHistorico(matches, q) {
  const cont = document.getElementById('an-historico');
  const header = `<div class="an-hist-head">
      <span class="an-hist-titulo">No histórico${matches.length ? ` (${matches.length})` : ''}</span>
      <label class="an-hist-toggle"><input type="checkbox" id="hist-no-texto" ${_histNoTexto ? 'checked' : ''}> buscar no texto das notas</label>
    </div>`;
  let body;
  if (!matches.length) {
    body = `<div class="an-hist-vazio">Nenhuma proposição de pautas anteriores corresponde a “${escapeHtml(q)}”.</div>`;
  } else {
    body = `<div class="an-hist-lista">${matches.slice(0, 60).map(e => {
      const quando = [...new Set(e.pautas
        .slice().sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0))
        .map(p => p.periodo))].slice(0, 3).map(escapeHtml).join(' · ');
      return `<div class="an-hist-item" data-chave="${escapeHtml(e.chave)}">
        <div class="an-hist-item-tit">${escapeHtml(tipoLabel(e.sigla) + ' ' + e.numero + '/' + e.ano)}${e.temNota ? '<span class="an-hist-nota">nota</span>' : ''}</div>
        ${e.ementa ? `<div class="an-hist-item-em">${escapeHtml(e.ementa.slice(0, 150))}</div>` : ''}
        <div class="an-hist-item-meta">apareceu em: ${quando || '—'}</div>
      </div>`;
    }).join('')}${matches.length > 60 ? `<div class="an-hist-vazio">…e mais ${matches.length - 60}. Refine a busca.</div>` : ''}</div>`;
  }
  cont.innerHTML = header + body;
  cont.querySelector('#hist-no-texto').addEventListener('change', ev => { _histNoTexto = ev.target.checked; executarBuscaHistorico(); });
  cont.querySelectorAll('.an-hist-item').forEach(el => el.addEventListener('click', () => abrirPreviewHistorico(el.dataset.chave)));
}

// Carrega a nota mais recente (qualquer versão de parecer) de uma proposição.
async function fbCarregarNotaPorChave(chave) {
  const r = await fetch(`${FIREBASE_URL}/analises_pauta/${encodeURIComponent(chave)}.json`);
  if (!r.ok) return null;
  const versoes = await r.json();
  if (!versoes) return null;
  const arr = Object.values(versoes).filter(Boolean);
  arr.sort((a, b) => new Date(b.geradoEm || 0) - new Date(a.geradoEm || 0));
  return arr[0] || null;
}

let _histPreviewCtx = null;   // { entry, nota }

async function abrirPreviewHistorico(chave) {
  const entry = state.historico.indice?.get(chave);
  if (!entry) return;
  const corpo = document.getElementById('hist-preview-corpo');
  const titulo = document.getElementById('hist-preview-titulo');
  titulo.textContent = `${tipoLabel(entry.sigla)} ${entry.numero}/${entry.ano}`;
  corpo.innerHTML = '<div class="an-hist-loading">Carregando a nota…</div>';
  document.getElementById('modal-hist-preview').style.display = 'flex';
  let nota = null;
  try { nota = await fbCarregarNotaPorChave(chave); } catch (_) {}
  _histPreviewCtx = { entry, nota };
  const meta = nota ? `<div class="hist-preview-meta">${escapeHtml(entry.ementa || '')}</div>` : '';
  const notaCorpo = nota?.formato === 'html'
    ? sanitizarNotaHtml(nota.html || '')
    : (nota?.markdown ? renderMarkdown(mdSemAcolhimento(nota.markdown)) : '');
  corpo.innerHTML = meta + (notaCorpo
    || `<div class="an-hist-vazio">Esta proposição apareceu em pauta(s) anterior(es), mas não tem nota técnica salva.</div>`);
  // Habilita "trazer" só se houver pauta aberta e o item ainda não estiver nela
  const btnTrazer = document.getElementById('btn-hist-trazer');
  const podeTrazer = !!state.pauta && !(state.pauta.itens || []).some(it => it.chave === chave);
  btnTrazer.style.display = podeTrazer ? 'inline-flex' : 'none';
}

function abrirPautaDeOrigem() {
  const ctx = _histPreviewCtx;
  if (!ctx) return;
  const ult = ctx.entry.pautas.slice().sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0))[0];
  if (!ult) return;
  document.getElementById('modal-hist-preview').style.display = 'none';
  carregarPautaPorId(ult.id);
}

async function trazerParaPautaAtual() {
  const ctx = _histPreviewCtx;
  if (!ctx || !state.pauta) return;
  const e = ctx.entry;
  if ((state.pauta.itens || []).some(it => it.chave === e.chave)) {
    mostrarToast('Esta proposição já está na pauta atual.', 'aviso');
    return;
  }
  const novo = normalizarItem({
    ordem: null, tipoCategoria: e.tipoCategoria || 'projeto',
    sigla: e.sigla, numero: e.numero, ano: e.ano,
    ementa: e.ementa || '', autorTexto: e.autorTexto || '',
    apensadosTexto: [], relator: null, temUrgencia: false, adicionadoManualmente: true,
  });
  if (ctx.nota) { novo.analise = ctx.nota; novo.analiseStatus = 'ok'; novo.apelido = ctx.nota.apelido || ''; }
  state.pauta.itens.push(novo);
  renderizarPauta();
  enriquecerItem(novo).catch(() => {});
  marcarSujo();
  fbSalvarPauta(state.pauta).catch(err => console.warn('Firebase save falhou:', err.message));
  document.getElementById('modal-hist-preview').style.display = 'none';
  mostrarToast(`✓ ${tipoLabel(e.sigla)} ${e.numero}/${e.ano} trazido para a pauta atual`, 'sucesso');
}

// ============================================================
//  ADICIONAR / REMOVER ITENS DA PAUTA
// ============================================================
let _itemParaRemover = null;

function abrirModalAdicionar() {
  if (!state.pauta) { mostrarToast('Carregue uma pauta primeiro.', 'aviso'); return; }
  document.getElementById('add-tipo').value = 'PL';
  document.getElementById('add-numero').value = '';
  document.getElementById('add-ano').value = '';
  document.getElementById('add-ordem').value = '';
  document.getElementById('add-urgencia').value = '';
  document.getElementById('add-rf').checked = false;
  document.getElementById('add-status').textContent = '';
  atualizarCampoUrgencia();
  document.getElementById('modal-adicionar').style.display = 'flex';
}

/**
 * Reordena os itens pelo Nº na pauta, mantendo o agrupamento por seção que o
 * render usa. Estável: itens SEM número (ou empatados) preservam a posição
 * relativa que já tinham, em vez de saltarem de lugar sozinhos.
 */
function ordenarItensPorOrdem() {
  const pos = new Map(state.pauta.itens.map((it, i) => [it, i]));
  state.pauta.itens.sort((a, b) => {
    const oa = Number.isFinite(a.ordem) ? a.ordem : Infinity;   // sem número → fim
    const ob = Number.isFinite(b.ordem) ? b.ordem : Infinity;
    return oa !== ob ? oa - ob : pos.get(a) - pos.get(b);
  });
}

/** O campo do projeto urgenciado só faz sentido para requerimento; a marca de
 *  Redação Final, para os demais tipos (REQ e REC não têm redação final). */
function atualizarCampoUrgencia() {
  const tipo = document.getElementById('add-tipo').value;
  document.getElementById('add-urgencia-wrap').style.display = tipo === 'REQ' ? '' : 'none';
  document.getElementById('add-rf-wrap').style.display = /^(REQ|REC)$/.test(tipo) ? 'none' : '';
}

/** "PL 1400/2015", "Projeto de Lei nº 1.400, de 2015", "…nº 1.400/2015" →
 *  { sigla, numero, ano }. Cobre as duas grafias porque as fontes divergem: o
 *  PDF da pauta escreve "nº X, de AAAA" e a ementa da API escreve "nº X/AAAA". */
function detectarProjetoUrgenciado(texto) {
  const t = String(texto || '');
  const sigla = /\b(PL|PLP|PEC|PDL|PDC|MPV|PRC)\b\s*\.?\s*n?[º°.]*\s*([\d.]+)(?:-[A-Z]+)?\s*[\/,]?\s*(?:de\s*)?(\d{4})\b/i.exec(t);
  if (sigla) return { sigla: sigla[1].toUpperCase(), numero: limpaNumero(sigla[2]), ano: sigla[3] };
  const porExtenso = TIPOS_PROPOSICAO.slice().sort((a, b) => b.prefixo.length - a.prefixo.length)
    .map(tp => ({ tp, m: new RegExp(tp.prefixo + '\\s+n[º°o]?\\.?\\s*([\\d.]+)(?:-[A-Z]+)?\\s*(?:[\\/,]|\\s*,?\\s*de)\\s*(\\d{4})', 'i').exec(t) }))
    .find(x => x.m);
  if (porExtenso) return { sigla: porExtenso.tp.sigla, numero: limpaNumero(porExtenso.m[1]), ano: porExtenso.m[2] };
  return null;
}

async function confirmarAdicionar() {
  const sigla  = document.getElementById('add-tipo').value;
  const numero = limpaNumero(document.getElementById('add-numero').value);
  const ano    = (document.getElementById('add-ano').value || '').trim();
  const ordem  = parseInt(document.getElementById('add-ordem').value, 10);
  const stEl   = document.getElementById('add-status');
  const ehRF   = !/^(REQ|REC)$/.test(sigla) && document.getElementById('add-rf').checked;

  if (!numero || !/^\d{4}$/.test(ano)) {
    stEl.textContent = 'Informe número e ano (4 dígitos).';
    return;
  }

  const chave = `${sigla}-${numero}-${ano}`;
  if (state.pauta.itens.some(it => it.chave === chave)) {
    stEl.textContent = 'Este item já está na pauta (para mudar a categoria, use "Recategorizar").';
    return;
  }
  // Número já usado: avisa e deixa decidir. Renumerar os demais por conta
  // própria seria pior — a numeração é a da Câmara, não nossa.
  const ocupante = !isNaN(ordem) && state.pauta.itens.find(it => it.ordem === ordem);
  if (ocupante && !confirm(
    `O nº ${ordem} da pauta já é do ${tipoLabel(ocupante.sigla)} ${ocupante.numero}/${ocupante.ano}.\n\n` +
    `Incluir assim mesmo? Os dois vão aparecer com o nº ${ordem} (nada é renumerado).`)) {
    stEl.textContent = 'Escolha outro número na pauta.';
    return;
  }

  const btn = document.getElementById('btn-confirmar-adicionar');
  btn.disabled = true;
  stEl.textContent = 'Buscando proposição na API da Câmara...';

  try {
    // REQ com homônimos (o mesmo número em vários órgãos): entra sem ementa — o projeto da urgência
    // vem do campo ao lado ou do "Vincular projeto", não da ementa de um requerimento qualquer.
    // Proposição que a Câmara ainda não registrou (matéria ainda no Senado) entra do mesmo jeito: o
    // enriquecimento a marca como "aguardando registro" e busca os dados no Senado (tratarSemRegistro).
    let semRegistro = false;
    const prop = await resolveProposicao(sigla, numero, ano).catch(e => { if (e.ambiguo) return null; if (e.naoEncontrada) { semRegistro = true; return null; } throw e; });
    // Detalhe para ementa e autor
    const det  = prop ? await fetchJson(`${API_BASE}/proposicoes/${prop.id}`) : { dados: {} };
    const dados = det.dados || {};
    const ementa = (dados.ementa || '').trim();

    // Requerimento não é analisado por si: o que interessa é o PROJETO cuja
    // urgência ele pede (é assim que o item vindo do PDF funciona, via
    // _alvoItem). O usuário pode informar o projeto; em branco, tento ler da
    // ementa — a da API costuma trazer "Requer Urgência para o Projeto de Lei
    // nº 1.400/2015".
    const ehReq = sigla === 'REQ';
    let projetoUrgenciado = null;
    if (ehReq) {
      const digitado = document.getElementById('add-urgencia').value.trim();
      projetoUrgenciado = digitado ? detectarProjetoUrgenciado(digitado) : detectarProjetoUrgenciado(ementa);
      if (digitado && !projetoUrgenciado) {
        stEl.textContent = 'Não entendi o projeto da urgência — escreva como "PL 1400/2015".';
        return;
      }
    }

    const novo = normalizarItem({
      ordem:         isNaN(ordem) ? null : ordem,
      // REC entra como 'requerimento', a mesma convenção do parser compacto —
      // não se inventa categoria nova, que ninguém mais no módulo entenderia.
      tipoCategoria: (ehReq || sigla === 'REC') ? 'requerimento' : (ehRF ? 'redacao_final' : 'projeto'),
      sigla,
      numero,
      ano,
      ementa,
      autorTexto:    '',
      apensadosTexto: [],
      relator:       null,
      temUrgencia:   false,
      ...(ehReq ? { projetoUrgenciado } : {}),
      adicionadoManualmente: true,
    });

    state.pauta.itens.push(novo);
    // O card é desenhado na ordem do ARRAY, não pelo campo `ordem` — sem
    // reordenar, o item entra no fim da seção mesmo tendo número 7. Reordenar
    // aqui é o que faz "inserir no nº 7 da pauta" significar o que diz, sem
    // reimportar o PDF (o que descartaria as análises já geradas).
    ordenarItensPorOrdem();
    renderizarPauta();
    enriquecerItem(novo).catch(e => console.warn('Enriquecimento manual falhou:', e));
    marcarSujo();
    fbSalvarPauta(state.pauta).catch(e => console.warn('Firebase save falhou:', e.message));

    document.getElementById('modal-adicionar').style.display = 'none';
    const alvo = novo.projetoUrgenciado;
    mostrarToast(`✓ ${ehRF ? 'Redação Final do ' : ''}${tipoLabel(sigla)} ${numero}/${ano} adicionad${ehRF ? 'a' : 'o'} à pauta` +
      (semRegistro ? ' — a Câmara ainda não registrou esta proposição: o item entrou como "aguardando registro"' : '') +
      (ehReq ? (alvo ? ` — urgência do ${alvo.sigla} ${alvo.numero}/${alvo.ano}`
                     : ' — projeto da urgência não identificado; use "Vincular projeto" no card') : ''),
      ehReq && !alvo ? 'aviso' : 'sucesso');
  } catch (e) {
    stEl.textContent = `Erro: ${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

// ---------- Vínculo manual do projeto da urgência (requerimentos) ----------
let _itemParaVincular = null;

function abrirVincularProjeto(it) {
  _itemParaVincular = it;
  const alvo = it.projetoUrgenciado || {};
  document.getElementById('vinc-tipo').value   = alvo.sigla || 'PL';
  document.getElementById('vinc-numero').value = alvo.numero || '';
  document.getElementById('vinc-ano').value    = alvo.ano || '';
  document.getElementById('vinc-status').textContent = '';
  document.getElementById('modal-vincular').style.display = 'flex';
}

async function confirmarVincular() {
  const it = _itemParaVincular;
  if (!it) return;
  const sigla  = document.getElementById('vinc-tipo').value;
  const numero = limpaNumero(document.getElementById('vinc-numero').value);
  const ano    = (document.getElementById('vinc-ano').value || '').trim();
  const stEl   = document.getElementById('vinc-status');
  if (!numero || !/^\d{4}$/.test(ano)) { stEl.textContent = 'Informe número e ano (4 dígitos).'; return; }

  const btn = document.getElementById('btn-confirmar-vincular');
  btn.disabled = true;
  stEl.textContent = 'Vinculando e rebuscando na API da Câmara…';

  it.projetoUrgenciado = { sigla, numero, ano };
  // Vínculo à mão vale sobre as fontes automáticas; o que elas diziam fica
  // registrado para o card mostrar se discordarem.
  const v = it.vinculo || {};
  const d = decidirVinculo({ manual: { sigla, numero, ano }, evento: v.evento || null, ficha: v.ficha || null, pdf: v.pdf || null });
  it.vinculo = { ...v, fonte: 'manual', manual: { sigla, numero, ano }, divergencia: d.divergencia };
  it.enriquecimento = { status: 'pendente' };
  marcarSujo();
  fbSalvarPauta(state.pauta).catch(e => console.warn('Firebase save falhou:', e.message));

  // Recria só este card para refletir o vínculo na linha "Urgência p/".
  const oldCard = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  if (oldCard) { const novo = renderCard(it); oldCard.replaceWith(novo); if (it.analise) renderAnaliseCard(it); }

  document.getElementById('modal-vincular').style.display = 'none';
  try {
    await enriquecerItem(it);
    mostrarToast(`✓ Vinculado a ${tipoLabel(sigla)} ${numero}/${ano}`, 'sucesso');
  } catch (e) {
    // O vínculo já foi salvo; só o rebusca falhou (ex.: API ainda fora do ar).
    mostrarToast(`Vínculo salvo, mas a busca na API falhou. Use "Verificar atualizações" quando a API voltar.`, 'aviso');
  } finally {
    btn.disabled = false;
  }
}

// ---------- Recategorizar itens da pauta carregada ----------
const RECAT_CATS = [['projeto', 'Projeto / Matéria'], ['requerimento', 'Requerimento de Urgência'], ['redacao_final', 'Redação Final']];

function abrirRecategorizar() {
  if (!state.pauta) { mostrarToast('Carregue uma pauta primeiro.', 'aviso'); return; }
  const cont = document.getElementById('recat-lista');
  cont.innerHTML = state.pauta.itens.map(it => {
    const opts = RECAT_CATS.map(([v, l]) => `<option value="${v}" ${it.tipoCategoria === v ? 'selected' : ''}>${l}</option>`).join('');
    const urg = it.projetoUrgenciado
      ? ` <span style="color:var(--text-dim)">(urg. p/ ${escapeHtml(tipoLabel(it.projetoUrgenciado.sigla))} ${escapeHtml(String(it.projetoUrgenciado.numero))}/${escapeHtml(String(it.projetoUrgenciado.ano))})</span>` : '';
    return `<div style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--border-soft)">
      <span style="flex:1;font-size:13px">${escapeHtml(tipoLabel(it.sigla))} ${escapeHtml(String(it.numero))}/${escapeHtml(String(it.ano))}${urg}</span>
      <select class="form-input" data-recat="${escapeHtml(it.chave)}" style="width:240px;height:32px">${opts}</select>
    </div>`;
  }).join('');
  document.getElementById('recat-status').textContent = '';
  document.getElementById('modal-recategorizar').style.display = 'flex';
}

function recatCorrigirAuto() {
  let n = 0;
  document.querySelectorAll('#recat-lista select[data-recat]').forEach(sel => {
    const it = state.pauta.itens.find(x => x.chave === sel.getAttribute('data-recat'));
    if (it && (it.sigla === 'REQ' || it.sigla === 'REC') && sel.value !== 'requerimento') { sel.value = 'requerimento'; n++; }
  });
  document.getElementById('recat-status').textContent = n ? `${n} requerimento(s) ajustado(s) — revise e clique em Aplicar.` : 'Nenhum requerimento para corrigir.';
}

async function aplicarRecategorizar() {
  const mudados = [];
  document.querySelectorAll('#recat-lista select[data-recat]').forEach(sel => {
    const it = state.pauta.itens.find(x => x.chave === sel.getAttribute('data-recat'));
    if (it && it.tipoCategoria !== sel.value) {
      it.tipoCategoria = sel.value;
      it.enriquecimento = { status: 'pendente' };   // a categoria muda o "alvo" do enriquecimento
      mudados.push(it);
    }
  });
  document.getElementById('modal-recategorizar').style.display = 'none';
  if (!mudados.length) return;
  // Re-renderiza (reagrupa nas seções) preservando as notas já carregadas.
  renderizarPauta();
  for (const it of state.pauta.itens) if (it.analise) renderAnaliseCard(it);
  marcarSujo();
  fbSalvarPauta(state.pauta).catch(e => console.warn('Firebase save falhou:', e.message));
  mostrarToast(`✓ ${mudados.length} item(ns) recategorizado(s).`, 'sucesso');
  for (const it of mudados) enriquecerItem(it).catch(() => {});
}

function abrirModalRemover(it) {
  _itemParaRemover = it;
  document.getElementById('remover-nome').textContent =
    `${tipoLabel(it.sigla)} ${it.numero}/${it.ano}${it.ordem && !state.pauta?.notaIndividual ? ' (item ' + it.ordem + ')' : ''}`;
  const expl = document.querySelector('#modal-remover .modal-body p:nth-of-type(2)');
  if (expl && state.pauta?.notaIndividual) expl.textContent = 'A proposição sai das notas individuais. A nota não é apagada agora: se a proposição estiver em uma pauta do Plenário, continua lá; se não estiver em nenhuma, a limpeza de notas sem uso a remove depois.';
  document.getElementById('modal-remover').style.display = 'flex';
}

async function confirmarRemover() {
  if (!_itemParaRemover) return;
  const it = _itemParaRemover;
  const idx = state.pauta.itens.findIndex(x => x.chave === it.chave);
  if (idx >= 0) state.pauta.itens.splice(idx, 1);
  state.selecionados.delete(it.chave);
  _itemParaRemover = null;
  document.getElementById('modal-remover').style.display = 'none';
  // Notas individuais: "Remover" tira a proposição da lista do módulo. A nota não é apagada aqui — a mesma
  // proposição pode estar numa pauta do Plenário, usando esta nota.
  if (state.pauta?.notaIndividual) return niAoRemover(it);
  renderizarPauta();

  // Apaga a análise correspondente ao parecer registrado para este item,
  // evitando deixar entrada órfã em /analises_pauta.
  const pk = parecerKey(it);
  fetch(`${FIREBASE_URL}/analises_pauta/${encodeURIComponent(it.chave)}/${encodeURIComponent(pk)}.json`, { method: 'DELETE' })
    .catch(() => {});

  marcarSujo();
  fbSalvarPauta(state.pauta).catch(e => console.warn('Firebase save falhou:', e.message));
  mostrarToast('Item removido da pauta', 'sucesso');
}

// ============================================================
//  PAUTA MANUAL (a Câmara não divulgou o PDF da semana)
// ============================================================
// Cria a pauta digitando as proposições em vez de importar o PDF. Cada
// referência é VALIDADA na API antes de entrar — referência que a Câmara não
// confirma não cria item. Depois de criada, a pauta é indistinguível de uma
// importada: análises, exportações, bot e histórico funcionam igual.
const RE_REF_MANUAL = /\b(PL|PLP|PEC|PDL|PDC|PDS|PRC|PLV|PLN|MPV|MSC)\s*\.?\s*n?[º°.]*\s*(\d{1,6})\s*[\/\s]\s*(\d{2,4})\b/gi;

/** "PL 4822/2025\nPEC 3/2021, plp78/25" → [{sigla, numero, ano, chave}] sem repetidos. */
function parseRefsColadas(texto) {
  const refs = [], vistos = new Set();
  for (const m of String(texto || '').matchAll(RE_REF_MANUAL)) {
    let ano = parseInt(m[3], 10);
    if (m[3].length === 2) ano += ano < 50 ? 2000 : 1900;   // "…/25" abreviado
    const sigla = m[1].toUpperCase(), numero = String(parseInt(m[2], 10));
    const chave = `${sigla}-${numero}-${ano}`;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    refs.push({ sigla, numero, ano: String(ano), chave });
  }
  return refs;
}

function abrirModalPautaManual() {
  document.getElementById('pm-titulo').value = '';
  document.getElementById('pm-refs').value = '';
  const res = document.getElementById('pm-resultado');
  res.style.display = 'none';
  res.innerHTML = '';
  document.getElementById('modal-pauta-manual').style.display = 'flex';
  document.getElementById('pm-titulo').focus();
}

/** Valida as referências coladas na API. Devolve { ok, erros } e mostra o resultado. */
async function validarRefsPautaManual() {
  const refs = parseRefsColadas(document.getElementById('pm-refs').value);
  const res = document.getElementById('pm-resultado');
  res.style.display = '';
  if (!refs.length) {
    res.innerHTML = '<span style="color:var(--text-dim)">Nenhuma referência reconhecida — a pauta pode ser criada vazia e preenchida com "Adicionar projeto".</span>';
    return { ok: [], erros: [] };
  }
  res.innerHTML = `Validando ${refs.length} proposição(ões) na API da Câmara…`;
  const ok = [], erros = [];
  await _mapLimit(refs, 4, async ref => {
    try {
      const prop = await resolveProposicao(ref.sigla, ref.numero, ref.ano);
      const det = await fetchJson(`${API_BASE}/proposicoes/${prop.id}`);
      ok.push({ ref, ementa: (det.dados?.ementa || '').trim() });
    } catch (e) {
      if (e.ambiguo) ok.push({ ref, ementa: '' });   // requerimento homônimo: existe, só não se sabe qual
      else erros.push({ ref, erro: e.message });
    }
  });
  // devolve na ordem em que foram coladas — é a ordem da pauta
  const pos = new Map(refs.map((r, i) => [r.chave, i]));
  ok.sort((a, b) => pos.get(a.ref.chave) - pos.get(b.ref.chave));
  res.innerHTML =
    ok.map(o => `<div>✓ ${tipoLabel(o.ref.sigla)} ${o.ref.numero}/${o.ref.ano}</div>`).join('') +
    erros.map(x => `<div style="color:var(--vermelho)">✗ ${x.ref.sigla} ${x.ref.numero}/${x.ref.ano} — ${escapeHtml(x.erro)}</div>`).join('');
  return { ok, erros };
}

function habilitarBotoesPauta() {
  ['btn-exportar-pdf', 'btn-exportar-docx', 'btn-salvar-firebase', 'btn-adicionar-item',
   'btn-gerar-todas', 'btn-verificar-atualizacoes', 'btn-prop-partido', 'btn-resumo-sessao',
   'btn-apelidos', 'btn-recategorizar']
    .forEach(id => { const el = document.getElementById(id); if (el) el.disabled = false; });
}

/**
 * NOTA AVULSA (bot, /avulsa): abre no painel uma "pauta" de um item só, em memória, para a proposição
 * pedida — a nota sai pelo MESMO caminho de um item de pauta (enriquecimento, documentos, cenários,
 * prompts, conferências, verificação por IA) e é salva em /analises_pauta como qualquer nota. A pauta
 * não é gravada (fbSalvarPauta ignora origem 'avulsa'); quem impede a varredura de órfãs de apagar a
 * nota é o registro em /analises_avulsas, que o bot grava ao confirmar o pedido.
 * Devolve o item (já na tela, com o enriquecimento disparado).
 */
function abrirItemAvulso({ sigla, numero, ano, ementa = '', solicitante = '' }) {
  const rotulo = `${tipoLabel(sigla)} ${numero}/${ano}`;
  state.pauta = {
    id: `avulsa-${sigla}-${numero}-${ano}`.toLowerCase(),
    titulo: `Nota técnica — ${rotulo}`,
    periodo: '',
    uploadedAt: new Date().toISOString(),
    uploadedBy: solicitante || state.config?.nomeUsuario || 'bot',
    origem: 'avulsa',
    itens: [normalizarItem({
      ordem: 1, tipoCategoria: 'projeto', sigla, numero: String(numero), ano: String(ano), ementa,
      autorTexto: '', apensadosTexto: [], relator: null, temUrgencia: false, adicionadoManualmente: true,
      analista: solicitante || '',   // quem pediu é o responsável: sai no PDF e fica gravado na nota
    })],
  };
  renderizarPauta();
  enriquecerItens();
  return state.pauta.itens[0];
}

async function criarPautaManual() {
  const titulo = document.getElementById('pm-titulo').value.trim();
  if (!titulo) return mostrarToast('Dê um nome à pauta (ex.: Semana de 18 a 22/08/2026).', 'aviso');
  const btn = document.getElementById('btn-pm-criar');
  btn.disabled = true;
  try {
    // Revalida o que está na textarea NA HORA de criar: o texto pode ter
    // mudado desde o clique em "Validar". Falhou alguma → não cria nada;
    // pauta criada com item silenciosamente descartado é o pior desfecho.
    const { ok, erros } = await validarRefsPautaManual();
    if (erros.length) {
      return mostrarToast(`${erros.length} proposição(ões) não localizada(s) na Câmara — corrija ou remova a linha para criar.`, 'erro');
    }

    // Mesma proteção da importação: id repetido sobrescreveria a pauta da equipe.
    const idPauta = gerarIdPauta(titulo, 'pauta-manual');
    let jaExiste = false;
    try {
      const r = await fetch(`${FIREBASE_URL}/pautas/${encodeURIComponent(idPauta)}.json?shallow=true`);
      jaExiste = r.ok && (await r.json()) !== null;
    } catch (_) { /* Firebase indisponível — segue sem a checagem */ }
    if (jaExiste && !confirm(
      'Já existe uma pauta salva com este nome.\n\nCriar vai SOBRESCREVER a pauta existente, incluindo edições feitas pela equipe. Continuar?')) {
      return;
    }

    state.pauta = {
      id:         idPauta,
      titulo,
      periodo:    titulo,
      uploadedAt: new Date().toISOString(),
      uploadedBy: state.config?.nomeUsuario || 'equipe',
      pdfNome:    null,
      origem:     'manual',
      itens: ok.map((o, i) => normalizarItem({
        ordem:          i + 1,
        tipoCategoria:  'projeto',
        sigla:          o.ref.sigla,
        numero:         o.ref.numero,
        ano:            o.ref.ano,
        ementa:         o.ementa,
        autorTexto:     '',
        apensadosTexto: [],
        relator:        null,
        temUrgencia:    false,
        adicionadoManualmente: true,
      })),
    };

    renderizarPauta();
    habilitarBotoesPauta();
    state.ultimoSave = state.pauta.uploadedAt;
    state.dirty = false;
    atualizarStatusSync('ok');
    fbSalvarPauta(state.pauta)
      .then(() => atualizarSidebarPautas())
      .catch(e => {
        console.warn('Firebase indisponível:', e.message);
        mostrarToast('⚠ Pauta criada nesta tela, mas não foi salva no Firebase', 'aviso');
      });
    document.getElementById('modal-pauta-manual').style.display = 'none';
    mostrarToast(ok.length
      ? `✓ Pauta manual criada com ${ok.length} item(ns)`
      : '✓ Pauta manual criada vazia — use "Adicionar projeto" para preencher', 'sucesso');
    enriquecerItens();
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
//  SALVAR PAUTA MANUALMENTE NO FIREBASE
// ============================================================
async function salvarPautaManual() {
  if (!state.pauta) { mostrarToast('Carregue uma pauta primeiro.', 'aviso'); return; }
  const btn = document.getElementById('btn-salvar-firebase');
  btn.disabled = true;
  const originalHtml = btn.innerHTML;
  btn.innerHTML = '<span class="an-spinner"></span> Salvando...';
  try {
    await fbSalvarPauta(state.pauta);
    mostrarToast('✓ Pauta salva no Firebase', 'sucesso');
  } catch (e) {
    console.error(e);
    mostrarToast('Erro ao salvar: ' + e.message, 'erro');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}


// ============================================================
//  PARECER DE ESPECIALISTA
// ============================================================
// O modo profundo. Sob demanda explícita — não entra no "Gerar todas", não
// pede confirmação e não usa o modelo configurado na tela.
//
// A ARMADILHA Nº 1 DO ROTEIRO É DE ENGENHARIA, NÃO DE PROMPT: "analisar o
// texto original quando o Plenário vai votar o substitutivo invalida o parecer
// inteiro". Instrução ao modelo não resolve. Aqui o texto analisado é
// resolvido antes, nomeado no prompt e impresso no parecer.
//
// Duas passagens: apuração (com PDF, gera achados com trecho literal) e
// redação (sem PDF, só com os achados já conferidos). O modelo caro só entra
// na segunda, e sem documento não tem de onde inventar cifra.

const PARECER_PATH = (ch, sub) => `${FIREBASE_URL}/pareceres/${encodeURIComponent(ch)}${sub ? '/' + sub : ''}.json`;

// ---- NTA interrompida: retomada e registro da falha (15/12/2026) -----------------------------------------------
// A NTA do PL 1893/2026 parou na 14ª chamada (a redação da análise voltou com o JSON quebrado), depois de quase 20
// minutos; o aviso durou 3,5 segundos e a leitura, as pesquisas e três redações pagas foram descartadas. Agora cada
// etapa cara fica em /nta_rascunhos/<chave> assim que sai (os dados vão como TEXTO JSON: o banco não aceita certas
// chaves e apaga listas vazias), a falha fica na tela até ser fechada e vai para /nta_falhas.
const NTA_RASCUNHO_PATH = (ch, sub) => `${FIREBASE_URL}/nta_rascunhos/${encodeURIComponent(ch)}${sub ? '/' + sub : ''}.json`;
const NTA_FALHAS_PATH = `${FIREBASE_URL}/nta_falhas.json`;
const ROTULO_BOTAO_NTA = '⚖ Nota Técnica Analítica (NTA)';
const NOMES_ETAPA_NTA = { leitura: 'leitura dos documentos', pesquisa: 'pesquisas na internet', 'redacao-1': 'redação da matéria', 'redacao-1b': 'redação do debate', 'redacao-1c': 'redação de quem se posicionou', 'redacao-2': 'redação da análise', 'redacao-2b': 'redação dos caminhos e da abertura', revisao: 'revisão' };
// Requisições da pesquisa guardadas uma a uma (16/12/2026).
const NOMES_PESQUISA_NTA = { 'pesquisa-pistas': 'pistas de pesquisa', 'pesquisa-debate': 'busca do debate (política)', 'pesquisa-internacional': 'busca da experiência internacional',
  'pesquisa-contexto': 'busca do contexto jurídico', 'pesquisa-congresso': 'busca do histórico no Congresso' };
function nomeEtapaNta(k) {
  if (NOMES_ETAPA_NTA[k]) return NOMES_ETAPA_NTA[k];
  if (NOMES_PESQUISA_NTA[k]) return NOMES_PESQUISA_NTA[k];
  let m = /^pesquisa-debate-(.+)$/.exec(k);
  if (m) return `busca do debate (${m[1]})`;
  m = /^pesquisa-complementar(?:-(\d+))?$/.exec(k);
  if (m) return `${m[1] || 1}ª rodada complementar da pesquisa`;
  return k;
}
/** O que está guardado, por extenso. Com a pesquisa inteira guardada, as requisições dela não se repetem na lista. */
function listaEtapasNta(chaves) {
  const ks = (chaves || []).filter(k => !(k !== 'pesquisa' && /^pesquisa-/.test(k) && (chaves || []).includes('pesquisa')));
  return ks.map(nomeEtapaNta).join(', ');
}
// Rascunho de NTA abandonado (ninguém retomou nem gerou de novo) sai do banco depois de 7 dias; a varredura roda uma
// vez por sessão, ao começar uma NTA. O rascunho da NTA concluída e gravada é apagado na hora.
const NTA_RASCUNHO_VALIDADE_DIAS = 7;
let _varreduraRascunhosNta = null;
function limparRascunhosNtaAntigos(agora = Date.now()) {
  if (_varreduraRascunhosNta) return _varreduraRascunhosNta;
  _varreduraRascunhosNta = (async () => {
    let apagados = 0;
    try {
      const r = await fetch(`${FIREBASE_URL}/nta_rascunhos.json?shallow=true`);
      const chaves = r.ok ? Object.keys((await r.json()) || {}) : [];
      for (const ch of chaves) {
        try {
          const m = await (await fetch(`${FIREBASE_URL}/nta_rascunhos/${encodeURIComponent(ch)}/meta/em.json`)).json();
          const t = m ? Date.parse(m) : NaN;
          if (Number.isFinite(t) && agora - t > NTA_RASCUNHO_VALIDADE_DIAS * 864e5) { await fetch(`${FIREBASE_URL}/nta_rascunhos/${encodeURIComponent(ch)}.json`, { method: 'DELETE' }); apagados++; }
        } catch (_) { /* fica para a próxima varredura */ }
      }
    } catch (e) { console.warn('NTA: varredura de rascunhos antigos', e.message); }
    return apagados;
  })();
  return _varreduraRascunhosNta;
}
/** Os documentos da geração: a retomada só vale para os mesmos (um parecer novo invalida a leitura guardada). */
function assinaturaDocsNta(docs) {
  const t = (docs || []).map(d => `${d.rotulo || ''}|${d.url || ''}`).join('\n');
  let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
  return `${(docs || []).length}-${h.toString(36)}`;
}
/** O rascunho guardado, com as etapas já lidas de volta do texto JSON; null se não houver ou não se ler. */
async function carregarRascunhoNta(chave) {
  const r = await fetch(NTA_RASCUNHO_PATH(chave));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const g = await r.json();
  if (!g || !g.etapas || typeof g.etapas !== 'object') return null;
  const etapas = {};
  for (const [k, v] of Object.entries(g.etapas)) { try { etapas[k] = JSON.parse(v); } catch (_) { /* etapa ilegível: refeita */ } }
  let chamadas = [];
  try { chamadas = JSON.parse(g.chamadas || '[]'); } catch (_) {}
  return Object.keys(etapas).length ? { meta: g.meta || {}, etapas, chamadas } : null;
}
function apagarRascunhoNta(chave) { return fetch(NTA_RASCUNHO_PATH(chave), { method: 'DELETE' }).catch(() => {}); }
/** Falha que não some: fica no canto da tela até ser fechada (a geração leva de 20 a 60 minutos; ninguém fica olhando). */
function mostrarFalhaNta(texto) {
  let el = document.getElementById('an-nta-falha');
  if (!el) {
    el = document.createElement('div');
    el.id = 'an-nta-falha';
    el.setAttribute('role', 'alert');
    el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:500;max-width:440px;background:#3d0d0d;border:1px solid rgba(240,84,84,.5);color:#ffd6d6;border-radius:8px;padding:12px 36px 12px 14px;font-size:13px;line-height:1.45;box-shadow:0 6px 24px rgba(0,0,0,.45);white-space:pre-line';
    document.body.appendChild(el);
  }
  el.textContent = texto;
  const x = document.createElement('button');
  x.textContent = '✕'; x.title = 'Fechar';
  x.style.cssText = 'position:absolute;top:6px;right:8px;background:none;border:0;color:#ffd6d6;font-size:15px;cursor:pointer';
  x.addEventListener('click', () => el.remove());
  el.appendChild(x);
}
/** O botão da NTA no card: "Retomar NTA" quando há geração interrompida guardada. */
function rotularBotaoNta(it, interrompida, card) {
  const el = card || document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const b = el?.querySelector('[data-role=btn-parecer]');
  if (!b || b.disabled) return;
  b.innerHTML = interrompida ? '↻ Retomar NTA' : ROTULO_BOTAO_NTA;
  b.dataset.interrompida = interrompida ? '1' : '';
}
/** O parecer é da proposição NESTA pauta (a nota é compartilhada entre pautas; o parecer, não). */
const chaveParecer = it => it._chaveParecer || `${state.pauta.id}__${it.chave}`;
/** A NTA feita no módulo de notas individuais fica sob a "pauta" da nota (nota-<chave>). */
const chaveParecerIndividual = chave => `nota-${String(chave).toLowerCase()}__${chave}`;
/**
 * Meta da NTA do item. Sem NTA nesta pauta, vale a que foi feita para a proposição nas notas individuais:
 * o botão "Abrir NTA" passa a abri-la (it._chaveParecer). Gerar de novo grava na pauta, sem tocar na individual.
 */
function carregarMetaParecer(it) {
  const ler = ch => fetch(PARECER_PATH(ch, 'meta')).then(r => (r.ok ? r.json() : null)).catch(() => null);
  return ler(chaveParecer(it)).then(async m => {
    if (!(m && m.em) && !state.pauta?.notaIndividual) {
      const ind = chaveParecerIndividual(it.chave);
      m = await ler(ind);
      if (m && m.em) it._chaveParecer = ind;
    }
    if (m && m.em) { it.parecerMeta = m; atualizarBotaoParecer(it); }
    // geração interrompida guardada: o botão oferece a retomada
    if (state.pauta) {
      try { const r = await fetch(NTA_RASCUNHO_PATH(chaveParecerDaPauta(it), 'meta')); const rm = r.ok ? await r.json() : null; if (rm && rm.em && itemAindaAtivo(it)) rotularBotaoNta(it, true); } catch (_) {}
    }
  });
}

/**
 * Botão "Abrir parecer" do card: aparece quando há parecer salvo (meta lida na
 * abertura da pauta) ou recém-gerado. O documento inteiro (centenas de KB) só
 * desce do Firebase ao clicar.
 */
function atualizarBotaoParecer(it, card) {
  // Mesma guarda de renderAnaliseCard: sem `card` explícito, o seletor por
  // chave acharia o card homônimo da pauta nova (varredura de 15/09/2026).
  if (!card && !itemAindaAtivo(it)) return;
  const el = card || document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const btn = el?.querySelector('[data-role=btn-abrir-parecer]'), btnC = el?.querySelector('[data-role=btn-abrir-conferencia]');
  if (!btn) return;
  const m = it.parecer?.meta || it.parecerMeta;
  if (!m) { btn.style.display = 'none'; if (btnC) btnC.style.display = 'none'; return; }
  btn.style.display = 'inline-flex';
  btn.textContent = '📄 Abrir NTA';
  // `pontos`: quantos pontos de atenção a conferência anotou. Meta da 4.0.0 ou
  // anterior só tem `aprovado`; false ali quer dizer "há pontos", sem contagem.
  const pontos = typeof m.pontos === 'number' ? m.pontos : (m.aprovado === false ? null : 0);
  if (m.manual) {   // NTA elaborada à mão: sem modelo e sem relatório de conferência
    btn.title = `Nota Técnica Analítica (NTA) elaborada pela equipe em ${formatDataHora(m.em)}${m.por ? ` (${m.por})` : ''}`;
    if (btnC) btnC.style.display = 'none';
    return;
  }
  btn.title = `Nota Técnica Analítica (NTA) gerada em ${formatDataHora(m.em)} por ${m.por || 'equipe'} com ${m.modelo}`
    + (pontos === 0 ? '' : ` — a conferência anotou ${pontos == null ? 'pontos' : `${pontos} ponto(s)`} de atenção; veja o relatório de conferência`);
  if (btnC) btnC.style.display = 'inline-flex';
}

async function fbCarregarParecer(it) {
  const res = await fetch(PARECER_PATH(chaveParecer(it)));
  if (!res.ok) return null;
  return await res.json();
}

async function abrirParecerSalvo(it, documento = 'parecer') {
  if (!it.parecer) {
    try { it.parecer = await fbCarregarParecer(it); }
    catch (e) { mostrarToast('Não consegui ler a NTA salva: ' + e.message, 'erro'); return; }
    if (!it.parecer) { mostrarToast('Não há NTA salva para esta proposição nesta pauta.', 'aviso'); it.parecerMeta = null; atualizarBotaoParecer(it); return; }
  }
  abrirParecerEspecialista(it, documento);
}

/** Temas oficiais da proposição — usados só para sugerir a lente. */
async function temasDaProposicao(idProposicao) {
  if (!idProposicao) return [];
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idProposicao}/temas`);
    if (!r.ok) return [];
    return (await r.json()).dados || [];
  } catch (_) { return []; }
}

/** Situação atual da tramitação, em uma linha, para o Contexto do parecer. */
async function situacaoDaProposicao(idProposicao) {
  if (!idProposicao) return '';
  try {
    const r = await fetch(`${API_BASE}/proposicoes/${idProposicao}`);
    if (!r.ok) return '';
    const s = ((await r.json()).dados || {}).statusProposicao || {};
    const data = s.dataHora ? s.dataHora.slice(0, 10).split('-').reverse().join('/') : '';
    return [data, s.siglaOrgao, s.descricaoSituacao, s.descricaoTramitacao, (s.despacho || '').slice(0, 240)].filter(Boolean).join(' — ');
  } catch (_) { return ''; }
}

// Listagens ao vivo por provedor, guardadas na sessão: o diálogo abre sem
// esperar a rede a cada parecer.
const _modelosPorProvedor = {};
async function listarModelosDoProvedor(pid) {
  const chave = chaveDoProvedor(pid);
  if (!chave) return [];
  if (_modelosPorProvedor[pid]) return _modelosPorProvedor[pid];
  const lista = await PROVEDORES_META[pid].listar(chave);
  _modelosPorProvedor[pid] = lista;
  return lista;
}

// Medido nas rodadas reais do PL 1893/2026 (set/2026): 6 a 9 chamadas, duas
// delas com busca na internet, 250 a 350 mil tokens (raciocínio incluído),
// 7 a 12 minutos. O aviso do diálogo repete estes números; quando o pipeline
// mudar, mude aqui.
//
// 17/11/2026: os números acima envelheceram. Três pareceres medidos levaram 15, 22 e 33 minutos, e a
// geração custou em torno de R$ 10 cada. O parecer foi refeito (pe5-*.js): sete chamadas, três com busca,
// documentos enviados como texto e uma só vez. O formato novo ainda não foi medido com chave real; por
// isso o aviso dá uma faixa larga e remete ao consumo REAL, que agora fica gravado em cada parecer.
// 25/11/2026: as pesquisas passaram a ler as páginas e a insistir até três vezes no que ficou abaixo do mínimo; o tempo de antes (25 a 45 minutos) é o piso.
const AVISO_PARECER = { tempo: 'a partir de 30 minutos; pode passar de uma hora quando a pesquisa precisa insistir', chamadas: 'de 16 a 19 chamadas ao modelo; de sete a dez delas buscam e leem páginas na internet, sem teto de custo', tokens: 'varia com o modelo e com o número de documentos; o consumo real desta geração fica registrado no relatório de conferência' };

/**
 * Diálogo de confirmação do Parecer de Especialista: provedor e modelo,
 * com o melhor de cada provedor pré-selecionado (ou o fixado na
 * configuração), econômicos desabilitados com o motivo, e o aviso de que a
 * pesquisa é longa e cara. Devolve { pid, apiKey, modelo, faixa, motivo,
 * ressalva } ou null.
 *
 * Decisão da Liderança (05/09/2026): o parecer é raro e caro, e a escolha
 * do modelo aparece no momento em que custa — reverte, só aqui, a regra
 * "sem confirmação" do início.
 */
function confirmarModeloParecer(it, { apoioSenado = [] } = {}) {
  return new Promise(resolve => {
    const cfg = state.config || {};
    const provedores = Object.keys(PROVEDORES_META);
    const comChave = provedores.filter(p => chaveDoProvedor(p, cfg));
    if (!comChave.length) { mostrarToast('Configure a chave de ao menos um provedor antes de gerar a NTA.', 'aviso'); resolve(null); return; }
    document.getElementById('dlg-parecer')?.remove();
    const ov = document.createElement('div');
    ov.id = 'dlg-parecer'; ov.className = 'modal-overlay'; ov.style.display = 'flex';
    ov.innerHTML = `<div class="modal" style="max-width:560px">
      <div class="modal-header"><h3>Nota Técnica Analítica (NTA)</h3><button class="modal-close" id="dlg-parecer-fechar">✕</button></div>
      <div class="modal-body">
        <p style="font-size:12.5px;color:var(--text-dim);margin:0 0 12px">${escapeHtml(`${it.sigla} ${it.numero}/${it.ano}`)} — ${escapeHtml((it.ementa || '').slice(0, 160))}${(it.ementa || '').length > 160 ? '…' : ''}</p>
        <div class="aviso-custo"><b>⚠ Pesquisa longa e de alto consumo.</b> A NTA não é uma resposta rápida: o modelo lê os documentos, pesquisa na internet o debate, a experiência de outros países e o contexto jurídico, redige e revisa o próprio texto.
          <ul>
            <li><b>Tempo:</b> ${AVISO_PARECER.tempo}. Mantenha esta aba aberta.</li>
            <li><b>Consumo:</b> ${AVISO_PARECER.chamadas}. O custo <b>${AVISO_PARECER.tokens}</b>.</li>
          </ul>
        </div>
        ${apoioSenado.length ? `<div class="form-group" id="dlg-parecer-senado"><label>Documentos de apoio (lidos junto com os da Câmara)</label>
          <div style="font-size:11.5px;color:var(--text-dim);margin:0 0 6px;line-height:1.5">Documentos do Senado sobre a matéria e notas das consultorias de orçamento das duas Casas. Eles dão à nota a comparação entre versões, as estimativas e o destino das emendas. Desmarque o que não quiser incluir; mais documentos, mais tempo e consumo.</div>
          ${apoioSenado.map((d, i) => `<label style="display:flex;gap:8px;align-items:flex-start;font-size:12px;font-weight:400;margin:3px 0;cursor:pointer"><input type="checkbox" data-senado="${i}" checked style="margin-top:2px"><span>${escapeHtml(d.rotulo)}</span></label>`).join('')}</div>` : ''}
        <div class="form-group"><label>Provedor</label>
          <select id="dlg-parecer-provedor" class="form-input">${provedores.map(p => `<option value="${p}"${comChave.includes(p) ? '' : ' disabled'}>${escapeHtml(PROVEDORES_META[p].label)}${comChave.includes(p) ? '' : ' — sem chave cadastrada'}</option>`).join('')}</select></div>
        <div class="form-group"><label>Modelo</label>
          <select id="dlg-parecer-modelo" class="form-input"><option value="">carregando a lista do provedor…</option></select>
          <div id="dlg-parecer-status" style="font-size:11.5px;color:var(--text-dim);margin-top:6px;line-height:1.5"></div>
          <div style="font-size:11.5px;color:var(--text-dim);margin-top:4px;line-height:1.5">Estimativa: <b style="color:var(--text)">${AVISO_PARECER.tempo}</b>. O modelo, o motivo da escolha, o tempo e os tokens consumidos ficam registrados no relatório de conferência.</div></div>
      </div>
      <div class="modal-footer"><button class="btn btn-outline" id="dlg-parecer-cancelar">Cancelar</button><button class="btn btn-primary" id="dlg-parecer-gerar" disabled>Gerar mesmo assim</button></div>
    </div>`;
    document.body.appendChild(ov);
    const selP = ov.querySelector('#dlg-parecer-provedor'), selM = ov.querySelector('#dlg-parecer-modelo'), st = ov.querySelector('#dlg-parecer-status'), btnG = ov.querySelector('#dlg-parecer-gerar');
    let escolhaAuto = null;
    const fechar = v => { ov.remove(); resolve(v); };
    const preferido = () => comChave.includes(cfg.provedor) ? cfg.provedor : comChave[0];
    selP.value = preferido();
    async function carregar() {
      const pid = selP.value;
      btnG.disabled = true; selM.innerHTML = '<option value="">carregando a lista do provedor…</option>'; st.textContent = '';
      let lista = [];
      try { lista = await listarModelosDoProvedor(pid); } catch (e) { st.textContent = `Não consegui listar os modelos: ${e.message}`; return; }
      if (selP.value !== pid) return;
      const rk = ranquearModelos(lista.map(m => m.id));
      escolhaAuto = escolherModelo(lista.map(m => m.id), { padraoDoUsuario: cfg.modelo, fixado: (cfg.modeloParecer || {})[pid] || null });
      if (escolhaAuto.erro) { selM.innerHTML = '<option value="">nenhum modelo adequado</option>'; st.textContent = escolhaAuto.erro; return; }
      selM.innerHTML = rk.map(m => `<option value="${escapeHtml(m.id)}"${m.elegivel ? '' : ' disabled'}>${escapeHtml(m.id)} — ${ROTULO_FAIXA[m.faixa]}${m.elegivel ? '' : ' (não disponível para a NTA)'}</option>`).join('');
      selM.value = escolhaAuto.modelo;
      st.textContent = escolhaAuto.motivo;
      btnG.disabled = false;
    }
    selP.addEventListener('change', carregar);
    selM.addEventListener('change', () => {
      const id = selM.value; const f = faixaDoModelo(id);
      st.textContent = id === escolhaAuto?.modelo ? escolhaAuto.motivo : `Escolhido pelo usuário no diálogo (${id}, ${ROTULO_FAIXA[f]}).`;
    });
    ov.querySelector('#dlg-parecer-fechar').addEventListener('click', () => fechar(null));
    ov.querySelector('#dlg-parecer-cancelar').addEventListener('click', () => fechar(null));
    btnG.addEventListener('click', () => {
      const pid = selP.value, modelo = selM.value;
      if (!modelo) return;
      const f = faixaDoModelo(modelo);
      const proprio = modelo !== escolhaAuto?.modelo;
      fechar({ pid, apiKey: chaveDoProvedor(pid, cfg), modelo, faixa: f,
        apoioSenado: apoioSenado.filter((_, i) => ov.querySelector(`[data-senado="${i}"]`)?.checked),
        motivo: proprio ? `Escolhido pelo usuário no diálogo (${modelo}, faixa ${f}).` : escolhaAuto.motivo,
        ressalva: proprio ? (f === 'superior' ? null : `O modelo ${modelo} é de faixa ${ROTULO_FAIXA[f].replace('faixa ', '')}; escolha do usuário. Esta ressalva fica registrada no relatório de conferência.`) : escolhaAuto.ressalva });
    });
    carregar();
  });
}

/** Onde a NTA gerada nesta pauta é gravada (a de outra origem exibida no card, it._chaveParecer, não entra aqui). */
// ============================================================
//  MENSAGEM DE WHATSAPP SOBRE O MÉRITO — botão "WhatsApp" do cartão (09/12/2026)
// ============================================================
// O mesmo resumo que o bot monta no /zap, com as mesmas regras (zap-comum.js): sai da nota salva — a mais recente
// entre a NTA da proposição (a da pauta ou a individual) e a nota técnica do cartão — e é copiado para a área de
// transferência, como os demais botões de WhatsApp.
// A mensagem gerada fica guardada em /mensagens_zap/{chave}, com o carimbo da nota de que saiu: o clique seguinte
// só copia (sem chamar a IA, e todo mundo vê o mesmo texto). Nó à parte, lido só no clique — não pesa a carga da
// pauta. Nota editada ou regerada depois = carimbo diferente: o sistema pergunta se gera de novo.
// A chamada de IA sai na chave de quem clica. Número da mensagem que não está na nota: aviso antes de copiar.
const ZAP_PATH = ch => `${FIREBASE_URL}/mensagens_zap/${encodeURIComponent(ch)}.json`;
const rotuloZapDoItem = it => (it.sigla && it.numero ? `${it.sigla} ${it.numero}${it.ano ? '/' + it.ano : ''}` : String(it.titulo || it.apelido || it.chave || '').trim());

/**
 * A nota que serve de fonte → { texto, tipo: 'nta'|'nota', origem } ou null (a mesma escolha do bot).
 * Entre a NTA da proposição (a da pauta ou a individual, a mais recente) e a nota técnica do cartão, vale a MAIS
 * RECENTE (ZapComum.escolherFonte): nota técnica regerada com parecer novo passa à frente de NTA anterior a ele.
 */
async function fonteZapDoItem(it) {
  let nomes = [];
  try {
    const r = await fetch(`${FIREBASE_URL}/pareceres.json?shallow=true`);
    if (r.ok) nomes = Object.keys((await r.json()) || {});
  } catch (_) {}
  const alvo = `__${it.chave}`.toUpperCase();
  const quando = ZapComum.quandoNta;
  let melhor = null;
  for (const nome of nomes.filter(n => n.toUpperCase().endsWith(alvo))) {
    let p = null;
    try { const r = await fetch(PARECER_PATH(nome)); if (r.ok) p = await r.json(); } catch (_) {}
    if (p && (!melhor || quando(p) > quando(melhor))) melhor = p;
  }
  const dia = ms => (ms ? new Date(ms).toLocaleDateString('pt-BR') : '');
  const textoNta = ZapComum.textoDaNta(melhor), nota = ZapComum.textoDaNotaTecnica(it.analise);
  const qNta = quando(melhor), qNota = ZapComum.quandoNota(it.analise);
  const rotuloNta = melhor ? `NTA ${melhor.manual || melhor.html ? 'elaborada pela equipe' : 'gerada na extensão'}${qNta ? `, de ${dia(qNta)}` : ''}` : '';
  const qual = ZapComum.escolherFonte({ texto: textoNta, quando: qNta }, { texto: nota, quando: qNota });
  if (qual === 'nta') return { texto: textoNta, tipo: 'nta', origem: rotuloNta };
  // as duas podem ser do mesmo dia: na comparação, a hora vai junto
  const hora = ms => (ms ? new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
  if (qual === 'nota') return { texto: nota, tipo: 'nota', origem: textoNta.length > 400 ? `nota técnica de ${hora(qNota)}, mais recente que a NTA de ${hora(qNta)}` : 'nota técnica' };
  return null;
}

/** Clique no botão "WhatsApp" do cartão. `regerar` (Shift+clique): monta de novo mesmo havendo mensagem guardada. */
async function copiarZapDoItem(it, btn, regerar = false) {
  const rotuloBtn = btn.textContent;
  const restaurar = () => { btn.disabled = false; btn.textContent = rotuloBtn; };
  btn.disabled = true;
  btn.textContent = '… buscando';
  try {
    const fonte = await fonteZapDoItem(it);
    if (!fonte) { mostrarToast('Esta matéria ainda não tem nota: a mensagem de WhatsApp sai da nota. Gere a nota antes.', 'aviso'); return; }
    const carimbo = ZapComum.carimboDaFonte(fonte.texto);
    let salva = null;
    try { const r = await fetch(ZAP_PATH(it.chave)); if (r.ok) salva = await r.json(); } catch (_) {}
    if (salva && salva.texto && !regerar) {
      const de = `${salva.geradoEm ? ` em ${formatDataHora(salva.geradoEm)}` : ''}${salva.geradoPor ? ` por ${salva.geradoPor}` : ''}`;
      const mesma = salva.carimbo === carimbo;
      if (mesma || !confirm(`A nota mudou depois que a mensagem de WhatsApp foi gerada${de}.\n\nOK: gerar a mensagem de novo, pela nota atual.\nCancelar: copiar a mensagem guardada (anterior à mudança).`)) {
        const ok = await copiarParaAreaTransferencia(salva.texto);
        mostrarToast(ok ? `✓ Mensagem de WhatsApp copiada (gerada${de}) — cole no WhatsApp.${mesma ? '' : ' Atenção: ela é anterior à mudança da nota.'}` + ((salva.fora || []).length ? ` Confira: ${salva.fora.slice(0, 8).join(', ')} não ${salva.fora.length === 1 ? 'está' : 'estão'} na nota.` : '')
          : 'Não foi possível copiar automaticamente. Verifique se a aba está ativa e tente de novo.', ok && mesma && !(salva.fora || []).length ? 'sucesso' : 'aviso');
        return;
      }
    }
    await carregarConfig();
    if (!state.config?.apiKey) { mostrarToast('Configure a chave de API no painel principal (Configurações): a mensagem é montada pela IA, na sua chave.', 'aviso'); return; }
    btn.textContent = '… gerando';
    resetAbortAll();
    const rotulo = rotuloZapDoItem(it);
    const r = await chamarIA({ provedorId: state.config.provedor || 'gemini', apiKey: state.config.apiKey, modelo: state.config.modelo,
      prompt: ZapComum.montarPrompt({ rotulo, texto: fonte.texto }), pdfBuffers: [], opcoes: { maxSaida: 6000 } });
    if (!String(r.text || '').trim()) throw new Error('a IA respondeu vazio — tente de novo');
    const mensagem = ZapComum.limparMensagem(r.text);
    // o número da própria matéria vem do rótulo (a nota técnica do item nem sempre o repete no texto)
    const fora = ZapComum.numerosFora(mensagem, `${rotulo}\n${fonte.texto}`);
    const cortada = fonte.texto.length > ZapComum.MAX_FONTE;
    const registro = { texto: mensagem, carimbo, fonte: fonte.tipo, origem: fonte.origem, geradoEm: new Date().toISOString(),
      geradoPor: state.config?.nomeUsuario || 'equipe', modelo: state.config.modelo || '', ...(fora.length ? { fora } : {}), ...(cortada ? { cortada: true } : {}) };
    let guardou = true;
    try { const w = await fetch(ZAP_PATH(it.chave), { method: 'PUT', body: JSON.stringify(registro) }); if (!w.ok) throw new Error(`HTTP ${w.status}`); }
    catch (e) { guardou = false; console.warn(`Mensagem de WhatsApp de ${it.chave} não foi guardada:`, e.message); }
    if (fora.length && !confirm(`Confira antes de enviar: ${fora.length === 1 ? 'este número da mensagem não está' : 'estes números da mensagem não estão'} na nota:\n\n${fora.slice(0, 20).join(', ')}\n\nOK: copiar assim mesmo.\nCancelar: não copiar (Shift+clique no botão gera outra).`)) return;
    const ok = await copiarParaAreaTransferencia(mensagem);
    mostrarToast(ok ? `✓ Mensagem de WhatsApp copiada (${mensagem.length} caracteres; fonte: ${fonte.origem}) — cole no WhatsApp.`
        + (cortada ? ' A nota é maior do que cabe numa chamada: a mensagem considerou só o começo dela.' : '') + (guardou ? '' : ' Não consegui guardar a mensagem: o próximo clique vai gerar de novo.')
      : 'A mensagem foi gerada, mas não consegui copiar automaticamente. Verifique se a aba está ativa e clique de novo (ela está guardada).', ok && guardou && !cortada ? 'sucesso' : 'aviso');
  } catch (e) {
    if (!isAbortError(e)) { console.warn(`Mensagem de WhatsApp não gerada para ${it.chave}:`, e.message); mostrarToast('Mensagem de WhatsApp não gerada: ' + e.message, 'erro'); }
  } finally { restaurar(); }
}

const chaveParecerDaPauta = it => `${state.pauta.id}__${it.chave}`;
const PARECER_ANTERIOR_PATH = (ch, carimbo, sub) => `${FIREBASE_URL}/pareceres_anteriores/${encodeURIComponent(ch)}/${encodeURIComponent(carimbo)}${sub ? '/' + sub : ''}.json`;

/**
 * Antes de gerar: se no lugar em que a NTA gerada será gravada há uma NTA elaborada pela equipe (manual), a
 * geração a substituiria sem aviso — na nota individual as duas usam a mesma chave (08/12/2026). Pergunta antes.
 * Devolve null se a pessoa desistiu ou se não deu para conferir; senão { chave, manual }.
 */
async function conferirNtaManualAntesDeGerar(it) {
  const chave = chaveParecerDaPauta(it);
  let meta;
  try {
    const r = await fetch(PARECER_PATH(chave, 'meta'));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    meta = await r.json();
  } catch (e) {
    mostrarToast(`Não consegui conferir se já existe NTA salva para esta proposição (${e.message}). Nada foi gerado; tente de novo.`, 'erro');
    return null;
  }
  if (!(meta && meta.manual)) return { chave, manual: false };
  const quando = meta.em ? ` em ${formatDataHora(meta.em)}` : '';
  const seguir = confirm(
    `Já existe uma NTA elaborada pela equipe para ${it.sigla} ${it.numero}/${it.ano}${quando}${meta.por ? `, por ${meta.por}` : ''}.\n\n`
    + 'Gerar outra pela IA SUBSTITUI essa NTA neste card. A atual fica guardada em cópia no banco de dados e pode ser recuperada.\n\n'
    + 'Gerar mesmo assim?');
  return seguir ? { chave, manual: true } : null;
}

/** Copia a NTA que está em `chave` para /pareceres_anteriores e confere a cópia. Lança se não conseguir. */
async function guardarNtaAnterior(chave) {
  const r = await fetch(PARECER_PATH(chave));
  if (!r.ok) throw new Error(`leitura: HTTP ${r.status}`);
  const atual = await r.json();
  if (!atual) return null;
  const carimbo = new Date().toISOString().replace(/[.:]/g, '-');
  const g = await fetch(PARECER_ANTERIOR_PATH(chave, carimbo), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(atual) });
  if (!g.ok) throw new Error(`cópia: HTTP ${g.status}`);
  // Lida de volta: só vale como cópia o que o banco devolve.
  const c = await fetch(PARECER_ANTERIOR_PATH(chave, carimbo, 'meta'));
  const metaCopia = c.ok ? await c.json() : null;
  if (!(metaCopia && metaCopia.em)) throw new Error('a cópia não foi confirmada pelo banco');
  return carimbo;
}

async function gerarParecerEspecialista(it) {
  const cfg = state.config || {};
  const destino = await conferirNtaManualAntesDeGerar(it);
  if (!destino) return;
  // --- documentos de apoio: do Senado e das consultorias de orçamento ---------
  // A Câmara registra só o que recebeu (o autógrafo) e o que produziu; pareceres, primeira versão do relatório,
  // texto inicial e emendas aprovadas estão no Senado (senado-materia.js). As notas das consultorias de orçamento
  // das duas Casas ficam nas páginas de estudos delas (notas-consultoria.js). O programa oferece tudo no diálogo,
  // já marcado. Não vale para documento anexado pelo(a) analista; os documentos do Senado também não entram no
  // item ainda sem registro na Câmara, que já os usa. As consultas têm prazo curto: site lento não segura o diálogo.
  let apoioSenado = [];
  if (!docsProprios(it)) {
    // Até 8 segundos de consulta antes do diálogo: o botão diz o que está acontecendo, para o clique não parecer perdido.
    const btnAntes = document.querySelector(`.an-card[data-chave="${it.chave}"] [data-role=btn-parecer]`);
    const rotAntes = btnAntes ? btnAntes.innerHTML : '';
    if (btnAntes) { btnAntes.disabled = true; btnAntes.innerHTML = '<span class="an-spinner"></span> consultando o Senado…'; }
    const mat = { sigla: it.sigla, numero: it.numero, ano: it.ano, ementa: it.ementa || '' };
    const comPrazo = p => Promise.race([p, new Promise(ok => setTimeout(() => ok(null), 8000))]).catch(e => { console.warn('NTA: documentos de apoio não consultados', e.message); return null; });
    const textoDe = async u => { const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.text(); };
    const [sen, notas] = await Promise.all([
      !it.provisorio && typeof senadoApoioDaMateria === 'function' && senadoTemSigla(it.sigla) ? comPrazo(senadoApoioDaMateria(mat, fetchJson)) : null,
      typeof consultoriasBuscarNotas === 'function' ? comPrazo(consultoriasBuscarNotas(mat, textoDe)) : null,
    ]);
    apoioSenado = [...((sen && sen.documentos) || []), ...(notas || [])];
    if (btnAntes) { btnAntes.disabled = false; btnAntes.innerHTML = rotAntes; }
  }
  // --- provedor e modelo confirmados no diálogo ----------------------------
  const esc = await confirmarModeloParecer(it, { apoioSenado });
  if (!esc) return;
  const pid = esc.pid;
  // A cópia da NTA manual é feita agora, antes de gastar a geração: sem cópia, não se gera por cima.
  if (destino.manual) {
    try { await guardarNtaAnterior(destino.chave); }
    catch (e) { mostrarToast(`Não consegui guardar a cópia da NTA elaborada pela equipe (${e.message}). Nada foi gerado, e a NTA atual segue como está.`, 'erro'); return; }
  }

  const card = document.querySelector(`.an-card[data-chave="${it.chave}"]`);
  const btn = card?.querySelector('[data-role=btn-parecer]');
  const rot = btn ? btn.innerHTML : '';
  // O botão mostra a etapa e o tempo decorrido: com raciocínio alto uma etapa leva minutos,
  // e "apurando…" parado por cinco minutos parece travamento.
  const t0 = Date.now(); let etapaAtual = '', interrompida = false;
  let retomavel = [], pPipeline = null;   // etapas guardadas para a retomada; as chamadas, para o registro da falha
  const mostrar = () => { if (btn) btn.innerHTML = `<span class="an-spinner"></span> ${etapaAtual} ${Math.round((Date.now() - t0) / 1000)}s`; };
  const passo = t => { etapaAtual = t; mostrar(); };
  const relogio = setInterval(mostrar, 1000);
  if (btn) btn.disabled = true;
  iaInFlightInc();

  try {

    // --- insumos: documentos, temas, situação --------------------------------
    passo('localizando documentos…');
    const temas = await temasDaProposicao(it.enriquecimento?.idProposicao);
    const situacao = await situacaoDaProposicao(it.enriquecimento?.idProposicao);
    // Documento próprio do(a) analista (anexado nesta aba, ou os links da análise gravada) tem preferência.
    const proprios = docsProprios(it);
    const docsMeta = proprios ? await documentosComAnalista(it, proprios) : await escolherDocumentos(it);
    if (!docsMeta.length) {
      mostrarToast('A Câmara ainda não tem documento desta matéria — anexe o texto para gerar a NTA.', 'aviso');
      abrirDocAnalista(it, 'A Câmara ainda não tem documento desta matéria. Anexe o texto (PDF ou link) para gerar a Nota Técnica Analítica (NTA) sobre ele.');
      return;
    }
    // Os documentos de apoio escolhidos no diálogo (Senado e consultorias) entram DEPOIS dos da Câmara: o texto em votação continua
    // sendo o primeiro da lista. Não levam a marca doSenado, que é a do item sem registro na Câmara.
    for (const d of esc.apoioSenado || []) if (!docsMeta.some(x => x.url === d.url)) docsMeta.push(d);
    const docs = [];
    for (const d of docsMeta) {
      try { docs.push({ rotulo: d.rotulo, url: d.url, buffer: d.buffer ? d.buffer.slice(0) : await baixarPdf(d.url) }); }
      catch (e) { console.warn('Parecer: documento não baixado', d.rotulo, e.message); }
    }
    if (!docs.length) { mostrarToast('Nenhum documento pôde ser baixado.', 'aviso'); return; }

    // --- o que o módulo de Plenário sabe da tramitação -----------------------
    // Mesma lógica de casos da nota (escolherDocumentos/classificarCenario):
    // cenário, texto em votação, relator, documentos, emendas, comissões,
    // apensados. Vai ao modelo como fato do sistema e é impresso na 1ª página.
    passo('levantando a tramitação…');
    const enr = it.enriquecimento || {};
    const rel = it.relator || enr.relator || null;
    let emendas = [];
    if (enr.idProposicao && !ehMPV(it)) {
      try { emendas = (await listarEmendas(enr.idProposicao)).filter(e => !docsMeta.some(d => d.url === e.url)); }
      catch (e) { console.warn('Parecer: emendas não listadas', e.message); }
    }
    // Emendas anexadas (até 8, as mais recentes): o modelo sintetiza cada uma com trecho.
    for (const e of emendas.slice(-8)) {
      try { docs.push({ rotulo: `Emenda — ${e.rotulo}`, url: e.url, buffer: await baixarPdf(e.url) }); e.anexada = true; }
      catch (err) { console.warn('Parecer: emenda não baixada', e.rotulo, err.message); }
    }
    const processo = {
      cenario: docsMeta.some(d => d.doAnalista) ? docanCenario(docsMeta) : docsMeta.some(d => d.doSenado) ? SENADO_CENARIO : it.tipoCategoria === 'projeto' ? classificarCenario(docsMeta) : '',
      textoEmVotacao: docsMeta[0]?.rotulo || '',
      relator: rel && rel.nome ? { nome: rel.nome, partido: rel.partido || '', uf: rel.uf || '', data: rel.data || '' } : null,
      documentos: docs.map(d => ({ rotulo: d.rotulo })),
      emendas: emendas.map(e => ({ rotulo: e.rotulo, url: e.url, anexada: !!e.anexada })),
      comissoes: [...(enr.pareceresPlenario?.comissoes || [])].sort((a, b) => (a.data || '').localeCompare(b.data || '')).map(pc => ({ comissao: pc.especial ? 'Comissão Especial' : pc.comissao, dataBR: pc.dataBR || '', ...(pc.votado === false ? { naoVotado: true } : {}) }))
        .concat((it.pareceresComissao || []).map(pc => ({ comissao: pc.comissao, posicao: pc.posicao || '', relator: pc.relator || '' }))),
      apensados: (enr.apensadosPodemos || []).map(ap => { const aut = (ap.autores || []).map(a => a.nome).filter(Boolean).join(', '); return `${ap.siglaTipo || ''} ${ap.numero || ''}/${ap.ano || ''}${aut ? ' — ' + aut : ''}`.trim(); }).filter(x => !/^\/$/.test(x)),
    };

    // --- o pipeline NOVO (pe5-pipeline.js, 17/11/2026), com o fetch e o pdf.js da extensão ---------------
    // O programa entrega tramitação, votações, voto da bancada, fase, lei vigente e câmbio; o modelo lê os
    // documentos como TEXTO (uma vez), pesquisa o debate, a experiência internacional e o contexto, redige
    // em blocos e revisa. O pipeline anterior (pipeline-parecer.js) segue no repositório só para abrir os
    // pareceres já salvos.
    const dataPauta = (String(state.pauta?.id || '').match(/^(\d{2})-(\d{2})-(\d{4})/) || []).slice(1).join('/');
    const ctx = {
      identificacao: `${it.sigla} ${it.numero}/${it.ano}`, sigla: it.sigla, numero: it.numero, ano: it.ano,
      ementa: it.ementa || '', idProposicao: enr.idProposicao || null, docs, temas, hoje: new Date(),
      textoEmVotacao: docsMeta[0]?.rotulo || '', geradoPor: cfg.nomeUsuario || 'equipe',
      disponiveis: emendas.filter(e => !e.anexada).map(e => ({ rotulo: `Emenda — ${e.rotulo}`, url: e.url, motivo: 'emenda não incluída na leitura (são lidas as oito mais recentes)' })),
      // Nota avulsa ou individual não está em pauta de Plenário: o título dela ("Nota técnica — PL 4675/2025") ia ao
      // modelo como "consta da pauta", e a NTA saía cobrando uma nota técnica que não existe.
      pauta: state.pauta && state.pauta.origem !== 'avulsa' ? { titulo: state.pauta.titulo || state.pauta.nome || '', data: dataPauta } : null,
    };
    // --- retomada: a geração anterior desta NTA, com os mesmos documentos, parou no meio ---------------------
    const assinatura = assinaturaDocsNta(docs);
    limparRascunhosNtaAntigos();   // em segundo plano: não segura a geração
    let rasc = null;
    try { rasc = await carregarRascunhoNta(destino.chave); } catch (e) { console.warn('NTA: rascunho não lido', e.message); }
    if (rasc && rasc.meta.assinatura !== assinatura) { await apagarRascunhoNta(destino.chave); rasc = null; }   // documentos mudaram
    if (rasc) {
      const feitas = listaEtapasNta(Object.keys(rasc.etapas));
      const retomar = confirm(`A geração anterior desta NTA${rasc.meta.em ? ` (${formatDataHora(rasc.meta.em)}${rasc.meta.modelo ? `, ${rasc.meta.modelo}` : ''})` : ''} parou${rasc.meta.falhaEtapa ? ` em: ${nomeEtapaNta(rasc.meta.falhaEtapa)}` : ''}.\n\n`
        + `Já estão guardadas: ${feitas}.\n\nOK: retomar de onde parou, sem pagar essas etapas de novo.\nCancelar: gerar do zero.`);
      if (!retomar) { await apagarRascunhoNta(destino.chave); rasc = null; }
    }
    if (rasc) { ctx.retomada = { ...rasc.etapas, chamadas: rasc.chamadas }; retomavel = Object.keys(rasc.etapas); }
    let filaRascunho = Promise.resolve();
    const metaRascunho = () => ({ em: new Date().toISOString(), por: cfg.nomeUsuario || 'equipe', provedor: pid, modelo: esc.modelo, materia: ctx.identificacao, assinatura, etapas: retomavel });
    const io = {
      // `pensar` vem do pipeline: alto na leitura e na redação, médio nas pesquisas e na revisão.
      // `ler`: nas pesquisas, o modelo abre e lê as páginas além de buscar (ver LEITURA DE PÁGINAS em ia-comum.js).
      // `json`: as etapas sem busca respondem em JSON (no Gemini, o modo de resposta JSON).
      chamarModelo: ({ prompt, pdfBuffers, web, pensar, buscas, ler, json }) => chamarIA({ provedorId: pid, apiKey: esc.apiKey, modelo: esc.modelo, prompt, pdfBuffers, web: !!web, opcoes: { maxSaida: 32000, pensar: pensar || 'medio', stream: true, ...(buscas ? { maxBuscas: buscas } : {}), ...(ler ? { lerPaginas: true } : {}), ...(json ? { json: true } : {}) } }),
      fetchFn: (u, o) => fetch(u, o),
      lerPdf: b => extrairTextoPdf(b.slice(0)),
      onPasso: passo,
      // cada etapa cara, assim que sai: é o que a próxima geração retoma se esta cair
      // As gravações vão em FILA (16/12/2026): as buscas da pesquisa terminam em paralelo, e uma gravação que chegasse
      // fora de ordem poria no banco a lista de chamadas mais antiga.
      salvarEtapa: (nome, dados, chamadas) => {
        const vez = filaRascunho.then(async () => {
          if (!retomavel.includes(nome)) retomavel.push(nome);
          pPipeline = { chamadas };
          const r = await fetch(NTA_RASCUNHO_PATH(destino.chave), { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [`etapas/${nome}`]: JSON.stringify(dados), chamadas: JSON.stringify(chamadas), meta: metaRascunho() }) });
          if (!r.ok) { retomavel = retomavel.filter(x => x !== nome); throw new Error(`HTTP ${r.status}`); }
        });
        filaRascunho = vez.catch(() => {});
        return vez;
      },
    };
    const p = await gerarParecerPE5(ctx, io);
    if (p.erro) { pPipeline = p; throw Object.assign(new Error(p.erro), { etapaNta: p.etapa || '' }); }
    p.modelo = esc.modelo;
    p.escolha = { faixa: esc.faixa || '', motivo: esc.motivo || '', ressalva: esc.ressalva || '' };
    p.processo = processo;                       // cenário e documentos, como o módulo de Plenário os vê
    p.meta = { em: new Date().toISOString(), por: p.geradoPor, modelo: esc.modelo, pontos: p.conferencia?.atencao || 0, versao: 5 };
    it.parecer = p;
    it.parecerMeta = p.meta;
    // Um parecer custa de 7 a 12 minutos e centenas de milhares de tokens:
    // falha de gravação NÃO pode passar como sucesso. Antes, o erro ia para o
    // console, o toast dizia "gerado" e o documento sumia ao recarregar a pauta
    // (varredura de 15/09/2026).
    let salvoNoFirebase = true, erroSalvar = '';
    try {
      delete it._chaveParecer;   // NTA nova é desta pauta: a das notas individuais, se era a exibida, fica como está
      // A chave é a conferida antes de gerar (destino.chave): a mesma em que se perguntou sobre a NTA manual.
      const r = await fetch(PARECER_PATH(destino.chave), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      salvoNoFirebase = false; erroSalvar = e.message;
      console.warn('Firebase:', e.message);
    }
    atualizarBotaoParecer(it);
    // NTA pronta e gravada: o rascunho da retomada não serve mais (sem gravar, ele fica: a geração pode ser retomada)
    if (salvoNoFirebase) await apagarRascunhoNta(destino.chave);
    else interrompida = retomavel.length > 0;

    abrirParecerEspecialista(it);
    if (p.versao === 5) {
      const c = p.conferencia || {}, cons = p.consumo || {};
      mostrarToast(`NTA gerada em ${String(cons.minutos ?? '?').replace('.', ',')} min${cons.total ? `, ${Math.round(cons.total / 1000)} mil tokens` : ''}. ${c.resumo || ''}${c.atencao ? ' Veja o relatório de conferência.' : ''}`, c.criticos ? 'aviso' : 'sucesso');
      if (!salvoNoFirebase) mostrarToast(`ATENÇÃO: a NTA NÃO foi salva no Firebase (${erroSalvar}). Ela está aberta nesta aba, mas some ao recarregar — exporte o PDF agora e tente gerar de novo mais tarde.`, 'erro');
      return;
    }
    const pontos = p.pontosDeAtencao || [];
    mostrarToast(pontos.length
      ? `Parecer gerado: ${p.lentes.length} lente(s), ${p.tese.afirmacoes.length} afirmação(ões) sustentadas. A conferência anotou ${pontos.length} ponto(s) de atenção (${pontos.map(x => x.codigo).join(', ')}) — veja no relatório de conferência.`
      : `Parecer gerado sem ressalvas na conferência: ${p.lentes.length} lente(s), ${p.tese.afirmacoes.length} afirmação(ões) sustentadas, ${p.chamadas.length} chamadas.`,
      pontos.length ? 'aviso' : 'sucesso');
    if (!salvoNoFirebase) {
      mostrarToast(`ATENÇÃO: a NTA NÃO foi salva no Firebase (${erroSalvar}). Ela está aberta nesta aba, mas some ao recarregar — exporte o PDF agora e tente gerar de novo mais tarde.`, 'erro');
    }

  } catch (e) {
    interrompida = retomavel.length > 0;
    if (!isAbortError(e)) {
      console.error('NTA:', e, pPipeline);
      const minutos = Math.round((Date.now() - t0) / 6000) / 10;
      const chamadas = (pPipeline && Array.isArray(pPipeline.chamadas)) ? pPipeline.chamadas : [];
      const tok = chamadas.filter(c => !c.anterior).reduce((s, c) => s + (c.tokens?.total || 0), 0);
      const etapaFalha = e.etapaNta || '';
      mostrarFalhaNta(`A NTA de ${it.sigla} ${it.numero}/${it.ano} não foi gerada.\n`
        + `${etapaFalha ? `Parou em: ${nomeEtapaNta(etapaFalha)}. ` : ''}${e.message}\n`
        + `${minutos} min · ${chamadas.filter(c => !c.anterior).length} chamada(s)${tok ? ` · ${Math.round(tok / 1000)} mil tokens` : ''}.\n`
        + (interrompida ? `Guardado para a retomada: ${listaEtapasNta(retomavel)}. Clique em "↻ Retomar NTA" para continuar de onde parou, sem pagar essas etapas de novo.` : 'Nenhuma etapa ficou guardada: a próxima geração começa do zero.'));
      // registro para diagnóstico (sem a chave de API e sem o texto dos documentos)
      const falha = { em: new Date().toISOString(), chave: destino.chave, materia: `${it.sigla} ${it.numero}/${it.ano}`, por: cfg.nomeUsuario || 'equipe', provedor: pid, modelo: esc.modelo,
        etapa: etapaFalha, erro: String(e.message || e).slice(0, 2000), minutos, retomavel, chamadas: JSON.stringify(chamadas).slice(0, 60000) };
      try { await fetch(NTA_FALHAS_PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(falha) }); } catch (_) {}
      if (interrompida) { try { await fetch(NTA_RASCUNHO_PATH(destino.chave, 'meta'), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ falhaEtapa: etapaFalha, falhaErro: falha.erro.slice(0, 500), falhaEm: falha.em }) }); } catch (_) {} }
    }
  } finally {
    clearInterval(relogio);
    iaInFlightDec();
    if (btn) { btn.disabled = false; btn.innerHTML = rot; }
    rotularBotaoNta(it, interrompida, card);
  }
}

/**
 * Abre o parecer (ou, com documento = 'conferencia', o relatório de
 * conferência) no MESMO formato da pauta exportada (parecer-html.js), com
 * paged.js para número de página e índice. O parecer abre sempre, sem carimbo
 * de conferência: os pontos de atenção ficam no relatório de conferência.
 */
/**
 * NTA elaborada à mão pela equipe (fora do gerador): o registro guarda o documento pronto em `html`, já com a
 * identidade da NTA e os números do índice. Abre e imprime pelo próprio Chromium, sem o Paged.js (o @page do
 * documento numera as páginas). Não há relatório de conferência: a conferência é da NTA gerada por IA.
 */
/**
 * O documento da NTA manual vem do Firebase e é escrito numa janela da extensão: sai dele tudo o que não é
 * texto, tabela, imagem embutida e estilo. A política de segurança da extensão já barra script e atributo de
 * evento, mas não barrava redirecionamento (<meta http-equiv="refresh">), formulário nem página embutida
 * (teste de 08/12/2026, na extensão carregada no Chromium). Link para fora abre em outra aba.
 */
const NTA_MANUAL_TAGS_FORA = 'script,iframe,frame,frameset,object,embed,applet,portal,form,input,button,textarea,select,option,base,link,meta[http-equiv],noscript,template,audio,video,source,track,dialog';
function limparHtmlNtaManual(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll(NTA_MANUAL_TAGS_FORA).forEach(el => el.remove());
  for (const el of doc.querySelectorAll('*')) {
    for (const at of [...el.attributes]) {
      const nome = at.name.toLowerCase(), valor = at.value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
      const endereco = ['href', 'src', 'xlink:href', 'action', 'formaction', 'background', 'poster'].includes(nome);
      if (nome.startsWith('on') || nome === 'srcdoc' || nome === 'formaction' || nome === 'action'
        || (endereco && /^(javascript|vbscript|data:(?!image\/(png|jpe?g|gif|webp);))/.test(valor))) el.removeAttribute(at.name);
    }
    if (el.tagName === 'A' && /^https?:/i.test(el.getAttribute('href') || '')) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
  }
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}

function abrirParecerManual(p, documento = 'parecer') {
  if (documento === 'conferencia') { mostrarToast('Esta NTA foi elaborada manualmente pela equipe e não tem relatório de conferência.', 'aviso'); return; }
  if (!p.html) { mostrarToast('A NTA salva está sem o documento.', 'erro'); return; }
  const html = limparHtmlNtaManual(p.html);
  const w = window.open('', '_blank', 'width=900,height=760');
  if (!w) { mostrarToast('Permita pop-ups para abrir a NTA.', 'aviso'); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  let impresso = false;
  const imprimir = () => { if (impresso || w.closed) return; impresso = true; try { w.focus(); w.print(); } catch (_) {} };
  if (w.document.readyState === 'complete') setTimeout(imprimir, 300); else w.addEventListener('load', () => setTimeout(imprimir, 300));
  setTimeout(imprimir, 5000);
}

async function abrirParecerEspecialista(it, documento = 'parecer') {
  const p = it.parecer;
  if (!p) return;
  if (p.manual) { abrirParecerManual(p, documento); return; }
  const novoFormato = p.versao === 5;          // pe5-*.js; os salvos antes de 17/11/2026 abrem pelo código antigo
  if (!novoFormato && (!p.ficha || !p.rubrica)) { mostrarToast('Esta NTA foi gerada por uma versão anterior; gere de novo.', 'aviso'); return; }
  const conferencia = documento === 'conferencia';
  const w = window.open('', '_blank', 'width=900,height=760');
  if (!w) { mostrarToast('Permita pop-ups para abrir a NTA.', 'aviso'); return; }
  w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Gerando PDF…</title></head>'
    + `<body style="font-family:Segoe UI,Arial,sans-serif;color:#555;padding:48px;font-size:14px">Preparando ${conferencia ? 'o relatório de conferência' : 'a Nota Técnica Analítica'}…</body></html>`);
  w.document.close();

  const logoDataUrl = await carregarLogoDataUrl();
  if (w.closed) return;
  const opts = { materia: `${it.sigla} ${it.numero}/${it.ano}`, logoDataUrl, css: CSS_IMPRESSAO_PLENARIO };
  w.document.open();
  w.document.write(novoFormato ? (conferencia ? htmlConferenciaPE5(p, opts) : htmlParecerPE5(p, opts)) : (conferencia ? htmlConferencia(p, opts) : htmlParecer(p, opts)));
  w.document.close();

  let impresso = false;
  const imprimir = () => { if (impresso || w.closed) return; impresso = true; try { w.focus(); w.print(); } catch (_) {} };
  w.PagedConfig = { auto: true, after: imprimir };
  const sc = w.document.createElement('script');
  sc.src = chrome.runtime.getURL('libs/paged.polyfill.js');
  sc.onerror = imprimir;
  w.document.head.appendChild(sc);
  setTimeout(imprimir, 30000);
}
