/*
 * Family Planner Card
 * -----------------------------------------------------------------------
 * En egen Lovelace-card för Home Assistant.
 *
 * Kortet har ingen egen konfiguration - allt (personer, kalendrar,
 * nedräkningar, väder, ikon-nyckelord, TTS, allmänna sensorer, m.m.)
 * sätts upp en gång i sidopanelen "Familjeplanering" och delas av alla
 * Family Planner-kort på den här HA-instansen. Lägg bara till kortet:
 *
 * type: custom:family-planner-card
 *
 * Övre delen ("Idag"):
 *   - En rad per person. Varje person kan ha flera `entities` (text-
 *     sensorer) - varje sensor med ett icke-tomt state får sin egen rad
 *     under personens namn.
 *   - En "allmän rad" med sensorer som bara visas som en rund ikon om
 *     entiteten är "on".
 *   Hela "Idag"-sektionen kan fällas ihop/ut.
 *
 * Vecka + månad:
 *   - Samma `calendar_entity` per person driver både veckoschemat och
 *     månadskalendern - ingen separat "week_entity".
 *   - Kalendrar som inte hör till en specifik person läggs under
 *     "Delade kalendrar" i panelen och samlas i en delad rad
 *     (`calendars_label`) i veckoschemat, plus egna filter/prickar i
 *     månadskalendern.
 *
 * -----------------------------------------------------------------------
 * Installation: den här filen serveras och laddas automatiskt av den
 * medföljande Home Assistant-integrationen
 * (custom_components/family_planner) - installera den (HACS-kategorin
 * "Integration", eller manuellt) och lägg till den under Inställningar
 * → Enheter & tjänster → Lägg till integration → "Family Planner".
 * Ingen manuell Lovelace-resurs behövs. Öppna sedan sidopanelen
 * "Familjeplanering" i sidomenyn för att sätta upp familjen, och lägg
 * till kortet på valfritt dashboard.
 */

const DAY_KEYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_LABELS = ["Mån", "Tis", "Ons", "Tor", "Fre", "Lör", "Sön"];
// Hur många dagar framåt profilvyns agenda (klick på en persons namn) visar.
const PROFILE_DAYS_AHEAD = 21;

function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr);
  if (isNaN(target.getTime())) return null;
  const now = new Date();
  const t0 = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((t0 - n0) / 86400000);
}

function daysLabel(days) {
  if (days === 0) return "Idag!";
  if (days === 1) return "Imorgon";
  if (days > 1) return `om ${days} dagar`;
  if (days === -1) return "igår";
  return `${Math.abs(days)} dagar sedan`;
}

const WEATHER_ICONS = {
  "clear-night": "mdi:weather-night",
  cloudy: "mdi:weather-cloudy",
  exceptional: "mdi:alert-circle-outline",
  fog: "mdi:weather-fog",
  hail: "mdi:weather-hail",
  lightning: "mdi:weather-lightning",
  "lightning-rainy": "mdi:weather-lightning-rainy",
  partlycloudy: "mdi:weather-partly-cloudy",
  pouring: "mdi:weather-pouring",
  rainy: "mdi:weather-rainy",
  snowy: "mdi:weather-snowy",
  "snowy-rainy": "mdi:weather-snowy-rainy",
  sunny: "mdi:weather-sunny",
  windy: "mdi:weather-windy",
  "windy-variant": "mdi:weather-windy-variant",
};

function weatherIcon(condition) {
  return WEATHER_ICONS[condition] || "mdi:weather-cloudy";
}

// Samma måndag-baserade veckodagsindex som resten av kortet använder.
function weekdayIndex(date) {
  return (date.getDay() + 6) % 7;
}

// ISO 8601-veckonummer (måndag som första veckodag, vecka 1 är veckan
// som innehåller årets första torsdag) - standardalgoritmen via
// "torsdagen i veckan". Räknar helt i lokal tid, som resten av filen
// (startOfCalendarGrid m.fl.) - blandar inte med UTC-konstruerade datum.
function isoWeekNumber(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() - weekdayIndex(d) + 3);
  const firstThursday = new Date(d.getFullYear(), 0, 4);
  firstThursday.setDate(firstThursday.getDate() - weekdayIndex(firstThursday) + 3);
  return 1 + Math.round((d - firstThursday) / (7 * 86400000));
}

// Matchar text (case-insensitive, substräng) mot en ordnad lista av
// {match, icon}. Första träffen vinner. icon kan vara en emoji eller en
// mdi:-ikon.
// Nyckel som binder en person till en "borta hos andra föräldern"-kalender
// (away_calendars[].persons) - namnet om satt, annars person_entity-id:t.
// Samma logik används i sidopanelen när kryssrutorna för barn sparas.
function personMatchKey(p) {
  return (p && (p.name || p.person_entity)) || "";
}

// Case-okänslig nyckel för config.person (setConfig) - matchar mot
// personens namn eller person_entity-slug ("person.naomi" -> "naomi") så
// att "person: naomi" i dashboard-YAML fungerar oavsett skiftläge.
function personFilterKey(p) {
  return {
    name: String((p && p.name) || "").toLowerCase(),
    slug: String((p && p.person_entity) || "")
      .replace(/^person\./, "")
      .toLowerCase(),
  };
}

// Returnerar hela den matchade nyckelordsposten (inte bara ikonen) så att
// både `icon` och `image` finns kvar för renderKeywordBadge() att välja
// mellan - ett nyckelord kan ha båda satta samtidigt.
//
// Med `whole_word: true` på posten krävs att ordet står för sig självt
// (ingen bokstav/siffra direkt före eller efter), så "bad" inte matchar
// inuti "badminton". Av som standard - svenska sammansättningar som
// "fotbollsträning" ska fortfarande matcha "fotboll" om man inte aktivt
// ber om hela ord.
function keywordMatches(text, kw) {
  if (!kw || !kw.match) return false;
  const lower = String(text).toLowerCase();
  const needle = String(kw.match).toLowerCase();
  if (!kw.whole_word) return lower.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(lower);
}

function matchIcon(text, keywords) {
  if (!text || !Array.isArray(keywords)) return null;
  for (const kw of keywords) {
    if (keywordMatches(text, kw)) return kw;
  }
  return null;
}

// cal_combiner bygger sina sammanslagna uid:n som "<källa>::<uid>", där
// källan är antingen OWN_SOURCE_MARKER ("__own__", händelsen ligger i
// cal_combiners egen kalender) eller källkalenderns entity_id. Returnerar
// källans entity_id för en händelse som kommer från en källkalender, annars
// null (egen händelse, eller en kalender som inte är cal_combiner alls).
function calCombinerSourceEntity(uid) {
  const m = /^(calendar\.[a-z0-9_]+)::/.exec(String(uid || ""));
  return m ? m[1] : null;
}

// Källan ("calendar.x" eller "__own__") en cal_combiner-händelse ligger i,
// eller null om uid:t inte har cal_combiners format.
function calCombinerMarker(uid) {
  const m = /^(calendar\.[a-z0-9_]+|__own__)::/.exec(String(uid || ""));
  return m ? m[1] : null;
}

const MONTH_NAMES = [
  "Januari", "Februari", "Mars", "April", "Maj", "Juni",
  "Juli", "Augusti", "September", "Oktober", "November", "December",
];

function isoDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function startOfCalendarGrid(year, month) {
  const first = new Date(year, month, 1);
  const dow = weekdayIndex(first);
  return new Date(year, month, 1 - dow);
}

// Datumintervall [start, end] (båda inklusive, "YYYY-MM-DD") som en
// kalenderhändelse täcker. Heldagshändelsers slutdatum är exklusivt
// enligt iCal-spec (en helg fre-sön har end.date = måndagen), så det
// dras av en dag för att bli inklusivt och jämförbart mot dateIso.
function eventDateRange(ev) {
  const startRaw = ev.start && (ev.start.dateTime || ev.start.date);
  if (!startRaw) return null;
  const endRaw = (ev.end && (ev.end.dateTime || ev.end.date)) || startRaw;
  const isAllDayEnd = !!(ev.end && ev.end.date && !ev.end.dateTime);
  const start = isoDate(new Date(startRaw));
  const endDate = new Date(endRaw);
  if (isAllDayEnd) endDate.setDate(endDate.getDate() - 1);
  const end = isoDate(endDate);
  return { start, end: end < start ? start : end };
}

// Täcker händelsen ett givet datum - används för både flerdagars
// dagmarkeringar/borta-markeringar i månadsvyn och för att visa flerdagars-
// händelser (t.ex. en hel "borta"-helg) varje dag de pågår i veckoschemat,
// inte bara på startdagen.
function eventCoversDate(ev, dateIso) {
  const range = eventDateRange(ev);
  return !!range && dateIso >= range.start && dateIso <= range.end;
}

// Starttid i millisekunder, för att sortera dagens händelser tidigast
// först - heldagshändelser (bara ett date, ingen dateTime) räknas som
// midnatt och hamnar därmed överst.
function eventStartMs(ev) {
  const startRaw = ev.start && (ev.start.dateTime || ev.start.date);
  if (!startRaw) return 0;
  return new Date(startRaw).getTime();
}

// "HH:MM" för tidsatta händelser, null för heldagshändelser (bara ett
// date, ingen dateTime) - används i dagens händelselista i månadsvyn.
function eventStartTimeLabel(ev) {
  const dateTime = ev.start && ev.start.dateTime;
  if (!dateTime) return null;
  const d = new Date(dateTime);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// Pågår händelsen just nu (används för att gråa ut ett barn som är borta
// i Idag-vyn) - till skillnad från eventCoversDate jobbar den här med
// faktiska tidpunkter, inte hela dagar, så en tidsatt hämtning kl 18:00
// slutar räknas som "borta" direkt efteråt.
function eventCoversNow(ev) {
  const startRaw = ev.start && (ev.start.dateTime || ev.start.date);
  if (!startRaw) return false;
  const isAllDay = !!(ev.start && ev.start.date && !ev.start.dateTime);
  if (isAllDay) return eventCoversDate(ev, isoDate(new Date()));
  const endRaw = (ev.end && (ev.end.dateTime || ev.end.date)) || startRaw;
  const now = new Date();
  return now >= new Date(startRaw) && now < new Date(endRaw);
}

// Delade mått för månadsvyns händelsestaplar - används både för att
// positionera staplarna (margin-top per lane) och för att räkna ut hur
// hög en dagcell/veckorad minst måste vara (min-height) för att rymma
// dem. Måste hållas i synk eftersom cellernas min-height är det som
// faktiskt garanterar utrymmet - att bara lita på att webbläsaren
// växer raden utifrån en stapels margin-top är inte tillförlitligt i
// alla webbläsare (innehåll kan hamna dolt bakom nästa veckas rad).
const MONTH_MAX_VISIBLE_LANES = 3;
const MONTH_LANE_HEIGHT = 15;
const MONTH_LANES_TOP_OFFSET = 20; // plats för datumsiffran ovanför första lane

// "Borta hos andra föräldern"-kalendrar ritas som tunna linjer strax
// under datumsiffran istället för fullstora staplar bland de vanliga
// aktiviteterna - egen, mindre lane-höjd, egen offset. Max 2 lanes
// (mer än två samtidiga borta-barn samma dag är ett extremfall som inte
// är värt utrymmet det skulle kosta).
const AWAY_LINE_HEIGHT = 4;
const AWAY_LINES_TOP_OFFSET = 19; // precis under datumsiffran, inte över den
const AWAY_MAX_LANES = 2;

// Tilldelar varje händelse (objekt med startCol/endCol, 0-6 inom en
// veckorad) en "lane" (rad) så att inga två händelser i samma lane
// överlappar i kolumn - klassisk girig intervallschemaläggning, samma
// princip kalenderappar använder för att stapla överlappande händelser
// utan krock. Sorterar på startkolumn, sedan längst först, så
// flerdagarshändelser hamnar överst. Muterar inte indata - returnerar
// en ny array (samma objekt, plus `lane`) och antal lanes som användes.
function packEventLanes(events) {
  const sorted = [...events].sort((a, b) => {
    if (a.startCol !== b.startCol) return a.startCol - b.startCol;
    return b.endCol - b.startCol - (a.endCol - a.startCol);
  });
  const laneEnds = [];
  const placed = sorted.map((ev) => {
    let lane = laneEnds.findIndex((end) => end < ev.startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(ev.endCol);
    } else {
      laneEnds[lane] = ev.endCol;
    }
    return { ...ev, lane };
  });
  return { events: placed, laneCount: laneEnds.length };
}

function isImagePath(str) {
  if (!str) return false;
  if (/^https?:\/\//i.test(str)) return true;
  if (str.startsWith("/")) return true;
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(str);
}

// Migrerar äldre nyckelordsposter (innan `image` fanns som eget fält, en
// bild-URL kunde bara ligga i `icon`) så befintlig konfiguration ser
// likadan ut efter uppdateringen - se renderKeywordBadge/matchIcon.
function normalizeIconKeywords(list) {
  return (Array.isArray(list) ? list : []).map((kw) => {
    if (kw.icon && !kw.image && isImagePath(kw.icon)) {
      return { match: kw.match || "", icon: "", image: kw.icon, whole_word: !!kw.whole_word, badge_only: !!kw.badge_only };
    }
    return {
      match: kw.match || "",
      icon: kw.icon || "",
      image: kw.image || "",
      whole_word: !!kw.whole_word,
      badge_only: !!kw.badge_only,
    };
  });
}

function renderIconBadge(icon) {
  if (!icon) return "";
  if (icon.startsWith("mdi:")) {
    return `<ha-icon class="fpc-kw-icon" icon="${fpcEsc(icon)}"></ha-icon>`;
  }
  if (isImagePath(icon)) {
    return fpcImgTag("fpc-kw-image", icon);
  }
  return `<span class="fpc-kw-emoji">${fpcEsc(icon)}</span>`;
}

// Badge för en matchad ikon-nyckelordspost (se matchIcon) - ett nyckelord
// kan ha både `image` och `icon` satta samtidigt, bilden vinner om den
// finns. Skiljer sig från renderIconBadge (som bara tar en enda sträng)
// genom att jobba med hela posten.
function renderKeywordBadge(kw) {
  if (!kw) return "";
  if (kw.image) return fpcImgTag("fpc-kw-image", kw.image) || renderIconBadge(kw.icon);
  return renderIconBadge(kw.icon);
}

// Badge + text för kompakta vyer (Idag-raden, veckoschemat, månadsstaplarna).
// Har den matchade posten `badge_only: true` visas bara badgen, med texten
// som tooltip - faller tillbaka till text om badgen blir tom (t.ex. ett
// nyckelord utan ikon/bild satt), så inget försvinner helt.
function renderKeywordLabel(kw, text) {
  const badge = renderKeywordBadge(kw);
  if (kw && kw.badge_only && badge) {
    return `<span class="fpc-kw-only" title="${fpcEsc(text)}">${badge}</span>`;
  }
  return `${badge}${fpcEsc(text)}`;
}

// HA:s kalender-API (calendar/event/create|update) har inget bildfält -
// bara summary/description/location/start/end/rrule. En manuellt vald
// bild (se _renderCreateEventDialogContent) smygs därför in som sista
// raden i description med en maskinläsbar prefix, och plockas ut igen
// här när händelser läses tillbaka. Medveten avvägning: raden syns om
// händelsen öppnas i en annan kalenderapp (Google Calendar m.fl.) -
// alternativet hade varit egen serverlagring kopplad till händelsens
// uid, mycket dyrare för vad det löser.
const FPC_IMAGE_MARKER_RE = /\n*\[fpc-image\]:(\S+)\s*$/;

function splitEventImage(description) {
  if (!description) return { description: "", image: "" };
  const m = FPC_IMAGE_MARKER_RE.exec(description);
  if (!m) return { description, image: "" };
  // Beskrivningen kommer från vilken kalenderkälla som helst (en delad
  // Google-kalender, en ICS-länk...), så bara uppladdade bilder
  // (/api/image/serve/...) och https-länkar godtas - resten ignoreras.
  const url = m[1];
  const ok = /^https:\/\//i.test(url) || /^\/api\/image\/serve\//.test(url);
  return { description: description.slice(0, m.index), image: ok ? url : "" };
}

function joinEventImage(description, image) {
  const base = (description || "").trim();
  if (!image) return base;
  return base ? `${base}\n\n[fpc-image]:${image}` : `[fpc-image]:${image}`;
}

const VALID_SECTIONS = ["all", "today", "week", "month"];

// "section" i kortets YAML (valfritt, default "all") - låter dig lägga
// till kortet flera gånger på samma dashboard och bara visa en del i
// varje, t.ex. en "Idag"-widget för sig och en separat "Veckoschema".
// Alla instanser delar ändå samma konfiguration/data från sidopanelen.
function normalizeSection(section) {
  return VALID_SECTIONS.includes(section) ? section : "all";
}

function fpcEsc(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Bild-URL som får hamna i ett src-attribut: bara https:// eller HA:s egna
// sökvägar (/local/, /api/ - t.ex. /api/image/serve/... och entity_picture
// som /api/image_proxy/...) och /hacsfiles/. Allt annat (javascript:,
// data:, relativa sökvägar m.m.) ger "" och renderas inte alls. Resultatet
// är dessutom HTML-escapat, så ett citattecken i URL:en kan inte bryta sig
// ut ur attributet.
function fpcSafeImageUrl(url) {
  const u = String(url || "").trim();
  if (/^https:\/\//i.test(u) || /^\/(local|api|hacsfiles)\//.test(u)) return fpcEsc(u);
  return "";
}

function fpcImgTag(cls, url) {
  const src = fpcSafeImageUrl(url);
  return src ? `<img class="${cls}" src="${src}" alt="" />` : "";
}

// Delad hämtcache för kalenderhändelser - gemensam för ALLA kort-instanser
// på sidan (t.ex. section: today/week/month som tre separata kort), så
// samma kalender + datumfönster bara hämtas en gång per 5 minuter istället
// för en gång per kort. Lagrar själva promise:n, så två kort som frågar
// samtidigt delar på ett och samma anrop. Veckoschemat hämtar avsiktligt
// samma fönster som månadskalendern (hela månadsrutnätet, se
// _maybeFetchWeekEvents) för att träffa samma cache-post.
const FPC_EVENTS_TTL_MS = 5 * 60 * 1000;
const fpcEventsCache = new Map();
// Ökas vid varje ändring som kortet självt gör (skapa/redigera/ta bort) -
// varje instans jämför mot den, så även ANDRA kort på sidan hämtar om
// direkt istället för att visa gammal data i upp till 5 minuter.
let fpcEventsGeneration = 0;

function fpcFetchCalendar(hass, entityId, start, end) {
  const now = Date.now();
  for (const [key, entry] of fpcEventsCache) {
    if (now - entry.at >= FPC_EVENTS_TTL_MS) fpcEventsCache.delete(key);
  }
  const key = `${entityId}|${start.toISOString()}|${end.toISOString()}`;
  const hit = fpcEventsCache.get(key);
  if (hit) return hit.promise;
  const promise = hass
    .callApi(
      "GET",
      `calendars/${entityId}?start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`
    )
    .then((events) => (Array.isArray(events) ? events : []));
  fpcEventsCache.set(key, { at: now, promise });
  // Ett misslyckat anrop ska inte cachas - nästa försök ska fråga igen.
  promise.catch(() => {
    const current = fpcEventsCache.get(key);
    if (current && current.promise === promise) fpcEventsCache.delete(key);
  });
  return promise;
}

function fpcInvalidateCalendarEvents() {
  fpcEventsCache.clear();
  fpcEventsGeneration += 1;
}

// Hur ofta kortet ritas om även när ingen av dess entiteter ändrats - för
// det som beror på klockan (t.ex. "borta just nu", dagsbyte vid midnatt).
const FPC_TIME_REFRESH_MS = 60 * 1000;
// Hur snart en kalender som inte svarade frågas igen (istället för 5 min).
const FPC_FAILED_RETRY_MS = 60 * 1000;

class FamilyPlannerCard extends HTMLElement {
  constructor() {
    super();
    // Shadow DOM isolerar varje kort-instans - annars kolliderar de
    // hårdkodade id:na (#fpc-header m.fl.) om samma kort läggs flera
    // gånger på en dashboard.
    this.attachShadow({ mode: "open" });
    this._collapsed = false;
    this._built = false;
    const today = new Date();
    this._calendarViewMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    this._weekViewOffset = 0; // antal veckor från innevarande vecka, se _startOfViewedWeek
    this._hiddenSources = new Set();
    this._dragging = false;
    this._dragMoved = false;
    this._dragStart = null;
    this._dragEnd = null;
    this._creatingEvent = null; // { startIso, endIso, targetEntity }
    this._creatingEventRenderedFor = null;
    this._hiddenEventKeys = new Set(); // "entity_id|uid" - se _maybeFetchHiddenEvents
    this._eventCountdowns = []; // [{entity_id, uid, summary, start}] - se _maybeFetchEventCountdowns
    this._profilePersonIdx = null; // index i cfg.persons - se _openProfile/_syncProfileDialog
    this._profileEvents = null;
    this._profileLoading = false;
  }

  // Delas mellan lokal YAML-parsning och delad konfiguration från
  // sidopanelen - hoppar tyst över ogiltiga poster istället för att
  // krascha kortet när delad data laddas asynkront.
  _normalizePersons(list) {
    return (Array.isArray(list) ? list : [])
      .filter((p) => p && (p.name || p.person_entity))
      .map((p) => ({
        name: p.name || "",
        person_entity: p.person_entity || null,
        entities: Array.isArray(p.entities) ? p.entities : p.entities ? [p.entities] : [],
        calendar_entity: p.calendar_entity || null,
        icon: p.icon || "mdi:account",
        color: p.color || null,
        icon_keywords: normalizeIconKeywords(p.icon_keywords),
        // Kopplar personen till ett HA-konto - jobbkalendrarna nedan visas
        // bara i kortet när hass.user.id matchar, se _calendarSources().
        ha_user_id: p.ha_user_id || null,
        // "adult" | "child" - styr redigeringsrättigheter, se _isAdultUser().
        // Defaultar till "adult" så befintliga profiler inte plötsligt blir
        // skrivskyddade förrän någon aktivt märker ett barn som "child" i
        // sidopanelen.
        role: p.role === "child" ? "child" : "adult",
        work_calendars: this._normalizeWorkCalendars(p.work_calendars),
      }));
  }

  // Privata kalendrar (t.ex. jobbschema) som bara ska synas för den
  // inloggade personen själv - filtreras på hass.user.id mot persons[].
  // ha_user_id i _calendarSources(), inte här (normalisering körs oavsett
  // vem som tittar).
  _normalizeWorkCalendars(list) {
    return (Array.isArray(list) ? list : [])
      .filter((w) => w && w.entity)
      .map((w) => ({
        entity: w.entity,
        name: w.name || w.entity,
        color: w.color || "var(--primary-color)",
      }));
  }

  _normalizeCalendars(list) {
    return (Array.isArray(list) ? list : [])
      .filter((c) => c && c.entity)
      .map((c) => ({
        entity: c.entity,
        name: c.name || c.entity,
        color: c.color || "var(--secondary-text-color)",
        // Kopplar kalendern till en eller flera personer (som away_
        // calendars.persons) - kopplad visas den i deras veckoschema-rad
        // istället för i den delade raden, se _calendarSources().
        persons: Array.isArray(c.persons) ? c.persons : [],
      }));
  }

  _normalizeAwayCalendars(list) {
    return (Array.isArray(list) ? list : [])
      .filter((a) => a && a.entity)
      .map((a) => ({
        entity: a.entity,
        name: a.name || a.entity,
        color: a.color || "#95a5a6",
        persons: Array.isArray(a.persons) ? a.persons : [],
      }));
  }

  // Startvärden innan den delade konfigurationen har hunnit laddas -
  // håller _render()/_update() säkra att köra på en tom uppsättning.
  _defaultConfig() {
    return {
      title: "Familjeplanering",
      persons: [],
      calendars: [],
      calendars_label: "Övrigt",
      away_calendars: [],
      general: [],
      start_collapsed: false,
      countdowns: { max_shown: 5, items: [] },
      weather: null,
      icon_keywords: [],
      show_month_calendar: true,
      vacation_keywords: [],
      tts: null,
    };
  }

  setConfig(config) {
    if (!config) {
      throw new Error("Ingen konfiguration angiven");
    }
    // Kortet har i övrigt ingen egen konfiguration - allt hämtas från
    // sidopanelen "Familjeplanering" (se _maybeLoadSharedConfig) så att
    // alla kort på instansen alltid visar samma familj. Undantagen är
    // "section" - valfri, per kortinstans, se normalizeSection() - som gör
    // det möjligt att lägga till kortet flera gånger och bara visa en del
    // (Idag/Veckoschema/Månadskalender) i varje - och "person", som filtrerar
    // bort alla andra familjemedlemmar så kortet blir en enda persons egen
    // vy (t.ex. på ett barns dashboard). Matchas case-okänsligt mot personens
    // namn eller person_entity, se personFilterKey()/_matchesPersonFilter().
    this._section = normalizeSection(config.section);
    this._personFilter = config.person ? String(config.person).trim().toLowerCase() : null;
    this._config = this._defaultConfig();
    this._collapsed = false;
    this._collapsedInitialized = false;
    this._sharedConfigCache = null;
    this._built = false;
    this._render();
  }

  _showToday() {
    return this._section === "all" || this._section === "today";
  }

  _showWeek() {
    return this._section === "all" || this._section === "week";
  }

  _showMonth() {
    return this._section === "all" || this._section === "month";
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (!this._built) {
      this._render();
    } else if (this._needsUpdate(prev, hass)) {
      this._update();
    }
    this._maybeFetchForecast();
    this._maybeFetchMonthEvents();
    this._maybeFetchWeekEvents();
    this._maybeFetchAwayStatus();
    this._maybeFetchHiddenEvents();
    this._maybeFetchEventCountdowns();
    this._maybeFetchTodos();
    this._maybeLoadSharedConfig();
  }

  // Hämtar hela konfigurationen (personer/kalendrar/nedräkningar/väder/
  // m.m.) från Family Planner-integrationens delade lagring. Kräver att
  // custom_components/family_planner är installerad och tillagd
  // (Inställningar → Enheter & tjänster → Family Planner) - annars är
  // family_planner/get_config ett okänt kommando och vi hamnar tyst i
  // catch-blocket nedan (visas som tomt kort).
  async _maybeLoadSharedConfig() {
    if (!this._hass) return;
    if (this._sharedConfigLoading) return;
    const cache = this._sharedConfigCache;
    const fresh = cache && Date.now() - cache.fetchedAt < 5 * 60 * 1000;
    if (fresh) return;

    this._sharedConfigLoading = true;
    try {
      const result = await this._hass.callWS({ type: "family_planner/get_config" });
      const data = (result && result.value) || {};
      const countdownCfg = data.countdowns || {};
      const weatherCfg = data.weather || {};
      this._config = {
        title: data.title || "Familjeplanering",
        persons: this._normalizePersons(data.persons),
        calendars: this._normalizeCalendars(data.calendars),
        calendars_label: data.calendars_label || "Övrigt",
        away_calendars: this._normalizeAwayCalendars(data.away_calendars),
        general: Array.isArray(data.general) ? data.general : [],
        start_collapsed: !!data.start_collapsed,
        countdowns: {
          max_shown: Number.isFinite(countdownCfg.max_shown) ? countdownCfg.max_shown : 5,
          items: Array.isArray(countdownCfg.items) ? countdownCfg.items : [],
        },
        weather: weatherCfg.entity
          ? { entity: weatherCfg.entity, show_week: !!weatherCfg.show_week }
          : null,
        icon_keywords: normalizeIconKeywords(data.icon_keywords),
        show_month_calendar: data.show_month_calendar !== false,
        vacation_keywords: Array.isArray(data.vacation_keywords) ? data.vacation_keywords : [],
        // Family Todo i Idag-vyn - på som standard (se _maybeFetchTodos).
        todos: { show: !(data.todos && data.todos.show === false) },
        tts:
          data.tts && data.tts.tts_entity && data.tts.media_player
            ? { tts_entity: data.tts.tts_entity, media_player: data.tts.media_player }
            : null,
      };
      // "person"-filtret (setConfig) - klipp bort alla andra familjemedlemmar
      // så det här kortet bara visar en person, oavsett vad sidopanelen
      // lagrar. Görs här (inte i _normalizePersons) så filtret appliceras
      // varje gång delad config laddas om, utan att påverka andra kort-
      // instanser som läser samma lagring.
      if (this._personFilter) {
        this._config.persons = this._config.persons.filter((p) => this._matchesPersonFilter(p));
      }
      // Bara vid allra första laddningen - annars skulle en cache-
      // uppdatering var 5:e minut nollställa ett kort användaren redan
      // manuellt fällt ut/ihop.
      if (!this._collapsedInitialized) {
        this._collapsed = this._config.start_collapsed;
        this._collapsedInitialized = true;
      }
      this._sharedConfigCache = { fetchedAt: Date.now() };
    } catch (err) {
      // Integrationen kanske inte är installerad/tillagd än - visas som tomt kort.
    } finally {
      // Alltid nollställd, annars fastnar hämtningen i "laddar" för alltid
      // om något oväntat kastar fel ovan.
      this._sharedConfigLoading = false;
    }
    this._update();
    this._maybeFetchMonthEvents();
    this._maybeFetchWeekEvents();
    this._maybeFetchForecast();
    this._maybeFetchAwayStatus();
    this._maybeFetchTodos();
  }

  // Dagens (och försenade) uppgifter från Family Todo, via dess
  // family_todo/agenda - samma data som Family Todo-panelens Veckan-flik,
  // fast bara för idag. Visas under respektive tilldelad person i Idag-vyn
  // och går att bocka av direkt (_completeTodo); oassignerade samlas i en
  // egen rad. Är Family Todo inte installerat är kommandot okänt - då
  // frågar vi bara igen var 5:e minut istället för varje minut, och visar
  // ingenting.
  async _maybeFetchTodos() {
    const cfg = this._config;
    if (!cfg || !this._hass || !this._showToday() || !(cfg.todos && cfg.todos.show)) return;
    if (this._todosLoading) return;
    const today = isoDate(new Date());
    const cache = this._todosCache;
    const ttl = cache && cache.unavailable ? 5 * 60 * 1000 : 60 * 1000;
    if (cache && cache.day === today && Date.now() - cache.fetchedAt < ttl) return;

    this._todosLoading = true;
    try {
      const result = await this._hass.callWS({
        type: "family_todo/agenda",
        start: today,
        end: today,
        include_overdue: true,
        today,
      });
      this._todosCache = { day: today, fetchedAt: Date.now(), items: (result && result.items) || [] };
    } catch (err) {
      this._todosCache = { day: today, fetchedAt: Date.now(), items: [], unavailable: true };
    } finally {
      this._todosLoading = false;
    }
    this._update();
  }

  _todoItems() {
    const cfg = this._config;
    if (!cfg || !cfg.todos || !cfg.todos.show || !this._todosCache) return [];
    return this._todosCache.items;
  }

  // Family Todo lagrar tilldelningen som ett namn (fritext, eller en
  // person.*-entitets visningsnamn) - matcha det skiftlägesokänsligt mot
  // personens namn i sidopanelen och dess kopplade person.*-entitet.
  _todoMatchesPerson(p, assignee) {
    if (!assignee) return false;
    const wanted = String(assignee).trim().toLowerCase();
    const names = [p.name, this._personDisplay(p).name];
    const st = p.person_entity ? this._stateObj(p.person_entity) : undefined;
    if (st && st.attributes) names.push(st.attributes.friendly_name);
    return names.some((n) => n && String(n).trim().toLowerCase() === wanted);
  }

  _todosForPerson(p) {
    return this._todoItems().filter((t) => this._todoMatchesPerson(p, t.assignee));
  }

  // Uppgifter som inte hör till någon person på kortet (ingen tilldelning,
  // eller tilldelad någon som inte finns med). Visas inte alls på ett kort
  // som är filtrerat till en enda person - där vore "alla andras" brus.
  _unmatchedTodos() {
    if (this._personFilter) return [];
    const persons = this._config.persons;
    return this._todoItems().filter((t) => !persons.some((p) => this._todoMatchesPerson(p, t.assignee)));
  }

  _renderTodoLine(t) {
    const idx = this._todoItems().indexOf(t);
    const time = t.due && t.due.length > 10 ? t.due.slice(11, 16) : "";
    const dueLabel = t.overdue ? "Försenad" : time;
    const title = t.parent_summary ? `${t.parent_summary} › ${t.summary}` : t.summary;
    return `
      <div class="fpc-todo-line${t.overdue ? " fpc-todo-overdue" : ""}">
        <ha-icon class="fpc-todo-check" icon="mdi:checkbox-blank-outline" data-todo-idx="${idx}" title="Bocka av"></ha-icon>
        <span class="fpc-todo-title">${t.recurrence ? "🔁 " : ""}${fpcEsc(title)}</span>
        ${dueLabel ? `<span class="fpc-todo-due">${fpcEsc(dueLabel)}</span>` : ""}
      </div>
    `;
  }

  _bindTodoChecks(root) {
    root.querySelectorAll(".fpc-todo-check[data-todo-idx]").forEach((el) => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const t = this._todoItems()[Number(el.dataset.todoIdx)];
        if (t) this._completeTodo(t);
      });
    });
  }

  // Bockar av via Family Todo:s egna kommandon - återkommande uppgifter
  // rullar då vidare precis som i Family Todo-panelen. Tas bort ur vyn
  // direkt (optimistiskt) och hämtas sedan om. Nekas det (t.ex. ett barn
  // som bockar av i någon annans lista) visas felet under Idag.
  async _completeTodo(t) {
    if (!this._hass || this._todoCompleting) return;
    this._todoCompleting = true;
    try {
      await this._hass.callWS(
        t.kind === "subtask"
          ? { type: "family_todo/complete_subtask", entry_id: t.entry_id, uid: t.uid, subtask_id: t.subtask_id }
          : { type: "family_todo/complete_item", entry_id: t.entry_id, uid: t.uid }
      );
      if (this._todosCache) this._todosCache.items = this._todosCache.items.filter((x) => x !== t);
      this._todoError = null;
    } catch (err) {
      this._todoError = (err && err.message) || "Kunde inte bocka av uppgiften.";
    } finally {
      this._todoCompleting = false;
    }
    if (this._todosCache) this._todosCache.fetchedAt = 0;
    this._update();
    this._maybeFetchTodos();
  }

  // "Dölj i vecko-/månadskalender" (se redigera-dialogen) är en lokal
  // vypreferens, inte kalenderdata - sparas därför i integrationens egen
  // lagring (family_planner/get_hidden_events) istället för i själva
  // kalenderhändelsens beskrivning som bilden/platsen/beskrivningen gör.
  // Annars skulle döljning aldrig gå att spara på en skrivskyddad kalender,
  // trots att den inte rör kalenderns faktiska innehåll alls.
  async _maybeFetchHiddenEvents() {
    // Bara relevant för veckoschemat/månadskalendern - inte Idag-vyn.
    if (!this._hass || (!this._showWeek() && !this._showMonth())) return;
    if (this._hiddenEventsLoading) return;
    const cache = this._hiddenEventsCache;
    if (cache && Date.now() - cache.fetchedAt < 60 * 1000) return;

    this._hiddenEventsLoading = true;
    try {
      const result = await this._hass.callWS({ type: "family_planner/get_hidden_events" });
      this._hiddenEventKeys = new Set((result && result.keys) || []);
      this._hiddenEventsCache = { fetchedAt: Date.now() };
    } catch (err) {
      // Äldre integrationsversion utan kommandot ännu - fortsätt utan
      // döljning istället för att krascha kortet.
    } finally {
      this._hiddenEventsLoading = false;
    }
    this._update();
  }

  // Sparar/tar bort döljningen av en enskild händelse - körs separat från
  // (och oberoende av om) själva kalender-sparandet, se _saveEditingEvent.
  // Fel här sväljs tyst; att inte kunna spara en vypreferens ska aldrig
  // blockera eller se ut som att det riktiga kalender-sparandet misslyckades.
  async _setEventHidden(entityId, uid, hidden) {
    if (!this._hass || !uid) return;
    try {
      const result = await this._hass.callWS({
        type: "family_planner/set_event_hidden",
        entity_id: entityId,
        uid,
        hidden,
      });
      this._hiddenEventKeys = new Set((result && result.keys) || []);
    } catch (err) {
      // Äldre integrationsversion utan kommandot ännu.
    }
  }

  // Kalenderhändelser markerade "Visa i nedräkningen" i redigera-dialogen.
  // Lagras som en ögonblicksbild (titel + start) i integrationen, precis som
  // döljningen ovan - fungerar därför även för skrivskyddade kalendrar och
  // för händelser långt fram, utan att hämta månader av kalenderdata.
  async _maybeFetchEventCountdowns() {
    if (!this._hass || this._eventCountdownsLoading) return;
    const cache = this._eventCountdownsCache;
    if (cache && Date.now() - cache.fetchedAt < 60 * 1000) return;
    this._eventCountdownsLoading = true;
    try {
      const result = await this._hass.callWS({ type: "family_planner/get_event_countdowns" });
      this._eventCountdowns = (result && result.items) || [];
      this._eventCountdownsCache = { fetchedAt: Date.now() };
    } catch (err) {
      // Äldre integrationsversion utan kommandot - inga händelse-nedräkningar.
      this._eventCountdownsCache = { fetchedAt: Date.now() };
    } finally {
      this._eventCountdownsLoading = false;
    }
    this._update();
  }

  // Nyckeln en händelse har i nedräkningslagringen. Ett enstaka tillfälle i
  // en serie delar uid med resten av serien, så recurrence_id tas med -
  // annars skulle alla tillfällen räknas som markerade.
  _eventCountdownUid(ce) {
    return ce.recurrenceId ? `${ce.uid}#${ce.recurrenceId}` : ce.uid;
  }

  _hasEventCountdown(entityId, countdownUid) {
    return this._eventCountdowns.some((it) => it.entity_id === entityId && it.uid === countdownUid);
  }

  // Sparar/tar bort en händelse ur nedräkningen. Som _setEventHidden:
  // fel sväljs, en vypreferens får aldrig se ut som att själva
  // kalender-sparandet misslyckades.
  async _setEventCountdown(entityId, countdownUid, enabled, summary = "", start = "") {
    if (!this._hass || !countdownUid) return;
    try {
      const result = await this._hass.callWS({
        type: "family_planner/set_event_countdown",
        entity_id: entityId,
        uid: countdownUid,
        enabled,
        summary,
        start,
      });
      this._eventCountdowns = (result && result.items) || [];
    } catch (err) {
      // Äldre integrationsversion utan kommandot ännu.
    }
  }

  // Håller nedräkningens kopia (titel + start) i synk med kalendern: hittas
  // en markerad händelse i nyss hämtad data med annan titel eller tid -
  // t.ex. en match som flyttats i källkalendern - skrivs kopian om. Händelser
  // utanför det hämtade fönstret lämnas orörda (vi vet inget om dem).
  _syncEventCountdowns(data) {
    if (!data || this._eventCountdowns.length === 0) return;
    this._eventCountdowns.forEach((cd) => {
      const events = data[cd.entity_id];
      if (!Array.isArray(events)) return;
      const hashAt = cd.uid.indexOf("#");
      const uid = hashAt >= 0 ? cd.uid.slice(0, hashAt) : cd.uid;
      const rid = hashAt >= 0 ? cd.uid.slice(hashAt + 1) : null;
      const ev = events.find((e) => e.uid === uid && (!rid || e.recurrence_id === rid));
      if (!ev) return;
      const start = ev.start && (ev.start.dateTime || ev.start.date);
      if (!start) return;
      const sameStart = new Date(start).getTime() === new Date(cd.start).getTime();
      if (sameStart && (ev.summary || "") === (cd.summary || "")) return;
      this._setEventCountdown(cd.entity_id, cd.uid, true, ev.summary || "", start).then(() => this._update());
    });
  }

  // En ny händelse har inget uid förrän den sparats, och calendar/event/
  // create svarar inte med det - leta därför upp den i målkalendern på
  // titel + starttid och lägg den i nedräkningen.
  async _addCreatedEventToCountdown(ce) {
    const day = new Date(`${ce.startIso}T00:00:00`);
    const end = new Date(day);
    end.setDate(end.getDate() + 2);
    const data = await this._fetchCalendarEvents([ce.targetEntity], day, end);
    const wantStart = new Date(this._creatingEventStart(ce)).getTime();
    const ev = (data[ce.targetEntity] || []).find((e) => {
      const start = e.start && (e.start.dateTime || e.start.date);
      return e.uid && (e.summary || "") === ce.summary && start && new Date(start).getTime() === wantStart;
    });
    if (!ev) return;
    const cdUid = ev.recurrence_id ? `${ev.uid}#${ev.recurrence_id}` : ev.uid;
    await this._setEventCountdown(ce.targetEntity, cdUid, true, ev.summary || "", ev.start.dateTime || ev.start.date);
  }

  // Start (ISO-datum eller datum+tid) för dialogens nuvarande värden.
  _creatingEventStart(ce) {
    return ce.allDay ? ce.startIso : `${ce.startIso}T${ce.startTime}:00`;
  }

  // Hämtar händelser för alla "borta hos andra föräldern"-kalendrar för
  // ett fönster kring idag (igår-imorgon, för att säkert fånga en helg-
  // händelse som redan pågår när kortet laddas) - används för att gråa ut
  // ett barn i Idag-vyn medan de är borta, se _isPersonAwayNow().
  async _maybeFetchAwayStatus() {
    const cfg = this._config;
    // Används av Idag-vyns "borta"-toning och veckoschemats "Kommer hem" -
    // inte månadskalendern (som har sin egen separat hämtade markering).
    if (!this._showToday() && !this._showWeek()) return;
    const awayCals = (cfg && cfg.away_calendars) || [];
    if (awayCals.length === 0 || !this._hass) return;
    const cache = this._awayEventsCache;
    const fresh = cache && Date.now() - cache.fetchedAt < 5 * 60 * 1000;
    if (fresh || this._awayLoading) return;

    this._awayLoading = true;
    try {
      const today = new Date();
      const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
      const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2);
      const entityIds = [...new Set(awayCals.map((a) => a.entity))];
      const data = await this._fetchCalendarEvents(entityIds, start, end);
      this._awayEventsCache = { fetchedAt: this._cacheStamp(entityIds), data };
    } finally {
      this._awayLoading = false;
    }
    this._update();
  }

  // Är personen just nu borta hos andra föräldern - dvs täcks "nu" av en
  // händelse i någon av de "borta"-kalendrar som är bundna till dem
  // (via away_calendars[].persons, se personMatchKey/_calendarSources).
  _isPersonAwayNow(p) {
    const cfg = this._config;
    const cache = this._awayEventsCache;
    if (!cache) return false;
    const key = personMatchKey(p);
    if (!key) return false;
    return (cfg.away_calendars || [])
      .filter((a) => (a.persons || []).includes(key))
      .some((a) => (cache.data[a.entity] || []).some((ev) => eventCoversNow(ev)));
  }

  // Vilka av personens borta-kalendrar som har sin sista dag på dateIso -
  // dvs kommer de hem just den dagen från just de kalendrarna (sista
  // dagen av händelsen räknas som återkomstdagen, inte dagen efter).
  // Returnerar hela borta-kalender-posterna (inte bara true/false) - inte
  // för att namnge dem i "Kommer hem"-texten (den är medvetet generisk,
  // den faktiska kalenderns egen händelsetext syns redan bredvid), utan
  // så anropande kod kan avgöra *om* det är en återkomstdag. Tar en
  // explicit cache (Idag-vyn använder _awayEventsCache, veckoschemat
  // _weekEventsCache) eftersom de täcker olika datumfönster.
  _returningAwayCalendarsOn(p, dateIso, cache) {
    const cfg = this._config;
    if (!cache) return [];
    const key = personMatchKey(p);
    if (!key) return [];
    return (cfg.away_calendars || [])
      .filter((a) => (a.persons || []).includes(key))
      .filter((a) =>
        (cache.data[a.entity] || []).some((ev) => {
          const range = eventDateRange(ev);
          return !!range && range.end === dateIso;
        })
      );
  }

  // Alla kalenderkällor - personers egna calendar_entity, "borta hos andra
  // föräldern"-kalendrar bundna till 1+ personer, och fristående "calendars"
  // som inte hör till någon person - i ett enhetligt format som veckoschema,
  // månadskalender och Idag-vyns "borta nu"-koll alla bygger på. En källa
  // hör till en persons rad om personIdxs innehåller personens index;
  // personIdxs: [] betyder att den hamnar i den delade "Övrigt"-raden.
  _calendarSources() {
    const cfg = this._config;
    if (!cfg) return [];
    // Nycklas på index, inte namn - två personer med samma (eller tomt)
    // namn ska inte kunna krocka och tappa varandras vecko-/månadsdata.
    const personSources = cfg.persons
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.calendar_entity)
      .map(({ p, idx }) => ({
        key: `person:${idx}`,
        name: this._personDisplay(p).name,
        color: p.color || "var(--primary-color)",
        calendar_entity: p.calendar_entity,
        personIdxs: [idx],
        isAway: false,
        iconKeywords: this._iconKeywordsFor(p),
      }));
    const awaySources = (cfg.away_calendars || [])
      .filter((a) => a.entity)
      .map((a, awayIdx) => ({
        key: `away:${awayIdx}`,
        name: this._calendarLabel(a.name, a.entity),
        color: a.color || "#95a5a6",
        calendar_entity: a.entity,
        personIdxs: cfg.persons
          .map((p, idx) => idx)
          .filter((idx) => (a.persons || []).includes(personMatchKey(cfg.persons[idx]))),
        isAway: true,
        iconKeywords: [],
      }));
    // Jobbkalendrar - bara medtagna (och därmed bara hämtade/synliga)
    // för den person vars kopplade HA-konto (ha_user_id) matchar den
    // faktiskt inloggade användaren i den här webbläsarsessionen. Andra
    // familjemedlemmars jobbkalendrar finns aldrig med i sources när
    // någon annan är inloggad - inte ens gömda, de begärs inte ens.
    const currentUserId = this._hass && this._hass.user ? this._hass.user.id : null;
    const workSources = cfg.persons
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.ha_user_id && currentUserId === p.ha_user_id)
      .flatMap(({ p, idx }) =>
        (p.work_calendars || []).map((w, wIdx) => ({
          key: `work:${idx}:${wIdx}`,
          name: this._calendarLabel(w.name, w.entity),
          color: w.color,
          calendar_entity: w.entity,
          personIdxs: [idx],
          isAway: false,
          iconKeywords: this._iconKeywordsFor(p),
        }))
      );
    const sharedSources = (cfg.calendars || []).map((c) => ({
      key: `cal:${c.entity}`,
      name: this._calendarLabel(c.name, c.entity),
      color: c.color,
      calendar_entity: c.entity,
      // Okopplad (default) hamnar kalendern i veckoschemats delade rad
      // (personIdxs.length === 0, se sharedSources-filtret nedanför
      // tabellbygget) - kopplad till en eller flera personer visas den
      // istället bara i deras egna rader, som away_calendars redan gör.
      personIdxs: cfg.persons
        .map((p, idx) => idx)
        .filter((idx) => (c.persons || []).includes(personMatchKey(cfg.persons[idx]))),
      isAway: false,
      iconKeywords: cfg.icon_keywords,
    }));
    return [...personSources, ...workSources, ...awaySources, ...sharedSources];
  }

  // Måndagen i den vecka som just nu visas i veckoschemat - innevarande
  // vecka + _weekViewOffset veckor (bläddrat med </>-knapparna).
  _startOfViewedWeek() {
    const today = new Date();
    const idx = weekdayIndex(today);
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() - idx + this._weekViewOffset * 7);
  }

  // Alla kalendrar hämtas parallellt (tidigare en i taget, så laddtiden
  // växte med antalet kalendrar) och via den delade cachen ovan.
  //
  // En kalender som inte svarar ger en tom lista (resten av kortet ska
  // fungera ändå), men noteras i _failedCalendars så kortet kan visa en
  // varning (_renderCalendarWarning) istället för att se ut som en tom
  // vecka, och så att den frågas om igen snart (_retryAt).
  async _fetchCalendarEvents(entityIds, start, end) {
    const results = await Promise.all(
      entityIds.map((entityId) =>
        fpcFetchCalendar(this._hass, entityId, start, end).then(
          (events) => ({ ok: true, events }),
          () => ({ ok: false, events: [] })
        )
      )
    );
    if (!this._failedCalendars) this._failedCalendars = new Set();
    const data = {};
    entityIds.forEach((entityId, i) => {
      data[entityId] = results[i].events;
      if (results[i].ok) this._failedCalendars.delete(entityId);
      else this._failedCalendars.add(entityId);
    });
    return data;
  }

  // fetchedAt att spara i en instans-cache: som vanligt, eller - om någon
  // av kalendrarna misslyckades - bakdaterad så att cachen räknas som
  // gammal redan om en minut istället för om fem.
  _cacheStamp(entityIds) {
    const failed = this._failedCalendars && entityIds.some((id) => this._failedCalendars.has(id));
    return failed ? Date.now() - FPC_EVENTS_TTL_MS + FPC_FAILED_RETRY_MS : Date.now();
  }

  _renderCalendarWarning() {
    const el = this.shadowRoot.querySelector("#fpc-cal-warning");
    if (!el) return;
    const failed = this._failedCalendars ? [...this._failedCalendars] : [];
    if (failed.length === 0) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    const names = new Map(this._calendarSources().map((src) => [src.calendar_entity, src.name]));
    const label = failed.map((id) => names.get(id) || id).join(", ");
    el.style.display = "";
    el.innerHTML = `<ha-icon icon="mdi:calendar-alert"></ha-icon><span>Kunde inte hämta ${fpcEsc(label)} - visas som tom tills den svarar igen.</span>`;
  }

  async _maybeFetchMonthEvents() {
    const cfg = this._config;
    if (!cfg || !this._showMonth() || !cfg.show_month_calendar || !this._hass) return;
    const sources = this._calendarSources();
    if (sources.length === 0) return;

    const year = this._calendarViewMonth.getFullYear();
    const month = this._calendarViewMonth.getMonth();
    const monthKey = `${year}-${month}`;
    const cache = this._monthEventsCache;
    const fresh =
      cache &&
      cache.key === monthKey &&
      cache.generation === fpcEventsGeneration &&
      Date.now() - cache.fetchedAt < FPC_EVENTS_TTL_MS;
    if (fresh || this._monthEventsLoading) return;

    this._monthEventsLoading = true;
    try {
      const gridStart = startOfCalendarGrid(year, month);
      const gridEnd = new Date(gridStart);
      gridEnd.setDate(gridEnd.getDate() + 42);

      const entityIds = [...new Set(sources.map((s) => s.calendar_entity))];
      const generation = fpcEventsGeneration;
      const data = await this._fetchCalendarEvents(entityIds, gridStart, gridEnd);
      this._monthEventsCache = { key: monthKey, fetchedAt: this._cacheStamp(entityIds), generation, data };
      this._syncEventCountdowns(data);
    } finally {
      this._monthEventsLoading = false;
    }
    this._update();
  }

  async _maybeFetchWeekEvents() {
    const cfg = this._config;
    if (!cfg || !this._showWeek() || !this._hass) return;
    const sources = this._calendarSources();
    if (sources.length === 0) return;

    const monday = this._startOfViewedWeek();
    const weekKey = isoDate(monday);
    const cache = this._weekEventsCache;
    const fresh =
      cache &&
      cache.key === weekKey &&
      cache.generation === fpcEventsGeneration &&
      Date.now() - cache.fetchedAt < FPC_EVENTS_TTL_MS;
    if (fresh || this._weekEventsLoading) return;

    this._weekEventsLoading = true;
    try {
      // Hämtar hela månadsrutnätet som veckan ligger i, inte bara själva
      // veckan - exakt samma fönster som _maybeFetchMonthEvents använder, så
      // vecka och månad delar en enda hämtning i den delade cachen
      // (fpcFetchCalendar). Rutnätet (6 veckor från måndagen på/före den
      // 1:a) täcker alltid hela veckan, och veckoschemat filtrerar ändå per
      // dag (_eventsForDateFromSources), så det bredare fönstret syns inte.
      const gridStart = startOfCalendarGrid(monday.getFullYear(), monday.getMonth());
      const gridEnd = new Date(gridStart);
      gridEnd.setDate(gridEnd.getDate() + 42);
      const entityIds = [...new Set(sources.map((s) => s.calendar_entity))];
      const generation = fpcEventsGeneration;
      const data = await this._fetchCalendarEvents(entityIds, gridStart, gridEnd);
      this._weekEventsCache = { key: weekKey, fetchedAt: this._cacheStamp(entityIds), generation, data };
      this._syncEventCountdowns(data);
    } finally {
      this._weekEventsLoading = false;
    }
    this._update();
  }

  async _maybeFetchForecast() {
    const cfg = this._config;
    if (!cfg || !this._showWeek() || !cfg.weather || !cfg.weather.show_week || !this._hass) return;
    const entityId = cfg.weather.entity;
    const cache = this._forecastCache;
    const fresh = cache && cache.entity === entityId && Date.now() - cache.fetchedAt < 20 * 60 * 1000;
    if (fresh || this._forecastLoading) return;
    this._forecastLoading = true;
    try {
      const result = await this._hass.callWS({
        type: "call_service",
        domain: "weather",
        service: "get_forecasts",
        service_data: { type: "daily" },
        target: { entity_id: entityId },
        return_response: true,
      });
      const forecast = result && result.response && result.response[entityId]
        ? result.response[entityId].forecast
        : null;
      this._forecastCache = { entity: entityId, fetchedAt: Date.now(), data: forecast || [] };
    } catch (err) {
      // Äldre HA-version eller entitet utan forecast-stöd - visa bara tomt
      this._forecastCache = { entity: entityId, fetchedAt: Date.now(), data: [] };
    }
    this._forecastLoading = false;
    this._update();
  }

  getCardSize() {
    const cfg = this._config;
    const persons = cfg ? cfg.persons.length : 1;
    const sharedRow = cfg && cfg.calendars && cfg.calendars.length > 0 ? 1 : 0;
    if (this._section === "today") return 2 + persons;
    if (this._section === "week") return 2 + persons + sharedRow;
    if (this._section === "month") return 8;
    return 3 + persons + sharedRow;
  }

  _stateObj(entityId) {
    if (!this._hass || !entityId) return undefined;
    // Kom ihåg vilka entiteter kortet faktiskt läser - se _needsUpdate.
    if (this._watchedEntities) this._watchedEntities.add(entityId);
    return this._hass.states[entityId];
  }

  // HA skickar ett nytt hass-objekt vid VARJE tillståndsändring i hela
  // installationen (ofta flera gånger i sekunden), men kortet bryr sig bara
  // om en handfull entiteter. Att bygga om hela kortet (inklusive
  // månadsrutnätet) varje gång kostade mycket på väggplattor och kunde
  // få vyn att hoppa mitt i en scroll. Rita därför bara om när:
  // - någon entitet kortet läste vid förra omritningen har ändrats
  //   (HA byter ut state-objektet vid ändring, så en referensjämförelse
  //   räcker - alla läsningar går via _stateObj, som samlar in dem),
  // - inloggad användare eller språk ändrats,
  // - dygnet bytt, eller
  // - det gått en minut (för det som beror på klockan, t.ex. "borta just nu").
  // Hämtningar (kalender, väder, ...) ritar om själva när de är klara.
  _needsUpdate(prev, hass) {
    if (!prev || !this._watchedEntities) return true;
    if (prev.user !== hass.user || prev.language !== hass.language) return true;
    if (Date.now() - (this._lastUpdateAt || 0) >= FPC_TIME_REFRESH_MS) return true;
    if (isoDate(new Date()) !== this._lastUpdateDay) return true;
    for (const entityId of this._watchedEntities) {
      if (prev.states[entityId] !== hass.states[entityId]) return true;
    }
    return false;
  }

  _friendlyState(entityId, fallback) {
    const st = this._stateObj(entityId);
    if (!st) return fallback || "Okänd entitet";
    if (st.state === "unknown" || st.state === "unavailable" || st.state === "" || st.state === "off") {
      return fallback || "Inget planerat idag";
    }
    return st.state;
  }

  // Matchar en person mot config.person (setConfig) - se personFilterKey().
  _matchesPersonFilter(p) {
    if (!this._personFilter) return true;
    const { name, slug } = personFilterKey(p);
    return name === this._personFilter || slug === this._personFilter;
  }

  // Personposten (om någon) vars ha_user_id matchar den inloggade
  // användaren i den här webbläsarsessionen - samma matchning som
  // jobbkalendrarna använder, se _calendarSources().
  _currentPerson() {
    const cfg = this._config;
    const currentUserId = this._hass && this._hass.user ? this._hass.user.id : null;
    if (!cfg || !currentUserId) return null;
    return cfg.persons.find((p) => p.ha_user_id && p.ha_user_id === currentUserId) || null;
  }

  // Vuxna (role: "adult", default) får redigera vem som helst - okopplade
  // konton (inget ha_user_id satt på någon person, t.ex. en delad
  // kiosk-inloggning) behandlas också som vuxna så att skrivskyddet bara
  // slår till när vi faktiskt vet vem som är inloggad och att den personen
  // är markerad som barn. Barn får bara redigera sin egen rad, se
  // _canEditPerson().
  _isAdultUser() {
    const me = this._currentPerson();
    return !me || me.role !== "child";
  }

  // Får den inloggade användaren redigera/lägga till händelser för person p?
  // Vuxna: alltid. Barn: bara sin egen rad (jämfört på samma sätt som
  // _currentPerson() slår upp vem "jag" är).
  _canEditPerson(p) {
    if (this._isAdultUser()) return true;
    const me = this._currentPerson();
    return !!me && p === me;
  }

  // Vilka personer en kalenderkälla (calendar_entity) hör till - se
  // personIdxs i _calendarSources(). Tom lista = delad/"Övrigt"-kalender,
  // inte kopplad till en specifik person.
  _personsForEntity(entityId) {
    const src = this._calendarSources().find((s) => s.calendar_entity === entityId);
    if (!src) return [];
    return src.personIdxs.map((idx) => this._config.persons[idx]).filter(Boolean);
  }

  // Får den inloggade användaren skriva (skapa/ändra/ta bort händelser) på
  // den här kalendern? Vuxna: alltid. Barn: sin egen kalender, plus delade/
  // "Övrigt"-kalendrar (personIdxs: []) som inte hör till någon specifik
  // person - bara kalendrar kopplade till EN ANNAN person är låsta.
  // Kontrolleras direkt i _saveCreatingEvent/_saveEditingEvent/
  // _deleteEditingEvent (enda ställena som faktiskt anropar calendar/event/
  // create|update|delete) - inte bara i UI:t, så skyddet gäller oavsett
  // vilken knapp/genväg som ledde dit.
  _canWriteToEntity(entityId) {
    if (this._isAdultUser()) return true;
    const me = this._currentPerson();
    if (!me) return true; // Okänd inloggning (t.ex. delad kiosk) - se _isAdultUser().
    const owners = this._personsForEntity(entityId);
    return owners.length === 0 || owners.includes(me);
  }

  // Kalenderkällor den inloggade användaren får skapa nya händelser på -
  // alla för vuxna, bara de egna för barn. Styr både vilken kalender en ny
  // händelse föreslås mot (_newCreatingEvent) och vilka val som visas i
  // "Kalender"-listan i dialogen (_renderCreateEventDialogContent).
  _writableCalendarSources() {
    const sources = this._calendarSources();
    if (this._isAdultUser()) return sources;
    return sources.filter((src) => this._canWriteToEntity(src.calendar_entity));
  }

  // Namn + ev. profilbild för en person - hämtas från person_entity i HA
  // om satt (friendly_name/entity_picture), annars det manuellt satta namnet.
  _personDisplay(p) {
    const st = p.person_entity ? this._stateObj(p.person_entity) : undefined;
    const name = p.name || (st && st.attributes.friendly_name) || p.person_entity || "?";
    const picture = st && st.attributes.entity_picture ? st.attributes.entity_picture : null;
    return { name, picture };
  }

  // Avatar-cirkeln (profilbild eller ikon på färgad bakgrund) - delas
  // mellan Idag-vyn och veckoschemats radhuvud.
  _personAvatarHtml(p) {
    const color = p.color || "var(--primary-color)";
    const icon = p.icon || "mdi:account";
    const pictureTag = fpcImgTag("fpc-avatar-img", this._personDisplay(p).picture);
    const picture = !!pictureTag;
    const inner = pictureTag || `<ha-icon icon="${fpcEsc(icon)}"></ha-icon>`;
    return `<div class="fpc-avatar" style="background:${picture ? "transparent" : fpcEsc(color)}">${inner}</div>`;
  }

  // Avatar ovanför namn, som en liten vertikal identitets-block - samma
  // markup i Idag-vyns personrader och veckoschemats radhuvud, se ovan.
  // Klickbar (data-person-idx) om idx anges - öppnar profilvyn med
  // personens fulla schema, se _openProfile/_syncProfileDialog.
  _personIdentityHtml(p, idx) {
    const { name } = this._personDisplay(p);
    const clickable = idx !== undefined && idx !== null;
    return `
      <div class="fpc-person-identity${clickable ? " fpc-person-identity-clickable" : ""}"${clickable ? ` data-person-idx="${idx}"` : ""}>
        ${this._personAvatarHtml(p)}
        <div class="fpc-person-name">${fpcEsc(name)}</div>
      </div>
    `;
  }

  // Person-specifika ikon-nyckelord vinner över globala (matchIcon tar
  // första träffen), så samma ord kan ge olika bild/ikon per person.
  // Visningsnamn för en kalender: namnet satt i sidopanelen, annars
  // kalenderns eget namn i HA (friendly_name) - inte det råa entity_id:t.
  // Normaliseringen fyller i entity_id som namn när inget satts, så det
  // räknas också som "inget namn".
  _calendarLabel(name, entityId) {
    return name && name !== entityId ? name : this._entityLabel(entityId);
  }

  // Läsbart namn för en entitet (friendly_name), annars entity_id:t.
  _entityLabel(entityId) {
    const st = this._hass && this._hass.states ? this._hass.states[entityId] : null;
    return (st && st.attributes && st.attributes.friendly_name) || entityId;
  }

  _iconKeywordsFor(p) {
    const cfg = this._config;
    const personKw = (p && p.icon_keywords) || [];
    return [...personKw, ...cfg.icon_keywords];
  }

  // Text-rader för "Idag" - en rad per entitet i p.entities med ett
  // "riktigt" state. Om alla är tomma/okonfigurerade visas en enda
  // placeholder-rad istället för flera identiska "Inget planerat idag".
  // Bär med sig entityId så raden kan använda sensorns egen entity_picture
  // (se _renderTodayLine) istället för bara ikon-nyckelord.
  _personTodayLines(p) {
    const ids = Array.isArray(p.entities) ? p.entities : [];
    if (ids.length === 0) return [{ text: "Inget planerat idag", entityId: null }];
    const lines = ids.map((eid) => ({ text: this._friendlyState(eid), entityId: eid }));
    const real = lines.filter((l) => l.text !== "Inget planerat idag");
    return real.length > 0 ? real : [{ text: "Inget planerat idag", entityId: null }];
  }

  // HTML för en Idag-rad. Har sensorn en egen entity_picture visas bara
  // en förstorad bild utan text - texten (ofta ett rått state som "off")
  // är sällan meningsfull när det redan finns en bild som säger samma
  // sak. Annars: ikon-nyckelord-badge (om något matchar) + texten som förut.
  _renderTodayLine(line, keywords) {
    const st = this._stateObj(line.entityId);
    const pictureTag = fpcImgTag("fpc-state-picture", st && st.attributes && st.attributes.entity_picture);
    if (pictureTag) {
      return `<div class="fpc-person-state-line fpc-person-state-picture">${pictureTag}</div>`;
    }
    return `<div class="fpc-person-state-line">${renderKeywordLabel(matchIcon(line.text, keywords), line.text)}</div>`;
  }

  _todayKey() {
    // JS getDay(): 0=söndag ... 6=lördag -> vi vill 0=måndag
    const jsDay = new Date().getDay();
    return (jsDay + 6) % 7;
  }

  _render() {
    if (!this._config) return;
    const cfg = this._config;

    const style = `
      <style>
        ha-card.fpc { padding: 16px 16px 20px 16px; }
        .fpc-header {
          display: flex; align-items: center; justify-content: space-between;
          cursor: pointer; user-select: none;
        }
        .fpc-title { font-size: 1.2em; font-weight: 500; }
        .fpc-toggle {
          transition: transform 0.2s ease;
          color: var(--secondary-text-color);
        }
        .fpc-toggle.collapsed { transform: rotate(-90deg); }
        .fpc-today {
          overflow: hidden;
          max-height: 800px;
          transition: max-height 0.25s ease, opacity 0.2s ease, margin 0.2s ease;
          opacity: 1;
        }
        .fpc-today.collapsed { max-height: 0; opacity: 0; margin: 0; }
        .fpc-person-row {
          display: flex; align-items: center; gap: 12px;
          padding: 10px 0; border-bottom: 1px solid var(--divider-color);
        }
        .fpc-person-row:last-child { border-bottom: none; }
        .fpc-person-away { opacity: 0.45; filter: grayscale(1); }
        .fpc-person-returning { font-size: 0.8em; color: var(--primary-color); margin-bottom: 2px; }
        .fpc-person-identity {
          display: flex; flex-direction: column; align-items: center;
          gap: 4px; flex-shrink: 0;
        }
        .fpc-person-identity-clickable { cursor: pointer; }
        .fpc-person-identity-clickable:hover .fpc-person-name { text-decoration: underline; }
        .fpc-avatar {
          width: 36px; height: 36px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          flex-shrink: 0; color: white; overflow: hidden;
        }
        .fpc-avatar-img { width: 100%; height: 100%; object-fit: cover; }
        .fpc-person-info { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
        .fpc-person-name {
          font-weight: 500; font-size: 0.78em; text-align: center;
          max-width: 56px; overflow: hidden; text-overflow: ellipsis;
        }
        .fpc-person-state-row {
          display: flex; flex-direction: row; flex-wrap: wrap;
          align-items: center; gap: 4px 10px;
        }
        .fpc-person-state-line {
          color: var(--secondary-text-color); font-size: 0.88em;
          overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        .fpc-person-state-picture { margin-top: 2px; }
        .fpc-cal-warning {
          display: flex; align-items: center; gap: 6px; margin-top: 12px;
          padding: 6px 10px; border-radius: 8px; font-size: 0.85em;
          color: var(--warning-color, #b26a00);
          background: rgba(255, 152, 0, 0.12);
        }
        .fpc-cal-warning ha-icon { --mdc-icon-size: 18px; flex: none; }
        .fpc-todo-list { display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
        .fpc-todo-line {
          display: flex; align-items: center; gap: 6px;
          font-size: 0.88em; color: var(--primary-text-color); min-width: 0;
        }
        .fpc-todo-check {
          --mdc-icon-size: 20px; cursor: pointer; flex: none;
          color: var(--secondary-text-color);
        }
        .fpc-todo-check:hover { color: var(--primary-color); }
        .fpc-todo-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .fpc-todo-due { flex: none; font-size: 0.85em; color: var(--secondary-text-color); }
        .fpc-todo-overdue .fpc-todo-due { color: var(--error-color, #db4437); font-weight: 500; }
        .fpc-todo-shared { margin-top: 10px; }
        .fpc-todo-shared-title { font-size: 0.82em; color: var(--secondary-text-color); margin-bottom: 2px; }
        .fpc-todo-error { font-size: 0.82em; color: var(--error-color, #db4437); margin-top: 4px; }
        .fpc-state-picture { width: 40px; height: 40px; border-radius: 50%; object-fit: cover; }
        .fpc-general-row {
          display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
          padding-top: 14px; margin-top: 4px;
        }
        .fpc-general-empty {
          color: var(--secondary-text-color); font-size: 0.85em; font-style: italic;
        }
        .fpc-general-badge {
          display: flex; flex-direction: column; align-items: center; gap: 4px;
        }
        .fpc-general-circle {
          width: 40px; height: 40px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          background: var(--state-icon-active-color, #f39c12);
          color: white;
        }
        .fpc-general-circle-img { width: 100%; height: 100%; object-fit: cover; }
        .fpc-week {
          margin-top: 20px; padding-top: 16px;
          border-top: 1px solid var(--divider-color);
        }
        .fpc-week-title {
          font-weight: 500; font-size: 1.05em;
        }
        table.fpc-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
        table.fpc-table th, table.fpc-table td {
          padding: 6px 4px; text-align: center; font-size: 0.82em;
          vertical-align: top; word-break: break-word;
        }
        table.fpc-table th {
          font-weight: 500; color: var(--secondary-text-color);
          border-bottom: 1px solid var(--divider-color);
        }
        table.fpc-table th.fpc-today-col, table.fpc-table td.fpc-today-col {
          background: var(--primary-color); color: white; border-radius: 6px;
        }
        .fpc-week-event { cursor: pointer; }
        .fpc-week-event:hover { text-decoration: underline; }
        table.fpc-table td.fpc-person-col {
          text-align: left; font-weight: 500; white-space: nowrap;
        }
        table.fpc-table tr td { border-bottom: 1px solid var(--divider-color); }
        table.fpc-table tr:last-child td { border-bottom: none; }
        .fpc-countdowns {
          display: flex; gap: 10px; overflow-x: auto; padding-bottom: 14px;
          margin-bottom: 4px; border-bottom: 1px solid var(--divider-color);
        }
        .fpc-countdowns::-webkit-scrollbar { height: 4px; }
        .fpc-cd-chip {
          flex: 0 0 auto; min-width: 84px;
          display: flex; flex-direction: column; align-items: center; gap: 2px;
          padding: 8px 10px;
        }
        .fpc-cd-chip.fpc-cd-pinned { border: 1px solid var(--primary-color); border-radius: 12px; }
        .fpc-cd-icon {
          width: 44px; height: 44px; border-radius: 50%;
          display: flex; align-items: center; justify-content: center;
          background: var(--secondary-background-color, rgba(127,127,127,0.15));
          color: var(--primary-color);
        }
        .fpc-cd-picture { width: 44px; height: 44px; object-fit: contain; }
        .fpc-cd-days { font-size: 0.78em; font-weight: 500; color: var(--primary-color); }
        .fpc-cd-name { font-size: 0.78em; font-weight: 500; text-align: center; line-height: 1.15; }
        .fpc-cd-empty { color: var(--secondary-text-color); font-size: 0.85em; font-style: italic; }
        .fpc-weather-row {
          display: flex; align-items: center; gap: 10px; padding: 8px 0 14px 0;
          border-bottom: 1px solid var(--divider-color); margin-bottom: 4px;
        }
        .fpc-weather-icon { --mdc-icon-size: 32px; color: var(--primary-color); }
        .fpc-weather-temp { font-size: 1.3em; font-weight: 600; }
        .fpc-weather-condition { color: var(--secondary-text-color); font-size: 0.85em; }
        tr.fpc-weather-week-row td, tr.fpc-weather-week-row th {
          padding-bottom: 10px;
        }
        .fpc-weather-week-cell {
          display: flex; flex-direction: column; align-items: center; gap: 2px;
        }
        .fpc-weather-week-cell ha-icon { --mdc-icon-size: 18px; color: var(--primary-color); }
        .fpc-weather-week-temp { font-size: 0.78em; }
        .fpc-kw-icon { --mdc-icon-size: 18px; margin-right: 4px; vertical-align: -4px; }
        .fpc-kw-emoji { margin-right: 4px; }
        .fpc-kw-only { cursor: default; }
        .fpc-kw-only > .fpc-kw-icon, .fpc-kw-only > .fpc-kw-emoji, .fpc-kw-only > .fpc-kw-image { margin-right: 0; }
        .fpc-kw-image {
          width: 18px; height: 18px; border-radius: 50%; object-fit: cover;
          margin-right: 4px; vertical-align: -4px;
        }
        .fpc-month { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--divider-color); }
        .fpc-month-header {
          display: flex; align-items: center; justify-content: space-between;
          margin-bottom: 10px;
        }
        .fpc-month-title { font-weight: 500; font-size: 1.05em; }
        .fpc-month-nav {
          background: none; border: none; color: var(--primary-color);
          font-size: 1.3em; cursor: pointer; padding: 4px 10px; line-height: 1;
        }
        .fpc-month-grid { display: flex; flex-direction: column; }
        .fpc-month-weekday-row { display: flex; align-items: flex-end; }
        .fpc-month-weekday-cells { display: flex; flex: 1 1 0; min-width: 0; }
        .fpc-month-weekday {
          flex: 1 1 0; min-width: 0; text-align: center; font-size: 0.72em;
          color: var(--secondary-text-color); padding-bottom: 4px;
        }
        /* Fast bredd, samma på header-radens spacer och varje veckas
           nummer-etikett, så de alltid hamnar i linje - måste ligga
           UTANFÖR .fpc-month-week, annars räknar dess 7-kolumners
           procent-baserade stapelpositioner (_monthEventBarsHtml) fel. */
        .fpc-month-weeknum-spacer, .fpc-month-weeknum-label {
          flex: 0 0 20px; width: 20px;
        }
        .fpc-month-weeknum-label {
          display: flex; align-items: center; justify-content: center;
          font-size: 0.68em; color: var(--secondary-text-color);
        }
        .fpc-month-week-row { display: flex; align-items: stretch; }
        .fpc-month-week { position: relative; display: flex; flex: 1 1 0; min-width: 0; margin-bottom: 3px; }
        .fpc-month-cell {
          flex: 1 1 0; min-width: 0; position: relative; min-height: 46px;
          border-radius: 4px; padding: 4px;
          display: flex; flex-direction: column; align-items: flex-start;
          cursor: pointer; background: var(--secondary-background-color, rgba(127,127,127,0.06));
          /* Ingen margin/gap mellan cellerna - staplarnas left/width räknas
             ut som exakta procentandelar av veckoradens bredd (se
             _monthEventBarsHtml) och skulle annars hamna fel om cellerna
             åt av bredden med marginaler. Tunn inset-skugga ger ändå en
             visuell avgränsning utan att påverka layout-geometrin. */
          box-shadow: inset 0 0 0 1px var(--card-background-color, white);
        }
        .fpc-month-cell.fpc-outside { opacity: 0.35; }
        .fpc-month-cell.fpc-today-cell {
          background: var(--primary-color); color: white;
        }
        .fpc-month-cell.fpc-selected { outline: 2px solid var(--primary-color); }
        .fpc-month-daynum { font-size: 0.82em; }
        /* Absolut-positionerade inom sin .fpc-month-week (inte CSS Grid) -
           left/width räknas ut i procent av veckoradens bredd i JS
           (_monthEventBarsHtml). Grid-baserad positionering (grid-column +
           justify-self:stretch) visade sig inte tillförlitligt fylla ut
           sin kolumnbredd i praktiken - staplarna kollapsade till några få
           pixlar. Absolut positionering med procentsatser är entydigt och
           beror inte på grid-stretch-semantik. */
        .fpc-month-event-bar {
          position: absolute; height: 13px; border-radius: 3px;
          pointer-events: none; box-sizing: border-box;
          color: white; font-size: 0.62em; line-height: 13px; padding: 0 3px;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .fpc-month-event-bar .fpc-kw-icon, .fpc-month-event-bar .fpc-kw-emoji {
          --mdc-icon-size: 11px; margin-right: 2px; vertical-align: -1px;
        }
        .fpc-month-event-bar .fpc-kw-image {
          width: 11px; height: 11px; margin-right: 2px; vertical-align: -1px;
        }
        .fpc-month-overflow {
          position: absolute; right: 3px; bottom: 2px; font-size: 0.62em;
          color: var(--secondary-text-color); font-weight: 600;
        }
        .fpc-month-away-line {
          position: absolute; height: 3px; border-radius: 2px; pointer-events: none;
        }
        .fpc-month-cell.fpc-today-cell .fpc-month-overflow { color: white; opacity: 0.85; }
        .fpc-month-daydetail { margin-top: 12px; }
        .fpc-month-daydetail-title { font-weight: 500; margin-bottom: 6px; font-size: 0.92em; }
        .fpc-month-event {
          display: flex; align-items: center; gap: 8px; padding: 6px 8px;
          border-radius: 6px; margin-bottom: 4px; font-size: 0.85em;
          background: var(--secondary-background-color, rgba(127,127,127,0.06));
        }
        .fpc-month-event.fpc-month-event-editable { cursor: pointer; }
        .fpc-month-event.fpc-month-event-editable:hover { filter: brightness(0.95); }
        .fpc-month-event-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
        .fpc-month-event-time {
          flex-shrink: 0; font-variant-numeric: tabular-nums; opacity: 0.7;
          min-width: 2.8em;
        }
        .fpc-month-event-time-allday { font-style: italic; }
        .fpc-month-event-location { opacity: 0.7; font-size: 0.92em; }
        .fpc-month-event.fpc-month-event-hidden { opacity: 0.55; }
        .fpc-month-event-hidden-tag {
          font-size: 0.78em; font-style: italic; opacity: 0.8; margin-left: 2px;
        }
        .fpc-month-event-empty { color: var(--secondary-text-color); font-size: 0.85em; font-style: italic; }
        .fpc-header-left { display: flex; align-items: center; gap: 8px; }
        .fpc-header-right { display: flex; align-items: center; gap: 4px; }
        .fpc-badge {
          background: var(--error-color, #db4437); color: white; border-radius: 10px;
          font-size: 0.7em; font-weight: 600; padding: 1px 7px; line-height: 1.4;
        }
        .fpc-tts-btn { --mdc-icon-size: 22px; color: var(--secondary-text-color); cursor: pointer; }
        .fpc-tts-btn:hover { color: var(--primary-color); }
        .fpc-month-todaybtn {
          background: none; border: 1px solid var(--divider-color); border-radius: 14px;
          padding: 3px 10px; font-size: 0.78em; color: var(--primary-text-color); cursor: pointer;
        }
        .fpc-month-filters { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
        .fpc-filter-chip {
          border-radius: 14px; padding: 4px 10px; font-size: 0.78em; cursor: pointer;
          border: 1px solid var(--divider-color); opacity: 0.4;
          display: flex; align-items: center; gap: 4px;
        }
        .fpc-filter-chip.fpc-filter-active { opacity: 1; }
        .fpc-filter-dot { width: 8px; height: 8px; border-radius: 50%; }
        .fpc-month-cell.fpc-dragging { outline: 2px dashed var(--primary-color); }
        .fpc-week-header-row {
          display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;
        }
        .fpc-week-nav-group { display: flex; align-items: center; gap: 2px; }
        .fpc-share-btn {
          background: none; border: 1px solid var(--divider-color); border-radius: 14px;
          padding: 4px 10px; font-size: 0.78em; color: var(--primary-text-color); cursor: pointer;
        }
        .fpc-add-event-btn {
          margin-top: 6px; background: none; border: 1px dashed var(--primary-color);
          color: var(--primary-color); border-radius: 6px; padding: 6px 10px;
          font-size: 0.82em; cursor: pointer; width: 100%;
        }
        .fpc-create-dialog {
          border: none; border-radius: 12px; padding: 0;
          max-width: 380px; width: calc(100% - 40px);
          background: var(--card-background-color, white); color: var(--primary-text-color);
        }
        .fpc-create-dialog::backdrop { background: rgba(0,0,0,0.5); }
        .fpc-create-dialog-inner { padding: 16px; }
        .fpc-create-dialog-title { font-weight: 500; font-size: 1.05em; margin-bottom: 12px; }
        .fpc-create-field { margin-bottom: 10px; }
        .fpc-create-field-label {
          display: block; font-size: 0.8em; color: var(--secondary-text-color); margin-bottom: 3px;
        }
        .fpc-create-dialog input, .fpc-create-dialog select, .fpc-create-dialog textarea {
          width: 100%; box-sizing: border-box; padding: 7px;
          border: 1px solid var(--divider-color); border-radius: 6px;
          background: var(--card-background-color); color: var(--primary-text-color);
          font-size: 0.92em; font-family: inherit;
        }
        .fpc-create-dialog textarea { resize: vertical; }
        .fpc-create-image-picker { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .fpc-create-image-thumb {
          width: 32px; height: 32px; border-radius: 6px; object-fit: cover; flex-shrink: 0;
        }
        .fpc-create-image-btn, .fpc-create-image-remove {
          border: 1px solid var(--divider-color); border-radius: 6px; background: none;
          color: var(--primary-text-color); padding: 6px 10px; font-size: 0.82em; cursor: pointer;
        }
        .fpc-create-image-btn:disabled { opacity: 0.6; cursor: default; }
        .fpc-create-row { display: flex; gap: 8px; }
        .fpc-create-row .fpc-create-field { flex: 1; min-width: 0; }
        .fpc-create-interval-row {
          display: flex; align-items: center; gap: 6px; font-size: 0.92em; white-space: nowrap;
        }
        .fpc-create-interval-row input { width: 56px !important; flex: 0 0 auto !important; }
        .fpc-create-checkbox-row {
          display: flex; align-items: center; gap: 8px; margin-bottom: 10px; font-size: 0.92em;
        }
        .fpc-create-hint {
          font-size: 0.76em; color: var(--secondary-text-color); margin: -4px 0 10px 0;
        }
        .fpc-create-error {
          font-size: 0.82em; color: var(--error-color, #db4437); margin-bottom: 8px;
        }
        .fpc-create-form-actions { display: flex; gap: 8px; margin-top: 4px; }
        .fpc-create-form-actions button {
          flex: 1; padding: 8px; border-radius: 6px; border: none; cursor: pointer; font-size: 0.92em;
        }
        .fpc-create-save { background: var(--primary-color); color: white; }
        .fpc-create-save:disabled { opacity: 0.5; cursor: default; }
        .fpc-create-cancel { background: none; border: 1px solid var(--divider-color) !important; }
        .fpc-create-delete {
          background: none; border: 1px solid var(--error-color, #db4437) !important;
          color: var(--error-color, #db4437); flex: 0 0 auto !important; padding: 8px 12px !important;
        }
        .fpc-create-delete:disabled { opacity: 0.5; cursor: default; }
        .fpc-profile-dialog { max-width: 420px; max-height: 80vh; }
        .fpc-profile-dialog-inner { display: flex; flex-direction: column; max-height: calc(80vh - 32px); }
        .fpc-profile-dialog-header {
          display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-shrink: 0;
        }
        .fpc-profile-dialog-title { font-weight: 500; font-size: 1.1em; }
        .fpc-profile-dialog-body { overflow-y: auto; flex: 1; margin: -2px 0 12px 0; }
        .fpc-profile-loading, .fpc-profile-empty {
          color: var(--secondary-text-color); font-size: 0.9em; font-style: italic; padding: 8px 0;
        }
        .fpc-profile-day { margin-bottom: 12px; }
        .fpc-profile-day-label {
          font-size: 0.8em; font-weight: 500; color: var(--secondary-text-color);
          margin-bottom: 4px; text-transform: uppercase;
        }
        .fpc-profile-day-today .fpc-profile-day-label { color: var(--primary-color); }
        .fpc-profile-event {
          display: flex; align-items: baseline; gap: 8px; padding: 3px 0; font-size: 0.92em;
        }
        .fpc-profile-event-time {
          flex-shrink: 0; width: 46px; color: var(--secondary-text-color); font-size: 0.85em;
        }
        .fpc-profile-event-text { min-width: 0; overflow-wrap: break-word; }
      </style>
    `;

    const showToday = this._showToday();
    const showWeek = this._showWeek();
    const showMonth = this._showMonth();
    // Sektioner har normalt ett övre margin/border som avstånd till
    // föregående sektion - ful som topp-luft när sektionen är den enda
    // (eller allra första) synliga i ett kort som bara visar en del.
    const weekNoTopSpace = !showToday;
    const monthNoTopSpace = !showToday && !showWeek;

    this.shadowRoot.innerHTML = `
      ${style}
      <ha-card class="fpc">
        ${showToday ? `
        <div class="fpc-countdowns" id="fpc-countdowns"></div>
        <div class="fpc-weather-row" id="fpc-weather"></div>
        <div class="fpc-header" id="fpc-header">
          <div class="fpc-header-left">
            <div class="fpc-title">${fpcEsc(cfg.title)}</div>
            <div class="fpc-badge" id="fpc-badge" style="display:none"></div>
          </div>
          <div class="fpc-header-right">
            <ha-icon class="fpc-tts-btn" id="fpc-tts-btn" icon="mdi:volume-high" style="display:none"></ha-icon>
            <ha-icon class="fpc-toggle${this._collapsed ? " collapsed" : ""}" id="fpc-toggle" icon="mdi:chevron-down"></ha-icon>
          </div>
        </div>
        <div class="fpc-today${this._collapsed ? " collapsed" : ""}" id="fpc-today">
          <div id="fpc-persons"></div>
          <div id="fpc-todos-shared"></div>
          <div class="fpc-general-row" id="fpc-general"></div>
        </div>
        ` : ""}
        ${showWeek || showMonth ? `<div class="fpc-cal-warning" id="fpc-cal-warning" style="display:none"></div>` : ""}
        ${showWeek ? `
        <div class="fpc-week"${weekNoTopSpace ? ' style="margin-top:0;padding-top:0;border-top:none;"' : ""}>
          <div class="fpc-week-header-row">
            <div class="fpc-week-nav-group">
              <button class="fpc-month-nav" id="fpc-week-prev">‹</button>
              <div class="fpc-week-title" id="fpc-week-title">Veckoschema</div>
              <button class="fpc-month-nav" id="fpc-week-next">›</button>
            </div>
            <button class="fpc-share-btn" id="fpc-share-btn">Dela</button>
          </div>
          <table class="fpc-table" id="fpc-table"></table>
        </div>
        ` : ""}
        ${showMonth ? `
        <div class="fpc-month" id="fpc-month-section"${monthNoTopSpace ? ' style="margin-top:0;padding-top:0;border-top:none;"' : ""}>
          <div class="fpc-month-header">
            <button class="fpc-month-nav" id="fpc-month-prev">‹</button>
            <div class="fpc-month-title" id="fpc-month-title"></div>
            <button class="fpc-month-nav" id="fpc-month-next">›</button>
          </div>
          <div style="display:flex; justify-content:center; margin-bottom:8px;">
            <button class="fpc-month-todaybtn" id="fpc-month-today-btn">Hoppa till idag</button>
          </div>
          <div class="fpc-month-filters" id="fpc-month-filters"></div>
          <div class="fpc-month-grid" id="fpc-month-grid"></div>
          <div class="fpc-month-daydetail" id="fpc-month-daydetail"></div>
        </div>
        ` : ""}
      </ha-card>
      <dialog class="fpc-create-dialog" id="fpc-create-dialog"></dialog>
      <dialog class="fpc-create-dialog fpc-profile-dialog" id="fpc-profile-dialog"></dialog>
    `;

    const headerEl = this.shadowRoot.querySelector("#fpc-header");
    if (headerEl) {
      headerEl.addEventListener("click", () => {
        this._collapsed = !this._collapsed;
        this.shadowRoot.querySelector("#fpc-today").classList.toggle("collapsed", this._collapsed);
        this.shadowRoot.querySelector("#fpc-toggle").classList.toggle("collapsed", this._collapsed);
      });
    }

    const weekPrevEl = this.shadowRoot.querySelector("#fpc-week-prev");
    if (weekPrevEl) {
      weekPrevEl.addEventListener("click", () => {
        this._weekViewOffset -= 1;
        this._maybeFetchWeekEvents();
        this._update();
      });
    }
    const weekNextEl = this.shadowRoot.querySelector("#fpc-week-next");
    if (weekNextEl) {
      weekNextEl.addEventListener("click", () => {
        this._weekViewOffset += 1;
        this._maybeFetchWeekEvents();
        this._update();
      });
    }

    const monthPrevEl = this.shadowRoot.querySelector("#fpc-month-prev");
    if (monthPrevEl) {
      monthPrevEl.addEventListener("click", () => {
        this._calendarViewMonth = new Date(
          this._calendarViewMonth.getFullYear(),
          this._calendarViewMonth.getMonth() - 1,
          1
        );
        this._selectedDate = null;
        this._maybeFetchMonthEvents();
        this._update();
      });
    }
    const monthNextEl = this.shadowRoot.querySelector("#fpc-month-next");
    if (monthNextEl) {
      monthNextEl.addEventListener("click", () => {
        this._calendarViewMonth = new Date(
          this._calendarViewMonth.getFullYear(),
          this._calendarViewMonth.getMonth() + 1,
          1
        );
        this._selectedDate = null;
        this._maybeFetchMonthEvents();
        this._update();
      });
    }

    const monthTodayBtnEl = this.shadowRoot.querySelector("#fpc-month-today-btn");
    if (monthTodayBtnEl) {
      monthTodayBtnEl.addEventListener("click", () => {
        const today = new Date();
        this._calendarViewMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        this._selectedDate = isoDate(today);
        this._maybeFetchMonthEvents();
        this._update();
      });
    }

    const ttsBtnEl = this.shadowRoot.querySelector("#fpc-tts-btn");
    if (ttsBtnEl) {
      ttsBtnEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._speakToday();
      });
    }

    const shareBtnEl = this.shadowRoot.querySelector("#fpc-share-btn");
    if (shareBtnEl) {
      shareBtnEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this._shareWeek();
      });
    }

    // Engångslyssnare på själva <dialog>-elementet (inte dess innehåll,
    // som byggs om vid varje fältändring i _renderCreateEventDialogContent)
    // - fångar stängning via Esc-tangenten. _render() skapar ett helt nytt
    // <dialog>-element varje gång den körs, så ingen risk att lyssnare
    // staplas här som med document-pointerup ovan.
    this.shadowRoot.querySelector("#fpc-create-dialog").addEventListener("cancel", () => {
      this._creatingEvent = null;
      this._creatingEventError = false;
      this._creatingEventImageError = false;
      this._creatingEventImageUploading = false;
    });

    // Samma mönster som ovan, för profildialogen (barnets/personens fulla
    // schema) - fångar stängning via Esc-tangenten.
    this.shadowRoot.querySelector("#fpc-profile-dialog").addEventListener("cancel", () => {
      this._closeProfile();
    });

    // Global pointerup fångar drag-avslut även om man släpper utanför en cell.
    // _render() kan köras flera gånger på samma instans (t.ex. varje gång
    // setConfig anropas igen under redigering) - ta bort en ev. tidigare
    // lyssnare först så de inte staplas på document.
    //
    // På touch blir ett svep som börjar på en dagcell (dvs vanlig scroll
    // av sidan) en pointercancel, inte en pointerup. Utan en egen
    // cancel-lyssnare fastnade _dragging=true, och NÄSTA tryck var som
    // helst (ett event i dagslistan, månadspilarna, ett annat kort)
    // avslutade det gamla draget - valde/avmarkerade dagen där svepet
    // började, så dagslistan ritades om och innehållet flyttade sig under
    // fingret innan click hann landa. Därför: bara samma pekare som
    // startade draget får avsluta det, och cancel avbryter utan att välja.
    if (this._onPointerUp) {
      document.removeEventListener("pointerup", this._onPointerUp);
    }
    if (this._onPointerCancel) {
      document.removeEventListener("pointercancel", this._onPointerCancel);
    }
    this._onPointerUp = (ev) => {
      if (ev.pointerId !== this._dragPointerId) return;
      this._finishDrag();
    };
    this._onPointerCancel = (ev) => {
      if (ev.pointerId !== this._dragPointerId) return;
      this._cancelDrag();
    };
    document.addEventListener("pointerup", this._onPointerUp);
    document.addEventListener("pointercancel", this._onPointerCancel);

    this._built = true;
    this._update();
  }

  disconnectedCallback() {
    if (this._onPointerUp) {
      document.removeEventListener("pointerup", this._onPointerUp);
    }
    if (this._onPointerCancel) {
      document.removeEventListener("pointercancel", this._onPointerCancel);
    }
    this._cancelDrag();
  }

  _speakToday() {
    const cfg = this._config;
    if (!cfg.tts || !this._hass) return;
    const parts = cfg.persons.map((p) => {
      const { name } = this._personDisplay(p);
      return `${name}: ${this._personTodayLines(p).map((l) => l.text).join(", ")}`;
    });
    const activeGeneral = cfg.general.filter((g) => {
      const st = this._stateObj(g.entity);
      return st && st.state === "on";
    });
    if (activeGeneral.length > 0) {
      parts.push(`Kom ihåg: ${activeGeneral.map((g) => g.name || g.entity).join(", ")}`);
    }
    const message = `Idag. ${parts.join(". ")}.`;
    this._hass
      .callService("tts", "speak", {
        entity_id: cfg.tts.tts_entity,
        media_player_entity_id: cfg.tts.media_player,
        message,
      })
      .catch(() => {});
  }

  // Rader för en veckodag från en uppsättning kalenderkällor (redan
  // filtrerat på _hiddenSources) - delas mellan veckotabellen och delningen.
  _weekDayEvents(sources, dateIso) {
    return this._eventsForDateFromSources(dateIso, this._weekEventsCache, sources).filter(
      (ev) => !this._hiddenSources.has(ev.sourceKey) && !ev.hidden
    );
  }

  _weekDates() {
    const monday = this._startOfViewedWeek();
    return DAY_KEYS.map((_, i) => {
      const d = new Date(monday);
      d.setDate(d.getDate() + i);
      return isoDate(d);
    });
  }

  _shareWeek() {
    const cfg = this._config;
    const todayIdx = this._weekViewOffset === 0 ? this._todayKey() : -1;
    const weekDates = this._weekDates();
    const sources = this._calendarSources();
    const lines = [cfg.title, ""];

    cfg.persons.forEach((p, idx) => {
      const { name } = this._personDisplay(p);
      const personSrcs = sources.filter((s) => s.personIdxs.includes(idx));
      lines.push(name + ":");
      weekDates.forEach((dateIso, i) => {
        const events = this._weekDayEvents(personSrcs, dateIso);
        const val = events.length > 0 ? events.map((ev) => ev.summary || "(utan titel)").join(", ") : "–";
        lines.push(`  ${DAY_LABELS[i]}${i === todayIdx ? " (idag)" : ""}: ${val}`);
      });
      lines.push("");
    });

    const sharedSources = sources.filter((s) => s.personIdxs.length === 0);
    if (sharedSources.length > 0) {
      lines.push(cfg.calendars_label + ":");
      weekDates.forEach((dateIso, i) => {
        const events = this._weekDayEvents(sharedSources, dateIso);
        const val = events.length > 0 ? events.map((ev) => ev.summary || "(utan titel)").join(", ") : "–";
        lines.push(`  ${DAY_LABELS[i]}${i === todayIdx ? " (idag)" : ""}: ${val}`);
      });
    }
    const text = lines.join("\n");

    if (navigator.share) {
      navigator.share({ title: cfg.title, text }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard
        .writeText(text)
        .then(() => {
          const btn = this.shadowRoot.querySelector("#fpc-share-btn");
          if (btn) {
            const original = btn.textContent;
            btn.textContent = "Kopierat!";
            setTimeout(() => (btn.textContent = original), 1500);
          }
        })
        .catch(() => {});
    }
  }

  _update() {
    if (!this._config || !this._hass) return;
    const cfg = this._config;
    // Fylls på av _stateObj under omritningen nedan - se _needsUpdate.
    this._watchedEntities = new Set();
    this._lastUpdateAt = Date.now();
    this._lastUpdateDay = isoDate(new Date());
    this._renderCalendarWarning();

    const ttsBtn = this.shadowRoot.querySelector("#fpc-tts-btn");
    if (ttsBtn) ttsBtn.style.display = cfg.tts ? "" : "none";

    // Nedräkningar - överst
    const cdEl = this.shadowRoot.querySelector("#fpc-countdowns");
    if (cdEl) {
      if (cfg.countdowns.items.length === 0 && this._eventCountdowns.length === 0) {
        cdEl.style.display = "none";
      } else {
        cdEl.style.display = "";
      }
      const items = cfg.countdowns.items
        .map((it) => {
          const st = this._stateObj(it.entity);
          // date_attribute är valfritt - vissa sensorer (t.ex. färdiga
          // "dagar kvar"-integrationer) har redan ett antal dagar som
          // state och lägger själva datumet i ett attribut istället.
          const dateVal = st ? (it.date_attribute ? st.attributes[it.date_attribute] : st.state) : undefined;
          const days = dateVal !== undefined ? daysUntil(dateVal) : null;
          const picture = st && st.attributes.entity_picture ? st.attributes.entity_picture : null;
          // Faller tillbaka på entitetens friendly_name istället för det
          // råa entity_id:t när inget namn satts på nedräkningen i panelen.
          const displayName = it.name || (st && st.attributes.friendly_name) || it.entity;
          return { ...it, days, picture, displayName };
        })
        .concat(
          // Händelser markerade "Visa i nedräkningen" i redigera-dialogen.
          // Ikon från ikon-nyckelorden om titeln matchar, annars kalender-ikonen.
          this._eventCountdowns.map((ev) => ({
            entity: `${ev.entity_id}|${ev.uid}`,
            displayName: ev.summary || "(utan titel)",
            days: daysUntil(ev.start),
            picture: null,
            badge: renderKeywordBadge(matchIcon(ev.summary, cfg.icon_keywords)),
          }))
        )
        .filter((it) => it.days !== null);

      const upcoming = items.filter((it) => it.days >= 0).sort((a, b) => a.days - b.days);
      const selected = upcoming.slice(0, cfg.countdowns.max_shown);
      const selectedEntities = new Set(selected.map((it) => it.entity));
      items
        .filter((it) => it.pinned && !selectedEntities.has(it.entity))
        .forEach((it) => selected.push(it));
      selected.sort((a, b) => a.days - b.days);

      if (selected.length === 0) {
        cdEl.innerHTML = `<div class="fpc-cd-empty">Inga nedräkningar</div>`;
      } else {
        cdEl.innerHTML = selected
          .map(
            (it) => `
              <div class="fpc-cd-chip${it.pinned ? " fpc-cd-pinned" : ""}">
                ${
                  (it.picture && fpcImgTag("fpc-cd-picture", it.picture)) ||
                  `<div class="fpc-cd-icon">${it.badge || `<ha-icon icon="${fpcEsc(it.icon || "mdi:calendar-star")}"></ha-icon>`}</div>`
                }
                <div class="fpc-cd-name">${fpcEsc(it.displayName)}</div>
                <div class="fpc-cd-days">${daysLabel(it.days)}</div>
              </div>
            `
          )
          .join("");
      }
    }

    // Aktuellt väder
    const weatherEl = this.shadowRoot.querySelector("#fpc-weather");
    if (weatherEl) {
      if (!cfg.weather) {
        weatherEl.style.display = "none";
      } else {
        const st = this._stateObj(cfg.weather.entity);
        if (!st) {
          weatherEl.style.display = "none";
        } else {
          weatherEl.style.display = "";
          const temp = st.attributes.temperature;
          const unit = fpcEsc(st.attributes.temperature_unit || "°");
          weatherEl.innerHTML = `
            <ha-icon class="fpc-weather-icon" icon="${weatherIcon(st.state)}"></ha-icon>
            <div>
              <div class="fpc-weather-temp">${temp !== undefined ? temp + " " + unit : "–"}</div>
              <div class="fpc-weather-condition">${fpcEsc(st.state)}</div>
            </div>
          `;
        }
      }
    }

    // Personrader - idag
    const personsEl = this.shadowRoot.querySelector("#fpc-persons");
    if (personsEl && cfg.persons.length === 0) {
      personsEl.innerHTML = `<div class="fpc-general-empty">Inga personer konfigurerade ännu. Öppna sidopanelen "Familjeplanering" för att lägga till familjemedlemmar.</div>`;
    } else if (personsEl) {
      personsEl.innerHTML = cfg.persons
        .map((p, idx) => {
          const personIconKeywords = this._iconKeywordsFor(p);
          const todos = this._todosForPerson(p);
          let todayLines = this._personTodayLines(p);
          // "Inget planerat idag" stämmer inte om personen har uppgifter idag.
          if (todos.length > 0 && todayLines.length === 1 && todayLines[0].entityId === null) {
            todayLines = [];
          }
          const lines = todayLines
            .map((line) => this._renderTodayLine(line, personIconKeywords))
            .join("");
          const todoHtml = todos.length > 0
            ? `<div class="fpc-todo-list">${todos.map((t) => this._renderTodoLine(t)).join("")}</div>`
            : "";
          const away = this._isPersonAwayNow(p);
          // Sista dagen av en borta-händelse räknas som ankomstdag, så
          // "borta"-toningen och "kommer hem idag" kan gälla samma dag.
          const returningToday = this._returningAwayCalendarsOn(p, isoDate(new Date()), this._awayEventsCache);
          const returningLine = returningToday.length > 0
            ? `<div class="fpc-person-returning">🏠 Kommer hem idag</div>`
            : "";
          return `
            <div class="fpc-person-row${away ? " fpc-person-away" : ""}">
              ${this._personIdentityHtml(p, idx)}
              <div class="fpc-person-info">
                ${returningLine}
                <div class="fpc-person-state-row">${lines}</div>
                ${todoHtml}
              </div>
            </div>
          `;
        })
        .join("");
      personsEl.querySelectorAll(".fpc-person-identity-clickable[data-person-idx]").forEach((el) => {
        el.addEventListener("click", () => this._openProfile(Number(el.dataset.personIdx)));
      });
      this._bindTodoChecks(personsEl);
    }

    // Family Todo-uppgifter utan (matchande) tilldelad person + ev. fel
    // från en avbockning - se _maybeFetchTodos/_completeTodo.
    const sharedTodosEl = this.shadowRoot.querySelector("#fpc-todos-shared");
    if (sharedTodosEl) {
      const unmatched = this._unmatchedTodos();
      const errorHtml = this._todoError
        ? `<div class="fpc-todo-error">${fpcEsc(this._todoError)}</div>`
        : "";
      sharedTodosEl.innerHTML =
        unmatched.length > 0 || errorHtml
          ? `
            <div class="fpc-todo-shared">
              ${unmatched.length > 0 ? `<div class="fpc-todo-shared-title">Att göra idag</div>` : ""}
              <div class="fpc-todo-list">${unmatched.map((t) => this._renderTodoLine(t)).join("")}</div>
              ${errorHtml}
            </div>
          `
          : "";
      this._bindTodoChecks(sharedTodosEl);
    }

    // Allmän rad - bara sensorer som är "on"
    const generalEl = this.shadowRoot.querySelector("#fpc-general");
    if (generalEl) {
      const activeOnes = cfg.general.filter((g) => {
        const st = this._stateObj(g.entity);
        return st && st.state === "on";
      });

      // Notis-badge i headern, synlig även när sektionen är ihopfälld
      const badgeEl = this.shadowRoot.querySelector("#fpc-badge");
      if (badgeEl) {
        if (activeOnes.length > 0) {
          badgeEl.textContent = String(activeOnes.length);
          badgeEl.style.display = "";
        } else {
          badgeEl.style.display = "none";
        }
      }

      if (activeOnes.length === 0) {
        generalEl.innerHTML = `<div class="fpc-general-empty">Inget aktuellt just nu</div>`;
      } else {
        generalEl.innerHTML = activeOnes
          .map((g) => {
            const icon = g.icon || "mdi:bell";
            const label = g.name || g.entity;
            const st = this._stateObj(g.entity);
            const pictureTag = fpcImgTag("fpc-general-circle-img", st && st.attributes && st.attributes.entity_picture);
            const picture = !!pictureTag;
            const circleInner = pictureTag || `<ha-icon icon="${fpcEsc(icon)}"></ha-icon>`;
            return `
              <div class="fpc-general-badge" title="${fpcEsc(label)}">
                <div class="fpc-general-circle"${picture ? ' style="background:transparent"' : ""}>
                  ${circleInner}
                </div>
              </div>
            `;
          })
          .join("");
      }
    }

    // Veckoschema
    const weekTitleEl = this.shadowRoot.querySelector("#fpc-week-title");
    if (weekTitleEl) {
      weekTitleEl.textContent = `Veckoschema (v. ${isoWeekNumber(this._startOfViewedWeek())})`;
    }
    const tableEl = this.shadowRoot.querySelector("#fpc-table");
    if (tableEl) {
      // Bara markera en "idag"-kolumn när man faktiskt tittar på
      // innevarande vecka - annars skulle t.ex. måndagen råka highlightas
      // i nästa veckas tabell bara för att idag också är en måndag.
      const todayIdx = this._weekViewOffset === 0 ? this._todayKey() : -1;
      const headerCells = DAY_LABELS.map(
        (label, i) => `<th class="${i === todayIdx ? "fpc-today-col" : ""}">${label}</th>`
      ).join("");

      // Väder per dag, om aktiverat - matcha forecast-poster mot rätt veckodagskolumn
      let weatherWeekRow = "";
      if (cfg.weather && cfg.weather.show_week) {
        const forecast =
          this._forecastCache && this._forecastCache.entity === cfg.weather.entity
            ? this._forecastCache.data
            : [];
        const byDay = {};
        forecast.forEach((f) => {
          const d = new Date(f.datetime);
          if (!isNaN(d.getTime())) byDay[weekdayIndex(d)] = f;
        });
        const cells = DAY_KEYS.map((_, i) => {
          const f = byDay[i];
          if (!f) return `<td class="${i === todayIdx ? "fpc-today-col" : ""}">–</td>`;
          const temp = f.temperature !== undefined ? Math.round(f.temperature) + "°" : "–";
          return `
            <td class="${i === todayIdx ? "fpc-today-col" : ""}">
              <div class="fpc-weather-week-cell">
                <ha-icon icon="${weatherIcon(f.condition)}"></ha-icon>
                <div class="fpc-weather-week-temp">${temp}</div>
              </div>
            </td>
          `;
        }).join("");
        weatherWeekRow = `<tr class="fpc-weather-week-row"><td class="fpc-person-col"></td>${cells}</tr>`;
      }

      const weekDates = this._weekDates();
      const sources = this._calendarSources();
      // Slår upp händelseobjektet bakom en klickad .fpc-week-event-span
      // igen (se click-lyssnaren nedan) - key är unik nog för en enskild
      // veckotabell (uid finns bara på riktiga, redigerbara kalender-
      // händelser; "Kommer hem"-markeringen och liknande syntetiska
      // poster saknar uid och blir därför aldrig klickbara).
      const weekEventLookup = new Map();
      const renderWeekCell = (events, isToday, dateIso) => {
        if (events.length === 0) {
          return `<td class="${isToday ? "fpc-today-col" : ""}">–</td>`;
        }
        const html = events
          .map((ev) => {
            const summary = ev.summary || "(utan titel)";
            const inner = renderKeywordLabel(
              ev.image ? { image: ev.image } : matchIcon(summary, ev.sourceIconKeywords || cfg.icon_keywords),
              summary
            );
            if (!ev.uid) return inner;
            const key = `${ev.uid}|${dateIso}`;
            weekEventLookup.set(key, ev);
            return `<span class="fpc-week-event" data-key="${fpcEsc(key)}">${inner}</span>`;
          })
          .join(" • ");
        return `<td class="${isToday ? "fpc-today-col" : ""}">${html}</td>`;
      };

      const rows = cfg.persons
        .map((p, idx) => {
          const personSrcs = sources.filter((s) => s.personIdxs.includes(idx));
          const cells = weekDates
            .map((dateIso, i) => {
              const events = this._weekDayEvents(personSrcs, dateIso);
              // "Kommer hem"-markering ersätter borta-kalenderns egen
              // händelsetext (t.ex. "Hos mamma") på återkomstdagen - annars
              // stod båda där och sa i praktiken samma sak.
              const returning = this._returningAwayCalendarsOn(p, dateIso, this._weekEventsCache);
              const returningEntities = new Set(returning.map((a) => a.entity));
              const otherEvents = events.filter(
                (ev) => !(ev.sourceIsAway && returningEntities.has(ev.sourceEntity))
              );
              const finalEvents = returning.length > 0
                ? [{ summary: "🏠 Kommer hem", sourceIconKeywords: [] }, ...otherEvents]
                : otherEvents;
              return renderWeekCell(finalEvents, i === todayIdx, dateIso);
            })
            .join("");
          return `<tr><td class="fpc-person-col">${this._personIdentityHtml(p, idx)}</td>${cells}</tr>`;
        })
        .join("");

      const sharedSources = sources.filter((s) => s.personIdxs.length === 0);
      let sharedRow = "";
      if (sharedSources.length > 0) {
        const cells = weekDates
          .map((dateIso, i) => renderWeekCell(this._weekDayEvents(sharedSources, dateIso), i === todayIdx, dateIso))
          .join("");
        sharedRow = `<tr><td class="fpc-person-col">${fpcEsc(cfg.calendars_label)}</td>${cells}</tr>`;
      }

      tableEl.innerHTML = `
        <thead><tr><th></th>${headerCells}</tr></thead>
        <tbody>${weatherWeekRow}${rows}${sharedRow}</tbody>
      `;
      tableEl.querySelectorAll(".fpc-week-event[data-key]").forEach((el) => {
        el.addEventListener("click", () => {
          const ev = weekEventLookup.get(el.dataset.key);
          if (!ev) return;
          this._creatingEvent = this._editingEventFromCalendarEvent(ev);
          this._loadCombinerSources(this._creatingEvent);
          this._updateMonthCalendar();
        });
      });
      tableEl.querySelectorAll(".fpc-person-identity-clickable[data-person-idx]").forEach((el) => {
        el.addEventListener("click", () => this._openProfile(Number(el.dataset.personIdx)));
      });
    }

    this._updateMonthCalendar();
  }

  // Samlar events för ett datum från en given cache (månad/vecka) över en
  // lista kalenderkällor (se _calendarSources).
  _eventsForDateFromSources(dateIso, cache, sources) {
    const results = [];
    if (!cache) return results;
    sources.forEach((src) => {
      const events = cache.data[src.calendar_entity] || [];
      events.forEach((ev) => {
        // eventCoversDate (inte bara startdatum) så flerdagarshändelser -
        // en "borta"-helg, ett sommarlov - visas/räknas varje dag de pågår.
        if (!eventCoversDate(ev, dateIso)) return;
        const { description, image } = splitEventImage(ev.description);
        const hidden = !!ev.uid && this._hiddenEventKeys.has(`${src.calendar_entity}|${ev.uid}`);
        results.push({
          ...ev,
          description,
          image,
          hidden,
          location: ev.location || "",
          sourceKey: src.key,
          sourceName: src.name,
          sourceColor: src.color,
          sourceIconKeywords: src.iconKeywords,
          sourceIsAway: !!src.isAway,
          sourceEntity: src.calendar_entity,
        });
      });
    });
    results.sort((a, b) => eventStartMs(a) - eventStartMs(b));
    return results;
  }

  _eventsForDate(dateIso) {
    return this._eventsForDateFromSources(dateIso, this._monthEventsCache, this._calendarSources());
  }

  _vacationColorForDate(dateIso, allEvents) {
    const cfg = this._config;
    if (!cfg.vacation_keywords || cfg.vacation_keywords.length === 0) return null;
    for (const ev of allEvents) {
      const lower = (ev.summary || "").toLowerCase();
      for (const kw of cfg.vacation_keywords) {
        if (kw.match && lower.includes(String(kw.match).toLowerCase())) {
          return kw.color || null;
        }
      }
    }
    return null;
  }

  // Avbrutet tryck (scroll, systemgest) - släpp draget utan att välja en
  // dag eller öppna "ny händelse".
  _cancelDrag() {
    if (!this._dragging) return;
    this._dragging = false;
    this._dragPointerId = null;
    this._dragStart = null;
    this._dragEnd = null;
    this._dragMoved = false;
    if (this._built) this._updateMonthCalendar();
  }

  _finishDrag() {
    if (!this._dragging) return;
    this._dragging = false;
    this._dragPointerId = null;
    const start = this._dragStart;
    const end = this._dragEnd;
    if (this._dragMoved && start && end) {
      const startIso = start < end ? start : end;
      const endIso = start < end ? end : start;
      this._creatingEvent = this._newCreatingEvent(startIso, endIso);
      this._selectedDate = null;
    } else if (start) {
      this._selectedDate = this._selectedDate === start ? null : start;
    }
    this._dragStart = null;
    this._dragEnd = null;
    this._dragMoved = false;
    this._updateMonthCalendar();
  }

  // Startvärden för "ny händelse"-dialogen - samma vare sig man startar
  // från ett drag i rutnätet eller "+ Lägg till händelse"-knappen.
  _newCreatingEvent(startIso, endIso) {
    const sources = this._writableCalendarSources();
    return {
      startIso,
      endIso,
      summary: "",
      targetEntity: sources[0] ? sources[0].calendar_entity : "",
      allDay: true,
      startTime: "18:00",
      endTime: "19:00",
      repeat: "never",
      repeatInterval: 1,
      repeatCount: 4,
      location: "",
      description: "",
      image: "",
      hidden: false,
    };
  }

  // FREQ=WEEKLY/MONTHLY;INTERVAL=n;COUNT=n - ett riktigt RFC5545-rrule.
  // Skickas till calendar/event/create (se _buildEventPayload), inte till
  // calendar.create_event-tjänsten, som helt saknar ett rrule-fält i sitt
  // valideringsschema (kontrollerat mot home-assistant/core:s källkod -
  // homeassistant/components/calendar/__init__.py, CREATE_EVENT_SCHEMA).
  // Websocket-kommandot calendar/event/create tar däremot ett rrule via
  // WEBSOCKET_EVENT_SCHEMA, och både CalDAV- och den inbyggda
  // local_calendar-integrationen skickar det vidare till kalendern -
  // andra integrationers stöd kan variera.
  _buildRRule(repeat, interval, count) {
    const freq = repeat === "monthly" ? "MONTHLY" : "WEEKLY";
    const safeInterval = Math.max(1, Number(interval) || 1);
    const intervalPart = safeInterval > 1 ? `;INTERVAL=${safeInterval}` : "";
    const safeCount = Math.max(2, Number(count) || 2);
    return `FREQ=${freq}${intervalPart};COUNT=${safeCount}`;
  }

  // Bygger event-objektet för calendar/event/create utifrån dialogens
  // formulärdata. dtstart/dtend skickas som "floating" lokal tid (ingen
  // tidszon-offset) - HA:s dt_util.as_local() tolkar en tidszonslös
  // datetime som redan uttryckt i instansens lokala tidszon, så klockslag
  // hamnar rätt utan omräkning.
  _buildEventPayload(ce) {
    const event = { summary: ce.summary.trim() };
    if (ce.location && ce.location.trim()) event.location = ce.location.trim();
    const description = joinEventImage(ce.description, ce.image);
    if (description) event.description = description;
    if (ce.allDay) {
      const endExclusive = new Date(ce.endIso);
      endExclusive.setDate(endExclusive.getDate() + 1);
      event.dtstart = ce.startIso;
      event.dtend = isoDate(endExclusive);
    } else {
      event.dtstart = `${ce.startIso}T${ce.startTime}:00`;
      event.dtend = `${ce.endIso}T${ce.endTime}:00`;
    }
    if (ce.repeat !== "never") {
      event.rrule = this._buildRRule(ce.repeat, ce.repeatInterval, ce.repeatCount);
    }
    return event;
  }

  // Laddar upp en fil till HA:s image-integration (samma /api/image/
  // upload som sidopanelen använder för nyckelords-/profilbilder) och
  // returnerar en URL - se splitEventImage/joinEventImage för hur den
  // sedan smygs in i/plockas ut ur händelsens description.
  async _uploadEventImage(file) {
    const form = new FormData();
    form.append("file", file);
    const resp = await fetch(this._hass.hassUrl("/api/image/upload"), {
      method: "POST",
      headers: { Authorization: `Bearer ${this._hass.auth.data.access_token}` },
      body: form,
    });
    if (!resp.ok) throw new Error("upload failed");
    const data = await resp.json();
    return `/api/image/serve/${data.id}/original`;
  }

  async _saveCreatingEvent() {
    const ce = this._creatingEvent;
    if (!this._hass || !ce || !ce.targetEntity || !ce.summary || !ce.summary.trim()) return;
    if (!this._canWriteToEntity(ce.targetEntity)) {
      this._creatingEventError = "Du kan bara lägga till händelser i din egen kalender.";
      this._syncCreateEventDialog(true);
      return;
    }
    this._creatingEventSaving = true;
    this._creatingEventError = false;
    this._syncCreateEventDialog(true);

    try {
      await this._hass.callWS({
        type: "calendar/event/create",
        entity_id: ce.targetEntity,
        event: this._buildEventPayload(ce),
      });
    } catch (err) {
      // Går inte att skapa (t.ex. skrivskyddad kalender, eller en
      // integration som inte stödjer rrule) - lämna dialogen öppen så
      // man ser felet och kan försöka igen eller avbryta.
      this._creatingEventSaving = false;
      this._creatingEventError = "Kunde inte spara - kontrollera att kalendern går att skriva till.";
      this._syncCreateEventDialog(true);
      return;
    }

    this._creatingEventSaving = false;
    // Tömmer även den delade cachen, så andra kort på sidan hämtar om.
    fpcInvalidateCalendarEvents();
    if (ce.countdown) {
      try {
        await this._addCreatedEventToCountdown(ce);
      } catch (err) {
        // Hittades inte - händelsen är sparad ändå; kan markeras i efterhand.
      }
    }
    this._monthEventsCache = null;
    this._weekEventsCache = null;
    this._creatingEvent = null;
    await this._maybeFetchMonthEvents();
    await this._maybeFetchWeekEvents();
    this._update();
  }

  // "Källkalender"-valet: bara när händelsen ligger i en sammanslagen
  // cal_combiner-kalender med fler än en källa man kan flytta till, och
  // kalendern inte samtidigt byts (då flyttas den ju dit istället).
  _combinerSourceFieldHtml(ce, isEdit, canWrite) {
    if (!isEdit || !ce.combinerSources || ce.recurrenceId || ce.targetEntity !== ce.originalEntity) return "";
    const current = ce.combinerSources.find((s) => s.id === ce.combinerMarker);
    if (!current || !current.can_delete) return "";
    const options = ce.combinerSources.filter((s) => s.id === ce.combinerMarker || s.can_create);
    if (options.length < 2) return "";
    return `
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Källkalender</label>
          <select id="fpc-ce-combiner-source" ${!canWrite ? "disabled" : ""}>
            ${options
              .map(
                (src) =>
                  `<option value="${fpcEsc(src.id)}"${src.id === ce.combinerTarget ? " selected" : ""}>${fpcEsc(src.name)}</option>`
              )
              .join("")}
          </select>
        </div>`;
  }

  // Är händelsen från en sammanslagen cal_combiner-kalender (0.0.34+) hämtas
  // dess källor, så dialogen kan visa "Källkalender" och flytta händelsen
  // mellan dem. Inte cal_combiner, äldre version eller fel = inget val visas.
  async _loadCombinerSources(ce) {
    if (!this._hass || !ce || !ce.combinerMarker || ce.recurrenceId) return;
    try {
      const res = await this._hass.callWS({ type: "cal_combiner/event_sources", entity_id: ce.originalEntity });
      if (this._creatingEvent !== ce) return;
      ce.combinerSources = (res && res.sources) || [];
      this._syncCreateEventDialog(true);
    } catch (err) {
      // Inte en cal_combiner-kalender (eller äldre version) - inget att visa.
    }
  }

  // Ska sparandet flytta händelsen till en annan källa i samma
  // sammanslagna kalender? (Byte av själva kalendern hanteras separat.)
  _isCombinerMove(ce) {
    return !!(
      ce.combinerSources &&
      ce.combinerTarget &&
      ce.combinerTarget !== ce.combinerMarker &&
      ce.targetEntity === ce.originalEntity
    );
  }

  async _saveEditingEvent() {
    const ce = this._creatingEvent;
    if (!this._hass || !ce || !ce.uid || !ce.summary || !ce.summary.trim()) return;
    // Kontrollera både mål- och ursprungskalendern - ett barn ska varken
    // kunna flytta bort en händelse FRÅN en kalender den inte äger, eller
    // flytta en TILL en den inte äger.
    if (!this._canWriteToEntity(ce.targetEntity) || !this._canWriteToEntity(ce.originalEntity)) {
      this._creatingEventError = "Du kan bara redigera händelser i din egen kalender.";
      this._syncCreateEventDialog(true);
      return;
    }
    this._creatingEventSaving = true;
    this._creatingEventError = false;
    this._syncCreateEventDialog(true);

    // calendar/event/update kan inte flytta ett event mellan kalendrar -
    // entity_id anger bara vilken kalender uid ska slås upp i, inte ett
    // mål att flytta till. Har man bytt kalender i dialogen skapas
    // händelsen därför om i målkalendern och tas sedan bort från den
    // ursprungliga. Skapa-steget körs först så händelsen aldrig går
    // förlorad om borttagningssteget skulle strula.
    if (ce.targetEntity !== ce.originalEntity) {
      try {
        await this._hass.callWS({
          type: "calendar/event/create",
          entity_id: ce.targetEntity,
          event: this._buildEventPayload(ce),
        });
      } catch (err) {
        this._creatingEventSaving = false;
        this._creatingEventError = "Kunde inte flytta - kontrollera att målkalendern går att skriva till.";
        this._syncCreateEventDialog(true);
        return;
      }
      try {
        const payload = { type: "calendar/event/delete", entity_id: ce.originalEntity, uid: ce.uid };
        if (ce.recurrenceId) payload.recurrence_id = ce.recurrenceId;
        await this._hass.callWS(payload);
      } catch (err) {
        this._creatingEventSaving = false;
        this._creatingEventError =
          "Händelsen kopierades till den nya kalendern, men kunde inte tas bort från den gamla - ta bort den där manuellt.";
        this._syncCreateEventDialog(true);
        return;
      }
    } else if (this._isCombinerMove(ce)) {
      // Flytt mellan källor: cal_combiner skapar i målkällan (med de
      // redigerade fälten) och tar sedan bort ur ursprunget.
      try {
        await this._hass.callWS({
          type: "cal_combiner/move_event",
          entity_id: ce.originalEntity,
          uid: ce.uid,
          target: ce.combinerTarget,
          event: this._buildEventPayload(ce),
        });
      } catch (err) {
        this._creatingEventSaving = false;
        this._creatingEventError = "Kunde inte flytta: " + ((err && err.message) || "okänt fel");
        this._syncCreateEventDialog(true);
        return;
      }
    } else {
      try {
        const payload = {
          type: "calendar/event/update",
          entity_id: ce.targetEntity,
          uid: ce.uid,
          event: this._buildEventPayload(ce),
        };
        if (ce.recurrenceId) payload.recurrence_id = ce.recurrenceId;
        await this._hass.callWS(payload);
      } catch (err) {
        this._creatingEventSaving = false;
        this._creatingEventError = "Kunde inte spara - kontrollera att kalendern går att skriva till.";
        this._syncCreateEventDialog(true);
        return;
      }
    }

    this._creatingEventSaving = false;
    // Nedräkningen bär en kopia av titel/start - håll den i synk med det
    // som just sparades. Vid flytt till en annan kalender får händelsen ett
    // nytt uid som vi inte känner till, så den tas då bort ur nedräkningen.
    if (ce.countdown) {
      const cdUid = this._eventCountdownUid(ce);
      if (ce.targetEntity !== ce.originalEntity || this._isCombinerMove(ce)) {
        await this._setEventCountdown(ce.originalEntity, cdUid, false);
      } else {
        await this._setEventCountdown(ce.originalEntity, cdUid, true, ce.summary, this._creatingEventStart(ce));
      }
    }
    // Tömmer även den delade cachen, så andra kort på sidan hämtar om.
    fpcInvalidateCalendarEvents();
    this._monthEventsCache = null;
    this._weekEventsCache = null;
    this._creatingEvent = null;
    await this._maybeFetchMonthEvents();
    await this._maybeFetchWeekEvents();
    this._update();
  }

  async _deleteEditingEvent() {
    const ce = this._creatingEvent;
    if (!this._hass || !ce || !ce.uid) return;
    if (!this._canWriteToEntity(ce.targetEntity)) {
      this._creatingEventError = "Du kan bara ta bort händelser i din egen kalender.";
      this._syncCreateEventDialog(true);
      return;
    }
    if (!window.confirm(`Ta bort "${ce.summary || "händelsen"}"?`)) return;
    this._creatingEventSaving = true;
    this._creatingEventError = false;
    this._syncCreateEventDialog(true);

    try {
      const payload = { type: "calendar/event/delete", entity_id: ce.targetEntity, uid: ce.uid };
      if (ce.recurrenceId) payload.recurrence_id = ce.recurrenceId;
      await this._hass.callWS(payload);
    } catch (err) {
      this._creatingEventSaving = false;
      this._creatingEventError = "Kunde inte ta bort - kontrollera att kalendern går att skriva till.";
      this._syncCreateEventDialog(true);
      return;
    }
    if (ce.countdown) await this._setEventCountdown(ce.targetEntity, this._eventCountdownUid(ce), false);

    this._creatingEventSaving = false;
    // Tömmer även den delade cachen, så andra kort på sidan hämtar om.
    fpcInvalidateCalendarEvents();
    this._monthEventsCache = null;
    this._weekEventsCache = null;
    this._creatingEvent = null;
    await this._maybeFetchMonthEvents();
    await this._maybeFetchWeekEvents();
    this._update();
  }

  _updateMonthCalendar() {
    const cfg = this._config;
    const section = this.shadowRoot.querySelector("#fpc-month-section");
    if (!section) return;
    if (!cfg.show_month_calendar) {
      section.style.display = "none";
      return;
    }
    section.style.display = "";

    const sources = this._calendarSources();

    const year = this._calendarViewMonth.getFullYear();
    const month = this._calendarViewMonth.getMonth();
    this.shadowRoot.querySelector("#fpc-month-title").textContent = `${MONTH_NAMES[month]} ${year}`;

    // Filter-chips per kalenderkälla (person eller delad kalender)
    const filtersEl = this.shadowRoot.querySelector("#fpc-month-filters");
    if (sources.length === 0) {
      filtersEl.innerHTML = "";
    } else {
      filtersEl.innerHTML = sources
        .map((src) => {
          const active = !this._hiddenSources.has(src.key);
          return `
            <div class="fpc-filter-chip${active ? " fpc-filter-active" : ""}" data-source-key="${fpcEsc(src.key)}">
              <div class="fpc-filter-dot" style="background:${fpcEsc(src.color)}"></div>
              ${fpcEsc(src.name)}
            </div>
          `;
        })
        .join("");
      filtersEl.querySelectorAll(".fpc-filter-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          const key = chip.getAttribute("data-source-key");
          if (this._hiddenSources.has(key)) this._hiddenSources.delete(key);
          else this._hiddenSources.add(key);
          this._updateMonthCalendar();
        });
      });
    }

    const gridStart = startOfCalendarGrid(year, month);
    const todayIso = isoDate(new Date());
    const gridEl = this.shadowRoot.querySelector("#fpc-month-grid");

    // Under en aktiv tryckning/drag (pointerdown->pointerup) får cellernas
    // DOM-noder INTE byggas om - _update() (och därmed detta) körs på
    // *varje* hass-uppdatering, dvs potentiellt mitt i en pågående touch.
    // Om cellen som fingret vidrör då rivs upp och ersätts tappar
    // webbläsaren sin implicita pointer-capture på den, gör en ny
    // hit-test och kan träffa en grannruta istället - det var orsaken
    // till att tryck på ett datum ibland "hoppade" till fel dag. Så
    // länge rutnätet redan är byggt för aktuell månad räcker det att
    // bara växla highlight-klassen på befintliga celler.
    if (this._dragging && gridEl.dataset.builtMonth === `${year}-${month}`) {
      const dMin = this._dragStart && this._dragEnd
        ? (this._dragStart < this._dragEnd ? this._dragStart : this._dragEnd)
        : null;
      const dMax = this._dragStart && this._dragEnd
        ? (this._dragStart < this._dragEnd ? this._dragEnd : this._dragStart)
        : null;
      gridEl.querySelectorAll(".fpc-month-cell[data-date]").forEach((cell) => {
        const dIso = cell.getAttribute("data-date");
        const highlighted = !!(dMin && dIso >= dMin && dIso <= dMax);
        cell.classList.toggle("fpc-dragging", highlighted);
      });
      return;
    }

    const weekdayHeaders = `
      <div class="fpc-month-weekday-row">
        <div class="fpc-month-weeknum-spacer"></div>
        <div class="fpc-month-weekday-cells">${DAY_LABELS.map(
          (l) => `<div class="fpc-month-weekday">${l}</div>`
        ).join("")}</div>
      </div>
    `;

    const dragMin = this._dragging && this._dragStart && this._dragEnd
      ? (this._dragStart < this._dragEnd ? this._dragStart : this._dragEnd)
      : null;
    const dragMax = this._dragging && this._dragStart && this._dragEnd
      ? (this._dragStart < this._dragEnd ? this._dragEnd : this._dragStart)
      : null;

    // "Borta hos andra föräldern" ritas separat som tunna linjer (se
    // _monthAwayLinesHtml) istället för att blandas in bland de vanliga
    // aktivitetsstaplarna - hålls därför utanför sources här. Reserverar
    // fast utrymme åt dem ovanför de vanliga staplarna bara om det
    // faktiskt finns borta-kalendrar konfigurerade, annars oförändrad
    // MONTH_LANES_TOP_OFFSET.
    const awaySources = sources.filter((s) => s.isAway);
    const barSources = sources.filter((s) => !s.isAway);
    const hasAwayCalendars = (cfg.away_calendars || []).length > 0;
    const barsTopOffset = hasAwayCalendars
      ? Math.max(MONTH_LANES_TOP_OFFSET, AWAY_LINES_TOP_OFFSET + AWAY_MAX_LANES * AWAY_LINE_HEIGHT + 3)
      : MONTH_LANES_TOP_OFFSET;

    // Beräknas för hela rutnätet innan cellerna byggs, eftersom varje
    // dagcell behöver veta sin egen "+N dolda"-räknare för badgen i
    // hörnet, och sin veckas lane-antal för att kunna sätta en
    // garanterat tillräcklig min-height (se MONTH_MAX_VISIBLE_LANES-
    // kommentaren - lita inte på att webbläsaren själv växer raden
    // utifrån en stapels top-offset).
    const { weeks: eventBarsByWeek, overflowByDate, laneCountByWeek } = this._monthEventBarsHtml(
      gridStart,
      barSources,
      barsTopOffset
    );
    const { weeks: awayLinesByWeek } = this._monthAwayLinesHtml(gridStart, awaySources);

    let weeksHtml = "";
    for (let week = 0; week < 6; week++) {
      const weekStartDate = new Date(gridStart);
      weekStartDate.setDate(weekStartDate.getDate() + week * 7);
      const weekLaneCount = laneCountByWeek[week] || 0;
      const minHeight = Math.max(46, barsTopOffset + weekLaneCount * MONTH_LANE_HEIGHT + 6);
      let cellsHtml = "";
      for (let col = 0; col < 7; col++) {
        const i = week * 7 + col;
        const d = new Date(gridStart);
        d.setDate(d.getDate() + i);
        const dIso = isoDate(d);
        const outside = d.getMonth() !== month;
        const isToday = dIso === todayIso;
        const isSelected = this._selectedDate === dIso;
        const isDragHighlighted = dragMin && dIso >= dragMin && dIso <= dragMax;
        const allEvents = this._eventsForDate(dIso);
        const vacationColor = this._vacationColorForDate(dIso, allEvents);
        const overflow = overflowByDate[dIso] || 0;
        const overflowBadge = overflow > 0 ? `<div class="fpc-month-overflow">+${overflow}</div>` : "";
        const classes = [
          "fpc-month-cell",
          outside ? "fpc-outside" : "",
          isToday ? "fpc-today-cell" : "",
          isSelected ? "fpc-selected" : "",
          isDragHighlighted ? "fpc-dragging" : "",
        ]
          .filter(Boolean)
          .join(" ");
        const styleParts = [`min-height:${minHeight}px`];
        if (vacationColor && !isToday) styleParts.push(`background:${fpcEsc(vacationColor)}`);
        cellsHtml += `
          <div class="${classes}" data-date="${dIso}" style="${styleParts.join("; ")};">
            <div class="fpc-month-daynum">${d.getDate()}</div>
            ${overflowBadge}
          </div>
        `;
      }
      weeksHtml += `
        <div class="fpc-month-week-row">
          <div class="fpc-month-weeknum-label">${isoWeekNumber(weekStartDate)}</div>
          <div class="fpc-month-week">${cellsHtml}${awayLinesByWeek[week]}${eventBarsByWeek[week]}</div>
        </div>
      `;
    }

    gridEl.innerHTML = weekdayHeaders + weeksHtml;
    gridEl.dataset.builtMonth = `${year}-${month}`;
    gridEl.querySelectorAll(".fpc-month-cell").forEach((cell) => {
      const dIso = cell.getAttribute("data-date");
      cell.addEventListener("pointerdown", (ev) => {
        // Bara primär pekare/vänsterknapp - ett andra finger (pinch) eller
        // högerklick ska inte starta ett nytt drag ovanpå det första.
        if (!ev.isPrimary || ev.button !== 0) return;
        ev.preventDefault();
        this._dragging = true;
        this._dragPointerId = ev.pointerId;
        this._dragMoved = false;
        this._dragStart = dIso;
        this._dragEnd = dIso;
        this._updateMonthCalendar();
      });
      cell.addEventListener("pointerenter", () => {
        if (!this._dragging) return;
        if (this._dragEnd !== dIso) {
          this._dragMoved = true;
          this._dragEnd = dIso;
          this._updateMonthCalendar();
        }
      });
    });

    this._renderMonthDayDetail();
    this._syncCreateEventDialog();
  }

  // Samlar alla synliga källors händelser för en veckorad, klippta till
  // veckans 7 dagar (startCol/endCol, 0-6) - underlag för packEventLanes.
  _weekEventsForLanes(weekDates, sources) {
    const cache = this._monthEventsCache;
    if (!cache) return [];
    const results = [];
    const seen = new Set();
    sources.forEach((src) => {
      if (this._hiddenSources.has(src.key)) return;
      const events = cache.data[src.calendar_entity] || [];
      events.forEach((ev) => {
        if (ev.uid && this._hiddenEventKeys.has(`${src.calendar_entity}|${ev.uid}`)) return;
        const range = eventDateRange(ev);
        if (!range) return;
        const clipStart = range.start < weekDates[0] ? weekDates[0] : range.start;
        const clipEnd = range.end > weekDates[6] ? weekDates[6] : range.end;
        if (clipStart > clipEnd) return;
        const startCol = weekDates.indexOf(clipStart);
        const endCol = weekDates.indexOf(clipEnd);
        if (startCol === -1 || endCol === -1) return;
        // Skyddar mot dubbletter om två källor råkar peka på samma
        // calendar_entity (t.ex. en person som återanvänder en delad kalender).
        const dedupeKey = `${src.calendar_entity}|${ev.summary}|${range.start}|${range.end}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        results.push({
          startCol,
          endCol,
          color: src.color,
          summary: ev.summary || "(utan titel)",
          iconKeywords: src.iconKeywords,
          image: splitEventImage(ev.description).image,
        });
      });
    });
    return results;
  }

  // Bygger sammanhängande färgade rader (à la iOS Kalender) för ALLA
  // aktiviteter i månadsvyn - inte bara "borta hos andra föräldern" -
  // istället för att bara visa prickar. Överlappande händelser samma
  // dag staplas i egna "lanes" (packEventLanes). Positioneras absolut
  // (left/width i procent av veckoradens bredd) inom sin .fpc-month-week
  // istället för via CSS Grid - grid-column+justify-self:stretch visade
  // sig inte tillförlitligt fylla sin kolumn i praktiken. Begränsar
  // synliga lanes per vecka (MONTH_MAX_VISIBLE_LANES) - dagar med fler
  // händelser än så får en "+N"-badge istället (räknas per dag, inte per
  // vecka, i overflowByDate). Returnerar en HTML-sträng per veckorad
  // (weeks[0..5]), inte en enda platt sträng, eftersom staplarna nu
  // måste in i respektive veckas egen wrapper (för position:relative).
  _monthEventBarsHtml(gridStart, sources, topOffset) {
    const weeks = [];
    const overflowByDate = {};
    const laneCountByWeek = [];

    for (let week = 0; week < 6; week++) {
      const weekStart = new Date(gridStart);
      weekStart.setDate(weekStart.getDate() + week * 7);
      const weekDates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(weekStart);
        d.setDate(d.getDate() + i);
        return isoDate(d);
      });

      const weekEvents = this._weekEventsForLanes(weekDates, sources);
      const { events: placed } = packEventLanes(weekEvents);
      laneCountByWeek.push(Math.min(placed.length ? Math.max(...placed.map((e) => e.lane)) + 1 : 0, MONTH_MAX_VISIBLE_LANES));

      let weekHtml = "";
      placed.forEach((ev) => {
        if (ev.lane >= MONTH_MAX_VISIBLE_LANES) {
          for (let col = ev.startCol; col <= ev.endCol; col++) {
            const dIso = weekDates[col];
            overflowByDate[dIso] = (overflowByDate[dIso] || 0) + 1;
          }
          return;
        }
        const label = renderKeywordLabel(ev.image ? { image: ev.image } : matchIcon(ev.summary, ev.iconKeywords), ev.summary || "");
        const top = topOffset + ev.lane * MONTH_LANE_HEIGHT;
        const leftPct = (ev.startCol / 7) * 100;
        const widthPct = ((ev.endCol - ev.startCol + 1) / 7) * 100;
        weekHtml += `
          <div class="fpc-month-event-bar" style="left:calc(${leftPct}% + 1px); width:calc(${widthPct}% - 2px); top:${top}px; background:${fpcEsc(ev.color)};">${label}</div>
        `;
      });
      weeks.push(weekHtml);
    }
    return { weeks, overflowByDate, laneCountByWeek };
  }

  // "Borta hos andra föräldern" som tunna linjer strax under datumsiffran
  // istället för fullstora staplar bland de vanliga aktiviteterna -
  // samma klipp-/lane-logik som _monthEventBarsHtml men egen, mindre
  // skala (AWAY_LINE_HEIGHT/AWAY_LINES_TOP_OFFSET) och ingen text/badge
  // (för smalt för att rymma något läsbart) - namnet syns i title-
  // attributet vid hover, och i veckoschemat/dagsdetaljen som vanligt.
  _monthAwayLinesHtml(gridStart, awaySources) {
    const weeks = [];
    for (let week = 0; week < 6; week++) {
      const weekStart = new Date(gridStart);
      weekStart.setDate(weekStart.getDate() + week * 7);
      const weekDates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(weekStart);
        d.setDate(d.getDate() + i);
        return isoDate(d);
      });

      const weekEvents = this._weekEventsForLanes(weekDates, awaySources);
      const { events: placed } = packEventLanes(weekEvents);

      let weekHtml = "";
      placed.forEach((ev) => {
        if (ev.lane >= AWAY_MAX_LANES) return;
        const top = AWAY_LINES_TOP_OFFSET + ev.lane * AWAY_LINE_HEIGHT;
        const leftPct = (ev.startCol / 7) * 100;
        const widthPct = ((ev.endCol - ev.startCol + 1) / 7) * 100;
        weekHtml += `
          <div class="fpc-month-away-line" style="left:calc(${leftPct}% + 1px); width:calc(${widthPct}% - 2px); top:${top}px; background:${fpcEsc(ev.color)};" title="${fpcEsc(ev.summary)}"></div>
        `;
      });
      weeks.push(weekHtml);
    }
    return { weeks };
  }

  _renderMonthDayDetail() {
    const cfg = this._config;
    const detailEl = this.shadowRoot.querySelector("#fpc-month-daydetail");
    if (!detailEl) return;
    const sources = this._calendarSources();

    if (!this._selectedDate) {
      detailEl.innerHTML = "";
      return;
    }
    const events = this._eventsForDate(this._selectedDate).filter(
      (ev) => !this._hiddenSources.has(ev.sourceKey)
    );
    const dateLabel = new Date(this._selectedDate).toLocaleDateString("sv-SE", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    let html = `<div class="fpc-month-daydetail-title">${dateLabel}</div>`;
    if (events.length === 0) {
      html += `<div class="fpc-month-event-empty">Inga händelser</div>`;
    } else {
      html += events
        .map((ev, i) => {
          const summary = ev.summary || "(utan titel)";
          const badge = renderKeywordBadge(ev.image ? { image: ev.image } : matchIcon(summary, ev.sourceIconKeywords || cfg.icon_keywords));
          const timeLabel = eventStartTimeLabel(ev);
          const time = timeLabel
            ? `<span class="fpc-month-event-time">${timeLabel}</span>`
            : `<span class="fpc-month-event-time fpc-month-event-time-allday">Heldag</span>`;
          const editable = !!ev.uid;
          const locationHtml = ev.location
            ? ` <span class="fpc-month-event-location">📍 ${fpcEsc(ev.location)}</span>`
            : "";
          const hiddenHtml = ev.hidden ? ` <span class="fpc-month-event-hidden-tag">Dold i vecka/månad</span>` : "";
          return `
            <div class="fpc-month-event${editable ? " fpc-month-event-editable" : ""}${ev.hidden ? " fpc-month-event-hidden" : ""}" data-idx="${i}">
              <div class="fpc-month-event-dot" style="background:${fpcEsc(ev.sourceColor)}"></div>
              ${time}
              <div>${badge}${fpcEsc(summary)} <span style="opacity:0.7">– ${fpcEsc(ev.sourceName)}</span>${locationHtml}${hiddenHtml}</div>
            </div>
          `;
        })
        .join("");
    }
    if (sources.length > 0) {
      html += `<button class="fpc-add-event-btn" id="fpc-add-event-btn">+ Lägg till händelse</button>`;
    }
    detailEl.innerHTML = html;
    const addBtn = detailEl.querySelector("#fpc-add-event-btn");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        this._creatingEvent = this._newCreatingEvent(this._selectedDate, this._selectedDate);
        this._updateMonthCalendar();
      });
    }
    detailEl.querySelectorAll(".fpc-month-event-editable").forEach((el) => {
      el.addEventListener("click", () => {
        const ev = events[Number(el.dataset.idx)];
        if (!ev) return;
        this._creatingEvent = this._editingEventFromCalendarEvent(ev);
        this._loadCombinerSources(this._creatingEvent);
        this._updateMonthCalendar();
      });
    });
  }

  // Profilvyn - klick på en persons namn/avatar (Idag-raden eller
  // veckoschemats radhuvud, se _personIdentityHtml) öppnar en dialog med
  // personens fulla schema de kommande veckorna, byggt av samma källor
  // (_calendarSources) som redan driver vecko-/månadsvyn - inklusive
  // ev. jobbkalender, som där redan är filtrerad på inloggad användare.
  _openProfile(idx) {
    if (!this._config || !this._config.persons[idx]) return;
    this._profilePersonIdx = idx;
    this._profileEvents = null;
    this._profileLoading = true;
    this._syncProfileDialog(true);
    this._fetchProfileEvents(idx);
  }

  _closeProfile() {
    this._profilePersonIdx = null;
    this._profileEvents = null;
    this._profileLoading = false;
    this._syncProfileDialog();
  }

  async _fetchProfileEvents(idx) {
    const sources = this._calendarSources().filter((s) => s.personIdxs.includes(idx));
    const entityIds = [...new Set(sources.map((s) => s.calendar_entity))];
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + PROFILE_DAYS_AHEAD);
    const data = entityIds.length > 0 ? await this._fetchCalendarEvents(entityIds, start, end) : {};
    // Dialogen kan ha stängts eller bytt person medan hämtningen pågick.
    if (this._profilePersonIdx !== idx) return;
    this._profileEvents = { cache: { data }, sources };
    this._profileLoading = false;
    this._syncProfileDialog(true);
  }

  _syncProfileDialog(force = false) {
    const dialog = this.shadowRoot.querySelector("#fpc-profile-dialog");
    if (!dialog) return;
    if (this._profilePersonIdx === null) {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      dialog.innerHTML = "";
      return;
    }
    if (!force && dialog.open) return;
    this._renderProfileDialogContent(dialog);
    if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  }

  _renderProfileDialogContent(dialog) {
    const cfg = this._config;
    const idx = this._profilePersonIdx;
    const p = cfg.persons[idx];
    if (!p) {
      dialog.innerHTML = "";
      return;
    }
    const { name } = this._personDisplay(p);

    let bodyHtml;
    if (this._profileLoading || !this._profileEvents) {
      bodyHtml = `<div class="fpc-profile-loading">Laddar schema…</div>`;
    } else {
      const { cache, sources } = this._profileEvents;
      const todayIso = isoDate(new Date());
      const days = Array.from({ length: PROFILE_DAYS_AHEAD }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() + i);
        return isoDate(d);
      });
      const dayBlocks = days
        .map((dateIso) => {
          const events = this._eventsForDateFromSources(dateIso, cache, sources).filter(
            (ev) => !this._hiddenSources.has(ev.sourceKey) && !ev.hidden
          );
          if (events.length === 0) return "";
          const d = new Date(dateIso);
          const dayLabel = `${DAY_LABELS[weekdayIndex(d)]} ${d.getDate()}/${d.getMonth() + 1}`;
          const eventsHtml = events
            .map((ev) => {
              const time = eventStartTimeLabel(ev);
              const badge = renderKeywordBadge(
                ev.image ? { image: ev.image } : matchIcon(ev.summary || "", ev.sourceIconKeywords || [])
              );
              return `
                <div class="fpc-profile-event">
                  <div class="fpc-profile-event-time">${time ? fpcEsc(time) : "Heldag"}</div>
                  <div class="fpc-profile-event-text">${badge}${fpcEsc(ev.summary || "(utan titel)")}</div>
                </div>
              `;
            })
            .join("");
          return `
            <div class="fpc-profile-day${dateIso === todayIso ? " fpc-profile-day-today" : ""}">
              <div class="fpc-profile-day-label">${fpcEsc(dayLabel)}</div>
              ${eventsHtml}
            </div>
          `;
        })
        .join("");
      bodyHtml = dayBlocks.trim()
        ? dayBlocks
        : `<div class="fpc-profile-empty">Inget planerat de kommande veckorna.</div>`;
    }

    dialog.innerHTML = `
      <div class="fpc-profile-dialog-inner">
        <div class="fpc-profile-dialog-header">
          ${this._personAvatarHtml(p)}
          <div class="fpc-profile-dialog-title">${fpcEsc(name)}</div>
        </div>
        <div class="fpc-profile-dialog-body">${bodyHtml}</div>
        <div class="fpc-create-form-actions">
          <button type="button" class="fpc-create-cancel" id="fpc-profile-close">Stäng</button>
        </div>
      </div>
    `;
    dialog.querySelector("#fpc-profile-close").addEventListener("click", () => this._closeProfile());
  }

  // Bygger samma formulärobjekt som _newCreatingEvent, men fyllt från en
  // befintlig kalenderhändelse - används av redigera-dialogen (samma
  // dialog/state som "ny händelse", se this._creatingEvent). uid/
  // recurrence_id skickas med calendar/event/update och calendar/event/
  // delete för att peka ut rätt händelse (och rätt tillfälle, om
  // återkommande) - se _saveEditingEvent/_deleteEditingEvent.
  _editingEventFromCalendarEvent(ev) {
    const isAllDay = !!(ev.start && ev.start.date && !ev.start.dateTime);
    const startRaw = ev.start && (ev.start.dateTime || ev.start.date);
    const endRaw = (ev.end && (ev.end.dateTime || ev.end.date)) || startRaw;
    let startIso, endIso, startTime, endTime;
    if (isAllDay) {
      startIso = ev.start.date;
      const endExclusive = new Date(ev.end && ev.end.date ? ev.end.date : startRaw);
      endExclusive.setDate(endExclusive.getDate() - 1);
      const inclusiveEnd = isoDate(endExclusive);
      endIso = inclusiveEnd < startIso ? startIso : inclusiveEnd;
      startTime = "18:00";
      endTime = "19:00";
    } else {
      const sd = new Date(startRaw);
      const ed = new Date(endRaw);
      startIso = isoDate(sd);
      endIso = isoDate(ed);
      startTime = `${String(sd.getHours()).padStart(2, "0")}:${String(sd.getMinutes()).padStart(2, "0")}`;
      endTime = `${String(ed.getHours()).padStart(2, "0")}:${String(ed.getMinutes()).padStart(2, "0")}`;
    }
    return {
      startIso,
      endIso,
      summary: ev.summary || "",
      targetEntity: ev.sourceEntity,
      originalEntity: ev.sourceEntity,
      allDay: isAllDay,
      startTime,
      endTime,
      repeat: "never",
      repeatInterval: 1,
      repeatCount: 4,
      location: ev.location || "",
      description: ev.description || "",
      image: ev.image || "",
      hidden: !!ev.hidden,
      uid: ev.uid,
      recurrenceId: ev.recurrence_id || null,
      // Satt när händelsen kommer från en av cal_combiners källkalendrar
      // (inte dess egen kalender) - se calCombinerSourceEntity().
      combinerSource: calCombinerSourceEntity(ev.uid),
      // Flytt mellan källorna i en sammanslagen cal_combiner-kalender (se
      // _loadCombinerSources). combinerSources fylls i asynkront.
      combinerMarker: calCombinerMarker(ev.uid),
      combinerTarget: calCombinerMarker(ev.uid),
      combinerSources: null,
      countdown: this._hasEventCountdown(
        ev.sourceEntity,
        ev.recurrence_id ? `${ev.uid}#${ev.recurrence_id}` : ev.uid
      ),
    };
  }

  // Öppnar/stänger/uppdaterar popup-dialogen för att skapa en ny
  // händelse utifrån this._creatingEvent. Anropas efter varje
  // _updateMonthCalendar() så dialogen alltid speglar aktuellt state,
  // oavsett vad som satte/nollställde _creatingEvent.
  //
  // _updateMonthCalendar() (och därmed detta) körs på *varje* hass-
  // uppdatering, dvs potentiellt flera gånger i sekunden medan dialogen
  // är öppen. Utan `force` skulle en sådan passiv uppdatering bygga om
  // hela dialogens innerHTML och därmed tappa fokus/text som skrivits
  // men ännu inte "change"-committats (bara stängt datumväljaren räknas
  // också) - kändes som att sidan laddades om mitt i inmatningen. Så
  // länge dialogen redan visar rätt _creatingEvent-objekt hoppar vi
  // därför över ombygget; explicita fältändringar (allDay/repeat/spara)
  // som muterar samma objekt skickar `force=true` för att ändå synas.
  _syncCreateEventDialog(force = false) {
    const dialog = this.shadowRoot.querySelector("#fpc-create-dialog");
    if (!dialog) return;
    if (!this._creatingEvent) {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      dialog.innerHTML = "";
      this._creatingEventRenderedFor = null;
      return;
    }
    if (!force && dialog.open && this._creatingEventRenderedFor === this._creatingEvent) {
      return;
    }
    if (this._creatingEventRenderedFor !== this._creatingEvent) {
      // Ny/annan händelse öppnas (inte bara en fältändring på samma
      // objekt) - nollställ kvarvarande uppladdningsstatus från en
      // eventuell tidigare dialog så den inte läcker in i den nya.
      this._creatingEventImageUploading = false;
      this._creatingEventImageError = false;
    }
    this._renderCreateEventDialogContent(dialog);
    this._creatingEventRenderedFor = this._creatingEvent;
    if (!dialog.open && typeof dialog.showModal === "function") dialog.showModal();
  }

  _renderCreateEventDialogContent(dialog) {
    const ce = this._creatingEvent;
    const sources = this._calendarSources();

    const isEdit = !!ce.uid;
    // Kan jag spara/ta bort den här händelsen som den ser ut just nu?
    // Beräknas likadant som i _saveCreatingEvent/_saveEditingEvent/
    // _deleteEditingEvent - de är den faktiska spärren, det här styr bara
    // om knapparna/valen visas som tillgängliga.
    const canWrite = isEdit
      ? this._canWriteToEntity(ce.targetEntity) && this._canWriteToEntity(ce.originalEntity)
      : this._canWriteToEntity(ce.targetEntity);
    // Redigerar man en befintlig händelse på en kalender man inte får
    // skriva till (t.ex. ett barn som öppnat ett syskons händelse) visas
    // bara den kalendern, skrivskyddad - inte hela listan att välja bland.
    const selectableSources =
      isEdit && !canWrite ? sources.filter((s) => s.calendar_entity === ce.targetEntity) : this._writableCalendarSources();

    dialog.innerHTML = `
      <div class="fpc-create-dialog-inner">
        <div class="fpc-create-dialog-title">${isEdit ? "Redigera händelse" : "Ny händelse"}</div>
        ${this._creatingEventError ? `<div class="fpc-create-error">${fpcEsc(this._creatingEventError)}</div>` : ""}
        ${!canWrite ? `<div class="fpc-create-hint">Det här är inte din egen kalender - du kan bara titta, inte ändra.</div>` : ""}
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Titel</label>
          <input type="text" id="fpc-ce-title" placeholder="T.ex. Fotbollsträning" value="${fpcEsc(ce.summary)}" ${!canWrite ? "disabled" : ""} />
        </div>
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Kalender</label>
          <select id="fpc-ce-target" ${!canWrite ? "disabled" : ""}>
            ${selectableSources
              .map(
                (src) =>
                  `<option value="${fpcEsc(src.calendar_entity)}"${src.calendar_entity === ce.targetEntity ? " selected" : ""}>${fpcEsc(src.name)}</option>`
              )
              .join("")}
          </select>
        </div>
        ${this._combinerSourceFieldHtml(ce, isEdit, canWrite)}
        <div class="fpc-create-checkbox-row">
          <input type="checkbox" id="fpc-ce-allday" ${ce.allDay ? "checked" : ""} />
          <label for="fpc-ce-allday">Heldag</label>
        </div>
        <div class="fpc-create-row">
          <div class="fpc-create-field">
            <label class="fpc-create-field-label">Startdatum</label>
            <input type="date" id="fpc-ce-start-date" value="${ce.startIso}" />
          </div>
          <div class="fpc-create-field">
            <label class="fpc-create-field-label">Slutdatum</label>
            <input type="date" id="fpc-ce-end-date" value="${ce.endIso}" />
          </div>
        </div>
        ${
          ce.allDay
            ? ""
            : `
          <div class="fpc-create-row">
            <div class="fpc-create-field">
              <label class="fpc-create-field-label">Starttid</label>
              <input type="time" id="fpc-ce-start-time" value="${ce.startTime}" />
            </div>
            <div class="fpc-create-field">
              <label class="fpc-create-field-label">Sluttid</label>
              <input type="time" id="fpc-ce-end-time" value="${ce.endTime}" />
            </div>
          </div>
        `
        }
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Plats</label>
          <input type="text" id="fpc-ce-location" placeholder="T.ex. Idrottshallen" value="${fpcEsc(ce.location || "")}" />
        </div>
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Beskrivning</label>
          <textarea id="fpc-ce-description" rows="3" placeholder="Valfria detaljer...">${fpcEsc(ce.description || "")}</textarea>
        </div>
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Bild</label>
          <div class="fpc-create-image-picker">
            ${ce.image ? `${fpcImgTag("fpc-create-image-thumb", ce.image)}` : ""}
            <button type="button" class="fpc-create-image-btn" id="fpc-ce-image-btn" ${this._creatingEventImageUploading ? "disabled" : ""}>
              ${this._creatingEventImageUploading ? "Laddar upp…" : ce.image ? "Byt bild" : "Lägg till bild"}
            </button>
            ${ce.image ? `<button type="button" class="fpc-create-image-remove" id="fpc-ce-image-remove">Ta bort</button>` : ""}
            <input type="file" accept="image/*" id="fpc-ce-image-input" style="display:none" />
          </div>
          ${this._creatingEventImageError ? `<div class="fpc-create-error">Kunde inte ladda upp bilden - försök igen.</div>` : ""}
        </div>
        ${
          isEdit
            ? `
        <div class="fpc-create-checkbox-row">
          <input type="checkbox" id="fpc-ce-hidden" ${ce.hidden ? "checked" : ""} />
          <label for="fpc-ce-hidden">Dölj i vecko-/månadskalender</label>
        </div>
        <div class="fpc-create-checkbox-row">
          <input type="checkbox" id="fpc-ce-countdown" ${ce.countdown ? "checked" : ""} />
          <label for="fpc-ce-countdown">Visa i nedräkningen</label>
        </div>
        <div class="fpc-create-hint">
          Kryssrutorna sparas direkt (oberoende av knappen nedan) - bara
          lokala vyinställningar, kräver inte att kalendern går att skriva till.
        </div>
        `
            : `
        <div class="fpc-create-checkbox-row">
          <input type="checkbox" id="fpc-ce-countdown" ${ce.countdown ? "checked" : ""} />
          <label for="fpc-ce-countdown">Visa i nedräkningen</label>
        </div>
        `
        }
        ${
          // Att lägga till/ändra upprepning stöds vid redigering också
          // (inte bara för nya händelser) - så länge man inte redigerar
          // ett enstaka tillfälle i en redan befintlig serie (recurrenceId
          // satt), där en ny toppnivå-upprepning inte skulle vara
          // meningsfull. En vanlig, tidigare skapad enskild händelse kan
          // alltså i efterhand göras återkommande.
          // Händelser från en av cal_combiners källkalendrar (uid
          // "<källa>::...", inte "__own__::...") vidarebefordras vid
          // redigering till källan, som ofta tyst struntar i ett rrule
          // på en redan befintlig händelse - därför visas inget
          // upprepningsfält alls för dem, bara en förklaring.
          ce.recurrenceId
            ? ""
            : isEdit && ce.combinerSource
            ? `
        <div class="fpc-create-hint fpc-create-hint-source">
          Upprepning kan inte läggas till här: händelsen kommer från
          källkalendern <b>${fpcEsc(this._entityLabel(ce.combinerSource))}</b>,
          som ofta inte stödjer att en befintlig händelse görs återkommande.
          Skapa en ny händelse med upprepning istället, eller ändra serien i
          källkalendern.
        </div>
        `
            : `
        <div class="fpc-create-field">
          <label class="fpc-create-field-label">Upprepning</label>
          <select id="fpc-ce-repeat">
            <option value="never"${ce.repeat === "never" ? " selected" : ""}>Aldrig</option>
            <option value="weekly"${ce.repeat === "weekly" ? " selected" : ""}>Vecka</option>
            <option value="monthly"${ce.repeat === "monthly" ? " selected" : ""}>Månad</option>
          </select>
        </div>
        ${
          ce.repeat !== "never"
            ? `
          <div class="fpc-create-row">
            <div class="fpc-create-field">
              <label class="fpc-create-field-label">Intervall</label>
              <div class="fpc-create-interval-row">
                <span>Var</span>
                <input type="number" id="fpc-ce-repeat-interval" min="1" max="52" value="${ce.repeatInterval}" />
                <span>:e ${ce.repeat === "monthly" ? "månad" : "vecka"}</span>
              </div>
            </div>
            <div class="fpc-create-field">
              <label class="fpc-create-field-label">Antal tillfällen</label>
              <input type="number" id="fpc-ce-repeat-count" min="2" max="52" value="${ce.repeatCount}" />
            </div>
          </div>
          <div class="fpc-create-hint">
            ${
              isEdit
                ? `Gör om händelsen till en riktig återkommande serie med start från
                   detta tillfälle, istället för enskilda händelser.`
                : "Skapas som en riktig återkommande serie, inte enskilda händelser."
            }
            Stöds av bl.a. CalDAV och HA:s inbyggda lokala kalender - vissa
            kalenderintegrationer kan sakna stöd för upprepning, då visas ett
            felmeddelande vid sparande.
          </div>
        `
            : ""
        }
        `
        }
        <div class="fpc-create-form-actions">
          ${isEdit ? `<button type="button" class="fpc-create-delete" id="fpc-ce-delete" ${this._creatingEventSaving || !canWrite ? "disabled" : ""}>Ta bort</button>` : ""}
          <button type="button" class="fpc-create-cancel" id="fpc-ce-cancel">Avbryt</button>
          <button type="button" class="fpc-create-save" id="fpc-ce-save" ${this._creatingEventSaving || !canWrite ? "disabled" : ""}>
            ${this._creatingEventSaving ? "Sparar…" : "Spara"}
          </button>
        </div>
      </div>
    `;

    dialog.querySelector("#fpc-ce-title").addEventListener("change", (ev) => {
      this._creatingEvent.summary = ev.target.value;
    });
    dialog.querySelector("#fpc-ce-target").addEventListener("change", (ev) => {
      this._creatingEvent.targetEntity = ev.target.value;
      // Källvalet gäller bara inom samma sammanslagna kalender.
      this._syncCreateEventDialog(true);
    });
    const combinerSel = dialog.querySelector("#fpc-ce-combiner-source");
    if (combinerSel) {
      combinerSel.addEventListener("change", (ev) => {
        this._creatingEvent.combinerTarget = ev.target.value;
      });
    }
    dialog.querySelector("#fpc-ce-allday").addEventListener("change", (ev) => {
      this._creatingEvent.allDay = ev.target.checked;
      this._syncCreateEventDialog(true);
    });
    dialog.querySelector("#fpc-ce-start-date").addEventListener("change", (ev) => {
      const val = ev.target.value;
      if (!val) return;
      // Byter man startdatum för en enda-dags-händelse följer slutdatumet
      // med, annars kan slutdatumet av misstag hamna före startdatumet.
      // Är händelsen redan flerdagars (heldag eller tidsatt) rör vi inte
      // ett slutdatum användaren satt explicit.
      const wasSingleDay = this._creatingEvent.startIso === this._creatingEvent.endIso;
      this._creatingEvent.startIso = val;
      if (wasSingleDay) {
        this._creatingEvent.endIso = val;
      }
    });
    const endDateInput = dialog.querySelector("#fpc-ce-end-date");
    if (endDateInput) {
      endDateInput.addEventListener("change", (ev) => {
        if (ev.target.value) this._creatingEvent.endIso = ev.target.value;
      });
    }
    const startTimeInput = dialog.querySelector("#fpc-ce-start-time");
    if (startTimeInput) {
      startTimeInput.addEventListener("change", (ev) => {
        this._creatingEvent.startTime = ev.target.value;
      });
    }
    const endTimeInput = dialog.querySelector("#fpc-ce-end-time");
    if (endTimeInput) {
      endTimeInput.addEventListener("change", (ev) => {
        this._creatingEvent.endTime = ev.target.value;
      });
    }
    const repeatInput = dialog.querySelector("#fpc-ce-repeat");
    if (repeatInput) {
      repeatInput.addEventListener("change", (ev) => {
        this._creatingEvent.repeat = ev.target.value;
        this._syncCreateEventDialog(true);
      });
    }
    const repeatIntervalInput = dialog.querySelector("#fpc-ce-repeat-interval");
    if (repeatIntervalInput) {
      repeatIntervalInput.addEventListener("change", (ev) => {
        this._creatingEvent.repeatInterval = Math.max(1, Number(ev.target.value) || 1);
      });
    }
    const repeatCountInput = dialog.querySelector("#fpc-ce-repeat-count");
    if (repeatCountInput) {
      repeatCountInput.addEventListener("change", (ev) => {
        this._creatingEvent.repeatCount = Math.max(2, Number(ev.target.value) || 2);
      });
    }
    dialog.querySelector("#fpc-ce-location").addEventListener("change", (ev) => {
      this._creatingEvent.location = ev.target.value;
    });
    dialog.querySelector("#fpc-ce-description").addEventListener("change", (ev) => {
      this._creatingEvent.description = ev.target.value;
    });
    const hiddenInput = dialog.querySelector("#fpc-ce-hidden");
    if (hiddenInput) {
      hiddenInput.addEventListener("change", async (ev) => {
        const checked = ev.target.checked;
        this._creatingEvent.hidden = checked;
        // Sparas direkt mot originalkalendern (inte ce.targetEntity, som
        // kan peka på en ännu osparad flytt) - se _setEventHidden. En ren
        // vypreferens, oberoende av "Spara"-knappen och kräver därför
        // aldrig att kalendern går att skriva till.
        await this._setEventHidden(ce.originalEntity, ce.uid, checked);
        this._update();
      });
    }
    const countdownInput = dialog.querySelector("#fpc-ce-countdown");
    if (countdownInput) {
      countdownInput.addEventListener("change", async (ev) => {
        const checked = ev.target.checked;
        this._creatingEvent.countdown = checked;
        // Ny händelse: inget uid än - läggs till när den sparats, se
        // _addCreatedEventToCountdown.
        if (!this._creatingEvent.uid) return;
        // Sparas direkt, precis som "Dölj" ovan. Titel/start tas från
        // dialogen just nu - och uppdateras igen när händelsen sparas.
        const cur = this._creatingEvent;
        await this._setEventCountdown(
          cur.originalEntity,
          this._eventCountdownUid(cur),
          checked,
          cur.summary,
          this._creatingEventStart(cur)
        );
        this._update();
      });
    }
    dialog.querySelector("#fpc-ce-image-btn").addEventListener("click", () => {
      dialog.querySelector("#fpc-ce-image-input").click();
    });
    dialog.querySelector("#fpc-ce-image-input").addEventListener("change", async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      this._creatingEventImageUploading = true;
      this._creatingEventImageError = false;
      this._syncCreateEventDialog(true);
      try {
        this._creatingEvent.image = await this._uploadEventImage(file);
      } catch (err) {
        this._creatingEventImageError = true;
      } finally {
        this._creatingEventImageUploading = false;
        this._syncCreateEventDialog(true);
      }
    });
    const removeImageBtn = dialog.querySelector("#fpc-ce-image-remove");
    if (removeImageBtn) {
      removeImageBtn.addEventListener("click", () => {
        this._creatingEvent.image = "";
        this._syncCreateEventDialog(true);
      });
    }
    dialog.querySelector("#fpc-ce-cancel").addEventListener("click", () => {
      this._creatingEvent = null;
      this._creatingEventError = false;
      this._creatingEventImageError = false;
      this._creatingEventImageUploading = false;
      this._updateMonthCalendar();
    });
    const deleteBtn = dialog.querySelector("#fpc-ce-delete");
    if (deleteBtn) {
      deleteBtn.addEventListener("click", () => {
        this._deleteEditingEvent();
      });
    }
    dialog.querySelector("#fpc-ce-save").addEventListener("click", () => {
      if (isEdit) this._saveEditingEvent();
      else this._saveCreatingEvent();
    });
  }

  static getStubConfig() {
    // Kortet har i övrigt ingen egen konfiguration - allt sätts upp i
    // sidopanelen "Familjeplanering" och delas av alla kort, se
    // _maybeLoadSharedConfig(). Valfritt "section" (se normalizeSection)
    // låter dig lägga till kortet flera gånger och visa en del i taget.
    return { type: "custom:family-planner-card" };
  }
}

customElements.define("family-planner-card", FamilyPlannerCard);

// Registrera i kortväljaren i UI-editorn
window.customCards = window.customCards || [];
window.customCards.push({
  type: "family-planner-card",
  name: "Family Planner Card",
  description: "Dagens händelser per person + veckoschema",
});
