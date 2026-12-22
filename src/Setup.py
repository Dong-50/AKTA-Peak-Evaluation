"""Build a per-user Windows installer. --test uses isolated folders and no registry keys."""
from pathlib import Path
import argparse, hashlib, os, re, shutil, subprocess, tempfile, zipfile

SOURCE=Path(__file__).with_suffix('.cs')
APP='AKTA Peak Evaluation'
ICON='AKTA-evaluation.ico'
CSC=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
MANIFEST="""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
 <assemblyIdentity name="AKTA.PeakEvaluation.Setup" version="1.0.0.0" processorArchitecture="amd64" type="win32"/>
 <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security>
   <requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges>
 </security></trustInfo>
 <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
   <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware>
 </windowsSettings></application>
 <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application>
  <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
 </application></compatibility>
</assembly>"""

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def build(base,stage,isolated=False):
    base=Path(base).resolve()
    stage=Path(stage).resolve()
    stage.mkdir(parents=True,exist_ok=True)
    app=base/'Peak.exe'
    ico=base/'payload/app'/ICON
    checksum=base/'files.sha256'
    package=base/'bundle.zip'
    tag=sha(package)[:20]
    manifest={}
    for row in checksum.read_text(encoding='utf8').splitlines():
        name=row[66:]
        if (not re.fullmatch(r'[a-f0-9]{64}  [^:\\]+',row)
                or any(part in ('','.','..') for part in name.split('/'))
                or name.casefold() in manifest):
            raise ValueError('Invalid or duplicate file in manifest: '+name)
        manifest[name.casefold()]=row[:64]
    web={'app/microsoft.web.webview2.core.dll','app/microsoft.web.webview2.winforms.dll',
         'app/webview2loader.dll','app/license.txt','app/notice.txt'}
    if not web.issubset(manifest) or 'runtime/python314._pth' not in manifest:
        raise ValueError('Runtime dependencies missing from check file')
    own={name:sha256 for name,sha256 in manifest.items() if not name.startswith('runtime/') and name not in web}
    with zipfile.ZipFile(package) as z:
        for entry in z.infolist():
            name=entry.filename.casefold()
            if name not in own or name.endswith(('.dll','.pyd','.whl','.nupkg','.exe')):
                raise ValueError('Unexpected file in application bundle: '+name)
            if hashlib.sha256(z.read(entry)).hexdigest()!=own.pop(name):
                raise ValueError('Bundle checksum mismatch: '+name)
    if own:
        raise ValueError('File missing from application bundle: '+next(iter(own)))
    code=SOURCE.read_text(encoding='utf-8-sig').replace('__PACKAGE__',tag)
    if isolated:
        code=code.replace('__TEST_ROOT__',str(stage))
    if tag not in (base/'Bundle.cs').read_text(encoding='utf-8-sig'):
        raise ValueError('Package ID does not match launcher')
    (stage/'install.manifest').write_text(MANIFEST,encoding='utf8')
    flags=[str(CSC),'/nologo','/optimize+','/codepage:65001','/platform:x64',
           '/reference:System.dll,System.Core.dll,System.Windows.Forms.dll,System.Drawing.dll,Microsoft.CSharp.dll,System.IO.Compression.dll',
           '/resource:'+str(checksum)+',files.sha256',
           '/win32manifest:install.manifest','/win32icon:'+str(ico)]
    flags+=['/define:ISOLATED','/target:exe'] if isolated else ['/target:winexe']
    def compile_(src,out,*extra):
        (stage/'main.cs').write_text(src,encoding='utf-8')
        subprocess.run(flags+list(extra)+['/out:'+out,'main.cs',str(base/'Bundle.cs')],cwd=stage,check=True)
    compile_(code,'Uninstall.exe','/define:REMOVE')
    code=code.replace('__APP_HASH__',sha(app)).replace('__REMOVE_HASH__',sha(stage/'Uninstall.exe'))
    compile_(code,'Setup.exe','/resource:'+str(app)+',AppHash','/resource:Uninstall.exe,RemoveHash',
             '/resource:'+str(package)+',bundle.zip')
    data=(stage/'Setup.exe').read_bytes()
    if any(item.read_bytes() not in data for item in [package,checksum,app,stage/'Uninstall.exe']):
        raise RuntimeError('Installer resources do not match the inputs')
    if not isolated and any(str(folder).encode(charset) in data
                            for folder in [stage,base,SOURCE.resolve().parent]
                            for charset in ['utf8','utf-16-le']):
        raise RuntimeError('Build directory in installer')
    print('PASS embedded executable and uninstaller match inputs, isolated =',isolated,flush=True)

def check(base,sandbox=None):
    if sandbox is None:
        with tempfile.TemporaryDirectory(prefix='PeakSetupTest-') as folder:
            stage=Path(folder).resolve()
            build(base,stage,True)
            return check(base,stage)
    base=Path(base).resolve()
    sandbox=Path(sandbox).resolve()
    desktop=sandbox/'Desktop'
    desktop.mkdir()
    personal=desktop/(APP+'.lnk')
    personal.write_bytes(b'existing shortcut')
    root=sandbox/'Sample 用户'
    app=root/(APP+'.exe')
    test_reg=sandbox/'Uninstall.values'
    setup=sandbox/'Setup.exe'
    def run_installer(success=True):
        p=subprocess.run([setup,root.name],cwd=sandbox,capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
        if (p.returncode==0)!=success:raise RuntimeError(p)
        return p.stdout
    output=run_installer()
    assert all(name in output for name in [b'CPython',b'NumPy',b'orjson',b'WebView2 SDK'])
    other=desktop/(APP+' 1.0.lnk')
    assert other.exists() and personal.read_bytes()==b'existing shortcut'
    assert sha(app)==sha(base/'Peak.exe')
    assert (root/'Library').is_dir() and test_reg.is_file()
    print('PASS custom folder, Library, shortcut collision and installed SHA256',sha(app),flush=True)
    item=root/'Library'/'synthetic.txt'
    item.write_text('example')
    stranger=root/'unrelated.txt'
    stranger.write_text('keep')
    tag=sha(base/'bundle.zip')[:20]
    runtime=root/'Program'/tag
    count=0
    for row in (base/'files.sha256').read_text(encoding='utf8').splitlines():
        name=row[66:]
        matches=[path/name for path in [runtime/'core',runtime/'shell'] if (path/name).is_file()]
        assert len(matches)==1 and sha(matches[0])==row[:64],name
        count+=1
    print('PASS verified',count,'files against the full manifest',flush=True)
    unknown=runtime/'unknown.txt'
    unknown.write_text('keep')
    reinstall=run_installer()
    assert b'CPython' not in reinstall
    assert len(list(desktop.glob('*.lnk')))==2
    probe=runtime/'core/runtime/python314._pth'
    original=probe.read_bytes()
    assert original==b'python314.zip\n.\n..\n'
    probe.write_bytes(b'invalid')
    run_installer(False)
    assert probe.read_bytes()==b'invalid'
    probe.write_bytes(original)
    print('PASS runtime integrity check and no overwrite on mismatch',flush=True)
    app.write_bytes(b'mock changed executable')
    run_installer(False)
    assert app.read_bytes()==b'mock changed executable'
    test_reg.write_text(test_reg.read_text(encoding='utf8').replace(sha(base/'Peak.exe'),sha(app)),encoding='utf8')
    run_installer()
    assert sha(app)==sha(base/'Peak.exe')
    assert item.read_text()=='example'
    print('PASS reinstall, foreign binary protection and upgrade',flush=True)
    subprocess.run([sandbox/'Uninstall.exe'],cwd=sandbox,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
    assert not any(p.exists() for p in [app,root/'Uninstall.exe',other,test_reg,runtime/'core/NOTICE.txt',runtime/'shell/app/AKTA-evaluation.ico'])
    assert not (runtime/'core').exists() and not (runtime/'shell').exists()
    assert item.read_text()=='example' and unknown.read_text()=='keep' and stranger.read_text()=='keep'
    assert personal.read_bytes()==b'existing shortcut'
    print('PASS isolated uninstall, personal shortcut and library retained, unknown files kept',flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('base',type=Path)
    parser.add_argument('--test',action='store_true')
    args=parser.parse_args()
    base=args.base.resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix='PeakSetup-') as folder:
        temp=Path(folder).resolve()
        build(base,temp)
        if args.test:
            sandbox=temp/'isolated'
            sandbox.mkdir()
            build(base,sandbox,True)
            check(base,sandbox)
        else:
            target=base/'Setup.exe'
            shutil.copyfile(temp/'Setup.exe',target)
            assert sha(target)==sha(temp/'Setup.exe')
            print('Setup.exe',target.stat().st_size,'SHA256',sha(target))

if __name__=='__main__':
    main()
