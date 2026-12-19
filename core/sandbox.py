"""Hard limits on the sandboxed script run.

devirt runs the *obfuscated script itself* (in the Luau VM, under envlog.luau). A timeout
alone is not a limit: a hostile script can allocate until the machine swaps, or fork until
the session is unusable, and it gets there before the clock runs out. So every child the
harness spawns is put inside caps the kernel enforces:

  Windows  a Job Object: PROCESS_MEMORY (per-process commit), ACTIVE_PROCESS (how many
           processes may exist in the job), KILL_ON_JOB_CLOSE (no orphan left behind).
  POSIX    setrlimit in the child before it execs (RLIMIT_AS for address space) plus
           start_new_session, so a runaway tree is killed as one group.

Applying a cap is best effort on purpose: if the job cannot be created, or the process
cannot be assigned to it (python itself already sitting inside a restrictive job), the run
continues with a printed warning instead of failing - the caps are a safety net around the
timeout, not something the deobfuscation depends on.
"""
from __future__ import annotations

import os
import subprocess
import sys

DEFAULT_MEM_MB = 4096
DEFAULT_PROCS = 32

JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008
JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x00000100
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000


def _positive_int(var: str, default: int, floor: int) -> int:
    raw = (os.environ.get(var) or "").strip()
    if not raw:
        return default
    try:
        return max(floor, int(raw))
    except ValueError:
        print(f"[sandbox] {var}={raw!r} is not a number, using {default}", file=sys.stderr)
        return default


def mem_mb() -> int:
    """0 disables the memory cap (DEOB_SANDBOX_MEM_MB=0) for a run that legitimately needs
    more than the default; megabytes is how a person types it."""
    return _positive_int("DEOB_SANDBOX_MEM_MB", DEFAULT_MEM_MB, 0)


def proc_cap() -> int:
    return _positive_int("DEOB_SANDBOX_PROCS", DEFAULT_PROCS, 1)


def limits_text() -> str:
    m, p = mem_mb(), proc_cap()
    return (f"[sandbox] caps: {'no memory cap' if not m else f'{m} MB per process'}, "
            f"{p} processes per run")


# --------------------------------------------------------------------------- POSIX side

def _apply_rlimits(limit_mb: int) -> None:
    """Runs in the child between fork and exec, so it must not print or raise: a failure
    here kills the child, which is the point - a silently unlimited child is worse."""
    import resource
    if not limit_mb:
        return
    nbytes = limit_mb * 1024 * 1024
    _, hard = resource.getrlimit(resource.RLIMIT_AS)
    target = nbytes if hard == resource.RLIM_INFINITY or nbytes <= hard else hard
    try:
        resource.setrlimit(resource.RLIMIT_AS, (target, target))
    except (OSError, ValueError):
        pass        # the existing cap is already tighter than ours; leave it alone


def popen_kwargs() -> dict:
    """Extra Popen arguments this platform needs. Windows attaches its job to a handle, so
    the process has to exist first and contributes nothing here."""
    if os.name == "nt":
        return {}
    return {"preexec_fn": lambda: _apply_rlimits(mem_mb()), "start_new_session": True}


# -------------------------------------------------------------------------- Windows side

def _job_structures():
    """The struct classes, built once: creating them was costing enough time that a short
    child had already exited before we could attach to it (and a process that has exited
    cannot be assigned - AssignProcessToJobObject answers ERROR_ACCESS_DENIED)."""
    global _STRUCTS
    if _STRUCTS is None:
        import ctypes

        class IO_COUNTERS(ctypes.Structure):
            _fields_ = [("ReadOperationCount", ctypes.c_uint64),
                        ("WriteOperationCount", ctypes.c_uint64),
                        ("OtherOperationCount", ctypes.c_uint64),
                        ("ReadTransferCount", ctypes.c_uint64),
                        ("WriteTransferCount", ctypes.c_uint64),
                        ("OtherTransferCount", ctypes.c_uint64)]

        class BASIC(ctypes.Structure):
            _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64),
                        ("PerJobUserTimeLimit", ctypes.c_int64),
                        ("LimitFlags", ctypes.c_uint32),
                        ("MinimumWorkingSetSize", ctypes.c_size_t),
                        ("MaximumWorkingSetSize", ctypes.c_size_t),
                        ("ActiveProcessLimit", ctypes.c_uint32),
                        ("Affinity", ctypes.c_size_t),
                        ("PriorityClass", ctypes.c_uint32),
                        ("SchedulingClass", ctypes.c_uint32)]

        class EXTENDED(ctypes.Structure):
            _fields_ = [("BasicLimitInformation", BASIC),
                        ("IoInfo", IO_COUNTERS),
                        ("ProcessMemoryLimit", ctypes.c_size_t),
                        ("JobMemoryLimit", ctypes.c_size_t),
                        ("PeakProcessMemoryUsed", ctypes.c_size_t),
                        ("PeakJobMemoryUsed", ctypes.c_size_t)]

        _STRUCTS = EXTENDED
    return _STRUCTS


_STRUCTS = None


class Job:
    """One kernel job object holding the run's processes."""

    def __init__(self, memory_bytes: int, active_processes: int):
        self.handle = None
        self.error = None
        self.kernel32 = None
        if os.name != "nt":
            return
        try:
            import ctypes
            info = _job_structures()()
            flags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if memory_bytes:
                flags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY
                info.ProcessMemoryLimit = memory_bytes
            info.BasicLimitInformation.LimitFlags = flags
            info.BasicLimitInformation.ActiveProcessLimit = active_processes
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            handle = kernel32.CreateJobObjectW(None, None)
            if not handle:
                raise OSError(f"CreateJobObjectW({ctypes.get_last_error()})")
            ok = kernel32.SetInformationJobObject(handle, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                                                  ctypes.byref(info), ctypes.sizeof(info))
            if not ok:
                kernel32.CloseHandle(handle)
                raise OSError(f"SetInformationJobObject({ctypes.get_last_error()})")
            self.kernel32, self.handle = kernel32, handle
        except Exception as e:            # a blocked API must not kill the deobfuscator
            self.error = str(e)

    def assign(self, process_handle) -> bool:
        if self.handle is None:
            return False
        import ctypes
        if not self.kernel32.AssignProcessToJobObject(ctypes.c_void_p(self.handle),
                                                      ctypes.c_void_p(process_handle)):
            self.error = f"AssignProcessToJobObject({ctypes.get_last_error()})"
            return False
        return True

    def close(self) -> None:
        if self.handle is not None:
            import ctypes
            self.kernel32.CloseHandle(ctypes.c_void_p(self.handle))
            self.handle = None


_WARNED: set[str] = set()


def _warn(what: str) -> None:
    if what not in _WARNED:
        _WARNED.add(what)
        print(f"[sandbox] {what}; this run continues on the timeout alone", file=sys.stderr)


_SAID_LIMITS = False


def say_limits() -> None:
    """Say once what the caps are. A limit nobody can see is indistinguishable from no
    limit, and the tracer spawns its child many times per file, so this is printed by the
    first spawn only - the same channel _warn() uses, which is how a run already reaches
    the console through the launcher."""
    global _SAID_LIMITS
    if _SAID_LIMITS:
        return
    _SAID_LIMITS = True
    print(limits_text(), file=sys.stderr, flush=True)


def spawn(cmd: list[str], **popen_kw) -> subprocess.Popen:
    """Popen a sandboxed child with this platform's caps applied.

    The caller still owns stdout/stderr/timeout handling - the caps only bound how much of
    the machine the child can take while it runs. The job is created *before* the child:
    building it costs milliseconds, and a process that has already run to completion by the
    time we ask cannot be assigned any more.
    """
    job = None
    say_limits()
    if os.name == "nt":
        m = mem_mb()
        job = Job(m * 1024 * 1024 if m else 0, proc_cap())
    popen_kw.update(popen_kwargs())
    proc = subprocess.Popen(cmd, **popen_kw)
    if job is None:
        return proc
    if job.handle is None:
        _warn(f"job object unavailable ({job.error})")
    elif proc.poll() is not None:
        job.close()               # it finished before we could attach: nothing left to cap
    elif not job.assign(proc._handle):
        _warn(f"could not attach pid {proc.pid} ({job.error})")
        job.close()
    else:
        proc._deobf_job = job
    return proc


def run(cmd, timeout=None, **popen_kw):
    """Run a child under the same caps, with subprocess.run's result and timeout contract."""
    capture = popen_kw.pop("capture_output", False)
    check = popen_kw.pop("check", False)
    input_data = popen_kw.pop("input", None)
    if input_data is not None:
        if popen_kw.get("stdin") is not None:
            raise ValueError("stdin and input arguments may not both be used")
        popen_kw["stdin"] = subprocess.PIPE
    if capture:
        if popen_kw.get("stdout") is not None or popen_kw.get("stderr") is not None:
            raise ValueError("capture_output and an explicit stdout/stderr are mutually exclusive")
        popen_kw.update(stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    proc = spawn(cmd, **popen_kw)
    try:
        try:
            out, err = proc.communicate(timeout=timeout, input=input_data)
        except subprocess.TimeoutExpired:
            terminate(proc)
            out, err = proc.communicate()
            raise subprocess.TimeoutExpired(cmd, timeout, output=out, stderr=err)
    finally:
        finish(proc)
    result = subprocess.CompletedProcess(cmd, proc.returncode, out, err)
    if check:
        result.check_returncode()
    return result


def terminate(proc: subprocess.Popen) -> None:
    """Kill the child and everything the caps let it start."""
    if os.name == "nt":
        proc.kill()
        return
    import signal
    try:
        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except OSError:
        proc.kill()


def finish(proc: subprocess.Popen) -> None:
    """Release the kernel objects when the run is over; KILL_ON_JOB_CLOSE also reaps a child
    that somehow outlived us."""
    job = getattr(proc, "_deobf_job", None)
    if job is not None:
        job.close()
        proc._deobf_job = None
