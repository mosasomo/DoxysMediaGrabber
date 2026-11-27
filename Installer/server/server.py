"""Local bridge for Doxy's Media Grabber.

The extension POSTs {url, kind, referer, userAgent} to /download and gets a job id
back right away, then polls /status/<id> until the job succeeds or fails.

Security model: the server only listens on 127.0.0.1, sends no CORS headers (so web
pages cannot read responses or send JSON preflight requests), rejects requests whose
Origin is not a browser extension, and never lets a URL choose the save path.
"""
import glob
import ipaddress
import logging
import mimetypes
import os
import re
import socket
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor

from flask import Flask, jsonify, request

VERSION = "1.3.0"

SAVE_PATH = os.environ.get(
    "GRABBER_SAVE_PATH",
    os.path.join(os.path.expanduser("~"), "Pictures", "Grabbedmedia"),
)
PORT = int(os.environ.get("GRABBER_PORT", "5000"))  # extension expects 5000
DIRECT_TIMEOUT = 120      # seconds, whole direct (image) download
YTDLP_TIMEOUT = 30 * 60   # seconds, whole yt-dlp run
JOB_TTL = 60 * 60         # forget finished jobs after an hour
CHUNK = 64 * 1024

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0 Safari/537.36"
)
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp", ".svg", ".jfif"}
MEDIA_EXTS = IMAGE_EXTS | {".mp4", ".webm", ".mov", ".m4v", ".mkv", ".mp3", ".m4a", ".ogg"}
MIME_EXT = {
    "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp",
    "image/avif": ".avif", "image/bmp": ".bmp", "image/svg+xml": ".svg",
    "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
}
WIN_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                *(f"LPT{i}" for i in range(1, 10))}
ALLOWED_ORIGIN_PREFIXES = ("chrome-extension://", "moz-extension://")

app = Flask(__name__)
logging.getLogger("werkzeug").setLevel(logging.WARNING)  # no line per status poll
executor = ThreadPoolExecutor(max_workers=3)
jobs = {}
jobs_lock = threading.Lock()
file_lock = threading.Lock()


# ---------------------------------------------------------------- helpers

def safe_filename(name, fallback_stem):
    """Turn an arbitrary string into a plain Windows-safe file name (no directories)."""
    name = name.replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    stem, ext = os.path.splitext(name)
    if not stem or stem.upper() in WIN_RESERVED:
        stem = f"{fallback_stem}{stem}"
    return stem[:120] + ext[:10]


def reserve_unique_path(filename):
    """Create an empty file with a name that doesn't exist yet and return its path."""
    stem, ext = os.path.splitext(filename)
    with file_lock:
        for i in range(1000):
            candidate = os.path.join(SAVE_PATH, f"{stem} ({i})" + ext if i else filename)
            try:
                with open(candidate, "xb"):
                    return candidate
            except FileExistsError:
                continue
    raise RuntimeError("Could not find a free file name")


def pick_extension(url_path_name, content_type, query):
    ext = os.path.splitext(url_path_name)[1].lower()
    if ext in MEDIA_EXTS:
        return ""  # name already has a good extension
    guessed = MIME_EXT.get(content_type, "")
    if not guessed and content_type.startswith(("image/", "video/")):
        mt = mimetypes.guess_extension(content_type) or ""
        guessed = mt if mt.lower() in MEDIA_EXTS else ""
    if not guessed:
        fmt = (query.get("format") or [""])[0].lower()  # e.g. Twitter ?format=jpg
        guessed = f".{fmt}" if f".{fmt}" in MEDIA_EXTS else ""
    return guessed


def check_public_host(url):
    """Refuse loopback/LAN/link-local targets so web content can't make us probe the local network."""
    host = urllib.parse.urlparse(url).hostname
    if not host:
        raise RuntimeError("URL has no host")
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        raise RuntimeError(f"Could not resolve {host}")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if not ip.is_global:
            raise RuntimeError("Local and private network addresses are not allowed")


class PublicOnlyRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_public_host(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(PublicOnlyRedirects)


def is_direct_media_url(url):
    parsed = urllib.parse.urlparse(url)
    return parsed.scheme == "data" or os.path.splitext(parsed.path)[1].lower() in IMAGE_EXTS


def download_direct(url, referer, user_agent):
    parsed = urllib.parse.urlparse(url)
    headers = {"User-Agent": user_agent or DEFAULT_UA, "Accept": "image/*,video/*,*/*;q=0.8"}
    if referer and parsed.scheme != "data":
        headers["Referer"] = referer
    if parsed.scheme != "data":
        check_public_host(url)
    req = urllib.request.Request(url, headers=headers)
    deadline = time.monotonic() + DIRECT_TIMEOUT

    with OPENER.open(req, timeout=30) as resp:  # raises on HTTP 4xx/5xx
        content_type = resp.headers.get_content_type()
        url_ext = os.path.splitext(parsed.path)[1].lower()
        # Only save media. Generic binary is accepted only when the URL itself says it's media.
        if not (content_type.startswith(("image/", "video/")) or
                (content_type == "application/octet-stream" and url_ext in MEDIA_EXTS)):
            raise RuntimeError(f"Server returned {content_type}, not an image or video")

        if parsed.scheme == "data":
            base = ""
        else:
            base = urllib.parse.unquote(parsed.path).replace("\\", "/").rsplit("/", 1)[-1]
        name = safe_filename(base, f"img_{uuid.uuid4().hex[:6]}")
        name += pick_extension(name, content_type, urllib.parse.parse_qs(parsed.query))

        path = reserve_unique_path(name)
        try:
            with open(path, "wb") as f:
                while chunk := resp.read(CHUNK):
                    if time.monotonic() > deadline:
                        raise TimeoutError("Download took too long")
                    f.write(chunk)
        except BaseException:
            os.remove(path)
            raise
    return path


def find_ffmpeg():
    """ffmpeg lets yt-dlp merge separate video+audio streams (needed for HD on many sites)."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    winget = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet")
    links = os.path.join(winget, "Links", "ffmpeg.exe")
    if os.path.isfile(links):
        return links
    found = sorted(glob.glob(os.path.join(winget, "Packages", "Gyan.FFmpeg*", "*", "bin", "ffmpeg.exe")))
    return found[-1] if found else None


FFMPEG = find_ffmpeg()


def download_ytdlp(url, referer, is_direct_file):
    template = os.path.join(SAVE_PATH, "%(title).80s [%(id)s].%(ext)s")
    cmd = [
        sys.executable, "-m", "yt_dlp",  # the yt-dlp installed next to this server
        "-o", template,
        "--ignore-config",  # a user's yt-dlp config must not change where files go
        "--no-playlist",
        "--no-mtime",
        "--no-warnings",
        "--quiet",
        "--encoding", "utf-8",
        "--print", "after_move:filepath",
    ]
    if FFMPEG:
        cmd += ["--ffmpeg-location", FFMPEG]
    if referer and is_direct_file:
        cmd += ["--add-headers", f"Referer:{referer}"]
    cmd += ["--", url]  # '--' stops a URL from being parsed as an option

    try:
        result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                                errors="replace", timeout=YTDLP_TIMEOUT,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise RuntimeError("yt-dlp timed out")
    if result.returncode != 0:
        lines = [l for l in result.stderr.strip().splitlines() if l.strip()]
        raise RuntimeError(lines[-1] if lines else f"yt-dlp exited with {result.returncode}")
    lines = [l for l in result.stdout.strip().splitlines() if l.strip()]
    return lines[-1] if lines else "(saved)"


def run_job(job_id, url, kind, referer, user_agent):
    try:
        if kind == "image" or (kind != "page" and is_direct_media_url(url)):
            path = download_direct(url, referer, user_agent)
        else:
            check_public_host(url)
            path = download_ytdlp(url, referer, is_direct_file=(kind == "video"))
        print(f"DONE: {path}")
        update = {"status": "success", "file": os.path.basename(path)}
    except Exception as e:  # report every failure back to the extension
        print(f"FAIL: {url}\n      {e}")
        update = {"status": "error", "message": str(e)[:300]}
    with jobs_lock:
        jobs[job_id].update(update, finished=time.time())


def prune_jobs():
    cutoff = time.time() - JOB_TTL
    with jobs_lock:
        for jid in [j for j, v in jobs.items() if v.get("finished", time.time()) < cutoff]:
            del jobs[jid]


# ---------------------------------------------------------------- routes

@app.before_request
def reject_web_pages():
    # Browsers always send Origin on cross-site POSTs; web pages can't fake it.
    origin = request.headers.get("Origin")
    if origin and not origin.startswith(ALLOWED_ORIGIN_PREFIXES):
        return jsonify({"status": "error", "message": "Forbidden origin"}), 403


@app.route("/download", methods=["POST"])
def download_media():
    data = request.get_json(silent=True)  # requires Content-Type: application/json
    if not isinstance(data, dict):
        return jsonify({"status": "error", "message": "Expected a JSON object"}), 400

    url = data.get("url")
    kind = data.get("kind", "page")
    referer = data.get("referer") if isinstance(data.get("referer"), str) else None
    user_agent = data.get("userAgent") if isinstance(data.get("userAgent"), str) else None
    if not isinstance(url, str) or not url:
        return jsonify({"status": "error", "message": "No URL provided"}), 400

    scheme = urllib.parse.urlparse(url).scheme.lower()
    if scheme not in ("http", "https") and not (scheme == "data" and kind == "image"):
        return jsonify({"status": "error", "message": f"Unsupported URL scheme: {scheme or 'none'}"}), 400
    if kind not in ("image", "video", "page"):
        kind = "page"

    prune_jobs()
    job_id = uuid.uuid4().hex
    with jobs_lock:
        jobs[job_id] = {"status": "pending"}
    print(f"\n[QUICK-SAVE] ({kind}) {url[:200]}")
    executor.submit(run_job, job_id, url, kind, referer, user_agent)
    return jsonify({"status": "pending", "id": job_id}), 202


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"app": "doxys-media-grabber", "version": VERSION, "ffmpeg": bool(FFMPEG)})


@app.route("/status/<job_id>", methods=["GET"])
def job_status(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
        job = dict(job) if job else None
    if job is None:
        return jsonify({"status": "error", "message": "Unknown job (server restarted?)"}), 404
    return jsonify(job)


if __name__ == "__main__":
    os.makedirs(SAVE_PATH, exist_ok=True)
    print(f"Media Grabber server {VERSION} on 127.0.0.1:{PORT} -> {SAVE_PATH} (ffmpeg: {FFMPEG or 'not found'})")
    app.run(host="127.0.0.1", port=PORT, threaded=True)
