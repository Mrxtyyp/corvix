// 只在 Windows 离线回归时编译。只允许在测试工作树创建样本文件。
using System;
using System.IO;
using System.Threading;

class WindowsCli {
    static int Main(string[] argv) {
        if (argv.Length==1 && argv[0]=="--version") { Console.WriteLine("codex-cli offline"); return 0; }
        if (argv.Length==2 && argv[0]=="login" && argv[1]=="status") return 0;
        string dir = Directory.GetCurrentDirectory();
        if (argv.Length < 7 || argv[0]!="exec" || !Array.Exists(argv,x=>x=="workspace-write") ||
            Directory.GetParent(dir).Name!="worktrees" || !File.Exists("orders.csv") ||
            File.ReadAllText("orders.csv").Replace("\r","")!="id,qty\nA001,1\n" ||
            Console.In.ReadToEnd().Length == 0) return 2;
        Console.WriteLine("{\"type\":\"thread.started\",\"thread_id\":\"offline-01\"}");
        if (File.Exists(Path.ChangeExtension(Environment.GetCommandLineArgs()[0],".slow"))) Thread.Sleep(30000);
        using (var f = new FileStream("notes.txt", FileMode.CreateNew, FileAccess.Write))
            f.WriteByte(65);
        Console.WriteLine("{\"type\":\"item.completed\",\"item\":{\"id\":\"item_2\",\"type\":\"agent_message\",\"text\":\"ok\",\"phase\":\"final_answer\"}}");
        Console.WriteLine("{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}");
        return 0;
    }
}
