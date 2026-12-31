"""Every read and change of the household's plan. It prints nothing, returns dicts, and raises the errors of `errors.py`."""

import re

from .access import load_access
from .api import (BATCH, BATCH_WEEK, ITEM, LINE, MEAL, MEMBER, RECIPE, RECIPE_CONTENT, RECIPE_SUMMARY, RECIPE_USES, SHOPPING,
                  WEEK, WHOLE, Api, Mismatch, checked, matched)
from .errors import Conflict, NoSingleMatch, NutritionError, UsageProblem
from .names import SHOWN_MATCHES, find, find_name, folded, is_id, plain
from .text import day

PORTIONS_LIMIT = 2_147_483_647

AUTO = "auto"
"""The portions follow the diners, or the meals of the batch."""
EVERYONE = object()
KEEP = object()
"""No change of a value that None clears."""

_REF_PATTERN = re.compile("item:[0-9]+|ingredient:[0-9]+:(count|mass|volume)")


def open_household(environ, read_only=False):
    """The household of the saved access. With `read_only`, no change can leave the program."""
    settings, token = load_access(environ)
    api = Api(settings.address, settings.origin, token, read_only=read_only)
    api.session()
    return Household(api)


class Household:
    def __init__(self, api):
        self._api = api

    # Reads

    def week(self, date=None):
        return self._api.read("/api/planner", WEEK, _week_of(date))

    def batches(self, date=None):
        return self._api.read("/api/batches", BATCH_WEEK, _week_of(date))

    def all_batches(self):
        return {"batches": self._api.read("/api/batches/options", [BATCH])}

    def recipes(self):
        return self._api.read("/api/recipes", [RECIPE_SUMMARY])

    def recipe(self, recipe):
        return self._api.read(f"/api/recipes/{self._recipe_id(recipe)}", RECIPE)

    def recipes_lately(self):
        return self._api.read("/api/planner/recipes", RECIPE_USES)

    def members(self):
        return self._api.read("/api/members", [MEMBER])

    def shopping(self, start=None, end=None):
        shown = _List(self._raw_list(start, end)).shown
        entries = shown["ingredients"] + shown["items"]
        return {"start": shown["start"], "end": shown["end"], "groups": _groups(shown, entries),
                "batches": shown["batches"], "unbatchedMeals": shown["unbatchedMeals"]}

    # Meals

    def add_meal(self, date, slot, diners, recipe=None, batch=None, cook_date=None, portions=None):
        if (recipe is None) == (batch is None):
            raise UsageProblem("A meal needs either a recipe or a batch.")
        if batch is not None and cook_date is not None:
            raise UsageProblem("A cook date plans a new batch, so it needs a recipe and no batch.")
        diner_ids = self._diner_ids(diners)
        body = {"date": date, "slot": slot.upper(), "dinerIds": diner_ids, "portionOverride": _override(portions, diner_ids, None),
                **self._new_source(recipe, batch, cook_date)}
        return _change(saved=self._api.write("POST", "/api/planner/meals", MEAL, body))

    def edit_meal(self, date, meal, *, new_date=None, slot=None, recipe=None, batch=None, cook_date=None, no_batch=False,
                  diners=None, portions=None, seen_version=None):
        if not no_batch and all(option is None for option in (new_date, slot, recipe, batch, cook_date, diners, portions)):
            raise _nothing_to_change()
        if batch is not None and (recipe is not None or cook_date is not None or no_batch):
            raise UsageProblem("A batch already has a recipe and a cook date. Give either the batch or the other options.")
        if no_batch and (recipe is not None or cook_date is not None):
            raise UsageProblem("A recipe alone already gives a meal without a batch, and a cook date plans a batch.")
        previous = self._meal(date, meal)
        left = self._batch_of(previous)
        if recipe is not None or batch is not None:
            source = self._new_source(recipe, batch, cook_date)
        elif cook_date is not None:
            if left is not None:
                raise UsageProblem("This meal already has a batch. To plan a new batch, also give the recipe.")
            source = {"recipeId": previous["recipeId"], "newCookDate": cook_date}
        elif no_batch and left is not None:
            source = {"recipeId": left["recipeId"] or left["sourceRecipeId"]}
            if source["recipeId"] is None:
                raise UsageProblem("No recipe matches this batch. Give a recipe for the meal.")
        elif left is not None:
            source = {"batchId": left["id"]}
        else:
            source = {"recipeId": previous["recipeId"]}
        diner_ids = [diner["id"] for diner in previous["diners"]] if diners is None else self._diner_ids(diners)
        body = {"date": new_date or previous["date"], "slot": (slot or previous["slot"]).upper(), "dinerIds": diner_ids,
                "portionOverride": _override(portions, diner_ids, previous["portionOverride"]),
                "version": _version(seen_version, previous), **source}
        saved = self._api.write("PUT", f"/api/planner/meals/{previous['id']}", MEAL, body)
        return self._with_deleted_batch(_change(saved, previous), left if saved["batchId"] != previous["batchId"] else None)

    def remove_meal(self, date, meal, seen_version=None):
        previous = self._meal(date, meal)
        left = self._batch_of(previous)
        self._api.write("DELETE", f"/api/planner/meals/{previous['id']}", None, query={"version": _version(seen_version, previous)})
        return self._with_deleted_batch(_change(previous=previous), left)

    # Batches

    def edit_batch(self, batch, cook_date=None, portions=None, seen_version=None):
        if cook_date is None and portions is None:
            raise _nothing_to_change()
        previous = self._batch(batch, exact=True)
        fixed = previous["fixedYield"] if portions is None else None if portions == AUTO else portions
        saved = self._api.write("PUT", f"/api/batches/{previous['id']}", BATCH, {
            "cookDate": cook_date or previous["cookDate"], "fixedYield": fixed, "version": _version(seen_version, previous),
        }, empty=True)
        return _change(saved, previous, deleted_batch=previous if saved is None else None)

    def cook_batch(self, batch, date, portions, seen_version=None):
        previous = self._batch(batch, exact=True)
        return _change(self._api.write("POST", f"/api/batches/{previous['id']}/cook", BATCH, {
            "cookDate": date, "cookedYield": portions, "version": _version(seen_version, previous),
        }), previous)

    def remove_batch(self, batch, seen_version=None):
        previous = self._batch(batch, exact=True)
        self._api.write("DELETE", f"/api/batches/{previous['id']}", None, query={"version": _version(seen_version, previous)})
        return _change(previous=previous)

    # Recipes

    def add_recipe(self, draft):
        if isinstance(draft, dict) and draft.keys() & {"id", "version"}:
            raise UsageProblem("A new recipe has no id and no version. Remove them from the file.")
        return _change(self._api.write("POST", "/api/recipes", RECIPE, _draft(draft, RECIPE_CONTENT)))

    def edit_recipe(self, recipe, draft):
        body = _draft(draft, {"id": WHOLE, **RECIPE_CONTENT, "version": WHOLE})
        number = self._recipe_id(recipe)
        if body.pop("id") != number:
            raise UsageProblem("The file holds another recipe than the one that you named.")
        previous = checked(self._api.read(f"/api/recipes/{number}"), RECIPE, exact=True)
        return _change(self._api.write("PUT", f"/api/recipes/{number}", RECIPE, body), previous)

    # Shopping list

    def add_item(self, name, amount=None, section=None, start=None, end=None):
        shown = _List(self._raw_list(start, end)).shown
        return _change(_with_ref(self._api.write("POST", "/api/shopping/items", ITEM, {
            "start": shown["start"], "end": shown["end"], "name": name, "amount": amount, "section": _spelling(section, shown),
        })))

    def edit_item(self, entry, *, name=None, amount=KEEP, section=KEEP, start=None, end=None, seen_version=None):
        if name is None and amount is KEEP and section is KEEP:
            raise _nothing_to_change()
        found = _List(self._raw_list(start, end))
        previous = found.item(entry)
        saved = self._api.write("PUT", f"/api/shopping/items/{previous['id']}", ITEM, {
            "name": previous["name"] if name is None else name,
            "amount": previous["amount"] if amount is KEEP else amount,
            "section": previous["section"] if section is KEEP else _spelling(section, found.shown),
            "sectionChanged": section is not KEEP,
            "version": _version(seen_version, previous),
        })
        return _change(_with_ref(saved), previous)

    def remove_item(self, entry, start=None, end=None, seen_version=None):
        previous = _List(self._raw_list(start, end)).item(entry)
        self._api.write("DELETE", f"/api/shopping/items/{previous['id']}", None, query={"version": _version(seen_version, previous)})
        return _change(previous=previous)

    def tick(self, entry, ticked, start=None, end=None):
        found = _List(self._raw_list(start, end))
        previous = found.entry(entry)
        if "ingredientId" in previous:
            # The server refuses the tick if the quantity to buy changed since this read.
            saved = self._api.write("PUT", "/api/shopping/tick", LINE,
                                    {**found.line_key(previous), "ticked": ticked, "toBuy": previous["toBuy"]})
        else:
            saved = self._api.write("PUT", f"/api/shopping/items/{previous['id']}/tick", ITEM, {"ticked": ticked})
        return _change(_with_ref(saved), previous)

    def set_at_home(self, entry, amount, start=None, end=None, seen_version=None):
        found = _List(self._raw_list(start, end))
        previous = found.entry(entry)
        if "ingredientId" not in previous:
            raise UsageProblem("Only an ingredient of the plan has an amount at home.")
        saved = self._api.write("PUT", "/api/shopping/at-home", LINE,
                                {**found.line_key(previous), "version": _version(seen_version, previous), "atHome": amount})
        return _change(_with_ref(saved), previous)

    # Entries

    def _recipe_id(self, recipe):
        return find(recipe, self.recipes(), "recipe")["id"]

    def _diner_ids(self, diners):
        members = self.members()
        chosen = members if diners is EVERYONE else [find(diner, members, "member") for diner in diners]
        if not chosen:
            raise UsageProblem("A meal needs at least one diner.")
        return list(dict.fromkeys(member["id"] for member in chosen))

    def _new_source(self, recipe, batch, cook_date):
        if batch is not None:
            # Read it first, so that an unknown ID is not reported as a conflict.
            return {"batchId": self._batch(batch)["id"]}
        source = {"recipeId": self._recipe_id(recipe)}
        return source if cook_date is None else {**source, "newCookDate": cook_date}

    def _meal(self, date, meal):
        """The meal of that exact date, by its slot or its ID."""
        # Unchecked, because the check drops the unknown fields that stop an edit.
        week = self._api.read("/api/planner", query=_week_of(date))
        meals = [(entry, raw) for entry, raw in zip(checked(week, WEEK)["meals"], week["meals"]) if entry["date"] == date]
        found = [raw for entry, raw in meals if meal.lower() == entry["slot"].lower() or meal == str(entry["id"])]
        if len(found) != 1:
            matches = [{"id": entry["id"], "name": entry["recipeName"], "date": entry["date"], "slot": entry["slot"]} for entry, _ in meals]
            problem = f"Several meals match {meal} on {day(date)}. Use an ID." if found else f"No meal matches {meal} on {day(date)}."
            raise NoSingleMatch(problem, matches[:SHOWN_MATCHES])
        return checked(found[0], MEAL, exact=True)

    def _batch(self, batch, exact=False):
        batch = str(batch)
        if not is_id(batch):
            raise UsageProblem("Name a batch by its ID. See nutrition batch list --all.")
        return checked(self._api.read(f"/api/batches/{batch}"), BATCH, exact)

    def _batch_of(self, meal):
        if meal["batchId"] is None:
            return None
        try:
            return self._batch(meal["batchId"])
        except NoSingleMatch:
            raise Conflict("The batch of this meal was deleted in the meantime. Nothing was changed.") from None

    def _with_deleted_batch(self, change, left):
        """Says whether the server deleted the batch that the meal left. The change is saved, so no failure here can hide it."""
        if left is not None and left["recipeId"] is not None and left["fixedYield"] is None:
            try:
                self._batch(left["id"])
            except NoSingleMatch:
                change["deletedBatch"] = left
            except (NutritionError, KeyboardInterrupt):
                change["warning"] = (f"The change was saved, but the program could not check whether batch {left['id']} "
                                     "was deleted with its last meal.")
        return change

    def _raw_list(self, start, end):
        if (start is None) != (end is None):
            raise UsageProblem("Give both dates of the shopping list, or neither.")
        return self._api.read("/api/shopping", query=None if start is None else {"start": start, "end": end})


class _List:
    """A shopping list as it was read. Each entry gets a `ref`, because items and ingredients can have the same ID."""

    def __init__(self, raw):
        self.shown = checked(raw, SHOPPING)
        for entry in self.shown["ingredients"] + self.shown["items"]:
            _with_ref(entry)
        self._raw_items = raw["items"]

    def entry(self, value):
        entries = self.shown["ingredients"] + self.shown["items"]
        if not _REF_PATTERN.fullmatch(value.lower()):
            return find_name(value, entries, "entry of the list")
        for entry in entries:
            if entry["ref"] == value.lower():
                return entry
        raise NoSingleMatch(f"No entry of the list is {value}.")

    def item(self, value):
        """An added item, before its edit or removal."""
        found = self.entry(value)
        if "ingredientId" in found:
            raise UsageProblem("This ingredient comes from the plan.")
        return _with_ref(checked(self._raw_items[self.shown["items"].index(found)], ITEM, exact=True))

    def line_key(self, line):
        return {"start": self.shown["start"], "end": self.shown["end"], "ingredientId": line["ingredientId"], "family": line["family"]}


def _week_of(date):
    return None if date is None else {"week": date}


def _change(saved=None, previous=None, deleted_batch=None):
    return {"saved": saved, "previous": previous, "deletedBatch": deleted_batch}


def _nothing_to_change():
    return UsageProblem("Give at least one value to change.")


def _version(seen_version, previous):
    return previous["version"] if seen_version is None else seen_version


def _override(portions, diner_ids, current):
    """A number that equals the diners follows them again, as in the interface."""
    if portions is None:
        return current
    return None if portions in (AUTO, len(diner_ids)) else portions


def _draft(draft, shape):
    try:
        return matched(draft, shape, exact=True)
    except Mismatch as problem:
        place = problem.path or "the whole file"
        if problem.unknown:
            raise UsageProblem(f"The recipe has an unknown field: {place}.") from None
        raise UsageProblem(f"The recipe has a missing or wrong value: {place}. A quantity must be a text, such as \"1.5\".") from None


def _with_ref(entry):
    if "ingredientId" in entry:
        entry["ref"] = f"ingredient:{entry['ingredientId']}:{entry['family'].lower()}"
    else:
        entry["ref"] = f"item:{entry['id']}"
    return entry


def _spelling(section, shown):
    """The spelling that the household already uses. Another one would rename the section in all lists."""
    if section is None:
        return None
    return next((name for name in shown["sections"] if plain(name) == plain(section)), section)


def _groups(shown, entries):
    """The order of the interface: see `sectionGroups` in frontend/src/scripts/shopping-model.ts."""
    order = shown["order"]
    middle = len(order["entries"])
    ranks = {(place["kind"], place["id"]): index for index, place in enumerate(order["entries"])}
    ranks |= {(place["kind"], place["id"]): middle + 1 + index for index, place in enumerate(order["atEnd"])}

    def rank(entry):
        key = ("INGREDIENT", entry["ingredientId"]) if "ingredientId" in entry else ("ITEM", entry["id"])
        return ranks.get(key, middle), folded(entry["name"])

    groups = {name: [] for name in shown["sections"]}
    for entry in entries:
        groups.setdefault(entry["group"], []).append(entry)
    return [{"name": name, "entries": sorted(found, key=rank)} for name, found in groups.items() if found]
