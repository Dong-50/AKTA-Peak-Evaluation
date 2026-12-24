"""Per-user location settings and a portable, single-file result library."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import stat
import tempfile
import threading
import zlib
from contextlib import closing, contextmanager

DB_NAME = 'AKTA Peak Evaluation.sqlite3'
SETTINGS = 'library-settings.json'
SIZE_LIMIT = 96 * 1024 * 1024
APP_ID = 0x41504B31
UNAVAILABLE = 'Library unavailable. Select a library folder.'
INVALID = 'Invalid or damaged library.'
IN_USE = 'Library busy. Please retry.'
IO_ERROR = 'Cannot access the library. Check permissions and free space.'
BAD_SETTINGS = 'Cannot read library settings.'
BAD_DIRECTORY = 'Choose a local library folder.'
BAD_ENTRY = 'Invalid library entry.'
NOT_FOUND = 'Library item not found.'
BAD_LANGUAGE = 'Unsupported language.'
BAD_SIZE = 'File must be between 1 byte and 96 MiB.'
BAD_COPY = 'Library copy failed verification.'
GUARD = threading.RLock()

_SCHEMA = {
    'identity': 'CREATE TABLE identity (uid TEXT NOT NULL)',
    'content': 'CREATE TABLE content (digest TEXT PRIMARY KEY, raw BLOB NOT NULL)',
    'items': ('CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL, relative TEXT NOT NULL, '
              'month TEXT NOT NULL, day TEXT NOT NULL, folder TEXT NOT NULL, '
              'digest TEXT NOT NULL REFERENCES content(digest), UNIQUE(name,digest))')
}
_FIELDS = 'id,name,relative,month,day,folder'

_EXTRA = {
    'views': ('CREATE TABLE views (id TEXT PRIMARY KEY, source TEXT NOT NULL, alias TEXT NOT NULL, '
              'layout BLOB NOT NULL, revision TEXT NOT NULL)'),
    'origins': ('CREATE TABLE origins (id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, '
                'source TEXT NOT NULL, related TEXT NOT NULL)')
}
_FLAGS = {'flags': 'CREATE TABLE flags (id TEXT PRIMARY KEY, favorite INTEGER NOT NULL, trash INTEGER NOT NULL, stamp TEXT NOT NULL)'}
MAX_VIEW = 16 * 1024 * 1024

def _has_flags(db):
    return db.execute('PRAGMA user_version').fetchone()[0]==3

def _flags(db, revisions=None):
    if not _has_flags(db):
        return {}
    flags={}
    for key,favorite,trash,stamp in db.execute('SELECT id,favorite,trash,stamp FROM flags'):
        if (not isinstance(key,str) or not re.fullmatch(r'(?:[a-f0-9]{32}|[a-f0-9]{64})',key)
                or favorite not in (0,1) or trash not in (0,1) or not isinstance(stamp,str)
                or (not re.fullmatch(r'[a-f0-9]{64}',stamp) if len(key)==64 else stamp!='')):
            raise ValueError(INVALID)
        if stamp and revisions is not None:
            revisions[key]=stamp
        flags[key]=[bool(favorite),bool(trash)]
    return flags

def _organize(db,action,ids,favorite,ext):
    active=_has_flags(db)
    if not active and action in ('favorite','trash'):
        db.execute(_FLAGS['flags'])
        db.execute('PRAGMA user_version=3')
        active=True
    if action in ('restore','purge') and not active:
        raise ValueError(NOT_FOUND)
    if not active:
        return
    for key in ids:
        row=db.execute('SELECT favorite,trash,stamp FROM flags WHERE id=?',(key,)).fetchone()
        stamp=ext[key]['stamp'] if key in ext else ''
        if row and row[2]!=stamp:
            db.execute('DELETE FROM flags WHERE id=?',(key,))
            row=None
        star,trash=row[:2] if row else (0,0)
        if bool(trash)!=(action in ('restore','purge')):
            raise ValueError(NOT_FOUND)
        if action=='purge':
            db.execute('DELETE FROM flags WHERE id=?',(key,))
        elif action in ('favorite','trash','restore'):
            if action=='favorite':
                star=int(favorite)
            else:
                trash=int(action=='trash')
            if star or trash:
                db.execute('INSERT OR REPLACE INTO flags VALUES (?,?,?,?)',(key,star,trash,stamp))
            elif row:
                db.execute('DELETE FROM flags WHERE id=?',(key,))


def legacy(db):
    return db.execute('PRAGMA user_version').fetchone()[0] == 1

def upgrade(db):
    for sql in _EXTRA.values():
        db.execute(sql)
    db.execute('PRAGMA user_version=2')

def validate_key(key):
    def valid(k):
        return bool(re.fullmatch(r'(?:[a-f0-9]{32}|[a-f0-9]{64})', k))
    if isinstance(key,str) and len(key)<=8192:
        if valid(key):
            return
        if key.startswith('compare:') and all(valid(k) for k in key[8:].split(',')):
            return
    raise ValueError(BAD_ENTRY)

def decode_view(row):
    if hashlib.sha256(row['layout']).hexdigest()!=row['revision']:
        raise ValueError(INVALID)
    d = zlib.decompressobj()
    payload = d.decompress(row['layout'], MAX_VIEW+1)
    if len(payload)>MAX_VIEW or not d.eof or d.unused_data:
        raise ValueError(INVALID)
    obj = json.loads(payload)
    if not isinstance(obj,dict) or obj.get('alias78')!=row['alias']:
        raise ValueError(INVALID)
    return obj

def _identifier(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[a-f0-9]{32}', value))

def _text(value, length):
    return (isinstance(value, str) and len(value) <= length and
            not re.search(r'[\x00-\x1f\ud800-\udfff]', value))

def _metadata(meta):
    if not isinstance(meta, dict):
        raise ValueError(BAD_ENTRY)
    name = meta.get('name')
    relative = meta.get('relative') or name
    month, day, folder = (meta.get(k) or '' for k in ('month', 'day', 'folder'))
    if not (_text(name, 255) and _text(relative, 32767) and _text(folder, 255)
            and _text(month, 6) and _text(day, 8)):
        raise ValueError(BAD_ENTRY)
    relative = relative.replace('\\', '/')
    if (not re.search(r'.+\.(csv|res|zip|txt|tsv|result)$', name, re.I)
            or relative.split('/')[-1] != name or ':' in relative
            or any(not part or part in {'.', '..'} for part in relative.split('/'))
            or folder in ('.', '..') or '/' in folder or '\\' in folder):
        raise ValueError(BAD_ENTRY)
    if month and not re.fullmatch(r'[0-9]{4}(?:0[1-9]|1[012])', month):
        raise ValueError(BAD_ENTRY)
    if day:
        if not re.fullmatch(r'[0-9]{8}', day) or month != day[:6]:
            raise ValueError(BAD_ENTRY)
        try:
            datetime.date(int(day[:4]), int(day[4:6]), int(day[6:]))
        except ValueError:
            raise ValueError(BAD_ENTRY) from None
    return dict(name=name, relative=relative, month=month, day=day, folder=folder)

def _file(path):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or getattr(st, 'st_file_attributes', 0) & 1024:
        raise ValueError(IO_ERROR)
    return True

@contextmanager
def _guard(home):
    with GUARD:
        try:
            if not home.parent.is_dir():
                raise ValueError(IO_ERROR)
            home.mkdir(exist_ok=True)
            path = home / 'library-settings.lock'
            _file(path)
            with path.open('a+b') as f:
                if os.name == 'nt':
                    import msvcrt
                    try:
                        msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
                    except OSError:
                        raise ValueError(IN_USE) from None
                else:
                    import fcntl
                    fcntl.flock(f, fcntl.LOCK_EX)
                yield
        except sqlite3.Error as exc:
            if getattr(exc, 'sqlite_errorcode', None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise ValueError(IN_USE) from None
            if getattr(exc, 'sqlite_errorcode', None) in (sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB):
                raise ValueError(INVALID) from None
            raise ValueError(IO_ERROR) from None
        except OSError:
            raise ValueError(IO_ERROR) from None

@contextmanager
def _database(path, *, writable=False, expected=''):
    if not _file(path):
        raise ValueError(UNAVAILABLE)
    with path.open('rb') as f:
        hdr = f.read(100)
    if (len(hdr) != 100 or not hdr.startswith(b'SQLite format 3\x00')
            or hdr[18:20] != b'\x01\x01' or int.from_bytes(hdr[68:72], 'big') != APP_ID):
        raise ValueError(INVALID)
    for suffix in ('-journal', '-wal', '-shm'):
        _file(path.with_name(path.name + suffix))
    mode = 'rw' if writable else 'ro'
    with closing(sqlite3.connect(path.as_uri() + '?mode=' + mode, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('PRAGMA secure_delete=ON')
        db.execute('BEGIN IMMEDIATE' if writable else 'BEGIN')
        schema = dict(db.execute("SELECT name,sql FROM sqlite_master WHERE sql IS NOT NULL"))
        version = db.execute('PRAGMA user_version').fetchone()[0]
        expected_schema={1:_SCHEMA,2:{**_SCHEMA,**_EXTRA},3:{**_SCHEMA,**_EXTRA,**_FLAGS}}
        if schema != expected_schema.get(version):
            raise ValueError(INVALID)
        if writable and version==1:
            upgrade(db)
        rows = db.execute('SELECT uid FROM identity LIMIT 2').fetchall()
        if len(rows) != 1 or not _identifier(rows[0][0]):
            raise ValueError(INVALID)
        uid = rows[0][0]
        if expected and uid != expected:
            raise ValueError(UNAVAILABLE)
        yield db, uid
        db.commit()

def _list(db):
    result = []
    for row in db.execute('SELECT ' + _FIELDS + ' FROM items ORDER BY rowid'):
        item = dict(row)
        if not _identifier(item.pop('id')) or _metadata(item) != item:
            raise ValueError(INVALID)
        result.append(dict(row))
    if not legacy(db):
        index = {item['id']:item for item in result}
        for key,alias in db.execute("SELECT id,alias FROM views WHERE alias<>''"):
            if key in index:
                index[key]['alias78']=alias
        for key,related in db.execute("SELECT id,related FROM origins WHERE related<>''"):
            if key in index:
                index[key]['related78']=related
    return result

def _check(db):
    if (db.execute('PRAGMA integrity_check(1)').fetchone()[0] != 'ok'
            or db.execute('PRAGMA foreign_key_check').fetchone()):
        raise ValueError(INVALID)
    _list(db)
    _flags(db)
    if not legacy(db):
        for row in db.execute('SELECT * FROM views'):
            validate_key(row['id'])
            decode_view(row)
    for row in db.execute('SELECT digest,raw FROM content'):
        if not isinstance(row[1], bytes) or hashlib.sha256(row[1]).hexdigest() != row[0]:
            raise ValueError(INVALID)

def _stage(target, source=None):
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix='.peak-', suffix='.tmp')
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, 'wb') as out:
            if source:
                path, uid = source
                with _database(path, expected=uid):
                    digest = hashlib.sha256()
                    with path.open('rb') as src:
                        while block := src.read(1024 * 1024):
                            digest.update(block)
                            out.write(block)
                out.flush()
                os.fsync(out.fileno())
        if not source:
            with closing(sqlite3.connect(tmp)) as db, db:
                db.execute('BEGIN')
                db.execute(f'PRAGMA application_id={APP_ID}')
                db.execute('PRAGMA user_version=1')
                for sql in _SCHEMA.values():
                    db.execute(sql)
                upgrade(db)
                db.execute('INSERT INTO identity VALUES (?)', (secrets.token_hex(16),))
        elif _sha_file(tmp) != digest.digest():
            raise ValueError(BAD_COPY)
        with _database(tmp) as (db, uid):
            _check(db)
        if os.name == 'nt':
            os.rename(tmp, target)
        else:
            os.link(tmp, target)
        return uid
    finally:
        tmp.unlink(missing_ok=True)

def _sha_file(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        while block := f.read(1024 * 1024):
            h.update(block)
    return h.digest()

class Library:
    def __init__(self):
        self.home = Path(os.environ['LOCALAPPDATA']) / 'AKTA Peak Evaluation'
        self.install = Path(os.environ.get('PEAK_INSTALL_DIR') or self.home)
        self.default = self.install / 'Library'
        self.settings = self.home / SETTINGS
        if not self.home.is_absolute() or not self.install.is_absolute():
            raise ValueError(BAD_DIRECTORY)

    def _folder(self, value):
        if not _text(value, 32000) or value.startswith(('\\\\', '//')):
            raise ValueError(BAD_DIRECTORY)
        p = Path(value)
        if not p.is_absolute() or '..' in p.parts:
            raise ValueError(BAD_DIRECTORY)
        if os.name == 'nt' and (not re.fullmatch('[A-Za-z]:', p.drive)
                or any(':' in part or part.endswith((' ', '.')) for part in p.parts[1:])):
            raise ValueError(BAD_DIRECTORY)
        if p.is_dir():
            real = p.resolve(strict=True)
            if (real != p or any(real.is_relative_to(root / sub)
                                 for root in (self.home, self.install)
                                 for sub in ('Browser', 'Program'))):
                raise ValueError(BAD_DIRECTORY)
        return p

    def _config(self):
        cfg = dict(language='en', location=str(self.default), uid='')
        if _file(self.settings):
            try:
                if self.settings.stat().st_size > 131072:
                    raise ValueError(BAD_SETTINGS)
                cfg = json.loads(self.settings.read_text(encoding='utf-8'))
                if (not isinstance(cfg, dict) or cfg['language'] not in ('en', 'zh')
                        or not _text(cfg['location'], 32000) or
                        not (cfg['uid'] == '' or _identifier(cfg['uid']))):
                    raise ValueError(BAD_SETTINGS)
            except (ValueError, KeyError, RecursionError):
                raise ValueError(BAD_SETTINGS) from None
        return cfg

    def _save(self, cfg):
        fd, temp = tempfile.mkstemp(dir=self.home, prefix='.peak-settings-')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(cfg, f, ensure_ascii=False)
                f.flush()
                os.fsync(f.fileno())
            _file(self.settings)
            os.replace(temp, self.settings)
        finally:
            Path(temp).unlink(missing_ok=True)

    def _current(self, cfg, *, create=False):
        folder = self._folder(cfg['location'])
        path = folder / DB_NAME
        if not _file(path):
            if cfg['uid'] or folder != self.default or not folder.parent.is_dir():
                raise ValueError(UNAVAILABLE)
            if not create:
                return None
            folder.mkdir(exist_ok=True)
            cfg['uid'] = _stage(path)
            self._save(cfg)
        elif not cfg['uid']:
            with _database(path) as (db, uid):
                _list(db)
            cfg['uid'] = uid
            self._save(cfg)
        return path

    def info(self):
        result = dict(location=str(self.default), language='en', items=[])
        try:
            with _guard(self.home):
                cfg = self._config()
                result.update(language=cfg['language'], location=cfg['location'])
                path = self._current(cfg)
                if path:
                    with _database(path, expected=cfg['uid']) as (db, _):
                        result['items'] = _list(db)
                        stamps={}
                        result['flags78'] = _flags(db,stamps)
                        if stamps:
                            result['revisions78']=stamps
        except ValueError as e:
            result['error'] = str(e)
        return result

    def language(self, value):
        if value not in ('en', 'zh'):
            raise ValueError(BAD_LANGUAGE)
        with _guard(self.home):
            cfg = self._config()
            cfg['language'] = value
            self._save(cfg)
        return self.info()

    def put(self, meta, raw, *, source='', related=''):
        item = _metadata(meta)
        if not isinstance(raw, bytes) or not 0 < len(raw) <= (4*SIZE_LIMIT if source else SIZE_LIMIT):
            raise ValueError(BAD_SIZE)
        digest = hashlib.sha256(raw).hexdigest()
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg, create=True)
            with _database(path, writable=True, expected=cfg['uid']) as (db, _):
                found = db.execute('SELECT ' + _FIELDS + ' FROM items WHERE name=? AND digest=?',
                                   (item['name'], digest)).fetchone()
                if not found and source:
                    found = db.execute(
                        'SELECT '+_FIELDS+' FROM items WHERE name=? AND '
                        '(digest=? OR id IN (SELECT id FROM origins WHERE source=?))',
                        (item['name'],source,source)).fetchone()
                if found:
                    item = dict(found,duplicate78=True)
                    if related:
                        db.execute('INSERT OR REPLACE INTO origins VALUES (?,?,?)',(item['id'],source,related))
                    alias=db.execute('SELECT alias FROM views WHERE id=?',(item['id'],)).fetchone()
                    if alias:
                        item['alias78']=alias[0]
                    return item
                if not db.execute('SELECT 1 FROM content WHERE digest=?', (digest,)).fetchone():
                    db.execute('INSERT INTO content VALUES (?,?)', (digest, raw))
                item['id'] = secrets.token_hex(16)
                db.execute('INSERT INTO items VALUES (:id,:name,:relative,:month,:day,:folder,:digest)',
                           dict(item, digest=digest))
                if source:
                    db.execute('INSERT INTO origins VALUES (?,?,?)',(item['id'],source,related))
                return item

    def read(self, id):
        if not _identifier(id):
            raise ValueError(NOT_FOUND)
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                raise ValueError(NOT_FOUND)
            with _database(path, expected=cfg['uid']) as (db, _):
                row = db.execute('SELECT digest,raw FROM items JOIN content USING(digest) WHERE id=?',
                                 (id,)).fetchone()
        if not row:
            raise ValueError(NOT_FOUND)
        if not isinstance(row[1], bytes) or hashlib.sha256(row[1]).hexdigest() != row[0]:
            raise ValueError(INVALID)
        return row[1]

    def _detach(self, cfg, paths, external):
        if external:
            raise ValueError(BAD_ENTRY)

    @contextmanager
    def _edit_transaction(self, path, cfg):
        before=cfg.copy()
        try:
            with _database(path,writable=True,expected=cfg['uid']) as (db,_):
                yield db
                if cfg!=before:
                    self._save(cfg)
        except BaseException:
            if cfg!=before and self._config()!=before:
                self._save(before)
            raise

    def manage(self, action, ids, *, name='', destination=None, external=None, favorite=None, date_reader=None):
        if action not in ('rename','copy','move','favorite','trash','restore','purge') or not isinstance(ids,list) or not ids:
            raise ValueError(BAD_ENTRY)
        ext = external or {}
        if (not all(_identifier(k) or isinstance(k,str) and k in ext for k in ids)
                or len(set(ids))!=len(ids) or action in ('rename','favorite') and len(ids)!=1
                or action=='favorite' and type(favorite) is not bool
                or action=='move' and (ext or not destination)):
            raise ValueError(BAD_ENTRY)
        if action=='rename' and (not _text(name,120) or not name.strip() or name.endswith(('.', ' '))
                                 or re.search(r'[\\/:*?"<>|\x7f]',name)):
            raise ValueError(BAD_ENTRY)
        if destination is not None:
            if not isinstance(destination,dict):
                raise ValueError(BAD_ENTRY)
            dest = _metadata(dict(name='result.csv',month=destination.get('month'),folder=destination.get('folder')))
            if bool(dest['month'])==bool(dest['folder']):
                raise ValueError(BAD_ENTRY)
        with _guard(self.home):
            cfg=self._config()
            path=self._current(cfg,create=bool(ext))
            if not path:
                raise ValueError(NOT_FOUND)
            with self._edit_transaction(path,cfg) as db:
                records=[]
                for key in ids:
                    if key in ext:
                        record=dict(ext[key])
                    else:
                        found=db.execute('SELECT i.*,o.source,o.related FROM items i LEFT JOIN origins o USING(id) WHERE i.id=?',(key,)).fetchone()
                        if not found:
                            raise ValueError(NOT_FOUND)
                        record=dict(found)
                    records.append(record)
                _organize(db,action,ids,favorite,ext)
                if action in ('favorite','trash','restore'):
                    return {'ids':ids}
                if action=='purge':
                    targets=set(ids)
                    removed=set(targets)
                    for row in db.execute("SELECT id FROM views WHERE id LIKE 'compare:%'"):
                        if targets.intersection(row[0][8:].split(',')):
                            removed.add(row[0])
                    db.executemany('DELETE FROM views WHERE id=?',((k,) for k in removed))
                    db.executemany('DELETE FROM items WHERE id=?',((k,) for k in ids))
                    db.executemany('DELETE FROM content WHERE digest=? AND NOT EXISTS (SELECT 1 FROM items WHERE digest=?)',
                                   ((r['digest'],r['digest']) for r in records if r.get('digest')))
                    links={r['related'] for r in records if r.get('related')}
                    if links:
                        still_linked={v.casefold() for v, in db.execute("SELECT DISTINCT related FROM origins WHERE related<>''")}
                        self._detach(cfg,{p for p in links if p.casefold() not in still_linked},ext)
                    return {'ids':ids}
                new_ids=[]
                if action=='copy':
                    occupied={n.casefold() for row in db.execute('SELECT i.name,v.alias FROM items i LEFT JOIN views v USING(id)')
                              for n in (Path(row[0]).stem,row[1]) if n}
                for r in records:
                    key=r['id']
                    if destination is not None:
                        if dest['month']!=r['month']:
                            day=date_reader(r['relative'])[1] if date_reader else ''
                            r['day']=day if day and day[:6]==dest['month'] else ''
                        r.update(month=dest['month'],folder=dest['folder'])
                    if action=='move':
                        db.execute('UPDATE items SET month=:month,day=:day,folder=:folder WHERE id=:id',r)
                        new_ids.append(key)
                        continue
                    row=db.execute('SELECT * FROM views WHERE id=?',(key,)).fetchone()
                    payload=decode_view(row) if row and (key not in ext or row['source']==r['source']) else {}
                    source=r['source'] if key in ext else (row['source'] if row else '')
                    alias=name.strip()
                    if action=='copy':
                        stem=payload.get('alias78') or Path(r['name']).stem
                        suffix=Path(r['name']).suffix
                        n=2
                        while True:
                            serial=' ('+str(n)+')'
                            alias=stem[:120-len(serial)].rstrip()+serial
                            if alias.casefold() not in occupied:
                                break
                            n+=1
                        occupied.add(alias.casefold())
                        newname=alias+suffix
                        if key in ext:
                            db.execute('INSERT OR IGNORE INTO content VALUES (?,?)',(r['digest'],r['data']))
                        key=secrets.token_hex(16)
                        r.update(id=key,name=newname,relative=r['relative'][:-len(r['name'])]+newname)
                        _metadata(r)
                        db.execute('INSERT INTO items VALUES (:id,:name,:relative,:month,:day,:folder,:digest)',r)
                        if r.get('source'):
                            db.execute('INSERT INTO origins VALUES (?,?,?)',(key,r['source'],r.get('related') or ''))
                        source=''
                    payload['alias78']=alias
                    raw=json.dumps(payload,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
                    if len(raw)>MAX_VIEW:
                        raise ValueError('Layout too large.')
                    packed=zlib.compress(raw,3)
                    db.execute('INSERT OR REPLACE INTO views VALUES (?,?,?,?,?)',
                               (key,source,alias,packed,hashlib.sha256(packed).hexdigest()))
                    new_ids.append(key)
                return {'ids':new_ids}

    def remove(self, id):
        self.manage('trash',[id])
        return {'removed':id}

    def relocate(self, directory):
        with _guard(self.home):
            cfg = self._config()
            folder = self._folder(directory)
            if not folder.is_dir():
                raise ValueError(BAD_DIRECTORY)
            target = folder / DB_NAME
            old = Path(cfg['location']) / DB_NAME
            if _file(target):
                with _database(target) as (db, uid):
                    _check(db)
                action = 'unchanged' if old == target and cfg['uid'] == uid else 'opened'
            else:
                if old == target and cfg['uid']:
                    raise ValueError(UNAVAILABLE)
                source = None
                if old != target and _file(old):
                    path = self._current(cfg)
                    source = path, cfg['uid']
                uid = _stage(target, source)
                action = 'copied' if source else 'created'
            cfg.update(uid=uid, location=str(folder))
            self._save(cfg)
        return dict(self.info(), action=action)


    def _view(self, key, source=''):
        validate_key(key)
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                return {}, ''
            with _database(path, expected=cfg['uid']) as (db, _):
                if legacy(db):
                    return {}, ''
                row = db.execute('SELECT * FROM views WHERE id=?', (key,)).fetchone()
        if not row:
            return {}, ''
        version = row['revision']
        if source and row['source'] and row['source'] != source:
            return {'notice':'CSV 内容已变更，未使用旧布局。'}, version
        return decode_view(row), version

    def view(self, key, source=''):
        return self._view(key, source)[0]

    def save_view(self, key, changes, source='', expected=None):
        validate_key(key)
        if not ('layout' in changes or 'name' in changes):
            raise ValueError(BAD_ENTRY)
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg, create=True)
            with _database(path, writable=True, expected=cfg['uid']) as (db, _):
                for item in key[8:].split(',') if key.startswith('compare:') else [key]:
                    if len(item)==32 and not db.execute('SELECT 1 FROM items WHERE id=?',(item,)).fetchone():
                        raise ValueError(NOT_FOUND)
                row = db.execute('SELECT * FROM views WHERE id=?', (key,)).fetchone()
                if expected is not None and expected != (row['revision'] if row else ''):
                    raise ValueError('Layout changed in another window. Reopen the result.')
                before = decode_view(row) if row and row['source']==source else {}
                alias = changes.get('name', before.get('alias78',''))
                if not _text(alias,120) or re.search(r'[\\/:*?"<>|]',alias):
                    raise ValueError(BAD_ENTRY)
                payload = changes.get('layout', before)
                if not isinstance(payload,dict) or (not key.startswith('compare:') and 'layout' in changes
                        and not isinstance(payload.get('state'),dict)):
                    raise ValueError(BAD_ENTRY)
                payload = {**payload,'alias78':alias.strip()}
                raw = json.dumps(payload,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
                if len(raw)>MAX_VIEW:
                    raise ValueError('Layout too large.')
                packed = zlib.compress(raw,3)
                revision = hashlib.sha256(packed).hexdigest()
                if row and row['source']==source and row['revision']==revision and row['layout']==packed:
                    return dict(alias78=alias.strip(),revision=revision)
                db.execute('INSERT OR REPLACE INTO views VALUES (?,?,?,?,?)',
                           (key,source,alias.strip(),packed,revision))
                return dict(alias78=alias.strip(),revision=revision)

    def registered(self, key):
        if not _identifier(key):
            raise ValueError(NOT_FOUND)
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                raise ValueError(NOT_FOUND)
            with _database(path, expected=cfg['uid']) as (db, _):
                row = db.execute('SELECT '+_FIELDS+' FROM items WHERE id=?',(key,)).fetchone()
                if not row:
                    raise ValueError(NOT_FOUND)
                return dict(row)

    def labels(self, keys, *, with_source=False):
        result = {}
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                return result
            with _database(path, expected=cfg['uid']) as (db, _):
                if not legacy(db):
                    wanted=set(keys)
                    for k,alias,source in db.execute("SELECT id,alias,source FROM views WHERE alias<>''"):
                        if k in wanted:
                            result[k]=(alias,source) if with_source else alias
        return result

    def find_import(self, meta, source):
        name = _metadata(meta)['name']
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                return
            with _database(path, expected=cfg['uid']) as (db, _):
                old = legacy(db)
                table = 'items' if old else 'items LEFT JOIN origins USING(id)'
                same = 'digest=:sha' if old else '(origins.source=:sha OR digest=:sha)'
                row = db.execute('SELECT ' + _FIELDS + ' FROM ' + table +
                                 ' WHERE name=:name COLLATE NOCASE AND ' + same,
                                 {'name':name, 'sha':source}).fetchone()
                if row:
                    result = dict(row, duplicate78=True)
                    if not old:
                        saved = db.execute('SELECT alias FROM views WHERE id=?',(row['id'],)).fetchone()
                        if saved:
                            result['alias78'] = saved[0]
                    return result
