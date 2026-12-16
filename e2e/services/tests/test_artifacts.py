import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from tools import artifacts as a

# Obviously fake. Never put a real credential in a test.
COOKIE = "FAKEcookieVALUE1234567890abcdef"
CSRF = "0fffakecsrf1234567890deadbeef"
PW = "Fake/Pass+word&1234"
SCRIPT = Path(__file__).resolve().parents[1] / "tools" / "artifacts.py"


class ScrubTests(unittest.TestCase):
    def test_masks_known_secrets_in_every_form(self):
        import base64, urllib.parse
        for form in (PW, urllib.parse.quote(PW, safe=""), json.dumps(PW)[1:-1], base64.b64encode(PW.encode()).decode()):
            self.assertNotIn(form, a.scrub_text(f"x {form} y", [PW]))

    def test_masks_a_whole_cookie_header_even_for_unknown_cookies(self):
        out = a.scrub_text("- cookie: __Host-next-auth.csrf-token=" + CSRF + "; other=somevalue12345\n- accept: */*", [])
        self.assertNotIn(CSRF, out)
        self.assertNotIn("somevalue12345", out)
        self.assertIn("accept: */*", out)

    def test_masks_basic_credentials_and_unknown_credential_headers_and_fields(self):
        for line in (
            "Authorization: Basic dXNlcjpGYWtlLVB3LTEyMzQ1Ng==",
            "x-amz-security-token: IQoJb3JpZ2luX2VjEJr//////////fakefake",
            "x-api-key: 0123456789abcdef0123456789abcdef",
            '{"access_token":"opaqueOpaqueOpaque0123456789"}',
        ):
            out = a.scrub_text(line, [])
            self.assertIn("[REDACTED]", out, line)
            for fragment in ("dXNlcjpGYWtl", "IQoJb3Jp", "0123456789abcdef", "opaqueOpaque"):
                self.assertNotIn(fragment, out, line)

    def test_variants_cover_hex_base64url_double_encoded_and_utf16(self):
        import base64, urllib.parse
        for form in (PW.encode().hex(), base64.urlsafe_b64encode(PW.encode()).decode(), urllib.parse.quote(urllib.parse.quote(PW, safe=""), safe="")):
            self.assertNotIn(form, a.scrub_text(f"x {form} y", [PW]))
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "x.bin").write_bytes(b"\xff\xfe" + PW.encode("utf-16-le"))
            self.assertEqual(a.leak_check(Path(d), [PW]), ["x.bin"])

    def test_leak_check_flags_basic_and_header_shapes(self):
        samples = {
            "basic authorization header": b"Authorization: Basic dXNlcjpGYWtlLVB3LTEyMzQ1Ng==",
            "AWS security-token header": b"x-amz-security-token: " + b"A" * 48,
            "API key header": b"x-api-key: 0123456789abcdef0123456789abcdef",
            "token field": b'"access_token":"opaqueOpaqueOpaque0123456789"',
        }
        for name, data in samples.items():
            self.assertIn(name, a.shapes_in(data))
        self.assertEqual(a.shapes_in(b"The api key page lists your keys. Authorization required (403)."), [])

    def test_masks_json_style_header_entries_from_traces(self):
        out = a.scrub_text('{"name":"cookie","value":"__Secure-next-auth.session-token.0=' + COOKIE + '"}', [])
        self.assertNotIn(COOKIE, out)
        out = a.scrub_text('{"name":"Authorization","value":"Bearer abcdefghijklmnop"}', [])
        self.assertNotIn("abcdefghijklmnop", out)

    def test_masks_jwt_and_bearer(self):
        jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcDEF123"
        self.assertNotIn(jwt, a.scrub_text("token " + jwt, []))

    def test_short_secrets_are_ignored_not_used_to_mangle_text(self):
        self.assertEqual(a.scrub_text("the new thing", ["new"]), "the new thing")


class TreeTests(unittest.TestCase):
    def make_tree(self, root: Path):
        (root / "report.md").write_text(f"failed with cookie: session-token={COOKIE}\n")
        (root / "sub").mkdir()
        (root / "sub" / "data.json").write_text(json.dumps({"password": PW}))
        with zipfile.ZipFile(root / "trace.zip", "w") as z:
            z.writestr("0-trace.network", json.dumps({"headers": [{"name": "cookie", "value": f"a={COOKIE}"}]}))
            z.writestr("resources/blob.bin", b"\x00\x01binary-not-text")
        (root / "shot.png").write_bytes(b"\x89PNG\r\n" + PW.encode())  # a binary file that contains a secret

    def test_leak_check_finds_plain_files_zip_members_and_binaries_without_printing_values(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            self.make_tree(root)
            hits = a.leak_check(root, [COOKIE, PW])
            self.assertTrue(any(h == "report.md" for h in hits), hits)
            self.assertTrue(any(h.startswith("trace.zip!0-trace.network") for h in hits), hits)
            self.assertTrue(any(h == "shot.png" for h in hits), hits)
            self.assertFalse(any(COOKIE in h or PW in h for h in hits))

    def test_scrub_removes_leaks_from_text_and_zips_but_cannot_fix_a_binary(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            self.make_tree(root)
            a.scrub_tree(root, [COOKIE, PW])
            hits = a.leak_check(root, [COOKIE, PW])
            self.assertEqual(hits, ["shot.png"], "text files and zips must be clean; only the planted binary may remain")
            with zipfile.ZipFile(root / "trace.zip") as z:
                self.assertIn(b"binary-not-text", z.read("resources/blob.bin"), "non-text members must be preserved")

    def test_cli_exit_codes_and_secrets_only_via_stdin(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "report.md").write_text(f"oops {COOKIE}")
            payload = json.dumps({"secrets": [COOKIE]})
            bad = subprocess.run([sys.executable, str(SCRIPT), "leak-check", str(root)], input=payload, capture_output=True, text=True)
            self.assertEqual(bad.returncode, 1)
            self.assertNotIn(COOKIE, bad.stdout + bad.stderr)
            subprocess.run([sys.executable, str(SCRIPT), "scrub", str(root)], input=payload, capture_output=True, text=True, check=True)
            good = subprocess.run([sys.executable, str(SCRIPT), "leak-check", str(root)], input=payload, capture_output=True, text=True)
            self.assertEqual(good.returncode, 0, good.stdout)


class ShapeTests(unittest.TestCase):
    """The leak check also finds secrets nobody told it about, by their shape."""

    JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl"
    AKID = "AKIA" + "ABCDEFGHIJKLMNOP"
    AWS_SECRET = "wJalrX" + "UtnFEMIK7MDENGbPxRfiCYEXAMPLEKEYzz"

    def hits_for(self, name: str, data: bytes) -> list[str]:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / name).write_bytes(data)
            return a.leak_check(root, [])  # NO known secrets: only shapes can catch these

    def test_finds_each_shape_in_text_and_binary_files_without_printing_the_value(self):
        cases = {
            "JWT": b"\x89PNG junk " + self.JWT.encode(),
            "AWS access key id": b"id=" + self.AKID.encode(),
            "bearer authorization header": b'{"name":"authorization","value":"x"} authorization: Bearer abcdefghijklmnopqrstuvwxyz',
            "session cookie value": b"cookie __Secure-next-auth.session-token=abcdefghijklmnopqrstuvwxyz0123; Path=/",
            "AWS secret next to its name": b'AWS_SECRET_ACCESS_KEY="' + self.AWS_SECRET.encode() + b'"',
        }
        for label, data in cases.items():
            hits = self.hits_for("artifact.png", data)
            self.assertEqual(len(hits), 1, (label, hits))
            self.assertIn(label, hits[0])
            self.assertNotIn(self.JWT, hits[0] + self.AKID)
            for secret in (self.JWT, self.AKID, self.AWS_SECRET, "abcdefghijklmnopqrstuvwxyz"):
                self.assertNotIn(secret, hits[0])

    def test_finds_a_shape_inside_a_trace_zip_member(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            with zipfile.ZipFile(root / "trace.zip", "w") as z:
                z.writestr("0-trace.network", self.AKID)
            hits = a.leak_check(root, [])
            self.assertEqual(len(hits), 1)
            self.assertTrue(hits[0].startswith("trace.zip!0-trace.network"), hits)

    def test_ordinary_text_is_not_a_false_alarm(self):
        text = b"Bearer authentication is described here. password: reset it. eyJ is a prefix. AKIA alone. [JWT] amp-v1-[REDACTED]"
        self.assertEqual(self.hits_for("report.md", text), [])

    def test_scrub_masks_aws_secrets_and_passwords_next_to_their_names(self):
        out = a.scrub_text(f"AWS_SECRET_ACCESS_KEY={self.AWS_SECRET}\npassword: hunter22hunter", [])
        self.assertNotIn(self.AWS_SECRET, out)
        self.assertNotIn("hunter22hunter", out)

    def test_a_scrubbed_tree_passes_the_shape_check(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "r.md").write_text(f"{self.JWT} {self.AKID} AWS_SECRET_ACCESS_KEY={self.AWS_SECRET}")
            self.assertEqual(len(a.leak_check(root, [])), 1)
            a.scrub_tree(root, [])
            self.assertEqual(a.leak_check(root, []), [])


if __name__ == "__main__":
    unittest.main()
