"""Read-only Run Record fields in Result.xml and exported scalar audit attachments.

Never materialize a .NET object or follow a path from XML. The original control
requires a session to rebuild executable methods. Keep only recorded display
fields here. A missing field must never be replaced by a different run's data.
"""
from __future__ import annotations

from zipfile import BadZipFile
import struct
import zlib

if __package__:
    from .columnmeta78 import _string, _leaf
else:
    from columnmeta78 import _string, _leaf

_MIB = 1 << 20
_BAD = (ValueError, BadZipFile, RuntimeError, zlib.error, EOFError, OSError, struct.error)
_ATTACHMENTS = {
    'MethodData': 'Method',
    'MethodDocumentationData': 'MethodDocumentation',
    'SystemSettingData': 'SystemSettings',
    'CalibrationSettingData': 'CalibrationSettings',
    'InstrumentConfigurationData': 'InstrumentConfigurationDesc',
    'SystemData': 'Systems',
}

def _read_audit(z, manifest, key, parse, archive):
    paths = manifest.findall('ResultAuditTrail/' + key + 'FileName')
    if len(paths) > 1 or any(len(v) for v in paths):
        raise ValueError('ambiguous attachment')
    name = (paths[0].text or '').strip() if paths else key
    if not name:
        return None
    if len(name) > 256 or '/' in name or '\\' in name or ':' in name or name in ('.', '..'):
        raise ValueError('invalid attachment name')
    if name.casefold().removesuffix('.zip') not in z.files:
        if paths:
            raise ValueError('missing attachment')
        return None
    nested = archive(z.read(name, 8*_MIB), 12*_MIB)
    if set(nested.files) != {'xmldatatype', 'xml'}:
        raise ValueError('unknown audit frame')
    if nested.read('xmldatatype', 128).decode('utf-8-sig').strip() != 'System.String':
        raise ValueError('expected a scalar')
    data = parse(_string(nested.read('xml', 12*_MIB)).lstrip('\ufeff'))
    if data.tag != _ATTACHMENTS[key] or sum(1 for _ in data.iter()) > 180000:
        raise ValueError('unexpected archive document')
    return data

def _text(node, tag, fallback=''):
    value = _leaf(node, tag, 16384)
    return value if value is not None else fallback

def _value(node, display, raw):
    if node.find(display) is not None:
        return _text(node, display)
    stored = node.find(raw)
    if stored is None or stored.get('ValueType', '').upper() == 'XML':
        return ''
    return _text(node, raw)

def _flag(node, tag):
    val = _text(node, tag).strip()
    if val in ('true', '1'):
        return True
    if val in ('false', '0'):
        return False
    return None

def _stamp(field, offset):
    if not field or not offset or field.endswith('Z') or '+' in field[10:] or '-' in field[10:]:
        return field
    try:
        delta = int(offset)
    except ValueError:
        return field
    if abs(delta) > 840:
        return field
    return field + ('-' if delta < 0 else '+') + f'{abs(delta)//60:02d}:{abs(delta)%60:02d}'

def _signatures(node):
    return [[_stamp(e.get('SignatureDate',''),e.get('SignatureDateUtcOffsetMinutes')),
             *[e.get(key,'') for key in ('Meaning','Logon','FullName','JobTitle')]]
            for e in node.findall('ElectronicSignature') if any(e.get(key) for key in
                  ('SignatureDate','Meaning','Logon','FullName','JobTitle'))]

def _matrix(node, variables, details):
    runs = node.findall('ScoutingRuns/ScoutingRun')
    if not runs:
        return None
    if len(runs) > 10000:
        raise ValueError('too many rows')
    columns = dict.fromkeys(name for name, is_scout in variables.items() if is_scout)
    rows = []
    for run in runs:
        values = {}
        for item in run.findall('ScoutingRunDatas/ScoutingRunData'):
            key = _text(item, 'VariableName')
            if not key or key in values:
                raise ValueError('missing or ambiguous variable name')
            columns[key] = None
            values[key] = _value(item, 'ReadableValue', 'Value')
        rows.append((run,values))
    if not columns:
        return None
    if len(columns) > 512 or len(columns)*len(rows) > 250000:
        raise ValueError('matrix too large')
    labels = []
    for key in columns:
        phase, block, unit, _ = details.get(key) or ('','','','')
        labels.append([phase, block, key, unit])
    return dict(labels=labels, runs=[
        dict(position=_text(run,'MethodPos'),included=_flag(run,'IsIncluded'),
             values=[values.get(key) for key in columns])
        for run,values in rows
    ])

def _method(root, out, warnings):
    out['methodInfo'] = [[label, _stamp(_text(root,key),_text(root,key+'UtcOffsetMinutes'))]
                         for key,label in (('Description','Name'),('CreatedBy','Created by'),
                            ('Created','Created'),('LastModifiedBy','Last Modified by'),
                            ('LastModified','Last Modified'),('SystemName','System')) if _text(root,key)]
    out['methodSigns'] = _signatures(root)
    variables, details, instructions = {}, {}, []
    header_chars = 0
    for var in root.findall('Variables/Variable'):
        name = _text(var,'VariableName')
        if name:
            if name in variables:
                raise ValueError('duplicate variable')
            variables[name] = _flag(var,'IsScoutingVariable')
    for block in root.findall('Blocks/Block'):
        phase = _text(block,'MethodPhase/PhaseName')
        blockname = _text(block,'BlockName')
        for entry in block.findall('BlockInstructions/BlockInstruction'):
            title = _text(entry,'ReadableName')
            shown = []
            for kind, name, param, key in (
                    ('StrategyInstruction','InstructionName','StrategyParameter','ParameterName'),
                    ('GenericCommandInstruction','GenericCommandName','GenericCommandParameter','GenericCommandParameterName')):
                for child in entry.findall(kind):
                    title = title or _text(child,name)
                    for p in child.findall(param):
                        if _flag(p,'IsHidden'):
                            continue
                        field, var = _text(p,key), _text(p,'VariableName')
                        value, unit = _value(p,'ParameterReadableValue','ParameterValue'), _text(p,'ParameterUnit')
                        if var:
                            identity = phase, blockname, unit, value
                            if var in details and details[var] != identity:
                                details[var] = None
                            else:
                                details[var] = identity
                        part = ' '.join(k for k in (value,unit) if k)
                        desc = ' = '.join(k for k in (field,part) if k)
                        if var:
                            desc += ' [' + var + ']'
                        if desc:
                            shown.append(desc)
            if title or shown:
                header_chars += len(phase)+len(blockname)
                if header_chars > 4*_MIB:
                    raise ValueError('expanded method headings too long')
                instructions.append([phase, blockname, _text(entry,'BlockPos'),
                                     _text(entry,'BreakPointValue'), title, '\n'.join(shown)])
    out['methodText'] = instructions
    out['variables'] = [[name,(details.get(name) or ('','','',''))[3],
                         (details.get(name) or ('','','',''))[2],
                         'Scouting' if scout else 'Method' if scout is False else '']
                        for name,scout in variables.items()]
    try:
        out['matrix'] = _matrix(root, variables, details)
    except ValueError:
        warnings.append('Scouting 记录有歧义或超限，保留已存结果变量。')

def _documentation(root, out):
    out['methodNote'] = _text(root,'MethodNote')
    out['methodColumns'] = [_text(c,'ColumnName') for c in root.findall('Columns/Column') if _text(c,'ColumnName')]
    out['procedures'] = [[_text(c,'DisplayName'),_text(c,'EvaluationProcedureName'),_text(c,'IsSelected')]
                         for c in root.findall('EvaluationProcedures/EvaluationProcedure')]
    out['protocol'] = [[p.text] for p in root.findall('StartProtocol/StartProtocolItems/StartProtocolItem') if p.text and not len(p)]
    out['questions'] = []
    for q in root.findall('Questions/Question'):
        answer = q.find('Answer')
        kind = answer.get('AnswerType','') if answer is not None else ''
        current = q.find('Answer/AnswerValue')
        value = _text(q,'Answer/AnswerValue') if current is not None and current.get('ValueType','').upper() != 'XML' else ''
        out['questions'].append([_text(q,'Name'),kind,value,_text(q,'IsMandatory'),_text(q,'IsRequiresSignature')])

def _system(root, out):
    out['settings'] = []
    header_chars = 0
    for group in root.findall('InstructionGroup'):
        name = _text(group,'InstructionGroupName')
        for item in group.findall('Instructions'):
            header_chars += len(name)
            if header_chars > 4*_MIB:
                raise ValueError('expanded group headings too long')
            params = '\n'.join(p.text or '' for p in item.findall('Parameters/Parameter') if not len(p))
            out['settings'].append([name, _text(item,'Instruction'), params])

def _calibration(root,out):
    data = []
    for item in root.findall('CalibrationSetting'):
        points = [[_text(p,key) for key in ('CalibrationPos','ReferenceValue','Unit')]
                  for p in item.findall('CalibrationPointSettings/CalibrationPointSetting')]
        constants = [[_text(p,key) for key in ('CalibrationPos','ConstantDescription','ConstantValue')]
                     for p in item.findall('CalibrationConstantSettings/CalibrationConstantSetting')]
        data.append([_text(item,'CalibrationName'),_text(item,'CalibrationType'),_text(item,'SerialNumber'),
                     _text(item,'CalibrationDateString') or _stamp(_text(item,'CalibrationDate'),_text(item,'CalibrationDateUtcOffsetMinutes')),
                     _text(item,'Operator'),'\n'.join(' '.join(row) for row in points),
                     '\n'.join(' '.join(row) for row in constants)])
    out['calibration'] = data

def add_record_metadata(d, manifest, z, parse, archive):
    out = {'resultSigns':_signatures(manifest)}
    for key in _ATTACHMENTS:
        try:
            root = _read_audit(z, manifest, key, parse, archive)
            if root is None:
                continue
            page = {}
            if key == 'MethodData':
                _method(root, page, d['warnings'])
            elif key == 'MethodDocumentationData':
                _documentation(root, page)
            elif key == 'SystemSettingData':
                _system(root, page)
            elif key == 'CalibrationSettingData':
                _calibration(root,page)
            elif key == 'InstrumentConfigurationData':
                name,version = _text(root,'StrategyName'),_text(root,'Version')
                page['configuration'] = name+(' ('+version+')' if version else '') if name else ''
            elif key == 'SystemData' and not out.get('configuration'):
                candidates = [s for s in root.findall('System') if _text(s,'Name') == d.get('systemName')]
                if len(candidates) == 1:
                    ic = candidates[0].find('InstrumentConfiguration')
                    if ic is not None and ic.text:
                        page['configuration'] = ic.text + (' ('+ic.get('Version')+')' if ic.get('Version') else '')
            out.update(page)
        except _BAD:
            d['warnings'].append('已跳过缺失、歧义或不受支持的运行记录附件 ' + key + '。')
    data = {k:v for k,v in out.items() if v}
    if data:
        d['recordArchive78'] = data
