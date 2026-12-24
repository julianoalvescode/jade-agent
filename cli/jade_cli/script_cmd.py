"""`jade script <file.py>`: run a Python script that calls Jade's tools (jade_cli.rpc) with no model turns."""
from __future__ import annotations

from pathlib import Path


def add_parser(sub, common) -> None:
    p = sub.add_parser("script", parents=[common], help="run a Python script that can call Jade's tools (read_file, write_file, run, search, memory)")
    p.add_argument("file", help="the .py file; it imports `from jade_cli import rpc`")
    p.add_argument("script_args", nargs="*", help="passed to the script (put them after --)")
    p.add_argument("--timeout", type=int, default=600, help="seconds before the script is stopped (default 600)")


def cmd_script(args, console, input_fn) -> int:
    from . import script_rpc
    from .app import Runtime

    f = Path(args.file).expanduser()
    if not f.is_file():
        console.status("err", f"no such script: {args.file}")
        return 2
    rt = Runtime(args, console, input_fn)
    rt.attach_runtime(bridge=False)
    try:
        rc, out = script_rpc.run_script(rt.sess, f.resolve(), args.timeout, list(args.script_args))
    except Exception as e:  # timeout and runtime errors are messages, not tracebacks
        console.status("err", str(e))
        return 1
    finally:
        rt.close_runtime()
    console.write(out.rstrip("\n"))
    return rc
