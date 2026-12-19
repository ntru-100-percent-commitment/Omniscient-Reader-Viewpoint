# Run this script inside "reader V5" after dropping new .html decks into "decks\"
# Usage: .\update-catalog.ps1
$decksDir = Join-Path $PSScriptRoot "decks"
$items = @()
Get-ChildItem -Path $decksDir -Filter "*.html" | Sort-Object Name | ForEach-Object {
  $txt = Get-Content -Raw -Encoding UTF8 $_.FullName
  $m = [regex]::Match($txt, '<script[^>]+id="app-data"[^>]*>([\s\S]*?)</script>')
  if ($m.Success) {
    $obj = $m.Groups[1].Value | ConvertFrom-Json
    $qCount = ($obj.questions | Where-Object { $_.type -ne 'theory' }).Count
    $items += [ordered]@{
      id       = $obj.meta.id
      title    = $obj.meta.title
      file     = "./decks/$($_.Name)"
      count    = $qCount
      sections = $obj.sections.Count
      sizeMB   = [math]::Round($_.Length / 1MB, 2)
    }
  }
}
$json = ConvertTo-Json -InputObject @($items) -Depth 4
[System.IO.File]::WriteAllText((Join-Path $decksDir "catalog.json"), $json, [System.Text.UTF8Encoding]::new($false))
Write-Host "Updated decks/catalog.json with $($items.Count) deck(s)."
