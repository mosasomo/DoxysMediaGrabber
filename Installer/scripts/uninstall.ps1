# Removes the Media Grabber server: stops it, removes the login entry and its files.
# Downloaded media in Pictures\Grabbedmedia is kept.
$ErrorActionPreference = "Continue"
. (Join-Path $PSScriptRoot "common.ps1")

Write-Host ""
Write-Host "  Doxy's Media Grabber - uninstall" -ForegroundColor White
Write-Host ""

Stop-Grabber
Write-Ok "Server stopped"

if (Get-ItemProperty -Path $RunKey -Name $AppName -ErrorAction SilentlyContinue) {
    Remove-ItemProperty -Path $RunKey -Name $AppName
}
Write-Ok "Removed from startup"
Remove-LegacyStartup

if (Test-Path $Dest) {
    Remove-Item $Dest -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $Dest) { Write-Warn "Some files in $Dest are in use; delete that folder after a restart" }
    else { Write-Ok "Removed $Dest" }
}

Write-Host ""
Write-Host "  Done. Your downloads in Pictures\Grabbedmedia were kept." -ForegroundColor Green
Write-Host "  To remove the browser extension: chrome://extensions > Remove." -ForegroundColor Gray
Write-Host ""
