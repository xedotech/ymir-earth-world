"""Assemble a Windows x64 preview from a locked environment and a built web client."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SDK_VERSION = "1.0.4370.26"
SDK_HASH = "1c0dacac84b70109b3fd42f90c53a0ba942abc3a87590d7a4e0ccd86e4a06cf4"
SDK_URL = ("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/"
           f"{SDK_VERSION}/microsoft.web.webview2.{SDK_VERSION}.nupkg")


def sha256(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def install_sdk(dest):
    cache = Path(os.environ["LOCALAPPDATA"]) / "YmirBuildCache" / f"webview2-{SDK_VERSION}"
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / "webview.zip"
    if not archive.is_file() or sha256(archive) != SDK_HASH:
        urllib.request.urlretrieve(SDK_URL, archive)
    if sha256(archive) != SDK_HASH:
        raise ValueError("Unexpected WebView2 package digest")
    with zipfile.ZipFile(archive) as files:
        for name in ("lib/net462/Microsoft.Web.WebView2.Core.dll",
                     "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
                     "runtimes/win-x64/native/WebView2Loader.dll", "LICENSE.txt", "NOTICE.txt"):
            target = name if name.endswith(".dll") else "WebView2-" + name
            (dest / Path(target).name).write_bytes(files.read(name))


def install_runtime(dest):
    base = Path(sys.base_prefix)
    runtime = dest / "runtime"
    runtime.mkdir()
    for file in [base / "python.exe", base / "LICENSE.txt", *base.glob("*.dll")]:
        shutil.copy2(file, runtime)
    for directory in ("DLLs", "Lib"):
        shutil.copytree(base / directory, runtime / directory,
                        ignore=shutil.ignore_patterns("site-packages", "__pycache__", "*.pyc"))
    lock = dest / "requirements.txt"
    subprocess.run(["uv", "export", "--locked", "--no-dev", "--no-emit-project",
                    "--no-header", "--quiet", "--output-file", lock], cwd=ROOT, check=True)
    subprocess.run(["uv", "pip", "install", "--python", sys.executable, "--require-hashes",
                    "--target", runtime / "Lib/site-packages", "--link-mode", "copy",
                    "-r", lock], cwd=ROOT, check=True)


def build(dest):
    if sys.platform != "win32" or sys.maxsize <= 2**32 or sys.version_info[:2] != (3, 11):
        raise RuntimeError("Use Windows x64 Python 3.11")
    if not (ROOT / "web/dist/index.html").is_file():
        raise RuntimeError("Run npm run check in web first")
    dest.mkdir(parents=True, exist_ok=False)
    install_sdk(dest)
    install_runtime(dest)
    assemble(dest)


def assemble(dest):
    shutil.copytree(ROOT / "web/dist", dest / "web/dist")
    shutil.copytree(ROOT / "src/ymir", dest / "src/ymir",
                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "*.local.*"))
    for name in ("server.py", "README.txt"):
        shutil.copy2(ROOT / "desktop" / name, dest)
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run([csc, "/nologo", "/target:winexe", "/platform:x64", "/optimize+",
                    "/out:Ymir World.exe", "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
                    "/r:Microsoft.Web.WebView2.Core.dll", "/r:Microsoft.Web.WebView2.WinForms.dll",
                    ROOT / "desktop/YmirWorld.cs"], cwd=dest, check=True)
    manifest = {"python": sys.version, "webview2_sdk": SDK_VERSION,
                "uv_lock_sha256": sha256(ROOT / "uv.lock"),
                "npm_lock_sha256": sha256(ROOT / "web/package-lock.json"),
                "files": {p.relative_to(dest).as_posix(): sha256(p)
                          for p in sorted(dest.rglob("*")) if p.is_file()}}
    (dest / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Built {dest} with {len(manifest['files'])} files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path, help="A new, empty destination path")
    build(parser.parse_args().destination.resolve())
