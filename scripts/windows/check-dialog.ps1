# 使用 MSI 的 Shell 关联。仅在 GitHub 临时机器上检查本次启动进程的确认页。
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    [IO.Path]::GetExtension($Package) -ne '.msi') { throw '仅供 GitHub Windows CI 验证' }

# MSI 的原生控件在无交互会话里未必提供 UI Automation 的 Button 类型。
# 只对目标窗口内实际存在、可见且可用的指定按钮发送一次点击，不移动鼠标。
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class InstallerWindow {
    private delegate bool Visit(IntPtr window, IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, Visit callback, IntPtr arg);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr a, StringBuilder b, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
    static bool Owns(IntPtr window, int process) {
        uint owner;
        return GetWindowThreadProcessId(window, out owner)!=0 && owner==process;
    }
    public static string Click(IntPtr dialog, int process, bool install, bool describe) {
        if (!Owns(dialog, process)) return null;
        string clicked=null;
        EnumChildWindows(dialog, delegate(IntPtr h,IntPtr unused) {
            if (!Owns(h,process) || !IsWindowVisible(h)) return true;
            var cls = new StringBuilder(80);
            GetClassName(h,cls,cls.Capacity);
            if (describe) Console.WriteLine("Control "+cls);
            if (!cls.ToString().Equals("Button",StringComparison.OrdinalIgnoreCase)) return true;
            var label = new StringBuilder(96);
            IntPtr result;
            SendMessageTimeout(h,13,(IntPtr)label.Capacity,label,2,1000,out result);
            string text = label.ToString().Replace("&","").Trim();
            if (describe) Console.WriteLine("MSI button "+text);
            bool match = install ? text=="安装" : text.StartsWith("完成") || text.StartsWith("Finish");
            if (match && IsWindowEnabled(h) && PostMessage(h,0xf5,IntPtr.Zero,IntPtr.Zero)) {
                clicked=text;
                return false;
            }
            return true;
        },IntPtr.Zero);
        return clicked;
    }
}
'@

$client = Start-Process -FilePath $Package -PassThru
if (!$client -or $client.ProcessName -ne 'msiexec') { throw 'MSI 文件关联异常' }
$approved = $false
$finished = $false
for ($i=0; $i -lt 220 -and !$client.HasExited; $i++) {
  Start-Sleep -Milliseconds 300
  $client.Refresh()
  $handle = $client.MainWindowHandle
  $title = $client.MainWindowTitle
  if ($handle -eq 0 -or $title -notmatch 'Corvix' -or $finished) { continue }
  if (!$approved -and $title -ne 'Corvix 安装程序') { continue }
  $clicked = [InstallerWindow]::Click($handle,$client.Id,(!$approved),($i -in @(5,35)))
  if (!$clicked) { continue }
  Write-Host "MSI shell $title $clicked"
  if (!$approved) { $approved = $true } else { $finished = $true }
}
if (!$approved -or !$finished -or !$client.WaitForExit(5000) -or $client.ExitCode -ne 0) {
  throw "MSI 交互安装未完成。确认 $approved 完成 $finished，退出码 $($client.ExitCode)，标题 $title"
}
Write-Host 'MSI shell install OK'
