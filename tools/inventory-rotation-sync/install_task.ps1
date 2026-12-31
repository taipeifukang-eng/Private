<#
.SYNOPSIS
  建立「輪盤每日庫存同步」的工作排程（只註冊；本檔不會自動執行同步）。
.DESCRIPTION
  FukangInventoryRotation-StockSync：每天 06:50 執行 `main.py sync`。
  - 預設用 pythonw.exe（不跳黑視窗）；log 寫在 %LOCALAPPDATA%\fukang-inventory-rotation\logs（保留 30 天）。
  - 錯過時間（關機、睡眠）開機後補跑。
  - 預設只在使用者登入時執行；要登出也跑請用系統管理員 PowerShell 加 -S4U。
.EXAMPLE
  .\install_task.ps1 -WhatIf     # 先看會做什麼
  .\install_task.ps1             # 實際建立（請用要執行排程的 Windows 帳號）
  .\install_task.ps1 -Remove
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$PythonExe,
  [string]$DailyTime = '06:50',
  [switch]$Remove,
  [switch]$S4U,
  [string]$ExtraArgs = ''   # 例如 '--guard D:\tools\dpos_ro.py'
)
$ErrorActionPreference = 'Stop'
$Main = Join-Path $PSScriptRoot 'main.py'
$Name = 'FukangInventoryRotation-StockSync'

if ($Remove) {
  if ($PSCmdlet.ShouldProcess($Name, '移除排程')) { Unregister-ScheduledTask -TaskName $Name -Confirm:$false -ErrorAction SilentlyContinue }
  return
}
if (-not $PythonExe) {
  $py = (Get-Command python -ErrorAction Stop).Source
  $pyw = Join-Path (Split-Path $py) 'pythonw.exe'
  $PythonExe = if (Test-Path $pyw) { $pyw } else { $py }
}
if (-not (Test-Path $Main)) { throw "找不到 $Main" }
$arg = "`"$Main`" sync $ExtraArgs".Trim()
$action = New-ScheduledTaskAction -Execute $PythonExe -Argument $arg -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Daily -At $DailyTime
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$logon = if ($S4U) { 'S4U' } else { 'Interactive' }
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType $logon -RunLevel Limited
if ($PSCmdlet.ShouldProcess($Name, "每日 $DailyTime 執行 $PythonExe $arg（$logon）")) {
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "已建立排程 $Name"
}
