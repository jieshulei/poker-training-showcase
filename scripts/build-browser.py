"""Build the true browser-only training table from an offline vendor directory."""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
PYODIDE_VERSION = "0.29.3"
PYODIDE_ROOTS = ("pydantic", "pydecimal", "sqlite3", "ssl")
PYODIDE_ASSETS = (
    "pyodide.js", "pyodide.js.map", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json",
)
PURE_WHEELS = (
    "annotated_doc-0.0.5-py3-none-any.whl",
    "anyio-4.14.2-py3-none-any.whl",
    "fastapi-0.141.1-py3-none-any.whl",
    "idna-3.19-py3-none-any.whl",
    "pokerkit-0.7.4-py3-none-any.whl",
    "starlette-1.6.0-py3-none-any.whl",
)


def public_opening() -> str:
    for name in ("POKER_SESSION_DB", "POKER_ISOLATED_SESSIONS", "POKER_DIST", "POKER_ENABLE_DOCS"):
        os.environ.pop(name, None)
    sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "frontend" / "src" / "browser")]
    from bridge import start_browser_game

    table = json.loads(asyncio.run(start_browser_game()))
    opponents = [seat for seat in table["seats"] if not seat["isHero"]]
    if (
        len(opponents) != 8 or any(seat.get("cards") for seat in opponents)
        or table["terminal"] or table["awaiting_setup"] or table["current_actor"] != table["hero_id"]
    ):
        raise ValueError("The public opening must be a nine-seat, unrevealed Hero decision")
    table.pop("table_revision", None)
    table.pop("table_version", None)
    return json.dumps(table, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")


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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vendor", type=Path, required=True, help="Extracted Pyodide npm package and wheel files")
    args = parser.parse_args()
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
        check=True, env={**os.environ, "VITE_BROWSER_PLAY": "1", "POKER_BROWSER_OPENING": public_opening()},
    )
    runtime = output / "runtime"
    (runtime / "pyodide").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "frontend" / "src" / "browser" / "worker.js", runtime / "worker.js")
    pack_game(runtime / "poker-python.zip", vendor)
    for source in files:
        shutil.copyfile(source, runtime / "pyodide" / source.name)
    for source in vendor.glob("*LICENSE*"):
        if source.is_file():
            shutil.copyfile(source, runtime / source.name)
    print(f"Built the browser training table in {output}")


if __name__ == "__main__":
    main()
