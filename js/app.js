/**
 * Spięcie UI: stan aplikacji, kontrolki, przeliczanie i rysowanie stref.
 */


import { loadMeta, loadWater, loadCities, dropCityCache, DAY_KEYS, DAY_LABELS, distM, DEFAULT_PACE_KMH, normalizePace } from './data.js';
import { BANDS } from './isochrone.js';
import { createMap, ZoneLayer, ZONE_ALPHA, prefersReducedMotion, addLocateControl, createJourneyPane, createJourneyLayer } from './map.js';
import {
  warsawNow, dayTypeOf, defaultDayType, HHMM, fmtClock, fmtDate, parseUrlState, wantsMainEngine, buildQuery,
  accessIcons as accessIconsFor, statusLine, dayInfoView,
  engineLimits, limitsEnabled, limitsSummary, limitHints, emptyResultText,
  geoErrorMessage, locateUnavailableReason, ADDRESS_QUERY_MIN, ADDRESS_QUERY_HINT, nearestCity, inBbox, shouldVibrate, loadErrorMessage, zoneSummaryText, MAP_ZONE_DESC_PENDING, mapZoneDescText,
  esc, optionId, createAsyncCache, STOP_QUERY_MIN, normalizeStopQuery, searchStops, mergeSearchResults, delayCoverageText, safeNoteText,
  RECENT_POINTS_KEY, parseRecentPoints, pushRecentPoint, recentForCity, serializeRecentPoints,
  zonesToGeoJSON, exportFileName, shouldShowIntro,
  meetHeading, meetRowText, meetInviteText, meetFasterNote, meetWindowNote, meetEmptyText, meetSummaryText,
  PANEL_SECTIONS_KEY, PANEL_SECTION_IDS, parseSectionState, serializeSectionState,
  timeSectionSummary, accessSectionSummary, paceHint, delaySectionSummary, dataSectionSummary,
  isJourneyKey, MAP_KEY_HINT, MAP_ARIA_LABEL,
} from './uilogic.js';
import { Engine } from './engine.js';
import { dayDataNotice } from './calendar.js';
import { report, records, setSink, installHandlers, formatReport, locate } from './diag.js';
import { delayCoverage } from './data.js';

// Diagnostyka (Z-025): handlery od razu, a rekordy złapane przez skrypt
// w <head> (zanim moduł się wczytał) przejmujemy do bufora modułu.
installHandlers(window);
for (const r of window.__diag ?? []) report({ src: r.src, msg: r.msg, at: r.at });

let CITIES;
try {
  CITIES = await loadCities();
} catch (err) {
  // bez konfiguracji miast nie ma czego rysować — powiedz to wprost zamiast
  // zostawiać pusty panel z „…" w stopce
  document.getElementById('status').textContent = 'Nie udało się wczytać konfiguracji miast. Odśwież stronę.';
  throw err;
}
const DEFAULT_CITY = 'trojmiasto';

// --- stan domyślny: „gdybym wyszedł teraz" -----------------------------------

const now = warsawNow();
const todayDay = dayTypeOf(now.weekday);
const startDay = defaultDayType(now.weekday, now.ymd); // w święto: niedziela (Z-037)

const state = {
  city: DEFAULT_CITY,
  point: null,   // ustawiane z konfiguracji miasta poniżej
  point2: null,
  compare: false,
  meet: false,       // tryb „Spotkanie" (Z-004): porównanie + lista przystanków na spotkanie
  meetCrit: 'fair',  // 'fair' (po równo) | 'sum' (najkrócej razem)
  direction: 'from',
  walk: true,
  access: 'foot', // 'foot' | 'bike' (zostaje na przystanku) | 'bike-onboard'
  pace: DEFAULT_PACE_KMH, // tempo marszu [km/h] z listy WALK_PACES_KMH (Z-013); rowera nie dotyczy
  mode: 'time',
  timeMin: Math.floor(now.minutes / 5) * 5,
  day: startDay,
  stats: false,
  safe: false,   // tryb ostrożny: margines na opóźnienia
  maxTransfers: null, // limit przesiadek 0|1|2 (null = bez limitu, do 4) — Z-012
  maxWalkMin: null,   // limit JEDNEGO odcinka pieszo przy komunikacji [min] (null = bez limitu)
  veh: {},       // klucze zależne od miasta
};

const cityCfg = () => CITIES[state.city];

function defaultVeh() {
  return Object.fromEntries(cityCfg().veh.map(v => [v.key, true]));
}

/** Zbiór dozwolonych route_type albo null, gdy wszystko dozwolone. */
function allowedTypes() {
  const groups = cityCfg().veh;
  if (groups.every(g => state.veh[g.key])) return null;
  return new Set(groups.filter(g => state.veh[g.key]).flatMap(g => g.types));
}

/**
 * Tryb „tylko pieszo": odznaczone wszystkie środki transportu. Zasięg to sama
 * fala piesza po lądzie z punktu (bez pojazdów), więc pomijamy routing —
 * czasy dojazdu do przystanków są wtedy nieistotne, a ich użycie jako źródeł
 * fali przepuszczałoby spacer przez wodę (dojście do przystanku liczy się
 * w linii prostej). Przełącznik „Uwzględnij spacer" traci w tym trybie sens.
 */
const isWalkOnly = () => cityCfg().veh.every(g => !state.veh[g.key]);

// --- stan z adresu URL (linki do udostępniania) -----------------------------

let pointFromUrl = false;
let point2Chosen = false; // drugi punkt ustawiony przez użytkownika albo adres (tryb spotkania czeka na niego)
{
  const u = parseUrlState(location.search, CITIES);
  if (u.city) state.city = u.city;
  state.point = L.latLng(...cityCfg().pointA);
  state.point2 = L.latLng(...cityCfg().pointB);
  state.veh = defaultVeh();

  if (u.point) { state.point = L.latLng(u.point.lat, u.point.lng); pointFromUrl = true; }
  if (u.point2) { state.point2 = L.latLng(u.point2.lat, u.point2.lng); point2Chosen = true; }
  for (const k of ['compare', 'meet', 'meetCrit', 'direction', 'walk', 'access', 'mode', 'timeMin', 'day', 'stats', 'safe', 'maxTransfers', 'maxWalkMin', 'pace']) {
    if (k in u) state[k] = u[k];
  }
  if (u.veh) for (const k of Object.keys(state.veh)) state.veh[k] = u.veh.has(k);
}

function updateUrl() {
  history.replaceState(null, '', buildQuery(state));
}

// --- mapa ---------------------------------------------------------------

const map = createMap('map', cityCfg().center, cityCfg().zoom);
const zoneLayer = new ZoneLayer().addTo(map);
createJourneyPane(map);
const journeyLayer = createJourneyLayer(map); // linia trasy żyje razem z dymkiem trasy

const marker = L.marker(state.point, { draggable: true, autoPan: true }).addTo(map);
marker.on('dragend', () => setPoint(marker.getLatLng()));

// drugi znacznik (tryb porównania) — pomarańczowy
const marker2 = L.marker(state.point2, {
  draggable: true,
  autoPan: true,
  icon: L.icon({
    iconUrl: 'vendor/leaflet/images/marker-icon.png',
    iconRetinaUrl: 'vendor/leaflet/images/marker-icon-2x.png',
    shadowUrl: 'vendor/leaflet/images/marker-shadow.png',
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    shadowSize: [41, 41],
    className: 'marker-b',
  }),
});
marker2.on('dragend', () => setPoint2(marker2.getLatLng()));

// w trybie porównania klik przesuwa znacznik bliższy miejscu kliknięcia
map.on('click', e => {
  if (!state.compare) { setPoint(e.latlng); return; }
  const dA = distM(e.latlng.lat, e.latlng.lng, state.point.lat, state.point.lng);
  const dB = distM(e.latlng.lat, e.latlng.lng, state.point2.lat, state.point2.lng);
  if (dA <= dB) setPoint(e.latlng);
  else setPoint2(e.latlng);
});

function setPoint(latlng, pan = false) {
  dismissIntro();
  state.point = latlng;
  marker.setLatLng(latlng);
  if (pan) map.setView(latlng, Math.max(map.getZoom(), 13), { animate: !prefersReducedMotion() });
  recompute();
}

function setPoint2(latlng, pan = false) {
  dismissIntro();
  state.point2 = latlng;
  point2Chosen = true;
  marker2.setLatLng(latlng);
  if (pan) map.setView(latlng, Math.max(map.getZoom(), 13), { animate: !prefersReducedMotion() });
  recompute();
}

// --- kontrolki ------------------------------------------------------------

const $ = id => document.getElementById(id);

for (const el of document.querySelectorAll('input[name="appmode"]')) {
  el.addEventListener('change', () => {
    state.compare = el.value !== 'single';
    state.meet = el.value === 'meet';
    syncModeUi();
    recompute();
  });
}
for (const el of document.querySelectorAll('input[name="direction"]')) {
  el.addEventListener('change', () => { state.direction = el.value; renderSafeNote(); recompute(); });
}
for (const el of document.querySelectorAll('input[name="mode"]')) {
  el.addEventListener('change', () => {
    state.mode = el.value;
    $('timeRow').hidden = state.mode !== 'time';
    syncLimits();
    recompute();
  });
}
$('walkToggle').addEventListener('change', e => {
  state.walk = e.target.checked;
  syncWalkToggle();
  recompute();
});
$('accessSelect').addEventListener('change', e => { state.access = e.target.value; syncLimits(); recompute(); });
// tempo marszu (Z-013): lista zamknięta; nigdy wygaszana — skaluje też przejścia w węźle
$('paceSelect').addEventListener('change', e => { state.pace = normalizePace(e.target.value); syncLimits(); recompute(); });

// --- limity przesiadek i spaceru (Z-012) ---------------------------------------

/** Kontekst dla czystych funkcji z uilogic.js. */
const limitCtx = () => ({
  maxTransfers: state.maxTransfers, maxWalkMin: state.maxWalkMin,
  walk: state.walk, walkOnly: isWalkOnly(), mode: state.mode, access: state.access, pace: state.pace,
});

/** Limity SKUTECZNE w bieżącym trybie, w jednostkach interfejsu (minuty). */
function uiLimits() {
  const e = engineLimits(limitCtx());
  return { maxTransfers: e.maxTransfers, maxWalkMin: e.maxWalkSec == null ? null : e.maxWalkSec / 60 };
}

/**
 * Stan kontrolek limitów: zaznaczone radia, wygaszenie (fieldset `disabled` +
 * `.dimmed`, wartość zostaje zapamiętana) i podpowiedzi z powodem.
 */
function syncLimits() {
  const en = limitsEnabled(limitCtx());
  const hints = limitHints(limitCtx());
  const wmax = $('walkMaxField'), tr = $('trField');
  wmax.disabled = !en.walkMax;
  wmax.classList.toggle('dimmed', !en.walkMax);
  tr.disabled = !en.transfers;
  tr.classList.toggle('dimmed', !en.transfers);
  for (const el of document.querySelectorAll('input[name="walkmax"]')) {
    el.checked = el.value === (state.maxWalkMin == null ? '' : String(state.maxWalkMin));
  }
  for (const el of document.querySelectorAll('input[name="transfers"]')) {
    el.checked = el.value === (state.maxTransfers == null ? '' : String(state.maxTransfers));
  }
  $('walkMaxHint').textContent = hints.walk;
  $('trHint').textContent = hints.transfers;
  $('paceSelect').value = String(state.pace);
  $('paceHint').textContent = paceHint(state.pace);
}
for (const el of document.querySelectorAll('input[name="walkmax"]')) {
  el.addEventListener('change', () => { state.maxWalkMin = el.value === '' ? null : +el.value; syncLimits(); recompute(); });
}
for (const el of document.querySelectorAll('input[name="transfers"]')) {
  el.addEventListener('change', () => { state.maxTransfers = el.value === '' ? null : +el.value; syncLimits(); recompute(); });
}
$('clearLimits').addEventListener('click', () => {
  state.maxTransfers = null;
  state.maxWalkMin = null;
  syncLimits();
  recompute();
});

/** Buduje checkboxy środków transportu dla bieżącego miasta. */
function renderVehControls() {
  const grid = $('vehGrid');
  grid.innerHTML = '';
  // przy jednym środku transportu filtr nie ma sensu — ukryj całą sekcję
  grid.closest('fieldset').hidden = cityCfg().veh.length < 2;
  for (const group of cityCfg().veh) {
    const label = document.createElement('label');
    label.className = 'veh';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = state.veh[group.key] !== false;
    input.addEventListener('change', () => {
      state.veh[group.key] = input.checked;
      syncWalkToggle();
      recompute();
    });
    const span = document.createElement('span');
    span.textContent = group.label;
    label.append(input, span);
    grid.appendChild(label);
  }
  syncWalkToggle();
}

/**
 * W trybie „tylko pieszo" spacer jest jedynym środkiem lokomocji, więc
 * przełącznik „Uwzględnij spacer" nic nie zmienia — wygaszamy go, żeby nie
 * sugerował działania (stan w `state.walk` zostaje nietknięty, wraca sam
 * po zaznaczeniu dowolnego pojazdu). Wybór środka dojścia (pieszo/rower)
 * ma sens tylko wtedy, gdy dojście w ogóle jest liczone.
 */
function syncWalkToggle() {
  const walkOnly = isWalkOnly();
  $('walkToggle').disabled = walkOnly;
  $('walkToggle').closest('fieldset').classList.toggle('dimmed', walkOnly);
  const sel = $('accessSelect');
  sel.value = state.access;
  sel.disabled = walkOnly || !state.walk;
  syncLimits();
}

$('safeToggle').addEventListener('change', e => { state.safe = e.target.checked; renderSafeNote(); recompute(); });
$('statsToggle').addEventListener('change', e => {
  state.stats = e.target.checked;
  syncModeUi();
  recompute();
});
$('timeInput').addEventListener('change', e => {
  const [h, m] = e.target.value.split(':').map(Number);
  if (!Number.isNaN(h)) { state.timeMin = h * 60 + m; recompute(); }
});
$('daySelect').addEventListener('change', e => { state.day = e.target.value; renderDayInfo(); recompute(); });

/** Dostosowuje panel do trybu: pola punktu B, statystyki, podpowiedź, znacznik. */
function syncModeUi() {
  $('searchRow2').hidden = !state.compare;
  if (!state.compare) {
    $('searchResults2').hidden = true;
    $('searchStatus2').textContent = '';
    $('searchInput2').setAttribute('aria-expanded', 'false');
    $('searchInput2').removeAttribute('aria-activedescendant');
  }
  $('statsToggleRow').hidden = state.compare;
  $('statsBox').hidden = state.compare || !state.stats;
  // tryb spotkania: jedna linia (karta zajmuje miejsce podpowiedzi)
  $('hint').innerHTML = state.meet
    ? (point2Chosen
      ? 'Klik przesuwa bliższy znacznik. Prawy klik — trasa.'
      : 'Ustaw drugi punkt — kliknij mapę albo wpisz adres — a podpowiemy, gdzie się spotkać.')
    : (state.compare
      ? 'Strefa pokazuje, dokąd dotrzecie <strong>oboje</strong>. Klik na mapie przesuwa bliższy znacznik.'
      : 'Kliknij punkt na mapie albo przeciągnij znacznik.')
    + ' Prawy klik / przytrzymanie pokazuje trasę.';
  if (state.compare) marker2.addTo(map);
  else marker2.remove();
}

// --- wyszukiwarka adresów, lokalizacja, udostępnianie ------------------------

async function searchAddress(query) {
  // viewbox Nominatim = lonW,latN,lonE,latS — liczony z bbox miasta [latS, lonW, latN, lonE]
  const [latS, lonW, latN, lonE] = cityCfg().bbox;
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5' +
    '&accept-language=pl&countrycodes=pl' +
    `&viewbox=${lonW},${latN},${lonE},${latS}&bounded=1` + // okolice wybranego miasta
    '&q=' + encodeURIComponent(query);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Nominatim: ${r.status}`);
  return r.json();
}

// Ostatnio wybrane punkty (Z-015): pamięć funkcjonalna w localStorage, wzorzec
// try/catch jak consentGet — bez pamięci funkcja milczy. Wpis tworzy wyłącznie
// wybór z listy wyników (klik w mapę, GPS i adres z linku nie mają etykiety).
function loadRecent() {
  try { return parseRecentPoints(localStorage.getItem(RECENT_POINTS_KEY)); } catch { return []; }
}
function saveRecent(list) {
  try { localStorage.setItem(RECENT_POINTS_KEY, serializeRecentPoints(list)); } catch { /* brak pamięci = bez historii */ }
}
function rememberPoint(label, latlng) {
  saveRecent(pushRecentPoint(loadRecent(), {
    label, lat: latlng.lat, lng: latlng.lng, city: state.city, ts: Date.now(),
  }));
}
function clearRecent() { saveRecent([]); }

// Indeks nazw przystanków (Z-056): buduje go silnik (worker trzyma sieć), tu tylko
// leniwie, raz na miasto+dzień. Przed gotowością miasta albo przy błędzie: null
// (wyszukiwarka działa wtedy jak dotąd — samym geokoderem).
const stopIdx = createAsyncCache(3); // klucz miasto/dzień; trzy typy dnia mieszczą się w limicie
const stopKey = () => `${state.city}/${state.mode === 'time' ? state.day : 'workday'}`;
async function getStopIndex() {
  if (!cityReady) return null;
  const city = state.city;
  const dayKey = state.mode === 'time' ? state.day : 'workday';
  const ix = await stopIdx.get(`${city}/${dayKey}`, () => engine.stopIndex(dayKey));
  return state.city === city ? ix : null;
}
/** Przystanki z już zbudowanego indeksu (bez czekania) — pusto, gdy go jeszcze nie ma. */
const cachedStops = query => searchStops(stopIdx.peek(stopKey()), query);

/**
 * Podpina wyszukiwarkę adresu pod pole tekstowe i listę wyników.
 * Klawiatura: Enter szuka (albo wybiera podświetlony wynik), ↑/↓ przesuwają
 * podświetlenie, Escape zamyka listę; klik poza listą też ją zamyka.
 * Pisanie (od 2 znaków) pokazuje od razu przystanki z danych już wczytanych
 * (bez sieci); Enter dokłada adresy z geokodera pod przystankami (Z-056).
 */
function attachSearch(inputId, listId, statusId, onPick) {
  const input = $(inputId), ul = $(listId);
  // czysta etykieta trzymana osobno od tekstu <li> (nagłówek i „Wyczyść" nie wpadną do pola)
  let rows = []; // [{li, latlng, label, kind}] — kind: 'result' | 'recent' | 'clear'
  let active = -1;
  let seq = 0;        // numer zapytania — spóźnione odpowiedzi są pomijane
  let typeTimer = 0;  // debounce pisania (150 ms), żeby role=status nie gadał co znak
  // komunikat „brak wyników" żyje poza listboxem (li.empty nie byłby poprawnym dzieckiem)
  const status = $(statusId);
  const hide = () => {
    clearTimeout(typeTimer);
    seq++;
    ul.hidden = true;
    status.textContent = '';
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const highlight = i => {
    active = i;
    if (i >= 0) input.setAttribute('aria-activedescendant', rows[i].li.id);
    else input.removeAttribute('aria-activedescendant');
    rows.forEach((r, k) => {
      r.li.classList.toggle('active', k === i);
      r.li.setAttribute('aria-selected', String(k === i));
    });
    if (i >= 0) rows[i].li.scrollIntoView({ block: 'nearest' });
  };
  const pick = i => {
    const r = rows[i];
    if (!r) return;
    hide();
    if (r.kind === 'clear') {
      clearRecent();
      status.textContent = 'Historia wyczyszczona.';
      return;
    }
    input.value = r.label;
    status.textContent = `Ustawiono punkt: ${r.label}.`;
    rememberPoint(r.label, r.latlng);
    onPick(r.latlng);
  };
  // historia ostatnich punktów (Z-015): w tym samym listboxie, na pustym polu
  const showHistory = () => {
    const items = recentForCity(loadRecent(), state.city);
    if (!items.length) { hide(); return; }
    ul.innerHTML = '';
    rows = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    status.textContent = '';
    const head = document.createElement('li');
    head.setAttribute('role', 'presentation');
    head.className = 'recent-head';
    head.textContent = 'Ostatnie punkty';
    ul.appendChild(head);
    const add = (li, extra) => {
      const i = rows.length;
      li.id = optionId(listId, i);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.addEventListener('click', () => pick(i));
      ul.appendChild(li);
      rows.push({ li, ...extra });
    };
    for (const e of items) {
      const li = document.createElement('li');
      const span = document.createElement('span');
      span.className = 'recent-label';
      span.textContent = e.label;
      span.title = e.label;
      li.appendChild(span);
      add(li, { latlng: L.latLng(e.lat, e.lng), label: e.label, kind: 'recent' });
    }
    const clear = document.createElement('li');
    clear.className = 'recent-clear';
    clear.textContent = 'Wyczyść historię';
    clear.setAttribute('aria-label', 'Wyczyść historię ostatnich punktów');
    add(clear, { kind: 'clear' });
    ul.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };
  /** @param items scalona lista [{label, lat, lng, source}] — numeracja id po tej tablicy */
  const showResults = (items, statusText = '') => {
    ul.innerHTML = '';
    rows = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    if (!items.length) {
      ul.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      status.textContent = statusText;
      return;
    }
    status.textContent = statusText;
    ul.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    items.forEach((item, i) => {
      const kind = item.source === 'stop' ? 'przystanek' : 'adres';
      const li = document.createElement('li');
      li.id = optionId(listId, i);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.setAttribute('aria-label', `${item.label}, ${kind}`);
      const icon = document.createElement('span');
      icon.className = 'res-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = item.source === 'stop' ? '🚏' : '📍';
      const name = document.createElement('span');
      name.className = 'res-name';
      name.textContent = item.label;
      name.title = item.label;
      const chip = document.createElement('span');
      chip.className = 'res-kind';
      chip.textContent = kind;
      li.append(icon, name, chip);
      li.addEventListener('click', () => pick(i));
      ul.appendChild(li);
      rows.push({ li, latlng: L.latLng(item.lat, item.lng), label: item.label, kind: 'result' });
    });
  };
  const stopItems = stops => mergeSearchResults(stops, []);
  // wyniki z pisania: tylko przystanki, zero zapytań sieciowych
  const typeSearch = async () => {
    const mine = ++seq;
    const query = input.value.trim();
    const len = normalizeStopQuery(query).length;
    if (!query) return;
    if (len < STOP_QUERY_MIN) {
      showResults([], 'Wpisz co najmniej 2 znaki.');
      return;
    }
    const index = await getStopIndex();
    if (mine !== seq) return;
    if (!index) { showResults([], ''); return; } // dane miasta jeszcze się ładują
    const stops = searchStops(index, query);
    showResults(stopItems(stops), stops.length
      ? 'Enter szuka też adresów.'
      : 'Brak przystanku o takiej nazwie — naciśnij Enter, aby poszukać adresu.');
  };
  input.addEventListener('keydown', async e => {
    const open = !ul.hidden && rows.length > 0;
    if (e.key === 'Escape') { hide(); return; }
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      highlight((active + d + rows.length) % rows.length);
      return;
    }
    if (e.key !== 'Enter') return;
    if (open && active >= 0) { pick(active); return; }
    const query = input.value.trim();
    if (query.length < ADDRESS_QUERY_MIN) {
      // lista przystanków (jeśli jest) zostaje; tylko komunikat pod polem.
      // Odroczone wyszukiwanie z pisania doganiamy teraz, żeby nie nadpisało komunikatu.
      if (!query) return;
      clearTimeout(typeTimer);
      await typeSearch();
      status.textContent = ADDRESS_QUERY_HINT;
      return;
    }
    clearTimeout(typeTimer);
    const mine = ++seq;
    const stops = cachedStops(query);
    // przystanki zostają na ekranie na czas zapytania (bez migania listy)
    if (stops.length) showResults(stopItems(stops), 'Szukam adresu…');
    else status.textContent = 'Szukam adresu…';
    try {
      const found = await searchAddress(query);
      if (mine !== seq) return;
      const places = found.map(item => ({
        label: item.display_name.split(', ').slice(0, 4).join(', '), lat: +item.lat, lng: +item.lon,
      }));
      const merged = mergeSearchResults(stops, places);
      showResults(merged, merged.length ? '' : 'Nie znaleziono — spróbuj doprecyzować.');
    } catch (err) {
      console.error(err);
      if (mine !== seq) return;
      status.textContent = stops.length
        ? 'Wyszukiwarka adresów niedostępna — pokazuję tylko przystanki.'
        : 'Wyszukiwarka adresów niedostępna.';
    }
  });
  input.addEventListener('input', () => {
    clearTimeout(typeTimer);
    if (!input.value) { hide(); showHistory(); return; }
    seq++; // unieważnia trwające zapytanie z poprzedniego tekstu
    typeTimer = setTimeout(typeSearch, 150);
  });
  input.addEventListener('focus', () => {
    if (!input.value && ul.hidden) showHistory();
  });
  document.addEventListener('click', e => {
    if (!ul.hidden && !ul.contains(e.target) && e.target !== input) hide();
  });
}

attachSearch('searchInput', 'searchResults', 'searchStatus', latlng => setPoint(latlng, true));
attachSearch('searchInput2', 'searchResults2', 'searchStatus2', latlng => setPoint2(latlng, true));

// Lokalizacja (Z-002): geolokalizacja istnieje tylko w bezpiecznym kontekście.
// Dwie intencje, dwa przyciski: #locateBtn ustawia punkt startowy i przelicza,
// kontrolka na mapie tylko wyśrodkowuje widok (dymek kółka ma „Ustaw tu…").
const geoAvailable = window.isSecureContext && !!navigator.geolocation;

/** Komunikat w #status + ogłoszenie dla czytnika (debounce 1 s: szybka odpowiedź kasuje „Ustalam…"). */
function say(text) {
  $('status').textContent = text;
  announce(text);
}

/** Pozycja poza bieżącym miastem → komunikat z propozycją najbliższego; true = poza. */
function warnIfOutsideCity(lat, lng) {
  if (inBbox(lat, lng, cityCfg().bbox)) return false;
  const near = nearestCity(lat, lng, CITIES);
  say(`Jesteś poza obszarem: ${cityCfg().name}.` +
    (near && near !== state.city ? ` Najbliższe miasto: ${CITIES[near].name}.` : ''));
  return true;
}

if (geoAvailable) {
  $('locateBtn').addEventListener('click', () => {
    say('Ustalam lokalizację…');
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude: lat, longitude: lng } = pos.coords;
        if (warnIfOutsideCity(lat, lng)) return;
        setPoint(L.latLng(lat, lng), true);
      },
      err => { say(geoErrorMessage(err?.code)); },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  });
  addLocateControl(map, {
    label: 'Wyśrodkuj na mnie',
    onLocate: ll => { warnIfOutsideCity(ll.lat, ll.lng); },
    onError: msg => { say(msg); },
    onSetStart: ll => {
      if (!warnIfOutsideCity(ll.lat, ll.lng)) setPoint(ll, true);
    },
  });
} else {
  // aria-disabled zamiast disabled: przycisk zostaje w kolejności tabulatora,
  // a czytnik odczyta powód z aria-describedby (trwały tekst #locateHint)
  const btn = $('locateBtn');
  const hint = $('locateHint');
  hint.textContent = locateUnavailableReason(window.isSecureContext, !!navigator.geolocation);
  hint.hidden = false;
  btn.setAttribute('aria-disabled', 'true');
  btn.setAttribute('aria-describedby', 'locateHint');
  btn.removeAttribute('title');
}

/**
 * Jedna obsługa schowka dla „Kopiuj link" i „Kopiuj zaproszenie" (Z-060, Z-071).
 * Gdy kopiowanie zawiedzie (HTTP, iframe, odmowa), tekst zostaje w trwałym polu
 * #shareText, zaznaczony do Ctrl+C — nie znika razem z etykietą przycisku.
 * @param {string} text
 * @param {{btn:HTMLElement, label:string, fieldLabel:string, failText:string, okText?:string}} o
 */
async function copyText(text, { btn, label, fieldLabel, failText, okText }) {
  const ta = $('shareText');
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Skopiowano ✓';
    ta.hidden = true;
    if (okText) announce(okText);
  } catch {
    ta.setAttribute('aria-label', fieldLabel);
    ta.value = text;
    ta.hidden = false;
    ta.focus();
    ta.select();
    say(failText);
  }
  setTimeout(() => { btn.textContent = label; }, 2000);
}

$('shareBtn').addEventListener('click', () => copyText(location.href, {
  btn: $('shareBtn'), label: 'Kopiuj link',
  fieldLabel: 'Link do tego widoku do skopiowania',
  failText: 'Nie udało się skopiować automatycznie — adres jest zaznaczony w polu, naciśnij Ctrl+C.',
}));

// Eksport stref do GeoJSON (Z-008): źródłem są wektorowe obrysy z fazy
// „contours" — te same, które rysuje mapa. Zero zależności: Blob + <a download>.
let exportContours = null;
const EXPORT_LABEL = 'Pobierz strefy';

function setExportReady(contours) {
  exportContours = contours;
  const btn = $('exportBtn');
  btn.disabled = !contours;
  btn.title = contours ? '' : 'Najpierw przelicz zasięg';
}

$('exportBtn').addEventListener('click', async () => {
  const btn = $('exportBtn');
  if (!exportContours || btn.disabled) return;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = 'Przygotowuję plik…';
  // oddaj sterowanie, żeby etykieta zdążyła się narysować przed pracą
  await new Promise(r => setTimeout(r, 0));
  try {
    const now = warsawNow();
    const dayKey = state.mode === 'time' ? state.day : 'workday';
    const geo = zonesToGeoJSON(exportContours, {
      city: state.city,
      city_name: cityCfg().name,
      point: [state.point.lat, state.point.lng],
      point2: state.compare ? [state.point2.lat, state.point2.lng] : undefined,
      compare: state.compare,
      direction: state.direction,
      mode: state.mode,
      time: state.mode === 'time' ? fmtClock(state.timeMin) : null,
      day: state.mode === 'time' ? state.day : null,
      walk: state.walk,
      access: state.access,
      vehicles: Object.keys(state.veh).filter(k => state.veh[k]),
      cautious: state.safe,
      max_transfers: uiLimits().maxTransfers ?? undefined, // pominięte, gdy bez limitu
      max_walk_min: uiLimits().maxWalkMin ?? undefined,
      walk_pace_kmh: state.pace !== DEFAULT_PACE_KMH ? state.pace : undefined, // pominięte przy tempie domyślnym
      feed_date: cityMeta?.dates?.[dayKey] ?? null,
      generated: new Date().toISOString(),
    });
    const name = exportFileName(state, now.ymd);
    const url = URL.createObjectURL(new Blob([JSON.stringify(geo)], { type: 'application/geo+json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say(`Zapisano plik ${name}.`);
    btn.textContent = 'Pobrano ✓';
    setTimeout(() => { btn.textContent = EXPORT_LABEL; }, 2000);
  } catch (err) {
    console.error(err);
    say('Nie udało się przygotować pliku — spróbuj ponownie.');
    btn.textContent = EXPORT_LABEL;
  }
  btn.removeAttribute('aria-busy');
  btn.disabled = !exportContours;
});

// Wskazówka pierwszej wizyty (Z-009): niemodalna, bo showModal() robi resztę
// dokumentu inert i pasek zgody przestałby być klikalny.
function introSeen() {
  try { return localStorage.getItem('seen-intro'); } catch { return null; }
}
function refreshIntro() {
  $('intro').hidden = !shouldShowIntro({
    seen: introSeen(), consentPending: !$('consentBar').hidden, pointFromUrl,
  });
}
function dismissIntro() {
  $('intro').hidden = true;
  try { localStorage.setItem('seen-intro', '1'); } catch { /* bez pamięci pokaże się przy kolejnej wizycie */ }
}
$('introOk').addEventListener('click', dismissIntro);
$('introHelp').addEventListener('click', () => $('helpDialog').showModal());
// pasek zgody znika po decyzji — wtedy wskazówka może wejść (handler paska działa wcześniej)
for (const id of ['consentYes', 'consentNo']) $(id).addEventListener('click', refreshIntro);

{
  const dialog = $('helpDialog');
  $('helpBtn').addEventListener('click', () => dialog.showModal());
  $('helpClose').addEventListener('click', () => dialog.close());
  // klik w tło (backdrop) zamyka — cel kliknięcia jest wtedy samym <dialog>
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
}

$('collapseBtn').addEventListener('click', () => {
  const panel = $('panel');
  panel.classList.toggle('collapsed');
  const collapsed = panel.classList.contains('collapsed');
  document.body.classList.toggle('panel-collapsed', collapsed);
  $('collapseBtn').textContent = collapsed ? '+' : '−';
  $('collapseBtn').setAttribute('aria-label', collapsed ? 'Rozwiń panel' : 'Zwiń panel');
  $('collapseBtn').setAttribute('aria-expanded', String(!collapsed));
  // od razu, bez announce(): jego debounce 1 s dzieli licznik z podsumowaniem stref
  // i zgubiłby je; region czyszczony przed wstawieniem, żeby powtórka też była czytana
  const live = $('zoneSummary');
  live.textContent = '';
  setTimeout(() => {
    live.textContent = collapsed ? 'Panel zwinięty. Widać samą mapę i legendę.' : 'Panel rozwinięty.';
  }, 50);
});

// wysokość panelu -> --panel-h (offset zoomu i atrybucji na mobile); observer
// odpala się od razu po observe i łapie zwinięcie, zmianę treści, obrót ekranu
if (typeof ResizeObserver !== 'undefined') {
  let lastPanelH = -1;
  new ResizeObserver(() => {
    const h = Math.round($('panel').offsetHeight);
    if (h === lastPanelH) return;
    lastPanelH = h;
    document.documentElement.style.setProperty('--panel-h', h + 'px');
  }).observe($('panel'));
}

// --- zwijane sekcje panelu (Z-059) ---------------------------------------------
// Natywne <details>: otwieranie, klawiatura i stan dla czytnika robi przeglądarka.
// Tu tylko: pamięć stanu (jeden klucz localStorage, nic w adresie URL) i
// podsumowania w nagłówkach (czyste funkcje z uilogic.js).

const sectionPrefs = (() => {
  try { return parseSectionState(localStorage.getItem(PANEL_SECTIONS_KEY)); } catch { return {}; }
})();
const skipSave = new Set(); // sekcje otwarte automatycznie — nie zapisujemy tego jako wyboru użytkownika

for (const id of PANEL_SECTION_IDS) {
  const el = $(id);
  if (sectionPrefs[id] === true) el.open = true;
  el.addEventListener('toggle', () => {
    if (skipSave.delete(id)) return;
    sectionPrefs[id] = el.open;
    try { localStorage.setItem(PANEL_SECTIONS_KEY, serializeSectionState(sectionPrefs)); } catch { /* bez pamięci: układ domyślny */ }
  });
}

/** Otwiera sekcję bez zapisywania tego jako wyboru użytkownika (komunikat wymagający działania). */
function openSectionAuto(id) {
  const el = $(id);
  if (el.open) return;
  skipSave.add(id);
  el.open = true;
}

// domyślne = „gdybym wyszedł teraz” (sprzed stanu z linku), więc opcje z linku dostają znacznik
const initialDefaults = { timeMin: Math.floor(now.minutes / 5) * 5, day: startDay };
let feedYmd = null;     // data rozkładu wybranego typu dnia (yyyymmdd) — do nagłówka „Dane i kontakt"
let feedStale = false;  // rozkład po terminie ważności

/** Bieżące wartości ustawień w nagłówkach sekcji; `data-changed` + kropka dla odbiegających od domyślnych. */
function renderSections() {
  const views = {
    secTime: timeSectionSummary(state, initialDefaults),
    secAccess: accessSectionSummary({ walk: state.walk, access: state.access, groups: cityCfg().veh, veh: state.veh, pace: state.pace, ...uiLimits() }),
    secDelay: delaySectionSummary(state),
    secData: dataSectionSummary({ feedDate: feedYmd, stale: feedStale }),
  };
  for (const id of PANEL_SECTION_IDS) {
    const v = views[id];
    $(`${id}Sum`).textContent = v.text;
    $(id).toggleAttribute('data-changed', v.changed);
    $(id).querySelector('.sec-dot').hidden = !v.changed;
    $(`${id}Flag`).hidden = !v.changed;
  }
}

// --- legenda (zawsze widoczna, kompaktowa) -----------------------------------

{
  const bar = $('legendBar');
  const short = ['≤10', '20', '30', '45', '60', '60+'];
  BANDS.forEach((band, i) => {
    const cell = document.createElement('div');
    cell.className = 'legend-cell';
    cell.setAttribute('role', 'listitem');
    cell.setAttribute('aria-label', band.label);
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.setAttribute('aria-hidden', 'true');
    // swatch w tej samej przezroczystości, w jakiej strefa leży na mapie
    sw.style.background = band.color;
    sw.style.opacity = ZONE_ALPHA;
    const label = document.createElement('span');
    label.textContent = short[i];
    cell.append(sw, label);
    bar.appendChild(cell);
  });
}

// --- tabela statystyk ---------------------------------------------------------

function renderStats(rows, showArea) {
  $('areaHead').hidden = !showArea;
  const body = $('statsBody');
  body.innerHTML = '';
  for (const row of rows) {
    const tr = document.createElement('tr');

    const tdZone = document.createElement('td');
    const cell = document.createElement('span');
    cell.className = 'zone-cell';
    const sw = document.createElement('span');
    sw.className = 'swatch';
    sw.setAttribute('aria-hidden', 'true');
    sw.style.background = row.color;
    sw.style.opacity = ZONE_ALPHA;
    cell.append(sw, row.label);
    tdZone.appendChild(cell);
    tr.appendChild(tdZone);

    const tdDist = document.createElement('td');
    tdDist.className = 'num';
    tdDist.textContent = row.maxKm > 0 ? `${row.maxKm.toFixed(1)} km` : '—';
    tr.appendChild(tdDist);

    if (showArea) {
      const tdArea = document.createElement('td');
      tdArea.className = 'num';
      tdArea.textContent = row.areaPct == null ? '—'
        : row.areaPct >= 9.95 ? `${row.areaPct.toFixed(0)}%` : `${row.areaPct.toFixed(1)}%`;
      tr.appendChild(tdArea);
    }
    body.appendChild(tr);
  }
}

// --- silnik: Web Worker (albo wątek główny, gdy brak OffscreenCanvas) ----------

/**
 * Klient silnika o jednym interfejsie: `setCity`, `compute(params, onPhase)`,
 * `journey(latlng)`, `onWalkNet`. Domyślnie Web Worker — RAPTOR, fala po siatce
 * i obrysy (w GZM ~2 s) schodzą z wątku UI, więc mapa i panel reagują w trakcie
 * liczenia. Gdy przeglądarka nie ma OffscreenCanvas albo modułowych workerów,
 * ten sam `Engine` liczy w wątku głównym (jak dotąd).
 */
function createEngineClient() {
  const canWorker = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined'
    && !wantsMainEngine(location.search); // ?engine=main — tryb awaryjny do testów
  if (canWorker) {
    try { return createWorkerClient(); } catch (err) { console.warn('Worker niedostępny — liczę w wątku głównym:', err); }
  }
  return createDirectClient();
}

function createDirectClient() {
  const client = { onWalkNet: null, kind: 'direct' };
  const eng = new Engine({
    createCanvas: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
    onWalkNet: city => client.onWalkNet?.(city),
  });
  client.setCity = (city, cfg) => eng.setCity(city, cfg);
  client.compute = (params, onPhase) => eng.compute(params, onPhase);
  client.journey = async latlng => eng.journey(latlng);
  client.journeyToStop = async stop => eng.journeyToStop(stop);
  client.stopIndex = dayKey => eng.stopIndex(dayKey);
  return client;
}

function createWorkerClient() {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const pending = new Map(); // id -> {onPhase, resolve, reject}
  let nextId = 1;
  const client = { onWalkNet: null, kind: 'worker' };
  worker.onmessage = e => {
    const m = e.data;
    if (m.type === 'walknet') { client.onWalkNet?.(m.city); return; }
    if (m.type === 'diag') { report(m.record); return; } // bez id — przed pending.get
    const p = pending.get(m.id);
    if (!p) return;
    if (m.type === 'result') { p.onPhase(m); return; }
    pending.delete(m.id);
    if (m.type === 'error' || m.message) p.reject(new Error(m.message));
    else if (m.type === 'city') p.resolve(m.ok);
    else if (m.type === 'journey') p.resolve(m.result);
    else if (m.type === 'stops') p.resolve(m.index);
    else p.resolve();
  };
  worker.onerror = err => {
    // worker padł (np. brak pliku, błąd modułu) — wszystkie oczekujące
    // wywołania kończą się błędem, a UI przełącza się na wątek główny
    console.error('Worker:', err.message ?? err);
    report({ src: 'worker', msg: err.message ?? 'błąd workera', at: locate(err.filename, err.lineno, err.colno) });
    for (const p of pending.values()) p.reject(new Error('Worker: ' + (err.message ?? 'błąd')));
    pending.clear();
    client.broken = true;
    client.onBroken?.();
  };
  const call = (msg, onPhase) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { onPhase, resolve, reject });
    worker.postMessage({ ...msg, id });
  });
  client.setCity = (city, cfg) => call({ type: 'city', city, cfg });
  client.compute = (params, onPhase) => call({ type: 'compute', params }, onPhase);
  client.journey = latlng => call({ type: 'journey', latlng });
  client.journeyToStop = stop => call({ type: 'journeyStop', stop });
  client.stopIndex = dayKey => call({ type: 'stops', dayKey });
  return client;
}

let engine = createEngineClient();
let cityReady = false; // silnik ma geometrię bieżącego miasta — można liczyć

function attachEngine() {
  engine.onWalkNet = city => { if (city === state.city && cityReady) recompute(); };
  engine.onBroken = () => {
    engine = createDirectClient();
    attachEngine();
    loadCityAssets();
  };
}
attachEngine();

// --- dymek z trasą (prawy klik / przytrzymanie) --------------------------------

let journeyPopup = null; // {popup, latlng, byKey, stop, j} — otwarty dymek, odświeżany po przeliczeniu; stop ≠ null = dymek spotkania (Z-071)

const mapEl = map.getContainer();
const mapKeyHint = $('mapKeyHint');
const mapKeyStatus = $('mapKeyStatus');
mapEl.setAttribute('role', 'group');
mapEl.setAttribute('aria-label', MAP_ARIA_LABEL);
mapEl.setAttribute('aria-describedby', 'mapZoneDesc'); // opis stref na żądanie (osobny od regionu #zoneSummary)
mapKeyHint.textContent = MAP_KEY_HINT;
mapEl.addEventListener('blur', () => { mapKeyHint.textContent = MAP_KEY_HINT; });

/** Komunikat z klawiatury: widoczny przy fokusie na mapie i czytany przez czytnik. */
function mapKeyNote(text) {
  mapKeyHint.textContent = text;
  mapKeyStatus.textContent = '';
  setTimeout(() => { mapKeyStatus.textContent = text; }, 50);
}

/** Fokus na dymku trasy otwartym z klawiatury (Leaflet sam nie przenosi fokusu do dymka). */
function focusJourneyPopup(popup) {
  const box = popup.getElement()?.querySelector('.journey');
  if (!box) return;
  box.tabIndex = -1;
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Opis trasy');
  box.focus({ preventScroll: true });
}

/**
 * Trasa dla dymku: do klikniętego miejsca (`engine.journey`) albo — w trybie
 * spotkania — do ZADANEGO przystanku z listy (`engine.journeyToStop`, Z-071).
 * Jedno miejsce wyboru, więc otwarcie i odświeżenie dymka nie rozjadą się.
 */
const askJourney = (latlng, stop) => (stop != null ? engine.journeyToStop(stop) : engine.journey(latlng));

/**
 * Wspólna ścieżka prawego kliku, przytrzymania, klawisza Enter i wyboru
 * przystanku spotkania: dymek z opisem trasy + linia na mapie. To jeden dymek
 * dla wszystkich — przystanek spotkania dokłada do niego tylko nagłówek i
 * przycisk zaproszenia (patrz `journeyHtml`), bo osobny dymek z tymi samymi
 * trasami dublowałby ścieżkę otwierania, zamykania, odświeżania i fokusu.
 * `byKey` — otwarcie z klawiatury: fokus idzie do dymka, a Esc albo zamknięcie
 * oddaje go mapie (dla spotkania: pozycji listy); Leaflet nie obsługuje Esc,
 * gdy fokus jest poza kontenerem, więc robi to nasz keydown na dymku.
 */
async function openJourney(latlng, byKey = false, stop = null) {
  if (!cityReady) { if (byKey) mapKeyNote('Trwa wczytywanie danych miasta'); return; }
  let j = null;
  try { j = await askJourney(latlng, stop); } catch (err) { console.error(err); }
  if (!j) { if (byKey) mapKeyNote('Brak trasy do tego miejsca'); return; }
  const popup = L.popup({ maxWidth: 300 }).setLatLng(latlng).setContent(journeyHtml(j)).openOn(map);
  journeyPopup = { popup, latlng, byKey, stop, j };
  journeyLayer.setShapes(journeyShapes(j));
  popup.getElement()?.addEventListener('click', onJourneyPopupClick);
  if (byKey) {
    popup.getElement()?.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.stopPropagation(); map.closePopup(); }
    });
    focusJourneyPopup(popup);
  }
}

/** „Kopiuj zaproszenie" w dymku spotkania: tekst z tych samych czasów, które dymek pokazuje. */
function onJourneyPopupClick(e) {
  const btn = e.target.closest?.('.invite-btn');
  const j = journeyPopup?.j;
  if (!btn || !j?.persons) return;
  copyText(meetInviteText({
    name: j.targetName, aMin: j.persons[0].totalMin, bMin: j.persons[1].totalMin,
    mode: state.mode, timeMin: state.timeMin, day: state.day, url: location.href,
  }), {
    btn, label: INVITE_LABEL,
    fieldLabel: 'Zaproszenie do skopiowania',
    failText: 'Nie udało się skopiować automatycznie — zaproszenie jest zaznaczone w polu, naciśnij Ctrl+C.',
    okText: 'Zaproszenie skopiowane do schowka.',
  });
}

map.on('contextmenu', e => {
  e.originalEvent.preventDefault();
  openJourney({ lat: e.latlng.lat, lng: e.latlng.lng });
});

// Klawiatura (Z-073): Tab na mapę, strzałki ustawiają środek, Enter pyta o trasę.
mapEl.addEventListener('keydown', e => {
  if (!isJourneyKey(e)) return;
  e.preventDefault();
  const c = map.getCenter();
  openJourney({ lat: c.lat, lng: c.lng }, true);
});

// Linia jest graficznym odpowiednikiem dymka, więc ginie razem z nim (zamknięcie
// Esc, klik w mapę, otwarcie innego dymka). Otwarcie nowego dymka trasy zamyka
// poprzedni PRZED ustawieniem journeyPopup, więc czyści starą linię, a nową
// rysuje dopiero po tym.
map.on('popupclose', e => {
  if (journeyPopup && e.popup === journeyPopup.popup) {
    const { byKey, stop } = journeyPopup;
    const popupEl = e.popup.getElement();
    journeyPopup = null;
    journeyLayer.clear();
    // dymek z klawiatury oddaje fokus mapie, o ile nikt go już nie przejął
    // (przy animacji zanikania węzeł dymka jeszcze żyje, więc sprawdzamy i jego)
    const active = document.activeElement;
    if (byKey && (!active || active === document.body || popupEl?.contains(active))) {
      // dymek spotkania wrócił z listy, więc tam oddaje fokus
      const row = stop != null ? $('meetBox').querySelector('.meet-row[aria-current="true"]') : null;
      (row ?? mapEl).focus({ preventScroll: true });
    }
  }
});

/** Linie do narysowania z wyniku `Engine.journey`: A/B w porównaniu, inaczej jedna. */
function journeyShapes(j) {
  if (j.kind === 'single') return j.shape?.length ? [{ shape: j.shape, variant: 'single' }] : [];
  if (j.kind === 'compare') {
    return j.persons.map((p, i) => ({ shape: p.shape, variant: i === 0 ? 'a' : 'b' })).filter(it => it.shape?.length);
  }
  return []; // „tylko pieszo" i poza zasięgiem: nic nie rysujemy
}

/**
 * Po przeliczeniu otwarty dymek dostaje świeżą trasę zamiast znikać —
 * dotąd dociągnięcie grafu ulic kilka sekund po starcie zamykało dymek,
 * który użytkownik właśnie czytał.
 */
async function refreshJourneyPopup() {
  const jp = journeyPopup;
  if (!jp || !jp.popup.isOpen()) { journeyPopup = null; return; }
  let j = null;
  try { j = await askJourney(jp.latlng, jp.stop); } catch { /* bez dymka */ }
  if (journeyPopup !== jp || !jp.popup.isOpen()) return;
  if (!j) { map.closePopup(); journeyPopup = null; journeyLayer.clear(); return; }
  const hadFocus = jp.byKey && jp.popup.getElement()?.contains(document.activeElement);
  jp.j = j;
  jp.popup.setContent(journeyHtml(j));
  journeyLayer.setShapes(journeyShapes(j));
  if (hadFocus) focusJourneyPopup(jp.popup); // setContent zrzuca fokus z podmienionego węzła
}

const INVITE_LABEL = 'Kopiuj zaproszenie';
const JOURNEY_NOTE = 'Linia jest uproszczona: łączy przystanki w linii prostej i nie pokazuje dokładnego przebiegu ulic.';
const VEH_ICON = { 900: '🚊', 0: '🚊', 700: '🚌', 3: '🚌', 800: '🚎', 11: '🚎', 1: '🚇', 2: '🚆' };

/**
 * Ikony dwóch skrajnych etapów podróży. Rower ma ten, kto podróż zaczyna:
 * przy kierunku „z miejsca" jest to punkt użytkownika, przy „do miejsca" —
 * miejsce kliknięte na mapie. Drugi koniec dostaje rower tylko wtedy, gdy
 * jedzie w pojeździe; w wariancie „zostaje na przystanku" idzie się pieszo.
 * Przesiadki w trakcie podróży są zawsze piesze (patrz README).
 */
function accessIcons() {
  return accessIconsFor(state.access, state.direction);
}

/** Lista etapów trasy jako HTML (etapy z nazwami przystanków — patrz Engine.describeLegs). */
function legsHtml(legs, walkMin, targetName) {
  const direction = state.direction;
  const icons = accessIcons();
  const items = [];
  for (const leg of legs) {
    if (leg.kind === 'access') {
      const min = Math.round(leg.durSec / 60);
      if (min >= 1) {
        items.push(direction === 'from'
          ? `${icons.atPoint} ${min} min do przystanku ${esc(leg.stopName)}`
          : `${icons.atPoint} ${min} min od przystanku ${esc(leg.stopName)} do celu`);
      }
    } else if (leg.kind === 'walk') {
      const min = Math.max(1, Math.round(leg.durSec / 60));
      items.push(leg.fromName === leg.toName
        ? `🚶 przesiadka (${min} min)`
        : `🚶 ${min} min do: ${esc(leg.toName)}`);
    } else {
      const icon = VEH_ICON[leg.route.t] ?? '🚌';
      const times = leg.depSec != null
        ? ` · ${HHMM(leg.depSec)}–${HHMM(leg.arrSec)}`
        : ` · ${Math.round(leg.durSec / 60)} min`;
      items.push(`${icon} <strong>${esc(leg.route.n)}</strong>: ${esc(leg.fromName)} → ${esc(leg.toName)}${times}`);
    }
  }
  // spacer między klikniętym miejscem a przystankiem docelowym
  const wm = Math.round(walkMin);
  if (wm >= 1) {
    const walkItem = direction === 'from'
      ? `${icons.atTarget} ${wm} min do celu`
      : `${icons.atTarget} ${wm} min do przystanku ${esc(targetName)}`;
    if (direction === 'from') items.push(walkItem);
    else items.unshift(walkItem);
  }
  return '<ol>' + items.map(i => `<li>${i}</li>`).join('') + '</ol>';
}

function journeyHeader(totalMin) {
  let extra = '';
  if (state.mode === 'time') {
    const clock = state.direction === 'from'
      ? `przyjazd ok. ${HHMM(state.timeMin * 60 + totalMin * 60)}`
      : `wyjście ok. ${HHMM(state.timeMin * 60 - totalMin * 60)}`;
    extra = ` <span class="muted">(${clock})</span>`;
  } else {
    extra = ' <span class="muted">(bez czekania)</span>';
  }
  return `<h4>≈ ${Math.round(totalMin)} min${extra}</h4>`;
}

/** Zastrzeżenie pod listą etapów, gdy na mapie jest schematyczna linia. */
function shapeNote(has) {
  return (Array.isArray(has) ? has.length : has)
    ? `<p class="muted journey-note">${JOURNEY_NOTE}</p>` : '';
}

/** HTML dymka z wyniku `Engine.journey`. */
function journeyHtml(j) {
  const unreach = why => `<div class="journey"><h4>Poza zasięgiem</h4><span class="muted">${esc(why)}</span></div>`;
  if (j.kind === 'walkOnly') {
    // tryb „tylko pieszo": brak przystanków i etapów, czas wprost z fali po lądzie
    if (j.sec == null || j.sec / 60 > 90) return unreach(j.why ?? 'Spacer zająłby ponad 90 minut.');
    const who = state.compare ? ' (wolniejsza osoba)' : '';
    return `<div class="journey">${journeyHeader(j.sec / 60)}<ol><li>🚶 ${Math.round(j.sec / 60)} min pieszo${who}</li></ol></div>`;
  }
  if (j.kind === 'unreach') return unreach(j.reason);
  if (j.kind === 'single') {
    return `<div class="journey">${journeyHeader(j.total)}${j.legs ? legsHtml(j.legs, j.walkMin, j.targetName) : ''}${shapeNote(j.shape)}</div>`;
  }
  // dymek spotkania (j.stop): nazwa przystanku i ten sam opis czasu co na karcie
  const meet = j.stop != null;
  const parts = j.persons.map((p, i) => {
    const [cls, name] = i === 0 ? ['dot-a', 'Punkt niebieski'] : ['dot-b', 'Punkt pomarańczowy'];
    return `<div class="person"><span class="dot ${cls}"></span>${name} · ≈ ${Math.round(p.totalMin)} min</div>`
      + (p.legs ? legsHtml(p.legs, j.walkMin, j.targetName) : '<span class="muted">brak trasy</span>');
  });
  const head = meet
    ? `<h4>${esc(j.targetName)}</h4><p class="muted journey-sub">${esc(meetRowText({ aMin: j.persons[0].totalMin, bMin: j.persons[1].totalMin, meetMin: j.total }, { mode: state.mode }).head)}</p>`
    : `<h4>Wspólny czas: ≈ ${Math.round(j.total)} min</h4>`;
  const invite = meet ? `<button type="button" class="share-btn invite-btn">${INVITE_LABEL}</button>` : '';
  return `<div class="journey">${head}${parts.join('')}${shapeNote(j.persons.some(p => p.shape?.length))}${invite}</div>`;
}

// --- miejsce spotkania (Z-004) -------------------------------------------------

/**
 * Wynik fazy „zones" z obu rankingami (jak `exportContours`): zmiana kryterium
 * tylko przerysowuje kartę i pinezki, bez przeliczania.
 */
let lastMeet = null;
let meetSel = 0; // indeks zaznaczonej pozycji na bieżącej liście
const meetLayer = L.layerGroup().addTo(map);

function meetPinIcon(n, selected, name) {
  return L.divIcon({
    className: 'meet-pin-wrap',
    iconSize: [44, 44], // pole trafienia 44x44 (var(--tap)); widoczny kwadrat 26 px
    iconAnchor: [22, 22],
    html: `<span class="meet-pin${selected ? ' selected' : ''}">${n}</span>`
      + (selected ? `<span class="meet-pin-label">${esc(name)}</span>` : ''),
  });
}

/** Stan komunikatu karty (liczenie / błąd / brak wyniku); pinezki znikają. */
function showMeetMsg(text, busy = false) {
  meetLayer.clearLayers();
  $('meetBox').hidden = false;
  $('meetBox').setAttribute('aria-busy', String(busy));
  $('meetMsg').textContent = text;
  $('meetMsg').hidden = false;
  $('meetMain').hidden = true;
  $('meetNote').hidden = true;
  $('meetRest').hidden = true;
  $('meetMoreBtn').hidden = true;
}

function meetRowHtml(c, i, crit) {
  const t = meetRowText(c, { mode: state.mode, crit });
  return `<button type="button" class="meet-row" data-i="${i}" aria-label="${esc(t.label)}"${i === meetSel ? ' aria-current="true"' : ''}>`
    + `<span class="meet-num" aria-hidden="true">${i + 1}</span>`
    + `<span class="meet-name"><b>${esc(c.name)}</b><span class="meet-sub">${esc(t.sub)}</span></span>`
    + `<span class="meet-times" aria-hidden="true"><span><i class="dot dot-a"></i>${Math.round(c.aMin)} min</span><span><i class="dot dot-b"></i>${Math.round(c.bMin)} min</span></span></button>`;
}

/** Rysuje kartę i pinezki z `lastMeet` dla `state.meetCrit`; bez wyniku chowa kartę. */
function renderMeet() {
  meetLayer.clearLayers();
  const box = $('meetBox');
  if (!state.meet || !state.compare || !point2Chosen) { box.hidden = true; return; }
  if (isWalkOnly()) { showMeetMsg(meetEmptyText({ walkOnly: true })); return; }
  const meet = lastMeet;
  if (!meet) { box.hidden = true; return; }
  const crit = state.meetCrit;
  const list = meet[crit] ?? [];
  if (!meet.bothCount || !list.length) {
    showMeetMsg(meetEmptyText({ bothCount: 0, walkOnly: false, ...uiLimits() }));
    return;
  }
  if (meetSel >= list.length) meetSel = 0;
  box.hidden = false;
  box.setAttribute('aria-busy', 'false');
  $('meetTitle').textContent = meetHeading(state.direction);
  $('meetMsg').hidden = true;
  $('meetMain').hidden = false;
  $('meetTop').innerHTML = `<li>${meetRowHtml(list[0], 0, crit)}</li>`;
  const rest = list.slice(1);
  $('meetRestList').innerHTML = rest.map((c, k) => `<li>${meetRowHtml(c, k + 1, crit)}</li>`).join('');
  const more = $('meetMoreBtn');
  more.hidden = !rest.length;
  more.textContent = `+${rest.length}`;
  more.setAttribute('aria-label', `Pokaż pozostałe miejsca: ${rest.length}`);
  if (!rest.length) $('meetRest').hidden = true;
  more.setAttribute('aria-expanded', String(!$('meetRest').hidden));
  $('meetWindow').textContent = meetWindowNote({ windowMin: meet.windowMin, crit });
  const note = crit === 'fair' ? meetFasterNote({
    meetMin: list[0].meetMin, bestMaxMin: meet.bestMaxMin, bestName: meet.fastest?.name,
  }) : '';
  $('meetNote').textContent = note;
  $('meetNote').hidden = !note;
  list.forEach((c, i) => {
    const pin = L.marker([c.lat, c.lon], {
      icon: meetPinIcon(i + 1, i === meetSel, c.name), title: c.name, alt: c.name,
      keyboard: true, riseOnHover: true, zIndexOffset: i === meetSel ? 1000 : 500,
    });
    pin.on('click', ev => selectMeet(i, true, !ev.originalEvent?.detail));
    meetLayer.addLayer(pin);
  });
}

/**
 * Zaznacza pozycję; `go` przesuwa mapę na przystanek i otwiera dymek z trasami
 * obu osób (ten sam co dymek trasy — patrz `openJourney`). `byKey` — wybór
 * z klawiatury: fokus przejdzie do dymka.
 */
function selectMeet(i, go, byKey = false) {
  const list = lastMeet?.[state.meetCrit];
  if (!list?.[i]) return;
  meetSel = i;
  renderMeet();
  if (!go) return;
  const c = list[i];
  map.setView([c.lat, c.lon], Math.max(map.getZoom(), 14), { animate: !prefersReducedMotion() });
  openJourney({ lat: c.lat, lng: c.lon }, byKey, c.stop);
}

$('meetBox').addEventListener('click', e => {
  const row = e.target.closest('.meet-row');
  if (!row) return;
  selectMeet(+row.dataset.i, true, e.detail === 0); // detail 0 = Enter/Spacja na przycisku
  // przerysowanie podmienia przyciski — focus wraca na wybraną pozycję
  $('meetBox').querySelector('.meet-row[aria-current="true"]')?.focus();
});
$('meetMoreBtn').addEventListener('click', () => {
  const rest = $('meetRest');
  rest.hidden = !rest.hidden;
  $('meetMoreBtn').setAttribute('aria-expanded', String(!rest.hidden));
});
for (const el of document.querySelectorAll('input[name="mcrit"]')) {
  el.addEventListener('change', () => {
    state.meetCrit = el.value === 'sum' ? 'sum' : 'fair';
    meetSel = 0;
    updateUrl(); // recompute tu nie wołamy, a adres ma pamiętać kryterium
    renderMeet();
    const list = lastMeet?.[state.meetCrit];
    if (list?.length) announce(meetSummaryText({ heading: meetHeading(state.direction), list, bothCount: lastMeet.bothCount }));
  });
}

// --- przeliczanie -------------------------------------------------------------

let computeSeq = 0;

/** Czytelny opis bieżącego widoku do paska statusu. */
/**
 * Komunikat dla czytników ekranu (#zoneSummary, Z-045): z opóźnieniem 1 s od
 * ostatniego wywołania, żeby seria przeliczeń (suwak godziny, przeciąganie
 * markera) dała jeden komunikat. Region czyszczony przed wstawieniem tekstu —
 * inaczej czytnik pomija identyczny komunikat powtórzony drugi raz.
 */
let announceTimer = 0;
function cancelAnnounce() { clearTimeout(announceTimer); }
function announce(text) {
  cancelAnnounce();
  announceTimer = setTimeout(() => {
    const el = $('zoneSummary');
    el.textContent = '';
    setTimeout(() => { el.textContent = text; }, 50);
  }, 1000);
}

function statusText(walkOnly) {
  return statusLine({
    walkOnly, compare: state.compare, direction: state.direction, mode: state.mode, safe: state.safe,
    meet: state.meet && point2Chosen,
    limits: limitsSummary(uiLimits()),
    whenTime: `${DAY_LABELS[state.day]}, ${$('timeInput').value}`,
  });
}

/**
 * Przeliczenie w silniku. Wynik przychodzi w dwóch fazach: raster + koła
 * + statystyki (szybko), potem obrysy wektorowe. Nowsze żądanie unieważnia
 * starsze (`computeSeq`) — spóźnione fazy są ignorowane.
 */
async function recompute() {
  renderSections(); // nagłówki sekcji pokazują bieżące ustawienia także w trakcie wczytywania miasta
  if (!cityReady) return; // loadCityAssets uruchomi przeliczenie, gdy miasto będzie gotowe
  const seq = ++computeSeq;
  const t0 = performance.now();
  setExportReady(null); // niegotowy do końca fazy „contours"
  $('shareText').hidden = true; // pole awaryjnego linku pokazywałoby nieaktualny adres
  updateUrl();
  const status = $('status');
  cancelAnnounce(); // nie ogłaszamy „Obliczam zasięg…" ani wyniku poprzedniego przeliczenia
  status.textContent = 'Obliczam zasięg…';
  $('clearLimits').hidden = true;
  const walkOnly = isWalkOnly();
  const wantMeet = state.meet && state.compare && point2Chosen;
  lastMeet = null;
  if (wantMeet && !walkOnly) showMeetMsg('Szukamy miejsca spotkania…', true); else renderMeet();
  syncModeUi();
  const lim = engineLimits(limitCtx());
  const types = allowedTypes();
  const params = {
    city: state.city,
    dayKey: state.mode === 'time' ? state.day : 'workday', // tryb ogólny zawsze na dniu roboczym
    direction: state.direction,
    walk: state.walk,
    access: state.access,
    pace: state.pace,
    mode: state.mode,
    timeMin: state.timeMin,
    types: types ? [...types] : null,
    cautious: state.safe,
    maxTransfers: lim.maxTransfers,
    maxWalkSec: lim.maxWalkSec,
    walkOnly,
    compare: state.compare,
    meet: wantMeet,
    point: { lat: state.point.lat, lng: state.point.lng },
    point2: { lat: state.point2.lat, lng: state.point2.lng },
    stats: state.stats && !state.compare,
  };
  try {
    await engine.compute(params, msg => {
      if (seq !== computeSeq) return; // w międzyczasie przyszło nowsze zapytanie
      if (msg.phase === 'zones') {
        zoneLayer.update({
          grid: msg.image ? { canvas: msg.image, ...msg.bbox } : null,
          zones: msg.zones,
          contours: null,
        });
        if (msg.stats) renderStats(msg.stats, state.walk || walkOnly);
        // pusta izochrona przy limicie to poprawny wynik (kanał #status, nie diagnostyka)
        const ul = uiLimits();
        const empty = msg.reachable === 0 && !walkOnly;
        const limitText = empty ? emptyResultText({ reachable: 0, ...ul }) : null;
        status.textContent = empty
          ? (limitText ?? 'Brak przystanków w zasięgu — wybierz punkt bliżej miasta.')
          : statusText(walkOnly);
        $('clearLimits').hidden = !limitText;
        const zoneArgs = {
          statusText: statusText(walkOnly), city: cityCfg().name, reachable: msg.reachable,
          walkOnly, compare: state.compare, stats: msg.stats, showArea: state.walk || walkOnly, ...ul,
        };
        announce(zoneSummaryText(zoneArgs));
        // opis mapy na żądanie: ta sama treść bez podpowiedzi, od razu (bez opóźnienia ogłoszenia)
        const zoneDesc = zoneSummaryText({ ...zoneArgs, hint: false });
        $('mapZoneDesc').textContent = zoneDesc;
        if (wantMeet) {
          lastMeet = msg.meet;
          meetSel = 0;
          renderMeet();
          // brak wspólnego przystanku przy limitach: jedyne wyjście to ich zdjęcie
          if (msg.meet && !msg.meet.bothCount && (ul.maxTransfers != null || ul.maxWalkMin != null)) $('clearLimits').hidden = false;
          const line = msg.meet ? meetSummaryText({ heading: meetHeading(state.direction), list: msg.meet[state.meetCrit], bothCount: msg.meet.bothCount }) : '';
          if (line) announce(`${statusText(walkOnly)} ${line}`);
          // opis mapy na żądanie obejmuje też znaczniki spotkania
          $('mapZoneDesc').textContent = mapZoneDescText(zoneDesc, line);
        }
        refreshJourneyPopup();
        if (shouldVibrate({
          supported: typeof navigator.vibrate === 'function',
          reduceMotion: prefersReducedMotion(),
          elapsedMs: performance.now() - t0,
          // brak API (undefined) nie blokuje; Chrome blokuje vibrate bez aktywacji i loguje interwencję
          userActivated: navigator.userActivation?.hasBeenActive,
        })) navigator.vibrate(20);
      } else if (msg.phase === 'contours') {
        zoneLayer.update({ contours: msg.contours });
        setExportReady(msg.contours);
      }
    });
  } catch (err) {
    console.error(err);
    if (seq === computeSeq) {
      status.textContent = loadErrorMessage(navigator.onLine, 'Błąd wczytywania danych rozkładowych.');
      if (wantMeet) showMeetMsg('Nie udało się wyznaczyć miejsca spotkania. Spróbuj ponownie.');
      announce(status.textContent);
    }
  }
}

// --- miasto: zasoby (geometria, statystyki, stopka) i przełączanie -------------

function renderCredits() {
  $('creditsLinks').innerHTML = cityCfg().credits
    .map(c => `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.label)}</a>`)
    .join(' · ');
}

/** Dzisiejsza data (Europa/Warszawa) jako yyyymmdd — do porównania z datami z meta.json. */
const todayKey = () => warsawNow().ymd;

let cityMeta = null;       // meta bieżącego miasta (null: brak albo jeszcze się wczytuje)
let cityMetaReady = false; // applyMeta już zadziałało dla bieżącego miasta

/**
 * Stopka (data wybranego typu dnia, dopisek o reżimie) i komunikat #dayNote.
 * Wołana z applyMeta i przy zmianie typu dnia — bez ponownego pobierania meta.
 * Domyślny typ dnia: z dnia tygodnia, w święto niedzielny (defaultDayType);
 * ?day= w adresie wygrywa, ręczna zmiana zostaje (automat działa tylko na starcie).
 */
function renderDayInfo() {
  if (!cityMetaReady) return;
  const today = warsawNow();
  const n = dayDataNotice(cityMeta, state.day, today.ymd);
  const view = dayInfoView(n, { day: state.day, todayDay, mode: state.mode });
  feedYmd = n.date ?? null;
  $('feedDate').textContent = view.feedDate;
  $('feedDateNote').textContent = view.feedDateNote;

  const note = $('dayNote');
  // nowy komunikat (np. wyjaśnienie automatycznej niedzieli) otwiera swoją sekcję — raz na nowy tekst
  if (view.text && view.text !== note.dataset.shown) openSectionAuto('secTime');
  note.dataset.shown = view.text;
  note.textContent = view.text;
}

/**
 * Metadane builda → stopka, ostrzeżenie o nieaktualnym rozkładzie i lista
 * typów dnia. Rozkład ma termin ważności (`feedEndDate`); po jego minięciu
 * wyniki pochodzą ze starego (np. wakacyjnego) rozkładu i trzeba to powiedzieć
 * wprost. Typ dnia, którego build nie wygenerował (np. feed za krótki, żeby
 * trafić w weekend), jest wyłączany w selektorze zamiast kończyć się błędem
 * albo starym plikiem z poprzedniego builda.
 */
function applyMeta(meta) {
  const dates = meta?.dates ?? {};
  const end = fmtDate(meta?.feedEndDate);
  $('feedEnd').textContent = end ?? '—';

  const stale = !!meta?.feedEndDate && meta.feedEndDate < todayKey();
  feedStale = stale;
  const warn = $('dataWarn');
  warn.hidden = !stale;
  warn.textContent = stale
    ? `Uwaga: rozkład tego miasta jest nieaktualny (ważny do ${end}). Wyniki mogą odbiegać od dzisiejszych kursów.`
    : '';

  // typy dnia: bez meta nie wiemy nic → wszystko dozwolone (jak dotąd)
  const available = meta ? DAY_KEYS.filter(k => dates[k]) : DAY_KEYS.slice();
  const sel = $('daySelect');
  for (const opt of sel.options) opt.disabled = !available.includes(opt.value);
  if (available.length && !available.includes(state.day)) {
    state.day = available.includes('workday') ? 'workday' : available[0];
    sel.value = state.day;
  }
  cityMeta = meta;
  cityMetaReady = true;
  renderDayInfo();
  renderDelayCoverage();
  renderSections();
}

/** Stan pokrycia profilami opóźnień bieżącego miasta (kontrakt: delayCoverage w data.js). */
const coverage = () => delayCoverage(cityMeta, cityCfg());

/**
 * Stopka: ile linii ma profile opóźnień. Ułamek „N z M", nigdy procent —
 * przy feedach zbiorczych M obejmuje też koleje. Stan `unknown` (stare meta.json
 * bez pola): wpis ukryty, stopka wygląda jak dawniej.
 */
function renderDelayCoverage() {
  const text = delayCoverageText(coverage());
  $('delayCoverage').textContent = text;
  $('delayCoverageRow').hidden = !text;
  renderSafeNote();
}

/**
 * Podpowiedź pod przełącznikiem trybu ostrożnego (tylko gdy włączony). Przy
 * stanie `unknown` milczy o pokryciu. Kierunek „do miejsca" dostaje zawsze
 * szacunek — router.js wyłącza profile dla direction === 'to'.
 */
function renderSafeNote() {
  $('safeNote').textContent = safeNoteText({ safe: state.safe, coverage: coverage(), direction: state.direction });
}

/**
 * Wczytuje miasto: meta + maska wody dla mapy (małe pliki, wątek główny),
 * geometria siatki i graf ulic w silniku. Pierwsze rysowanie po geometrii,
 * drugie — gdy silnik zgłosi graf ulic (`onWalkNet`).
 */
async function loadCityAssets() {
  const key = state.city;
  cityReady = false;
  $('areaHead').textContent = cityCfg().areaLabel;
  renderCredits();
  renderVehControls();
  cityMeta = null;
  cityMetaReady = false;
  feedYmd = null;
  feedStale = false;
  $('dayNote').dataset.shown = '';
  renderSections();
  $('feedDate').textContent = '…';
  $('feedDateNote').textContent = '';
  $('dayNote').textContent = '';
  $('delayCoverage').textContent = '';
  $('delayCoverageRow').hidden = true;
  $('feedEnd').textContent = '…';
  $('status').textContent = 'Wczytuję dane miasta…';

  // loadery zwracają null przy braku pliku/błędzie — nic tu nie rzuca
  const [meta, water] = await Promise.all([loadMeta(key), loadWater(key)]);
  if (state.city !== key) return; // w międzyczasie zmieniono miasto
  applyMeta(meta);
  zoneLayer.setWater(water ?? { polys: [], lines: [] });
  try {
    const ok = await engine.setCity(key, cityCfg());
    if (!ok || state.city !== key) return;
  } catch (err) {
    console.error(err);
    report({ src: 'app', msg: err?.message ?? String(err), ctx: { phase: 'city' } });
    if (state.city === key) {
      $('status').textContent = loadErrorMessage(navigator.onLine, 'Błąd wczytywania danych miasta.');
      announce($('status').textContent);
    }
    return;
  }
  cityReady = true;
  recompute();
}

function switchCity(key) {
  if (!CITIES[key] || key === state.city) return;
  const prev = state.city;
  state.city = key;
  state.veh = defaultVeh();
  state.point = L.latLng(...cityCfg().pointA);
  state.point2 = L.latLng(...cityCfg().pointB);
  marker.setLatLng(state.point);
  marker2.setLatLng(state.point2);
  point2Chosen = false;
  lastMeet = null;
  renderMeet();
  syncModeUi();
  for (const id of ['searchInput', 'searchInput2']) $(id).value = '';
  for (const id of ['searchResults', 'searchResults2']) $(id).hidden = true;
  map.closePopup();
  journeyLayer.clear();
  map.setView(cityCfg().center, cityCfg().zoom, { animate: !prefersReducedMotion() });
  // zasoby poprzedniego miasta zwalnia silnik (setCity); tu tylko cache
  // meta/wody wątku głównego i warstwa stref
  cityReady = false;
  computeSeq++; // spóźnione fazy poprzedniego miasta do kosza
  zoneLayer.update({ grid: null, contours: null, zones: null });
  $('mapZoneDesc').textContent = MAP_ZONE_DESC_PENDING; // opis poprzedniego miasta nie opisuje już mapy
  setExportReady(null);
  dropCityCache(prev);
  loadCityAssets();
}

{
  const sel = $('citySelect');
  const sorted = Object.entries(CITIES)
    .sort((a, b) => a[1].name.localeCompare(b[1].name, 'pl'));
  for (const [key, cfg] of sorted) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = cfg.name;
    sel.appendChild(opt);
  }
  sel.value = state.city;
  sel.addEventListener('change', () => switchCity(sel.value));
}

// --- start ---------------------------------------------------------------------

// odtworzenie stanu kontrolek (domyślne wartości albo stan z linku)
$('appSingle').checked = !state.compare;
$('appCompare').checked = state.compare && !state.meet;
$('appMeet').checked = state.meet;
$('mcritSum').checked = state.meetCrit === 'sum';
$('mcritFair').checked = state.meetCrit !== 'sum';
$('dirFrom').checked = state.direction === 'from';
$('dirTo').checked = state.direction === 'to';
$('walkToggle').checked = state.walk;
$('modeGeneral').checked = state.mode === 'general';
$('modeTime').checked = state.mode === 'time';
$('timeRow').hidden = state.mode !== 'time';
$('timeInput').value =
  `${String(Math.floor(state.timeMin / 60)).padStart(2, '0')}:${String(state.timeMin % 60).padStart(2, '0')}`;
$('daySelect').value = state.day;
$('statsToggle').checked = state.stats;
$('safeToggle').checked = state.safe;
syncModeUi();
renderSafeNote();
syncLimits();
renderSections();
refreshIntro();
// animate:false — animowany zoom bywa przerywany przez invalidateSize
// z ResizeObservera przy starcie i widok zostawał na zoomie domyślnym
if (pointFromUrl) map.setView(state.point, 13, { animate: false });

loadCityAssets(); // samo uruchamia przeliczenie po wczytaniu geometrii

// --- diagnostyka błędów (Z-025) ----------------------------------------------

// ?diag=1 pokazuje blok od razu (pusty); parametr nie trafia do updateUrl
const diagForced = new URLSearchParams(location.search).get('diag') === '1';
let diagShown = false;

/** Rysuje blok diagnostyki; odsłania go przy pierwszym rekordzie spoza `data` albo przy ?diag=1. */
function renderDiag() {
  const recs = records();
  if (!diagShown && (diagForced || recs.some(r => r.src !== 'data'))) {
    diagShown = true;
    $('diagBox').hidden = false;
  }
  if (!diagShown) return;
  $('diagCount').textContent = recs.length;
  const list = $('diagList');
  list.replaceChildren(...recs.reverse().map(r => {
    const li = document.createElement('li');
    li.textContent = `${r.src}${r.n > 1 ? ` ×${r.n}` : ''} — ${r.msg}${r.at ? ` (${r.at})` : ''}`;
    return li;
  }));
}

const gaSent = new Set(); // klucze rekordów już wysłanych do GA (max 1 zdarzenie na klucz)
const GA_MAX_EVENTS = 5;  // limit zdarzeń app_error na sesję

/**
 * Zanonimizowany rekord → GA. Zgodę sprawdzamy przy KAŻDYM zdarzeniu (bez cache)
 * i nigdy nie kolejkujemy zdarzenia w gtag przed zgodą: dataLayer zachowuje wpisy i po
 * późniejszym loadGA() zostałyby wysłane. Rekordy sprzed zgody żyją tylko w buforze.
 * Do GA nie idą współrzędne, wpisany tekst, pełny URL ani user agent.
 */
function sendDiagToGA(rec) {
  try {
    if (window.consentGet?.() === 'granted' && typeof window.gtag === 'function') {
      const key = `${rec.src}|${rec.msg}|${rec.at}`;
      if (gaSent.has(key) || gaSent.size >= GA_MAX_EVENTS) return;
      gaSent.add(key);
      window.gtag('event', 'app_error', {
        error_source: rec.src,
        error_message: rec.msg.slice(0, 100),
        error_where: rec.at,
        error_phase: rec.ctx?.phase ?? '',
        app_city: state.city,
        app_engine: engine.kind,
      });
    }
  } catch { /* diagnostyka nie może psuć strony */ }
}

setSink(rec => { renderDiag(); sendDiagToGA(rec); });
renderDiag();
for (const r of records()) sendDiagToGA(r); // rekordy sprzed startu modułu (zgoda sprawdzana osobno)

$('diagCopy').addEventListener('click', async () => {
  const btn = $('diagCopy');
  const text = formatReport({ city: state.city, day: state.day, mode: state.mode, engine: engine.kind });
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Skopiowano ✓';
  } catch {
    // ostateczność: pokaż tekst do ręcznego skopiowania
    const ta = $('diagText');
    ta.value = text;
    ta.hidden = false;
    ta.focus();
    ta.select();
  }
  setTimeout(() => { btn.textContent = 'Kopiuj raport diagnostyczny'; }, 2000);
});

window.__appReady = true; // skrypt w <head> nie pokaże komunikatu o niedziałającej stronie
