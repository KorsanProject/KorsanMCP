#requires -Version 5.1
<#
.SYNOPSIS
  Installs KorsanMCP for Windows.

.DESCRIPTION
  Copies the MCP server and browser extensions to a stable folder, creates a
  korsan-mcp.cmd launcher, and can configure the client and open the browser's
  extension setup page.
  If no source is given, uses the checkout this script lives in; otherwise
  downloads the KorsanProject/KorsanMCP archive (main). Override with
  KORSAN_REPO and KORSAN_REF.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Source .\KorsanMCP.zip

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Client opencode -Quick

.EXAMPLE
  irm https://raw.githubusercontent.com/KorsanProject/KorsanMCP/main/scripts/install.ps1 | iex
#>
[CmdletBinding()]
param(
    [string]$Source = $env:KORSAN_SOURCE,
    [string]$InstallDir = $env:KORSAN_INSTALL_DIR,
    [string]$BinDir = $env:KORSAN_BIN_DIR,
    [string]$Client,
    [switch]$Quick,
    [switch]$Agent,
    [string]$Browser,
    [string]$BrowserPath,
    [switch]$ConfigureClient,
    [switch]$OpenExtensionSetup
)

$ErrorActionPreference = "Stop"
$AppName = "KorsanMCP"
$agentRelease = [version]"2.10.0"

if (-not $InstallDir) { $InstallDir = Join-Path $env:LOCALAPPDATA "KorsanMCP" }
if (-not $BinDir) { $BinDir = Join-Path $InstallDir "bin" }
$InstallDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($InstallDir)
$BinDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BinDir)

function Fail([string]$Message) { throw $Message }

if ($Agent) {
    $Quick = $true
    if (!$Client) { $Client = "auto" }
}
if ($Quick -and -not $Client) { Fail "-Quick requires -Client." }
if ($ConfigureClient -and -not $Client) { Fail "-ConfigureClient requires -Client." }
if ($BrowserPath -and -not $Browser) { Fail "-BrowserPath requires -Browser." }
$browserArgs = @()
if ($Browser) { $browserArgs += @("--browser", $Browser) }
if ($BrowserPath) { $browserArgs += @("--browser-path", $BrowserPath) }
$app = Join-Path $InstallDir "app"
$launcher = Join-Path $BinDir "korsan-mcp.cmd"
$payloadItems = @("mcp", "shared", "extension", "bin", "package.json", "README.md", "README.tr.md", "INSTALL.md", "docs", "LICENSE", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md")
$archiveRecord = Join-Path $app ".source-sha256"
$archiveHash = $null

function Test-InstalledApp {
    if (!(Test-Path -LiteralPath (Join-Path $app "mcp\server.mjs") -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $app "mcp\setup.mjs") -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $app "extension\manifest.json") -PathType Leaf) -or
        !(Test-Path -LiteralPath $launcher -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $app -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return $false }
    return !$Agent -or ((Test-Path -LiteralPath (Join-Path $app "mcp\agent-setup.mjs") -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $app "mcp\lib\active-client.mjs") -PathType Leaf))
}

function Test-AgentRelease([string]$Value) {
    $actual = $null
    return $Value -cmatch '^[0-9]+\.[0-9]+\.[0-9]+$' -and [version]::TryParse($Value, [ref]$actual) -and $actual -ge $agentRelease
}

function Test-InstalledAgentRelease {
    if (!(Test-InstalledApp)) { return $false }
    try {
        $installedPackage = [IO.File]::ReadAllText((Join-Path $app "package.json")) | ConvertFrom-Json
        return Test-AgentRelease $installedPackage.version
    } catch {
        return $false
    }
}

function Invoke-QuickSetup([switch]$Unchanged) {
    if ($Agent) {
        & node (Join-Path $app "mcp\agent-setup.mjs") $Client @browserArgs
    } else {
        $quickArgs = @()
        if ($Unchanged) { $quickArgs += "--unchanged" }
        & node (Join-Path $app "mcp\server.mjs") setup quick $Client @quickArgs @browserArgs
    }
    if ($LASTEXITCODE -ne 0) { Fail "Could not finish setup for $Client. See the setup error above." }
}

function Invoke-ReusedQuickSetup {
    if (!$Agent) {
        Write-Host "$AppName source is unchanged. Using the installed files."
        Write-Host "  Launcher:  $launcher"
    }
    Invoke-QuickSetup -Unchanged
}

function Get-PayloadHash([string]$Root) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $prefix = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
        $pending = [Collections.Generic.Queue[string]]::new()
        $records = [Collections.Generic.List[string]]::new()
        foreach ($item in $payloadItems) {
            $path = [IO.Path]::Combine($prefix, $item)
            if ([IO.File]::Exists($path) -or [IO.Directory]::Exists($path)) { $pending.Enqueue($path) }
        }
        while ($pending.Count) {
            $path = $pending.Dequeue()
            $attributes = [IO.File]::GetAttributes($path)
            if ($attributes -band [IO.FileAttributes]::ReparsePoint) { return }
            $relative = $path.Substring($prefix.Length)
            if ($attributes -band [IO.FileAttributes]::Directory) {
                $records.Add("directory " + $relative)
                foreach ($child in [IO.Directory]::EnumerateFileSystemEntries($path)) { $pending.Enqueue($child) }
            } else {
                $stream = [IO.File]::OpenRead($path)
                try { $fileHash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
                finally { $stream.Dispose() }
                $records.Add($fileHash + " " + $relative)
            }
        }
        $records.Sort([StringComparer]::Ordinal)
        $bytes = [Text.Encoding]::UTF8.GetBytes($records -join [Environment]::NewLine)
        return [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '')
    } catch {
        # If the payload cannot be read completely, use the normal install path.
        return
    } finally {
        $sha.Dispose()
    }
}

function Get-LauncherLines([string]$ServerPath) {
    # Use Node to escape paths with characters that may be interpreted in a file URI.
    if ($ServerPath -cmatch '^[A-Za-z]:\\[A-Za-z0-9 ._()\\-]+$') {
        $serverUri = [Uri]::new($ServerPath).AbsoluteUri
    } else {
        $serverUri = & node -e 'process.stdout.write(require(process.argv[1]).pathToFileURL(process.argv[2]).href)' node:url $ServerPath
        if ($LASTEXITCODE -ne 0 -or !$serverUri) { Fail "Could not generate the launcher path." }
    }
    $serverUri = $serverUri.Replace("%", "%%")
    @(
        "@echo off",
        "setlocal DisableDelayedExpansion",
        ('node --input-type=module -e "await import(process.argv[1])" "{0}" %*' -f $serverUri)
    )
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Fail "Node.js 20+ is required: https://nodejs.org/" }
$nodeMajor = $null
if ($Quick -and $node.CommandType -eq "Application" -and $node.Source -like "*.exe") {
    $nodeInfo = [Diagnostics.FileVersionInfo]::GetVersionInfo($node.Source)
    if ($nodeInfo.ProductName -eq "Node.js" -and $nodeInfo.FileMajorPart -gt 0) { $nodeMajor = $nodeInfo.FileMajorPart }
}
if (!$nodeMajor) { $nodeMajor = & node -p "process.versions.node.split('.')[0]" }
if (-not $nodeMajor -or [int]$nodeMajor -lt 20) {
    Fail "Node.js 20+ is required (found $(& node -v))."
}

if (-not $Source -and $PSScriptRoot) {
    $checkout = Split-Path $PSScriptRoot -Parent
    if (Test-Path (Join-Path $checkout "mcp\server.mjs")) { $Source = $checkout }
}
$defaultAgentSource = $Agent -and !$Source -and !$env:KORSAN_REPO -and !$env:KORSAN_REF
if ($defaultAgentSource -and (Test-InstalledAgentRelease)) {
    Invoke-QuickSetup
    return
}
if (-not $Source) {
    $repo = if ($env:KORSAN_REPO) { $env:KORSAN_REPO } else { "KorsanProject/KorsanMCP" }
    $ref = if ($env:KORSAN_REF) { $env:KORSAN_REF } else { "main" }
    $Source = "https://github.com/$repo/archive/$ref.zip"
}
if ($Source -match '^file://') { $Source = ([Uri]$Source).LocalPath }

if ($Quick -and $Source -notmatch '^https?://') {
    if (Test-Path -LiteralPath $Source -PathType Leaf) {
        $archiveHash = (Get-FileHash -LiteralPath $Source -Algorithm SHA256).Hash
    }
    if (Test-InstalledApp) {
        $expectedPayload = $null
        if ($archiveHash) {
            $record = @(Get-Content -LiteralPath $archiveRecord -TotalCount 2 -ErrorAction SilentlyContinue)
            if ($record.Count -eq 2 -and $record[0] -ceq $archiveHash) { $expectedPayload = $record[1] }
        } elseif (Test-Path -LiteralPath $Source -PathType Container) {
            $expectedPayload = Get-PayloadHash (Resolve-Path -LiteralPath $Source).ProviderPath
        }
        if ($expectedPayload -and $expectedPayload -ceq (Get-PayloadHash $app)) {
            $lines = Get-LauncherLines (Join-Path $app "mcp\server.mjs")
            $expectedLauncher = ($lines -join [Environment]::NewLine) + [Environment]::NewLine
            if ((Get-Content -LiteralPath $launcher -Raw -ErrorAction SilentlyContinue) -ceq $expectedLauncher) {
                Invoke-ReusedQuickSetup
                return
            }
        }
    }
}

$TempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("korsan-install-" + [Guid]::NewGuid().ToString("N"))
$stage = $null
$sourceRecord = Join-Path $app ".source-etag"
$downloadTag = $null
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

function Get-SourceTag([string]$Url) {
    if (!(Test-InstalledApp) -or !(Test-Path -LiteralPath $sourceRecord -PathType Leaf)) { return }
    $record = @(Get-Content -LiteralPath $sourceRecord -TotalCount 2 -ErrorAction SilentlyContinue)
    if ($record.Count -eq 2 -and $record[0] -ceq $Url -and $record[1] -cmatch '^(W/)?"[!#-~]{1,250}"$') { return $record[1] }
}

function Request-Archive([string]$Url, [string]$Archive) {
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($Quick -and $curl) {
        $headers = Join-Path $TempDir "response-headers"
        $curlArgs = @('--location', '--fail', '--silent', '--show-error', '--connect-timeout', '5', '--output', $Archive,
            '--dump-header', $headers, '--write-out', '%{http_code}')
        $etag = if (!$defaultAgentSource) { Get-SourceTag $Url }
        if ($etag) {
            $condition = Join-Path $TempDir "request-headers"
            Set-Content -LiteralPath $condition -Encoding ASCII -Value "If-None-Match: $etag"
            $curlArgs += @('--header', ('@' + $condition))
        }
        try { $code = & $curl.Source @curlArgs -- $Url } catch { $code = "" }
        if ($LASTEXITCODE -eq 0 -and $code -eq '304' -and $etag -and (Get-SourceTag $Url) -ceq $etag) {
            return @{ unchanged = $true }
        }
        if ($LASTEXITCODE -eq 0 -and $code -eq '200') {
            $lastTag = $null
            foreach ($line in Get-Content -LiteralPath $headers) {
                if ($line -match '^HTTP/') { $lastTag = $null }
                if ($line -match '^ETag:\s*((?:W/)?"[!#-~]{1,250}")\s*$') { $lastTag = $Matches[1] }
            }
            return @{ etag = $lastTag }
        }
    }
    if (!$Agent) { Write-Host "Downloading $Url" }
    $ProgressPreference = "SilentlyContinue"
    Invoke-WebRequest -Uri $Url -OutFile $Archive -UseBasicParsing
    return @{}
}

function Expand-Source([string]$Archive, [string]$Destination) {
    New-Item -ItemType Directory -Path $Destination -Force | Out-Null
    if ($archive -match '\.zip$') {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $Destination)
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
    $server = Get-ChildItem -LiteralPath $Root -Recurse -Depth 4 -Filter "server.mjs" -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Directory.Name -eq "mcp" } |
        Select-Object -First 1
    if (-not $server) { Fail "The source does not contain mcp/server.mjs." }
    return Split-Path $server.Directory.FullName -Parent
}

try {
    $sourceRoot = $null
    if ($Source -match '^https?://') {
        $archiveName = if ($Source -match '\.zip($|\?)') { "source.zip" } else { "source.tar.gz" }
        $archive = Join-Path $TempDir $archiveName
        $response = Request-Archive $Source $archive
        if ($response.unchanged) {
            Invoke-ReusedQuickSetup
            return
        }
        $downloadTag = $response.etag
        Expand-Source -Archive $archive -Destination (Join-Path $TempDir "unpack")
        $sourceRoot = Find-SourceRoot (Join-Path $TempDir "unpack")
    }

    if (-not $sourceRoot) {
        if (Test-Path -LiteralPath $Source -PathType Container) {
            if (-not (Test-Path -LiteralPath (Join-Path $Source "mcp\server.mjs"))) {
                Fail "Not a KorsanMCP checkout: $Source"
            }
            $sourceRoot = (Resolve-Path -LiteralPath $Source).Path
        } elseif (Test-Path -LiteralPath $Source -PathType Leaf) {
            Expand-Source -Archive $Source -Destination (Join-Path $TempDir "unpack")
            $sourceRoot = Find-SourceRoot (Join-Path $TempDir "unpack")
        } else {
            Fail "Source not found: $Source"
        }
    }

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null
    $stage = Join-Path $InstallDir (".app-stage-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $stage | Out-Null
    foreach ($item in $payloadItems) {
        $from = Join-Path $sourceRoot $item
        if (Test-Path -LiteralPath $from) {
            Copy-Item -LiteralPath $from -Destination (Join-Path $stage $item) -Recurse -Force
        }
    }
    $stagedServer = Join-Path $stage "mcp\server.mjs"
    if (!(Test-Path -LiteralPath $stagedServer -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $stage "extension\manifest.json") -PathType Leaf)) {
        Fail "The staged source is missing the server or browser extension."
    }
    if ($Agent -and !(Test-Path -LiteralPath (Join-Path $stage "mcp\agent-setup.mjs") -PathType Leaf)) {
        Fail "This source version does not support -Agent."
    }
    if ($Agent -and $Client -eq "auto" -and !(Test-Path -LiteralPath (Join-Path $stage "mcp\lib\active-client.mjs") -PathType Leaf)) {
        Fail "This source version requires an explicit -Client for agent setup."
    }
    $package = Get-Content -LiteralPath (Join-Path $stage "package.json") -Raw | ConvertFrom-Json
    if ($defaultAgentSource -and !(Test-AgentRelease $package.version)) {
        Fail "The source package version ($($package.version)) is older than the installer requires ($agentRelease), or invalid."
    }
    if ((Test-Path -LiteralPath (Join-Path $app "extension-firefox\manifest.json") -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $stage "mcp\lib\browser-setup.mjs") -PathType Leaf)) {
        & node $stagedServer setup extension --browser firefox --json | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail "Could not prepare the Firefox-based extension." }
    }
    if ($Client -and (!$Agent -or $Client -ne "auto")) {
        if ($Client.StartsWith("-") -or $Client -in @("doctor", "extension", "instructions", "quick")) { Fail "Invalid client profile: $Client" }
        if (!(Test-Path -LiteralPath (Join-Path $stage "mcp\setup.mjs") -PathType Leaf)) {
            Fail "This source version has no client setup command."
        }
        & node $stagedServer setup $Client | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail "Invalid client profile: $Client" }
    }
    if ($downloadTag) {
        [IO.File]::WriteAllLines((Join-Path $stage ".source-etag"), [string[]]@($Source, $downloadTag), [Text.UTF8Encoding]::new($false))
    }
    if ($archiveHash -and $archiveHash -ceq (Get-FileHash -LiteralPath $Source -Algorithm SHA256 -ErrorAction SilentlyContinue).Hash) {
        $payloadHash = Get-PayloadHash $stage
        if ($payloadHash) {
            [IO.File]::WriteAllLines((Join-Path $stage ".source-sha256"), [string[]]@($archiveHash, $payloadHash), [Text.Encoding]::ASCII)
        }
    }

    $old = Join-Path $InstallDir "app.old"
    foreach ($slot in @($app, $old)) {
        if (Test-Path -LiteralPath $slot) {
            $folder = Get-Item -LiteralPath $slot -Force
            if (($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                !(Test-Path -LiteralPath (Join-Path $slot "mcp\server.mjs") -PathType Leaf)) {
                Fail "Not a KorsanMCP installation: $slot"
            }
        }
    }
    if (Test-Path -LiteralPath $app) {
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
        Move-Item -LiteralPath $app -Destination $old
    }
    try {
        Move-Item -LiteralPath $stage -Destination $app
    } catch {
        if ((Test-Path -LiteralPath $old) -and !(Test-Path -LiteralPath $app)) {
            Move-Item -LiteralPath $old -Destination $app
        }
        throw
    }
    if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }

    $serverPath = Join-Path $app "mcp\server.mjs"
    $extensionPath = Join-Path $app "extension"
    # Keep the launcher ASCII even when the installation path contains Unicode.
    $launcherLines = Get-LauncherLines $serverPath
    Set-Content -LiteralPath $launcher -Value $launcherLines -Encoding ASCII

    if (!$Agent) {
        Write-Host "$AppName $($package.version) installed."
        Write-Host "  Launcher:  $launcher"
    }
    if ($Quick) {
        Invoke-QuickSetup
        return
    }
    if ($OpenExtensionSetup) {
        & node $serverPath setup extension --open @browserArgs
    } else {
        Write-Host "  Chromium extension: $extensionPath"
        Write-Host "Use the launcher with setup extension --install to load it in your open browser."
    }
    if ($ConfigureClient) {
        & node $serverPath setup $Client --write
        if ($LASTEXITCODE -ne 0) { Fail "Could not write the $Client configuration. Run setup $Client to print it." }
        Write-Host "Restart $Client after loading or reloading the extension."
    } elseif ($Client) {
        & node $serverPath setup $Client
        if ($LASTEXITCODE -ne 0) { Fail "Could not print the $Client configuration." }
    } elseif (Test-Path -LiteralPath (Join-Path $app "mcp\setup.mjs") -PathType Leaf) {
        Write-Host ("  Setup:     & '{0}' setup --list" -f $launcher.Replace("'", "''"))
    } else {
        node -e 'const launch = { command: process.execPath, args: [process.argv[1]] }; console.log(JSON.stringify({ mcpServers: { korsan: launch } }, null, 2));' $serverPath
    }
} finally {
    if ($stage -and (Test-Path -LiteralPath $stage)) {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $TempDir -Recurse -Force -ErrorAction SilentlyContinue
}
