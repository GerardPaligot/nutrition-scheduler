import unittest

from nutrition.errors import NoSingleMatch
from nutrition.names import find

NAMES = ["Onion soup", "Tomato soup", "Pâtes", "Pâtés", "Bœuf d’hiver", "Crème brûlée", "Crêpes", "Crêpes", "2030"]
RECIPES = [{"id": index, "name": name, "basePortions": 4} for index, name in enumerate(NAMES, start=1)]


class FindTest(unittest.TestCase):
    def found(self, value):
        return find(value, RECIPES, "recipe")["id"]

    def matches(self, value, entries=RECIPES):
        with self.assertRaises(NoSingleMatch) as caught:
            find(value, entries, "recipe")
        return caught.exception.matches

    def names(self, value):
        return [match["name"] for match in self.matches(value)]

    def test_capitals_accents_ligatures_and_spaces_do_not_matter(self):
        for value, number in (("ONION  soup ", 1), ("boeuf d'hiver", 5), ("BŒUF D’HIVER", 5), ("creme brulee", 6),
                              ("Cre\u0300me bru\u0302le\u0301e", 6)):
            with self.subTest(value):
                self.assertEqual(self.found(value), number)

    def test_an_exact_accent_chooses_between_two_names(self):
        self.assertEqual((self.found("pâtes"), self.found("PÂTÉS")), (3, 4))
        self.assertEqual(self.matches("pates"), [{"id": 3, "name": "Pâtes"}, {"id": 4, "name": "Pâtés"}])

    def test_a_partial_name_lists_and_does_not_choose(self):
        self.assertEqual(self.names("soup"), ["Onion soup", "Tomato soup"])
        self.assertEqual(self.names("soup onion"), ["Onion soup"])

    def test_a_misspelled_name_lists_the_closest(self):
        self.assertEqual(self.names("onoin soup")[0], "Onion soup")
        self.assertEqual(self.names("zzz"), [])
        self.assertEqual(self.names(" "), [])

    def test_digits_are_an_id(self):
        self.assertEqual(self.found("2"), 2)
        self.assertEqual(self.matches("2030"), [])
        self.assertEqual(self.names("²"), [])

    def test_a_duplicated_name_lists_both(self):
        self.assertEqual([match["id"] for match in self.matches("crêpes")], [7, 8])

    def test_at_most_ten_matches(self):
        self.assertEqual(len(self.matches("soup", [{"id": number, "name": f"Soup {number}"} for number in range(20)])), 10)


if __name__ == "__main__":
    unittest.main()
