#requires -Version 5.1
param(
    [Parameter(Mandatory)][ValidateSet('move','click','type','key')][string]$Action,
    [int]$X,
    [int]$Y,
    [ValidateSet('left','middle','right')][string]$Button = 'left',
    [ValidateRange(1,2)][int]$Count = 1,
    [string]$Codes
)
$ErrorActionPreference = 'Stop'
if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
    throw 'An interactive desktop is required.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class PcDesktopInput {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
[void][PcDesktopInput]::SetProcessDPIAware()

if ($Action -in @('move', 'click')) {
    if (!([System.Windows.Forms.SystemInformation]::VirtualScreen.Contains($X, $Y)) -or
        ![PcDesktopInput]::SetCursorPos($X, $Y)) { throw 'The desktop position is unavailable.' }
    if ($Action -eq 'click') {
        $events = @{ left = @(2, 4); right = @(8, 16); middle = @(32, 64) }[$Button]
        for ($i = 0; $i -lt $Count; $i++) {
            [PcDesktopInput]::mouse_event($events[0], 0, 0, 0, [UIntPtr]::Zero)
            [PcDesktopInput]::mouse_event($events[1], 0, 0, 0, [UIntPtr]::Zero)
            if ($i + 1 -lt $Count) { Start-Sleep -Milliseconds 100 }
        }
    }
    return
}

if ($Action -eq 'type') {
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    $text = [Console]::In.ReadToEnd()
    if (!$text) { return }
    [System.Windows.Forms.Clipboard]::SetText($text)
    $list = @(17, 86)
} else {
    $list = $Codes.Split(',') | ForEach-Object { [byte]$_ }
}

foreach ($code in $list) { [PcDesktopInput]::keybd_event($code, 0, 0, [UIntPtr]::Zero) }
for ($i = $list.Count - 1; $i -ge 0; $i--) {
    [PcDesktopInput]::keybd_event($list[$i], 0, 2, [UIntPtr]::Zero)
}
