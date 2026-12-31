# Agent and contributor guide

This application lets one household plan its lunches and dinners, schedule cooking batches, and generate a shopping list. It is private to that household. Both parents edit the same data from their own devices.

## Find the right document

| Document | Read it when |
| --- | --- |
| [Architecture](.agents/doc/architecture.md) | You change code, the database, the API, or the Compose services. It says where a change belongs and which rules the code must respect. |
| [Quality checks](.agents/doc/quality-checks.md) | You choose the checks for a change, add a test, or need to know what a check proves. |
| [Deployment](.agents/doc/deployment.md) | You release the application to the VPS, check it, roll it back, or restore its data. |
| [Roadmap](.agents/doc/roadmap.md) | You choose the next work, or need to know whether a feature is delivered. |
| [Project scope](PROJECT_SCOPE.md) | You add or change behavior that a user can see. It defines the product rules and the acceptance checks. |
| [README](README.md) | You set up the application locally or configure it for production. |
| [`write-spec` skill](.claude/skills/write-spec/SKILL.md) | You create a GitHub issue. |

## Repository layout

| Path | Content |
| --- | --- |
| `backend/` | Kotlin API with Ktor, and the PostgreSQL migrations |
| `frontend/` | React interface in TypeScript, built with Vite, and the browser tests |
| `cli/` | `nutrition` command in Python, for programs on the server, with its MCP server for an assistant, and its unit and integration tests |
| `ops/` | nginx configuration, smoke test, and production configuration check |
| `compose.yaml`, `compose.prod.yaml` | Services, and the changes to them for production |
| `MILESTONE_*.md` | Detailed design of each delivered product step |
| `.agents/doc/` | Architecture, quality checks, deployment, and roadmap |

## Main commands

Run these commands from the repository root. The README lists the [tools to install](README.md#run-the-tests) and the [first-time setup](README.md#run-locally-with-docker).

| Goal | Command |
| --- | --- |
| Start the application | `docker compose up --build -d` |
| Run the backend unit tests | `(cd backend && ./gradlew test)` |
| Install the frontend dependencies | `npm --prefix frontend ci` |
| Check the frontend types | `npm --prefix frontend run check` |
| Run the frontend unit tests | `npm --prefix frontend test` |
| Run the unit tests of the command line | `PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests` |
| Run the tests of the MCP server, after `python3 -m pip install --require-hashes -r cli/requirements-mcp.txt` in a virtual environment | `PYTHONPATH=cli/src python3 -m unittest discover -s cli/tests -p mcp_test.py` |
| Run the full browser smoke test | `./ops/smoke.sh` |

## Rules for every change

- Stay within the project scope. Ask the maintainer before you add behavior that it does not describe.
- Run the checks that the quality checks document lists for your type of change. If you cannot run one, say so in the pull request and give the reason.
- When you add behavior that a user can see, write in `PROJECT_SCOPE.md` also when it is not available, how it treats older data, and what else it changes. Do not leave such a rule only in a milestone, the architecture document, or the code.
- Before you open a pull request, search `README.md`, `PROJECT_SCOPE.md`, the `MILESTONE_*.md` files, and `.agents/doc/` for each function, table, test file, and feature that you changed. In the same pull request, correct every sentence that is now wrong or incomplete, including lists of uses and of what the tests cover.
- Never commit secrets, personal data, or household details. The repository is public.
