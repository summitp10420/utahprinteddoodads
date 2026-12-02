# Runs the worker and restarts it if it exits (crash, network loss, update).
# Started at logon by the scheduled task from install_task.ps1, or by hand:
#   powershell -ExecutionPolicy Bypass -File worker\run_worker.ps1
$ErrorActionPreference = 'Continue'
$worker = $PSScriptRoot
$python = Join-Path (Split-Path $worker -Parent) '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) { throw "Python venv not found at $python (see docs/DESKTOP_SETUP.md)" }

Set-Location $worker
# Only one worker at a time: end any worker left over from an earlier start (e.g. after
# Stop-ScheduledTask, which doesn't stop this script's Python child).
Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
    Where-Object { $_.CommandLine -like '*-m updworker run*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
while ($true) {
    & $python -m updworker run
    $code = $LASTEXITCODE
    if ($code -eq 1) {
        # Exit code 1 = configuration problem (missing .env, Bambu Studio not found): retrying won't help soon.
        Write-Host "worker exited with a configuration problem; retrying in 5 minutes (see worker\work\logs\worker.log)"
        Start-Sleep -Seconds 300
    } else {
        Write-Host "worker exited with code $code; restarting in 10 seconds"
        Start-Sleep -Seconds 10
    }
}
