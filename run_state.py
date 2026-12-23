"""
What the daily run leaves behind: one lock while it works, and a log after.

The lock stops two runs from publishing the same issue twice. It names the
process that holds it, because a run whose window is closed (or a PC that
restarts) never removes its file, and a bare file then refused every following
day until someone deleted it by hand.

The log exists because days went missing with nothing to say why (2026-11-18,
11-19, 12-07, 12-10). Each run writes everything it prints to
logs/<date>_<time>.log and one line to logs/history.txt when it starts and when
it ends. A day with no line means the run never started.
"""

import json
import os
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

LOG_DIR = Path(__file__).parent / "logs"
KEEP_LOGS_DAYS = 60
# Longer than any run takes. Past this the process number in a lock may already
# belong to some other program, so it proves nothing.
LOCK_EXPIRES = timedelta(hours=12)

# Google's API errors quote the request URL, key included.
_KEY_RE = re.compile(r"AIza[\w-]{20,}")


# ---------- lock ----------

def _process_alive(pid):
    if os.name != "nt":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True
    # os.kill(pid, 0) ends the process on Windows; ask for its exit code instead.
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.windll.kernel32
    kernel.OpenProcess.restype = wintypes.HANDLE
    handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        code = wintypes.DWORD()
        ok = kernel.GetExitCodeProcess(wintypes.HANDLE(handle), ctypes.byref(code))
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    finally:
        kernel.CloseHandle(wintypes.HANDLE(handle))


def lock_holder(path, now=None, alive=_process_alive):
    """A description of the run holding the lock, or None if nobody does."""
    path = Path(path)
    try:
        started = datetime.fromtimestamp(path.stat().st_mtime)
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    if (now or datetime.now()) - started > LOCK_EXPIRES:
        return None
    try:
        pid = int(json.loads(text)["pid"])
    except (ValueError, KeyError, TypeError):
        return f"started {started:%m-%d %H:%M}"  # written by an older version
    return f"process {pid}, started {started:%m-%d %H:%M}" if alive(pid) else None


def take_lock(path):
    """True once this process holds the lock; False if another run does."""
    path = Path(path)
    if path.exists():
        if lock_holder(path):
            return False
        print("  [.] Removing the lock a run that ended early left behind")
    path.write_text(json.dumps({"pid": os.getpid(), "started": datetime.now().isoformat()}), encoding="utf-8")
    return True


def release_lock(path):
    try:
        Path(path).unlink()
    except OSError:
        pass


# ---------- log ----------

class _Tee:
    """A console stream that also writes to the log. Everything but writing is
    the console's own (encoding, buffer, isatty...)."""

    def __init__(self, stream, log):
        self._stream, self._log = stream, log

    def write(self, text):
        self._stream.write(text)
        try:
            self._log.write(_KEY_RE.sub("<key>", text))
        except (OSError, ValueError):
            pass  # a full disk must not stop the run
        return len(text)

    def flush(self):
        self._stream.flush()
        try:
            self._log.flush()
        except (OSError, ValueError):
            pass

    def __getattr__(self, name):
        return getattr(self._stream, name)


def note(text, folder=LOG_DIR):
    """One line in the history."""
    with open(Path(folder) / "history.txt", "a", encoding="utf-8") as f:
        f.write(f"{datetime.now():%Y-%m-%d %H:%M}  {_KEY_RE.sub('<key>', text)}\n")


def start_log(folder=LOG_DIR):
    """Copy everything printed from here on into a new log file."""
    folder = Path(folder)
    folder.mkdir(exist_ok=True)
    limit = datetime.now() - timedelta(days=KEEP_LOGS_DAYS)
    for old in folder.glob("20*.log"):
        if datetime.fromtimestamp(old.stat().st_mtime) < limit:
            old.unlink()
    path = folder / f"{datetime.now():%Y-%m-%d_%H%M%S}.log"
    log = open(path, "a", encoding="utf-8", buffering=1)
    sys.stdout, sys.stderr = _Tee(sys.stdout, log), _Tee(sys.stderr, log)
    note(f"started ({path.name})", folder)
    return path
