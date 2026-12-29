# 在 GitHub 一次性 Windows 运行器上走真实 Windows Installer，不重定向或接触开发者数据。
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw '仅供 GitHub 标准 Windows 运行器验证'
}
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Corvix'
$data = Join-Path $env:LOCALAPPDATA 'Corvix'
$log = Join-Path $env:LOCALAPPDATA 'Corvix Logs\desktop.ndjson'
$exe = Join-Path $root 'Corvix.exe'
$manifest = Join-Path $root 'resources\app\package.json'
$legacy = Join-Path $root 'resources\app\dist\assets\old-only.js'
$links = @((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Corvix.lnk'),
           (Join-Path ([Environment]::GetFolderPath('Programs')) 'Corvix.lnk'))
. "$PSScriptRoot/registration.ps1"
function Get-TestPackage([string]$Folder) {
  $items = @(Get-ChildItem $Folder -Filter 'Corvix-*-setup.msi')
  if ($items.Count -ne 1) { throw '没有唯一 MSI' }
  $file = $items[0]
  $hash = (Get-FileHash $file.FullName).Hash.ToLowerInvariant()
  if ((Get-Content -Raw "$($file.FullName).sha256").Trim() -cne "$hash  $($file.Name)") { throw 'MSI 摘要不符' }
  return $file
}
function Invoke-InstallTest([string]$Action,[string]$Package,[string]$Stage,[int]$Expected=0) {
  $trace = Join-Path $env:RUNNER_TEMP "installer-$Stage.log"
  $argsLine = "$Action `"$Package`" /qn /norestart /l*v `"$trace`""
  Write-Host "Testing MSI $Stage"
  $process = Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList $argsLine -PassThru
  if (!$process.WaitForExit(90000)) { throw "安装进程超时 $Stage" }
  if ($process.ExitCode -ne $Expected) {
    [IO.File]::ReadAllLines($trace) | Select-String -Pattern 'Return value 3|Error [0-9]+|RequireIdle|CXNEWER|WixCloseApplications' |
      Select-Object -Last 14 | ForEach-Object { $_.Line.Substring(0,[Math]::Min(170,$_.Line.Length)) }
    throw "$Stage 返回 $($process.ExitCode)，预期 $Expected"
  }
  Write-Host "MSI $Stage exit=$Expected"
}
function Assert-Installed($Package) {
  $version = $Package.Name.Split('-')[1]
  $code = Assert-Registration $version
  if (!(Test-Path $exe) -or !(Test-Path (Join-Path $root 'resources\app\runtime\CorvixHost.exe'))) { throw '安装缺少程序' }
  $meta = Get-Content -Raw $manifest | ConvertFrom-Json
  if ($meta.windowsBuild -ne $version -or $meta.buildCommit.Substring(0,7) -cne $Package.Name.Split('-')[2]) { throw '程序仍是旧版' }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($link in $links) {
    if (!(Test-Path $link) -or $shell.CreateShortcut($link).TargetPath -ne $exe) { throw '快捷方式缺失或路径不符' }
  }
  return $code
}
# 从 Shell 异步启动的进程必须在退出前保留句柄，不能在 PID 已回收后重新查退出码。
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class InstallerProcess {
    [DllImport("kernel32.dll", SetLastError=true)]
    public static extern bool GetExitCodeProcess(SafeProcessHandle process, out uint exitCode);
}
'@
function Start-Installed([string]$Launch = $exe) {
  # .lnk 经 Shell 转发时，Start-Process 不保证返回目标进程。只认此次启动后
  # 新增的 boot 记录，且进程路径、主窗口、加载完成和调度器必须同时匹配。
  $skip = if (Test-Path $log) { @(Get-Content -LiteralPath $log).Count } else { 0 }
  Write-Host "Launching via $([IO.Path]::GetExtension($Launch))"
  Start-Process -FilePath $Launch
  for ($i=0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 250
    if (!(Test-Path $log)) { continue }
    $events = @(Get-Content -LiteralPath $log | Select-Object -Skip $skip | ConvertFrom-Json)
    $boot = $events | Where-Object event -eq 'boot' | Select-Object -First 1
    if (!$boot) { continue }
    $p = Get-Process -Id $boot.pid -ErrorAction Stop
    if ($p.Path -ne $exe) { throw '启动路径不符' }
    if ($events.event -contains 'runtime-error') { throw '运行时异常' }
    if ($p.MainWindowHandle -ne 0 -and ($events | Where-Object { $_.pid -eq $p.Id -and $_.event -eq 'loaded' })) {
      $script:appHandle = $p.SafeHandle
      $script:worker = Get-Process -Id $boot.scheduler
      $null = $script:worker.Handle
      Write-Host "Installed app opened via $([IO.Path]::GetExtension($Launch))"
      return $p
    }
  }
  throw '安装后窗口加载超时'
}
function Close-Installed($App) {
  Write-Host 'Closing verified desktop window'
  if (!$App.CloseMainWindow()) { throw '应用主窗口拒绝关闭' }
  if (!$App.WaitForExit(15000)) { throw '应用退出超时' }
  [uint32]$status = 0
  if (![InstallerProcess]::GetExitCodeProcess($script:appHandle,[ref]$status)) { throw '未获取到主进程退出码' }
  if ($status -ne 0) { throw "主进程异常退出 $status" }
  if (!$script:worker.WaitForExit(15000)) { throw '调度器退出超时' }
  Write-Host 'Corvix exit=0, scheduler stopped'
}
foreach ($file in @($root,$data,$log)+$links) {
  if (Test-Path $file) { throw '验收目录已存在，拒绝覆盖' }
}
if (Get-CorvixEntry) { throw '存在其他安装，停止' }
$old = Get-TestPackage (Join-Path $env:RUNNER_TEMP 'corvix-baseline')
$new = Get-TestPackage 'release'
# 普通同名文件必须拒绝覆盖，探针只操作刚才确认不存在、由本次测试独占创建的路径。
$probe = [guid]::NewGuid().ToString()
foreach ($file in @($exe)+$links) {
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
  $stream = [IO.File]::Open($file, 'CreateNew', 'Write')
  try { $stream.Write([Text.Encoding]::ASCII.GetBytes($probe),0,$probe.Length) } finally { $stream.Dispose() }
  Invoke-InstallTest '/i' $old.FullName ('collision-' + [IO.Path]::GetRandomFileName()) 1603
  if ([IO.File]::ReadAllText($file) -cne $probe) { throw '同名文件被覆盖' }
  [IO.File]::Delete($file)
}
Invoke-InstallTest '/i' $old.FullName 'first'
$oldId = Assert-Installed $old
if (!(Test-Path $legacy)) { throw '缺少待清理的旧资源' }
$app = Start-Installed
Invoke-InstallTest '/i' $new.FullName 'busy-upgrade' 1603
if ($app.HasExited -or (Assert-Installed $old) -ne $oldId) { throw '升级不得中断任务或破坏旧版' }
Close-Installed $app
$profile = Join-Path $data 'local'
$canvasId = node scripts/windows/check-canvas.cjs
if ($LASTEXITCODE -or $canvasId -notmatch '^[0-9a-f-]{36}$') { throw '创建测试画布失败' }
$sample = Join-Path $profile "canvases\$canvasId\canvas.json"
function Assert-Canvas {
  $id = node scripts/windows/check-canvas.cjs $canvasId
  if ($LASTEXITCODE -or $id -ne $canvasId) { throw '旧画布无法重开' }
  Write-Host 'Canvas reopen OK'
}
$keep = Join-Path $root '用户自存的文件.txt'
[IO.File]::WriteAllText($keep,[guid]::NewGuid().ToString())
$files = @($sample,$keep,(Join-Path $data 'location.json'),(Join-Path $profile 'state.db'))
$hashes = @($files | ForEach-Object { (Get-FileHash $_).Hash })
function Assert-Retained {
  $now = @($files | ForEach-Object { (Get-FileHash $_).Hash })
  if (($now -join ',') -ne ($hashes -join ',')) { throw '用户数据或非受管文件已变化' }
}
$before = (Get-FileHash $exe).Hash
Invoke-InstallTest '/i' (Join-Path $env:RUNNER_TEMP 'corvix-baseline\rollback.msi') 'rollback' 1603
$trace = Join-Path $env:RUNNER_TEMP 'installer-rollback.log'
Assert-InstallerRollback $trace
if ((Assert-Installed $old) -ne $oldId -or (Get-FileHash $exe).Hash -ne $before -or !(Test-Path $legacy)) { throw '升级失败没有恢复旧版' }
Assert-Retained
Assert-Canvas
Invoke-InstallTest '/i' $new.FullName 'upgrade'
$newId = Assert-Installed $new
if ($newId -eq $oldId -or (Test-Path $legacy)) { throw '旧产品或旧资源未清理' }
Assert-Retained
Assert-Canvas
Invoke-InstallTest '/i' $old.FullName 'downgrade' 1603
if ((Assert-Installed $new) -ne $newId) { throw '旧构建覆盖了新构建' }
$app = Start-Installed $links[0]
Invoke-InstallTest '/x' $newId 'busy-uninstall' 1603
if ($app.HasExited) { throw '卸载中断了应用' }
Close-Installed $app
$hashes[3] = (Get-FileHash $files[3]).Hash
Invoke-InstallTest '/x' $newId 'uninstall'
Assert-Retained
foreach ($file in @($exe,$manifest)+$links) { if (Test-Path $file) { throw '受管文件或快捷方式未清理' } }
if (Get-CorvixEntry) { throw '残留卸载登记' }
& "$PSScriptRoot/check-dialog.ps1" -Package $new.FullName -SaveDialog
Assert-Retained
$id = Assert-Installed $new
Close-Installed (Start-Installed)
Assert-Canvas
$hashes[3] = (Get-FileHash $files[3]).Hash
Invoke-InstallTest '/x' $id 'finish'
Assert-Retained
Write-Host 'MSI lifecycle OK'
