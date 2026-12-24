"""Engine requests for a project opened from another computer (Jade Desktop over ssh). Mixed into serve.Server.

  remote_info {}                              -> reply {jade, python, platform, home}
  remote_fs {op, root, ...}                   -> reply {result}
      op: list {path?, showIgnored?} | files {showIgnored?} | read {path} | write {path, content, bom?, expectedMtime?, force?}
          create {path, kind} | rename {from, to} | delete {path} | stat {paths} | search {query, regex?, case?, word?, include?, limit?}
          | head {path}
      Reads and writes only inside `root` (absolute, must exist). See remotefs.py for the checks.
  remote_run {root, command, timeout?}        -> reply {code, output, timedOut}
      Runs one line the user typed in the desktop terminal, with `root` as the working directory. The output comes back when the
      command ends (no streaming over this channel), tail capped at 200 000 characters, at most 300 seconds. Environment variables
      that look like secrets are removed.

shortcut: remote_run is not streamed; add a `remote_run_stream` event pair if long commands need live output.
"""
from __future__ import annotations

import os
import platform
import re
import subprocess
import sys

from . import __version__
from . import remotefs as rfs
from . import serve_editor

MAX_COMMAND = 4000
MAX_OUTPUT = 200_000
MAX_TIMEOUT = 300
SECRET_NAME = re.compile(r"(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)", re.I)


def clean_env(env=None) -> dict:
    src = os.environ if env is None else env
    return {k: v for k, v in src.items() if not SECRET_NAME.search(k)}


def run_line(root: str, command, timeout=120) -> dict:
    if not isinstance(command, str) or not command.strip() or len(command) > MAX_COMMAND or "\0" in command:
        raise ValueError("command must be one line of text")
    cwd = rfs.real_root(root)
    secs = max(1, min(int(timeout) if isinstance(timeout, int) and not isinstance(timeout, bool) else 120, MAX_TIMEOUT))
    posix = os.name != "nt"
    p = subprocess.Popen(command, shell=True, cwd=str(cwd), env=clean_env(), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, start_new_session=posix)
    try:
        raw, _ = p.communicate(timeout=secs)
        code, timed_out = p.returncode, False
    except subprocess.TimeoutExpired:
        _kill_tree(p)
        raw, _ = p.communicate()
        code, timed_out = None, True
    return {"code": code, "output": raw.decode("utf-8", "replace")[-MAX_OUTPUT:], "timedOut": timed_out}


def _kill_tree(p: subprocess.Popen) -> None:
    """The shell and everything it started: killing only the shell would leave the pipe open until the children end."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/pid", str(p.pid), "/T", "/F"], capture_output=True, timeout=10)
        else:
            import signal
            os.killpg(p.pid, signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        p.kill()


def _flag(v) -> bool:
    return v is True


def fs_op(req: dict) -> dict:
    op, root = req.get("op"), req.get("root")
    if op == "list":
        return rfs.list_dir(root, req.get("path", ""), _flag(req.get("showIgnored")))
    if op == "files":
        return rfs.list_files(root, _flag(req.get("showIgnored")))
    if op == "read":
        return rfs.read_file(root, req.get("path"))
    if op == "write":
        mt = req.get("expectedMtime")
        if mt is not None and (isinstance(mt, bool) or not isinstance(mt, (int, float))):
            raise ValueError("expectedMtime must be a number")
        return rfs.write_file(root, req.get("path"), req.get("content"), _flag(req.get("bom")), mt, _flag(req.get("force")))
    if op == "create":
        return rfs.create(root, req.get("path"), req.get("kind"))
    if op == "rename":
        return rfs.rename(root, req.get("from"), req.get("to"))
    if op == "delete":
        return rfs.remove(root, req.get("path"))
    if op == "stat":
        return rfs.stat(root, req.get("paths"))
    if op == "search":
        return serve_editor.search(rfs.real_root(root), req.get("query"), _flag(req.get("regex")), _flag(req.get("case")),
                                   _flag(req.get("word")), req.get("include"), req.get("limit", serve_editor.DEFAULT_HITS))
    if op == "head":
        return serve_editor.head_text(rfs.real_root(root), req.get("path"))
    raise ValueError("unknown remote_fs op")


class RemoteMixin:
    def do_remote_info(self, rid, req):
        self.reply(rid, jade=__version__, python=".".join(str(n) for n in sys.version_info[:3]), platform=platform.system(),
                   home=os.path.expanduser("~"))

    def do_remote_fs(self, rid, req):
        try:
            result = fs_op(req)
        except rfs.PathError as e:
            raise ValueError(str(e)) from None
        self.reply(rid, result=result)

    def do_remote_run(self, rid, req):
        self.reply(rid, **run_line(req.get("root"), req.get("command"), req.get("timeout", 120)))
