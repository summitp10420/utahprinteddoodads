# Restart the background worker cleanly (after git pull or a worker\.env change).
#   powershell -ExecutionPolicy Bypass -File worker\restart_worker.ps1
& (Join-Path $PSScriptRoot 'stop_worker.ps1')
Start-Sleep -Seconds 2
Start-ScheduledTask -TaskName UtahPrintedDoodadsWorker
Start-Sleep -Seconds 5
# Count the venv launcher only: on Windows it starts the real python.exe as a child with the same command line.
$n = (Get-CimInstance Win32_Process -Filter "Name='python.exe'" |
      Where-Object { $_.CommandLine -like '*-m updworker run*' -and $_.ExecutablePath -like '*\.venv\*' } | Measure-Object).Count
Write-Host "workers running: $n (expect 1)"
