// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Parecer de Especialista (refeito em 17/11/2026) — O ENCADEAMENTO.
//
//   programa   lê os PDFs (texto), coleta tramitação/votações/bancada/fase na API da Câmara, câmbio no BC
//   IA 1       leitura dos documentos → JSON com trecho literal de cada item
//   programa   confere cada trecho no documento (o que não for achado sai); lê os artigos da lei vigente
//   IA 2-4     pesquisas na internet, em paralelo: debate, experiência internacional, contexto
//   programa   descarta item sem fonte, troca link temporário pelo endereço final
//   IA 5-6     redação em duas metades (a segunda recebe a primeira, para não repetir)
//   IA 7       revisão adversarial → correções pontuais, aplicadas pelo programa
//   programa   conferência (pe5-conferencia.js) e registro de tempo e de tokens reais por chamada
//
// Diferenças de custo em relação ao pipeline anterior: os documentos vão como TEXTO e uma única vez (antes
// os PDFs eram reenviados a cada chamada); o raciocínio alto fica só na leitura e na redação; e o que cada
// chamada consumiu fica gravado — o aviso antigo prometia 250 a 350 mil tokens e 7 a 12 minutos, e os
// pareceres medidos levaram de 15 a 33 minutos.
//
// A mesma função roda na extensão e em Node (testes, com o modelo trocado por respostas gravadas).
// Script clássico (global na extensão) + module.exports para os testes.

'use strict';

const __pe5m = (typeof module !== 'undefined' && typeof require === 'function') ? {
  C: require('./pe5-coleta.js'), P: require('./pe5-prompts.js'), K: require('./pe5-conferencia.js'), E: require('./especialistas.js'), D: require('./dossie.js'), N: require('./noticias-agencias.js'),
} : null;
// No navegador os módulos são scripts clássicos no mesmo escopo (ver a nota em pipeline-parecer.js):
// identificadores resolvidos só na chamada, nunca por eval.
function _pe5Refs() {
  if (__pe5m) return { ...__pe5m.C, ...__pe5m.P, ...__pe5m.K, ...__pe5m.N, ESPECIALISTAS: __pe5m.E.ESPECIALISTAS, sugerirEspecialistas: __pe5m.E.sugerirEspecialistas, buscarTextoNorma: __pe5m.D.buscarTextoNorma };
  /* eslint-disable no-undef */
  return { pe5ColetarTramitacao, pe5MapaVotos, pe5ColetarPartido, pe5ArtigoVigente, pe5ArtigosAlterados, pe5CabecalhosDeArtigo, pe5Inventario, pe5DataBR,
    pe5PromptLeitura, pe5PromptDebate, pe5PromptInternacional, pe5PromptContexto, pe5PromptCongresso, pe5PromptComplementar, pe5PromptPistas, pe5PistasLimpar, pe5PistasVazias, pe5FaltasPesquisa, PE5_MIN_PESQUISA, pe5PromptRedacao1, pe5PromptRedacao2, pe5PromptRevisao,
    PE5_GRUPOS_DEBATE, pe5LeisAlteradas, pe5OrigensFaltantes, pe5EhContraste, pe5Conferir, pe5Norm, ESPECIALISTAS, sugerirEspecialistas, buscarTextoNorma, agenciasBuscarNoticias };
  /* eslint-enable no-undef */
}

/** JSON da resposta do modelo: tolera cerca de código e texto em volta. */
function pe5ExtrairJson(texto) {
  let t = String(texto || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const tenta = s => { try { return JSON.parse(s); } catch (_) { return undefined; } };
  let j = tenta(t); if (j !== undefined) return j;
  const iObj = t.indexOf('{'), fObj = t.lastIndexOf('}');
  const recorte = iObj >= 0 && fObj > iObj ? t.slice(iObj, fObj + 1) : '';
  if (recorte) { j = tenta(recorte); if (j !== undefined) return j; }
  // Sintaxe quebrada (NTA do PL 1893/2026, 15/12/2026: a redação da análise voltou inteira do Gemini 4 Carbon, mas
  // fora do JSON, e o pipeline jogou fora as treze chamadas anteriores): conserta o que é mecânico antes de desistir.
  for (const c of [t, recorte]) { if (!c) continue; j = tenta(pe5RepararJson(c)); if (j !== undefined) return j; }
  return null;
}

/**
 * Conserta os defeitos de sintaxe que os modelos deixam no JSON sem mudar o conteúdo: aspas retas dentro de um
 * texto ("o chamado "custo" do projeto"), quebra de linha e tabulação cruas dentro de texto, barra invertida
 * solta ("art. 5\º") e vírgula sobrando antes de "}" ou "]". Uma aspa dentro de texto só é lida como FIM do texto
 * quando o que vem depois dela é o que o JSON espera ali (vírgula seguida de chave ou valor, dois-pontos seguidos
 * de valor, "}" ou "]"); senão, é aspa do texto e vai escapada.
 */
function pe5RepararJson(texto) {
  const t = String(texto || ''), n = t.length;
  const prox = i => { while (i < n && /\s/.test(t[i])) i++; return i; };
  const iniciaValor = i => {
    const c = t[i];
    if (c === undefined) return false;
    if ('"{['.includes(c) || /[-\d]/.test(c)) return true;
    return /^(true|false|null)\b/.test(t.slice(i, i + 6));
  };
  const fecha = i => {   // a aspa em i fecha o texto?
    const k = prox(i + 1), c = t[k];
    if (c === undefined || c === '}' || c === ']') return true;
    if (c === ':') return iniciaValor(prox(k + 1));
    if (c === ',') { const k2 = prox(k + 1); return t[k2] === '"' || t[k2] === '{' || t[k2] === '[' || t[k2] === ']' || t[k2] === '}' || iniciaValor(k2); }
    return false;
  };
  let out = '', dentro = false;
  for (let i = 0; i < n; i++) {
    const c = t[i];
    if (!dentro) {
      if (c === '"') { dentro = true; out += c; continue; }
      if (c === ',') { const k = prox(i + 1); if (t[k] === '}' || t[k] === ']') continue; }   // vírgula sobrando
      out += c; continue;
    }
    if (c === '\\') {
      const d = t[i + 1];
      if (d !== undefined && '"\\/bfnrt'.includes(d)) { out += c + d; i++; continue; }
      if (d === 'u' && /^[0-9a-fA-F]{4}$/.test(t.slice(i + 2, i + 6))) { out += t.slice(i, i + 6); i += 5; continue; }
      out += '\\\\'; continue;
    }
    if (c === '"') { if (fecha(i)) { dentro = false; out += c; } else out += '\\"'; continue; }
    if (c === '\n') { out += '\\n'; continue; }
    if (c === '\r') { out += '\\r'; continue; }
    if (c === '\t') { out += '\\t'; continue; }
    if (c < ' ') { out += '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'); continue; }
    out += c;
  }
  return out;
}

/** Pedido de conserto da sintaxe, quando nem o conserto do programa deu conta. O conteúdo não pode mudar. */
function pe5PromptReparoJson(texto) {
  return `O texto entre as marcas abaixo deveria ser um único objeto JSON válido, mas tem erro de sintaxe (por exemplo, aspas ou quebras de linha não escapadas dentro de um texto, vírgula sobrando ou faltando).

Devolva SOMENTE o JSON corrigido, sem comentário e sem cerca de código. Corrija apenas a sintaxe: não altere, não resuma, não acrescente e não retire nenhum conteúdo, nenhuma chave e nenhum item.

<<<JSON>>>
${texto}
<<<FIM>>>`;
}

/**
 * Confere cada trecho que a leitura transcreve. O que não for localizado SAI — é a mesma trava do
 * pipeline anterior (achado sem trecho não entra), agora também para versões, justificativa e blocos.
 * Devolve { leitura, conferidos, recusados: [{ id, motivo }] }.
 */
/**
 * Por que a resposta veio cortada. O raciocínio do modelo sai do mesmo limite da resposta: quando ele consome
 * a maior parte, o problema não é o tamanho dos documentos (era o que a mensagem antiga dizia).
 */
function pe5MotivoTruncada(r) {
  const u = (r && r.usage) || {}, saida = u.saida || 0, txt = Math.round(String((r && r.text) || '').length / 3.2);
  const rac = u.raciocinio || (saida > txt * 1.6 ? saida - txt : 0);
  return rac && rac > txt
    ? `o raciocínio do modelo consumiu a maior parte do limite de saída (cerca de ${Math.round(rac / 1000)} mil tokens de raciocínio para ${Math.round(txt / 1000)} mil de resposta). Tente de novo ou use outro modelo.`
    : 'a resposta não coube no limite de saída do modelo. Tente com menos documentos.';
}

// Testes da conferência que o revisor consegue consertar no texto. Ficam de fora os que só informam (peso das
// fontes oficiais, atualidade da tramitação, trecho recusado na leitura).
const PE5_RE_APONTAMENTO_CORRIGIVEL = /Valores, percentuais|não se repete|Afirmações de ausência|foi usado no texto|Sem jargão|Linguagem direta|Sem recomendação|Cada entidade da pesquisa|Cada bloco da NTA|Cada artigo citado|decreta inconstitucionalidade|Abertura completa|Cada posição e cada decisão|Quórum da matéria/;

/** Junta as duas leituras: a do texto em votação manda; a dos documentos de apoio acrescenta os seus grupos. */
function pe5JuntarLeituras(texto, apoio) {
  const out = { ...texto }, lista = (o, g) => (Array.isArray(o && o[g]) ? o[g].filter(x => x && typeof x === 'object') : []);
  for (const g of ['emendas', 'justificativa', 'estimativas', 'referencias']) out[g] = lista(apoio, g).length ? lista(apoio, g) : lista(texto, g);
  for (const [g, pref] of [['controversias', 'C'], ['achados', 'T'], ['ausencias', 'X']]) {
    const a = lista(texto, g), usados = new Set(a.map(x => String(x.id)));
    let n = 100;
    const b = lista(apoio, g).map(x => { let id = String(x.id || ''); while (!id || usados.has(id)) id = `${pref}${++n}`; usados.add(id); return { ...x, id }; });
    out[g] = [...a, ...b];
  }
  return out;
}

function pe5ConferirTrechos(L, documentos, norm) {
  const docs = (documentos || []).map(d => ({ rotulo: d.rotulo, n: norm(d.texto) }));
  const onde = (rotulo, trecho) => {
    const t = norm(trecho); if (t.length < 20) return null;                 // trecho curto demais não prova nada
    const pref = docs.find(d => d.rotulo === rotulo);
    if (pref && pref.n.includes(t)) return pref.rotulo;
    const outro = docs.find(d => d.n.includes(t));
    return outro ? outro.rotulo : null;
  };
  const out = { ...L }, recusados = []; let conferidos = 0;
  for (const g of ['blocos', 'alteracoes', 'emendas', 'justificativa', 'estimativas', 'controversias', 'achados', 'referencias']) {
    out[g] = (Array.isArray(L?.[g]) ? L[g] : []).filter(x => {
      if (!x || !x.id) return false;
      const d = onde(x.documento, x.trecho);
      if (!d) { recusados.push({ id: x.id, motivo: 'trecho não localizado nos documentos', trecho: String(x.trecho || '').slice(0, 90) }); return false; }
      x.documento = d; conferidos++; return true;
    });
  }
  out.versoes = (Array.isArray(L?.versoes) ? L.versoes : []).filter(v => {
    if (!v || !v.id) return false;
    const dd = onde(v.documento_depois, v.trecho_depois);
    const da = v.trecho_antes ? onde(v.documento_antes, v.trecho_antes) : '—';
    if (!dd || !da) { recusados.push({ id: v.id, motivo: `trecho ${!dd ? 'do texto em votação' : 'do texto anterior'} não localizado`, trecho: String(!dd ? v.trecho_depois : v.trecho_antes || '').slice(0, 90) }); return false; }
    v.documento_depois = dd; if (da !== '—') v.documento_antes = da; conferidos += v.trecho_antes ? 2 : 1; return true;
  });
  out.ausencias = (Array.isArray(L?.ausencias) ? L.ausencias : []).filter(x => x && x.id && x.o_que);
  if (L?.vigencia?.trecho) { const d = onde(L.vigencia.documento, L.vigencia.trecho); if (d) { conferidos++; out.vigencia = { ...L.vigencia, documento: d }; } else { recusados.push({ id: 'vigencia', motivo: 'trecho não localizado' }); out.vigencia = null; } }
  return { leitura: out, conferidos, recusados };
}

/** Câmbio de venda mais recente do Banco Central (reais por unidade). */
async function pe5Cambio(fetchFn) {
  const series = { USD: 1, EUR: 21619, GBP: 21623, JPY: 21621 };
  const taxas = {}; let data = '';
  for (const [moeda, cod] of Object.entries(series)) {
    try {
      const r = await fetchFn(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${cod}/dados/ultimos/1?formato=json`);
      if (!r.ok) continue;
      const j = await r.json(); const v = Number(String(j?.[0]?.valor || '').replace(',', '.'));
      if (isFinite(v) && v > 0) { taxas[moeda] = Math.round(v * 10000) / 10000; data = j[0].data || data; }
    } catch (_) { /* sem câmbio, o modelo é instruído a não converter */ }
  }
  return Object.keys(taxas).length ? { data, taxas } : null;
}

const PE5_ORIGEM_LEI = { camara: 'texto atualizado, Portal da Legislação da Câmara', planalto: 'texto compilado, Planalto', senado: 'publicação original, Senado Federal — pode não trazer alterações posteriores' };

/** Tabela "o que muda na legislação": o artigo vigente de cada dispositivo alterado, lido pelo programa. */
async function pe5LeiVigente(alteracoesLidas, fetchFn, R) {
  const linhas = [], avisos = [], cache = new Map(), integrais = []; let textoBase = '';
  const alvos = R.pe5ArtigosAlterados(alteracoesLidas || []);
  for (const a of alteracoesLidas || []) {
    const alvo = alvos.find(x => x.id === a.id);
    const linha = { id: a.id, dispositivo: a.dispositivo, muda: a.muda, tipo: a.tipo || '', novo: false, vigente: null, fonteLei: '' };
    if (alvo && alvo.artigos.length && fetchFn) {
      const k = `${alvo.tipo}|${alvo.numero}|${alvo.ano}`;
      if (!cache.has(k)) {
        let lei = null;
        try { lei = await R.buscarTextoNorma({ tipo: alvo.tipo, numero: alvo.numero, ano: alvo.ano }, fetchFn); } catch (e) { avisos.push(`${alvo.rotuloNorma}: ${e.message}`); }
        // Página que não é a lei (o Planalto devolve a página inicial quando recusa a conexão) tem texto, mas não tem artigos.
        if (lei && lei.texto && R.pe5CabecalhosDeArtigo(lei.texto).length < 3) { avisos.push(`${alvo.rotuloNorma}: a fonte respondeu com uma página que não é o texto da lei.`); lei = null; }
        if (lei && !lei.texto) { avisos.push(`${alvo.rotuloNorma}: texto não obtido (${(lei.tentativas || []).join('; ')}).`); lei = null; }
        cache.set(k, lei);
        if (lei) integrais.push({ norma: alvo.rotuloNorma, origem: PE5_ORIGEM_LEI[lei.origem] || lei.origem || '', texto: lei.texto });
      }
      const lei = cache.get(k);
      if (lei) {
        const achados = alvo.artigos.map(n => R.pe5ArtigoVigente(lei.texto, n)).filter(Boolean);
        linha.novo = !achados.length;
        linha.vigente = achados.map(x => x.texto).join(' ') || null;
        linha.fonteLei = achados.length ? `${alvo.rotuloNorma} (${PE5_ORIGEM_LEI[lei.origem] || lei.origem || 'fonte oficial'})` : '';
        linha.urlLei = lei.url || '';
        textoBase += '\n' + achados.map(x => x.texto).join('\n');
      }
    } else if (/acrescenta/i.test(a.tipo || '') && !alvo) linha.novo = true;
    linhas.push(linha);
  }
  return { alteracoes: linhas, avisos, textoBase, integrais };
}

/** Pesquisa: só fica o que tem fonte; link de redirecionamento temporário ganha o endereço final. */
async function pe5LimparPesquisa(obj, grupos, fetchFn) {
  const out = { ...(obj && typeof obj === 'object' ? obj : {}) }; let descartados = 0;
  const temFonte = x => x && /^https?:\/\/[^\s"'<>]+$/i.test(String(x.fonte_url || '')) && String(x.fonte_nome || '').trim();
  for (const [g, prefixo] of Object.entries(grupos)) {
    const lista = Array.isArray(out[g]) ? out[g] : [];
    out[g] = lista.filter(x => { if (temFonte(x)) return true; descartados++; return false; });
    out[g].forEach((x, i) => { if (!x.id) x.id = `${prefixo}${i + 1}`; });
    for (const x of out[g]) {
      if (fetchFn && /vertexaisearch\.cloud\.google\.com|grounding-api-redirect/.test(x.fonte_url)) {
        try { const r = await fetchFn(x.fonte_url, { method: 'GET', redirect: 'follow' }); if (r && r.url && !/vertexaisearch/.test(r.url)) x.fonte_url_final = r.url; } catch (_) { /* fica o temporário; a conferência avisa */ }
      }
    }
  }
  out.avisos = Array.isArray(out.avisos) ? out.avisos.filter(a => typeof a === 'string' && a.trim()) : [];
  if (descartados) out.avisos.push(`${descartados} item(ns) da pesquisa foram descartados por não trazerem fonte.`);
  return out;
}

/**
 * Acrescenta à lista da pesquisa os itens novos de uma rodada complementar, sem repetir (pela `chave`) e com
 * identificador novo. O número segue o MAIOR já usado, não o tamanho da lista: quando um item sem fonte tinha
 * sido descartado (W1, W2, W4, W5), contar pelo tamanho dava um segundo "W5", e a conferência — que sabe o que
 * foi usado pelo identificador — podia contar um no lugar do outro.
 */
function pe5SomarPesquisa(lista, novos, pref, chave) {
  const out = [...(lista || [])], vistos = new Set(out.map(chave).filter(Boolean));
  let n = Math.max(out.length, ...out.map(x => parseInt(String((x && x.id) || '').replace(/^\D+/, ''), 10) || 0));
  for (const x of novos || []) { const k = chave(x); if (k && vistos.has(k)) continue; if (k) vistos.add(k); out.push({ ...x, id: `${pref}${++n}` }); }
  return out;
}

/** Aplica as correções do revisor: troca de trecho que aparece UMA vez no documento. */
/**
 * Junta as duas buscas do debate. Ator repetido (mesmo nome, sem porta-voz) fica uma vez, com os argumentos
 * das duas; os identificadores são refeitos (Q1…, D1…) e as controvérsias de pergunta parecida viram uma só.
 */
function pe5JuntarDebates(...listas) {
  // O mesmo ator chega com nomes diferentes em cada grupo: "Confederação Nacional da Indústria (CNI), presidente
  // Ricardo Alban", "Confederação Nacional da Indústria (CNI)" e "CNI"; "Senador Eduardo Braga (MDB-AM), relator no
  // Senado" e "Eduardo Braga". Comparam-se o nome sem cargo, partido e aposto, e a sigla. Ator contado duas vezes
  // infla o quadro de tendência.
  const semAc = n => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const limpa = n => semAc(n).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\b(senador|senadora|deputado|deputada|ministro|ministra|presidente|governo|federal|do|da|de|dos|das|e|o|a)\b/g, ' ').replace(/\s+/g, ' ').trim();
  // A sigla entre parênteses identifica a ENTIDADE ("(CNI)", "(Idec)"). Ao lado do nome de uma pessoa, ela diz o
  // partido ou o estado — "Deputado João Silva (PT)" e "Deputada Maria Souza (PT)" são duas pessoas. Até 26/11/2026
  // as duas viravam um ator só, com a posição da primeira: o quadro de tendência perdia gente e trocava posições.
  // Por isso: quem começa por cargo (deputado, senador, ministro, líder…) só casa pelo nome; e sigla de partido ou
  // de UF só vale como identidade quando o ator É o partido ("Bancada do PT (PT)", "Partido Liberal (PL)").
  const PARTIDO_UF = new Set(('pt pl pp mdb psd psdb pdt psb psol pcdob pv rede novo pode podemos uniao republicanos cidadania solidariedade avante prd psc ptb patriota pros agir dc pmb pmn prtb pstu pcb pco up mobiliza '
    + 'ac al ap am ba ce df es go ma mt ms mg pa pb pr pe pi rj rn rs ro rr sc sp se to').split(' '));
  const EH_PESSOA = /^(?:dep(?:utad[oa])?|sen(?:ador[a]?)?|ver(?:eador[a]?)?|governador[a]?|prefeit[oa]|ministr[oa]|secret[áa]ri[oa]|presidente|vice-presidente|relator[a]?|l[íi]der)(?![a-zà-ú])/i;
  const EH_O_PARTIDO = /^(?:partido|bancada|lideran[çc]a|federa[çc][ãa]o|bloco|diret[óo]rio)(?![a-zà-ú])/i;
  const chaves = n => {
    const bruto = String(n || '');
    let siglas = [...bruto.matchAll(/\(([A-Za-zÀ-ú]{2,12})\)/g)].map(m => semAc(m[1]).toLowerCase());   // "(CNI)"; "(PL-RN)" e listas ficam de fora
    if (EH_PESSOA.test(bruto.trim())) siglas = [];
    else if (!EH_O_PARTIDO.test(bruto.trim())) siglas = siglas.filter(g => !PARTIDO_UF.has(g));
    const semPar = bruto.replace(/\([^)]*\)/g, ' ');
    const nome = limpa(semPar.split(/,\s+(?=[a-zà-ú])|\s+[—–-]\s+/)[0]);   // corta o aposto ("…, relator no Senado"); "A, B e C" fica inteiro
    if (/^[A-ZÀ-Ú]{2,12}$/.test(bruto.trim())) siglas.push(semAc(bruto.trim()).toLowerCase());
    return { nome, siglas };
  };
  const atores = [], indice = [], divergentes = [];
  const mapa2 = listas.map(() => new Map());
  listas.forEach((p, k) => { for (const x of (p && Array.isArray(p.atores) ? p.atores : [])) {
    if (!x || !x.ator) continue;
    if (p.grupo && !x.grupo) x.grupo = p.grupo;
    const ch = chaves(x.ator), antigo = String(x.id || '');
    const reg = indice.find(r => (ch.nome && r.nome === ch.nome) || ch.siglas.some(g => r.siglas.includes(g) || r.nome === g) || r.siglas.includes(ch.nome));
    let alvo = reg && reg.alvo;
    if (alvo) {
      alvo.argumentos = [...(alvo.argumentos || []), ...((x.argumentos || []).filter(g => !(alvo.argumentos || []).some(h => String(h.tese).slice(0, 60) === String(g.tese).slice(0, 60))))];
      reg.siglas.push(...ch.siglas);
      if (String(x.ator).length > String(alvo.ator).length && !/,/.test(x.ator)) alvo.ator = x.ator;   // fica o nome mais completo
      if (x.posicao && alvo.posicao && String(x.posicao).toLowerCase() !== String(alvo.posicao).toLowerCase()) divergentes.push(`${alvo.ator}: "${alvo.posicao}" numa busca e "${x.posicao}" em outra; ficou a primeira.`);
    }
    else { alvo = { ...x }; atores.push(alvo); indice.push({ nome: ch.nome, siglas: ch.siglas, alvo }); }
    if (antigo) mapa2[k].set(antigo, alvo);
  } });
  const mapa = mapa2;
  atores.forEach((x, i) => { x.id = `Q${i + 1}`; });
  const pal = t => new Set((String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z]{5,}/g) || []));
  const contr = [];
  listas.forEach((p, k) => { for (const c of (p && Array.isArray(p.controversias) ? p.controversias : [])) {
    if (!c || !c.questao) continue;
    const ids = l => [...new Set((Array.isArray(l) ? l : []).map(id => mapa[k].get(String(id))).filter(Boolean).map(x => x.id))];
    const nova = { questao: c.questao, favor: ids(c.favor), contra: ids(c.contra) }, pn = pal(c.questao);
    const igual = contr.find(o => { const po = pal(o.questao); let n = 0; for (const w of pn) if (po.has(w)) n++; return pn.size >= 3 && n / Math.min(pn.size, po.size) >= 0.6; });
    if (igual) { igual.favor = [...new Set([...igual.favor, ...nova.favor])]; igual.contra = [...new Set([...igual.contra, ...nova.contra])]; }
    else contr.push(nova);
  } });
  contr.forEach((c, i) => { c.id = `D${i + 1}`; });
  return { atores, controversias: contr, avisos: [...listas.flatMap(p => (p && Array.isArray(p.avisos) ? p.avisos : [])), ...divergentes.map(d => `Posição divergente entre as buscas — ${d}`)] };
}

function pe5AplicarRevisao(doc, correcoes, acrescimos) {
  const aplicadas = [], ignoradas = [];
  const visita = (o, fn) => { if (Array.isArray(o)) o.forEach((v, i) => { if (typeof v === 'string') o[i] = fn(v); else visita(v, fn); }); else if (o && typeof o === 'object') for (const k of Object.keys(o)) { if (k === 'ev') continue; if (typeof o[k] === 'string') o[k] = fn(o[k]); else visita(o[k], fn); } };
  for (const c of Array.isArray(correcoes) ? correcoes : []) {
    const alvo = String(c?.trecho || '').trim();
    if (alvo.length < 12) { ignoradas.push({ ...c, razao: 'trecho curto demais' }); continue; }
    let n = 0; visita(doc, s => { n += s.split(alvo).length - 1; return s; });
    if (n !== 1) { ignoradas.push({ ...c, razao: n ? 'trecho aparece mais de uma vez' : 'trecho não localizado' }); continue; }
    visita(doc, s => s.includes(alvo) ? s.replace(alvo, () => String(c.novo || '')).replace(/\s{2,}/g, ' ').trim() : s);   // função: "R$" no texto novo não é padrão de substituição
    aplicadas.push({ trecho: alvo.slice(0, 120), novo: String(c.novo || '').slice(0, 200), motivo: String(c.motivo || '') });
  }
  // Acréscimos: frase nova logo depois de um trecho existente, no mesmo bloco, com as referências somadas ao "ev".
  for (const c of Array.isArray(acrescimos) ? acrescimos : []) {
    const alvo = String(c?.depois_de || '').trim(), texto = String(c?.texto || '').replace(/\s+/g, ' ').trim();
    if (alvo.length < 12 || texto.length < 12) { ignoradas.push({ ...c, razao: 'acréscimo sem trecho de apoio ou sem texto' }); continue; }
    let n = 0; visita(doc, s => { n += s.split(alvo).length - 1; return s; });
    if (n !== 1) { ignoradas.push({ ...c, razao: n ? 'trecho de apoio aparece mais de uma vez' : 'trecho de apoio não localizado' }); continue; }
    const achar = (o, bloco) => {
      if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) { if (typeof o[i] === 'string') { if (o[i].includes(alvo)) return { obj: o, k: i, bloco }; } else { const r = achar(o[i], bloco); if (r) return r; } } return null; }
      if (o && typeof o === 'object') { const b = Array.isArray(o.ev) ? o : bloco; for (const k of Object.keys(o)) { if (k === 'ev') continue; if (typeof o[k] === 'string') { if (o[k].includes(alvo)) return { obj: o, k, bloco: b }; } else { const r = achar(o[k], b); if (r) return r; } } }
      return null;
    };
    const onde = achar(doc, null);
    if (!onde) { ignoradas.push({ ...c, razao: 'trecho de apoio não localizado' }); continue; }
    const s0 = onde.obj[onde.k], fim = s0.indexOf(alvo) + alvo.length;
    let antes = s0.slice(0, fim), resto = s0.slice(fim);
    // o trecho de apoio parou no meio da frase: o acréscimo entra depois do ponto final dela
    if (!/[.!?…"”)]$/.test(antes.trim())) { const m = resto.match(/^[^.!?]*[.!?]/); if (m) { antes += m[0]; resto = resto.slice(m[0].length); } else { antes = `${antes.trim()}.`; } }
    onde.obj[onde.k] = `${antes.trim()} ${texto}${resto.trim() ? ` ${resto.trim()}` : ''}`;
    if (onde.bloco) for (const e of (Array.isArray(c.ev) ? c.ev : [])) if (/^(G|[A-Z]{1,2}\d{1,3})$/.test(String(e)) && !onde.bloco.ev.includes(e)) onde.bloco.ev.push(e);
    aplicadas.push({ trecho: `(acréscimo depois de) ${alvo.slice(0, 90)}`, novo: texto.slice(0, 200), motivo: String(c.motivo || '') });
  }
  return { aplicadas, ignoradas };
}

/**
 * ctx: { identificacao, sigla, numero, ano, ementa, idProposicao, docs: [{ rotulo, url, buffer }], disponiveis, temas, hoje, geradoPor, textoEmVotacao }
 *        (coletaPronta: tramitação já coletada — usada nos testes)
 * io:  { chamarModelo({ prompt, pdfBuffers, web, etapa, pensar, buscas, ler }) → { text, truncated, usage, paginas, avisos }, fetchFn, lerPdf(buffer) → texto, onPasso, semWeb }
 */
async function gerarParecerPE5(ctx, io) {
  const R = _pe5Refs();
  const passo = t => { try { io.onPasso && io.onPasso(t); } catch (_) {} };
  const t0 = Date.now(), chamadas = [], hoje = ctx.hoje || new Date();
  const hojeBR = `${String(hoje.getDate()).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}/${hoje.getFullYear()}`;
  const chamar = async (nome, prompt, extra = {}) => {
    const ini = Date.now();
    // `ler`: além de buscar, o modelo abre e lê as páginas (ver chamarIA, em ia-comum.js). `avisos` traz o que o
    // provedor recusou (por exemplo, a ferramenta de leitura), para a nota dizer que a pesquisa foi só de busca.
    // `json`: toda chamada sem busca responde em JSON; o provedor que tem modo de resposta JSON (Gemini) é posto
    // nele, e a sintaxe sai válida na origem. Com busca o Gemini não aceita o modo JSON.
    const r = await io.chamarModelo({ prompt, pdfBuffers: extra.pdfBuffers || [], web: !!extra.web, etapa: nome, pensar: extra.pensar || 'medio', buscas: extra.buscas || 0, ler: !!extra.ler, json: !extra.web });
    chamadas.push({ nome, prompt: prompt.length, resposta: (r.text || '').length, truncada: !!r.truncated, web: !!extra.web, ms: Date.now() - ini, tokens: r.usage || null,
      ...(extra.web ? { buscas: (r.buscas || []).length, paginas: (r.paginas || []).length } : {}), ...((r.avisos || []).length ? { avisos: r.avisos } : {}) });
    return r;
  };
  // O JSON da resposta. Se nem o conserto do programa (pe5ExtrairJson) der conta, uma chamada de raciocínio baixo
  // conserta só a sintaxe, em vez de descartar a resposta e tudo o que veio antes dela. Resposta truncada não tem
  // conserto: falta conteúdo, não sintaxe.
  const jsonDe = async (nome, r) => {
    const j = pe5ExtrairJson(r && r.text);
    if (j && typeof j === 'object') return j;
    if (!r || r.truncated || !String(r.text || '').trim()) return null;
    try {
      passo(`consertando o formato da resposta (${nome})…`);
      const rr = await chamar(`${nome}-reparo`, pe5PromptReparoJson(r.text), { pensar: 'baixo' });
      const j2 = rr && !rr.truncated ? pe5ExtrairJson(rr.text) : null;
      return j2 && typeof j2 === 'object' ? j2 : null;
    } catch (_) { return null; }
  };
  // RETOMADA (15/12/2026). Cada etapa cara (a leitura, as pesquisas, cada redação) é guardada assim que sai
  // (io.salvarEtapa); se a geração cair depois, a seguinte (ctx.retomada) começa da etapa que faltou, sem pagar de
  // novo as anteriores. As chamadas da tentativa anterior entram no consumo, marcadas.
  const ret = (ctx.retomada && typeof ctx.retomada === 'object') ? ctx.retomada : {};
  const retomadas = [];
  for (const c of Array.isArray(ret.chamadas) ? ret.chamadas : []) if (c && c.nome) chamadas.push({ ...c, anterior: true });
  const guardar = async (nome, dados) => {
    if (typeof io.salvarEtapa !== 'function') return;
    try { await io.salvarEtapa(nome, dados, chamadas.filter(c => c)); } catch (_) { /* a geração segue; só não poderá ser retomada desta etapa */ }
  };
  // Executa a etapa, ou devolve a que já estava guardada. `fazer` devolve { falhou: resposta } quando não deu certo:
  // isso não é guardado.
  const etapa = async (nome, fazer) => {
    if (ret[nome] !== undefined && ret[nome] !== null) { retomadas.push(nome); return ret[nome]; }
    const v = await fazer();
    // `_incompleta` (22/12/2026): a pesquisa em que alguma busca FALHOU serve a esta nota (com o aviso), mas não é
    // guardada como pronta. Era: a cota acabou no meio das buscas, a pesquisa vazia ficou no rascunho, e a retomada
    // fechou a nota sem nenhum ator e nenhum país. As buscas que voltaram têm registro próprio e são reaproveitadas.
    const incompleta = !!(v && v._incompleta);
    if (incompleta) delete v._incompleta;
    if (v && !v.falhou && !incompleta) await guardar(nome, v);
    return v;
  };
  // Uma chamada que devolve JSON, como etapa.
  const etapaJson = (nome, prompt, extra) => etapa(nome, async () => { const r = await chamar(nome, prompt, extra); const j = await jsonDe(nome, r); return j || { falhou: r }; });

  // --- programa: documentos ---
  passo('lendo os documentos…');
  const documentos = [];
  for (const d of ctx.docs || []) {
    try { documentos.push({ rotulo: d.rotulo, url: d.url || '', texto: String(await io.lerPdf(d.buffer) || ''), buffer: d.buffer }); }
    catch (e) { documentos.push({ rotulo: d.rotulo, url: d.url || '', texto: '', erro: e.message, buffer: d.buffer }); }
  }
  const legiveis = documentos.filter(d => d.texto.trim().length >= 400);
  if (!legiveis.length) return { erro: 'Nenhum documento legível: o parecer não é gerado sem texto.', chamadas };
  const inventario = R.pe5Inventario(documentos, ctx.disponiveis || []);
  const textoEmVotacao = ctx.textoEmVotacao || documentos[0].rotulo;

  // --- programa: tramitação e câmbio ---
  passo('levantando tramitação, votações e bancada…');
  let coleta = ctx.coletaPronta || null;   // os testes entregam a coleta gravada
  if (!coleta && ctx.idProposicao && io.fetchFn) { try { coleta = await R.pe5ColetarTramitacao(ctx.idProposicao, io.fetchFn, { hoje, ano: ctx.ano }); } catch (e) { coleta = null; } }
  if (coleta && ctx.pauta) coleta.pauta = ctx.pauta;       // a pauta do SisPode em que a matéria está
  if (coleta && !coleta.mapa) { try { coleta.mapa = R.pe5MapaVotos(coleta); } catch (_) { /* sem mapa */ } }
  const cambio = io.fetchFn ? await pe5Cambio(io.fetchFn) : null;

  // --- IA 1: leitura ---
  const todas = R.sugerirEspecialistas({ temas: ctx.temas || [], ementa: `${ctx.ementa || ''}`, textoEmendas: documentos.map(d => d.rotulo).join(' ') });
  const lentes = todas.filter(l => l.confianca !== 'baixa');
  // Lente federativa: a ementa raramente fala em Estados e Municípios; o texto em votação, sim.
  if (!lentes.some(l => l.chave === 'federativo')) {
    // conta PASSAGENS (menções a mais de 300 caracteres uma da outra): "Estados, Distrito Federal e Municípios" numa frase é uma só
    let n = 0, ultima = -1000;
    for (const m of String(legiveis[0]?.texto || '').matchAll(/(?:Estados?|Munic[íi]pios?|Distrito Federal|entes? federa(?:dos?|tivos?))(?![a-zà-ú])/g)) if (m.index - ultima > 300) { n++; ultima = m.index; }
    const e = (R.ESPECIALISTAS || []).find(x => x.chave === 'federativo');
    if (e && n >= 3) lentes.splice(Math.min(2, lentes.length), 0, { chave: e.chave, ordem: e.ordem, rotulo: e.rotulo, transversal: false, confianca: 'alta', gatilhos: [], motivo: `${n} passagens do texto em votação tratam de Estados, Distrito Federal ou Municípios`, perguntas: e.perguntas.length });
  }
  passo(`lendo o texto com ${lentes.length} roteiros de especialista…`);
  const ilegiveis = documentos.filter(d => d.texto.trim().length < 400 && d.buffer).map(d => d.buffer);   // PDF de imagem vai anexado
  // Com mais de um documento a leitura vai em DUAS chamadas, em paralelo: o texto em votação (o que faz, o que
  // muda, os achados) e os documentos de apoio (argumentos, estimativas, emendas, o que ficou sem resposta).
  // Numa chamada só, com nove documentos, a resposta saía resumida demais (ver pe5-prompts.js).
  const baseLeitura = { identificacao: ctx.identificacao, ementa: ctx.ementa, documentos: legiveis, coleta, lentes, catalogo: R.ESPECIALISTAS, textoEmVotacao };
  const duas = legiveis.length >= 2 && ctx.leituraUnica !== true;
  const avisosLeitura = [];
  const lida = await etapa('leitura', async () => {
    let r1, Lbruta;
    const avisos = [];
    if (duas) {
      let r1b = null;
      [r1, r1b] = await Promise.all([
        chamar('leitura', R.pe5PromptLeitura({ ...baseLeitura, parte: 'texto' }), { pensar: 'alto', pdfBuffers: ilegiveis }),
        chamar('leitura-apoio', R.pe5PromptLeitura({ ...baseLeitura, parte: 'apoio' }), { pensar: 'alto', pdfBuffers: ilegiveis }).catch(e => ({ text: '', erro: e.message })),
      ]);
      Lbruta = await jsonDe('leitura', r1);
      const Lb = r1b && r1b.text ? await jsonDe('leitura-apoio', r1b) : null;
      if (Lbruta) {
        if (Lb) Lbruta = pe5JuntarLeituras(Lbruta, Lb);
        else avisos.push(`A leitura dos documentos de apoio (argumentos, estimativas e emendas) ${r1b && r1b.erro ? `falhou: ${r1b.erro}` : r1b && r1b.truncated ? pe5MotivoTruncada(r1b) : 'não devolveu resultado utilizável'}. A nota foi feita só com a leitura do texto em votação.`);
      }
    } else {
      r1 = await chamar('leitura', R.pe5PromptLeitura(baseLeitura), { pensar: 'alto', pdfBuffers: ilegiveis });
      Lbruta = await jsonDe('leitura', r1);
    }
    return Lbruta ? { L: Lbruta, avisos } : { falhou: r1 };
  });
  if (lida.falhou) return { erro: lida.falhou.truncated ? `A leitura veio truncada: ${pe5MotivoTruncada(lida.falhou)}` : 'Não consegui interpretar a leitura do modelo.', etapa: 'leitura', chamadas };
  const Lbruta = lida.L;
  avisosLeitura.push(...(Array.isArray(lida.avisos) ? lida.avisos : []));
  const tr = pe5ConferirTrechos(Lbruta, legiveis, R.pe5Norm);
  const leitura = tr.leitura;
  if (!(leitura.blocos || []).length) return { erro: `A leitura não trouxe nenhum bloco com trecho localizado nos documentos (${tr.recusados.length} recusados). O parecer não é gerado.`, chamadas, trechos: tr };

  // --- programa: lei vigente ---
  passo('lendo a lei em vigor…');
  let lv = { alteracoes: [], avisos: [], textoBase: '', integrais: [] };
  try { lv = await pe5LeiVigente(leitura.alteracoes, io.fetchFn || null, R); } catch (e) { lv.avisos.push(`Lei vigente não lida: ${e.message}`); }

  // --- IA 2-5: pesquisas ---
  let pesquisa = { debate: { atores: [], controversias: [], avisos: [] }, internacional: { jurisdicoes: [], avisos: [] }, contexto: { jurisprudencia: [], normas: [], dados: [], correlatas: [], avisos: [] }, congresso: { historico: [], judicializacao: [], avisos: [] } };
  if (io.semWeb === true) pesquisa.semBusca = true;   // a conferência não cobra mínimos de pesquisa que não houve
  if (io.semWeb !== true) pesquisa = await etapa('pesquisa', async () => {
    // Notícias das agências do Congresso: lidas pelo programa e entregues à busca do debate como fonte já coletada.
    let noticias = [];
    if (io.fetchFn && ctx.sigla && ctx.numero && ctx.ano && typeof R.agenciasBuscarNoticias === 'function') {
      passo('lendo as notícias da Agência Senado e da Agência Câmara sobre a matéria…');
      const fetchTexto = async u => { const r = await io.fetchFn(u); if (!r || !r.ok) throw new Error(`HTTP ${r && r.status}`); return typeof r.text === 'function' ? r.text() : Buffer.from(await r.arrayBuffer()).toString('utf8'); };
      try { noticias = await R.agenciasBuscarNoticias({ sigla: ctx.sigla, numero: ctx.numero, ano: ctx.ano, idCamara: ctx.idProposicao || coleta?.proposicao?.id }, fetchTexto); } catch (_) { noticias = []; }
    }
    const M = R.PE5_MIN_PESQUISA;
    // PISTAS (25/11/2026): antes de buscar, o modelo lista onde procurar — países, decisões e atores prováveis. Nada
    // disso vai para a nota: as pistas entram nos pedidos de busca, que só registram o que uma página lida confirmar.
    // Se a chamada falhar, a pesquisa segue sem pistas.
    passo('listando onde procurar: países, decisões e atores a conferir…');
    // Cada requisição da pesquisa é guardada assim que sai (16/12/2026): as pistas, cada uma das sete buscas e cada
    // rodada complementar. Se a geração cair no meio da pesquisa, a retomada reaproveita o que já tinha voltado.
    const vp = await etapa('pesquisa-pistas', async () => {
      try { const rp = await chamar('pesquisa-pistas', R.pe5PromptPistas({ identificacao: ctx.identificacao, ementa: ctx.ementa, leitura, coleta, hoje: hojeBR }), { pensar: 'medio' }); const pl = R.pe5PistasLimpar(pe5ExtrairJson(rp.text)); return { pistas: R.pe5PistasVazias(pl) ? null : pl }; }
      catch (_) { return { falhou: true }; }
    });
    const pistas = (vp && !vp.falhou && vp.pistas) || null;
    passo('pesquisando o debate, a experiência de outros países, o contexto jurídico e o histórico no Congresso…');
    const base = { identificacao: ctx.identificacao, ementa: ctx.ementa, leitura, coleta, hoje: hojeBR, noticias, pistas };
    // Cada pesquisa busca E LÊ as páginas (`ler`), com até doze buscas e doze páginas por chamada (eram trinta e 25 no
    // primeiro dia; baixou porque são sete pesquisas em paralelo e as rodadas complementares cobrem o que faltar): a NTA é feita para matéria complexa e não
    // tem teto de custo (decisão de 25/11/2026). Com cinco buscas por chamada e sem abrir página, a do PL 4675/2025
    // saiu com dois países e nenhuma decisão judicial.
    const avisosLeitura = new Set();
    const uma = async (nome, prompt, grupos) => {
      const v = await etapa(nome, async () => {
        try { const r = await chamar(nome, prompt, { web: true, pensar: 'medio', buscas: 12, ler: true }); const j = await jsonDe(nome, r); if (!j) return { falhou: true, avisos: [`A pesquisa (${nome}) não devolveu resultado utilizável.`], avisosPaginas: r.avisos || [] }; return { ...(await pe5LimparPesquisa(j, grupos, io.fetchFn || null)), avisosPaginas: r.avisos || [] }; }
        catch (e) { return { falhou: true, avisos: [`A pesquisa (${nome}) falhou: ${e.message}`] }; }
      });
      // os avisos de leitura de página vão junto com a busca guardada (a retomada também os mostra)
      const { avisosPaginas, ...resto } = v || {};
      for (const a of Array.isArray(avisosPaginas) ? avisosPaginas : []) avisosLeitura.add(a);
      return resto;
    };
    // O debate vai em QUATRO buscas, uma por grupo de atores, cada uma com os dois lados (ver PE5_GRUPOS_DEBATE).
    // Numa busca só, o modelo voltava com 11 atores onde havia mais de 20; em duas (apoio e crítica), entidades,
    // entes e sociedade civil ficavam com dois ou três nomes (NTA do PLP 299/2026, 21 e 22/11/2026).
    const grupos = Object.keys(R.PE5_GRUPOS_DEBATE || { politica: 1, economia: 1, federacao: 1, sociedade: 1 });
    const nomeDebate = g => (g === 'politica' ? 'pesquisa-debate' : `pesquisa-debate-${g}`);
    const [debates, intl, cx, cg] = await Promise.all([
      Promise.all(grupos.map(g => uma(nomeDebate(g), R.pe5PromptDebate({ ...base, foco: g }), { atores: 'Q' }).then(r => ({ ...r, grupo: (R.PE5_GRUPOS_DEBATE?.[g]?.rotulo) || g })))),
      uma('pesquisa-internacional', R.pe5PromptInternacional(base), { jurisdicoes: 'W' }),
      uma('pesquisa-contexto', R.pe5PromptContexto(base), { jurisprudencia: 'R', normas: 'M', dados: 'F', correlatas: 'K', documentos_base: 'Y', alcance: 'Z' }),
      uma('pesquisa-congresso', R.pe5PromptCongresso(base), { historico: 'H', judicializacao: 'L' }),
    ]);
    let buscaFalhou = [...debates, intl, cx, cg].some(x => x && x.falhou);
    let deb = pe5JuntarDebates(...debates);
    // MÍNIMOS (PE5_MIN_PESQUISA: seis países, seis decisões, vinte atores com cinco de cada lado), mais um país de
    // modelo oposto e a origem das leis alteradas. Abaixo deles, a chamada complementar pede só o que falta, em até
    // três rodadas; para antes se nada faltar ou se a rodada não trouxer nada novo. O que ainda faltar no fim sai
    // como aviso na conferência da nota. Histórico: o país oposto e a origem da lei entraram em 22/11/2026 (a NTA do
    // PLP 299/2026 ficou sem os Estados Unidos e sem o PLP 93/2023); os atores e as rodadas, em 25/11/2026.
    const chv = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const soma = (lista, novos, pref, chave) => pe5SomarPesquisa(lista, novos, pref, chave);
    const rotulos = Object.values(R.PE5_GRUPOS_DEBATE || {}).map(g => g.rotulo);
    intl.jurisdicoes = intl.jurisdicoes || []; cx.jurisprudencia = cx.jurisprudencia || []; cg.historico = cg.historico || [];
    for (let rodada = 1; rodada <= M.rodadas; rodada++) {
      const semContraste = !intl.jurisdicoes.some(R.pe5EhContraste);
      const faltaOrigens = R.pe5OrigensFaltantes(R.pe5LeisAlteradas(leitura, { anoRef: hoje.getFullYear() }), cg.historico).map(l => l.lei);
      const F = R.pe5FaltasPesquisa({ paises: intl.jurisdicoes.length, decisoes: cx.jurisprudencia.length, atores: deb.atores, semContraste, faltaOrigens });
      if (!F.alguma) break;
      passo(rodada === 1 ? 'completando a pesquisa (o que ficou abaixo do mínimo ou faltou)…' : `completando a pesquisa (${rodada}ª tentativa)…`);
      const eixos = Array.isArray(intl.eixos) ? intl.eixos : [];
      const comp = await uma(rodada === 1 ? 'pesquisa-complementar' : `pesquisa-complementar-${rodada}`, R.pe5PromptComplementar({ ...base, rodada, faltaPaises: F.paises, faltaDecisoes: F.decisoes,
        jaPaises: intl.jurisdicoes.map(j => j.lugar), jaDecisoes: cx.jurisprudencia.map(j => `${j.tribunal || ''} ${j.processo || ''}`.trim()), eixosSemPais: eixos.filter(e => !intl.jurisdicoes.some(j => String(j.eixo || '') === e)), faltaContraste: F.contraste, faltaOrigens: F.origens,
        faltaAtores: F.atores, faltaFavor: F.favor, faltaContra: F.contra, jaAtores: deb.atores.map(a => a.ator) }), { jurisdicoes: 'W', jurisprudencia: 'R', historico: 'H', atores: 'Q' });
      if (rodada === M.rodadas && comp.falhou) buscaFalhou = true;
      const antes = intl.jurisdicoes.length + cx.jurisprudencia.length + cg.historico.length + deb.atores.length;
      intl.jurisdicoes = soma(intl.jurisdicoes, comp.jurisdicoes, 'W', j => chv(`${j.lugar} ${j.norma || ''}`));
      // "ADI 4.874" e "ADI 4874" são a mesma decisão: o ponto de milhar sai antes de comparar
      cx.jurisprudencia = soma(cx.jurisprudencia, comp.jurisprudencia, 'R', j => chv(String(j.processo || '').replace(/(\d)\.(?=\d)/g, '$1')));
      cg.historico = soma(cg.historico, comp.historico, 'H', h => chv(h.proposicao));
      // Ator novo entra pelo mesmo caminho das buscas do debate: quem já estava (com outro nome ou sigla) não é contado de novo.
      const novos = (comp.atores || []).filter(a => a && a.ator).map(a => ({ ...a, id: '', grupo: rotulos.includes(a.grupo) ? a.grupo : (rotulos.find(g => chv(g) === chv(a.grupo)) || 'Outros') }));
      if (novos.length) deb = pe5JuntarDebates(deb, { atores: novos, controversias: [], avisos: [] });
      intl.avisos = [...(intl.avisos || []), ...(comp.avisos || [])];
      // A rodada PROCUROU e não achou nada novo: insistir com o mesmo pedido não muda. Rodada que FALHOU (tempo
      // esgotado, resposta que não se lê) não procurou nada: a seguinte ainda vale a tentativa.
      if (!comp.falhou && intl.jurisdicoes.length + cx.jurisprudencia.length + cg.historico.length + deb.atores.length === antes) break;
    }
    if (avisosLeitura.size) deb.avisos = [...(deb.avisos || []), ...avisosLeitura];
    pesquisa = { debate: { atores: [], controversias: [], ...deb }, internacional: { jurisdicoes: [], ...intl }, contexto: { jurisprudencia: [], normas: [], dados: [], correlatas: [], ...cx }, congresso: { historico: [], judicializacao: [], ...cg } };
    if (!Array.isArray(pesquisa.debate.controversias)) pesquisa.debate.controversias = [];
    pesquisa.debate.controversias.forEach((c, i) => { if (c && !c.id) c.id = `D${i + 1}`; });
    pesquisa.noticias = noticias.map(n => ({ casa: n.casa, veiculo: n.veiculo, titulo: n.titulo, data: n.data, url: n.url }));
    if (buscaFalhou) pesquisa._incompleta = true;   // só para a etapa: sai antes de a nota usar (ver `etapa`)
    return pesquisa;
  });

  // --- programa: o partido e a matéria (depois da pesquisa, que diz quais são as proposições correlatas) ---
  if (coleta && !coleta.partido && io.fetchFn && coleta.proposicao?.id) {
    passo('levantando a atuação da bancada na matéria e em proposições correlatas…');
    const correlatas = [...(pesquisa.contexto.correlatas || []).map(k => k.proposicao), ...(pesquisa.congresso.historico || []).filter(h => !/senado/i.test(h.casa || '')).map(h => h.proposicao)];
    try { coleta.partido = await R.pe5ColetarPartido(coleta, { palavras: Array.isArray(leitura.termos_de_busca) ? leitura.termos_de_busca : [], correlatas }, io.fetchFn); }
    catch (e) { coleta.partido = { avisos: [`atuação da bancada não levantada: ${e.message}`], projetos: [], acessorias: [], votacoesCorrelatas: [], autoresDaMateria: [] }; }
  }

  // --- IA 6-7: redação ---
  const baseRed = { identificacao: ctx.identificacao, hoje: hojeBR, leitura, pesquisa, coleta, alteracoes: lv.alteracoes, cambio };
  // Quatro chamadas, cada uma com as seções dela (ver pe5-prompts.js): a matéria e o debate em paralelo; depois
  // a análise, que lê a primeira metade; por último os caminhos e a abertura, que leem tudo.
  passo('redigindo a matéria, o debate e a experiência internacional…');
  const falhou = (r, oQue, nome) => ({ erro: r && r.truncated ? `${oQue} veio truncada: ${pe5MotivoTruncada(r)}` : `Não consegui interpretar ${oQue.charAt(0).toLowerCase() + oQue.slice(1)}.`, etapa: nome, chamadas });
  // "Quem se posicionou e como" tem chamada própria (redacao-1c), sem teto total: o tamanho é o número de atores.
  // allSettled: uma chamada que cai não leva as outras duas — as que saíram ficam guardadas para a retomada.
  const r1s = await Promise.allSettled([
    etapaJson('redacao-1', R.pe5PromptRedacao1({ ...baseRed, parte: 'materia' }), { pensar: 'alto' }),
    etapaJson('redacao-1b', R.pe5PromptRedacao1({ ...baseRed, parte: 'debate' }), { pensar: 'alto' }),
    etapaJson('redacao-1c', R.pe5PromptRedacao1({ ...baseRed, parte: 'quem' }), { pensar: 'alto' }),
  ]);
  for (const x of r1s.slice(0, 2)) if (x.status === 'rejected') throw x.reason;
  const [j5, j5b] = r1s.slice(0, 2).map(x => x.value);
  const j5c = r1s[2].status === 'fulfilled' ? r1s[2].value : { falhou: { text: '', erro: String(r1s[2].reason && r1s[2].reason.message || r1s[2].reason) } };
  if (j5.falhou) return falhou(j5.falhou, 'A redação da matéria', 'redacao-1');
  if (j5b.falhou) return falhou(j5b.falhou, 'A redação do debate', 'redacao-1b');
  // "Quem se posicionou e como" não tem teto e pode vir truncada com muitos atores: a nota segue sem a seção, com
  // aviso na conferência, em vez de perder a leitura, as pesquisas e as outras redações.
  const avisosRedacao = [];
  if (j5c.falhou) avisosRedacao.push(`"Quem se posicionou e como" não foi redigida: ${j5c.falhou.erro ? `a chamada falhou (${j5c.falhou.erro})` : j5c.falhou.truncated ? `a resposta veio truncada (${pe5MotivoTruncada(j5c.falhou)})` : 'a resposta do modelo não pôde ser interpretada'}. A nota saiu sem os parágrafos de posição; o quadro de tendência, que é do programa, foi mantido. Gere de novo para obter a seção.`);
  const quem = (!j5c.falhou && j5c.quem) || {};
  const parte1 = { materia: j5.materia || {}, debate: { ...(j5b.debate || {}), posicoes: Array.isArray(quem.posicoes) ? quem.posicoes : (j5c?.debate?.posicoes || j5b.debate?.posicoes || []), sintese: quem.sintese || null }, internacional: j5b.internacional || {} };
  passo('redigindo a análise técnica…');
  // A lei em vigor vai inteira à análise e à revisão: é o que permite ao modelo dizer "a lei atual já tem regra
  // parecida" a partir do texto, e não de memória. Entrada é a parte barata da chamada.
  const leiIntegral = (lv.integrais || []).map(x => `<<<${x.norma} — ${x.origem}>>>\n${String(x.texto).slice(0, 160000)}`).join('\n\n').slice(0, 320000);
  const j6 = await etapaJson('redacao-2', R.pe5PromptRedacao2({ ...baseRed, parte1, leiIntegral, parte: 'analise' }), { pensar: 'alto' });
  if (j6.falhou) return falhou(j6.falhou, 'A redação da análise', 'redacao-2');
  passo('redigindo os caminhos e a abertura…');
  const j6b = await etapaJson('redacao-2b', R.pe5PromptRedacao2({ ...baseRed, parte1, analise: j6.analise || {}, parte: 'caminhos' }), { pensar: 'alto' });
  if (j6b.falhou) return falhou(j6b.falhou, 'A redação dos caminhos e da abertura', 'redacao-2b');
  const parte2 = { analise: j6.analise || {}, caminhos: j6b.caminhos || {}, abertura: j6b.abertura || {} };
  const doc = { materia: parte1.materia || {}, debate: parte1.debate || {}, internacional: parte1.internacional || {}, analise: parte2.analise || {}, caminhos: parte2.caminhos || {}, abertura: parte2.abertura || {} };

  // --- IA 8: revisão ---
  // A conferência do programa corre ANTES da revisão, e o que ela aponta vai ao revisor para ser corrigido na
  // mesma chamada (número sem base, ausência sem escopo, repetição, item lido e não usado). Antes, a conferência
  // só avisava: a NTA do PLP 299/2026 saiu com quatro ressalvas que ninguém consertou.
  const montar = () => ({
    versao: 5, materia: ctx.identificacao, sigla: ctx.sigla || '', ementa: ctx.ementa || coleta?.proposicao?.ementa || '', textoAnalisado: textoEmVotacao,
    geradoEm: hoje.toISOString(), geradoPor: ctx.geradoPor || '',
    coleta, cambio, inventario, leitura, pesquisa, doc, alteracoes: lv.alteracoes, avisosLei: lv.avisos, revisao: { aplicadas: [], ignoradas: [], observacoes: [] },
    trechos: { conferidos: tr.conferidos, recusados: tr.recusados },
    base: { documentos: legiveis.map(d => d.texto).join('\n'), lei: (lv.integrais || []).map(x => x.texto).join('\n') || lv.textoBase },
  });
  let revisao = { aplicadas: [], ignoradas: [], observacoes: [] };
  if (io.semRevisao !== true) {
    passo('revisão: conferindo o texto e corrigindo o que o programa apontou…');
    try {
      let apontamentos = [];
      try { apontamentos = (R.pe5Conferir(montar(), { hoje }).itens || []).filter(i => !i.ok && i.detalhe && PE5_RE_APONTAMENTO_CORRIGIVEL.test(i.teste)).map(i => `${i.teste}: ${i.detalhe}`.slice(0, 900)); } catch (_) { /* a revisão segue sem os apontamentos */ }
      const r7 = await chamar('revisao', R.pe5PromptRevisao({ ...baseRed, doc, leiIntegral, apontamentos }), { pensar: 'medio' });
      const j = (await jsonDe('revisao', r7)) || {};
      revisao = { ...pe5AplicarRevisao(doc, j.correcoes, j.acrescimos), apontamentos: apontamentos.length, observacoes: (Array.isArray(j.observacoes) ? j.observacoes : []).filter(x => typeof x === 'string').slice(0, 12) };
    } catch (e) { revisao.observacoes.push(`A revisão não rodou: ${e.message}`); }
  }

  // --- programa: conferência ---
  passo('conferindo…');
  const p = {
    versao: 5, materia: ctx.identificacao, sigla: ctx.sigla || '', ementa: ctx.ementa || coleta?.proposicao?.ementa || '', textoAnalisado: textoEmVotacao,
    geradoEm: hoje.toISOString(), geradoPor: ctx.geradoPor || '',
    coleta, cambio, inventario, leitura, pesquisa, doc, alteracoes: lv.alteracoes, avisosLei: lv.avisos, revisao,
    lentes: lentes.map(l => ({ ordem: l.ordem, rotulo: l.rotulo, motivo: l.motivo, chave: l.chave })),
    trechos: { conferidos: tr.conferidos, recusados: tr.recusados },
    base: { documentos: legiveis.map(d => d.texto).join('\n'), lei: (lv.integrais || []).map(x => x.texto).join('\n') || lv.textoBase },
    chamadas, duracaoMs: Date.now() - t0,
  };
  p.conferencia = R.pe5Conferir(p, { hoje });
  for (const a of avisosRedacao) p.conferencia.itens.push({ teste: 'Redação de "Quem se posicionou e como"', ok: false, detalhe: a, critico: true });
  for (const a of avisosLeitura) p.conferencia.itens.push({ teste: 'Leitura dos documentos de apoio', ok: false, detalhe: a, critico: false });
  for (const a of lv.avisos) p.conferencia.itens.push({ teste: 'Leitura da lei em vigor', ok: false, detalhe: a, critico: false });
  for (const o of revisao.observacoes) p.conferencia.itens.push({ teste: 'Observação da revisão', ok: false, detalhe: o, critico: false });
  const tok = chamadas.reduce((s, c) => ({ entrada: s.entrada + (c.tokens?.entrada || 0), saida: s.saida + (c.tokens?.saida || 0), raciocinio: s.raciocinio + (c.tokens?.raciocinio || 0), total: s.total + (c.tokens?.total || 0) }), { entrada: 0, saida: 0, raciocinio: 0, total: 0 });
  p.consumo = { ...tok, chamadas: chamadas.length, minutos: Math.round((Date.now() - t0) / 6000) / 10, ...(retomadas.length ? { retomadas, anteriores: chamadas.filter(c => c.anterior).length } : {}) };
  // A base inteira (dezenas de milhares de caracteres) serviu à conferência; não vai para o Firebase.
  delete p.base;
  return p;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { gerarParecerPE5, pe5ExtrairJson, pe5RepararJson, pe5PromptReparoJson, pe5ConferirTrechos, pe5JuntarLeituras, pe5JuntarDebates, pe5SomarPesquisa, pe5MotivoTruncada, pe5Cambio, pe5LeiVigente, pe5LimparPesquisa, pe5AplicarRevisao };
}
