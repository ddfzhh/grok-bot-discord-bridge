param([switch]$AtBoot)
$ErrorActionPreference = 'Stop'
$name = 'Grok Bot Discord Bridge'
$root = $PSScriptRoot
$user = "$env:USERDOMAIN\$env:USERNAME"
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $root `
    -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "{0}"' -f (Join-Path $root 'Start-Bridge.ps1'))
$triggers = @(New-ScheduledTaskTrigger -AtLogOn -User $user)
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -DontStopOnIdleEnd -ExecutionTimeLimit ([TimeSpan]::Zero)
$common = @{ TaskName = $name; Action = $action; Settings = $settings; Force = $true; Description = 'Discord @mention bridge to a webhook' }
if ($AtBoot) {
    $triggers += New-ScheduledTaskTrigger -AtStartup
    $cred = Get-Credential -UserName $user -Message 'Windows password for this account, so the Discord bridge can start at boot'
    Register-ScheduledTask @common -Trigger $triggers -User $user -Password $cred.GetNetworkCredential().Password -RunLevel Limited | Out-Null
    $cred = $null
} else {
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask @common -Trigger $triggers -Principal $principal | Out-Null
}
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State | Format-Table -AutoSize
