"""Edit or re-detect an archived UV table with its full native grid and zero."""
from __future__ import annotations

from .bridge import analyze, _float, desktop_preference
from .native_grid import _inputs, _auxiliary

def _limits(ranges, offset):
    if ranges is None:
        return None
    result=[]
    for pair in ranges:
        if not isinstance(pair,(list,tuple)) or len(pair) not in (2,3):
            raise ValueError("每个区间需要峰起点、终点和可选的方向标记。")
        result.append([_float(pair[0])-offset,_float(pair[1])-offset,*pair[2:]])
    return result

def calculate(d,q):
    """Absolute coordinates in and out, injection-relative calculations inside.

    A supplied baseline keeps its full archived extent. Morphologic calculation
    uses the requested local window only for drawing and baseline estimation.
    Evaluation and total area always use the complete native UV sampling grid.
    """
    index=q.get("nativeTable")
    if type(index) is not int:
        raise ValueError("请选择原生峰表。")
    t,x,y,by,bi,bj,b,fc,settings=_inputs(d,index)
    key="t" if t["axis"]=="Time" else "x"
    if q.get("channel",t["curveIndex"])!=t["curveIndex"] or q.get("key",key)!=key:
        raise ValueError("当前通道或计算轴与原生峰表不一致。")
    aux=_auxiliary(d,t)
    offset=float(t["offset"])
    ranges=_limits(q.get("ranges"),offset)
    edit=q.get("edit")
    if edit is not None:
        if not isinstance(edit,dict):
            raise ValueError("峰编辑参数无效。")
        edit=dict(edit)
        if edit.get("value") is not None:
            edit["value"]=_float(edit["value"])-offset

    mode=q.get("mode")
    width=None
    stage=None
    i,j=bi,bj
    if mode=="provided":
        if b is None or q.get("base",t["baselineIndex"])!=t["baselineIndex"]:
            raise ValueError("原生峰表缺少指定基线，或选择了其他基线。")
        source=b["name"]
        opts=dict(mode="provided",baseline=list(zip(x,by)))
    elif mode in ("morph","zero"):
        dx=x[1]-x[0]
        start=_float(q.get("start",x[bi]+offset))-offset
        end=_float(q.get("end",x[bj-1]+offset))-offset
        i=round((start-x[0])/dx)
        j=round((end-x[0])/dx)+1
        if not 0<=i<j<=len(x) or j-i<20:
            raise ValueError("积分窗口需位于原生采样范围内，并覆盖至少 20 个点。")
        if mode=="morph":
            source="Morphologic"
            width=_float(q.get("width",10))
            stage=analyze(x[i:j],y[i:j],mode="morph",width=width,ranges=[],unit=aux["unit"])
            base=[0.0]*len(x)
            base[i:j]=[p[1] for p in stage["baseline"]]
            opts=dict(mode="provided",baseline=list(zip(x,base)))
        else:
            source="Zero"
            opts=dict(mode="zero")
    else:
        raise ValueError("原生峰表编辑只支持原存、形态学或零基线。")

    top=q.get("top",t["fields"].get("MaxNumberOfPeaks",3))
    snap=q.get("snap",settings.get("SnapToFraction",False))
    negative=q.get("negative",settings.get("Baseline",{}).get("AcceptNegativePeaks",True))
    if mode=='provided' and all(k in settings for k in ('WindowStart','WindowEnd')):
        opts['peak_window']=(settings['WindowStart'],settings['WindowEnd'])
    elif mode in ('morph','zero') and (settings or 'start' in q and 'end' in q):
        opts['peak_window']=(start,end)
    if q.get('pointGrid78') and ranges is None:
        opts['auto_snap']=q.get('autoSnap78') is True
        opts['preference']=desktop_preference(aux['unit'],q.get('firstFraction78'),offset)
        c=d['curves'][t['curveIndex']]
        opts['compact_uv']=c.get('role')=='uv' and c['unit'].lower()=='mau'
    out=analyze(x,y,top=top,snap=snap,negative=negative,ranges=ranges,edit=edit,
                skim=q.get("skim"),segments=q.get("segments"),skim_state=q.get("skimState78"),
                fractions=fc,path_mm=q.get("path_mm"),extinction=q.get("extinction"),
                normalize_mm=q.get("normalize_mm"),point_window=(i,j,offset) if q.get("pointGrid78") else None,**opts,**aux)
    out["baseline"]=[[v+offset,a] for v,a in out["baseline"][i:j]]
    for p in out["peaks"]:
        if p.get("contour"):p["contour"]["x"]=[v+offset for v in p["contour"]["x"]]
        for field in ("left","apex","right","asymLeft","asymRight"):
            if p.get(field) is not None:
                p[field]+=offset
    meta=out["meta"]
    if meta.get("edit"):
        for field in ("requested","target"):
            if meta["edit"].get(field) is not None:
                meta["edit"][field]+=offset
    meta.update(grid="native",nativeTable=index,axis=t["axis"],offset=offset,
                coordinates="absolute",originalVersion=d.get("version"),mode=mode,width=width,
                start=x[0]+offset,end=x[-1]+offset,origin=meta["origin"]+offset,
                conductivity=aux["conductivity"] is not None,column=aux["column"] is not None,
                baselineStart=x[i]+offset,baselineEnd=x[j-1]+offset,baselineFirstIndex=i,
                baselineCount=j-i,baselineSource=source,snapRequested=bool(snap))
    if stage:
        for k in ("structurePoints","minimumDistancePoints","noise","guidePoints"):
            meta[k]=stage["meta"][k]
        if b and (i,j)==(bi,bj) and q.get("normalize_mm") is None:
            errors=[abs(p[1]-v) for p,v in zip(out["baseline"],by[i:j])]
            meta["baselineError"]=dict(maxAbs=max(errors),n=len(errors),identical=errors.count(0))
    return out
