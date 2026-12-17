// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
// Duas pautas no mesmo dia (17/12/2026: sessão da manhã e 2ª sessão republicada): as sessões de Destaques tinham a
// mesma data e o mesmo título, e o módulo abria a da manhã. Agora abre a mais recente (criada/atualizada por último;
// sem registro, o id maior), e o bot usa a sessão em que a equipe preparou o material do destaque.
// Uso: node testes/destaques-duas-sessoes-dia.test.js
const fs = require('fs'), path = require('path');
const RAIZ = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(RAIZ, 'panel.js'), 'utf8');
let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const cmp = new Function(`${src.match(/function compararSessoesRecentes\(a, b\) \{[\s\S]*?\n}/)[0]}; return compararSessoesRecentes;`)();

const manha = { id: 'pauta-17-12-2026', data: '2026-12-17T12:00:00.000Z' };
const segunda = { id: 'pauta-17-12-2026-2a-sessao', data: '2026-12-17T12:00:00.000Z' };
const ontem = { id: 'pauta-16-12-2026', data: '2026-12-16T12:00:00.000Z' };
ok([manha, ontem, segunda].sort(cmp)[0].id === 'pauta-17-12-2026-2a-sessao', 'mesmo dia, sem registro de criação: a 2ª sessão (id maior) abre primeiro');
ok([segunda, manha].sort(cmp).map(s => s.id).join() === 'pauta-17-12-2026-2a-sessao,pauta-17-12-2026', 'ordem estável qualquer que seja a de chegada');
ok([{ ...manha, atualizadaEm: '2026-12-17T22:00:00Z' }, { ...segunda, criadaEm: '2026-12-17T17:00:00Z' }].sort(cmp)[0].id === 'pauta-17-12-2026', 'com registro: a criada/atualizada por último');
ok([ontem, manha].sort(cmp)[0].id === 'pauta-17-12-2026', 'dia mais recente continua na frente');
ok((src.match(/sessoes\.sort\(compararSessoesRecentes\)/g) || []).length === 2, 'abertura do módulo e histórico usam a mesma ordem');

// bot: o mesmo destaque nas duas sessões do dia
const Module = require('module');
const caminho = path.join(RAIZ, 'bot', 'src', 'destaques.js');
let sessoes = null;
const orig = Module._load;
Module._load = function (req, parent, ...r) {
  if (parent && parent.filename === caminho && /firebase/.test(req)) return { fbGet: async () => sessoes };
  return orig.call(this, req, parent, ...r);
};
const { buscarDestaquePreparado } = require(caminho);
Module._load = orig;
const prop = (dest) => ({ chave: 'PL-2338-2023', destaques: [dest] });
(async () => {
  const rot = 'DTQ 1 => PL 2338/2023';
  sessoes = {
    'pauta-17-12-2026': { id: 'pauta-17-12-2026', titulo: 'manhã', data: '2026-12-17T12:00:00.000Z', proposicoes: [prop({ numero: 'DTQ 1', explicacao: 'feita na manhã' })] },
    'pauta-17-12-2026-2a-sessao': { id: 'pauta-17-12-2026-2a-sessao', titulo: '2ª', data: '2026-12-17T12:00:00.000Z', proposicoes: [prop({ numero: 'DTQ 1' })] },
  };
  let f = await buscarDestaquePreparado({ rotulo: rot, dataISO: '2026-12-17' });
  ok(f && f.temMaterial && f.explicacao === 'feita na manhã', `bot: usa a sessão em que há material (${f && f.sessaoTitulo})`);
  sessoes['pauta-17-12-2026-2a-sessao'].proposicoes[0].destaques[0].explicacao = 'feita na 2ª';
  f = await buscarDestaquePreparado({ rotulo: rot, dataISO: '2026-12-17' });
  ok(f && f.explicacao === 'feita na 2ª', 'bot: material nas duas, vale a mais recente (2ª sessão)');
  sessoes['pauta-17-12-2026-2a-sessao'].proposicoes[0].destaques[0].explicacao = '';
  sessoes['pauta-17-12-2026'].proposicoes[0].destaques[0].explicacao = '';
  f = await buscarDestaquePreparado({ rotulo: rot, dataISO: '2026-12-17' });
  ok(f && !f.temMaterial && f.sessaoTitulo === '2ª', 'bot: sem material em nenhuma, a mais recente');
  console.log(falhas ? `\n${falhas} falha(s).` : '\nTudo passou.');
  process.exit(falhas ? 1 : 0);
})();
