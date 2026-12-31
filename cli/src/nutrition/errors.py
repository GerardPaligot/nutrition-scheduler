"""The problems that the program reports, each with its exit code. No message ever holds a secret."""


class NutritionError(Exception):
    exit_code = 1

    def __init__(self, message, matches=()):
        super().__init__(message)
        self.message = message
        self.matches = list(matches)


class BadAnswer(NutritionError):
    """The application answered a read with something that the program does not understand."""


class UsageProblem(NutritionError):
    exit_code = 2


class ReadOnly(UsageProblem):
    """A change was asked of a program that may only read. Nothing was sent."""


class AccessRefused(NutritionError):
    exit_code = 3


class NotPaired(AccessRefused):
    """The server does not know the token, so pairing again can replace it."""


class Conflict(NutritionError):
    exit_code = 4


class Unreachable(NutritionError):
    exit_code = 5


class Uncertain(NutritionError):
    """A change may have reached the server. Nothing may send it again."""

    exit_code = 6


class NoSingleMatch(NutritionError):
    exit_code = 7
