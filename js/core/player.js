// ── player.js ────────────────────────────────────────────────────
// Motore di riproduzione unificato (locale + YouTube).

import { store }                from './store.js';
import { formatTime, showToast } from '../utils.js';
import { emit, EV }             from './events.js';
import { saveState }            from './persist.js';
import { getSetting, setSettings } from './settings.js';
import { onTrackStart, trackProgress } from '../modules/history.js';

export const mediaEl = document.getElementById('mediaEl');

/* ── Interruttori diagnostici (URL): per isolare cosa pesa sul tuo PC ──
   ?noanchor → non avvia l'ancora audio silenziosa
   ?nomedia  → disattiva tutta la MediaSession (metadata, stato, posizione, handler)
   ?debug    → mostra un avviso per ogni comando ricevuto (auto/cuffie/notifica) e per ogni
               passaggio automatico al brano successivo (utile per capire chi salta i brani)
   Si possono combinare: index.html?noanchor&nomedia                        */
const _QS        = new URLSearchParams(location.search);
const _NO_ANCHOR = _QS.has('noanchor');
const _DEBUG     = _QS.has('debug');   // ?debug → un avviso a schermo per ogni comando esterno e cambio brano automatico
const _MS        = ('mediaSession' in navigator) && !_QS.has('nomedia');

const seekSlider  = document.getElementById('seekSlider');
const timeCurrent = document.getElementById('timeCurrent');
const timeTotal   = document.getElementById('timeTotal');
const titleEl     = document.getElementById('nowPlayingTitle');

let _currentObjectURL = null;

/* ── Wiring con queue.js (evita import ciclico) ─────────────────── */
let _dequeueNext = () => false;

/** Chiamata una volta da main.js per collegare la logica di coda. */
export function wireQueue({ dequeueNext }) {
  _dequeueNext = dequeueNext || _dequeueNext;
}

/* ═══════════════════════════════════════════════════════════════════
   SILENT ANCHOR — mantiene viva la sessione media della pagina
   ─────────────────────────────────────────────────────────────────
   L'audio di YouTube vive in un iframe cross-origin: da solo non
   garantisce che la notifica/lockscreen usi la MediaSession di questa
   pagina (con i suoi handler prev/next) né che la tab resti "viva"
   con lo schermo spento. L'ancora è un <audio> della PAGINA in loop,
   con un segnale a livello bassissimo (≈ -54 dBFS, ~15 Hz,
   volume 0.001: fisicamente inascoltabile ma non digitalmente nullo).

   NOTA: il vecchio WAV inline aveva 0 campioni (chunk "data" di
   lunghezza 0): un loop su durata zero termina subito, quindi
   l'ancora di fatto non restava mai in riproduzione. Ora il WAV è
   generato a runtime e dura 10 s (Chrome ignora i media troppo brevi
   per la MediaSession).

   REGOLA: l'ancora resta accesa anche quando l'utente mette in
   PAUSA. Se la fermassimo subito, Android toglierebbe la notifica e
   potrebbe scartare la tab a schermo spento (→ ripartenza da zero).
   Viene fermata solo dopo _PAUSE_GRACE_MS (10 min) di pausa ininterrotta:
   tenerla accesa più a lungo costa batteria (stream audio aperto).
   ═══════════════════════════════════════════════════════════════════ */
const _PAUSE_GRACE_MS = 10 * 60 * 1000; // 10 min di pausa → l'ancora si ferma

function _makeSilentWavURL() {
  const rate = 8000, seconds = 10, n = rate * seconds;
  const buf  = new ArrayBuffer(44 + n * 2);
  const v    = new DataView(buf);
  const tag  = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };

  tag(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true);
  tag(8, 'WAVE'); tag(12, 'fmt ');
  v.setUint32(16, 16, true);       // dimensione chunk fmt
  v.setUint16(20, 1, true);        // PCM
  v.setUint16(22, 1, true);        // mono
  v.setUint32(24, rate, true);     // sample rate
  v.setUint32(28, rate * 2, true); // byte rate
  v.setUint16(32, 2, true);        // block align
  v.setUint16(34, 16, true);       // bit per campione
  tag(36, 'data'); v.setUint32(40, n * 2, true);

  const half = Math.round(rate / 15 / 2); // onda quadra ~15 Hz, ampiezza ±64/32768
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 2, (Math.floor(i / half) % 2) ? 64 : -64, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

const _silentEl = new Audio();
_silentEl.src    = _makeSilentWavURL();
_silentEl.loop   = true;
_silentEl.volume = 0.001;

_silentEl.onplay = () => _bindMediaSession();

let _graceTimer = null;

function _silentActivate() {
  clearTimeout(_graceTimer);
  _graceTimer = null;
  if (!_NO_ANCHOR && _silentEl.paused) _silentEl.play().catch(() => {});
  _bindMediaSession();
}

function _silentDeactivate() {
  clearTimeout(_graceTimer);
  _graceTimer = null;
  _silentEl.pause();
  _silentEl.currentTime = 0;
}

/** Ferma l'ancora solo se né il locale né YouTube stanno effettivamente suonando. */
function _silentDeactivateIfFullyPaused() {
  if (!_isPlayingNow()) _silentDeactivate();
}

/** Chiamata quando locale/YT vanno in pausa: avvia il conto alla rovescia, senza fermare subito l'ancora. */
function _silentOnPause() {
  if (_isPlayingNow()) return;
  clearTimeout(_graceTimer);
  _graceTimer = setTimeout(_silentDeactivateIfFullyPaused, _PAUSE_GRACE_MS);
}

/* ═══════════════════════════════════════════════════════════════════
   STATO / POSIZIONE (helper)
   ═══════════════════════════════════════════════════════════════════ */

function _ytState() {
  if (!store.ytReady || !store.ytPlayer) return null;
  try { return store.ytPlayer.getPlayerState(); } catch { return null; }
}

const YT_STATE_PLAYING = 1; // YT.PlayerState.PLAYING (costante: `YT` può non essere ancora caricato)

function _isPlayingNow() {
  if (store.currentYTId) return _ytState() === YT_STATE_PLAYING;
  return !mediaEl.paused && !mediaEl.ended;
}

/** Posizione corrente (s) del brano attivo, locale o YT. */
function _currentPosition() {
  if (store.currentYTId) {
    if (store.ytReady && store.ytPlayer) {
      try { return store.ytPlayer.getCurrentTime() || 0; } catch (_) { /* fallback */ }
    }
    return store.ytStartAt || 0;
  }
  return mediaEl.currentTime || 0;
}

function _seekToSeconds(sec) {
  if (store.currentYTId) {
    if (store.ytReady && store.ytPlayer) {
      try { store.ytPlayer.seekTo(Math.max(0, sec), true); } catch (_) {}
    }
  } else if (store.currentIdx !== -1) {
    const max = mediaEl.duration || Infinity;
    mediaEl.currentTime = Math.min(max, Math.max(0, sec));
  }
}

/** Lista YouTube (risultati ricerca o importati) che contiene il brano corrente, con la sua posizione. */
function _ytContext() {
  for (const list of [store.ytResults, store.imported]) {
    const idx = list.findIndex(r => r.id === store.currentYTId);
    if (idx !== -1) return { list, idx };
  }
  return { list: store.ytResults, idx: -1 };
}

function _hasContent() {
  return !!store.currentYTId || store.currentIdx !== -1;
}

/* ═══════════════════════════════════════════════════════════════════
   MEDIA SESSION (notifica / lockscreen / tasti cuffie e volante)
   ═══════════════════════════════════════════════════════════════════ */

function _dbg(msg) {
  if (_DEBUG) showToast(`🐞 ${msg}`);
}

function _setSessionState(playing) {
  if (_MS) {
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
}

/** Aggiorna barra/posizione della notifica. duration non valida → azzera (niente barra finta). */
let _reported = null; // ultima posizione comunicata al sistema { duration, position, rate, at }

function _setPosition(duration, position, rate = 1) {
  if (!_MS) return;
  _reported = duration > 0 ? { duration, position, rate, at: Date.now() } : null;
  try {
    if (!(duration > 0)) { navigator.mediaSession.setPositionState(); return; }
    navigator.mediaSession.setPositionState({
      duration,
      playbackRate: rate,
      position: Math.min(Math.max(position || 0, 0), duration),
    });
  } catch (_) {}
}

/**
 * Aggiorna la posizione solo se si discosta da quella che il sistema sta già
 * estrapolando (posizione + velocità × tempo trascorso), o se cambia durata/velocità.
 * Il sistema (e un'autoradio via Bluetooth/AVRCP) riceve così un aggiornamento
 * solo quando serve, invece di uno al secondo.
 */
function _setPositionIfDrifted(duration, position, rate = 1) {
  const r = _reported;
  if (r && r.duration === duration && r.rate === rate) {
    const expected = r.position + ((Date.now() - r.at) / 1000) * r.rate;
    if (Math.abs(position - expected) < 2) return;
  }
  _setPosition(duration, position, rate);
}

/** Allinea la posizione della notifica al player attivo (da usare a pause/resume). */
function _syncPosition() {
  if (store.currentYTId) {
    if (!store.ytReady || !store.ytPlayer) return;
    try { _setPosition(store.ytPlayer.getDuration(), store.ytPlayer.getCurrentTime(), _ytRate()); } catch (_) {}
  } else if (mediaEl.duration > 0) {
    _setPosition(mediaEl.duration, mediaEl.currentTime, mediaEl.playbackRate || 1);
  }
}

/**
 * Registra gli handler. Richiamata spesso (Brave tende ad azzerarli):
 * è idempotente ed economica.
 * seekbackward/seekforward NON sono registrati di proposito: su Android
 * possono occupare gli slot compatti della notifica al posto di
 * precedente/successivo. Lo scrub dalla notifica passa da `seekto`.
 */
function _bindMediaSession() {
  if (!_MS) return;
  const ms  = navigator.mediaSession;
  const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (_) {} };

  set('play',          () => { _dbg('comando: play');          play(); });
  set('pause',         () => { _dbg('comando: pause');         pause(); });
  set('stop',          () => { _dbg('comando: stop');          pause(); });
  set('previoustrack', () => { _dbg('comando: precedente');    playPrev(); });
  set('nexttrack',     () => { _dbg('comando: successivo');    playNext(); });
  set('seekto',        d => { _dbg(`comando: seek a ${Math.round(d?.seekTime ?? -1)}s`); if (d && isFinite(d.seekTime)) _seekToSeconds(d.seekTime); });
}

function _mediaSessionLocal(track, title) {
  if (!_MS) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title,
    artist:  track.folder.split('/').pop(),
    artwork: [{ src: track.cover || 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
  _setSessionState(true);
  _bindMediaSession();
}

function _mediaSessionYT(item, startSeconds, playing) {
  if (!_MS) return;

  // Artwork sempre presente (anche dopo un ripristino senza thumb): serve
  // per far comparire il widget grande dell'OS.
  const thumb = item.thumb || `https://img.youtube.com/vi/${item.id}/mqdefault.jpg`;

  navigator.mediaSession.metadata = new MediaMetadata({
    title:   item.title,
    artist:  item.uploader || 'YouTube',
    album:   'YouTube Stream',
    artwork: [
      { src: thumb, sizes: '96x96',   type: 'image/jpeg' },
      { src: thumb, sizes: '128x128', type: 'image/jpeg' },
      { src: thumb, sizes: '192x192', type: 'image/jpeg' },
      { src: thumb, sizes: '512x512', type: 'image/jpeg' },
    ],
  });

  _setSessionState(playing);
  _setPosition(item.duration, startSeconds); // durata reale da videos.list (se nota)
  _bindMediaSession();
}

/* ═══════════════════════════════════════════════════════════════════
   SEEKBAR POLL per YouTube (1000ms)
   ═══════════════════════════════════════════════════════════════════ */
let _ytPollTimer = null;
let _pollTick    = 0;

export function startYTSeekPoll() {
  stopYTSeekPoll();
  _pollTick = 0;
  _ytPollTimer = setInterval(() => {
    if (!store.ytPlayer || !store.currentYTId) { stopYTSeekPoll(); return; }
    try {
      const cur = store.ytPlayer.getCurrentTime() || 0;
      const dur = store.ytPlayer.getDuration()    || 0;
      if (dur > 0 && cur >= 0) {
        seekSlider.value        = (cur / dur) * 100;
        timeCurrent.textContent = formatTime(cur);
        timeTotal.textContent   = formatTime(dur);
        _setPositionIfDrifted(dur, cur, _ytRate());
        trackProgress(cur, dur);

        // Durata non nota all'avvio: ora la conosciamo (serve a cronologia/persistenza).
        if (store.currentYTItem && !store.currentYTItem.duration) {
          store.currentYTItem.duration = Math.round(dur);
        }
      }
    } catch (_) {}

    // Ogni ~5s: ri-registra gli handler (Brave li azzera spesso) e salva
    // la posizione, così un'eventuale tab scartata riparte dal punto giusto.
    if (++_pollTick % 5 === 0) {
      _bindMediaSession();
      saveState();
    }
  }, 1000);
}

export function stopYTSeekPoll() {
  if (_ytPollTimer) { clearInterval(_ytPollTimer); _ytPollTimer = null; }
}

/* ═══════════════════════════════════════════════════════════════════
   LOCALE
   ═══════════════════════════════════════════════════════════════════ */

export function playLocal(idx, { addHistory = true, fromBack = false } = {}) {
  if (idx < 0 || idx >= store.playlist.length) return;

  if (addHistory && !fromBack) {
    if (store.currentYTId && store.currentYTItem) {
      store.playHistory.push({ yt: true, ...store.currentYTItem });
    } else if (store.currentIdx !== -1 && store.currentIdx !== idx) {
      store.playHistory.push(store.currentIdx);
    }
  }

  store.currentYTId   = null;
  store.currentYTItem = null;
  store.ytPending     = null; // un eventuale video YT in attesa dell'API non deve partire dopo
  store.ytStartAt     = 0;
  store.currentIdx    = idx;
  store.lastManualIdx = idx;
  onTrackStart();
  mediaEl.defaultPlaybackRate = _preferredRate(); // il load() qui sotto la riapplica
  mediaEl.playbackRate        = _preferredRate();

  _ytStop();
  stopYTSeekPoll();
  emit(EV.YT_STOPPED);
  _ytWrapperVisible(false);

  const track = store.playlist[idx];
  if (_currentObjectURL) URL.revokeObjectURL(_currentObjectURL);
  _currentObjectURL = URL.createObjectURL(track.file);
  mediaEl.src = _currentObjectURL;

  // Ancora silenziosa sempre attiva durante la riproduzione (anche locale).
  _silentActivate();

  mediaEl.play().then(() => {
    _setSessionState(true);
    _bindMediaSession();
  }).catch(() => {});

  titleEl.textContent     = _fileTitle(track.file);
  seekSlider.value        = 0;
  timeCurrent.textContent = '0:00';
  timeTotal.textContent   = '0:00';

  emit(EV.PLAYER_CHANGE);
  saveState();
  emit(EV.VISUAL_UPDATE);
  _mediaSessionLocal(track, titleEl.textContent);
}

/* ═══════════════════════════════════════════════════════════════════
   YOUTUBE
   ═══════════════════════════════════════════════════════════════════ */

/**
 * @param {object} item - { id, title, thumb?, uploader?, duration? }
 * @param {{startSeconds?: number, cue?: boolean}} [opts]
 *   startSeconds: da che secondo partire (ripristino sessione).
 *   cue: carica il video SENZA avviarlo (l'autoplay dopo un reload è
 *        comunque bloccato dal browser; l'utente preme play).
 */
export function playYT(item, { startSeconds = 0, cue = false } = {}) {
  if (store.currentYTId && store.currentYTItem && store.currentYTId !== item.id) {
    store.playHistory.push({ yt: true, ...store.currentYTItem });
  } else if (!store.currentYTId && store.currentIdx !== -1) {
    store.playHistory.push(store.currentIdx);
  }

  mediaEl.pause();
  if (_currentObjectURL) {
    URL.revokeObjectURL(_currentObjectURL);
    _currentObjectURL = null;
  }
  mediaEl.removeAttribute('src');

  stopYTSeekPoll();
  emit(EV.YT_STOPPED);

  store.currentYTId   = item.id;
  store.currentYTItem = { ...item };
  store.currentIdx    = -1;
  store.ytStartAt     = startSeconds;
  _captionsWanted  = false;   // sottotitoli spenti a ogni nuovo brano, finché lyrics.js non dice altrimenti
  _captionsApplied = null;
  onTrackStart();
  setPlaybackRate(_preferredRate());

  const dur = item.duration || 0;
  titleEl.textContent     = item.title;
  seekSlider.value        = dur > 0 ? Math.min(100, (startSeconds / dur) * 100) : 0;
  timeCurrent.textContent = formatTime(startSeconds);
  timeTotal.textContent   = dur > 0 ? formatTime(dur) : '0:00';

  _ytWrapperVisible(true);
  _hideYTStuckMessage();

  // Mantiene viva la sessione media (non in cue: l'autoplay sarebbe bloccato).
  if (cue) _bindMediaSession(); else _silentActivate();

  _loadYT({ id: item.id, startSeconds, cue });

  emit(EV.PLAYER_CHANGE);
  // Tempo/stato espliciti: getCurrentTime() qui è ancora quello del video precedente.
  saveState({ time: startSeconds, paused: cue });
  emit(EV.VISUAL_UPDATE);

  _mediaSessionYT(item, startSeconds, !cue);
}

/** Carica (o mette in cue) un video nel player YT; se l'API non è pronta lo accoda. */
function _loadYT({ id, startSeconds = 0, cue = false }) {
  if (store.ytReady && store.ytPlayer) {
    try {
      const args = { videoId: id, startSeconds };
      if (cue) {
        _watchdogStop();
        store.ytPlayer.cueVideoById(args);
      } else {
        store.ytPlayer.loadVideoById(args);
        _watchdogStart(id);
      }
    } catch (_) {}
  } else {
    store.ytPending = { id, startSeconds, cue };
    _ensureYTScript();
  }
}

/* ═══════════════════════════════════════════════════════════════════
   CONTROLLI
   ═══════════════════════════════════════════════════════════════════ */

/** Avvia/riprende la riproduzione (esplicito: usato anche dalla MediaSession). */
export function play() {
  if (!_hasContent()) return;
  _silentActivate();
  if (store.currentYTId) {
    if (!store.ytReady || !store.ytPlayer) return;
    try { store.ytPlayer.playVideo(); } catch (_) {}
  } else {
    mediaEl.play().catch(() => {});
  }
}

/** Mette in pausa (esplicito: usato anche dalla MediaSession). */
export function pause() {
  if (store.currentYTId) {
    if (!store.ytReady || !store.ytPlayer) return;
    try { store.ytPlayer.pauseVideo(); } catch (_) {}
  } else {
    mediaEl.pause();
  }
}

export function togglePlay() {
  if (_isPlayingNow()) pause(); else play();
}

/** Salta avanti/indietro di `sec` secondi (locale e YouTube). */
export function seekBy(sec) {
  let dur = Infinity;
  if (store.currentYTId) {
    try { dur = store.ytPlayer.getDuration() || Infinity; } catch (_) {}
  } else {
    dur = mediaEl.duration || Infinity;
  }
  _seekToSeconds(Math.min(dur, _currentPosition() + sec));
}

/* ── Sottotitoli del video YouTube ────────────────────────────────
   Spenti di default. Si accendono (da lyrics.js) quando i lyrics non si trovano.
   Usa i moduli del player incorporato (loadModule/unloadModule: non documentati
   ma stabili da anni). Si applicano solo a video già caricato; se ancora non lo
   è, restano in attesa e partono al primo PLAYING.                           */
let _captionsWanted  = false;
let _captionsApplied = null;

export function setYTCaptions(on) {
  _captionsWanted = !!on;
  _applyCaptions();
}

function _applyCaptions() {
  if (!store.ytReady || !store.ytPlayer || !store.currentYTId) return;
  if (_captionsApplied === _captionsWanted) return;

  const st = _ytState();
  if (st !== 1 && st !== 2) return; // PLAYING o PAUSED: video caricato

  try {
    if (_captionsWanted) {
      store.ytPlayer.loadModule('captions');
      setTimeout(_pickCaptionTrack, 800); // l'elenco delle tracce arriva a modulo caricato
    } else {
      store.ytPlayer.unloadModule('captions');
    }
    _captionsApplied = _captionsWanted;
  } catch (_) { /* player non pronto: si riprova al prossimo PLAYING */ }
}

/** Sceglie la traccia nella lingua del browser (se c'è), altrimenti la prima disponibile. */
function _pickCaptionTrack() {
  try {
    const tracks = store.ytPlayer.getOption('captions', 'tracklist') || [];
    if (!tracks.length) return;
    const lang = (navigator.language || 'it').slice(0, 2);
    const pick = tracks.find(t => t.languageCode === lang) || tracks[0];
    store.ytPlayer.setOption('captions', 'track', { languageCode: pick.languageCode });
  } catch (_) {}
}

/** Velocità scelta dall'utente (chip nell'expanded), riapplicata a ogni brano. */
function _preferredRate() {
  return getSetting('playbackRate') || 1;
}

/** Imposta e memorizza la velocità preferita (locale e YouTube). */
export function setPreferredRate(rate) {
  setSettings({ playbackRate: rate });
  mediaEl.defaultPlaybackRate = rate; // il load() di un nuovo brano ripristina questo valore
  setPlaybackRate(rate);

  // YouTube accetta solo certe velocità e può arrotondare: se succede, lo si dice.
  if (store.currentYTId) {
    setTimeout(() => {
      const real = _ytRate();
      if (Math.abs(real - rate) > 0.01) showToast(`YouTube usa ${real}x`);
    }, 400);
  }
}

/** Velocità corrente del player YT (1 se non disponibile). */
function _ytRate() {
  try { return store.ytPlayer.getPlaybackRate() || 1; } catch (_) { return 1; }
}

/** Velocità di riproduzione temporanea (es. long-press); non viene memorizzata. */
export function setPlaybackRate(rate) {
  if (store.currentYTId) {
    if (store.ytReady && store.ytPlayer) {
      try { store.ytPlayer.setPlaybackRate(rate); } catch (_) {}
    }
  } else {
    mediaEl.playbackRate = rate;
  }
}

export function seek(pct) {
  if (store.currentYTId && store.ytReady && store.ytPlayer) {
    try {
      const dur = store.ytPlayer.getDuration() || 0;
      if (dur > 0) store.ytPlayer.seekTo((pct / 100) * dur, true);
    } catch (_) {}
  } else if (mediaEl.duration) {
    mediaEl.currentTime = (pct / 100) * mediaEl.duration;
  }
}

/** @returns {boolean} true se è partito un altro brano. */
export function playNext() {
  if (_dequeueNext()) return true;

  if (store.currentYTId) {
    const { list, idx } = _ytContext();
    if (store.shuffleMode > 0 && list.length > 1) {
      let rnd;
      do { rnd = Math.floor(Math.random() * list.length); } while (rnd === idx);
      playYT(list[rnd]);
      return true;
    }
    if (idx !== -1 && idx + 1 < list.length) {
      playYT(list[idx + 1]);
      return true;
    }
    return false;
  }

  let next = store.currentIdx + 1;
  if (store.shuffleMode > 0 && store.shuffleOrder.length) {
    const curPos = store.shuffleOrder.indexOf(store.currentIdx);
    const nxtPos = (curPos + 1) % store.shuffleOrder.length;
    next = store.shuffleOrder[nxtPos];
  }
  if (next >= 0 && next < store.playlist.length) {
    playLocal(next);
    return true;
  }
  return false;
}

export function playPrev() {
  if (!_hasContent()) return;

  // Oltre i 3 s: "precedente" riparte dall'inizio (locale e YouTube).
  if (_currentPosition() > 3) {
    _seekToSeconds(0);
    return;
  }

  if (store.playHistory.length) {
    const prev = store.playHistory.pop();
    if (prev && typeof prev === 'object' && prev.yt) {
      store.currentYTId   = null;
      store.currentYTItem = null;
      store.currentIdx    = -1;
      playYT({
        type:     'youtube',
        id:       prev.id,
        title:    prev.title,
        thumb:    prev.thumb,
        uploader: prev.uploader,
        duration: prev.duration,
      });
      return;
    }
    playLocal(prev, { addHistory: false, fromBack: true });
    return;
  }

  if (!store.currentYTId && store.currentIdx > 0) {
    playLocal(store.currentIdx - 1);
    return;
  }
  if (store.currentYTId) {
    const { list, idx } = _ytContext();
    if (idx > 0) {
      playYT(list[idx - 1]);
      return;
    }
  }

  // Niente da cui tornare: riparti almeno dall'inizio del brano.
  _seekToSeconds(0);
}

/* ═══════════════════════════════════════════════════════════════════
   EVENTI MEDIA ELEMENT (locale)
   ═══════════════════════════════════════════════════════════════════ */

let _saveTimer    = null;
let _shownSecond = -1;

/** Aggiorna seekbar/tempo del locale. Al massimo 1×/s (a meno di `force`): meno repaint della barra fissa. */
function _renderLocalProgress(force = false) {
  if (!mediaEl.duration) return;
  const sec = Math.floor(mediaEl.currentTime);
  if (!force && sec === _shownSecond) return;
  _shownSecond = sec;

  seekSlider.value        = (mediaEl.currentTime / mediaEl.duration) * 100;
  timeCurrent.textContent = formatTime(mediaEl.currentTime);
  timeTotal.textContent   = formatTime(mediaEl.duration);
  trackProgress(mediaEl.currentTime, mediaEl.duration);
}

mediaEl.ontimeupdate = () => {
  _renderLocalProgress();

  // Salvataggio sessione: ogni 15 s (pausa/background/cambio brano salvano già per conto loro).
  if (!_saveTimer) {
    _saveTimer = setTimeout(() => { saveState(); _saveTimer = null; }, 15000);
  }
};

// La posizione della notifica NON va aggiornata a ogni timeupdate (IPC verso il
// browser 4×/s): l'OS estrapola da solo. Basta sincronizzarla sugli eventi.
mediaEl.onloadedmetadata = () => { _shownSecond = -1; _syncPosition(); };
mediaEl.onseeked         = () => { _renderLocalProgress(true); _syncPosition(); };
mediaEl.onratechange     = () => _syncPosition();

// Se è attivo YouTube, play/pause del <video> nascosto sono effetti
// collaterali del cambio brano (playYT fa mediaEl.pause()): non devono
// toccare UI, sessione media o ancora.
mediaEl.onplay = () => {
  if (store.currentYTId) return;
  emit(EV.PLAYER_CHANGE, { playing: true });
  _setSessionState(true);
  _syncPosition();
  _silentActivate();
};

mediaEl.onpause = () => {
  if (store.currentYTId) return;
  emit(EV.PLAYER_CHANGE, { playing: false });
  _setSessionState(false);
  _syncPosition();
  _bindMediaSession();
  saveState();
  _silentOnPause(); // l'ancora resta accesa per il periodo di grazia
};

mediaEl.onended = () => {
  _dbg('fine brano (locale): passo al successivo');
  if (store.looping) { onTrackStart(); mediaEl.currentTime = 0; mediaEl.play(); }
  else playNext();
};

/* ═══════════════════════════════════════════════════════════════════
   WATCHDOG AVVIO YOUTUBE
   ─────────────────────────────────────────────────────────────────
   In background (schermo spento) Android/Chrome rallentano e infine
   sospendono i setTimeout/setInterval: un solo tentativo isolato può
   non scattare mai.
   1. Retry con backoff crescente (300ms, 800ms, 2000ms, 4000ms) finché
      il player risulta PLAYING o si esauriscono i tentativi.
   2. `visibilitychange` forza subito un controllo non appena
      schermo/tab tornano attivi.
   3. Se tutto fallisce, mostra "Riprova" invece di un caricamento
      infinito silenzioso.
   ═══════════════════════════════════════════════════════════════════ */

const _WATCHDOG_DELAYS = [300, 800, 2000, 4000];
const _BUFFERING_TIMEOUT_MS = 15000; // tempo massimo tollerato in BUFFERING continuo

let _watchdogVideoId  = null;
let _watchdogTimer     = null;
let _watchdogAttempt   = 0;
let _watchdogStartTime = 0;

function _watchdogStart(videoId) {
  _watchdogStop();
  _watchdogVideoId   = videoId;
  _watchdogAttempt   = 0;
  _watchdogStartTime = Date.now();
  _watchdogScheduleNext();
}

function _watchdogStop() {
  if (_watchdogTimer) { clearTimeout(_watchdogTimer); _watchdogTimer = null; }
  _watchdogVideoId   = null;
  _watchdogAttempt   = 0;
  _watchdogStartTime = 0;
}

function _watchdogScheduleNext() {
  if (_watchdogAttempt >= _WATCHDOG_DELAYS.length) {
    _showYTStuckMessage();
    return;
  }
  _watchdogTimer = setTimeout(() => _watchdogCheck(), _WATCHDOG_DELAYS[_watchdogAttempt]);
}

/** Verifica se il video è partito; se no, ritenta play e pianifica il prossimo controllo. */
function _watchdogCheck() {
  // Il brano è cambiato nel frattempo (utente ha skippato): niente da fare.
  if (store.currentYTId !== _watchdogVideoId) { _watchdogStop(); return; }
  if (!store.ytPlayer) { _watchdogScheduleNext(); return; }

  let state;
  try { state = store.ytPlayer.getPlayerState(); } catch { state = null; }

  if (state === YT.PlayerState.PLAYING) {
    _watchdogStop();
    return;
  }

  // BUFFERING: caricamento normale — richiamare playVideo() rischia di
  // riavviare il buffering. Non consumiamo tentativi, ma c'è un tetto
  // massimo di tempo, oltre il quale avvisiamo l'utente.
  if (state === YT.PlayerState.BUFFERING) {
    if (Date.now() - _watchdogStartTime > _BUFFERING_TIMEOUT_MS) {
      _showYTStuckMessage();
      return;
    }
    _watchdogTimer = setTimeout(() => _watchdogCheck(), 1000);
    return;
  }

  // Solo per stati realmente "fermi" ha senso forzare di nuovo playVideo().
  _watchdogAttempt++;
  try { store.ytPlayer.playVideo(); } catch (_) {}
  _watchdogScheduleNext();
}

/** Schermo/tab tornano visibili: ri-registra la sessione media e riallinea il watchdog. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  _bindMediaSession();
  if (_watchdogVideoId) {
    _watchdogCheck();
  } else if (_hasContent()) {
    _setSessionState(_isPlayingNow());
  }
});

/* ── Messaggio "video bloccato" con pulsante di ripristino manuale ── */
let _ytStuckEl = null;

function _showYTStuckMessage() {
  if (!_ytStuckEl) {
    _ytStuckEl = document.createElement('div');
    _ytStuckEl.id = 'ytStuckMessage';
    _ytStuckEl.innerHTML = `
      <span>Il video non parte. Il browser potrebbe averlo sospeso in background.</span>
      <button type="button">Riprova</button>`;
    _ytStuckEl.querySelector('button').addEventListener('click', () => {
      const id = store.currentYTId;
      _hideYTStuckMessage();
      if (id && store.ytPlayer) {
        try {
          store.ytPlayer.loadVideoById({ videoId: id, startSeconds: store.ytStartAt || 0 });
          _watchdogStart(id);
        } catch (_) {}
      }
    });
    document.getElementById('ytWrapper').appendChild(_ytStuckEl);
  }
  _ytStuckEl.classList.add('visible');
}

function _hideYTStuckMessage() {
  if (_ytStuckEl) _ytStuckEl.classList.remove('visible');
}

/* ═══════════════════════════════════════════════════════════════════
   YT IFrame API
   ═══════════════════════════════════════════════════════════════════ */

window.onYouTubeIframeAPIReady = () => {
  store.ytPlayer = new YT.Player('ytPlayerEl', {
    height: '100%',
    width:  '100%',
    videoId: '',
    // Solo video: niente controlli/overlay YouTube (usiamo i nostri), niente
    // tastiera, fullscreen, annotazioni; suggerimenti limitati allo stesso canale.
    playerVars: {
      playsinline: 1, autoplay: 1,
      controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, rel: 0, modestbranding: 1,
    },
    events: {
      onReady: () => {
        store.ytReady = true;
        const pending = store.ytPending;
        store.ytPending = null;
        if (pending) _loadYT(pending);
      },
      onError: (e) => {
        // Video non disponibile / limitazioni: passa al successivo
        console.warn('YouTube Player error:', e.data);
        _dbg(`errore YouTube ${e.data}: passo al successivo`);
        _watchdogStop();
        _hideYTStuckMessage();
        playNext();
      },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.PLAYING) {
          emit(EV.YT_PLAYING);
          startYTSeekPoll();
          _silentActivate();
          _watchdogStop();
          _hideYTStuckMessage();
          if (_ytRate() !== _preferredRate()) setPlaybackRate(_preferredRate());
          _applyCaptions(); // sottotitoli: stato richiesto per questo brano (spenti salvo diversa indicazione)
          _setSessionState(true);
          _syncPosition();
          _bindMediaSession();
        }

        if (e.data === YT.PlayerState.PAUSED && store.currentYTId) {
          stopYTSeekPoll();
          _setSessionState(false);
          _syncPosition();
          _bindMediaSession();
          saveState();      // posizione esatta al momento della pausa
          _silentOnPause(); // l'ancora resta accesa per il periodo di grazia
        }

        // CUED: ripristino sessione (o stop): in pausa, pronto a ripartire.
        if (e.data === YT.PlayerState.CUED && store.currentYTId) {
          _setSessionState(false);
          _bindMediaSession();
        }

        if (e.data === YT.PlayerState.ENDED) {
          _dbg('fine brano (YT): passo al successivo');
          stopYTSeekPoll();
          if (store.looping && store.ytReady && store.ytPlayer) {
            onTrackStart();
            try { store.ytPlayer.seekTo(0); store.ytPlayer.playVideo(); } catch (_) {}
          } else {
            // Delay minimo per permettere alla MediaSession di sincronizzarsi
            setTimeout(() => playNext(), 50);
          }
        }

        if (e.data === YT.PlayerState.BUFFERING) {
          _silentActivate();
        }

        emit(EV.PLAYER_CHANGE, { playing: e.data === YT.PlayerState.PLAYING });
      },
    },
  });
};

/* ═══════════════════════════════════════════════════════════════════
   HELPERS PRIVATI
   ═══════════════════════════════════════════════════════════════════ */

function _ytStop() {
  stopYTSeekPoll();
  if (store.ytReady && store.ytPlayer) {
    try { store.ytPlayer.stopVideo(); } catch (_) {}
  }
}

function _ytWrapperVisible(show) {
  document.getElementById('ytWrapper').classList.toggle('active', show);
}

function _ensureYTScript() {
  if (window.YT || document.getElementById('yt-iframe-api')) return;
  const s  = document.createElement('script');
  s.id  = 'yt-iframe-api';
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(s);
}

function _fileTitle(file) {
  return file.name.replace(/\.[^/.]+$/, '');
}
