param([string] $From = '0.7.0-rc.3', [string] $To = '0.7.0-rc.4')
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot
$site = Join-Path ([IO.Path]::GetTempPath()) 'a2a-scoop'
$app = Join-Path $env:LOCALAPPDATA 'A2A Panel'
$data = Join-Path $env:USERPROFILE '.a2a-panel'
$name = 'a2a-panel-scoop'
$link = "http://127.0.0.1:8123/$name.json"

function Assert($condition, $text) {
  if (-not $condition) { throw "FAILED: $text" }
  Write-Host "ok: $text"
}

function Offer($version) {
  $sums = Join-Path $site "$version.txt"
  Invoke-WebRequest "https://github.com/CHANDARA-code/a2a-panel/releases/download/v$version/SHA256SUMS.txt" -OutFile $sums
  $line = Select-String -Path $sums -Pattern 'x64-setup\.exe$' | Select-Object -First 1
  Copy-Item "$root/packaging/windows/a2a-panel.json" "$site/$name.json" -Force
  node "$root/scripts/update-windows-manifest.js" --version $version --sha256 $line.Line.Split(' ')[0] --out "$site/$name.json"
}

function Installed {
  $package = Join-Path $app 'backend/package.json'
  if (Test-Path $package) { (Get-Content $package -Raw | ConvertFrom-Json).version }
}

New-Item -ItemType Directory $site, $data -Force | Out-Null
Set-Content (Join-Path $data 'keep.txt') 'mine'
$server = Start-Process python -ArgumentList '-m', 'http.server', '8123', '--bind', '127.0.0.1', '--directory', $site -PassThru -WindowStyle Hidden
try {
  Offer $From
  scoop install $link
  Assert ((Installed) -eq $From) "scoop install installs $From"

  Offer $To
  scoop update $name
  Assert ((Installed) -eq $To) "scoop update changes $From to $To"
  $known = (Get-Content (Join-Path $app 'backend/integrity.sha256.json') -Raw | ConvertFrom-Json).files.PSObject.Properties.Name
  $assets = Get-ChildItem (Join-Path $app 'backend/panel/dist/assets') -File
  $old = $assets | Where-Object { "panel/dist/assets/$($_.Name)" -notin $known }
  Assert ($assets -and -not $old) "scoop update leaves no files of $From"

  scoop uninstall $name
  Assert (-not (Test-Path $app)) 'scoop uninstall removes the app'
  Assert (-not (scoop list 6>$null | Where-Object Name -eq $name)) 'scoop no longer lists the app'
  Assert ((Get-Content (Join-Path $data 'keep.txt')) -eq 'mine') 'your data stays'
} finally {
  Stop-Process -Id $server.Id
}
