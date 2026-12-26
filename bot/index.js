// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
const BOT_REV = 'f4ae9448a321e1e97364ff634b802bb7953d8e2f1cc9d3bf4d0ae7d51f8b6494';
const crypto = require('crypto');
const { Bot, InlineKeyboard, InputFile } = require('grammy');

const { BOT_TOKEN, GRUPO_CHAT_ID, ADMIN_USER_ID, CRON_MINUTOS, TRANSCRIBE_GEMINI_KEY, SENHA_ACESSO, MONITOR_ATIVO, MONITOR_ENSAIO, ALLOWED_USER_IDS, MP_MONITOR, DADOS_DIR } = require('./src/config');
const { recuperarLacunasBot, textoLacunas, verificarPautaNova, resumoPauta, baixarPautaAtual, montarPautaFirebase, pautaJaExiste, gravarPauta, rotuloSituacao, rotuloPauta, ultimasPautas, pautaPorId, chavesComAnalise, contarAnalisesDaPauta, verificarJaImportada } = require('./src/pauta');
const { getPerfil, setPerfil, perfilMP, removerChave, isAutorizado, autorizar, revogar, listarAutorizados } = require('./src/store');
const { PROVEDORES, testarChave, transcreverAudio, listarModelos } = require('./src/ia');
const { perguntar, limparConversa, conversaDe, extrairRefProposicao, listarDocumentos, agregarDocumentos, carregarAnaliseMaisRecente, mostrarNota, documentosParaBaixar, baixarDocumento } = require('./src/perguntar');
const { gerarDigest, elaborarMinuta, pdfMinuta, listarAssinantes, assinar, desassinar, ehAssinante, jaEnviadoNaSemana, marcarEnvioDaSemana, ehHoraDoEnvio } = require('./src/digest');
const { gerarResumoRodaViva, ultimoEpisodio, ehHoraDoEnvioRodaViva, jaEnviadoRodaViva, marcarEnvioRodaViva, episodioRecente, ajustarAgendaRodaViva } = require('./src/rodaviva');
const { conversar, limparMemoria } = require('./src/agente');
const { comRepeticao } = require('./src/reenvio');
const { listarVotacoesDia, placarVotacao } = require('./src/votacao');
const { descobrirSessaoPortal, paginaSessao, parseItens, parsePlacarPortal, identificarItem } = require('./src/portal');
const { importarOrdemDoDiaDeHoje, importarOrdemDoDia, eventosDeliberativos, buscarOrdemDoDia, itensDaPauta } = require('./src/odd');
const { definirPautaAtiva, pautaDoUsuario } = require('./src/sessao');
const { imagemVotacao } = require('./src/imagem');
const { analisarPauta, exportarPdfPauta, resumoSessao, notaAvulsa, rotinaPautaDaSessao } = require('./src/worker');
const { setAutoLigado, statusAuto, autoLigado, rotinaAuto, retomarRotinasInterrompidas } = require('./src/auto');
const { criarRevezamento } = require('./src/auto-chaves');
const ZAP = require('./src/zap');
const { SIGLAS_AVULSA, entradaDoTexto, refDoTexto: refAvulsaDoTexto, pedidoDeAvulsa, refDoPdf, resolverProposicao, resumoNotasExistentes, rotuloProp, chaveProp } = require('./src/avulsa');
const { fbGet, fbPut } = require('./src/firebase');
const { iniciarMonitor, setMonitorLigado, statusMonitor, marcarOddImportada, listarMsgsGrupo, revisarMsgGrupo, registrarMsgGrupo, carregarMsgsGrupo, setFaltantesAuto, getFaltantesAuto } = require('./src/monitor');
const { iniciarConvocacoes } = require('./src/convocacao');
const { payloadWhatsApp } = require('./src/whatsapp');
const { statusPlenario } = require('./src/plenariocosev');
const { fazerBackup, listarBackups, restaurarFaltantes } = require('./src/backup');
const { consultarPauta, listarReunioesDeliberativas, varrerComissoesPartido } = require('./src/comissoes');
const { resumoOradoresDaData } = require('./src/oradores');
const { faltamVotar, formatarFaltantes, formatarFaltantesTexto } = require('./src/faltamvotar');
const CELULARES = require('./src/celulares');
const VIGIA_COMISSOES = require('./src/vigia-comissoes');
const { montarFicha, formatarFatos, resumirFicha } = require('./src/materia');
const { abrirAta, ataAberta, anotar, apagarNota, descartarAta, fecharAta, ultimaAtaFechada, listarNotas, gerarMensagem, diaBR: diaBRAta, horaBR: horaBRAta } = require('./src/ata');
const { aplicarUpdate, statusUpdate } = require('./src/autoupdate');
const { consultarRegimento, consultarRegimentoIA, formatarRegimento, aquecerRegimento } = require('./src/regimento');
const { extrairTextoPdf, parsearPauta } = require('./src/parser');
const {
  atualizarLeisAprovadas, legislaturaAtual, legislaturaValida, legislaturasEmRefresh,
  conferirLegislaturaComApi, situacaoLeisAprovadas,
} = require('./src/leisaprovadas');
const { atualizarMapaTerritorial, ANOS_SUPORTADOS: ANOS_LABSMAPA } = require('./src/labsmapa');
const mpLib = require('./src/mp');
const { criarRotinaMP } = require('./src/mp-rotina');
const { pdfRelatorio, nomeDoArquivo: nomeRelatorioVotacoes, quantasVotacoes } = require('./src/relatorio-votacoes');

const bot = new Bot(BOT_TOKEN);

// Interceptador de API (transformer do grammY): TODA mensagem de TEXTO que o
// bot enviar ao GRUPO — por qualquer caminho (anúncios do monitor, respostas
// de comando no grupo, agente, Roda Viva…) — entra no registro das últimas 5
// revisáveis (/revisar_msg). Um ponto único, em vez de instrumentar cada reply.
if (GRUPO_CHAT_ID) {
  bot.api.config.use(async (prev, method, payload, signal) => {
    const res = await prev(method, payload, signal);
    if (method === 'sendMessage' && res.ok && String(payload.chat_id) === String(GRUPO_CHAT_ID)) {
      try { registrarMsgGrupo(payload.chat_id, res.result, payload.text || ''); } catch (_) {}
    }
    return res;
  });
}
// Formato do WHATSAPP em TODA mensagem (pedido de 10/11/2026): texto puro com
// *negrito*/_itálico_ visíveis, para a equipe copiar e colar sem retoque — ver
// src/whatsapp.js. Instalado DEPOIS do registro acima, roda antes dele (o
// grammY chama primeiro o último transformer): o /revisar_msg guarda o texto
// já convertido.
bot.api.config.use((prev, method, payload, signal) => prev(method, payloadWhatsApp(method, payload), signal));
carregarMsgsGrupo();   // registro persistido (Firebase) — vale mesmo com o monitor desligado
aquecerRegimento();    // pré-carrega o Regimento Interno (consulta instantânea depois)

const TEXTO_AJUDA =
  'SisPode Bot — Liderança do Podemos na Câmara\n\n' +
  'Comandos:\n' +
  '/pauta — PDF institucional da pauta em uso, com as análises\n' +
  '/trocarpauta — lista as pautas do SisPode para ESCOLHER qual usar; botão "Buscar on-line" consulta o site da Câmara (semanal + Ordem do Dia)\n' +
  '/importar — importa a Pauta da Semana do site para o SisPode (pede confirmação)\n' +
  '(também importo uma pauta se você me ENVIAR O PDF dela aqui no privado)\n' +
  '/ordemdodia — importa a Ordem do Dia (pauta diária) da sessão de hoje\n' +
  '/listar — lista os itens da pauta em uso\n' +
  '/analisar — gera as notas técnicas da pauta importada (na sua chave; pede confirmação)\n' +
  '/avulsa PL 1234/2025 — nota técnica de proposição FORA da pauta, em PDF institucional (sem índice), para conteúdo avulso ao parlamentar. Aceita o número, o link da Câmara, ou /avulsa e depois o PDF da proposição; também entende o pedido por texto ou voz ("gerar uma nota avulsa do PLP 42 de 2023") (no privado; na sua chave; pede confirmação)\n' +
  '/perguntar PL 1234/2026 <pergunta> — pergunta sobre um item da pauta (usa a nota técnica e os documentos da matéria)\n' +
  '/perguntar <pergunta> — pergunta sobre a pauta em geral\n' +
  '/nota PL 1234/2026 — mostra a nota técnica COMO ESTÁ SALVA no painel (texto integral, sem a IA reprocessar)\n' +
  '/zap PL 1234/2026 — mensagem de WhatsApp sobre o MÉRITO, tirada da nota salva no SisPode (a NTA, se houver; senão a nota técnica). Também vale para PDF de nota técnica: no grupo sai sozinha quando o PDF é das nossas notas; qualquer outro PDF, com a legenda "zap" ou /zap em resposta ao arquivo. Em linguagem natural: "monta o zap do PL 1234/2026" (no grupo, me mencionando). Se a mensagem da nota atual já foi gerada (aqui ou no botão "WhatsApp" do painel), mando a guardada, sem nova chamada de IA; "/zap PL 1234/2026 regerar" gera outra\n' +
  '/comissao <comissão> [data] — pauta de uma COMISSÃO da Câmara (ex.: /comissao CCJ hoje)\n' +
  '/comissoeshoje [data] — quais comissões têm reunião deliberativa\n' +
  '/varrercomissoes [data] — varre as comissões atrás de projetos do Podemos (autoria/relatoria)\n' +
  '(em linguagem natural: "tem projeto do Podemos na CCJ amanhã?", "quais comissões se reúnem hoje?")\n' +
  '/votacao [dd/mm/aaaa] — votações nominais do Plenário; gera a IMAGEM do placar da bancada\n' +
  '/quorum — presença AO VIVO no Plenário (painel público do app Infoleg)\n' +
  '/oradores [dd/mm/aaaa] [filtro] — quem falou/foi chamado/aguarda para falar na sessão, por lista (Breves, Lideranças, Discussão/Encaminhamento). Ex.: /oradores · /oradores 15/07/2026 · /oradores breves\n' +
  '/grupocomissoes — (admin, no grupo) esse grupo passa a receber o mapa das comissões (seg., ter. e qua., 14h) e o acompanhamento das votações dos projetos do Podemos (ter., qua. e qui.); /grupocomissoes sair desliga\n' +
  '/celulares — (admin, privado) cadastra os celulares da bancada, que saem ao lado do nome na lista de quem falta votar; /celular Nome número corrige um\n' +
  '/faltamvotar — na votação NOMINAL aberta, quem do Podemos ainda não votou. Admin: /faltamvotar auto on|off — acompanhamento automático: desde a abertura da votação, uma mensagem no grupo com quem do Podemos falta, atualizada a cada 5 segundos\n' +
  '/regimento <artigo|dúvida> (ou /ri) — texto VIGENTE do Regimento Interno. Ex.: /ri 95 · /ri verificação de votação · /ri quantas assinaturas para CPI\n' +
  '/ata — modo de anotação da Reunião de Líderes: você vai escrevendo (ou ditando) o que for definido e, ao final, eu monto a mensagem pronta para repassar aos deputados no WhatsApp. /ata ver · /ata apagar 3 · /ata fim · /ata ultima\n' +
  '/resumo [dd/mm/aaaa] — resumo da sessão (mesma mensagem do botão "Resultado da Sessão" do painel)\n' +
  '/monitor — status do monitor de sessão ao vivo (admin: /monitor on|off)\n' +
  '(relatório das votações nominais: encerrada a Ordem do Dia, pergunto ao administrador se gero o PDF — como votou a bancada do Podemos em relação ao Governo e a relação nominal de cada votação — e, com o sim, posto no grupo)\n' +
  '/auto — modo automático: quando sai convocação com pauta, o bot importa a pauta, gera as notas pendentes (na chave do administrador), regera a nota da matéria que teve parecer novo e põe no grupo o PDF, os apelidos e os itens do Podemos (admin: /auto on|off). Com o modo ligado, admin ou autorizado pode mandar o PDF de uma pauta no grupo: se ela ainda não está no SisPode, sigo a mesma rotina\n' +
  '/chavesauto — (admin) escolhe, por botões, de quais usuários autorizados as chaves de IA entram no revezamento das notas do modo automático (uma nota em cada chave)\n' +
  '/mp 1404 — nota técnica de MEDIDA PROVISÓRIA em Word, para revisar e editar: busco o texto no Planalto, calculo os prazos (emendas, sobrestamento, eficácia) e redijo a nota na sua chave. Vai só para você, no privado, com a mensagem pronta para o grupo dos deputados. Aceita também /mp 1404/2026\n' +
  '(MP nova: confiro o Planalto de tempos em tempos e aviso o administrador e quem ele marcar em /mpdestinos, com os prazos; a nota dessas sai quando o administrador pede no botão do aviso)\n' +
  '/mpdestinos — (admin) escolhe, por botões, quais usuários autorizados (e o grupo) recebem os avisos e as notas de MP\n' +
  '/backups — (admin) backups locais de pautas e análises; restaura o que faltar\n' +
  '/documentos PL 1234/2026 — lista documentos da tramitação que NÃO entraram na nota\n' +
  '/baixar PL 1234/2026 — envia os PDFs (usados na nota + adicionais) para você baixar\n' +
  '/agregar 1,3 — inclui documentos listados na conversa (a IA passa a considerá-los)\n' +
  '/digest — 📺 radar de imprensa (Fantástico, JN, Profissão Repórter, Globo Rural, Ag. Brasil): temas + relevância legislativa + minuta em PDF (assinantes; segundas 7h)\n' +
  '/rodaviva — 📺 resumo da entrevista do Roda Viva (TV Cultura): convidado + principais pontos; automático no grupo às terças 8h. Admin: /rodaviva off · on · status · terça 9h (mudar agenda)\n' +
  '/limpar — zera a conversa atual com a IA\n' +
  '/config — configura seu provedor e chave de IA (somente no privado)\n' +
  '/minhachave — mostra qual chave está configurada (mascarada)\n' +
  '/removerchave — apaga sua chave\n' +
  '/modelo <id> — troca o modelo do seu provedor (opcional); /modelo listar mostra os disponíveis\n' +
  '/modelomp <id> — modelo só para as notas de MP (o resto segue no /modelo); /modelomp listar · /modelomp padrao volta ao do /modelo\n' +
  '/ajuda — esta mensagem\n\n' +
  'Também converso em linguagem natural e por mensagens de voz (no privado; no grupo, me mencione ou responda a uma mensagem minha) — posso consultar a pauta, notas técnicas, comissões, o plenário ao vivo e os sites oficiais (Câmara/Senado/Planalto/DOU) para responder. Preciso da sua chave configurada em /config.';

// Estados voláteis
const configPendente = new Map();  // userId → { provedor }        (fluxo /config)
const importPendente = new Map();  // token  → { doc, ts }         (confirmação de /importar)
const pedidosAcesso  = new Map();  // userId → nome                (aprovação pelo admin)
const pautaEscolha   = new Map();  // token  → { id, ts }          (escolha de pauta do Firebase)
const IMPORT_TTL = 10 * 60e3;

const ehPrivado = ctx => ctx.chat?.type === 'private';
const nomeDe    = ctx => [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ') || (ctx.from?.username ? '@' + ctx.from.username : '');

// Fatia mensagens acima do limite de 4096 do Telegram, quebrando em fim de
// linha; um teclado inline opcional vai na ÚLTIMA parte.
function fatiarMensagem(texto, tam = 3900) {
  const partes = [];
  let resto = String(texto || '');
  while (resto.length > tam) {
    let corte = resto.lastIndexOf('\n', tam);
    if (corte < tam * 0.5) corte = tam;
    partes.push(resto.slice(0, corte));
    resto = resto.slice(corte).replace(/^\n+/, '');
  }
  if (resto) partes.push(resto);
  return partes;
}

async function responderLongo(ctx, texto, teclado, { md = false } = {}) {
  const partes = fatiarMensagem(texto);
  for (let i = 0; i < partes.length; i++) {
    const ultima = i === partes.length - 1;
    const base = ultima && teclado ? { reply_markup: teclado } : {};
    if (md) {
      // Negrito Telegram (*texto*); se algum trecho quebrar o parse, cai p/ texto puro
      try { await ctx.reply(partes[i], { ...base, parse_mode: 'Markdown' }); continue; }
      catch (_) { /* fallback abaixo */ }
    }
    await ctx.reply(partes[i], base);
  }
}

async function enviarLongo(api, chatId, texto, teclado) {
  const partes = fatiarMensagem(texto);
  for (let i = 0; i < partes.length; i++) {
    const ultima = i === partes.length - 1;
    await api.sendMessage(chatId, partes[i], ultima && teclado ? { reply_markup: teclado } : undefined);
  }
}

// ============================================================
//  Acesso — palavra-chave (SENHA_ACESSO) ou aprovação do admin
// ============================================================
// Controle antichute: 5 erros de senha → bloqueio de 1 h.
const tentativasSenha = new Map();  // userId → { erros, bloqueadoAte }
const MAX_TENTATIVAS  = 5;
const BLOQUEIO_MS     = 60 * 60e3;

const TEXTO_BOAS_VINDAS =
  'Você foi autorizado(a) a usar o SisPode Bot! 🎉\n\n%AJUDA%' +
  '\n\nDica: comece configurando sua chave de IA com /config (aqui no privado).';

async function tratarNaoAutorizado(ctx) {
  const id   = String(ctx.from?.id || '');
  const nome = nomeDe(ctx);
  // Só interage no privado — em grupo, não autorizado é silêncio.
  if (ctx.chat?.type !== 'private' || !ctx.message?.text) return;
  const texto = ctx.message.text.trim();

  // Qualquer comando (/start, /ajuda…) de não autorizado → convite/pedido;
  // só texto livre conta como tentativa de senha.
  if (texto.startsWith('/') || !SENHA_ACESSO) {
    if (SENHA_ACESSO) {
      return ctx.reply(
        'Este bot é de uso interno da Liderança do Podemos.\n' +
        '🔑 Envie a palavra-chave de acesso para entrar.');
    }
    // Sem senha configurada: fluxo de aprovação manual pelo administrador.
    if (!texto.startsWith('/start')) return;
    pedidosAcesso.set(id, nome);
    await ctx.reply(
      'Este bot é de uso interno da Liderança do Podemos.\n' +
      `Seu ID do Telegram é: ${id}\n` +
      'Pedi autorização ao administrador — você será avisado(a) quando for liberado.');
    if (ADMIN_USER_ID) {
      await bot.api.sendMessage(ADMIN_USER_ID,
        `🔑 Pedido de acesso: ${nome || '(sem nome)'} — ID ${id}`,
        { reply_markup: new InlineKeyboard().text('✅ Autorizar', `auth:${id}`) }
      ).catch(() => {});
    }
    return;
  }

  // Texto livre de não autorizado com senha configurada = tentativa de senha.
  const t = tentativasSenha.get(id) || { erros: 0, bloqueadoAte: 0 };
  if (Date.now() < t.bloqueadoAte) {
    return ctx.reply('Muitas tentativas erradas — aguarde 1 hora e tente de novo.');
  }
  // Apaga a mensagem (certa ou errada): senha não fica no histórico do chat.
  await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});

  if (texto.toLowerCase() === SENHA_ACESSO.toLowerCase()) {
    autorizar(id, nome, 'senha');
    registrarMenuDe(id);   // já habilita /revisar_msg no "/" dele
    tentativasSenha.delete(id);
    await ctx.reply(TEXTO_BOAS_VINDAS.replace('%AJUDA%', TEXTO_AJUDA));
    if (ADMIN_USER_ID && id !== ADMIN_USER_ID) {
      await bot.api.sendMessage(ADMIN_USER_ID,
        `🔓 Entrou com a palavra-chave: ${nome || '(sem nome)'} — ID ${id}\n` +
        `(para remover: /revogar ${id})`).catch(() => {});
    }
    return;
  }

  t.erros++;
  if (t.erros >= MAX_TENTATIVAS) {
    t.bloqueadoAte = Date.now() + BLOQUEIO_MS;
    t.erros = 0;
    tentativasSenha.set(id, t);
    return ctx.reply('Palavra-chave incorreta. Limite de tentativas atingido — aguarde 1 hora.');
  }
  tentativasSenha.set(id, t);
  return ctx.reply(`Palavra-chave incorreta (${t.erros}/${MAX_TENTATIVAS} tentativas).`);
}

// O bot NÃO PODE TRAVAR numa consulta demorada. O grammY (bot.start) trata as
// mensagens UMA POR VEZ e espera cada uma terminar: em 10/11/2026 a varredura
// de comissões pelo portal levou 5 min e, nesse tempo, nem "Vivo ?" nem /quorum
// tiveram resposta. Agora:
//   · COMANDO (/…) e botão (callback) rodam na hora, em paralelo com o resto;
//   · mensagem comum (texto, áudio, PDF) segue em FILA POR CONVERSA — a ordem
//     importa nos fluxos com estado (anotações do /ata, /config esperando a
//     chave, o agente), mas uma conversa não espera a outra.
// Erro de handler que roda fora da espera do grammY é registrado aqui (o
// bot.catch não o veria).
const _filaConversa = new Map();   // chat.id → promessa da última mensagem comum
function rodarSemTravar(ctx, next) {
  const rodar = () => next().catch(e => console.error('Erro no bot:', e));
  const txt = ctx.message?.text || ctx.message?.caption || '';
  // /ata (e /anotar) mexe no MESMO estado que as mensagens comuns da conversa: entra na
  // fila, senão "/ata fim" passava na frente do áudio ainda em transcrição e a mensagem
  // da bancada saía sem a última anotação (revisão de 11/11/2026).
  const naFila = /^\/(?:ata|anotar)(?:@\w+)?(?:\s|$)/i.test(txt);
  if (ctx.callbackQuery || (/^\/[A-Za-z]/.test(txt) && !naFila) || !ctx.chat) { rodar(); return; }
  const k = ctx.chat.id;
  const p = (_filaConversa.get(k) || Promise.resolve()).then(rodar);
  _filaConversa.set(k, p);
  p.finally(() => { if (_filaConversa.get(k) === p) _filaConversa.delete(k); });
}
bot.use((ctx, next) => { rodarSemTravar(ctx, next); });

bot.use(async (ctx, next) => {
  const id = String(ctx.from?.id || '');
  if (isAutorizado(id)) return next();
  return tratarNaoAutorizado(ctx);
});

bot.callbackQuery(/^auth:(\d+)$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.answerCallbackQuery({ text: 'Só o administrador autoriza.' });
  const id = ctx.match[1];
  const nome = pedidosAcesso.get(id) || '';
  autorizar(id, nome);
  registrarMenuDe(id);   // já habilita /revisar_msg no "/" dele
  pedidosAcesso.delete(id);
  await ctx.answerCallbackQuery({ text: 'Autorizado!' });
  await ctx.editMessageText(`✅ ${nome || 'Usuário'} (ID ${id}) autorizado.`);
  await bot.api.sendMessage(id,
    'Você foi autorizado(a) a usar o SisPode Bot! 🎉\n\n' + TEXTO_AJUDA +
    '\n\nDica: comece configurando sua chave de IA com /config (aqui no privado).'
  ).catch(() => {});
});

// ============================================================
//  Comandos básicos
// ============================================================
bot.command(['start', 'ajuda'], ctx => ctx.reply(TEXTO_AJUDA));

// Descobrir IDs sem sair do Telegram (útil p/ configurar GRUPO_CHAT_ID)
bot.command('id', ctx => ctx.reply(
  `ID deste chat: ${ctx.chat.id}\nSeu user_id: ${ctx.from.id}` +
  (ctx.chat.type !== 'private' ? '\n(use o ID do chat no GRUPO_CHAT_ID do .env)' : '')));

// ---------- Backup / restauração (só o ADMIN_USER_ID) ----------
const restaurePendente = new Map();   // token → { nome, ts }

bot.command('backup', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  await ctx.replyWithChatAction('typing');
  try {
    const r = await fazerBackup();
    if (r.ignorado) {
      return ctx.reply(`⚠️ O banco veio VAZIO agora — snapshot ignorado para não gravar por cima do bom. Último backup: ${r.referencia.registros} registros.`);
    }
    // Detalhe por nó: é o que mostra que a cobertura é do banco inteiro.
    const linhas = Object.entries(r.contagem).filter(([, n]) => n > 0)
      .map(([no, n]) => `• ${no.replace(/^\//, '')}: ${n}`).join('\n');
    return ctx.reply(`💾 Backup gravado: ${r.total} registros.\n${linhas}\n(${r.arquivo})`);
  } catch (e) {
    console.error('/backup falhou:', e);
    return ctx.reply(`Erro ao fazer backup: ${e.message}`);
  }
});

bot.command('backups', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const lista = listarBackups();
  if (!lista.length) return ctx.reply('Nenhum backup ainda. Use /backup para gerar o primeiro.');
  const kb = new InlineKeyboard();
  for (const b of lista.slice(0, 10)) {
    const token = crypto.randomBytes(4).toString('hex');
    restaurePendente.set(token, { nome: b.nome, ts: Date.now() });
    kb.text(`♻️ ${b.quando} · ${b.registros} reg.${b.formatoAntigo ? ' (antigo)' : ''}`.slice(0, 62), `rest:${token}`).row();
  }
  return ctx.reply(
    '🗄 Backups locais (mais recente primeiro). Tocar RESTAURA o que estiver FALTANDO ' +
    'no Firebase (não sobrescreve nada que já exista).\n\n' +
    'Cobre pautas, análises, prompts, CCJC, Congresso/vetos, Reunião de Líderes ' +
    '(reuniões e demandas), cadastros e estado do bot. Snapshots marcados como ' +
    '"(antigo)" são anteriores a 11/08/2026 e só têm pautas e análises.',
    { reply_markup: kb });
});

bot.callbackQuery(/^rest:([a-f0-9]+)$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.answerCallbackQuery({ text: 'Só o administrador restaura.', show_alert: true });
  await ctx.answerCallbackQuery();
  const p = restaurePendente.get(ctx.match[1]);
  restaurePendente.delete(ctx.match[1]);
  if (!p || Date.now() - p.ts > IMPORT_TTL) return ctx.reply('Escolha expirada — use /backups de novo.');
  await ctx.editMessageText('♻️ Restaurando o que está faltando…').catch(() => {});
  try {
    const r = await restaurarFaltantes(p.nome);
    const detalhe = Object.entries(r.porNo).filter(([, x]) => x.repostos)
      .map(([no, x]) => `• ${no.replace(/^\//, '')}: ${x.repostos} reposto(s)` +
        (x.exemplos.length ? ` — ${x.exemplos.join(', ')}${x.repostos > x.exemplos.length ? '…' : ''}` : ''))
      .join('\n');
    return ctx.reply(
      `✅ Restauração concluída (${p.nome}):\n` +
      `• Repostos: ${r.total} registro(s)\n` +
      `• Já existiam (intactos): ${r.jaExistiam}\n` +
      (detalhe ? `\n${detalhe}` : '\nNada estava faltando — o banco já tinha tudo.'));
  } catch (e) {
    console.error('/restaurar falhou:', e);
    return ctx.reply(`Erro ao restaurar: ${e.message}`);
  }
});

// ---------- Leis aprovadas: ranking de deputados com projetos convertidos em
// lei (só o ADMIN_USER_ID — coleta pesada: baixa arquivos grandes da Câmara) ----------
bot.command('leisaprovadas', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const args = String(ctx.match || '').trim().split(/\s+/).filter(Boolean);
  if (args[0] === 'status') {
    try {
      const fmt = iso => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });
      const linhas = (await situacaoLeisAprovadas()).map(s => {
        if (s.erro) return `• ${s.rotulo}: erro ao ler (${s.erro})`;
        if (!s.atualizadoEm) return `• ${s.rotulo}: sem dado coletado`;
        const arqs = Object.values(s.dataArquivos || {}).sort();
        return `• ${s.rotulo}: ${fmt(s.atualizadoEm)} (${s.origem || 'bot'})` +
          (arqs.length ? ` — arquivos da Câmara de ${fmt(arqs[0])}` : '');
      });
      return ctx.reply(`📚 Leis aprovadas — última coleta (horário de Brasília):\n${linhas.join('\n')}\n\n` +
        `Refresh automático: ${legislaturasEmRefresh().map(l => l + 'ª').join(' e ')}.`);
    } catch (e) {
      return ctx.reply(`Erro ao ler a situação: ${e.message}`);
    }
  }
  const forcar = args.includes('--forcar');
  const legislaturas = args.filter(a => a !== '--forcar' && legislaturaValida(a));
  const alvo = legislaturas.length ? legislaturas : [legislaturaAtual()];
  await ctx.reply(`⏳ Atualizando leis aprovadas: ${alvo.join(', ')}${forcar ? ' (forçado)' : ''}. ` +
    `Baixa arquivos grandes da Câmara — pode levar alguns minutos. Aviso quando terminar.\n` +
    `(Uso: /leisaprovadas [legislaturas separadas por espaço] [--forcar] · /leisaprovadas status)`);
  try {
    const r = await atualizarLeisAprovadas({
      legislaturas: alvo, forcar,
      onProgresso: (leg, fase) => console.log(`[leisaprovadas ${leg}] ${fase}`),
    });
    const linhas = r.processadas.map(p => `• ${p.rotulo}: ${p.leis} projeto(s) em lei, ${p.deputados} deputado(s) no ranking`).join('\n');
    const puladas = r.puladas.length ? `\nPuladas (já tinham dado salvo): ${r.puladas.join(', ')}` : '';
    const aguardando = r.aguardando.length ? `\n⏸ ${r.aguardando.map(a => a.motivo).join('; ')}` : '';
    const erros = r.erros.length ? `\n⚠️ Erros: ${r.erros.map(e => `${e.leg} (${e.erro})`).join('; ')}` : '';
    return ctx.reply(`✅ Leis aprovadas — coleta concluída.\n${linhas || '(nada processado)'}${puladas}${aguardando}${erros}`);
  } catch (e) {
    console.error('/leisaprovadas falhou:', e);
    return ctx.reply(`Erro ao atualizar leis aprovadas: ${e.message}`);
  }
});

// Labs · Mapa Territorial: votos por município (TSE) da bancada + emendas
// pagas, gravados em /labs/mapa. Coleta pesada e deliberada (baixa o zip do
// TSE, centenas de MB, e pagina o Portal no ritmo do limite dele) — só roda
// quando o admin pede. Roda SOLTA, sem prender o handler: o grammY processa as
// mensagens em fila, e minutos de coleta aqui deixariam o bot inteiro mudo.
let labsMapaRodando = false;
bot.command('labsmapa', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const arg = String(ctx.match || '').trim();
  const USO = `(Uso: /labsmapa [ano da eleição — hoje: ${ANOS_LABSMAPA.join(', ')}])`;
  if (arg && !ANOS_LABSMAPA.includes(arg)) return ctx.reply(`Ano inválido: "${arg}". ${USO}`);
  if (labsMapaRodando) return ctx.reply('⏳ O Mapa Territorial já está sendo processado. Aviso quando terminar.');
  const ano = arg || ANOS_LABSMAPA[0];
  const chatId = ctx.chat.id;
  labsMapaRodando = true;
  await ctx.reply(`⏳ Mapa Territorial (Labs): processando a eleição de ${ano}. Baixa o arquivo do TSE ` +
    `(centenas de MB) — pode levar vários minutos; o bot segue respondendo. Aviso quando terminar.\n${USO}`);
  (async () => {
    let texto;
    try {
      const r = await atualizarMapaTerritorial({ ano, onProgresso: m => console.log(`[labsmapa ${ano}] ${m}`) });
      const deps = r.deputados.map(d => `• ${d.nome} (${d.uf}): ${d.total.toLocaleString('pt-BR')} votos em ${d.municipios} municípios` +
        (r.anterior ? (d.anterior != null ? ` · ${r.anterior.ano}: ${d.anterior.toLocaleString('pt-BR')}` : ` · não concorreu em ${r.anterior.ano}`) : '')).join('\n');
      const nao = r.naoEncontrados.length ? `\n⚠️ Não encontrados: ${r.naoEncontrados.map(n => `${n.nome} (${n.motivo})`).join('; ')}` : '';
      const sem = r.semPar.length ? `\n${r.semPar.length} município(s) do TSE sem par no IBGE.` : '';
      const em = r.emendas.anos.length
        ? `\nEmendas agregadas: ${r.emendas.anos.join(' e ')}${r.emendas.erros.length ? ` (${r.emendas.erros.length} falha(s): ${r.emendas.erros.slice(0, 3).join('; ')})` : ''}.`
        : '\nEmendas: sem TRANSPARENCIA_CHAVE no .env — só os votos foram gravados.';
      texto = `✅ Mapa Territorial ${ano} gravado. Estados: ${r.ufs.join(', ')}.\n${deps || '(nenhum deputado encontrado)'}${nao}${sem}${em}`;
    } catch (e) {
      console.error('/labsmapa falhou:', e);
      texto = `Erro no Mapa Territorial: ${e.message}`;
    } finally {
      labsMapaRodando = false;
    }
    // Telegram recusa mensagem acima de 4096 caracteres — o dado já está gravado; corta o relato.
    if (texto.length > 4000) texto = texto.slice(0, 3990) + '\n…';
    try { await bot.api.sendMessage(chatId, texto); } catch (e) { console.error('/labsmapa: aviso final não foi:', e.message); }
  })();
});

// ---------- Administração (só o ADMIN_USER_ID) ----------
bot.command('revogar', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const id = String(ctx.match || '').trim();
  if (!/^\d+$/.test(id)) return ctx.reply('Uso: /revogar <id do usuário> (veja os IDs com /usuarios).');
  if (revogar(id)) { registrarMenuDe(id); return ctx.reply(`Acesso do ID ${id} revogado.`); }   // menu volta ao público
  return ctx.reply(`O ID ${id} não está na lista dinâmica (IDs fixos do .env só saem editando o arquivo).`);
});

bot.command('usuarios', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const din = listarAutorizados();
  const linhas = Object.entries(din).map(([id, u]) =>
    `• ${u.nome || '(sem nome)'} — ${id} · via ${u.via || 'admin'} · ${String(u.autorizadoEm || '').slice(0, 10)}`);
  return ctx.reply(
    (linhas.length ? `Autorizados (dinâmicos):\n${linhas.join('\n')}` : 'Nenhum autorizado dinâmico ainda.') +
    '\n\nPara remover: /revogar <id>. IDs fixos do .env não aparecem aqui.');
});

// ---------- Medidas Provisórias: /mp, /mpdestinos e o monitor ----------
// Portado do bot Concierge (dez/2026). A nota sai em WORD (é revisada e
// alterada pela assessoria). Regras de quem recebe o quê: src/mp-rotina.js.
const rotinaMP = criarRotinaMP({
  dir: DADOS_DIR, api: bot.api, adminId: ADMIN_USER_ID, grupoId: GRUPO_CHAT_ID,
  idsAutorizados: () => idsAutorizados(),
  nomeDe: id => getPerfil(id)?.nome || listarAutorizados()[String(id)]?.nome || '',
  perfilDe: perfilMP,   // a nota de MP sai no modelo do /modelomp, se o administrador escolheu um
  arquivo: (buf, nome) => new InputFile(buf, nome),
  log: m => console.log(m),
});

const FASES_MP = {
  pesquisa: '🔎 Pesquisando o contexto da MP na internet…',
  redacao: '✍️ Redigindo a nota técnica… (leva alguns minutos)',
  classica: '✍️ A nota com os quadros não saiu; refazendo em texto corrido…',
};
// Atualiza a mensagem de andamento; falha aqui (mensagem apagada, limite do Telegram) não pode derrubar a nota.
const andamentoMP = (chatId, msgId) => fase =>
  bot.api.editMessageText(chatId, msgId, FASES_MP[fase] || '✍️ Trabalhando na nota…').catch(() => {});

const mpEmCurso = new Set();   // userId com nota sob demanda em andamento

async function notaDeMPsobDemanda(ctx, pedido, perfil) {
  const chat = String(ctx.chat.id);
  const anoHoje = +mpLib.hojeBrasilia().slice(0, 4);
  const anos = pedido.ano ? [pedido.ano] : [anoHoje, anoHoje - 1];
  const rotulo = `MP nº ${mpLib.numFmt(pedido.numero)}${pedido.ano ? '/' + pedido.ano : ''}`;
  let mp;
  try { mp = await mpLib.buscarMPnosAnos(pedido.numero, anos); }
  catch (e) { return ctx.reply(`Não consegui ler a ${rotulo} no site do Planalto agora (${e.message}). Tente de novo em instantes.`); }
  if (!mp) {
    return ctx.reply(`Não achei a ${rotulo} no site do Planalto (procurei em ${anos.join(' e ')}). ` +
      'Confira o número; se for de outro ano, diga qual: /mp 1234/2024.');
  }
  await ctx.reply(mpLib.cardMP(mp), { parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
  const aviso = await ctx.reply(`✍️ Vou redigir a nota técnica na sua chave de IA (modelo ${perfil.modelo || 'padrão'}). Leva alguns minutos; mando o Word aqui quando terminar.`);
  const prod = await rotinaMP.produzir(mp, perfil, { onFase: andamentoMP(chat, aviso.message_id) });
  const r = await rotinaMP.entregar(mp, prod, [chat]);
  await bot.api.deleteMessage(chat, aviso.message_id).catch(() => {});
  if (r.falhas.length) throw new Error(`o envio do arquivo falhou (${r.falhas[0].erro})`);
  console.log(`[mp] nota da MP ${mp.numero}/${mp.ano} (${prod.formato || 'sem análise'}) entregue a pedido de ${ctx.from.id}`);
}

bot.command('mp', async ctx => {
  if (ctx.chat.type !== 'private') {
    return ctx.reply('A nota de MP vai só para quem pede: me chame no privado e envie /mp <número>.');
  }
  const pedido = mpLib.lerPedido(ctx.match);
  if (!pedido) {
    const ult = rotinaMP.ultimas(5).map(m => `• MP nº ${mpLib.numFmt(m.numero)}/${m.ano} — DOU de ${mpLib.br(m.dataPublicacao)}`);
    return ctx.reply('Uso: /mp <número> — ex.: /mp 1404 (ou /mp 1404/2026).\n' +
      'Busco o texto no Planalto, calculo os prazos e redijo a nota técnica em Word, na sua chave de IA.' +
      (ult.length ? `\n\nÚltimas MPs que conheço:\n${ult.join('\n')}` : ''));
  }
  const perfil = perfilMP(ctx.from.id);
  if (!perfil?.apiKey) return ctx.reply('A nota de MP sai na sua chave de IA — configure com /config (aqui no privado).');
  const uid = String(ctx.from.id);
  if (mpEmCurso.has(uid)) return ctx.reply('Já estou redigindo uma nota de MP para você. Aguarde ela chegar para pedir outra.');
  mpEmCurso.add(uid);
  // Em segundo plano: a redação leva minutos e o bot segue atendendo.
  notaDeMPsobDemanda(ctx, pedido, perfil)
    .catch(e => {
      console.error('/mp falhou:', e);
      return ctx.reply(`Não consegui concluir a nota da MP: ${e.message}`).catch(() => {});
    })
    .finally(() => mpEmCurso.delete(uid));
});

// Botão "Gerar nota técnica" do aviso de MP nova — só o administrador: sai na
// chave dele e vai para ele e para a lista do /mpdestinos.
bot.callbackQuery(/^mpn:(\d+):(\d{4})$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) {
    return ctx.answerCallbackQuery({ text: 'Só o administrador gera a nota para a lista. Para você: /mp <número>.', show_alert: true });
  }
  const [, numero, ano] = ctx.match;
  await ctx.answerCallbackQuery({ text: 'Gerando a nota…' });
  const n = rotinaMP.destinatarios().length;
  const rotulo = `MP nº ${mpLib.numFmt(numero)}/${ano}`;
  const aviso = await ctx.reply(`✍️ Vou redigir a nota técnica da ${rotulo} na sua chave de IA. Leva alguns minutos; ` +
    `o Word vai para ${n === 1 ? 'você' : `você e mais ${n - 1} destinatário(s) do /mpdestinos`}.`);
  const fim = texto => bot.api.editMessageText(aviso.chat.id, aviso.message_id, texto).catch(() => {});
  rotinaMP.notaParaLista(numero, +ano, { onFase: andamentoMP(aviso.chat.id, aviso.message_id) })
    .then(r => fim(r.ok
      ? `✅ Nota da ${rotulo} entregue a ${r.entregues} destinatário(s).`
      : `⚠️ ${r.motivo}`))
    .catch(e => { console.error('nota de MP (botão) falhou:', e); return fim(`⚠️ Não consegui concluir a nota da ${rotulo}: ${e.message}`); });
});

function tecladoMPDestinos(p) {
  const kb = new InlineKeyboard();
  for (const linha of p.botoes) { for (const b of linha) kb.text(b.texto, b.dado); kb.row(); }
  return kb;
}

bot.command('mpdestinos', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  if (ctx.chat.type !== 'private') return ctx.reply('A lista de destinatários é gerida no privado: envie /mpdestinos lá.');
  const p = rotinaMP.painel();
  return ctx.reply(p.texto, { reply_markup: tecladoMPDestinos(p) });
});

bot.callbackQuery(/^mpd:(u|g|x)(?::(-?\d+))?$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.answerCallbackQuery({ text: 'Só o administrador escolhe os destinatários.', show_alert: true });
  const [, acao, id] = ctx.match;
  if (acao === 'x') {
    await ctx.answerCallbackQuery();
    const ids = rotinaMP.destinatarios();
    return ctx.editMessageText(`📬 Destinatários das MPs: você${ids.length > 1 ? ` e mais ${ids.length - 1}` : ''}. Para mudar: /mpdestinos.`).catch(() => {});
  }
  let texto;
  if (acao === 'g') texto = rotinaMP.alternarGrupo() ? 'Grupo marcado.' : 'Grupo desmarcado.';
  else {
    const r = rotinaMP.alternar(id);
    texto = r === null ? 'Esse usuário não está mais autorizado no bot.' : (r ? 'Marcado.' : 'Desmarcado.');
  }
  await ctx.answerCallbackQuery({ text: texto });
  const p = rotinaMP.painel();
  return ctx.editMessageText(p.texto, { reply_markup: tecladoMPDestinos(p) }).catch(() => {});
});

// ---------- Relatório em PDF das votações nominais (fim da Ordem do Dia) ----------
// Pedido de 04/12/2026: encerrada a Ordem do Dia, o bot PERGUNTA ao administrador se gera o relatório; com o
// sim, o PDF vai ao grupo do Plenário (no modo ensaio, só ao administrador, como tudo do monitor). O resumo em
// texto continua saindo sozinho. Conteúdo e contas: src/relatorio-votacoes.js.
async function oferecerRelatorioVotacoes(eventoId, dataISO) {
  if (!ADMIN_USER_ID) return;
  const sessao = await fbGet(`/bot/monitor_sessao/${eventoId}`);
  const n = quantasVotacoes(sessao);
  if (!n) return;                                       // sessão sem votação nominal: não há o que relatar
  const dia = String(dataISO || sessao.dataISO || '').split('-').reverse().join('/');
  const kb = new InlineKeyboard().text('📊 Gerar e postar', `relv:s:${eventoId}`).text('Não', `relv:n:${eventoId}`);
  await bot.api.sendMessage(ADMIN_USER_ID,
    `📊 Encerrada a Ordem do Dia de ${dia}, com ${n} ${n === 1 ? 'votação nominal' : 'votações nominais'}.\n\n` +
    'Gero o relatório em PDF (como votou a bancada do Podemos em relação ao Governo e a relação nominal de cada votação) ' +
    `e posto ${MONITOR_ENSAIO || !GRUPO_CHAT_ID ? 'aqui, no seu privado (o monitor está em modo ensaio)' : 'no grupo do Plenário'}?`,
    { reply_markup: kb });
}

const relatoriosEmCurso = new Set();
bot.callbackQuery(/^relv:(s|n):(\d+)$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.answerCallbackQuery({ text: 'Só o administrador decide sobre o relatório.', show_alert: true });
  const [, resp, eventoId] = ctx.match;
  if (resp === 'n') {
    await ctx.answerCallbackQuery();
    return ctx.editMessageText('📊 Relatório das votações nominais: não gerado.').catch(() => {});
  }
  if (relatoriosEmCurso.has(eventoId)) return ctx.answerCallbackQuery({ text: 'O relatório já está sendo gerado.' });
  relatoriosEmCurso.add(eventoId);
  await ctx.answerCallbackQuery({ text: 'Gerando o relatório…' });
  await ctx.editMessageText('📊 Gerando o relatório das votações nominais…').catch(() => {});
  const fim = texto => ctx.editMessageText(texto).catch(() => {});
  try {
    const destino = MONITOR_ENSAIO ? ADMIN_USER_ID : GRUPO_CHAT_ID;
    if (!destino) return await fim('⚠️ Relatório não postado: o bot está em produção sem grupo configurado (GRUPO_CHAT_ID).');
    const sessao = await fbGet(`/bot/monitor_sessao/${eventoId}`);
    const pdf = await pdfRelatorio(sessao);
    if (!pdf) return await fim('⚠️ Relatório não gerado: não há votação nominal registrada nesta sessão.');
    const n = quantasVotacoes(sessao);
    const dia = String(sessao.dataISO || '').split('-').reverse().join('/');
    await bot.api.sendDocument(destino, new InputFile(pdf, nomeRelatorioVotacoes(sessao)), {
      caption: `📊 Votações nominais de ${dia} — como votou a bancada do Podemos em relação ao Governo e a relação nominal ${n === 1 ? 'da votação' : `das ${n} votações`}.` });
    await fim(`✅ Relatório das votações nominais de ${dia} postado ${String(destino) === String(ADMIN_USER_ID) ? 'no seu privado' : 'no grupo'} (${n} ${n === 1 ? 'votação' : 'votações'}).`);
    console.log(`[relatório] votações nominais da sessão ${eventoId} (${n}) enviadas a ${destino}`);
  } catch (e) {
    console.error('relatório das votações falhou:', e);
    await fim(`⚠️ Não consegui gerar o relatório das votações: ${e.message}`);
  } finally { relatoriosEmCurso.delete(eventoId); }
});

// ---------- FASE 1: consulta da pauta no site ----------

/** Cabeçalho com o quadro completo: período, situação da semana e importação. */
function quadroPauta(r) {
  const p = r.pauta;
  const linhas = [
    `📋 Pauta publicada no site: ${p.periodo || '(período não identificado)'} — ${p.itens.length} itens`,
    rotuloSituacao(r.situacao, p.periodo),
    r.jaImportada.importada
      ? `✅ Já importada no SisPode como "${r.jaImportada.titulo}" (${r.jaImportada.iguais} de ${r.jaImportada.total} itens coincidem)`
      : '📥 Ainda não importada no SisPode',
  ];
  // "🆕" só quando o período realmente mudou desde a checagem anterior —
  // na primeira checagem após instalar não há base de comparação.
  if (r.status === 'nova' && !r.primeiraChecagem) linhas.unshift('🆕 Mudança de semana desde a última checagem!');
  return linhas.join('\n');
}

// Quando a pauta SEMANAL do site está encerrada/ausente, a "pauta nova" do dia
// pode existir na forma da ORDEM DO DIA da sessão (API) — o pauta_s.pdf da
// Câmara costuma ficar defasado. Devolve { linha, kb } para anexar à resposta,
// ou null se não há sessão hoje.
async function ofertaOrdemDoDia() {
  try {
    const hoje = hojeBrasiliaISO();
    const eventos = await eventosDeliberativos(hoje);
    if (!eventos.length) return null;
    eventos.sort((a, b) => String(b.dataHoraInicio || '').localeCompare(String(a.dataHoraInicio || '')));
    const odd = await buscarOrdemDoDia(eventos[0].id, hoje);
    if (!odd) return null;
    const n = odd.parsed.itens.length;
    // Os itens de hoje já estão numa pauta do SisPode (a equipe pode já estar
    // trabalhando nela)? Então NÃO oferece importação — aponta para a existente.
    const ja = await verificarJaImportada(odd.parsed).catch(() => ({ importada: false }));
    if (ja.importada) {
      return { linha: `\n\n📌 Hoje há sessão com Ordem do Dia (${n} itens) — os itens já estão na pauta "${ja.titulo}" do SisPode (${ja.iguais}/${ja.total} coincidem). Escolha-a no /trocarpauta.`, kb: null };
    }
    const kb = new InlineKeyboard().text('📥 Importar Ordem do Dia de hoje', `oddimp:${eventos[0].id}:${hoje}`);
    return { linha: `\n\n📌 Mas HOJE há sessão com Ordem do Dia publicada (${n} itens) — é a pauta do dia, mais atual que a semanal.`, kb };
  } catch (e) {
    // falha das fontes não pode sumir em silêncio (antes: a oferta simplesmente não aparecia)
    return { linha: `\n\n⚠️ Não consegui verificar a Ordem do Dia de hoje (${e.message}). Tente /ordemdodia daqui a pouco.`, kb: null };
  }
}

// ---------- /trocarpauta — FIREBASE PRIMEIRO; busca on-line só sob demanda ----------
// Chamava-se /pauta até 26/12/2026: quem digitava /pauta esperava o PDF da pauta, que é o que ele entrega agora.
// O SisPode (Firebase) é a fonte de trabalho da equipe. O /trocarpauta lista o que
// existe lá e deixa ESCOLHER qual usar; a consulta ao site da Câmara (pauta
// semanal + Ordem do Dia) só roda quando o usuário toca em "Buscar on-line".
async function cmdTrocarPauta(ctx) {
  await ctx.replyWithChatAction('typing');
  try {
    const pautas = await ultimasPautas(6).catch(() => []);
    const kb = new InlineKeyboard();
    if (pautas.length) {
      const atual = await pautaDoUsuario(ctx.from.id).catch(() => null);
      const chs = await chavesComAnalise();
      for (const p of pautas) {
        const token = crypto.randomBytes(4).toString('hex');
        pautaEscolha.set(token, { id: p.id, ts: Date.now() });
        const tipo = p.tipoPauta === 'odd' ? 'Ordem do Dia' : 'Semana';
        const analises = contarAnalisesDaPauta(p, chs);
        const marca = atual && atual.id === p.id ? '✅ ' : '';
        kb.text(
          // Nome dado pela equipe primeiro (renomear no painel grava em `nome`)
          // — é o MESMO título que a extensão e o PDF exibem.
          `${marca}${tipo} ${p.nome || p.periodo || p.titulo || p.id} · ${(p.itens || []).length} itens${analises ? ` · ${analises} análises` : ''}`.slice(0, 62),
          `pusar:${token}`).row();
      }
    }
    kb.text('🔎 Buscar on-line (site da Câmara)', 'pbusca').row();
    return ctx.reply(
      pautas.length
        ? '📚 Pautas no SisPode — toque numa para USAR (vale para /pauta, /listar, /perguntar e /analisar), ou busque on-line se estiver atrás de pauta nova:'
        : 'Nenhuma pauta no SisPode ainda — busque on-line para importar:',
      { reply_markup: kb });
  } catch (e) {
    console.error('/trocarpauta falhou:', e);
    return ctx.reply(`Erro ao listar as pautas: ${e.message}`);
  }
}
bot.command('trocarpauta', cmdTrocarPauta);

// "Buscar on-line": consulta o site (Pauta da Semana) E a Ordem do Dia de hoje.
async function buscaOnline(ctx) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await verificarPautaNova();
    const odd = await ofertaOrdemDoDia();   // busca explícita → sempre verifica a ODD de hoje
    if (r.status === 'sem_pauta') {
      return ctx.reply(
        'Nenhuma Pauta da Semana publicada no site agora (o PDF oficial não está disponível).' +
        (odd ? odd.linha : '\n\nTambém não há sessão com Ordem do Dia hoje.'),
        odd?.kb ? { reply_markup: odd.kb } : undefined);
    }
    // Já corresponde a uma pauta do SisPode (>=70% dos itens)? Usa a versão de
    // lá — onde o trabalho está — e não oferece re-importação.
    if (r.jaImportada.importada && r.jaImportada.id) {
      const pautaFb = await pautaPorId(r.jaImportada.id).catch(() => null);
      if (pautaFb) {
        const analises = contarAnalisesDaPauta(pautaFb, await chavesComAnalise());
        const token = crypto.randomBytes(4).toString('hex');
        pautaEscolha.set(token, { id: pautaFb.id, ts: Date.now() });
        const kb = new InlineKeyboard().text('✅ Usar esta pauta', `pusar:${token}`);
        let texto =
          `📋 No site: ${r.pauta.periodo || '(período não identificado)'} — ${r.pauta.itens.length} itens\n` +
          `${rotuloSituacao(r.situacao, r.pauta.periodo)}\n\n` +
          `📌 A equipe JÁ TRABALHA nesta pauta no SisPode: "${pautaFb.nome || pautaFb.titulo}" ` +
          `(${r.jaImportada.iguais}/${r.jaImportada.total} itens coincidem` +
          `${analises ? `, ${analises} de ${(pautaFb.itens || []).length} itens com análise pronta` : ''}).\n` +
          `Sem re-importar, para não sobrescrever o trabalho.`;
        if (odd) {
          texto += odd.linha;
          if (odd.kb) kb.row().text('📥 Importar Ordem do Dia de hoje', odd.kb.inline_keyboard[0][0].callback_data);
        }
        return responderLongo(ctx, texto, kb);
      }
    }

    let texto = `${quadroPauta(r)}\n\n${resumoPauta(r.pauta)}`;
    // Botão de importar só quando faz sentido (não importada e semana não encerrada)
    let kbFinal = (!r.jaImportada.importada && r.situacao !== 'encerrada') ? tecladoImportar() : undefined;
    if (odd) { texto += odd.linha; if (odd.kb) kbFinal = odd.kb; }
    return responderLongo(ctx, texto, kbFinal);
  } catch (e) {
    console.error('busca on-line falhou:', e);
    return ctx.reply(`Erro ao buscar on-line: ${e.message}`);
  }
}
bot.callbackQuery('pbusca', async ctx => { await ctx.answerCallbackQuery(); return buscaOnline(ctx); });

// ---------- FASE 2: /importar (com confirmação) ----------
function tecladoImportar() {
  return new InlineKeyboard().text('📥 Importar para o SisPode', 'imp:baixar');
}

// Aviso de REAPROVEITAMENTO: quantos itens do PDF já têm nota no SisPode
// (indexadas por chave → uma pauta nova que repete projetos reaproveita as
// notas; nada precisa ser regerado). Tranquiliza no cenário "pauta de quarta
// com os itens remanescentes de terça".
async function avisoReaproveitamento(doc) {
  try {
    const com = contarAnalisesDaPauta(doc, await chavesComAnalise());
    const total = (doc.itens || []).length;
    if (!com) return '';
    const aGerar = total - com;
    return `\n♻️ ${com} de ${total} itens já têm nota no SisPode (serão reaproveitadas)` +
      `${aGerar > 0 ? `; ${aGerar} a gerar` : ' — nada a regerar'}.`;
  } catch (_) { return ''; }
}

async function prepararImportacao(ctx) {
  await ctx.replyWithChatAction('typing');
  const parsed = await baixarPautaAtual();
  if (!parsed) return ctx.reply('Nenhuma pauta publicada no momento — nada para importar.');
  // Item que o parser não reconheceu: detector de lacunas + IA (pauta-parser.js).
  const lacunas = await recuperarLacunasBot(parsed.texto, parsed, getPerfil(ctx.from.id) || getPerfil(ADMIN_USER_ID)).catch(e => { console.error('lacunas:', e.message); return null; });
  if (!parsed.itens.length) {
    return ctx.reply('O PDF foi baixado mas o parser não identificou itens (o formato pode ter mudado). Importação recusada — verifique no painel.');
  }
  const doc = montarPautaFirebase(parsed, `bot-telegram (${nomeDe(ctx)})`);
  const token = crypto.randomBytes(6).toString('hex');
  importPendente.set(token, { doc, ts: Date.now() });
  const reaprov = await avisoReaproveitamento(doc);

  if (await pautaJaExiste(doc.id)) {
    return ctx.reply(
      `⚠️ Já existe a pauta "${doc.titulo}" no SisPode — ela pode ter edições da equipe ` +
      `(itens adicionados/removidos, responsáveis, renomeação).${reaprov}${textoLacunas(lacunas)}\n\nSobrescrever?`,
      { reply_markup: new InlineKeyboard().text('⚠️ Sobrescrever', `imp:ok:${token}`).text('Cancelar', `imp:no:${token}`) });
  }
  return ctx.reply(
    `Importar "${doc.titulo}" (${doc.itens.length} itens) para o SisPode?${reaprov}${textoLacunas(lacunas)}`,
    { reply_markup: new InlineKeyboard().text('✅ Confirmar', `imp:ok:${token}`).text('Cancelar', `imp:no:${token}`) });
}
bot.command('importar', prepararImportacao);

bot.callbackQuery('imp:baixar', async ctx => {
  await ctx.answerCallbackQuery();
  return prepararImportacao(ctx);
});

bot.callbackQuery(/^imp:(ok|no):([a-f0-9]+)$/, async ctx => {
  const [, acao, token] = ctx.match;
  const pend = importPendente.get(token);
  importPendente.delete(token);
  if (!pend || Date.now() - pend.ts > IMPORT_TTL) {
    return ctx.answerCallbackQuery({ text: 'Pedido expirado — use /importar de novo.', show_alert: true });
  }
  if (acao === 'no') {
    await ctx.answerCallbackQuery({ text: 'Cancelado.' });
    return ctx.editMessageText('Importação cancelada — a pauta existente foi mantida.');
  }
  await ctx.answerCallbackQuery();
  try {
    const id = await gravarPauta(pend.doc);
    await ctx.editMessageText(
      `✅ Pauta "${pend.doc.titulo}" importada (${pend.doc.itens.length} itens).\n` +
      `Já está disponível para toda a equipe no painel "Análise de Pauta" do SisPode. (id: ${id})`);
  } catch (e) {
    await ctx.editMessageText(`Erro ao gravar no Firebase: ${e.message}`);
  }
});

// ---------- FASE 3a: perfis (/config) ----------
bot.command('config', async ctx => {
  if (!ehPrivado(ctx)) {
    return ctx.reply('Por segurança, a configuração de chave é feita no privado — me chame no chat direto e envie /config lá.');
  }
  const kb = new InlineKeyboard();
  for (const [id, p] of Object.entries(PROVEDORES)) kb.text(p.label, `cfg:${id}`).row();
  return ctx.reply(
    'Escolha seu provedor de IA (a mesma chave que você usa na extensão serve):', { reply_markup: kb });
});

bot.callbackQuery(/^cfg:(gemini|openai|anthropic)$/, async ctx => {
  if (!ehPrivado(ctx)) return ctx.answerCallbackQuery({ text: 'Só no privado.' });
  const provedor = ctx.match[1];
  configPendente.set(String(ctx.from.id), { provedor });
  await ctx.answerCallbackQuery();
  return ctx.reply(
    `${PROVEDORES[provedor].label} selecionado.\n\n` +
    `Agora cole aqui a sua chave de API.\n(${PROVEDORES[provedor].hintChave})\n\n` +
    'Assim que eu validar, apago a sua mensagem com a chave.');
});

async function tratarChaveColada(ctx) {
  const userId = String(ctx.from.id);
  const pend = configPendente.get(userId);
  const chave = (ctx.message.text || '').trim();
  const meta = PROVEDORES[pend.provedor];

  if (!meta.regexChave.test(chave)) {
    return ctx.reply(`Isso não parece uma chave ${meta.label} válida. ${meta.hintChave}\nCole a chave, ou envie /config para recomeçar.`);
  }
  await ctx.replyWithChatAction('typing');
  try {
    await testarChave(pend.provedor, chave);
  } catch (e) {
    return ctx.reply(`A chave não passou no teste de conexão (${e.message}). Confira e cole de novo, ou /config para recomeçar.`);
  }
  setPerfil(userId, {
    nome: nomeDe(ctx), provedor: pend.provedor, modelo: meta.modeloPadrao,
    modeloMP: '',   // o modelo das notas de MP era do provedor anterior: volta ao geral
    apiKey: chave, configuradoEm: new Date().toISOString(),
  });
  configPendente.delete(userId);
  // Apaga a mensagem que continha a chave (fica só no arquivo local do bot).
  await ctx.api.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
  return ctx.reply(
    `✅ Chave ${meta.label} validada e salva (${chave.slice(0, 6)}…).\n` +
    `Modelo: ${meta.modeloPadrao} (troque com /modelo <id> se quiser).\n\n` +
    'Agora você pode usar /perguntar, linguagem natural e mensagens de voz.');
}

bot.command('minhachave', ctx => {
  const p = getPerfil(ctx.from.id);
  if (!p?.apiKey) return ctx.reply('Nenhuma chave configurada. Use /config no privado.');
  return ctx.reply(`Provedor: ${PROVEDORES[p.provedor]?.label || p.provedor}\nModelo: ${p.modelo}\n` +
    `Modelo das notas de MP: ${p.modeloMP || `o mesmo (${p.modelo})`}\nChave: ${p.apiKey.slice(0, 6)}…`);
});

bot.command('removerchave', ctx => {
  removerChave(ctx.from.id);
  return ctx.reply('Chave removida. Use /config quando quiser configurar de novo.');
});

bot.command('modelo', async ctx => {
  const p = getPerfil(ctx.from.id);
  if (!p?.apiKey) return ctx.reply('Configure a chave primeiro com /config.');
  const arg = (ctx.match || '').trim();

  if (!arg) return ctx.reply(`Modelo atual: ${p.modelo}\nPara trocar: /modelo <id do modelo>\nPara ver os disponíveis: /modelo listar`);

  if (arg.toLowerCase() === 'listar') {
    await ctx.replyWithChatAction('typing');
    let modelos;
    try { modelos = await listarModelos(p.provedor, p.apiKey); }
    catch (e) { return ctx.reply(`Não consegui listar os modelos: ${e.message}`); }
    if (!modelos.length) return ctx.reply('A API não devolveu nenhum modelo de texto para essa chave.');
    const linhas = modelos.map(m =>
      `${m.id === p.modelo ? '➡️ ' : '• '}${m.id}${m.nome ? ` (${m.nome})` : ''}`);
    return responderLongo(ctx,
      `Modelos disponíveis em ${PROVEDORES[p.provedor]?.label || p.provedor} (${modelos.length}):\n\n` +
      linhas.join('\n') + '\n\nPara trocar: /modelo <id>');
  }

  setPerfil(ctx.from.id, { modelo: arg });
  return ctx.reply(`Modelo alterado para: ${arg}`);
});

// Modelo só para as notas de MP (11/12/2026). A nota de MP é longa e pede o modelo mais forte; o resto do bot
// (perguntas, notas da pauta, apelidos) pode seguir num modelo mais barato. Mesmo provedor e mesma chave do /config.
bot.command('modelomp', async ctx => {
  const p = getPerfil(ctx.from.id);
  if (!p?.apiKey) return ctx.reply('Configure a chave primeiro com /config.');
  const arg = (ctx.match || '').trim();
  const prov = PROVEDORES[p.provedor]?.label || p.provedor;
  if (!arg) {
    return ctx.reply(`Modelo das notas de MP: ${p.modeloMP ? p.modeloMP : `o mesmo do /modelo (${p.modelo})`}.\n` +
      'Para trocar: /modelomp <id do modelo>\nPara ver os disponíveis: /modelomp listar\nPara voltar ao do /modelo: /modelomp padrao');
  }
  if (/^(padr[aã]o|geral|limpar)$/i.test(arg)) {
    setPerfil(ctx.from.id, { modeloMP: '' });
    return ctx.reply(`As notas de MP voltam a sair no modelo do /modelo (${p.modelo}).`);
  }
  await ctx.replyWithChatAction('typing');
  let modelos = null;
  try { modelos = await listarModelos(p.provedor, p.apiKey); } catch (e) {
    if (arg.toLowerCase() === 'listar') return ctx.reply(`Não consegui listar os modelos: ${e.message}`);
  }
  if (arg.toLowerCase() === 'listar') {
    if (!modelos || !modelos.length) return ctx.reply('A API não devolveu nenhum modelo de texto para essa chave.');
    const atual = p.modeloMP || p.modelo;
    return responderLongo(ctx, `Modelos disponíveis em ${prov} (${modelos.length}):\n\n` +
      modelos.map(m => `${m.id === atual ? '➡️ ' : '• '}${m.id}${m.nome ? ` (${m.nome})` : ''}`).join('\n') + '\n\nPara as notas de MP: /modelomp <id>');
  }
  // Só aceita o que a chave enxerga (com a lista em mãos): modelo errado só apareceria minutos depois, no meio da nota.
  if (modelos && modelos.length && !modelos.some(m => m.id === arg)) {
    return ctx.reply(`"${arg}" não está entre os modelos de ${prov} disponíveis para a sua chave. Veja a lista com /modelomp listar.`);
  }
  setPerfil(ctx.from.id, { modeloMP: arg });
  return ctx.reply(`Notas de MP passam a sair no modelo ${arg}. O resto do bot segue no ${p.modelo} (/modelo).`);
});

// ---------- FASE 3a: /perguntar e /limpar ----------
async function fluxoPerguntar(ctx, texto) {
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) {
    return ctx.reply('Para perguntar à IA você precisa configurar sua chave: me chame no privado e envie /config.');
  }
  if (!texto?.trim()) {
    return ctx.reply('Uso: /perguntar PL 1234/2026 <sua pergunta> — ou /perguntar <pergunta sobre a pauta>.');
  }
  await ctx.replyWithChatAction('typing');
  try {
    const r = await perguntar({ userId: ctx.from.id, perfil, texto: texto.trim() });
    if (r.erro) return ctx.reply(r.erro);
    // Proveniência: deixa claro que é RESPOSTA ELABORADA pela IA (não a nota
    // literal) e qual a base; para item, aponta o /nota (texto integral).
    const notaHint = r.chave
      ? ` · para o texto integral da nota: /nota ${String(r.chave).replace(/-(\d+)-(\d{4})$/, ' $1/$2')}`
      : '';
    const rodape = `\n\n— Resposta elaborada pela IA a partir da nota + documentos${r.pautaRef ? `\n— Base: ${r.pautaRef}` : ''}${notaHint}`;
    return responderLongo(ctx, r.resposta + rodape);
  } catch (e) {
    console.error('/perguntar falhou:', e);
    return ctx.reply(`Erro ao consultar a IA: ${e.message}`);
  }
}
bot.command('perguntar', ctx => fluxoPerguntar(ctx, ctx.match));

// /nota PL 1234/2026 — mostra a NOTA TÉCNICA como salva no painel (verbatim,
// sem passar pela IA). Diferente de /perguntar, que RESPONDE a partir dela.
async function fluxoNota(ctx, texto) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await mostrarNota({ userId: ctx.from.id, texto: (texto || '').trim() });
    if (r.erro) {
      // Fora da pauta não quer dizer sem saída: a nota avulsa existe para isso (19/11/2026).
      const ref = /não está na pauta em uso/.test(r.erro) ? refAvulsaDoTexto(texto) : null;
      if (ref && SIGLAS_AVULSA.includes(ref.sigla) && ehPrivado(ctx)) {
        return ctx.reply(`${r.erro}\n\nPosso gerar a nota técnica avulsa desta proposição, em PDF.`,
          { reply_markup: new InlineKeyboard().text('📄 Gerar nota avulsa', `avq:${ref.sigla}:${ref.numero}:${ref.ano}`) });
      }
      return ctx.reply(r.erro);
    }
    const cab = `📄 Nota técnica — ${r.itemLabel}${r.apelido ? ` · ${r.apelido}` : ''}\n(texto como salvo no SisPode)\n\n`;
    return responderLongo(ctx, cab + r.nota);
  } catch (e) {
    console.error('/nota falhou:', e);
    return ctx.reply(`Erro ao buscar a nota: ${e.message}`);
  }
}
bot.command('nota', ctx => fluxoNota(ctx, ctx.match));
// ---------- /zap: mensagem de WhatsApp sobre o mérito (regras e conferência: src/zap.js) ----------
const ehPdfDoc = doc => !!doc && (doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name || ''));
const LEGENDA_ZAP = /(^|[^\p{L}\d])\/?zap(?![\p{L}\d])/iu;

/**
 * Da nota (texto) à mensagem no chat: as partes prontas para copiar e, à parte, a fonte e o que conferir.
 * Com `chave` (proposição): aproveita a mensagem guardada em /mensagens_zap quando é da nota atual — a que o botão
 * "WhatsApp" do painel gerou, ou a que o próprio bot gerou antes — e, gerando, guarda. `regerar` ignora a guardada.
 */
async function enviarZap(ctx, { rotulo, texto, origem, chave = '', tipo = '', regerar = false }) {
  const chaves = revezamento.chaves();
  const resp = { reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true } };
  const aviso = await ctx.reply(`✍️ Montando a mensagem de WhatsApp — ${rotulo}…`, resp).catch(() => null);
  try {
    // sem chave de IA, a mensagem guardada ainda pode ser enviada; só a geração depende da chave
    const r = chave ? await ZAP.mensagemDaProposicao({ chave, rotulo, fonte: { texto, tipo, origem }, regerar, por: nomeDe(ctx) }, { chaves })
      : await ZAP.mensagemDeMerito({ rotulo, texto }, { chaves });
    for (const parte of r.partes) await ctx.reply(parte);
    const dia = iso => { const d = Date.parse(iso || ''); return d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : ''; };
    const linhaFonte = r.guardada
      ? `ℹ️ Mensagem já guardada no SisPode${dia(r.guardada.em) ? `, gerada em ${dia(r.guardada.em)}` : ''}${r.guardada.por ? ` por ${r.guardada.por}` : ''}, a partir da ${origem}. Para gerar outra: /zap ${rotulo} regerar`
      : `ℹ️ Fonte: ${origem}.${r.naoGuardou ? ' Não consegui guardar a mensagem no SisPode: o próximo pedido vai gerar de novo.' : ''}`;
    await ctx.reply([linhaFonte, ZAP.textoAvisos(r)].filter(Boolean).join('\n')).catch(() => {});
    console.log(r.guardada ? `[zap] ${rotulo}: mensagem guardada reaproveitada (${r.mensagem.length} caracteres, sem chamada de IA).`
      : `[zap] ${rotulo}: ${r.mensagem.length} caracteres em ${r.partes.length} parte(s), chave de ${r.dono}${r.tentativas > 1 ? ` (${r.tentativas}ª da roda)` : ''}${r.fora.length ? `, ${r.fora.length} número(s) fora da nota` : ''}${chave ? (r.naoGuardou ? `, NÃO guardada (${r.naoGuardou})` : ', guardada') : ''}.`);
  } catch (e) {
    console.error('/zap falhou:', e);
    const semChave = /sem chave de IA/.test(e.message || '');
    await ctx.reply(semChave ? 'A mensagem sai nas chaves do modo automático, e o administrador está sem chave de IA (/config).' : `Não consegui montar a mensagem de ${rotulo}: ${e.message}`, resp).catch(() => {});
  } finally {
    if (aviso) ctx.api.deleteMessage(ctx.chat.id, aviso.message_id).catch(() => {});
  }
}

/** O texto de um PDF que está no Telegram (o desta mensagem ou o da mensagem respondida). */
async function textoDoPdfTelegram(doc) {
  const file = await bot.api.getFile(doc.file_id);
  const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
  if (!res.ok) throw new Error(`download: HTTP ${res.status}`);
  return extrairTextoPdf(new Uint8Array(await res.arrayBuffer()));
}

/** Mensagem a partir de um PDF de nota. `texto` já extraído evita baixar duas vezes. */
async function zapDoPdf(ctx, doc, texto = null) {
  const nome = String(doc.file_name || 'nota.pdf');
  if (doc.file_size > 20 * 1024 * 1024) return ctx.reply('PDF acima de 20 MB — o Telegram não deixa o bot baixar.');
  try {
    if (texto == null) texto = await textoDoPdfTelegram(doc);
  } catch (e) { return ctx.reply(`Não consegui baixar o PDF: ${e.message}`); }
  if (!ZAP.textoLegivel(texto)) {
    return ctx.reply('Não consegui ler o texto desse PDF (escaneado ou com fonte sem mapa de caracteres). Se a nota está no SisPode, use /zap com o número da proposição.');
  }
  return enviarZap(ctx, { rotulo: nome.replace(/\.pdf$/i, ''), texto, origem: `PDF "${nome}", enviado por ${nomeDe(ctx) || 'usuário do grupo'}` });
}

async function cmdZap(ctx, arg) {
  const ref = extrairRefProposicao(arg || '');
  // Em resposta a um PDF, sem citar proposição: a nota é o arquivo. Com a proposição citada vale ela — no grupo,
  // quem fala com o bot em texto livre responde a uma mensagem dele, que pode ser um PDF (a pauta, por exemplo).
  const respondido = ctx.message.reply_to_message && ctx.message.reply_to_message.document;
  if (!ref && ehPdfDoc(respondido)) return zapDoPdf(ctx, respondido);
  let chave = '', rotulo = '';
  if (ref) {
    rotulo = `${ref.sigla} ${ref.numero}/${ref.ano}`;
    // o item da pauta em uso pode ter chave própria; fora da pauta, vale a chave padrão (nota individual ou avulsa)
    const pauta = await pautaDoUsuario(ctx.from.id).catch(() => null);
    const item = ((pauta && pauta.itens) || []).find(it => it.sigla === ref.sigla && String(it.numero) === String(ref.numero) && String(it.ano) === String(ref.ano));
    chave = (item && item.chave) || `${ref.sigla}-${ref.numero}-${ref.ano}`;
  } else {
    const c = conversaDe(ctx.from.id);
    if (!c || !c.chave) return ctx.reply('Diga a proposição: /zap PL 1234/2026. Ou responda com /zap a um PDF de nota técnica.');
    chave = c.chave;
    rotulo = String(chave).replace(/-(\d+)-(\d{4})$/, ' $1/$2');
  }
  await ctx.replyWithChatAction('typing').catch(() => {});
  let fonte = null;
  try { fonte = await ZAP.fonteDaProposicao(chave); }
  catch (e) { return ctx.reply(`Não consegui ler as notas do SisPode: ${e.message}`); }
  if (!fonte) {
    return ctx.reply(`${rotulo} não tem nota salva no SisPode, e a mensagem sai da nota. Gere a nota antes: /analisar (itens da pauta), /avulsa ${rotulo} (fora da pauta) ou pelo painel.`);
  }
  // "regerar" (ou "de novo") no pedido: não aproveita a mensagem guardada
  const regerar = /(?<![\p{L}])(regerar|regere|gerar\s+de\s+novo|gere\s+de\s+novo|de\s+novo|outra)(?![\p{L}])/iu.test(String(arg || ''));
  return enviarZap(ctx, { rotulo, texto: fonte.texto, origem: fonte.origem, chave, tipo: fonte.tipo, regerar });
}
bot.command('zap', ctx => cmdZap(ctx, ctx.match));

bot.command('limpar', ctx => { limparConversa(ctx.from.id); limparMemoria(ctx.from.id); return ctx.reply('Conversa zerada (histórico, memória do assistente e documentos agregados).'); });

// ---------- Documentos extras (porte do seletor do painel) ----------
async function cmdDocumentos(ctx, texto) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await listarDocumentos({ userId: ctx.from.id, texto });
    if (r.erro) return ctx.reply(r.erro);
    if (!r.docs.length) {
      return ctx.reply(`Todos os documentos da tramitação de ${r.itemLabel} já foram considerados na nota — não há extras disponíveis.`);
    }
    let msg = `📄 Documentos da tramitação de ${r.itemLabel} que NÃO entraram na nota técnica:\n`;
    let grupoAtual = '';
    r.docs.forEach((d, i) => {
      if (d.grupo !== grupoAtual) { grupoAtual = d.grupo; msg += `\n— ${grupoAtual} —\n`; }
      msg += `${i + 1}. ${d.rotulo}\n`;
    });
    msg += `\nPara incluir na conversa: /agregar 1,3 (números da lista acima).`;
    if (!r.temAnalise) {
      msg += `\n⚠️ Este item ainda não tem análise no painel — gere a nota primeiro para poder perguntar/agregar.`;
    } else if (r.usadosNaNota.length) {
      msg += `\n\nJá considerados na nota: ${r.usadosNaNota.join(' · ')}`;
    }
    return responderLongo(ctx, msg);
  } catch (e) {
    console.error('/documentos falhou:', e);
    return ctx.reply(`Erro ao listar documentos: ${e.message}`);
  }
}
bot.command('documentos', ctx => cmdDocumentos(ctx, ctx.match));

// ---------- /baixar — download dos documentos (usados na nota + adicionais) ----------
const baixarListas = new Map();   // token → { itemLabel, docs[{rotulo,url,usado}], ts }

function nomeArquivoDoc(rotulo) {
  const base = String(rotulo || 'documento').replace(/[\/\\:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 80);
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

const escHtml = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function cmdBaixar(ctx, texto) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await documentosParaBaixar({ userId: ctx.from.id, texto: (texto || '').trim() });
    if (r.erro) return ctx.reply(r.erro);
    const token = crypto.randomBytes(4).toString('hex');
    baixarListas.set(token, { itemLabel: r.itemLabel, docs: r.docs, ts: Date.now() });

    // Cada documento como LINK INDIVIDUAL (URL direta do PDF na Câmara)…
    const usados = r.docs.filter(d => d.usado);
    const extras = r.docs.filter(d => !d.usado);
    const linkDe = d => `• <a href="${escHtml(d.url)}">${escHtml(d.rotulo)}</a>`;
    let txt = `📎 <b>Documentos de ${escHtml(r.itemLabel)}</b> (${r.docs.length})\n`;
    if (usados.length) txt += `\n📄 <b>Usados na nota</b> (${usados.length}):\n${usados.map(linkDe).join('\n')}\n`;
    if (extras.length) txt += `\n📎 <b>Adicionais da tramitação</b> (${extras.length}):\n${extras.map(linkDe).join('\n')}\n`;
    txt += '\nCada item acima é um link individual (abre no navegador). Para receber o PDF aqui no chat, use os botões:';
    if (txt.length > 3900) txt = txt.slice(0, 3900) + '\n…';

    // …e um BOTÃO por documento para receber o arquivo no chat.
    const kb = new InlineKeyboard();
    r.docs.slice(0, 40).forEach((d, i) => kb.text(`${d.usado ? '📄' : '📎'} ${d.rotulo}`.slice(0, 62), `dl:${token}:${i}`).row());
    if (r.docs.length > 1) kb.text('📥 Baixar todos (arquivos)', `dlall:${token}`).row();

    return ctx.reply(txt, { parse_mode: 'HTML', reply_markup: kb, link_preview_options: { is_disabled: true } });
  } catch (e) {
    console.error('/baixar falhou:', e);
    return ctx.reply(`Erro ao listar os documentos: ${e.message}`);
  }
}
bot.command('baixar', ctx => cmdBaixar(ctx, ctx.match));

async function enviarDoc(ctx, d) {
  const buf = await baixarDocumento(d.url);
  return ctx.replyWithDocument(new InputFile(Buffer.from(buf), nomeArquivoDoc(d.rotulo)),
    { caption: d.rotulo.slice(0, 1000) });
}

bot.callbackQuery(/^dl:([a-f0-9]+):(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const lista = baixarListas.get(ctx.match[1]);
  if (!lista || Date.now() - lista.ts > IMPORT_TTL) return ctx.reply('Lista expirada — use /baixar de novo.');
  const d = lista.docs[+ctx.match[2]];
  if (!d) return ctx.reply('Documento não encontrado na lista.');
  await ctx.replyWithChatAction('upload_document');
  try { return await enviarDoc(ctx, d); }
  catch (e) { console.error('download doc falhou:', e); return ctx.reply(`Não consegui baixar "${d.rotulo}": ${e.message}`); }
});

bot.callbackQuery(/^dlall:([a-f0-9]+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const lista = baixarListas.get(ctx.match[1]);
  if (!lista || Date.now() - lista.ts > IMPORT_TTL) return ctx.reply('Lista expirada — use /baixar de novo.');
  await ctx.reply(`📥 Enviando ${lista.docs.length} documentos de ${lista.itemLabel}…`);
  let ok = 0; const falhas = [];
  for (const d of lista.docs) {
    await ctx.replyWithChatAction('upload_document');
    try { await enviarDoc(ctx, d); ok++; }
    catch (e) { console.warn('dlall doc falhou:', d.rotulo, e.message); falhas.push(d.rotulo); }
  }
  if (falhas.length) return ctx.reply(`Enviados ${ok}/${lista.docs.length}. Falharam: ${falhas.join('; ')}`);
});

// ---------- /digest — radar legislativo do Fantástico ----------
const digestTokens = new Map();   // token → { digest, ts } (para os botões de minuta)

const podeDigest = id => String(id) === ADMIN_USER_ID || ehAssinante(id);

function renderDigest(digest) {
  const icone = { alta: '🔴', 'média': '🟡', media: '🟡', baixa: '⚪' };
  const partes = [`📺 Radar de Imprensa — Fantástico, JN, Profissão Repórter, Globo Rural e Agência Brasil\n(gerado ${new Date(digest.geradoEm).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}${digest.deCache ? ' · cache' : ''})`];
  digest.temas.forEach((t, i) => {
    const acoes = (t.acoes || []).filter(a => !/^nenhuma/i.test(a.tipo || ''))
      .map(a => `   💡 ${a.tipo}: ${a.sugestao}`).join('\n');
    // Temas de interesse (mesma config/badge laranja do painel Análise de Pauta)
    const interesse = (t.interessados || []).length
      ? `\n   👤 Interesse: ${t.interessados.map(n => `Dep. ${n}`).join(' · ')}` : '';
    partes.push(
      `${i + 1}) ${icone[(t.relevancia || '').toLowerCase()] || '⚪'} ${t.titulo} — relevância ${t.relevancia}\n` +
      `${t.resumo}\n(${t.porque || ''})` + (acoes ? `\n${acoes}` : '') + interesse);
  });
  if (digest.descartados?.length) partes.push(`Sem potencial legislativo: ${digest.descartados.join('; ')}`);
  partes.push('⚠️ Resumos e sugestões gerados por IA a partir das matérias do g1 — confira a fonte antes de agir.\nToque em "📝 Minuta N" para a minuta em PDF do tema N (rascunho de IA).');
  return partes.join('\n\n');
}

async function enviarDigest(api, chatId, digest) {
  const token = crypto.randomBytes(4).toString('hex');
  digestTokens.set(token, { digest, ts: Date.now() });
  const kb = new InlineKeyboard();
  digest.temas.slice(0, 12).forEach((t, i) => {
    kb.text(`📝 Minuta ${i + 1}`, `dgm:${token}:${i}`);
    if (i % 3 === 2) kb.row();
  });
  const texto = renderDigest(digest);
  // fatia em blocos < 4000 e prende o teclado no último
  const blocos = [];
  let atual = '';
  for (const p of texto.split('\n\n')) {
    if ((atual + '\n\n' + p).length > 3900) { blocos.push(atual); atual = p; }
    else atual = atual ? atual + '\n\n' + p : p;
  }
  if (atual) blocos.push(atual);
  for (let i = 0; i < blocos.length; i++) {
    await api.sendMessage(chatId, blocos[i],
      i === blocos.length - 1 ? { reply_markup: kb, link_preview_options: { is_disabled: true } } : { link_preview_options: { is_disabled: true } });
  }
}

async function cmdDigest(ctx) {
  if (!podeDigest(ctx.from.id)) {
    if (ADMIN_USER_ID) {
      const kb = new InlineKeyboard().text('✅ Autorizar no digest', `dgok:${ctx.from.id}`);
      bot.api.sendMessage(ADMIN_USER_ID,
        `📺 ${nomeDe(ctx)} (ID ${ctx.from.id}) pediu acesso ao /digest.`, { reply_markup: kb }).catch(() => {});
    }
    return ctx.reply('O /digest é liberado pelo administrador — pedido enviado, aguarde a autorização.');
  }
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.reply('O digest roda na sua chave de IA — configure com /config no privado.');
  await ctx.reply('📺 Coletando as matérias (Fantástico, JN, Profissão Repórter, Globo Rural, Agência Brasil) e analisando (leva ~2 min)…');
  await ctx.replyWithChatAction('typing');
  try {
    const digest = await gerarDigest({ perfil });
    return await enviarDigest(bot.api, ctx.chat.id, digest);
  } catch (e) {
    console.error('/digest falhou:', e);
    return ctx.reply(`Não consegui gerar o digest: ${e.message}`);
  }
}
bot.command('digest', cmdDigest);

// Aprovação de assinante pelo admin (botão da notificação)
bot.callbackQuery(/^dgok:(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const id = ctx.match[1];
  assinar(id, '');
  await ctx.editMessageText(`✅ ID ${id} autorizado no digest (recebe às segundas 7h e pode usar /digest).`);
  bot.api.sendMessage(id, 'Você foi autorizado no 📺 /digest — receberá o radar do Fantástico às segundas, 7h, e pode pedir quando quiser com /digest.').catch(() => {});
});

// Gestão pelo admin: /digestadd <id> [nome] · /digestrem <id> · /digestlista
bot.command('digestadd', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const [id, ...nome] = String(ctx.match || '').trim().split(/\s+/);
  if (!/^\d+$/.test(id || '')) return ctx.reply('Uso: /digestadd <userId> [nome]');
  assinar(id, nome.join(' '));
  bot.api.sendMessage(id, 'Você foi autorizado no 📺 /digest — receberá o radar do Fantástico às segundas, 7h, e pode pedir quando quiser com /digest.').catch(() => {});
  return ctx.reply(`✅ ${id} adicionado ao digest.`);
});
bot.command('digestrem', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const id = String(ctx.match || '').trim();
  if (!/^\d+$/.test(id)) return ctx.reply('Uso: /digestrem <userId>');
  desassinar(id);
  return ctx.reply(`removido: ${id}`);
});
bot.command('digestlista', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const a = listarAssinantes();
  const linhas = Object.entries(a).map(([id, v]) => `• ${v.nome || '(sem nome)'} — ${id} · desde ${String(v.desde || '').slice(0, 10)}`);
  return ctx.reply((linhas.length ? `Assinantes do digest:\n${linhas.join('\n')}` : 'Nenhum assinante ainda.') +
    `\n\n/digestadd <id> [nome] · /digestrem <id>` +
    `\n(admin recebe sempre)`);
});

// Botão "📝 Minuta N" → elabora a minuta (chave de quem clicou) e envia o PDF
bot.callbackQuery(/^dgm:([a-f0-9]+):(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const reg = digestTokens.get(ctx.match[1]);
  if (!reg || Date.now() - reg.ts > 24 * 60 * 60 * 1000) return ctx.reply('Digest expirado — rode /digest de novo.');
  const tema = reg.digest.temas[+ctx.match[2]];
  if (!tema) return ctx.reply('Tema não encontrado.');
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.reply('A minuta roda na sua chave de IA — configure com /config no privado.');
  await ctx.reply(`📝 Elaborando a minuta de "${tema.titulo}" (leva ~1 min)…`);
  await ctx.replyWithChatAction('upload_document');
  try {
    const minuta = await elaborarMinuta({ perfil, tema, materias: reg.digest.materias });
    const pdf = await pdfMinuta(minuta, tema);
    const nome = `minuta-${String(tema.titulo).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.pdf`;
    return await ctx.replyWithDocument(new InputFile(pdf, nome), {
      caption: `${minuta.instrumento} — ${tema.titulo}\n⚠️ Rascunho de IA: revisar com a Consultoria Legislativa antes de protocolar.`.slice(0, 1000),
    });
  } catch (e) {
    console.error('minuta falhou:', e);
    // "The caller does not have permission" = 403 do provedor de IA (Gemini):
    // chave sem acesso ao modelo escolhido ou chave com restrição de aplicativo.
    const dica = /permission/i.test(e.message || '')
      ? '\n\nEsse erro vem da API do SEU provedor de IA, não do bot: ou o modelo do seu perfil não é acessível pela sua chave (veja com /modelo e volte ao padrão com /modelo gemini-3.1-flash-lite), ou a chave tem "restrição de aplicativo" no Google (refaça em aistudio.google.com sem restrição e atualize com /config).'
      : '';
    return ctx.reply(`Não consegui elaborar a minuta: ${e.message}${dica}`);
  }
});

// ---------- /rodaviva — resumo da entrevista de segunda (TV Cultura) ----------
// Sem argumento: resumo sob demanda, na chave de quem pediu. Com argumento
// (só admin): controla a agenda do envio automático — off/on/status ou
// "terça 9h" para mudar dia/hora. O envio automático usa a chave do admin
// (tickRodaViva, mais abaixo).
bot.command('rodaviva', async ctx => {
  const arg = String(ctx.match || '').trim();
  if (arg) {
    if (String(ctx.from.id) !== ADMIN_USER_ID) {
      return ctx.reply('Só o administrador altera a agenda. Use /rodaviva sem nada para o resumo.');
    }
    return ctx.reply(ajustarAgendaRodaViva(arg));
  }
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.reply('O resumo roda na sua chave de IA — configure com /config no privado.');
  await ctx.replyWithChatAction('typing');
  try {
    const { ep, texto } = await gerarResumoRodaViva({ perfil, log: m => console.log('[rodaviva] ' + m) });
    console.log(`[rodaviva] resumo de "${ep.titulo}" enviado a pedido de ${ctx.from.id}`);
    return responderLongo(ctx, texto);
  } catch (e) {
    console.error('/rodaviva falhou:', e);
    return ctx.reply(`Não consegui resumir o Roda Viva: ${e.message}`);
  }
});

bot.command('agregar', async ctx => {
  const indices = String(ctx.match || '').split(/[,\s]+/).map(n => parseInt(n, 10)).filter(Number.isFinite);
  if (!indices.length) return ctx.reply('Uso: /agregar 1,3 — com os números listados pelo /documentos.');
  await ctx.replyWithChatAction('typing');
  try {
    const r = await agregarDocumentos({ userId: ctx.from.id, indices });
    if (r.erro) return ctx.reply(r.erro);
    let msg = r.ok.length
      ? `✅ Agregado(s) à conversa sobre ${r.itemLabel}:\n• ${r.ok.join('\n• ')}`
      : 'Nenhum documento novo agregado (os escolhidos já estavam na conversa).';
    if (r.falhas.length) msg += `\n⚠️ Falhou a leitura de: ${r.falhas.join(' · ')}`;
    msg += `\n\nPode perguntar — a IA agora considera também esse(s) documento(s). ` +
           `(${r.total} extra(s) na conversa; /limpar remove tudo.)`;
    return ctx.reply(msg);
  } catch (e) {
    console.error('/agregar falhou:', e);
    return ctx.reply(`Erro ao agregar: ${e.message}`);
  }
});

// ---------- /analisar e /pauta (worker Puppeteer — código do painel) ----------
let _workerOcupado = false;          // um trabalho de painel por vez
const analisePendente = new Map();   // token → { pautaId, titulo, ts }

async function cmdAnalisar(ctx) {
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) {
    return ctx.reply('O /analisar gera as notas na SUA chave de IA — configure com /config no privado.');
  }
  if (_workerOcupado) return ctx.reply('Já há uma geração/exportação em andamento — aguarde terminar.');
  await ctx.replyWithChatAction('typing');
  const pauta = await pautaDoUsuario(ctx.from.id);
  if (!pauta) return ctx.reply('Nenhuma pauta importada no SisPode ainda. Use /importar.');
  const token = crypto.randomBytes(6).toString('hex');
  analisePendente.set(token, { pautaId: pauta.id, titulo: pauta.nome || pauta.titulo || pauta.id, ts: Date.now() });
  return ctx.reply(
    `Gerar as análises da pauta "${pauta.nome || pauta.titulo}" (${(pauta.itens || []).length} itens)?\n` +
    'Itens que já têm nota são pulados; MPVs entram também (cenários 8a/8b). ' +
    'As chamadas de IA rodam na SUA chave.',
    { reply_markup: new InlineKeyboard().text('🤖 Gerar análises', `ana:ok:${token}`).text('Cancelar', `ana:no:${token}`) });
}
bot.command('analisar', cmdAnalisar);

bot.callbackQuery(/^ana:(ok|no):([a-f0-9]+)$/, async ctx => {
  const [, acao, token] = ctx.match;
  const pend = analisePendente.get(token);
  analisePendente.delete(token);
  if (!pend || Date.now() - pend.ts > IMPORT_TTL) {
    return ctx.answerCallbackQuery({ text: 'Pedido expirado — use /analisar de novo.', show_alert: true });
  }
  if (acao === 'no') {
    await ctx.answerCallbackQuery({ text: 'Cancelado.' });
    return ctx.editMessageText('Geração cancelada.');
  }
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.answerCallbackQuery({ text: 'Configure sua chave com /config.', show_alert: true });
  if (_workerOcupado) return ctx.answerCallbackQuery({ text: 'Worker ocupado — tente em instantes.', show_alert: true });
  // A trava fecha ANTES de qualquer await: com os comandos em paralelo, dois pedidos
  // passavam pela checagem e um fechava o navegador do outro (revisão de 11/11/2026).
  _workerOcupado = true;
  await ctx.answerCallbackQuery().catch(() => {});
  await ctx.editMessageText(`⚙️ Abrindo o painel no worker para "${pend.titulo}"…`).catch(() => {});
  try {
    const final = await analisarPauta({
      perfil, pautaId: pend.pautaId,
      onProgress: p => ctx.editMessageText(
        `🤖 Gerando análises de "${pend.titulo}"… ${p.ok}/${p.total}` +
        (p.erro ? ` · ${p.erro} falha(s)` : '') + (p.gerando ? ' (em andamento)' : '')
      ).catch(() => {}),
    });
    await ctx.editMessageText(
      `✅ Análises de "${pend.titulo}": ${final.ok}/${final.total} prontas` +
      (final.erro ? ` · ${final.erro} falha(s) — tente de novo mais tarde ou gere no painel` : '') +
      '.\nJá estão no painel de todos e o /perguntar responde sobre os itens.');
  } catch (e) {
    console.error('/analisar falhou:', e);
    await ctx.editMessageText(`Erro na geração: ${e.message}`).catch(() => {});
  } finally {
    _workerOcupado = false;
  }
});

/** /pauta: o PDF institucional da pauta em uso (o /exportar de antes, que segue valendo). */
async function cmdExportar(ctx) {
  if (_workerOcupado) return ctx.reply('Já há uma geração/exportação em andamento — aguarde terminar.');
  _workerOcupado = true;   // antes de qualquer await (ver a trava em ana:ok)
  let aviso = null;
  try {
    await ctx.replyWithChatAction('typing');
    const pauta = await pautaDoUsuario(ctx.from.id);
    if (!pauta) return await ctx.reply('Nenhuma pauta importada no SisPode ainda. Use /importar.');
    aviso = await ctx.reply(`📄 Gerando o PDF institucional de "${pauta.nome || pauta.titulo}"… (1–3 min)\nQuer outra pauta? /trocarpauta`);
    const r = await exportarPdfPauta({ perfil: getPerfil(ctx.from.id), pautaId: pauta.id });
    await ctx.replyWithChatAction('upload_document');
    await ctx.replyWithDocument(
      new InputFile(r.pdf, `${String(r.titulo).replace(/[^\w\- ]+/g, '').trim() || 'pauta'}.pdf`),
      { caption: `${r.titulo} — ${r.numItens} itens · PDF institucional gerado pelo SisPode Bot` });
    await ctx.api.deleteMessage(aviso.chat.id, aviso.message_id).catch(() => {});
  } catch (e) {
    console.error('/pauta (PDF) falhou:', e);
    if (aviso) await ctx.api.editMessageText(aviso.chat.id, aviso.message_id, `Erro ao gerar o PDF: ${e.message}`).catch(() => {});
    else await ctx.reply(`Erro ao gerar o PDF: ${e.message}`).catch(() => {});
  } finally {
    _workerOcupado = false;
  }
}
bot.command(['pauta', 'exportar'], cmdExportar);

// ---------- /avulsa — nota técnica de proposição FORA da pauta (PDF institucional sem índice) ----------
// O servidor manda o número, o link da Câmara ou o PDF da proposição; o bot identifica, mostra o que achou
// e pede confirmação (a geração roda na chave dele, como o /analisar). A nota sai pelo worker, com o código
// do painel; o registro em /analises_avulsas impede a varredura de órfãs de apagá-la (a proposição não
// está em pauta nenhuma) e a deixa pronta se o projeto entrar numa pauta depois.
const avulsaPendente = new Map();    // token  → { prop, userId, ts }
const avulsaAguardaPdf = new Map();  // userId → ts   (/avulsa sem argumento: o próximo PDF é a proposição)

async function oferecerAvulsa(ctx, entrada, origem) {
  if (!entrada) {
    return ctx.reply('Não reconheci a proposição. Mande o número (ex.: /avulsa PL 1234/2025), o link da Câmara ou o PDF da proposição.');
  }
  if (entrada.senado) {
    return ctx.reply('Esse PDF é do Senado — o número do Senado não identifica a matéria na Câmara. Mande o número na Câmara (ex.: /avulsa PL 1234/2025) ou o link da ficha na Câmara.');
  }
  if (entrada.linkDesconhecido) {
    return ctx.reply('Só reconheço links da Câmara (ficha de tramitação ou "propostas-legislativas"). Mande o link da Câmara ou o número.');
  }
  // Resposta IMEDIATA: a consulta à Câmara pode levar até ~1 min quando a API está instável, e o
  // servidor não pode ficar sem saber se o bot recebeu o pedido. A mesma mensagem vira o resultado.
  const alvo = entrada.id ? `a proposição do link (id ${entrada.id})` : rotuloProp(entrada);
  const aviso = await ctx.reply(`🔎 Procurando ${alvo} na Câmara…`);
  const responder = (txt, extra) => ctx.api.editMessageText(aviso.chat.id, aviso.message_id, txt, extra)
    .catch(() => ctx.reply(txt, extra));
  let prop;
  try { prop = await resolverProposicao(entrada); }
  catch (e) { return responder(`Não deu: ${e.message}`); }
  // Nota que a equipe JÁ TEM (de uma pauta anterior ou de outro /avulsa): o servidor sabe antes de
  // confirmar que ela será aproveitada sem gastar a chave. undefined = Firebase não respondeu (texto genérico).
  let existente;
  try { existente = resumoNotasExistentes(await fbGet(`/analises_pauta/${chaveProp(prop)}`)); }
  catch (e) { console.warn('/avulsa: consulta da nota existente falhou:', e.message); }
  const token = crypto.randomBytes(6).toString('hex');
  avulsaPendente.set(token, { prop, userId: ctx.from.id, ts: Date.now() });
  const sobreNota = existente
    ? `📚 A equipe já tem nota desta proposição (sobre o ${existente.base}${existente.quando ? `, de ${existente.quando}` : ''}` +
      `${existente.por ? `, por ${existente.por}` : ''}${existente.verificada ? ', verificada por IA' : ''}).\n` +
      '"Gerar nota" a aproveita, sem gastar a sua chave — antes, o bot confere na Câmara se saiu parecer novo; se saiu, gera de novo e avisa. ' +
      '"Gerar nova" refaz do zero na sua chave.'
    : existente === null
      ? 'Não há nota da equipe para esta proposição: a nota é gerada do zero na sua chave (2 a 5 min), com os documentos da tramitação na Câmara, como as notas da pauta.'
      : 'Usa os documentos da tramitação na Câmara, como as notas da pauta. Se a equipe já tiver nota para o parecer atual, ela é aproveitada (sem custo); "Gerar nova" refaz na sua chave.';
  const teclado = new InlineKeyboard().text('📄 Gerar nota', `av:ok:${token}`);
  if (existente !== null) teclado.text('🔄 Gerar nova', `av:nova:${token}`);
  teclado.row().text('Cancelar', `av:no:${token}`);
  return responder(
    `📄 ${rotuloProp(prop)}${origem ? ` (${origem})` : ''}\n${prop.ementa || '(sem ementa)'}\n\n` +
    `Gerar a nota técnica avulsa em PDF?\n${sobreNota}`,
    { reply_markup: teclado });
}

// `pedido`: quando o pedido veio em texto livre ou por voz ("gerar uma nota avulsa do PLP 42 de 2023"),
// a entrada já reconhecida — { entrada } de pedidoDeAvulsa. Sem ele, vale o que veio depois do /avulsa.
async function cmdAvulsa(ctx, pedido = null) {
  if (!ehPrivado(ctx)) return ctx.reply('O /avulsa é no privado comigo (o PDF vem para você e a geração usa a sua chave).');
  if (!getPerfil(ctx.from.id)?.apiKey) return ctx.reply('O /avulsa gera a nota na SUA chave de IA — configure com /config.');
  if (pedido?.entrada) { await ctx.replyWithChatAction('typing'); return oferecerAvulsa(ctx, pedido.entrada); }
  const arg = pedido ? '' : String(ctx.match || '').trim();
  if (!arg) {
    avulsaAguardaPdf.set(ctx.from.id, Date.now());
    return ctx.reply('Mande agora o PDF da proposição (inteiro teor ou avulso da Câmara) — ou o número / link: /avulsa PL 1234/2025.');
  }
  await ctx.replyWithChatAction('typing');
  return oferecerAvulsa(ctx, entradaDoTexto(arg));
}
bot.command('avulsa', ctx => cmdAvulsa(ctx));

const FASES_AVULSA = {
  documentos: '🔎 Lendo a tramitação e escolhendo os documentos…',
  gerando: '🤖 Gerando a nota técnica…',
  conferindo: '🔁 Há nota da equipe — conferindo se ela usa o parecer atual…',
  verificando: '🧪 Conferindo a nota contra os documentos (verificação por IA)…',
  pdf: '📄 Montando o PDF…',
};

// Botão oferecido quando alguém pede a nota de uma proposição que não está na pauta em uso.
bot.callbackQuery(/^avq:(PLP|PEC|PDL|PRC|MPV|PL):(\d{1,7}):(\d{4})$/, async ctx => {
  await ctx.answerCallbackQuery().catch(() => {});
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  return cmdAvulsa(ctx, { entrada: { sigla: ctx.match[1], numero: Number(ctx.match[2]), ano: Number(ctx.match[3]) } });
});

bot.callbackQuery(/^av:(ok|nova|no):([a-f0-9]+)$/, async ctx => {
  const [, acao, token] = ctx.match;
  const pend = avulsaPendente.get(token);
  avulsaPendente.delete(token);
  if (!pend || Date.now() - pend.ts > IMPORT_TTL) {
    return ctx.answerCallbackQuery({ text: 'Pedido expirado — use /avulsa de novo.', show_alert: true });
  }
  if (acao === 'no') { await ctx.answerCallbackQuery({ text: 'Cancelado.' }); return ctx.editMessageText('Nota avulsa cancelada.'); }
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.answerCallbackQuery({ text: 'Configure sua chave com /config.', show_alert: true });
  if (_workerOcupado) return ctx.answerCallbackQuery({ text: 'Já há uma geração/exportação em andamento — tente em instantes.', show_alert: true });
  _workerOcupado = true;   // antes de qualquer await (ver a trava em ana:ok)
  const { prop } = pend;
  const rot = rotuloProp(prop);
  const solicitante = perfil.nome || nomeDe(ctx);
  await ctx.answerCallbackQuery().catch(() => {});
  const status = txt => ctx.editMessageText(`${rot} — ${txt}`).catch(() => {});
  try {
    // Registro ANTES de gerar: a nota é salva no meio do caminho, e uma varredura de órfãs aberta nesse
    // intervalo (qualquer painel) a apagaria por não estar em pauta.
    await fbPut(`/analises_avulsas/${chaveProp(prop)}`, { sigla: prop.sigla, numero: prop.numero, ano: prop.ano, idCamara: prop.id,
      pedidoPor: solicitante, pedidoEm: new Date().toISOString() });
    await status('⚙️ Abrindo o painel no worker… (2 a 5 min)');
    const r = await notaAvulsa({ perfil, prop, forcar: acao === 'nova', solicitante, onProgress: f => status(FASES_AVULSA[f] || f) });
    const avisos = [];
    if (r.inconclusa) avisos.push('ℹ️ A nota da equipe foi aproveitada, mas a Câmara não respondeu na conferência de parecer novo — se a matéria andou nos últimos dias, use "Gerar nova".');
    if (r.refs.length) avisos.push(`⚠️ Conferência automática — não localizado nos documentos: ${r.refs.slice(0, 6).join('; ')}${r.refs.length > 6 ? '…' : ''}`);
    const vf = r.verificacao;
    // Quem aponta e corrige é o "Agente revisor (<modelo>)" — o mesmo nome do painel.
    const revisor = vf ? `Agente revisor${vf.modelo ? ` (${vf.modelo})` : ''}` : '';
    if (vf && vf.falhou) avisos.push(`ℹ️ ${revisor}: revisão não concluída (${vf.falhou}).`);
    else if (vf) {
      const corr = vf.corrigidos || [], pend = vf.itens || [];
      if (corr.length) avisos.push(`✔️ ${revisor}: ${corr.length} trecho(s) sem respaldo nos documentos, já corrigido(s) na nota:\n` +
        corr.slice(0, 5).map(x => `• "${String(x.trecho).slice(0, 140)}" — ${String(x.motivo || '').slice(0, 140)}`).join('\n'));
      if (pend.length) avisos.push(`⚠️ ${revisor}: ${pend.length} trecho(s) sem respaldo nos documentos${corr.length ? ', não corrigido(s) automaticamente' : ''} — confira antes de enviar:\n` +
        pend.slice(0, 5).map(x => `• "${String(x.trecho).slice(0, 140)}" — ${String(x.motivo || '').slice(0, 140)}`).join('\n'));
      if (!corr.length && !pend.length) avisos.push(`✓ ${revisor}: nenhum trecho sem respaldo apontado.`);
    }
    await ctx.replyWithChatAction('upload_document');
    await ctx.replyWithDocument(
      new InputFile(r.pdf, `Nota tecnica - ${rot.replace(/\//g, '-')}.pdf`),
      { caption: `${r.titulo}\n${r.regerada ? `Nota da equipe estava superada (${r.regerada}) — gerada de novo`
        : r.nova ? 'Nota gerada agora' : 'Nota já existente da equipe, aproveitada (em dia com o parecer atual)'}${r.documentos.length ? ` · base: ${r.documentos.join('; ')}` : ''}`.slice(0, 1000) });
    if (avisos.length) await responderLongo(ctx, avisos.join('\n\n'));
    await ctx.deleteMessage().catch(() => {});
  } catch (e) {
    console.error('/avulsa falhou:', e);
    await status(`❌ Erro: ${e.message}`);
  } finally {
    _workerOcupado = false;
  }
});

// ---------- Receber a pauta em PDF pelo chat ----------
// PDF de pauta jogado no GRUPO com o modo automático ligado (07/12/2026): admin ou autorizado manda o PDF e o
// bot segue a rotina do /auto como se tivesse detectado a pauta — importa, gera as notas pendentes e põe no
// grupo o PDF, os apelidos e os itens do Podemos. Pauta que já está no SisPode: só avisa (não gasta chave).
// PDF que não é pauta, remetente não autorizado, modo desligado ou qualquer falha de leitura: fica calado.
// Antes da pauta vem a NOTA TÉCNICA (08/12/2026): PDF com o cabeçalho das nossas notas, ou qualquer PDF com a
// legenda "zap", vira a mensagem de WhatsApp sobre o mérito — com o modo automático ligado ou não.
async function pautaPdfNoGrupo(ctx) {
  try {
    if (!GRUPO_CHAT_ID || String(ctx.chat.id) !== String(GRUPO_CHAT_ID) || !isAutorizado(ctx.from?.id)) return;
    const doc = ctx.message.document;
    if (!(doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name || '')) || doc.file_size > 20 * 1024 * 1024) return;
    // Legenda "zap": a mensagem de WhatsApp desse PDF, seja qual for (08/12/2026; ver src/zap.js).
    const pedeZap = LEGENDA_ZAP.test(ctx.message.caption || '');
    const auto = await autoLigado();
    const file = await ctx.getFile();
    const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
    if (!res.ok) throw new Error(`download: HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const texto = await extrairTextoPdf(new Uint8Array(bytes));
    // Nota técnica da casa (o cabeçalho das nossas notas) sai sozinha, com o modo automático ligado ou não.
    if (pedeZap || ZAP.ehNotaDaCasa(texto)) return zapDoPdf(ctx, doc, texto);
    if (!auto) return;
    const parsed = parsearPauta(texto);
    if (!ehPautaReconhecida(parsed)) return;
    const docFb = montarPautaFirebase(parsed, `bot-telegram (${nomeDe(ctx)})`, doc.file_name || 'pauta.pdf');
    if (await pautaJaExiste(docFb.id)) {
      return ctx.reply(`📋 Essa pauta já está no SisPode (${docFb.titulo}, ${docFb.itens.length} ${docFb.itens.length === 1 ? 'item' : 'itens'}) — nada a refazer. Para o material: /pauta; para notas que faltem: /analisar.`,
        { reply_parameters: { message_id: ctx.message.message_id } }).catch(() => {});
    }
    const ev = { id: `pdf-${docFb.id}`, data: '', hora: '', titulo: docFb.titulo, por: nomeDe(ctx), pdf: { base64: bytes.toString('base64'), nome: doc.file_name || 'pauta.pdf' } };
    // leva minutos: roda por conta própria, sem segurar as outras mensagens do bot
    Promise.resolve().then(() => rotinaAuto(ev, cfgAuto)).catch(e => console.warn(`[auto] rotina do PDF "${docFb.id}" falhou: ${e.message}`));
  } catch (e) {
    console.warn('[auto] PDF no grupo: não consegui ler —', e.message);
  }
}
/** O PDF é mesmo uma pauta? Itens identificados E o cabeçalho de pauta (período ou sessão) — ou ao menos dois itens. */
const ehPautaReconhecida = parsed => !!(parsed && parsed.itens && parsed.itens.length && (parsed.periodo || (parsed.sessao && parsed.sessao.tipo) || parsed.itens.length >= 2));

bot.on('message:document', async ctx => {
  if (!ehPrivado(ctx)) return pautaPdfNoGrupo(ctx);   // no grupo: só pauta em PDF, com o modo automático ligado
  const doc = ctx.message.document;
  const ehPdf = doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name || '');
  if (!ehPdf) return ctx.reply('Só sei importar pautas em PDF.');
  if (doc.file_size > 20 * 1024 * 1024) return ctx.reply('PDF acima de 20 MB — o Telegram não deixa o bot baixar. Importe pelo painel.');
  // PDF da PROPOSIÇÃO para uma nota avulsa: logo depois de um /avulsa sem argumento, ou com a legenda "avulsa".
  const espera = avulsaAguardaPdf.get(ctx.from.id);
  const paraAvulsa = /\bavulsa\b/i.test(ctx.message.caption || '') || (espera && Date.now() - espera < IMPORT_TTL);

  await ctx.replyWithChatAction('typing');
  try {
    const file = await ctx.getFile();
    const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
    if (!res.ok) throw new Error(`download: HTTP ${res.status}`);
    const texto  = await extrairTextoPdf(new Uint8Array(await res.arrayBuffer()));
    if (!paraAvulsa && (LEGENDA_ZAP.test(ctx.message.caption || '') || ZAP.ehNotaDaCasa(texto))) return zapDoPdf(ctx, doc, texto);
    if (paraAvulsa) {
      avulsaAguardaPdf.delete(ctx.from.id);
      if (!getPerfil(ctx.from.id)?.apiKey) return ctx.reply('O /avulsa gera a nota na SUA chave de IA — configure com /config.');
      return oferecerAvulsa(ctx, refDoPdf(texto), 'identificada no PDF');
    }
    const parsed = parsearPauta(texto);
    const lacunas = await recuperarLacunasBot(texto, parsed, getPerfil(ctx.from.id) || getPerfil(ADMIN_USER_ID)).catch(e => { console.error('lacunas:', e.message); return null; });
    if (!parsed.itens.length) {
      return ctx.reply('Não identifiquei itens nesse PDF — ele está num dos formatos de pauta conhecidos (oficial da Câmara ou dashboard da Liderança)?');
    }
    const docFb = montarPautaFirebase(parsed, `bot-telegram (${nomeDe(ctx)})`, doc.file_name || 'pauta.pdf');
    const token = crypto.randomBytes(6).toString('hex');
    importPendente.set(token, { doc: docFb, ts: Date.now() });
    const reaprov = await avisoReaproveitamento(docFb);

    const cab = `📋 "${docFb.titulo}" — ${docFb.itens.length} itens identificados no PDF.${reaprov}${textoLacunas(lacunas)}`;
    if (await pautaJaExiste(docFb.id)) {
      return ctx.reply(
        `${cab}\n⚠️ Já existe pauta com esse período no SisPode (pode ter edições da equipe). Sobrescrever?`,
        { reply_markup: new InlineKeyboard().text('⚠️ Sobrescrever', `imp:ok:${token}`).text('Cancelar', `imp:no:${token}`) });
    }
    return ctx.reply(`${cab}\nImportar para o SisPode?`,
      { reply_markup: new InlineKeyboard().text('✅ Importar', `imp:ok:${token}`).text('Cancelar', `imp:no:${token}`) });
  } catch (e) {
    console.error('importação por PDF falhou:', e);
    return ctx.reply(`Erro ao ler o PDF: ${e.message}`);
  }
});

// ---------- Monitor de sessão: /monitor [on|off] ----------
bot.command('monitor', async ctx => {
  const arg = String(ctx.match || '').trim().toLowerCase();
  if (arg === 'on' || arg === 'off') {
    if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.reply('Só o administrador liga/desliga o monitor.');
    setMonitorLigado(arg === 'on');
    return ctx.reply(`Monitor de sessão ${arg === 'on' ? 'LIGADO' : 'DESLIGADO'}.`);
  }
  const s = statusMonitor();
  return ctx.reply(
    `Monitor de sessão: ${s.ligado ? '🟢 ligado' : '🔴 desligado'}` +
    `${s.ensaio ? ' · MODO ENSAIO (mensagens só p/ admin)' : ' · produção (grupo)'}\n` +
    `Janela de vigilância: ${s.janelaAtiva ? 'ativa' : 'fora do horário (seg–sex 8h–2h)'}\n` +
    (s.sessao
      ? `Sessão em acompanhamento: ${s.sessao.id} (${s.sessao.dataISO}) — ${s.sessao.itens} item(ns) visto(s), ${s.sessao.encerrados} votado(s).`
      : 'Nenhuma sessão em andamento.'));
});

// ---------- Modo automático: /auto [on|off] (ver src/auto.js) ----------
bot.command('auto', async ctx => {
  const arg = String(ctx.match || '').trim().toLowerCase();
  if (arg === 'on' || arg === 'off') {
    if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.reply('Só o administrador liga/desliga o modo automático (as notas saem na chave dele).');
    try { await setAutoLigado(arg === 'on', nomeDe(ctx)); }
    catch (e) { return ctx.reply(`Não consegui gravar o modo automático (${e.message}). Ficou como estava.`); }
    if (arg === 'off') return ctx.reply('Modo automático DESLIGADO. Na convocação, o bot volta a mandar só a mensagem de sempre.');
    const semChave = !getPerfil(ADMIN_USER_ID)?.apiKey;
    return ctx.reply('Modo automático LIGADO. Quando sair convocação com pauta, eu importo a pauta da sessão, gero as notas das matérias pendentes na sua chave, regero a nota da matéria que teve parecer novo (aviso qual) e ponho no grupo o PDF, os apelidos e os itens do Podemos.' +
      (semChave ? '\n⚠ Você está sem chave de IA: configure com /config no privado, senão as notas não serão geradas.' : ''));
  }
  const s = await statusAuto();
  return ctx.reply(`Modo automático: ${s.ligado ? '🟢 ligado' : '🔴 desligado'}${s.erro ? ` (não consegui ler o estado: ${s.erro})` : ''}.\n` +
    'Ligado, a convocação com pauta dispara: importar a pauta da sessão, gerar as notas pendentes (chave do administrador, ou em revezamento com as do /chavesauto) e mandar ao grupo o PDF, os apelidos e os itens do Podemos. Um PDF de pauta mandado no grupo por admin ou autorizado dispara o mesmo, se a pauta ainda não está no SisPode. Admin: /auto on | /auto off.');
});

// ---------- Revezamento de chaves do modo automático: /chavesauto (ver src/auto-chaves.js) ----------
const revezamento = criarRevezamento({
  dadosDir: DADOS_DIR, admin: ADMIN_USER_ID, getPerfil,
  idsAutorizados: () => idsAutorizados(),
  nomeDe: id => listarAutorizados()[String(id)]?.nome || '',
});
const tecladoChaves = p => { const kb = new InlineKeyboard(); for (const b of p.botoes) kb.text(b.texto, b.dado).row(); return kb; };

bot.command('chavesauto', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  if (!ehPrivado(ctx)) return ctx.reply('As chaves do revezamento são escolhidas no privado: envie /chavesauto lá.');
  const p = revezamento.painel();
  return ctx.reply(p.texto, { reply_markup: tecladoChaves(p) });
});

bot.callbackQuery(/^cha:(u|x)(?::(-?\d+))?$/, async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.answerCallbackQuery({ text: 'Só o administrador escolhe as chaves.', show_alert: true });
  const [, acao, id] = ctx.match;
  if (acao === 'x') {
    await ctx.answerCallbackQuery();
    const n = revezamento.chaves().length;
    return ctx.editMessageText(n > 1 ? `🔑 Revezamento do modo automático: ${n} chaves na roda (a sua e mais ${n - 1}). Para mudar: /chavesauto.`
      : '🔑 Modo automático sem revezamento: as notas saem só na sua chave. Para mudar: /chavesauto.').catch(() => {});
  }
  const r = revezamento.alternar(id);
  await ctx.answerCallbackQuery({ text: r === null ? 'Esse usuário não está mais autorizado ou ficou sem chave.' : (r ? 'Chave na roda.' : 'Chave fora da roda.') });
  const p = revezamento.painel();
  return ctx.editMessageText(p.texto, { reply_markup: tecladoChaves(p) }).catch(() => {});
});

// O que a rotina automática precisa do bot (ver src/auto.js) — usada pela convocação e pelo PDF mandado no grupo.
const cfgAuto = {
  api: bot.api,
  destino: () => (MONITOR_ENSAIO ? ADMIN_USER_ID : GRUPO_CHAT_ID),
  perfil: () => getPerfil(ADMIN_USER_ID),
  chaves: () => revezamento.chaves(),   // /chavesauto: mais de uma = cada nota numa chave
  itensDaSessao: async id => (await itensDaPauta(id)).itens.map(it => `${it.sigla} ${it.numero}/${it.ano}`),
  executar: rotinaPautaDaSessao,
  arquivo: (buf, nome) => new InputFile(buf, nome),
  travar: () => { if (_workerOcupado) return false; _workerOcupado = true; return true; },
  destravar: () => { _workerOcupado = false; },
};

// ---------- Corrigir uma mensagem publicada no grupo (autorizados, no privado) ----------
// Liberado a TODOS os usuários autorizados (lista do /usuarios) — são os
// responsáveis por ajustar mensagens no grupo. No privado do bot.
// /revisar_msg               → lista as últimas 5 mensagens do grupo (numeradas)
// /revisar_msg <n>           → mostra o texto inteiro da nº <n> (p/ copiar e editar)
// /revisar_msg <n> <texto>   → substitui a nº <n> no grupo pelo texto informado
// (Telegram não aceita hífen em comando — por isso "_msg", não "-msg".)
bot.command('revisar_msg', async ctx => {
  if (!isAutorizado(ctx.from.id)) return;
  if (!ehPrivado(ctx)) {
    bot.api.sendMessage(ctx.from.id, 'Use o /revisar_msg aqui no meu privado.').catch(() => {});
    return;
  }
  const lista = listarMsgsGrupo();
  if (!lista.length) return ctx.reply('Ainda não há mensagens do monitor registradas para revisar.');

  const arg = String(ctx.match || '').trim();
  if (!arg) {
    const linhas = lista.map(m => {
      const hora = new Date(m.ts).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
      const prev = m.texto.replace(/\s+/g, ' ').slice(0, 70);
      return `${m.n}. (${hora}) ${prev}${m.texto.length > 70 ? '…' : ''}`;
    });
    return ctx.reply(
      'Últimas mensagens no grupo (mais recente primeiro):\n\n' + linhas.join('\n') +
      '\n\nVer o texto inteiro: /revisar_msg <n>\nCorrigir: /revisar_msg <n> <texto novo>');
  }

  const m = arg.match(/^(\d+)(?:\s+([\s\S]+))?$/);
  if (!m) return ctx.reply('Uso: /revisar_msg (lista) · /revisar_msg <n> (mostra) · /revisar_msg <n> <texto novo> (corrige).');
  const n = Number(m[1]);
  const novo = (m[2] || '').trim();
  const alvo = lista.find(x => x.n === n);
  if (!alvo) return ctx.reply(`Só tenho as últimas ${lista.length} mensagens (1 a ${lista.length}).`);

  if (!novo) {
    return ctx.reply(`Texto atual da mensagem ${n}:\n\n${alvo.texto}\n\nEnvie: /revisar_msg ${n} <texto corrigido>`);
  }
  const r = await revisarMsgGrupo(n, novo);
  if (!r.ok) return ctx.reply(`Não consegui corrigir a mensagem ${n}: ${r.erro}`);
  // Governança: como vários responsáveis podem editar, o admin fica sabendo
  // quem mexeu (antes/depois), salvo quando é o próprio admin.
  if (ADMIN_USER_ID && String(ctx.from.id) !== ADMIN_USER_ID) {
    const quem = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || ctx.from.username || `ID ${ctx.from.id}`;
    bot.api.sendMessage(ADMIN_USER_ID,
      `✏️ ${quem} corrigiu uma mensagem no grupo.\n\nAntes:\n${r.anterior}\n\nDepois:\n${novo}`).catch(() => {});
  }
  return ctx.reply(`✅ Mensagem ${n} corrigida no grupo.`);
});

// ---------- Votação: placar da bancada como IMAGEM ----------
function hojeBrasiliaISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

async function cmdVotacao(ctx, texto) {
  // Data opcional: "/votacao 02/07/2026" (padrão: hoje)
  const m = String(texto || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const dataISO = m ? `${m[3]}-${m[2]}-${m[1]}` : hojeBrasiliaISO();
  const dataBR  = dataISO.split('-').reverse().join('/');

  await ctx.replyWithChatAction('typing');

  // HOJE: usa o painel AO VIVO (mesma fonte do monitor) — Dados Abertos tem
  // ~5min de atraso e esconde votos até o encerramento. Só cai para Dados
  // Abertos se não houver sessão com painel disponível (ex.: sessão já saiu
  // do portal). Datas passadas usam Dados Abertos (dado final, sem atraso).
  if (dataISO === hojeBrasiliaISO()) {
    try {
      const sessao = await descobrirSessaoPortal(dataISO);
      if (sessao) {
        const kb = new InlineKeyboard();
        for (const it of sessao.itens.slice(0, 50)) {
          const rot = identificarItem(it.rotulo).texto.replace(/\*/g, '').slice(0, 60);
          kb.text(rot || `Item ${it.id}`, `votp:${sessao.reuniaoId}:${it.id}`).row();
        }
        return ctx.reply(
          `🗳 Votações nominais do Plenário em ${dataBR} — *painel ao vivo* (${sessao.itens.length}):\n` +
          'Escolha uma para gerar a imagem do placar. Se a votação ainda estiver em curso, ' +
          'os votos individuais aparecem só após o encerramento.',
          { reply_markup: kb, parse_mode: 'Markdown' });
      }
    } catch (e) {
      console.warn('/votacao painel ao vivo indisponível, usando Dados Abertos:', e.message);
    }
  }

  try {
    const lista = await listarVotacoesDia(dataISO);
    if (!lista.length) {
      return ctx.reply(`Nenhuma votação nominal do Plenário em ${dataBR}.` +
        (m ? '' : ' Para outra data: /votacao dd/mm/aaaa'));
    }
    const MAX_BOTOES = 50;   // Telegram aceita até 100; 50 cobre qualquer sessão real
    const kb = new InlineKeyboard();
    for (const v of lista.slice(0, MAX_BOTOES)) {
      // A DESCRIÇÃO distingue votações da mesma matéria (substitutivo, DVS,
      // emenda…) — a proposição sozinha geraria botões idênticos. O placar
      // embutido na descrição ("Sim: 293; Não: …") é cortado do rótulo.
      const desc = v.descricao.split(/Sim:\s*\d/i)[0].replace(/[\s,;:—-]+$/, '').trim();
      const rotulo = `${v.hora ? v.hora + ' — ' : ''}${v.proposicao ? v.proposicao + ' · ' : ''}${desc}`
        .replace(/\s+/g, ' ').slice(0, 60);
      kb.text(rotulo || `Votação ${v.id}`, `vot:${v.id}`).row();
    }
    return ctx.reply(
      `🗳 Votações nominais do Plenário em ${dataBR} (${lista.length}):\n` +
      'Escolha uma para gerar a imagem do placar da bancada:' +
      (lista.length > MAX_BOTOES ? `\n⚠️ Mostrando as ${MAX_BOTOES} primeiras de ${lista.length}.` : ''),
      { reply_markup: kb });
  } catch (e) {
    console.error('/votacao falhou:', e);
    return ctx.reply(`Erro ao buscar votações: ${e.message}`);
  }
}
bot.command('votacao', ctx => cmdVotacao(ctx, ctx.match));

// /quorum — presença ao vivo pelo painel público (cosev/ws-plenário)
bot.command('quorum', async ctx => {
  await ctx.replyWithChatAction('typing');
  try {
    const st = await statusPlenario();
    if (!st) return ctx.reply('Não consegui ler o painel de presença agora — tente de novo em instantes.');
    if (!st.presentes) return ctx.reply('O Painel não registra deputados presentes no momento (sem sessão aberta ou presença ainda não iniciada).');
    const fase = st.oddEncerrada ? ' · Ordem do Dia encerrada'
      : st.oddIniciada ? ' · Ordem do Dia em andamento' : '';
    return ctx.reply(`👥 O Painel registra *${st.presentes}* deputado(s) presente(s)${fase}.`, { parse_mode: 'Markdown' });
  } catch (e) {
    console.error('/quorum falhou:', e);
    return ctx.reply('Não consegui ler o painel de presença agora.');
  }
});

// ---------- /oradores [dd/mm/aaaa] [filtro] — quem falou/aguarda na sessão ----------
// Fonte: página pública de oradores inscritos do evento (por lista: Breves,
// Lideranças, Discussão/Encaminhamento por matéria). Sem data = hoje.
// Filtro restringe às listas que casam (ex.: "breves", "liderança", "PL 2581/2026").
async function cmdOradores(ctx, texto) {
  const t = String(texto || '').trim();
  const m = t.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const dataISO = m ? `${m[3]}-${m[2]}-${m[1]}` : hojeBrasiliaISO();
  const filtro = (m ? t.replace(m[0], '') : t).trim();
  await ctx.replyWithChatAction('typing');
  try {
    return responderLongo(ctx, await resumoOradoresDaData(dataISO, filtro), null, { md: true });
  } catch (e) {
    console.error('/oradores falhou:', e);
    return ctx.reply(`Erro ao buscar os oradores: ${e.message}`);
  }
}
bot.command('oradores', ctx => cmdOradores(ctx, ctx.match));

// ---------- /faltamvotar — quem do PODE ainda não votou na nominal aberta ----------
// Autorizados, no grupo ou privado. Fonte: painel do app Infoleg (host infoleg),
// só em votação NOMINAL. Admin liga/desliga o acompanhamento automático: /faltamvotar auto on|off.
async function cmdFaltamVotar(ctx) {
  if (!isAutorizado(ctx.from.id)) return;
  const arg = String(ctx.match || '').trim().toLowerCase();
  if (arg.startsWith('auto')) {
    if (String(ctx.from.id) !== ADMIN_USER_ID) return ctx.reply('Só o administrador liga/desliga o acompanhamento automático dos faltantes.');
    const on = /\bon\b|liga/.test(arg), off = /\boff\b|desliga/.test(arg);
    if (on || off) {
      setFaltantesAuto(on);
      return ctx.reply(on ? 'Acompanhamento automático dos faltantes LIGADO. Em cada votação nominal, desde a abertura, ponho no grupo quem do Podemos ainda não votou e atualizo a mensagem a cada 5 segundos, até a bancada toda votar ou a votação encerrar.'
        : 'Acompanhamento automático dos faltantes DESLIGADO. A lista continua saindo para quem pedir, com /faltamvotar ou perguntando.');
    }
    return ctx.reply(`Acompanhamento automático dos faltantes: ${getFaltantesAuto() ? '🟢 ligado' : '🔴 desligado'}. Ligado, desde a abertura de cada votação nominal o grupo recebe quem do Podemos falta votar, com atualização a cada 5 segundos. Use /faltamvotar auto on|off.`);
  }
  return responderFaltantes(ctx);
}
// Comando e pergunta em texto livre ("quem falta votar?") leem o mesmo painel. Pelo agente, a lista ia para o
// modelo, que reescrevia a resposta e cortava o "(2/27 já votaram)" — a lista de 25 parecia a bancada inteira
// (24/11/2026, PL 1969/2022). Agora o agente só dispara esta ação e o texto é montado pelo programa: o comando
// no formato do /faltamvotar; a pergunta em texto livre no texto pedido ("Até o momento, 19 de 27…").
async function responderFaltantes(ctx, { textoLivre = false } = {}) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await faltamVotar('PODE');
    if (textoLivre) return ctx.reply(formatarFaltantesTexto(r));
    return ctx.reply(formatarFaltantes(r, { sigla: 'PODE' }), { parse_mode: 'Markdown' });
  } catch (e) {
    console.error('/faltamvotar falhou:', e);
    return ctx.reply(`Erro ao consultar o painel de votação: ${e.message}`);
  }
}
bot.command('faltamvotar', cmdFaltamVotar);

// CELULARES DA BANCADA (11/12/2026; ver src/celulares.js): o número sai ao lado do nome na lista de quem falta votar.
// Só o administrador, só no privado — os números ficam no servidor do bot, nunca no Firebase.
function soAdminNoPrivado(ctx) {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return 'Só o administrador cadastra os celulares da bancada.';
  if (ctx.chat.type !== 'private') return 'Os celulares da bancada são cadastrados só no privado: me chame no chat direto.';
  return '';
}
bot.command('celulares', async ctx => {
  const bloqueio = soAdminNoPrivado(ctx);
  if (bloqueio) return ctx.reply(bloqueio);
  const texto = String(ctx.match || '').trim();
  if (!texto) {
    const todos = Object.values(CELULARES.listarCelulares()).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const bancada = await CELULARES.bancadaPodemos();
    const sem = bancada ? bancada.filter(d => !CELULARES.celularDe(d.nome)).map(d => `${d.nome} (${d.uf})`) : [];
    return responderLongo(ctx,
      `📇 Celulares da bancada: ${todos.length} cadastrado(s).\n\n` +
      (todos.length ? todos.map(c => `• ${c.nome} – ${CELULARES.numeroClicavel(c.numero)}`).join('\n') + '\n\n' : '') +
      (sem.length ? `Sem celular (${sem.length}): ${sem.join(', ')}.\n\n` : '') +
      'Para cadastrar, mande /celulares seguido da lista, uma linha por deputado:\n' +
      '/celulares\nMarreca Filho – (98) 98765-4321\nTiago Dimas – 63 99876-5432\n\n' +
      'Para um só: /celular Nome número · para apagar: /celular Nome apagar');
  }
  const { itens, invalidas } = CELULARES.lerLista(texto);
  if (!itens.length) return ctx.reply('Não reconheci nenhuma linha no formato "Nome – número". Exemplo:\n/celulares\nMarreca Filho – (98) 98765-4321');
  const bancada = await CELULARES.bancadaPodemos();
  const { aceitos, desconhecidos } = CELULARES.conferirComBancada(itens, bancada);
  if (aceitos.length) CELULARES.salvarCelulares(aceitos, nomeDe(ctx));
  const L = [`✅ ${aceitos.length} celular(es) gravado(s).`];
  if (!bancada) L.push('⚠️ A Câmara não respondeu: os nomes foram gravados como vieram, sem conferir com a bancada. Eles precisam ser iguais aos do painel de votação.');
  if (desconhecidos.length) L.push(`❓ Não achei na bancada do Podemos (confira a grafia do nome parlamentar): ${desconhecidos.map(d => d.nome).join(', ')}.`);
  if (invalidas.length) L.push(`⚠️ Linhas que não entendi (nome ou número): ${invalidas.join(' | ')}.`);
  L.push('Veja a lista com /celulares.');
  return ctx.reply(L.join('\n\n'));
});
// Grupo das comissões (16/12/2026): o mapa da véspera e o acompanhamento das votações (src/vigia-comissoes.js).
bot.command('grupocomissoes', async ctx => {
  if (String(ctx.from?.id) !== String(ADMIN_USER_ID)) return ctx.reply('Só o administrador define o grupo das comissões.');
  const atual = VIGIA_COMISSOES.grupoComissoes(DADOS_DIR);
  if (ctx.chat.type === 'private') {
    return ctx.reply(atual
      ? `O grupo das comissões está definido (ID ${atual}). Para trocar, mande /grupocomissoes no grupo novo; para desligar, /grupocomissoes sair no grupo.`
      : 'Nenhum grupo das comissões definido. Adicione o bot ao grupo e mande /grupocomissoes lá dentro.');
  }
  if (/^sair$/i.test(String(ctx.match || '').trim())) {
    if (String(atual) === String(ctx.chat.id)) VIGIA_COMISSOES.definirGrupo(DADOS_DIR, null);
    return ctx.reply('Este grupo deixa de receber o mapa e o acompanhamento das comissões.');
  }
  VIGIA_COMISSOES.definirGrupo(DADOS_DIR, ctx.chat.id);
  return ctx.reply('✅ Este grupo passa a receber o mapa das reuniões deliberativas das comissões (segunda, terça e quarta, às 14h, com os projetos do Podemos do dia seguinte) e o acompanhamento das votações (terça, quarta e quinta, a partir das 8h).'
    + (atual && String(atual) !== String(ctx.chat.id) ? ' O grupo anterior deixa de receber.' : ''));
});

bot.command('celular', async ctx => {
  const bloqueio = soAdminNoPrivado(ctx);
  if (bloqueio) return ctx.reply(bloqueio);
  const texto = String(ctx.match || '').trim();
  const apagar = /^(.*?)\s+(apagar|remover)$/i.exec(texto);
  if (apagar) {
    return ctx.reply(CELULARES.removerCelular(apagar[1]) ? `Celular de ${apagar[1]} apagado.` : `Não havia celular cadastrado para ${apagar[1]}.`);
  }
  const { itens } = CELULARES.lerLista(texto);
  if (itens.length !== 1) return ctx.reply('Uso: /celular Nome número — ex.: /celular Tiago Dimas 63 99876-5432 · para apagar: /celular Tiago Dimas apagar');
  const { aceitos, desconhecidos } = CELULARES.conferirComBancada(itens, await CELULARES.bancadaPodemos());
  if (desconhecidos.length) return ctx.reply(`Não achei "${desconhecidos[0].nome}" na bancada do Podemos. Use o nome parlamentar, como aparece no painel de votação.`);
  CELULARES.salvarCelulares(aceitos, nomeDe(ctx));
  return ctx.reply(`✅ ${aceitos[0].nome} – ${CELULARES.numeroClicavel(aceitos[0].numero)}`);
});

// Resposta regimental: a NORMA (artigos do RICD). Até 30/11/2026 vinha seguida dos precedentes
// (questões de ordem sobre o tema); as buscas de questões de ordem e de recursos (proposições REC)
// foram retiradas do bot, por falta de uso.
async function respostaRegimental(consulta, { limite = 3, perfil = null } = {}) {
  // Com chave de IA, a seleção é SEMÂNTICA (índice do RICD → artigos); sem
  // chave, ou se a IA falhar, cai na busca lexical (BM25).
  const reg = perfil?.apiKey
    ? await consultarRegimentoIA({ consulta, perfil, limite })
    : await consultarRegimento(consulta, { limite });
  return formatarRegimento(reg);
}

// ---------- /regimento <artigo ou dúvida> — texto vigente do RICD ----------
// Devolve os artigos LITERAIS (regimento é matéria de precisão; o bot mostra a
// fonte, não parafraseia).
async function cmdRegimento(ctx, texto) {
  const consulta = String(texto || '').trim();
  if (!consulta) {
    return ctx.reply('Uso: /regimento <artigo ou dúvida>\n\nEx.: /regimento 95 · /regimento verificação de votação · /regimento quantas assinaturas para CPI');
  }
  await ctx.replyWithChatAction('typing');
  try {
    return responderLongo(ctx, await respostaRegimental(consulta, { perfil: getPerfil(ctx.from.id) }), null, { md: true });
  } catch (e) {
    console.error('/regimento falhou:', e);
    return ctx.reply(`Erro ao consultar o Regimento: ${e.message}`);
  }
}
bot.command(['regimento', 'ri'], ctx => cmdRegimento(ctx, ctx.match));

// ---------- /update — baixa o main do GitHub, valida e reinicia (só ADMIN) ----------
// Requer GH_TOKEN (fine-grained, read-only) no .env e o bot rodando sob o
// iniciar-bot.bat (loop): o /update valida e encerra; o loop sobe o código novo.
bot.command('update', async ctx => {
  if (String(ctx.from.id) !== ADMIN_USER_ID) return;
  const arg = String(ctx.match || '').trim().toLowerCase();
  if (arg === 'status') {
    try {
      const s = await statusUpdate();
      const loc = s.local ? `${s.local.sha.slice(0, 7)} — ${(s.local.msg || '').slice(0, 50)}` : 'desconhecida (nunca atualizado pelo /update)';
      return ctx.reply(`📦 Versão local: ${loc}\n📥 main: ${s.main.sha.slice(0, 7)} — ${(s.main.msg || '').slice(0, 50)}\n${s.atualizado ? '✅ já está na última.' : '⬆️ há atualização disponível — mande /update.'}`);
    } catch (e) { return ctx.reply(`Não consegui checar: ${e.message}`); }
  }
  await ctx.reply('📥 Baixando o main e validando (node --check)…');
  let r;
  try { r = await aplicarUpdate(); }
  catch (e) { return ctx.reply(`❌ Update falhou: ${e.message}. Continuo na versão atual (nada foi trocado).`); }
  if (!r.ok) return ctx.reply(`⚠️ Update abortado: ${r.erro}.\nNada foi trocado — o bot segue na versão atual.`);
  // Já está nessa sha — não reinicia de novo. Isto é o que quebra o loop se
  // esta mensagem /update for uma REENTREGA do Telegram (a mesma mensagem
  // voltando porque um restart anterior não confirmou o offset a tempo): sem
  // este corte, cada reentrega reiniciaria o bot outra vez, indefinidamente.
  if (r.jaAtualizado) return ctx.reply(`✅ Já está na última versão (*${r.sha.slice(0, 7)}*) — nada a fazer.`, { parse_mode: 'Markdown' });
  await ctx.reply(
    `✅ Atualizado para *${r.sha.slice(0, 7)}* — ${(r.msg || '').slice(0, 60)}\n${r.arquivos.length} arquivo(s) do bot gravado(s).` +
    (r.extensao?.ausente ? `\n🧩 Extensão não encontrada em ${r.extensao.dir} (sem manifest.json) — só o bot foi atualizado.`
      : `\n🧩 Extensão: ${r.extensao?.gravados?.length || 0} arquivo(s) atualizado(s).`) +
    (r.pkgMudou ? '\n\n⚠️ O *package.json* mudou — rode `npm install` na pasta do bot (o restart sozinho não instala dependências).' : '') +
    '\n\n🔄 Reiniciando…', { parse_mode: 'Markdown' });
  console.log(`[update] aplicado (${r.sha.slice(0, 7)}) — parando o polling antes de reiniciar.`);
  // bot.stop() — NUNCA process.exit() direto aqui. O offset do long-polling só
  // é confirmado ao Telegram na PRÓXIMA chamada de getUpdates; matar o
  // processo antes dela deixa a própria mensagem /update "não confirmada", e
  // ela volta no próximo boot — o bot reprocessa o /update, reinicia nele de
  // novo, para sempre, sem nunca sobrar tempo pra atender o que vier depois
  // dele na fila (foi exatamente o loop visto em 23/09: /update repetindo a
  // cada restart, /ajuda e /config mudos atrás dele). bot.stop() é o jeito
  // documentado do grammY de encerrar o polling confirmando esse offset antes.
  // O timeout de 5s é só rede de segurança — não deve travar o restart se
  // bot.stop() nunca resolver.
  try { await Promise.race([bot.stop(), new Promise(res => setTimeout(res, 5000))]); }
  catch (e) { console.warn('[update] bot.stop() falhou:', e.message); }
  process.exit(0);
});

bot.callbackQuery(/^vot:(.+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  await ctx.replyWithChatAction('upload_photo');
  try {
    const pl = await placarVotacao(ctx.match[1], 'PODE');
    const png = await imagemVotacao(pl);
    // SÓ a imagem — ela já traz título, placar e bancada (sem legenda escrita).
    return ctx.replyWithPhoto(new InputFile(png, 'votacao.png'));
  } catch (e) {
    console.error('imagem de votação falhou:', e);
    return ctx.reply(`Erro ao gerar a imagem: ${e.message}`);
  }
});

// Placar via PAINEL AO VIVO (votp:{reuniao}:{item}) — fonte do monitor, sem o
// atraso de Dados Abertos. Votos individuais só existem após o encerramento.
bot.callbackQuery(/^votp:(\d+):(\d+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  await ctx.replyWithChatAction('upload_photo');
  const [, reuniao, item] = ctx.match;
  try {
    const html = await paginaSessao(reuniao, item);
    const itens = parseItens(html);
    const sel = itens.find(i => i.selecionado) || itens.find(i => i.id === item);
    if (sel && sel.id !== item) {
      return ctx.reply('O painel não abriu esse item específico agora — tente novamente em instantes.');
    }
    const ident = identificarItem(sel ? sel.rotulo : '');
    const placar = await parsePlacarPortal(html, { descricao: ident.texto.replace(/\*/g, '') });
    if (!placar.temVotos) {
      return ctx.reply(
        `⏳ ${ident.texto.replace(/\*/g, '')} — votação ainda em curso.\n` +
        'Os votos individuais só aparecem no painel após o encerramento. Tente de novo em instantes.');
    }
    const png = await imagemVotacao(placar);
    // SÓ a imagem — ela já traz título, placar e bancada (sem legenda escrita).
    return ctx.replyWithPhoto(new InputFile(png, 'votacao.png'));
  } catch (e) {
    console.error('imagem de votação (portal) falhou:', e);
    return ctx.reply(`Erro ao gerar a imagem do painel: ${e.message}`);
  }
});

// ---------- listar itens (usada pelo roteador da fase 4) ----------
// Apelido da matéria — o MESMO da extensão: gerado na análise e salvo em
// /analises_pauta/{chave}/apelido (o monitor já usa essa fonte). Para
// requerimento de urgência sem apelido próprio, tenta o projeto urgenciado.
const _apelidoCache = new Map();   // chave → { apelido, ts }
const APELIDO_TTL = 10 * 60e3;
async function apelidoDe(chave) {
  const c = _apelidoCache.get(chave);
  if (c && Date.now() - c.ts < APELIDO_TTL) return c.apelido;
  let apelido = '';
  try {
    const a = await carregarAnaliseMaisRecente(chave);
    apelido = String(a?.apelido || '').trim();
  } catch (_) {}
  _apelidoCache.set(chave, { apelido, ts: Date.now() });
  return apelido;
}

async function linhasItensPauta(pauta) {
  const itens = pauta.itens || [];
  const apelidos = await Promise.all(itens.map(async it => {
    const chave = it.chave || `${it.sigla}-${it.numero}-${it.ano}`;
    let ap = await apelidoDe(chave);
    if (!ap && it.projetoUrgenciado?.sigla) {
      const pu = it.projetoUrgenciado;
      ap = await apelidoDe(`${pu.sigla}-${pu.numero}-${pu.ano}`);
      if (ap) ap = `Urgência: ${ap}`;
    }
    return ap;
  }));
  return itens.map((it, i) =>
    `${it.ordem}. ${it.sigla} ${it.numero}/${it.ano}${it.temUrgencia ? ' ⚡' : ''} — ` +
    `${apelidos[i] || (it.ementa || '').replace(/\s+/g, ' ').slice(0, 90)}`).join('\n');
}

async function cmdListarItens(ctx) {
  await ctx.replyWithChatAction('typing');
  const pauta = await pautaDoUsuario(ctx.from.id);
  if (!pauta) return ctx.reply('Nenhuma pauta importada no SisPode ainda. Use /importar.');
  return responderLongo(ctx,
    `📋 ${rotuloPauta(pauta)}${pauta.uploadedBy ? ` por ${pauta.uploadedBy}` : ''}\n` +
    `ℹ️ Para trocar de pauta (ou buscar on-line), use /trocarpauta.\n\n${await linhasItensPauta(pauta)}`);
}
// /listar existia só via linguagem natural; registra o comando com barra
// (funciona no privado E no grupo) + aliases comuns.
bot.command(['listar', 'lista', 'itens'], cmdListarItens);

// Fixa a pauta escolhida (botões do /trocarpauta) como ATIVA do usuário e mostra os itens.
bot.callbackQuery(/^pusar:([a-f0-9]+)$/, async ctx => {
  await ctx.answerCallbackQuery();
  const esc = pautaEscolha.get(ctx.match[1]);
  pautaEscolha.delete(ctx.match[1]);
  if (!esc || Date.now() - esc.ts > IMPORT_TTL) {
    return ctx.reply('Escolha expirada — use /trocarpauta de novo.');
  }
  const pauta = await pautaPorId(esc.id);
  if (!pauta) return ctx.reply('Não encontrei essa pauta no SisPode (pode ter sido removida).');
  definirPautaAtiva(ctx.from.id, esc.id);
  limparConversa(ctx.from.id);   // a conversa anterior podia estar noutra pauta
  limparMemoria(ctx.from.id);    // idem para a memória do assistente
  return responderLongo(ctx,
    `✅ Agora você está usando: ${rotuloPauta(pauta)}.\n` +
    `Vale para /pauta (PDF), /listar, /perguntar e /analisar.\n\n${await linhasItensPauta(pauta)}`);
});

// ---------- /ordemdodia — importa a Ordem do Dia (pauta diária) da sessão ----------
// O monitor faz isso sozinho ao detectar a sessão; este comando é o atalho
// sob demanda (e útil para testar fora de sessão ao vivo).
async function cmdOrdemDoDia(ctx) {
  await ctx.replyWithChatAction('typing');
  try {
    const r = await importarOrdemDoDiaDeHoje(hojeBrasiliaISO(), `telegram:${ctx.from.id}`);
    if (r.semSessao) return ctx.reply('Não há sessão deliberativa do Plenário hoje — sem Ordem do Dia publicada.');
    if (r.vazio)     return ctx.reply('A sessão de hoje ainda não tem itens na Ordem do Dia.');
    const p = r.doc;
    return ctx.reply(
      `📋 Ordem do Dia de hoje importada — ${(p.itens || []).length} itens` +
      (p.fonte === 'portal' ? ' (lidos da página da sessão no portal: a API da Câmara está fora)' : '') + '. ' +
      'Agora é a pauta de referência do dia: use /pauta (PDF), /listar, /perguntar ou /analisar.');
  } catch (e) {
    console.error('/ordemdodia falhou:', e);
    return ctx.reply(`Erro ao importar a Ordem do Dia: ${e.message}`);
  }
}
bot.command('ordemdodia', cmdOrdemDoDia);

// ---------- Pauta de COMISSÕES da Câmara (API de Dados Abertos, verbatim) ----------
async function cmdPautaComissao(ctx, args) {
  await ctx.replyWithChatAction('typing');
  try {
    let comissoes = Array.isArray(args.comissoes) ? args.comissoes
      : (args.comissoes ? [args.comissoes] : []);
    if (!comissoes.length && args.texto) comissoes = [args.texto];   // fallback: texto cru
    const texto = await consultarPauta(comissoes, args.data || args.texto || 'hoje',
      { partido: args.partido || null, deputado: args.deputado || null });
    return responderLongo(ctx, texto);
  } catch (e) {
    console.error('pauta comissão falhou:', e);
    return ctx.reply(`Erro ao consultar a comissão: ${e.message}`);
  }
}
bot.command('comissao', ctx => {
  const t = (ctx.match || '').trim();
  if (!t) return ctx.reply('Uso: /comissao <comissão> [data] — ex.: /comissao CCJ hoje · /comissao Saúde 09/07\n(a mesma frase serve para nome e data; para filtrar por partido, use linguagem natural: "tem projeto do Podemos na CCJ hoje?")');
  // O mesmo texto alimenta nome (resolverComissao) e data (parseData) — cada um extrai o que precisa.
  return cmdPautaComissao(ctx, { comissoes: [t], data: t });
});

async function cmdComissoesReuniao(ctx, args) {
  await ctx.replyWithChatAction('typing');
  try { return responderLongo(ctx, await listarReunioesDeliberativas(args.data || 'hoje')); }
  catch (e) { console.error('listar reuniões falhou:', e); return ctx.reply(`Erro ao listar reuniões: ${e.message}`); }
}
bot.command('comissoeshoje', ctx => cmdComissoesReuniao(ctx, { data: (ctx.match || '').trim() || 'hoje' }));

async function cmdVarrerComissoes(ctx, args) {
  await ctx.reply('🔎 Varrendo as comissões com reunião deliberativa. Com a API da Câmara fora, vou pelo portal, que limita os pedidos — pode levar alguns minutos; mando o resultado completo numa mensagem só. Enquanto isso, pode usar os outros comandos.');
  try {
    // Sem partido/deputado explícito, procura o Podemos (é o bot da bancada).
    const partido = args.partido || (args.deputado ? null : 'Podemos');
    return responderLongo(ctx, await varrerComissoesPartido(args.data || 'hoje',
      { partido, deputado: args.deputado || null }));
  } catch (e) { console.error('varredura comissões falhou:', e); return ctx.reply(`Erro na varredura: ${e.message}`); }
}
bot.command('varrercomissoes', ctx => cmdVarrerComissoes(ctx, { data: (ctx.match || '').trim() || 'hoje' }));

// ---------- /resumo [dd/mm/aaaa] — resumo da sessão sob demanda ----------
// Mesma mensagem do botão "Resultado da Sessão" do painel (via worker).
// O monitor manda sozinho no fim da sessão; este comando cobre recuperação
// (resumo perdido) e consulta de dias anteriores.
async function cmdResumo(ctx, texto) {
  if (_workerOcupado) return ctx.reply('Já há uma geração em andamento no worker — aguarde terminar.');
  const m = String(texto || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const dataISO = m ? `${m[3]}-${m[2]}-${m[1]}` : hojeBrasiliaISO();
  const dataBR  = dataISO.split('-').reverse().join('/');
  _workerOcupado = true;   // antes de qualquer await (ver a trava em ana:ok)
  try {
    await ctx.replyWithChatAction('typing');
    const pauta = await pautaDoUsuario(ctx.from.id).catch(() => null);
    const r = await resumoSessao({ pautaId: pauta?.id || null, dataISO });
    if (r.vazio) {
      return ctx.reply(`A Câmara não registrou matérias apreciadas em ${dataBR} (ou os dados ainda não foram publicados).`);
    }
    return responderLongo(ctx, r.texto);
  } catch (e) {
    console.error('/resumo falhou:', e);
    return ctx.reply(`Erro ao gerar o resumo: ${e.message}`);
  } finally {
    _workerOcupado = false;
  }
}
bot.command('resumo', ctx => cmdResumo(ctx, ctx.match));

// ---------- /colegio <proposição> — ficha avulsa no formato da Reunião de Líderes ----------
// Complementar à extensão: serve ao analista que, durante a reunião, precisa
// de algo que NÃO entrou na lista. Recebe SÓ a referência, nunca o PDF.
// Duas etapas: os fatos saem na hora (regra fixa, sem chave); o resumo por IA
// vem em seguida, na chave do usuário, com o inteiro teor anexado.
async function cmdMateria(ctx, texto) {
  if (!String(texto || '').trim()) {
    return ctx.reply('Uso: /colegio PL 1234/2026 — ficha da proposição no formato do resumo da Reunião de Líderes.');
  }
  await ctx.replyWithChatAction('typing');
  let ficha;
  try {
    ficha = await montarFicha(texto);
  } catch (e) {
    return ctx.reply(`Não consegui montar a ficha: ${e.message}`);
  }
  await responderLongo(ctx, formatarFatos(ficha), null, { md: true });

  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) {
    return ctx.reply('Para receber também o objetivo, a justificativa e o "o que mudou" (gerados por IA com o inteiro teor), configure sua chave no privado: /config.');
  }
  const aguarde = await ctx.reply('🧠 Lendo o inteiro teor e gerando o resumo na sua chave — leva até um minuto…');
  try {
    const resumo = await resumirFicha(ficha, perfil);
    // editMessageText estoura em 4096; acima disso apaga o aviso e manda partido.
    if (resumo.length <= 4000) {
      // Mesmo pacto do responderLongo: tenta Markdown e, se algum caractere do
      // texto gerado quebrar o parse, reedita sem formatação.
      try { await ctx.api.editMessageText(aguarde.chat.id, aguarde.message_id, resumo, { parse_mode: 'Markdown' }); }
      catch (_) { await ctx.api.editMessageText(aguarde.chat.id, aguarde.message_id, resumo); }
    } else {
      await ctx.api.deleteMessage(aguarde.chat.id, aguarde.message_id).catch(() => {});
      await responderLongo(ctx, resumo, null, { md: true });
    }
  } catch (e) {
    console.error('/colegio resumo falhou:', e);
    await ctx.api.editMessageText(aguarde.chat.id, aguarde.message_id,
      `A ficha factual acima vale; só o resumo por IA falhou: ${e.message}`).catch(() => {});
  }
}
bot.command('colegio', ctx => cmdMateria(ctx, ctx.match));

// ---------- /ata — modo de anotação da Reunião de Líderes ----------
// Com a ata aberta, TODO texto solto do analista no privado vira anotação (em
// vez de ir para o agente de linguagem natural) — durante a reunião é isso que
// ele quer 95% do tempo. Escape para perguntar algo ao bot sem fechar a ata:
// começar a mensagem com "?" (ou usar um comando, que sempre tem prioridade).
const PREFIXO_PERGUNTA = '?';

function tecladoAta(ata) {
  const kb = new InlineKeyboard();
  if (ata.notas.length) kb.text('📄 Ver anotações', 'ata:ver').text('✅ Gerar mensagem', 'ata:fim').row();
  return kb.text('🗑 Descartar', 'ata:descartar');
}

function cabecalhoAta(ata) {
  return `📝 Ata da reunião de ${diaBRAta(ata.iniciadaEm)}, aberta às ${horaBRAta(ata.iniciadaEm)} — ` +
         `${ata.notas.length} anotação(ões).`;
}

async function cmdAta(ctx, arg) {
  if (!ehPrivado(ctx)) return ctx.reply('A ata é pessoal — use /ata no meu privado.');
  const sub = String(arg || '').trim();
  const m = sub.match(/^(ver|listar|lista|fim|fecha|fechar|encerrar|gerar|descartar|cancelar|apagar|apaga|ajuda|ultima|última)\b\s*(.*)$/i);
  const acao = m ? m[1].toLowerCase().replace(/^(fecha|encerrar)$/, 'fechar').replace(/^(apaga)$/, 'apagar').replace(/^lista$/, 'listar') : '';

  if (/^(ajuda)$/.test(acao)) return ctx.reply(AJUDA_ATA);

  if (/^(ultima|última)$/.test(acao)) {
    const u = ultimaAtaFechada(ctx.from.id);
    if (!u?.mensagem) return ctx.reply('Não encontrei nenhuma ata fechada com mensagem gerada.');
    await ctx.reply(`Mensagem da ata de ${diaBRAta(u.iniciadaEm)}:`);
    return responderLongo(ctx, u.mensagem);
  }

  const aberta = ataAberta(ctx.from.id);

  if (/^(ver|listar)$/.test(acao)) {
    if (!aberta) return ctx.reply('Não há ata aberta. Abra com /ata.');
    return responderLongo(ctx, `${cabecalhoAta(aberta)}\n\n${listarNotas(aberta)}`, tecladoAta(aberta));
  }
  if (acao === 'apagar') {
    if (!aberta) return ctx.reply('Não há ata aberta.');
    const fora = apagarNota(ctx.from.id, m[2]);
    return ctx.reply(fora ? `Apaguei: "${fora}"` : 'Número inválido — veja os números em /ata ver.');
  }
  if (/^(descartar|cancelar)$/.test(acao)) return descartarComConfirmacao(ctx);
  if (/^(fim|fechar|gerar)$/.test(acao)) return gerarMensagemDaAta(ctx);

  // "/ata pauta focada no agro" e "/anotar <texto>": o que sobra e não é
  // subcomando conhecido é ANOTAÇÃO — perder o texto porque o analista digitou
  // a barra por hábito seria o pior desfecho aqui.
  if (sub && !acao) {
    if (!aberta) abrirAta(ctx.from.id);
    return tratarAnotacao(ctx, sub);
  }

  // Sem subcomando: abre (ou mostra a que já está aberta).
  const { ata, jaEstava } = abrirAta(ctx.from.id);
  if (jaEstava) return ctx.reply(`${cabecalhoAta(ata)}\n\nContinue anotando — é só escrever.`, { reply_markup: tecladoAta(ata) });
  return ctx.reply(
    '📝 Ata aberta. A partir de agora, tudo o que você me escrever aqui vira anotação da reunião — ' +
    'pode mandar por texto ou por áudio, uma ideia por mensagem.\n\n' +
    'Ao final, toque em "Gerar mensagem" (ou /ata fim) e eu devolvo o texto pronto para o WhatsApp.\n\n' +
    `Para me perguntar algo sem fechar a ata, comece a mensagem com "${PREFIXO_PERGUNTA}" — ` +
    'os comandos (/colegio, /pauta…) continuam funcionando normalmente.',
    { reply_markup: tecladoAta(ata) });
}

const AJUDA_ATA =
  '📝 /ata — anotações da Reunião de Líderes\n\n' +
  '/ata — abre a ata (ou mostra a que está aberta)\n' +
  'depois é só escrever/ditar: cada mensagem vira uma anotação\n' +
  '/ata ver — lista as anotações numeradas\n' +
  '/ata apagar 3 — apaga a anotação 3\n' +
  '/ata fim — gera a mensagem para o WhatsApp (na sua chave de IA)\n' +
  '/ata descartar — joga a ata fora\n' +
  '/ata ultima — reenvia a mensagem da última ata fechada\n\n' +
  `Durante a ata, mensagens começadas com "${PREFIXO_PERGUNTA}" vão para a IA em vez da ata.`;

function descartarComConfirmacao(ctx) {
  const aberta = ataAberta(ctx.from.id);
  if (!aberta) return ctx.reply('Não há ata aberta.');
  if (!aberta.notas.length) { descartarAta(ctx.from.id); return ctx.reply('Ata fechada (estava vazia).'); }
  return ctx.reply(`Descartar a ata com ${aberta.notas.length} anotação(ões)? Isso não tem volta.`,
    { reply_markup: new InlineKeyboard().text('🗑 Sim, descartar', 'ata:descartar:ok').text('Não', 'ata:nao') });
}

async function gerarMensagemDaAta(ctx) {
  const ata = ataAberta(ctx.from.id);
  if (!ata) return ctx.reply('Não há ata aberta. Abra com /ata.');
  if (!ata.notas.length) return ctx.reply('A ata está sem anotações — não tenho o que resumir.');

  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) {
    return ctx.reply('Para gerar a mensagem preciso da sua chave de IA (a redação roda na sua conta). Configure com /config — as anotações ficam guardadas até lá.');
  }

  const aguarde = await ctx.reply(`🧠 Organizando ${ata.notas.length} anotações na mensagem da bancada…`);
  let r;
  try {
    r = await gerarMensagem({ perfil, ata });
  } catch (e) {
    console.error('/ata fim falhou:', e);
    return ctx.api.editMessageText(aguarde.chat.id, aguarde.message_id,
      `Não consegui gerar a mensagem: ${e.message}\n\nAs anotações continuam salvas — tente /ata fim de novo.`).catch(() => {});
  }
  await ctx.api.deleteMessage(aguarde.chat.id, aguarde.message_id).catch(() => {});

  // A mensagem vai SOZINHA, sem formatação, para o analista copiar inteira e
  // colar no WhatsApp. Conferências e descartes vão depois, em outra mensagem.
  await responderLongo(ctx, r.mensagem);

  const rodape = [];
  if (r.avisos.length) rodape.push('⚠️ Confira antes de enviar:\n' + r.avisos.map(a => `• ${a}`).join('\n'));
  if (r.descartado.length) rodape.push('Anotações que ficaram de fora:\n' + r.descartado.map(d => `• ${d}`).join('\n'));
  rodape.push('A ata foi fechada. Se quiser o texto de novo: /ata ultima.');
  fecharAta(ctx.from.id, r.mensagem);
  return responderLongo(ctx, rodape.join('\n\n'));
}

bot.command(['ata', 'anotar'], ctx => cmdAta(ctx, ctx.match));

bot.callbackQuery('ata:ver', async ctx => {
  await ctx.answerCallbackQuery();
  const a = ataAberta(ctx.from.id);
  if (!a) return ctx.reply('Não há ata aberta.');
  return responderLongo(ctx, `${cabecalhoAta(a)}\n\n${listarNotas(a)}`, tecladoAta(a));
});
bot.callbackQuery('ata:fim', async ctx => { await ctx.answerCallbackQuery(); return gerarMensagemDaAta(ctx); });
bot.callbackQuery('ata:descartar', async ctx => { await ctx.answerCallbackQuery(); return descartarComConfirmacao(ctx); });
bot.callbackQuery('ata:descartar:ok', async ctx => {
  await ctx.answerCallbackQuery();
  const n = descartarAta(ctx.from.id);
  return ctx.reply(`Ata descartada (${n} anotação(ões)).`);
});
bot.callbackQuery('ata:nao', async ctx => { await ctx.answerCallbackQuery({ text: 'Ata mantida.' }); });

// Confirmação da oferta do monitor (botão "Importar Ordem do Dia").
bot.callbackQuery(/^oddimp:(\d+):(\d{4}-\d{2}-\d{2})$/, async ctx => {
  await ctx.answerCallbackQuery();
  const [, eventoId, dataISO] = ctx.match;
  try {
    const doc = await importarOrdemDoDia({ eventoId, dataISO, uploadedBy: `telegram:${ctx.from.id}` });
    if (!doc) return ctx.editMessageText('A Ordem do Dia dessa sessão ainda não tem itens.').catch(() => {});
    marcarOddImportada(eventoId);
    return ctx.editMessageText(
      `📋 Ordem do Dia importada — ${(doc.itens || []).length} itens` +
      (doc.fonte === 'portal' ? ' (lidos da página da sessão no portal: a API da Câmara está fora)' : '') + '. ' +
      'Agora é a pauta de referência do dia: /pauta (PDF), /listar, /perguntar, /analisar.').catch(() => {});
  } catch (e) {
    console.error('oddimp falhou:', e);
    return ctx.reply(`Erro ao importar a Ordem do Dia: ${e.message}`);
  }
});

// ============================================================
//  FASE 4 — linguagem natural (texto livre) e voz
// ============================================================
async function executarDecisao(ctx, decisao) {
  switch (decisao.ferramenta) {
    case 'verificar_pauta': return buscaOnline(ctx);
    case 'escolher_pauta':  return cmdTrocarPauta(ctx);
    case 'importar_pauta':  return prepararImportacao(ctx);   // sempre com botão de confirmação
    case 'ordem_do_dia':    return cmdOrdemDoDia(ctx);
    case 'listar_itens':    return cmdListarItens(ctx);
    case 'ver_nota':           return fluxoNota(ctx, decisao.argumentos.pergunta || '');
    case 'pauta_comissao':     return cmdPautaComissao(ctx, {
      comissoes: decisao.argumentos.comissoes, texto: decisao.argumentos.pergunta,
      data: decisao.argumentos.data, partido: decisao.argumentos.partido, deputado: decisao.argumentos.deputado });
    case 'comissoes_reuniao':  return cmdComissoesReuniao(ctx, { data: decisao.argumentos.data });
    case 'varrer_comissoes':   return cmdVarrerComissoes(ctx, {
      data: decisao.argumentos.data, partido: decisao.argumentos.partido, deputado: decisao.argumentos.deputado });
    case 'perguntar':          return fluxoPerguntar(ctx, decisao.argumentos.pergunta);
    case 'listar_documentos':  return cmdDocumentos(ctx, decisao.argumentos.pergunta || '');
    case 'baixar_documentos':  return cmdBaixar(ctx, decisao.argumentos.pergunta || '');
    case 'votacao':            return cmdVotacao(ctx, decisao.argumentos.pergunta || '');
    case 'resumo':             return cmdResumo(ctx, decisao.argumentos.pergunta || '');
    case 'faltam_votar':       return responderFaltantes(ctx, { textoLivre: true });
    case 'analisar':           return cmdAnalisar(ctx);   // tem confirmação própria (custo de IA)
    case 'nota_avulsa':        return cmdAvulsa(ctx, { entrada: entradaDoTexto(String(decisao.argumentos.pergunta || '')) });   // idem
    case 'zap':                return cmdZap(ctx, String(decisao.argumentos.pergunta || ''));
    case 'digest':             return cmdDigest(ctx);
    case 'exportar':           return cmdExportar(ctx);
    case 'ajuda':              return ctx.reply(TEXTO_AJUDA);
    case 'responder':       return ctx.reply(decisao.argumentos.texto || 'Certo!');
    default:                return ctx.reply(TEXTO_AJUDA);
  }
}

// Ferramentas de CONSULTA do agente que dependem de helpers daqui — cada uma
// recebe argumentos e devolve STRING (vira observação para a IA continuar).
function ferramentasDado(userId, perfil) {
  return {
    listar_itens: async () => {
      const pauta = await pautaDoUsuario(userId);
      if (!pauta) return 'Nenhuma pauta importada no SisPode ainda (a ação importar_pauta ou ordem_do_dia resolve).';
      return `${rotuloPauta(pauta)}\n${await linhasItensPauta(pauta)}`;
    },
    nota_tecnica: async ({ proposicao } = {}) => {
      const r = await mostrarNota({ userId, texto: String(proposicao || '') });
      if (r.erro) return `ERRO: ${r.erro}`;
      return `Nota técnica de ${r.itemLabel}${r.apelido ? ` (${r.apelido})` : ''}, como salva no SisPode:\n${r.nota}`;
    },
    quorum: async () => {
      const st = await statusPlenario();
      if (!st) return 'Painel de presença indisponível no momento.';
      const fase = st.oddEncerrada ? 'Ordem do Dia ENCERRADA' : st.oddIniciada ? 'Ordem do Dia EM ANDAMENTO' : 'Ordem do Dia não iniciada';
      return `Painel ao vivo: ${st.presentes} deputado(s) presente(s) · ${fase}. (Quórum de deliberação: 257.)`;
    },
    pauta_comissao: async ({ comissoes, data, partido, deputado } = {}) => {
      const lista = Array.isArray(comissoes) ? comissoes : (comissoes ? [comissoes] : []);
      if (!lista.length) return 'ERRO: informe a(s) comissão(ões) em "comissoes".';
      return consultarPauta(lista, data || 'hoje', { partido: partido || null, deputado: deputado || null });
    },
    comissoes_reuniao: async ({ data } = {}) => listarReunioesDeliberativas(data || 'hoje'),
    // Varredura como DADO: uma consulta cobre todas as comissões do dia. Sem
    // partido/deputado explícito procura o Podemos — é o bot da bancada, a
    // mesma regra do /varrercomissoes.
    varrer_comissoes: async ({ data, partido, deputado } = {}) =>
      varrerComissoesPartido(data || 'hoje', {
        partido: partido || (deputado ? null : 'Podemos'),
        deputado: deputado || null,
      }),
    // O AGENTE recebe mais artigos que o comando: a busca lexical erra a ordem
    // em pergunta longa, e é ele quem tem leitura semântica para escolher o certo.
    regimento: async ({ consulta } = {}) => respostaRegimental(String(consulta || ''), { limite: 4, perfil }),
    oradores_sessao: async ({ data, filtro } = {}) => {
      const m = String(data || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
      const iso = m ? `${m[3]}-${m[2]}-${m[1]}` : (String(data || '').match(/^\d{4}-\d{2}-\d{2}$/) ? data : hojeBrasiliaISO());
      return resumoOradoresDaData(iso, String(filtro || ''));
    },
  };
}

async function tratarLinguagemNatural(ctx, texto) {
  // Pedido de nota avulsa em texto livre ou por voz: reconhecido pelo código, antes da conversa com a IA.
  const avulsa = pedidoDeAvulsa(texto);
  if (avulsa) return cmdAvulsa(ctx, avulsa);
  // Idem a mensagem de WhatsApp ("monta o zap do PL 1922/2022"): não gasta a chave de quem pede com a interpretação.
  if (ZAP.pedidoDeZap(texto)) return cmdZap(ctx, texto);
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) {
    return ctx.reply(
      'Entendo linguagem natural, mas para isso preciso da sua chave de IA (a conversa roda na sua conta).\n' +
      'Configure com /config no privado — ou use os comandos: /pauta, /importar, /ajuda.');
  }
  await ctx.replyWithChatAction('typing');
  try {
    const r = await conversar({ userId: ctx.from.id, perfil, texto, dados: ferramentasDado(ctx.from.id, perfil) });
    if (r.tipo === 'acao') return executarDecisao(ctx, { ferramenta: r.ferramenta, argumentos: r.argumentos });
    return responderLongo(ctx, r.texto, null, { md: true });
  } catch (e) {
    console.error('agente falhou:', e);
    return ctx.reply(`Não consegui interpretar (${e.message}). Tente um comando: /pauta, /importar, /perguntar…`);
  }
}

// No grupo, reage a texto livre quando o bot é MENCIONADO ou quando a mensagem
// é RESPOSTA a uma mensagem dele (decisão da Liderança, 16/07).
function textoParaOBot(ctx) {
  const texto = ctx.message?.text || '';
  if (ehPrivado(ctx)) return texto;
  const mencao = '@' + (ctx.me?.username || '');
  if (mencao.length > 1 && texto.includes(mencao)) return texto.split(mencao).join(' ').trim();
  if (ctx.message?.reply_to_message?.from?.id === ctx.me?.id) return texto.trim();
  return null;
}

// Com a ata aberta, o texto solto do analista no privado é ANOTAÇÃO, não
// pergunta. Vale só no privado (a ata é pessoal) e só fora do fluxo do /config.
// Escape: mensagem começada com "?" vai para a IA sem fechar a ata.
async function tratarAnotacao(ctx, texto) {
  try {
    const { n } = anotar(ctx.from.id, texto, ctx.message?.voice ? 'voz' : 'texto');
    return ctx.reply(`📝 ${n}`);
  } catch (e) {
    return ctx.reply(`Não consegui anotar: ${e.message}`);
  }
}

/** Roteia texto livre do privado: anotação da ata, ou conversa com a IA. */
async function rotearTextoLivre(ctx, texto) {
  if (ehPrivado(ctx) && ataAberta(ctx.from.id)) {
    if (texto.startsWith(PREFIXO_PERGUNTA)) {
      const pergunta = texto.slice(PREFIXO_PERGUNTA.length).trim();
      if (!pergunta) return ctx.reply(`Escreva a pergunta depois do "${PREFIXO_PERGUNTA}".`);
      return tratarLinguagemNatural(ctx, pergunta);
    }
    return tratarAnotacao(ctx, texto);
  }
  return tratarLinguagemNatural(ctx, texto);
}

bot.on('message:text', async ctx => {
  // Fluxo do /config aguardando a chave (só no privado)
  if (ehPrivado(ctx) && configPendente.has(String(ctx.from.id))) return tratarChaveColada(ctx);

  const texto = textoParaOBot(ctx);
  if (texto === null || !texto.trim()) return;          // grupo sem menção: ignora
  return rotearTextoLivre(ctx, texto.trim());
});

// ---------- Voz ----------
bot.on('message:voice', async ctx => {
  if (!ehPrivado(ctx)) return;   // voz só no privado (no grupo não há menção em áudio)
  const perfil = getPerfil(ctx.from.id);
  if (!perfil?.apiKey) return ctx.reply('Para usar voz, configure sua chave com /config.');

  await ctx.replyWithChatAction('typing');
  try {
    const file = await ctx.getFile();
    const res = await fetch(`https://api.telegram.org/file/bot${BOT_TOKEN}/${file.file_path}`);
    if (!res.ok) throw new Error(`download do áudio: HTTP ${res.status}`);
    const buffer = new Uint8Array(await res.arrayBuffer());

    // Transcrição: com TRANSCRIBE_GEMINI_KEY configurada, TODO áudio é
    // reconhecido pelo Gemini (transcritor padrão do bot, cota gratuita) —
    // padroniza a qualidade e não consome a chave pessoal do analista.
    // Sem ela, cai no provedor do próprio usuário (Gemini/OpenAI aceitam
    // áudio; a API da Anthropic não).
    // Se o transcritor padrão falhar (chave revogada, projeto sem cota — o
    // "free tier is not available for this project" de out/2026), o áudio
    // cai na chave do próprio usuário em vez de morrer: a chave pessoal
    // estava boa, e quem pagava a conta do erro era o analista.
    let texto, erroPadrao = null;
    if (TRANSCRIBE_GEMINI_KEY) {
      // Modelo do /modelo do usuário quando for Gemini; senão o padrão do provedor
      try {
        texto = await transcreverAudio({ provedor: 'gemini', apiKey: TRANSCRIBE_GEMINI_KEY, modelo: perfil.modelo, buffer });
      } catch (e) {
        erroPadrao = e;
        console.warn('transcritor padrão (TRANSCRIBE_GEMINI_KEY) falhou; tentando a chave do usuário:', e.message);
      }
    }
    if (!TRANSCRIBE_GEMINI_KEY || erroPadrao) {
      if (perfil.provedor === 'anthropic') {
        return ctx.reply(erroPadrao
          ? `O transcritor padrão do bot falhou (${erroPadrao.message}) e seu provedor (Anthropic) não aceita áudio. Envie por texto — e avise o admin para trocar a TRANSCRIBE_GEMINI_KEY do .env.`
          : 'Seu provedor (Anthropic) não aceita áudio e o bot está sem transcritor padrão configurado (TRANSCRIBE_GEMINI_KEY no .env). Envie por texto.');
      }
      texto = await transcreverAudio({ provedor: perfil.provedor, apiKey: perfil.apiKey, modelo: perfil.modelo, buffer });
    }
    if (!texto) return ctx.reply('Não consegui transcrever o áudio — tente de novo ou envie por texto.');

    // Com a ata aberta, o áudio vira anotação — ditar é o que se consegue fazer
    // dentro de uma reunião. A transcrição vai visível para o analista poder
    // conferir (e corrigir com /ata apagar) antes de gerar a mensagem.
    await ctx.reply(`🎤 Entendi: "${texto}"`);
    return rotearTextoLivre(ctx, texto.trim());
  } catch (e) {
    console.error('voz falhou:', e);
    return ctx.reply(`Erro ao processar o áudio: ${e.message}`);
  }
});

// ============================================================
//  Cron: TODOS os dias, 24h, a cada CRON_MINUTOS — pauta é política e
//  pode ser publicada a qualquer hora (inclusive fim de semana/madrugada).
// ============================================================

// Destinatários do aviso: todos os analistas autorizados, no PRIVADO
// (admin + IDs fixos do .env + quem entrou pela palavra-chave/aprovação).
function destinatariosAviso() {
  const ids = new Set();
  if (ADMIN_USER_ID) ids.add(ADMIN_USER_ID);
  for (const id of ALLOWED_USER_IDS) ids.add(id);
  for (const id of Object.keys(listarAutorizados())) ids.add(id);
  return [...ids];
}

async function tickCron() {
  try {
    const r = await verificarPautaNova();
    // Só vale um aviso quando: mudou o período E a semana não está encerrada
    // E a equipe ainda não importou (evita anunciar como "nova" uma pauta
    // velha ou que alguém já colocou no SisPode — ex.: primeiro boot).
    if (r.status !== 'nova') return;
    if (r.situacao === 'encerrada' || r.jaImportada.importada) {
      console.log(`cron: pauta "${r.pauta.periodo}" detectada mas não anunciada ` +
        `(situação: ${r.situacao}; importada: ${r.jaImportada.importada})`);
      return;
    }
    const p = r.pauta;
    // AVISO puro — sem botão de importar: quem decide importar/usar é o
    // analista, pelo /trocarpauta (lista do SisPode + "Buscar on-line").
    const msg =
      `🆕 📋 Pauta nova da semana${p.periodo ? ` — ${p.periodo}` : ''}\n` +
      `${rotuloSituacao(r.situacao, p.periodo)}\n` +
      `${p.itens.length} itens identificados\n\n${resumoPauta(p)}\n\n` +
      `Para importar ou usar: /trocarpauta → 🔎 Buscar on-line.`;

    // Privado de cada analista. Quem nunca abriu conversa com o bot não pode
    // receber DM (regra do Telegram) — a falha individual é só logada.
    let enviados = 0;
    for (const id of destinatariosAviso()) {
      try { await enviarLongo(bot.api, id, msg); enviados++; }
      catch (e) { console.warn(`cron: não foi possível avisar ${id}: ${e.message}`); }
    }
    // Grupo é opcional: se GRUPO_CHAT_ID estiver configurado, avisa lá também.
    if (GRUPO_CHAT_ID) {
      try { await enviarLongo(bot.api, GRUPO_CHAT_ID, msg); }
      catch (e) { console.warn('cron: aviso ao grupo falhou:', e.message); }
    }
    console.log(`cron: pauta nova "${p.periodo}" anunciada a ${enviados} analista(s)` +
      (GRUPO_CHAT_ID ? ' + grupo' : ''));
  } catch (e) {
    // Falha transitória (Câmara fora do ar etc.): só loga; o próximo tick tenta de novo.
    console.warn('cron da pauta falhou:', e.message);
  }
}

setInterval(tickCron, CRON_MINUTOS * 60 * 1000);
tickCron(); // primeira checagem ao subir

// ---------- Monitor de Medidas Provisórias: sonda no Planalto ----------
// rotinaMP.tick() não levanta: falha vira registro e, se durar, aviso ao admin.
if (MP_MONITOR) {
  const tickMP = () => rotinaMP.tick()
    .then(r => { if (r.novas && r.novas.length) console.log(`mp: ${r.novas.length} MP(s) nova(s) avisada(s): ${r.novas.join(', ')}`); })
    .catch(e => console.warn('monitor de MP falhou:', e.message));
  setInterval(tickMP, CRON_MINUTOS * 60 * 1000);
  setTimeout(tickMP, 20000);   // primeira conferência logo depois de subir
} else {
  console.log('Monitor de Medidas Provisórias desligado (MP_MONITOR=0); o /mp <número> segue disponível.');
}

// ---------- Backup automático: na subida + a cada 6h ----------
async function tickBackup() {
  try {
    const r = await fazerBackup();
    if (r.ignorado && ADMIN_USER_ID) {
      await bot.api.sendMessage(ADMIN_USER_ID,
        `⚠️ Backup: o Firebase veio VAZIO (0 registros em todos os nós). ` +
        `Snapshot ignorado (mantido o anterior: ${r.referencia.registros} registros). ` +
        `Pode ser perda de dados — verifique o painel; /backups para restaurar.`).catch(() => {});
    }
  } catch (e) { console.warn('backup automático falhou:', e.message); }
}
setInterval(tickBackup, 6 * 60 * 60 * 1000);
tickBackup();

// ---------- Leis aprovadas: refresh diário da legislatura corrente ----------
// A corrente é calculada pela data (vira sozinha: 58ª em fev/2027, 59ª em
// fev/2031) e conferida com a API /legislaturas — divergência avisa o admin.
// A anterior entra junto durante a carência de 12 meses depois do fim (com
// refresh semanal, decidido em legislaturaPrecisaAtualizar). As encerradas
// fora da carência são populadas uma vez, deliberadamente (/leisaprovadas
// <leg> ou bot/scripts/atualizar-leis-aprovadas.js) — o cron nunca as toca
// sozinho, porque a primeira coleta de todas juntas é pesada.
let ultimaDivergenciaLeg = '';
async function tickLeisAprovadas() {
  try {
    try {
      const c = await conferirLegislaturaComApi();
      const chave = c.divergente ? JSON.stringify(c.api) : '';
      if (c.divergente && chave !== ultimaDivergenciaLeg && ADMIN_USER_ID) {
        await bot.api.sendMessage(ADMIN_USER_ID,
          `⚠️ Leis aprovadas: a API da Câmara diz que a legislatura corrente é a ${c.api.id}ª ` +
          `(${c.api.inicio} a ${c.api.fim}), mas a conta pela data dava ${c.calculada}ª. ` +
          `Passei a usar a API — confira se o mandato mudou.`).catch(() => {});
      }
      ultimaDivergenciaLeg = chave;
    } catch (e) { console.warn('leisaprovadas: conferência com a API falhou (segue pela conta):', e.message); }

    const r = await atualizarLeisAprovadas({ legislaturas: legislaturasEmRefresh() });
    for (const p of r.processadas) console.log(`leisaprovadas: ${p.rotulo} atualizada — ${p.leis} lei(s), ${p.deputados} deputado(s).`);
    for (const a of r.aguardando) console.log(`leisaprovadas: ${a.motivo}.`);
    if (r.erros.length && ADMIN_USER_ID) {
      await bot.api.sendMessage(ADMIN_USER_ID,
        `⚠️ Refresh diário de leis aprovadas falhou: ${r.erros.map(e => `${e.leg}ª — ${e.erro}`).join('; ')}`).catch(() => {});
    }
  } catch (e) { console.warn('tick de leis aprovadas falhou:', e.message); }
}
setInterval(tickLeisAprovadas, 24 * 60 * 60 * 1000);
// Sem chamada imediata na subida (diferente do tickCron/tickBackup): esta coleta
// baixa até ~4 arquivos de dezenas/centenas de MB, e um restart de deploy não
// deve disparar isso sozinho. Primeira coleta: 24h depois de o bot subir, ou
// por /leisaprovadas a qualquer momento.

// ---------- Digest semanal: segunda-feira, 7h (Brasília) ----------
// Gera na chave do ADMIN e envia aos assinantes (+ admin). Idempotente por
// semana (dados/digest-envio.json) — sobrevive a reinícios do bot.
// Quem ainda não recebeu o digest desta semana. A geração leva ~2 min e gasta
// a chave de IA do admin: falhando o ENVIO, o próximo tick reenvia o mesmo
// digest, sem gerar de novo, enquanto a janela da manhã estiver aberta.
let _digestPendente = null;   // { digest, destinos: [ids que faltam] }

async function tickDigest() {
  try {
    if (!ehHoraDoEnvio()) return;
    const repetindo = !!_digestPendente?.destinos.length;
    if (jaEnviadoNaSemana() && !repetindo) return;

    let digest, destinos;
    if (repetindo) {
      ({ digest } = _digestPendente);
      destinos = [..._digestPendente.destinos];
      console.log(`[digest] reenviando aos ${destinos.length} destino(s) que falharam.`);
    } else {
      destinos = [...new Set([ADMIN_USER_ID, ...Object.keys(listarAssinantes())].filter(Boolean))];
      if (!destinos.length) return;
      const perfilAdmin = getPerfil(ADMIN_USER_ID);
      if (!perfilAdmin?.apiKey) {
        marcarEnvioDaSemana();   // não fica tentando em loop — avisa e segue
        if (ADMIN_USER_ID) bot.api.sendMessage(ADMIN_USER_ID,
          '📺 Digest de segunda: não gerei porque o admin está sem chave de IA (/config). Peça com /digest quando configurar.').catch(() => {});
        return;
      }
      console.log('[digest] gerando o envio semanal…');
      digest = await gerarDigest({ perfil: perfilAdmin, forcar: true });
      _digestPendente = { digest, destinos: [...destinos] };
    }

    const falharam = [];
    for (const id of destinos) {
      try {
        await comRepeticao('digest', () => enviarDigest(bot.api, id, digest));
        marcarEnvioDaSemana();   // alguém recebeu: a semana não se regenera
      } catch (e) { falharam.push(id); console.warn(`[digest] envio a ${id} falhou:`, e.message); }
    }
    _digestPendente.destinos = falharam;
    const entregues = destinos.length - falharam.length;
    console.log(`[digest] enviado a ${entregues} de ${destinos.length} destino(s)`
      + (falharam.length ? ` — falhou em ${falharam.length}; o próximo tick tenta de novo.` : '.'));
    if (!falharam.length) { _digestPendente = null; return; }
    // Ninguém recebeu: nada foi marcado, e o próximo tick reenvia. Alguém
    // recebeu: avisa o admin de quem ficou de fora (melhor esforço).
    if (entregues && ADMIN_USER_ID) bot.api.sendMessage(ADMIN_USER_ID,
      `⚠️ Digest: ${falharam.length} destino(s) não receberam por falha de rede (${falharam.join(', ')}). `
      + 'Vou tentar de novo nos próximos minutos; depois das 10h, use /digest.').catch(() => {});
  } catch (e) {
    console.warn('[digest] tick falhou:', e.message);
  }
}
setInterval(tickDigest, 10 * 60 * 1000);
tickDigest();

// ---------- Roda Viva: terça-feira, 8h (Brasília) → resumo no grupo ----------
// O episódio de segunda 22h sobe no YouTube na madrugada; na terça a partir
// das 8h o bot resume (chave do admin) e posta no GRUPO. Idempotente por
// vídeo (dados/rodaviva-envio.json) e ignora episódio velho (reprise/recesso).
async function tickRodaViva() {
  try {
    if (!GRUPO_CHAT_ID || !ehHoraDoEnvioRodaViva()) return;
    const ep = await ultimoEpisodio().catch(() => null);
    if (!ep || jaEnviadoRodaViva(ep.videoId) || !episodioRecente(ep)) return;
    const perfilAdmin = getPerfil(ADMIN_USER_ID);
    if (!perfilAdmin?.apiKey) {
      marcarEnvioRodaViva(ep.videoId);   // não fica tentando em loop
      if (ADMIN_USER_ID) bot.api.sendMessage(ADMIN_USER_ID,
        '📺 Roda Viva de ontem: não resumi porque o admin está sem chave de IA (/config). Peça com /rodaviva quando configurar.').catch(() => {});
      return;
    }
    console.log('[rodaviva] gerando o resumo semanal…');
    const { texto } = await gerarResumoRodaViva({ perfil: perfilAdmin, log: m => console.log('[rodaviva] ' + m) });
    // Marca DEPOIS de entregar: marcar antes fazia uma falha de rede custar o
    // resumo do episódio inteiro, sem nova tentativa.
    await comRepeticao('rodaviva', () => enviarLongo(bot.api, GRUPO_CHAT_ID, texto));
    marcarEnvioRodaViva(ep.videoId);
    console.log(`[rodaviva] resumo de "${ep.titulo}" enviado ao grupo.`);
  } catch (e) {
    // Transitório (vídeo ainda sem legenda, YouTube instável): o próximo tick tenta.
    console.warn('[rodaviva] tick falhou:', e.message);
  } finally {
    _rodavivaEmCurso = false;
  }
}
// Tick de 1 min (checagem local, custo zero fora da janela): o envio dispara
// até 8h01 e a mensagem cai no grupo por volta das 8h02. O guard impede dois
// ticks gerando em paralelo (a geração leva ~1 min) e postando em dobro.
let _rodavivaEmCurso = false;
setInterval(() => {
  if (_rodavivaEmCurso) return;
  _rodavivaEmCurso = true;
  tickRodaViva();
}, 60 * 1000);
_rodavivaEmCurso = true;
tickRodaViva();

if (!ADMIN_USER_ID) console.warn('ADMIN_USER_ID vazio — pedidos de acesso não serão encaminhados a ninguém.');

// ---------- Monitor de Sessão ao Vivo ----------
if (MONITOR_ATIVO) {
  iniciarMonitor({
    api: bot.api,
    admin: ADMIN_USER_ID,
    ensaio: () => MONITOR_ENSAIO,
    // Ensaio: tudo vai só para o admin. Produção: grupo da equipe.
    destino: () => (MONITOR_ENSAIO ? ADMIN_USER_ID : GRUPO_CHAT_ID),
    ligadoInicial: true,
    aoEncerrarOdd: oferecerRelatorioVotacoes,
  });
  if (!MONITOR_ENSAIO && !GRUPO_CHAT_ID) {
    console.warn('Monitor em modo produção sem GRUPO_CHAT_ID — mensagens serão descartadas. Configure o grupo ou ligue MONITOR_ENSAIO=1.');
  }
  // Convocação de sessão deliberativa (com a pauta e os apelidos) → mesmo destino do monitor.
  iniciarConvocacoes({
    api: bot.api,
    destino: () => (MONITOR_ENSAIO ? ADMIN_USER_ID : GRUPO_CHAT_ID),
    perfilIA: () => getPerfil(ADMIN_USER_ID),   // apelidos por IA na chave do admin
    // Modo automático (/auto on): convocação com pauta → importa, analisa as pendentes e manda o material ao grupo.
    aoAnunciarComPauta: ev => rotinaAuto(ev, cfgAuto),
    // Pauta republicada com matéria que entrou ou saiu: atualiza a pauta no SisPode e prepara as novas.
    aoAtualizarPauta: ev => rotinaAuto(ev, cfgAuto, { atualizar: true }),
  });
  // Rotina que o bot deixou pela metade ao reiniciar (uma atualização no meio): retoma se a sessão ainda não começou.
  setTimeout(() => { retomarRotinasInterrompidas(cfgAuto).catch(e => console.warn('[auto] retomada falhou:', e.message)); }, 20e3);
} else {
  console.log('Monitor de sessão desativado (MONITOR_ATIVO=0).');
}

// ---------- Acompanhamento das votações nas comissões (grupo próprio, /grupocomissoes) ----------
VIGIA_COMISSOES.iniciarVigiaComissoes({
  dir: DADOS_DIR,
  // sem grupo definido, nada sai (nem no ensaio); no ensaio, sai para o administrador
  destino: () => { const g = VIGIA_COMISSOES.grupoComissoes(DADOS_DIR); return g ? (MONITOR_ENSAIO ? ADMIN_USER_ID : g) : null; },
  enviar: (chat, texto) => enviarLongo(bot.api, chat, texto),
});

// (Receptor de PUSH do Plenário via OneSignal: REMOVIDO em 16/07/2026. Nunca
// entregou um sinal utilizável ao vivo e custava um Chromium permanente. Todo o
// tempo real hoje vem das APIs públicas cosev/ws-plenario — ver plenariocosev.js
// e monitor.js. Histórico no git, se um dia precisar ressuscitar.)

// ---------- Espião cosev (modo calibração ao vivo) ----------
// Durante uma sessão REAL, manda ao PRIVADO DO ADMIN cada mudança de estado do
// Plenário (sessão abre/fecha, ODD inicia/encerra, itens em votação) com o JSON
// cru dos endpoints públicos cosev/ws-plenario. Serve para vermos a forma exata
// dos dados e calibrar os gatilhos do monitor. Mudanças de estado vão ao GRUPO
// (produção) e ao admin; os dumps de JSON cru vão só ao admin. Sem heartbeat.
// Liga com BOT_COSEV_ESPIAO=1 no .env.
if (process.env.BOT_COSEV_ESPIAO === '1') {
  const { iniciarEspiaoCosev } = require('./src/cosevespiao');
  iniciarEspiaoCosev({
    api: bot.api,
    admin: ADMIN_USER_ID,
    grupo: null,   // espião fala SÓ no privado do admin (o grupo recebe do monitor)
    log: m => console.log(`[cosev-espião] ${m}`),
  });
  console.log('[cosev-espião] ATIVO — só no privado do admin (mudanças + dumps crus).');
} else {
  console.log('Espião cosev desativado (defina BOT_COSEV_ESPIAO=1 no .env para ligar).');
}

bot.catch(err => console.error('Erro no bot:', err));

// Registra o MENU de comandos do Telegram (o pop-up do "/" no privado e no
// grupo). Sem isto, vale a lista velha do BotFather — que não se atualiza
// quando o bot ganha comandos novos. Roda a cada subida (idempotente).
const MENU_COMANDOS = [
  { command: 'pauta',          description: 'PDF da pauta em uso, com as análises' },
  { command: 'trocarpauta',    description: 'Escolher outra pauta do SisPode (ou buscar on-line)' },
  { command: 'listar',         description: 'Itens da pauta em uso' },
  { command: 'nota',           description: 'Nota técnica como está salva (ex.: /nota PL 1234/2026)' },
  { command: 'zap',            description: 'Mensagem de WhatsApp sobre o mérito (ex.: /zap PL 1234/2026)' },
  { command: 'colegio',        description: 'Ficha de proposição avulsa, no formato da Reunião de Líderes' },
  { command: 'ata',            description: 'Anotar a Reunião de Líderes e gerar a mensagem da bancada' },
  { command: 'perguntar',      description: 'Perguntar à IA sobre um item ou a pauta' },
  { command: 'documentos',     description: 'Documentos da tramitação fora da nota' },
  { command: 'baixar',         description: 'Baixar os PDFs dos documentos do item' },
  { command: 'importar',       description: 'Importar a Pauta da Semana do site' },
  { command: 'ordemdodia',     description: 'Importar a Ordem do Dia de hoje' },
  { command: 'analisar',       description: 'Gerar as notas técnicas (na sua chave)' },
  { command: 'avulsa',         description: 'Nota técnica de proposição fora da pauta (PDF)' },
  { command: 'digest',         description: '📺 Radar de imprensa + minutas (assinantes)' },
  { command: 'rodaviva',       description: '📺 Resumo da entrevista do Roda Viva (segunda)' },
  { command: 'comissao',       description: 'Pauta de uma comissão (ex.: /comissao CCJ hoje)' },
  { command: 'comissoeshoje',  description: 'Comissões com reunião deliberativa na data' },
  { command: 'varrercomissoes', description: 'Projetos do Podemos nas comissões do dia' },
  { command: 'votacao',        description: 'Votações do Plenário + imagem do placar' },
  { command: 'quorum',         description: 'Presença ao vivo no Plenário (painel público)' },
  { command: 'oradores',       description: 'Quem falou/aguarda na sessão (ex.: /oradores 15/07/2026)' },
  { command: 'faltamvotar',    description: 'Quem do Podemos ainda não votou (na nominal aberta)' },
  { command: 'regimento',      description: 'Regimento Interno: artigo ou dúvida (ex.: /ri verificação)' },
  { command: 'resumo',         description: 'Resumo da sessão do dia' },
  { command: 'agregar',        description: 'Incluir documentos na conversa da IA' },
  { command: 'limpar',         description: 'Zerar a conversa com a IA' },
  { command: 'config',         description: 'Configurar sua chave de IA (privado)' },
  { command: 'mp',             description: 'Nota técnica de Medida Provisória em Word (ex.: /mp 1404)' },
  { command: 'modelomp',       description: 'Modelo de IA só para as notas de MP (listar | padrao)' },
  { command: 'ajuda',          description: 'Todos os comandos, com detalhes' },
];

// Comando de revisão de mensagens — visível a quem PODE usar (autorizados).
const MENU_REVISAR = { command: 'revisar_msg', description: 'Corrigir uma das últimas mensagens do grupo' };
// Menu dos AUTORIZADOS (lista do /usuarios): público + /revisar_msg.
const MENU_REVISOR = [...MENU_COMANDOS, MENU_REVISAR];
// Menu do ADMIN: o dos autorizados + administração do monitor.
const MENU_ADMIN = [...MENU_COMANDOS, MENU_REVISAR,
  { command: 'monitor', description: 'Status/liga-desliga do monitor de sessão' },
  { command: 'auto', description: 'Modo automático: pauta, notas e PDF na convocação (on|off)' },
  { command: 'chavesauto', description: 'Chaves de IA que se revezam nas notas do modo automático' },
  { command: 'mpdestinos', description: 'Quem recebe os avisos e as notas de Medida Provisória' },
  { command: 'celulares', description: 'Celulares da bancada (saem na lista de quem falta votar)' },
  { command: 'grupocomissoes', description: 'Grupo do mapa e do acompanhamento das votações nas comissões (admin)' },
  { command: 'update', description: 'Atualizar o bot pelo GitHub (main) e reiniciar' }];

// Define o menu do "/" no privado de UM usuário conforme o papel dele. Escopo
// por chat do Telegram: o público vê MENU_COMANDOS; autorizados veem +
// /revisar_msg; o admin vê + /monitor. Chamado no arranque e a cada
// aprovação/revogação (sem esperar restart).
async function registrarMenuDe(id) {
  id = String(id || '');
  if (!id) return;
  const menu = id === ADMIN_USER_ID ? MENU_ADMIN : (isAutorizado(id) ? MENU_REVISOR : null);
  try {
    if (menu) await bot.api.setMyCommands(menu, { scope: { type: 'chat', chat_id: Number(id) } });
    else await bot.api.deleteMyCommands({ scope: { type: 'chat', chat_id: Number(id) } });  // revogado → volta ao público
  } catch (e) { console.warn(`Menu do usuário ${id} não registrado:`, e.message); }
}

// IDs autorizados hoje: admin + fixos do .env + aprovados dinâmicos (allowlist).
function idsAutorizados() {
  return [...new Set([ADMIN_USER_ID, ...ALLOWED_USER_IDS, ...Object.keys(listarAutorizados())].filter(Boolean))];
}

bot.start({
  onStart: async me => {
    console.log(`SisPode Bot online como @${me.username} — monitor a cada ${CRON_MINUTOS} min`);
    try {
      await bot.api.setMyCommands(MENU_COMANDOS);   // escopo padrão (público)
      console.log(`Menu de comandos registrado (${MENU_COMANDOS.length} comandos).`);
      const ids = idsAutorizados();
      for (const id of ids) await registrarMenuDe(id);
      console.log(`Menu ampliado (${MENU_REVISOR.length}/${MENU_ADMIN.length}) registrado para ${ids.length} autorizado(s).`);
    } catch (e) { console.warn('Falha ao registrar o menu de comandos:', e.message); }
  },
});
