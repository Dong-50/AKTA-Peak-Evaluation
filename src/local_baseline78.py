"""Independent array baselines. Only NumPy is required.

Derivative, opening, guides, spline and polarity handling are local array
operations. Classic guide selection remains an approximation. No vendor
assembly, helper process, archived result or alternate backend is used here.
"""
from __future__ import annotations

import math

import numpy as np

_BLOCK = 32768

def _median9(a):
    """Truncate both sides symmetrically instead of replicating edge values."""
    result = np.empty_like(a)
    for edge in range(4):
        k = 2*edge + 1
        result[edge] = np.partition(a[:k], edge)[edge]
        result[-1-edge] = np.partition(a[-k:], edge)[edge]
    windows = np.lib.stride_tricks.sliding_window_view(a, 9)
    def across_eight(flags):
        two = flags[:-1] | flags[1:]
        four = two[:-2] | two[2:]
        return four[:-4] | four[4:]
    rising = across_eight(a[1:] > a[:-1])
    falling = across_eight(a[1:] < a[:-1])
    changing = rising & falling
    if np.any(a == 0):
        zero = (a[:-1] == 0) | (a[1:] == 0)
        changing |= across_eight(zero)
    if changing.sum() * 3 > len(windows) * 2:
        for pos in range(0, len(windows), _BLOCK):
            w = windows[pos:pos+_BLOCK]
            result[pos+4:pos+4+len(w)] = np.partition(w, 4, axis=1)[:, 4]
    else:
        result[4:-4] = a[4:-4]
        changed = np.flatnonzero(changing)
        for pos in range(0, len(changed), _BLOCK):
            ix = changed[pos:pos+_BLOCK]
            w = windows[ix]
            w.partition(4, axis=1)
            result[ix+4] = w[:,4]
    return result

def _extrema(a, span, op):
    """Every complete interval is a block suffix followed by a block prefix."""
    side = span//2
    pad = (-(len(a)+2*side)) % span
    z = np.pad(a, (side, side+pad), mode='edge').reshape(-1, span)
    right = op.accumulate(z, axis=1).reshape(-1)
    left = op.accumulate(z[:, ::-1], axis=1)[:, ::-1].reshape(-1)
    return op(left[:len(a)], right[span-1:span-1+len(a)])

def _opening(a, width):
    span = min(width | 1, (len(a)-1) | 1)
    return _extrema(_extrema(a, span, np.minimum), span, np.maximum)

def _guides(opened, distance):
    """First, eligible plateau midpoints, last. Equality of gaps is excluded."""
    changes = np.flatnonzero(opened[:-1] != opened[1:]) + 1
    edges = np.r_[0, changes, len(opened)]
    mid = (edges[:-1]+edges[1:]-1)//2
    candidates = mid[np.diff(edges) >= 4]
    gap = max(5, distance)
    chosen = [0]
    for i in candidates.tolist():
        if i - chosen[-1] > gap:
            chosen.append(i)
    chosen.append(len(opened)-1)
    return np.asarray(chosen, dtype=np.intp)

def _derivative(a, dx):
    """Five samples per interior derivative. Extend the result at both ends."""
    signal = np.asarray(a,dtype=np.float32).astype(np.float64)
    with np.errstate(over='ignore',under='ignore'):
        step = np.float32(dx)
    if not (0 < step < np.inf):
        raise ValueError('采样间距超出单精度范围。')
    with np.errstate(over='ignore'):
        reciprocal = float(np.float32(1)/step)
    if not math.isfinite(reciprocal):
        raise ValueError('采样频率超出单精度范围。')
    interior = 2*signal[4:]+signal[3:-1]-signal[1:-3]-2*signal[:-4]
    interior *= reciprocal
    interior /= 10
    bound = 1.62039220043711e38
    np.clip(interior,-bound,bound,out=interior)
    return np.pad(interior.astype(np.float32),2,mode='edge')

def _widest(a, dx=1.):
    slopes = _derivative(a,dx)
    active = np.flatnonzero(slopes)
    if not active.size:
        return 0
    rising = slopes[active] > 0
    starts = active[1:][(~rising[:-1]) & rising[1:]]
    if not rising[-1]:
        starts = np.append(starts, len(a))
    return int(np.diff(starts, prepend=-1).max(initial=0))

def _abscissas(x):
    """Coefficients for six times the abscissa, with Single control data."""
    points = np.pad(np.asarray(x,dtype=np.float32),2,mode='edge')
    a,b,c,d = np.lib.stride_tricks.sliding_window_view(points,4).T
    return np.column_stack((a+4*b+c,3*(c-a),3*(a+c)-6*b,d+3*(b-c)-a)).tolist()

def _spline(x, y, *, single_delta=True):
    """Fit sparse positions in order, then interpolate between them."""
    last = int(x[-1])
    grid = np.arange(0,last+1,10,dtype=np.intp)
    partial = grid[-1] != last
    if partial:
        grid = np.append(grid,last)
    anchors = np.zeros(len(grid),dtype=np.float32)
    anchors[0] = y[0]
    segments = _abscissas(x)
    controls = np.pad(np.asarray(y,dtype=np.float32),2,mode='edge').tolist()
    ceiling = 1.000001
    if np.all(y==y[0]):
        anchors.fill(y[0])
        a,b,c,d = segments[-1]
        if not partial and ((d*ceiling+c)*ceiling+b)*ceiling+(a-6*last)<0:
            anchors[-1] = 0.
    else:
        i = 1
        positions = (6*grid).tolist()
        count = len(positions)
        for j,(a,b,c,d) in enumerate(segments):
            lo = 0.
            p,q,r,s = controls[j:j+4]
            upper = ((d*ceiling+c)*ceiling+b)*ceiling
            while i < count:
                offset = a-positions[i]
                lower = ((d*lo+c)*lo+b)*lo+offset
                if (lower<0)==(upper+offset<0):
                    break
                hi = ceiling
                while hi-lo>.005:
                    t = (hi+lo)*.5
                    if ((((d*t+c)*t+b)*t+offset)<0)==(lower<0):
                        lo = t
                    else:
                        hi = t
                sq = lo*lo
                cube = sq*lo
                weights = (3*(sq-lo)+1-cube,3*cube-6*sq+4,3*(lo-cube+sq)+1)
                anchors[i] = (p*weights[0]+q*weights[1]+r*weights[2]+s*cube)/6
                i += 1
                if partial and i==count-1:
                    anchors[i] = s
    values = anchors if single_delta else anchors.astype(np.float64)
    slopes = np.diff(values).astype(np.float64,copy=False)/np.diff(grid)
    out = np.empty(last+1,dtype=np.float32)
    out[grid] = anchors
    full = len(slopes)-int(partial)
    if full:
        rows = out[:10*full].reshape(-1,10)
        rows[:,1:] = anchors[:full,None]+slopes[:full,None]*np.arange(1,10)
    if partial:
        start = grid[-2]
        out[start+1:last] = anchors[-2]+slopes[-1]*np.arange(1,last-start)
    return out

def _adjust(fit, signal, accept_negative):
    if not accept_negative:
        np.copyto(fit,signal,where=signal<fit)
    return fit

def _classic_guides(a, span, noise, slope_limit):
    n = len(a)
    smooth = np.convolve(a.astype(np.float64), np.full(9,1/9), mode='same')
    for i in range(4):
        smooth[i] = np.mean(a[:2*i+1],dtype=np.float64)
        smooth[-i-1] = np.mean(a[-2*i-1:],dtype=np.float64)
    stride = max(1,span//3)
    sections = []
    left = 0
    while left+span < n:
        right = left+span
        slope = (smooth[right]-smooth[left])/span
        if abs(slope) <= slope_limit:
            while True:
                end = min(n,right+1)
                model = smooth[left]+slope*np.arange(end-left)
                failure = np.flatnonzero(np.abs(smooth[left:end]-model) > noise/2)
                if failure.size or end == n:
                    break
                right = left + 2*(right-left)
            stop = int(left+failure[0]-1) if failure.size else n-1
            if stop >= left+span:
                sections.append((left,stop,slope))
                left = stop
        left += stride
    if not sections:
        return np.array([0,n-1]), a[[0,-1]]
    score,previous = [],[]
    for i,(left,right,_) in enumerate(sections):
        best,prev = 0,-1
        for j in range(i):
            edge = sections[j][1]
            if score[j] > best and abs(smooth[left]-smooth[edge]) <= (left-edge)*slope_limit:
                best,prev = score[j],j
        score.append(best+right-left)
        previous.append(prev)
    k = int(np.argmax(score))
    chosen = []
    while k >= 0:
        chosen.append(sections[k])
        k = previous[k]
    gap = max(3,n//218)
    ids = {0,n-1}
    for l,r,_ in chosen:
        ids.update((l,r))
        ids.update(range(l+gap-l%gap,r,gap))
    x = np.asarray(sorted(ids),dtype=np.intp)
    y = smooth[x]
    l,_,s = chosen[-1]
    y[0] = min(float(a.max()),smooth[l]-l*s)
    l,_,s = chosen[0]
    y[-1] = min(smooth[-1],smooth[l]+(n-1-l)*s)
    return x,y.astype(np.float32)

def baseline(y, dx, width, mode, *, negative=True):
    """Return a float64 baseline and JSON-ready metadata for a regular grid."""
    if mode not in ('morph','classic'):
        raise ValueError('基线模式需要 morph 或 classic。')
    dx, width = float(dx), float(width)
    if not math.isfinite(dx) or dx <= 0:
        raise ValueError('采样间距须为正的有限数。')
    if not math.isfinite(width) or not 0 < width <= 1e6:
        raise ValueError('形态学倍率须大于零且不超过 1000000。')
    raw = np.asarray(y,dtype=np.float64)
    if raw.ndim != 1 or len(raw) < 20:
        raise ValueError('基线计算至少需要 20 个连续采样点。')
    if not (raw.min() >= -1e30 and raw.max() <= 1e30):
        raise ValueError('信号或参数不是可接受的有限数')
    a = raw.astype(np.float32)
    n = len(a)
    low,high = a.min(),a.max()
    span = float(high)-float(low)
    noise = float(np.float32(float(np.float32(3.1e-5))+span*float(np.float32(.0035))))
    info = dict(structurePoints=None, minimumDistancePoints=None,
                shortestSegment=None, maxLevel=None, slopeLimit=None, noise=noise)
    if mode == 'morph':
        widest = _widest(a,dx)
        window = min(n-2, max(5,int(widest*width)))
        gap = min(n-2,max(3,widest))
        opened = _opening(_median9(a),window)
        indices = _guides(opened,gap)
        levels = opened[indices]
        info.update(structurePoints=window, minimumDistancePoints=gap)
    else:
        segment = max(5,(n-1)//48)
        slope = float(high-low)/(n-1)
        indices, levels = _classic_guides(a,segment,noise,slope)
        info.update(shortestSegment=segment,maxLevel=float(a.max()),slopeLimit=slope/dx)
    fit = _spline(indices,levels,single_delta=False)
    info['guidePoints'] = len(indices)
    _adjust(fit,a,mode=='classic' and negative)
    return fit.astype(np.float64),info
