# Quality checks

Use this reference to choose the checks for a change and to see what each check proves. For first-time setup, see [Run the tests](../../README.md#run-the-tests) in the README.

Gradle skips a test task that already passed if the code has not changed, and reports it as `UP-TO-DATE`. It does so even if you point `integrationTest` at another database. Add `--rerun` to make the tests run again.

## Checks to run for each type of change

Run every check marked "Yes". Run the others when the condition applies.

| Change | `./gradlew test` | `./gradlew integrationTest` | `npm run check` | `npm test` | Command line unit tests and [MCP server tests](#mcp-server-tests) | `./ops/smoke.sh` |
| --- | --- | --- | --- | --- | --- | --- |
| Backend logic | Yes | If the code reads or writes the database | No | No | No | If a user can see the result |
| Database or API | Yes | Yes | If you edit TypeScript | If you edit TypeScript | If you edit `cli/` | Yes |
| Frontend logic | No | No | Yes | Yes | No | If the code calls the API or changes the page |
| User interface | No | No | Yes | Yes | No | Yes |
| Command line | No | No | No | No | Yes | Yes |
| Compose or nginx, including the Dockerfiles and `ops/smoke.sh` | No | No | No | No | No | Yes |
| Documentation only | No | No | No | No | No | No |

For a documentation change, run any command that you add or edit, and open any link that you add or edit.

If a change matches several rows, run the checks from all of them. If you cannot run a check, say so in the pull request and give the reason.

## Checks on pull requests

`.github/workflows/checks.yml` runs when a pull request is opened or reopened, and on each new commit. A new commit cancels the run in progress. The pull request shows one result for each job, and two for `cli`:

| Job | Commands |
| --- | --- |
| `file-length` | A script in the workflow, which fails if a source or test file has more than 800 lines. Documents, binary files, and generated files, such as `package-lock.json`, do not count. |
| `backend` | `./gradlew build` and `./gradlew integrationTest`, with PostgreSQL 17 |
| `frontend` | `npm ci`, `npm run check`, `npm test`, and `npm run build` |
| `cli` | The unit tests of the command line and `python3 cli/build.py`, then the installation of `cli/requirements-mcp.txt` and the MCP server tests, once with Python 3.12 and once with 3.14 |
| `smoke` | The installation of `cli/requirements-mcp.txt`, then `./ops/smoke.sh`, in Chromium |

The `cli` job runs the unit tests before it installs the packages, which proves that the other commands do not need them. Keep this order.

The `backend` job also fails if an integration test is skipped or if none ran. The `frontend` job also fails if a browser test contains `X-CSRF-Token` or `visibilitychange` instead of using `apiSession` or `returnToPage` from `fixtures.ts`. Only `cook.spec.ts` may contain `visibilitychange`, because it also hides the page. When `backend`, `frontend`, or `smoke` fails, download its test reports from the artifacts of the workflow run. The `smoke` artifact contains the Playwright traces. When `file-length` fails, its annotations name the files that are too long.

The `backend`, `frontend`, and `cli` jobs also run on each push to `main`. The first two save the Gradle and npm caches there, so that every pull request can restore them.

## Backend unit tests

- **Command:** `./gradlew test`
- **Working directory:** `backend/`
- **Prerequisites:** JDK 17. A later Java version can start Gradle, but the build compiles and tests with a JDK 17 toolchain and does not download one.

The tests cover validation, date ranges, portion and quantity calculations, the recognition of food types, the rules for the order of the shopping list, pairing keys, device names, and the device cookie settings.

They do not cover SQL, migrations, or HTTP routes. The task excludes every test tagged `postgres`, so a pass says nothing about the integration tests.

## PostgreSQL integration tests

- **Command:** `./gradlew integrationTest`
- **Working directory:** `backend/`
- **Prerequisites:** JDK 17, a running PostgreSQL server, and these environment variables:
  - `TEST_DATABASE_URL` is a PostgreSQL JDBC URL. Every test fails if it is missing.
  - `TEST_DATABASE_USER` is an account that can create a schema in that database.
  - `TEST_DATABASE_PASSWORD` is the password for that account.

If you have no PostgreSQL server for tests, start a disposable one with Docker. Compose uses PostgreSQL 17, so use the same version. Run these commands from `backend/`:

```sh
docker run --detach --rm --name nutrition-test-db --env POSTGRES_PASSWORD=test --publish 127.0.0.1:5433:5432 postgres:17
until docker exec nutrition-test-db pg_isready --host 127.0.0.1 --username postgres; do sleep 1; done
TEST_DATABASE_URL=jdbc:postgresql://127.0.0.1:5433/postgres TEST_DATABASE_USER=postgres TEST_DATABASE_PASSWORD=test ./gradlew integrationTest --rerun
docker stop nutrition-test-db
```

Each test creates a schema, applies all the Flyway migrations to it, and drops it at the end. The tests send requests to the Ktor application in process. They cover pairing, separation between households, transactions, rejection of stale edits, the cooking guide, the deletion of empty batches, the source recipe of a cooked batch, moving a meal to a batch of another recipe, copying a week, the first day of the week, the recipe history, and the shopping list with its entries, ticks, added items, sections, groups, and order.

One test applies `V11__delete_empty_batches.sql` to a database that already contains batches. Another applies `V12__week_start.sql` to a database that already contains a household. A third applies `V13__shopping_order.sql` to a database that already contains a household and an added item. The tests do not cover nginx, the Docker images, the frontend, or the other migrations of a database that already contains data.

## Frontend type check

- **Command:** `npm run check`
- **Working directory:** `frontend/`
- **Prerequisites:** Node 24 or later, and `npm ci`

The command runs `tsc --noEmit` on the `.ts` and `.tsx` files in `src/`, the `.ts` files in `tests/`, and the `.ts` files directly in `frontend/`. It covers every React component.

It does not check the inline theme script in `index.html`. `npm run build` does not check types, so a type error passes the build.

## Frontend unit tests

- **Command:** `npm test`
- **Working directory:** `frontend/`
- **Prerequisites:** Node 24 or later, and `npm ci`

Vitest runs `src/**/*.test.ts` in Node. The tests cover the API client with a fake `fetch`, the `*-model.ts` modules, and the URL fragments in `route.ts`.

They do not render React components, check types, or call the real API. The browser smoke test covers the components.

## Command line unit tests

- **Command:** `PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests`
- **Working directory:** the repository root
- **Prerequisites:** Python 3.12 or later

The tests run `nutrition` against a fake server, `cli/tests/fake_server.py`. They cover the settings, the token file and its mode, pairing, names, the exact body of each request, every kind of failure with its exit code, the removal of control characters, that no secret appears in an output or an error, that a read-only program sends no change, and the message of `nutrition mcp` without its package.

They do not call the real API. If the API changes, the fake answers stay the same and the tests still pass. The last part of the smoke test covers the real API.

## MCP server tests

- **Command:** `PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests -p mcp_test.py`
- **Working directory:** the repository root
- **Prerequisites:** Python 3.12 or later, and `python3 -m pip install --require-hashes -r cli/requirements-mcp.txt` in a virtual environment. The [README](../../README.md#run-the-tests) has the commands.

`mcp_test.py` has another name than the unit tests, so that they run without the packages and skip nothing. The tests connect an MCP client to the server, in the same process and to the packed program, with the same fake server as the unit tests. They cover the list of tools in both modes and its annotations, the request of every tool, both refusals of the read-only mode, wrong arguments, dates, names in French, each kind of failure, a change whose answer is lost, texts with hidden characters, a replaced or deleted token, and that no secret appears in an answer, a log, or a stream.

They do not call the real API, and they do not prove how an assistant behaves. The last part of the smoke test runs the server against the real API.

## Full browser smoke test

- **Command:** `./ops/smoke.sh`
- **Working directory:** the repository root
- **Prerequisites:**
  - Docker with Compose, running
  - Node 24 or later, and `npm --prefix frontend ci`
  - A Playwright browser, from `npm --prefix frontend exec -- playwright install chromium`. To use an installed Chrome instead, set `SMOKE_BROWSER=chrome`.
  - `curl`, `openssl`, and Python 3.12 or later
  - The packages of `cli/requirements-mcp.txt` in the `python3` of your `PATH`, for example in an active virtual environment. The script stops at once without them.
  - A free port 18080, or another port in `SMOKE_PORT`

The script builds the images and starts an isolated Compose project with its own database. It pairs a managing device, which gives each test a new pairing key. Playwright then runs `frontend/tests/*.spec.ts` through nginx, Ktor, and PostgreSQL. The script restarts the backend and the database, then runs the tests that check saved data. It then runs `week-start.spec.ts` alone, and `shopping-order.spec.ts` alone. In the first run, Playwright reports the restart tests and the tests of these two files as skipped.

Last, the script starts the backend again with an HTTPS origin, and runs `cli/tests/integration.py` against the HTTP address, as in production. It builds `nutrition` and runs it as a separate process. The test covers a managing key, pairing, every read, each kind of change, a conflict, an unknown name, a removed device, and that no output holds a secret. It also starts `nutrition mcp` as a client does. It lists the tools in both modes, and runs a read, a change, a refused change in read-only mode, an ambiguous name, a conflict, and a call after the removal of the device. Its steps depend on each other, so it stops at the first failure.

When it exits, the script removes its containers, network, and database volume. It does not remove the two images that it built, named `nutrition-smoke-<id>-backend` and `nutrition-smoke-<id>-frontend`.

The script uses `HOUSEHOLD_TIMEZONE` from `.env` if you set it there. If the value is not a valid timezone, the backend exits at startup and the smoke test fails. The script sets its own values for the other variables that Compose reads.

`interface.spec.ts` covers what all the screens share: phone navigation at 360 px, the theme, keyboard use of the meal dialog, failed requests, and unsaved input, also when another device changes the same data. It fails if a file in `src/screens/` has a form that its `changedElsewhere` list does not have, or if a test in that list no longer exists. `cook.spec.ts` replaces the wake lock of the browser, so it does not prove that a real screen stays on. `batches.spec.ts` also covers the automatic batch selection of the meal dialog. The unit tests of `batch-model.ts` cover the choice between several batches. `week-start.spec.ts` covers the first day of the week. It changes the week of the household that all the tests share, which would break the tests that run at the same time. It therefore runs alone, when `SMOKE_WEEK_START_CHECK` is set, and restores Monday after each test. `shopping-order.spec.ts` covers the order of the shopping list, by touch, with the mouse, and with the keyboard. This order also belongs to the household, so the file runs alone too, when `SMOKE_ORDER_CHECK` is set, and restores the default order after each test. The other files each cover one area of the product.

The smoke test does not cover browsers with HTTPS or with secure cookies. Only the command line is tested with the `Secure` cookie of an HTTPS origin. It also does not cover your other `.env` values, browsers other than Chromium or Chrome, on-screen keyboards, or an upgrade of existing data. After you change the recipe list of the meal dialog, check on a real phone that it stays above the keyboard. After you change the drag of the order dialog, try it on a real phone, because the touches of the test are simulated. The test does not compare screenshots or measure color contrast. Look at any visual change yourself, in both themes, on a wide screen and at 360 px. To save phone-sized screenshots during the run, set any of `SMOKE_SCREENSHOT` (recipes), `SMOKE_DEVICES_SCREENSHOT`, `SMOKE_PLANNER_SCREENSHOT`, `SMOKE_BATCH_SCREENSHOT`, `SMOKE_COOK_SCREENSHOT`, `SMOKE_COPY_SCREENSHOT`, `SMOKE_HISTORY_SCREENSHOT`, and `SMOKE_SHOPPING_SCREENSHOT` to an absolute file path.

## Where to add a test

For each new handler, guard, or special case, add a test that fails when you remove or break that code. Before you open the pull request, break the code once to see the test fail.

| What you want to test | Location | Notes |
| --- | --- | --- |
| Backend logic without a database | `backend/src/test/kotlin/nutrition/` | Add to the test file for that area, such as `PlannerTest.kt`. |
| SQL, migrations, or API routes | `backend/src/test/kotlin/nutrition/` | Add to the integration test file for that area, such as `ShoppingIntegrationTest.kt`. A new class must extend `PostgresIntegrationTest`, which has the shared helpers and the `postgres` tag. Without the tag, `./gradlew test` runs it. |
| Frontend logic without a page | `frontend/src/**/*.test.ts` | Put the test beside the module that it tests. |
| The command line without the application | `cli/tests/test_*.py` | Add to the test file of the module. `FakeServer` answers and records the requests. |
| The MCP tools without the application | `cli/tests/mcp_test.py` | Add each new change to `CHANGES`, and each new read to `READS`. |
| The command line or the MCP tools with the real API | `cli/tests/integration.py` | Use `TAG` in names, and dates in the week of `DAY`. |
| A user flow in the browser | `frontend/tests/*.spec.ts` | Files run in parallel against one shared household, so use names and dates that no other test uses. `recipe-history.spec.ts` plans meals from 800 days before today to 12 days after, so do not expect a week to stay empty if today can come near it. |

Base UI controls need the helpers in `frontend/tests/fixtures.ts`:

- `chooseOption` chooses from a select by visible text. Playwright's `selectOption` works only on native selects.
- `chooseRecipe` searches for a recipe in the meal dialog and chooses it. This field is a text input, so check it with `toHaveValue`.
- `confirmRemoval` answers a removal question. The page does not use browser dialogs.
- A number field is a text input, so find it with `getByRole('textbox')`. `getByLabel` also finds its **−** and **+** buttons, because their names contain the label.

To check data after the restart, include `survives a restart` in the test name. Skip the test unless `SMOKE_RESTART_CHECK` is set, as `recipes.spec.ts` does.

## Current gaps

- CI does not run `./ops/check-production.mjs`.
- A failed check on a pull request does not block the merge.
- There is no configured linter or formatter.
- `./gradlew test` excludes the PostgreSQL tests. Run `./gradlew integrationTest` separately.
