"""UNICORN time/volume sampling grids and read-only peak-table replay."""
from __future__ import annotations

import math
import numpy as np
from struct import Struct

if __package__:
    from . import bridge
else:
    import bridge

analyze = bridge.analyze

_SINGLE = Struct("<f")

def _f(v):
    return _SINGLE.unpack(_SINGLE.pack(v))[0]

def time_grid(curve):
    """Native isochronous minutes, without volume interpolation or injection shift."""
    if curve.get("axis")!="Time" or curve.get("tunit","").lower()!="min":
        raise ValueError("时间积分需要以 min 等距采样的原始曲线，无法从体积推算。")
    if curve.get("start") is None or curve.get("step") is None:
        raise ValueError("原生时间轴缺少起点或步长。")
    start,step = _f(curve["start"]),_f(curve["step"])
    y = list(map(_f,curve["y"]))
    if not math.isfinite(start) or not math.isfinite(step) or step<1e-9 or len(y)<2 or not all(map(math.isfinite,y)):
        raise ValueError("原生时间轴起点、间距或振幅无效。")
    t = curve.get("t")
    if t is not None and (len(t)!=len(y) or any(
            not math.isfinite(v) or abs(v-(curve["start"]+i*curve["step"]))>0.05*step
            for i,v in enumerate(t))):
        raise ValueError("原生时间点与等距参数不一致。")
    return [start+i*step for i in range(len(y))],y

def uniform(curve, *, average_duplicates=True, wide_interpolation=False):
    """Resample all brackets on a Single grid, preserving the source arithmetic."""
    v=np.asarray(curve["x"],dtype=np.float32)
    y=np.asarray(curve["y"],dtype=np.float32)
    if v.ndim!=1 or v.shape!=y.shape or len(y)<2 or not np.isfinite(v).all() or not np.isfinite(y).all():
        raise ValueError("原生信号需要至少两个有效坐标")
    if curve.get("xunit","").lower()!="ml":
        raise ValueError("当前体积换算只接受 mL")
    if (v[1:]<v[:-1]).any():raise ValueError("原生体积点顺序错误")
    n=len(v)
    if curve.get("axis")=="Volume":
        start,step=_f(curve["start"]),_f(curve["step"])
        if not math.isfinite(start) or not math.isfinite(step) or step<=0:raise ValueError("原生体积步长无效")
        return (np.arange(n,dtype=np.float64)*step+start).tolist(),y.tolist()
    if curve.get("axis")!="Time":raise ValueError("不能确定曲线的原始采样基准")
    dx=_f(float(v[-1]-v[0])/(n-1))
    if dx<1e-9:raise ValueError("原始体积轴跨度不足")
    xx=np.arange(n,dtype=np.float64)*dx+float(v[0])
    target=np.arange(1,n-1,dtype=np.float32)*np.float32(dx)+v[0]
    j=np.searchsorted(v[1:],target)+1
    if (j>=n).any():raise ValueError("局部重复体积无法插值")
    yy=y.copy()
    yy[1:-1]=y[j]
    between=target!=v[j]
    if not between.any():return xx.tolist(),yy.tolist()
    a=y
    if average_duplicates:
        duplicated=v[1:]==v[:-1]
        if duplicated.any():
            a=y.copy()
            starts=np.flatnonzero(duplicated & np.r_[True,~duplicated[:-1]])
            ends=np.flatnonzero(duplicated & np.r_[~duplicated[1:],True])+2
            for l,r in zip(starts,ends):
                a[l:r]=float(np.add.accumulate(y[l:r])[-1])/int(r-l)
    r=j[between]
    l=r-1
    if wide_interpolation:
        v=v.astype(np.float64)
        a=a.astype(np.float64)
    delta=v[r]-v[l]
    if (delta<=0).any():raise ValueError("局部重复体积无法插值")
    ratio=(target[between]-v[l])/delta
    yy[1:-1][between]=a[l]+ratio*(a[r]-a[l])
    return xx.tolist(),yy.tolist()

def grid_for(d, curve):
    """Unshifted volume samples with the rounding rules validated by version."""
    version=d.get("version") or ""
    policy = 0 if version=="6.4.0.2172" else 1 if version.startswith(("7.3.","7.4.")) else 2
    def calculate(data):
        if policy==0:
            if __package__:
                from .legacy_grid import uniform64
            else:
                from legacy_grid import uniform64
            return uniform64(data)
        return uniform(data,average_duplicates=policy==2,wide_interpolation=policy==1)

    return calculate(curve)

def _inputs(d, index):
    if not 0 <= index < len(d["peakTables"]):
        raise ValueError("原始峰表索引无效")
    t = d["peakTables"][index]
    fields = t["fields"]
    axis=t["axis"]
    timed=axis=="Time"
    if axis not in ("Volume","Time") or t["offset"] is None or not math.isfinite(t["offset"]):
        raise ValueError("该表未确定计算轴或进样零点。")
    unit = "min" if timed else "ml"
    units=t["units"]
    if (units.get("RetentionUnit") or unit).lower()!=unit or (units.get("HeightUnit") or "mAU").lower()!="mau":
        raise ValueError("峰表单位与计算轴或 mAU 信号不一致。")
    if timed and units.get("AreaUnit") and units["AreaUnit"].lower() not in ("min*mau","mau*min"):
        raise ValueError("时间积分要求 min*mAU 面积单位。")
    if t["curveIndex"] < 0 or not t["peaks"]:
        raise ValueError("缺少原始曲线或峰表为空")
    if __package__:from .skim import table_ratio
    else:from skim import table_ratio
    table_ratio(t)
    c = d["curves"][t["curveIndex"]]
    if c["unit"].lower() != "mau":
        raise ValueError("回算目前仅支持 mAU 紫外信号")
    off = _f(t["offset"])
    x,y = time_grid(c) if timed else grid_for(d,c)
    dx = x[1]-x[0]
    by = [0.0]*len(x)
    i,j = 0,len(x)
    b = None
    if t["baselineIndex"] >= 0:
        b = d["curves"][t["baselineIndex"]]
        if b["axis"]!=axis or b["unit"].lower()!="mau" or b["tunit" if timed else "xunit"].lower()!=unit:
            raise ValueError("峰表基线与计算轴或 mAU 信号不一致。")
        if timed:
            bx,base=time_grid(b)
            start,step=bx[0],_f(b["step"])
        else:
            start,step,base=b["start"],b["step"],b["y"]
        if abs(step/dx-1)*len(base) > 0.05:
            raise ValueError("原存基线与 UV 采样间距不一致")
        origin = (start-x[0])/dx
        i = round(origin)
        if timed and abs(origin-i)>0.05:
            raise ValueError("原存基线起点没有落在 UV 时间网格上。")
        j = i+len(base)
        if i<0 or j>len(x):
            raise ValueError("原存基线超出 UV 范围")
        by[i:j] = base
    elif "BaseLine" in fields or any("MaxBaseLineHeight" in p for p in t["peaks"]):
        raise ValueError("原始峰表引用的基线缺失")
    xx = [xp-off for xp in x]
    fc = [v for v in d["curves"] if v["chrom"]==t["chrom"] and v["role"]=="fraction"]
    fractions = []
    if len(fc)==1 and fc[0].get("tunit" if timed else "xunit","").lower()==unit:
        f=fc[0]
        coords = f.get("eventTimes", f.get("t")) if timed else f["x"] if f.get("completeVolumes",True) else None
        labels = f.get("eventLabels",f["y"]) if timed else f["y"]
        if coords and None not in coords and len(coords)==len(labels):
            fractions = [[_f(_f(_f(xf)+off)-2*off),label] for xf,label in zip(coords,labels)]
        if any(l[0]>=r[0] for l,r in zip(fractions,fractions[1:])):
            fractions = []
    settings = [s for ch in d["chromatograms"] if ch["name"]==t["chrom"]
                for s in ch.get("integrations",[]) if s.get("SourceCurveNumber")==c["number"]
                and (b is None or s.get("BaselineCurveNumber")==b["number"])
                and (not s.get("PeakTableNumber") or not fields.get("CurveNumber")
                     or s["PeakTableNumber"]==fields["CurveNumber"])]
    if len(settings)>1:
        settings=[s for s in settings if s.get("BaseUnit")==axis]
        if len(settings)>1 and fields.get("CurveNumber"):
            exact=[s for s in settings if s.get("PeakTableNumber")==fields["CurveNumber"]]
            if exact:settings=exact
        if len(settings)>1:
            raise ValueError("同表存在多套积分设置，无法唯一确定原归档参数。")
    return t,xx,y,by,i,j,b,fractions,settings[0] if len(settings)==1 else {}

def _field_presence(stored, peaks, metrics):
    """Count populated slots independently of numerical or positional agreement.

    A populated Delta alone cannot distinguish two missing operands from
    one missing operand. Count those four cases for each mapped scalar.
    """
    sources = dict(width="Width", width50="WidthAtHalfHeight", sigma="Sigma",
                   percent="PercentOfTotalPeakArea", percentTotal="PercentOfTotalArea",
                   resolution="Resolution", asymmetry="Assymetry",
                   asymLeft="AssymetryPeakStart", asymRight="AssymetryPeakEnd",
                   baseLeft="StartBaseLineHeight", baseApex="MaxBaseLineHeight",
                   baseRight="EndBaseLineHeight", skimK="SkimLineK", skimM="SkimLineM")
    text = dict(name="Name", fracLeft="StartPeakVial", fracApex="MaxPeakVial",
                fracRight="EndPeakVial", leftType="StartPeakLimitType", rightType="EndPeakLimitType")
    sources.update(text)
    sources.update({key:field["sourceField"] for key,field in metrics.items()})
    from itertools import zip_longest
    n = max(len(stored),len(peaks))
    coverage = {}
    for key,field in sources.items():
        present = _text_present if key in text else _number_present
        counts = [0,0,0,0]
        for before,after in zip_longest(stored,peaks,fillvalue={}):
            mask = 2*present(before.get(field))+present(after.get(key))
            counts[mask] += 1
        coverage[key] = dict(sourceField=field,slots=n,bothMissing=counts[0],
                             returnedOnly=counts[1],recordedOnly=counts[2],bothPresent=counts[3])
    return coverage

_SINGLE_MAX = float(np.finfo(np.float32).max)

def _number_present(value):
    return type(value) in (float,int) and -_SINGLE_MAX < value < _SINGLE_MAX

def _text_present(value):
    return isinstance(value,str) and bool(value)

def _special_comparison(t, peaks, primary):
    """Compare like units and like peak positions. No auxiliary pass threshold.

    The denominator counts populated archive cells, not all peaks times all
    columns. Per-peak extinction is an input and is listed separately.
    """
    if __package__:from .archive_optics78 import optical_metadata
    else:from archive_optics78 import optical_metadata
    units = t.get("units") or {}
    xml = optical_metadata(units)
    ec_units = xml["opticalUnitCompatible"]
    def label(key, default=""):
        return str(units.get(key) or default).casefold()
    volume = t.get("axis") == "Volume" and label("RetentionUnit", "ml") == "ml"
    optics = (volume and ec_units["extinction"] and label("HeightUnit", "mau") == "mau"
              and label("AreaUnit", "ml*mau") in ("ml*mau", "mau*ml"))
    conductivity = label("ConductivityHeightUnit") == "ms/cm"
    liquid = volume and label("ColumnVolumeUnit") == "ml"
    specs = {
        "condLeft": ("StartConductivityHeight", "mS/cm", conductivity),
        "condApex": ("MaxConductivityHeight", "mS/cm", conductivity),
        "condRight": ("EndConductivityHeight", "mS/cm", conductivity),
        "conductivity": ("AverageConductivity", "mS/cm", conductivity),
        "plateHeight": ("PlateHeight", "cm", label("PlateHeightUnit") == "cm"),
        "platesPerMeter": ("PlatesPerMeter", "1/m", label("ColumnHeightUnit") == "cm"
                           and label("PlatesPerMeterUnit", "1/m") == "1/m"),
        "smallH": ("SmallH", "1", not label("SmallHUnit")),
        "kav": ("Kav", "1", liquid and not label("KavUnit")),
        "capacityFactor": ("CapacityFactor", "1", liquid and not label("CapacityFactorUnit")),
        "amount": (xml["opticalFields"]["amount"], "mg", optics and ec_units["amount"]),
        "concentration": (xml["opticalFields"]["concentration"], "mg/mL", optics and ec_units["concentration"]),
        "extinction": (xml["opticalFields"]["extinction"], "mL/(mg·cm)", optics),
    }
    keys = ("recorded", "returned", "count", "missing", "unitMismatch", "unpaired")
    fields = {key:dict.fromkeys(keys,0) for key in specs}
    for key,(field,unit,compatible) in specs.items():
        fields[key].update(unit=unit, sourceField=field, unitCompatible=compatible,
                           maxAbs=None, input=key=="extinction")
        if key in xml["opticalFields"]:
            fields[key].update(sourceUnit=xml["opticalUnits"][key], sourceUnitField=field+"Unit",
                               unitDefaulted=units.get(field+"Unit") in (None,""))
    from collections import Counter
    def positions(rows,keys):
        return [tuple(row.get(k) for k in keys) for row in rows]
    old_pos = positions(t["peaks"],("StartPeakRetention","MaxPeakRetention","EndPeakRetention"))
    new_pos = positions(peaks,("left","apex","right"))
    old_count,new_count = Counter(old_pos),Counter(new_pos)
    ambiguous = []
    details = []
    for i,source in enumerate(t["peaks"]):
        result = peaks[i] if i<len(peaks) else {}
        core = primary[i]
        paired = all(core[k] is not None and abs(core[k])<=1e-5 for k in ("left","apex","right"))
        if paired and (old_count[old_pos[i]]>1 or new_count[new_pos[i]]>1):
            ambiguous.append(i+1)
        delta,skipped = {},{}
        for key,(field,_,compatible) in specs.items():
            record = fields[key]
            value = source.get(field)
            current = result.get(key)
            present = _number_present(current)
            if present:
                record["returned"] += 1
            if not _number_present(value):
                continue
            record["recorded"] += 1
            if not paired:
                reason = "unpaired"
            elif not compatible:
                reason = "unitMismatch"
            elif not present:
                reason = "missing"
            else:
                diff = float(current)-float(value)
                delta[key] = diff
                record["count"] += 1
                record["maxAbs"] = max(record["maxAbs"] or 0., abs(diff))
                continue
            skipped[key] = reason
            record[reason] += 1
        if delta or skipped:
            details.append(dict(index=i+1,delta=delta,skipped=skipped))
    for extra in peaks[len(t["peaks"]):]:
        for key,record in fields.items():
            if _number_present(extra.get(key)):
                record["returned"] += 1
    totals = {k:sum(f[k] for f in fields.values() if not f["input"]) for k in keys}
    return dict(**totals,fields=fields,details=details,ambiguousRows=ambiguous,
                presence=_field_presence(t["peaks"],peaks,fields))

def compare(t,peaks,*,supplement=False):
    rows=[]
    for i,p in enumerate(t["peaks"]):
        q = peaks[i] if i<len(peaks) else {}
        delta = {}
        for key,field in [("area","Area"),("height","Height"),("apex","MaxPeakRetention"),
                          ("left","StartPeakRetention"),("right","EndPeakRetention"),
                          ("width50","WidthAtHalfHeight"),("percent","PercentOfTotalPeakArea"),
                          ("percentTotal","PercentOfTotalArea"),("sigma","Sigma"),
                          ("resolution","Resolution"),("asymmetry","Assymetry"),
                          ("condLeft","StartConductivityHeight"),("condApex","MaxConductivityHeight"),
                          ("condRight","EndConductivityHeight"),("conductivity","AverageConductivity"),
                          ("plateHeight","PlateHeight"),("platesPerMeter","PlatesPerMeter"),
                          ("kav","Kav"),("capacityFactor","CapacityFactor")]:
            delta[key] = q[key]-p[field] if p.get(field) is not None and q.get(key) is not None else None
        for k,field in (("area","Area"),("height","Height")):
            delta[k+"Relative"] = abs(delta[k]/p[field]) if delta[k] is not None and p.get(field) else None
        ok = (all(delta[k] is not None and abs(delta[k]) <= 1e-5 for k in ("apex","left","right")) and
              all(delta[k] is not None and abs(delta[k]) <= max(1e-7,1e-5*abs(p[field]))
                  for k,field in (("area","Area"),("height","Height"))))
        rows.append(dict(index=i+1,ok=ok,**delta))
    def maximum(key):
        return max((abs(r[key]) for r in rows if r[key] is not None),default=None)
    extra = {key:dict(count=sum(r[key] is not None for r in rows),maxAbs=maximum(key))
             for key in ("condLeft","condApex","condRight","conductivity","plateHeight","platesPerMeter","capacityFactor","kav")}
    summary = dict(auxiliary=extra,count=len(rows),returned=len(peaks),matched=sum(r["ok"] for r in rows),
                   maxAreaRelative=maximum("areaRelative"),maxHeightRelative=maximum("heightRelative"),
                   maxApexAbs=maximum("apex"),details=rows)
    if supplement:
        summary["special"] = _special_comparison(t,peaks,rows)
    return summary

def _auxiliary(d,t):
    """Use only matching mL/cm column parameters and one mS/cm trace."""
    units=t["units"]
    height=units.get("ColumnHeightUnit","").lower()=="cm"
    volume=units.get("ColumnVolumeUnit","").lower()=="ml"
    col=None
    if height or volume:
        col=dict(t["fields"])
        if not height:col.pop("ColumnHeight",None)
        if not volume:
            for field in ("ColumnVolume","ColumnV0","ColumnVt"):col.pop(field,None)
    if col is not None and col.get("ParticleDiameter") is None:
        dp=(d.get("archiveColumn78") or {}).get("particleDiameterUm")
        if dp is not None:col=dict(col,ParticleDiameter=dp)
    timed=t["axis"]=="Time"
    candidates=[v for v in d["curves"] if v["chrom"]==t["chrom"] and v["role"]=="conductivity"
                and v["unit"].lower()=="ms/cm" and
                (v.get("axis")=="Time" and v.get("tunit","").lower()=="min" if timed else v["xunit"].lower()=="ml")]
    cond=None
    if len(candidates)==1:
        cx,cy=time_grid(candidates[0]) if timed else grid_for(d,candidates[0])
        cond=[(v-_f(t["offset"]),y) for v,y in zip(cx,cy)]
    return dict(unit="min" if timed else "mL",offset=t["offset"],column=col,conductivity=cond,
                asymmetry_level=t["fields"].get("AssymetryLevel",10),
                resolution_algorithm=t["fields"].get("ResolutionAlgorithm","Algorithm3"))

def replay(d, table_index=0, *, point_grid=False):
    """Use archived limits, UV, reference injection and existing baseline. No auto-picking."""
    t,xx,yy,by,i,j,b,fc,s = _inputs(d,table_index)
    ranges = [[p["StartPeakRetention"],p["EndPeakRetention"]] for p in t["peaks"]]
    mode = "provided" if b is not None else "zero"
    if __package__:from .skim import table_ratio,segments
    else:from skim import table_ratio,segments
    for lim,p in zip(ranges,t["peaks"]):
        if p.get("Area") is not None:lim.append(p["Area"]>=0)
    out = analyze(xx,yy,mode=mode,baseline=list(zip(xx,by)) if b is not None else None,
                  point_window=(i,j,_f(t['offset'])) if point_grid else None,
                  ranges=ranges,fractions=fc,skim=table_ratio(t),segments=segments(t) or [
                      dict(leftType=p.get("StartPeakLimitType") or "DropLine",rightType=p.get("EndPeakLimitType") or "DropLine")
                      for p in t["peaks"]],**_auxiliary(d,t))
    if __package__:from .archive_optics78 import apply_archived_optics
    else:from archive_optics78 import apply_archived_optics
    mm=apply_archived_optics(d,t,out["peaks"])
    if mm is not None:out["meta"]["path_mm"]=mm
    out["baseline"] = out["baseline"][i:j]
    out["meta"].update(offset=t["offset"],baselineStart=xx[i],baselineEnd=xx[j-1],
                       baselineSource=b["name"] if b is not None else "zero",
                       originalVersion=d.get("version"),check=compare(t,out["peaks"],supplement=True))
    return out
