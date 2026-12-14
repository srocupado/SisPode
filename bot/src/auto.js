// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// MODO AUTOMÁTICO (/auto on | off) — pedido de 26/11/2026.
//
// Com o modo ligado, toda convocação de sessão deliberativa que sai COM pauta dispara, sem ninguém pedir, o que
// a equipe fazia à mão com /importar, /analisar e /exportar:
//   1. a pauta oficial da sessão entra no SisPode (se a equipe já a importou, fica a da equipe — nada é
//      sobrescrito), com o responsável mantido para a matéria que volta à pauta e sorteio para as demais;
//   2. as matérias sem nota são analisadas, na chave do ADMINISTRADOR (as que já têm nota não são refeitas);
//      as que já tinham nota são conferidas uma vez contra a Câmara e, se saiu parecer novo, regeradas (03/12/2026);
//   3. o grupo recebe o PDF institucional da pauta, a mensagem dos apelidos e os itens do Podemos na pauta.
// O PDF sai no padrão de sempre e é material de urgência: as notas geradas agora ainda não foram revisadas, e os
// analistas revisam e alteram conforme a demanda.
// Com o modo desligado (o padrão), o bot fica como sempre foi: só a mensagem de convocação.
//
// O estado fica no Firebase (/bot/auto), para sobreviver às reinicializações do bot (atualização automática).
// Cada sessão roda uma vez só: /bot/auto_rotinas/{id da sessão}. A exceção é a pauta REPUBLICADA com matéria que
// entrou ou saiu (10/12/2026): a convocação avisa o grupo e chama a rotina de novo com `atualizar`, que atualiza a
// pauta no SisPode (mantém responsáveis e notas, acrescenta as novas, tira as que saíram) e prepara as novas. Sem conseguir ler esses registros, a rotina não
// roda (melhor não fazer que gastar a chave em dobro).

const { fbGet, fbPatch } = require('./firebase');

const CAMINHO = '/bot/auto', ROTINAS = '/bot/auto_rotinas', PDFS = '/bot/auto_pdfs';
const PDF_VALE_DIAS = 14;      // pauta preparada por PDF cobre as convocações dos 14 dias seguintes
const PDF_EM_CURSO_MS = 2 * 3600e3;   // rotina de PDF iniciada há menos disto e não terminada: está rodando
const TENTATIVAS_PDF = 6, INTERVALO_PDF_MS = 5 * 60e3;        // a página da sessão às vezes ganha o PDF minutos depois dos itens
const ESPERA_WORKER_MS = 30e3, ESPERA_WORKER_MAX = 80;         // o painel faz um trabalho por vez: espera até 40 min pela vez

/** O modo automático está ligado? Na dúvida (Firebase fora do ar), não. */
async function autoLigado(ler = fbGet) {
  try { const v = await ler(CAMINHO); return !!(v && v.ligado); } catch (_) { return false; }
}
async function setAutoLigado(v, por = '', gravar = fbPatch) {
  await gravar(CAMINHO, { ligado: !!v, por: String(por || ''), em: new Date().toISOString() });
  return !!v;
}
async function statusAuto(ler = fbGet) {
  try { const v = (await ler(CAMINHO)) || {}; return { ligado: !!v.ligado, por: v.por || '', em: v.em || '' }; } catch (e) { return { ligado: false, erro: e.message }; }
}

// ---------- Texto (puro) ----------
const diaBR = iso => { const [, m, d] = String(iso || '').split('-'); return d && m ? `${d}/${m}` : String(iso || ''); };
const sessaoBR = ev => `sessão de ${diaBR(ev.data)}${ev.hora ? `, ${String(ev.hora).replace(':', 'h').replace(/h00$/, 'h')}` : ''}`;

/** De que pauta se fala: a da sessão convocada ou a que alguém mandou em PDF no grupo (07/12/2026). */
const pautaBR = ev => ev.pdf || ev.ehPdf ? `pauta enviada em PDF${ev.por ? ` por ${ev.por}` : ''}${ev.titulo ? ` (${ev.titulo})` : ''}` : `pauta da ${sessaoBR(ev)}`;
/** "PL 1/2025" de qualquer grafia → chave de comparação. */
const chaveItem = t => String(t || '').toUpperCase().replace(/\s+/g, ' ').trim();

function textoInicio(ev, temChave) {
  return `⚙️ Modo automático: preparando a ${pautaBR(ev)} — importação${temChave ? ', notas das matérias pendentes' : ''}, PDF, apelidos e itens do Podemos. Aviso aqui quando terminar.`;
}
function textoAtualizacao(ev, temChave) {
  return `🔄 Modo automático: a pauta da ${sessaoBR(ev)} foi republicada — atualizo a pauta no SisPode${temChave ? ', gero as notas das matérias novas' : ''} e mando de novo o PDF, os apelidos e os itens do Podemos. Aviso aqui quando terminar.`;
}
function textoProgresso(ev, p) {
  const titulo = p.titulo ? ` — ${p.titulo}` : '';
  if (p.fase === 'notas' && p.aguardando2a) return `⚙️ Modo automático${titulo}: ${p.erro} nota(s) falharam (provedor de IA instável) — tento de novo em ${p.aguardando2a} min. ${p.ok ?? 0}/${p.total ?? '?'} prontas.`;
  if (p.fase === 'notas') return `⚙️ Modo automático${titulo}: ${p.segundaRodada ? 'segunda tentativa das notas que falharam' : 'gerando as notas'}… ${p.ok ?? 0}/${p.total ?? p.numItens ?? '?'}${p.erro ? ` · ${p.erro} falha(s)` : ''}`;
  if (p.fase === 'atualizacoes') return `⚙️ Modo automático${titulo}: ${p.regerando ? `saiu parecer novo do ${p.regerando} — regerando a nota…` : 'verificando se saiu parecer novo nas matérias que já tinham nota…'}`;
  if (p.fase === 'material') return `⚙️ Modo automático${titulo}: montando o PDF, os apelidos e os itens do Podemos…`;
  return `⚙️ Modo automático: importando a ${pautaBR(ev)}…`;
}
/** Quantas matérias ficaram com cada servidor: "Pedro Ribeiro 2 · Suellen Ali 2 · sem responsável 1". */
function cargaResponsaveis(responsaveis) {
  const m = new Map();
  for (const r of responsaveis || []) { const n = String(r.analista || '').trim() || 'sem responsável'; m.set(n, (m.get(n) || 0) + 1); }
  return [...m].sort((a, b) => (a[0] === 'sem responsável') - (b[0] === 'sem responsável') || a[0].localeCompare(b[0], 'pt-BR')).map(([n, q]) => `${n} ${q}`).join(' · ');
}
function textoResumo(ev, r) {
  const semNota = r.numItens - (r.comNota || 0), falhas = (r.notas && r.notas.erro) || 0;
  const L = [`✅ Modo automático — ${r.titulo} (${r.numItens} ${r.numItens === 1 ? 'item' : 'itens'}), ${ev.pdf || ev.ehPdf ? `PDF enviado${ev.por ? ` por ${ev.por}` : ''} no grupo` : sessaoBR(ev)}.`,
    r.atualizada ? `• Pauta: atualizada no SisPode pela versão republicada${r.atualizada.entrou.length ? ` — entrou ${r.atualizada.entrou.join(', ')}` : ''}${r.atualizada.saiu.length ? `${r.atualizada.entrou.length ? ';' : ' —'} saiu ${r.atualizada.saiu.join(', ')}` : ''}. Responsáveis e notas das demais matérias mantidos.`
      : r.existente ? '• Pauta: já estava no SisPode — mantida como a equipe deixou.' : ev.pdf || ev.ehPdf ? '• Pauta: importada do PDF enviado no grupo.' : '• Pauta: importada do site da Câmara.',
    r.semChave ? `• Notas: não gerei (o administrador está sem chave de IA no /config) — ${r.comNota || 0} de ${r.numItens} já tinham nota.`
      : `• Notas: ${r.comNota || 0} de ${r.numItens} com nota${semNota > 0 ? ` — ${semNota} sem nota${falhas ? ` (${falhas} falha(s) na geração)` : ''}: gere no painel ou com /analisar` : ''}.`,
    ...(r.notas && r.notas.segundaRodada ? [`• Segunda tentativa: ${r.notas.segundaRodada.recuperadas} de ${r.notas.segundaRodada.tentadas} nota(s) que tinham falhado saíram na nova rodada.`] : []),
    ...(r.revezamento && r.revezamento.socorros ? [`• ${r.revezamento.socorros} nota(s) falharam numa chave e foram tentadas em outra da roda.`] : []),
    ...((r.revezamento || []).filter(x => x.notas).length > 1 ? [`• Chaves (revezamento): ${r.revezamento.filter(x => x.notas).map(x => `${x.dono} ${x.notas}`).join(' · ')}.`] : []),
    `• Responsáveis: ${cargaResponsaveis(r.responsaveis) || '—'}.`,
    `• Itens do Podemos: ${r.podemos && r.podemos.total ? `${r.podemos.total} (mensagem abaixo)` : 'nenhum de autoria, apensado ou relatoria'}.`];
  L.push(...linhasPareceresNovos(r.atualizacoes));
  if ((r.enviosFalhos || []).length) L.push(`⚠ Não consegui mandar ao grupo: ${r.enviosFalhos.join('; ')}.`);
  if ((r.incertos || []).length) L.push(`⚠ Autoria ou apensados NÃO verificados (podem faltar entre os itens do Podemos): ${r.incertos.join(', ')}.`);
  L.push('O PDF é material de urgência: as notas geradas agora ainda não foram revisadas.');
  return L.join('\n');
}
/**
 * O que a conferência de parecer novo achou (03/12/2026): uma linha por proposição com parecer novo — a nota foi
 * regerada por isso —, e o que não deu para verificar ou regerar. Sem achado, não diz nada.
 */
function linhasPareceresNovos(a) {
  if (!a) return [];
  const L = [];
  for (const n of a.novos || []) {
    if (n.regerada) L.push(`🔄 Parecer novo — ${n.item}: ${n.parecer}. Por isso a nota foi regerada sobre o texto novo${n.editadaPor ? ` (a anterior, editada por ${n.editadaPor}, foi substituída)` : ''}.`);
    else L.push(`⚠ Parecer novo — ${n.item}: ${n.parecer}. A nota NÃO foi regerada (${n.erro || 'falha na geração'}): regere no painel.`);
  }
  if ((a.inconclusas || []).length) L.push(`⚠ Não consegui verificar se há parecer novo em: ${a.inconclusas.join(', ')} (a Câmara não respondeu). Confira no painel, em "Verificar atualizações".`);
  if (a.erro) L.push(`⚠ A verificação de parecer novo não rodou (${a.erro}). Confira no painel, em "Verificar atualizações".`);
  return L;
}
/**
 * Resposta do /atualizacoes (14/12/2026): o resultado do "Verificar atualizações" do painel, sem regerar nada.
 * r: { verificadas, novos: [{ item, parecer, editadaPor? }], inconclusas: [item], semNota }.
 */
function textoAtualizacoesPauta(titulo, r) {
  const L = [`🔎 *Verificar atualizações* — ${titulo}`, ''];
  if (!r.verificadas) {
    L.push('Nenhuma nota de projeto nesta pauta para verificar.');
  } else if (!(r.novos || []).length && !(r.inconclusas || []).length) {
    L.push(`✅ As ${r.verificadas} notas de projeto estão em dia: não saiu parecer nem substitutivo novo depois delas.`);
  } else {
    if ((r.novos || []).length) {
      L.push(`⚠️ ${r.novos.length} de ${r.verificadas} nota(s) podem estar *desatualizadas*:`);
      for (const n of r.novos) L.push(`• ${n.item}: ${n.parecer}${n.editadaPor ? ` (nota editada por ${n.editadaPor})` : ''}`);
      L.push('', 'Para atualizar, gere a nota de novo no painel ("Gerar nova") ou peça aqui a nota do item.');
    } else {
      L.push(`✅ Nenhuma das notas verificadas está desatualizada.`);
    }
    if ((r.inconclusas || []).length) L.push('', `❔ Não consegui verificar (a Câmara não respondeu): ${r.inconclusas.join(', ')}.`);
  }
  if (r.semNota) L.push('', `ℹ️ ${r.semNota} projeto(s) da pauta ainda sem nota — não entram na verificação.`);
  return L.join('\n');
}
const nomePdf = titulo => `${String(titulo || '').replace(/[^\w\- ]+/g, '').trim() || 'pauta'}.pdf`;

/** Corta o texto em pedaços que cabem numa mensagem do Telegram (4096 caracteres), sempre em quebra de linha. */
function fatiar(texto, tam = 3900) {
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

/** Agora em São Paulo como 'AAAA-MM-DDTHH:MM' (comparável com a data e a hora da sessão). */
function agoraSP(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
const MAX_TENTATIVAS = 2;   // a rotina de uma sessão roda uma vez; se o bot reiniciar no meio, mais uma

/**
 * A rotina de UMA sessão convocada com pauta. `ev`: { id, data, hora, nome }.
 * cfg: { api, destino(), perfil(), executar (worker.rotinaPautaDaSessao), arquivo(buffer, nome) → documento do
 *        Telegram, travar() → true se pegou a vez no painel, destravar(), fbGet, fbPatch, esperar(ms) }.
 * `retomar`: a rotina desta sessão começou e não terminou (o bot reiniciou no meio) — ver retomarRotinasInterrompidas.
 * Devolve { pulou: motivo } | { ok: true, pautaId } | { erro }. Nunca lança.
 */
async function rotinaAuto(ev, cfg, { retomar = false, atualizar = false } = {}) {
  const ler = cfg.fbGet || fbGet, gravar = cfg.fbPatch || fbPatch;
  const esperar = cfg.esperar || (ms => new Promise(r => setTimeout(r, ms)));
  if (!(await autoLigado(ler))) return { pulou: 'desligado' };
  const destino = cfg.destino();
  if (!destino) return { pulou: 'sem destino' };
  const chave = `${ROTINAS}/${ev.id}`;
  let reg;
  try { reg = await ler(chave); } catch (_) { return { pulou: 'registro ilegível' }; }
  if (ev.pdf) {
    // PDF mandado no grupo: só trava o que deu certo ou o que está rodando agora — o que falhou pode ser mandado de novo.
    if (reg && reg.pautaId) return { pulou: 'já feita' };
    if (reg && reg.iniciadaEm && !reg.terminadaEm && Date.now() - Date.parse(reg.iniciadaEm) < PDF_EM_CURSO_MS) return { pulou: 'em andamento' };
    reg = null;
  } else if (atualizar && !retomar) {
    // Pauta republicada: se a rotina desta sessão ainda está rodando, espera ela terminar (até 1 h) e atualiza depois.
    for (let k = 0; reg && reg.iniciadaEm && !reg.terminadaEm && k < 60; k++) {
      await esperar(60e3);
      try { reg = await ler(chave); } catch (_) { /* segue com o que tinha */ }
    }
    if (reg && reg.iniciadaEm && !reg.terminadaEm) return { pulou: 'em andamento' };
  } else if (reg && !(retomar && reg.iniciadaEm && !reg.terminadaEm && (reg.tentativas || 1) < MAX_TENTATIVAS)) return { pulou: 'já feita' };
  // Convocação de sessão cuja pauta JÁ foi preparada por um PDF mandado no grupo: não repete — salvo se a pauta
  // da sessão trouxer matéria que não estava naquele PDF (inclusão de proposta), e aí o grupo fica sabendo quais.
  let novasNoPdf = null;
  if (!ev.pdf && !retomar && !atualizar && cfg.itensDaSessao) {
    try {
      const daSessao = [...new Set((await cfg.itensDaSessao(ev.id)).map(chaveItem))].filter(Boolean);
      const limite = Date.now() - PDF_VALE_DIAS * 86400e3;
      const regs = Object.values((await ler(PDFS)) || {}).filter(p => p && Array.isArray(p.itens) && Date.parse(p.em) > limite)
        .map(p => ({ p, fora: daSessao.filter(i => !p.itens.map(chaveItem).includes(i)) })).sort((a, b) => a.fora.length - b.fora.length || String(b.p.em).localeCompare(String(a.p.em)));
      const melhor = regs[0];
      if (daSessao.length && melhor && !melhor.fora.length) {
        await gravar(chave, { data: ev.data, hora: ev.hora || '', iniciadaEm: new Date().toISOString(), terminadaEm: new Date().toISOString(), cobertaPeloPdf: melhor.p.pautaId || '' }).catch(() => {});
        await cfg.api.sendMessage(destino, `ℹ️ Modo automático: a pauta da ${sessaoBR(ev)} já foi preparada a partir do PDF enviado em ${diaBR(String(melhor.p.em).slice(0, 10))}${melhor.p.titulo ? ` (${melhor.p.titulo})` : ''} — as mesmas matérias, nada a refazer.`).catch(() => {});
        return { pulou: 'coberta pelo PDF', pautaId: melhor.p.pautaId };
      }
      if (melhor && melhor.fora.length < daSessao.length) novasNoPdf = melhor.fora;
    } catch (e) { console.warn(`[auto] sessão ${ev.id}: não consegui comparar com as pautas enviadas em PDF (${e.message}) — sigo com a rotina.`); }
  }
  const novaAtualizacao = atualizar && !retomar;
  await gravar(chave, { data: ev.data || '', ...(ev.pdf ? { pdf: true, titulo: ev.titulo || '', por: ev.por || '' } : {}), hora: ev.hora || '', iniciadaEm: new Date().toISOString(),
    tentativas: novaAtualizacao ? 1 : ((reg && reg.tentativas) || (reg ? 1 : 0)) + 1,
    ...(novaAtualizacao ? { atualizar: true, atualizacoes: ((reg && reg.atualizacoes) || 0) + 1, terminadaEm: null, erro: null, statusMid: null, statusChat: null } : {}) }).catch(() => {});

  const perfil = cfg.perfil ? cfg.perfil() : null;
  // Na retomada, o aviso "preparando…" que ficou no grupo é o mesmo que passa a ser atualizado.
  let status = !novaAtualizacao && reg && reg.statusMid && String(reg.statusChat) === String(destino) ? { message_id: reg.statusMid } : null;
  const inicio = () => (atualizar ? textoAtualizacao : textoInicio)(ev, !!(perfil && perfil.apiKey));
  const editar = async t => { if (status) await cfg.api.editMessageText(destino, status.message_id, t).catch(() => {}); };
  const fim = async (patch) => { await gravar(chave, { ...patch, terminadaEm: new Date().toISOString() }).catch(() => {}); };
  try {
    if (status) await editar(`${inicio()} (Retomando: o bot reiniciou no meio.)`);
    else {
      status = await cfg.api.sendMessage(destino, inicio());
      await gravar(chave, { statusChat: destino, statusMid: status.message_id }).catch(() => {});
    }
    if (novasNoPdf && novasNoPdf.length) await cfg.api.sendMessage(destino, `ℹ️ A pauta da ${sessaoBR(ev)} traz ${novasNoPdf.length === 1 ? 'matéria que não estava' : `${novasNoPdf.length} matérias que não estavam`} na pauta enviada em PDF: ${novasNoPdf.join(', ')}. Por isso preparo de novo (as notas que já existem são aproveitadas).`).catch(() => {});
    const chavesIA = cfg.chaves ? cfg.chaves() : [];
    let r = null;
    for (let i = 1; i <= TENTATIVAS_PDF; i++) {
      // a vez no painel (um trabalho por vez: /analisar, /exportar e /avulsa usam o mesmo navegador)
      let vez = false;
      for (let k = 0; k < ESPERA_WORKER_MAX && !(vez = cfg.travar()); k++) await esperar(ESPERA_WORKER_MS);
      if (!vez) throw new Error('o painel ficou ocupado por mais de 40 minutos');
      try {
        r = await cfg.executar({ perfil, ...(chavesIA.length > 1 ? { chaves: chavesIA } : {}), ...(ev.pdf ? { pdf: ev.pdf } : { sessao: { id: ev.id, data: ev.data, hora: ev.hora || '' } }), ...(atualizar ? { atualizar: true } : {}), onProgress: p => editar(textoProgresso(ev, p)) });
      } finally { cfg.destravar(); }
      if (!r.semPdf) break;
      if (i < TENTATIVAS_PDF) await esperar(INTERVALO_PDF_MS);
    }
    if (r.semPdf) {
      await editar(`⚠️ Modo automático: a Câmara ainda não pôs o PDF da pauta na página da ${sessaoBR(ev)}. Quando sair, importe pelo calendário do Plenário (na extensão) ou com /importar; depois, /analisar e /exportar.`);
      await fim({ erro: 'PDF da pauta não publicado' });
      return { erro: 'PDF da pauta não publicado' };
    }
    // Daqui em diante a pauta está importada e as notas, geradas: uma mensagem que não sai não desfaz isso nem
    // impede as outras. Texto longo (pauta grande) vai em mais de uma mensagem: o Telegram recusa acima de 4096 caracteres.
    const enviosFalhos = [];
    const tentar = async (oQue, fn) => { try { await fn(); } catch (e) { enviosFalhos.push(`${oQue} (${String(e.message || e).slice(0, 80)})`); console.warn(`[auto] sessão ${ev.id}: ${oQue} não foi enviado: ${e.message}`); } };
    await tentar('o PDF da pauta', () => cfg.api.sendDocument(destino, cfg.arquivo(r.pdf, nomePdf(r.titulo)), { caption: `${r.titulo} — ${r.numItens} ${r.numItens === 1 ? 'item' : 'itens'} · PDF institucional gerado pelo SisPode Bot`.slice(0, 1000) }));
    if (r.apelidos) await tentar('a mensagem dos apelidos', async () => { for (const p of fatiar(r.apelidos)) await cfg.api.sendMessage(destino, p); });
    if (r.podemos && r.podemos.total && r.podemos.texto) await tentar('os itens do Podemos', async () => { for (const p of fatiar(r.podemos.texto)) await cfg.api.sendMessage(destino, p); });
    await editar(textoResumo(ev, { ...r, enviosFalhos }));
    // Pauta preparada por PDF: fica registrada com as matérias, para a convocação da mesma pauta não repetir tudo.
    if (ev.pdf) await gravar(`${PDFS}/${String(ev.id).replace(/^pdf-/, '')}`, { pautaId: r.pautaId, titulo: r.titulo || '', itens: (r.responsaveis || []).map(x => chaveItem(x.item)), em: new Date().toISOString() }).catch(() => {});
    await fim({ pautaId: r.pautaId, itens: r.numItens, comNota: r.comNota || 0, existente: !!r.existente, ...(enviosFalhos.length ? { enviosFalhos } : {}) });
    return { ok: true, pautaId: r.pautaId, ...(enviosFalhos.length ? { enviosFalhos } : {}) };
  } catch (e) {
    console.error(`[auto] rotina da sessão ${ev.id} falhou:`, e);
    // Não se sabe em que ponto parou: a pauta pode já estar importada (e /importar de novo pediria para sobrescrever).
    const msg = `⚠️ Modo automático: não consegui preparar a ${pautaBR(ev)} (${e.message}). O que já foi feito está salvo. Se a pauta já aparece no /pauta, termine com /analisar e /exportar; se não, ${ev.pdf ? 'mande o PDF de novo' : 'comece por /importar'}.`;
    if (status) await editar(msg); else await cfg.api.sendMessage(destino, msg).catch(() => {});
    await fim({ erro: String(e.message || e).slice(0, 300) });
    return { erro: e.message };
  }
}

/**
 * Na subida do bot: rotina que começou e não terminou (o bot reiniciou no meio — uma atualização, por exemplo) é
 * retomada, uma vez, se a sessão ainda não começou. Sem isto a sessão ficava marcada como feita e o "preparando…"
 * ficava no grupo para sempre (varredura de 26/11/2026). Sessão que já começou só tem o aviso corrigido.
 */
async function retomarRotinasInterrompidas(cfg) {
  const ler = cfg.fbGet || fbGet, gravar = cfg.fbPatch || fbPatch;
  if (!(await autoLigado(ler))) return [];
  let todas;
  try { todas = (await ler(ROTINAS)) || {}; } catch (_) { return []; }
  const agora = (cfg.agora || agoraSP)(), feitas = [];
  for (const [id, reg] of Object.entries(todas)) {
    if (!reg || !reg.iniciadaEm || reg.terminadaEm) continue;
    const ev = { id, data: reg.data, hora: reg.hora || '', ...(reg.pdf ? { ehPdf: true, titulo: reg.titulo || '', por: reg.por || '' } : {}) };
    if (reg.pdf) {   // PDF mandado no grupo: o arquivo não fica guardado — não há como retomar sozinho
      if (reg.statusMid && reg.statusChat) await cfg.api.editMessageText(reg.statusChat, reg.statusMid, `⚠️ Modo automático: a preparação da ${pautaBR(ev)} foi interrompida (o bot reiniciou no meio). Se a pauta já aparece no /pauta, termine com /analisar e /exportar; se não, mande o PDF de novo.`).catch(() => {});
      await gravar(`${ROTINAS}/${id}`, { erro: 'foi interrompida', terminadaEm: new Date().toISOString() }).catch(() => {});
      feitas.push({ id, erro: 'foi interrompida' });
      continue;
    }
    const aindaVem = !!reg.data && `${reg.data}T${reg.hora || '23:59'}` > agora;
    if (aindaVem && (reg.tentativas || 1) < MAX_TENTATIVAS) { feitas.push({ id, ...(await rotinaAuto(ev, cfg, { retomar: true, atualizar: !!reg.atualizar })) }); continue; }
    // não dá mais para retomar: fecha o registro e tira o "preparando…" do grupo
    const motivo = aindaVem ? 'foi interrompida duas vezes' : 'foi interrompida e a sessão já começou';
    if (reg.statusMid && reg.statusChat) await cfg.api.editMessageText(reg.statusChat, reg.statusMid, `⚠️ Modo automático: a preparação da pauta da ${sessaoBR(ev)} ${motivo}. Se ainda for preciso, use /importar, /analisar e /exportar.`).catch(() => {});
    await gravar(`${ROTINAS}/${id}`, { erro: motivo, terminadaEm: new Date().toISOString() }).catch(() => {});
    feitas.push({ id, erro: motivo });
  }
  return feitas;
}

module.exports = { autoLigado, setAutoLigado, statusAuto, rotinaAuto, retomarRotinasInterrompidas, fatiar, textoInicio, textoAtualizacao, textoProgresso, textoResumo, linhasPareceresNovos, textoAtualizacoesPauta, cargaResponsaveis, nomePdf, chaveItem, pautaBR };
