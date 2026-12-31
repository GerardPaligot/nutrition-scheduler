"""The command: arguments, standard streams, and exit codes. Only this module reads `sys.argv` or prints."""

import argparse
import getpass
import json
import os
import re
import sys

from . import text
from .access import load_access, pair
from .api import is_date
from .errors import NutritionError, UsageProblem
from .household import AUTO, EVERYONE, KEEP, PORTIONS_LIMIT, open_household

_AMOUNT_PATTERN = re.compile(r"([0-9]{1,9}(?:[.,][0-9]{1,6})?)\s*(g|kg|ml|l)?", re.IGNORECASE)

EXIT_CODES = """exit codes:
  0  done
  1  unexpected failure, or an answer that the program does not understand
  2  wrong command, value, or setting
  3  access refused: not paired, or removed on the Household page
  4  conflict: another device changed the data
  5  the application cannot be reached
  6  the change may have been saved: check before you try again
  7  no entry has this name, or several do
  130  stopped with Ctrl-C (a change that was already sent gives 6)
With 2 to 5 and 7, the plan did not change.

settings: NUTRITION_URL is the internal HTTP address of the application, and
NUTRITION_ORIGIN is its public origin. The file config.toml in the folder
~/.config/nutrition can hold them as address and origin."""


def _print(stream, lines):
    """The only place that prints, so that no name can reach a terminal without `clean`."""
    # A stream that the caller closed is None.
    if stream is not None:
        for line in lines:
            print(text.clean(line), file=stream)
        stream.flush()


def _report(lines):
    """Prints on the standard error. A failure must not replace the exit code."""
    try:
        _print(sys.stderr, lines)
    except (OSError, ValueError):
        sys.stderr = None


class Parser(argparse.ArgumentParser):
    def __init__(self, *arguments, private=False, **options):
        super().__init__(*arguments, allow_abbrev=False, formatter_class=argparse.RawDescriptionHelpFormatter, **options)
        self._private = private
        # From Python 3.14, argparse writes colors, which `clean` would break.
        self.color = False

    def error(self, message):
        # The default message repeats the value, which can be a pairing key.
        raise UsageProblem("Unknown command or unexpected value. See nutrition --help." if self._private else message)

    def print_help(self, file=None):
        _print(sys.stdout, self.format_help().splitlines())


def _date(value):
    if not is_date(value):
        raise argparse.ArgumentTypeError("a date must be like 2027-01-05")
    return value


def _whole(value):
    if not re.fullmatch("[0-9]{1,10}", value) or not 1 <= int(value) <= PORTIONS_LIMIT:
        raise argparse.ArgumentTypeError("the portions must be a whole number from 1")
    return int(value)


def _portions(value):
    return AUTO if value == AUTO else _whole(value)


def _version(value):
    if not re.fullmatch("[0-9]{1,18}", value):
        raise argparse.ArgumentTypeError("a version must be a whole number")
    return int(value)


def _amount(value):
    found = _AMOUNT_PATTERN.fullmatch(value.strip())
    if not found:
        raise argparse.ArgumentTypeError("an amount must be like 2, 500g or 0.5kg")
    number, unit = found.groups()
    return {"quantity": number.replace(",", "."), "unit": (unit or "COUNT").upper()}


def _recipe_file(path):
    try:
        if path == "-":
            content = sys.stdin.buffer.read()
        else:
            with open(path, "rb") as file:
                content = file.read()
    except OSError:
        raise UsageProblem("The recipe file cannot be read.") from None
    try:
        return json.loads(content)
    except (ValueError, RecursionError):
        raise UsageProblem("The recipe file is not valid JSON.") from None


def _ask_key():
    if not sys.stdin.isatty():
        return sys.stdin.readline(1000)
    try:
        return getpass.getpass("Pairing key: ")
    except EOFError:
        return ""


def _diners(args):
    return EVERYONE if args.everyone else args.diner


def _range(args):
    return {"start": args.start, "end": args.end}


def _changed(value, cleared):
    """An option that can also be cleared."""
    return None if cleared else KEEP if value is None else value


def _parser():
    main = Parser(prog="nutrition", description="Read and change the plan of the household.", epilog=EXIT_CODES, private=True)
    main.set_defaults(serve=False)
    groups = main.add_subparsers(metavar="command", required=True)

    def group(name, about):
        return groups.add_parser(name, help=about, description=about, private=True).add_subparsers(metavar="action", required=True)

    def command(parent, name, about, run, show, changes=True, seen_version=False, private=False):
        parser = parent.add_parser(name, help=about, description=about, private=private)
        parser.add_argument("--json", action="store_true", help="print JSON")
        if seen_version:
            parser.add_argument("--seen-version", type=_version, metavar="N", help="refuse the change if this is not the current version")
        parser.set_defaults(run=run, show=show, changes=changes)
        return parser

    def read(parent, name, about, run, show):
        return command(parent, name, about, run, show, changes=False)

    command(groups, "pair", "Pair this program, with a key from the standard input.", None, text.paired, private=True)

    about = "Offer the plan as MCP tools, over the standard input and output, until the input closes."
    parser = groups.add_parser("mcp", help=about, description=about, private=True)
    parser.add_argument("--read-only", action="store_true", help="offer only the reads, and refuse every change")
    parser.set_defaults(serve=True)

    # Meals
    meals = group("meal", "Meals of a week.")
    shown = text.change(text.meal)

    def meal_options(parser, new):
        parser.add_argument("--slot", choices=("lunch", "dinner"), required=new)
        source = parser.add_mutually_exclusive_group(required=True) if new else parser
        source.add_argument("--recipe", metavar="R", help="name or ID")
        source.add_argument("--batch", metavar="ID")
        parser.add_argument("--cook-date", type=_date, metavar="DATE", help="plan a new batch of the recipe")
        diners = parser.add_mutually_exclusive_group(required=new)
        diners.add_argument("--diner", nargs="+", action="extend", metavar="M", help="name or ID of a member")
        diners.add_argument("--everyone", action="store_true")
        parser.add_argument("--portions", type=_portions, metavar="N|auto", help="auto follows the diners")

    def saved_meal(parser):
        parser.add_argument("day", type=_date, metavar="DATE")
        parser.add_argument("meal", metavar="MEAL", help="lunch, dinner, or an ID")

    parser = read(meals, "list", "Show a week.", lambda household, args: household.week(args.week), text.week)
    parser.add_argument("--week", type=_date, metavar="DATE", help="any date of the week")
    parser = command(meals, "add", "Plan a meal.", lambda household, args: household.add_meal(
        args.date, args.slot, _diners(args), args.recipe, args.batch, args.cook_date, args.portions), shown)
    parser.add_argument("--date", type=_date, required=True)
    meal_options(parser, new=True)
    parser = command(meals, "edit", "Change a meal.", lambda household, args: household.edit_meal(
        args.day, args.meal, new_date=args.date, slot=args.slot, recipe=args.recipe, batch=args.batch, cook_date=args.cook_date,
        no_batch=args.no_batch, diners=_diners(args), portions=args.portions, seen_version=args.seen_version), shown, seen_version=True)
    saved_meal(parser)
    parser.add_argument("--date", type=_date, help="the new date")
    meal_options(parser, new=False)
    parser.add_argument("--no-batch", action="store_true", help="keep the recipe, without its batch")
    saved_meal(command(meals, "remove", "Remove a meal.", lambda household, args: household.remove_meal(
        args.day, args.meal, args.seen_version), shown, seen_version=True))

    # Batches
    batches = group("batch", "Cooking batches.")
    shown = text.change(text.batch)
    parser = read(batches, "list", "Show the batches of a week.", lambda household, args:
                  household.all_batches() if args.all else household.batches(args.week), text.batches)
    which = parser.add_mutually_exclusive_group()
    which.add_argument("--week", type=_date, metavar="DATE", help="any date of the week")
    which.add_argument("--all", action="store_true", help="show the batches of every week")
    parser = command(batches, "edit", "Change a planned batch.", lambda household, args: household.edit_batch(
        args.batch, args.cook_date, args.portions, args.seen_version), shown, seen_version=True)
    parser.add_argument("batch", metavar="ID")
    parser.add_argument("--cook-date", type=_date, metavar="DATE")
    parser.add_argument("--portions", type=_portions, metavar="N|auto", help="auto follows the meals")
    parser = command(batches, "cook", "Mark a batch as cooked.", lambda household, args: household.cook_batch(
        args.batch, args.date, args.portions, args.seen_version), shown, seen_version=True)
    parser.add_argument("batch", metavar="ID")
    parser.add_argument("--date", type=_date, required=True, help="today or earlier")
    parser.add_argument("--portions", type=_whole, metavar="N", required=True)
    parser = command(batches, "remove", "Delete a planned batch without meals.", lambda household, args: household.remove_batch(
        args.batch, args.seen_version), shown, seen_version=True)
    parser.add_argument("batch", metavar="ID")

    # Recipes
    recipes = group("recipe", "Recipes.")
    shown = text.change(text.recipe)
    read(recipes, "list", "Show the recipes.", lambda household, args: household.recipes(), text.recipes)
    parser = read(recipes, "show", "Show a recipe.", lambda household, args: household.recipe(args.recipe), text.recipe)
    parser.add_argument("recipe", metavar="R", help="name or ID")
    read(recipes, "lately", "Show the recipes, starting with the one eaten longest ago.",
         lambda household, args: household.recipes_lately(), text.recipes_lately)
    parser = command(recipes, "add", "Add a recipe.", lambda household, args: household.add_recipe(_recipe_file(args.file)), shown)
    parser.add_argument("--file", metavar="PATH", required=True, help="a JSON file, or - for the standard input")
    parser = command(recipes, "edit", "Replace a recipe with an edited file of recipe show --json.",
                     lambda household, args: household.edit_recipe(args.recipe, _recipe_file(args.file)), shown)
    parser.add_argument("recipe", metavar="R", help="name or ID")
    parser.add_argument("--file", metavar="PATH", required=True, help="a JSON file, or - for the standard input")

    read(group("member", "Members of the household."), "list", "Show the members.",
         lambda household, args: household.members(), text.members)

    # Shopping list
    shopping = group("shopping", "Shopping list.")
    shown = text.change(text.shopping_entry)

    def dates(parser):
        parser.add_argument("--from", type=_date, metavar="DATE", dest="start", help="first day of the list")
        parser.add_argument("--to", type=_date, metavar="DATE", dest="end", help="last day of the list")
        return parser

    dates(read(shopping, "list", "Show a shopping list.", lambda household, args: household.shopping(**_range(args)), text.shopping))
    parser = dates(command(shopping, "add", "Add an item.", lambda household, args: household.add_item(
        args.name, args.amount, args.section, **_range(args)), shown))
    parser.add_argument("name", metavar="NAME")
    parser.add_argument("--amount", type=_amount, metavar="A", help="such as 2, 500g or 0.5kg")
    parser.add_argument("--section", metavar="S")
    parser = dates(command(shopping, "edit", "Change an added item.", lambda household, args: household.edit_item(
        args.entry, name=args.name, amount=_changed(args.amount, args.no_amount), section=_changed(args.section, args.no_section),
        seen_version=args.seen_version, **_range(args)), shown, seen_version=True))
    parser.add_argument("entry", metavar="ITEM", help="name, or a reference such as item:7")
    parser.add_argument("--name", metavar="N")
    amount = parser.add_mutually_exclusive_group()
    amount.add_argument("--amount", type=_amount, metavar="A", help="such as 2, 500g or 0.5kg")
    amount.add_argument("--no-amount", action="store_true")
    section = parser.add_mutually_exclusive_group()
    section.add_argument("--section", metavar="S")
    section.add_argument("--no-section", action="store_true")
    for name, ticked in (("tick", True), ("untick", False)):
        parser = dates(command(shopping, name, f"{name.capitalize()} an entry.", lambda household, args, ticked=ticked:
                               household.tick(args.entry, ticked, **_range(args)), shown))
        parser.add_argument("entry", metavar="ENTRY", help="name, or a reference such as ingredient:12:mass")
    parser = dates(command(shopping, "remove", "Remove an added item.", lambda household, args: household.remove_item(
        args.entry, seen_version=args.seen_version, **_range(args)), shown, seen_version=True))
    parser.add_argument("entry", metavar="ITEM", help="name, or a reference such as item:7")
    parser = dates(command(shopping, "at-home", "Set the amount of an ingredient at home.", lambda household, args: household.set_at_home(
        args.entry, args.amount, seen_version=args.seen_version, **_range(args)), shown, seen_version=True))
    parser.add_argument("entry", metavar="INGREDIENT", help="name, or a reference such as ingredient:12:mass")
    amount = parser.add_mutually_exclusive_group(required=True)
    amount.add_argument("--amount", type=_amount, metavar="A", help="such as 2, 500g or 0.5kg")
    amount.add_argument("--clear", action="store_true")
    return main


def _result(args):
    if args.run is None:
        return pair(os.environ, _ask_key)
    return args.run(open_household(os.environ), args)


def _serve(args):
    """Prints nothing, because the standard output carries the protocol."""
    # A missing access must stop the start, and not only each call.
    load_access(os.environ)
    try:
        from .mcp_server import serve
    except ImportError:
        raise UsageProblem("nutrition mcp needs version 2.3 of the Python package mcp. The other commands work without it.") from None
    serve(os.environ, args.read_only)
    return 0


def _show(args, result):
    """Prints the result. A failure here must not hide that a change was saved."""
    try:
        warning = result.pop("warning", None) if args.changes else None
        lines = json.dumps(result, ensure_ascii=True, indent=2).splitlines() if args.json else args.show(result)
        _print(sys.stdout, lines)
        if warning:
            _report([warning])
        return 0
    except (Exception, KeyboardInterrupt):
        _forget_output()
        _report(["The change was saved, but its result could not be printed." if args.changes
                 else "The result could not be printed."])
        return 1


def _forget_output():
    """Python writes the rest of a failed output again when it ends, which would replace the exit code."""
    try:
        nowhere = os.open(os.devnull, os.O_WRONLY)
        os.dup2(nowhere, sys.stdout.fileno())
        os.close(nowhere)
    except (AttributeError, OSError, ValueError):
        pass


def run(arguments):
    try:
        for stream in (sys.stdout, sys.stderr):
            if stream is not None:
                stream.reconfigure(errors="backslashreplace")
        args = _parser().parse_args(arguments)
        return _serve(args) if args.serve else _show(args, _result(args))
    except NutritionError as problem:
        _report([problem.message, *(text.match(entry) for entry in problem.matches)])
        return problem.exit_code
    except KeyboardInterrupt:
        _report(["Stopped."])
        return 130
    except Exception as problem:
        _forget_output()
        # No traceback and no message, because they could hold data of a request.
        _report([f"Unexpected error: {type(problem).__name__}"])
        return 1


def main():
    # The packed program ignores a returned value.
    sys.exit(run(sys.argv[1:]))
