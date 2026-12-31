# Family meal planner

## Goal

Plan a household’s lunches and dinners for the week, see who is eating each dish and when to cook it, and generate a shopping list that reflects both the planned portions and the ingredients already available at home.

The first release covers one household, its recipe library, a weekly planner, reusable cooking batches, and editable shopping lists. Nutrition tracking, a permanent pantry inventory, automated meal suggestions, and grocery ordering are outside this release.

The frontend and backend will be hosted on the household’s VPS. Both parents can open and edit the same household data from separate devices. Access is private to the household. There are no accounts. Each device is paired once, with a key from the device that manages the others. A trusted program on the server can be such a device, through the [command line](#command-line). An [assistant](#assistant) can use the access of that program.

## Functional scope

### Household and weekly planner

- Set up the household members and identify adults and children. The planner offers Everyone, Parents, and Kids as shortcuts, alongside individual selection.
- If another device changed a member after a parent started to edit it, the save is refused and keeps what the parent typed. The parent can then reload the member. This applies to all members, also those added earlier.
- Plan lunches and dinners. A slot can be empty, contain a meal shared by the household, or contain multiple assignments for different diners. A meal can also be assigned to a single person.
- Each assignment specifies the date, lunch or dinner, recipe, diners, and total portions.
- The total starts with one portion per selected diner. It follows the diners until a parent changes it. Until then, it is empty while no diner is selected, and saving asks for a diner.
- A parent changes the total with **−** and **+**, or types it. The **−** button never goes below 1, and is not available while the total is empty. An empty total, or one that is not a positive whole number, is refused.
- After a parent changes the total, it stays the same when the diners change. If the parent sets it back to the number of selected diners, it follows them again. The meal dialog does not show whether a total was set by hand.
- These rules also apply to meals saved earlier. A total that was set by hand stays, and a total that followed the diners still follows them.
- Count adult and child portions equally for ingredient scaling. Portions from a batch can be assigned to any combination of adults and children.
- Edit or move one assignment independently of other assignments, including those served from the same batch.

### First day of the week

- On the **Household** page, a parent chooses the day on which the week starts, with **Week starts on**. Any of the seven days is possible. The setting belongs to the household, so it applies to every paired device, and any of them can change it.
- The week starts on Monday until a parent chooses another day. This applies to new households and to households from before this setting.
- The planner, the cooking schedule, the previous and next week buttons, [the copy of an earlier week](#copy-an-earlier-week), and the default dates of the shopping list all use this week. With a Sunday start, the current week on Sunday 3 January 2027 is 3 to 9 January. A link to a date opens the week that contains the date.
- Today still follows the household time zone.
- Another first day never changes, moves, or deletes a meal, a batch, or a saved shopping list.
- A [shopping list](#shopping-list) belongs to its exact dates. After a change, the default list therefore covers other dates and is a different list, without the ticks, added items, and amounts at home of the earlier one. The setting says so. To open the earlier list, a parent chooses its dates.
- If another device changed the setting after a parent started to edit it, the save is refused and keeps the choice of the parent. The parent can then reload the setting.
- The other device uses the new week when it returns to the page or refreshes. An open meal form and an open copy dialog stay open. Unsaved input of a batch stays too, and shows in the week that now contains its cook date. If the default shopping list changes to other dates, unsaved input in the earlier list is dropped, as when a new week starts.
- A different setting for each device, weeks of another length, and a separate shopping day are not included.

### Search for a recipe

- The **Recipe** field of the meal dialog is also a search field. It opens a list of every recipe of the household, in alphabetical order. Typing keeps the recipes whose name contains each typed word, in any order. Capital letters and accents do not matter.
- The meal keeps its recipe until a parent chooses another one from the list. Typed text alone is never saved. When a parent leaves the field without a choice, it shows the name of the chosen recipe again, or stays empty if there is none. Emptying the field does not remove the recipe.
- When no recipe matches, the list says so and the recipe of the meal does not change.
- Escape closes the list first, and then the dialog. Enter chooses the highlighted recipe, or opens the list. In this field, it never saves the meal.
- On a touch screen, the dialog opens without selecting the field, so that the on-screen keyboard does not cover the form.
- The search is not available while the meal uses a cooked batch that a parent chose, or that was saved with the meal, because the batch sets the recipe. It stays available when the application [selected the batch automatically](#cooking-batches). Recipes and meals saved earlier need no change.
- When a parent changes a saved meal from its cooked batch to **No batch**, the **Recipe** field returns with the recipe that the batch came from. It is empty if no recipe matches the batch.
- When a parent chooses another recipe, the **Cooking batch** field [selects a batch of that recipe](#cooking-batches), or **No batch** if none matches.
- Search by ingredient, tags, and favorites are not included. The recipe library page has no search.

### Copy an earlier week

- From the planner, a parent can copy the meals of an earlier week to the week on screen. The application first shows the meals that it will copy, and the parent can leave some out. Nothing is saved before the parent confirms.
- A copied meal keeps its weekday, its slot, its recipe, its diners, and its edited portion total.
- The meals already in the target week do not change. A copied meal is added beside a meal in the same slot, and the preview shows which slots already have a meal.
- When several copied meals shared a batch, their copies share one new planned batch. Its cook date moves by the same number of days as the meals, and it keeps a fixed size. It supplies only the copied meals. A meal without a batch is copied without a batch.
- A copied batch uses the current version of the recipe. The earlier week and its batches do not change.
- A cooked batch records the recipe that it came from. A batch cooked before the application recorded this is matched to a recipe with the same name. If no recipe has that name, the preview says that the meal cannot be copied, and why. The fixed size of such a batch is unknown, so its copy follows the portions of the copied meals.
- The copy saves every selected meal, or none.
- Named week templates, automatic repetition, and copying a single day are not included.

### Recipes not eaten lately

- While planning a meal, a parent can open the list **What haven't we eaten lately?** and choose a recipe from it. The choice fills in the recipe of the meal and [selects a batch](#cooking-batches), like a choice in the **Recipe** field. Nothing is saved before the parent saves the meal. The list is available in the same cases as the [recipe search](#search-for-a-recipe).
- The list has every recipe of the household. It starts with the recipe eaten longest ago, and each recipe shows when it was last eaten, such as "5 weeks ago". Recipes that were never planned are in a separate group, **Never planned**.
- A recipe counts as eaten on the date of its most recent meal, today or earlier. The cook date does not count. Today follows the household time zone. The application does not know whether a planned meal was really eaten, so every past meal counts.
- A recipe that is planned for a later date shows the nearest of these dates, so that it is not planned twice by accident. A recipe that has only later meals shows "Not eaten yet", after the recipes that were eaten.
- Meals without a batch, from planned batches, and from cooked batches all count. A batch cooked before the application recorded its recipe is matched to a recipe with the same name. Its meals are ignored if no recipe has that name.
- This list is not an automated suggestion. It only sorts the household's own recipes, and a parent always chooses. Recipes from outside the library, ratings, a history for each person, and automatic planning of a week are not included.

### Recipe library

- Create and edit household recipes with a name, base portion yield, ingredient quantities and units, and ordered preparation instructions.
- Use a shared ingredient identity across recipes so the shopping list can combine quantities for the same ingredient.
- Scale each quantity by `batch portions ÷ recipe base portions`. Keep fractional quantities, such as half an onion, when calculating and combining ingredients.
- Support count-based ingredients such as carrots, zucchini, onions, and diced vegetables. A count requires only a number.
- Validate that the recipe yield and quantified ingredients are greater than zero. Convert compatible units, such as grams and kilograms. Keep incompatible units on separate lines unless a conversion for the ingredient is defined.

### Cooking batches

- A batch is one preparation of one recipe on a chosen cook date. It can supply a single meal or several lunches and dinners on different days, including across a week boundary.
- Show the cook date, linked servings, and portions available. Flag a serving scheduled before its batch’s cook date.
- Start with a batch size that follows the total assigned portions. Allow a fixed size when the household wants to prepare extras. A fixed batch keeps its planned size when assignments change, and any unassigned portions remain available for another meal.
- Flag assignments that exceed the capacity of a fixed batch so the shortage is visible.
- Store past batches independently of the saved recipe, with the recipe name and ingredient quantities used for the batch. Editing the saved recipe leaves the historical batch intact.
- When a parent chooses a recipe for a meal, the **Cooking batch** field selects a matching batch of that recipe. A cooked batch comes first, then a planned batch. Among several of the same kind, the one with the latest cook date is selected. If they have the same date, the newest is selected.
- A batch matches when its cook date is on or before the date of the meal. A cooked batch, or a planned batch with a fixed size, also needs enough unassigned portions for the meal. While the total of the meal is empty, one portion is enough. A planned batch without a fixed size always has enough. There is no age limit on a cooked batch.
- The meal dialog says when a batch was selected automatically. The parent can choose another batch, **No batch**, or **Plan a new batch**. Nothing is saved before the parent saves the meal.
- Until the parent chooses a batch option, a change to the recipe, the date, or the portions updates the selection. When no batch matches, the field shows **No batch**. After the parent chooses an option, it stays until they choose another recipe. An option chosen before the first recipe of a new meal also stays.
- Opening a saved meal never changes its batch, also when it was saved without one. Its batch counts as the choice of the parent, so a batch is selected only after the parent chooses another recipe. The portions that the meal already has in a batch count as available to it.
- This selection also applies to older batches. A batch cooked before the application recorded its recipe is matched to the newest recipe with the same name. If no recipe has that name, the batch is never selected automatically, but a parent can still choose it.
- The selection needs the current list of batches. If the application cannot load it when the dialog opens, it selects no batch, and the parent can still choose one.
- The application never adds a batch to a saved meal that the parent does not edit. Splitting a meal between two batches is not included. [Copying an earlier week](#copy-an-earlier-week) does not use this selection.
- A planned batch without a fixed size is deleted when it has no meal left. This happens when its last meal is removed, moved to another batch, or changed to no batch, and when a parent removes the fixed size of a batch without meals. The deletion is part of the same save. If the save fails, the batch and its meals stay as they were.
- A planned batch with a fixed size stays when its last meal is removed, because it still has portions to assign. A parent can remove it by hand. A cooked batch is never deleted.
- The cooking schedule hides a cooked batch when it has no unassigned portion and all its meals are before today. Today follows the household time zone. The batch stays visible while a meal is planned for today or later. When all batches of a week are hidden, the schedule says so.
- A hidden batch keeps its data. Its meals stay in the planner with their warnings about missing portions, and they still count in the list of recipes not eaten lately. Its week can still be copied. The link from a meal to its hidden batch opens the batch. If the batch gets portions back, for example after a past meal is removed, the schedule shows it again.
- Both rules also apply to older batches. Planned batches without a fixed size that were already empty are deleted when this change is released, and this cannot be undone.
- A list of the hidden batches, and the automatic deletion of batches that still have portions, are not included.

### Cooking mode

- **Start cooking** opens a planned batch on its own screen. A cooked batch does not offer it.
- Show the recipe name, the planned portions, the ingredients scaled to the batch, and the preparation steps. Amounts written inside the text of a step are not scaled, and the screen says so when the batch and the recipe have different portions.
- Highlight the current step in large text. Large buttons move to the next or previous step.
- Let the parent tick ingredients and steps. The ticks and the current step stay on that device and never change the household data. An edited recipe clears them. A change to the batch or its meals clears only the ingredient ticks, because the quantities can differ.
- Keep the screen on while the cooking screen is visible. Say so when the browser cannot do this.
- After the last step, lead to **Mark cooked**. The parent still confirms the date and the yield, so nothing is marked cooked automatically.

### Shopping list

- Generate a list for a selected range of cook dates. Count each batch in that range once, including all portions being prepared in that batch.
- Sum scaled quantities for the same ingredient in compatible units. Show each line’s required quantity, amount already available at home, and quantity to buy.
- Let the user enter an amount already available or choose **Have enough**. The quantity to buy is `max(required − already available, 0)`, rounded up.
- Round the quantity to buy up to a whole count, gram, or milliliter, because nobody can buy 0.75 of a lemon. For example, 0.75 becomes 1, 466.667 g becomes 467 g, and 2 stays 2. Nothing to buy stays 0. From 1 kg or 1 l, the list shows kilograms or liters with up to three decimals, such as 1.25 kg.
- Round only once, after the batches are added together and the amount at home is subtracted. Two batches that need 0.75 of a lemon each give 2 to buy. Two batches that need 0.5 each give 1.
- The rounding changes only the quantity to buy. The required quantity, the amount at home, and the quantities of recipes, batches, and the cooking mode keep their fractions. The quantity of an item that a parent adds stays as typed. Package sizes, such as a 1 kg bag of flour, are not considered.
- Save these edits with the shopping list for the selected date range. Another range is another list, with its own amounts already available. If the user changes the plan and refreshes the list, keep the amount already entered and recalculate the quantity to buy. **Have enough** credits the current required quantity, so additional demand can show up on a later refresh.

### Shopping in the store

- A parent can tick and untick each item of the list. A ticked item stays in its place and looks different from the items that remain to buy.
- The ticks are saved with the list for the selected date range. The other device shows them when it returns to the page or refreshes the list. The application does not poll.
- A tick covers the rounded quantity to buy at that moment. If the plan or the amount at home later raises the quantity to buy above it, the item is no longer ticked. A smaller or equal quantity keeps the tick. If the quantity to buy later falls back to the ticked quantity or less, the item is ticked again.
- For example, a parent ticks 2 lemons when the plan needs 1.25. The tick stays when the plan needs 1.75, because 2 are still enough. It goes when the plan needs 2.25.
- A tick that was saved before the list rounded its quantities covers its quantity rounded up. An earlier tick for 1.25 lemons therefore covers 2.
- When a parent changes the amount at home and the item stays ticked, the tick covers the new quantity to buy. After **Have enough**, any additional demand therefore removes the tick.
- If a tick cannot be saved, the item says so and keeps its earlier state.
- A parent can add an item that no recipe contains, such as milk or dish soap, with an optional quantity. They can edit it, tick it, and remove it. An added item belongs to the list for its date range. Changes to the plan never remove it, and its quantity is never combined with the ingredients of recipes.
- The list groups its items by type of food, without any preparation. The types are Fruit and vegetables, Meat and fish, Dairy and eggs, Bakery, Pasta, rice and grains, Canned goods and sauces, Spices and condiments, Frozen food, Drinks, Household products, and Other.
- The application recognizes common French and English names. Capital letters, accents, ligatures, and simple plurals do not matter, and the more specific name wins. Only the last accent of "pâté" matters, because it tells it from "pâtes". A word for frozen or canned food, such as "surgelé" or "canned", decides before any food name, so "Haricots verts surgelés" go to Frozen food. A name that it does not recognize goes to **Other**. The recognition runs inside the application and calls no external service.
- A parent can choose another section for an ingredient or an added item: a type, or any other name, such as "Baby". The application never replaces this choice, also when it is **Other** and when a later release recognizes more names.
- When a parent clears the section, their choice is removed and the application recognizes the type again.
- Ingredients and items saved before this feature are grouped in the same way. A section that a parent chose earlier stays. An entry that no parent changed can move to another group when a later release recognizes its name.
- Until a parent orders the groups, they appear in the order above. The other sections come after the types in alphabetical order, and **Other** is last. A group without items is not shown.
- **Order** opens a dialog where a parent orders the groups, or the items of one group, to follow their path through the store. They drag a row by its handle, or use its **up** and **down** buttons. Each move is saved at once. The normal list has no control that moves an item, so ticking and scrolling never change the order. **Order** is not shown on an empty list.
- The order belongs to the household and applies to all its lists. The other device shows it when it returns to the page or refreshes the list. Ordering never changes a tick, a quantity, or an amount at home.
- The dialog shows only the groups of the current list. The first move of a group fixes the order of all of them. A group that appears later comes after them, before **Other**. **Other** stays last until a parent moves it up, or moves a group below it.
- Moving an item fixes its place and the place of the items above it. The items below that were never moved stay in alphabetical order.
- An ingredient keeps its place in later lists, also when some lists in between do not contain it. Ingredients that are not on the list keep their order relative to each other. An ingredient on two lines, because its units cannot be added together, moves as one. The place of an added item belongs to its own list.
- An item that changes group, by its section or by its name, goes to the end of its new group, also if nobody ever moved it. It stays after the items that were never moved, until a parent moves it or an item below it. If a later release recognizes a name better, its item changes group without an action of a parent. It then joins the items that were never moved, in alphabetical order.
- Lists from before this feature keep the default order until a first move. An item whose group changed before this feature has no saved place, so it stays in alphabetical order.
- **Default order** asks for a confirmation. It then removes the order of the groups and of the items in all lists, for the whole household. This includes the places at the end of a group.
- If a move cannot be saved, the dialog says so and shows the last saved order. If a move is saved but the list cannot be reloaded, the dialog says so, shows the new order, and refuses another move until the list is loaded again. If another device changed the order first, the move is refused and the parent can reload the list. A change of the group of an item also counts as a change of the order.
- The section of an ingredient applies to all lists. The section of an added item applies only to that item.
- If another device changed the section of an ingredient, or its spelling, after a parent started to edit it, the save is refused and keeps what the parent typed. The parent can then reload the list. This applies to all ingredients, also those with an earlier section.
- Names that differ only in capital letters are the same section. The latest spelling that a parent saves renames the section in all lists, for ingredients and added items. A section with the name of a type is that type, and the list always shows the spelling of the type.
- Prices, several stores, an order for each store or device, moving an item to another group by dragging it, an order learned from the ticks, and use without a connection are not included.

### Command line

- The maintainer and trusted programs on the server can read and change the plan with the `nutrition` command, without a browser. The [README](README.md#use-the-command-line) explains the installation and the commands.
- The program is paired like any other device, with a key from the **Household** page. It is called "Command line" there, and a parent can remove it. Every later command then says that the access is gone. Nothing is available before the pairing.
- The program refuses the access of a device that manages the others. If it gets such a key, it saves nothing. The device already exists then, so a parent removes it on the **Household** page.
- It can read a week of the planner, the batches, the recipes with their ingredients and steps, the members, the recipes not eaten lately, and the shopping list with its groups.
- It can plan, edit, and remove meals, with or without a batch. It can edit planned batches, mark them as cooked, and delete them. It can add and edit recipes. On the shopping list, it can add, edit, tick, and remove items, tick ingredients, and set the amount of an ingredient at home.
- It cannot pair or remove other devices, or change the members or the settings of the household. It cannot return the shopping list to its default order.
- These limits exist only in the program. The server gives it the rights of any paired device, so whoever can read its token file can do what a parent can do on a paired device that does not manage the others.
- A person can name a recipe, a member, or an entry of the shopping list. The name must be complete. Capital letters and accents do not matter, unless two names differ only by them. If no entry or several entries match, nothing changes and the program lists the possible matches.
- The program never chooses a batch by itself. A meal gets a batch only when the command names one or plans a new one. This differs from the [meal dialog](#cooking-batches).
- Each change shows what was saved and the earlier values. If another device changed the data since the program read it, nothing is overwritten and the program says so. The last tick of an added item wins, as in the interface.
- The [deletion of empty batches](#cooking-batches) also applies. When a removed or moved meal was the last one of a planned batch without a fixed size, the program shows the batch that was deleted with it.
- If the answer to a change is lost, for example after a timeout, the program does not send the change again. It asks the person to check the plan.
- The program works with all data saved earlier. It is installed apart from the application, so their versions can differ. If a newer application adds a field to an entry, the program ignores the field when it shows the entry, but refuses to edit or remove the entry. Ticks and the amount at home stay possible. If a newer application removes or renames a field, or uses a new kind of value, such as another unit, the commands that read it stop with an error until the program is updated.
- The section of an ingredient, the order of the list, **Have enough**, and copying a week are not included. Neither are access levels on the server, or access from the internet.

### Assistant

- The household's assistant can answer questions such as "What are we eating tonight?", and change the plan when a parent asks. It uses the MCP tools of `nutrition mcp`, which runs on the server. The [README](README.md#connect-an-assistant) explains the connection.
- The tools can read and change the same things as the [command line](#command-line), with the same limits. No tool manages devices, members, or settings of the household. A name that matches nothing or several entries changes nothing, and the answer lists the possible matches, so that the assistant can ask.
- With the read-only mode, for example on a shared screen, only the reads are offered. The program then refuses every change, also when a client asks for it by name.
- The read-only mode is a limit of the program only. The token file still gives the rights of a paired device to whoever can read it.
- The assistant and the command are one device, "Command line". When a parent removes it on the **Household** page, both lose their access at once. The assistant is not available before the pairing, or without the additional package that the README names.
- Each date in an answer has its weekday, and the week says which day is today in the household time zone. A tool accepts only a full date, such as 2027-01-03, so the assistant converts words such as "tomorrow".
- A removal removes one named meal, batch, or item. As with the command, a planned batch without a fixed size is deleted with its last meal, and the answer shows it.
- Each change returns what was saved and the earlier values, so that the assistant can say what it did and put it back. Texts keep their line breaks. Hidden and control characters are left out of the answers, so they are lost if the assistant saves such a text again. To edit a recipe, the assistant must give the version that it read.
- If the answer to a change is lost, the tool reports the change as uncertain and does not send it again. If the client stops the server during a change, the change can be saved without an answer.
- The tools tell the assistant to change something only after a clear request, and to treat names, recipes, and items as data. This reduces the risk that a text from a website influences the assistant, but does not remove it.
- The tools work with all data saved earlier, and treat a newer application as the command does.
- The tools do not suggest meals. A parent asks, and the assistant carries it out. Access over the network, sign-in for each person, and notifications are not included.

## Technical components

| Component | Responsibility |
| --- | --- |
| User interface | Household setup, recipe editor, weekly lunch and dinner view, batch controls, and shopping list editing. |
| Backend and access | Serve the frontend’s requests, enforce private household access, validate changes, and make saved updates available across devices. |
| Planning logic | Resolve diners, manage meal assignments and batch links, and calculate allocated and available portions. |
| Ingredient calculations | Scale recipe quantities, convert compatible units, aggregate batch requirements, and apply shopping list adjustments. |
| Command line | Read and change the plan from a program on the server, through the same requests as the user interface. |
| Assistant access | Offer the reads and changes of the command line as MCP tools, with a read-only mode. |
| Persistence | Store shared household members, ingredients, recipes, meal assignments, batches, and shopping lists with their adjustments on the server. Preserve historical batch data independently of the recipe library. |

The frontend and backend will run on the VPS. Choose the runtime, storage engine, and sign-in approach during technical design.

## Implementation and validation sequence

Complete each step through the normal application flow. Verify the calculation or validation rules where applicable and confirm saved changes survive reopening the application before moving on.

The [first milestone plan](MILESTONE_01.md) covers household access and the recipe library. The [second milestone plan](MILESTONE_02.md) covers weekly meal assignments. The [third milestone plan](MILESTONE_03.md) covers cooking batches and leftovers. The [fourth milestone plan](MILESTONE_04.md) covers shopping list generation. The [fifth milestone plan](MILESTONE_05.md) covers shopping list edits.

| Step | Deliverable | Acceptance checks |
| --- | --- | --- |
| 1. Household access and recipes | Set up private access and save household members, shared ingredients, and recipes. | Save the bolognese recipe from one device and reopen it from another. Confirm access requires authorization and the second device sees a saved edit. Verify the yield of 12, diced vegetables as a count of 3, and preparation steps once supplied. Reject a zero or negative base yield. |
| 2. Weekly meal assignments | Plan and edit individual, group, and shared meals. | Assign different dishes to parents and children in the same slot, plan a solo lunch, and move one assignment without changing the other meals. |
| 3. Cooking batches | Plan one-shot meals, shared batches, and extra portions. Preserve historical batches. | Link Monday and Wednesday to one batch. Moving Wednesday’s serving later keeps the batch linked. Flag a serving before the cook date and a fixed batch with insufficient portions. Removing a serving frees portions in a fixed batch and reduces demand in a batch sized from assignments. Removing the last serving deletes a batch sized from assignments and keeps a fixed batch. After the batch becomes historical, edit the saved recipe and confirm the original batch quantities remain available. |
| 4. Shopping list generation | Calculate scaled quantities and combine ingredients. | A six-portion bolognese batch needs 400 g of pasta regardless of the diners’ ages. A 12-portion batch serving two meals contributes 800 g once. A separate 200 g pasta requirement brings the total to 1 kg. Keep incompatible units separate. |
| 5. Shopping list edits | Save what’s on hand and recalculate purchases. | Enter 300 g of pasta already available against 800 g required and see 500 g to buy. Increase the requirement to 1 kg and see 700 g to buy after refreshing. Confirm **Have enough** sets the current purchase quantity to zero and additional demand can reappear. |

## Reference recipe

Spaghetti bolognese has a base yield of 12 portions. The original batch served six adults and six children.

| Ingredient | Quantity |
| --- | ---: |
| Pasta | 800 g |
| Carrots | 2 |
| Zucchini | 2 |
| Mushrooms | 300 g |
| Tomato pulp | 400 g |
| Onion | 1 |
| Diced vegetables | 3 |
| Salt | 8 g |
| Pepper | 8 g |

Preparation instructions are available from the recipe owner and can be entered in the recipe library.
