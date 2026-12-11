# Registers (or removes) a weekly Windows scheduled task that runs
# `korsan-mcp setup update --auto` for each given server install.
# Auto mode never drives the browser UI; it applies git/app updates and
# defers the extension reload to the next `setup repair`.
#
# Examples:
#   .\scripts\auto-update.ps1 -ServerPath F:\aimcp\KorsanMCP-repo\mcp\server.mjs
#   .\scripts\auto-update.ps1 -ServerPath @("F:\aimcp\KorsanMCP-repo\mcp\server.mjs","F:\aimcp\KorsanMCP-main\mcp\server.mjs") `
#       -MirrorSource F:\aimcp\KorsanMCP-repo -MirrorTarget F:\aimcp\KorsanMCP-main
#   .\scripts\auto-update.ps1 -Remove

param(
  [string[]]$ServerPath = @(),
  [string]$MirrorSource,
  [string]$MirrorTarget,
  [string]$Day = "Sunday",
  [string]$Time = "04:00",
  [switch]$Remove
)

$ErrorActionPreference = "Stop"
$TaskName = "KorsanMCP Auto Update"

if ($Remove) {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed scheduled task '$TaskName'."
  } else {
    Write-Host "Scheduled task '$TaskName' is not registered."
  }
  return
}

if (-not $ServerPath.Count) {
  $ServerPath = @((Resolve-Path (Join-Path $PSScriptRoot "..\mcp\server.mjs")).Path)
}
foreach ($server in $ServerPath) {
  if (-not (Test-Path $server)) { throw "Server not found: $server" }
}
if (($MirrorSource -and -not $MirrorTarget) -or ($MirrorTarget -and -not $MirrorSource)) {
  throw "Pass both -MirrorSource and -MirrorTarget, or neither."
}

$node = (Get-Command node -ErrorAction Stop).Source
$commands = foreach ($server in $ServerPath) {
  "& '$node' '$server' setup update --auto"
}
if ($MirrorSource) {
  # Mirror sync only from a clean git tree, so a half-finished edit in
  # the repo never lands in the mirror copy unattended.
  $commands += "if (-not (git -C '$MirrorSource' status --porcelain)) { robocopy '$MirrorSource' '$MirrorTarget' /MIR /XD .git /NFL /NDL /NJH /NJS }"
}
$actionCommand = ($commands -join "; ")

$action = New-ScheduledTaskAction -Execute "powershell.exe" `
  -Argument "-NoProfile -ExecutionPolicy Bypass -Command `"$actionCommand`""
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ([DayOfWeek]$Day) -At $Time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopOnIdleEnd
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Description "KorsanMCP weekly auto-update (setup update --auto)" -Force | Out-Null

Write-Host "Registered '$TaskName' for $Day ${Time}:"
foreach ($server in $ServerPath) { Write-Host "  update: $server" }
if ($MirrorSource) { Write-Host "  mirror: $MirrorSource -> $MirrorTarget (clean tree only)" }
Write-Host "Remove with: .\scripts\auto-update.ps1 -Remove"
