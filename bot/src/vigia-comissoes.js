// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// ACOMPANHAMENTO DAS VOTAÇÕES NAS COMISSÕES (16/12/2026; pedido da Liderança), num grupo próprio do Telegram.
//
//   • Segunda, terça e quarta, às 14h: o mapa das reuniões deliberativas do DIA SEGUINTE com os projetos de autoria
//     ou relatoria do Podemos (a mesma varredura do /varrercomissoes).
//   • Terça, quarta e quinta, às 8h: refaz a varredura (das 14h da véspera até a manhã reuniões são convocadas,
//     canceladas e mudam de pauta), avisa que começou o acompanhamento e diz o que mudou em relação ao mapa.
//   • Durante o dia, a cada minuto: cada projeto aprovado vai ao grupo no padrão da equipe — "A *CVT* aprovou o
//     PL 6969/2025, de autoria do deputado Duda Ramos, que dispõe sobre…". Parecer pela rejeição aprovado sai como
//     rejeição. Resultado que a Câmara corrige depois do aviso (16/12/2026: PL 1822/2025, "Aprovado o Parecer" que
//     virou "Retirado de pauta") sai como correção.
//   • Ao fim de cada reunião: o resumo dos projetos do Podemos nela (aprovados, rejeitados, retirados, vista, não
//     deliberados). A pauta do dia é relida a cada 15 minutos até as 20h, mesmo sem reunião em aberto: comissão
//     convocada no correr do dia entra no acompanhamento (até 22/12/2026, manhã sem projeto encerrava o dia).
//   • Mensagem que o Telegram não aceitou na hora fica na fila (no arquivo de estado) e sai no minuto seguinte, na
//     ordem; antes, uma falha de rede no envio de uma aprovação a perdia para sempre.
//   • Autoria que a Câmara não respondeu não vira "não é do Podemos": a abertura espera até 5 minutos e, persistindo,
//     sai dizendo quais projetos faltam conferir.
//
// O que se aprendeu no acompanhamento manual de 16/12/2026 e está aqui:
//   • a API oscila — a reunião da CDE alternou entre "Convocada" e "Em Andamento" e itens voltaram sem situação por
//     um ciclo; por isso uma situação só conta quando aparece IGUAL em duas leituras seguidas, e cada coisa é dita
//     uma vez;
//   • a autoria é a da API: 1º signatário do Podemos = "de autoria"; Podemos só entre os demais = "de coautoria"
//     (PL 2556/2026: Pedro Aihara assina em 1º, Gilson Daniel em 3º); "da deputada" para as deputadas.
// Sem assinatura nas mensagens (pedido de 16/12/2026). Estado em bot/dados/vigia-comissoes.json (sobrevive a
// reinício: nada é repetido nem perdido numa atualização do bot).

const fs = require('fs');
const path = require('path');
const C = require('./comissoes');
const AUTORIA = require('./autoria-podemos');

const ARQUIVO = 'vigia-comissoes.json';
const TZ = 'America/Sao_Paulo';
const HORA_MAPA = 14, HORA_ABERTURA = 8, HORA_FIM = 20;
const DIAS_MAPA = [1, 2, 3];        // segunda, terça, quarta (mapa do dia seguinte)
const DIAS_VIGIA = [2, 3, 4];       // terça, quarta, quinta
const REDESCOBRIR_MS = 15 * 60e3;   // reunião convocada no correr do dia
const FALHAS_AVISO = 10;            // leituras seguidas que falham antes de avisar
const TENTATIVAS_ABERTURA = 5;      // minutos que a abertura espera pela autoria que a Câmara não respondeu

// ---------- data e hora de Brasília ----------
function agoraBR(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map(x => [x.type, x.value]));
  const dow = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  return { iso: `${p.year}-${p.month}-${p.day}`, hora: Number(p.hour), minuto: Number(p.minute), dow };
}
const DIAS_SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
function diaSemana(iso) { const [y, m, d] = iso.split('-').map(Number); return DIAS_SEMANA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]; }

// ---------- estado ----------
function carregar(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, ARQUIVO), 'utf8')) || {}; } catch (_) { return {}; } }
function gravar(dir, st) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, ARQUIVO), JSON.stringify(st, null, 2)); }

// ---------- texto ----------
const ref = p => (p && p.siglaTipo ? `${p.siglaTipo} ${p.numero}/${p.ano}` : '');
/** "Dispõe sobre X e dá outras providências." → "dispõe sobre X" (para "…, que dispõe sobre X."). */
function ementaQue(ementa) {
  let e = String(ementa || '').replace(/\s+/g, ' ').trim();
  e = e.replace(/^esta lei\s+/i, '');
  e = e.replace(/[,;]?\s*e d[áa] outras provid[êe]ncias\.?$/i, '').replace(/[.;\s]+$/, '');
  return e ? e.charAt(0).toLowerCase() + e.slice(1) : '';
}
const dep = (p, fem) => `${fem ? 'da deputada' : 'do deputado'} ${p}`;
function juntarNomes(lista) { return lista.length <= 1 ? (lista[0] || '') : `${lista.slice(0, -1).join(', ')} e ${lista[lista.length - 1]}`; }
/** ", de autoria do deputado X", ", de coautoria das deputadas A e B", ", relatado pela deputada Y", combinados com " e ". */
function papelTexto(a) {
  const partes = [];
  if (a.autores && a.autores.length) {
    const fem = a.autores.every(x => x.fem);
    const nomes = juntarNomes(a.autores.map(x => x.nome));
    const art = a.autores.length > 1 ? (fem ? 'das deputadas' : 'dos deputados') : (fem ? 'da deputada' : 'do deputado');
    partes.push(`de ${a.principal ? 'autoria' : 'coautoria'} ${art} ${nomes}`);
  }
  if (a.relator) partes.push(`relatado ${a.relator.fem ? 'pela deputada' : 'pelo deputado'} ${a.relator.nome}`);
  return partes.length ? `, ${partes.join(' e ')}` : '';
}
/** Situação do item → categoria. */
function classificar(s) {
  const t = String(s || '');
  if (!t.trim()) return null;
  if (/retirad[oa] de pauta/i.test(t)) return 'retirado';
  if (/\bvista\b/i.test(t)) return 'vista';
  if (/n[ãa]o deliberad/i.test(t)) return 'naoDeliberado';
  if (/adiad[oa]/i.test(t)) return 'adiado';
  if (/rejeitad[oa] o parecer/i.test(t)) return 'parecerRejeitado';
  if (/aprovad[oa] o parecer|aprovad[oa] o projeto|aprovad[oa] a reda[çc][ãa]o/i.test(t)) return 'aprovado';
  return 'andamento';   // lido o parecer, discussão, encaminhamento: ainda sem resultado
}
const FINAL = new Set(['aprovado', 'parecerRejeitado', 'retirado', 'vista', 'naoDeliberado', 'adiado']);
function votoRejeicao(voto) { const v = String(voto || ''); return /\bpela rejei/i.test(v) && !/\bpela aprova/i.test(v); }

function msgResultado(c, a, cat) {
  const que = ementaQue(a.ementa);
  if (cat === 'aprovado' && a.rejeicao) return `A *${c}* rejeitou o ${a.chave}${papelTexto(a)}${que ? `, que ${que}` : ''}. (Aprovado o parecer do relator, pela rejeição.)`;
  if (cat === 'aprovado') return `A *${c}* aprovou o ${a.chave}${papelTexto(a)}${que ? `, que ${que}` : ''}.`;
  if (cat === 'parecerRejeitado') return `A *${c}* rejeitou o parecer do relator ao ${a.chave}${papelTexto(a)}. Será designado relator para o parecer vencedor.`;
  return null;
}

// ---------- coleta ----------
/**
 * Reuniões deliberativas do dia (comissões permanentes) com projetos de autoria ou relatoria do Podemos:
 * { [eventoId]: { sigla, nome, hora, alvos: { [chave]: { chave, ementa, autores, principal, relator, rejeicao } } } }.
 * Falha da API → lança (quem chama tenta de novo no tick seguinte). Falha só na consulta de AUTORES de um projeto não
 * lança: ele vai para `naoConferidos` ([{ sigla, chave }]), propriedade não enumerável do resultado.
 * `io.cacheAutores` (Map): autores já lidos, para as releituras do dia não repetirem centenas de consultas.
 */
async function alvosDoDia(dataIso, io = {}) {
  const api = io.apiGet || C.apiGet;
  const b = await (io.bancada || AUTORIA.bancada)();
  const eventos = await (io.eventosDoDia || C.eventosDoDia)(dataIso);
  const out = {};
  const autoresCache = io.cacheAutores || new Map();
  const naoConferidos = [];
  for (const ev of eventos) {
    if (!/deliberativ/i.test(String(ev.descricaoTipo || '').normalize('NFD').replace(/[̀-ͯ]/g, ''))) continue;
    const org = (ev.orgaos || []).find(o => o.codTipoOrgao === 2);
    if (!org) continue;
    const pauta = await api(`/eventos/${ev.id}/pauta`);
    const alvos = {};
    for (const item of pauta) {
      // a matéria em deliberação é a do TÍTULO do item (como em comissoes.js: requerimento não vira o PL citado)
      const t = String(item.titulo || '').toUpperCase().match(/^([A-Z]+)\s+([\d.]+)\/(\d{4})/);
      const prop = item.proposicao_ || {}, rel = item.proposicaoRelacionada_ || {};
      const bate = p => !!t && !!p && String(p.siglaTipo || '').toUpperCase() === t[1] && String(p.numero) === t[2].replace(/\./g, '') && String(p.ano) === t[3];
      const projeto = bate(prop) ? prop : bate(rel) ? rel : (rel.id ? rel : prop);
      if (!projeto.id || !/^(PL|PLP|PEC|PDL|PRC|MPV)$/.test(String(projeto.siglaTipo || ''))) continue;
      if (!autoresCache.has(projeto.id)) {
        try { autoresCache.set(projeto.id, await api(`/proposicoes/${projeto.id}/autores`)); }
        catch (_) { naoConferidos.push({ sigla: org.sigla || '', chave: ref(projeto) }); }   // a falha não fica no cache
      }
      const autores = autoresCache.get(projeto.id) || [];
      const id = a => (/\/deputados\/(\d+)/.exec(String(a.uri || '')) || [])[1] || '';
      const temOrdem = autores.some(a => Number.isFinite(Number(a.ordemAssinatura)));
      const primeiro = temOrdem ? autores.find(a => Number(a.ordemAssinatura) === 1) : (autores.length === 1 ? autores[0] : null);
      const doPode = autores.filter(a => b.ids.has(id(a)));
      const principal = !!(primeiro && b.ids.has(id(primeiro)));
      const relId = item.relator && item.relator.id ? String(item.relator.id) : '';
      const relator = relId && b.ids.has(relId) ? { nome: String(item.relator.nome || '').trim(), fem: b.idsF.has(relId) } : null;
      if (!doPode.length && !relator) continue;
      const chave = ref(projeto);
      alvos[chave] = {
        chave, ementa: projeto.ementa || '',
        autores: (principal ? [primeiro] : doPode).map(a => ({ nome: String(a.nome || '').trim(), fem: b.idsF.has(id(a)) })),
        principal, relator, rejeicao: votoRejeicao(C.extrairVoto(prop)),
      };
    }
    if (Object.keys(alvos).length) out[ev.id] = { sigla: org.sigla || '', nome: org.nome || '', hora: String(ev.dataHoraInicio || '').slice(11, 16), alvos };
  }
  Object.defineProperty(out, 'naoConferidos', { value: naoConferidos, enumerable: false });
  return out;
}

function listaAlvos(eventos) {
  const linhas = [];
  for (const ev of Object.values(eventos).sort((x, y) => x.sigla.localeCompare(y.sigla))) {
    linhas.push(`🏛️ *${ev.sigla}* (${ev.hora ? ev.hora.replace(':', 'h') : 'horário a confirmar'}): ${Object.keys(ev.alvos).join(', ')}`);
  }
  return linhas.join('\n');
}
const chavesDe = eventos => new Set(Object.values(eventos || {}).flatMap(e => Object.keys(e.alvos).map(k => `${e.sigla} · ${k}`)));

function resumoReuniao(ev, situacao) {
  const grupos = { aprovado: [], rejeitado: [], parecerRejeitado: [], retirado: [], vista: [], adiado: [], naoDeliberado: [], semResultado: [] };
  for (const a of Object.values(ev.alvos)) {
    const cat = ev.estado?.[a.chave]?.cat;
    if (cat === 'aprovado') (a.rejeicao ? grupos.rejeitado : grupos.aprovado).push(a.chave);
    else if (grupos[cat]) grupos[cat].push(a.chave);
    else grupos.semResultado.push(a.chave);
  }
  if (/cancelad/i.test(situacao)) return `🚫 A reunião da *${ev.sigla}* foi cancelada. Ficaram para outra data: ${Object.keys(ev.alvos).join(', ')}.`;
  const rot = [['aprovado', '✅ Aprovados'], ['rejeitado', '❌ Rejeitados'], ['parecerRejeitado', '⚠️ Parecer do relator rejeitado'], ['retirado', '↩️ Retirados de pauta'],
    ['vista', '👁️ Vista concedida'], ['adiado', '⏸️ Adiados'], ['naoDeliberado', '⏹️ Não deliberados'], ['semResultado', '❔ Sem resultado registrado']];
  const linhas = [`📋 Encerrada a reunião da *${ev.sigla}*. Projetos do Podemos:`];
  for (const [k, r] of rot) if (grupos[k].length) linhas.push(`${r}: ${grupos[k].join(', ')}`);
  return linhas.join('\n');
}

// ---------- o vigia ----------
function criarVigia(cfg) {
  const dir = cfg.dir;
  const enviar = async texto => {
    const destino = cfg.destino();
    if (!destino) return false;
    try { await cfg.enviar(destino, texto); }
    catch (e) {
      // Grupo convertido em supergrupo (16/12/2026: "group chat was upgraded to a supergroup chat"): o Telegram
      // muda o ID e informa o novo; o bot passa a usá-lo e reenvia, sem precisar de novo /grupocomissoes.
      const novo = e && (e.parameters?.migrate_to_chat_id || e.error?.parameters?.migrate_to_chat_id);
      if (!novo || String(destino) !== String(grupoComissoes(dir))) throw e;
      definirGrupo(dir, novo);
      console.log(`[vigia-comissoes] grupo convertido em supergrupo: ${destino} → ${novo}`);
      await cfg.enviar(String(novo), texto);
    }
    return true;
  };
  /** Mensagem do acompanhamento: entra na fila do dia e sai já, se o Telegram aceitar; senão, no próximo minuto. */
  const dizer = async (dia, texto) => { (dia.fila = dia.fila || []).push(texto); await esvaziar(dia); };
  async function esvaziar(dia) {
    while ((dia.fila || []).length) {
      try { if (!await enviar(dia.fila[0])) return; }
      catch (e) { console.warn(`[vigia-comissoes] envio falhou (${e.message}); ${dia.fila.length} mensagem(ns) na fila para o próximo minuto.`); return; }
      dia.fila.shift();
    }
  }
  let emCurso = false, ultimaDescoberta = 0, tentativasAbertura = 0, diaDoCache = '';
  const io = { ...(cfg.io || {}), cacheAutores: new Map() };
  const api = io.apiGet || C.apiGet;

  async function mapa(agora, st) {
    const amanha = C.addDias(agora.iso, 1);
    st.mapas = st.mapas || {};
    if (st.mapas[amanha]) return;
    const texto = await (io.varrer || C.varrerComissoesPartido)(amanha, { partido: 'Podemos' });
    if (/^erro:/i.test(texto)) throw new Error(texto);
    let estrutura = null;
    try { estrutura = await alvosDoDia(amanha, io); } catch (_) { /* sem a comparação de amanhã cedo */ }
    if (!await enviar(`🗓️ Mapa de amanhã (${diaSemana(amanha)}, ${C.brData(amanha)})\n\n${texto}`)) return;
    st.mapas[amanha] = { em: new Date().toISOString(), chaves: estrutura && !estrutura.naoConferidos.length ? [...chavesDe(estrutura)] : null };   // incompleta não serve de comparação
  }

  async function abertura(agora, st) {
    st.dias = st.dias || {};
    if (st.dias[agora.iso]) return;
    const eventos = await alvosDoDia(agora.iso, io);
    const faltam = eventos.naoConferidos;
    if (faltam.length && ++tentativasAbertura < TENTATIVAS_ABERTURA) throw new Error(`autoria não conferida de ${faltam.map(x => x.chave).join(', ')} (tentativa ${tentativasAbertura})`);
    tentativasAbertura = 0;
    const dia = { eventos: {}, encerrado: false, fila: [], ...(faltam.length ? { naoConferidos: faltam.map(x => `${x.sigla} · ${x.chave}`) } : {}) };
    for (const [id, ev] of Object.entries(eventos)) dia.eventos[id] = { ...ev, estado: {}, falhas: 0 };
    const n = Object.values(eventos).reduce((s, e) => s + Object.keys(e.alvos).length, 0);
    let texto;
    if (!n) { texto = `🔎 Hoje (${diaSemana(agora.iso)}, ${C.brData(agora.iso)}) não há projeto de autoria ou relatoria do Podemos nas reuniões deliberativas das comissões${faltam.length ? ', entre os que consegui conferir' : ''}. Se alguma for convocada ou mudar de pauta até as ${HORA_FIM}h, aviso aqui.`; }
    else {
      texto = `🔎 Começou o acompanhamento das votações nas comissões — ${diaSemana(agora.iso)}, ${C.brData(agora.iso)}.\n${n} projeto(s) do Podemos em ${Object.keys(eventos).length} reunião(ões):\n\n${listaAlvos(eventos)}`;
      const antes = st.mapas?.[agora.iso]?.chaves;
      if (Array.isArray(antes)) {
        const agoraK = chavesDe(eventos), antesK = new Set(antes);
        const entrou = [...agoraK].filter(k => !antesK.has(k)), saiu = [...antesK].filter(k => !agoraK.has(k) && !(dia.naoConferidos || []).includes(k));
        if (entrou.length || saiu.length) texto += `\n\nMudou desde o mapa de ontem:${entrou.length ? `\n➕ ${entrou.join('; ')}` : ''}${saiu.length ? `\n➖ ${saiu.join('; ')} (fora da pauta ou reunião cancelada)` : ''}`;
      }
    }
    if (faltam.length) texto += `\n\n⚠️ A Câmara não respondeu sobre a autoria de: ${dia.naoConferidos.join('; ')}. Sigo tentando e aviso se algum for do Podemos.`;
    if (!await enviar(texto)) return;
    st.dias[agora.iso] = dia;
    ultimaDescoberta = agora.ms;
  }

  async function redescobrir(agora, dia) {
    let eventos;
    try { eventos = await alvosDoDia(agora.iso, io); } catch (_) { return; }
    for (const [id, ev] of Object.entries(eventos)) {
      const ja = dia.eventos[id];
      if (!ja) {
        dia.eventos[id] = { ...ev, estado: {}, falhas: 0 };
        await dizer(dia, `🔎 Nova reunião com projeto do Podemos na *${ev.sigla}* (${ev.hora ? ev.hora.replace(':', 'h') : 'horário a confirmar'}): ${Object.keys(ev.alvos).join(', ')}.`);
        continue;
      }
      if (ja.fim) continue;
      for (const [k, a] of Object.entries(ev.alvos)) {
        if (!ja.alvos[k]) {
          ja.alvos[k] = a;
          const atrasado = (dia.naoConferidos || []).includes(`${ev.sigla} · ${k}`);   // já estava na pauta; faltava a autoria
          await dizer(dia, `🔎 ${atrasado ? 'Também é do Podemos, na' : 'Entrou na'} pauta da *${ev.sigla}*: ${k}${papelTexto(a)}.`);
        }
        else ja.alvos[k].rejeicao = a.rejeicao;   // parecer novo pode mudar o voto
      }
    }
  }

  async function acompanhar(dia) {
    for (const [id, ev] of Object.entries(dia.eventos)) {
      if (ev.fim) continue;
      let sit, pauta;
      try { sit = String(((await api(`/eventos/${id}`)) || {}).situacao || ''); pauta = await api(`/eventos/${id}/pauta`); ev.falhas = 0; }
      catch (e) {
        ev.falhas = (ev.falhas || 0) + 1;
        if (ev.falhas === FALHAS_AVISO) await dizer(dia, `⚠️ Não consigo ler a reunião da *${ev.sigla}* na API da Câmara há ${FALHAS_AVISO} minutos (${e.message}). Sigo tentando.`);
        continue;
      }
      // Array.isArray: o /eventos/{id} devolve objeto; apiGet devolve `dados` — num dado vazio, [] (sem situação)
      for (const item of Array.isArray(pauta) ? pauta : []) {
        const t = String(item.titulo || '').toUpperCase().match(/^([A-Z]+)\s+([\d.]+)\/(\d{4})/);
        const chave = t ? `${t[1]} ${t[2].replace(/\./g, '')}/${t[3]}` : ref(item.proposicaoRelacionada_) || ref(item.proposicao_);
        const a = ev.alvos[chave];
        if (!a) continue;
        const s = String(item.situacaoItem || '').trim();
        const cat = classificar(s);
        if (!cat) continue;   // sem situação neste ciclo: a API oscila; não conta
        const e = ev.estado[chave] = ev.estado[chave] || {};
        // estável = igual na leitura anterior
        if (e.visto !== s) { e.visto = s; continue; }
        if (e.cat === cat && e.s === s) continue;
        const antes = e.avisado;
        e.cat = cat; e.s = s;
        const msg = msgResultado(ev.sigla, a, cat);
        if (msg && antes !== cat) { e.avisado = cat; await dizer(dia, msg); }
        else if (!msg && FINAL.has(cat) && (antes === 'aprovado' || antes === 'parecerRejeitado')) {
          const desc = { retirado: 'retirado de pauta', vista: 'com vista concedida', naoDeliberado: 'não deliberado', adiado: 'adiado', andamento: 'ainda em apreciação' }[cat] || s;
          await dizer(dia, `⚠️ Correção: na *${ev.sigla}*, o ${chave} consta agora como ${desc} na Câmara ("${s}"). Desconsidere o aviso anterior.`);
          e.avisado = cat;
        }
      }
      if (/^encerrad|cancelad|n[ãa]o confirmad/i.test(sit)) {
        if (ev.sitVista !== sit) { ev.sitVista = sit; continue; }   // a reunião da CDE oscilou: confirma no ciclo seguinte
        ev.fim = sit;
        await dizer(dia, resumoReuniao(ev, sit));
      } else ev.sitVista = sit;
    }
  }

  async function tick(agoraData = new Date()) {
    if (emCurso || !cfg.destino()) return;
    emCurso = true;
    const st = carregar(dir);
    try {
      const agora = { ...agoraBR(agoraData), ms: agoraData.getTime() };
      if (diaDoCache !== agora.iso) { diaDoCache = agora.iso; io.cacheAutores.clear(); tentativasAbertura = 0; }
      if (st.dias?.[agora.iso]) await esvaziar(st.dias[agora.iso]);   // o que ficou da última falha sai primeiro
      if (DIAS_MAPA.includes(agora.dow) && agora.hora >= HORA_MAPA && agora.hora < 23) {
        try { await mapa(agora, st); } catch (e) { console.warn('[vigia-comissoes] mapa:', e.message); }
      }
      if (DIAS_VIGIA.includes(agora.dow) && agora.hora >= HORA_ABERTURA && agora.hora < HORA_FIM) {
        try { await abertura(agora, st); } catch (e) { console.warn('[vigia-comissoes] abertura:', e.message); }
        const dia = st.dias?.[agora.iso];
        if (dia && !dia.encerrado) {
          if (agora.ms - ultimaDescoberta >= REDESCOBRIR_MS) { ultimaDescoberta = agora.ms; await redescobrir(agora, dia); }
          await acompanhar(dia);
        }
      }
      const dia = st.dias?.[agora.iso];
      if (dia && !dia.encerrado && agora.hora >= HORA_FIM) {
        const abertos = Object.values(dia.eventos).filter(e => !e.fim);
        const pend = abertos.flatMap(e => Object.keys(e.alvos).filter(k => !FINAL.has(e.estado?.[k]?.cat)).map(k => `${e.sigla} · ${k}`));
        dia.encerrado = true;
        // todas as reuniões já tiveram o resumo (ou não houve nenhuma): nada a dizer
        if (abertos.length) await dizer(dia, `🕗 Acompanhamento das comissões encerrado às ${HORA_FIM}h.${pend.length ? ` Sem resultado registrado: ${pend.join('; ')}.` : ''}`);
      }
      // guarda só os últimos dias
      for (const k of Object.keys(st.dias || {}).sort().slice(0, -7)) delete st.dias[k];
      for (const k of Object.keys(st.mapas || {}).sort().slice(0, -7)) delete st.mapas[k];
    } finally {
      // o grupo é o do arquivo agora: /grupocomissoes (ou a troca para supergrupo) pode ter mudado no meio do tick
      const g = carregar(dir).grupoId;
      if (g) st.grupoId = g; else delete st.grupoId;
      gravar(dir, st);
      emCurso = false;
    }
  }
  return { tick };
}

// ---------- grupo ----------
function grupoComissoes(dir) { return carregar(dir).grupoId || null; }
function definirGrupo(dir, id) { const st = carregar(dir); if (id) st.grupoId = String(id); else delete st.grupoId; gravar(dir, st); }

function iniciarVigiaComissoes(cfg) {
  const v = criarVigia(cfg);
  const rodar = () => v.tick().catch(e => console.warn('[vigia-comissoes]', e.message));
  setInterval(rodar, 60e3);
  setTimeout(rodar, 15e3);
  return v;
}

module.exports = { iniciarVigiaComissoes, criarVigia, alvosDoDia, grupoComissoes, definirGrupo, ementaQue, papelTexto, classificar, votoRejeicao, msgResultado, resumoReuniao, agoraBR, ARQUIVO };
