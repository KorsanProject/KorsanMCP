# Record a terminal demo (Windows PowerShell).
# Requires asciinema: winget install asciinema.asciinema
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
if (-not (Get-Command asciinema -ErrorAction SilentlyContinue)) {
    Write-Host "asciinema not found. Install it first, e.g.: winget install asciinema.asciinema"
    exit 1
}
$cast = Join-Path $root "docs\demo.cast"
Push-Location $root
try {
    asciinema record $cast --command "node scripts/demo.mjs"
    Write-Host "Wrote $cast"
} finally {
    Pop-Location
}
