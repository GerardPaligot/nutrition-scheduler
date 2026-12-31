# Family meal planner

A private meal planner for one household. The app covers device pairing, household members, a shared recipe library, weekly meal planning, cooking batches, and shopping lists. A [command](#use-the-command-line) lets programs on the server read and change the same plan, and an [assistant](#connect-an-assistant) can do the same through MCP tools. See the [project scope](PROJECT_SCOPE.md) and the shopping list milestones for [generation](MILESTONE_04.md) and [edits](MILESTONE_05.md).

To change the code, start with the [agent and contributor guide](AGENTS.md). The [roadmap](.agents/doc/roadmap.md) shows what is delivered and what comes next.

## Run locally with Docker

1. Copy `.env.example` to `.env` and set `DATABASE_PASSWORD` to a local database password.
2. Start the application with `docker compose up --build -d`.
3. Create the household. The command prints a link that works once, for ten minutes.

   ```sh
   docker compose exec backend /app/bin/nutrition-scheduler provision "My household"
   ```

4. Open the link and choose **Pair device**. This browser now manages the other devices.
5. To add a device, open **Household** on the managing browser and choose **Pair a device**. Enter the key at [http://localhost:8080](http://localhost:8080) on the other device. A second browser profile counts as another device.

If you lose access to the managing browser, print a new link with `docker compose exec backend /app/bin/nutrition-scheduler manager-key`.

The local example binds the web entry point to loopback. Set `HOUSEHOLD_TIMEZONE` in `.env` if your planner should use a timezone other than Europe/Paris. Set `APP_BIND_ADDRESS` and `APP_ORIGIN` to match the address you intend to test from a second device. Use the exact public HTTPS origin for VPS hosting so the app issues secure cookies and the browser can keep the screen on in cooking mode. A second device on plain HTTP always shows the warning that its screen may turn off. PostgreSQL data lives in the Compose volume.

### Change the interface with live updates

The Compose frontend serves a built copy of the interface. To see each change as you save it, run the Vite development server instead. You need Node 24 or later.

1. Set `APP_ORIGIN=http://localhost:5173` in `.env`. The backend rejects writes from any other origin.
2. Start the application with `docker compose up --build -d`.
3. Start the development server. It sends `/api` requests to the address in `DEV_API_URL`.

   ```sh
   npm --prefix frontend ci
   DEV_API_URL=http://localhost:8080 npm --prefix frontend run dev
   ```

4. Open [http://localhost:5173](http://localhost:5173).

Before you use port 8080 in the browser again, set `APP_ORIGIN` back to its earlier value and run `docker compose up -d`.

## Use the command line

`nutrition` is a program for the maintainer, and for trusted programs on the server. It pairs like any other device and uses the same API as the interface. The [project scope](PROJECT_SCOPE.md#command-line) lists what it can and cannot do.

> **Warning:** Whoever can read the token file has all the rights of a paired device. The limits of the command exist only in the program, not on the server. The access lasts until a parent removes the device.

### Install and pair

You need Python 3.12 or later. Only `nutrition mcp` needs another package, see [Connect an assistant](#connect-an-assistant). The application must already run a release that contains this program, or the device is called "Unknown device".

1. Build the program. It is one file, `cli/dist/nutrition`.

   ```sh
   python3 cli/build.py
   ```

2. Copy the file to a folder of your `PATH`, such as `~/.local/bin/`.
3. Write the two settings in `~/.config/nutrition/config.toml`.

   ```toml
   address = "http://192.0.2.2:8080"
   origin = "https://meals.example.com"
   ```

   | Key | Environment variable | Value |
   | --- | --- | --- |
   | `address` | `NUTRITION_URL` | Where the program connects. It must be an internal address over HTTP. The program refuses a public address, because the token would travel unencrypted. |
   | `origin` | `NUTRITION_ORIGIN` | The `APP_ORIGIN` of the application, without a trailing slash. |

   The program refuses this file if your group or other users can write it, which is the default on some systems. Set its mode.

   ```sh
   chmod 600 ~/.config/nutrition/config.toml
   ```

   An environment variable replaces its key. If `XDG_CONFIG_HOME` is set, the folder is `$XDG_CONFIG_HOME/nutrition`.

4. On the managing browser, open **Household** and choose **Pair a device**. Then run the command below, and type the key.

   ```sh
   nutrition pair
   ```

The program reads the key from the standard input and refuses it as an argument, because other users of the server can see the arguments of a process. It saves its access in the file `token`, beside `config.toml`, with mode 0600. The device is called "Command line" on the **Household** page. To end the access, remove the device there.

The program refuses the key of a device that manages the others, from `provision` or `manager-key`. The server has then already created the device, so remove "Command line" on the **Household** page.

### Commands

| Command | Actions |
| --- | --- |
| `nutrition pair` | Pairs the program |
| `nutrition meal` | `list`, `add`, `edit`, `remove` |
| `nutrition batch` | `list`, `edit`, `cook`, `remove` |
| `nutrition recipe` | `list`, `show`, `lately`, `add`, `edit` |
| `nutrition member` | `list` |
| `nutrition shopping` | `list`, `add`, `edit`, `tick`, `untick`, `remove`, `at-home` |
| `nutrition mcp` | Offers the plan to an assistant, see [Connect an assistant](#connect-an-assistant) |

Add `--help` to a command to see its options. These are examples:

```sh
nutrition meal list --week 2027-01-05
nutrition meal add --date 2027-01-05 --slot dinner --recipe "Onion soup" --diner Alex Sam
nutrition meal add --date 2027-01-06 --slot lunch --recipe "Onion soup" --cook-date 2027-01-05 --everyone
nutrition meal edit 2027-01-05 dinner --slot lunch --portions auto
nutrition meal remove 2027-01-05 lunch
nutrition batch list --all
nutrition batch edit 12 --portions 6
nutrition batch cook 12 --date 2027-01-05 --portions 6
nutrition batch remove 13
nutrition recipe lately
nutrition shopping list --from 2027-01-04 --to 2027-01-10
nutrition shopping add Milk --amount "2 l" --section "Dairy and eggs" --from 2027-01-04 --to 2027-01-10
nutrition shopping edit Milk --no-amount --from 2027-01-04 --to 2027-01-10
nutrition shopping tick ingredient:12:mass --from 2027-01-04 --to 2027-01-10
nutrition shopping at-home Flour --amount "0.5 kg" --from 2027-01-04 --to 2027-01-10
nutrition shopping remove Milk --from 2027-01-04 --to 2027-01-10
```

- **Names.** Name a recipe, a member, or an entry of the shopping list by its complete name. Capital letters and accents do not matter. If no entry or several entries match, the command changes nothing and lists the possible matches. For recipes and members, you can also give the ID. For the shopping list, use the reference that `shopping list` shows, such as `item:7`.
- **Meals.** Name a meal by its date and slot. If the slot has several meals, use the ID.
- **Batches.** Name a batch by its ID. The date of `batch cook` must be today or earlier.
- **Shopping lists.** Each date range is another list, with its own ticks, added items, and amounts at home. Repeat the same `--from` and `--to` in each command for a list. Without them, a shopping command uses the list of the current week.
- **Results.** A change prints what was saved, and the earlier values, so that you can put them back.
- **Versions.** An edit sends the version that the command just read. To refuse a change if the data is not the version that you saw earlier, add `--seen-version N`.
- **JSON.** With `--json`, the standard output holds only JSON. `nutrition mcp` does not have this option. Messages and errors go to the standard error.

To edit a recipe, save it to a file, change the file, and send it back. The file holds the version that you read, so the command refuses an old file.

```sh
nutrition recipe show "Onion soup" --json > soup.json
nutrition recipe edit "Onion soup" --file soup.json
```

A new recipe has the same fields, without `id` and `version`. The units are `COUNT`, `G`, `KG`, `ML`, and `L`. Write a quantity as text.

```json
{
  "name": "Onion soup",
  "basePortions": 4,
  "ingredients": [
    { "name": "Onion", "quantity": "1.5", "unit": "KG" },
    { "name": "Egg", "quantity": "2", "unit": "COUNT" }
  ],
  "steps": ["Slice the onions.", "Cook them slowly."]
}
```

```sh
nutrition recipe add --file new-recipe.json
```

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Unexpected failure, or an answer that the program does not understand |
| 2 | Wrong command, value, or setting |
| 3 | Access refused: the program is not paired, or a parent removed it |
| 4 | Conflict: another device changed the data |
| 5 | The application cannot be reached |
| 6 | The change may have been saved. Check the plan before you try again. |
| 7 | No entry has this name, or several do |
| 130 | Stopped with Ctrl-C. A change that was already sent gives 6. |

With 2 to 5 and 7, the plan did not change. The program never sends a change twice by itself.

### Connect an assistant

`nutrition mcp` is an MCP server over the standard input and output. An assistant that can only use MCP tools can then answer "What are we eating tonight?", or change the plan when a parent asks. The [project scope](PROJECT_SCOPE.md#assistant) lists what it can and cannot do.

> **Warning:** `--read-only` is a limit of the program only. The token file still gives all the rights of a paired device, so an assistant that can read files or run commands is not limited by it. A recipe that comes from a website can also hold text that tries to influence an assistant. The tools mark it as data, but cannot prevent this. On a shared screen, use `--read-only`.

1. [Install and pair](#install-and-pair) the program. The server uses the same access and the same settings as the commands.
2. Install the packages in a virtual environment, from the root of this repository. The other commands work without them.

   ```sh
   python3 -m venv /path/to/venv
   /path/to/venv/bin/python3 -m pip install --require-hashes -r cli/requirements-mcp.txt
   ```

3. Add the server to the settings of the client. Many clients use this format. `command` is the Python that has the packages. The addresses are examples, and you can leave out `env` if `config.toml` holds them.

   ```json
   {
     "mcpServers": {
       "meals": {
         "command": "/path/to/venv/bin/python3",
         "args": ["/path/to/nutrition", "mcp", "--read-only"],
         "env": {
           "NUTRITION_URL": "http://192.0.2.2:8080",
           "NUTRITION_ORIGIN": "https://meals.example.com"
         }
       }
     }
   }
   ```

   With `--read-only`, the server offers only the reads and refuses every change. Remove `"--read-only"` to also offer the changes.

| Kind | Tools |
| --- | --- |
| Reads | `get_week`, `list_batches`, `list_recipes`, `get_recipe`, `list_recipes_by_last_eaten`, `list_members`, `get_shopping_list` |
| Additions | `add_meal`, `add_recipe`, `add_shopping_item` |
| Edits | `edit_meal`, `edit_batch`, `cook_batch`, `edit_recipe`, `edit_shopping_item`, `tick_shopping_entry`, `set_amount_at_home` |
| Removals | `remove_meal`, `remove_batch`, `remove_shopping_item` |

The reads carry the MCP mark "read-only". The edits and removals carry the mark "destructive", because they replace or delete a value. A client can use these marks to ask a person first.

The client starts and stops the server. If you start it in a terminal, it waits for messages. Close its input with Ctrl-D to stop it, because Ctrl-C alone waits for that.

## Production configuration

`vps-app` releases one Git commit of this repository. `vps-app.json` lists the files to send, the Compose files, and the volume to back up. `compose.prod.yaml` changes `compose.yaml` for production. It publishes no port, and a private reverse proxy reaches the frontend through an internal ingress network.

To release, check, roll back, or restore the application, follow the [deployment guide](.agents/doc/deployment.md).

Set these variables in the `.env` file of the `vps-app` state folder. A release stops if one is missing.

| Variable | Value |
| --- | --- |
| `DATABASE_PASSWORD` | Password of the PostgreSQL account |
| `APP_ORIGIN` | Exact public HTTPS origin, without a trailing slash |
| `INGRESS_SUBNET` | Subnet of the ingress network, in CIDR notation |
| `INGRESS_GATEWAY` | Gateway address in that subnet |
| `INGRESS_FRONTEND_ADDRESS` | Fixed address of the frontend in that subnet |

The three ingress values must match the `vps-app` approval of this application.

Check the production configuration with Node 24 and Docker Compose. The command uses placeholder values and does not read your `.env` file.

```sh
./ops/check-production.mjs
```

## Run the tests

Use JDK 17, Node 24 or later with npm, Python 3.12 or later, and Docker Compose. See [Quality checks](.agents/doc/quality-checks.md) to choose the checks for a change and to see what each one covers.

```sh
(cd backend && ./gradlew test)
PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests
python3 -m venv .local-runtime/mcp
. .local-runtime/mcp/bin/activate
python3 -m pip install --require-hashes -r cli/requirements-mcp.txt
PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests -p mcp_test.py
npm --prefix frontend ci
npm --prefix frontend run check
npm --prefix frontend test
npm --prefix frontend exec -- playwright install chromium
./ops/smoke.sh
```

The virtual environment holds the packages of the [MCP server](#connect-an-assistant). The MCP tests and the smoke script need them. The other tests of the command line do not.

The smoke script starts an isolated Compose project on port 18080, pairs disposable devices, and tests in Chromium. It restarts Ktor and PostgreSQL and checks the saved recipe, meal, cooked batch, regenerated shopping list, quantity at home, tick, added item, and store section. Then it runs the tests of the [first day of the week](PROJECT_SCOPE.md#first-day-of-the-week) and of the [order of the shopping list](PROJECT_SCOPE.md#shopping-in-the-store), each alone, because they change the week, or the order of the lists, of the whole household. Last, it gives the backend an HTTPS origin and tests the [command line](#use-the-command-line) and its MCP server over HTTP. It removes the test containers and their database volume at the end. Set `SMOKE_PORT` to use another port or `SMOKE_BROWSER=chrome` to use installed Chrome. For example, to use port 18081:

```sh
SMOKE_PORT=18081 ./ops/smoke.sh
```

For the Ktor integration test, point `TEST_DATABASE_URL` to a PostgreSQL JDBC URL. Set `TEST_DATABASE_USER` and `TEST_DATABASE_PASSWORD` to an account with permission to create a schema in that database. Run `./gradlew integrationTest` from `backend/`. The test creates its own temporary schema.

Five checks run on each pull request. The file length check fails if a source or test file has more than 800 lines. The backend check runs `./gradlew build` and `./gradlew integrationTest` against PostgreSQL 17. It fails if an integration test is skipped. The frontend check runs `npm ci`, `npm run check`, `npm test`, and `npm run build`. It also fails if a browser test copies the shared helpers, with `X-CSRF-Token` outside `fixtures.ts`, or `visibilitychange` outside `fixtures.ts` and `cook.spec.ts`. The command line check runs the unit tests and the build of `nutrition`, then installs the packages of the MCP server and runs its tests, with Python 3.12 and 3.14. The smoke check runs `./ops/smoke.sh` in Chromium. When a check fails, its workflow run keeps the available test reports as artifacts, including Playwright traces for the smoke check.
