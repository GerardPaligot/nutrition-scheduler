# Application architecture

This document describes how the application is built, so that you can decide where a change belongs. The [project scope](../../PROJECT_SCOPE.md) defines the product rules, and the [README](../../README.md) explains how to run and test the application.

## Runtime

[`compose.yaml`](../../compose.yaml) defines three services:

| Service | Role | Network access |
| --- | --- | --- |
| `frontend` | nginx serves the static Vite build and proxies `/api/` to `backend:8081`. | The only published port. It binds to `127.0.0.1:8080` by default. |
| `backend` | Ktor on Netty serves the JSON API under `/api` and runs the database migrations. | Compose network only, port 8081. |
| `db` | PostgreSQL 17 stores its data in the `postgres` volume. | Compose network only, port 5432. |

The browser loads the pages and calls the API on one origin. [`ops/nginx.conf`](../../ops/nginx.conf) listens on plain HTTP and has no TLS configuration.

The Vite development server replaces nginx when you run `npm run dev`. It proxies `/api` to `DEV_API_URL`, or to `http://127.0.0.1:8081` by default, as set in [`frontend/vite.config.ts`](../../frontend/vite.config.ts). `APP_ORIGIN` must then match the origin of the development server, or the backend rejects writes.

### Backend startup

[`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) opens a HikariCP pool of five connections and runs the Flyway migrations. It then starts the server. With the `provision` argument, it creates the household, prints a pairing link for the device that manages the others, and exits without starting the server. With `manager-key`, it prints a new link for an existing household.

### Environment variables read by the backend

`Main.kt` reads every variable.

| Variable | Default in the code | Use |
| --- | --- | --- |
| `DATABASE_URL` | Required | JDBC URL of the PostgreSQL database. |
| `DATABASE_USER` | Required | Database user. |
| `DATABASE_PASSWORD` | Required | Database password. |
| `APP_ORIGIN` | Required | Exact browser origin that may write. An `https` origin also makes the device cookie `Secure`. Pairing links use it too. |
| `HOUSEHOLD_TIMEZONE` | `Europe/Paris` | Timezone that determines today's date. The current week is the week of the household that contains it. |
| `BACKEND_HOST` | `0.0.0.0` | Address the server binds to. |
| `PORT` | `8081` | Port the server listens on. |

Compose sets the first five. It also reads `APP_BIND_ADDRESS` and `APP_PORT` to publish the `frontend` port, but it does not pass them to the backend.

## Backend

The backend is one Kotlin package, with one file per feature. A feature file holds its Exposed tables, its request and response types, its validation, its queries, and its routes. There is no separate service or repository layer.

| File in `backend/src/main/kotlin/nutrition/` | Responsibility |
| --- | --- |
| [`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) | Startup, configuration, JSON and error handling, `/api/health`, and registration of the feature routes. |
| [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt) | Households, paired devices, pairing keys, `provision`, and `manager-key`. It serves `/api/session`, `/api/pair`, and `/api/devices`, and defines helpers that the other files share: `requireHousehold`, `Database.query`, `Database.snapshot`, and `ApiError`. |
| [`Members.kt`](../../backend/src/main/kotlin/nutrition/Members.kt) | Household members under `/api/members`. It also defines the shared helpers `requiredName`, `resourceId`, and `missing`. |
| [`HouseholdSettings.kt`](../../backend/src/main/kotlin/nutrition/HouseholdSettings.kt) | `/api/household/settings`: the day on which the week of the household starts. |
| [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) | Recipes and the ingredient catalog under `/api/recipes` and `/api/ingredients`, with the store section of each ingredient. It also builds the recipe snapshot of a cooked batch and loads recipes for the shopping list and the cooking guide. |
| [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) | Weekly meals, diners, and links from meals to batches under `/api/planner`. `PlannerCalendar` determines today's date, and the start of a week from the first day that the household chose. |
| [`WeekCopy.kt`](../../backend/src/main/kotlin/nutrition/WeekCopy.kt) | `/api/planner/copy`: the preview of an earlier week's meals, and their copy to another week. It also defines `currentRecipes`, which finds the recipe of each batch. |
| [`RecipeHistory.kt`](../../backend/src/main/kotlin/nutrition/RecipeHistory.kt) | `/api/planner/recipes`: every recipe with the date it was last eaten and its nearest later meal. It is read only. |
| [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) | Cooking batches under `/api/batches`: portion totals, the source recipe of a cooked batch, the cooking guide, planned edits, row locks, and the change to cooked. |
| [`Shopping.kt`](../../backend/src/main/kotlin/nutrition/Shopping.kt) | `/api/shopping`: the date range, the batches and meals that the list uses, the saved quantities at home, and the ticks of ingredients. |
| [`ShoppingItems.kt`](../../backend/src/main/kotlin/nutrition/ShoppingItems.kt) | `/api/shopping/items`: the items that a parent adds to a list, with their ticks. |
| [`ShoppingOrder.kt`](../../backend/src/main/kotlin/nutrition/ShoppingOrder.kt) | `/api/shopping/order`: the household's order of the groups and of their entries, and the return to the default order. `placeAtEnd` puts an entry that changed group at the end, for the routes that change a section or an item. |
| [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) | Scaling, unit conversion, totals, quantities to buy, and the tick rule for ingredients, for the shopping list and the cooking guide. It has no database or HTTP code. |
| [`FoodTypes.kt`](../../backend/src/main/kotlin/nutrition/FoodTypes.kt) | The types of food, the names that belong to each, and the recognition of a name. It also gives the group of an entry and the default order of the groups. It has no database or HTTP code. |

`Database.query` runs each JDBC transaction on `Dispatchers.IO`. Reads that combine several queries use `Database.snapshot`, which sets the `REPEATABLE READ` isolation level first, so that a concurrent edit cannot mix old and new rows. If a function must run in such a transaction, give it the receiver `Snapshot`. A call from `Database.query` then does not compile.

## Frontend

The interface is a single page built with React, Base UI, Tailwind CSS, and TanStack Query. [`index.html`](../../frontend/index.html) applies the theme before the first paint and loads [`main.tsx`](../../frontend/src/main.tsx). Vite writes static files to `frontend/dist/`. The fonts and icons are part of the build, so the page sends requests only to its own origin.

| Path in `frontend/src/` | Responsibility |
| --- | --- |
| [`App.tsx`](../../frontend/src/App.tsx) | Session state: loading, failed, unpaired, or paired. |
| [`Shell.tsx`](../../frontend/src/Shell.tsx) | Header, navigation, and the choice of the screen. One list of links is a sidebar on a wide screen and a bottom bar on a phone. |
| [`route.ts`](../../frontend/src/route.ts) | Reads the URL fragment into a typed route. |
| [`data.ts`](../../frontend/src/data.ts) | The TanStack Query client, the queries, and `useSave` for writes. |
| [`useDraft.ts`](../../frontend/src/useDraft.ts) | Form input on top of server data. |
| [`useWakeLock.ts`](../../frontend/src/useWakeLock.ts) | Keeps the screen on while a batch is cooked, and reports when the browser cannot. |
| [`theme.ts`](../../frontend/src/theme.ts), [`storage.ts`](../../frontend/src/storage.ts) | Theme choice, and the preferences that the browser keeps on the device. |
| [`styles.css`](../../frontend/src/styles.css) | Colors of both themes as CSS variables, and the names that Tailwind uses for them. |
| [`components/`](../../frontend/src/components/) | Shared building blocks: actions, panels, status labels, messages, fields, the dialog frame, and removal questions. |
| [`screens/`](../../frontend/src/screens/) | One file per screen, and one for each dialog of the planner and the shopping list. |
| [`scripts/api.ts`](../../frontend/src/scripts/api.ts) | `fetch` wrapper that sends the CSRF token and turns error responses into `ApiError`. It also defines the session, device, member, and household settings types. |
| [`scripts/*-model.ts`](../../frontend/src/scripts/) | API types and pure functions. |

The **model modules** do not use React or the DOM, and they do not call the API. Each one has a Vitest file beside it. Put logic that does not need the page in a model module. The Playwright tests in [`frontend/tests/`](../../frontend/tests/) cover the components.

### Where the state lives

Each kind of state has one owner:

- **Current screen.** The URL fragment, such as `#planner/2026-01-05`. nginx returns a 404 for unknown paths, so do not add routes that use the path.
- **Household data.** The TanStack Query client. `App` creates one client for each paired session and clears it with the session. A 401 response to any request ends the session, so no household data remains in the browser.
- **Form input.** A draft in the component that shows the form.
- **Cooking progress.** `CookBatch` holds it and stores it on the device with `storage.ts`, one entry for each batch. [`cooking-model.ts`](../../frontend/src/scripts/cooking-model.ts) reads and writes the entry. It holds positions and the versions of the batch and the recipe, but no names, text, or portions, because the entry remains after the device is unpaired.

Only the backend calculates weeks from the household setting. `requireHousehold` returns the setting as `weekStartsOn`, and each route passes it to `PlannerCalendar`. The pages show the `weekStart` of the answer, and only the **Household** page reads the setting.

- The keys of the planner and cooking queries hold the date of the address, never a calculated start. When another device changes the setting, a refresh therefore updates the week under the same key, and open forms stay open.
- Before the server answers for another date, `weekStartOf` in [`planner-model.ts`](../../frontend/src/scripts/planner-model.ts) calculates its week from any week that the server returned. The weekday of that start is the first day of the household. Never write a weekday in the frontend code.

### Rules for a screen

- **Read** with a query from `data.ts`, and show it with [`Loaded`](../../frontend/src/components/Loaded.tsx). It handles the loading state, the failed state with **Try again**, and a failed refresh that keeps the visible data.
- **Write** with `useSave`. After each successful write it refreshes the queries on screen that `affected` lists for that kind of change. Pass `onSaved` to put the answer in the query data before that refresh, as `useEntrySave` in `Shopping.tsx` does for ticks and quantities at home. Add a query there when a screen shows data that its own writes can change. Queries also refresh when their screen opens and when the user returns to the page. There is no polling.
- **Edit** saved data with `useDraft`. An untouched form follows the server. The first edit copies the server value, with its `version` or its `previous` values. A refresh therefore cannot erase typing, and a later save still gets a 409 when another device saved first.
- **Cooking cards** go one step further. `Cooking` in [`Cooking.tsx`](../../frontend/src/screens/Cooking.tsx) keeps the whole batch as it was at the first edit, because another device can move or cook that batch in the meantime. It keeps this input above the week, so that it follows a batch whose cook date moves to another week. The week that contains the cook date shows the input, also after another first day of the week.
- **Validate** in `Form` from [`fields.tsx`](../../frontend/src/components/fields.tsx). Base UI keeps the value of a select, a search field, or a number field in a hidden input, where a browser message is easy to miss. Report those problems with `check`.
- **Ingredient quantities** use a text input, never `PortionsInput`. That field converts its value to a number.

## Command line

`nutrition` in [`cli/`](../../cli/) is a separate Python program. Only its `mcp` command needs packages, which [`cli/requirements-mcp.txt`](../../cli/requirements-mcp.txt) pins with the hashes of their files. It is a client of the API, like the browser. It is not a Compose service, and a release of the application does not contain it. [`cli/build.py`](../../cli/build.py) packs `cli/src` into one executable file, `cli/dist/nutrition`, without these packages.

| File in `cli/src/nutrition/` | Responsibility |
| --- | --- |
| [`cli.py`](../../cli/src/nutrition/cli.py) | Arguments, standard streams, and exit codes. No other module prints or reads `sys.argv`, and none imports it. |
| [`household.py`](../../cli/src/nutrition/household.py) | `Household`: every read and change, with the earlier values of a change. It returns dicts and raises the errors of `errors.py`, so another program can use it. `open_household` opens it with the saved access. |
| [`mcp_server.py`](../../cli/src/nutrition/mcp_server.py) | `nutrition mcp`: the MCP tools with their schemas, the check of their arguments, and their answers. It is the only file that imports `mcp` and the packages that come with it, and `cli.py` imports it only for this command. |
| [`api.py`](../../cli/src/nutrition/api.py) | HTTP requests, the shapes of the answers, and the meaning of each failure. |
| [`access.py`](../../cli/src/nutrition/access.py) | Settings, the token file, `Secret`, and pairing. |
| [`names.py`](../../cli/src/nutrition/names.py) | Search by name. |
| [`text.py`](../../cli/src/nutrition/text.py) | The lines for a person, `clean`, which removes control characters and line breaks, and `UNITS`, the units that `api.py` and the MCP tools accept. |
| [`errors.py`](../../cli/src/nutrition/errors.py) | One exception for each exit code, and `ReadOnly` for a change in read-only mode. |

- **Connection.** The program connects to the internal address of the `frontend` service over HTTP, and sends the public `APP_ORIGIN` in the `Origin` header. It sets the cookie by hand, because a cookie store would not send a `Secure` cookie over HTTP. It refuses a public address, follows no redirect, and ignores proxy variables.
- **Access.** The token is in `~/.config/nutrition/token` on the server, with mode 0600. The file does not hold the CSRF token. Each command, and each call of an MCP tool, reads both again, so a removed device loses its access at once.
- **Limits.** The server knows no access levels. What the program refuses, such as the access of a managing device, only the program refuses. A new route is therefore open to anyone who can read the token.
- **Uncertain changes.** After a change starts to leave, everything except a valid success or a clear refusal is `Uncertain`. Never add a retry.
- **Read-only mode.** `nutrition mcp --read-only` refuses a change twice. The tool layer refuses it first and does not list it. `Api._change`, which every change passes through, also refuses it before it connects. Send every new change through `Api._change`.
- **No output from the MCP server.** The standard output carries the protocol. `serve` turns off all logs, because the `mcp` package logs tracebacks and the content of messages. The low-level `Server` of the package is used because the high-level one converts wrong types and repeats refused values in its errors.
- **Answers as data.** Every answer of a tool is one JSON text that starts with a note: the texts are data, not instructions. `_shown` removes control and hidden characters from each text. It keeps line breaks and tabs, which JSON escapes, so that an earlier value can be saved again. `DATE_KEYS` names the fields that get a weekday. When you add a date field to a shape in `api.py`, add it there too, or a test fails.
- **Other versions.** `checked` accepts an unknown field in a read and drops it. Before an edit or a removal, the entry is checked with `exact=True`, which refuses an unknown field. When you add a field to an answer that the program reads, add it to its shape in `api.py`. If you remove or rename one, the installed program stops working until it is updated.

## Data relationships

The tables are defined by the [migrations](../../backend/src/main/resources/db/migration/).

- A **household** has devices, pairing keys, members, ingredients, store sections, recipes, meal assignments, cooking batches, and shopping lists. It also has the order of its shopping lists, and the day on which its week starts, in `week_starts_on`. A device opens the planner. A member eats meals. The two are not linked.
- A **device** is a browser or a program that used a pairing key. The database stores a hash of its token, and its CSRF token. It stays paired until a managing device removes it. A browser also loses its access when its cookie is 400 days old, and each page load renews the cookie. The token of a program does not end. `deviceName` in [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt) names the device from its user agent. The [`nutrition` program](#command-line) is "Command line".
- A **pairing key** works once, for ten minutes. The database stores only its hash. A key from `provision` or `manager-key` pairs a managing device, which can pair and remove others. A key from the **Household** screen pairs a device that cannot.
- A **recipe** has ordered ingredient lines and ordered steps. Each line refers to an ingredient in the household catalog. The catalog identifies an ingredient by its lowercase, Unicode-normalized name.
- A **meal assignment** has a date, a slot, and one or more members as diners. It refers to either a recipe or a batch, never both. A check constraint in [`V6__cooking_batches.sql`](../../backend/src/main/resources/db/migration/V6__cooking_batches.sql) enforces this rule.
- A **cooking batch** can supply several meal assignments. It refers to a recipe while it is planned. After it is cooked, it holds a snapshot and the ID of its source recipe.

- A **shopping list** belongs to one household and one date range. It holds the quantities at home, each attached to an ingredient and a measurement family. Another range is another list. It also holds the ticks of ingredients, and the items that a parent added. The backend creates the list with its first entry, tick, or added item.
- A **store section** groups the items of a shopping list. Ingredients and added items refer to it. Like an ingredient, it is identified by its lowercase, Unicode-normalized name. The latest spelling replaces the earlier one, so that a parent can correct it. The section of an ingredient belongs to the catalog, so it applies to all lists. It is always a choice of a parent. Without one, `groupOf` recognizes the type from the name for each request, and nothing is stored. A later release can therefore recognize more names without a migration. The API sends the choice as `section` and the result as `group`. `groupNames` lists the groups: first those that a parent ordered, then the others in the default order. The frontend follows it.
- The **order of the shopping lists** belongs to the household and is in two tables, from [`V13__shopping_order.sql`](../../backend/src/main/resources/db/migration/V13__shopping_order.sql). `shopping_group_order` has the position of each ordered group. `shopping_entry_order` has the position of an ingredient or an added item inside one group. An ingredient has one row for all its measurement families and lists. Both tables name a group by its lowercase, Unicode-normalized name, the `group_key`, because the fixed types have no row of their own.

A row of `shopping_entry_order` counts only while its entry is in that group. `listOrder` compares them for each request, because a later release can recognize a name differently. A row with `at_end` belongs to an entry that changed group and that no parent moved since. The API returns these entries apart, as `order.atEnd`. The frontend shows the entries with a place first, then those without a row in alphabetical order, then those at the end. The API does not sort them, so this rule exists twice: in `sectionGroups` in [`shopping-model.ts`](../../frontend/src/scripts/shopping-model.ts), and in `_groups` in [`household.py`](../../cli/src/nutrition/household.py) for the command line. Change both together. Any code that can change the group of an entry must call `lockOrder` first, and `placeAtEnd` when the group is another one.

The required quantities and the quantities to buy are not stored. The backend calculates them for each request. An entry whose ingredient is no longer required stays stored but does not appear.

`shopping_list_ticks` stores the rounded quantity to buy at the moment of the tick, not a yes or no. Rows from before the rounding can hold an exact fraction, so `IngredientTotal.line` rounds the stored quantity up when it reads it. An ingredient is ticked while its current quantity to buy is at most that quantity. The backend compares them for each request, so the code that changes meals, batches, and recipes does not need to know about ticks. If the plan grows and then shrinks again, the tick therefore returns. A change of the quantity at home that keeps the tick replaces the stored quantity with the new quantity to buy, because what was bought can now count as at home. An added item has no calculated quantity, so its tick is a plain column.

## Cooking batch lifecycle

A batch is either planned or cooked. No status column exists. A planned batch has a `recipe_id`. A cooked batch has a `recipe_snapshot` and no `recipe_id`. The check constraint in [`V9__batch_source_recipe.sql`](../../backend/src/main/resources/db/migration/V9__batch_source_recipe.sql) rejects any other combination.

1. **Creation.** Saving a meal with a recipe and a `newCookDate` creates a planned batch in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt). Copying a week also creates planned batches, in [`WeekCopy.kt`](../../backend/src/main/kotlin/nutrition/WeekCopy.kt). There is no endpoint that creates a batch alone.
2. **Planned.** The batch uses the current recipe, so recipe edits affect it. Its yield is `fixed_yield`, or the total portions of its meals when `fixed_yield` is null. The cook date and the fixed yield can change. `DELETE /api/batches/{id}` deletes the batch when no meal refers to it.
   A planned batch always has a fixed yield or a meal. `deleteEmptyBatches` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) deletes a batch that has neither. Call it in the transaction of every write that can unlink a meal or clear a fixed yield, after `lockBatches`. When `PUT /api/batches/{id}` deletes the batch this way, it returns 204 without a body. [`V11__delete_empty_batches.sql`](../../backend/src/main/resources/db/migration/V11__delete_empty_batches.sql) deleted the batches that were empty before this rule.
   `GET /api/batches/{id}/cooking` returns the guide for the cooking screen: the current recipe with its steps, and the ingredients scaled to the planned yield. It returns 409 for a cooked batch and for a yield of zero. It changes nothing.
3. **Marked cooked.** `POST /api/batches/{id}/cook` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) requires a planned yield above zero, a cook date that is not in the future, and a positive cooked yield. One transaction makes these changes:
   - It saves the recipe name, base portions, and ingredient lines as JSON in `recipe_snapshot`. The snapshot does not include the preparation steps.
   - It saves the planned yield in `prepared_portions` and the actual yield in `cooked_yield`.
   - It moves `recipe_id` to `source_recipe_id`. It keeps `fixed_yield`, so that a copy of the batch has the same fixed size.
4. **Cooked.** Later recipe edits do not affect the batch. The API rejects changes to its cook date or yield, its deletion, and a second cook request. Its meals stay linked, and meals can still be linked or unlinked.
5. **Finished.** `isFinished` in [`batch-model.ts`](../../frontend/src/scripts/batch-model.ts) says when the cooking schedule hides a cooked batch. Nothing is stored. `GET /api/batches` still returns the batch, because the planner uses the same response to warn about missing portions. The schedule shows a finished batch only when the address selects it, or while its card holds unsaved input or waits for a request.

`source_recipe_id` says which recipe a copy uses, which recipe the meals count for in the recipe history, and which recipe the meal dialog can select the batch for. Take the name and the ingredients of a cooked batch from `recipe_snapshot`, never from its source recipe. The column is null for a batch that was cooked before `V9__batch_source_recipe.sql`. That batch also lost its fixed yield, so its copy follows the portions of its meals.

The shopping list includes only planned batches with a yield above zero. A cooked batch no longer contributes ingredients.

The backend reports a shortage when meals use more portions than the batch yields. It does not reject the meal.

## Automatic batch selection

The meal dialog selects a batch in the browser, by the [cooking batch rules](../../PROJECT_SCOPE.md#cooking-batches). A new meal holds `automaticBatch` until the parent chooses an option. A saved meal starts with its saved batch or **No batch**, and choosing another recipe sets `automaticBatch` (`chosenRecipe` in [`planner-model.ts`](../../frontend/src/scripts/planner-model.ts)). `matchingBatch` in [`batch-model.ts`](../../frontend/src/scripts/batch-model.ts) finds the batch again on each render. Do not store the result, or it would miss a refresh of the batches. The dialog uses only a list that was loaded after it opened, because saving a meal does not refresh the cached one. The server receives an ordinary batch ID. It accepts a batch of any recipe of the household, also when a meal is edited.

## Copy of an earlier week

`GET /api/planner/copy?from=…&to=…` returns the meals of the week `from` with their dates in the week `to`, and the meals that the week `to` already has. `POST /api/planner/copy` saves the selected ones and returns the target week.

- **One set of rules.** `copyableMeals` in [`WeekCopy.kt`](../../backend/src/main/kotlin/nutrition/WeekCopy.kt) builds the list for both requests. It moves the dates and finds the recipe of each batch with `currentRecipes`. For a cooked batch without a `source_recipe_id`, `currentRecipes` takes the newest recipe with exactly the same name. The recipe history in [`RecipeHistory.kt`](../../backend/src/main/kotlin/nutrition/RecipeHistory.kt) uses the same function, and so does `batchViews` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) for the `sourceRecipeId` of a cooked batch. A meal without a recipe has a null `recipeId` in the preview.
- **Same meals as the preview.** The client sends the version of each selected meal and of its batch. The backend returns 409 and saves nothing if one of them changed, left the week, or lost its recipe.
- **One transaction.** The copy only inserts rows. It reads the earlier week in a `REPEATABLE READ` transaction and needs no row locks. The versions of the original meals and batches do not change.

## Rules for changes

### Scope household data to the household of the device

Call `requireHousehold` in [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt) first in every route that reads or writes household data. Filter each query by the `householdId` it returns, and never accept a household ID from the client. `recipeScope` in [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) and `mealScope` in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) show the pattern.

Some statements filter only by a record ID, such as the update in `bumpBatchVersions`. They run after a query in the same transaction has checked the household. Composite foreign keys, such as those in [`V5__meal_assignments.sql`](../../backend/src/main/resources/db/migration/V5__meal_assignments.sql), also prevent links between households.

Only `/api/health` and `/api/pair` do not call `requireHousehold`. The routes under `/api/devices` call it through `requireManager`.

### Check the origin and the CSRF token on writes

Pass `write = true` to `requireHousehold` in every route that changes data. In [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt), this option requires the `Origin` header to equal `APP_ORIGIN` and the `X-CSRF-Token` header to equal the device's CSRF token. The backend returns 403 if either check fails.

Pairing checks only the origin and the key, because the device has no CSRF token yet. In the frontend, `useSave` in [`data.ts`](../../frontend/src/data.ts) sends the session's `csrfToken` with each write. In the command line, `Api.write` in [`api.py`](../../cli/src/nutrition/api.py) does.

### Reject stale updates

Recipes, meals, batches, quantities at home, and added items have a `version` column. The client sends the version it loaded, and the backend returns 409 when that version is stale. Each successful update increments the version.

- **Recipes.** The `UPDATE` statement matches the version in its `WHERE` clause. See the `PUT` route in [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt).
- **Meals.** `lockMeal` in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) locks the row, then compares the version. It runs before the batches are locked, so that an outdated form gets a conflict even when the batch that it names was deleted. Always lock the meal before its batches.
- **Batches.** `editPlannedBatch` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) locks the row, then compares the version.
- **Quantities at home.** `saveAtHome` in [`Shopping.kt`](../../backend/src/main/kotlin/nutrition/Shopping.kt) compares the version in a `REPEATABLE READ` transaction, without locking the row. When two devices write at the same time, PostgreSQL stops one transaction. Exposed runs it again, and it then finds the newer version. A line without an entry has version 0. Clearing an entry keeps its row and increments its version, so that an older form still gets a conflict after a new entry. **Have enough** also returns 409 when the required quantity on screen is no longer the current one.
- **Added items.** The `UPDATE` and `DELETE` statements match the version, as for recipes. A tick does not change the version, so it never blocks an open form.
- **Order of the shopping lists.** One version in `households`, `shopping_order_version`, covers the groups and the entries of all lists. `nextVersion` in [`ShoppingOrder.kt`](../../backend/src/main/kotlin/nutrition/ShoppingOrder.kt) matches it in an `UPDATE`, which also makes concurrent moves wait. A change of the group of an entry increments it too, so that a move from an outdated screen cannot put the entry back.

Deleting a meal, a batch, or an added item, and returning to the default order, also require the version, as a query parameter. Every write to a meal in an existing batch increments the version of that batch, through `lockBatches` and `bumpBatchVersions`. This includes a change to the diners or portions that keeps the same batch. A move between batches increments both versions. A batch form that was open before the meal changed therefore gets a conflict. If the change deleted the batch, the form gets a 404 instead. `isOutdated` in [`api.ts`](../../frontend/src/scripts/api.ts) handles both.

Members, the section of an ingredient, and the first day of the week have no version. The client sends the values that the form started from as `previous`, and the backend returns 409 when they are no longer the saved ones. See the `PUT` routes in [`Members.kt`](../../backend/src/main/kotlin/nutrition/Members.kt), [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt), and [`HouseholdSettings.kt`](../../backend/src/main/kotlin/nutrition/HouseholdSettings.kt).

Ticks have no version either, so the last save wins. A tick of an ingredient still returns 409 when the quantity to buy on screen is no longer the current one, because the parent did not see the new quantity. A recipe edit does not change the version of its planned batches.

### Change the schema with a new migration

Add a file to [`backend/src/main/resources/db/migration/`](../../backend/src/main/resources/db/migration/) with the next version number, named like `V6__cooking_batches.sql`. Never edit a migration that has been applied. Flyway validates the checksums of applied migrations when [`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) runs `migrate()`, and an edited file stops the backend from starting.

Update the matching Exposed table in the feature file. The application does not generate the schema from these tables.

### Keep ingredient quantities exact until display

Never convert an ingredient quantity to a floating-point number.

- The API sends and receives quantities as decimal strings. [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) parses them to `BigDecimal`, and [`V4__recipes.sql`](../../backend/src/main/resources/db/migration/V4__recipes.sql) stores them as `DECIMAL(15,6)`.
- `ExactQuantity` in [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) scales, adds, and subtracts quantities as fractions of integers.
- `shopping_list_at_home` stores the numerator and the denominator of each quantity at home, in grams, milliliters, or counts. **Have enough** can credit a quantity that has no exact decimal form.
- Only two functions round, and both round up. `ExactQuantity.display` rounds to three decimal places. `ExactQuantity.roundedUp` rounds to a whole gram, milliliter, or count.
- Only quantities to buy and ticks use `roundedUp`. `IngredientTotal.toBuy` calls it once, after the list adds all batches and subtracts the exact quantity at home.
- [`recipe-model.ts`](../../frontend/src/scripts/recipe-model.ts) keeps quantities as strings and adds the unit label.
