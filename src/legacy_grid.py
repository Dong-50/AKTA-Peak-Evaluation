"""Volume interpolation and passive command-log checks for UNICORN 6.4.

Validated with the pinned 6.4.0.2172 volume tables. The operation order is
inferred from numerical data. It is not a claim about the historical CPU/JIT.
"""
from __future__ import annotations
import math
import re
from struct import Struct

_SINGLE=Struct("<f")

def _f(v):
    return _SINGLE.unpack(_SINGLE.pack(v))[0]

def uniform64(curve):
    """Return the full, unshifted mL grid and Single samples of a 6.4 signal."""
    if curve.get("xunit","").lower()!="ml":
        raise ValueError("旧版体积插值只接收 mL 曲线。")
    v=list(map(_f,curve["x"]))
    y=list(map(_f,curve["y"]))
    n=len(y)
    if n<2 or n!=len(v) or not all(map(math.isfinite,y)) or not all(map(math.isfinite,v)):
        raise ValueError("原生信号需要至少两个有效坐标。")
    if any(a>b for a,b in zip(v,v[1:])):
        raise ValueError("体积坐标不可倒序。")
    if curve.get("axis")=="Volume":
        start,step=_f(curve["start"]),_f(curve["step"])
        if not math.isfinite(start) or not math.isfinite(step) or step<=0:
            raise ValueError("原生等体积轴参数无效。")
        return [start+i*step for i in range(n)],y
    if curve.get("axis")!="Time":
        raise ValueError("无法确定 6.4 信号的原始采样轴。")
    dx=_f(_f(v[-1]-v[0])/(n-1))
    if dx<1e-9:
        raise ValueError("原始体积轴跨度不足。")
    x=[v[0]+i*dx for i in range(n)]
    a=[y[0]]
    j=1
    for target in x[1:-1]:
        while j<n-1 and v[j]<target:
            j+=1
        if target==v[j]:
            a.append(y[j])
        else:
            if not v[j-1]<=target<v[j]:
                raise ValueError("相邻体积点无法包围目标坐标。")
            a.append(_f(y[j-1]+(target-v[j-1])/(v[j]-v[j-1])*(y[j]-y[j-1])))
    a.append(y[-1])
    return x,a

_LOG=re.compile(r"Command\s+([A-Z_]+)\(\s*([^()]*)\)\s+applied on (.+)\.",re.ASCII)

def settings64(d,t,dx):
    """Read one unambiguous command chain as numbers only. Never run the text.

    The audit log records point spans in mL, not the level. Level 1.5 is an
    independently checked hypothesis. A false verify64 means the reconstructed
    pipeline did not reproduce all three archived parameters.
    """
    if not (d.get("version") or "").startswith("6.4.") or t["axis"]!="Volume":
        return None
    if not math.isfinite(dx) or dx<=0 or t["curveIndex"]<0 or t["baselineIndex"]<0:
        return None
    commands={}
    required={"CALCULATE_BASELINE_MORPH","NEGATIVE_PEAKS","REJECT_PEAKS","SUB","PEAK_INTEGRATE"}
    for e in d.get("evaluationLog",[]):
        if e.get("GroupName")!="EvaluationCommandExecuted":
            continue
        match=_LOG.fullmatch(e.get("LogEntry") or "")
        if not match or match[3]!=t["chrom"] or match[1] not in required:
            continue
        if match[1] in commands:
            return None
        commands[match[1]]=tuple(v.strip() for v in match[2].split(","))
    if set(commands)!=required:
        return None
    try:
        uv,base,noise,span,gap=commands["CALCULATE_BASELINE_MORPH"]
        src,b,dest=commands["SUB"]
        subtracted,kind=commands["PEAK_INTEGRATE"]
        negative,=commands["NEGATIVE_PEAKS"]
        limits=commands["REJECT_PEAKS"]
        if not (int(uv)==int(src)==d["curves"][t["curveIndex"]]["number"]
                and int(base)==int(b)==d["curves"][t["baselineIndex"]]["number"]
                and int(dest)==int(subtracted) and kind=="A"):
            return None
        if negative not in ("ON","OFF") or len(limits)!=5 or limits[:4]!=("OFF",)*4:
            return None
        top=int(limits[-1]) if limits[-1]!="OFF" else 0
        noise=_f(float(noise))
        s,g=float(span)/dx,float(gap)/dx
        if not math.isfinite(noise) or noise<0 or not 0<=top<=100000:
            return None
        if any(v<.5 or abs(v-round(v))>1e-6 for v in (s,g)):
            return None
    except (ValueError,OverflowError,TypeError):
        return None
    return dict(top=top,negative=negative=="ON",snap=False,width=1.5,noise=noise,
                structurePoints=round(s),minimumDistancePoints=round(g),source="EvaluationLog.xml",
                widthAssumed=True,snapAssumed=True)

def verify64(record,meta):
    """Strict match to archived numeric parameters, without any peak data."""
    return bool(record and all(record[k]==meta.get(k) for k in
                               ("noise","structurePoints","minimumDistancePoints")))
