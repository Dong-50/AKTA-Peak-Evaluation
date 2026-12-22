"""Build a private, isolated Windows x64 runtime from verified upstream archives."""
from pathlib import Path
import hashlib,sys,json,urllib.request,zipfile,shutil
from concurrent.futures import ThreadPoolExecutor

PYTHON='https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip'
SOURCES=[
 (PYTHON,'52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964'),
 ('numpy-2.5.5-cp314-cp314-win_amd64.whl','20145b11776d2f7570cd61351b156a51d3a341822282095baa819d87272bc710'),
 ('orjson-3.13.0-cp314-cp314-win_amd64.whl','6adcaa85d79977659a448b4123a88eb33511a11ed2db243535ad7ea88a6668e0')]
def fetch(cache,pair):
    name,sha=pair
    target=cache/name.split('/')[-1]
    if not target.exists():
        link=name
        if not link.startswith('https:'):
            lib,version=name.split('-')[:2]
            with urllib.request.urlopen('https://pypi.org/pypi/'+lib+'/'+version+'/json',timeout=25) as r:
                info=json.load(r)
            link=next(x['url'] for x in info['urls'] if x['filename']==name and x['digests']['sha256']==sha and not x['yanked'])
            if not link.startswith("https://files.pythonhosted.org/"):raise ValueError(link)
        with urllib.request.urlopen(link,timeout=60) as r:data=r.read()
        if hashlib.sha256(data).hexdigest()!=sha:raise ValueError(name)
        target.write_bytes(data)
    if hashlib.sha256(target.read_bytes()).hexdigest()!=sha:raise ValueError(target.name)
    return target

def prepare(base):
    root=base/'payload'/'runtime'
    root.mkdir(exist_ok=True,parents=True)
    with ThreadPoolExecutor(max_workers=3) as ex:
        archives=list(ex.map(lambda pair:fetch(base,pair), SOURCES))
    for archive in archives:
        with zipfile.ZipFile(archive) as z:
            for name in z.namelist():
                if name.endswith('/') or '/tests/' in name or '/testing/_private/extbuild' in name:continue
                if name in ('pythonw.exe','python.cat','winsound.pyd','_tkinter.pyd'):continue
                if name.startswith(('numpy-2.5.5.data/scripts/','numpy/_pyinstaller/','numpy/distutils/tests/')):continue
                if name.endswith(('.pyi','.pdb')):continue
                if name.startswith('numpy/') and '/random/_examples/' in name:continue
                if '.dist-info/' in name and '/licenses/' not in name and not name.endswith(('/METADATA','LICENSE.txt','LICENSE')):continue
                if name.startswith('numpy/_core/include/') and not 'LICENSE' in name:continue
                path=root/name
                if not path.resolve().is_relative_to(root.resolve()):raise ValueError(name)
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(z.read(name))
        print('Verified',archive.name)
    (root/'python314._pth').write_text('python314.zip\n.\n..\n',encoding='ascii',newline='\n')


