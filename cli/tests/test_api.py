import http.client
import os
import socket
import time
import traceback
import unittest
from unittest import mock

from fake_server import CSRF, SESSION, TOKEN, FakeServer, response
from nutrition import api as api_module
from nutrition.access import Secret
from nutrition.api import MEMBER, Api, checked, is_public
from nutrition.errors import (AccessRefused, BadAnswer, Conflict, NoSingleMatch, NotPaired, NutritionError, ReadOnly,
                              Uncertain, Unreachable, UsageProblem)

ORIGIN = "https://meals.example.com"
KEY = "ABCDE23456"
ALEX = {"id": 1, "name": "Alex", "role": "ADULT"}
CUT = response(ALEX)[:-5]
CUT_CHUNK = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n40\r\n{\"id\""


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.server = FakeServer()
        self.addCleanup(self.server.close)
        self.api = self.connect()

    def connect(self, **options):
        return Api(self.server.address, ORIGIN, Secret(TOKEN), **options)

    def change(self, api=None):
        return (api or self.api).write("PUT", "/api/members/1", MEMBER, {"name": "Alex"})

    def read(self, api=None):
        return (api or self.api).read("/api/members/1", MEMBER)

    def fails(self, kind, action, *arguments):
        """The error is exactly of this kind, and its traceback holds no secret."""
        with self.assertRaises(NutritionError) as caught:
            action(*arguments)
        self.assertIs(type(caught.exception), kind, caught.exception)
        shown = "".join(traceback.format_exception(caught.exception)) + repr(caught.exception)
        for secret in (TOKEN, CSRF, KEY, "ABCDE-23456"):
            self.assertNotIn(secret, shown)
        return caught.exception


class RequestTest(ApiTest):
    def test_a_read_sends_the_cookie_and_no_request_token(self):
        self.server.answer("GET", "/api/members/1", ALEX)
        self.assertEqual(self.api.read("/api/members/1", MEMBER, {"week": "2031-01-06"}), ALEX)
        request, = self.server.requests
        self.assertEqual(request.query, {"week": "2031-01-06"})
        self.assertEqual({name: request.headers[name] for name in ("Accept", "User-Agent", "Cookie", "Origin", "X-CSRF-Token")},
                         {"Accept": "application/json", "User-Agent": "nutrition-command/1",
                          "Cookie": f"nutrition_device={TOKEN}", "Origin": None, "X-CSRF-Token": None})

    def test_a_change_sends_the_origin_and_the_request_token(self):
        self.server.answer("PUT", "/api/members/1", ALEX)
        self.assertEqual(self.change(), ALEX)
        request, = self.server.sent()
        self.assertEqual((request.headers["Origin"], request.headers["X-CSRF-Token"], request.body), (ORIGIN, CSRF, {"name": "Alex"}))

    def test_a_change_can_have_no_answer(self):
        self.server.answer("DELETE", "/api/members/1", None, status=204)
        self.assertIsNone(self.api.write("DELETE", "/api/members/1", None, query={"version": 3}))
        self.assertEqual(self.server.sent()[0].query, {"version": "3"})
        self.assertIsNone(self.api.write("DELETE", "/api/members/1", MEMBER, empty=True))
        self.fails(Uncertain, self.api.write, "DELETE", "/api/members/1", MEMBER)

    def test_a_managing_device_is_refused(self):
        self.server.answer("GET", "/api/session", {**SESSION, "managesDevices": True})
        self.fails(AccessRefused, self.api.session)
        self.fails(AccessRefused, self.change)
        self.assertEqual(self.server.sent(), [])

    def test_a_wrong_request_token_is_refused_before_use(self):
        for token in (CSRF + "\r\nX: y", CSRF[:-1], ""):
            with self.subTest(token):
                self.server.answer("GET", "/api/session", {**SESSION, "csrfToken": token})
                self.fails(BadAnswer, self.change)
        self.assertEqual(self.server.sent(), [])

    def test_invalid_text_is_refused_before_it_is_sent(self):
        self.fails(UsageProblem, self.api.write, "PUT", "/api/members/1", MEMBER, {"name": "\udcff"})
        self.assertEqual(self.server.sent(), [])

    def test_a_read_only_program_sends_no_change(self):
        self.server.answer("GET", "/api/members/1", ALEX)
        self.server.answer("PUT", "/api/members/1", ALEX)
        self.server.answer("POST", "/api/pair", SESSION, headers=[("Set-Cookie", f"nutrition_device={TOKEN}; Path=/api")])
        api = self.connect(read_only=True)
        self.assertEqual(self.read(api), ALEX)
        api.session()
        self.server.requests.clear()
        self.assertEqual(self.fails(ReadOnly, self.change, api).exit_code, 2)
        self.fails(ReadOnly, api.offer_key, Secret(KEY))
        self.assertEqual(self.server.requests, [])


class ConnectionTest(ApiTest):
    def test_a_redirect_is_not_followed(self):
        target = FakeServer()
        self.addCleanup(target.close)
        for status in (301, 302, 303, 307, 308):
            for method in ("GET", "PUT"):
                self.server.answer(method, "/api/members/1", ALEX, status=status, headers=[("Location", f"{target.address}/api/members/1")])
            with self.subTest(status):
                self.fails(BadAnswer, self.read)
                self.fails(Uncertain, self.change)
        self.assertEqual(target.requests, [])

    def test_proxies_are_ignored(self):
        proxy = FakeServer()
        self.addCleanup(proxy.close)
        self.server.answer("GET", "/api/members/1", ALEX)
        with mock.patch.dict(os.environ, dict.fromkeys(("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"), proxy.address)):
            self.assertEqual(self.read(), ALEX)
        self.assertEqual(proxy.requests, [])

    def test_public_addresses_are_recognized(self):
        for address in ("8.8.8.8", "::ffff:8.8.8.8", "2001:4860:4860::8888"):
            self.assertTrue(is_public(address), address)
        for address in ("127.0.0.1", "10.0.0.2", "172.18.0.3", "192.168.1.2", "192.0.2.2", "100.64.0.1", "::1", "fd00::1",
                        "fe80::1%eth0", "::ffff:10.0.0.2"):
            self.assertFalse(is_public(address), address)

    def test_a_public_address_gets_no_request(self):
        self.server.answer("PUT", "/api/members/1", ALEX)
        self.api.session()
        self.server.requests.clear()
        with mock.patch.object(api_module, "is_public", return_value=True):
            self.fails(Unreachable, self.read)
            self.fails(Unreachable, self.change)
        self.assertEqual(self.server.requests, [])

    def test_a_refused_connection_is_unreachable(self):
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            api = Api(f"http://127.0.0.1:{closed.getsockname()[1]}", ORIGIN, Secret(TOKEN))
            self.fails(Unreachable, self.read, api)
            api._csrf = Secret(CSRF)
            self.fails(Unreachable, self.change, api)


class AnswerTest(ApiTest):
    """The same bad answers for a read and for a change, which is never sent twice."""

    def both(self, *contents, read):
        for content in contents:
            with self.subTest(content and content[:60]):
                for method in ("GET", "PUT"):
                    self.server.raw(method, "/api/members/1", content)
                api = self.connect(timeout=0.2)
                api.session()
                self.server.requests.clear()
                self.fails(read, self.read, api)
                self.assertEqual(self.fails(Uncertain, self.change, api).exit_code, 6)
                self.assertEqual([request.method for request in self.server.requests], ["GET", "PUT"])

    def test_no_complete_answer(self):
        started = time.monotonic()
        self.both(None, b"", CUT, CUT_CHUNK, read=Unreachable)
        self.assertLess(time.monotonic() - started, 3, "The time limit of an answer is not the one of the connection.")

    def test_a_failure_of_the_server(self):
        self.both(*(response({"message": "Failed"}, status) for status in (500, 502, 503)), read=Unreachable)

    def test_an_answer_that_is_not_understood(self):
        self.both(b"nonsense\r\n\r\n", response("text"), response({**ALEX, "role": "GUEST"}), response({**ALEX, "id": True}),
                  response({"id": 1, "name": "Alex"}), response([ALEX]), b"HTTP/1.1 200 OK\r\n\r\n{",
                  b"HTTP/1.1 200 OK\r\n\r\n" + b"[" * 200_000, b"HTTP/1.1 200 OK\r\n\r\n" + b"9" * 5_000,
                  response(ALEX, 202), response({"error": "text"}, 404), b"HTTP/1.1 409 Conflict\r\n\r\n<html>", read=BadAnswer)

    def test_an_answer_that_is_too_long(self):
        with mock.patch.object(api_module, "ANSWER_LIMIT", 200):
            self.both(response({**ALEX, "name": "a" * 200}), read=BadAnswer)

    def test_an_interrupted_change_is_uncertain(self):
        for method in ("GET", "PUT"):
            self.server.answer(method, "/api/members/1", ALEX)
        self.api.session()
        with mock.patch.object(http.client.HTTPConnection, "getresponse", side_effect=KeyboardInterrupt):
            self.fails(Uncertain, self.change)
            with self.assertRaises(KeyboardInterrupt):
                self.read()

    def test_a_clear_refusal_changed_nothing(self):
        for status, on_read, on_change in ((400, UsageProblem, UsageProblem), (401, NotPaired, NotPaired),
                                           (403, AccessRefused, AccessRefused), (404, NoSingleMatch, Conflict), (409, Conflict, Conflict)):
            with self.subTest(status):
                for method in ("GET", "PUT"):
                    self.server.answer(method, "/api/members/1", {"message": "The reason."}, status=status)
                self.assertIn("The reason.", self.fails(on_read, self.read).message)
                message = self.fails(on_change, self.change).message
                self.assertIn("The reason.", message)
                self.assertIn("Nothing was changed.", message)
                self.assertEqual("NUTRITION_ORIGIN" in message, status == 403)
                self.assertEqual("nutrition pair" in message, status == 401)


class SecretTest(ApiTest):
    def test_a_message_that_repeats_the_secrets_does_not_show_them(self):
        text = {"message": f"{TOKEN} {CSRF} {KEY} ABCDE-23456 abcde23456"}
        for method, path in (("PUT", "/api/members/1"), ("GET", "/api/members/1")):
            self.server.answer(method, path, text, status=409)
        self.assertIn("[hidden] [hidden]", self.fails_with_key_visible(self.change))
        self.server.answer("POST", "/api/pair", text, status=400)
        message = self.fails(UsageProblem, self.api.offer_key, Secret(KEY)).message
        self.assertNotIn("abcde", message.lower())

    def fails_with_key_visible(self, action):
        """A change does not know the pairing key, so this looks only for the two tokens."""
        with self.assertRaises(Conflict) as caught:
            action()
        self.assertNotIn(TOKEN, caught.exception.message)
        self.assertNotIn(CSRF, caught.exception.message)
        return caught.exception.message


class PairingTest(ApiTest):
    cookie = ("Set-Cookie", f"nutrition_device={TOKEN}; Max-Age=34560000; Path=/api; Secure; HttpOnly; SameSite=Lax")

    def test_the_token_comes_from_a_secure_cookie(self):
        api = Api(self.server.address, ORIGIN)
        self.server.answer("POST", "/api/pair", SESSION, headers=[("Set-Cookie", "other=1"), self.cookie])
        session, token = api.offer_key(Secret(KEY))
        self.assertEqual((session, token.reveal()), ({"householdName": "Test household", "managesDevices": False}, TOKEN))
        request, = self.server.requests
        self.assertEqual((request.body, request.headers["Origin"], request.headers["Cookie"], request.headers["X-CSRF-Token"]),
                         ({"key": KEY}, ORIGIN, None, None))

    def test_a_missing_or_wrong_cookie_is_uncertain(self):
        for headers in ((), [("Set-Cookie", "nutrition_device=short; Path=/api")], [("Set-Cookie", TOKEN)]):
            with self.subTest(headers):
                self.server.answer("POST", "/api/pair", SESSION, headers=headers)
                self.fails(Uncertain, self.api.offer_key, Secret(KEY))


class ShapeTest(unittest.TestCase):
    def test_an_unknown_field_passes_a_read_and_stops_an_edit(self):
        newer = {**ALEX, "color": "blue"}
        self.assertEqual(checked(newer, MEMBER), ALEX)
        with self.assertRaises(BadAnswer) as caught:
            checked(newer, MEMBER, exact=True)
        self.assertIn("newer than this program", caught.exception.message)
        nested = {"list": [MEMBER]}
        self.assertEqual(checked({"list": [newer]}, nested), {"list": [ALEX]})
        with self.assertRaises(BadAnswer):
            checked({"list": [newer]}, nested, exact=True)

    def test_dates_and_null_values(self):
        self.assertIsNone(checked(None, api_module.Maybe(api_module.DATE)))
        for value in ("2031-02-30", "20310102", "2031-W01-1", "2031-01-02T00:00", 5, None):
            with self.subTest(value), self.assertRaises(BadAnswer):
                checked(value, api_module.DATE)


if __name__ == "__main__":
    unittest.main()
