# Grugofy

Player musicale mobile-first per browser, senza backend. Riproduce file locali (audio/video) e video YouTube direttamente dal browser.

## Funzionalità

- **Libreria** — file locali (audio/video) tutti nel gruppo «📁 File Locali» (le cartelle vere hanno il loro gruppo, riusato se riaggiunto); brani importati da link nel gruppo «📥 Importati»; risultati di ricerca YouTube in cima. Cover estratta da tag ID3 o frame video
- **YouTube** — ricerca e riproduzione tramite YouTube IFrame API (solo video, senza controlli né suggerimenti nativi); durate da `videos.list`; sottotitoli spenti, accesi in automatico quando i lyrics non si trovano
- **Import** — modale «+»: file/cartelle, link YouTube (video, playlist, lista anonima `watch_videos`), link Spotify (brano, album, playlist), righe CSV `titolo, id, durata`, titoli da cercare; i brani vanno nella libreria
- **Coda** — aggiungi con «+» o swipe (destra = in cima, sinistra = in fondo); riordino drag & drop; conteggio e durata totale; link condivisibile come lista anonima YouTube (max 50)
- **Playlist** — salva coda o cronologia di sessione come playlist locale (`localStorage`); carica in fondo o in cima; importa/esporta come .txt/.zip
- **Player espanso** — riquadro video/copertina ridimensionabile (stessa maniglia per YT e locali); tap = play/pausa, doppio tap ±10/−5 s, tocco prolungato = velocità accelerata, swipe verticale chiude, orizzontale cambia brano; chip velocità 0.7×–2× a passi di 0.1× (pressione lunga = 1×); LINK del brano (condivisione di sistema su telefono, appunti su PC)
- **Lyrics e suggeriti** — lyrics sincronizzati da lrclib.net (pulizia titoli, valutazione dei risultati, cache locale); suggeriti sotto il riquadro: «stesso canale» e «simili» (anche per i file locali: ricerca col nome del file ripulito; l'id YouTube nel nome, es. `Titolo [id]`, abilita anche «stesso canale»); entrambi disattivabili. Lyrics fino a due righe
- **MediaSession** — controlli di sistema (notifica, cuffie, auto): play/pausa, precedente, successivo, scrub. Silent anchor generato a runtime (WAV 10 s a livello bassissimo), tenuto acceso in pausa per 10 min così la notifica non sparisce; la posizione si comunica al sistema solo quando cambia davvero
- **Shuffle / Loop** — shuffle a tre stati (grigio spento, verde e rosso attivo): ogni tocco rimescola libreria e coda; tornando a spento la coda riprende l'ordine precedente. Loop del brano
- **Cronologia ascolti** (opzionale) — registro di data, ora e brano, esportabile in `.txt`
- **Persistenza sessione** — coda, brano corrente e posizione salvati in `localStorage`; al reload il brano YT riprende in pausa dal minuto salvato

## Struttura

```
Grugofy-main/
├── index.html
├── style.css
├── manifest.json
├── service-worker.js          # Cache dell'app shell (rete prima per il codice)
├── icons/                     # Icone PWA (manifest) e favicon
├── vendor/                    # Librerie in locale (nessun CDN) + licenze
│   ├── jsmediatags.min.js     # Lettura tag ID3/cover dei file locali
│   └── jszip.min.js           # Export playlist in .zip
└── js/
    ├── config.js              # Chiavi API YouTube (array, con fallback automatico)
    ├── main.js                # Entry point + wiring tra moduli
    ├── utils.js               # Funzioni pure e helper (formatTime, escHtml, showToast, shareOrCopy…)
    ├── core/
    │   ├── store.js           # Stato globale (coda, brano corrente, importati, shuffle…)
    │   ├── events.js          # Event bus (EventTarget)
    │   ├── settings.js        # Preferenze persistenti (localStorage)
    │   ├── persist.js         # Salvataggio/ripristino sessione
    │   ├── player.js          # Motore riproduzione locale + YouTube, MediaSession, velocità, sottotitoli
    │   └── queue.js           # Coda, playlist, import da righe di testo, Spotify → YouTube, shuffle/ripristino ordine
    ├── modules/
    │   ├── localFiles.js      # Ingest file/cartelle, gruppi libreria, cover, tag, durata, riga brano
    │   ├── imported.js        # Gruppo «Importati» della libreria
    │   ├── youtube.js         # Ricerca YouTube e render risultati
    │   ├── ytApi.js           # fetch YT con fallback multi-chiave, quota, fetchDurations (cache)
    │   ├── spotify.js         # Lettura brani da link Spotify (proxy CORS)
    │   ├── lyrics.js          # Lyrics sincronizzati (lrclib.net) + sottotitoli di riserva
    │   ├── suggestions.js     # Suggeriti sotto il video (stesso canale / simili)
    │   └── history.js         # Cronologia ascolti ed export .txt
    └── ui/
        ├── controls.js        # Barra del player, icone SVG, updateUI, shuffle
        ├── expandedPlayer.js  # Player espanso: gesti, ridimensionamento, velocità, LINK
        ├── queueUI.js         # Coda e playlist salvate
        ├── importModal.js     # Modale «+»
        └── settingsModal.js   # Modale «⚙»: impostazioni e guida rapida
```

### Parametri di diagnostica (URL)
- `?debug` — mostra un avviso per ogni comando ricevuto (auto, cuffie, notifica) e per ogni passaggio automatico al brano successivo; utile per capire chi sta saltando i brani.
- `?noanchor` — non avvia l'ancora audio silenziosa. `?nomedia` — disattiva la MediaSession. Si possono combinare (`?debug&noanchor`).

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
