"""Offline data-only UNICORN Result reader. No .NET deserialization or extraction."""
from __future__ import annotations

from array import array
import numpy as np

class SignalBuffer(array):
    """Compact in RAM. Preserve the original list tag in archived records."""

from io import BytesIO
from math import isclose, isfinite
from pathlib import PureWindowsPath
import struct
import sys
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

if __package__:
    from .reader import result, role_of
else:
    from reader import result, role_of

_HEADER = struct.pack('<BiiiiBi', 0, 1, -1, 1, 0, 15, 1)
_MIB = 1 << 20

def _key(name):
    return PureWindowsPath(name).name.casefold().removeprefix('copy of ').removesuffix('.zip')

class _Archive:
    """Read members in memory. SharpZipLib can leave padding after the ZIP end."""
    def __init__(self, data, maximum):
        end = data.rfind(b'PK\x05\x06')
        if end < 0 or end + 22 > len(data):
            raise ValueError("未找到完整 ZIP 目录。")
        end += 22 + int.from_bytes(data[end+20:end+22], 'little')
        self.z = ZipFile(BytesIO(data[:end]))
        if len(self.z.filelist) > 4096 or sum(f.file_size for f in self.z.filelist) > maximum:
            raise ValueError("ZIP 条目数或解压体积超限。")
        self.files = {}
        for f in self.z.filelist:
            if f.is_dir() or f.filename.startswith('__MACOSX/'):
                continue
            k = _key(f.filename)
            if k in self.files:
                raise ValueError(f"结果内存在多个同名成员 {k}。请一次打开一份结果。")
            self.files[k] = f

    def read(self, key, limit=64*_MIB):
        item = self.files.get(_key(key))
        if item is None:
            raise ValueError(f"缺少成员 {key}。")
        if item.file_size > limit:
            raise ValueError(f"{key} 超过大小限制。")
        return self.z.read(item)

def _floats(z, tag, allow_unframed, compact=False):
    """Only accept NRBF SerializedStreamHeader + ArraySinglePrimitive + MessageEnd."""
    key = 'CoordinateData.' + tag
    if z.read(key+'DataType', 256).decode('utf-8-sig').strip() != 'System.Single[]':
        raise ValueError(f"{tag} 的数值类型不受支持。")
    buf = z.read(key)
    if buf.startswith(_HEADER):
        if len(buf) < 28 or buf[26] != 11 or buf[-1] != 11:
            raise ValueError(f"{tag} 的浮点数组记录损坏。")
        n = struct.unpack_from('<i', buf, 22)[0]
        if n < 0 or 28+4*n != len(buf):
            raise ValueError(f"{tag} 声明 {n} 点，记录长度不符。")
        buf = memoryview(buf)[27:-1]
    elif not allow_unframed or len(buf) % 4 or buf.startswith(_HEADER[:10]):
        raise ValueError(f"{tag} 缺少支持的浮点数组头。")
    values = SignalBuffer('f') if compact else array('f')
    values.frombytes(buf)
    if sys.byteorder != 'little':
        values.byteswap()
    if not np.isfinite(np.asarray(values)).all():
        raise ValueError(f"{tag} 存在非有限值。")
    return values if compact else values.tolist()

def _xml(data):
    if isinstance(data, bytes):
        if data.startswith((b'\xff\xfe', b'\xfe\xff')):
            data = data.decode("utf-16")
        else:
            data = data.decode("utf-8-sig")
    if '<!DOCTYPE' in data or '<!ENTITY' in data or '\0' in data:
        raise ValueError("仅接受无 DTD、无实体声明的 XML。")
    try:
        return ET.fromstring(data)
    except ET.ParseError as exc:
        raise ValueError("结果包内 XML 格式异常。") from exc

def _value(tag, value):
    if not value or tag.endswith(('Name', 'Vial', 'Unit', 'Text', 'ID')):
        return value or ''
    if value.lower() in ('true', 'false'):
        return value.lower() == 'true'
    try:
        v = float(value)
    except ValueError:
        return value
    return v if isfinite(v) else value

def _fields(el, skip=(), depth=0):
    if el is None:
        return {}
    if depth > 36:
        raise ValueError("设置的 XML 嵌套过深。")
    d = {'@'+k: v for k, v in el.attrib.items()}
    for child in el:
        if child.tag in skip:
            continue
        val = (_fields(child, depth=depth+1) if len(child) or child.attrib
               else _value(child.tag, child.text))
        if child.tag not in d:
            d[child.tag] = val
        elif isinstance(d[child.tag], list):
            d[child.tag].append(val)
        else:
            d[child.tag] = [d[child.tag], val]
    return d

def _number(v):
    if v in ('', None):
        return None
    x = float(v)
    if not isfinite(x):
        raise ValueError("坐标或轴参数不是有限值。")
    return x

def _signal(z, chrom, e, allow_unframed, warnings, compact):
    name = e.findtext('Name')
    files = [pt.findtext('BinaryCurvePointsFileName') for pt in e.findall('CurvePoints/CurvePoint')
             if pt.findtext('IsFullResolution', '').lower() == 'true']
    if len(files) != 1 or not files[0]:
        raise ValueError("缺少唯一的全分辨率坐标文件。")
    inner = _Archive(z.read(files[0]), 64*_MIB)
    y = _floats(inner, 'Amplitudes', allow_unframed, compact)
    if not y:
        raise ValueError("空曲线。")
    typ = e.findtext('IsoChroneType')
    step = _number(e.findtext('DistanceBetweenPoints'))
    start = _number(e.findtext('DistanceToStartPoint'))
    grid = None
    if start is not None and step is not None and step > 0:
        if compact:
            grid = SignalBuffer('d')
            grid.frombytes((np.arange(len(y),dtype='d')*step+start).data.cast("B"))
        else:
            grid = [start+i*step for i in range(len(y))]
        if not isfinite(grid[-1]):
            raise ValueError("坐标轴超出有效范围。")
    vu, tu = e.findtext('VolumeUnit', ''), e.findtext('TimeUnit', '')
    time_only = typ == 'Time' and not vu and 'coordinatedata.volumes' not in inner.files
    if time_only:
        if grid is None or not tu or 'coordinatedata.volumesdatatype' in inner.files:
            raise ValueError("仅时间曲线缺少有效的时间网格或体积记录不完整。")
        x = t = grid
    elif typ == 'Time':
        x, t = _floats(inner, 'Volumes', allow_unframed, compact), grid
        if t is None:
            warnings.append(f"{chrom} / {name} 的时间轴参数缺失或无效。")
    elif typ == 'Volume' and grid:
        x, t = grid, None
    else:
        raise ValueError("不支持的基准轴，或缺少有效的体积网格参数。")
    xv = np.asarray(x)
    if len(x) != len(y) or np.any(xv[1:] < xv[:-1]):
        raise ValueError("曲线点数不匹配或体积倒序。")
    unit = e.findtext('AmplitudeUnit', '')
    role = role_of(name, unit)
    return dict(name=name, chrom=chrom, kind='signal', role=role, x=x, y=y, t=t,
                xunit=tu if time_only else vu, tunit=tu, timeOnly=time_only, unit=unit,
                original=e.findtext('IsOriginalData', '').lower() == 'true',
                number=int(e.findtext('CurveNumber')), axis=typ, start=start, step=step,
                guidePoints=[_fields(a) for a in e.findall('GuidePoints/GuidePoint')],
                fields=_fields(e, ('CurvePoints', 'GuidePoints')))

def _events(e, root, chrom, info, warnings):
    unit = e.get('EventCurveType', 'Event')
    name = e.findtext('Name') or unit
    all_events = e.findall('Events/Event')
    vu = e.findtext('VolumeUnit') or root.findtext('VolumeUnit', '')
    tu = e.findtext('TimeUnit') or root.findtext('TimeUnit', '')
    volumes = [_number(a.findtext('EventVolume')) for a in all_events]
    times = [_number(a.findtext('EventTime')) for a in all_events]
    time_only = all(v is None for v in volumes) and any(t is not None for t in times)
    coords = times if time_only else volumes
    events = [a for a,v in zip(all_events, coords) if v is not None]
    unplaced = [a for a,v in zip(all_events, coords) if v is None]
    if unplaced:
        warnings.append(f"{chrom} / {name} 的 {len(unplaced)} 个事件缺少主轴坐标，另存于未定位事件。")
        info.setdefault('unplacedEvents', []).extend(
            dict(curve=name, event=_fields(a)) for a in unplaced)
    if not events:
        return None
    x = [v for v in coords if v is not None]
    t = [t for t,v in zip(times, coords) if v is not None]
    extra = {}
    if unplaced or None in t:
        extra.update(eventTimes=times, eventLabels=[a.findtext('EventText') or '' for a in all_events])
        if unit == 'Fraction':
            extra.update(eventLabels2=[a.findtext('EventText2') or '' for a in all_events])
        if unit in ('Logbook','Injection'):
            extra.update(eventVolumes=volumes)
        if unit=='Logbook':
            extra.update(eventSubTypes=[a.get('EventSubType','') for a in all_events])
            if unplaced:
                extra.update(eventDetails=[_fields(a, ('EventVolume','EventTime','EventText')) for a in all_events])
    if unit == 'Injection':
        rows = [j for j,a in enumerate(all_events) if a.get('EventType', 'Injection')=='Injection']
        extra.update(injectionTimes=[times[j] for j in rows], injectionVolumes=[volumes[j] for j in rows])
    return dict(name=name, chrom=chrom, kind='event', role=role_of(name, unit), unit=unit,
                xunit=tu if time_only else vu, tunit=tu, timeOnly=time_only,
                x=x, t=t if None not in t else None, y=[a.findtext('EventText') or '' for a in events],
                number=int(e.findtext('CurveNumber') or -1), fields=_fields(e, ('Events',)),
                completeVolumes=None not in volumes, **extra,
                events=[_fields(a, ('EventVolume', 'EventTime', 'EventText')) for a in events])

def _elution_end(root):
    """First closed top-level Elution block, in unshifted native units."""
    logs = root.findall("EventCurves/EventCurve[@EventCurveType='Logbook']")
    if len(logs)!=1:
        return None
    log = logs[0]
    vu = log.findtext('VolumeUnit') or root.findtext('VolumeUnit','')
    tu = log.findtext('TimeUnit') or root.findtext('TimeUnit','')
    depth, phase = 0, ''
    for event in log.findall('Events/Event')[1:-1]:
        subtype = event.get('EventSubType')
        if subtype=='BlockStart':
            depth += 1
            if depth==1:
                phase = event.findtext('EventText','')
                for word in ('Phase','Issued','Processing','Completed','(',')'):
                    phase = phase.replace(word,'')
        elif subtype=='BlockEnd':
            if depth<=0:
                return None
            if depth==1 and 'Elution' in phase:
                x = _number(event.findtext('EventVolume')) if vu.lower()=='ml' else None
                t = _number(event.findtext('EventTime')) if tu.lower()=='min' else None
                return dict(x=x,t=t) if x is not None or t is not None else None
            depth -= 1
    return None

def _settings(root, warnings):
    info = dict(name=root.findtext('ChromatogramName'), version=root.get('UNICORNVersion'),
                formatVersion=root.get('FormatVersion'), created=root.findtext('Created'), integrations=[],
                runType=root.findtext('RunType'), resultPurpose=root.findtext('ResultPurpose'),
                purpose=root.findtext('Purpose'), elutionEnd=_elution_end(root))
    for k, tag in [('ui','UISettings'), ('analysis','AnalysisSettings'),
                   ('classic','ChromatogramLayoutXml'), ('appearance','VisualAppearance')]:
        value = root.findtext(tag)
        if not value:
            continue
        try:
            tree = _xml(value)
            info[k] = _fields(tree)
            if k == 'ui':
                info['selectedNumbers'] = [a.get('CurveID') for a in tree.findall('SelectedCurves/Curve')]
                styles = info['styles'] = {}
                for a in tree.findall('CurveLayouts/Curve'):
                    argb = a.findtext('Layout/Color', '').split(';')
                    if len(argb) == 4 and all(v.isdecimal() and len(v) <= 3 and int(v) <= 255 for v in argb):
                        style = styles[a.get('CurveID', '')] = dict(
                            color='#'+''.join(f'{int(v):02x}' for v in argb[1:]), alpha=int(argb[0]))
                        thickness = _number(a.findtext('Layout/Thickness'))
                        if thickness and thickness > 0:
                            style['thickness'] = thickness
            if k == 'analysis':
                info['integrations'] = [_fields(e) for e in tree.findall('IntegrationSettings')]
        except ValueError as exc:
            warnings.append(f"{tag} 读取失败。{exc}")
    return info

def _peak_fields(element):
    """Keep raw XML values. Convenience aliases never replace a stored key."""
    row = _fields(element)
    for source, target in (("ExtCoeff", "ExtinctionCoefficient"),
                           ("ExtCoeffAmount", "Amount"), ("ExtCoeffConc", "Concentration")):
        value = row.get(source)
        if type(value) in (float, int) and abs(value) <= 1e30:
            row.setdefault(target, value)
    return row

def _table(e, chrom, curves, warnings, integrations=()):
    axis = e.findtext('CalculationRetention')
    def index(path):
        num = int(e.findtext(path+'/CurveNumber') or -1)
        return next((i for i,c in enumerate(curves) if c['chrom']==chrom
                     and c['kind']=='signal' and c['number']==num), -1)
    i, b = index('DataCurve'), index('BaseLine')
    name = e.findtext('Name') or 'Peak table'
    if i < 0 or (b < 0 and e.find('BaseLine') is not None):
        warnings.append(f"{chrom} / {name} 原峰表引用了缺失的曲线，不可直接复算。")
    n = int(e.findtext('ZeroAdjustedToInjectionNumber') or 0)
    offset = 0.0
    source = 'origin'
    if n < 0:
        offset = None
        source = 'unresolved'
        warnings.append(f"{name} 的进样序号为负，无法确认零点。")
    elif n > 0:
        ref = curves[i]['fields'].get('InjectionEventCurve') if i >= 0 else None
        number = ref.get('CurveNumber') if isinstance(ref, dict) else None
        candidates = [c for c in curves if c['chrom']==chrom and c['role']=='injection'
                      and (number is None or c['number']==number)]
        key = {'Volume':'injectionVolumes', 'Time':'injectionTimes'}.get(axis)
        c = candidates[0] if len(candidates)==1 else {}
        values = c.get(key)
        unit = c.get('tunit' if axis=='Time' else 'xunit','').lower()
        if values and len(values)>=n and values[n-1] is not None and unit==('min' if axis=='Time' else 'ml'):
            offset = values[n-1]
            source = 'Injection'
        else:
            offset = None
            source = 'unresolved'
    event_offset = offset if n>0 else None
    fields = _fields(e, ('Peaks','PeakUnit'))
    if i>=0 and n>=0 and axis in ('Volume','Time'):
        key = 'DistanceToZeroPointIn'+axis
        matched = [s for s in integrations if s.get('SourceCurveNumber')==curves[i]['number']
                   and (b<0 or s.get('BaselineCurveNumber')==curves[b]['number'])
                   and s.get('BaseUnit')==axis and s.get('ZeroAtInjection')==n
                   and s.get('PeakTableNumber')==fields.get('CurveNumber')
                   and fields.get('CurveNumber') is not None]
        distance = matched[0].get(key) if len(matched)==1 else None
        if type(distance) in (float,int) and isfinite(distance) and abs(distance)<1e30:
            if event_offset is not None and not isclose(event_offset,distance,rel_tol=1e-6,abs_tol=1e-9):
                warnings.append(f"{name} 的 {axis} 进样事件与积分设置零点不一致，采用原积分设置。")
            offset = distance
            source = 'AnalysisSettings'
    if n>0 and offset is None:
        warnings.append(f"{name} 未能在 {axis} 轴定位第 {n} 个进样事件或单位不符。")
    from tools.math.archive_optics78 import optical_metadata
    units = _fields(e.find('PeakUnit'))
    return dict(name=name, chrom=chrom, curveIndex=i, baselineIndex=b, axis=axis, offset=offset,
                offsetSource=source, eventOffset=event_offset, fields=fields, units=units,
                peaks=[_peak_fields(a) for a in e.findall('Peaks/Peak')], **optical_metadata(units))

def _result_variables(manifest):
    kinds = {'VariableValue': 'Method', 'ScoutingVariableValue': 'Scouting'}
    return [dict(VariableType=kinds[name], SearchCriteriaName=name,
                 Variable=row.findtext('Keyword1'), Value=row.findtext('Keyword2'),
                 Unit=row.findtext('ExtraDisplayInformation'))
            for row in manifest.findall('ResultSearchCriterias/ResultSearchCriteria')
            if (name := row.findtext('Name')) in kinds]

def _parse(data, filename, allow_unframed, compact):
    z = _Archive(data, 384*_MIB)
    if 'result.xml' not in z.files:
        raise ValueError("请选择含 Result.xml 的 UNICORN 单次结果导出包。")
    manifest = _xml(z.read('result.xml', 16*_MIB))
    if manifest.tag not in ('Result', 'ResultData'):
        raise ValueError('Result.xml 不是受支持的 UNICORN 结果。')
    warnings, curves, tables, chroms = [], [], [], []
    fmt = manifest.get('FormatVersion', '')
    if fmt and (not fmt.isdecimal() or int(fmt) not in range(1,6)):
        warnings.append(f"Result XML 格式 {fmt} 超出已核对的 7.8 版本范围，仅尝试读取已知字段。")
    if allow_unframed:
        warnings.append('已开启仅限测试的裸浮点兼容选项。')
    total = 0
    for key in z.files:
        if not key.endswith('.xml') or key in ('result.xml', 'evaluationlog.xml', 'manifest.xml'):
            continue
        root = _xml(z.read(key, 24*_MIB))
        if root.tag != 'Chromatogram':
            continue
        chrom = root.findtext('ChromatogramName') or key[:-4]
        if any(c['name']==chrom for c in chroms):
            raise ValueError("色谱名称重复，曲线编号可能有歧义。")
        info = _settings(root, warnings)
        info['name'] = chrom
        info['poolTables'] = [_fields(a) for a in root.findall('PoolTables/PoolTable')]
        if info['version'] != manifest.get('UNICORNVersion'):
            warnings.append(f"{chrom} 色谱与 Result.xml 声明的软件版本不同。")
        fmt = info['formatVersion']
        if fmt and (not fmt.isdecimal() or int(fmt) not in range(1,10)):
            warnings.append(f"{chrom} 格式 {fmt} 超出已核对的 7.8 版本范围，仅尝试读取已知字段。")
        chroms.append(info)
        for e in root.findall('Curves/Curve'):
            try:
                c = _signal(z, chrom, e, allow_unframed, warnings, compact)
            except (ValueError, BadZipFile) as exc:
                warnings.append(f"{chrom} / {e.findtext('Name')} 已跳过。{exc}")
                continue
            total += len(c['x'])
            if total > 5_000_000:
                raise ValueError('结果超过本地阅读器的 500 万采样点限制。')
            c.update(info.get('styles', {}).get(str(c['number']), {}))
            if 'selectedNumbers' in info:
                c['selected'] = str(c['number']) in info['selectedNumbers']
            curves.append(c)
        for e in root.findall('EventCurves/EventCurve'):
            if e.find('Events/Event') is not None:
                events = _events(e, root, chrom, info, warnings)
                if events:
                    curves.append(events)
        tables.extend(_table(e, chrom, curves, warnings, info['integrations'])
                      for e in root.findall('PeakTables/PeakTable'))
    if not chroms:
        raise ValueError("未找到 Chromatogram 色谱 XML。")
    declared = {el.findtext('ChromatogramName') for el in manifest.findall('Chromatograms/Chromatogram')}
    declared.discard(None)
    if declared and declared != {c['name'] for c in chroms}:
        warnings.append("实际色谱集合与 Result.xml 中的声明不符。")
    if not any(c['kind']=='signal' for c in curves):
        raise ValueError("未找到可读的全分辨率曲线。" + ' '.join(warnings[:2]))
    messages = []
    if 'evaluationlog.xml' in z.files:
        try:
            log = _xml(z.read('evaluationlog.xml', 16*_MIB))
            messages = [_fields(e) for e in log.findall('AuditTrail/AuditTrailEntries/*')]
        except (BadZipFile, ValueError) as exc:
            warnings.append(f"EvaluationLog 读取失败。{exc}")
    d = result(filename, curves, warnings, format='unicorn-result', evaluationLog=messages,
               version=manifest.get('UNICORNVersion'), peakTables=tables, chromatograms=chroms,
               chromatogramOrder=[el.findtext('ChromatogramName') for el in manifest.findall('Chromatograms/Chromatogram')],
               resultName=manifest.findtext('Name'), systemName=manifest.findtext('SystemName'),
               systemType=manifest.findtext('SystemType'), batchId=manifest.findtext('BatchId'),
               lastModifiedBy=manifest.findtext('LastModifiedBy'), lastModified=manifest.findtext('LastModified'),
               dateCreated=manifest.findtext('Created'), createdBy=manifest.findtext('CreatedBy'),
               resultVariables=_result_variables(manifest),
               folderPath=manifest.findtext('FolderPath'),
               runType=manifest.findtext('RunType'), resultPurpose=manifest.findtext('ResultPurpose'),
               purpose=manifest.findtext('Purpose'),
               resultState=manifest.findtext('ResultState'),
               resultXmlVersion=manifest.get('FormatVersion'),
               resultDocumentation=_fields(manifest.find('ResultDocumentation')),
               resultFormatVersion=manifest.findtext('ResultFormatVersion'))
    if __package__:
        from .columnmeta78 import add_metadata
        from .recordmeta78 import add_record_metadata
    else:
        from columnmeta78 import add_metadata
        from recordmeta78 import add_record_metadata
    add_metadata(d, manifest, z, _xml, _Archive)
    add_record_metadata(d, manifest, z, _xml, _Archive)
    matches = {a['baselineIndex'] for a in tables if d['uvIndex']>=0
               and a['curveIndex']==d['uvIndex'] and a['baselineIndex']>=0}
    if len(matches) == 1:
        d['baselineIndex'] = next(iter(matches))
    return d

def parse(data: bytes, filename: str, *, allow_unframed: bool = False, compact: bool = False) -> dict:
    """Input is an exported Result ZIP, regardless of its filename extension."""
    try:
        return _parse(data, filename, allow_unframed, compact)
    except (BadZipFile, RuntimeError, NotImplementedError, struct.error, TypeError) as exc:
        raise ValueError("结果包损坏、加密或不是支持的 ZIP 格式。") from exc
