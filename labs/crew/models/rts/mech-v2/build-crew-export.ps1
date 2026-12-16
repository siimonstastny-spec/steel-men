# STEEL MEN – V2 robot parts for STEEL MEN: Crew (before LOD; re-run after LOD, file names stay the same).
# Reads blender/v2/review/chosen.json (final chosen variants + Basic per faction) and copies the GLBs into
# blender/v2/export/crew/<faction>/<StableName>.glb, where StableName drops the V2 / variant suffix (see Get-StableName,
# ArmCannonTankEarthR_V2_B.glb -> ArmCannonTankEarthR.glb). Writes index.json next to this script.
# TeamAccents entries of chosen.json are review-only (accents are already baked into every exported part) and skipped.
# Run: powershell -ExecutionPolicy Bypass -File blender\v2\export\crew\build-crew-export.ps1
$ErrorActionPreference = 'Stop'
$out = $PSScriptRoot
$review = (Resolve-Path (Join-Path $out '..\..\review')).Path
$chosen = Get-Content -Raw -Encoding UTF8 (Join-Path $review 'chosen.json') | ConvertFrom-Json

# Source names: <Slot><Type><Origin>[L|R][_by<Maker>]_V2[_variant] (Origin / Maker = faction in PascalCase, fusion = _by).
# Stable name: <Slot><Type><Maker>[L|R].glb (ArmSwordKatanaEarthR_V2_A -> ArmSwordKatanaEarthR.glb; a fusion takes the maker).
# Crew gets the full mesh (no LOD).
$nameRx = '^(?<slot>Torso|Legs|Arm)(?<type>[A-Za-z]+?)(?<f>Mercury|Venus|Earth|Mars)(?<side>[LR]?)(_by(?<by>Mercury|Venus|Earth|Mars))?_V2(_(?<var>team[A-Z]|[A-Z]\d?))?$'
function Get-StableName([string]$file) {
  $base = [IO.Path]::GetFileNameWithoutExtension($file)
  $m = [regex]::Match($base, $nameRx)
  if (-not $m.Success) { throw "crew export: unexpected file name $file" }
  $maker = if ($m.Groups['by'].Success) { $m.Groups['by'].Value } else { $m.Groups['f'].Value }
  return $m.Groups['slot'].Value + $m.Groups['type'].Value + $maker + $m.Groups['side'].Value + '.glb'
}

$index = [ordered]@{ generated = (Get-Date -Format 'yyyy-MM-dd HH:mm'); source = 'blender/v2/review/chosen.json'; lod = $false; factions = [ordered]@{} }
$copied = 0; $bytes = 0
foreach ($fp in $chosen.factions.PSObject.Properties) {
  $fac = $fp.Name; $f = $fp.Value
  $srcDir = Join-Path $review $f.dir
  $dstDir = Join-Path $out $fac
  New-Item -ItemType Directory -Force $dstDir | Out-Null
  Get-ChildItem $dstDir -Filter *.glb | Remove-Item   # generated copies only: no old-named file may survive a rename
  $entry = [ordered]@{ base = [ordered]@{}; parts = @() }
  $copyOne = {
    param($rel)
    $src = (Resolve-Path (Join-Path $srcDir $rel)).Path
    $name = Get-StableName $rel
    Copy-Item $src (Join-Path $dstDir $name) -Force
    $script:copied++; $script:bytes += (Get-Item $src).Length
    return "$fac/$name"
  }
  foreach ($s in $f.base.PSObject.Properties) { $entry.base[$s.Name] = & $copyOne $s.Value }
  foreach ($p in $f.parts) {
    if ($p.part -eq 'TeamAccents') { continue }
    $files = [ordered]@{}
    foreach ($s in $p.files.PSObject.Properties) { $files[$s.Name] = & $copyOne $s.Value }
    $entry.parts += [ordered]@{ part = $p.part; id = $p.id; variant = $p.variant; files = $files }
  }
  $index.factions[$fac] = $entry
}
$json = $index | ConvertTo-Json -Depth 8
[IO.File]::WriteAllText((Join-Path $out 'index.json'), $json, (New-Object Text.UTF8Encoding $false))
Write-Host ("crew export: {0} files, {1:N1} MB" -f $copied, ($bytes / 1MB))
