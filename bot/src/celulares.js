// SisPode — Sistemas Legislativos · Autor: Vinicius Lara (VLQ) · © 2025-2026
'use strict';
// CELULARES DA BANCADA (11/12/2026) — /celulares e /celular, só do administrador.
//
// Pedido da Liderança: na mensagem de quem do Podemos ainda não votou, o celular ao lado do nome, para ligar com um
// toque. O número vai como TEXTO, no formato internacional com hífens (+55-61-98765-4321): o
// Telegram só torna tocável esse formato (com espaços, não — teste de 12/12/2026) e, no celular, o toque abre a ligação. Link "tel:" não é possível — o Telegram só aceita, em
// mensagem de bot, link de página (http/https/tg) —, e a mensagem do acompanhamento é texto puro de propósito (é
// editada a cada poucos segundos e não pode falhar por causa de marcação).
//
// Os números ficam SÓ no servidor do bot (bot/dados/celulares.json, fora do git), como as chaves de IA: nunca no
// Firebase, que é aberto. A chave de cada registro é o nome parlamentar normalizado (sem acento, minúsculo), que é
// como o painel de votação da Câmara traz o deputado.
const fs = require('fs');
const path = require('path');
const { DADOS_DIR } = require('./config');

const ARQUIVO = 'celulares.json';
const API_BANCADA = 'https://dadosabertos.camara.leg.br/api/v2/deputados?siglaPartido=PODE&itens=100&ordem=ASC&ordenarPor=nome';

/** "Marreca Filho (MA)" → "marreca filho". */
function chaveNome(nome) {
  return String(nome || '').replace(/\s*\([A-Z]{2}\)\s*$/, '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Número brasileiro no formato que os aplicativos reconhecem: "+55 61 98765-4321" (celular) ou "+55 61 3215-5876"
 * (fixo). Aceita com ou sem +55, parênteses, espaços e traços. Número que não fecha (DDD + 8 ou 9 dígitos) → null.
 */
function normalizarNumero(texto) {
  let d = String(texto || '').replace(/\D+/g, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  d = d.replace(/^0+/, '');   // o 0 da discagem de longa distância ("061 ...")
  if (!/^[1-9][1-9]\d{8,9}$/.test(d)) return null;
  const ddd = d.slice(0, 2), n = d.slice(2);
  if (n.length === 9 && n[0] !== '9') return null;        // celular de 9 dígitos começa por 9
  return `+55 ${ddd} ${n.slice(0, n.length - 4)}-${n.slice(-4)}`;
}

/**
 * Lê a lista colada: uma linha por deputado, "Nome – número" (aceita "-", "–", "—", ":" ou só espaço antes do
 * número; o "(UF)" depois do nome é opcional). Devolve { itens: [{ nome, numero }], invalidas: [linha] }.
 */
function lerLista(texto) {
  const itens = [], invalidas = [];
  for (const bruta of String(texto || '').split(/\r?\n/)) {
    const linha = bruta.replace(/^[\s•*·-]+/, '').trim();
    if (!linha) continue;
    const m = /^(.*?[^\d\s+(])[\s:–—-]+(\+?\(?\d[\d\s().-]{7,})$/.exec(linha);
    const numero = m && normalizarNumero(m[2]);
    const nome = m && m[1].replace(/[\s:–—-]+$/, '').trim();
    if (!m || !numero || !chaveNome(nome)) { invalidas.push(linha); continue; }
    itens.push({ nome, numero });
  }
  return { itens, invalidas };
}

function carregar() {
  try { return JSON.parse(fs.readFileSync(path.join(DADOS_DIR, ARQUIVO), 'utf8')) || {}; } catch (_) { return {}; }
}
function gravar(obj) {
  fs.mkdirSync(DADOS_DIR, { recursive: true });
  fs.writeFileSync(path.join(DADOS_DIR, ARQUIVO), JSON.stringify(obj, null, 2));
}

/** { chave: { nome, numero, em, por } } */
function listarCelulares() { return carregar(); }

/** O celular de um deputado pelo nome do painel ("Marreca Filho (MA)") — ou '' se não há cadastro. */
function celularDe(nome) {
  const r = carregar()[chaveNome(nome)];
  return (r && r.numero) || '';
}

function salvarCelulares(itens, por = '') {
  const todos = carregar(), em = new Date().toISOString();
  for (const { nome, numero } of itens) todos[chaveNome(nome)] = { nome, numero, em, ...(por ? { por } : {}) };
  gravar(todos);
  return todos;
}

function removerCelular(nome) {
  const todos = carregar(), k = chaveNome(nome);
  if (!todos[k]) return false;
  delete todos[k]; gravar(todos);
  return true;
}

/**
 * A bancada do Podemos em exercício, pela API de Dados Abertos: [{ nome, uf }]. null se a API não responder — aí os
 * nomes são gravados como vieram, com aviso de que não foram conferidos.
 */
async function bancadaPodemos(fetchImpl = fetch) {
  try {
    const r = await fetchImpl(API_BANCADA, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return null;
    const j = await r.json();
    const lista = (j.dados || []).map(d => ({ nome: String(d.nome || '').trim(), uf: String(d.siglaUf || '').trim() })).filter(d => d.nome);
    return lista.length ? lista : null;
  } catch (_) { return null; }
}

/**
 * Confere os nomes da lista com a bancada. Devolve { aceitos, desconhecidos }: o nome aceito passa a ser o da
 * Câmara (com a UF), que é o que o painel de votação mostra. Sem a bancada (API fora), todos são aceitos como vieram.
 */
function conferirComBancada(itens, bancada) {
  if (!bancada) return { aceitos: itens.slice(), desconhecidos: [] };
  const porChave = new Map(bancada.map(d => [chaveNome(d.nome), d]));
  const aceitos = [], desconhecidos = [];
  for (const it of itens) {
    const d = porChave.get(chaveNome(it.nome));
    if (d) aceitos.push({ nome: `${d.nome} (${d.uf})`, numero: it.numero });
    else desconhecidos.push(it);
  }
  return { aceitos, desconhecidos };
}

/** Formato que o Telegram torna clicável (testado em 12/12/2026: "+55-11-98733-4807" abre a ligação;
 *  "+55 11 98733-4807", com espaços, não). O número é guardado com espaços e convertido só na exibição. */
function numeroClicavel(n) { return String(n || '').trim().replace(/\s+/g, '-'); }

module.exports = { chaveNome, normalizarNumero, numeroClicavel, lerLista, listarCelulares, celularDe, salvarCelulares, removerCelular, bancadaPodemos, conferirComBancada, ARQUIVO };
