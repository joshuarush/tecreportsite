import json
import os
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path

import server


class PartyTagsAuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.old_db_path = server.DB_PATH
        cls.old_seed_path = server.SEED_PATH
        cls.old_token = os.environ.get("PARTY_TAGS_WRITE_TOKEN")
        server.DB_PATH = Path(cls.temp_dir.name) / "party_tags.sqlite3"
        server.SEED_PATH = Path(cls.temp_dir.name) / "missing-seed.json"
        server.init_db()
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.PartyTagsHandler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=2)
        server.DB_PATH = cls.old_db_path
        server.SEED_PATH = cls.old_seed_path
        if cls.old_token is None:
            os.environ.pop("PARTY_TAGS_WRITE_TOKEN", None)
        else:
            os.environ["PARTY_TAGS_WRITE_TOKEN"] = cls.old_token
        cls.temp_dir.cleanup()

    def request(self, headers=None):
        connection = HTTPConnection("127.0.0.1", self.httpd.server_port)
        body = json.dumps({"filer_id": "FILER-1", "party": "DEMOCRAT"})
        connection.request("POST", "/party-tags", body=body, headers={"Content-Type": "application/json", **(headers or {})})
        response = connection.getresponse()
        payload = json.loads(response.read())
        connection.close()
        return response.status, payload

    def test_unconfigured_token_disables_writes(self):
        os.environ.pop("PARTY_TAGS_WRITE_TOKEN", None)
        status, payload = self.request()
        self.assertEqual(status, 503)
        self.assertIn("disabled", payload["error"])

    def test_missing_or_wrong_token_is_rejected(self):
        os.environ["PARTY_TAGS_WRITE_TOKEN"] = "secret-token"
        self.assertEqual(self.request()[0], 401)
        status, payload = self.request({"Authorization": "Bearer wrong-token"})
        self.assertEqual(status, 401)
        self.assertIn("Authorization", payload["error"])

    def test_matching_bearer_token_allows_write(self):
        os.environ["PARTY_TAGS_WRITE_TOKEN"] = "secret-token"
        status, payload = self.request({"Authorization": "Bearer secret-token"})
        self.assertEqual(status, 201)
        self.assertEqual(payload["tag"]["filer_id"], "FILER-1")


if __name__ == "__main__":
    unittest.main()
