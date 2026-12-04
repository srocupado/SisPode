// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// Relatório das votações nominais da sessão, em PDF — pedido de 04/12/2026.
//
// Encerrada a Ordem do Dia, o bot pergunta ao administrador se gera o
// relatório; com o sim, o PDF vai ao grupo do Plenário. É o resumo da sessão
// para a Liderança: como votou a bancada do Podemos em relação ao Governo
// (indicadores e uma linha por votação) e a relação nominal — o voto de cada
// deputado em cada votação. Na identidade do print do bot (imagem-svg.js).
// A 1ª versão trazia também uma página com o print de cada votação; a pedido,
// ficou só o relatório (os prints já vão ao grupo na hora de cada votação).
//
// Só DADOS, sem texto de análise. Tudo sai do que o monitor já grava a cada
// nominal encerrada (/bot/monitor_sessao/{evento}/prints): placar geral, voto
// de cada deputado do Podemos e a orientação do Governo. Nenhuma consulta nova.
//
// As contas:
//  · votantes = quem votou Sim, Não, Abstenção ou Obstrução (Art. 17 e ausentes
//    ficam fora);
//  · alinhamento ao Governo = votos iguais à orientação do Governo ÷ votantes,
//    só nas votações em que o Governo orientou Sim, Não ou Obstrução
//    ("Liberado" ou sem orientação não entra na conta);
//  · coesão = votos na posição majoritária da bancada ÷ votantes (a mesma
//    referência da legenda do print: a maioria da bancada, não a orientação);
//  · presença = votantes ÷ bancada.

const { votoClass } = require('./imagem-svg');

const EFETIVAS = ['sim', 'nao', 'abstencao', 'obstrucao'];
const ROTULO = { sim: 'Sim', nao: 'Não', abstencao: 'Abstenção', obstrucao: 'Obstrução', art17: 'Art. 17', ausente: 'Ausente' };
// Paleta do print (imagem-svg.js).
const COR = {
  fundo: '#0c1619', card: '#122226', cardClaro: '#16292e', faixa: '#173035',
  borda: 'rgba(255,255,255,0.07)', divisor: 'rgba(255,255,255,0.10)',
  texto: '#e8eef0', dim: '#7d949b', teal: '#14b8a6', tealClaro: '#2dd4bf',
  sim: '#3ad97d', nao: '#f05454', abstencao: '#f0c040', art17: '#6eaaff', obstrucao: '#c084fc', ausente: '#8a9ba1',
};

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const pctTxt = v => (v === null || v === undefined ? '—' : `${v}%`);
const brData = iso => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

/** A orientação do Governo como classe de voto; null = não entra na conta ("Liberado", vazio). */
function classeDaOrientacao(o) {
  const c = votoClass(String(o || '').trim());
  return ['sim', 'nao', 'obstrucao'].includes(c) ? c : null;
}

/** Os prints gravados pelo monitor ({ id: { ts, placar } }) em ordem de votação. */
function ordenarPrints(prints) {
  return Object.entries(prints || {})
    .filter(([, p]) => p && p.placar && Array.isArray(p.placar.bancada) && p.placar.bancada.length)
    .map(([id, p]) => ({ id, ts: p.ts || 0, placar: p.placar }))
    .sort((a, b) => a.ts - b.ts || String(a.id).localeCompare(String(b.id)));
}

/**
 * As métricas da sessão: por votação, o total e por deputado.
 * @param {Array<{id, ts, placar}>} votacoes (de ordenarPrints)
 */
function metricas(votacoes) {
  const porDeputado = new Map();
  const linhas = votacoes.map((v, k) => {
    const b = v.placar.bancada || [];
    const cont = { sim: 0, nao: 0, abstencao: 0, obstrucao: 0, art17: 0, ausente: 0 };
    for (const d of b) cont[d.classe in cont ? d.classe : 'ausente']++;
    const votantes = EFETIVAS.reduce((s, c) => s + cont[c], 0);
    const gov = classeDaOrientacao(v.placar.orientGoverno);
    // posição majoritária da bancada; empate = sem maioria
    const ordem = EFETIVAS.map(c => [c, cont[c]]).sort((x, y) => y[1] - x[1]);
    const maioria = votantes && ordem[0][1] > ordem[1][1] ? ordem[0][0] : null;
    const comGoverno = gov ? cont[gov] : null;
    for (const d of b) {
      const chave = `${d.nome}|${d.siglaUf || ''}`;
      const r = porDeputado.get(chave) || { nome: d.nome, uf: d.siglaUf || '', votou: 0, ausencias: 0, art17: 0, com: 0, contra: 0, votos: [] };
      const cls = d.classe in cont ? d.classe : 'ausente';
      r.votos[k] = cls;
      if (cls === 'ausente') r.ausencias++;
      else if (cls === 'art17') r.art17++;
      else {
        r.votou++;
        if (gov) { if (cls === gov) r.com++; else r.contra++; }
      }
      porDeputado.set(chave, r);
    }
    return {
      n: k + 1, id: v.id, descricao: v.placar.descricao || 'Votação', hora: v.placar.hora || '',
      orientGoverno: String(v.placar.orientGoverno || '').trim(), gov,
      cont, bancada: b.length, votantes, maioria,
      comGoverno, contraGoverno: gov ? votantes - cont[gov] : null,
      alinhamento: gov ? pct(cont[gov], votantes) : null,
      coesao: maioria ? pct(cont[maioria], votantes) : null,
      presenca: pct(votantes, b.length - cont.art17),
      maioriaComGoverno: gov && maioria ? maioria === gov : null,
      global: v.placar.global || {}, quorum: v.placar.quorum || 0,
    };
  });

  const comOrient = linhas.filter(l => l.gov);
  const soma = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);
  const total = {
    votacoes: linhas.length,
    comOrientacao: comOrient.length,
    alinhamento: pct(soma(comOrient, l => l.comGoverno), soma(comOrient, l => l.votantes)),
    votosCom: soma(comOrient, l => l.comGoverno), votosContra: soma(comOrient, l => l.contraGoverno),
    maioriaComGoverno: comOrient.filter(l => l.maioriaComGoverno === true).length,
    comMaioria: comOrient.filter(l => l.maioriaComGoverno !== null).length,
    coesao: pct(soma(linhas.filter(l => l.maioria), l => l.cont[l.maioria]), soma(linhas.filter(l => l.maioria), l => l.votantes)),
    presenca: pct(soma(linhas, l => l.votantes), soma(linhas, l => l.bancada - l.cont.art17)),
    ausencias: soma(linhas, l => l.cont.ausente),
  };

  const deputados = [...porDeputado.values()].map(r => {
    for (let k = 0; k < linhas.length; k++) if (!r.votos[k]) { r.votos[k] = 'ausente'; r.ausencias++; }   // não estava na bancada do painel naquela votação
    return { ...r, alinhamento: pct(r.com, r.com + r.contra) };
  }).sort((a, b) => (b.alinhamento ?? -1) - (a.alinhamento ?? -1) || b.com - a.com || a.nome.localeCompare(b.nome, 'pt-BR'));

  return { linhas, total, deputados };
}

// ---------- HTML ----------

const CSS = `
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: ${COR.fundo}; color: ${COR.texto};
    font-family: 'DejaVu Sans', Verdana, Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .pg { width: 210mm; height: 297mm; padding: 9mm 11mm 8mm; page-break-after: always; break-after: page; display: flex; flex-direction: column; overflow: hidden; }
  .pg:last-child { page-break-after: auto; break-after: auto; }
  .pg.livre { height: auto; min-height: 297mm; overflow: visible; }
  .topo { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid ${COR.divisor}; padding-bottom: 2.2mm; margin-bottom: 4mm; }
  .topo b { font-size: 9pt; letter-spacing: 1.6px; color: ${COR.tealClaro}; text-transform: uppercase; }
  .topo span { font-size: 8pt; color: ${COR.dim}; }
  h1 { font-size: 16pt; margin: 0 0 1mm; color: ${COR.texto}; }
  .sub { font-size: 9pt; color: ${COR.dim}; margin: 0 0 5mm; }
  h2 { font-size: 8.5pt; letter-spacing: 1.6px; text-transform: uppercase; color: ${COR.tealClaro}; margin: 6mm 0 2.5mm;
    border-bottom: 1px solid ${COR.teal}; padding-bottom: 1.2mm; }
  .cartoes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; }
  .cartao { background: ${COR.card}; border: 1px solid ${COR.borda}; border-radius: 3mm; padding: 4mm 3.5mm 3.5mm; }
  .cartao .v { font-size: 22pt; font-weight: bold; line-height: 1; }
  .cartao .r { font-size: 7.5pt; letter-spacing: 1.2px; text-transform: uppercase; color: ${COR.dim}; margin-top: 2mm; }
  .cartao .o { font-size: 8pt; color: ${COR.texto}; margin-top: 1.6mm; line-height: 1.35; }
  .barra { display: flex; height: 5mm; border-radius: 2.5mm; overflow: hidden; margin: 3mm 0 1.5mm; background: ${COR.faixa}; }
  .barra i { display: block; height: 100%; }
  .leg { font-size: 8pt; color: ${COR.dim}; }
  .leg b { color: ${COR.texto}; font-weight: normal; }
  .leg em { display: inline-block; width: 2.4mm; height: 2.4mm; border-radius: 50%; margin: 0 1.2mm 0 3mm; vertical-align: baseline; }
  table { width: 100%; border-collapse: collapse; font-size: 8.5pt; background: ${COR.card}; border-radius: 3mm; overflow: hidden; }
  th { text-align: left; font-size: 7pt; letter-spacing: 1px; text-transform: uppercase; color: ${COR.dim}; font-weight: bold;
    padding: 2.2mm 2.4mm; border-bottom: 1px solid ${COR.divisor}; }
  td { padding: 1.9mm 2.4mm; border-bottom: 1px solid ${COR.borda}; vertical-align: top; }
  table.dep td { padding: 1.45mm 2.4mm; }
  table.dep td:first-child { white-space: nowrap; }
  table.dep td.v, table.dep th.v { text-align: center; padding-left: .5mm; padding-right: .5mm; width: 7mm; }
  table.dep td.v .pil { margin: 0; }
  table.dep.cheio td.v, table.dep.cheio th.v { width: 4.6mm; padding-left: .2mm; padding-right: .2mm; }
  table.dep.cheio .pil { min-width: 4mm; font-size: 6pt; padding: .3mm .4mm; }
  table.vot { table-layout: fixed; }
  th { white-space: nowrap; }
  tr:last-child td { border-bottom: 0; }
  tr { break-inside: avoid; page-break-inside: avoid; }
  thead { display: table-header-group; }
  td.n, th.n { text-align: right; white-space: nowrap; }
  td.c, th.c { text-align: center; white-space: nowrap; }
  .sim { color: ${COR.sim}; } .nao { color: ${COR.nao}; } .abstencao { color: ${COR.abstencao}; }
  .obstrucao { color: ${COR.obstrucao}; } .ausente { color: ${COR.ausente}; } .art17 { color: ${COR.art17}; } .dim { color: ${COR.dim}; }
  .pil { display: inline-block; min-width: 5.2mm; text-align: center; font-size: 7pt; font-weight: bold; border-radius: 1.2mm; padding: .4mm 1mm; margin-right: .8mm; color: ${COR.fundo}; }
  .pil.sim { background: ${COR.sim}; } .pil.nao { background: ${COR.nao}; } .pil.abstencao { background: ${COR.abstencao}; }
  .pil.obstrucao { background: ${COR.obstrucao}; } .pil.art17 { background: ${COR.art17}; }
  .pil.ausente { background: transparent; color: ${COR.ausente}; border: 1px solid ${COR.ausente}; }
  .notas { font-size: 7.5pt; color: ${COR.dim}; line-height: 1.5; margin-top: 4mm; }
  .rodape { margin-top: auto; padding-top: 4mm; text-align: center; font-size: 8pt; letter-spacing: 3px; color: ${COR.tealClaro}; font-weight: bold; }
  .rodape small { display: block; letter-spacing: 0; font-weight: normal; color: ${COR.dim}; font-size: 7.5pt; margin-top: 1mm; }
`;

const SIGLA_VOTO = { sim: 'S', nao: 'N', abstencao: 'Ab', obstrucao: 'Ob', art17: '17', ausente: '–' };

function barra(partes) {
  const total = partes.reduce((s, p) => s + p[1], 0) || 1;
  return '<div class="barra">' + partes.filter(p => p[1] > 0)
    .map(([c, n]) => `<i style="width:${(n / total) * 100}%;background:${COR[c]}"></i>`).join('') + '</div>';
}

function paginaDoResumo(m, { dataISO, tipo, sigla }) {
  const t = m.total;
  const corAl = t.alinhamento === null ? COR.dim : COR.tealClaro;
  const cartoes = [
    [pctTxt(t.alinhamento), 'Alinhamento ao Governo', t.comOrientacao
      ? `${t.votosCom} voto(s) com o Governo e ${t.votosContra} em outra posição, em ${t.comOrientacao} votação(ões) com orientação.`
      : 'O Governo não registrou orientação de voto nas votações da sessão.', corAl],
    [t.comMaioria ? `${t.maioriaComGoverno} de ${t.comMaioria}` : '—', 'Maioria da bancada com o Governo',
      'Votações em que a posição majoritária da bancada foi a orientada pelo Governo.', COR.texto],
    [pctTxt(t.coesao), 'Coesão da bancada', 'Votos na posição majoritária da própria bancada, sobre quem votou.', COR.texto],
    [pctTxt(t.presenca), 'Presença nas votações', `${t.ausencias} ausência(s) somadas nas ${t.votacoes} votação(ões).`, COR.texto],
  ].map(([v, r, o, cor]) => `<div class="cartao"><div class="v" style="color:${cor}">${esc(v)}</div><div class="r">${esc(r)}</div><div class="o">${esc(o)}</div></div>`).join('');

  const alinhaBarra = t.comOrientacao
    ? barra([['sim', t.votosCom], ['nao', t.votosContra]]) +
      `<div class="leg"><em style="background:${COR.sim};margin-left:0"></em><b>${t.votosCom}</b> com o Governo<em style="background:${COR.nao}"></em><b>${t.votosContra}</b> em outra posição</div>`
    : '';

  const porVotacao = m.linhas.map(l => `<tr>
    <td class="n dim">${l.n}</td>
    <td>${esc(l.descricao)}${l.hora ? ` <span class="dim">· ${esc(l.hora)}</span>` : ''}</td>
    <td class="c"><span class="sim">${l.global.sim ?? 0}</span> <span class="dim">×</span> <span class="nao">${l.global.nao ?? 0}</span></td>
    <td class="c ${l.gov || 'dim'}">${esc(l.orientGoverno || '—')}</td>
    <td class="c"><span class="sim">${l.cont.sim}</span> <span class="dim">·</span> <span class="nao">${l.cont.nao}</span> <span class="dim">·</span> <span class="abstencao">${l.cont.abstencao + l.cont.obstrucao}</span> <span class="dim">·</span> <span class="ausente">${l.cont.ausente}</span></td>
    <td class="n"><b>${pctTxt(l.alinhamento)}</b></td><td class="n">${pctTxt(l.coesao)}</td><td class="n">${pctTxt(l.presenca)}</td>
  </tr>`).join('');

  const temOrient = t.comOrientacao > 0;
  const porDeputado = m.deputados.map(d => `<tr>
    <td>${esc(d.nome)} <span class="dim">(${esc(d.uf || '?')})</span></td>
    ${d.votos.map(c => `<td class="v"><span class="pil ${c}">${SIGLA_VOTO[c]}</span></td>`).join('')}
    <td class="n">${d.votou}/${m.linhas.length}</td>
    ${temOrient ? `<td class="n sim">${d.com}</td><td class="n nao">${d.contra}</td><td class="n"><b>${pctTxt(d.alinhamento)}</b></td>` : ''}
    <td class="n ausente">${d.ausencias || ''}</td>
  </tr>`).join('');

  return `<section class="pg livre">
    <div class="topo"><b>Resumo da sessão · ${esc(sigla)} × Governo</b><span>${esc(tipo || 'Sessão')} · ${esc(brData(dataISO))}</span></div>
    <h1>A bancada do Podemos em relação ao Governo</h1>
    <p class="sub">${t.votacoes} votação(ões) nominal(is) na sessão de ${esc(brData(dataISO))} · ${t.comOrientacao} com orientação do Governo</p>
    <div class="cartoes">${cartoes}</div>
    ${alinhaBarra}
    <h2>Por votação · a bancada do Podemos</h2>
    <table class="vot"><colgroup><col style="width:6mm"><col><col style="width:21mm"><col style="width:15mm"><col style="width:28mm"><col style="width:21mm"><col style="width:16mm"><col style="width:19mm"></colgroup>
      <thead><tr><th class="n">#</th><th>Votação</th><th class="c">Plenário</th><th class="c">Governo</th><th class="c">Podemos</th>
      <th class="n">Com o Gov.</th><th class="n">Coesão</th><th class="n">Presença</th></tr></thead><tbody>${porVotacao}</tbody></table>
    <p class="notas">
      <b>Plenário</b>: Sim × Não da Casa. <b>Podemos</b>: Sim · Não · Abstenção/Obstrução · Ausentes da bancada.
      <b>Alinhamento ao Governo</b> ("Com o Gov."): votos iguais à orientação do Governo sobre os votos dados (Sim, Não, Abstenção e Obstrução), só nas votações em que o Governo orientou Sim, Não ou Obstrução — "Liberado" e votação sem orientação não entram.
      <b>Coesão</b>: votos na posição majoritária da própria bancada sobre os votos dados. <b>Presença</b>: quem votou sobre a bancada; Art. 17 fica fora das contas.
      Fonte: painel de votação nominal da Câmara dos Deputados, como registrado pelo bot no encerramento de cada votação.
    </p>
  </section>
  <section class="pg livre">
    <div class="topo"><b>Resumo da sessão · ${esc(sigla)} × Governo</b><span>${esc(tipo || 'Sessão')} · ${esc(brData(dataISO))} · relação nominal</span></div>
    <h2 style="margin-top:0">Relação nominal · o voto de cada deputado</h2>
    <table class="dep${m.linhas.length > 14 ? ' cheio' : ''}"><thead><tr><th>Deputado</th>${m.linhas.map(l => `<th class="v">${l.n}</th>`).join('')}<th class="n">Votou</th>
      ${temOrient ? '<th class="n">Com o Gov.</th><th class="n">Outra pos.</th><th class="n">Alinh.</th>' : ''}<th class="n">Ausências</th></tr></thead><tbody>${porDeputado}</tbody></table>
    <p class="notas">
      <b>Como ler.</b> As colunas numeradas são as votações, na ordem do quadro "Por votação": <span class="pil sim">S</span>Sim <span class="pil nao">N</span>Não
      <span class="pil abstencao">Ab</span>Abstenção <span class="pil obstrucao">Ob</span>Obstrução <span class="pil art17">17</span>Art. 17 <span class="pil ausente">–</span>Ausente.
      Deputados ordenados pelo alinhamento ao Governo (do maior para o menor); quem não votou em nenhuma votação com orientação fica ao final.
    </p>
    <div class="rodape">LIDERANÇA DO PODEMOS<small>Câmara dos Deputados · ${esc(brData(dataISO))}</small></div>
  </section>`;
}

/**
 * O HTML do relatório. `sessao`: o nó /bot/monitor_sessao/{evento} (dataISO, tipo, prints).
 * null = a sessão não tem votação nominal registrada.
 */
function htmlRelatorio(sessao, { sigla = 'Podemos' } = {}) {
  const votacoes = ordenarPrints(sessao && sessao.prints);
  if (!votacoes.length) return null;
  const dataISO = sessao.dataISO || votacoes[0].placar.data || '';
  const tipo = sessao.tipo || '';
  const m = metricas(votacoes);
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Votações nominais — ${esc(brData(dataISO))}</title><style>${CSS}</style></head><body>` +
    paginaDoResumo(m, { dataISO, tipo, sigla }) + '</body></html>';
}

/** O PDF do relatório (Buffer), ou null se a sessão não tem nominal registrada. */
async function pdfRelatorio(sessao, opts = {}) {
  const html = htmlRelatorio(sessao, opts);
  if (!html) return null;
  const puppeteer = require('puppeteer');
  const args = [];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-setuid-sandbox');
  const browser = await puppeteer.launch({ headless: true, args, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    return Buffer.from(await page.pdf({ format: 'A4', printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } }));
  } finally { await browser.close().catch(() => {}); }
}

const nomeDoArquivo = sessao => `Votacoes_nominais_Podemos_${String(sessao?.dataISO || '').replace(/[^\d-]/g, '') || 'sessao'}.pdf`;
const quantasVotacoes = sessao => ordenarPrints(sessao && sessao.prints).length;

module.exports = { htmlRelatorio, pdfRelatorio, metricas, ordenarPrints, classeDaOrientacao, nomeDoArquivo, quantasVotacoes };
