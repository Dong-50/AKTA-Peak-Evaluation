"""UNICORN 7.8 normal preparative results. Preserve acquired channels verbatim.
The synthetic BASEM is separate from the original XML peak tables and settings.
"""
from __future__ import annotations
import io
import re
import numpy as np
from tools.math.native_grid import uniform, grid_for as native_grid
from tools.math.local_detect78 import detect_all
from tools.math.bridge import baseline78

F = np.float32

def grid_for(d,c):
    # Keep historical peak-table replay on its original arithmetic path.
    if d.get('version')=='7.8.0.2159' and d.get('autoBaseline78'):
        return uniform(c,wide_interpolation=True)
    return native_grid(d,c)

def projected(u,c,v=None):
    """Restore only coordinates that round-trip to this recorded XML event."""
    if c is None or not c['x']:
        return c
    x=np.asarray(c['x'],dtype='d')
    if not np.isfinite(x).all():
        raise ValueError('Missing event volume')
    if u.get('axis')=='Time' and len(u['x'])>1:
        if v is None:
            v=np.asarray(u['x'],dtype='f')
        j=np.searchsorted(v,x).clip(1,len(v)-1)
        j-=(abs(v[j-1]-x)<abs(v[j]-x))
        # XML volume is written with seven significant digits. Off-grid
        # marks do not acquire a fictitious sample coordinate.
        x=[float(v[k]) if float(format(float(v[k]),'.7g'))==w else float(F(w))
           for w,k in zip(x,j)]
    else:
        x=F(x).tolist()
    r=dict(c,x=x)
    if c['role']=='injection':
        r['injectionVolumes']=x
    if c['role']=='fraction':
        t=c.get('t') or [None]*len(x)
        y=c['y']
        keep=[i for i in range(len(x)) if not (i and y[i]==y[i-1] and
              y[i].strip().lower()=='waste' and x[i]==x[i-1] and t[i]==t[i-1])]
        if len(keep)!=len(x):
            for key in ('x','y','t','events'):
                if r.get(key) and len(r[key])==len(x):
                    r[key]=[r[key][i] for i in keep]
    return r

def event(d, c, kind, v=None):
    ref = c.get('fields', {}).get('InjectionEventCurve') or {}
    rows = [a for a in d['curves'] if a['chrom']==c['chrom'] and
            a['role']==kind and a['kind']=='event' and a['xunit'].lower()=='ml']
    if kind=='injection' and ref.get('CurveNumber') is not None:
        rows = [a for a in rows if a['number']==ref['CurveNumber']]
        if not rows:
            raise ValueError('Injection reference missing')
    if len(rows)>1:
        raise ValueError('Ambiguous event channel '+kind)
    return projected(c,rows[0],v) if rows else None

def nearest(v, origin, step, n):
    # ChromatogramContainer.FindNearestIndexForRetention, tie goes up.
    k = F((F(v)-F(origin))/F(step))
    return min(n-1,max(0,int(np.floor(float(k)+.5))))

def limits(c, f, injection, ch, x):
    start = injection['x'][0] if injection else x[0]
    end = x[-1]
    last = -1
    if f:
        for j in range(len(f['y'])-1,-1,-1):
            second = (f.get('events') or [{}]*len(f['y']))[j].get('EventText2') or ''
            if 'waste' not in (f['y'][j]+' '+str(second)).lower():
                last=j
                break
    if last>=0:
        if last+1<len(f['x']):
            end=f['x'][last+1]
    else:
        elution=(ch.get('elutionEnd') or {}).get('x')
        if elution is not None:
            end=elution
    step=x[1]-x[0]
    if step<1e-9 or len(x)<20:
        raise ValueError('Insufficient signal for a baseline')
    a,b=(nearest(v,x[0],step,len(x)) for v in (start,end))
    if b-a+1<20:
        if len(x)<22:
            raise ValueError('Short default integration window')
        a,b=1,len(x)-2
    return a,b

def baseline_x(n,step,zero):
    # Render the absolute Single coordinate first, only then shift to injection.
    return F(np.arange(n,dtype='d')*float(step)+float(zero))-F(zero)

def fill_rows(x,y,a,b,values,frac,zero):
    """Count the longest closed peak polygon without materializing any shapes."""
    fr=list(zip(frac['x'],frac['y'])) if frac else []
    snap=len(fr)>=2 and any('waste' not in lab.lower() for _,lab in fr)
    peaks,_=detect_all(x[a:b+1],y[a:b+1],values,top=3,negative=True,
                       fractions=fr,snap=snap,peak_window=(x[a],x[b]))
    if not peaks:
        return 0
    xx=F(x)-F(zero)
    bx=baseline_x(len(values),x[1]-x[0],zero)
    # Four join points plus the strict interior samples on both boundaries.
    def size(lo,hi):
        return 4+sum(max(0,int(np.searchsorted(g,bx[hi])-np.searchsorted(g,bx[lo],'right'))-1)
                     for g in (xx,bx))
    return max(size(lo,hi) for lo,hi,_ in peaks)

def attach(d):
    """Idempotent. Do not infer the contents of any missing archived table."""
    if d.get('autoBaseline78',{}).get('version')==1:
        d=acquired(d)
    if d.get('format')!='unicorn-result' or d.get('autoBaseline78') or d.get('uvIndex',-1)<0:
        return d
    if d.get('resultState') not in (None,'Normal','3',3) or d.get('baselineIndex',-1)>=0:
        return d
    u=d['curves'][d['uvIndex']]
    if u.get('role')!='uv' or u['xunit'].lower()!='ml' or u['unit'].lower()!='mau':
        return d
    if str(d.get('resultPurpose','0')).isdigit() and int(d.get('resultPurpose') or 0)&128:
        return d
    ch=next((k for k in d['chromatograms'] if k['name']==u['chrom']),{})
    if ch.get('integrations') or any(t.get('chrom')==u['chrom'] for t in d.get('peakTables',[])):
        return d
    if any(c['chrom']==u['chrom'] and (c['role']=='baseline' or
          re.search(r',BASE(?:M|C|\s*\(zero\))',c['name'],re.I)) for c in d['curves']):
        return d
    try:
        coords=np.asarray(u['x'],dtype='f')
        inj=event(d,u,'injection',coords)
        frac=event(d,u,'fraction',coords)
        x,y=grid_for(dict(d,autoBaseline78=True),u)
        a,b=limits(u,frac,inj,ch,x)
        dx=x[1]-x[0]
        values,_=baseline78(np.asarray(y[a:b+1],dtype='d'),dx,10.,'morph',negative=True)
        v=np.asarray(values,dtype='f')
        if not np.isfinite(v).all() or len(v)!=b-a+1:
            raise ValueError('Invalid calculated baseline')
        nums={c.get('number') for c in d['curves'] if c['chrom']==u['chrom']}
        pos=next(j for j in range(100,65536) if j not in nums)
        base=dict(name=u['name']+'_CUT_TEMP@'+str(pos)+',BASEM',chrom=u['chrom'],
                  original=False,kind='signal',role='baseline',x=x[a:b+1],y=v.tolist(),
                  t=None,xunit=u['xunit'],tunit='',unit=u['unit'],axis='Volume',
                  number=pos,step=dx,start=x[a],timeOnly=False,guidePoints=[],fields={},
                  generated78=True)
        zero=float(F(inj['x'][0])) if inj else 0.
        rows=fill_rows(x,y,a,b,v,frac,zero)
        d['autoBaseline78']=dict(version=2,mode='morph',width=10.,negative=True,
            source=d['uvIndex'],first=a,last=b,zero=zero,fillRows=rows,
            count=len(v),index=len(d['curves']))
        d['baselineIndex']=len(d['curves'])
        d['curves'].append(base)
    except (ValueError,TypeError,KeyError,IndexError,ArithmeticError,RuntimeError) as exc:
        d.setdefault('warnings',[]).append('Automatic BASEM unavailable: '+str(exc))
    return d

def acquired(d):
    if 'autoBaseline78' not in d:
        return d
    a=d.copy()
    i=a.pop('autoBaseline78')['index']
    if i!=len(d['curves'])-1 or not d['curves'][i].get('generated78'):
        raise ValueError('Unexpected BASEM reference')
    a.update(curves=d['curves'][:-1],baselineIndex=-1)
    return a

def phases(log):
    # Use only positive-width phase bars. A cancelled post-run instruction
    # at zero is still the last event. Never sort, move, or delete it.
    starts=[]
    for i in range(1,len(log['x'])-1):
        label=log['y'][i]
        if log['events'][i].get('@EventSubType')=='BlockStart' and 'Phase' in label:
            name=re.sub('Phase|Issued|Processing|Completed','',label)
            if '(' in name and ')' in name:
                name=name.replace('(','').replace(')','')
            starts.append((F(log['x'][i]),name.strip()))
    stops=starts[1:]+[(F(log['x'][-1]),'')]
    return [(x,label) for (x,label),(stop,_) in zip(starts,stops) if stop>x]

def chart(d,extra=True):
    """Fixed legacy visible series preset. Underlying data stay in the library."""
    a=d['autoBaseline78']
    u,b=(d['curves'][a[k]] for k in ('source','index'))
    coords=np.asarray(u['x'],dtype='f')
    inj,log,frac=(event(d,u,k,coords) for k in ('injection','log','fraction'))
    zero=F(a['zero'])
    out=[]
    def series(name,unit,x,y,discrete=False):
        if len(x)!=len(y) or not len(x) or not np.isfinite(x).all():
            raise ValueError('Invalid chart series '+name)
        out.append((u['chrom'],name,u['xunit'],unit,x,y,discrete))
    def converted(c):
        x,y=grid_for(d,c)
        step=F(x[1]-x[0])
        xx=F(x[0])+np.arange(len(x),dtype='f')*step
        series(c['name'],c['unit'],xx-zero,y)
        return xx,step
    xx,step=converted(u)
    if extra:
        for c in d['curves']:
            if c['chrom']==u['chrom'] and c['role'] in ('conductivity','concentration') and c['xunit'].lower()=='ml':
                converted(c)
    if inj:
        ind=[nearest(v,xx[0],step,len(xx)) for v in inj['x']]
        series(inj['name'],'Injection',xx[ind]-zero,['']*len(ind),True)
    if log:
        bars=phases(log)
        if bars:
            x,y=zip(*bars)
            series(log['name'],'Logbook',np.array(x,dtype='d')-float(zero),y,True)
    if frac:
        series(frac['name'],'Fraction',np.asarray(frac['x'],dtype='f').astype('d')-float(zero),frac['y'],True)
    series(b['name'],b['unit'],baseline_x(len(b['y']),step,zero),b['y'])
    return out

def decimal(v):
    """Double.ToString('#0.######') with a period decimal separator."""
    val=float(v)
    if abs(val)<.0000005:
        return '0'
    s=format(val,'.6f')
    # .NET Framework rounds decimal midpoints away from zero.
    if abs(abs(val)*1e6%1-.5)<max(1.e-8,abs(val)*1.e-8):
        from decimal import Decimal, ROUND_HALF_UP, localcontext
        with localcontext() as ctx:
            ctx.prec=64
            s=format(Decimal(format(val,'.15g')).quantize(Decimal('0.000001'),rounding=ROUND_HALF_UP),'f')
    return s.rstrip('0').rstrip('.')

def rendered(seq):
    """Fast path for ordinary readings. Correct only decimal half-way cases."""
    v=np.asarray(seq,dtype='d')
    if not np.isfinite(v).all():
        raise ValueError('Non-finite value')
    if not len(v):
        return []
    values=v.tolist()
    # One formatting call per block, no Decimal conversions in the hot loop.
    text=("%.6f\n"*len(v) % tuple(values)).splitlines()
    out=[s.rstrip('0').rstrip('.') if s!='-0.000000' else '0' for s in text]
    z=np.abs(v)*1.e6
    ties=np.abs((z-np.floor(z))-.5)<=np.maximum(1.e-8,z*1.e-14)
    for i in np.flatnonzero(ties):
        out[i]=decimal(values[i])
    return out

def export(d,extra=True):
    from itertools import zip_longest
    cols=chart(d,extra)
    head=['\t'.join(c[j]+'\t' for c in cols) for j in (0,1)]
    head.append('\t'.join(c[2]+'\t'+c[3] for c in cols))
    n=max(d['autoBaseline78']['fillRows'],max(len(c[4]) for c in cols))
    limit=48*1024**2-1
    if n*(2*len(cols)+1)>limit:
        raise ValueError('Chart export too large')
    s=io.StringIO()
    s.write('\r\n'.join(head)+'\r\n')
    # Bound intermediate memory on long runs. Reuse identical grids and
    # render constant channels only once. No shared cache across documents.
    for start in range(0,n,8192):
        stop=min(n,start+8192)
        fields=[]
        grids={}
        for c in cols:
            x=c[4][start:stop]
            y=c[5][start:stop]
            if not len(x):
                fields.extend(((),()))
                continue
            k=x.dtype.str,x.tobytes()
            if k not in grids:
                grids[k]=rendered(x)
            if c[6]:
                vals=['"'+w.replace('"','""')+'"' for w in y]
            elif y.count(y[0])==len(y):
                vals=[decimal(y[0])]*len(y)
            else:
                vals=rendered(y)
            fields.extend((grids[k],vals))
        count=max(map(len,fields))
        s.writelines('\t'.join(row)+'\r\n' for row in zip_longest(*fields,fillvalue=''))
        if count<stop-start:
            s.write(('\t'*(2*len(cols)-1)+'\r\n')*(stop-start-count))
        if s.tell()>limit:
            raise ValueError('Chart export too large')
    return b'\xff\xfe'+s.getvalue().encode('utf-16le')

def verify(d,data):
    from app import reader
    if not data.startswith(b'\xff\xfe'):
        raise ValueError('Wrong encoding')
    obj=reader.parse(data,'evaluation.csv',compact=True)
    cols=chart(d)
    n=max(d['autoBaseline78']['fillRows'],max(len(c[4]) for c in cols))
    if not any('\n' in str(w) for c in cols if c[6] for w in c[5]) and data.count(b'\r\x00\n\x00')!=n+3:
        raise ValueError('Wrong chart row count')
    if len(cols)!=len(obj['curves']) or obj['baselineIndex']<0:
        raise ValueError('Curve or baseline missing')
    for c,r in zip(cols,obj['curves']):
        if (r['chrom'],r['name'],r['xunit'],r['unit'])!=c[:4]:
            raise ValueError('Curve header changed: '+c[1])
        if c[6] and list(r['y'])!=list(c[5]):
            raise ValueError('Event labels changed')
        for i,k in enumerate(('x','y')[:1 if c[6] else 2]):
            v=np.asarray(c[4+i],dtype='d')
            w=np.asarray(r[k],dtype='d')
            if v.shape!=w.shape or not np.allclose(v,w,atol=5.00001e-7,rtol=5.e-15):
                raise ValueError('Chart coordinates changed: '+c[1])
    return True

def displayed(d, channel, indices):
    """Generate only the volume series being exported. Keep original arrays intact."""
    u=d['curves'][channel]
    if d['format']!='unicorn-result' or u['kind']!='signal' or u['xunit'].lower()!='ml':
        raise ValueError('Expected a volume chromatogram')
    out={}
    auto=d.get('autoBaseline78')
    project=auto and auto['source']==channel
    coords=np.asarray(u['x'],dtype='f') if project else None
    primary=None
    for j in dict.fromkeys(indices):
        if type(j) is not int or not 0<=j<len(d['curves']):
            raise ValueError('Invalid channel')
        c=d['curves'][j]
        if c['chrom']!=u['chrom'] or c['xunit'].lower()!='ml' or c.get('timeOnly'):
            continue
        if c['kind']=='signal':
            if c.get('generated78'):
                continue
            x,y=grid_for(d,c)
            if j==channel:
                primary=x
            out[j]=dict(start=float(F(x[0])),step=float(F(x[1]-x[0])),y=y)
        elif c['role']=='injection':
            if project:
                c=projected(u,c,coords)
            x=primary if primary is not None else grid_for(d,u)[0]
            step=F(x[1]-x[0])
            vals=c.get('injectionVolumes') or c['x']
            out[j]=dict(x=[float(F(x[0])+F(nearest(v,x[0],step,len(x)))*step) for v in vals])
        elif c['role']=='fraction':
            if project:
                c=projected(u,c,coords)
                out[j]=dict(x=c['x'],y=c['y'])
            else:
                out[j]=dict(x=[float(F(v)) for v in c['x']])
        elif project and c['role']=='log':
            bars=phases(projected(u,c,coords))
            out[j]=dict(x=[float(p) for p,_ in bars],y=[s for _,s in bars])
    return out
