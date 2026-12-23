// ── expandedPlayer.js ────────────────────────────────────────────
// Player espanso: vista visuale, riquadro ridimensionabile (YT e locale),
// link del brano, swipe gestures, long-press 2x speed.
// Il poll seekbar YT è gestito direttamente in player.js.

import { store }                 from '../core/store.js';
import { on, emit, EV }          from '../core/events.js';
import { mediaEl, togglePlay, seekBy, setPlaybackRate, setPreferredRate } from '../core/player.js';
import { getSetting }            from '../core/settings.js';
import { showToast, shareOrCopy } from '../utils.js';

/* ── DOM refs ───────────────────────────────────────────────────── */
const expandedEl    = document.getElementById('expandedPlayer');
const visualEl      = document.getElementById('visualContainer');
const ytWrapperEl   = document.getElementById('ytWrapper');
const shareBtn     = document.getElementById('btnShareTrack');
const speedBtn     = document.getElementById('btnSpeed');
const playerBarEl   = document.getElementById('playerBar');

const YT_HEIGHT_KEY = 'yt_player_height_pct';

// Limiti del ridimensionamento: sotto il riquadro restano sempre visibili
// la striscia lyrics (se attivi) e la maniglia (20px) con un po' d'aria.
// LYRICS_STRIP_PX deve coincidere col default di --lyrics-strip in style.css.
const YT_MIN_PCT       = 25;
const LYRICS_STRIP_PX  = 48; // due righe di lyrics
const HANDLE_BLOCK_PX  = 36;

// Il player YouTube non supera 2x, quindi la scala è la stessa per YT e locali.
const RATE_MIN = 0.7, RATE_MAX = 2, RATE_STEP = 0.1;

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
/**
 * Svuota il riquadro visuale SENZA mai togliere <video id="mediaEl"> dal documento:
 * un elemento media rimosso dal DOM viene messo in pausa dal browser (e resta
 * staccato, quindi irraggiungibile). Prima di svuotare lo si riporta nel body.
 */
function _clearVisual() {
  if (visualEl.contains(mediaEl)) {
    mediaEl.style.display = 'none';
    document.body.appendChild(mediaEl); // spostamento atomico: nessuna pausa
  }
  visualEl.replaceChildren();
}

export function updateVisual() {
  shareBtn.hidden = !store.currentYTId; // il link esiste solo per i brani YouTube

  if (store.currentYTId) {
    // YT attivo: nascondi visual, mostra ytWrapper
    _clearVisual();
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
  _clearVisual();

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
    img.src = track.cover || 'icons/icon-512.png';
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
shareBtn.onclick = () => {
  const id = store.currentYTId;
  if (!id) return;
  shareOrCopy({
    title: store.currentYTItem?.title || 'YouTube',
    url:   `https://www.youtube.com/watch?v=${id}`,
  });
};

/* ── Velocità di riproduzione: chip che scorre i valori, resta per ogni brano ── */
function _renderSpeed() {
  speedBtn.textContent = `${getSetting('playbackRate') || 1}x`;
}

const _roundRate = r => Math.round(r * 10) / 10;

// Tocco: +0.1x (da 2x riparte da 0.7x). Pressione lunga: torna a 1x.
let _speedLongPress = false;
let _speedTimer     = null;

function _applyRate(rate) {
  setPreferredRate(rate);
  _renderSpeed();
}

speedBtn.addEventListener('pointerdown', () => {
  _speedLongPress = false;
  _speedTimer = setTimeout(() => {
    _speedLongPress = true;
    _applyRate(1);
    showToast('Velocità 1x');
    if (navigator.vibrate) navigator.vibrate(20);
  }, 600);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => speedBtn.addEventListener(ev, () => clearTimeout(_speedTimer)));
speedBtn.addEventListener('contextmenu', e => e.preventDefault()); // niente menu contestuale sul tocco lungo

speedBtn.onclick = () => {
  if (_speedLongPress) { _speedLongPress = false; return; }
  const cur  = getSetting('playbackRate') || 1;
  const next = cur >= RATE_MAX ? RATE_MIN : Math.max(RATE_MIN, _roundRate(cur + RATE_STEP));
  _applyRate(next);
};
_renderSpeed();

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
      const hold = getSetting('holdRate') || 2;
      setPlaybackRate(hold);
      showToast(`⏩ ${hold}x`);
      if (navigator.vibrate) navigator.vibrate(20);
    }, LONG_PRESS);
  }, { passive: true });

  el.addEventListener('touchend', () => {
    clearTimeout(longPressTimer);
    if (isLongPress) {
      setPlaybackRate(getSetting('playbackRate') || 1);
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
    refreshLayout(); // l'area utile è cambiata: riclamp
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

function _stripPx() {
  return getSetting('lyricsEnabled') ? LYRICS_STRIP_PX : 0;
}

/** Massimo consentito (%): lascia sotto il riquadro la striscia lyrics + la maniglia. */
function _maxPct() {
  const h = expandedEl.offsetHeight || 1;
  return Math.max(YT_MIN_PCT, ((h - HANDLE_BLOCK_PX - _stripPx()) / h) * 100);
}

/** Riapplica striscia lyrics e altezza del riquadro (da chiamare se cambiano impostazioni o area utile). */
export function refreshLayout() {
  expandedEl.style.setProperty('--lyrics-strip', `${_stripPx()}px`);
  _applyStoredYTHeight();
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
