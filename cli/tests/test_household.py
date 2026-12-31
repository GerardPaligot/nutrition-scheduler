import copy
import unittest
from unittest import mock

from fake_server import CSRF, TOKEN, FakeServer, response
from nutrition.access import Secret
from nutrition.api import Api
from nutrition.errors import BadAnswer, Conflict, NoSingleMatch, NutritionError, ReadOnly, UsageProblem
from nutrition.household import AUTO, EVERYONE, Household

DAY = "2031-01-07"
MEMBERS = [{"id": 1, "name": "Alex", "role": "ADULT"}, {"id": 2, "name": "Zoé", "role": "CHILD"}]
SOUP = {"id": 3, "name": "Onion soup", "basePortions": 4, "version": 2, "steps": ["Boil."],
        "ingredients": [{"name": "Onion", "quantity": "0.5", "unit": "COUNT"}]}
SUMMARIES = [{"id": 3, "name": "Onion soup", "basePortions": 4}, {"id": 4, "name": "Rice", "basePortions": 2}]


def meal(**changes):
    return {"id": 10, "date": DAY, "slot": "DINNER", "recipeId": 3, "recipeName": "Onion soup", "diners": [{"id": 1, "name": "Alex"}],
            "portionOverride": None, "portions": 1, "version": 5, "batchId": None, "cookDate": None, "beforeCookDate": False, **changes}


def batch(**changes):
    return {"id": 20, "name": "Onion soup", "recipeId": 3, "sourceRecipeId": None, "cookDate": "2031-01-06", "fixedYield": None,
            "cookedYield": None, "version": 7, "meals": [], "portions": {"yield": 1, "allocated": 1, "unassigned": 0, "shortage": 0},
            "preparedPortions": None, "snapshot": None, **changes}


BATCH_MEAL = {"recipeId": None, "batchId": 20, "cookDate": "2031-01-06"}


def line(number, name, family="MASS", group="Other", **changes):
    return {"ingredientId": number, "name": name, "family": family, "required": {"quantity": "500", "unit": "G"}, "atHome": None,
            "toBuy": {"quantity": "500", "unit": "G"}, "version": 0, "ticked": False, "section": None, "group": group, **changes}


def item(number, name, group="Other", **changes):
    return {"id": number, "name": name, "amount": None, "section": None, "ticked": False, "version": 1, "group": group, **changes}


def shopping(ingredients=(), items=(), **changes):
    return {"start": "2031-01-06", "end": "2031-01-12", "ingredients": list(ingredients), "items": list(items),
            "sections": ["Bakery", "Baby", "Other"], "order": {"version": 1, "entries": [], "atEnd": []}, "batches": [],
            "unbatchedMeals": [], **changes}


class HouseholdTest(unittest.TestCase):
    def setUp(self):
        self.server = FakeServer()
        self.addCleanup(self.server.close)
        self.household = Household(Api(self.server.address, "https://meals.example.com", Secret(TOKEN)))
        self.server.answer("GET", "/api/members", MEMBERS)
        self.server.answer("GET", "/api/recipes", SUMMARIES)
        self.server.answer("GET", "/api/recipes/3", SOUP)
        self.server.answer("GET", "/api/batches/20", batch())

    def sent(self):
        """The one change that the server got."""
        request, = self.server.sent("POST", "PUT", "DELETE")
        self.assertEqual(request.headers["X-CSRF-Token"], CSRF)
        return request

    def body(self):
        return self.sent().body

    def refuses(self, kind, action, *arguments, **options):
        """The action fails without a change."""
        with self.assertRaises(NutritionError) as caught:
            action(*arguments, **options)
        self.assertIs(type(caught.exception), kind, caught.exception)
        self.assertEqual(self.server.sent("POST", "PUT", "DELETE"), [])
        return caught.exception


class ReadTest(HouseholdTest):
    def test_weeks(self):
        week = {"weekStart": "2031-01-06", "today": DAY, "meals": [meal()]}
        self.server.answer("GET", "/api/planner", week)
        self.assertEqual(self.household.week(DAY), week)
        self.assertEqual(self.household.week(), week)
        batches = {"weekStart": "2031-01-06", "today": DAY, "batches": [batch()]}
        self.server.answer("GET", "/api/batches", batches)
        self.assertEqual(self.household.batches(DAY), batches)
        self.assertEqual([request.query for request in self.server.requests], [{"week": DAY}, {}, {"week": DAY}])

    def test_the_other_reads(self):
        self.server.answer("GET", "/api/batches/options", [batch()])
        uses = {"today": DAY, "recipes": [{"id": 3, "name": "Onion soup", "lastEaten": None, "nextPlanned": DAY}]}
        self.server.answer("GET", "/api/planner/recipes", uses)
        self.assertEqual(self.household.all_batches(), {"batches": [batch()]})
        self.assertEqual(self.household.recipes(), SUMMARIES)
        self.assertEqual(self.household.recipe("onion SOUP"), SOUP)
        self.assertEqual(self.household.recipe("3"), SOUP)
        self.assertEqual(self.household.recipes_lately(), uses)
        self.assertEqual(self.household.members(), MEMBERS)

    def test_the_shopping_list_follows_the_order_of_the_interface(self):
        self.server.answer("GET", "/api/shopping", shopping(
            [line(1, "Écorce"), line(2, "zest"), line(3, "Flour"), line(3, "Flour", "COUNT"), line(4, "Last")],
            [item(1, "apple"), item(2, "Moved"), item(3, "Bread", "Bakery"), item(4, "Newer", "Unknown group")],
            order={"version": 1, "entries": [{"kind": "INGREDIENT", "id": 3}, {"kind": "ITEM", "id": 2}],
                   "atEnd": [{"kind": "INGREDIENT", "id": 4}]}))
        shown = self.household.shopping()
        self.assertEqual(shown.keys(), {"start", "end", "groups", "batches", "unbatchedMeals"})
        self.assertEqual([(group["name"], [entry["ref"] for entry in group["entries"]]) for group in shown["groups"]], [
            ("Bakery", ["item:3"]),
            ("Other", ["ingredient:3:mass", "ingredient:3:count", "item:2", "item:1", "ingredient:1:mass", "ingredient:2:mass",
                       "ingredient:4:mass"]),
            ("Unknown group", ["item:4"]),
        ])
        self.assertEqual(self.server.requests[0].query, {})

    def test_a_shopping_list_needs_both_dates_or_none(self):
        self.server.answer("GET", "/api/shopping", shopping())
        self.household.shopping("2031-01-06", "2031-01-12")
        self.assertEqual(self.server.requests[0].query, {"start": "2031-01-06", "end": "2031-01-12"})
        self.refuses(UsageProblem, self.household.shopping, "2031-01-06")


class AddMealTest(HouseholdTest):
    def add(self, diners=("alex",), **options):
        self.server.answer("POST", "/api/planner/meals", meal(), status=201)
        return self.household.add_meal(DAY, "dinner", diners, **options)

    def test_a_meal_without_a_batch(self):
        self.assertEqual(self.add(recipe="onion soup"), {"saved": meal(), "previous": None, "deletedBatch": None})
        self.assertEqual(self.body(), {"date": DAY, "slot": "DINNER", "dinerIds": [1], "portionOverride": None, "recipeId": 3})

    def test_a_meal_with_a_new_batch(self):
        self.add(recipe="3", cook_date="2031-01-06", portions=4)
        self.assertEqual(self.body(), {"date": DAY, "slot": "DINNER", "dinerIds": [1], "portionOverride": 4, "recipeId": 3,
                                       "newCookDate": "2031-01-06"})

    def test_a_meal_from_a_batch(self):
        self.add(batch="20", diners=EVERYONE, portions=2)
        self.assertEqual(self.body(), {"date": DAY, "slot": "DINNER", "dinerIds": [1, 2], "portionOverride": None, "batchId": 20})

    def test_a_diner_counts_once(self):
        self.add(recipe="3", diners=["Alex", "zoe", "1"], portions=3)
        self.assertEqual((self.body()["dinerIds"], self.body()["portionOverride"]), ([1, 2], 3))

    def test_wrong_sources_and_names_change_nothing(self):
        self.refuses(UsageProblem, self.add)
        self.refuses(UsageProblem, self.add, recipe="3", batch="20")
        self.refuses(UsageProblem, self.add, batch="20", cook_date=DAY)
        self.refuses(UsageProblem, self.add, batch="soup")
        self.refuses(UsageProblem, self.add, diners=[], recipe="3")
        self.assertEqual(self.refuses(NoSingleMatch, self.add, recipe="soup").matches, [{"id": 3, "name": "Onion soup"}])
        self.refuses(NoSingleMatch, self.add, diners=["Alex", "Sam"], recipe="3")
        self.server.answer("GET", "/api/batches/21", {"message": "Batch was not found."}, status=404)
        self.refuses(NoSingleMatch, self.add, batch="21")


class SavedMealTest(HouseholdTest):
    def plan(self, *meals):
        self.server.answer("GET", "/api/planner", {"weekStart": "2031-01-06", "today": DAY, "meals": list(meals)})

    def edit(self, before, saved=None, **options):
        self.plan(before)
        self.server.answer("PUT", "/api/planner/meals/10", saved or before)
        return self.household.edit_meal(DAY, "dinner", **options)

    def test_the_other_values_stay(self):
        before = meal(portionOverride=3, portions=3)
        after = meal(slot="LUNCH")
        self.assertEqual(self.edit(before, after, slot="lunch", new_date="2031-01-08"),
                         {"saved": after, "previous": before, "deletedBatch": None})
        self.assertEqual(self.body(), {"date": "2031-01-08", "slot": "LUNCH", "dinerIds": [1], "portionOverride": 3, "version": 5,
                                       "recipeId": 3})
        self.assertEqual(self.server.requests[0].query, {"week": DAY})

    def source(self, before, **options):
        self.server.requests.clear()
        self.edit(before, **options)
        return {name: value for name, value in self.body().items() if name in ("recipeId", "batchId", "newCookDate")}

    def test_every_source(self):
        alone, linked = meal(), meal(**BATCH_MEAL)
        self.server.answer("GET", "/api/batches/21", batch(id=21))
        for before, options, expected in (
            (alone, {"slot": "lunch"}, {"recipeId": 3}),
            (linked, {"slot": "lunch"}, {"batchId": 20}),
            (linked, {"recipe": "Rice"}, {"recipeId": 4}),
            (linked, {"recipe": "Rice", "cook_date": DAY}, {"recipeId": 4, "newCookDate": DAY}),
            (alone, {"cook_date": DAY}, {"recipeId": 3, "newCookDate": DAY}),
            (alone, {"batch": "21"}, {"batchId": 21}),
            (linked, {"batch": "21"}, {"batchId": 21}),
            (linked, {"no_batch": True}, {"recipeId": 3}),
            (alone, {"no_batch": True}, {"recipeId": 3}),
        ):
            with self.subTest(options, batch=before["batchId"]):
                self.assertEqual(self.source(before, **options), expected)

    def test_a_cooked_batch_gives_its_source_recipe(self):
        self.server.answer("GET", "/api/batches/20", batch(recipeId=None, sourceRecipeId=4, cookedYield=2))
        self.assertEqual(self.source(meal(**BATCH_MEAL), no_batch=True), {"recipeId": 4})
        self.server.requests.clear()
        self.server.answer("GET", "/api/batches/20", batch(recipeId=None, cookedYield=2))
        self.refuses(UsageProblem, self.edit, meal(**BATCH_MEAL), no_batch=True)

    def test_options_that_cannot_be_combined(self):
        for options in ({}, {"batch": "20", "recipe": "3"}, {"batch": "20", "cook_date": DAY}, {"batch": "20", "no_batch": True},
                        {"no_batch": True, "recipe": "3"}, {"no_batch": True, "cook_date": DAY}):
            with self.subTest(options):
                self.refuses(UsageProblem, self.edit, meal(), **options)
        self.refuses(UsageProblem, self.edit, meal(**BATCH_MEAL), cook_date=DAY)

    def test_portions(self):
        by_hand = meal(portionOverride=3, portions=3)
        for options, expected in (({"portions": AUTO}, None), ({"portions": 1}, None), ({"portions": 2}, 2),
                                  ({"diners": EVERYONE}, 3), ({"diners": EVERYONE, "portions": 2}, None)):
            with self.subTest(options):
                self.server.requests.clear()
                self.edit(by_hand, **options)
                self.assertEqual(self.body()["portionOverride"], expected)

    def test_the_version(self):
        self.edit(meal(), slot="lunch", seen_version=2)
        self.assertEqual(self.body()["version"], 2)
        self.server.requests.clear()
        self.server.answer("DELETE", "/api/planner/meals/10", None, status=204)
        self.assertEqual(self.household.remove_meal(DAY, "10"), {"saved": None, "previous": meal(), "deletedBatch": None})
        self.assertEqual(self.sent().query, {"version": "5"})
        self.server.requests.clear()
        self.household.remove_meal(DAY, "dinner", seen_version=4)
        self.assertEqual(self.sent().query, {"version": "4"})

    def test_a_newer_version_on_the_server_is_a_conflict(self):
        self.plan(meal())
        self.server.answer("PUT", "/api/planner/meals/10", {"message": "This meal changed on another device."}, status=409)
        with self.assertRaises(Conflict):
            self.household.edit_meal(DAY, "dinner", slot="lunch")
        self.assertEqual(len(self.server.sent("PUT")), 1)

    def test_only_a_meal_of_the_exact_date_is_found(self):
        self.plan(meal(), meal(id=11), meal(id=12, slot="LUNCH"), meal(id=13, date="2031-01-08"))
        for value, matches in (("dinner", 3), ("13", 3), ("breakfast", 3)):
            with self.subTest(value):
                found = self.refuses(NoSingleMatch, self.household.remove_meal, DAY, value).matches
                self.assertEqual(len(found), matches)
                self.assertEqual(found[0], {"id": 10, "name": "Onion soup", "date": DAY, "slot": "DINNER"})
        self.server.answer("DELETE", "/api/planner/meals/12", None, status=204)
        self.household.remove_meal(DAY, "lunch")

    def test_a_meal_with_an_unknown_field_is_not_edited(self):
        self.plan(meal(drink="Water"), meal(id=11, slot="LUNCH"))
        self.assertIn("newer", self.refuses(BadAnswer, self.household.remove_meal, DAY, "dinner").message)
        self.refuses(BadAnswer, self.household.edit_meal, DAY, "dinner", slot="lunch")
        self.assertEqual(len(self.household.week(DAY)["meals"]), 2)
        self.server.answer("DELETE", "/api/planner/meals/11", None, status=204)
        self.household.remove_meal(DAY, "lunch")

    def remove_last(self, left, *after):
        """Removes a meal of the batch. `after` is what the second read of the batch gets."""
        self.plan(meal(**BATCH_MEAL))
        self.server.answer("DELETE", "/api/planner/meals/10", None, status=204)
        self.server.raw("GET", "/api/batches/20", *(response(left), *after))
        return self.household.remove_meal(DAY, "dinner")

    def test_a_removed_last_meal_deletes_its_batch(self):
        gone = response({"message": "Batch was not found."}, 404)
        self.assertEqual(self.remove_last(batch(), gone)["deletedBatch"], batch())
        for left in (batch(), batch(fixedYield=4), batch(recipeId=None, cookedYield=4)):
            self.assertIsNone(self.remove_last(left, response(left))["deletedBatch"])

    def test_a_batch_that_cannot_be_deleted_is_not_read_again(self):
        for left in (batch(fixedYield=4), batch(recipeId=None, cookedYield=4)):
            self.assertNotIn("warning", self.remove_last(left, response(None, 502)))

    def test_a_batch_that_another_device_deleted_is_a_conflict(self):
        self.plan(meal(**BATCH_MEAL))
        self.server.answer("GET", "/api/batches/20", {"message": "Batch was not found."}, status=404)
        self.refuses(Conflict, self.household.remove_meal, DAY, "dinner")

    def test_a_moved_last_meal_deletes_its_batch(self):
        gone = response({"message": "Batch was not found."}, 404)
        self.server.raw("GET", "/api/batches/20", response(batch()), gone)
        self.assertEqual(self.edit(meal(**BATCH_MEAL), meal(recipeId=4), recipe="Rice")["deletedBatch"], batch())

    def test_a_failed_second_read_does_not_hide_the_saved_change(self):
        result = self.remove_last(batch(), response(None, 502))
        self.assertIsNone(result["deletedBatch"])
        self.assertIn("The change was saved", result["warning"])
        self.assertEqual(len(self.server.sent("DELETE")), 1)

    def test_an_interrupted_second_read_does_not_hide_the_saved_change(self):
        read = self.household._api.read
        answers = iter([None, None, KeyboardInterrupt])

        def interrupted(*arguments, **options):
            if arguments[0] != "/api/session" and next(answers) is KeyboardInterrupt:
                raise KeyboardInterrupt
            return read(*arguments, **options)

        with mock.patch.object(self.household._api, "read", side_effect=interrupted):
            self.assertIn("The change was saved", self.remove_last(batch())["warning"])


class BatchTest(HouseholdTest):
    def edit(self, before, **options):
        self.server.requests.clear()
        self.server.answer("GET", "/api/batches/20", before)
        self.server.answer("PUT", "/api/batches/20", batch(version=8))
        return self.household.edit_batch("20", **options)

    def test_values_that_are_not_given_stay(self):
        self.assertEqual(self.edit(batch(fixedYield=6), cook_date=DAY),
                         {"saved": batch(version=8), "previous": batch(fixedYield=6), "deletedBatch": None})
        self.assertEqual(self.body(), {"cookDate": DAY, "fixedYield": 6, "version": 7})
        self.edit(batch(), portions=9, seen_version=3)
        self.assertEqual(self.body(), {"cookDate": "2031-01-06", "fixedYield": 9, "version": 3})
        self.server.requests.clear()
        self.refuses(UsageProblem, self.household.edit_batch, "20")

    def test_automatic_portions_can_delete_the_batch(self):
        before = batch(fixedYield=6)
        self.server.answer("GET", "/api/batches/20", before)
        self.server.answer("PUT", "/api/batches/20", None, status=204)
        self.assertEqual(self.household.edit_batch("20", portions=AUTO), {"saved": None, "previous": before, "deletedBatch": before})
        self.assertIsNone(self.body()["fixedYield"])

    def test_cook(self):
        self.server.answer("POST", "/api/batches/20/cook", batch(cookedYield=4))
        self.assertEqual(self.household.cook_batch("20", DAY, 4)["previous"], batch())
        self.assertEqual(self.body(), {"cookDate": DAY, "cookedYield": 4, "version": 7})

    def test_remove(self):
        self.server.answer("DELETE", "/api/batches/20", None, status=204)
        self.assertEqual(self.household.remove_batch("20"), {"saved": None, "previous": batch(), "deletedBatch": None})
        self.assertEqual(self.sent().query, {"version": "7"})

    def test_a_batch_with_an_unknown_field_is_not_changed(self):
        self.server.answer("GET", "/api/batches/20", batch(meals=[meal(drink="Water")]))
        self.refuses(BadAnswer, self.household.remove_batch, "20")
        self.refuses(BadAnswer, self.household.cook_batch, "20", DAY, 4)
        self.refuses(BadAnswer, self.household.edit_batch, "20", portions=2)


class RecipeTest(HouseholdTest):
    draft = {name: SOUP[name] for name in ("name", "basePortions", "ingredients", "steps")}

    def test_add(self):
        self.server.answer("POST", "/api/recipes", SOUP, status=201)
        self.assertEqual(self.household.add_recipe(self.draft), {"saved": SOUP, "previous": None, "deletedBatch": None})
        self.assertEqual(self.body(), self.draft)

    def test_edit_sends_the_version_of_the_file(self):
        self.server.answer("PUT", "/api/recipes/3", {**SOUP, "version": 3})
        saved = self.household.edit_recipe("Onion soup", {**SOUP, "version": 1})
        self.assertEqual(self.body(), {**self.draft, "version": 1})
        self.assertEqual(saved["previous"], SOUP)

    def test_wrong_drafts_are_refused(self):
        def changed(**values):
            return {**copy.deepcopy(self.draft), **values}

        number = [{"name": "Onion", "quantity": 0.5, "unit": "COUNT"}]
        for draft in (SOUP, changed(id=3), changed(color="red"), changed(ingredients=number), {"name": "Soup"}, [], None):
            with self.subTest(draft):
                self.refuses(UsageProblem, self.household.add_recipe, draft)
        for draft in ({**SOUP, "id": 4}, changed(id=3), changed(version=2), {**SOUP, "color": "red"}, {**SOUP, "ingredients": number}):
            with self.subTest(draft):
                self.refuses(UsageProblem, self.household.edit_recipe, "3", draft)

    def test_a_recipe_with_an_unknown_field_is_not_edited(self):
        self.server.answer("GET", "/api/recipes/3", {**SOUP, "tags": []})
        self.refuses(BadAnswer, self.household.edit_recipe, "3", SOUP)


class ShoppingTest(HouseholdTest):
    milk = item(7, "Milk", section="Bakery", amount={"quantity": "2", "unit": "L"}, version=4)

    def setUp(self):
        super().setUp()
        self.server.answer("GET", "/api/shopping", shopping(
            [line(7, "Flour", version=3), line(8, "Salt"), line(8, "Salt", "COUNT")], [self.milk, item(8, "flour bag")]))

    def edit(self, **options):
        self.server.requests.clear()
        self.server.answer("PUT", "/api/shopping/items/7", self.milk)
        return self.household.edit_item("milk", **options)

    def test_add(self):
        self.server.answer("POST", "/api/shopping/items", self.milk, status=201)
        saved = self.household.add_item("Milk", {"quantity": "2", "unit": "L"}, "BABY")
        self.assertEqual(saved["saved"], {**self.milk, "ref": "item:7"})
        self.assertEqual(self.body(), {"start": "2031-01-06", "end": "2031-01-12", "name": "Milk",
                                       "amount": {"quantity": "2", "unit": "L"}, "section": "Baby"})

    def test_edit(self):
        kept = {"name": "Milk", "amount": self.milk["amount"], "section": "Bakery", "sectionChanged": False, "version": 4}
        for options, changed in (({"name": "Oat milk"}, {"name": "Oat milk"}), ({"amount": None}, {"amount": None}),
                                 ({"section": None}, {"section": None, "sectionChanged": True}),
                                 ({"section": "bakery", "seen_version": 2}, {"sectionChanged": True, "version": 2}),
                                 ({"section": "Pets"}, {"section": "Pets", "sectionChanged": True})):
            with self.subTest(options):
                self.assertEqual(self.edit(**options)["previous"], {**self.milk, "ref": "item:7"})
                self.assertEqual(self.body(), {**kept, **changed})
        self.server.requests.clear()
        self.refuses(UsageProblem, self.household.edit_item, "milk")

    def test_remove(self):
        self.server.answer("DELETE", "/api/shopping/items/7", None, status=204)
        self.household.remove_item("item:7")
        self.assertEqual((self.sent().path, self.sent().query), ("/api/shopping/items/7", {"version": "4"}))

    def test_ticks(self):
        self.server.answer("PUT", "/api/shopping/items/7/tick", self.milk)
        self.household.tick("Milk", True)
        self.assertEqual(self.body(), {"ticked": True})
        self.server.requests.clear()
        self.server.answer("PUT", "/api/shopping/tick", line(7, "Flour", ticked=True))
        self.assertEqual(self.household.tick("flour", False)["saved"]["ref"], "ingredient:7:mass")
        self.assertEqual(self.body(), {"start": "2031-01-06", "end": "2031-01-12", "ingredientId": 7, "family": "MASS", "ticked": False,
                                       "toBuy": {"quantity": "500", "unit": "G"}})

    def test_the_amount_at_home(self):
        self.server.answer("PUT", "/api/shopping/at-home", line(7, "Flour"))
        for amount in ({"quantity": "0.2", "unit": "KG"}, None):
            self.server.requests.clear()
            self.household.set_at_home("INGREDIENT:7:MASS", amount)
            self.assertEqual(self.body(), {"start": "2031-01-06", "end": "2031-01-12", "ingredientId": 7, "family": "MASS",
                                           "version": 3, "atHome": amount})

    def test_entries_that_cannot_be_changed(self):
        self.refuses(UsageProblem, self.household.edit_item, "Flour", name="Rye")
        self.refuses(UsageProblem, self.household.remove_item, "ingredient:7:mass")
        self.refuses(UsageProblem, self.household.set_at_home, "Milk", None)
        self.refuses(NoSingleMatch, self.household.tick, "item:9", True)
        self.refuses(NoSingleMatch, self.household.tick, "7", True)
        self.assertEqual(self.refuses(NoSingleMatch, self.household.tick, "salt", True).matches,
                         [{"ref": "ingredient:8:mass", "name": "Salt"}, {"ref": "ingredient:8:count", "name": "Salt"}])

    def test_an_item_with_an_unknown_field_can_only_be_ticked(self):
        self.server.answer("GET", "/api/shopping", shopping([], [{**self.milk, "shop": "Market"}]))
        self.refuses(BadAnswer, self.household.edit_item, "milk", name="Oat milk")
        self.refuses(BadAnswer, self.household.remove_item, "milk")
        self.server.answer("PUT", "/api/shopping/items/7/tick", self.milk)
        self.household.tick("milk", True)


class ReadOnlyTest(HouseholdTest):
    reads = {"week", "batches", "all_batches", "recipes", "recipe", "recipes_lately", "members", "shopping"}

    def test_every_change_is_refused_before_it_is_sent(self):
        self.household = Household(Api(self.server.address, "https://meals.example.com", Secret(TOKEN), read_only=True))
        self.server.answer("GET", "/api/planner", {"weekStart": "2031-01-06", "today": DAY, "meals": [meal()]})
        self.server.answer("GET", "/api/shopping", shopping([line(1, "Flour")], [item(7, "Milk")]))
        draft = {name: SOUP[name] for name in ("name", "basePortions", "ingredients", "steps")}
        changes = {
            "add_meal": lambda do: do(DAY, "dinner", EVERYONE, recipe="Rice"),
            "edit_meal": lambda do: do(DAY, "dinner", slot="lunch"),
            "remove_meal": lambda do: do(DAY, "dinner"),
            "edit_batch": lambda do: do("20", portions=4),
            "cook_batch": lambda do: do("20", DAY, 4),
            "remove_batch": lambda do: do("20"),
            "add_recipe": lambda do: do(draft),
            "edit_recipe": lambda do: do("3", SOUP),
            "add_item": lambda do: do("Soap"),
            "edit_item": lambda do: do("Milk", name="Oat milk"),
            "remove_item": lambda do: do("Milk"),
            "tick": lambda do: do("Flour", True),
            "set_at_home": lambda do: do("Flour", None),
        }
        self.assertEqual(changes.keys() | self.reads, {name for name in vars(Household) if not name.startswith("_")})
        for name, change in changes.items():
            with self.subTest(name):
                self.refuses(ReadOnly, change, getattr(self.household, name))


if __name__ == "__main__":
    unittest.main()
