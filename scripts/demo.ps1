# One-command KorsanMCP demo (Windows PowerShell).
$ErrorActionPreference = "Continue"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
node (Join-Path $root "scripts\demo.mjs")
exit $LASTEXITCODE
