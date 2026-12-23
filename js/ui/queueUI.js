// ── queueUI.js ───────────────────────────────────────────────────
// Rendering DOM di coda e playlist salvate.

import { store }       from '../core/store.js';
import { escHtml }     from '../utils.js';
import {
  removeFromQueue, reorderQueue, clearQueue, queueTotals, copyQueueLink,
  loadPlaylists,
  saveQueueAsPlaylist,
  saveHistoryAsPlaylist,
  loadPlaylistIntoQueue,
  deletePlaylist,
  exportAllPlaylists,
} from '../core/queue.js';

/* ── DOM refs ───────────────────────────────────────────────────── */
const queueListEl    = document.getElementById('queueList');
const playlistListEl = document.getElementById('playlistList');
const queueSection   = document.getElementById('queueSection');
const queueStatsEl   = document.getElementById('queueStats');

/* ═══════════════════════════════════════════════════════════════════
   CODA
   ═══════════════════════════════════════════════════════════════════ */

export function renderQueue() {
  queueListEl.innerHTML = '';
  queueSection.hidden   = store.queue.length === 0;
  _renderQueueStats();

  store.queue.forEach((item, i) => {
    const div   = document.createElement('div');
    const title = item.type === 'youtube' ? item.title : item.file.name;
    const isFirst = i === 0;
    const isLast  = i === store.queue.length - 1;

    div.className = 'queue-item';
    div.dataset.dragItem = i;
    div.innerHTML = `
      <span style="flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.85rem;">
        ${escHtml(title)}
      </span>
      <div style="display:flex;gap:6px;margin-left:10px;align-items:center;">
        <button data-up="${i}" aria-label="Sposta su" ${isFirst ? 'disabled' : ''}>${_iconArrow('up')}</button>
        <button data-down="${i}" aria-label="Sposta giù" ${isLast ? 'disabled' : ''}>${_iconArrow('down')}</button>
        <button data-rem="${i}" aria-label="Rimuovi">${_iconX()}</button>
        <span class="drag-handle" data-drag="${i}" aria-label="Trascina per riordinare (touch)">☰</span>
      </div>`;

    div.querySelector('[data-rem]').onclick  = () => removeFromQueue(i);
    div.querySelector('[data-up]').onclick   = () => reorderQueue(i, i - 1);
    div.querySelector('[data-down]').onclick = () => reorderQueue(i, i + 1);
    queueListEl.appendChild(div);
  });
}

/** "· 12 brani · 48:12" (con "+" se di qualche brano la durata non è ancora nota). */
function _renderQueueStats() {
  const { count, seconds: rawSeconds, unknown } = queueTotals();
  if (!count) { queueStatsEl.textContent = ''; return; }
  const seconds = Math.round(rawSeconds); // le durate locali possono avere decimali

  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const time = h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;

  queueStatsEl.textContent = `· ${count} ${count === 1 ? 'brano' : 'brani'} · ${time}${unknown ? '+' : ''}`;
}

/* ── Drag & drop touch ──────────────────────────────────────────── */
let _dragIdx = null;

queueListEl.addEventListener('touchstart', e => {
  const handle = e.target.closest('[data-drag]');
  if (!handle) return;
  _dragIdx = parseInt(handle.dataset.drag);
  e.stopPropagation();
}, { passive: false });

queueListEl.addEventListener('touchmove', e => {
  if (_dragIdx === null) return;
  e.preventDefault();
  const el = document.elementFromPoint(e.touches[0].clientX, e.touches[0].clientY)
               ?.closest('[data-drag-item]');
  if (!el) return;
  const overIdx = parseInt(el.dataset.dragItem);
  if (overIdx !== _dragIdx) {
    reorderQueue(_dragIdx, overIdx);
    _dragIdx = overIdx;
  }
}, { passive: false });

queueListEl.addEventListener('touchend', () => { _dragIdx = null; });

/* ═══════════════════════════════════════════════════════════════════
   SALVA CODA / CRONOLOGIA
   ═══════════════════════════════════════════════════════════════════ */

document.getElementById('saveQueueBtn').onclick = () => {
  const name = prompt('Nome Playlist:', 'Playlist ' + new Date().toLocaleDateString());
  if (name) saveQueueAsPlaylist(name);
};

document.getElementById('saveHistoryBtn').onclick = () => {
  const start = store.sessionStart || new Date();
  const now   = new Date();
  const _fmt  = d => `${d.getHours()}:${String(d.getMinutes()).padStart(2,'0')}`;
  const date  = `${start.getDate()}/${start.getMonth()+1}/${String(start.getFullYear()).slice(-2)}`;
  const name  = prompt('Nome playlist:', `${date} ${_fmt(start)} - ${_fmt(now)}`);
  if (name) saveHistoryAsPlaylist(name);
};

/* ═══════════════════════════════════════════════════════════════════
   AZIONI AZZERAMENTO CODA ED ESPORTAZIONE
   ═══════════════════════════════════════════════════════════════════ */

document.getElementById('clearQueueBtn').onclick = () => {
  if (!store.queue.length) return;
  if (confirm('Vuoi davvero svuotare la coda?')) {
    clearQueue();
  }
};

document.getElementById('shareQueueBtn').onclick = () => copyQueueLink();

document.getElementById('exportAllPlaylistsBtn').onclick = () => {
  exportAllPlaylists();
};

/* ═══════════════════════════════════════════════════════════════════
   PLAYLIST SALVATE
   ═══════════════════════════════════════════════════════════════════ */

export function renderPlaylists() {
  playlistListEl.innerHTML = '';
  const all = loadPlaylists();

  Object.keys(all).forEach(name => {
    const div = document.createElement('div');
    div.innerHTML = `
      <span style="flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:.85rem;">
        ${escHtml(name)}
      </span>
      <div style="display:flex;gap:12px;margin-left:10px;align-items:center;">
        <button data-del aria-label="Elimina">${_iconX()}</button>
        <button data-top style="color:var(--text-dim);font-weight:700;font-size:.7rem;">IN CIMA</button>
        <button data-load style="color:var(--accent);font-weight:700;font-size:.7rem;">CARICA</button>
      </div>`;

    div.querySelector('[data-load]').onclick = () => loadPlaylistIntoQueue(name);
    div.querySelector('[data-top]').onclick  = () => loadPlaylistIntoQueue(name, true);
    div.querySelector('[data-del]').onclick  = () => {
      if (confirm(`Eliminare "${name}"?`)) deletePlaylist(name);
    };
    playlistListEl.appendChild(div);
  });
}

/* ── Icona X SVG ────────────────────────────────────────────────── */
function _iconX() {
  return `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <line x1="2" y1="2" x2="14" y2="14" stroke="#ff4444" stroke-width="2" stroke-linecap="round"/>
    <line x1="14" y1="2" x2="2"  y2="14" stroke="#ff4444" stroke-width="2" stroke-linecap="round"/>
  </svg>`;
}

/* ── Icona freccia su/giù per riordino (desktop-friendly) ────────── */
function _iconArrow(dir) {
  const d = dir === 'up' ? 'M6 12l4-4 4 4' : 'M6 8l4 4 4-4';
  return `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <path fill="none" stroke="var(--text-dim)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="${d}"/>
  </svg>`;
}
