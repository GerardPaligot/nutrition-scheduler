import io
import unittest
from unittest import mock

from nutrition import cli, text
from test_household import BATCH_MEAL, SOUP, batch, item, line, meal, shopping

UNSAFE = "\x1b[31mRed\x1b[0m\r\nnext\tcell\x9b2J\u202eback\u2066\u200b\u2028end\ud800"


class CleanTest(unittest.TestCase):
    def test_control_characters_and_line_breaks_are_gone(self):
        self.assertEqual(text.clean(UNSAFE), "[31mRed[0m next cell2Jback end")
        self.assertEqual(text.clean("  Crème brûlée, 日本"), "  Crème brûlée, 日本")

    def test_every_printed_line_is_clean_on_both_streams(self):
        recipe = {**SOUP, "name": UNSAFE, "steps": [UNSAFE]}
        for stream in ("stdout", "stderr"):
            with self.subTest(stream), mock.patch(f"sys.{stream}", io.StringIO()) as printed:
                cli._print(getattr(cli.sys, stream), text.recipe(recipe))
                lines = printed.getvalue().split("\n")
                self.assertEqual(len(lines), len(text.recipe(recipe)) + 1)
                self.assertTrue(all(letter.isprintable() for line in lines for letter in line))


class LinesTest(unittest.TestCase):
    def test_a_meal(self):
        self.assertEqual(text.meal(meal()), ["Tuesday 2031-01-07, dinner: Onion soup (ID 10, version 5)", "  1 portion, for Alex"])
        self.assertEqual(text.meal(meal(**BATCH_MEAL, portionOverride=3, portions=3, beforeCookDate=True))[1:], [
            "  3 portions, set by hand, for Alex", "  Batch 20, cook date Monday 2031-01-06",
            "  Warning: this meal is before the cook date of its batch."])

    def test_a_batch(self):
        lines = text.batch(batch(portions={"yield": 4, "allocated": 5, "unassigned": 0, "shortage": 1}, fixedYield=4, meals=[meal()]))
        self.assertEqual(lines[:4], ["Monday 2031-01-06: Onion soup, planned (ID 20, version 7)",
                                     "  4 portions, fixed: 5 for meals, 0 unassigned", "  Warning: 1 portion missing for its meals.",
                                     "  Tuesday 2031-01-07, dinner: Onion soup (ID 10, version 5)"])
        snapshot = {"name": "Onion soup", "basePortions": 4, "ingredients": SOUP["ingredients"]}
        cooked = text.batch(batch(recipeId=None, cookedYield=4, snapshot=snapshot))
        self.assertIn("cooked", cooked[0])
        self.assertIn("Onion: 0.5", cooked[-1])

    def test_a_shopping_list(self):
        answer = {**shopping(), "groups": [{"name": "Other", "entries": [
            line(1, "Flour", ref="ingredient:1:mass", atHome={"quantity": "0.2", "unit": "KG"}),
            item(2, "Milk", ref="item:2", ticked=True, amount={"quantity": "2", "unit": "L"})]}],
            "unbatchedMeals": [{"date": "2031-01-07", "slot": "LUNCH", "recipeName": "Rice"}]}
        self.assertEqual(text.shopping(answer), [
            "Shopping list from Monday 2031-01-06 to Sunday 2031-01-12.", "Other:",
            "  [ ] Flour: buy 500 g (ingredient:1:mass, version 0, group Other)", "      500 g required, 0.2 kg at home",
            "  [x] Milk: 2 l (item:2, version 1, group Other)",
            "Meals without a batch, so without ingredients on this list:", "  Tuesday 2031-01-07, lunch: Rice"])

    def test_a_shortage_of_the_shopping_list(self):
        planned = {"id": 20, "recipeId": 3, "name": "Rice", "cookDate": "2031-01-06", "plannedPortions": 4, "shortage": 0}
        answer = {**shopping(batches=[planned, {**planned, "id": 21, "shortage": 2}]), "groups": []}
        self.assertEqual(text.shopping(answer)[1:], [
            "The list is empty.", "Batches of this list:", "  Monday 2031-01-06: Rice, 4 portions (ID 20)",
            "  Monday 2031-01-06: Rice, 4 portions (ID 21)", "    Warning: 2 portions missing for its meals."])

    def test_a_changed_section_is_visible_in_the_same_group(self):
        before = item(7, "Milk", "Dairy and eggs", ref="item:7")
        after = {**before, "section": "Dairy and eggs", "version": 2}
        self.assertEqual(text.change(text.shopping_entry)({"saved": after, "previous": before, "deletedBatch": None}), [
            "Saved:", "  [ ] Milk (item:7, version 2, group Dairy and eggs, chosen section Dairy and eggs)",
            "Before:", "  [ ] Milk (item:7, version 1, group Dairy and eggs)"])

    def test_the_recipes_not_eaten_lately(self):
        uses = [("Soup", "2031-01-06", None), ("Rice", "2031-01-05", "2031-01-08"), ("Stew", None, "2031-01-09"), ("Cake", None, None)]
        self.assertEqual(text.recipes_lately({"today": "2031-01-07", "recipes": [
            {"id": number, "name": name, "lastEaten": eaten, "nextPlanned": planned} for number, (name, eaten, planned) in enumerate(uses, 1)]}), [
            "Today is Tuesday 2031-01-07.", "Soup: last eaten Monday 2031-01-06 (ID 1)",
            "Rice: last eaten Sunday 2031-01-05, planned Wednesday 2031-01-08 (ID 2)",
            "Stew: not eaten yet, planned Thursday 2031-01-09 (ID 3)", "Cake: not eaten yet (ID 4)"])

    def test_a_change_shows_both_values_and_the_deleted_batch(self):
        lines = text.change(text.meal)({"saved": meal(version=6), "previous": meal(), "deletedBatch": batch()})
        self.assertEqual([lines[0], lines[3], lines[6]],
                         ["Saved:", "Before:", "This batch was deleted, because it had no meal left and no fixed portions:"])
        self.assertEqual(text.change(text.meal)({"saved": None, "previous": meal(), "deletedBatch": None})[:2], ["Removed.", "Before:"])


if __name__ == "__main__":
    unittest.main()
