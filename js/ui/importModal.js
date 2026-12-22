// ── importModal.js ───────────────────────────────────────────────
// Modale "+": scegli tra file locali (audio/video/playlist .txt) o
// import diretto da testo libero — una riga per elemento (Invio va a capo,
// si conferma solo col pulsante), ciascuna può essere: un link YouTube (video o playlist), una riga CSV
// "Titolo, ytid, [durata]", o una query testuale (ricerca automatica).

import { showToast }                from '../utils.js';
import { parseLinesToQueueItems, addToQueue, splitLinkLines } from '../core/queue.js';
import { getSetting, setSettings } from '../core/settings.js';

const modal        = document.getElementById('importModal');
const backdrop      = document.getElementById('importModalBackdrop');
const btnOpen       = document.getElementById('btnOpenImport');
const btnClose      = document.getElementById('importModalClose');
const btnChooseFile = document.getElementById('importChooseFilesBtn');
const folderInput   = document.getElementById('folderInput');
const ytUrlInput    = document.getElementById('importYtUrl');
const btnYtSubmit   = document.getElementById('importYtSubmitBtn');
const ytStatus      = document.getElementById('importYtStatus');
const atTopInput    = document.getElementById('importAtTop');

atTopInput.addEventListener('change', () => setSettings({ importAtTop: atTopInput.checked }));

btnOpen.onclick  = () => openModal();
btnClose.onclick = () => closeModal();
backdrop.onclick = () => closeModal();

/* ── Opzione 1: file/cartelle locali ────────────────────────────── */
btnChooseFile.onclick = () => folderInput.click();

// Chiudi la modale non appena la selezione file parte (l'ingest è
// già gestito da localFiles.js sull'evento onchange dell'input).
folderInput.addEventListener('change', () => closeModal());

/* ── Opzione 2: righe libere — link YouTube, CSV, o query testuale ── */
btnYtSubmit.onclick = async () => {
  // Una riga per elemento, ma ogni "https://" apre comunque un nuovo elemento
  // (si possono incollare tanti link di seguito, anche senza a capo).
  const lines = splitLinkLines(ytUrlInput.value.split('\n'));

  if (!lines.length) { _setStatus('Incolla almeno una riga (link, CSV o titolo brano).'); return; }

  btnYtSubmit.disabled = true;
  _setStatus(`Elaborazione di ${lines.length} riga/e…`);

  let items = [];
  try {
    items = await parseLinesToQueueItems(lines);
  } catch (err) {
    console.error('[importModal] errore import:', err);
  }

  if (items.length > 0) {
    const top = atTopInput.checked;
    addToQueue(items, top); // un solo notify per tutto il batch

    const skipped = lines.length - items.length;
    _setStatus(`Aggiunti ${items.length} brano/i ${top ? 'in cima alla' : 'alla'} coda${skipped > 0 ? ` (${skipped} riga/e non riconosciute)` : ''}.`);
    showToast(`+${items.length} ${top ? 'in cima ↑' : 'in coda'}`);
    ytUrlInput.value = '';
    setTimeout(closeModal, 1200);
  } else {
    _setStatus('Nessun brano trovato per le righe inserite.');
  }

  btnYtSubmit.disabled = false;
};

/* ── Helpers ────────────────────────────────────────────────────── */
function openModal() {
  atTopInput.checked = !!getSetting('importAtTop');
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
