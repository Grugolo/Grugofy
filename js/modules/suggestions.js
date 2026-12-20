// ── suggestions.js ───────────────────────────────────────────────
// Brani suggeriti sotto il video YouTube dell'expanded player.
//
// L'endpoint "related" di YouTube è stato rimosso dall'API, quindi due fonti:
//  • "Stesso canale" (default): ultimi caricamenti del canale del brano
//    (playlist uploads). Costo ≈ 3 unità quota.
//  • "Simili": ricerca musicale per artista + titolo. Costo 100 unità,
//    quindi parte solo quando si tocca la scheda.
// Si carica solo a player aperto e con un brano YouTube in riproduzione.

import { store }                        from '../core/store.js';
import { getSetting }                   from '../core/settings.js';
import { on, EV }                       from '../core/events.js';
import { fetchYT, fetchDurations }      from './ytApi.js';
import { makeTrackEl }                  from './localFiles.js';
import { decodeHtml }                   from '../utils.js';

const panel   = document.getElementById('suggestions');
const listEl  = document.getElementById('suggList');
const tabsEl  = panel.querySelector('.sugg-tabs');
const tabs    = [...panel.querySelectorAll('.sugg-tab')];
const expanded = document.getElementById('expandedPlayer');

const ROW_INDEX_BASE = 90000; // evita collisioni di id con le righe della libreria
const MAX_RESULTS    = 20;

const _cache = new Map(); // "mode:videoId" → items
let _mode        = 'channel';
let _renderedKey = null;
let _loadingKey  = null; // richiesta in corso (PLAYER_CHANGE scatta spesso: niente fetch doppi)

on(EV.EXPANDED_TOGGLE, () => refresh());
on(EV.PLAYER_CHANGE,   () => refresh());

tabs.forEach(tab => tab.addEventListener('click', () => {
  _mode = tab.dataset.mode;
  tabs.forEach(t => t.classList.toggle('active', t === tab));
  refresh();
}));

/** Schede abilitate nelle impostazioni (nell'ordine in cui compaiono). */
function _enabledModes() {
  const modes = [];
  if (getSetting('suggestChannel')) modes.push('channel');
  if (getSetting('suggestSimilar')) modes.push('similar');
  return modes;
}

/** Chiamata dalle impostazioni quando cambiano gli interruttori. */
export function applySuggestionsSettings() {
  _renderedKey = null;
  _loadingKey  = null;
  refresh();
}

async function refresh() {
  const modes = _enabledModes();
  const id    = store.currentYTId;
  panel.hidden = !(modes.length && id && expanded.classList.contains('open'));
  if (panel.hidden) return;

  // Con una sola fonte attiva le schede spariscono; la scheda corrente deve essere tra quelle attive.
  if (!modes.includes(_mode)) _mode = modes[0];
  tabsEl.hidden = modes.length < 2;
  tabs.forEach(t => { t.hidden = !modes.includes(t.dataset.mode); t.classList.toggle('active', t.dataset.mode === _mode); });

  const mode = _mode;
  const key  = `${mode}:${id}`;
  if (key === _renderedKey || key === _loadingKey) return;

  if (_cache.has(key)) { _render(_cache.get(key)); _renderedKey = key; return; }

  _renderedKey = null;
  _loadingKey  = key;
  listEl.innerHTML = '<div class="sugg-empty">Caricamento…</div>';

  let items = [];
  try {
    items = mode === 'channel' ? await _fromChannel(store.currentYTItem) : await _similar(store.currentYTItem);
  } catch (err) {
    console.warn('[suggestions]', err);
  }

  if (_loadingKey === key) _loadingKey = null;

  // Nel frattempo brano o scheda sono cambiati: scarta.
  if (store.currentYTId !== id || _mode !== mode) return;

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

/** Canale del brano, se non già noto (es. coda ripristinata): 1 unità quota. */
async function _lookupChannelId(item) {
  const data = await fetchYT('videos', { part: 'snippet', id: item.id });
  const channelId = data?.items?.[0]?.snippet?.channelId;
  if (channelId) item.channelId = channelId;
  return channelId || null;
}
