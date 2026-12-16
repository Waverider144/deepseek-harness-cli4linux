"""Linux keyless acceptance driver for the dsh launcher passed by the profile test."""

import errno
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import subprocess
import sys
import tempfile
import time


def run(*args, data="", code=0, cwd=None):
    result = subprocess.run(
        [*command, *args], input=data, capture_output=True, text=True,
        timeout=30, cwd=cwd or workspace, env=env,
    )
    assert result.returncode == code, (args, result)
    assert "\033" not in result.stdout, result
    return result


def task(*args, **kwargs):
    result = run("--json", *args, **kwargs)
    response = json.loads(result.stdout)
    assert response["code"] == result.returncode, result
    return response


def interrupted(json_output):
    flags = ["--json", "--verbose"] if json_output else []
    with subprocess.Popen(
        [*command, *flags, "wait"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, cwd=workspace, env=env,
    ) as process:
        try:
            stream = process.stderr if json_output else process.stdout
            marker = b"Session      cli-" if json_output else b"interruptible"
            observed = b""
            deadline = time.monotonic() + 30
            while marker not in observed:
                assert select.select([stream], [], [], max(0, deadline - time.monotonic()))[0], observed
                chunk = os.read(stream.fileno(), 8192)
                assert chunk, observed
                observed += chunk
            process.send_signal(signal.SIGINT)
            stdout, stderr = process.communicate(timeout=15)
            assert process.returncode == 130 and b"closed handle" not in stderr, (process.returncode, stderr)
            if json_output:
                response = json.loads(stdout)
                assert response["code"] == 130 and response["error"] == "Interrupted", response
        finally:
            if process.poll() is None:
                process.kill()


def batch():
    help_result = run("--help")
    assert "dsh cli" in help_result.stdout
    assert "DEEPSEEK_API_KEY" in help_result.stdout and "~/.dsh/.env" in help_result.stdout
    assert "did not activate" not in help_result.stderr, help_result.stderr
    readonly_home = root / "ro-home"
    readonly_home.mkdir()
    readonly_home.chmod(0o555)
    try:
        plain_cmd = command[:command.index("--patch")] if "--patch" in command else command
        ro_help = subprocess.run(
            [*plain_cmd, "--help"], capture_output=True, text=True, timeout=15,
            cwd=workspace, env={**env, "DSH_HOME": str(readonly_home)},
        )
        assert ro_help.returncode == 0 and "dsh cli" in ro_help.stdout, ro_help
    finally:
        readonly_home.chmod(0o755)
    think_plain = run("--json", "think")
    assert json.loads(think_plain.stdout)["text"] == "thought-done"
    assert "hidden-cot-step" not in think_plain.stdout and "hidden-cot-step" not in think_plain.stderr
    think_verbose = run("--verbose", "think")
    assert think_verbose.stdout.strip() == "thought-done"
    assert "hidden-cot-step" in think_verbose.stderr
    version = run("--version").stdout.strip()
    assert version and json.loads(run("--version", "--json").stdout)["text"].strip() == version
    assert run("--", "--cwd", "absent", "--json").stdout.endswith("--cwd absent --json\n")
    assert task("--", "--model", "unknown")["text"].endswith("--model unknown")
    assert task("--cwd=.", "here")["code"] == 0
    for invalid in ("--patch", "--patch=", "--dump-config"):
        usage = run(invalid, "--json", code=2)
        assert json.loads(usage.stdout)["code"] == 2 and usage.stderr, usage
    broken = workspace / "invalid.yml"
    broken.write_text("- id: cli-app\n  config:\n    historySize: invalid\n")
    startup = run("--patch", str(broken), "--json", "skip", code=2)
    assert "cli-app" in json.loads(startup.stdout)["error"]
    assert "prompt" in task(code=2)["error"]
    assert "--unknown" in task("--unknown", code=2)["error"]
    assert task("--model", "wrong:unknown", "task", code=2)["error"]
    assert task("--cwd", "absent", "task", code=2)["error"]
    untrusted = workspace / "untrusted"
    untrusted.mkdir()
    (untrusted / ".env").write_text("DSH_PERMISSION_MODE=danger-full-access\n")
    assert task("--cwd", untrusted, "files", code=2)["error"]
    assert not (untrusted / "example.txt").exists()
    assert task("--resume", "absent", "task", code=2)["error"]
    missing = task("credential", code=2)["error"]
    assert "DEEPSEEK_API_KEY" in missing and "~/.dsh/.env" in missing, missing
    assert "connection reset" in task("failure", code=1)["error"]
    private = run("--json", "--verbose", "redact", code=2)
    assert "fixture-private-value" not in private.stderr + private.stdout
    assert "[redacted]" in json.loads(private.stdout)["error"]
    assert "Approval" in task("ask", code=1)["error"]
    deny = workspace / "deny.yml"
    deny.write_text("- id: approval\n  config:\n    policy: never\n")
    denied = run("--patch", deny, "--json", "ask", code=1)
    assert "Approval" in json.loads(denied.stdout)["error"]
    assert not (workspace / "decision.txt").exists()
    assert run(data="只用管道").stdout == "Reply test-model · 只用管道\n"
    first = task("--verbose", "--model", "fixture:other", "分析", data="松树\n🌲")
    expected = Path(__file__).parent / "expected" / "piped-turn.json"
    assert first["sessionId"].startswith("cli-")
    assert dict(first, sessionId="<session>") == json.loads(expected.read_text()), first
    latest = task("--resume", "--", "recall")
    assert latest["sessionId"] == first["sessionId"] and latest["text"] == "remembered"
    assert latest["usage"]["outputTokens"] == 6
    run("separate")
    exact = task("--resume", first["sessionId"], "recall")
    assert exact["text"] == "remembered"
    assert task("--cwd", "..", "--resume", first["sessionId"], "recall", code=2)["error"]
    files = run("--json", "--verbose", "--cwd", workspace.name, "files", cwd=workspace.parent)
    result = json.loads(files.stdout)
    assert "- 春天" in files.stderr and "+ 秋天" in files.stderr and "exit 0" in files.stderr, files
    assert str(workspace) in result["text"] and "春天" in result["text"] and "秋天" in result["text"], result
    assert (workspace / "example.txt").read_text() == "秋天"
    assert not (workspace.parent / "example.txt").exists()
    subprocess.run(["git", "init", "--quiet"], check=True, cwd=workspace, env=env, timeout=10)
    (workspace / "check.cjs").write_text(
        "const fs = require('node:fs')\n"
        "require('node:test')('check the edit', () => {\n"
        "  require('node:assert/strict').equal(fs.readFileSync('example.txt', 'utf8'), '秋天')\n"
        "  fs.writeFileSync('test-ran.txt', 'passed')\n"
        "})\n"
    )
    project = task("project")["text"]
    assert "example.txt" in project and "秋天" in project and "?? example.txt" in project, project
    assert "TEST_RUN_OK" in project and (workspace / "test-ran.txt").read_text() == "passed", project
    assert "offline child finished" in task("delegate")["text"]
    server = Path(__file__).resolve().parents[6] / "packages/mcp/mcp-client/tests/fixture-server.ts"
    mcp = root / "mcp.yml"
    mcp.write_text(
        "- id: mcp-manager\n  config:\n    servers:\n      fixture:\n        transport: stdio\n"
        f"        command: {json.dumps(command[0])}\n        args: [{json.dumps(str(server))}]\n"
    )
    greeting = run("--patch", mcp, "--json", "--verbose", "mcp")
    assert "mcp__fixture__greet" in greeting.stderr and "Hello, 松树!" in json.loads(greeting.stdout)["text"], greeting
    interrupted(False)
    interrupted(True)


def interactive(resume=False, exit_during=None, commands=False):
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(workspace)
        flags = ["--resume"] if resume else ["--no-color"]
        terminal = "xterm-256color" if commands else "dumb"
        os.execvpe(command[0], [*command, *flags], dict(env, TERM=terminal))
    pending = b""
    deadline = time.monotonic() + 60

    def until(text):
        nonlocal pending
        marker = text.encode()
        while marker not in pending:
            assert select.select([fd], [], [], max(0, deadline - time.monotonic()))[0], (text, pending)
            try:
                data = os.read(fd, 65536)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                data = b""
            assert data, (text, pending)
            pending += data
        before, _, pending = pending.partition(marker)
        return before.decode()

    def send(text):
        os.write(fd, text.encode())

    def prompt():
        return until("› ")

    def line(text):
        send(text + "\n")
        return prompt()

    def directories(session_id):
        target = workspace.parent / "另一个 项目"
        target.mkdir()
        assert "No previous directory" in line("cd -")
        assert str(target) in line('cd "../另一个 项目"')
        assert str(target) in line("/pwd")
        assert session_id in line("/status")
        assert "remembered" in line("recall")
        moved = line("files")
        assert str(target) in moved and (target / "example.txt").read_text() == "秋天", moved
        assert "directory" in line("/cd example.txt")
        assert str(target) in line("pwd")
        assert session_id in line("/sessions")
        assert str(workspace) in line("/cd -")
        assert str(target) in line("/cd " + str(target))
        assert str(workspace) in line("cd -")
        assert str(workspace.parent) in line("cd ..")
        send("/cd 项\t")
        until("目 with spaces/")
        assert str(workspace) in line("")
        spaced = workspace.parent / "连续  空格"
        spaced.mkdir()
        # A single keyboard read can include Tab and Enter. The change must
        # wait for completion and must not put the suffix into the next prompt.
        assert str(spaced) in line("cd ../连续\t")
        assert str(spaced) in line("pwd")
        assert str(workspace) in line("cd -")
        assert str(target) in line("/cd ../另一个\\ 项\t")
        assert str(workspace) in line("/cd -")
        assert str(workspace) in line("pwd")
        assert "Reply other · paste\tliteral" in line("paste\tliteral")
        line("cd ../另\t\033\033")
        assert str(workspace) in line("pwd")

    def command_checks(session_id):
        send("/")
        assert "/cd " in until("Tab complete")
        send("pw")
        until("Tab complete")
        send("\033[B")
        until("▸ /pwd")
        assert str(workspace) in line("")
        assert "Finish a turn" in line("/fork")
        assert "Unknown command" in line("/not-a-skill")
        assert "workspace-write" in line("/permissions")
        assert "preset read-only" in line("/permissions read-only")
        assert "Sandbox      read-only" in line("/config")
        assert "allowed preset" in line("/permission danger-full-access")
        assert "preset workspace-write" in line("/approvals workspace-write")
        assert "fixture:reasoning" in line("/models")
        assert "fixture:reasoning" in line("/model reasoning")
        assert "low, high" in line("/effort")
        assert "Available reasoning" in line("/effort unknown")
        assert "Effort  high" in line("/effort high")
        assert "Effort       high" in line("/settings")
        assert "Effort  default" in line("/effort default")
        assert "fixture:test-model" in line("/model test-model")
        assert "No MCP servers" in line("/mcp")
        assert "bash" in line("/tools bash")
        assert "No background jobs" in line("/tasks")
        assert "No subagents" in line("/agents")
        assert "No goal is currently set" in line("/goal")
        assert "/checkone  Check one thing" in line("/skills checkone")
        assert "project skill loaded" in line("/checkone hello")

        staged = line("/diff --staged")
        assert "+original line" in staged and "+edited line" not in staged, staged
        assert "file changed" in line("/diff --stat")
        diff = line("/diff")
        assert "+edited line" in diff and "?? example.txt" in diff, diff
        assert "Use /diff" in line("/diff ; touch injected")
        assert not (workspace / "injected").exists()
        assert "Review the current Git changes" in line("/review focus")
        assert "Create or update AGENTS.md" in line("/init")
        assert "Reply test-model · 计划一下" in line("/plan 计划一下")
        assert "Plan mode off" in line("/plan off")
        assert "Plan mode on" in line("/plan")
        for decision in ("\n", "\033\033", "y\n"):
            send("propose\n")
            assert "# Offline plan" in until("Approve this plan and leave plan mode? [y/N]")
            send(decision)
            output = prompt()
            if decision == "\033\033":
                assert "Interrupted" in output, output
            assert "Plan mode    " + ("off" if decision == "y\n" else "on") in line("/config")

        assert "Reply" in line("松树")
        assert "松树" in line("/history 1")
        assert "128000" in line("/context")
        assert "Title  原会话" in line("/rename 原会话")
        fork_id = re.search(r"cli-fork-[a-f0-9-]{36}", line("/fork")).group()
        assert "remembered" in line("recall")
        assert "Title  分支" in line("/rename 分支")
        assert session_id in line("/switch " + session_id)
        listing = line("/sessions")
        assert "原会话" in listing and "分支" in listing, listing
        assert fork_id in line("/resume " + fork_id[:16])
        assert session_id in line("/resume 2")
        assert fork_id in line("/resume " + fork_id)
        send("/diff --stag\t")
        until("ed")
        assert "original line" in line("")
        send("question\n")
        q_prompt = until("Select [1-2] or type answer:")
        assert "Choose output mode" in q_prompt and "Fast" in q_prompt, q_prompt
        send("2\n")
        assert "Deep" in prompt()
        assert "No pending steering" in line("/steering")
        assert "Reply test-model · 直接引导" in line("/steer 直接引导")
        send("steerable\n")
        until("• bash")
        send("请转向中文\n")
        steered_out = until("Queued steering") + prompt()
        assert "Steering applied" in steered_out and "steered: 请转向中文" in steered_out, steered_out
        send("steerable\n")
        until("• bash")
        send("/steering 改用B方案\n")
        kw_steered = until("Queued steering") + prompt()
        assert "Steering applied" in kw_steered and "steered: 改用B方案" in kw_steered, kw_steered
        send("slow-ask\n")
        until("• bash")
        send("y")
        until("Allow once? [y/N]")
        send("\n")
        isolation_out = prompt()
        assert "declined" in isolation_out and not (workspace / "steer-approval.txt").exists(), isolation_out
        target = workspace.parent / "另一个 项目"
        send("/cd\t../另\t")
        until("一个 项目/")
        assert str(target) in line("")
        assert str(target) in line("/config")
        assert session_id not in line("/sessions")
        assert "remembered" in line("recall")
        return fork_id

    def exercise(session_id):
        assert "Reply" not in line("")
        available = line("/help")
        assert all(name in available for name in ("/cd", "/compact", "/plan", "/feedback", "/goal"))
        expected = Path(__file__).parent / "expected" / "help-cd.txt"
        help_cd = line("/help cd").replace("\r", "")
        body, _, prefix = help_cd.partition("\n")[2].rpartition("\n")
        assert body + "\n" == expected.read_text(), help_cd
        assert "项目 with spaces" in prefix, help_cd
        assert "No compactable history" in line("/compact")
        assert "fixture:test-model" in line("/model")
        assert "Unknown command" in line("/missing")
        assert "workspace-write" in line("/status")
        send("松树\\\n")
        until("… ")
        assert line("第二行").count("Reply test-model") == 1
        assert "remembered" in line("recall")
        send("\033[A\n")
        until("recall")
        assert "remembered" in prompt()
        assert "output" in line("/usage")
        assert "fixture:other" in line("/model other")
        assert "Reply other" in line("next")
        line("/clear")
        assert "remembered" in line("recall")
        directories(session_id)
        listing = line("/sessions")
        assert session_id in listing and "松树" in listing, listing
        assert task("--resume", session_id, "recall", code=1)["error"]
        assert "not found" in line("/resume absent")
        assert "remembered" in line("recall")
        line("/new")
        assert "forgotten" in line("recall")
        line("/new")
        line("/resume")
        assert "forgotten" in line("recall")
        assert "connection reset" in line("failure")
        send("wait\n")
        until("interruptible")
        send("\x03")
        until("Ctrl+C again")
        send("\033")
        until("Esc again")
        send("\033")
        assert "Interrupted" in prompt()
        assert "Reply" in line("after interrupt")
        send("wait\n")
        until("interruptible")
        send("\033\033")
        assert "Interrupted" in prompt()
        assert "forgotten" in line("recall")
        for decision in ("\n", "\033\033", "y\n"):
            send("ask\n")
            question = until("Allow once? [y/N]")
            assert "decision.txt" in question and "danger-full-access" in question, question
            send(decision)
            output = prompt()
            path = workspace / "decision.txt"
            if decision == "y\n":
                assert "granted" in output and path.read_text() == "approved"
            else:
                assert not path.exists()
        send("/stat")
        until("/stat")
        send("\t")
        until("us")
        assert "Workspace" in line("")
        (workspace / "唯一文件.txt").touch()
        send("inspect @唯")
        until("@唯")
        send("\t")
        until("一文件.txt")
        assert "inspect @唯一文件.txt" in line("")
        send("first\\\nsecond\n")
        assert "Reply test-model · first\r\nsecond" in prompt()
        assert "Reply" in line("stored prompt")

    reaped = False
    try:
        welcome = prompt()
        assert "DeepSeek Harness CLI" in welcome and "\x1b[1;36m" not in welcome
        session_id = re.search(r"cli-[a-f0-9-]{36}", welcome).group()
        if commands:
            session_id = command_checks(session_id)
            send("/exit\n")
        elif exit_during:
            if exit_during == "approval":
                send("ask\n")
                until("Allow once? [y/N]")
            if exit_during == "stream":
                send("wait\n")
                until("interruptible")
            if exit_during == "draft":
                send("draft\x03")
                until("Ctrl+C again")
                prompt()
                send(" kept\n")
                assert "Reply test-model · draft kept" in prompt()
            send("\x03\x03")
            until("Ctrl+C again")
        elif resume:
            send("\033[A")
            until("stored prompt")
            assert "Reply" in line("")
            send("/quit\n")
        else:
            exercise(session_id)
            send("\x04")
        while time.monotonic() < deadline:
            child, status = os.waitpid(pid, os.WNOHANG)
            if child:
                reaped = True
                assert os.waitstatus_to_exitcode(status) == 0, status
                return session_id
            if select.select([fd], [], [], 0.1)[0]:
                try:
                    os.read(fd, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
        raise AssertionError("Terminal did not exit")
    finally:
        os.close(fd)
        if not reaped:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)


if not __debug__:
    raise RuntimeError("Run terminal acceptance tests without Python optimization")

command = sys.argv[1:]
with tempfile.TemporaryDirectory(prefix="dsh-terminal-") as temp:
    root = Path(temp).resolve()
    workspace = root / "项目 with spaces"
    workspace.mkdir()
    env = dict(os.environ, DSH_HOME=str(root / "home"), DSH_AGENTS_HOME=str(root / "agents"),
               DSH_TELEMETRY_DISABLED="1", DSH_PERMISSION_MODE="workspace-write", NO_COLOR="1")
    env.pop("DEEPSEEK_API_KEY", None)
    batch()
    previous = interactive()
    interactive(resume=True)
    interactive(exit_during="stream")
    interactive(exit_during="draft")
    assert task("--resume", previous, "recall")["text"] == "remembered"
    interactive(exit_during="approval")
    skill = workspace / ".agents" / "skills" / "checkone"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: checkone\ndescription: Check one thing\n---\n\nFixture skill test.\n")
    changes = workspace / "changes.txt"
    changes.write_text("original line\n")
    subprocess.run(["git", "add", "changes.txt"], check=True, cwd=workspace, env=env, timeout=10)
    changes.write_text("edited line\n")
    branch = interactive(commands=True)
    target = workspace.parent / "另一个 项目"
    assert task("--resume", branch, "recall", code=2)["error"]
    latest = task("--cwd", target, "--resume", "--", "recall")
    assert latest["sessionId"] == branch and latest["text"] == "remembered", latest
    print("Terminal profile passed")
