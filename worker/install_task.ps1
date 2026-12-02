# Registers a Windows scheduled task that starts the worker when you log on, in the background,
# and restarts it if it stops. Runs as your user: no admin rights or extra software needed.
#
#   Install:   powershell -ExecutionPolicy Bypass -File worker\install_task.ps1
#   Remove:    powershell -ExecutionPolicy Bypass -File worker\install_task.ps1 -Uninstall
#   Status:    Get-ScheduledTask -TaskName UtahPrintedDoodadsWorker | Get-ScheduledTaskInfo
#
# Also set Windows to never sleep while plugged in (docs/DESKTOP_SETUP.md section 3), or the site
# shows "down for maintenance" whenever the PC sleeps.
param([switch]$Uninstall)
$name = 'UtahPrintedDoodadsWorker'

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed scheduled task $name"
    return
}

$script = Join-Path $PSScriptRoot 'run_worker.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`"" `
    -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Utah Printed Doodads slicing worker (worker\run_worker.ps1)' -Force | Out-Null
Write-Host "Registered scheduled task $name. Start it now with: Start-ScheduledTask -TaskName $name"
