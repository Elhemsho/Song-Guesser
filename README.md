# 🎵 Song Guesser – Errate Songs aus deinen Spotify-Playlists

![Song Guesser im Spiel](docs/screenshot.png)

Ein Musik-Quiz im Browser: Verbinde dein Spotify-Konto, wähle eine Playlist und errate, welcher Song gerade läuft.

## Features

- 🎧 **Eigene Playlists** – per Link oder ID laden, auch Lieblingssongs
- 📅 **Daily-Modus** – jeden Tag 5 Songs
- ♾️ **Endlos-Modus** mit Streak-Anzeige 🔥
- 🏆 **Bestenliste** über Supabase

## Technik

| Bereich | Umsetzung |
|---|---|
| Frontend | HTML, CSS, Vanilla JavaScript |
| Musik | Spotify Web API + Web Playback SDK |
| Login | OAuth 2.0 mit **PKCE** – kein Client Secret im Code nötig |
| Backend | Supabase (Bestenliste) |

## Hinweis

Zum Abspielen wird **Spotify Premium** benötigt (Vorgabe des Spotify Web Playback SDK). Solange die App im Spotify-Entwicklermodus läuft, können nur freigeschaltete Accounts spielen.

## Lokal starten

1. Eigene App im [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) anlegen und die lokale Adresse als Redirect-URI eintragen
2. `CLIENT_ID` in `app.js` eintragen
3. `index.html` über einen lokalen Server öffnen (z. B. VS Code Live Server)

---

© 2026 Henrik Seebach
