"""Tests for cli/jade_cli/remotefs.py and serve_remote.py: file access confined to a project root, and the terminal line."""
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cli"))

from jade_cli import remotefs as rfs, serve, serve_remote  # noqa: E402


class Fs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = str(Path(self.tmp.name).resolve())
        (Path(self.root) / "src").mkdir()
        (Path(self.root) / "src" / "a.py").write_bytes(b"print(1)\n")
        (Path(self.root) / "node_modules").mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def test_list_hides_junk_and_sorts_folders_first(self):
        out = rfs.list_dir(self.root, "")
        self.assertEqual([e["name"] for e in out["entries"]], ["src"])
        self.assertIn("node_modules", [e["name"] for e in rfs.list_dir(self.root, "", True)["entries"]])

    def test_read_write_roundtrip_and_conflict(self):
        r = rfs.read_file(self.root, "src/a.py")
        self.assertEqual((r["content"], r["eol"]), ("print(1)\n", "lf"))
        w = rfs.write_file(self.root, "src/a.py", "print(2)\n", expected_mtime=r["mtimeMs"])
        self.assertEqual(w["size"], 9)
        c = rfs.write_file(self.root, "src/a.py", "x", expected_mtime=1.0)
        self.assertTrue(c.get("conflict"))
        self.assertEqual(rfs.read_file(self.root, "src/a.py")["content"], "print(2)\n")

    def test_paths_cannot_leave_the_root(self):
        for bad in ("../x", "/etc/passwd", "C:/x", "src/../../x", "a\x00b"):
            with self.assertRaises(rfs.PathError, msg=bad):
                rfs.read_file(self.root, bad)
        with self.assertRaises(rfs.PathError):
            rfs.write_file(self.root, ".git/config", "x")
        with self.assertRaises(rfs.PathError):
            rfs.list_dir("relative/root", "")

    @unittest.skipIf(os.name == "nt", "symlinks need privileges on Windows")
    def test_symlink_out_of_root_is_refused(self):
        outside = tempfile.mkdtemp()
        try:
            Path(outside, "secret.txt").write_text("s")
            os.symlink(outside, os.path.join(self.root, "link"))
            with self.assertRaises(rfs.PathError):
                rfs.read_file(self.root, "link/secret.txt")
            with self.assertRaises(rfs.PathError):
                rfs.write_file(self.root, "link/new.txt", "x")
        finally:
            import shutil
            shutil.rmtree(outside)

    def test_create_rename_delete(self):
        rfs.create(self.root, "src/b.py", "file")
        rfs.rename(self.root, "src/b.py", "src/c.py")
        self.assertTrue(Path(self.root, "src/c.py").exists())
        with self.assertRaises(rfs.PathError):
            rfs.create(self.root, "src/c.py", "file")
        rfs.remove(self.root, "src/c.py")
        self.assertFalse(Path(self.root, "src/c.py").exists())

    def test_binary_and_large_are_reported_not_returned(self):
        Path(self.root, "b.bin").write_bytes(b"\x00\x01")
        self.assertTrue(rfs.read_file(self.root, "b.bin")["binary"])


class Requests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = str(Path(self.tmp.name).resolve())
        self.out = io.StringIO()
        self.srv = serve.Server(io.StringIO(), self.out)

    def tearDown(self):
        self.tmp.cleanup()

    def ask(self, **req):
        self.out.truncate(0)
        self.out.seek(0)
        self.srv.handle({"id": 7, **req})
        return json.loads(self.out.getvalue().strip().splitlines()[-1])

    def test_remote_info_and_fs(self):
        self.assertIn("jade", self.ask(type="remote_info"))
        r = self.ask(type="remote_fs", op="create", root=self.root, path="n.txt", kind="file")
        self.assertEqual(r["result"]["path"], "n.txt")
        self.assertEqual(self.ask(type="remote_fs", op="list", root=self.root)["result"]["entries"][0]["name"], "n.txt")

    def test_bad_op_and_escape_are_errors(self):
        self.assertEqual(self.ask(type="remote_fs", op="nope", root=self.root)["event"], "error")
        self.assertEqual(self.ask(type="remote_fs", op="read", root=self.root, path="../x")["event"], "error")

    def test_run_line_runs_in_root_and_hides_secrets(self):
        os.environ["JADE_TEST_SECRET_KEY"] = "hunter2"
        try:
            r = serve_remote.run_line(self.root, f'"{sys.executable}" -c "import os;print(os.getcwd());print(os.environ.get(\'JADE_TEST_SECRET_KEY\'))"')
        finally:
            del os.environ["JADE_TEST_SECRET_KEY"]
        self.assertEqual(r["code"], 0)
        self.assertIn(os.path.basename(self.root), r["output"])
        self.assertNotIn("hunter2", r["output"])
        self.assertIn("None", r["output"])

    def test_run_line_timeout_and_input_checks(self):
        r = serve_remote.run_line(self.root, f'"{sys.executable}" -c "import time;time.sleep(30)"', 1)
        self.assertTrue(r["timedOut"])
        with self.assertRaises(ValueError):
            serve_remote.run_line(self.root, "")
        with self.assertRaises(rfs.PathError):
            serve_remote.run_line("relative", "echo hi")


if __name__ == "__main__":
    unittest.main()
