# 仅在一次性 Windows CI 中检查解压后的真实应用，禁止误用开发机的用户数据。
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw '仅限 Windows CI' }
$artifacts = @(Get-ChildItem release -Filter '*-win32-x64-preview.zip')
if ($artifacts.Count -ne 1) { throw '需要唯一的预览包' }
$zip = $artifacts[0].FullName
$sum = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
if ((Get-Content -Raw "$zip.sha256").Trim() -cne "$sum  $($artifacts[0].Name)") { throw '预览包摘要不符' }
$id = [guid]::NewGuid().ToString('N')
$env:LOCALAPPDATA = Join-Path $env:USERPROFILE "Corvix QA $id"
$dest = Join-Path $env:RUNNER_TEMP "应用 验收 $id"
New-Item -ItemType Directory -Path $env:LOCALAPPDATA | Out-Null
Expand-Archive -LiteralPath $zip -DestinationPath $dest
$exe = Join-Path $dest 'Corvix\Corvix.exe'
$log = Join-Path $env:LOCALAPPDATA 'Corvix Logs\desktop.ndjson'
$location = Join-Path $env:LOCALAPPDATA 'Corvix\location.json'
foreach ($turn in 1..2) {
  $proc = Start-Process -FilePath $exe -PassThru
  $ready = $false
  for ($i=0; $i -lt 120; $i++) {
    Start-Sleep -Milliseconds 250
    $proc.Refresh()
    if ($proc.HasExited) { throw '工作台提前退出' }
    if ((Test-Path $log) -and $proc.MainWindowHandle -ne 0) {
      $events = Get-Content $log | ConvertFrom-Json | Where-Object { $_.pid -eq $proc.Id }
      if ($events.event -contains 'runtime-error') { throw '调度器启动失败' }
      if ($events.event -contains 'loaded') {
        $boot = $events | Where-Object event -eq 'boot' | Select-Object -First 1
        if (!$boot.scheduler -or $boot.arch -ne 'x64') { throw '调度器或架构不符' }
        $worker = Get-Process -Id $boot.scheduler
        $null = $worker.Handle
        $ready = $true
        break
      }
    }
  }
  if (!$ready) { throw '窗口启动超时' }
  if (!$proc.CloseMainWindow() -or !$proc.WaitForExit(15000) -or $proc.ExitCode -ne 0) { throw '应用未正常退出' }
  if (!$worker.WaitForExit(15000)) { throw '退出后仍有调度器进程' }
  $current = (Get-FileHash -LiteralPath $location).Hash
  if ($turn -eq 1) { $original = $current }
  if ($original -ne $current) { throw '重开数据登记已变化' }
  Write-Host "Corvix.exe startup $turn OK"
}
