/*
 * Family Planner Panel
 * -----------------------------------------------------------------------
 * Fristående sida i Home Assistants sidopanel för att bygga upp all
 * konfiguration (titel, nedräkningar, väder, personer, kalendrar,
 * ikon-nyckelord, månadskalender, dagmarkeringar, TTS, allmänna
 * sensorer) som Family Planner Card läser automatiskt - kortet har
 * ingen egen konfiguration, se dess setConfig()/_maybeLoadSharedConfig().
 *
 * Den här filen serveras och registreras av den medföljande Python-
 * integrationen (custom_components/family_planner) - installera den via
 * HACS (kategori "Integration") eller manuellt, lägg till den under
 * Inställningar → Enheter & tjänster → Lägg till integration →
 * "Family Planner", så sköter integrationen resten (statisk sökväg +
 * sidopanel-registrering). Ingen manuell panel_custom-rad i
 * configuration.yaml behövs.
 *
 * Data sparas via websocket-kommandona family_planner/get_config och
 * family_planner/save_config, som integrationen registrerar - lagras i
 * HA:s egen storage (.storage/family_planner_config), delat mellan alla
 * användare på instansen (till skillnad från frontend/user_data, som är
 * knutet till en enskild inloggad användare).
 */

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
function fppSafeImageUrl(url) {
  const u = String(url || "").trim();
  if (/^https:\/\//i.test(u) || /^\/(local|api|hacsfiles)\//.test(u)) return fpcEsc(u);
  return "";
}

function fppImgTag(cls, url) {
  const src = fppSafeImageUrl(url);
  return src ? `<img class="${cls}" src="${src}" alt="" />` : "";
}

function isImagePath(str) {
  if (!str) return false;
  if (/^https?:\/\//i.test(str)) return true;
  if (str.startsWith("/")) return true;
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(str);
}

// Nyckel som binder en person till en "borta hos andra föräldern"-kalender
// (away_calendars[].persons) - namnet om satt, annars person_entity-id:t.
// Måste hållas i synk med samma funktion i family-planner-card.js.
function personMatchKey(p) {
  return (p && (p.name || p.person_entity)) || "";
}

function renderIconBadge(icon) {
  if (!icon) return "";
  if (icon.startsWith("mdi:")) {
    return `<ha-icon class="fpp-kw-icon" icon="${fpcEsc(icon)}"></ha-icon>`;
  }
  if (isImagePath(icon)) {
    return fppImgTag("fpp-kw-image", icon);
  }
  return `<span class="fpp-kw-emoji">${fpcEsc(icon)}</span>`;
}

// Förhandsvisning för ett nyckelord som kan ha både `icon` och `image`
// satta samtidigt - bilden vinner om den finns. Måste hållas i synk med
// renderKeywordBadge i family-planner-card.js.
function renderKeywordBadge(kw) {
  if (!kw) return "";
  if (kw.image) return fppImgTag("fpp-kw-image", kw.image) || renderIconBadge(kw.icon);
  return renderIconBadge(kw.icon);
}

// Måste hållas i synk med samma funktion i family-planner-card.js -
// används av nedräknings-förhandsgranskningen (_previewCountdownEntity)
// för att visa exakt samma antal dagar som kortet faktiskt skulle räkna ut.
function daysUntil(dateStr) {
  if (!dateStr) return null;
  const target = new Date(dateStr);
  if (isNaN(target.getTime())) return null;
  const now = new Date();
  const t0 = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((t0 - n0) / 86400000);
}

// Flikarna i panelen, i visningsordning - key styr både .fpp-tab[data-tab]
// och motsvarande sektions .fpp-tab-panel[data-tab-panel], se _render().
const PANEL_TABS = [
  { key: "general", label: "Allmänt" },
  { key: "countdowns", label: "Nedräkningar" },
  { key: "weather", label: "Väder" },
  { key: "persons", label: "Personer" },
  { key: "calendars", label: "Kalendrar" },
  { key: "away", label: "Borta" },
  { key: "keywords", label: "Nyckelord" },
  { key: "month", label: "Månadskalender" },
  { key: "vacation", label: "Dagmarkeringar" },
  { key: "tts", label: "TTS" },
  { key: "reminders", label: "Påminnelser" },
  { key: "generalSensors", label: "Sensorer" },
];

class FamilyPlannerPanel extends HTMLElement {
  constructor() {
    super();
    this._data = this._defaultData();
    this._loaded = false;
    this._dirty = false;
    this._saving = false;
    this._saveError = false;
    this._activeTab = "general";
    this._haUsers = [];
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._loaded) {
      this._loaded = true;
      this._load();
    } else {
      this.querySelectorAll("ha-entity-picker").forEach((el) => {
        el.hass = hass;
      });
    }
  }

  set narrow(narrow) {
    this._narrow = narrow;
    this._updateMenuButton();
  }

  set route(route) {
    this._route = route;
  }

  set panel(panel) {
    this._panel = panel;
  }

  // Delas mellan konstruktorns startläge och _load() - håller defaults på
  // ett ställe, samma fält som Family Planner Card förväntar sig från
  // family_planner/get_config (se _maybeLoadSharedConfig i kortet).
  _defaultData() {
    return {
      title: "Familjeplanering",
      start_collapsed: false,
      countdowns: { max_shown: 5, items: [] },
      weather: { entity: "", show_week: false },
      persons: [],
      calendars: [],
      calendars_label: "Övrigt",
      away_calendars: [],
      icon_keywords: [],
      show_month_calendar: true,
      vacation_keywords: [],
      tts: { tts_entity: "", media_player: "" },
      general: [],
    };
  }

  async _load() {
    try {
      const result = await this._hass.callWS({ type: "family_planner/get_config" });
      const value = result && result.value;
      if (value) {
        const countdownCfg = value.countdowns || {};
        const weatherCfg = value.weather || {};
        const ttsCfg = value.tts || {};
        this._data = {
          title: value.title || "Familjeplanering",
          start_collapsed: !!value.start_collapsed,
          countdowns: {
            max_shown: Number.isFinite(countdownCfg.max_shown) ? countdownCfg.max_shown : 5,
            items: Array.isArray(countdownCfg.items) ? countdownCfg.items : [],
          },
          weather: { entity: weatherCfg.entity || "", show_week: !!weatherCfg.show_week },
          persons: Array.isArray(value.persons) ? value.persons : [],
          calendars: Array.isArray(value.calendars) ? value.calendars : [],
          calendars_label: value.calendars_label || "Övrigt",
          away_calendars: Array.isArray(value.away_calendars) ? value.away_calendars : [],
          icon_keywords: Array.isArray(value.icon_keywords) ? value.icon_keywords : [],
          show_month_calendar: value.show_month_calendar !== false,
          vacation_keywords: Array.isArray(value.vacation_keywords) ? value.vacation_keywords : [],
          tts: { tts_entity: ttsCfg.tts_entity || "", media_player: ttsCfg.media_player || "" },
          general: Array.isArray(value.general) ? value.general : [],
        };
        // Bara med om det redan finns sparat - annars skulle varje sparning
        // lägga till ett nytt toppnivåfält, vilket backend tolkar som en
        // ändring utanför den egna profilen och då nekar ett barnkonto att
        // spara (se _blocked_person_changes i __init__.py). Saknas = på.
        if (value.todos && typeof value.todos === "object") {
          this._data.todos = { show: value.todos.show !== false };
        }
        if (value.reminders && typeof value.reminders === "object") {
          this._data.reminders = { minutes_before: Number(value.reminders.minutes_before) || 0 };
        }
      }
    } catch (err) {
      // Inget sparat än - kör med tomt startläge.
    }
    // HA-kontolistan för "Koppla till HA-konto"-väljaren i personkortet
    // (se _mkUserPicker) - kräver adminrättigheter, så en icke-admin som
    // öppnar panelen (require_admin=False) faller tyst tillbaka på ett
    // textfält istället (samma mönster som _mkEntityPicker vid saknad
    // ha-entity-picker).
    try {
      const users = await this._hass.callWS({ type: "config/auth/list" });
      this._haUsers = Array.isArray(users) ? users : [];
    } catch (err) {
      this._haUsers = [];
    }
    this._render();
  }

  async _save() {
    if (!this._hass) return;
    this._saving = true;
    this._saveError = false;
    this._updateStatus();
    try {
      await this._hass.callWS({
        type: "family_planner/save_config",
        value: this._data,
      });
      this._dirty = false;
    } catch (err) {
      this._saveError = true;
    }
    this._saving = false;
    this._updateStatus();
  }

  _markDirty() {
    this._dirty = true;
    this._saveError = false;
    this._updateStatus();
  }

  _updateStatus() {
    const el = this.querySelector("#fpp-status");
    const btn = this.querySelector("#fpp-save-btn");
    if (!el || !btn) return;
    if (this._saving) {
      el.textContent = "Sparar…";
    } else if (this._saveError) {
      el.textContent = "Kunde inte spara - försök igen.";
    } else if (this._dirty) {
      el.textContent = "Osparade ändringar";
    } else {
      el.textContent = "Sparat";
    }
    btn.disabled = this._saving;
  }

  _updateMenuButton() {
    const btn = this.querySelector("#fpp-menu-btn");
    if (btn) btn.style.display = this._narrow ? "inline-flex" : "none";
  }

  _toggleMenu() {
    this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }));
  }

  _mkEntityPicker(value, onChange, placeholder, includeDomains) {
    if (customElements.get("ha-entity-picker")) {
      const picker = document.createElement("ha-entity-picker");
      picker.hass = this._hass;
      picker.value = value || "";
      picker.allowCustomEntity = true;
      if (includeDomains && includeDomains.length) picker.includeDomains = includeDomains;
      picker.style.flex = "1";
      picker.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        onChange(ev.detail.value || "");
      });
      return picker;
    }
    const input = document.createElement("input");
    input.type = "text";
    input.value = value || "";
    input.placeholder = placeholder || "entity_id";
    input.style.flex = "1";
    input.addEventListener("change", (ev) => onChange(ev.target.value));
    return input;
  }

  // "Vad blir resultatet just nu"-rad under en entitetsväljare - visar
  // antingen vad valet faktiskt ger (aktuellt state/attribut) eller en
  // tydlig varning om entiteten saknas eller ger ett tomt/oanvändbart
  // resultat, så felkonfiguration syns direkt i panelen istället för att
  // man måste öppna kortet efteråt och gissa varför en rad är tom.
  // resultFn(stateObjOrUndefined) => { text, warn }. Uppdateras INTE av
  // bakgrundsuppdateringar (samma medvetna avvägning som ikon-
  // förhandsgranskningen) - bara när fältet självt ändras, se
  // _renderStatePreview-anropen i onChange-lyssnarna nedan.
  _mkStatePreview(entityId, resultFn) {
    const el = document.createElement("div");
    this._renderStatePreview(el, entityId, resultFn);
    return el;
  }

  _renderStatePreview(el, entityId, resultFn) {
    el.className = "fpp-state-preview";
    if (!entityId) {
      el.textContent = "";
      return;
    }
    const st = this._hass ? this._hass.states[entityId] : undefined;
    const { text, warn } = resultFn(st);
    el.textContent = text;
    el.classList.toggle("fpp-state-preview-warn", !!warn);
  }

  // Speglar _friendlyState/_personTodayLines i family-planner-card.js -
  // unknown/unavailable/tomt/"off" räknas som "inget planerat" där.
  _previewPersonEntity(st) {
    if (!st) return { text: "⚠ Entiteten hittades inte", warn: true };
    if (["unknown", "unavailable", "", "off"].includes(st.state)) {
      return { text: 'Visar just nu: "Inget planerat idag" (tomt/av-state)', warn: true };
    }
    if (st.attributes && st.attributes.entity_picture) {
      return { text: "Visar just nu: en bild (entity_picture satt)", warn: false };
    }
    return { text: `Visar just nu: "${st.state}"`, warn: false };
  }

  // Speglar filtret i _update() (family-planner-card.js) - "on" är enda
  // state som gör att raden syns i Idag-vyn.
  _previewGeneralEntity(st) {
    if (!st) return { text: "⚠ Entiteten hittades inte", warn: true };
    if (st.state === "on") return { text: "Syns just nu i Idag-raden (state: on)", warn: false };
    return { text: `Syns inte just nu (state: "${st.state}", väntar på "on")`, warn: false };
  }

  // Speglar uträkningen i _update() (family-planner-card.js) - en
  // nedräkning med ett datum som inte går att tolka visas inte alls i
  // kortet, helt tyst, så det är extra viktigt att flagga här.
  _previewCountdownEntity(st, dateAttribute) {
    if (!st) return { text: "⚠ Entiteten hittades inte", warn: true };
    const dateVal = dateAttribute ? st.attributes[dateAttribute] : st.state;
    if (dateVal === undefined) {
      return { text: `⚠ Attributet "${dateAttribute}" finns inte på entiteten`, warn: true };
    }
    const days = daysUntil(dateVal);
    if (days === null) {
      return { text: `⚠ "${dateVal}" går inte att tolka som ett datum - visas inte i kortet`, warn: true };
    }
    if (days < 0) return { text: `${-days} dagar sedan (visas bara om "Visa alltid" är ikryssad)`, warn: false };
    if (days === 0) return { text: "Idag!", warn: false };
    return { text: `${days} dagar kvar`, warn: false };
  }

  // Laddar upp en fil till HA:s image-integration (samma som används för
  // profilbilder) och returnerar en URL som kan sparas rakt av i configen.
  async _uploadImage(file) {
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

  // Bildväljare - "Ladda upp bild"-knapp + miniatyr istället för att
  // behöva skriva in en bild-URL för hand. Bilden laddas upp direkt till
  // HA (samma image-integration som profilbilder) och den resulterande
  // URL:en sparas i fältet, precis som om man skrivit in den själv.
  _mkImagePicker(value, onChange) {
    const wrap = document.createElement("div");
    wrap.className = "fpp-image-picker";

    const thumb = document.createElement("img");
    thumb.className = "fpp-image-picker-thumb";
    thumb.style.display = value ? "" : "none";
    thumb.src = value || "";
    thumb.alt = "";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*";
    fileInput.style.display = "none";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fpp-image-picker-btn";
    btn.textContent = value ? "Byt bild" : "Ladda upp bild";
    btn.addEventListener("click", () => fileInput.click());

    const removeBtn = this._removeBtn(() => {
      thumb.src = "";
      thumb.style.display = "none";
      btn.textContent = "Ladda upp bild";
      removeBtn.style.display = "none";
      onChange("");
    });
    removeBtn.style.display = value ? "" : "none";

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      btn.disabled = true;
      btn.textContent = "Laddar upp…";
      try {
        const url = await this._uploadImage(file);
        thumb.src = url;
        thumb.style.display = "";
        removeBtn.style.display = "";
        onChange(url);
      } catch (err) {
        btn.textContent = "Kunde inte ladda upp - försök igen";
        return;
      } finally {
        btn.disabled = false;
      }
      btn.textContent = "Byt bild";
    });

    wrap.appendChild(thumb);
    wrap.appendChild(btn);
    wrap.appendChild(removeBtn);
    wrap.appendChild(fileInput);
    return wrap;
  }

  // Kryssrutor för att koppla en post (borta-kalender eller allmän
  // kalender) till en eller flera av de konfigurerade personerna -
  // matchar via personMatchKey(), inte index, så kopplingen håller sig
  // rätt även om personlistan sorteras om. getSelected/setSelected pekar
  // ut vilken lista som faktiskt läses/skrivs, delat mellan
  // _awayCalendarCard och _calendarCard.
  _mkPersonLinksPicker(getSelected, setSelected) {
    const wrap = document.createElement("div");
    wrap.className = "fpp-person-links";
    const selected = getSelected();
    if (this._data.persons.length === 0) {
      const empty = document.createElement("span");
      empty.className = "fpp-label";
      empty.textContent = "Lägg till en person ovan först.";
      wrap.appendChild(empty);
    }
    this._data.persons.forEach((p) => {
      const key = personMatchKey(p);
      const label = document.createElement("label");
      label.className = "fpp-person-link-chip";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = !!key && selected.includes(key);
      checkbox.disabled = !key;
      checkbox.addEventListener("change", (ev) => {
        // Läser getSelected() på nytt istället för att stänga över
        // "selected" - annars tappas den första kryssningen om man
        // kryssar två personer i samma kort utan omritning emellan.
        const current = getSelected();
        const list = ev.target.checked ? [...current, key] : current.filter((k) => k !== key);
        setSelected(list);
        this._markDirty();
      });
      label.appendChild(checkbox);
      label.appendChild(document.createTextNode(key || "(sätt namn på personen först)"));
      wrap.appendChild(label);
    });
    return wrap;
  }

  _row(children) {
    const row = document.createElement("div");
    row.className = "fpp-row";
    children.forEach((c) => row.appendChild(c));
    return row;
  }

  _textInput(value, placeholder, onChange, widthCss) {
    const input = document.createElement("input");
    input.type = "text";
    input.value = value || "";
    input.placeholder = placeholder || "";
    if (widthCss) input.style.width = widthCss;
    else input.style.flex = "1";
    input.addEventListener("change", (ev) => onChange(ev.target.value));
    return input;
  }

  _removeBtn(onClick) {
    const btn = document.createElement("button");
    btn.className = "fpp-remove";
    btn.type = "button";
    btn.title = "Ta bort";
    btn.textContent = "✕";
    btn.addEventListener("click", onClick);
    return btn;
  }

  _addBtn(label, onClick) {
    const btn = document.createElement("button");
    btn.className = "fpp-add";
    btn.type = "button";
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  _colorInput(value, fallback, onChange) {
    const input = document.createElement("input");
    input.type = "color";
    input.value = /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
    input.addEventListener("change", (ev) => onChange(ev.target.value));
    return input;
  }

  // HA-kontoväljare för "Koppla till HA-konto" i personkortet - styr vem
  // jobbkalendrarna (_workCalendarsList) visas för i kortet, se
  // _calendarSources() i family-planner-card.js. Faller tillbaka på ett
  // textfält om kontolistan inte kunde hämtas (t.ex. icke-admin, se _load).
  _mkUserPicker(value, onChange) {
    const users = this._haUsers || [];
    if (users.length === 0) {
      return this._textInput(value, "user_id", onChange);
    }
    const select = document.createElement("select");
    select.style.flex = "1";
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "(ingen koppling)";
    select.appendChild(noneOpt);
    let matched = !value;
    users.forEach((u) => {
      const opt = document.createElement("option");
      opt.value = u.id;
      opt.textContent = u.name || u.id;
      if (u.id === value) {
        opt.selected = true;
        matched = true;
      }
      select.appendChild(opt);
    });
    if (value && !matched) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = `${value} (okänt konto)`;
      opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener("change", (ev) => onChange(ev.target.value));
    return select;
  }

  // notify.*-tjänster (t.ex. mobile_app_annas_iphone) - från hass.services,
  // så listan alltid stämmer med vad som faktiskt finns på instansen.
  _mkNotifyPicker(value, onChange) {
    const services = Object.keys((this._hass && this._hass.services && this._hass.services.notify) || {})
      .filter((s) => s !== "send_message")
      .sort();
    const select = document.createElement("select");
    select.style.flex = "1";
    const noneOpt = document.createElement("option");
    noneOpt.value = "";
    noneOpt.textContent = "(inga påminnelser)";
    select.appendChild(noneOpt);
    let matched = !value;
    services.forEach((svc) => {
      const opt = document.createElement("option");
      opt.value = svc;
      opt.textContent = `notify.${svc}`;
      if (svc === value) {
        opt.selected = true;
        matched = true;
      }
      select.appendChild(opt);
    });
    if (value && !matched) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = `notify.${value} (finns inte)`;
      opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener("change", (ev) => onChange(ev.target.value));
    return select;
  }

  // Vuxen/barn-väljare - styr redigeringsrättigheter i både det här
  // panelen (se _canEditPersonRecord) och kortet (family-planner-card.js:
  // _isAdultUser/_canWriteToEntity). Defaultar till "adult", se
  // _normalizePersons() i kortet - samma default gäller här.
  _mkRolePicker(value, onChange) {
    const select = document.createElement("select");
    select.style.flex = "1";
    const options = [
      { value: "adult", label: "Vuxen - får redigera alla" },
      { value: "child", label: "Barn - får bara redigera sin egen kalender/lista" },
    ];
    options.forEach((o) => {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      if ((value === "child" ? "child" : "adult") === o.value) opt.selected = true;
      select.appendChild(opt);
    });
    select.addEventListener("change", (ev) => onChange(ev.target.value));
    return select;
  }

  // Nästlad lista med jobbkalendrar för en person - varje kalender är
  // bara synlig i kortet för det HA-konto som kopplats ovan (ha_user_id),
  // aldrig för andra som loggar in på samma HA-instans.
  _workCalendarsList(p, idx) {
    const wrap = document.createElement("div");
    const label = document.createElement("div");
    label.className = "fpp-label";
    label.textContent =
      "Jobbkalendrar (privata - syns bara i kortet för det HA-konto som är kopplat ovan)";
    wrap.appendChild(label);

    (p.work_calendars || []).forEach((w, wIdx) => {
      const entityField = this._mkEntityPicker(
        w.entity,
        (val) => {
          const list = [...(this._data.persons[idx].work_calendars || [])];
          list[wIdx] = { ...list[wIdx], entity: val };
          this._data.persons[idx] = { ...this._data.persons[idx], work_calendars: list };
          this._markDirty();
        },
        "calendar.jobb",
        ["calendar"]
      );
      const nameInput = this._textInput(
        w.name,
        "Namn, t.ex. Jobb",
        (val) => {
          const list = [...(this._data.persons[idx].work_calendars || [])];
          list[wIdx] = { ...list[wIdx], name: val };
          this._data.persons[idx] = { ...this._data.persons[idx], work_calendars: list };
          this._markDirty();
        },
        "140px"
      );
      const colorInput = this._colorInput(w.color, "#03a9f4", (val) => {
        const list = [...(this._data.persons[idx].work_calendars || [])];
        list[wIdx] = { ...list[wIdx], color: val };
        this._data.persons[idx] = { ...this._data.persons[idx], work_calendars: list };
        this._markDirty();
      });
      const removeBtn = this._removeBtn(() => {
        const list = (this._data.persons[idx].work_calendars || []).filter((_, i) => i !== wIdx);
        this._data.persons[idx] = { ...this._data.persons[idx], work_calendars: list };
        this._markDirty();
        this._render();
      });
      wrap.appendChild(this._row([entityField, nameInput, colorInput, removeBtn]));
    });

    wrap.appendChild(
      this._addBtn("+ Lägg till jobbkalender", () => {
        const list = [
          ...(this._data.persons[idx].work_calendars || []),
          { entity: "", name: "", color: "" },
        ];
        this._data.persons[idx] = { ...this._data.persons[idx], work_calendars: list };
        this._markDirty();
        this._render();
      })
    );
    return wrap;
  }

  // Nästlad lista med "idag"-sensorer för en person.
  _personEntitiesList(p, idx) {
    const wrap = document.createElement("div");
    const label = document.createElement("div");
    label.className = "fpp-label";
    label.textContent = "Idag-sensorer (en rad per sensor i Idag-vyn)";
    wrap.appendChild(label);

    (p.entities || []).forEach((eid, eIdx) => {
      const preview = this._mkStatePreview(eid, (st) => this._previewPersonEntity(st));
      const picker = this._mkEntityPicker(eid, (val) => {
        const list = [...(this._data.persons[idx].entities || [])];
        list[eIdx] = val;
        this._data.persons[idx] = { ...this._data.persons[idx], entities: list };
        this._markDirty();
        this._renderStatePreview(preview, val, (st) => this._previewPersonEntity(st));
      });
      const removeBtn = this._removeBtn(() => {
        const list = (this._data.persons[idx].entities || []).filter((_, i) => i !== eIdx);
        this._data.persons[idx] = { ...this._data.persons[idx], entities: list };
        this._markDirty();
        this._render();
      });
      wrap.appendChild(this._row([picker, removeBtn]));
      wrap.appendChild(preview);
    });

    wrap.appendChild(
      this._addBtn("+ Lägg till sensor", () => {
        const list = [...(this._data.persons[idx].entities || []), ""];
        this._data.persons[idx] = { ...this._data.persons[idx], entities: list };
        this._markDirty();
        this._render();
      })
    );
    return wrap;
  }

  // Nästlad lista med ikon-nyckelord (match+ikon+förhandsvisning) - delas
  // mellan personers egna nyckelord och den globala listan. Tar en
  // getList()-funktion (inte en statisk array) så varje fälts onChange
  // alltid läser senaste data - annars tappas ändringar om man redigerar
  // två fält i samma rad utan omritning emellan.
  _iconKeywordsList(getList, setList) {
    const wrap = document.createElement("div");
    const keywords = getList();
    keywords.forEach((kw, kIdx) => {
      const matchInput = this._textInput(kw.match, "Ord, t.ex. fotboll", (val) => {
        const list = [...getList()];
        list[kIdx] = { ...list[kIdx], match: val };
        setList(list);
        this._markDirty();
      });
      const iconInput = this._textInput(kw.icon, "⚽ eller mdi:soccer", (val) => {
        const list = [...getList()];
        list[kIdx] = { ...list[kIdx], icon: val };
        setList(list);
        preview.innerHTML = renderKeywordBadge(list[kIdx]);
        this._markDirty();
      }, "130px");
      // Egna fält för bild - kan sättas tillsammans med ikonen ovan (t.ex.
      // en bild i Idag-vyn, men ikonen använd på andra ställen senare).
      // Bilden vinner om båda är satta, se renderKeywordBadge.
      const imageInput = this._mkImagePicker(kw.image, (val) => {
        const list = [...getList()];
        list[kIdx] = { ...list[kIdx], image: val };
        setList(list);
        preview.innerHTML = renderKeywordBadge(list[kIdx]);
        this._markDirty();
      });
      const preview = document.createElement("div");
      preview.innerHTML = renderKeywordBadge(kw);
      const removeBtn = this._removeBtn(() => {
        setList(getList().filter((_, i) => i !== kIdx));
        this._markDirty();
        this._render();
      });
      wrap.appendChild(this._row([matchInput, iconInput, imageInput, preview, removeBtn]));
      // Matchningsflaggor - se keywordMatches/renderKeywordLabel i kortet.
      const flag = (field, text, title) => {
        const label = document.createElement("label");
        label.className = "fpp-person-link-chip";
        label.title = title;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !!kw[field];
        cb.addEventListener("change", (ev) => {
          const list = [...getList()];
          list[kIdx] = { ...list[kIdx], [field]: ev.target.checked };
          setList(list);
          this._markDirty();
        });
        label.appendChild(cb);
        label.appendChild(document.createTextNode(text));
        return label;
      };
      const flags = this._row([
        flag("whole_word", "Bara hela ord", "Matcha inte inuti andra ord, t.ex. så att \"bad\" inte träffar \"badminton\". Obs: träffar då inte heller sammansättningar som \"badhuset\"."),
        flag("badge_only", "Visa bara ikonen", "Visa bara ikonen/bilden (texten som tooltip) i Idag-vyn, veckoschemat och månadsstaplarna."),
      ]);
      flags.classList.add("fpp-kw-flags");
      wrap.appendChild(flags);
    });
    wrap.appendChild(
      this._addBtn("+ Lägg till nyckelord", () => {
        setList([...getList(), { match: "", icon: "", image: "" }]);
        this._markDirty();
        this._render();
      })
    );
    return wrap;
  }

  // Personposten (om någon) vars ha_user_id matchar den inloggade
  // användaren i den här webbläsarsessionen - samma matchning som kortet
  // gör i _currentPerson() (family-planner-card.js), duplicerad här eftersom
  // panelen och kortet inte delar kod.
  _currentPerson() {
    const currentUserId = this._hass && this._hass.user ? this._hass.user.id : null;
    if (!currentUserId) return null;
    return this._data.persons.find((p) => p.ha_user_id && p.ha_user_id === currentUserId) || null;
  }

  // Vuxna (role: "adult", default) får redigera vem som helst i panelen.
  // Okopplade konton (inget ha_user_id satt på någon person) räknas också
  // som vuxna - skrivskyddet slår bara till när vi vet att den inloggade
  // faktiskt är markerad som barn.
  _isAdultUser() {
    const me = this._currentPerson();
    return !me || me.role !== "child";
  }

  _personCard(p, idx) {
    const me = this._currentPerson();
    const isOwnCard = !!me && me === p;
    const canEdit = this._isAdultUser() || isOwnCard;

    const card = document.createElement("div");
    card.className = canEdit ? "fpp-item-card" : "fpp-item-card fpp-item-card-readonly";
    if (!canEdit) {
      const lock = document.createElement("div");
      lock.className = "fpp-item-card-lock";
      lock.title = "Bara vuxna kan redigera andras profiler";
      lock.textContent = "🔒";
      card.appendChild(lock);
    }

    const roleField = document.createElement("div");
    roleField.className = "fpp-field";
    roleField.innerHTML = `<div class="fpp-label">Roll</div>`;
    const rolePicker = this._mkRolePicker(p.role, (val) => {
      this._data.persons[idx] = { ...this._data.persons[idx], role: val };
      this._markDirty();
      this._render();
    });
    // Bara vuxna får ändra roller - annars skulle ett barn kunna göra sig
    // själv till "vuxen" och låsa upp resten av familjens kalendrar/listor.
    // Gäller oavsett canEdit (som tillåter barn att ändra sin egen profil i
    // övrigt), se _isAdultUser().
    rolePicker.disabled = !this._isAdultUser();
    roleField.appendChild(rolePicker);

    const nameField = document.createElement("div");
    nameField.className = "fpp-field";
    nameField.innerHTML = `<div class="fpp-label">Namn</div>`;
    nameField.appendChild(
      this._textInput(p.name, "Namn", (val) => {
        this._data.persons[idx] = { ...this._data.persons[idx], name: val };
        this._markDirty();
      })
    );

    const personEntityField = document.createElement("div");
    personEntityField.className = "fpp-field";
    personEntityField.innerHTML = `<div class="fpp-label">Koppla till HA-person (valfri - hämtar namn + profilbild)</div>`;
    personEntityField.appendChild(
      this._mkEntityPicker(p.person_entity, (val) => {
        this._data.persons[idx] = { ...this._data.persons[idx], person_entity: val };
        this._markDirty();
      }, "person.namn", ["person"])
    );

    const calField = document.createElement("div");
    calField.className = "fpp-field";
    calField.innerHTML = `<div class="fpp-label">Kalender (används för både veckoschema och månadsvy)</div>`;
    calField.appendChild(
      this._mkEntityPicker(p.calendar_entity, (val) => {
        this._data.persons[idx] = { ...this._data.persons[idx], calendar_entity: val };
        this._markDirty();
      }, null, ["calendar"])
    );

    const userField = document.createElement("div");
    userField.className = "fpp-field";
    userField.innerHTML = `<div class="fpp-label">Koppla till HA-konto (valfri - styr vem jobbkalendrarna nedan visas för)</div>`;
    userField.appendChild(
      this._mkUserPicker(p.ha_user_id, (val) => {
        this._data.persons[idx] = { ...this._data.persons[idx], ha_user_id: val || null };
        this._markDirty();
      })
    );

    // Bara vuxna får ta bort personer - ett barn ska inte kunna ta bort
    // ens sin egen post (då tappar man ju kalendern/behörigheten helt).
    const removeBtn = this._isAdultUser()
      ? this._removeBtn(() => {
          this._data.persons = this._data.persons.filter((_, i) => i !== idx);
          this._markDirty();
          this._render();
        })
      : document.createElement("div");

    const iconInput = this._textInput(p.icon, "mdi:account", (val) => {
      this._data.persons[idx] = { ...this._data.persons[idx], icon: val };
      this._markDirty();
    });
    const colorInput = this._colorInput(p.color, "#03a9f4", (val) => {
      this._data.persons[idx] = { ...this._data.persons[idx], color: val };
      this._markDirty();
    });

    card.appendChild(this._row([nameField, removeBtn]));
    card.appendChild(this._row([roleField]));
    card.appendChild(this._row([personEntityField]));
    card.appendChild(this._personEntitiesList(p, idx));
    const notifyField = document.createElement("div");
    notifyField.className = "fpp-field";
    notifyField.innerHTML = `<div class="fpp-label">Notistjänst för påminnelser (valfri - se fliken Påminnelser)</div>`;
    notifyField.appendChild(
      this._mkNotifyPicker(p.notify_service, (val) => {
        this._data.persons[idx] = { ...this._data.persons[idx], notify_service: val || null };
        this._markDirty();
      })
    );

    card.appendChild(this._row([calField]));
    card.appendChild(this._row([notifyField]));
    card.appendChild(this._row([userField]));
    card.appendChild(this._workCalendarsList(p, idx));
    card.appendChild(this._row([iconInput, colorInput]));

    const kwLabel = document.createElement("div");
    kwLabel.className = "fpp-label";
    kwLabel.textContent = "Person-specifika ikon-nyckelord (matchar före de globala nedan)";
    card.appendChild(kwLabel);
    card.appendChild(
      this._iconKeywordsList(
        () => this._data.persons[idx].icon_keywords || [],
        (list) => {
          this._data.persons[idx] = { ...this._data.persons[idx], icon_keywords: list };
        }
      )
    );

    return card;
  }

  _calendarCard(c, idx) {
    const card = document.createElement("div");
    card.className = "fpp-item-card";

    const entityField = document.createElement("div");
    entityField.className = "fpp-field";
    entityField.innerHTML = `<div class="fpp-label">Kalender-entitet</div>`;
    entityField.appendChild(
      this._mkEntityPicker(c.entity, (val) => {
        this._data.calendars[idx] = { ...this._data.calendars[idx], entity: val };
        this._markDirty();
      }, "calendar.familj", ["calendar"])
    );

    const nameInput = this._textInput(c.name, "Namn", (val) => {
      this._data.calendars[idx] = { ...this._data.calendars[idx], name: val };
      this._markDirty();
    }, "160px");

    const colorInput = this._colorInput(c.color, "#95a5a6", (val) => {
      this._data.calendars[idx] = { ...this._data.calendars[idx], color: val };
      this._markDirty();
    });

    const removeBtn = this._removeBtn(() => {
      this._data.calendars = this._data.calendars.filter((_, i) => i !== idx);
      this._markDirty();
      this._render();
    });

    const personsLabel = document.createElement("div");
    personsLabel.className = "fpp-label";
    personsLabel.textContent =
      "Koppla till personer (visas då i deras veckoschema-rad istället för i den delade raden)";
    const personsWrap = this._mkPersonLinksPicker(
      () => (Array.isArray(this._data.calendars[idx].persons) ? this._data.calendars[idx].persons : []),
      (list) => {
        this._data.calendars[idx] = { ...this._data.calendars[idx], persons: list };
      }
    );

    card.appendChild(this._row([entityField]));
    card.appendChild(this._row([nameInput, colorInput, removeBtn]));
    card.appendChild(personsLabel);
    card.appendChild(personsWrap);
    return card;
  }

  // En kalender som visar när 1+ barn är hos sin andra förälder - matchar
  // mot cfg.persons via personMatchKey(), inte index, så den håller sig
  // rätt även om personlistan ordnas om. Används av kortet för att gråa
  // ut barnet i Idag-vyn och färglägga dagar i månadsvyn.
  _awayCalendarCard(a, idx) {
    const card = document.createElement("div");
    card.className = "fpp-item-card";

    const entityField = document.createElement("div");
    entityField.className = "fpp-field";
    entityField.innerHTML = `<div class="fpp-label">Kalender-entitet</div>`;
    entityField.appendChild(
      this._mkEntityPicker(a.entity, (val) => {
        this._data.away_calendars[idx] = { ...this._data.away_calendars[idx], entity: val };
        this._markDirty();
      }, "calendar.hos_pappa", ["calendar"])
    );

    const nameInput = this._textInput(a.name, "Text, t.ex. Hos pappa", (val) => {
      this._data.away_calendars[idx] = { ...this._data.away_calendars[idx], name: val };
      this._markDirty();
    }, "160px");

    const colorInput = this._colorInput(a.color, "#95a5a6", (val) => {
      this._data.away_calendars[idx] = { ...this._data.away_calendars[idx], color: val };
      this._markDirty();
    });

    const removeBtn = this._removeBtn(() => {
      this._data.away_calendars = this._data.away_calendars.filter((_, i) => i !== idx);
      this._markDirty();
      this._render();
    });

    const personsLabel = document.createElement("div");
    personsLabel.className = "fpp-label";
    personsLabel.textContent = "Vilka barn/personer gäller kalendern för";
    const personsWrap = this._mkPersonLinksPicker(
      () => (Array.isArray(this._data.away_calendars[idx].persons) ? this._data.away_calendars[idx].persons : []),
      (list) => {
        this._data.away_calendars[idx] = { ...this._data.away_calendars[idx], persons: list };
      }
    );

    card.appendChild(this._row([entityField]));
    card.appendChild(this._row([nameInput, colorInput, removeBtn]));
    card.appendChild(personsLabel);
    card.appendChild(personsWrap);
    return card;
  }

  _countdownCard(item, idx) {
    const card = document.createElement("div");
    card.className = "fpp-item-card";

    // Läser alltid tillbaka aktuellt entity/date_attribute från
    // this._data (inte de ursprungliga item-parametrarna) så
    // förhandsgranskningen stämmer oavsett vilket av de två fälten som
    // ändrades sist.
    const refreshCountdownPreview = () => {
      const current = this._data.countdowns.items[idx];
      this._renderStatePreview(preview, current.entity, (st) =>
        this._previewCountdownEntity(st, current.date_attribute)
      );
    };

    const entityField = document.createElement("div");
    entityField.className = "fpp-field";
    entityField.innerHTML = `<div class="fpp-label">Entitet (state = datum, om inget attribut anges nedan)</div>`;
    entityField.appendChild(
      this._mkEntityPicker(item.entity, (val) => {
        const items = [...this._data.countdowns.items];
        items[idx] = { ...items[idx], entity: val };
        this._data.countdowns = { ...this._data.countdowns, items };
        this._markDirty();
        refreshCountdownPreview();
      })
    );
    const preview = this._mkStatePreview(item.entity, (st) => this._previewCountdownEntity(st, item.date_attribute));
    entityField.appendChild(preview);

    const nameInput = this._textInput(item.name, "Namn", (val) => {
      const items = [...this._data.countdowns.items];
      items[idx] = { ...items[idx], name: val };
      this._data.countdowns = { ...this._data.countdowns, items };
      this._markDirty();
    }, "140px");

    const dateAttrField = document.createElement("div");
    dateAttrField.className = "fpp-field";
    dateAttrField.innerHTML = `<div class="fpp-label">Attribut med datum (valfritt - t.ex. next_date. Lämna tomt för att använda state direkt)</div>`;
    dateAttrField.appendChild(
      this._textInput(item.date_attribute, "t.ex. next_date", (val) => {
        const items = [...this._data.countdowns.items];
        items[idx] = { ...items[idx], date_attribute: val };
        this._data.countdowns = { ...this._data.countdowns, items };
        this._markDirty();
        refreshCountdownPreview();
      })
    );

    const pinnedLabel = document.createElement("label");
    pinnedLabel.style.display = "flex";
    pinnedLabel.style.alignItems = "center";
    pinnedLabel.style.gap = "4px";
    pinnedLabel.style.fontSize = "0.85em";
    const pinnedCheckbox = document.createElement("input");
    pinnedCheckbox.type = "checkbox";
    pinnedCheckbox.checked = !!item.pinned;
    pinnedCheckbox.addEventListener("change", (ev) => {
      const items = [...this._data.countdowns.items];
      items[idx] = { ...items[idx], pinned: ev.target.checked };
      this._data.countdowns = { ...this._data.countdowns, items };
      this._markDirty();
    });
    pinnedLabel.appendChild(pinnedCheckbox);
    pinnedLabel.appendChild(document.createTextNode("Visa alltid"));

    const removeBtn = this._removeBtn(() => {
      const items = this._data.countdowns.items.filter((_, i) => i !== idx);
      this._data.countdowns = { ...this._data.countdowns, items };
      this._markDirty();
      this._render();
    });

    card.appendChild(this._row([entityField, nameInput, pinnedLabel, removeBtn]));
    card.appendChild(this._row([dateAttrField]));
    return card;
  }

  _vacationCard(kw, idx) {
    const card = document.createElement("div");
    card.className = "fpp-item-card";

    const matchInput = this._textInput(kw.match, "Ord att matcha, t.ex. lov, studiedag, jul", (val) => {
      const vacation_keywords = [...this._data.vacation_keywords];
      vacation_keywords[idx] = { ...vacation_keywords[idx], match: val };
      this._data.vacation_keywords = vacation_keywords;
      this._markDirty();
    });

    const colorInput = this._colorInput(kw.color, "#c8f7c5", (val) => {
      const vacation_keywords = [...this._data.vacation_keywords];
      vacation_keywords[idx] = { ...vacation_keywords[idx], color: val };
      this._data.vacation_keywords = vacation_keywords;
      this._markDirty();
    });

    const removeBtn = this._removeBtn(() => {
      this._data.vacation_keywords = this._data.vacation_keywords.filter((_, i) => i !== idx);
      this._markDirty();
      this._render();
    });

    card.appendChild(this._row([matchInput, colorInput, removeBtn]));
    return card;
  }

  _generalCard(g, idx) {
    const card = document.createElement("div");
    card.className = "fpp-item-card";

    const entityField = document.createElement("div");
    entityField.className = "fpp-field";
    entityField.innerHTML = `<div class="fpp-label">Entitet (binary_sensor)</div>`;
    entityField.appendChild(
      this._mkEntityPicker(g.entity, (val) => {
        const general = [...this._data.general];
        general[idx] = { ...general[idx], entity: val };
        this._data.general = general;
        this._markDirty();
        this._renderStatePreview(preview, val, (st) => this._previewGeneralEntity(st));
      }, null, ["binary_sensor"])
    );
    const preview = this._mkStatePreview(g.entity, (st) => this._previewGeneralEntity(st));
    entityField.appendChild(preview);

    const nameInput = this._textInput(g.name, "Namn", (val) => {
      const general = [...this._data.general];
      general[idx] = { ...general[idx], name: val };
      this._data.general = general;
      this._markDirty();
    }, "120px");

    const iconInput = this._textInput(g.icon, "mdi:bell", (val) => {
      const general = [...this._data.general];
      general[idx] = { ...general[idx], icon: val };
      this._data.general = general;
      this._markDirty();
    }, "120px");

    const removeBtn = this._removeBtn(() => {
      this._data.general = this._data.general.filter((_, i) => i !== idx);
      this._markDirty();
      this._render();
    });

    card.appendChild(this._row([entityField]));
    card.appendChild(this._row([nameInput, iconInput, removeBtn]));
    return card;
  }

  _render() {
    const narrowDisplay = this._narrow ? "inline-flex" : "none";
    this.innerHTML = `
      <style>
        :host, .fpp-root { display: block; height: 100%; box-sizing: border-box; }
        .fpp-root {
          background: var(--primary-background-color);
          color: var(--primary-text-color);
          min-height: 100vh;
        }
        .fpp-header {
          display: flex; align-items: center; gap: 8px;
          padding: 0 12px 0 16px; height: var(--header-height, 56px);
          position: sticky; top: 0; z-index: 4;
          border-bottom: var(--app-header-border-bottom, none);
          background: var(--app-header-background-color, var(--primary-color));
          color: var(--app-header-text-color, white);
        }
        .fpp-header-title { font-size: 20px; font-weight: 400; flex: 1; min-width: 0;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #fpp-menu-btn {
          display: ${narrowDisplay}; background: none; border: none; color: inherit;
          cursor: pointer; padding: 8px; margin-left: -4px; border-radius: 50%;
          align-items: center; justify-content: center;
        }
        #fpp-status { font-size: 0.85em; opacity: 0.85; margin-right: 4px; }
        #fpp-save-btn {
          background: white; color: var(--primary-color); border: none;
          border-radius: 18px; padding: 8px 18px; font-size: 0.9em; font-weight: 500;
          cursor: pointer;
        }
        #fpp-save-btn:disabled { opacity: 0.6; cursor: default; }
        .fpp-tabs {
          display: flex; overflow-x: auto; gap: 2px;
          padding: 0 16px; max-width: 760px; margin: 0 auto;
          background: var(--card-background-color, var(--primary-background-color));
          border-bottom: 1px solid var(--divider-color);
        }
        .fpp-tab {
          flex: 0 0 auto; background: none; border: none; cursor: pointer;
          padding: 12px 14px 10px 14px; font-size: 0.88em; white-space: nowrap;
          color: var(--secondary-text-color); border-bottom: 2px solid transparent;
        }
        .fpp-tab.fpp-tab-active {
          color: var(--primary-color); border-bottom-color: var(--primary-color); font-weight: 500;
        }
        .fpp-content { max-width: 760px; margin: 0 auto; padding: 20px 16px 60px 16px; }
        .fpp-tab-panel { display: none; }
        .fpp-tab-panel.fpp-tab-panel-active { display: block; }
        .fpp-section {
          margin-bottom: 24px; padding-bottom: 18px;
        }
        .fpp-section:last-child { border-bottom: none; }
        .fpp-section-title { font-weight: 500; margin-bottom: 12px; font-size: 1.1em; }
        .fpp-section-hint { color: var(--secondary-text-color); font-size: 0.85em; margin-bottom: 12px; }
        .fpp-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
        .fpp-row input[type="text"], .fpp-row input[type="number"] {
          padding: 8px; border: 1px solid var(--divider-color); border-radius: 6px;
          background: var(--card-background-color); color: var(--primary-text-color); font-size: 0.9em;
        }
        .fpp-row input[type="color"] { width: 36px; height: 36px; padding: 2px; }
        .fpp-kw-flags { margin-top: -4px; margin-bottom: 12px; flex-wrap: wrap; }
        .fpp-checkbox-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
        .fpp-subtitle { font-weight: 500; margin: 16px 0 10px; font-size: 0.95em; }
        .fpp-subtitle:first-child { margin-top: 0; }
        .fpp-item-card {
          border: 1px solid var(--divider-color); border-radius: 10px;
          padding: 14px; margin-bottom: 14px; background: var(--card-background-color);
        }
        .fpp-item-card-readonly {
          opacity: 0.55; pointer-events: none; position: relative;
        }
        .fpp-item-card-lock {
          position: absolute; top: 12px; right: 12px; font-size: 1.1em; opacity: 0.8;
        }
        .fpp-remove {
          border: none; background: none; color: var(--error-color, #db4437);
          cursor: pointer; font-size: 1.1em; padding: 4px 8px;
        }
        .fpp-add {
          border: 1px dashed var(--primary-color); background: none; color: var(--primary-color);
          border-radius: 6px; padding: 9px 12px; cursor: pointer; font-size: 0.9em; width: 100%;
        }
        .fpp-label { font-size: 0.8em; color: var(--secondary-text-color); margin-bottom: 3px; margin-top: 6px; }
        .fpp-state-preview {
          font-size: 0.78em; color: var(--secondary-text-color); margin: 2px 0 6px;
          min-height: 1.2em;
        }
        .fpp-state-preview-warn { color: var(--error-color, #db4437); }
        .fpp-field { display: flex; flex-direction: column; flex: 1; }
        .fpp-kw-icon { --mdc-icon-size: 18px; }
        .fpp-kw-image { width: 18px; height: 18px; border-radius: 50%; object-fit: cover; }
        .fpp-image-picker { display: flex; align-items: center; gap: 6px; }
        .fpp-image-picker-thumb {
          width: 32px; height: 32px; border-radius: 6px; object-fit: cover;
          background: var(--secondary-background-color, rgba(127,127,127,0.15));
        }
        .fpp-image-picker-btn {
          border: 1px solid var(--divider-color); background: none; color: var(--primary-text-color);
          border-radius: 6px; padding: 8px 10px; cursor: pointer; font-size: 0.85em;
        }
        .fpp-image-picker-btn:disabled { opacity: 0.6; cursor: default; }
        .fpp-empty { color: var(--secondary-text-color); font-style: italic; margin-bottom: 12px; }
        .fpp-person-links { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; }
        .fpp-person-link-chip {
          display: flex; align-items: center; gap: 6px; font-size: 0.85em;
          border: 1px solid var(--divider-color); border-radius: 16px; padding: 5px 10px;
        }
        /* Samma formspråk som Cal Combiner/Cal Activity/Family Todo-panelerna. */
        #fpp-menu-btn:hover { background: rgba(127,127,127,0.18); }
        #fpp-menu-btn ha-icon { --mdc-icon-size: 24px; }
        #fpp-save-btn { min-height: 36px; letter-spacing: .01em; transition: filter .15s; }
        #fpp-save-btn:hover:not(:disabled) { filter: brightness(0.95); }
        .fpp-tabs { max-width: none; justify-content: safe center; }
        .fpp-tab { font-weight: 500; transition: color .15s; }
        .fpp-tab:hover { color: var(--primary-text-color); }
        .fpp-content .fpp-section {
          background: var(--card-background-color);
          border: 1px solid var(--ha-card-border-color, var(--divider-color));
          border-radius: var(--ha-card-border-radius, 12px);
          box-shadow: var(--ha-card-box-shadow, none);
          padding: 18px 16px 8px;
        }
        .fpp-item-card { border-radius: 12px; background: var(--secondary-background-color, var(--card-background-color));
          background: color-mix(in srgb, var(--secondary-background-color, #eee) 45%, var(--card-background-color)); }
        .fpp-root input[type="text"], .fpp-root input[type="number"], .fpp-root input[type="url"],
        .fpp-root input[type="date"], .fpp-root select, .fpp-root textarea {
          min-height: 40px; border-radius: 8px; padding: 8px 12px; font-family: inherit;
          border: 1px solid var(--divider-color); background: var(--card-background-color);
          color: var(--primary-text-color); box-sizing: border-box; transition: border-color .15s, box-shadow .15s; }
        .fpp-root input:focus, .fpp-root select:focus, .fpp-root textarea:focus {
          outline: none; border-color: var(--primary-color);
          box-shadow: 0 0 0 2px rgba(3,169,244,0.25);
          box-shadow: 0 0 0 2px color-mix(in srgb, var(--primary-color) 28%, transparent); }
        .fpp-root input[type="checkbox"] { accent-color: var(--primary-color); width: 18px; height: 18px; }
        .fpp-add { border-radius: 18px; min-height: 40px; font-weight: 500; transition: background .15s; }
        .fpp-add:hover { background: rgba(3,169,244,0.08);
          background: color-mix(in srgb, var(--primary-color) 10%, transparent); }
        .fpp-image-picker-btn { border-radius: 18px; min-height: 36px; padding: 8px 14px; }
        .fpp-remove { border-radius: 50%; }
        .fpp-remove:hover { background: rgba(219,68,55,0.1); }
      </style>
      <div class="fpp-root">
        <div class="fpp-header">
          <button id="fpp-menu-btn" title="Meny" aria-label="Meny"><ha-icon icon="mdi:menu"></ha-icon></button>
          <div class="fpp-header-title">Familjeplanering</div>
          <div id="fpp-status"></div>
          <button id="fpp-save-btn">Spara</button>
        </div>
        <div class="fpp-tabs">
          ${PANEL_TABS.map(
            (t) =>
              `<button type="button" class="fpp-tab${this._activeTab === t.key ? " fpp-tab-active" : ""}" data-tab="${t.key}">${fpcEsc(t.label)}</button>`
          ).join("")}
        </div>
        <div class="fpp-content">
          <div class="fpp-section fpp-tab-panel${this._activeTab === "general" ? " fpp-tab-panel-active" : ""}" data-tab-panel="general">
            <div class="fpp-section-title">Allmänt</div>
            <div class="fpp-section-hint">
              Gäller alla Family Planner-kort på den här HA-instansen.
            </div>
            <div class="fpp-row" id="fpp-title-row"></div>
            <div class="fpp-checkbox-row" id="fpp-collapsed-row"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "countdowns" ? " fpp-tab-panel-active" : ""}" data-tab-panel="countdowns">
            <div class="fpp-section-title">Nedräkningar</div>
            <div class="fpp-row" id="fpp-maxshown-row"></div>
            <div id="fpp-countdown-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "weather" ? " fpp-tab-panel-active" : ""}" data-tab-panel="weather">
            <div class="fpp-section-title">Väder</div>
            <div class="fpp-row" id="fpp-weather-entity-row"></div>
            <div class="fpp-checkbox-row" id="fpp-weather-week-row"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "persons" ? " fpp-tab-panel-active" : ""}" data-tab-panel="persons">
            <div class="fpp-section-title">Personer</div>
            <div class="fpp-section-hint">
              Dessa personer, kalendrar och sensorer hämtas automatiskt av alla
              Family Planner-kort.
            </div>
            <div id="fpp-person-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "calendars" ? " fpp-tab-panel-active" : ""}" data-tab-panel="calendars">
            <div class="fpp-section-title">Delade kalendrar (hör inte till en specifik person)</div>
            <div class="fpp-row" id="fpp-calendars-label-row"></div>
            <div id="fpp-calendar-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "away" ? " fpp-tab-panel-active" : ""}" data-tab-panel="away">
            <div class="fpp-section-title">Borta hos andra föräldern</div>
            <div class="fpp-section-hint">
              Kalendrar som visar när ett barn är hos sin andra förälder. Barnet
              tonas ner i Idag-vyn medan de är borta, och dagarna färgas i
              månadskalendern (delat i fält om flera barn är borta med olika
              kalendrar samma dag).
            </div>
            <div id="fpp-away-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "keywords" ? " fpp-tab-panel-active" : ""}" data-tab-panel="keywords">
            <div class="fpp-section-title">Globala ikon-nyckelord</div>
            <div class="fpp-section-hint">
              Matchar ord i händelser/sensortexter mot en emoji, mdi-ikon eller
              bild - gäller alla personer som inte har en egen matchning för
              samma ord.
            </div>
            <div id="fpp-keyword-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "month" ? " fpp-tab-panel-active" : ""}" data-tab-panel="month">
            <div class="fpp-section-title">Månadskalender</div>
            <div class="fpp-checkbox-row" id="fpp-monthcal-row"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "vacation" ? " fpp-tab-panel-active" : ""}" data-tab-panel="vacation">
            <div class="fpp-section-title">Dagmarkering (färgar hela dagar i månadskalendern, t.ex. lov, studiedagar eller högtider)</div>
            <div id="fpp-vacation-list"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "tts" ? " fpp-tab-panel-active" : ""}" data-tab-panel="tts">
            <div class="fpp-section-title">Röstuppläsning (TTS)</div>
            <div class="fpp-row" id="fpp-tts-entity-row"></div>
            <div class="fpp-row" id="fpp-tts-player-row"></div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "reminders" ? " fpp-tab-panel-active" : ""}" data-tab-panel="reminders">
            <div class="fpp-section-title">Påminnelser före kalenderhändelser</div>
            <div class="fpp-row" id="fpp-reminders-row"></div>
            <div class="fpp-label" style="margin-top:8px">
              Skickas som mobilnotis till personen det gäller - välj notistjänst på
              varje person under fliken Personer. Gäller personens egen kalender,
              jobbkalendrar och delade kalendrar kopplade till personen.
              Heldagshändelser och dolda händelser ger ingen påminnelse.
            </div>
          </div>
          <div class="fpp-section fpp-tab-panel${this._activeTab === "generalSensors" ? " fpp-tab-panel-active" : ""}" data-tab-panel="generalSensors">
            <div class="fpp-section-title">Allmänna sensorer (visas som rund ikon när "on")</div>
            <div id="fpp-general-list"></div>
          </div>
        </div>
      </div>
    `;

    this.querySelector("#fpp-menu-btn").addEventListener("click", () => this._toggleMenu());
    this.querySelector("#fpp-save-btn").addEventListener("click", () => this._save());
    this.querySelectorAll(".fpp-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        this._activeTab = btn.dataset.tab;
        this._render();
      });
    });
    this._updateStatus();

    // Allmänt
    const titleField = document.createElement("div");
    titleField.className = "fpp-field";
    titleField.innerHTML = `<div class="fpp-label">Titel</div>`;
    titleField.appendChild(
      this._textInput(this._data.title, "Familjeplanering", (val) => {
        this._data.title = val;
        this._markDirty();
      })
    );
    this.querySelector("#fpp-title-row").appendChild(titleField);

    const collapsedRow = this.querySelector("#fpp-collapsed-row");
    const collapsedCheckbox = document.createElement("input");
    collapsedCheckbox.type = "checkbox";
    collapsedCheckbox.checked = this._data.start_collapsed;
    collapsedCheckbox.addEventListener("change", (ev) => {
      this._data.start_collapsed = ev.target.checked;
      this._markDirty();
    });
    const collapsedLabel = document.createElement("label");
    collapsedLabel.textContent = 'Starta "Idag"-sektionen ihopfälld';
    collapsedRow.appendChild(collapsedCheckbox);
    collapsedRow.appendChild(collapsedLabel);

    // Family Todo-uppgifter i Idag-vyn (dagens + försenade, under varje
    // tilldelad person). Påslaget som standard - visar bara något om
    // Family Todo-integrationen är installerad.
    const todosRow = document.createElement("div");
    todosRow.className = "fpp-checkbox-row";
    const todosCheckbox = document.createElement("input");
    todosCheckbox.type = "checkbox";
    todosCheckbox.checked = this._data.todos ? this._data.todos.show !== false : true;
    todosCheckbox.addEventListener("change", (ev) => {
      this._data.todos = { show: ev.target.checked };
      this._markDirty();
    });
    const todosLabel = document.createElement("label");
    todosLabel.textContent = 'Visa dagens uppgifter från Family Todo i "Idag" (under tilldelad person)';
    todosRow.appendChild(todosCheckbox);
    todosRow.appendChild(todosLabel);
    collapsedRow.insertAdjacentElement("afterend", todosRow);

    // Nedräkningar
    const maxField = document.createElement("div");
    maxField.className = "fpp-field";
    maxField.innerHTML = `<div class="fpp-label">Hur många nedräkningar som visas normalt</div>`;
    const maxInput = document.createElement("input");
    maxInput.type = "number";
    maxInput.min = "0";
    maxInput.value = this._data.countdowns.max_shown;
    maxInput.style.width = "80px";
    maxInput.addEventListener("change", (ev) => {
      const n = parseInt(ev.target.value, 10);
      this._data.countdowns = { ...this._data.countdowns, max_shown: isNaN(n) ? 5 : n };
      this._markDirty();
    });
    maxField.appendChild(maxInput);
    this.querySelector("#fpp-maxshown-row").appendChild(maxField);

    const cdListEl = this.querySelector("#fpp-countdown-list");
    this._data.countdowns.items.forEach((item, idx) => cdListEl.appendChild(this._countdownCard(item, idx)));
    cdListEl.appendChild(
      this._addBtn("+ Lägg till nedräkning", () => {
        this._data.countdowns = {
          ...this._data.countdowns,
          items: [...this._data.countdowns.items, { entity: "", name: "", pinned: false }],
        };
        this._markDirty();
        this._render();
      })
    );

    // Väder
    const weatherEntityField = document.createElement("div");
    weatherEntityField.className = "fpp-field";
    weatherEntityField.innerHTML = `<div class="fpp-label">Väder-entitet (weather.*)</div>`;
    weatherEntityField.appendChild(
      this._mkEntityPicker(this._data.weather.entity, (val) => {
        this._data.weather = { ...this._data.weather, entity: val };
        this._markDirty();
      }, null, ["weather"])
    );
    this.querySelector("#fpp-weather-entity-row").appendChild(weatherEntityField);

    const weatherWeekRowEl = this.querySelector("#fpp-weather-week-row");
    const weatherWeekCheckbox = document.createElement("input");
    weatherWeekCheckbox.type = "checkbox";
    weatherWeekCheckbox.checked = this._data.weather.show_week;
    weatherWeekCheckbox.addEventListener("change", (ev) => {
      this._data.weather = { ...this._data.weather, show_week: ev.target.checked };
      this._markDirty();
    });
    const weatherWeekLabel = document.createElement("label");
    weatherWeekLabel.textContent = "Visa väderprognos för veckans dagar";
    weatherWeekRowEl.appendChild(weatherWeekCheckbox);
    weatherWeekRowEl.appendChild(weatherWeekLabel);

    const personListEl = this.querySelector("#fpp-person-list");
    if (this._data.persons.length === 0) {
      const empty = document.createElement("div");
      empty.className = "fpp-empty";
      empty.textContent = "Inga personer ännu.";
      personListEl.appendChild(empty);
    }
    this._data.persons.forEach((p, idx) => personListEl.appendChild(this._personCard(p, idx)));
    personListEl.appendChild(
      this._addBtn("+ Lägg till person", () => {
        this._data.persons = [...this._data.persons, { name: "", entities: [], icon_keywords: [] }];
        this._markDirty();
        this._render();
      })
    );

    const calLabelField = document.createElement("div");
    calLabelField.className = "fpp-field";
    calLabelField.innerHTML = `<div class="fpp-label">Radnamn i veckoschemat</div>`;
    calLabelField.appendChild(
      this._textInput(this._data.calendars_label, "Övrigt", (val) => {
        this._data.calendars_label = val;
        this._markDirty();
      })
    );
    this.querySelector("#fpp-calendars-label-row").appendChild(calLabelField);

    const calListEl = this.querySelector("#fpp-calendar-list");
    this._data.calendars.forEach((c, idx) => calListEl.appendChild(this._calendarCard(c, idx)));
    calListEl.appendChild(
      this._addBtn("+ Lägg till kalender", () => {
        this._data.calendars = [...this._data.calendars, { entity: "", name: "", color: "#95a5a6" }];
        this._markDirty();
        this._render();
      })
    );

    const awayListEl = this.querySelector("#fpp-away-list");
    this._data.away_calendars.forEach((a, idx) => awayListEl.appendChild(this._awayCalendarCard(a, idx)));
    awayListEl.appendChild(
      this._addBtn("+ Lägg till borta-kalender", () => {
        this._data.away_calendars = [
          ...this._data.away_calendars,
          { entity: "", name: "", color: "#95a5a6", persons: [] },
        ];
        this._markDirty();
        this._render();
      })
    );

    const kwListEl = this.querySelector("#fpp-keyword-list");
    kwListEl.appendChild(
      this._iconKeywordsList(
        () => this._data.icon_keywords || [],
        (list) => {
          this._data.icon_keywords = list;
        }
      )
    );

    // Månadskalender - visa/dölj
    const monthCalRow = this.querySelector("#fpp-monthcal-row");
    const monthCalCheckbox = document.createElement("input");
    monthCalCheckbox.type = "checkbox";
    monthCalCheckbox.checked = this._data.show_month_calendar;
    monthCalCheckbox.addEventListener("change", (ev) => {
      this._data.show_month_calendar = ev.target.checked;
      this._markDirty();
    });
    const monthCalLabel = document.createElement("label");
    monthCalLabel.textContent = "Visa månadskalender under veckoschemat";
    monthCalRow.appendChild(monthCalCheckbox);
    monthCalRow.appendChild(monthCalLabel);

    // Dagmarkering
    const vacListEl = this.querySelector("#fpp-vacation-list");
    this._data.vacation_keywords.forEach((kw, idx) => vacListEl.appendChild(this._vacationCard(kw, idx)));
    vacListEl.appendChild(
      this._addBtn("+ Lägg till dagmarkering", () => {
        this._data.vacation_keywords = [...this._data.vacation_keywords, { match: "", color: "#c8f7c5" }];
        this._markDirty();
        this._render();
      })
    );

    // TTS
    const ttsEntityField = document.createElement("div");
    ttsEntityField.className = "fpp-field";
    ttsEntityField.innerHTML = `<div class="fpp-label">TTS-entitet (tts.*)</div>`;
    ttsEntityField.appendChild(
      this._mkEntityPicker(this._data.tts.tts_entity, (val) => {
        this._data.tts = { ...this._data.tts, tts_entity: val };
        this._markDirty();
      }, null, ["tts"])
    );
    this.querySelector("#fpp-tts-entity-row").appendChild(ttsEntityField);

    const ttsPlayerField = document.createElement("div");
    ttsPlayerField.className = "fpp-field";
    ttsPlayerField.innerHTML = `<div class="fpp-label">Högtalare (media_player.*)</div>`;
    ttsPlayerField.appendChild(
      this._mkEntityPicker(this._data.tts.media_player, (val) => {
        this._data.tts = { ...this._data.tts, media_player: val };
        this._markDirty();
      }, null, ["media_player"])
    );
    this.querySelector("#fpp-tts-player-row").appendChild(ttsPlayerField);

    // Påminnelser (se reminders.py i integrationen)
    const remindersField = document.createElement("div");
    remindersField.className = "fpp-field";
    remindersField.innerHTML = `<div class="fpp-label">Minuter före händelsen (0 = av)</div>`;
    const remindersInput = document.createElement("input");
    remindersInput.type = "number";
    remindersInput.min = "0";
    remindersInput.step = "5";
    remindersInput.value = String((this._data.reminders && this._data.reminders.minutes_before) || 0);
    remindersInput.addEventListener("change", (ev) => {
      const minutes = Math.max(0, parseInt(ev.target.value, 10) || 0);
      this._data.reminders = { minutes_before: minutes };
      this._markDirty();
    });
    remindersField.appendChild(remindersInput);
    this.querySelector("#fpp-reminders-row").appendChild(remindersField);

    // Allmänna sensorer
    const generalListEl = this.querySelector("#fpp-general-list");
    this._data.general.forEach((g, idx) => generalListEl.appendChild(this._generalCard(g, idx)));
    generalListEl.appendChild(
      this._addBtn("+ Lägg till allmän sensor", () => {
        this._data.general = [...this._data.general, { entity: "", name: "", icon: "" }];
        this._markDirty();
        this._render();
      })
    );
  }
}

customElements.define("family-planner-panel", FamilyPlannerPanel);
