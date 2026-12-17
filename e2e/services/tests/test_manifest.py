"""gen_manifest.py: builds the manifest from a backend checkout, and --check notices a stale committed file."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import gen_manifest as gm  # noqa: E402

SERVERLESS = """
service: amplify-${self:custom.depName}-things
functions:
  list:
    handler: a.b
    events:
      - http:
          path: /things/list
          method: get
  tick:
    handler: a.c
    events:
      - schedule: rate(5 minutes)
"""


def fake_backend(d: Path, extra_route: bool = False) -> Path:
    (d / ".github/scripts").mkdir(parents=True)
    (d / ".github/scripts/deploy-config.json").write_text(json.dumps({"services": ["things"]}))
    (d / "things").mkdir()
    yml = SERVERLESS + ("  more:\n    handler: a.d\n    events:\n      - http:\n          path: /things/more\n          method: post\n" if extra_route else "")
    (d / "things/serverless.yml").write_text(yml)
    return d


class ManifestTests(unittest.TestCase):
    def test_builds_stacks_routes_and_schedules(self):
        with tempfile.TemporaryDirectory() as t:
            m, _ = gm.build_manifest(fake_backend(Path(t)))
        self.assertEqual(m["stacks"], [{"folder": "things", "suffix": "things"}])
        self.assertIn(("GET", "/things/list"), {(r["method"], r["path"]) for r in m["routes"]})
        self.assertEqual(m["scheduled"][0]["function"], "tick")

    def test_check_passes_when_current_and_fails_when_stale(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            backend = fake_backend(root / "be")
            out = root / "manifest.json"
            self.assertEqual(gm.main(["--backend", str(backend), "--out", str(out)]), 0)
            self.assertEqual(gm.main(["--backend", str(backend), "--out", str(out), "--check"]), 0)
            # The backend gains a route: the committed file is now stale.
            fake_route = root / "be/things/serverless.yml"
            fake_route.write_text(SERVERLESS + "  more:\n    handler: a.d\n    events:\n      - http:\n          path: /things/more\n          method: post\n")
            self.assertEqual(gm.main(["--backend", str(backend), "--out", str(out), "--check"]), 1)

    def test_no_backend_is_a_clear_refusal(self):
        self.assertEqual(gm.main(["--backend", "/nonexistent/backend/path", "--check"]), 2)

    def test_backend_path_comes_from_an_environment_block_only(self):
        def lookup(cfg: dict):
            with tempfile.TemporaryDirectory() as t:
                (Path(t) / "config.json").write_text(json.dumps(cfg))
                with mock.patch.dict("os.environ", {"E2E_SESSION_DIR": t}):
                    return gm.backend_from_config()

        self.assertEqual(lookup({"environments": {"dev": {"url": "https://d.example.org", "services": {"repos": {"backend": "/x/backend"}}}}}), Path("/x/backend"))
        self.assertIsNone(lookup({"environments": {"dev": {"url": "https://d.example.org"}}}))
        # the retired top-level `services` block is not read; the file is refused with the layout message, not "no backend found"
        with self.assertRaises(RuntimeError) as cm:
            lookup({"devUrl": "https://d.example.org", "services": {"repos": {"backend": "/x/backend"}}})
        self.assertIn("environments", str(cm.exception))
        with tempfile.TemporaryDirectory() as t:
            (Path(t) / "config.json").write_text(json.dumps({"services": {"repos": {"backend": "/x/backend"}}}))
            with mock.patch.dict("os.environ", {"E2E_SESSION_DIR": t}):
                self.assertEqual(gm.main(["--check"]), 2)  # main reports it and exits 2


if __name__ == "__main__":
    unittest.main()
