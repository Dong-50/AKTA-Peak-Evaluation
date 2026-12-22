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
        if schema != _SCHEMA or db.execute('PRAGMA user_version').fetchone()[0] != 1:
            raise ValueError(INVALID)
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
    return result

def _check(db):
    if (db.execute('PRAGMA integrity_check(1)').fetchone()[0] != 'ok'
            or db.execute('PRAGMA foreign_key_check').fetchone()):
        raise ValueError(INVALID)
    _list(db)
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

    def put(self, meta, raw):
        item = _metadata(meta)
        if not isinstance(raw, bytes) or not 0 < len(raw) <= SIZE_LIMIT:
            raise ValueError(BAD_SIZE)
        digest = hashlib.sha256(raw).hexdigest()
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg, create=True)
            with _database(path, writable=True, expected=cfg['uid']) as (db, _):
                found = db.execute('SELECT ' + _FIELDS + ' FROM items WHERE name=? AND digest=?',
                                   (item['name'], digest)).fetchone()
                if found:
                    return dict(found)
                if not db.execute('SELECT 1 FROM content WHERE digest=?', (digest,)).fetchone():
                    db.execute('INSERT INTO content VALUES (?,?)', (digest, raw))
                item['id'] = secrets.token_hex(16)
                db.execute('INSERT INTO items VALUES (:id,:name,:relative,:month,:day,:folder,:digest)',
                           dict(item, digest=digest))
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

    def remove(self, id):
        if not _identifier(id):
            raise ValueError(NOT_FOUND)
        with _guard(self.home):
            cfg = self._config()
            path = self._current(cfg)
            if not path:
                raise ValueError(NOT_FOUND)
            with _database(path, writable=True, expected=cfg['uid']) as (db, _):
                row = db.execute('SELECT digest FROM items WHERE id=?', (id,)).fetchone()
                if not row:
                    raise ValueError(NOT_FOUND)
                db.execute('DELETE FROM items WHERE id=?', (id,))
                db.execute('DELETE FROM content WHERE digest=? AND NOT EXISTS '
                           '(SELECT 1 FROM items WHERE digest=?)', (row[0], row[0]))
        return {'removed': id}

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

