# Deployment

Use this guide to release the application to the VPS, check it, roll it back, or restore its data. The [architecture](architecture.md) describes the services, and the [README](../../README.md#production-configuration) lists the production variables.

A release is one Git commit. The `vps-app` tool on the VPS checks the commit, builds the images, and stops the containers that use the `postgres` volume. It then saves the volume and starts the new containers. If the start fails, it starts the last release that worked.

## Before you start

- **Get the maintainer's approval.** Releases, rollbacks, and restores all interrupt the application. Ask before each one, and always before the first release.
- **Open the private VPS workspace.** This repository is public, so it does not contain the SSH target, the hostname, or the network details. Read the safeguards of that workspace before you connect.
- **Use the `vps:app-release` skill.** It contains the `release.sh` script and explains the `vps-app` error messages.
- **Leave the release folder alone.** Do not run `docker compose` or edit files in `~/apps/nutrition` on the VPS.

The commands below use two variables. Set them in your shell, and do not commit their values.

```sh
target=USER@HOST                 # the SSH target from the VPS workspace
release=/path/to/release.sh      # scripts/release.sh in the vps:app-release skill
```

## Release a commit

1. Run the [quality checks](quality-checks.md) for the change, then run `./ops/check-production.mjs`.
2. Merge and push the commit, then check it out. `release.sh` only warns you if the commit is not pushed.
3. Read the current state. Stop if a container is unhealthy or if `vps-app` reports drift.

   ```sh
   ssh "$target" bin/vps-app status nutrition
   ```

4. Look for new migrations. Replace `CURRENT` with the `current` commit from step 3. If the command lists a file, read [Release a migration](#release-a-migration) before you continue.

   ```sh
   git diff --name-only CURRENT HEAD -- backend/src/main/resources/db/migration
   ```

5. Release the commit.

   ```sh
   "$release" "$target"
   ```

6. [Check the release](#check-a-release).

If the SSH connection drops, the release continues on the VPS. Run `status` before you do anything else.

### First release

The first release has no `current` commit, so skip step 4. It also has no earlier release to restore. If the start fails, `vps-app` leaves the containers as they are. Read `~/apps/nutrition/release.log` on the VPS, fix the cause in a new commit, and release that commit.

After the containers start, complete these steps once, before you check the release:

1. Activate the prepared route from the VPS workspace. Follow the runbook there, and check that the other applications still work.
2. Create the household. Replace the example name.

   ```sh
   ssh "$target" "docker exec nutrition-prod-backend-1 /app/bin/nutrition-scheduler provision 'My household'"
   ```

3. Within ten minutes, open the printed link on the computer that will manage the other devices, and choose **Pair device**. The link works once. Do not share it, because it gives access to the planner.
4. On that computer, open **Household** and choose **Pair a device**. Enter the key on the other device. Repeat for each device.

## Check a release

1. Run `status` again. It must show the released commit as `current`, three healthy containers, and no drift.

   ```sh
   ssh "$target" bin/vps-app status nutrition
   ```

2. Check that no container publishes a port. The output must not contain `->`.

   ```sh
   ssh "$target" "docker ps --filter label=com.docker.compose.project=nutrition-prod --format '{{.Names}} {{.Ports}}'"
   ```

3. Open the private address on two paired devices.
4. Save a recipe on one device, then reload the recipes on the other device. The recipe must appear.
5. Open the planner, cooking, and shopping screens.

After the first release and after each change to the route, also make these checks:

- In the browser developer tools, check that the `nutrition_device` cookie is marked `Secure` and `HttpOnly`.
- Open the private address from a network that is not allowed. The application must not load.

## Replace the managing device

Print a new link, and open it on the new managing device within ten minutes. Then remove the lost device on the **Household** screen.

```sh
ssh "$target" docker exec nutrition-prod-backend-1 /app/bin/nutrition-scheduler manager-key
```

## Install the command line

The [`nutrition` command](../../README.md#use-the-command-line) is not part of a `vps-app` release. A release or a rollback of the application does not change it.

1. [Release the application](#release-a-commit) first, with a commit that contains the command. An older release calls the device "Unknown device".
2. Check that the VPS has Python 3.12 or later.

   ```sh
   ssh "$target" python3 --version
   ```

3. Build the program from the same commit, and copy it.

   ```sh
   python3 cli/build.py
   ssh "$target" mkdir -p .local/bin
   scp cli/dist/nutrition "$target":.local/bin/nutrition
   ```

4. On the VPS, write the [settings](../../README.md#install-and-pair) in `~/.config/nutrition/config.toml`. `address` is `http://`, then `INGRESS_FRONTEND_ADDRESS`, then `:8080`. `origin` is `APP_ORIGIN`. Do not commit these values. Set the mode of the file to 600, or the program refuses it.
5. Create a key with **Pair a device** on the **Household** page. Run the command below and type the key. Never use a key from `manager-key`.

   ```sh
   ssh -t "$target" .local/bin/nutrition pair
   ```

6. Check that the **Household** page lists "Command line", and that a read works.

   ```sh
   ssh "$target" .local/bin/nutrition meal list
   ```

Whoever can read `~/.config/nutrition/token` on the VPS has the rights of a paired device. Install the program only for an account whose programs you trust. This also applies to an assistant with `nutrition mcp --read-only`, because the read-only mode is a limit of the program and not of the token.

To update the program, repeat step 3. The pairing stays. Update it when it shows one of these messages after a release of the application:

- "The application is newer than this program." appears before an edit or a removal, when the release added a field to that entry.
- "The application gave an answer that this program does not understand." appears in every command that reads the changed data, when the release removed or renamed a field, or added a new kind of value, such as a unit.

`nutrition mcp` also needs the packages of `cli/requirements-mcp.txt` in the Python that starts it. The VPS has no copy of this file, so copy it, then install the packages in a virtual environment. Do both again when an update of the program changes the file.

```sh
ssh "$target" mkdir -p .local/share/nutrition
scp cli/requirements-mcp.txt "$target":.local/share/nutrition/requirements-mcp.txt
ssh "$target" python3 -m venv .local/share/nutrition/venv
ssh "$target" .local/share/nutrition/venv/bin/python3 -m pip install --require-hashes -r .local/share/nutrition/requirements-mcp.txt
```

The `command` of the client is then `.local/share/nutrition/venv/bin/python3` in the home folder, written as a full path. [Connect an assistant](../../README.md#connect-an-assistant) explains the other settings. A server that is running keeps its old code after an update of the program, until its client starts it again.

To remove the program, first remove "Command line" on the **Household** page, which ends its access, and that of an assistant that uses it. Then delete the program and its folder.

```sh
ssh "$target" rm -r .local/bin/nutrition .config/nutrition
```

If you installed the packages of `nutrition mcp`, also delete their folder.

```sh
ssh "$target" rm -r .local/share/nutrition
```

## Roll back

A rollback starts the previous release. It does not change the data or the database schema, and it does not create a backup.

1. If the current release added a migration, read [Release a migration](#release-a-migration) first.
2. Roll back.

   ```sh
   ssh "$target" bin/vps-app rollback nutrition
   ```

3. [Check the release](#check-a-release).

A second rollback returns to the newer release. To run an older commit, check it out and release it.

## Release a migration

The backend applies new Flyway migrations when it starts. A rollback does not undo them, and neither does the automatic restore after a failed start. The older backend still starts, because Flyway ignores applied migrations that are newer than its own files. Its queries can then fail on the new schema, even though every container is healthy.

Before you release, check whether the current release can work with the new schema:

- **It can**, for example because the migration only adds a table or a nullable column. You can roll back normally.
- **It cannot**, for example because the migration renames or removes a column. Split the change if you can. First release code that no longer uses the column, then remove the column in a later release. If you cannot split it, agree with the maintainer that undoing the release loses every change made since.

A migration can also delete data, as `V11__delete_empty_batches.sql` does. The older backend still works, so you can roll back normally, but the rollback does not bring the deleted rows back. Only a restore of the backup does, and it loses every change made since. Agree on this with the maintainer before you release.

To undo a release whose schema the older code cannot use, [restore the backup](#restore-production-data) made just before that release. Then release the older commit.

If a migration itself fails, PostgreSQL undoes that migration, and `vps-app` starts the earlier release on the schema that it left. Migrations from the same release that succeeded before it stay applied.

## Backups

Each release saves the `postgres` volume before it starts the new containers. The first release saves nothing, because the volume does not exist yet.

The backups are in `~/security-backups/` on the VPS, in folders named `nutrition-prod-<UTC time>-<commit>`. The commit is the release that was about to start, so the folder holds the data from just before that release.

The backups contain household data, so keep them on the VPS. They do not protect against the loss of the VPS itself. `vps-app` never deletes them.

## Test a backup

This test restores a backup into a disposable PostgreSQL container without a network. It reads the backup and does not touch production data. Run the commands in one shell on the VPS.

1. Choose the backup. This command selects the latest one.

   ```sh
   backup=$(ls -d ~/security-backups/nutrition-prod-2*Z-???????????? | tail -n 1)
   image=$(docker inspect --format '{{.Config.Image}}' nutrition-prod-db-1)
   tar -tf "$backup/postgres.tar" > /dev/null && echo "$backup is readable"
   ```

2. Copy the backup into a new volume, and start PostgreSQL on it.

   ```sh
   docker volume create nutrition-restore-test
   docker run --rm -i --network none --user 0 -v nutrition-restore-test:/v "$image" \
     tar -xpf - -C /v < "$backup/postgres.tar"
   docker run -d --name nutrition-restore-test --network none --user postgres \
     -v nutrition-restore-test:/var/lib/postgresql/data "$image"
   until docker exec nutrition-restore-test pg_isready -h 127.0.0.1 -U nutrition; do sleep 1; done
   ```

3. Look for a recipe that you saved before the backup.

   ```sh
   docker exec nutrition-restore-test psql -U nutrition -d nutrition -c 'SELECT name FROM recipes ORDER BY name'
   ```

4. Delete the disposable container and its volume.

   ```sh
   docker rm --force nutrition-restore-test
   docker volume rm nutrition-restore-test
   ```

## Restore production data

> **Warning:** A restore deletes every change made since the backup. Get the maintainer's agreement first.

Run steps 1 to 4 in one shell on the VPS.

1. [Test the backup](#test-a-backup), then set its folder.

   ```sh
   backup=~/security-backups/FOLDER
   image=$(docker inspect --format '{{.Config.Image}}' nutrition-prod-db-1)
   ```

2. Stop the application.

   ```sh
   docker ps -q --filter label=com.docker.compose.project=nutrition-prod | xargs docker stop
   ```

3. Save the current data. Continue only if the last command prints `saved`.

   ```sh
   before=~/security-backups/nutrition-before-restore-$(date -u +%Y%m%dT%H%M%SZ)
   mkdir -m 700 "$before"
   (umask 077 && docker cp nutrition-prod-db-1:/var/lib/postgresql/data/. - > "$before/postgres.tar")
   tar -tf "$before/postgres.tar" > /dev/null && echo saved
   ```

4. Replace the content of the volume.

   ```sh
   docker run --rm -i --network none --user 0 -v nutrition-prod_postgres:/v "$image" \
     sh -c 'find /v -mindepth 1 -delete && tar -xpf - -C /v' < "$backup/postgres.tar"
   ```

5. On your computer, check out the commit to run, then release it with `"$release" "$target"`. Use the current commit to keep the same version. To undo a migration, use the commit that ran before it.
6. [Check the release](#check-a-release).
