"""Wave 7 runtime: Docker / SSH backends (subprocess mocked), tool RPC scripts, trajectory export, terminal helpers."""
import io
import json
import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))
sys.path.insert(0, str(ROOT / "tests"))

from jade_cli import agent as agentmod  # noqa: E402
from jade_cli import export_cmd, runtime, script_rpc, termux, tools  # noqa: E402
from jade_cli.app import SLASH_HELP  # noqa: E402
from jade_cli.serve_runtime import RuntimeMixin, parse_runtime  # noqa: E402
from test_cli import Base, ScriptedProvider, text_resp, tool_resp  # noqa: E402

DOCKER = {"kind": "docker", "image": "python:3.12"}
SSH = {"kind": "ssh", "host": "devbox", "path": "/srv/app"}


class FakeExec:
    """Replaces runtime._exec: records argument lists and answers like docker / ssh / scp would."""

    def __init__(self, remote=None):
        self.calls, self.remote, self.running = [], dict(remote or {}), False

    def __call__(self, argv, timeout, cwd=None):
        assert isinstance(argv, list), "never a shell string"
        self.calls.append(argv)
        if argv[:2] == ["docker", "inspect"]:
            return (0, "true\n") if self.running else (1, "no such object")
        if argv[:2] == ["docker", "run"]:
            self.running = True
            return 0, "abc123\n"
        if argv[:2] == ["docker", "exec"]:
            return 0, "in-container: " + argv[-1]
        if argv[:2] == ["docker", "stop"]:
            self.running = False
            return 0, ""
        if argv[0] == "ssh":
            cmd = argv[-1]
            if cmd.startswith("test -f"):
                return (0, "") if cmd.split()[-1].strip("'") in self.remote else (1, "")
            if cmd.startswith("ls -1Ap"):
                return 0, "src/\nREADME.md\n.env\n"
            if cmd.startswith("mkdir"):
                return 0, ""
            return 0, "ssh-ran: " + cmd
        if argv[0] == "scp":
            src, dst = argv[-2], argv[-1]
            if ":" in dst and not dst.startswith("C:"):  # upload
                self.remote[dst.split(":", 1)[1]] = (Path(cwd) / src).read_text(encoding="utf-8")
            else:
                key = src.split(":", 1)[1]
                if key not in self.remote:
                    return 1, "scp: No such file"
                (Path(cwd) / dst).write_text(self.remote[key], encoding="utf-8")
            return 0, ""
        return 1, "unexpected"


class BuilderTests(unittest.TestCase):
    def test_validate_accepts_good_and_refuses_bad(self):
        self.assertEqual(runtime.validate(None), {"kind": "local"})
        self.assertEqual(runtime.validate(DOCKER), DOCKER)
        self.assertEqual(runtime.validate({**SSH, "path": "/srv/app/"})["path"], "/srv/app")
        bad = [{"kind": "x"}, {"kind": "docker"}, {"kind": "docker", "image": "-v /:/host"}, {"kind": "docker", "image": "a b"},
               {"kind": "ssh", "host": "-oProxyCommand=evil", "path": "/a"}, {"kind": "ssh", "host": "h", "path": "relative"},
               {"kind": "ssh", "host": "h", "path": "/a/../etc"}, {"kind": "ssh", "host": "h", "path": "/a b"}, {"kind": "ssh", "host": "h", "path": "/a;rm"}, "docker"]
        for b in bad:
            with self.assertRaises(ValueError, msg=str(b)):
                runtime.validate(b)

    def test_docker_argv(self):
        name = runtime.container_name("/p")
        self.assertEqual(name, runtime.container_name("/p"))
        self.assertNotEqual(name, runtime.container_name("/q"))
        run = runtime.docker_run_argv(name, "python:3.12", Path("/p"))
        self.assertEqual(run[:5], ["docker", "run", "-d", "--rm", "--init"])
        self.assertIn(f"{Path('/p')}:/work", run)
        self.assertEqual(run[run.index("--entrypoint") + 1], "tail")
        self.assertEqual(runtime.docker_exec_argv(name, "ls; pwd"), ["docker", "exec", "-w", "/work", name, "sh", "-c", "ls; pwd"])

    def test_ssh_and_scp_argv(self):
        self.assertEqual(runtime.ssh_argv("devbox", "ls"), ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "devbox", "ls"])
        self.assertEqual(runtime.ssh_command("/srv/my app", "make"), "cd '/srv/my app' && make")
        up = runtime.scp_argv("devbox", "/srv/app/a.txt", "f.tmp", upload=True)
        self.assertEqual(up[-2:], ["f.tmp", "devbox:/srv/app/a.txt"])
        self.assertEqual(runtime.scp_argv("devbox", "/srv/app/a.txt", "f.tmp", upload=False)[-2:], ["devbox:/srv/app/a.txt", "f.tmp"])
        self.assertIn("BatchMode=yes", up)  # never asks for a password

    def test_no_password_is_ever_stored_or_asked(self):
        src = Path(runtime.__file__).read_text(encoding="utf-8")
        self.assertNotIn("shell=True", src)
        self.assertIn("BatchMode=yes", src)


class DockerEnvTests(unittest.TestCase):
    def test_lifecycle_create_start_run_stop(self):
        fx = FakeExec()
        with mock.patch.object(runtime, "_exec", fx):
            env = runtime.make(DOCKER, "/p")
            rc, out = env.run("echo hi", 30)
            env.run("echo again", 30)
            env.close()
        kinds = [c[1] for c in fx.calls]
        self.assertEqual(kinds, ["inspect", "run", "exec", "exec", "stop"])  # created once, reused, stopped at the end
        self.assertEqual((rc, out), (0, "in-container: echo hi"))

    def test_existing_container_is_not_recreated(self):
        fx = FakeExec()
        fx.running = True
        with mock.patch.object(runtime, "_exec", fx):
            runtime.make(DOCKER, "/p").run("ls", 5)
        self.assertEqual([c[1] for c in fx.calls], ["inspect", "exec"])

    def test_start_failure_is_a_tool_error(self):
        with mock.patch.object(runtime, "_exec", lambda a, t, cwd=None: (1, "pull access denied")):
            with self.assertRaises(runtime.RuntimeFail):
                runtime.make(DOCKER, "/p").run("ls", 5)

    def test_test_button(self):
        def fx(argv, timeout, cwd=None):
            return (0, "27.1\n") if argv[1] == "version" else (1, "")
        with mock.patch.object(runtime, "_exec", fx):
            ok, detail = runtime.make(DOCKER, "/p").test()
        self.assertTrue(ok)
        self.assertIn("27.1", detail)
        self.assertIn("pulls", detail)
        with mock.patch.object(runtime, "_exec", mock.Mock(side_effect=runtime.RuntimeFail("docker is not installed or not on PATH"))):
            ok, detail = runtime.make(DOCKER, "/p").test()
        self.assertFalse(ok)
        self.assertIn("not installed", detail)

    def test_missing_cli_message(self):
        with mock.patch("subprocess.run", side_effect=FileNotFoundError):
            with self.assertRaises(runtime.RuntimeFail) as cm:
                runtime._exec(["docker", "version"], 5)
        self.assertIn("not installed", str(cm.exception))


class SshEnvTests(unittest.TestCase):
    def test_run_goes_through_ssh_in_the_remote_folder(self):
        fx = FakeExec()
        with mock.patch.object(runtime, "_exec", fx):
            rc, out = runtime.make(SSH, "/p").run("make test", 30)
        self.assertEqual(fx.calls[0][0], "ssh")
        self.assertEqual(fx.calls[0][-2:], ["devbox", "cd /srv/app && make test"])
        self.assertEqual(rc, 0)

    def test_paths_are_confined_and_env_is_refused(self):
        env = runtime.make(SSH, "/p")
        self.assertEqual(env.resolve("src/a.py"), "/srv/app/src/a.py")
        for bad in ("../etc/passwd", "/etc/passwd", "src/../../x", ".env", "sub/.env.local", "a b", "x\ny"):
            with self.assertRaises(runtime.RuntimeFail, msg=bad):
                env.resolve(bad)

    def test_files_roundtrip_with_scp(self):
        fx = FakeExec({"/srv/app/a.txt": "one\ntwo\n"})
        with mock.patch.object(runtime, "_exec", fx):
            env = runtime.make(SSH, "/p")
            self.assertEqual(env.read_text("a.txt"), "one\ntwo\n")
            env.write_text("new/b.txt", "hello")
            self.assertEqual(fx.remote["/srv/app/new/b.txt"], "hello")
            self.assertIsNone(env.read_text_or_none("missing.txt"))
            self.assertEqual(env.list_dir("."), "d src\nf README.md")  # .env is hidden
        scp = [c for c in fx.calls if c[0] == "scp"]
        self.assertTrue(all("BatchMode=yes" in c for c in scp))

    def test_test_button(self):
        fx = FakeExec()
        with mock.patch.object(runtime, "_exec", lambda a, t, cwd=None: (0, "jade-ok\n")):
            ok, detail = runtime.make(SSH, "/p").test()
        self.assertTrue(ok, detail)
        with mock.patch.object(runtime, "_exec", lambda a, t, cwd=None: (255, "Permission denied (publickey)")):
            ok, detail = runtime.make(SSH, "/p").test()
        self.assertFalse(ok)
        self.assertIn("Permission denied", detail)
        self.assertIn("ssh-agent", detail)


class ToolRoutingTests(Base):
    def test_run_command_uses_the_docker_env(self):
        sess = self.session(["y"])
        fx = FakeExec()
        with mock.patch.object(runtime, "_exec", fx):
            sess.runtime = runtime.make(DOCKER, self.root)
            out, err = tools.execute(sess, "run_command", {"command": "pytest -q"})
        self.assertFalse(err)
        self.assertIn("in-container: pytest -q", out)
        self.assertEqual(sess.checks[-1]["runtime"], "docker")

    def test_ssh_file_tools_ask_before_writing(self):
        fx = FakeExec({"/srv/app/a.txt": "one\ntwo\n"})
        with mock.patch.object(runtime, "_exec", fx):
            sess = self.session(["n", "y", "y"])
            sess.runtime = runtime.make(SSH, self.root)
            out, err = tools.execute(sess, "read_file", {"path": "a.txt"})
            self.assertIn("1: one", out)
            out, err = tools.execute(sess, "write_file", {"path": "a.txt", "content": "zzz"})
            self.assertTrue(err)  # first answer: no
            self.assertEqual(fx.remote["/srv/app/a.txt"], "one\ntwo\n")
            out, err = tools.execute(sess, "edit_file", {"path": "a.txt", "old_string": "two", "new_string": "2"})
            self.assertFalse(err, out)
            self.assertEqual(fx.remote["/srv/app/a.txt"], "one\n2\n")
            out, err = tools.execute(sess, "read_file", {"path": "../../etc/passwd"})
            self.assertTrue(err)
            self.assertIn("outside", out)

    def test_local_stays_the_default(self):
        sess = self.session()
        self.assertIsNone(sess.runtime)
        (self.root / "f.txt").write_text("a\n", encoding="utf-8")
        out, err = tools.execute(sess, "read_file", {"path": "f.txt"})
        self.assertEqual((out, err), ("1: a", False))

    def test_bridge_backends_are_not_touched(self):
        from jade_cli.app import Runtime
        args = mock.Mock(root=str(self.root), backend=None, model=None, auto=False, yolo=False, no_picker=True, title=None, max_tokens=0, max_cost=0.0, provider=None, base_url=None)
        rt = Runtime(args, self.con, lambda p="": "")
        rt.cfg["runtime"] = DOCKER
        rt.attach_runtime(bridge=True)
        self.assertIsNone(rt.sess.runtime)
        rt.attach_runtime(bridge=False)
        self.assertEqual(rt.sess.runtime.kind, "docker")
        with mock.patch.object(runtime, "_exec", FakeExec()):
            rt.close_runtime()
        self.assertIsNone(rt.sess.runtime)

    def test_parse_runtime(self):
        self.assertIsNone(parse_runtime({}))
        self.assertEqual(parse_runtime({"runtime": DOCKER}), DOCKER)
        with self.assertRaises(ValueError):
            parse_runtime({"runtime": {"kind": "docker", "image": "--privileged"}})
        self.assertTrue(hasattr(RuntimeMixin, "do_runtime_test"))


class RpcTests(Base):
    def talk(self, server, req):
        s = socket.create_connection(("127.0.0.1", server.port), timeout=10)
        f = s.makefile("rwb")
        f.write((json.dumps(req) + "\n").encode())
        f.flush()
        line = f.readline()
        return json.loads(line) if line else None, f, s

    def test_bad_token_is_refused_and_closes(self):
        server = script_rpc.RpcServer(self.session())
        server.start()
        self.addCleanup(server.close)
        reply, f, s = self.talk(server, {"id": 1, "token": "nope", "method": "read_file", "params": {"path": "x"}})
        self.assertFalse(reply["ok"])
        self.assertEqual(reply["error"], "bad token")
        self.assertEqual(f.readline(), b"")  # connection closed
        s.close()
        reply, _, s = self.talk(server, {"id": 2, "method": "read_file", "params": {}})
        self.assertFalse(reply["ok"])
        s.close()

    def test_methods_use_the_tool_rules(self):
        (self.root / "a.txt").write_text("hello\n", encoding="utf-8")
        server = script_rpc.RpcServer(self.session(["n", "y"]))
        d = lambda m, **p: server.dispatch(m, p)  # noqa: E731
        self.assertEqual(d("read_file", path="a.txt"), "hello\n")
        with self.assertRaises(script_rpc.RpcFail):
            d("read_file", path="../outside.txt")
        with self.assertRaises(script_rpc.RpcFail) as cm:
            d("write_file", path="b.txt", content="x")  # approval answered "n"
        self.assertIn("declined", str(cm.exception))
        self.assertFalse((self.root / "b.txt").exists())
        d("write_file", path="b.txt", content="x")  # approval answered "y"
        self.assertEqual((self.root / "b.txt").read_text(encoding="utf-8"), "x")
        with self.assertRaises(script_rpc.RpcFail):
            d("nope")
        with self.assertRaises(script_rpc.RpcFail):
            d("read_file", path="a.txt", extra=1)
        with self.assertRaises(script_rpc.RpcFail):
            d("run", command="cat .env")  # denied by the safety policy

    def test_run_asks_unless_allowed(self):
        server = script_rpc.RpcServer(self.session(["n"]))
        with self.assertRaises(script_rpc.RpcFail) as cm:
            server.dispatch("run", {"command": "echo hi > out.txt"})
        self.assertIn("declined", str(cm.exception))
        res = script_rpc.RpcServer(self.session(["y"])).dispatch("run", {"command": "echo hi"})
        self.assertEqual(res["exit"], 0)
        self.assertIn("hi", res["output"])

    def test_script_end_to_end(self):
        (self.root / "in.txt").write_text("abc", encoding="utf-8")
        code = ("from jade_cli import rpc\n"
                "t = rpc.read_file('in.txt')\n"
                "rpc.write_file('out.txt', t.upper())\n"
                "r = rpc.run('echo piped')\n"
                "print('exit', r.exit, r.output.strip())\n"
                "try:\n    rpc.read_file('../nope')\nexcept rpc.RpcError as e:\n    print('refused', e)\n")
        sess = self.session(["y", "y"])  # write_file, then the echo command
        sess.auto = False
        script = self.root / "s.py"
        script.write_text(code, encoding="utf-8")
        rc, out = script_rpc.run_script(sess, script, 60)
        self.assertEqual(rc, 0, out)
        self.assertEqual((self.root / "out.txt").read_text(encoding="utf-8"), "ABC")
        self.assertIn("exit 0 piped", out)
        self.assertIn("refused", out)

    def test_script_without_a_run_cannot_call(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("JADE_RPC")}
        import subprocess
        p = subprocess.run([sys.executable, "-c", "from jade_cli import rpc; rpc.read_file('x')"], env={**env, "PYTHONPATH": str(ROOT / "cli")},
                           capture_output=True, text=True)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("no Jade connection", p.stderr)

    def test_run_script_tool_needs_approval_every_time(self):
        sess = self.session(["n", "a", "y"])
        out, err = tools.execute(sess, "run_script", {"code": "print(1)"})
        self.assertTrue(err)
        self.assertIn("declined", out)
        out, err = tools.execute(sess, "run_script", {"code": "print(1)"})  # "always" is not offered for scripts
        self.assertTrue(err)
        out, err = tools.execute(sess, "run_script", {"code": "print('ran')"})
        self.assertFalse(err, out)
        self.assertIn("ran", out)
        self.assertIn("run_script", [s["name"] for s in tools.schemas()])
        self.assertNotIn("run_script", [s["name"] for s in tools.schemas(readonly=True)])
        out, err = tools.execute(sess, "run_script", {})
        self.assertTrue(err)

    def test_script_timeout(self):
        sess = self.session()
        f = self.root / "slow.py"
        f.write_text("import time; time.sleep(30)", encoding="utf-8")
        with self.assertRaises(tools.ToolError):
            script_rpc.run_script(sess, f, 1)


class ExportTests(Base):
    def history(self, name, time, transcript, title="T"):
        from jade_cli import flows
        d = flows.history_dir()
        d.mkdir(parents=True, exist_ok=True)
        (d / (name + ".json")).write_text(json.dumps({"title": title, "model": "m", "time": time, "project": "proj", "status": "done", "tokens_in": 1,
                                                       "tokens_out": 2, "cost_estimate_usd": 0.1, "phase": 5, "transcript": transcript}), encoding="utf-8")

    def sample(self):
        key = "sk-ant-" + "A1b2C3d4E5f6G7h8I9j0"
        tr = [{"t": "x", "role": "user", "content": json.dumps(f"fix the bug in {Path.home()}/proj, key {key}")},
              {"t": "x", "role": "assistant", "content": json.dumps([{"type": "text", "text": "Looking."}, {"type": "tool_use", "id": "1", "name": "read_file", "input": {"path": "a.py"}}])},
              {"t": "x", "role": "tool", "content": json.dumps({"name": "read_file", "error": False, "out": "1: print(1)"})},
              {"t": "x", "role": "assistant", "content": json.dumps([{"type": "text", "text": "Done."}])}]
        self.history("20261210-100000", "2026-12-10T10:00:00", tr)
        self.history("20261220-100000", "2026-12-20T10:00:00", tr[:1])
        self.history("20261221-100000", "2026-12-21T10:00:00", [])  # empty sessions are skipped

    def test_jsonl_format_and_redaction(self):
        self.sample()
        text, n = export_cmd.export_text("jsonl")
        self.assertEqual(n, 2)
        rows = [json.loads(ln) for ln in text.splitlines()]
        r = rows[0]
        self.assertEqual(r["id"], "20261210-100000")
        self.assertEqual([m["role"] for m in r["messages"]], ["user", "assistant", "tool", "assistant"])
        self.assertEqual(r["messages"][1]["tool_calls"], [{"name": "read_file", "arguments": {"path": "a.py"}}])
        self.assertEqual(r["messages"][2]["content"], "1: print(1)")
        self.assertEqual(r["metadata"]["tokens_out"], 2)
        self.assertNotIn("A1b2C3d4E5f6G7h8I9j0", text)
        self.assertNotIn(str(Path.home()), text)
        self.assertIn("~", r["messages"][0]["content"])

    def test_sharegpt_format(self):
        self.sample()
        text, n = export_cmd.export_text("sharegpt", "2026-12-10", "2026-12-10")
        self.assertEqual(n, 1)
        conv = json.loads(text)["conversations"]
        self.assertEqual([c["from"] for c in conv], ["human", "gpt", "function_call", "observation", "gpt"])
        self.assertEqual(json.loads(conv[2]["value"])["name"], "read_file")

    def test_dates_ids_and_errors(self):
        self.sample()
        self.assertEqual(export_cmd.export_text("jsonl", "2026-12-11")[1], 1)
        self.assertEqual(export_cmd.export_text("jsonl", None, "2026-12-09")[1], 0)
        self.assertEqual(export_cmd.export_text("jsonl", ids=["20261220-100000"])[1], 1)
        for args in (("xml",), ("jsonl", "12/10/2026"), ("jsonl", "2026-13-40")):
            with self.assertRaises(ValueError):
                export_cmd.export_text(*args)

    def test_cli_writes_a_file(self):
        from jade_cli import app, ui
        self.sample()
        out = self.root / "t" / "traj.jsonl"
        buf = io.StringIO()
        code = app.main(["export", "--format", "sharegpt", "--out", str(out), "--plain"], out=buf)
        self.assertEqual(code, 0)
        self.assertEqual(len(out.read_text(encoding="utf-8").splitlines()), 2)
        self.assertIn("2 session(s)", buf.getvalue())


class TerminalTests(Base):
    def test_matcher_lists_with_descriptions(self):
        m = termux.matches("/m", SLASH_HELP)
        self.assertEqual([n for n, _ in m], ["/model", "/memory"])
        self.assertTrue(all(d for _, d in m))
        self.assertEqual(len(termux.matches("/", SLASH_HELP)), len(SLASH_HELP))
        self.assertEqual(termux.matches("model", SLASH_HELP), [])
        self.assertEqual(termux.matches("/MO", SLASH_HELP)[0][0], "/model")

    def test_complete_line(self):
        self.assertEqual(termux.complete_line("/mod gpt-4o", SLASH_HELP), ("line", "/model gpt-4o"))
        self.assertEqual(termux.complete_line("/model", SLASH_HELP), ("exact", "/model"))
        self.assertEqual(termux.complete_line("/m", SLASH_HELP)[0], "list")
        self.assertEqual(termux.complete_line("/zzz", SLASH_HELP)[0], "none")
        self.assertEqual(termux.complete_line("hello", SLASH_HELP)[0], "none")

    def test_redirect_continues_the_same_thread(self):
        R = agentmod.Result
        seen = []

        def turn(text):
            seen.append(text)
            if len(seen) == 1:
                raise KeyboardInterrupt
            return R("done", "ok")

        asked, said = [], []
        res = termux.turn_with_redirect(turn, "first", lambda p: asked.append(p) or "use sqlite instead", said.append)
        self.assertEqual(seen, ["first", "use sqlite instead"])
        self.assertEqual(res.status, "done")
        self.assertEqual(asked, ["redirect> "])
        self.assertIn("correction", said[0])
        # an empty answer leaves it interrupted
        res = termux.turn_with_redirect(lambda t: R("interrupted"), "x", lambda p: "", lambda m: None)
        self.assertEqual(res.status, "interrupted")

    def test_agent_repairs_the_thread_after_ctrl_c(self):
        prov = ScriptedProvider([tool_resp("list_dir", {"path": "."}), text_resp("fixed")])
        sess = self.session()
        agent = agentmod.Agent(prov, sess, [], max_iterations=5)
        with mock.patch.object(tools, "execute", side_effect=KeyboardInterrupt):
            res = agent.run("start")
        self.assertEqual(res.status, "interrupted")
        last = agent.messages[-1]
        self.assertEqual(last["role"], "user")
        self.assertEqual(last["content"][0]["tool_use_id"], "t1")
        res = agent.run("use another folder")
        self.assertEqual(res.status, "done")
        roles = [m["role"] for m in agent.messages]
        self.assertTrue(all(a != b for a, b in zip(roles, roles[1:])), roles)  # roles alternate
        self.assertEqual(agent.messages[2]["content"][-1], {"type": "text", "text": "use another folder"})


if __name__ == "__main__":
    unittest.main()
