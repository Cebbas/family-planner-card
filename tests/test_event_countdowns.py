"""Calendar events marked "Visa i nedräkningen" in the card's edit dialog."""
import asyncio
from datetime import timedelta

from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
import pytest

import custom_components.family_planner as fp
from custom_components.family_planner.const import (
    HIDDEN_EVENTS_STORAGE_KEY,
    HIDDEN_EVENTS_STORAGE_VERSION,
)


class _Connection:
    def __init__(self):
        self.result = None
        self.error = None

    def send_result(self, msg_id, data=None):
        self.result = data

    def send_error(self, msg_id, code, message):
        self.error = (code, message)


@pytest.fixture
def store(hass):
    s = Store(hass, HIDDEN_EVENTS_STORAGE_VERSION, HIDDEN_EVENTS_STORAGE_KEY)
    hass.data[fp.HIDDEN_EVENTS_DATA_KEY] = s
    hass.data[fp.HIDDEN_EVENTS_LOCK_KEY] = asyncio.Lock()
    return s


def _day(offset):
    return (dt_util.now().date() + timedelta(days=offset)).isoformat()


async def _set(hass, uid, enabled, summary="", start="", entity_id="calendar.fotboll"):
    conn = _Connection()
    await fp.ws_set_event_countdown.__wrapped__(
        hass,
        conn,
        {"id": 1, "entity_id": entity_id, "uid": uid, "enabled": enabled, "summary": summary, "start": start},
    )
    return conn


async def _get(hass):
    conn = _Connection()
    await fp.ws_get_event_countdowns.__wrapped__(hass, conn, {"id": 1})
    return conn.result["items"]


async def test_mark_update_and_unmark(hass, store):
    await _set(hass, "m1", True, "Arsenal - Manchester United", f"{_day(15)}T17:30:00")
    await _set(hass, "m2", True, "Cupfinal", _day(3))
    items = await _get(hass)
    assert [i["uid"] for i in items] == ["m2", "m1"]  # soonest first

    # Saving the event again refreshes the snapshot instead of duplicating it.
    await _set(hass, "m1", True, "Arsenal - Man Utd", f"{_day(16)}T18:00:00")
    items = await _get(hass)
    assert len(items) == 2
    assert items[1]["summary"] == "Arsenal - Man Utd"

    await _set(hass, "m2", False)
    assert [i["uid"] for i in await _get(hass)] == ["m1"]


async def test_past_events_are_dropped(hass, store):
    await store.async_save({"keys": [], "countdowns": {
        "calendar.fotboll|old": {"entity_id": "calendar.fotboll", "uid": "old", "summary": "Gammal", "start": _day(-2)},
    }})
    assert await _get(hass) == []
    await _set(hass, "new", True, "Ny", _day(1))
    data = await store.async_load()
    assert list(data["countdowns"]) == ["calendar.fotboll|new"]


async def test_today_still_counts(hass, store):
    await _set(hass, "t", True, "Idag", f"{_day(0)}T20:00:00")
    assert len(await _get(hass)) == 1


async def test_invalid_start_is_rejected(hass, store):
    conn = await _set(hass, "x", True, "Trasig", "inte-ett-datum")
    assert conn.error[0] == "invalid_start"
    assert await _get(hass) == []


async def test_hiding_and_countdowns_share_the_store_without_clobbering(hass, store):
    await _set(hass, "m1", True, "Match", _day(5))
    await fp.ws_set_event_hidden.__wrapped__(
        hass, _Connection(), {"id": 1, "entity_id": "calendar.fotboll", "uid": "other", "hidden": True}
    )
    data = await store.async_load()
    assert data["keys"] == ["calendar.fotboll|other"]
    assert len(await _get(hass)) == 1
