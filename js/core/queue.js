// ── queue.js ─────────────────────────────────────────────────────
// Logica coda + playlist salvate. Nessuna dipendenza diretta da
// player.js o dalla UI: comunica tramite callback iniettate
// (wirePlayback) ed event bus (QUEUE_CHANGE).

import { store }        from './store.js';
import { showToast, parseISO8601, shareOrCopy } from '../utils.js';
import { isSpotifyLink, fetchSpotifyTracks } from '../modules/spotify.js';
import { saveState }    from './persist.js';
import { emit, EV }     from './events.js';
import { fetchYT, fetchDurations } from '../modules/ytApi.js';
import { getSetting }   from './settings.js';

const LS_KEY = 'f_p';

/* ── Wiring con player.js (evita import ciclico) ───────────────── */
let _playLocal = null;
let _playYT    = null;

/**
 * Chiamata una volta da main.js per fornire a queue.js le funzioni
 * di riproduzione, senza che queue.js debba importare player.js.
 */
export function wirePlayback({ playLocal, playYT }) {
  _playLocal = playLocal;
  _playYT    = playYT;
}

/* ── Wiring con la UI (evita import ciclico con ui/queueUI.js) ──── */
let _refreshQueueUI    = () => {};
let _refreshPlaylistUI = () => {};

export function wireQueueUI({ refreshQueue, refreshPlaylists }) {
  _refreshQueueUI    = refreshQueue    || _refreshQueueUI;
  _refreshPlaylistUI = refreshPlaylists || _refreshPlaylistUI;
}

/* ── helpers ────────────────────────────────────────────────────── */
/**
 * Notifica coda modificata: aggiorna UI, salva stato, emette evento.
 * Pubblica così altri moduli (es. importModal.js) possono aggiungere
 * più elementi alla coda e notificare una sola volta.
 */
export function queueChanged() {
  _refreshQueueUI();
  saveState();
  emit(EV.QUEUE_CHANGE);
}

/** Aggiunge più elementi in blocco, in cima o in fondo (ordine preservato), con un solo notify. */
export function addToQueue(items, top = false) {
  if (!items.length) return;
  top ? store.queue.unshift(...items) : store.queue.push(...items);
  queueChanged();
}

export function enqueue(item, top = false) {
  top ? store.queue.unshift(item) : store.queue.push(item);
  showToast(top ? 'In cima ↑' : 'In fondo ↓');
  if (navigator.vibrate) navigator.vibrate(30);
  queueChanged();
}

/**
 * Estrae il primo elemento della coda e lo riproduce.
 * (L'ordine casuale si ottiene riordinando davvero la coda: vedi shuffleQueue.)
 */
export function dequeueNext() {
  if (!store.queue.length) return false;

  const [item] = store.queue.splice(0, 1);
  queueChanged();

  if (item.type === 'youtube') {
    _playYT?.(item);
  } else {
    const plIdx = store.playlist.indexOf(item);
    if (plIdx !== -1) _playLocal?.(plIdx);
  }
  return true;
}

/* ── Ordine precedente allo shuffle ──────────────────────────────
   Alla prima pressione di shuffle si ricorda l'ordine della coda; quando lo
   shuffle torna spento viene ripristinato. I brani aggiunti nel frattempo
   restano in fondo; quelli già riprodotti o rimossi semplicemente non ci sono.
   Un riordino manuale o lo svuotamento annullano il ripristino.            */
let _queueSnapshot = null;

export function snapshotQueueOrder() {
  _queueSnapshot = [...store.queue];
}

export function restoreQueueOrder() {
  if (!_queueSnapshot) return;

  const rank = new Map();
  _queueSnapshot.forEach((item, i) => { if (!rank.has(item)) rank.set(item, i); });
  const pos = item => rank.has(item) ? rank.get(item) : Infinity;

  store.queue.sort((a, b) => (pos(a) > pos(b)) - (pos(a) < pos(b))); // stabile: i nuovi mantengono l'ordine reciproco
  _queueSnapshot = null;
  queueChanged();
}

/** Riordina la coda in modo casuale (Fisher-Yates). */
export function shuffleQueue() {
  const q = store.queue;
  if (q.length < 2) return;
  for (let i = q.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [q[i], q[j]] = [q[j], q[i]];
  }
  queueChanged();
}

export function removeFromQueue(i) {
  store.queue.splice(i, 1);
  queueChanged();
}

export function clearQueue() {
  store.queue = [];
  _queueSnapshot = null;
  queueChanged();
}

export function reorderQueue(from, to) {
  if (from === to) return;
  _queueSnapshot = null; // riordino manuale: vince sull'ordine precedente allo shuffle
  const [item] = store.queue.splice(from, 1);
  store.queue.splice(to, 0, item);
  queueChanged();
}

export function loadPlaylists() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; }
  catch { return {}; }
}

export function saveQueueAsPlaylist(name) {
  if (!name?.trim() || !store.queue.length) return;
  const all = loadPlaylists();
  all[name] = store.queue.map(_serialize);
  localStorage.setItem(LS_KEY, JSON.stringify(all));
  _refreshPlaylistUI();
}

export function saveHistoryAsPlaylist(name) {
  if (!name?.trim()) return;

  const entries = store.playHistory
    .map(entry => {
      if (entry && typeof entry === 'object' && entry.yt) {
        return { yt: true, id: entry.id, title: entry.title, duration: entry.duration || 0 };
      }
      const track = store.playlist[entry];
      return track ? { n: track.file.name, f: track.folder } : null;
    })
    .filter(Boolean);

  if (store.currentYTId && store.currentYTItem) {
    entries.push({ yt: true, id: store.currentYTId, title: store.currentYTItem.title, duration: store.currentYTItem.duration || 0 });
  } else if (store.currentIdx !== -1 && store.playlist[store.currentIdx]) {
    const cur = store.playlist[store.currentIdx];
    entries.push({ n: cur.file.name, f: cur.folder });
  }

  if (!entries.length) { showToast('Vuota!'); return; }

  const all = loadPlaylists();
  all[name] = entries;
  localStorage.setItem(LS_KEY, JSON.stringify(all));
  _refreshPlaylistUI();
  showToast('Cronologia salvata');
}

export function loadPlaylistIntoQueue(name, top = false) {
  const all = loadPlaylists();
  if (!all[name]) return;

  const items = [];
  all[name].forEach(s => {
    if (s.yt) {
      items.push({
        type:     'youtube',
        id:       s.id,
        title:    s.title,
        thumb:    `https://img.youtube.com/vi/${s.id}/mqdefault.jpg`,
        duration: s.duration || 0,
      });
    } else {
      const match = store.playlist.find(x => x.file.name === s.n && x.folder === s.f);
      if (match) items.push(match);
    }
  });

  addToQueue(items, top);
  showToast(top ? 'Caricata in cima ↑' : 'Caricata!');
}

export function deletePlaylist(name) {
  const all = loadPlaylists();
  delete all[name];
  localStorage.setItem(LS_KEY, JSON.stringify(all));
  _refreshPlaylistUI();
}

/**
 * Importa una playlist da un array di righe di testo (usata per i file
 * .txt caricati dalla libreria locale). A differenza di
 * `parseLinesToQueueItems`, qui gestiamo anche righe CSV che referenziano
 * file locali ("Titolo, NomeFile.mp3"), dato che la libreria è già
 * caricata in questo contesto.
 * @param {string} name - Nome della playlist
 * @param {string[]} lines - Righe del file .txt
 */
export async function importPlaylistFromLines(name, lines) {
  if (!lines || !lines.length) return;

  const parsedItems   = [];
  const spotifyErrors = [];

  for (const rawLine of splitLinkLines(lines)) {
    const line = rawLine.replace(/\r/g, '').trim();

    // Ignora righe vuote o commenti
    if (!line || line.startsWith('#')) continue;

    const parts = line.split(',').map(p => p.trim());

    // 0. Link Spotify (brano, album, playlist)
    if (isSpotifyLink(line)) {
      (await _resolveSpotifyLine(line, { errors: spotifyErrors }))
        .forEach(it => parsedItems.push({ yt: true, id: it.id, title: it.title, duration: it.duration || 0 }));
    }
    // 1. Link YouTube (video, playlist, lista anonima watch_videos): va controllato
    //    PRIMA del CSV, perché i link watch_videos contengono virgole.
    else if (_isYouTubeLink(line)) {
      const items = await fetchYouTubeItemsFromUrl(line);
      items.forEach(it => parsedItems.push({ yt: true, id: it.id, title: it.title, duration: it.duration || 0 }));
    }
    // 2. Formato Esportato CSV (almeno 2 campi: Titolo, ID/Filename, [Durata/Cartella])
    else if (parts.length >= 2) {
      const [col1, col2, col3] = parts;

      if (/^[A-Za-z0-9_-]{11}$/.test(col2)) {
        parsedItems.push({
          yt: true,
          id: col2,
          title: col1,
          duration: parseInt(col3, 10) || 0
        });
      } else {
        // Riferimento a file locale: gestito solo qui, non in parseLinesToQueueItems.
        parsedItems.push({
          n: col1,
          f: col2,
          yt: false
        });
      }
    }
    // 3. Testo semplice: ricerca automatica (con preferenza audio ufficiale)
    else {
      const item = await _searchBestResult(line);
      if (item) parsedItems.push({ yt: true, id: item.id, title: item.title, duration: item.duration || 0 });
    }
  }

  if (!parsedItems.length) {
    showToast(spotifyErrors[0] || 'Nessun brano valido trovato nel file');
    return;
  }

  // Completa le durate mancanti (righe senza durata o trovate per testo)
  await _fillMissingDurations(parsedItems.filter(it => it.yt));

  const allPlaylists = loadPlaylists();
  allPlaylists[name] = parsedItems;
  localStorage.setItem(LS_KEY, JSON.stringify(allPlaylists));
  _refreshPlaylistUI();

  showToast(`Playlist "${name}" importata (${parsedItems.length} brani)`);
}

/**
 * Converte righe di testo libero in item pronti per la coda
 * (`{type:'youtube', id, title, thumb, duration, uploader}`).
 * Riconosce, riga per riga: CSV "Titolo, ytid, [durata]", URL diretto
 * YouTube, o testo libero (ricerca automatica con fallback chiavi,
 * con preferenza opzionale per audio ufficiale — vedi settings.js).
 * Usata sia per l'import di playlist salvate sia per l'inserimento
 * diretto in coda dalla modale "+".
 * @param {string[]} lines
 * @returns {Promise<Array<object>>}
 */
export async function parseLinesToQueueItems(lines, { onProgress, errors } = {}) {
  if (!lines || !lines.length) return [];

  const results = [];

  for (const rawLine of splitLinkLines(lines)) {
    const line = rawLine.replace(/\r/g, '').trim();
    if (!line || line.startsWith('#')) continue;

    const parts = line.split(',').map(p => p.trim());

    // 0. Link Spotify (brano, album, playlist): letti e cercati su YouTube
    if (isSpotifyLink(line)) {
      results.push(...await _resolveSpotifyLine(line, { onProgress, errors }));
      continue;
    }

    // 1. Link YouTube (video, playlist, lista anonima watch_videos): prima del CSV,
    //    perché i link watch_videos contengono virgole. Riusa il parser dei link,
    //    che gestisce anche la paginazione delle playlist.
    if (_isYouTubeLink(line)) {
      results.push(...await fetchYouTubeItemsFromUrl(line));
      continue;
    }

    // 2. CSV: "Titolo, ytid, [durata]" — solo se col2 è un ID YouTube valido
    //    (11 caratteri alfanumerici/underscore/trattino). Righe CSV per file
    //    locali ("Titolo, NomeFile.mp3") non sono gestibili qui: non abbiamo
    //    la libreria locale caricata in questo contesto, vengono ignorate.
    if (parts.length >= 2 && /^[A-Za-z0-9_-]{11}$/.test(parts[1])) {
      const [title, id, durationStr] = parts;
      results.push({
        type:     'youtube',
        id,
        title,
        thumb:    `https://img.youtube.com/vi/${id}/mqdefault.jpg`,
        duration: parseInt(durationStr, 10) || 0,
        uploader: '',
      });
      continue;
    }

    // 3. Testo libero: ricerca automatica (con preferenza audio ufficiale
    //    se attiva nelle impostazioni).
    const item = await _searchBestResult(line);
    if (item) results.push(item);
  }

  // Un'unica videos.list (a blocchi da 50) per tutte le durate mancanti
  await _fillMissingDurations(results);

  return results;
}

/**
 * Completa `duration` (in place) per gli elementi YouTube che ne sono
 * privi (0/undefined): righe CSV senza durata e risultati trovati per
 * testo. Usa fetchDurations: 1 unità quota ogni 50 id, con cache.
 * @param {Array<{id:string, duration?:number}>} items
 */
async function _fillMissingDurations(items) {
  const missing = items.filter(it => it && it.id && !it.duration);
  if (!missing.length) return;

  const map = await fetchDurations(missing.map(it => it.id));
  missing.forEach(it => { it.duration = map[it.id] || 0; });
}

/**
 * Cerca su YouTube una query testuale e sceglie il risultato migliore.
 * Se la preferenza "audio ufficiale" è attiva, tra i primi risultati
 * privilegia un canale "Topic" (auto-generato da YouTube per la musica
 * ufficiale) o un titolo che contiene esplicitamente "official audio"/
 * "audio ufficiale". Se nessuno corrisponde, usa il primo risultato
 * normale — non blocchiamo mai una ricerca solo per questa preferenza.
 */
/* ── Spotify → YouTube ───────────────────────────────────────────
   Ogni brano Spotify (artista + titolo) viene cercato su YouTube: 100 unità
   di quota a ricerca. Per non pagarle due volte l'esito è in cache
   (localStorage, ultimi SP_CACHE_MAX brani).                              */
const SP_CACHE_KEY = 'grugofy_sp_cache';
const SP_CACHE_MAX = 500;
const SP_PARALLEL  = 3;

const _firstArtist = a => (a || '').split(',')[0].trim();
const _spKey = t => `${_firstArtist(t.artist)}|${t.title}`.toLowerCase().replace(/\s+/g, ' ').trim();

function _spCacheRead() {
  try { return JSON.parse(localStorage.getItem(SP_CACHE_KEY)) || {}; } catch { return {}; }
}

function _spCachePut(key, item) {
  const cache = _spCacheRead();
  delete cache[key];
  cache[key] = item;
  const extra = Object.keys(cache).length - SP_CACHE_MAX;
  if (extra > 0) Object.keys(cache).slice(0, extra).forEach(k => delete cache[k]);
  try { localStorage.setItem(SP_CACHE_KEY, JSON.stringify(cache)); } catch { /* spazio esaurito: si cerca di nuovo */ }
}

async function _youtubeForSpotify(track) {
  const key    = _spKey(track);
  const cached = _spCacheRead()[key];
  if (cached) return { ...cached };

  const query = [_firstArtist(track.artist), track.title].filter(Boolean).join(' - ');
  const item  = await _searchBestResult(query);
  if (item) _spCachePut(key, item);
  return item;
}

/** Link Spotify → brani YouTube (stesso ordine). Gli errori vanno in `errors`, mai lanciati. */
async function _resolveSpotifyLine(line, { onProgress, errors } = {}) {
  let sp;
  try {
    sp = await fetchSpotifyTracks(line);
  } catch (err) {
    errors?.push(err.message);
    return [];
  }

  const total = sp.tracks.length;
  const found = new Array(total);
  let done = 0;
  onProgress?.(0, total, sp.name);

  await _mapLimit(sp.tracks, SP_PARALLEL, async (track, i) => {
    try { found[i] = await _youtubeForSpotify(track); } catch { /* brano saltato */ }
    onProgress?.(++done, total, sp.name);
  });

  if (!found.some(Boolean)) errors?.push('Nessun brano trovato su YouTube per questo link Spotify');
  return found.filter(Boolean);
}

/** Come Promise.all(arr.map(fn)) ma con al massimo `limit` esecuzioni in parallelo. */
async function _mapLimit(arr, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < arr.length) { const i = next++; await fn(arr[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, worker));
}

async function _searchBestResult(query) {
  const wantOfficial = getSetting('preferOfficialAudio');
  const maxResults = wantOfficial ? 5 : 1;

  const data = await fetchYT('search', { part: 'snippet', type: 'video', maxResults, q: query });
  const items = data?.items || [];
  if (!items.length) return null;

  let chosen = items[0];

  if (wantOfficial) {
    const officialMatch = items.find(it => _looksLikeOfficialAudio(it.snippet));
    if (officialMatch) chosen = officialMatch;
  }

  return {
    type:     'youtube',
    id:       chosen.id.videoId,
    title:    chosen.snippet.title,
    thumb:    chosen.snippet.thumbnails?.medium?.url || '',
    duration: 0, // completata in blocco da _fillMissingDurations (videos.list)
    uploader: chosen.snippet.channelTitle || 'YouTube',
  };
}

/** Euristica: canale "Topic" (musica ufficiale auto-generata da YouTube) o titolo con "official audio". */
function _looksLikeOfficialAudio(snippet) {
  const channel = (snippet.channelTitle || '').toLowerCase();
  const title    = (snippet.title || '').toLowerCase();
  return channel.endsWith('- topic')
    || channel.endsWith('-topic')
    || /\bofficial\s*audio\b/.test(title)
    || /\baudio\s*ufficiale\b/.test(title);
}

/* ═══════════════════════════════════════════════════════════════════
   IMPORT DA LINK YOUTUBE (video singolo o playlist intera)
   ═══════════════════════════════════════════════════════════════════
   Costo quota: playlistItems.list = 1 unità ogni 50 brani, videos.list
   (durate, via fetchDurations) = 1 unità ogni 50 id. Import anche di playlist molto grandi
   costa quindi pochissimo — nessun limite artificiale applicato qui.
   ═══════════════════════════════════════════════════════════════════ */

const YT_VIDEO_ID_RE    = /[?&]v=([\w-]{11})/;
const YT_SHORT_ID_RE    = /youtu\.be\/([\w-]{11})/;
const YT_PLAYLIST_ID_RE = /[?&]list=([\w-]+)/;
const YT_VIDEO_IDS_RE   = /[?&]video_ids=([^&#]+)/; // lista anonima: watch_videos?video_ids=a,b,c

/**
 * Spezza ogni riga prima di ogni "http(s)://": più link incollati di seguito
 * (anche senza a capo, o separati da virgole/spazi) diventano righe distinte.
 * Il testo attorno a un link sulla stessa riga (etichette) viene scartato.
 * Le righe senza link e i commenti (#) restano invariati.
 */
export function splitLinkLines(lines) {
  return (lines || []).flatMap(raw => {
    const line = String(raw).replace(/\r/g, '').trim();
    if (!line || line.startsWith('#') || !/https?:\/\//i.test(line)) return [line];
    return line.split(/(?=https?:\/\/)/i)
      .filter(seg => /^https?:\/\//i.test(seg))
      .map(seg => seg.trim().split(/\s/)[0].replace(/[,;]+$/, '')); // un URL non contiene spazi
  }).filter(Boolean);
}

const _isYouTubeLink = line => line.includes('youtube.com/') || line.includes('youtu.be/');

/**
 * Riconosce e importa un link YouTube: video singolo o playlist intera
 * (con paginazione automatica di tutte le pagine necessarie).
 * @param {string} url
 * @returns {Promise<Array<object>>} elementi { type:'youtube', id, title, thumb, duration, uploader }
 */
export async function fetchYouTubeItemsFromUrl(url) {
  // Lista anonima: gli id sono nel link stesso (separati da virgola, anche come %2C).
  const idsParam = url.match(YT_VIDEO_IDS_RE)?.[1];
  if (idsParam) {
    const ids = decodeURIComponent(idsParam).split(',').map(x => x.trim()).filter(x => /^[\w-]{11}$/.test(x));
    return _fetchVideosByIds(ids);
  }

  const listId = url.match(YT_PLAYLIST_ID_RE)?.[1];

  if (listId) {
    return _fetchFullPlaylist(listId);
  }

  const videoId = url.match(YT_VIDEO_ID_RE)?.[1] || url.match(YT_SHORT_ID_RE)?.[1];
  if (videoId) return _fetchVideosByIds([videoId]);

  return [];
}

/** Dettagli (titolo, canale, durata) di uno o più video, a blocchi da 50, nell'ordine richiesto. */
async function _fetchVideosByIds(ids) {
  const byId = new Map();

  for (let i = 0; i < ids.length; i += 50) {
    const data = await fetchYT('videos', { part: 'snippet,contentDetails', id: ids.slice(i, i + 50).join(',') });
    for (const v of data?.items || []) {
      byId.set(v.id, {
        type:     'youtube',
        id:       v.id,
        title:    v.snippet.title,
        thumb:    v.snippet.thumbnails?.medium?.url || '',
        duration: parseISO8601(v.contentDetails.duration),
        uploader: v.snippet.channelTitle || 'YouTube',
      });
    }
  }

  return ids.map(id => byId.get(id)).filter(Boolean); // video rimossi/privati: saltati
}

/** Scarica tutte le pagine di una playlist (50 item a chiamata) e le durate. */
async function _fetchFullPlaylist(playlistId) {
  const rawItems = [];
  let pageToken = '';

  do {
    const data = await fetchYT('playlistItems', {
      part: 'snippet',
      maxResults: 50,
      playlistId,
      ...(pageToken ? { pageToken } : {}),
    });

    if (!data) break; // errore di rete o chiavi esaurite: ferma qui, restituisci quanto raccolto

    for (const it of data.items || []) {
      // Video privati/rimossi hanno titolo placeholder ("Private video" / "Deleted video")
      const videoId = it.snippet?.resourceId?.videoId;
      if (!videoId || it.snippet.title === 'Private video' || it.snippet.title === 'Deleted video') continue;

      rawItems.push({
        id:       videoId,
        title:    it.snippet.title,
        thumb:    it.snippet.thumbnails?.medium?.url || '',
        uploader: it.snippet.videoOwnerChannelTitle || it.snippet.channelTitle || 'YouTube',
      });
    }

    pageToken = data.nextPageToken || '';
  } while (pageToken);

  if (!rawItems.length) return [];

  // Durate in blocchi da 50 id (helper condiviso con cache)
  const durationMap = await fetchDurations(rawItems.map(x => x.id));

  return rawItems.map(it => ({
    type:     'youtube',
    id:       it.id,
    title:    it.title,
    thumb:    it.thumb,
    uploader: it.uploader,
    duration: durationMap[it.id] || 0,
  }));
}

function _serialize(item) {
  if (item?.type === 'youtube') return { yt: true, id: item.id, title: item.title, duration: item.duration || 0 };
  return { n: item.file.name, f: item.folder };
}

/* ── Totali coda ─────────────────────────────────────────────────
   `unknown` = quanti elementi non hanno (ancora) una durata nota.     */
export function queueTotals() {
  let seconds = 0, unknown = 0;
  for (const item of store.queue) {
    if (item.duration > 0) seconds += item.duration; else unknown++;
  }
  return { count: store.queue.length, seconds, unknown };
}

/* ── Link condivisibile: lista anonima di video id (solo brani YouTube) ── */
const YT_ANON_LIST_MAX = 50; // limite di watch_videos

export async function copyQueueLink() {
  const ids = store.queue.filter(it => it.type === 'youtube').map(it => it.id);
  if (!ids.length) { showToast('Nessun brano YouTube in coda'); return; }

  const used    = ids.slice(0, YT_ANON_LIST_MAX);
  const skipped = store.queue.length - used.length;
  const note    = skipped > 0 ? `${skipped} esclusi: locali o oltre ${YT_ANON_LIST_MAX}` : '';

  const res = await shareOrCopy({
    title: 'Coda Grugofy',
    url: `https://www.youtube.com/watch_videos?video_ids=${used.join(',')}`,
    copiedMessage: `Link copiato (${used.length} brani${note ? ', ' + note : ''})`,
  });
  if (res === 'shared' && note) showToast(`Condivisi ${used.length} brani (${note})`);
}

/* ── Esporta tutte le playlist salvate in un archivio .ZIP ──────── */
export async function exportAllPlaylists() {
  const all = loadPlaylists();
  const names = Object.keys(all);

  if (!names.length) {
    showToast('Nessuna playlist da esportare');
    return;
  }

  if (typeof JSZip === 'undefined') {
    showToast('Errore: libreria ZIP non disponibile');
    return;
  }

  const zip = new JSZip();

  names.forEach(name => {
    let textContent = '';

    all[name].forEach(entry => {
      if (entry.yt) {
        textContent += `${entry.title}, ${entry.id}, ${entry.duration || 0}\n`;
      } else {
        textContent += `${entry.n}, ${entry.f}\n`;
      }
    });

    const safeFileName = name.replace(/[/\\?%*:|"<>]/g, '_');
    zip.file(`${safeFileName}.txt`, textContent);
  });

  try {
    showToast('Generazione ZIP in corso...');

    const blob = await zip.generateAsync({ type: 'blob' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');

    a.href     = url;
    a.download = `Grugofy_Playlists_${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(a);
    a.click();

    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast('Playlists esportate!');
  } catch (err) {
    console.error('Errore creazione ZIP:', err);
    showToast('Errore durante l\'esportazione');
  }
}
