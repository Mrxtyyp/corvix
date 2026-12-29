# Windows Installer 登记以升级族和产品号核对，不能依赖同名卸载项或单一注册表视图。
function Get-CorvixEntry {
  $installer = New-Object -ComObject WindowsInstaller.Installer
  $family = '{72BE7318-86C4-42D1-A2F9-52594E4838C1}'
  foreach ($code in $installer.RelatedProducts($family)) {
    [PSCustomObject]@{
      Product = $code
      Name = $installer.ProductInfo($code,'InstalledProductName')
      Version = $installer.ProductInfo($code,'VersionString')
      Scope = $installer.ProductInfo($code,'AssignmentType')
      State = $installer.ProductState($code)
    }
  }
}
function Assert-Registration([string]$Version) {
  $entries = @(Get-CorvixEntry)
  $keys = @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKCU:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
            'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
  $arp = @(Get-ItemProperty -Path $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'Corvix' })
  Write-Host "Corvix registrations $($entries.Count) ARP $($arp.Count) version $($entries.Version) expected $Version scope $($entries.Scope) state $($entries.State)"
  if ($entries.Count -ne 1 -or $entries[0].Version -ne $Version -or $entries[0].Name -ne 'Corvix' -or
      $entries[0].State -ne 5 -or $entries[0].Scope -ne '0') { throw '当前用户的产品登记异常' }
  if ($arp.Count -ne 1 -or $arp[0].PSChildName -ne $entries[0].Product -or
      !$arp[0].UninstallString -or $arp[0].SystemComponent -eq 1) { throw '卸载列表缺失、隐藏或出现冲突条目' }
  return $entries[0].Product
}

function Assert-InstallerRollback([string]$Trace) {
  # msiexec 的文件不一定使用 UTF-16。所有待核对的操作名和返回码均为 ASCII。
  $log = [IO.File]::ReadAllText($Trace)
  if ($log.Contains([char]0)) { $log = [IO.File]::ReadAllText($Trace, [Text.Encoding]::Unicode) }
  $actions = @($log -split '\r?\n' | Where-Object { $_ -match '^Action (start|ended) .*(RemoveExistingProducts|TestRollback)' })
  $actions | ForEach-Object { Write-Host $_ }
  $chain = $actions -join '|'
  if ($chain -notmatch 'Action ended [^|]*RemoveExistingProducts\. Return value 1.*Action start [^|]*TestRollback.*Action ended [^|]*TestRollback\. Return value 3') {
    throw '缺少旧版移除成功后触发指定故障的完整回执'
  }
}
