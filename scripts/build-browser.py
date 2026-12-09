"""Build the true browser-only training table from an offline vendor directory."""
from __future__ import annotations

import argparse
import gzip
import hashlib
from io import BytesIO
import json
import os
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
PYODIDE_VERSION = "0.29.3"
PYODIDE_ROOTS = ("pydantic", "pydecimal", "sqlite3", "ssl")
PYODIDE_ASSETS = (
    "pyodide.js", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json",
)
COMPRESS_FOR_SITE = {"pyodide.asm.js", "pyodide.asm.wasm"}
PURE_WHEELS = (
    "annotated_doc-0.0.5-py3-none-any.whl",
    "anyio-4.14.2-py3-none-any.whl",
    "fastapi-0.141.1-py3-none-any.whl",
    "idna-3.19-py3-none-any.whl",
    "pokerkit-0.7.4-py3-none-any.whl",
    "starlette-1.6.0-py3-none-any.whl",
)


def pyodide_files(vendor: Path) -> list[Path]:
    """Only ship the dependency closure requested by the Worker."""
    package = vendor / "package"
    lock = json.loads((package / "pyodide-lock.json").read_text(encoding="utf-8"))
    metadata = json.loads((package / "package.json").read_text(encoding="utf-8"))
    if metadata["version"] != PYODIDE_VERSION:
        raise ValueError(f"Expected Pyodide {PYODIDE_VERSION}")
    files = [package / name for name in PYODIDE_ASSETS]
    packages = {name.replace("_", "-"): value for name, value in lock["packages"].items()}
    todo = list(PYODIDE_ROOTS)
    seen: set[str] = set()
    while todo:
        name = todo.pop().replace("_", "-")
        if name in seen:
            continue
        seen.add(name)
        info = packages[name]
        source = vendor / info["file_name"]
        if hashlib.sha256(source.read_bytes()).hexdigest() != info["sha256"]:
            raise ValueError(f"Hash mismatch for {source.name}")
        files.append(source)
        todo.extend(info["depends"])
    return files


def pack_game(path: Path, vendor: Path) -> None:
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=9) as game:
        for source in sorted((ROOT / "backend" / "app").iterdir()):
            if source.suffix in {".py", ".json"} and source.is_file():
                game.write(source, f"app/{source.name}")
        game.write(ROOT / "frontend" / "src" / "browser" / "bridge.py", "bridge.py")
        for name in PURE_WHEELS:
            with ZipFile(vendor / name) as wheel:
                for member in wheel.infolist():
                    if member.is_dir():
                        continue
                    relative = Path(member.filename)
                    if relative.is_absolute() or ".." in relative.parts or relative.parts[0].endswith(".data"):
                        raise ValueError(f"Unexpected wheel path in {name}: {member.filename}")
                    game.writestr(member.filename, wheel.read(member))


def describe(path: Path, *, mirror: bool | str) -> dict:
    contents = path.read_bytes()
    metadata = {"bytes": len(contents), "sha256": hashlib.sha256(contents).hexdigest(), "mirror": mirror}
    if path.name in COMPRESS_FOR_SITE:
        compressed = path.with_name(path.name + ".gz")
        compressed.write_bytes(gzip.compress(contents, compresslevel=7, mtime=0))
        metadata["compressed"] = compressed.name
    return metadata


def reuse_mirrored_archive(archive: Path, mirror: str) -> None:
    """Reuse the published bytes only when all packaged files are identical."""
    limit = archive.stat().st_size + 64 * 1024
    with urlopen(mirror, timeout=20) as response:
        mirrored_bytes = response.read(limit + 1)
    if len(mirrored_bytes) > limit:
        raise ValueError("The mirrored engine archive is unexpectedly large")
    with ZipFile(archive) as expected, ZipFile(BytesIO(mirrored_bytes)) as mirrored:
        if expected.namelist() != mirrored.namelist() or any(
            entry.file_size != mirrored.getinfo(entry.filename).file_size
            or expected.read(entry) != mirrored.read(entry.filename)
            for entry in expected.infolist()
        ):
            raise ValueError("The mirrored engine archive differs from the packaged source or dependencies")
    archive.write_bytes(mirrored_bytes)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vendor", type=Path, required=True, help="Extracted Pyodide npm package and wheel files")
    parser.add_argument("--game-mirror", help="HTTPS URL for a byte-identical copy of poker-python.zip")
    args = parser.parse_args()
    if args.game_mirror:
        mirror = urlsplit(args.game_mirror)
        if mirror.scheme != "https" or not mirror.hostname or mirror.username or mirror.password or mirror.fragment:
            parser.error("--game-mirror must be an HTTPS asset URL without credentials or a fragment")
    vendor = args.vendor.resolve()
    output = ROOT / "frontend" / "dist-browser"

    files = pyodide_files(vendor)
    for name in PURE_WHEELS:
        if not (vendor / name).is_file():
            raise FileNotFoundError(vendor / name)
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if npm is None:
        raise FileNotFoundError("npm")
    subprocess.run(
        [npm, "--prefix", str(ROOT / "frontend"), "run", "build", "--", "--base", "./", "--outDir", str(output)],
        check=True, env={**os.environ, "VITE_BROWSER_PLAY": "1"},
    )
    runtime = output / "runtime"
    (runtime / "pyodide").mkdir(parents=True, exist_ok=True)
    archive = runtime / "poker-python.zip"
    pack_game(archive, vendor)
    if args.game_mirror:
        reuse_mirrored_archive(archive, args.game_mirror)
    manifest = {archive.name: describe(archive, mirror=args.game_mirror or False)}
    for source in files:
        target = runtime / "pyodide" / source.name
        shutil.copyfile(source, target)
        manifest[source.name] = describe(target, mirror=True)
    bootstrap = {"pyodide": PYODIDE_VERSION, "packages": PYODIDE_ROOTS, "files": manifest}
    worker = (ROOT / "frontend" / "src" / "browser" / "worker.js").read_text(encoding="utf-8")
    (runtime / "worker.js").write_text(
        "const distribution = " + json.dumps(bootstrap, separators=(",", ":")) + ";\n" + worker,
        encoding="utf-8", newline="\n",
    )
    for source in vendor.glob("*LICENSE*"):
        if source.is_file():
            shutil.copyfile(source, runtime / source.name)
    print(f"Built the browser training table in {output}")


if __name__ == "__main__":
    main()
