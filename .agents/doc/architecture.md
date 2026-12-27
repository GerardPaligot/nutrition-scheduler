# Application architecture

This document describes how the application is built, so that you can decide where a change belongs. The [project scope](../../PROJECT_SCOPE.md) defines the product rules, and the [README](../../README.md) explains how to run and test the application.

## Runtime

[`compose.yaml`](../../compose.yaml) defines three services:

| Service | Role | Network access |
| --- | --- | --- |
| `frontend` | nginx serves the static Vite build and proxies `/api/` to `backend:8081`. | The only published port. It binds to `127.0.0.1:8080` by default. |
| `backend` | Ktor on Netty serves the JSON API under `/api` and runs the database migrations. | Compose network only, port 8081. |
| `db` | PostgreSQL 17 stores its data in the `postgres` volume. | Compose network only, port 5432. |

The backend makes one kind of outgoing web request: it fetches the page of a recipe that a parent imports. See [Fetch web pages only with `PageFetcher`](#fetch-web-pages-only-with-pagefetcher).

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
| `HOUSEHOLD_TIMEZONE` | `Europe/Paris` | Timezone that determines today's date and the current week. |
| `BACKEND_HOST` | `0.0.0.0` | Address the server binds to. |
| `PORT` | `8081` | Port the server listens on. |

Compose sets the first five. It also reads `APP_BIND_ADDRESS` and `APP_PORT` to publish the `frontend` port, but it does not pass them to the backend.

## Backend

The backend is one Kotlin package, with one file per feature. A feature file holds its Exposed tables, its request and response types, its validation, its queries, and its routes. There is no separate service or repository layer.

| File in `backend/src/main/kotlin/nutrition/` | Responsibility |
| --- | --- |
| [`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) | Startup, configuration, JSON and error handling, `/api/health`, and registration of the feature routes. |
| [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt) | Households, paired devices, pairing keys, `provision`, and `manager-key`. It serves `/api/session`, `/api/pair`, and `/api/devices`, and defines helpers that the other files share: `requireHousehold`, `Database.query`, and `ApiError`. |
| [`Members.kt`](../../backend/src/main/kotlin/nutrition/Members.kt) | Household members under `/api/members`. It also defines the shared helpers `requiredName`, `resourceId`, and `missing`. |
| [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) | Recipes and the ingredient catalog under `/api/recipes` and `/api/ingredients`. It also builds the recipe snapshot of a cooked batch and loads recipes for the shopping list and the cooking guide. |
| [`RecipeImport.kt`](../../backend/src/main/kotlin/nutrition/RecipeImport.kt) | `/api/recipes/import`: finds the schema.org `Recipe` data in a page and returns a draft for the recipe editor. It saves nothing. |
| [`IngredientLines.kt`](../../backend/src/main/kotlin/nutrition/IngredientLines.kt) | Splits a French or English ingredient line into a quantity, a unit, and a name. It has no database or HTTP code. |
| [`PageFetcher.kt`](../../backend/src/main/kotlin/nutrition/PageFetcher.kt) | Fetches a public web page, with limits on addresses, time, size, and redirects. |
| [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) | Weekly meals, diners, and links from meals to batches under `/api/planner`. `PlannerCalendar` determines today's date and the start of a week. |
| [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) | Cooking batches under `/api/batches`: portion totals, the cooking guide, planned edits, row locks, and the change to cooked. |
| [`Shopping.kt`](../../backend/src/main/kotlin/nutrition/Shopping.kt) | `/api/shopping`: the date range, the batches and meals that the list uses, and the saved quantities at home. |
| [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) | Scaling, unit conversion, totals, and quantities to buy for ingredients, for the shopping list and the cooking guide. It has no database or HTTP code. |

`Database.query` runs each JDBC transaction on `Dispatchers.IO`. Reads that combine several queries set the `REPEATABLE READ` isolation level, so that a concurrent edit cannot mix old and new rows.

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
| [`components/`](../../frontend/src/components/) | Shared building blocks: actions, panels, status labels, messages, fields, and removal questions. |
| [`screens/`](../../frontend/src/screens/) | One file per screen, and one for the meal dialog. |
| [`scripts/api.ts`](../../frontend/src/scripts/api.ts) | `fetch` wrapper that sends the CSRF token and turns error responses into `ApiError`. It also defines the session, device, and member types. |
| [`scripts/*-model.ts`](../../frontend/src/scripts/) | API types and pure functions. |

The **model modules** do not use React or the DOM, and they do not call the API. Each one has a Vitest file beside it. Put logic that does not need the page in a model module. The Playwright tests in [`frontend/tests/`](../../frontend/tests/) cover the components.

### Where the state lives

Each kind of state has one owner:

- **Current screen.** The URL fragment, such as `#planner/2026-01-05`. nginx returns a 404 for unknown paths, so do not add routes that use the path.
- **Household data.** The TanStack Query client. `App` creates one client for each paired session and clears it with the session. A 401 response to any request ends the session, so no household data remains in the browser.
- **Form input.** A draft in the component that shows the form.
- **Cooking progress.** `CookBatch` holds it and stores it on the device with `storage.ts`, one entry for each batch. [`cooking-model.ts`](../../frontend/src/scripts/cooking-model.ts) reads and writes the entry. It holds positions and the versions of the batch and the recipe, but no names, text, or portions, because the entry remains after the device is unpaired.

### Rules for a screen

- **Read** with a query from `data.ts`, and show it with [`Loaded`](../../frontend/src/components/Loaded.tsx). It handles the loading state, the failed state with **Try again**, and a failed refresh that keeps the visible data.
- **Write** with `useSave`. After each successful write it refreshes the queries on screen that `affected` lists for that kind of change. Add a query there when a screen shows data that its own writes can change. Queries also refresh when their screen opens and when the user returns to the page. There is no polling.
- **Edit** saved data with `useDraft`. An untouched form follows the server. The first edit copies the server value and its `version`. A refresh therefore cannot erase typing, and a later save still gets a 409 when another device saved first.
- **Cooking cards** go one step further. `Cooking` in [`Cooking.tsx`](../../frontend/src/screens/Cooking.tsx) keeps the whole batch as it was at the first edit, because another device can move or cook that batch in the meantime. It keeps this input above the week, so that it follows a batch whose cook date moves to another week.
- **Validate** in `Form` from [`fields.tsx`](../../frontend/src/components/fields.tsx). Base UI keeps the value of a select or a number field in a hidden input, where a browser message is easy to miss. Report those problems with `check`.
- **Ingredient quantities** use a text input, never `PortionsInput`. That field converts its value to a number.

## Data relationships

The tables are defined by the [migrations](../../backend/src/main/resources/db/migration/).

- A **household** has devices, pairing keys, members, ingredients, recipes, meal assignments, cooking batches, and shopping lists. A device opens the planner. A member eats meals. The two are not linked.
- A **device** is a browser that used a pairing key. The database stores a hash of its token, and its CSRF token. It stays paired until a managing device removes it, or until its cookie is 400 days old. Each page load renews the cookie.
- A **pairing key** works once, for ten minutes. The database stores only its hash. A key from `provision` or `manager-key` pairs a managing device, which can pair and remove others. A key from the **Household** screen pairs a device that cannot.
- A **recipe** has ordered ingredient lines and ordered steps. Each line refers to an ingredient in the household catalog. The catalog identifies an ingredient by its lowercase, Unicode-normalized name.
- A **meal assignment** has a date, a slot, and one or more members as diners. It refers to either a recipe or a batch, never both. A check constraint in [`V6__cooking_batches.sql`](../../backend/src/main/resources/db/migration/V6__cooking_batches.sql) enforces this rule.
- A **cooking batch** can supply several meal assignments. It refers to a recipe while it is planned, and holds a snapshot after it is cooked.

- A **shopping list** belongs to one household and one date range. It holds the quantities at home, each attached to an ingredient and a measurement family. Another range is another list. The backend creates the list with its first entry.

The required quantities and the quantities to buy are not stored. The backend calculates them for each request. An entry whose ingredient is no longer required stays stored but does not appear.

## Cooking batch lifecycle

A batch is either planned or cooked. No status column exists. A planned batch has a `recipe_id`. A cooked batch has a `recipe_snapshot` and no `recipe_id`. A check constraint in `V6__cooking_batches.sql` rejects any other combination.

1. **Creation.** Saving a meal with a recipe and a `newCookDate` creates a planned batch in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt). There is no endpoint that creates a batch alone.
2. **Planned.** The batch uses the current recipe, so recipe edits affect it. Its yield is `fixed_yield`, or the total portions of its meals when `fixed_yield` is null. The cook date and the fixed yield can change. The batch can be deleted when no meal refers to it.
   `GET /api/batches/{id}/cooking` returns the guide for the cooking screen: the current recipe with its steps, and the ingredients scaled to the planned yield. It returns 409 for a cooked batch and for a yield of zero. It changes nothing.
3. **Marked cooked.** `POST /api/batches/{id}/cook` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) requires a planned yield above zero, a cook date that is not in the future, and a positive cooked yield. One transaction makes these changes:
   - It saves the recipe name, base portions, and ingredient lines as JSON in `recipe_snapshot`. The snapshot does not include the preparation steps.
   - It saves the planned yield in `prepared_portions` and the actual yield in `cooked_yield`.
   - It clears `recipe_id` and `fixed_yield`.
4. **Cooked.** Later recipe edits do not affect the batch. The API rejects changes to its cook date or yield, its deletion, and a second cook request. Its meals stay linked, and meals can still be linked or unlinked.

The shopping list includes only planned batches with a yield above zero. A cooked batch no longer contributes ingredients.

The backend reports a shortage when meals use more portions than the batch yields. It does not reject the meal.

## Rules for changes

### Scope household data to the household of the device

Call `requireHousehold` in [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt) first in every route that reads or writes household data. Filter each query by the `householdId` it returns, and never accept a household ID from the client. `recipeScope` in [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) and `mealScope` in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) show the pattern.

Some statements filter only by a record ID, such as the update in `bumpBatchVersions`. They run after a query in the same transaction has checked the household. Composite foreign keys, such as those in [`V5__meal_assignments.sql`](../../backend/src/main/resources/db/migration/V5__meal_assignments.sql), also prevent links between households.

Only `/api/health` and `/api/pair` do not call `requireHousehold`. The routes under `/api/devices` call it through `requireManager`.

### Check the origin and the CSRF token on writes

Pass `write = true` to `requireHousehold` in every route that changes data or makes the backend fetch a web page. In [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt), this option requires the `Origin` header to equal `APP_ORIGIN` and the `X-CSRF-Token` header to equal the device's CSRF token. The backend returns 403 if either check fails.

Pairing checks only the origin and the key, because the device has no CSRF token yet. In the frontend, `useSave` in [`data.ts`](../../frontend/src/data.ts) sends the session's `csrfToken` with each write.

### Reject stale updates

Recipes, meals, batches, and quantities at home have a `version` column. The client sends the version it loaded, and the backend returns 409 when that version is stale. Each successful update increments the version.

- **Recipes and meals.** The `UPDATE` statement matches the version in its `WHERE` clause. See the `PUT` route in [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) and `checkMealWrite` in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt).
- **Batches.** `editPlannedBatch` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) locks the row, then compares the version.
- **Quantities at home.** `saveAtHome` in [`Shopping.kt`](../../backend/src/main/kotlin/nutrition/Shopping.kt) compares the version in a `REPEATABLE READ` transaction, without locking the row. When two devices write at the same time, PostgreSQL stops one transaction. Exposed runs it again, and it then finds the newer version. A line without an entry has version 0. Clearing an entry keeps its row and increments its version, so that an older form still gets a conflict after a new entry. **Have enough** also returns 409 when the required quantity on screen is no longer the current one.

Deleting a meal or a batch also requires its version, as a query parameter. Every write to a meal in an existing batch increments the version of that batch, through `lockBatches` and `bumpBatchVersions`. This includes a change to the diners or portions that keeps the same batch. A move between batches increments both versions. A batch form that was open before the meal changed therefore gets a conflict.

Members have no version, so the last save wins. A recipe edit does not change the version of its planned batches.

### Fetch web pages only with `PageFetcher`

The backend runs beside private services, so a link must never make it call one of them. Use [`PageFetcher`](../../backend/src/main/kotlin/nutrition/PageFetcher.kt) for every request to an address that a user or a page supplies.

- **Address.** The check is in the socket, at the moment it connects. It therefore covers names, IP addresses, and every redirect, and the address that it checks is the address that it uses. Only public addresses on ports 80 and 443 pass.
- **Limits.** One request lasts at most 10 seconds, follows at most 5 redirects, and reads at most 5 MiB after decompression.
- **Privacy.** The request sends no cookies and no household data.
- **Errors.** Problems with the page return 422. Never forward the status of the website, because the frontend ends the session on a 401.

No setting turns off the address check. The check cannot recognize the public address of the VPS itself. A service that listens there on port 80 or 443 is reachable in the same way as from the internet, or more easily if a firewall filters only outside traffic.

### Mark an imported line instead of guessing

`parseIngredientLine` in [`IngredientLines.kt`](../../backend/src/main/kotlin/nutrition/IngredientLines.kt) returns nothing when a line has more than one reading, such as a range, or a unit that recipes do not support, such as a tablespoon. The editor then shows the original text and leaves the quantity empty, so the recipe cannot be saved before a parent corrects the line. Centiliters and deciliters become milliliters, because that conversion is exact.

### Change the schema with a new migration

Add a file to [`backend/src/main/resources/db/migration/`](../../backend/src/main/resources/db/migration/) with the next version number, named like `V6__cooking_batches.sql`. Never edit a migration that has been applied. Flyway validates the checksums of applied migrations when [`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) runs `migrate()`, and an edited file stops the backend from starting.

Update the matching Exposed table in the feature file. The application does not generate the schema from these tables.

### Keep ingredient quantities exact until display

Never convert an ingredient quantity to a floating-point number.

- The API sends and receives quantities as decimal strings. [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) parses them to `BigDecimal`, and [`V4__recipes.sql`](../../backend/src/main/resources/db/migration/V4__recipes.sql) stores them as `DECIMAL(15,6)`.
- The recipe import cuts a fraction without an exact decimal value to six decimal places, so 1/3 becomes `0.333333`. It never rounds up. Three thirds would then exceed 1, and the shopping list would round that total up to 1.001.
- `ExactQuantity` in [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) scales, adds, and subtracts quantities as fractions of integers.
- `shopping_list_at_home` stores the numerator and the denominator of each quantity at home, in grams, milliliters, or counts. **Have enough** can credit a quantity that has no exact decimal form.
- Only `ExactQuantity.display` rounds. It rounds up to three decimal places. The shopping list first adds all batches.
- [`recipe-model.ts`](../../frontend/src/scripts/recipe-model.ts) keeps quantities as strings and adds the unit label.
