param(
    [ValidateSet("list", "open", "install")][string]$Mode,
    [switch]$PickWindow,
    [long]$Window,
    [int]$BrowserProcess,
    [string]$Page,
    [string]$Selection,
    [string]$ExtensionName,
    [string]$ExistingId,
    [string]$ExtensionVersion,
    [ValidateSet("chromium", "firefox")][string]$Family = "chromium"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$uiSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class KorsanWindows {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool ChildCallback(IntPtr window, IntPtr data);

    [DllImport("user32.dll")] public static extern IntPtr GetTopWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr window);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint id);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPhysicalPoint(Point point);
    [DllImport("user32.dll")] static extern bool GetPhysicalCursorPos(out Point point);
    [DllImport("user32.dll")] static extern bool SetPhysicalCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(uint action, uint x, uint y, uint data, UIntPtr extra);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
        UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode)] static extern IntPtr SendTextMessage(
        IntPtr window, uint message, UIntPtr wParam, string text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr window, ChildCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int length);

    public static string ClassName(IntPtr window) {
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    public static void SetForegroundWithAlt(IntPtr window, uint processId) {
        const byte alt = 0x12;
        const uint keyUp = 2;
        IntPtr front = GetForegroundWindow();
        if (front == IntPtr.Zero || front == window) return;
        foreach (int key in new[] { 0x10, 0x11, alt, 0x5b, 0x5c }) {
            if (GetAsyncKeyState(key) < 0) return;
        }
        uint owner;
        if (GetWindowThreadProcessId(window, out owner) == 0 || owner != processId || GetForegroundWindow() != front) return;

        // Alt lets Windows accept a foreground request from a background process.
        keybd_event(alt, 0, 0, UIntPtr.Zero);
        try { SetForegroundWindow(window); }
        finally { keybd_event(alt, 0, keyUp, UIntPtr.Zero); }
    }

    // Only click exposed title-bar space belonging to the selected window.
    public static bool ClickVisibleCaption(IntPtr window) {
        Rect frame;
        Point previous;
        if (DwmGetWindowAttribute(window, 9, out frame, 16) != 0 || !GetPhysicalCursorPos(out previous)) return false;
        foreach (int y in new[] { 12, 24, 36 }) {
            for (int column = 11; column >= 1; column--) {
                var point = new Point { X = frame.Left + (frame.Right - frame.Left) * column / 13, Y = frame.Top + y };
                if (point.Y >= frame.Bottom || GetAncestor(WindowFromPhysicalPoint(point), 2) != window) continue;
                IntPtr hit;
                var packed = new IntPtr(unchecked((point.X & 0xffff) | (point.Y << 16)));
                if (SendMessageTimeout(window, 0x84, UIntPtr.Zero, packed, 2, 60, out hit) == IntPtr.Zero) return false;
                if (hit.ToInt64() != 2 || !SetPhysicalCursorPos(point.X, point.Y)) continue;
                if (GetAncestor(WindowFromPhysicalPoint(point), 2) != window) {
                    SetPhysicalCursorPos(previous.X, previous.Y);
                    return false;
                }
                mouse_event(2, 0, 0, 0, UIntPtr.Zero);
                mouse_event(4, 0, 0, 0, UIntPtr.Zero);
                Point current;
                if (GetPhysicalCursorPos(out current) && current.X == point.X && current.Y == point.Y)
                    SetPhysicalCursorPos(previous.X, previous.Y);
                return true;
            }
        }
        return false;
    }

    public static IntPtr DialogControl(IntPtr dialog, int id, string controlClass) {
        IntPtr match = IntPtr.Zero;
        EnumChildWindows(dialog, (child, unused) => {
            if (GetDlgCtrlID(child) != id || ClassName(child) != controlClass || !IsWindowVisible(child) || !IsWindowEnabled(child)) return true;
            match = child;
            return false;
        }, IntPtr.Zero);
        return match;
    }

    public static bool SetEditText(IntPtr edit, string text) {
        IntPtr result;
        return SendTextMessage(edit, 0x0c, UIntPtr.Zero, text, 2, 500, out result) != IntPtr.Zero && result != IntPtr.Zero;
    }

    public static bool ClickButton(IntPtr button) {
        IntPtr result;
        return SendMessageTimeout(button, 0xf5, UIntPtr.Zero, IntPtr.Zero, 2, 500, out result) != IntPtr.Zero;
    }
}
'@
# Cache the compiled helper assembly across runs: compiling the C# block on
# every invocation costs a few hundred ms of setup time.
$uiHash = (Get-FileHash -InputStream ([IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($uiSource))) -Algorithm SHA256).Hash.Substring(0, 12)
$uiDll = Join-Path $env:TEMP ("korsan-windows-ui-" + $uiHash + ".dll")
if (Test-Path -LiteralPath $uiDll) {
    try { Add-Type -Path $uiDll -ErrorAction Stop }
    catch { Add-Type -TypeDefinition $uiSource -ErrorAction Stop }
} else {
    try {
        Add-Type -TypeDefinition $uiSource -OutputAssembly $uiDll -ErrorAction Stop
        Add-Type -Path $uiDll -ErrorAction Stop
    }
    catch { Add-Type -TypeDefinition $uiSource -ErrorAction Stop }
}

function Get-WindowHandles {
    $handle = [KorsanWindows]::GetTopWindow([IntPtr]::Zero)
    for ($index = 0; $index -lt 192 -and $handle -ne [IntPtr]::Zero; $index++) {
        if ([KorsanWindows]::IsWindowVisible($handle)) { $handle }
        $handle = [KorsanWindows]::GetWindow($handle, 2)
    }
}

function Get-WindowProcessId([IntPtr]$Handle) {
    [uint32]$windowProcessId = 0
    [void][KorsanWindows]::GetWindowThreadProcessId($Handle, [ref]$windowProcessId)
    return $windowProcessId
}

if ($Mode -eq "list" -or $PickWindow) {
    $front = [KorsanWindows]::GetForegroundWindow()
    $applications = @{}
    $knownBrowsers = @("chrome", "msedge", "brave", "vivaldi", "opera", "firefox", "zen", "waterfox", "librewolf", "floorp", "arc", "dia", "helium", "whale", "yandex", "chromium")
    $windows = @(foreach ($handle in Get-WindowHandles) {
        if ([KorsanWindows]::GetWindow($handle, 4) -ne [IntPtr]::Zero -or ![KorsanWindows]::GetWindowTextLength($handle)) { continue }
        $cloaked = 0
        if ([KorsanWindows]::DwmGetWindowAttribute($handle, 14, [ref]$cloaked, 4) -eq 0 -and $cloaked) { continue }
        $id = Get-WindowProcessId $handle
        if (!$id) { continue }
        if (!$applications.ContainsKey($id)) {
            $application = Get-Process -Id $id -ErrorAction SilentlyContinue
            if (!$application -or !$application.Path) { continue }
            $executable = $application.Path
            # Known browsers are matched by path/binary name in the caller;
            # only unknown executables need the slower version-info lookup.
            $binaryName = [IO.Path]::GetFileNameWithoutExtension($executable).ToLowerInvariant()
            $exeDir = [IO.Path]::GetDirectoryName($executable)
            $hasEngineDll = (Test-Path (Join-Path $exeDir "xul.dll")) -or (Test-Path (Join-Path $exeDir "libxul.so")) -or
                (Test-Path (Join-Path $exeDir "chrome.dll")) -or (Test-Path (Join-Path $exeDir "msedge.dll"))
            $name = if ($knownBrowsers -contains $binaryName) { "" }
                elseif ($hasEngineDll) { try { [Diagnostics.FileVersionInfo]::GetVersionInfo($executable).ProductName } catch { "" } }
                else { "" }
            $applications[$id] = @{ executable = $executable; product = $name }
        }
        $browser = $applications[$id]
        [pscustomobject]@{
            window = $handle.ToInt64().ToString()
            pid = $id
            executable = $browser.executable
            product = $browser.product
            foreground = ($handle -eq $front)
        }
    })
    [Console]::WriteLine((ConvertTo-Json -InputObject $windows -Compress))
    if ($Mode -eq "list") { exit 0 }

    $inputReader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
    try { $line = $inputReader.ReadLine() }
    finally { $inputReader.Dispose() }
    if (!$line) { exit 0 }
    $request = ConvertFrom-Json -InputObject $line
    $Window = $request.window
    $BrowserProcess = $request.pid
    $Page = $request.page
    $Selection = $request.selection
    $Family = $request.family
    $ExtensionName = $request.name
    $ExistingId = $request.extensionId
    $ExtensionVersion = $request.version
}

function Finish([string]$Status, [string]$Action) {
    @{ status = $Status; action = $Action } | ConvertTo-Json -Compress
    exit 0
}

if (!$Window -or !$BrowserProcess -or !$ExtensionName -or
    $Page -notmatch '^(?!(?:https?|ftp|file)://)(?:about:debugging#/runtime/this-firefox|opera:extensions|[a-z]+://(?:my)?extensions/?)$') {
    Finish "needs-input" "page"
}
if ($Mode -eq "install") {
    $pathType = if ($Family -eq "firefox") { "Leaf" } else { "Container" }
    if (!(Test-Path -LiteralPath $Selection -PathType $pathType)) { Finish "needs-input" "select" }
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
$target = [IntPtr]$Window
$tree = [Windows.Automation.TreeScope]::Descendants
$stage = "page"
$cache = [Windows.Automation.CacheRequest]::new()
foreach ($property in @([Windows.Automation.AutomationElement]::AutomationIdProperty, [Windows.Automation.AutomationElement]::NameProperty,
        [Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.AutomationElement]::IsOffscreenProperty,
        [Windows.Automation.AutomationElement]::IsEnabledProperty)) { $cache.Add($property) }

function Find-Control($Root, [string[]]$Ids, [string[]]$Names, [Windows.Automation.ControlType[]]$Types = @(),
    [switch]$IncludeOffscreen, [string]$NamePattern) {
    $cache.Push()
    try { $elements = $Root.FindAll($tree, [Windows.Automation.Condition]::TrueCondition) }
    finally { $cache.Pop() }
    $byName = $null
    foreach ($element in $elements) {
        $state = $element.Cached
        if ((!$IncludeOffscreen -and $state.IsOffscreen) -or !$state.IsEnabled -or
            ($Types.Count -and $state.ControlType -notin $Types)) { continue }
        if ($state.AutomationId -in $Ids) { return $element }
        if (!$byName -and (([string]$state.Name).Replace('&', '') -in $Names -or
            ($NamePattern -and $state.Name -match $NamePattern))) { $byName = $element }
    }
    return $byName
}

function Wait-For([scriptblock]$Check, [int]$Milliseconds) {
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        try {
            $value = & $Check
            if ($value) { return $value }
        } catch [Windows.Automation.ElementNotAvailableException] {
            # Browser navigation can replace accessibility elements while the page loads.
        }
        Start-Sleep -Milliseconds 60
    } while ($watch.ElapsedMilliseconds -lt $Milliseconds)
}

function Test-BrowserForeground {
    return [KorsanWindows]::GetForegroundWindow() -eq $target -and (Get-WindowProcessId $target) -eq $BrowserProcess
}

function Set-BrowserForeground {
    if (![KorsanWindows]::IsWindowVisible($target) -or (Get-WindowProcessId $target) -ne $BrowserProcess) {
        Finish "needs-input" $stage
    }
    if ([KorsanWindows]::IsIconic($target)) {
        [void][KorsanWindows]::ShowWindowAsync($target, 9)
        if (!(Wait-For { ![KorsanWindows]::IsIconic($target) } 600)) { Finish "needs-input" $stage }
    }
    if (Test-BrowserForeground) { return }
    [void][KorsanWindows]::SetForegroundWindow($target)
    if (Wait-For { Test-BrowserForeground } 150) { return }
    [KorsanWindows]::SetForegroundWithAlt($target, $BrowserProcess)
    if (Wait-For { Test-BrowserForeground } 250) { return }
    if ((Get-WindowProcessId $target) -eq $BrowserProcess) { [void][KorsanWindows]::ClickVisibleCaption($target) }
    if (!(Wait-For { Test-BrowserForeground } 380)) { Finish "needs-input" $stage }
}

function Send-BrowserKeys([string]$Keys) {
    if (!(Test-BrowserForeground)) { Finish "needs-input" $stage }
    [Windows.Forms.SendKeys]::SendWait($Keys)
}

function Get-AddressValue {
    $element = [Windows.Automation.AutomationElement]::FocusedElement
    if (!$element -or $element.Current.ProcessId -ne $BrowserProcess -or
        $element.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) { return }
    $names = @("Address and search bar", "Address and Search", "Search or enter address", "Search with Brave Search or enter address",
        [regex]::Unescape('Adres ve arama \u00e7ubu\u011fu'), "Adres ve arama", [regex]::Unescape('Arama yap\u0131n veya adres yaz\u0131n'),
        [regex]::Unescape('Arama yap\u0131n veya adres girin'))
    if ($element.Current.AutomationId -notin @("addressEditBox", "urlbar-input", "omnibox") -and
        $element.Current.ClassName -notlike "Omnibox*" -and $element.Current.Name -notin $names -and
        $element.Current.Name -notmatch '^Search with .+ or enter address$') { return }
    $value = $null
    if ($element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$value)) { return $value }
}

function Test-ExtensionPage([string]$Address) {
    if ($Family -eq "firefox") { return $Address -match '^about:debugging#?/runtime/this-firefox/?$' }
    return $Address -match '^(?!(?:https?|ftp|file)://)(?:[a-z][a-z0-9+.-]*://(?:my)?extensions/?|opera:extensions)$'
}

function Find-ExtensionIdLabel($Root) {
    return Find-Control $Root @() @() -IncludeOffscreen -NamePattern "(?:^|[:\s]*)$ExistingId\s*$"
}

function Select-CardCandidate($LabelBottom, $NextLabelTop, $Candidates) {
    # Pure selection (unit-tested headlessly): nearest enabled candidate at
    # or below this card's ID label, strictly above the next card's ID
    # label (or within 220px when there is no next card). Candidates are
    # @{ Top; IsEnabled } shaped objects in tests, UIA wrappers at runtime.
    $bandBottom = if ($null -ne $NextLabelTop) { [double]$NextLabelTop } else { [double]$LabelBottom + 220 }
    $bandTop = [double]$LabelBottom - 10
    $best = $null
    $bestDistance = [double]::PositiveInfinity
    foreach ($candidate in $Candidates) {
        if (!$candidate.IsEnabled) { continue }
        $top = [double]$candidate.Top
        if ($top -lt $bandTop -or $top -ge $bandBottom) { continue }
        $distance = $top - $bandTop
        if ($distance -lt $bestDistance) { $bestDistance = $distance; $best = $candidate }
    }
    return $best
}

function Get-ExtensionIdLabels($Root) {
    $cache.Push()
    try { $elements = $Root.FindAll($tree, [Windows.Automation.Condition]::TrueCondition) }
    finally { $cache.Pop() }
    $labels = @()
    foreach ($element in $elements) {
        if ($element.Cached.AutomationId -ne "extension-id") { continue }
        $match = [regex]::Match([string]$element.Cached.Name, "[a-p]{32}")
        if ($match.Success) {
            $labels += @{ Id = $match.Value; Rect = $element.Cached.BoundingRectangle; Element = $element }
        }
    }
    return $labels
}

function Find-CardControl($Root, $Label, [string[]]$Ids, [string[]]$Names, [Windows.Automation.ControlType[]]$Types = @()) {
    if (!$Label) { return $null }
    $labelRect = $Label.Current.BoundingRectangle
    $nextTop = $null
    foreach ($entry in (Get-ExtensionIdLabels $Root)) {
        if ($entry.Id -eq $ExistingId) { continue }
        $top = [double]$entry.Rect.Top
        if ($top -ge [double]$labelRect.Bottom -and ($null -eq $nextTop -or $top -lt $nextTop)) { $nextTop = $top }
    }
    $cache.Push()
    try { $elements = $Root.FindAll($tree, [Windows.Automation.Condition]::TrueCondition) } finally { $cache.Pop() }
    $candidates = @()
    foreach ($element in $elements) {
        $state = $element.Cached
        if (!$state.IsEnabled) { continue }
        if ($Types.Count -and $state.ControlType -notin $Types) { continue }
        if ($state.AutomationId -notin $Ids -and (([string]$state.Name).Replace('&', '') -notin $Names)) { continue }
        $candidates += @{ Top = [double]$state.BoundingRectangle.Top; IsEnabled = $state.IsEnabled; Element = $element }
    }
    $picked = Select-CardCandidate ([double]$labelRect.Bottom) $nextTop $candidates
    if ($picked) { return $picked.Element }
    return $null
}

function Find-ExtensionCard($Root) {
    # Current Chrome UI renders extension cards as flat siblings under
    # itemsList (no per-card container with a matching AutomationId), so
    # the old ancestor walk never finds the card. Return the ID label and
    # scope subsequent searches geometrically with Find-CardControl.
    return Find-ExtensionIdLabel $Root
}

function Find-AnyExtensionCard($Root) {
    $labels = @(Get-ExtensionIdLabels $Root | Sort-Object { [double]$_.Rect.Top })
    if (!$labels.Count) { return $null }
    $cache.Push()
    try { $elements = $Root.FindAll($tree, [Windows.Automation.Condition]::TrueCondition) }
    finally { $cache.Pop() }
    for ($index = 0; $index -lt $labels.Count; $index++) {
        $bandLo = if ($index -gt 0) { [double]$labels[$index - 1].Rect.Bottom } else { 0 }
        $bandHi = [double]$labels[$index].Rect.Top
        foreach ($element in $elements) {
            if ($element.Cached.AutomationId -ne "name") { continue }
            if (([string]$element.Cached.Name).Replace('&', '') -ne $ExtensionName) { continue }
            $top = [double]$element.Cached.BoundingRectangle.Top
            if ($top -ge $bandLo -and $top -lt $bandHi) {
                return @{ Id = $labels[$index].Id; Rect = $labels[$index].Rect }
            }
        }
    }
    return $null
}

function Test-ExtensionVersion($Root, $Label) {
    if (!$Label) { return $false }
    $labelTop = [double]$Label.Current.BoundingRectangle.Top
    $cache.Push()
    try { $elements = $Root.FindAll($tree, [Windows.Automation.Condition]::TrueCondition) } finally { $cache.Pop() }
    $best = $null
    $bestDistance = [double]::PositiveInfinity
    foreach ($element in $elements) {
        if ($element.Cached.AutomationId -ne "version") { continue }
        $distance = $labelTop - [double]$element.Cached.BoundingRectangle.Top
        if ($distance -ge 0 -and $distance -lt $bestDistance) { $bestDistance = $distance; $best = $element }
    }
    return $best -and ($best.Cached.Name -eq $ExtensionVersion -or
        (Find-Control $best @() @($ExtensionVersion) -IncludeOffscreen))
}

try {
    Set-BrowserForeground
    Send-BrowserKeys "^l"
    $addressValue = Wait-For { Get-AddressValue } 800
    if ($addressValue -and (Test-ExtensionPage $addressValue.Current.Value)) {
        Send-BrowserKeys "{ESC}"
    } else {
        Send-BrowserKeys "^t"
        Send-BrowserKeys "^l"
        $addressValue = Wait-For { Get-AddressValue } 800
        if (!$addressValue) { Finish "needs-input" $stage }
        Send-BrowserKeys "^a"
        Send-BrowserKeys $Page
        Send-BrowserKeys "{ENTER}"
        if (!(Wait-For { Test-ExtensionPage $addressValue.Current.Value } 2000)) { Finish "needs-input" $stage }
    }
    if ($Mode -eq "open") {
        if ($Family -eq "chromium") { Finish "opened" "developer" }
        Finish "opened" "load"
    }

    $root = [Windows.Automation.AutomationElement]::FromHandle($target)
    $stage = "load"
    $button = [Windows.Automation.ControlType]::Button
    if ($Family -eq "chromium") {
        $loadNames = @("Load unpacked", "Load unpacked extension", [regex]::Unescape('Paketlenmemi\u015f \u00f6\u011fe y\u00fckle'),
            [regex]::Unescape('Paketlenmemi\u015f uzant\u0131 y\u00fckle'), [regex]::Unescape('\u52a0\u8f7d\u5df2\u89e3\u538b\u7684\u6269\u5c55\u7a0b\u5e8f'))
        $loadIds = @("loadUnpacked", "loadUnpackedButton")
        $load = Wait-For { Find-Control $root $loadIds $loadNames @($button) } 500
        if (!$load) {
            $developer = Find-Control $root @("devMode", "developerMode") @("Developer mode", [regex]::Unescape('Geli\u015ftirici modu'),
                [regex]::Unescape('\u5f00\u53d1\u8005\u6a21\u5f0f')) @($button, [Windows.Automation.ControlType]::CheckBox)
            $toggle = $null
            $click = $null
            $stage = "developer"
            if (!$developer -or !(Test-BrowserForeground)) { Finish "needs-input" $stage }
            if ($developer.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$toggle)) {
                if ($toggle.Current.ToggleState -eq [Windows.Automation.ToggleState]::Off) { $toggle.Toggle() }
            } elseif ($developer.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$click)) {
                $click.Invoke()
            } else {
                Finish "needs-input" $stage
            }
            $stage = "load"
        }
    } else {
        $loadIds = @("temporary-extension-install-button", "load-addon-from-file")
        $loadNames = @(
            "Load Temporary Add-on",
            [regex]::Unescape('Load Temporary Add-on\u2026'),
            [regex]::Unescape('Ge\u00e7ici eklenti y\u00fckle\u2026'),
            [regex]::Unescape('Ge\u00e7ici eklenti y\u00fckle')
        )
    }
    if (!$load) { $load = Wait-For { Find-Control $root $loadIds $loadNames @($button) } 1800 }
    if ($Family -eq "chromium" -and $ExistingId -match '^[a-p]{32}$' -and $ExtensionVersion) {
        $card = Wait-For { Find-ExtensionCard $root } 1000
        if ($card) {
            $stage = "reload"
            $status = "already-loaded"
            if (!(Test-ExtensionVersion $root $card)) {
                $reloadNames = @("Reload", [regex]::Unescape('Yeniden y\u00fckle'), [regex]::Unescape('\u91cd\u65b0\u52a0\u8f7d'))
                $reload = Find-CardControl $root $card @("dev-reload-button", "terminated-reload-button", "reload-button") $reloadNames @($button)
                $invoke = $null
                if (!$reload -or !(Test-BrowserForeground) -or
                    !$reload.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
                    Finish "needs-input" $stage
                }
                $invoke.Invoke()
                $card = Wait-For {
                    $updated = Find-ExtensionCard $root
                    if ($updated -and (Test-ExtensionVersion $root $updated)) { return $updated }
                } 2300
                if (!$card) { Finish "needs-input" $stage }
                $status = "reloaded"
            }
            $enabled = Find-CardControl $root $card @("enableToggle", "enable-toggle") @()
            $toggle = $null
            if ($enabled -and $enabled.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$toggle) -and
                $toggle.Current.ToggleState -eq [Windows.Automation.ToggleState]::Off) { Finish "needs-input" "enable" }
            Finish $status ""
        }
    }
    if ($Family -eq "chromium" -and $ExistingId -match '^[a-p]{32}$') {
        # Never load a second copy next to an existing instance from another
        # folder: the two instances would steal the bridge connection from
        # each other. Reload/remove guidance is printed by the caller.
        $existing = Find-AnyExtensionCard $root
        if ($existing -and $existing.Id -ne $ExistingId) { Finish "needs-input" "duplicate-instance" }
    }
    $invoke = $null
    if (!$load -or !(Test-BrowserForeground) -or
        !$load.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$invoke)) {
        Finish "needs-input" $stage
    }
    $existingDialogs = @(Get-WindowHandles)
    $invoke.Invoke()
    $dialogHandle = Wait-For {
        foreach ($handle in Get-WindowHandles) {
            if ($existingDialogs -contains $handle -or [KorsanWindows]::GetAncestor($handle, 3) -ne $target) { continue }
            if ([KorsanWindows]::ClassName($handle) -eq "#32770") { return $handle }
        }
    } 2500
    if (!$dialogHandle) { Finish "needs-input" $stage }

    $stage = "select"
    $dialog = [Windows.Automation.AutomationElement]::FromHandle($dialogHandle)
    $field = Find-Control $dialog @("1148", "FileNameControlHost") @("File name:", "Folder:", [regex]::Unescape('Dosya ad\u0131:'),
        [regex]::Unescape('Klas\u00f6r:'))
    if ($field -and $field.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) {
        $editCondition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Edit)
        $field = $field.FindFirst($tree, $editCondition)
    }
    $confirm = Find-Control $dialog @("1") @("Select Folder", "Open", [regex]::Unescape('Klas\u00f6r Se\u00e7'), [regex]::Unescape('A\u00e7')) @($button)
    $fileValue = $null
    $submit = $null
    if (!(Wait-For { [KorsanWindows]::GetForegroundWindow() -eq $dialogHandle } 300)) { Finish "needs-input" $stage }
    if ($field -and $field.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$fileValue) -and !$fileValue.Current.IsReadOnly) {
        $fileValue.SetValue($Selection)
        if ($fileValue.Current.Value -ne $Selection) { Finish "needs-input" $stage }
    } else {
        $nativeEdit = [KorsanWindows]::DialogControl($dialogHandle, 1152, "Edit")
        if ($nativeEdit -eq [IntPtr]::Zero) { $nativeEdit = [KorsanWindows]::DialogControl($dialogHandle, 1148, "Edit") }
        if ($nativeEdit -eq [IntPtr]::Zero -or ![KorsanWindows]::SetEditText($nativeEdit, $Selection)) { Finish "needs-input" $stage }
    }
    if ([KorsanWindows]::GetForegroundWindow() -ne $dialogHandle -or [KorsanWindows]::GetAncestor($dialogHandle, 3) -ne $target) { Finish "needs-input" $stage }
    if ($confirm -and $confirm.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$submit)) {
        $submit.Invoke()
    } else {
        $nativeButton = [KorsanWindows]::DialogControl($dialogHandle, 1, "Button")
        if ($nativeButton -ne [IntPtr]::Zero) {
            if (![KorsanWindows]::ClickButton($nativeButton)) { Finish "needs-input" $stage }
        } elseif ($field) {
            $field.SetFocus()
            $focused = [Windows.Automation.AutomationElement]::FocusedElement
            if (!$focused -or !$field.Equals($focused) -or [KorsanWindows]::GetForegroundWindow() -ne $dialogHandle) { Finish "needs-input" $stage }
            [Windows.Forms.SendKeys]::SendWait("{ENTER}")
        } else { Finish "needs-input" $stage }
    }
    if (!(Wait-For { ![KorsanWindows]::IsWindowVisible($dialogHandle) } 2200)) { Finish "needs-input" $stage }
    $stage = "verify"
    if (Wait-For { Find-Control $root @() @($ExtensionName) } 2300) {
        $errorNames = @("Failed to load extension", [regex]::Unescape('\u00d6\u011fe y\u00fcklenemedi'),
            [regex]::Unescape('Eklenti y\u00fcklenemedi'))
        if (!(Find-Control $root @("load-error-dialog", "temporary-extension-install-error") $errorNames)) { Finish "loaded" "" }
    }
    Finish "needs-input" $stage
} catch {
    Finish "needs-input" $stage
}
