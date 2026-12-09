// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Mensagem de WhatsApp sobre o mérito: as regras comuns ao bot e à extensão (zap-comum.js) e o botão "WhatsApp"
// do cartão da matéria, no Plenário e nas Notas Individuais (analise.js).
//
// Pedido de 09/12/2026: um botão no padrão dos demais botões de WhatsApp para copiar a nota resumida. As regras
// (prompt, formato, conferência dos números) saíram do bot para um arquivo da raiz, usado pelos dois — o mesmo
// arranjo do pauta-parser.js. A mensagem gerada fica em /mensagens_zap/{chave}, com o carimbo da nota de que
// saiu: o segundo clique só copia; nota mudada, o sistema pergunta se gera de novo.
// O comportamento na página (cliques, diálogos, área de transferência) foi conferido na extensão real; aqui ficam
// as regras e as ligações. As regras da mensagem em si estão em testes/bot-zap.test.js.
// Uso: node testes/zap-comum.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const RAIZ = path.join(__dirname, '..');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const ler = f => fs.readFileSync(path.join(RAIZ, f), 'utf8');
const C = require(path.join(RAIZ, 'zap-comum.js'));
const fonteComum = ler('zap-comum.js'), AN = ler('analise.js'), HTML = ler('analise.html'), BOT = ler('bot/src/zap.js'), UPD = ler('bot/src/autoupdate.js');

console.log('== 1. um arquivo, dois mundos ==');
const nomes = ['ASSINATURA', 'MAX_FONTE', 'htmlParaTexto', 'textoDaNta', 'textoDaNotaTecnica', 'escolherFonte', 'quandoNta', 'quandoNota', 'carimboDaFonte', 'montarPrompt', 'limparMensagem', 'fatiarPorBlocos', 'numerosFora', 'textoAvisos'];
ok(nomes.every(n => n in C), 'no Node (bot): module.exports com as regras');
const caixa = { console }; caixa.globalThis = caixa; vm.createContext(caixa);
vm.runInContext(fonteComum, caixa);
ok(caixa.ZapComum && nomes.every(n => n in caixa.ZapComum) && Object.keys(caixa).filter(k => !['console', 'globalThis', 'ZapComum'].includes(k)).length === 0,
  'no navegador (extensão): expõe só `ZapComum` — nenhuma outra variável vaza para a página, que já tem as suas');
ok(vm.runInContext('ZapComum.limparMensagem("**a**")', caixa) === C.limparMensagem('**a**') && vm.runInContext('ZapComum.carimboDaFonte("x y")', caixa) === C.carimboDaFonte('x y'),
  'as duas cargas dão o mesmo resultado');
ok(!/require\(|fetch\(|document\.|chrome\./.test(fonteComum), 'o arquivo é puro: sem rede, sem tela, sem dependência');

console.log('== 2. carimbo: a nota mudou? ==');
const nota = { markdown: '## Objetivo\nO projeto altera a Lei nº 11.445, de 2007. [[justify]]\n\n[[ACOLHIMENTO:ACOLHIDO 4407/2026]] O apensado foi incorporado.   \n' };
const t1 = C.textoDaNotaTecnica(nota);
ok(!/\[\[/.test(t1) && /O apensado foi incorporado\.$/.test(t1) && C.textoDaNotaTecnica(null) === '' && C.textoDaNotaTecnica({ html: '<p>Só <b>html</b></p>' }) === 'Só html',
  'texto da nota técnica: o markdown sem os marcadores do editor; sem markdown, o html; sem nota, vazio');
ok(C.carimboDaFonte(t1) === C.carimboDaFonte(t1 + '  \n\n') && C.carimboDaFonte(t1) === C.carimboDaFonte(t1.replace(/\n/g, '  \n ')), 'espaço ou quebra de linha a mais não muda o carimbo');
ok(C.carimboDaFonte(t1) !== C.carimboDaFonte(t1.replace('2007', '2008')) && C.carimboDaFonte(t1) !== C.carimboDaFonte(t1 + ' Prazo de 45 dias.') && C.carimboDaFonte('ab') !== C.carimboDaFonte('ba'),
  'um número trocado, uma frase a mais ou letras invertidas mudam o carimbo');
ok(/^[0-9a-z]+-[0-9a-z]+$/.test(C.carimboDaFonte(t1)) && C.carimboDaFonte('') === C.carimboDaFonte(null), 'o carimbo é curto e serve de valor no banco');

console.log('== 3. o bot usa as mesmas regras ==');
const Z = require(path.join(RAIZ, 'bot', 'src', 'zap.js'));
ok(Z.montarPrompt === C.montarPrompt && Z.numerosFora === C.numerosFora && Z.limparMensagem === C.limparMensagem && Z.carimboDaFonte === C.carimboDaFonte, 'bot/src/zap.js reexporta as funções do arquivo comum (não tem cópia)');
ok(!/function montarPrompt|function numerosFora|function limparMensagem|function htmlParaTexto/.test(BOT), 'nenhuma regra duplicada no módulo do bot');
ok(/try \{ _comum = require\('\.\.\/\.\.\/zap-comum\.js'\); \} catch \(e\)/.test(BOT) && /falta o arquivo zap-comum\.js ao lado da pasta do bot — rode \/update de novo/.test(BOT),
  'se o arquivo da raiz faltar, o bot não cai: sobe, e só o /zap responde que falta o arquivo');
ok(/\{ repo: 'zap-comum\.js', local: path\.join\('\.\.', 'zap-comum\.js'\) \}/.test(UPD) && path.resolve(RAIZ, 'bot', path.join('..', 'zap-comum.js')) === path.resolve(RAIZ, 'bot', 'src', '../../zap-comum.js'),
  'o /update do bot baixa o zap-comum.js da raiz e grava onde bot/src/zap.js lê');

console.log('== 4. o botão no cartão da matéria ==');
ok(HTML.indexOf('<script src="zap-comum.js"></script>') > 0 && HTML.indexOf('<script src="zap-comum.js"></script>') < HTML.indexOf('<script src="analise.js"></script>'), 'a página carrega o zap-comum.js antes do analise.js');
ok(/<button class="btn btn-whatsapp btn-sm" data-role="btn-zap" title="Copia a mensagem de WhatsApp sobre o mérito[^"]*Shift\+clique: gerar de novo\.">WhatsApp<\/button>/.test(AN),
  'botão verde, no padrão dos demais botões de WhatsApp, com a explicação no título');
const cartao = AN.slice(AN.indexOf('data-role="painel-analise"'), AN.indexOf('data-role="analise-conteudo"'));
ok(cartao.includes('data-role="btn-zap"') && cartao.indexOf('data-role="btn-perguntar"') < cartao.indexOf('data-role="btn-zap"'), 'fica na barra da nota (só aparece com a nota aberta), depois do "Pergunte ao Revisor"');
ok(/card\.querySelector\('\[data-role=btn-zap\]'\)\.addEventListener\('click', ev => copiarZapDoItem\(it, ev\.currentTarget, ev\.shiftKey\)\);/.test(AN), 'clique copia; Shift+clique gera de novo');
ok(!/notas-individuais/.test(cartao) && /Notas Técnicas Individuais \(analise\.html\?modo=notas/.test(AN), 'o cartão é o mesmo do Plenário e das Notas Individuais: o botão vale nos dois');

console.log('== 5. a rotina do botão ==');
const rot = AN.slice(AN.indexOf('async function fonteZapDoItem'), AN.indexOf('const chaveParecerDaPauta'));
ok(/const ZAP_PATH = ch => `\$\{FIREBASE_URL\}\/mensagens_zap\/\$\{encodeURIComponent\(ch\)\}\.json`;/.test(AN), 'a mensagem fica num nó à parte (/mensagens_zap/{chave}), lido só no clique');
ok(/const alvo = `__\$\{it\.chave\}`\.toUpperCase\(\);/.test(rot) && /ZapComum\.escolherFonte\(\{ texto: textoNta, quando: qNta \}, \{ texto: nota, quando: qNota \}\)/.test(rot) && /qNota = ZapComum\.quandoNota\(it\.analise\)/.test(rot)
  && /C\.escolherFonte\(\{ texto: textoNta, quando: qNta \}, \{ texto: md, quando: qNota \}\)/.test(BOT),
  'fonte: a MAIS RECENTE entre a NTA da proposição (a da pauta ou a individual) e a nota técnica do cartão — a mesma regra, do arquivo comum, no painel e no bot');
ok(/nota técnica de \$\{hora\(qNota\)\}, mais recente que a NTA de \$\{hora\(qNta\)\}/.test(rot), 'quando a nota técnica passa à frente da NTA, o aviso de cópia diz isso, com a hora das duas');
ok(C.quandoNta({ meta: { em: '2026-12-09T11:39:48.323Z' }, geradoEm: '2026-12-01T00:00:00Z' }) === Date.parse('2026-12-09T11:39:48.323Z') && C.quandoNota({ editadoEm: '2026-12-09T22:00:00Z', geradoEm: '2026-12-01T00:00:00Z' }) === Date.parse('2026-12-09T22:00:00Z') && C.quandoNta(null) === 0 && C.quandoNota({}) === 0,
  'a data da NTA é a da gravação; a da nota técnica, a da última edição (ou da geração)');
ok(/Esta matéria ainda não tem nota: a mensagem de WhatsApp sai da nota\. Gere a nota antes\./.test(rot), 'sem nota: avisa, não inventa');
ok(/const mesma = salva\.carimbo === carimbo;/.test(rot) && /if \(salva && salva\.texto && !regerar\)/.test(rot) && rot.indexOf('salva.carimbo === carimbo') < rot.indexOf('await chamarIA('),
  'mensagem guardada da mesma nota: copia sem chamar a IA');
ok(/A nota mudou depois que a mensagem de WhatsApp foi gerada/.test(rot) && /OK: gerar a mensagem de novo, pela nota atual\.\\nCancelar: copiar a mensagem guardada \(anterior à mudança\)\./.test(rot),
  'nota editada ou regerada depois: pergunta se gera de novo ou copia a anterior');
ok(/provedorId: state\.config\.provedor \|\| 'gemini', apiKey: state\.config\.apiKey, modelo: state\.config\.modelo,\s*\n\s*prompt: ZapComum\.montarPrompt\(\{ rotulo, texto: fonte\.texto \}\)/.test(rot) && /Configure a chave de API no painel principal/.test(rot),
  'a chamada sai na chave de quem clica, com o prompt comum; sem chave, avisa');
ok(/ZapComum\.numerosFora\(mensagem, `\$\{rotulo\}\\n\$\{fonte\.texto\}`\)/.test(rot) && /Confira antes de enviar: /.test(rot) && /OK: copiar assim mesmo\.\\nCancelar: não copiar/.test(rot)
  && rot.indexOf("fetch(ZAP_PATH(it.chave), { method: 'PUT'") < rot.indexOf('Confira antes de enviar: ') && rot.indexOf('Confira antes de enviar: ') < rot.lastIndexOf('copiarParaAreaTransferencia(mensagem)'),
  'número da mensagem que não está na nota: o aviso vem ANTES de copiar (a mensagem já ficou guardada, com a lista do que conferir)');
ok(/registro = \{ texto: mensagem, carimbo, fonte: fonte\.tipo, origem: fonte\.origem, geradoEm: new Date\(\)\.toISOString\(\),\s*\n\s*geradoPor: state\.config\?\.nomeUsuario \|\| 'equipe', modelo:/.test(rot),
  'o registro guarda a mensagem, o carimbo da nota, a fonte, quem gerou, quando e em que modelo');
ok(/if \(!String\(r\.text \|\| ''\)\.trim\(\)\) throw new Error\('a IA respondeu vazio/.test(rot) && /Não consegui guardar a mensagem: o próximo clique vai gerar de novo\./.test(rot) && /finally \{ restaurar\(\); \}/.test(rot),
  'resposta vazia não vira mensagem; falha ao guardar não impede a cópia (e é dita); o botão sempre volta ao normal');
ok(/await copiarParaAreaTransferencia\(/.test(rot) && !/wa\.me|api\.whatsapp|window\.open/.test(rot), 'só copia para a área de transferência, como os demais botões — não abre o WhatsApp');

console.log(falhas ? `\n${falhas} falha(s)` : '\nTudo certo.');
process.exit(falhas ? 1 : 0);
