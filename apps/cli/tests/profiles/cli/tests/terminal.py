"""Linux keyless acceptance driver for the dsh launcher passed by the profile test."""

import errno
import json
import os
from pathlib import Path
import pty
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


def interrupted():
    with subprocess.Popen(
        [*command, "wait"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, cwd=workspace, env=env,
    ) as process:
        try:
            assert select.select([process.stdout], [], [], 30)[0], "no output before interrupt"
            assert process.stdout.read(len(b"interruptible")) == b"interruptible"
            process.send_signal(signal.SIGINT)
            _, stderr = process.communicate(timeout=15)
            assert process.returncode == 130, (process.returncode, stderr)
        finally:
            if process.poll() is None:
                process.kill()


def batch():
    assert "dsh cli" in run("--help").stdout
    version = run("--version").stdout.strip()
    assert version and json.loads(run("--version", "--json").stdout)["text"].strip() == version
    assert run("--", "--cwd", "absent", "--json").stdout.endswith("--cwd absent --json\n")
    assert task("--", "--model", "unknown")["text"].endswith("--model unknown")
    assert task("--cwd=.", "here")["code"] == 0
    assert "prompt" in task(code=2)["error"]
    assert "--unknown" in task("--unknown", code=2)["error"]
    assert task("--model", "wrong:unknown", "task", code=2)["error"]
    assert task("--cwd", "absent", "task", code=2)["error"]
    assert task("--resume", "absent", "task", code=2)["error"]
    assert "DEEPSEEK_API_KEY" in task("credential", code=2)["error"]
    assert "connection reset" in task("failure", code=1)["error"]
    private = run("--json", "--verbose", "redact", code=2)
    assert "fixture-private-value" not in private.stderr + private.stdout
    assert "[redacted]" in json.loads(private.stdout)["error"]
    assert "Approval" in task("ask", code=1)["error"]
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
    result = task("--cwd", workspace.name, "files", cwd=workspace.parent)
    assert str(workspace) in result["text"] and "春天" in result["text"] and "秋天" in result["text"], result
    assert (workspace / "example.txt").read_text() == "秋天"
    assert not (workspace.parent / "example.txt").exists()
    interrupted()


def interactive():
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(workspace)
        os.execvpe(command[0], [*command, "--no-color"], env)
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

    reaped = False
    try:
        assert "DeepSeek Harness CLI" in prompt()
        assert "Reply" not in line("")
        assert "/compact" in line("/help")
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
        assert "cli-" in line("/sessions")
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
        prompt()
        assert "Reply" in line("after interrupt")
        for decision in ("\n", "\x03", "y\n"):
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
        send("\x04")
        while time.monotonic() < deadline:
            child, status = os.waitpid(pid, os.WNOHANG)
            if child:
                reaped = True
                assert os.waitstatus_to_exitcode(status) == 0, status
                return
            if select.select([fd], [], [], 0.1)[0]:
                try:
                    os.read(fd, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
        raise AssertionError("Ctrl+D did not terminate the CLI")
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
    interactive()
    print("Terminal profile passed")
