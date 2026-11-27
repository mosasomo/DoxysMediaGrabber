# Builds dist\DoxysMediaGrabber-<version>.zip (installer + extension + README), e.g. for a GitHub release.
# Only allowlisted files are copied, so logs, caches and private files never get in.
$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$version = (Get-Content (Join-Path $root "extension\manifest.json") -Raw | ConvertFrom-Json).version
$dist = Join-Path $root "dist"
$stage = Join-Path $env:TEMP "dmg-build-$([guid]::NewGuid().ToString('N'))"

# Compress-Archive in PowerShell 5.1 writes "\" in entry names, which non-Windows tools
# treat as part of the file name. Write "/" ourselves.
function New-Zip($from, $zipPath) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($f in Get-ChildItem $from -Recurse -File) {
            $name = $f.FullName.Substring($from.Length).TrimStart('\').Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $f.FullName, $name, [IO.Compression.CompressionLevel]::Optimal)
        }
    } finally { $zip.Dispose() }
}

function Copy-Allowed($from, $to, $patterns) {
    foreach ($pattern in $patterns) {
        foreach ($f in Get-ChildItem (Join-Path $from $pattern) -File) {
            $rel = $f.FullName.Substring($from.Length).TrimStart('\')
            $target = Join-Path $to $rel
            New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
            Copy-Item $f.FullName $target
        }
    }
}

$extFiles = @("manifest.json", "*.js", "*.html", "icons\*.png")
$installerFiles = @("Install.bat", "Uninstall.bat", "scripts\*.ps1", "server\server.py", "server\keepalive.pyw", "server\requirements.txt")

try {
    New-Item -ItemType Directory -Force -Path $dist | Out-Null
    Copy-Allowed (Join-Path $root "Installer") (Join-Path $stage "Installer") $installerFiles
    Copy-Allowed (Join-Path $root "extension") (Join-Path $stage "extension") $extFiles
    Copy-Item (Join-Path $root "README.md") $stage

    $zipPath = Join-Path $dist "DoxysMediaGrabber-$version.zip"
    Remove-Item $zipPath -ErrorAction SilentlyContinue
    New-Zip $stage $zipPath
    Write-Host ("Built {0}  ({1:N0} KB)" -f (Split-Path $zipPath -Leaf), ((Get-Item $zipPath).Length / 1KB))
} finally {
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
}
