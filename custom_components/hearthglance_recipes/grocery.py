"""Optional store and department for native Shopping List items, keyed by item ID.

The list itself (titles, order, checkmarks) stays entirely with Home Assistant.
"""
from asyncio import Lock

import voluptuous as vol

from homeassistant.auth.permissions.const import POLICY_CONTROL, POLICY_READ
from homeassistant.components import websocket_api
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers.storage import Store

from .const import STORES

ENTITY_ID = "todo.shopping_list"
PREFIX = "hearthglance_recipes/grocery"
KEY = "hearthglance_recipes.grocery"
BASE = {vol.Required("entity_id"): ENTITY_ID}
LABEL = vol.Any(None, vol.All(str, vol.Length(max=80)))


class GroceryLabels:
    """Serialize edits and broadcast only after persisting the new snapshot."""

    def __init__(self, hass):
        self.storage = Store(hass, 1, KEY, private=True, atomic_writes=True)
        self.items = {}
        self.lock = Lock()
        self.listeners = set()

    async def load(self):
        data = await self.storage.async_load()
        if data:
            self.items = data.get("items", {})

    def snapshot(self):
        return {"items": self.items, "stores": [{"name": name, "label": label} for name, label in STORES.values()]}

    async def set(self, uid, store, department, live):
        async with self.lock:
            if uid not in live:
                raise ValueError("That shopping item no longer exists")
            # Entries for items since deleted from the list are dropped here.
            items = {key: value for key, value in self.items.items() if key in live and key != uid}
            entry = {key: value.strip() for key, value in (("store", store), ("department", department))
                     if value and value.strip()}
            if entry:
                items[uid] = entry
            await self.storage.async_save({"items": items})
            self.items = items
            for listener in tuple(self.listeners):
                listener()


def for_user(hass, connection, policy=POLICY_READ):
    if not connection.user.permissions.check_entity(ENTITY_ID, policy):
        raise Unauthorized
    if hass.states.get(ENTITY_ID) is None:
        raise HomeAssistantError("The native shopping list is unavailable")
    return hass.data[KEY]


def live_uids(hass):
    # ShoppingList's native to-do integration owns the UID namespace.
    from homeassistant.components.todo import DATA_COMPONENT
    component = hass.data.get(DATA_COMPONENT)
    entity = component.get_entity(ENTITY_ID) if component else None
    if entity is None or entity.todo_items is None:
        raise HomeAssistantError("The native shopping list is unavailable")
    return {item.uid for item in entity.todo_items}


@websocket_api.websocket_command({vol.Required("type"): f"{PREFIX}/get", **BASE})
@callback
def ws_get(hass, connection, msg):
    connection.send_result(msg["id"], for_user(hass, connection).snapshot())


@websocket_api.websocket_command({vol.Required("type"): f"{PREFIX}/subscribe", **BASE})
@callback
def ws_subscribe(hass, connection, msg):
    labels = for_user(hass, connection)

    @callback
    def update():
        if connection.user.permissions.check_entity(ENTITY_ID, POLICY_READ):
            connection.send_event(msg["id"], labels.snapshot())

    labels.listeners.add(update)
    connection.subscriptions[msg["id"]] = lambda: labels.listeners.discard(update)
    connection.send_result(msg["id"])
    update()


@websocket_api.websocket_command({
    vol.Required("type"): f"{PREFIX}/set", **BASE,
    vol.Required("uid"): vol.All(str, vol.Length(min=1, max=128)),
    vol.Required("store"): LABEL,
    vol.Required("department"): LABEL,
})
@websocket_api.async_response
async def ws_set(hass, connection, msg):
    labels = for_user(hass, connection, POLICY_CONTROL)
    try:
        await labels.set(msg["uid"], msg["store"], msg["department"], live_uids(hass))
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_item", str(err))
        return
    connection.send_result(msg["id"])


async def setup_grocery_labels(hass):
    labels = GroceryLabels(hass)
    await labels.load()
    hass.data[KEY] = labels
    for command in (ws_get, ws_subscribe, ws_set):
        websocket_api.async_register_command(hass, command)
