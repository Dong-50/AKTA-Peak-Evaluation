"""Filename dates and compact per-session previews."""
from bisect import bisect_left

from datetime import date
from itertools import islice
from math import isfinite
from unicodedata import normalize
import csv

from pathlib import Path

import re

_FOLDER_MONTH = re.compile(r'((?:19|20)\d{2})(?:[-_.年](\d{1,2})|(\d{2}))月?')
_FULL_DATE = re.compile(
    r'(?<!\d)((?:19|20)\d{2})(?:[-_.年](\d{1,2})[-_.月](\d{1,2})'
    r'|[-_.年]?(\d{2})[-_.月]?(\d{2}))(?!\d)')
_SHORT_DATE = re.compile(r'(?<!\d)(\d{2})(\d{2})(\d{2})(?!\d)')
_PARTIAL_DATE = re.compile(
    r'(?<!\d)(\d{1,2})月(\d{1,2})(?!\d)[日号]?'
    r'|(?<![a-zA-Z\d.])(\d{1,2})\.(\d{1,2})(?![a-zA-Z\d.])'
    r'|(?<![\d.月])(\d{1,2})[日号]')
_PH_PREFIX = re.compile(r'pH\s*[:=_-]?\s*$', re.I)
_UNIT_SUFFIX = re.compile(
    r'\s*(?:[%°]|(?:[munμ]?(?:g|mol|m|l)|mAU|mS|bar|psi|pH)(?![a-z]))', re.I)

def _folder_month(relative):
    for folder in relative.parts[:-1]:
        m = _FOLDER_MONTH.fullmatch(normalize('NFKC', folder))
        if m:
            mm = int(m[2] or m[3])
            if 1 <= mm <= 12:
                return f'{m[1]}{mm:02}'
    return ''

def _calendar_day(y, m, d):
    try:
        return date(int(y), int(m), int(d)).strftime('%Y%m%d')
    except ValueError:
        return ''

def date_parts(relative):
    """Return YYYYMM, YYYYMMDD, using an empty string for an unknown value.

    Day groups always come from the filename. A month directory can supply
    missing context, but neither filesystem clocks nor CSV contents are used.
    """
    relative = Path(relative)
    stem = normalize('NFKC', relative.stem)
    folder = _folder_month(relative)
    days = [_calendar_day(y, m or mm, d or dd)
            for y, m, d, mm, dd in _FULL_DATE.findall(stem)]
    if not days:
        for yy, mm, dd in _SHORT_DATE.findall(stem):
            year = folder[:4] if folder[2:4] == yy else '20' + yy
            day = _calendar_day(year, mm, dd)
            if day:
                days.append(day)
    if not days and folder:
        for match in _PARTIAL_DATE.finditer(stem):
            m, d, dot_m, dot_d, bare = match.groups()
            if dot_m and (_PH_PREFIX.search(stem, 0, match.start()) or
                          _UNIT_SUFFIX.match(stem, match.end())):
                continue
            month = m or dot_m or folder[4:]
            if int(month) == int(folder[4:]):
                days.append(_calendar_day(folder[:4], month, d or dot_d or bare))
    day = days[0] if len(days) == 1 else ''
    return day[:6] or folder, day

def month_for(relative, info=None):
    """Compatibility for archive tools. Timestamps are deliberately ignored."""
    return date_parts(relative)[0]

def _uv_thumbnail(curve):
    """Return screen coordinates only. Keep narrow maxima and minima in scan order."""
    xs, ys = curve['x'], curve['y']
    arrays = hasattr(ys, 'argmin')
    x0, x1 = float(xs[0]), float(xs[-1])
    y0, y1 = (float(ys.min()), float(ys.max())) if arrays else (min(ys), max(ys))
    dx, dy = x1 - x0, y1 - y0
    if dx <= 0 or not isfinite(dx) or not isfinite(dy):
        return {'status': 'invalid'}
    if not dy:
        pad = max(.1, abs(y0) * .01)
        y0, y1 = y0 - pad, y1 + pad
        dy = y1 - y0
    if not isfinite(dy) or not isfinite(y0) or not isfinite(y1):
        return {'status': 'invalid'}

    columns, start = [], 0
    for col in range(384):
        stop = (bisect_left(xs, x0 + dx * ((col + 1) / 384), start)
                if col < 383 else len(xs))
        if stop == start:
            continue
        group = ys[start:stop]
        if arrays:
            i, j = sorted((group.argmin(), group.argmax()))
            low, high = float(group[i]), float(group[j])
        else:
            low, high = min(group), max(group)
            if group.index(high) < group.index(low):
                low, high = high, low
        columns.append([col, round((low - y0) / dy * 255), round((high - y0) / dy * 255)])
        start = stop
    return dict(status='ok', bounds=[x0, x1, y0, y1], columns=columns,
                xunit=curve['xunit'][:16], yunit=curve['unit'][:16])

def _dense_thumbnail(raw, stale):
    """Read rectangular exports in bounded blocks, retaining only the preferred UV."""
    import numpy as np
    from app import reader

    rows, _, curves, _, sep, _, _ = reader._csv_header(raw)
    signals = [i for i, c in enumerate(curves) if c['kind'] == 'signal']
    uv = min((i for i in signals if curves[i]['role'] == 'uv'),
             key=lambda i: reader._uv_order(curves[i]), default=None)
    if uv is None:
        return None
    trace = curves[uv]
    last = {}
    field_limit = csv.field_size_limit()
    blocksize = max(1, min(32768, (8 << 20) // (64 * len(curves))))
    while lines := list(islice(rows, blocksize)):
        if stale():
            return {'status': 'superseded'}
        try:
            for line in lines:
                if '"' in line or len(line) > field_limit:
                    next(csv.reader([line], delimiter=sep, strict=True))
        except csv.Error:
            return None
        tail = lines[-1].rstrip('\r\n').split(sep)
        if len(tail) != 2 * len(curves):
            return None
        fields = []
        for i, curve in enumerate(curves):
            if curve['kind'] == 'event':
                fields.extend(('S32', 'S1'))
            elif not tail[2*i]:
                fields.extend(('S32', 'S32'))
            else:
                fields.extend(('f8', 'f8'))
        dtype = np.dtype([('f'+str(j), fmt) for j, fmt in enumerate(fields)])
        block = np.loadtxt(lines, dtype=dtype, delimiter=sep, comments=None,
                           quotechar='"', encoding='utf-8', ndmin=1)
        for i, curve in enumerate(curves):
            x, y = block['f'+str(2*i)], block['f'+str(2*i+1)]
            event = curve['kind'] == 'event'
            if x.dtype.kind == 'S':
                missing = x == b''
                if np.any(missing & (y != b'')):
                    return None
                x = x[~missing]
                if not x.size:
                    continue
                if np.any(np.char.str_len(x) >= 32):
                    return None
                x = x.astype('f8')
                if not event:
                    y = y[~missing]
                    if np.any(np.char.str_len(y) >= 32):
                        return None
                    y = y.astype('f8')
            if not event and not np.isfinite(y).all():
                return None
            if (not x.size or not np.isfinite(x).all() or (x[1:] < x[:-1]).any()
                    or (i in last and x[0] < last[i])):
                return None
            last[i] = x[-1]
            if i == uv:
                trace['x'].append(x.copy())
                trace['y'].append(y.copy())
    if not trace['x']:
        return None
    trace['x'] = np.concatenate(trace['x'])
    trace['y'] = np.concatenate(trace['y'])
    return _uv_thumbnail(trace)

def _preview_data(raw, name, stale):
    from app import reader

    if len(raw) >= 65536:
        try:
            thumb = _dense_thumbnail(raw, stale)
            if thumb is not None:
                return thumb
        except (ImportError, ValueError, TypeError, OverflowError):
            pass
    if stale():
        return {'status': 'superseded'}
    try:
        result = reader.parse(raw, name)
    except (ValueError, OverflowError):
        return {'status': 'invalid'}
    index = result['uvIndex']
    if index < 0:
        return {'status': 'no_uv'}
    return _uv_thumbnail(result['curves'][index])

