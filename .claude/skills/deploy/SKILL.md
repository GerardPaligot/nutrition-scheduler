---
name: deploy
description: Release the latest version of main to the live website, or show what is waiting to be released. Use when the user asks to deploy, release, ship or update the website, or asks why a merged change is not visible.
---

# Deploy the website

A merge does not update the website. A release does, and it interrupts the website for a short time. Release only when the user asks for it in this conversation. `/deploy` is such a request. A question about the live version is not: use only `--check`.

1. Run `./ops/deploy.sh --check`. It shows the live version, the waiting changes and any database change. It changes nothing.
2. If it stops, explain the reason to the user. Do not work around it.
3. If it reports a database change, read "Release a migration" in `.agents/doc/deployment.md` on `origin/main`. Explain the effect on a rollback, and ask the user before you add `--with-migrations`.
4. Run `./ops/deploy.sh`. Allow up to ten minutes. If the connection drops, the release continues on the VPS: run `--check` before anything else.
5. Open the live address and check that the page loads. The address is in the private VPS workspace.
6. Tell the user which version is live, what changed, and what you could not check.

To roll back, follow `.agents/doc/deployment.md`, and only when the user asks.

This repository is public. Never write the SSH target or the address in a file, a commit or an issue. The target is in the local Git configuration, under `nutrition.deployTarget`.
