"""Fetch the pinned dependencies required by build-browser.py."""

import argparse
import base64
import hashlib
from io import BytesIO
import json
from pathlib import Path
import runpy
from tarfile import open as open_tar
from urllib.request import urlopen


BUILD = runpy.run_path(str(Path(__file__).with_name('build-browser.py')))
VERSION = BUILD['PYODIDE_VERSION']
PYODIDE_INTEGRITY = '22UBuhOJawj7vKUnS7/F3xK+515LJdjiMAHoCfuS6/PbHiOrSQVnYwDe+2sbVwiOZ3sMMexdXICew6NqOMQGgA=='
RUNTIME = f'https://cdn.jsdelivr.net/pyodide/v{VERSION}/full/'


def get(url):
    with urlopen(url, timeout=60) as response:
        return response.read()


def save_verified(path, url, expected_digest):
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == expected_digest:
        return
    content = get(url)
    if hashlib.sha256(content).hexdigest() != expected_digest:
        raise ValueError(f'SHA-256 mismatch for {path.name}')
    path.write_bytes(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('vendor', type=Path)
    args = parser.parse_args()
    vendor = args.vendor.resolve()
    package = vendor / 'package'
    package.mkdir(parents=True, exist_ok=True)
    archive = get(f'https://registry.npmjs.org/pyodide/-/pyodide-{VERSION}.tgz')
    integrity = base64.b64encode(hashlib.sha512(archive).digest()).decode('ascii')
    if integrity != PYODIDE_INTEGRITY:
        raise ValueError('Pyodide archive differs from the pinned distribution')
    with open_tar(fileobj=BytesIO(archive), mode='r:gz') as bundle:
        for filename in {'package.json', 'pyodide-lock.json', *BUILD['PYODIDE_ASSETS']}:
            with bundle.extractfile(f'package/{filename}') as entry:
                (package / filename).write_bytes(entry.read())

    lock = json.loads((package / 'pyodide-lock.json').read_text(encoding='utf-8'))
    packages = {name.replace('_', '-'): meta for name, meta in lock['packages'].items()}
    todo = list(BUILD['PYODIDE_ROOTS'])
    done = set()
    while todo:
        name = todo.pop().replace('_', '-')
        if name in done:
            continue
        meta = packages[name]
        filename = meta['file_name']
        save_verified(vendor / filename, RUNTIME + filename, meta['sha256'])
        todo.extend(meta['depends'])
        done.add(name)

    for filename in BUILD['PURE_WHEELS']:
        name, version, _ = filename.split('-', 2)
        release = json.loads(get(f'https://pypi.org/pypi/{name}/{version}/json'))
        item = next(asset for asset in release['urls'] if asset['filename'] == filename)
        save_verified(vendor / filename, item['url'], item['digests']['sha256'])

    licenses = {
        'LICENSE-pyodide.txt': f'https://raw.githubusercontent.com/pyodide/pyodide/{VERSION}/LICENSE',
        'LICENSE-python.txt': f'https://raw.githubusercontent.com/python/cpython/v{lock["info"]["python"]}/LICENSE',
    }
    for filename, url in licenses.items():
        (vendor / filename).write_bytes(get(url))
    print(f'Browser dependencies are ready at {vendor}.')


if __name__ == '__main__':
    main()
