#requires -Version 5.1
param([Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
    throw 'An interactive desktop is required.'
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public static class PcCaptureDpi {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[void][PcCaptureDpi]::SetProcessDPIAware()
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$cursor = [System.Windows.Forms.Cursor]::Position
$bitmap = [System.Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
try {
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try { $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size) }
    finally { $graphics.Dispose() }

    $scale = [Math]::Min(1, 1600 / [Math]::Max($bounds.Width, $bounds.Height))
    $width = [Math]::Max(1, [int]($bounds.Width * $scale))
    $height = [Math]::Max(1, [int]($bounds.Height * $scale))
    $image = [System.Drawing.Bitmap]::new($width, $height)
    try {
        $graphics = [System.Drawing.Graphics]::FromImage($image)
        $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::Red, 3)
        try {
            $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.DrawImage($bitmap, 0, 0, $width, $height)
            # GDI capture omits the cursor.
            $x = [single](($cursor.X - $bounds.X) * $scale)
            $y = [single](($cursor.Y - $bounds.Y) * $scale)
            $graphics.DrawEllipse($pen, $x - 14, $y - 14, 28, 28)
            $graphics.DrawLine($pen, $x - 22, $y, $x + 22, $y)
            $graphics.DrawLine($pen, $x, $y - 22, $x, $y + 22)
        } finally {
            $pen.Dispose()
            $graphics.Dispose()
        }
        $image.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $image.Dispose()
    }
} finally {
    $bitmap.Dispose()
}
@{ source_width = $bounds.Width; source_height = $bounds.Height; screen_x = $bounds.X; screen_y = $bounds.Y } | ConvertTo-Json -Compress
