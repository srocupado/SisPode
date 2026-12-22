// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Reunião de Líderes · PDF sem texto legível.
//
// 08/12/2026: a lista chegou "impressa" em PDF pelo PDFCreator. As letras são desenhos (fontes Type 3) sem a tabela
// de caracteres, e o leitor devolve só códigos: "PL 6155/2026" vinha como "%&'($))*+,+(". A leitura por colunas não
// achava proposição nenhuma, e a conferência por IA também não — ela recebia esse mesmo texto e exigia a proposição
// escrita nele. O módulo respondia "nenhuma proposição encontrada (nem pela leitura por colunas, nem pela IA)".
//
// Agora: texto ilegível (ou PDF digitalizado, sem texto) e nenhuma proposição lida → a IA recebe o PRÓPRIO PDF e lê
// as páginas como imagem, em blocos de 40 itens. A trava contra invenção passa a ser a base da Câmara: a proposição
// tem de existir lá, e o começo da descrição lida tem de bater com a ementa. O que a Câmara diz não existir fica
// pendente; o que não bate entra marcado.
//
// O PDF real não fica no repositório (documento de trabalho da Liderança); aqui o texto ilegível é montado como o
// leitor o entrega. A leitura de imagem pela IA é simulada: o que se testa é o que o módulo faz com a resposta.
// Uso: node testes/lideres-pdf-ilegivel.test.js
const fs = require('fs'), path = require('path');
const fonte = fs.readFileSync(path.join(__dirname, '..', 'lideres.js'), 'utf8');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

let PDF_ATUAL = null, respostasIA = [], pedidosIA = [], camara = {}, consultasCamara = [];
const sandbox = {
  document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] },
  chrome: { runtime: { getURL: x => x }, storage: { local: { get: (k, cb) => cb({}), set: (o, cb) => cb && cb() } } },
  pdfjsLib: { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve(PDF_ATUAL) }) },
  window: {}, console: { ...console, warn() {} }, setTimeout: fn => { fn(); return 0; }, clearTimeout() {}, DOMException: globalThis.DOMException, XLSX: undefined,
  btoa: s => Buffer.from(s, 'binary').toString('base64'),
  fetch: async (url, init) => {
    const u = String(url);
    if (u.includes('dadosabertos.camara')) {
      const m = /siglaTipo=(\w+)&numero=(\d+)&ano=(\d+)/.exec(u), ch = `${m[1]} ${m[2]}/${m[3]}`;
      consultasCamara.push(ch);
      const r = camara[ch];
      if (r === 'fora') return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ dados: r ? [{ id: r.id, ementa: r.ementa }] : [] }) };
    }
    const partes = JSON.parse(init.body).contents[0].parts;
    pedidosIA.push({ prompt: partes.at(-1).text, pdf: partes.find(p => p.inline_data)?.inline_data || null });
    return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: respostasIA.shift() || '{"itens": []}' }] } }] }) };
  },
};
const L = new Function(...Object.keys(sandbox), `${fonte}\n; return { lerListaDoPDF, proposicoesDoItem, itensAConferir, recuperarComIA, textoIlegivel, pdfSemTextoLegivel, inicioConfere, app,
  AVISO_LIDO_COMO_IMAGEM, AVISO_IMAGEM_SEM_CONFERIR, AVISO_IMAGEM_SEM_CAMARA, AVISO_LIDO_POR_IA, BLOCO_LEITURA_IMAGEM };`)(...Object.values(sandbox));

const it = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y], hasEOL: true });
const pdfDe = paginas => ({ numPages: paginas.length, getPage: async p => ({ getTextContent: async () => ({ items: paginas[p - 1] }) }) });
const arquivo = { name: 'lista.pdf', arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45, 49]).buffer };   // "%PDF-1"
const ler = paginas => { PDF_ATUAL = pdfDe(paginas); return L.lerListaDoPDF(arquivo); };

// O texto como o leitor entrega num PDF sem mapa de caracteres: um código por glifo, na ordem em que apareceu.
function paginaCifrada({ comControle }) {
  const out = []; let seed = 7;
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let linha = 0; linha < 40; linha++) {
    for (let k = 0; k < 70; k++) {
      const espaco = rnd(7) === 0;
      const cod = comControle ? (espaco ? 25 : 20 + rnd(90)) : (espaco ? 8217 : 36 + rnd(78));
      out.push(it(String.fromCharCode(cod), 38 + k * 7, 780 - linha * 12));
    }
  }
  return out;
}
const EMENTAS = {
  'PL 6155/2026': 'Institui a Contribuição de Intervenção no Domínio Econômico devida por agentes econômicos de grande porte da economia digital.',
  'PL 6063/2026': 'Altera o art. 40 da Lei nº 9.096, de 19 de setembro de 1995, para determinar a consignação da previsão orçamentária do Fundo Partidário.',
  'PL 6036/2026': 'Denomina Rodovia Prefeito Fulano de Tal o trecho da rodovia BR-146 no Estado de Minas Gerais.',
  'PL 1993/2021': 'Altera a Lei nº 13.426, de 30 de março de 2017, para dispor sobre método de esterilização de caninos e felinos domésticos de vida livre.',
  'PL 215/2007': 'Institui o Código Federal de Bem-Estar Animal.',
};

(async () => {
  L.app.config.apiKey = 'chave'; L.app.config.provedor = 'gemini';

  console.log('\nO texto do PDF é legível?');
  const legivel = Object.values(EMENTAS).join(' ') + ' Dispõe sobre a criação de centros de acolhimento de pessoas idosas, e dá outras providências.';
  ok(L.textoIlegivel(legivel) === false, 'texto de lista de verdade: legível');
  ok(L.textoIlegivel(paginaCifrada({ comControle: true }).map(i => i.str).join('')) === true, 'códigos com caracteres de controle no lugar das letras: ilegível');
  ok(L.textoIlegivel(paginaCifrada({ comControle: false }).map(i => i.str).join('')) === true, 'códigos sem caractere de controle (só símbolos e letras soltas): ilegível, pela falta das palavras comuns');
  ok(L.textoIlegivel('') === true && L.textoIlegivel('   \n ') === true && L.textoIlegivel('REUNIÃO DE LÍDERES') === true, 'sem texto (PDF digitalizado) ou quase vazio: ilegível');

  console.log('\nO começo da descrição bate com a ementa?');
  ok(L.inicioConfere('Altera o art. 40 da Lei nº 9.096, de 19 de setembro de 1995, para', EMENTAS['PL 6063/2026']), 'mesma ementa: bate, inclusive nos números ("096")');
  ok(L.inicioConfere('ALTERA O ART. 40 DA LEI Nº 9.096 DE 19 DE SETEMBRO DE 1995', EMENTAS['PL 6063/2026']), 'maiúsculas e pontuação diferentes não derrubam a comparação');
  ok(!L.inicioConfere('Altera o art. 40 da Lei nº 9.096, de 19 de setembro de 1995, para', EMENTAS['PL 6036/2026']), 'número lido errado (6036 em vez de 6063): a ementa é de outro assunto e não bate');
  ok(!L.inicioConfere('', EMENTAS['PL 6063/2026']) && !L.inicioConfere('Altera a', EMENTAS['PL 6063/2026']), 'descrição vazia ou curta demais não confere nada');

  console.log('\nPDF sem texto legível: a IA lê as páginas como imagem');
  const cifrado = await ler([paginaCifrada({ comControle: true }), paginaCifrada({ comControle: false })]);
  ok(L.pdfSemTextoLegivel(cifrado), `a leitura por colunas não acha proposição (${cifrado.length} "item(ns)" de lixo) e o texto é ilegível`);
  camara = { 'PL 6155/2026': { id: 1, ementa: EMENTAS['PL 6155/2026'] }, 'PL 6036/2026': { id: 2, ementa: EMENTAS['PL 6036/2026'] },
    'PL 1993/2021': { id: 3, ementa: EMENTAS['PL 1993/2021'] }, 'PL 215/2007': { id: 4, ementa: EMENTAS['PL 215/2007'] }, 'PL 2427/2026': 'fora' };
  respostasIA = [JSON.stringify({ itens: [
    { num: 1, celula: 'PL 6155/2026', autoria: 'Paulo Pimenta', regime: '', inicio: 'Institui a Contribuição de Intervenção no Domínio Econômico devida por agentes econômicos de' },
    { num: 2, celula: 'PL 6036/2026', autoria: 'Augusto Coutinho', regime: 'REQ 4603/2026', inicio: 'Altera o art. 40 da Lei nº 9.096, de 19 de setembro de 1995' },   // dígitos trocados: existe, mas é outra
    { num: 3, celula: 'PL 9999/2026', autoria: 'Fulano', regime: '', inicio: 'Dispõe sobre qualquer coisa que não existe na base' },                           // não existe
    { num: 4, celula: 'PL 1.993/2021 (Principal: PL 215/2007)', autoria: 'Marx Beltrão', regime: 'REQ 4577/2026', inicio: 'PL 1993/2021: Altera a Lei nº 13.426, de 30 de março de 2017, para dispor' },
    { num: 5, celula: 'PL 2427/2026', autoria: 'Pedro Lucas Fernandes', regime: 'Urgência aprovada em 09/06/2026', inicio: 'Dispõe sobre a possibilidade dos fundos constitucionais de que trata o art. 159' },   // Câmara fora do ar
    { num: 77, celula: 'PL 1/2026', autoria: 'x', regime: '', inicio: 'fora do bloco pedido' },
  ] })];
  pedidosIA = []; consultasCamara = [];
  const r = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(pedidosIA.length === 1 && pedidosIA[0].pdf && pedidosIA[0].pdf.mime_type === 'application/pdf' && pedidosIA[0].pdf.data === Buffer.from('%PDF-1').toString('base64'), 'a IA recebe o próprio PDF, e não o texto ilegível');
  ok(/LEIA AS PÁGINAS COMO IMAGEM/.test(pedidosIA[0].prompt) && /itens de número 1 a 40/.test(pedidosIA[0].prompt) && !pedidosIA[0].prompt.includes(String.fromCharCode(25)), 'pede os itens 1 a 40 e não manda o texto cifrado');
  ok(r.imagem === true && r.itens.map(i => i.num).join() === '1,2,4,5', `entram os itens cuja proposição a Câmara não nega (${r.itens.map(i => i.num).join()})`);
  ok(r.pendentes.join() === '3', `o item cuja proposição não existe na Câmara fica pendente (${r.pendentes.join()}), e o de número fora do bloco é ignorado`);
  const [i1, i2, i4, i5] = r.itens;
  ok(i1.lidoPorIA && i1.avisoLeitura === L.AVISO_LIDO_COMO_IMAGEM && i1.descricao === EMENTAS['PL 6155/2026'] && i1.autoria === 'Paulo Pimenta', 'item conferido: descrição = ementa oficial, com o aviso de leitura por imagem');
  ok(r.semConferir.join() === '2' && i2.avisoLeitura === L.AVISO_IMAGEM_SEM_CONFERIR && /^Altera o art\. 40 da Lei nº 9\.096.*…$/.test(i2.descricao), 'número trocado que existe na Câmara: entra, mas marcado "descrição NÃO bate" e com o que a IA leu');
  const p4 = L.proposicoesDoItem(i4);
  ok(p4.map(p => p.chave).join() === 'PL 1993/2021,PL 215/2007' && i4.prop === 'PL 1993/2021 (Principal: PL 215/2007)' && p4[1].ehPrincipal === true && /^PL 1993\/2021: Altera .* PL 215\/2007: Institui/.test(i4.descricao), 'célula "(Principal: …)" rende as duas proposições, a principal marcada, e as duas ementas');
  ok(i5.avisoLeitura === L.AVISO_IMAGEM_SEM_CAMARA && consultasCamara.filter(c => c === 'PL 2427/2026').length === 3, 'Câmara fora do ar: tenta três vezes, mantém o item e diz que não deu para conferir');
  ok(L.itensAConferir(r.itens).join() === '3', 'a conferência da leitura continua acusando o item que faltou');

  console.log('\nLista com mais itens que um bloco');
  const item = n => ({ num: n, celula: 'PL 6155/2026', autoria: 'A', regime: '', inicio: 'Institui a Contribuição de Intervenção no Domínio Econômico devida por agentes' });
  respostasIA = [JSON.stringify({ itens: Array.from({ length: 40 }, (_, k) => item(k + 1)) }), JSON.stringify({ itens: [item(41), item(42)] })];
  pedidosIA = [];
  const r2 = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(L.BLOCO_LEITURA_IMAGEM === 40 && pedidosIA.length === 2 && /itens de número 41 a 80/.test(pedidosIA[1].prompt) && r2.itens.length === 42 && !r2.pendentes.length, 'bloco cheio pede o seguinte (41 a 80); bloco incompleto encerra');
  // 22/12/2026: a IA pular um item no meio, ou deixar de responder, fazia o resto da lista sumir sem aviso
  const bloco = (a, b, pula = []) => Array.from({ length: b - a + 1 }, (_, k) => a + k).filter(n => !pula.includes(n)).map(item);
  respostasIA = [JSON.stringify({ itens: bloco(1, 40, [17]) }), JSON.stringify({ itens: bloco(41, 60) })]; pedidosIA = [];
  let rp = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(pedidosIA.length === 2 && rp.itens.length === 59 && rp.pendentes.join() === '17' && !rp.parouEm, 'item pulado no meio do bloco: a leitura segue até o fim, e o 17 fica pendente');
  respostasIA = [JSON.stringify({ ultimo: 60, itens: bloco(1, 40, [40]) }), JSON.stringify({ ultimo: 60, itens: bloco(41, 60, [60]) })]; pedidosIA = [];
  rp = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(pedidosIA.length === 2 && rp.itens.length === 58 && rp.pendentes.join() === '40,60', 'último do bloco e último da lista pulados: o total informado mantém a leitura e os dois ficam pendentes');
  respostasIA = [JSON.stringify({ itens: bloco(1, 40) }), 'não consegui', JSON.stringify({ itens: bloco(41, 60) })]; pedidosIA = [];
  rp = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(pedidosIA.length === 3 && rp.itens.length === 60 && !rp.parouEm, 'bloco sem resposta utilizável: tenta mais uma vez');
  respostasIA = [JSON.stringify({ itens: bloco(1, 40) }), 'não consegui', 'não consegui']; pedidosIA = [];
  rp = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(rp.itens.length === 40 && rp.parouEm === 41 && /A LEITURA PAROU no item \$\{viaIA\.parouEm - 1\}/.test(fonte), 'não respondeu de novo: o modal diz que a leitura parou no 40 e que o resto não foi lido');
  respostasIA = ['{"itens": []}']; pedidosIA = [];
  const r3 = await L.recuperarComIA(cifrado, undefined, arquivo);
  ok(r3.imagem && r3.itens.length === 0 && pedidosIA.length === 1, 'IA que não lê nada: nenhum item, sem insistir');

  console.log('\nO que não mudou');
  const legivelSemItens = await ler([[it('Texto corrido sem tabela, de que trata a Lei, para que o PL 724/2003 seja lido: sobre a Lei de que se trata, de modo que a de 2003 e a de 2026 sirvam para o que se quer, de que é exemplo o art. 5º da Lei.', 38, 700), it('Altera a Lei, de que trata o art. 1º, para dispor sobre o que se segue, de modo que a Lei passe a tratar do que não tratava, e para que se cumpra o que dela se espera.', 38, 688)]]);
  respostasIA = ['[{"num": 1, "proposicoes": ["PL 724/2003"], "autoria": "", "regime": "", "descricao": "x"}]']; pedidosIA = [];
  const r4 = await L.recuperarComIA(legivelSemItens, undefined, arquivo);
  ok(!L.pdfSemTextoLegivel(legivelSemItens) && pedidosIA.length === 1 && !pedidosIA[0].pdf && !r4.imagem && r4.itens.length === 1, 'texto legível em formato desconhecido: a IA continua recebendo o texto, com a trava de a proposição estar escrita nele');
  respostasIA = ['[]']; pedidosIA = [];
  const r5 = await L.recuperarComIA(cifrado);
  ok(!r5.imagem && (pedidosIA[0] ? !pedidosIA[0].pdf : true), 'sem o arquivo em mãos, a leitura por imagem não é tentada');
  ok(/avisoTeor:\s+p\.item\.lidoPorIA \? \(p\.item\.avisoLeitura \|\| AVISO_LIDO_POR_IA\) : ''/.test(fonte) && /const avisos = it\.lidoPorIA \? \[it\.avisoTeor \|\| AVISO_LIDO_POR_IA\] : \[\]/.test(fonte), 'o aviso de cada item acompanha a proposição na reunião e na nota');

  console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo');
  process.exit(falhas ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
