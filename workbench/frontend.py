"""Build and serve the workbench entry point and its lazy-loaded modules."""
from functools import lru_cache
import hashlib
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "workbench/web"


def _command(destination):
    return [str(ROOT / "node_modules/.bin/esbuild"), "workbench/web/app.jsx",
            "--bundle", "--loader:.webp=file", "--public-path=/", "--asset-names=chunks/[name]-[hash]", "--minify", "--format=esm", "--splitting",
            "--chunk-names=chunks/[name]-[hash]", f"--outdir={destination}"]


def build_web(destination):
    subprocess.run(_command(destination), cwd=ROOT, check=True)


def watch_web(destination):
    return subprocess.Popen([*_command(destination), "--watch"], cwd=ROOT,
                            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)


SPA_ROUTE_RE = re.compile(
    r"^/(?:studio(?:/[a-zA-Z0-9_-]{1,64})?|create|references|styles|film/[a-zA-Z0-9_-]{1,64}|history|usage(?:/(?:job|reference)/[a-zA-Z0-9_-]{1,64})?)/?$"
)


def static_file(static, path):
    files = {"/": WEB / "index.html", "/app.js": static / "app.js", "/app.css": static / "app.css"}
    if path in files:
        return files[path]
    if SPA_ROUTE_RE.fullmatch(path):
        return WEB / "index.html"
    if re.fullmatch(r"/chunks/[a-zA-Z0-9_-]+-[A-Z0-9]{8}\.(js|webp)", path):
        return static / path[1:]
    if re.fullmatch(r"/video-style-stills/[a-z0-9-]+\.webp", path):
        return WEB / path[1:]
    return None


@lru_cache(maxsize=16)
def _digest(path, modified_ns, inode, size):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def frontend_version(static):
    result = {}
    for name, path in (("css", static / "app.css"), ("js", static / "app.js"), ("html", WEB / "index.html")):
        stat = path.stat()
        result[name] = _digest(path, stat.st_mtime_ns, stat.st_ino, stat.st_size)
    return result


if __name__ == "__main__":
    build_web(ROOT / "out/workbench")
