"""Build AKTA Peak Evaluation on Windows x64. Only named project files enter the installer."""
from pathlib import Path
import argparse
import hashlib
import os
import shutil
import struct
import subprocess
import tempfile
import zipfile

import icons
import runtime
import sample

HERE = Path(__file__).resolve().parent
APP = """app.js index.html style.css AKTA-evaluation.ico catalog78.py column78.py columnmeta78.py
library78.py autobase78.py compact78.py sheet78.py native.py reader.py recordmeta78.py res.py server.py""".split()
MATH = """archive_optics78.py archived_edit.py auto.py bridge.py legacy_grid.py local_baseline78.py
local_detect78.py local_skims78.py local_table78.py native_grid.py skim.py""".split()
WEBVIEW=('https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg',
         'ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74')
WEB_FILES = [
    'build/native/x64/WebView2Loader.dll',
    'lib/net462/Microsoft.Web.WebView2.Core.dll',
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
    'LICENSE.txt', 'NOTICE.txt',
]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, text):
    path.write_text(text, encoding='utf8', newline='\n')


def populate(base):
    root = base / 'payload'
    app = root / 'app'
    math = root / 'tools/math'
    app.mkdir(exist_ok=True, parents=True)
    math.mkdir(exist_ok=True, parents=True)
    runtime.prepare(base)
    with zipfile.ZipFile(runtime.fetch(base, WEBVIEW)) as sdk:
        for part in WEB_FILES:
            (app / Path(part).name).write_bytes(sdk.read(part))
    for name in APP:
        shutil.copyfile(HERE / name, app / name)
    for name in MATH:
        shutil.copyfile(HERE / name, math / name)
    shutil.copyfile(HERE / 'check_grid.py', root / 'tools/check_grid.py')
    shutil.copyfile(HERE.parent / 'LICENSE', root / 'LICENSE.txt')
    shutil.copyfile(HERE.parent / 'THIRD_PARTY.md', root / 'NOTICE.txt')
    (app / sample.NAME).write_bytes(sample.sample())
    icons.build(app)
    ico = (app / 'AKTA-evaluation.ico').read_bytes()
    for i in range(struct.unpack_from('<H', ico, 4)[0]):
        width, height, length, offset = struct.unpack_from('<BB6xII', ico, 6 + 16 * i)
        if width == height == 128:
            png = ico[offset:offset + length]
            if not png.startswith(b'\x89PNG\r\n\x1a\n'):
                raise ValueError('Expected a PNG icon')
            (app / 'assets/akta-evaluation.png').write_bytes(png)
            break
    else:
        raise ValueError('Missing 128 px icon')


def pack(base):
    root = base / 'payload'
    package = base / 'bundle.zip'
    rows = []
    external = {'app/' + Path(x).name for x in WEB_FILES}
    with zipfile.ZipFile(package, 'w', allowZip64=False) as out:
        for path in sorted(root.rglob('*')):
            if not path.is_file():
                continue
            name = path.relative_to(root).as_posix()
            rows.append(f'{sha(path)}  {name}\n')
            if name.startswith('runtime/') or name in external:
                continue
            if path.suffix.lower() not in ('.txt', '.js', '.css', '.html', '.py', '.csv', '.ico', '.png'):
                raise ValueError(name)
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            out.writestr(info, path.read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)
    write(base / 'files.sha256', ''.join(rows))
    tag = sha(package)[:20]
    write(base / 'Bundle.cs', (HERE / 'Bundle.cs').read_text(encoding='utf-8-sig').replace('__HASH__', tag))
    shutil.copyfile(HERE / 'Peak.cs', base / 'Peak.cs')
    csc = Path(os.environ['SystemRoot']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    flags = [
        str(csc), '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
        '/reference:System.dll,System.Core.dll,System.Drawing.dll,System.Windows.Forms.dll,System.IO.Compression.dll',
        '/reference:payload/app/Microsoft.Web.WebView2.Core.dll,payload/app/Microsoft.Web.WebView2.WinForms.dll',
        '/win32icon:payload/app/AKTA-evaluation.ico', '/resource:files.sha256,files.sha256',
        '/out:Peak.exe', 'Peak.cs', 'Bundle.cs',
    ]
    subprocess.run(flags, cwd=base, check=True)
    print('Verified build inputs', len(rows), tag)


def main():
    import Setup
    parser = argparse.ArgumentParser()
    parser.add_argument('--test', action='store_true', help='also exercise isolated setup and removal')
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError('Build without Python optimization flags')
    with tempfile.TemporaryDirectory(prefix='akta-build-') as folder:
        base = Path(folder)
        populate(base)
        pack(base)
        Setup.build(base, base)
        if args.test:
            from verify import verify
            verify(base / 'payload')
            sandbox = base / 'isolated'
            sandbox.mkdir()
            Setup.build(base, sandbox, True)
            Setup.check(base, sandbox)
        target = HERE.parent / 'dist'
        target.mkdir(exist_ok=True)
        archive = target / 'AKTA-Peak-Evaluation-1.0-Windows-x64.zip'
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as out:
            out.write(base / 'Setup.exe', 'AKTA Peak Evaluation 1.0 Setup.exe')
            for name in ['LICENSE', 'THIRD_PARTY.md']:
                out.write(HERE.parent / name, name)
        print(archive, sha(archive))


if __name__ == '__main__':
    main()
