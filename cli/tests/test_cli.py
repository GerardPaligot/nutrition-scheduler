import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fake_server import CSRF, SESSION, TOKEN, FakeServer, response
from nutrition import cli, household
from test_household import DAY, SOUP, SUMMARIES, batch, item, line, meal, shopping

KEY = "ABCDE-FGHIJ"
WEEK = {"weekStart": "2031-01-06", "today": DAY, "meals": [meal()]}


class CommandTest(unittest.TestCase):
    def setUp(self):
        self.server = FakeServer()
        self.addCleanup(self.server.close)
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.token = self.home / "nutrition" / "token"
        self.token.parent.mkdir()
        self.token.touch(0o600)
        self.token.write_text(TOKEN + "\n")
        self.environ = {**os.environ, "XDG_CONFIG_HOME": temporary.name, "NUTRITION_URL": self.server.address,
                        "NUTRITION_ORIGIN": "https://meals.example.com"}

    def run_command(self, *arguments, given=""):
        """The exit code and both streams of a command in this process."""
        streams = {name: io.TextIOWrapper(io.BytesIO(), encoding="utf-8") for name in ("stdout", "stderr")}
        stdin = io.TextIOWrapper(io.BytesIO(given.encode()), encoding="utf-8")
        with mock.patch.dict(os.environ, self.environ, clear=True), mock.patch.multiple(sys, stdin=stdin, **streams):
            try:
                code = cli.run(arguments)
            except SystemExit as end:
                code = end.code
            for stream in streams.values():
                stream.flush()
        output, errors = (stream.buffer.getvalue().decode() for stream in streams.values())
        for secret in (TOKEN, CSRF, KEY, KEY.replace("-", "")):
            self.assertNotIn(secret, output + errors)
        return code, output, errors

    def fails(self, code, *arguments, **options):
        """The command fails with this code, prints nothing on the standard output, and returns its message."""
        for extra in ((), ("--json",)):
            found, output, errors = self.run_command(*arguments, *extra, **options)
            self.assertEqual((found, output), (code, ""), errors)
            self.assertTrue(errors)
            self.assertNotIn("Traceback", errors)
        return errors


class ExitCodeTest(CommandTest):
    def test_done(self):
        self.server.answer("GET", "/api/planner", WEEK)
        code, output, errors = self.run_command("meal", "list", "--week", DAY, "--json")
        self.assertEqual((code, json.loads(output), errors), (0, WEEK, ""))
        code, output, errors = self.run_command("meal", "list")
        self.assertEqual((code, errors), (0, ""))
        self.assertIn("Tuesday 2031-01-07, dinner: Onion soup", output)

    def test_an_answer_that_is_not_understood(self):
        self.server.answer("GET", "/api/planner", {"weekStart": "soon"})
        self.fails(1, "meal", "list")

    def test_a_wrong_command(self):
        for arguments in (("meal",), ("meal", "eat"), ("meal", "list", "--week", "20310107"), ("meal", "list", "--we", DAY),
                          ("meal", "remove", DAY), ("meal", "add", "--date", DAY, "--slot", "dinner", "--everyone"),
                          ("meal", "add", "--date", DAY, "--slot", "dinner", "--recipe", "3", "--batch", "2", "--everyone"),
                          ("batch", "edit", "20", "--portions", "0"), ("batch", "edit", "20", "--portions", "2147483648"),
                          ("batch", "cook", "20", "--date", DAY, "--portions", "auto"), ("shopping", "add", "Milk", "--amount", "2 cups"),
                          ("shopping", "at-home", "Milk"), ("shopping", "list", "--from", DAY), ("meal", "edit", DAY, "lunch"),
                          ("recipe", "add", "--file", str(self.home / "missing.json"))):
            with self.subTest(arguments):
                self.fails(2, *arguments)
        self.environ["NUTRITION_URL"] = "https://meals.example.com"
        self.fails(2, "meal", "list")
        self.assertEqual(self.server.sent(), [])

    def test_refused_access(self):
        self.server.answer("GET", "/api/session", {"message": "Pair this device to continue."}, status=401)
        self.assertIn("nutrition pair", self.fails(3, "meal", "list"))
        self.server.answer("GET", "/api/session", {**SESSION, "managesDevices": True})
        self.fails(3, "meal", "list")
        self.token.unlink()
        self.assertIn("not paired", self.fails(3, "meal", "list"))

    def test_a_conflict(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.answer("DELETE", "/api/planner/meals/10", {"message": "This meal changed on another device."}, status=409)
        self.assertIn("Nothing was changed.", self.fails(4, "meal", "remove", DAY, "dinner"))

    def test_an_application_that_cannot_be_reached(self):
        self.server.answer("GET", "/api/session", None, status=502)
        self.fails(5, "meal", "list")

    def test_a_change_that_may_be_saved(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.raw("DELETE", "/api/planner/meals/10", b"")
        code, output, errors = self.run_command("meal", "remove", DAY, "dinner")
        self.assertEqual((code, output), (6, ""))
        self.assertIn("Check the plan", errors)
        self.assertEqual(len(self.server.sent("DELETE")), 1)

    def test_no_single_match(self):
        self.server.answer("GET", "/api/recipes", SUMMARIES)
        self.assertIn("Onion soup (ID 3)", self.fails(7, "recipe", "show", "soup"))
        self.server.answer("GET", "/api/planner", WEEK)
        self.assertIn("Tuesday 2031-01-07, dinner: Onion soup (ID 10)", self.fails(7, "meal", "remove", DAY, "lunch"))
        self.server.answer("GET", "/api/shopping", shopping([line(1, "Salt"), line(1, "Salt", "COUNT")]))
        self.assertIn("Salt (ingredient:1:count)", self.fails(7, "shopping", "tick", "salt"))

    def test_an_unexpected_error_shows_only_its_name(self):
        with mock.patch.object(household.Household, "week", side_effect=RuntimeError(TOKEN)):
            self.assertEqual(self.fails(1, "meal", "list"), "Unexpected error: RuntimeError\n")
        with mock.patch.object(household.Household, "week", side_effect=KeyboardInterrupt):
            self.fails(130, "meal", "list")

    def test_the_server_for_an_assistant_needs_its_package_and_an_access(self):
        with mock.patch.dict(sys.modules, {"mcp": None, "mcp_types": None}):
            sys.modules.pop("nutrition.mcp_server", None)
            for arguments in (("mcp",), ("mcp", "--read-only")):
                code, output, errors = self.run_command(*arguments)
                self.assertEqual((code, output), (2, ""))
                self.assertIn("needs version 2.3 of the Python package mcp", errors)
        self.token.unlink()
        code, output, errors = self.run_command("mcp")
        self.assertEqual((code, output), (3, ""))
        self.assertIn("not paired", errors)
        self.assertEqual(self.server.requests, [])


class OutputTest(CommandTest):
    def test_a_change_prints_the_saved_and_the_earlier_values(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.answer("PUT", "/api/planner/meals/10", meal(slot="LUNCH", version=6))
        code, output, _ = self.run_command("meal", "edit", DAY, "dinner", "--slot", "lunch", "--json")
        self.assertEqual((code, json.loads(output)), (0, {"saved": meal(slot="LUNCH", version=6), "previous": meal(), "deletedBatch": None}))
        code, output, _ = self.run_command("meal", "edit", DAY, "dinner", "--slot", "lunch")
        self.assertLess(output.index("Saved:"), output.index("Before:"))

    def test_a_warning_goes_to_the_standard_error_only(self):
        linked = meal(recipeId=None, batchId=20, cookDate=DAY)
        self.server.answer("GET", "/api/planner", {**WEEK, "meals": [linked]})
        self.server.raw("GET", "/api/batches/20", response(batch()), response(None, 502))
        self.server.answer("DELETE", "/api/planner/meals/10", None, status=204)
        code, output, errors = self.run_command("meal", "remove", DAY, "dinner", "--json")
        self.assertEqual((code, json.loads(output)), (0, {"saved": None, "previous": linked, "deletedBatch": None}))
        self.assertIn("The change was saved", errors)

    def test_a_result_that_cannot_be_printed_says_that_the_change_was_saved(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.answer("DELETE", "/api/planner/meals/10", None, status=204)
        for arguments, expected in ((("meal", "remove", DAY, "dinner"), "The change was saved"), (("meal", "list"), "The result could not")):
            with self.subTest(arguments), open("/dev/full", "w") as full:
                done = subprocess.run([sys.executable, "-c", "from nutrition.cli import main; main()", *arguments], stdout=full,
                                      stderr=subprocess.PIPE, text=True, env={**self.environ, "PYTHONPATH": os.pathsep.join(sys.path)})
                self.assertEqual(done.returncode, 1)
                self.assertEqual(len(done.stderr.splitlines()), 1)
                self.assertIn(expected, done.stderr)

    def test_control_characters_of_the_application_are_removed(self):
        self.server.answer("GET", "/api/recipes", [{**SUMMARIES[0], "name": "\x1b[2JSoup\nNext\u202e"}])
        code, output, _ = self.run_command("recipe", "list")
        self.assertEqual((code, output), (0, "[2JSoup Next, 4 portions (ID 3)\n"))
        self.server.answer("GET", "/api/recipes", {"message": "\x1b]0;title\x07 No\r\n"}, status=409)
        self.assertNotIn("\x1b", self.fails(4, "recipe", "list"))

    def test_the_help_lists_the_exit_codes(self):
        code, output, errors = self.run_command("--help")
        self.assertEqual((code, errors), (0, ""))
        for number in range(8):
            self.assertIn(f"\n  {number}  ", output)
        self.assertIn("\n  130  ", output)


class ArgumentTest(CommandTest):
    def test_a_key_in_the_arguments_is_not_repeated(self):
        for arguments in (("pair", KEY), (KEY,), ("meal", KEY), ("pair", f"--key={KEY}"), ("--key", KEY), ("meal", "list", KEY)):
            with self.subTest(arguments):
                self.fails(2, *arguments)

    def test_pairing_reads_the_standard_input(self):
        self.token.unlink()
        self.server.answer("POST", "/api/pair", SESSION, headers=[("Set-Cookie", f"nutrition_device={TOKEN}; Secure")])
        code, output, _ = self.run_command("pair", "--json", given=f"{KEY}\n")
        self.assertEqual((code, json.loads(output)), (0, {"householdName": "Test household"}))
        self.assertEqual(self.server.sent()[0].body, {"key": KEY.replace("-", "")})

    def test_a_recipe_comes_from_a_file_or_the_standard_input(self):
        draft = {name: SOUP[name] for name in ("name", "basePortions", "ingredients", "steps")}
        self.server.answer("POST", "/api/recipes", SOUP, status=201)
        file = self.home / "soup.json"
        file.write_text(json.dumps(draft))
        self.assertEqual(self.run_command("recipe", "add", "--file", str(file))[0], 0)
        self.assertEqual(self.run_command("recipe", "add", "--file", "-", given=json.dumps(draft))[0], 0)
        self.assertEqual([request.body for request in self.server.sent("POST")], [draft, draft])
        self.fails(2, "recipe", "add", "--file", "-", given="{")

    def test_amounts(self):
        self.server.answer("GET", "/api/shopping", shopping())
        self.server.answer("POST", "/api/shopping/items", item(1, "Milk"), status=201)
        for value, quantity, unit in (("2", "2", "COUNT"), ("500 g", "500", "G"), ("0,5 kg", "0.5", "KG"), ("1.25L", "1.25", "L"), ("5ML", "5", "ML")):
            with self.subTest(value):
                self.assertEqual(self.run_command("shopping", "add", "Milk", "--amount", value)[0], 0)
                self.assertEqual(self.server.sent("POST")[-1].body["amount"], {"quantity": quantity, "unit": unit})

    def test_the_version_that_a_person_saw_is_sent(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.answer("GET", "/api/batches/20", batch())
        self.server.answer("GET", "/api/shopping", shopping([line(1, "Flour")], [item(7, "Milk")]))
        self.server.answer("PUT", "/api/planner/meals/10", meal())
        self.server.answer("PUT", "/api/batches/20", batch())
        self.server.answer("POST", "/api/batches/20/cook", batch())
        self.server.answer("PUT", "/api/shopping/items/7", item(7, "Milk"))
        self.server.answer("PUT", "/api/shopping/at-home", line(1, "Flour"))
        for path in ("/api/planner/meals/10", "/api/batches/20", "/api/shopping/items/7"):
            self.server.answer("DELETE", path, None, status=204)
        for arguments in (("meal", "edit", DAY, "dinner", "--slot", "lunch"), ("meal", "remove", DAY, "dinner"),
                          ("batch", "edit", "20", "--portions", "4"), ("batch", "cook", "20", "--date", DAY, "--portions", "4"),
                          ("batch", "remove", "20"), ("shopping", "edit", "Milk", "--name", "Oat milk"), ("shopping", "remove", "Milk"),
                          ("shopping", "at-home", "Flour", "--clear")):
            with self.subTest(arguments):
                self.server.requests.clear()
                self.assertEqual(self.run_command(*arguments, "--seen-version", "99")[0], 0)
                request, = self.server.sent("POST", "PUT", "DELETE")
                self.assertEqual(str((request.body or request.query)["version"]), "99")

    def test_a_meal_moves_to_another_date(self):
        self.server.answer("GET", "/api/planner", WEEK)
        self.server.answer("PUT", "/api/planner/meals/10", meal(date="2031-01-08"))
        self.assertEqual(self.run_command("meal", "edit", DAY, "dinner", "--date", "2031-01-08")[0], 0)
        self.assertEqual(self.server.sent("PUT")[0].body["date"], "2031-01-08")

    def test_diners_can_be_repeated_or_listed(self):
        self.server.answer("GET", "/api/members", [{"id": number, "name": name, "role": "ADULT"} for number, name in enumerate(("Alex", "Sam"), 1)])
        self.server.answer("GET", "/api/recipes", SUMMARIES)
        self.server.answer("POST", "/api/planner/meals", meal(), status=201)
        start = ("meal", "add", "--date", DAY, "--slot", "dinner", "--recipe", "rice")
        for diners in (("--diner", "Alex", "Sam"), ("--diner", "Alex", "--diner", "Sam"), ("--everyone",)):
            self.assertEqual(self.run_command(*start, *diners)[0], 0)
            self.assertEqual(self.server.sent("POST")[-1].body["dinerIds"], [1, 2])


if __name__ == "__main__":
    unittest.main()
