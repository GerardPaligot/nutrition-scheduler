#!/usr/bin/env python3
"""Runs the packed command against the real application. ops/smoke.sh starts it last, with an HTTPS origin and an HTTP address."""

import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

CLI = Path(__file__).resolve().parents[1]
PROGRAM = CLI / "dist" / "nutrition"
# A missing variable must fail the test and never skip it.
ADDRESS = os.environ["SMOKE_ORIGIN"]
ORIGIN = os.environ["SMOKE_PUBLIC_ORIGIN"]
MANAGER_TOKEN = os.environ["SMOKE_MANAGER_TOKEN"]
MANAGER_KEY = os.environ["SMOKE_MANAGER_KEY"]

TAG = str(time.time_ns())
SOUP, RICE, FLOUR = f"Crème soup {TAG}", f"Rice bowl {TAG}", f"Flour {TAG}"
ALEX, ZOE = f"Alex {TAG}", f"Zoé {TAG}"
DAY, NEXT_DAY = "2031-03-04", "2031-03-05"
RANGE = ("--from", "2031-03-03", "--to", "2031-03-09")


class Manager:
    """The managing device that smoke.sh paired, which does what the program cannot do."""

    def __init__(self):
        self.csrf = None
        self.csrf = self.request("GET", "/session")["csrfToken"]

    def request(self, method, path, body=None):
        headers = {"Cookie": f"nutrition_device={MANAGER_TOKEN}", "Origin": ORIGIN, "Content-Type": "application/json"}
        if self.csrf:
            headers["X-CSRF-Token"] = self.csrf
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(f"{ADDRESS}/api{path}", data, headers, method=method)
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=30) as answer:
            content = answer.read()
        return json.loads(content) if content else None

    def programs(self):
        return [device["id"] for device in self.request("GET", "/devices") if device["name"] == "Command line"]


class CommandLineTest(unittest.TestCase):
    """One story, so the steps run in the order of their names and stop at the first failure."""

    @classmethod
    def setUpClass(cls):
        subprocess.run([sys.executable, CLI / "build.py"], check=True, stdout=subprocess.DEVNULL)
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        cls.home = Path(temporary.name)
        cls.token_file = cls.home / "nutrition" / "token"
        cls.manager = Manager()
        cls.outputs = []
        cls.secrets = [MANAGER_TOKEN, MANAGER_KEY, MANAGER_KEY.replace("-", ""), cls.manager.csrf]
        for name, role in ((ALEX, "ADULT"), (ZOE, "CHILD")):
            cls.manager.request("POST", "/members", {"name": name, "role": role})

    def command(self, *arguments, given="", code=0):
        environ = {"PATH": os.environ["PATH"], "HOME": str(self.home), "XDG_CONFIG_HOME": str(self.home),
                   "NUTRITION_URL": ADDRESS, "NUTRITION_ORIGIN": ORIGIN}
        done = subprocess.run([PROGRAM, *arguments], input=given, capture_output=True, text=True, env=environ, timeout=60)
        self.outputs.append(done.stdout + done.stderr)
        self.assertEqual(done.returncode, code, done.stderr)
        if code:
            self.assertEqual(done.stdout, "")
        return done.stdout if code == 0 else done.stderr

    def json(self, *arguments, **options):
        return json.loads(self.command(*arguments, "--json", **options))

    def recipe_file(self, content):
        path = self.home / "recipe.json"
        path.write_text(json.dumps(content))
        return str(path)

    def test_1_a_managing_key_is_refused(self):
        before = self.manager.programs()
        message = self.command("pair", given=MANAGER_KEY + "\n", code=3)
        self.assertIn("Command line", message)
        self.assertEqual([path.name for path in self.home.rglob("*") if path.is_file()], [])
        added, = set(self.manager.programs()) - set(before)
        self.manager.request("DELETE", f"/devices/{added}")

    def test_2_a_normal_key_pairs(self):
        key = self.manager.request("POST", "/devices/key")["key"]
        self.assertIn("Paired with", self.command("pair", given=key + "\n"))
        self.assertEqual(stat.S_IMODE(self.token_file.stat().st_mode), 0o600)
        self.secrets += [key, key.replace("-", ""), self.token_file.read_text().strip()]
        self.assertEqual(len(self.manager.programs()), 1)

    def test_3_recipes_and_meals(self):
        draft = {"name": SOUP, "basePortions": 2, "ingredients": [{"name": FLOUR, "quantity": "250.5", "unit": "G"}], "steps": ["Mix."]}
        soup = self.json("recipe", "add", "--file", self.recipe_file(draft))["saved"]
        self.assertEqual({name: soup[name] for name in draft}, draft)
        self.json("recipe", "add", "--file", "-", given=json.dumps({**draft, "name": RICE}))
        # Without its accents and capitals.
        self.assertEqual(self.json("recipe", "show", f"creme SOUP {TAG}"), soup)

        meal = self.json("meal", "add", "--date", DAY, "--slot", "dinner", "--recipe", SOUP, "--diner", ALEX)["saved"]
        self.assertEqual((meal["recipeName"], meal["portions"], meal["batchId"]), (SOUP, 1, None))
        edited = self.json("meal", "edit", DAY, "dinner", "--slot", "lunch", "--diner", ALEX, f"zoe {TAG}")
        self.assertEqual((edited["saved"]["slot"], edited["saved"]["portions"], edited["previous"]), ("LUNCH", 2, meal))
        self.assertEqual(self.json("meal", "remove", DAY, "lunch"), {"saved": None, "previous": edited["saved"], "deletedBatch": None})

    def test_4_meals_with_batches(self):
        add = ("meal", "add", "--slot", "dinner", "--diner", ALEX, "--date")
        first = self.json(*add, DAY, "--recipe", SOUP, "--cook-date", DAY)["saved"]
        batch = str(first["batchId"])
        second = self.json(*add, NEXT_DAY, "--batch", batch, "--portions", "3")["saved"]
        self.assertEqual((second["batchId"], second["portions"]), (first["batchId"], 3))
        # Another change of the batch gave it a new version.
        self.command("meal", "edit", DAY, "dinner", "--portions", "2", "--seen-version", "99", code=4)
        moved = self.json("meal", "edit", NEXT_DAY, "dinner", "--no-batch")
        self.assertEqual((moved["saved"]["recipeName"], moved["saved"]["batchId"], moved["deletedBatch"]), (SOUP, None, None))
        self.json("meal", "remove", NEXT_DAY, "dinner")
        self.assertEqual(self.json("meal", "remove", DAY, "dinner")["deletedBatch"]["id"], first["batchId"])
        self.command("batch", "edit", batch, "--portions", "2", code=7)

    def test_5_batches(self):
        def planned():
            return str(self.json("meal", "add", "--date", DAY, "--slot", "dinner", "--recipe", SOUP, "--cook-date", DAY, "--diner", ALEX)["saved"]["batchId"])

        batch = planned()
        edited = self.json("batch", "edit", batch, "--portions", "4", "--cook-date", "2031-03-03")
        self.assertEqual((edited["saved"]["fixedYield"], edited["saved"]["cookDate"], edited["previous"]["fixedYield"]), (4, "2031-03-03", None))
        self.command("batch", "remove", batch, code=4)
        self.assertIsNone(self.json("meal", "remove", DAY, "dinner")["deletedBatch"])
        self.assertEqual(self.json("batch", "remove", batch)["previous"]["id"], int(batch))

        batch = planned()
        today = self.json("meal", "list")["today"]
        cooked = self.json("batch", "cook", batch, "--date", today, "--portions", "2")["saved"]
        self.assertEqual((cooked["cookedYield"], cooked["recipeId"], cooked["snapshot"]["name"]), (2, None, SOUP))
        self.json("meal", "remove", DAY, "dinner")

    def test_6_the_shopping_list(self):
        self.json("meal", "add", "--date", DAY, "--slot", "dinner", "--recipe", SOUP, "--cook-date", DAY, "--diner", ALEX, "--portions", "2")

        def entries():
            return {entry["name"]: entry for group in self.json("shopping", "list", *RANGE)["groups"] for entry in group["entries"]}

        self.assertEqual(entries()[FLOUR]["toBuy"], {"quantity": "251", "unit": "G"})
        self.assertTrue(self.json("shopping", "tick", FLOUR, *RANGE)["saved"]["ticked"])
        self.assertFalse(self.json("shopping", "untick", FLOUR, *RANGE)["saved"]["ticked"])
        at_home = self.json("shopping", "at-home", FLOUR, "--amount", "0,1 kg", *RANGE)["saved"]
        self.assertEqual((at_home["atHome"], at_home["toBuy"]), ({"quantity": "0.1", "unit": "KG"}, {"quantity": "151", "unit": "G"}))
        self.assertIsNone(self.json("shopping", "at-home", FLOUR, "--clear", *RANGE)["saved"]["atHome"])
        self.command("shopping", "at-home", FLOUR, "--amount", "1 l", *RANGE, code=2)

        soap = f"Soap {TAG}"
        item = self.json("shopping", "add", soap, "--amount", "2", "--section", "bakery", *RANGE)["saved"]
        self.assertEqual((item["amount"], item["group"]), ({"quantity": "2", "unit": "COUNT"}, "Bakery"))
        edited = self.json("shopping", "edit", item["ref"], "--no-amount", "--no-section", *RANGE)
        self.assertEqual((edited["saved"]["amount"], edited["saved"]["section"], edited["previous"]), (None, None, item))
        self.assertTrue(self.json("shopping", "tick", soap, *RANGE)["saved"]["ticked"])
        self.assertFalse(self.json("shopping", "untick", soap, *RANGE)["saved"]["ticked"])
        self.assertIsNone(self.json("shopping", "remove", soap, *RANGE)["saved"])
        self.assertNotIn(soap, entries())

    def test_7_every_read(self):
        reads = {("meal", "list", "--week", DAY): SOUP, ("batch", "list", "--week", DAY): SOUP, ("batch", "list", "--all"): SOUP,
                 ("recipe", "list"): RICE, ("recipe", "show", SOUP): FLOUR, ("recipe", "lately"): RICE, ("member", "list"): ZOE,
                 ("shopping", "list", *RANGE): FLOUR, ("shopping", "list"): "", ("meal", "list"): "", ("batch", "list"): ""}
        for arguments, expected in reads.items():
            with self.subTest(arguments):
                self.assertIn(expected, self.command(*arguments))
                self.assertIn(expected, json.dumps(self.json(*arguments), ensure_ascii=False))

    def test_8_a_conflict_and_an_unknown_name_change_nothing(self):
        read = self.json("recipe", "show", RICE)
        saved = self.json("recipe", "edit", RICE, "--file", self.recipe_file({**read, "steps": ["Boil.", "Eat."]}))
        self.assertEqual((saved["saved"]["steps"], saved["previous"]), (["Boil.", "Eat."], read))
        self.assertIn("Nothing was changed.", self.command("recipe", "edit", RICE, "--file", self.recipe_file({**read, "basePortions": 9}), code=4))
        self.assertEqual(self.json("recipe", "show", RICE), saved["saved"])

        before = self.json("meal", "list", "--week", DAY)
        message = self.command("meal", "add", "--date", DAY, "--slot", "lunch", "--recipe", f"soup {TAG}", "--diner", ALEX, code=7)
        self.assertIn(SOUP, message)
        self.assertEqual(self.json("meal", "list", "--week", DAY), before)

    def test_9_a_removed_device_has_no_access(self):
        device, = self.manager.programs()
        self.manager.request("DELETE", f"/devices/{device}")
        self.assertIn("nutrition pair", self.command("meal", "list", code=3))
        self.command("meal", "remove", DAY, "dinner", code=3)
        self.assertEqual(self.manager.programs(), [])

    @classmethod
    def tearDownClass(cls):
        printed = "\n".join(cls.outputs)
        assert len(cls.outputs) > 50, "The steps did not run."
        assert len(cls.secrets) == 7, "The program was not paired."
        for secret in cls.secrets:
            assert secret.lower() not in printed.lower(), "An output holds a secret."
        assert not re.search("Traceback", printed), "An output holds a traceback."


if __name__ == "__main__":
    unittest.main(failfast=True)
