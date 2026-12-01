# Exports every page of every .drawio file in this folder to png/.
#
# draw.io's -p page index is ONE-based. Passing 0 silently exports the first page, which is how a
# whole run can come out shifted by one with no error. Run from this folder:
#
#   powershell -ExecutionPolicy Bypass -File exportPng.ps1

# Installed for all users, or for one (winget install JGraph.Draw --scope user).
$exe = @("C:\Program Files\draw.io\draw.io.exe", "$env:LOCALAPPDATA\Programs\draw.io\draw.io.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { throw "draw.io desktop not found in Program Files or $env:LOCALAPPDATA\Programs" }
New-Item -ItemType Directory -Force -Path "png" | Out-Null

$groups = @{
  "flowcharts.drawio"  = "flowchart"
  "usecases.drawio"    = "usecase"
  "dfd-level0.drawio"  = "dfd0"
  "dfd-level1.drawio"  = "dfd1"
  "erd.drawio"         = "erd"
  "system-architecture.drawio" = "architecture"
}

foreach ($file in $groups.Keys) {
  if (-not (Test-Path $file)) { continue }
  $prefix = $groups[$file]
  $xml = [xml](Get-Content $file -Raw)
  $page = 0
  foreach ($diagram in $xml.mxfile.diagram) {
    $page += 1                                   # one-based on purpose
    $slug = $diagram.name.ToLower() -replace ' ', '-'
    $out = "png\$prefix-$slug.png"
    # Scale 3, except where the image would pass 30 million pixels or 8000 px on a side. draw.io 32
    # stops drawing a canvas at about 2^25 pixels (33.5 million) and writes the image anyway: the
    # Super Admin and Admin flowcharts lost their right-hand columns and End, the patient's chart
    # its bottom third and two Level 1 DFDs their lower processes, and nothing said so.
    $maxX = 0; $maxY = 0
    foreach ($g in $diagram.SelectNodes('.//mxGeometry')) {
      if ($g.GetAttribute('relative') -eq '1') { continue }   # an edge's or a table cell's own geometry
      $x = [double]($g.GetAttribute('x') -replace '^$', '0') + [double]($g.GetAttribute('width') -replace '^$', '0')
      $y = [double]($g.GetAttribute('y') -replace '^$', '0') + [double]($g.GetAttribute('height') -replace '^$', '0')
      if ($x -gt $maxX) { $maxX = $x }; if ($y -gt $maxY) { $maxY = $y }
    }
    foreach ($pt in $diagram.SelectNodes('.//mxPoint')) {
      if ($pt.GetAttribute('as') -eq 'offset') { continue }
      $x = [double]($pt.GetAttribute('x') -replace '^$', '0'); $y = [double]($pt.GetAttribute('y') -replace '^$', '0')
      if ($x -gt $maxX) { $maxX = $x }; if ($y -gt $maxY) { $maxY = $y }
    }
    $w = $maxX + 40; $h = $maxY + 40
    # 3.0, not 3: with an integer first, PowerShell picks Min(int, int) and rounds 2.6 back up to 3.
    $fit = [Math]::Min([Math]::Sqrt(30000000 / ($w * $h)), 8000 / [Math]::Max($w, $h))
    $scale = [Math]::Min(3.0, [Math]::Floor($fit * 10) / 10)
    Start-Process -FilePath $exe -ArgumentList @('-x', '-f', 'png', '-s', $scale, '-b', '10', '-p', $page, '-o', $out, $file) -Wait -NoNewWindow
    "{0,-44} page {1} scale {2}" -f $out, $page, $scale
  }
}
