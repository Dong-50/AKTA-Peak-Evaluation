"""Bounded reader for PEDS .res directories and UNICORN MCD signals/marks.

Read-only result import.
"""
from collections import Counter
import math
from struct import Struct,unpack_from
from .reader import result,role_of

MAGIC=b'\x11G\x11G'
HEADER=Struct('<6I')
ENTRY=Struct('<HHH296s4I26x')
MCD=Struct('<HHH')
CHANNEL=Struct('<HH40s16sHdd')
SAMPLE=Struct('<ii')
MARK=Struct('<dd76s76sdI')
SIGNALS={0x1401,0x1402}
EVENTS={0x444:'Fraction',0x445:'Fraction',0x446:'Injection',0x447:'Injection',0x448:'SetMark',0x449:'SetMark'}
TABLES={0x501:'PeakTable',0x503:'GlobalPeakTableData'}
TOP_PREFIX=Struct('<hIH')
GLOBAL_COUNTS=Struct('<hh')
TOP_MAP=([0x102,0x104,0x202]+[0x308]*23+[0x202]*4+[0x308]*9+[0x428]+
         [0x308]*8+[0x104]+[0x308]*7+[0x104]*3+[0x44c]*3+[0x308]*2+
         [0x102,0x104,0x104,0x308,0x308])
GLOBAL_MAP=([0x102,0x102]+[0x308]*6+[0x4fc,0x308,0x104,0x416,0x416,0x4fc,0x104]+
            [0x308]*4+[0x102,0x428,0x104,0x308,0x308,0x102]+[0x308]*5)
_PAIR_FIELDS=(
    ('MaxPeakRetention',8,4),('Width',24,8),('WidthAtHalfHeight',40,0x40),
    ('StartPeakRetention',56,0x20),('EndPeakRetention',72,0x20),('Area',88,0x10),
    ('PercentOfTotalArea',128,0x80),('PercentOfTotalPeakArea',144,0x100),
    ('RecoveryArea',328,0x800000))
_SINGLE_FIELDS=(
    ('Height',104,0x200),('StartPeakHeight',112,0x4000),('EndPeakHeight',120,0x4000),
    ('Sigma',160,0x80000),('Resolution',168,0x100000),('PlateHeight',176,0x200000),
    ('StartBaseLineHeight',200,0x10000),('MaxBaseLineHeight',208,0x10000),
    ('EndBaseLineHeight',216,0x10000),('StartConductivityHeight',248,0x40000),
    ('MaxConductivityHeight',256,0x40000),('EndConductivityHeight',264,0x40000),
    ('Amount',312,0x400),('Concentration',320,0x800),('MolecularSize',344,0x400000),
    ('RecoveryHeight',352,0x1000000),('RecoveryAmount',360,0x2000000),
    ('RecoveryConcentration',368,0x4000000),('Resolution1',380,0x100000),
    ('Resolution2',388,0x100000),('Resolution3',396,0x100000),
    ('CapacityFactor',404,0x10000000),('Assymetry',412,0x20000000),
    ('AssymetryLevel',420,0x20000000),('Kav',428,0x40000000),
    ('AsymmetryStart',702,0x80000000),('AsymmetryEnd',710,0x80000000))

def label(buf,strip=True):
    raw=buf.partition(b'\0')[0]
    if strip:raw=raw.strip()
    try:return raw.decode('gbk') if any(v>127 for v in raw) and not raw.startswith(b'\xb0') else raw.decode('latin1')
    except UnicodeError:return raw.decode('cp1252','replace')

def directory(data):
    if len(data)<688:raise ValueError('PEDS 文件头截断。')
    magic,info,first,end,length,_=HEADER.unpack_from(data)
    if magic!=0x47114711 or info!=24 or first!=688 or end<first or end>length or length!=len(data) or (end-first)%ENTRY.size:
        raise ValueError('PEDS 文件头、长度或目录地址无效。')
    if (end-first)//ENTRY.size>16384:raise ValueError('PEDS 目录项过多。')
    items=[]
    for pos in range(first,end,ENTRY.size):
        active,kind,typ,text,n,capacity,p,h=ENTRY.unpack_from(data,pos)
        if active!=1:continue
        if h>n or n>capacity or n and (p<end or p+n>length):
            raise ValueError('PEDS 子文件长度或地址错误。')
        if n:items.append((p,p+n,h,kind,typ,label(text)))
    spans=sorted(items)
    if any(a[1]>b[0] for a,b in zip(spans,spans[1:])):
        raise ValueError('PEDS 子文件存在重叠。')
    return items

def _channels(data,p,h,count):
    if h!=6+CHANNEL.size*(count+1) or MCD.unpack_from(data,p)!=(6,count,1):
        raise ValueError('不支持此 MCD 通道布局。')
    fields=[CHANNEL.unpack_from(data,p+6+i*CHANNEL.size) for i in range(count+1)]
    if any(a!=78 or not math.isfinite(s) or not math.isfinite(z) for a,_,_,_,_,s,z in fields):
        raise ValueError('MCD 通道头无效。')
    return fields

def _signal(data,p,e,h,typ,name):
    base,vol,amp=_channels(data,p,h,2)
    if any(v[4]!=0x104 for v in (vol,amp)) or base[1] not in (0x8001,0x8002):
        raise ValueError('不支持此 MCD 坐标编码。')
    timed=base[1]==0x8001
    start=base[6]*(1/600 if timed else .01)
    step=base[5]
    if step<=0 or amp[5]<=0 or (e-p-h)%8:raise ValueError('MCD 步长或采样记录损坏。')
    n=(e-p-h)//8
    if not 1<=n<=1000000:raise ValueError('MCD 样本数超出范围。')
    u=label(amp[3])
    r=role_of(name,u)
    grid=[start+i*step for i in range(n)]
    rows=SAMPLE.iter_unpack(memoryview(data)[p+h:e])
    x,y=[],[]
    off=vol[6]*.01 if typ==0x1402 else 0
    first_volume_block=None
    for i,(v,a) in enumerate(rows):
        if timed:
            if first_volume_block is None and v>0:first_volume_block=i//4096*4096
            x.append(v*vol[5]+off)
        y.append(a*amp[5])
    timeonly=timed and first_volume_block is None
    if not timed or timeonly:x=grid
    elif first_volume_block:x[:first_volume_block]=[0.]*first_volume_block
    if not all(math.isfinite(z) for seq in (x,y,grid) for z in seq):raise ValueError('无效 MCD 坐标。')
    tu=label(base[3]) or 'min'
    vu=label((vol if timed else base)[3]) or 'ml'
    c=dict(name=name,unit=u,role=r,kind='signal',x=x,y=y,xunit=tu if timeonly else vu,
           axis='Time' if timed else 'Volume',timeOnly=timeonly,start=start,step=step,
           baseType='Time' if timeonly else 'TimeAndVolume' if timed else 'Volume',
           original=typ==0x1401,amplitudeScale=amp[5],volumeScale=vol[5] if timed else step)
    if timed:c.update(t=grid,tunit=tu)
    return c

def _events(data,p,e,h,typ,name):
    cols=_channels(data,p,h,6)
    if [v[4] for v in cols[1:]]!=[0x308,0x308,0x44c,0x44c,0x308,0x104] or (e-p-h)%MARK.size:
        raise ValueError('不支持此 MCD 标记编码。')
    unit=EVENTS[typ]
    c=dict(name=name,role='mark' if unit=='SetMark' else role_of(unit,unit),kind='event',
           unit=unit,x=[],t=[],y=[],events=[],tunit='min',xunit=label(cols[2][3]) or 'ml',original=typ%2==0)
    for t,v,a,b,value,flags in MARK.iter_unpack(memoryview(data)[p+h:e]):
        if not all(map(math.isfinite,(t,v,value))):raise ValueError('标记坐标或数值无效。')
        first,second=label(a,False),label(b,False)
        c['x'].append(v)
        c['t'].append(t)
        c['y'].append(first+('-'+second if second else ''))
        c['events'].append(dict(EventText=first,EventText2=second,Value=value,Flags=flags))
    return c

def _number(data,p):
    x=unpack_from('<d',data,p)[0]
    return x if math.isfinite(x) else None

def _peak(data,p,row):
    """PedsConversion.PeakTableSubFile.ReadSubFile, TABLEROW, 69 columns."""
    flags=row['validFlags']
    axis=0 if row['timebase'] else 8
    top=dict(PedsId=row['id'],PedsValidFlags=flags,Name=label(data[p+272:p+312],False),
             PedsEndType=unpack_from('<h',data,p+192)[0],
             StandardPeak=bool(unpack_from('<i',data,p+376)[0]))
    for name,offset,mask in _PAIR_FIELDS:
        if flags&mask:top[name]=_number(data,p+offset+axis)
    for name,offset,mask in _SINGLE_FIELDS:
        if flags&mask:top[name]=_number(data,p+offset)
    if flags&0x80000000:
        top.update(AssymetryPeakStart=top['AsymmetryStart'],AssymetryPeakEnd=top['AsymmetryEnd'])
    if flags&0x8000:
        for key,offset in [('StartPeakVial',448),('MaxPeakVial',524),('EndPeakVial',600)]:
            top[key]=label(data[p+offset:p+offset+76],False)
        k,m=_number(data,p+676),_number(data,p+684)
        if k or m:top.update(SkimLineK=k,SkimLineM=m)
    fill,color,pattern=unpack_from('<hII',data,p+692)
    top.update(FillPeak=bool(fill),FillColor=color,FillPattern=pattern)
    return top

def _table_metadata(data,p,e,h,typ,text,budget):
    """Read metadata only for partial layouts. Full rows require matching maps."""
    if h<MCD.size:raise ValueError('旧表 MCD 头截断。')
    count=MCD.unpack_from(data,p)[1]
    if not 1<=count<=69:raise ValueError('旧表通道数不受支持。')
    cols=_channels(data,p,h,count)[1:]
    codes=[v[4] for v in cols]
    units=[label(v[3],False) for v in cols]
    if any(c not in (0x102,0x104,0x202,0x204,0x304,0x308) and
           not (0x401<=c<=0x4ff) for c in codes):
        raise ValueError('旧表列编码不受支持。')
    stride=sum(c&255 for c in codes)
    n,remainder=divmod(e-p-h,stride)
    if remainder:raise ValueError('旧表存在不完整行。')
    m=dict(name=text,pedsType='%04X'%typ,tableKind=TABLES[typ],channelCount=count,
           channelNames=[label(v[2]) for v in cols],units=units,encodings=['%04X'%v for v in codes],
           recordBytes=stride,recordCount=n,metadataDecoded=False)
    if not n:return m
    if typ==0x501:
        m['validityMap']='SetValidOld' if count==42 else 'SetValid'
        if count<42 or codes[:3]!=[0x102,0x104,0x202] or n>budget:return m
        rows=[]
        for offset in range(p+h,e,stride):
            timed,flags,ident=TOP_PREFIX.unpack_from(data,offset)
            rows.append(dict(timebase=bool(timed),validFlags=flags,id=ident))
        m.update(rows=rows,metadataDecoded=True)
        if codes==TOP_MAP:m['_start']=p+h
    else:
        if count<14:return m
        width=252 if units[8]=='long' else 40
        if codes[:14]!=[0x102,0x102]+[0x308]*6+[0x400+width,0x308,0x104,0x416,0x416,0x400+width]:
            return m
        total,used=GLOBAL_COUNTS.unpack_from(data,p+h)
        pos=p+h+52
        source=label(data[pos:pos+width],False)
        pos+=width+56
        m.update(totalNumberOfTops=total,noOfTops=used,calcCurveName=source,
                 baseCurveName=label(data[pos:pos+width],False),metadataDecoded=True)
        if codes==GLOBAL_MAP and n==1:m['_start']=p+h
    return m

def _layout(data,p,stop):
    """20166-byte CHROMDESCRIPTION. Leave project notes and file identity unread."""
    if stop-p!=20166:return None
    def names(offset,count):
        return [label(data[i:i+300]) for i in range(p+offset,p+offset+300*count,300)]
    if not unpack_from('<i',data,p+16232)[0]:return None
    n=unpack_from('<h',data,p+18468)[0]
    if not 0<=n<=46:return None
    slots=names(32,46)
    pick=unpack_from('<%dh'%n,data,p+16260)
    flags,columns,active=unpack_from('<IIh',data,p+16248)
    inj,zero=unpack_from('<hh',data,p+19308)
    return dict(curves=slots,tables=names(13832,8),selected=[slots[i] for i in pick if 0<=i<46],
                injection=slots[inj] if 0<=inj<46 else None,zero=zero if flags&0x100000 else 0,
                flags=flags,columns=columns,active=active,axis='Time' if flags&4 else 'Volume',
                autoX=bool(flags&8),autoY=bool(flags&16),retMin=_number(data,p+18486),
                retMax=_number(data,p+18494),fixRetMin=_number(data,p+18502),fixRetMax=_number(data,p+18510))

def _legacy(data,tables,layouts,curves,warnings):
    """Associate by full directory names, never by a near match or column order."""
    out=[]
    index={c['pedsName']:j for j,c in enumerate(curves)}
    for name,n in Counter(c['pedsName'] for c in curves).items():
        if n>1:index.pop(name,None)
    for layout in layouts:
        for name in layout['curves']:
            if name in index:curves[index[name]]['selected']=name in layout['selected']
    packed=[t for t in tables if '_start' in t]
    globals_by_name={}
    for t in packed:
        if t['pedsType']=='0503':globals_by_name.setdefault(t['name'],[]).append(t)
    for t in packed:
        if t['pedsType']!='0501':continue
        linked=globals_by_name.get('#'+t['name'][1:],[])
        if len(linked)!=1:continue
        g=linked[0];n=t['recordCount']
        if n!=g['noOfTops'] or len({r['timebase'] for r in t['rows']})!=1:continue
        i=index.get(g['calcCurveName'],-1)
        b=index.get(g['baseCurveName'],-1)
        if i<0 or curves[i]['kind']!='signal':continue
        c=curves[i]
        timed=t['rows'][0]['timebase']
        axis='Time' if timed else 'Volume'
        key='t' if timed else 'x'
        unit='min' if timed else 'ml'
        if not c.get(key) or (c.get('tunit' if timed else 'xunit') or '').lower()!=unit:continue
        if b>=0:
            a=curves[b]
            if (a['kind']!='signal' or a['chrom']!=c['chrom'] or not a.get(key)
                or a['unit']!=c['unit'] or a.get('tunit' if timed else 'xunit','').lower()!=unit):
                b=-1
            elif not a['original']:a['role']='baseline'
        if b<0:warnings.append('旧峰表未找到同轴独立基线，保留原表数值，不能按零线复算。')
        choices=[l for l in layouts if t['name'] in l['tables'] and g['calcCurveName'] in l['curves']]
        lay=choices[0] if len(choices)==1 else None
        zero=lay['zero'] if lay else None
        off=None;source='unresolved'
        if zero==0:off=0.;source='origin'
        elif zero and zero>0:
            j=index.get(lay['injection'],-1)
            if j>=0 and curves[j]['role']=='injection' and zero<=len(curves[j].get(key,())):
                off=curves[j][key][zero-1];source='PEDS layout / Injection'
        if off is None:warnings.append('旧表未确定积分零点，原界仅保留存档坐标。')
        m=g['_start'];delta=0 if timed else 8
        flags=unpack_from('<I',data,m+612)[0]
        fields=dict(ZeroAdjustedToInjectionNumber=zero,DetectedPeaks=g['totalNumberOfTops'],
                    EvaluatedPeaks=n,AreaAboveBaseline=_number(data,m+4+delta),
                    AreaInPeaks=_number(data,m+20+delta),TotalPeakDuration=_number(data,m+36+delta),
                    CompensationFactor=_number(data,m+304),RejectPeakFlags=flags,
                    RejectPeakHeight=_number(data,m+616),RejectPeakWidth=_number(data,m+624),
                    RejectPeakWidthMax=_number(data,m+632),RejectPeakArea=_number(data,m+640),
                    RejectPeakNumber=unpack_from('<h',data,m+648)[0],AcceptNegativePeaks=bool(flags&16),
                    ColumnHeight=_number(data,m+720),ColumnV0=_number(data,m+728),
                    ColumnVt=_number(data,m+736),PedsSkimRatio=_number(data,m+744))
        u=t['units'];j=0 if timed else 1
        units=dict(RetentionUnit=u[3+j].strip(),WidthUnit=u[5+j].strip(),AreaUnit=u[13+j].strip(),
                   HeightUnit=u[15].strip(),SigmaUnit=u[22].strip(),PlateHeightUnit=u[24].strip(),
                   BaseLineHeightUnit=u[30].strip(),ConductivityUnit=u[36].strip())
        peaks=[_peak(data,t['_start']+k*718,r) for k,r in enumerate(t['rows'])]
        ratio=fields['PedsSkimRatio']
        if ratio is not None and 1<=ratio<=10000:
            fields['SkimRatio']=ratio
        levels={p['AssymetryLevel'] for p in peaks if 'AssymetryLevel' in p}
        if levels:
            value=next(iter(levels))
            if len(levels)==1 and value is not None and 0<=value<=100:
                fields['AssymetryLevel']=value
            else:
                warnings.append('旧峰表各行的不对称度级别不一致或无效，保留原始逐行值。')
        out.append(dict(name=t['name'].rpartition(':')[2],chrom=c['chrom'],legacy=True,curveIndex=i,
                        baselineIndex=b,axis=axis,offset=off,offsetSource=source,eventOffset=off if zero else None,
                        fields=fields,units=units,peaks=peaks,pedsName=t['name'],
                        pedsActive=bool(lay and 0<=lay['active']<8 and lay['tables'][lay['active']]==t['name'])))
    for t in tables:t.pop('_start',None)
    return out

def parse(data,filename):
    items=directory(data)
    curves=[];warnings=[];counts=Counter();tables=[];layouts=[]
    row_budget=65536
    total=0
    for p,e,h,kind,typ,text in items:
        counts['%04X'%typ]+=1
        if kind==2 and typ==0x350:
            layout=_layout(data,p+h,e)
            if layout:layouts.append(layout)
            continue
        if kind==4 and typ in TABLES:
            try:
                table=_table_metadata(data,p,e,h,typ,text,row_budget)
            except ValueError as exc:
                table=dict(name=text,pedsType='%04X'%typ,tableKind=TABLES[typ],metadataDecoded=False,reason=str(exc))
            row_budget-=len(table.get('rows',()))
            tables.append(table)
            continue
        if kind!=4 or typ not in SIGNALS and typ not in EVENTS:continue
        chrom,_,suffix=text.rpartition(':')
        num,sep,short=suffix.partition('_')
        name=short if sep and num.isdigit() else suffix
        total+=(e-p-h)//(SAMPLE.size if typ in SIGNALS else MARK.size)
        if total>4000000:raise ValueError('PEDS 曲线总点数超过限制。')
        if e==p+h:continue
        c=(_signal if typ in SIGNALS else _events)(data,p,e,h,typ,name)
        c.update(chrom=chrom or 'Chromatogram',number=int(num) if sep and num.isdigit() else len(curves)+1,
                 pedsType='%04X'%typ,pedsName=text)
        curves.append(c)
    peaks=_legacy(data,tables,layouts,curves,warnings)
    if counts['0501'] or counts['0503']:
        warnings.append(f'已读取 {len(peaks)}/{counts["0501"]} 张旧版原峰表。7.8 重新检峰独立计算。')
    if any(counts[k] for k in ('0440','0441','0442','0443')):
        warnings.append('存在早期 0440–0443 标记，本页未解析这些记录。')
    d=result(filename,curves,warnings,format='peds-result',version=label(data[24:104]) or 'PEDS',
             peakTables=peaks,pedsPeakTables=tables,pedsLayouts=layouts,pedsBlocks=dict(counts),pedsEntries=len(items))
    matches={t['baselineIndex'] for t in peaks if t['curveIndex']==d['uvIndex'] and t['baselineIndex']>=0}
    if len(matches)==1:d['baselineIndex']=next(iter(matches))
    return d
