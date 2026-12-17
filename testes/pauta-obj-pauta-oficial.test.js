// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Item que o PDF da pauta não numera (17/12/2026, 2ª sessão republicada): a eleição dos membros da Comissão
// Representativa (OBJ 2/2026, "Objeto de Deliberação") aparece no PDF só como título, sem número nem sigla, e ficava
// de fora. Agora entra pela pauta oficial da API, na posição da Câmara (item 4, antes do PL 3024/2026).
// Uso: node testes/pauta-obj-pauta-oficial.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const { complementarComPautaOficial, SIGLAS_SO_PAUTA_OFICIAL } = require(path.join(RAIZ, 'pauta-parser.js'));
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };

const api = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pauta-evento-85798.json'), 'utf8')).dados;
const lidos = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'pauta-17-12-2026-2a-itens.json'), 'utf8'));

ok(SIGLAS_SO_PAUTA_OFICIAL.includes('OBJ'), 'OBJ é sigla que só a pauta oficial traz');
ok(lidos.length === 20 && !lidos.some(i => i.sigla === 'OBJ'), 'o PDF republicado rendeu 20 itens, sem o OBJ');
const r = complementarComPautaOficial(lidos, api);
ok(r.length === 21, `com a pauta oficial: 21 itens (${r.length})`);
const i = r.findIndex(x => x.sigla === 'OBJ');
const obj = r[i];
ok(i === 3 && r[2].chave === 'REQ-4708-2026' && r[4].chave === 'PL-3024-2026', `entra como 4º item, entre o REQ 4708 e o PL 3024 (posição ${i + 1})`);
ok(obj && obj.numero === '2' && obj.ano === '2026' && /Comissão Representativa do Congresso Nacional/.test(obj.ementa), 'OBJ 2/2026 com a ementa da Câmara');
ok(obj && obj.ordem === null && obj.origemPautaOficial === true, 'sem número de item do PDF (o PDF não numera) e marcado como vindo da pauta oficial');
ok(lidos.length === 20, 'a lista recebida não é alterada');
ok(complementarComPautaOficial(r, api).length === 21, 'rodar de novo não duplica');
ok(complementarComPautaOficial(lidos, null).length === 20 && complementarComPautaOficial(lidos, []).length === 20, 'sem a API: fica a pauta do PDF');
// só OBJ: o que o leitor já lê (ou deixa de ler) do PDF não é preenchido pela API por aqui
const semReq = lidos.filter(x => x.chave !== 'REQ-4705-2026');
ok(!complementarComPautaOficial(semReq, api).some(x => x.chave === 'REQ-4705-2026' || (x.sigla === 'REQ' && x.numero === '4705')), 'outras siglas não entram por aqui (continuam com o detector de lacunas)');
// ligações
const an = fs.readFileSync(path.join(RAIZ, 'analise.js'), 'utf8'), wk = fs.readFileSync(path.join(RAIZ, 'bot', 'src', 'worker.js'), 'utf8');
ok(/if \(sessaoOficial\?\.eventoId\) await complementarItensPautaOficial\(parsed, sessaoOficial\.eventoId\);/.test(an), 'importação da pauta (extensão e bot) completa pela pauta oficial');
ok(/await complementarItensPautaOficial\(parsed, ev\.id\);/.test(wk), 'pauta republicada (bot) também');
ok(/it\.ordem == null && it\.origemPautaOficial\) \? '' :/.test(an), 'PDF institucional: o OBJ sai sem número (não repete o do item seguinte)');
console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
process.exit(falhas ? 1 : 0);
