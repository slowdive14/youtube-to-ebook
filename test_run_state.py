"""
Tests for the daily run's lock and log (run_state.py).

A run whose window was closed used to leave a lock that refused every following
day, and a day that produced nothing left no trace of why.
"""

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta

import run_state
from run_state import lock_holder, note, release_lock, start_log, take_lock


class TestLock:
    def test_taken_once(self, tmp_path):
        lock = tmp_path / "main.lock"
        assert take_lock(lock)
        assert not take_lock(lock)  # this very process holds it
        release_lock(lock)
        assert take_lock(lock)

    def test_a_dead_run_does_not_block_the_next_day(self, tmp_path):
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait()
        lock = tmp_path / "main.lock"
        lock.write_text(json.dumps({"pid": gone.pid}), encoding="utf-8")
        assert lock_holder(lock) is None
        assert take_lock(lock)

    def test_checking_a_process_leaves_it_running(self, tmp_path):
        # os.kill(pid, 0) would end it on Windows.
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            lock = tmp_path / "main.lock"
            lock.write_text(json.dumps({"pid": child.pid}), encoding="utf-8")
            assert str(child.pid) in lock_holder(lock)
            assert child.poll() is None
        finally:
            child.kill()

    def test_an_old_lock_expires_whoever_has_the_number_now(self, tmp_path):
        lock = tmp_path / "main.lock"
        lock.write_text(json.dumps({"pid": os.getpid()}), encoding="utf-8")
        assert lock_holder(lock, now=datetime.now() + timedelta(hours=13)) is None

    def test_a_lock_from_the_older_version_is_honoured_until_it_expires(self, tmp_path):
        lock = tmp_path / "main.lock"
        lock.write_text("2026-12-23 08:58:14", encoding="utf-8")
        assert lock_holder(lock)
        assert lock_holder(lock, now=datetime.now() + timedelta(hours=13)) is None


class TestLog:
    def test_output_goes_to_console_and_file_without_the_key(self, tmp_path, capsys, monkeypatch):
        monkeypatch.setattr(sys, "stdout", sys.stdout)  # restored after the test
        monkeypatch.setattr(sys, "stderr", sys.stderr)
        path = start_log(tmp_path)
        key = "AIza" + "B" * 35
        print(f"안녕 https://x?key={key}&alt=json")
        logged = path.read_text(encoding="utf-8")
        assert "안녕 https://x?key=<key>&alt=json" in logged
        assert "안녕" in capsys.readouterr().out
        assert "started" in (tmp_path / "history.txt").read_text(encoding="utf-8")

    def test_history_adds_lines(self, tmp_path):
        note("started", tmp_path)
        note("done: 3 English, 3 Korean", tmp_path)
        lines = (tmp_path / "history.txt").read_text(encoding="utf-8").splitlines()
        assert len(lines) == 2 and lines[1].endswith("done: 3 English, 3 Korean")

    def test_old_logs_are_dropped(self, tmp_path, monkeypatch):
        monkeypatch.setattr(sys, "stdout", sys.stdout)
        monkeypatch.setattr(sys, "stderr", sys.stderr)
        old = tmp_path / "2026-01-01_070000.log"
        old.write_text("x", encoding="utf-8")
        past = (datetime.now() - timedelta(days=run_state.KEEP_LOGS_DAYS + 1)).timestamp()
        os.utime(old, (past, past))
        start_log(tmp_path)
        assert not old.exists()
