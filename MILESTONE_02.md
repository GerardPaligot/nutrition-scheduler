# Milestone 2 — Weekly meal planning

This milestone implements step 2 of the [project scope](PROJECT_SCOPE.md). It is complete when both parents can open the same week, assign recipes to the right people for lunch and dinner, and change one assignment independently of the rest of the plan.

## What the planner supports

- Open the current week by default. Navigate to previous and next weeks or return to the current week. The week is Monday through Sunday by default, and the [household can choose another first day](PROJECT_SCOPE.md#first-day-of-the-week). Resolve today in the household’s configured timezone, initially Europe/Paris, and store meal dates without a time of day.
- Show lunch and dinner for each day, with a layout that works on phones and desktops. Each slot can contain zero, one, or multiple assignments. Show the recipe, diners, and portions on each assignment.
- Add a recipe to any slot. Select diners individually or start with **Everyone**, **Parents**, or **Kids**. The shortcuts select the matching people at the time of editing. Saved assignments keep their explicit list of diners as the household changes.
- Default to one portion per diner, using the same rule for adults and children. Allow an explicit positive whole-number portion total. Adding or removing a diner updates the total until a parent changes it with **−**, **+**, or by typing. The total then stays the same. Setting it back to the number of diners makes it follow them again.
- Edit, move, or remove a single assignment. Moving it changes its date or meal slot and keeps its recipe, diners, and portion setting. The destination can already contain another assignment.
- Proposed default: allow a diner to appear in more than one assignment in a slot, such as when a shared side accompanies separate mains. Each assignment has its own portions.

## Component changes

| Component | Work |
| --- | --- |
| PostgreSQL and Exposed | Add a migration for meal assignments and their diner memberships. Store the household, date, slot, recipe, optional portion override, and edit version. Use a PostgreSQL date column and scope recipe and diner references to the household. Save an assignment and its diner membership together. |
| Ktor | Add a household-scoped endpoint to read one calendar week and endpoints to create, update, and remove assignments. Use the existing session and write protection. Validate dates, slots, recipe and diner ownership, at least one distinct diner, and positive portion overrides. Reject stale edits and removals using the saved version. |
| Astro and TypeScript | Add a **Planner** tab with week navigation and an assignment editor. Reuse the existing recipe list and household member data. Keep the selected week when editing. After a move to another week, offer to open the destination week. |
| Tests | Add Kotlin and TypeScript unit tests for week and portion rules. Add PostgreSQL integration coverage for the migration, ownership checks, and concurrent edits. Add local browser smoke tests for shared access, narrow layout, and the full weekly planning flow. |

## Implementation order

| Step | Deliverable | Acceptance check |
| --- | --- | --- |
| 1. Store and read assignments | Add the migration and protected week query. | Apply the migration to a database already used by milestone 1, then verify both logins, diners, and recipes still work. An empty week returns no assignments, and Sunday and the next Monday are returned in different weeks. |
| 2. Display the week | Render seven days and both meal slots. | Navigate across a month or year boundary. Verify that an empty week can be understood and navigated on both a phone-sized viewport and desktop. |
| 3. Add assignments | Select a recipe and diners, then save the automatic or overridden portion total. | Plan bolognese for everyone on Monday, two different dishes for parents and kids on Wednesday, and a solo lunch on Friday. Check that a group shortcut saves the individual diners and that two adults and two children default to four portions. |
| 4. Edit, move, and remove | Change the recipe, diners, and portions on one assignment. Move or remove it independently. | Override six portions, then return to automatic counting. Move Sunday lunch to the next Monday and confirm both weeks reflect the move. Remove one of the Wednesday assignments and confirm the other stays in place. |
| 5. Verify shared editing | Run the planning flow through two independent sessions and repeat the existing milestone 1 checks. | Create an assignment with one login and edit it with the second. Confirm the first sees the saved change on reload and a stale form cannot overwrite it. Reopen the week after restarting the app and verify the assignments persist. |

## Milestone boundary

The planner records what is served, who eats it, and how many portions are needed. Cooking dates, batch links, available leftovers, ingredient scaling, and shopping lists are covered by later milestones. Scheduling the same recipe twice in this milestone creates two independent meal assignments.
