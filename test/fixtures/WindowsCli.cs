// 只在 Windows 离线回归时编译。只允许在测试工作树创建样本文件。
using System;
using System.IO;
using System.Threading;
using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

class WindowsCli {
    static int Main(string[] argv) {
        string record;
        // 多轮消息复用其他系统的同一份 JS 替身，保留标准输入输出管道和真实退出码。
        using (var fixture = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("replay"))) {
            string node = fixture.ReadLine(), script = fixture.ReadLine();
            record = fixture.ReadLine();
            string version = fixture.ReadLine(), login = fixture.ReadLine(), mode = fixture.ReadLine();
            if (argv.Length==1 && argv[0]=="--version") { Console.WriteLine("codex-cli " + version); return 0; }
            if (argv.Length==2 && argv[0]=="login" && argv[1]=="status") return login=="out" ? 1 : 0;
            if (argv.Length==1 && argv[0]=="app-server") {
                var start = new ProcessStartInfo(node, "\"" + script + "\" app-server");
                start.UseShellExecute = false;
                start.EnvironmentVariables["FAKE_CODEX_RECORD"] = record;
                start.EnvironmentVariables["FAKE_CODEX_APP"] = mode;
                using (var child = Process.Start(start)) {
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
        }
        string dir = Directory.GetCurrentDirectory();
        if (argv.Length < 7 || argv[0]!="exec" || !Array.Exists(argv,x=>x=="workspace-write") ||
            Directory.GetParent(dir).Name!="worktrees" || !File.Exists("orders.csv") ||
            File.ReadAllText("orders.csv").Replace("\r","")!="id,qty\nA001,1\n") return 2;
        // 和 JS 替身一样，记录实际收到的合成输入，才能区分被拦截和恢复后已派发。
        string prompt;
        using (var input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8))
            prompt = input.ReadToEnd();
        if (prompt.Length == 0) return 2;
        string escaped = Regex.Replace(prompt, @"[""\\\x00-\x1f]", m => "\\u" + ((int)m.Value[0]).ToString("x4"));
        File.AppendAllText(record, "{\"prompt\":\"" + escaped + "\"}\n", new UTF8Encoding(false));
        Console.WriteLine("{\"type\":\"thread.started\",\"thread_id\":\"offline-01\"}");
        if (File.Exists(Path.ChangeExtension(Environment.GetCommandLineArgs()[0],".slow"))) Thread.Sleep(30000);
        using (var f = new FileStream("notes.txt", FileMode.CreateNew, FileAccess.Write))
            f.WriteByte(65);
        Console.WriteLine("{\"type\":\"item.completed\",\"item\":{\"id\":\"item_2\",\"type\":\"agent_message\",\"text\":\"ok\",\"phase\":\"final_answer\"}}");
        Console.WriteLine("{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1,\"output_tokens\":1}}");
        return 0;
    }
}
