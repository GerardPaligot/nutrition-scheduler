# Milestone 1 — Household access and recipe library

This milestone implements step 1 of the [project scope](PROJECT_SCOPE.md). It is complete when both parents can sign in separately, manage the same household and recipes, and verify that a recipe saved on one device can be opened and edited on another.

Device pairing has since replaced the accounts and the sign-in that this plan describes. See the [architecture](.agents/doc/architecture.md#data-relationships).

## Proposed architecture

| Component | Choice | Reason |
| --- | --- | --- |
| Backend | Kotlin, Ktor routing, and a JSON API under `/api` | Ktor handles sessions, household access, and validation. The browser and future screens use the same API. |
| Persistence | Exposed SQL DSL over JDBC with PostgreSQL | PostgreSQL fits the Docker-equipped VPS and gives us one database engine for local development, integration tests, and deployment. Run blocking database work off Ktor’s request threads. |
| Frontend | Astro, TypeScript, and responsive CSS | Build static page shells and load private data from Ktor in the browser. The main interaction to validate is adding, removing, and editing recipe rows on a phone. |
| Runtime | Docker Compose and one browser origin | Serve the Astro build and route `/api` to Ktor through the same origin. Keep PostgreSQL on the private container network with a persistent volume. Use HTTPS when the app is deployed to the VPS. |

Use versioned SQL migrations for schema changes and Exposed for queries and transactions. Store only a session ID in the browser cookie and keep sessions on the server. Require authorization and CSRF protection for writes, and check that every retrieved or changed record belongs to the signed-in account’s household.

[Ktor sessions](https://ktor.io/docs/server-sessions.html) · [Exposed database access](https://www.jetbrains.com/help/exposed/working-with-database.html) · [Astro client-side scripts](https://docs.astro.build/en/guides/client-side-scripts/)

## Implementation order

Complete and verify each increment before moving to the next.

| Step | Work | Acceptance check |
| --- | --- | --- |
| 1. Local foundation | Set up the Kotlin and Astro projects, PostgreSQL in Compose, the first database migration, and same-origin routing. | A fresh checkout follows the setup instructions to start the app. The Astro page can reach Ktor, and Ktor can use PostgreSQL. The migration succeeds on an empty database. |
| 2. Household access | Provision one household and two accounts during setup. Implement sign-in, sign-out, session lookup, and access checks. Keep sign-in accounts separate from the list of diners. | Both accounts see the same household from independent browser sessions. A signed-out browser cannot read or change household data. Signing out of one session leaves the other signed in. |
| 3. Household members | Add a screen to view, add, and edit named adult or child diners. | An adult and a child added from the first account appear from the second account on reload. Editing a diner persists and leaves the sign-in accounts intact. |
| 4. Recipe library | Build list, detail, create, and edit screens. Add a name, base yield, ingredient lines with quantities and units, and ordered preparation steps. Let users select an existing household ingredient or create one from the editor. | Save the scope’s bolognese recipe with a yield of 12, all nine ingredient lines, and diced vegetables as a count of 3. Reopen it with all values intact. Verify preparation order using sample steps or the actual instructions if supplied. Reject a missing recipe name, a nonpositive yield or quantity, and a missing unit for a measured quantity. |
| 5. Cross-device validation | Run the full flow with two accounts and separate browser sessions. Repeat the save-and-open flow on a phone and a second device. | Create the recipe on one device, edit it from the other, and reload the first to see the change. Restart the app and database containers and verify saved data remains. If both sessions edit the same recipe, a stale save prompts the user to reload before overwriting the other edit. |

## Data and application rules

- A household owns its recipes, ingredient catalog, and diners. The two accounts have equal editing access. Provisioning happens during setup, with no public sign-up in this milestone.
- A recipe has a positive whole-number base yield. Ingredient quantities use decimal values so a fractional quantity such as half an onion survives a save and reload. A plain number is accepted as a count. Start with count, grams, kilograms, milliliters, and liters.
- A recipe save writes its details, ingredient lines, and ordered preparation steps in a single database transaction. Validation errors preserve the form inputs. A version check on updates prevents overwriting a newer save from another device.
- Verify access control, database migrations, invalid input, and stale updates with backend integration tests against PostgreSQL. Use a browser test for the two-account recipe flow and check the recipe editor on a phone for the device acceptance pass.

## Milestone boundary

This milestone delivers household access and recipe management in a local Compose environment that mirrors the planned VPS layout. VPS rollout, weekly meal assignments, cooking batches, ingredient scaling, and shopping list generation come later.
