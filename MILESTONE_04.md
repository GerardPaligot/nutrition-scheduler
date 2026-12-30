# Milestone 4 — Generate the shopping list

This milestone implements step 4 of the [project scope](PROJECT_SCOPE.md). Either parent can choose a date range and see the total ingredients required for the batches the household plans to cook.

## Which batches count

- The Shopping screen defaults to the current week of the household. This is Monday through Sunday by default, and the [household can choose another first day](PROJECT_SCOPE.md#first-day-of-the-week). Both the start and end dates are included. The user can choose a single day or a range spanning several weeks.
- Include each planned batch once, according to its cook date. Include its full planned yield even if some servings fall outside the selected dates. Cooked batches and meals served from their leftovers are excluded because the cooking has already happened.
- Use the latest recipe for each planned batch. Use the assigned portion total for an automatic batch and the fixed yield for a fixed batch. A fixed batch that is short of its assigned portions contributes the ingredients for the amount planned to cook. Surface that shortage beside the contributing batch. An automatic batch without meals does not exist, because it is [deleted with its last meal](PROJECT_SCOPE.md#cooking-batches).
- Proposed workflow for meals without a batch. Flag them separately by serving date with a link back to the planner. Creating a batch supplies the cook date and adds its ingredients when that date is in the shopping range.

## How quantities are calculated

- Multiply each recipe ingredient quantity by `planned batch portions ÷ recipe base portions`. Adult and child portions have equal weight in the count carried from the planner.
- Group by the shared ingredient ID and measurement family. Use grams for mass, milliliters for volume, and counts for discrete items. Convert kilograms to grams and liters to milliliters before summing. Keep a count and a weight for the same ingredient on separate lines.
- Keep fractional quantities through scaling and aggregation and round only the displayed total when necessary. The proposed display rule uses up to three decimal places and rounds up when additional digits would otherwise understate the total. The quantity to buy, which milestone 5 adds, follows the [rounding rule of the project scope](PROJECT_SCOPE.md#shopping-list) instead. Prefer kilograms or liters when the exact total reaches 1,000 grams or milliliters. Preserve the ingredient and measurement-family key so Milestone 5 can attach on-hand adjustments to the right line.
- Show ingredients and their required quantities, along with the contributing batches and any exclusions that need action. Reloading or selecting **Refresh list** recalculates the list from the current plan. Both parents see the same results for the same range.

## Component changes

| Component | Work |
| --- | --- |
| PostgreSQL and Exposed | Read planned batches, linked meal allocations, recipe yields, and ingredient lines from a consistent household snapshot. Reuse the existing batch sizing rules and ingredient identities. |
| Kotlin | Add a calculation that scales, converts, and aggregates recipe ingredients. Keep full precision through summation, including when scaling produces a repeating decimal. |
| Ktor | Provide a household-scoped, read-only shopping list endpoint with a validated inclusive date range, ingredient totals, contributing batches, and unbatched-meal notices. |
| Astro and TypeScript | Add a Shopping tab with date inputs, the generated list, refresh, and links back to the relevant batch or planner week. Show an empty state when there are no ingredients to add. |
| Tests | Add backend and frontend unit tests, PostgreSQL integration tests, and local browser smoke tests through both parent accounts. |

## Implementation order

| Step | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Select the cooking inputs | Read eligible batches and resolve their planned yields. | Include batches cooked on each range boundary. Exclude already-cooked batches and include a planned batch serving into the following week once. Flag a recipe-only meal separately. A fixed batch with six portions allocated and five planned contributes five portions and reports a shortage of one. |
| 2. Scale and combine quantities | Implement the ingredient calculation and its unit tests. | A six-portion bolognese batch gives 400 g of pasta, half an onion, and 1½ diced vegetables. A 12-portion batch split across meals gives 800 g of pasta once. Add a separate 200 g pasta requirement and get 1 kg. Verify g with kg, ml with L, and separate count and mass lines. Three one-third contributions total one before display rounding. |
| 3. Expose and display the list | Connect the read-only endpoint to the Shopping screen. | Both accounts can generate the same list. A reversed date range gets a validation error. An empty range shows the empty state. Check the date controls and result on desktop and a phone-sized screen. |
| 4. Verify the weekly workflow | Exercise plan changes, refresh, and the existing planner with local smoke tests. | Moving a serving to another day without changing its portions or batch leaves the list unchanged. Changing the number of portions or editing the recipe updates the list after refresh. Marking the batch cooked removes its ingredients. Existing recipes and meal and batch workflows still pass their smoke tests. |

## Milestone boundary

This milestone calculates what the plan requires. Milestone 5 adds quantities already at home, **Have enough**, quantities to buy, and saved shopping-list adjustments.
