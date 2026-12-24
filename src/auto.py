"""Reconstruct archived UV integration without using archived peak limits as inputs."""
from .bridge import analyze, desktop_preference
from .skim import table_ratio
from .native_grid import _inputs,compare,_auxiliary
from .legacy_grid import settings64,verify64

def redetect(d,idx=0,*,desktop=False,first_fraction=None,auto_snap=False):
    t,x,y,_,bi,bj,b,f,s=_inputs(d,idx)
    dx=x[1]-x[0]
    policy='AnalysisSettings'
    i,j=0,len(x)
    width=None
    log64=None
    if s and s.get('BaseUnit')!=t['axis']:
        raise ValueError('积分设置与原峰表的计算轴不一致。')
    if s and s.get('ZeroAtInjection') is not None and s['ZeroAtInjection']!=t['fields'].get('ZeroAdjustedToInjectionNumber',0):
        raise ValueError('积分设置与原峰表的进样零点不同。')
    algorithm=s.get('Baseline',{}).get('Algorithm')
    if s and (algorithm=='Zero' or b and algorithm=='Morphologic'):
        if (any(k not in s for k in ('WindowStart','WindowEnd','SnapToFraction'))
                or 'AcceptNegativePeaks' not in s['Baseline']
                or (algorithm=='Morphologic' and 'WidestPeakMultiplier' not in s['Baseline'])):
            raise ValueError('原存的积分设置不全。')
        i=round((s['WindowStart']-x[0])/dx)
        j=round((s['WindowEnd']-x[0])/dx)+1
        if algorithm=='Morphologic':width=s['Baseline']['WidestPeakMultiplier']
        snap=s['SnapToFraction']
        neg=s['Baseline']['AcceptNegativePeaks']
        if not 0<=i<j<=len(x):raise ValueError('原始计算窗超出有效网格。')
    elif not s and not b and t['axis']=='Volume':
        snap=neg=False
        policy='Legacy hypothesis · Zero / positive only'
    elif not s and b and t['axis']=='Volume' and (d.get('version') or '').startswith('6.4.') and len(b['y'])==len(x):
        log64=settings64(d,t,dx)
        if log64:
            snap=log64['snap']
            neg=log64['negative']
            width=log64['width']
            policy='EvaluationLog.xml · Morphologic 1.5 / no fraction snapping assumed'
        else:
            snap=neg=False
            policy='Legacy hypothesis · Morphologic 1.5 / positive only'
            width=1.5
    else:
        raise ValueError('当前不能按此表所存设置独立寻峰。')
    meta={}
    if desktop:
        snap=False
        if width is None:
            width=10.
            policy='Calculated (Level 10)'
    if width is not None:
        q=analyze(x[i:j],y[i:j],mode='morph',width=width,ranges=[],unit='min' if t['axis']=='Time' else 'mL')
        base=[0.]*len(x)
        base[i:j]=[v[1] for v in q['baseline']]
        meta=q['meta']
        if log64 and not verify64(log64,meta):
            raise ValueError('重建的噪声、结构宽度或最小间距与 6.4 操作日志不符。')
        opts={'mode':'provided','baseline':list(zip(x,base))}
    else:opts={'mode':'zero'}
    top=log64['top'] if log64 else t['fields'].get('MaxNumberOfPeaks')
    if top is None:raise ValueError('归档峰表中没有面积筛选上限。')
    if s:opts['peak_window']=(s['WindowStart'],s['WindowEnd'])
    if desktop:
        opts['auto_snap']=auto_snap
        opts['preference']=desktop_preference('min' if t['axis']=='Time' else 'mL',first_fraction,t['offset'])
        c=d['curves'][t['curveIndex']]
        opts['compact_uv']=c.get('role')=='uv' and c['unit'].lower()=='mau'
    out=analyze(x,y,skim=table_ratio(t),snap=snap,negative=neg,top=top,fractions=f,
                point_window=(i,j,t['offset']) if desktop else None,**opts,**_auxiliary(d,t))
    out['baseline']=out['baseline'][i:j]
    if log64:
        out['meta']['legacyLog']=log64
    out['meta'].update(assumption=policy,baselineParameters=meta,offset=t['offset'],
        baselineStart=x[i],baselineEnd=x[j-1],baselineSource='Morphologic' if width else 'Zero',
        originalVersion=d.get('version'),check=compare(t,out['peaks'],supplement=True))
    if b and (i,j)==(bi,bj) and len(out['baseline'])==len(b['y']):
        errors=[abs(q[1]-v) for q,v in zip(out['baseline'],b['y'])]
        out['meta']['baselineError']=dict(maxAbs=max(errors),n=len(errors),identical=errors.count(0))
    return out
