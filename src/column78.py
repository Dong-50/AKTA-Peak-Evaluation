"""Scalar column-dependent peak values for the local 7.8 view."""
import math
from tools.math.local_table78 import column_values

_TECH = {"Any", "GelFiltration", "Desalting", "Affinity", "AnionExchange",
         "CationExchange", "HIC", "Chromatofocusing", "RPC"}
_NA = -3.4028234663852886e38

def _scalar(value, low=-1e30, high=1e30):
    if value is None:
        return _NA
    if type(value) not in (int, float) or not low <= value <= high or not math.isfinite(value):
        raise ValueError("柱参数或峰位置超出范围。")
    return value

def calculate(q):
    """Evaluate [retention relative to the integration zero, half-height width] pairs."""
    col, peaks, axis = q.get("column"), q.get("peaks"), q.get("axis")
    if not isinstance(col, dict) or not isinstance(peaks, list) or len(peaks)>50000 or axis not in ("Volume","Time"):
        raise ValueError("柱参数输入无效。")
    technique = col.get("TechniqueName","Any")
    if not isinstance(technique, str) or technique not in _TECH:
        raise ValueError("当前分离技术不受支持。")
    bed = _scalar(col.get("ColumnHeight"), .01, 999)
    cv = _scalar(col.get("ColumnVolume"), .000001, 2000000)
    v0 = _scalar(col.get("ColumnV0"), .01, 9999999.99)
    vt = _scalar(col.get("ColumnVt"), .01, 9999999.99)
    particle = _scalar(col.get("ParticleDiameter"), 1e-12)
    rows=[]
    for p in peaks:
        if not isinstance(p,(list,tuple)) or len(p)!=2:raise ValueError('峰位置或半高宽有误。')
        a,b=p
        if a is not None:_scalar(a)
        if b is not None:_scalar(b)
        rows.append(column_values(a,b,col,'min' if axis=='Time' else 'mL',skim=bool(q.get('skim'))))
    return {'values':rows}
