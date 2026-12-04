#requires -Version 5.1
<#
.SYNOPSIS
  Installs KorsanMCP for Windows.

.DESCRIPTION
  Copies the MCP server and Chrome extension to a stable folder, creates a
  korsan-mcp.cmd launcher, and prints the extension path and MCP client config.
  If no source is given, uses the checkout this script lives in; otherwise
  downloads the KorsanProject/KorsanMCP archive (main). Override with
  KORSAN_REPO and KORSAN_REF.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Source .\KorsanMCP.zip

.EXAMPLE
  irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
#>
[CmdletBinding()]
param(
    [string]$Source = $env:KORSAN_SOURCE,
    [string]$InstallDir = $env:KORSAN_INSTALL_DIR,
    [string]$BinDir = $env:KORSAN_BIN_DIR
)

$ErrorActionPreference = "Stop"
$AppName = "KorsanMCP"

if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA "KorsanMCP" }
if (-not $BinDir) { $BinDir = Join-Path $InstallDir "bin" }

function Fail([string]$Message) { throw $Message }

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail "Node.js 20+ is required: https://nodejs.org/" }
$nodeMajor = & node -p "process.versions.node.split('.')[0]"
if (-not $nodeMajor -or [int]$nodeMajor -lt 20) {
    Fail "Node.js 20+ is required (found $(& node -v))."
}

if (-not $Source -and $PSScriptRoot) {
    $checkout = Split-Path $PSScriptRoot -Parent
    if (Test-Path (Join-Path $checkout "mcp\server.mjs")) { $Source = $checkout }
}
if (-not $Source) {
    $repo = if ($env:KORSAN_REPO) { $env:KORSAN_REPO } else { "KorsanProject/KorsanMCP" }
    $ref = if ($env:KORSAN_REF) { $env:KORSAN_REF } else { "main" }
    $Source = "https://github.com/$repo/archive/$ref.zip"
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("korsan-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

function Expand-Source([string]$PathOrUrl, [string]$Destination) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    $archive = $PathOrUrl
    if ($PathOrUrl -match '^https?://') {
        $extension = if ($PathOrUrl -match '\.zip($|\?)') { ".zip" } else { ".tar.gz" }
        $archive = Join-Path $TempDir ("source" + $extension)
        Write-Host "Downloading $PathOrUrl"
        Invoke-WebRequest -Uri $PathOrUrl -OutFile $archive -UseBasicParsing
    }
    if ($archive -match '\.zip$') {
        Expand-Archive -Path $archive -DestinationPath $Destination -Force
    } else {
        # Prefer Windows' bsdtar: Git's GNU tar reads "C:\..." as a remote host.
        $systemTar = Join-Path $env:SystemRoot "System32\tar.exe"
        if (Test-Path $systemTar) {
            & $systemTar -xzf $archive -C $Destination
        } else {
            & tar --force-local -xzf $archive -C $Destination
        }
        if ($LASTEXITCODE -ne 0) { Fail "Could not extract $archive (tar is required)." }
    }
}

function Find-SourceRoot([string]$Root) {
    $server = Get-ChildItem -Path $Root -Recurse -Depth 4 -Filter "server.mjs" -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Directory.Name -eq "mcp" } |
        Select-Object -First 1
    if (-not $server) { Fail "The source does not contain mcp/server.mjs." }
    return Split-Path $server.Directory.FullName -Parent
}

try {
    $sourceRoot = $null
    if ($Source -match '^https?://') {
        Expand-Source -PathOrUrl $Source -Destination (Join-Path $TempDir "unpack")
        $sourceRoot = Find-SourceRoot (Join-Path $TempDir "unpack")
    } elseif ($Source -match '^file://') {
        $Source = ([Uri]$Source).LocalPath
    }

    if (-not $sourceRoot) {
        if (Test-Path $Source -PathType Container) {
            if (-not (Test-Path (Join-Path $Source "mcp\server.mjs"))) {
                Fail "Not a KorsanMCP checkout: $Source"
            }
            $sourceRoot = (Resolve-Path $Source).Path
        } elseif (Test-Path $Source -PathType Leaf) {
            Expand-Source -PathOrUrl $Source -Destination (Join-Path $TempDir "unpack")
            $sourceRoot = Find-SourceRoot (Join-Path $TempDir "unpack")
        } else {
            Fail "Source not found: $Source"
        }
    }

    $stage = Join-Path $TempDir "app"
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    foreach ($item in @("mcp", "shared", "extension", "bin", "package.json", "README.md", "README.tr.md", "LICENSE", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md")) {
        $from = Join-Path $sourceRoot $item
        if (Test-Path $from) {
            Copy-Item -Path $from -Destination (Join-Path $stage $item) -Recurse -Force
        }
    }
    if (-not (Test-Path (Join-Path $stage "mcp\server.mjs"))) {
        Fail "Install failed: mcp/server.mjs is missing from the staged copy."
    }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
    $app = Join-Path $InstallDir "app"
    $old = Join-Path $InstallDir "app.old"
    if (Test-Path $old) { Remove-Item $old -Recurse -Force }
    if (Test-Path $app) { Move-Item $app $old }
    try {
        Move-Item $stage $app
    } catch {
        if (Test-Path $old) { Move-Item $old $app }
        throw
    }
    if (Test-Path $old) { Remove-Item $old -Recurse -Force -ErrorAction SilentlyContinue }

    $launcher = Join-Path $BinDir "korsan-mcp.cmd"
    $launcherLines = @(
        "@echo off",
        "node `"$app\mcp\server.mjs`" %*"
    )
    Set-Content -Path $launcher -Value $launcherLines -Encoding ASCII

    $version = "unknown"
    try {
        $package = Get-Content (Join-Path $app "package.json") -Raw | ConvertFrom-Json
        if ($package.version) { $version = $package.version }
    } catch { }

    $serverPath = Join-Path $app "mcp\server.mjs"
    $extensionPath = Join-Path $app "extension"
    $jsonPath = $serverPath.Replace("\", "\\")
    $launcherJson = $launcher.Replace("\", "\\")

    $openCodeSnippet = @"
{
  "mcp": {
    "korsan": {
      "type": "local",
      "command": ["$launcherJson"],
      "enabled": true
    }
  }
}
"@
    $genericSnippet = @"
{
  "mcpServers": {
    "korsan": {
      "command": "node",
      "args": ["$jsonPath"]
    }
  }
}
"@

    function Get-OpenCodeConfigPath {
        $candidates = @()
        if ($env:XDG_CONFIG_HOME) { $candidates += (Join-Path $env:XDG_CONFIG_HOME "opencode\opencode.json") }
        if ($env:USERPROFILE) { $candidates += (Join-Path $env:USERPROFILE ".config\opencode\opencode.json") }
        foreach ($c in $candidates) { if (Test-Path $c) { return $c } }
        if ($env:XDG_CONFIG_HOME) { return (Join-Path $env:XDG_CONFIG_HOME "opencode\opencode.json") }
        if ($env:USERPROFILE) { return (Join-Path $env:USERPROFILE ".config\opencode\opencode.json") }
        return $null
    }

    function Add-ToOpenCodeConfig {
        $cfgPath = Get-OpenCodeConfigPath
        if (-not $cfgPath) { Write-Host "OpenCode config path not found."; return }
        $cfgDir = Split-Path $cfgPath -Parent
        if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }

        $cfg = $null
        if (Test-Path $cfgPath) {
            try { $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json } catch { $cfg = $null }
            if (-not $cfg) {
                Write-Host "Could not read existing opencode.json; add manually:"
                Write-Host $openCodeSnippet
                return
            }
        } else {
            $cfg = [pscustomobject]@{}
        }

        if (-not ($cfg.PSObject.Properties.Name -contains "mcp")) {
            $cfg | Add-Member -NotePropertyName "mcp" -NotePropertyValue ([pscustomobject]@{})
        }
        $mcp = $cfg.mcp
        $entry = [pscustomobject]@{
            type = "local"
            command = @($launcher)
            enabled = $true
        }
        if ($mcp.PSObject.Properties.Name -contains "korsan") {
            $mcp.korsan = $entry
        } else {
            $mcp | Add-Member -NotePropertyName "korsan" -NotePropertyValue $entry
        }

        if (Test-Path $cfgPath) {
            $backup = "$cfgPath.bak-korsan"
            Copy-Item $cfgPath $backup -Force
            Write-Host "Backup: $backup"
        }
        $cfg | ConvertTo-Json -Depth 30 | Set-Content -Path $cfgPath -Encoding UTF8
        Write-Host "Added to OpenCode config: $cfgPath"
    }

    Write-Host ""
    Write-Host "$AppName $version installed."
    Write-Host "  Extension: $extensionPath"
    Write-Host "  Launcher:  $launcher"

    $interactive = $false
    try { $interactive = -not [Console]::IsInputRedirected } catch { $interactive = $false }

    if ($interactive) {
        while ($true) {
            Write-Host ""
            Write-Host "Next step:"
            Write-Host "  1) Add to OpenCode"
            Write-Host "  2) Show MCP config"
            Write-Host "  3) Show extension path"
            Write-Host "  4) Exit"
            $choice = Read-Host "Choice [1-4]"
            switch ($choice) {
                "1" { Add-ToOpenCodeConfig }
                "2" {
                    Write-Host ""
                    Write-Host "OpenCode (opencode.json > mcp):"
                    Write-Host $openCodeSnippet
                    Write-Host ""
                    Write-Host "Claude Desktop / generic MCP (mcpServers):"
                    Write-Host $genericSnippet
                }
                "3" {
                    Write-Host "Extension: $extensionPath"
                    Write-Host "chrome://extensions -> Developer mode -> Load unpacked"
                }
                "4" { break }
                default { Write-Host "Invalid choice." }
            }
        }
    } else {
        Write-Host ""
        Write-Host "OpenCode (opencode.json > mcp):"
        Write-Host $openCodeSnippet
        Write-Host "Extension: chrome://extensions -> Developer mode -> Load unpacked -> $extensionPath"
    }
} finally {
    Remove-Item $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
