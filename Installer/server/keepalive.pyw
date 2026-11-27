"""Runs server.py in the background and restarts it if it stops.

Started at login (no window) by the installer's Run registry entry. Only one copy runs
at a time. On start it also updates yt-dlp, since sites change often and old versions break.
"""
import ctypes
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
LOG_DIR = os.path.join(HERE, "logs")
LOG = os.path.join(LOG_DIR, "server.log")
MAX_LOG = 2 * 1024 * 1024
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

# Console python next to this pythonw, so the server's output can be captured.
PYTHON = os.path.join(os.path.dirname(sys.executable), "python.exe")
if not os.path.isfile(PYTHON):
    PYTHON = sys.executable

log_lock = threading.Lock()


def single_instance():
    kernel32 = ctypes.windll.kernel32
    handle = kernel32.CreateMutexW(None, False, "Local\\DoxysMediaGrabberKeepAlive")
    if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        sys.exit(0)
    return handle  # keep a reference so the mutex lives as long as we do


def write_log(text):
    # Opened per write so the file can be rotated any time (Windows can't rename open files).
    with log_lock:
        try:
            if os.path.getsize(LOG) > MAX_LOG:
                os.replace(LOG, LOG + ".1")
        except OSError:
            pass
        with open(LOG, "a", encoding="utf-8", errors="replace") as f:
            f.write(text)


def log_line(text):
    write_log(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {text}\n")


def update_ytdlp():
    try:
        r = subprocess.run([PYTHON, "-m", "pip", "install", "--upgrade", "--quiet",
                            "--disable-pip-version-check", "yt-dlp"],
                           capture_output=True, text=True, errors="replace",
                           timeout=300, creationflags=NO_WINDOW)
        if r.returncode != 0:
            lines = r.stderr.strip().splitlines()
            log_line("yt-dlp update failed: " + (lines[-1] if lines else "unknown error"))
    except Exception as e:  # offline etc.: keep the installed version
        log_line(f"yt-dlp update skipped: {e}")


def main():
    _mutex = single_instance()
    os.makedirs(LOG_DIR, exist_ok=True)
    log_line("keep-alive started")
    threading.Thread(target=update_ytdlp, daemon=True).start()  # don't delay the server

    delay = 3
    while True:
        started = time.monotonic()
        proc = subprocess.Popen([PYTHON, "-u", os.path.join(HERE, "server.py")], cwd=HERE,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                creationflags=NO_WINDOW, text=True, encoding="utf-8", errors="replace",
                                env={**os.environ, "PYTHONIOENCODING": "utf-8"})  # emoji titles can't crash prints
        for line in proc.stdout:
            write_log(line)
        proc.wait()
        # Crashed right away (e.g. port in use)? Back off so the log doesn't flood.
        delay = 3 if time.monotonic() - started > 30 else min(delay * 2, 60)
        log_line(f"server stopped, restarting in {delay}s")
        time.sleep(delay)


if __name__ == "__main__":
    main()
