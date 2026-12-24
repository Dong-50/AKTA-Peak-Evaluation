"""Portable analysis records and lossless three-header curve exports."""
from array import array
from io import BytesIO, TextIOWrapper
import csv
import hashlib
import json
import math
import struct
import zlib

import numpy as np

_MAGIC = b'AKTA\x1aD\x01\n'
_HEADER = struct.Struct('<8sIII')
_LIMIT = 96 << 20
_META_LIMIT = 64 << 20
_BAD = 'Invalid or damaged compact result.'
_LARGE = 'Result exceeds local size limits.'


def is_packed(blob):
    return bytes(blob[:len(_MAGIC)]) == _MAGIC


def _inflate(raw, size):
    decoder = zlib.decompressobj()
    data = decoder.decompress(raw, size + 1)
    if len(data) != size or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
        raise ValueError(_BAD)
    return data


def _equal(a, b):
    return np.array_equal(a.view('<u8'), b.view('<u8'))


def _scaled(v, mode, factor):
    r = np.rint(v / factor if mode == 'i' else v * factor)
    if np.max(np.abs(r)) > 2**53:
        return None
    integers = r.astype('<i4' if np.max(np.abs(r)) < 2**31 else '<i8')
    restored = integers.astype('<f8')
    if _equal(v, restored * factor if mode == 'i' else restored / factor):
        return integers
    return None


def _encode(v, curve, key):
    # Use a shorter representation only when reconstruction preserves every bit.
    if not np.isfinite(v).all():
        raise ValueError('Non-finite curve data.')
    n = len(v)
    with np.errstate(all='ignore'):
        if key != 'y' and n > 1:
            step = curve.get('step') or float(v[1] - v[0])
            if _equal(v, np.arange(n, dtype='<f8') * step + v[0]):
                return [n, 'grid', float(v[0]), step, 0], b''
        single = v.astype('<f4')
        scale = 1.
        if _equal(v, single.astype('<f8')):
            data = single
        else:
            data = v
            unit = curve.get('amplitudeScale' if key == 'y' else 'volumeScale')
            scales = [('i', unit)] if unit else []
            scales += [('d', 1e6), ('d', 1e9)]
            for mode, factor in scales:
                if n > 512 and _scaled(v[::max(1,n//512)], mode, factor) is None:
                    continue
                integers = _scaled(v, mode, factor)
                if integers is not None:
                    data = integers
                    scale = factor
                    break
    code = data.dtype.str[1:] if data.dtype.kind == 'f' else mode + str(data.itemsize)
    # Delta-code the raw words modulo 2**bits, then group equal byte positions.
    width = data.itemsize
    bits = data.view('<u' + str(width))
    diff = np.empty_like(bits)
    diff[0] = bits[0]
    np.subtract(bits[1:], bits[:-1], out=diff[1:])
    diff[:] = (diff << 1) ^ (0 - (diff >> (8 * width - 1)))
    raw = zlib.compress(diff.view('u1').reshape(-1, width).T.tobytes(), 4)
    return [n, code, scale, None, len(raw)], raw


def _decode(desc, raw):
    n, code, a, b, size = desc
    if not math.isfinite(a):
        raise ValueError(_BAD)
    if code == 'grid':
        if size or not math.isfinite(b):
            raise ValueError(_BAD)
        values = np.arange(n, dtype='<f8') * b + a
    else:
        if code not in ('f4', 'f8', 'i4', 'i8', 'd4', 'd8') or a <= 0 or b is not None:
            raise ValueError(_BAD)
        width = int(code[1])
        raw = _inflate(raw, n * width)
        data = np.frombuffer(raw, 'u1').reshape(width, n).T.copy()
        words = data.view('<u' + code[1]).reshape(-1)
        words[:] = (words >> 1) ^ (0 - (words & 1))
        np.add.accumulate(words, dtype=words.dtype, out=words)
        if code[0] == 'f':
            values = words.view('<' + code).astype('<f8', copy=False)
        else:
            values = words.view('<i' + code[1]).astype('<f8')
            values = values * a if code[0] == 'i' else values / a
    if not np.isfinite(values).all():
        raise ValueError(_BAD)
    return values


def _validate(doc):
    fmt = doc['format']
    curves = doc['curves']
    if fmt not in ('csv','unicorn-result','peds-result') or not isinstance(curves, list):
        raise ValueError(_BAD)
    if not 0 < len(curves) <= 65536 or not any(c['kind']=='signal' for c in curves):
        raise ValueError(_BAD)
    for key in ('uvIndex', 'baselineIndex'):
        if type(doc[key]) is not int or not -1 <= doc[key] < len(curves):
            raise ValueError(_BAD)
    count = 0
    for c in curves:
        n = len(c['x'])
        if c['kind'] not in ('signal', 'event') or not n or len(c['y']) != n:
            raise ValueError(_BAD)
        if c.get('t') is not None and len(c['t']) != n:
            raise ValueError(_BAD)
        if c['kind'] == 'event' and (not all(map(math.isfinite, c['x'])) or
                                      not all(isinstance(s, str) for s in c['y'])):
            raise ValueError(_BAD)
        count += n
    if count > (25_165_824 if fmt=='csv' else 5_000_000):
        raise ValueError(_LARGE)


def pack(doc):
    """Store each distinct numeric vector once. Keep event metadata and table references."""
    _validate(doc)
    curves, blocks, descriptions, seen = [], [], [], {}
    for c in doc['curves']:
        row = c.copy()
        curves.append(row)
        if c['kind'] != 'signal':
            continue
        for key in ('x','y','t'):
            seq = c.get(key)
            if seq is None:
                continue
            values = np.asarray(seq, dtype='<f8')
            if values.ndim != 1:
                raise ValueError(_BAD)
            fingerprint = hashlib.blake2b(values, digest_size=16).digest()
            idx = seen.get(fingerprint)
            if idx is None:
                desc, data = _encode(values, c, key)
                idx = seen[fingerprint] = len(blocks)
                descriptions.append(desc)
                blocks.append(data)
            row[key] = [idx, type(seq) is array]
    header = json.dumps([dict(doc,curves=curves),descriptions], ensure_ascii=False,
                        separators=(',',':'),allow_nan=False).encode('utf8')
    if len(header) > _META_LIMIT:
        raise ValueError(_LARGE)
    zipped = zlib.compress(header, 4)
    size = _HEADER.size + len(zipped) + sum(map(len, blocks))
    if size > _LIMIT:
        raise ValueError(_LARGE)
    first = _HEADER.pack(_MAGIC, len(zipped), len(header), size)
    return b''.join([first,zipped,*blocks])


def _finite(text):
    n = float(text)
    if not math.isfinite(n):
        raise ValueError(_BAD)
    return n


def _read(blob, compact=False):
    view = memoryview(blob)
    magic, packed, size, total = _HEADER.unpack_from(view)
    if magic != _MAGIC or not 0 < size <= _META_LIMIT or total != len(view) or total > _LIMIT:
        raise ValueError(_BAD)
    pos = _HEADER.size + packed
    if pos > total:
        raise ValueError(_BAD)
    header = _inflate(view[_HEADER.size:pos], size)
    doc, descriptions = json.loads(header, parse_float=_finite, parse_constant=_finite)
    curves = doc['curves']
    if not isinstance(curves, list) or not 0 < len(curves) <= 65536 or not isinstance(descriptions, list):
        raise ValueError(_BAD)
    if len(descriptions) > 3 * len(curves):
        raise ValueError(_BAD)
    refs = [[] for _ in descriptions]
    for c in curves:
        if c['kind'] == 'event':
            continue
        if c['kind'] != 'signal':
            raise ValueError(_BAD)
        for key in ('x', 'y', 't'):
            if key=='t' and c.get(key) is None:
                continue
            idx, packed = c[key]
            if type(idx) is not int or not 0 <= idx < len(refs) or type(packed) is not bool:
                raise ValueError(_BAD)
            refs[idx].append((c,key,packed))
    count = lists = 0
    for desc, destinations in zip(descriptions, refs):
        n, _, _, _, length = desc
        if not destinations or type(n) is not int or n < 1 or type(length) is not int or not 0 <= length <= total-pos:
            raise ValueError(_BAD)
        count += n * len(destinations)
        lists += n * sum(not packed for _,_,packed in destinations)
        if count > (50_331_648 if doc['format']=='csv' else 15_000_000) or lists > 15_000_000:
            raise ValueError(_BAD)
        values = _decode(desc, view[pos:pos+length])
        pos += length
        for c,key,packed in destinations:
            if packed:
                out = array('d')
                out.frombytes(memoryview(values).cast('B'))
                c[key] = out
            elif compact and doc['format']=='unicorn-result':
                if __package__:
                    from .native import SignalBuffer
                else:
                    from native import SignalBuffer
                single=desc[1]=='f4'
                buf=SignalBuffer('f' if single else 'd')
                buf.frombytes(memoryview(values.astype('f') if single else values).cast('B'))
                c[key]=buf
            else:
                c[key] = values.tolist()
    if pos != total:
        raise ValueError(_BAD)
    _validate(doc)
    return doc


def unpack(blob, *, compact=False):
    try:
        with np.errstate(all='ignore'):
            return _read(blob, compact)
    except (struct.error, zlib.error, OverflowError, ValueError, RecursionError,
            KeyError, IndexError, AttributeError, TypeError) as exc:
        raise ValueError(_BAD) from exc


def _columns(doc):
    units = {'fraction':'Fraction','injection':'Injection','mark':'Mark','log':'Logbook'}
    labels = []
    for c in doc['curves']:
        unit = c['unit']
        if c['kind'] == 'event' and unit.casefold() not in (
                'event','fraction','injection','mark','logbook','importedlogbook','run log',
                'block','phase','sample','waste'):
            unit = units.get(c['role'], 'Event')
        fields = [v.strip() for v in (c['chrom'], c['name'], c['xunit'], unit)]
        if not all(fields[:3]) or any('\r' in v or '\n' in v or '\0' in v for v in fields):
            raise ValueError('Missing or invalid chromatogram, curve name or axis unit.')
        labels.append(fields)
    return labels


def export_csv(doc):
    """Use the original primary axis and per-channel grid, independent of presentation."""
    from itertools import islice, zip_longest
    _validate(doc)
    curves = doc['curves']
    if doc.get('autoBaseline78'):
        from app.autobase78 import export
        return export(doc)
    labels = _columns(doc)
    columns = []
    for c in curves:
        x = np.asarray(c['x'], dtype='d')
        if not np.isfinite(x).all() or np.any(x[1:] < x[:-1]):
            raise ValueError('Cannot represent a decreasing or invalid axis in CSV.')
        if c['kind'] == 'event':
            if any('\0' in text for text in c['y']):
                raise ValueError('Invalid event label.')
        elif not np.isfinite(np.asarray(c['y'], dtype='d')).all():
            raise ValueError('Non-finite curve data.')
        columns.extend((c['x'], c['y']))
    target = BytesIO()
    target.write(b'\xff\xfe')
    with TextIOWrapper(target, encoding='utf-16-le', newline='') as stream:
        out = csv.writer(stream, delimiter='\t', lineterminator='\r\n')
        for idx in (0, 1):
            out.writerow(v for row in labels for v in (row[idx], ''))
        out.writerow(v for row in labels for v in row[2:])
        rows = zip_longest(*columns, fillvalue='')
        batch = max(1, min(4096, 65536 // len(columns)))
        for _ in range(0, max(map(len, columns)), batch):
            out.writerows(islice(rows, batch))
            stream.flush()
            if target.tell() > _LIMIT:
                raise ValueError('The full curve export exceeds the 96 MiB CSV limit.')
        return target.getvalue()


def verify_csv(doc, data):
    """Check a generated archive with the same reader used by Results."""
    if __package__:
        from . import reader
    else:
        from app import reader
    if not data.startswith(b'\xff\xfe'):
        raise ValueError('Expected a UTF-16LE curve export.')
    if doc.get('format')=='unicorn-result' and '_CUT_TEMP@'.encode('utf-16le') in data[:8192]:
        from app.autobase78 import attach, verify
        candidate=attach(dict(doc,curves=doc['curves'][:],warnings=list(doc.get('warnings',[]))))
        if candidate.get('autoBaseline78'):
            return verify(candidate,data)
    result = reader.parse(data, 'check.csv', compact=True)
    if len(result['curves']) != len(doc['curves']) or _columns(doc) != _columns(result):
        raise ValueError('Curve headers did not round-trip.')
    for a,b in zip(doc['curves'], result['curves']):
        def same(key):
            return _equal(np.asarray(a[key],dtype='<f8'), np.asarray(b[key],dtype='<f8'))
        if (a['kind'] != b['kind'] or not same('x') or
                not (a['y']==b['y'] if a['kind']=='event' else same('y'))):
            raise ValueError('Curve data did not round-trip: ' + a['name'])
    return True
