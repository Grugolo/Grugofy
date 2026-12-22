// ── spotify.js ───────────────────────────────────────────────────
// Lettura di brani da link Spotify (traccia, album, playlist) SENZA API
// ufficiale né account: Spotify non espone dati leggibili da una pagina
// statica, quindi si leggono le pagine pubbliche tramite un proxy CORS.
// I brani trovati vengono poi cercati su YouTube (vedi queue.js).
//
// Fonti, in ordine:
//  1. pagina embed (open.spotify.com/embed/…): contiene il JSON con titolo e
//     artisti di brano / album / playlist (fino a 100 brani);
//  2. solo per i brani: pagina normale, meta og:* o <title>;
//  3. solo per i brani: oEmbed (solo titolo, senza artista; ammette CORS diretto).
//
// PRIVACY: il proxy (PROXY qui sotto) vede quali link Spotify importi e il tuo IP.
// Per usare un proxy tuo basta cambiare PROXY: deve accettare `<PROXY><url codificato>`
// e restituire il corpo grezzo della pagina con intestazioni CORS.

import { decodeHtml } from '../utils.js';

const HOST       = 'https://open.spotify.com';
const PROXY      = 'https://api.allorigins.win/raw?url=';
const TIMEOUT_MS = 10000;
export const MAX_TRACKS = 100;

const LINK_RE = /(?:open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[a-z]{2})?\/)?(?:embed\/)?|spotify:)(track|album|playlist)[/:]([A-Za-z0-9]{22})/i;

/** True per qualunque link che sembri Spotify (anche quelli non supportati: l'errore sarà esplicito). */
export function isSpotifyLink(line) {
  return /open\.spotify\.com\/|spotify\.link\/|spotify\.app\.link\/|spotify:(track|album|playlist|artist)/i.test(line);
}

function _parseLink(line) {
  const m = line.match(LINK_RE);
  return m ? { type: m[1].toLowerCase(), id: m[2] } : null;
}

/**
 * @param {string} link
 * @returns {Promise<{ name: string, tracks: Array<{title: string, artist: string}> }>}
 * @throws {Error} messaggio già in italiano, pronto da mostrare
 */
export async function fetchSpotifyTracks(link) {
  const ref = _parseLink(link);
  if (!ref) {
    if (/spotify\.(app\.)?link\//i.test(link)) {
      throw new Error('Link breve Spotify non supportato: aprilo e copia l\'indirizzo completo (open.spotify.com/…)');
    }
    throw new Error('Link Spotify non supportato: sono accettati brani, album e playlist');
  }

  // 1. Pagina embed: titolo + artisti di tutti i brani
  const embed = await _viaProxy(`${HOST}/embed/${ref.type}/${ref.id}`).catch(() => null);
  const fromEmbed = embed && _parseEmbed(embed);
  if (fromEmbed?.tracks.length) return _limit(fromEmbed);

  if (ref.type === 'track') {
    // 2. Pagina normale: meta og:* / <title>
    const page = await _viaProxy(`${HOST}/track/${ref.id}`).catch(() => null);
    const fromPage = page && _parsePage(page);
    if (fromPage?.tracks.length) return fromPage;

    // 3. oEmbed: solo il titolo (l'artista non c'è)
    const o = await _fetchText(`${HOST}/oembed?url=${encodeURIComponent(`${HOST}/track/${ref.id}`)}`)
      .then(t => JSON.parse(t)).catch(() => null);
    if (o?.title) return { name: o.title, tracks: [{ title: _clean(o.title), artist: '' }] };
  }

  throw new Error('Impossibile leggere il link Spotify (proxy non raggiungibile o pagina cambiata)');
}

/* ── Rete ───────────────────────────────────────────────────────── */
async function _fetchText(url) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

const _viaProxy = url => _fetchText(PROXY + encodeURIComponent(url));

/* ── Parsing ────────────────────────────────────────────────────── */
const _clean = s => decodeHtml(String(s ?? '')).replace(/\s+/g, ' ').trim(); // \s include anche gli spazi non separabili

function _limit(res) {
  return { name: res.name, tracks: res.tracks.slice(0, MAX_TRACKS) };
}

/** Pagina embed → JSON `__NEXT_DATA__`: traccia singola oppure `trackList` (album/playlist). */
function _parseEmbed(html) {
  const m = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;

  let data;
  try { data = JSON.parse(m[1]); } catch { return null; }

  const tracks = [];
  const push = (title, artist) => {
    const t = _clean(title);
    if (t) tracks.push({ title: t, artist: _clean(artist) });
  };
  const artistsOf = arr => Array.isArray(arr) ? arr.map(a => a?.name).filter(Boolean).join(', ') : '';

  // Struttura nota: props.pageProps.state.data.entity
  let entity = data?.props?.pageProps?.state?.data?.entity;
  if (!entity || typeof entity !== 'object') entity = _find(data, o => Array.isArray(o.trackList) || (Array.isArray(o.artists) && (o.name || o.title)));

  if (entity) {
    if (Array.isArray(entity.trackList)) {
      entity.trackList.forEach(t => push(t.title || t.name, t.subtitle || artistsOf(t.artists)));
    } else {
      push(entity.name || entity.title, artistsOf(entity.artists) || entity.subtitle);
    }
  }

  // Struttura cambiata: qualunque array di oggetti con title + subtitle è una lista di brani
  if (!tracks.length) {
    const list = _find(data, o => Array.isArray(o) && o.length && o.every(x => x && typeof x.title === 'string' && typeof x.subtitle === 'string'), true);
    if (list) list.forEach(t => push(t.title, t.subtitle));
  }

  return { name: _clean(entity?.name || entity?.title || ''), tracks };
}

/** Ricerca in profondità del primo nodo che soddisfa `test` (anche array, se `arrays`). */
function _find(node, test, arrays = false, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  if ((arrays || !Array.isArray(node)) && test(node)) return node;
  for (const child of Object.values(node)) {
    const hit = _find(child, test, arrays, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** Pagina normale del brano: og:title + artista da meta o dal <title>. */
function _parsePage(html) {
  const meta = name => {
    const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'));
    const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i'));
    return _clean((a || b)?.[1]);
  };

  let title  = meta('og:title');
  let artist = meta('music:musician_description');

  if (!artist) {
    const desc = meta('og:description');                        // "Artista · Album · Brano · 2020"
    if (desc.includes(' · ')) artist = desc.split(' · ')[0];
  }

  // <title>: "Titolo - song and lyrics by Artista | Spotify" (e varianti localizzate: "di", "de", "von"…)
  const t = html.match(/<title>([^<]*)<\/title>/i)?.[1];
  if (t) {
    const m = _clean(t).match(/^(.*?)\s+-\s+.*?\s(?:by|di|de|von|por)\s+(.*?)\s*\|\s*Spotify$/i);
    if (m) { title ||= m[1]; artist ||= m[2]; }
  }

  return title ? { name: title, tracks: [{ title, artist }] } : null;
}
