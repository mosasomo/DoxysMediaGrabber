# Installs the Media Grabber server: copies it to %LOCALAPPDATA%, sets up Python packages
# in a private venv, and starts it in the background at every login. No admin needed.
$ErrorActionPreference = "Continue"
. (Join-Path $PSScriptRoot "common.ps1")
$Source = Join-Path (Split-Path $PSScriptRoot -Parent) "server"

function Test-Python($exe, $pre) {
    try {
        $out = & $exe @pre -c "import sys; print(sys.executable if sys.version_info >= (3, 11) else '')" 2>$null
        if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path "$out".Trim())) { return "$out".Trim() }
    } catch {}
    return $null
}

function Find-Python {
    $tries = @(
        @{ exe = "py"; pre = @("-3") },
        @{ exe = "python"; pre = @() },
        @{ exe = (Join-Path $env:LOCALAPPDATA "Programs\Python\Python312\python.exe"); pre = @() }
    )
    foreach ($t in $tries) {
        $found = Test-Python $t.exe $t.pre
        if ($found) { return $found }
    }
    return $null
}

function Test-Winget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }

function Find-Ffmpeg {
    if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { return $true }
    $winget = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet"
    if (Test-Path (Join-Path $winget "Links\ffmpeg.exe")) { return $true }
    return [bool](Get-ChildItem (Join-Path $winget "Packages") -Filter "ffmpeg.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1)
}

Write-Host ""
Write-Host "  Doxy's Media Grabber - server install" -ForegroundColor White
Write-Host ""

try {
    # 1. Python
    Write-Step "Looking for Python 3.11+"
    $python = Find-Python
    if (-not $python) {
        if (-not (Test-Winget)) { throw "Python 3.11+ not found. Install it from python.org, then run Install again." }
        Write-Step "Installing Python 3.12 (one time, takes a minute)"
        winget install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements | Out-Host
        $python = Find-Python
        if (-not $python) { throw "Python install failed. Install it from python.org, then run Install again." }
    }
    Write-Ok "Python: $python"

    # 2. Stop anything already running so files can be replaced
    Stop-Grabber
    Remove-LegacyStartup

    # 3. Copy the server
    Write-Step "Copying files to $Dest"
    New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
    foreach ($f in "server.py", "keepalive.pyw", "requirements.txt") {
        Copy-Item (Join-Path $Source $f) (Join-Path $AppDir $f) -Force -ErrorAction Stop
    }
    Write-Ok "Files copied"

    # 4. Private Python environment with Flask + yt-dlp
    $venvPy = Join-Path $VenvDir "Scripts\python.exe"
    if (-not (Test-Path $venvPy) -or -not (Test-Python $venvPy @())) {
        Write-Step "Creating Python environment"
        if (Test-Path $VenvDir) { Remove-Item $VenvDir -Recurse -Force }
        & $python -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw "Could not create the Python environment." }
    }
    Write-Step "Installing packages (Flask, yt-dlp)"
    & $venvPy -m pip install --upgrade --quiet --disable-pip-version-check -r (Join-Path $AppDir "requirements.txt")
    if ($LASTEXITCODE -ne 0) { throw "Package install failed. Check your internet connection and run Install again." }
    Write-Ok "Packages installed"

    # 5. ffmpeg (optional, lets yt-dlp save HD video with sound)
    if (Find-Ffmpeg) {
        Write-Ok "ffmpeg found"
    } elseif (Test-Winget) {
        Write-Step "Installing ffmpeg (for HD video, one time)"
        winget install --id Gyan.FFmpeg -e --scope user --silent --accept-package-agreements --accept-source-agreements | Out-Host
        if (Find-Ffmpeg) { Write-Ok "ffmpeg installed" } else { Write-Warn "ffmpeg not installed; some videos may save in lower quality" }
    } else {
        Write-Warn "ffmpeg not found; some videos may save in lower quality"
    }

    # 6. Start at login, hidden
    $pythonw = Join-Path $VenvDir "Scripts\pythonw.exe"
    $launch = "`"$pythonw`" `"$(Join-Path $AppDir 'keepalive.pyw')`""
    Set-ItemProperty -Path $RunKey -Name $AppName -Value $launch -ErrorAction Stop
    Write-Ok "Set to start automatically at login"

    # 7. Start now (with a fresh PATH so a just-installed ffmpeg is found)
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    Start-Process -FilePath $pythonw -ArgumentList "`"$(Join-Path $AppDir 'keepalive.pyw')`"" -WorkingDirectory $AppDir -WindowStyle Hidden

    Write-Step "Starting server"
    $health = $null
    for ($i = 0; $i -lt 40 -and -not $health; $i++) {
        Start-Sleep -Milliseconds 500
        try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -TimeoutSec 2 } catch {}
    }
    if (-not $health -or $health.app -ne "doxys-media-grabber") {
        throw "Server did not start. See $(Join-Path $AppDir 'logs\server.log'). Is another app using port $Port?"
    }
    Write-Ok "Server $($health.version) running"

    Write-Host ""
    Write-Host "  Done. The server now runs in the background and starts with Windows." -ForegroundColor Green
    Write-Host "  Downloads are saved to: $([Environment]::GetFolderPath('MyPictures'))\Grabbedmedia" -ForegroundColor Gray
    Write-Host ""
    exit 0
} catch {
    Write-Host ""
    Write-Fail $_.Exception.Message
    Write-Host ""
    exit 1
}
