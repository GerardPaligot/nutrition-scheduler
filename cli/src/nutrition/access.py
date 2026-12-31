"""The settings, the token file, and pairing."""

import os
import re
import stat
import tempfile
import tomllib
from dataclasses import dataclass
from urllib.parse import urlsplit

from .errors import AccessRefused, NotPaired, NutritionError, Uncertain, UsageProblem

TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
KEY_LENGTH = 10
DEVICE_NAME = "Command line"

_HOST_PATTERN = re.compile(r"[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\]")


class Secret:
    """A token or a key. It never shows its value, so that no message or traceback can print it by accident."""

    def __init__(self, value):
        self._value = value

    def __repr__(self):
        return "[hidden]"

    __str__ = __repr__

    def reveal(self):
        """Only `api.py` and `NewToken.save` call this. Pass the result on, and never put it in an error."""
        return self._value


@dataclass(frozen=True)
class Settings:
    address: str
    """Where the program connects, over HTTP."""
    origin: str
    """The `APP_ORIGIN` of the application."""


def config_folder(environ):
    base = environ.get("XDG_CONFIG_HOME", "")
    if not os.path.isabs(base):
        base = os.path.join(os.path.expanduser("~"), ".config")
    return os.path.join(base, "nutrition")


def _read_own_file(path, forbidden_mode, limit):
    """The bytes of a regular file of the current user. None if there is no file, and ValueError if it is not safe.

    The checks use the open descriptor, because another file can take the place of a path after its check.
    """
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except FileNotFoundError:
        return None
    except OSError:
        raise ValueError("unsafe file") from None
    with open(descriptor, "rb") as file:
        found = os.fstat(descriptor)
        if not stat.S_ISREG(found.st_mode) or found.st_uid != os.geteuid() or found.st_mode & forbidden_mode:
            raise ValueError("unsafe file")
        return file.read(limit)


def _saved_settings(folder):
    path = os.path.join(folder, "config.toml")
    try:
        content = _read_own_file(path, 0o022, 100_000)
    except (ValueError, OSError):
        raise UsageProblem(f"{path} must be a regular file of yours that nobody else can write. "
                           "Set its mode with chmod 600.") from None
    if content is None:
        return {}
    try:
        saved = tomllib.loads(content.decode())
    except (ValueError, RecursionError):
        raise UsageProblem(f"{path} is not a valid TOML file.") from None
    if not saved.keys() <= {"address", "origin"} or not all(isinstance(value, str) for value in saved.values()):
        raise UsageProblem(f"{path} can only hold the texts address and origin.")
    return saved


def _is_origin(value, schemes):
    """Whether the value has only a scheme, a host, and an optional port."""
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        return False
    host = parts.netloc if port is None else parts.netloc.rpartition(":")[0]
    return (parts.scheme in schemes and port != 0 and _HOST_PATTERN.fullmatch(host) is not None
            and value == f"{parts.scheme}://{parts.netloc}")


def load_settings(environ):
    saved = _saved_settings(config_folder(environ))
    address = environ.get("NUTRITION_URL") or saved.get("address")
    origin = environ.get("NUTRITION_ORIGIN") or saved.get("origin")
    for value, variable, key in ((address, "NUTRITION_URL", "address"), (origin, "NUTRITION_ORIGIN", "origin")):
        if not value:
            raise UsageProblem(f"Set {variable}, or {key} in {os.path.join(config_folder(environ), 'config.toml')}.")
    address = address.removesuffix("/")
    if not _is_origin(address, {"http"}):
        raise UsageProblem("The address (NUTRITION_URL) must be like http://192.0.2.2:8080. "
                           "Only HTTP to an internal address is possible.")
    if not _is_origin(origin, {"http", "https"}):
        raise UsageProblem("The origin (NUTRITION_ORIGIN) must be like https://meals.example.com, without a slash at the end.")
    return Settings(address, origin)


def read_token(folder):
    """The saved token, or None if the program is not paired."""
    path = os.path.join(folder, "token")
    try:
        content = _read_own_file(path, 0o077, 100)
    except (ValueError, OSError):
        raise AccessRefused(f"{path} is not safe. It must be a regular file of yours with mode 0600. "
                            f"{_PAIR_AFRESH}") from None
    if content is None:
        return None
    # Check it before use, because http.client prints an invalid header value in its error.
    token = content.decode("ascii", "replace").removesuffix("\n")
    if not TOKEN_PATTERN.fullmatch(token):
        raise AccessRefused(f"{path} does not hold a token. {_PAIR_AFRESH}")
    return Secret(token)


def load_access(environ):
    """The settings and the saved token. Refuses if the program is not paired."""
    settings = load_settings(environ)
    token = read_token(config_folder(environ))
    if token is None:
        raise AccessRefused("This program is not paired. Run nutrition pair with a key from the Household page.")
    return settings, token


_PAIR_AFRESH = f"Delete it, remove '{DEVICE_NAME}' on the Household page, then run nutrition pair."


class NewToken:
    """A temporary file beside the token file. It exists before the key is used, so that a folder that cannot be written wastes no key."""

    def __init__(self, folder):
        self._target = os.path.join(folder, "token")
        try:
            os.makedirs(folder, mode=0o700, exist_ok=True)
            # mkstemp creates the file with mode 0600, whatever the umask is.
            self._descriptor, self._path = tempfile.mkstemp(dir=folder, prefix=".token-")
        except OSError:
            raise NutritionError(f"The program cannot write in {folder}. The key was not used.") from None

    def __enter__(self):
        return self

    def save(self, token):
        data = token.reveal().encode() + b"\n"
        while data:
            data = data[os.write(self._descriptor, data):]
        os.fsync(self._descriptor)
        os.replace(self._path, self._target)
        self._path = None

    def __exit__(self, *_):
        os.close(self._descriptor)
        if self._path is not None:
            os.unlink(self._path)


def pair(environ, ask_key):
    """Uses a pairing key and saves the new token. `ask_key` returns the line that the person typed."""
    # api.py needs Secret from this module.
    from .api import Api

    settings = load_settings(environ)
    folder = config_folder(environ)
    token = read_token(folder)
    if token is not None:
        try:
            # A managing device raises its own AccessRefused here.
            Api(settings.address, settings.origin, token).session()
        except NotPaired:
            pass
        else:
            raise AccessRefused(f"This program is already paired. To pair it again, remove '{DEVICE_NAME}' on the Household page first.")

    key = re.sub("[^A-Za-z0-9]", "", ask_key()).upper()
    if len(key) != KEY_LENGTH:
        raise UsageProblem(f"A pairing key has {KEY_LENGTH} letters and digits. Send it on the standard input.")
    with NewToken(folder) as new:
        try:
            # Without the earlier token, because the server would pass the rights of that device to the new one.
            session, token = Api(settings.address, settings.origin).offer_key(Secret(key))
        except Uncertain:
            raise Uncertain(_MAY_EXIST) from None
        except UsageProblem as refusal:
            raise AccessRefused(refusal.message) from None
        if session["managesDevices"]:
            raise AccessRefused(f"This key manages the other devices. Nothing was saved. Remove the new device '{DEVICE_NAME}' "
                                "on the Household page, then use a key from that page.")
        try:
            new.save(token)
        except OSError:
            raise NutritionError(f"The access could not be saved. {_MAY_EXIST}") from None
    return {"householdName": session["householdName"]}


_MAY_EXIST = f"The device may exist. Remove '{DEVICE_NAME}' on the Household page, then pair again."
