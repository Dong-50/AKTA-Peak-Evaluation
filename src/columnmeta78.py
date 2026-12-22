"""Read-only Save Column preview. No object deserializer or column services."""
from base64 import b64decode
from math import isfinite
import struct
from zipfile import BadZipFile
from zlib import error as ZlibError

def _string(buf):
    header = struct.pack('<BiiiiBi', 0, 1, -1, 1, 0, 6, 1)
    i, size = len(header), 0
    if not buf.startswith(header) or len(buf) < i+2 or buf[-1] != 11:
        raise ValueError("ColumnTypeData is not a scalar string")
    for shift in range(0, 28, 7):
        if i >= len(buf)-1:
            break
        b = buf[i]
        i += 1
        size |= (b & 127) << shift
        if b < 128:
            if (shift and not b) or i+size+1 != len(buf):
                break
            return buf[i:-1].decode("utf-8", "strict")
    raise ValueError("Invalid string frame")

def _leaf(node, name, limit=128):
    fields = node.findall(name)
    if not fields:
        return None
    if len(fields) != 1 or len(fields[0]) or len(fields[0].text or '') > limit:
        raise ValueError("Ambiguous or non-scalar column property")
    return fields[0].text

def _particle_um(column):
    """Read only a single, explicitly micrometre-valued media property."""
    media = column.findall('Media')
    if len(media) != 1:
        return None
    try:
        if _leaf(media[0], 'AverageParticleDiameterUnit', 32) != 'um':
            return None
        text = _leaf(media[0], 'AverageParticleDiameter', 32)
        if not text or '_' in text:
            return None
        value = float(text)
    except ValueError:
        return None
    return value if 1e-12 <= value <= 1e30 else None

def _column(archive, manifest, parse_xml, read_archive):
    rows = manifest.findall("ResultRunInformation[@RunInformationType='ColumnInformation']")
    if len(rows) != 1:
        return None
    raw = _leaf(rows[0], 'RunInformation', 512*1024)
    used = parse_xml(b64decode(''.join((raw or '').split()), validate=True).decode('ascii'))
    if used.tag != 'usedColumns' or not len(used) or used[0].tag != 'column':
        return None
    name = _leaf(used[0], 'name')
    if not name or 'columntypedata' not in archive.files:
        return None
    nested = read_archive(archive.read('columntypedata', 4<<20), 8<<20)
    if list(nested.files) != ['xmldatatype', 'xml']:
        return None
    if nested.read('xmldatatype', 128).decode('utf-8-sig').strip() != 'System.String':
        return None
    types = parse_xml(_string(nested.read('xml', 8<<20)))
    if types.tag != 'ColumnTypes' or types.get("FormatVersion") not in ("1", "2", "3"):
        return None
    matches = [a for a in types.findall('ColumnType') if _leaf(a, 'Name') == name]
    if len(matches) != 1:
        return None
    c = matches[0]
    height = _leaf(c, 'BedHeight', 32)
    if height is not None:
        height = float(height)
        if not isfinite(height) or height < 0:
            return None
    result = {'hardware': _leaf(c, 'Hardware/Name'), 'medium': _leaf(c, 'Media/Name'),
              'bedHeight': height, 'heightUnit': _leaf(c, 'BedHeightUnit', 32),
              'pressureUnit': _leaf(c, 'DeltaColumnPressureUnit', 32)}
    if len(used) == 1:
        particle = _particle_um(c)
        if particle is not None:
            result['particleDiameterUm'] = particle
    return result

def add_metadata(d, manifest, archive, parse_xml, read_archive):
    """Only return whitelisted display values. Unknown never means writable."""
    try:
        value = _leaf(manifest, 'IsReadOnly', 8)
        if value in ('true', '1', 'false', '0'):
            d['archiveReadOnly'] = value in ('true', '1')
        if 'columntypedata' in archive.files:
            row = _column(archive, manifest, parse_xml, read_archive)
            if row is not None:
                d['archiveColumn78'] = row
    except (ValueError, BadZipFile, RuntimeError, ZlibError, EOFError, OSError, struct.error):
        d['warnings'].append('柱设置附件不符合只读预览结构，已忽略。')
