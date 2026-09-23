const SUPABASE_URL = 'https://xkcbmqaainqntzxggipp.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhrY2JtcWFhaW5xbnR6eGdnaXBwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODk1NDk1MjUsImV4cCI6MjEwNTEyNTUyNX0.hgLpkiAc6L9Wbo7Xl8HTei8npqkl4xCSh3vxH-bRqSo';
const SB_HEADERS = { 'apikey': SUPABASE_KEY, 'Content-Type': 'application/json' };

const CLIENT_ID = '797e33fd3b4346849489a8d6a88fa4ab'; // Hier deine Client-ID eintragen!
const REDIRECT_URI = window.location.origin + window.location.pathname;
const SCOPES = 'streaming user-read-email user-read-private playlist-read-private playlist-read-collaborative user-library-read';

const LEVELS = [
  { label: '1 Sekunde', ms: 1000, points: 10 },
  { label: '3 Sekunden', ms: 3000, points: 7 },
  { label: '5 Sekunden', ms: 5000, points: 5 },
  { label: '10 Sekunden (Letzte Stufe!)', ms: 10000, points: 3 }
];

let spotifyUserId = null;

let accessToken = null, player = null, deviceId = null;
let playlistTracks = [], currentTrack = null;

let playedTrackUris = new Set();          // Tracks aus vorigen Runden
let guessedTrackUrisInRound = new Set();  // In der AKTUELLEN Runde geratene Tracks

let currentLevelIndex = 0;
let gameMode = 'normal';
let currentSourceId = '';
let currentSourceTitle = '';

let dailyTracks = [];
let dailyIndex = 0;
let totalScore = 0;

let artistGuessedLevel = null;
let roundScored = false;

let isSnippetPlaying = false;
let snippetTimeout = null;
let snippetTimeoutStarted = false;

let streak = 0;
let pendingEntry = null; // {streak, score} → Leaderboard-Eintrag nach Verlust möglich

let lbTimeRange = 'all';
let lbSortMode = 'score';
let lastResult = null;

let dailyResults = [];

let leaderboardOrigin = null;
let dailyAlreadySaved = false;

// Normalisierung inklusive Sonderzeichen-Ersetzung
function normalizeStr(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/€/g, 'e')
    .replace(/\$/g, 's')
    .replace(/@/g, 'a')
    .replace(/&/g, 'und')
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/\(.*\)/g, '')
    .replace(/\[.*\]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim();
}

function getFormattedArtists(artists) {
  return artists.map(a => a.name).join(', ');
}

function getArtistBonus(levelIdx) {
  if (levelIdx === 0) return 5;
  if (levelIdx === 1) return 3;
  if (levelIdx === 2) return 2;
  if (levelIdx === 3) return 1;
  return 0;
}

function generateRandomString(len) {
  let t = '', p = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < len; i++) t += p.charAt(Math.floor(Math.random() * p.length));
  return t;
}

async function generateCodeChallenge(v) {
  const d = new TextEncoder().encode(v);
  const digest = await window.crypto.subtle.digest('SHA-256', d);
  return btoa(String.fromCharCode.apply(null, new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

document.getElementById('login-btn').onclick = async () => {
  const v = generateRandomString(128);
  const c = await generateCodeChallenge(v);
  localStorage.setItem('code_verifier', v);
  const p = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI, scope: SCOPES, code_challenge_method: 'S256', code_challenge: c });
  window.location.href = `https://accounts.spotify.com/authorize?${p.toString()}`;
};

const code = new URLSearchParams(window.location.search).get('code');
if (code) {
  fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: CLIENT_ID, code_verifier: localStorage.getItem('code_verifier') })
  }).then(r => r.json()).then(d => {
    if (d.access_token) {
      accessToken = d.access_token;
      window.history.replaceState({}, document.title, window.location.pathname);
      document.getElementById('login-section').style.display = 'none';
      document.getElementById('game-section').style.display = 'block';
      setupPlayer();
      loadSourceOptions();
            loadUserId();
    }
  });
}

document.getElementById('mode-normal-btn').onclick = () => setGameMode('normal');
document.getElementById('mode-daily-btn').onclick = () => setGameMode('daily');

function setGameMode(mode) {
  gameMode = mode;
  document.getElementById('mode-normal-btn').className = mode === 'normal' ? 'mode-btn active' : 'mode-btn';
  document.getElementById('mode-daily-btn').className = mode === 'daily' ? 'mode-btn active' : 'mode-btn';
}

function setupPlayer() {
  if (!window.Spotify || !accessToken) return;
  player = new Spotify.Player({ name: 'Song Guesser', getOAuthToken: cb => cb(accessToken) });
  
  player.addListener('ready', ({ device_id }) => { deviceId = device_id; });

  player.addListener('player_state_changed', state => {
    if (!state) return;
    if (isSnippetPlaying && !state.paused && !snippetTimeoutStarted) {
      snippetTimeoutStarted = true;
      const duration = LEVELS[currentLevelIndex].ms;
      snippetTimeout = setTimeout(() => {
        stopAudio(false);
      }, duration);
    }
  });

  player.connect();
}
window.onSpotifyWebPlaybackSDKReady = () => { if (accessToken) setupPlayer(); };

async function loadSourceOptions() {
  const select = document.getElementById('source-select');
  select.innerHTML = '<option value="">-- Quelle wählen --</option>';
  select.innerHTML += '<option value="LIKED">❤️ Meine "Gefällt mir" Songs</option>';

  try {
    const res = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', { headers: { 'Authorization': `Bearer ${accessToken}` } });
    const data = await res.json();
    if (data.items) {
      data.items.forEach(pl => { select.innerHTML += `<option value="${pl.id}">${pl.name}</option>`; });
    }
  } catch (e) {
    console.error(e);
  }
}

document.getElementById('confirm-start-btn').onclick = async () => {
  const select = document.getElementById('source-select');
  const inputId = extractPlaylistId(document.getElementById('playlist-id').value);
  let sourceId = '';
  let title = '';
  let url = '';

  if (inputId) {
    sourceId = inputId;
    title = `Playlist (${inputId})`;
        url = `https://api.spotify.com/v1/playlists/${inputId}/items?limit=50&market=from_token`;
  } else if (select.value) {
    sourceId = select.value;
    title = select.options[select.selectedIndex].text;
        url = sourceId === 'LIKED' 
      ? 'https://api.spotify.com/v1/me/tracks?limit=50&market=from_token' 
      : `https://api.spotify.com/v1/playlists/${sourceId}/items?limit=50&market=from_token`;
  } else {
    return alert('Bitte wähle eine Quelle aus oder gib eine Playlist ID ein!');
  }

  currentSourceId = sourceId;
  currentSourceTitle = title;

    if (gameMode === 'daily') {
    const played = await checkDailyPlayed(sourceId);
    if (played) {
      alert('Du hast den heutigen Daily für diese Playlist schon gespielt. Komm morgen wieder!');
      return;
    }
  }

  loadSourceTracks(url, title, sourceId);
};

document.getElementById('view-leaderboard-btn').onclick = () => {
  const src = getSelectedSource();
  if (!src) return alert('Bitte wähle eine Quelle aus oder gib eine Playlist ID ein!');

  currentSourceId = src.id;
  currentSourceTitle = src.title;

  document.getElementById('setup-area').style.display = 'none';
  document.getElementById('leaderboard-area').style.display = 'block';
  document.getElementById('leaderboard-playlist-name').innerText =
    `${currentSourceTitle} – ${gameMode === 'daily' ? 'Daily' : 'Endlos'}`;
    document.getElementById('save-score-section').style.display = 'none';
  document.getElementById('continue-btn').style.display = 'none';
  leaderboardOrigin = null;
  document.getElementById('leaderboard-back-btn').style.display = 'none';
  lastResult = null;
  document.getElementById('share-score-btn').style.display = 'none';
  resetLeaderboardFilters();
  renderLeaderboard();
};

async function startDailyPlay(sourceId) {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/start-daily`, {
      method: 'POST',
      headers: SB_HEADERS,
      body: JSON.stringify({ token: accessToken, sourceId })
    });
    if (res.status === 409) {
      alert('Du hast den heutigen Daily für diese Playlist schon gespielt. Komm morgen wieder!');
      return false;
    }
    if (!res.ok) {
      alert('Daily konnte nicht gestartet werden.');
      return false;
    }
    return true;
  } catch (e) {
    console.error(e);
    alert('Daily konnte nicht gestartet werden.');
    return false;
  }
}

async function checkDailyPlayed(sourceId) {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/check-daily`, {
      method: 'POST',
      headers: SB_HEADERS,
      body: JSON.stringify({ token: accessToken, sourceId })
    });
    if (!res.ok) return false; // im Zweifel spielen lassen
    const data = await res.json();
    return data.played === true;
  } catch (e) {
    console.error(e);
    return false;
  }
}

async function loadSourceTracks(initialUrl, title, sourceId) {
  document.getElementById('game-section').style.display = 'none';
  document.getElementById('loader').style.display = 'block';

  let tracks = [];
  let nextUrl = initialUrl;
  while (nextUrl) {
    try {
      const res = await fetch(nextUrl, { headers: { 'Authorization': `Bearer ${accessToken}` } });
      const data = await res.json();
      if (data.items) {
        tracks = tracks.concat(data.items.map(i => i.track || i.item));
      }
      nextUrl = data.next;
    } catch (err) {
      break;
    }
  }

    const uniqueMap = new Map();
  tracks.forEach(t => {
    if (t && t.uri && t.name && Array.isArray(t.artists) && t.is_local !== true && t.is_playable !== false) {
      uniqueMap.set(t.uri, t);
    }
  });

  playlistTracks = Array.from(uniqueMap.values());
  playedTrackUris.clear();

  document.getElementById('loader').style.display = 'none';
  document.getElementById('game-section').style.display = 'block';

  if (playlistTracks.length === 0) return alert('Keine abspielbaren Songs in dieser Quelle gefunden!');

  document.getElementById('playlist-title').innerText = title;
  document.getElementById('setup-area').style.display = 'none';
  document.getElementById('quiz-area').style.display = 'block';
  document.getElementById('daily-summary').style.display = 'none';
  document.getElementById('leaderboard-area').style.display = 'none';

    totalScore = 0;
  streak = 0;
  pendingEntry = null;
  updateScoreUI();
  updateStreakUI();

  if (gameMode === 'daily') {
    document.getElementById('score-badge').style.display = 'inline-block';
    setupDailyTracks(sourceId);
  } else {
    document.getElementById('daily-progress').style.display = 'none';document.getElementById('score-badge').style.display = 'inline-block';
    pickRandomTrack();
  }
}

function setupDailyTracks(sourceId) {
  const todayStr = new Date().toISOString().split('T')[0];
  let seedStr = todayStr + sourceId;
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) seed += seedStr.charCodeAt(i);

  let indices = [];
  let currentSeed = seed;
  const maxSongs = Math.min(5, playlistTracks.length);

  while (indices.length < maxSongs) {
    currentSeed = (currentSeed * 9301 + 49297) % 233280;
    let idx = Math.floor((currentSeed / 233280) * playlistTracks.length);
    if (!indices.includes(idx)) indices.push(idx);
  }
  
    dailyTracks = indices.map(i => playlistTracks[i]);
  dailyIndex = 0;
  dailyResults = [];
  dailyAlreadySaved = false;

  document.getElementById('daily-progress').style.display = 'inline-block';
  loadDailyTrack();
}

function loadDailyTrack() {
  document.getElementById('daily-progress').innerText = `Song ${dailyIndex + 1}/${dailyTracks.length}`;
  currentTrack = dailyTracks[dailyIndex];
  playedTrackUris.add(currentTrack.uri);
  resetRoundUI();
}

document.getElementById('change-playlist-btn').onclick = () => {
  stopAudio(true);
  document.getElementById('quiz-area').style.display = 'none';
  document.getElementById('daily-summary').style.display = 'none';
  document.getElementById('leaderboard-area').style.display = 'none';
  document.getElementById('setup-area').style.display = 'block';
};

function stopAudio(forcePauseApi = false) {
  isSnippetPlaying = false;
  snippetTimeoutStarted = false;
  if (snippetTimeout) clearTimeout(snippetTimeout);
  if (player) player.pause();

  if (forcePauseApi && deviceId) {
    fetch(`https://api.spotify.com/v1/me/player/pause?device_id=${deviceId}`, {
      method: 'PUT',
      headers: { 'Authorization': `Bearer ${accessToken}` }
    }).catch(() => {});
  }

  updatePlayButtonUI();
}

function pickRandomTrack() {
  stopAudio(true);
  const unplayed = playlistTracks.filter(t => !playedTrackUris.has(t.uri));
  
  if (unplayed.length === 0) {
    alert("Du hast alle Songs aus dieser Auswahl durchgespielt! Die Liste wird zurückgesetzt.");
    playedTrackUris.clear();
    currentTrack = playlistTracks[Math.floor(Math.random() * playlistTracks.length)];
  } else {
    currentTrack = unplayed[Math.floor(Math.random() * unplayed.length)];
  }

  playedTrackUris.add(currentTrack.uri);
  resetRoundUI();
}

function resetRoundUI() {
  stopAudio(true);
  currentLevelIndex = 0;
  artistGuessedLevel = null;
  roundScored = false;
  guessedTrackUrisInRound.clear(); // Für jede neue Runde zurücksetzen

  updatePlayButtonUI();
  setFeedback('Rate den Song!', '', '');

  document.getElementById('album-cover').style.display = 'none';
  
  const inputContainer = document.getElementById('input-container');
  inputContainer.style.display = 'block';
  
  const guessInput = document.getElementById('guess-input');
  guessInput.value = '';
  guessInput.disabled = false;
  
  document.querySelector('.action-row').style.display = 'flex';
  document.getElementById('main-play-btn').style.display = 'block';
  document.getElementById('next-btn').style.display = 'none';
  document.getElementById('suggestions').innerHTML = '';

  updateSubmitButtonState();
}

function updatePlayButtonUI() {
  const lvl = LEVELS[currentLevelIndex];
  const btn = document.getElementById('main-play-btn');
  const badge = document.getElementById('level-badge');

  if (isSnippetPlaying) {
    btn.innerText = `⏸ Pause`;
    btn.classList.add('playing');
  } else {
    btn.innerText = `▶ ${lvl.label} anhören`;
    btn.classList.remove('playing');
  }

  if (currentLevelIndex === LEVELS.length - 1) {
    badge.innerText = '⚠️ Letzte Stufe (10s)';
    badge.style.background = 'rgba(229, 57, 53, 0.2)';
    badge.style.color = '#ef5350';
  } else {
    badge.innerText = `Stufe ${currentLevelIndex + 1} von 4`;
    badge.style.background = '#242424';
    badge.style.color = '#b3b3b3';
  }
}

function updateScoreUI() {
  document.getElementById('score-badge').innerText = `Punkte: ${totalScore}`;
}

function updateStreakUI() {
  const el = document.getElementById('streak-display');
  if (gameMode !== 'normal' || streak < 1) {
    el.style.display = 'none';
    return;
  }
  const count = streak < 3 ? 1 : streak < 5 ? 2 : streak < 10 ? 3 : streak < 15 ? 4 : 5;
  const size = 20 + Math.min(streak, 20) * 1.2;
  const hue = Math.min(55, 20 + streak * 3.5); // orange → gelb
  const glow = `hsl(${hue} 100% 55%)`;

  const flames = document.getElementById('streak-flames');
  flames.innerText = '🔥'.repeat(count);
  flames.style.fontSize = `${size}px`;
  flames.style.filter = `drop-shadow(0 0 ${4 + Math.min(streak, 20)}px ${glow})`;
  flames.style.animationDuration = `${Math.max(0.35, 1.2 - streak * 0.06)}s`;

  const cnt = document.getElementById('streak-count');
  cnt.innerText = `Streak: ${streak}`;
  cnt.style.color = glow;

  el.style.display = 'flex';
}

async function loadUserId() {
  try {
    const r = await fetch('https://api.spotify.com/v1/me', { headers: { 'Authorization': `Bearer ${accessToken}` } });
    spotifyUserId = (await r.json()).id;
  } catch (e) { console.error(e); }
}

function lbSourceId() {
  return currentSourceId === 'LIKED' ? `LIKED_${spotifyUserId}` : currentSourceId;
}

function extractPlaylistId(input) {
  const m = input.match(/playlist[\/:]([A-Za-z0-9]+)/);
  return m ? m[1] : input.trim();
}

function getSelectedSource() {
  const select = document.getElementById('source-select');
  const inputId = extractPlaylistId(document.getElementById('playlist-id').value);

  if (inputId) return { id: inputId, title: `Playlist (${inputId})` };
  if (select.value) return { id: select.value, title: select.options[select.selectedIndex].text };
  return null;
}

async function fetchLeaderboard() {
  const mode = gameMode === 'daily' ? 'daily' : 'endless';
  const orderCol = (mode === 'endless' && lbSortMode === 'streak') ? 'streak' : 'score';

  let url = `${SUPABASE_URL}/rest/v1/leaderboard?select=name,score,streak,created_at`
    + `&source_id=eq.${encodeURIComponent(lbSourceId())}&mode=eq.${mode}`;

  if (lbTimeRange !== 'all') {
    const days = lbTimeRange === 'week' ? 7 : 30;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    url += `&created_at=gte.${since}`;
  }

  url += `&order=${orderCol}.desc,created_at.asc&limit=10`;

  const res = await fetch(url, { headers: SB_HEADERS });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

function resetLeaderboardFilters() {
  lbTimeRange = 'all';
  lbSortMode = 'score';
  document.querySelectorAll('#lb-time-filter .lb-filter-btn').forEach((b, i) => b.classList.toggle('active', i === 0));
  document.querySelectorAll('#lb-sort-filter .lb-filter-btn').forEach((b, i) => b.classList.toggle('active', i === 0));
  document.getElementById('lb-sort-filter').style.display = gameMode === 'normal' ? 'flex' : 'none';
}

document.getElementById('lb-time-filter').addEventListener('click', (e) => {
  const btn = e.target.closest('.lb-filter-btn');
  if (!btn) return;
  lbTimeRange = btn.dataset.range;
  document.querySelectorAll('#lb-time-filter .lb-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderLeaderboard();
});

document.getElementById('lb-sort-filter').addEventListener('click', (e) => {
  const btn = e.target.closest('.lb-filter-btn');
  if (!btn) return;
  lbSortMode = btn.dataset.sort;
  document.querySelectorAll('#lb-sort-filter .lb-filter-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderLeaderboard();
});

document.getElementById('share-score-btn').onclick = async () => {
  if (!lastResult) return;
  const text = lastResult.mode === 'daily'
    ? `Ich hab beim Song Guesser Daily "${currentSourceTitle}" ${lastResult.score}/75 Punkte geholt 🎵 Schaffst du mehr?\n${window.location.href}`
    : `Song Guesser: 🔥 ${lastResult.streak}er Streak und ${lastResult.score} Punkte bei "${currentSourceTitle}"! Kannst du das toppen?\n${window.location.href}`;

  const btn = document.getElementById('share-score-btn');
  try {
    await navigator.clipboard.writeText(text);
  } catch (e) {
    alert(text);
    return;
  }
  const original = btn.innerHTML;
  btn.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
  btn.classList.add('copied');
  setTimeout(() => { btn.innerHTML = original; btn.classList.remove('copied'); }, 1500);
};

async function insertScore(entry) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/submit-score`, {
    method: 'POST',
    headers: SB_HEADERS,
    body: JSON.stringify({
      token: accessToken,
      sourceId: entry.source_id,
      mode: entry.mode,
      name: entry.name,
      score: entry.score,
      streak: entry.streak
    })
  });
  if (!res.ok) throw new Error(await res.text());
}

function showEndlessLeaderboard() {
  stopAudio(true);
  document.getElementById('quiz-area').style.display = 'none';
  document.getElementById('leaderboard-area').style.display = 'block';
  document.getElementById('leaderboard-playlist-name').innerText =
    `${currentSourceTitle} – Endlos (Streak ${pendingEntry.streak} · ${pendingEntry.score} Pkt.)`;
    document.getElementById('save-score-section').style.display = 'block';
  document.getElementById('continue-btn').style.display = 'block';
  leaderboardOrigin = null;
  document.getElementById('leaderboard-back-btn').style.display = 'none';
  lastResult = { mode: 'endless', score: pendingEntry.score, streak: pendingEntry.streak };
  document.getElementById('share-score-btn').style.display = 'block';
  resetLeaderboardFilters();
  renderLeaderboard();
}

document.getElementById('leaderboard-back-btn').onclick = () => {
  if (leaderboardOrigin === 'daily') {
    document.getElementById('leaderboard-area').style.display = 'none';
    document.getElementById('daily-summary').style.display = 'block';
  }
};

async function playSnippet(fullPlay = false) {
  if (!currentTrack || !deviceId) return;
  if (snippetTimeout) clearTimeout(snippetTimeout);

  if (!fullPlay) {
    isSnippetPlaying = true;
    snippetTimeoutStarted = false;
    updatePlayButtonUI();
  } else {
    isSnippetPlaying = false;
    snippetTimeoutStarted = false;
  }

  const startMs = (currentTrack.duration_ms && currentTrack.duration_ms > 45000) ? 30000 : 0;

  await fetch(`https://api.spotify.com/v1/me/player/play?device_id=${deviceId}`, {
    method: 'PUT',
    body: JSON.stringify({ uris: [currentTrack.uri], position_ms: startMs }),
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${accessToken}` }
  });
}

document.getElementById('main-play-btn').onclick = () => {
  if (isSnippetPlaying) {
    stopAudio(true);
  } else {
    playSnippet(false);
  }
};

const guessInput = document.getElementById('guess-input');
const suggBox = document.getElementById('suggestions');
const submitBtn = document.getElementById('submit-guess-btn');

// Prüft, ob der im Textfeld eingegebene Wert einem validen, UNGESTRICHENEN Song entspricht
function findValidTrackForInput(inputStr) {
  const norm = normalizeStr(inputStr);
  if (!norm) return null;

  return playlistTracks.find(t => {
    // Falls Song in dieser Runde bereits geraten wurde -> Ungültig!
    if (guessedTrackUrisInRound.has(t.uri)) return false;

    const fullStr = `${t.name} - ${getFormattedArtists(t.artists)}`;
    const fullNorm = normalizeStr(fullStr);
    const titleNorm = normalizeStr(t.name);

    return norm === fullNorm || norm === titleNorm;
  });
}

// Button-Zustand dynamisch aktualisieren
function updateSubmitButtonState() {
  const val = guessInput.value.trim();
  const validTrack = findValidTrackForInput(val);

  if (validTrack) {
    submitBtn.disabled = false;
    submitBtn.classList.remove('btn-disabled');
  } else {
    submitBtn.disabled = true;
    submitBtn.classList.add('btn-disabled');
  }
}

// Enter-Taste zum Bestätigen (nur wenn Button aktiv ist)
window.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const quizArea = document.getElementById('quiz-area');
    const nextBtn = document.getElementById('next-btn');
    
    if (quizArea && quizArea.style.display !== 'none' && nextBtn.style.display === 'none') {
      if (!submitBtn.disabled) {
        checkAnswer();
      }
    }
  }
});

// Autocomplete Suche
guessInput.oninput = () => {
  const rawVal = guessInput.value.trim();
  const valNorm = normalizeStr(rawVal);
  suggBox.innerHTML = '';
  
  updateSubmitButtonState();

  if (valNorm.length < 2) return;

  const matches = playlistTracks.filter(t => {
    // In dieser Runde bereits geratene Songs ausfiltern!
    if (guessedTrackUrisInRound.has(t.uri)) return false;

    // In früheren Runden gespielte Songs (außer dem jetzigen) ausfiltern
    if (playedTrackUris.has(t.uri) && t.uri !== currentTrack.uri) return false;

    const tNorm = normalizeStr(t.name);
    const aNorms = t.artists.map(a => normalizeStr(a.name));
    const fullNorm = `${tNorm} ${aNorms.join(' ')}`;

    return tNorm.includes(valNorm) || aNorms.some(a => a.includes(valNorm)) || fullNorm.includes(valNorm);
  });

  matches.forEach(m => {
    const div = document.createElement('div');
    div.className = 'suggestion-item';
    const artistStr = getFormattedArtists(m.artists);
    div.innerText = `${m.name} - ${artistStr}`;
    div.onclick = () => {
      guessInput.value = `${m.name} - ${artistStr}`;
      suggBox.innerHTML = '';
      updateSubmitButtonState();
    };
    suggBox.appendChild(div);
  });
};

function setFeedback(statusText, detailsText, colorClass, doShake = false) {
  const statusEl = document.getElementById('feedback-status');
  const detailsEl = document.getElementById('feedback-details');
  const feedbackContainer = document.getElementById('feedback');

  statusEl.innerText = statusText;
  statusEl.className = `feedback-status ${colorClass}`;
  detailsEl.innerText = detailsText;

  if (doShake) {
    feedbackContainer.classList.remove('shake-anim');
    void feedbackContainer.offsetWidth;
    feedbackContainer.classList.add('shake-anim');
  }
}

function checkAnswer() {
  const userGuessRaw = guessInput.value.trim();
  const matchedTrack = findValidTrackForInput(userGuessRaw);

  // Abbruch, falls nicht aus der Auswahlliste gewählt
  if (!matchedTrack) {
    updateSubmitButtonState();
    return;
  }

  // Geratenen Song für die Runde blockieren
  guessedTrackUrisInRound.add(matchedTrack.uri);

  const cleanUser = normalizeStr(userGuessRaw);
  const cleanTrack = normalizeStr(currentTrack.name);
  const cleanArtists = currentTrack.artists.map(a => normalizeStr(a.name));

  const isArtistMatch = cleanArtists.some(cleanArtist => {
    return cleanArtist === cleanUser || 
           (cleanUser.length >= 3 && cleanArtist.includes(cleanUser)) ||
           (cleanArtist.length >= 3 && cleanUser.includes(cleanArtist));
  });

  let isTitleMatch = (matchedTrack.uri === currentTrack.uri);

  const artistStr = getFormattedArtists(currentTrack.artists);

  if (isArtistMatch && artistGuessedLevel === null) {
    artistGuessedLevel = currentLevelIndex;
  }

      if (isTitleMatch) {
    let earnedPoints = 0;

    if (!roundScored) {
      roundScored = true;
      const basePoints = LEVELS[currentLevelIndex].points;
      const effectiveArtistLevel = (artistGuessedLevel !== null) ? artistGuessedLevel : currentLevelIndex;
      const bonus = getArtistBonus(effectiveArtistLevel);

      earnedPoints = basePoints + bonus;
      totalScore += earnedPoints;
      updateScoreUI();

      if (gameMode === 'normal') {
        streak++;
        updateStreakUI();
      }
      if (gameMode === 'daily') {
        dailyResults.push({ track: currentTrack, points: earnedPoints });
      }
    }

    setFeedback(`🎉 Richtig! (+${earnedPoints} Pkt.)`, `"${currentTrack.name}" – ${artistStr}`, 'correct-anim', false);
    revealSong(true);
  } else if (isArtistMatch) {
    setFeedback('📙 Interpret richtig!', 'Welcher Song ist es?', 'artist-anim', true);
    advanceLevelOrLose();
  } else {
    setFeedback('❌ Falsch!', '', 'wrong-anim', true);
    advanceLevelOrLose();
  }

  suggBox.innerHTML = '';
  updateSubmitButtonState(); // Deaktiviert den Button sofort wieder für den geratenen Song!
}

function advanceLevelOrLose() {
  if (currentLevelIndex < LEVELS.length - 1) {
    currentLevelIndex++;
    updatePlayButtonUI();
  } else {
    revealSong(false);
  }
}

function revealSong(won = false) {
  stopAudio(false);
  
  document.getElementById('input-container').style.display = 'none';
  suggBox.innerHTML = '';

  const img = document.getElementById('album-cover');
  if (currentTrack.album && currentTrack.album.images.length) {
    img.src = currentTrack.album.images[0].url;
    img.style.display = 'block';
  }

  const artistStr = getFormattedArtists(currentTrack.artists);

    if (!won && !roundScored) {
    roundScored = true;
    let earnedPoints = 0;
    let lostStreak = 0;

    if (gameMode === 'normal') {
      lostStreak = streak;
      pendingEntry = streak >= 2 ? { streak, score: totalScore } : null;
      streak = 0;
      totalScore = 0;
      updateScoreUI();
      updateStreakUI();
    }

    if (gameMode === 'daily' && artistGuessedLevel !== null) {
      earnedPoints = getArtistBonus(artistGuessedLevel);
      totalScore += earnedPoints;
      updateScoreUI();
      dailyResults.push({ track: currentTrack, points: earnedPoints });
      setFeedback(`❌ Nicht erraten (+${earnedPoints} Pkt. für Interpret)!`, `"${currentTrack.name}" – ${artistStr}`, 'wrong-anim', true);
    } else {
      if (gameMode === 'daily') dailyResults.push({ track: currentTrack, points: 0 });
      const lostTxt = lostStreak > 0 ? ` Streak ${lostStreak} vorbei` : '';
      setFeedback(`❌ Nicht erraten!${lostTxt}`, `"${currentTrack.name}" – ${artistStr}`, 'wrong-anim', true);
    }
  }

  playSnippet(true);

  document.querySelector('.action-row').style.display = 'none';
  document.getElementById('main-play-btn').style.display = 'none';
  const nextBtn = document.getElementById('next-btn');
  nextBtn.innerText = pendingEntry ? '🏆 Zum Leaderboard ➔' : 'Nächster Song ➔';
  nextBtn.style.display = 'block';
}

submitBtn.onclick = checkAnswer;
document.getElementById('next-level-btn').onclick = () => advanceLevelOrLose();
document.getElementById('give-up-btn').onclick = () => revealSong(false);

document.getElementById('next-btn').onclick = async () => {
  if (gameMode === 'daily') {
    dailyIndex++;
    if (dailyIndex < dailyTracks.length) {
      loadDailyTrack();
    } else {
      stopAudio(true);
      document.getElementById('quiz-area').style.display = 'none';
      document.getElementById('daily-summary').style.display = 'block';
      document.getElementById('final-score-text').innerText = `${totalScore} von 75 Punkten`;
      renderDailyOverview();
      await startDailyPlay(currentSourceId); // sperrt erst jetzt, nach allen 5 Songs
    }
  } else {
    if (pendingEntry) showEndlessLeaderboard();
    else pickRandomTrack();
  }
};

// Leaderboard Navigation
document.getElementById('to-leaderboard-btn').onclick = () => {
  document.getElementById('daily-summary').style.display = 'none';
  document.getElementById('leaderboard-area').style.display = 'block';
  document.getElementById('leaderboard-playlist-name').innerText = currentSourceTitle;
  document.getElementById('save-score-section').style.display = dailyAlreadySaved ? 'none' : 'block';
  document.getElementById('continue-btn').style.display = 'none';
  leaderboardOrigin = 'daily';
  document.getElementById('leaderboard-back-btn').style.display = 'flex';
  lastResult = { mode: 'daily', score: totalScore };
  document.getElementById('share-score-btn').style.display = 'block';
  resetLeaderboardFilters();
  renderLeaderboard();
};

document.getElementById('save-score-btn').onclick = async () => {
  const btn = document.getElementById('save-score-btn');
  const name = document.getElementById('player-name-input').value.trim() || 'Anonym';
  const isEndless = gameMode === 'normal';

  const entry = {
    source_id: currentSourceId,
    mode: isEndless ? 'endless' : 'daily',
    name,
    score: isEndless ? pendingEntry.score : totalScore,
    streak: isEndless ? pendingEntry.streak : null
  };

  btn.disabled = true;
  try {
    await insertScore(entry);
    document.getElementById('save-score-section').style.display = 'none';
        if (gameMode === 'daily') dailyAlreadySaved = true;
  } catch (e) {
    console.error(e);
    alert('Speichern fehlgeschlagen.');
  }
  btn.disabled = false;
  renderLeaderboard();
};

document.getElementById('continue-btn').onclick = () => {
  pendingEntry = null;
  document.getElementById('leaderboard-area').style.display = 'none';
  document.getElementById('quiz-area').style.display = 'block';
  pickRandomTrack();
};

document.getElementById('back-from-leaderboard-btn').onclick = () => {
  pendingEntry = null;
  document.getElementById('leaderboard-area').style.display = 'none';
  document.getElementById('setup-area').style.display = 'block';
};

function renderDailyOverview() {
  const el = document.getElementById('daily-overview');
  el.innerHTML = '';

  dailyResults.forEach(r => {
    const cover = r.track.album && r.track.album.images.length
      ? r.track.album.images[r.track.album.images.length > 2 ? 2 : 0].url
      : '';
    const item = document.createElement('div');
    item.className = 'daily-overview-item';
    item.innerHTML = `
      ${cover ? `<img src="${cover}" alt="">` : ''}
      <span class="daily-overview-name"></span>
      <span class="daily-overview-pts ${r.points === 0 ? 'zero' : ''}">${r.points > 0 ? '+' : ''}${r.points} Pkt.</span>
    `;
    item.querySelector('.daily-overview-name').textContent = r.track.name;
    el.appendChild(item);
  });
}



async function renderLeaderboard() {
  const listEl = document.getElementById('leaderboard-list');

  let scores = [];
  try {
    scores = await fetchLeaderboard();
  } catch (e) {
    console.error(e);
    listEl.innerHTML = '<div style="padding: 15px; color: #ef5350;">Leaderboard konnte nicht geladen werden.</div>';
    return;
  }

  listEl.innerHTML = '';
  if (scores.length === 0) {
    listEl.innerHTML = '<div style="padding: 15px; color: #888;">Noch keine Einträge vorhanden.</div>';
    return;
  }

  scores.forEach((entry, idx) => {
    const date = new Date(entry.created_at).toLocaleDateString('de-DE');
    const row = document.createElement('div');
    row.className = 'lb-row';
    row.innerHTML = `
      <span class="lb-rank">#${idx + 1}</span>
      <span class="lb-name"><span class="lb-n"></span> <small style="color:#666; font-size:10px;">(${date})</small></span>
      <span class="lb-score">${entry.streak ? `🔥${entry.streak} · ` : ''}${entry.score} Pkt.</span>
    `;
    row.querySelector('.lb-n').textContent = entry.name;
    listEl.appendChild(row);
  });
}

document.getElementById('back-from-leaderboard-btn').onclick = () => {
  document.getElementById('leaderboard-area').style.display = 'none';
  document.getElementById('setup-area').style.display = 'block';
};