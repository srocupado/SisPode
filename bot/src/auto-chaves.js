// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// REVEZAMENTO DE CHAVES DO MODO AUTOMÁTICO (/chavesauto) — pedido de 07/12/2026.
//
// No modo automático as notas saíam todas na chave do administrador. Com o revezamento, o administrador marca,
// entre os usuários autorizados que já cadastraram chave no /config, quais chaves entram na roda: cada nota da
// rotina automática sai numa chave, em rodízio (a do administrador é sempre a primeira).
//   • O MODELO é o do administrador quando a chave é do mesmo provedor que a dele (o caso do Gemini); chave de
//     outro provedor usa o modelo que o dono cadastrou.
//   • Vale SÓ para o modo automático: /analisar, /avulsa e os demais comandos continuam na chave de quem pede.
// A lista fica em bot/dados/ (local, fora do git e do Firebase): guarda só os IDs — as chaves seguem em usuarios.json.

const fs = require('fs');
const path = require('path');
const ARQ = 'auto-chaves.json';

/**
 * dep: { dadosDir, admin, getPerfil(id), idsAutorizados() → [id], nomeDe?(id) }.
 */
function criarRevezamento(dep) {
  const arq = path.join(dep.dadosDir, ARQ);
  const ler = () => { try { const j = JSON.parse(fs.readFileSync(arq, 'utf8')); return Array.isArray(j.ids) ? j.ids.map(String) : []; } catch (_) { return []; } };
  const salvar = ids => { fs.mkdirSync(dep.dadosDir, { recursive: true }); fs.writeFileSync(arq, JSON.stringify({ ids }, null, 2)); };
  const admin = String(dep.admin || '');
  const nome = id => (dep.getPerfil(id) || {}).nome || (dep.nomeDe && dep.nomeDe(id)) || `ID ${id}`;

  /** Usuários autorizados (fora o admin) que têm chave cadastrada: quem PODE entrar no revezamento. */
  function candidatos() {
    return [...new Set(dep.idsAutorizados().map(String))].filter(id => id && id !== admin && (dep.getPerfil(id) || {}).apiKey)
      .map(id => { const p = dep.getPerfil(id); return { id, nome: nome(id), provedor: p.provedor || '', modelo: p.modelo || '' }; })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }
  /** IDs marcados que ainda valem (continuam autorizados e com chave). */
  function marcados() {
    const pode = new Set(candidatos().map(c => c.id));
    return ler().filter(id => pode.has(id));
  }
  /** Marca/desmarca. true = ficou marcado; false = desmarcado; null = não é mais candidato. */
  function alternar(id) {
    id = String(id);
    if (!candidatos().some(c => c.id === id)) return null;
    const ids = ler();
    const tinha = ids.includes(id);
    salvar(tinha ? ids.filter(x => x !== id) : [...ids, id]);
    return !tinha;
  }
  /**
   * As chaves da roda, na ordem: administrador, depois os marcados (ordem em que foram marcados).
   * → [{ dono, provedor, apiKey, modelo }]. Administrador sem chave = [] (a rotina fica sem notas, como sempre).
   */
  function chaves() {
    const pa = dep.getPerfil(admin);
    if (!pa || !pa.apiKey) return [];
    const lista = [{ dono: pa.nome || 'administrador', provedor: pa.provedor, apiKey: pa.apiKey, modelo: pa.modelo }];
    for (const id of marcados()) {
      const p = dep.getPerfil(id);
      lista.push({ dono: nome(id), provedor: p.provedor, apiKey: p.apiKey, modelo: p.provedor === pa.provedor ? pa.modelo : p.modelo });
    }
    return lista;
  }
  /** O painel do /chavesauto: texto + botões ({ texto, dado }). */
  function painel() {
    const cs = candidatos(), ms = new Set(marcados()), pa = dep.getPerfil(admin) || {};
    const L = ['🔑 Revezamento de chaves do modo automático',
      pa.apiKey ? `Sua chave (${pa.provedor || '?'} · ${pa.modelo || '?'}) está sempre na roda.` : '⚠ Você está sem chave de IA (/config): sem ela o modo automático não gera notas, com ou sem revezamento.',
      cs.length ? 'Toque para marcar ou desmarcar. Cada nota do modo automático sai numa chave, em rodízio. Chave do mesmo provedor que o seu usa o SEU modelo.'
        : 'Nenhum outro usuário autorizado tem chave cadastrada (/config) — não há o que revezar.',
      'Vale só para o modo automático.'];
    const botoes = cs.map(c => ({ texto: `${ms.has(c.id) ? '✅' : '⬜'} ${c.nome} · ${c.provedor || '?'}`, dado: `cha:u:${c.id}` }));
    botoes.push({ texto: 'Concluir', dado: 'cha:x' });
    return { texto: L.join('\n'), botoes, marcados: ms.size, candidatos: cs.length };
  }
  return { candidatos, marcados, alternar, chaves, painel };
}

module.exports = { criarRevezamento, ARQ };
