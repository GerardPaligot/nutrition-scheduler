# Roadmap

This document shows what is delivered, what comes next, and what is outside the first release. The [project scope](../../PROJECT_SCOPE.md) is the reference for product rules and acceptance checks. The milestone plans hold the detailed design of each step.

## Product steps

The steps follow the [implementation sequence](../../PROJECT_SCOPE.md#implementation-and-validation-sequence) in the project scope.

| Step | Status | Milestone plan |
| --- | --- | --- |
| 1. Household access and recipes | Delivered | [Milestone 1](../../MILESTONE_01.md) |
| 2. Weekly meal assignments | Delivered | [Milestone 2](../../MILESTONE_02.md) |
| 3. Cooking batches | Delivered | [Milestone 3](../../MILESTONE_03.md) |
| 4. Shopping list generation | Delivered | [Milestone 4](../../MILESTONE_04.md) |
| 5. Shopping list edits | Delivered | [Milestone 5](../../MILESTONE_05.md), [issue #21](https://github.com/GerardPaligot/nutrition-scheduler/issues/21) |

"Delivered" means that the code is in the repository and that automated tests cover the step. It does not mean that the running release includes the step.

## Other delivered work

- **Cooking mode** ([issue 26](https://github.com/GerardPaligot/nutrition-scheduler/issues/26)) shows a planned batch step by step, with its quantities already scaled. The [cooking mode rules](../../PROJECT_SCOPE.md#cooking-mode) define it.
- **Copying an earlier week** ([issue 23](https://github.com/GerardPaligot/nutrition-scheduler/issues/23)) starts a week from the meals of an earlier one. The [copy rules](../../PROJECT_SCOPE.md#copy-an-earlier-week) define it. Cooked batches now record their source recipe, which the list of recipes not eaten lately and the automatic batch selection also use.
- **Recipes not eaten lately** ([issue 24](https://github.com/GerardPaligot/nutrition-scheduler/issues/24)) helps a parent choose a meal from the household's own recipes. The [list rules](../../PROJECT_SCOPE.md#recipes-not-eaten-lately) define it.
- **Recipe search in the meal dialog** ([issue 36](https://github.com/GerardPaligot/nutrition-scheduler/issues/36)) finds a recipe by any part of its name. The [search rules](../../PROJECT_SCOPE.md#search-for-a-recipe) define it.
- **Shopping in the store** ([issue 22](https://github.com/GerardPaligot/nutrition-scheduler/issues/22)) adds ticks, added items, and store sections to the shopping list. The [rules for shopping in the store](../../PROJECT_SCOPE.md#shopping-in-the-store) define it.
- **Rounded quantities to buy** ([issue 34](https://github.com/GerardPaligot/nutrition-scheduler/issues/34)) shows whole counts, grams, and milliliters to buy in the shopping list. The [shopping list rules](../../PROJECT_SCOPE.md#shopping-list) define it.
- **Automatic cleanup of the cooking schedule** ([issue 35](https://github.com/GerardPaligot/nutrition-scheduler/issues/35)) deletes planned batches that have no meal and no fixed size, and hides finished cooked batches. The [cooking batch rules](../../PROJECT_SCOPE.md#cooking-batches) define it.
- **Automatic batch selection in the meal dialog** ([issue 38](https://github.com/GerardPaligot/nutrition-scheduler/issues/38)) uses a batch that already exists for the chosen recipe, so that leftovers are eaten. The [cooking batch rules](../../PROJECT_SCOPE.md#cooking-batches) define it.
- **Shopping list grouped by type of food** ([issue 45](https://github.com/GerardPaligot/nutrition-scheduler/issues/45)) recognizes the type of an ingredient or an added item from its name. The [rules for shopping in the store](../../PROJECT_SCOPE.md#shopping-in-the-store) define it.
- **First day of the week** ([issue 44](https://github.com/GerardPaligot/nutrition-scheduler/issues/44)) lets the household choose the day on which its week starts. The [rules for the first day of the week](../../PROJECT_SCOPE.md#first-day-of-the-week) define it.
- **Order of the shopping list** ([issue 46](https://github.com/GerardPaligot/nutrition-scheduler/issues/46)) lets a parent put the groups, and the items of each group, in the order of their path through the store. The [rules for shopping in the store](../../PROJECT_SCOPE.md#shopping-in-the-store) define it.
- **Command line** ([issue 53](https://github.com/GerardPaligot/nutrition-scheduler/issues/53)) lets the maintainer and trusted programs on the server read and change the plan without a browser. The [command line rules](../../PROJECT_SCOPE.md#command-line) define it.
- **Assistant** ([issue 54](https://github.com/GerardPaligot/nutrition-scheduler/issues/54)) lets the household's assistant read and change the plan through MCP tools, with a read-only mode. The [assistant rules](../../PROJECT_SCOPE.md#assistant) define it.

## Next product step

The five steps of the project scope are delivered, and so are the additions above. The maintainer chooses the next step from the [open issues](https://github.com/GerardPaligot/nutrition-scheduler/issues).

## Deployment

The application runs on the household's VPS. The [deployment guide](deployment.md) explains how to release, check, roll back, and restore it.

## Outside the first release

The [project scope](../../PROJECT_SCOPE.md#goal) excludes the following from the first release:

- nutrition tracking
- a permanent pantry inventory
- automated meal suggestions
- grocery ordering

## When to update this document

Update the roadmap when a step is delivered or when the maintainer changes the priorities.

- Before you mark a step as delivered, check it against the code and the tests.
- When a GitHub issue exists for planned work, link to it from that work's entry.
- When a milestone plan is written, link to it from the table.
- Before you add an idea that is not in the project scope, get the maintainer's approval.
