"""Build the same interactive demo for GitHub Pages and for opening offline."""

import argparse
import base64
import html
import json
import shutil
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "showcase"


def gallery(images):
    if not images:
        return ""
    frames = []
    for name, alt, dimensions in images:
        width, height = dimensions
        frames.append(
            f'<figure><img src="{name}" width="{width}" height="{height}" '
            f'alt="{html.escape(alt)}" loading="lazy"><figcaption>{alt}</figcaption></figure>'
        )
    return '<details><summary>完整训练桌实拍</summary><div class="product-images">' + "".join(frames) + "</div></details>"


def build(template, data, images):
    version = json.loads((ROOT / "backend/app/release.json").read_text(encoding="utf-8"))["version"]
    for name, value in {
        "STYLE": (SOURCE / "demo.css").read_text(encoding="utf-8"),
        "SCRIPT": (SOURCE / "demo.js").read_text(encoding="utf-8"),
        "DATA": data.replace("<", "\\u003c"),
        "GALLERY": gallery(images),
        "VERSION": html.escape(version),
    }.items():
        template = template.replace(f"@@{name}@@", value)
    return template


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path)
    parser.add_argument("offline", type=Path)
    parser.add_argument("--screenshots", type=Path, help="folder with final table-desktop.webp and table-mobile.webp")
    args = parser.parse_args()
    data = args.data.read_text(encoding="utf-8")
    document = (SOURCE / "index.html").read_text(encoding="utf-8")
    sites = []
    embedded = []
    docs = ROOT / "docs"
    if args.screenshots:
        (docs / "assets").mkdir(exist_ok=True)
        for platform, alt, dimensions in [
            ("desktop", "完整训练桌的桌面布局", (1366, 820)),
            ("mobile", "完整训练桌的手机布局", (393, 670)),
        ]:
            name = f"table-{platform}.webp"
            source = args.screenshots / name
            shutil.copyfile(source, docs / "assets" / name)
            sites.append((f"assets/{name}", alt, dimensions))
            data_url = "data:image/webp;base64," + base64.b64encode(source.read_bytes()).decode("ascii")
            embedded.append((data_url, alt, dimensions))
    (docs / "index.html").write_text(build(document, data, sites), encoding="utf-8")
    args.offline.write_text(build(document, data, embedded), encoding="utf-8")


if __name__ == "__main__":
    main()
