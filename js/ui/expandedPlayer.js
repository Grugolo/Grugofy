// ── expandedPlayer.js ────────────────────────────────────────────
// Player espanso: vista visuale, riquadro ridimensionabile (YT e locale),
// link del brano, swipe gestures, long-press 2x speed.
// Il poll seekbar YT è gestito direttamente in player.js.

import { store }                 from '../core/store.js';
import { on, emit, EV }          from '../core/events.js';
import { mediaEl, togglePlay, seekBy, setPlaybackRate } from '../core/player.js';
import { showToast }             from '../utils.js';

/* ── DOM refs ───────────────────────────────────────────────────── */
const expandedEl    = document.getElementById('expandedPlayer');
const visualEl      = document.getElementById('visualContainer');
const ytWrapperEl   = document.getElementById('ytWrapper');
const shareBtn     = document.getElementById('btnShareTrack');
const playerBarEl   = document.getElementById('playerBar');

const YT_HEIGHT_KEY = 'yt_player_height_pct';

// Limiti del ridimensionamento YT: il bordo inferiore del player deve
// restare almeno HANDLE_MARGIN_PX sopra il fondo dell'area visibile, così
// handle e riga lyrics non finiscono mai sotto la barra fissa.
const YT_MIN_PCT       = 25;
const HANDLE_MARGIN_PX = 52; // handle (±10px) + riga lyrics sotto il video

/* ── Ascolta eventi del bus ─────────────────────────────────────── */
on(EV.VISUAL_UPDATE, () => updateVisual());
// YT_PLAYING / YT_STOPPED gestiti in player.js (startYTSeekPoll / stopYTSeekPoll)

/* ── Apri / chiudi ──────────────────────────────────────────────── */
// `open` non specificato → toggle reale in base allo stato corrente.
// `open` true/false → forza apertura/chiusura (usato da swipe verticale).
export function togglePlayer(open) {
  const hasContent = store.currentYTId || store.currentIdx !== -1;
  const isOpen     = expandedEl.classList.contains('open');
  const shouldOpen = (open === undefined) ? !isOpen : open;

  if (shouldOpen && hasContent) {
    updateVisual();
    expandedEl.classList.add('open');
  } else {
    expandedEl.classList.remove('open');
  }
  emit(EV.EXPANDED_TOGGLE, { open: expandedEl.classList.contains('open') });
}

/* ── Aggiorna visual ────────────────────────────────────────────── */
export function updateVisual() {
  shareBtn.hidden = !store.currentYTId; // il link esiste solo per i brani YouTube

  if (store.currentYTId) {
    // YT attivo: nascondi visual, mostra ytWrapper
    visualEl.innerHTML = '';
    visualEl.classList.remove('resizable');
    mediaEl.style.display = 'none';
    ytWrapperEl.classList.add('active');
    ytWrapperEl.classList.add('resizable');
    _applyStoredYTHeight();
    return;
  }

  // Locale: nascondi ytWrapper
  ytWrapperEl.classList.remove('active');
  ytWrapperEl.classList.remove('resizable');
  visualEl.innerHTML = '';

  const idx   = store.currentIdx;
  const track = idx === -1 ? null : store.playlist[idx];
  visualEl.classList.toggle('resizable', !!track);
  if (!track) return;
  _applyStoredYTHeight();

  if (track.file.type.startsWith('video/')) {
    mediaEl.style.display   = 'block';
    mediaEl.style.width     = '100%';
    mediaEl.style.height    = '100%';
    mediaEl.style.objectFit = 'contain';
    visualEl.appendChild(mediaEl);
  } else {
    mediaEl.style.display = 'none';
    const img = document.createElement('img');
    img.src = track.cover || 'https://placehold.co/512x512';
    img.alt = '';
    img.style.cssText = 'width:100%;height:100%;object-fit:contain;border-radius:12px;';
    visualEl.appendChild(img);
  }
}

/* ── Setup gesture sull'expanded player (chiamato una volta all'init) */
export function setupExpandedSwipe() {
  _setupPlayerBarSync();
  _setupSwipeNavigation();
  _setupVisualGestures();
  _setupYTResize();
}

/* ── Swipe verticale chiudi; orizzontale prev/next ──────────────── */
function _setupSwipeNavigation() {
  let startX = 0, startY = 0;
  const THRESHOLD = 60;

  expandedEl.addEventListener('touchstart', e => {
    if (e.target.closest('.resize-handle, #suggestions')) return; // resize e scroll lista: non sono swipe di navigazione
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });

  expandedEl.addEventListener('touchend', e => {
    if (e.target.closest('.resize-handle, #suggestions')) return;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;

    if (Math.abs(dy) > Math.abs(dx) && dy > THRESHOLD) {
      togglePlayer(false);
    } else if (Math.abs(dx) > Math.abs(dy)) {
      if (dx >  THRESHOLD) document.getElementById('btnPrev').click();
      if (dx < -THRESHOLD) document.getElementById('btnNext').click();
    }
  }, { passive: true });
}

/* ── Link del brano YouTube in riproduzione ─────────────────────────
   Sostituisce il pulsante nativo del player (ora l'iframe non riceve click).
   Su telefono apre il foglio di condivisione, su PC copia negli appunti.   */
shareBtn.onclick = async () => {
  const id = store.currentYTId;
  if (!id) return;
  const url = `https://www.youtube.com/watch?v=${id}`;

  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: store.currentYTItem?.title || 'YouTube', url });
    } else {
      await navigator.clipboard.writeText(url);
      showToast('Link copiato');
    }
  } catch (err) {
    if (err?.name !== 'AbortError') showToast('Copia/condivisione non riuscita'); // AbortError = utente ha annullato
  }
};

/* ── Gesti: long-press 2x, doppio tap seek (+10 / -5 s), tap play/pausa ──
   Stessi gesti sul visual locale e sul player YouTube (l'iframe non cattura
   più i tocchi: li riceve #ytWrapper).                                      */
function _setupVisualGestures() {
  _attachGestures(visualEl);
  _attachGestures(ytWrapperEl);
}

function _attachGestures(el) {
  let longPressTimer = null;
  let isLongPress    = false;
  let suppressUntil  = 0;   // dopo un long-press ignora il click sintetico del rilascio
  let lastTapTime    = 0;
  const TAP_DELAY    = 300;
  const LONG_PRESS   = 300;

  const isControl = t => !!t.closest('.resize-handle, button, #suggestions');
  const xIn       = clientX => clientX - el.getBoundingClientRect().left;

  el.addEventListener('touchstart', e => {
    if (isControl(e.target)) return;
    if (xIn(e.touches[0].clientX) < el.offsetWidth * 2 / 3) return;

    isLongPress    = false;
    longPressTimer = setTimeout(() => {
      isLongPress = true;
      setPlaybackRate(2.0);
      showToast('⏩ 2x');
      if (navigator.vibrate) navigator.vibrate(20);
    }, LONG_PRESS);
  }, { passive: true });

  el.addEventListener('touchend', () => {
    clearTimeout(longPressTimer);
    if (isLongPress) {
      setPlaybackRate(1.0);
      isLongPress   = false;
      suppressUntil = Date.now() + 400;
    }
  }, { passive: true });

  el.addEventListener('click', e => {
    if (isControl(e.target) || Date.now() < suppressUntil) return;
    const now = Date.now();
    const x   = xIn(e.clientX);
    const w   = el.offsetWidth;

    if (now - lastTapTime < TAP_DELAY) {
      if      (x > w * 2 / 3) { seekBy(10); showToast('+10s ⏩'); }
      else if (x < w / 3)     { seekBy(-5); showToast('⏪ -5s'); }
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      setTimeout(() => {
        if (Date.now() - lastTapTime >= TAP_DELAY && lastTapTime !== 0) togglePlay();
      }, TAP_DELAY);
    }
  });
}

/* ── Altezza reale della barra inferiore ─────────────────────────
   --player-h (CSS) dimensiona #expandedPlayer e il padding della
   libreria. Era fisso a 130px, ma la barra reale è più alta: l'area
   espansa finiva in parte sotto la barra. Ora segue l'altezza misurata. */
function _setupPlayerBarSync() {
  const sync = () => {
    const h = playerBarEl.offsetHeight;
    if (h > 0) document.documentElement.style.setProperty('--player-h', `${h}px`);
    _applyStoredYTHeight(); // l'area utile è cambiata: riclamp
  };

  if ('ResizeObserver' in window) {
    new ResizeObserver(sync).observe(playerBarEl);
  }
  window.addEventListener('resize', sync);
  sync();
}

/* ── Ridimensionamento player YouTube (desktop + touch) ──────────
   Trascinando l'handle si cambia l'altezza di #ytWrapper espressa
   in percentuale dell'altezza di #expandedPlayer (= area visibile
   sopra la barra). La percentuale scelta viene salvata e riapplicata
   alle sessioni successive, sempre entro i limiti correnti.        */
function _setupYTResize() {
  document.querySelectorAll('.resize-handle').forEach(handle => {
    let dragging = false;
    let startY   = 0;
    let startPct = 50;

    handle.addEventListener('pointerdown', e => {
      dragging = true;
      startY   = e.clientY;
      startPct = _clampPct(_getStoredYTHeight());
      handle.setPointerCapture(e.pointerId);
    });

    handle.addEventListener('pointermove', e => {
      if (!dragging) return;
      const containerH = expandedEl.offsetHeight || 1;
      const deltaPct   = ((e.clientY - startY) / containerH) * 100;
      _setYTHeight(_clampPct(startPct + deltaPct));
    });

    const _endDrag = () => { dragging = false; };
    handle.addEventListener('pointerup', _endDrag);
    handle.addEventListener('pointercancel', _endDrag);
  });
}

/** Massimo consentito (%): lascia HANDLE_MARGIN_PX liberi sotto il player. */
function _maxPct() {
  const h = expandedEl.offsetHeight || 1;
  return Math.max(YT_MIN_PCT, ((h - HANDLE_MARGIN_PX) / h) * 100);
}

function _clampPct(pct) {
  return Math.min(_maxPct(), Math.max(YT_MIN_PCT, pct));
}

function _getStoredYTHeight() {
  const v = parseFloat(localStorage.getItem(YT_HEIGHT_KEY));
  return isFinite(v) ? v : 60; // default: 60% dell'altezza disponibile
}

function _setYTHeight(pct) {
  localStorage.setItem(YT_HEIGHT_KEY, String(pct));
  expandedEl.style.setProperty('--yt-height', `${pct}%`);
}

/** Altezza del riquadro video/copertina aperto (%), usata anche dalle impostazioni. */
export function getYTHeightPct() {
  return _getStoredYTHeight();
}

export function setYTHeightPct(pct) {
  _setYTHeight(pct);
  _applyStoredYTHeight();
}

/** Applica la % salvata, ma entro i limiti correnti (rotazione, barra più alta, ecc.). La % salvata non viene alterata. */
function _applyStoredYTHeight() {
  expandedEl.style.setProperty('--yt-height', `${_clampPct(_getStoredYTHeight())}%`);
}
