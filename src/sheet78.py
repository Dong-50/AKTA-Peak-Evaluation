"""Stream the three-header curve table into a native Excel workbook."""
from csv import reader
from io import BytesIO, TextIOWrapper
from math import isfinite
import re
from xml.sax.saxutils import escape
from zipfile import ZipFile, ZIP_DEFLATED

_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
_EVENT = {'event','mark','block','phase','sample','waste','injection','fraction','logbook','importedlogbook'}
_TYPES = """<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""
_STYLES = f"""<styleSheet xmlns="{_NS}">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF174B55"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEAF4F5"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"""
_NUMBER = re.compile(r'-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\Z')
_BAD = re.compile('[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]')
_EXCEL_ESCAPE = re.compile(r'_(?=x[0-9a-fA-F]{4}_)')


def _links(*parts):
    body = ''.join(f'<Relationship Id="rId{i}" Type="{_REL}/{kind}" Target="{target}"/>'
                   for i, (kind, target) in enumerate(parts, 1))
    return '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+body+'</Relationships>'


def _column(j):
    name = ''
    while j:
        j, k = divmod(j - 1, 26)
        name = chr(65+k) + name
    return name


def _literal(text):
    if _BAD.search(text) or len(text.encode('utf-16-le')) > 65534:
        raise ValueError('A label cannot be represented by an Excel cell.')
    return escape(_EXCEL_ESCAPE.sub('_x005F_', text)).replace('\r', '&#13;')


def _sheet(out, rows):
    headers = [next(rows, []) for _ in range(3)]
    n = len(headers[0])
    if not 2 <= n <= 16384 or n % 2 or any(len(r) != n for r in headers):
        raise ValueError('Invalid column pairs for Excel.')
    cols = [_column(i+1) for i in range(n)]
    events = {j for j in range(1, n, 2) if headers[2][j].casefold() in _EVENT}
    out.write((f'<worksheet xmlns="{_NS}"><sheetViews><sheetView workbookViewId="0">'
               '<pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/>'
               '</sheetView></sheetViews><cols>'
               f'<col min="1" max="{n}" width="19" customWidth="1"/></cols><sheetData>').encode())
    for i, row in enumerate(headers, 1):
        cells = ''.join(f'<c r="{col}{i}" t="inlineStr" s="1"><is><t xml:space="preserve">{_literal(value)}</t></is></c>'
                        for col, value in zip(cols, row))
        out.write(f'<row r="{i}">{cells}</row>'.encode())
    count = 0
    buf = bytearray()
    for i, row in enumerate(rows, 4):
        if i > 1048576:
            raise ValueError('Excel row limit exceeded. Use CSV or a smaller range.')
        if len(row) != n:
            raise ValueError('Inconsistent column count.')
        cells = []
        for j, value in enumerate(row):
            if not value:
                continue
            if j in events:
                cells.append(f'<c r="{cols[j]}{i}" t="inlineStr"><is><t xml:space="preserve">{_literal(value)}</t></is></c>')
            elif _NUMBER.fullmatch(value) and isfinite(float(value)):
                cells.append(f'<c r="{cols[j]}{i}"><v>{value}</v></c>')
            else:
                raise ValueError('Invalid numeric value in the signal.')
        count += len(cells)
        if count > 12000000:
            raise ValueError('Too many Excel cells. Select fewer curves.')
        buf.extend(f'<row r="{i}">{"".join(cells)}</row>'.encode())
        if len(buf) >= 65536:
            out.write(buf)
            buf.clear()
    if not count:
        raise ValueError('No data to export.')
    out.write(buf)
    out.write(b'</sheetData></worksheet>')


def workbook(data):
    if not data.startswith(b'\xff\xfe'):
        raise ValueError('Expected a UTF-16 curve table.')
    sink = BytesIO()
    with ZipFile(sink, 'w', compression=ZIP_DEFLATED, compresslevel=3) as pack:
        pack.writestr('[Content_Types].xml', _TYPES)
        pack.writestr('_rels/.rels', _links(('officeDocument', 'xl/workbook.xml')))
        pack.writestr('xl/workbook.xml', f'<workbook xmlns="{_NS}" xmlns:r="{_REL}">'
                      '<sheets><sheet name="Curves" sheetId="1" r:id="rId1"/></sheets></workbook>')
        pack.writestr('xl/_rels/workbook.xml.rels', _links(('worksheet','worksheets/sheet1.xml'),('styles','styles.xml')))
        pack.writestr('xl/styles.xml', _STYLES)
        with TextIOWrapper(BytesIO(data), encoding='utf-16', newline='') as inp, pack.open('xl/worksheets/sheet1.xml', 'w') as out:
            _sheet(out, reader(inp, delimiter='\t', strict=True))
    return sink.getvalue()
