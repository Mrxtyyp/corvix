// ConPTY 由系统提供。只接受带绝对路径的本机程序，创建时就纳入宿主的 Job。
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

static partial class CorvixHost {
    [StructLayout(LayoutKind.Sequential)]
    struct Point { public short X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    struct StartInfo {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public short Show, Count;
        public IntPtr Buffer, Input, Output, Error, Attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ChildInfo { public IntPtr Process, Thread; public int Pid, Tid; }

    [DllImport("kernel32.dll")] static extern bool CreatePipe(out IntPtr read, out IntPtr write, IntPtr attributes, int size);
    [DllImport("kernel32.dll")] static extern int CreatePseudoConsole(Point size, IntPtr input, IntPtr output, int flags, out IntPtr console);
    [DllImport("kernel32.dll")] static extern int ResizePseudoConsole(IntPtr console, Point size);
    [DllImport("kernel32.dll")] static extern void ClosePseudoConsole(IntPtr console);
    [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr old, IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern bool CreateProcessW(string file, StringBuilder cmd, IntPtr p, IntPtr t, bool inherit, int flags,
        IntPtr env, string cwd, ref StartInfo info, out ChildInfo child);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr process, uint ms);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int status);

    static readonly object ConsoleGate = new object();
    static bool finishing;
    static void Keys(IntPtr console, IntPtr process, Stream writer) {
        var input = new BinaryReader(Console.OpenStandardInput());
        try {
            for (;;) {
                int len = input.ReadInt32();
                if (len == 0) {
                    var size = new Point { X=input.ReadInt16(), Y=input.ReadInt16() };
                    lock (ConsoleGate) {
                        if (finishing) return;
                        if (size.X < 1 || size.Y < 1 || ResizePseudoConsole(console, size) != 0) break;
                    }
                } else {
                    if (len < 1 || len > 65536) break;
                    var data = input.ReadBytes(len);
                    if (data.Length != len) break;
                    writer.Write(data, 0, len);
                    writer.Flush();
                }
            }
        } catch (IOException) { /* EOF 也表示控制端已退出 */ }
        // 收尾时读到 EOF 或收到迟到的缩放帧，不能覆盖已经确定的程序退出码。
        lock (ConsoleGate) {
            if (finishing || WaitForSingleObject(process, 50) == 0) return;
        }
        Environment.Exit(125);
    }

    static int Terminal(string[] args) {
        var size = new Point { X=short.Parse(args[1]), Y=short.Parse(args[2]) };
        var file = args[3];
        if (size.X < 1 || size.Y < 1 || !System.Text.RegularExpressions.Regex.IsMatch(file, @"\A[A-Za-z]:\\.+\.exe\z",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return 125;
        if (!JoinJob()) return 125;
        IntPtr read, write, input, output, console;
        if (!CreatePipe(out input, out write, IntPtr.Zero, 0) || !CreatePipe(out read, out output, IntPtr.Zero, 0)
            || CreatePseudoConsole(size, input, output, 0, out console) != 0) return 125;
        // 父进程的标准流是控制协议管道。显式指定空标准句柄，让 ConPTY 为新进程分配控制台句柄。
        const int UseStdHandles = 0x100;
        var info = new StartInfo { Size=Marshal.SizeOf(typeof(StartInfo)), Flags=UseStdHandles };
        var bytes = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref bytes);
        info.Attributes = Marshal.AllocHGlobal(bytes);
        if (!InitializeProcThreadAttributeList(info.Attributes, 1, 0, ref bytes)
            || !UpdateProcThreadAttribute(info.Attributes, 0, new IntPtr(0x20016), console, new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) return 125;
        var argv = new StringBuilder();
        for (int i = 3; i < args.Length; i++) argv.Append(Quote(args[i])).Append(' ');
        ChildInfo child;
        // 读取输出和写入控制台必须使用独立线程，避免输入、输出管道相互等待。
        var drain = Forward(new FileStream(new SafeFileHandle(read,true),FileAccess.Read,1,false),Console.OpenStandardOutput());
        if (!CreateProcessW(file,argv,IntPtr.Zero,IntPtr.Zero,false,0x80000,IntPtr.Zero,null,ref info,out child)) return 125;
        // CreateProcess 完成接入后，父进程才释放控制台一侧的管道句柄。
        CloseHandle(input);
        CloseHandle(output);
        DeleteProcThreadAttributeList(info.Attributes);
        Marshal.FreeHGlobal(info.Attributes);
        CloseHandle(child.Thread);
        var keys = new Thread(() => Keys(console,child.Process,new FileStream(new SafeFileHandle(write,true),FileAccess.Write)));
        keys.IsBackground = true;
        keys.Start();
        int status;
        if (WaitForSingleObject(child.Process,0xffffffff) != 0 || !GetExitCodeProcess(child.Process, out status)) return 125;
        lock (ConsoleGate) { finishing = true; }
        CloseHandle(child.Process);
        // 旧版系统的关闭调用会等待其他附着进程，不允许它无限期阻止 Job 回收。
        var close = new Thread(() => ClosePseudoConsole(console));
        close.IsBackground = true;
        close.Start();
        close.Join(500);
        drain.Join(500);
        return status;
    }
}
