# 使用 MSI 的 Shell 关联。仅在 GitHub 临时机器上检查本次启动进程的确认页。
param([Parameter(Mandatory)][string]$Package, [switch]$SaveDialog)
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
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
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
function Save-TestDialog([IntPtr]$Window) {
  # 只渲染测试安装器自己的确认页。禁止采集整个桌面，也不在失败时切换截图来源。
  Add-Type -AssemblyName System.Drawing
  $rect = [InstallerWindow+Rect]::new()
  if (![InstallerWindow]::GetWindowRect($Window,[ref]$rect)) { throw '未找到安装窗口' }
  $image = [Drawing.Bitmap]::new(($rect.Right-$rect.Left),($rect.Bottom-$rect.Top))
  try {
    $graphics = [Drawing.Graphics]::FromImage($image)
    try {
      $dc = $graphics.GetHdc()
      try {
        if (![InstallerWindow]::PrintWindow($Window,$dc,0)) { throw '无法渲染安装窗口' }
      } finally { $graphics.ReleaseHdc($dc) }
    } finally { $graphics.Dispose() }
    $image.Save((Join-Path $env:RUNNER_TEMP 'install-window.png'),[Drawing.Imaging.ImageFormat]::Png)
  } finally { $image.Dispose() }
}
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
  if ($SaveDialog -and !$approved) {
    if ($i -lt 5) { continue }
    Save-TestDialog $handle
    $SaveDialog = $false
  }
  $clicked = [InstallerWindow]::Click($handle,$client.Id,(!$approved),($i -in @(5,35)))
  if (!$clicked) { continue }
  Write-Host "MSI shell $title $clicked"
  if (!$approved) { $approved = $true } else { $finished = $true }
}
if (!$approved -or !$finished -or !$client.WaitForExit(5000) -or $client.ExitCode -ne 0) {
  throw "MSI 交互安装未完成。确认 $approved 完成 $finished，退出码 $($client.ExitCode)，标题 $title"
}
Write-Host 'MSI shell install OK'
