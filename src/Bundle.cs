using System;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Collections.Generic;
using System.Threading.Tasks;

static class Bundle78
{
#if SMOKE
    public static readonly string Home=Path.Combine(Environment.GetEnvironmentVariable("PEAK_TEST_ROOT"),"AKTA Peak Evaluation");
#else
    public static readonly string Home=AppDomain.CurrentDomain.BaseDirectory;
#endif

    static Stream Resource(string name)
    {
        var data=Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if(data==null)throw new InvalidDataException("程序包不完整。");
        return data;
    }
    internal static bool IsShell(string name)
    {
        return name=="app/AKTA-evaluation.ico" || name=="app/WebView2Loader.dll" ||
               name=="app/Microsoft.Web.WebView2.Core.dll" || name=="app/Microsoft.Web.WebView2.WinForms.dll";
    }
    internal static Dictionary<string,string> Manifest(bool shell)
    {
        var expected=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        using(var reader=new StreamReader(Resource("files.sha256")))
        {
            string line;
            while((line=reader.ReadLine())!=null)
            {
                string name=line.Substring(66);
                if(IsShell(name)==shell)expected.Add(name,line.Substring(0,64));
            }
        }
        return expected;
    }
    static void Verify(string expected,byte[] digest)
    {
        if(!String.Equals(expected,BitConverter.ToString(digest).Replace("-",""),StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("程序文件校验失败。");
    }
    static void LocalDirectory(DirectoryInfo dir)
    {
        if((dir.Attributes&FileAttributes.ReparsePoint)!=0)
            throw new InvalidDataException("程序目录不可重定向。");
    }
    static readonly ParallelOptions parallel=new ParallelOptions{MaxDegreeOfParallelism=Math.Min(4,Environment.ProcessorCount)};
    internal static void Check(string dir,Dictionary<string,string> expected)
    {
        var root=new DirectoryInfo(dir);
        if(!root.Exists||expected.Count==0)throw new InvalidDataException("Installation incomplete. Run Setup again.");
        LocalDirectory(root);
        var files=new List<FileInfo>(expected.Count);
        var pending=new Stack<DirectoryInfo>();
        pending.Push(root);
        while(pending.Count>0)
        {
            foreach(var entry in pending.Pop().EnumerateFileSystemInfos())
            {
                if((entry.Attributes&FileAttributes.ReparsePoint)!=0)
                    throw new InvalidDataException("程序目录不可重定向。");
                if(entry is DirectoryInfo)pending.Push((DirectoryInfo)entry);
                else
                {
                    string key=entry.FullName.Substring(dir.Length+1).Replace('\\','/');
                    if(!expected.ContainsKey(key))throw new InvalidDataException("程序目录中含未知文件。");
                    files.Add((FileInfo)entry);
                }
            }
        }
        if(files.Count!=expected.Count)throw new InvalidDataException("程序文件不完整。");
        files.Sort((a,b)=>b.Length.CompareTo(a.Length));
        Parallel.ForEach(files,parallel,()=>new SHA256Cng(),(file,state,sha)=>{
            using(var input=new FileStream(file.FullName,FileMode.Open,FileAccess.Read,FileShare.Read,65536,FileOptions.SequentialScan))
                Verify(expected[file.FullName.Substring(dir.Length+1).Replace('\\','/')],sha.ComputeHash(input));
            return sha;
        },sha=>sha.Dispose());
    }
    public static string Prepare(bool shell)
    {
        string parent=Path.Combine(Home,"Program");
        string root=Path.Combine(parent,"__HASH__");
        string dir=Path.Combine(root,shell?"shell":"core");
        if(!Directory.Exists(dir))throw new InvalidDataException("Installation incomplete. Run Setup again.");
        LocalDirectory(new DirectoryInfo(parent));
        LocalDirectory(new DirectoryInfo(root));
        Check(dir,Manifest(shell));
        return dir;
    }
}
