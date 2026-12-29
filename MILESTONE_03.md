# Milestone 3 — Cooking batches and leftovers

This milestone implements step 3 of the [project scope](PROJECT_SCOPE.md). Both parents can see what to cook and when, prepare a recipe once for several meals, and assign portions from a cooked batch to later meals.

## Planning a batch

- Create a batch from a meal in the weekly planner. Choose the cook date and link other meals that use the same recipe. A batch can supply a single meal or meals across multiple weeks. Existing meals can be linked without re-entering their diners or portions.
- Show batches by cook date and show which batch supplies each linked meal. The schedule [hides cooked batches that are finished](PROJECT_SCOPE.md#cooking-batches). A batch detail shows the linked meals, including those in other weeks. A parent can choose an existing cooked batch when adding a meal for leftovers.
- Default to automatic sizing. The planned yield equals the total portions assigned to the batch. Choose a fixed yield to cook a specific amount or set some aside. Editing, moving, or removing a meal recalculates totals without changing the other meals.
- Show planned or cooked yield, allocated portions, and the number unassigned. If allocations exceed the yield, show the shortage instead of a negative count. Flag any linked meal dated before the batch's cook date so the household can correct the plan.
- Let the user unlink or switch the batch for a single meal. A meal unlinked from a cooked batch needs a recipe, so that it still has a dish. The form [starts with the recipe of the batch](PROJECT_SCOPE.md#search-for-a-recipe). A planned batch with a fixed yield can be removed after its linked meals are reassigned or unlinked. An automatic batch is [deleted with its last meal](PROJECT_SCOPE.md#cooking-batches).

## From planned to cooked

- **Proposed rule.** The cook date can pass while a batch is still planned. Use **Mark cooked** to record the actual cook date and yield. Prefill the yield with the planned amount and let the parent correct it. Once cooked, the batch uses that recorded yield when calculating how many portions are unassigned.
- Planned batches use the current recipe. When marked cooked, save a snapshot of the recipe name, base yield, ingredient quantities and units, and planned portion count. Preserve the planned portion count as the basis for those ingredient quantities even if the actual yield differs.
- A cooked batch keeps the ID of its source recipe. [Copying a week](PROJECT_SCOPE.md#copy-an-earlier-week) uses it to plan that recipe again, the list of [recipes not eaten lately](PROJECT_SCOPE.md#recipes-not-eaten-lately) uses it to count the meals, and the meal dialog uses it to [select the batch automatically](PROJECT_SCOPE.md#cooking-batches). Later edits to the recipe never change the cooked batch. Its linked meals display the snapshot's dish name, and parents can schedule more servings from that batch without selecting a library recipe. Its unassigned count tracks allocations in the planner.

## Component changes

| Component | Work |
| --- | --- |
| PostgreSQL and Exposed | Add household-scoped batches and recipe snapshots. Let an assignment reference one source, either a recipe or a batch. Keep existing assignments recipe-based through the migration. Derive allocated portions from the linked assignments. |
| Ktor | Add batch reads and writes and extend assignment editing. Validate household ownership when linking a meal to a batch. An edited meal can move to a planned batch of another recipe. Guard batch and assignment edits with versions. Make linking and the transition to cooked transactional so concurrent edits cannot create an inconsistent snapshot. |
| Astro and TypeScript | Add a cook-date list, batch details and controls, and options to create or select a batch in the meal editor. Display date and portion warnings where parents can act on them. |
| Tests | Add unit tests for portion accounting and eligibility, PostgreSQL integration tests for migration and concurrent edits, and browser smoke tests using two accounts. |

## Implementation order

| Step | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Store batches and read the cook schedule | Add the migration, household-scoped batch data, and date-range reads. | Upgrade a populated Milestone 2 database. Both parents can still sign in, open recipes, and edit existing meals. A batch appears by its cook date even when its first serving falls in the following week. |
| 2. Create and link batches | Create a single-use batch or link multiple meals to one preparation. | Link four portions of bolognese on Monday and two on Wednesday. Moving Wednesday's meal to Thursday keeps its batch link. A meal linked from the following week contributes to the same batch total. |
| 3. Size batches and show warnings | Show automatic and fixed yields, allocated portions, and shortages. | The Monday and Wednesday meals require six automatic portions. Remove the two-portion meal and the automatic yield drops to four. For a fixed 12-portion batch, the same edit leaves eight unassigned portions. A fixed five-portion batch with six allocated shows a one-portion shortage. A serving before the cook date is flagged. |
| 4. Record cooking and serve leftovers | Mark a batch cooked and freeze its recipe snapshot and yield. | Mark a six-portion batch cooked with four portions allocated. Edit the saved recipe and confirm the cooked batch still shows its original details. Assign one portion in the following week and confirm the cooked yield is still six, with one portion unassigned. In a separate case, record five portions cooked against six allocated and verify the one-portion shortage. |
| 5. Verify shared use and persistence | Exercise batches, linked meals, and the existing planner with two sessions. | One account creates a batch and the other links a meal. Both see the updated allocations after reloading. An older edit cannot overwrite a newer change. After restart, the saved links and cooked snapshot can still be opened. |

## Milestone boundary

This milestone produces the cook schedule and the portion counts that shopping list generation will use in Milestone 4. Ingredient scaling, shopping list aggregation, and edits for what is on hand belong to the shopping list milestones.
