"""Engine requests for the Agents and Usage pages (bring your own agent, accounts, plan usage). Mixed into serve.Server.

  agents_info {}                         -> reply {backends: [{name, label, docs_url, modes, account_env, accounts, account, keeps_env_key}], custom}
  usage {days?, weeks?}                  -> reply {backends: [{name, today, week, total, days, weeks, accounts, limits}], since, days, weeks}
  account_save {backend, name, dir}      -> reply {accounts}   a named login = a separate config folder (CLAUDE_CONFIG_DIR, CODEX_HOME, COPILOT_HOME)
  account_remove {backend, name, delete?} -> reply {accounts, deleted}   delete=true also removes the folder, only when Jade created it
  usage_live {force?, identities?}       -> reply {agents: [{name, label, plan, windows: [{id, used_percent, resets_at}], accounts, ...}]}   percent per window (usage_live.py)
  account_add {backend, name}            -> reply {accounts, dir, login}   creates an isolated folder under <config>/accounts and runs the CLI's own login with its env var
  account_status {backend, name}         -> reply {identity, output}   who is logged in (the CLI's own status command) and what the login printed
  account_rename {backend, name, new_name} -> reply {accounts}
  account_default {backend, name}        -> reply {account}    name "" = the CLI's own default login
  set_account {account}                  -> reply              switch the live session's account; a new history entry starts (threads are per login)
  custom_cli_save {spec}                 -> reply {custom}     the Custom CLI template, validated by providers/bridge_plain.validate_custom
  custom_cli_clear {}                    -> reply {}
  custom_cli_test {spec}                 -> reply {found, path}   validates and looks the command up; it never runs it

start_session also takes `account`. Jade never reads a CLI's tokens: an account is only the folder the CLI is pointed at.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path

from . import backends as backmod
from . import config as cfgmod
from . import flows
from . import accounts as accmod
from . import usage
from . import usage_live
from .providers.bridge_plain import validate_custom

NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$")


def _backend(req) -> str:
    n = req.get("backend")
    if not isinstance(n, str) or n not in backmod.BACKENDS or not backmod.BACKENDS[n].account_env:
        raise ValueError("accounts exist for: " + ", ".join(k for k, v in backmod.BACKENDS.items() if v.account_env))
    return n


def _name(req, key="name", allow_empty=False) -> str:
    v = req.get(key)
    if allow_empty and v in (None, ""):
        return ""
    if not isinstance(v, str) or not NAME.match(v):
        raise ValueError(f"{key} must be 1 to 40 letters, digits, space, dot, dash or underscore")
    return v


def _dir(req) -> str:
    v = req.get("dir")
    if not isinstance(v, str) or not v.strip() or len(v) > 500 or "\x00" in v or "\n" in v:
        raise ValueError("dir must be a folder path")
    p = Path(v).expanduser()
    if not p.is_absolute() or ".." in p.parts:
        raise ValueError("dir must be an absolute path without ..")
    if p.exists() and not p.is_dir():
        raise ValueError("dir is not a folder")
    return str(p)


def _save_accounts(name: str, accs: dict) -> None:
    cfgmod.set_value(f"backends.{name}.accounts", json.dumps(accs))


class AgentsMixin:
    def parse_account(self, req, backend) -> str | None:
        """The `account` of start_session: must be one of that CLI's saved accounts."""
        a = req.get("account")
        if a in (None, ""):
            return None
        if not isinstance(a, str) or not NAME.match(a):
            raise ValueError("account must be a saved account name")
        if backend not in backmod.BACKENDS or a not in backmod.accounts_of(cfgmod.load(), backend):
            raise ValueError("unknown account for that backend")
        return a

    def do_agents_info(self, rid, req):
        cfg = cfgmod.load()
        rows = []
        for n in backmod.BRIDGES:
            cls = backmod.BACKENDS[n]
            rows.append({"name": n, "label": cls.label, "docs_url": getattr(cls, "docs_url", ""), "modes": backmod.mode_notes(n), "account_env": cls.account_env,
                         "accounts": backmod.accounts_of(cfg, n), "account": ((cfg.get("backends") or {}).get(n) or {}).get("account", ""),
                         "keeps_env_key": bool(getattr(cls, "keep_keys", False)), "login_cmd": cls.login_cmd})
        custom = (cfg.get("backends") or {}).get("custom") or {}
        try:
            custom = validate_custom(custom) if custom.get("command") else None
        except ValueError:
            custom = None
        self.reply(rid, backends=rows, custom=custom)

    def do_usage(self, rid, req):
        days, weeks = req.get("days", 14), req.get("weeks", 8)
        if any(isinstance(v, bool) or not isinstance(v, int) for v in (days, weeks)) or not 1 <= days <= 60 or not 1 <= weeks <= 26:
            raise ValueError("days is 1 to 60 and weeks is 1 to 26")
        cfg = cfgmod.load()
        accs = {n: sorted(backmod.accounts_of(cfg, n)) for n in backmod.BRIDGES if backmod.accounts_of(cfg, n)}
        data = usage.aggregate(days=days, weeks=weeks, accounts=accs)
        for b in data["backends"]:
            cls = backmod.BACKENDS.get(b["name"])
            b["label"] = cls.label if cls else "API KEY"
        self.reply(rid, **data)

    def do_account_save(self, rid, req):
        n, name, d = _backend(req), _name(req), _dir(req)
        cfg = cfgmod.load()
        accs = backmod.accounts_of(cfg, n)
        if name not in accs and len(accs) >= 12:
            raise ValueError("up to 12 accounts per CLI")
        Path(d).mkdir(parents=True, exist_ok=True)
        accs[name] = d
        _save_accounts(n, accs)
        self.reply(rid, accounts=accs)

    def do_account_remove(self, rid, req):
        n, name = _backend(req), _name(req)
        cfg = cfgmod.load()
        accs = backmod.accounts_of(cfg, n)
        if name not in accs:
            raise ValueError("no such account")
        d = accs.pop(name)  # without delete, the folder and the login inside it stay on disk: Jade only forgets the name
        _save_accounts(n, accs)
        if ((cfg.get("backends") or {}).get(n) or {}).get("account") == name:
            cfgmod.set_value(f"backends.{n}.account", '""')
        self.reply(rid, accounts=accs, deleted=bool(req.get("delete") is True and accmod.delete_dir(d)))

    def do_usage_live(self, rid, req):
        self.reply(rid, **usage_live.view(cfgmod.load(), force=req.get("force") is True, identities=req.get("identities") is True))

    def do_account_add(self, rid, req):
        n, name = _backend(req), _name(req)
        accs = backmod.accounts_of(cfgmod.load(), n)
        if name in accs:
            raise ValueError("an account with that name exists")
        if len(accs) >= 12:
            raise ValueError("up to 12 accounts per CLI")
        d = accmod.new_dir(n, name, accs)
        d.mkdir(parents=True, exist_ok=True)
        try:
            login = accmod.start_login(n, str(d))
        except ValueError:
            accmod.delete_dir(str(d))  # nothing was logged in: do not leave an empty folder behind
            raise
        accs[name] = str(d)
        _save_accounts(n, accs)
        self.reply(rid, accounts=accs, dir=str(d), login=login)

    def do_account_status(self, rid, req):
        n, name = _backend(req), _name(req)
        d = backmod.accounts_of(cfgmod.load(), n).get(name)
        if not d:
            raise ValueError("no such account")
        ident = usage_live.refresh(n, name, d, with_identity=True).get("identity") or {}
        self.reply(rid, identity=ident, output=accmod.login_output(n, d))

    def do_account_rename(self, rid, req):
        n, name, new = _backend(req), _name(req), _name(req, "new_name")
        cfg = cfgmod.load()
        accs = backmod.accounts_of(cfg, n)
        if name not in accs or (new in accs and new != name):
            raise ValueError("no such account, or the new name is taken")
        accs = {(new if k == name else k): v for k, v in accs.items()}
        _save_accounts(n, accs)
        if ((cfg.get("backends") or {}).get(n) or {}).get("account") == name:
            cfgmod.set_value(f"backends.{n}.account", json.dumps(new))
        self.reply(rid, accounts=accs)

    def do_account_default(self, rid, req):
        n, name = _backend(req), _name(req, allow_empty=True)
        if name and name not in backmod.accounts_of(cfgmod.load(), n):
            raise ValueError("no such account")
        cfgmod.set_value(f"backends.{n}.account", json.dumps(name))
        self.reply(rid, account=name)

    def do_set_account(self, rid, req):
        rt = self._need_session()
        if self._busy():
            raise ValueError("a task is running")
        if not rt.bridge:
            raise ValueError("accounts are for the bridge CLIs")
        name = _name(req, "account", allow_empty=True)
        fresh = cfgmod.load()
        if name and name not in backmod.accounts_of(fresh, rt.backend_name):
            raise ValueError("unknown account for that backend")
        old = (rt.account, rt.bridge, rt.agent, rt.cfg.get("backends"))
        rt.cfg["backends"] = fresh.get("backends", {})
        rt.account = name or None
        if not rt.use_backend(rt.backend_name):
            rt.account, rt.bridge, rt.agent, rt.cfg["backends"] = old
            raise ValueError("that backend is not usable with this account")
        try:  # the thread belongs to the old login: keep the chat in history and start a new entry
            from .app import session_title

            rt.save_history(session_title(getattr(rt, "first_task", None), rt.title))
        except Exception:
            pass
        rt.history_id = flows.new_session_id()
        rt.first_task = None
        rt.build_agent(getattr(rt, "brief", ""))
        self._session_event(rt, "yolo" if rt.yolo else ("edit" if rt.sess.auto else "read"))
        rt.show_hud()
        self.reply(rid)

    def do_custom_cli_save(self, rid, req):
        spec = validate_custom(req.get("spec"))
        cfgmod.set_value("backends.custom", json.dumps(spec))
        self.reply(rid, custom=spec)

    def do_custom_cli_clear(self, rid, req):
        cfgmod.set_value("backends.custom", "{}")
        self.reply(rid)

    def do_custom_cli_test(self, rid, req):
        spec = validate_custom(req.get("spec"))
        found = shutil.which(spec["command"]) or (spec["command"] if Path(spec["command"]).is_file() else "")
        self.reply(rid, found=bool(found), path=found or "")
