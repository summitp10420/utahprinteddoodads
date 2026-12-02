# Stops the background worker: the scheduled task AND the Python process it started.
# (Stop-ScheduledTask alone only stops the PowerShell wrapper; Python keeps running old code.)
#   powershell -ExecutionPolicy Bypass -File worker\stop_worker.ps1
Stop-ScheduledTask -TaskName UtahPrintedDoodadsWorker -ErrorAction SilentlyContinue
$procs = Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
    Where-Object { $_.CommandLine -like '*-m updworker run*' }
foreach ($p in $procs) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "stopped worker process $($p.ProcessId)"
}
if (-not $procs) { Write-Host 'no worker process was running' }
