# Data format

Hearthglance uses Home Assistant's authenticated frontend connection. Calendar and to-do subscriptions provide live updates; weather uses daily forecast subscriptions. The only timer updates the display clock and detects a local day change every 30 seconds. The optional native recipe library uses a companion integration and an authenticated WebSocket subscription; all other features work without it.

## Chores

A profile's Local To-do item uses normal `summary`, `uid`, `status`, and `due` fields. Its description stores:

```json
{"hearthglance":{"repeat":"daily","completed_on":"2026-10-20"}}
```

Repeat values are `none`, `daily`, `weekdays`, or `weekly`. Completion toggles stamp a device-local date (or null when reopened). The optional blueprint reads the repeat value and due date. Do not share a profile list with the recipe entity or another profile.

## Grocery departments and order

The Groceries screen keeps using the native `todo.shopping_list`. Two additions are optional.

Configure one store on that list, in the card YAML or the standalone app's `config.json`:

```yaml
lists:
  - name: Groceries
    entity: todo.shopping_list
    store: Neighborhood grocery
    departments: [Produce, Bread, Dairy, Pantry]
```

With the Hearthglance companion integration installed, **Edit item** then offers
optional **Store** and **Department** fields, and the list offers two views:

- **Manual** shows the list's own order. **Arrange** reorders it (drag, or the
  arrows) with Home Assistant's `todo/item/move`, so every device and HA's own
  to-do card see the same order.
- **By department** groups the unchecked items in the configured department
  order, with unassigned items last. It only changes the display.

The view choice is saved per device. Store and department are kept in private
Home Assistant storage keyed by item ID; titles, order and checkmarks stay in
the list itself. A department that is renamed or removed in the configuration
shows its items as unassigned until they are edited. Without the companion
integration the list has no departments, and Arrange still works.

## Dinners

Use a separate Local Calendar configured with `kind: meals`. An event's summary is the dinner name; its description stores:

```json
{"hearthglance":{"notes":"Serve with salad","recipe":"native-todo-uid-or-null"}}
```

Every event in this calendar is a dinner. There is no meal-type or slot field. Saving an older dinner discards its retired `slot` field while preserving notes, recipe links, and other metadata. The optional recipe UID links to an item in the configured recipe list. The existing `kind: meals`, card names, and routes remain supported configuration identifiers.

## Recipes

For `recipes: sensor.hearthglance_recipes`, the [native integration](recipes.md) owns versioned structured records in HA storage and separate private image assets. Its record schema retains Mela field names: `title`, `text`, `ingredients`, `instructions`, `yield`, `prepTime`, `cookTime`, `totalTime`, `notes`, `nutrition`, `link`, `categories`, `favorite`, `wantToCook`, and the original Apple-epoch `date`. Added fields include stable local `id`, `mela_id`, `created_at`, `updated_at`, `revision`, `images` and preserved original `mela` metadata (excluding base64 images). Dinner events link to the stable local ID. The count sensor exposes no recipe bodies or images.

For legacy `recipes: todo.recipes`, recipe titles are Local To-do item summaries. The description stores:

```json
{"ingredients":"Pasta\nTomatoes","instructions":"Cook and serve.","source":"https://example.org/recipe"}
```

## Calendar semantics

All-day start/end values use ISO dates and an exclusive end. The form presents the last included date and converts it on save. Timed events use ISO timestamps. Local date arithmetic preserves calendar dates across daylight saving changes.

Calendar CRUD controls honor entity supported-feature flags. Recurring series edits/deletion are delegated to HA's calendar UI. To-do saves use native `todo.add_item`, `todo.update_item`, and `todo.remove_item` services.

## Portability

Back up HA normally; it owns the calendar and list data. Exporting card YAML does not export entities or content. Migration is explicit: the optional recipe integration supports one-time Mela imports; other private prototypes are not migrated automatically. Existing calendar events and plain to-do items can be displayed, but repeat/meal metadata must use the documented format.
