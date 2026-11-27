# Shared by install.ps1 and uninstall.ps1 (Windows PowerShell 5.1 compatible).
$AppName  = "DoxysMediaGrabber"
$Dest     = Join-Path $env:LOCALAPPDATA $AppName
$AppDir   = Join-Path $Dest "app"
$VenvDir  = Join-Path $Dest "venv"
$RunKey   = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$Port     = 5000
$Startup  = [Environment]::GetFolderPath("Startup")

function Write-Step($text) { Write-Host "  > $text" -ForegroundColor Gray }
function Write-Ok($text)   { Write-Host "  + $text" -ForegroundColor Green }
function Write-Warn($text) { Write-Host "  ! $text" -ForegroundColor Yellow }
function Write-Fail($text) { Write-Host "  x $text" -ForegroundColor Red }

# Stop the keep-alive launcher first (so it can't restart the server), then the server.
function Stop-Grabber {
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine }
    $launchers = $procs | Where-Object {
        ($_.CommandLine -like "*$AppName*keepalive.pyw*") -or ($_.CommandLine -like "*ServerKeepAlive.bat*")
    }
    $servers = @($procs | Where-Object { $_.CommandLine -like "*$AppName*server.py*" })
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listener) {
        $owner = $procs | Where-Object { $_.ProcessId -eq $listener.OwningProcess }
        # Only our own server: the old manual setup ran a bare "server.py" from a keep-alive .bat
        $ours = $owner -and $owner.CommandLine -like "*server.py*" -and (
            $owner.CommandLine -like "*$AppName*" -or
            (Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)" -ErrorAction SilentlyContinue).CommandLine -like "*ServerKeepAlive*")
        if ($ours) { $servers += $owner }
    }
    foreach ($p in $launchers) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch {} }
    foreach ($p in $servers) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch {} }
    if ($launchers -or $servers) { Start-Sleep -Milliseconds 800 }
}

# Older manual setups started the server from a Startup-folder script.
function Remove-LegacyStartup {
    $vbs = Join-Path $Startup "ServerKeepAlive.vbs"
    if ((Test-Path $vbs) -and ((Get-Content $vbs -Raw) -match "ServerKeepAlive|DoxysMediaGrabber")) {
        Remove-Item $vbs -Force
        Write-Ok "Removed old startup script"
    }
}
