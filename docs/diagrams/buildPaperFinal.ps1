# The paper's figures, ready to place: docs/paper-figures/final/. Run from this folder after
# exportPng.ps1 and buildErdFigure35.cjs:
#
#   powershell -ExecutionPolicy Bypass -File buildPaperFinal.ps1
#
# Google Docs refuses an image over 25 megapixels, so every diagram is scaled down, only where
# needed, to 20 megapixels or less, and named by its figure number in the paper's order. The
# screenshots and code figures in docs/paper-figures/ are copied unchanged.

Add-Type -AssemblyName System.Drawing
$png = Join-Path $PSScriptRoot "png"
$src = Join-Path $PSScriptRoot "..\paper-figures"
$out = Join-Path $src "final"
New-Item -ItemType Directory -Force -Path $out | Out-Null
$limit = 20000000

# Figure 2 to 35, in the paper's order.
$order = @(
  "architecture-system-architecture",
  "flowchart-super-admin", "flowchart-admin", "flowchart-cashier", "flowchart-laboratory",
  "flowchart-ultrasound", "flowchart-x-ray", "flowchart-client-patient", "flowchart-receptionist",
  "usecase-super-admin", "usecase-admin", "usecase-xray-staff", "usecase-ultrasound-staff",
  "usecase-laboratory-staff", "usecase-receptionist", "usecase-cashier", "usecase-client-patient",
  "dfd0-super-admin", "dfd0-admin", "dfd0-cashier", "dfd0-receptionist",
  "dfd0-laboratory-staff", "dfd0-ultrasound-staff", "dfd0-xray-staff", "dfd0-client-patient",
  "dfd1-super-admin", "dfd1-admin", "dfd1-cashier", "dfd1-receptionist",
  "dfd1-ultrasound-staff", "dfd1-xray-staff", "dfd1-laboratory-staff", "dfd1-client-patient",
  "erd-figure-35"
)

$n = 2
foreach ($name in $order) {
  $from = Join-Path $png "$name.png"
  $to = Join-Path $out "figure-$n.png"
  $img = [System.Drawing.Image]::FromFile($from)
  $pixels = [double]$img.Width * $img.Height
  if ($pixels -le $limit) {
    "figure-{0,-3} {1,-36} {2} x {3}  copied" -f $n, $name, $img.Width, $img.Height
    $img.Dispose()
    Copy-Item $from $to -Force
  } else {
    $k = [Math]::Sqrt($limit / $pixels)
    $w = [int][Math]::Floor($img.Width * $k); $h = [int][Math]::Floor($img.Height * $k)
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.Clear([System.Drawing.Color]::White)
    $g.DrawImage($img, 0, 0, $w, $h)
    $bmp.Save($to, [System.Drawing.Imaging.ImageFormat]::Png)
    "figure-{0,-3} {1,-36} {2} x {3}  scaled from {4} x {5}" -f $n, $name, $w, $h, $img.Width, $img.Height
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
  }
  $n += 1
}

# The screenshots (D.*, E.*) and code figures (B.*), unchanged.
Get-ChildItem $src -Filter "*.png" | ForEach-Object { Copy-Item $_.FullName (Join-Path $out $_.Name) -Force }
