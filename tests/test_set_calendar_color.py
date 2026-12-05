"""family_planner.set_calendar_color - the public way for other integrations to set colors."""
import asyncio
import copy
from unittest.mock import MagicMock

from homeassistant.helpers.storage import Store
import pytest
import voluptuous as vol

import custom_components.family_planner as fp
from custom_components.family_planner.const import DOMAIN, STORAGE_KEY, STORAGE_VERSION

CONFIG = {
    "persons": [
        {"name": "Sebastian", "calendar_entity": "calendar.familj", "color": "#000000"},
        {"name": "Elise", "calendar_entity": "calendar.elise"},
    ],
    "calendars": [{"entity": "calendar.familj", "name": "Familj"}, {"entity": "calendar.dif"}],
    "away_calendars": [{"entity": "calendar.familj", "color": "#E74C3C"}],
}


@pytest.fixture
async def setup(hass):
    store = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    await store.async_save(copy.deepcopy(CONFIG))
    hass.data[DOMAIN] = store
    hass.data[fp.CONFIG_LOCK_KEY] = asyncio.Lock()
    reminders = MagicMock()
    hass.data[fp.REMINDERS_DATA_KEY] = reminders
    return store, reminders


async def test_sets_color_everywhere_the_calendar_is_used(hass, setup):
    store, reminders = setup
    changed = await fp.async_set_calendar_color(hass, {"calendar.familj"}, "#E74C3C")
    # away calendar already had the color (case-insensitively) - not counted
    assert changed == ["Sebastian", "Familj"]
    data = await store.async_load()
    assert data["persons"][0]["color"] == "#e74c3c"
    assert "color" not in data["persons"][1]
    assert data["calendars"][0]["color"] == "#e74c3c"
    assert "color" not in data["calendars"][1]
    reminders.mark_config_changed.assert_called_once()


async def test_no_change_writes_nothing(hass, setup):
    store, reminders = setup
    assert await fp.async_set_calendar_color(hass, {"calendar.okand"}, "#123456") == []
    assert await store.async_load() == CONFIG
    reminders.mark_config_changed.assert_not_called()


async def test_waits_for_a_panel_save_in_progress(hass, setup):
    """A save holding the lock must finish first - the color is applied on top, not lost."""
    store, _ = setup
    lock = hass.data[fp.CONFIG_LOCK_KEY]
    await lock.acquire()
    task = hass.async_create_task(fp.async_set_calendar_color(hass, {"calendar.elise"}, "#00ff00"))
    await asyncio.sleep(0)
    edited = copy.deepcopy(CONFIG)
    edited["persons"][1]["name"] = "Elise B"
    await store.async_save(edited)
    lock.release()
    assert await task == ["Elise B"]
    data = await store.async_load()
    assert data["persons"][1] == {"name": "Elise B", "calendar_entity": "calendar.elise", "color": "#00ff00"}


def test_schema_rejects_bad_color():
    with pytest.raises(vol.Invalid):
        fp.SET_CALENDAR_COLOR_SCHEMA({"entity_id": "calendar.x", "color": "red;x"})
    assert fp.SET_CALENDAR_COLOR_SCHEMA({"entity_id": "calendar.x", "color": "#AbCdEf"})["entity_id"] == ["calendar.x"]
