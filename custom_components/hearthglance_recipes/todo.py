"""Writable store-filtered views of the native Shopping List."""
from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components.shopping_list.common import NoMatchingShoppingListItem
from homeassistant.components.todo import (
    DATA_COMPONENT, TodoItem, TodoItemStatus, TodoListEntity, TodoListEntityFeature,
)
from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError, Unauthorized
from homeassistant.helpers import entity_registry
from homeassistant.helpers.event import async_track_state_change_event

from .grocery import ENTITY_ID, KEY

from .const import STORES

ALDI_ROUTE = (
    "Chilled produce", "Ambient produce", "Bread & bakery", "Snacks",
    "Back-wall dairy", "ALDI Finds & baking", "Back-wall beef", "Pantry",
    "Household", "Beverages", "Right-side meat & refrigerated", "Frozen",
)
ALDI_RANK = {department: i for i, department in enumerate(ALDI_ROUTE)}


async def async_setup_entry(hass, entry, async_add_entities):
    """Register each store without creating separate item storage."""
    async_add_entities([StoreList(slug, *settings) for slug, settings in STORES.items()])


class StoreList(TodoListEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False
    _attr_icon = "mdi:cart-outline"
    _attr_supported_features = (
        TodoListEntityFeature.CREATE_TODO_ITEM
        | TodoListEntityFeature.UPDATE_TODO_ITEM
        | TodoListEntityFeature.DELETE_TODO_ITEM
    )

    def __init__(self, slug, name, label):
        self._attr_name = name
        self._attr_unique_id = f"grocery_store_{slug}"
        self._attr_suggested_object_id = slug
        self._label = label
        self._slug = slug
        self._master = None
        self._unsub_master = None

    @property
    def _labels(self):
        return self.hass.data[KEY]

    @property
    def available(self):
        return self._master is not None and self._master.available

    @callback
    def _publish(self, *_):
        self.async_write_ha_state()

    @callback
    def _bind_master(self, *_):
        master = self.hass.data[DATA_COMPONENT].get_entity(ENTITY_ID)
        if master is not self._master:
            if self._unsub_master:
                self._unsub_master()
            self._master = master
            self._unsub_master = master.async_subscribe_updates(self._publish) if master else None
        self._publish()

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self._labels.listeners.add(self._publish)
        self.async_on_remove(lambda: self._labels.listeners.discard(self._publish))
        self.async_on_remove(async_track_state_change_event(self.hass, ENTITY_ID, self._bind_master))
        self.async_on_remove(lambda: self._unsub_master and self._unsub_master())
        self._bind_master()

    def _matches(self, uid):
        label = self._labels.items.get(uid, {}).get("store")
        return isinstance(label, str) and label.casefold() == self._label.casefold()

    @property
    def todo_items(self):
        if not self.available:
            return None
        items = [item for item in self._master.todo_items or () if self._matches(item.uid)]
        if self._slug == "aldi":
            items.sort(key=lambda item: ALDI_RANK.get(
                self._labels.items[item.uid].get("department"), len(ALDI_RANK)
            ))
        return items

    async def _write_context(self):
        """Also enforce control of the backing entity on attributed calls."""
        context = self._context
        if context and context.user_id:
            user = await self.hass.auth.async_get_user(context.user_id)
            if not user or not user.permissions.check_entity(ENTITY_ID, POLICY_CONTROL):
                raise Unauthorized
        return context

    def _shopping_data(self):
        if not self.available:
            raise HomeAssistantError("The master shopping list is unavailable")
        registry = entity_registry.async_get(self.hass)
        master = registry.async_get(ENTITY_ID)
        entry = self.hass.config_entries.async_get_entry(master.config_entry_id) if master and master.config_entry_id else None
        if not entry or entry.domain != "shopping_list" or not hasattr(entry, "runtime_data"):
            raise HomeAssistantError("The master shopping list is not the native Shopping List")
        return entry.runtime_data

    async def async_create_todo_item(self, item: TodoItem):
        context = await self._write_context()
        data = self._shopping_data()
        created = await data.async_add(
            item.summary, complete=item.status == TodoItemStatus.COMPLETED, context=context
        )
        await self._labels.set(created["id"], self._label, None, {row["id"] for row in data.items})

    async def async_update_todo_item(self, item: TodoItem):
        context = await self._write_context()
        data = self._shopping_data()
        if not self._matches(item.uid):
            raise HomeAssistantError("This item is no longer assigned to this store")
        try:
            await data.async_update(item.uid, {
                "name": item.summary, "complete": item.status == TodoItemStatus.COMPLETED,
            }, context=context)
        except NoMatchingShoppingListItem as err:
            raise HomeAssistantError("This grocery item no longer exists") from err

    async def async_delete_todo_items(self, uids):
        context = await self._write_context()
        data = self._shopping_data()
        if not all(self._matches(uid) for uid in uids):
            raise HomeAssistantError("These items are no longer assigned to this store")
        try:
            await data.async_remove_items(set(uids), context=context)
        except NoMatchingShoppingListItem as err:
            raise HomeAssistantError("A grocery item no longer exists") from err

