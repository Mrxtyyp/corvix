# 使用 .msi 的 Shell 关联，验证“打开”后确实出现确认页。只操作本次启动的 MSI 窗口。
param([Parameter(Mandatory)][string]$Package)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    [IO.Path]::GetExtension($Package) -ne '.msi') { throw '仅供 GitHub Windows CI 验证' }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$client = Start-Process -FilePath $Package -PassThru
if (!$client -or $client.ProcessName -ne 'msiexec') { throw 'MSI 文件关联异常' }
$process = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty,[int]$client.Id)
$buttons = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
$approved = $false
$finished = $false
$seen = [Collections.Generic.HashSet[string]]::new()
for ($i=0; $i -lt 300 -and !$client.HasExited; $i++) {
  Start-Sleep -Milliseconds 250
  $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children,$process)
  foreach ($window in $windows) {
    try {
      $title = $window.Current.Name
      if ($title -notmatch 'Corvix') { continue }
      foreach ($button in $window.FindAll([Windows.Automation.TreeScope]::Descendants,$buttons)) {
        $label = $button.Current.Name
        $null = $seen.Add($label)
        if (!$button.Current.IsEnabled) { continue }
        if (!$approved -and $title -eq 'Corvix 安装程序' -and $label -eq '安装') {
          $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
          $approved = $true
          Write-Host 'MSI shell confirmation OK'
          break
        }
        if ($approved -and !$finished -and $label -match '^(完成|Finish)') {
          $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
          $finished = $true
          break
        }
      }
    } catch [Windows.Automation.ElementNotAvailableException] { continue }
  }
}
if (!$approved -or !$finished -or !$client.WaitForExit(5000) -or $client.ExitCode -ne 0) {
  throw "MSI 交互安装未完成。确认 $approved 完成 $finished，退出码 $($client.ExitCode)，按钮 $($seen -join ',')"
}
Write-Host 'MSI shell install OK'
