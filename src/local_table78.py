"""Local fixed-boundary peak measurements. Requires only Python and NumPy.

Coordinates are on the caller's integration axis. All limits are inclusive
sample indices. Detection, baseline fitting and normalization are upstream.
See local_table78.md for field conventions and reproducible comparisons.
"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from math import floor, isfinite, sqrt
from operator import index
from struct import Struct

import numpy as np

_FLOAT = Struct("<f")
_NA = float(np.finfo(np.float32).max)
_BOUNDARIES = ("BaseLine", "DropLine", "Skim", "SkimDrop")

def _single(v):
    return _FLOAT.unpack(_FLOAT.pack(v))[0]

def _output(v):
    """Keep missing values JSON-safe, including overflow in derived metrics."""
    if v is None or not abs(v) < _NA:
        return None
    rounded = _single(v)
    return rounded if abs(rounded) < _NA else None

def _scalar(v):
    if isinstance(v, (bool, np.bool_)):
        raise ValueError("需要有限数值。")
    try:
        value = float(v)
    except (OverflowError, TypeError, ValueError) as exc:
        raise ValueError("需要有限数值。") from exc
    if not isfinite(value) or abs(value) > 1e30:
        raise ValueError("信号或参数不是可接受的有限数。")
    return value

def _column(v, dtype):
    data = np.asarray(v, dtype=dtype)
    if data.ndim != 1 or (data.size and not (data.min() >= -1e30 and data.max() <= 1e30)):
        raise ValueError("需要一维有限信号。")
    return data

def _grid(x):
    xx = _column(x, np.float64)
    if len(xx) < 2 or not (xx[1:] > xx[:-1]).all():
        raise ValueError("横坐标须至少有两个点且逐点递增。")
    dx = float((xx[-1] - xx[0]) / (len(xx) - 1))
    for start in range(0, len(xx), 65536):
        stop = min(len(xx), start + 65536)
        error = np.arange(start, stop, dtype=np.float64)
        error *= dx
        error += xx[0]
        error -= xx[start:stop]
        if dx < 1e-9 or error.max() > .05 * dx or error.min() < -.05 * dx:
            raise ValueError("峰表只接受等间距横坐标。")
    return xx, _single(xx[0]), _single(dx)

def _optics(path_mm, extinction):
    mm = _single(_scalar(path_mm))
    cm, coefficient = _single(mm / 10), _single(_scalar(extinction))
    if cm <= 0 or coefficient <= 0:
        raise ValueError("请检查峰界、消光系数和光程。")
    return cm * coefficient * 1000

def _quantities(width, area, optics):
    concentration = _output(area / (width * optics))
    mass = None if concentration is None else _output(concentration * width)
    return dict(amount=mass, concentration=concentration)

def amount(left, right, area, path_mm, extinction):
    """mAU·mL and mm in, mg and mg/mL out."""
    a, b, value = (_single(_scalar(v)) for v in (left, right, area))
    if b <= a:
        raise ValueError("请检查峰界、消光系数和光程。")
    return _quantities(_single(b - a), value, _optics(path_mm, extinction))

def _column_parameters(column):
    c = {} if column is None else column
    if not isinstance(c, dict):
        raise ValueError("柱参数应为字典。")
    technique = c.get("TechniqueName", "Any")
    if technique not in ("Any", "GelFiltration", "Desalting", "Affinity", "AnionExchange",
                         "CationExchange", "HIC", "Chromatofocusing", "RPC"):
        raise ValueError("未知柱分离类型。")
    fields = ["ColumnHeight", "ColumnVolume", "ColumnV0", "ColumnVt", "ParticleDiameter"]
    values = [_single(_scalar(c[k])) if c.get(k) is not None else None for k in fields]
    if any(v is not None and v <= 0 for v in values):
        raise ValueError("柱参数必须为正。")
    return technique, *values

def _plate_single(value):
    """Keep intermediate IEEE infinities until all dependent fields exist."""
    try:
        return _single(value)
    except OverflowError:
        return float("inf")

def _column_values(apex, width50, parameters, unit, skim=False):
    technique, bed, volume, void, liquid, particle = parameters
    columns = dict(platesPerMeter=None, plateHeight=None, smallH=None, kav=None, capacityFactor=None)
    if apex is None:
        return columns
    if bed and apex > 0 and width50:
        plates = _plate_single(5.54 * (apex / width50) ** 2 / (bed / 100))
        height = _plate_single(100 / plates) if plates else float("inf")
        columns["plateHeight"] = _output(height)
        if not skim:
            columns["platesPerMeter"] = _output(plates)
            if particle:
                diameter = _single(particle / 10000)
                if diameter:
                    columns["smallH"] = _output(min(999., height / diameter))
                elif height:
                    columns["smallH"] = 999.
    if unit == "mL":
        if technique == "GelFiltration":
            if volume and void and volume != void:
                kav = _output((apex - void) / (volume - void))
                if kav is not None and kav > 0:
                    columns["kav"] = kav
        elif liquid and apex > liquid:
            columns["capacityFactor"] = _output((apex - liquid) / liquid)
    return columns

def column_values(apex, width50, column, unit="mL", *, skim=False):
    """Five scalar columns shared by the peak table and the column editor."""
    if unit not in ("mL", "min"):
        raise ValueError("仅接受 mL 或 min 轴。")
    apex = None if apex is None else _single(_scalar(apex))
    width50 = None if width50 is None else _single(_scalar(width50))
    return _column_values(apex, width50, _column_parameters(column), unit, skim=skim)

def total_area(residual, dx):
    """Absolute area of the entire integration grid, with full end weights."""
    step = _single(_scalar(dx))
    if step <= 0:
        raise ValueError("积分步长必须为正。")
    v = _column(residual, np.float32)
    running = 0.
    for i in range(0, len(v), 65536):
        chunk = np.abs(v[i:i+65536], dtype=np.float64)
        chunk[0] += running
        running = float(np.add.accumulate(chunk, out=chunk)[-1])
    mass = _output(running)
    return None if mass is None else _output(mass * step)

def _limits(limits, segments, size, explicit_skim=False, identified=False):
    """Organize nested limits in retention order while preserving row identity."""
    spans = []
    for left, right, positive in limits:
        try:
            a, b = index(left), index(right)
        except TypeError as exc:
            raise ValueError("峰界应为采样点下标。") from exc
        if not 0 <= a <= b < size or (a == b and segments is None and not explicit_skim) or not isinstance(positive, (bool, np.bool_)):
            raise ValueError("峰界或峰方向无效。")
        if segments is None and spans and a < spans[-1][1]:
            raise ValueError("手动峰区间需按顺序排列且不可重叠。")
        spans.append((a, b, bool(positive)))
    if segments is not None and len(segments) != len(spans):
        raise ValueError("切线参数和峰表不匹配。")
    nodes = []
    for i in range(len(spans)):
        spec = {} if segments is None else segments[i]
        if not isinstance(spec, dict):
            raise ValueError("缺少切线边界信息。")
        left, right = (spec.get(k, "DropLine") for k in ("leftType", "rightType"))
        if left not in _BOUNDARIES or right not in _BOUNDARIES:
            raise ValueError("未知峰界类型。")
        k = m = None
        if left.startswith("Skim") or right.startswith("Skim"):
            k, m = (_single(_scalar(spec.get(field))) for field in ("skimK", "skimM"))
        nodes.append(dict(leftType=left, rightType=right, skimK=k, skimM=m, parent=None, children=[]))
    if segments is not None:
        original = []
        for (a, b, _), spec in zip(spans, segments):
            previous = spec.get("beforeWindow78", (a, b))
            if (not isinstance(previous, (list, tuple)) or len(previous) != 2 or
                    any(type(k) is not int for k in previous) or
                    not 0 <= previous[0] <= a <= b <= previous[1] < size):
                raise ValueError("缺少有效的原始切线区间。")
            original.append(tuple(previous))

        order = sorted(range(len(spans)), key=lambda j: (spans[j][0], -spans[j][1],
                                                          original[j][0], -original[j][1]))
        ends = sorted({-b for _, b, _ in spans})
        latest = [-1] * (len(ends) + 1)
        far = -1
        for seq, i in enumerate(order):
            a, b, _ = spans[i]
            if (a < far or a == b) and not explicit_skim and (
                    nodes[i]["skimK"] is None or
                    not all(k in segments[i] for k in ("leftType", "rightType"))):
                raise ValueError("重叠区间需要完整切线峰界。")
            far = max(far, b)
            rank = pos = bisect_left(ends, -b) + 1
            best = -1
            while pos:
                best = max(best, latest[pos])
                pos &= pos - 1
            if best >= 0:
                j = order[best]
                if spans[j][:2] == (a, b):
                    if original[j] == original[i] and not identified:
                        raise ValueError("重复区间缺少原始峰行标识。")
                    while best >= 0 and spans[j][:2] == (a, b) and (
                            original[j] == original[i] or original[j][1] < original[i][1]):
                        j = nodes[j]["parent"]
                        if j is None:
                            best = -1
                            break
                if best >= 0:
                    nodes[i]["parent"] = j
                    nodes[j]["children"].append(i)
            while rank < len(latest):
                latest[rank] = seq
                rank += rank & -rank
    return spans, nodes

def _restore_sibling_lines(spans, nodes, segments, residual):
    """Recover a shared line only when both parameters round-trip as XML.

    The archive stores seven significant digits, which can move an Area %
    cell by one display unit. Do not refit arbitrary or edited tangents.
    """
    def xml(value):
        return float(format(value, ".7g"))

    for node in nodes:
        siblings = node["children"]
        at = 0
        while at < len(siblings):
            start = at
            first = siblings[at]
            at += 1
            if nodes[first]["leftType"] != "Skim":
                continue
            while at < len(siblings):
                older, newer = siblings[at-1], siblings[at]
                if (nodes[older]["rightType"] != "SkimDrop" or
                        nodes[newer]["leftType"] != "SkimDrop" or
                        spans[older][1] != spans[newer][0]):
                    break
                at += 1
            last = siblings[at-1]
            if first == last or nodes[last]["rightType"] != "Skim":
                continue
            lo, hi = spans[first][0], spans[last][1]
            if hi == lo:
                continue
            k = _single((float(residual[hi]) - float(residual[lo])) / (hi - lo))
            m = _single(float(residual[lo]) - lo * k)
            pair = xml(k), xml(m)
            group = siblings[start:at]
            if all((segments[i]["skimK"], segments[i]["skimM"]) == pair for i in group):
                for i in group:
                    nodes[i].update(skimK=k, skimM=m)

def _tangent(node, a, b):
    t = np.arange(a, b + 1, dtype=np.float64)
    t *= node["skimK"]
    t += node["skimM"]
    t = t.astype(np.float32)
    if not np.isfinite(t).all():
        raise ValueError("切线参数超出可用范围。")
    return t

def _roof_pieces(i, spans, nodes):
    """Yield candidate slices in original peak-table order.

    The display tree cannot determine the candidates for 06000B52. A
    later row can also be a co-terminal parent or a touching neighbour.
    """
    a, b, _ = spans[i]
    first = max(i - 1, 0)
    while first and spans[first][0] > a:
        first -= 1
    if first < i and spans[first][0] < a:
        first += 1
    last = first
    while last < len(spans) and spans[last][1] <= b:
        last += 1
    if first == last or first == i and last == i + 1:
        return

    ranks = sorted({spans[j][0] for j in range(first, last)})
    far = [-1] * (len(ranks) + 1)
    visible = []
    for j in range(last - 1, first - 1, -1):
        if j == i:
            continue
        lo, hi, _ = spans[j]
        pos = rank = bisect_left(ranks, lo) + 1
        while pos and far[pos] < hi:
            pos &= pos - 1
        if pos:
            continue
        visible.append(j)
        while rank < len(far) and far[rank] < hi:
            far[rank] = hi
            rank += rank & -rank

    cursor = a
    for j in reversed(visible):
        lo, hi, _ = spans[j]
        if hi < cursor:
            break
        yield j, max(cursor, lo), hi
        cursor = hi + 1

class _WindowRows:
    """Lazy prefix of processed rows plus the original unprocessed suffix."""
    def __init__(self, clipped, original, current, source_index):
        self.prefix, self.suffix = clipped, original
        self.current, self.shift = current, source_index - current

    def __len__(self):
        return len(self.suffix) - self.shift

    def __getitem__(self, j):
        return self.prefix[j] if j <= self.current else self.suffix[j + self.shift]

def _window_roofs(spans, nodes, segments, size, outside):
    """Reconstruct the ordered window scan without copying a table for each row."""
    source, extra, ids = [], [], []
    at = 0
    if not isinstance(outside, (tuple, list)) or len(outside) + len(spans) > size:
        raise ValueError("原始峰窗行数不正确。")
    for i in range(len(spans) + 1):
        while at < len(outside):
            rec = outside[at]
            if (not isinstance(rec, (list, tuple)) or len(rec) != 5 or type(rec[0]) is not int):
                raise ValueError("原始峰窗行不完整。")
            if rec[0] != i:
                break
            source.append(len(spans) + at)
            extra.append(rec[1:4])
            at += 1
        if i < len(spans):
            ids.append(len(source))
            source.append(i)
    if at != len(outside):
        raise ValueError("原始峰窗顺序不正确。")
    if extra:
        extra, spec = _limits(extra, [r[4] for r in outside], size, True, True)
        nodes = nodes + spec
    full = [(*seg.get("beforeWindow78", span[:2]), span[2])
            for span, seg in zip(spans, segments)] + extra
    original = [full[k] for k in source]
    for i, j in enumerate(ids):
        if "beforeWindow78" in segments[i]:
            view = _WindowRows(spans, original, i, j)
            cuts = tuple((k if k < i else source[k+j-i], a, b)
                         for k, a, b in _roof_pieces(i, view, nodes))
        else:
            cuts = tuple((source[k], a, b) for k, a, b in _roof_pieces(j, original, nodes))
        yield cuts, nodes

def _profile(i, spans, nodes, x, base, residual, skim, pieces, materialize=True):
    node = nodes[i]
    a, b, _ = spans[i]
    region = slice(a, b + 1)
    roof = residual[region]
    if not pieces and not node["children"] and node["skimK"] is None:
        if skim:
            roof = (np.maximum if spans[i][2] else np.minimum)(roof, 0.)
        return roof, None
    missing = False
    if pieces:
        roof = roof.copy()
        for candidate, lo, hi in pieces:
            if nodes[candidate]["skimK"] is None:
                missing = True
                roof[lo-a:hi-a+1] = -np.inf
                if lo == 0:
                    roof[0] = -_NA
            else:
                roof[lo-a:hi-a+1] = _tangent(nodes[candidate], lo, hi)
    floor = _tangent(node, a, b) if node["skimK"] is not None else 0.
    with np.errstate(over="ignore"):
        profile = roof - floor
    (np.maximum if spans[i][2] else np.minimum)(profile, 0., out=profile)
    if not materialize:
        return profile, None
    upper = (roof + base[region]).tolist()
    if missing:
        upper = [_output(v) for v in upper]
    return profile, dict(x=x[region].tolist(), upper=upper,
                         lower=(floor + base[region]).tolist())

def _arm(samples, level, half, apex, direction):
    """Walk outwards on magnitudes. Interpolate only a signed falling edge."""
    mag = np.abs(samples)
    last = len(samples) - 1
    arm = (int((mag < level).argmax()) or last) if level == level else 0
    k = int((mag < abs(half)).argmax()) or last
    x = apex + k * direction
    if k:
        outer, inner = float(samples[k]), float(samples[k-1])
        if outer < half and outer < inner:
            slope = (outer - inner) * direction
            x1, y1 = (x + 1, inner) if direction < 0 else (x, outer)
            x = (half - (y1 - slope * x1)) / slope
    return arm, x

def _moments(signal, p, skim):
    """Signed, ordered, binary64 quadrature about the selected apex."""
    end = len(signal) - int(not skim)
    mass = moment = 0.
    for i in range(0, end, 65536):
        stop = min(i + 65536, end)
        weights = signal[i:stop].astype(np.float64)
        if not i:
            weights[0] *= .5
        d = np.arange(i - p, stop - p, dtype=np.float64)
        d2 = weights * d
        d2 *= d
        weights[0] += mass
        d2[0] += moment
        mass = float(np.add.accumulate(weights, out=weights)[-1])
        moment = float(np.add.accumulate(d2, out=d2)[-1])
    tail = float(signal[-1]) * .5
    distance = len(signal) - p - 1
    return mass + tail, moment + tail * distance * distance

def _apex(samples, center):
    l = center - int(samples[center::-1].argmax())
    r = center + int(samples[center:].argmax())
    return r if samples[r] > samples[l] or (
        samples[r] == samples[l] and r - center < center - l) else l

def _measure(signal, positive, step, skim, start, asymmetry_level=10):
    samples = signal if positive else -signal
    center = max(0, (len(signal) - 1) // 2 - (start if skim else 0))
    p = _apex(samples, center)
    height = float(signal[p])
    level = _single(abs(height) * _single(asymmetry_level) / 100.)
    half = _single(height / 2)
    apex = p if skim else start + p
    a, left50 = _arm(signal[p::-1], level, half, apex, -1)
    b, right50 = _arm(signal[p:], level, half, apex, 1)
    width50 = _output((right50 - left50) * step)
    asymmetry = _output(b / a) if a else None
    if not isfinite(height):
        return p, a, b, dict(height=None, area=None, width50=width50,
                             sigma=None, asymmetry=asymmetry)
    mass, moment = _moments(signal, p, skim)
    area = _output(_single(mass) * step) if abs(mass) < _NA else None
    sigma = None
    if mass > 0 and moment > 0:
        deviation = _output(sqrt(moment / mass))
        if deviation is not None:
            sigma = _output(step * deviation)
    return p, a, b, dict(height=height, area=area, width50=width50,
                         sigma=sigma, asymmetry=asymmetry)

def _resolution(prev, cur, algorithm="Algorithm3"):
    key = {"Algorithm1": "width", "Algorithm2": "sigma", "Algorithm3": "width50"}.get(algorithm)
    if not key or any(r.get(k) is None for r in (prev, cur) for k in ("apex", key)):
        return None
    width = prev[key] + cur[key]
    if algorithm == "Algorithm1":
        den = _output(width / 2)
    elif algorithm == "Algorithm2":
        den = _output(2 * width)
    else:
        den = _output(2 * width / _single(2.354))
    return _output(_single(cur["apex"] - prev["apex"]) / den) if den else None

def evaluated_area(rows):
    """Accumulate the absolute areas in peak order on a Single grid."""
    running = 0.
    for row in rows:
        v = row["area"]
        if v is None:
            return None
        running = _output(running + abs(v))
        if running is None:
            return None
    return running

def _nearest(t, origin, step, size, zero):
    """Nearest original-grid point, clamped to the curve, with earlier ties."""
    target = t + zero
    q = (target - origin) / step
    if q <= 0:
        return 0
    if q >= size - 1:
        return size - 1
    i = floor(q)
    lo, hi = origin + i * step, origin + (i + 1) * step
    return i if abs(target - lo) <= abs(target - hi) else i + 1

def _fractions(events, origin, dx, size, zero):
    markers, labels = [], []
    previous = None
    if events is not None:
        for retention, label in events:
            x = _single(_scalar(retention))
            if previous is not None and x <= previous:
                raise ValueError("分管坐标必须递增。")
            previous = x
            markers.append(_nearest(x, origin, dx, size, zero))
            labels.append("" if label is None else str(label))
    def read(a, p, b):
        def tube(n):
            return labels[n-1] if n else ""
        return dict(fracLeft=tube(bisect_right(markers, a)),
                    fracApex=tube(bisect_right(markers, min(p, b - 1))),
                    fracRight=tube(bisect_left(markers, b)))
    return read

def _conductivity(data, zero):
    if data is None:
        return None
    if hasattr(data, "x") and hasattr(data, "y"):
        x, y = data.x, data.y
    else:
        pairs = np.asarray(data if hasattr(data, "__len__") else list(data), dtype=np.float64)
        if not pairs.size:
            return None
        if pairs.ndim != 2 or pairs.shape[1] != 2:
            raise ValueError("电导需要坐标与读数。")
        x, y = pairs.T
    grid, start, step = _grid(x)
    values = _column(y, np.float32)
    if len(grid) != len(values):
        raise ValueError("电导需要等长的坐标与读数。")

    origin = _single(start + zero)
    def read(left, apex, right):
        a, p, b = (_nearest(t, origin, step, len(values), zero) for t in (left, apex, right))
        mean = _output(float(values[a:b+1].mean(dtype=np.float64))) if b > a else None
        return dict(condLeft=float(values[a]), condApex=float(values[p]),
                    condRight=float(values[b]), conductivity=mean)
    return read

def table(x, signal, base, limits, *, fractions=None, conductivity=None, column=None,
          path_mm=None, extinction=None, unit="mL", segments=None, **kw):
    """Compute fixed peak rows without changing any caller-owned arrays.

    Pass residual=... when the upstream stage already subtracted and scaled
    the signal, to avoid cancellation in (residual + baseline) - baseline.
    Segment dictionaries supply leftType/rightType and, on skimmed children,
    skimK/skimM. Row identifiers in the output are zero-based.
    """
    if unit not in ("mL", "min"):
        raise ValueError("仅接受 mL 或 min 轴。")
    level = _scalar(kw.get("asymmetry_level", 10))
    algorithm = kw.get("resolution_algorithm", "Algorithm3")
    if not 0 <= level <= 100:
        raise ValueError("非对称度高度百分比需要在 0–100 之间。")
    if algorithm not in ("Algorithm1", "Algorithm2", "Algorithm3"):
        raise ValueError("无法识别峰表的分辨率算法。")
    optics = None
    if path_mm is not None or extinction is not None:
        if unit != "mL" or path_mm is None or extinction is None:
            raise ValueError("质量计算需要 mL 轴、光程与消光系数。")
        optics = _optics(path_mm, extinction)
    params = _column_parameters(column)
    xx, origin, dx = _grid(x)
    baseline = _column(base, np.float32)
    given = kw.get("residual")
    values = _column(signal if given is None else given, np.float32)
    if len(xx) != len(baseline) or len(xx) != len(values):
        raise ValueError("横坐标、信号与基线长度不符。")
    explicit = bool(kw.get("skim") and _scalar(kw["skim"]) > 0)
    spans, nodes = _limits(limits, segments, len(xx), explicit, kw.get("identified", False))
    if not spans:
        return []
    residual = values - baseline if given is None else values
    has_lines = any(node["skimK"] is not None for node in nodes)
    skim = explicit or has_lines
    if segments is not None and skim:
        _restore_sibling_lines(spans, nodes, segments, residual)
    stage = kw.get('_stage')
    if stage is not None and stage.area is not None:
        total = stage.area
    else:
        total = total_area(residual, dx)
        if stage is not None:stage.area = total
    zero = _single(_scalar(kw.get("offset", 0)))
    origin = _single(origin + zero)
    tubes = _fractions(fractions, origin, dx, len(xx), zero)
    cond = _conductivity(conductivity, zero)
    rows = []
    copy_contours = not skim or sum(b-a+1 for a,b,_ in spans) <= 2_000_000

    def coord(i):
        return _single(_single(dx * i + origin) - zero)

    staged = None
    outside = kw.get("outside", ())
    if skim and segments and kw.get("stage_window"):
        staged = _window_roofs(spans, nodes, segments, len(xx), outside)
    for i, (lo, hi, positive) in enumerate(spans):
        node = nodes[i]
        if staged is None:
            pieces = tuple(_roof_pieces(i, spans, nodes)) if skim else ()
            view = nodes
        else:
            pieces, view = next(staged)
        profile, contour = _profile(i, spans, view, xx, baseline, residual, skim, pieces,
                                    materialize=copy_contours)
        peak, a, b, row = _measure(profile, positive, dx, skim, lo, level)
        peak += lo
        left, apex, right = coord(lo), coord(peak), coord(hi)
        width = _single(right - left)
        if width < 0 or width == 0 and not skim:
            raise ValueError("峰界在单精度横坐标上重合。")
        row.update(leftIndex=lo, rightIndex=hi, left=left, apex=apex, right=right, width=width,
                   leftType=node["leftType"], rightType=node["rightType"],
                   skimK=node["skimK"], skimM=node["skimM"], contour=contour,
                   baseLeft=float(baseline[lo]), baseApex=float(baseline[peak]),
                   baseRight=float(baseline[hi]), resolution=None,
                   asymLeft=None if a is None else coord(peak - a),
                   asymRight=None if b is None else coord(peak + b))
        row["parent"] = node["parent"]
        if segments and "beforeWindow78" in segments[i]:
            row["beforeWindow78"]=segments[i]["beforeWindow78"]
        if rows:
            row["resolution"] = _resolution(rows[-1], row, algorithm)
        row.update(tubes(lo, peak, hi))
        row.update(cond(left, apex, right) if cond is not None else
                   dict(condLeft=None, condApex=None, condRight=None, conductivity=None))
        row.update(_column_values(apex, row["width50"], params, unit, skim))
        row.update(_quantities(width, row["area"], optics) if optics and width > 0 and row["area"] is not None
                   else dict(amount=None, concentration=None))
        rows.append(row)

    selected = evaluated_area(rows)
    for row in rows:
        area = row["area"]
        row["percent"] = _output(100 * area / selected) if selected and area is not None else None
        row["percentTotal"] = _output(100 * area / total) if total and area is not None else None
    return rows
