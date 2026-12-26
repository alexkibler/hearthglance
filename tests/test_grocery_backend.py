"""Run inside a Home Assistant Python environment with isolated storage."""
import tempfile
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from homeassistant.auth.permissions.const import POLICY_CONTROL, POLICY_READ
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import Unauthorized

from custom_components.hearthglance_recipes.grocery import ENTITY_ID, KEY, GroceryLabels, for_user


class GroceryBackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.hass = HomeAssistant(self.tmp.name)
        self.labels = GroceryLabels(self.hass)
        await self.labels.load()

    async def asyncTearDown(self):
        await self.hass.async_stop()
        self.tmp.cleanup()

    async def test_optional_labels_persist_by_item_id_and_are_pruned(self):
        live = {"one", "two"}
        await self.labels.set("one", "Test North", "Dairy", live)
        await self.labels.set("two", None, "Bread", live)
        restored = GroceryLabels(self.hass)
        await restored.load()
        self.assertEqual(restored.items, {"one": {"store": "Test North", "department": "Dairy"}, "two": {"department": "Bread"}})
        await restored.set("two", "", None, {"two"})
        self.assertEqual(restored.items, {})

    async def test_unknown_items_are_refused(self):
        with self.assertRaises(ValueError):
            await self.labels.set("gone", None, "Dairy", {"one"})
        self.assertEqual(self.labels.items, {})

    async def test_native_list_permissions_apply(self):
        self.hass.states.async_set(ENTITY_ID, "0")
        self.hass.data[KEY] = self.labels
        connection = SimpleNamespace(user=SimpleNamespace(permissions=SimpleNamespace(
            check_entity=lambda entity, policy: (entity, policy) == (ENTITY_ID, POLICY_READ)
        )))
        self.assertIs(for_user(self.hass, connection), self.labels)
        with self.assertRaises(Unauthorized):
            for_user(self.hass, connection, POLICY_CONTROL)


if __name__ == "__main__":
    unittest.main()
