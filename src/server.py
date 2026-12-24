"""Local loopback workspace for offline chromatograms. Nothing is uploaded to a remote host."""
from pathlib import Path
import hashlib
import sys,os,math,threading,subprocess,time,urllib.parse as url,json,csv,secrets,gzip
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer as BaseLoopbackServer
from collections import OrderedDict
os.environ.setdefault('OPENBLAS_NUM_THREADS','1')
import numpy as np
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from app import reader, native, compact78
from app.catalog78 import date_parts
import orjson
from tools.math import bridge
from tools.math.bridge import analyze
from bisect import bisect_left
lock=threading.Lock()
opened=OrderedDict()
numeric_inputs=OrderedDict()
class SignalColumns(tuple):
    stage = None
    conductivity = None

def columns(d,c,key):
    handle=(d.get('id'),id(c),key)
    with lock:
        if opened.get(handle[0]) is not d:return c[key],c['y']
        pair=numeric_inputs.get(handle)
        if pair is not None:
            numeric_inputs.move_to_end(handle)
            return pair
    pair=SignalColumns((np.asarray(c[key],dtype='d'),np.asarray(c['y'],dtype='d')))
    for a in pair:a.setflags(write=False)
    with lock:
        if opened.get(handle[0]) is d:
            numeric_inputs[handle]=pair
            while len(numeric_inputs)>3:numeric_inputs.popitem(last=False)
    return pair
def volume_columns(d,c):
    # Bounded by both channel count and point count. Cache entries are removed
    # when their open document closes. Never cache an unregistered document.
    from app.autobase78 import grid_for
    handle=(d.get('id'),id(c),'uniform-volume')
    with lock:
        live=opened.get(handle[0]) is d
        if live and handle in numeric_inputs:
            numeric_inputs.move_to_end(handle)
            return numeric_inputs[handle]
    x,y=grid_for(d,c)
    if not live or len(x)>250000:
        return x,y
    pair=SignalColumns((np.asarray(x,dtype='d'),np.asarray(y,dtype='d')))
    for v in pair:v.setflags(write=False)
    with lock:
        if opened.get(handle[0]) is d:
            numeric_inputs[handle]=pair
            while len(numeric_inputs)>3:numeric_inputs.popitem(last=False)
    return pair

def forget(doc_id):
    opened.pop(doc_id,None)
    for k in list(numeric_inputs):
        if k[0]==doc_id:del numeric_inputs[k]
    bridge.clear_cache()
limit=96*1024*1024
token='/'+secrets.token_hex(20)+'/'
last=time.monotonic()
def click_time():
    if sys.platform=='win32':
        import ctypes
        value=ctypes.windll.user32.GetDoubleClickTime()
        if 0<value<=5000:return value
    return 500

def system_dpi():
    if sys.platform=='win32':
        import ctypes
        try:
            u=ctypes.WinDLL('user32')
            switch=u.SetThreadDpiAwarenessContext
            switch.argtypes=[ctypes.c_void_p]
            switch.restype=ctypes.c_void_p
            previous=switch(-2)
            try:value=u.GetDpiForSystem()
            finally:
                if previous:switch(previous)
            if 48<=value<=768:return value
        except (AttributeError,OSError):
            pass
    return 96

def copy_dpi_pair():
    """Match 7.8 GetSystemDPI for chart copies, independent of page scaling."""
    if sys.platform=='win32':
        import ctypes as c
        try:
            u=c.WinDLL('user32')
            switch=u.SetThreadDpiAwarenessContext
            switch.argtypes=[c.c_void_p]
            switch.restype=c.c_void_p
            u.GetDC.argtypes=[c.c_void_p]
            u.GetDC.restype=c.c_void_p
            u.ReleaseDC.argtypes=[c.c_void_p,c.c_void_p]
            caps=c.WinDLL('gdi32').GetDeviceCaps
            caps.argtypes=[c.c_void_p,c.c_int]
            previous=switch(-2)
            try:
                h=u.GetDC(None)
                if h:
                    try:
                        x,y=caps(h,88),caps(h,90)
                        if 48<=x<=768 and 48<=y<=768:return x,y
                    finally:u.ReleaseDC(None,h)
            finally:
                if previous:switch(previous)
        except (AttributeError,OSError):
            pass
    dpi=system_dpi()
    return dpi,dpi

def load(data,name,*,compact=False):
    from app.autobase78 import attach
    if compact78.is_packed(data):return attach(compact78.unpack(data,compact=compact))
    if data.startswith(b'PK'):
        d=native.parse(data,name,compact=compact)
        from tools.math.skim import table_ratio
        from tools.math.native_grid import replay
        for i,t in enumerate(d['peakTables']):
            try:
                if table_ratio(t):
                    out=replay(d,i)
                    t['geometry']=[{k:p.get(k) for k in ('parent','leftIndex','rightIndex','contour')} for p in out['peaks']]
            except (ValueError,RuntimeError,KeyError,IndexError,subprocess.TimeoutExpired) as e:
                d['warnings'].append('无法重建切线轮廓。'+str(e))
            if t.get('baselineIndex',-1)>=0:
                from tools.math.native_grid import _inputs
                try:
                    _,x,y,by,a,b,*_=_inputs(d,i)
                    net=np.asarray(y[a:b],dtype='f')-np.asarray(by[a:b],dtype='f')
                    t['pointGrid78']=bridge.measurement_grid(net,x[a]+float(np.float32(t['offset'])),x[1]-x[0])
                except (ArithmeticError,ValueError,KeyError,IndexError,TypeError):
                    pass  # Unresolved grids must not prevent viewing stored peaks.
        return attach(d)
    from app import res
    if data.startswith(res.MAGIC) or name.lower().endswith('.res'):return res.parse(data,name)
    return reader.parse(data,name,compact=compact)
def compute(d,q):
    output=_compute(d,q)
    properties=q.get('editedRows78')
    if properties is not None and q.get('ranges') is not None:
        rows=output['peaks']
        if len(properties)!=len(rows):raise ValueError('编辑后的峰行与原峰表不匹配。')
        mm=q.get('editPath78')
        offset=output['meta'].get('offset',0)
        event=q.get('edit') or {}
        joined=event.get('index') if event.get('kind')=='join' else None
        for i,((name,ec),p) in enumerate(zip(properties,rows)):
            if name:p['name']=str(name)
            if ec is None:continue
            p.update(extinction=None if ec=='' or ec==0 and i==joined else ec,amount=None,concentration=None)
            if ec and mm and p['area'] is not None and p['right'] > p['left']:
                if output['meta']['unit']!='mL' or d['curves'][int(q['channel'])]['unit'].lower()!='mau':
                    raise ValueError('只有 mL 和 mAU 可计算质量。')
                p.update(bridge.amount(p['left']-offset,p['right']-offset,p['area'],mm,ec))
    return output

def _compute(d,q):
    drag=(q.get('edit') or {}).get('kind') in ('left','right','adjacent')
    q=dict(q,snap=bool(drag and q.get('ranges') is not None and q.get('dragSnap78') is True))
    if q.get('mode')=='zero' and q.get('ranges') is None:
        q.update(mode='morph',width=10)
    if q.get('redetect') is not None:
        from tools.math.auto import redetect
        return redetect(d,int(q['redetect']),desktop=True,first_fraction=q.get('firstFraction78'),auto_snap=q.get('autoSnap78') is True)
    if q.get('replay') is not None:
        from tools.math.native_grid import replay
        return replay(d,int(q['replay']),point_grid=True)
    if q.get('nativeTable') is not None and q['mode'] in ('morph','provided','zero'):
        from tools.math.archived_edit import calculate
        return calculate(d,dict(q,pointGrid78=True))
    c=d['curves'][int(q['channel'])]
    key=q['key']
    if key not in ('x','t') or c['kind']!='signal' or not c.get(key):
        raise ValueError('请选择有采样点的信号通道和可用横轴。')
    axis_unit='tunit' if key=='t' else 'xunit'
    unit=(c.get(axis_unit) or '').strip().lower()
    if unit not in ('min','ml'):raise ValueError('本地积分支持 ml 和 min。')
    def same_axis(v):
        return (v['chrom']==c['chrom'] and bool(v.get(key)) and not (key=='x' and v.get('timeOnly'))
                and (v.get(axis_unit) or '').strip().lower()==unit)
    source=columns(d,c,key) if d['format']=='csv' else (c[key],c['y'])
    x,y=source
    grid='source'
    if key=='t' and d['format'] in ('unicorn-result','peds-result'):
        from tools.math.native_grid import time_grid
        x,y=time_grid(c)
        grid='time'
    elif key=='x' and c.get('timeOnly'):
        raise ValueError('纯时间曲线请选择 min。')
    elif key=='x' and d['format'] in ('unicorn-result','peds-result') and c.get('axis')=='Time':
        source=volume_columns(d,c)
        x,y=source
        grid='volume'
    def near(t):
        i=bisect_left(x,t)
        if i==len(x) or i>0 and t-x[i-1]<x[i]-t:i-=1
        return x[i]
    fi=int(q['fraction'])
    if fi>=len(d['curves']):raise ValueError('分管通道不存在。')
    f=d['curves'][fi] if fi>=0 else None
    if f and (f['kind']!='event' or f['role']!='fraction' or not same_axis(f)):
        raise ValueError('请选择同一色谱、同一横轴的分管通道。')
    if f and key=='x' and (d.get('autoBaseline78') or {}).get('source')==q['channel']:
        from app.autobase78 import projected
        f=projected(c,f)
    fr=list(zip(f[key],f['y'])) if f else []
    # A zero-width duplicate Waste boundary is not a second physical tube.
    if fr:
        fr=[v for i,v in enumerate(fr) if not (i and v==fr[i-1] and str(v[1]).strip().casefold()=='waste')]
    opts={k:q.get(k) for k in ('top','mode','width','snap','path_mm','extinction','ranges','negative','edit','skim','segments')}
    if opts['ranges'] is None:
        opts['auto_snap']=q.get('autoSnap78') is True
        opts['preference']=bridge.desktop_preference(unit,q.get('firstFraction78'))
        opts['compact_uv']=c.get('role')=='uv' and c['unit'].lower()=='mau'
    if 'asymmetryLevel' in q:opts['asymmetry_level']=q['asymmetryLevel']
    if 'resolutionAlgorithm' in q:opts['resolution_algorithm']=q['resolutionAlgorithm']
    if opts['path_mm'] is not None and c['unit'].lower()!='mau':
        raise ValueError('消光系数换算只接收 mAU 数据。')
    if q['mode']=='provided':
        if not 0<=int(q['base'])<len(d['curves']):raise ValueError('请选择相同横轴与单位的基线。')
        b=d['curves'][int(q['base'])]
        if b['kind']!='signal' or b['unit'].lower()!=c['unit'].lower() or c['chrom']!=b['chrom']: raise ValueError('基线与源曲线不匹配。')
        if not same_axis(b):
            raise ValueError('基线和信号需要相同的横轴单位。')
        w=d.get('grid')
        if key=='x' and d['format']=='csv' and w and q['channel']==d['uvIndex'] and q['base']==d['baselineIndex']:
            opts['base_columns']=(x[w['first']:w['last']+1],columns(d,b,key)[1])
            grid='CSV BASEM'
        elif key=='t' and d['format'] in ('unicorn-result','peds-result'):
            opts['base_columns']=time_grid(b)
        else:opts['base_columns']=columns(d,b,key)
    cond=[v for v in d['curves'] if v['role']=='conductivity' and v['kind']=='signal'
          and same_axis(v) and v['unit'].lower()=='ms/cm' and v is not c]
    if len(cond)==1:
        z=cond[0]
        conductivity=columns(d,z,key) if d['format']=='csv' else (z[key],z['y'])
        cx,cy=conductivity
        if key=='t' and d['format'] in ('unicorn-result','peds-result'):
            cx,cy=time_grid(z)
        elif key=='x' and d['format'] in ('unicorn-result','peds-result') and z.get('axis')=='Time':
            conductivity=volume_columns(d,z)
            cx,cy=conductivity
        packed=getattr(conductivity,'conductivity',None)
        if packed is None:
            packed=bridge.conductivity_columns(cx,cy)
            if isinstance(conductivity,SignalColumns):conductivity.conductivity=packed
        if packed is not None:
            opts['conductivity']=packed
    if grid=='time' or d['format'] in ('unicorn-result','peds-result'):
        opts['point_window']=(0,None,0.)
    if isinstance(source,SignalColumns):
        opts['_source']=source
        opts['_packed']=d['format']=='csv' and isinstance(c[key],reader.array)
    res=analyze(x,y,reuse_id=q.get('baseId',''),skim_state=q.get('skimState78'),start=near(q['start']),end=near(q['end']),fractions=fr,
                unit='mL' if unit.lower()=='ml' else 'min',**opts)
    res['meta'].update(grid=grid,conductivity='conductivity' in opts)
    w=d.get('grid')
    if (w and 'baseline' in res and q['channel']==d['uvIndex'] and q['mode']=='morph' and
        res['meta']['firstIndex']==w['first'] and res['meta']['count']==w['count']):
        err=[abs(float(a[1])-b) for a,b in zip(res['baseline'],d['curves'][d['baselineIndex']]['y'])]
        res['meta']['baselineError']=dict(maxAbs=max(err),rmse=math.sqrt(sum(x*x for x in err)/len(err)),n=len(err))
    return res
class ThreadingHTTPServer(BaseLoopbackServer):
    request_queue_size=48
    def server_bind(self):
        from socketserver import TCPServer
        TCPServer.server_bind(self)
        self.server_name,self.server_port=self.server_address[:2]

class Server(BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    timeout=45
    disable_nagle_algorithm=True
    def handle(self):
        try:
            super().handle()
        except (ConnectionAbortedError,ConnectionResetError,BrokenPipeError):
            self.close_connection=True
    def log_message(self,*a):pass
    def reply(self,mime,body,code=200):
        self.send_response(code)
        if self.close_connection:self.send_header('Connection','close')
        self.send_header('Content-Type',mime)
        if mime!='image/png' and len(body)>8388608 and 'gzip' in self.headers.get('Accept-Encoding',''):
            body=gzip.compress(body,compresslevel=2);self.send_header('Content-Encoding','gzip')
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)
    def valid(self):
        global last
        host='127.0.0.1:'+str(self.server.server_port)
        ok=self.headers.get('Host')==host and self.path.startswith(token) and self.headers.get('Origin','http://'+host)=='http://'+host
        if ok:last=time.monotonic()
        return ok

    def send_columns(self, obj):
        slices=[]
        offsets=[]
        count=0
        def append(view):
            nonlocal count
            start=count
            data=memoryview(view).cast('B')
            count+=len(data)
            slices.append(data)
            return [start//8,len(data)//8]
        # v2 clients accept full resolution native x/y/time columns. Equal
        # axes share transport bytes, not editable arrays in the client.
        native_wire=self.headers.get('X-Peak-Native')=='1'
        if native_wire and obj.get('format')=='unicorn-result' and 'curves' in obj:
            curves=[]
            axes={}
            def vector(v,axis):
                if v is None:return None
                a=np.ascontiguousarray(v,dtype='<f8')
                if not np.isfinite(a).all():raise ValueError('Non-finite curve')
                if axis:
                    key=(len(a),a[0],a[-1])
                    if key in axes:
                        old,desc=axes[key]
                        if np.array_equal(old.view('u8'),a.view('u8')):return desc
                    desc=append(a)
                    axes[key]=(a,desc)
                    return desc
                return append(a)
            for idx,c in enumerate(obj['curves']):
                if c['kind']!='signal':
                    curves.append(c)
                    continue
                curves.append({k:v for k,v in c.items() if k not in ('x','y','t')})
                offsets.append([idx,vector(c['x'],True),vector(c['y'],False),vector(c.get('t'),True)])
            if not offsets:return False
            meta=dict(obj,curves=curves)
        elif native_wire and 'series' in obj:
            series={}
            for idx,c in obj['series'].items():
                if 'step' not in c:
                    series[str(idx)]=c
                    continue
                series[str(idx)]=dict(start=c['start'],step=c['step'])
                offsets.append([idx,None,append(np.asarray(c['y'],dtype='<f8'))])
            if not offsets:return False
            meta=dict(obj,series=series)
        elif obj.get('format')=='csv' and 'curves' in obj:
            if not any(c['kind']=='signal' and len(c['x'])>=4096 for c in obj['curves']):
                return False
            curves=[]
            previous=None
            for idx,c in enumerate(obj['curves']):
                if c['kind']!='signal' or not isinstance(c['x'],reader.array):
                    curves.append(c)
                    continue
                curves.append({k:v for k,v in c.items() if k not in ('x','y')})
                x=np.frombuffer(c['x'],dtype='u8')
                if previous is None or not np.array_equal(x,previous):
                    previous=x
                    axis=append(x)
                offsets.append([idx,axis,append(c['y'])])
            if not offsets:return False
            meta=dict(obj,curves=curves)
        elif isinstance(obj.get('baseline'),np.ndarray) and len(obj['baseline'])>=4096:
            points=obj['baseline']
            if not np.isfinite(points).all():raise ValueError('Non-finite baseline')
            meta={k:v for k,v in obj.items() if k!='baseline'}
            x,y=np.ascontiguousarray(points.T,dtype='<f8')
            offsets.append([-1,append(x),append(y)])
        else:return False
        header=orjson.dumps([meta,offsets])
        header=header.ljust((len(header)+7)//8*8,b' ')
        self.send_response(200)
        self.send_header('Content-Type','application/octet-stream')
        self.send_header('Content-Length',str(count+len(header)))
        self.send_header('X-Peak-Columns',str(len(header)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Connection','close')
        self.end_headers()
        self.wfile.write(header)
        for data in slices:self.wfile.write(data)
        return True
    def out(self,x,code=200):
        if code==200 and isinstance(x,dict) and self.headers.get('X-Peak-Columns')=='1' and self.send_columns(x):return
        if isinstance(x,dict) and x.get('format')=='unicorn-result' and 'curves' in x:
            # Older clients still receive exact double values as JSON.
            def plain(v):
                if isinstance(v,reader.array):return v.tolist()
                raise TypeError
            payload=orjson.dumps(x,default=plain)
        elif orjson and isinstance(x,dict) and x.get('format')=='csv' and 'curves' in x:
            def numeric(v):
                if isinstance(v,reader.array):return np.frombuffer(v,dtype=np.float64)
                raise TypeError
            payload=orjson.dumps(x,default=numeric,option=orjson.OPT_SERIALIZE_NUMPY)
        elif orjson and isinstance(x,dict) and isinstance(x.get('baseline'),(list,np.ndarray)) and len(x['baseline']):
            points=x['baseline']
            if isinstance(points,np.ndarray):
                if not np.isfinite(points).all():raise ValueError('Non-finite baseline')
            elif not all(math.isfinite(a) and math.isfinite(b) for a,b in points):
                raise ValueError('Non-finite baseline')
            meta={k:v for k,v in x.items() if k!='baseline'}
            raw=json.dumps(meta,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf8')
            payload=raw[:-1]+(b',' if meta else b'')+b'"baseline":'+orjson.dumps(points,option=orjson.OPT_SERIALIZE_NUMPY)+b'}'
        else:
            payload=json.dumps(x,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf8')
        self.reply('application/json; charset=utf-8',payload,code)
    def do_GET(self):
        if not self.valid():return self.send_error(404)
        if self.headers.get('Transfer-Encoding') or self.headers.get('Content-Length','0')!='0':
            return self.send_error(400)
        file=self.path[len(token):] or 'index.html'
        types={'index.html':'text/html','app.js':'text/javascript','style.css':'text/css'}
        if file=='sample78':return self.reply('text/csv',(ROOT/'app'/'Synthetic Peaks.csv').read_bytes())
        if file.startswith('assets/') and file.lower().endswith('.png') and file[7:]==Path(file).name:
            p=ROOT/'app'/file
            if p.is_file():return self.reply('image/png',p.read_bytes())
        if file not in types:return self.send_error(404)
        self.reply(types[file]+'; charset=utf-8',(ROOT/'app'/file).read_bytes())
    def do_POST(self):
        self.close_connection=True
        if not self.valid():return self.send_error(403)
        op=self.path[len(token):]
        try:
            n=int(self.headers.get('Content-Length',0))
            if n<0 or n>limit:raise ValueError('单次输入上限 96 MiB。')
            data=self.rfile.read(n)
            if op=='xlsx78':
                from app import sheet78
                return self.reply('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',sheet78.workbook(data))
            if op=='viewSave78':
                return self.out(save_view(json.loads(data)))
            if op=='viewGet78':
                return self.out({} if view_only else library.view(json.loads(data)['id']))
            if view_only:
                if op=='libraryInfo78':
                    return self.out({'viewOnly':True,'language':view_language(),'items':[]})
                if op=='language78':
                    lang=json.loads(data)['language']
                    if lang not in ('en','zh'):raise ValueError('Unsupported language.')
                    language_path.write_bytes(lang.encode('ascii'))
                    return self.out({'language':lang})
                if op.startswith('library'):return self.send_error(403)
            if op=='libraryInfo78':
                return self.out(library.info())
            if op=='language78':
                return self.out(library.language(json.loads(data)['language']))
            if op=='libraryPath78':
                if not library_key or self.headers.get('X-Pick')!=library_key:
                    return self.send_error(403)
                with library_lock:
                    result=library.relocate(data.decode('utf-8'))
                    recent_import.clear()
                return self.out({'action':result.get('action','')})
            if op=='libraryEdit78':
                payload=json.loads(data)
                ids=payload.get('ids')
                action=payload.get('action')
                if (not isinstance(ids,list) or not ids or not all(isinstance(k,str) for k in ids)
                        or action not in ('copy','move','rename','trash','restore','purge','favorite')):
                    raise ValueError('Invalid library entry.')
                with library_lock:
                    external=None
                    with lock:
                        if set(ids).intersection(d.get('_item78') for d in opened.values()):
                            raise ValueError('Close the result first.')
                        result=library.manage(action,ids,name=payload.get('name',''),
                                              destination=payload.get('destination'),external=external,
                                              favorite=payload.get('favorite'),date_reader=date_parts)
                    if action=='purge':
                        for key in ids:
                            recent_import.pop(key,None)
                return self.out(result)
            if op in ('libraryPut78','libraryMatch78'):
                meta=json.loads(url.unquote(self.headers['X-File']))
                source=hashlib.sha256(data).hexdigest()
                match=library.find_import(meta,source)
                if match or op=='libraryMatch78':
                    return self.out(match or {})
                doc=load(data,meta['name'],compact=True)
                with library_lock:
                    entry=library.put(meta,compact78.pack(doc),source=source)
                    if self.headers.get('X-Prime')=='yes':
                        remember_import(entry['id'],doc)
                return self.out(entry)
            if op=='libraryRead78':
                return self.reply('application/octet-stream',library.read(json.loads(data)['id']))
            if op=='libraryPreview78':
                from app.catalog78 import _uv_thumbnail
                d=imported(json.loads(data))
                i=d['uvIndex']
                return self.out(_uv_thumbnail(d['curves'][i]) if i>=0 else {'status':'no_uv'})
            if op=='dates78':
                names=json.loads(data)['names']
                if not isinstance(names,list) or not all(isinstance(x,str) for x in names):
                    raise ValueError('文件名无效。')
                return self.out([date_parts(n) for n in names])
            if op=='preview78':
                from app.catalog78 import _preview_data,_uv_thumbnail
                name=url.unquote(self.headers['X-File'])
                if not data.startswith(b'PK') and not name.lower().endswith(('.res','.result')):
                    return self.out(_preview_data(data,name,lambda:False))
                # Previews need the original full-resolution UV, never an integration.
                d=native.parse(data,name,compact=True) if data.startswith(b'PK') else load(data,name,compact=True)
                i=d['uvIndex']
                return self.out(_uv_thumbnail(d['curves'][i]) if i>=0 else {'status':'no_uv'})
            if op in ('open','libraryOpen78'):
                if op=='libraryOpen78':
                    params=json.loads(data)
                    d=imported(params,True)
                    attach_view(d,params['id'])
                else:d=load(data,url.unquote(self.headers['X-File']),compact=True)
                if d['format']=='csv' and d['baselineIndex']>=0:
                    from tools.check_grid import window
                    try:d['grid']=window(d)
                    except ValueError:pass
                d['fileMonth78'],d['fileDay78']=date_parts(d.get('filename') or d.get('name') or '')
                d['doubleClickMs']=click_time()
                d['systemDpi'],d['systemDpiY']=copy_dpi_pair()
                d['id']=secrets.token_hex(12)
                with lock:
                    opened[d['id']]=d
                return self.out(d)
            q=json.loads(data or b'{}')
            if op=='chartSeries78':
                from app.autobase78 import displayed
                with lock:d=opened.get(q['id'])
                if not d:raise ValueError('Result is not open.')
                return self.out({'series':displayed(d,q['channel'],q['indices'])})
            if op=='evaluationCsv78':
                from app import autobase78
                import base64
                with lock:d=opened.get(q['id'])
                if not d or not d.get('autoBaseline78'):
                    raise ValueError('No automatic baseline for the current result.')
                data=autobase78.export(d)
                autobase78.verify(d,data)
                if self.headers.get('Accept')=='text/csv':
                    return self.reply('text/csv; charset=utf-16le',data)
                return self.out({'csv':base64.b64encode(data).decode('ascii')})
            if op=='column78':
                from app import column78
                return self.out(column78.calculate(q))
            if op=='amount':
                from tools.math.bridge import amount
                return self.out(amount(q['left'],q['right'],q['area'],q['path_mm'],q['extinction']))
            if op=='calc':
                with lock:d=opened.get(q['id'])
                if d is None:raise ValueError('此结果不在当前会话中，请重新打开。')
                return self.out(compute(d,q))
            if op not in ('close','stop','ping'):return self.send_error(404)
            if op=='close':
                with lock:forget(q.get('id'))
            if op=='stop':threading.Thread(target=self.server.shutdown,daemon=True).start()
            return self.out({})
        except (ConnectionAbortedError,BrokenPipeError,ConnectionResetError):pass
        except Exception as e:self.out({'error':str(e)[:800] or type(e).__name__},400)
from app.library78 import Library
view_only = os.environ.get('PEAK_VIEW_ONLY')=='1'
library = None if view_only else Library()
language_path = Path(os.environ.get('PEAK_INSTALL_DIR') or os.environ.get('LOCALAPPDATA') or ROOT)/'language.txt'
def view_language():
    return 'zh' if language_path.is_file() and language_path.read_bytes()[:2]==b'zh' else 'en'
library_lock = threading.RLock()
recent_import = {}
library_key = os.environ.pop('PEAK_PICK_KEY', '')

def remember_import(key, doc):
    recent_import.clear()
    if sum(len(c['x']) for c in doc['curves']) <= 1500000:
        recent_import[key] = doc

def imported(q, consume=False):
    key = q['id']
    with library_lock:
        if key in recent_import:
            if not consume:return recent_import[key]
            doc=recent_import.pop(key)
        else:
            raw=library.read(key)
            if consume:return load(raw,q['name'],compact=True)
            doc=compact78.unpack(raw,compact=True) if compact78.is_packed(raw) else load(raw,q['name'],compact=True)
            remember_import(key,doc)
            return doc
    from app.autobase78 import attach
    return attach(doc)

def save_view(q):
    if view_only:
        raise ValueError("View only.")
    key = q['id']
    with lock:
        doc = opened.get(q.get('doc'))
        if not doc:
            raise ValueError('Reopen the result.')
        group = key.startswith('compare:')
        if group:
            live = {v.get('_item78') for v in opened.values()}
            if not set(key[8:].split(',')).issubset(live):
                raise ValueError('Reopen the comparison.')
        elif key != doc.get('_item78'):
            raise ValueError('Reopen the result.')
        source = ''
        saved = library.save_view(key,q,source,None if group else doc.get('_view78',''))
        if not group:
            doc['_view78']=saved['revision']
        return saved

def attach_view(doc, key, source=''):
    view, revision = library._view(key,source)
    old = doc.get('layout78') or {}
    if view:
        doc['layout78'] = view if 'state' in view or source and 'notice' in view else {**old, **view}
        doc['alias78'] = view.get('alias78','')
    doc['_item78'] = key
    doc['_view78'] = revision

def main():
    server=ThreadingHTTPServer(('127.0.0.1',0),Server)
    address='http://127.0.0.1:'+str(server.server_port)+token
    print(address,flush=True)
    def reap():
        while time.monotonic()-last<900:time.sleep(40)
        server.shutdown()
    threading.Thread(target=reap,daemon=True).start()
    try:server.serve_forever()
    finally:
        server.server_close()
if __name__=='__main__':main()

