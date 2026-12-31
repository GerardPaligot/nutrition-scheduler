"""An application whose answers each test sets. It records every request that it gets."""

import json
import threading
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlsplit

TOKEN = "t0ken-" + "a" * 37
CSRF = "csrf_" + "b" * 38
SESSION = {"householdName": "Test household", "managesDevices": False, "csrfToken": CSRF}


@dataclass
class Request:
    method: str
    path: str
    query: dict
    headers: object
    body: object


class FakeServer:
    def __init__(self):
        self.requests = []
        self._answers = {}
        self._closing = threading.Event()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self):
                parts = urlsplit(self.path)
                data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                fake.requests.append(Request(self.command, parts.path, dict(parse_qsl(parts.query)), self.headers,
                                             json.loads(data) if data else None))
                answers = fake._answers.get((self.command, parts.path))
                if not answers:
                    self.send_error(599, "The test set no answer")
                    return
                # The last answer stays for later requests.
                content = answers.pop(0) if len(answers) > 1 else answers[0]
                self.close_connection = True
                if content is None:
                    fake._closing.wait(10)
                else:
                    self.wfile.write(content)

            do_GET = do_POST = do_PUT = do_DELETE = answer

            def log_message(self, *_):
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._server.daemon_threads = True
        self.address = f"http://127.0.0.1:{self._server.server_port}"
        threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.answer("GET", "/api/session", SESSION)

    def close(self):
        self._closing.set()
        self._server.shutdown()
        self._server.server_close()

    def answer(self, method, path, *values, status=200, headers=()):
        """Each value answers one request, and the last one also answers the later requests."""
        self.raw(method, path, *(response(value, status, headers) for value in values))

    def raw(self, method, path, *contents):
        """Sends these bytes and closes the connection. None never answers."""
        self._answers[method, path] = list(contents)

    def sent(self, *methods):
        """The requests without those for the session."""
        return [request for request in self.requests
                if request.path != "/api/session" and (not methods or request.method in methods)]


def response(value, status=200, headers=()):
    """The bytes of an answer. Without a value it has no content."""
    content = b"" if value is None else json.dumps(value).encode()
    lines = [f"HTTP/1.1 {status} Status", f"Content-Length: {len(content)}", *(f"{name}: {text}" for name, text in headers)]
    return "\r\n".join(lines).encode() + b"\r\n\r\n" + content
