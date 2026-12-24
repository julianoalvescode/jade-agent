"""Project environments: schema validator, compose generator (snapshot), port conflicts, docker/podman argv builders, log/stats/ps
parsers, engine detection with a mocked subprocess, devcontainer and compose import, the lifecycle manager and the engine requests.
No Docker is needed: every program call goes through envs_engine._run, which these tests replace."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "cli"))

from jade_cli import envs, envs_engine as eng, runtime  # noqa: E402
from jade_cli.serve_envs import EnvsMixin  # noqa: E402

SNAP = Path(__file__).resolve().parent / "snapshots"


def tmp():
    d = tempfile.TemporaryDirectory()
    return d, Path(d.name)


class SchemaTests(unittest.TestCase):
    def ok(self, env, root=None):
        return envs.validate(env, root)

    def bad(self, env, *words):
        with self.assertRaises(envs.EnvError) as cm:
            envs.validate(env)
        text = " | ".join(cm.exception.errors)
        for w in words:
            self.assertIn(w, text)
        return cm.exception.errors

    def test_minimal_and_templates_are_valid(self):
        self.ok({"version": 1, "image": "node:22-bookworm-slim"})
        for name in envs.PROJECT_TEMPLATES:
            clean, _ = self.ok(envs.init_template(name))
            self.assertEqual(clean["version"], 1, name)

    def test_template_images_are_pinned(self):
        for k, t in envs.SERVICE_TEMPLATES.items():
            self.assertRegex(t["image"], r":\d+\.\d+", k)
            self.assertNotIn("latest", t["image"])
        for name, t in envs.PROJECT_TEMPLATES.items():
            _, warns = envs.validate(t["env"])
            self.assertEqual([w for w in warns if "not pinned" in w], [], name)

    def test_unknown_keys_and_types_are_refused(self):
        self.bad({"image": "a:1", "bogus": 1}, "bogus: not a known setting")
        self.bad([], "JSON object")
        self.bad({"image": "a:1", "version": 2}, "version")
        self.bad({"image": "a:1", "ports": "3000"}, "ports")
        self.bad({"image": "a:1", "services": [{"name": "x", "bogus": 1, "image": "b:1"}]}, "services[0].bogus")

    def test_image_xor_dockerfile(self):
        self.bad({}, "exactly one")
        self.bad({"image": "a:1", "dockerfile": "Dockerfile"}, "exactly one")
        self.bad({"image": "bad image!"}, "image")

    def test_unpinned_image_warns(self):
        _, w = self.ok({"image": "node"})
        self.assertTrue(any("not pinned" in x for x in w))
        _, w = self.ok({"image": "node:latest"})
        self.assertTrue(any("not pinned" in x for x in w))
        _, w = self.ok({"image": "node:22"})
        self.assertEqual(w, [])

    def test_secrets_never_live_in_the_file(self):
        self.bad({"image": "a:1", "env": {"DB_PASSWORD": "hunter2"}}, "env.DB_PASSWORD", "secrets")
        self.bad({"image": "a:1", "env": {"API_TOKEN": "x"}}, "secret")
        self.ok({"image": "a:1", "env": {"AWS_ACCESS_KEY_ID": "test"}})  # an id, not a secret
        clean, _ = self.ok({"image": "a:1", "secrets": ["DB_PASSWORD", "DB_PASSWORD"]})
        self.assertEqual(clean["secrets"], ["DB_PASSWORD"])
        self.bad({"image": "a:1", "secrets": ["bad name"]}, "valid variable name")

    def test_ports(self):
        clean, w = self.ok({"image": "a:1", "ports": ["3000:3000", "8080:80/udp", "127.0.0.1:9000:9000"]})
        self.assertEqual(clean["ports"], ["127.0.0.1:3000:3000", "127.0.0.1:8080:80/udp", "127.0.0.1:9000:9000"])  # loopback unless you say otherwise
        _, w = self.ok({"image": "a:1", "ports": ["0.0.0.0:3000:3000"]})
        self.assertTrue(any("every network interface" in x for x in w))
        for p in ("3000", "0:80", "70000:80", "a:b", "1.2.3.999:80:80", "80:80/icmp"):
            self.bad({"image": "a:1", "ports": [p]}, "ports[0]")
        self.bad({"image": "a:1", "ports": ["3000:3000", "3000:80"]}, "published twice")
        self.bad({"image": "a:1", "ports": ["5432:5432"], "services": [{"name": "db", "template": "postgres"}]}, "published twice")

    def test_volumes_cannot_reach_the_host(self):
        for p in ("~", "/", "/etc", "C:/Users/x", "../up", "/var/run/docker.sock", "../../home"):
            self.bad({"image": "a:1", "volumes": [{"path": p, "target": "/x"}]}, "volumes[0]")
        self.bad({"image": "a:1", "volumes": [{"path": "./data", "name": "d", "target": "/x"}]}, "either")
        self.bad({"image": "a:1", "volumes": [{"name": "d", "target": "relative"}]}, "target")
        self.bad({"image": "a:1", "volumes": [{"name": "d", "target": "/a/../b"}]}, "target")
        clean, _ = self.ok({"image": "a:1", "volumes": [{"path": "./data", "target": "/data"}, {"name": "cache", "target": "/c"}]})
        self.assertEqual(len(clean["volumes"]), 2)

    def test_privileged_and_host_network_warn(self):
        clean, w = self.ok({"image": "a:1", "privileged": True, "host_network": True})
        self.assertTrue(clean["privileged"] and clean["host_network"])
        self.assertEqual(len([x for x in w if "privileged" in x or "host network" in x]), 2)
        clean, w = self.ok({"image": "a:1", "privileged": False})
        self.assertNotIn("privileged", clean)
        self.bad({"image": "a:1", "privileged": "yes"}, "true or false")

    def test_limits_health_and_commands(self):
        self.ok({"image": "a:1", "limits": {"cpus": 0.5, "memory": "512m"}, "healthcheck": {"test": ["CMD", "true"], "interval": "5s", "retries": 3}})
        self.bad({"image": "a:1", "limits": {"cpus": 0}}, "limits.cpus")
        self.bad({"image": "a:1", "limits": {"memory": "lots"}}, "limits.memory")
        self.bad({"image": "a:1", "healthcheck": {"test": "curl x"}}, "healthcheck.test")
        self.bad({"image": "a:1", "healthcheck": {"test": ["CMD", "x"], "interval": "soon"}}, "interval")
        self.bad({"image": "a:1", "setup": ["ok", "two\nlines"]}, "setup[1]")
        self.bad({"image": "a:1", "start": ""}, "start")

    def test_services(self):
        self.bad({"image": "a:1", "services": [{"name": "db"}]}, "template")
        self.bad({"image": "a:1", "services": [{"name": "db", "template": "oracle"}]}, "template")
        self.bad({"image": "a:1", "services": [{"name": "app", "template": "redis"}]}, "already used")
        self.bad({"image": "a:1", "services": [{"name": "Db", "template": "redis"}]}, "services[0].name")
        self.bad({"image": "a:1", "services": [{"name": "a", "template": "redis"}, {"name": "a", "template": "redis", "ports": ["1:1"]}]}, "already used")
        clean, _ = self.ok({"image": "a:1", "services": [{"name": "db", "template": "postgres", "ports": ["5433:5432"]}]})
        self.assertEqual(clean["services"][0]["ports"], ["127.0.0.1:5433:5432"])

    def test_files_must_exist_when_a_root_is_given(self):
        d, r = tmp()
        with d:
            with self.assertRaises(envs.EnvError):
                envs.validate({"dockerfile": "Dockerfile"}, r)
            (r / "Dockerfile").write_text("FROM alpine:3.20\n")
            clean, _ = envs.validate({"dockerfile": "Dockerfile"}, r)
            self.assertEqual(clean["dockerfile"], "Dockerfile")
            with self.assertRaises(envs.EnvError):
                envs.validate({"compose": {"file": "../x.yml"}})

    def test_compose_mode_allows_only_its_own_keys(self):
        clean, _ = self.ok({"compose": {"file": "docker-compose.yml"}, "secrets": ["A"], "agent_service": "web"})
        self.assertEqual(clean["compose"]["file"], "docker-compose.yml")
        self.bad({"compose": {"file": "c.yml"}, "image": "a:1"}, "image: not used")
        self.bad({"image": "a:1", "agent_service": "web"}, "agent_service")

    def test_save_and_load_round_trip_and_refuse_bad(self):
        d, r = tmp()
        with d:
            p = envs.save(r, {"image": "a:1", "ports": ["3000:3000"]})
            self.assertEqual(p, r / ".jade" / "env.json")
            self.assertEqual(envs.load(r)["image"], "a:1")
            with self.assertRaises(envs.EnvError):
                envs.save(r, {"image": "a:1", "bogus": 1})
            self.assertEqual(envs.load(r)["image"], "a:1")  # the good file is untouched
            (r / ".jade" / "env.json").write_text("{nope")
            with self.assertRaises(envs.EnvError):
                envs.load(r)

    def test_secret_names_include_template_defaults(self):
        clean, _ = self.ok({"image": "a:1", "secrets": ["X"], "services": [{"name": "db", "template": "postgres"}, {"name": "c", "template": "redis"}]})
        self.assertEqual(envs.secret_names(clean), ["X", "POSTGRES_PASSWORD"])


class ComposeTests(unittest.TestCase):
    def test_snapshot_postgres_redis_stack(self):
        env, _ = envs.validate(envs.init_template("postgres-redis"))
        text = envs.generate_compose(env, "C:/work/demo", "jade-demo-aaaaaa")
        expected = (SNAP / "env_compose_postgres_redis.yaml").read_text(encoding="utf-8")
        self.assertEqual(text, expected)

    def test_snapshot_node_with_setup_and_limits(self):
        env, _ = envs.validate({"image": "node:22-bookworm-slim", "ports": ["3000:3000"], "env": {"NODE_ENV": "development"}, "secrets": ["API_TOKEN"],
                                "setup": ["npm ci"], "start": "npm run dev", "limits": {"cpus": 1.5, "memory": "1g"},
                                "volumes": [{"name": "node_modules", "target": "/workspace/node_modules"}],
                                "healthcheck": {"test": ["CMD-SHELL", "curl -f http://localhost:3000"], "interval": "10s"}})
        text = envs.generate_compose(env, "/home/me/app", "jade-app-bbbbbb", dotenv_exists=False)
        self.assertEqual(text, (SNAP / "env_compose_node.yaml").read_text(encoding="utf-8"))

    def test_no_secret_value_and_no_home_or_socket(self):
        env, _ = envs.validate({"image": "a:1", "secrets": ["API_TOKEN"], "services": [{"name": "db", "template": "postgres"}]})
        text = envs.generate_compose(env, "/proj/x", "jade-x-111111")
        self.assertIn('- "API_TOKEN"', text)
        self.assertNotIn("API_TOKEN=", text)
        self.assertNotIn("docker.sock", text)
        self.assertNotIn("privileged", text)
        self.assertNotIn("network_mode", text)
        self.assertNotIn(str(Path.home()), text)
        self.assertEqual(text.count("/proj/x:/workspace"), 1)  # only the project folder is mounted from the host

    def test_dockerfile_build_and_dotenv(self):
        env, _ = envs.validate({"dockerfile": "docker/Dockerfile", "context": "docker", "env_file": ".env"})
        text = envs.generate_compose(env, "/p", "jade-p-000000", dotenv_exists=True)
        self.assertIn('context: "/p/docker"', text)
        self.assertIn('dockerfile: "docker/Dockerfile"', text)
        self.assertIn('path: "/p/.env"', text)
        self.assertIn("required: false", text)
        self.assertNotIn(".env", envs.generate_compose(env, "/p", "jade-p-000000", dotenv_exists=False).split("environment")[0].replace("docker/Dockerfile", ""))

    def test_host_network_and_privileged_only_when_asked(self):
        env, _ = envs.validate({"image": "a:1", "privileged": True, "host_network": True})
        text = envs.generate_compose(env, "/p", "jade-p-000000")
        self.assertIn("privileged: true", text)
        self.assertIn('network_mode: "host"', text)

    def test_default_limits_are_always_present(self):
        env, _ = envs.validate({"image": "a:1", "services": [{"name": "c", "template": "redis"}]})
        text = envs.generate_compose(env, "/p", "jade-p-000000")
        self.assertIn('mem_limit: "2g"', text)
        self.assertIn('mem_limit: "1g"', text)
        self.assertIn("no-new-privileges", text)

    def test_shell_command(self):
        self.assertEqual(envs.shell_command({}), ["sleep", "infinity"])
        self.assertEqual(envs.shell_command({"setup": ["a", "b"], "start": "run"}), ["sh", "-c", "set -e; a; b; exec run"])
        self.assertEqual(envs.shell_command({"setup": ["a"]}), ["sh", "-c", "set -e; a; exec sleep infinity"])

    def test_project_name_is_stable_and_safe(self):
        a = envs.project_name("C:\\Users\\Me\\My App!")
        self.assertEqual(a, envs.project_name("c:/users/me/my app!"))
        self.assertRegex(a, r"^jade-[a-z0-9-]+-[0-9a-f]{6}$")
        self.assertNotEqual(a, envs.project_name("C:/other/My App!"))

    def test_connection_strings_hide_the_password(self):
        env, _ = envs.validate(envs.init_template("postgres-redis"))
        rows = {r["service"]: r for r in envs.connection_strings(env)}
        self.assertEqual(rows["db"]["url"], "postgresql://app:<password>@localhost:5432/app")
        self.assertEqual(rows["cache"]["url"], "redis://localhost:6379")
        real = envs.connection_strings(env, lambda n: "s3cret")
        self.assertIn(":s3cret@", real[0]["url"])


class PortTests(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(envs.parse_port("8080:80"), {"bind": "127.0.0.1", "host": 8080, "container": 80, "proto": "tcp"})
        self.assertEqual(envs.parse_port("0.0.0.0:53:53/udp")["proto"], "udp")
        with self.assertRaises(ValueError):
            envs.parse_port("x")

    def test_conflicts_inside_other_projects_and_listening(self):
        env = {"ports": ["127.0.0.1:3000:3000"], "services": [{"name": "db", "template": "postgres"}]}
        other = {"ports": ["127.0.0.1:3000:80"]}
        found = envs.port_conflicts(env, {"other": other}, probe=lambda port, bind: port == 5432)
        kinds = {(c["port"], c["kind"]) for c in found}
        self.assertEqual(kinds, {(3000, "other-project"), (5432, "in-use")})
        self.assertEqual(envs.port_conflicts(env, None, probe=lambda p, b: False), [])
        self.assertEqual(envs.port_conflicts(env, None, probe=lambda p, b: True, skip_listening=True), [])
        dup = envs.port_conflicts({"ports": ["3000:3000", "127.0.0.1:3000:81"]}, probe=lambda p, b: False)
        self.assertEqual(dup[0]["kind"], "same-environment")

    def test_udp_and_tcp_do_not_clash(self):
        self.assertEqual(envs.port_conflicts({"ports": ["53:53", "53:53/udp"]}, probe=lambda p, b: False), [])


class ArgvTests(unittest.TestCase):
    def test_compose_argv_is_a_list_with_project_and_file(self):
        a = eng.compose_argv("docker", "jade-x-1", "C:/c/compose.yaml", "C:/p", "up", "-d")
        self.assertEqual(a, ["docker", "compose", "-p", "jade-x-1", "--project-directory", "C:/p", "-f", "C:/c/compose.yaml", "up", "-d"])
        self.assertEqual(eng.compose_argv("podman", "p", "f", "d", "ps")[:2], ["podman", "compose"])

    def test_lifecycle_args(self):
        self.assertEqual(eng.up_args(), ["up", "-d", "--remove-orphans", "--wait"])
        self.assertEqual(eng.up_args(True)[-2:], ["--build", "--force-recreate"])
        self.assertEqual(eng.down_args(), ["down", "--remove-orphans"])
        self.assertEqual(eng.down_args(True)[-1], "--volumes")
        self.assertEqual(eng.ps_args(), ["ps", "--all", "--format", "json"])
        self.assertEqual(eng.logs_args("db", 50, True), ["logs", "--no-color", "--timestamps", "--tail", "50", "--follow", "db"])
        self.assertEqual(eng.logs_args(None, 99999, False)[4], "5000")

    def test_stats_exec_images_volumes(self):
        self.assertEqual(eng.stats_argv("docker", ["a", "b"]), ["docker", "stats", "--no-stream", "--format", "json", "a", "b"])
        self.assertEqual(eng.exec_prefix("podman", "p", "f", "d", "app")[-5:], ["exec", "-T", "-w", "/workspace", "app"])
        self.assertEqual(eng.images_argv("docker"), ["docker", "image", "ls", "--format", "json"])
        self.assertEqual(eng.volumes_argv("docker", "p")[3:5], ["--filter", "label=com.docker.compose.project=p"])
        self.assertEqual(eng.prune_images_argv("docker"), ["docker", "image", "prune", "--all", "--force"])
        self.assertEqual(eng.volume_rm_argv("docker", "v"), ["docker", "volume", "rm", "v"])


PS_ARRAY = json.dumps([
    {"ID": "abcdef1234567890", "Name": "jade-x-1-db", "Service": "db", "Image": "postgres:16.4-alpine", "State": "running", "Health": "healthy", "Status": "Up 2 minutes (healthy)",
     "ExitCode": 0, "Publishers": [{"URL": "127.0.0.1", "TargetPort": 5432, "PublishedPort": 5432, "Protocol": "tcp"}, {"URL": "::1", "TargetPort": 5432, "PublishedPort": 5432, "Protocol": "tcp"}]},
    {"ID": "1234567890ab", "Name": "jade-x-1-app", "Service": "app", "Image": "node:22", "State": "running", "Health": "", "Status": "Up", "ExitCode": 0, "Publishers": [{"URL": "", "TargetPort": 3000, "PublishedPort": 0, "Protocol": "tcp"}]},
])


class ParserTests(unittest.TestCase):
    def test_ps_array_and_ndjson_and_old_ports_string(self):
        rows = eng.parse_ps(PS_ARRAY)
        self.assertEqual([r["service"] for r in rows], ["app", "db"])  # the main container first
        self.assertEqual(rows[1]["ports"], [{"host": 5432, "container": 5432, "bind": "127.0.0.1", "proto": "tcp"}])  # IPv6 duplicate dropped
        self.assertEqual(rows[1]["id"], "abcdef123456")
        nd = "\n".join(json.dumps(r) for r in json.loads(PS_ARRAY))
        self.assertEqual(eng.parse_ps(nd), rows)
        old = eng.parse_ps(json.dumps({"Name": "n", "Service": "s", "State": "running", "Ports": "0.0.0.0:8080->80/tcp, :::8080->80/tcp"}))
        self.assertEqual(old[0]["ports"], [{"host": 8080, "container": 80, "bind": "0.0.0.0", "proto": "tcp"}])
        self.assertEqual(eng.parse_ps(""), [])
        self.assertEqual(eng.parse_ps("not json"), [])

    def test_env_state(self):
        c = lambda state, health="", code=0: {"state": state, "health": health, "exit_code": code}  # noqa: E731
        self.assertEqual(eng.env_state([]), "none")
        self.assertEqual(eng.env_state([c("running"), c("running", "healthy")]), "running")
        self.assertEqual(eng.env_state([c("running"), c("running", "starting")]), "starting")
        self.assertEqual(eng.env_state([c("running"), c("exited", code=0)]), "partial")
        self.assertEqual(eng.env_state([c("exited", code=0), c("exited", code=0)]), "stopped")
        self.assertEqual(eng.env_state([c("running"), c("exited", code=137)]), "error")
        self.assertEqual(eng.env_state([c("running", "unhealthy")]), "unhealthy")
        self.assertEqual(eng.env_state([c("paused"), c("paused")]), "paused")

    def test_sizes(self):
        self.assertEqual(eng.parse_size("1KiB"), 1024)
        self.assertEqual(eng.parse_size("1.5MB"), 1.5e6)
        self.assertEqual(eng.parse_size("12.5MiB"), 12.5 * 1024 ** 2)
        self.assertEqual(eng.parse_size("0B"), 0)
        self.assertEqual(eng.parse_size("--"), 0)
        self.assertEqual(eng.parse_size(None), 0)

    def test_stats(self):
        out = "\n".join(json.dumps(r) for r in [
            {"Name": "jade-x-1-db", "ID": "abc123def456xyz", "CPUPerc": "1.25%", "MemUsage": "64MiB / 1GiB", "MemPerc": "6.25%", "NetIO": "1.2kB / 3.4kB"},
            {"Name": "jade-x-1-app", "ID": "zzz", "CPUPerc": "--", "MemUsage": "0B / 0B", "MemPerc": "--", "NetIO": "0B / 0B"}])
        rows = eng.parse_stats(out)
        self.assertEqual(rows[0]["cpu"], 1.25)
        self.assertEqual(rows[0]["mem_used"], 64 * 1024 ** 2)
        self.assertEqual(rows[0]["mem_limit"], 1024 ** 3)
        self.assertEqual(rows[0]["net_out"], 3400)
        self.assertEqual(rows[1]["cpu"], 0.0)
        self.assertEqual(rows[1]["mem_pct"], 0.0)

    def test_log_lines_and_redaction(self):
        r = eng.parse_log_line("db-1  | 2026-01-02T10:11:12.123456789Z ERROR connection failed for hunter2pw", ["hunter2pw"])
        self.assertEqual((r["service"], r["ts"], r["level"]), ("db", "2026-01-02T10:11:12.123456789Z", "error"))
        self.assertNotIn("hunter2pw", r["text"])
        self.assertIn("[REDACTED]", r["text"])
        r = eng.parse_log_line("jade-app-1  | warn: slow query")
        self.assertEqual((r["service"], r["level"]), ("jade-app", "warn"))
        r = eng.parse_log_line("no prefix at all\r\n")
        self.assertEqual((r["service"], r["text"]), ("", "no prefix at all"))
        self.assertIn("[REDACTED]", eng.parse_log_line("x | token=abcdefghijklmnop1234")["text"])
        self.assertEqual(len(eng.parse_log_line("a | " + "x" * 9000)["text"]) <= 4000, True)

    def test_images_volumes_and_df(self):
        out = "\n".join(json.dumps(r) for r in [{"Repository": "node", "Tag": "22", "ID": "sha256abc123456789", "Size": "1.1GB", "CreatedSince": "2 weeks ago"},
                                                {"Repository": "<none>", "Tag": "<none>", "ID": "deadbeef0000", "Size": "5MB", "CreatedSince": "1 day ago"}])
        imgs = eng.parse_images(out, {"node:22"})
        self.assertTrue(imgs[0]["in_use"])
        self.assertFalse(imgs[1]["in_use"])
        self.assertEqual(imgs[0]["size"], 1.1e9)
        vols = eng.parse_volumes('{"Name":"v1","Driver":"local"}\n{"Name":"v2","Driver":"local"}', {"v1": 2048})
        self.assertEqual([(v["name"], v["size"]) for v in vols], [("v1", 2048), ("v2", None)])
        df = json.dumps({"Volumes": [{"Name": "v1", "Size": "2KiB"}]})
        self.assertEqual(eng.parse_df_volumes(df), {"v1": 2048})
        self.assertEqual(eng.parse_df_volumes("garbage"), {})


class Runner:
    """A fake for envs_engine._run: answers by the first words of the command and records every call."""

    def __init__(self, answers=None):
        self.calls, self.answers = [], answers or {}

    def __call__(self, argv, timeout=30, env=None, cwd=None):
        self.calls.append({"argv": list(argv), "env": env, "cwd": cwd})
        for key, val in self.answers.items():
            if all(k in argv for k in key):
                if isinstance(val, Exception):
                    raise val
                return val
        return (0, "", "")


DOCKER_JSON = json.dumps({"Client": {"Version": "27.3.1"}, "Server": {"Version": "27.3.1", "Platform": {"Name": "Docker Desktop 4.35.0 (186)"}}})


class DetectTests(unittest.TestCase):
    def which(self, *have):
        return lambda n: f"/bin/{n}" if n in have else None

    def test_docker_desktop_running_with_compose(self):
        run = Runner({("docker", "compose", "version"): (0, "2.29.7\n", ""), ("docker", "version"): (0, DOCKER_JSON, "")})
        d = eng.detect(run=run, which=self.which("docker"), platform="linux")
        e = d["engines"][0]
        self.assertTrue(e["running"] and e["desktop"])
        self.assertEqual((e["server"], e["compose"]), ("27.3.1", "2.29.7"))
        self.assertEqual((d["ready"], d["active"], d["guidance"]), (True, "docker", []))
        self.assertIsNone(d["wsl"])
        self.assertEqual(run.calls[0]["argv"], ["docker", "version", "--format", "json"])
        self.assertEqual(run.calls[1]["argv"], ["docker", "compose", "version", "--short"])

    def test_docker_engine_not_desktop(self):
        j = json.dumps({"Client": {"Version": "26"}, "Server": {"Version": "26.1.0", "Platform": {"Name": "Docker Engine - Community"}}})
        d = eng.detect(run=Runner({("docker", "compose"): (0, "v2.27.0", ""), ("docker", "version"): (0, j, "")}), which=self.which("docker"), platform="linux")
        self.assertFalse(d["engines"][0]["desktop"])
        self.assertEqual(d["engines"][0]["compose"], "2.27.0")

    def test_installed_but_daemon_stopped(self):
        j = json.dumps({"Client": {"Version": "27"}})
        run = Runner({("docker", "compose"): (0, "2.29.7", ""), ("docker", "version"): (1, j, "error during connect: dial tcp: The system cannot find the file specified")})
        d = eng.detect(run=run, which=self.which("docker"), platform="darwin")
        self.assertFalse(d["ready"])
        e = d["engines"][0]
        self.assertTrue(e["installed"] and not e["running"])
        self.assertIn("error during connect", e["error"])
        g = d["guidance"][0]
        self.assertEqual(g["id"], "start-docker")
        self.assertTrue(g["url"].startswith("https://docs.docker.com/"))

    def test_nothing_installed_gives_official_links_only(self):
        for plat, host in (("win32", "docs.docker.com/desktop"), ("darwin", "docs.docker.com/desktop"), ("linux", "docs.docker.com/engine/install")):
            d = eng.detect(run=Runner(), which=lambda n: None, platform=plat)
            self.assertFalse(d["ready"])
            self.assertIn(host, d["guidance"][0]["url"])
            self.assertTrue(all(g["url"].startswith("https://") for g in d["guidance"]))
            self.assertIn("podman.io", " ".join(g["url"] for g in d["guidance"]))

    def test_compose_missing(self):
        run = Runner({("docker", "compose"): (1, "", "docker: 'compose' is not a docker command"), ("docker", "version"): (0, DOCKER_JSON, "")})
        d = eng.detect(run=run, which=self.which("docker"), platform="linux")
        self.assertFalse(d["ready"])
        self.assertEqual(d["guidance"][0]["id"], "compose-docker")

    def test_podman_running_and_preference(self):
        run = Runner({("docker", "compose"): (0, "2.29.7", ""), ("docker", "version"): (0, DOCKER_JSON, ""),
                      ("podman", "compose"): (0, ">>>> Executing external compose provider\ndocker-compose version 2.29.7", ""), ("podman", "version"): (0, json.dumps({"Client": {"Version": "5.2.0"}}), ""), ("podman", "info"): (0, "{}", "")})
        d = eng.detect("podman", run=run, which=self.which("docker", "podman"), platform="linux")
        self.assertEqual(d["active"], "podman")
        self.assertEqual(eng.detect("", run=run, which=self.which("docker", "podman"), platform="linux")["active"], "docker")
        p = [e for e in d["engines"] if e["kind"] == "podman"][0]
        self.assertTrue(p["running"])

    def test_podman_machine_stopped(self):
        run = Runner({("podman", "version"): (0, json.dumps({"Client": {"Version": "5"}}), ""), ("podman", "info"): (125, "", "Cannot connect to Podman")})
        d = eng.detect(run=run, which=self.which("podman"), platform="linux")
        self.assertFalse(d["ready"])
        self.assertIn("podman machine start", d["guidance"][0]["text"])

    def test_engine_call_failing_is_reported_not_raised(self):
        run = Runner({("docker", "version"): eng.EnvFail("docker did not answer within 20 s")})
        e = eng.detect_engine("docker", run, self.which("docker"))
        self.assertIn("did not answer", e["error"])

    def test_wsl_status_utf16_and_guidance(self):
        table = "  NAME              STATE           VERSION\n* Ubuntu            Running         2\n  docker-desktop    Stopped         2\n"
        run = Runner({("wsl.exe", "-l"): (0, eng._text(table.encode("utf-16-le")), ""), ("wsl.exe", "--status"): (0, "Default Version: 2\nWSL version: 2.3.24", "")})
        w = eng.wsl_status(run, self.which("wsl.exe"))
        self.assertTrue(w["available"] and w["wsl2"])
        self.assertEqual([d["name"] for d in w["distros"]], ["Ubuntu", "docker-desktop"])
        self.assertTrue(w["distros"][0]["default"])
        w1 = eng.wsl_status(Runner({("wsl.exe", "-l"): (0, "  NAME STATE VERSION\n* Ubuntu Running 1\n", ""), ("wsl.exe", "--status"): (0, "Versão padrão: 1", "")}), self.which("wsl.exe"))
        self.assertFalse(w1["wsl2"])
        d = eng.detect(run=Runner(), which=lambda n: None, platform="win32")
        self.assertFalse(d["wsl"]["available"])
        self.assertEqual(eng.wsl_status(Runner(), lambda n: None)["available"], False)
        ids = [g["id"] for g in eng.guidance([], w1, "win32")]
        self.assertIn("wsl1", ids)
        self.assertIn("wsl-missing", [g["id"] for g in eng.guidance([], {"available": False, "wsl2": False}, "win32")])

    def test_text_decoding(self):
        self.assertEqual(eng._text("W\x00S\x00L\x00".encode("latin-1")), "WSL")
        self.assertEqual(eng._text("ação".encode("utf-8")), "ação")


class ImportTests(unittest.TestCase):
    DEVC = """{
      // the dev container
      "name": "My Service",
      "image": "mcr.microsoft.com/devcontainers/typescript-node:22",
      "forwardPorts": [3000, 5173],
      "containerEnv": {"NODE_ENV": "development", "API_TOKEN": "abc", "HOME_DIR": "${containerWorkspaceFolder}"},
      "postCreateCommand": "npm install",
      "features": {"ghcr.io/devcontainers/features/git:1": {}},
      "mounts": ["source=/var/run/docker.sock,target=/var/run/docker.sock,type=bind"],
    }"""

    def test_devcontainer_import(self):
        env, notes = envs.import_devcontainer(self.DEVC)
        clean, _ = envs.validate(env)
        self.assertEqual(clean["image"], "mcr.microsoft.com/devcontainers/typescript-node:22")
        self.assertEqual(clean["ports"], ["127.0.0.1:3000:3000", "127.0.0.1:5173:5173"])
        self.assertEqual(clean["env"], {"NODE_ENV": "development"})
        self.assertEqual(clean["secrets"], ["API_TOKEN"])  # the name only
        self.assertEqual(clean["setup"], ["npm install"])
        self.assertEqual(clean["name"], "my-service")
        text = " ".join(notes)
        self.assertIn("API_TOKEN", text)
        self.assertIn("mounts was not imported", text)  # the docker.sock mount is never carried over
        self.assertNotIn("docker.sock", json.dumps(clean))
        self.assertIn("variable reference", text)

    def test_devcontainer_dockerfile_and_compose_and_garbage(self):
        env, _ = envs.import_devcontainer('{"build": {"dockerfile": "Dockerfile"}}')
        self.assertEqual(env["dockerfile"], ".devcontainer/Dockerfile")
        with self.assertRaises(envs.EnvError):
            envs.import_devcontainer('{"dockerComposeFile": "../docker-compose.yml", "service": "app"}')
        with self.assertRaises(envs.EnvError):
            envs.import_devcontainer("[1]")
        with self.assertRaises(envs.EnvError):
            envs.import_devcontainer("{nope")
        with self.assertRaises(envs.EnvError):
            envs.import_devcontainer("{}")

    def test_detect_sources_and_use_them(self):
        d, r = tmp()
        with d:
            self.assertEqual(envs.detect_sources(r), [])
            (r / ".devcontainer").mkdir()
            (r / ".devcontainer" / "devcontainer.json").write_text(self.DEVC)
            (r / "docker-compose.yml").write_text("services: {}\n")
            (r / "Dockerfile").write_text("FROM alpine:3.20\n")
            found = {(s["kind"], s["file"]) for s in envs.detect_sources(r)}
            self.assertEqual(found, {("devcontainer", ".devcontainer/devcontainer.json"), ("compose", "docker-compose.yml"), ("dockerfile", "Dockerfile")})
            env, _ = envs.env_from_source(r, {"kind": "compose", "file": "docker-compose.yml"})
            self.assertEqual(envs.validate(env, r)[0]["compose"], {"file": "docker-compose.yml"})
            env, _ = envs.env_from_source(r, {"kind": "dockerfile", "file": "Dockerfile"})
            self.assertEqual(envs.validate(env, r)[0]["dockerfile"], "Dockerfile")
            env, notes = envs.env_from_source(r, {"kind": "devcontainer", "file": ".devcontainer/devcontainer.json"})
            self.assertTrue(env["image"])
            with self.assertRaises(envs.EnvError):
                envs.env_from_source(r, {"kind": "compose", "file": "../../etc/passwd"})

    def test_dotenv_keys_are_names_only(self):
        d, r = tmp()
        with d:
            (r / ".env").write_text("# c\nA=1\nexport B = two\nA=3\nbad line\n")
            self.assertEqual(envs.dotenv_keys(r), ["A", "B"])
            self.assertEqual(envs.dotenv_keys(r, ".missing"), [])


class ManagerTests(unittest.TestCase):
    def setUp(self):
        self.dir, self.root = tmp()
        self.base = self.root / "cfg"
        envs.save(self.root, {"image": "node:22", "ports": ["3000:3000"], "secrets": ["API_TOKEN"], "services": [{"name": "db", "template": "postgres"}]})
        self.ps = json.dumps([{"ID": "a" * 12, "Name": "jade-x-app", "Service": "app", "Image": "node:22", "State": "running", "Health": "", "ExitCode": 0, "Publishers": []}])

    def tearDown(self):
        self.dir.cleanup()

    def mgr(self, run, secrets=None, probe=lambda p, b: False):
        return eng.EnvManager(self.root, "docker", secrets, run=run, probe=probe, base_dir=self.base)

    def test_up_needs_every_secret(self):
        run = Runner()
        with mock.patch.dict(os.environ, {}, clear=False):
            for k in ("API_TOKEN", "POSTGRES_PASSWORD"):
                os.environ.pop(k, None)
            with self.assertRaises(eng.EnvFail) as cm:
                self.mgr(run).up()
        self.assertIn("API_TOKEN, POSTGRES_PASSWORD", str(cm.exception))
        self.assertEqual(run.calls, [])  # nothing was started

    def test_up_refuses_a_port_in_use(self):
        run = Runner({("ps",): (0, "[]", "")})
        with self.assertRaises(eng.EnvFail) as cm:
            self.mgr(run, {"API_TOKEN": "t", "POSTGRES_PASSWORD": "p"}, probe=lambda port, bind: port == 3000).up()
        self.assertIn("port conflict", str(cm.exception))
        self.assertIn("3000", str(cm.exception))
        self.assertFalse(any("up" in c["argv"] for c in run.calls))

    def test_up_runs_compose_with_secrets_only_in_the_process_env(self):
        run = Runner({("ps",): (0, "[]", ""), ("up",): (0, "started", "")})
        m = self.mgr(run, {"API_TOKEN": "tok-12345", "POSTGRES_PASSWORD": "pg-pass-1"})
        m.up()
        up = [c for c in run.calls if "up" in c["argv"]][0]
        self.assertEqual(up["argv"][:2], ["docker", "compose"])
        self.assertIn("--wait", up["argv"])
        self.assertEqual(up["env"]["API_TOKEN"], "tok-12345")
        self.assertNotIn("tok-12345", " ".join(up["argv"]))
        compose = Path(m.compose_file()).read_text(encoding="utf-8")
        self.assertNotIn("tok-12345", compose)
        self.assertNotIn("pg-pass-1", compose)
        self.assertNotIn("tok-12345", (self.root / ".jade" / "env.json").read_text())
        self.assertTrue(Path(m.compose_file()).is_relative_to(self.base))  # the generated file is in Jade's folder, not the project
        self.assertFalse((self.root / "compose.yaml").exists())

    def test_failure_text_is_redacted(self):
        run = Runner({("ps",): (0, "[]", ""), ("up",): (1, "", "pull failed for pg-pass-1 with token=abcdefghij123456")})
        with self.assertRaises(eng.EnvFail) as cm:
            self.mgr(run, {"API_TOKEN": "tok-12345", "POSTGRES_PASSWORD": "pg-pass-1"}).up()
        self.assertNotIn("pg-pass-1", str(cm.exception))
        self.assertNotIn("abcdefghij123456", str(cm.exception))

    def test_running_environment_does_not_conflict_with_itself(self):
        run = Runner({("ps",): (0, self.ps, ""), ("up",): (0, "", "")})
        m = self.mgr(run, {"API_TOKEN": "t", "POSTGRES_PASSWORD": "p"}, probe=lambda p, b: True)
        m.up()  # the ports answer because we are the ones listening
        self.assertTrue(any("up" in c["argv"] for c in run.calls))

    def test_other_actions_build_the_right_argv(self):
        run = Runner({("ps",): (0, self.ps, "")})
        m = self.mgr(run)
        for fn, word in ((m.stop, "stop"), (m.restart, "restart"), (m.pause, "pause"), (m.unpause, "unpause"), (m.start, "start")):
            run.calls.clear()
            fn()
            self.assertEqual(run.calls[0]["argv"][-1], word)
        run.calls.clear()
        m.remove(True)
        self.assertEqual(run.calls[0]["argv"][-3:], ["down", "--remove-orphans", "--volumes"])
        run.calls.clear()
        m.remove(False)
        self.assertNotIn("--volumes", run.calls[0]["argv"])

    def test_no_shell_anywhere(self):
        run = Runner({("ps",): (0, self.ps, "")})
        m = self.mgr(run, {"API_TOKEN": "t", "POSTGRES_PASSWORD": "p"})
        m.up(), m.stop(), m.status(), m.stats()
        for c in run.calls:
            self.assertIsInstance(c["argv"], list)
            self.assertTrue(all(isinstance(a, str) for a in c["argv"]))
        with mock.patch.object(eng.subprocess, "run") as sub:
            sub.return_value = mock.Mock(returncode=0, stdout=b"", stderr=b"")
            eng._run(["docker", "ps"])
            self.assertNotIn("shell", sub.call_args.kwargs)
            self.assertIsInstance(sub.call_args.args[0], list)

    def test_status_and_stats(self):
        stats = json.dumps({"Name": "jade-x-app", "ID": "a", "CPUPerc": "2.0%", "MemUsage": "10MiB / 2GiB", "MemPerc": "0.5%", "NetIO": "1kB / 2kB"})
        run = Runner({("ps",): (0, self.ps, ""), ("stats",): (0, stats, "")})
        m = self.mgr(run)
        st = m.status()
        self.assertEqual((st["state"], st["containers"][0]["service"]), ("running", "app"))
        self.assertEqual(m.stats()[0]["cpu"], 2.0)
        self.assertEqual([c["argv"] for c in run.calls if "stats" in c["argv"]][0][:5], ["docker", "stats", "--no-stream", "--format", "json"])
        self.assertEqual(self.mgr(Runner({("ps",): (0, "[]", "")})).stats(), [])

    def test_exec_prefix_and_logs_argv(self):
        m = self.mgr(Runner())
        pre = m.exec_prefix()
        self.assertEqual(pre[-5:], ["exec", "-T", "-w", "/workspace", "app"])
        self.assertEqual(m.exec_prefix("db")[-1], "db")
        with self.assertRaises(eng.EnvFail):
            m.exec_prefix("a b; rm")
        self.assertIn("--follow", m.logs_argv("db", 10, True))
        with self.assertRaises(eng.EnvFail):
            m.logs_argv("../x")

    def test_logs_text_cleans_secrets(self):
        run = Runner({("logs",): (0, "app-1  | 2026-01-01T00:00:00Z using pg-pass-1\n", "")})
        lines = self.mgr(run, {"POSTGRES_PASSWORD": "pg-pass-1"}).logs_text("app")
        self.assertNotIn("pg-pass-1", lines[0]["text"])

    def test_missing_or_invalid_file(self):
        d, r = tmp()
        with d:
            with self.assertRaises(eng.EnvFail):
                eng.EnvManager(r, "docker", run=Runner()).status()
            (r / ".jade").mkdir()
            (r / ".jade" / "env.json").write_text('{"image": "a:1", "bogus": 1}')
            with self.assertRaises(eng.EnvFail) as cm:
                eng.EnvManager(r, "docker", run=Runner()).status()
            self.assertIn("bogus", str(cm.exception))
        with self.assertRaises(eng.EnvFail):
            eng.EnvManager(self.root, "lxc")

    def test_compose_mode_uses_the_users_file_untouched(self):
        (self.root / "docker-compose.yml").write_text("services:\n  web:\n    image: nginx:1.27\n")
        envs.save(self.root, {"compose": {"file": "docker-compose.yml"}, "agent_service": "web"})
        run = Runner({("ps",): (0, "[]", "")})
        m = self.mgr(run)
        self.assertEqual(m.compose_file(), str(self.root / "docker-compose.yml"))
        self.assertEqual(m.check_ports(), [])
        self.assertEqual((self.root / "docker-compose.yml").read_text(), "services:\n  web:\n    image: nginx:1.27\n")
        self.assertEqual(m.exec_prefix()[-1], "web")
        self.assertFalse(self.base.exists())

    def test_volumes_images_and_prune(self):
        vols = '{"Name":"jade-x-db-data","Driver":"local"}'
        run = Runner({("volume", "ls"): (0, vols, ""), ("system", "df"): (0, json.dumps({"Volumes": [{"Name": "jade-x-db-data", "Size": "1MB"}]}), ""),
                      ("image", "ls"): (0, '{"Repository":"node","Tag":"22","ID":"abc","Size":"1GB"}', ""), ("--format", "{{.Image}}"): (0, "node:22\n", ""),
                      ("image", "prune"): (0, "Deleted Images:\nTotal reclaimed space: 1.2GB", ""), ("ps", "--all"): (0, "[]", "")})
        m = self.mgr(run)
        self.assertEqual(m.volumes()[0]["size"], 1e6)
        self.assertTrue(m.images()[0]["in_use"])
        self.assertIn("1.2GB", m.prune_images())
        with self.assertRaises(eng.EnvFail):
            m.remove_volume("someone-elses-volume")
        with self.assertRaises(eng.EnvFail):
            m.remove_volume("x; rm -rf /")
        self.assertEqual(m.remove_volume("jade-x-db-data"), "jade-x-db-data")
        self.assertEqual(run.calls[-1]["argv"], ["docker", "volume", "rm", "jade-x-db-data"])

    def test_volume_delete_refused_while_running(self):
        run = Runner({("volume", "ls"): (0, '{"Name":"v1"}', ""), ("ps",): (0, self.ps, "")})
        with self.assertRaises(eng.EnvFail) as cm:
            self.mgr(run).remove_volume("v1")
        self.assertIn("stop", str(cm.exception))

    def test_agent_target(self):
        run = Runner({("ps",): (0, self.ps, "")})
        t = self.mgr(run).agent_target()
        self.assertEqual((t["container"], t["workdir"]), ("jade-x-app", "/workspace"))
        stopped = json.dumps([{"Name": "jade-x-app", "Service": "app", "State": "exited", "ExitCode": 0}])
        self.assertIsNone(self.mgr(Runner({("ps",): (0, stopped, "")})).agent_target())
        self.assertTrue(eng.container_has_command("docker", "jade-x-app", "claude", Runner()))
        self.assertFalse(eng.container_has_command("docker", "jade-x-app", "claude", Runner({("exec",): (1, "", "")})))
        self.assertFalse(eng.container_has_command("docker", "bad name", "claude", Runner()))
        self.assertFalse(eng.container_has_command("docker", "x", "a;b", Runner()))
        self.assertFalse(eng.container_has_command("docker", "x", "claude", Runner({("exec",): eng.EnvFail("x")})))


class RuntimeContainerTests(unittest.TestCase):
    def test_runtime_accepts_an_environment_container(self):
        cfg = runtime.validate({"kind": "docker", "container": "jade-x-app", "workdir": "/workspace"})
        self.assertEqual(cfg, {"kind": "docker", "container": "jade-x-app", "workdir": "/workspace"})
        for bad in ({"kind": "docker", "container": "a b"}, {"kind": "docker", "container": "x", "workdir": "rel"}, {"kind": "docker", "container": "x", "workdir": "/a/../b"}):
            with self.assertRaises(ValueError):
                runtime.validate(bad)
        self.assertEqual(runtime.validate({"kind": "docker", "image": "python:3.12"})["image"], "python:3.12")

    def test_exec_into_the_container_and_never_stop_it(self):
        calls = []

        def fake(argv, timeout, cwd=None):
            calls.append(argv)
            return (0, "true" if "inspect" in argv else "ok")

        env = runtime.make({"kind": "docker", "container": "jade-x-app", "workdir": "/workspace"}, "/proj")
        with mock.patch.object(runtime, "_exec", fake):
            self.assertEqual(env.run("echo hi", 10), (0, "ok"))
            env.close()
        self.assertIn(["docker", "exec", "-w", "/workspace", "jade-x-app", "sh", "-c", "echo hi"], calls)
        self.assertFalse(any(c[1] in ("run", "stop") for c in calls))
        self.assertIn("project environment", env.describe())

    def test_stopped_container_is_an_error_not_a_new_container(self):
        env = runtime.make({"kind": "docker", "container": "jade-x-app", "workdir": "/workspace"}, "/proj")
        with mock.patch.object(runtime, "_exec", lambda argv, timeout, cwd=None: (0, "false")):
            with self.assertRaises(runtime.RuntimeFail):
                env.run("ls", 5)


class FakeServer(EnvsMixin):
    """The engine requests without the rest of the Server: replies and events are collected."""

    def __init__(self):
        self.out, self.events = [], []
        self.console = mock.Mock()

    def reply(self, rid, **extra):
        self.out.append(("reply", rid, extra))

    def fail(self, rid, message):
        self.out.append(("fail", rid, message))

    def emit(self, ev):
        self.events.append(ev)

    def _root(self, req):
        p = Path(req["root"])
        if not p.is_dir():
            raise ValueError("root is not a folder")
        return p.resolve()


class ServeTests(unittest.TestCase):
    def setUp(self):
        self.dir, self.root = tmp()
        self.s = FakeServer()
        patch = mock.patch.object(eng, "_run", Runner({("ps",): (0, json.dumps([{"Name": "n-app", "Service": "app", "State": "running", "ExitCode": 0}]), ""), ("up",): (0, "", "")}))
        self.runner = patch.start()
        self.addCleanup(patch.stop)

    def tearDown(self):
        self.dir.cleanup()

    def wait(self, n=1):
        import time
        for _ in range(100):
            if len(self.s.out) >= n:
                return self.s.out[-1]
            time.sleep(0.02)
        self.fail("no reply")

    def test_init_get_save_validate(self):
        r = str(self.root)
        self.s.do_env_init(1, {"root": r, "template": "node"})
        self.assertEqual(self.s.out[-1][0], "reply")
        with self.assertRaises(ValueError):
            self.s.do_env_init(2, {"root": r, "template": "node"})
        self.s.do_env_init(3, {"root": r, "template": "go", "overwrite": True})
        self.s.do_env_get(4, {"root": r})
        got = self.s.out[-1][2]
        self.assertTrue(got["exists"])
        self.assertEqual(got["env"]["image"], "golang:1.23-bookworm")
        self.s.do_env_validate(5, {"env": {"image": "a:1", "bogus": 1}})
        self.assertFalse(self.s.out[-1][2]["ok"])
        self.s.do_env_save(6, {"root": r, "env": {"image": "a:1", "bogus": 1}})
        self.assertEqual(self.s.out[-1][0], "fail")
        self.s.do_env_save(7, {"root": r, "env": {"image": "a:1"}})
        self.assertEqual(self.s.out[-1][0], "reply")
        (self.root / ".jade" / "env.json").write_text("{broken")
        self.s.do_env_get(8, {"root": r})
        self.assertTrue(self.s.out[-1][2]["errors"])

    def test_import_and_templates(self):
        (self.root / "docker-compose.yml").write_text("services: {}\n")
        self.s.do_env_import(1, {"root": str(self.root), "source": {"kind": "compose", "file": "docker-compose.yml"}})
        self.assertEqual(self.s.out[-1][2]["env"]["compose"]["file"], "docker-compose.yml")
        self.s.do_env_templates(2, {})
        t = self.s.out[-1][2]
        self.assertEqual({p["id"] for p in t["projects"]}, set(envs.PROJECT_TEMPLATES))
        self.assertIn("postgres", {x["id"] for x in t["services"]})

    def test_action_validation_and_events(self):
        r = str(self.root)
        envs.save(self.root, {"image": "a:1"})
        with self.assertRaises(ValueError):
            self.s.do_env_action(1, {"root": r, "action": "format-disk"})
        with self.assertRaises(ValueError):
            self.s.do_env_action(1, {"root": r, "action": "stop", "delete_data": True})
        with self.assertRaises(ValueError):
            self.s.do_env_action(1, {"root": r, "action": "up", "secrets": {"bad name": "x"}})
        with self.assertRaises(ValueError):
            self.s.do_env_action(1, {"root": r, "action": "up", "engine": "lxc"})
        self.s.do_env_action(2, {"root": r, "action": "up", "engine": "docker"})
        kind, rid, extra = self.wait()
        self.assertEqual((kind, rid), ("reply", 2))
        self.assertEqual(extra["status"]["state"], "running")
        self.assertEqual([e["event"] for e in self.s.events], ["env_busy", "env_update"])

    def test_status_of_a_project_without_environment(self):
        self.s.do_env_status(1, {"root": str(self.root)})
        self.assertEqual(self.wait()[2]["status"]["state"], "unconfigured")

    def test_overview_rows(self):
        a, b = self.root / "a", self.root / "b"
        a.mkdir(), b.mkdir()
        envs.save(a, {"image": "a:1", "ports": ["3000:3000"]})
        (b / "Dockerfile").write_text("FROM alpine:3.20\n")
        self.s.do_env_overview(1, {"roots": [str(a), str(b), str(self.root / "gone")]})
        rows = {r["name"]: r for r in self.wait()[2]["rows"]}
        self.assertEqual(rows["a"]["state"], "running")
        self.assertEqual(rows["a"]["ports"][0]["host"], 3000)
        self.assertEqual(rows["b"]["state"], "unconfigured")
        self.assertEqual(rows["b"]["sources"][0]["kind"], "dockerfile")
        self.assertEqual(rows["gone"]["state"], "missing")
        with self.assertRaises(ValueError):
            self.s.do_env_overview(2, {"roots": "x"})

    def test_runtime_for_the_agent(self):
        envs.save(self.root, {"image": "a:1"})
        self.s.do_env_runtime(1, {"root": str(self.root)})
        rt = self.wait()[2]
        self.assertEqual(rt["runtime"], {"kind": "docker", "container": "n-app", "workdir": "/workspace"})
        runtime.validate(rt["runtime"])

    def test_bridge_exec_only_when_the_cli_is_in_the_image(self):
        bridge = mock.Mock(bin_names=("claude",), label="Claude Code", exec_prefix=None)
        rt = mock.Mock(bridge=bridge)
        with mock.patch.object(eng, "container_has_command", return_value=True):
            self.s.attach_env_exec(rt, {"cli": "docker", "container": "n-app", "workdir": "/workspace"})
        self.assertEqual(bridge.exec_prefix, ["docker", "exec", "-i", "-w", "/workspace", "n-app"])
        bridge2 = mock.Mock(bin_names=("claude",), label="Claude Code", exec_prefix=None)
        with mock.patch.object(eng, "container_has_command", return_value=False):
            self.s.attach_env_exec(mock.Mock(bridge=bridge2), {"cli": "docker", "container": "n-app", "workdir": "/workspace"})
        self.assertIsNone(bridge2.exec_prefix)
        self.assertIn("not installed in the environment image", self.s.console.status.call_args.args[1])
        bridge3 = mock.Mock(bin_names=("claude",), exec_prefix=None)
        self.s.attach_env_exec(mock.Mock(bridge=bridge3), {"cli": "docker", "container": "a b", "workdir": "/workspace"})
        self.assertIsNone(bridge3.exec_prefix)
        self.s.attach_env_exec(mock.Mock(bridge=None), {"cli": "docker", "container": "x"})  # the API backend: nothing to do

    def test_bridge_runs_through_exec_prefix(self):
        from jade_cli.providers.bridge_base import Backend
        self.assertIsNone(Backend.exec_prefix)


class LogStreamTests(unittest.TestCase):
    def test_stream_batches_cleans_and_ends(self):
        got = []
        done = __import__("threading").Event()

        def emit(lines):
            if lines is None:
                done.set()
            else:
                got.extend(lines)

        code = "import sys\nfor i in range(120):\n    print('app-1  | 2026-01-01T00:00:00Z line %d pw=hunter22' % i)\n"
        s = eng.LogStream([sys.executable, "-c", code], dict(os.environ), ["hunter22"], emit)
        s.start()
        self.assertTrue(done.wait(10))
        self.assertEqual(len(got), 120)
        self.assertNotIn("hunter22", json.dumps(got))
        self.assertEqual(got[0]["service"], "app")

    def test_missing_program_is_a_clear_error(self):
        with self.assertRaises(eng.EnvFail):
            eng.LogStream(["definitely-not-a-program-xyz"], {}, [], lambda x: None).start()


class CliTests(unittest.TestCase):
    def run_cli(self, *argv):
        import io
        from contextlib import redirect_stdout, redirect_stderr
        from jade_cli import app
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = app.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def test_init_and_connect_and_refuse_overwrite(self):
        d, r = tmp()
        with d:
            code, out, _ = self.run_cli("env", "init", "--template", "postgres-redis", "--root", str(r))
            self.assertEqual(code, 0)
            self.assertIn("POSTGRES_PASSWORD", out)
            self.assertEqual(self.run_cli("env", "init", "--template", "node", "--root", str(r))[0], 1)
            self.assertEqual(self.run_cli("env", "init", "--template", "node", "--root", str(r), "--force")[0], 0)
            self.assertEqual(self.run_cli("env", "init", "--root", str(r))[0], 1)
            self.assertEqual(self.run_cli("env", "init", "--template", "cobol", "--root", str(r), "--force")[0], 1)

    def test_status_up_down_logs_exec_with_a_fake_engine(self):
        d, r = tmp()
        with d:
            envs.save(r, {"image": "a:1", "ports": ["3000:3000"], "services": [{"name": "c", "template": "redis"}]})
            ps = json.dumps([{"Name": "n-app", "Service": "app", "Image": "a:1", "State": "running", "Health": "", "ExitCode": 0,
                              "Publishers": [{"URL": "127.0.0.1", "TargetPort": 3000, "PublishedPort": 3000, "Protocol": "tcp"}]}])
            run = Runner({("ps",): (0, ps, ""), ("up",): (0, "", ""), ("down",): (0, "", "")})
            ready = {"ready": True, "active": "docker", "engines": [], "guidance": [], "wsl": None}
            with mock.patch.object(eng, "_run", run), mock.patch.object(eng, "detect", return_value=ready):
                code, out, _ = self.run_cli("env", "status", "--root", str(r))
                self.assertEqual(code, 0)
                self.assertIn("running", out)
                self.assertIn("3000->3000", out)
                code, out, _ = self.run_cli("env", "status", "--json", "--root", str(r))
                self.assertEqual(json.loads(out)["state"], "running")
                self.assertEqual(self.run_cli("env", "up", "--root", str(r))[0], 0)
                self.assertEqual(self.run_cli("env", "down", "--volumes", "--root", str(r))[0], 0)
                self.assertIn("--volumes", [c["argv"] for c in run.calls if "down" in c["argv"]][0])
            calls = []
            with mock.patch.object(eng, "detect", return_value=ready), mock.patch("jade_cli.env_cmd.subprocess.call", lambda argv, **kw: calls.append(argv) or 0), \
                    mock.patch.object(eng, "_run", run):
                self.assertEqual(self.run_cli("env", "logs", "app", "--tail", "5", "--root", str(r))[0], 0)
                self.assertEqual(self.run_cli("env", "exec", "--root", str(r), "--", "app", "echo", "hi")[0], 0)
                self.assertEqual(self.run_cli("env", "exec", "--root", str(r), "--", "ls", "-la")[0], 0)
            self.assertIn("--tail", calls[0])
            self.assertEqual(calls[1][-3:], ["app", "echo", "hi"])
            self.assertEqual(calls[2][-3:], ["app", "ls", "-la"])

    def test_no_engine_exits_2_with_official_links(self):
        d, r = tmp()
        with d:
            envs.save(r, {"image": "a:1"})
            none = {"ready": False, "active": "", "engines": [], "guidance": [{"title": "Install Docker", "text": "do it", "url": "https://docs.docker.com/desktop/"}], "wsl": None}
            with mock.patch.object(eng, "detect", return_value=none):
                code, _, err = self.run_cli("env", "up", "--root", str(r))
            self.assertEqual(code, 2)
            self.assertIn("https://docs.docker.com/desktop/", err)


if __name__ == "__main__":
    unittest.main()
