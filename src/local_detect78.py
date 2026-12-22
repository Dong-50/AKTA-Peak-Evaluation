"""Independent discrete peak detector for the offline viewer. NumPy only."""
from __future__ import annotations

import numpy as np

def _smooth(y):
    """Centred median of nine, then centred mean of five. Shrink both ends."""
    n = y.size
    med = y.copy()
    if n >= 9:
        up = y[1:] > y[:-1]
        down = y[1:] < y[:-1]
        def any_eight(mask):
            a = mask[:-1] | mask[1:]
            b = a[:-2] | a[2:]
            return b[:-4] | b[4:]
        changed = np.flatnonzero(any_eight(up) & any_eight(down))
        windows = np.lib.stride_tricks.sliding_window_view(y, 9)
        for start in range(0, len(changed), 32768):
            ix = changed[start:start+32768]
            work = windows[ix]
            work.partition(4, axis=1)
            med[ix+4] = work[:, 4]
    for r in range(1, min(4, (n+1)//2)):
        med[r] = np.partition(y[:2*r+1], r)[r]
        med[-1-r] = np.partition(y[-2*r-1:], r)[r]
    a = med.astype(np.float64)
    if n >= 5:
        mid = ((a[:-4]+a[4:]) + (a[1:-3]+a[3:-1]) + a[2:-2]) / 5
        med[2:-2] = mid
    if n >= 3:
        med[1] = (a[0]+a[1]+a[2])/3
        med[-2] = (a[-1]+a[-2]+a[-3])/3
    return med

def _valleys(v, starts):
    """First minimum in each disjoint interval [start, next_start)."""
    if len(starts) < 48:
        return np.fromiter((i+np.argmin(v[i:j]) for i,j in zip(starts, np.r_[starts[1:],len(v)])),
                           dtype=np.intp, count=len(starts))
    best = np.minimum.reduceat(v, starts)
    widths = np.diff(np.r_[starts, len(v)])
    positions = np.flatnonzero(v[starts[0]:] == np.repeat(best, widths))+starts[0]
    return positions[np.searchsorted(positions, starts)]

def _ordinary(y, smooth, negative):
    """Run-local two-step turns, first valleys, and inclusive raw extrema."""
    n = len(y)
    sign = np.sign(smooth).astype(np.int8)
    same = np.r_[sign[:-1] == sign[1:], False]
    ends = np.flatnonzero(~same)
    starts = np.r_[0, ends[:-1]+1]
    use = sign[starts] != 0 if negative else sign[starts] > 0
    starts, ends = starts[use], ends[use]
    if not len(starts):
        return None
    magnitude = np.abs(smooth)
    next1 = np.r_[magnitude[1:],0]
    next1[~same] = 0
    next2 = np.r_[next1[1:],0]
    next2[~same] = 0
    up = (magnitude < next1) & (magnitude < next2)
    down = (magnitude > next1) & (magnitude > next2)
    turns = up | down
    if not negative:
        turns &= sign > 0
    indices = np.flatnonzero(turns)
    run = np.searchsorted(starts,indices,side="right")-1
    long = ends > starts
    armed = long | np.r_[False,long[:-1]]
    falling = down[indices]
    new = np.r_[True,run[1:] != run[:-1]]
    tip = falling & ((new & armed[run]) | (~new & np.r_[False,~falling[:-1]]))
    tips = indices[tip]
    if not len(tips):
        return None
    run = run[tip]
    joined = run[1:] == run[:-1]
    left, right = starts[run], ends[run]
    tail = right < n-1
    if np.any(y[left]==0) or np.any(y[right]==0):
        raw = np.flatnonzero(y)
        if not len(raw):
            return None
        first = np.r_[raw,n][np.searchsorted(raw,left)]
        last = np.r_[-1,raw][np.searchsorted(raw,right,side="right")]
        left = np.maximum(left,np.minimum(first-1,tips))
        right = np.minimum(right,np.maximum(last,tips))
    right += tail
    if joined.any():
        split = _valleys(magnitude[:tips[-1]],tips[:-1])
        right[:-1][joined] = split[joined]
        left[1:][joined] = split[joined]
        ix = np.flatnonzero(joined)+1
        padded = np.r_[y,0]
        keep = np.ones(len(tips),dtype=bool)
        for positive,op in ((True,np.maximum),(False,np.minimum)):
            j = ix[(sign[tips[ix]]>0)==positive]
            if not len(j):
                continue
            bounds = np.column_stack((left[j],right[j]+1)).ravel()
            peak = op.reduceat(padded,bounds)[::2].astype(np.float64)
            value = y[left[j]].astype(np.float64)
            keep[j] = np.where(peak>0,40*value<=39*peak, (peak==0)|(40*value>=39*peak))
        left = left[keep]
        right = right[np.r_[keep[1:],True]]
        tips = tips[keep]
    positive = sign[tips]>0
    valid = right>left
    if not valid.any():
        return None
    return left[valid],right[valid],positive[valid]

def _near(x, values):
    """Closest grid samples, choosing the earlier index on a tie."""
    j = np.searchsorted(x,values).clip(1, len(x)-1)
    return np.where(values-x[j-1] <= x[j]-values, j-1, j)

def _snap(x, y, marks, window):
    if marks is None or len(marks)<2:
        raise ValueError("贴管模式需至少两个 Fraction 边界")
    events = np.asarray([v for v,_ in marks],dtype=np.float32)
    if not np.all(np.isfinite(events)) or np.any(events[1:]<=events[:-1]):
        raise ValueError("Fraction 边界必须有限且严格递增")
    if window is not None:
        events = events[(events>=window[0]) & (events<=window[1])]
    if len(events)<2:
        return None
    edges = np.unique(_near(x,events.astype(np.float64)))
    count = edges.size-1
    if count<1:
        return None
    if count<=3:
        return edges[:1],edges[-1:],np.array([True])
    sums = np.add.reduceat(y,edges,dtype=np.float64)[:-1] + y[edges[1:]]
    means = sums / (np.diff(edges)+1)
    delta = np.diff(means)
    delta[1000*np.abs(delta)<np.ptp(means)] = 0
    steps = np.flatnonzero(delta)
    if not len(steps):
        return edges[:1],edges[-1:],np.array([True])
    rising = delta[steps]>0
    lows = np.flatnonzero(~np.r_[False,rising] & np.r_[rising,True])
    group = np.r_[0,steps+1,count]
    l = group[lows[lows<len(rising)]+1]
    r = group[lows[lows>0]]
    if not rising[0]:
        l = np.r_[0,l]
    else:
        l[0]-=1
    if rising[-1]:
        r = np.r_[r,count]
    return edges[l],edges[r],np.ones(len(l),dtype=bool)

def _recover_uv_valleys(y, groups, noise):
    """Recover a sustained dip lost in the nine-sample detection median."""
    if len(y)<15:
        return groups
    high=np.minimum(np.minimum(y[:-2],y[1:-1]),y[2:])
    pair=np.maximum(high[:-1],high[1:])
    flank=np.maximum(pair[:-2],pair[2:])
    shoulder=np.minimum(flank[:-9],flank[9:])
    dip=np.maximum(np.maximum(y[6:-8],y[7:-7]),y[8:-6])
    ix=np.flatnonzero((shoulder>noise)&(dip<=.8*shoulder)&(shoulder-dip>noise))+7
    if not len(ix):
        return groups
    starts,ends,positive=groups
    owner=np.searchsorted(ends,ix).clip(max=len(ends)-1)
    ok=positive[owner]&(starts[owner]<=ix-7)&(ix+7<=ends[owner])
    if not ok.any():
        return groups
    ix=ix[ok]
    owner=owner[ok]
    runs=np.r_[0,np.flatnonzero(np.diff(ix)>6)+1]
    best=_valleys(y[ix],runs)
    i=owner[best]
    return (np.insert(starts,i+1,ix[best]),np.insert(ends,i,ix[best]),
            np.insert(positive,i,True))

def _compact_uv(x, y, common, left, right, signs, first):
    """Keep each selected ordinary UV peak's core on the raw residual grid."""
    left=left.copy()
    right=right.copy()
    gate=int(np.searchsorted(x,first)) if first is not None else 0
    def crossing(arm,shared):
        height=float(arm[0])
        level=height/5
        if shared and len(arm)>1:
            valley=float(arm[-1])
            if valley>=level:
                level=valley+(height-valley)/5
            arm=arm[:-1]
        low=arm.astype(np.float64)<level
        if len(low)>=3:
            settled=low[:-2]&low[1:-1]&low[2:]
            k=int(settled.argmax())
            if settled[k]:low=low[:k]
        return len(low)-1-int(low[::-1].argmin())

    shared_left=np.isin(left,common)
    shared_right=np.isin(right,common)
    for i in np.flatnonzero(signs):
        a,b=max(int(left[i]),gate),int(right[i])
        if a>=b:
            left[i]=b
            continue
        peak=a+int(y[a:b+1].argmax())
        if y[peak]<=0:
            left[i]=b
            continue
        left[i]=peak-crossing(y[a:peak+1][::-1],shared_left[i] and a==left[i])
        right[i]=peak+crossing(y[peak:b+1],shared_right[i])
    return left,right

def _pick_positions(x, y, left, right, signs, first, band, offset):
    if __package__:
        from .local_table78 import _apex
    else:
        from local_table78 import _apex
    step=float(np.float32((x[-1]-x[0])/(len(x)-1)))
    zero=float(np.float32(offset))
    origin=float(np.float32(float(np.float32(x[0]))+zero))
    def pos(idx):
        return (np.asarray(idx*step+origin,dtype='f')-np.float32(zero))
    where,far=pos(left),pos(right)
    crossing=np.zeros(len(left),dtype=bool)
    for bound in (first,*(band or ())):
        if bound is not None:
            crossing|=(where<=bound)&(far>=bound)
    for j in np.flatnonzero(crossing):
        a,b=int(left[j]),int(right[j])
        v=y[a:b+1]
        where[j]=pos(a+_apex(v if signs[j] else -v,(b-a)//2))
    return where

def _rank(y, left, right, signs, top, preferred=None):
    if len(left)<48:
        scores=np.fromiter((abs(float(y[a:b+1].sum(dtype=np.float64))-
                                (float(y[a])+float(y[b]))*.5) for a,b in zip(left,right)),
                           dtype=np.float64,count=len(left))
    else:
        strips = np.empty(len(y),dtype=np.float64)
        np.add(y[:-1],y[1:],out=strips[:-1],dtype=np.float64)
        strips[-1] = 0
        bounds = np.column_stack((left,right)).ravel()
        scores = np.abs(np.add.reduceat(strips,bounds)[::2])*.5
    order=np.argsort(-scores,kind="stable") if preferred is None else np.lexsort((-scores,~preferred))
    chosen=np.sort(order[:top])
    return left[chosen],right[chosen],signs[chosen]

def detect_all(x, signal, base, *, top=3, negative=True, fractions=None, snap=False,
               peak_window=None, compact_uv=False, **kw):
    """Return (ordered [(left_index, right_index, positive), ...], unfiltered_count).

    Supply a uniformly sampled increasing x grid, raw signal and matching baseline.
    Peak-window limits and fraction markers use x coordinates, not array indices.
    """
    try:
        limit = int(top)
    except (ValueError,TypeError,OverflowError):
        raise ValueError("top 应为非负整数") from None
    if not 0<=limit<=100000 or limit!=top:
        raise ValueError("top 应为非负整数")
    x = np.asarray(x,dtype=np.float64)
    with np.errstate(over="ignore", invalid="ignore"):
        signal = np.asarray(signal,dtype=np.float32)
        base = np.asarray(base,dtype=np.float32)
        if x.ndim!=1 or x.shape!=signal.shape or x.shape!=base.shape:
            raise ValueError("横轴、信号和基线必须为等长一维数组")
        y = signal-base
    if not np.isfinite(x).all() or not np.isfinite(y).all() or (x[1:]<=x[:-1]).any():
        raise ValueError("横轴必须严格递增，信号和基线必须有限")
    if len(x)<2:
        return [],0
    window=None
    if peak_window is not None:
        window=np.asarray(peak_window,dtype=np.float32)
        if window.shape!=(2,) or not np.isfinite(window).all() or window[0]>=window[1]:
            raise ValueError("峰窗的起止顺序不正确。")
        if window[1]<x[0] or window[0]>x[-1]:
            return [],0
    trim=compact_uv and not snap
    if snap:
        grouped = _snap(x,y,fractions,window)
        if grouped is None:
            return [],0
        l,r,signs = grouped
    else:
        smooth=_smooth(y)
        groups=_ordinary(y,smooth,negative)
        if groups is None:
            return [],0
        if trim:
            noise=6*float(np.median(np.abs(y-smooth),overwrite_input=True))
            groups=_recover_uv_valleys(y,groups,noise)
        l,r,signs=groups
    detected = len(l)
    borders=kw.get('borders')
    if (borders is not None or trim) and not snap:
        common=r[:-1][(r[:-1]==l[1:]) & (signs[:-1]==signs[1:])]
    if trim and noise>0:
        edges=np.column_stack((l,r)).ravel()
        strength=np.maximum.reduceat(smooth,edges)[::2]
        keep=(~signs)|(np.maximum(strength,smooth[r])>noise)
        l,r,signs=l[keep],r[keep],signs[keep]
    if not snap and window is not None:
        start,end=_near(x,window.astype(np.float64))
        l=np.maximum(l,start)
        r=np.minimum(r,end)
        valid=r>l
        l,r,signs=l[valid],r[valid],signs[valid]
    preferred=first=None
    if kw.get('preference') is not None and len(l):
        first,band=kw['preference']
        pos=_pick_positions(x,y,l,r,signs,first,band,kw.get('offset',0.))
        if first is not None:
            keep=pos>=first
            l,r,signs,pos=l[keep],r[keep],signs[keep],pos[keep]
        if band:
            preferred=(pos>=band[0])&(pos<=band[1])
    if 0<limit<len(l):
        l,r,signs=_rank(y,l,r,signs,limit,preferred)
    if trim:
        before_l,before_r=l,r
        l,r=_compact_uv(x,y,common,l,r,signs,first)
        valid=r>l
        if not valid.all():
            l,r,signs=l[valid],r[valid],signs[valid]
            before_l,before_r=before_l[valid],before_r[valid]
    if borders is not None:
        def flags(at):
            if snap:return y[at]>0
            if not len(common):return np.zeros(len(at),dtype=bool)
            indices=np.minimum(np.searchsorted(common,at),len(common)-1)
            return common[indices]==at
        lf,rf=flags(l),flags(r)
        if trim:
            lf|=l!=before_l
            rf|=r!=before_r
        borders.extend(dict(leftType='DropLine' if a else 'BaseLine',
                            rightType='DropLine' if b else 'BaseLine')
                       for a,b in zip(lf,rf))
    return list(zip(l.tolist(),r.tolist(),signs.tolist())),detected

def detect(x, signal, base, *, top=3, negative=True, fractions=None, snap=False,
           peak_window=None, **kw):
    """Return peak index intervals in ascending x order."""
    return detect_all(x,signal,base,top=top,negative=negative,fractions=fractions,
                      snap=snap,peak_window=peak_window,**kw)[0]
