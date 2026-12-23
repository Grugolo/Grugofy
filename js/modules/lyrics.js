// ── lyrics.js ────────────────────────────────────────────────────
// Recupero e visualizzazione lyrics sincronizzati (LRC) da lrclib.net.
// Nessuna chiave richiesta: API pubblica gratuita.
//
// Fonte: https://lrclib.net/api/get  e  https://lrclib.net/api/search
// Formato riga LRC: [mm:ss.xx] testo

import { store }     from '../core/store.js';
import { on, EV }    from '../core/events.js';
import { mediaEl, setYTCaptions } from '../core/player.js';
import { getSetting } from '../core/settings.js';

const LRCLIB_BASE = 'https://lrclib.net/api';

const lyricsEl = document.getElementById('lyricsLine');

/* ── Stato locale del modulo ────────────────────────────────────── */
let _currentLines = null;  // Array<{ time:number, text:string }> | null
let _pollTimer     = null;
let _lastLineIdx   = -1;
let _fetchToken    = 0;    // invalida richieste stantie se il brano cambia in fretta
let _loadedKey     = null; // brano per cui abbiamo già (o stiamo) caricato i lyrics
let _failedKey     = null; // brano con ricerche fallite…
let _failedLookups = 0;    // …e quante: dopo MAX_LOOKUPS smettiamo di riprovare
const MAX_LOOKUPS  = 3;

/* ── Reagisci ai cambi di brano ─────────────────────────────────── */
on(EV.PLAYER_CHANGE, () => _onTrackChanged());

/** Identifica il brano corrente: PLAYER_CHANGE scatta anche a play/pausa/buffering. */
function _trackKey() {
  if (store.currentYTId) return `yt:${store.currentYTId}`;
  if (store.currentIdx !== -1) return `local:${store.currentIdx}`;
  return null;
}

/** Senza lyrics, su un video YouTube si attivano i sottotitoli del video (se l'opzione è attiva). */
function _captions(on) {
  if (store.currentYTId && getSetting('captionsFallback')) setYTCaptions(on);
}

async function _onTrackChanged() {
  if (!getSetting('lyricsEnabled')) { _captions(true); return; } // disattivati: nessun fetch, nessun poll
  const key = _trackKey();
  if (key === _loadedKey) return; // stesso brano (play/pausa/buffering): niente nuovo fetch
  _loadedKey = key;
  _captions(false); // finché non si sa se i lyrics esistono, niente sottotitoli

  const token = ++_fetchToken;
  _stopPoll();
  _currentLines = null;
  _lastLineIdx  = -1;
  _hideLyrics();

  const query = _buildQuery();
  if (!query) return;

  // Già trovati in passato: niente rete (più veloce e meno dati inviati a lrclib).
  const lrc = _cacheGet(query.cacheKey) || await _fetchLRC(query);
  if (token !== _fetchToken) return; // il brano è già cambiato di nuovo, scarta risultato
  if (lrc) _cachePut(query.cacheKey, lrc);

  if (!lrc) {
    _hideLyrics();
    _captions(true);
    // Errore di rete o nessun risultato: al prossimo evento (play/pausa) si riprova,
    // fino a MAX_LOOKUPS volte per brano.
    if (_failedKey !== key) { _failedKey = key; _failedLookups = 0; }
    if (++_failedLookups < MAX_LOOKUPS) _loadedKey = null;
    return;
  }

  _currentLines = _parseLRC(lrc);
  if (!_currentLines.length) { _hideLyrics(); _captions(true); return; }

  _captions(false);
  _showLyrics();
  _startPoll();
}

/** Applica subito il cambio dell'impostazione "lyrics" (chiamata dalle impostazioni). */
export function applyLyricsSetting() {
  if (getSetting('lyricsEnabled')) {
    _loadedKey = null;
    _onTrackChanged();
  } else {
    _fetchToken++;
    _loadedKey = null;
    _stopPoll();
    _currentLines = null;
    _hideLyrics();
    _captions(true); // lyrics spenti: per i video YouTube ci pensano i sottotitoli
  }
}

/** Chiamata dalle impostazioni quando cambia l'interruttore dei sottotitoli di riserva. */
export function applyCaptionsSetting() {
  if (!getSetting('captionsFallback')) { setYTCaptions(false); return; }
  _loadedKey = null;
  _onTrackChanged();
}

/* ── Pulizia nomi ────────────────────────────────────────────────
   I titoli YouTube e i nomi file sono pieni di rumore ("(Official Video)",
   "[HD]", "feat. X", "- Topic", numeri di traccia…) che impedisce il match
   su lrclib. Versioni diverse (Live, Remix, Acoustic) NON si tolgono:
   hanno testi sincronizzati diversi.                                      */
const NOISE_RE = /\b(official|ufficiale|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|8k|mv|clip|remaster(?:ed)?|explicit|testo)\b/i;
const FEAT_RE  = /\b(feat|ft|featuring|prod)\b\.?/i;

function _cleanTitle(raw) {
  return String(raw || '')
    .replace(/[(\[{【「『][^)\]}】」』]*[)\]}】」』]/g, m => (NOISE_RE.test(m) || FEAT_RE.test(m)) ? ' ' : m)
    .replace(/\s+(feat|ft|featuring)\.?\s+.*$/i, '')                 // "Titolo feat. X"
    .replace(/\s*[|｜]\s*.*$/, '')                                    // "Titolo | Canale"
    .replace(/\s+(official|lyrics?|audio|video)(\s+(video|audio|music video))?\s*$/i, '')
    .replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
}

function _cleanArtist(raw) {
  return String(raw || '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s+official(\s+(channel|music))?$/i, '')
    .replace(/\s+/g, ' ').trim();
}

const SEP_RE = /\s+[-–—]\s+/;

/** "Artista - Titolo" → candidati {artist, track}; fallback su uploader/tag; ultimo: solo titolo. */
function _candidates(titleRaw, artistHint) {
  const t     = _cleanTitle(titleRaw);
  const hint  = _cleanArtist(artistHint);
  const parts = t.split(SEP_RE);
  const out   = [];

  if (hint && t) out.push({ artist: hint, track: t });                      // uploader/tag come artista
  if (parts.length >= 2) {
    out.unshift({ artist: _cleanArtist(parts[0]), track: parts.slice(1).join(' - ') }); // "Artista - Titolo"
    if (parts.length === 2) out.push({ artist: _cleanArtist(parts[1]), track: parts[0] }); // "Titolo - Artista"
  }
  out.push({ artist: '', track: parts.length >= 2 ? parts.slice(1).join(' - ') : t }); // solo titolo

  // niente duplicati / candidati vuoti
  const seen = new Set();
  return out.filter(c => c.track && !seen.has(_norm(c.artist + '|' + c.track)) && seen.add(_norm(c.artist + '|' + c.track)));
}

function _norm(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Somiglianza 0..1 tra due stringhe (coseno sui token). */
function _sim(a, b) {
  const A = new Set(_norm(a).split(' ').filter(Boolean));
  const B = new Set(_norm(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach(t => { if (B.has(t)) inter++; });
  return inter / Math.sqrt(A.size * B.size);
}

/* ── Costruzione query in base a locale/YouTube ─────────────────── */
function _buildQuery() {
  if (store.currentYTId && store.currentYTItem) {
    const { id, title, uploader, duration } = store.currentYTItem;
    return {
      cands: _candidates(title, uploader),
      duration: duration || 0,
      cacheKey: `yt:${id}`,
    };
  }

  if (store.currentIdx !== -1 && store.playlist[store.currentIdx]) {
    const t    = store.playlist[store.currentIdx];
    const file = t.file;
    const dur  = (isFinite(mediaEl.duration) && mediaEl.duration) || t.duration || 0;
    const cands = [];

    // Tag ID3/Vorbis (se già letti da jsmediatags): la fonte più affidabile
    if (t.tags?.title) cands.push(...(t.tags.artist ? [{ artist: _cleanArtist(t.tags.artist), track: _cleanTitle(t.tags.title) }] : []));

    // Nome file: "05 - Artista - Titolo.mp3", "Artista_-_Titolo", …
    const raw = file.name.replace(/\.[^/.]+$/, '').replaceAll('_', ' ').replace(/^\s*\d{1,3}\s*[-._)]*\s+/, '');
    cands.push(..._candidates(raw, ''));
    if (t.tags?.title) cands.push({ artist: '', track: _cleanTitle(t.tags.title) });

    return { cands, duration: dur, cacheKey: `local:${file.name}:${file.size}` };
  }

  return null;
}

/* ── Fetch lrclib.net ────────────────────────────────────────────
   Per ogni candidato: /get esatto (artista+titolo+durata), poi /search per
   campi; infine una ricerca libera "q". Ogni risultato della ricerca è
   valutato (titolo, artista, durata): meglio nessun testo che uno sbagliato. */
const REQUEST_TIMEOUT_MS = 8000;
const MIN_SCORE          = 3.5;

async function _getJSON(path, params) {
  const qs = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => { if (v) qs.set(k, String(v)); });

  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${LRCLIB_BASE}/${path}?${qs}`, { signal: ctrl.signal });
    return res.ok ? await res.json() : null;
  } catch (err) {
    console.warn(`[lyrics] errore /${path}:`, err.name === 'AbortError' ? 'timeout' : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function _pickBest(list, cand, duration) {
  if (!Array.isArray(list)) return null;

  let best = null, bestScore = 0;
  for (const r of list) {
    if (!r.syncedLyrics) continue;
    const nameSim   = _sim(r.trackName || r.name, cand.track);
    const artistSim = cand.artist ? _sim(r.artistName, cand.artist) : 0.5; // artista ignoto: neutro
    if (nameSim < 0.6) continue;                      // titolo diverso
    if (cand.artist && artistSim < 0.34) continue;    // artista chiaramente diverso

    let score = nameSim * 3 + artistSim * 2;
    if (duration && r.duration) {
      const d = Math.abs(r.duration - duration);
      score += d <= 2 ? 3 : d <= 5 ? 2 : d <= 10 ? 1 : d > 30 ? -2 : 0;
    }
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return bestScore >= MIN_SCORE ? best : null;
}

async function _fetchLRC({ cands, duration }) {
  if (!cands?.length) return null;

  const tried = cands.slice(0, 2);
  for (let i = 0; i < tried.length; i++) {
    const c = tried[i];

    if (i === 0 && c.artist) {                        // match esatto (lrclib tollera ±2 s di durata)
      const exact = await _getJSON('get', { track_name: c.track, artist_name: c.artist, duration: duration && Math.round(duration) });
      if (exact?.syncedLyrics) return exact.syncedLyrics;
    }

    const hit = _pickBest(await _getJSON('search', { track_name: c.track, artist_name: c.artist }), c, duration);
    if (hit) return hit.syncedLyrics;
  }

  // Ultima chance: ricerca libera (gestisce campi invertiti o artista sbagliato);
  // il risultato è valutato contro TUTTI i candidati, in qualunque orientamento.
  const first = cands[0];
  const list  = await _getJSON('search', { q: `${first.artist} ${first.track}`.trim() });
  for (const c of cands) {
    const hit = _pickBest(list, c, duration);
    if (hit) return hit.syncedLyrics;
  }
  return null;
}

/* ── Cache persistente dei lyrics trovati (ultimi 80 brani) ─────── */
const CACHE_KEY = 'grugofy_lyrics_cache';
const CACHE_MAX = 80;

function _cacheRead() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { return {}; }
}

function _cacheGet(key) {
  return _cacheRead()[key] || null;
}

function _cachePut(key, lrc) {
  const cache = _cacheRead();
  delete cache[key];                       // il più recente va in fondo
  cache[key] = lrc;
  Object.keys(cache).slice(0, Math.max(0, Object.keys(cache).length - CACHE_MAX)).forEach(k => delete cache[k]);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* spazio esaurito: si rifà dalla rete */ }
}

/* ── Parsing LRC → array ordinato { time, text } ──────────────────── */
function _parseLRC(lrcText) {
  const lines = [];
  const re = /\[(\d+):(\d+(?:\.\d+)?)\]/g;

  lrcText.split('\n').forEach(rawLine => {
    const matches = [...rawLine.matchAll(re)];
    if (!matches.length) return;
    const text = rawLine.replace(re, '').trim();
    matches.forEach(m => {
      const time = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      lines.push({ time, text });
    });
  });

  return lines.sort((a, b) => a.time - b.time);
}

/* ── Poll posizione riproduzione per aggiornare la riga corrente ─── */
function _startPoll() {
  _pollTimer = setInterval(_updateCurrentLine, 250);
}

function _stopPoll() {
  if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
}

function _updateCurrentLine() {
  if (!_currentLines || document.hidden) return;

  const pos = _getCurrentPosition();
  if (pos === null) return;

  // Trova l'ultima riga con time <= pos
  let idx = -1;
  for (let i = 0; i < _currentLines.length; i++) {
    if (_currentLines[i].time <= pos) idx = i;
    else break;
  }

  if (idx !== _lastLineIdx) {
    _lastLineIdx = idx;
    lyricsEl.textContent = idx >= 0 ? _currentLines[idx].text : '';
  }
}

function _getCurrentPosition() {
  if (store.currentYTId && store.ytReady && store.ytPlayer) {
    try { return store.ytPlayer.getCurrentTime() || 0; } catch { return null; }
  }
  return mediaEl.duration ? mediaEl.currentTime : null;
}

/* ── Visibilità riga lyrics ─────────────────────────────────────── */
function _showLyrics() {
  lyricsEl.classList.remove('hidden');
}

function _hideLyrics() {
  lyricsEl.classList.add('hidden');
  lyricsEl.textContent = '';
}
