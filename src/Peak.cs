using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("AKTA Peak Evaluation")]
[assembly: AssemblyDescription("Independent offline chromatogram viewer")]
[assembly: AssemblyProduct("AKTA Peak Evaluation")]
[assembly: AssemblyInformationalVersion("1.0")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Launcher
{
    public const string Title = "AKTA Peak Evaluation";
    public static string Root,App;
    public static int ExitCode;
    public static readonly string chooseKey=Guid.NewGuid().ToString("N");
    public static Task<Process> preparing;
    public static bool claimed;

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [STAThread]
    public static int Main(string[] args)
    {
        try
        {
            preparing=Task.Run(()=>StartService());
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch(EntryPointNotFoundException) {}
            AppDomain.CurrentDomain.AssemblyResolve += (sender,e) => {
                string name=new AssemblyName(e.Name).Name;
                if(name!="Microsoft.Web.WebView2.Core" && name!="Microsoft.Web.WebView2.WinForms") return null;
                return Assembly.LoadFrom(Path.Combine(App,name+".dll"));
            };
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            App=Path.Combine(Bundle78.Prepare(true),"app");
            Run();
        }
        catch(Exception e) { Failure(e); }
        finally {
            if(!claimed&&preparing!=null)try {
                using(var unused=preparing.GetAwaiter().GetResult()) {
                    if(!unused.HasExited)unused.Kill();
                }
            } catch(Exception) {}
        }
        return ExitCode;
    }

    static Process StartService()
    {
            Root=Bundle78.Prepare(false);
            var psi=new ProcessStartInfo(Path.Combine(Root,"runtime","python.exe"),@"-I -B -X utf8 app\server.py") {
                WorkingDirectory=Launcher.Root, UseShellExecute=false,
                CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardError=true
            };
            psi.EnvironmentVariables["PEAK_INSTALL_DIR"]=Bundle78.Home;
            psi.EnvironmentVariables["PEAK_PICK_KEY"]=chooseKey;
            psi.EnvironmentVariables["PEAK_VIEW_ONLY"]="0";
            var service=Process.Start(psi);
            service.BeginErrorReadLine();
            return service;
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Run()
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(App);
        using(var form=new Workspace()) Application.Run(form);
    }

    public static void Failure(Exception e)
    {
        ExitCode=1;
        MessageBox.Show("无法打开本地工作台。\r\n"+e.GetBaseException().Message+
            "\r\n请检查 Edge WebView2 运行时与程序文件是否完整。",Title,
            MessageBoxButtons.OK,MessageBoxIcon.Error);
    }
}

sealed class Workspace : Form
{
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd,int msg,IntPtr wp,IntPtr lp);
    readonly WebView2 view=new WebView2();
    readonly Timer moveTimer=new Timer{Interval=15};
    Point dragStart;
    string url;
    Process service;
    bool closing;
    bool ready,checkingClose,allowClose;

    public Workspace()
    {
        Text=Launcher.Title;
        Icon=new System.Drawing.Icon(Path.Combine(Launcher.App,"AKTA-evaluation.ico"),32,32);
        FormBorderStyle=FormBorderStyle.None;
        StartPosition=FormStartPosition.Manual;
        AutoScaleMode=AutoScaleMode.None;
        BackColor=Color.White;
        var r=Screen.FromPoint(Cursor.Position).WorkingArea;
        MinimumSize=new Size(Math.Min(900,r.Width),Math.Min(600,r.Height));
        Bounds=new Rectangle(r.Left+r.Width/10,r.Top+r.Height/10,r.Width*8/10,r.Height*8/10);
        {
            MaximizedBounds=new Rectangle(0,0,r.Width,r.Height);
            WindowState=FormWindowState.Maximized;
        }
        view.Dock=DockStyle.Fill;
        Controls.Add(view);
        moveTimer.Tick+=MoveWindow;
    }



    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            var environment=CoreWebView2Environment.CreateAsync(null,Path.Combine(Bundle78.Home,"Browser"));
            var env=await environment;
            if(closing) return;
            var options=env.CreateCoreWebView2ControllerOptions();
            options.IsInPrivateModeEnabled=true;
            await view.EnsureCoreWebView2Async(env,options);
            if(closing) return;
            service=await Launcher.preparing;
            if(closing)return;
            Launcher.claimed=true;
            var line=service.StandardOutput.ReadLineAsync();
            if(await Task.WhenAny(line,Task.Delay(18000))!=line)
                throw new TimeoutException("本地计算服务启动超时。");
            string address=await line;
            if(closing) return;
            if(address==null || !Regex.IsMatch(address,@"^http://127\.0\.0\.1:[1-9][0-9]{0,4}/[a-f0-9]{40}/$"))
                throw new InvalidDataException("本地服务没有返回有效的回环地址。");
            url=address;
            var web=view.CoreWebView2;
            var cfg=web.Settings;
            cfg.IsStatusBarEnabled=false;
            cfg.AreDefaultContextMenusEnabled=false;
            cfg.AreDevToolsEnabled=false;
            cfg.AreBrowserAcceleratorKeysEnabled=false;
            cfg.IsZoomControlEnabled=false;
            cfg.IsSwipeNavigationEnabled=false;
            cfg.IsWebMessageEnabled=true;
            cfg.AreHostObjectsAllowed=false;
            cfg.IsPasswordAutosaveEnabled=false;
            cfg.IsGeneralAutofillEnabled=false;
            web.NewWindowRequested+=(s,a)=>a.Handled=true;
            web.LaunchingExternalUriScheme+=(s,a)=>a.Cancel=true;
            bool navigated=false;
            web.NavigationStarting+=(s,a)=>{
                if(!Local(a.Uri) || navigated) a.Cancel=true;
                else navigated=true;
            };
            web.FrameNavigationStarting+=(s,a)=>a.Cancel=true;
            web.WebMessageReceived+=MessageFromPage;
            web.DownloadStarting+=SaveDownload;
            web.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
            web.WebResourceRequested+=(s,a)=>{
                string u=a.Request.Uri;
                if(!Local(u) && !LocalBlob(u) && !u.StartsWith("data:",StringComparison.Ordinal))
                    a.Response=env.CreateWebResourceResponse(null,403,"Blocked","");
            };
            web.NavigationCompleted+=Loaded;
            web.Navigate(url);
            view.Focus();
        }
        catch(Exception ex) { Fail(ex); }
    }

    bool Local(string u) { return u!=null && u.StartsWith(url,StringComparison.Ordinal); }
    bool LocalBlob(string u)
    {
        return u!=null && u.StartsWith("blob:"+new Uri(url).GetLeftPart(UriPartial.Authority)+"/",StringComparison.Ordinal);
    }

    void NotifyDownload(string token,string result)
    {
        if(closing || !LocalBlob(token)) return;
        try { view.CoreWebView2.PostWebMessageAsString("work:"+result+":"+token); }
        catch(InvalidOperationException) {} // The page is already gone.
        catch(COMException) {}
    }

    void WatchDownload(CoreWebView2DownloadOperation op,string token)
    {
        EventHandler<object> changed=null;
        changed=(sender,args)=>{
            if(closing) return;
            var state=op.State;
            if(state==CoreWebView2DownloadState.InProgress) return;
            op.StateChanged-=changed;
            NotifyDownload(token,state==CoreWebView2DownloadState.Completed?"completed":"failed");
        };
        op.StateChanged+=changed;
        changed(op,null);
    }

    void SaveDownload(object sender,CoreWebView2DownloadStartingEventArgs e)
    {
        var op=e.DownloadOperation;
        string token=op.Uri;
        if(!LocalBlob(token)) { e.Cancel=true;return; }
        var deferral=e.GetDeferral();
        BeginInvoke((Action)(()=>{
            try
            {
                using(var dialog=new SaveFileDialog{FileName=Path.GetFileName(e.ResultFilePath),
                    OverwritePrompt=true,RestoreDirectory=true,Title=chinese?"另存为":"Save As"})
                {
                    if(!closing && dialog.ShowDialog(this)==DialogResult.OK)
                    {
                        e.ResultFilePath=dialog.FileName;
                        e.Handled=true;
                        WatchDownload(op,token);
                    }
                    else { e.Cancel=true;NotifyDownload(token,"cancelled"); }
                }
            }
            catch(Exception) { e.Cancel=true;NotifyDownload(token,"failed"); }
            finally { deferral.Complete(); }
        }));
    }

    BatchFile78 batch;
    bool batchBusy;
    int batchVersion;
    Task<string> batchWrite;

    void NotifyBatch(string result,string value=null)
    {
        if(closing)return;
        try
        {
            view.CoreWebView2.PostWebMessageAsString("batch78:"+result+
                (value==null?"":":"+Uri.EscapeDataString(value)));
        }
        catch(InvalidOperationException) {}
        catch(COMException) {}
    }

    async void BatchCommand(string command)
    {
        if(command=="batch78:end"){batch=null;batchVersion++;return;}
        if(batchBusy){NotifyBatch("error","请等待当前导出完成。");return;}
        batchBusy=true;
        int version=batchVersion;
        try
        {
            if(command=="batch78:choose")
            {
                batch=null;
                string directory=BatchFolder78.Choose(this,chinese?"选择导出文件夹":"Choose Export Folder");
                if(closing || version!=batchVersion)return;
                if(directory==null){NotifyBatch("cancel");return;}
                batch=new BatchFile78(directory);
                NotifyBatch("ready",directory);
                return;
            }
            if(batch==null)throw new InvalidOperationException("请先选择导出目录。");
            var destination=batch;
            batchWrite=Task.Run(()=>destination.Save(command));
            string leaf=await batchWrite;
            if(version==batchVersion)NotifyBatch("saved",leaf);
        }
        catch(Exception e)
        {
            if(version==batchVersion)NotifyBatch("error",e.GetBaseException().Message);
        }
        finally { batchWrite=null;batchBusy=false; }
    }

    string chooseKey { get { return Launcher.chooseKey; } }
    bool libraryBusy;
    bool chinese;
    async void ChooseLibrary()
    {
        if(libraryBusy)return;
        libraryBusy=true;
        string reply="cancel";
        try
        {
            string dir=BatchFolder78.Choose(this,chinese?"选择资料库文件夹":"Choose Library Folder");
            if(dir!=null)
            {
                byte[] input=Encoding.UTF8.GetBytes(dir);
                var req=(HttpWebRequest)WebRequest.Create(url+"libraryPath78");
                req.Proxy=null;
                req.AllowAutoRedirect=false;
                req.Method="POST";
                req.Headers["X-Pick"]=chooseKey;
                req.ContentLength=input.Length;
                using(var stream=await req.GetRequestStreamAsync())await stream.WriteAsync(input,0,input.Length);
                using(var res=await req.GetResponseAsync())
                using(var rd=new StreamReader(res.GetResponseStream()))reply=await rd.ReadToEndAsync();
            }
        }
        catch(WebException ex)
        {
            reply="failed";
            if(ex.Response!=null)try
            {
                using(var r=ex.Response)
                using(var rd=new StreamReader(r.GetResponseStream()))reply=rd.ReadToEnd();
            }
            catch(Exception) {}
        }
        catch(Exception){reply="failed";}
        finally{libraryBusy=false;}
        if(!closing)view.CoreWebView2.PostWebMessageAsString("library78:"+reply);
    }


    void MessageFromPage(object sender,CoreWebView2WebMessageReceivedEventArgs e)
    {
        if(closing || !Local(e.Source)) return;
        string command;
        try { command=e.TryGetWebMessageAsString(); } catch(ArgumentException){ return; }
        BeginInvoke((Action)(()=>{
            if(closing) return;
            if(command!=null && command.StartsWith("batch78:",StringComparison.Ordinal))
            {
                BatchCommand(command);
                return;
            }
            switch(command)
            {
                case "project78":
                    const string project="https://github.com/Dong-50/AKTA-Peak-Evaluation";
                    try { Process.Start(new ProcessStartInfo(project) { UseShellExecute=true }); }
                    catch(System.ComponentModel.Win32Exception)
                    {
                        MessageBox.Show(this,project,Launcher.Title,MessageBoxButtons.OK,MessageBoxIcon.Information);
                    }
                    break;
                case "library78:choose": ChooseLibrary();break;
                case "language78:zh": chinese=true;break;
                case "language78:en": chinese=false;break;
                case "min": WindowState=FormWindowState.Minimized;break;
                case "max":
                    var area=Screen.FromHandle(Handle).WorkingArea;
                    MaximizedBounds=new Rectangle(0,0,area.Width,area.Height);
                    WindowState=WindowState==FormWindowState.Maximized?FormWindowState.Normal:FormWindowState.Maximized;
                    break;
                case "close": allowClose=true;Close();break;
                case "drag":
                    dragStart=Cursor.Position;
                    moveTimer.Start();
                    break;
            }
        }));
    }

    void MoveWindow(object sender,EventArgs e)
    {
        if(closing || (MouseButtons&MouseButtons.Left)==0) { moveTimer.Stop(); return; }
        Point pt=Cursor.Position;
        var slop=SystemInformation.DragSize;
        if(Math.Abs(pt.X-dragStart.X)<slop.Width && Math.Abs(pt.Y-dragStart.Y)<slop.Height) return;
        moveTimer.Stop();
        if(WindowState==FormWindowState.Maximized)
        {
            double ratio=(dragStart.X-Left)/(double)Math.Max(Width,1);
            WindowState=FormWindowState.Normal;
            Location=new Point(pt.X-(int)(Width*ratio),pt.Y-12);
        }
        ReleaseCapture();
        SendMessage(Handle,0x00a1,new IntPtr(2),IntPtr.Zero);
    }

    void Loaded(object sender,CoreWebView2NavigationCompletedEventArgs e)
    {
        if(closing) return;
        try
        {
            if(!e.IsSuccess)
            {
                if(e.WebErrorStatus==CoreWebView2WebErrorStatus.OperationCanceled) return;
                throw new InvalidOperationException("本地页面载入失败 "+e.WebErrorStatus);
            }
            ready=true;
        }
        catch(Exception ex) { Fail(ex); }
    }

    void Fail(Exception e) { if(closing) return; allowClose=true;Launcher.Failure(e);Close(); }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if(ready && !allowClose && e.CloseReason==CloseReason.UserClosing)
        {
            e.Cancel=true;
            if(!checkingClose)
            {
                checkingClose=true;
                BeginInvoke((Action)(()=>CheckBeforeClose()));
            }
        }
        base.OnFormClosing(e);
    }

    async void CheckBeforeClose()
    {
        if(closing) return;
        string state=null;
        try
        {
            var query=view.CoreWebView2.ExecuteScriptAsync("typeof workHasChanges==='function'?workHasChanges():false");
            if(await Task.WhenAny(query,Task.Delay(3000))==query) state=await query;
        }
        catch(InvalidOperationException) {}
        catch(COMException) {}
        catch(TaskCanceledException) {}
        if(closing) return;

        if(state!="false")
        {
            string message=state=="true"?"有尚未保存的编辑。放弃这些更改并退出？":
                "暂时无法确认工程保存状态，退出可能丢失编辑。仍要退出？";
            if(MessageBox.Show(this,message,Launcher.Title,MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
            {
                checkingClose=false;
                return;
            }
        }
        if(!closing) { allowClose=true;Close(); }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        closing=true;
        batch=null;
        if(batchWrite!=null)try { batchWrite.Wait(); } catch(AggregateException) {}
        moveTimer.Dispose();
        view.Dispose();
        if(service!=null)
        {
            try
            {
                if(url!=null && !service.HasExited)
                {
                    var req=(HttpWebRequest)WebRequest.Create(url+"stop");
                    req.Proxy=null;
                    req.AllowAutoRedirect=false;
                    req.Timeout=650;
                    req.Method="POST";
                    req.ContentLength=0;
                    try { using(req.GetResponse()){} } catch(WebException) {}
                }
                if(!service.WaitForExit(1200)) service.Kill();
            }
            catch(InvalidOperationException){}
            finally { service.Dispose(); }
        }
        base.OnFormClosed(e);
    }
}

sealed class BatchFile78
{
    readonly string folder;
    public BatchFile78(string directory)
    {
        if(String.IsNullOrEmpty(directory) || !Path.IsPathRooted(directory) || !Directory.Exists(directory))
            throw new DirectoryNotFoundException("请选择一个可用的目录。");
        folder=Path.GetFullPath(directory);
    }

    static readonly Regex device=new Regex(@"^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(?:\.|$)",
        RegexOptions.CultureInvariant|RegexOptions.IgnoreCase);

    static uint Number(byte[] b,int i)
    {
        return ((uint)b[i]<<24)|((uint)b[i+1]<<16)|((uint)b[i+2]<<8)|b[i+3];
    }

    static bool IsPng(byte[] b)
    {
        if(b.Length<57 || Number(b,0)!=0x89504e47 || Number(b,4)!=0x0d0a1a0a ||
            Number(b,8)!=13 || Number(b,12)!=0x49484452 || Number(b,16)==0 || Number(b,20)==0)return false;
        bool image=false;
        for(int i=8;i<=b.Length-12;)
        {
            uint count=Number(b,i),kind=Number(b,i+4);
            if(count>b.Length-i-12)return false;
            if(kind==0x49444154 && count>0)image=true; // IDAT
            if(kind==0x49454e44)return image && count==0 && i==b.Length-12 && Number(b,i+8)==0xae426082;
            if(i!=8 && kind==0x49484452)return false;
            i+=12+(int)count;
        }
        return false;
    }

    static bool Matches(byte[] data,string ext)
    {
        if(ext==".png")return IsPng(data);
        if(ext==".csv")
        {
            if(data.Length<10 || data.Length%2!=0 || data[0]!=255 || data[1]!=254)return false;
            for(int i=2;i<data.Length;i+=2)
            {
                if(data[i]==9 && data[i+1]==0)return true;
                if(data[i]==10 && data[i+1]==0)return false;
            }
            return false;
        }
        if(ext!=".xlsx" || data.Length<22 || Number(data,0)!=0x504B0304)return false;
        using(var stream=new MemoryStream(data,false))
        using(var zip=new System.IO.Compression.ZipArchive(stream,System.IO.Compression.ZipArchiveMode.Read))
        {
            string[] parts={"[Content_Types].xml","_rels/.rels","xl/workbook.xml",
                "xl/_rels/workbook.xml.rels","xl/styles.xml","xl/worksheets/sheet1.xml"};
            if(zip.Entries.Count!=parts.Length)return false;
            foreach(string part in parts)if(zip.GetEntry(part)==null)return false;
            return true;
        }
    }

    public string Save(string message)
    {
        const string prefix="batch78:save:";
        if(!message.StartsWith(prefix,StringComparison.Ordinal))throw new FormatException("无效的导出请求。");
        int split=message.IndexOf(':',prefix.Length);
        if(split<=prefix.Length || split>4096)throw new FormatException("无效的文件名。");
        string name=Uri.UnescapeDataString(message.Substring(prefix.Length,split-prefix.Length));
        if(name.Length<=4 || name.IndexOfAny(Path.GetInvalidFileNameChars())>=0 ||
            device.IsMatch(name) || name.Trim()!=name)
            throw new InvalidDataException("无效的导出文件名。");
        string ext=Path.GetExtension(name).ToLowerInvariant();
        string stem=Path.GetFileNameWithoutExtension(name);
        if((ext!=".png" && ext!=".csv" && ext!=".xlsx") || String.IsNullOrWhiteSpace(stem.Trim('.',' ')))
            throw new InvalidDataException("无效的导出文件名。");
        var data=Convert.FromBase64String(message.Substring(split+1));
        if(!Matches(data,ext))throw new InvalidDataException("导出格式不符。");
        if(!Directory.Exists(folder))throw new DirectoryNotFoundException("导出目录不存在。");
        for(int copy=1;;copy++)
        {
            string suffix=(copy==1?"":" ("+copy+")")+ext;
            int limit=Math.Min(255,259-Path.Combine(folder,"x").Length+1)-suffix.Length;
            if(limit<1)throw new PathTooLongException("导出目录路径过长。");
            if(stem.Length>limit)
            {
                if(Char.IsHighSurrogate(stem[limit-1]))limit--;
                stem=stem.Substring(0,limit).TrimEnd('.',' ');
                if(stem.Length==0 || device.IsMatch(stem))throw new PathTooLongException("导出目录路径过长。");
            }
            string leaf=stem+suffix,path=Path.GetFullPath(Path.Combine(folder,leaf));
            if(!String.Equals(Path.GetFileName(path),leaf,StringComparison.Ordinal) ||
               !String.Equals(Path.GetDirectoryName(path).TrimEnd('\\'),folder.TrimEnd('\\'),StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("无效的导出路径。");
            FileStream output;
            try { output=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None); }
            catch(IOException e)
            {
                int code=e.HResult&0xffff;
                if(code==80 || code==183)continue;
                throw;
            }
            catch(UnauthorizedAccessException) { if(Directory.Exists(path))continue;throw; }
            using(output)
            {
                output.Write(data,0,data.Length);
                output.Flush();
            }
            return leaf;
        }
    }
}

static class BatchFolder78
{
    [ComImport,Guid("42f85136-db7e-439c-85f1-e4075d135fc8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes();void SetFileTypeIndex();void GetFileTypeIndex();void Advise();void Unadvise();
        void SetOptions(uint flags);void GetOptions(out uint flags);
        void SetDefaultFolder();void SetFolder();void GetFolder();void GetCurrentSelection();
        void SetFileName();void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)]string title);
        void SetOkButtonLabel();void SetFileNameLabel();
        void GetResult(out IShellItem item);
    }
    [ComImport,Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem
    {
        void BindToHandler();void GetParent();
        void GetDisplayName(uint sigdn,[MarshalAs(UnmanagedType.LPWStr)]out string name);
    }
    public static string Choose(IWin32Window owner,string title)
    {
        var type=Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7"));
        var dialog=(IFileDialog)Activator.CreateInstance(type);
        IShellItem item=null;
        try
        {
            uint flags;
            dialog.GetOptions(out flags);
            dialog.SetOptions(flags|0x8|0x20|0x40|0x800|0x02000000);
            dialog.SetTitle(title);
            int hr=dialog.Show(owner.Handle);
            if(hr==unchecked((int)0x800704c7))return null;
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out item);
            string folder;
            item.GetDisplayName(0x80058000,out folder); // SIGDN_FILESYSPATH
            return folder;
        }
        finally
        {
            if(item!=null)Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
