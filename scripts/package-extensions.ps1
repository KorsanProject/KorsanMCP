#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$Tag,
    [string]$OutputDir
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$source = Join-Path $root 'extension'
$chrome = Get-Content -LiteralPath (Join-Path $source 'manifest.json') -Raw | ConvertFrom-Json
$firefox = Get-Content -LiteralPath (Join-Path $source 'manifest.firefox.json') -Raw | ConvertFrom-Json
if (!$Tag) { $Tag = "v$($chrome.version)" }
$tagMatch = [regex]::Match($Tag, '^v(?<version>[0-9]+\.[0-9]+\.[0-9]+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$')
if (!$tagMatch.Success) { throw 'Expected a version tag such as v2.1.1.' }
$version = $tagMatch.Groups['version'].Value
if ($chrome.version -cne $version -or $firefox.version -cne $version) {
    throw "Both extension manifests must match the version in $Tag."
}

if (!$OutputDir) { $OutputDir = Join-Path $root 'dist/extensions' }
$OutputDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$variants = @(
    @{ Name = 'chrome'; Manifest = 'manifest.json' },
    @{ Name = 'firefox'; Manifest = 'manifest.firefox.json' }
)
foreach ($variant in $variants) {
    $variant.Archive = "korsan-mcp-$($variant.Name)-$Tag.zip"
    $variant.Destination = Join-Path $OutputDir $variant.Archive
    if (Test-Path -LiteralPath $variant.Destination) {
        throw "Archive already exists at $($variant.Destination)."
    }
}

if (-not ('System.IO.Compression.ZipFile' -as [type])) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
}
$stage = Join-Path $OutputDir ('.korsan-extensions-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
try {
    $files = Get-ChildItem -LiteralPath $source -Force | Where-Object {
        $_.Name -notin @('manifest.json', 'manifest.firefox.json')
    }
    foreach ($variant in $variants) {
        $payload = Join-Path $stage $variant.Name
        New-Item -ItemType Directory -Path $payload | Out-Null
        foreach ($file in $files) {
            Copy-Item -LiteralPath $file.FullName -Destination $payload -Recurse
        }
        Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination $payload
        Copy-Item -LiteralPath (Join-Path $source $variant.Manifest) -Destination (Join-Path $payload 'manifest.json')
        $archive = Join-Path $stage $variant.Archive
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $payload, $archive, [System.IO.Compression.CompressionLevel]::Optimal, $false
        )
    }
    foreach ($variant in $variants) {
        Move-Item -LiteralPath (Join-Path $stage $variant.Archive) -Destination $variant.Destination
        Write-Output $variant.Destination
    }
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
