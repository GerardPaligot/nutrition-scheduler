import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fake_server import SESSION, TOKEN, FakeServer
from nutrition.access import NewToken, Secret, Settings, config_folder, load_settings, pair, read_token
from nutrition.errors import AccessRefused, NutritionError, Uncertain, Unreachable, UsageProblem

ADDRESS = "http://192.0.2.2:8080"
ORIGIN = "https://meals.example.com"


class FolderTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.environ = {"XDG_CONFIG_HOME": temporary.name}
        self.folder = Path(temporary.name, "nutrition")

    def write(self, name, content, mode=0o600):
        self.folder.mkdir(exist_ok=True)
        path = self.folder / name
        path.write_text(content)
        path.chmod(mode)
        return path


class SettingsTest(FolderTest):
    def settings(self, **environ):
        return load_settings({**self.environ, **environ})

    def test_the_folder_follows_the_configuration_home(self):
        self.assertEqual(config_folder(self.environ), str(self.folder))
        self.assertEqual(config_folder({}), os.path.expanduser("~/.config/nutrition"))
        self.assertEqual(config_folder({"XDG_CONFIG_HOME": "relative"}), os.path.expanduser("~/.config/nutrition"))

    def test_settings_come_from_the_environment_or_the_file(self):
        self.assertEqual(self.settings(NUTRITION_URL=ADDRESS + "/", NUTRITION_ORIGIN=ORIGIN), Settings(ADDRESS, ORIGIN))
        self.write("config.toml", f'address = "{ADDRESS}"\norigin = "{ORIGIN}"\n', 0o644)
        self.assertEqual(self.settings(), Settings(ADDRESS, ORIGIN))

    def test_the_environment_replaces_each_setting_alone(self):
        self.write("config.toml", f'address = "{ADDRESS}"\norigin = "{ORIGIN}"\n')
        self.assertEqual(self.settings(NUTRITION_URL="http://127.0.0.1"), Settings("http://127.0.0.1", ORIGIN))
        self.assertEqual(self.settings(NUTRITION_ORIGIN="http://localhost:8080"), Settings(ADDRESS, "http://localhost:8080"))

    def test_a_missing_setting_names_both_ways_to_set_it(self):
        with self.assertRaises(UsageProblem) as caught:
            self.settings(NUTRITION_URL=ADDRESS)
        self.assertIn("NUTRITION_ORIGIN", caught.exception.message)
        self.assertIn("config.toml", caught.exception.message)

    def test_wrong_addresses_are_refused(self):
        for address in ("https://192.0.2.2", "192.0.2.2:8080", "http://", "http://user:word@192.0.2.2", "http://192.0.2.2/api",
                        "http://192.0.2.2?a=b", "http://192.0.2.2?", "http://192.0.2.2#a", "http://192.0.2.2:99999",
                        "http://192.0.2.2:0", "http://192.0.2.2:", "http://192.0.2.2\n", "http://exa mple", "http://[::1"):
            with self.subTest(address), self.assertRaises(UsageProblem) as caught:
                self.settings(NUTRITION_URL=address, NUTRITION_ORIGIN=ORIGIN)
            self.assertNotIn("word", caught.exception.message)
        self.assertEqual(self.settings(NUTRITION_URL="http://[::1]:8080", NUTRITION_ORIGIN=ORIGIN).address, "http://[::1]:8080")

    def test_wrong_origins_are_refused(self):
        for origin in (ORIGIN + "/", "ftp://meals.example.com", "meals.example.com", ORIGIN + "/api", ORIGIN + "\r\nX: y"):
            with self.subTest(origin), self.assertRaises(UsageProblem):
                self.settings(NUTRITION_URL=ADDRESS, NUTRITION_ORIGIN=origin)

    def test_a_wrong_file_is_refused(self):
        for content in ('adress = "http://192.0.2.2"', "address = 5", "address =", "\0"):
            with self.subTest(content), self.assertRaises(UsageProblem):
                self.write("config.toml", content)
                self.settings(NUTRITION_URL=ADDRESS, NUTRITION_ORIGIN=ORIGIN)

    def test_a_file_that_others_can_write_is_refused(self):
        for mode in (0o620, 0o602):
            with self.subTest(oct(mode)), self.assertRaises(UsageProblem):
                self.write("config.toml", f'address = "{ADDRESS}"', mode)
                self.settings(NUTRITION_ORIGIN=ORIGIN)

    def test_a_pipe_is_refused_without_waiting(self):
        self.folder.mkdir()
        os.mkfifo(self.folder / "config.toml", 0o600)
        with self.assertRaises(UsageProblem):
            self.settings(NUTRITION_URL=ADDRESS, NUTRITION_ORIGIN=ORIGIN)


class SecretTest(unittest.TestCase):
    def test_a_secret_never_shows_its_value(self):
        secret = Secret(TOKEN)
        self.assertEqual([str(secret), repr(secret), f"{secret}", f"{[secret]}"], ["[hidden]"] * 3 + ["[[hidden]]"])
        self.assertEqual(secret.reveal(), TOKEN)


class TokenFileTest(FolderTest):
    def test_the_file_is_private_when_it_is_created(self):
        umask = os.umask(0)
        self.addCleanup(os.umask, umask)
        with mock.patch("os.chmod") as chmod, mock.patch("os.fchmod") as fchmod, NewToken(str(self.folder)) as new:
            created, = self.folder.iterdir()
            self.assertEqual(stat.S_IMODE(created.stat().st_mode), 0o600)
            new.save(Secret(TOKEN))
        chmod.assert_not_called()
        fchmod.assert_not_called()
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)
        saved, = self.folder.iterdir()
        self.assertEqual((saved.name, saved.read_text(), stat.S_IMODE(saved.stat().st_mode)), ("token", TOKEN + "\n", 0o600))
        self.assertEqual(read_token(str(self.folder)).reveal(), TOKEN)

    def test_a_token_that_was_not_saved_leaves_no_file(self):
        with self.assertRaises(KeyboardInterrupt), NewToken(str(self.folder)):
            raise KeyboardInterrupt
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_a_folder_that_cannot_be_written_is_reported(self):
        self.folder.write_text("a file")
        with self.assertRaises(NutritionError) as caught:
            NewToken(str(self.folder))
        self.assertEqual(caught.exception.exit_code, 1)

    def test_no_file_means_that_the_program_is_not_paired(self):
        self.assertIsNone(read_token(str(self.folder)))

    def refused(self):
        with self.assertRaises(AccessRefused) as caught:
            read_token(str(self.folder))
        self.assertNotIn(TOKEN, caught.exception.message)

    def test_a_file_that_others_can_use_is_refused(self):
        for mode in (0o640, 0o604, 0o620, 0o601):
            with self.subTest(oct(mode)):
                self.write("token", TOKEN + "\n", mode)
                self.refused()

    def test_the_file_of_another_user_is_refused(self):
        self.write("token", TOKEN + "\n")
        with mock.patch("os.geteuid", return_value=os.geteuid() + 1):
            self.refused()

    def test_a_symbolic_link_is_refused(self):
        target = self.write("elsewhere", TOKEN + "\n")
        (self.folder / "token").symlink_to(target)
        self.refused()

    def test_a_pipe_is_refused_without_waiting(self):
        self.folder.mkdir()
        os.mkfifo(self.folder / "token", 0o600)
        self.refused()

    def test_wrong_content_is_refused(self):
        for content in ("", TOKEN[:-1], TOKEN + "a", TOKEN + "\n\n", TOKEN + "\r\n", "é" * 43, "a" * 42 + " "):
            with self.subTest(content):
                self.write("token", content)
                self.refused()


class PairTest(FolderTest):
    new_token = "new_" + "c" * 39
    cookie = [("Set-Cookie", f"nutrition_device={new_token}; Max-Age=34560000; Path=/api; Secure; HttpOnly")]

    def setUp(self):
        super().setUp()
        self.server = FakeServer()
        self.addCleanup(self.server.close)
        self.server.answer("POST", "/api/pair", SESSION, headers=self.cookie)
        self.environ |= {"NUTRITION_URL": self.server.address, "NUTRITION_ORIGIN": ORIGIN}

    def pair(self, key="abcde-23456\n"):
        return pair(self.environ, lambda: key)

    def fails(self, kind, key="ABCDE23456"):
        with self.assertRaises(kind) as caught:
            self.pair(key)
        for secret in (TOKEN, self.new_token, "ABCDE23456"):
            self.assertNotIn(secret, caught.exception.message)
        return caught.exception

    def files(self):
        return {path.name: path.read_text() for path in self.folder.iterdir()} if self.folder.exists() else {}

    def test_a_key_gives_a_private_token_file(self):
        self.assertEqual(self.pair(), {"householdName": "Test household"})
        self.assertEqual(self.files(), {"token": self.new_token + "\n"})
        self.assertEqual(stat.S_IMODE((self.folder / "token").stat().st_mode), 0o600)
        self.assertEqual([request.body for request in self.server.requests], [{"key": "ABCDE23456"}])

    def test_a_wrong_key_is_refused_without_a_request(self):
        for key in ("", "ABCDE", "ABCDE234567", "ÀÉÎÕÜàéîõü", "ſſſſſſſſſſ"):
            with self.subTest(key):
                self.assertNotIn(key or "none", self.fails(UsageProblem, key).message)
        self.assertEqual(self.server.requests, [])

    def test_a_managing_key_saves_nothing(self):
        self.server.answer("POST", "/api/pair", {**SESSION, "managesDevices": True}, headers=self.cookie)
        message = self.fails(AccessRefused).message
        self.assertIn("'Command line'", message)
        self.assertIn("Household page", message)
        self.assertEqual(self.files(), {})

    def test_a_used_key_is_an_access_problem(self):
        self.server.answer("POST", "/api/pair", {"message": "This key is wrong, used or expired."}, status=400)
        self.assertIn("used or expired", self.fails(AccessRefused).message)
        self.assertEqual(self.files(), {})

    def test_a_lost_answer_is_uncertain_and_the_key_is_not_sent_again(self):
        self.server.raw("POST", "/api/pair", b"")
        self.assertIn("The device may exist.", self.fails(Uncertain).message)
        self.assertEqual(len(self.server.requests), 1)
        self.assertEqual(self.files(), {})

    def test_a_folder_that_cannot_be_written_does_not_waste_the_key(self):
        self.folder.mkdir()
        with mock.patch("tempfile.mkstemp", side_effect=PermissionError):
            self.assertEqual(self.fails(NutritionError).exit_code, 1)
        self.assertEqual(self.server.requests, [])

    def test_a_token_that_cannot_be_saved_is_reported(self):
        with mock.patch("os.replace", side_effect=OSError):
            error = self.fails(NutritionError)
        self.assertEqual(error.exit_code, 1)
        self.assertIn("The device may exist.", error.message)
        self.assertEqual(self.files(), {})

    def test_working_access_is_not_replaced(self):
        for session in (SESSION, {**SESSION, "managesDevices": True}):
            with self.subTest(session["managesDevices"]):
                self.write("token", TOKEN + "\n")
                self.server.answer("GET", "/api/session", session)
                self.fails(AccessRefused)
                self.assertEqual(self.server.sent(), [])
                self.assertEqual(self.files(), {"token": TOKEN + "\n"})

    def test_removed_access_is_replaced_and_its_cookie_is_not_sent(self):
        self.write("token", TOKEN + "\n")
        self.server.answer("GET", "/api/session", {"message": "Pair this device to continue."}, status=401)
        self.pair()
        self.assertEqual(self.files(), {"token": self.new_token + "\n"})
        self.assertIsNone(self.server.sent("POST")[0].headers["Cookie"])

    def test_access_that_cannot_be_checked_is_not_replaced(self):
        self.write("token", TOKEN + "\n")
        self.server.answer("GET", "/api/session", None, status=502)
        self.fails(Unreachable)
        self.assertEqual(self.server.sent(), [])


if __name__ == "__main__":
    unittest.main()
