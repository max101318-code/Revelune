#!/usr/bin/env python3
"""Self-running tests for core/sandbox.py - the caps on the script the tracer executes.

The point of these tests is that a cap which is not *attached* is worse than no cap,
because it reads as protection. So every test asks the child process what actually happened
to it, on both platforms, instead of trusting that the call returned without raising.
"""
from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE = ROOT / "core"
IS_WINDOWS = os.name == "nt"
CAP_MB = 1536
GREEDY = 6 * 1024 ** 3          # 6 GB: over any cap we set here, under a normal machine


def load():
    spec = importlib.util.spec_from_file_location("deob_sandbox", CORE / "sandbox.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run_child(code: str, cap_mb: int = CAP_MB) -> subprocess.Popen:
    m = load()
    old = os.environ.get("DEOB_SANDBOX_MEM_MB")
    os.environ["DEOB_SANDBOX_MEM_MB"] = str(cap_mb)
    try:
        proc = m.spawn([sys.executable, "-c", code], stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE)
    finally:
        if old is None:
            os.environ.pop("DEOB_SANDBOX_MEM_MB", None)
        else:
            os.environ["DEOB_SANDBOX_MEM_MB"] = old
    out, err = proc.communicate(timeout=120)
    proc._captured = (out, err)
    if IS_WINDOWS:
        assert getattr(proc, "_deobf_job", None) is not None, \
            "the job object never attached: the cap was decoration"
        assert proc._deobf_job.handle, proc._deobf_job.error
        m.finish(proc)
    return proc


def t_the_run_says_what_the_caps_are_and_only_says_it_once():
    """A limit nobody can see is indistinguishable from no limit. The child spawner has to
    state the numbers on its first spawn - and not shout them once per trace round."""
    import io
    import contextlib
    m = load()
    old = os.environ.get("DEOB_SANDBOX_MEM_MB")
    os.environ["DEOB_SANDBOX_MEM_MB"] = "777"
    buf = io.StringIO()
    try:
        with contextlib.redirect_stderr(buf):
            for _ in range(3):
                p = m.spawn([sys.executable, "-c", "print(1)"], stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
                p.communicate(timeout=120)
                m.finish(p)
    finally:
        if old is None:
            os.environ.pop("DEOB_SANDBOX_MEM_MB", None)
        else:
            os.environ["DEOB_SANDBOX_MEM_MB"] = old
    said = [l for l in buf.getvalue().splitlines() if l.startswith("[sandbox] caps:")]
    assert len(said) == 1, f"the caps were stated {len(said)} times for 3 children: {said}"
    assert "777 MB per process" in said[0], said[0]
    assert "processes per run" in said[0], said[0]


def t_the_cap_reaches_the_child():
    """Ask the child what limits it actually has, instead of assuming the parent's call
    changed anything."""
    if IS_WINDOWS:
        # a job is a kernel object, not an env var: prove it by making the child exceed it
        code = (f"b = bytearray({GREEDY}); print('allocated', len(b))")
        proc = run_child(code, cap_mb=256)
        assert proc.returncode != 0, (proc.returncode, proc._captured)
        assert b"allocated" not in proc._captured[0], proc._captured
        assert (b"MemoryError" in proc._captured[1] or proc.returncode < 0), proc._captured[1][:400]
    else:
        import resource
        code = ("import os,resource;"
                f"print(resource.getrlimit(resource.RLIMIT_AS)[0]);"
                "print(os.getpgid(0)==os.getpid())")
        proc = run_child(code)
        out = proc._captured[0].decode().split()
        assert proc.returncode == 0, proc._captured
        assert int(out[0]) == CAP_MB * 1024 * 1024, out
        assert out[1] == "True", f"start_new_session did not engage: {out}"


def t_a_child_under_the_cap_still_runs():
    """The control. Without it, t_the_cap_reaches_the_child could be 'passing' because the
    spawn is broken for every child, not because the cap bit."""
    code = f"b = bytearray({64 * 1024 * 1024}); print('ok', len(b))"
    proc = run_child(code, cap_mb=CAP_MB)
    assert proc.returncode == 0, (proc.returncode, proc._captured)
    assert b"ok 67108864" in proc._captured[0], proc._captured


def t_an_exceeding_allocation_is_refused_not_swallowed():
    code = (f"try:\n"
            f"    b = bytearray({GREEDY})\n"
            f"    print('got', len(b))\n"
            f"except MemoryError:\n"
            f"    print('refused')")
    proc = run_child(code, cap_mb=256)
    out = proc._captured[0]
    assert b"refused" in out or proc.returncode != 0, (out, proc._captured[1], proc.returncode)
    assert b"got 6442450944" not in out, out


def t_the_cap_attaches_on_a_cold_start():
    """A brand-new interpreter pays for ctypes and the struct classes on its first job.
    That used to happen *between* spawning the child and assigning it, and a process that
    already exited cannot be assigned (ERROR_ACCESS_DENIED) - so the first short run of a
    batch silently got no cap at all. The job is built before the child now."""
    probe = ("import os, sys\n"
             f"sys.path.insert(0, os.path.join({str(ROOT)!r}, 'core'))\n"
             "import subprocess, sandbox\n"
             "p = sandbox.spawn([sys.executable, '-c', 'print(1)'], stdout=subprocess.PIPE,\n"
             "                  stderr=subprocess.PIPE)\n"
             "attached = getattr(p, '_deobf_job', None) is not None\n"
             "out = p.communicate()[0]\n"
             "if os.name == 'nt':\n"
             "    print('ATTACHED' if attached else 'MISSING')\n"
             "    sandbox.finish(p)\n"
             "else:\n"
             "    print('ATTACHED')\n")
    with tempfile.TemporaryDirectory() as d:
        script = Path(d) / "cold.py"
        script.write_text(probe, encoding="utf-8")
        r = subprocess.run([sys.executable, str(script)], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=120, cwd=str(ROOT))
    assert "job object unavailable" not in r.stderr and "could not attach" not in r.stderr, r.stderr
    assert "ATTACHED" in r.stdout, (r.stdout, r.stderr)
    assert "MISSING" not in r.stdout, (r.stdout, r.stderr)


def t_zero_disables_the_memory_cap_and_is_said_out_loud():
    m = load()
    old = os.environ.get("DEOB_SANDBOX_MEM_MB")
    try:
        os.environ["DEOB_SANDBOX_MEM_MB"] = "0"
        assert m.mem_mb() == 0
        assert "no memory cap" in m.limits_text(), m.limits_text()
        os.environ["DEOB_SANDBOX_MEM_MB"] = "banana"
        assert m.mem_mb() == m.DEFAULT_MEM_MB
    finally:
        if old is None:
            os.environ.pop("DEOB_SANDBOX_MEM_MB", None)
        else:
            os.environ["DEOB_SANDBOX_MEM_MB"] = old


def t_the_default_caps_are_not_stupidly_tight():
    """A cap that fires on normal work is a regression disguised as security: the Luraph v15
    samples legitimately want hundreds of MB while tracing."""
    m = load()
    assert m.DEFAULT_MEM_MB >= 2048, m.DEFAULT_MEM_MB
    assert m.proc_cap() >= 1, m.proc_cap()
    text = m.limits_text()
    assert "MB per process" in text and "processes per run" in text, text


def t_terminate_finishes_the_run():
    """The watchdog path: a spinning child has to die, the kernel object has to be
    released, and anything it started has to go with it - otherwise a long batch leaks a
    job handle (and a live process) per file."""
    m = load()
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "grand.txt"
        grand = Path(d) / "grand.py"
        grand.write_text("import time\n"
                         f"open({str(marker)!r}, 'w').write('started')\n"
                         "time.sleep(4)\n"
                         f"open({str(marker)!r}, 'w').write('finished')\n", encoding="utf-8")
        child = Path(d) / "child.py"
        child.write_text("import subprocess, sys, time\n"
                         f"g = subprocess.Popen([sys.executable, {str(grand)!r}])\n"
                         "print(g.pid, flush=True)\n"
                         "time.sleep(60)\n", encoding="utf-8")
        proc = m.spawn([sys.executable, str(child)], stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE)
        try:
            pid_line = proc.stdout.readline().decode().strip()
            assert pid_line.isdigit(), pid_line
            time.sleep(0.6)
            assert marker.read_text() == "started", "the grandchild never started; the test proved nothing"
            m.terminate(proc)
            proc.wait(timeout=30)
        finally:
            m.finish(proc)
        assert proc.poll() is not None, "the child survived terminate()"
        time.sleep(5)          # past the grandchild's own 4 second sleep
        assert marker.read_text() == "started", \
            "a grandchild outlived the run - the tree was not killed"


def t_harness_routes_its_children_through_the_caps():
    """The unit test above proves sandbox.py works; this proves the tracer uses it. A cap
    that nothing calls is the failure mode that hid the old unbounded run."""
    text = (CORE / "harness.py").read_text(encoding="utf-8")
    assert "import sandbox" in text
    assert text.count("sandbox.spawn(") >= 2, "one of the two luau children is still uncapped"
    assert "subprocess.Popen(" not in text, "a bare Popen is an uncapped child"
    assert "sandbox.terminate(" in text and "sandbox.finish(" in text


def t_run_helper_captures_output_and_attaches_the_cap():
    m = load()
    original = m.spawn
    attached = []
    def watched(*args, **kwargs):
        proc = original(*args, **kwargs)
        attached.append(getattr(proc, "_deobf_job", None) is not None)
        return proc
    m.spawn = watched
    try:
        result = m.run([sys.executable, "-c", "print('capped')"],
                       capture_output=True, text=True, timeout=30)
    finally:
        m.spawn = original
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "capped", result.stdout
    if IS_WINDOWS:
        assert attached == [True], attached


def t_run_helper_forwards_stdin_without_losing_the_cap():
    m = load()
    result = m.run([sys.executable, "-c", "import sys;print(sys.stdin.read().strip())"],
                   input=b"capped stdin", capture_output=True, timeout=30)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == b"capped stdin", result.stdout


def t_run_helper_timeout_kills_the_child_tree():
    m = load()
    with tempfile.TemporaryDirectory() as d:
        marker = Path(d) / "late.txt"
        code = ("import subprocess,sys,time\n"
                f"subprocess.Popen([sys.executable, '-c', \"import time;time.sleep(1);open({str(marker)!r}, 'w').write('late')\"])\n"
                "time.sleep(10)\n")
        try:
            m.run([sys.executable, "-c", code], capture_output=True, timeout=0.3)
            raise AssertionError("the runaway child was not timed out")
        except subprocess.TimeoutExpired:
            pass
        time.sleep(1.2)
        assert not marker.exists(), "a grandchild outlived the timed-out external tool"


def t_external_tools_route_through_the_caps():
    text = (ROOT / "auto-decompile.py").read_text(encoding="utf-8")
    assert "return _SANDBOX_MODULE.run(argv, **kwargs)" in text
    assert "r = capped_external_run(argv" in text
    assert "subprocess.run(argv" not in text, "an external tool still bypasses the kernel caps"


def main():
    tests = [v for k, v in sorted(globals().items()) if k.startswith("t_")]
    for fn in tests:
        fn()
        print(f"  PASS {fn.__name__}")
    print(f"{len(tests)} tests passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
