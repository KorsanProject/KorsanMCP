#requires -Version 5.1
<#
.SYNOPSIS
  Uninstalls KorsanMCP from Windows.

.DESCRIPTION
  Removes the installed app folder, the korsan-mcp.cmd launcher, and empty
  install/bin folders. Thread history, the Chrome extension and site sessions
  are kept. Use -RemovePath to also remove the launcher folder from the user PATH.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1 -Force

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1 -RemovePath -Force
#>
[CmdletBinding()]
param(
    [string]$InstallDir = $env:KORSAN_INSTALL_DIR,
    [string]$BinDir = $env:KORSAN_BIN_DIR,
    [switch]$RemovePath,
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$AppName = "KorsanMCP"

function Fail([string]$Message) { throw $Message }

if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA "KorsanMCP" }
if (-not $BinDir) { $BinDir = Join-Path $InstallDir "bin" }

if ($InstallDir -match '^[A-Za-z]:\\?$') { Fail "Refusing to use a drive root as InstallDir." }
if ($BinDir -match '^[A-Za-z]:\\?$') { Fail "Refusing to use a drive root as BinDir." }

$App = Join-Path $InstallDir "app"
$Old = Join-Path $InstallDir "app.old"
$Launcher = Join-Path $BinDir "korsan-mcp.cmd"

function Test-App([string]$Path) {
    if (-not (Test-Path $Path -PathType Container)) { return $false }
    return (Test-Path (Join-Path $Path "mcp\server.mjs")) -or (Test-Path (Join-Path $Path "extension\manifest.json"))
}

function Test-Launcher([string]$Path) {
    if (-not (Test-Path $Path -PathType Leaf)) { return $false }
    return [bool](Select-String -Path $Path -Pattern "server.mjs" -Quiet -ErrorAction SilentlyContinue)
}

Write-Host "$AppName uninstall"
Write-Host ""
Write-Host "Will remove:"

$found = $false
if (Test-App $App) {
    Write-Host "  $App"
    $found = $true
} elseif (Test-Path $App) {
    Write-Host "  warning: $App does not look like a KorsanMCP install; it will not be touched."
}

if (Test-App $Old) {
    Write-Host "  $Old"
    $found = $true
} elseif (Test-Path $Old) {
    Write-Host "  warning: $Old does not look like a KorsanMCP install; it will not be touched."
}

if (Test-Launcher $Launcher) {
    Write-Host "  $Launcher"
    $found = $true
} elseif (Test-Path $Launcher) {
    Write-Host "  warning: $Launcher does not look like the KorsanMCP launcher; it will not be touched."
}

if ($RemovePath) {
    Write-Host "  $BinDir from the user PATH"
}

if (-not $found -and -not $RemovePath) {
    Write-Host "  (nothing found)"
    Write-Host ""
    Write-Host "Nothing to remove."
    return
}

Write-Host ""
Write-Host "Will keep:"
Write-Host "  thread history, the Chrome extension and site sessions"

if (-not $Force) {
    try {
        $answer = Read-Host "Continue? [y/N]"
    } catch {
        Write-Host "Aborted (no input; use -Force)."
        return
    }
    if ($answer -notmatch '^(y|yes)$') {
        Write-Host "Aborted."
        return
    }
}

if (Test-App $App) {
    try {
        Remove-Item $App -Recurse -Force
        Write-Host "removed $App"
    } catch {
        Fail "Could not remove $App. Close running MCP clients and retry. $_"
    }
}

if (Test-App $Old) {
    try {
        Remove-Item $Old -Recurse -Force
        Write-Host "removed $Old"
    } catch {
        Fail "Could not remove $Old. $_"
    }
}

if (Test-Launcher $Launcher) {
    try {
        Remove-Item $Launcher -Force
        Write-Host "removed $Launcher"
    } catch {
        Fail "Could not remove $Launcher. $_"
    }
}

if (Test-Path $BinDir) {
    $binItems = @(Get-ChildItem $BinDir -Force -ErrorAction SilentlyContinue)
    if ($binItems.Count -eq 0) {
        Remove-Item $BinDir -Force
        Write-Host "removed empty $BinDir"
    }
}

if (Test-Path $InstallDir) {
    $threadHome = if ($env:KORSAN_MCP_HOME) { $env:KORSAN_MCP_HOME } else { Join-Path $env:USERPROFILE ".korsan-mcp" }
    $threadFile = Join-Path $threadHome "threads.json"
    if (Test-Path $threadFile) {
        Write-Host "kept thread history: $threadFile"
    }

    $installItems = @(Get-ChildItem $InstallDir -Force -ErrorAction SilentlyContinue)
    if ($installItems.Count -eq 0) {
        Remove-Item $InstallDir -Force
        Write-Host "removed empty $InstallDir"
    }
}

if ($RemovePath) {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    if ($userPath) {
        $entries = @($userPath -split ';')
        $binTrim = $BinDir.TrimEnd('\')
        $newEntries = @($entries | Where-Object { $_.Trim().TrimEnd('\') -ne $binTrim })
        if ($newEntries.Count -ne $entries.Count) {
            [Environment]::SetEnvironmentVariable("Path", ($newEntries -join ';'), "User")
            Write-Host "removed $BinDir from the user PATH"
            Write-Host "restart your terminal for the change to take effect"
        } else {
            Write-Host "$BinDir is not in the user PATH"
        }
    } else {
        Write-Host "the user PATH is empty; nothing to remove"
    }
} else {
    Write-Host "PATH entries were left unchanged (use -RemovePath)."
}

Write-Host ""
Write-Host "Done."
Write-Host "If the extension is still listed in Chrome, remove it at chrome://extensions."
