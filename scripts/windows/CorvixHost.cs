// 只在 Windows 构建。凭据使用当前用户的通用凭据库，任务通过独立 Job Object 管理。
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static partial class CorvixHost {
    const uint Generic = 1, LocalMachine = 2;
    const int NotFound = 1168, Missing = 44;
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Credential {
        public uint Flags, Type;
        public string Target, Comment;
        public long LastWritten;
        public uint Size;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes, Alias;
        public string User;
    }
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredWrite(ref Credential c, uint flags);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredRead(string target, uint type, uint flags, out IntPtr result);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll")] static extern void CredFree(IntPtr result);

    static int Vault(string op, string key) {
        if (!Regex.IsMatch(key, @"\Alocal\.quhor\.corvix\.[a-z0-9-]{1,64}\z")) return 2;
        if (op == "save") {
            var input = Console.In.ReadToEnd();
            if (!Regex.IsMatch(input, @"\A[\x21\x23-\x26\x28-\x5b\x5d-\x7e]{8,512}\z")) return 2;
            var bytes = Encoding.ASCII.GetBytes(input);
            var handle = GCHandle.Alloc(bytes, GCHandleType.Pinned);
            try {
                var c = new Credential { Type=Generic, Target=key, User="Corvix", Size=(uint)bytes.Length,
                    Blob=handle.AddrOfPinnedObject(), Persist=LocalMachine };
                return CredWrite(ref c, 0) ? 0 : 1;
            } finally {
                Array.Clear(bytes, 0, bytes.Length);
                handle.Free();
            }
        }
        if (op == "remove") return CredDelete(key, Generic, 0) || Marshal.GetLastWin32Error() == NotFound ? 0 : 1;
        if (op != "lookup" && op != "get") return 2;
        IntPtr data;
        if (!CredRead(key, Generic, 0, out data)) return Marshal.GetLastWin32Error() == NotFound ? Missing : 1;
        try {
            var c = (Credential)Marshal.PtrToStructure(data, typeof(Credential));
            if (c.User != "Corvix" || c.Size < 8 || c.Size > 512) return 1;
            if (op == "get") {
                var bytes = new byte[c.Size];
                Marshal.Copy(c.Blob, bytes, 0, bytes.Length);
                try { Console.OpenStandardOutput().Write(bytes, 0, bytes.Length); }
                finally { Array.Clear(bytes, 0, bytes.Length); }
            }
            return 0;
        } finally { CredFree(data); }
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint MaxActive;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Counts {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint Faults, Total, Active, Terminated;
    }
    [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits value, int size);
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Counts value, int size, IntPtr bytes);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    // 按 Windows argv 规则逐项引用，绝不把任务参数拼进 cmd 或 PowerShell。
    static string Quote(string arg) {
        var text = new StringBuilder("\"");
        int n = 0;
        foreach (char ch in arg) {
            if (ch == '\\') { n++; continue; }
            text.Append('\\', ch == '"' ? n * 2 + 1 : n);
            text.Append(ch);
            n = 0;
        }
        return text.Append('\\', n * 2).Append('"').ToString();
    }
    // 无控制台的子进程不会自动得到宿主的管道。按字节转发，保留 UTF-8 与逐行事件边界。
    static Thread Forward(Stream input, Stream output) {
        var thread = new Thread(() => {
            try {
                var buffer = new byte[8192];
                int n;
                while ((n = input.Read(buffer, 0, buffer.Length)) > 0) {
                    output.Write(buffer, 0, n);
                    output.Flush();
                }
            } catch (IOException) { /* 对端已退出或关闭输入 */ }
            catch (ObjectDisposedException) { /* 管道已随进程关闭 */ }
            finally { try { output.Close(); } catch (IOException) {} }
        });
        thread.IsBackground = true;
        thread.Start();
        return thread;
    }
    static bool JoinJob() {
        // 先把自身放入不可继承句柄的作业，再启动子进程，消除启动后再登记的间隙。
        // 句柄由宿主一直持有到退出。停止宿主时系统一并回收后代。
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new Limits { Flags=0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        return job != IntPtr.Zero && SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits)))
            && AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle);
    }
    static IntPtr job;
    static int Run(string[] args) {
        if (!Regex.IsMatch(args[1], @"\A[A-Za-z]:\\.+\.exe\z", RegexOptions.IgnoreCase)) return 2;
        if (!JoinJob()) return 125;
        var argv = new StringBuilder();
        for (int i = 2; i < args.Length; i++) argv.Append(Quote(args[i])).Append(' ');
        var info = new ProcessStartInfo(args[1], argv.ToString()) {
            UseShellExecute=false, CreateNoWindow=true,
            RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true
        };
        using (var child = Process.Start(info)) {
            Forward(Console.OpenStandardInput(), child.StandardInput.BaseStream);
            var stdout = Forward(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
            var stderr = Forward(child.StandardError.BaseStream, Console.OpenStandardError());
            child.WaitForExit();
            stdout.Join();
            stderr.Join();
            while (true) {
                Counts counts;
                if (!QueryInformationJobObject(job, 1, out counts, Marshal.SizeOf(typeof(Counts)), IntPtr.Zero)) return 125;
                if (counts.Active == 1) return child.ExitCode;
                Thread.Sleep(60);
            }
        }
    }
    static int Main(string[] args) {
        try {
            if (args.Length >= 4 && args[0] == "pty") return Terminal(args);
            if (args.Length >= 2 && args[0] == "run") return Run(args);
            return args.Length == 2 ? Vault(args[0],args[1]) : 2;
        } catch { return 125; } // 不回显参数、凭据或用户路径
    }
}
