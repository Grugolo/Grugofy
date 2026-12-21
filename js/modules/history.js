// ── history.js ───────────────────────────────────────────────────
// Cronologia degli ascolti (opzionale, disattivata di default).
// Ogni ascolto → una riga { t: epoch ms, s: 'yt'|'local', id, n: titolo, a: artista, d: durata }.
// Un brano conta come "ascoltato" quando la posizione supera 30 s
// (o metà brano, se più corto): gli skip immediati non vengono registrati.
// Tutto resta nel localStorage di questo dispositivo, un record per mese
// ("grugofy_hist_AAAA-MM"), ed è esportabile come .txt (TSV) per statistiche.

import { store }      from '../core/store.js';
import { getSetting } from '../core/settings.js';
import { showToast }  from '../utils.js';

const PREFIX       = 'grugofy_hist_';
const MIN_SECONDS  = 30;

let _recorded = true; // true = nessun brano "armato" (si arma con onTrackStart)

/** Un nuovo ascolto inizia (nuovo brano, o ripartenza in loop): arma la registrazione. */
export function onTrackStart() {
  _recorded = false;
}

/** Chiamata ~1 volta al secondo dal player con posizione e durata correnti. */
export function trackProgress(position, duration) {
  if (_recorded || !getSetting('historyEnabled')) return;

  const needed = duration > 0 ? Math.min(MIN_SECONDS, duration / 2) : MIN_SECONDS;
  if (position < needed) return;

  _recorded = true;
  const entry = _currentEntry();
  if (entry) _append(entry);
}

function _currentEntry() {
  if (store.currentYTId && store.currentYTItem) {
    const it = store.currentYTItem;
    return { t: Date.now(), s: 'yt', id: it.id, n: it.title || '', a: (it.uploader || '').replace(/\s*-\s*Topic$/i, ''), d: Math.round(it.duration || 0) };
  }
  const track = store.playlist[store.currentIdx];
  if (!track) return null;
  return {
    t: Date.now(), s: 'local', id: '',
    n: track.tags?.title || track.file.name.replace(/\.[^/.]+$/, ''),
    a: track.tags?.artist || '',
    d: Math.round(track.duration || 0),
  };
}

function _monthKey(ts) {
  const d = new Date(ts);
  return `${PREFIX}${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function _read(key) {
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
}

function _append(entry) {
  const key  = _monthKey(entry.t);
  const list = _read(key);
  list.push(entry);
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    showToast('Spazio esaurito: esporta e svuota la cronologia');
  }
}

function _monthKeys() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.startsWith(PREFIX)) keys.push(k);
  }
  return keys.sort();
}

/** Numero di ascolti registrati. */
export function historyCount() {
  return _monthKeys().reduce((n, k) => n + _read(k).length, 0);
}

export function clearHistory() {
  _monthKeys().forEach(k => localStorage.removeItem(k));
}

/** Scarica la cronologia come file .txt (TSV: una riga per ascolto, ora locale). */
export function exportHistoryTxt() {
  const all = _monthKeys().flatMap(_read).sort((a, b) => a.t - b.t);
  if (!all.length) { showToast('Cronologia vuota'); return; }

  const pad   = n => String(n).padStart(2, '0');
  const clean = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines = [
    '# Grugofy - cronologia ascolti (data e ora locali del dispositivo)',
    ['data', 'ora', 'sorgente', 'id', 'artista', 'titolo', 'durata_s'].join('\t'),
    ...all.map(e => {
      const d = new Date(e.t);
      return [
        `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
        e.s === 'yt' ? 'youtube' : 'locale',
        clean(e.id), clean(e.a), clean(e.n), e.d || 0,
      ].join('\t');
    }),
  ];

  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = `Grugofy_cronologia_${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`Esportati ${all.length} ascolti`);
}
