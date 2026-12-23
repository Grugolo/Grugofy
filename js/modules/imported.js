// ── imported.js ──────────────────────────────────────────────────
// Gruppo "Importati" della libreria: i brani YouTube/Spotify importati dal
// modale "+" diventano elementi della libreria (come i file locali o i
// risultati di ricerca): tocca per ascoltare, "+" o swipe per accodare.
// Il gruppo vive per la sessione; per conservare i brani si salva la coda come playlist.

import { store }       from '../core/store.js';
import { makeTrackEl } from './localFiles.js';

const ROW_INDEX_BASE = 80000; // evita collisioni di id con righe ricerca (0…) e suggeriti (90000…)

let _group    = null;
let _header   = null;
let _tracksEl = null;

/**
 * Aggiunge i brani al gruppo (senza doppioni, per id).
 * @returns {{ added: number, duplicates: number }}
 */
export function addToLibrary(items) {
  const known = new Set(store.imported.map(it => it.id));
  const fresh = [];
  for (const it of items) {
    if (known.has(it.id)) continue;
    known.add(it.id);
    fresh.push(it);
  }

  store.imported.push(...fresh);
  _render();
  return { added: fresh.length, duplicates: items.length - fresh.length };
}

/** Porta in vista il gruppo (dopo la chiusura del modale). */
export function revealImported() {
  _group?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function _ensureGroup() {
  const library = document.getElementById('library');
  if (_group && library.contains(_group)) return;

  _group = document.createElement('div');
  _group.className = 'folder-group';
  _group.dataset.imported = '1';

  _header = document.createElement('div');
  _header.className = 'folder-name';

  _tracksEl = document.createElement('div');
  _tracksEl.className = 'folder-tracks';

  _header.addEventListener('click', () => { _tracksEl.hidden = !_tracksEl.hidden; });
  _group.append(_header, _tracksEl);

  // In cima alla libreria, ma sotto i risultati di ricerca YouTube
  const ytGroup = library.querySelector('[data-yt-group]');
  if (ytGroup) ytGroup.after(_group); else library.prepend(_group);
}

function _render() {
  _ensureGroup();
  _header.textContent = `📥 Importati (${store.imported.length})`;
  _tracksEl.hidden = false;
  _tracksEl.replaceChildren(...store.imported.map((item, i) => makeTrackEl(item, '', ROW_INDEX_BASE + i, true)));
}
