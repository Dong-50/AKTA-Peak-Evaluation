"""Read three-header-row UNICORN text exports without co-registering traces."""
from __future__ import annotations

import codecs
import csv
from io import BytesIO, TextIOWrapper
from array import array
from math import isfinite
from pathlib import PureWindowsPath
import re

def role_of(name: str, unit: str) -> str:
    n, u = name.strip().casefold(), unit.strip().casefold()
    if u == "fraction" or n in {"fraction", "fractions"}:
        return "fraction"
    if u == "injection" or n == "injection":
        return "injection"
    if u in {"logbook", "importedlogbook", "run log"} or n in {"run log", "logbook"}:
        return "log"
    if re.search(r"(?:^|[, _])base(?:m|l|line)?(?:$|[ (,_])", n):
        return "baseline"
    if n == "uv cell path length" or u in {"°c", "°f", "degc", "degf"}:
        return "other"
    if n.startswith("uv") or u in {"mau", "au"}:
        return "uv"
    if n in {"conductivity", "cond"} or u in {"ms/cm", "μs/cm"}:
        return "conductivity"
    if n.startswith("conc ") or n in {"concentration", "concb"}:
        return "concentration"
    return "other"

def _uv_order(c: dict) -> tuple:
    n = c["name"].casefold()
    return (not c.get("original", True),
            0 if re.search(r"(?<!\d)280(?!\d)", n) else 1 if n == "uv" else 2,
            len(n))

def _csv_baselines(curves: list, uv: list, primary: int, warnings: list) -> int:
    """CSV has no curve IDs. Only associate one baseline with one source."""
    def group(c):
        return c['chrom'], c['xunit'].casefold(), c['unit'].casefold()

    sources, links, available = {}, {}, set()
    ambiguous = False
    for j in uv:
        c = curves[j]
        c['baselineIndex'] = -1
        sources.setdefault((group(c), c['name'].casefold()), []).append(j)
    for b, c in enumerate(curves):
        if c['kind'] != 'signal' or c['role'] != 'baseline' or not c['x']:
            continue
        key = group(c)
        available.add(key)
        name = c['name'].casefold()
        for pos in reversed([m.start() for m in re.finditer(r'[,@_ (]|$', name)]):
            candidates = sources.get((key, name[:pos]))
            if candidates:
                if len(candidates) == 1:
                    links.setdefault(candidates[0], []).append(b)
                else:
                    ambiguous = True
                break
    for j, indices in links.items():
        if len(indices) == 1:
            curves[j]['baselineIndex'] = indices[0]
        else:
            ambiguous = True
    selected = curves[primary]
    if ambiguous or (group(selected) in available and selected['baselineIndex'] < 0):
        warnings.append("存在未能唯一匹配的基线，请核对后选择。")
    return selected['baselineIndex']

def result(filename: str, curves: list, warnings: list, **metadata) -> dict:
    """Associate a UV trace and its matching baseline, never by column number."""
    p = PureWindowsPath(filename)
    uv = [i for i, c in enumerate(curves) if c['role'] == 'uv' and c['kind'] == 'signal' and c['x']]
    i = min(uv, key=lambda j: _uv_order(curves[j]), default=-1)
    b = -1
    if i != -1 and metadata.get('format') == 'csv':
        b = _csv_baselines(curves, uv, i, warnings)
    elif i != -1:
        target = curves[i]
        bases = [j for j, c in enumerate(curves)
                 if c["role"] == "baseline" and c["x"] and c["chrom"] == target["chrom"]
                 and c["unit"].casefold() == target["unit"].casefold()
                 and c["xunit"].casefold() == target["xunit"].casefold()]
        pattern = re.compile(re.escape(target["name"]) + r"(?=[,@_ (]|$)", re.I)
        linked = [j for j in bases if pattern.match(curves[j]["name"])]
        if len(linked) == 1:
            b = linked[0]
        elif bases:
            warnings.append("存在未能唯一匹配的基线，请核对后选择。")
    if not any(c["x"] and c["kind"] == "signal" for c in curves):
        raise ValueError("没有可用的数值曲线。")
    return dict(name=p.stem, filename=p.name, curves=curves, uvIndex=i,
                baselineIndex=b, warnings=warnings, **metadata)

def _decode(data: bytes) -> tuple[str, str]:
    if data.startswith(codecs.BOM_UTF16_LE):
        return data.decode("utf-16"), "UTF-16LE"
    if data.startswith(codecs.BOM_UTF16_BE):
        return data.decode("utf-16"), "UTF-16BE"
    if len(data) >= 4 and data[1:4:2] == b"\0\0":
        return data.decode("utf-16-le"), "UTF-16LE"
    if len(data) >= 4 and data[0:4:2] == b"\0\0":
        return data.decode("utf-16-be"), "UTF-16BE"
    return data.decode("utf-8-sig"), "UTF-8"

def _csv_header(data: bytes):
    """Leave both the text stream and its strict CSV reader at the first data row."""
    try:
        text, encoding = _decode(data)
    except UnicodeError as exc:
        raise ValueError("请使用 UNICORN 导出的 UTF-16 或 UTF-8 曲线文本。") from exc
    if "\0" in text:
        raise ValueError("输入不是受支持的曲线文本。")
    del text
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        codec = "utf-16"
    else:
        codec = "utf-8-sig" if encoding == "UTF-8" else encoding
    rows = TextIOWrapper(BytesIO(data), encoding=codec, newline="")
    rows.readline()
    rows.readline()
    units_line = rows.readline()
    sep = next((s for s in ("\t", ";", ",") if s in units_line), None)
    if not sep:
        raise ValueError("无法识别 UNICORN 三行表头。")
    rows.seek(0)
    rdr = csv.reader(rows, delimiter=sep, strict=True)
    try:
        chroms, names, units = (next(rdr, []) for _ in range(3))
        if len(units) % 2 and not units[-1]:
            units.pop()
        w = len(units)
        if (w < 2 or w % 2 or len(chroms) < w-1 or len(names) < w-1
                or any(chroms[w:]) or any(names[w:])):
            raise ValueError("需要三行表头，每条曲线占相邻两列。")
        curves = []
        for j in range(0, w, 2):
            label, name = chroms[j].strip(), names[j].strip()
            xu, yu = units[j].strip(), units[j+1].strip()
            if not xu or not name or not label:
                raise ValueError(f"第 {j+1} 列缺少色谱、曲线名或横轴单位。")
            role = role_of(name, yu)
            is_event = role in ("log", "fraction", "injection") or yu.lower() in (
                "event", "mark", "block", "phase", "sample", "waste")
            curves.append(dict(chrom=label, name=name, unit=yu, xunit=xu,
                               role=role, kind="event" if is_event else "signal",
                               x=[], y=[]))
    except csv.Error as exc:
        raise ValueError(f"第 {rdr.line_num} 行的 CSV 格式有误。") from exc
    return rows, rdr, curves, encoding, sep, names, w

def _blocks(rdr, pairs, width, duplicates):
    from itertools import islice
    import numpy as np
    count = max(1, min(4096, 65536 // width))
    while block := list(islice(rdr, count)):
        cols = list(zip(*block, strict=True))
        if len(cols) != width:
            raise ValueError
        last_x = last_values = None
        for j, xs, ys, event in pairs:
            x, y = cols[j:j+2]
            if '' in x:
                n = x.index('')
                if any(x[n:]) or any(y[n:]):
                    raise ValueError
                if not n:
                    continue
                x, y = x[:n], y[:n]
            if x != last_x:
                last_x = x
                last_values = np.fromiter(map(float, x), dtype='d', count=len(x))
            vx = last_values
            vy = y if event else np.fromiter(map(float, y), dtype='d', count=len(y))
            if not np.isfinite(vx).all() or not event and not np.isfinite(vy).all():
                raise ValueError
            if (xs and vx[0] < xs[-1]) or np.any(vx[1:] < vx[:-1]):
                raise ValueError
            if (xs and vx[0] == xs[-1]) or np.any(vx[1:] == vx[:-1]):
                duplicates.add(j)
            if isinstance(xs, array):
                xs.frombytes(memoryview(vx).cast("B"))
                ys.frombytes(memoryview(vy).cast("B"))
            else:
                xs.extend(vx.tolist())
                ys.extend(vy if event else vy.tolist())


def _packed_columns(curves):
    for curve in curves:
        if curve['kind'] == 'signal':
            curve['x'], curve['y'] = array('d'), array('d')

def _quick_export(data, compact):
    from io import BytesIO, TextIOWrapper
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        codec = 'utf-16'
        encoding = 'UTF-16LE' if data.startswith(codecs.BOM_UTF16_LE) else 'UTF-16BE'
    elif data[1:4:2] == b'\0\0':
        codec, encoding = 'utf-16-le', 'UTF-16LE'
    elif data[0:4:2] == b'\0\0':
        codec, encoding = 'utf-16-be', 'UTF-16BE'
    else:
        codec, encoding = 'utf-8-sig', 'UTF-8'
    with TextIOWrapper(BytesIO(data), encoding=codec, newline='') as stream:
        prefix = []
        count = 0
        for _ in range(515):
            line = stream.readline(131073)
            count += len(line)
            if not line or len(line) > 131072 or count > 1 << 20:
                raise ValueError
            prefix.append(line)
        if prefix[0].startswith('\ufeff'):
            raise ValueError
        rows, rdr, curves, _, sep, names, width = _csv_header(''.join(prefix).encode('utf-8'))
        if compact:_packed_columns(curves)
        pairs = [(2*i, c["x"], c["y"], c["kind"] == "event") for i, c in enumerate(curves)]
        duplicate = set()
        _blocks(rdr, pairs, width, duplicate)
        while part := stream.read(512 << 10):
            if not part.endswith('\n'):
                more = stream.readline(131073)
                if len(more) > 131072:
                    raise ValueError
                part += more
            _numeric_tail(part.encode('ascii'), sep, pairs, width, duplicate)
        return curves, encoding, sep, names, duplicate

def _numeric_tail(tail, sep, pairs, width, duplicate):
    from io import BytesIO
    import numpy as np
    sep_b = sep.encode('ascii')
    if tail.translate(None, b'0123456789.eE+-\r\n' + sep_b):
        raise ValueError
    bound = csv.field_size_limit() // 2
    if bound < 1:
        raise ValueError
    for n in range(0, len(tail) - bound + 1, bound):
        if tail.find(sep_b, n, n + bound) < 0 and tail.find(b'\n', n, n + bound) < 0:
            raise ValueError
    first = tail[:65536].partition(b'\n')[0].rstrip(b'\r').split(sep_b)
    if len(first) != width or width > 512:
        raise ValueError
    if sep=='\t' and tail.endswith(b'\n') and width<=64:
        # Ragged rectangular exports: entire channel pairs can end earlier
        # than the primary UV. Parse numeric runs without boxing every field.
        lines=tail.replace(b'\r\n',b'\n')
        data=np.frombuffer(lines,dtype='u1')
        at=np.flatnonzero(data<=10)
        if len(at)%width or b'\r' in lines:
            raise ValueError
        ends=at.reshape(-1,width)
        if not (data[ends[:,-1]]==10).all() or not (data[ends[:,:-1]]==9).all():
            raise ValueError
        used=np.diff(at,prepend=-1).reshape(-1,width)>1
        if not np.array_equal(used[:,::2],used[:,1::2]):
            raise ValueError
        boundaries=np.flatnonzero(np.any(used[1:]!=used[:-1],axis=1))+1
        if len(boundaries)>64:
            raise ValueError
        nums=np.fromstring(lines,dtype='d',sep=' ')
        if len(nums)!=np.count_nonzero(used) or not np.isfinite(nums).all():
            raise ValueError
        pos=left=0
        for right in [*boundaries,len(used)]:
            columns=np.flatnonzero(used[left,::2])
            if len(columns):
                count=(right-left)*len(columns)*2
                slab=nums[pos:pos+count].reshape(right-left,-1)
                for idx,col in enumerate(columns):
                    j,xs,ys,event=pairs[col]
                    x,y=slab[:,idx*2],slab[:,idx*2+1]
                    if event or (xs and x[0]<xs[-1]) or np.any(x[1:]<x[:-1]):
                        raise ValueError
                    if (xs and x[0]==xs[-1]) or np.any(x[1:]==x[:-1]):
                        duplicate.add(j)
                    if isinstance(xs,array):
                        xs.frombytes(x.tobytes())
                        ys.frombytes(y.tobytes())
                    else:
                        xs.extend(x.tolist())
                        ys.extend(y.tolist())
                pos+=count
            left=right
        return
    fields = []
    for j, _, _, event in pairs:
        typ = 'S1' if event or not (first[j] or first[j + 1]) else 'f8'
        fields.extend(((str(j), typ), (str(j + 1), typ)))
    values = np.loadtxt(BytesIO(tail), dtype=fields, delimiter=sep, comments=None, ndmin=1)
    previous = None
    for j, xs, ys, _ in pairs:
        x, y = values[str(j)], values[str(j + 1)]
        if x.dtype.kind == 'S':
            if np.any(x.view('u1')) or np.any(y.view('u1')):
                raise ValueError
            continue
        if not len(x) or not np.isfinite(x).all() or not np.isfinite(y).all():
            raise ValueError
        if (xs and x[0] < xs[-1]) or np.any(x[1:] < x[:-1]):
            raise ValueError
        if (xs and x[0] == xs[-1]) or np.any(x[1:] == x[:-1]):
            duplicate.add(j)
        if isinstance(xs, array):
            xs.frombytes(x.tobytes())
            ys.frombytes(y.tobytes())
            continue
        bits = x.view('u8')
        if previous is None or not np.array_equal(bits, previous):
            sample_x = x.tolist()
            previous = bits
        xs.extend(sample_x)
        ys.extend(y.tolist())

def parse(data: bytes, filename: str, *, blocks=True, compact=False) -> dict:
    """UTF-16/UTF-8, tab-delimited by default. No path access, no resampling."""
    fast = None
    if blocks and len(data) >= 262144:
        try:
            fast = _quick_export(data, compact)
        except (ValueError, TypeError, csv.Error, OverflowError):
            pass
    if fast is None:
        duplicate = set()
        rows, rdr, curves, encoding, sep, names, w = _csv_header(data)
        if compact:_packed_columns(curves)
    else:
        rdr = ()
        curves, encoding, sep, names, duplicate = fast
    warnings = []
    try:
        pairs = [(2*i, c["x"], c["y"], c["kind"] == "event") for i, c in enumerate(curves)]
        decimal = False
        for row in rdr:
            if not row:
                continue
            if len(row) > w and any(row[w:]):
                raise ValueError(f"第 {rdr.line_num} 行出现没有表头的额外数据。")
            if len(row) < w:
                row.extend([""] * (w-len(row)))
            for j, xs, ys, event in pairs:
                x, y = row[j], row[j+1]
                if not x and not y:
                    continue
                try:
                    if "," in x or (not event and "," in y):
                        decimal = True
                        x = x.replace(",", ".")
                        if not event:
                            y = y.replace(",", ".")
                    xv, yv = float(x), y if event else float(y)
                    if not isfinite(xv) or (not event and not isfinite(yv)):
                        raise ValueError
                except ValueError as exc:
                    raise ValueError(f"第 {rdr.line_num} 行 {names[j]} 的坐标缺失、无效或非有限。") from exc
                if xs and xv < xs[-1]:
                    raise ValueError(f"第 {rdr.line_num} 行 {names[j]} 的横坐标逆序。")
                if xs and xv == xs[-1]:
                    duplicate.add(j)
                xs.append(xv)
                ys.append(yv)
    except csv.Error as exc:
        raise ValueError(f"第 {rdr.line_num} 行的 CSV 格式有误。") from exc
    if decimal:
        warnings.append("数字中的逗号按小数点读取。")
    if duplicate:
        warnings.append("保留重复横坐标的原始顺序，相关曲线包括 " +
                        "、".join(names[j] for j in sorted(duplicate)))
    if any(not c["x"] for c in curves):
        warnings.append("已跳过无坐标的空通道。")
        curves = [c for c in curves if c["x"]]
    event_keys = [(c['chrom'],c['xunit'].casefold(),c['role']) for c in curves
                  if c['role'] in ('injection','fraction')]
    if len(event_keys) != len(set(event_keys)):
        warnings.append("同一色谱和横轴存在多个进样或分管通道，未自动关联有歧义的事件。")
    return result(filename, curves, warnings, encoding=encoding, delimiter=sep, format="csv")
