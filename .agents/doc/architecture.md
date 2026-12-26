# Application architecture

This document describes how the application is built, so that you can decide where a change belongs. The [project scope](../../PROJECT_SCOPE.md) defines the product rules, and the [README](../../README.md) explains how to run and test the application.

## Runtime

[`compose.yaml`](../../compose.yaml) defines three services:

| Service | Role | Network access |
| --- | --- | --- |
| `frontend` | nginx serves the static Astro build and proxies `/api/` to `backend:8081`. | The only published port. It binds to `127.0.0.1:8080` by default. |
| `backend` | Ktor on Netty serves the JSON API under `/api` and runs the database migrations. | Compose network only, port 8081. |
| `db` | PostgreSQL 17 stores its data in the `postgres` volume. | Compose network only, port 5432. |

The browser loads the pages and calls the API on one origin. [`ops/nginx.conf`](../../ops/nginx.conf) listens on plain HTTP and has no TLS configuration.

The Astro development server replaces nginx when you run `npm run dev`. It proxies `/api` to `DEV_API_URL`, or to `http://127.0.0.1:8081` by default, as set in [`frontend/astro.config.mjs`](../../frontend/astro.config.mjs). `APP_ORIGIN` must then match the origin of the development server, or the backend rejects writes.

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
| [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) | Recipes and the ingredient catalog under `/api/recipes` and `/api/ingredients`. It also builds the recipe snapshot of a cooked batch and loads recipes for the shopping list. |
| [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt) | Weekly meals, diners, and links from meals to batches under `/api/planner`. `PlannerCalendar` determines today's date and the start of a week. |
| [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) | Cooking batches under `/api/batches`: portion totals, planned edits, row locks, and the change to cooked. |
| [`Shopping.kt`](../../backend/src/main/kotlin/nutrition/Shopping.kt) | `/api/shopping`: the date range, and the batches and meals that the list uses. |
| [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) | Scaling, unit conversion, and totals for ingredients. It has no database or HTTP code. |

`Database.query` runs each JDBC transaction on `Dispatchers.IO`. Reads that combine several queries set the `REPEATABLE READ` isolation level, so that a concurrent edit cannot mix old and new rows.

## Frontend

[`index.astro`](../../frontend/src/pages/index.astro) is the only page. It contains the markup for pairing, recipes, household members, and devices, and it includes one component for each other screen. The scripts load household data in the browser and show or hide the sections. Routes are URL fragments, such as `#planner/2026-01-05`.

| Component in `frontend/src/components/` | Markup |
| --- | --- |
| [`Planner.astro`](../../frontend/src/components/Planner.astro) | Weekly plan and the meal editor dialog. |
| [`Cooking.astro`](../../frontend/src/components/Cooking.astro) | Weekly cooking schedule. |
| [`Shopping.astro`](../../frontend/src/components/Shopping.astro) | Date range form, ingredient table, contributing batches, and meals without a batch. |

The scripts in `frontend/src/scripts/` have two roles:

- **Model modules**, named `*-model.ts`, contain API types and pure functions. They do not use the DOM or call the API. Each one has a Vitest file beside it.
- **Screen scripts** read and update the DOM, handle events, and call the API. The Playwright tests in [`frontend/tests/`](../../frontend/tests/) cover them.

Put logic that does not need the DOM in a model module.

| File | Role | Responsibility |
| --- | --- | --- |
| [`main.ts`](../../frontend/src/scripts/main.ts) | Screen | Session state, pairing, fragment routing, notices, and the household members screen. |
| [`recipes.ts`](../../frontend/src/scripts/recipes.ts) | Screen | Recipe list, detail, and editor. |
| [`planner.ts`](../../frontend/src/scripts/planner.ts) | Screen | Weekly plan and meal editor. |
| [`cooking.ts`](../../frontend/src/scripts/cooking.ts) | Screen | Cooking schedule, batch edits, and the form that marks a batch cooked. |
| [`shopping.ts`](../../frontend/src/scripts/shopping.ts) | Screen | Shopping list and its date range form. |
| [`recipe-model.ts`](../../frontend/src/scripts/recipe-model.ts) | Model | Recipe types, draft cleanup, and quantity labels. |
| [`planner-model.ts`](../../frontend/src/scripts/planner-model.ts) | Model | Meal types, date arithmetic and labels, diner groups, and the default portion count. |
| [`batch-model.ts`](../../frontend/src/scripts/batch-model.ts) | Model | Batch types, the batches offered to a meal, and portion labels and warnings. |
| [`shopping-model.ts`](../../frontend/src/scripts/shopping-model.ts) | Model | Shopping list types, range validation, and routes. |
| [`devices.ts`](../../frontend/src/scripts/devices.ts) | Screen | List of paired devices, pairing keys, and device removal. |
| [`api.ts`](../../frontend/src/scripts/api.ts) | API client | `fetch` wrapper that sends the CSRF token and turns error responses into `ApiError`. It also defines the session, device, and member types. |

`main.ts` passes each screen script a `current()` function. It returns `false` after the user changes route or session. Check it after each `await`, before you update the DOM.

## Data relationships

The tables are defined by the [migrations](../../backend/src/main/resources/db/migration/).

- A **household** has devices, pairing keys, members, ingredients, recipes, meal assignments, and cooking batches. A device opens the planner. A member eats meals. The two are not linked.
- A **device** is a browser that used a pairing key. The database stores a hash of its token, and its CSRF token. It stays paired until a managing device removes it, or until its cookie is 400 days old. Each page load renews the cookie.
- A **pairing key** works once, for ten minutes. The database stores only its hash. A key from `provision` or `manager-key` pairs a managing device, which can pair and remove others. A key from the **Household** screen pairs a device that cannot.
- A **recipe** has ordered ingredient lines and ordered steps. Each line refers to an ingredient in the household catalog. The catalog identifies an ingredient by its lowercase, Unicode-normalized name.
- A **meal assignment** has a date, a slot, and one or more members as diners. It refers to either a recipe or a batch, never both. A check constraint in [`V6__cooking_batches.sql`](../../backend/src/main/resources/db/migration/V6__cooking_batches.sql) enforces this rule.
- A **cooking batch** can supply several meal assignments. It refers to a recipe while it is planned, and holds a snapshot after it is cooked.

A shopping list is not stored. The backend calculates it for each request.

## Cooking batch lifecycle

A batch is either planned or cooked. No status column exists. A planned batch has a `recipe_id`. A cooked batch has a `recipe_snapshot` and no `recipe_id`. A check constraint in `V6__cooking_batches.sql` rejects any other combination.

1. **Creation.** Saving a meal with a recipe and a `newCookDate` creates a planned batch in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt). There is no endpoint that creates a batch alone.
2. **Planned.** The batch uses the current recipe, so recipe edits affect it. Its yield is `fixed_yield`, or the total portions of its meals when `fixed_yield` is null. The cook date and the fixed yield can change. The batch can be deleted when no meal refers to it.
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

Pass `write = true` to `requireHousehold` in every route that changes data. In [`Access.kt`](../../backend/src/main/kotlin/nutrition/Access.kt), this option requires the `Origin` header to equal `APP_ORIGIN` and the `X-CSRF-Token` header to equal the device's CSRF token. The backend returns 403 if either check fails.

Pairing checks only the origin and the key, because the device has no CSRF token yet. In the frontend, pass the session's `csrfToken` to `api` in [`api.ts`](../../frontend/src/scripts/api.ts) for each write.

### Reject stale updates

Recipes, meals, and batches have a `version` column. The client sends the version it loaded, and the backend returns 409 when that version is stale. Each successful update increments the version.

- **Recipes and meals.** The `UPDATE` statement matches the version in its `WHERE` clause. See the `PUT` route in [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) and `checkMealWrite` in [`Planner.kt`](../../backend/src/main/kotlin/nutrition/Planner.kt).
- **Batches.** `editPlannedBatch` in [`Batches.kt`](../../backend/src/main/kotlin/nutrition/Batches.kt) locks the row, then compares the version.

Deleting a meal or a batch also requires its version, as a query parameter. Every write to a meal in an existing batch increments the version of that batch, through `lockBatches` and `bumpBatchVersions`. This includes a change to the diners or portions that keeps the same batch. A move between batches increments both versions. A batch form that was open before the meal changed therefore gets a conflict.

Members have no version, so the last save wins. A recipe edit does not change the version of its planned batches.

### Change the schema with a new migration

Add a file to [`backend/src/main/resources/db/migration/`](../../backend/src/main/resources/db/migration/) with the next version number, named like `V6__cooking_batches.sql`. Never edit a migration that has been applied. Flyway validates the checksums of applied migrations when [`Main.kt`](../../backend/src/main/kotlin/nutrition/Main.kt) runs `migrate()`, and an edited file stops the backend from starting.

Update the matching Exposed table in the feature file. The application does not generate the schema from these tables.

### Keep ingredient quantities exact until display

Never convert an ingredient quantity to a floating-point number.

- The API sends and receives quantities as decimal strings. [`Recipes.kt`](../../backend/src/main/kotlin/nutrition/Recipes.kt) parses them to `BigDecimal`, and [`V4__recipes.sql`](../../backend/src/main/resources/db/migration/V4__recipes.sql) stores them as `DECIMAL(15,6)`.
- `ExactQuantity` in [`ShoppingQuantities.kt`](../../backend/src/main/kotlin/nutrition/ShoppingQuantities.kt) scales and adds quantities as fractions of integers.
- Only `ExactQuantity.display` rounds. It rounds up to three decimal places, after all batches are added.
- [`recipe-model.ts`](../../frontend/src/scripts/recipe-model.ts) keeps quantities as strings and adds the unit label.
