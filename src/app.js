/* Linear-axis operations for the 7.8 Evaluation view.
   State, DOM events and the actual viewport stack belong to the caller.
   All geometric coordinates are unshifted data values. W/H are WPF logical
   pixels (CSS pixels at 100% zoom), not backing canvas bitmap dimensions. */
(function (root, makeRules) {
  'use strict';
  const api = makeRules();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ChartRules = api;
})(globalThis, function () {
  'use strict';
  const F = Math.fround, finite = Number.isFinite;
  const levels = Object.freeze([20, 25, 30, 45, 50, 60, 70, 80]);
  const maxDepth = levels.length, minPixels = 20, stepPixels = 50;
  function valid(v) {
    return !!v && [v.l, v.r, v.b, v.t].every(finite) && v.l < v.r && v.b < v.t;
  }
  function accept(v, rect, depth) {
    if (!valid(v) || !Number.isInteger(depth) || depth < 0 || depth >= maxDepth) return null;
    return function (l, r, b, t) {
      if (rect) {
        const w = rect.W ?? rect.width, h = rect.H ?? rect.height;
        if (!(finite(w) && finite(h) && w > 0 && h > 0)) return null;
        if ((r - l) * w / (v.r - v.l) + 1e-9 < minPixels ||
            (t - b) * h / (v.t - v.b) + 1e-9 < minPixels) return null;
      }
      const out = {l: Math.max(l, v.l), r: Math.min(r, v.r),
                   b: Math.max(b, v.b), t: Math.min(t, v.t)};
      return valid(out) ? out : null;
    };
  }
  function box(v, start, end, rect, depth = 0) {
    const clip = accept(v, rect, depth);
    if (!clip || !start || !end) return null;
    return clip(Math.min(start.x, end.x), Math.max(start.x, end.x),
                Math.min(start.y, end.y), Math.max(start.y, end.y));
  }
  function zoomAt(v, center, depth = 0, rect, level = depth) {
    const clip = accept(v, rect, depth);
    if (!clip || !Number.isInteger(level) || level < 0 || level >= levels.length) return null;
    const x = center ? center.x : (v.l + v.r) / 2;
    const y = center ? center.y : (v.b + v.t) / 2;
    const keep = (100 - levels[level]) / 100;
    const dx = Math.min(x - v.l, v.r - x) * keep;
    const dy = Math.min(y - v.b, v.t - y) * keep;
    return clip(x - dx, x + dx, y - dy, y + dy);
  }
  function wheel(v, anchor, depth = 0, rect, level = depth) {
    return zoomAt(v, null, depth, rect, level);
  }
  function wheelAt(v, anchor, depth = 0) {
    if (!valid(v) || !Number.isInteger(depth) || depth < 0 || depth >= maxDepth || !anchor) return null;
    const {x, y} = anchor;
    if (!(x >= v.l && x <= v.r && y >= v.b && y <= v.t)) return null;
    const fraction = levels[depth] / 100;
    const next = {l:v.l+(x-v.l)*fraction, r:v.r+(x-v.r)*fraction,
                  b:v.b+(y-v.b)*fraction, t:v.t+(y-v.t)*fraction};
    return valid(next) ? followScales(v,next) : null;
  }
  function followScales(v,next) {
    if(v.scales78)next.scales78=v.scales78.map(row=>{
      const move=({b,t})=>{
        const z=project(v,next,{l:v.l,r:v.r,b,t});
        return z?{b:z.b,t:z.t}:{b,t}
      };
      return {unit:row.unit,...move(row)}
    });
    return next
  }
  function pan(v, dx, dy = 0) {
    if (!valid(v) || !finite(dx) || !finite(dy)) return null;
    const next = {l: v.l + dx, r: v.r + dx, b: v.b + dy, t: v.t + dy};
    return valid(next) ? followScales(v,next) : null;
  }
  function arrow(v, key, width, height) {
    if (!valid(v) || !(width > 0 && height > 0)) return null;
    const dx = (v.r - v.l) * stepPixels / width;
    const dy = (v.t - v.b) * stepPixels / height;
    switch (key) {
      case 'ArrowLeft':  return pan(v, -dx, 0);
      case 'ArrowRight': return pan(v, dx, 0);
      case 'ArrowUp':    return pan(v, 0, dy);
      case 'ArrowDown':  return pan(v, 0, -dy);
      default: return null;
    }
  }
  function project(v, next, other) {
    if (!valid(v) || !valid(next) || !valid(other)) return null;
    const x = a => other.l + (a - v.l) * (other.r - other.l) / (v.r - v.l);
    const y = a => other.b + (a - v.b) * (other.t - other.b) / (v.t - v.b);
    return {l: x(next.l), r: x(next.r), b: y(next.b), t: y(next.t)};
  }

  function addMarker(existing, rawX, offset = 0, changedUnit = false) {
    const markers = changedUnit ? [] : Array.from(existing || []);
    const x = F(rawX - offset);
    if (!finite(rawX) || !finite(offset) || !finite(x) || markers.length >= 2 ||
        markers.some(p => F(p - offset) === x)) return markers;
    markers.push(x + offset);
    return markers.sort((a, b) => a - b);
  }
  function rebase(displayed, oldZero, newZero) {
    const delta = F(F(newZero) - F(oldZero));
    return displayed.map(x => F(F(x) - delta));
  }
  function zeroForPhase(phases, name, occurrence = 1) {
    if (!name || !Number.isInteger(occurrence) || occurrence < 1) return 0;
    for (const [position, text] of phases || []) {
      if (text === name && --occurrence === 0) return finite(position) ? F(position) : 0;
    }
    return 0;
  }
  function zeroForInjection(positions, number) {
    if (!positions?.length || !Number.isInteger(number) || number < 1) return 0;
    const position = positions[Math.min(number, positions.length) - 1];
    return finite(position) ? F(position) : 0;
  }
  function indexOnGrid(start, step, n, raw) {
    if (!finite(raw) || !finite(start) || !finite(step) || !(step > 0 && n > 0)) return null;
    const position = F((F(raw) - F(start)) / F(step));
    const lo = Math.floor(position), hi = Math.ceil(position);
    const i = F(position - lo) < F(hi - position) ? lo : hi;
    return i >= 0 && i < n ? (i || 0) : null;
  }
  function indexOnSamples(x, raw) {
    const n = x.length;
    if (!n || !finite(raw)) return null;
    if (n === 1) return F(x[0]) === F(raw) ? 0 : null;
    if (raw < x[0]) return x[0] - raw <= (x[1] - x[0]) / 2 ? 0 : null;
    if (raw > x[n - 1]) return raw - x[n - 1] < (x[n - 1] - x[n - 2]) / 2 ? n - 1 : null;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (x[mid] < raw) lo = mid + 1;
      else hi = mid;
    }
    return lo && raw - x[lo - 1] < x[lo] - raw ? lo - 1 : lo;
  }
  function probe(x, y, raw) {
    if (!x?.length || y?.length !== x.length || !finite(raw) ||
        raw < x[0] || raw > x[x.length - 1]) return null;
    let lo = 0, hi = x.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (x[mid] <= raw) lo = mid + 1;
      else hi = mid;
    }
    const i = lo - 1;
    if (i < 0 || !finite(y[i])) return null;
    if (lo === x.length || x[i] === raw) return F(y[i]);
    if (!finite(y[lo]) || !(x[lo] > x[i])) return null;
    return F(y[i] + (y[lo] - y[i]) / (x[lo] - x[i]) * (raw - x[i]));
  }
  const steps = new WeakMap();
  function regularStep(x) {
    if (!steps.has(x)) steps.set(x, detectStep(x));
    return steps.get(x);
  }
  function detectStep(x) {
    if (x.length < 2) return null;
    const step = (x[x.length - 1] - x[0]) / (x.length - 1);
    if (!(step > 0 && finite(step))) return null;
    for (let i = 1; i < x.length - 1; i++) {
      const expected = x[0] + step * i;
      if (Math.abs(x[i] - expected) > 1e-10 * Math.max(1, Math.abs(expected), Math.abs(step)))
        return null;
    }
    return step;
  }
  function intervalArea(net, first, last, step) {
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 ||
        first >= last || last >= net.length || !(step > 0)) return null;
    let sum = net[first] * 0.5;
    for (let i=first+1; i<last; i++) sum += net[i];
    sum += net[last] * 0.5;
    const value = F(F(sum)*F(step));
    return finite(value) ? value : null;
  }
  function read(x, y, a, b, options = {}) {
    const offset = options.offset ?? 0;
    const row = {x1:null, x2:null, dx:null, y1:null, y2:null, min:null, max:null,
                 mean:null, range:null, i:null, j:null, count:0};
    if (!finite(a) || !finite(offset)) return row;
    if (finite(b) && b < a) [a, b] = [b, a];
    row.x1 = F(a - offset);
    if (finite(b) && F(b - offset) > row.x1) {
      row.x2 = F(b - offset);
      row.dx = F(row.x2 - row.x1);
    }
    if (!x?.length || y?.length !== x.length) return row;
    const step = options.step === undefined ? regularStep(x) : options.step;
    const start = options.start ?? x[0];
    const cvFactor = F(options.cvFactor ?? 1);
    const amplitudeFactor = F(options.amplitudeFactor ?? 1);
    if (!(cvFactor > 0 && finite(cvFactor) && finite(amplitudeFactor))) return row;
    const toGrid = value => F(F(value) / cvFactor);
    const zero = toGrid(options.curveOffset ?? offset);
    const locate = value => {
      const raw = F(toGrid(value) + zero);
      return step == null ? indexOnSamples(x, raw) : indexOnGrid(start, step, x.length, raw);
    };
    const scale = value => F(F(value) * amplitudeFactor);
    const amplitude = i => i === null || !finite(y[i]) ? null : scale(y[i]);
    row.i = locate(row.x1);
    row.y1 = amplitude(row.i);
    if (row.x2 == null) return row;
    row.j = locate(row.x2);
    row.y2 = amplitude(row.j);
    if (row.y1 == null || row.y2 == null || row.i > row.j) return row;
    let min = Infinity, max = -Infinity, sum = 0;
    for (let i = row.i; i <= row.j; i++) {
      if (!finite(y[i])) return row;
      const value = F(y[i]);
      min = Math.min(min, value);
      max = Math.max(max, value);
      sum = F(sum + value);
    }
    row.count = row.j - row.i + 1;
    row.min = scale(min);
    row.max = scale(max);
    row.mean = scale(F(sum / F(row.count)));
    row.range = Math.abs(F(row.max - row.min));
    return row;
  }
  return Object.freeze({levels, maxDepth, minPixels, stepPixels, wheel, wheelAt, zoomAt, box, pan, arrow,
    project, addMarker, rebase, zeroForPhase, zeroForInjection, indexOnGrid, probe, intervalArea, read});
});

;
'use strict';
const $=q=>document.querySelector(q), graph=$('#graph');
const palette=['#326fa8','#ed8000','#76b900','#711371','#ee3324','#1c1c1c','#08a5e1','#89abd5','#f4b366','#add566','#aa71aa','#f5857c','#5f5f5f','#6bc9ed','#22436b','#ca4d00','#446b00','#420b42','#8a1e15','#056083'];
const comparisonInks78=[palette[0],'#c56558','#257662','#745397','#b0762a','#228a9d','#b34a61','#607542',
 '#223657','#a45833','#528a73','#7776ba','#803346','#126e86','#858148','#54395f','#414f36','#84452a','#6f8191','#144c43'];
const comparisonInk78=i=>comparisonInks78[i%comparisonInks78.length]||palette[0];
const color=(s,i)=>s.colors[i]||palette[i%7];
const finite=Number.isFinite;
const fmt=(v,n=3)=>finite(v)?v.toFixed(n):'';
function short(v){return finite(v)?v.toFixed(Math.max(0,3-Number(Math.abs(v).toExponential(1).split('e')[1]))):''}
function lower(x,v){let a=0,b=x.length;while(a<b){let m=(a+b)>>1;if(x[m]<v)a=m+1;else b=m}return a}
function nearest(x,v){let j=lower(x,v);return j===x.length||(j>0&&v-x[j-1]<=x[j]-v)?j-1:j}
const range=(x,y,a,b)=>{let lo=Infinity,hi=-Infinity;for(let j=lower(x,a);j<x.length&&x[j]<=b;j++){if(y[j]<lo)lo=y[j];if(y[j]>hi)hi=y[j]}return [lo,hi]};
function tick(span,n){let raw=span/Math.max(n,1),f=10**Math.floor(Math.log10(raw));return ([1,2,2.5,5,10].find(t=>t*f>=raw*.93)||10)*f}
function ticks(lo,hi,sz,fun){if(!finite(sz)||sz<=0)return;for(let k=0,i=Math.ceil(lo/sz-1e-9);k<300&&(i+k)*sz<=hi+sz*1e-8;k++){let v=(i+k)*sz;fun(v,String(Number(v.toPrecision(10))))}}
function primary(s){return s.d.curves[s.o.channel]}
function coord(s,i){return s.d.curves[i]?.[s.o.key]||[]}
function baseRange(s,l,r){
  const csv=s.d.format==='csv';
  let b=csv&&!s.line&&!s.fill?null:s.base;
  const baseline=csv?primary(s).baselineIndex??(s.o.channel===s.d.uvIndex?s.d.baselineIndex:-1):-1;
  if(baseline>=0){
    const c=s.d.curves[baseline];
    if(c?.[s.o.key]){
      const u=range(c[s.o.key],c.y,l,r);
      if(!b?.x)return u;
      const v=range(b.x,b.y,l,r);
      return [Math.min(u[0],v[0]),Math.max(u[1],v[1])]
    }
  }
  if(!b&&s.o.base>=0){let c=s.d.curves[s.o.base];b={x:c[s.o.key],y:c.y}}
  return b?.x?range(b.x,b.y,l,r):[Infinity,-Infinity]
}
function fitY(s,l,r){
 let c=primary(s),[bottom,top]=range(c[s.o.key],c.y,l,r),base=baseRange(s,l,r)[0];
 if(!finite(top))return [0,1];
 if(finite(base))bottom=Math.min(bottom,base);
 let span=top-bottom||Math.max(Math.abs(top)*.05,1);
 let low=s.pad[0]/100,high=s.pad[1]/100;
 if(s.d.format==='csv'&&s.fill&&s.out&&typeof S!=='undefined'&&s===S&&!s.comparing&&rect?.H>0){
   const required=14.37/rect.H;
   if(required>high&&required<1-low){
     for(const p of s.out.peaks){
       if(!(p.apex>=l&&p.apex<=r&&p.height>0))continue;
       const gap=(top-c.y[nearest(c[s.o.key],p.apex)])/span;
       if(gap>=0&&gap<1)high=Math.max(high,(required-gap*(1-low))/(1-gap))
     }
   }
 }
 return [bottom-span*low/(1-low-high),top+span*high/(1-low-high)]
}
function view(s,l,r,y=null){let v=y||fitY(s,l,r);return {l,r,b:v[0],t:v[1]}}
function resetView(s){Axis78.initialize(s)}
let rect,drag=null,hover=-1,space=false;
function draw(exportCanvas=null,subject=S,preview=null){
 if(!subject)return;
 if(typeof releasedCharts78!=='undefined'&&releasedCharts78.has(subject))return;
 let s=subject,cv=exportCanvas||graph,ex=!!exportCanvas;
 const screen=!ex&&!preview;
 const scale=ex?cv.copyScale78||1:1;
 let w=ex?cv.width/scale:cv.clientWidth,h=ex?cv.height/scale:cv.clientHeight;
 if(w<120||h<95)return;
 let dpr=ex?scale:window.devicePixelRatio||1;
 if(screen){
   if(edge78){
     if(!samePeakView78(edge78))releasePeakDrag78(edge78.s);
     else if(edge78.phase!=='frame')return
   }
   if(edge78)releasePeakDrag78(edge78.s);
   const pixels=n=>n%2===.5?Math.floor(n):Math.round(n);
   const pw=pixels(w*dpr),ph=pixels(h*dpr);
   if(cv.width!==pw)cv.width=pw;
   if(cv.height!==ph)cv.height=ph
 }
 const g=preview?.context||cv.getContext('2d');
 if(!preview)g.setTransform(cv.width/w,0,0,cv.height/h,0,0);
 g.fillStyle='white';g.fillRect(0,0,w,h);
 const line=(a,b,c,d,col,width=1)=>{g.beginPath();g.strokeStyle=col;g.lineWidth=width;g.moveTo(a,b);g.lineTo(c,d);g.stroke()};
 function text(msg,x,y,align='left',col='#18181b',font='11px "Segoe UI",sans-serif',limit=w){
  g.fillStyle=col;g.font=font;g.textAlign=align;g.textBaseline='middle';let value=String(msg);
  if(value.length>8&&limit<w&&g.measureText(value).width>limit){
    value=value.slice(0,Math.floor(limit/3));while(value.length&&g.measureText(value+'…').width>limit)value=value.slice(0,-1);
    value+='…'
  }
  g.fillText(value,x,y,Math.max(1,limit));return value}
 const opts=s.o, c=primary(s),x=c[opts.key],y=c.y,peaks=s.out?.peaks||[];
 const v=preview?.view||s.v;
 const scaleState=preview&&s.right?.length?{...s,v,zoom:s.zoom.length?s.zoom:[s.v]}:s;
 let framed=!ex&&isRef(),legendRight=s.legend&&(framed||w>680)&&s.legpos!=='Top';
 let L=framed?58:54,R=w-(legendRight?(framed?195:143):32),T=framed?67:h>=240?59:43,B=h-(framed?35:32);
 if(ex&&!s.legend&&s.imageFit&&s.imageFit.width===w&&s.imageFit.v.l===v.l&&s.imageFit.v.r===v.r)R=w-s.imageFit.right;
 if(s.legend&&!legendRight)T+=20;
 const leftUnit=Axis78.left(s);
 const yaxis=s.right?.length?chartAxisSlots(s).slots.flatMap((i,slot)=>i<0?[]:[{i,slot}]):[];
 for(const a of yaxis){if(a.slot===1)L+=60;else R-=60}
 const standard=framed&&!s.comparing&&!s.tile78&&!s.legend&&!yaxis.length&&w>=250&&h>=150;
 if(standard){
   L=56+1/3;R=L+w-87;T=60.61+1/3;B=h-31
 }
 let W=R-L,H=B-T;
 const X=val=>L+(val-v.l)*W/(v.r-v.l),leftY=val=>B-(val-v.b)*H/(v.t-v.b);
 const scales=new Map([[leftUnit,{b:v.b,t:v.t,Y:leftY}]]);
 function scaleFor(unit){
   if(!scales.has(unit)){
     const [b,t]=Axis78.displayBounds(scaleState,unit);
     scales.set(unit,{b,t,Y:val=>B-(val-b)*H/(t-b)})
   }
   return scales.get(unit)
 }
 const Y=s.show[opts.channel]?scaleFor(c.unit).Y:leftY;
 const inv=px=>v.l+(px-L)*(v.r-v.l)/W;
 const mapY=py=>v.b+(B-py)*(v.t-v.b)/H;
 const ref=s.offset;
 if(screen)rect={X,Y:leftY,inv,mapY,L,R,T,B,W,H,curveV:scales.get(c.unit),peakHits78:[]};
 else if(ex)cv.tileBox78=[L,T,W,H,v.l,v.r,v.b,v.t];
 const blue=color(s,opts.channel);
 const showTitle=!s.comparing&&!s.tile78&&!cv.closest("#preview78");
 const titleX=framed&&!standard?14:10,titleY=framed&&!standard?22:16;
 const titleWidth=framed?w-titleX-34:w-29;
 const painted=showTitle?text(PlotTitle78.label(s),titleX,titleY,'left','#18181b','17px "Segoe UI Semibold","Microsoft YaHei",sans-serif',titleWidth):'';
 if(screen)PlotTitle78.position(s,titleX,titleY,framed&&painted?Math.min(titleWidth,g.measureText(painted).width):0);
 text(leftUnit||'–',L-4,T-18,'right');text(s.unit,R+11,B+9);
 const axisInk='#8e8e8e',tickLength=5;
 function axisStep(span,capacity){
   const step=span/Math.max(2,Math.min(12,Math.floor(capacity)));
   const decade=10**Math.floor(Math.log10(step));
   return step<2*decade?2*decade:step<5*decade?5*decade:10*decade
 }
 const x0=v.l-ref,x1=v.r-ref;
 const xWidth=Math.max(g.measureText(String(+x0.toFixed(3))).width,g.measureText(String(+x1.toFixed(3))).width);
 const xstep=axisStep(x1-x0,Math.min(w<250?6:12,W/Math.max(24,1.4*xWidth)));
 ticks(x0,x1,xstep/2,val=>{
   const x=Math.round(X(val+ref))+.5;
   line(x,B+.5-tickLength/2,x,B+.5+tickLength/2,axisInk)
 });
 ticks(x0,x1,xstep,(val,str)=>text(str,Math.round(X(val+ref))+.5,B+12,'center'));
 function yTicks(b,t,pixel,x,dir,align,limit){
   const step=axisStep(t-b,H/19);
   ticks(b,t,step/2,val=>{
     const y=Math.round(pixel(val))+.5;
     line(x+tickLength*dir,y,x,y,axisInk)
   });
   ticks(b,t,step,(val,str)=>text(str,x+(tickLength+2)*dir,Math.round(pixel(val))+.5,align,'#18181b',undefined,limit))
 }
 yTicks(v.b,v.t,leftY,L+.5,-1,'right',L-9);
 let nextRight=R;
 yaxis.forEach(({i,slot})=>{
   const {unit}=s.d.curves[i],{b,t,Y:pixel}=scaleFor(unit);
   const left=slot===1,xx=left?L-60:nextRight,dir=left?-1:1,align=left?'right':'left';
   if(!left)nextRight+=60;
   line(xx,T,xx,B,axisInk);text(unit,xx+5*dir,T-18,align);
   yTicks(b,t,pixel,xx,dir,align)
 });
 g.save();g.beginPath();g.rect(L,T,W,H+1);g.clip();
 if(s.phases){
    let phases=phaseItems(s);
    phases.forEach(([v,name],j)=>{let a=Math.max(L,X(v)),b=Math.min(R,j===phases.length-1?R:X(phases[j+1][0]));if(b-a>32)text(name,(a+b)/2,B-12,'center','#464649',undefined,b-a-4)})
 }
 const fractionFont='12px "Cytiva Aktiv","Segoe UI",sans-serif',fractionInk='#a9a9a9';
 const fractionLabels=[],fractionY=B-H*.05,markerRadius=1.5;
 const fractionTextY=fractionY-markerRadius-10;
 function fractionStrip(fr,key,dx){
   const raw=key==='t'&&fr.eventTimes?.length;
   const xx=raw?fr.eventTimes:fr[key],labels=raw?fr.eventLabels:fr.y;
   if(!xx)return;
   for(let j=0;j<xx.length;j++){
     if(!finite(xx[j]))continue;
     const a=X(xx[j]+dx);
     if(a<L||a>R)continue;
     line(a,B,a,fractionY,fractionInk);
     fractionLabels.push({x:a,label:String(labels[j]??'')})
   }
 }
 if(s.comparing||s.tile78){
   if(s.showFractions78)for(const {q,dx} of (s.comparing?s.layouts:[{q:s,dx:0}]))
     for(const index of comparisonFractions78(q))fractionStrip(q.d.curves[index],q.o.key,dx)
 }else if(opts.fraction>=0&&s.show[opts.fraction])fractionStrip(s.d.curves[opts.fraction],opts.key,0);
 if(fractionLabels.length){
   if(s.comparing||s.tile78)fractionLabels.sort((a,b)=>a.x-b.x);
   g.font=fractionFont;g.textAlign='center';
   let right=-Infinity;
   for(const item of fractionLabels){
     const {label,x}=item;
     if(label){
       const size=g.measureText(label);
       const pos=Math.min(R-size.actualBoundingBoxRight-1,Math.max(L+size.actualBoundingBoxLeft+1,x));
       if(pos-size.actualBoundingBoxLeft<Math.max(L,right+5))continue;
       right=pos+size.actualBoundingBoxRight;
       item.pos=pos;
       if(!cv.archiveTitle78)text(label,pos,fractionTextY,'center',fractionInk,fractionFont)
     }
     g.fillStyle=g.strokeStyle=fractionInk;g.lineWidth=1;
     g.beginPath();g.arc(x,fractionY,markerRadius,0,2*Math.PI);g.fill();g.stroke()
   }
 }
 for(let [i,ch] of s.d.curves.entries()){
  if(!s.show[i]||i===opts.fraction||ch.kind!=='event'||!ch[opts.key])continue;
  ch[opts.key].forEach((a,j)=>{if(a>=v.l&&a<=v.r){line(X(a),B,X(a),B-45,'#848e92');text(ch.y[j]||ch.name,X(a)+4,B-43,'left','#6d7476')}})
 }
 function path78(xx,yy,a,b,step,mapper,dx=0){
   if((b-a)*step<0)return;
   const last=b+step;
   if(ex||(b-a)*step<Math.max(1024,W*dpr*6)){
     for(let j=a;j!==last;j+=step)g.lineTo(X(xx[j]+dx),mapper(yy[j]));
     return
   }
   const span=(v.r-v.l)/(4*W*dpr);
   let j=a,sign=0;
   g.lineTo(X(xx[j]+dx),mapper(yy[j]));
   for(let i=a+step;i!==last;i+=step){
     const prev=i-step;
     const d=yy[i]-yy[prev];
     const rising=d>0?1:d<0?-1:0;
     if(sign&&sign!==rising&&prev!==j){
       g.lineTo(X(xx[prev]+dx),mapper(yy[prev]));j=prev
     }
     sign=rising;
     if(Math.abs(xx[i]-xx[j])>span&&prev!==j){
       g.lineTo(X(xx[prev]+dx),mapper(yy[prev]));j=prev
     }
     if(i===b||Math.abs(xx[i]-xx[j])>=span){
       g.lineTo(X(xx[i]+dx),mapper(yy[i]));j=i
     }
   }
 }

 function trace(xx,yy,col,width=1.3,mapper=Y,dx=0){
    if(!xx?.length)return;
    const a=Math.max(0,lower(xx,v.l-dx)-1),b=Math.min(xx.length,lower(xx,v.r-dx)+1);
    g.beginPath();g.lineWidth=width;g.strokeStyle=col;g.lineJoin='round';
    path78(xx,yy,a,b-1,1,mapper,dx);
    g.stroke()
 }
 let labels=[];
 const drawn=[];
 let leg=[];
 const traces=()=>{
 let all=s.d.curves.map((ch,i)=>[i,ch]).filter(([i,ch])=>s.show[i]&&ch.kind==='signal'&&ch[opts.key]?.length);
 all.sort(([i],[j])=>Number(i!==opts.channel)-Number(j!==opts.channel));
 for(let [i,ch] of all){
   if(s.comparing&&i===s.o.channel)continue;
   const yy=scaleFor(ch.unit).Y;
   if(i===opts.base&&s.line&&s.base&&opts.mode==='provided')continue;
   const st=Curve78.style(s,i,ex),w=st?.width||ch.thickness||1.3;
   g.save();Curve78.pen(g,st,w);
   drawn.push(i);trace(ch[opts.key],ch.y,color(s,i),w,s.tileDy78?z=>yy(z+s.tileDy78):yy);g.restore();
   leg.push([color(s,i),[s.resultName?(s.d.resultName||s.d.name):'',s.curveName===false?'':ch.name].filter(Boolean).join(' ')])
 }
 if(s.show[opts.channel]&&s.base&&s.line)trace(s.base.x,s.base.y,blue,1.2);
 if(s.comparing)for(const [j,{q,dx,dy,co}] of s.layouts.entries()){
    let u=primary(q),st=Curve78.compareStyle(s,q.d.id,ex),pen=st?.color||co;
    const w=st?.width||1.3;
    g.save();Curve78.pen(g,st,w);trace(coord(q,q.o.channel),u.y,pen,w,z=>Y(z+dy),dx);g.restore();
    leg.push([pen,[s.curveName===false?'':u.name,s.resultName?(q.d.resultName||q.d.name):''].filter(Boolean).join(' ')])
 }
 else if(s.compare)for(let [j,other] of selectedDocs().entries()){
   if(other===s||other.unit.toLowerCase()!==s.unit.toLowerCase()||primary(other).unit!==c.unit)continue;
   let co=palette[1+j%6],u=primary(other);
   trace(u[other.o.key],u.y,co,1.35,Y,s.offset-other.offset+other.shift);
   leg.push([co,other.d.resultName||other.d.name])
 }
 };
 traces();
 if(screen){
   if(chartFrame&&(chartFrame.s!==s||!s.fill||!peaks.length||!s.show[opts.channel]||!s.base?.x?.length)){
     chartFrame.image.width=chartFrame.image.height=1;
     chartFrame=null
   }
   if(!main.dataset.resize78&&s.fill&&peaks.length&&s.show[opts.channel]&&s.base?.x?.length){
     const image=chartFrame?.image||document.createElement('canvas');
     if(image.width!==cv.width)image.width=cv.width;
     if(image.height!==cv.height)image.height=cv.height;
     image.getContext('2d').drawImage(cv,0,0);
     chartFrame={s,image,height:cv.height,labels}
   }else chartFrame=null
 }
 if(s.show[opts.channel]&&s.fill&&s.out&&s.base?.x?.length){
  for(let [i,p] of peaks.entries()){
   if(p.right<v.l||p.left>v.r)continue;
   let a=nearest(x,p.left),b=nearest(x,p.right),u=nearest(x,p.apex);
   if(!finite(p.apex)||a>=b)continue;
   let sel=!ex&&s.sel.includes(i);
   g.fillStyle=blue;g.globalAlpha=sel ? .6 : .2;
   g.beginPath();
   const z=displayedContour78(s,p);
   if(z)z.x.forEach((v,j)=>g.lineTo(X(v),Y(z.upper[j])));
   else path78(x,y,a,b,1,Y);
   let bx=s.base.x,by=s.base.y;
   if(z)for(let j=z.x.length-1;j>=0;j--)g.lineTo(X(z.x[j]),Y(z.lower[j]));
   else if(bx.length)path78(bx,by,nearest(bx,p.right),nearest(bx,p.left),-1,Y);
   else {g.lineTo(X(p.right),Y(p.baseRight||0));g.lineTo(X(p.left),Y(p.baseLeft||0))}
   g.closePath();g.fill();g.globalAlpha=1;
   if(z&&p.skimK!=null)trace(z.x,z.lower,blue,1);
   for(let [a1,a2,a3] of [[p.left,z?.upper[0]??y[a],z?.lower[0]??p.baseLeft],[p.right,z?.upper.at(-1)??y[b],z?.lower.at(-1)??p.baseRight]]){
    let q=X(a1),e=Y(a2),k=Y(a3??(bx.length?by[nearest(bx,a1)]:0));
    if(p.height>0)e=Math.min(e,k-.1*H);else if(p.height<0)k=Math.min(k,e-.1*H);
    line(q,e,q,k,blue);g.fillStyle=blue;g.fillRect(q-1.5,e-1.5,3,3);g.fillRect(q-1.5,k-1.5,3,3)
   }
   const ax=X(p.apex),ay=Math.max(T-7,Y(y[u])-(ex?10:9));
   if(ax>=L&&ax<=R){
     if(screen)rect.peakHits78.push({i,x:ax,y:Y(y[u]),half:3.5,h:3.5});
     if(!labels.some(q=>Math.abs(q[1]-ax)<30&&Math.abs(q[2]-ay)<13))labels.push([fmt(p.apex-ref,2),ax,ay,i])
   }
  }
 }
 if(cv.archiveTitle78)for(const {label,pos} of fractionLabels){
   if(pos==null)continue;
   g.font=fractionFont;g.textBaseline='middle';g.textAlign='center';
   g.lineWidth=2;g.strokeStyle='#ffffffdf';g.strokeText(label,pos,fractionTextY);
   text(label,pos,fractionTextY,'center','#525f70',fractionFont)
 }
 if(ex&&s.show[opts.channel]&&s.mask&&s.source!=='original'&&s.source!=='replay'){
   for(let [a,b] of [[X(opts.start),L],[X(opts.end),R]]){
     g.fillStyle='rgba(220,220,220,.5)';g.fillRect(a,T,b-a,H);
     Pointer78.indicator(g,a,T,H,'#708090')
   }
 }
 g.restore();line(L+.5,T,L+.5,B+.5,'#8e8e8e');line(L,B+.5,R,B+.5,'#8e8e8e');
 for(let [label,a,b,i] of labels){
   g.font='11px "Segoe UI",sans-serif';
   const margin=g.measureText(label).width/2+1;
   if(b<=B-6){
     const center=Math.min(R-margin,Math.max(L+margin,a));
     text(label,center,b,'center');
     if(screen)rect.peakHits78.push({i,x:center,y:b,half:margin,h:6,label:true})
   }
 }
 if(legendRight)leg.slice(0,Math.floor(H/24)).forEach(([co,name],i)=>{line(w-157,T-20+i*24,w-123,T-20+i*24,co,4);text(name,w-121,T-20+i*24,'left','#18181b',undefined,117)});
 else if(s.legend)leg.slice(0,Math.floor(W/130)).forEach(([co,name],i)=>{line(L+30+130*i,T-18,L+56+130*i,T-18,co,3);text(name,L+60+130*i,T-18,'left','#18181b',undefined,99)});
 if(screen){
   graph.dataset.renderer='Canvas';
   s.drawing??={};s.drawing.screen={engine:'Canvas',channels:drawn,box:[L,T,W,H,v.l,v.r,v.b,v.t]};
   Pointer78.sync()
 }
}
function repaintViewport78(){
 if(!isRef())return refresh();
 if(!S.zoom.length)Axis78.reconcile(S);
 Axis78.sync(S,true);
 const reset=$('#ribbon [data-do=full]');
 if(reset)reset.disabled=!S.zoom.length;
 draw()
}
function zoom(v,step=false){
 if(!v)return draw();
 if(!finite(v.l)||!finite(v.r)||!finite(v.b)||!finite(v.t)||!(v.r>v.l&&v.t>v.b))return statusText('坐标范围无效',true);
 if(isRef()&&S.zoom.length>=ChartRules.maxDepth)return;
 S.zoomLevel=(S.zoom.length?S.zoomLevel||0:0)+(step?1:0);
 S.zoom.push(S.v);if(S.zoom.length>8)S.zoom.shift();
 S.v=v;repaintViewport78()
}
function back(){
 if(S.zoom.length){
   S.v=S.zoom.pop();S.zoomLevel=S.zoom.length?Math.max(0,(S.zoomLevel||0)-1):0;
 }else if(!isRef())resetView(S,false);
 repaintViewport78()
}
function pan(dx,dy=0){
 const next=ChartRules.pan(S.v,dx,dy);
 if(!next||(!dx&&!dy))return;
 if(!S.zoom.length){S.zoom.push(S.v);S.zoomLevel=0}
 S.v=next;repaintViewport78()
}
const chartPendingClicks=new Map();
function queueChartClick(s,x,callback){
 const tool=s.tool,key=s.o.key,channel=s.o.channel,v=s.v;
 const commit=()=>{
   chartPendingClicks.delete(id);
   if(s===S&&s.tool===tool&&s.v===v&&s.o.key===key&&s.o.channel===channel&&isRef())callback()
 };
 const id=setTimeout(commit,s.d?.doubleClickMs||500);
 chartPendingClicks.set(id,{x,commit})
}
function cancelChartClicks(nextX){
 for(const [id,pending] of chartPendingClicks){
   clearTimeout(id);
   if(finite(nextX)&&Math.abs(pending.x-nextX)>3)pending.commit()
 }
 chartPendingClicks.clear()
}
function plotY(s,y){
 if(typeof Axis78==='undefined'||primary(s).unit===Axis78.left(s))return rect.Y(y);
 if(rect.curveDoc!==s){
   rect.curveDoc=s;rect.curveV=Axis78.primaryView(s)
 }
 const v=rect.curveV;return rect.B-(y-v.b)*rect.H/(v.t-v.b)
}
const sharedSeries78=new WeakMap();
function sharedPeakRows78(out){
 const rows=out.peaks,cached=sharedSeries78.get(out);
 if(cached?.rows===rows)return cached.shared;
 const shared=new Set(),state=out.meta?.skimState78;
 sharedSeries78.set(out,{rows,shared});
 if(!state&&!rows.some(p=>p.skimK!=null||p.contour))return shared;
 const hidden=state?.bounds&&state.selected?.length===rows.length;
 const spans=hidden?state.bounds.map(([a,b],i)=>state.segments?.[i]?.beforeWindow78||[a,b]):
   rows.map(p=>p.beforeWindow78||[p.leftIndex??p.left,p.rightIndex??p.right]);
 const invalid=new Set();
 rows.forEach((p,i)=>{if(p.contour?.upper.includes(null))invalid.add(hidden?state.selected[i]:i)});
 const order=spans.map((_,i)=>i).sort((i,j)=>spans[i][0]-spans[j][0]||spans[j][1]-spans[i][1]);
 const ends=[],raw=new Set();
 for(let start=0;start<order.length;){
   let next=start,far=-Infinity,crossing=false;
   do{
     const i=order[next++],[a,b]=spans[i];
     while(ends.length&&ends.at(-1)<=a)ends.pop();
     if(invalid.has(i)||ends.length&&ends.at(-1)<b)crossing=true;
     ends.push(b);far=Math.max(far,b)
   }while(next<order.length&&spans[order[next]][0]<far);
   if(crossing)for(let j=start;j<next;j++)raw.add(order[j]);
   ends.length=0;start=next
 }
 rows.forEach((p,i)=>{if(raw.has(hidden?state.selected[i]:i))shared.add(p)});
 return shared
}
function displayedContour78(s,p){
 return sharedPeakRows78(s.out).has(p)?null:p.contour
}
function peakUnderPointer(s,x,py){
 if(!s.show[s.o.channel]||!s.fill||!s.out||!s.base?.x?.length)return -1;
 const px=rect.X(x);
 let best=-1,distance=Infinity;
 for(const m of rect.peakHits78||[]){
   const dx=px-m.x,dy=py-m.y;
   if(Math.abs(dx)>m.half||Math.abs(dy)>m.h)continue;
   const d=dx*dx+dy*dy;
   if(d<distance){best=m.i;distance=d}
 }
 if(best!==-1)return best;
 const c=primary(s),y=ChartRules.probe(c[s.o.key],c.y,x),b=ChartRules.probe(s.base.x,s.base.y,x);
 if(!finite(y)||!finite(b)||py<plotY(s,Math.max(y,b))||py>plotY(s,Math.min(y,b)))return -1;
 const rows=s.out.peaks,shared=sharedPeakRows78(s.out);
 if(shared.size){
   for(let i=rows.length-1;i>=0;i--){
     const p=rows[i];
     if(shared.has(p)&&p.left<=x&&x<=p.right&&p.left<p.right)return i
   }
 }
 return rows.findIndex(p=>{
   if(x<p.left||x>p.right||shared.has(p))return false;
   const z=p.contour;if(!z)return true;
   const a=ChartRules.probe(z.x,z.lower,x),b=ChartRules.probe(z.x,z.upper,x);
   return finite(a)&&finite(b)&&py>=plotY(s,Math.max(a,b))&&py<=plotY(s,Math.min(a,b))
 })
}
function onLimit(s,p,k,py,dx){
 const c=primary(s),x=p[k],z=displayedContour78(s,p);
 const y=z?.upper.at(k==='left'?0:-1)??ChartRules.probe(c[s.o.key],c.y,x)??c.y[nearest(c[s.o.key],x)];
 const b=z?.lower.at(k==='left'?0:-1)??(k==='left'?p.baseLeft:p.baseRight)??ChartRules.probe(s.base.x,s.base.y,x)??0;
 let top=plotY(s,y),bottom=plotY(s,b),add=Math.max(0,rect.H*.1-Math.abs(top-bottom));
 if(p.height>0)top-=add;else bottom-=add;
 const lo=Math.min(top,bottom),hi=Math.max(top,bottom);
 return py>=lo&&py<=hi?dx<=3.5:dx<=2&&py>=lo-2&&py<=hi+2
}
function hit(px,py){
 if(!S||!rect)return null;
 let {X,Y,L,R,B,T}=rect;
 if(py<T&&py>=T-13&&S.tool==='pan'&&rect.peakHits78?.some(p=>p.label&&Math.abs(px-p.x)<=p.half&&Math.abs(py-p.y)<=p.h))return {kind:'pan',labelHit:true};
 if(px<L-4||px>R+4||py<T||py>B)return null;
 if(space&&S.pan78&&S.tool!=='add')return {kind:'pan',force:true};
 if(S.tool==='marker'||S.tool==='add')return {kind:S.tool};
 if(!S.show[S.o.channel])return {kind:'pan'};
 if(S.fill&&S.out&&S.base?.x?.length){
  const shared=sharedPeakRows78(S.out);
  let best=null,dist=isRef()?3.5:6;
  for(let [i,p] of S.out.peaks.entries())for(let k of ['left','right']){
    const u=Math.abs(X(p[k])-px);
    if((u<dist||u===dist&&(!best||shared.has(p)))&&(!isRef()||onLimit(S,p,k,py,u))){dist=u;best={kind:'edge',i,k}}
  }
  if(best)return best
 }
 if(S.mask&&S.source!=='original'&&S.source!=='replay')for(let k of ['start','end'])if(Math.abs(px-X(S.o[k]))<(isRef()?10:5))return {kind:'window',k};
 return {kind:'pan'}
}
let edge78=null;
function samePeakView78(d){
 return d.s===S&&S.d===d.doc&&S.v===d.v&&S.o.channel===d.channel&&S.o.key===d.key&&
   graph.clientWidth===d.w&&graph.clientHeight===d.h&&isRef()===d.ref&&
   (d.phase==='frame'||(S.out===d.out&&S.o===d.options&&S.tool===d.tool))
}

function releasePeakDrag78(s){
 const d=edge78;
 if(!d||d.s!==s)return;
 edge78=null;if(drag===d)drag=null;
 if(graph.hasPointerCapture(d.pid))graph.releasePointerCapture(d.pid);
 Pointer78.dropPeak()
}
function cancelPeak78(){
 const d=edge78;
 if(!d||d.phase!=='move')return;
 releasePeakDrag78(d.s);
 cancelChartClicks();Pointer78.end()
}
function beginPeak78(e,h){
 if(busy||graph.dataset.renderer==='pending')return;
 cancelChartClicks();
 const box=graph.getBoundingClientRect(),a=e.clientX-box.left,y=e.clientY-box.top;
 const at=h.kind==='edge'?S.out.peaks[h.i][h.k]:S.o[h.k];
 edge78=drag={...h,pid:e.pointerId,s:S,doc:S.d,options:S.o,channel:S.o.channel,key:S.o.key,
   out:S.out,base:S.base,v:S.v,tool:S.tool,ref:isRef(),matrix:rect,w:graph.clientWidth,h:graph.clientHeight,
   phase:'move',a,b:rect.X(at),y0:y,y1:y,at,value:at,ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey,
   coupled:h.kind==='edge'&&linkedEdge(h.i,h.k,at),moved:false};
 if(h.kind==='edge'){
   const n=h.i+(h.k==='left'?-1:1),k=h.k==='left'?'right':'left';
   const limit=(i,k,at,active)=>({i,k,at,value:at,active,moved:false,removed:false});
   edge78.snap=snapDrag78(S);
   edge78.limits=[limit(h.i,h.k,at,true)];
   const other=S.out.peaks[n];
   const separate=other&&sharedPeakRows78(S.out).has(S.out.peaks[h.i])&&
     (h.k==='left'?other.right-at:at-other.left)>=.001;
   if(separate)edge78.coupled=false;
   else if(other)edge78.limits.push(limit(n,k,other[k],edge78.coupled));
   edge78.shared78=sharedDrop78(edge78)
 }
 graph.setPointerCapture(e.pointerId);
 Pointer78.track(a,y)
}
function edgeSample78(xs,ys,x,right){
 let j=lower(xs,x);
 if(right)while(j<xs.length&&xs[j]===x)j++;
 if(j<1)return ys[0];
 if(j>=xs.length)return ys[ys.length-1];
 const i=j-1;
 return ys[i]+(ys[j]-ys[i])*(x-xs[i])/(xs[j]-xs[i])
}
function sharedDrop78(d){
 const [first,other]=d.limits;
 if(!other||!d.coupled)return null;
 const [l,r]=first.k==='right'?[first.i,other.i]:[other.i,first.i];
 const a=d.out.peaks[l],b=d.out.peaks[r];
 if(sharedPeakRows78(d.out).has(a)||sharedPeakRows78(d.out).has(b))return null;
 if(a.rightType!=='SkimDrop'||b.leftType!=='SkimDrop'||!a.contour||!b.contour||
    !finite(a.skimK)||!finite(a.skimM)||a.skimK!==b.skimK||a.skimM!==b.skimM)return null;
 return [a.contour,b.contour]
}
function updateLimits78(d,x){
 const rows=d.out.peaks,[first,neighbor]=d.limits,left=d.k==='left',a=rows[first.i];
 const b=neighbor&&rows[neighbor.i],c=primary(d.s),xs=c[d.key],bx=d.base.x;
 if(x<Math.max(xs[0],bx[0])||x>Math.min(xs.at(-1),bx.at(-1)))return false;
 if(left?(x>a.right||b&&x<b.left):(x<a.left||b&&x>b.right))return false;
 const right=x>d.value;
 if(x===d.value||!d.limits.some(t=>t.active))return false;
 const z=d.shared78?.find(q=>x>=q.x[0]&&x<=q.x.at(-1));
 const raw=edgeSample78(xs,c.y,x,right),baseline=edgeSample78(bx,d.base.y,x,right);
 const signal=z?edgeSample78(z.x,z.upper,x,right):raw;
 const base=z?edgeSample78(z.x,z.lower,x,right):baseline;
 if(!finite(raw)||!finite(baseline)||!finite(signal)||!finite(base))return false;
 const positive=raw>baseline||baseline!==0;
 let changed=false;
 for(const t of d.limits){
   if(!t.active)continue;
   const expands=t.k==='left'?x<t.value:x>t.value;
   if(expands&&(rows[t.i].height>0)!==positive){t.active=false;t.removed=true;continue}
   t.value=x;t.moved=changed=true;t.signal=signal;t.base=base
 }
 if(!changed)return false;
 if(neighbor&&!neighbor.active&&first.active&&(left?x<=neighbor.value:x>=neighbor.value)){
   Object.assign(neighbor,{active:true,removed:false,moved:true,value:x,signal,base})
 }
 if(first.removed&&neighbor?.active&&(left?x>=first.value:x<=first.value)){
   Object.assign(first,{active:true,removed:false,moved:true,value:x,signal,base})
 }
 d.coupled=!!(first.active&&neighbor?.active);
 return true
}
function movePeak78(e,d){
 if(e.pointerId!==d.pid)return;
 if(!samePeakView78(d)){cancelPeak78();return}
 const m=d.matrix,box=graph.getBoundingClientRect(),px=e.clientX-box.left;
 const x=m.inv(px);
 d.y1=Math.min(m.B,Math.max(m.T,e.clientY-box.top));
 if(!d.moved&&px===d.a)return;
 if(d.kind==='edge'){
   if(!updateLimits78(d,x))return
 }else{
   const xs=coord(d.s,d.channel);
   const lo=m.inv(m.L),hi=m.inv(m.R),margin=(hi-lo)/100;
   if(x<xs[0]||x>xs.at(-1)||(d.k==='start'?
       x-lo<margin||d.options.end-x<margin:hi-x<margin||x-d.options.start<margin))return
 }
 d.moved=true;d.value=x;d.b=m.X(x)
}
async function finishPeak78(e,d){
 if(e.pointerId!==d.pid)return;
 movePeak78(e,d);
 if(edge78!==d)return;
 drag=null;
 if(!d.moved){
   releasePeakDrag78(d.s);Pointer78.end();
   if(d.kind==='edge')selectPeak(d.i,d.ctrl,d.shift);
   return
 }
 d.phase='calc';
 Pointer78.finishPeak(d);
 const guard={
   limits:d.limits,snap:d.snap,
   current:()=>edge78===d&&samePeakView78(d),
   accepted:()=>{d.phase='frame';Pointer78.finishPeak(d)}
 };
 try{
   if(d.kind==='edge')await editEdge(d.i,d.k,d.value,d.coupled,guard);
   else await changeOptions({[d.k]:d.value},true,guard)
 }catch(err){if(edge78===d)showError(err)}
 finally{
   if(edge78===d){
     releasePeakDrag78(d.s);Pointer78.end()
   }
 }
}
window.addEventListener('blur',cancelPeak78);
document.addEventListener('keydown',e=>{if(e.key==='Escape')cancelPeak78()},true);
function cancelScreenDrag78(e){
 if(edge78||!drag||e?.pointerId!=null&&drag.pid!==e.pointerId)return;
 const d=drag;drag=null;
 if(d.kind==='fixed')Pointer78.finishReference(d,false);
 if(graph.hasPointerCapture(d.pid))graph.releasePointerCapture(d.pid);
 cancelChartClicks();Pointer78.leave()
}
graph.addEventListener('lostpointercapture',e=>{
 if(edge78?.pid===e.pointerId)cancelPeak78();else cancelScreenDrag78(e)
});
window.addEventListener('blur',()=>cancelScreenDrag78());
document.addEventListener('keydown',e=>{
 if(e.key!=='Escape'||!drag||edge78)return;
 e.preventDefault();e.stopImmediatePropagation();cancelScreenDrag78()
},true);
graph.onpointerdown=e=>{
 if(e.button||!S||drag)return;
 let a=e.offsetX,h=hit(a,e.offsetY);
 if(edge78)return;
 if(h&&(h.kind==='edge'||h.kind==='window'))return beginPeak78(e,h);
 if(h?.kind==='marker'&&isRef()){
   cancelChartClicks(a);
   const i=typeof Pointer78==='undefined'?-1:Pointer78.locate(a,e.offsetY);
   if(typeof Pointer78!=='undefined')Pointer78.choose(i);
   if(i>=0)h={kind:'fixed',index:i,original:S.marks};
   else h.canAdd=acceptsPoint(S,rect.inv(a));
   if(typeof Pointer78!=='undefined')Pointer78.track(a,e.offsetY)
 }
 if(h){drag={...h,s:S,view:S.v,pid:e.pointerId,a,b:a,y0:e.offsetY,y1:e.offsetY,ctrl:e.ctrlKey||e.metaKey,shift:e.shiftKey};graph.setPointerCapture(e.pointerId)}
};
function panDelta78(d){
 return [rect.inv(d.a)-rect.inv(d.b),rect.mapY(d.y0)-rect.mapY(d.y1)]
}
function trackPan78(d,e){
 if(!rect||S!==d.s||S.v!==d.view){cancelScreenDrag78(e);return false}
 d.b=Math.min(rect.R,Math.max(rect.L,e.offsetX));
 d.y1=Math.min(rect.B,Math.max(d.labelHit?rect.T-13:rect.T,e.offsetY));
 if(d.kind==='fixed'){
   if(Math.abs(d.b-d.a)>=1)d.moved=true;
   return true
 }
 if(!d.moved&&(Math.abs(d.b-d.a)>=4||Math.abs(d.y1-d.y0)>=4)){
   if((d.kind==='pan'||d.kind==='marker')&&!d.s.pan78){
     cancelScreenDrag78(e);return false
   }
   d.moved=true;cancelChartClicks();
   if(d.kind==='marker')d.kind='pan'
 }
 return true
}
graph.onpointermove=e=>{
 if(!S||!rect)return;
 if(edge78){
   if(edge78.phase==='move'&&e.pointerId===edge78.pid)movePeak78(e,edge78);
   Pointer78.track(e.offsetX,e.offsetY);return
 }
 if(drag&&(drag.pid!==e.pointerId||!trackPan78(drag,e)))return;
 if(typeof Pointer78!=='undefined')Pointer78.track(e.offsetX,e.offsetY)
};
graph.onpointerleave=()=>{if(!edge78||edge78.phase!=='move')Pointer78.leave()};
graph.onpointercancel=e=>{
 if(edge78){if(e.pointerId===edge78.pid)cancelPeak78();return}
 cancelScreenDrag78(e)
};
graph.onpointerup=e=>{
 if(!drag||!S)return;
 if(edge78){
   const d=edge78;
   if(d.pid!==e.pointerId)return;
   const task=finishPeak78(e,d);
   d.s.pendingPeak78=task;
   return task.finally(()=>{if(d.s.pendingPeak78===task)delete d.s.pendingPeak78})
 }
 if(drag.pid!==e.pointerId||!trackPan78(drag,e))return;
 const d=drag;drag=null;
 let {kind,a,b,ctrl,y0,y1,canAdd,moved,force}=d;
 Pointer78.end();
 if(kind==='fixed')return Pointer78.finishReference(d,true);
 const initial=rect.inv(a),val=rect.inv(b);
 if(kind==='marker'){
   if(!isRef())return mark(val);
   if(canAdd){if(S.marks.length)mark(initial);else queueChartClick(S,a,()=>mark(initial))}
   return
 }
 if(kind==='pan'){
   if(moved)return pan(...panDelta78(d));
   if(!force&&!S.comparing&&S.out)selectPeak(peakUnderPointer(S,val,y1),ctrl,d.shift);
   return
 }
 if(kind==='add'&&Math.abs(a-b)>=4&&Math.abs(y0-y1)>=4){
   const s=S,job=addPeak(d);
   s.pendingPeak78=job;
   return job.catch(showError).finally(()=>{if(s.pendingPeak78===job)delete s.pendingPeak78})
 }
};
graph.ondblclick=e=>{cancelChartClicks();if(S&&!edge78&&(!e||!['edge','window'].includes(hit(e.offsetX,e.offsetY)?.kind)))back()};
graph.addEventListener('wheel',e=>{
 if(!S||!rect||!e.deltaY||e.offsetX<rect.L||e.offsetX>rect.R||e.offsetY<rect.T||e.offsetY>rect.B)return;
 e.preventDefault();
 if(drag||edge78)return;
 cancelChartClicks();
 if(e.deltaY>0){if(S.zoom.length)back();return}
 if(S.zoom.length>=ChartRules.maxDepth)return;
 const anchor={x:rect.inv(e.offsetX),y:rect.mapY(e.offsetY)};
 const next=ChartRules.wheelAt(S.v,anchor,S.zoom.length?S.zoomLevel||0:0);
 if(next)zoom(next,true)
},{passive:false});

;
'use strict';
function sameCurveAxis78(c,v,key='x'){
 const unit=q=>String(q?.[key==='t'?'tunit':'xunit']??'').trim().toLowerCase();
 return !!(c?.[key]?.length&&v?.[key]?.length&&c.chrom===v.chrom&&
    (key==='t'||key==='x'&&!c.timeOnly&&!v.timeOnly)&&unit(c)&&unit(c)===unit(v))
}
function eventIndex78(d,c,role,key='x'){
 const match=v=>v.role===role&&v.chrom===c.chrom;
 if(d.format!=='csv')return d.curves.findIndex(v=>match(v)&&
   (role==='injection'||v[key]?.length&&(key==='t'||!v.timeOnly)));
 let found=-1;
 for(let i=0;i<d.curves.length;i++){
   const v=d.curves[i];
   if(match(v)&&v.kind==='event'&&sameCurveAxis78(c,v,key)){
     if(found>=0)return -1;
     found=i
   }
 }
 return found
}
function injections(d,c,key){
 const q=d.curves[eventIndex78(d,c,'injection',key)];
 const vals=q?.[key==='t'?'injectionTimes':'injectionVolumes']??q?.[key]??[];
 const a=d.autoBaseline78;
 return key==='x'&&vals.length&&a&&c===d.curves[a.source]?[a.zero,...vals.slice(1)]:vals
}
function initialZero78(s){
 const positions=injections(s.d,primary(s),s.o.key);
 s.inj=0;s.zeroPhase=null;s.zeroDisabled=!Number.isFinite(positions[0]);
 s.offset=s.zeroDisabled?0:positions[0]
}
function resultFlags(d){
 const raw=d.resultPurpose??d.purpose;
 if(Number.isInteger(Number(raw)))return Number(raw);
 const names=String(raw).split(/[\s,|]+/);
 return (names.includes('Hetp')?2:0)|(names.includes('HetpShowCondInResult')?128:0)|(names.includes('HetpShowUvInResult')?64:0)
}
function initialChannel(d){
 const flags=resultFlags(d);
 if(flags&128){
  return d.curves.findIndex(c=>c.role==='conductivity'&&c.kind==='signal')
 }
 return d.uvIndex
}
function shouldIntegrate(d,n){
 if(n<0||n!==initialChannel(d))return false;
 if(d.format!=='unicorn-result')return true;
 const ch=d.chromatograms?.find(q=>q.name===d.curves[n].chrom);
 return !(ch?.integrations?.length||d.peakTables?.some(t=>t.chrom===d.curves[n].chrom))&&
        (d.resultState==null||['3','Normal'].includes(String(d.resultState)))&&d.curves[n].number>0
}
function preparativeFractions78(fr,key){
 return !!(fr?.[key]?.length>=2&&fr.y.some(v=>!/waste/i.test(v)))
}
function initialVisibility78(d,o){
 const f=o.fraction;
 const visible=f>=0&&d.curves[f]?.[o.key]?.length&&d.curves[f].y.some(v=>v!=null&&String(v).trim()&&!/waste/i.test(v));
 return d.curves.map((_,j)=>j===o.channel||(visible&&j===f))
}
function defaults(d,n,key='x'){
 const c=d.curves[n];
 if(c.timeOnly)key='t';
 const x=c[key];
 if(!x?.length)throw Error('所选信号没有这个横轴。');
 const f=eventIndex78(d,c,'fraction',key),fr=d.curves[f],inj=injections(d,c,key)[0];
 const chrom=d.chromatograms?.find(q=>q.name===c.chrom);
 const hetp=!!(resultFlags(d)&2);
 const acceptable=preparativeFractions78(fr,key);
 const runType=hetp?'AnalyticalHETP':acceptable?'Preparative':'Analytical';
 let start=inj??x[0],end=x.at(-1),reason='source',defaultError=null;
 const last=fr?.y.findLastIndex((v,i)=>!/waste/i.test(v)&&!/waste/i.test(fr.events?.[i]?.EventText2||''))??-1;
 if(last>=0){
   if(last<fr.y.length-1){end=fr[key][last+1];reason='fraction'}
 }else if(Number.isFinite(chrom?.elutionEnd?.[key])){
   end=chrom.elutionEnd[key];reason='Elution'
 }
 let base=key==='x'&&n===d.uvIndex?d.baselineIndex:-1;
 if(d.format==='csv'){
   base=c.baselineIndex??base;
   const b=d.curves[base];
   if(b?.kind!=='signal'||b.role!=='baseline'||!sameCurveAxis78(c,b,key)||
      b.unit.toLowerCase()!==c.unit.toLowerCase())base=-1
 }
 if(d.grid&&base>=0&&n===d.uvIndex&&base===d.baselineIndex){start=d.grid.start;end=d.grid.end;reason='CSV BASEM'}
 if(['unicorn-result','peds-result'].includes(d.format)){
   const dx=(x.at(-1)-x[0])/(x.length-1);
   const index=v=>Math.max(0,Math.min(x.length-1,Math.round((v-x[0])/dx)));
   if(!Number.isFinite(dx)||dx<1e-9||x.length<20)defaultError='原生曲线等距点不足或采样间距过小。';
   else if(index(end)-index(start)+1<20){
     if(x.length<22)defaultError='默认积分窗口和可回退区间均不足 20 点。';
     else{start=x[0]+dx;end=x.at(-1)-dx;reason='inner'}
   }else{
     start=x[0]+index(start)*dx;end=x[0]+index(end)*dx
   }
 }else if(end<=start){start=x[0];end=x.at(-1)}
 const auto=d.autoBaseline78;
 if(auto&&key==='x'&&n===auto.source&&base===auto.index){
   const bx=d.curves[base].x;start=bx[0];end=bx.at(-1);reason='Calculated BASEM'
 }
 return {key,channel:n,mode:reason==='Calculated BASEM'?'provided':'morph',width:10,top:2,snap:false,runType,
         fraction:f,base,path_mm:null,extinction:null,ranges:null,negative:true,start,end,defaultEndSource:reason,defaultError}
}
if(typeof module!=='undefined')module.exports={defaults,initialVisibility78,injections,resultFlags,initialChannel,shouldIntegrate,sameCurveAxis78,eventIndex78}

;
'use strict';
let S=null,docs=[],tab='Home',busy=0;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const one=(q,html)=>{$(q).innerHTML=html};
function statusText(t,bad=false){$('#msg').textContent=t;$('#msg').className=bad?'bad':''}
function showError(e){statusText(e.message||String(e),true)}

async function unpack78(response,start){
 const buffer=await response.arrayBuffer();
 const [obj,layout]=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,0,start)));
 const column=([offset,size])=>new Float64Array(buffer,start+8*offset,size);
 function list(desc){
   const source=column(desc),values=new Array(source.length);
   for(let i=0;i<source.length;i++)values[i]=source[i];
   return values
 }
 for(const [index,x,y,t] of layout){
   if(index<0)obj.baseline={x:column(x),y:column(y),columns78:true};
   else if(obj.series)obj.series[index].y=column(y);
   else{
     const c=obj.curves[index];
     c.x=list(x);c.y=list(y);
     if(t!==undefined)c.t=t?list(t):null
   }
 }
 return obj
}
async function request(op,body={},file='',signal=undefined){
 const r=await fetch(op,{method:'POST',signal,headers:{'X-Peak-Columns':'1','X-Peak-Native':'1',...(file?{'X-File':encodeURIComponent(file)}:{'Content-Type':'application/json'})},body:file?body:JSON.stringify(body)});
 const start=+r.headers.get('X-Peak-Columns');
 if(start&&r.ok)return unpack78(r,start);
 const j=await r.json();if(!r.ok)throw Error(j.error||r.status);return j
}
function modal(title,html,wide=false){
 let d=$('#dialog');d.className=wide?'wide':'';$('#dialogTop h2').textContent=title;one('article',html);if(!d.open)d.showModal();d.scrollTop=0
}
function lock(on,msg='正在计算…'){
 busy+=on?1:-1;$('#busy').textContent=msg;$('#busy').hidden=busy===0
}
const roles={uv:0,conductivity:1,concentration:2,baseline:0};
function build(d,raw){
 let n=typeof ChromTabs78!=='undefined'?ChromTabs78.initial(d):initialChannel(d);if(n<0)n=d.curves.findIndex(c=>c.kind==='signal'&&c.x.length>1);
 if(n<0)throw Error('没有可显示的信号');
 const key=typeof ChromTabs78!=='undefined'&&ChromTabs78.names(d).length>1?ChromTabs78.target({d},d.curves[n].chrom).key:'x';
 const o=defaults(d,n,key==='t'&&d.curves[n].t?.length?'t':'x'),sample=d.format==='demo';
 const uv=d.curves[n]?.role==='uv'?n:d.curves.findIndex(c=>c.role==='uv');
 let s={d,raw,o,unit:o.key==='t'?d.curves[n].tunit:d.curves[n].xunit,analytical:o.runType!=='Preparative',show:initialVisibility78(d,o),more:false,
   colors:d.curves.map((c,i)=>/^#[\da-f]{6}$/i.test(c.color)?c.color:palette[c.role==='uv'?(i===uv?0:3):(roles[c.role]??(i+3)%7)]),
   dragSnap78:true,pan78:false,fill:sample,line:sample,mask:false,legend:false,probe:false,tool:'pan',offset:0,shift:0,compare:false,
   pad:[1.6,3.5],channels:{},zoom:[],undo:[],marks:[],sel:[],base:null,out:null,source:'none',ti:-1,
   table:0,details:false,dirty:false,dimension:'1128x559'};
 initialZero78(s);resetView(s);
 return s
}
function pointsVisible(s){
 return s.tool==='marker'&&s.marks.length>0&&(s.comparing?s.layouts?.length>0:s.show.some((v,i)=>v&&s.d.curves[i].kind==='signal'))
}
function markBefore(s){
 if(!s.undo||!isRef())return;
 if(s.comparing)return Curve78.noteView(s,{marks:s.marks.slice(),stashedPoints:s.stashedPoints});
 s.undo.push({pointOnly:true,marks:s.marks.slice(),stashedPoints:s.stashedPoints});
 if(s.undo.length>100)s.undo.shift()
}
const PeakWindow78=(()=>{
 function source(s){
   const peaks=s.out.peaks,scope=s.out.peakSet78;
   if(!scope)return {all:peaks,ec:s.ec||{},removed:[]};
   const ec={...scope.ec};
   for(const [i,j] of scope.ids.entries()){
     if(Object.hasOwn(s.ec||{},i))ec[j]=s.ec[i];
     else delete ec[j]
   }
   return {...scope,ec}
 }
 function state(s){
   const scope=s.out?.peakSet78;
   if(!scope)return {};
   const {all,ec,removed,range}=source(s);
   return {peakWindow78:{range,removed},ec,ecZero78:Object.keys(ec).filter(i=>ec[i]===0&&all[i]?.extinction===0)}
 }
 function apply(s,range,removed){
   if(s.comparing||!s.out?.peaks)return false;
   const current=s.out.peakSet78;
   if(!current&&!s.out.peaks.length)return false;
   const from=source(s),{all,ec}=from,omit=new Set(removed??from.removed);
   const ids=[],f=Math.fround;
   for(let i=0;i<all.length;i++){
     if(omit.has(i))continue;
     const x=all[i].apex;
     if(range&&finite(x)&&(f(x)<f(range[0])||f(x)>f(range[1])))continue;
     ids.push(i)
   }
   if(!current&&ids.length===all.length)return false;
   const out={...s.out};
   if(ids.length===all.length){
     out.peaks=all;delete out.peakSet78;s.ec=ec
   }else{
     out.peaks=ids.map(j=>all[j]);
     out.peakSet78={all,ec,ids,removed:[...omit],range};
     s.ec={};
     ids.forEach((j,i)=>{if(Object.hasOwn(ec,j))s.ec[i]=ec[j]})
   }
   s.out=out;s.sel=[];delete s.peakAnchor78;
   return true
 }
 function restore(s,a){
   if(!a||!s.out)return;
   const {range,removed}=a;
   if(range!=null&&(!Array.isArray(range)||range.length!==2||!range.every(finite)||range[0]>=range[1]))return;
   if(!Array.isArray(removed)||!removed.every(i=>Number.isInteger(i)&&i>=0&&i<s.out.peaks.length))return;
   apply(s,range,removed)
 }
 function exclude(s,indices){
   const {ids,range,removed}=s.out.peakSet78||{removed:[]};
   const before=snapshot(s);
   apply(s,range??null,[...removed,...indices.map(i=>ids?.[i]??i)]);
   remember(s,before);refresh()
 }
 function forEdit(s){
   const {all,ec}=source(s),out={...s.out,peaks:all};
   delete out.peakSet78;
   return {...s,out,ec}
 }
 return {apply,state,restore,exclude,forEdit}
})();
function uiState(s){
 const props='o unit inj dragSnap78 pan78 axis78 table78 column78 normalized78 chromTabs78 channels marks stashedPoints markBooks markerEnabled show colors fill line mask legend legendVariables78 probe offset shift pad v zoom zoomLevel source ti paneRight78 paneBottom78 axisSplit78 table details dimension compare ec pathMM paths amountEc78 amountPath78 extra curveName resultName phases setMarks legpos right styles hiddenIntegration78 peakOff isDefault analytical imageFit zeroPhase zeroDisabled more expanded presentation78 showFractions78'.split(' ');
 return {...Object.fromEntries(props.map(k=>[k,s[k]])),markerEnabled:s.tool==='marker',
   ecZero78:Object.keys(s.ec||{}).filter(i=>s.ec[i]===0&&s.out?.peaks[i]?.extinction===0),...PeakWindow78.state(s)}
}
const sources={none:'尚未计算',original:'原存峰表',replay:'按原峰界复算',auto:'自动候选',manual:'手动峰界',redetect:'按存档设置重新检峰'};
function resultTitle78(value){
 const stem=String(value??'').trim().replace(/\.(csv|res|zip|tsv|txt|result)$/i,'');
 return stem;
}
function viewState78(s){
 return {...uiState(s),xy78:Figure78.snapshot(s),alias78:s.d.alias78||undefined}
}
function validAlias78(value){
 return typeof value==='string'&&value.length<=120&&value.trim()&&!/[<>:"/\\|?*\u0000-\u001f\u007f]|[. ]$/.test(value)
}
function setAlias78(s,value){
 if(!validAlias78(value))return;
 {const data=s.d;
   data.alias78=value;data.name=value;data.resultName=value
 }
}
async function restoreView78(s,state){
 await restore(s,state);
 finishSavedFits78(s);
 setAlias78(s,s.d.alias78||state.alias78);
 Figure78.restore(s,state.xy78)
}
function viewNotice78(text,bad=false,ms=1800){
 const t=Locale78.text(text);
 if($('#figure78').open){
   const note=$('#figLabelNote78');
   note.textContent=t;note.hidden=false;note.dataset.warning='true';
   clearTimeout(note.noticeTimer78);
   if(!bad)note.noticeTimer78=setTimeout(()=>{if(note.textContent===t)note.hidden=true},1800);
   return
 }
 const toast=$('#toast');
 clearTimeout(timeout78);toast.textContent=t;
 toast.classList.toggle('saved78',!bad);
 timeout78=setTimeout(()=>{toast.textContent='';toast.classList.remove('saved78')},bad?5500:ms)
}
const PlotTitle78=(()=>{
 const pen=$('#editTitle78'),input=$('#renameResult78');
 let edit=null;
 const label=q=>q.d.alias78||resultTitle78(q.d.resultName||q.d.name||q.d.filename);
 function position(s,x,y,width){
   if(edit&&edit.s!==s)end();
   pen.hidden=!!edit||!width;
   if(!width)return;
   const left=Math.ceil(x+width)+3;
   if(pen.offset78!==left||pen.y78!==y){
     pen.style.left=left+'px';pen.style.top=y-11+'px';
     pen.offset78=left;pen.y78=y
   }
   const pos=(x-4)+'px',top=(y-13)+'px';
   if(input.style.left!==pos)input.style.left=pos;
   if(input.style.top!==top)input.style.top=top
 }
 function end(){
   edit=null;
   input.blur();input.hidden=true;input.removeAttribute('aria-invalid');
   pen.hidden=!S||!!S.comparing||browsing
 }
 function start(s){
   if(!s||edit||s.titleTask78||browsing||busy||drag||edge78||document.querySelector('dialog[open]'))return;
   const q=s.comparing?docs.find(d=>d.d.id===Curve78.currentId(s))||s.originDoc:s;
   if(!q)return;
   const name=label(q);
   edit={s,q,name};pen.hidden=true;
   input.value=name;input.hidden=false;
   if(s.comparing){input.style.left='10px';input.style.top='9px'}
   input.focus({preventScroll:true});input.select()
 }
 async function commit(s,q,name){
   if(q.saving78)await q.saving78;
   const before=CsvCatalog78.signature(q),clean=!q.dirty&&q.initialLayout78===before;
   const saved=q.libraryId?await request('viewSave78',{id:q.libraryId,doc:q.d.id,name}):{alias78:name};
   const alias=saved.alias78||name;
   const same=clean&&!q.dirty&&before===CsvCatalog78.signature(q);
   setAlias78(q,alias);
   if(s.comparing&&s===S){
     if(s.originDoc===q)setAlias78(s,alias);
     for(const m of selectedDocs())if(m.d.id===q.d.id)setAlias78(m,alias)
   }
   if(q.libraryId&&same)q.initialLayout78=CsvCatalog78.signature(q);
   if(!q.libraryId)q.dirty=true;
   if(q.libraryId||q.importId78!=null)Import78.rename(q.libraryId??q.importId78,alias);
   if(S===s&&!browsing)redraw(s);
   return true
 }
 function redraw(s){
   if(s.comparing){channelList();if(s.tile)compareTiles()}
   draw()
 }
 function submit(){
   if(!edit)return;
   const {s,q,name:original}=edit,name=input.value.trim();
   if(!validAlias78(name)){
     input.setAttribute('aria-invalid','true');
     viewNotice78('Enter a valid result name.',true);
     if(document.activeElement!==input)end();
     return
   }
   end();
   if(S!==s||name===original)return;
   s.titleTask78=commit(s,q,name).catch(err=>{
     viewNotice78(String(err.message||err),true);return false
   }).finally(()=>{delete s.titleTask78})
 }
 pen.onclick=()=>start(S);
 input.oninput=()=>input.removeAttribute('aria-invalid');
 input.onblur=submit;
 input.oncontextmenu=e=>e.stopPropagation();
 document.addEventListener('pointerdown',e=>{
   if(edit&&e.target!==input)input.blur()
 },true);
 window.addEventListener('keydown',e=>{
   if(!edit||e.target!==input)return;
   if(e.isComposing){e.stopImmediatePropagation();return}
   const invalidSave=(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&!validAlias78(input.value.trim());
   if(e.key==='Enter'||e.key==='Escape'||invalidSave){
     e.preventDefault();e.stopImmediatePropagation();
     if(e.key==='Escape')end();else submit()
   }
 },true);
 return {position,start,label}
})();
function renameResult78(s){PlotTitle78.start(s)}
function viewKeys78(e){
 if(!S||browsing||e.isComposing||e.defaultPrevented||e.altKey)return;
 const remove=e.key==='Delete'||e.key==='Backspace'||e.key==='Del'||e.code==='Delete'||e.code==='Backspace'||
   ((!e.key||e.key==='Unidentified')&&(e.keyCode===8||e.keyCode===46));
 if(e.shiftKey&&!remove)return;
 if((e.ctrlKey||e.metaKey)&&!remove){
   if(e.key.toLowerCase()==='a'&&isRef()&&!busy&&!drag&&!edge78&&!S.comparing&&!S.peakOff&&!pointsVisible(S)&&
      S.out?.peaks?.length&&!Flow78.visible()&&!document.querySelector('dialog[open]')&&
      !e.target.closest?.('input,textarea,select,[contenteditable]')&&$('#rows .peaks78')){
     e.preventDefault();e.stopImmediatePropagation();
     S.peakAnchor78=0;showPeakSelection78(S.out.peaks.map((_,i)=>i));return
   }
   if(e.key.toLowerCase()!=='s')return;
   e.preventDefault();e.stopImmediatePropagation();
   if(e.repeat||drag||edge78||document.querySelector('dialog[open]:not(#figure78)'))return;
   if(e.target.closest?.('input,textarea,select,[contenteditable]'))e.target.blur();
   if($('#figure78').open&&!Figure78.flush())return;
   action('save').catch(err=>viewNotice78(String(err.message||err),true));return
 }
 if(!remove&&e.key!=='F2'||document.querySelector('dialog[open]')||e.target.closest?.('input,textarea,select,[contenteditable]'))return;
 if(!isRef()||busy||drag||edge78||Flow78.visible()||ResultBrowser78.pending||Workspace78.pending)return;
 if(remove&&(S.comparing||pointsVisible(S)||S.peakOff||S.pendingPeak78||S.filterJob78||!PeakTable78.menu(S).exclude))return;
 e.preventDefault();e.stopImmediatePropagation();
 if(!e.repeat)action(remove?'exclude':'renameResult78').catch(showError)
}
window.addEventListener('keydown',viewKeys78,true);
function snapshot(s){return structuredClone(uiState(s))}
function remember(s,old){s.undo.push(old);if(s.undo.length>100)s.undo.shift();s.dirty=true}
function checkText(ch){
 const ok=ch.count===ch.returned&&ch.matched===ch.count&&ch.count>0;
 return (ok?'峰界、峰顶、面积和峰高匹配':'峰界、峰顶、面积或峰高未匹配')+' · 匹配 '+ch.matched+' / 原表 '+ch.count+' / 复算 '+ch.returned+
  (ch.special?.recorded?' · 特殊指标同位可比 '+ch.special.count+' / '+ch.special.recorded+' 项':'')+
  (ch.special?.ambiguousRows?.length?' · 同位重复 '+ch.special.ambiguousRows.length+' 行，身份未确认':'')
}
function applyOutput(s,out,source,offset=0,priorBase=null){
 if(offset){
   for(let p of out.peaks)for(let k of ['left','right','apex','asymLeft','asymRight'])if(finite(p[k]))p[k]+=offset;
   if(out.baseline?.columns78){
     const xs=out.baseline.x;for(let i=0;i<xs.length;i++)xs[i]+=offset
   }else for(let pt of out.baseline)pt[0]+=offset;
   for(let p of out.peaks)if(p.contour)p.contour.x=p.contour.x.map(x=>x+offset)
 }
 s.base=priorBase||(out.baseline?.columns78
   ?{x:out.baseline.x,y:out.baseline.y,pointGrid78:out.pointGrid78}
   :{x:out.baseline.map(a=>a[0]),y:out.baseline.map(a=>a[1]),pointGrid78:out.pointGrid78});
 delete out.baseline;delete out.pointGrid78;
 s.out=out;s.source=source;s.sel=[];s.ec={};
 if(s===S){
   const ch=out.meta.check,err=out.meta.baselineError;
   statusText(ch?checkText(ch):
    (source==='manual'?'手动区间已复算':source==='original'?'原存峰表':(s.fill?'自动识别 '+out.peaks.length+' 个峰':'峰区已隐藏'))+
      (err?'    基线最大差 '+err.maxAbs.toExponential(2)+' mAU':''),ch&&(!ch.count||ch.returned!==ch.count||ch.count!==ch.matched))
 }
}
const missingBaselineMessage78='原峰表缺少对应基线，保留原存数值供查看。可在 Home 中选择 Reset to Default 单独重新计算。';
function editedRows78(s,o){
 const e=o.edit;
 if(!e||!s.out||e.kind==='find')return o.editedRows78??null;
 const before=s.out.peaks;
 const ecUsable=s.out.meta?.opticalUnitCompatible?.extinction!==false;
 const rows=before.map((p,i)=>[p.name??'',ecUsable?(s.ec?.[i]??(p.autoEc78?null:p.extinction)??null):null]);
 const i=e.index;
 if(!rows[i])return null;
 if(e.kind==='exclude')for(const j of e.indices??[i])rows.splice(j,1);
 if(e.kind==='split')rows.splice(i,0,['',rows[i][1]]);
 if(e.kind==='join'&&rows[i+1]){
   const keep=before[i].height<before[i+1].height?i+1:i;
   rows.splice(i,2,[rows[keep][0],0])
 }
 return rows.some(([n,v])=>n||v!=null)?rows:null
}
async function compute(s,o,source='auto',dragSnap=false,restoring=false){
 o.snap=false;
 let replay=source==='replay'||source==='redetect';
 if(!replay&&o.mode==='zero'&&o.ranges==null){o.mode='morph';o.width=10}
 if(o.mode==='missing'||s.out?.meta?.missingBaseline78&&(replay||o.nativeTable!=null))
   throw Error(missingBaselineMessage78);
 const foreground=!s.exportOnly78;
 if(foreground)lock(true,replay?'正按归档峰界复算…':'正在计算…');
 try{
   if(o.defaultError&&!replay&&!o.ranges)throw Error(o.defaultError);
   const previous=s.base,previousId=(!replay&&previous&&s.out?.meta?.baseId)||'';
   const properties=editedRows78(s,o);
   if(source==='redetect'||(!replay&&o.ranges==null)){
     o.autoSnap78=restoring?o.autoSnap78===true:snapDrag78({...s,o})
   }else delete o.autoSnap78;
   const firstFraction78=(source==='redetect'||o.ranges==null)&&typeof Axis78!=='undefined'?Axis78.firstFraction({...s,o}):null;
   const r=await request('calc',{id:s.d.id,...o,firstFraction78,dragSnap78:dragSnap,editedRows78:properties,editPath78:typeof coefficientPath78==='function'?coefficientPath78(s):(s.pathMM??o.path_mm),baseId:previousId,replay:source==='replay'?s.ti:null,redetect:source==='redetect'?s.ti:null},'',s.firstCalc78?.signal);
   const same=!r.baseline&&previousId&&r.meta.baseId===previousId;
   if(!r.baseline&&!same)throw Error('基线未返回，请重新计算。');
   if(o.edit){
     o.ranges=r.peaks.map(p=>[p.left,p.right,p.area>=0]);delete o.edit;
     if(properties?.some(([name])=>name))o.editedRows78=properties.map(([name])=>[name,null]);
     else delete o.editedRows78
   }
   if(replay){o.skim=r.meta.skim>0?r.meta.skim:null;o.ranges=null}
   o.segments=o.ranges?r.peaks.map(skimSegment):null;
   if(o.segments&&r.meta.skimState78)o.skimState78=r.meta.skimState78;else delete o.skimState78;
   if(source==='redetect'){
     o.mode='morph';
     if(finite(r.meta.baselineParameters?.width))o.width=r.meta.baselineParameters.width
   }
   s.o=o;applyOutput(s,r,replay?source:o.ranges?'manual':'auto',replay?s.d.peakTables[s.ti].offset:0,same?previous:null);
   if(properties)properties.forEach(([,v],i)=>{if(v!=null)s.ec[i]=v});
   if(typeof defaultAmounts78==='function')defaultAmounts78(s);
   if(typeof Column78!=='undefined'&&Column78.recalculate)await Column78.recalculate(s);
 }finally{if(foreground)lock(false)}
}
function original(s,i,reset=true){
 let d=s.d,t=d.peakTables[i];
 if(!t||t.curveIndex<0||!finite(t.offset))throw Error('原表缺少曲线或零点信息，无法确定峰界位置。');
 let n=t.curveIndex,key=t.axis==='Time'?'t':'x',c=d.curves[n];
 if(!c[key]?.length)throw Error('原表计算轴不存在。');
 let off=t.offset,b=d.curves[t.baselineIndex],o=defaults(d,n,key);
 if(!t.legacy||b){o.mode=b?'provided':'zero';o.base=t.baselineIndex}
 if(!t.legacy)o.nativeTable=i;
 else if(typeof t.fields.AcceptNegativePeaks==='boolean')o.negative=t.fields.AcceptNegativePeaks;
 if(finite(t.fields.AssymetryLevel)&&t.fields.AssymetryLevel>=0&&t.fields.AssymetryLevel<=100)o.asymmetryLevel=t.fields.AssymetryLevel;
 if(['Algorithm1','Algorithm2','Algorithm3'].includes(t.fields.ResolutionAlgorithm))o.resolutionAlgorithm=t.fields.ResolutionAlgorithm;
 o.defaultError=null;s.axis78=null;s.hiddenIntegration78=null;s.peakOff=false;s.table78=null;s.column78=null;
 if(b?.[key]){o.start=b[key][0];o.end=b[key].at(-1)}
 let choices=d.chromatograms?.find(q=>q.name===c.chrom)?.integrations?.filter(a=>a.SourceCurveNumber===c.number&&
    (!b||a.BaselineCurveNumber===b.number)&&(!a.BaseUnit||a.BaseUnit===t.axis)&&
    (!a.PeakTableNumber||!t.fields.CurveNumber||a.PeakTableNumber===t.fields.CurveNumber));
 let settings=choices?.length===1?choices[0]:null;
 const missing=!t.legacy&&!b?.[key]?.length&&(t.baselineIndex>=0||Object.hasOwn(t.fields,'BaseLine')||
   t.peaks.some(p=>Object.hasOwn(p,'MaxBaseLineHeight'))||settings?.Baseline?.Algorithm==='Morphologic');
 o.runType=settings?.RunType??o.runType;s.analytical=['Analytical','AnalyticalHETP'].includes(o.runType);
 s.isDefault=false;o.top=t.fields.MaxNumberOfPeaks??o.top;
 if(settings){
    o.width=settings.Baseline?.WidestPeakMultiplier||10;o.top=settings.Filter?.Largest??o.top;
    if(settings.Baseline?.Algorithm==='Zero')o.mode='zero';
    if(finite(settings.WindowStart)&&finite(settings.WindowEnd)&&settings.WindowStart<settings.WindowEnd){
      o.start=settings.WindowStart+off;o.end=settings.WindowEnd+off
    }
    o.negative=settings.Baseline?.AcceptNegativePeaks??o.negative;
    s.isDefault=settings.Default;
 }
 const monitor=typeof UVScope78==='undefined'?null:UVScope78.path(s,n);
 s.pathMM=typeof UVScope78!=='undefined'&&UVScope78.overridden(s,n)?monitor:
   monitor??(typeof storedUvPath78==='function'?storedUvPath78(d,t):(settings?.UVPathLength>0?settings.UVPathLength*10:null));
 s.inj=Math.max(0,(t.fields.ZeroAdjustedToInjectionNumber||1)-1);
 s.o=o;s.ti=i;s.offset=off;s.zeroPhase=null;s.zeroDisabled=false;
 if(t.fields.SkimRatio>=1)o.skim=t.fields.SkimRatio;
 s.unit=key==='t'?c.tunit:c.xunit;
 s.show=d.curves.map((v,j)=>j===n||j===o.fraction);
 let vals={left:'StartPeakRetention',right:'EndPeakRetention',apex:'MaxPeakRetention',height:'Height',area:'Area',percent:'PercentOfTotalPeakArea',percentTotal:'PercentOfTotalArea',width:'Width',width50:'WidthAtHalfHeight',sigma:'Sigma',asymmetry:'Assymetry',resolution:'Resolution',baseApex:'MaxBaseLineHeight',baseLeft:'StartBaseLineHeight',baseRight:'EndBaseLineHeight',fracLeft:'StartPeakVial',fracRight:'EndPeakVial',amount:'Amount',concentration:'Concentration'};
 Object.assign(vals,{name:'Name',smallH:'SmallH',condLeft:'StartConductivityHeight',condApex:'MaxConductivityHeight',condRight:'EndConductivityHeight',conductivity:'AverageConductivity',plateHeight:'PlateHeight',platesPerMeter:'PlatesPerMeter',capacityFactor:'CapacityFactor',kav:'Kav',extinction:'ExtinctionCoefficient'});
 Object.assign(vals,{leftType:'StartPeakLimitType',rightType:'EndPeakLimitType',skimK:'SkimLineK',skimM:'SkimLineM',fracApex:'MaxPeakVial',asymLeft:'AssymetryPeakStart',asymRight:'AssymetryPeakEnd'});
 Object.assign(vals,t.opticalFields||{});
 let peaks=t.peaks.map((p,j)=>({...Object.fromEntries(Object.entries(vals).map(([k,f])=>{
   const v=p[f];return [k,typeof v==='number'&&v<=-3.4028234e38?null:v??null]
 })),...structuredClone(t.geometry?.[j]||{})}));
 const meta={units:t.units,version:d.version,offset:off,fields:t.fields,
             opticalUnits:t.opticalUnits,opticalUnitCompatible:t.opticalUnitCompatible};
 if(missing){
   meta.missingBaseline78=true;o.mode='missing';o.base=-1;s.isDefault=false;
   s.fill=s.line=s.mask=false
 }
 const baseline=missing?[]:b?.[key]?b[key].map((v,j)=>[v-off,b.y[j]]):t.legacy?[]:[[o.start-off,0],[o.end-off,0]];
 applyOutput(s,{peaks,baseline,meta,pointGrid78:t.pointGrid78},'original',off);
 if(typeof defaultAmounts78==='function')defaultAmounts78(s);
 if(reset){s.fill=s.line=!missing&&(!t.legacy||!!b);resetView(s)}
 statusText(missing?missingBaselineMessage78:'原存峰表 · 尚未重新计算',missing)
}
function storedView(s){
 const c=primary(s),info=s.d.chromatograms?.find(q=>q.name===c.chrom),ui=info?.ui;
 if(!ui||!info?.selectedNumbers?.includes(String(c.number)))return false;
 const scales=ui.ScaleSettings,axis=s.o.key==='t'?'Time':'Volume';
 const get=(a,unit)=>{
   const items=a?.UnitSettings?.UnitSetting;
   const row=(Array.isArray(items)?items:[items]).find(v=>v?.['@Unit']===unit);
   if(!row||String(row['@Auto']).toLowerCase()!=='false')return;
   const lo=Number(row['@Min']),hi=Number(row['@Max']);
   if(finite(lo)&&finite(hi)&&lo<hi)return [lo,hi]
 };
 const x=scales?.XAxis?.SelectedUnit===axis&&get(scales.XAxis,axis),y=get(scales?.YAxis,c.unit);
 if(scales?.XAxis?.IsAdjustToZeroAtInjectionSelected!=null){
   const cfg=scales.XAxis,enabled=String(cfg.IsAdjustToZeroAtInjectionSelected).toLowerCase()==='true';
   const position=injections(s.d,c,s.o.key)[s.inj||0];
   s.zeroDisabled=!enabled||!finite(position);s.offset=s.zeroDisabled?0:position;s.zeroPhase=null
 }
 if(x||y){
   const a=s.axis78??={left:c.unit,xAuto:true,ranges:[]};
   if(x){s.v={...s.v,l:x[0]+s.offset,r:x[1]+s.offset};a.xAuto=false}
   if(y){
     s.v={...s.v,b:y[0],t:y[1]};
     a.ranges=a.ranges.filter(v=>v.unit!==c.unit);
     a.ranges.push({unit:c.unit,b:y[0],t:y[1],auto:false})
   }
 }
 const opts=ui.ViewSettings;
 if(s.o.fraction>=0)s.show[s.o.fraction]=true;
 if(opts?.LastIntegratedCurveId===c.number&&!s.out?.meta?.missingBaseline78)s.fill=s.line=true;
 const pos=ui.CommonSettings?.Legend?.Placement;
 if(['Right','Top','Hidden'].includes(pos)){s.legend=pos!=='Hidden';if(s.legend)s.legpos=pos}
 return !!(x||y)
}
function finishFit78(rows){
 for(const row of rows||[]){
   delete row.beforeFit
 }
}
function finishSavedFits78(s){
 finishFit78(s.axis78?.ranges);
 for(const view of [s.v,...s.zoom])finishFit78(view.scales78)
}
function restoreZoom78(s,state){
 const rows=state.zoom;
 s.zoom=Array.isArray(rows)&&rows.length<=ChartRules.maxDepth&&rows.every(v=>
    v&&[v.l,v.r,v.b,v.t].every(finite)&&v.l<v.r&&v.b<v.t)?
    rows.map(({l,r,b,t,scales78})=>scales78?{l,r,b,t,scales78}:{l,r,b,t}):[];
 const validY=row=>finite(row?.b)&&finite(row.t)&&row.b<row.t;
 for(const v of [...s.zoom,s.v]){
   if(!Array.isArray(v.scales78)||!v.scales78.every(row=>validY(row)&&typeof row.unit==='string'&&
       (!row.beforeFit||validY(row.beforeFit))))delete v.scales78
 }
 s.zoomLevel=Number.isInteger(state.zoomLevel)?Math.max(0,Math.min(state.zoomLevel,s.zoom.length)):0
}
async function restore(s,state){
 if(!state?.o||!state.v||![state.v.l,state.v.r,state.v.b,state.v.t,state.offset,...state.pad].every(finite)||
  !(state.v.l<state.v.r&&state.v.b<state.v.t)||!(state.o.key==='x'||state.o.key==='t')||
  !s.d.curves[state.o.channel]?.[state.o.key]?.length||!Array.isArray(state.colors)||state.colors.some(c=>!/^#[0-9a-f]{6}$/i.test(c))||!Array.isArray(state.show))throw Error('工程设置无效。');
 if(!Object.hasOwn(state,'axis78'))s.axis78=null;
 for(let k of Object.keys(uiState(s)))if(k in state)s[k]=state[k];
 s.pan78=state.pan78===true;
 s.dragSnap78=(typeof state.pan78!=='boolean'&&typeof state.dragEdges78!=='boolean')||state.dragSnap78!==false;
 if(s.o.fraction>=0)s.show[s.o.fraction]=true;
 s.o={...s.o,snap:false};
 delete s.normalized78;
 if(state.source==='original'){
   original(s,state.ti,false);
   for(let k of ['axis78','table78','column78','hiddenIntegration78','peakOff','offset','inj','zeroPhase','zeroDisabled','show','v','fill','line','mask'])if(k in state)s[k]=state[k]
 }
 else if(state.source!=='none')await compute(s,s.o,state.source,false,true);
 else{s.out=null;s.base=null}
 s.ec={};
 if(s.out?.meta?.missingBaseline78)s.fill=s.line=s.mask=false;
 else if(typeof UVScope78!=='undefined'&&UVScope78.overridden(s))await updatePath(s,UVScope78.path(s));
 else s.pathMM=state.pathMM??state.o.path_mm??s.pathMM;
 if(!s.out?.meta?.missingBaseline78)for(let [k,v] of Object.entries(state.ec||{}))if(s.out?.peaks[k]&&(v===''||finite(v)&&v>=0)){
   const restored=v===0&&!state.ecZero78?.includes(k)?'':v;
   await applyCoefficient(s,+k,restored,coefficientPath78(s))
 }
 restoreZoom78(s,state);s.sel=[];
 s.marks=Array.isArray(state.marks)&&state.marks.length<=2&&state.marks.every(finite)?state.marks.slice():[];
 s.tool=state.markerEnabled?'marker':'pan';
 if(!s.out?.meta?.missingBaseline78&&typeof Column78!=='undefined'&&Column78.restore)await Column78.restore(s,state);
 PeakWindow78.restore(s,state.peakWindow78)
}
function decode64(str){
 if(Uint8Array.fromBase64)return Uint8Array.fromBase64(str);
 let s=atob(str),a=new Uint8Array(s.length);
 for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);
 return a
}
function encode64(a){
 if(a.toBase64)return a.toBase64();
 let out='';for(let i=0;i<a.length;i+=32768)out+=String.fromCharCode(...a.subarray(i,i+32768));
 return btoa(out)
}
function projectSource78(bytes){
 if(!bytes)return new Blob(['null']);
 const parts=['"'],block=3*32768;
 for(let i=0;i<bytes.length;i+=block)parts.push(new Blob([encode64(bytes.subarray(i,i+block))]));
 parts.push('"');
 return new Blob(parts)
}
async function openFile(file,example=false){
 let raw=null,name='',state=null;
 if(file){name=file.name;if(!file.libraryId&&!/\.uwork$/i.test(name))raw=new Uint8Array(await file.arrayBuffer());
  if(/\.uwork$/i.test(name)){
   let obj=JSON.parse(file.text?await file.text():new TextDecoder().decode(await file.arrayBuffer()));if(obj.format==='eval78/group1')return Workspace78.loadGroup(obj);
   if(obj.format!=='eval78/1')throw Error('无法读取该工程版本');
   if(!diagnostics78&&!obj.original)throw Error('该工程缺少原始文件。');
   name=obj.filename;raw=obj.original?decode64(obj.original):null;state=obj.state
  }
 }
 lock(true,'正在读取结果…');
 try{
  if(!raw&&!file?.libraryId)throw Error('请先选择文件。');
  const d=file.libraryId?await Import78.read(file):await request('open',raw,name);
  let s;
  try{
    if(example)d.example78=true;
    const layout=d.layout78;delete d.layout78;
    s=build(d,raw);
    if(file.libraryId){
      s.libraryId=file.libraryId;
      if(file.daily78){s.csvEntry78=file.id;s.csvRelative78=file.relative}
      state=layout?.state;
      if(state)try{await restoreView78(s,state)}
      catch(e){
        const {libraryId,csvEntry78,csvRelative78}=s;
        s=Object.assign(build(d,raw),{libraryId,csvEntry78,csvRelative78});state=null;
        s.viewNotice78='Could not restore saved settings. Opened the original view.'
      }
      if(layout?.notice)s.viewNotice78=layout.notice
    }else if(state)await restoreView78(s,state);
    setAlias78(s,d.alias78||file.alias78);
  }catch(e){await request('close',{id:d.id}).catch(()=>{});throw e}
  S=s;docs.push(s);
  if(!state){
   try{
    const i=typeof ChromTabs78!=='undefined'?ChromTabs78.tableFor(d,s.o.channel):d.peakTables?.length?Math.max(0,d.peakTables.findIndex(t=>t.pedsActive)):-1;
    if(i>=0){
      original(s,i);s.fill=false;s.line=false;
      if(d.peakTables[i].legacy){
        s.show=s.show.map((_,j)=>j===s.o.channel);resetView(s);
        statusText('旧 RES 原存峰表 · '+s.out.peaks.length+' 峰 · 未重算')
      }else {statusText((typeof ChromTabs78!=='undefined'?ChromTabs78.display(s):storedView(s))?'原表已载入 · 已恢复存档范围':'原表已载入')}
    }
    else if(typeof ChromTabs78!=='undefined'?ChromTabs78.shouldIntegrate(d,s.o.channel):shouldIntegrate(d,s.o.channel)){
      const first=s.v;
      if(['csv','peds-result','unicorn-result'].includes(d.format)){
        s.fill=s.line=true;s.peakOff=false;
        s.loadingCSV=true;globalThis.document?.body?.setAttribute('data-csv-paint','');refresh()}

      try{await compute(s,s.o);s.isDefault=true}
      catch(error){
        if(!s.out&&s.loadingCSV)s.fill=s.line=false;
        throw error
      }finally{
        delete s.firstCalc78;
        if(s.loadingCSV)globalThis.document?.body?.removeAttribute('data-csv-paint');
        s.loadingCSV=false
      }
      if(first===s.v&&s.tool!=='marker'&&s.show[s.o.channel]){
        resetView(s);

      }
    }
    else statusText('已载入信号，未创建默认峰表。');
    if(i<0&&typeof ChromTabs78!=='undefined'&&ChromTabs78.names(d).length>1)ChromTabs78.display(s)
   }catch(e){showError(e)}
  }else statusText('已从工程原件重新读取并恢复视图');
  if(s.out?.meta?.missingBaseline78)statusText(missingBaselineMessage78,true);
  else if(d.warnings?.length)statusText(d.warnings[0],true);
  s.savedState78=snapshot(s);
  s.initialLayout78=CsvCatalog78.signature(s);
  if(s.viewNotice78)viewNotice78(s.viewNotice78,true);
  return s
 }finally{lock(false);refresh()}
}
const saveHost=window.chrome?.webview,workSaves=new Map();
function workHasChanges(){
 return !!(S&&(S.titleTask78||S.saveRequest78||Workspace78.changed(S)))||docs.some(s=>s.dirty)
}
function finishWorkSave(token,result){
 const job=workSaves.get(token);
 if(!job)return;
 workSaves.delete(token);clearTimeout(job.timer);URL.revokeObjectURL(token);
 if(job.onFinish){job.onFinish(job.s?result:'superseded');return}
 const {s,version}=job;
 if(!docs.includes(s)){job.resolve?.(false);return}
 const done=result==='completed';
 if(s.libraryId){
   job.resolve?.(done&&JSON.stringify(viewState78(s))===version);
   return
 }
 if(done){
   s.dirty=JSON.stringify(viewState78(s))!==version;
   if(!s.dirty)s.initialLayout78=CsvCatalog78.signature(s);
   s.savedState78=JSON.parse(version);
   if(!s.dirty&&typeof Workspace78!=='undefined')Workspace78.clearHistory(s)
 }
 job.resolve?.(done&&!s.dirty);
 if(s!==S)return;
 if(done)refresh();
 statusText(done?(s.dirty?'已保存先前版本，当前编辑尚未保存。':'本地工程已保存。'):
   result==='cancelled'?'已取消保存。':'未能确认工程保存成功，请检查文件。',!done&&result!=='cancelled')
}
saveHost?.addEventListener('message',e=>{
 if(typeof e.data!=='string')return;
 const m=/^work:(completed|cancelled|failed):(blob:.+)$/.exec(e.data);
 if(m)finishWorkSave(m[2],m[1])
});
function download(blob,name,job=null){
 const a=document.createElement('a'),token=URL.createObjectURL(blob);
 a.download=name.replace(/[\\/:*?"<>|]/g,'_');a.href=token;
 if(job&&saveHost){
  for(const [id,old] of workSaves)if(old.s===job.s)old.s=null;
  job.timer=setTimeout(()=>finishWorkSave(token,'failed'),600000);
  workSaves.set(token,job)
 }else setTimeout(()=>URL.revokeObjectURL(token),30000);
 try{a.click()}catch(e){finishWorkSave(token,'failed');throw e}
}
function save(){
 const s=S;if(!s)return;
 return s.libraryId&&!s.comparing?CsvCatalog78.save(s):saveWorkspace78(s,s.raw)
}
async function saveWorkspace78(s,raw){if(!raw)raw=await Import78.raw(s);
 const version=JSON.stringify(viewState78(s));
 const blob=new Blob(['{"format":"eval78/1","filename":',JSON.stringify(s.d.filename),',"original":',
                      projectSource78(raw),',"state":',version,'}'],{type:'application/octet-stream'});
 statusText(saveHost?'正在另存工程…':'已请求下载。浏览器无法确认保存结果，保留当前编辑标记。');
 return new Promise(resolve=>{
   download(blob,s.d.name+'.uwork',{s,version,resolve});
   if(!saveHost)resolve(false)
 })
}
async function png(){
 const s=S,[w,h]=s.dimension.split('x').map(Number);
 download(await exportChart(s,w,h),s.d.name+'.png')
}
function csvFile(rows,suffix){
 let t=rows.map(r=>r.map(v=>{if(v==null)return '';let x=String(v);if(typeof v==='string'&&/^[=+\-@]/.test(x))x="'"+x;return '"'+x.replaceAll('"','""')+'"'}).join(',')).join('\r\n');
 download(new Blob(['\uFEFF',t],{type:'text/csv;charset=utf-8'}),S.d.name+suffix+'.csv')
}
function exportPeaks(){
 if(!S.out)throw Error('暂无峰表');
 let peaks=S.out.peaks,keys=[...new Set(peaks.flatMap(p=>Object.keys(p)))].filter(k=>!['extinction','contour','beforeWindow78','autoEc78'].includes(k));
 const meta=S.out.meta,bed=meta.column78?.edited?.includes('ColumnHeight');
 const changedColumn=!!meta.column78?.edited?.length;
 const optical=meta.opticalUnits||{},rawPath=typeof coefficientPath78==='function'?coefficientPath78(S):(S.pathMM??S.o.path_mm);
 const normalized=false,path=rawPath;
 const unit=key=>PeakTable78.unitFor(S,key);
 const cols=['source','curve','xunit','yunit','displayZero','engine','peak','extinction','path_mm','amountSource',...keys,
   'monitorPath_mm','normalizedTo1cm','asymmetryLevel','resolutionAlgorithm','extinctionUnit','amountUnit','concentrationUnit',
   'plateHeightUnit','widthUnit','sigmaUnit','conductivityUnit','columnEdits','integrationZero','areaUnit','width50Unit'];
 csvFile([cols,...peaks.map((p,i)=>{
   const changed=Object.hasOwn(S.ec||{},i),ec=S.ec?.[i]??p.extinction??S.o.extinction;
   const value=v=>finite(v)&&v<=-3.4028234e38?null:v;
   const cleared=ec===''||ec===0&&p.extinction==null;
   const source=changed||changedColumn?S.source+'+edited':S.source;
   const amountSource=cleared?'cleared':!finite(value(p.amount))?'':p.autoEc78?'default':changed||S.amountPath78!=null?'independent':S.source;
   return [source,primary(S).name,S.unit,primary(S).unit,S.offset,meta.version,i+1,cleared?null:value(ec),path,
   amountSource,...keys.map(k=>['apex','left','right','asymLeft','asymRight'].includes(k)&&finite(value(p[k]))?p[k]-S.offset:value(p[k])),
   coefficientPath78(S,false),normalized,meta.fields?.AssymetryLevel??meta.asymmetryLevel??S.o.asymmetryLevel??(S.source==='original'?null:10),
   meta.fields?.ResolutionAlgorithm??meta.resolutionAlgorithm??S.o.resolutionAlgorithm??(S.source==='original'?null:'Algorithm3'),
   optical.extinction||unit('extinction'),changed?'mg':unit('amount'),changed?'mg/ml':unit('concentration'),
   bed?'cm':unit('plateHeight'),unit('width'),unit('sigma'),unit('conductivity'),meta.column78?.edited?.join('|'),meta.offset??0,unit('area'),unit('width50')]
 })],'_'+S.source)
}
function skimSegment({leftType,rightType,skimK,skimM,beforeWindow78}){
 return {leftType:leftType||'DropLine',rightType:rightType||'DropLine',skimK,skimM,beforeWindow78}
}
function currentRanges(){return (S.out?.peaks||[]).map(p=>[p.left,p.right,p.area>=0])}
function showPeakSelection78(ids){
 S.sel=ids.sort((a,b)=>a-b);
 if(ids.length&&!S.out?.meta?.missingBaseline78)S.fill=true;
 draw();
 const selected=new Set(ids);
 for(const row of document.querySelectorAll('#rows .peaks78 tbody tr[data-do]'))
   row.classList.toggle('chosen',selected.has(Number(row.dataset.do.slice(4))))
}
function selectPeak(i,ctrl,shift=false,tableOrder=false){
 const peaks=S.out?.peaks||[],sel=S.sel;
 if(!peaks[i])return showPeakSelection78([]);
 if(shift&&sel.length){
   const order=tableOrder?Array.from(document.querySelectorAll('#rows .peaks78 tbody tr[data-do]'),r=>Number(r.dataset.do.slice(4))):
     peaks.map((_,j)=>j).sort((a,b)=>peaks[a].apex-peaks[b].apex);
   const anchor=sel.includes(S.peakAnchor78)?S.peakAnchor78:sel[0];
   const a=order.indexOf(anchor),b=order.indexOf(i);
   if(a>=0&&b>=0){
     const span=order.slice(Math.min(a,b),Math.max(a,b)+1);
     return showPeakSelection78(ctrl?[...new Set([...sel,...span])]:span)
   }
 }
 S.peakAnchor78=i;
 showPeakSelection78(sel.includes(i)?sel.filter(j=>j!==i):ctrl?[...sel,i]:[i])
}
document.addEventListener('pointerdown',e=>{
 if(e.button||!S||browsing||busy||S.comparing||S.peakOff||pointsVisible(S))return;
 const row=e.target.closest('#rows .peaks78 tbody tr[data-do]');
 if(row)selectPeak(Number(row.dataset.do.slice(4)),e.ctrlKey||e.metaKey,e.shiftKey,true)
},true);
function filterPeaks78(s,input){
 const top=input.valueAsNumber;
 if(!s||s.comparing||!input.validity.valid||!Number.isInteger(top)||top<1||top>100){
   if(s)input.value=s.filterJob78?.top??s.o.top;
   return
 }
 if(s.filterJob78){
   s.filterJob78.top=top;s.filterJob78.input=input;
   return s.filterJob78.done
 }
 if(top===s.o.top)return;
 const job=s.filterJob78={top,input,channel:s.o.channel,key:s.o.key};
 const active=()=>docs.includes(s)&&s.filterJob78===job&&s.o.channel===job.channel&&s.o.key===job.key;
 job.done=(async()=>{
   try{
     if(s.loadingCSV&&s.ready78)await s.ready78;
     if(s.pendingPeak78)await s.pendingPeak78;
     while(active()&&job.top!==s.o.top){
       if(busy){await new Promise(resolve=>setTimeout(resolve,12));continue}
       const next=job.top;
       await changeOptions({top:next},true,null,{s,job,active});
       if(job.top===next)break
     }
   }finally{
     if(s.filterJob78===job){
       delete s.filterJob78;
       if(S===s&&!browsing){
         if(job.input.isConnected&&+job.input.value===job.top)job.input.value=s.o.top;
       }
     }
   }
 })();
 job.done.catch(showError);
 return job.done
}
function reuseGeometry78(s,next){
 const a=s.base,b=next.base;
 if(!a||!b||!s.out||a.x.length!==b.x.length||a.y.length!==b.y.length)return;
 if(a.pointGrid78?.net!==b.pointGrid78?.net)return;
 if(a!==b)for(let i=0;i<a.x.length;i++)if(a.x[i]!==b.x[i]||a.y[i]!==b.y[i])return;
 next.base=a;
 if(s.out.peaks.length===next.out.peaks.length&&JSON.stringify(s.out.peaks)===JSON.stringify(next.out.peaks))
   next.out.peaks=s.out.peaks
}
async function changeOptions(patch,expose=true,edgeGuard=null,filter=null){
 if(busy)return;
 const s=filter?.s??S,old=snapshot(s),o={...s.o,...patch};
 if(s.out?.meta?.missingBaseline78&&patch.nativeTable!==null)return statusText(missingBaselineMessage78,true);
 if(o.mode==='provided'&&['width','start','end'].some(k=>k in patch)&&!('mode' in patch))o.mode='morph';
 if('base' in patch&&o.nativeTable!=null&&patch.base!==s.d.peakTables?.[o.nativeTable]?.baselineIndex)delete o.nativeTable;
 if('mode' in patch&&patch.mode==='morph')o.negative=true;
 if(('start' in patch||'end' in patch)&&!('defaultError' in patch))o.defaultError=null;
 if(!('ranges' in patch)&&!('path_mm' in patch||'extinction' in patch))o.ranges=null;
 o.snap=false;
 o.segments=null;
 delete o.skimState78;
 if(o.skim&&o.ranges&&s.out?.meta?.skimState78)o.skimState78=s.out.meta.skimState78;
 if(!o.edit&&!Object.hasOwn(patch,'editedRows78'))delete o.editedRows78;
 const mask=edgeGuard&&o.edit&&s.out?.peakSet78;
 let detached=edgeGuard?.detached;
 if(mask){
   const full=edit=>({...edit,index:mask.ids[edit.index]});
   o.ranges=mask.all.map(p=>[p.left,p.right,p.area>=0]);
   o.edit=full(o.edit);
   if(detached)detached=full(detached)
 }
 if(o.ranges&&s.out?.peaks){
   const ps=mask?mask.all:s.out.peaks,kept=new Set(),indices=o.ranges.map(([l,r])=>{
     const i=ps.findIndex((p,j)=>!kept.has(j)&&p.left===l&&p.right===r);
     kept.add(i);
     return i
   });
   if(o.skim&&ps.some((p,i)=>p.parent!=null&&kept.has(i)!==kept.has(p.parent)))throw Error('此操作会将切线子峰与父峰分离，请同时选取。');
   if(o.skim||!kept.has(-1))o.segments=indices.map(i=>skimSegment(ps[i]||{}))
 }
 if(!(o.end>o.start)){statusText('积分终点必须大于起点',true);refresh();return}
 try{
  if(edgeGuard){
    const next=mask?PeakWindow78.forEdit(s):{...s};
    const dragSnap=!!o.edit&&edgeGuard.snap===true;
    if(detached){
      await compute(next,{...o,edit:detached},'auto',dragSnap);
      if(!edgeGuard.current())return;
      o.ranges=next.o.ranges;o.segments=next.o.segments;o.skimState78=next.o.skimState78
    }
    await compute(next,o,'auto',dragSnap);
    if(!edgeGuard.current())return;
    if(mask)PeakWindow78.apply(next,mask.range,mask.removed);
    reuseGeometry78(s,next);
    for(const key of ['o','base','out','source','sel','ec'])s[key]=next[key];
    edgeGuard.accepted()
  }else if(filter){
    const next={...s};
    await compute(next,o);
    await carryCoefficients78(s,next);
    if(!filter.active()||filter.job.top!==patch.top)return;
    reuseGeometry78(s,next);
    for(const key of ['o','base','out','source','sel','ec'])s[key]=next[key]
  }else await compute(s,o);
  if(o.path_mm>0)s.pathMM=o.path_mm;
  if(expose){s.fill=true;s.line=true}
  s.analytical=['Analytical','AnalyticalHETP'].includes(o.runType);
  remember(s,old);s.tool='pan';s.peakOff=false;s.isDefault=false;
 }catch(e){
   if(edgeGuard&&!edgeGuard.current()||filter&&(!filter.active()||filter.job.top!==patch.top))return;
   if(filter)filter.job.failed=true;
   showError(e)
 }
 if(s===S)refresh()
}
function canSnapDrag78(s){
 const o=s.o;
 if(o.fraction<0||o.skim||s.out?.meta?.missingBaseline78)return false;
 const curve=s.d.curves[o.fraction];
 return curve?.kind==='event'&&curve.role==='fraction'&&
    curve.chrom===primary(s).chrom&&curve[o.key]?.length>=2
}
function snapDrag78(s){
 return canSnapDrag78(s)&&s.dragSnap78===true
}
function linkedEdge(i,k,val){
 const a=k==='left'?0:1,b=S.out?.peaks[i+(a?1:-1)]?.[a?'left':'right'];
 return finite(b)&&(Math.abs(S.out.peaks[i][k]-b)<.001||(a?val>=b:val<=b))
}
function editEdge(i,k,val,coupled=false,guard=null){
 const both=guard?.limits?coupled:coupled||linkedEdge(i,k,val);
 if(guard?.limits&&!both){
   const edits=guard.limits.filter(t=>t.moved&&t.value!==t.at)
     .sort((a,b)=>Number(b.removed)-Number(a.removed))
     .map(t=>({kind:t.k,index:t.i,value:t.value}));
   if(!edits.length)return;
   if(edits.length===2)guard.detached=edits.shift();
   return changeOptions({ranges:currentRanges(),edit:edits[0]},true,guard)
 }
 const index=both&&k==='left'?i-1:i;
 return changeOptions({ranges:currentRanges(),edit:{kind:both?'adjacent':k,index,value:val}},true,guard)
}
function canBoxPeak78(s){
 return !s.comparing&&s.show[s.o.channel]&&!!s.out&&!!s.base?.x.length&&!s.o.skim&&!s.out.meta?.missingBaseline78
}
function peakBox78(d){
 const s=d.s,c=primary(s),x=c[s.o.key],zero=plotY(s,0),sy=zero-plotY(s,1);
 const box={l:Math.min(d.a,d.b),r:Math.max(d.a,d.b),t:Math.min(d.y0,d.y1),b:Math.max(d.y0,d.y1)};
 const plot={x0:rect.inv(rect.L),y1:(zero-rect.T)/sy,L:rect.L,T:rect.T,sy,
   sx:rect.W/(rect.inv(rect.R)-rect.inv(rect.L)),lines:[{x,y:c.y,offset:0,i:s.o.channel}]};
 const tip=Figure78.findPeaks(plot,box)[0];
 return {box,tip,ceiling:(zero-box.t)/sy}
}
async function addPeak(d){
 const s=d.s;
 if(!canBoxPeak78(s)||busy||s.filterJob78||s.pendingPeak78)return;
 const {box,tip,ceiling}=peakBox78(d);
 if(!tip)return viewNotice78('No peak tip in this box.',true);
 const old=snapshot(s),mask=s.out.peakSet78,next=PeakWindow78.forEdit(s),all=next.out.peaks;
 const l=rect.inv(box.l),r=rect.inv(box.r),c=primary(s),xs=c[s.o.key];
 const keep=[],removed=[],omit=new Set(mask?.removed);
 let target=-1;
 for(const [i,p] of all.entries()){
   const py=plotY(s,ChartRules.probe(xs,c.y,p.apex));
   if(p.apex>=l&&p.apex<=r&&py>=box.t&&py<=box.b){
     if(target<0||Math.abs(p.apex-tip.value)<Math.abs(all[target].apex-tip.value))target=i;
   }else keep.push(i)
 }
 const index=keep.filter(i=>all[i].apex<tip.value).length;
 if(index&&all[keep[index-1]].right>=tip.value||index<keep.length&&all[keep[index]].left<=tip.value)
   return viewNotice78('Peak limits overlap.',true);
 const ranges=keep.map(i=>[all[i].left,all[i].right,all[i].area>=0]);
 const props=i=>i<0?['',null]:[all[i].name??'',next.ec[i]??(all[i].autoEc78?null:all[i].extinction)??null];
 const editedRows78=keep.map(props);
 editedRows78.splice(index,0,props(target));
 keep.forEach((id,j)=>{if(omit.has(id))removed.push(j+(j>=index?1:0))});
 const edit={kind:'find',index,value:tip.value,ceiling,before:tip.value-l,after:r-tip.value,align:snapDrag78(s)};
 await compute(next,{...s.o,ranges,segments:keep.map(i=>skimSegment(all[i])),edit,editedRows78});
 if(S!==s||s.v!==d.view||!next.out)return;
 if(mask)PeakWindow78.apply(next,mask.range,removed);
 reuseGeometry78(s,next);
 for(const k of ['o','base','out','source','ec'])s[k]=next[k];
 const selected=s.out.peakSet78?s.out.peakSet78.ids.indexOf(index):index;
 s.sel=selected<0?[]:[selected];s.peakAnchor78=selected;
 s.fill=true;s.line=true;s.peakOff=false;s.tool='pan';s.isDefault=false;
 remember(s,old);refresh()
}
function modify(kind){
 let r=currentRanges(),a=S.sel.slice().sort((a,b)=>a-b),i=a[0];
 if(!a.length)throw Error('请先在峰表中选中要编辑的峰。');
 if(kind==='exclude'){
   const s=S,remove=new Set(a),edit={kind,index:i};
   if(!PeakTable78.menu(s).exclude||s.pendingPeak78)return;
   if(s.out.peakSet78||s.out.meta?.missingBaseline78)return PeakWindow78.exclude(s,a);
   const patch=a.length===1?{ranges:r,edit}:{
     ranges:r.filter((p,j)=>!remove.has(j)),
     editedRows78:editedRows78(s,{edit:{...edit,indices:a.reverse()}})
   };
   const job=changeOptions(patch);
   s.pendingPeak78=job;
   return job.finally(()=>{if(s.pendingPeak78===job)delete s.pendingPeak78})
 }
 if(kind==='keep')r=r.filter((p,j)=>a.includes(j));
 if(kind==='join'){
  if(a.length!==2||a[1]!==i+1)throw Error('按住 Ctrl 选中相邻两峰再合并。');
  if(!PeakTable78.menu(S).join)throw Error('只有同号且共边的两峰可以合并。');
  return changeOptions({ranges:r,edit:{kind,index:i}})
 }
 if(kind==='split'){
  if(a.length!==1)throw Error('分割时请只选一个峰。');
  if(!PeakTable78.menu(S).split)throw Error('当前峰无法分割。');
  return changeOptions({ranges:r,edit:{kind,index:i}})
 }
 return changeOptions({ranges:r})
}
function acceptsPoint(s,val){
 const other=s.stashedPoints;
 if(other?.marks.length===1&&Math.fround(val-s.offset)===Math.fround(other.marks[0]-(other.offset||0)))return false;
 return ChartRules.addMarker(s.marks,val,s.offset).length!==s.marks.length
}
function mark(val){
 if(isRef()&&!acceptsPoint(S,val))return;
 const ref=isRef(),existing=!ref&&S.marks.length>=2?[]:S.marks;
 const markers=ChartRules.addMarker(existing,val,S.offset);
 if(markers.length===existing.length)return;
 markBefore(S);S.marks=markers;S.stashedPoints=null;
 const [a,b]=markers,c=primary(S);
 const row=ChartRules.read(c[S.o.key],c.y,a,b,{offset:S.offset});
 if(markers.length===2){
   const stats=row.count?'    Min '+fmt(row.min)+'    Max '+fmt(row.max)+'    Mean '+fmt(row.mean)+' '+c.unit:'';
   statusText('ΔX '+fmt(row.dx,5)+' '+S.unit+(ref?'':'    '+row.count+' 点')+stats)
 }else statusText((ref?'X₁  ':'标记 A  ')+fmt(row.x1,5)+' '+S.unit+(ref?'':'   再单击一点测量区间'));
 if(typeof Pointer78!=='undefined')Pointer78.changed();else{draw();if(isRef()){table();ribbon()}}
}

;
'use strict';
var tabs,ribbon,channelList,table;
const diagnostics78=typeof refSwitch==='function';
function btn(id,label,icon,on=false,tip=''){
 return '<button data-do="'+id+'" class="'+(on?'on':'')+'" title="'+esc(tip||label)+'">'+(icon&&diagnostics78?'<svg viewBox="0 0 32 30"><path d="'+icons[icon]+'"/></svg>':'')+label+'</button>'
}
const pair=(a,b)=>'<div class="pair">'+a+b+'</div>';
const inp=(id,label,val)=>'<label>'+label+' <input type="number" step="any" id="'+id+'" value="'+(val??'')+'"></label>';
const pick=(id,items,selected)=>'<select id="'+id+'">'+items.map(([v,n])=>'<option value="'+esc(v)+'" '+(v==selected?'selected':'')+'>'+esc(n)+'</option>').join('')+'</select>';
const check=(id,label,on)=>'<label><input type="checkbox" id="'+id+'" '+(on?'checked':'')+'>'+label+'</label>';
function refresh(){
 tabs();if(!S)return;
 let s=S;
 const ref=isRef();
 if(!ref){
   one('#docs',docs.length<=1?'':docs.map((v,i)=>btn('doc:'+i,esc(v.d.resultName||v.d.name),null,v===s)).join(''))
 }
 const area=$('main');
 area.classList.toggle('smalltable',s.table===1);
 area.classList.toggle('bigtable',s.table===2);
 area.classList.toggle('nopeaks',ref&&(!!s.comparing||!!s.peakOff)&&!pointsVisible(s));
 ribbon();channelList();table();if(!ref)draw()
}
function dataTable(head,rows){
 return '<div class="scroll"><table><thead><tr>'+head.map(text=>'<th>'+esc(text)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(t=>'<td>'+esc(t)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
}

;
'use strict';
function channelState(s){
 const keys='o unit inj axis78 table78 column78 show fill line mask offset v source ti ec pathMM amountPath78 amountEc78 extra hiddenIntegration78 peakOff isDefault analytical imageFit right zeroPhase zeroDisabled legend legpos curveName resultName phases setMarks table details zoom zoomLevel more pad fit'.split(' ');
 return structuredClone(Object.fromEntries(keys.map(k=>[k,s[k]])))
}
async function setChannel(n,key){
 if(busy)return;
 const s=S,c=s.d.curves[n];
 if(c.timeOnly)key='t';
 if(s.o.channel===n&&s.o.key===key)return;
 const cross=primary(s).chrom!==c.chrom;
 const changeUnit=s.d.format==='csv'&&!cross&&!sameCurveAxis78(primary(s),c,key);
 const tabs=typeof ChromTabs78!=='undefined'&&ChromTabs78.names(s.d).length>1?ChromTabs78:null;
 const old=cross?null:snapshot(s),id=n+'-'+key;
 const channels={...s.channels,[s.o.channel+'-'+s.o.key]:channelState(s)};
 const saved=channels[id];delete channels[id];
 const next={...s,channels,paths:{...s.paths},styleIndex:null,tool:'pan',zoom:[],zoomLevel:0,marks:[],sel:[],
             axis78:null,table78:null,column78:null,out:null,base:null,ec:{},extra:[],source:'none',offset:0,inj:0,right:[],zeroPhase:null,zeroDisabled:false,
             ti:-1,hiddenIntegration78:null,peakOff:false,imageFit:null,pathMM:s.paths?.[n]??null,amountPath78:null,amountEc78:null,mask:false};
 let notice=null;
 if(tabs)next.chromTabs78=tabs.record(s,n,key);
 if(cross)Object.assign(next,{legend:false,legpos:undefined,phases:false,setMarks:false,resultName:false,
                             curveName:true,table:0,details:false,more:false,fit:false,pad:[1.6,3.5]});
 if(saved){
   if(saved.o?.channel!==n||saved.o?.key!==key)throw Error('通道记录与横轴不匹配。');
   await restore(next,{...uiState(next),...saved,channels,chromTabs78:next.chromTabs78});
   next.more=!!saved.more;next.fit=!!saved.fit
 }else{
   const match=t=>t&&t.curveIndex===n&&t.axis===(key==='t'?'Time':'Volume')&&finite(t.offset);
   const preferred=cross&&tabs?tabs.tableFor(s.d,n):-1;
   const idx=match(s.d.peakTables?.[preferred])?preferred:s.d.peakTables?.findIndex(match)??-1;
   if(idx>=0){
     original(next,idx);
     if(typeof UVScope78!=='undefined'&&UVScope78.overridden(next))await updatePath(next,UVScope78.path(next));
     if(cross&&s.d.peakTables[idx].legacy){next.show=next.show.map((_,i)=>i===n);resetView(next)}
   }
   else{
     next.o=defaults(s.d,n,key);next.unit=key==='x'?c.xunit:c.tunit;
     initialZero78(next);next.show=initialVisibility78(s.d,next.o);
     if(!cross&&s.o.fraction>=0&&s.o.fraction===next.o.fraction)next.show[next.o.fraction]=!!s.show[s.o.fraction];
     next.analytical=next.o.runType!=='Preparative';next.isDefault=true;
     if(changeUnit?c.role==='uv':!cross||!tabs||tabs.shouldIntegrate(s.d,n)){
       try{await compute(next,next.o)}
       catch(e){
         if(!cross&&!changeUnit)throw e;
         next.out=next.base=null;next.source='none';notice=e
       }
     }
     resetView(next)
   }
   next.fill=next.line=!!next.out&&!next.out.meta?.missingBaseline78;
   if(changeUnit)next.peakOff=!next.out;
   if(cross&&tabs)tabs.display(next)
 }
 if(s!==S)return;
 if(isRef()){
   const k=JSON.stringify(primary(s).chrom),nextKey=JSON.stringify(primary(next).chrom);
   next.markBooks={...s.markBooks,[k]:s.marks.length?{unit:s.unit,marks:s.marks.slice(),offset:s.offset}:s.stashedPoints};
   const saved=next.markBooks[nextKey];
   const same=saved?.unit===next.unit;
   next.marks=same?saved.marks.slice():[];
   next.stashedPoints=same?null:saved;
   if(s.tool==='marker')next.tool='marker'
 }
 Object.assign(s,next);
 if(cross){
   s.undo=[];
 }else remember(s,old);
 refresh();
 if(notice)showError(notice)
}
const num=q=>{let v=$(q).valueAsNumber;if(!finite(v))throw Error('请输入有效数值。');return v};
function tiles(){
 modal('Tile · 各结果按自身显示范围绘制','<div id="tiles" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(550px,100%),1fr));gap:8px"></div>',true);
 let active=S;
 try{
  for(let s of docs){S=s;let cv=document.createElement('canvas');cv.width=872;cv.height=399;cv.style.height='auto';cv.style.border='1px solid #dcdedf';$('#tiles').append(cv);draw(cv)}
 }finally{S=active}
}
async function action(code,event={}){
 let [id,value]=code.split(':'),s=S,n=+value;
 if(id==='dismiss')return $('#dialog').close();
 if(id==='open')return $('#file').click();
 if(diagnostics78&&['openTable','matchView','help','search','go','findPeak','findSnap','findBase'].includes(id))return auxiliaryCommand78(id);
 if(busy&&!(s?.loadingCSV&&['show','marker','clear','full','x18','x20','x22'].includes(id)))return;
 if(!s)return;
 const o=s.o,v=s.v;
 if(['split','join','exclude','keep'].includes(id))return modify(id);
 if(['x18','x20','x22'].includes(id)){
   if(s.unit.toLowerCase()!=='ml'||coord(s,o.channel).at(-1)<7)throw Error('该预设适用于包含 7 mL 以上区间的体积轴。');
   if(isRef()&&typeof Axis78!=='undefined')return Axis78.preset(s,7,+id.slice(1));
   return zoom(view(s,7,+id.slice(1)))
 }
 if(['legend','show','mask','line','probe','details','compare'].includes(id)){
   let key=id==='show'?'fill':id;
   s[key]=!s[key];
   if(id==='compare'&&s.compare){s.legend=true;statusText('按显示零点叠加同单位信号，共打开 '+docs.length+' 个结果。')}
   if(id==='show'){if(s.loadingCSV)s.dirty=true;s.line=s.fill;if(s.fill){s.show[s.o.channel]=true;s.hiddenIntegration78=null;s.peakOff=false}}
   refresh();return
 }
 switch(id){
 case 'row':if(!event.detail)selectPeak(n,event.ctrlKey||event.metaKey,event.shiftKey,true);return;
 case 'doc':S=docs[n];break;
 case 'close':
   if(s.importId78==null&&s.dirty&&!confirm('关闭后会丢失未保存的编辑。继续关闭？'))return;
   if(!await CsvCatalog78.close(s))return;
   if(!S||s.importId78!=null)return enterBrowser(s.importId78);
   break;
 case 'signal':{
   let c=primary(s);csvFile([[c.xunit,c.name+' ('+c.unit+')',...(c.t?[c.tunit||'min']:[])],...c.x.map((v,j)=>[v,c.y[j],...(c.t?[c.t[j]]:[])])],'_source');break}
 case 'save':return save();
 case 'skim':return modal('Peak Integrate','<p><label><input id="skimOn" type="checkbox" '+(o.skim?'checked':'')+'> Peak skim</label></p>'+inp('skimRatio','ratio',o.skim??10)+btn('applyskim','OK')+btn('dismiss','Cancel'));
 case 'applyskim':{
   const skim=$('#skimOn').checked?num('#skimRatio'):null;
   if(skim!=null&&(skim<1||skim>10000))throw Error('Peak skim ratio 需在 1–10000 之间。');
   $('#dialog').close();return changeOptions({skim})
 }
 case 'png':return png();
 case 'peaks':return exportPeaks();
 case 'json':return download(new Blob([report()],{type:'application/json'}),s.d.name+'_evaluation.json');
 case 'original':case 'replay':case 'redetect':{
   let ti=$('#archive')?Number($('#archive').value):s.ti;
   if(ti<0||!s.d.peakTables?.[ti])throw Error('该文件没有可回放的原生峰表。');
   const archive=s.d.peakTables[ti],chrom=primary(s).chrom;
   if((archive.chrom??chrom)!==chrom||s.d.curves[archive.curveIndex]?.chrom!==chrom)throw Error('当前色谱没有匹配该峰表的曲线。');
   if(id!=='original'&&s.d.peakTables[ti].legacy)throw Error('旧版存档没有等价的 7.8 检峰设置，可在 Home 下独立计算。');
   let old=snapshot(s);original(s,ti);remember(s,old);
   if(id!=='original'){try{await compute(s,s.o,id)}finally{refresh()}}
   if(typeof UVScope78!=='undefined'&&UVScope78.overridden(s))await updatePath(s,UVScope78.path(s));
   break}
 case 'only':{
   const uv=typeof ChromTabs78==='undefined'?s.d.uvIndex:ChromTabs78.mainCurve(s.d,primary(s).chrom,true);
   if(uv<0)throw Error('当前色谱没有 UV 曲线。');
   if(o.channel!==uv)await setChannel(uv,s.d.curves[uv][o.key]?.length?o.key:'x');
   if(s!==S)return;
   s.hiddenIntegration78=null;s.peakOff=false;s.show=s.show.map((_,i)=>i===uv);s.fill=false;s.line=false;s.legend=false;s.mask=false;s.compare=false;s.sel=[];s.marks=[];break
 }
 case 'reset':{
  const opts=defaults(s.d,o.channel,o.key);opts.skim=null;opts.segments=null;
  if(s.out?.meta?.missingBaseline78){opts.nativeTable=null;opts.base=-1}
  else if(o.nativeTable!=null){opts.nativeTable=o.nativeTable;opts.base=o.base}
  return changeOptions(opts)
 }
 case 'add':case 'marker':
   if(id==='add'&&!canBoxPeak78(s))return;
   if(id==='marker'&&s.comparing&&(s.tile||s.dx))return;
   cancelChartClicks();s.tool=s.tool===id?'pan':id;if(!isRef()&&id==='marker'&&s.tool==='pan')s.marks=[];
   statusText(s.tool==='pan'?(s.pan78?'拖动平移 · 滚轮缩放':'滚轮缩放'):s.tool==='marker'?'在图上点击两个采样点':'框选一个整体峰');break;
 case 'window':return changeOptions({start:num('#start')+s.offset,end:num('#end')+s.offset});
 case 'full':
   if(isRef()&&tab==='Home'){
     cancelChartClicks();if(s.zoom.length)s.v=s.zoom[0];
     s.zoom=[];s.zoomLevel=0;return repaintViewport78()
   }
   return zoom(view(s,coord(s,o.channel)[0],coord(s,o.channel).at(-1)));
 case 'fit':return zoom(view(s,v.l,v.r));
 case 'padding':{
  let a=num('#padB'),b=num('#padT');if(a<0||b<0||a+b>=90)throw Error('请缩小留白。');s.pad=[a,b];return zoom(view(s,v.l,v.r))}
 case 'setaxes':return zoom(view(s,num('#xl')+s.offset,num('#xr')+s.offset,[num('#yb'),num('#yt')]));
 case 'setzero':s.offset=num('#offset');break;
 case 'inj':{
  let f=injections(s.d,primary(s),o.key);
  if(!f.length)throw Error('没有进样坐标。');s.inj=0;s.offset=f[0];break}
 case 'tiles':return tiles();
 case 'shiftset':s.shift=num('#shift');break;
 case 'clear':cancelChartClicks();if(s.marks.length)markBefore(s);s.marks=[];s.stashedPoints=null;if(!isRef())s.tool='pan';break;
 case 'expand':s.table=s.table===2?0:2;break;
 case 'collapse':s.table=s.table===1?0:1;break;
 case 'toggle':
   if(n===o.channel)throw Error('当前为主通道，可点其他信号的 ƒx 切换。');
   s.show[n]=!s.show[n];break;
 case 'channel':return setChannel(n,'x');
 case 'report':return modal('核验记录 · '+sources[s.source],'<p>数值保留计算精度。check.details 为复算值减原值，baselineError 对应同序基线点。grid.offset 只供检查。</p>'+btn('json','导出 JSON')+'<pre>'+esc(report(true))+'</pre>');
 case 'events':return modal('馏分与事件',dataTable(['曲线','坐标','单位','标签'],s.d.curves.filter(c=>c.chrom===primary(s).chrom&&c.kind==='event'&&c[o.key]&&(o.key==='t'||!c.timeOnly)).flatMap(c=>c[o.key].map((v,j)=>[c.name,fmt(v-s.offset,6),s.unit,c.y[j]]))));
 case 'mass':return modal('质量与浓度','<p>仅支持 mAU 信号和 mL 轴。光程和质量消光系数会用于当前整张试算峰表，留空不推算。</p>'+inp('path','光程 (mm)',o.path_mm)+inp('ext','消光系数 (mL/mg/cm)',o.extinction)+btn('applymass','复算')+btn('clearmass','清空'));
 case 'applymass':case 'clearmass':{
  let path_mm=id==='applymass'?num('#path'):null,extinction=id==='applymass'?num('#ext'):null;
  $('#dialog').close();return changeOptions({path_mm,extinction,ranges:s.out?currentRanges():null})}
 case 'undo':{
  if(!s.undo.length)return statusText('没有更早的峰编辑。');
  let old=s.undo.at(-1);
  if(old.pointOnly){cancelChartClicks();s.marks=old.marks;s.stashedPoints=old.stashedPoints;s.undo.pop();break}
  const draft={...s};
  await restore(draft,structuredClone(old));
  if(S!==s||s.undo.at(-1)!==old)return;
  Object.assign(s,draft);s.undo.pop();statusText('已撤销上一次峰编辑。');break}
 }
 refresh()
}
document.addEventListener('click',e=>{
 const t=e.target.closest('[data-tab],[data-do]');if(!t)return;
 if(t.dataset.tab){
   tab=t.dataset.tab;tabs();ribbon();return
 }
 action(t.dataset.do,e).catch(showError)
});
document.addEventListener('change',e=>{
 let v=e.target.value;
 switch(e.target.id){
 case 'top':filterPeaks78(S,e.target);break;
 case 'base':if(+v>=0)changeOptions({base:+v,mode:'provided'});break;
 case 'key':setChannel(S.o.channel,v).catch(showError);break;
 case 'archive':action('original').catch(showError);break;
 case 'dimension':S.dimension=v;break;
 case 'index':search().catch(showError);break
 }
});
document.addEventListener('keydown',e=>{
 if(e.ctrlKey&&e.key.toLowerCase()==='p'){e.preventDefault();return}
 if(e.ctrlKey&&e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='s'&&!$('#dialog').open){
   e.preventDefault();
   if(!e.repeat&&window.Workspace78?.can('saveAs'))action('saveAs78').catch(showError);
   return
 }
 if(e.target.id==='query'&&e.key==='Enter')return search().catch(showError);
 if($('#dialog').open)return;
 if(diagnostics78&&e.ctrlKey&&e.key.toLowerCase()==='t'){
   e.preventDefault();if(!e.repeat)$('#rawTable78').click();return
 }
 if(['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
 if(!S){
   if(diagnostics78&&e.ctrlKey&&e.key.toLowerCase()==='o'){e.preventDefault();$('#file').click()}
   return
 }
  if(e.code==='Space'&&!browsing){e.preventDefault();space=true}
 if(e.ctrlKey&&(diagnostics78?['z','o','s']:['z','s']).includes(e.key.toLowerCase())){e.preventDefault();action(({z:'undo',o:'open',s:'save'})[e.key.toLowerCase()]).catch(showError)}
  if(!browsing&&!ResultBrowser78.pending&&isRef()&&rect&&S.zoom.length&&(space||S.tool==='pan')&&e.key.startsWith('Arrow')){
    const next=ChartRules.arrow(S.v,e.key,rect.W,rect.H);
    if(next){e.preventDefault();S.v=next;repaintViewport78()}
  }else if(!isRef()&&(e.key==='ArrowLeft'||e.key==='ArrowRight')){
    e.preventDefault();pan((e.key==='ArrowLeft'?-1:1)*(S.v.r-S.v.l)*.03)
  }
  if(e.key==='Escape'){drag=null;cancelChartClicks();S.tool='pan';refresh()}
});
document.addEventListener('keyup',e=>{if(e.code==='Space')space=false});
window.onblur=()=>{space=false};
async function loadFiles(files){
 if(window.catalogReady78)await window.catalogReady78;
 if(browsing&&compareSource78){
   try{await openSelected(true,files)}catch(e){showError(e)}
   return
 }
 for(let f of files){try{await openFile(f)}catch(e){showError(e);break}}}
$('#file').onchange=e=>{loadFiles([...e.target.files]);e.target.value=''};
if(diagnostics78)$('#rawTable78').onchange=$('#file').onchange;
window.ondragover=e=>e.preventDefault();
window.ondrop=e=>{e.preventDefault();loadFiles([...e.dataTransfer.files])};
setInterval(()=>request('ping').catch(()=>statusText('本地会话已关闭，请重新打开程序。',true)),50000);
window.addEventListener('pagehide',()=>navigator.sendBeacon('stop',new Blob(['{}'],{type:'text/plain'})));

;
'use strict';

const en78 = Object.freeze({
  RibbonGroupPeakLimits: 'Edges',
  RibbonGroupFilterPeaks: 'Peak count',
  ShowPeaks: 'Max peaks',
  MaxPeaks: '100',
  Reset: 'Reset',

  TooltipDescriptionForPeakIntegration: 'Use this signal for peak integration. Click again to hide the peaks.',
  TooltipDescriptionForDisplayLargestPeaks: 'Choose how many peaks to keep, up to 100.',
  TooltipDescriptionForResetIntegration: 'Clear manual peak limits and recalculate with the default settings.',
  TooltipDescriptionForZoomReset: 'Return to the view before you zoomed or panned.',
  TooltipDescriptionForShowDataPoints: 'Click two positions to measure a range. Drag either marker to adjust it.',
  TooltipDescriptionForClearDataPoints: 'Remove the measurement markers.',
  TooltipDescriptionForClose: 'Close the current result or comparison.',
  TooltipDescriptionForShowMethodMarks: 'Toggle the method events recorded during the run.',
  TooltipDescriptionForShowPhases: 'Toggle the boundaries between run phases.',
  TooltipDescriptionForLegendPlacement: 'Place the legend above or beside the plot, or hide it.',
  TooltipDescriptionForLegendCurveName: 'Include signal names in the legend.',
  TooltipDescriptionForLegendResultName: 'Include result names in the legend.',
  TooltipDescriptionForRunRecord: 'Read the run details stored in this file.',
  TooltipDescriptionForWeight: 'Adjust the thickness of the selected line.',
  TooltipDescriptionForDashes: 'Choose a solid, dotted or dashed line.',
  TooltipDescriptionForColor: 'Pick a color for the selected curve.',
  TooltipDescriptionForReset: 'Restore the default curve colors and line styles.',
  TooltipDescriptionForUVPathLength: 'Enter the optical path of the UV cell in millimeters.',
  TooltipDescriptionForPeakTableColumnVisibility: 'Choose which measurements appear in the peak table.',
  TooltipDescriptionForCompare: 'Compare signals from two or more results.',
  TooltipDescriptionForOpen: 'Open the selected result for analysis.',
  TooltipDescriptionForFilter: 'Find results by name or date.',
  TooltipDescriptionForOverlay: 'Plot the visible signals on shared axes.',
  TooltipDescriptionForTile: 'Give each visible result its own plot.',
  TooltipDescriptionForApplyStyleToAll: 'Copy the line style to curves with the same signal name.'
});

;
'use strict';
const Axis78=(()=>{
 const limit=999999.9;
 function rounded(n){
   if(!finite(n)||Math.abs(n)>=1e15)return n;
   const scaled=Math.abs(n)*10,i=Math.floor(scaled),tail=scaled-i;
   return Math.sign(n)*(i+(tail>.5||tail===.5&&i%2===1?1:0))/10
 }
 const format=n=>finite(n)?rounded(n).toFixed(1):'';
 const value=(n,u)=>format(n)+(u?' '+u:'');
 const isX=k=>k==='xl'||k==='xr',isMin=k=>k==='xl'||k==='yb';
 const tips={
   key:'Set unit on X-axis.',leftunit:'Set unit on left Y-axis.',
   xl:'Lower limit of the X-axis.',xr:'Upper limit of the X-axis.',
   yb:'Lower limit of the left Y-axis.',yt:'Upper limit of the left Y-axis.',
   axisAutoX:'Show the full horizontal range.',axisAutoY:'Reset the left scale.',
   fit:'Fit left Y-axis to tallest curve within result.',right0:'Assign a signal to the right scale.'
 };
 function tooltips(){
   for(const el of document.querySelectorAll('.axes [data-do],.axes input,.axes select')){
     const tip=tips[el.dataset.do||el.id];
     if(tip)el.title=tip
   }
 }
 const visible=(s,u)=>s.d.curves.some((c,i)=>s.show[i]&&c.kind==='signal'&&c.unit===u);
 function left(s){
   const u=s.axis78?.left;
   if(s.comparing)return primary(s).unit;
   if(u&&visible(s,u))return u;
   if(visible(s,primary(s).unit))return primary(s).unit;
   return s.d.curves.find((c,i)=>s.show[i]&&c.kind==='signal'&&c.unit)?.unit||primary(s).unit
 }
 function enabled(s,x){
   return !s.zoom.length&&(x||visible(s,left(s)))
 }
 function inputs(s,k){
   const x=isX(k),low=isMin(k),v=s.v,u=x?s.unit:left(s);
   const min=x?v.l-s.offset:v.b,max=x?v.r-s.offset:v.t;
   return {u,low,n:low?min:max,lo:low?-limit:+format(min),hi:low?+format(max):limit}
 }
 function parse(raw,{u,low,lo,hi},typing=false){
   const parts=raw.length<=16&&/^(-?\d{1,6}(?:\.\d?)?)( ?)([%/a-z\u00B0]{0,7})$/i.exec(raw);
   if(!parts)return null;
   if(parts[2]||parts[3]){
     if(!u||!(typing&&parts[2]?u.startsWith(parts[3]):parts[3]===u))return null
   }
   const n=Number(parts[1]);
   if(!finite(n)||Math.abs(n)>limit||!(low?n>=lo&&n<hi:n>lo&&n<=hi))return null;
   return n
 }
 function field(s,k,label){
   const f=inputs(s,k);
   const on=enabled(s,isX(k));
   return '<label>'+label+'<span class="axisField"><input id="'+k+'" type="text" inputmode="decimal" maxlength="16" spellcheck="false" autocomplete="off" value="'+(on?esc(value(f.n,f.u)):'')+'" '+(on?'':'disabled')+'></span></label>'
 }
 function padded(lo,hi,margin){
   if(lo===hi)hi=lo+.01*(Math.sign(lo)||1);
   if(!(lo<=hi))return [0,1];
   const delta=(hi-lo)*margin/100;
   return [lo-delta,hi+delta]
 }
 const extents=new WeakMap();
 function fullRange(y){
   if(!y?.length)return [Infinity,-Infinity];
   let limits=extents.get(y);
   if(!limits){
     let lo=Infinity,hi=-Infinity;
     for(const v of y){if(v<lo)lo=v;if(v>hi)hi=v}
     limits=[lo,hi];extents.set(y,limits)
   }
   return limits
 }
 function xExtent(s){
   let l=Infinity,r=-Infinity;
   if(s.comparing){
     for(const {q,dx} of s.layouts){
       const x=coord(q,q.o.channel),shift=s.tile?s.offset-comparisonZero(q):dx;
       if(x.length){l=Math.min(l,x[0]+shift);r=Math.max(r,x.at(-1)+shift)}
     }
     return padded(l,r,2)
   }
   s.d.curves.forEach((c,i)=>{
     if(!s.show[i])return;
     const x=coord(s,i);
     if(x.length){l=Math.min(l,x[0]);r=Math.max(r,x.at(-1))}
   });
   if(s.show[s.o.channel]&&(s.fill||s.line)&&s.base?.x?.length>1){
     l=Math.min(l,s.base.x[0]);r=Math.max(r,s.base.x.at(-1))
   }
   return padded(l,r,2)
 }
 function autoY(s,u,l=-Infinity,r=Infinity,personal=false){
   let b=Infinity,t=-Infinity;
   if(s.comparing){
     for(const {q,dx,dy} of s.layouts){
       const xShift=s.tile?s.offset-comparisonZero(q):dx,yShift=s.tile&&!s.align78?0:dy;
       const [lo,hi]=range(coord(q,q.o.channel),primary(q).y,l-xShift,r-xShift);
       b=Math.min(b,lo+yShift);t=Math.max(t,hi+yShift)
     }
     return padded(b,t,4)
   }
   if(personal&&u===primary(s).unit)return fitY(s,l,r);
   s.d.curves.forEach((c,i)=>{
     if(s.show[i]&&c.kind==='signal'&&c.unit===u){
       const [lo,hi]=personal?range(coord(s,i),c.y,l,r):fullRange(c.y);b=Math.min(b,lo);t=Math.max(t,hi)
     }
   });
   if(!finite(t))return [0,1];
   if(primary(s).unit===u&&s.show[s.o.channel]&&(s.fill||s.line)&&s.base?.x?.length>1){
     const [lo,hi]=personal?range(s.base.x,s.base.y,l,r):fullRange(s.base.y);
     if(finite(lo))b=Math.min(b,lo);
     if(finite(hi))t=Math.max(t,hi)
   }
   if(!personal&&s.d.example78&&u==='mAU'&&b>=-5&&t<=150)return [-5,150];
   if(!personal)return padded(b,t,4);
   const span=t-b||Math.max(Math.abs(t)*.05,1);
   const low=s.pad[0]/100,high=s.pad[1]/100,full=span/(1-low-high);
   return [b-full*low,t+full*high]
 }
 const same=(v,a,b)=>Math.abs(v[0]-a)<1e-8&&Math.abs(v[1]-b)<1e-8;
 function automatic(s,x){
   const z=s.zoom[0]||s.v;
   if(x)return s.axis78?.xAuto??same(xExtent(s),z.l,z.r);
   if(tileFit(s))return false;
   const u=left(s),memo=s.axis78?.ranges?.find(row=>row.unit===u);
   return memo?.auto??same(autoY(s,u),z.b,z.t)
 }
 function state(s){
   return s.axis78??={left:left(s),xAuto:automatic(s,true),ranges:[]}
 }
 function saveY(a,unit,v,auto){
   a.ranges=a.ranges.filter(row=>row.unit!==unit);
   a.ranges.push({unit,b:v.b,t:v.t,auto})
 }
 function tileFit(s){return !!(s.comparing&&s.tile&&s.axis78?.tileAuto)}
 function comparison(s){
   if(!s.comparing||!s.layouts?.length)return;
   const u=left(s),a=s.axis78??={left:u,xAuto:true,ranges:[]};
   const [l,r]=!a.xAuto&&a.xFixed?a.xFixed:xExtent(s);
   const row=a.ranges.find(k=>k.unit===u);
   const [b,t]=row&&!row.auto?[row.b,row.t]:autoY(s,u);
   s.v={l,r,b,t};s.zoom=[];s.zoomLevel=0;
   if(!row)saveY(a,u,s.v,true);
 }
 function alignView(s){
   const unit=left(s);
   function fit(v){
     const [b,t]=autoY(s,unit,v.l,v.r);
     return {l:v.l,r:v.r,b,t}
   }
   s.v=fit(s.v);
   s.zoom=s.zoom.map(fit);
   s.axis78={...s.axis78,ranges:[]};
   saveY(s.axis78,unit,s.zoom[0]||s.v,true)
 }
 function tileView(group,s){
   const u=primary(s).unit,individual=tileFit(group);
   const {l,r,b,t}=group.v,d=s.offset-group.offset;
   s.tileDy78=Align78.shift(group,s);
   const [low,high]=individual?autoY(s,u).map(v=>v+s.tileDy78):[b,t];
   s.v={l:l+d,r:r+d,b:low,t:high};s.zoom=[];s.imageFit=null;
   s.axis78={left:u,xAuto:false,ranges:[{unit:u,b:low,t:high,auto:individual}]}
 }
 function prior(s){
   const view=structuredClone({v:s.v,axis78:s.axis78,zoom:s.zoom,
     zoomLevel:s.zoomLevel,tool:s.tool,imageFit:s.imageFit});
   if('right' in s)view.right=structuredClone(s.right);
   if(s.comparing&&s.tile)view.tileRanges78=structuredClone(s.tileRanges78||{});
   return s.comparing?view:{viewOnly78:view}
 }
 function changed(s,old){
   if(!s.comparing)return remember(s,old);
   if(s.tile)s.tileRanges78={};
   if(typeof Curve78!=='undefined')Curve78.noteAxis?.(s,old)
 }
 function fitTiles(s){
   if(!s.comparing||!s.tile||!enabled(s,false))return;
   const old=prior(s),a=state(s),u=left(s),[b,t]=autoY(s,u);
   a.tileAuto=true;s.v={...s.v,b,t};saveY(a,u,s.v,true);
   cancelChartClicks();changed(s,old);refresh()
 }
 function bounds(s,u){
   const row=s.axis78?.ranges?.find(row=>row.unit===u);
   return row&&!row.auto?[row.b,row.t]:autoY(s,u)
 }
 function windowFit(s,unit){
   const {l,r}=s.v;
   let lo=Infinity,hi=-Infinity,labels=false;
   function add(v){
     if(!finite(v))return;
     if(v<lo)lo=v;
     if(v>hi)hi=v
   }
   function scan(x,y,a=l,b=r,dy=0){
     if(!x?.length||y?.length!==x.length||a>b||b<x[0]||a>x.at(-1))return;
     const first=lower(x,a);
     function edge(j,p){
       if(j>0&&j<x.length&&x[j-1]<p&&p<x[j]&&finite(y[j-1])&&finite(y[j]))
         add(y[j-1]+(y[j]-y[j-1])*((p-x[j-1])/(x[j]-x[j-1]))+dy)
     }
     edge(first,a);
     let j=first;
     for(;j<x.length&&x[j]<=b;j++)if(finite(y[j]))add(y[j]+dy);
     edge(j,b)
   }
   if(s.comparing){
     for(const {q,dx,dy} of s.layouts){
       scan(coord(q,q.o.channel),primary(q).y,l-dx,r-dx,dy);
     }
   }else{
     const {key,channel,base,mode}=s.o;
     s.d.curves.forEach((c,i)=>{
       if(!s.show[i]||c.kind!=='signal'||c.unit!==unit)return;
       if(i===base&&s.line&&s.base&&mode==='provided')return;
       scan(c[key],c.y)
     });
     if(s.show[channel]&&primary(s).unit===unit&&s.base?.x?.length){
       if(s.line)scan(s.base.x,s.base.y);
       if(s.fill)for(const p of s.out?.peaks||[]){
         if(p.right<l||p.left>r)continue;
         if(p.apex>=l&&p.apex<=r)labels=true;
         const contour=displayedContour78(s,p);
         if(contour){
           scan(contour.x,contour.upper);scan(contour.x,contour.lower)
         }else if(!s.line)scan(s.base.x,s.base.y,Math.max(l,p.left),Math.min(r,p.right))
       }
     }
   }
   if(!(lo<=hi))return null;
   if(lo===hi){
     const half=Math.max(.1,Math.abs(lo)*.01);
     return [lo-half,hi+half]
   }
   const bottom=.015,top=labels ? .025 : .015;
   const span=(hi-lo)/(1-bottom-top);
   return [lo-span*bottom,hi+span*top]
 }
 function fitUnit(s,right){
   if(s.tile)return null;
   const unit=right?s.d.curves[chartAxisSlots(s).slots[0]]?.unit:left(s);
   return unit&&visible(s,unit)?unit:null
 }
 function fitRow(s,unit){
   const rows=s.zoom.length?s.v.scales78:s.axis78?.ranges;
   return rows?.find(row=>row.unit===unit)
 }
 function fitMatches(s,row){
   const v=row?.beforeFit;
   return v&&v.l===s.v.l&&v.r===s.v.r&&finite(v.b)&&finite(v.t)&&v.b<v.t
 }
 function syncFit(s){
   for(const right of [false,true]){
     const button=$(right?'.axes [data-do=fitRight78]':'#ribbon [data-do=fitLeft78]');
     if(!button)continue;
     const u=fitUnit(s,right),on=!!(u&&fitMatches(s,fitRow(s,u)));
     button.disabled=!u;
     button.classList.toggle('on',on);
     button.setAttribute('aria-pressed',String(on));
     button.title=on?'Restore the previous '+(right?'right':'left')+' Y-axis range.':
       'Fit the '+(right?'right':'left')+' Y-axis to visible curves in the current X range.';
     const icon='assets/32-fit-to-chart'+(on?'-w':'')+'.png';
     const img=button.querySelector('img');
     if(img.getAttribute('src')!==icon)img.src=icon
   }
 }
 function toggleFit(s,right){
   const u=fitUnit(s,right);
   if(!u)return;
   const prev=fitRow(s,u),restore=fitMatches(s,prev)?prev.beforeFit:null;
   const fitted=before=>({...before,l:s.v.l,r:s.v.r});
   const range=restore?[restore.b,restore.t]:windowFit(s,u);
   if(!range||!range.every(finite)||!(range[0]<range[1]))return;
   const old=prior(s),[b,t]=range;
   if(s.zoom.length){
     const rows=[];
     for(const unit of chartAxisSlots(s).available.keys()){
       const [low,high]=unit===left(s)?[s.v.b,s.v.t]:displayBounds(s,unit);
       const row={unit,b:low,t:high},saved=fitRow(s,unit);
       if(unit===u){
         if(!restore)row.beforeFit=fitted({b:low,t:high,hadScales:!!s.v.scales78});
         row.b=b;row.t=t
       }else if(saved)Object.assign(row,saved);
       rows.push(row)
     }
     s.v={...s.v,scales78:rows};
     if(!rows.some(row=>row.beforeFit)&&!restore?.hadScales)delete s.v.scales78
   }else{
     const a=state(s),[low,high]=right?bounds(s,u):[s.v.b,s.v.t];
     const before={b:low,t:high,auto:prev?.auto??(right||automatic(s,false))};
     if(restore?.absent)a.ranges=a.ranges.filter(row=>row.unit!==u);
     else{
       saveY(a,u,{b,t},!!restore?.auto);
       if(!restore)a.ranges.at(-1).beforeFit=fitted({...before,absent:!prev});
     }
   }
   if(!right)s.v={...s.v,b,t};
   let peaksChanged=false;
   if(!s.comparing&&s.out?.peaks){
     const previous={out:s.out,ec:s.ec,sel:s.sel,peakAnchor78:s.peakAnchor78};
     const rows=s.zoom.length?s.v.scales78:s.axis78?.ranges;
     const active=!restore||rows?.some(row=>fitMatches(s,row));
     peaksChanged=PeakWindow78.apply(s,active?[s.v.l,s.v.r]:null);
     if(peaksChanged)Object.assign(old.viewOnly78,previous)
   }
   s.imageFit=null;cancelChartClicks();changed(s,old);sync(s);
   if(peaksChanged)table();
   redraw(s)
 }
 function displayBounds(s,u){
   const fixed=s.zoom?.length&&s.v.scales78?.find(row=>row.unit===u);
   if(fixed)return [fixed.b,fixed.t];
   const [b,t]=bounds(s,u),base=s.zoom?.[0];
   if(!base)return [b,t];
   const other=ChartRules.project(base,s.v,{...base,b,t});
   return other?[other.b,other.t]:[b,t]
 }
 function primaryView(s){
   const u=primary(s).unit;
   if(u===left(s))return s.v;
   const [b,t]=displayBounds(s,u);
   return {...s.v,b,t}
 }
 function native(s){
   const u=left(s);
   const rows=s.axis78?.ranges||[];
   return {left:u,autoX:!s.zoom.length&&!!s.axis78?.xAuto,autoY:!s.zoom.length&&!!rows.find(a=>a.unit===u)?.auto,
           fixed:rows.filter(a=>!a.auto&&a.unit!==u&&visible(s,a.unit)).map(({unit,b,t})=>({unit,b,t}))}
 }
 function cacheKey(q){
   const a=q.axisView;
   if(!a?.autoX&&!a?.autoY)return q;
   const v={...q.v};
   if(a.autoX)v.l=v.r=null;
   if(a.autoY)v.b=v.t=null;
   return {...q,v}
 }
 function rendered(s,box,a){
   if(!a||s.zoom.length||(!a.autoX&&!a.autoY))return;
   const v={...s.v};
   if(a.autoX){v.l=box[4];v.r=box[5]}
   if(a.autoY){v.b=box[6];v.t=box[7]}
   if(Object.keys(v).every(k=>v[k]===s.v[k]))return;
   s.v=v;
   if(s===S)sync(s,true)
 }
 function replaceUnit(s,unit){
   const a=state(s),prev=a.left;
   if(prev===unit)return;
   const initial=s.zoom[0]||s.v;
   const prevAuto=a.ranges.find(row=>row.unit===prev)?.auto??same(autoY(s,prev),initial.b,initial.t);
   if(visible(s,prev)&&!a.ranges.some(row=>row.unit===prev&&row.beforeFit))saveY(a,prev,initial,prevAuto);
   const [b,t]=bounds(s,unit);
   if(!a.ranges.some(row=>row.unit===unit))saveY(a,unit,{b,t},true);
   const scale=y=>b+(y-initial.b)*(t-b)/(initial.t-initial.b);
   const swap=v=>{
     const range=v.scales78?.find(row=>row.unit===unit);
     if(range)return {...v,b:range.b,t:range.t};
     return v===initial?{...v,b,t}:{...v,b:scale(v.b),t:scale(v.t)}
   };
   s.zoom=s.zoom.map(swap);s.v=swap(s.v);a.left=unit
 }
 function reconcile(s){
   if(!s||!s.v||s.comparing)return;
   if((s.axis78?.left??primary(s).unit)!==left(s)){
     if(!s.axis78)state(s).left=primary(s).unit;
     replaceUnit(s,left(s))
   }
   const a=s.axis78;
   if(!a||s.zoom.length||!s.show.some((v,i)=>v&&s.d.curves[i].kind==='signal'))return;
   const y=a.ranges.find(row=>row.unit===left(s));
   const old=s.v,[l,r]=a.xAuto?xExtent(s):[old.l,old.r];
   const [b,t]=y?.auto?autoY(s,y.unit):[old.b,old.t];
   if(y?.auto){y.b=b;y.t=t}
   if(old.l!==l||old.r!==r||old.b!==b||old.t!==t)s.v={l,r,b,t};
 }
 function choose(s,id,v){
   const old=prior(s),{available,slots}=chartAxisSlots(s);
   if(id==='leftunit'){
     if(!available.has(v)||slots.includes(available.get(v))||v===left(s))return;
     replaceUnit(s,v)
   }else{
     const j=Number(id.at(-1));
     if(slots[j]===+v)return;
     if(+v!==-1&&(slots.includes(+v)||!Array.from(available.values()).includes(+v)||s.d.curves[+v].unit===left(s)))return;
     slots[j]=+v;s.right=slots
   }
   cancelChartClicks();changed(s,old);ribbon();redraw(s)
 }
 function gridIndex(xs,n,upper){
   const f=Math.fround;
   let lo=0,hi=xs.length-1;
   while(lo<=hi){
     const mid=(lo+hi)>>1,v=f(xs[mid]);
     if(v===f(n))return mid;
     if(v<f(n))lo=mid+1;else hi=mid-1
   }
   return Math.min(xs.length-1,Math.max(0,upper?lo:hi))
 }
 function converted(s,key){
   let l=Infinity,r=-Infinity;
   const z=s.zoom[0]||s.v;
   if(automatic(s,true))return null;
   s.d.curves.forEach((c,i)=>{
     if(!s.show[i]||c.kind!=='signal'||c.timeOnly)return;
     const a=coord(s,i),b=c[key];
     if(!a.length||a.length!==b?.length)return;
     const lo=b[gridIndex(a,z.l,false)],hi=b[gridIndex(a,z.r,true)];
     if(finite(lo)&&finite(hi)&&lo<=hi){l=Math.min(l,lo);r=Math.max(r,hi)}
   });
   return l<r?[l,r]:null
 }
 async function switchBase(s,key){
   if(!busy&&s.d.format==='csv'&&!s.comparing&&/^csv-\d+$/.test(key)){
     const i=Number(key.slice(4));
     if(!Visibility78.signals(s,true).some(([j])=>j===i))return;
     return setChannel(i,'x')
   }
   if(busy||key===s.o.key||!primary(s)[key]?.length)return;
   const limits=converted(s,key),old=snapshot(s),z=s.zoom[0]||s.v;
   const wasPhase=s.zeroPhase==null?-1:phaseItems(s).findIndex(([n])=>n===s.zeroPhase);
   const wasInj=wasPhase<0&&!s.zeroDisabled&&s.offset===injections(s.d,primary(s),s.o.key)[s.inj||0];
   await setChannel(s.o.channel,key);
   if(s!==S||s.o.key!==key)return;
   s.show=s.d.curves.map((c,i)=>!!(old.show[i]&&c[key]?.length&&!(key==='x'&&c.timeOnly)&&
       c[key+'unit']?.toLowerCase()===s.unit.toLowerCase()));
   s.show[s.o.channel]=true;
   s.axis78=old.axis78??null;s.right=old.right||[];
   s.v={...s.v,b:z.b,t:z.t};s.zoom=[];s.zoomLevel=0;
   s.inj=old.inj||0;
   const phase=wasPhase>=0?phaseItems(s)[wasPhase]?.[0]:null;
   const inj=wasInj?injections(s.d,primary(s),key)[s.inj]:null;
   s.zeroPhase=finite(phase)?phase:null;
   s.zeroDisabled=!finite(phase)&&!finite(inj);s.offset=s.zeroPhase??(finite(inj)?inj:0);
   reconcile(s);
   adjustX(s,...(limits||xExtent(s)),!limits);
   s.imageFit=null;cancelChartClicks();refresh()
 }
 function adjustX(s,l,r,auto){
   const a=state(s);a.xAuto=auto;delete a.firstFraction;
   if(s.v&&(l!==s.v.l||r!==s.v.r))finishFit78(a.ranges);
   if(s.comparing)s.axis78.xFixed=auto?null:[l,r];
   s.v={...s.v,l,r};
 }
 function preset(s,l,r){
   if(!(r>l))return;
   const old=prior(s);
   if(s.zoom.length){s.v=s.zoom[0];s.zoom=[];s.zoomLevel=0}
   adjustX(s,l,r,false);
   const u=left(s),[b,t]=autoY(s,u,l,r,true);
   s.v={...s.v,b,t};saveY(state(s),u,s.v,false);
   s.imageFit=null;cancelChartClicks();changed(s,old);refresh()
 }
 function initialize(s){
   s.zoom=[];s.zoomLevel=0;
   s.axis78={left:left(s),xAuto:true,ranges:[]};
   applyDefault(s,true);applyDefault(s,false)
 }
 function applyDefault(s,x){
   if(x)adjustX(s,...xExtent(s),true);
   else{
     const u=left(s),[b,t]=autoY(s,u);
     if(s.comparing)state(s).tileAuto=false;
     s.v={...s.v,b,t};saveY(state(s),u,s.v,true)
   }
 }
 function reset(s,x){
   if(typeof x!=='boolean'||!enabled(s,x))return;
   const old=prior(s),sameScale=!s.imageFit&&automatic(s,x);
   applyDefault(s,x);
   s.imageFit=null;cancelChartClicks();
   const before=(old.viewOnly78||old).v;
   if(!sameScale||['l','r','b','t'].some(k=>before[k]!==s.v[k]))changed(s,old);
   refresh()
 }
 function firstFraction(s){
   if(!s||s.comparing||s.tile||s.tile78||s.compare)return null;
   const c=primary(s),key=s.o.key,xx=c[key],f=s.d.curves[s.o.fraction];
   if(!f||f.role!=='fraction'||f.kind!=='event'||f.chrom!==c.chrom||!xx?.length)return null;
   const time=key==='t',raw=time&&f.eventTimes?.length;
   const unit=k=>String(k?.[time?'tunit':'xunit']||'').trim().toLowerCase();
   if(unit(f)!==unit(c)||!time&&f.timeOnly)return null;
   const xs=raw?f.eventTimes:f[key],labels=raw?f.eventLabels:f.y;
   for(let i=0;i<(xs?.length||0);i++){
     const a=String(labels?.[i]??'').trim();
     const b=String((raw?f.eventLabels2?.[i]:f.events?.[i]?.EventText2)??'').trim();
     if(!(a||b)||/waste/i.test(a)||/waste/i.test(b))continue;
     const pos=xs[i];
     return finite(pos)&&pos>=xx[0]&&pos<xx.at(-1)?pos:null
   }
   return null
 }
 function fractionEnabled(s){
   return !s.zoom.length&&visible(s,left(s))&&finite(firstFraction(s))
 }
 function clipFraction(s,on){
   if(!fractionEnabled(s))return;
   const prev=s.axis78?.firstFraction;
   if(!!on===!!prev)return;
   const old=prior(s);
   if(on){
     const l=firstFraction(s),r=s.v.r>l?s.v.r:xExtent(s)[1];
     if(!(l<r))return;
     const saved={l:s.v.l,r:s.v.r,auto:automatic(s,true)};
     adjustX(s,l,r,false);s.axis78.firstFraction=saved
   }else if(prev.auto)applyDefault(s,true);
   else adjustX(s,prev.l,prev.r,false);
   s.imageFit=null;cancelChartClicks();changed(s,old);refresh()
 }
 function sync(s,keepFocus=false){
   syncFit(s);
   for(const id of ['xl','xr','yb','yt']){
     const el=$('.axes #'+id);
     if(!el||keepFocus&&document.activeElement===el)continue;
     const f=inputs(s,id);el.disabled=!enabled(s,isX(id));
     el.value=el.disabled?'':value(f.n,f.u);el.removeAttribute('aria-invalid');el.title=tips[id]
   }
   for(const x of [true,false]){
     const button=$('.axes [data-do="axisAuto'+(x?'X':'Y')+'"]');
     if(!button)continue;
     const on=automatic(s,x);button.disabled=!enabled(s,x);
     button.classList.toggle('on',on);
     button.querySelector('img').src='assets/32-'+(x?'horizontal':'vertical')+'-default'+(on?'-w':'')+'.png'
   }
   const crop=$('.axes #firstFraction78');
   if(crop){crop.checked=!!s.axis78?.firstFraction;crop.disabled=!fractionEnabled(s)}
   const fit=$('#ribbon [data-do="fit"]');
   if(fit){
     const on=tileFit(s);
     fit.classList.toggle('on',on);fit.disabled=!enabled(s,false);
     fit.querySelector('img').src='assets/32-fit-to-chart'+(on?'-w':'')+'.png'
   }
 }
 function edit(s,k,raw){
   const x=isX(k),f=inputs(s,k),n=parse(raw,f);
   if(!enabled(s,x)||n==null||n===+format(f.n))return false;
   const old=prior(s);
   if(x){
     const oldClip=!f.low&&s.axis78?.firstFraction;
     const l=oldClip?s.v.l:(f.low?n:f.lo)+s.offset,r=(f.low?f.hi:n)+s.offset;
     if(!(l<r))return false;
     adjustX(s,l,r,false);
     if(oldClip)s.axis78.firstFraction=oldClip.l<r?{l:oldClip.l,r,auto:false}:oldClip
   }else{
     const b=f.low?n:f.lo,t=f.low?f.hi:n;
     if(!(b<t))return false;
     if(s.comparing)state(s).tileAuto=false;
     s.v={...s.v,b,t};saveY(state(s),f.u,s.v,false)
   }
   s.imageFit=null;cancelChartClicks();changed(s,old);
   return true
 }
 function submit(el,commit){
   if(!S||!isRef()||!el.isConnected)return;
   const changed=commit&&edit(S,el.id,el.value);
   sync(S);
   if(changed)redraw(S)
 }
 function redraw(s){
   if(s.comparing&&s.tile)compareTiles();
   draw()
 }
 function owns(el){return !!el?.matches?.('.ref .axes .axisField input')}
 function listen(){
   document.addEventListener('mousedown',e=>{
     if(e.button===0&&owns(e.target)&&document.activeElement!==e.target&&!e.target.disabled){
       e.preventDefault();e.target.focus();e.target.select()
     }
   },true);
   document.addEventListener('focus',e=>{if(owns(e.target))e.target.select()},true);
   document.addEventListener('input',e=>{
     const el=e.target;
     if(!S||!owns(el))return;
     const f=inputs(S,el.id);
     if(parse(el.value,f,true)==null){
       el.setAttribute('aria-invalid','true');
       el.title=(f.low?'Min':'Max')+' must be between '+value(f.lo,f.u)+' and '+value(f.hi,f.u)
     }else{el.removeAttribute('aria-invalid');el.title=tips[el.id]}
   },true);
   document.addEventListener('blur',e=>{if(owns(e.target))submit(e.target,true)},true);
   document.addEventListener('keydown',e=>{
     const presetId=diagnostics78&&e.altKey&&!e.ctrlKey&&!e.isComposing&&({'1':'x18','2':'x20','3':'x22'})[e.key];
     if(presetId&&e.target.matches?.('.ref .axes input,.ref .axes select')){
       e.stopImmediatePropagation();e.preventDefault();e.target.blur();
       action(presetId).catch(showError);return
     }
     if(!owns(e.target)||e.isComposing||e.key!=='Enter')return;
     e.stopImmediatePropagation();e.preventDefault();submit(e.target,true);
     const end=e.target.value.length;e.target.setSelectionRange(end,end)
   },true)
 }
 return {initialize,sync,syncFit,toggleFit,rounded,firstFraction,fractionEnabled,clipFraction,left,bounds,displayBounds,primaryView,native,cacheKey,rendered,reconcile,field,parse,inputs,enabled,automatic,choose,preset,reset,edit,switchBase,listen,tooltips,comparison,alignView,tileFit,tileView,fitTiles}
})();

;
'use strict';
const PeakTable78=(()=>{
const defs=[
 ['peak','PeakName','PeakName','Peak'],
 ['apex','Retention','Retention','Retention',3,75],
 ['capacityFactor','RetentionFactor','RetentionFactor','Retention factor',2,100],
 ['area','Area','AreaAsString','Area','sig'],
 ['percent','PercentOfTotalPeakArea','PercentOfTotalPeakArea','Area %',2,100],
 ['percentTotal','PercentOfTotalArea','PercentOfTotalArea','Total area %',2,75],
 ['resolution','Resolution','Resolution','Resolution',2,75],
 ['asymmetry','Asymmetry','Asymmetry','Asymmetry {0}%',2,75],
 ['asymLeft','AsymmetryPercentLeft','AsymmetryPercentageLeft','Asymmetry {0}% left',2,125],
 ['asymRight','AsymmetryPercentRight','AsymmetryPercentageRight','Asymmetry {0}% right',2,125],
 ['extinction','Extcoeff','ExtinctionCoefficient','Ext coeff.',3,75],
 ['frac','Fraction','Fraction','Fraction(s)'],
 ['width','Volume','Volume','Volume',3],
 ['width50','IntervalAtHalfHeight','IntervalAtHalfHeight','Peak volume at half height',3,125],
 ['amount','Amount','Amount','Amount',3],
 ['concentration','Concentration','Concentration','Concentration',3,75],
 ['conductivity','Conductivity','Conductivity','Conductivity',2,75],
 ['condLeft','ConductivityAtPeakStart','ConductivityPeakAtStart','Conductivity at peak start',2,125],
 ['condApex','ConductivityAtPeakMax','ConductivityPeakAtMax','Conductivity at peak max',2,125],
 ['condRight','ConductivityAtPeakEnd','ConductivityPeakAtEnd','Conductivity at peak end',2,125],
 ['left','RetentionAtPeakStart','RetentionAtStart','Retention at peak start',3,125],
 ['right','RetentionAtPeakEnd','RetentionAtEnd','Retention at peak end',3,125],
 ['height','Height','HeightAsString','Height','sig'],
 ['plateHeight','HETP','Hetp','HETP',5],
 ['platesPerMeter','PlatesPerMeter','PlatePerMeter','Plates/meter',1],
 ['sigma','Sigma','Sigma','Sigma',3],
 ['kav','Kav','Kav','Kav',2],
 ['smallH','SmallH','SmallH','Reduced plate height (h)',2]
].map(([key,name,path,label,digits,min=50],index)=>({key,name,path,label,digits,min,index}));
const all=defs.map(c=>c.key),byKey=k=>defs.find(c=>c.key===k);
const findPath=name=>defs.find(c=>c.path===name||c.name===name||c.key===name);
const time=s=>s.o.key==='t'||s.unit?.toLowerCase()==='min';
const canEdit=s=>!Object.values(s.out?.meta?.opticalUnitCompatible||{}).includes(false)&&!s.out?.meta?.missingBaseline78&&!time(s)&&s.unit?.toLowerCase()==='ml'&&primary(s).unit?.toLowerCase()==='mau';
function head(s,d){
 const h=s.out?.meta?.units||{},source=primary(s);
 const x=h.RetentionUnit||s.unit,y=h.HeightUnit||source.unit;
 const cond=h.ConductivityHeightUnit||h.ConductivityUnit||'mS/cm';
 const optical=s.out?.meta?.opticalUnits||{},bed=s.out?.meta?.column78?.edited?.includes('ColumnHeight');
 const level=s.out?.meta?.fields?.AssymetryLevel??s.out?.meta?.asymmetryLevel??s.o.asymmetryLevel??10;
 const names=time(s)?{width:'Width',width50:'Width at half height'}:{};
 const label=names[d.key]||d.label.replace('{0}',String(level));
 const unit=({apex:x,left:x,right:x,width:h.WidthUnit||x,width50:h.WidthAtHalfHeightUnit||h.WidthUnit||x,sigma:h.SigmaUnit||x,asymLeft:x,asymRight:x,
   height:y,area:h.AreaUnit||x+'*'+y,capacityFactor:h.CapacityFactorUnit,asymmetry:h.AssymetryUnit,
   resolution:h.ResolutionUnit||h.ResoluionUnit,conductivity:cond,condLeft:cond,condApex:cond,condRight:cond,
   extinction:optical.extinction||'mg ⁻¹ ml cm ⁻¹',amount:optical.amount||'mg',concentration:optical.concentration||'mg/ml',
   plateHeight:bed?'cm':h.PlateHeightUnit||'cm',
   kav:h.KavUnit,smallH:h.SmallHUnit})[d.key]||'';
 return {label,unit:unit}
}
function initial(s){
 const c=primary(s),chrom=s.d.chromatograms?.find(v=>v.name===c.chrom);
 const layout=chrom?.ui?.PeakTableLayoutSettings,cols=layout?.ColumnSettings?.ColumnSetting;
 const saved=(Array.isArray(cols)?cols:cols?[cols]:[]).filter(a=>a&&defs.some(d=>d.name===a['@ColumnName']&&d.name===a['@ColumnGroupName']));
 const run=s.o.runType??(s.analytical?'Analytical':'Preparative');
 const shown=new Set(),hidden=new Set(),order=new Map();
 if(saved.length){
   for(const row of saved){
     const k=defs.find(d=>d.name===row['@ColumnName']).key,idx=Number(row['@DisplayIndex']);
     if(Number.isInteger(idx)&&idx>=0&&idx<all.length)order.set(k,idx);
     if(row['@Visibility']==='Visible')shown.add(k);
     if(row['@Visibility']==='Hidden')hidden.add(k)
   }
 }else{
   for(const k of ['peak','apex'])shown.add(k);
   if(run==='AnalyticalHETP')for(const k of ['asymmetry','plateHeight','platesPerMeter','smallH'])shown.add(k);
   else shown.add('area');
   if(run==='Preparative')for(const k of ['frac','width','conductivity'])shown.add(k);
   for(const k of ['amount','concentration'])if(s.out?.peaks.some(p=>!p.autoEc78&&finite(p[k])))shown.add(k)
 }
 shown.delete('percent');
 hidden.delete('percent');
 if(amountEligible78(s)){
   for(const k of ['amount','concentration']){shown.add(k);hidden.delete(k)}
   if(!saved.length){
     order.set('amount',byKey('area').index+.5);
     order.set('concentration',byKey('area').index+.75)
   }
 }
 for(const k of s.extra||[])if(all.includes(k))shown.add(k);
 const rank=k=>order.get(k)??byKey(k).index;
 const sorted=all.slice().sort((a,b)=>rank(a)-rank(b));
 return {show:[...shown],hidden:[...hidden],order:sorted,
   sort:findPath(layout?.SortedColumnName)?.key||null,desc:layout?.SortDirection==='Descending'}
}
function config(s){
 const a=s.table78;
 if(!a||!Array.isArray(a.show)||!Array.isArray(a.hidden)||!Array.isArray(a.order))return initial(s);
 return a
}
function current(s){const a=config(s);s.table78=a;return a}
const conductivityColumns=['conductivity','condLeft','condApex','condRight'];
function available(s,a){
 const hasCond=s.out?.meta?.conductivity===true||
   s.out?.peaks?.some(p=>conductivityColumns.some(k=>finite(p[k])));
 return k=>!a.hidden.includes(k)&&(hasCond||!conductivityColumns.includes(k))
}
function visible(s){
 const a=config(s),eligible=available(s,a);
 return [...new Set(a.order)].filter(k=>all.includes(k)&&a.show.includes(k)&&eligible(k))
}
function fractions(p){
 const a=p.fracLeft||'',b=p.fracRight||'';
 if(!a||!b)return a||b;
 return a===p.fracApex&&b===p.fracApex?a:a+' - '+b
}
const fmts=new Map();
function fixed(n,d){
 if(!fmts.has(d))fmts.set(d,new Intl.NumberFormat('en-US',{useGrouping:false,minimumFractionDigits:d,maximumFractionDigits:d}));
 return fmts.get(d).format(n).replace(/^-0(\.0+)?$/,'0$1')
}
function sig(n){
 const exponent=+Math.fround(n).toExponential(1).split('e')[1];
 return fixed(Math.fround(n),Math.max(0,3-exponent))
}
function formatted(v,d){
 if(!finite(v)||v<=-3.4028234e38)return '';
 if(d==='sig')return sig(+sig(v));
 return fixed(+Math.fround(v).toPrecision(7),d)
}
function menu(s){
 const ps=s.out?.peaks||[],ids=s.sel.slice().sort((x,y)=>x-y);
 if(s.out?.meta?.missingBaseline78)return {exclude:ids.length>0&&ids.every(i=>!!ps[i]),split:false,join:false};
 const [i,j]=ids,a=ps[i],b=ps[j],single=ids.length===1&&!!a;
 const split=single;
 const result={exclude:ids.length>0&&ids.every(k=>!!ps[k]),split,join:false};
 if(ids.length!==2||!a||!b)return result;
 const number=index=>{
   const row=s.source==='original'?s.d.peakTables?.[s.ti]?.peaks[s.out.peakSet78?.ids[index]??index]:null;
   return row?.PeakNr??row?.PeakNumber??index+1
 };
 if(Math.abs(number(i)-number(j))!==1)return result;
 const first=+formatted(a.area,'sig'),second=+formatted(b.area,'sig');
 if(!((first>0&&second>0)||(first<0&&second<0)))return result;
 const match=(u,v)=>finite(u)&&finite(v)&&formatted(u-s.offset,3)===formatted(v-s.offset,3);
 result.join=match(a.right,b.left)||match(a.left,b.right);
 return result
}
function value(s,p,i,d){
 const k=d.key;
 if(k==='peak')return peakName(p,i);
 if(k==='frac')return fractions(p);
 let n=k==='extinction'?(s.ec?.[i]??p.extinction??s.o.extinction):p[k];
 if(!finite(n)||k==='extinction'&&n===0&&p.extinction==null&&Object.hasOwn(s.ec||{},i))return '';
 if(['apex','left','right','asymLeft','asymRight'].includes(k))n-=s.offset;
 if(k==='smallH'){
   const five=formatted(n,5);
   return five===''?'':fixed(+five,2)
 }
 return formatted(n,d.digits)
}
function rows(s,cols,a){
 const result=(s.out?.peaks||[]).map((p,i)=>({p,i,values:cols.map(d=>value(s,p,i,d))}));
 const d=byKey(a.sort);
 if(d){
   const idx=cols.indexOf(d);
   for(const row of result){
     const t=idx<0?value(s,row.p,row.i,d):row.values[idx];
     row.sortValue=d.digits===undefined?t:t===''?null:+t
   }
   result.sort(({sortValue:x,i},{sortValue:y,i:j})=>{
     const cmp=x===y?0:x===null?-1:y===null?1:typeof x==='string'?x.localeCompare(y,'en-US'):x-y;
     return cmp?(a.desc?-cmp:cmp):i-j
   })
 }
 return result
}
const localWidths=new WeakMap();
const ctx=document.createElement('canvas').getContext('2d');
function width(s,d,h,content,index){
 const manual=localWidths.get(s)?.get(d.key);
 if(manual)return manual;
 if(d.key==='extinction')return 95;
 ctx.font='600 12px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI"';
 let w=Math.max(d.min,ctx.measureText(h.label+(h.unit?' ':'')).width+23);
 for(const row of content)w=Math.max(w,ctx.measureText(row.values[index]).width+15);
 ctx.font='10.5px "Segoe UI Variable Text","Segoe UI"';
 return Math.max(w,ctx.measureText(h.unit).width+19)
}
const panelHeights78=new WeakMap();
function reserve(s){
 let height=panelHeights78.get(s);
 if(height===undefined){
   const local=s.d.format==='csv'||s.d.format==='peds-result'&&!s.d.peakTables?.length;
   const initial=local||s.loadingCSV||!s.out||s.comparing?3:s.out.peaks.length;
   height=Math.max(106,85+20*Math.min(7,initial))+'px';
   panelHeights78.set(s,height)
 }
 if(main.style.getPropertyValue('--th')!==height)main.style.setProperty('--th',height)
}
function drawHeader(s){
 const editable=amountEligible78(s)&&canEdit(s);
 const h=$('#thead'),name='Peak Table - '+primary(s).name;
 if(!h.querySelector('[data-do=colsettings]')||!!h.querySelector('#amountPath78')!==editable){
   const fields=editable?'<div class="amountDefaults78">'+
     '<label title="UV path for Amount and Concentration (mm)"><span>UV Path Length (mm)</span><input id="amountPath78" inputmode="decimal" maxlength="8"></label>'+
     '<label title="Default mass extinction coefficient (mL/mg/cm). Individual peak entries take precedence."><span>Default Ext coeff.</span><input id="amountEc78" inputmode="decimal" maxlength="7"></label></div>':'';
   one('#thead','<button data-do="collapse"><i class="tri"></i></button><strong></strong><span class="spacer"></span>'+fields+'<button data-do="colsettings" aria-haspopup="menu" aria-expanded="'+!!$('#peakMenu78')+'">'+icon('32-settings')+'</button>');
   for(const el of h.querySelectorAll('.amountDefaults78 input')){
     el.onfocus=()=>el.select();
     el.onkeydown=e=>{
       if(e.key==='Escape'){e.preventDefault();e.stopPropagation();el.value=el.defaultValue;el.blur()}
     }
   }
 }
 const title=h.querySelector('strong');title.textContent=name;title.title=name;
 if(editable){
   const path=$('#amountPath78'),ec=$('#amountEc78');
   const mm=coefficientPath78(s);
   for(const [el,v] of [[path,mm],[ec,defaultEc78(s)]]){
     if(document.activeElement!==el||Number(el.value)===v)el.value=el.defaultValue=v==null?'':String(+v.toFixed(6))
   }
 }
}
function draw(s){
 reserve(s);
 const a=config(s),cols=visible(s).map(byKey),content=rows(s,cols,a);
 const headers=cols.map(d=>head(s,d));
 const widths=cols.map((d,j)=>width(s,d,headers[j],content,j));
 const root=$('#rows'),left=root.scrollLeft,top=root.scrollTop;
 drawHeader(s);
 const th=cols.map((d,j)=>{
   const {label,unit}=headers[j],edit=d.key==='extinction'&&canEdit(s);
   const sort=a.sort===d.key?(a.desc?'descending':'ascending'):'none';
   return '<th draggable="true" data-column="'+d.key+'" aria-sort="'+sort+'" data-copy="'+esc(label+(unit?' '+unit:''))+'"><span class="label78">'+esc(label)+(edit?icon('16-edit'):'')+'</span><small>'+esc(unit)+'</small><i data-resize="'+d.key+'"></i></th>'
 }).join('');
 const tbody=content.map(({p,i,values})=>{
   const tds=cols.map((d,j)=>{
     const t=values[j],k=d.key;
     let html=esc(t);
     if(k==='extinction'&&canEdit(s))html='<input data-ec="'+i+'" maxlength="21" inputmode="decimal" value="'+esc(t)+'">';
     if(k==='percent')html='<span class="bar"><i style="width:'+Math.max(0,Math.min(100,+t))+'%"></i></span>'+(t===''?'':String(+t));
     return '<td data-column="'+k+'" class="'+(d.digits==null?'':'num')+(k==='percent'?' pc':'')+'">'+html+'</td>'
   }).join('');
   return '<tr data-do="row:'+i+'" class="'+(s.sel.includes(i)?'chosen':'')+'">'+tds+'<td></td></tr>'
 }).join('');
 const cg=cols.map((d,j)=>'<col data-column="'+d.key+'" style="width:'+widths[j]+'px">').join('');
 one('#rows','<table class="peaks78"><colgroup>'+cg+'<col></colgroup><thead><tr>'+th+'<th></th></tr></thead><tbody>'+tbody+'</tbody></table>');
 root.scrollLeft=left;root.scrollTop=top;
 if(typeof Column78!=='undefined')Column78.render(s)
}
function close(){
 $('#peakMenu78')?.remove();$('[data-do="colsettings"]')?.setAttribute('aria-expanded','false')
}
function settings(event){
 if($('#peakMenu78'))return close();
 const s=S,a=config(s),button=$('[data-do="colsettings"]');
 if(!button||!s||pointsVisible(s))return;
 const menu=document.createElement('div');
 menu.id='peakMenu78';menu.setAttribute('role','menu');
 const eligible=available(s,a);
 menu.innerHTML=defs.filter(d=>eligible(d.key)).map(d=>'<button type="button" role="menuitemcheckbox" data-pk="'+d.key+'" aria-checked="'+a.show.includes(d.key)+'">'+esc(head(s,d).label)+'</button>').join('');
 button.setAttribute('aria-expanded','true');
 document.body.append(menu);
 const anchor=button.getBoundingClientRect(),box=menu.getBoundingClientRect();
 menu.style.left=Math.max(2,Math.min(innerWidth-box.width-2,anchor.right-box.width))+'px';
 menu.style.top=Math.max(2,anchor.bottom+box.height<innerHeight?anchor.bottom:anchor.top-box.height)+'px';
 menu.addEventListener('click',e=>{
   const el=e.target.closest('[data-pk]');if(!el||S!==s)return close();
   const k=el.dataset.pk,b=current(s),set=new Set(b.show);
   if(el.disabled)return;
   if(set.has(k))set.delete(k);else set.add(k);
   b.show=[...set];s.dirty=true;el.setAttribute('aria-checked',String(set.has(k)));table()
 });
 menu.addEventListener('keydown',e=>{
   if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
   e.preventDefault();e.stopPropagation();
   const a=[...menu.children].filter(el=>!el.disabled),i=a.indexOf(e.target);
   a[e.key==='Home'?0:e.key==='End'?a.length-1:(i+(e.key==='ArrowDown'?1:-1)+a.length)%a.length]?.focus()
 })
}
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#peakMenu78,[data-do="colsettings"]'))close()},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('#peakMenu78')){e.stopImmediatePropagation();close()}},true);
window.addEventListener('resize',close);
let dragged=null;
const thOf=e=>e.target.closest('.peaks78 th[data-column]');
document.addEventListener('click',e=>{
 const th=thOf(e);if(!th||e.target.closest('[data-resize]'))return;
 const a=current(S),key=th.dataset.column;
 a.desc=a.sort===key&&!a.desc;a.sort=key;S.dirty=true;table()
});
document.addEventListener('dragstart',e=>{
 const th=thOf(e);if(!th)return;
 dragged=th.dataset.column;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragged)
});
document.addEventListener('dragover',e=>{
 const th=thOf(e);if(dragged&&th){e.preventDefault();e.dataTransfer.dropEffect='move'}
});
document.addEventListener('drop',e=>{
 const th=thOf(e);if(!dragged||!th)return;
 e.preventDefault();
 const a=current(S),to=a.order.indexOf(th.dataset.column),from=a.order.indexOf(dragged);
 if(to>=0&&from>=0&&to!==from){
   a.order.splice(from,1);a.order.splice(to,0,dragged);S.dirty=true;table()
 }
 dragged=null
});
document.addEventListener('dragend',()=>{dragged=null});
document.addEventListener('pointerdown',e=>{
 const grip=e.target.closest('.peaks78 [data-resize]');if(!grip||e.button!==0)return;
 e.preventDefault();e.stopPropagation();
 const th=grip.parentElement,k=grip.dataset.resize,col=$('.peaks78 col[data-column="'+k+'"]'),s=S;
 const start=e.clientX,w=th.getBoundingClientRect().width;
 if(!localWidths.has(s))localWidths.set(s,new Map());
 grip.setPointerCapture(e.pointerId);
 grip.onpointermove=x=>{
   const n=Math.max(byKey(k).min,Math.round(w+x.clientX-start));
   col.style.width=n+'px';localWidths.get(s).set(k,n)
 };
 grip.onlostpointercapture=()=>{grip.onpointermove=null}
},true);
document.addEventListener('change',e=>{
 const el=e.target;
 if(!el.matches('.peaks78 input[data-ec]'))return;
 const t=el.value;
 if(t!==''&&(!/^[0-9]+(?:\.[0-9]{0,50})?$/.test(t)||+t>100)){
   e.stopImmediatePropagation();el.value=el.defaultValue;return
 }
},true);
return {settings,visible,draw,reserve,formatted,fractions,menu,unitFor:(s,k)=>head(s,byKey(k)).unit};
})();

;
'use strict';
const Column78=(()=>{
 const showWhen=['plateHeight','platesPerMeter','smallH','kav','capacityFactor'];
 const editable=['ColumnHeight','ColumnVt','ColumnV0'];
 const fields={
  ColumnHeight:['Bed Height','cm',999,'Enter the packed bed height.'],
  ColumnVt:['Liquid Volume (Vt)','ml',9999999.99,'Enter the measured volume for this column.'],
  ColumnV0:['Void Volume (V0)','ml',9999999.99,'Enter the measured volume for this column.']
 };
 const slot=s=>[s.o.channel,s.o.key,s.ti??-1].join('/');
 const positive=x=>Number.isFinite(x)&&x>0?x:null;
 function originals(s){
   const c=s.d.curves[s.o.channel],axis=s.o.key==='t'?'Time':'Volume';
   const t=s.d.peakTables?.[s.ti];
   const active=t?.curveIndex===s.o.channel&&t.axis===axis?t:null;
   const f=active?.fields||{},u=active?.units||{};
   const candidates=s.d.chromatograms?.find(a=>a.name===c.chrom)?.integrations?.filter(a=>
     c.number!=null&&a.SourceCurveNumber===c.number&&(!a.BaseUnit||a.BaseUnit===axis)&&
     (f.CurveNumber==null||a.PeakTableNumber===f.CurveNumber))||[];
   const p=candidates.length===1?candidates[0].ColumnProperties||{}:{};
   const height=String(p.BedHeightUnit||u.ColumnHeightUnit||'').toLowerCase()==='cm';
   const volume=String(p.ColumnVolumeUnit||u.ColumnVolumeUnit||'').toLowerCase()==='ml';
   return {
     TechniqueName:p.Technique||f.TechniqueName||'Any',
     ColumnHeight:height?positive(p.BedHeight??f.ColumnHeight):null,
     ColumnVt:volume?positive(p.Vt??f.ColumnVt):null,
     ColumnV0:volume?positive(p.V0??f.ColumnV0):null,
     ColumnVolume:volume?positive(p.ColumnVolume??f.ColumnVolume):null,
     ParticleDiameter:positive(f.ParticleDiameter)??positive(s.d.archiveColumn78?.particleDiameterUm)
   }
 }
 function volumeField(col){
   return col.TechniqueName==='Desalting'?null:col.TechniqueName==='GelFiltration'?'ColumnV0':'ColumnVt'
 }
 function values(s,changes=s.column78?.[slot(s)]){
   const col=originals(s);
   for(const k of editable)if(changes&&Object.hasOwn(changes,k))col[k]=changes[k];
   return col
 }
 function parse(k,text){
   const [,unit,max]=fields[k],str=text.trim().replace(new RegExp('\\s+'+unit+'$','i'),'');
   if(!str)return null;
   const valid=k==='ColumnHeight'?/^\d{0,3}(?:\.\d{0,2})?$/:/^\d{0,7}(?:\.\d{0,2})?$/;
   return valid.test(str)&&Number(str)>=.01&&Number(str)<=max?Number(str):NaN
 }
 function fmtField(k,v){return positive(v)==null?'':v.toFixed(2)+' '+fields[k][1]}
 function validation(k){
   const [title,unit,max]=fields[k];
   return title+' must be between 0.01 '+unit+' and '+max+' '+unit
 }
 function allowed(s,keys){
   return !!(s?.out&&!s.out.meta?.missingBaseline78&&!s.peakOff&&!s.comparing&&showWhen.some(k=>keys.includes(k)))
 }
 const pending=new WeakSet();
 async function calculate(s,changes){
   const out=s.out,id=slot(s),column=values(s,changes),vol=volumeField(column);
   const changed=editable.filter(k=>Object.hasOwn(changes,k));
   if(!out||!changed.length)return;
   if(changed.some(k=>k!=='ColumnHeight'&&k!==vol))throw Error('柱参数与分离技术不符。');
   if(!positive(column.ColumnHeight))throw Error(validation('ColumnHeight'));
   const origin=Number.isFinite(out.meta?.offset)?out.meta.offset:0;
   const peaks=out.peaks.map(p=>[Number.isFinite(p.apex)?p.apex-origin:null,p.width50??null]);
   const {values:rows}=await request('column78',{id:s.d.id,column,skim:!!s.o.skim,axis:s.o.key==='t'?'Time':'Volume',peaks});
   if(s.out!==out||id!==slot(s))throw Error('峰表已改变，请重新编辑柱参数。');
   if(!Array.isArray(rows)||rows.length!==peaks.length)throw Error('柱参数返回的峰数不一致。');
   const bed=changed.includes('ColumnHeight'),capacity=vol&&changed.includes(vol);
   rows.forEach((row,i)=>{
     const p=out.peaks[i];
     if(bed)for(const k of ['plateHeight','platesPerMeter','smallH'])p[k]=row[k];
     if(capacity||s.source!=='original'){
       if(vol==='ColumnV0')p.kav=row.kav;
       if(vol==='ColumnVt')p.capacityFactor=row.capacityFactor
     }
   });
   out.meta.column78={values:column,edited:changed}
 }
 async function recalculate(s){
   const changes=s.column78?.[slot(s)];
   if(changes&&s.out&&!s.out.meta?.column78)await calculate(s,changes)
 }
 async function restore(s,state){
   s.column78=state.column78??{};
   await recalculate(s)
 }
 let panel=null,session=null;
 function displayError(el,text){
   el.setCustomValidity(text);
   el.setAttribute('aria-invalid',text?'true':'false');
   el.title=text||fields[el.dataset.column][3]
 }
 function attach(){
   panel=document.createElement('section');panel.id='column78';
   panel.innerHTML='<div class="col78title">Column Parameters</div><div class="col78grid"></div>';
   const grid=panel.lastElementChild;
   for(const k of editable){
     const label=document.createElement('label'),input=document.createElement('input');
     input.id='col78'+k;input.type='text';input.autocomplete='off';input.spellcheck=false;
     input.dataset.column=k;input.inputMode='decimal';
     label.htmlFor=input.id;label.innerHTML=fields[k][0].replace(/\(V([t0])\)/,'(V<sub>$1</sub>)');
     displayError(input,'');grid.append(label,input);
     input.addEventListener('focus',()=>{input.select()});
     input.addEventListener('input',()=>{
       const n=parse(k,input.value);
       displayError(input,Number.isNaN(n)?validation(k):'')
     });
     input.addEventListener('keydown',e=>{
       e.stopPropagation();
       if(e.key==='Escape'){
         e.preventDefault();input.value=input.defaultValue;displayError(input,'');input.blur()
       }else if(e.key==='Enter'){
         e.preventDefault();commit(input)
       }
     });
     input.addEventListener('blur',()=>commit(input))
   }
   document.querySelector('main aside').append(panel)
 }
 function resetFields(s){
   const col=values(s),vol=volumeField(col);
   for(const input of panel.querySelectorAll('input')){
     const k=input.dataset.column,visible=k==='ColumnHeight'||k===vol;
     input.hidden=input.previousElementSibling.hidden=!visible;
     input.defaultValue=input.value=fmtField(k,col[k]);
     displayError(input,'')
   }
   panel.dataset.technique=col.TechniqueName
 }
 async function commit(input){
   const state=session;
   if(!state||state.s!==S||panel.hidden||pending.has(state.out)||state.out!==S.out)return;
   const s=state.s,edits={...s.column78?.[state.id]};
   let dirty=false;
   for(const el of panel.querySelectorAll('input:not([hidden])')){
     const k=el.dataset.column,v=parse(k,el.value);
     if(Number.isNaN(v)||(k==='ColumnHeight'&&v==null)){
       if(el.value!==el.defaultValue||el!==input){
         displayError(el,validation(k));el.reportValidity()
       }
       return
     }
     if(el.value!==el.defaultValue){
       dirty=true;edits[k]=v
     }
   }
   if(!dirty)return;
   const old=snapshot(s);
   pending.add(state.out);lock(true);
   try{
     await calculate(s,edits);
     s.column78={...s.column78,[state.id]:edits};
     remember(s,old);
     if(s===S){
       if(session===state)resetFields(s);
       refresh()
     }
   }catch(e){
     if(session===state)resetFields(s);
     showError(e)
   }finally{pending.delete(state.out);lock(false)}
 }
 function render(s){
   if(!panel)attach();
   const keys=s&&typeof PeakTable78!=='undefined'?PeakTable78.visible(s):s?.extra||[];
   if(!isRef()||!allowed(s,keys)||pointsVisible(s)){
     session=null;panel.hidden=true;return
   }
   panel.hidden=false;
   const id=slot(s);
   if(session?.s!==s||session.out!==s.out||session.id!==id){
     session={s,out:s.out,id};resetFields(s);
     if(s.column78?.[id]&&!s.out.meta?.column78&&!pending.has(s.out)){
       const out=s.out;pending.add(out);
       recalculate(s).then(()=>{if(S===s&&s.out===out)table()}).catch(showError).finally(()=>pending.delete(out))
     }
   }
 }
 return {values,render,restore,recalculate,volumeField,parse,allowed}
})();

;
'use strict';
const ExportData78=(()=>{
 const formatter=new Intl.NumberFormat('en-US',{useGrouping:false,minimumFractionDigits:0,maximumFractionDigits:6});
 const finite=Number.isFinite;
 const maximum=96*1024*1024; // same as the local reader request limit
 const eventTypes=new Map([['fraction','Fraction'],['injection','Injection'],['mark','Mark'],['log','Logbook']]);
 function decimal(value){
   if(!finite(value))throw Error('曲线中有非有限坐标或读数。');
   const n=Number(value.toPrecision(15));
   return Math.abs(n)<.0000005?'0':formatter.format(n)
 }
 function field(value,quote=false){
   let text=String(value??'');
   if(text.includes('\0'))throw Error('曲线文字含空字符，不能写入曲线表。');
   return quote||/["\t\r\n]/.test(text)?'"'+text.replaceAll('"','""')+'"':text
 }
 function unitOf(c){
   if(c.kind!=='event')return c.unit||'';
   if(/^importedlogbook$/i.test(c.unit))return 'ImportedLogbook';
   if(eventTypes.has(c.role))return eventTypes.get(c.role);
   return /^(event|mark|block|phase|sample|waste|injection|fraction|logbook)$/i.test(c.unit)?c.unit:'Event'
 }
 function labelOf(d){return String(d.resultName||d.name||'Chromatogram')}
 function fileName(name,ext='csv'){
   const stem=String(name||'').trim().replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/\.(csv|txt|xlsx)$/i,'').replace(/[. ]+$/,'');
   if(!stem)throw Error('请输入文件名。');
   return stem+(['txt','xlsx'].includes(ext)?'.'+ext:'.csv')
 }
 function collect(s){
   const d=s.d,o=s.o,c=d.curves[o.channel],key=o.key,axis=key==='t'?c.tunit:c.xunit;
   if(!axis)throw Error('所选曲线缺少横轴单位。');
   const list=[];
   for(const [index,row] of d.curves.entries()){
     if(row.chrom!==c.chrom||!row.name)continue;
     let x=row[key],y=row.y,xunit=key==='t'?row.tunit:row.xunit,missing=0;
     if(key==='t'&&row.kind==='event'&&row.eventTimes?.length&&row.eventLabels){
       x=row.eventTimes;y=row.eventLabels
     }
     if(!x?.length||!xunit||xunit.toLowerCase()!==axis.toLowerCase())continue;
     if(row.kind==='event'&&row.role==='injection'){
       const positions=key==='t'?row.injectionTimes:row.injectionVolumes;
       if(positions?.length)x=positions;
       y=null // CustomDiscreteCurve writes the literal empty quoted field.
     }
     if(y&&y.length!==x.length)throw Error('曲线的横轴和纵轴长度不一致。');
     if(row.kind==='event'&&x.some(v=>v==null)){
       const original=x;
       x=original.filter(v=>v!=null);
       if(y)y=y.filter((_,j)=>original[j]!=null);
       missing=original.length-x.length
     }
     if(!x.length)continue;
     const visible=(s.show?.[index]??(index===o.channel))||(row.role==='mark'&&!!s.setMarks);
     list.push({index,name:row.name,chrom:row.chrom,kind:row.kind,role:row.role,
                xunit,unit:unitOf(row),x,y,visible,missing})
   }
   const log=list.filter(r=>r.role==='log');
   if(log.length===1&&(s.phases||s.setMarks)&&typeof chartEvents==='function'){
     const events=chartEvents(s);
     for(const [key,index,enabled] of [['phases',-2,s.phases],['marks',-3,s.setMarks]]){
       if(!enabled||!events[key]?.length)continue;
       if(key==='marks'&&list.some(r=>r.role==='mark'))continue;
       const x=events[key].map(v=>v[0]),y=events[key].map(v=>v[1]);
       list.push({...log[0],index,x,y,visible:true,missing:0,display:key==='phases'?'Phases':'Set Marks'})
     }
   }
   const stored=list.find(r=>r.index===o.base&&r.role==='baseline');
   if(stored&&d.curves[o.base]?.generated78&&o.mode!=='provided')stored.visible=false;
   if(s.base?.x?.length&&s.base.y?.length===s.base.x.length){
     if(stored&&(o.mode==='provided'||s.source==='original')){
       if(s.line)stored.visible=true
     }else if(s.source!=='original'){
       let name=c.name+(o.mode==='zero'?',BASE (zero)':',BASEM');
       if(list.some(r=>r.name===name))name+=' (calculated)';
       list.push({index:-1,name,chrom:c.chrom,kind:'signal',role:'baseline',unit:c.unit,
                  xunit:axis,x:s.base.x,y:s.base.y,visible:!!s.line,computed:true})
     }
   }
   return list
 }
 function edge(x,v,strict){
   let l=0,r=x.length;
   while(l<r){
     const mid=(l+r)>>>1;
     if(x[mid]<v||strict&&x[mid]===v)l=mid+1;else r=mid
   }
   return l
 }
 function prepare(s,options={},items=collect(s)){
   const selected=options.indices?new Set(options.indices):null;
   const range=options.range||'full';
   const zero=options.absolute?0:(s.offset??0);
   if(!finite(zero))throw Error('当前显示零点无效。');
   let lo=-Infinity,hi=Infinity;
   if(range==='view'){lo=s.v?.l;hi=s.v?.r}
   else if(range==='window'){lo=s.o.start;hi=s.o.end}
   else if(range==='custom'){lo=options.lo+zero;hi=options.hi+zero}
   else if(range!=='full')throw Error('未知的导出区间。');
   if(range!=='full'&&(!finite(lo)||!finite(hi)||lo>=hi))throw Error('请选择有效的导出区间。');
   const curves=[];let lines=0,skipped=0,missing=0;
   for(const r of items){
     if(!(selected?selected.has(r.index):r.visible))continue;
     const start=range==='full'?0:edge(r.x,lo,false);
     const end=range==='full'?r.x.length:edge(r.x,hi,true);
     if(start>=end){skipped++;continue}
     missing+=r.missing||0;
     lines=Math.max(lines,end-start);
     curves.push({...r,start,end})
   }
   if(!curves.some(row=>row.kind==='signal'))throw Error('导出范围至少需要一条有数据的信号曲线。');
   const a=s.d?.autoBaseline78;
   if(a?.fillRows&&s.o.key==='x'&&s.o.mode==='provided'&&s.o.channel===a.source&&
      s.o.base===a.index&&range==='full'&&s.line&&!s.o.ranges&&curves.some(r=>r.index===a.index))
     lines=Math.max(lines,a.fillRows);
   if(lines*curves.length*4>maximum)throw Error('导出内容超过本地重开上限 96 MiB，请缩小范围或减少曲线。');
   return {curves,lines,zero,range,skipped,missing}
 }
 function encode(plan,exact=false){
   const {curves,lines,zero}=plan;
   const number=exact?v=>{
     if(!finite(v))throw Error('曲线中有非有限坐标或读数。');
     return String(v)
   }:decimal;
   const parts=[];let chunk='\uFEFF',size=0;
   const flush=()=>{
     if(!chunk)return;
     size+=2*chunk.length;
     if(size>maximum)throw Error('导出内容超过本地重开上限 96 MiB，请缩小范围或减少曲线。');
     const bytes=new Uint8Array(chunk.length*2);
     for(let j=0;j<chunk.length;j++){
       const ch=chunk.charCodeAt(j);bytes[j*2]=ch&255;bytes[j*2+1]=ch>>>8
     }
     parts.push(bytes);chunk=''
   };
   const row=columns=>{
     chunk+=columns.join('\t')+'\r\n';
     if(chunk.length>=65536)flush()
   };
   for(const r of curves){
     if(!String(r.chrom||'').trim()||!String(r.name||'').trim()||!String(r.xunit||'').trim())
       throw Error('曲线缺少色谱名、曲线名或横轴单位。');
     for(let i=r.start;i<r.end;i++){
       if(!finite(r.x[i])||(i>r.start&&r.x[i]<r.x[i-1]))throw Error('横坐标缺失或逆序，请核对曲线。')
     }
   }
   row(curves.map(c=>field(c.chrom)+'\t'));
   row(curves.map(c=>field(c.name)+'\t'));
   row(curves.map(c=>field(c.xunit)+'\t'+field(c.unit)));
   const values=new Array(curves.length);
   for(let i=0;i<lines;i++){
     for(let j=0;j<curves.length;j++){
       const c=curves[j],k=c.start+i;
       if(k>=c.end){values[j]='\t';continue}
       const val=c.kind==='signal'?number(c.y[k]):c.role==='injection'?'""':
           c.y[k]==null||c.y[k]===''?'':field(c.y[k],true);
       values[j]=number(c.single78?Math.fround(c.x[k]-zero):c.x[k]-zero)+'\t'+val
     }
     row(values)
   }
   flush();
   return new Blob(parts,{type:'text/tab-separated-values;charset=utf-16le'})
 }
 async function fileBlob(plan,type){
   if(type!=='xlsx')return encode(plan);
   if(plan.lines+3>1048576||plan.curves.length*2>16384)
     throw Error(Locale78.text('Excel limit exceeded. Use CSV or select a smaller range.'));
   const r=await fetch('xlsx78',{method:'POST',body:encode(plan,true)});
   if(!r.ok)throw Error((await r.json()).error||Locale78.text('Could not export this table.'));
   return r.blob()
 }
 async function forChart(s,entries,eventsOnly=false){
   if(s.d.format!=='unicorn-result')return entries;
   let list=entries;
   const {d,o}=s;
   const log=entries.find(r=>r.role==='log'&&r.index>=0);
   if(log&&typeof chartEvents==='function'){
     const phases=chartEvents(s).phases;
     list=entries.filter(r=>r.index!==-2);
     if(phases?.length)list=list.map(r=>r!==log?r:{...log,display:'Phases',
        x:phases.map(p=>Math.fround(p[0])),y:phases.map(p=>p[1]),visible:!!s.phases});
     else list=list.filter(r=>r!==log)
   }
   if(o.key!=='x'||!d.id||d.curves[o.channel].xunit.toLowerCase()!=='ml')return list;
   const indices=list.filter(r=>r.index>=0&&((!eventsOnly&&r.kind==='signal')||['injection','fraction','log'].includes(r.role))).map(r=>r.index);
   const {series}=indices.length?await request('chartSeries78',{id:d.id,channel:o.channel,indices}):{series:{}};
   const auto=d.autoBaseline78;
   if(auto&&o.channel===auto.source){
     const rank=r=>r.index===auto.source?0:({conductivity:1,concentration:2,injection:3,log:4,fraction:5,baseline:6}[r.role]??7);
     list=[...list].sort((a,b)=>rank(a)-rank(b))
   }
   return list.map(r=>{
     const data=series[r.index];
     if(auto&&r.index===auto.index){
       const step=Math.fround(d.curves[r.index].step);
       return {...r,x:r.x.map((_,i)=>Math.fround(auto.zero+i*step)),single78:true}
     }
     if(!data)return r;
     if(data.x)return {...r,x:data.x,y:data.y??r.y,single78:r.role==='injection'};
     const x=data.y.map((_,i)=>Math.fround(data.start+Math.fround(i*data.step)));
     return {...r,x,y:data.y,single78:true}
   })
 }
 async function batchFile(s,options){
   const entries=await forChart(s,collect(s),true),{type,signals,range,lo,hi,pick}=options;
   const chosen=entries.filter(r=>{
     if(signals==='visible')return r.visible;
     if(signals==='uv')return r.role==='uv';
     if(signals==='custom'){
       const key=r.kind==='event'?'events':['uv','baseline','conductivity','concentration'].includes(r.role)?r.role:'other';
       return pick.has(key)
     }
     return true
   });
   const plan=prepare(s,{indices:chosen.map(r=>r.index),range,lo,hi},await forChart(s,chosen));
   return fileBlob(plan,type)
 }
 async function open(s,event){
   if(!s?.d?.curves?.length)throw Error('请先打开一份结果。');
   const entries=await forChart(s,collect(s),true),name=labelOf(s.d);
   const selection=entries.map((r,i)=>
     '<label class="ed78row"><input type="checkbox" data-row="'+i+'" '+(r.visible?'checked':'')+'>'+
     '<span>'+esc(r.name)+(r.display?' · '+r.display:'')+'</span><span>'+esc(r.unit)+'</span><span>'+r.x.length.toLocaleString('en-US')+'</span></label>').join('');
   modal('Export CSV',
     '<form id="ed78"><label class="ed78line">File name<input name="filename" required maxlength="205" autocomplete="off" value="'+esc(name)+'"></label>'+
     '<label class="ed78line">Save as type<select name="type"><option value="csv">CSV (*.csv)</option><option value="xlsx">Excel (*.xlsx)</option><option value="txt">Normal Text File (*.txt)</option></select></label>'+
     '<div class="ed78bar"><strong>Curves</strong><span class="spacer"></span><button type="button" data-pick="visible">Visible</button><button type="button" data-pick="all">All</button><button type="button" data-pick="none">None</button></div>'+
     '<div class="ed78list">'+selection+'</div>'+
     '<label class="ed78line">Export range<select name="range"><option value="full">Entire curves</option><option value="view">Current X-axis range</option><option value="window">Integration window</option></select></label>'+
     '<div id="ed78msg" role="status" aria-live="polite"></div>'+
     '<div class="ed78bar ed78actions">'+(s.d.autoBaseline78?'<button type="button" data-auto78="csv" title="UV, Cond, Conc B, injection, phases, fractions and automatic BASEM. Independent of later edits.">Auto CSV</button>':'')+'<button type="button" data-other="peaks" '+(s.out?'':'disabled')+'>Peak Table</button><button type="button" data-other="window">Window</button><span class="spacer"></span>'+
     '<button type="submit">Save</button><button type="button" data-do="dismiss">Cancel</button></div></form>');
   const dialog=document.getElementById('dialog'),form=document.getElementById('ed78');
   const message=form.querySelector('#ed78msg'),save=form.querySelector('[type=submit]');
   const boxes=[...form.querySelectorAll('[data-row]')],el=k=>form.elements.namedItem(k);
   function plan(){
     return prepare(s,{indices:boxes.filter(b=>b.checked).map(b=>entries[+b.dataset.row].index),
                       range:el('range').value},entries)
   }
   function fail(e){message.textContent=e.message||String(e);message.classList.add('bad');save.disabled=true}
   function update(){
     try{
       fileName(el('filename').value,el('type').value);
       const p=plan(),parts=[p.curves.length+' curves',p.lines.toLocaleString('en-US')+' rows',
                            el('type').value==='xlsx'?'XLSX':'UTF-16 LE',p.curves[0].xunit];
       if(p.zero)parts.push('X − ('+decimal(p.zero)+')');
       if(p.skipped)parts.push(p.skipped+' empty curves skipped');
       if(p.missing)parts.push(p.missing+' events without X skipped');
       message.textContent=parts.join('  ·  ');message.classList.remove('bad');save.disabled=false
     }catch(e){fail(e)}
   }
   form.addEventListener('input',update);
   form.addEventListener('change',update);
   form.addEventListener('click',async e=>{
     const button=e.target.closest('button');
     if(!button)return;
     if(button.dataset.auto78){
       if(sending)return;
       try{
         const filename=fileName(el('filename').value,'csv');
         sending=button.disabled=save.disabled=true;
         const result=await fetch('evaluationCsv78',{method:'POST',headers:{'Content-Type':'application/json','Accept':'text/csv'},body:JSON.stringify({id:s.d.id})});
         if(!result.ok)throw Error((await result.json()).error||result.status);
         const csv=await result.blob();
         if(!dialog.open||!form.isConnected)return;
         download(csv,filename);
         dialog.close()
       }catch(error){fail(error)}
       finally{sending=button.disabled=save.disabled=false}
       return
     }
     const pick=button.dataset.pick;
     if(pick){
       for(const b of boxes)b.checked=pick==='all'||pick==='visible'&&entries[+b.dataset.row].visible;
       update()
     }else if(button.dataset.other){
       dialog.close();
       try{if(button.dataset.other==='peaks')exportPeaks();else await png()}catch(err){showError(err)}
     }
   });
   let sending=false;
   form.addEventListener('submit',async e=>{
     e.preventDefault();
     if(sending)return;
     try{
       const p=plan(),type=el('type').value,name=fileName(el('filename').value,type);
       sending=save.disabled=true;
       // Request only the chosen channels after the user confirms the export.
       const chosen=await forChart(s,p.curves);
       const finalPlan=prepare(s,{indices:chosen.map(r=>r.index),range:p.range},chosen);
       const blob=await fileBlob(finalPlan,type);
       if(!dialog.open||!form.isConnected)return;
       download(blob,name);dialog.close();
       statusText('已请求另存 '+p.curves.length+' 条曲线 · '+(type==='xlsx'?'XLSX':'UTF-16 LE'))
     }catch(err){fail(err)}
     finally{sending=false;save.disabled=false}
   });
   update();el('filename').focus();el('filename').select()
 }
 return {open,collect,prepare,encode,decimal,fileName,batchFile,forChart}
})();
if(typeof module!=='undefined')module.exports=ExportData78;

;
'use strict';
const ChromTabs78=(()=>{
 const usable=c=>c?.kind==='signal'&&c.x?.length>1&&c.y?.length===c.x.length;
 function names(d){
   const all=new Set(d.curves.filter(usable).map(c=>c.chrom));
   const order=[...(d.chromatogramOrder||[]),...(d.chromatograms||[]).map(c=>c.name),...all];
   return [...new Set(order.filter(n=>all.has(n)))]
 }
 function first(d){
   const list=names(d);
   if(resultFlags(d)&2){
     const injections=new Set(d.curves.filter(c=>c.kind==='event'&&c.role==='injection').map(c=>c.chrom));
     const preferred=list.find(name=>injections.has(name));
     if(preferred!=null)return preferred
   }
   return list[0]
 }
 function mainCurve(d,name,uvOnly=false){
   const info=d.chromatograms?.find(q=>q.name===name);
   const uv=d.curves[d.uvIndex],cond=!uvOnly&&!!(resultFlags(d)&128);
   const entries=d.curves.map((c,i)=>[c,i]).filter(([c])=>c.chrom===name&&usable(c));
   const target=cond?'conductivity':'uv';
   const selected=info?.ui?.ViewSettings?.LastIntegratedCurveId;
   if(!uvOnly&&selected!=null){
     const active=entries.find(([c,i])=>String(c.number)===String(selected)&&c.role!=='baseline'&&
       (info.integrations?.some(v=>v.SourceCurveNumber===c.number)||d.peakTables?.some(t=>t.curveIndex===i)));
     if(active)return active[1]
   }
   if(!cond&&usable(uv)&&uv.chrom===name)return d.uvIndex;
   const ranked=entries.filter(([c])=>c.role===target);
   const score=c=>(c.original===false?4:0)+(/(?:^|\D)280(?:\D|$)/.test(c.name)?0:/^uv$/i.test(c.name)?1:2);
   ranked.sort(([a],[b])=>score(a)-score(b)||a.name.length-b.name.length);
   if(uvOnly)return ranked[0]?.[1]??-1;
   return ranked[0]?.[1]??entries.find(([c])=>c.role!=='baseline')?.[1]??entries[0]?.[1]??-1
 }
 function initial(d){
   if(names(d).length<=1)return initialChannel(d);
   return mainCurve(d,first(d))
 }
 function tableFor(d,n){
   const c=d.curves[n],tables=d.peakTables||[];
   if(!c||!tables.length)return -1;
   const valid=t=>{
     const q=d.curves[t.curveIndex];
     return q?.chrom===c.chrom&&(t.chrom==null||t.chrom===c.chrom)&&usable(q)&&Number.isFinite(t.offset)&&
       (t.axis==='Time'?q.t?.length>0:t.axis==='Volume'&&!q.timeOnly&&q.x?.length>0)
   };
   const active=tables.findIndex(t=>valid(t)&&t.pedsActive);
   if(active>=0)return active;
   const exact=tables.findIndex(t=>valid(t)&&t.curveIndex===n);
   return exact>=0?exact:tables.findIndex(valid)
 }
 function canAuto(d,n){
   if(names(d).length<=1)return shouldIntegrate(d,n);
   const c=d.curves[n];if(!usable(c))return false;
   const local={...d,uvIndex:c.role==='uv'?n:-1,curves:d.curves.map(v=>v.chrom===c.chrom?v:{...v,role:'other'})};
   return shouldIntegrate(local,n)
 }
 function target(s,name){
   const d=s.d;
   const row=Array.isArray(s.chromTabs78)?s.chromTabs78.find(v=>v?.name===name):null;
   const c=d.curves[row?.n];
   if(row&&usable(c)&&c.chrom===name&&['x','t'].includes(row.key)&&c[row.key]?.length)
     return {n:row.n,key:row.key};
   const n=mainCurve(d,name);
   if(n<0)throw Error('此色谱没有可显示的数值曲线。');
   const index=tableFor(d,n);
   if(index>=0){
     const t=d.peakTables[index];
     return {n:t.curveIndex,key:t.axis==='Time'?'t':'x'}
   }
   const p=d.curves[n],info=d.chromatograms?.find(q=>q.name===name);
   const time=p.timeOnly||(p.t?.length&&info?.ui?.ScaleSettings?.XAxis?.SelectedUnit==='Time');
   return {n,key:time?'t':'x'}
 }
 function record(s,n,key){
   const previous=primary(s),next=s.d.curves[n];
   const rows=Array.isArray(s.chromTabs78)?s.chromTabs78:[];
   const update=rows.filter(v=>v&&v.name!==previous.chrom&&v.name!==next.chrom);
   if(previous.chrom!==next.chrom)update.push({name:previous.chrom,n:s.o.channel,key:s.o.key});
   update.push({name:next.chrom,n,key});
   return update
 }
 function display(s){
   const p=primary(s),info=s.d.chromatograms?.find(a=>a.name===p.chrom);
   if(names(s.d).length>1&&info?.selectedNumbers?.length){
     const selected=new Set(info.selectedNumbers.map(String));
     s.d.curves.forEach((c,j)=>{
       if(c.chrom===p.chrom&&usable(c)&&c.role!=='baseline'&&c[s.o.key]?.length&&
          (s.o.key==='t'||!c.timeOnly)&&selected.has(String(c.number)))s.show[j]=true
     })
   }
   const restored=typeof storedView==='function'&&storedView(s);
   if(!s.out)s.fill=s.line=false;
   return restored
 }
 async function activate(name){
   if(busy||!S||primary(S).chrom===name)return;
   const {n,key}=target(S,name);
   if(typeof cancelChartClicks==='function')cancelChartClicks();
   await setChannel(n,key)
 }
 let signature=null,strip=null;
 function render(s){
   const plot=document.getElementById('plot');
   if(!plot)return;
   const namesOnPage=s&&!s.comparing&&!s.tile?names(s.d):[];
   if(namesOnPage.length<2){
     strip?.remove();strip=null;signature=null;
     plot.removeAttribute('data-chrom78');return
   }
   const current=primary(s).chrom;
   const sig=JSON.stringify(namesOnPage);
   if(!strip?.isConnected||signature!==sig){
     strip?.remove();signature=sig;
     strip=document.createElement('div');strip.id='chromTabs78';
     strip.setAttribute('role','tablist');strip.setAttribute('aria-label','Chromatograms');
     for(const [i,name] of namesOnPage.entries()){
       const btn=document.createElement('button');
       btn.type='button';btn.textContent=name;btn.title=name;
       btn.setAttribute('role','tab');btn.setAttribute('aria-controls','plot');
       btn.addEventListener('click',()=>activate(name).catch(showError));
       btn.addEventListener('keydown',e=>{
         const count=namesOnPage.length;
         const j=({ArrowLeft:(i-1+count)%count,ArrowRight:(i+1)%count,Home:0,End:count-1})[e.key];
         if(j==null)return;
         e.preventDefault();e.stopPropagation();
         if(!busy)activate(namesOnPage[j]).then(()=>strip?.querySelector('[aria-selected="true"]')?.focus()).catch(showError)
       });
       strip.append(btn)
     }
     plot.before(strip)
   }
   plot.setAttribute('data-chrom78','');
   for(const [i,button] of [...strip.children].entries()){
     const selected=namesOnPage[i]===current;
     const moved=selected&&button.getAttribute('aria-selected')!=='true';
     button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
     if(moved)button.scrollIntoView?.({block:'nearest',inline:'nearest'})
   }
 }
 return {initial,tableFor,shouldIntegrate:canAuto,render,names,mainCurve,target,record,activate,display}
})();
if(typeof module!=='undefined')module.exports=ChromTabs78;

;
'use strict';
const Visibility78=(()=>{
 function sortedSignals(pairs){
   const groups=new Map();
   for(const [i,kind,name] of pairs){
     if(!groups.has(kind))groups.set(kind,[]);
     groups.get(kind).push({i,name})
   }
   const a=[],list=k=>groups.get(k)||[];
   function take(k,n=0){if(n>=0&&list(k)[n])a.push([list(k).splice(n,1)[0].i,true])}
   function add(k){for(const v of list(k))a.push([v.i,false])}
   take('UV');take('Conduction');
   if(list('Flux').length)take('Flux');
   else take('Other',list('Other').findIndex(v=>v.name.includes('Conc')));
   for(const k of ['UV','pH','TMP','RetentateFlow','Flux','Pressure','DeltaPressure','Other','Conduction','Temperature'])add(k);
   return a
 }
 function signalType(c){
   const kind=c.fields?.CurveDataType;
   if(['UV','Conduction','Flux','pH','TMP','RetentateFlow','Pressure','DeltaPressure','Other','Temperature'].includes(kind))return kind;
   if(c.role==='uv')return 'UV';
   if(c.role==='conductivity')return 'Conduction';
   const n=c.name.trim(),u=c.unit.trim();
   if(/^ph(?:\b|_)/i.test(n)||/^ph$/i.test(u))return 'pH';
   if(/^(?:°[CF]|deg[CF])$/i.test(u))return 'Temperature';
   if(/^flux/i.test(n))return 'Flux';
   if(/^tmp(?:\b|_)/i.test(n))return 'TMP';
   if(/^retentate[ _]*flow/i.test(n))return 'RetentateFlow';
   if(/^(?:[kM]?Pa|m?bar|psi)$/i.test(u))return /delta|Δ/i.test(n)?'DeltaPressure':'Pressure';
   return 'Other'
 }
 function signals(s,all=false){
   const entries=[];
   s.d.curves.forEach((c,i)=>{
     if(c.kind!=='signal'||c.role==='baseline'||c.chrom!==primary(s).chrom)return;
     const key=s.o.key;
     if(s.d.format==='csv'){
       if(!c.x?.length||(!all&&!sameCurveAxis78(primary(s),c,key)))return
     }else if(!c[key]?.length||(key==='x'&&c.timeOnly))return;
     entries.push([i,signalType(c),c.name])
   });
   return sortedSignals(entries)
 }
 function select(s,i,on){
   if(s.d.format==='csv'&&!sameCurveAxis78(primary(s),s.d.curves[i],s.o.key))return;
   const c=s.d.curves[i];if(!c||c.chrom!==primary(s).chrom||!c[s.o.key]?.length)return;
   if(!!s.show[i]===on)return;
   s.show[i]=on;
   if(!on&&i===s.styleIndex){s.styleIndex=null;}
   if(i!==s.o.channel)return;
   if(!on){
     s.hiddenIntegration78={peakOff:!!s.peakOff,fill:!!s.fill,line:!!s.line,mask:!!s.mask};
     s.sel=[];s.peakOff=true;s.fill=s.line=s.mask=false;
     if(s.tool==='add')s.tool='pan'
   }else if(s.hiddenIntegration78){
     for(const key of ['peakOff','fill','line','mask'])s[key]=!!s.hiddenIntegration78[key];
     s.hiddenIntegration78=null
   }
 }
 function visibilityState(s){
   const fields=['show','axis78','right','v','zoom','zoomLevel','hiddenIntegration78','styleIndex','peakOff','fill','line','mask','sel','tool'];
   return structuredClone(Object.fromEntries(fields.map(k=>[k,s[k]])))
 }
 function toggle(s,i){
   if((busy&&!s.loadingCSV)||!s.d.curves[i])return;
   const old=visibilityState(s);
   cancelChartClicks();select(s,i,!s.show[i]);
   if(old.show[i]===s.show[i])return;
   remember(s,{viewOnly78:old});refresh()
 }
 async function integrate(s,i){
   if(busy||!s.show[i]||s.d.curves[i]?.kind!=='signal')return;
   if(i===s.o.channel&&s.out?.meta?.missingBaseline78)return;
   cancelChartClicks();
   if(i!==s.o.channel){
     const show=s.show.slice(),key=s.o.key;
     await setChannel(i,key);
     if(s!==S||s.o.channel!==i)return;
     s.show=show;s.hiddenIntegration78=null;
     s.fill=s.line=true;s.peakOff=false
   }else{
     const before=snapshot(s);
     if(!s.out)await compute(s,s.o);
     if(s!==S)return;
     s.peakOff=!!s.fill;s.fill=s.line=s.mask=!s.peakOff;
     s.sel=[];remember(s,before)
   }
   tab='Home';refresh()
 }
 function update(s){
   if(!s||!isRef()||s.comparing)return;
   if(s.out?.meta?.missingBaseline78)s.fill=s.line=s.mask=false;
   if(s.d.format==='csv')s.show.forEach((on,i)=>{
     if(on&&!sameCurveAxis78(primary(s),s.d.curves[i],s.o.key))s.show[i]=false
   });
   if(!s.show[s.o.channel]){
     s.peakOff=true;s.fill=s.line=s.mask=false;
   }else if(s.hiddenIntegration78){
     s.hiddenIntegration78=null
   }
   if(s.styleIndex!=null&&!s.show[s.styleIndex]){s.styleIndex=null;}
 }
 return {select,toggle,integrate,update,sortedSignals,signals,visibilityState}
})();
document.addEventListener('focusin',e=>{
 if(isRef()&&e.target.matches('#top')&&e.target.select)e.target.select()
});
document.addEventListener('keyup',e=>{
 const el=e.target;
 if(!isRef()||el.id!=='top'||e.isComposing||!el.isConnected||!el.validity.valid||!el.value)return;
 if(/^\d$/.test(e.key)||e.key==='Backspace'||e.ctrlKey&&e.key.toLowerCase()==='v')
   filterPeaks78(S,el)
},true);
document.addEventListener('keydown',e=>{
 const el=e.target;
 if(!isRef()||!el.matches?.('#top'))return;
 if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();ribbon()}
 if(e.key==='Enter'){e.preventDefault();e.stopImmediatePropagation();el.blur()}
},true);

;
'use strict';
const UVScope78=(()=>{
 const comparisons=new WeakMap();
 const au=/\bm?A[Uu]\b/;
 const valid=x=>Number.isFinite(x)&&x>=.01&&x<=200;
 function isUV(c){
   const type=c?.fields?.CurveDataType;
   return c?.kind==='signal'&&(type?type==='UV':c.role==='uv'&&au.test(c.unit))
 }
 function fixed(s,i=s.o.channel){
   const value=s.d.curves[i]?.fields?.CurveUVInfo?.IsSystemProvided;
   return value===true||value===1
 }
 function overridden(s,i=s.o.channel){
   return !fixed(s,i)&&Object.hasOwn(s.paths||{},i)
 }
 function path(s,i=s.o.channel){
   const a=s.d.curves[i]?.fields?.CurveUVInfo;
   const mm=overridden(s,i)?s.paths[i]:
     (a?.IsUVValuesNormalizedToNominalUVPathLength?a.NominalUVPathLength:a?.UVPathLength);
   return valid(mm)?mm:null
 }
 function parseField(text){
   if(!text.trim())return null;
   if(!/^\d{1,6}(?:\.\d{0,2})?\s?$/.test(text))return NaN;
   const n=Number(text);
   return valid(n)?n:NaN
 }
 function initCompare(s){
   s.out=null;s.base=null;comparisons.set(s,new Map())
 }
 function forComparison(s,q){
   let group=comparisons.get(s);
   if(!group){group=new Map();comparisons.set(s,group)}
   let entry=group.get(q);
   if(!entry){entry={};group.set(q,entry)}
   if(entry.d!==q.d){
     const copy={...q,out:null,base:null,fill:false,line:false,zoom:[],axis78:null};
     if(typeof view==='function'&&copy.v)copy.v=view(copy,copy.v.l,copy.v.r);
     Object.assign(entry,copy)
   }
   return entry
 }
 return {isUV,path,parseField,overridden,initCompare,forComparison}
})();
if(typeof module!=='undefined')module.exports=UVScope78;

const ComparisonSignals78=(()=>{
 const groups=new WeakMap();
 function identity(c){
   const label=String(c.name||'').trim().toLowerCase().replace(/[\s_]+/g,' ');
   const wave=/^uv(?: \d+)? ?(\d{3})(?: ?nm)?$/.exec(label);
   const name=wave?'uv '+wave[1]:/^(cond|conductivity)$/.test(label)?'conductivity':label;
   const unit=String(c.unit||'').trim().replace(/^mau$/i,'mAU').replace(/^ms\/cm$/,'mS/cm');
   return JSON.stringify([name,unit])
 }
 function index(q){
   const byName=new Map();
   for(const [i] of Visibility78.signals(q)){
     const c=q.d.curves[i];
     if(!sameCurveAxis78(primary(q),c,q.o.key)||c[q.o.key].length<2||!c.unit)continue;
     const name=identity(c);
     byName.set(name,byName.has(name)?null:i)
   }
   return byName
 }
 function group(s){
   let g=groups.get(s);
   if(g)return g;
   const all=s.pick.map(id=>docs.find(d=>d.d.id===id));
   const original=s.originDoc,first=all.indexOf(original);
   const channels=new Map(),members=new Map(),options=[];
   function add(key,indices){
     const c=original.d.curves[indices[first]];
     options.push({key,name:c.name,unit:c.unit});
     channels.set(key,indices)
   }
   add('',all.map(q=>q.o.channel));
   const entries=all.map(index);
   for(const [name,i] of entries[first]){
     if(i==null||i===original.o.channel)continue;
     const indices=entries.map(m=>m.get(name));
     if(indices.every(Number.isInteger))add('channel-'+i,indices)
   }
   for(const q of all){
     members.set(q,{...q,o:{...q.o,base:-1},show:q.d.curves.map((_,i)=>i===q.o.channel),
       axis78:null,base:null,out:null,fill:false,line:false})
   }
   g={members,all,first,channels,options};
   groups.set(s,g);
   return g
 }
 function options(s){return group(s).options}
 function member(s,q){return group(s).members.get(q)}
 function change(s,key,remember=true){
   if(!s?.comparing||s!==S)return false;
   const g=group(s),indices=g.channels.get(key);
   if(!indices)return false;
   const current=s.compareSignal78??'';
   if(current===key)return true;
   if(remember){
     cancelChartClicks();
     Curve78.cancel(false);
     Curve78.noteView(s,{align78:s.align78||null,compareSignal78:current,v:s.v,axis78:s.axis78,zoom:s.zoom,
       zoomLevel:s.zoomLevel,imageFit:s.imageFit,tileRanges78:s.tileRanges78,lastTile78:s.lastTile78})
   }
   g.all.forEach((q,j)=>{
     const m=g.members.get(q);
     m.o.channel=indices[j];
     m.show.fill(false);m.show[indices[j]]=true
   });
   const channel=indices[g.first],a=s.axis78;
   s.compareSignal78=key;s.align78=null;
   s.o={...s.o,channel,base:-1};
   s.show=s.d.curves.map((_,i)=>i===channel);
   if(s.styleIndex!=null)s.styleIndex=channel;
   s.axis78={left:primary(s).unit,xAuto:a?.xAuto??true,xFixed:a?.xFixed,tileAuto:a?.tileAuto,ranges:[]};
   s.imageFit=null;s.tileRanges78={};s.lastTile78=null;
   comparisonLayout(s);
   return true
 }
 return {options,member,change}
})();

;
'use strict';
const Legend78=(()=>{
 function names(s){
   const sources=s.comparing?selectedDocs():[s];
   const rows=sources.map(a=>new Set((a.d.resultVariables||[]).map(v=>v.Variable).filter(Boolean)));
   return rows.length?[...rows[0]].filter(name=>rows.every(set=>set.has(name))):[]
 }
 function close(){document.getElementById('scout78')?.remove()}
 function open(s){
   const button=$('[data-do="scouting78"]');
   if(!button||button.disabled||$('#scout78'))return close();
   const list=names(s);if(!list.length)return;
   const box=document.createElement('div');box.id='scout78';box.setAttribute('role','menu');
   const origin=button.getBoundingClientRect();
   box.style.cssText='position:fixed;z-index:30;max-width:360px;min-width:170px;overflow:auto;padding:3px;border:1px solid #aaa;background:#fff;box-shadow:0 2px 5px #0002;max-height:'+Math.max(60,innerHeight-origin.bottom-20)+'px;top:'+origin.bottom+'px';
   for(const name of list){
     const el=document.createElement('button');el.type='button';el.setAttribute('role','menuitemcheckbox');
     el.setAttribute('aria-checked',String(s.legendVariables78?.includes(name)??false));
     el.style.cssText='display:block;text-align:left;width:100%;padding:5px 9px;white-space:normal;overflow-wrap:anywhere';
     el.textContent=(s.legendVariables78?.includes(name)?'✓　':'　 ')+name;
     el.onclick=()=>{
       close();if(S!==s)return;
       const old=snapshot(s),checked=new Set(s.legendVariables78||[]);
       if(checked.has(name))checked.delete(name);else checked.add(name);
       s.legendVariables78=list.filter(n=>checked.has(n));
       if(!s.comparing)remember(s,old);
       else Curve78.noteView(s,{legendVariables78:old.legendVariables78||[]});
       refresh()
     };
     box.appendChild(el)
   }
   body.appendChild(box);box.style.left=Math.max(0,Math.min(origin.x,innerWidth-box.offsetWidth-6))+'px';box.firstChild.focus()
 }
 function chart(s,q){
   if(q.legend&&s.legendVariables78?.length)q.legendVariables78=s.legendVariables78.slice()
 }
 document.addEventListener('pointerdown',e=>{if(!e.target.closest('#scout78,[data-do="scouting78"]'))close()},true);
 document.addEventListener('keydown',e=>{
   const popup=$('#scout78');if(!popup)return;
   if(e.key==='Escape'){close();$('[data-do="scouting78"]')?.focus()}
   else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
     const all=[...popup.children];all[(all.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)+all.length)%all.length].focus()
   }else return;
   e.preventDefault();e.stopImmediatePropagation()
 },true);
 return {names,open,chart}
})();

;
'use strict';
const lab={tabs,ribbon,table,channelList,refresh,statusText,action,lock};
const isRef=()=>document.body.classList.contains('ref');
const icon=name=>name==='32-compare'?
 '<svg viewBox="0 0 38 38" class="compareIcon78" aria-hidden="true">'+
   '<path stroke="#1f3040" d="M4 5V31H35M9 25C13 25 12.5 9 16 9S19 25 24 25H34"/>'+
   '<path stroke="#008173" d="M9 25H18C22 25 22 15 25 15S28 25 33 25"/>'+
 '</svg>':'<img src="assets/'+name+'.png" alt="">';
const quick=(id,name,title)=>'<button data-do="'+id+'" title="'+title+'">'+icon(name)+'</button>';
const tool=(id,name,label,on=false,disabled=false)=>'<button class="tool'+(on?' on':'')+'" data-do="'+id+'" '+(disabled?'disabled':'')+'>'+icon('32-'+name+(on?'-w':''))+'<span>'+label+'</span></button>';
const band=(name,...elements)=>'<div class="group">'+elements.join('')+'<b>'+name+'</b></div>';
const tiny=(id,name,on=false)=>'<button class="tiny'+(on?' on':'')+'" data-do="'+id+'">'+icon('16-'+name+(on?'-w':''))+'</button>';
const body=document.body;
const main=$('main'),head=$('header'),nav=$('#tabs');
head.insertAdjacentHTML('afterbegin','<div class="brand factory">'+icon('akta-evaluation')+'<span>AKTA</span></div>');
head.insertAdjacentHTML('beforeend','<div class="window factory">'+['minimize','restore','close'].map((name,i)=>quick(['min','max','exit'][i],'button-20'+name+'-20dark',['Minimize','Restore','Close'][i])).join('')+'</div>');
body.insertAdjacentHTML('beforeend','<div id="toast"></div>');
const host=window.chrome?.webview;
$('#project78').addEventListener('click',e=>{
 if(!host)return;
 e.preventDefault();
 if(e.isTrusted && body.classList.contains('browse'))host.postMessage('project78');
});
head.addEventListener('mousedown',e=>{if(isRef()&&e.button===0&&!e.target.closest('button,a'))host?.postMessage('drag')});
head.ondblclick=e=>{if(isRef()&&!e.target.closest('button,a'))host?.postMessage('max')};
let timeout78;
statusText=function(msg,bad=false){
 lab.statusText(msg,bad);
 if(bad&&isRef()){$('#toast').textContent=msg;clearTimeout(timeout78);timeout78=setTimeout(()=>$('#toast').textContent='',6500)}
};
lock=function(on,msg){lab.lock(on,msg);body.classList.toggle('loading',!!busy)};
tabs=function(names=['Home','Curve Style']){
 if(!isRef())return lab.tabs();
 const record=!!S&&!browsing&&!S.comparing&&Record78.available(S);
 const html=names.map(n=>'<button data-tab="'+n+'" class="'+(tab===n?'sel':'')+'">'+n+'</button>').join('')+
 '<span class="spacer"></span>'+(record?quick('runrecord','32-documentation','Run Record'):'')+quick('close','16-close-red','Close Result(s)');
 if(nav.rendered78!==html||!nav.querySelector('[data-do="close"]')){nav.innerHTML=html;nav.rendered78=html}

};
const numBox=(id,v,max,min,step,d)=>'<input id="'+id+'" type="number" value="'+v+'" min="'+min+'" max="'+max+'" step="'+step+'" '+(d?'disabled':'')+'>';
Axis78.listen();
const AxisDock78=(()=>{
 const panel=$('#axesPanel78');
 let doc=null,content='';
 function draw(s){
   const html=controls(s),same=doc===s.d.id;
   if(!same||html!==content){
     const expanded=same&&panel.querySelector('details')?.open,scroll=same?panel.scrollTop:0;
     doc=s.d.id;content=html;
     panel.innerHTML=html;
     if(expanded&&panel.querySelector('details'))panel.querySelector('details').open=true;
     panel.scrollTop=scroll;
     Axis78.tooltips()
   }
   Axis78.sync(s,true)
 }
 panel.addEventListener('toggle',e=>{
   if(e.target.tagName!=='DETAILS')return;
   if(e.target.open)panel.scrollTop=panel.scrollHeight;
   else panel.scrollTop=0
 },true);
 function controls(s){
 let c=primary(s),o=s.o,left=Axis78.left(s);
 const {available,slots}=chartAxisSlots(s);
 const units=[...available].filter(([u,i])=>!slots.includes(i)).map(([u])=>u);
 let inj=injections(s.d,c,o.key);
 const leftPick=pick('leftunit',units.map(u=>[u,u]),left).replace('<select ',units.length?'<select ':'<select disabled ');
 const right='<div class="axisMore78">'+['Right Unit','Secondary Left Unit','Secondary Right Unit'].map((name,j)=>{
  const options=[...available].filter(([u,i])=>u!==left&&(!slots.includes(i)||slots[j]===i));
  return '<label>'+name+pick('right'+j,[[-1,'None'],...options.map(([u,i])=>[i,u])],slots[j])+'</label>'
 }).join('')+'</div>';
 let xlist=[...(c.timeOnly?[]:[['x',c.xunit+' Volume']]),...(c.t?[['t',(c.tunit||'min')+' Time']]:[])];
 if(s.d.format==='csv'&&!s.comparing){
   const axisLabel=u=>u+(/^(?:min|s|sec|h|hr)$/i.test(u)?' Time':/^(?:ml|l|[uµμ]l)$/i.test(u)?' Volume':'');
   xlist=[['x',axisLabel(c.xunit)]];
   const axes=new Set([c.xunit.trim().toLowerCase()]);
   for(const [index] of Visibility78.signals(s,true)){
     const unit=s.d.curves[index].xunit.trim();
     if(!axes.has(unit.toLowerCase())){
       axes.add(unit.toLowerCase());
       xlist.push(['csv-'+index,axisLabel(unit)])
     }
   }
 }
 const xPick=pick('key',xlist,o.key);
 const atInj=s.zeroPhase==null&&!s.zeroDisabled&&inj.length&&s.offset===inj[s.inj||0];
 const active=s.show.some((v,i)=>v&&s.d.curves[i].kind==='signal');
 const useInj=active&&inj.some(finite);
 const select=pick('injN',inj.map((q,j)=>[j,j+1]),s.inj||0).replace('<select ',useInj&&atInj?'<select ':'<select disabled ');
 const start=Axis78.firstFraction(s);
 const hint=finite(start)?'Show the curve from the first collected fraction ('+short(start-s.offset)+' '+s.unit+').':'No collected fraction on this axis.';
 const crop=s.comparing||s.tile||s.tile78||s.compare?'':'<label class="mult" title="'+esc(hint)+'"><input type="checkbox" id="firstFraction78" '+(s.axis78?.firstFraction?'checked ':'')+(Axis78.fractionEnabled(s)?'':'disabled')+'>Start at First Fraction</label>';
 const choose='<div class="origins78"><div><label class="mult" title="Set retention to zero at selected injection."><input type="checkbox" id="zeroInj" '+(atInj?'checked ':'')+(useInj?'':'disabled')+'>Zero at Injection</label>'+select.replace('<select ','<select aria-label="Injection number" ')+'</div>'+crop+'</div>';
 const scale=(x,selector)=>{
   const axis=x?'X':'Y',name=axis+'-Axis';
   return '<section class="scale78"><div class="scaleHead78">'+
     '<label for="'+(x?'key':'leftunit')+'">'+name+'</label>'+selector+
     tool('axisAuto'+axis,x?'horizontal-default':'vertical-default','Default',Axis78.automatic(s,x),!Axis78.enabled(s,x))+
     '</div><div class="scaleRange78">'+Axis78.field(s,x?'xl':'yb','Min')+
     Axis78.field(s,x?'xr':'yt','Max')+'</div>'+(x?choose:'')+'</section>'
 };
 const additional=s.comparing?'':'<div class="fitRow78"><details><summary>Additional Y-axes</summary>'+
   right+tool('fitRight78','fit-to-chart','Auto Fit')+'</details></div>';
 return scale(true,xPick)+scale(false,leftPick)+additional
 }
 return {draw}
})();
function phaseItems(s){
 return typeof chartEvents==='function'?chartEvents(s).phases:[]
}
function resetButton78(command,disabled){
 const label=command==='clear'?en78.TooltipDescriptionForClearDataPoints:
   command==='full'?'Reset view':'Reset integration and detect peaks again';
 return '<button class="resetMini78" data-do="'+command+'" title="'+label+'" aria-label="'+label+'"'+
   (disabled?' disabled':'')+'><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 8a6.7 6.7 0 1 1 .7 5.1M3.5 3.2V8h4.8"/></svg></button>'
}
function panButton78(s){
 const on=s.pan78===true;
 return '<button class="tool'+(on?' on':'')+'" data-do="pan78" aria-pressed="'+on+'" title="Drag to pan the chart">'+
   '<svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
     '<path d="M16 4V28M12 8L16 4L20 8M12 24L16 28L20 24"/>'+
     '<path class="panArrow78" stroke="'+(on?'currentColor':'#008173')+'" d="M4 16H28M8 12L4 16L8 20M24 12L28 16L24 20"/>'+
   '</svg><span>Pan</span></button>'
}
function boxPeakButton78(s){
 const on=s.tool==='add';
 return '<button class="tool'+(on?' on':'')+'" data-do="add" title="Draw a box to integrate one peak" aria-pressed="'+on+'" '+(canBoxPeak78(s)?'':'disabled')+'>'+
   '<svg viewBox="0 0 32 32" aria-hidden="true">'+
     '<path d="M15 24H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h19a1 1 0 0 1 1 1v9" stroke-dasharray="3 3"/>'+
     '<path stroke="'+(on?'currentColor':'#008173')+'" stroke-width="2.1" d="M6 19c4 0 4-10 7-10s3 10 6 10"/>'+
     '<path fill="currentColor" stroke-width="1" d="M20 17l10 5-4.5 1.1 3.2 5.1-2.3 1.4-3.1-5.2-2.8 3.5z"/>'+
   '</svg><span>Find Peak</span></button>'
}
function peakBands78(s){
 if(s.comparing||s.peakOff)return '';
 const missing=!!s.out?.meta?.missingBaseline78;
 return band(en78.RibbonGroupPeakLimits,boxPeakButton78(s),
    tool('dragSnap78','fractions','Snap Edges',snapDrag78(s),!canSnapDrag78(s)))+
  band(en78.RibbonGroupFilterPeaks,'<label class="value">'+en78.ShowPeaks+'<span class="integer78">'+numBox('top',s.filterJob78?.top??s.o.top,en78.MaxPeaks,1,1,missing)+
    '<i aria-hidden="true"><svg width="7" height="4" viewBox="0 0 7 4"><path fill="none" stroke="currentColor" d="M0.5 3.5L3.5 0.5 6.5 3.5"/></svg></i>'+
    '<i aria-hidden="true"><svg width="7" height="4" viewBox="0 0 7 4"><path fill="none" stroke="currentColor" d="M0.5 0.5L3.5 3.5 6.5 0.5"/></svg></i></span></label>',
    resetButton78('reset',!missing&&s.isDefault===true&&!s.out?.peakSet78))
}
ribbon=function(){
 if(!isRef())return lab.ribbon();if(!S)return;
 const s=S;
 AxisDock78.draw(s);
 let data=band('Data Points',tool('marker','data-points','Data Points',s.tool==='marker',!!(s.comparing&&(s.dx||s.tile))),resetButton78('clear',!pointsVisible(s)));
 let html='';
 if(tab==='Home'&&!s.comparing&&!s.peakOff&&s.filterJob78){
   const input=s.filterJob78.input,reset=$('#ribbon [data-do=reset]');
   if(input.isConnected&&input===$('#top')&&reset){
     reset.disabled=s.isDefault===true&&!s.out?.peakSet78&&!s.out?.meta?.missingBaseline78;
     const active=s.tool==='marker',marker=$('#ribbon [data-do=marker]');
     if(marker.classList.contains('on')!==active){
       marker.classList.toggle('on',active);
       marker.querySelector('img').src='assets/32-data-points'+(active?'-w':'')+'.png'
     }
     $('#ribbon [data-do=clear]').disabled=!pointsVisible(s);
     return
   }
 }
 if(tab==='Home'){
  html=band('Copy to Clipboard',tool('presentation','presentation','Presentation'),tool('copy','window','Window'))+
   band('Export',tool('exportdata','export','Export CSV'),Figure78.button(s))+
   band('Zoom',s.tile?tool('fit','fit-to-chart','Fit to Chart',Axis78.tileFit(s),!Axis78.enabled(s,false)):
     tool('fitLeft78','fit-to-chart','Auto Fit'),panButton78(s),resetButton78('full',!s.zoom.length))+
   data+peakBands78(s)+band('Show In Chart',tool('setMarks','method-marks','Method Marks',s.setMarks,typeof chartEvents!=='function'||!chartEvents(s).marks.length),tool('phases','phases','Phases',s.phases,!phaseItems(s).length))+
   band('Show in Legend','<div class="legendStack78"><label for="legpos">Legend</label>'+
     pick('legpos',[['None','None'],['Right','Right'],['Top','Top']],s.legend?(s.legpos||'Right'):'None').replace('<select ','<select aria-label="Location" title="Location" ')+
     btn('curveName','Curve Name',null,s.curveName!==false)+btn('resultName','Result Name',null,s.resultName)+'</div>',tool('scouting78','scouting-variables','Scouting Variables',false,!Legend78.names(s).length))+
   band('Results',
     s.comparing?'':tool('compareFrom78','compare','Compare'),
     tool('close','close-red','Close Result(s)'))
 }else if(tab==='Curve Style')html=CurveStyle78.html(s);
 $('#ribbon').className=tab==='Curve Style'?'styleTab78':'chartview';
 one('#ribbon',html);
 if(tab==='Curve Style')CurveStyle78.bind(s);else Axis78.syncFit(s);
 const snapDrag=$('#ribbon [data-do="dragSnap78"]');
 if(snapDrag){
   snapDrag.setAttribute('aria-pressed',String(snapDrag78(s)));
   snapDrag.title='Snap detected and dragged peak limits to fraction boundaries';
 }
};
channelList=function(){
 if(!isRef()){main.classList.remove('nopeaks');return lab.channelList()}
 let s=S,o=s.o;
 const indices=Visibility78.signals(s);
 const arrow='<svg width="14" height="8" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" d="'+
   (s.more?'M2 6L7 1.5 12 6':'M2 2L7 6.5 12 2')+'"/></svg>';
 one('#channels',indices.map(([i,defaultRow])=>{
  const q=s.d.curves[i];
  if(!s.more&&!defaultRow)return '';
  return '<div><button class="dot" data-do="toggle:'+i+'"><i style="background:'+(s.show[i]?color(s,i):'#e8e8e8')+'"></i></button>'+
   '<button class="channel" data-do="style:'+i+'" title="'+esc(q.name)+'">'+esc(q.name)+'</button><button class="fx '+(o.channel===i&&!s.peakOff&&s.fill?'current':'')+'" '+(s.show[i]?'':'hidden disabled ')+'title="'+esc(en78.TooltipDescriptionForPeakIntegration)+'" data-do="integrate:'+i+'">'+icon('16-integrate')+'</button></div>'
 }).join('')+'<button class="expanders" data-do="more" aria-expanded="'+!!s.more+'" aria-label="Curve Selection">'+arrow+'</button>');
 if(s.out?.meta?.missingBaseline78){
   const fx=$('#channels [data-do="integrate:'+o.channel+'"]');
   if(fx)fx.disabled=true
 }
};
function peakName(p,i){
 if(p.name)return p.name;let name='';
 do{name=String.fromCharCode(65+(i%26))+name;i=Math.floor(i/26)-1}while(i>=0);
 return 'Peak '+name
}
table=function(){
 if(!isRef())return lab.table();
 if(pointsVisible(S)){PeakTable78.reserve(S);return pointTable(S)}
 return PeakTable78.draw(S)
};
refresh=function(){
 Visibility78.update(S);
 if(S&&isRef())PaneResize78.sync(S);
 if(S&&isRef())Axis78.reconcile(S);
 lab.refresh();
};
function closeMenus(){if(typeof Curve78!=='undefined')Curve78.cancel();$('#context78')?.remove();$('#menu78')?.remove()}

const ResultDividers78=(()=>{
 let grid,ratios,dragging,frame=0;
 function measure(){
   const style=getComputedStyle(grid);
   const gap=parseFloat(style.columnGap);
   const total=grid.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-2*gap;
   const min=[Math.min(120,total*.22),Math.min(245,total*.39),Math.min(172,total*.32)];
   return {total,min}
 }
 function layout(){
   if(!grid?.clientWidth||grid.children.length!==5)return;
   const {total,min}=measure();
   const panes=grid.children;
   let left,right;
   if(ratios){
     left=Math.max(min[0],Math.min(total-min[1]-min[2],ratios[0]*total));
     right=Math.max(min[2],Math.min(total-left-min[1],ratios[1]*total));
     grid.style.gridTemplateColumns=left+'px minmax(0,1fr) '+right+'px'
   }else{
     grid.style.removeProperty('grid-template-columns');
     left=panes[0].getBoundingClientRect().width;
     right=panes[2].getBoundingClientRect().width
   }
   for(const [i,amount,other] of [[0,left,right],[1,right,left]]){
     const grip=panes[i+3];
     grip.setAttribute('aria-valuemin',Math.round(min[2*i]));
     grip.setAttribute('aria-valuemax',Math.round(total-other-min[1]));
     grip.setAttribute('aria-valuenow',Math.round(amount));
     grip.setAttribute('aria-valuetext',Math.round(amount)+' px')
   }
 }
 function start(i){
   const {total,min}=measure(),c=grid.children;
   return {i,total,min,before:ratios,widths:[c[0].getBoundingClientRect().width,c[2].getBoundingClientRect().width]}
 }
 function adjust(d,delta){
   const {i,total,min,widths}=d,values=widths.slice();
   values[i]=Math.max(min[i*2],Math.min(total-widths[1-i]-min[1],widths[i]+(i?-delta:delta)));
   ratios=values.map(v=>v/total);
   if(!frame)frame=requestAnimationFrame(()=>{frame=0;layout()})
 }
 function end(cancel){
   const d=dragging;if(!d)return;
   dragging=null;
   if(cancel)ratios=d.before;
   if(frame)cancelAnimationFrame(frame);frame=0;
   if(d.grip.hasPointerCapture(d.id))d.grip.releasePointerCapture(d.id);
   d.grip.classList.remove('moving78');grid.classList.remove('resizing78');
   layout()
 }
 function attach(container){
   if(!grid){
     grid=container;
     new ResizeObserver(()=>{if(grid.children.length===5)layout()}).observe(grid)
   }
   if(dragging){dragging=null;grid.classList.remove('resizing78')}
   for(const i of [0,1]){
     const grip=document.createElement('div');
     grip.className='split78 resultGrip78';grip.tabIndex=0;
     grip.setAttribute('role','separator');grip.setAttribute('aria-orientation','vertical');
     grip.setAttribute('aria-label',i?'Preview width':'Folders width');
     grip.style.gridColumn=i?'3':'2';
     grip.onpointerdown=e=>{
       if(dragging||!e.isPrimary||e.button!==0)return;
       e.preventDefault();grip.focus({preventScroll:true});
       dragging={...start(i),grip,id:e.pointerId,x:e.clientX};
       grip.setPointerCapture(e.pointerId);
       grip.classList.add('moving78');grid.classList.add('resizing78')
     };
     grip.onpointermove=e=>{
       if(dragging?.id===e.pointerId)adjust(dragging,e.clientX-dragging.x)
     };
     grip.onpointerup=e=>{
       if(dragging?.id===e.pointerId){adjust(dragging,e.clientX-dragging.x);end(false)}
     };
     grip.onpointercancel=grip.onlostpointercapture=e=>{if(dragging?.id===e.pointerId)end(true)};
     grip.onkeydown=e=>{
       if(!['ArrowLeft','ArrowRight'].includes(e.key)||dragging)return;
       e.preventDefault();e.stopPropagation();
       adjust(start(i),(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?1:8))
     };
     grid.append(grip)
   }
   layout()
 }
 window.addEventListener('keydown',e=>{
   if(dragging&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();end(true)}
 },true);
 window.addEventListener('blur',()=>end(true));
 return {attach}
})();

const PaneResize78=(()=>{
 const right=$('#paneRight78'),bottom=$('#paneBottom78'),side=$('#curvesPanel78'),panel=$('#table');
 let active=null;
 function prop(bar){return bar===right?'--right78':'--bottom78'}
 function paint(bar,v){
   if(finite(v)&&v>0)main.style.setProperty(prop(bar),v+'px');
   else main.style.removeProperty(prop(bar))
 }
 function sync(s){
   if(active&&active.s!==s)end(false);
   if(!active){
     const extra=Math.min(3,s.right?.length||0);
     const margin=s.legend&&s.legpos!=='Top'?253:90;
     main.style.setProperty('--minPlotWidth78',Math.max(410,margin+60*extra+90)+'px');
     paint(right,s.paneRight78);paint(bottom,s.paneBottom78);RightStack78.sync(s)
   }
 }
 function measure(bar){
   const vertical=bar===right;
   const start=vertical?side.offsetWidth:panel.offsetHeight;
   const min=vertical?184:48;
   const minW=parseFloat(main.style.getPropertyValue('--minPlotWidth78'))||410;
   const max=Math.max(min,start+(vertical?graph.clientWidth-minW:graph.clientHeight-178));
   return {bar,vertical,start,min,max,s:S,key:bar.id}
 }
 function limits(d,n){return Math.max(d.min,Math.min(d.max,Math.round(n)))}
 function commit(d){
   const {s,key,vertical,start,value}=d;
   if(!finite(value)||value===start||s!==S)return false;
   const old={[key]:s[key]};
   if(!vertical){old.table=s.table;s.table=0}
   if(s.comparing)Curve78.noteView(s,old);else remember(s,{viewOnly78:old});
   s[key]=value;return true
 }
 function apply(d){
   if(!d.vertical)main.classList.remove('smalltable','bigtable');
   paint(d.bar,d.value)
 }
 function move(e){
   const d=active;
   if(!d||d.id!==e.pointerId)return;
   const delta=d.origin-(d.vertical?e.clientX:e.clientY);
   if(!d.moved&&Math.abs(delta)<1)return;
   d.moved=true;
   const value=limits(d,d.start+delta);
   if(value===d.value)return;
   d.value=value;
   if(!d.frame)d.frame=requestAnimationFrame(()=>{
     d.frame=0;
     if(active===d&&S===d.s)apply(d)
   })
 }
 function end(save){
   const d=active;if(!d)return;
   active=null;
   if(d.frame)cancelAnimationFrame(d.frame);
   if(d.bar.hasPointerCapture(d.id))d.bar.releasePointerCapture(d.id);
   d.bar.classList.remove('moving78');delete main.dataset.resize78;
   main.style.removeProperty('--resizeCursor78');
   if(S!==d.s||!d.moved)return;
   if(save&&commit(d))apply(d);
   else{
     paint(d.bar,S[d.key]);
     main.classList.toggle('smalltable',S.table===1);
     main.classList.toggle('bigtable',S.table===2)
   }
   if(!S.tile&&!browsing)draw()
 }
 function ready(){return S&&!browsing&&!drag&&!edge78&&!S.pendingPeak78&&!active}
 for(const bar of [right,bottom]){
   bar.onpointerdown=e=>{
     if(e.button!==0||!e.isPrimary||!ready())return;
     e.preventDefault();closeMenus();cancelChartClicks();Pointer78.leave();
     const d=measure(bar);
     d.id=e.pointerId;d.origin=d.vertical?e.clientX:e.clientY;
     bar.setPointerCapture(d.id);
     active=d;main.dataset.resize78=d.key;
     main.style.setProperty('--resizeCursor78',d.vertical?'col-resize':'row-resize');
     bar.classList.add('moving78')
   };
   bar.onpointermove=move;
   bar.onpointerup=e=>{if(active?.id===e.pointerId){move(e);end(true)}};
   bar.onlostpointercapture=bar.onpointercancel=e=>{if(active?.id===e.pointerId)end(false)};
   bar.onkeydown=e=>{
     if(!ready())return;
     const d=measure(bar);
     const step=e.shiftKey?1:8;
     const n=(d.vertical?{ArrowLeft:step,ArrowRight:-step}:{ArrowUp:step,ArrowDown:-step})[e.key];
     if(!n)return;
     e.preventDefault();e.stopPropagation();d.value=limits(d,d.start+n);
     if(commit(d))apply(d)
   }
 }
 window.addEventListener('keydown',e=>{
   if(active&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();end(false)}
 },true);
 window.addEventListener('blur',()=>end(false));
 window.addEventListener('resize',()=>end(false));
 new ResizeObserver(()=>{
   if(!S||browsing)return;
   for(const bar of [right,bottom]){
     if(!bar.getClientRects().length)continue;
     const d=measure(bar);
     bar.setAttribute('aria-valuemin',Math.min(d.min,d.start));
     bar.setAttribute('aria-valuemax',d.max);
     bar.setAttribute('aria-valuenow',d.start);
     bar.setAttribute('aria-valuetext',d.start+' px')
   }
 }).observe(graph);
 return {sync}
})();

;
'use strict';
const Copy78=(()=>{
 let last='copy',lastRatio=null;
 const ratios=new Map(['16:9','16:10','4:3','3:2','2:1','1:1','3:4','9:16'].map(name=>{
   const [x,y]=name.split(':').map(Number),step=1920/Math.max(x,y);
   return [name,[x*step,y*step]]
 }));
 let feedback;
 const presentation=k=>k==='presentation'||k==='Large';
 const flow=s=>typeof Flow78!=='undefined'&&Flow78.visible()&&s===S;
 function flash(s){
   const node=flow(s)?document.querySelector('#flow78 .flowOutput .flowPlot'):document.getElementById('plot');
   if(!node?.animate)return;
   feedback?.cancel();
   const border=document.createElement('div');
   border.className='copyBorder78';border.setAttribute('aria-hidden','true');
   border.style.cssText='position:absolute;inset:0;border:3px solid white;z-index:5;pointer-events:none';
   node.append(border);
   feedback=border.animate([{borderColor:'white'},{borderColor:'cornflowerblue'}],
      {duration:500,iterations:2,direction:'alternate',easing:'linear'});
   feedback.onfinish=feedback.oncancel=()=>border.remove()
 }
 function customSize(key){
   const m=typeof key==='string'&&/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(key);
   if(!m)return null;
   const x=Number(m[1]),y=Number(m[2]);
   if(!(x>0&&y>0&&x<=1000000&&y<=1000000))return null;
   const k=1920/Math.max(x,y);
   const w=Math.round(x*k),h=Math.round(y*k);
   return w>=480&&h>=480?[w,h]:null
 }
 function ratioKey(x,y){
   const key=Number(x)+':'+Number(y);
   if(!customSize(key))throw Error(Locale78.text('Choose a ratio from 1:4 to 4:1.'));
   return key
 }
 function ratioFields(id){
   return '<div class="ratioFields78"><input id="'+id+'W" type="number" aria-label="Ratio width" step="any" min="0" max="1000000" required><span>:</span>'+
     '<input id="'+id+'H" type="number" aria-label="Ratio height" step="any" min="0" max="1000000" required></div>'
 }
 function ratioEditor(node,key){
   const [w,h]=node.querySelectorAll('input');
   [w.value,h.value]=(customSize(key)?key:'16:9').split(':');
   return ()=>ratioKey(w.value,h.value)
 }
 function customDialog(s){
   modal('Custom ratio','<form id="ratio78"><div class="line"><span>Width / Height</span>'+
     ratioFields('copyRatio78')+'</div><output></output><div class="ratioButtons78">'+
     '<button type="button" data-do="dismiss">Cancel</button><button type="submit">Copy</button></div></form>');
   const panel=$('#dialog'),form=$('#ratio78'),button=form.querySelector('[type=submit]'),note=form.querySelector('output');
   const read=ratioEditor(form,s.presentation78||lastRatio);
   const render=()=>{
     try{note.textContent=customSize(read()).join(' × ')+' px';button.disabled=false}
     catch(e){note.textContent=e.message;button.disabled=true}
   };
   form.oninput=render;render();form.querySelector('input').select();
   form.onsubmit=async e=>{
     e.preventDefault();if(button.disabled||s!==S)return;
     try{
       button.disabled=true;
       await copy(s,'presentation',true,read());
       if(form.isConnected)panel.close()
     }catch(err){note.textContent=err.message;button.disabled=false}
   }
 }
 function size(s,kind,control,ratio=null){
   if(presentation(kind)){
     if(ratios.has(ratio))return [...ratios.get(ratio)];
     const custom=customSize(ratio);if(custom)return custom;
     const value=Number(s?.d?.systemDpi);
     const dpi=Number.isFinite(value)&&value>0?value:96;
     const y=Number(s?.d?.systemDpiY);
     return [Math.trunc(200*(Number.isFinite(y)&&y>0?y:dpi)/25.4),Math.trunc(112.5*dpi/25.4)]
   }
   const node=control||graph;
   return [node.clientWidth,node.clientHeight]
 }
 const canvas=(w,h)=>{
   if(w<1||h<1||w>32767||h>32767||w*h>48000000)throw Error('图像超出浏览器的复制尺寸范围。');
   const cv=document.createElement('canvas');cv.width=w;cv.height=h;return cv
 };
 function png(cv){
   return new Promise((yes,no)=>cv.toBlob(b=>b?yes(b):no(Error('无法生成图像。')),'image/png'))
 }
 async function zoomIcon(){
   const icon=new Image();icon.src='assets/zoomstate-copy.png';await icon.decode();return icon
 }
 async function tiles(s){
   const grid=document.getElementById('tile78');
   const cells=[...(grid?.querySelectorAll('canvas')||[])];
   if(!cells.length)throw Error('没有可复制的平铺图。');
   if(!grid.isConnected||cells.some(c=>!c.isConnected))throw Error('平铺视图已改变，请重新复制。');
   const box=grid.getBoundingClientRect(),items=cells.map(cv=>{
     const a=cv.getBoundingClientRect();
     const x=a.left-box.left+grid.scrollLeft-grid.clientLeft;
     const y=a.top-box.top+grid.scrollTop-grid.clientTop;
     return {cv,x,y,w:a.width,h:a.height}
   });
   const w=Math.round(Math.max(...items.map(a=>a.x+a.w)));
   const h=Math.round(Math.max(...items.map(a=>a.y+a.h)));
   const out=canvas(w,h),g=out.getContext('2d');
   g.fillStyle='#fff';g.fillRect(0,0,w,h);
   for(const {cv,x,y,w,h} of items){
     g.drawImage(cv,Math.round(x),Math.round(y),Math.round(x+w)-Math.round(x),Math.round(y+h)-Math.round(y))
   }
   const zoomed=items.filter(({cv})=>s.zoom?.length||Number(cv.dataset.depth78)>0);
   if(zoomed.length){
     const icon=await zoomIcon();
     for(const {cv,x,y} of zoomed){
       const a=cv.tileBox78;
       if(a)g.drawImage(icon,Math.trunc(x+a[0]+a[2]-20),Math.trunc(y+a[1]-icon.height+3))
     }
   }
   return png(out)
 }
 async function build(s,kind,ratio=null){
   if(!s)throw Error('请先打开结果。');
   const large=presentation(kind);
   if(flow(s)){
     const source=document.getElementById('flowResult');
     if(!source?.width||!source?.height)throw Error('没有可复制的结果图。');
     const [w,h]=size(s,kind,source,ratio);
     if(!large&&source.width===w&&source.height===h)return png(source);
     const out=canvas(w,h);
     if(large&&customSize(ratio))out.copyScale78=2;
     Flow78.renderCopy(out,large);
     return png(out)
   }
   if(s.comparing&&s.tile){
     if(large)throw Error('平铺视图只支持 Window。');
     return tiles(s)
   }
   const [w,h]=size(s,kind,null,ratio);
   if(!(w>=120&&h>=95))throw Error('色谱窗口过小。');
   const out=canvas(w,h);
   if(large){
     if(customSize(ratio))out.copyScale78=2;
     draw(out,s)
   }else out.getContext('2d').drawImage(graph,0,0,w,h);
   return png(out)
 }
 async function copy(s,kind,remember=true,ratio=null){
   if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')throw Error('浏览器未提供图片剪贴板。');
   if(!flow(s)&&s?.comparing&&s.tile&&presentation(kind))throw Error('平铺视图只支持 Window。');
   const payload=build(s,kind,ratio);
   await navigator.clipboard.write([new ClipboardItem({'image/png':payload})]);
   if(remember){
     last=presentation(kind)?'presentation':'copy';
     if(last==='presentation'){lastRatio=ratio;s.presentation78=ratio}
   }
   if(s===S)flash(s)
 }
 function choose(s,event){
   if(!s||!flow(s)&&s.comparing&&s.tile)return;
   const origin=event?.target?.closest('button')||document.querySelector('#ribbon [data-do=presentation]');
   const anchor=origin?.getBoundingClientRect();
   closeMenus();
   const pop=document.createElement('div');
   pop.id='context78';pop.className='ratioMenu78';
   pop.setAttribute('role','menu');pop.setAttribute('aria-label','Presentation');
   const current=s.presentation78||lastRatio;
   for(const [name,[w,h]] of ratios){
     const button=document.createElement('button');
     button.type='button';button.dataset.ratio78=name;
     button.setAttribute('role','menuitemradio');button.setAttribute('aria-checked',String(name===current));
     button.innerHTML='<span class="aspect78"><i style="width:'+w/105+'px;height:'+h/105+'px"></i></span>'+
        '<span>'+name+'</span><small>'+w+' × '+h+'</small>';
     button.onclick=()=>{
       pop.remove();
       if(s===S)copy(s,'presentation',true,name).catch(showError)
     };
     pop.append(button)
   }
   const extra=document.createElement('button');
   extra.type='button';extra.dataset.ratio78='custom';
   extra.setAttribute('role','menuitemradio');
   extra.setAttribute('aria-checked',String(!!customSize(current)&&!ratios.has(current)));
   extra.innerHTML='<span class="aspect78">⋯</span><span>Custom…</span>';
   extra.onclick=()=>{pop.remove();if(s===S)customDialog(s)};
   pop.append(extra);
   pop.onkeydown=e=>{
     const buttons=[...pop.children],n=buttons.length,i=buttons.indexOf(e.target);
     if(e.key==='Escape'){pop.remove();origin?.focus();e.preventDefault();e.stopPropagation();return}
     if(e.key==='Tab'){pop.remove();return}
     if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
     e.stopPropagation();e.preventDefault();
     buttons[e.key==='Home'?0:e.key==='End'?n-1:(i+(e.key==='ArrowDown'?1:-1)+n)%n].focus()
   };
   document.body.append(pop);
   const box=pop.getBoundingClientRect();
   pop.style.left=Math.max(2,Math.min(anchor?.left??8,innerWidth-box.width-4))+'px';
   const bottom=anchor?.bottom??96;
   pop.style.top=Math.max(2,bottom+box.height<=innerHeight?bottom:Math.min(innerHeight-box.height-4,(anchor?.top??bottom)-box.height))+'px';
   (pop.querySelector('[aria-checked=true]')||pop.firstElementChild).focus({preventScroll:true})
 }
 function shortcut(s){
   return copy(s,!flow(s)&&s.comparing&&s.tile?'copy':last,false,s.presentation78||lastRatio)
 }
 return {size,build,copy,choose,shortcut,customSize,ratioFields,ratioEditor,formats:()=>[...ratios.keys()]}
})();
if(typeof module!=='undefined')module.exports=Copy78;

;
'use strict';
function menuItem(id,src,text,enable=true){
 return '<button data-do="'+id+'" '+(enable?'':'disabled')+'>'+icon('16-'+src)+text+'</button>'
}
const pointArea78=(()=>{
 const grids=new WeakMap(),F=Math.fround;
 function grid(s){
   const base=s.base,c=primary(s),xs=c[s.o.key],meta=s.out?.meta;
   if(!base||!meta||meta.missingBaseline78||!base.x?.length)return null;
   if(grids.has(base))return grids.get(base);
   let net,at,step;
   if(base.pointGrid78){
     const g=base.pointGrid78;
     net=new Float32Array(decode64(g.net).buffer);
     step=g.step;
     at=x=>Math.ceil((x-g.start)/step-.5)
   }else{
     const zero=s.o.mode==='zero'&&base.x.length===2;
     const bx=zero?xs:base.x,n=bx.length;
     if(n<2||!xs?.length)return null;
     const first=nearest(xs,bx[0]);
     step=F(meta.distance??((bx[n-1]-bx[0])/(n-1)));
     if(!(step>0)||first+n>xs.length)return null;
     net=new Float32Array(n);
     for(let i=0;i<n;i++){
       if(Math.abs(xs[first+i]-bx[i])>step*.051||
          Math.abs(bx[i]-bx[0]-i*step)>step*.1)return null;
       const y=c.y[first+i],background=zero?0:base.y[i];
       if(!finite(y)||!finite(background))return null;
       net[i]=F(y)-F(background)
     }
     at=x=>{
       if(x<bx[0]-step/2||x>bx[n-1]+step/2)return -1;
       const j=lower(bx,x);
       return j===n||j>0&&x-bx[j-1]<=bx[j]-x?j-1:j
     }
   }
   if(net.length<2||!(step>0))return null;
   const result={net,at,step};
   grids.set(base,result);
   return result
 }
 return (view,owner,c,a,b)=>{
   if(!finite(a)||!finite(b)||c!==primary(owner))return null;
   const s=view.comparing?docs.find(item=>item.d.id===owner.d.id):owner;
   if(!s||s.o.channel!==owner.o.channel||s.o.key!==owner.o.key)return null;
   const g=grid(s);
   if(!g)return null;
   const l=g.at(a),r=g.at(b);
   if(!Number.isInteger(l)||!Number.isInteger(r)||l<0||r>=g.net.length||l>=r)return null;
   let match;
   for(const p of s.out.peaks){
     if(g.at(p.left)!==l||g.at(p.right)!==r)continue;
     if(match)return null;
     match=p
   }
   return match?match.area:ChartRules.intervalArea(g.net,l,r,g.step)
 }
})();
function pointTable(s,preview=null){
 const [a,b]=preview??s.marks,offset=s.offset;
 const f=n=>fmt(n,2);
 if(!preview)one('#thead','<button data-do="collapse"><i class="tri"></i></button><strong>Data Points Table</strong><span class="spacer"></span>');
 const areaUnit=PeakTable78.unitFor(s,'area');
 const numeric=[0,1,2,4,5,6,7,8,9,10];
 const columns=['X₁','X₂','Delta X','Curve','Area','Y₁','Y₂','Y min','Y max','Y mean','Y(max-min)','Y unit'];
 const rows=[],swatches=[];
 function addRow(c,key,curveOffset,result,co,owner=s,shift=0,dy=0){
   swatches.push(co);
   const r=ChartRules.read(c[key],c.y,a,b,{offset,curveOffset});
   const unit=c.unit;
   const area=pointArea78(s,owner,c,a-shift,b-shift);
   const row=[f(r.x1),f(r.x2),f(r.dx),c.name,PeakTable78.formatted(area,'sig'),...[r.y1,r.y2,r.min,r.max,r.mean].map(v=>f(finite(v)?v+dy:v)),f(r.range),unit];
   if(s.comparing)row.push(result);
   rows.push(row)
 }
 if(s.comparing){
   columns.push('Result name');
   for(const {q,dx,co,dy} of s.layouts||[])addRow(primary(q),q.o.key,offset-dx,q.d.resultName||q.d.name,co,q,dx,s.align78?dy:0)
 }else{
   s.d.curves.forEach((c,i)=>{
     if(s.show[i]&&c.kind==='signal'&&c[s.o.key]&&c.chrom===primary(s).chrom)addRow(c,s.o.key,offset,null,color(s,i))
   })
 }
 if(preview){
   const body=$('#rows .pointRows78 tbody');
   if(body&&body.rows.length===rows.length){
     rows.forEach((values,i)=>{
       const cells=body.rows[i].cells;
       for(const j of numeric)if(cells[j].textContent!==values[j])cells[j].textContent=values[j]
     });
     return
   }
   return pointTable(s)
 }
 one('#rows',dataTable(columns,rows));
 if(typeof document.querySelectorAll!=='function')return;
 const table=$('#rows table');table.className='pointRows78';
 table.querySelectorAll('th').forEach((th,i)=>{
   if(i===4){
     th.dataset.copy='Area ('+areaUnit+')';
     th.insertAdjacentHTML('beforeend','<br><small>'+esc(areaUnit)+'</small>')
   }
   if(i<3){th.dataset.copy=columns[i].replace('₁','1').replace('₂','2')+' ('+s.unit+')';th.insertAdjacentHTML('beforeend','<br><small>'+esc(s.unit)+'</small>')}
 });
 table.querySelectorAll('tbody tr').forEach((tr,i)=>{
   tr.dataset.point=i;
   for(const j of numeric)tr.cells[j].className='num';
   const dot=document.createElement('i');dot.style.background=swatches[i];tr.cells[3].prepend(dot);
   tr.onmousedown=e=>{
     if(e.button===2&&tr.classList.contains('chosen'))return;
     if(!e.ctrlKey)table.querySelectorAll('tr.chosen').forEach(row=>row.classList.remove('chosen'));
     tr.classList.toggle('chosen')
   }
 })
}
async function copyTable(selected){
 const field=c=>{
   const v=c.dataset.copy??c.querySelector('input')?.value??c.textContent??'';
   return /["\t\r\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v
 };
 const lines=[];
 for(const tr of document.querySelectorAll('#rows tr')){
   if(tr.hidden||selected&&!tr.closest('thead')&&!tr.classList.contains('chosen'))continue;
   const peak=!!tr.closest('table.peaks78');
   const cells=[...tr.cells].filter(c=>!c.hidden&&(!peak||c.hasAttribute('data-column')));
   if(cells.length)lines.push(cells.map(field).join('\t'))
 }
 await navigator.clipboard.writeText(lines.join('\r\n'))
}
function refContext(e){
 if(!S||!isRef()||!e.target.closest('#plot,#rows'))return;
 e.preventDefault();closeMenus();
 if(pointsVisible(S)){
   if(!e.target.closest('#rows'))return;
   const pop=document.createElement('div');pop.id='context78';
   pop.innerHTML=menuItem('copyrows','copy','Copy Row(s)',!!$('#rows tr.chosen'))+menuItem('copytable','copy','Copy Table');
   pop.style.left=Math.min(e.clientX,innerWidth-165)+'px';pop.style.top=Math.min(e.clientY,innerHeight-65)+'px';body.append(pop);
   return
 }
 const ps=S.out?.peaks||[],k=e.target.closest('tr[data-do]')?.dataset.do;
 if(e.target.closest('#plot')){
   if(S.comparing||e.target!==graph||!rect)return;
   const h=hit(e.offsetX,e.offsetY);
   if(!h)return;
   const i=h.kind==='edge'?h.i:peakUnderPointer(S,rect.inv(e.offsetX),e.offsetY);
   if(i<0)return;
   if(!S.sel.includes(i))selectPeak(i,false)
 }else if(k){
   const i=Number(k.split(':')[1]);
   if(!S.sel.includes(i))selectPeak(i,false)
 }
 const a=ps[S.sel[0]],{exclude:single,join,split}=PeakTable78.menu(S);
 let pop=document.createElement('div');pop.id='context78';
 pop.innerHTML=(k?menuItem('copyrows','copy','Copy Row(s)',!!a)+menuItem('copytable','copy','Copy Table'):'')+menuItem('exclude','cut','Exclude',single)+menuItem('join','include','Join',join)+menuItem('split','split','Split',split);
 pop.style.left=Math.min(e.clientX,innerWidth-165)+'px';pop.style.top=Math.min(e.clientY,innerHeight-100)+'px';body.append(pop)
}
async function clipboardPlot(kind){
 return Copy78.copy(S,kind)
}
action=async function(code,event={}){
 if(!isRef())return lab.action(code,event);
 const [id,arg]=code.split(':');
 if(id==='presentation')return Copy78.choose(S,event);
 closeMenus();
 if(['min','max','exit'].includes(id)){
   if(host){
     if(id==='exit'){
        const pending=[...docs,S].map(doc=>doc?.saving78).filter(Boolean);
       if(pending.length)await Promise.allSettled(pending)
     }
     host.postMessage(id==='exit'?'close':id)
   }
   else if(id==='max'){if(document.fullscreenElement)await document.exitFullscreen();else await body.requestFullscreen()}
   else if(id==='exit')window.close();return
 }
 let s=S;
 if(!s)return lab.action(code,event);
 if(id==='copy')return clipboardPlot(id);
 if(id==='scouting78')return Legend78.open(s);
 if(id==='runrecord')return Record78.open(S);
 if(id==='colsettings')return PeakTable78.settings(event);
 if(id==='copyrows'||id==='copytable')return copyTable(id==='copyrows');
 if(id==='toggle')return Visibility78.toggle(s,+arg);
 if(id==='style')return Visibility78.toggle(s,+arg);
 if(id==='exportdata')return ExportData78.open(s,event);
 if(id==='figure78')return Figure78.open(s);
 if(id==='more'){s.more=!s.more;return channelList()}
 if(id==='phases'||id==='setMarks'){s[id]=!s[id];s.dirty=true;return refresh()}
 if(id==='reset'){const previous=s.o;await lab.action(code,event);if(s.o!==previous)s.isDefault=true;ribbon();return}
 if(id==='integrate')return Visibility78.integrate(s,Number(arg));
 if(id==='curveName'||id==='resultName'){
   const names={curveName:s.curveName,resultName:s.resultName};
   if(s.comparing)Curve78.noteView(s,names);else remember(s,{viewOnly78:names})
   s[id]=[undefined,true].includes(s[id])&&id!=='resultName'?false:!s[id];return refresh()
 }
 if(id==='dragSnap78'||id==='pan78'){
   if(busy||drag||edge78)return;
   const snap=id==='dragSnap78';
   if(snap&&(s.comparing||!canSnapDrag78(s)))return;
   const prior={[id]:s[id]};
   if(s.comparing)Curve78.noteView(s,prior);else remember(s,{viewOnly78:prior});
   const on=s[id]=s[id]!==true;
   const el=$('#ribbon [data-do="'+id+'"]');
   if(el){
     el.classList.toggle('on',on);
     el.setAttribute('aria-pressed',String(on));
     if(snap)el.querySelector('img').src='assets/32-fractions'+(on?'-w':'')+'.png';
     else el.querySelector('.panArrow78').setAttribute('stroke',on?'currentColor':'#008173')
   }
   return
 }
 if(id==='fitLeft78'||id==='fitRight78')return Axis78.toggleFit(s,id==='fitRight78');
 if(id==='axisAutoX'||id==='axisAutoY')return Axis78.reset(s,id==='axisAutoX');
 if(id==='fit')s.fit=true;
 if(id==='saveAs78')return saveWorkspace78(s,s.raw);
 if(id==='save'){await save();return refresh()}
 await lab.action(code,event)
};
document.addEventListener('contextmenu',refContext);
document.addEventListener('click',e=>{
 if(!isRef())return;
 if(!e.target.closest('#menu78,#context78'))closeMenus();
 if(e.target.closest('[data-ec]'))e.stopImmediatePropagation()
},true);
function storedUvPath78(d,t){
 const c=d?.curves?.[t?.curveIndex],n=t?.fields?.CurveNumber;
 if(!c||t.axis!=='Volume'||c.unit?.toLowerCase()!=='mau'||c.xunit?.toLowerCase()!=='ml'||
    (t.units?.RetentionUnit??'ml').toLowerCase()!=='ml'||
    (c.fields?.CurveDataType||c.role)?.toLowerCase()!=='uv')return null;
 const a=c.fields?.CurveUVInfo;
 let mm;
 if(a!=null){
   const nominal=a.IsUVValuesNormalizedToNominalUVPathLength;
   if(nominal!==undefined&&typeof nominal!=='boolean')return null;
   mm=nominal?a.NominalUVPathLength:a.UVPathLength
 }else{
   if(n==null||c.number==null||!t.chrom||c.chrom!==t.chrom)return null;
   const matches=(d.chromatograms||[]).filter(q=>q.name===t.chrom).flatMap(q=>q.integrations||[])
     .filter(q=>q.BaseUnit==='Volume'&&q.SourceCurveNumber===c.number&&q.PeakTableNumber===n);
   if(matches.length!==1||!finite(matches[0].UVPathLength))return null;
   mm=10*matches[0].UVPathLength
 }
 return finite(mm)&&mm>=.01&&mm<=200?mm:null
}
function amountEligible78(s){
 return !s.comparing&&s.o.key!=='t'&&s.unit?.toLowerCase()==='ml'&&
   primary(s)?.unit?.toLowerCase()==='mau'&&UVScope78.isUV(primary(s))
}
function defaultEc78(s){
 const v=s.amountEc78??s.o.extinction;
 return finite(v)&&v>0&&v<=100?v:1
}
function coefficientPath78(s,estimate=true){
 if(estimate&&finite(s.amountPath78)&&s.amountPath78>=.01&&s.amountPath78<=200)return s.amountPath78;
 const c=primary(s),monitor=UVScope78.path(s);
 if(monitor!=null&&(UVScope78.overridden(s)||c?.fields?.CurveUVInfo!=null))return monitor;
 const t=s.d.peakTables?.[s.o.nativeTable??s.ti];
 const mm=s.pathMM??s.o.path_mm??(t?.curveIndex===s.o.channel?storedUvPath78(s.d,t):null);
 return finite(mm)&&mm>=.01&&mm<=200?mm:estimate&&amountEligible78(s)?2:null
}
function defaultAmounts78(s,editing=false){
 if(!s.out||!amountEligible78(s)||s.out.meta?.missingBaseline78||
    Object.values(s.out.meta?.opticalUnitCompatible||{}).includes(false))return;
 if((s.source==='original'||s.source==='replay')&&!editing&&s.amountPath78==null&&s.amountEc78==null&&
    s.out.peaks.some(p=>finite(p.amount)||finite(p.concentration)))return;
 const mm=coefficientPath78(s),ec=defaultEc78(s);
 for(const [j,p] of s.out.peaks.entries()){
   const manual=Object.hasOwn(s.ec||{},j);
   const fromFile=!manual&&!p.autoEc78&&(p.extinction!=null||finite(p.amount)||finite(p.concentration));
   if(fromFile&&!editing&&!s.amountPath78)continue;
   if(!manual&&!fromFile){
     p.autoEc78=true;p.extinction=ec
   }
   const v=manual?s.ec[j]:p.extinction;
   if(v==null&&fromFile)continue;
   Object.assign(p,amountValue(s,p,v,mm))
 }
}
function editAmountDefaults78(s,el){
 if(s!==S||busy||!el.isConnected||el.disabled)return;
 const path=el.id==='amountPath78',str=el.value.trim();
 const value=path?UVScope78.parseField(str):/^\d+(?:\.\d{0,3})?$/.test(str)?Number(str):NaN;
 if(!finite(value)||value<=0||!path&&value>100){
   el.value=el.defaultValue;
   statusText(path?'UV Path Length (mm)  0.01–200':'Ext coeff.  0.001–100',true);
   return
 }
 if(value===Number(el.defaultValue))return;
 const prior=snapshot(s);
 if(path)s.amountPath78=value;else s.amountEc78=value;
 if(s.out?.peakSet78){
   const scope=s.out.peakSet78;
   defaultAmounts78({...s,out:{...s.out,peaks:scope.all},ec:PeakWindow78.state(s).ec},true)
 }else defaultAmounts78(s,true);
 remember(s,prior);
 table()
}
async function setExtinction(el){
 const s=S,j=Number(el.dataset.ec),p=s.out?.peaks[j],text=el.value;
 if(!p||busy||s.out.meta?.missingBaseline78||Object.values(s.out.meta?.opticalUnitCompatible||{}).includes(false)||
    text!==''&&(!/^\d+(?:\.\d{0,50})?$/.test(text)||Number(text)>100))return table();
 const v=text===''?'':Number(PeakTable78.formatted(Number(text),3)),mm=coefficientPath78(s);
 const old=snapshot(s);
 await applyCoefficient(s,j,v,mm);
 if(s!==S||s.out?.peaks[j]!==p)return;
 remember(s,old);refresh()
}
function amountValue(s,p,v,mm){
 if(!(v>0)||!(mm>0)||!finite(p.area)||s.unit?.toLowerCase()!=='ml'||primary(s).unit?.toLowerCase()!=='mau'||
    Object.values(s.out?.meta?.opticalUnitCompatible||{}).includes(false))return {amount:null,concentration:null};
 const zero=finite(s.out?.meta?.offset)?s.out.meta.offset:0;
 const f=Math.fround,output=x=>Math.abs(f(x))<3.4028234663852886e38?f(x):null;
 const width=f(f(p.right-zero)-f(p.left-zero));
 const cm=f(f(mm)/10);
 if(!(width>0&&cm>0&&f(v)>0))return {amount:null,concentration:null};
 const concentration=output(f(p.area)/(width*(cm*f(v)*1000)));
 return {amount:concentration==null?null:output(concentration*width),concentration}
}
async function applyCoefficient(s,j,v,mm){
 const p=s.out.peaks[j],z=await amountValue(s,p,v,mm);
 if(s.out?.peaks[j]!==p)return;
 s.ec=s.ec||{};s.ec[j]=v;delete p.autoEc78;p.extinction=v===''?null:v;Object.assign(p,z)
}
async function carryCoefficients78(before,after){
 if(before.d!==after.d||before.o.channel!==after.o.channel||before.o.key!==after.o.key||
    !before.out?.peaks?.length||!after.out?.peaks?.length||
    [before,after].some(s=>Object.values(s.out.meta?.opticalUnitCompatible||{}).includes(false)))return;
 const f=Math.fround,old=[];
 const zero=s=>finite(s.out.meta?.offset)?s.out.meta.offset:0;
 const a=zero(before),b=zero(after),shift=f(f(a)-f(b));
 const previous=v=>f(f(v-a)+shift);
 for(const [i,p] of before.out.peaks.entries()){
   if(p.autoEc78&&!Object.hasOwn(before.ec||{},i))continue;
   const value=before.ec?.[i]??p.extinction??before.o.extinction;
   if(!finite(value)||value<=0||!finite(p.apex)||!finite(p.left)||!finite(p.right))continue;
   const width=f(previous(p.right)-previous(p.left));
   if(width>0&&finite(width))old.push({apex:previous(p.apex),limit:f(f(.05)*width),value})
 }
 if(!old.length)return;
 const mm=coefficientPath78(after);
 const tasks=[];
 for(const [j,p] of after.out.peaks.entries()){
   if(!finite(p.apex))continue;
   const apex=f(p.apex-b);
   const source=old.find(q=>Math.abs(f(apex-q.apex))<q.limit);
   if(source)tasks.push(applyCoefficient(after,j,source.value,mm))
 }
 await Promise.all(tasks)
}
async function updatePath(s,mm,defaultEc=s.o.extinction){
 if(s.out?.meta?.missingBaseline78||Object.values(s.out?.meta?.opticalUnitCompatible||{}).includes(false))return;
 const before=s.out,changes=[];
 for(let [j,p] of (before?.peaks||[]).entries()){
  let v=s.ec?.[j]??p.extinction??defaultEc;
  if(mm==null||v===''||v===0)changes.push([j,v,{amount:null,concentration:null}]);
  else if(v>0)changes.push([j,v,amountValue(s,p,v,s.amountPath78??mm)]);
  else if(v==null&&finite(p.amount))throw Error('Missing extinction coefficient.')
 }
 if(s.out!==before)throw Error('Peak Table');
 s.pathMM=mm;s.paths={...s.paths,[s.o.channel]:mm};s.ec=s.ec||{};
 if(s.o.path_mm!=null)s.o={...s.o,path_mm:mm,extinction:mm==null?null:s.o.extinction};
 for(let [j,v,z] of changes){
   const p=before.peaks[j];
   if(v!=null&&(!p.autoEc78||Object.hasOwn(s.ec,j))){
     s.ec[j]=v;delete p.autoEc78;p.extinction=v===''?null:v
   }
   Object.assign(before.peaks[j],z)
 }
}
document.addEventListener('change',e=>{
 if(!S||!isRef())return;
 let el=e.target,id=el.id,v=el.value,s=S;
 if(id==='amountPath78'||id==='amountEc78')return editAmountDefaults78(s,el);
 if(id==='top'){
  const current=s.filterJob78?.top??s.o.top;
  if(!el.validity.valid||v===''||+v===current){
    e.stopImmediatePropagation();
    el.value=current;
    ribbon()
  }
  return
 }
 if(el.hasAttribute('data-extra')){
   let k=el.dataset.extra;let a=new Set(s.extra||[]);if(el.checked)a.add(k);else a.delete(k);s.extra=[...a];return table()
 }
 if(el.hasAttribute('data-ec'))return setExtinction(el).catch(showError);
 if(['xl','xr','yb','yt'].includes(id))return; // Axis78 commits on Return or LostKeyboardFocus.
 if(id==='key'&&el.closest('.axes')&&!s.comparing){
   e.stopImmediatePropagation();
   return Axis78.switchBase(s,v).catch(err=>{ribbon();showError(err)})
 }
 if(id==='legpos'){
   if(v!==s.legpos){
     const position={legend:s.legend,legpos:s.legpos};
     if(s.comparing)Curve78.noteView(s,position);else remember(s,{viewOnly78:position})
   }
   s.legend=v!=='None';s.legpos=v;refresh()
 }
 if(id==='leftunit'||/^right[012]$/.test(id))return Axis78.choose(s,id,v);
 if(id==='firstFraction78')return Axis78.clipFraction(s,el.checked);
 if(id==='zeroInj'||id==='injN'){
    const inj=injections(s.d,primary(s),s.o.key),on=$('#zeroInj').checked;
    let index=Number($('#injN').value);
    if(on&&!finite(inj[index])&&id==='zeroInj')index=inj.findIndex(finite);
    if(on&&!finite(inj[index])){statusText('所选进样缺少当前轴坐标。',true);ribbon();return}
    const old={inj:s.inj,offset:s.offset,zeroDisabled:s.zeroDisabled,zeroPhase:s.zeroPhase};
    s.inj=index;s.zeroDisabled=!on;s.zeroPhase=null;s.offset=on?inj[index]:0;
    cancelChartClicks();remember(s,{viewOnly78:old});refresh()
 }
},true);
document.addEventListener('keydown',e=>{
 if(diagnostics78&&e.key==='F2'&&!$('#dialog').open){e.preventDefault();refSwitch();return}
 if(!isRef()||$('#dialog').open)return;
 if(e.key==='Escape'){closeMenus();return}
 if(e.key==='Enter'&&e.target.tagName==='INPUT'){e.target.blur();return}
 if(!S||['SELECT','INPUT'].includes(e.target.tagName))return;
 let cmd=diagnostics78?auxiliaryKey78(e):null;
 if(cmd){e.preventDefault();action(cmd).catch(showError)}
 if(e.ctrlKey&&e.key.toLowerCase()==='c'&&!e.defaultPrevented&&!e.target.isContentEditable&&
    !e.target.closest('textarea')&&!browsing&&!(typeof Flow78!=='undefined'&&Flow78.visible())&&!window.getSelection()?.toString()){
   e.preventDefault();
   if(pointsVisible(S)?$('#rows tr.chosen'):S.sel.length)copyTable(true).catch(showError);
   else Copy78.shortcut(S).catch(showError)
 }
 if(diagnostics78&&e.ctrlKey&&e.key==='Tab'&&docs.length>1){e.preventDefault();S=docs[(docs.indexOf(S)+1)%docs.length];refresh()}
});


;
'use strict';
let chartFrame=null;
const releasedCharts78=new WeakSet();
function chartEvents(s){
 const p=primary(s),k=s.o.key,logs=[],phases=[],marks=[],injections=[];
 const time=k==='t'||p.timeOnly;
 for(const c of s.d.curves){
  if(c.chrom!==p.chrom||c.kind!=='event')continue;
  const unit=time?(c.tunit||(c.timeOnly?c.xunit:null)):c.xunit;
  const target=k==='t'?p.tunit:p.xunit;
  if(!unit||unit.toLowerCase()!==target?.toLowerCase())continue;
  const axis=time?(c.eventTimes||c.t||(c.timeOnly?c.x:null)):(c.eventVolumes||(!c.timeOnly&&c.x));
  if(!axis)continue;
  if(c.role==='injection'){
   const a=time?c.injectionTimes:c.injectionVolumes;
   for(const v of a||axis)if(Number.isFinite(v))injections.push(v)
  }else if(c.role==='mark'){
   axis.forEach((x,j)=>{if(finite(x))marks.push([x,String((c.eventLabels||c.y)[j]||'')])})
  }else if(c.unit==='Logbook'||c.role==='log'&&c.events){
   logs.push({axis,labels:c.eventLabels||c.y,types:c.eventSubTypes||c.events?.map(e=>e['@EventSubType'])||[]})
  }
 }
 if(logs.length===1){
  const {axis,labels,types}=logs[0];
  let start,label;
  const close=x=>{if(Number.isFinite(start)&&Number.isFinite(x)&&x>start)phases.push([start,label,x])};
  for(let i=1;i<types.length-1;i++){
   const x=axis[i],text=String(labels[i]||'');
   if(types[i]==='SetMark'&&Number.isFinite(x))marks.push([x,text]);
   if(types[i]==='BlockStart'&&text.includes('Phase')){
    close(x);
    start=x;
    label=text.replace(/Phase|Issued|Processing|Completed/g,'');
    if(label.includes('(')&&label.includes(')'))label=label.replace(/[()]/g,'');
    label=label.trim()
   }
  }
  close(axis[types.length-1])
 }
 return {phases,marks,injections}
}
function chartAxisSlots(s){
 const available=new Map(),used=new Set([typeof Axis78==='undefined'?primary(s).unit:Axis78.left(s)]);
 s.d.curves.forEach((c,i)=>{
  if(s.show[i]&&c.kind==='signal'&&c.unit&&!available.has(c.unit))available.set(c.unit,i)
 });
 const slots=[0,1,2].map(j=>{
  const unit=s.d.curves[s.right?.[j]]?.unit;
  if(!available.has(unit)||used.has(unit))return -1;
  used.add(unit);
  return available.get(unit)
 });
 return {available,slots}
}
function comparisonFractions78(s){
 const k=s.o.key,p=primary(s),unit=k==='t'?'tunit':'xunit',indices=[];
 for(const [i,c] of s.d.curves.entries()){
   if(c.kind!=='event'||c.role!=='fraction'||c.chrom!==p.chrom||k==='x'&&c.timeOnly)continue;
   if((c[unit]||'').toLowerCase()!==(p[unit]||'').toLowerCase())continue;
   const values=k==='t'&&c.eventTimes?.length?c.eventTimes:c[k];
   if(values?.some(finite))indices.push(i)
 }
 return indices
}
function chartRect([L,T,W,H,l,r,b,t]){
 const R=L+W,B=T+H;
 return {L,T,W,H,R,B,X:x=>L+(x-l)*W/(r-l),Y:y=>B-(y-b)*H/(t-b),
         inv:px=>l+(px-L)*(r-l)/W,mapY:py=>t-(py-T)*(t-b)/H}
}

function releaseChart78(s){
 if(!s)return;
 releasedCharts78.add(s);
 releasePeakDrag78(s);Pointer78.release(s);
 if(chartFrame?.s===s){chartFrame.image.width=chartFrame.image.height=1;chartFrame=null}
 if(S===s){drag=null;cancelChartClicks();rect=null;graph.width=graph.height=1;delete graph.dataset.renderer}
}
function renderTile(s,cv){
 if(!cv.tileBox78)draw(cv,s);
 cv.dataset.renderer='Canvas'
}
function exportChart(s,w,h){
 const cv=document.createElement('canvas');
 cv.width=w;cv.height=h;
 draw(cv,s);
 return new Promise((resolve,reject)=>cv.toBlob(b=>b?resolve(b):reject(Error('PNG')),'image/png'))
}

;
'use strict';
const Pointer78=(()=>{
 const layer=document.createElement('div'),tip=$('#tip'),coords=$('#coords');
 layer.id='pointer78';
 layer.innerHTML='<canvas hidden></canvas><div class="area78" hidden></div><i hidden></i><i hidden></i><div id="band78" hidden></div><div id="cursor78" hidden></div>';
 const live=document.createElement('canvas');
 live.id='peakDrag78';live.hidden=true;
 const win=document.createElement('canvas');
 win.id='integrationWindow78';win.hidden=true;
 graph.after(win,live,layer);
 const [surface,shade,first,second,band,cursor]=layer.children;
 const sticks=[first,second],px=v=>v+'px',clamp=(x,l,r)=>Math.max(l,Math.min(r,x));
 let current=null,focus=-1,hot=-1,frame=0,move=null,series=[],fields=[],width=0,height=0;
 function stick(el,x,w){
   el.hidden=false;el.style.width=px(w);el.style.transform='translate3d('+px(x-w/2)+',0,0)'
 }
 function markers(positions=S?.marks){
   if(!S||!rect)return;
   const m=(isRef()&&!pointsVisible(S)?[]:positions).map(x=>rect.X(x)-rect.L);
   sticks.forEach((el,i)=>{
     if(i>=m.length){el.hidden=true;return}
     stick(el,m[i],i===focus?3:i===hot?4:2);
     el.style.background=i===focus?'#0878c3':'#1d3449'
   });
   shade.hidden=m.length!==2;
   if(!shade.hidden){
     const a=Math.max(rect.W*.001,m[0]),b=Math.min(rect.W*.999,m[1]);
     shade.style.left=px(a);shade.style.width=px(Math.max(0,b-a))
   }
 }
 function makeTip(onlyPrimary=false){
   const s=S,p=primary(s);
   series=[];
   if(onlyPrimary)series.push([p,s.o.key,0,color(s,s.o.channel)]);
   else if(s.comparing){
     for(const {q,dx,co,dy} of s.layouts||[])series.push([primary(q),q.o.key,dx,co,s.align78?dy:0])
   }else{
     s.d.curves.forEach((c,i)=>{
       if(s.show[i]&&c.kind==='signal'&&c[s.o.key]?.length&&c.chrom===p.chrom)series.push([c,s.o.key,0,color(s,i)])
     })
   }
   tip.className='indicator78';
   tip.replaceChildren();
   fields=[[{unit:s.unit},'',0,'#1d3449'],...series].map(([c,,,co])=>{
     const unit=document.createElement('span'),val=document.createElement('span');
     unit.textContent=onlyPrimary?(c===p?p.unit:/^ml$/i.test(c.unit)?'mL':c.unit):c.unit;
     unit.style.color=val.style.color=co;
     tip.append(unit,val);return val
   });
   width=height=0
 }
 function sync(){
   if(!rect||!S)return;
   if(current!==S){move=null;graph.style.cursor=''}
   if(current!==S||S.tool!=='marker'||!S.marks.length)focus=-1;
   current=S;hot=hover=-1;surface.hidden=band.hidden=true;
   const {L,T,W,H}=rect;
   Object.assign(layer.style,{left:px(L),top:px(T),width:px(W),height:px(H)});
   markers();tip.hidden=cursor.hidden=true;
   if(S.probe||S.tool==='marker')makeTip();
   else{series=[];fields=[];tip.replaceChildren()}
   integration(null,true);
   if(move)queue()
 }
 function changed(){
   focus=hot=-1;markers();
   if(S.marks.length>=2)cursor.hidden=true;
   if(move)queue();
   if(isRef()){
     table();
     const clear=$('#ribbon [data-do="clear"]');
     if(clear)clear.disabled=!pointsVisible(S);
     main.classList.toggle('nopeaks',(!!S.comparing||!!S.peakOff)&&!pointsVisible(S))
   }
 }
 function locate(x,y){
   if(!S||S.tool!=='marker'||!rect||y<rect.T||y>rect.B)return -1;
   let best=-1,delta=2.5;
   S.marks.forEach((m,j)=>{
     const dx=Math.abs(rect.X(m)-x);
     if(dx<=delta){delta=dx;best=j}
   });
   return best
 }
 function choose(i){focus=i;markers()}
 function reference(d){
   if(!d.moved||!rect||d.s!==S||S.tool!=='marker'||d.view!==S.v||d.original!==S.marks)return;
   const raw=rect.inv(d.b),others=d.original.filter((_,i)=>i!==d.index);
   const points=ChartRules.addMarker(others,raw,S.offset);
   if(points.length!==d.original.length)return;
   const index=others.length&&points[0]===others[0]?1:0;
   return {points,index}
 }
 function previewReference(d){
   const next=reference(d);
   if(!next)return;
   focus=hot=next.index;
   const value=next.points[focus];
   if(d.lastValue!==value){
     d.lastValue=value;
     pointTable(S,next.points)
   }
   markers(next.points);
   inspect(rect.X(value),d.y1,value,true)
 }
 function finishReference(d,commit){
   if(d.s!==S||!S||S.tool!=='marker')return;
   const next=commit&&reference(d);
   if(next&&next.points.some((x,i)=>x!==S.marks[i])){
     markBefore(S);S.marks=next.points;S.stashedPoints=null;
     focus=next.index
   }else focus=d.index;
   hot=-1;markers();
   if(d.moved)pointTable(S,S.marks);
   cursor.hidden=true
 }
 function remove(){
   if(S!==current||S.tool!=='marker'||focus<0||focus>=S.marks.length)return;
   cancelChartClicks();markBefore(S);S.marks.splice(focus,1);changed();statusText('')
 }
 graph.addEventListener('contextmenu',e=>{
   const i=locate(e.offsetX,e.offsetY);
   if(i<0)return;
   e.preventDefault();e.stopPropagation();closeMenus();choose(i);
   const pop=document.createElement('div'),btn=document.createElement('button');
   pop.id='context78';btn.textContent='Remove marker';pop.append(btn);
   pop.style.left=px(Math.min(e.clientX,innerWidth-165));pop.style.top=px(Math.min(e.clientY,innerHeight-60));
   btn.onclick=()=>{pop.remove();remove()};document.body.append(pop)
 });
 document.addEventListener('keydown',e=>{
   if(e.key==='Delete'&&focus>=0&&!$('#dialog').open&&!e.target.closest('input,select,textarea,[contenteditable]')){
     e.preventDefault();e.stopImmediatePropagation();remove()
   }
 },true);
 function inspect(x,y,raw,edge=false){
   const {L,T,R,B}=rect;
   if(!series.some(([c,k,dx])=>c[k].length&&raw-dx>=c[k][0]&&raw-dx<=c[k].at(-1))){
     tip.hidden=cursor.hidden=true;return
   }
   if(edge)cursor.hidden=true;else stick(cursor,x-L,1);
   tip.hidden=false;
   const write=(i,v)=>{if(fields[i].textContent!==v)fields[i].textContent=v};
   write(0,fmt(Math.fround(raw-S.offset),2));
   series.forEach(([c,key,dx,,dy=0],i)=>{
     const v=ChartRules.probe(c[key],c.y,raw-dx);
     write(i+1,finite(v)&&c[key].length>=2?fmt(v+dy,2):'-')
   });
   if(!width){width=tip.offsetWidth;height=tip.offsetHeight}
   const left=x+width+15>R?Math.max(L,x-width-5):x+15;
   tip.style.transform='translate3d('+px(left)+','+px(clamp(y-height/2,T+10,B-height-10))+',0)'
 }
 function paint(){
   const dpr=window.devicePixelRatio||1,w=Math.round(rect.W*dpr),h=Math.round(rect.H*dpr);
   if(surface.width!==w)surface.width=w;
   if(surface.height!==h)surface.height=h;
   surface.hidden=false;
   const g=surface.getContext('2d');
   g.setTransform(w/rect.W,0,0,h/rect.H,0,0);
   g.clearRect(0,0,rect.W,rect.H);return g
 }
 function highlight(j){
   if(j===hover)return;
   hover=j;
   if(j<0){surface.hidden=true;return}
   const g=paint(),s=S,c=primary(s),p=s.out.peaks[j],z=displayedContour78(s,p);
   g.translate(-rect.L,-rect.T);
   g.strokeStyle=g.fillStyle=color(s,s.o.channel);const selected=s.sel;
   g.globalAlpha=selected.includes(j)?30/102:29/204;
   g.beginPath();
   const axis=typeof Axis78!=='undefined'&&c.unit!==Axis78.left(s)?Axis78.primaryView(s):null;
   const Y=axis?val=>rect.B-(val-axis.b)*rect.H/(axis.t-axis.b):rect.Y;
   const path=(x,y,reverse)=>{
     const a=nearest(x,p.left),b=nearest(x,p.right);
     for(let i=a;i<=b;i++){const k=reverse?b-i+a:i;g.lineTo(rect.X(x[k]),Y(y[k]))}
   };
   if(z){path(z.x,z.upper,false);path(z.x,z.lower,true)}
   else{path(c[s.o.key],c.y,false);path(s.base.x,s.base.y,true)}
   g.closePath();g.fill();g.stroke()
 }
 function selection(d){
   const {L,T,W,H}=rect;
   if(d.kind==='edge'||d.kind==='window'){
     band.hidden=surface.hidden=true;
     if(d.moved||d.kind==='window')paintPeak(d);
     return
   }
   if(d.kind==='pan'||d.kind==='marker'){
     band.hidden=true;
     if(!d.moved){surface.hidden=true;return}
     const g=paint(),x=graph.width/graph.clientWidth,y=graph.height/graph.clientHeight;
     if(chartFrame?.s===S&&S.fill&&S.out?.peaks?.length){
       const view=ChartRules.pan(d.view,...panDelta78(d));
       if(view){
         g.save();g.translate(-L,-T);
         try{draw(null,S,{context:g,view})}finally{g.restore()}
         return
       }
     }
     g.fillStyle='#fff';g.fillRect(0,0,W,H);
     g.drawImage(graph,L*x,T*y,W*x,H*y,d.b-d.a,d.y1-d.y0,W,H);
     return
   }
   if(d.kind!=='add')return;
   const {box,tip}=peakBox78(d);
   Object.assign(band.style,{left:px(box.l-L),width:px(box.r-box.l),top:px(box.t-T),
     height:px(box.b-box.t),background:'#087e6910',border:'1px dashed #087568'});
   band.hidden=false;
   if(tip){
     const g=paint();
     g.beginPath();g.arc(tip.x-L,tip.y-T,4,0,Math.PI*2);
     g.fillStyle='#087568';g.fill();g.strokeStyle='#fff';g.lineWidth=1.5;g.stroke()
   }else surface.hidden=true
 }
 function indicator(g,x,y,h,color){
   const mid=y+h/2;
   g.fillStyle=g.strokeStyle=color;g.lineWidth=1;
   g.fillRect(x-.5,y,1,h);
   g.beginPath();g.roundRect(x-3,mid-10.5,6,21,5);g.fill();g.stroke();
   g.fillStyle='white';
   for(const dy of [-2,1]){g.beginPath();g.arc(x,mid+dy,1,0,Math.PI*2);g.fill();g.stroke()}
 }
 let windowKey=null;
 function clearWindow(){
   win.hidden=true;windowKey=null;
   if(win.width>1)win.width=win.height=1
 }
 function integration(h,force=false){
   if(!S||!rect||current!==S||!S.mask||S.comparing||['original','replay'].includes(S.source)||S.show?.[S.o.channel]===false){
     clearWindow();return
   }
   const d=h?.kind==='window'?h:null;
   const value=k=>d?.phase&&d.k===k&&d.phase!=='frame'?d.value:S.o[k];
   const a=rect.X(value('start')),b=rect.X(value('end'));
   const key=[a,b,d?.k,d?.phase].join('/');
   if(!force&&key===windowKey)return;
   windowKey=key;
   if(win.width!==graph.width||win.height!==graph.height){win.width=graph.width;win.height=graph.height}
   const g=win.getContext('2d'),{L,T,W,H,R}=rect;
   g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,win.width,win.height);
   g.setTransform(win.width/graph.clientWidth,0,0,win.height/graph.clientHeight,0,0);
   g.save();g.beginPath();g.rect(L,T,W,H);g.clip();
   g.fillStyle='rgba(220,220,220,.5)';
   if(a>L)g.fillRect(L,T,a-L,H);
   if(b<R)g.fillRect(b,T,R-b,H);
   for(const [k,x] of [['start',a],['end',b]]){
     if(!finite(x)||x<L||x>R)continue;
     const pen=d?.k!==k?'#708090':!d.phase?'#ff8c00':d.phase==='move'?'#ff0000':'#708090';
     indicator(g,x,T,H,pen)
   }
   g.restore();win.hidden=false
 }
 let previous=null;
 function paintPeak(d){
   if(d.kind==='window'){integration(d);return}
   const m=d.matrix,s=d.s,u=graph.width/d.w,v=graph.height/d.h;
   if(live.width!==graph.width||live.height!==graph.height){
     live.width=graph.width;live.height=graph.height;previous=null
   }
   const g=live.getContext('2d');
   g.setTransform(1,0,0,1,0,0);
   live.hidden=false;
   const rows=d.out.peaks,committed=d.phase==='frame'&&s.out.peaks.length===rows.length;
   const parts=d.limits.filter(t=>t.moved).map(t=>{
     const p=committed?s.out.peaks[t.i]:rows[t.i],x=committed?p[t.k]:t.value;
     return {t,p,x,l:t.k==='left'?x:p.left,r:t.k==='right'?x:p.right}
   });
   if(!parts.length)return;
   const clean=chartFrame?.s===s&&
        chartFrame.image.width===graph.width&&chartFrame.height===graph.height;
   const c=primary(s),xx=c[d.key],yy=c.y,bx=d.base.x,by=d.base.y,pen=color(s,d.channel);
   const at=(xs,ys,x)=>edgeSample78(xs,ys,x,true);
   const primaryAxis=typeof Axis78==='undefined'||c.unit===Axis78.left(s);
   const view=primaryAxis?null:Axis78.primaryView(s);
   const Y=primaryAxis?m.Y:y=>m.B-(y-view.b)*m.H/(view.t-view.b);
   const affected=parts.flatMap(({t,x})=>[t.at,x]);
   const x0=Math.max(Math.floor(m.L*u),Math.floor((m.X(Math.min(...affected))-4)*u));
   const x1=Math.min(Math.ceil(m.R*u),Math.ceil((m.X(Math.max(...affected))+4)*u));
   const y0=Math.floor(m.T*v),y1=Math.ceil(m.B*v);
   if(x1<=x0||y1<=y0)return;
   let lo=x0,hi=x1;
   const last=d.painted78;
   if(clean&&previous&&d.phase==='move'&&last&&last.parts===parts.length){
     const a=Math.min(last.x,d.value),b=Math.max(last.x,d.value);
     let left=a,right=b;
     for(const xs of [xx,bx,...parts.map(z=>z.p.contour?.x).filter(Boolean)]){
       left=Math.min(left,xs[Math.max(0,lower(xs,a)-1)]??a);
       right=Math.max(right,xs[Math.min(xs.length-1,lower(xs,b)+1)]??b)
     }
     const [priorX,priorWidth]=previous;
     if(priorX<x0)g.clearRect(priorX,0,x0-priorX,live.height);
     if(priorX+priorWidth>x1)g.clearRect(x1,0,priorX+priorWidth-x1,live.height);
     lo=Math.max(x0,Math.floor((m.X(left)-4)*u));
     hi=Math.min(x1,Math.ceil((m.X(right)+4)*u))
   }else if(previous)g.clearRect(previous[0],0,previous[1],live.height);
   previous=[x0,x1-x0];
   d.painted78={x:d.value,parts:parts.length};
   if(hi<=lo)return;
   if(clean)g.drawImage(chartFrame.image,lo,y0,hi-lo,y1-y0,lo,y0,hi-lo,y1-y0);
   g.save();g.beginPath();g.rect(lo,y0,hi-lo,y1-y0);g.clip();
   g.setTransform(u,0,0,v,0,0);
   const low=m.inv((lo-2)/u),high=m.inv((hi+2)/u);
   g.lineWidth=1;g.strokeStyle=g.fillStyle=pen;
   const limits=[];
   function endpoint({p,t},k,x){
     const moving=t.k===k,idx=k==='left'?0:-1,z=displayedContour78(s,p);
     const signal=moving&&!committed?t.signal:z?.upper.at(idx)??at(xx,yy,x);
     const base=moving&&!committed?t.base:
          z?.lower.at(idx)??(k==='left'?p.baseLeft:p.baseRight)??at(bx,by,x);
     let top=Y(signal),bottom=Y(base);
     const raw=[top,bottom],extra=Math.max(0,m.H*.1-Math.abs(top-bottom));
     if(!moving||d.phase!=='move'){
       if(p.height>0)top-=extra;else if(p.height<0)bottom-=extra
     }
     if(moving||clean)limits.push([m.X(x),top,bottom]);
     return raw
   }
   function walk(xs,ys,l,r,a,b,reverse,point){
     if(r===l)return;
     const first=Math.max(0,lower(xs,Math.max(l,a))-1),last=Math.min(xs.length,lower(xs,Math.min(r,b))+1);
     for(let j=first;j<last;j++){
       const k=reverse?last-1-j+first:j;
       if(xs[k]>l&&xs[k]<r)point(xs[k],Y(ys[k]))
     }
   }
   function rim({p,t,l,r},reverse,point){
     const z=displayedContour78(s,p);
     if(!z)return walk(reverse?bx:xx,reverse?by:yy,l,r,low,high,reverse,point);
     const contours=t.moved&&!committed&&d.shared78||[z];
     for(let i=0;i<contours.length;i++){
       const q=contours[reverse?contours.length-1-i:i];
       if(q.x[0]>r||q.x.at(-1)<l)continue;
       walk(q.x,reverse?q.lower:q.upper,l,r,low,high,reverse,point)
     }
   }
   function polygon(part,point){
     const {l,r,left,right}=part;
     point(l,left[0],true);rim(part,false,point);
     point(r,right[0]);point(r,right[1]);
     rim(part,true,point);point(l,left[1])
   }
   const shared=sharedPeakRows78(d.out);
   if(clean&&parts.some(part=>part.p.contour||shared.has(part.p))){
     const shown=committed?s.out.peaks:rows;
     if(!d.related78){
       const l=Math.min(...parts.map(p=>p.p.left)),r=Math.max(...parts.map(p=>p.p.right));
       d.related78=[];
       rows.forEach((p,i)=>{if(p.left<=r&&p.right>=l&&(p.contour||shared.has(p)))d.related78.push(i)})
     }
     const moving=new Set(parts.map(part=>part.t.i));
     for(const i of d.related78){
       const p=shown[i];
       if(p.left>high||p.right<low||moving.has(i))continue;
       parts.push({p,t:{i},l:p.left,r:p.right})
     }
     parts.sort((a,b)=>a.t.i-b.t.i)
   }
   for(const part of parts){
     const {l,r,t}=part;
     part.left=endpoint(part,'left',l);part.right=endpoint(part,'right',r);
     if(!clean||r<l||l>high||r<low)continue;
     g.globalAlpha=s.sel.includes(t.i) ? .6 : .2;g.beginPath();
     polygon(part,(x,y,first)=>{
       if(first)g.moveTo(m.X(x),y);else g.lineTo(m.X(x),y)
     });
     g.closePath();g.fill();g.globalAlpha=1;
     if(part.p.skimK!=null&&displayedContour78(s,part.p)){
       g.beginPath();g.lineJoin='round';g.moveTo(m.X(r),part.right[1]);
       rim(part,true,(x,y)=>g.lineTo(m.X(x),y));
       g.lineTo(m.X(l),part.left[1]);g.stroke()
     }
   }
   for(const [center,top,bottom] of limits){
     g.beginPath();g.moveTo(center,top);g.lineTo(center,bottom);g.stroke();
     for(const y of [top,bottom]){
       g.fillRect(center-1.5,y-1.5,3,3)
     }
   }
   if(clean&&chartFrame.labels){
     g.fillStyle='#18181b';g.font='11px "Segoe UI",sans-serif';
     g.textAlign='center';g.textBaseline='middle';
     for(const [label,a,b] of chartFrame.labels)g.fillText(label,a,b)
   }
   g.restore();
 }
 function finishPeak(d){
   if(frame)cancelAnimationFrame(frame);
   frame=0;hover=-1;tip.hidden=surface.hidden=cursor.hidden=band.hidden=true;
   paintPeak(d)
 }
 function dropPeak(){
   tip.hidden=true;
   if(S&&current===S&&(S.probe||S.tool==='marker'))makeTip();
   live.hidden=true;previous=null;
   if(live.width>1)live.width=live.height=1;
   integration(null)
 }
 function release(s){
   if(s!==current)return;
   if(frame)cancelAnimationFrame(frame);
   frame=width=height=0;
   move=current=null;focus=hover=hot=-1;series=[];fields=[];
   tip.replaceChildren();coords.textContent='';
   for(const node of [tip,cursor,band,surface,first,second,shade])node.hidden=true;
   surface.width=surface.height=1;dropPeak();clearWindow()
 }
 function update(){
   frame=0;
   if(!move||!rect||!S||current!==S)return;
   if(edge78&&edge78.phase!=='move')return;
   const [x,y]=move,raw=rect.inv(x),h=drag||hit(x,y),kind=h?.kind;
   integration(h);
   const i=locate(x,y);if(hot!==i){hot=i;markers()}
   const shape=kind==='edge'||kind==='window'||kind==='fixed'||kind==='marker'&&i>=0?'ew-resize':
     kind==='pan'&&drag?.moved?'move':'';
   if(graph.style.cursor!==shape)graph.style.cursor=shape;
   if(!isRef()){
     const c=primary(S),xs=coord(S,S.o.channel),k=nearest(xs,raw);
     coords.textContent=h?fmt(xs[k]-S.offset,5)+' '+S.unit+'    '+fmt(c.y[k],5)+' '+c.unit:''
   }
   const track=!drag&&h&&(S.probe||S.tool==='marker')&&x>=rect.L&&x<=rect.R&&y>=rect.T&&y<=rect.B;
   if(drag&&kind==='fixed'&&drag.moved){
     previewReference(drag);return
   }
   if(drag&&kind==='edge'&&drag.phase==='move'){
     if(!drag.tip78){makeTip(true);drag.tip78=true}
     inspect(drag.b,drag.y1,drag.value,true)
   }else if(track)inspect(x,y,raw,S.tool==='marker'&&S.marks.length>=2);
   else cursor.hidden=tip.hidden=true;
   if(drag&&kind!=='fixed'){
     highlight(-1);selection(drag);return
   }
   highlight(h&&kind==='pan'&&!drag?peakUnderPointer(S,raw,y):-1)
 }
 function queue(){if(!frame)frame=requestAnimationFrame(update)}
 function track(x,y){move=[x,y];queue()}
 function leave(){
   if(frame)cancelAnimationFrame(frame);
   move=null;frame=0;hover=hot=-1;graph.style.cursor='';markers();
   tip.hidden=cursor.hidden=surface.hidden=band.hidden=true;coords.textContent='';
   if(!edge78)integration(null)
 }
 function end(){
   surface.hidden=band.hidden=true;hover=-1;
   if(move)queue()
 }
 return {sync,changed,track,leave,end,locate,choose,finishReference,release,finishPeak,dropPeak,indicator}
})();

;
'use strict';
const Curve78=(()=>{
 const widths=[.5,.75,1,1.3,1.5,1.75,2,2.5,3];
 const dashes=[[],[.1,2.6],[1,1.6],[3.5,2],[3.5,1.8,1,1.8],[6,2.5],[6,2,1,2,1,2]];
 const cap=k=>k===1?'round':'butt';
 const names=['Solid','RoundDot','SquareDot','Dash','DashDot','LongDash','LongDashDotDot'];
 let over=null;
 const comparison=new WeakMap();
 function state(s){
   if(!comparison.has(s))comparison.set(s,{styles:new Map(),history:[]});
   return comparison.get(s)
 }
 const inks=[
   ['Black','000000'],['Midnight','223657'],['Petrol','164860'],['Pine','144c43'],
   ['Moss','414f36'],['Chestnut','84452a'],['Burgundy','803346'],['Plum','54395f'],
   ['Graphite','424d5c'],['Azure','326fa8'],['Ocean','126e86'],['Jade','257662'],
   ['Olive','607542'],['Copper','a45833'],['Rose','b34a61'],['Iris','745397'],
   ['Slate','6f8191'],['Periwinkle','7776ba'],['Lagoon','228a9d'],['Sage','528a73'],
   ['Lichen','858148'],['Ochre','b0762a'],['Coral','c56558']
 ];
 function swatches(id,label){
   return '<div id="'+id+'" class="inks78" role="group" aria-label="'+esc(label)+'">'+inks.map(([name,hex])=>
     '<button type="button" title="'+name+'  #'+hex.toUpperCase()+'" aria-label="'+name+'" data-ink="#'+hex+'" style="--ink:#'+hex+'"></button>').join('')+
     '<label title="Custom color"><input type="color" aria-label="Custom color"></label></div>'
 }
 function markInk(node,pen){
   let picked=false;
   for(const el of node.querySelectorAll('[data-ink]')){
     const on=el.dataset.ink===pen.toLowerCase();
     if(on)picked=true;
     el.setAttribute('aria-pressed',String(on))
   }
   const custom=node.querySelector('input');
   custom.value=pen;
   custom.parentElement.classList.toggle('chosen',!picked);
   custom.parentElement.style.setProperty('--ink',pen);
   custom.parentElement.title='Custom color  '+pen.toUpperCase()
 }
 function bindInks(node,pen,select){
   markInk(node,pen);
   node.onclick=e=>{
     const ink=e.target.closest('[data-ink]')?.dataset.ink;
     if(ink)select(ink)
   };
   node.querySelector('input').onchange=e=>select(e.target.value)
 }
 function comparisonRows(s){
   if(!s?.comparing)return '';
   return selectedDocs().map((q,i)=>{
     const id=q.d.id,st=compareStyle(s,id,true),shown=!s.hidden.has(q);
     const ink=st?.color||comparisonInk78(i),weight=st?.width||1.3;
     const name=esc(q.d.alias78||resultTitle78(q.d.resultName||q.d.name||q.d.filename));
     const title=esc(q.csvRelative78||q.d.filename||q.d.name||q.d.resultName);
     const active=s.styleIndex!=null&&currentId(s)===id;
     return '<div class="cmpRow78'+(active?' selected78':'')+'" style="--ink:'+ink+'" data-row="'+i+'">'+
       '<button type="button" class="dot" data-do="hidecmp:'+i+'" aria-pressed="'+shown+'" title="'+(shown?'Hide':'Show')+' '+name+'"><i></i></button>'+
       '<button type="button" class="channel" data-do="style:'+i+'" title="'+title+'">'+name+'</button>'+
       '<div class="cmpPen78">'+
       '<button type="button" data-cmp-color title="Color" aria-label="Color · '+name+'" aria-haspopup="true"><i></i></button>'+
       '<button type="button" data-cmp-weight title="Weight" aria-label="Weight · '+name+'" aria-haspopup="menu">'+
       '<svg viewBox="0 0 32 10" aria-hidden="true"><path d="M0 5H32" stroke="currentColor" stroke-width="'+weight+'"/></svg>'+weight+'</button></div></div>'
   }).join('')
 }
 function bindComparisonRows(s){
   const rows=$('#compareRows78');
   if(!rows||!s?.comparing)return;
   rows.onclick=e=>{
     const btn=e.target.closest('[data-cmp-color],[data-cmp-weight]');
     if(!btn||S!==s||browsing)return;
     const i=+btn.closest('[data-row]').dataset.row,id=s.pick[i];
     if(btn.hasAttribute('data-cmp-weight'))return options('weight',e,id);
     const pen=compareStyle(s,id,true)?.color||comparisonInk78(i);
     const pop=menu(0,0);
     pop.classList.add('cmpInkMenu78');
     pop.innerHTML=swatches('cmpColors78','Color');
     placeBy(pop,btn);
     bindInks(pop.firstElementChild,pen,ink=>{
       if(!pop.isConnected||!btn.isConnected||S!==s||s.pick[i]!==id||pen.toLowerCase()===ink)return closeMenus();
       change(s,map=>map.set(id,{...map.get(id),color:ink}))
     })
   }
 }
 function placeBy(pop,btn){
   const box=btn.getBoundingClientRect();
   const above=box.bottom+pop.offsetHeight+4>innerHeight;
   pop.style.left=Math.max(3,Math.min(box.left,innerWidth-pop.offsetWidth-3))+'px';
   pop.style.top=Math.max(3,above?box.top-pop.offsetHeight-2:box.bottom+2)+'px'
 }
 function currentId(s){return s.comparing?(s.styleResult78??s.originDoc.d.id):s.styleIndex}
 function style(s,i,ex=false){
   const st=s.styles?.[i];
   return !ex&&over?.s===s&&over.key===i?over.st:st
 }
 function compareStyle(s,id,ex=false){
   return !ex&&over?.s===s&&over.key===id?over.st:state(s).styles.get(id)
 }
 function selected(s){
   if(!s.comparing)return s;
   return selectedDocs().find(q=>q.d.id===currentId(s))
 }
 function selectedColor(s){
   if(!s.comparing)return color(s,s.styleIndex);
   const id=currentId(s);
   return compareStyle(s,id,true)?.color||comparisonInk78(Math.max(0,s.pick.indexOf(id)))
 }
 function setSelected(s,q,force=false){
   const deselect=!force&&s.styleIndex!=null&&currentId(s)===q.d.id;
   s.styleResult78=deselect?null:q.d.id;
   s.styleIndex=deselect?null:s.o.channel;
   refresh()
 }
 function updatePlot(s){
   if(S!==s)return;
   if(s.comparing&&s.tile)compareTiles();else draw()
 }
 function cancel(repaint=true){
   const old=over;over=null;
   if(old&&repaint)updatePlot(old.s)
 }
 function change(s,fn){
   cancel(false);
   if(s.comparing){
     const cs=state(s),next=new Map(cs.styles);
     fn(next);cs.history.push(cs.styles);cs.styles=next;
     if(cs.history.length>100)cs.history.shift()
   }else{
     const before={styleOnly78:true,colors:s.colors.slice(),styles:structuredClone(s.styles)};
     fn();remember(s,before)
   }
   closeMenus();refresh()
 }
 function commit(s,patch,id){
   if(s.comparing){
     if(s.pick.includes(id))return change(s,map=>map.set(id,{...map.get(id),...patch}));
     return
   }
   const ch=s.d.curves[id];
   if(!ch||ch.kind!=='signal')return;
   change(s,()=>{
     if(patch.color)s.colors[id]=patch.color;
     else{
       s.styles??={};
       s.styles[id]={width:ch.thickness||1.3,...s.styles[id],...patch}
     }
   })
 }
 function applyAll(s){
   const q=selected(s);
   if(!s.comparing||!q||s.styleIndex==null||!primary(q).name)return;
   const pen={width:1.3,dashCode:0,...compareStyle(s,q.d.id,true),color:selectedColor(s)};
   change(s,map=>{
     for(const item of selectedDocs())if(primary(item).name===primary(q).name)map.set(item.d.id,{...pen})
   })
 }
 function reset(s){
   if(s.comparing)return change(s,map=>map.clear());
   change(s,()=>{
     let ordinal=0;
     s.styles??={};
     s.d.curves.forEach((c,i)=>{
       if(c.kind!=='signal'||c.chrom!==primary(s).chrom||!s.show[i])return;
       s.styles[i]={width:1.3,dashCode:0};s.colors[i]=palette[ordinal++%palette.length]
     })
   })
 }
 function note(s,entry){
   if(!s?.comparing)return;
   const h=state(s).history;h.push(entry);if(h.length>100)h.shift()
 }
 function noteVisibility(s){note(s,{hidden:new Set(s.hidden)})}
 function clear(s){state(s).history.length=0}
 function restoreStyles(s,styles){
   state(s).styles=new Map(s.pick.map((id,i)=>[id,styles[i]]).filter(([,v])=>v))
 }
 function noteView(s,old){note(s,{view:old})}
 function canUndo(s){return !!s?.comparing&&state(s).history.length>0}
 function undo(s){
   cancel(false);closeMenus();
   if(s.comparing){
     const cs=state(s);
     if(!cs.history.length)return;
     const previous=cs.history.pop();
     if(previous.hidden){
       s.hidden=previous.hidden;
       comparisonLayout(s)
     }
     else if(previous.view){
       if(Object.hasOwn(previous.view,'compareSignal78'))ComparisonSignals78.change(s,previous.view.compareSignal78,false);
       Object.assign(s,previous.view);
       if(Object.hasOwn(previous.view,'align78'))Align78.sync(s)
     }
     else cs.styles=previous
   }else{
     const old=s.undo.at(-1);if(!old?.styleOnly78)return;
     s.undo.pop();s.colors=old.colors;s.styles=old.styles
   }
   refresh()
 }
 function code(st){
   return Number.isInteger(st?.dashCode)&&dashes[st.dashCode]?st.dashCode:st?.dash?.length?3:0
 }
 function preview(st,w){
   const k=code(st);
   return dashes[k].map(n=>n*w)
 }
 function pen(g,st,w){
   const k=code(st);
   g.setLineDash(preview(st,w));g.lineDashOffset=0;g.lineCap=cap(k)
 }
 function menu(x,y){
   closeMenus();
   const pop=document.createElement('div');
   pop.id='context78';pop.className='curveMenu78';
   pop.style.top=Math.max(0,Math.min(y,innerHeight-250))+'px';
   pop.style.left=Math.max(0,Math.min(x,innerWidth-186))+'px';
   document.body.append(pop);return pop
 }
 function options(type,event,key){
   const btn=event.target.closest('button'),s=S;
   if(!btn||key==null)return;
   const pop=menu(0,0),st=s.comparing?compareStyle(s,key,true):style(s,key,true);
   const weight=type==='weight',list=weight?widths:dashes;
   const active=weight?st?.width||(!s.comparing&&s.d.curves[key].thickness)||1.3:code(st);
   pop.classList.add('swatches78');
   if(weight)pop.classList.add('cmpWeightMenu78');
   pop.setAttribute('role','menu');
   list.forEach((v,j)=>{
     const button=document.createElement('button'),k=type==='weight'?0:j,w=type==='weight'?v:3;
     const line=preview({dashCode:k},w).join(' ');
     const on=type==='weight'?Math.abs(active-v)<1e-6:active===j;
     button.classList.toggle('active',on);
     button.title=type==='weight'?String(v):names[j];
     button.setAttribute('aria-label',button.title);
     button.setAttribute('role','menuitemcheckbox');button.setAttribute('aria-checked',String(on));
     button.dataset.stroke=j;
     button.innerHTML='<svg width="90" height="15" aria-hidden="true"><path d="M3 8H87" fill="none" stroke="black" stroke-width="'+w+'" stroke-linecap="'+cap(k)+'" stroke-dasharray="'+(line||'none')+'"/></svg>';
     if(weight)button.append(String(v));
     const patch=type==='weight'?{width:v}:{dashCode:k,dash:dashes[k].slice()};
     const valid=()=>S===s&&pop.isConnected&&btn.isConnected;
     button.onmouseenter=()=>{
       if(!valid())return;
       over={s,key,st:{...st,...patch}};updatePlot(s)
     };
     button.onmouseleave=()=>{if(valid())cancel()};
     button.onclick=()=>{
       if(!valid())return closeMenus();
       if(active===(weight?v:j))return closeMenus();
       commit(s,patch,key)
     };
     pop.append(button)
   });
   placeBy(pop,btn)
 }
 document.addEventListener('keydown',e=>{
   if(e.key==='Escape'&&$('.curveMenu78')){e.stopImmediatePropagation();e.preventDefault();closeMenus()}
 },true);
 return {swatches,bindInks,markInk,comparisonRows,bindComparisonRows,options,code,preview,pen,style,compareStyle,selectedColor,currentId,setSelected,cancel,commit,applyAll,reset,canUndo,undo,noteView,noteVisibility,clear,restoreStyles,noteAxis:noteView}
})();
const CurveStyle78=(()=>{
 const chosen=new WeakMap();
 function choices(s){
   if(s.comparing){
     const items=selectedDocs().map((q,i)=>({
       key:q.d.id,label:q.d.alias78||resultTitle78(q.d.resultName||q.d.name||q.d.filename),ink:comparisonInk78(i),doc:q,shown:!s.hidden.has(q)
     }));
     const counts=new Map();
     for(const item of items)counts.set(item.label,(counts.get(item.label)||0)+1);
     for(const [i,item] of items.entries())if(counts.get(item.label)>1){
       const file=resultTitle78(item.doc.d.filename);
       item.label=(file&&file!==item.label?file:item.label)+' ('+(i+1)+')'
     }
     return items
   }
   return Visibility78.signals(s).map(([i])=>({
     key:i,label:s.d.curves[i].name,ink:color(s,i),shown:s.show[i]
   }))
 }
 function sample(st,w){
   const dash=Curve78.preview(st,w).join(' ')||'none';
   const cap=Curve78.code(st)===1?'round':'butt';
   return '<svg aria-hidden="true"><line x1="2%" y1="50%" x2="98%" y2="50%" stroke="currentColor" stroke-width="'+w+'" stroke-dasharray="'+dash+'" stroke-linecap="'+cap+'"/></svg>'
 }
 function html(s){
   const list=choices(s);
   if(!list.length)return '';
   const id=s.comparing?Curve78.currentId(s):chosen.get(s);
   const row=list.find(item=>item.key===id)||
     list.find(item=>item.shown&&item.key===s.o.channel)||list.find(item=>item.shown)||list[0];
   const key=row.key;
   const st=s.comparing?Curve78.compareStyle(s,key,true):Curve78.style(s,key,true);
   const width=st?.width||(!s.comparing&&s.d.curves[key].thickness)||1.3;
   const ink=st?.color||row.ink;
   const select=pick('curveStyleSelector78',list.map((q,i)=>[i,q.label]),list.indexOf(row));
   const choice=(name,label,content)=>'<button type="button" class="strokeChoice78" data-choice="'+name+'" aria-haspopup="menu" aria-label="'+label+'">'+content+'</button>';
   return '<div id="curveStyle78" style="--stroke:'+ink+'">'+
     band('Curve','<div class="styleSource78" translate="no" title="'+esc(row.label)+'">'+select+sample(st,width)+'</div>')+
     band('Color',Curve78.swatches('uvColors78','Color'))+
     band('Weight',choice('weight','Weight',sample(null,width)+'<span>'+width+'</span>'))+
     band('Dashes',choice('dash','Dashes',sample(st,2)))+
     '</div>'
 }
 function bind(s){
   const panel=$('#curveStyle78');
   if(!panel)return;
   const box=$('#curveStyleSelector78'),list=choices(s),row=list[+box.value];
   if(!row)return;
   const valid=()=>panel.isConnected&&S===s&&!browsing&&!edge78&&!busy;
   box.setAttribute('aria-label',Locale78.text('Curve'));
   box.onchange=()=>{
     if(!valid())return;
     const selected=list[+box.value];
     if(!selected)return;
     closeMenus();
     if(s.comparing)Curve78.setSelected(s,selected.doc,true);
     else{chosen.set(s,selected.key);ribbon()}
     $('#curveStyleSelector78')?.focus({preventScroll:true})
   };
   const key=row.key;
   const ink=s.comparing?Curve78.compareStyle(s,key,true)?.color||row.ink:row.ink;
   Curve78.bindInks($('#uvColors78'),ink,value=>{
     if(valid()&&value.toLowerCase()!==ink.toLowerCase())Curve78.commit(s,{color:value},key)
   });
   for(const b of panel.querySelectorAll('[data-choice]'))b.onclick=e=>{
     if(valid())Curve78.options(b.dataset.choice,e,key)
   }
 }
 return {html,bind}
})();


;
'use strict';
const Record78=(()=>{
 const entries=['Block Start','Alarms, Warnings and Errors','Manual','Method','Set Mark','System','Synthesis data'];
 const feedback=['Issued','Processing','Completed','Failed','Ignored','Cancelled'];
 const flags={None:0,All:255,AllCompletionStates:252,InstructionReceived:1,InstructionStarted:2,
    InstructionCompletetSuccessfully:4,InstructionCompletedSuccessfully:4,InstructionCompletedWithFailure:8,
    InstructionTimedOut:16,InstructionCanceled:32,InstructionIgnoredByStrategy:64,InstructionIgnoredByCU:128};
 const pages={variables:'Variable List',scouting:'Scouting',methodText:'Text Instructions',notes:'Notes',
   columns:'Columns',procedures:'Evaluation Procedures',methodInfo:'Method Information',info:'Result Information',
   protocol:'Start Protocol',settings:'System Information',calibration:'Calibration',run:'Run Log',
   eval:'Evaluation Log',questions:'Questions'};
 const headings={variables:['Variable','Value','Unit','Type'],eval:['Time','Log Entry'],
   signs:['Date','Description','User name','Full name','Job title'],
   methodText:['Phase','Block','BlockPos','BreakPointValue','Instruction','Parameters'],
   procedures:['Display name','Evaluation procedure','Selected'],protocol:['Start Protocol'],
   settings:['Group','Instruction','Parameters'],
   calibration:['Name','Type','Serial number','Date','Operator','Reference values','Constants'],
   questions:['Question','Answer type','Answer','Mandatory','Requires signature']};
 const notenames=['Method','Start','Run','Evaluation'];
 const initial=8191-256;
 const finite=Number.isFinite;
 function classification(type,sub){
   if(type==='Method'||type==='Manual'){
     if(sub==='BlockStart')return 1;
     if(sub==='SetMark')return 16;
     return type==='Method'?8:4
   }
   if(type==='Alert')return 2;
   if(type==='System'&&sub==='Integrate')return 64;
   if(['System','Injection','Fraction','SystemTimeout','ManualAtInstrument'].includes(type))return 32;
   return 0
 }
 function feedbackMask(v){
   let bits=0;
   if(v==null||v==='')return 0;
   if(Number.isInteger(+v))bits=(+v>>>16)&255;
   else for(const word of String(v).split(/[\s,|]+/)){
     if(word&&!Object.hasOwn(flags,word))return null;
     bits|=flags[word]||0
   }
   return ((bits&7)|((bits&24)?8:0)|((bits&192)?16:0)|((bits&32)?32:0))<<7
 }
 function visible(type,filter=initial){
   return !!(type&filter&2)||!!(type&filter&127)&&(!(type&8064)||!!(type&filter&8064))
 }
 function format(v){
   const f=Math.fround(v);
   if(!finite(f))return '';
   const [raw,e]=Math.abs(f).toExponential(6).split('e'),digits=raw.replace('.','');
   const count=Number(e)+3;
   let cents=count<0?'0':count>=7?digits.padEnd(count,'0'):
      String(Number(digits.slice(0,count))+(digits[count]>='5'?1:0));
   cents=cents.padStart(3,'0');
   return (f<0&&/[1-9]/.test(cents)?'-':'')+cents.slice(0,-2)+'.'+cents.slice(-2)
 }
 function textAt(row,axis,injection,columnVolume){
   const key=axis==='Time'?'t':'x';
   if(!finite(row[key])||(injection&&!finite(injection[key])))return null;
   let v=Math.fround(Math.fround(row[key])-Math.fround(injection?.[key]||0));
   if(axis==='CV'){
     if(!finite(columnVolume)||columnVolume<=0)return null;
     v=Math.fround(columnVolume)<Math.fround(.1)?0:Math.fround(v/Math.fround(columnVolume))
   }
   const unit=axis==='CV'?'CV':axis==='Time'?row.tunit:row.xunit;
   return format(v)+' '+(unit||'')+' '+row.text
 }
 function sortedLogs(d,warnings){
   const names=[...new Set([...(d.chromatogramOrder||[]),...d.curves.map(c=>c.chrom)])];
   const candidates=[];
   for(const name of names){
     const items=d.curves.filter(c=>c.kind==='event'&&c.chrom===name&&
         (c.unit==='Logbook'||(d.format!=='unicorn-result'&&c.role==='log')));
     if(!items.length)continue;
     if(items.length>1)warnings.add('同图有多条运行日志，当前采用首条。');
     const c=items[0],ch=d.chromatograms?.find(v=>v.name===name);
     const t=c.eventTimes||c.t||(c.timeOnly?c.x:null)||[];
     const x=c.eventVolumes||(!c.timeOnly&&c.x)||[];
     candidates.push({name,c,t,x,created:Date.parse(ch?.created)})
   }
   if(candidates.length<2)return candidates;
   if(candidates.some(row=>!finite(row.t[0])||!finite(row.created))){
     warnings.add('缺少首条日志时间或色谱创建时间，按清单顺序列出。');return candidates
   }
   const out=[];
   while(candidates.length){
     let best=0;
     for(let n=1;n<candidates.length;n++){
       if(candidates[n].t[0]<=candidates[best].t[0]&&candidates[n].created<candidates[best].created)best=n
     }
     out.push(...candidates.splice(best,1))
   }
   return out
 }
 function logTicks(r){
   const text=String(r.LogTime||r.LogTimeString||'');
   const fraction=text.match(/T\d\d:\d\d:\d\d\.(\d{1,7})/)?.[1]||'';
   return {stamp:Date.parse(text),ticks:Number(fraction.padEnd(7,'0').slice(3))}
 }
 function minute(value){
   return String(value??'').replace(/(^|[^\d:])((?:[01]?\d|2[0-3]):[0-5]\d):[0-5]\d(?:[.,]\d+)?(?![\d:])/,'$1$2')
 }
 const clockKey=/^@?(?:created|modified|lastModified|dateCreated|dateModified|logTime|timestamp|(?:creation|modification|calibration|signature|audit|print|start|end|run)?Date(?:Time)?)(?:String)?$/i;
 function displayField(key,value){
   if(typeof value==='string'&&value.includes(':')){
     if(clockKey.test(key))return minute(value);
     if(/(?:Time|Date)(?:String)?$/i.test(key)&&/^\s*\d{1,4}[./-]\d{1,2}[./-]\d{1,4}[T\s]/.test(value))return minute(value)
   }
   return value
 }
 function displayRow(page,head,row){
   let i;
   if(head===headings.signs||page==='eval')i=0;
   else if(head===headings.calibration)i=3;
   else if(!head&&(page==='info'||page==='methodInfo')&&/^(Created|Last modified)$/i.test(row[0]))i=1;
   else return row;
   const display=row.slice();
   display[i]=minute(row[i]);
   return display
 }
 function evaluation(d){
   return (d.evaluationLog||[]).map((r,i)=>({
     time:r.LogTimeString||r.LogTime||'',...logTicks(r),
     text:String(r.LogEntry??''),id:r.Id??r.ID??null,order:i
   })).sort((a,b)=>{
     if(finite(a.stamp)&&finite(b.stamp)){
       if(a.stamp!==b.stamp)return a.stamp-b.stamp;
       if(a.ticks!==b.ticks)return a.ticks-b.ticks;
       if(a.id!=null&&b.id!=null&&finite(+a.id)&&finite(+b.id))return +b.id-+a.id
     }
     return a.order-b.order
   })
 }
 function model(s){
   const d=s.d,warnings=new Set(),rows=[],injections=[];
   const groups=sortedLogs(d,warnings);
   let missing=false;
   for(const {name,c,t,x} of groups){
     const texts=c.eventLabels||c.y,detail=c.eventDetails||c.events||[];
     const consistent=detail.length===texts.length;
     texts.forEach((text,i)=>{
       const event=consistent?detail[i]:null;
       const type=classification(event?.['@EventType']||event?.EventType,
            event?.['@EventSubType']||event?.EventSubType||c.eventSubTypes?.[i]);
       const bits=feedbackMask(event?.InstructionFeedback??event?.['@InstructionFeedback']);
       if(!type||bits==null)missing=true;
       rows.push({text:String(text??''),chrom:name,x:x[i],t:t[i],xunit:c.xunit,tunit:c.tunit||c.timeOnly&&c.xunit,
                  type:!type||bits==null?0:type|bits})
     });
     const ref=c.fields?.InjectionEventCurve?.CurveNumber;
     const inject=d.curves.filter(v=>v.kind==='event'&&v.role==='injection'&&v.chrom===name&&
         (ref!=null?+v.number===+ref:d.format!=='unicorn-result'));
     if(inject.length===1){
       const q=inject[0];
       const times=q.eventTimes||q.t||(q.timeOnly?q.x:[])||[],volumes=q.eventVolumes||(!q.timeOnly?q.x:[])||[];
       const timeUnit=q.tunit||(q.timeOnly?q.xunit:'');
       for(let i=0;i<Math.max(times.length,volumes.length);i++)
         injections.push({t:timeUnit===c.tunit?times[i]:null,x:q.xunit===c.xunit?volumes[i]:null})
     }
   }
   if(missing)warnings.add('缺少事件类型或反馈标记的记录保留在 Unclassified。');
   if(groups.length>1)warnings.add('运行日志合并当前结果的多张色谱。');
   const available=key=>rows.some(r=>finite(r[key]))&&new Set(rows.filter(r=>finite(r[key])).map(r=>r[key+'unit'])).size===1;
   const axes=[];
   if(available('t'))axes.push('Time');
   if(available('x'))axes.push('Volume');
   const volume=d.runColumnVolume;
   if(available('x')&&finite(volume)&&volume>0)axes.push('CV');
   const archive=d.recordArchive78||{};
   const props=[['Name',d.resultName||d.name],['Batch ID',d.batchId],['Created by',d.createdBy],
      ['Created',d.dateCreated],['Last modified by',d.lastModifiedBy],['Last modified',d.lastModified],
      ['System',d.systemName],['Instrument configuration',archive.configuration||d.instrumentConfiguration]];
   const notes=notenames.flatMap(key=>{
     const value=d.resultDocumentation?.[key+'Note']??(key==='Method'?archive.methodNote:null);
     if(value==null||value==='')return [];
     const note=formatter=>(Array.isArray(value)?value:[value]).map(v=>
        typeof v==='string'?v:JSON.stringify(v,formatter)).join('\n');
     return [[key+' Notes',note(null),note(displayField)]]
   });
   const audit=evaluation(d),vars=[],scouting=[];
   for(const v of d.resultVariables||[]){
     const destination=v.SearchCriteriaName==='ScoutingVariableValue'||v.VariableType==='Scouting'?scouting:vars;
     destination.push([v.Variable,v.Value,v.Unit,v.VariableType])
   }
   const col=d.archiveColumn78;
   const columns=col?[['Hardware',col.hardware],['Medium',col.medium],
     ['Bed height',col.bedHeight==null?'':[col.bedHeight,col.heightUnit].filter(v=>v!=null&&v!=='').join(' ')]]
       .filter(r=>r[1]!=null&&r[1]!==''):[];
   const sections={};
   const add=(k,title,data,head=null,hint='',matrix=false)=>{
     if(data?.length)(sections[k]??=[]).push({title,data,head,hint,matrix})
   };
   const recorded='仅列出当前结果中保存的变量值。';
   add('variables','Result',vars,headings.variables,recorded);
   add('variables','Method',archive.variables,headings.variables,'仅列出方法中可核对的变量和参数值。');
   if(archive.matrix){
     const {labels,runs}=archive.matrix;
     const head=['Run','Included',...labels.map(([phase,block,name,unit])=>
       [phase,block,name+(unit?' {'+unit+'}':'')].join('\n'))];
     const data=runs.map(({included,values},i)=>[String(i+1),included==null?'':String(included),...values]);
     add('scouting','Scouting',data,head,'来自原方法。空白表示未保存可显示的值。',true)
   }
   add('scouting','Result',scouting,headings.variables,recorded);
   add('columns','Result',columns,null,'只显示可核对的首根柱类型属性。');
   add('columns','Method',archive.methodColumns?.map(name=>[name]),['Name']);
   add('methodInfo','Properties',archive.methodInfo);
   add('info','Properties',props.map(([key,value])=>[key,value??'']));
   const signHint='仅列出文件中的签名记录，未验证签名。';
   add('info','Signatures',archive.resultSigns,headings.signs,signHint);
   add('methodInfo','Signatures',archive.methodSigns,headings.signs,signHint);
   for(const k of ['methodText','procedures','protocol','questions','settings','calibration'])
     add(k,pages[k],archive[k],headings[k],k==='methodText'?'仅显示归档时的指令和可见参数。':'');
   const keys=Object.keys(pages).filter(k=>sections[k]?.length||({run:axes,notes,eval:audit})[k]?.length);
   return {pages:keys,sections,props,notes,vars,scouting,columns,rows,injections,axes,volume,audit,warnings:[...warnings],missing}
 }
 function section(m,v){return m.sections[v.page]?.[v.sub||0]}
 function state(m){
   return {page:'info',axis:m.axes[0],filter:initial,unclassified:true,injection:0,selected:new Set(),
           anchor:-1,focus:-1,part:0,note:0,sub:0,search:''}
 }
 function output(m,v){
   if(section(m,v))return section(m,v).data;
   if(v.page==='notes')return [[m.notes[v.note]?.[1]||'']];
   if(v.page==='eval')return m.audit.map(r=>[r.time,r.text]);
   const inj=v.injection?m.injections[v.injection-1]:null;
   return m.rows.flatMap(row=>{
     if(row.type?!visible(row.type,v.filter):!v.unclassified)return [];
     const line=textAt(row,v.axis,inj,m.volume);
     return line==null?[]:[[line]]
   })
 }
 function copyText(m,v,all=false){
   const rows=output(m,v);
   if(v.page==='run')return rows.map(r=>r[0]+'\n').join('');
   const chosen=v.page==='eval'&&!all?rows.filter((r,i)=>v.selected.has(i)):rows;
   const part=section(m,v);
   if(part?.matrix){
     const clean=x=>String(x??'').replace(/[\t\r\n]+/g,' ').trim();
     return [part.head,...chosen].map(r=>r.map(clean).join('\t')).join('\r\n')
   }
   return chosen.map(r=>r.join('\t')).join('\r\n')
 }
 function available(s){
   return !!s?.d&&!s.comparing&&(s.d.format==='unicorn-result'||s.d.format==='peds-result'||
     s.d.evaluationLog?.length>0||s.d.curves.some(c=>c.role==='log'))
 }

 function open(s){
   if(!available(s))throw Error('此结果未包含可用的原存运行记录。');
   const m=model(s),v=state(m),count=400;
   modal('Run Record','<section id="record78"></section>',true);
   const ui=document.getElementById('record78'),dialog=ui.closest('dialog');
   const button=(op,t,disabled=false)=>'<button type="button" data-r78="'+op+'" '+(disabled?'disabled':'')+'>'+esc(t)+'</button>';
   const tabs=(list,active,key)=>'<div class="rcTabs" role="tablist">'+list.map(([n,t])=>
    '<button role="tab" data-r78="'+key+n+'" aria-selected="'+(active===n)+'">'+esc(t)+'</button>').join('')+'</div>';
   const check=(op,title,on,disabled=false)=>'<label><input type="checkbox" data-rc="'+op+'" '+
      (on?'checked ':'')+(disabled?'disabled':'')+'>'+esc(title)+'</label>';
   function reset(){
     v.anchor=v.focus=-1;v.selected.clear();v.part=0
   }
   function filterPane(){
     const key=v.axis==='Time'?'t':'x';
     const choices=m.injections.map((p,i)=>finite(p[key])?i+1:0).filter(Boolean);
     const list=(names,offset)=>names.map((name,i)=>check('f'+(offset+i),name,!!(v.filter&(1<<(offset+i))))).join('');
     return '<div class="rcFilter"><fieldset><legend>Included entry types</legend>'+list(entries,0)+
       (m.missing?check('unknown','Unclassified',v.unclassified):'')+'</fieldset>'+
       '<fieldset><legend>Included feedback types</legend>'+list(feedback,7)+'</fieldset>'+
       '<fieldset><legend>Base</legend>'+m.axes.map(a=>'<label><input type="radio" name="rcAxis" data-rc="axis" value="'+a+'" '+
          (a===v.axis?'checked':'')+'>'+a+'</label>').join('')+
       (choices.length?'<div>'+check('adjust','Adjust retention zero to injection number',!!v.injection)+
         '<select data-rc="injection" aria-label="Injection number" '+(v.injection?'':'disabled')+'>'+
          choices.map(n=>'<option '+(n===v.injection?'selected':'')+'>'+n+'</option>').join('')+'</select></div>':'')+'</fieldset></div>'
   }
   let rows=[];
   function tableHtml(first,last){
     const current=section(m,v),head=current?.head||headings[v.page];
     if(v.page==='notes')return '<pre>'+esc(m.notes[v.note]?.[2])+'</pre>';
     const matrix=!!current?.matrix;
     const cell=(value,i)=>matrix&&i===1&&value!==''?
       '<td><input type="checkbox" disabled aria-label="Included" '+(value==='true'?'checked':'')+'></td>':
       '<td>'+esc(value??'')+'</td>';
     return '<table'+(matrix?' class="rcMatrix"':'')+'>'+(head?'<thead><tr>'+head.map(t=>'<th>'+esc(t)+'</th>').join('')+'</tr></thead>':'')+
        '<tbody>'+rows.slice(first,last).map((r,j)=>'<tr data-row="'+(j+first)+'" aria-selected="'+
           v.selected.has(j+first)+'">'+displayRow(v.page,head,r).map(cell).join('')+'</tr>').join('')+'</tbody></table>'
   }
   function render(){
     rows=output(m,v);
     const page=v.page,first=v.part*count,last=Math.min(first+count,rows.length);
     const isLog=page==='eval'||page==='run',group=m.sections[page],current=section(m,v);
     const key=v.axis==='Time'?'t':'x';
     const omitted=page==='run'?m.rows.filter(r=>!finite(r[key])).length:0;
     ui.innerHTML=tabs(m.pages.map(k=>[k,pages[k]]),page,'page-')+
       '<div class="rcBody '+page+'">'+
       (group?.length>1?tabs(group.map((a,i)=>[i,a.title]),v.sub,'sub-'):
        page==='info'||page==='methodInfo'?'<h3>'+esc(current.title)+'</h3>':
        page==='notes'?tabs(m.notes.map(([t],i)=>[i,t]),v.note,'note-'):'')+
       '<div class="rcGrid" tabindex="0" aria-label="'+esc(pages[page])+'">'+tableHtml(first,last)+'</div>'+
       (isLog||rows.length>count?'<div class="rcTools"><span>'+rows.length+' entries</span>'+
          (rows.length>count?button('prev','‹',first===0)+(first+1)+'–'+last+button('next','›',last>=rows.length):'')+
          (isLog?'<input type="search" aria-label="Find" placeholder="Find" value="'+esc(v.search)+'">'+button('find','Find…'):'')+'</div>':'')+
       (page==='run'?filterPane():'')+
       (current?.hint?'<div class="rcNote">'+esc(current.hint)+'</div>':'')+
       (page==='run'&&(omitted||m.warnings.length)?'<div class="rcNote">'+
         esc([...m.warnings,...(omitted?['当前轴缺少 '+omitted+' 个坐标，未显示或导出。']:[])].join(' '))+'</div>':'')+'</div>'+
       '<div class="rcFooter"><span role="status">只读 · 仅显示文件中可恢复的记录</span>'+
       button('copy','Copy',!rows.length)+button('save','Save text · Local',!rows.length)+
       button('ok','OK')+button('cancel','Cancel')+'</div>'
   }
   const say=text=>{ui.querySelector('[role=status]').textContent=text};
   function focusRow(i){
     if(v.part!==Math.floor(i/count)){v.part=Math.floor(i/count);render()}
     ui.querySelectorAll('[data-row]').forEach(el=>el.setAttribute('aria-selected',String(v.selected.has(+el.dataset.row))));
     ui.querySelector('[data-row="'+i+'"]')?.scrollIntoView({block:'nearest'});
     if(v.page==='eval')say(v.selected.size+' selected')
   }
   function choose(i,e={}){
     if(v.page!=='eval'&&v.page!=='run')return;
     if(e.shiftKey&&v.anchor>=0){
       v.selected.clear();
       for(let j=Math.min(i,v.anchor);j<=Math.max(i,v.anchor);j++)v.selected.add(j)
     }else{
       if(!(e.ctrlKey||e.metaKey))v.selected.clear();
       if(v.selected.has(i))v.selected.delete(i);else v.selected.add(i);
       v.anchor=i
     }
     v.focus=i;focusRow(i);
     ui.querySelector('.rcGrid')?.focus({preventScroll:true})
   }
   async function copy(){
     const text=copyText(m,v);
     if(!text)return say(v.page==='eval'?'请先选中要复制的记录。':'当前没有文本。');
     if(!navigator.clipboard?.writeText)return say('剪贴板不可用，可另存本地文本。');
     try{await navigator.clipboard.writeText(text);say(v.page==='run'?'已复制全部筛选行。':'已复制。')}
     catch(e){say('复制失败，可另存本地文本。')}
   }
   function find(){
     const key=v.search.trim().toLowerCase();
     if(!key)return ui.querySelector('input[type=search]')?.focus();
     for(let n=1;n<=rows.length;n++){
       const i=(v.focus+n)%rows.length;
       if(rows[i].some(t=>String(t??'').toLowerCase().includes(key))){choose(i);return}
     }
     say('没有匹配项。')
   }
   ui.addEventListener('click',e=>{
     const r=e.target.closest('[data-row]');
     if(r){choose(+r.dataset.row,e);return}
     const op=e.target.closest('button')?.dataset.r78;
     if(!op)return;
     if(op.startsWith('page-')){v.page=op.slice(5);v.sub=0;reset();render();return}
     if(op.startsWith('sub-')){v.sub=+op.slice(4);reset();render();return}
     if(op.startsWith('note-')){v.note=+op.slice(5);render();return}
     if(op==='prev'||op==='next'){v.part+=op==='prev'?-1:1;render();return}
     if(op==='ok'||op==='cancel'){dialog.close();return}
     if(op==='copy')return copy();
     if(op==='find')return find();
     if(op==='save'){
       const text=copyText(m,v,true);
       const payload=new Blob(['\ufeff',text],{type:'text/plain;charset=utf-8'});
       return download(payload,(s.d.name||'Result')+'_'+pages[v.page]+'.txt')
     }

   });
   ui.addEventListener('input',e=>{if(e.target.type==='search')v.search=e.target.value});
   ui.addEventListener('change',e=>{
     const el=e.target,id=el.dataset.rc;
     if(!id)return;
     if(id==='axis'){v.axis=el.value;v.injection=0}
     else if(id==='adjust')v.injection=el.checked?Number(ui.querySelector('select[data-rc=injection]').value):0;
     else if(id==='injection')v.injection=+el.value;
     else if(id==='unknown')v.unclassified=el.checked;
     else if(id.startsWith('f'))v.filter^=1<<Number(id.slice(1));
     reset();render()
   });
   ui.addEventListener('keydown',e=>{
     const search=ui.querySelector('input[type=search]');
     if(!search)return;
     if(e.key==='Enter'&&e.target===search){e.preventDefault();find();return}
     if(!(e.ctrlKey||e.metaKey))return;
     const k=e.key.toLowerCase();
     if(k==='f'){e.preventDefault();search.focus();search.select()}
     else if(e.target!==search&&k==='c'){e.preventDefault();copy()}
     else if(e.target!==search&&k==='a'&&v.page==='eval'){
       e.preventDefault();v.selected=new Set(rows.keys());if(rows.length)focusRow(0)
     }
   });
   render()
 }
 return {open,available,pages,model,state,section,output,copyText,classification,feedbackMask,visible,textAt,format,minute,displayField}
})();
if(typeof module!=='undefined')module.exports=Record78;

;
'use strict';
let browsing=false,checked=new Set(),filterText='',compareSource78=null;
let list=document.createElement('div');list.id='results78';main.before(list);
const oldRefresh=refresh,oldAction=action,oldOpen=openFile,oldTabs=tabs,oldRibbon=ribbon,oldChannels=channelList;
function initialComparisonOrder78(picked){
 function time(d){
   const t=/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d\d):(\d\d):(\d\d)(?:\.(\d+))?)?/.exec(d.dateCreated||'');
   return t?t[1]+t[2]+t[3]+(t[4]||'00')+(t[5]||'00')+(t[6]||'00')+(t[7]||'').padEnd(7,'0').slice(0,7):''
 }
 const dates=new Map(picked.map(q=>[q,time(q.d)]));
 picked.sort((a,b)=>dates.get(a)<dates.get(b)?-1:dates.get(a)>dates.get(b)?1:0);
 return {sortBy:['Date Created','Date Created'],sortDir:[1,1]}
}
const ResultBrowser78=(()=>{
 const columns=['Name','Created By','System'];
 function dateSection(d){
   const value=d.fileDay78||'';
   if(/^\d{8}$/.test(value)){
     const label=value.slice(0,4)+'-'+value.slice(4,6)+'-'+value.slice(6);
     return {order:value,label}
   }
   const m=d.fileMonth78||'';
   if(/^\d{6}$/.test(m))return {order:m+'99',label:m.slice(0,4)+'-'+m.slice(4)+' · Undated'};
   return {order:'99999999',label:'Undated'}
 }
 const path=d=>{
   const parts=String(d.folderPath||'').split(/[\\/]+/).filter(Boolean);
   if(!parts.length||parts[0]==='DefaultHome')parts[0]='Results';
   return '/'+parts.join('/')
 };
 const within=(p,q)=>p===q||p.startsWith(q+'/');
 let roots=[],folders=[],selected=new Set(),collapsed=new Set(),picks=new Set(),sort='',ascending=true;
 let source=null,files=[],records=[],pending=false,bookmark=null,restoreScroll=null;
 let anchor=null,lookup=new Map(),visibleRows=[],dayGroups=[];
 const fileKey=item=>'csv78:'+String(item.id);
 const favorites='/Favorites',trash='/Trash';
 const virtual=key=>key===favorites||key===trash;
 const inFolder=(q,key)=>key===trash?!!q.item?.trash78:
   !q.item?.trash78&&(key===favorites?!!q.item?.favorite78:within(path(q.d),key));
 const starIcon='<svg aria-hidden="true" viewBox="0 0 20 20"><path d="m10 1.9 2.45 5 5.55.8-4 3.9.94 5.5L10 14.5l-4.94 2.6.94-5.5-4-3.9 5.55-.8Z"/></svg>';
 function starButton(item){
   if(!item||item.trash78||compareSource78)return '';
   const active=!!item.favorite78;
   const label=Locale78.zh?(active?'取消收藏':'收藏'):(active?'Remove from favorites':'Add to favorites');
   return '<button class="star78" type="button" aria-label="'+label+'" title="'+label+'" aria-pressed="'+active+'">'+starIcon+'</button>'
 }
 let lastUnstar=null;
 async function toggleStar(button,event){
   const record=records[+button.closest('[data-result]').dataset.result],item=record?.item;
   if(!item||item.trash78||item.starring78||compareSource78||pending||busy||Import78.loading)return;
   if(event.detail>1&&lastUnstar&&lastUnstar.id!==item.id&&event.timeStamp-lastUnstar.time<650&&
     Math.abs(event.clientX-lastUnstar.x)<5&&Math.abs(event.clientY-lastUnstar.y)<5)return;
   const favorite=!item.favorite78;
   item.starring78=true;
   try{
     if(item.libraryId)await request('libraryEdit78',{action:'favorite',ids:[item.libraryId],favorite});
     item.favorite78=favorite;
     if(browsing&&selected.has(favorites)&&!favorite){
       lastUnstar={id:item.id,x:event.clientX,y:event.clientY,time:event.timeStamp};
       picks.delete(record.key);resultsList()
     }else if(browsing){
       const current=list.querySelector('[data-result="'+record.i+'"] .star78');
       if(current&&records[record.i]?.item===item)current.outerHTML=starButton(item)
     }
   }finally{delete item.starring78}
 }
 function readItems(items){
   const ids=new Set();
   if(!Array.isArray(items))throw Error('Invalid file index.');
   return items.map((item,order)=>{
     if(!item||item.id==null||ids.has(fileKey(item))||typeof item.name!=='string'||!/\.(csv|tsv|txt|zip|res|result)$/i.test(item.name))throw Error('Invalid file index.');
     ids.add(fileKey(item));
     const parts=String(item.relative||item.name).split(/[\\/]+/).filter(Boolean);
     parts.pop();
     const month=/^\d{4}(?:0[1-9]|1[0-2])$/.test(item.month||'')?String(item.month):'';
     return {item,order,key:fileKey(item),directory:parts.join('/')||'.',d:{
       name:resultTitle78(item.alias78||item.name),folderPath:month?'Results/'+month.slice(0,4)+'/'+month:'Results/'+(item.folder||'Undated'),
       fileMonth78:month,fileDay78:item.day||''
     }}
   })
 }
 function inventory(){
   for(const rec of files)rec.d.name=resultTitle78(rec.item.alias78||rec.item.name);
   const registered=new Map(files.map(r=>[r.key,r]));
   records=docs.map(({d,importId78},i)=>{
     const key=importId78!=null?'csv78:'+String(importId78):null;
     const row=registered.get(key);
     if(!row){
       const {resultName,name,fileDay78,fileMonth78,createdBy,systemName,folderPath}=d;
       return {d:{resultName:resultTitle78(resultName),name:resultTitle78(name),fileDay78,fileMonth78,createdBy,systemName,folderPath},key:d.id,i,order:files.length+i}
     }
     registered.delete(key);
     return {...row,i}
   });
   for(const row of registered.values())records.push({...row,i:records.length});
   if(sort&&sort!=='Name'&&!records.some(({d})=>sort==='Created By'?d.createdBy:d.systemName))sort='';
   const counts=new Map();
   for(const {d} of records){
     const name=(d.resultName||d.name||'').toLocaleLowerCase();
     counts.set(name,(counts.get(name)||0)+1)
   }
   for(const row of records)row.duplicate=!!row.item&&counts.get(row.d.name.toLocaleLowerCase())>1
 }
 function start(options){
   const next=readItems(options.items);
   source=options;files=next;selected.clear();collapsed.clear();picks.clear();
   sort='';ascending=true;bookmark=restoreScroll=null;
   endComparison();enterBrowser(options.initial)
 }
 const scrolls=()=>[...list.querySelectorAll('section')].map(n=>[n.scrollLeft,n.scrollTop]);
 function position(){
   const saved=restoreScroll;restoreScroll=null;
   return saved||scrolls()
 }
 function remember(rows){
   if(!source)return;
   bookmark={keys:new Set(rows.map(r=>r.key)),scrolls:scrolls(),filter:filterText,selected:[...selected]}
 }
 async function load(rows,compare,opened){
   const missing=rows.filter(r=>!r.s);
   if(missing.length){leaveBrowser();tab='Home'}
   const result=[];
   for(const r of rows){
     let s=r.s;
     if(!s){
       if(!r.item||!source?.open)throw Error('File is no longer available.');
       s=await (compare?source.open(r.item,{compare:true}):source.open(r.item));
       if(!s||!docs.includes(s))throw Error('File did not open.');
       if(!s.libraryId&&r.item.alias78){
         setAlias78(s,r.item.alias78);
         s.initialLayout78=CsvCatalog78.signature(s)
       }
       s.importId78=r.item.id;opened.push(s)
     }
     if(compare&&s.ready78)await s.ready78;
     result.push(s)
   }
   return result
 }
 function chosen(){
   return [...checked].map(i=>({...records[i],s:docs[i]}))
 }
 function resume(){
   inventory();
   restoreScroll=bookmark?.scrolls;
   browsing=true;body.classList.add('browse');tab='Results';refresh()
 }
 const lockSelection=()=>{if(pending)return false;pending=true;return true};
 const unlock=()=>{pending=false};
 function build(enter=false,returnId){
   anchor=null;
   inventory();
   const nodes=new Map();
   if(source)nodes.set('/Results',{key:'/Results',name:'Results',parent:'',depth:0});
   for(const {d,item} of records){
     if(item?.trash78)continue;
     let parent='';
     for(const name of path(d).slice(1).split('/')){
       const key=parent+'/'+name;
       if(!nodes.has(key))nodes.set(key,{key,name,parent,depth:parent?nodes.get(parent).depth+1:0});
       if(parent)nodes.get(parent).branch=true;
       parent=key
     }
   }
   folders=[...nodes.values()].sort((a,b)=>{
     const p=a.key.split('/'),q=b.key.split('/');
     for(let i=1;i<Math.min(p.length,q.length);i++)if(p[i]!==q[i])return p[i].localeCompare(q[i])||(p[i]<q[i]?-1:1);
     return p.length-q.length
   });
   roots=folders.filter(n=>!n.parent).map(n=>n.key);
   if(source){
     folders.unshift({key:favorites,name:'Favorites',depth:0});
     if(!compareSource78&&!Import78.viewOnly)folders.push({key:trash,name:'Recycle Bin',depth:0})
   }
   collapsed=new Set([...collapsed].filter(k=>nodes.get(k)?.branch));
   selected=new Set([...selected].filter(k=>folders.some(n=>n.key===k)));
   filterText='';
   if(enter){
     const id=returnId??S?.importId78;
     const current=id!=null?records.find(r=>r.key==='csv78:'+String(id)):records[docs.indexOf(S)];
     anchor=current&&!compareSource78?current.key:null;
     picks=new Set(anchor?[anchor]:[]);
     if(!compareSource78&&current?.item&&bookmark?.keys.has(current.key)){
       selected=new Set(bookmark.selected.filter(k=>folders.some(n=>n.key===k)));
       filterText=bookmark.filter;restoreScroll=bookmark.scrolls
     }
     if(!current||![...selected].some(k=>inFolder(current,k)))selected.clear();
     if(current?.item?.trash78&&!compareSource78)selected=new Set([trash]);
     if(!selected.size)selected=new Set(roots)
   }else{
     const valid=new Set(records.map(q=>q.key));
     picks=new Set([...picks].filter(id=>valid.has(id)));
     if(!selected.size&&roots.length)selected.add(roots[0])
   }
 }
 function metadata(q,i){
   const d=q.item?q.d:docs[i]?.d||q.d;
   const calendar=dateSection(d),folder=path(d);
   const values=[q.item?d.name:resultTitle78(d.resultName||d.name),d.createdBy||'',d.systemName||''];
   const key=source&&(d.fileDay78||d.fileMonth78)?calendar.label:folder;
   return {i,values,id:q.key,folder,key,day:calendar.order,date:calendar.label}
 }
 function rows(){
   const query=filterText.toLocaleLowerCase();
   const filters=[...selected];
   const current=records.map(metadata).filter(r=>filters.some(k=>inFolder(records[r.i],k))&&
     (!query||r.values.some(v=>v.toLocaleLowerCase().includes(query))||r.date.toLocaleLowerCase().includes(query)||
       records[r.i].item?.name.toLocaleLowerCase().includes(query)||
       records[r.i].item&&!records[r.i].item.month&&records[r.i].directory.toLocaleLowerCase().includes(query)));
   lookup=new Map(current.map(r=>[r.id,r.i]));
   updateSelection();
   const j=columns.indexOf(sort);
   const compare=(a,b)=>typeof a==='number'?(a<b?-1:a>b?1:0):a.localeCompare(b);
   current.sort((a,b)=>{
     const group=source?compare(a.day,b.day):compare(a.key,b.key);
     return group||(j<0?0:(ascending?1:-1)*compare(a.values[j],b.values[j]))||
       compare(a.folder,b.folder)||compare(a.values[0],b.values[0])||
       records[a.i].order-records[b.i].order
   });
   return current
 }
 function tree(){
   const hidden=new Set();
   return '<div role="tree" aria-multiselectable="true">'+folders.map(({key,parent,branch,depth,name},i)=>{
     if(parent&&(hidden.has(parent)||collapsed.has(parent))){hidden.add(key);return ''}
     const expanded=branch&&!collapsed.has(key),on=selected.has(key);
     const symbol=key===favorites?starIcon:key===trash?
       '<svg class="bin78" aria-hidden="true" viewBox="0 0 20 20"><path d="M3 5h14M8 5V2h4v3M5 5l1 13h8l1-13M8 9v5M12 9v5"/></svg>':
       icon('16-folder-'+(expanded?'open':'closed')+'-grey');
     return '<div class="folder78" role="treeitem" aria-selected="'+on+'" aria-level="'+(depth+1)+'" '+
       (branch?'aria-expanded="'+expanded+'" ':'')+'style="padding-left:'+(depth*19)+'px">'+
       (branch?'<button type="button" data-fold="'+i+'" aria-label="'+(expanded?'Collapse':'Expand')+'">'+(expanded?'◢':'▸')+'</button>':'<i></i>')+
       '<button type="button" data-folder="'+i+'" title="'+esc(key)+'">'+symbol+esc(name)+'</button></div>'
   }).join('')+'</div>'
 }
 function grid(){
   let last=null;
   const table=rows();
   visibleRows=[];dayGroups=[];
   const compact=table.every(({values})=>!values[1]&&!values[2]);
   const heads=(compact?columns.slice(0,1):columns).map((label,j)=>'<span><button type="button" data-bsort="'+j+'" aria-sort="'+(sort===label?ascending?'ascending':'descending':'none')+'">'+label+'</button></span>').join('');
   return '<div class="resgrid'+(source?' csvGrid78':'')+(compact?' compact78':'')+'"><div class="reshead"><span></span><span></span>'+heads+'</div>'+table.map(({i,key,values})=>{
     let header='';
     if(key!==last){
       const group=dayGroups.push([])-1;
       if(key)header='<h4 class="dayGroup78"><label><input type="checkbox" data-daygroup="'+group+'"><span>'+esc(key)+'</span></label></h4>';
       last=key
     }
     const {item,directory,duplicate}=records[i],title=item?.relative||values[0];
     const hint=duplicate&&directory!=='.'?'<small><bdi>'+esc(directory)+'</bdi></small>':'';
     const pinned=compareSource78&&docs[i]===compareSource78;
     if(!pinned){
       visibleRows.push(i);
       dayGroups.at(-1)?.push(i)
     }
     return header+'<div tabindex="-1" class="resrow '+(pinned?'selected pinned78 ':checked.has(i)?'selected ':'')+(hint?'duplicate78':'')+'" data-result="'+i+'" '+
       (item?'data-csv78="'+(docs[i]?'loaded':'catalog')+'" ':'')+'title="'+esc(title)+'"><span><input type="checkbox" '+(pinned?'checked disabled':checked.has(i)?'checked':'')+'></span><span></span>'+
       (compact?values.slice(0,1):values).map((v,j)=>'<span>'+(!j&&hint?'<bdi>'+esc(v)+'</bdi>'+hint:esc(v))+'</span>').join('')+starButton(item)+'</div>'
   }).join('')+'</div>'
 }
 function choose(e){
   const button=e.target.closest('[data-folder],[data-fold],[data-bsort]');
   if(!button)return false;
   const {folder,fold,bsort}=button.dataset;
   if(bsort!=null){
     const next=columns[+bsort];ascending=sort===next?!ascending:true;sort=next
   }else if(fold!=null){
     const k=folders[+fold].key;
     if(collapsed.has(k))collapsed.delete(k);else collapsed.add(k)
   }else{
     const k=folders[+folder].key;
     if(!e.ctrlKey||virtual(k)||[...selected].some(virtual))selected.clear();
     if(selected.has(k))selected.delete(k);
     else{
       for(const p of selected)if(within(p,k)||within(k,p))selected.delete(p);
       selected.add(k)
     }
     filterText='';$('#filter78').value='';anchor=null
   }
   resultsList();
   const selector=bsort!=null?'bsort':fold!=null?'fold':'folder';
   list.querySelector('[data-'+selector+'="'+button.dataset[selector]+'"]')?.focus({preventScroll:true});
   return true
 }
 function updateSelection(){
   checked=new Set([...picks].filter(id=>lookup.has(id)).map(id=>lookup.get(id)).filter(i=>!compareSource78||docs[i]!==compareSource78))
 }
 function pickResult(i,toggle,extend){
   const id=records[i].key;
   if(extend){
     const visible=visibleRows.map(i=>records[i].key);
     if(!visible.includes(anchor))anchor=[...picks].reverse().find(key=>visible.includes(key))??visible[0];
     const start=visible.indexOf(anchor),end=visible.indexOf(id);
     if(start>=0&&end>=0){
       if(!toggle)picks.clear();
       for(let k=start;k!==end;k+=start<end?1:-1)picks.add(visible[k]);
       picks.delete(id);picks.add(id);updateSelection();return
     }
   }
   if(!toggle)picks.clear();
   anchor=id;
   if(picks.has(id))picks.delete(id);else picks.add(id);
   updateSelection()
 }
 function syncDays(){
   for(const box of list.querySelectorAll('[data-daygroup]')){
     const rows=dayGroups[+box.dataset.daygroup];
     let count=0;
     for(const i of rows)if(checked.has(i))count++;
     box.disabled=!rows.length;
     box.checked=!!count&&count===rows.length;
     box.indeterminate=count>0&&count<rows.length
   }
 }
 function repaintSelection(){
   for(const row of list.querySelectorAll('.resrow:not(.pinned78)')){
     const on=checked.has(+row.dataset.result);
     if(row.classList.contains('selected')!==on)row.classList.toggle('selected',on);
     const box=row.querySelector('input');
     if(box.checked!==on)box.checked=on
   }
   syncDays();updateResultsPreview78()
 }
 function selectGroup(index=null){
   const all=index==null,rows=all?visibleRows:dayGroups[index];
   if(!rows?.length)return;
   if(all)picks.clear();
   const add=all||rows.some(i=>!checked.has(i));
   for(const i of rows){
     const id=records[i].key;
     if(add)picks.add(id);else picks.delete(id)
   }
   anchor=add?records[rows.at(-1)].key:null;
   updateSelection();repaintSelection()
 }
 function destination(row,button){
   const key=row?path(records[+row.dataset.result].d):button?folders[+button.dataset.folder].key:selected.size===1?[...selected][0]:null;
   if(!key||key==='/Results')return null;
   if(virtual(key))return {blocked:true};
   const rec=records.find(r=>r.item?.libraryId&&!r.item.trash78&&path(r.d)===key);
   if(!rec)return {blocked:true};
   return {key,target:rec.item.month?{month:rec.item.month,folder:''}:{month:'',folder:rec.item.folder||'Undated'}}
 }
 function reloadItems(items,ids,folder){
   const filter=filterText,coords=scrolls();
   files=readItems(items);source.items=items;build();
   if(folder&&folders.some(n=>n.key===folder)&&![...selected].some(k=>within(folder,k)))selected=new Set([folder]);
   filterText=filter;restoreScroll=coords;
   picks=new Set(ids.map(id=>'csv78:'+id));anchor=[...picks].at(-1)||null;
   previousClick={};resultsList()
 }
 return {build,grid,tree,choose,pickResult,start,chosen,load,resume,syncDays,selectGroup,repaintSelection,lockSelection,unlock,remember,position,destination,reloadItems,toggleStar,
   get inTrash(){return selected.has(trash)},get inFavorites(){return selected.has(favorites)},
   get configured(){return !!source},get pending(){return pending},get close(){return source?.close},
   get doubleClickMs(){return source?.doubleClickMs||500}}
})();
function leaveBrowser(){
 CsvCatalog78.preview(null);
 compareSource78=null;previousClick={};browsing=false;body.classList.remove('browse');list.innerHTML='';tab='Home'
}
function enterBrowser(returnId,source=null){
 compareSource78=source;
 if(S?.comparing)endComparison();
 if(S&&!docs.includes(S))S=docs.at(-1)||null;
 if(!isRef())refSwitch();
 previousClick={};ResultBrowser78.build(true,returnId);checked=new Set();browsing=true;body.classList.add('browse');
 tab='Results';refresh()
}
function resultsList(){
 if(!browsing)return;
 ResultMenu78.close();
 const previous=ResultBrowser78.position();
 const grid=ResultBrowser78.grid();
 list.innerHTML='<section><h3>Folders</h3>'+ResultBrowser78.tree()+'</section><section><h3>Results</h3>'+grid+'</section><section id="preview78"></section>';
 ResultDividers78.attach(list);
 ResultBrowser78.syncDays();
 updateResultsPreview78();
 list.querySelectorAll('section').forEach((node,i)=>{if(previous[i])node.scrollTo(...previous[i])})
}
function updateResultsPreview78(){
 const pick=ResultBrowser78.chosen().at(-1),item=pick?.s;
 const title=pick?.item?pick.d.name:resultTitle78(item?.d.resultName||item?.d.name);
 const details=item?[['Created By',item.d.createdBy],['System Used',item.d.systemName]]
   .filter(([,value])=>value).map(([label,value])=>'<p>'+label+'　 '+esc(value)+'</p>').join(''):'';
 const pane=$('#preview78');
 pane.innerHTML=(title?'<h3>'+esc(title)+'</h3>':'')+(item&&!pick.item?'<canvas width="404" height="235"></canvas>':'');
 CsvCatalog78.preview(pane,pick?.item);
 if(pick?.item?.relative&&/[\\/]/.test(pick.item.relative))pane.insertAdjacentHTML('beforeend','<p class="relative78">'+esc(pick.item.relative)+'</p>');
 if(details)pane.insertAdjacentHTML('beforeend',details);
 if(item&&!pick.item){
  const activeS=S;
  try{
   S={...item,fill:false,mask:false,legend:false,compare:false,phases:false,show:item.show.map((on,i)=>on&&item.d.curves[i].kind==='signal')};
   let x=coord(S,S.o.channel);S.v=view(S,x[0],x.at(-1));
   draw($('#preview78 canvas'))
  }finally{S=activeS}
 }
 const open=$('[data-do="resOpen"]'),compare=$('[data-do="resCompare"]');
 const batch=$('[data-do="batch78"]');
 if(batch)batch.disabled=ResultBrowser78.inTrash||busy||!checked.size;
 if(open)open.disabled=ResultBrowser78.inTrash||busy||checked.size!==1;
 if(compare)compare.disabled=ResultBrowser78.inTrash||busy||checked.size<(compareSource78?1:2)
}
tabs=function(){
 if(!isRef()||!S&&!browsing)return oldTabs();
 if(browsing){
  oldTabs(['Results']);
  nav.querySelectorAll('button[data-do]').forEach(b=>b.disabled=true)
 }else oldTabs()
 Workspace78.sync()
};
ribbon=function(){
 if(!isRef()||!S&&!browsing)return oldRibbon();
 if(browsing){
  $('#ribbon').className='resultsbar';
  const origin=compareSource78?.d;
  const name=origin?resultTitle78(origin.resultName||origin.name||origin.filename):'';
  one('#ribbon',band('Open Workspace',tool('resCompare','compare','Compare',false,checked.size<(origin?1:2)),
    origin?tool('cancelCompare78','close','Cancel'):tool('resOpen','folder-open','Open',false,checked.size!==1))+
  band('Arrange','<div class="pair"><label>'+icon('16-filter')+' Filter <input id="filter78" value="'+esc(filterText)+'"></label></div>')+
  band('Local Files',tool('localOpen78','csv-res','ZIP / RES / CSV<small>ZIP preferred</small>'))+
  (origin?'':band(Import78.viewOnly?'View only':'Import',tool('importDir78','folder-open','Batch Import'),
    Import78.viewOnly?'':tool('viewOnly78','view-only','View only')))+
  (origin?'':band('Export',Batch78.button(!checked.size)))+
  (origin||Import78.viewOnly?'':'<span class="spacer"></span><button data-do="library78" class="libraryMenu78">'+icon('16-folder-open-grey')+'<span>Library</span></button>')+
  (origin?band('Current Result','<span class="compareSource78" title="'+esc(name)+'">'+esc(name)+'</span>'):''));
  const local=$('#ribbon [data-do=localOpen78]');
  if(local){
    local.title=origin||Import78.viewOnly?'Open a UNICORN ZIP (recommended), RES, CSV or .uwork':'Import a UNICORN ZIP (recommended), RES or CSV. Original files stay in place.';
    local.setAttribute('aria-label','ZIP (recommended), RES, CSV')
  }
  const folderButton=$('#ribbon [data-do=importDir78]');
  if(folderButton)folderButton.title='Choose a folder with UNICORN ZIP, RES or CSV files.';
  const view=$('#ribbon [data-do=viewOnly78]');
  if(view)view.title='Open without copying to the library.';
  return
 }
 oldRibbon();
 if(S.comparing&&tab==='Home'){
  $('#ribbon [data-do=setMarks]')?.closest('.group')?.remove();
  if(S.tile){
    $('#ribbon [data-do=presentation]').disabled=true;
    $('#ribbon [data-do=full]').disabled=!TileZoom78.any(S);
  }
  $('#ribbon [data-do=exportdata]').closest('.group').outerHTML=band('View',tool('overlay78','overlay','Overlay',false,!S.tile),tool('tile78','tile','Tile',false,S.tile),Align78.button(S))+
    band('Export',Figure78.button(S),Batch78.button(false));
 }
};
const RightStack78=(()=>{
 const pane=$('#curvesPanel78'),stack=$('#curveStack78'),split=$('#axisSplit78');
 const signals=$('#channels'),inner=$('#compareSplit78'),results=$('#compareRows78');
 let active=null;
 function limits(bar){
   if(bar===split){
     const min=parseFloat(getComputedStyle(stack).minHeight);
     const max=pane.clientHeight-stack.offsetTop-split.offsetHeight-92;
     return {min,max:Math.max(min,max),start:stack.offsetHeight}
   }
   const style=getComputedStyle(stack);
   const max=pane.clientHeight-stack.offsetTop-split.offsetHeight-parseFloat(style.getPropertyValue('--reserve78'));
   const room=stack.style.height?stack.clientHeight:Math.max(parseFloat(style.minHeight),max);
   const fixed=inner.offsetHeight+$('#compareTitle78').offsetHeight+parseFloat(getComputedStyle(results).minHeight);
   return {min:32,max:Math.max(32,room-fixed),start:signals.offsetHeight}
 }
 function aria(bar,d){
   bar.setAttribute('aria-valuemin',d.min);
   bar.setAttribute('aria-valuemax',d.max);
   bar.setAttribute('aria-valuenow',d.start);
   bar.setAttribute('aria-valuetext',d.start+' px')
 }
 function paint(bar,h){
   if(bar===split){
     const locked=finite(h)&&h>0;
     stack.toggleAttribute('data-sized',locked);stack.style.height=locked?h+'px':''
   }
   else signals.style.flexBasis=h+'px'
 }
 function fit(s){
   if(active?.bar===inner||!pane.clientHeight||!pane.classList.contains('comparison78'))return;
   const pref=finite(s.compareSplit78)?s.compareSplit78:Math.min(150,signals.children.length*26);
   paint(inner,Math.max(32,Math.min(limits(inner).max,pref)))
 }
 function sync(s){
   if(active&&active.s!==s)end(false);
   if(!active)paint(split,s.axisSplit78)
 }
 function commit(d){
   const {bar,s,start,value}=d;
   if(!finite(value)||value===start||s!==S)return;
   const key=bar.id,old={[key]:s[key]};
   if(s.comparing)Curve78.noteView(s,old);else remember(s,{viewOnly78:old});
   s[key]=value
 }
 function move(e){
   const d=active;
   if(!d||e.pointerId!==d.id)return;
   const h=Math.max(d.min,Math.min(d.max,Math.round(d.start+e.clientY-d.y)));
   if(d.value===h)return;
   d.value=h;paint(d.bar,h)
 }
 function end(save){
   const d=active;if(!d)return;
   active=null;
   if(d.bar.hasPointerCapture(d.id))d.bar.releasePointerCapture(d.id);
   d.bar.classList.remove('moving78');
   delete main.dataset.resize78;main.style.removeProperty('--resizeCursor78');
   if(save)commit(d);
   if(S&&!browsing){sync(S);if(S.comparing)fit(S)}
 }
 for(const bar of [split,inner]){
   bar.onpointerdown=e=>{
     if(active||!e.isPrimary||e.button!==0||!S||browsing||main.dataset.resize78)return;
     e.preventDefault();closeMenus();cancelChartClicks();Pointer78.leave();
     active={bar,s:S,id:e.pointerId,y:e.clientY,...limits(bar)};
     bar.setPointerCapture(e.pointerId);bar.classList.add('moving78');
     main.dataset.resize78=bar.id;main.style.setProperty('--resizeCursor78','row-resize')
   };
   bar.onpointermove=move;
   bar.onpointerup=e=>{if(active?.id===e.pointerId){move(e);end(true)}};
   bar.onpointercancel=bar.onlostpointercapture=e=>{if(active?.id===e.pointerId)end(false)};
   bar.onkeydown=e=>{
     if(active||!S||browsing||!['ArrowUp','ArrowDown'].includes(e.key))return;
     e.preventDefault();e.stopPropagation();
     const d={bar,s:S,...limits(bar)};
     d.value=Math.max(d.min,Math.min(d.max,d.start+(e.key==='ArrowUp'?-1:1)*(e.shiftKey?1:8)));
     if(d.value!==d.start){commit(d);paint(bar,d.value)}
   }
 }
 window.addEventListener('keydown',e=>{
   if(active&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();end(false)}
 },true);
 window.addEventListener('blur',()=>end(false));
 window.addEventListener('resize',()=>end(false));
 const observer=new ResizeObserver(()=>{
   if(!S||browsing||!pane.clientHeight)return;
   aria(split,limits(split));
   if(S.comparing&&pane.classList.contains('comparison78')){
     fit(S);aria(inner,limits(inner))
   }
 });
 for(const el of [pane,stack,signals])observer.observe(el);
 return {sync,fit}
})();
const ComparePanels78=(()=>{
 const pane=$('#curvesPanel78'),top=$('#channels'),rows=$('#compareRows78');
 function render(s){
   pane.classList.add('comparison78');
   const choices=ComparisonSignals78.options(s);
   top.innerHTML=choices.map(({key,name,unit},i)=>{
     const on=key===(s.compareSignal78??'');
     return '<button type="button" class="compareSignal78" data-do="compareSignal78:'+i+'" aria-pressed="'+on+
       '" title="'+esc(name+' ('+unit+')')+'"><i></i><span>'+esc(name)+'</span><small>'+esc(unit)+'</small></button>'
   }).join('');
   RightStack78.fit(s);
   const pos=rows.scrollTop;
   rows.innerHTML=Curve78.comparisonRows(s);
   Curve78.bindComparisonRows(s);
   rows.scrollTop=pos
 }
 function hide(){
   if(!pane.classList.contains('comparison78'))return;
   pane.classList.remove('comparison78');top.style.removeProperty('flex-basis');
   rows.onclick=null;rows.replaceChildren()
 }
 return {render,hide}
})();
channelList=function(){
 if(!isRef()||!S?.comparing||browsing){ComparePanels78.hide();return oldChannels()}
 ComparePanels78.render(S)
};
function selectedDocs(){
 return S.comparing?(S.pick||[]).map(id=>docs.find(s=>s.d.id===id)).filter(Boolean).map(q=>typeof UVScope78!=='undefined'?UVScope78.forComparison(S,ComparisonSignals78.member(S,q)):q):docs
}
function comparisonZero(q){
 const value=injections(q.d,primary(q),q.o.key)[0];
 return finite(value)?value:0
}
// Compute display offsets only. X bounds are inclusive and in displayed units.
function alignReference78(series, lo, hi, mode = 'auto') {
  if (!series.length || !(lo <= hi) || !['auto', 'start', 'custom'].includes(mode)) return null;
  const finite = Number.isFinite;
  const median = a => {
    a.sort((u, v) => u - v);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  const curves = [];
  for (const {x, y, offset = 0} of series) {
    if (!x.length || y.length !== x.length || !finite(offset)) return null;
    const at = i => x[i] - offset;
    const bound = (v, after = false) => {
      let a = 0, b = x.length;
      while (a < b) {
        const i = (a + b) >>> 1, t = at(i);
        if (t < v || (after && t === v)) a = i + 1;
        else b = i;
      }
      return a;
    };
    curves.push({at, bound, y});
  }
  if (mode === 'start') {
    const values = [], points = [];
    for (const {at, bound, y} of curves) {
      let i = bound(lo);
      while (i < y.length && at(i) <= hi && !finite(y[i])) i++;
      if (i >= y.length || !(at(i) <= hi)) return null;
      values.push(y[i]);
      points.push(at(i));
    }
    return {values, lo: Math.min(...points), hi: Math.max(...points)};
  }
  if (mode === 'auto') {
    // Search only the first quarter of the common visible extent. Four adjacent
    // bins form a window, with a coarser grid for sparsely sampled series.
    for (const {at, y} of curves) {
      lo = Math.max(lo, at(0));
      hi = Math.min(hi, at(y.length - 1));
    }
    if (!(hi > lo)) return null;
    const end = lo + (hi - lo) / 4;
    const count = Math.min(40, ...curves.map(c => Math.floor((c.bound(end, true) - c.bound(lo)) / 2)));
    if (count < 4) return null;
    const edge = i => lo + (end - lo) * i / count;
    const ok = Array(count - 3).fill(true);
    for (const {bound, y} of curves) {
      // Limit sorting on dense runs, but retain even single-sample excursions.
      const bins = Array.from({length: count}, (_, k) => {
        const a = bound(edge(k)), b = bound(edge(k + 1), true);
        const s = [], n = Math.min(48, b - a);
        let min = Infinity, max = -Infinity;
        for (let j = a; j < b; j++) {
          if (!finite(y[j])) continue;
          if (y[j] < min) min = y[j];
          if (y[j] > max) max = y[j];
        }
        for (let j = 0; j < n; j++) {
          const v = y[a + Math.floor(j * (b - a - 1) / Math.max(1, n - 1))];
          if (finite(v)) s.push(v);
        }
        if (!s.length) return null;
        const mid = median(s);
        return {mid, min, max, mad: median(s.map(v => Math.abs(v - mid))), n: s.length};
      });
      const stable = ok.map((_, i) => {
        const w = bins.slice(i, i + 4);
        if (w.includes(null) || w.reduce((n, b) => n + b.n, 0) < 8) return null;
        const mids = w.map(b => b.mid);
        const noise = 1.483 * median(w.map(b => b.mad));
        if (Math.max(...mids) - Math.min(...mids) > 3 * noise ||
            Math.max(...w.map(b => b.max)) - Math.min(...w.map(b => b.min)) > 10 * noise) return null;
        return {mid: median(mids), noise};
      });
      // A startup trough can itself have a flat bottom. Compare stable levels,
      // favoring the upper part of the distribution over brief depressions.
      const present = bins.filter(Boolean);
      if (!present.length) return null;
      const shoulders = Math.min(present[0].mid, present[present.length - 1].mid);
      const good = stable.filter(w => w && w.mid >= shoulders - 6 * w.noise);
      if (!good.length) return null;
      good.sort((a, b) => a.mid - b.mid);
      const ref = good[Math.floor((good.length - 1) * 0.65)].mid;
      const noise = median(good.map(w => w.noise));
      stable.forEach((w, i) => {
        if (!w || w.noise > 4 * noise || Math.abs(w.mid - ref) > 6 * noise) ok[i] = false;
      });
    }
    const index = ok.indexOf(true);
    if (index < 0) return null;
    hi = edge(index + 4);
    lo = edge(index);
  }
  const values = [];
  for (const {bound, y} of curves) {
    const s = [], end = bound(hi, true);
    for (let i = bound(lo); i < end; i++) if (finite(y[i])) s.push(y[i]);
    if (!s.length) return null;
    values.push(median(s));
  }
  return {values, lo, hi};
}

const Align78=(()=>{
 const uv=q=>primary(q).role==='uv'||UVScope78.isUV(primary(q));
 const scale=()=>1;
 function valid(s,a){
   return a==null||(['auto','start','custom'].includes(a.mode)&&
     Number.isFinite(a.lo)&&Number.isFinite(a.hi)&&a.lo<=a.hi&&
     Array.isArray(a.values)&&a.values.length===s.pick.length&&a.values.every(Number.isFinite)&&selectedDocs().every(uv))
 }
 function shift(s,q,a=s.align78){
   return a?-a.values[s.pick.indexOf(q.d.id)]*scale(s,q):0
 }
 function sync(s){
   const rows=s.layouts;
   let spread=0;
   if(!s.align78&&s.dy){
     const ranges=rows.map(({q})=>range(coord(q,q.o.channel),primary(q).y,-Infinity,Infinity));
     spread=(Math.max(...ranges.map(r=>r[1]))-Math.min(...ranges.map(r=>r[0])))*s.dy/100
   }
   s.layouts=rows.map((row,i)=>({...row,dy:s.align78?shift(s,row.q):i*spread}))
 }
 function set(s,next){
   cancelChartClicks();closeMenus();
   const old=s.align78||null;
   Curve78.noteView(s,{align78:old,v:s.v,zoom:s.zoom,axis78:s.axis78,tileRanges78:s.tileRanges78});
   s.align78=next;
   sync(s);
   Axis78.alignView(s);
   if(s.tileRanges78){
     const tiles={...s.tileRanges78};
     for(const q of selectedDocs()){
       const id=q.d.id;
       if(!tiles[id]?.length)continue;
       const d=shift(s,q)-shift(s,q,old);
       tiles[id]=tiles[id].map(v=>({...v,b:v.b+d,t:v.t+d}))
     }
     s.tileRanges78=tiles
   }
   refresh()
 }
 function apply(s,mode,lo=s.v.l-s.offset,hi=s.v.r-s.offset){
   if(S!==s||!s.comparing||s.layouts.length<2||!(lo<hi))return false;
   const all=selectedDocs();
   if(!all.every(uv))return false;
   const series=all.map(q=>{
     const dx=s.tile?null:s.layouts.find(row=>row.q===q)?.dx;
     return {x:coord(q,q.o.channel),y:primary(q).y,offset:dx==null?comparisonZero(q):s.offset-dx}
   });
   const result=alignReference78(series,lo,hi,mode);
   if(!result)return false;
   const values=result.values.map((v,i)=>v/scale(s,all[i]));
   if(!values.every(Number.isFinite))return false;
   set(s,{mode,lo:result.lo,hi:result.hi,values});
   return true
 }
 function button(s){
   if(!selectedDocs().every(uv))return '';
   const on=!!s.align78,disabled=s.layouts.length<2;
   return '<div class="alignTools78"><button type="button" class="tool'+(on?' on':'')+'" data-do="align78" aria-pressed="'+on+'" '+
     (disabled&&!on?'disabled':'')+' title="Align Baselines">'+
     '<svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">'+
     '<path d="M3 26h26" stroke-dasharray="3 3"/><path d="M3 23h3C11 23 9 5 14 5s3 18 10 18h5"/>'+
     '<path stroke="var(--alignInk)" d="M3 23h8c5 0 5-11 9-11s3 11 9 11"/></svg><span>Align Baselines</span></button>'+
     '<button type="button" data-do="alignMenu78" aria-label="Baseline options" title="Baseline options" aria-haspopup="true" '+
     (disabled?'disabled':'')+'><svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true"><path fill="currentColor" d="M0 0h10L5 6z"/></svg></button></div>'
 }
 function menu(s,manual=false,reason=''){
   const anchor=$('#ribbon .alignTools78');
   if(!anchor||S!==s)return;
   const box=anchor.getBoundingClientRect(),px=v=>v+'px';
   closeMenus();
   const pop=document.createElement('div');
   pop.id='context78';pop.className='alignPop78';
   const place=()=>{
     pop.style.left=px(Math.max(4,Math.min(box.left,innerWidth-pop.offsetWidth-8)));
     pop.style.top=px(Math.max(4,Math.min(box.bottom+2,innerHeight-pop.offsetHeight-8)))
   };
   const note=document.createElement('div');
   note.className='alignNote78';note.setAttribute('role','status');
   function custom(){
     const a=s.align78;
     const fmt=v=>String(+v.toPrecision(10));
     const unit=/^ml$/i.test(s.unit)?'mL':s.unit;
     pop.innerHTML='<div class="alignUnits78"></div><label><span>From</span><input id="alignFrom78" type="number" step="any" required></label>'+
       '<label><span>To</span><input id="alignTo78" type="number" step="any" required></label><button type="button" data-do="alignApply78">Apply</button>';
     pop.firstElementChild.textContent='X ('+unit+')';
     const from=pop.querySelector('#alignFrom78'),to=pop.querySelector('#alignTo78');
     from.value=fmt(a?.mode==='custom'?a.lo:s.v.l-s.offset);
     to.value=fmt(a?.mode==='custom'?a.hi:s.v.r-s.offset);
     pop.append(note);note.textContent=reason;
     const confirm=pop.querySelector('button');
     confirm.onclick=e=>{
       e.stopPropagation();
       if(!apply(s,'custom',from.valueAsNumber,to.valueAsNumber)){
         note.textContent='Choose an X range containing samples from every curve.';place()
       }
     };
     pop.onkeydown=e=>{
       if(e.key==='Enter'){e.preventDefault();confirm.click()}
     };
     place();from.focus();from.select()
   }
   function choose(mode){
     if(mode==='custom')return custom();
     if(!apply(s,mode)){
       reason=mode==='auto'?'No stable start found. Select a baseline range.':'No common samples. Select a baseline range.';
       custom()
     }
   }
   pop.addEventListener('keydown',e=>{
     if(e.key==='Escape'){e.preventDefault();pop.remove();anchor.querySelector('button').focus()}
     e.stopPropagation()
   });
   document.body.append(pop);
   if(manual)return custom();
   for(const [mode,text] of [['auto','Auto'],['start','Start Point'],['custom','Custom Range…']]){
     const b=document.createElement('button');
     b.type='button';b.dataset.mode=mode;b.textContent=text;b.onclick=()=>choose(mode);
     b.classList.toggle('current78',mode===s.align78?.mode);
     pop.append(b)
   }
   if(s.align78){
     const {lo,hi}=s.align78;
     pop.append(note);
     note.textContent=[...new Set([lo,hi].map(v=>String(+v.toPrecision(5))))].join(' – ')+' '+(/^ml$/i.test(s.unit)?'mL':s.unit)
   }
   place();pop.querySelector('button').focus()
 }
 function toggle(s){
   if(s.align78)set(s,null);
   else if(!apply(s,'auto'))menu(s,true,'No stable start found. Select a baseline range.')
 }
 return {valid,shift,sync,button,menu,toggle}
})();

function comparisonLayout(s){
 const shown=selectedDocs().filter(a=>!s.hidden.has(a)),stats=[];
 if(s.legpos==null)s.legend=shown.some(q=>{
   const c=primary(q);
   return c.role!=='uv'&&!UVScope78.isUV(c)
 });
 let xmin=Infinity,xmax=-Infinity,ymin=Infinity,ymax=-Infinity;
 for(let q of shown){
   let u=primary(q),x=coord(q,q.o.channel),[b,t]=range(x,u.y,x[0],x.at(-1)),l=x[0]-comparisonZero(q),r=x.at(-1)-comparisonZero(q);
   stats.push({l,r,b,t,q});
   xmin=Math.min(xmin,l);xmax=Math.max(xmax,r);ymin=Math.min(ymin,b);ymax=Math.max(ymax,t)
 }
 let dx=(xmax-xmin)*s.dx/100,dy=(ymax-ymin)*s.dy/100;
 const order=selectedDocs();
 s.layouts=stats.map(({q},i)=>({q,dx:i*dx+s.offset-comparisonZero(q),dy:s.align78?Align78.shift(s,q):i*dy,co:comparisonInk78(order.indexOf(q))}));
 let b=Math.min(...stats.map((v,i)=>v.b+s.layouts[i].dy)),t=Math.max(...stats.map((v,i)=>v.t+s.layouts[i].dy));
 let span=t-b||1;
 s.v={l:Math.min(...stats.map((v,i)=>v.l+i*dx))+s.offset,r:Math.max(...stats.map((v,i)=>v.r+i*dx))+s.offset,b:b-.05*span,t:t+.05*span};s.zoom=[]
 Axis78.comparison(s)
}
const TileZoom78=(()=>{
 function layers(s){return s.tileRanges78??={}}
 function any(s){return Object.values(s.tileRanges78||{}).some(a=>a.length)}
 function remember(s){
   Curve78.noteView(s,{tileRanges78:structuredClone(layers(s)),lastTile78:s.lastTile78})
 }
 function restore(s){
   if(!any(s))return;
   remember(s);s.tileRanges78={};s.lastTile78=null;refresh()
 }
 function bind(s,q,cv){
   const id=q.d.id,initial=q.v,baseRange=q.axis78.ranges[0];
   let stack=layers(s)[id]||[],start=null;
   function setFrame(){
     const frame=stack.at(-1);
     q.v=frame||initial;
     q.axis78.ranges[0]=frame?{...baseRange,b:frame.b,t:frame.t,auto:false}:baseRange;
     cv.dataset.depth78=stack.length
   }
   setFrame();
   cv.style.touchAction='none';
   function current(){
     if(S!==s||!s.tile||!cv.isConnected||!cv.tileBox78)return;
     const [L,T,W,H,l,r,b,t]=cv.tileBox78;
     return {L,T,W,H,l,r,b,t}
   }
   function point(e,a){
     const bounds=cv.getBoundingClientRect();
     const x=(e.clientX-bounds.left)*cv.width/bounds.width;
     const y=(e.clientY-bounds.top)*cv.height/bounds.height;
     return {x:a.l+(x-a.L)/a.W*(a.r-a.l),y:a.t-(y-a.T)/a.H*(a.t-a.b),cx:x,cy:y}
   }
   const inside=(p,a)=>p.x>=a.l&&p.x<=a.r&&p.y>=a.b&&p.y<=a.t;
   function commit(next){
     if(!current()||next.length>ChartRules.maxDepth)return;
     remember(s);layers(s)[id]=stack=next;s.lastTile78=id;
     setFrame();draw(cv,q);renderTile(q,cv);tabs();ribbon()
   }
   function pop(){if(stack.length)commit(stack.slice(0,-1))}
   function escape(e){if(e.key==='Escape')clear()}
   function clear(){
     if(!start)return;
     const {bitmap,id}=start;
     start=null;
     window.removeEventListener('blur',clear);
     document.removeEventListener('keydown',escape,true);
     if(cv.hasPointerCapture(id))cv.releasePointerCapture(id);
     if(bitmap)cv.getContext('2d').drawImage(bitmap,0,0);
     cv.style.cursor=''
   }
   const moved=e=>Math.abs(e.clientX-start.x)>=4||Math.abs(e.clientY-start.y)>=4;
   cv.onpointerdown=e=>{
     const a=current();if(!a||!S.pan78||start||e.button!==0)return;
     const p=point(e,a);if(!inside(p,a))return;
     start={p,a,id:e.pointerId,x:e.clientX,y:e.clientY};cv.setPointerCapture(e.pointerId);
     window.addEventListener('blur',clear);
     document.addEventListener('keydown',escape,true)
   };
   cv.onpointermove=e=>{
     if(!start||start.id!==e.pointerId||!start.bitmap&&!moved(e))return;
     const {p,a}=start,end=point(e,a);
     if(!start.bitmap){
       const bitmap=start.bitmap=document.createElement('canvas');
       bitmap.width=cv.width;bitmap.height=cv.height;
       bitmap.getContext('2d').drawImage(cv,0,0);
       cv.style.cursor='move'
     }
     const g=cv.getContext('2d'),{L,T,W,H}=a;
     g.save();g.beginPath();g.rect(L,T,W,H);g.clip();
     g.fillStyle='#fff';g.fillRect(L,T,W,H);
     g.drawImage(start.bitmap,L,T,W,H,L+end.cx-p.cx,T+end.cy-p.cy,W,H);
     g.restore()
   };
   cv.onpointercancel=cv.onlostpointercapture=e=>{if(start?.id===e.pointerId)clear()};
   cv.onpointerup=e=>{
     if(!start||start.id!==e.pointerId)return;
     const {p,a}=start,end=point(e,a),dragged=moved(e);
     clear();
     if(!dragged)return;
     const next=ChartRules.pan(a,p.x-end.x,p.y-end.y);
     if(next)commit(stack.slice(0,-1).concat(next))
   };
   cv.ondblclick=e=>{if(!current()||start)return;e.preventDefault();pop()};
   cv.onwheel=e=>{
     const a=current();if(!a||!e.deltaY)return;
     const p=point(e,a);if(!inside(p,a))return;
     e.preventDefault();e.stopPropagation();
     if(start)return;
     if(e.deltaY>0)return pop();
     if(stack.length>=ChartRules.maxDepth)return;
     const width=initial.r-initial.l;
     const panned=stack.length&&Math.abs(stack[0].r-stack[0].l-width)<=width*1e-8;
     const next=ChartRules.wheelAt(a,p,stack.length-(panned?1:0));
     if(next)commit(stack.concat(next))
   }
 }
 return {bind,any,restore}
})();
function compareTiles(){
 const previous=$('#tile78')?.scrollTop??0;
 $('#tile78')?.remove();body.classList.toggle('tiling',!!(isRef()&&!browsing&&S?.comparing&&S.tile));
 if(!body.classList.contains('tiling'))return;
 const el=document.createElement('div');el.id='tile78';$('#plot').append(el);
 const keep=S;
 try{
  let src=selectedDocs().filter(q=>!keep.hidden.has(q));el.style.gridTemplateColumns='repeat('+Math.min(3,src.length)+',minmax(0,1fr))';
  for(let s of src){
   let cv=document.createElement('canvas');cv.width=872;cv.height=450;el.append(cv);
   S={...s,fill:false,line:false,compare:false,mask:false,phases:false,setMarks:false,styleIndex:null,
      tile78:true,showFractions78:keep.showFractions78,legend:keep.legend,legpos:keep.legpos,curveName:keep.curveName,
      resultName:keep.resultName,legendVariables78:keep.legendVariables78,
      offset:comparisonZero(s),show:s.show.map((_,i)=>i===s.o.channel),colors:[...s.colors]};
   Axis78.tileView(keep,S);TileZoom78.bind(keep,S,cv);
   const st=Curve78.compareStyle(keep,s.d.id);
   S.styles={[s.o.channel]:{...st,width:st?.width||1.3}};
   S.colors[s.o.channel]=st?.color||comparisonInk78(keep.pick.indexOf(s.d.id));draw(cv);renderTile(S,cv)
  }
 }finally{S=keep}
 el.scrollTop=previous
}
refresh=function(){
 if(browsing&&isRef()){
   body.classList.remove('tiling');$('#tile78')?.remove();
   ChromTabs78.render(null);tabs();ribbon();resultsList();return
 }
 oldRefresh();ChromTabs78.render(browsing?null:S);if(!S||!isRef()){body.classList.remove('tiling');return}
 compareTiles();if(!browsing)draw()
};
async function openSelected(compare,files=null){
 if(!browsing||ResultBrowser78.inTrash||busy||!(files?files.length:checked.size)||!ResultBrowser78.lockSelection())return;
 const origin=compareSource78,previous=S,opened=[];
 try{
   const rows=files?[]:ResultBrowser78.chosen();
   if(!origin)ResultBrowser78.remember(rows);
   let picked;
   if(files){
     if(!origin||files.some(f=>/\.uwork$/i.test(f.name)))throw Error('Select a UNICORN ZIP, RES or CSV.');
     leaveBrowser();
     for(const file of files){
       const q=await openFile(file);
       if(!q||!docs.includes(q))throw Error('Could not open result.');
       opened.push(q)
     }
     picked=opened.slice()
   }else picked=await ResultBrowser78.load(rows,!!origin||compare,opened);
   if(origin)picked.unshift(origin);
   if((origin||compare)&&picked.length>1){
      S=createComparison78(picked,origin);
      await Workspace78.reopenComparison(S);
      if(origin)S.returnToSource78=true
   }else S=picked[0];
   leaveBrowser();refresh()
 }catch(error){
   const failures=[];
   if(S?.comparing&&S!==previous)endComparison();
   for(const s of opened.reverse()){
     if(s.dirty||s.saving78||s.pendingPeak78)continue;
     try{await CsvCatalog78.release(s)}catch(e){failures.push(e.message)}
   }
   S=docs.includes(previous)?previous:docs.at(-1)||null;
   compareSource78=origin;ResultBrowser78.resume();
   if(failures.length)throw Error([error.message,...failures].join(' '));
   throw error
 }finally{ResultBrowser78.unlock()}
}
function createComparison78(picked,origin=null){
   Workspace78.checkAreas(picked);
   if(!picked.every(s=>s.unit.toLowerCase()===picked[0].unit.toLowerCase()&&primary(s).unit===primary(picked[0]).unit))throw Error('Select curves with matching units.');
   const sortState=initialComparisonOrder78(picked);
   const first=origin||picked[0];
   const group={...first,axis78:null,stashedPoints:null,originDoc:first,phases:false,legpos:undefined,curveName:true,offset:comparisonZero(first),...sortState,compare:true,comparing:true,pick:picked.map(v=>v.d.id),tile:false,hidden:new Set(),fill:false,line:false,mask:false,legend:false,resultName:true,dx:0,dy:0,tool:'pan',show:first.show.map((_,i)=>i===first.o.channel),sel:[],marks:[],undo:[],colors:[...first.colors],styles:{},styleIndex:null};
   group.pan78=false;group.axisSplit78=undefined;group.showFractions78=true;group.legendVariables78=[];
   UVScope78.initCompare(group);
   const old=S;
   try{S=group;comparisonLayout(group)}finally{S=old}
   return group
}
openFile=async function(file,...args){
 const wasBrowser=browsing;
 endComparison();if(browsing)leaveBrowser();
 try{return await oldOpen(file,...args)}
 catch(error){if(wasBrowser&&!browsing)ResultBrowser78.resume();throw error}
};
function endComparison(){
 if(!S?.comparing)return;
 if(typeof releaseChart78==='function')releaseChart78(S);
 S=S.originDoc;tab='Home'
}
action=async function(code,e){
 if(code==='undo'&&S&&!S.comparing&&S.undo.at(-1)?.viewOnly78){Object.assign(S,S.undo.pop().viewOnly78);refresh();return}
 if(code==='undo'&&S&&!S.comparing&&S.undo.at(-1)?.styleOnly78)return Curve78.undo(S);
 if(code==='undo'&&S?.comparing){
   if(!browsing)return Curve78.undo(S);
   return
 }
 if(isRef()){
  if(S?.comparing){
    if(code==='align78')return Align78.toggle(S);
    if(code==='alignMenu78')return Align78.menu(S);
    if(code==='tile78'){cancelChartClicks();S.tool='pan'}
    if(['save','export78','replay','add','show','exportdata'].includes(code))return;
    if(code.startsWith('compareSignal78:')){
      const option=ComparisonSignals78.options(S)[+code.split(':')[1]];
      if(option&&option.key!==(S.compareSignal78??'')){
        closeMenus();cancelChartClicks();
        if(ComparisonSignals78.change(S,option.key))refresh()
      }
      return
    }
    if(code.startsWith('hidecmp:')){
       let q=selectedDocs()[+code.split(':')[1]];
       if(!S.hidden.has(q)&&S.hidden.size>=S.pick.length-1)return;
       Curve78.noteVisibility(S);
       if(S.hidden.has(q))S.hidden.delete(q);else S.hidden.add(q);
       comparisonLayout(S);return refresh()
    }
    if(code.startsWith('style:')){
      const q=selectedDocs()[+code.split(':')[1]];
      if(!q)return;
      if(S.hidden.delete(q))comparisonLayout(S);
      return Curve78.setSelected(S,q)
    }
    if(code==='applycmp')return Curve78.applyAll(S);
    if(S.tile&&code==='full')return TileZoom78.restore(S);
    if(code==='fit')return Axis78.fitTiles(S);
    if(code==='full'&&!S.zoom.length){S.axis78=null;comparisonLayout(S);return refresh()}
  }
  if(code==='close'){
    closeMenus();if(browsing||ResultBrowser78.pending)return;
    if(S?.comparing){const home=S.returnToSource78;endComparison();if(home)refresh();else enterBrowser();return}
    const returnId=S?.importId78;
    if(S){
      const close=S.importId78!=null&&ResultBrowser78.close||CsvCatalog78.close;
      if(!await close(S)){refresh();return}
    }
    enterBrowser(returnId);return
  }
  if(code==='compareFrom78'){
    if(!S||browsing||S.comparing||ResultBrowser78.pending||Workspace78.pending)return;
    const source=S;
    closeMenus();cancelChartClicks();
    if(source.ready78)await source.ready78;
    if(source.pendingPeak78)await source.pendingPeak78;
    if(source.filterJob78)await source.filterJob78.done;
    if(S===source&&!browsing&&!busy&&!ResultBrowser78.pending)enterBrowser(undefined,source);
    return
  }
  if(code==='cancelCompare78'){
    if(compareSource78&&!ResultBrowser78.pending){leaveBrowser();refresh()}
    return
  }
  if(code==='importDir78')return Import78.folder();
  if(code==='viewOnly78')return Import78.view();
  if(code==='library78')return Import78.settings();
  if(code==='batch78')return Batch78.open();
  if(code==='localOpen78'&&!busy&&!ResultBrowser78.pending)return $('#file').click();
  if(code==='resOpen')return openSelected(false);
  if(code==='resCompare')return openSelected(true);
  if(code==='tile78'||code==='overlay78'){
    if(!S?.comparing||S.tile===(code==='tile78'))return;
    S.tile=code==='tile78';Axis78.comparison(S);refresh();return
  }
 }
 return oldAction(code,e)
};
let previousClick={};
list.addEventListener('click',e=>{
 if(ResultBrowser78.pending)return;
 const star=e.target.closest('.star78');
 if(star){previousClick={};ResultBrowser78.toggleStar(star,e).catch(showError);return}
 if(ResultBrowser78.choose(e)){previousClick={};return}
 const day=e.target.closest('[data-daygroup]');
 if(day){
   previousClick={};
   ResultBrowser78.selectGroup(+day.dataset.daygroup);
   return
 }
 let r=e.target.closest('[data-result]');if(!r)return;
 let i=Number(r.dataset.result);
 if(compareSource78&&docs[i]===compareSource78){previousClick={};return}
 const box=e.target.tagName==='INPUT';
 ResultBrowser78.pickResult(i,e.ctrlKey||box&&!e.shiftKey,e.shiftKey);
 if(!e.ctrlKey&&!e.shiftKey&&!box&&previousClick.i===i&&e.timeStamp-previousClick.t<(docs[i]?.d.doubleClickMs||ResultBrowser78.doubleClickMs)){previousClick={};return openSelected(false).catch(showError)}
 previousClick=box||e.shiftKey||e.ctrlKey?{}:{i,t:e.timeStamp};
 ResultBrowser78.repaintSelection();
 (box?r.querySelector('input'):r).focus({preventScroll:true})
});
document.addEventListener('input',e=>{
 if(e.target.id==='filter78'){previousClick={};filterText=e.target.value;resultsList()}
});
document.addEventListener('keydown',e=>{
 if($('#dialog').open)return;
 if(browsing&&(e.ctrlKey||e.metaKey)&&!e.altKey&&!e.shiftKey&&!e.isComposing&&e.key.toLowerCase()==='a'&&
     !document.querySelector('dialog[open]')&&!e.target.closest?.('textarea,select,[contenteditable],input:not([type=checkbox])')){
   e.preventDefault();e.stopImmediatePropagation();
   if(!e.repeat&&!busy&&!ResultBrowser78.pending){
     previousClick={};ResultBrowser78.selectGroup()
   }
   return
 }
 const browse=diagnostics78&&e.ctrlKey&&e.key.toLowerCase()==='b',cycle=diagnostics78&&e.ctrlKey&&e.key==='Tab';
 if(e.key==='F2'&&!diagnostics78)return;
 if(!browsing&&S?.comparing&&(browse||cycle||e.key==='F2')){
   e.preventDefault();e.stopImmediatePropagation();
   if(!e.repeat)Workspace78.leaveComparison(browse?'results':cycle?'next':'tools').catch(showError);
   return
 }
 if(browsing&&compareSource78&&e.key==='Escape'){
   e.preventDefault();e.stopImmediatePropagation();
   if(!ResultBrowser78.pending){leaveBrowser();refresh()}
   return
 }
 if(browse){e.preventDefault();if(!browsing&&!ResultBrowser78.pending)enterBrowser()}
 if(browsing&&e.key==='Enter'&&!e.target.closest('.star78')&&e.target.closest('.resrow')&&list.contains(e.target)&&
    !e.altKey&&!e.ctrlKey&&!e.shiftKey&&!e.isComposing){
   e.preventDefault();if(!e.repeat)openSelected(checked.size>1).catch(showError)
 }
 if(browsing&&(e.key==='F2'||e.key==='Escape')){
   if(!S||ResultBrowser78.pending){if(e.key==='F2'){e.preventDefault();e.stopImmediatePropagation()}return}
   leaveBrowser();refresh()
 }
},true);
const tipMap78={
 top:'DisplayLargestPeaks',reset:'ResetIntegration',
 full:'ZoomReset',marker:'ShowDataPoints',
 clear:'ClearDataPoints',close:'Close',setMarks:'ShowMethodMarks',phases:'ShowPhases',legpos:'LegendPlacement',curveName:'LegendCurveName',
 resultName:'LegendResultName',runrecord:'RunRecord',weight:'Weight',dash:'Dashes',pen:'Color',styleReset:'Reset',
 colsettings:'PeakTableColumnVisibility',resCompare:'Compare',compareFrom78:'Compare',resOpen:'Open',filter78:'Filter',
 overlay78:'Overlay',tile78:'Tile',applycmp:'ApplyStyleToAll'
};
function assignTips78(){
 if(!isRef())return;
 for(let el of document.querySelectorAll('#ribbon [data-do],#ribbon input,#ribbon select,#thead [data-do]')){
  let code=el.dataset.do||el.id;
  let key=tipMap78[code];
  if(!key||!en78['TooltipDescriptionFor'+key])continue;
  el.title=en78['TooltipDescriptionFor'+key];
 }
}
const observe78=new MutationObserver(assignTips78);
for(let el of [$('#ribbon'),$('#thead')])observe78.observe(el,{childList:true,subtree:true});
new ResizeObserver(()=>{
 if(S&&!browsing&&!(S.comparing&&S.tile)&&graph.clientWidth&&graph.clientHeight)draw()
}).observe(graph);

;
'use strict';
const FlowRules78=(()=>{
 const modes=['AnyVsAny','CapacityPlots','NormalizedWaterFlux','ProcessOptimization','DiafiltrationTimeOptimization'];
 // Relative water fluidity at 25 °C, in thousandths. Merck 00120342PU rev. 2, p. 26 (5–52 °C).
 const relativeFluidity=[
   1699,1648,1598,1551,1506,1463,1422,1383,1346,1310,1276,1243,
   1212,1181,1152,1125,1098,1072,1047,1023,1000,978,956,935,
   915,896,877,859,842,825,808,793,777,762,748,734,
   720,707,694,682,670,658,647,636,625,615,605,595
 ];
 // Four low-temperature compatibility points, outside the published range above.
 const cold=[1912,1856,1803,1750];
 const scales=[];
 function correctionScale(inF){
   const scale=inF?1:0;
   if(scales[scale])return scales[scale];
   const lookup=new Map();
   const rows=cold.concat(relativeFluidity).map((thousandths,i)=>{
     const degree=i+1,reported=inF?(160+9*degree)/5:degree;
     const value=thousandths/1000;
     if(Number.isInteger(reported))lookup.set(reported,value);
     return [reported,value]
   });
   return scales[scale]={rows,lookup}
 }
 const table=inF=>correctionScale(inF).rows;
 function round(x,n=0){
   if(Math.abs(x)>=1e16)return x;
   let m=10**n,z=x*m,k=Math.floor(z);
   return (z-k===.5?(k%2===0?k:k+1):Math.round(z))/m
 }
 function factor(t,inF=false){
   // Preserve legacy interpolation on integer temperature keys, including the fallback for absent keys.
   const degree=Math.trunc(t)%100,{lookup}=correctionScale(inF);
   const lower=lookup.get(degree)??1,upper=lookup.get(degree+1)??1;
   return lower+(upper-lower)*(t-degree)
 }
 function index(grid,val,end=false){
   let l=0,r=grid.length;
   while(l<r){const m=l+((r-l)>>1);if(grid[m]<val||end&&grid[m]===val)l=m+1;else r=m}
   return l
 }
 function windowFor(lo,hi){
   let d=Math.fround(round((hi-lo)/4,2));return [lo+d,hi-d]
 }
 function region(c,a,b){
   const first=index(c.x,a),count=index(c.x,b,true)-first;
   return {first,count,at:i=>c.y[first+i]}
 }
 function series(mode,inputs){
   if(![0,1,4].includes(mode))throw Error('Expected a two-curve analyzer');
   let n=0;
   const ranges=inputs.map(({first,second,start,end})=>{
     const a=region(first,start,end),b=region(second,start,end);
     n=Math.max(n,Math.min(a.count,b.count));return [a,b]
   });
   if(n>200)n=Math.trunc(n/(Math.trunc(n/200)+1));
   return inputs.map(({first,second,area},i)=>{
     const [a,b]=ranges[i],points=[],ra=a.count/n,rb=b.count/n;
     const scale=mode===1&&area!==0?(first.xunit==='l'?area:1000*area):1;
     if(a.count>0&&b.count>0&&scale>0&&Number.isFinite(scale)){
       for(let j=0;j<n;j++){
         const x=b.at(Math.trunc(j*rb)),y=a.at(Math.trunc(j*ra));
         points.push([x/scale,mode===4?y*x:y])
       }
     }
     const xunit=mode===1?'l/m²':second.unit;
     const unit=mode===4?[second.unit,first.unit].filter(Boolean).join(' * '):first.unit;
     return {points,xunit,unit}
   })
 }
 function mean(c,marker,seconds,clocks){
   const t=c.t?.length?c.t:/^(min|s|sec)$/i.test(c.xunit)?c.x:null;
   if(!t||t.length<2||t.length!==c.y.length)return null;
   const k=/^(s|sec)$/i.test(c.t?.length?c.tunit:c.xunit)?60:1;
   const step=Math.fround((t[t.length-1]-t[0])/(t.length-1)/k),start=Math.fround(t[0]/k);
   if(!(step>0))return null;
   let valid=clocks?.get(t)?.get(k);
   if(valid===undefined){
     valid=true;
     for(let i=1;i<t.length;i++){
       if(!Number.isFinite(t[i])||Math.abs(t[i]/k-start-i*step)>Math.max(.001*step,1e-6*Math.abs(t[i]/k))){valid=false;break}
     }
     if(clocks){
       if(!clocks.has(t))clocks.set(t,new Map());
       clocks.get(t).set(k,valid)
     }
   }
   if(!valid)return null;
   const left=Math.max(0,round((marker-seconds/60-start)/step)),right=Math.min(t.length-1,round((marker-start)/step));
   if(right<left)return null;
   let total=0;for(let i=left;i<=right;i++)total+=c.y[i];
   return Math.fround(total/(right-left+1))
 }
 function water(curves,marker,seconds,correct,f,clocks){
   if(curves.length!==3||seconds<0||seconds>150)return null;
   const values=curves.map(c=>mean(c,marker,seconds,clocks));
   if(values.some(x=>!Number.isFinite(x)))return null;
   let [a,b,c]=values,ratio=correct?round(factor(c,f),3):1;
   return [...values.map(v=>round(v,3)),ratio,round(a*(b!==0?ratio/b:1),3)]
 }
 function process(rows,y,x){
   return rows.filter(r=>Number.isFinite(r[x])&&Number.isFinite(r[y])).map(r=>[r[x],r[y]])
 }
 function csv(name,head,rows){
   const q=t=>'"'+String(t??'').replace(/"/g,'""')+'"';
   return name+'\r\n'+[head,...rows].map(r=>r.map(q).join(',')).join('\r\n')+'\r\n'
 }
 return {modes,round,table,factor,mean,water,windowFor,index,series,process,csv}
})();
if(typeof module!=='undefined')module.exports=FlowRules78;

;
'use strict';
const Flow78=(()=>{
 const f=FlowRules78,labels=['Any vs Any','Capacity Plots','NWF','Process Optimization','Diafiltration Time Optimization'];
 const icons=['any-vs-any','capacity-plot','nwf','process-optimization','diafiltration'];
 const section=document.createElement('section');section.id='flow78';main.before(section);
 const colors=['#3b73b9','#ed8000','#76b900','#711371','#ee3324','#1c1c1c','#08a5e1','#89abd5'];
 const state=()=>v.modes[v.mode];
 let v=null,frame=null,drag=null;
 const visible=()=>v!==null;
 const chrom=d=>d.chromatogramOrder?.[0]||d.curves.find(c=>c.kind==='signal')?.chrom;
 const curves=(d,key=chrom(d))=>d.curves.filter(c=>c.kind==='signal'&&c.chrom===key&&c.y?.length>1&&c.role!=='baseline');
 const flux=c=>c.fields?.CurveDataType==='Flux'||/^flux/i.test((c.name||'').trim());
 function plainRole(c){
   const k=(c?.name||'').trim().toLowerCase().replace(/[ _-]/g,'');
   if(['permvol','permvt','permeatevolume'].includes(k))return 'permvol';
   if(['temp','temperature'].includes(k))return 'temp';
   if(['tmp','transmembranepressure'].includes(k))return 'tmp';
   if(k==='flux')return 'flux';
   if(k==='conc'||k==='concentration')return 'conc';
   return null
 }
 function commonSignals(items){
   const src=items.map(q=>[...q.t.values()]);
   const canonical=src[0],names=[];
   for(const c of canonical){
     const key=c.name,role=plainRole(c);
     const group=src.map((row,i)=>{
       const direct=items[i].t.get(key);
       if(direct)return direct;
       if(!diagnostics78||!role||canonical.filter(k=>plainRole(k)===role).length!==1)return;
       const aliases=row.filter(k=>plainRole(k)===role);
       return aliases.length===1?aliases[0]:undefined
     });
     if(group.some(t=>!t||t.unit!==c.unit))continue;
     if(group.some((t,i)=>names.some(k=>items[i].t.get(k)===t)))continue;
     names.push(key);
     group.forEach((t,i)=>items[i].t.set(key,t))
   }
   return names
 }
 const documents=s=>(s.comparing?selectedDocs():[s]).map(q=>q.d);
 function available(s){
   if(!s)return false;
   const docs=documents(s),type=docs[0]?.systemType;
   if(!docs.length||docs.some(d=>d.resultPurpose==='DoE'))return false;
   const area=window.Workspace78?.area(type)??'Unknown';
   if(area==='Filtration')return true;
   if(area!=='Unknown'&&!(area==='Chromatography'&&(type==='AKTAchromatography'||String(type)==='1')))return false;
   return docs.every(d=>curves(d).some(flux))
 }
 function signals(d,key){
   const map=new Map();
   for(let c of curves(d,key)){
     if(map.has(c.name))throw Error('Curve name is ambiguous. '+c.name);
     map.set(c.name,c)
   }
   return map
 }
 function unitTime(c){return c.t?.length?c.tunit:c.xunit}
 function times(c){return c.t?.length?c.t:c.x}
 const seconds=c=>/^(sec|s)$/i.test(unitTime(c));
 const timeAxis=c=>/^(min|sec|s)$/i.test(unitTime(c));
 function input(d,key,doc){
   const t=signals(d,key),ref=[...t.values()].find(flux)??[...t.values()][0];
   const log=d.curves.find(c=>c.kind==='event'&&c.chrom===key&&c.unit==='Logbook');
   const events=(log?.eventLabels??log?.y??[]).map((text,j)=>({
     text:String(text),vol:(log.eventVolumes??(log.timeOnly?[]:log.x))?.[j],
     time:(log.eventTimes??log.t??(/^(min|s|sec)$/i.test(log.xunit)?log.x:[]))?.[j]
   }));
   const name=d.resultName||d.name,label=key?key+':'+name:name;
   return {d,t,events,ref,label,name,doc}
 }
 function axisCurve(c,mode){
   if(!c||mode===1||!c.t?.length)return c;
   return {...c,x:c.t,xunit:c.tunit}
 }
 function eventSettings(q,mode){
   const c=axisCurve(q.ref,mode),a=c.x[0],b=c.x.at(-1),windows=[],marks=[];
   const tag=['ANY_VS_ANY','CAPACITY',null,null,'DFTIMEOPT'][mode];
   const mark=mode===2?'NORMALISEDWATERFLUX':mode===3?'PROCESSOPTIMISATION':null;
   let start=null,area=null;
   for(const ev of q.events){
     const key=ev.text.toUpperCase(),pos=mode===1?ev.vol:ev.time;
     if(mark&&Number.isFinite(ev.time)&&key.includes(mark)){
       const t=f.round(Math.fround(ev.time),3);if(!marks.includes(t))marks.push(t)
     }
     if(mode===1&&area===null&&ev.text.includes('Total_Membrane_Surface_Area')){
       const parts=ev.text.split(/ +/).filter(Boolean),x=Number(parts.at(-2));
       if(Number.isFinite(x)&&x>0)area=/cm[²2]/.test(parts.at(-1))?x/10000:x
     }
     if(!tag||!Number.isFinite(pos))continue;
     if(start===null&&key.includes('START_EVAL_WINDOW '+tag))start=f.round(Math.fround(pos),3);
     if(key.includes('STOP_EVAL_WINDOW '+tag)&&start!==null){
       const end=Math.fround(f.round(Math.fround(pos),2));
       if(end>start)windows.push([start,end]);
       start=null
     }
   }
   if(!windows.length)windows.push(f.windowFor(a,b));
   return {windows,marks,area:mode===1?(area??0):null}
 }
 const external=()=>v.mode===1&&state().names[0]==='External';
 const timed=()=>v.mode===2||v.mode===3;
 const hasTable=()=>timed()||external();
 const allowedExport=()=>hasTable();
 const header=(name,unit)=>name+(unit?'\n('+unit+')':'');
 const extra=p=>p.extra.filter(k=>!p.names.includes(k));
 const selected=p=>p.on.flatMap((active,i)=>active?[i]:[]);
 const zooms=p=>p.zoom[v.expanded||external()?v.items.length:p.index];
 const idOrder=(names,q)=>names.slice().sort((a,b)=>(q.t.get(a).number??Infinity)-(q.t.get(b).number??Infinity));
 function initialNames(i,names,q){
   const first=names.find(k=>flux(q.t.get(k)))??idOrder(names,q)[0],rest=names.filter(n=>n!==first);
   if(i===1){
     const perm=names.find(k=>plainRole(q.t.get(k))==='permvol')??names.find(k=>k.includes('PermVol')||/^PermVol/i.test(k))??names.find(k=>k.includes('Perm_VT')||/^Perm_VT/i.test(k));
     if(!perm)throw Error('Capacity Plots 需要所有结果共有的 PermVol 或 Perm_VT 曲线。');
     return [first,perm]
   }
   const second=rest.find(n=>i===4?/^conc/i.test(n):/tmp/i.test(n)||plainRole(q.t.get(n))==='tmp')??idOrder(rest,q)[0];
   if(i!==2)return [first,second];
   const left=rest.filter(n=>n!==second);
   if(!left.length)throw Error('NWF 需要至少三条共有曲线。');
   return [first,second,left.find(n=>/temp|TE161|TE162/i.test(n))??idOrder(left,q)[0]]
 }
 function newMode(i){
   const names=initialNames(i,v.names,v.items[0]),presets=v.items.map(q=>eventSettings(q,i));
   const areas=new Map();presets.forEach(({area},j)=>{if(area)areas.set(v.items[j].doc,area)});
   return {names,extra:[],area:presets.map((q,j)=>areas.get(v.items[j].doc)??q.area),index:0,win:presets.map(()=>0),
     windows:presets.map(q=>q.windows),marks:presets.map(q=>q.marks),on:v.items.map(()=>true),
     labels:v.items.map(q=>q.label),overlay:true,seconds:15,correction:true,fahrenheit:false,
     extName:'External',extUnit:'',extRows:v.items.map(q=>q.events.filter(a=>a.text.toUpperCase().includes('SET_EVAL_MARK EXTDATA_VS_CAPACITY')&&Number.isFinite(a.vol)).map(a=>[f.round(Math.fround(a.vol),3),0])),
     zoom:Array.from({length:v.items.length+1},()=>[]),marker:null,choice:[],sort:null,rename:0}
 }
 function prepare(s){
   const docs=documents(s);
   if(!available(s)||!docs.every(d=>curves(d).some(flux)))throw Error('Filtration Analysis 需要每个结果都有 Flux 曲线。');
   const items=docs.flatMap((d,j)=>{
     const keys=[...new Set([chrom(d),...d.curves.filter(c=>c.kind==='signal').map(c=>c.chrom)])];
     return keys.filter(key=>curves(d,key).some(flux)).map(key=>input(d,key,j))
   });
   const names=commonSignals(items);
   if(names.length<2)throw Error('至少需要两条各结果共有的信号曲线。');
   return {mode:0,modes:Array(5).fill(null),items,names,owner:s,instance:{},points:false,expanded:false,panes:[true,true]}
 }
 function display(){
   tab=v.expanded?'Home':'Filtration';cancelChartClicks();body.classList.add('flowing78');closeMenus();render()
 }
 function open(s){
   v=prepare(s);
   try{v.modes[0]=newMode(0);display()}catch(e){leave();throw e}
 }
 function leave(){
   stopMarker();closeCorrection();v=null;drag=null;body.classList.remove('flowing78');section.replaceChildren();tab='Home';
   if(frame!==null)cancelAnimationFrame(frame);frame=null
 }
 function suspendForOpen(){
   const previous=v;
   leave();
   return ()=>{v=previous;body.classList.add('flowing78')}
 }
 function mode(i){
   if(v.expanded)return;
   if(!v.modes[i])v.modes[i]=newMode(i);
   v.mode=i;render()
 }
 function items(){
   const p=state();
   return v.items.map((q,i)=>{
     const [first,second,third]=p.names.map(n=>axisCurve(q.t.get(n),v.mode)),[start,end]=p.windows[i][p.win[i]];
     return {first:first??second,second,third,start,end,area:p.area[i],label:p.labels[i],i}
   })
 }
 function findY(c,x){
   const t=times(c),i=f.index(t,x,true)-1,j=f.index(t,x);
   const a=t[i]??0,b=t[j]??0,y=c.y[i]??0,z=c.y[j]??0;
   return a===b?y:y+(z-y)/(b-a)*(x-a)
 }
 function grouped(p){
   const a=selected(p);
   if(v.mode===2||external()&&!p.overlay)return [a];
   if(v.mode===3&&!p.overlay){
     const groups=new Map();
     for(const i of a){const id=v.items[i].doc;if(!groups.has(id))groups.set(id,[]);groups.get(id).push(i)}
     return [...groups.values()]
   }
   return a.map(i=>[i])
 }
 function pairs(){
   const p=state(),src=items(),groups=grouped(p),clocks=new WeakMap();
   if(!hasTable())return f.series(v.mode,selected(p).map(i=>src[i])).map((r,j)=>{
     const indices=groups[j],i=indices[0];
     return {...r,indices,i,label:p.labels[i],rows:r.points,head:[v.mode===1?'Capacity':p.names[1],v.mode===4?p.names[1]+' * '+p.names[0]:p.names[0]]}
   });
   return groups.map(indices=>{
     const i=indices[0],a=src[i],q=v.items[i],rows=[],refs=[],points=[],pointRows=[];
     const t=times(q.ref),timeUnit=seconds(q.ref)?'min':unitTime(q.ref);
     const col=k=>header(k,q.t.get(k)?.unit);
     const extras=extra(p);
     const unit=v.mode===2?'('+[a.first.unit,a.second.unit].filter(Boolean).join(' / ')+')':external()?p.extUnit:a.first.unit;
     const xunit=v.mode===2?'DataPoint':external()?'l/m²':a.second.unit;
     const tableName=v.mode===2||external()&&!p.overlay?'Value Table':p.overlay?q.label:q.name;
     const head=external()?[col(p.names[1]),header(p.extName,p.extUnit),'Result Information','Filter Area\n(m2)']:
       [header('Time',timeUnit),...(v.mode===2?[...p.names.map(k=>header(k+'  (Avg)',q.t.get(k).unit)),'Correction\nFactor',unit==='()'?'NWF':'NWF\n'+unit]:p.names.map(col)),'Result Information',...extras.map(col)];
     for(const j of indices){
       const m=src[j],q=v.items[j],ref=q.label;
       const entries=external()?p.extRows[j]:p.marks[j];
       const order=entries.map((_,k)=>k).sort((a,b)=>external()?(entries[a][0]??-Infinity)-(entries[b][0]??-Infinity):entries[a]-entries[b]);
       for(const k of order){
         const t=entries[k];
         let row,pair;
         if(external()){
           const [x,y]=t;
           row=[x,y,ref,p.area[j]];
           const denominator=p.overlay?1000*p.area[j]:0;
           if(Number.isFinite(x)&&Number.isFinite(y))pair=[x/(denominator===0?1:denominator),y]
         }else{
           const at=c=>f.round(findY(c,t*(seconds(c)?60:1)),3);
           if(v.mode===2){
             const r=f.water([m.first,m.second,m.third],t,p.seconds,p.correction,p.fahrenheit,clocks);
             if(!r)continue;
             row=[t,...r,ref];pair=[points.length+1,r[4]]
           }else{
             row=[t,at(m.first),at(m.second),ref];pair=[row[2],row[1]]
           }
           for(const name of extras)row.push(at(q.t.get(name)))
         }
         if(pair&&pair.every(Number.isFinite)){points.push(pair);pointRows.push(rows.length)}
         rows.push(row);refs.push([j,k])
       }
     }
     return {rows,points,pointRows,refs,indices,i,label:p.labels[i],tableName,head,xunit,unit}
   })
 }
 function chosen(p=state()){return p.results.find(r=>r.indices.includes(p.index))??p.results[0]}
 function choices(j){
   const a=v.mode===1?[...v.names.filter(k=>k!==state().names[1]&&k!=='External'),'External']:v.names;
   return pick('flowCurve'+(j+1),a.map(k=>[k,k]),state().names[j]).replace('<select ','<select aria-label="Formula Curve '+(j+1)+'" ')
 }
 function formula(){
   const p=state(),i=v.mode;
   if(i===1)return choices(0)+' vs Capacity';
   if(i===2)return '( '+choices(0)+' * '+choices(2)+' corr) / '+choices(1);
   if(i===4)return '( '+esc(p.names[1])+' * '+choices(0)+' ) vs '+choices(1);
   return choices(0)+' vs '+choices(1)
 }
 function ribbonContent(){
   closeCorrection();
   const i=v.mode,p=state(),z=zooms(p),ids=p.results.map(r=>r.i);
   if(!ids.includes(p.rename))p.rename=ids[0];
   nav.innerHTML=['Home','Filtration'].map(k=>'<button data-tab="'+k+'" class="'+(k===tab?'sel':'')+'">'+k+'</button>').join('')+
     '<span class="spacer"></span>'+quick('close','16-close-red','Close Result(s)');
   let html='';
   if(tab==='Home'){
     html=band('Copy to Clipboard',tool('flowPresentation','presentation','Presentation'),tool('flowCopy','window','Window'))+
       band('Export',tool('flowExport','export','Export Table Data',false,!allowedExport()))+
       (i===2||external()&&!p.overlay?'':band('Rename Result Curve','<div class="pair">'+pick('flowRename',ids.map(j=>[j,p.labels[j]]),p.rename)+
       '<input aria-label="Rename Result Curve" maxlength="255" id="flowName" value="'+esc(p.labels[p.rename])+'"></div>'))+
       band('Zoom',tool('flowFull','reset','Reset',false,!z.length))+
       band('Show In Chart',tool('flowPoints','data-points','Data Points',v.points))+
       band('Close',tool('close','close-red','Close Result(s)'))
   }else{
     html=band('Filtration Analysis',...labels.map((label,j)=>tool('flowMode'+j,'filtration-'+icons[j],label,i===j)))+
       band('Formula Curves','<div class="flowFormula">'+formula()+'</div>');
     if(external())html+=band('Set Unit/Define External Signal','<div class="pair"><label>Name <input id="flowExtName" maxlength="20" value="'+esc(p.extName)+'"></label><label>Unit <input id="flowExtUnit" maxlength="15" value="'+esc(p.extUnit)+'"></label></div>');
     else if(i===1)html+=band('Filter Area',numBox('flowArea',p.area[p.index]??'',99999,0,'any',false)+' m²');
     if(i===2){
       html+=band('Average Calculation Window (Avg)',numBox('flowAverage',p.seconds,150,0,1,false)+' Sec')+
       band('Temperature Settings','<div class="pair"><label><input type="radio" name="flowTemp" value="C" '+(!p.fahrenheit?'checked':'')+'>°C</label><label><input type="radio" name="flowTemp" value="F" '+(p.fahrenheit?'checked':'')+'>°F</label></div>'+
         '<div class="pair"><button data-do="flowCorrection" class="'+(p.correction?'on':'')+'">Temperature Correction</button><button data-do="flowTempTable">Temperature Correction Table ▾</button></div>')
     }else if(!external()&&p.windows[p.index].length>1){
       html+=band('Select Analysis Window',pick('flowWindow',p.windows[p.index].map((_,k)=>[k,'Analysis Window '+(k+1)]),p.win[p.index]))
     }
     if(i===3||external())html+=band('Grouping',tool('flowOverlay','overlay','Data Overlay',p.overlay))
   }
   $('#ribbon').className='flowRibbon';one('#ribbon',html);
   if(tab==='Filtration'&&i===2&&!p.correction)$('#ribbon').querySelectorAll('[name=flowTemp],[data-do=flowTempTable]').forEach(el=>el.disabled=true);
   if(tab==='Filtration'&&v.expanded)$('#ribbon').querySelectorAll('select,input,button').forEach(el=>el.disabled=true);
 }
 function value(n){return n==null?'':Number.isFinite(n)?String(+n.toPrecision(7)):esc(n)}
 function table(r){
   const p=state(),order=r.rows.map((_,j)=>j);
   if(p.sort){
     const {key,dir}=p.sort;
     order.sort((a,b)=>{
       const x=r.rows[a][key],y=r.rows[b][key];
       return dir*(typeof x==='number'&&typeof y==='number'?x-y:String(x??'').localeCompare(String(y??'')))
     })
   }
   return '<table aria-label="'+esc(r.tableName)+'"><thead><tr>'+r.head.map((h,j)=>'<th tabindex="0" data-flow-sort="'+j+'">'+esc(h)+(p.sort?.key===j?(p.sort.dir===1?' ▴':' ▾'):'')+'</th>').join('')+'</tr></thead><tbody>'+
     order.map(j=>'<tr tabindex="0" data-row="'+j+'" class="'+(p.choice.includes(j)?'current':'')+'">'+r.rows[j].map((a,col)=>'<td>'+(external()&&col<2?
       '<input type="text" inputmode="decimal" maxlength="10" data-row-id="'+j+'" data-col="'+col+'" value="'+esc(a??'')+'">':value(a))+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
 }
 function sidePanel(){
   const p=state(),formula=p.names;
   const list=(k,title,inner)=>'<div class="flowSide'+(v.panes[k]?'':' collapsed')+'"><button data-do="flowPane'+k+'" aria-expanded="'+v.panes[k]+'">'+title+'<span>'+(v.panes[k]?'×':'‹')+'</span></button><div>'+inner+'</div></div>';
   const checks=v.names.map((name,j)=>'<label><input type="checkbox" data-flow-signal="'+j+'" '+(formula.includes(name)?'checked disabled':p.extra.includes(name)?'checked':'')+'>'+esc(name)+'</label>').join('');
   const chrom=v.items.map((q,i)=>'<label><input type="checkbox" data-flow-chrom="'+i+'" '+(p.on[i]?'checked':'')+'>'+esc(q.label)+'</label>').join('');
   return '<fieldset class="flowSidePanel" '+(v.expanded?'disabled':'')+'>'+(external()?'':list(0,'Curves',checks))+list(1,'Chromatograms',chrom)+'</fieldset>'
 }
 function render(){
   if(frame!==null)cancelAnimationFrame(frame);frame=null;
   const p=state(),i=p.index,a=items()[i];
   p.results=pairs();ribbonContent();
   let warning='';
   if(v.mode===1&&selected(p).some(j=>p.area[j]===0))warning='Filter Area 为 0 时，7.8 保留原横坐标值。';
   if(external()&&!p.overlay)warning='合并值表使用独立的零面积设置，横坐标保留原值。';
   if(v.mode===2&&p.marks[i].length&&!p.results[0].refs.some(ref=>ref[0]===i))warning='NWF 需要等时间间隔的三条曲线和有效的时间标记。';
   const w=p.windows[i][p.win[i]],r=chosen(p);
   const range=timed()?'':'<span>Analysis Window '+(p.win[i]+1)+'</span>'+numBox('flowStart',w[0],a.first.x.at(-1),a.first.x[0],'any',false)+' – '+numBox('flowEnd',w[1],a.first.x.at(-1),a.first.x[0],'any',false)+' '+esc(a.first.xunit);
   const tabs=selected(p).map(j=>'<button data-do="flowShow'+j+'" class="'+(i===j?'active':'')+'">'+esc(v.items[j].label)+'</button>').join('');
   const values=p.results.map(j=>'<button data-do="flowShow'+j.i+'" class="'+(j===r?'active':'')+'">'+esc(j.tableName)+'</button>').join('');
   const panes='<div class="flowInput"><div class="flowBar">'+tabs+'<span class="spacer"></span>'+range+'</div><div class="flowPlot"><canvas id="flowInputCanvas"></canvas><output id="flowInputReadout"></output></div></div>';
   const tables='<div class="flowTables"><div class="flowBar">'+values+'</div><div class="flowValues">'+(hasTable()?table(r):'')+'</div></div>';
   const hint=v.expanded?'Return to Plot View.':'Expand Result View.';
   const output='<div class="flowOutput"><div class="flowPlot"><canvas id="flowResult"></canvas><output id="flowReadout"></output><button data-do="flowExpand" title="'+hint+'" aria-label="'+hint+'">'+(v.expanded?'↙':'↗')+'</button></div></div>';
   section.innerHTML='<div class="flowWork'+(v.expanded?' expanded':'')+(external()?' external':'')+'">'+
     (external()?'':panes)+(hasTable()?tables:'')+output+(warning?'<p class="flowWarning" role="status">'+warning+'</p>':'')+'</div>'+sidePanel();
   draw()
 }
 function extent(series){
   let l=Infinity,r=-Infinity,b=Infinity,t=-Infinity;
   for(const s of series)for(const [x,y] of s.points){l=Math.min(x,l);r=Math.max(r,x);b=Math.min(b,y);t=Math.max(t,y)}
   if(!Number.isFinite(l))return {l:0,r:1,b:0,t:1};
   const a=(r-l||1)*.04,h=(t-b||1)*.06;return {l:l-a,r:r+a,b:b-h,t:t+h}
 }
 function paint(c,traces,range,units,shade,markers=[],fixed=false){
   const d=fixed?c.copyScale78||1:window.devicePixelRatio||1,isResult=fixed||c.id==='flowResult',p=state();
   const w=fixed?c.width/d:Math.max(160,c.clientWidth),h=fixed?c.height/d:Math.max(110,c.clientHeight);
   c.width=Math.round(w*d);c.height=Math.round(h*d);
   const g=c.getContext('2d');g.scale(d,d);g.fillStyle='white';g.fillRect(0,0,w,h);
   const legend=isResult&&v.mode!==2&&w>=250?Math.min(w*.29,190):0;
   const {l,r,b,t}=range,left=52,top=isResult?40:25,right=w-16-legend,bottom=h-37;
   const x=a=>left+(a-l)/(r-l)*(right-left),y=a=>bottom-(a-b)/(t-b)*(bottom-top);
   c.scale78={x,y,val:x=>l+(x-left)*(r-l)/(right-left),ord:y=>b+(bottom-y)*(t-b)/(bottom-top),range,left,right,top,bottom};
   g.font='12px Segoe UI';g.lineWidth=1;g.fillStyle='#222';g.textBaseline='middle';g.textAlign='right';
   g.fillText(units[0]||'',right,h-8,right-left);
   if(isResult){g.textAlign='center';g.fillText(labels[v.mode],w/2,10,w-55)}
   g.textAlign='left';g.fillText(units[1]||'',6,isResult?27:10,right-9);g.textAlign='right';
   const ticks=(a,z,number,fn)=>{
     const span=(z-a)/number,pow=10**Math.floor(Math.log10(span));
     const step=[1,2,5,10].find(n=>n*pow>=span)*pow;
     if(!Number.isFinite(step)||step<=0)return;
     const initial=Math.ceil(a/step)*step;
     for(let j=0;j<=number+1;j++){const n=initial+j*step;if(n>z)break;fn(n,Math.abs(n)<step*1e-6?'0':String(+n.toPrecision(5)))}
   };
   g.strokeStyle='#dedede';g.beginPath();
   ticks(b,t,Math.max(2,(h-58)/35),(n,text)=>{g.fillText(text,left-6,y(n),left-9);g.moveTo(left,y(n));g.lineTo(right,y(n))});
   g.textAlign='center';
   ticks(l,r,Math.max(2,(right-left)/75),(n,text)=>{g.fillText(text,x(n),bottom+12);g.moveTo(x(n),top);g.lineTo(x(n),bottom)});
   g.stroke();g.strokeStyle='#535353';g.strokeRect(left,top,right-left,bottom-top);
   const color=(a,j)=>colors[(a.i??j)%colors.length];
   traces.forEach((a,j)=>{
     if(!legend&&isResult)return;
     const xx=legend?right+9:76+j*(right-72)/traces.length,yy=legend?top+8+j*20:10;
     g.fillStyle=color(a,j);g.fillRect(xx,yy-1,12,2);
     g.fillStyle='#222';g.textAlign='left';g.fillText(a.label||'',xx+15,yy,Math.max(5,legend?legend-14:(right-72)/traces.length-20))
   });
   g.save();g.beginPath();g.rect(left,top,right-left,bottom-top);g.clip();
   function line(a,pen){
     g.strokeStyle=pen;g.lineWidth=1;g.beginPath();g.moveTo(x(a),top);g.lineTo(x(a),bottom);g.stroke()
   }
   traces.forEach((trace,j)=>{
     g.strokeStyle=g.fillStyle=color(trace,j);g.lineWidth=1;g.beginPath();
     for(const [a,z] of trace.points)g.lineTo(x(a),y(z));
     g.stroke();
     if(isResult){
       g.beginPath();
       for(const [a,z] of trace.points){
         const cx=x(a),cy=y(z);
         g.moveTo(cx+2.5,cy);g.arc(cx,cy,2.5,0,2*Math.PI)
       }
       g.fill()
     }
   });
   if(shade){
     g.fillStyle='rgba(220,220,220,.5)';
     g.fillRect(left,top,x(shade[0])-left,bottom-top);g.fillRect(x(shade[1]),top,right-x(shade[1]),bottom-top);
     shade.forEach((a,j)=>{
       const pen=drag?.c===c&&drag.which===j?'#ff0000':c.hot78===j?'#ff8c00':'#708090';
       line(a,pen);const cx=x(a),cy=(top+bottom)/2;g.fillStyle=pen;g.beginPath();g.roundRect(cx-3,cy-10.5,6,21,2);g.fill();
       g.fillStyle='white';for(const dy of [-3,3])g.fillRect(cx-1,cy+dy-1,2,2)
     })
   }
   if(markers.length){
     const rows=chosen(p),active=p.choice.map(j=>rows.refs?.[j]).filter(ref=>ref?.[0]===p.index).map(r=>r[1]);
     g.setLineDash([2,2,1,2]);markers.forEach((a,k)=>line(a,active.includes(k)?'#000':'#d3d3d3'));g.setLineDash([])
   }
   if(isResult&&(!fixed||fixed==='window')&&v.points&&p.marker){
     const {a,values}=p.marker;
     if(values.length)line(a,'#708090');
     for(const [j,z] of values){
       g.fillStyle=color(traces[j],j);g.beginPath();g.arc(x(a),y(z),3,0,Math.PI*2);g.fill()
     }
   }
   g.restore()
 }
 const envelopes=new WeakMap();
 function sample(c,timed){
   const grid=timed?times(c):c.x,k=timed&&/^(sec|s)$/i.test(unitTime(c))?60:1;
   const prior=envelopes.get(grid);
   if(prior?.y===c.y&&prior.k===k)return prior;
   const points=[],size=Math.max(1,Math.floor(grid.length/1700));
   for(let j=0;j<grid.length;j+=size){
     let min=j,max=j;
     for(let i=j+1;i<j+size&&i<grid.length;i++){if(c.y[i]<c.y[min])min=i;if(c.y[i]>c.y[max])max=i}
     for(const i of min===max?[min]:min<max?[min,max]:[max,min])points.push([grid[i]/k,c.y[i]])
   }
   const result={points,grid,k,y:c.y};envelopes.set(grid,result);return result
 }
 function titles(r){
   const p=state(),[a,b,c]=p.names;
   const names=[v.mode===1?'Capacity':v.mode===2?'DataPoint':b,v.mode===4?'('+b+' * '+a+')':v.mode===2?'('+a+' * '+c+' corr) / '+b:external()?p.extName:a];
   return names.map((name,j)=>{const unit=j?r.unit:r.xunit;return unit&&unit!==name?name+' '+(unit.startsWith('(')?unit:'('+unit+')'):name})
 }
 function output(c,fixed=false){
   const p=state(),series=p.results;
   paint(c,series,p.zoom.at(-1).at(-1)||extent(series),titles(chosen(p)),null,[],fixed)
 }
 function draw(){
   if(!v||!$('#flowResult'))return;
   const p=state(),i=p.index,a=items()[i];
   if(!external()&&!v.expanded){
     const input=$('#flowInputCanvas'),ix=timed(),m=v.items[i];
     const curves=[a.first,a.second,...(v.mode===2?[a.third]:[]),...extra(p).map(k=>axisCurve(m.t.get(k),v.mode))];
     const ss=curves.map(c=>({...sample(c,ix),label:c.name+(c.unit?' ('+c.unit+')':'')}));
     const range=p.zoom[i].at(-1)||extent(ss),w=ix?null:drag?.preview??[a.start,a.end];
     paint(input,ss,range,[ix&&timeAxis(a.first)?'min':a.first.xunit,curves.every(c=>c.unit===a.first.unit)?a.first.unit:''],w,ix?p.marks[i]:[]);
     input.scale78.traces=ss
   }
   output($('#flowResult'))
 }
 function indicator(series,x){
   const values=[];
   series.forEach(({points},j)=>{
     let l,r,lo=Infinity,hi=-Infinity;
     for(const pt of points){
       lo=Math.min(lo,pt[0]);hi=Math.max(hi,pt[0]);
       if(pt[0]<=x)l=pt;else if(!r)r=pt
     }
     if(x<lo||x>hi||!l)return;
     const [a,b]=l,[c,d]=r||[0,0];
     const y=(a!==c?(d-b)/(c-a):b)*(x-a)+b;
     if(Number.isFinite(y))values.push([j,y])
   });
   return values
 }
 function readInput(traces,t){
   const values=[];
   traces.forEach(({grid,y,k},j)=>{
     const x=t*k,i=f.index(grid,x,true)-1;
     if(i<0||x>grid.at(-1))return;
     const z=x===grid[i]?y[i]:y[i]+(x-grid[i])*(y[i+1]-y[i])/(grid[i+1]-grid[i]);
     if(Number.isFinite(z))values.push([j,z])
   });
   return values
 }
 function mark(canvas,e){
   const p=state(),s=canvas.scale78,a=s.val(e.offsetX),result=canvas.id==='flowResult';
   const inside=e.offsetX>=s.left&&e.offsetX<=s.right&&e.offsetY>=s.top&&e.offsetY<=s.bottom;
   const traces=result?p.results:s.traces,values=!inside?[]:result?indicator(traces,a):readInput(traces,a);
   const label=values.length?[value(a),...values.map(([j,y])=>traces[j].label+' '+value(y))].join('    '):'';
   if(result){
     p.marker=values.length?{a,values}:null;output(canvas);$('#flowReadout').textContent=label
   }else{
     const out=$('#flowInputReadout');if(!out)return;
     const g=canvas.getContext('2d');
     if(!s.background){
       s.background=document.createElement('canvas');
       s.background.width=canvas.width;s.background.height=canvas.height;
       s.background.getContext('2d').drawImage(canvas,0,0)
     }else{
       g.save();g.resetTransform();g.drawImage(s.background,0,0);g.restore()
     }
     out.textContent=label;
     if(values.length){
       const g=canvas.getContext('2d');g.strokeStyle='#708090';g.lineWidth=1;
       g.beginPath();g.moveTo(s.x(a),s.top);g.lineTo(s.x(a),s.bottom);g.stroke()
     }
   }
 }
 let markerTimer=null;
 function stopMarker(){if(markerTimer!==null)clearTimeout(markerTimer);markerTimer=null}
 function entry(c,s,x){
   const p=state(),i=p.index,a=items()[i];
   if(![a.first,a.second,...(v.mode===2?[a.third]:[])].every(timeAxis)){
     statusText('缺少时间轴。',true);return
   }
   const t=f.round(x,3),grid=times(a.first),k=seconds(a.first)?60:1;
   if(x<grid[0]/k||x>grid.at(-1)/k||p.marks[i].includes(t))return;
   markerTimer=setTimeout(()=>{
     markerTimer=null;
     if(!v||!c.isConnected||state()!==p||p.index!==i||!timed()||p.marks[i].includes(t))return;
     p.marks[i].push(t);p.choice=[];p.zoom.at(-1).length=0;render()
   },Math.max(0,200-(performance.now()-s)))
 }
 function edge(c,x){
   if(c.id!=='flowInputCanvas'||timed())return -1;
   const p=state(),w=p.windows[p.index][p.win[p.index]],a=Math.abs(c.scale78.x(w[0])-x),b=Math.abs(c.scale78.x(w[1])-x);
   return Math.min(a,b)<=10?(a<=b?0:1):-1
 }
 function redrawView(){
   stopMarker();
   if(frame!==null)cancelAnimationFrame(frame);
   frame=null;state().marker=null;
   for(const el of section.querySelectorAll('output'))el.textContent='';
   draw();
   const reset=$('#ribbon [data-do=flowFull]');
   if(reset)reset.disabled=!zooms(state()).length
 }
 const interactive=c=>c.id==='flowInputCanvas'||c.id==='flowResult'&&(v.expanded||external());
 const inside=(s,e)=>s&&e.offsetX>=s.left&&e.offsetX<=s.right&&e.offsetY>=s.top&&e.offsetY<=s.bottom;
 function moved(d,e){return Math.abs(d.dx-e.offsetX)>=4||Math.abs(d.dy-e.offsetY)>=4}
 function cancelDrag(){
   if(!drag)return;
   const {c,id}=drag;drag=null;c.style.cursor='';
   if(c.hasPointerCapture(id))c.releasePointerCapture(id);
   if(v)draw()
 }
 section.addEventListener('pointerdown',e=>{
   const c=e.target;
   if(!v||drag||c.tagName!=='CANVAS'||e.button!==0)return;
   stopMarker();
   if(c.id==='flowResult'&&v.points){mark(c,e);return}
   if(!interactive(c)||!inside(c.scale78,e))return;
   const s=c.scale78,x=s.val(e.offsetX);
   drag={c,id:e.pointerId,x,y:s.ord(e.offsetY),s,which:edge(c,e.offsetX),time:performance.now(),dx:e.offsetX,dy:e.offsetY};
   c.setPointerCapture(e.pointerId);
   if(drag.which>=0)draw()
 });
 section.addEventListener('pointermove',e=>{
   const c=e.target;if(!v||c.tagName!=='CANVAS')return;
   if(drag){
     if(drag.c!==c||e.pointerId!==drag.id)return;
     const {which,s,dx,dy}=drag;
     if(which>=0){
       const p=state(),i=p.index,w=p.windows[i][p.win[i]],a=items()[i].first,n=s.val(e.offsetX);
       if(n>=a.x[0]&&n<=a.x.at(-1)&&(which?n>w[0]:n<w[1])){drag.preview=w.slice();drag.preview[which]=n;draw()}
     }else{
       if(!drag.bitmap&&!moved(drag,e))return;
       if(!drag.bitmap){
         const img=drag.bitmap=document.createElement('canvas');
         img.width=c.width;img.height=c.height;img.getContext('2d').drawImage(s.background||c,0,0);
         c.style.cursor='move'
       }
       const g=c.getContext('2d'),{left,top,right,bottom}=s,w=right-left,h=bottom-top;
       const {a:k,d:m}=g.getTransform();
       g.save();g.beginPath();g.rect(left,top,w,h);g.clip();
       g.fillStyle='#fff';g.fillRect(left,top,w,h);
       g.drawImage(drag.bitmap,left*k,top*m,w*k,h*m,left+e.offsetX-dx,top+e.offsetY-dy,w,h);
       g.restore()
     }
     return
   }
   if(c.id==='flowInputCanvas'&&!timed()){
     const hot=edge(c,e.offsetX);
     if(c.hot78!==hot){c.hot78=hot;c.style.cursor=hot<0?'':'ew-resize';draw()}
     return
   }
   if(c.id==='flowResult'?!v.points:!timed())return;
   c.lastRead78={offsetX:e.offsetX,offsetY:e.offsetY};
   if(frame!=null)return;
   frame=requestAnimationFrame(()=>{frame=null;if(v&&c.isConnected&&!drag)mark(c,c.lastRead78)})
 });
 section.addEventListener('pointerout',e=>{
   const c=e.target;if(!v||c.tagName!=='CANVAS'||drag)return;
   if(frame!==null)cancelAnimationFrame(frame);frame=null;
   c.hot78=-1;c.style.cursor='';state().marker=null;
   for(const el of section.querySelectorAll('output'))el.textContent='';
   draw()
 });
 for(const name of ['pointercancel','lostpointercapture'])section.addEventListener(name,e=>{
   if(drag?.id===e.pointerId)cancelDrag()
 });
 window.addEventListener('blur',cancelDrag);
 section.addEventListener('pointerup',e=>{
   if(!v||!drag||e.target!==drag.c||drag.id!==e.pointerId)return;
   const shifted=moved(drag,e);
   const {c,s,x,y,which,dx,dy,time,preview}=drag,p=state(),i=p.index,a=s.val(e.offsetX),b=s.ord(e.offsetY);drag=null;
   const z=zooms(p),same=dx===e.offsetX&&dy===e.offsetY;
   if(which<0)c.style.cursor='';
   if(which>=0){
     const q=items()[i],w=p.windows[i][p.win[i]];
     if(same)return draw();
     if(a>=q.first.x[0]&&a<=q.first.x.at(-1)&&(which===0?a<w[1]:a>w[0]))w[which]=a;
     else if(preview)w[which]=preview[which];
     p.zoom.at(-1).length=0
   }else if(same&&c.id==='flowInputCanvas'&&timed()){
     if(e.detail<2)entry(c,time,x);
     return
   }else{
     const next=shifted&&ChartRules.pan(s.range,x-a,y-b);
     if(next)z[Math.max(0,z.length-1)]=next;
     return redrawView()
   }
   render()
 });
 section.addEventListener('dblclick',e=>{
   if(!v||drag||e.target.tagName!=='CANVAS')return;
   stopMarker();if(!interactive(e.target))return;
   zooms(state()).pop();redrawView()
 });
 section.addEventListener('wheel',e=>{
   const c=e.target,s=c.scale78;
   if(!v||!e.deltaY||!interactive(c)||!inside(s,e))return;
   e.preventDefault();e.stopPropagation();
   if(drag)return;
   const p=state(),z=zooms(p);
   if(e.deltaY>0){if(z.length){z.pop();redrawView()}return}
   if(z.length>=ChartRules.maxDepth)return;
   let depth=z.length;
   if(depth){
     const full=extent(c.id==='flowResult'?p.results:s.traces),width=full.r-full.l;
     if(Math.abs(z[0].r-z[0].l-width)<=width*1e-8)depth--
   }
   const next=ChartRules.wheelAt(s.range,{x:s.val(e.offsetX),y:s.ord(e.offsetY)},depth);
   if(next){z.push(next);redrawView()}
 },{passive:false});
 function parseExternal(text){
   return /^\d{1,10}(\.\d{0,10})?$/.test(text)&&text.length<=10?f.round(Number(text),2):null
 }
 function change(el){
   const p=state(),i=p.index,k=el.id,n=el.valueAsNumber;
   if(k.startsWith('flowCurve')){
     const j=+k.at(-1)-1,dup=p.names.indexOf(el.value);
     if(dup>=0&&dup!==j){statusText('Choose different formula curves.',true);return ribbonContent()}
     p.names[j]=el.value;p.extra=p.extra.filter(a=>a!==el.value);p.zoom.forEach(z=>z.length=0)
   }else if(k==='flowRename'){p.rename=+el.value;return ribbonContent()}
   else if(k==='flowWindow')p.win[i]=+el.value;
   else if(k==='flowName'){
     const i=p.rename,text=el.value;
     if(!text.trim()||text.length>255){ribbonContent();return}
     p.labels[i]=text
   }else if(k==='flowExtName'||k==='flowExtUnit'){
     if(k==='flowExtName'&&el.value.trim())p.extName=el.value.slice(0,20);
     if(k==='flowExtUnit')p.extUnit=el.value.slice(0,15)
   }else if(k==='flowAverage'||k==='flowArea'){
     if(!el.validity.valid||!Number.isFinite(n)||k==='flowArea'&&(!/^\d*\.?\d+$/.test(el.value)||el.value.length>6)||k==='flowAverage'&&!/^\d{1,3}$/.test(el.value))return ribbonContent();
     if(k==='flowAverage')p.seconds=n;
     else v.items.forEach((q,j)=>{if(q.doc===v.items[i].doc)p.area[j]=n})
   }else if(k==='flowStart'||k==='flowEnd'){
     const j=k==='flowStart'?0:1,w=p.windows[i][p.win[i]];
     if(el.validity.valid&&Number.isFinite(n)&&(j?n>w[0]:n<w[1]))w[j]=n
   }else if(el.name==='flowTemp')p.fahrenheit=el.value==='F';
   else if(el.dataset.flowSignal!==undefined){
     const key=v.names[+el.dataset.flowSignal];
     if(p.names.includes(key))return;
     p.extra=el.checked?[...p.extra,key]:p.extra.filter(s=>s!==key)
   }else if(el.dataset.flowChrom!==undefined){
     const j=+el.dataset.flowChrom;
     if(!el.checked&&selected(p).length<=1){el.checked=true;return}
     p.on[j]=el.checked;if(!p.on[p.index])p.index=selected(p)[0]
   }else if(external()&&el.dataset.rowId!==undefined){
     const [j,k]=chosen(p).refs[+el.dataset.rowId],col=+el.dataset.col,cell=p.extRows[j][k];
     const x=parseExternal(el.value);if(x===null){el.value=cell[col]??'';return}
     cell[col]=x
   }else return;
   p.choice=[];p.marker=null;p.sort=null;p.zoom.at(-1).length=0;render()
 }
 document.addEventListener('change',e=>{if(v&&e.target.closest('#flow78,#ribbon'))change(e.target)});
 function selectRow(tr,e){
   const p=state(),j=+tr.dataset.row,rows=[...section.querySelectorAll('tbody tr')];
   if(e.shiftKey&&p.choice.length){
     const order=rows.map(t=>+t.dataset.row),a=order.indexOf(p.choice[0]),b=order.indexOf(j);
     p.choice=order.slice(Math.min(a,b),Math.max(a,b)+1);if(a>b)p.choice.reverse()
   }else if(e.ctrlKey)p.choice=p.choice.includes(j)?p.choice.filter(k=>k!==j):[...p.choice,j];
   else p.choice=[j];
   const i=chosen(p).refs[j][0];
   if(i!==p.index){
     p.index=i;ribbonContent();
     section.querySelectorAll('.flowInput button').forEach(el=>el.classList.toggle('active',el.dataset.do==='flowShow'+i))
   }
   rows.forEach(t=>t.classList.toggle('current',p.choice.includes(+t.dataset.row)));draw()
 }
 function exclude(){
   const p=state(),r=chosen(p);
   if(!hasTable()||!p.choice.length)return;
   const rows=p.choice.map(k=>r.refs[k]).sort((a,b)=>b[1]-a[1]);
   for(const [i,k] of rows)(external()?p.extRows[i]:p.marks[i]).splice(k,1);
   p.choice=[];p.zoom.at(-1).length=0;render()
 }
 function addRow(){
   const p=state();if(!external()||!p.overlay)return;
   p.extRows[p.index].unshift([0,0]);p.choice=[0];p.sort=null;p.zoom.at(-1).length=0;render();
   const input=section.querySelector('[data-row-id="0"][data-col="0"]');
   input?.focus();input?.select()
 }
 function removeMenu(){section.querySelector('.flowMenu')?.remove()}
 document.addEventListener('pointerdown',e=>{if(v&&!e.target.closest('.flowMenu'))removeMenu()},true);
 section.addEventListener('contextmenu',e=>{
   if(!v||!e.target.closest('.flowValues'))return;
   e.preventDefault();removeMenu();
   const tr=e.target.closest('tr[data-row]'),p=state();
   if(tr&&!p.choice.includes(+tr.dataset.row))selectRow(tr,e);
   const m=document.createElement('div');m.className='flowMenu';
   m.innerHTML='<button data-do="flowExclude" '+(p.choice.length?'':'disabled')+'>Exclude</button>'+
     (external()?'<button data-do="flowAddRow" '+(!p.overlay?'disabled':'')+'>Add</button>':'');
   section.append(m);m.style.left=Math.max(0,Math.min(e.clientX,innerWidth-m.offsetWidth))+'px';
   m.style.top=Math.max(0,Math.min(e.clientY,innerHeight-m.offsetHeight))+'px'
 });
 section.addEventListener('click',e=>{
   if(!v)return;
   const th=e.target.closest('[data-flow-sort]'),tr=e.target.closest('tr[data-row]'),p=state();
   if(th){
     const key=+th.dataset.flowSort;p.sort={key,dir:p.sort?.key===key?-p.sort.dir:1};return render()
   }
   if(tr)selectRow(tr,e)
 });
 section.addEventListener('keydown',e=>{
   if(!v||!e.target.closest('.flowValues')||e.target.tagName==='INPUT')return;
   if(e.key==='Delete'){e.preventDefault();e.stopPropagation();exclude()}
   else if(e.key==='Enter'){e.preventDefault();e.target.click()}
 });
 function exportTable(){
   if(!allowedExport())return;
   const p=state(),text=p.results.map(r=>f.csv(r.tableName,r.head,r.rows)+(v.mode===2?'':'\r\n\r\n')).join('');
   download(new Blob([text],{type:'text/csv;charset=utf-8'}),'Filtration Analysis.csv')
 }
 function closeCorrection(){document.getElementById('flowCorrectionTable')?.remove()}
 function correctionTable(){
   if($('#flowCorrectionTable'))return closeCorrection();
   const p=state(),button=$('#ribbon [data-do=flowTempTable]');
   if(v.mode!==2||!p.correction||!button||button.disabled)return;
   const a=button.getBoundingClientRect(),menu=document.createElement('div');
   menu.id='flowCorrectionTable';menu.setAttribute('role','dialog');menu.setAttribute('aria-label','Temperature Correction Table');
   menu.innerHTML=dataTable([p.fahrenheit?'T [F]':'T [C]','Corr.'],f.table(p.fahrenheit));
   menu.style.left=Math.max(0,Math.min(a.left,innerWidth-203))+'px';
   menu.style.top=a.bottom+'px';section.append(menu)
 }
 document.addEventListener('pointerdown',e=>{if(v&&!e.target.closest('#flowCorrectionTable,[data-do=flowTempTable]'))closeCorrection()},true);
 function renderCopy(c,large){
   if(!v)throw Error('No chart');
   output(c,large?true:'window')
 }
 async function command(code,e){
   const p=state(),z=zooms(p);
   if(code==='close'){leave();return baseAction('close',e)}
   if(/^flowMode[0-4]$/.test(code))return mode(+code.at(-1));
   if(/^flowShow\d+$/.test(code)){
     const i=+code.slice(8);if(!p.on[i])return;
     p.index=i;p.choice=[];p.sort=null
   }
   else if(code==='flowExpand'){v.expanded=!v.expanded;tab=v.expanded?'Home':'Filtration'}
   else if(/^flowPane[01]$/.test(code)){const j=+code.at(-1);v.panes[j]=!v.panes[j]}
   else if(code==='flowPoints')v.points=!v.points;
   else if(code==='flowCorrection')p.correction=!p.correction;
   else if(code==='flowOverlay'){p.overlay=!p.overlay;p.sort=null;p.choice=[];p.zoom.at(-1).length=0}
   else if(code==='flowTempTable')return correctionTable();
   else if(code==='flowAddRow')return addRow();
   else if(code==='flowExclude')return exclude();
   else if(code==='flowFull'){z.length=0;return redrawView()}
   else if(code==='flowExport')return exportTable();
   else if(code==='flowPresentation')return Copy78.choose(S,e);
   else if(code==='flowCopy')return Copy78.copy(S,'copy');
   else if(['undo','save','export78','replay','add','show','exportdata','original'].includes(code))return;
   else return baseAction(code,e);
   p.marker=null;render()
 }
 const fields=['names','extra','index','win','windows','marks','on','labels','area','overlay','seconds','correction','fahrenheit','extName','extUnit','extRows','zoom','rename'];
 function snapshot(){
   if(!v)return null;
   const {mode,modes,expanded,points,panes}=v;
   return structuredClone({version:1,mode,expanded,points,panes,modes:modes.map(p=>p&&Object.fromEntries(fields.map(k=>[k,p[k]])))})
 }
 function restore(value){
   const old=v;
   const ok=b=>{if(!b)throw Error('无法恢复过滤分析设置。')};
   const arr=(x,n,p)=>Array.isArray(x)&&(n==null||x.length===n)&&x.every(p);
   const bool=x=>typeof x==='boolean',num=Number.isFinite;
   const text=(x,n)=>typeof x==='string'&&x.length<=n;
   const index=(x,n)=>Number.isInteger(x)&&x>=0&&x<n;
   const pair=x=>arr(x,2,num)&&x[0]<x[1];
   try{
     const {version,mode,expanded,points,panes,modes}=value;
     ok(version===1&&index(mode,5)&&bool(expanded)&&bool(points)&&arr(panes,2,bool)&&arr(modes,5,m=>m===null||m&&typeof m==='object')&&modes[mode]);
     v=prepare(S);v.expanded=expanded;v.points=points;v.panes=panes.slice();v.mode=mode;
     const n=v.items.length;
     for(const [j,p] of modes.entries()){
       if(!p)continue;
       const fresh=newMode(j);
       ok(arr(p.names,j===2?3:2,(a,k)=>v.names.includes(a)||j===1&&k===0&&a==='External')&&new Set(p.names).size===p.names.length);
       if(j===1)ok(p.names[1]===fresh.names[1]);
       ok(arr(p.extra,null,a=>v.names.includes(a)&&!p.names.includes(a))&&new Set(p.extra).size===p.extra.length);
       ok(index(p.index,n)&&arr(p.on,n,bool)&&p.on[p.index]&&index(p.rename,n));
       ok(arr(p.windows,n,a=>arr(a,null,pair)&&a.length)&&arr(p.win,n,(a,k)=>index(a,p.windows[k].length)));
       ok(arr(p.marks,n,a=>arr(a,null,num))&&arr(p.labels,n,x=>text(x,255)&&x.trim()));
       ok(arr(p.area,n,x=>x===null||num(x)&&x>=0&&x<=99999)&&index(p.seconds,151));
       ok(bool(p.overlay)&&bool(p.correction)&&bool(p.fahrenheit)&&text(p.extName,20)&&p.extName.trim()&&text(p.extUnit,15));
       ok(arr(p.extRows,n,a=>arr(a,null,b=>arr(b,2,x=>x===null||num(x)&&x>=0))));
       ok(arr(p.zoom,n+1,a=>arr(a,null,r=>r&&pair([r.l,r.r])&&pair([r.b,r.t]))));
       for(const k of fields)fresh[k]=structuredClone(p[k]);
       fresh.zoom=p.zoom.map(list=>list.map(({l,r,b,t})=>({l,r,b,t})));
       v.modes[j]=fresh
     }
     display();return true
   }catch(err){v=old;if(old)display();else leave();throw err}
 }
 const baseRibbon=ribbon,baseTabs=tabs,baseAction=action,baseOpen=openFile,baseRefresh=refresh;
 tabs=function(){if(v)return ribbonContent();return baseTabs()};
 ribbon=function(){
   if(v)return ribbonContent();
   baseRibbon();
   if(isRef()&&tab==='Home'&&!browsing&&available(S)){
     $('#ribbon .group:last-child')?.insertAdjacentHTML('beforebegin',band('Analysis',tool('flow78','filtration-analysis','Filtration Analysis')))
   }
 };
 refresh=function(){if(v)return render();return baseRefresh()};
 action=async function(code,e){
   if(code==='flow78')return open(S);
   if(v)return command(code,e);
   return baseAction(code,e)
 };
 openFile=async function(...args){if(v)leave();return baseOpen(...args)};
 window.addEventListener('keydown',e=>{
   if(!v||$('#dialog').open)return;
   if(e.ctrlKey&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='c'&&!e.defaultPrevented&&
      !$('#menu78')&&!e.target.isContentEditable&&!e.target.closest?.('input,textarea,select')&&!window.getSelection()?.toString()){
     e.preventDefault();e.stopPropagation();Copy78.shortcut(S).catch(showError);return
   }
   if(diagnostics78&&(e.key==='F2'||e.ctrlKey&&['b','tab'].includes(e.key.toLowerCase()))){e.preventDefault();e.stopPropagation();action('close',e).catch(showError)}
   else if(e.key==='Escape'){e.stopPropagation();stopMarker();removeMenu();closeCorrection();cancelDrag();state().marker=null;draw();closeMenus()}
 },true);
 new ResizeObserver(()=>{if(v)draw()}).observe(section);
 return {visible,available,items,pairs,open,leave,suspendForOpen,snapshot,restore,renderCopy,get instance(){return v?.instance}}
})();

;
'use strict';
const CsvCatalog78=(()=>{
 const key=s=>({id:s.d.id});
 function signature(s,state){
   const a={...(state||viewState78(s))};
   if(a.source==='auto'||a.source==='none'){
     delete a.isDefault;delete a.source;
     a.o={...a.o,segments:a.o.segments||null};a.ec=a.ec||{}
   }
   return JSON.stringify(a)
 }
 function changed(s){
   return !!(s.filterJob78||s.pendingPeak78||s.saving78||s.dirty||s.initialLayout78!==signature(s))
 }
 async function save(s){
   if(s.saving78)return s.saving78;
   const saving=(async()=>{
     if(s.ready78)await s.ready78;
     if(s.pendingPeak78)await s.pendingPeak78;
     if(s.filterJob78)await s.filterJob78.done;
     if(!docs.includes(s))throw Error('此结果已关闭。');
     const state=viewState78(s),before=signature(s,state);
     await request('viewSave78',{id:s.libraryId,doc:s.d.id,layout:{state}});
     s.initialLayout78=before;s.dirty=before!==signature(s);
     if(!s.dirty)s.savedState78=snapshot(s);
     viewNotice78(s.dirty?'Saved. Unsaved changes remain.':'Saved');
     return !s.dirty
   })();
   s.saving78=saving;
   try{return await saving}finally{s.saving78=null}
 }
 const recentPreviews=new Map(),previewLifetime=30000;
 let currentPreview=null;
 function preview(pane,item){
   if(currentPreview&&item===currentPreview.item&&pane&&
     (currentPreview.checkedAt==null||performance.now()-currentPreview.checkedAt<previewLifetime)){
     if(currentPreview.box.parentNode!==pane)pane.append(currentPreview.box);
     return
   }
   if(currentPreview){
     const old=currentPreview;
     currentPreview=null;
     clearTimeout(old.timer);
     clearTimeout(old.loading);
     old.controller.abort();
     old.observer?.disconnect();
     old.box.remove()
   }
   if(!pane)return
   if(!item)return;
   const box=document.createElement('div');
   box.className='csvThumb78';box.setAttribute('role','status');
   pane.append(box);
   const job=currentPreview={item,box,controller:new AbortController()};
   function display(d){
     job.observer?.disconnect();
     if(d?.status!=='ok'){
       box.textContent=d?.status==='no_uv'?'No UV curve':'Preview unavailable';return
     }
     const cv=document.createElement('canvas');
     cv.setAttribute('aria-label','UV · '+d.yunit+' / '+d.xunit);
     box.replaceChildren(cv);
     job.observer=new ResizeObserver(()=>{if(currentPreview===job&&cv.isConnected)thumbnail(cv,d)});
     job.observer.observe(cv)
   }
   const entry=recentPreviews.get(item);
   const cached=entry&&performance.now()-entry.time<previewLifetime?entry.data:null;
   if(cached){job.checkedAt=entry.time;display(cached);return}
   else job.loading=setTimeout(()=>{if(job===currentPreview)box.textContent='Loading…'},120);
   job.timer=setTimeout(async()=>{
     if(job!==currentPreview)return;
     let d;
     try{
       d=await Import78.preview(item,job.controller.signal)
     }catch(e){d=null}
     clearTimeout(job.loading);
     if(job!==currentPreview||!box.isConnected)return;
     job.checkedAt=performance.now();
     recentPreviews.delete(item);
     if(d?.status==='ok'){
       recentPreviews.set(item,{data:d,time:job.checkedAt});
       if(recentPreviews.size>16)recentPreviews.delete(recentPreviews.keys().next().value);
       if(cached&&JSON.stringify(cached)===JSON.stringify(d))return
     }
     display(d)
   },cached?500:16)
 }
 function thumbnail(cv,{bounds,columns,xunit,yunit}){
   const w=cv.clientWidth,h=cv.clientHeight;
   if(!w||!h)return;
   const scale=devicePixelRatio||1;
   cv.width=Math.round(w*scale);cv.height=Math.round(h*scale);
   const g=cv.getContext('2d');
   g.setTransform(cv.width/w,0,0,cv.height/h,0,0);
   const [l,r,b,t]=bounds;
   const label=v=>v===0?'0':Math.abs(v)<.001||Math.abs(v)>=1e5?v.toExponential(1):String(+v.toPrecision(5));
   const marks=(a,z,count)=>{
     const out=[];
     const step=tick(z-a,count);
     if(Number.isFinite(step)&&step>0)ticks(a,z,step,x=>out.push([x,label(x)]));
     return out.length>1?out:[[a,label(a)],[z,label(z)]]
   };
   g.font='11px "Segoe UI",sans-serif';
   const ys=marks(b,t,Math.max(2,Math.floor((h-50)/30))),xs=marks(l,r,Math.max(2,Math.floor((w-50)/50)));
   const L=Math.min(w*.32,Math.ceil(Math.max(...ys.map(([,s])=>g.measureText(s).width)))+8);
   const R=w-13,T=21,B=h-31,W=R-L,H=B-T;
   if(W<=0||H<=0)return;
   const X=k=>L+W*.02+W*.96*k,Y=k=>B-H*.05-H*.9*k;
   g.fillStyle='#202020';g.strokeStyle='#909090';g.lineWidth=1;
   g.textAlign='left';g.fillText(yunit||'UV',2,12,w-4);
   g.textAlign='center';g.fillText(xunit,(L+R)/2,h-2,W);
   g.beginPath();g.moveTo(L,T-3);g.lineTo(L,B);g.lineTo(R,B);
   for(const [v,s] of xs){
     const x=X((v-l)/(r-l));
     g.moveTo(x,B);g.lineTo(x,B+4);
     const width=Math.min(W/xs.length,g.measureText(s).width);
     g.fillText(s,Math.max(width/2,Math.min(x,w-width/2-1)),B+15,W/xs.length)
   }
   g.textAlign='right';
   for(const [v,s] of ys){
     const y=Y((v-b)/(t-b));
     g.moveTo(L-4,y);g.lineTo(L,y);g.fillText(s,L-6,y+3,L-7)
   }
   g.stroke();
   g.beginPath();
   for(const [column,first,last] of columns){
     const x=X(column/383);
     g.lineTo(x,Y(first/255));
     if(first!==last)g.lineTo(x,Y(last/255))
   }
   g.strokeStyle=palette[0];g.lineJoin='round';g.lineWidth=1.45;g.stroke()
 }
 async function withExport78(item,render){
   const d=await Import78.read(item);
   try{
     const layout=d.layout78;delete d.layout78;
     const s=build(d,null);s.exportOnly78=true;
     setAlias78(s,d.alias78||item.alias78);
     if(layout?.state){await restoreView78(s,layout.state);Axis78.reconcile(s);return await render(s)}
     const idx=ChromTabs78.tableFor(d,s.o.channel);
     if(idx>=0){
       original(s,idx);s.fill=false;s.line=false;
       if(d.peakTables[idx].legacy){s.show=s.show.map((_,i)=>i===s.o.channel);resetView(s)}
       else ChromTabs78.display(s)
     }else if(ChromTabs78.shouldIntegrate(d,s.o.channel)){
       s.fill=s.line=true;s.peakOff=false;
       await compute(s,s.o);s.isDefault=true;resetView(s)
     }
     return await render(s)
   }finally{
     await request('close',{id:d.id})
   }
 }
 function ask(){
   return new Promise(resolve=>{
     const d=$('#dialog');
     modal(document.title,'<div class="csvDecision78"><p id="csvQuestion78">是否保存？</p>'+
       '<div><button type="button" data-layout78="save" autofocus>保存</button>'+
       '<button type="button" data-layout78="discard">不保存</button><button type="button" data-layout78="cancel">取消</button></div></div>');
     d.setAttribute('aria-label',document.title);
     d.setAttribute('aria-describedby','csvQuestion78');
     let choice='cancel';
     d.querySelectorAll('[data-layout78]').forEach(b=>b.onclick=()=>{choice=b.dataset.layout78;d.close()});
     d.addEventListener('close',()=>{
       d.removeAttribute('aria-label');d.removeAttribute('aria-describedby');resolve(choice)
     },{once:true})
   })
 }
 async function release(s){
   if(!s||!docs.includes(s))return true;
   if(s.loadJob78){
     s.loadJob78.closed=true;
     s.firstCalc78?.abort()
   }
   cancelChartClicks();
   if(typeof releaseChart78==='function')releaseChart78(s);
   try{await request('close',key(s))}
   catch(error){
     if(typeof releasedCharts78!=='undefined')releasedCharts78.delete(s);
     if(S===s)refresh();
     throw error
   }
   for(const job of workSaves.values())if(job.s===s)job.s=null;
   const i=docs.indexOf(s);if(i>=0)docs.splice(i,1);
   if(S===s)S=docs.at(-1)||null;
   if(!S){
     for(const q of ['#rows','#thead','#docs','#channels','#info'])one(q,'');
     $('#graph').width=1;$('#graph').height=1;delete $('#graph').dataset.renderer;
     $('#tip').hidden=true;$('#coords').textContent='';rect=null;hover=-1;drag=null
   }
   return true
 }
 return {close:release,release,preview,withExport78,ask,signature,save,changed,invalidate(){preview(null);recentPreviews.clear()}}
})();

;
'use strict';
const Workspace78=(()=>{
 const systems=['Unknown','AKTAchromatography','AKTAxpress','MDLC','Oligo','AKTAcrossflow',
                'NEXTAKTAchromatography','BioReactor','EntryLevelChromatography','PLCchromatography'];
 const areas=['Unknown','Chromatography','Chromatography','Chromatography','Synthesis','Filtration',
              'Chromatography','CellCultivation','Chromatography','Chromatography'];
 function area(value){
   const i=Number.isInteger(value)||/^\d+$/.test(value)?Number(value):systems.indexOf(value);
   return areas[i]||'Unknown'
 }
 function comparable(items,parameter='Compare'){
   if(!parameter)return false;
   return items.length===1?items[0]==='DoE':items.length>1&&items.every(t=>t==='Result')
 }
 function checkAreas(items){
   const known=new Set(items.map(s=>area(s.d.systemType)));known.delete('Unknown');
   if(known.size>1)throw Error('The selected results are created for different application areas and can not be compared. Please, change the selection so that all selected results are created for the same application area and try again.')
 }
 const flow=()=>typeof Flow78!=='undefined'&&Flow78.visible();
 function allowed(cmd,mode,readOnly){
   if(mode==='none')return false;
   if(cmd==='save')return !readOnly;
   return cmd==='saveAs'||cmd==='close'
 }
 function can(cmd){
   const mode=!S||browsing?'none':flow()?'flow':S.comparing?'comparison':'single';
   return allowed(cmd,mode,false)
 }
 function sync(){
   if(!isRef())return;
   for(const cmd of ['save','close']){
     const b=document.querySelector('#tabs [data-do="'+cmd+'"]');
     if(b)b.disabled=!can(cmd)
   }
 }
 const cmpFields=['dx','dy','align78','axis78','v','zoom','zoomLevel','offset','resultName','curveName','legend','legpos','tile',
     'legendVariables78','sortBy','sortDir','marks','expanded','compareSignal78','compareSplit78','paneRight78','paneBottom78','axisSplit78','pan78','table','presentation78','more','stashedPoints','showFractions78'];
 function members(s){
   return s.comparing?s.pick.map(id=>docs.find(q=>q.d.id===id)):[s]
 }
 function layout(s,withFlow){
   const a=members(s);
   const comparison=s.comparing?{
     xy78:Figure78.snapshot(s),markerEnabled:s.tool==='marker',
     view:Object.fromEntries(cmpFields.map(k=>[k,s[k]])),
     normalized:false,origin:a.indexOf(s.originDoc),
     tileRanges:a.map(q=>s.tileRanges78?.[q.d.id]||[]),
     hidden:selectedDocs().map(q=>s.hidden.has(q)),
     styles:a.map(q=>Curve78.compareStyle(s,q.d.id,true)||null)
   }:null;
   return {documents:a.map(viewState78),comparison,flow:withFlow?Flow78.snapshot():null}
 }
 function version(s,withFlow=flow()){
   const a=layout(s,withFlow);
   return JSON.stringify(!withFlow&&s.comparing&&groupKey(members(s))?a.comparison:a)
 }
 function defaultsLoaded78(s){
   if(flow()||changed(s))return ()=>{};
   return ()=>{
     if(s.comparing)s.comparisonSaved78=version(s,false);
     else s.initialLayout78=CsvCatalog78.signature(s)
   }
 }
 function clearHistory(s){
   if(s.comparing)Curve78.clear(s);
   else{s.undo.length=0}
 }
 const versions=new WeakMap(),writing=new WeakMap();
 function rememberSave(s,ver,withFlow,latest=true){
   if(withFlow)versions.set(Flow78.instance,ver);
   else if(s.comparing){s.comparisonSaved78=ver;if(latest)clearHistory(s)}
   else{s.dirty=false;clearHistory(s)}
 }
 function changed(s){
   if(flow())return versions.get(Flow78.instance)!==version(s,true);
   if(s.comparing)return s.comparisonSaved78!==version(s,false);
   return CsvCatalog78.changed(s)
 }
 function groupKey(a){
   return a.length>1&&a.every(q=>q.libraryId)?'compare:'+a.map(q=>q.libraryId).sort().join(','):null
 }
 async function saveComparison(s,id){
   if(s.saving78)return s.saving78;
   const task=(async()=>{
     const a=members(s);
     const before=version(s,false);
     const state={ids:a.map(q=>q.libraryId),comparison:layout(s,false).comparison};
     await request('viewSave78',{id,doc:s.originDoc.d.id,layout:{state}});
     const latest=s===S&&before===version(s,false);
     s.comparisonSaved78=before;
     viewNotice78(latest?'Saved':'Saved. Unsaved changes remain.');
     return latest
   })();
   s.saving78=task;
   try{return await task}finally{s.saving78=null}
 }
 async function reopenComparison(s){
   const peers=members(s),id=groupKey(peers);
   if(id)try{
     const {state}=(await request('viewGet78',{id}))||{};
     if(state&&S===s){
       const a=state.ids.map(k=>peers.find(q=>q.libraryId===k));
       if(a.length!==peers.length||new Set(a).size!==peers.length||a.some(q=>!q))invalid();
       const first=a[state.comparison.origin];if(!first)invalid();
       const replacement=createComparison78(a.slice(),first);
       S=replacement;
       try{
         replacement.pick=a.map(q=>q.d.id);
         applyComparison(replacement,state.comparison,a)
       }catch(e){S=s;throw e}
     }
   }catch(e){viewNotice78('Could not restore the saved comparison.',true)}
   if(S?.comparing)S.comparisonSaved78=version(S,false)
 }
 async function original(s){
   return projectSource78(await Import78.raw(s))
 }
 async function saveGroup(s){
   const withFlow=flow(),owner=withFlow?Flow78.instance:s;
   const current=()=>s===S&&withFlow===flow()&&(!withFlow||Flow78.instance===owner);
   if(writing.has(owner))return writing.get(owner);
   const pending=(async()=>{
     const a=members(s);
     for(const m of a){if(m.ready78)await m.ready78;if(m.pendingPeak78)await m.pendingPeak78;if(m.filterJob78)await m.filterJob78.done}
     if(!current())return false;
     const before=version(s,withFlow);
     const parts=['{"format":"eval78/group1","items":['];
     for(const q of a){
       if(parts.length>1)parts.push(',');
       parts.push('{"filename":',JSON.stringify(q.d.filename),',"original":',await original(q),
                  ',"demo":',String(q.d.format==='demo'),'}')
     }
     if(!current()||version(s,withFlow)!==before)throw Error('保存期间工作区已更改。');
     parts.push('],"layout":',before,'}');
     const blob=new Blob(parts,{type:'application/json'});
     const filename=(withFlow?'Filtration Analysis':'New Comparison')+'.uwork';
     return new Promise(resolve=>{
       download(blob,filename,{s,onFinish(result){
         const saved=result==='completed'&&current(),ok=saved&&version(s,withFlow)===before;
         if(saved)rememberSave(s,before,withFlow,ok);
         if(ok)refresh();
         resolve(ok)
       }});
       if(!saveHost)resolve(false)
     })
   })();
   writing.set(owner,pending);
   try{return await pending}finally{writing.delete(owner)}
 }
 function invalid(){throw Error('无法恢复比较或过滤工作区。')}
 function applyComparison(s,c,a){
   const v=c.view;
   if(!v||!Array.isArray(c.styles)||!Array.isArray(c.hidden)||c.styles.length!==a.length||
       c.hidden.length!==a.length||c.hidden.every(Boolean)||!a[c.origin]||
       ![v.dx,v.dy].every(x=>Number.isInteger(x)&&x>=0&&x<=99)||
       ![v.offset,v.v?.l,v.v?.r,v.v?.b,v.v?.t].every(Number.isFinite)||v.v.l>=v.v.r||v.v.b>=v.v.t||
       !Array.isArray(v.sortDir)||v.sortDir.length!==2||!v.sortDir.every(d=>d===1||d===-1)||
       !Array.isArray(v.sortBy)||v.sortBy.length!==2||!Array.isArray(v.marks)||v.marks.length>2||!v.marks.every(Number.isFinite))invalid();
   for(const style of c.styles)if(style&&(
    (style.color!=null&&!/^#[0-9a-f]{6}$/i.test(style.color))||
    (style.width!=null&&!(Number.isFinite(style.width)&&style.width>0))||
    (style.dashCode!=null&&(!Number.isInteger(style.dashCode)||style.dashCode<0||style.dashCode>6))))invalid();
   if(v.compareSignal78!=null&&!ComparisonSignals78.change(s,v.compareSignal78,false))invalid();
   if(v.compareSplit78!=null&&(!Number.isFinite(v.compareSplit78)||v.compareSplit78<30))invalid();
   if(c.tileRanges!==undefined){
     if(!Array.isArray(c.tileRanges)||c.tileRanges.length!==a.length||c.tileRanges.some(rows=>
       !Array.isArray(rows)||rows.length>ChartRules.maxDepth||rows.some(r=>!r||![r.l,r.r,r.t,r.b].every(Number.isFinite)||r.l>=r.r||r.b>=r.t)))invalid();
     s.tileRanges78=Object.fromEntries(a.map((q,i)=>[q.d.id,c.tileRanges[i].map(({l,r,t,b})=>({l,r,t,b}))]));
     s.lastTile78=a.find(q=>s.tileRanges78[q.d.id].length)?.d.id
   }
   s.pick=a.map(q=>q.d.id);
   if(!Align78.valid(s,v.align78))invalid();
   for(const k of cmpFields)if(Object.hasOwn(v,k))s[k]=v[k];
   s.hidden=new Set(selectedDocs().filter((q,i)=>c.hidden[i]));
   Curve78.restoreStyles(s,c.styles);comparisonLayout(s);s.v=v.v;restoreZoom78(s,v);finishSavedFits78(s);
   s.tool=c.markerEnabled?'marker':'pan';Figure78.restore(s,c.xy78);
   rememberSave(s,version(s,false),false)
 }
 async function loadGroup(obj){
   const {items,layout:l}=obj;
   if(!l||!Array.isArray(items)||!items.length||
     !Array.isArray(l.documents)||items.length!==l.documents.length||
     (l.comparison?items.length<2||!Number.isInteger(l.comparison.origin)||!items[l.comparison.origin]:items.length!==1||!l.flow))invalid();
   const previous=S,oldTab=tab,a=[],opened=[];
   lock(true);
   try{
     for(const [i,item] of items.entries()){
       if(item?.demo?!diagnostics78:!item?.filename||!item.original)invalid();
       const raw=item.demo?null:decode64(item.original);
       const d=raw?await request('open',raw,item.filename):await request('demo');
       opened.push(d.id);
       const q=build(d,raw);await restoreView78(q,l.documents[i]);q.savedState78=snapshot(q);q.initialLayout78=CsvCatalog78.signature(q);a.push(q)
     }
     docs.push(...a);tab='Home';
     if(l.comparison){
       const first=a[l.comparison.origin];
       S=createComparison78(a.slice(),first);
       applyComparison(S,l.comparison,a)
     }else S=a[0];
     if(l.flow){
       if(!Flow78.restore(l.flow))invalid();
       rememberSave(S,version(S,true),true)
     }
     refresh();return S
   }catch(e){
     if(flow())Flow78.leave();
     for(const q of a){const i=docs.indexOf(q);if(i>=0)docs.splice(i,1)}
     S=previous;tab=oldTab;
     await Promise.allSettled(opened.map(id=>request('close',{id})));
     refresh();throw e
   }finally{lock(false)}
 }
 async function commit(s,copy){
   const id=!copy&&s.comparing&&!flow()&&groupKey(members(s));
   if(id)return saveComparison(s,id);
   if(s.comparing||flow())return saveGroup(s);
   if(s.libraryId&&!copy)return CsvCatalog78.save(s);
   return saveWorkspace78(s,s.raw)
 }
 async function canLeave(s,wasFlow){
   if(s.saveRequest78&&!await s.saveRequest78)return false;
   if(s.titleTask78&&!await s.titleTask78)return false;
   if(s.ready78)await s.ready78;
   if(s.saving78)await s.saving78;
   if(s.pendingPeak78)await s.pendingPeak78;
   if(s.filterJob78)await s.filterJob78.done;
   if(S!==s||wasFlow!==flow())return false;
   if(changed(s)){
     const answer=await CsvCatalog78.ask();
     if(answer==='cancel'||S!==s||wasFlow!==flow())return false;
     if(answer==='save'&&!await commit(s,false))return false;
     if(s!==S||wasFlow!==flow()||(answer==='save'&&changed(s)))return false
   }
   return s===S&&wasFlow===flow()
 }
 const base=action,priorOpen=openFile,priorLoad=loadFiles;
 let closing=false,replacing=false;
 async function leaveComparison(target){
   const s=S;
   if(!s?.comparing||busy||browsing||closing||replacing||flow()||ResultBrowser78.pending||$('#dialog').open)return;
   closing=true;
   try{
     closeMenus();
     if(!await canLeave(s,false)||browsing)return;
     endComparison();
     if(target==='results')return enterBrowser();
     if(target==='tools'){tab='Home';return refSwitch()}
     S=docs[(docs.indexOf(S)+1)%docs.length];refresh()
   }finally{closing=false}
 }
 const groupActive=()=>!browsing&&S&&(flow()||S.comparing);
 openFile=async function(file,...args){
   if(!file)return priorOpen(file,...args);
   if(replacing||closing)return false;
   if(!groupActive())return priorOpen(file,...args);
   if(busy||ResultBrowser78.pending||$('#dialog').open)return false;
   const s=S,wasFlow=flow(),oldTab=tab;
   replacing=true;
   try{
     closeMenus();
     if(!await canLeave(s,wasFlow)||browsing)return false;
     const resume=wasFlow?Flow78.suspendForOpen():null;
     if(s.comparing){S=s.originDoc;tab='Home'}
     let opened;
     try{opened=await priorOpen(file,...args)}
     catch(error){
       S=s;tab=oldTab;
       if(resume)resume();
       refresh();throw error
     }
     if(s.comparing&&typeof releaseChart78==='function')releaseChart78(s);
     return opened
   }finally{replacing=false}
 };
 loadFiles=async function(files){
   if(!groupActive()||files.length<2)return priorLoad(files);
   try{if(await openFile(files[0])===false)return}
   catch(error){showError(error);return}
   return priorLoad(files.slice(1))
 };
 async function saveCurrent(s,copy){
   if(s.titleTask78&&!await s.titleTask78)return false;
   if(s.ready78)await s.ready78;
   if(s.pendingPeak78)await s.pendingPeak78;
   if(s.filterJob78)await s.filterJob78.done;
   if(S!==s||busy||replacing||!can(copy?'saveAs':'save'))return false;
   return commit(s,copy)
 }
 action=async function(code,event){
   if(!isRef())return base(code,event);
   const s=S;
   if(code==='undo'&&(browsing||busy||flow()||!s))return;
   if(code==='save'||code==='saveAs78'){
     closeMenus();
     if(!s||closing||replacing||!can(code==='save'?'save':'saveAs'))return;
     if(s.saveRequest78)return s.saveRequest78;
     s.saveRequest78=saveCurrent(s,code!=='save');
     try{return await s.saveRequest78}finally{delete s.saveRequest78}
   }
   if(code==='close'||code==='exit'){
     closeMenus();
     if(closing||replacing||ResultBrowser78.pending||$('#dialog').open)return;
     if(code==='close'&&!can('close'))return;
     closing=true;
     try{
       if(s&&!await canLeave(s,flow()))return;
       return await base(code,event)
     }finally{closing=false}
   }
   if(s?.titleTask78&&(!await s.titleTask78||S!==s))return;
   if(code==='renameResult78')return renameResult78(s);
   return base(code,event)
 };
 return {can,allowed,area,comparable,checkAreas,loadGroup,leaveComparison,reopenComparison,defaultsLoaded78,clearHistory,changed,sync,get pending(){return closing||replacing}}
})();
window.Workspace78=Workspace78;

;
'use strict';
const Figure78=(()=>{
 const panel=$('#figure78'),preview=$('#figPreview78'),source=$('#figCurve78');
 const save=$('#figSave78'),use=$('#figUse78'),format=$('#figFormat78'),message=$('#figMessage78');
 const fields=Array.from(panel.querySelectorAll('.figLimits78 input'));
 const W=432,H=288,black='#000000',font='Arial, sans-serif';
 const metrics=document.createElement('canvas').getContext('2d');
 const width=(text,size)=>{metrics.font='bold '+size+'px '+font;return metrics.measureText(text).width};
 const clean=v=>String(Number(v.toPrecision(10)));
 // All artwork is laid out in points. Only the preview has a camera.
 function inkBounds(seed){
   let l=seed?.l??Infinity,t=seed?.t??Infinity,r=seed?.r??-Infinity,b=seed?.b??-Infinity;
   function rect(x,y,right,bottom){
     l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,right);b=Math.max(b,bottom)
   }
   function text(s,x,y,pt,anchor='middle',vertical=false,space=Infinity){
     if(!s.trim())return;
     metrics.font='bold '+pt+'px '+font;metrics.textAlign='left';
     const m=metrics.measureText(s),k=Math.min(1,space/Math.max(.001,m.width));
     const dx=anchor==='middle'?-m.width/2:anchor==='end'?-m.width:0;
     const a=(dx-m.actualBoundingBoxLeft)*k,z=(dx+m.actualBoundingBoxRight)*k;
     const top=-m.actualBoundingBoxAscent,bottom=m.actualBoundingBoxDescent;
     if(vertical)rect(x+top,y-z,x+bottom,y-a);
     else rect(x+a,y+top,x+z,y+bottom)
   }
   function box(pad=0){
     const x=Math.floor(l-pad),y=Math.floor(t-pad);
     return {l:x,t:y,r:Math.ceil(r+pad),b:Math.ceil(b+pad),w:Math.ceil(r+pad)-x,h:Math.ceil(b+pad)-y}
   }
   return {text,rect,box}
 }
 let previewData=null;
 const camera=(()=>{
   const overlay=$('#figLabelLayer78'),readout=$('#figZoomValue78');
   const minus=$('#figZoomOut78'),plus=$('#figZoomIn78'),home=$('#figZoomReset78');
   let vw=0,vh=0,queued=0,follow=true,zoom=1,cx=W/2,cy=H/2,base=1;
   const unit=()=>base*zoom;
   function remember(){
     if(!owner||!series)return;
     const state=sessions.get(owner);
     if(follow)state.cameras?.delete(series.id);
     else{
       state.cameras??=new Map();
       state.cameras.set(series.id,{cx,cy,zoom})
     }
   }
   function present(){
     remember();
     readout.textContent=zoom<.1?(zoom*100).toFixed(1)+'%':Math.round(zoom*100)+'%';
     minus.disabled=zoom<=.025;plus.disabled=zoom>=12;
   }
   function fit(){
     const a=labels78.bounds();
     if(!a||!vw||!vh)return;
     cx=(a.l+a.r)/2;cy=(a.t+a.b)/2;
     zoom=Math.min(vw/(a.w+46),vh/(a.h+46))/base;
     present()
   }
   function apply(canvas){
     const g=canvas.getContext('2d');
     const w=canvas.width,h=canvas.height;
     g.setTransform(1,0,0,1,0,0);g.clearRect(0,0,w,h);
     const dx=w/(vw||w),dy=h/(vh||h);
     g.setTransform(unit()*dx,0,0,unit()*dy,w/2-cx*unit()*dx,h/2-cy*unit()*dy)
   }
   function repaint(){
     if(queued)cancelAnimationFrame(queued);queued=0;
     if(panel.open&&previewData)render(previewData,preview)
   }
   function queue(){
     if(!queued)queued=requestAnimationFrame(repaint)
   }
   function resize(){
     if(!panel.open)return;
     const b=preview.getBoundingClientRect();
     if(!b.width||!b.height)return;
     const dpr=Math.min(3,Math.max(1.6,window.devicePixelRatio||1));
     const w=Math.round(b.width*dpr),h=Math.round(b.height*dpr);
     if(vw===b.width&&vh===b.height&&preview.width===w&&preview.height===h)return;
     vw=b.width;vh=b.height;base=Math.min(vw/W,vh/H);
     for(const c of [preview,overlay]){c.width=w;c.height=h}
     if(follow)fit();
     repaint()
   }
   function homeView(){
     follow=true;fit();repaint()
   }
   function openView(){
     const stamp=sessions.get(owner)?.cameras?.get(series.id);
     follow=!stamp;
     if(stamp){({cx,cy,zoom}=stamp);present()}
     if(vw&&vh){if(follow)fit();repaint()}else resize()
   }
   function closeView(){
     cancelAnimationFrame(queued);queued=0;follow=true;
     previewData=null;vw=vh=0;base=zoom=1;cx=W/2;cy=H/2;
     for(const c of [preview,overlay])c.width=c.height=1
   }
   function point(e){
     const b=preview.getBoundingClientRect();
     return {x:cx+(e.clientX-b.left-b.width/2)/unit(),y:cy+(e.clientY-b.top-b.height/2)/unit()}
   }
   function magnify(factor,p={x:cx,y:cy}){
     const next=Math.max(.025,Math.min(12,zoom*factor));
     if(next===zoom)return;
     follow=false;
     cx=p.x-(p.x-cx)*zoom/next;cy=p.y-(p.y-cy)*zoom/next;
     zoom=next;present();queue()
   }
   function start(e){return {cx,cy,x:e.clientX,y:e.clientY,follow}}
   function pan(d,e){
     if(d.x===e.clientX&&d.y===e.clientY&&d.cx===cx&&d.cy===cy)return;
     follow=false;cx=d.cx-(e.clientX-d.x)/unit();cy=d.cy-(e.clientY-d.y)/unit();remember();queue()
   }
   function restore(pos){
     ({cx,cy,follow}=pos);remember();queue()
   }
   function fitIfNeeded(){
     if(!follow||!panel.open)return;
     fit();queue()
   }
   preview.addEventListener('wheel',e=>{
     e.preventDefault();e.stopPropagation();
     if(!vw||labels78.dragging()||!e.deltaY)return;
     const d=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?vh:1);
     magnify(Math.exp(-Math.max(-.48,Math.min(.48,d*.00175))),point(e))
   },{passive:false});
   minus.onclick=()=>magnify(1/1.25);
   plus.onclick=()=>magnify(1.25);
   home.onclick=homeView;
   new ResizeObserver(resize).observe(preview);
   return {apply,point,pan,start,restore,openView,closeView,homeView,fitIfNeeded,unit,
     manual(){follow=false},density(){return Math.min(64,Math.max(4,2**Math.ceil(Math.log2(unit()*preview.width/(vw||preview.width)))))}}
 })();
 const traceCache=new WeakMap();
 function paintTrace(ctx,row,p,color,weight){
   const {x0,x1,y0,y1,L,T,w,h}=p,density=camera.density();
   const signature=[row.x,row.offset,row.dy,x0,x1,y0,y1,L,T,w,h,density];
   let memo=traceCache.get(row.y);
   if(!memo||signature.some((v,i)=>v!==memo.signature[i])){
     const path=new Path2D();
     const seen=trace(row,x0,x1,y0,y1,L,T,w,h,(move,x,y)=>move?path.moveTo(x,y):path.lineTo(x,y),density);
     memo={path,seen,signature};traceCache.set(row.y,memo)
   }
   ctx.lineWidth=weight;ctx.strokeStyle=color;ctx.lineJoin='round';ctx.lineCap='butt';ctx.stroke(memo.path);
   return memo.seen
 }

 function peakLabels(){
   const overlay=$('#figLabelLayer78'),ctx=overlay.getContext('2d');
   const add=$('#figLabelAdd78'),del=$('#figLabelDelete78'),size=$('#figLabelSize78');
   const color=$('#figLabelColor78'),leader=$('#figLabelLeader78'),note=$('#figLabelNote78');
   const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
   const round=v=>+v.toFixed(4),leaderWidth=1;
   let plot=null,items=[],boxes=[],selected=[],armed=false,gesture=null,pending=0;
   const defaults={size:10,color:black,leader:false};
   function controls(){
     add.setAttribute('aria-pressed',String(armed));
     del.disabled=!selected.length;
     const chosen=selected[0]||defaults;
     size.value=chosen.size;color.value=chosen.color;leader.checked=chosen.leader;
     leader.indeterminate=selected.some(a=>a.leader!==chosen.leader);
     preview.style.cursor=armed?'crosshair':gesture?'grabbing':'grab'
   }
   function select(a){
     selected=Array.isArray(a)?a:a?[a]:[];
     armed=false;note.hidden=true;
     controls();redraw()
   }
   function bind(id){
     reset();
     const state=sessions.get(owner);
     state.labels??=new Map();
     Object.assign(defaults,{size:10,color:black,leader:false},state.prefs);controls();
     if(!state.labels.has(id))state.labels.set(id,[]);
     items=state.labels.get(id)
   }
   function reset(){
     cancelAnimationFrame(pending);pending=0;
     plot=gesture=null;selected=[];items=[];boxes=[];armed=false;note.hidden=true;
     controls();ctx.clearRect(0,0,W,H)
   }
   function project(row,j,p){
     const x=row.x[j]-row.offset,y=row.y[j]+(row.dy||0);
     return {x:p.L+(x-p.x0)*p.sx,y:p.T+(p.y1-y)*p.sy,value:x}
   }
   // One summit per block for broad selections. Ambiguous or clipped blocks are read exactly.
   const maxima=new WeakMap(),span=256;
   function indexPeaks(y){
     const blocks=new Int32Array(Math.ceil(y.length/span));
     for(let j=1;j<y.length-1;j++){
       const z=y[j];
       if(!(z>y[j-1])||z<y[j+1]||!finite(z)||!finite(y[j-1]))continue;
       const first=j;
       while(y[j+1]===z)j++;
       if(!(z>y[j+1])||!finite(y[j+1]))continue;
       const i=Math.floor((first+j)/2),block=Math.floor(i/span),prior=Math.abs(blocks[block]);
       if(!prior||z>y[prior])blocks[block]=i;
       else if(z===y[prior])blocks[block]=-prior
     }
     maxima.set(y,blocks);
     return blocks
   }
   function findPeaks(p,r){
     const xMin=p.x0+(r.l-p.L)/p.sx,xMax=p.x0+(r.r-p.L)/p.sx;
     const peaks=[];
     for(const row of p.lines){
       const {x,y,offset}=row;
       const start=Math.max(1,lower(x,xMin+offset)),end=Math.min(y.length-2,lower(x,xMax+offset));
       let best=null;
       function consider(index){
         const pt=project(row,index,p);
         if(!finite(pt.x)||pt.x<r.l||pt.x>r.r||pt.y<r.t||pt.y>r.b)return;
         const d=Math.abs(pt.x-(r.l+r.r)/2);
         if(!best||pt.y<best.y||pt.y===best.y&&d<best.d)
           best={...pt,i:row.i,index,d,color:row.color}
       }
       function scan(a,b){
         for(let j=a;j<=b;j++){
           const z=y[j];
           if(!finite(z)||z<y[j-1]||z<y[j+1])continue;
           const py=p.T+(p.y1-z-(row.dy||0))*p.sy;
           if(py<r.t||py>r.b||best&&py>best.y)continue;
           let first=j;
           while(first>0&&y[first-1]===z)first--;
           while(j+1<y.length&&y[j+1]===z)j++;
           if(!finite(y[first-1])||!finite(y[j+1])||z<=y[first-1]||z<=y[j+1])continue;
           const index=Math.floor((first+j)/2);
           if(index>=a&&index<=b)consider(index)
         }
       }
       const blocks=maxima.get(y)||(end-start>4096&&indexPeaks(y));
       if(!blocks)scan(start,end);
       else for(let k=Math.floor(start/span);k*span<=end;k++){
         const j=blocks[k];
         if(!j)continue;
         const py=p.T+(p.y1-y[Math.abs(j)]-(row.dy||0))*p.sy;
         if(py>r.b||best&&py>best.y)continue;
         if(j<start||j>end||py<r.t||x[j]-offset<xMin||x[j]-offset>xMax)
           scan(Math.max(start,k*span),Math.min(end,(k+1)*span-1));
         else consider(j)
       }
       if(best)peaks.push(best)
     }
     return peaks.sort((a,b)=>a.x-b.x)
   }
   function layout(p){
     const result=[];
     for(const a of items){
       const row=p.byId.get(a.i);
       if(!row)continue;
       const pt=project(row,a.index,p);
       if(!(pt.x>=p.L&&pt.x<=p.R&&pt.y>=p.T&&pt.y<=p.B))continue;
       const text=pt.value.toFixed(2).replace(/^-0\.00$/,'0.00');
       // Merge only coincident tips. Keep their separate source references for future axis changes.
       const same=result.find(b=>b.text===text&&Math.abs(b.pt.x-pt.x)<.2&&Math.abs(b.pt.y-pt.y)<.2);
       if(same){same.members.push(a);continue}
       const w=width(text,a.size)+6,h=a.size+5;
       const x=pt.x+a.dx;
       const y=pt.y+a.dy;
       result.push({a,pt,x,y,w,h,text,members:[a]})
     }
     return result
   }
   function drawLabels(g,svg,rows,bounds){
     for(const {a,pt,x,y,w,h} of rows){
       if(!a.leader||Math.abs(pt.x-x)<=w/2&&Math.abs(pt.y-y)<=h/2)continue;
       const yEnd=pt.y>=y+h/2?y+h/2:pt.y<=y-h/2?y-h/2:y;
       const xEnd=yEnd===y?x+Math.sign(pt.x-x)*w/2:x;
       if(bounds){
         const d=leaderWidth/2;
         bounds.rect(Math.min(pt.x,xEnd)-d,Math.min(pt.y,yEnd)-d,Math.max(pt.x,xEnd)+d,Math.max(pt.y,yEnd)+d)
       }else if(g){
         g.beginPath();g.moveTo(pt.x,pt.y);g.lineTo(xEnd,yEnd);
         g.lineWidth=leaderWidth;g.strokeStyle=a.color;g.stroke()
       }else svg.push('<line x1="'+round(pt.x)+'" y1="'+round(pt.y)+'" x2="'+round(xEnd)+'" y2="'+round(yEnd)+'" stroke="'+a.color+'" stroke-width="'+leaderWidth+'"/>')
     }
     for(const {a,x,y,text} of rows){
       const base=y+a.size*.34;
       if(bounds)bounds.text(text,x,base,a.size);
       else if(g){
         g.font='bold '+a.size+'px '+font;g.textAlign='center';
         g.fillStyle=a.color;g.fillText(text,x,base)
       }else svg.push('<text x="'+round(x)+'" y="'+round(base)+'" text-anchor="middle" font-family="'+font+'" font-weight="bold" font-size="'+a.size+'" fill="'+a.color+'">'+text+'</text>')
     }
   }
   function renderLayer(p,canvas,svg){
     if(canvas!==preview&&!items.length&&!p.legend)return;
     p.key=makeLegend(p);
     p.byId=new Map(p.lines.map(row=>[row.i,row]));
     if(canvas===preview){
       plot=p;redraw();
       if(selected.some(a=>!boxes.some(b=>b.members.includes(a)))){
         selected=selected.filter(a=>boxes.some(b=>b.members.includes(a)));controls()
       }
     }else{
       const g=canvas?.getContext('2d');
       drawLegend(g,svg,p.key);drawLabels(g,svg,layout(p))
     }
   }
   function rectOf(d){
     return {l:Math.max(plot.L,Math.min(d.from.x,d.to.x)),r:Math.min(plot.R,Math.max(d.from.x,d.to.x)),
       t:Math.max(plot.T,Math.min(d.from.y,d.to.y)),b:Math.min(plot.B,Math.max(d.from.y,d.to.y))}
   }
   function redraw(){
     if(pending)cancelAnimationFrame(pending);pending=0;
     camera.apply(overlay);
     if(!plot)return;
     drawLegend(ctx,null,plot.key);
     boxes=layout(plot);
     drawLabels(ctx,null,boxes);
     ctx.save();ctx.strokeStyle='#78828b';const pixel=1/camera.unit();ctx.lineWidth=pixel;ctx.setLineDash([3*pixel,3*pixel]);
     for(const box of boxes)if(box.members.some(a=>selected.includes(a))&&!armed)
       ctx.strokeRect(box.x-box.w/2,box.y-box.h/2,box.w,box.h);
     if(gesture?.box){
       const r=rectOf(gesture);
       if(r.r>r.l&&r.b>r.t){
         ctx.strokeRect(r.l,r.t,r.r-r.l,r.b-r.t);ctx.setLineDash([]);
         for(const pt of findPeaks(plot,r)){
           ctx.beginPath();ctx.arc(pt.x,pt.y,4*pixel,0,2*Math.PI);
           ctx.fillStyle='white';ctx.fill();ctx.strokeStyle='#222';ctx.stroke()
         }
       }
     }
     ctx.restore()
   }
   function queue(){if(!pending)pending=requestAnimationFrame(redraw)}
   const point=camera.point;
   function legendHit(p){
     const k=plot?.key;
     return k&&p.x>=k.x-2&&p.y>=k.y-2&&p.x<=k.x+k.w+2&&p.y<=k.y+k.h+2?k:null
   }
   function clearLegend(k){
     const gap=7;
     const overlaps=(x,y)=>boxes.some(b=>
       Math.abs(b.x-x-k.w/2)<(b.w+k.w)/2+gap-.01&&Math.abs(b.y-y-k.h/2)<(b.h+k.h)/2+gap-.01);
     if(!k||!overlaps(k.x,k.y))return;
     let distance=Infinity,point;
     function tryAt(x,y){
       const d=(x-k.x)**2+(y-k.y)**2;
       if(d>=distance||overlaps(x,y))return;
       distance=d;point={x,y}
     }
     for(const b of boxes){
       tryAt(k.x,b.y-b.h/2-gap-k.h);tryAt(k.x,b.y+b.h/2+gap);
       tryAt(b.x-b.w/2-gap-k.w,k.y);tryAt(b.x+b.w/2+gap,k.y)
     }
     if(point){Object.assign(k,point);k.state.legendPos=point}
   }
   function hit(p){
     return boxes.findLast(b=>Math.abs(p.x-b.x)<=b.w/2+1&&Math.abs(p.y-b.y)<=b.h/2+1)
   }
   function place(peaks){
     const placed=boxes.slice(),selection=[],k=plot.key;
     if(k)placed.push({x:k.x+k.w/2,y:k.y+k.h/2,w:k.w,h:k.h});
     for(const pt of peaks){
       const old=items.find(a=>a.i===pt.i&&a.index===pt.index);
       if(old){selection.push(old);continue}
       const a={i:pt.i,index:pt.index,...defaults};
       const w=width(pt.value.toFixed(2),a.size)+6,h=a.size+5;
       let spot;
       for(let level=0;level<=placed.length+1;level++){
         const y=pt.y-h/2-7-level*(h+2);
         const candidates=[0,w+3,-w-3];
         for(const dx of candidates){
           const x=pt.x+dx;
           if(placed.some(b=>Math.abs(b.x-x)<(b.w+w)/2+2&&Math.abs(b.y-y)<(b.h+h)/2+2))continue;
           if(peaks.some(b=>Math.abs(b.x-x)<w/2+2&&Math.abs(b.y-y)<h/2+2))continue;
           spot={x,y};break
         }
         if(spot)break
       }
       if(!spot)spot={x:pt.x,y:Math.min(pt.y,...placed.map(b=>b.y-b.h/2))-h/2-7};
       a.dx=spot.x-pt.x;a.dy=spot.y-pt.y;
       items.push(a);selection.push(a);placed.push({...spot,w,h})
     }
     select(selection);camera.fitIfNeeded()
   }
   function move(e){
     const d=gesture;
     if(!d||d.id!==e.pointerId)return;
     if(d.pan)return camera.pan(d.pan,e);
     d.to=point(e);
     if(!d.box&&(d.to.x!==d.from.x||d.to.y!==d.from.y))camera.manual();
     if(d.key){
       const k=d.key;
       k.x=d.x+d.to.x-d.from.x;
       k.y=d.y+d.to.y-d.from.y;
       k.state.legendPos={x:k.x,y:k.y}
     }else if(!d.box){
       const {a,x,y,pt}=d.target;
       a.dx=x+d.to.x-d.from.x-pt.x;
       a.dy=y+d.to.y-d.from.y-pt.y
     }
     queue()
   }
   function cancel(){
     if(!gesture)return;
     const d=gesture;gesture=null;
     if(d.pan)camera.restore(d.pan);
     else if(d.key){d.key.x=d.x;d.key.y=d.y;d.key.state.legendPos=d.pos}
     else if(!d.box){d.target.a.dx=d.dx;d.target.a.dy=d.dy}
     if(preview.hasPointerCapture(d.id))preview.releasePointerCapture(d.id);
     controls();redraw()
   }
   preview.addEventListener('pointerdown',e=>{
     if(!plot||!message.hidden||e.button!==0||gesture||!e.isPrimary)return;
     if(frame)paint();
     if(!message.hidden)return;
     const from=point(e),target=armed?null:hit(from),key=armed||target?null:legendHit(from);
     preview.focus({preventScroll:true});e.preventDefault();note.hidden=true;
     if(!armed&&!target&&!key){
       gesture={id:e.pointerId,pan:camera.start(e)};
       preview.setPointerCapture(e.pointerId);select(null);return
     }
     gesture={id:e.pointerId,from,to:from,target,key,x:key?.x,y:key?.y,pos:key?.state.legendPos,box:armed,dx:target?.a.dx,dy:target?.a.dy};
     preview.setPointerCapture(e.pointerId);
     if(target||key)select(target?.members)
   });
   preview.addEventListener('pointermove',e=>{
     if(gesture)return move(e);
     if(!armed){const p=point(e);preview.style.cursor=hit(p)||legendHit(p)?'move':'grab'}
   });
   preview.addEventListener('pointerup',e=>{
     if(gesture?.id!==e.pointerId)return;
     move(e);
     const d=gesture;gesture=null;
     if(d.key)clearLegend(d.key);
     if(d.box){
       const r=rectOf(d);
       const peaks=r.l<r.r&&r.t<r.b?findPeaks(plot,r):[];
       if(peaks.length)return place(peaks);
       delete note.dataset.warning;note.textContent='No peak tip in this box.';note.hidden=false
     }
     controls();redraw()
   });
   preview.addEventListener('lostpointercapture',cancel);
   preview.addEventListener('pointercancel',cancel);
   add.onclick=()=>{
     cancel();selected=[];armed=!armed;note.hidden=true;
     controls();redraw();preview.focus({preventScroll:true})
   };
   function remove(){
     if(!selected.length)return;
     cancel();
     for(const a of selected){
       const i=items.indexOf(a);
       if(i>=0)items.splice(i,1)
     }
     select(null)
   }
   del.onclick=remove;
   function update(key,v){
     if(!selected.length){defaults[key]=v;sessions.get(owner).prefs={...defaults}}
     for(const a of selected)a[key]=v;
     queue()
   }
   size.oninput=()=>{if(size.valueAsNumber>=6&&size.valueAsNumber<=24)update('size',size.valueAsNumber)};
   size.onchange=()=>{
     if(finite(size.valueAsNumber))update('size',clamp(size.valueAsNumber,6,24));
     controls()
   };
   size.onblur=()=>{if(!size.value)controls()};
   color.oninput=()=>update('color',color.value);
   leader.onchange=()=>update('leader',leader.checked);
   panel.addEventListener('keydown',e=>{
     if(e.key==='Escape'&&(selected.length||armed||gesture)){
       e.preventDefault();cancel();select(null)
     }else if((e.key==='Delete'||e.key==='Backspace')&&selected.length&&!e.target.closest('input,select,textarea')){
       e.preventDefault();remove()
     }
   });
   function refreshLegend(){
     if(!plot)return;
     plot.legend=legendShow.checked;
     if(previewData)previewData.legend=plot.legend;
     plot.key=makeLegend(plot);queue()
   }
   function bounds(){
     if(!plot)return null;
     const b=inkBounds(plot.base);
     drawLegend(null,null,plot.key,b);
     drawLabels(null,null,layout(plot),b);
     return b.box(8)
   }
   return {bind,reset,renderLayer,refreshLegend,bounds,findPeaks,dragging:()=>!!gesture}
 }
 const legendShow=$('#figLegendShow78'),legendList=$('#figLegendList78');
 const legendSize=$('#figLegendSize78'),legendSizeBox=$('#figLegendSizeBox78');
 let legendRows=[],legendModel=null;
 function legendControls(){
   const state=sessions.get(owner);
   const single=!lines||lines.length===1;
   legendRows=lines||[series];
   state.legends??=new Map();
   const key=JSON.stringify([series.id,single?series.i:'all']);
   if(!state.legends.has(key))state.legends.set(key,{shown:!single&&owner.legpos!=='None',size:single?14:10,names:new Map()});
   legendModel=state.legends.get(key);
   legendSize.value=legendModel.size;
   legendShow.checked=legendModel.shown;
   $('#figLegendTitle78').textContent=single?'Show title':'Show legend';
   legendList.classList.toggle('single78',single);
   legendList.hidden=legendSizeBox.hidden=!legendModel.shown;
   legendList.replaceChildren();
   legendRows.forEach((row,i)=>{
     const line=document.createElement('label'),sample=document.createElement('i'),input=document.createElement('input');
     const original=row.label||String(owner.d.resultName||owner.d.name||owner.d.filename||source.options[source.selectedIndex]?.text||'UV').replace(/\.(csv|res)$/i,'');
     row.label=legendModel.names.get(row.i)||original;
     input.type='text';input.maxLength=120;input.value=row.label;
     input.placeholder=original;input.title=original;input.autocomplete='off';input.spellcheck=false;
     input.setAttribute('aria-label',original);
     input.onfocus=()=>{if(row!==series){source.value=String(i);source.onchange()}};
     input.oninput=()=>{
       row.label=input.value.trim()||original;
       if(row.label===original)legendModel.names.delete(row.i);else legendModel.names.set(row.i,row.label);
       labels78.refreshLegend()
     };
     input.onblur=()=>{input.value=row.label;camera.fitIfNeeded()};
     line.append(sample,input);legendList.append(line)
   });
   syncLegend()
 }
 function syncLegend(){
   Array.from(legendList.children).forEach((el,i)=>{
     const row=legendRows[i],swatch=el.firstElementChild;
     swatch.style.background=row.color;
     swatch.style.height=Math.min(5,row.weight||1)+'pt';
     el.classList.toggle('selected78',row===series)
   })
 }
 legendShow.onchange=()=>{
   legendModel.shown=legendShow.checked;
   legendList.hidden=legendSizeBox.hidden=!legendShow.checked;
   labels78.refreshLegend();camera.fitIfNeeded()
 };
 function changeLegendSize(final){
   let n=legendSize.valueAsNumber;
   if(final){
     n=finite(n)?Math.min(32,Math.max(6,n)):legendModel.size;
     legendSize.value=n
   }
   if(!(n>=6&&n<=32))return;
   legendModel.size=n;labels78.refreshLegend();
   if(final)camera.fitIfNeeded()
 }
 legendSize.oninput=()=>changeLegendSize(false);
 legendSize.onchange=legendSize.onblur=()=>changeLegendSize(true);
 function wrapName(text,pt,limit){
   const parts=[];
   let rest=Array.from(text);
   while(rest.length){
     if(width(rest.join(''),pt)<=limit){parts.push(rest.join(''));break}
     let lo=1,hi=rest.length;
     while(lo+1<hi){
       const mid=(lo+hi)>>1;
       if(width(rest.slice(0,mid).join(''),pt)<=limit)lo=mid;
       else hi=mid
     }
     for(let i=lo-1;i>lo*.58;i--)if(/[\s_/-]/.test(rest[i])){lo=i+1;break}
     parts.push(rest.splice(0,lo).join('').trimEnd())
   }
   return parts
 }
 function makeLegend(p){
   if(!p.legend)return null;
   const state=legendModel,size=state.size,single=legendRows.length===1;
   const lineLen=single?0:1.8*size,indent=single?0:lineLen+.55*size;
   const lineHeight=1.18*size;
   const rows=[];
   let y=0,x=0,w=0,h=0;
   for(const row of legendRows){
     const text=wrapName(row.label,size,size*(single?25:14));
     const rw=Math.max(...text.map(s=>width(s,size)))+indent;
     const rh=text.length*lineHeight;
     if(y&&y+rh>Math.max(196,size*18)){
       x=w+size*1.45;y=0
     }
     rows.push({row,text,x,y});
     h=Math.max(h,y+rh);w=Math.max(w,x+rw);
     y+=rh+size*.52
   }
   const pos=state.legendPos||(single?{x:(p.L+p.R-w)/2,y:p.T-h-10}:{x:p.R+20,y:p.T});
   return {rows,size,single,lineLen,indent,w,h,state,x:pos.x,y:pos.y}
 }
 function drawLegend(g,svg,box,bounds){
   if(!box)return;
   const {x,y,rows,size,lineLen,indent,w,single}=box;
   if(g){g.save();g.font='bold '+size+'px '+font;g.textAlign='left';g.fillStyle=black;g.lineCap='butt'}
   else if(svg)svg.push('<g id="legend">');
   const round=v=>+v.toFixed(4);
   for(const entry of rows){
     const {color,weight}=entry.row,stroke=Math.min(4,weight||1.75)*size/10;
     const left=x+entry.x,right=left+lineLen,base=y+entry.y+size*.85,cy=base-size*.34;
     if(!single){
       if(bounds)bounds.rect(left,cy-stroke/2,right,cy+stroke/2);
       else if(g){
         g.beginPath();g.moveTo(left,cy);g.lineTo(right,cy);g.lineWidth=stroke;g.strokeStyle=color;g.stroke()
       }else svg.push('<line x1="'+round(left)+'" y1="'+round(cy)+'" x2="'+round(right)+'" y2="'+round(cy)+'" stroke="'+esc(color)+'" stroke-width="'+round(stroke)+'"/>')
     }
     entry.text.forEach((label,k)=>{
       const tx=left+indent+(single?(w-width(label,size))/2:0),ty=base+k*size*1.18;
       if(bounds)bounds.text(label,tx,ty,size,'start');
       else if(g)g.fillText(label,tx,ty);
       else svg.push('<text x="'+round(tx)+'" y="'+round(ty)+'" font-family="'+font+'" font-size="'+size+'" font-weight="bold" fill="#000000">'+esc(label)+'</text>')
     })
   }
   if(g)g.restore();else if(svg)svg.push('</g>')
 }

 const labels78=peakLabels();

 function tickMarks(min,max,start,step){
   const span=max-min;
   if(!(step>0&&finite(step))||span/step>100+1e-9||min+step===min)return null;
   const marks=[];
   const digits=Math.max(7,Math.min(16,Math.ceil(Math.log10(Math.max(Math.abs(min),Math.abs(max))/step))+3));
   for(let i=0;i<=100;i++){
     const a=start+i*step;
     if(a>max+span*1e-10)break;
     const n=Math.abs(a)<step*1e-10?0:a;
     const label=clean(n);
     const text=label.length>8||digits>10?String(+n.toPrecision(digits)):label;
     marks.push({ratio:Math.max(0,Math.min(1,(a-min)/span)),text})
   }
   return marks
 }
 function axis(min,max,manual,vertical=false,fits=null){
   const span=max-min;
   if(!(span>0&&finite(span)))return null;
   if(manual!=null)return tickMarks(min,max,min,manual);
   const base=10**Math.floor(Math.log10(span/10));
   const target=vertical?5.5:6;
   const whole=Math.floor(max)-Math.ceil(min)>=3;
   let best=null,score=Infinity;
   for(const scale of [base,base*10]){
     for(const [factor,cost] of [[1,0],[2,0],[2.5,.4],[3,.55],[4,.32],[5,0],[8,1.15]]){
       const step=scale*factor,parts=span/step;
       if(!(parts>=1&&parts<=10)||(whole&&!Number.isInteger(step)))continue;
       if(scale<10&&(factor===2.5||factor===3))continue;
       const exact=step%4===0&&min%(step/2)===0&&
          (parts===4||parts===5)&&(min>0||max<0);
       const first=exact?min:Math.ceil(min/step-1e-10)*step;
       const marks=tickMarks(min,max,first,step);
       if(!marks||marks.length<2)continue;
       const miss=Math.abs(marks.length-target);
       const unused=1-(marks.at(-1).ratio-marks[0].ratio);
       const rank=cost+miss*.25+Math.max(0,miss-1)*(marks.length<target?1.3:.95)+unused;
       if(rank<score&&(!fits||fits(marks))){best=marks;score=rank}
     }
   }
   return best
 }
 function titles(s,c){
   const x=s.unit||'',u=c.unit||'';
   const horizontal=/^ml$/i.test(x)?'Elution volume (mL)':
     (s.o.key==='t'||/^(min|sec|s|h)$/i.test(x)?'Time':'Elution volume')+(x?' ('+x+')':'');
   const uv=UVScope78.isUV(c)||/^mau$/i.test(u);
   const vertical=uv&&/^mau$/i.test(u)?'UV absorbance (mAu)':
     (uv?'UV absorbance':c.name)+(u?' ('+u+')':'');
   return [horizontal,vertical]
 }
 function trace(series,x0,x1,y0,y1,L,T,w,h,emit,fast){
   const {x,y,offset,dy=0}=series;
   const from=Math.max(0,lower(x,x0+offset)-1),to=Math.min(x.length,lower(x,x1+offset)+1);
   const sx=w/(x1-x0),sy=h/(y1-y0);
   let a,b,pen=false,seen=false;
   function point(j){
     const u=(x[j]-offset-x0)*sx,v=(y1-y[j]-dy)*sy;
     if(!finite(y[j])||!finite(x[j])||!finite(u)||!finite(v)){a=undefined;pen=false;return}
     if(a!==undefined){
       const dx=u-a,dy=v-b;
       let lo=0,hi=1;
       if(dx===0){if(a<0||a>w)hi=-1}
       else{
         const left=-a/dx,right=(w-a)/dx;
         lo=Math.max(lo,Math.min(left,right));hi=Math.min(hi,Math.max(left,right))
       }
       if(dy===0){if(b<0||b>h)hi=-1}
       else{
         const top=-b/dy,bottom=(h-b)/dy;
         lo=Math.max(lo,Math.min(top,bottom));hi=Math.min(hi,Math.max(top,bottom))
       }
       if(hi>=lo){
         if(!pen||lo>0)emit(true,L+a+lo*dx,T+b+lo*dy);
         emit(false,L+a+hi*dx,T+b+hi*dy);
         pen=hi===1;seen=true
       }else pen=false
     }
     a=u;b=v
   }
   if(fast&&to-from>12000){
     for(let i=from;i<to;){
       if(!finite(y[i])){point(i++);continue}
       const column=Math.floor((x[i]-offset-x0)*sx*fast);
       let k=i+1,low=i,high=i;
       while(k<to&&finite(y[k])&&Math.floor((x[k]-offset-x0)*sx*fast)===column){
         if(y[k]<y[low])low=k;if(y[k]>y[high])high=k;k++
       }
       const m=Math.min(low,high),n=Math.max(low,high);
       point(i);if(m>i)point(m);if(n>m)point(n);if(k-1>n)point(k-1);i=k
     }
   }else for(let j=from;j<to;j++)point(j);
   return seen
 }
 function render(data,canvas,crop=null){
   const {series,values,yTicks}=data,[x0,x1,,y0,y1]=values;
   let {xTicks}=data;
   const ctx=canvas?.getContext('2d'),svg=[],bounds=inkBounds();
   if(canvas===preview)camera.apply(canvas);
   else if(ctx){
     ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
     const k=600/72;
     ctx.setTransform(k,0,0,k,-crop.l*k,-crop.t*k)
   }else{
     const {l,t,w,h}=crop;
     svg.push('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'pt" height="'+h+'pt" viewBox="'+[l,t,w,h].join(' ')+'"><rect x="'+l+'" y="'+t+'" width="'+w+'" height="'+h+'" fill="#fff"/>')
   }
   const {xTitle,xTick,yTitle,yTick,lineWidth}=data,number=v=>+v.toFixed(4);
   const maxLabel=(ticks,size)=>Math.max(1,...ticks.map(m=>width(m.text,size)));
   const yLabel=maxLabel(yTicks,yTick);
   const left=label=>Math.max(68,28+yTitle+yLabel,3+label/2);
   const right=label=>W-Math.max(20,label/2+3);
   const fits=marks=>{
     const label=maxLabel(marks,xTick);
     return marks.length<2||(marks[1].ratio-marks[0].ratio)*(right(label)-left(label))>=label+6
   };
   if(values[2]==null&&!fits(xTicks))xTicks=axis(x0,x1,null,false,fits)||xTicks;
   const xLabel=maxLabel(xTicks,xTick),L=left(xLabel),R=right(xLabel);
   const B=H-Math.max(62,29+xTick+xTitle);
   const w=R-L,lines=data.lines||[series];
   const h=Math.min(B-16,w/1.8),T=B-h;
   function textAt(label,x,y,pt,anchor='middle',vertical=false,space=Infinity){
     bounds.text(label,x,y,pt,anchor,vertical,space);
     const fit=width(label,pt)>space?' textLength="'+number(space)+'" lengthAdjust="spacingAndGlyphs"':'';
     if(ctx){
       ctx.save();ctx.translate(x,y);if(vertical)ctx.rotate(-Math.PI/2);
       ctx.font='bold '+pt+'px '+font;ctx.fillStyle=black;
       ctx.textAlign=anchor==='end'?'right':anchor==='start'?'left':'center';ctx.fillText(label,0,0,Math.min(space,10000));ctx.restore()
     }else svg.push('<text x="'+number(x)+'" y="'+number(y)+'"'+(vertical?' transform="rotate(-90 '+number(x)+' '+number(y)+')"':'')+' text-anchor="'+anchor+'" font-family="'+font+'" font-weight="bold" font-size="'+pt+'"'+fit+'>'+esc(label)+'</text>')
   }
   function path(color,stroke,build){
     const line=[];
     if(ctx)ctx.beginPath();
     const result=build((move,x,y)=>{
       if(ctx){if(move)ctx.moveTo(x,y);else ctx.lineTo(x,y)}
       else line.push((move?'M':'L')+number(x)+' '+number(y))
     });
     if(ctx){
       ctx.lineWidth=stroke;ctx.strokeStyle=color;ctx.lineJoin='round';ctx.lineCap='butt';ctx.stroke()
     }else svg.push('<path fill="none" stroke="'+esc(color)+'" stroke-width="'+stroke+'" stroke-linejoin="round" d="'+line.join('')+'"/>');
     return result
   }
   if(ctx){ctx.save();ctx.beginPath();ctx.rect(L,T,w,h);ctx.clip()}
   else svg.push('<defs><clipPath id="plot"><rect x="'+L+'" y="'+T+'" width="'+w+'" height="'+h+'"/></clipPath></defs><g clip-path="url(#plot)">');
   let seen=false;
   for(const row of lines){
     const stroke=row.weight??lineWidth;
     const drawn=canvas===preview?paintTrace(ctx,row,{x0,x1,y0,y1,L,T,w,h},row.color,stroke):
       path(row.color,stroke,emit=>trace(row,x0,x1,y0,y1,L,T,w,h,emit,0));
     if(drawn)seen=true
   }
   if(ctx)ctx.restore();else svg.push('</g>');
   const xx=m=>L+w*m.ratio,yy=m=>B-h*m.ratio;
   path(black,3,emit=>{
     emit(true,L,T-1.5);emit(false,L,B);emit(false,R+1.5,B);
     for(const m of xTicks){emit(true,xx(m),B);emit(false,xx(m),B+8)}
     for(const m of yTicks){emit(true,L-8,yy(m));emit(false,L,yy(m))}
   });
   const stride=(marks,dim,min)=>marks.length>1?Math.max(1,Math.ceil(min/((marks[1].ratio-marks[0].ratio)*dim))):1;
   const everyX=stride(xTicks,w,xLabel+6),everyY=stride(yTicks,h,yTick+3);
   xTicks.forEach((m,i)=>{if(i%everyX===0)textAt(m.text,xx(m),B+10+xTick,xTick)});
   yTicks.forEach((m,i)=>{if(i%everyY===0)textAt(m.text,L-11,yy(m)+yTick*.34,yTick,'end')});
   const [tx,ty]=series.titles;
   textAt(tx,L+w/2,H-14,xTitle,'middle',false,w+20);
   textAt(ty,yTitle+7,B-h/2,yTitle,'middle',true,h+2*T-12);
   bounds.rect(L-8,T-1.5,R+1.5,B+8);
   labels78.renderLayer({lines,base:bounds.box(),legend:data.legend,L,R,T,B,x0,y1,sx:w/(x1-x0),sy:h/(y1-y0)},canvas,svg);
   if(!ctx)return new Blob([...svg,'</svg>'],{type:'image/svg+xml;charset=utf-8'});
   return seen
 }
async function png600(canvas){
 const png=await new Promise((ok,fail)=>canvas.toBlob(
   blob=>blob?ok(blob):fail(Error('无法生成 PNG 图像。')),'image/png'));
 const pHYs=0x70485973,IDAT=0x49444154;
 const chunk=new DataView(new ArrayBuffer(21));
 chunk.setUint32(0,9);
 chunk.setUint32(4,pHYs);
 chunk.setUint32(8,23622);
 chunk.setUint32(12,23622);
 chunk.setUint8(16,1); // metres
 let crc=0xffffffff;
 for(const byte of new Uint8Array(chunk.buffer,4,13)){
   crc^=byte;
   for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
 }
 chunk.setUint32(17,~crc);
 for(let pos=8;pos+12<=png.size;){
   const header=new DataView(await png.slice(pos,pos+8).arrayBuffer());
   const type=header.getUint32(4),next=pos+12+header.getUint32(0);
   if(next>png.size)break;
   if(type===pHYs||type===IDAT)
     return new Blob([png.slice(0,pos),chunk,png.slice(type===pHYs?next:pos)],{type:'image/png'});
   pos=next
 }
 throw Error('无法读取 PNG 图像头。')
}

 const titleX=$('#figXT78'),titleY=$('#figYL78'),mode=$('#figMode78');
 const sizes={xTitle:$('#figXTitleSize78'),xTick:$('#figXTickSize78'),
              yTitle:$('#figYTitleSize78'),yTick:$('#figYTickSize78'),lineWidth:$('#figLine78')};
 const auto=$('#figAuto78'),sessions=new WeakMap();
 let owner=null,series=null,choices=[],lines=null,frame=0,saving=false;
 function options(s){
   return Visibility78.signals(s).map(([i])=>i).filter(i=>{
     const c=s.d.curves[i];
     return (UVScope78.isUV(c)||c.role==='uv')&&c[s.o.key]?.length>1
   })
 }
 function button(s){
   if(!(s.comparing?s.layouts?.length:options(s).length))return '';
   return '<button class="tool" data-do="figure78" title="Figure Studio" aria-haspopup="dialog">'+
     '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M3 3V28H29"/><path d="M7 24C10 24 10 6 14 6S17 24 20 24S23 15 25 15S27 24 29 24"/></svg><span>Figure Studio</span></button>'
 }
 const sourceBox=panel.querySelector('.figSource78');
 sourceBox.insertAdjacentHTML('afterend',Curve78.swatches('figColors78','UV line color'));
 const swatchBox=$('#figColors78');
 function selectInk(ink){
   if(!series)return;
   series.color=ink;
   sessions.get(owner).colors.set(series.i,ink);
   sourceBox.querySelector('i').style.background=ink;
   Curve78.markInk(swatchBox,ink);
   paint()
 }
 function saveFields(){
   if(!series||!owner)return;
   const state=sessions.get(owner);
   state.last=series.id;
   state.items.set(series.id,{align:owner.align78,values:fields.map(el=>el.value),mode:mode.value,
     tx:titleX.value,ty:titleY.value,sizes:Object.fromEntries(Object.entries(sizes).map(([k,el])=>[k,el.value]))})
 }
 function messageText(note){
   if(note)previewData=null;
   message.hidden=!note;message.textContent=note;
   save.disabled=!!note||saving
 }
 function value(el){
   const raw=el.value.trim();
   return /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(raw)?Number(raw):NaN
 }
 function invalid(el,on){
   if(on)el.setAttribute('aria-invalid','true');else el.removeAttribute('aria-invalid');
   return on
 }
 function read(){
   const v=fields.map((el,i)=>i%3===2&&!el.value.trim()?null:value(el));
   let note='';
   const ticks=[];
   for(const i of [0,3]){
     const ok=finite(v[i])&&finite(v[i+1])&&v[i]<v[i+1]&&finite(v[i+1]-v[i]);
     invalid(fields[i],!ok);invalid(fields[i+1],!ok);
     if(!ok)note='Min must be less than Max.';
     const step=v[i+2],div=mode.value==='divs';
     const spacing=step==null?null:div?(v[i+1]-v[i])/step:step;
     const marks=ok&&(!div||step==null||Number.isInteger(step))?axis(v[i],v[i+1],spacing,i===3):null;
     if(invalid(fields[i+2],ok&&!marks))note=div?'Enter 1 to 100 divisions.':'Use a positive step with at most 100 intervals.';
     ticks.push(marks)
   }
   const dimensions={};
   for(const [key,el] of Object.entries(sizes)){
     const n=dimensions[key]=value(el);
     if(invalid(el,!finite(n)||n<+el.min||n>+el.max))
       note='Choose a '+(key==='lineWidth'?'line width':'font size')+' from '+el.min+' to '+el.max+' pt.'
   }
   if(note){messageText(note);return null}
   if(lines){
     series.weight=dimensions.lineWidth;
     sessions.get(owner).weights.set(series.i,series.weight)
   }
   return {series:{...series,titles:[titleX.value,titleY.value]},lines,legend:legendShow.checked,
     values:v,xTicks:ticks[0],yTicks:ticks[1],
     ...dimensions}
 }
 function paint(){
   if(frame)cancelAnimationFrame(frame);frame=0;
   if(!series)return;
   const data=read();
   if(!data)return;
   sourceBox.querySelector('i').style.height=data.lineWidth+'pt';
   syncLegend();
   previewData=data;
   if(!render(data,preview)){messageText(lines?'No curve in this range.':'No UV curve in this range.');return}
   messageText('');saveFields();return data
 }
 function schedule(){
   if(!frame)frame=requestAnimationFrame(paint)
 }
 function secBounds(){
   const start=value(fields[0]),end=value(fields[1]);
   if(!(start<end))return null;
   let min=Infinity,max=-Infinity;
   for(const {x,y,offset,dy=0} of lines||[series]){
     const a=start+offset,b=end+offset;
     if(b<x[0]||a>x[x.length-1])continue;
     const [low,high]=range(x,y,a,b);
     min=Math.min(min,low+dy);max=Math.max(max,high+dy);
     for(const edge of [a,b]){
       const v=ChartRules.probe(x,y,edge);
       if(finite(v)){min=Math.min(min,v+dy);max=Math.max(max,v+dy)}
     }
   }
   if(!(min<=max))return null;
   const step=max<10?2:max<100?10:max<500?50:max<1000?100:10**(Math.floor(Math.log10(max))-1);
   const floor=Math.min(0,Math.floor(min)),ceiling=Math.max(0,(Math.floor(max/step)+1)*step);
   return [floor,Math.max(ceiling,floor+1)]
 }
 function setY(){
   const limits=secBounds();
   if(limits){
     fields[3].value=clean(limits[0]);fields[4].value=clean(limits[1]);fields[5].value=''
   }
 }
 function useAxes(initial=false){
   const s=owner,u=series.unit,left=Axis78.left(s)===u;
   const [b,t]=left?[s.v.b,s.v.t]:Axis78.displayBounds(s,u);
   const pair=(k,lo,hi)=>{
     const narrow=hi-lo<1;
     fields[k].value=narrow?clean(lo):String(Axis78.rounded(lo));
     fields[k+1].value=narrow?clean(hi):String(Axis78.rounded(hi))
   };
   pair(0,s.v.l-s.offset,s.v.r-s.offset);pair(3,b,t);
   fields[2].value=fields[5].value='';
   if((!lines&&!s.show[series.i])||(initial&&left&&Axis78.automatic(s,false)&&!s.zoom.length))setY()
 }
 function identity(s,i){return JSON.stringify([i,s.o.key,s.offset,false,s.d.curves[i].chrom])}
 function load(i){
   const s=owner,c=s.d.curves[i],key=s.o.key;
   const id=identity(s,i);
   series={id,i,x:c[key],y:c.y,offset:s.offset,unit:c.unit,color:sessions.get(s).colors.get(i)||black};
   source.value=String(i);sourceBox.querySelector('i').style.background=series.color;
   Curve78.bindInks(swatchBox,series.color,selectInk);
   const prev=sessions.get(s).items.get(id);
   mode.value=prev?.mode||'step';
   for(const [key,el] of Object.entries(sizes))el.value=prev?.sizes[key]??el.defaultValue;
   [titleX.value,titleY.value]=prev?[prev.tx,prev.ty]:titles(s,c);
   if(prev)fields.forEach((el,j)=>el.value=prev.values[j]);
   else useAxes(true);
   labels78.bind(id);legendControls();spacingLabels();paint()
 }
 function editLine(row){
   series=row;
   source.value=String(lines.indexOf(row));source.title=row.label;
   sizes.lineWidth.value=row.weight;
   sourceBox.querySelector('i').style.background=row.color;
   Curve78.bindInks(swatchBox,row.color,selectInk)
 }
 function loadComparison(s){
   const state=sessions.get(s),channel=s.compareSignal78??'';
   const id=JSON.stringify(['comparison',channel,s.o.key,s.offset,s.dx,s.dy,false]);
   const prev=state.items.get(id);
   const labels=new Set();
   lines=s.layouts.map(({q,dx,dy})=>{
     const c=primary(q),ordinal=s.pick.indexOf(q.d.id),i=JSON.stringify([ordinal,channel]);
     let label=String(q.d.resultName||q.d.name||q.d.filename||ordinal+1).replace(/\.(csv|res)$/i,'');
     if(labels.has(label))label+=' ('+(ordinal+1)+')';
     labels.add(label);
     return {id,i,label,x:coord(q,q.o.channel),y:c.y,unit:c.unit,offset:s.offset-dx,dy,
       color:state.colors.get(i)??comparisonInk78(ordinal),weight:state.weights.get(i)??1.75}
   });
   source.replaceChildren(...lines.map((row,i)=>new Option(row.label,i)));
   source.disabled=lines.length===1;
   mode.value=prev?.mode||'step';
   for(const [key,el] of Object.entries(sizes))el.value=prev?.sizes[key]??el.defaultValue;
   editLine(lines.find(row=>row.i===state.lastPen)||lines[0]);
   [titleX.value,titleY.value]=prev?[prev.tx,prev.ty]:titles(s,primary(s));
   if(prev){
     fields.forEach((el,j)=>el.value=prev.values[j]);
     if(JSON.stringify(prev.align??null)!==JSON.stringify(s.align78??null))setY()
   }else useAxes(true);
   labels78.bind(id);legendControls();spacingLabels();paint()
 }
 function open(s){
   if(panel.open)return;
   choices=s.comparing?s.layouts:options(s);
   if(!choices?.length)return;
   const done=Workspace78.defaultsLoaded78(s);
   owner=s;
   if(!sessions.has(s))sessions.set(s,{items:new Map(),colors:new Map(),weights:new Map()});
   format.value=sessions.get(s).imageFormat==='svg'?'svg':'png';
   source.setAttribute('aria-label',s.comparing?'Result curve':'UV curve');
   swatchBox.setAttribute('aria-label',s.comparing?'Result line color':'UV line color');
   if(s.comparing){
     loadComparison(s);panel.showModal();panel.scrollTop=0;camera.openView();done();return
   }
   source.removeAttribute('title');
   const last=sessions.get(s).last;
   const first=choices.find(i=>identity(s,i)===last)
     ??(choices.includes(s.o.channel)?s.o.channel:choices[0]);
   source.replaceChildren(...choices.map(i=>{
     const c=s.d.curves[i];
     return new Option(c.name+' ('+c.unit+')',i)
   }));
   source.disabled=choices.length===1;
   load(first);panel.showModal();panel.scrollTop=0;camera.openView();done()
 }
 function spacingLabels(){
   const div=mode.value==='divs';
   for(const [i,key] of [[2,'X'],[5,'Y']]){
     fields[i].setAttribute('aria-label',key+(div?' divisions':' tick interval'));
     fields[i].title=div?'Number of equal intervals':'Distance between major ticks'
   }
 }
 function spacingMode(){
   for(const i of [2,5]){
     const span=value(fields[i-1])-value(fields[i-2]),step=value(fields[i]);
     const n=span/step;
     fields[i].value=finite(n)&&n>0?(mode.value==='divs'?String(Math.min(100,Math.max(1,Math.round(n)))):clean(n)):''
   }
   spacingLabels();paint()
 }
 function exportWarning(text){
   const note=$('#figLabelNote78');
   note.dataset.warning='true';note.textContent=text;note.hidden=false
 }
 function clearWarning(){
   const note=$('#figLabelNote78');
   if(note.dataset.warning)note.hidden=true
 }
 format.onchange=()=>{
   if(owner)sessions.get(owner).imageFormat=format.value;
   clearWarning()
 };
 async function exportImage(){
   if(saving)return;
   clearWarning();
   const data=paint();
   if(!data)return;
   const ext=format.value,doc=owner;
   const name=doc.comparing?'Comparison.'+ext:(doc.d.name||'UV').replace(/\.(csv|res|zip|txt)$/i,'')+' - UV.'+ext;
   saving=save.disabled=true;
   try{
     let blob;
     const crop=labels78.bounds();
     if(ext==='svg')blob=render(data,null,crop);
     else{
       const canvas=document.createElement('canvas');
       const w=Math.ceil(crop.w*600/72),h=Math.ceil(crop.h*600/72);
       if(w>16384||h>16384||w*h>64000000)throw Error('PNG is too large. Move the labels closer or save as SVG.');
       canvas.width=w;canvas.height=h;
       try{render(data,canvas,crop);blob=await png600(canvas)}
       finally{canvas.width=canvas.height=1}
     }
     download(blob,name,saveHost?{s:{},onFinish:result=>{
       if(result==='failed'&&owner===doc)exportWarning('Could not save the graph.')
     }}:null)
   }catch(err){if(owner===doc)exportWarning(err.message)}
   finally{saving=false;save.disabled=!message.hidden}
 }
 for(const el of fields){el.inputMode='decimal';el.maxLength=20;el.autocomplete='off'}
 panel.addEventListener('input',e=>{if(e.target.tagName==='INPUT'&&e.target.type!=='color'&&!e.target.closest('#figLabelTools78,#figLegend78'))schedule()});
 panel.addEventListener('keydown',e=>e.stopPropagation());
 source.onchange=()=>{
   if(!lines){load(Number(source.value));camera.openView();return}
   const next=lines[Number(source.value)];
   paint();editLine(next);sessions.get(owner).lastPen=next.i;paint()
 };
 mode.onchange=spacingMode;
 use.onclick=()=>{useAxes();paint()};
 auto.onclick=()=>{setY();paint()};
 save.onclick=exportImage;
 $('#figClose78').onclick=()=>panel.close();
 panel.addEventListener('close',()=>{
   if(owner&&series&&frame)paint();
   if(frame)cancelAnimationFrame(frame);frame=0;
   labels78.reset();camera.closeView();legendRows=[];legendModel=null;legendList.replaceChildren();
   owner=null;series=null;choices=[];lines=null;
   preview.getContext('2d').clearRect(0,0,W,H)
 });
 function snapshot(s){
   const state=sessions.get(s);
   if(!state)return;
   const list=m=>Array.from(m||[]);
   return {imageFormat:state.imageFormat,prefs:state.prefs,last:state.last,lastPen:state.lastPen,colors:list(state.colors),weights:list(state.weights),
     items:list(state.items),labels:list(state.labels),cameras:list(state.cameras),
     legends:list(state.legends).map(([k,v])=>[k,{...v,names:list(v.names)}])}
 }
 function restore(s,data){
   if(!data)return;
   const decode=rows=>{
     if(!Array.isArray(rows)||!rows.every(p=>Array.isArray(p)&&p.length===2))throw Error('Invalid figure settings.');
     return new Map(rows)
   };
   const state={imageFormat:data.imageFormat,last:data.last,lastPen:data.lastPen};
   for(const k of ['items','labels','colors','weights','legends','cameras'])state[k]=decode(data[k]||[]);
   const ink=v=>typeof v==='string'&&/^#[a-f\d]{6}$/i.test(v);
   const check=ok=>{if(!ok)throw Error('Invalid figure settings.')};
   if(data.prefs){
     check(ink(data.prefs.color)&&finite(data.prefs.size)&&data.prefs.size>=6&&data.prefs.size<=24);
     state.prefs={color:data.prefs.color,leader:!!data.prefs.leader,size:data.prefs.size}
   }
   for(const c of state.colors.values())check(ink(c));
   for(const w of state.weights.values())check(finite(w)&&w>0&&w<=100);
   for(const entry of state.items.values())check(Array.isArray(entry?.values)&&entry.values.length===fields.length&&entry.sizes&&
     typeof entry.tx==='string'&&typeof entry.ty==='string'&&['divs','step'].includes(entry.mode));
   for(const set of state.labels.values())check(Array.isArray(set)&&set.every(a=>Number.isInteger(a?.index)&&a.index>=0&&
     finite(a.dx)&&finite(a.dy)&&ink(a.color)&&finite(a.size)&&a.size>=6&&a.size<=24));
   for(const v of state.legends.values()){
     check(finite(v?.size)&&v.size>=6&&v.size<=32&&(!v.legendPos||finite(v.legendPos.x)&&finite(v.legendPos.y)));
     v.names=decode(v.names);
     for(const t of v.names.values())check(typeof t==='string'&&t.length<=120)
   }
   for(const c of state.cameras.values())check(finite(c?.cx)&&finite(c.cy)&&finite(c.zoom)&&c.zoom>0&&c.zoom<=12);
   sessions.set(s,state)
 }
 function flush(){return !!(panel.open&&owner&&series&&paint())}
 return {button,open,snapshot,restore,flush,findPeaks:labels78.findPeaks}
})();

;
'use strict';
const Batch78=(()=>{
 const panel=$('#batch78'),mode=$('#batchMode78'),ratio=$('#batchRatio78');
 const info=$('#batchInfo78'),progress=$('#batchProgress78'),errors=$('#batchErrors78');
 const start=$('#batchStart78'),cancel=$('#batchCancel78'),close=$('#batchClose78');
 let session=null;
 const button=disabled=>tool('batch78','export','Batch Export',false,disabled);
 for(const key of Copy78.formats()){
   const [w,h]=Copy78.size(null,'presentation',null,key);
   ratio.add(new Option(key+'   ·   '+w+' × '+h,key))
 }
 function safeName(value,ext){
   let name=String(value||'').replace(/\.(?:csv|tsv|txt|zip|res|result|uwork|png|xlsx)$/i,'')
     .replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().replace(/[. ]+$/,'')||'Result';
   if(/^(con|aux|prn|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(?:\.|$)/i.test(name))name='_'+name;
   return [...name].slice(0,200).join('').trimEnd()+'.'+ext
 }
 function title(d){return d.resultName||d.name||d.filename}
 function send(message,expected){
   return new Promise((resolve,reject)=>{
     const receive=e=>{
       if(typeof e.data!=='string'||!e.data.startsWith('batch78:'))return;
       const [,code,value]=e.data.split(':');
       host.removeEventListener('message',receive);
       try{
         if(code==='cancel')return resolve(null);
         const result=decodeURIComponent(value||'');
         if(code!==expected)throw Error(result||'导出失败。');
         resolve(result)
       }catch(err){reject(err)}
     };
     host.addEventListener('message',receive);
     try{host.postMessage('batch78:'+message)}
     catch(err){host.removeEventListener('message',receive);reject(err)}
   })
 }
 async function destination(){
   if(host){
     const name=await send('choose','ready');
     if(!name)return null;
     return {name,async save(leaf,blob){
       const data=encode64(new Uint8Array(await blob.arrayBuffer()));
       await send('save:'+encodeURIComponent(leaf)+':'+data,'saved')
     },end(){host.postMessage('batch78:end')}}
   }
   if(!window.showDirectoryPicker)throw Error('请在桌面版中选择导出文件夹。');
   const folder=await window.showDirectoryPicker({mode:'readwrite'});
   return {name:folder.name,async save(leaf,blob){
     let name=leaf;
     for(let n=2;;n++){
       try{await folder.getFileHandle(name)}
       catch(e){if(e.name==='NotFoundError')break;if(e.name!=='TypeMismatchError')throw e}
       const cut=leaf.lastIndexOf('.');name=leaf.slice(0,cut)+' ('+n+')'+leaf.slice(cut)
     }
     const file=await folder.getFileHandle(name,{create:true});
     const stream=await file.createWritable();
     try{await stream.write(blob);await stream.close()}
     catch(e){await stream.abort().catch(()=>{});throw e}
   }}
 }
 function comparison(group,rows){
   if(rows===group.layouts&&!group.tile)return group;
   const view={...group,tile:false,layouts:rows};
   if(group.tile){
     view.layouts=rows.map(row=>({...row,dx:group.offset-comparisonZero(row.q),dy:group.align78?row.dy:0}));
     if(rows.length===1){
       const {q,dx}=view.layouts[0],tile={...q,offset:comparisonZero(q)};
       Axis78.tileView(group,tile);
       const frame=group.tileRanges78?.[q.d.id]?.at(-1)||tile.v;
       view.v={...frame,l:frame.l+dx,r:frame.r+dx}
     }
   }
   Curve78.restoreStyles(view,view.pick.map(id=>Curve78.compareStyle(group,id,true)));
   return view
 }
 const format=$('#batchFormat78'),custom=$('#batchCustom78'),signals=$('#batchSignals78');
 const range=$('#batchRange78'),limits=$('#batchLimits78'),pick=$('#batchPick78');
 let readRatio;
 custom.lastElementChild.outerHTML=Copy78.ratioFields('batchRatio');
 ratio.add(new Option('Custom…','custom'));
 function options(){
   const type=format.value;
   if(type==='png'){
     const key=ratio.value==='custom'?readRatio():ratio.value;
     return {type,key,combined:!!session.group&&mode.value==='combined'}
   }
   const chosen=new Set([...pick.querySelectorAll('input:checked')].map(c=>c.value));
   if(signals.value==='custom'&&![...chosen].some(s=>s!=='events'))
     throw Error(Locale78.text('Select at least one signal.'));
   const lo=$('#batchMin78').valueAsNumber,hi=$('#batchMax78').valueAsNumber;
   if(range.value==='custom'&&!(Number.isFinite(lo)&&Number.isFinite(hi)&&lo<hi))
     throw Error(Locale78.text('Enter a valid X range.'));
   return {type,signals:signals.value,pick:chosen,range:range.value,lo,hi}
 }
 function describe(){
   if(!session||session.working)return;
   const {group,rows}=session,png=format.value==='png';
   mode.parentElement.hidden=!png||!group;
   ratio.parentElement.hidden=!png;
   custom.hidden=!png||ratio.value!=='custom';
   signals.parentElement.hidden=range.parentElement.hidden=png;
   pick.hidden=png||signals.value!=='custom';
   limits.hidden=png||range.value!=='custom';
   info.classList.remove('bad');
   try{
     const opts=options(),n=rows.length,count=opts.combined?1:n;
     const detail=custom.hidden?'':'  ·  '+Copy78.customSize(opts.key).join(' × ')+' px';
     const label=opts.type.toUpperCase();
     info.textContent=Locale78.zh?n+(group?' 条可见曲线':' 项已选')+'  ·  '+count+' 个 '+label+detail:
       n+(group?' visible':' selected')+'  ·  '+count+' '+label+(count===1?' file':' files')+detail;
     start.disabled=false
   }catch(err){info.classList.add('bad');info.textContent=err.message;start.disabled=true}
 }
 function freeze(disabled){
   for(const el of panel.querySelectorAll('input,select'))el.disabled=disabled;
   start.disabled=close.disabled=disabled
 }
 async function render(job,entry){
   const opts=job.options;
   if(job.group){
     if(opts.type==='png')return Copy78.build(comparison(job.group,entry?[entry]:job.group.layouts),'presentation',opts.key);
     const {q,dx}=entry;
     const view=job.group.tile?job.group.tileRanges78?.[q.d.id]?.at(-1)||q.v:
       {...q.v,l:job.group.v.l-dx,r:job.group.v.r-dx};
     return ExportData78.batchFile({...q,v:view,offset:job.group.tile?comparisonZero(q):job.group.offset-dx},opts)
   }
   const output=s=>opts.type==='png'?Copy78.build(s,'presentation',opts.key):ExportData78.batchFile(s,opts);
   if(!entry.s)return CsvCatalog78.withExport78(entry.item,output);
   const s=entry.s;
   if(s.ready78)await s.ready78;
   if(s.pendingPeak78)await s.pendingPeak78;
   if(s.filterJob78)await s.filterJob78.done;
   return output(s)
 }
 function open(){
   if(session||busy||Workspace78.pending||ResultBrowser78.pending||compareSource78||browsing&&ResultBrowser78.inTrash)return;
   const group=!browsing&&S?.comparing?S:null;
   const rows=group?group.layouts:browsing?ResultBrowser78.chosen():[];
   if(!rows.length||!ResultBrowser78.lockSelection())return;
   closeMenus();cancelChartClicks();
   session={group,rows};
   const key=group?.presentation78;
   if(key&&Copy78.customSize(key))ratio.value=Copy78.formats().includes(key)?key:'custom';
   const previous=custom.querySelectorAll('input');
   const last=previous[0].value+':'+previous[1].value;
   readRatio=Copy78.ratioEditor(custom,key||last);
   progress.hidden=errors.hidden=true;
   errors.textContent='';describe();
   panel.showModal()
 }
 function finish(msg){
   session=null;panel.close();ResultBrowser78.unlock();
   if(msg){
     const toast=$('#toast');toast.textContent=msg;
     clearTimeout(timeout78);timeout78=setTimeout(()=>toast.textContent='',4500)
   }
 }
 function stop(){
   if(!session?.working)return finish();
   session.stop=true;cancel.disabled=true;info.textContent='正在停止…'
 }
 async function run(){
   const job=session;
   if(!job||job.working)return;
   try{job.options=options()}catch(e){describe();return}
   const entries=job.options.combined?[null]:job.rows;
   const n=entries.length,failures=[];
   let saved=0,folder;
   job.working=true;job.stop=false;
   freeze(true);
   errors.hidden=true;
   try{
     folder=await destination();
     if(!folder)return;
     progress.hidden=false;progress.max=n;progress.value=0;cancel.textContent='Stop';
     for(const [i,row] of entries.entries()){
       if(job.stop)break;
       const name=safeName(row?row.item?.alias78||row.item?.name||title(row.q?.d||row.d):'Compare',job.options.type);
       info.textContent=(i+1)+' / '+n+'   '+name;
       try{
         const blob=await render(job,row);
         if(job.stop)break;
         await folder.save(name,blob);saved++
       }catch(e){failures.push(name+'  '+e.message)}
       progress.value=i+1
     }
     const label=job.options.type.toUpperCase();
     const msg=Locale78.zh?(job.stop?'已停止，':'')+'已保存 '+saved+' / '+n+' 个 '+label:
       (job.stop?'Stopped. ':'')+'Saved '+saved+' / '+n+' '+label+(n===1?' file':' files');
     if(!failures.length)return finish(msg+'　'+folder.name);
     errors.textContent=msg+'\n'+failures.join('\n');errors.hidden=false
   }catch(e){
     if(e.name!=='AbortError'){errors.textContent=e.message;errors.hidden=false}
   }finally{
     folder?.end?.();
     job.working=false;
     freeze(false);cancel.disabled=false;
     cancel.textContent='Cancel';progress.hidden=true;
     if(session)describe()
   }
 }
 panel.addEventListener('input',describe);
 panel.addEventListener('change',describe);
 start.onclick=run;
 cancel.onclick=close.onclick=stop;
 panel.oncancel=e=>{e.preventDefault();stop()};
 panel.addEventListener('keydown',e=>e.stopPropagation());
 return {button,open}
})();

;
'use strict';
const Locale78=(()=>{
 const words={"Home": "主页", "Axes": "坐标轴", "Curve": "曲线", "Results": "结果", "Compare": "比较", "Minimize": "最小化", "Restore": "还原", "Close": "关闭", "Close Result(s)": "关闭结果", "Curve Selection": "曲线选择", "Curve Selection and Results": "曲线选择和结果", "Preview width": "预览区宽度", "Folders width": "文件夹栏宽度", "Chromatograms": "色谱图", "Copy to Clipboard": "复制到剪贴板", "Presentation": "演示图", "Window": "窗口", "Export": "导出", "Export CSV": "导出 CSV", "Export CSV...": "导出 CSV…", "Zoom": "缩放", "Reset": "重置", "Data Points": "数据点", "Clear": "清除", "Edges": "峰边界", "Snap Edges": "峰界吸附", "Peak count": "峰数", "Max peaks": "峰数上限", "Integration": "积分", "Show In Chart": "图中显示", "Method Marks": "方法标记", "Phases": "运行阶段", "Show in Legend": "图例显示", "Location": "位置", "None": "无", "Right": "右侧", "Top": "上方", "Curve Name": "曲线名称", "Result Name": "结果名称", "Result name": "结果名称", "Scouting Variables": "筛选变量", "Documentation": "记录", "Run Record": "运行记录", "Style": "样式", "Weight": "线宽", "Dashes": "线型", "Color": "颜色", "UV Color": "UV 颜色", "UV Path Length": "UV 光程", "UV Path Length (mm)": "UV 光程 (mm)", "Snap detected and dragged peak limits to fraction boundaries": "自动检峰或拖动峰界时，吸附到最近的分管边界", "Left Unit": "左轴单位", "Right Unit": "右轴单位", "Secondary Left Unit": "左侧副轴单位", "Secondary Right Unit": "右侧副轴单位", "Unit": "单位", "Min": "最小值", "Max": "最大值", "Volume": "体积", "Time": "时间", "mL Volume": "mL 体积", "ml Volume": "ml 体积", "L Volume": "L 体积", "l Volume": "l 体积", "µl Volume": "µl 体积", "µL Volume": "µL 体积", "μl Volume": "μl 体积", "μL Volume": "μL 体积", "uL Volume": "uL 体积", "ul Volume": "ul 体积", "min Time": "min 时间", "s Time": "s 时间", "sec Time": "sec 时间", "h Time": "h 时间", "hr Time": "hr 时间", "No collected fraction on this axis.": "此坐标轴上没有分管收集记录。", "Start at First Fraction": "从首管开始", "Set retention to zero at selected injection.": "将选中的进样位置设为横轴零点。", "Zero at Injection": "进样处归零", "Auto Fit": "自动适配", "Y-Axis": "Y 轴", "X-Axis": "X 轴", "Default": "默认", "Fit to Chart": "适应图表", "Set unit on X-axis.": "设置 X 轴单位。", "Set unit on left Y-axis.": "设置左 Y 轴单位。", "Lower limit of the X-axis.": "X 轴下限。", "Upper limit of the X-axis.": "X 轴上限。", "Lower limit of the left Y-axis.": "左 Y 轴下限。", "Upper limit of the left Y-axis.": "左 Y 轴上限。", "Show the full horizontal range.": "显示完整的横轴范围。", "Reset the left scale.": "恢复左轴默认范围。", "Fit left Y-axis to tallest curve within result.": "按此结果的最高曲线调整左 Y 轴范围。", "Assign a signal to the right scale.": "选择使用右轴的信号。", "Restore the previous right Y-axis range.": "恢复右 Y 轴之前的范围。", "Restore the previous left Y-axis range.": "恢复左 Y 轴之前的范围。", "Fit the right Y-axis to visible curves in the current X range.": "根据当前 X 范围内的可见曲线调整右 Y 轴。", "Fit the left Y-axis to visible curves in the current X range.": "根据当前 X 范围内的可见曲线调整左 Y 轴。", "Peak Table": "峰表", "Peak": "峰", "Retention": "保留值", "Retention factor": "保留因子", "Area": "面积", "Area %": "面积占比 %", "Total area %": "总面积占比 %", "Resolution": "分离度", "Asymmetry 10%": "不对称因子 (10%)", "Asymmetry 10% left": "左半峰宽 (10%)", "Asymmetry 10% right": "右半峰宽 (10%)", "Ext coeff.": "消光系数", "Fraction(s)": "管号", "Peak volume at half height": "半峰高处体积", "Amount": "质量", "Concentration": "浓度", "Conductivity": "电导率", "Conductivity at peak start": "峰起点电导率", "Conductivity at peak max": "峰顶电导率", "Conductivity at peak end": "峰终点电导率", "Retention at peak start": "峰起点保留值", "Retention at peak end": "峰终点保留值", "Height": "峰高", "HETP": "理论塔板高度", "Plates/meter": "每米塔板数", "Sigma": "标准差 σ", "Kav": "分配系数 Kav", "Reduced plate height (h)": "折合塔板高度 (h)", "Width": "峰宽", "Width at half height": "半峰宽", "UV path for Amount and Concentration (mm)": "用于计算质量和浓度的 UV 光程 (mm)", "Default Ext coeff.": "默认消光系数", "Default mass extinction coefficient (mL/mg/cm). Individual peak entries take precedence.": "默认质量消光系数 (mL/mg/cm)。单个峰的设置优先。", "Solid": "实线", "RoundDot": "圆点线", "SquareDot": "方点线", "Dash": "虚线", "DashDot": "点划线", "LongDash": "长虚线", "LongDashDotDot": "长划双点线", "Black": "黑色", "Midnight": "午夜蓝", "Petrol": "深青蓝", "Pine": "松针绿", "Moss": "苔绿", "Chestnut": "栗棕", "Burgundy": "酒红", "Plum": "梅紫", "Graphite": "石墨灰", "Azure": "蔚蓝", "Ocean": "海蓝", "Jade": "翡翠绿", "Olive": "橄榄绿", "Copper": "铜棕", "Rose": "玫瑰红", "Iris": "鸢尾紫", "Slate": "岩灰蓝", "Periwinkle": "长春花蓝", "Lagoon": "湖蓝", "Sage": "鼠尾草绿", "Lichen": "地衣绿", "Ochre": "赭黄", "Coral": "珊瑚红", "Custom color": "自定义颜色", "Hide": "隐藏", "Show": "显示", "Remove marker": "移除标记", "Data Points Table": "数据点表", "Delta X": "X 差值", "Y min": "Y 最小值", "Y max": "Y 最大值", "Y mean": "Y 均值", "Y(max-min)": "Y 极差", "Y unit": "Y 单位", "Copy": "复制", "Copy Row(s)": "复制选中行", "Copy Table": "复制表格", "Exclude": "排除", "Join": "合并", "Split": "拆分", "UV Path Length (mm)  0.01–200": "UV 光程 (mm)  0.01–200", "Ext coeff.  0.001–100": "消光系数  0.001–100", "Missing extinction coefficient.": "缺少消光系数。", "Result changed. UV path length was not updated.": "结果已更改，UV 光程未更新。", "The selected injection has no coordinate on the current axis.": "所选进样缺少当前轴坐标。", "The selected signal is unavailable on this axis.": "所选信号没有这个横轴。", "The native curve has too few equally spaced points or the sampling interval is too small.": "原生曲线等距点不足或采样间距过小。", "Both the default and fallback integration ranges contain fewer than 20 points.": "默认积分窗口和可回退区间均不足 20 点。", "This chromatogram contains no numeric curves to display.": "此色谱没有可显示的数值曲线。", "Use this signal for peak integration. Click again to hide the peaks.": "用此信号积分。再次点击隐藏峰。", "Choose how many peaks to keep, up to 100.": "选择保留的峰数，最多 100 个。", "Clear manual peak limits and recalculate with the default settings.": "清除手动设置的峰边界，按默认设置重新积分。", "Choose an aspect ratio and copy a high-resolution chart.": "选择宽高比并复制高清图。", "Copy the graph at its current size, including any visible tiles.": "按当前尺寸复制图表，包含所有可见的平铺图。", "Return to the view before you zoomed or panned.": "恢复缩放或平移前的视图。", "Click two positions to measure a range. Drag either marker to adjust it.": "点击两处测量区间，拖动任一标记即可调整。", "Remove the measurement markers.": "清除测量标记。", "Close the current result or comparison.": "关闭当前结果或比较。", "Toggle the method events recorded during the run.": "显示或隐藏运行期间记录的方法事件。", "Toggle the boundaries between run phases.": "显示或隐藏运行阶段分界线。", "Place the legend above or beside the plot, or hide it.": "将图例放在图表上方或右侧，也可隐藏。", "Include signal names in the legend.": "在图例中显示信号名称。", "Include result names in the legend.": "在图例中显示结果名称。", "Read the run details stored in this file.": "查看文件中的运行详情。", "Scale UV readings to a 10 mm optical path.": "将 UV 读数换算为 10 mm 光程下的数值。", "Adjust the thickness of the selected line.": "调整所选曲线的线宽。", "Choose a solid, dotted or dashed line.": "选择实线、点线或虚线。", "Pick a color for the selected curve.": "选择所选曲线的颜色。", "Restore the default curve colors and line styles.": "恢复曲线默认颜色和线型。", "Enter the optical path of the UV cell in millimeters.": "输入 UV 检测池的光程，单位为毫米。", "Use this path length for every editable UV signal in this result.": "对本结果所有可编辑的 UV 信号使用该光程。", "Choose which measurements appear in the peak table.": "选择峰表要显示的指标。", "Compare signals from two or more results.": "比较两个或更多结果的信号。", "Open the selected result for analysis.": "打开所选结果进行分析。", "Find results by name or date.": "按名称或日期查找结果。", "Plot the visible signals on shared axes.": "在同一坐标系中叠加可见信号。", "Give each visible result its own plot.": "为每个可见结果单独绘图。", "Copy the line style to curves with the same signal name.": "将线型应用到同名信号的曲线。", "Open result": "打开结果", "Calculating…": "正在计算…", "Ready": "就绪", "Close ×": "关闭 ×", "Batch Export": "批量导出", "Batch": "批量", "Export as": "导出方式", "Separate images": "分别导出", "Combined image": "合并为一张图", "Cancel": "取消", "Choose Folder…": "选择文件夹…", "Stop": "停止", "Stopping…": "正在停止…", "Export failed.": "导出失败。", "Choose the export folder in the desktop app.": "请在桌面版中选择导出文件夹。", "Figure Studio": "专业制图", "Figure Studio preview": "专业制图预览", "UV curve": "UV 曲线", "Result curve": "结果曲线", "Line (pt)": "线宽 (pt)", "Curve thickness (pt)": "曲线线宽 (pt)", "Fit the Y range to the selected UV curve": "按所选 UV 曲线调整 Y 轴范围", "Auto Y": "自动 Y 轴", "Use Axes": "沿用主图", "Use the current chart ranges": "使用主图当前的坐标范围", "Tick spacing": "刻度间距", "Use Step for the tick interval or Divisions for the number of equal intervals.": "Step 设置刻度间隔，Divisions 设置等分数", "Step": "间隔", "Divisions": "等分数", "X minimum": "X 轴最小值", "X maximum": "X 轴最大值", "X tick interval": "X 轴刻度间隔", "X divisions": "X 轴等分数", "Y minimum": "Y 轴最小值", "Y maximum": "Y 轴最大值", "Y tick interval": "Y 轴刻度间隔", "Y divisions": "Y 轴等分数", "Auto": "自动", "Labels": "标签", "Title (pt)": "标题 (pt)", "Ticks (pt)": "刻度 (pt)", "X title": "X 轴标题", "X title size (pt)": "X 轴标题字号 (pt)", "X tick label size (pt)": "X 轴刻度字号 (pt)", "Y title": "Y 轴标题", "Y title size (pt)": "Y 轴标题字号 (pt)", "Y tick label size (pt)": "Y 轴刻度字号 (pt)", "Image format": "图像格式", "SVG · Vector": "SVG · 矢量图", "Save": "保存", "Could not generate the PNG image.": "无法生成 PNG 图像。", "Could not read the PNG header.": "无法读取 PNG 图像头。", "UV line color": "UV 曲线颜色", "Result line color": "结果曲线颜色", "Min must be less than Max.": "最小值必须小于最大值。", "Enter 1 to 100 divisions.": "等分数请输入 1 至 100 的整数。", "Use a positive step with at most 100 intervals.": "刻度间隔必须大于零，最多允许 100 个间隔。", "Choose a line width from 0.25 to 10 pt.": "线宽范围为 0.25 至 10 pt。", "Choose a font size from 6 to 24 pt.": "字号范围为 6 至 24 pt。", "Choose a font size from 6 to 22 pt.": "字号范围为 6 至 22 pt。", "No curve in this range.": "此范围内没有曲线。", "No UV curve in this range.": "此范围内没有 UV 曲线。", "Number of equal intervals": "等分区间数", "Distance between major ticks": "主刻度之间的间隔", "Could not save the graph.": "无法保存图表。", "This image exceeds the browser's clipboard size limit.": "图像超出浏览器的复制尺寸范围。", "Could not generate the image.": "无法生成图像。", "There are no tiled charts to copy.": "没有可复制的平铺图。", "The tiled view changed. Copy it again.": "平铺视图已改变，请重新复制。", "Open a result first.": "请先打开结果。", "There is no result chart to copy.": "没有可复制的结果图。", "Only Window is available in tiled view.": "平铺视图只支持 Window。", "The chromatogram window is too small.": "色谱窗口过小。", "This browser cannot copy images to the clipboard.": "浏览器未提供图片剪贴板。", "File name": "文件名", "Save as type": "保存类型", "Normal Text File (*.txt)": "纯文本文件 (*.txt)", "Curves": "曲线", "Visible": "可见", "All": "全部", "Export range": "导出范围", "Entire curves": "完整曲线", "Current X-axis range": "当前 X 轴范围", "Integration window": "积分区间", "A curve has a non-finite coordinate or reading.": "曲线中有非有限坐标或读数。", "Curve text contains a null character and cannot be exported.": "曲线文字含空字符，不能写入曲线表。", "Enter a file name.": "请输入文件名。", "A selected curve has no X-axis unit.": "所选曲线缺少横轴单位。", "The X and Y arrays have different lengths.": "曲线的横轴和纵轴长度不一致。", "The current display origin is invalid.": "当前显示零点无效。", "Unknown export range.": "未知的导出区间。", "Select a valid export range.": "请选择有效的导出区间。", "The export range must contain data from at least one signal curve.": "导出范围至少需要一条有数据的信号曲线。", "The export exceeds the 96 MiB limit for reopening files. Reduce the range or select fewer curves.": "导出内容超过本地重开上限 96 MiB，请缩小范围或减少曲线。", "A chromatogram name, curve name or X-axis unit is missing.": "曲线缺少色谱名、曲线名或横轴单位。", "Check for missing or decreasing X values.": "横坐标缺失或逆序，请核对曲线。", "Open a result before exporting.": "请先打开一份结果。", "Column Parameters": "柱参数", "Bed Height": "柱床高度", "Liquid Volume (Vt)": "液相体积 (Vt)", "Void Volume (V0)": "空隙体积 (V0)", "Liquid Volume (V": "液相体积 (V", "Void Volume (V": "空隙体积 (V", "Enter the packed bed height.": "请输入填料床高度。", "Enter the measured volume for this column.": "请输入该柱的实测体积。", "Bed Height must be between 0.01 cm and 999 cm": "柱床高度范围为 0.01 至 999 cm", "Liquid Volume (Vt) must be between 0.01 ml and 9999999.99 ml": "液相体积 (Vt) 范围为 0.01 至 9999999.99 mL", "Void Volume (V0) must be between 0.01 ml and 9999999.99 ml": "空隙体积 (V0) 范围为 0.01 至 9999999.99 mL", "The column parameters do not match the separation technique.": "柱参数与分离技术不符。", "The peak table changed. Edit the column parameters again.": "峰表已改变，请重新编辑柱参数。", "The peak count changed during the column calculation.": "柱参数返回的峰数不一致。", "Set a valid path length for each UV curve first.": "请先为每条 UV 曲线设置有效的光程。", "This result has no UV signal that can be normalized.": "此结果没有可归一化的 UV 信号。", "Reopen the comparison view.": "请重新打开比较视图。", "The active result changed. Try again.": "结果已切换，请重新操作。", "The peak limits changed. Extinction coefficients can no longer be matched to individual peaks.": "峰界已经改变，消光系数无法与峰唯一对应。", "Filtration": "过滤", "Analysis": "分析", "Any vs Any": "任意曲线对比", "Capacity Plots": "载量图", "Process Optimization": "工艺优化", "Diafiltration Time Optimization": "透析过滤时间优化", "Chromatography": "层析", "Filtration Analysis": "过滤分析", "Export Table Data": "导出表格数据", "Rename Result Curve": "重命名结果曲线", "Formula Curves": "公式曲线", "Formula Curve 1": "公式曲线 1", "Formula Curve 2": "公式曲线 2", "Formula Curve 3": "公式曲线 3", "Set Unit/Define External Signal": "设置单位和外部信号", "Filter Area": "过滤面积", "Average Calculation Window (Avg)": "平均计算窗口", "Temperature Settings": "温度设置", "Temperature Correction": "温度校正", "Temperature Correction Table": "温度校正表", "Temperature Correction Table ▾": "温度校正表 ▾", "Select Analysis Window": "选择分析区间", "Analysis Window": "分析区间", "Grouping": "分组", "Data Overlay": "数据叠加", "Return to Plot View.": "返回图表视图。", "Expand Result View.": "展开结果视图。", "Choose different formula curves.": "请选择不同的公式曲线。", "Add": "添加", "Corr.": "校正", "No chart": "没有图表", "Capacity": "载量", "Value Table": "数值表", "Correction\nFactor": "校正\n系数", "Filter Area\n(m2)": "过滤面积\n(m2)", "External": "外部", "vs Capacity": "对载量", "Capacity Plots requires a PermVol or Perm_VT curve shared by all results.": "Capacity Plots 需要所有结果共有的 PermVol 或 Perm_VT 曲线。", "NWF requires at least three curves shared by all results.": "NWF 需要至少三条共有曲线。", "Filtration Analysis requires a Flux curve in every result.": "Filtration Analysis 需要每个结果都有 Flux 曲线。", "At least two signal curves must be shared by all results.": "至少需要两条各结果共有的信号曲线。", "With Filter Area set to zero, version 7.8 keeps the original X values.": "Filter Area 为 0 时，7.8 保留原横坐标值。", "The combined table uses a separate zero area and keeps the original X values.": "合并值表使用独立的零面积设置，横坐标保留原值。", "NWF requires three equally spaced curves and valid time markers.": "NWF 需要等时间间隔的三条曲线和有效的时间标记。", "The time axis is missing.": "缺少时间轴。", "Could not restore the filtration analysis settings.": "无法恢复过滤分析设置。", "Block Start": "程序段开始", "Alarms, Warnings and Errors": "报警、警告和错误", "Manual": "手动", "Method": "方法", "Set Mark": "设置标记", "System": "系统", "Synthesis data": "合成数据", "Issued": "已发出", "Processing": "处理中", "Completed": "已完成", "Failed": "失败", "Ignored": "已忽略", "Cancelled": "已取消", "Variable List": "变量列表", "Scouting": "条件筛选", "Text Instructions": "文本指令", "Notes": "备注", "Columns": "层析柱", "Evaluation Procedures": "分析流程", "Method Information": "方法信息", "Result Information": "结果信息", "Start Protocol": "启动设置", "System Information": "系统信息", "Calibration": "校准", "Run Log": "运行日志", "Evaluation Log": "分析日志", "Questions": "问题列表", "Variable": "变量", "Value": "数值", "Type": "类型", "Log Entry": "日志条目", "Date": "日期", "Description": "说明", "User name": "用户名", "Full name": "姓名", "Job title": "职务", "Phase": "阶段", "Block": "程序段", "BlockPos": "程序段位置", "BreakPointValue": "断点值", "Instruction": "指令", "Parameters": "参数", "Display name": "显示名称", "Evaluation procedure": "分析步骤", "Selected": "已选", "Group": "组", "Name": "名称", "Serial number": "序列号", "Operator": "操作员", "Reference values": "参考值", "Constants": "常数", "Question": "问题", "Answer type": "回答类型", "Answer": "回答", "Mandatory": "必填", "Requires signature": "需要签名", "Start": "开始", "Run": "运行", "Evaluation": "评估", "Batch ID": "批次号", "Created by": "创建者", "Created": "创建时间", "Last modified by": "最后修改者", "Last modified": "最后修改时间", "Instrument configuration": "仪器配置", "Method Notes": "方法备注", "Start Notes": "启动备注", "Run Notes": "运行备注", "Evaluation Notes": "评估备注", "Hardware": "硬件", "Medium": "填料", "Bed height": "床高", "Result": "结果项", "Included": "已包含", "Properties": "属性", "Signatures": "签名", "Included entry types": "包含的记录类型", "Unclassified": "未分类", "Included feedback types": "包含的反馈类型", "Base": "横轴基准", "Adjust retention zero to injection number": "以指定进样为保留零点", "Injection number": "进样序号", "Find": "查找", "Find…": "查找…", "Save text · Local": "另存文本", "OK": "确定", "This chromatogram contains multiple run logs. The first is used.": "同图有多条运行日志，当前采用首条。", "The first log time or chromatogram creation time is missing. Entries are shown in manifest order.": "缺少首条日志时间或色谱创建时间，按清单顺序列出。", "Entries without an event type or feedback flag remain unclassified.": "缺少事件类型或反馈标记的记录保留在 Unclassified。", "This run log combines multiple chromatograms in the current result.": "运行日志合并当前结果的多张色谱。", "Only variable values saved in the current result are listed.": "仅列出当前结果中保存的变量值。", "Only variable and parameter values available in the method are listed.": "仅列出方法中可核对的变量和参数值。", "From the original method. Blank cells indicate that no displayable value was saved.": "来自原方法。空白表示未保存可显示的值。", "Only available properties of the first column type are shown.": "只显示可核对的首根柱类型属性。", "Signatures in the file are listed without verification.": "仅列出文件中的签名记录，未验证签名。", "Only archived instructions and visible parameters are shown.": "仅显示归档时的指令和可见参数。", "This result has no saved run records available.": "此结果未包含可用的原存运行记录。", "Read-only · Only records available in the file are shown": "只读 · 仅显示文件中可恢复的记录", "Select the records to copy first.": "请先选中要复制的记录。", "There is no text to copy.": "当前没有文本。", "Clipboard unavailable. Save the text locally instead.": "剪贴板不可用，可另存本地文本。", "All filtered rows copied.": "已复制全部筛选行。", "Copied.": "已复制。", "Copy failed. You can save the text locally.": "复制失败，可另存本地文本。", "No matches found.": "没有匹配项。", "Folders": "文件夹", "Created By": "创建者", "System Used": "使用系统", "Open files": "打开文件", "Examples": "示例", "Folder": "文件夹", "Files": "文件", "Import": "导入", "View only": "仅查看", "Library": "资料库", "Library folder": "资料库位置", "Open Workspace": "打开工作区", "Open": "打开", "Filter": "筛选", "Arrange": "整理", "Change folder…": "更改位置…", "Choose an empty folder to copy your library. The original stays in place. Select an existing library to open it.": "选择空文件夹可复制资料库，旧库保留。选择已有资料库可直接切换。", "Waiting for folder…": "正在选择文件夹…", "Undated": "未标日期", "Current Result": "当前结果", "Don't save": "不保存", "Save changes?": "是否保存？", "Loading…": "正在加载…", "No UV curve": "无 UV 曲线", "Preview unavailable": "无法预览", "Toggle language": "切换语言", "Import results": "导入结果", "Choose a group": "选择分组", "Import failed": "导入失败", "The group lasts for this session.": "分组仅在本次查看时保留。", "Keep the original files. The library stores analysis data only.": "资料库仅存分析数据，请自行保留原件。", "Enter a group name.": "请填写一个分组名称。", "Use a month from 01 to 12.": "月份应为 01 到 12。", "For example, 202612 or a project name": "例如 202612 或 项目名称", "No supported UNICORN ZIP, RES or CSV files found.": "未找到可打开的 UNICORN 结果 ZIP、RES 或 CSV 文件。", "Open .uwork files individually.": "请单独打开一个 .uwork 文件。", "Open a UNICORN ZIP (recommended), RES, CSV or .uwork": "打开 UNICORN 结果 ZIP（推荐）、RES、CSV 或 .uwork", "Library unavailable. Select a library folder.": "资料库不可用，请重新选择文件夹。", "Invalid or damaged library.": "资料库无效或已损坏。", "Library busy. Please retry.": "资料库正忙，请重试。", "Cannot access the library. Check permissions and free space.": "无法访问资料库，请检查权限和可用空间。", "Cannot read library settings.": "无法读取资料库设置。", "Choose a local library folder.": "请选择本地资料库文件夹。", "Invalid library entry.": "无效的资料库条目。", "Library item not found.": "无法找到该条目。", "Unsupported language.": "不支持此语言。", "File must be between 1 byte and 96 MiB.": "文件大小须介于 1 字节和 96 MiB 之间。", "Library copy failed verification.": "资料库副本校验失败。", "Collapse": "折叠", "Expand": "展开", "Reading results…": "正在读取结果…", "Views": "视图", "View": "视图", "Overlay": "叠加", "Tile": "平铺", "Apply to All": "全部应用", "Save as…": "正在另存工程…", "Saving cancelled.": "已取消保存。", "Workspace saved.": "本地工程已保存。", "No peak table available.": "暂无峰表", "Select a peak to edit.": "请先在峰表中选中要编辑的峰。", "Select one peak to split.": "分割时请只选一个峰。", "Select a valid peak range.": "请选取有宽度的峰区间。", "No injection coordinates.": "没有进样坐标。", "Enter a valid number.": "请输入有效数值。", "The file has no native peak table.": "该文件没有可回放的原生峰表。", "No UV curve in this chromatogram.": "当前色谱没有 UV 曲线。", "Select the two adjacent peaks with Ctrl to merge.": "按住 Ctrl 选中相邻两峰再合并。", "Cannot open this workspace version.": "无法读取该工程版本", "No original file in this workspace.": "该工程缺少原始文件。", "Select a file.": "请先选择文件。", "Cannot restore the comparison or filtration workspace.": "无法恢复比较或过滤工作区。", "Local session closed. Reopen the application.": "本地会话已关闭，请重新打开程序。", "Result unavailable. Reopen it.": "此结果不在当前会话中，请重新打开。", "Choose curves with matching units.": "请选取单位一致的曲线。", "Local Files": "本地文件", "Import a UNICORN ZIP (recommended), RES or CSV. Original files stay in place.": "导入 UNICORN 结果 ZIP（推荐）、RES 或 CSV。原件会保留。", "Open without copying to the library.": "仅查看，不复制到资料库。", "Close results": "关闭结果", "Excel workbooks are unsupported. Choose a CSV or RES file.": "不支持 Excel 工作簿，请选 CSV 或 RES 文件。", "Batch Import": "批量导入", "Choose the folder containing your CSV or RES files.": "选择存放 CSV 或 RES 数据的文件夹"};
 Object.assign(words,{'Favorites':'收藏','Recycle Bin':'回收站','ZIP preferred':'推荐使用 ZIP','ZIP (recommended), RES, CSV':'ZIP（推荐）、RES、CSV',
   'Select a UNICORN ZIP, RES or CSV.':'请选择 UNICORN 结果 ZIP、RES 或 CSV。'});
 Object.assign(words,{'Align Baselines':'基线对齐','Baseline options':'基线对齐选项','Auto':'自动','Start Point':'起始点','Custom Range…':'自选区间…',
   'From':'起点','To':'终点','Apply':'应用','No stable start found. Select a baseline range.':'起始段不稳定，请手选基线区间。',
   'No common samples. Select a baseline range.':'请手选共同基线区间。','Choose an X range containing samples from every curve.':'请选择每条曲线都有采样点的区间。'});
 Object.assign(words,{'Show title':'显示标题','Legend size (pt)':'图例字号 (pt)','Zoom in':'放大','Zoom out':'缩小','Canvas zoom':'画布缩放','Reset View':'重置视图','Fit all visible content':'显示完整图表和标注',
   'PNG is too large. Move the labels closer or save as SVG.':'图像过大，请将标注移近图表或保存为 SVG。','Show legend':'显示图例','Peak labels':'峰尖标注','Label Peak':'框选峰尖','Size (pt)':'字号 (pt)','Leader line':'连线','Remove label':'删除标注','Peak label size (pt)':'标注字号 (pt)','Peak label color':'标注颜色',
   'Drag a box around a peak to label its X value':'框选峰尖，标注横坐标','No peak tip in this box.':'框内没有峰尖，请重新框选。'});
 Object.assign(words,{'Custom…':'自定义…','Custom ratio':'自定义比例','Width / Height':'宽 / 高','Baseline':'基线','Ratio width':'比例宽度','Ratio height':'比例高度',
   'Choose a ratio from 1:4 to 4:1.':'比例应在 1:4 到 4:1 之间。','Aspect ratio':'宽高比','Format':'格式',
   'All curves':'所有曲线','UV only':'仅 UV','Other signals':'其他信号','Fractions & events':'分管及事件',
   'X range':'X 轴范围','Enter a valid X range.':'请填写有效的 X 轴范围。','Select at least one signal.':'请至少选择一种信号。',
   'Choose a folder with UNICORN ZIP, RES or CSV files.':'选择存放 UNICORN 结果 ZIP、RES 或 CSV 的文件夹。',
   'Choose a UNICORN ZIP (recommended), RES or CSV file. Excel workbooks are export only.':'请选择 UNICORN 结果 ZIP（推荐）、RES 或 CSV。Excel 工作簿仅支持导出。',
   'Could not export this table.':'无法导出表格。','Excel limit exceeded. Use CSV or select a smaller range.':'超出 Excel 限制，请改用 CSV 或缩小范围。'});
 Object.assign(words,{'Rename':'重命名','Result name':'结果名称','Saved':'已保存','Saved. Unsaved changes remain.':'已保存，仍有未保存的更改。',
   'Could not restore saved settings. Opened the original view.':'无法恢复已存设置，已打开初始视图。','Could not restore the saved comparison.':'无法恢复已存的比较视图。',
   'Invalid figure settings.':'图表设置无效。','Enter a valid result name.':'请输入有效的结果名称。'});
 Object.assign(words,{'Imported. Keep the original files.':'已导入，请自行保留原件。'});
 Object.assign(words,{'Curve Style':'曲线样式','Additional Y-axes':'其他 Y 轴','Curve Selection and axes':'曲线选择与坐标轴','Curve Selection and Results':'曲线选择与结果','Injection number':'进样编号'});
 Object.assign(words,{'Legend':'图例','Pan':'平移','Drag to pan the chart':'拖动画面','Reset view':'重置视图',
   'Reset integration and detect peaks again':'重置积分并重新检峰',
   'Find Peak':'框选峰','Draw a box to integrate one peak':'框选区域，积分为一个整体峰','Peak limits overlap.':'与已有峰重叠。'});
 const english=new Map(Object.entries(words).map(([en,zh])=>[zh,en]));
 const originals=new WeakMap();
 const protectedAreas='script,style,canvas:not(#figPreview78),textarea,[translate=no],.resrow,#preview78 h3,.relative78,.channel,.compareSource78,.compareSignal78 span,.ed78row span,#figCurve78 option,#figLegendList78 input,#record78 pre,tbody td[contenteditable],#coords,.compareName78,#graph';
 const button=document.createElement('button');
 button.type='button';button.id='language78';button.className='factory';button.setAttribute('translate','no');
 button.innerHTML='<span lang="zh-CN">中文</span><i></i><span lang="en">EN</span>';
 button.setAttribute('aria-label','中文 / English');button.title='中文 / English';
 head.insertBefore(button,head.querySelector('.window'));
 let zh=false;
 function text(v){
   if(typeof v!=='string'||!v)return v;
   const key=v.trim();
   if(!key)return v;
   let label=zh?(Object.hasOwn(words,key)?words[key]:null):english.get(key);
   if(!label&&zh){
     label=key.replace(/^Peak Table(\s*[-–].*)$/,'峰表$1')
       .replace(/^Asymmetry ([\d.]+)%( left| right)?$/,(_,a,b)=>'不对称度 '+a+'%'+(b===' left'?' 左侧':b?' 右侧':''))
       .replace(/^Show the curve from the first collected fraction (.*)$/,'从第一个收集管开始显示 $1')
       .replace(/^(Min|Max) must be between (.+) and (.+)$/,(m,k,a,b)=>(k==='Min'?'最小值':'最大值')+'须在 '+a+' 到 '+b+' 之间')
       .replace(/^([\d,]+) (visible|selected)\s*·\s*(\d+) PNGs?$/,(_,n,k,m)=>n+(k==='visible'?' 条可见曲线':' 项已选')+' · '+m+' 张 PNG')
       .replace(/^([\d,]+) curves? · ([\d,]+) rows? · /,'$1 条曲线 · $2 行 · ')
       .replace(/^([\d,]+) entries$/,'$1 条记录')
       .replace(/^(\d{4}-\d\d · )Undated$/,'$1未标日期')
       .replace(/^(Color|Weight) · (.+)$/,(_,n,r)=>(n==='Color'?'颜色':'线宽')+' · '+r)
       .replace(/^((?:Show|Hide)) (.+)$/, (m,k,r)=>k==='Show'?'显示 '+r:'隐藏 '+r)
       .replace(/^(.+?)(\s+#[a-fA-F0-9]{6})$/,(_,n,c)=>(Object.hasOwn(words,n)?words[n]:n)+c)
   }
   if(!label&&!zh)label=key.replace(/^(已停止，)?已保存 (\d+) \/ (\d+) 张 PNG(.*)$/,(_,c,n,m,end)=>(c?'Stopped. ':'')+'Saved '+n+' / '+m+' PNGs'+end)
     .replace(/^已请求另存 (\d+) 条曲线 · /,'Saving $1 curves · ')
     .replace(/^当前轴缺少 (\d+) 个坐标，未显示或导出。$/,'$1 coordinates missing on this axis were excluded.');
   if(!label||key===label)return v;
   return v.replace(key,()=>label)
 }
 function patch(node,key,current,write){
   if(!current||!current.trim()||current.length>600)return;
   const state=originals.get(node);
   const prev=state?.[key];
   const source=prev&&prev.value===current?prev.source:current;
   const target=text(source);
   if(current===target)return;
   const record=state||{};
   record[key]={source,value:target};originals.set(node,record);
   write(target)
 }
 const attributes=['title','aria-label','placeholder'];
 function decorate(el){
   if(el.closest(protectedAreas))return;
   if(!el.matches('[data-folder],[data-result]')){
     for(const a of attributes)if(el.hasAttribute(a))patch(el,a,el.getAttribute(a),v=>el.setAttribute(a,v))
   }
   if(el.matches('.folder78 button[data-folder]:not([title="/Results"]):not([title="/Favorites"]):not([title="/Trash"]):not([title="/Results/Examples"]):not([title="/Results/Undated"]):not([title="/Results/View only"])'))return;
   for(const node of el.childNodes){
     if(node.nodeType!==3)continue;
     const t=node.nodeValue;
     if(!t||/^[\s\d,.+%()×–−\-:#/]+$/.test(t))continue;
     patch(node,'text',t,v=>{
       if(el.tagName==='OPTION'&&!el.hasAttribute('value'))el.value=el.value;
       node.nodeValue=v
     })
   }
 }
 function walk(el){
   if(!el||el.nodeType!==1||el.closest(protectedAreas))return;
   decorate(el);
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_ELEMENT,{acceptNode:n=>n.matches(protectedAreas)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
   while(walker.nextNode())decorate(walker.currentNode)
 }
 const observer=new MutationObserver(events=>{
   const roots=new Set(),parents=new Set();
   for(const e of events){
     if(e.type==='characterData'){if(e.target.parentElement)parents.add(e.target.parentElement);continue}
     if(e.type==='attributes'){parents.add(e.target);continue}
     for(const n of e.addedNodes){
       if(n.nodeType===1)roots.add(n);
       else if(n.nodeType===3)parents.add(e.target)
     }
   }
   for(const r of roots)if(r.isConnected&&!roots.has(r.parentElement))walk(r);
   for(const p of parents)if(p.isConnected&&!roots.has(p))decorate(p)
 });
 function apply(code){
   observer.disconnect();
   zh=code==='zh';document.documentElement.lang=zh?'zh-CN':'en';
   button.classList.toggle('zh',zh);
   host?.postMessage('language78:'+code);
   if(browsing&&list.querySelector('.star78'))resultsList();
   walk(body);
   observer.observe(body,{subtree:true,childList:true,characterData:true,attributeFilter:attributes});
 }
 button.onclick=async()=>{
   if(button.disabled)return;
   button.disabled=true;
   try{const language=zh?'en':'zh';await request('language78',{language});apply(language)}
   catch(e){showError(e)}finally{button.disabled=false}
 };
 return {apply,text,get zh(){return zh}}
})();

'use strict';
const Import78=(()=>{
 const demo={id:'sample78',name:'Synthetic Peaks.csv',folder:'Examples',relative:'Examples/Synthetic Peaks.csv',example:true};
 const entries=[demo];
 async function localFile(item){
   if(item!==demo||demo.file)return item.file;
   const response=await fetch('sample78');
   if(!response.ok)throw Error('无法打开演示数据。');
   return demo.file=new File([await response.blob()],demo.name,{type:'text/csv'})
 }
 let loading=false,next=0,viewOnly=false,location='',fault='';
 const saved=row=>({...row,libraryId:row.id});
 function update(state){
   location=state.location||'';
   fault=state.error||'';
   viewOnly=!!state.viewOnly;
   const temp=entries.filter(e=>!e.libraryId);
   entries.length=0;
   for(const row of state.items){
     const [favorite78,trash78]=state.flags78?.[row.id]||[false,false];
     entries.push(saved({...row,favorite78,trash78}))
   }
   entries.push(...temp)
 }
 const ref=item=>({id:item.libraryId,name:item.name});
 async function read(item){
   if(item.libraryId)return request('libraryOpen78',ref(item));
   const d=await request('open',await localFile(item),item.name);
   if(item===demo)d.example78=true;
   return d
 }
 function preview(item,signal){
   if(item===demo)return {"status":"ok","bounds":[0.0,24.0,0.0,132.0],"columns":[[0,0,0],[1,0,0],[2,0,0],[3,0,0],[4,0,0],[5,0,0],[6,0,0],[7,0,0],[8,0,0],[9,0,0],[10,0,0],[11,0,0],[12,0,0],[13,0,0],[14,0,0],[15,0,0],[16,0,0],[17,0,0],[18,0,0],[19,0,0],[20,0,0],[21,0,0],[22,0,0],[23,0,0],[24,0,0],[25,0,0],[26,0,0],[27,0,0],[28,0,0],[29,0,0],[30,0,0],[31,0,0],[32,0,0],[33,0,0],[34,0,0],[35,0,0],[36,0,0],[37,0,0],[38,0,0],[39,0,0],[40,0,0],[41,0,0],[42,0,0],[43,0,0],[44,0,0],[45,0,0],[46,0,0],[47,0,0],[48,0,0],[49,0,0],[50,0,0],[51,0,0],[52,0,0],[53,0,0],[54,0,0],[55,0,0],[56,0,0],[57,0,0],[58,0,0],[59,0,0],[60,0,0],[61,0,0],[62,0,0],[63,0,0],[64,0,0],[65,0,0],[66,0,0],[67,0,0],[68,0,0],[69,0,0],[70,0,0],[71,0,0],[72,0,0],[73,0,0],[74,0,0],[75,0,0],[76,0,0],[77,0,0],[78,0,0],[79,0,0],[80,0,0],[81,0,0],[82,0,0],[83,0,0],[84,0,0],[85,0,0],[86,0,0],[87,0,0],[88,0,0],[89,0,0],[90,0,0],[91,0,0],[92,0,0],[93,0,0],[94,0,0],[95,0,0],[96,0,0],[97,0,0],[98,0,0],[99,0,0],[100,0,0],[101,0,0],[102,0,0],[103,0,0],[104,0,0],[105,0,0],[106,0,0],[107,0,0],[108,0,0],[109,0,0],[110,0,0],[111,0,0],[112,0,0],[113,0,0],[114,0,0],[115,0,0],[116,0,0],[117,0,0],[118,0,0],[119,0,0],[120,0,0],[121,0,0],[122,0,0],[123,0,0],[124,0,0],[125,0,0],[126,0,0],[127,0,0],[128,0,0],[129,0,0],[130,0,0],[131,0,0],[132,0,0],[133,0,0],[134,0,0],[135,0,0],[136,1,1],[137,1,1],[138,1,1],[139,1,2],[140,2,3],[141,3,4],[142,4,5],[143,5,6],[144,7,9],[145,9,11],[146,12,14],[147,15,18],[148,19,24],[149,25,29],[150,30,36],[151,37,44],[152,45,54],[153,56,64],[154,66,76],[155,78,88],[156,90,104],[157,107,119],[158,121,134],[159,136,149],[160,152,167],[161,170,182],[162,185,197],[163,199,210],[164,212,224],[165,226,234],[166,235,242],[167,243,248],[168,249,253],[169,253,255],[170,255,255],[171,255,253],[172,253,249],[173,248,244],[174,243,238],[175,237,230],[176,229,221],[177,219,211],[178,210,202],[179,200,191],[180,189,179],[181,177,168],[182,166,157],[183,155,145],[184,144,132],[185,131,122],[186,120,111],[187,109,101],[188,99,90],[189,88,80],[190,79,72],[191,70,64],[192,63,55],[193,54,48],[194,47,42],[195,41,37],[196,36,31],[197,30,26],[198,26,23],[199,22,19],[200,19,16],[201,15,13],[202,13,11],[203,11,9],[204,9,7],[205,7,6],[206,6,5],[207,5,4],[208,4,3],[209,3,3],[210,2,2],[211,2,2],[212,2,1],[213,1,1],[214,1,1],[215,1,1],[216,1,1],[217,1,1],[218,2,2],[219,2,2],[220,2,3],[221,3,3],[222,4,4],[223,4,5],[224,5,7],[225,7,8],[226,8,10],[227,10,12],[228,12,15],[229,15,18],[230,18,21],[231,22,25],[232,26,30],[233,31,35],[234,35,40],[235,41,45],[236,46,52],[237,53,59],[238,60,65],[239,67,72],[240,73,80],[241,82,87],[242,89,94],[243,96,101],[244,102,108],[245,109,114],[246,115,119],[247,120,124],[248,125,128],[249,129,131],[250,132,133],[251,134,135],[252,135,135],[253,135,135],[254,135,134],[255,134,133],[256,132,130],[257,130,127],[258,127,124],[259,124,121],[260,120,116],[261,116,112],[262,111,108],[263,107,103],[264,102,97],[265,97,92],[266,92,87],[267,87,82],[268,81,76],[269,76,71],[270,71,66],[271,66,62],[272,61,56],[273,55,52],[274,51,47],[275,47,43],[276,42,38],[277,38,35],[278,34,31],[279,31,28],[280,28,25],[281,24,22],[282,21,19],[283,19,17],[284,17,15],[285,14,13],[286,13,11],[287,11,10],[288,9,8],[289,8,7],[290,7,6],[291,6,5],[292,5,4],[293,4,4],[294,3,3],[295,3,3],[296,2,2],[297,2,2],[298,2,1],[299,1,1],[300,1,1],[301,1,1],[302,1,1],[303,1,0],[304,0,0],[305,0,0],[306,0,0],[307,0,0],[308,0,0],[309,0,0],[310,0,0],[311,0,0],[312,0,0],[313,0,0],[314,0,0],[315,0,0],[316,0,0],[317,0,0],[318,0,0],[319,0,0],[320,0,0],[321,0,0],[322,0,0],[323,0,0],[324,0,0],[325,0,0],[326,0,0],[327,0,0],[328,0,0],[329,0,0],[330,0,0],[331,0,0],[332,0,0],[333,0,0],[334,0,0],[335,0,0],[336,0,0],[337,0,0],[338,0,0],[339,0,0],[340,0,0],[341,0,0],[342,0,0],[343,0,0],[344,0,0],[345,0,0],[346,0,0],[347,0,0],[348,0,0],[349,0,0],[350,0,0],[351,0,0],[352,0,0],[353,0,0],[354,0,0],[355,0,0],[356,0,0],[357,0,0],[358,0,0],[359,0,0],[360,0,0],[361,0,0],[362,0,0],[363,0,0],[364,0,0],[365,0,0],[366,0,0],[367,0,0],[368,0,0],[369,0,0],[370,0,0],[371,0,0],[372,0,0],[373,0,0],[374,0,0],[375,0,0],[376,0,0],[377,0,0],[378,0,0],[379,0,0],[380,0,0],[381,0,0],[382,0,0],[383,0,0]],"xunit":"mL","yunit":"mAU"};
   return item.libraryId?request('libraryPreview78',ref(item),'',signal):request('preview78',item.file,item.name,signal)
 }
 async function raw(s){
   if(s.raw||!s.libraryId)return s.raw;
   const r=await fetch('libraryRead78',{method:'POST',body:JSON.stringify({id:s.libraryId})});
   if(!r.ok)throw Error((await r.json()).error);
   return new Uint8Array(await r.arrayBuffer())
 }
 const supported=/\.(csv|txt|tsv|res|result|zip)$/i;
 function show(selected){
   ResultBrowser78.start({items:entries,open:async item=>openFile(item.libraryId?item:await localFile(item),item===demo),
     close:CsvCatalog78.close,initial:selected?.id})
 }
 function folderFor(list,known){
   const folders=new Set(['Undated',...known]);
   for(const item of entries)if(!item.example)folders.add(item.month||item.folder||'Undated');
   const dialog=document.createElement('dialog');
   dialog.id='import78';
   dialog.innerHTML='<div class="importBar78">导入结果</div><div class="importForm78">'+
     '<label for="importGroup78">'+(Locale78.zh?'有 '+list.length+' 个文件未识别到日期，请选择或输入分组':'No date found for '+list.length+' file(s). Choose or enter a group.')+'</label>'+
     '<input autofocus id="importGroup78" maxlength="64" list="importOptions78" autocomplete="off" placeholder="例如 202612 或 项目名称">'+
     '<datalist id="importOptions78">'+[...folders].map(v=>'<option value="'+esc(v)+'"></option>').join('')+'</datalist>'+
     '<small>'+(viewOnly?'The group lasts for this session.':'Keep the original files. The library stores analysis data only.')+'</small></div>'+
     '<div class="importButtons78"><button id="importCancel78">取消</button><button id="importGo78">导入</button></div>';
   body.append(dialog);
   const field=dialog.querySelector('input');
   field.value=Locale78.zh?'未标日期':'Undated';
   return new Promise(resolve=>{
     let choice=null;
     dialog.addEventListener('close',()=>{dialog.remove();resolve(choice)},{once:true});
     dialog.querySelector('#importCancel78').onclick=()=>dialog.close();
     function accept(){
       const value=field.value.trim()||'Undated';
       field.setCustomValidity(/[\\/\x00-\x1f]/.test(value)||/^\.{1,2}$/.test(value)?'请填写一个分组名称。':
         /^\d{6}$/.test(value)&&!/^\d{4}(0[1-9]|1[012])$/.test(value)?'月份应为 01 到 12。':'');
       if(!field.reportValidity())return;
       choice=value==='未标日期'?'Undated':value;dialog.close()
     }
     field.oninput=()=>field.setCustomValidity('');
     dialog.querySelector('#importGo78').onclick=accept;
     dialog.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'&&e.target===field){e.preventDefault();accept()}};
     dialog.showModal();field.select()
   })
 }
 async function insert(input,fromFolder=false,temporary=false){
   if(!browsing||compareSource78||ResultBrowser78.pending||loading||busy)return;
   const files=input.filter(f=>supported.test(f.name));
   if(!files.length&&input.some(f=>/\.xlsx?$/i.test(f.name)))
     throw Error(Locale78.text('Choose a UNICORN ZIP (recommended), RES or CSV file. Excel workbooks are export only.'));
   if(!files.length)throw Error('未找到可打开的 UNICORN 结果 ZIP、RES 或 CSV 文件。');
   loading=true;
   try{
     const names=files.map(f=>f.webkitRelativePath||f.name);
     const dates=await request('dates78',{names});
     if(!browsing||compareSource78)return;
     const add=files.map((file,i)=>({id:++next,file,name:file.name,relative:names[i],month:dates[i][0],day:dates[i][1]}));
     const knownNames=new Set(entries.filter(v=>v.libraryId).map(v=>v.name.toLowerCase()));
     const knownRows=new Map();
     if(!temporary&&!viewOnly&&!fault){
       for(const item of add){
         if(item.month||!knownNames.has(item.name.toLowerCase()))continue;
         const response=await fetch('libraryMatch78',{method:'POST',headers:{'X-File':encodeURIComponent(JSON.stringify({name:item.name}))},body:item.file});
         if(!response.ok)continue;
         const match=await response.json();
         if(match.id)knownRows.set(item.id,match)
       }
     }
     const unknown=add.filter(item=>!item.month&&!knownRows.has(item.id));
     if(unknown.length&&!temporary){
       const known=add.map(x=>x.month).filter(Boolean);
       if(fromFolder)for(const row of unknown)known.push(row.relative.split('/')[0]);
       const value=await folderFor(unknown,known);
       if(value==null)return;
       for(const row of unknown){
         if(/^\d{6}$/.test(value))row.month=value;
         else row.folder=value
       }
     }
     if(!browsing||compareSource78)return;
     if(temporary||viewOnly){
       for(const item of add){item.session=true;if(!item.month&&!item.folder)item.folder='View only'}
       entries.push(...add);show(add[0]);
       if(temporary&&add.length===1)await openSelected(false);
       return
     }
     if(fault)throw Error(fault);
     let first=null,existing=null,count=0,skipped=0,collisions=0;
     const errors=[];
     const meter=document.createElement('div');
     meter.className='importProgress78';
     const timer=setTimeout(()=>body.append(meter),180);
     try{
       for(const {file,id,...meta} of add){
         meter.textContent=(Locale78.zh?'导入中 ':'Importing ')+(++count)+' / '+add.length;
         try{
           let data=knownRows.get(id);
           if(!data){
             const r=await fetch('libraryPut78',{method:'POST',headers:{'X-File':encodeURIComponent(JSON.stringify(meta)),'X-Prime':first?'no':'yes'},body:file});
             data=await r.json();
             if(!r.ok)throw Error(data.error)
           }
           let row=entries.find(v=>v.id===data.id);
           if(!row){row=saved(data);entries.push(row)}
           if(data.duplicate78){
             skipped++;existing??=row;continue
           }
           const name=file.name.toLowerCase();
           if(knownNames.has(name))collisions++;
           knownNames.add(name);
           first??=row
         }catch(e){errors.push(file.name+' · '+Locale78.text(e.message))}
       }
     }finally{clearTimeout(timer);meter.remove()}
     if((first||existing)&&browsing)show(first||existing);
     const zh=Locale78.zh,notes=[],added=count-skipped-errors.length;
     if(skipped){
       if(added)notes.push(zh?'已导入 '+added+' 个。':'Imported '+added+'.');
       notes.push(add.length===1&&existing?.trash78?(zh?'文件在回收站中，可右键还原。':'Already in the Recycle Bin. Right-click to restore.'):
         add.length===1?(zh?'文件已导入，已跳过。':'Already imported. File skipped.'):
         zh?'已跳过 '+skipped+' 个重复文件。':'Skipped '+skipped+' duplicate'+(skipped===1?'.':'s.'))
     }
     if(collisions)notes.push(zh?'同名文件内容不同，已分别保留。':'Different files with the same name were kept separately.');
     if(added)notes.push(notes.length?(zh?'请自行保留原件。':'Keep the original files.'):Locale78.text('Imported. Keep the original files.'));
     if(errors.length)modal(Locale78.text('Import failed'),'<p style="white-space:pre-wrap">'+esc(notes.concat(errors.slice(0,6)).join('\n'))+'</p>'+btn('dismiss','OK'));
     else if(notes.length)viewNotice78(notes.join(zh?'':' '),false,skipped||collisions?4500:2400)
   }finally{loading=false}
 }
 const folder=document.createElement('input');
 folder.type='file';folder.hidden=true;folder.id='importFolder78';folder.multiple=true;
 folder.setAttribute('webkitdirectory','');body.append(folder);
 folder.onchange=()=>{const files=[...folder.files];folder.value='';if(files.length)insert(files,true).catch(showError)};
 const original=loadFiles;
 loadFiles=async files=>{
   if(!files.length)return;
   if(!browsing||compareSource78)return original(files);
   if(files.some(f=>/\.uwork$/i.test(f.name))){
     if(files.length!==1)return showError(Error('请单独打开一个 .uwork 文件。'));
     return original(files)
   }
   try{await insert(files)}catch(e){showError(e)}
 };
 const viewer=document.createElement('input');
 viewer.type='file';viewer.multiple=true;viewer.id='viewFile78';viewer.hidden=true;
 viewer.accept=$('#file').accept;body.append(viewer);
 viewer.onchange=()=>{
   const files=[...viewer.files];viewer.value='';
   if(!files.length)return;
   if(files.some(f=>/\.uwork$/i.test(f.name)))return loadFiles(files);
   insert(files,false,true).catch(showError)
 };
 async function settings(){
   if(loading||!browsing||viewOnly||compareSource78||busy||$('#dialog').open)return;
   const d=$('#dialog');
   modal('Library','<div class="librarySettings78"><label>Library folder</label><p translate="no" class="libraryPath78">'+esc(location)+'</p>'+
     '<small>Choose an empty folder to copy your library. The original stays in place. Select an existing library to open it.</small>'+
     '<p class="libraryStatus78" role="status">'+esc(fault)+'</p><div><button id="libraryChange78">Change folder…</button>'+
     '<button data-do="dismiss">Close</button></div></div>');
   const note=d.querySelector('.libraryStatus78'),choose=d.querySelector('#libraryChange78');
   choose.onclick=async()=>{
     if(!host||loading)return;
     choose.disabled=loading=true;
     note.textContent=Locale78.text('Waiting for folder…');
     try{
       for(const s of docs)if(s.libraryId&&!s.raw)s.raw=await raw(s);
       host.postMessage('library78:choose')
     }catch(e){choose.disabled=loading=false;note.textContent=Locale78.text(e.message)}
   }
 }
 host?.addEventListener('message',async e=>{
   if(typeof e.data!=='string'||!e.data.startsWith('library78:'))return;
   const reply=e.data.slice('library78:'.length);
   const node=$('#dialog .libraryStatus78');
   try{
     if(reply==='cancel'){if(node)node.textContent='';return}
     if(reply==='failed')throw Error('Cannot access the library. Check permissions and free space.');
     const result=JSON.parse(reply);
     if(result.error)throw Error(result.error);
     update(await request('libraryInfo78'));
     if(fault)throw Error(fault);
     if(browsing)show();
     if(node)$('#dialog').close()
   }catch(e){if(node)node.textContent=Locale78.text(e.message);else showError(e)}
   finally{loading=false;const b=$('#libraryChange78');if(b)b.disabled=false}
 });
 async function start(){
   try{
     const info=await request('libraryInfo78');
     update(info);
     Locale78.apply(info.language);
     show(demo);
     if(fault)showError(Error(fault))
   }catch(e){
     viewOnly=true;Locale78.apply('en');show(demo);showError(e)
   }
 }
 function rename(id,alias78){
   const item=entries.find(e=>e.id===id||e.libraryId===id);
   if(item)item.alias78=alias78
 }
 async function editResults(payload,folder){
   const result=await request('libraryEdit78',payload);
   const {action}=payload;
   if(action==='copy'||action==='move'){
     const state=await request('libraryInfo78');
     if(state.error)throw Error(state.error);
     update(state)
   }else{
     const ids=new Set(result.ids);
     if(action==='purge'){
       CsvCatalog78.invalidate();
       const keep=entries.filter(r=>!ids.has(r.libraryId));
       entries.length=0;for(const r of keep)entries.push(r)
     }else for(const r of entries)if(ids.has(r.libraryId)){
       if(action==='rename')r.alias78=payload.name;
       else r.trash78=action==='trash'
     }
   }
   ResultBrowser78.reloadItems(entries,['trash','restore','purge'].includes(action)?[]:result.ids,folder)
 }
 return {editResults,get loading(){return loading},get location(){return location},show,start,settings,read,raw,preview,rename,view:()=>viewer.click(),folder:()=>folder.click(),get viewOnly(){return viewOnly}}
})();
const ResultMenu78=(()=>{
 const browser=ResultBrowser78;
 const text=(en,zh)=>Locale78.zh?zh:en;
 let clipboard=null,menu=null;
 const available=()=>browsing&&!compareSource78&&!busy&&!browser.pending&&!Workspace78.pending&&!Import78.loading&&!document.querySelector('dialog[open]');
 const close=()=>{menu?.remove();menu=null};
 const handlers={
   open:['Open','打开','Enter','M2 7V4h6l2 2h8v3M2 7v10h14l3-8H5l-3 8'],
   compare:['Compare','比较','Enter','M2 2v15h16M4 14c3 0 2-10 5-10s2 10 5 10h4M10 13c3 0 2-5 4-5s2 5 4 5'],
   rename:['Rename','重命名','F2','M4 12 14 2l4 4L8 16l-5 1zM12 4l4 4M11 17h7'],
   cut:['Cut','剪切','Ctrl+X','M8 14 16 2M4 2l8 12M8 15a3 3 0 1 0-6 0 3 3 0 1 0 6 0M18 15a3 3 0 1 0-6 0 3 3 0 1 0 6 0'],
   copy:['Copy','复制','Ctrl+C','M6 5h11v13H6zM3 14V2h10'],
   paste:['Paste','粘贴','Ctrl+V','M6 4H3v14h14V4h-3M7 2h6v4H7zM7 10h6M7 14h4'],
   export:['Export…','导出…','','M3 12v5h14v-5M10 13V2M5 7l5-5 5 5'],
   restore:['Restore','还原','','M3 9a7 7 0 1 1 2 6M3 4v5h5M10 6v4l3 2'],
   delete:['Delete','删除','','M3 5h14M8 5V2h4v3M5 5l1 13h8l1-13M8 9v5M12 9v5']
 };
 function commands(rows,dest){
   const stored=!!rows.length&&rows.every(r=>r.item?.libraryId&&!r.s)&&!Import78.viewOnly;
   if(browser.inTrash)return {restore:stored,delete:stored};
   const paste=!dest?.blocked&&!browser.inFavorites&&!!clipboard&&clipboard.library===Import78.location&&!Import78.viewOnly&&
     (!clipboard.cut||!!dest&&clipboard.paths.some(p=>p!==dest.key));
   return {open:rows.length===1,compare:rows.length>1,rename:stored&&rows.length===1,
     cut:stored&&rows.every(r=>!r.item.daily78),copy:stored,paste,export:!!rows.length,delete:stored}
 }
 async function edit(payload,folder){
   if(!available()||!browser.lockSelection())return;
   try{
     previousClick={};
     await Import78.editResults(payload,folder);
     if(clipboard&&(payload.action==='move'||['trash','purge'].includes(payload.action)&&clipboard.ids.some(id=>payload.ids.includes(id))))clipboard=null
   }finally{browser.unlock()}
 }
 function rename(row){
   const title=text('Rename','重命名'),d=$('#dialog');
   modal(title,'<form id="resultRename78" translate="no"><input autofocus maxlength="120" autocomplete="off" aria-label="'+title+'">'+
     '<div><button type="submit">'+title+'</button><button type="button">'+text('Cancel','取消')+'</button></div></form>');
   const form=$('#resultRename78'),field=form.querySelector('input'),ok=form.querySelector('button');
   field.value=row.d.name;
   field.oninput=()=>ok.disabled=!validAlias78(field.value.trim());
   field.oninput();field.focus();field.select();
   form.querySelector('[type=button]').onclick=()=>d.close();
   form.onsubmit=e=>{
     e.preventDefault();
     const name=field.value.trim();
     if(!validAlias78(name))return;
     d.close();
     if(name!==row.d.name)edit({action:'rename',ids:[row.item.libraryId],name}).catch(showError)
   }
 }
 function run(key,rows,dest){
   close();
   if(!available()||!commands(rows,dest)[key])return;
   const ids=rows.map(r=>r.item?.libraryId);
   if(key==='paste'){
     const {ids,cut}=clipboard;
     return edit({action:cut?'move':'copy',ids,destination:dest?.target},dest?.key).catch(showError)
   }
   const current=browser.chosen();
   if(current.length!==rows.length||rows.some((r,i)=>r.key!==current[i].key))return;
   previousClick={};
   if(key==='open'||key==='compare')return openSelected(key==='compare').catch(showError);
   if(key==='export')return Batch78.open();
   if(key==='rename')return rename(rows[0]);
   if(key==='delete')return edit({action:browser.inTrash?'purge':'trash',ids}).catch(showError);
   if(key==='restore')return edit({action:'restore',ids}).catch(showError);
   clipboard={ids,cut:key==='cut',library:Import78.location,paths:rows.map(r=>'/'+r.d.folderPath)}
 }
 function open(e){
   close();
   if(!available())return;
   e.preventDefault();e.stopPropagation();
   const row=e.target.closest('.resrow[data-result]'),folder=e.target.closest('[data-folder]');
   if(!row&&!folder&&e.target.closest('section')!==list.querySelector('section:nth-of-type(2)'))return;
   previousClick={};
   if(row){
     const i=+row.dataset.result;
     if(!checked.has(i)){browser.pickResult(i,false,false);browser.repaintSelection()}
     row.focus({preventScroll:true})
   }
   const dest=browser.destination(row,folder),rows=row?browser.chosen():[];
   const enabled=commands(rows,dest);
   if(!row&&!enabled.paste)return;
   closeMenus();
   const box=document.createElement('div');
   box.id='resultMenu78';box.setAttribute('role','menu');box.setAttribute('translate','no');
   const groups=browser.inTrash?[['restore'],['delete']]:row?[[rows.length>1?'compare':'open'],['rename'],['cut','copy','paste'],['export'],['delete']]:[['paste']];
   box.innerHTML=groups.map(group=>group.map(key=>{
     const [en,zh,hint,path]=handlers[key];
     const label=key==='delete'&&browser.inTrash?text('Delete permanently','彻底删除'):
       key==='delete'&&browser.inFavorites?text('Move to Recycle Bin','移入回收站'):text(en,zh);
     return '<button role="menuitem" type="button" data-result-action="'+key+'" '+(enabled[key]?'':'disabled')+
       '><svg viewBox="0 0 20 20" aria-hidden="true"><path d="'+path+'"/></svg><span>'+label+'</span><small>'+hint+'</small></button>'
   }).join('')).join('<hr>');
   menu=box;body.append(box);
   box.style.left=Math.max(4,Math.min(e.clientX,innerWidth-box.offsetWidth-5))+'px';
   box.style.top=Math.max(4,Math.min(e.clientY,innerHeight-box.offsetHeight-5))+'px';
   box.onclick=event=>{
     const b=event.target.closest('button:enabled');
     if(b)run(b.dataset.resultAction,rows,dest)
   };
   box.oncontextmenu=event=>event.preventDefault()
 }
 list.addEventListener('contextmenu',open);
 window.addEventListener('pointerdown',e=>{if(menu&&!menu.contains(e.target))close()},true);
 list.addEventListener('scroll',close,true);
 window.addEventListener('blur',close);
 window.addEventListener('resize',close);
 window.addEventListener('keydown',e=>{
   if(!browsing||e.isComposing||e.altKey||e.target.closest?.('input:not([type=checkbox]),textarea,select,[contenteditable]'))return;
   if(!available())return;
   const stop=()=>{e.preventDefault();e.stopImmediatePropagation()};
   if(menu){
     if(e.key==='Escape'||e.key==='Tab'){stop();close();return}
     if(e.key==='ArrowUp'||e.key==='ArrowDown'){
       stop();
       const all=[...menu.querySelectorAll('button:enabled')],i=all.indexOf(document.activeElement);
       all[(i<0?(e.key==='ArrowUp'?all.length-1:0):(i+(e.key==='ArrowUp'?-1:1)+all.length)%all.length)].focus();
       return
     }
     if(e.key==='Enter'||e.key===' '){
       stop();
       if(!e.repeat&&menu.contains(document.activeElement))document.activeElement.click();
       return
     }
   }
   if(e.shiftKey)return;
   const key=e.ctrlKey||e.metaKey?({c:'copy',x:'cut',v:'paste'})[e.key.toLowerCase()]:e.key==='F2'?'rename':null;
   if(!key)return;
   const rows=browser.chosen(),dest=browser.destination();
   if(!commands(rows,dest)[key])return;
   stop();if(!e.repeat)run(key,rows,dest)
 },true);
 return {close}
})();
Import78.start();
