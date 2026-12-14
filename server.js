/**
 * Calendari di Serie A — piccolo server Node.js (senza dipendenze).
 *
 * Un solo server, 5 squadre: Inter, Roma, Milan, Juventus e Napoli.
 * Ogni squadra ha la sua pagina e il suo link:
 *   /inter  /roma  /milan  /juventus  /napoli
 * e la pagina iniziale (/) che le elenca tutte.
 *
 * A ogni apertura il server controlla la fonte sportiva (ESPN, con
 * conferma TheSportsDB per la prossima partita) e aggiorna partite,
 * risultati e classifica. Se la fonte non risponde, mostra i dati
 * salvati in data-<squadra>.json (12 dicembre 2026) con la data
 * dell'ultimo aggiornamento, senza mai mostrare errori in faccia a
 * chi apre la pagina.
 *
 * Regole oneste sui dati (uguali per tutte le squadre):
 * - Gli orari segnaposto di ESPN (timeValid=false, spesso 21:00) vengono
 *   ignorati: la partita resta "Orario da confermare".
 * - Per la Serie A, gli orari sono considerati confermati solo fino al
 *   31 gennaio 2027; da febbraio in poi la Lega non li ha ancora fissati.
 * - Date, orari ed emittenti non si inventano mai: se manca un dato,
 *   resta "da confermare" o resta il dato salvato.
 * - La classifica viene ricalcolata dai risultati reali di Serie A
 *   ed è la stessa per tutte le squadre (con la propria evidenziata).
 * - Emittenti: DAZN per la Serie A (DAZN + Sky Sport solo per il derby
 *   Inter-Milan del 14 febbraio 2027), Sky Sport per Champions ed Europa
 *   League, Mediaset per Coppa Italia e Supercoppa. Prime Video trasmette
 *   una partita di Champions al mercoledì, scelta di volta in volta:
 *   il logo è pronto ma non viene assegnato a nessuna partita finché
 *   non c'è una scelta annunciata.
 *
 * Avvio:  node server.js   (porta da env PORT, altrimenti 3000)
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const CACHE_MINUTES = 60; // non ricontrollare la fonte più di una volta all'ora
const FETCH_TIMEOUT_MS = 15000;

// ---- squadre ------------------------------------------------------------
const TEAMS = {
  inter: {
    slug: 'inter', name: 'Inter', fans: 'nerazzurri',
    espnId: 110, espnName: 'Internazionale', tsdbId: 133681, tsdbMatch: 'Inter Milan',
    logo: '/inter-logo.png', brand: '#0b5fa5', bright: '#1e90d6', deep: '#083a63', accent: '#1e90d6',
    leagues: [
      { slug: 'ita.1', comp: 'Serie A' },
      { slug: 'uefa.champions', comp: 'Champions League' },
      { slug: 'ita.coppa_italia', comp: 'Coppa Italia' },
      { slug: 'ita.super_cup', comp: 'Supercoppa' },
    ],
  },
  roma: {
    slug: 'roma', name: 'Roma', fans: 'giallorossi',
    espnId: 104, espnName: 'AS Roma', tsdbId: 133682, tsdbMatch: 'Roma',
    logo: '/roma-logo.png', brand: '#a6192e', bright: '#f5bc45', deep: '#5f0f1e', accent: '#f0bc42',
    leagues: [
      { slug: 'ita.1', comp: 'Serie A' },
      { slug: 'uefa.champions', comp: 'Champions League' },
      { slug: 'ita.coppa_italia', comp: 'Coppa Italia' },
    ],
  },
  milan: {
    slug: 'milan', name: 'Milan', fans: 'rossoneri',
    espnId: 103, espnName: 'AC Milan', tsdbId: 133667, tsdbMatch: 'AC Milan',
    logo: '/milan-logo.png', brand: '#c8102e', bright: '#ff5a5a', deep: '#7a0a18', accent: '#c9a227',
    leagues: [
      { slug: 'ita.1', comp: 'Serie A' },
      { slug: 'uefa.europa', comp: 'Europa League' },
      { slug: 'ita.coppa_italia', comp: 'Coppa Italia' },
    ],
  },
  juventus: {
    slug: 'juventus', name: 'Juventus', fans: 'bianconeri',
    espnId: 111, espnName: 'Juventus', tsdbId: 133676, tsdbMatch: 'Juventus',
    logo: '/juventus-logo.png', brand: '#1a1a1a', bright: '#e8e8e8', deep: '#000000', accent: '#c9a227',
    leagues: [
      { slug: 'ita.1', comp: 'Serie A' },
      { slug: 'uefa.europa', comp: 'Europa League' },
      { slug: 'ita.coppa_italia', comp: 'Coppa Italia' },
    ],
  },
  napoli: {
    slug: 'napoli', name: 'Napoli', fans: 'azzurri',
    espnId: 114, espnName: 'Napoli', tsdbId: 133670, tsdbMatch: 'Napoli',
    logo: '/napoli-logo.png', brand: '#0072bc', bright: '#3db8ec', deep: '#003087', accent: '#3db8ec',
    leagues: [
      { slug: 'ita.1', comp: 'Serie A' },
      { slug: 'uefa.champions', comp: 'Champions League' },
      { slug: 'ita.coppa_italia', comp: 'Coppa Italia' },
      { slug: 'ita.super_cup', comp: 'Supercoppa' },
    ],
  },
};
const TEAM_SLUGS = Object.keys(TEAMS);

const TEAM_IT = {
  Internazionale: 'Inter', 'Inter Milan': 'Inter',
  'AS Roma': 'Roma', 'AC Milan': 'Milan',
  'SSC Napoli': 'Napoli', 'Hellas Verona': 'Verona',
  'AEK Athens': 'AEK Atene', 'Feyenoord Rotterdam': 'Feyenoord',
};

// ---- stato in memoria ----------------------------------------------------
function loadSnapshot(slug) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, `data-${slug}.json`), 'utf8'));
  } catch (e) {
    return { updatedAt: null, updatedLabel: '12 dicembre 2026', fixtures: [], results: [], standings: [] };
  }
}

const state = {};
for (const slug of TEAM_SLUGS) {
  state[slug] = { snapshot: loadSnapshot(slug), live: null, liveAt: null, lastCheckAt: 0, lastCheckOk: false, lastFailAt: 0, inFlight: null };
}
let sharedStandings = null;
let sharedStandingsAt = 0;

function currentData(slug) {
  const st = state[slug];
  return st.live || st.snapshot;
}

function saveSnapshot(slug, data) {
  try { fs.writeFileSync(path.join(__dirname, `data-${slug}.json`), JSON.stringify(data, null, 1), 'utf8'); } catch (e) { /* su Render free il disco è effimero */ }
}

// ---- fetch con timeout ----------------------------------------------------
async function fetchJson(url, timeoutMs = FETCH_TIMEOUT_MS) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 900));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error('HTTP ' + res.status);
        err.status = res.status;
        throw err;
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      // Errori definitivi (4xx tranne 429): inutile riprovare.
      if (e.status && e.status !== 429 && e.status < 500) break;
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error('fetch fallita');
}

// Esegue fn su items con al massimo `limit` richieste in parallelo:
// su Render free (0,1 CPU) centinaia di fetch insieme vanno in
// timeout/rate-limit e il refresh veniva scartato in silenzio.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function fetchFromHosts(pathPart) {
  const hosts = ['site.api.espn.com', 'site.web.api.espn.com'];
  let lastErr = null;
  for (const h of hosts) {
    try {
      return await fetchJson(`https://${h}${pathPart}`);
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('ESPN non raggiungibile');
}

function romeParts(utcIso) {
  const d = new Date(utcIso);
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
}
function romeDate(utcIso) {
  const d = new Date(utcIso);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function normName(n) { return TEAM_IT[n] || n; }

function tvForLeague(comp, date, home, away) {
  if (comp === 'Champions League' || comp === 'Europa League') return ['Sky Sport'];
  if (comp === 'Coppa Italia' || comp === 'Supercoppa') return ['Mediaset'];
  const tv = ['DAZN'];
  if (date === '2027-02-14' && ((home === 'Inter' && away === 'Milan') || (home === 'Milan' && away === 'Inter'))) tv.push('Sky Sport');
  return tv;
}

function normEspnEvent(e, competition, label, team) {
  const c = e.competitions && e.competitions[0];
  if (!c) return null;
  const home = c.competitors.find(x => x.homeAway === 'home');
  const away = c.competitors.find(x => x.homeAway === 'away');
  if (!home || !away) return null;
  const state = c.status && c.status.type && c.status.type.state;
  const played = state === 'post';
  const scoreOf = (x) => {
    const s = x.score;
    if (s == null) return null;
    if (typeof s === 'object') return parseInt(s.displayValue, 10);
    const n = parseInt(s, 10);
    return Number.isNaN(n) ? null : n;
  };
  const venue = c.venue || {};
  let vname = venue.fullName || '';
  if (vname === 'San Siro') vname = 'Stadio Giuseppe Meazza (San Siro)';
  const city = (venue.address && venue.address.city) || '';
  const timeValid = !!c.timeValid;
  const hn = normName(home.team.displayName);
  const an = normName(away.team.displayName);
  return {
    id: String(e.id), competition, label, round: null,
    date: romeDate(e.date),
    time: timeValid ? romeParts(e.date) : null,
    timeConfirmed: timeValid,
    home: hn, away: an,
    homeScore: played ? scoreOf(home) : null,
    awayScore: played ? scoreOf(away) : null,
    played,
    venue: vname, city,
    homeAway: home.team.displayName === team.espnName ? 'casa' : 'trasferta',
    tv: tvForLeague(competition, romeDate(e.date), hn, an),
  };
}

// ---- controllo online ------------------------------------------------------
// Cache condivise tra le 5 squadre: le giornate di Serie A, gli scoreboard
// delle coppe e la classifica sono gli stessi per tutti, si scaricano una
// volta sola all'ora invece di 5 volte in parallelo a ogni risveglio.
const SHARED_TTL_MS = CACHE_MINUTES * 60 * 1000;
let tsdbRoundsCache = { at: 0, data: null, promise: null };
const cupScoreboardCache = new Map(); // "lega|AAAAMMGG" -> {at, data}

async function getTsdbRounds() {
  const now = Date.now();
  if (tsdbRoundsCache.data && now - tsdbRoundsCache.at < SHARED_TTL_MS) return tsdbRoundsCache.data;
  if (tsdbRoundsCache.promise) return tsdbRoundsCache.promise;
  tsdbRoundsCache.promise = (async () => {
    const rounds = await mapLimit(Array.from({ length: 38 }, (_, i) => i + 1), 6, async (r) => {
      try {
        return await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/eventsround.php?id=4332&r=${r}&s=2026-2027`, 12000);
      } catch (e) { return null; }
    });
    const ok = rounds.filter(d => d && d.events && d.events.length).length;
    // Cache piena solo se i dati sono buoni; altrimenti ritenta tra 5 minuti.
    tsdbRoundsCache = { at: ok >= 30 ? Date.now() : Date.now() - SHARED_TTL_MS + 5 * 60 * 1000, data: rounds, promise: null };
    return rounds;
  })();
  return tsdbRoundsCache.promise;
}

async function getCupScoreboard(leagueSlug, ds) {
  const key = leagueSlug + '|' + ds;
  const hit = cupScoreboardCache.get(key);
  if (hit && Date.now() - hit.at < SHARED_TTL_MS) return hit.data;
  let data = null;
  try { data = await fetchFromHosts(`/apis/site/v2/sports/soccer/${leagueSlug}/scoreboard?dates=${ds}`); }
  catch (e) { data = null; }
  cupScoreboardCache.set(key, { at: Date.now(), data });
  return data;
}

// Classifica: una sola richiesta ESPN (prima veniva ricalcolata da ~115
// scoreboard giornalieri in parallelo, la parte che più spesso falliva).
async function computeStandings() {
  const now = Date.now();
  if (sharedStandings && now - sharedStandingsAt < SHARED_TTL_MS) return sharedStandings;
  try {
    const data = await fetchFromHosts('/apis/v2/sports/soccer/ita.1/standings?season=2026');
    const entries = data && data.children && data.children[0] && data.children[0].standings && data.children[0].standings.entries;
    if (!entries || entries.length < 20) return null;
    const val = (stats, name) => {
      const x = (stats || []).find(s => s.name === name);
      return x ? Math.round(x.value) : 0;
    };
    const rows = entries.map(e => ({
      team: normName(e.team.displayName),
      pts: val(e.stats, 'points'), p: val(e.stats, 'gamesPlayed'),
      w: val(e.stats, 'wins'), d: val(e.stats, 'ties'), l: val(e.stats, 'losses'),
      gf: val(e.stats, 'pointsFor'), ga: val(e.stats, 'pointsAgainst'),
      gd: val(e.stats, 'pointDifferential'),
    })).sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || a.team.localeCompare(b.team, 'it'));
    sharedStandings = rows.map((r, i) => ({ pos: i + 1, ...r }));
    sharedStandingsAt = now;
    return sharedStandings;
  } catch (e) {
    console.error('Classifica ESPN non riuscita:', e.message);
    return null;
  }
}

// Fallback Serie A se TheSportsDB è irraggiungibile/limitato (chiave
// gratuita condivisa): base = partite salvate verificate, sopra ci
// mettiamo risultati e punteggi veri dal calendario ESPN della squadra.
async function serieAFallback(team, snap, fixtures, results) {
  const items = [...snap.fixtures, ...snap.results]
    .filter(x => x.competition === 'Serie A')
    .map(x => ({ ...x }));
  try {
    const sched = await fetchFromHosts(`/apis/site/v2/sports/soccer/ita.1/teams/${team.espnId}/schedule?season=2026`);
    for (const e of (sched.events || [])) {
      const played = normEspnEvent(e, 'Serie A', 'Serie A', team);
      if (!played || !played.played) continue;
      const hit = items.find(x => x.home === played.home && x.away === played.away);
      if (hit) {
        hit.played = true; hit.homeScore = played.homeScore; hit.awayScore = played.awayScore;
        hit.date = played.date; if (played.time) { hit.time = played.time; hit.timeConfirmed = true; }
      }
    }
  } catch (e) { console.error('Fallback Serie A ESPN non riuscito:', e.message); }
  for (const item of items) (item.played ? results : fixtures).push(item);
  return items.length;
}

// I refresh delle squadre girano uno alla volta (coda globale) e chi
// chiama durante un refresh in corso aspetta quello, invece di ricevere
// subito lo snapshot. In caso di fallimento si riprova dopo 5 minuti,
// non dopo un'ora (su Render free il server si riaddormenta prima).
let refreshChain = Promise.resolve();
function refreshFromSources(slug) {
  const st = state[slug];
  const now = Date.now();
  if (st.live && now - st.liveAt < SHARED_TTL_MS) return Promise.resolve(st.live);
  if (st.inFlight) return st.inFlight;
  if (st.lastFailAt && now - st.lastFailAt < 5 * 60 * 1000) return Promise.resolve(currentData(slug));
  const work = () => doRefresh(slug);
  st.inFlight = refreshChain.then(work, work).finally(() => { st.inFlight = null; });
  refreshChain = st.inFlight.catch(() => {});
  return st.inFlight;
}

async function doRefresh(slug) {
  const team = TEAMS[slug];
  const st = state[slug];
  const now = Date.now();
  st.lastCheckAt = now;

  try {
    const fixtures = [];
    const results = [];
    const snap = st.snapshot;
    const labelMap = {};
    for (const x of [...snap.fixtures, ...snap.results]) labelMap[`${x.date}|${x.home}|${x.away}`] = x.label;

    // 1) Serie A: tutte le 38 giornate da TheSportsDB (condivise, 6 alla volta).
    //    Orari confermati solo fino al 31 gennaio 2027.
    const rounds = await getTsdbRounds();
    let saOk = 0;
    for (let r = 0; r < 38; r++) {
      const data = rounds[r];
      if (!data || !data.events) continue;
      for (const e of data.events) {
        const names = (e.strHomeTeam || '') + '|' + (e.strAwayTeam || '');
        if (!names.includes(team.tsdbMatch)) continue;
        saOk++;
        const played = e.intHomeScore !== null && e.intHomeScore !== undefined && e.intHomeScore !== '';
        const confirmed = r + 1 <= 22; // fino alla 22ª giornata (31 gennaio 2027)
        let time = null;
        if (confirmed && e.strTime) time = romeParts(`${e.dateEvent}T${e.strTime}Z`);
        let venue = e.strVenue || '';
        venue = venue.replace('Stadio Via del mare', 'Stadio Via del Mare').replace('Allianz Stadium Turin', 'Allianz Stadium');
        if (venue === 'Stadio Giuseppe Meazza') venue = 'Stadio Giuseppe Meazza (San Siro)';
        const home = normName(e.strHomeTeam);
        const away = normName(e.strAwayTeam);
        const item = {
          id: `${slug}-sa-${r + 1}`, competition: 'Serie A', label: `Serie A · ${r + 1}ª giornata`,
          round: r + 1, date: e.dateEvent, time, timeConfirmed: confirmed,
          home, away,
          homeScore: played ? parseInt(e.intHomeScore, 10) : null,
          awayScore: played ? parseInt(e.intAwayScore, 10) : null,
          played,
          venue, city: '',
          homeAway: (e.strHomeTeam || '').includes(team.tsdbMatch) ? 'casa' : 'trasferta',
          tv: tvForLeague('Serie A', e.dateEvent, home, away),
        };
        (played ? results : fixtures).push(item);
      }
    }
    if (saOk < 30) {
      console.error(`Refresh ${slug}: Serie A da TheSportsDB incompleta (${saOk}/38), uso il fallback ESPN`);
      fixtures.length = 0; results.length = 0;
      saOk = await serieAFallback(team, snap, fixtures, results);
    }
    if (saOk < 30) throw new Error(`Serie A incompleta dal controllo online (${saOk}/38)`);

    // 2) Coppe europee, Coppa Italia, Supercoppa: scoreboard ESPN condivisi.
    //    Ultimi 7 giorni (risultati) e prossimi 60 (prossime partite).
    const today = new Date();
    const days = [];
    for (let off = -7; off <= 60; off++) {
      const d = new Date(today.getTime() + off * 86400000);
      const wd = d.getUTCDay();
      if (off < 0 || wd === 2 || wd === 3 || wd === 4) days.push(d);
    }
    const cupLeagues = team.leagues.filter(l => l.slug !== 'ita.1');
    const seen = new Set();
    for (const lg of cupLeagues) {
      const chunks = await mapLimit(days, 6, async (d) => {
        const ds = d.toISOString().slice(0, 10).replace(/-/g, '');
        return getCupScoreboard(lg.slug, ds);
      });
      for (const data of chunks) {
        if (!data || !data.events) continue;
        for (const e of data.events) {
          if (!e.name || !e.name.includes(team.espnName)) continue;
          if (seen.has(String(e.id))) continue;
          seen.add(String(e.id));
          const item = normEspnEvent(e, lg.comp, lg.comp, team);
          if (!item) continue;
          const known = labelMap[`${item.date}|${item.home}|${item.away}`];
          if (known) item.label = known;
          else if (item.competition === 'Supercoppa') item.label = 'Supercoppa Italiana';
          else if (item.competition === 'Coppa Italia') item.label = item.played ? 'Coppa Italia · Ottavi di finale' : 'Coppa Italia · Quarti di finale';
          if ((item.competition === 'Coppa Italia' || item.competition === 'Supercoppa') && !item.played && item.away.includes('TBD')) {
            item.away = 'Avversario da definire';
          }
          if (item.competition === 'Coppa Italia' && !item.played && item.home.includes('TBD')) {
            item.home = 'Avversario da definire';
          }
          (item.played ? results : fixtures).push(item);
        }
      }
    }

    // 2b) Partite di coppa già giocate: calendario squadra ESPN.
    for (const lg of cupLeagues) {
      try {
        const sched = await fetchFromHosts(`/apis/site/v2/sports/soccer/${lg.slug}/teams/${team.espnId}/schedule?season=2026`);
        for (const e of (sched.events || [])) {
          if (seen.has(String(e.id))) continue;
          seen.add(String(e.id));
          const cstate = e.competitions && e.competitions[0] && e.competitions[0].status && e.competitions[0].status.type.state;
          if (cstate !== 'post') continue;
          const item = normEspnEvent(e, lg.comp, lg.comp, team);
          if (!item || !item.played) continue;
          const known = labelMap[`${item.date}|${item.home}|${item.away}`];
          if (known) item.label = known;
          results.push(item);
        }
      } catch (e) { /* extra: se fallisce, restano i dati dello scoreboard */ }
    }
    // Partite di coppa salvate oltre la finestra di 60 giorni: non perderle.
    const windowEnd = new Date(today.getTime() + 60 * 86400000).toISOString().slice(0, 10);
    const have = new Set([...fixtures, ...results].map(x => `${x.date}|${x.home}|${x.away}`));
    for (const x of snap.fixtures) {
      if (x.competition === 'Serie A' || x.date <= windowEnd) continue;
      if (!have.has(`${x.date}|${x.home}|${x.away}`)) fixtures.push({ ...x });
    }
    // Etichette giornate europee per le giocate (1ª-6ª) e future (7ª-8ª),
    // se non c'era già un'etichetta verificata nello snapshot.
    for (const comp of ['Champions League', 'Europa League']) {
      const played = results.filter(x => x.competition === comp).sort((a, b) => a.date.localeCompare(b.date));
      played.forEach((x, i) => { if (!labelMap[`${x.date}|${x.home}|${x.away}`]) x.label = `${comp} · ${i + 1}ª giornata`; });
      const fut = fixtures.filter(x => x.competition === comp).sort((a, b) => a.date.localeCompare(b.date));
      fut.forEach((x, i) => { if (!labelMap[`${x.date}|${x.home}|${x.away}`]) x.label = `${comp} · ${7 + i}ª giornata`; });
    }

    // 3) Conferma della prossima partita con TheSportsDB (extra, non blocca).
    try {
      const next = await fetchJson(`https://www.thesportsdb.com/api/v1/json/123/eventsnext.php?id=${team.tsdbId}`, 10000);
      const ev = next && next.events && next.events[0];
      if (ev && fixtures.length) {
        const first = fixtures.slice().sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))[0];
        if (first && ev.dateEvent === first.date && ev.strTime && first.timeConfirmed) {
          first.time = romeParts(`${ev.dateEvent}T${ev.strTime}Z`);
        }
      }
    } catch (e) { /* la conferma è un extra, non blocca il resto */ }

    // 4) Classifica ESPN; se fallisce, resta quella salvata e il resto
    //    si aggiorna comunque (prima bloccava tutto il refresh).
    let standings = await computeStandings();
    if (!standings || standings.length < 20) {
      console.error(`Refresh ${slug}: classifica online non disponibile, tengo quella salvata`);
      standings = snap.standings;
    }
    if (!standings || standings.length < 20) throw new Error('Classifica incompleta');

    fixtures.sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
    results.sort((a, b) => (b.date + (b.time || '')).localeCompare(a.date + (a.time || '')));

    // Guardia di sanità (non più "totale >= salvato": se una squadra esce
    // da una coppa il totale cala legittimamente e prima il refresh
    // veniva rifiutato per sempre).
    if (fixtures.length < 15 || results.length < 10) throw new Error(`Dati online incompleti (future ${fixtures.length}, risultati ${results.length}), tengo i salvati`);

    const updatedLabel = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }).format(new Date());
    const fresh = { updatedAt: new Date().toISOString(), updatedLabel, fixtures, results, standings };
    st.live = fresh; st.liveAt = Date.now(); st.lastCheckOk = true; st.lastFailAt = 0;
    st.snapshot = fresh;
    saveSnapshot(slug, fresh);
    console.log(`Refresh ${slug} riuscito: ${fixtures.length} future, ${results.length} risultati, classifica ${standings.length} squadre`);
    return fresh;
  } catch (e) {
    st.lastCheckOk = false;
    st.lastFailAt = Date.now();
    console.error(`Refresh ${slug} fallito:`, e.message);
    return currentData(slug); // mai errori in faccia: restano i dati salvati
  }
}

// ---- pagine HTML ----------------------------------------------------------
function teamCss(team) {
  return `:root{--brand:${team.brand};--bright:${team.bright};--deep:${team.deep};--accent:${team.accent}}`;
}

function pageHtml(team, data) {
  const snap = JSON.stringify(data).replace(/</g, '\\u003c');
  const comps = [...new Set(data.fixtures.map(f => f.competition))];
  const filtri = ['Tutte', ...comps, 'In casa', 'In trasferta'];
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Calendario ${team.name} — Prossime partite, risultati e classifica</title>
<meta name="description" content="Tutte le prossime partite del ${team.name}: Serie A, coppe europee e Coppa Italia, con data, orario, stadio e dove vederle in TV, più i risultati e la classifica di Serie A.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800&family=Barlow:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
${teamCss(team)}
*{box-sizing:border-box}
body{margin:0;font-family:'Barlow',system-ui,-apple-system,'Segoe UI',sans-serif;color:#eef4fa;
background-color:#070d16;
background-image:repeating-linear-gradient(90deg,color-mix(in srgb,var(--brand) 16%,transparent) 0 42px,rgba(0,0,0,0) 42px 84px,color-mix(in srgb,var(--bright) 12%,transparent) 84px 126px,rgba(0,0,0,0) 126px 168px);
background-attachment:fixed}
.wrap{max-width:860px;margin:0 auto;padding:18px 14px 60px}
.hero{text-align:center;padding:26px 10px 8px}
.hero img{width:96px;height:96px;object-fit:contain;filter:drop-shadow(0 4px 12px rgba(0,0,0,.6))}
.hero h1{font-family:'Barlow Condensed',sans-serif;font-size:52px;line-height:.95;margin:12px 0 4px;letter-spacing:1px}
.hero h1 span{color:var(--accent)}
.hero p{color:#9db4c8;margin:6px 0;font-size:17px}
.badge{display:inline-block;background:var(--brand);border-radius:999px;padding:6px 14px;font-weight:700;font-size:14px;letter-spacing:.4px}
.card{background:rgba(16,28,43,.94);border:1px solid #1d3247;border-radius:18px;padding:18px;margin-top:16px}
.next{text-align:center}
.next .etichetta{color:var(--accent);font-weight:800;letter-spacing:2px;font-size:13px}
.next h2{font-family:'Barlow Condensed',sans-serif;font-size:40px;margin:8px 0 4px}
.next h2 .vs{color:var(--accent);font-size:26px;vertical-align:middle}
.next .quando{font-size:18px;margin:4px 0}
.count{display:flex;gap:10px;justify-content:center;margin:16px 0 6px}
.count div{background:#0a1626;border:1px solid #1d3247;border-radius:12px;padding:10px 6px;min-width:74px}
.count b{display:block;font-size:30px;font-family:'Barlow Condensed',sans-serif}
.count span{font-size:12px;letter-spacing:1px;color:#9db4c8}
.sync{font-size:14px;color:#9db4c8;text-align:center}
.sync .dot{display:inline-block;width:9px;height:9px;border-radius:50%;background:#37c978;margin-right:6px}
.filtri{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:16px}
.filtri button{border:1px solid #1d3247;background:#0a1626;color:#eef4fa;border-radius:999px;padding:9px 16px;font:700 15px 'Barlow',sans-serif;cursor:pointer}
.filtri button.attivo{background:var(--brand);border-color:var(--brand);color:#fff}
.ics{display:block;width:100%;text-align:center;background:var(--brand);color:#fff;border:0;border-radius:12px;padding:13px;font:800 17px 'Barlow',sans-serif;cursor:pointer;margin-top:14px;text-decoration:none}
.mese{font-family:'Barlow Condensed',sans-serif;font-size:28px;color:var(--accent);letter-spacing:1px;margin:26px 0 4px;text-transform:uppercase}
.partita{background:rgba(16,28,43,.94);border:1px solid #1d3247;border-radius:16px;padding:14px 16px;margin-top:12px;display:flex;gap:14px;align-items:flex-start}
.data{flex:0 0 64px;text-align:center;background:#0a1626;border:1px solid #1d3247;border-radius:12px;padding:8px 4px}
.data b{display:block;font-size:26px;font-family:'Barlow Condensed',sans-serif}
.data span{font-size:11px;letter-spacing:1px;color:var(--accent);font-weight:800}
.data i{display:block;font-style:normal;font-size:12px;color:#9db4c8}
.corpo{flex:1;min-width:0}
.corpo h3{margin:0;font-size:21px}
.corpo h3 .team{color:var(--accent)}
.pill{display:inline-block;background:var(--brand);border-radius:999px;padding:3px 10px;font-size:12.5px;font-weight:800;letter-spacing:.4px;margin:6px 0}
.meta{color:#9db4c8;font-size:15px;margin:2px 0}
.ora{font-size:22px;font-weight:800;white-space:nowrap}
.ora small{display:block;font-size:12px;color:#9db4c8;font-weight:600;text-align:right}
.tv{margin-top:8px;font-size:14px;color:#9db4c8}
.tv .logo{display:inline-block;margin-left:6px;padding:3px 9px;border-radius:6px;font-weight:800;font-size:13px;color:#fff;vertical-align:middle}
.tv .dazn{background:#000;border:1px solid #444;font-style:italic}
.tv .sky{background:#5b2a86}
.tv .mediaset{background:#7a1216}
.tv .prime{background:#00a8e1}
.risultato{font-size:15px}
.risultato .punti{font-weight:800;font-size:19px}
.vinta{color:#37c978}.pareggio{color:#f5c542}.persa{color:#ff6b6b}
table{width:100%;border-collapse:collapse;font-size:15px}
th,td{padding:8px 6px;border-bottom:1px solid #1d3247;text-align:left}
th{color:#9db4c8;font-size:12px;letter-spacing:1px}
td.num,th.num{text-align:right}
tr.team td{background:color-mix(in srgb,var(--accent) 22%,transparent);font-weight:800}
footer{color:#9db4c8;font-size:13px;text-align:center;margin-top:26px;line-height:1.6}
h2.sezione{font-family:'Barlow Condensed',sans-serif;font-size:30px;margin:30px 0 4px;letter-spacing:.5px}
.sezione-sub{color:#9db4c8;margin:0 0 6px}
.altre{margin-top:26px;text-align:center}
.altre a{display:inline-block;margin:4px 6px;padding:8px 14px;border:1px solid #1d3247;border-radius:999px;color:#eef4fa;text-decoration:none;font-weight:700;font-size:14px}
.salta{margin:14px 0 4px;text-align:center}
.salta a{display:inline-block;margin:4px 6px;padding:10px 18px;border-radius:999px;background:var(--accent);color:#fff;text-decoration:none;font-weight:800;font-size:15px}
@media (max-width:560px){.hero h1{font-size:42px}.next h2{font-size:32px}.ora{font-size:18px}.partita{flex-wrap:wrap}}
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <img src="${team.logo}" alt="Logo ${team.name}" onerror="this.style.display='none'">
    <h1>CALENDARIO <span>${team.name.toUpperCase()}</span></h1>
    <p>Tutte le prossime partite dei ${team.fans}: Serie A, coppe europee e Coppa Italia, con data, orario, stadio e dove vederle in TV, più i risultati delle partite già giocate e la classifica di Serie A.</p>
    <span class="badge">STAGIONE 2026/27 · DAL 13 DICEMBRE 2026</span>
  </header>

  <section class="card next" id="prossima"></section>
  <p class="sync" id="sync"><span class="dot"></span><span id="sync-testo">Caricamento…</span></p>
  <div class="salta"><a href="#risultati-titolo">Risultati</a><a href="#classifica-titolo">Classifica</a></div>

  <div class="filtri" id="filtri"></div>
  <a class="ics" href="/api/${team.slug}/calendar.ics">Scarica il calendario (.ics)</a>
  <p class="sync">Un file unico con tutte le partite, da importare nel calendario del telefono.</p>

  <div id="calendario"></div>

  <h2 class="sezione" id="risultati-titolo">RISULTATI · GIÀ GIOCATE</h2>
  <p class="sezione-sub">Le partite del ${team.name} già disputate in questa stagione.</p>
  <div id="risultati"></div>

  <h2 class="sezione" id="classifica-titolo">CLASSIFICA · SERIE A</h2>
  <p class="sezione-sub">La classifica del campionato, con il ${team.name} evidenziato.</p>
  <div class="card" style="padding:6px 12px"><div style="overflow-x:auto"><table id="classifica"></table></div></div>

  <div class="altre">Vedi anche: ${TEAM_SLUGS.filter(s => s !== team.slug).map(s => `<a href="/${s}">${TEAMS[s].name}</a>`).join('')}</div>

  <footer id="piede"></footer>
</div>
<script>
window.__SNAPSHOT__ = ${snap};
window.__TEAM__ = ${JSON.stringify({ slug: team.slug, name: team.name })};
window.__FILTRI__ = ${JSON.stringify(filtri)};
</script>
<script>
const MESI=['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
const GIORNI=['domenica','lunedì','martedì','mercoledì','giovedì','venerdì','sabato'];
const TEAMNAME=window.__TEAM__.name;
let DATI=window.__SNAPSHOT__||{fixtures:[],results:[],standings:[]};
let filtro='Tutte';
const TV_CLASS={'DAZN':'dazn','Sky Sport':'sky','Mediaset':'mediaset','Prime Video':'prime'};
function fmtData(iso){const d=new Date(iso+'T12:00:00');return GIORNI[d.getDay()]+' '+d.getDate()+' '+MESI[d.getMonth()]+' '+d.getFullYear();}
function meseAnno(iso){const d=new Date(iso+'T12:00:00');return MESI[d.getMonth()].toUpperCase()+' '+d.getFullYear();}
function squadra(n){return n===TEAMNAME?'<span class="team">'+n+'</span>':n;}
function tvHtml(tv){return (tv||[]).map(t=>'<span class="logo '+ (TV_CLASS[t]||'') +'">'+t+'</span>').join('');}
function cardPartita(p){
  const d=new Date(p.date+'T12:00:00');
  return '<article class="partita"><div class="data"><span>'+GIORNI[d.getDay()].slice(0,3).toUpperCase()+'</span><b>'+d.getDate()+'</b><i>'+MESI[d.getMonth()].slice(0,3).toUpperCase()+'<br>'+d.getFullYear()+'</i></div>'
  +'<div class="corpo"><h3>'+squadra(p.home)+' vs '+squadra(p.away)+'</h3>'
  +'<span class="pill">'+p.label.toUpperCase()+'</span>'
  +'<p class="meta">'+(p.homeAway==='casa'?'In casa':'In trasferta')+(p.venue?' · '+p.venue:'')+(p.city?', '+p.city:'')+'</p>'
  +'<p class="tv">IN TV'+tvHtml(p.tv)+'</p></div>'
  +'<div class="ora">'+(p.time?p.time:'<span style="font-size:15px">da<br>confermare</span>')+'<small>ora italiana</small></div></article>';
}
function render(){
  const prossime=DATI.fixtures.slice().sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||'')));
  const p=prossime[0];
  const el=document.getElementById('prossima');
  if(p){
    el.innerHTML='<div class="etichetta">PROSSIMA PARTITA</div><div class="etichetta" style="color:#eef4fa">'+p.label.toUpperCase()+'</div>'
    +'<h2>'+squadra(p.home)+' <span class="vs">VS</span> '+squadra(p.away)+'</h2>'
    +'<p class="quando">'+fmtData(p.date)+(p.time?' · ore '+p.time:' · orario da confermare')+(p.venue?' · '+p.venue:'')+(p.city?', '+p.city:'')+' · '+(p.homeAway==='casa'?'in casa':'in trasferta')+'</p>'
    +'<div class="count" id="countdown"></div>';
    tick();
  } else { el.innerHTML='<div class="etichetta">PROSSIMA PARTITA</div><p>Stagione finita: si riparte con il prossimo campionato.</p>'; }
  document.getElementById('filtri').innerHTML=window.__FILTRI__.map(f=>'<button class="'+(f===filtro?'attivo':'')+'" data-f="'+f+'">'+f+'</button>').join('');
  document.querySelectorAll('#filtri button').forEach(b=>b.onclick=()=>{filtro=b.dataset.f;render();});
  let lista=prossime.filter(x=>filtro==='Tutte'?true:filtro==='In casa'?x.homeAway==='casa':filtro==='In trasferta'?x.homeAway==='trasferta':x.competition===filtro);
  let html='',mese='';
  lista.forEach(x=>{const m=meseAnno(x.date);if(m!==mese){mese=m;html+='<h2 class="mese">'+m+'</h2>';}html+=cardPartita(x);});
  document.getElementById('calendario').innerHTML=html||'<p class="sync">Nessuna partita in questa sezione.</p>';
  document.getElementById('risultati').innerHTML=DATI.results.map(r=>{
    const esito=r.homeScore===r.awayScore?['pareggio','Pareggio']:((r.home===TEAMNAME?r.homeScore>r.awayScore:r.awayScore>r.homeScore)?['vinta','Vittoria']:['persa','Sconfitta']);
    const d=new Date(r.date+'T12:00:00');
    return '<article class="partita"><div class="data"><span>'+MESI[d.getMonth()].slice(0,3).toUpperCase()+'</span><b>'+d.getDate()+'</b><i>'+d.getFullYear()+'</i></div>'
    +'<div class="corpo"><h3 class="risultato">'+squadra(r.home)+' <span class="punti">'+r.homeScore+' – '+r.awayScore+'</span> '+squadra(r.away)+'</h3>'
    +'<span class="pill">'+r.label.toUpperCase()+'</span> <span class="'+esito[0]+'" style="font-weight:800">'+esito[1]+'</span>'
    +((r.venue||r.city)?'<p class="meta">'+(r.venue||'')+(r.city?', '+r.city:'')+'</p>':'')+'</div></article>';
  }).join('');
  document.getElementById('classifica').innerHTML='<tr><th>#</th><th>SQUADRA</th><th class="num">PT</th><th class="num">G</th><th class="num">V</th><th class="num">N</th><th class="num">P</th><th class="num">GF</th><th class="num">GS</th></tr>'
  +DATI.standings.map(s=>'<tr class="'+(s.team===TEAMNAME?'team':'')+'"><td>'+s.pos+'</td><td>'+s.team+'</td><td class="num">'+s.pts+'</td><td class="num">'+s.p+'</td><td class="num">'+s.w+'</td><td class="num">'+s.d+'</td><td class="num">'+s.l+'</td><td class="num">'+s.gf+'</td><td class="num">'+s.ga+'</td></tr>').join('');
  document.getElementById('sync-testo').textContent='Dati aggiornati al '+DATI.updatedLabel+'.';
  document.getElementById('piede').innerHTML='Calendario non ufficiale, fatto dai tifosi per i tifosi.<br>Dati: ESPN e TheSportsDB · Ultimo aggiornamento: '+DATI.updatedLabel+'.<br>Gli orari da febbraio 2027 sono da confermare: appena la Lega li fissa, compaiono qui.';
}
function tick(){
  const p=DATI.fixtures.slice().sort((a,b)=>(a.date+(a.time||'')).localeCompare(b.date+(b.time||'')))[0];
  const box=document.getElementById('countdown'); if(!p||!box) return;
  const target=new Date(p.date+'T'+(p.time||'12:00')+':00+01:00').getTime();
  const diff=Math.max(0,target-Date.now());
  const g=Math.floor(diff/86400000),h=Math.floor(diff%86400000/3600000),m=Math.floor(diff%3600000/60000),s=Math.floor(diff%60000/1000);
  box.innerHTML='<div><b>'+g+'</b><span>GIORNI</span></div><div><b>'+h+'</b><span>ORE</span></div><div><b>'+m+'</b><span>MINUTI</span></div><div><b>'+s+'</b><span>SECONDI</span></div>';
}
setInterval(tick,1000);
render();
fetch('/api/'+window.__TEAM__.slug+'/calendar').then(r=>r.json()).then(d=>{
  if(d && d.fixtures && d.fixtures.length){ DATI=d; render();
    document.getElementById('sync-testo').textContent='Dati aggiornati al '+DATI.updatedLabel+(d.source==='live'?' · controllo online riuscito.':' · in attesa del prossimo controllo online.'); }
}).catch(()=>{});
</script>
</body>
</html>`;
}

function homeHtml() {
  const cards = TEAM_SLUGS.map(slug => {
    const t = TEAMS[slug];
    const d = currentData(slug);
    const next = d.fixtures.slice().sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')))[0];
    const when = next ? `${next.date.split('-').reverse().join('/')} · ${next.home} vs ${next.away}` : 'Stagione finita';
    return `<a href="/${slug}" style="display:flex;align-items:center;gap:14px;background:rgba(16,28,43,.94);border:1px solid #1d3247;border-radius:16px;padding:14px 16px;margin-top:12px;text-decoration:none;color:#eef4fa">
      <img src="${t.logo}" alt="Logo ${t.name}" style="width:56px;height:56px;object-fit:contain" onerror="this.style.display='none'">
      <span style="flex:1"><b style="font-family:'Barlow Condensed',sans-serif;font-size:26px;color:${t.accent}">CALENDARIO ${t.name.toUpperCase()}</b><br>
      <span style="color:#9db4c8">Prossima partita: ${when}</span></span><span style="font-size:26px">›</span></a>`;
  }).join('');
  return `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Calendari Serie A — Inter, Roma, Milan, Juventus, Napoli</title>
<link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700;800&family=Barlow:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>body{margin:0;font-family:'Barlow',system-ui,sans-serif;color:#eef4fa;background:#070d16}.wrap{max-width:860px;margin:0 auto;padding:26px 14px 60px}h1{font-family:'Barlow Condensed',sans-serif;font-size:46px;text-align:center;margin:10px 0 4px}p.sub{text-align:center;color:#9db4c8;font-size:17px}footer{color:#9db4c8;font-size:13px;text-align:center;margin-top:30px;line-height:1.6}</style>
</head><body><div class="wrap">
<h1>CALENDARI SERIE A</h1>
<p class="sub">Scegli la tua squadra: prossime partite, risultati e classifica, aggiornati da soli a ogni apertura.</p>
${cards}
<footer>Calendari non ufficiali, fatti dai tifosi per i tifosi.<br>Dati: ESPN e TheSportsDB · Ultimo aggiornamento: 12 dicembre 2026.</footer>
</div></body></html>`;
}

// ---- ICS -------------------------------------------------------------------
function ics(slug, data) {
  const team = TEAMS[slug];
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//Calendario ${team.name}//IT`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:Calendario ${team.name} 2026/27`];
  const dtstamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  for (const f of data.fixtures) {
    const start = f.time ? f.date.replace(/-/g, '') + 'T' + f.time.replace(':', '') + '00' : f.date.replace(/-/g, '') + 'T120000';
    const endH = f.time ? String((parseInt(f.time.slice(0, 2), 10) + 2) % 24).padStart(2, '0') + f.time.slice(3) : '1400';
    const end = f.time ? f.date.replace(/-/g, '') + 'T' + endH.replace(':', '') + '00' : f.date.replace(/-/g, '') + 'T140000';
    lines.push('BEGIN:VEVENT', `UID:${f.id}@calendario-${slug}`, `DTSTAMP:${dtstamp}`,
      `DTSTART;TZID=Europe/Rome:${start}`, `DTEND;TZID=Europe/Rome:${end}`,
      `SUMMARY:${esc(f.home + ' - ' + f.away)} (${esc(f.label)})`,
      `DESCRIPTION:${esc(f.label + ' · ' + f.venue + ', ' + f.city + ' · In TV: ' + (f.tv || []).join(' + '))}`,
      `LOCATION:${esc(f.venue + ', ' + f.city)}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

// ---- server HTTP ------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (url.pathname === '/salute') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, teams: TEAM_SLUGS, updated: Object.fromEntries(TEAM_SLUGS.map(s => [s, currentData(s).updatedLabel])) }));
      return;
    }
    // File statici (loghi) dalla cartella public/
    if (parts.length === 1 && /\.(png|jpg|jpeg|svg|webp|ico)$/i.test(parts[0])) {
      const file = path.join(__dirname, 'public', parts[0]);
      if (fs.existsSync(file)) {
        const ext = parts[0].split('.').pop().toLowerCase();
        const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', ico: 'image/x-icon' }[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=86400' });
        fs.createReadStream(file).pipe(res);
        return;
      }
    }
    if (parts[0] === 'api') {
      const slug = parts[1] === 'calendar' ? 'inter' : parts[1];
      if (!TEAMS[slug]) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Squadra non trovata'); return; }
      if (parts[2] === 'calendar' || parts[1] === 'calendar') {
        const data = await refreshFromSources(slug);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ...data, source: state[slug].live ? 'live' : 'snapshot' }));
        return;
      }
      if (parts[2] === 'calendar.ics' || parts[1] === 'calendar.ics') {
        const data = await refreshFromSources(slug);
        res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="calendario-${slug}.ics"`, 'Cache-Control': 'no-store' });
        res.end(ics(slug, data));
        return;
      }
    }
    if (parts.length === 0) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(homeHtml());
      return;
    }
    if (parts.length === 1 && TEAMS[parts[0]]) {
      const slug = parts[0];
      refreshFromSources(slug).catch(() => {});
      const html = pageHtml(TEAMS[slug], currentData(slug));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Pagina non trovata');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Errore interno, riprova tra poco.');
  }
});

server.listen(PORT, () => {
  console.log(`Calendari Serie A in ascolto sulla porta ${PORT} (5 squadre)`);
  for (const slug of TEAM_SLUGS) refreshFromSources(slug).catch(() => {});
});
