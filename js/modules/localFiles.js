// ── localFiles.js ────────────────────────────────────────────────
// Caricamento cartella / file singoli, estrazione cover/durata, track item DOM.

import { store }                             from '../core/store.js';
import { playLocal }                         from '../core/player.js';
import { enqueue, importPlaylistFromLines }  from '../core/queue.js';
import { escHtml, decodeHtml, fmtDateShort } from '../utils.js';

const libraryEl = document.getElementById('library');
const input     = document.getElementById('folderInput');

/* ═══════════════════════════════════════════════════════════════════
   CARICAMENTO FILE / CARTELLA — input classico
   ═══════════════════════════════════════════════════════════════════ */

input.onchange = async (e) => {
  await ingestFiles([...e.target.files]);
  input.value = ''; // permette di ri-selezionare lo stesso file di seguito
};

/* ═══════════════════════════════════════════════════════════════════
   DRAG & DROP DESKTOP
   ═══════════════════════════════════════════════════════════════════
   Trascinare file/cartelle sulla finestra del browser. A differenza
   dell'<input webkitdirectory>, il drop non popola webkitRelativePath:
   bisogna leggere l'albero con DataTransferItem.webkitGetAsEntry().
   ═══════════════════════════════════════════════════════════════════ */

let _dragDepth = 0;

window.addEventListener('dragenter', e => {
  e.preventDefault();
  _dragDepth++;
  document.body.classList.add('dragging-files');
});

window.addEventListener('dragover', e => e.preventDefault());

window.addEventListener('dragleave', () => {
  _dragDepth = Math.max(0, _dragDepth - 1);
  if (_dragDepth === 0) document.body.classList.remove('dragging-files');
});

window.addEventListener('drop', async e => {
  e.preventDefault();
  _dragDepth = 0;
  document.body.classList.remove('dragging-files');

  const items = e.dataTransfer?.items;
  if (!items || !items.length) return;

  const files = await _readDroppedItems(items);
  await ingestFiles(files);
});

/** Espande ricorsivamente file/cartelle trascinate in un array piatto di File. */
async function _readDroppedItems(items) {
  const entries = [...items]
    .map(it => it.webkitGetAsEntry?.())
    .filter(Boolean);

  const files = [];
  for (const entry of entries) {
    await _walkEntry(entry, '', files);
  }
  return files;
}

function _walkEntry(entry, prefix, out) {
  return new Promise(resolve => {
    if (entry.isFile) {
      entry.file(file => {
        // Simula webkitRelativePath così il resto della pipeline
        // (raggruppamento per cartella) funziona invariato.
        const relPath = prefix ? `${prefix}/${file.name}` : file.name;
        Object.defineProperty(file, 'webkitRelativePath', { value: relPath });
        out.push(file);
        resolve();
      }, resolve);
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const readAll = () => {
        reader.readEntries(async batch => {
          if (!batch.length) { resolve(); return; }
          const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
          for (const child of batch) {
            await _walkEntry(child, nextPrefix, out);
          }
          readAll(); // readEntries può restituire i risultati a lotti
        }, resolve);
      };
      readAll();
    } else {
      resolve();
    }
  });
}

/* ═══════════════════════════════════════════════════════════════════
   PIPELINE COMUNE (input classico + drag&drop)
   ═══════════════════════════════════════════════════════════════════ */

/**
 * Processa una lista di File: importa i .txt come playlist, raggruppa
 * gli audio/video per cartella e li aggiunge alla libreria.
 * @param {File[]} allFiles
 */
export async function ingestFiles(allFiles) {
  if (!allFiles.length) return;
  if (!store.sessionStart) store.sessionStart = new Date();

  // Separa media da file testuali
  const mediaFiles = allFiles.filter(
    f => f.type.startsWith('audio/') || f.type.startsWith('video/')
  );
  const textFiles = allFiles.filter(
    f => f.type === 'text/plain' || f.name.toLowerCase().endsWith('.txt')
  );

  // ── Importa playlist testuali ────────────────────────────────
  for (const tf of textFiles) {
    const text  = await tf.text();
    const lines = text.split('\n');
    const name  = tf.name.replace(/\.txt$/i, '');
    await importPlaylistFromLines(name, lines);
  }

  if (!mediaFiles.length) return;

  // ── Raggruppa media per cartella ─────────────────────────────
  const folders = {};
  mediaFiles.forEach(f => {
    const parts = f.webkitRelativePath ? f.webkitRelativePath.split('/') : [f.name];
    parts.pop();
    const path = parts.join('/') || 'Root';
    (folders[path] ??= []).push(f);
  });

  for (const path of Object.keys(folders).sort()) {
    const { tracksEl } = _groupFor(path);

    for (const file of folders[path]) {
      const idx = store.playlist.length;
      store.playlist.push({ file, folder: path, cover: null });
      tracksEl.appendChild(makeTrackEl(file, path, idx, false));
      _extractCover(file, idx);
      _extractDuration(file, idx);
    }
  }
}

/* ── Gruppi della libreria locale ────────────────────────────────
   I file senza cartella finiscono tutti in un unico gruppo "File Locali"
   (non più un "Root" nuovo a ogni aggiunta); le cartelle vere hanno un
   gruppo ciascuna, riusato se la stessa cartella viene aggiunta di nuovo. */
const ROOT_PATH = 'Root';
const _groups   = new Map(); // percorso → { group, tracksEl }

function _groupFor(path) {
  let entry = _groups.get(path);
  if (entry && libraryEl.contains(entry.group)) return entry;

  const group = _makeFolderGroup(path === ROOT_PATH ? 'File Locali' : path);
  entry = { group, tracksEl: group.querySelector('.folder-tracks') };
  libraryEl.appendChild(group);
  _groups.set(path, entry);
  return entry;
}

/* ═══════════════════════════════════════════════════════════════════
   TRACK ITEM DOM
   ═══════════════════════════════════════════════════════════════════ */

/**
 * Crea e restituisce un elemento DOM .track-item.
 * @param {File|object} item  — File locale oppure oggetto YT
 * @param {string}      path  — cartella (vuota per YT)
 * @param {number}      idx   — indice nell'array di riferimento
 * @param {boolean}     isYT  — true per item YouTube
 */
export function makeTrackEl(item, path, idx, isYT = false) {
  const el = document.createElement('div');
  el.className   = 'track-item';
  el.dataset.idx = idx;
  if (isYT) el.dataset.ytIdx = idx;

  const cover = document.createElement('div');
  cover.className = 'track-cover';
  if (!isYT) _localCovers.set(idx, cover); // riferimento diretto: gli id `cov-N` collidevano con le righe YouTube

  if (isYT) {
    if (typeof item.thumb === 'string' && item.thumb.startsWith('https://')) cover.append(_coverImg(item.thumb));
    else cover.textContent = '▶️';
  }

  const title    = isYT ? decodeHtml(item.title)  : item.name.replace(/\.[^/.]+$/, '').replaceAll('_', ' ') ;
  const subtitle = isYT ? decodeHtml(item.uploader || 'YouTube') : (path.split('/').pop() || path);
  const ext      = isYT ? 'YT' : item.name.split('.').pop().toUpperCase();
  const durText  = isYT && item.duration
    ? `${Math.floor(item.duration / 60)}:${String(item.duration % 60).padStart(2,'0')}`
    : '';

  // Data pubblicazione YT
  const pubDate  = isYT && item.publishedAt ? fmtDateShort(item.publishedAt) : '';

  const info = document.createElement('div');
  info.className = 'track-info';

  const nameEl = document.createElement('span');
  nameEl.className = 'track-name';
  nameEl.textContent = title;

  const meta = document.createElement('div');
  meta.className = 'track-meta-row';

  const sub = document.createElement('span');
  sub.textContent = subtitle;

  const format = document.createElement('span');
  format.className = 'file-format' + (isYT ? ' yt' : '');
  format.textContent = ext;

  // Data (solo YT, subito dopo il tag)
  if (isYT && pubDate) {
    const dateEl = document.createElement('span');
    dateEl.className = 'pub-date';
    dateEl.textContent = pubDate;
    meta.append(sub, format, dateEl);
  } else {
    meta.append(sub, format);
  }

  const dur = document.createElement('span');
  dur.id = `dur-${isYT ? 'yt' : ''}${idx}`;
  dur.style.color = 'var(--accent)';
  dur.style.fontWeight = '700';
  dur.textContent = durText;
  meta.append(dur);

  info.append(nameEl, meta);

  // Bottone esplicito "aggiungi in coda" — funziona con click (desktop)
  // oltre allo swipe touch già presente (mobile). Aggiunge in fondo;
  // Ctrl/Cmd+click aggiunge in cima, come scorciatoia per chi lavora da PC.
  const addBtn = document.createElement('button');
  addBtn.className = 'track-add-btn';
  addBtn.setAttribute('aria-label', 'Aggiungi in coda');
  addBtn.title = 'Aggiungi in coda (Ctrl/Cmd+click: in cima)';
  addBtn.innerHTML = _iconPlus();
  addBtn.addEventListener('click', e => {
    e.stopPropagation(); // non deve triggerare anche il click di riproduzione
    const top = e.ctrlKey || e.metaKey;
    enqueue(isYT ? item : store.playlist[idx], top);
  });

  el.append(cover, info, addBtn);

  // Click sulla riga (copertina inclusa) → riproduci. Il pulsante "+" ferma la propagazione.
  el.addEventListener('click', () => {
    if (isYT) {
      import('./youtube.js').then(m => m.playYTItem(item));
    } else {
      playLocal(idx);
    }
  });

  // Swipe → coda (mobile)
  _setupSwipe(el, isYT ? item : store.playlist[idx]);

  return el;
}

function _iconPlus() {
  return `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path fill="currentColor" d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/>
  </svg>`;
}

/* ═══════════════════════════════════════════════════════════════════
   COVER
   ═══════════════════════════════════════════════════════════════════ */

/* ── Pool di sonde media ─────────────────────────────────────────
   Prima ogni file apriva SUBITO la sua pipeline media (un `Audio`/`<video>`
   + lettura tag), tutte insieme e mai rilasciate: con una libreria grande
   erano centinaia di decoder/thread vivi contemporaneamente.
   Ora al massimo MAX_PROBES in parallelo, e ogni sonda rilascia
   la pipeline (src vuoto + load()) appena finisce o dopo un timeout.      */
const MAX_PROBES = 3;
let _activeProbes = 0;
const _probeQueue = [];

function _probe(task) {
  _probeQueue.push(task);
  _drainProbes();
}

function _drainProbes() {
  while (_activeProbes < MAX_PROBES && _probeQueue.length) {
    _activeProbes++;
    let released = false;
    const done = () => {
      if (released) return;
      released = true;
      _activeProbes--;
      _drainProbes();
    };
    try { _probeQueue.shift()(done); } catch { done(); }
  }
}

function _extractCover(file, idx) {
  if (file.type.startsWith('video/')) {
    _videoCover(file, idx);
  } else if (window.jsmediatags && file.type.startsWith('audio/')) {
    _probe(done => {
      jsmediatags.read(file, {
        onSuccess(tag) {
          const { title, artist, album } = tag.tags;
          if (store.playlist[idx]) store.playlist[idx].tags = { title, artist, album }; // usati anche per i lyrics
          const pic = tag.tags.picture;
          if (pic) {
            const blob = new Blob([new Uint8Array(pic.data)], { type: pic.format });
            const url  = URL.createObjectURL(blob);
            store.playlist[idx].cover = url;
            _setCoverEl(idx, url);
          }
          done();
        },
        onError: done,
      });
    });
  }
}

function _videoCover(file, idx) {
  _probe(done => {
    const video = document.createElement('video');
    const url   = URL.createObjectURL(file);
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      video.removeAttribute('src');
      video.load();            // rilascia decoder e buffer
      done();
    };
    const timer = setTimeout(finish, 15000);

    video.muted   = true;
    video.preload = 'auto';
    video.onerror = finish;
    video.onloadeddata = () => { video.currentTime = 1; };
    video.onseeked = () => {
      const SIZE   = 160;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      const ctx  = canvas.getContext('2d');
      const size = Math.min(video.videoWidth, video.videoHeight);
      const ox   = (video.videoWidth  - size) / 2;
      const oy   = (video.videoHeight - size) / 2;
      ctx.drawImage(video, ox, oy, size, size, 0, 0, SIZE, SIZE);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      store.playlist[idx].cover = dataUrl;
      _setCoverEl(idx, dataUrl);
      finish();
    };
    video.src = url;
  });
}

/** Crea l'<img> della copertina impostando src via DOM (niente HTML costruito da stringhe). */
function _coverImg(url) {
  const img = new Image();
  img.alt = '';
  img.src = url;
  return img;
}

const _localCovers = new Map(); // indice del brano locale → div della copertina nella riga

function _setCoverEl(idx, url) {
  _localCovers.get(idx)?.replaceChildren(_coverImg(url));
}

/* ═══════════════════════════════════════════════════════════════════
   DURATA
   ═══════════════════════════════════════════════════════════════════ */

function _extractDuration(file, idx) {
  _probe(done => {
    const a   = new Audio();
    const url = URL.createObjectURL(file);
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      a.removeAttribute('src');
      a.load();                // rilascia la pipeline media
      done();
    };
    const timer = setTimeout(finish, 10000);

    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (isFinite(a.duration)) {
        if (store.playlist[idx]) store.playlist[idx].duration = Math.round(a.duration); // secondi interi
        const m  = Math.floor(a.duration / 60);
        const s  = String(Math.floor(a.duration % 60)).padStart(2, '0');
        const el = document.getElementById(`dur-${idx}`);
        if (el) el.textContent = `${m}:${s}`;
      }
      finish();
    };
    a.onerror = finish;
    a.src = url;
  });
}

/* ═══════════════════════════════════════════════════════════════════
   SWIPE su track item → aggiunge alla coda
   ═══════════════════════════════════════════════════════════════════ */

function _setupSwipe(el, item) {
  let startX = 0, startY = 0, deltaX = 0, swiping = false;
  const THRESHOLD = 50;

  el.addEventListener('touchstart', e => {
    startX  = e.touches[0].clientX;
    startY  = e.touches[0].clientY;
    swiping = false;
    deltaX  = 0;
    el.style.transition = 'none';
    el.style.willChange = 'transform'; // layer dedicato solo durante il gesto
  }, { passive: true });

  el.addEventListener('touchmove', e => {
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (!swiping) {
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) swiping = true;
      else if (Math.abs(dy) > 10) return;
    }
    if (!swiping) return;

    e.preventDefault();
    deltaX = dx * 0.5;
    el.style.transform  = `translateX(${deltaX}px)`;
    el.style.background = deltaX > 0
      ? `rgba(76,175,80,${Math.min(Math.abs(deltaX) / 100, 0.4)})`
      : `rgba(33,150,243,${Math.min(Math.abs(deltaX) / 100, 0.4)})`;
  }, { passive: false });

  el.addEventListener('touchend', () => {
    el.style.transition = '0.4s cubic-bezier(0.18,0.89,0.32,1.28)';
    el.style.transform  = 'translateX(0)';
    el.style.background = '';

    if (swiping && Math.abs(deltaX) > THRESHOLD) {
      enqueue(item, deltaX > 0);
    }
    deltaX = 0;
    setTimeout(() => { el.style.willChange = ''; }, 450); // a fine animazione di rientro
  }, { passive: true });
}

/* ═══════════════════════════════════════════════════════════════════
   FOLDER GROUP DOM
   ═══════════════════════════════════════════════════════════════════ */

function _makeFolderGroup(path) {
  const group  = document.createElement('div');
  group.className = 'folder-group';

  const header = document.createElement('div');
  header.className   = 'folder-name';
  header.textContent = `📁 ${path}`;

  const tracks = document.createElement('div');
  tracks.className = 'folder-tracks';

  header.addEventListener('click', () => {
    tracks.hidden = !tracks.hidden;
  });

  group.append(header, tracks);
  return group;
}
