"""The requests to the application, and the check of the shape of its answers."""

import http.client
import ipaddress
import json
import re
from dataclasses import dataclass
from datetime import date
from urllib.parse import urlencode, urlsplit

from .access import KEY_LENGTH, TOKEN_PATTERN, Secret
from .errors import (AccessRefused, BadAnswer, Conflict, NoSingleMatch, NotPaired, NutritionError, ReadOnly, Uncertain,
                     Unreachable, UsageProblem)
from .text import UNITS

CONNECT_SECONDS = 5
ANSWER_LIMIT = 10_000_000
DATE_PATTERN = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")

NOT_UNDERSTOOD = "The application gave an answer that this program does not understand. The program and the application may have different versions."
NEWER_APPLICATION = "The application is newer than this program. Update the program before you change this entry."
UNCERTAIN = "The application may have saved this change, and the program cannot know. Check the plan before you try again."
NOT_REACHED = "The application cannot be reached. Check NUTRITION_URL."
NO_ANSWER = "The application did not answer correctly. Try again later."
PAIR_AGAIN = "To pair again, run nutrition pair with a new key from the Household page."


# Shapes. A dict is an object, a list with one shape is a list, and the others are below. They use the names of the API.

class Mismatch(Exception):
    def __init__(self, path, unknown=False):
        super().__init__(path)
        self.path = path
        self.unknown = unknown


@dataclass(frozen=True)
class Maybe:
    """A value that can be null. Its key must still be present."""

    shape: object


@dataclass(frozen=True)
class Value:
    accepts: object


def is_date(value):
    if not isinstance(value, str) or not DATE_PATTERN.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def one_of(*names):
    return Value(lambda value: isinstance(value, str) and value in names)


TEXT = Value(lambda value: isinstance(value, str))
WHOLE = Value(lambda value: type(value) is int)
FLAG = Value(lambda value: isinstance(value, bool))
DATE = Value(is_date)
SLOT = one_of("LUNCH", "DINNER")
UNIT = one_of(*UNITS)

SESSION = {"householdName": TEXT, "managesDevices": FLAG, "csrfToken": TEXT}
MEMBER = {"id": WHOLE, "name": TEXT, "role": one_of("ADULT", "CHILD")}
AMOUNT = {"quantity": TEXT, "unit": UNIT}
INGREDIENT = {"name": TEXT, "quantity": TEXT, "unit": UNIT}
RECIPE_SUMMARY = {"id": WHOLE, "name": TEXT, "basePortions": WHOLE}
RECIPE_CONTENT = {"name": TEXT, "basePortions": WHOLE, "ingredients": [INGREDIENT], "steps": [TEXT]}
RECIPE = {"id": WHOLE, **RECIPE_CONTENT, "version": WHOLE}
RECIPE_USES = {"today": DATE, "recipes": [{"id": WHOLE, "name": TEXT, "lastEaten": Maybe(DATE), "nextPlanned": Maybe(DATE)}]}
MEAL = {
    "id": WHOLE, "date": DATE, "slot": SLOT, "recipeId": Maybe(WHOLE), "recipeName": TEXT,
    "diners": [{"id": WHOLE, "name": TEXT}], "portionOverride": Maybe(WHOLE), "portions": WHOLE, "version": WHOLE,
    "batchId": Maybe(WHOLE), "cookDate": Maybe(DATE), "beforeCookDate": FLAG,
}
WEEK = {"weekStart": DATE, "today": DATE, "meals": [MEAL]}
BATCH = {
    "id": WHOLE, "name": TEXT, "recipeId": Maybe(WHOLE), "sourceRecipeId": Maybe(WHOLE), "cookDate": DATE,
    "fixedYield": Maybe(WHOLE), "cookedYield": Maybe(WHOLE), "version": WHOLE, "meals": [MEAL],
    "portions": {"yield": WHOLE, "allocated": WHOLE, "unassigned": WHOLE, "shortage": WHOLE},
    "preparedPortions": Maybe(WHOLE),
    "snapshot": Maybe({"name": TEXT, "basePortions": WHOLE, "ingredients": [INGREDIENT]}),
}
BATCH_WEEK = {"weekStart": DATE, "today": DATE, "batches": [BATCH]}
LINE = {
    "ingredientId": WHOLE, "name": TEXT, "family": one_of("COUNT", "MASS", "VOLUME"), "required": AMOUNT,
    "atHome": Maybe(AMOUNT), "toBuy": AMOUNT, "version": WHOLE, "ticked": FLAG, "section": Maybe(TEXT), "group": TEXT,
}
ITEM = {
    "id": WHOLE, "name": TEXT, "amount": Maybe(AMOUNT), "section": Maybe(TEXT), "ticked": FLAG, "version": WHOLE, "group": TEXT,
}
_PLACES = [{"kind": one_of("INGREDIENT", "ITEM"), "id": WHOLE}]
SHOPPING = {
    "start": DATE, "end": DATE, "ingredients": [LINE], "items": [ITEM], "sections": [TEXT],
    "order": {"version": WHOLE, "entries": _PLACES, "atEnd": _PLACES},
    "batches": [{"id": WHOLE, "recipeId": WHOLE, "name": TEXT, "cookDate": DATE, "plannedPortions": WHOLE, "shortage": WHOLE}],
    "unbatchedMeals": [{"date": DATE, "slot": SLOT, "recipeName": TEXT}],
}


def matched(value, shape, exact=False, path=""):
    """A copy with only the known fields. Raises Mismatch with the place of the problem."""
    if isinstance(shape, Maybe):
        return None if value is None else matched(value, shape.shape, exact, path)
    if isinstance(shape, Value):
        if not shape.accepts(value):
            raise Mismatch(path)
        return value
    if isinstance(shape, list):
        if not isinstance(value, list):
            raise Mismatch(path)
        return [matched(entry, shape[0], exact, f"{path}[{index}]") for index, entry in enumerate(value)]
    if not isinstance(value, dict):
        raise Mismatch(path)
    prefix = f"{path}." if path else ""
    for name in shape:
        if name not in value:
            raise Mismatch(prefix + name)
    if exact:
        for name in value:
            if name not in shape:
                raise Mismatch(prefix + name, unknown=True)
    return {name: matched(value[name], field, exact, prefix + name) for name, field in shape.items()}


def checked(value, shape, exact=False):
    """An answer of the application, with only the known fields. With `exact`, an unknown field is a problem too."""
    try:
        return matched(value, shape, exact)
    except Mismatch as problem:
        raise BadAnswer(NEWER_APPLICATION if problem.unknown else NOT_UNDERSTOOD) from None


def is_public(address):
    return ipaddress.ip_address(address).is_global


@dataclass(frozen=True)
class _Answer:
    status: int
    cookies: list
    content: bytes

    def json(self):
        try:
            return json.loads(self.content)
        except (ValueError, RecursionError):
            raise BadAnswer(NOT_UNDERSTOOD) from None


class Api:
    def __init__(self, address, origin, token=None, timeout=30, read_only=False):
        parts = urlsplit(address)
        self._host, self._port = parts.hostname, parts.port or 80
        self._origin = origin
        self._token = token
        self._csrf = None
        self._timeout = timeout
        self._read_only = read_only

    def session(self):
        """Reads the session, which every change needs. Refuses a device that manages the others."""
        session = self.read("/api/session", SESSION)
        if session["managesDevices"]:
            raise AccessRefused("This program has the access of a device that manages the others, and refuses to use it. "
                                "Remove its device on the Household page, then pair with a key from that page.")
        # http.client prints an invalid header value in its error.
        if not TOKEN_PATTERN.fullmatch(session["csrfToken"]):
            raise BadAnswer(NOT_UNDERSTOOD)
        self._csrf = Secret(session["csrfToken"])
        return {"householdName": session["householdName"]}

    def read(self, path, shape=None, query=None):
        """The answer with only its known fields, or everything without a shape."""
        connection = self._connect()
        try:
            answer = self._exchange(connection, "GET", path, query)
        except OSError:
            raise Unreachable(NO_ANSWER) from None
        except http.client.IncompleteRead:
            raise Unreachable(NO_ANSWER) from None
        except http.client.HTTPException:
            raise BadAnswer(NOT_UNDERSTOOD) from None
        finally:
            connection.close()
        if answer.status >= 500:
            raise Unreachable(NO_ANSWER)
        if answer.status != 200:
            raise self._refusal(answer, NoSingleMatch) or BadAnswer(NOT_UNDERSTOOD)
        value = answer.json()
        return value if shape is None else checked(value, shape)

    def write(self, method, path, shape, body=None, query=None, empty=False):
        """Sends a change once. Without a shape, the success has no content. With `empty`, it can have none, and gives None."""
        if self._csrf is None:
            self.session()

        def saved(answer):
            if answer.status == 204 and (shape is None or empty):
                return None
            if answer.status in (200, 201) and shape is not None:
                return checked(answer.json(), shape)
            raise BadAnswer(NOT_UNDERSTOOD)

        return self._change(method, path, saved, body, query, {"X-CSRF-Token": self._csrf})

    def offer_key(self, key):
        """Uses a pairing key, and returns the session and the new token."""
        def paired(answer):
            session = checked(answer.json(), SESSION)
            for cookie in answer.cookies:
                token = cookie.partition(";")[0].removeprefix("nutrition_device=")
                if answer.status == 200 and cookie.startswith("nutrition_device=") and TOKEN_PATTERN.fullmatch(token):
                    return {name: session[name] for name in ("householdName", "managesDevices")}, Secret(token)
            raise BadAnswer(NOT_UNDERSTOOD)

        return self._change("POST", "/api/pair", paired, {"key": key}, None, {}, key)

    def _change(self, method, path, success, body, query, headers, key=None):
        """Every way out of here after the connection is a success, a clear refusal, or Uncertain."""
        if self._read_only:
            raise ReadOnly("This server can only read the plan. Nothing was changed.")
        try:
            data = None if body is None else json.dumps(body, default=Secret.reveal, ensure_ascii=False).encode()
        except UnicodeEncodeError:
            raise UsageProblem("A value holds characters that are not valid text. Nothing was changed.") from None
        connection = self._connect()
        refusal = None
        try:
            answer = self._exchange(connection, method, path, query, data, {"Origin": self._origin, **headers})
            refusal = self._refusal(answer, Conflict, key)
            if refusal is None:
                return success(answer)
        except (Exception, KeyboardInterrupt):
            raise Uncertain(UNCERTAIN) from None
        finally:
            connection.close()
        raise type(refusal)(f"{refusal.message} Nothing was changed.") from None

    def _connect(self):
        """Nothing is sent here, so every failure means that the application was not reached."""
        connection = http.client.HTTPConnection(self._host, self._port, timeout=CONNECT_SECONDS)
        # Without this, http.client connects again by itself, and could send a request twice.
        connection.auto_open = 0
        try:
            connection.connect()
            public = is_public(connection.sock.getpeername()[0])
            connection.sock.settimeout(self._timeout)
        except (OSError, ValueError):
            connection.close()
            raise Unreachable(NOT_REACHED) from None
        except BaseException:
            connection.close()
            raise
        if public:
            connection.close()
            raise Unreachable("NUTRITION_URL leads to a public network address. The program refuses it, because the token would travel unencrypted.")
        return connection

    def _exchange(self, connection, method, path, query=None, data=None, headers=None):
        connection.putrequest(method, f"{path}?{urlencode(query)}" if query else path)
        connection.putheader("Accept", "application/json")
        connection.putheader("User-Agent", "nutrition-command/1")
        connection.putheader("Connection", "close")
        if self._token is not None:
            connection.putheader("Cookie", f"nutrition_device={self._token.reveal()}")
        for name, value in (headers or {}).items():
            connection.putheader(name, value.reveal() if isinstance(value, Secret) else value)
        if data is not None:
            connection.putheader("Content-Type", "application/json")
        if data is not None or method != "GET":
            connection.putheader("Content-Length", str(len(data or b"")))
        connection.endheaders(data)
        response = connection.getresponse()
        content = response.read(ANSWER_LIMIT + 1)
        if len(content) > ANSWER_LIMIT:
            raise http.client.HTTPException("too long")
        # With a limit, http.client does not report an answer that was cut.
        if response.length:
            raise http.client.IncompleteRead(b"")
        return _Answer(response.status, response.headers.get_all("Set-Cookie") or [], content)

    def _refusal(self, answer, missing, key=None):
        """The problem that the application clearly names, or None. `missing` is the problem of a 404."""
        kind = {400: UsageProblem, 401: NotPaired, 403: AccessRefused, 404: missing, 409: Conflict}.get(answer.status)
        if kind is None:
            return None
        try:
            message = answer.json()
        except NutritionError:
            return None
        message = message.get("message") if isinstance(message, dict) else None
        if not isinstance(message, str):
            return None
        advice = {401: f" {PAIR_AGAIN}", 403: " Check NUTRITION_ORIGIN."}.get(answer.status, "")
        return kind(self._without_secrets(message, key) + advice)

    def _without_secrets(self, message, key):
        for secret in (self._token, self._csrf):
            if secret is not None:
                message = message.replace(secret.reveal(), str(secret))
        if key is not None:
            half = KEY_LENGTH // 2
            message = re.sub(f"{key.reveal()[:half]}-?{key.reveal()[half:]}", str(key), message, flags=re.IGNORECASE)
        return message
