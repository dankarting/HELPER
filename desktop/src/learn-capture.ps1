# A screen capture server for learn.js: one PowerShell that stays open, so a capture costs tens of ms, not a new
# process each time. Each line on stdin is JSON {x, y, w, h, out, max} in screen pixels; it saves that rectangle as a
# JPEG at `out` (scaled down to `max` px wide when larger) and answers "ok" or "err <reason>" on one line.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class LearnDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[LearnDpi]::SetProcessDPIAware() | Out-Null
$jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 82L
[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  try {
    $r = $line | ConvertFrom-Json
    $w = [int]$r.w; $h = [int]$r.h
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen([int]$r.x, [int]$r.y, 0, 0, $bmp.Size)
    $g.Dispose()
    $max = [int]$r.max
    if ($max -gt 0 -and $w -gt $max) {
      $nh = [int][Math]::Round($h * $max / $w)
      $small = New-Object System.Drawing.Bitmap $bmp, $max, $nh
      $bmp.Dispose(); $bmp = $small
    }
    $bmp.Save([string]$r.out, $jpeg, $params)
    $bmp.Dispose()
    [Console]::Out.WriteLine('ok')
  } catch {
    [Console]::Out.WriteLine('err ' + ($_.Exception.Message -replace '\s+', ' '))
  }
  [Console]::Out.Flush()
}
