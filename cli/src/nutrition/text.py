"""The lines for a person. Nothing here prints: `cli.py` cleans and prints each line."""

import re
import unicodedata
from datetime import date

WEEKDAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
UNITS = {"COUNT": "", "G": " g", "KG": " kg", "ML": " ml", "L": " l"}


def clean(text):
    """One line without characters that could control the terminal or hide text."""
    return without_hidden(re.sub("[\r\n\t\u2028\u2029]+", " ", text))


def without_hidden(text, kept=""):
    """The text without control and hidden characters, except those in `kept`."""
    return "".join(letter for letter in text if letter in kept or unicodedata.category(letter) not in ("Cc", "Cf", "Cs"))


def day(value):
    return f"{WEEKDAYS[date.fromisoformat(value).weekday()]} {value}"


def quantity(amount):
    return amount["quantity"] + UNITS[amount["unit"]]


def count(number, one):
    return f"{number} {one}" if number == 1 else f"{number} {one}s"


def _indented(lines):
    return [f"  {line}" for line in lines]


def _or_nothing(lines, nothing):
    return lines or [nothing]


def meal(entry):
    lines = [f"{day(entry['date'])}, {entry['slot'].lower()}: {entry['recipeName']} (ID {entry['id']}, version {entry['version']})"]
    by_hand = ", set by hand" if entry["portionOverride"] is not None else ""
    lines.append(f"  {count(entry['portions'], 'portion')}{by_hand}, for {', '.join(diner['name'] for diner in entry['diners'])}")
    if entry["batchId"] is not None:
        cooked = f", cook date {day(entry['cookDate'])}" if entry["cookDate"] else ""
        lines.append(f"  Batch {entry['batchId']}{cooked}")
    if entry["beforeCookDate"]:
        lines.append("  Warning: this meal is before the cook date of its batch.")
    return lines


def week(answer):
    lines = [f"Week of {day(answer['weekStart'])}. Today is {day(answer['today'])}."]
    return lines + _or_nothing([line for entry in answer["meals"] for line in meal(entry)], "No meal is planned.")


def batch(entry):
    planned = entry["recipeId"] is not None
    portions = entry["portions"]
    lines = [f"{day(entry['cookDate'])}: {entry['name']}, {'planned' if planned else 'cooked'} "
             f"(ID {entry['id']}, version {entry['version']})"]
    size = "" if not planned else ", fixed" if entry["fixedYield"] is not None else ", following its meals"
    lines.append(f"  {count(portions['yield'], 'portion')}{size}: {portions['allocated']} for meals, {portions['unassigned']} unassigned")
    if portions["shortage"]:
        lines.append(f"  Warning: {count(portions['shortage'], 'portion')} missing for its meals.")
    for linked in entry["meals"]:
        lines += _indented(meal(linked))
    if entry["snapshot"] is not None:
        lines.append(f"  Recipe when it was cooked, for {count(entry['snapshot']['basePortions'], 'portion')}:")
        lines += _indented(_ingredients(entry["snapshot"]["ingredients"]))
    return lines


def batches(answer):
    lines = [f"Week of {day(answer['weekStart'])}. Today is {day(answer['today'])}."] if "weekStart" in answer else []
    return lines + _or_nothing([line for entry in answer["batches"] for line in batch(entry)], "There is no batch.")


def _ingredients(ingredients):
    return [f"  {entry['name']}: {quantity(entry)}" for entry in ingredients]


def recipe(entry):
    return [f"{entry['name']}, {count(entry['basePortions'], 'portion')} (ID {entry['id']}, version {entry['version']})",
            "  Ingredients:", *_indented(_ingredients(entry["ingredients"])),
            *(["  Steps:"] if entry["steps"] else []),
            *(f"    {number}. {step}" for number, step in enumerate(entry["steps"], start=1))]


def recipes(answer):
    return _or_nothing([f"{entry['name']}, {count(entry['basePortions'], 'portion')} (ID {entry['id']})" for entry in answer],
                       "There is no recipe.")


def recipes_lately(answer):
    lines = [f"Today is {day(answer['today'])}."]
    for entry in answer["recipes"]:
        eaten = f"last eaten {day(entry['lastEaten'])}" if entry["lastEaten"] else "not eaten yet"
        planned = f", planned {day(entry['nextPlanned'])}" if entry["nextPlanned"] else ""
        lines.append(f"{entry['name']}: {eaten}{planned} (ID {entry['id']})")
    return lines


def members(answer):
    return _or_nothing([f"{entry['name']}, {entry['role'].lower()} (ID {entry['id']})" for entry in answer], "There is no member.")


def shopping_entry(entry):
    mark = "[x]" if entry["ticked"] else "[ ]"
    known = f"{entry['ref']}, version {entry['version']}, group {entry['group']}"
    if "ingredientId" not in entry:
        amount = f": {quantity(entry['amount'])}" if entry["amount"] else ""
        # The group alone does not say whether a parent chose it.
        section = f", chosen section {entry['section']}" if entry["section"] is not None else ""
        return [f"{mark} {entry['name']}{amount} ({known}{section})"]
    at_home = f", {quantity(entry['atHome'])} at home" if entry["atHome"] else ""
    return [f"{mark} {entry['name']}: buy {quantity(entry['toBuy'])} ({known})", f"    {quantity(entry['required'])} required{at_home}"]


def shopping(answer):
    lines = [f"Shopping list from {day(answer['start'])} to {day(answer['end'])}."]
    for group in answer["groups"]:
        lines += [f"{group['name']}:", *_indented(line for entry in group["entries"] for line in shopping_entry(entry))]
    if not answer["groups"]:
        lines.append("The list is empty.")
    if answer["batches"]:
        lines.append("Batches of this list:")
    for entry in answer["batches"]:
        lines.append(f"  {day(entry['cookDate'])}: {entry['name']}, {count(entry['plannedPortions'], 'portion')} (ID {entry['id']})")
        if entry["shortage"]:
            lines.append(f"    Warning: {count(entry['shortage'], 'portion')} missing for its meals.")
    if answer["unbatchedMeals"]:
        lines.append("Meals without a batch, so without ingredients on this list:")
    return lines + [f"  {day(entry['date'])}, {entry['slot'].lower()}: {entry['recipeName']}" for entry in answer["unbatchedMeals"]]


def change(show):
    """The lines of a change to an entry that `show` describes."""
    def lines(result):
        shown = ["Saved:", *_indented(show(result["saved"]))] if result["saved"] else ["Removed."]
        if result["previous"]:
            shown += ["Before:", *_indented(show(result["previous"]))]
        if result["deletedBatch"]:
            shown += ["This batch was deleted, because it had no meal left and no fixed portions:", *_indented(batch(result["deletedBatch"]))]
        return shown
    return lines


def paired(answer):
    return [f"Paired with {answer['householdName']}."]


def match(entry):
    place = f"{day(entry['date'])}, {entry['slot'].lower()}: " if "date" in entry else ""
    return f"  {place}{entry['name']} ({entry['ref'] if 'ref' in entry else 'ID ' + str(entry['id'])})"
