// ── importModal.js ───────────────────────────────────────────────
// Modale "+": scegli tra file locali (audio/video/playlist .txt) o
// import diretto da testo libero — una riga per elemento (Invio va a capo,
// si conferma solo col pulsante), ciascuna può essere: un link YouTube
// (video, playlist, lista anonima), un link Spotify (brano, album, playlist),
// una riga CSV "Titolo, ytid, [durata]", o una query testuale (ricerca automatica).
// I brani importati finiscono nella libreria (gruppo "Importati"), non nella coda.

import { showToast }                           from '../utils.js';
import { parseLinesToQueueItems, splitLinkLines } from '../core/queue.js';
import { addToLibrary, revealImported }        from '../modules/imported.js';

const modal        = document.getElementById('importModal');
const backdrop      = document.getElementById('importModalBackdrop');
const btnOpen       = document.getElementById('btnOpenImport');
const btnClose      = document.getElementById('importModalClose');
const btnChooseFile = document.getElementById('importChooseFilesBtn');
const folderInput   = document.getElementById('folderInput');
const ytUrlInput    = document.getElementById('importYtUrl');
const btnYtSubmit   = document.getElementById('importYtSubmitBtn');
const ytStatus      = document.getElementById('importYtStatus');

btnOpen.onclick  = () => openModal();
btnClose.onclick = () => closeModal();
backdrop.onclick = () => closeModal();

/* ── Opzione 1: file/cartelle locali ────────────────────────────── */
btnChooseFile.onclick = () => folderInput.click();

// Chiudi la modale non appena la selezione file parte (l'ingest è
// già gestito da localFiles.js sull'evento onchange dell'input).
folderInput.addEventListener('change', () => closeModal());

/* ── Opzione 2: righe libere → libreria ─────────────────────────── */
btnYtSubmit.onclick = async () => {
  // Una riga per elemento, ma ogni "https://" apre comunque un nuovo elemento
  // (si possono incollare tanti link di seguito, anche senza a capo).
  const lines = splitLinkLines(ytUrlInput.value.split('\n'));

  if (!lines.length) { _setStatus('Incolla almeno una riga (link, CSV o titolo brano).'); return; }

  btnYtSubmit.disabled = true;
  _setStatus(`Elaborazione di ${lines.length} riga/e…`);

  const errors = [];
  let items = [];
  try {
    items = await parseLinesToQueueItems(lines, {
      errors,
      onProgress: (done, total, name) =>
        _setStatus(`Spotify${name ? ` «${name}»` : ''}: cerco su YouTube ${done}/${total}…`),
    });
  } catch (err) {
    console.error('[importModal] errore import:', err);
  }

  if (items.length > 0) {
    const { added, duplicates } = addToLibrary(items);
    const notes = [duplicates ? `${duplicates} già present${duplicates === 1 ? 'e' : 'i'}` : '', errors[0] || ''].filter(Boolean);

    _setStatus(`Aggiunti ${added} brano/i alla libreria${notes.length ? ` (${notes.join('; ')})` : ''}.`);
    showToast(`+${added} in libreria`);
    ytUrlInput.value = '';
    setTimeout(() => { closeModal(); revealImported(); }, 1200);
  } else {
    _setStatus(errors[0] || 'Nessun brano trovato per le righe inserite.');
  }

  btnYtSubmit.disabled = false;
};

/* ── Helpers ────────────────────────────────────────────────────── */
function openModal() {
  modal.classList.remove('hidden');
  ytStatus.textContent = '';
  ytUrlInput.focus();
}

function closeModal() {
  modal.classList.add('hidden');
}

function _setStatus(msg) {
  ytStatus.textContent = msg;
}
