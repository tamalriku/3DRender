$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$env:NODE_USE_SYSTEM_CA = '1'
$minimumNode = [version]'22.19.0'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$nodeVersion = $null
if ($nodeCommand) {
  $versionText = (& $nodeCommand.Source --version 2>$null).TrimStart('v')
  try { $nodeVersion = [version]$versionText } catch { $nodeVersion = $null }
}

if (-not $nodeVersion -or $nodeVersion -lt $minimumNode) {
  $architecture = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
  if ($architecture -notin @('x64', 'arm64')) {
    throw "Automatic Node.js setup supports Windows x64 and arm64. Install Node.js 22.19 or newer manually for $architecture."
  }

  Write-Host 'Downloading a compatible project-local Node.js runtime...'
  $releases = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $release = $releases | Where-Object { $_.version -match '^v22\.\d+\.\d+$' } | Select-Object -First 1
  if (-not $release) { throw 'Could not find a Node.js 22 release (22.19 or newer) at nodejs.org.' }

  $runtimeRoot = Join-Path $repoRoot '.runtime'
  $runtimeDir = Join-Path $runtimeRoot "node-$($release.version)-win-$architecture"
  $nodeExe = Join-Path $runtimeDir 'node.exe'
  if (-not (Test-Path $nodeExe)) {
    New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
    $archiveName = "node-$($release.version)-win-$architecture.zip"
    $archivePath = Join-Path ([System.IO.Path]::GetTempPath()) $archiveName
    $checksumsPath = Join-Path ([System.IO.Path]::GetTempPath()) 'node-SHASUMS256.txt'
    $downloadUrl = "https://nodejs.org/dist/$($release.version)/$archiveName"
    Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath
    Invoke-WebRequest -Uri "https://nodejs.org/dist/$($release.version)/SHASUMS256.txt" -OutFile $checksumsPath
    $checksumLine = Get-Content $checksumsPath | Where-Object { $_ -match "\s$([regex]::Escape($archiveName))$" } | Select-Object -First 1
    if (-not $checksumLine) { throw "No official checksum was listed for $archiveName." }
    $expectedHash = ($checksumLine -split '\s+')[0]
    $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archivePath).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash.ToLowerInvariant()) { throw "Node.js archive checksum verification failed for $archiveName." }
    Expand-Archive -Path $archivePath -DestinationPath $runtimeRoot -Force
    Remove-Item -LiteralPath $archivePath -Force
    Remove-Item -LiteralPath $checksumsPath -Force
  }

  $nodeExe = Join-Path $runtimeDir 'node.exe'
  $npmCmd = Join-Path $runtimeDir 'npm.cmd'
  if (-not (Test-Path $npmCmd)) { throw "Node.js downloaded, but npm was not found in $runtimeDir." }
  $nodeVersionText = (& $nodeExe --version).Trim()
  if ([version]$nodeVersionText.TrimStart('v') -lt $minimumNode) { throw "Downloaded unsupported Node.js version $nodeVersionText." }
  Write-Host "Using Node.js $nodeVersionText from .runtime."
  $env:PATH = "$runtimeDir;$env:PATH"
  Push-Location $repoRoot
  try { & $npmCmd ci; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
  finally { Pop-Location }
  if ($env:FRAMEFORGE_SKIP_VOICE_SETUP -eq '1') { Write-Host 'Voice model setup was skipped by FRAMEFORGE_SKIP_VOICE_SETUP=1.' }
  exit 0
}

Write-Host "Using installed Node.js $nodeVersion."
$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) { $npmCommand = Get-Command npm -ErrorAction SilentlyContinue }
if (-not $npmCommand) { throw 'Node.js is installed, but npm was not found on PATH. Repair the Node.js installation and rerun setup.' }
Push-Location $repoRoot
try { & $npmCommand.Source ci; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }
finally { Pop-Location }
if ($env:FRAMEFORGE_SKIP_VOICE_SETUP -eq '1') { Write-Host 'Voice model setup was skipped by FRAMEFORGE_SKIP_VOICE_SETUP=1.' }
