"""Finds an entry by the name that a person typed. A partial name never chooses an entry."""

import difflib
import re
import unicodedata

from .errors import NoSingleMatch

SHOWN_MATCHES = 10
_LETTERS = str.maketrans({"œ": "oe", "æ": "ae", "’": "'"})


def plain(text):
    """The text without a difference of capitals, spaces, or Unicode form."""
    return unicodedata.normalize("NFC", " ".join(text.split())).lower()


def folded(text):
    """The text also without accents and ligatures."""
    decomposed = unicodedata.normalize("NFD", plain(text))
    return "".join(letter for letter in decomposed if not unicodedata.combining(letter)).translate(_LETTERS)


def is_id(value):
    return re.fullmatch("[0-9]+", value) is not None


def find(value, entries, label):
    """The entry with this ID or name. Digits are always an ID."""
    if not is_id(value):
        return find_name(value, entries, label)
    for entry in entries:
        if str(entry["id"]) == value:
            return entry
    raise NoSingleMatch(f"No {label} has the ID {value}.")


def find_name(value, entries, label):
    for form in (plain, folded):
        found = [entry for entry in entries if form(entry["name"]) == form(value)]
        if len(found) == 1:
            return found[0]
        if found:
            raise NoSingleMatch(f'The {label} "{value}" matches several entries. Use the ID of one of them.', _shown(found))
    raise NoSingleMatch(f'No {label} has the name "{value}".', _shown(_similar(value, entries)))


def _similar(value, entries):
    words = folded(value).split()
    found = [entry for entry in entries if words and all(word in folded(entry["name"]) for word in words)]
    if found:
        return found
    close = difflib.get_close_matches(folded(value), {folded(entry["name"]) for entry in entries}, SHOWN_MATCHES)
    return [entry for name in close for entry in entries if folded(entry["name"]) == name]


def _shown(entries):
    """An entry of the shopping list has a `ref` in place of an ID."""
    key = "ref" if entries and "ref" in entries[0] else "id"
    return [{key: entry[key], "name": entry["name"]} for entry in entries[:SHOWN_MATCHES]]
