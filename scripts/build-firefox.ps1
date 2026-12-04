$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$src = Join-Path $root 'extension'
$out = Join-Path $root 'extension-firefox'

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Path $out | Out-Null
Copy-Item -Path (Join-Path $src '*') -Destination $out -Recurse -Force
$ff = Join-Path $out 'manifest.firefox.json'
$target = Join-Path $out 'manifest.json'
if (Test-Path $ff) { Move-Item $ff $target -Force }
Remove-Item (Join-Path $out 'manifest.firefox.json') -ErrorAction SilentlyContinue
Write-Host "Firefox extension built at: $out"
Write-Host "Load it in Firefox via about:debugging -> This Firefox -> Load Temporary Add-on -> $out\manifest.json"