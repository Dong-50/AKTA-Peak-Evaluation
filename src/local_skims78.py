"""Local positive-peak tangent construction on the full residual sample grid."""
from __future__ import annotations

from operator import index

import numpy as np

def _gradient(y,dx):
    """Five-point local linear slope, converted back to units per sample."""
    dx=float(np.float32(dx))
    if not 0<dx<float("inf") or len(y)<6:
        raise ValueError("切线需要正的采样间距及至少六个样点。")
    grad=np.empty(len(y),dtype=np.float64)
    z=y.astype(np.float64,copy=False)
    mid=grad[2:-2]
    mid[:] = 2*z[4:]+z[3:-1]-z[1:-3]-2*z[:-4]
    mid *= float(np.float32(1./dx))
    mid /= 10.
    np.clip(mid,-1.62039220043711e38,1.62039220043711e38,out=mid)
    mid[:] = mid.astype(np.float32)
    mid *= dx
    grad[:2],grad[-2:]=grad[2],grad[-3]
    return grad

def _contact(y,gradient,anchor,near,outer):
    """Directional contact of one lobe, possibly sharing an earlier anchor.

    Return (touch, k, m, reset). A reset abandons a crossing line for a
    separate tangent rooted at this neighbour's own inner edge.
    """
    step=1 if outer>near else -1

    def scan(src, stop, outward=False):
        offsets = np.arange(step*(stop-src)+(0 if outward else 1),
                            step*(outer-src)+(0 if outward else 1),dtype=np.intp)
        if not offsets.size:
            return outer if outward else stop
        points=src+step*offsets
        secants=(y[points].astype(np.float64)-float(y[src]))/offsets
        below=step*gradient[points]<secants
        if outward:
            hits=np.flatnonzero(~below)
            return int(points[hits[0]]) if hits.size else outer
        hits=np.flatnonzero(below)
        return int(points[hits[-1]]) if hits.size else stop

    def fit(src,point):
        if src==point:
            return 0.
        return float(np.float32((float(y[point])-float(y[src]))/(point-src)))

    def crossing(src,point,k):
        offset=step*np.arange(2,step*(point-src)-2,dtype=np.intp)
        ix=src+offset
        violation=np.flatnonzero(float(y[src])+k*offset > y[ix])
        return int(ix[violation[0]]) if violation.size else None

    point=scan(anchor,near) if step>0 else outer
    k=fit(anchor,point)
    reset=crossing(anchor,point,k) is not None
    if reset:
        anchor=near
        point=scan(anchor,anchor+step)
        k=fit(anchor,point)
        hit=crossing(anchor,point,k)
        if hit is not None:
            point=scan(anchor,hit,True)
            k=fit(anchor,point)
    m=float(y[anchor])-k*anchor
    if not np.isfinite(k) or abs(m)>np.finfo(np.float32).max:
        return None
    return point,k,float(np.float32(m)),reset

def _height(y, interval, descriptor):
    """Unclipped local maximum over a snapshot, measured from its own tangent."""
    a,b,_ = interval
    values = y[a:b+1]
    if "skimK" in descriptor:
        line = np.arange(a,b+1,dtype=np.float64)
        line *= descriptor["skimK"]
        line += descriptor["skimM"]
        values = values-line.astype(np.float32)
    return values.max()

def _passes_ratio(parent_height,child_height,edge,anchor,descriptor,ratio):
    """Compare the signed quotient, preserving the stored Single values."""
    floor = (np.float32(descriptor["skimK"]*anchor+descriptor["skimM"])
             if "skimK" in descriptor else np.float32(0))
    level = np.float32(edge)-floor
    with np.errstate(divide="ignore",invalid="ignore",over="ignore"):
        quotient = (np.float32(parent_height)-level)/(np.float32(child_height)-level)
    return bool(quotient > ratio)

def auto_skim(signal, base, limits, ratio, *, dx=1.):
    """Return (limits, segments) for local_table78.table before area ranking.

    Input intervals are disjoint and ordered. A successful merge expands a
    parent in place. Subsequent passes may partly overlap a previous support.
    Bounds retain one row per input in original order, including point
    contacts. The caller performs any windowing and rejection after this.
    """
    ratio=float(ratio)
    if not 1<=ratio<=10000:
        raise ValueError("Peak skim ratio 需在 1–10000 之间。")
    ratio=np.float32(ratio)
    signal = np.asarray(signal,dtype=np.float32)
    base = np.asarray(base,dtype=np.float32)
    if signal.ndim!=1 or signal.shape!=base.shape:
        raise ValueError("切线信号和基线必须为等长一维数组。")
    y=signal-base
    if not np.isfinite(y).all():
        raise ValueError("切线信号必须有限。")
    bounds=[]
    for l,r,positive in limits:
        a,b=index(l),index(r)
        if (not 0<=a<b<len(y) or (bounds and a<bounds[-1][1])
                or not isinstance(positive,(bool,np.bool_))):
            raise ValueError("自动切线需要按顺序排列且互不重叠的峰界。")
        bounds.append((a,b,bool(positive)))
    count=len(bounds)
    specs=[]
    for i,(a,b,_) in enumerate(bounds):
        left=bool(i and bounds[i-1][1]==a)
        right=bool(i+1<count and bounds[i+1][0]==b)
        specs.append(dict(leftType="DropLine" if left else "BaseLine",
                          rightType="DropLine" if right else "BaseLine"))
    if count<2:
        return bounds,specs
    gradient=_gradient(y,dx)

    def attempt(i,direction,measured):
        a,b,positive=bounds[i]
        if not positive or b-a<=5:
            return
        outer=b if direction>0 else a
        anchor=outer
        desc=specs[i]
        height=None
        groups=[]
        for j in range(i+direction,count if direction>0 else -1,direction):
            l,r,pos=bounds[j]
            near,far=(l,r) if direction>0 else (r,l)
            if not pos or near!=outer or r-l<3:
                break
            ml,mr,_=measured[j]
            edge,opposite=(ml,mr) if direction>0 else (mr,ml)
            if y[edge]<=y[opposite]:
                break
            if height is None:
                height=_height(y,measured[i],desc)
            child_height=_height(y,measured[j],specs[j])
            if not _passes_ratio(height,child_height,y[edge],near,desc,ratio):
                break
            contact=_contact(y,gradient,anchor,near,far)
            if contact is None:
                break
            end,k,m,reset=contact
            if reset:
                anchor=near
            if not groups or reset:
                groups.append([])
            groups[-1].append((j,end,k,m))
            outer=far

        if not groups:
            return
        border="rightType" if direction>0 else "leftType"
        terminal=groups[-1][-1][0]
        desc[border]=specs[terminal][border]
        outer=bounds[terminal][1 if direction>0 else 0]
        bounds[i]=(a,outer,True) if direction>0 else (outer,b,True)
        for group in groups:
            last,end,k,m=group[-1]
            first=group[0][0]
            for at,(j,prior,_,_) in enumerate(group):
                l,r,_=bounds[j]
                measured[j]=bounds[j]
                if at==len(group)-2:
                    measured[j]=(l,prior,True) if direction>0 else (prior,r,True)
                if j==last:
                    bounds[j]=(l,end,True) if direction>0 else (end,r,True)
                specs[j]=dict(leftType="Skim" if j==(first if direction>0 else last) else "SkimDrop",
                              rightType="Skim" if j==(last if direction>0 else first) else "SkimDrop",
                              skimK=k,skimM=m)

    for direction,order in ((1,range(count-2)),(-1,range(count-1,0,-1))):
        measured=bounds.copy()
        for i in order:
            attempt(i,direction,measured)
    return bounds,specs
