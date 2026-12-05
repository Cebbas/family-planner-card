"""The Family Planner integration.

Bundles and serves both Family Planner Card and its "Familjeplanering"
sidebar panel from this single integration, so installing it is the
only step needed:

- Serves the card + panel JS from its own www/ folder via two small
  no-cache views (see _NoCacheJsView) and registers the card as a
  Lovelace resource on first startup (see _async_ensure_lovelace_resource)
  - no manual Lovelace resource to add.
- Registers the sidebar panel itself, serving the panel JS the same
  way - no manual panel_custom: block in configuration.yaml.
- Stores the shared family configuration (persons, calendars, icon
  keywords) in Home Assistant's own storage, shared between everyone
  on this HA instance (not tied to a single browser/user the way the
  earlier frontend/user_data-based approach was), exposed over two
  small websocket commands the card and panel both call.
- Separately stores which individual calendar events are hidden from
  the week/month view (a local view preference, not calendar data -
  see ws_set_event_hidden), over its own pair of websocket commands.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from functools import partial
from datetime import date
from pathlib import Path

import voluptuous as vol
from aiohttp import web

from homeassistant.components import frontend, websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.components.panel_custom import async_register_panel
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .reminders import FamilyPlannerReminders
from .const import (
    CARD_FILENAME,
    DOMAIN,
    HIDDEN_EVENTS_STORAGE_KEY,
    HIDDEN_EVENTS_STORAGE_VERSION,
    PANEL_FILENAME,
    PANEL_ICON,
    PANEL_TITLE,
    PANEL_URL_PATH,
    STATIC_URL_BASE,
    STORAGE_KEY,
    STORAGE_VERSION,
)

_LOGGER = logging.getLogger(__name__)
WWW_PATH = Path(__file__).parent / "www"
HIDDEN_EVENTS_DATA_KEY = f"{DOMAIN}_hidden_events"
REMINDERS_DATA_KEY = f"{DOMAIN}_reminders"
# Ett lås per lagring: save_config och set_event_hidden läser, ändrar och
# skriver med en await emellan - två samtidiga anrop (två flikar, eller ett
# snabbt dubbelklick) kunde annars läsa samma utgångsläge och den sista
# skrivningen tyst kasta bort den första.
CONFIG_LOCK_KEY = f"{DOMAIN}_config_lock"
HIDDEN_EVENTS_LOCK_KEY = f"{DOMAIN}_hidden_events_lock"


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Family Planner from a config entry."""
    hass.data[DOMAIN] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    hass.data[HIDDEN_EVENTS_DATA_KEY] = Store(
        hass, HIDDEN_EVENTS_STORAGE_VERSION, HIDDEN_EVENTS_STORAGE_KEY
    )

    hass.data[CONFIG_LOCK_KEY] = asyncio.Lock()
    hass.data[HIDDEN_EVENTS_LOCK_KEY] = asyncio.Lock()

    # Påminnelser före kalenderhändelser - se reminders.py.
    reminders = FamilyPlannerReminders(
        hass,
        hass.data[DOMAIN].async_load,
        hass.data[HIDDEN_EVENTS_DATA_KEY].async_load,
    )
    await reminders.async_start()
    hass.data[REMINDERS_DATA_KEY] = reminders
    entry.async_on_unload(reminders.async_stop)

    # Egna vyer istället för register_static_path/StaticPathConfig - ger
    # kontroll över svarshuvudena så vi kan slå av caching helt (se
    # _NoCacheJsView) istället för HA:s binära val mellan "cacha för
    # evigt" och "inga extra huvuden alls". URL:en är medvetet stabil
    # (se kommentaren vid add_extra_js_url nedan för varför) - det är
    # det här huvudet, inte URL:en, som garanterar färskt innehåll.
    hass.http.register_view(
        _NoCacheJsView(f"{STATIC_URL_BASE}/{CARD_FILENAME}", WWW_PATH / CARD_FILENAME)
    )
    hass.http.register_view(
        _NoCacheJsView(f"{STATIC_URL_BASE}/{PANEL_FILENAME}", WWW_PATH / PANEL_FILENAME)
    )

    websocket_api.async_register_command(hass, ws_get_config)
    websocket_api.async_register_command(hass, ws_save_config)
    websocket_api.async_register_command(hass, ws_get_hidden_events)
    websocket_api.async_register_command(hass, ws_set_event_hidden)
    websocket_api.async_register_command(hass, ws_get_event_countdowns)
    websocket_api.async_register_command(hass, ws_set_event_countdown)

    # Publik väg för andra integrationer (t.ex. Cal Combiners färgval) att
    # ändra konfigurationen - går via samma lås och påminnelse-uppdatering
    # som sidopanelens save_config, istället för att skriva lagringen direkt.
    hass.services.async_register(
        DOMAIN,
        SERVICE_SET_CALENDAR_COLOR,
        partial(_async_handle_set_calendar_color, hass),
        schema=SET_CALENDAR_COLOR_SCHEMA,
        supports_response=SupportsResponse.OPTIONAL,
    )

    # VIKTIGT: URL:en måste vara stabil (ingen ?v=<version>-parameter
    # eller liknande) - _async_ensure_lovelace_resource lägger bara till
    # posten en gång (idempotent på url:en) och skulle annars lägga till
    # ännu en resurs-post vid varje release. Färskhet löses istället helt
    # av _NoCacheJsView:s explicita Cache-Control-huvud - samma URL, men
    # aldrig en cachad kopia.
    #
    # Registreras som en riktig Lovelace-resurs istället för det tidigare
    # frontend.add_extra_js_url() - den senare laddar skriptet på VARJE
    # sida samtidigt som HA:s egen app.js håller på att byta ut
    # window.customElements mot sin scopade shim under bootstrap. Vinner
    # skriptets customElements.define() den kapplöpningen fel går HELA
    # gränssnittet sönder (en ohanterad "already been used"-DOMException),
    # inte bara det här kortet - exakt den bugg som låg bakom höstens
    # totala utelåsning (hittad via RoomFlow, se dess CHANGELOG) och som
    # bekräftades separat här: samma "Konfigurationsfel" på just det här
    # kortet, trots att resten av gränssnittet fungerade. Se även
    # https://github.com/aex351/home-assistant-neerslag-card/issues/58.
    # En riktig Lovelace-resurs laddas istället via Lovelace:s egen,
    # sekventiella resurs-inläsning, som körs efter att bootstrappen
    # redan är klar.
    await _async_ensure_lovelace_resource(hass, f"{STATIC_URL_BASE}/{CARD_FILENAME}")

    await async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name="family-planner-panel",
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=f"{STATIC_URL_BASE}/{PANEL_FILENAME}",
        embed_iframe=False,
        trust_external=True,
        require_admin=False,
    )

    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a Family Planner config entry."""
    hass.data.pop(DOMAIN, None)
    hass.data.pop(HIDDEN_EVENTS_DATA_KEY, None)
    hass.data.pop(REMINDERS_DATA_KEY, None)
    hass.data.pop(CONFIG_LOCK_KEY, None)
    hass.data.pop(HIDDEN_EVENTS_LOCK_KEY, None)
    hass.services.async_remove(DOMAIN, SERVICE_SET_CALENDAR_COLOR)
    frontend.async_remove_panel(hass, PANEL_URL_PATH)
    await _async_remove_lovelace_resource(hass, f"{STATIC_URL_BASE}/{CARD_FILENAME}")
    return True


_LOVELACE_RESOURCES_STORAGE_KEY = "lovelace_resources"
_LOVELACE_RESOURCES_STORAGE_VERSION = 1


def _lovelace_resources(hass: HomeAssistant):
    """Lovelace egen resurssamling, eller None om den inte går att nå.

    `hass.data["lovelace"]` är ett LovelaceData-objekt med `.resources` i
    nyare HA (äldre versioner hade en dict) - båda hanteras. I storage-läge
    (det vanliga) är det en ResourceStorageCollection med create/delete; i
    YAML-läge en skrivskyddad ResourceYAMLCollection.
    """
    data = hass.data.get("lovelace")
    if data is None:
        return None
    if isinstance(data, dict):
        return data.get("resources")
    return getattr(data, "resources", None)


async def _async_ensure_lovelace_resource(hass: HomeAssistant, url: str) -> None:
    """Register url as a Lovelace module resource, if not already present.

    Går via Lovelace egen resurssamling (samma väg som Inställningar →
    Instrumentpaneler → Resurser), så posten syns direkt utan omstart och
    kan inte skrivas över av att Lovelace sparar sin egen kopia i minnet -
    tidigare skrevs lagringsfilen direkt, vilket kunde krocka med just det.
    Idempotent på url, så detta är säkert att köra vid varje HA-start.

    Reserv om samlingen inte går att nå (bör inte hända, lovelace är ett
    beroende i manifest.json): skriv lagringsfilen direkt som förut. I
    YAML-läge går resurser inte att lägga till programmatiskt - då loggas
    en uppmaning att lägga till den för hand.
    """
    resources = _lovelace_resources(hass)
    if resources is not None:
        if not getattr(resources, "loaded", True):
            await resources.async_load()
            resources.loaded = True
        if any(item.get("url") == url for item in resources.async_items() or []):
            return
        if hasattr(resources, "async_create_item"):
            await resources.async_create_item({"res_type": "module", "url": url})
        else:
            _LOGGER.warning(
                "Lovelace körs i YAML-läge - lägg till resursen %s (type: module) "
                "under lovelace: resources: i configuration.yaml för att kortet ska laddas",
                url,
            )
        return

    store: Store = Store(
        hass, _LOVELACE_RESOURCES_STORAGE_VERSION, _LOVELACE_RESOURCES_STORAGE_KEY
    )
    data = await store.async_load() or {"items": []}
    items = data.setdefault("items", [])
    if any(item.get("url") == url for item in items):
        return
    items.append({"id": uuid.uuid4().hex, "type": "module", "url": url})
    await store.async_save(data)


async def _async_remove_lovelace_resource(hass: HomeAssistant, url: str) -> None:
    """Undo _async_ensure_lovelace_resource."""
    resources = _lovelace_resources(hass)
    if resources is not None:
        if not hasattr(resources, "async_delete_item"):
            return  # YAML-läge - inget vi lagt till
        if not getattr(resources, "loaded", True):
            await resources.async_load()
            resources.loaded = True
        for item in list(resources.async_items() or []):
            if item.get("url") == url:
                await resources.async_delete_item(item["id"])
        return

    store: Store = Store(
        hass, _LOVELACE_RESOURCES_STORAGE_VERSION, _LOVELACE_RESOURCES_STORAGE_KEY
    )
    data = await store.async_load()
    if not data:
        return
    items = data.get("items", [])
    remaining = [item for item in items if item.get("url") != url]
    if len(remaining) != len(items):
        data["items"] = remaining
        await store.async_save(data)


class _NoCacheJsView(HomeAssistantView):
    """Serves a single JS file from www/ with caching forced off.

    register_static_path/StaticPathConfig only offers a binary choice -
    long-term "immutable" caching, or no explicit Cache-Control header at
    all (our previous setup, which left it up to whatever HTTP client was
    asking - the Android Companion App's webview has been seen holding on
    to an old response regardless). The URL itself is deliberately stable
    across releases (see _async_ensure_lovelace_resource in
    async_setup_entry); this header is what actually guarantees a fresh
    fetch every time.
    """

    requires_auth = False

    def __init__(self, url: str, file_path: Path) -> None:
        self.url = url
        self.name = f"family_planner:static:{file_path.name}"
        self._file_path = file_path

    async def get(self, request: web.Request) -> web.Response:
        hass: HomeAssistant = request.app["hass"]
        try:
            content = await hass.async_add_executor_job(self._file_path.read_bytes)
        except OSError:
            return web.Response(status=404)
        return web.Response(
            body=content,
            content_type="application/javascript",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )


def _get_store(hass: HomeAssistant) -> Store:
    """Return the config store (single_config_entry_only guarantees exactly one)."""
    return hass.data[DOMAIN]


SERVICE_SET_CALENDAR_COLOR = "set_calendar_color"
_COLOR_RE = r"^#[0-9a-fA-F]{6}$"
SET_CALENDAR_COLOR_SCHEMA = vol.Schema(
    {
        vol.Required("entity_id"): vol.All(cv.ensure_list, [cv.entity_id]),
        vol.Required("color"): vol.All(str, vol.Match(_COLOR_RE)),
    }
)


async def async_set_calendar_color(hass: HomeAssistant, entity_ids: set[str], color: str) -> list[str]:
    """Set the color on every person/calendar/away calendar using one of `entity_ids`.

    Returns the names of the entries that changed. Runs under the same lock
    as save_config and tells the reminders the config changed, so a panel
    save at the same moment can't silently overwrite it (or vice versa).
    """
    color = color.lower()
    changed: list[str] = []
    async with hass.data[CONFIG_LOCK_KEY]:
        config = await _get_store(hass).async_load() or {}
        for section, key in (("persons", "calendar_entity"), ("calendars", "entity"), ("away_calendars", "entity")):
            items = config.get(section)
            if not isinstance(items, list):
                continue
            for idx, item in enumerate(items):
                if (
                    isinstance(item, dict)
                    and item.get(key) in entity_ids
                    and (item.get("color") or "").lower() != color
                ):
                    items[idx] = {**item, "color": color}
                    changed.append(str(item.get("name") or item.get(key)))
        if changed:
            await _get_store(hass).async_save(config)
    if changed:
        reminders = hass.data.get(REMINDERS_DATA_KEY)
        if reminders is not None:
            reminders.mark_config_changed()
    return changed


async def _async_handle_set_calendar_color(hass: HomeAssistant, call: ServiceCall) -> ServiceResponse:
    changed = await async_set_calendar_color(hass, set(call.data["entity_id"]), call.data["color"])
    return {"changed": changed}


def _get_hidden_events_store(hass: HomeAssistant) -> Store:
    """Return the "hidden in week/month view" store."""
    return hass.data[HIDDEN_EVENTS_DATA_KEY]


@websocket_api.websocket_command({vol.Required("type"): "family_planner/get_config"})
@websocket_api.async_response
async def ws_get_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Return the saved family planner config (persons/calendars/icon_keywords)."""
    data = await _get_store(hass).async_load()
    connection.send_result(msg["id"], {"value": data or {}})


def _person_key(person: dict) -> str:
    """Same identity used client-side, see personMatchKey() in the card/panel."""
    return str(person.get("name") or person.get("person_entity") or "")


def _current_person(config: dict, user_id: str | None) -> dict | None:
    if not user_id:
        return None
    for person in config.get("persons") or []:
        if isinstance(person, dict) and person.get("ha_user_id") == user_id:
            return person
    return None


def _is_adult(config: dict, user_id: str | None) -> bool:
    """Mirror _isAdultUser() in the card/panel: unknown login or no role -> adult.

    Keeps existing profiles from suddenly becoming locked out the moment
    this check ships - only someone explicitly marked role: "child" in the
    panel is restricted.
    """
    person = _current_person(config, user_id)
    return person is None or person.get("role") != "child"


def _blocked_person_changes(old_data: dict, new_data: dict, user_id: str) -> bool:
    """True if new_data changes anything outside the calling child's own entry.

    save_config overwrites the whole shared document in one call (persons,
    calendars, countdowns, weather, ...) - everything except "persons" is
    therefore always "someone else's" for a child, and within "persons" a
    child may only touch their own entry (and not its "role" field, so they
    can't promote themselves to adult - same restriction the panel already
    enforces client-side by disabling that field).
    """
    old_rest = {k: v for k, v in old_data.items() if k != "persons"}
    new_rest = {k: v for k, v in new_data.items() if k != "persons"}
    if old_rest != new_rest:
        return True

    old_persons = old_data.get("persons") or []
    new_persons = new_data.get("persons") or []
    if len(old_persons) != len(new_persons):
        return True

    old_by_key = {_person_key(p): p for p in old_persons if isinstance(p, dict)}
    for new_person in new_persons:
        if not isinstance(new_person, dict):
            return True
        old_person = old_by_key.get(_person_key(new_person))
        if old_person is None:
            return True
        if old_person.get("ha_user_id") == user_id:
            if new_person.get("role") != old_person.get("role"):
                return True
            continue
        if new_person != old_person:
            return True
    return False


@websocket_api.websocket_command(
    {
        vol.Required("type"): "family_planner/save_config",
        vol.Required("value"): dict,
    }
)
@websocket_api.async_response
async def ws_save_config(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Save the family planner config.

    A child (role: "child" on the person whose ha_user_id matches the
    caller) may only save a payload that leaves every other person's entry,
    and everything outside "persons", unchanged - see
    _blocked_person_changes(). Without this, save_config's "overwrite the
    whole shared document" design would let a child rewrite a sibling's
    calendar/profile/role through the very same call they use to edit their
    own. Adults, and anyone without a matched login (e.g. a shared kiosk
    session), save as before with no restriction - see _is_adult().
    """
    new_data = msg["value"]
    user_id = connection.user.id if connection.user else None

    async with hass.data[CONFIG_LOCK_KEY]:
        old_data = await _get_store(hass).async_load() or {}
        if not _is_adult(old_data, user_id) and _blocked_person_changes(old_data, new_data, user_id):
            connection.send_error(
                msg["id"],
                "unauthorized",
                "Bara vuxna kan ändra andra familjemedlemmars uppgifter.",
            )
            return
        await _get_store(hass).async_save(new_data)
    reminders = hass.data.get(REMINDERS_DATA_KEY)
    if reminders is not None:
        reminders.mark_config_changed()
    connection.send_result(msg["id"])


@websocket_api.websocket_command({vol.Required("type"): "family_planner/get_hidden_events"})
@websocket_api.async_response
async def ws_get_hidden_events(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Return the keys ("entity_id|uid") of events hidden from week/month view.

    A local view preference, not calendar data - kept out of the calendar
    event itself (unlike location/description/image) specifically so
    hiding an event never requires the underlying calendar to be
    writable. See ws_set_event_hidden.
    """
    data = await _get_hidden_events_store(hass).async_load()
    connection.send_result(msg["id"], {"keys": (data or {}).get("keys", [])})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "family_planner/set_event_hidden",
        vol.Required("entity_id"): str,
        vol.Required("uid"): str,
        vol.Required("hidden"): bool,
    }
)
@websocket_api.async_response
async def ws_set_event_hidden(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Mark (or unmark) a single event as hidden from week/month view."""
    store = _get_hidden_events_store(hass)
    key = f"{msg['entity_id']}|{msg['uid']}"
    async with hass.data[HIDDEN_EVENTS_LOCK_KEY]:
        data = dict(await store.async_load() or {})
        keys = set(data.get("keys", []))
        if msg["hidden"]:
            keys.add(key)
        else:
            keys.discard(key)
        # Samma lagring håller även händelse-nedräkningarna (se
        # ws_set_event_countdown) - behåll dem, skriv bara om "keys".
        data["keys"] = sorted(keys)
        await store.async_save(data)
    connection.send_result(msg["id"], {"keys": sorted(keys)})


def _countdown_is_past(start: str, today: date) -> bool:
    """True when an event countdown's start date is before today (or unreadable)."""
    try:
        return date.fromisoformat(str(start)[:10]) < today
    except ValueError:
        return True


@websocket_api.websocket_command({vol.Required("type"): "family_planner/get_event_countdowns"})
@websocket_api.async_response
async def ws_get_event_countdowns(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Return calendar events marked "Visa i nedräkningen" in the edit dialog.

    Each item is a snapshot (entity_id, uid, summary, start) taken when the
    event was marked or last saved from the card, so the countdown works
    for events months ahead without fetching that far in every calendar.
    Kept in the same store and behind the same lock as hidden events - also
    a per-event view preference that must work on read-only calendars.
    """
    data = await _get_hidden_events_store(hass).async_load()
    today = dt_util.now().date()
    items = [
        item
        for item in ((data or {}).get("countdowns") or {}).values()
        if not _countdown_is_past(item.get("start", ""), today)
    ]
    connection.send_result(msg["id"], {"items": sorted(items, key=lambda i: str(i.get("start")))})


@websocket_api.websocket_command(
    {
        vol.Required("type"): "family_planner/set_event_countdown",
        vol.Required("entity_id"): str,
        vol.Required("uid"): str,
        vol.Required("enabled"): bool,
        vol.Optional("summary", default=""): vol.All(str, vol.Length(max=200)),
        vol.Optional("start", default=""): vol.All(str, vol.Length(max=40)),
    }
)
@websocket_api.async_response
async def ws_set_event_countdown(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict
) -> None:
    """Add/update (enabled) or remove a single event from the countdown row."""
    key = f"{msg['entity_id']}|{msg['uid']}"
    if msg["enabled"]:
        try:
            date.fromisoformat(msg["start"][:10])
        except ValueError:
            connection.send_error(msg["id"], "invalid_start", "start måste vara ett ISO-datum")
            return
    store = _get_hidden_events_store(hass)
    today = dt_util.now().date()
    async with hass.data[HIDDEN_EVENTS_LOCK_KEY]:
        data = dict(await store.async_load() or {})
        countdowns = {
            k: v
            for k, v in (data.get("countdowns") or {}).items()
            if not _countdown_is_past(v.get("start", ""), today)
        }
        if msg["enabled"]:
            countdowns[key] = {
                "entity_id": msg["entity_id"],
                "uid": msg["uid"],
                "summary": msg["summary"],
                "start": msg["start"],
            }
        else:
            countdowns.pop(key, None)
        data["countdowns"] = countdowns
        data.setdefault("keys", [])
        await store.async_save(data)
    connection.send_result(
        msg["id"], {"items": sorted(countdowns.values(), key=lambda i: str(i.get("start")))}
    )
