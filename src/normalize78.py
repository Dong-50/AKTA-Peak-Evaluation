"""Per-request UV normalization for 7.8 rendering and peak calculation.

The opened document and its stored peak tables always retain the original units.
The wire format carries path lengths in mm in document curve order.
"""
from math import isfinite
import re
from struct import Struct

_SINGLE = Struct("<f")
_AU = re.compile(r"\bm?A[Uu]\b(?! \(1 cm\))")

def _f(value):
    return _SINGLE.unpack(_SINGLE.pack(value))[0]

def _uv(c):
    typ = (c.get("fields") or {}).get("CurveDataType")
    return c.get("kind") == "signal" and (
        typ == "UV" if typ else c.get("role") == "uv" and bool(_AU.search(c.get("unit", "")))
    )

def _factors(d, paths):
    curves = d["curves"]
    if not isinstance(paths, list) or len(paths) != len(curves):
        raise ValueError("UV 光程与源文档不一致。")
    result = []
    for c, mm in zip(curves, paths):
        if mm is None and not _uv(c):
            result.append(None)
            continue
        if (type(mm) not in (float, int) or not isfinite(mm) or not 0.01 <= mm <= 200
                or not (_uv(c) or c.get("kind") == "signal" and c.get("role") == "baseline")
                or not _AU.search(c.get("unit", ""))):
            raise ValueError("需要各 UV 曲线有效的光程和未归一化的吸光度单位。")
        info = (c.get("fields") or {}).get("CurveUVInfo") or {}
        if info.get("IsSystemProvided"):
            key = "NominalUVPathLength" if info.get("IsUVValuesNormalizedToNominalUVPathLength") else "UVPathLength"
            if info.get(key) != mm:
                raise ValueError("不能改写系统提供的 UV 光程。")
        result.append(10.0 / _f(mm))
    return result

def calc(d, q):
    """Pass raw samples and the path to the independent peak calculation."""
    if q.get("replay") is not None or q.get("redetect") is not None:
        raise ValueError("请先关闭 1 cm UV Path Length，再核验原存峰表。")
    factors = _factors(d, q["norm78"])
    channel = int(q["channel"])
    if not 0 <= channel < len(factors):
        raise ValueError("未知信号通道。")
    if factors[channel] is None:
        return d, q
    if q.get("mode") == "provided":
        base = int(q["base"])
        if not 0 <= base < len(factors) or factors[base] != factors[channel] or base == channel:
            raise ValueError("无法确定基线与信号使用相同光程。请改用零基线或形态学基线。")
    opts = dict(q, normalize_mm=q["norm78"][channel])
    if opts.get("path_mm") is not None:
        opts["path_mm"] = 10.0
    return d, opts

def chart(d, q, documents):
    """Scale Double display points, including each overlay's own UV path."""
    docs = dict(documents)
    specs = q["norm78"]
    if not isinstance(specs, dict) or len(q.get("extra", [])) > 20:
        raise ValueError("归一化图层参数无效。")
    grouped = {}
    for trace in [q, *q.get("extra", [])]:
        grouped.setdefault(trace["id"], set()).add(int(trace["channel"]))
    labels = {}
    for doc_id, channels in grouped.items():
        source = d if doc_id == q["id"] else documents.get(doc_id)
        if source is None:
            raise ValueError("比较结果已关闭。")
        f = _factors(source, specs.get(str(doc_id)))
        curves = source["curves"].copy()
        for i in channels:
            if not 0 <= i < len(curves):
                raise ValueError("未知图层通道。")
            if f[i] is None:
                continue
            c = curves[i]
            unit = c["unit"]
            labels[unit] = _AU.sub(r"\g<0> (1 cm)", unit)
            curves[i] = dict(c, unit=labels[unit], y=[a * f[i] for a in c["y"]])
        docs[doc_id] = dict(source, curves=curves)
    if "axes" in q:
        q["axes"] = [labels.get(u, u) for u in q["axes"]]
    if q.get("axisView"):
        a = q["axisView"]
        q["axisView"] = dict(a, left=labels.get(a["left"], a["left"]),
                             fixed=[dict(r, unit=labels.get(r["unit"], r["unit"])) for r in a.get("fixed", [])])
    return docs[q["id"]], docs
