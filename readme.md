# Grugofy

Player musicale mobile-first per browser, senza backend. Riproduce file locali (audio/video) e video YouTube direttamente dal browser.

## Funzionalità

- **Libreria locale** — carica cartelle di file audio/video; cover estratta da ID3 tag o frame video
- **YouTube** — ricerca e riproduzione integrata tramite YouTube IFrame API
- **Coda** — aggiungi brani con swipe (sinistra = in fondo, destra = in cima); riordino drag & drop
- **Playlist** — salva coda o cronologia come playlist locale (localStorage); importa/esporta come .txt/.zip
- **Player espanso** — visualizza cover/video; swipe verticale chiude, orizzontale cambia brano; long-press 2× velocità; doppio tap seek ±5/10s
- **MediaSession** — controlli sistema (notifica Android/iOS): play/pausa, precedente, successivo, scrub (`seekto`). Silent anchor generato a runtime (WAV 10 s a livello bassissimo), mantenuto acceso anche in pausa per 10 min così la notifica non sparisce
- **Shuffle / Loop** — shuffle con ordine precalcolato; loop singolo brano
- **Persistenza sessione** — stato (coda, brano corrente, posizione) salvato in localStorage al cambio traccia, ogni ~5 s durante la riproduzione YT, in pausa e quando la pagina va in background; al reload il brano YT riprende in cue dal minuto salvato

## Struttura

```
Grugofy-main/
├── index.html
├── style.css
├── service-worker.js
├── manifest.json
├── js/
│   ├── config.js          # API key YouTube (array, con fallback automatico)
│   ├── main.js            # Entry point + wiring tra moduli core
│   ├── utils.js           # Funzioni pure (formatTime, escHtml, fmtDateShort, …)
│   ├── core/
│   │   ├── store.js       # Stato globale + setState() per patch tracciabili
│   │   ├── events.js      # Event bus (EventTarget)
│   │   ├── player.js      # Motore riproduzione locale + YT
│   │   ├── queue.js       # Logica coda e playlist (nessun import diretto di player.js)
│   │   ├── settings.js    # Preferenze utente persistenti (localStorage)
│   │   └── persist.js     # Salvataggio/ripristino sessione
│   ├── modules/
│   │   ├── history.js     # Cronologia di ascolto
│   │   ├── imported.js    # Importazione da modale
│   │   ├── localFiles.js  # Caricamento cartella, cover, durata, ingest condiviso (input + drag&drop)
│   │   ├── spotify.js     # oembed spotify
│   │   ├── youtube.js     # Ricerca YT e render risultati
│   │   ├── ytApi.js       # Helper condiviso: fetch YT con fallback multi-chiave + fetchDurations (videos.list, cache)
│   │   └── lyrics.js      # Lyrics sincronizzati (lrclib.net), overlay su player YT
│   └── ui/
│       ├── controls.js       # Player bar, icone SVG, updateUI
│       ├── expandedPlayer.js # Player espanso, gesture, resize YT
│       ├── queueUI.js        # Render coda e playlist salvate
│       ├── importModal.js    # Modale "+": file locali, link YouTube, CSV o titoli (una riga per elemento)
│       └── settingsModal.js  # Modale "⚙": impostazioni
```



### Import da Spotify
Nel modale "+" si possono incollare link Spotify di **brani, album e playlist** (anche `spotify:track:…`; i link brevi `spotify.link` vanno aperti e copiati per esteso). Spotify non offre API leggibili da una pagina statica, quindi `js/modules/spotify.js` legge la pagina embed pubblica (titolo e artisti, fino a 100 brani) tramite un proxy CORS (`PROXY`, di default `api.allorigins.win`; per usarne uno tuo cambia la costante: deve accettare `<PROXY><url codificato>` e restituire la pagina con intestazioni CORS). Ogni brano è poi cercato su YouTube (100 unità di quota a ricerca; l'esito resta in cache nel `localStorage`). I brani importati compaiono nel gruppo «Importati» della libreria (si perde al reload; per conservarli salva la coda come playlist).

### Cronologia ascolti (opzionale)
Disattivata di default (Impostazioni → "Registra cronologia ascolti"). Un brano conta dopo 30 s di posizione (o metà brano se più corto). I dati restano nel `localStorage` (una chiave per mese, `grugofy_hist_AAAA-MM`) e si esportano in `.txt` (TSV: data, ora, sorgente, id, artista, titolo, durata). Esporta e svuota ogni tanto: il `localStorage` ha circa 5 MB.

### Sicurezza e privacy
- Nessun account, cookie propri, analytics o backend: coda, playlist, impostazioni e ultima sessione stanno solo nel `localStorage` del browser (in chiaro). I file locali non lasciano mai il dispositivo.
- Servizi esterni contattati: YouTube Data API (`googleapis.com`: ricerche, id, chiave API), player YouTube incorporato (`youtube.com`, `ytimg.com`, `googlevideo.com`), `lrclib.net` (lyrics: artista e titolo, anche dei file locali; disattivabile nelle impostazioni), e solo se importi link Spotify `open.spotify.com` + il proxy `api.allorigins.win` (vede i link importati).
- Le librerie `jsmediatags` 3.9.5 e `jszip` 3.10.1 sono nella cartella `vendor/` (nessun CDN); licenze incluse.
- Le chiavi API in `config.js` sono pubbliche per natura: limitale per referrer HTTP **e** alla sola YouTube Data API v3 dalla Google Cloud Console, e imposta un avviso di consumo.
- Non impostare `Referrer-Policy: no-referrer`: l'embed YouTube richiede il referer.
- Idea futura: Content-Security-Policy via `<meta>` (da provare con l'embed YouTube reale): `default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; frame-src https://www.youtube.com; connect-src 'self' https://www.googleapis.com https://lrclib.net https://api.allorigins.win https://open.spotify.com; img-src 'self' data: blob: https://i.ytimg.com https://img.youtube.com; media-src blob:; style-src 'self' 'unsafe-inline'`.

### Limiti noti
- Righe CSV che puntano a file locali (`Titolo, NomeFile.mp3`) sono gestite solo nell'import di file `.txt` dalla libreria, non nella textarea (lì la libreria potrebbe non essere caricata).
- Dopo un reload della pagina il video YT riparte in pausa dal minuto salvato (l'autoplay senza gesto è bloccato dal browser).
- I brani locali in coda non vengono ripristinati dopo un reload (i `File` non sono persistibili).
- Il toggle "provider" oggi controlla solo la ricerca YouTube; riproduzione e import da link restano attivi.
