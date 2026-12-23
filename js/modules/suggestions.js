// ── suggestions.js ───────────────────────────────────────────────
// Brani suggeriti sotto il riquadro dell'expanded player.
//
// L'endpoint "related" di YouTube è stato rimosso dall'API, quindi due fonti:
//  • "Stesso canale": ultimi caricamenti del canale del brano (playlist
//    uploads). Costo ≈ 3 unità quota.
//  • "Simili": ricerca musicale per artista + titolo. Costo 100 unità: per
//    i video YouTube parte solo quando si tocca la scheda; se è l'unica
//    fonte disponibile parte da sola, ma solo dopo 1,2 s di ascolto (così
//    saltare brani in fretta non brucia quota).
//
// File locali: i suggeriti compaiono se almeno una delle due opzioni è attiva.
//  • "Simili": ricerca col nome del file ripulito (come nella barra, senza
//    estensione né eventuale id YouTube).
//  • "Stesso canale": solo se nel nome del file c'è l'id YouTube del video
//    (es. "Titolo [dQw4w9WgXcQ]"): il canale si ricava da quell'id.
// Si carica solo a player aperto.

import { store }                        from '../core/store.js';
import { getSetting }                   from '../core/settings.js';
import { on, EV }                       from '../core/events.js';
import { fetchYT, fetchDurations }      from './ytApi.js';
import { makeTrackEl }                  from './localFiles.js';
import { decodeHtml }                   from '../utils.js';

const panel    = document.getElementById('suggestions');
const listEl   = document.getElementById('suggList');
const tabsEl   = panel.querySelector('.sugg-tabs');
const tabs     = [...panel.querySelectorAll('.sugg-tab')];
const expanded = document.getElementById('expandedPlayer');

const ROW_INDEX_BASE = 90000; // evita collisioni di id con le righe della libreria
const MAX_RESULTS    = 20;
const SIMILAR_DELAY  = 1200;  // ms di ascolto prima di spendere 100 unità quota in automatico

const _cache = new Map(); // "mode:chiave-brano" → items
let _preferred   = 'channel'; // ultima scheda scelta dall'utente (non viene toccata dai ripieghi automatici)
let _mode        = 'channel'; // scheda effettiva per il brano corrente
let _renderedKey = null;
let _loadingKey  = null; // richiesta in corso (PLAYER_CHANGE scatta spesso: niente fetch doppi)

on(EV.EXPANDED_TOGGLE, () => refresh());
on(EV.PLAYER_CHANGE,   () => refresh());

tabs.forEach(tab => tab.addEventListener('click', () => {
  _preferred = _mode = tab.dataset.mode;
  tabs.forEach(t => t.classList.toggle('active', t === tab));
  refresh();
}));

/** Chiamata dalle impostazioni quando cambiano gli interruttori. */
export function applySuggestionsSettings() {
  _renderedKey = null;
  _loadingKey  = null;
  refresh();
}

/* ── Contesto: brano YouTube o file locale ─────────────────────── */

/**
 * Titolo ripulito (come nella barra: nome file senza estensione) ed eventuale id YouTube
 * incorporato nel nome: "Titolo [id]", "Titolo (id)", "Titolo-id" (formati di yt-dlp).
 */
function _localInfo(fileName) {
  let title = fileName.replace(/\.[^/.]+$/, '');
  const m   = title.match(/[\[(]([\w-]{11})[\])]/) || title.match(/[-_ ]([\w-]{11})$/);
  const videoId = m ? m[1] : null;
  if (m) title = title.replace(m[0], ' ');
  title = title.replaceAll('_', ' ').replace(/\s+/g, ' ').replace(/[\s-]+$/, '').trim();
  return { title, videoId };
}

function _context() {
  if (store.currentYTId && store.currentYTItem) {
    return { key: `yt:${store.currentYTId}`, kind: 'yt', item: store.currentYTItem };
  }
  const track = store.currentIdx !== -1 ? store.playlist[store.currentIdx] : null;
  if (!track) return null;

  const { title, videoId } = _localInfo(track.file.name);
  return {
    key:  `local:${store.currentIdx}:${track.file.name}`,
    kind: 'local',
    item: { id: videoId, title, uploader: '' },
  };
}

/** Schede disponibili per il brano corrente, in base alle impostazioni. */
function _modesFor(ctx) {
  const modes = [];
  if (getSetting('suggestChannel')) modes.push('channel');
  if (getSetting('suggestSimilar')) modes.push('similar');
  if (ctx.kind === 'yt' || !modes.length) return modes;

  // File locale: "simili" sempre (qualunque opzione sia attiva); "stesso canale" solo con l'id nel nome.
  const local = ['similar'];
  if (ctx.item.id && modes.includes('channel')) local.unshift('channel');
  return local;
}

const _isCurrent = (key, mode) => _context()?.key === key && _mode === mode;

async function refresh() {
  const ctx   = _context();
  const modes = ctx ? _modesFor(ctx) : [];
  panel.hidden = !(modes.length && expanded.classList.contains('open'));
  if (panel.hidden) return;

  // Con una sola fonte le schede spariscono; la scheda corrente deve essere tra quelle disponibili.
  _mode = modes.includes(_preferred) ? _preferred : modes[0];
  tabsEl.hidden = modes.length < 2;
  tabs.forEach(t => { t.hidden = !modes.includes(t.dataset.mode); t.classList.toggle('active', t.dataset.mode === _mode); });

  const mode = _mode;
  const key  = `${mode}:${ctx.key}`;
  if (key === _renderedKey || key === _loadingKey) return;

  if (_cache.has(key)) { _render(_cache.get(key)); _renderedKey = key; return; }

  _renderedKey = null;
  _loadingKey  = key;
  listEl.innerHTML = '<div class="sugg-empty">Caricamento…</div>';

  // Ricerca automatica (100 unità): aspetta che il brano "tenga" prima di pagarla.
  if (mode === 'similar' && (ctx.kind === 'local' || modes.length === 1)) {
    await new Promise(r => setTimeout(r, SIMILAR_DELAY));
    if (!_isCurrent(ctx.key, mode)) { if (_loadingKey === key) _loadingKey = null; return; }
  }

  let items = [];
  try {
    items = mode === 'channel' ? await _fromChannel(ctx.item) : await _similar(ctx.item);
  } catch (err) {
    console.warn('[suggestions]', err);
  }

  if (_loadingKey === key) _loadingKey = null;

  // Nel frattempo brano o scheda sono cambiati: scarta.
  if (!_isCurrent(ctx.key, mode)) return;

  if (items.length) _cache.set(key, items); // i risultati vuoti (errore/quota) non si memorizzano: si riprova
  _render(items);
  _renderedKey = key;
}

function _render(items) {
  listEl.innerHTML = '';
  if (!items.length) {
    listEl.innerHTML = '<div class="sugg-empty">Nessun suggerimento disponibile.</div>';
    return;
  }
  items.forEach((item, i) => listEl.appendChild(makeTrackEl(item, '', ROW_INDEX_BASE + i, true)));
}

/* ── Fonti ──────────────────────────────────────────────────────── */

async function _fromChannel(current) {
  const channelId = current.channelId || await _lookupChannelId(current);
  if (!channelId || !channelId.startsWith('UC')) return [];

  // Playlist "uploads" del canale: stesso id con prefisso UU al posto di UC.
  const data = await fetchYT('playlistItems', {
    part: 'snippet',
    playlistId: 'UU' + channelId.slice(2),
    maxResults: MAX_RESULTS + 1,
  });

  const raw = (data?.items || [])
    .filter(it => it.snippet?.resourceId?.videoId
               && it.snippet.resourceId.videoId !== current.id
               && it.snippet.title !== 'Private video' && it.snippet.title !== 'Deleted video')
    .slice(0, MAX_RESULTS)
    .map(it => ({
      id:          it.snippet.resourceId.videoId,
      title:       it.snippet.title,
      thumb:       it.snippet.thumbnails?.medium?.url || '',
      uploader:    it.snippet.videoOwnerChannelTitle || it.snippet.channelTitle || 'YouTube',
      publishedAt: it.snippet.publishedAt || null,
    }));

  return _withDurations(raw);
}

async function _similar(current) {
  const artist = (current.uploader || '').replace(/\s*-\s*Topic$/i, '');
  const data = await fetchYT('search', {
    part: 'snippet',
    type: 'video',
    videoCategoryId: '10', // Musica
    maxResults: MAX_RESULTS,
    q: `${artist} ${decodeHtml(current.title)}`.trim(),
  });

  const raw = (data?.items || [])
    .filter(it => it.id?.videoId && it.id.videoId !== current.id)
    .map(it => ({
      id:          it.id.videoId,
      title:       decodeHtml(it.snippet.title),
      thumb:       it.snippet.thumbnails?.medium?.url || '',
      uploader:    decodeHtml(it.snippet.channelTitle || 'YouTube'),
      publishedAt: it.snippet.publishedAt || null,
    }));

  return _withDurations(raw);
}

async function _withDurations(raw) {
  const durations = await fetchDurations(raw.map(r => r.id));
  return raw.map(r => ({ type: 'youtube', ...r, duration: durations[r.id] || 0 }));
}

/** Canale del video (id YouTube), se non già noto: 1 unità quota. Un id inesistente dà null. */
async function _lookupChannelId(item) {
  if (!item.id) return null;
  const data = await fetchYT('videos', { part: 'snippet', id: item.id });
  const channelId = data?.items?.[0]?.snippet?.channelId;
  if (channelId) item.channelId = channelId;
  return channelId || null;
}
