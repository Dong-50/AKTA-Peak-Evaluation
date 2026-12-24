"""Independent numeric entry point. No vendor host, file access or subprocess."""
from bisect import bisect_left, bisect_right
from functools import lru_cache
from hashlib import blake2b
from types import SimpleNamespace
import math
import numpy as np
if __package__:
    from .local_skims78 import auto_skim
    from .local_table78 import table, amount, total_area, _resolution, _output, evaluated_area, _single, _nearest as _grid_index, _apex
    from .local_detect78 import detect_all
    from .local_baseline78 import baseline as baseline78
else:
    from local_skims78 import auto_skim
    from local_table78 import table, amount, total_area, _resolution, _output, evaluated_area, _single, _nearest as _grid_index, _apex
    from local_detect78 import detect_all
    from local_baseline78 import baseline as baseline78

def _float(x):
    n=float(x)
    if not math.isfinite(n) or abs(n)>1e30:
        raise ValueError('信号或参数不是可接受的有限数')
    return n

def _series(x,y,minimum=2):
    if len(x)!=len(y) or not minimum<=len(x)<=1000000:
        raise ValueError('信号和坐标须一一对应，且满足最小点数。')
    a,b=np.asarray(x,dtype='d'),np.asarray(y,dtype='d')
    if a.ndim!=1 or b.ndim!=1 or not (np.max(np.abs(a))<=1e30 and np.max(np.abs(b))<=1e30):
        raise ValueError('信号或参数不是可接受的有限数')
    if not (a[1:]>a[:-1]).all():raise ValueError('横坐标须逐点递增，无法恢复重复或逆序点')
    return a,b

def _grid(x):
    dx=(float(x[-1])-float(x[0]))/(len(x)-1)
    residual=float(np.max(np.abs(x-(np.arange(len(x))*dx+float(x[0])))))/dx
    if dx<1e-9 or residual>0.05:raise ValueError('横轴需要等间距，最大网格误差 %.5g 点'%residual)
    return dx,residual

def conductivity_columns(x,y):
    if len(x)<2:return None
    a,b=_series(x,y)
    try:_grid(a)
    except ValueError:return None
    return SimpleNamespace(x=a,y=b)

def _nearest(a,x):
    i=bisect_left(a,x)
    if i==len(a) or i and x-a[i-1]<=a[i]-x:return i-1
    return i

@lru_cache(maxsize=2)
def _fit(raw,dx,width,mode,neg):
    v,m=baseline78(np.frombuffer(raw,dtype='d'),dx,width,mode,negative=neg)
    return np.array(v,dtype=np.float32),dict(m)

def clear_cache():
    _fit.cache_clear()

def _intervals(x,signal,ranges,segments):
    intervals=[]
    for z in ranges:
        if len(z) not in (2,3):raise ValueError('每个峰需要左右两个横坐标。')
        if len(z)==3 and type(z[2]) is not bool:raise ValueError('峰方向标记必须为布尔值')
        l,r=map(_float,z[:2])
        if r>x[-1]+(x[-1]-x[-2]) or l<x[0]-(x[1]-x[0]):raise ValueError('手动峰界超出积分窗口')
        i,j=_nearest(x,l),_nearest(x,r)
        if j<i or r<l or (not segments and (j==i or intervals and i<intervals[-1][1])):
            raise ValueError('手动峰区间需有序、非空且不能重叠。')
        intervals.append((i,j,z[2] if len(z)==3 else bool(np.sum(signal[i:j+1],dtype='d')>=0)))
    return intervals

def _edit(rows,x,net,edit,snap,fr,window):
    n=len(rows)
    k=edit['kind']
    i=edit['index']
    if type(i)!=int or not 0<=i<n or k in ('join','adjacent') and i+1>=n:
        raise ValueError('需要选择有效的峰。')
    if k not in ('join','exclude','split','adjacent','left','right'):raise ValueError('未知峰编辑操作')
    l,r,sign=rows[i]
    target=asked=None
    start,end=window or (x[0],x[-1])
    dx=(x[-1]-x[0])/(len(x)-1)
    grid=[float(np.float32(v)) for v,label in fr if start<=v<=end]
    if snap and not grid:raise ValueError('积分窗口内没有馏分界。')
    if k in ('left','right','adjacent'):
        asked=_float(edit['value'])
        target=float(np.float32(asked))
        if k=='adjacent':a,b,sign2=rows[i+1]
        if snap:
            lo=_nearest(grid,x[l]);hi=_nearest(grid,x[b if k=='adjacent' else r])
            if hi==lo:raise ValueError('起点和终点落在同一馏分界')
            pick=_nearest(grid,target)
            if k in ('left','adjacent') and pick==hi:pick-=1
            elif k in ('right','adjacent') and pick==lo:pick+=1
            if not 0<=pick<len(grid):raise ValueError('没有可用馏分界。')
            target=grid[pick]
        idx=_nearest(x,target)
        if k=='adjacent':
            rows[i:i+2]=[(l,idx,sign),(idx,b,sign2)]
        elif k=='left':rows[i]=(idx,r,sign)
        else:rows[i]=(l,idx,sign)
    elif k=='split':
        if r-l<3:raise ValueError('分峰需要至少三个采样间隔')
        target=float(np.float32(x[l]))+float(np.float32(x[r]-x[l]))*.5
        if snap:
            internal=[v for v in grid if x[l]+dx/2<=v<=x[r]-dx/2]
            if not internal:raise ValueError('峰内没有可分割的馏分界')
            target=internal[_nearest(internal,target)]
        idx=_nearest(x,target)
        rows[i:i+1]=[(l,idx,sign),(idx,r,sign)]
    elif k=='exclude':
        del rows[i]
    else:
        a,b,sgn=rows[i+1]
        if a!=r or sgn!=sign or np.sum(net[l:r+1],dtype='d')*np.sum(net[a:b+1],dtype='d')<=0:
            raise ValueError('只能合并共享边界且同号的峰。')
        rows[i:i+2]=[(l,b,sign)]
    if any(a>=b or j and rows[j-1][1]>a for j,(a,b,_) in enumerate(rows)):
        raise ValueError('移动后峰重叠或峰宽为零，请调整位置。')
    return dict(kind=k,index=i,before=n,after=len(rows),target=target,requested=asked,snap=bool(snap))

def _edit_skim(rows,segments,x,net,edit):
    k,i=edit['kind'],edit['index']
    n=len(rows)
    if len(segments)!=n or type(i)!=int or not 0<=i<n:
        raise ValueError('切线峰表和所选区间不匹配。')
    segments=[dict(z) for z in segments]
    left,right,sign=rows[i]
    s=segments[i]
    if (k in ('adjacent','join') and i+1<n and rows[i+1][0]==right and sign==rows[i+1][2] and
            s.get('rightType')==segments[i+1].get('leftType')=='SkimDrop' and
            all(s.get(field)==segments[i+1].get(field) for field in ('skimK','skimM'))):
        if k=='adjacent':
            asked=_float(edit['value'])
            target=float(np.float32(asked))
            idx=_nearest(x,target)
            end=rows[i+1][1]
            if not left<idx<end:raise ValueError('移动后峰重叠或峰宽为零，请调整位置。')
            rows[i:i+2]=[(left,idx,sign),(idx,end,sign)]
            return rows,segments,dict(kind=k,index=i,before=n,after=n,target=target,requested=asked,snap=False)
        rows[i:i+2]=[(left,rows[i+1][1],sign)]
        s['rightType']=segments.pop(i+1)['rightType']
        return rows,segments,dict(kind=k,index=i,before=n,after=n-1,target=None,requested=None,snap=False)
    def related(j):
        a,b,_=rows[j]
        return segments[j].get('skimK') is not None or any(
            a<r and b>l for m,(l,r,_) in enumerate(rows) if m!=j)
    if related(i) or k in ('adjacent','join') and i+1<n and related(i+1):
        raise ValueError('7.8 的关联切线峰不能拆开编辑。')
    j=i+1 if k in ('adjacent','join') else i
    pair=rows[i:j+1]
    effect=_edit(pair,x,net,dict(edit,index=0),False,[],None)
    if k=='exclude':segments.pop(i)
    elif k=='join':s['rightType']=segments.pop(i+1)['rightType']
    elif k=='split':
        segments.insert(i+1,dict(s,leftType='DropLine'))
        s['rightType']='DropLine'
    rows[i:j+1]=pair
    effect.update(index=i,before=n,after=len(rows))
    return rows,segments,effect

def _restore_skim_selection(state,visible,visible_segments,x,edit):
    """Put hidden cuts back before editing. Indices stay on the native grid."""
    if not isinstance(state,dict) or state.get('size')!=len(x):
        raise ValueError('切线峰布局与当前计算网格不一致。')
    bounds=state.get('bounds')
    segments=state.get('segments')
    if (not isinstance(bounds,list) or not isinstance(segments,list)
            or len(bounds)!=len(segments) or len(bounds)>len(x)):
        raise ValueError('切线峰布局不完整。')
    rows=[]
    lookup={}
    for j,span in enumerate(bounds):
        if (not isinstance(span,(tuple,list)) or len(span)!=3 or type(span[2])!=bool or
            type(span[0])!=int or type(span[1])!=int or not 0<=span[0]<=span[1]<len(x)
            or not isinstance(segments[j],dict)):
            raise ValueError('切线峰布局包含无效区间。')
        rows.append(tuple(span))
        lookup.setdefault(tuple(span[:2]),[]).append(j)
    subset=state.get("selected")
    if subset is not None:
        if (not isinstance(subset,list) or
            any(type(k)!=int or not 0<=k<len(rows) for k in subset) or
            len(set(subset))!=len(subset)):
            raise ValueError("切线峰布局中所选行无效。")
        allowed=set(subset)
    else:allowed=set(range(len(rows)))
    if len(visible_segments)!=len(visible):
        raise ValueError("切线参数和峰表不匹配。")
    keep=[]
    for (a,b,_),spec in zip(visible,visible_segments):
        options=[k for k in lookup.get((a,b),()) if k in allowed]
        if len(options)>1 and isinstance(spec,dict):
            options=[k for k in options if all(spec.get(f)==segments[k].get(f)
                     for f in ("skimK","skimM","beforeWindow78"))]
        if (len(options)>1 and subset is not None and len(visible)==len(subset)
                and subset[len(keep)] in options):
            options=[subset[len(keep)]]
        if len(options)!=1:
            raise ValueError("无法唯一匹配原切线峰边界。")
        keep.append(options[0])
        allowed.remove(options[0])
    if edit:
        i=edit.get('index')
        if type(i)!=int or not 0<=i<len(keep):
            raise ValueError('所选切线峰不存在。')
        if edit['kind'] in ('join','adjacent') and (i+1>=len(keep) or keep[i+1]!=keep[i]+1):
            raise ValueError('所选两行之间还有其他峰。')
        edit=dict(edit,index=keep[i])
    return rows,segments,keep,edit

def _visible_after_edit(keep,effect):
    i=effect['index']
    shift=effect['after']-effect['before']
    displayed=keep.index(i)
    if shift<0:
        keep.remove(i+int(effect['kind']=='join'))
    keep=[old+shift if old>i else old for old in keep]
    if shift>0:
        keep.insert(displayed+1,i+1)
    effect.update(index=displayed,before=len(keep)-shift,after=len(keep))
    return keep

def _clip_skim(limits, segments, window, origin, step, size, offset):
    left, right = window
    zero = _single(_float(offset))
    origin = _single(_single(origin) + zero)
    step = _single(step)
    def coord(k):
        return _single(_single(step * k + origin) - zero)
    lo, hi = (_grid_index(t, origin, step, size, zero) for t in window)
    kept, specs, outside = [], [], []
    for (a,b,positive),spec in zip(limits,segments):
        start, end = coord(a), coord(b)
        if start >= right or end <= left:
            outside.append((len(kept),a,b,bool(positive),spec))
            continue
        if start < left or end > right:
            spec = dict(spec, beforeWindow78=[int(a),int(b)])
            a = lo if start < left else a
            b = hi if end > right else b
        kept.append((a,b,positive))
        specs.append(spec)
    return kept,specs,outside

def measurement_grid(net, start, step):
    from base64 import b64encode
    return dict(start=float(start),step=float(np.float32(step)),
                net=b64encode(np.asarray(net,dtype='<f4').tobytes()).decode('ascii'))


def _align_detected(x, net, limits, segments, fractions, window, offset):
    """Snap selected limits on the same grid as the fraction columns, before integration."""
    if not limits or len(fractions)<2:
        return limits
    step=_single((x[-1]-x[0])/(len(x)-1))
    zero=_single(offset)
    origin=_single(_single(x[0])+zero)
    start,end=window or (x[0],x[-1])
    marks,positions=[],[]
    collecting=False
    for pos,label in fractions:
        valid=label.strip() not in ('','None') and 'waste' not in label.casefold()
        boundary=collecting or valid
        collecting=valid
        pos=_single(pos)
        if not boundary or not start-step/2<=pos<=end+step/2:
            continue
        index=_grid_index(pos,origin,step,len(x),zero)
        marks.append(index)
        positions.append(pos)
    if not marks or marks[0]==marks[-1]:
        return limits

    def apex(lo,hi,positive):
        samples=net[lo:hi+1]
        return lo+_apex(samples if positive else -samples,(hi-lo)//2)

    tops=[apex(*row) for row in limits]
    aligned=[]
    for i,(a,b,sign) in enumerate(limits):
        peak=tops[i]
        lo,hi=a,b
        if marks[0]<peak<marks[-1]:
            left=marks[min(_nearest(positions,x[a]),bisect_left(marks,peak)-1)]
            right=marks[max(_nearest(positions,x[b]),bisect_right(marks,peak))]
            if not i or left>tops[i-1]:
                lo=left
            if i+1==len(tops) or right<tops[i+1]:
                hi=right
            # Either edge can revert independently when the next peak shares this tube.
            if lo!=a and apex(lo,b,sign)!=peak:lo=a
            if hi!=b and apex(a,hi,sign)!=peak:hi=b
            if lo!=a and hi!=b and apex(lo,hi,sign)!=peak:lo,hi=a,b
        if i and aligned[-1][1]>lo:
            aligned[-1][1]=limits[i-1][1]
            lo=a
        aligned.append([lo,hi,sign])
    for (a,b,_),(lo,hi,_),segment in zip(limits,aligned,segments):
        if lo!=a:segment['leftType']='DropLine'
        if hi!=b:segment['rightType']='DropLine'
    return [tuple(row) for row in aligned]

def _box_peak(rows, segments, x, sig, net, edit, fractions, window, offset):
    i=edit['index']
    if type(i)!=int or not 0<=i<=len(rows):
        raise ValueError('Invalid peak index')
    first=rows[i-1][1] if i else 0
    last=rows[i][0] if i<len(rows) else len(x)-1
    if window:
        first=max(first,_nearest(x,window[0]))
        last=min(last,_nearest(x,window[1]))
    tip=_float(edit['value'])
    k=_nearest(x,tip)
    if not first<k<last or net[k]<=0:
        raise ValueError('No peak tip in this box.')
    a=max(first,min(k,bisect_left(x,tip-_float(edit['before']))))
    b=min(last,max(k,bisect_right(x,tip+_float(edit['after']))-1))
    ceiling=max(float(sig[k]),_float(edit['ceiling']))
    # A higher summit outside the box must not take over the integration.
    for direction,arm in ((-1,sig[first:k+1][::-1]),(1,sig[k:last+1])):
        higher=arm>ceiling
        if higher.any():
            cut=k+direction*int(arm[:int(higher.argmax())].argmin())
            if direction<0:first=cut
            else:last=cut
    a,b=max(a,first),min(b,last)
    # One envelope across the box. Only the outer flanks use a sustained crossing.
    level=float(net[k])/5
    def edge(arm):
        above=arm>=level
        below=~above
        if len(above)>=3:
            outside=below[:-2]&below[1:-1]&below[2:]
            end=int(outside.argmax())
            if outside[end]:above=above[:end]
        return len(above)-1-int(above[::-1].argmax()) if above.any() else 0
    left=a+int((net[a:k+1]>=level).argmax())
    right=b-int((net[k:b+1][::-1]>=level).argmax())
    left-=edge(net[first:left+1][::-1])
    right+=edge(net[right:last+1])
    if left>=k or right<=k:
        raise ValueError('No peak tip in this box.')
    segment=dict(leftType='DropLine',rightType='DropLine')
    row=(left,right,True)
    if edit.get('align') is True:
        row=_align_detected(x,net,[row],[segment],fractions,(x[first],x[last]),offset)[0]
    rows.insert(i,row)
    segments.insert(i,segment)
    return dict(kind='find',index=i,before=len(rows)-1,after=len(rows),target=tip,requested=tip,snap=bool(edit.get('align')))

def desktop_preference(unit,first=None,offset=0.):
    shift=_single(_float(offset))
    first=None if first is None else _single(_float(first)-shift)
    band=(_single(7.-shift),_single(20.-shift)) if unit.lower()=='ml' else None
    return (first,band) if first is not None or band else None

def analyze(x,y,*,mode='morph',width=10,top=3,start=None,end=None,baseline=None,
            ranges=None,fractions=None,snap=False,unit='mL',path_mm=None,extinction=None,
            negative=True,column=None,conductivity=None,offset=0,edit=None,peak_window=None,
            skim=None,segments=None,normalize_mm=None,timeout=20,reuse_id=None,base_columns=None,
            asymmetry_level=10,resolution_algorithm="Algorithm3",skim_state=None,point_window=None,preference=None,compact_uv=False,auto_snap=False,_source=None,_packed=False):
    if mode not in ('morph','zero','provided','classic') or unit not in ('mL','min'):
        raise ValueError('未知基线或坐标单位。')
    width=_float(width)
    top=_float(top)
    if not (0<width<=1e6 and top.is_integer() and 0<=top<=100000):raise ValueError('Level 或 Show Peaks 超出范围。')
    top=int(top)
    if (path_mm is None)!=(extinction is None) or path_mm is not None and (unit!='mL' or min(_float(path_mm),_float(extinction))<=0):
        raise ValueError('请同时提供正光程和消光系数。')
    stage=None
    if _source is not None and mode in ('morph','classic') and normalize_mm is None:
        stage=_source.stage
    else:
        _source=None
    if stage is None:xx,yy=_series(x,y,20)
    else:xx,yy=x,y
    l=xx[0] if start is None else _float(start)
    r=xx[-1] if end is None else _float(end)
    if mode=='provided':
        if base_columns is not None:bx,by=_series(*base_columns)
        else:
            if baseline is None or len(baseline)<2:raise ValueError('基线至少需要两个坐标点。')
            pairs=np.asarray(baseline,dtype='d')
            if pairs.ndim!=2 or pairs.shape[1]!=2:raise ValueError('基线坐标有误。')
            bx,by=_series(*pairs.T)
        l,r=max(l,bx[0]),min(r,bx[-1])
    i,j=bisect_left(xx,l),bisect_right(xx,r)
    if j-i<20:raise ValueError('积分窗口的共同覆盖区间不足 20 个 UV 点')
    xx=xx[i:j];yy=yy[i:j]
    signature=(i,j,width,mode,bool(negative))
    if stage is not None and stage.signature!=signature:
        stage=None
    if stage is not None:dx,residual=stage.grid
    else:dx,residual=_grid(xx)
    fr=[(_float(a),str(n)) for a,n in (fractions or [])]
    if any(a[0]>=b[0] for a,b in zip(fr,fr[1:])):raise ValueError('馏分位置必须递增。')
    snap=bool(snap and (ranges is None or edit and edit['kind'] not in ('join','exclude')))
    if snap and len(fr)<2:raise ValueError('贴管模式需至少两个 Fraction 边界')
    if skim is not None:
        skim=_float(skim)
        if not 1<=skim<=10000 or snap:raise ValueError('切线阈值应为 1–10000，且不得同时吸附到馏分。')
        if ranges is not None and segments is None:
            raise ValueError('编辑切线峰需保留整组父子峰和各自的切线边界。')
    params=dict(structurePoints=None,minimumDistancePoints=None,noise=None,guidePoints=0)
    if stage is not None:
        base=stage.base
        params.update(stage.details)
    elif mode=='provided':base=(by if np.array_equal(xx,bx) else np.interp(xx,bx,by)).astype('f')
    elif mode=='zero':base=np.zeros(len(xx),dtype='f')
    else:
        base,details=_fit(yy.tobytes(),dx,width,mode,bool(negative))
        params.update(details)
    if stage is not None:
        sig,net=stage.sig,stage.net
    else:
        sig=yy.astype('f')
        net=sig-base
        if _source is not None:
            stage=SimpleNamespace(signature=signature,grid=(dx,residual),base=base,
                sig=sig,net=net,details=details,points=None,digest=None,area=None)
    if normalize_mm is not None:
        mm=_float(normalize_mm)
        if not .01<=mm<=200:raise ValueError('光程须为 0.01–200 mm。')
        cm=np.float32(float(np.float32(mm))/10)
        factor=np.float32(10/float(np.float32(float(cm)*10)))
        net=net*factor;base=base*factor;sig=sig*factor
        if path_mm is not None:path_mm=10.
    effect=None
    selected=None
    outside=()
    stage_window=False
    if snap and peak_window is None and (start is not None or end is not None):
        peak_window=(l,r)
    if peak_window is not None:
        bounds=np.asarray(peak_window,dtype='f')
        if bounds.shape!=(2,) or not np.isfinite(bounds).all() or bounds[0]>=bounds[1]:
            raise ValueError('峰窗的起止顺序不正确。')
        peak_window=params['peakWindowRelative']=bounds.tolist()
    if ranges is None:
        segments=[]
        search,reference=(net,np.zeros_like(net)) if normalize_mm is not None else (sig,base)
        compact=compact_uv and unit=='mL' and not skim and not snap
        limits,count=detect_all(xx,search,reference,top=0 if skim else top,negative=negative,fractions=fr,
                                snap=snap,peak_window=None if skim else peak_window,borders=None if skim else segments,
                                preference=None if skim else preference,offset=offset,compact_uv=compact)
        if auto_snap and not snap and not skim:
            limits=_align_detected(xx,net,limits,segments,fr,peak_window,offset)
        if skim is not None:
            limits,segments=auto_skim(search,reference,limits,skim,dx=dx)
            if peak_window:
                limits,segments,outside=_clip_skim(limits,segments,peak_window,xx[0],dx,len(xx),offset)
                stage_window=bool(limits) and (bool(outside) or any("beforeWindow78" in s for s in segments))
    else:
        limits=_intervals(xx,net,ranges,segments if skim else None)
        if skim and skim_state is not None:
            limits,segments,selected,edit=_restore_skim_selection(skim_state,limits,segments,xx,edit)
            if not edit:
                outside=skim_state.get("outside78",())
                stage_window=bool(skim_state.get("stageWindow78"))
        if skim and not skim_state and not any(isinstance(s,dict) and s.get("skimK") is not None for s in segments):
            if any(row[0]<prev[1] for prev,row in zip(limits,limits[1:])):
                raise ValueError("普通手动峰区间不可重叠。")
        if edit and skim:
            limits,segments,effect=_edit_skim(limits,segments,xx,net,edit)
            if selected is not None:selected=_visible_after_edit(selected,effect)
        elif not skim:
            if segments is None:
                segments=[dict(leftType="DropLine" if u and limits[u-1][1]==a else "BaseLine",
                               rightType="DropLine" if u+1<len(limits) and b==limits[u+1][0] else "BaseLine")
                          for u,(a,b,_) in enumerate(limits)]
            elif len(segments)!=len(limits) or not all(isinstance(z,dict) for z in segments):
                raise ValueError("峰界类型与当前峰表不匹配。")
            else:segments=[dict(z) for z in segments]
        if edit and not skim and edit['kind']=='find':
            effect=_box_peak(limits,segments,xx,sig,net,edit,fr,peak_window,offset)
        elif edit and not skim:
            effect=_edit(limits,xx,net,edit,snap,fr,peak_window)
            u=effect["index"]
            if edit["kind"]=="split":
                segments.insert(u+1,dict(segments[u],leftType="DropLine"))
                segments[u]["rightType"]="DropLine"
            elif edit["kind"]=="join":
                segments[u]["rightType"]=segments.pop(u+1).get("rightType","BaseLine")
            elif edit["kind"]=="exclude":segments.pop(u)
        count=len(limits)
    peaks=table(xx,sig,base,limits,fractions=fr,conductivity=conductivity,column=column,
                unit=unit,path_mm=path_mm,extinction=extinction,segments=segments,residual=net,skim=skim,offset=offset,
                asymmetry_level=asymmetry_level,resolution_algorithm=resolution_algorithm,
                identified=ranges is None or skim_state is not None, outside=outside,stage_window=stage_window,_stage=stage)
    if skim and ranges is None:
        first,band=preference or (None,None)
        if top>0:
            selected=[i for i,p in enumerate(peaks) if p["leftIndex"]!=p["rightIndex"]]
            if first is not None:
                selected=[i for i in selected if peaks[i]['apex']>=first]
            if len(selected)>top:
                selected.sort(key=lambda i: -abs(peaks[i]["area"]) if peaks[i]["area"] is not None else -math.inf)
                if band:
                    selected.sort(key=lambda i: not band[0]<=peaks[i]['apex']<=band[1])
                del selected[top:]
                selected.sort(key=lambda i:peaks[i]["apex"])
        elif first is not None:
            selected=[i for i,p in enumerate(peaks) if p['apex']>=first]
        elif stage_window or len({row[:2] for row in limits})<len(limits):
            selected=list(range(len(peaks)))
    if selected is not None:
        if (stage_window or len({row[:2] for row in limits})<len(limits) or
                selected!=list(range(len(peaks))) and any(p.get("skimK") is not None for p in peaks)):
            params["skimState78"]=dict(size=len(xx),bounds=limits,segments=segments,selected=selected)
            if stage_window:
                params["skimState78"]["stageWindow78"]=True
                if outside:
                    params["skimState78"]["outside78"]=outside
        ids={original:current for current,original in enumerate(selected)}
        peaks=[peaks[i] for i in selected]
        total=evaluated_area(peaks)
        previous=None
        for row in peaks:
            row['parent']=ids.get(row.get('parent'))
            row['percent']=_output(100*row['area']/total) if total and row['area'] is not None else None
            row['resolution']=(_resolution(previous,row,resolution_algorithm) if previous else None)
            previous=row
    if skim:params['skimCount']=sum(p['skimK'] is not None for p in peaks)
    params.update(edit=effect,skim=skim,engine='AKTA Peak Evaluation',version='independent',mode=mode,unit=unit,
        top=top if ranges is None else None,negative=bool(negative),snap=snap,detected=int(count),
        start=float(xx[0]),end=float(xx[-1]),origin=float(xx[0]),distance=dx,count=len(xx),firstIndex=i,
        gridErrorPoints=residual,manual=ranges is not None,width=width if mode=='morph' else None,
        path_mm=path_mm,extinction=extinction,totalArea=stage.area if stage is not None and stage.area is not None else total_area(net,dx),
        evaluatedArea=evaluated_area(peaks),asymmetryLevel=float(asymmetry_level),
        resolutionAlgorithm=resolution_algorithm)
    if normalize_mm is not None:params.update(normalized78=True,normalize_mm=mm)
    result={'peaks':peaks,'meta':params}
    if reuse_id is not None:
        if stage is not None and stage.digest is not None:
            params['baseId']=stage.digest
        else:
            digest=blake2b(digest_size=20)
            digest.update(np.ascontiguousarray(xx))
            digest.update(np.ascontiguousarray(base))
            params['baseId']=digest.hexdigest()
            if stage is not None:
                stage.digest=params['baseId']
                _source.stage=stage
        if reuse_id==params['baseId']:return result
    if point_window is not None:
        lo,hi,shift=point_window
        result['pointGrid78']=measurement_grid(net[lo:hi],xx[lo]+shift,dx)
    if _packed:
        result['baseline']=np.column_stack((xx,base))
    elif stage is not None and stage.points is not None:
        result['baseline']=stage.points
    else:
        result['baseline']=np.column_stack((xx,base)).tolist()
        if stage is not None and len(xx)<=160000:
            stage.points=result['baseline']
    return result
