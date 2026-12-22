// ── settingsModal.js ─────────────────────────────────────────────
// Modale "⚙": preferenze utente persistenti (vedi core/settings.js).

import { getAllSettings, setSettings } from '../core/settings.js';
import { getYTHeightPct, setYTHeightPct, refreshLayout } from './expandedPlayer.js';
import { applyLyricsSetting, applyCaptionsSetting } from '../modules/lyrics.js';
import { applySuggestionsSettings }       from '../modules/suggestions.js';
import { historyCount, clearHistory, exportHistoryTxt, onTrackStart } from '../modules/history.js';

const modal    = document.getElementById('settingsModal');
const backdrop = document.getElementById('settingsModalBackdrop');
const btnOpen  = document.getElementById('btnOpenSettings');
const btnClose = document.getElementById('settingsModalClose');

const debounceInput      = document.getElementById('settingSearchDebounce');
const debounceValueLabel = document.getElementById('settingSearchDebounceValue');
const ytHeightInput      = document.getElementById('settingYTHeight');
const ytHeightValueLabel = document.getElementById('settingYTHeightValue');
const lyricsInput        = document.getElementById('settingLyrics');
const captionsInput      = document.getElementById('settingCaptions');
const historyInput       = document.getElementById('settingHistory');
const historyCountEl     = document.getElementById('historyCount');
const holdRateInput      = document.getElementById('settingHoldRate');
const holdRateLabel      = document.getElementById('settingHoldRateValue');
const suggChannelInput   = document.getElementById('settingSuggestChannel');
const suggSimilarInput   = document.getElementById('settingSuggestSimilar');
const providerYTInput    = document.getElementById('settingProviderYouTube');
const preferAudioInput   = document.getElementById('settingPreferOfficialAudio');

btnOpen.onclick  = () => openModal();
btnClose.onclick = () => closeModal();
backdrop.onclick = () => closeModal();

debounceInput.addEventListener('input', () => {
  const ms = Number(debounceInput.value);
  _updateDebounceLabel(ms);
  setSettings({ searchDebounceMs: ms });
});

ytHeightInput.addEventListener('input', () => {
  const pct = Number(ytHeightInput.value);
  ytHeightValueLabel.textContent = `${pct}%`;
  setYTHeightPct(pct);
});

lyricsInput.addEventListener('change', () => {
  setSettings({ lyricsEnabled: lyricsInput.checked });
  applyLyricsSetting();
  refreshLayout(); // la striscia lyrics sotto il riquadro appare/scompare
});

historyInput.addEventListener('change', () => {
  setSettings({ historyEnabled: historyInput.checked });
  if (historyInput.checked) onTrackStart(); // il brano in corso verrà registrato al superamento dei 30 s
});

document.getElementById('historyExportBtn').onclick = () => exportHistoryTxt();
document.getElementById('historyClearBtn').onclick  = () => {
  if (!confirm('Cancellare tutta la cronologia degli ascolti?')) return;
  clearHistory();
  _renderHistoryCount();
};

function _renderHistoryCount() {
  const n = historyCount();
  historyCountEl.textContent = `${n} ${n === 1 ? 'ascolto registrato' : 'ascolti registrati'}`;
}

captionsInput.addEventListener('change', () => {
  setSettings({ captionsFallback: captionsInput.checked });
  applyCaptionsSetting();
});

holdRateInput.addEventListener('input', () => {
  const rate = Number(holdRateInput.value);
  holdRateLabel.textContent = `${rate}x`;
  setSettings({ holdRate: rate });
});

suggChannelInput.addEventListener('change', () => {
  setSettings({ suggestChannel: suggChannelInput.checked });
  applySuggestionsSettings();
});

suggSimilarInput.addEventListener('change', () => {
  setSettings({ suggestSimilar: suggSimilarInput.checked });
  applySuggestionsSettings();
});

providerYTInput.addEventListener('change', () => {
  setSettings({ providerYouTube: providerYTInput.checked });
});

preferAudioInput.addEventListener('change', () => {
  setSettings({ preferOfficialAudio: preferAudioInput.checked });
});

function openModal() {
  const s = getAllSettings();
  debounceInput.value        = s.searchDebounceMs;
  providerYTInput.checked    = s.providerYouTube;
  lyricsInput.checked        = s.lyricsEnabled;
  captionsInput.checked      = s.captionsFallback;
  historyInput.checked       = s.historyEnabled;
  _renderHistoryCount();
  holdRateInput.value        = s.holdRate;
  holdRateLabel.textContent  = `${s.holdRate}x`;
  suggChannelInput.checked   = s.suggestChannel;
  suggSimilarInput.checked   = s.suggestSimilar;
  preferAudioInput.checked   = s.preferOfficialAudio;
  _updateDebounceLabel(s.searchDebounceMs);
  const ytPct = Math.round(getYTHeightPct());
  ytHeightInput.value = ytPct;
  ytHeightValueLabel.textContent = `${ytPct}%`;
  modal.classList.remove('hidden');
}

function closeModal() {
  modal.classList.add('hidden');
}

function _updateDebounceLabel(ms) {
  debounceValueLabel.textContent = `${(ms / 1000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}s`;
}
