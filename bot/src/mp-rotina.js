// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// Rotina das Medidas Provisórias no bot: quem recebe (/mpdestinos), a sonda
// que descobre MP nova no Planalto, o aviso e a entrega da nota técnica.
//
// Premissa herdada do bot Concierge: NÃO PERDER MP. Duplicar um aviso é melhor
// que perder; "não consegui checar" nunca vira "não há MP nova"; e falha não
// fica em silêncio — o administrador é avisado.
//
// Quem recebe: o ADMINISTRADOR sempre; os demais, só quem ele marcar no
// /mpdestinos (usuários autorizados e, se quiser, o grupo). A nota da MP
// detectada é gerada na chave do administrador, quando ELE pede pelo botão do
// aviso — e vai para ele e para a lista. A nota pedida por /mp sai na chave de
// quem pediu e vai só para quem pediu.
//
// Tudo o que fala com o mundo (Telegram, Planalto, IA, relógio, disco) entra
// por `dep`, para a rotina ser testada sem rede.

const fs = require('fs');
const path = require('path');
const mpLib = require('./mp');
const { estruturada } = require('./mp-docx');

const ARQ_DESTINOS = 'mp-destinos.json';
const ARQ_ESTADO = 'mp-estado.json';
// Buracos abaixo da régua são re-conferidos de tempos em tempos, não a cada volta.
const BURACOS_A_CADA_MS = 6 * 3600 * 1000;
// Sonda falhando há mais que isto: o administrador é avisado (uma vez).
const AVISAR_FALHA_APOS_MS = 6 * 3600 * 1000;

function criarRotinaMP(dep) {
  const {
    dir, api, adminId, grupoId = '', idsAutorizados, nomeDe = () => '', perfilDe, arquivo,
    agora = () => new Date(), log = m => console.log(m),
    buscarMPnosAnos = mpLib.buscarMPnosAnos, sondarNovas = mpLib.sondarNovas,
    gerarNota = (...a) => require('./mp-nota').gerarNota(...a),
    montarDocx = (...a) => require('./mp-docx').montarDocx(...a),
    ultimaMPdaCamara = ultimaMPnaCamara,
  } = dep;
  const ADMIN = String(adminId || '');

  // ---------- disco ----------
  const ler = (nome, padrao) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, nome), 'utf8')); } catch (_) { return padrao; }
  };
  const gravar = (nome, obj) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, nome), JSON.stringify(obj, null, 2));
  };
  const lerEstado = () => {
    const e = ler(ARQ_ESTADO, {});
    return { conhecidas: e.conhecidas || {}, sonda: e.sonda || {} };
  };

  // ---------- destinatários ----------
  const lerDestinos = () => {
    const d = ler(ARQ_DESTINOS, {});
    return { usuarios: d.usuarios || {}, grupo: !!d.grupo };
  };

  /** Usuários autorizados que podem ser marcados (o administrador não entra: recebe sempre). */
  function candidatos() {
    const marcados = lerDestinos().usuarios;
    return [...new Set(idsAutorizados().map(String))].filter(id => id && id !== ADMIN)
      .map(id => ({ id, nome: nomeDe(id) || '', marcado: !!marcados[id] }));
  }

  /** Chats que recebem avisos e notas AGORA: administrador, marcados que
   *  continuam autorizados e o grupo, se ligado. Quem foi revogado sai sozinho. */
  function destinatarios() {
    const d = lerDestinos();
    const ids = ADMIN ? [ADMIN] : [];
    for (const c of candidatos()) if (c.marcado) ids.push(c.id);
    if (d.grupo && grupoId) ids.push(String(grupoId));
    return ids;
  }

  function alternar(id) {
    id = String(id);
    const d = lerDestinos();
    if (d.usuarios[id]) delete d.usuarios[id];
    else {
      if (!candidatos().some(c => c.id === id)) return null;      // não é (mais) autorizado
      d.usuarios[id] = { desde: agora().toISOString() };
    }
    gravar(ARQ_DESTINOS, d);
    return !!d.usuarios[id];
  }

  function alternarGrupo() {
    const d = lerDestinos();
    d.grupo = !d.grupo;
    gravar(ARQ_DESTINOS, d);
    return d.grupo;
  }

  /** O painel do /mpdestinos: texto + linhas de botões ({ texto, dado }). */
  function painel() {
    const d = lerDestinos();
    const cs = candidatos();
    const rotulo = c => `${c.marcado ? '✅' : '⬜'} ${c.nome || 'ID ' + c.id}`;
    const botoes = cs.map(c => [{ texto: rotulo(c), dado: `mpd:u:${c.id}` }]);
    if (grupoId) botoes.push([{ texto: `${d.grupo ? '✅' : '⬜'} 👥 Grupo`, dado: 'mpd:g' }]);
    botoes.push([{ texto: 'Fechar', dado: 'mpd:x' }]);
    const marcados = cs.filter(c => c.marcado).length + (d.grupo && grupoId ? 1 : 0);
    const texto =
      '📬 Destinatários das Medidas Provisórias\n\n' +
      'Quem está marcado recebe o aviso de MP nova (com os prazos) e a nota técnica em Word quando você a gerar. ' +
      'Você, como administrador, recebe sempre.\n\n' +
      (cs.length ? 'Toque para marcar ou desmarcar:' : 'Ainda não há outro usuário autorizado no bot.') +
      `\n\nMarcados agora: ${marcados}` +
      (grupoId ? '' : '\n(Não há grupo configurado no bot; por isso ele não aparece como opção.)');
    return { texto, botoes };
  }

  // ---------- envio ----------

  /** Manda algo a vários chats. Devolve { ok: [ids], falhas: [{id, erro}] }. */
  async function paraCada(ids, enviar) {
    const ok = [], falhas = [];
    for (const id of ids) {
      try { await enviar(id); ok.push(id); }
      catch (e) { falhas.push({ id, erro: e.message || String(e) }); }
    }
    return { ok, falhas };
  }

  const quem = id => (grupoId && String(id) === String(grupoId) ? 'o grupo' : (nomeDe(id) || `ID ${id}`));

  /** Falha de entrega a alguém da lista não fica em silêncio: vai ao administrador. */
  async function relatarFalhas(oQue, falhas) {
    const outras = falhas.filter(f => f.id !== ADMIN);
    if (!outras.length || !ADMIN) return;
    const linhas = outras.map(f => `• ${quem(f.id)}: ${f.erro}`).join('\n');
    try { await api.sendMessage(ADMIN, `⚠️ Não consegui entregar ${oQue} a:\n${linhas}\n\nQuem nunca abriu conversa comigo não pode receber mensagem (regra do Telegram).`); }
    catch (e) { log(`mp: nem o relato de falhas chegou ao administrador: ${e.message}`); }
  }

  const tituloMP = mp => `MP nº ${mpLib.numFmt(mp.numero)}/${mp.ano}`;

  /** Aviso de MP nova a `ids`. Só o administrador recebe o botão de gerar a nota. */
  async function avisar(mp, ids) {
    const texto = '🆕 ' + mpLib.cardMP(mp);
    return paraCada(ids, id => api.sendMessage(id, texto, {
      parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      ...(id === ADMIN ? { reply_markup: { inline_keyboard: [[
        { text: '📝 Gerar nota técnica (Word)', callback_data: `mpn:${mp.numero}:${mp.ano}` }]] } } : {}),
    }));
  }

  // ---------- a nota ----------

  /** Avisos que acompanham o arquivo: o leitor precisa saber o que NÃO saiu. */
  function ressalvas(mp, r) {
    const out = [];
    if (r.formato === null) {
      out.push('⚠️ Nota SEM análise da IA: só os prazos e a ementa.' + (r.erros && r.erros.length ? ` Motivo: ${r.erros[r.erros.length - 1]}` : ''));
    } else if (r.formato === 'classica') {
      out.push('⚠️ A nota estruturada (com os quadros) não saiu; segue em texto corrido.');
    }
    if (r.formato !== null && !r.pesquisa) out.push('ℹ️ Sem pesquisa de contexto na internet: a nota se baseia só no texto da MP.');
    if (mp.dataPublicacaoConfirmada === false) {
      out.push(`⚠️ O Planalto ainda não informou a data do Diário Oficial: os prazos foram contados de ${mpLib.br(mp.dataPublicacao)} (assinatura). Confira.`);
    }
    if (mp.textoCortado) out.push('⚠️ O texto da MP é muito longo e foi analisado só em parte.');
    return out;
  }

  /** Redige a nota e monta o Word. Não levanta por falha de IA (ver gerarNota). */
  async function produzir(mp, perfil, { onFase } = {}) {
    const r = await gerarNota(mp, perfil, { onFase, log });
    const docx = montarDocx(mp, r.nota, { aoErro: e => log(`mp: falha ao montar o Word da ${tituloMP(mp)}: ${e.message}`) });
    return { ...r, docx, estruturada: estruturada(r.nota), ressalvas: ressalvas(mp, r) };
  }

  /** Entrega o Word e a mensagem pronta para o grupo dos deputados. */
  async function entregar(mp, prod, ids) {
    const legenda = [`📎 Nota técnica — ${tituloMP(mp)}`, ...prod.ressalvas].join('\n').slice(0, 1000);
    const doc = await paraCada(ids, id => api.sendDocument(id, arquivo(prod.docx, mpLib.nomeArquivo(mp)), { caption: legenda }));
    // A mensagem do grupo só segue para quem recebeu o arquivo.
    await paraCada(doc.ok, id => api.sendMessage(id, mpLib.mensagemGrupo(mp, prod.nota)));
    return doc;
  }

  const emAndamento = new Set();

  /**
   * Nota da MP detectada, pedida pelo administrador (botão do aviso): sai na
   * chave dele e vai para ele e para a lista do /mpdestinos.
   * @returns {{ ok: boolean, motivo?: string, entregues?: number, formato? }}
   */
  async function notaParaLista(numero, ano, { onFase } = {}) {
    const chave = `${numero}/${ano}`;
    if (emAndamento.has(chave)) return { ok: false, motivo: 'A nota dessa MP já está sendo gerada. Aguarde.' };
    const perfil = perfilDe(ADMIN);
    if (!perfil?.apiKey) return { ok: false, motivo: 'A nota sai na sua chave de IA — configure com /config no privado.' };
    emAndamento.add(chave);
    try {
      const mp = await buscarMPnosAnos(numero, [ano]);
      if (!mp) return { ok: false, motivo: `A MP ${chave} não está no Planalto (a página respondeu "não encontrada").` };
      const prod = await produzir(mp, perfil, { onFase });
      const ids = destinatarios();
      const r = await entregar(mp, prod, ids);
      await relatarFalhas(`a nota da ${tituloMP(mp)}`, r.falhas);
      if (!r.ok.includes(ADMIN)) {
        const f = r.falhas.find(x => x.id === ADMIN);
        return { ok: false, motivo: `A nota foi gerada, mas o envio a você falhou: ${f ? f.erro : 'motivo desconhecido'}` };
      }
      const e = lerEstado();
      if (e.conhecidas[numero]) { e.conhecidas[numero].notaEm = agora().toISOString(); gravar(ARQ_ESTADO, e); }
      return { ok: true, entregues: r.ok.length, formato: prod.formato };
    } finally { emAndamento.delete(chave); }
  }

  // ---------- sonda ----------

  const anoDe = d => +String(d).slice(0, 4);

  function registrar(e, mp, extra = {}) {
    e.conhecidas[mp.numero] = {
      ano: mp.ano, dataPublicacao: mp.dataPublicacao, edicao: mp.edicao, ementa: String(mp.ementa || '').slice(0, 600),
      vistaEm: agora().toISOString(), ...extra,
    };
  }

  /** Primeira volta: descobre a última MP publicada e parte dali, SEM anunciar
   *  as que já existem (seriam "novas" só para o bot). */
  async function semear(e, hoje) {
    const base = await ultimaMPdaCamara(anoDe(hoje));
    if (!base) throw new mpLib.MPInconclusiva('a Câmara não informou a última MP (para definir o ponto de partida)');
    const anos = [...new Set([anoDe(hoje), base.ano, anoDe(hoje) - 1])];
    const controle = await buscarMPnosAnos(base.numero, anos);
    if (!controle) throw new mpLib.MPInconclusiva(`ponto de partida: a MP ${base.numero} não foi achada no Planalto`);
    const acima = await sondarNovas(+base.numero, anos);
    for (const mp of [controle, ...acima]) registrar(e, mp, { semeada: true });
    e.sonda = { okEm: agora().toISOString(), buracosEm: agora().toISOString() };
    gravar(ARQ_ESTADO, e);
    const ultima = [controle, ...acima].sort((a, b) => +b.numero - +a.numero)[0];
    log(`mp: monitor de MPs iniciado na ${tituloMP(ultima)}`);
    if (ADMIN) {
      await api.sendMessage(ADMIN,
        `🧭 Monitor de Medidas Provisórias ligado.\nÚltima MP publicada: nº ${mpLib.numFmt(ultima.numero)}/${ultima.ano} ` +
        `(DOU de ${mpLib.br(ultima.dataPublicacao)}).\nDaqui em diante aviso cada MP nova. ` +
        'Para escolher quem mais recebe: /mpdestinos. Para a nota de uma MP já publicada: /mp <número>.').catch(() => {});
    }
    return { semeada: ultima.numero, novas: [] };
  }

  async function falhaDaSonda(e, err) {
    const s = e.sonda;
    const agoraIso = agora().toISOString();
    if (!s.falhaDesde) s.falhaDesde = agoraIso;
    s.falhaMotivo = err.message || String(err);
    log(`mp: sonda inconclusiva (${s.falhaMotivo})`);
    if (!s.avisouFalha && ADMIN && agora() - new Date(s.falhaDesde) >= AVISAR_FALHA_APOS_MS) {
      try {
        await api.sendMessage(ADMIN,
          `⚠️ Não consigo checar se saiu MP nova: o Planalto não responde como deveria desde ${horaBR(s.falhaDesde)}.\n` +
          `Motivo: ${s.falhaMotivo}\nSigo tentando; aviso quando voltar. Enquanto isso, confira o Diário Oficial.`);
        s.avisouFalha = true;
      } catch (_) { /* tenta de novo na próxima volta */ }
    }
    gravar(ARQ_ESTADO, e);
  }

  const horaBR = isoStr => new Date(isoStr).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  let rodando = false;

  /**
   * Uma volta da sonda. Não levanta: falha vira registro (e aviso ao
   * administrador se persistir).
   * @returns {{ novas: string[], semeada?: string, inconclusiva?: string }}
   */
  async function tick() {
    if (rodando) return { novas: [], ocupada: true };
    rodando = true;
    const e = lerEstado();
    try {
      const hoje = mpLib.hojeBrasilia(agora());
      const nums = Object.keys(e.conhecidas).map(Number);
      if (!nums.length) return await semear(e, hoje);

      // Aviso que não chegou ao administrador numa volta anterior: tenta de novo.
      for (const [numero, c] of Object.entries(e.conhecidas)) {
        if (!c.avisoPendente || !ADMIN) continue;
        const r = await avisar({ numero, ...c, url: mpLib.urlMP(numero, c.ano) }, [ADMIN]);
        if (r.ok.length) { delete c.avisoPendente; gravar(ARQ_ESTADO, e); }
      }

      const ultimo = Math.max(...nums);
      const anos = [...new Set([anoDe(hoje), e.conhecidas[ultimo].ano])];
      const horaDosBuracos = !e.sonda.buracosEm || agora() - new Date(e.sonda.buracosEm) >= BURACOS_A_CADA_MS;
      const novas = await sondarNovas(ultimo, anos, horaDosBuracos ? { conhecidas: new Set(nums) } : {});

      const voltou = e.sonda.avisouFalha;
      e.sonda = { okEm: agora().toISOString(), buracosEm: horaDosBuracos ? agora().toISOString() : e.sonda.buracosEm };
      if (voltou && ADMIN) api.sendMessage(ADMIN, '✅ O Planalto voltou a responder: a checagem de MPs novas está normal.').catch(() => {});

      novas.sort((a, b) => +a.numero - +b.numero);
      for (const mp of novas) {
        // Registra ANTES de avisar (sem isso, uma falha no meio reanunciaria a
        // todos a cada volta); o que não pode se perder — o aviso ao
        // administrador — fica marcado como pendente e é refeito.
        registrar(e, mp, { avisoPendente: true });
        gravar(ARQ_ESTADO, e);
        const ids = destinatarios();
        const r = await avisar(mp, ids);
        if (r.ok.includes(ADMIN) || !ADMIN) delete e.conhecidas[mp.numero].avisoPendente;
        e.conhecidas[mp.numero].avisados = r.ok;
        gravar(ARQ_ESTADO, e);
        await relatarFalhas(`o aviso da ${tituloMP(mp)}`, r.falhas);
        log(`mp: ${tituloMP(mp)} detectada (DOU ${mp.dataPublicacao}); aviso a ${r.ok.length}/${ids.length}`);
      }
      gravar(ARQ_ESTADO, e);
      return { novas: novas.map(m => m.numero) };
    } catch (err) {
      await falhaDaSonda(e, err);
      return { novas: [], inconclusiva: err.message || String(err) };
    } finally { rodando = false; }
  }

  /** Últimas MPs conhecidas, da mais nova para a mais antiga. */
  function ultimas(n = 5) {
    return Object.entries(lerEstado().conhecidas).map(([numero, c]) => ({ numero, ...c }))
      .sort((a, b) => +b.numero - +a.numero).slice(0, n);
  }

  return { candidatos, destinatarios, alternar, alternarGrupo, painel, avisar, produzir, entregar, notaParaLista, tick, ultimas, ressalvas };
}

/** Última MP que chegou à Câmara (dados abertos). É só o PONTO DE PARTIDA da
 *  sonda: a Câmara leva dias para registrar a MP, o Planalto não. */
async function ultimaMPnaCamara(ano, fetchImpl = fetch) {
  for (const a of [ano, ano - 1]) {
    const res = await fetchImpl(
      `https://dadosabertos.camara.leg.br/api/v2/proposicoes?siglaTipo=MPV&ano=${a}&ordem=DESC&ordenarPor=numero&itens=1`,
      { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new mpLib.MPInconclusiva(`a API da Câmara respondeu ${res.status}`);
    const item = ((await res.json()).dados || [])[0];
    if (item && item.numero) return { numero: String(item.numero), ano: item.ano || a };
  }
  return null;
}

module.exports = { criarRotinaMP, ultimaMPnaCamara, _teste: { ARQ_DESTINOS, ARQ_ESTADO, BURACOS_A_CADA_MS, AVISAR_FALHA_APOS_MS } };
