# Family meal planner

A private meal planner for one household. The app covers device pairing, household members, a shared recipe library, weekly meal planning, cooking batches, and shopping lists. See the [project scope](PROJECT_SCOPE.md) and the shopping list milestones for [generation](MILESTONE_04.md) and [edits](MILESTONE_05.md).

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

Use JDK 17, Node 24 or later with npm, and Docker Compose. See [Quality checks](.agents/doc/quality-checks.md) to choose the checks for a change and to see what each one covers.

```sh
(cd backend && ./gradlew test)
npm --prefix frontend ci
npm --prefix frontend run check
npm --prefix frontend test
npm --prefix frontend exec -- playwright install chromium
./ops/smoke.sh
```

The smoke script starts an isolated Compose project on port 18080, pairs disposable devices, and tests in Chromium. It restarts Ktor and PostgreSQL and checks the saved recipe, meal, cooked batch, regenerated shopping list, quantity at home, tick, added item, and store section. Last, it runs the tests of the [first day of the week](PROJECT_SCOPE.md#first-day-of-the-week) and of the [order of the shopping list](PROJECT_SCOPE.md#shopping-in-the-store), each alone, because they change the week, or the order of the lists, of the whole household. It removes the test containers and their database volume at the end. Set `SMOKE_PORT` to use another port or `SMOKE_BROWSER=chrome` to use installed Chrome.

For the Ktor integration test, point `TEST_DATABASE_URL` to a PostgreSQL JDBC URL. Set `TEST_DATABASE_USER` and `TEST_DATABASE_PASSWORD` to an account with permission to create a schema in that database. Run `./gradlew integrationTest` from `backend/`. The test creates its own temporary schema.

Three checks run on each pull request. The backend check runs `./gradlew build` and `./gradlew integrationTest` against PostgreSQL 17. It fails if an integration test is skipped. The frontend check runs `npm ci`, `npm run check`, `npm test`, and `npm run build`. It also fails if a browser test copies the shared helpers, with `X-CSRF-Token` outside `fixtures.ts`, or `visibilitychange` outside `fixtures.ts` and `cook.spec.ts`. The smoke check runs `./ops/smoke.sh` in Chromium. When a check fails, its workflow run keeps the available test reports as artifacts, including Playwright traces for the smoke check.
