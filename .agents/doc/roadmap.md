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
| 5. Shopping list edits | Next | Not written yet |

"Delivered" means that the code is in the repository and that automated tests cover the step. It does not mean that the running release includes the step.

## Other delivered work

- **Cooking mode** ([issue 26](https://github.com/GerardPaligot/nutrition-scheduler/issues/26)) shows a planned batch step by step, with its quantities already scaled. The [cooking mode rules](../../PROJECT_SCOPE.md#cooking-mode) define it.

## Next product step

Step 5 lets parents adjust the generated shopping list. It covers:

- the amount of each ingredient already at home
- the **Have enough** choice
- the quantity to buy
- adjustments that stay saved when the list is refreshed

The [shopping list rules](../../PROJECT_SCOPE.md#shopping-list) and the [milestone 4 boundary](../../MILESTONE_04.md#milestone-boundary) define the limits of this step.

## Other delivered features

These features are in the project scope but are not one of the five steps.

| Feature | Status | Issue |
| --- | --- | --- |
| Import a recipe from a link | Delivered | [Issue 25](https://github.com/GerardPaligot/nutrition-scheduler/issues/25) |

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
