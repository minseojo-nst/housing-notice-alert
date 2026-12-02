# 작업 스케줄러 등록: 매일 09:00·12:30·18:00 + 로그온 3분 뒤, 놓친 실행은 켜질 때 수행
$ErrorActionPreference = 'Stop'
$name = 'HousingNoticeAlert'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument "`"$dir\run-hidden.vbs`"" -WorkingDirectory $dir
$triggers = @(
  New-ScheduledTaskTrigger -Daily -At '09:00'
  New-ScheduledTaskTrigger -Daily -At '12:30'
  New-ScheduledTaskTrigger -Daily -At '18:00'
)
try {
  $logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
  $logon.Delay = 'PT3M'
  $triggers += $logon
} catch { Write-Warning "로그온 트리거 생략: $($_.Exception.Message)" }
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $triggers -Settings $settings -Principal $principal `
  -Description 'LH·SH 청년 주택 공고 신규 알림' -Force | Out-Null
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State
