"""Run a synthetic integration and edit test with the same runtime used by the app."""
import os
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile
from time import perf_counter

sys.path.append(str(Path(__file__).resolve().parent))
from sample import sample


def dense(raw):
    header, labels, units, *rows = raw.decode('utf-16').splitlines()
    data = [row.split('\t') for row in rows]
    pairs = [(float(r[1]), float(r[3])) for r in data]
    out = [header, labels, units]
    for j in range(120001):
        k, rem = divmod(j, 50)
        a, b = pairs[k], pairs[min(k + 1, len(pairs) - 1)]
        y, c = [start + (stop - start) * rem / 50 for start, stop in zip(a, b)]
        events = data[j][-2:] if j < 18 else ['', '']
        x = f'{j / 5000:.6f}'
        out.append('\t'.join([x, f'{y:.8f}', x, f'{c:.8f}', *events]))
    return '\r\n'.join(out).encode('utf-16')


def run(server, raw):
    server.bridge.clear_cache()
    opts = dict(mode='morph', width=10, top=2, channel=0, key='x', negative=True,
                start=0, end=24, snap=False, fraction=2, firstFraction78=7,
                path_mm=2, extinction=1)
    t0 = perf_counter()
    doc = server.load(raw, 'Synthetic Peaks.csv')
    t1 = perf_counter()
    doc['id'] = 'check'
    server.opened['check'] = doc
    try:
        first = server.compute(doc, opts)
        t2 = perf_counter()
        repeated = server.compute(doc, opts)
        t3 = perf_counter()
        assert first == repeated
        a, b = first['peaks']
        assert abs(a['apex'] - 10.65) < .03 and abs(b['apex'] - 15.82) < .03
        assert a['right'] < b['left']
        for p in (a, b):
            assert abs(p['amount'] - p['area'] / 200) < 1e-6
            assert abs(p['concentration'] - p['amount'] / (p['right'] - p['left'])) < 1e-6
        edit = dict(opts, ranges=[[p['left'], p['right'], True] for p in (a, b)],
                    edit=dict(kind='left', index=0, value=a['left'] + .08),
                    baseId=first['meta']['baseId'], dragSnap78=False)
        t4 = perf_counter()
        result = server.compute(doc, edit)
        t5 = perf_counter()
        assert result['peaks'][0]['left'] > a['left']
        return [1000 * s for s in [t1-t0, t2-t1, t3-t2, t5-t4]]
    finally:
        server.forget('check')


def verify(root):
    with tempfile.TemporaryDirectory() as home:
        env = dict(os.environ, PEAK_VIEW_ONLY='1', LOCALAPPDATA=home, PEAK_INSTALL_DIR=home)
        subprocess.run([str(root / 'runtime/python.exe'), '-I', '-B', '-X', 'utf8',
                        str(Path(__file__).resolve()), '--worker'], cwd=root, env=env, check=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--worker']:
        from app import server
        raw = sample()
        assert raw == Path('app/Synthetic Peaks.csv').read_bytes()
        run(server, raw)
        data = dense(raw)
        run(server, data)
        times = zip(*(run(server, data) for _ in range(6)))
        for label, values in zip(['Read', 'Integrate', 'Repeat', 'Edit'], times):
            print(f'{label:10} {median(values):8.2f} ms')
    else:
        verify(Path(sys.argv[1]).resolve())
