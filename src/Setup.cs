using System;
using System.IO.Compression;
using System.Net;
using System.Threading.Tasks;
using System.IO;
using System.Reflection;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;
using System.Globalization;
using Microsoft.Win32;

[assembly:AssemblyProduct("AKTA Peak Evaluation")]
[assembly:AssemblyVersion("1.0.0.0")]
[assembly:AssemblyInformationalVersion("1.0")]
#if REMOVE
[assembly:AssemblyTitle("Uninstall AKTA Peak Evaluation")]
#else
[assembly:AssemblyTitle("AKTA Peak Evaluation Setup")]
#endif

static class Package
{
    public const string Title="AKTA Peak Evaluation";
    const string App=Title+".exe", Remove="Uninstall.exe", Owner="AKTA.PeakEvaluation.User.1";
    const string Reg=@"Software\Microsoft\Windows\CurrentVersion\Uninstall\AKTA.PeakEvaluation.User";
    public static bool Chinese=CultureInfo.CurrentUICulture.TwoLetterISOLanguageName=="zh";
    public static string L(string en,string zh){return Chinese?zh:en;}
    public static string Self {get{return Assembly.GetExecutingAssembly().Location;}}
    static readonly string[] Keys={"Owner","InstallLocation","AppHash","RemoveHash","LinkName","LinkHash","DisplayName","DisplayVersion","DisplayIcon","UninstallString","NoModify","NoRepair","UILanguage"};
#if ISOLATED
    static readonly string Sandbox=@"__TEST_ROOT__";
    public static string Desktop=Path.Combine(Sandbox,"Desktop");
    public static string Default=Path.Combine(Sandbox,"LocalAppData",Title);
    static readonly string TestReg=Path.Combine(Sandbox,"Uninstall.values");
#else
    public static string Desktop=Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    public static string Default=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),Title);
#endif

    public static bool Same(string a,string b){return string.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
    static Exception Conflict(){return new IOException(L("An existing file belongs to another installation. Choose a different folder.","此位置已有其他程序文件，请更换安装目录。"));}
    static Exception Invalid(){return new InvalidDataException(L("The package or installation record could not be verified.","无法验证安装包或安装记录。"));}
    public static string Hash(string path)
    {
        using(var h=SHA256.Create())
        using(var input=File.OpenRead(path))
            return BitConverter.ToString(h.ComputeHash(input)).Replace("-","").ToLowerInvariant();
    }
    public static bool Exists(string p){return Directory.Exists(p)||File.Exists(p);}
    static void Direct(string path)
    {
        if(Exists(path)&&(File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0)throw Conflict();
    }
    static bool Owned(string path,string sha)
    {
        if(string.IsNullOrEmpty(sha)||!File.Exists(path))return false;
        Direct(path);
        return Hash(path)==sha;
    }
    static void Erase(string path,string sha){if(Owned(path,sha))File.Delete(path);}
    static void Empty(string path)
    {
        try { if(Directory.Exists(path)){Direct(path);Directory.Delete(path,false);} }
        catch(IOException){}catch(UnauthorizedAccessException){}
    }

    public static string Folder(string text)
    {
        string value=text.Trim().Trim('"').Replace('/','\\');
        if(value.Length<4||value[1]!=':'||value[2]!='\\')
            throw new ArgumentException(L("Select a folder on a local drive.","请选择本机磁盘中的文件夹。"));
        string dir=Path.GetFullPath(value).TrimEnd('\\');
        if(dir.Length<4||dir.Length>130)
            throw new ArgumentException(L("Choose a shorter folder path (up to 130 characters).","请选择长度不超过 130 个字符的文件夹路径。"));
#if ISOLATED
        if(!dir.StartsWith(Sandbox+"\\",StringComparison.OrdinalIgnoreCase))throw Invalid();
#endif
        Direct(dir);
        return dir;
    }

    public static Dictionary<string,string> State()
    {
        var s=new Dictionary<string,string>();
#if ISOLATED
        if(!File.Exists(TestReg))return null;
        foreach(var line in File.ReadAllLines(TestReg))
        {
            int i=line.IndexOf('=');
            s[line.Substring(0,i)]=line.Substring(i+1);
        }
#else
        using(var r=Registry.CurrentUser.OpenSubKey(Reg))
        {
            if(r==null)return null;
            foreach(string k in Keys)s[k]=(r.GetValue(k)??"").ToString();
        }
#endif
        if(s["Owner"]!=Owner||!Same(Folder(s["InstallLocation"]),s["InstallLocation"]))throw Invalid();
        string leaf=s["LinkName"];
        if(leaf!=Path.GetFileName(leaf)||!leaf.StartsWith(Title,StringComparison.Ordinal)||!leaf.EndsWith(".lnk",StringComparison.OrdinalIgnoreCase))throw Invalid();
        return s;
    }
    static void Record(Dictionary<string,string> s)
    {
#if ISOLATED
        if(s==null){if(File.Exists(TestReg))File.Delete(TestReg);return;}
        var lines=new List<string>();
        foreach(string k in Keys)lines.Add(k+"="+s[k]);
        File.WriteAllLines(TestReg,lines);
#else
        if(s==null)
        {
            using(var r=Registry.CurrentUser.OpenSubKey(Reg,true))
            {
                if(r==null||!Owner.Equals(r.GetValue("Owner")))return;
                foreach(string k in Keys)r.DeleteValue(k,false);
                if(r.ValueCount!=0||r.SubKeyCount!=0)return;
            }
            Registry.CurrentUser.DeleteSubKey(Reg,false);
            return;
        }
        using(var r=Registry.CurrentUser.CreateSubKey(Reg))
        {
            if(!Owner.Equals(r.GetValue("Owner",Owner)))throw Conflict();
            foreach(string k in Keys)
                if(k=="NoModify"||k=="NoRepair")r.SetValue(k,1,RegistryValueKind.DWord);
                else r.SetValue(k,s[k],RegistryValueKind.String);
        }
#endif
    }

#if !REMOVE
    static readonly string[,] Sources={
        {"CPython", "https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip",
            "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"},
        {"NumPy", "https://files.pythonhosted.org/packages/74/e2/494516771374b43060c1b778b371cba53d576abd3aee1275eecd73896e3b/numpy-2.5.5-cp314-cp314-win_amd64.whl",
            "20145b11776d2f7570cd61351b156a51d3a341822282095baa819d87272bc710"},
        {"orjson", "https://files.pythonhosted.org/packages/ad/ea/cf257fc8a7f4b18f5677c22b3a9673a1b51d4b7161f25177ed389b76560e/orjson-3.13.0-cp314-cp314-win_amd64.whl",
            "6adcaa85d79977659a448b4123a88eb33511a11ed2db243535ad7ea88a6668e0"},
        {"WebView2 SDK", "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg",
            "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74"}
    };
    static readonly Dictionary<string,string> WebFiles=new Dictionary<string,string>{
        {"lib/net462/Microsoft.Web.WebView2.Core.dll","app/Microsoft.Web.WebView2.Core.dll"},
        {"lib/net462/Microsoft.Web.WebView2.WinForms.dll","app/Microsoft.Web.WebView2.WinForms.dll"},
        {"runtimes/win-x64/native/WebView2Loader.dll","app/WebView2Loader.dll"},
        {"LICENSE.txt","app/LICENSE.txt"},
        {"NOTICE.txt","app/NOTICE.txt"}
    };
    static Stream Download(int index)
    {
        var source=new Uri(Sources[index,1]);
        for(int attempt=0;;attempt++)
        {
            try
            {
                var request=(HttpWebRequest)WebRequest.Create(source);
                request.Timeout=45000;
                request.ReadWriteTimeout=45000;
                request.AllowAutoRedirect=false;
                request.UserAgent="AKTA-Peak-Evaluation-Setup/1.0";
                using(var response=(HttpWebResponse)request.GetResponse())
                using(var input=response.GetResponseStream())
                {
                    if(response.StatusCode!=HttpStatusCode.OK)throw Invalid();
                    var data=new MemoryStream();
                    var block=new byte[65536];
                    int n;
                    while((n=input.Read(block,0,block.Length))>0)
                    {
                        if(data.Length+n>64*1024*1024)throw Invalid();
                        data.Write(block,0,n);
                    }
                    data.Position=0;
                    using(var hash=SHA256.Create())
                        if(!Same(Sources[index,2],BitConverter.ToString(hash.ComputeHash(data)).Replace("-","")))
                            throw new InvalidDataException(L("Checksum mismatch for ","校验未通过 ")+Sources[index,0]);
                    data.Position=0;
                    return data;
                }
            }
            catch(WebException ex)
            {
                if(ex.Response!=null)ex.Response.Dispose();
                if(attempt>=2)
                    throw new IOException(L("Could not download ","下载失败 ")+Sources[index,0]+" ("+source.Host+"). "+ex.Message);
                Thread.Sleep(750*(attempt+1));
            }
        }
    }
    static void Unpack(Stream data,int index,string root,Dictionary<string,string> expected,List<string> created)
    {
        using(var archive=new ZipArchive(data,ZipArchiveMode.Read))
        foreach(var entry in archive.Entries)
        {
            string name=entry.FullName;
            if(index==3)
            {
                if(!WebFiles.TryGetValue(name,out name))continue;
            }
            else if(index>=0)name="runtime/"+name;
            if(!expected.ContainsKey(name))
            {
                if(index<0)throw Invalid();
                continue;
            }
            string kind=Bundle78.IsShell(name)?"shell":"core";
            string path=Path.GetFullPath(Path.Combine(root,kind,name.Replace('/','\\')));
            if(!path.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase)||name.Contains(":"))throw Invalid();
            string parent=Path.GetDirectoryName(path);
            Direct(Directory.CreateDirectory(parent).FullName);
            using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            {
                created.Add(path);
                if(name=="runtime/python314._pth")
                {
                    byte[] cfg=System.Text.Encoding.ASCII.GetBytes("python314.zip\n.\n..\n");
                    output.Write(cfg,0,cfg.Length);
                }
                else using(var input=entry.Open())input.CopyTo(output);
            }
            expected.Remove(name);
        }
    }
    static void CleanStage(string root,List<string> created)
    {
        foreach(var path in created)
        {
            if(File.Exists(path))File.Delete(path);
            for(string d=Path.GetDirectoryName(path);!Same(d,root);d=Path.GetDirectoryName(d))Empty(d);
        }
        Empty(root);
    }
    static bool Provision(string dir,string stage,Action<string> report)
    {
        string parent=Directory.CreateDirectory(Path.Combine(dir,"Program")).FullName;
        string root=Path.Combine(parent,"__PACKAGE__");
        Direct(parent);
        Direct(root);
        var core=Bundle78.Manifest(false);
        var shell=Bundle78.Manifest(true);
        if(Directory.Exists(root))
        {
            Bundle78.Check(Path.Combine(root,"core"),core);
            Bundle78.Check(Path.Combine(root,"shell"),shell);
            return false;
        }
        var files=new Dictionary<string,string>(core,StringComparer.Ordinal);
        foreach(var pair in shell)files.Add(pair.Key,pair.Value);
        var created=new List<string>();
        string tmp=Path.Combine(stage,"payload");
        Direct(Directory.CreateDirectory(tmp).FullName);
        try
        {
            using(var bundle=Assembly.GetExecutingAssembly().GetManifestResourceStream("bundle.zip"))
                Unpack(bundle,-1,tmp,files,created);
            ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
            for(int i=0;i<Sources.GetLength(0);i++)
            {
                report(L("Downloading ","正在下载 ")+Sources[i,0]+" ("+(i+1)+"/4)");
                using(var data=Download(i))Unpack(data,i,tmp,files,created);
            }
            if(files.Count!=0)throw new InvalidDataException(L("Missing component ","缺少组件 ")+new List<string>(files.Keys)[0]);
            report(L("Verifying files…","正在校验程序文件…"));
            Bundle78.Check(Path.Combine(tmp,"core"),core);
            Bundle78.Check(Path.Combine(tmp,"shell"),shell);
            Directory.Move(tmp,root);
            return true;
        }
        catch
        {
            CleanStage(tmp,created);
            Empty(parent);
            throw;
        }
    }
    static void Extract(string key,string path,string expected)
    {
        using(var source=Assembly.GetExecutingAssembly().GetManifestResourceStream(key))
        using(var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None))
        {
            if(source==null)throw Invalid();
            source.CopyTo(output);
        }
        if(!Owned(path,expected))throw Invalid();
    }
    static string AvailableName(int i)
    {
        return Title+(i==0?"":i==1?" 1.0":" 1.0 ("+i+")")+".lnk";
    }
    static string Link(string dir,Dictionary<string,string> previous,out string linkHash,out bool made)
    {
        made=false;
        if(!Directory.Exists(Desktop))throw new DirectoryNotFoundException(Desktop);
        if(previous!=null&&Owned(Path.Combine(Desktop,previous["LinkName"]),previous["LinkHash"]))
        {
            linkHash=previous["LinkHash"];
            return previous["LinkName"];
        }
        string scratch=Path.Combine(Desktop,Guid.NewGuid().ToString("N")+".lnk");
        string target=Path.Combine(dir,App);
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
        try
        {
            dynamic lnk=shell.CreateShortcut(scratch);
            try
            {
                lnk.TargetPath=target;
                lnk.WorkingDirectory=dir;
                lnk.Description=Title;
                lnk.IconLocation=target+",0";
                lnk.Save();
            }
            finally {Marshal.FinalReleaseComObject(lnk);}
            linkHash=Hash(scratch);
            for(int i=0;i<1000;i++)
            {
                string leaf=AvailableName(i),path=Path.Combine(Desktop,leaf);
                if(Exists(path))continue;
                File.Move(scratch,path);
                made=true;
                return leaf;
            }
            throw Conflict();
        }
        finally
        {
            Marshal.FinalReleaseComObject(shell);
            if(File.Exists(scratch))File.Delete(scratch);
        }
    }

    public static string Install(string text,Action<string> report)
    {
        var old=State();
        string dir=Folder(text);
        if(old!=null&&!Same(dir,old["InstallLocation"]))
            throw new InvalidOperationException(L("Uninstall the previous version before changing folders. Your Library will be kept.","如需更改安装位置，请先卸载旧版。资料库将保留。"));
        Directory.CreateDirectory(dir);
        Direct(dir);
        string library=Path.Combine(dir,"Library");
        Direct(library);
        Direct(Path.Combine(dir,"Program"));
        Direct(Path.Combine(dir,"Browser"));
        string[] files={App,Remove}, fields={"AppHash","RemoveHash"};
        string[] digest={"__APP_HASH__","__REMOVE_HASH__"};
        for(int i=0;i<2;i++)
        {
            var path=Path.Combine(dir,files[i]);
            if(Exists(path)&&(old==null||!Owned(path,old[fields[i]])))throw Conflict();
        }
        string stage=Path.Combine(dir,".setup-"+Guid.NewGuid().ToString("N").Substring(0,16));
        if(Exists(stage))throw Conflict();
        Directory.CreateDirectory(stage);
        var backups=new bool[2];
        var moved=new bool[2];
        bool made=false,started=false,provisioned=false;
        string leaf=null,linkHash=null;
        try
        {
            for(int i=0;i<2;i++)Extract(fields[i],Path.Combine(stage,files[i]),digest[i]);
            provisioned=Provision(dir,stage,report);
            Directory.CreateDirectory(library);
            for(int i=0;i<2;i++)
            {
                string path=Path.Combine(dir,files[i]),tmp=Path.Combine(stage,files[i]);
                if(Exists(path))
                {
                    if(old==null||!Owned(path,old[fields[i]]))throw Conflict();
                    if(old[fields[i]]==digest[i])continue;
                    File.Move(path,tmp+".old");
                    backups[i]=true;
                }
                File.Move(tmp,path);
                moved[i]=true;
            }
            leaf=Link(dir,old,out linkHash,out made);
            var fresh=new Dictionary<string,string>{
                {"Owner",Owner},{"InstallLocation",dir},{"AppHash",digest[0]},{"RemoveHash",digest[1]},
                {"LinkName",leaf},{"LinkHash",linkHash},{"DisplayName",Title},{"DisplayVersion","1.0"},
                {"DisplayIcon","\""+Path.Combine(dir,App)+"\",0"},
                {"UninstallString","\""+Path.Combine(dir,Remove)+"\""},
                {"NoModify","1"},{"NoRepair","1"},{"UILanguage",Chinese?"zh":"en"}
            };
            started=true;
            Record(fresh);
        }
        catch
        {
            if(provisioned)RemoveRuntime(dir);
            if(started)Record(old);
            if(made)Erase(Path.Combine(Desktop,leaf),linkHash);
            for(int i=1;i>=0;i--)
            {
                string path=Path.Combine(dir,files[i]);
                if(moved[i])Erase(path,digest[i]);
                if(backups[i])File.Move(Path.Combine(stage,files[i])+".old",path);
            }
            throw;
        }
        finally
        {
            for(int i=0;i<2;i++)
            {
                string tmp=Path.Combine(stage,files[i]);
                if(File.Exists(tmp))File.Delete(tmp);
            }
            Empty(stage);
        }
        for(int i=0;i<2;i++)if(backups[i])Erase(Path.Combine(stage,files[i])+".old",old[fields[i]]);
        Empty(stage);
        return leaf;
    }
#endif

    static void RemoveRuntime(string dir)
    {
        string parent=Path.Combine(dir,"Program");
        string root=Path.Combine(parent,"__PACKAGE__");
        if(!Directory.Exists(root))return;
        try
        {
            Direct(parent);Direct(root);
            var dirs=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using(var input=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("files.sha256")))
            {
                string row;
                while((row=input.ReadLine())!=null)
                {
                    string name=row.Substring(66);
                    bool shell=Bundle78.IsShell(name);
                    string path=Path.GetFullPath(Path.Combine(root,shell?"shell":"core",name.Replace('/','\\')));
                    if(!path.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase))throw Invalid();
                    string d=Path.GetDirectoryName(path);
                    while(!Same(d,root)){Direct(d);dirs.Add(d);d=Path.GetDirectoryName(d);}
                    Erase(path,row.Substring(0,64));
                }
            }
            var sorted=new List<string>(dirs);
            sorted.Sort((a,b)=>b.Length.CompareTo(a.Length));
            foreach(string d in sorted)Empty(d);
            Empty(root);Empty(parent);
        }
        catch(IOException){}catch(UnauthorizedAccessException){}
    }
#if REMOVE
    public static void Uninstall(string[] args)
    {
        var s=State();
        if(s==null||s["RemoveHash"]!=Hash(Self))throw Invalid();
        Chinese=s["UILanguage"]=="zh";
        string dir=s["InstallLocation"],remove=Path.Combine(dir,Remove);
#if ISOLATED
        if(!Same(Path.GetDirectoryName(Self),Sandbox))throw Invalid();
#else
        if(args.Length==0)
        {
            if(!Same(remove,Self))throw Invalid();
            string msg=L("Uninstall AKTA Peak Evaluation?\n\nYour library will be kept in its current folder.","卸载 AKTA Peak Evaluation？\n\n资料库将保留在当前位置。");
            if(MessageBox.Show(msg,Title,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            string temp=Path.Combine(Path.GetTempPath(),"PeakRemoval-"+Guid.NewGuid().ToString("N")+".exe");
            File.Copy(Self,temp,false);
            if(Hash(temp)!=s["RemoveHash"])throw Invalid();
            Process.Start(new ProcessStartInfo(temp,"--finish "+Process.GetCurrentProcess().Id){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(temp)});
            return;
        }
        int pid;
        if(args.Length!=2||args[0]!="--finish"||!int.TryParse(args[1],out pid)||Same(Self,remove)||
            !Same(Path.GetDirectoryName(Self),Path.GetTempPath().TrimEnd('\\')))throw Invalid();
        try
        {
            using(var previous=Process.GetProcessById(pid))if(!previous.WaitForExit(10000))throw new TimeoutException();
        }
        catch(ArgumentException){}
#endif
        string app=Path.Combine(dir,App);
        if(Exists(app)&&!Owned(app,s["AppHash"]))throw Conflict();
        if(!Owned(remove,s["RemoveHash"]))throw Invalid();
        Erase(app,s["AppHash"]);
        if(!String.IsNullOrEmpty(Desktop))Erase(Path.Combine(Desktop,s["LinkName"]),s["LinkHash"]);
        RemoveRuntime(dir);
        Erase(remove,s["RemoveHash"]);
        Record(null);
#if !ISOLATED
        MessageBox.Show(L("Uninstalled. Your Library was kept.","卸载完成，资料库已保留。"),Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
#endif
    }
#endif

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
#if !ISOLATED
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
#endif
#if REMOVE
            Uninstall(args);
#elif ISOLATED
            Chinese=true;
            Console.WriteLine(Task.Run(()=>Install(Path.Combine(Sandbox,args[0]),Console.WriteLine)).GetAwaiter().GetResult());
#else
            using(var form=new Setup())Application.Run(form);
#endif
            return 0;
        }
        catch(Exception ex)
        {
#if ISOLATED
            Console.Error.WriteLine(ex.GetBaseException().Message);
#else
            MessageBox.Show(ex.GetBaseException().Message,Title,MessageBoxButtons.OK,MessageBoxIcon.Error);
#endif
            return 1;
        }
    }
}

#if !REMOVE
sealed class Setup : Form
{
    Label heading=new Label(), library=new Label(), note=new Label(), result=new Label();
    TextBox folder=new TextBox(), path=new TextBox();
    Button language=new Button(), browse=new Button(), next=new Button(), cancel=new Button();
    bool done,update,busy;
    string link;
    static Color green=Color.FromArgb(0,111,91);
    static string L(string en,string zh){return Package.L(en,zh);}
    readonly float density;
    int Px(int n){return (int)Math.Round(n*density);}
    void Place(Control c,int x,int y,int w,int h)
    {
        c.SetBounds(Px(x),Px(y),Px(w),Px(h));
        Controls.Add(c);
    }
    void PaintButton(Button b,bool primary)
    {
        b.FlatStyle=FlatStyle.Flat;
        b.BackColor=primary?green:Color.White;
        b.ForeColor=primary?Color.White:Color.FromArgb(30,49,51);
        b.FlatAppearance.BorderColor=primary?green:Color.FromArgb(193,205,204);
        b.Cursor=Cursors.Hand;
    }
    public Setup()
    {
        AutoScaleMode=AutoScaleMode.None;
        using(var g=Graphics.FromHwnd(IntPtr.Zero))density=g.DpiX/96F;
        Font=new Font("Microsoft YaHei UI",9F);
        ClientSize=new Size(Px(520),Px(362));
        BackColor=Color.White;
        ForeColor=Color.FromArgb(24,43,46);
        StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog;
        MinimizeBox=MaximizeBox=false;
        Icon=Icon.ExtractAssociatedIcon(Package.Self);
        var image=new PictureBox{Image=Icon.ToBitmap(),SizeMode=PictureBoxSizeMode.Zoom};
        Place(image,24,20,38,38);
        var brand=new Label{Text=Package.Title+"  1.0",Font=new Font(Font.FontFamily,14F,FontStyle.Bold),TextAlign=ContentAlignment.MiddleLeft};
        Place(brand,72,17,343,43);
        Place(language,420,23,76,30);PaintButton(language,false);
        language.ForeColor=green;
        Place(new Panel{BackColor=Color.FromArgb(224,232,230)},0,75,520,1);
        Place(heading,24,93,472,24);
        Place(folder,24,119,369,28);
        Place(browse,403,116,93,30);PaintButton(browse,false);
        Place(library,24,165,472,23);
        path.ReadOnly=true;path.Multiline=true;path.WordWrap=true;path.BorderStyle=BorderStyle.None;path.BackColor=Color.White;path.ForeColor=green;
        Place(path,25,190,470,40);
        note.ForeColor=Color.FromArgb(79,98,101);
        Place(note,24,231,472,61);
        Place(result,24,98,472,52);result.Visible=false;
        Place(new Panel{BackColor=Color.FromArgb(224,232,230)},0,294,520,1);
        Place(cancel,287,310,96,34);PaintButton(cancel,false);
        Place(next,393,310,103,34);PaintButton(next,true);
        AcceptButton=next;CancelButton=cancel;
        var current=Package.State();update=current!=null;
        folder.Text=update?current["InstallLocation"]:Package.Default;
        folder.ReadOnly=update;
        browse.Enabled=!update;
        folder.TextChanged+=(s,e)=>Sync();
        language.Click+=(s,e)=>{Package.Chinese=!Package.Chinese;Sync();};
        browse.Click+=(s,e)=>{
            using(var d=new FolderBrowserDialog {Description=L("Select the installation folder","选择安装目录"),SelectedPath=folder.Text,ShowNewFolderButton=true})
                if(d.ShowDialog(this)==DialogResult.OK)folder.Text=d.SelectedPath;
        };
        cancel.Click+=(s,e)=>Close();
        FormClosing+=(s,e)=>{if(busy)e.Cancel=true;};
        next.Click+=async (s,e)=>{
            if(done){Close();return;}
            busy=true;
            next.Enabled=cancel.Enabled=language.Enabled=browse.Enabled=folder.Enabled=false;
            note.Text=L("Verifying files…","正在校验程序文件…");
            var location=folder.Text;
            IProgress<string> status=new Progress<string>(message=>{if(busy)note.Text=message;});
            try
            {
                link=await Task.Run(()=>Package.Install(location,status.Report));
                folder.Text=Package.Folder(folder.Text);
                done=true;Sync();
            }
            catch(Exception error)
            {
                MessageBox.Show(this,error.GetBaseException().Message,Text,MessageBoxButtons.OK,MessageBoxIcon.Warning);
            }
            finally
            {
                busy=false;
                next.Enabled=cancel.Enabled=language.Enabled=folder.Enabled=true;
                browse.Enabled=!update;
                Sync();
            }
        };
        Sync();
    }
    void Sync()
    {
        Text=Package.Title+L(" Setup"," 安装");
        language.Text=L("中文","English");
        heading.Text=L("Installation folder","安装位置");
        library.Text=L("Default library folder","默认资料库位置");
        path.Text=folder.Text.Trim().Trim('"').TrimEnd('\\','/')+@"\Library";
        browse.Text=L("Browse…","浏览…");
        cancel.Text=L("Cancel","取消");
        next.Text=done?L("Finish","完成"):update?L("Update","更新"):L("Install","安装");
        folder.Visible=browse.Visible=heading.Visible=cancel.Visible=!done;
        result.Visible=done;
        result.Text=L("Installed. Your desktop shortcut is ","安装完成。桌面快捷方式为 ")+link;
        note.Text=done?L("Uninstalling the app keeps your library.","卸载软件时将保留资料库。"):
            update?L("Updating keeps your current library and desktop shortcut.","更新将保留资料库和桌面快捷方式。"):
            L("Downloads CPython, NumPy, orjson and WebView2 SDK files from their official sources. Adds a desktop shortcut.","从官方源下载 CPython、NumPy、orjson 和 WebView2 SDK 组件，并创建桌面快捷方式。");
    }
}
#endif
