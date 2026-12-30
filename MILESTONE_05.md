# Milestone 5 — Edit the shopping list

This milestone implements step 5 of the [project scope](PROJECT_SCOPE.md). It is tracked in [issue #21](https://github.com/GerardPaligot/nutrition-scheduler/issues/21). Either parent can enter what is already at home, so that the list from [milestone 4](MILESTONE_04.md) shows what is left to buy.

## Which list an entry belongs to

- One saved list exists for each household and date range. A different range is a different list, even when the two ranges overlap. An entry is therefore never counted in two lists. This confirms the identity proposed in the issue.
- The default list is the saved list of the current week. This is Monday through Sunday by default, and the [household can choose another first day](PROJECT_SCOPE.md#first-day-of-the-week). Opening the same dates through a custom range shows the same entries.
- Within a list, an entry belongs to an ingredient and its measurement family. A count and a weight of the same ingredient have separate entries.
- The backend creates the saved list with its first entry. Reading a list never writes.
- Only the entries are stored. The required quantities still come from the current plan on each request.
- When an ingredient is no longer required, its line disappears and its entry stays stored. The entry applies again if the ingredient returns to the same list.

An entry for each household and ingredient, without a date range, was the alternative. It was rejected because the same 300 g would reduce the purchases of two different weeks. That design needs the pantry inventory that the project scope excludes.

## How quantities are calculated

- The quantity to buy is `max(required − at home, 0)`. The backend subtracts the exact quantities and rounds only the result, with the [rounding rule of the project scope](PROJECT_SCOPE.md#shopping-list).
- A parent can enter a quantity at home in any unit of the same measurement family. The entry is shown in the unit that the parent chose.
- **Have enough** saves the exact required quantity as the quantity at home. A third of an onion is stored as one third, not as 0.334, so later demand is calculated correctly. For this reason, the database stores the numerator and the denominator of each quantity, in grams, milliliters, or counts.
- An entry is shown with all its decimals when it has at most six. Other quantities at home follow the display rule of milestone 4. Saving a form that the parent did not edit sends nothing, so a rounded quantity on screen never replaces the exact entry.
- Zero is a valid quantity at home. Negative quantities, text, and more than six decimal places are rejected.

## How two devices share a list

- Each entry has a version. A line without an entry has version 0. Every write sends the version that the device loaded, and the backend returns 409 when another device has saved since.
- Clearing an entry keeps its row and increments its version. If the row were deleted, versions would start again at 1, and an old form could overwrite a newer entry.
- **Have enough** also sends the required quantity on screen. The backend returns 409 when the plan has changed that quantity. Otherwise, a parent could credit food that they never saw on the list.
- A write to an ingredient that the list no longer requires returns 404. The same check rejects ingredients of another household.

## Component changes

| Component | Work |
| --- | --- |
| PostgreSQL | `V8__shopping_lists.sql` adds `shopping_lists`, unique for a household and a date range, and `shopping_list_at_home`, unique for a list, an ingredient, and a measurement family. |
| Kotlin | Subtract exact quantities, convert an entry to its base unit, and return the required quantity, the quantity at home, and the quantity to buy for each line. |
| Ktor | Extend `GET /api/shopping`. Add `PUT /api/shopping/at-home` to enter, correct, or clear a quantity, and `POST /api/shopping/have-enough`. Both writes return the updated line. |
| React | Show the three quantities on each line, with a form for the quantity at home and a **Have enough** button. |
| Tests | Unit tests for the calculation, PostgreSQL integration tests for storage and access, and Playwright tests for the workflow. |

## Implementation order

| Step | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Calculate the quantity to buy | Extend the ingredient calculation and its unit tests. | With 800 g required and 300 g at home, 500 g is left to buy. With 1 kg required, 700 g is left. An entry of 0.3 kg gives the same results. A credited third of an onion leaves nothing to buy. |
| 2. Save the entries | Add the migration and the two endpoints. | An entry survives a new request and is visible to a second device. It is absent from other ranges and other households. A stale save gets a 409, including after a clear. An entry applies again when its ingredient returns. |
| 3. Edit on the Shopping screen | Add the quantities, the form, and **Have enough**. | The pasta example and **Have enough** work after a plan change and a refresh. An invalid quantity shows a message and keeps the input. The screen fits a phone, a tablet, and a computer. |
| 4. Verify the workflow | Run the browser smoke test. | Entries survive a restart of the backend and the database. The existing workflows still pass. |

## Milestone boundary

This milestone does not keep a permanent pantry inventory, and cooking a batch does not subtract anything from the quantities at home. [Issue #22](https://github.com/GerardPaligot/nutrition-scheduler/issues/22) adds ticks, added items, and store sections to the saved list. The [project scope](PROJECT_SCOPE.md#shopping-in-the-store) describes them.
