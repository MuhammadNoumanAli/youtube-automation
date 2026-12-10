<#
  Marble tournament: simulate every round + render the episode in one go on Windows (PowerShell 5.1+).
  A thin wrapper around scripts\tournament.mjs, like race.ps1 is for a single race. Touches nothing else.

    powershell -ExecutionPolicy Bypass -File D:\wamp64\www\youtube-automation\apps\animation\scripts\tournament.ps1
    ... tournament.ps1 -Tournament race\tournaments\world-32.tournament.json -Concurrency 4
    ... tournament.ps1 -Tournament race\tournaments\quick-10.tournament.json -SimulateOnly
    ... tournament.ps1 -Tournament race\tournaments\world-32.tournament.json -Force   (re-render all clips)

  Steps: free space check -> npm cache and TEMP/TMP to the studio drive for this session only -> install into
  apps\animation only if node_modules is missing (npm ci --workspaces=false) -> verify the root package.json /
  package-lock.json are unchanged -> scripts\tournament.mjs (groups -> gold table -> semis -> final, then join).

  Folders (defaults):
    rounds/cards/clips : <StudioRoot>\races\<tournament id>\...   (rerun the same command to resume)
    final video        : <StudioRoot>\races\<tournament id>\<id>.mp4 (+ tournament.json, report, metrics)
  Never deletes files; --force only re-renders clips of that tournament. Stopping keeps finished clips, so a long
  episode can be split across sessions.
#>
param(
  [string]$Tournament = "race\tournaments\quick-10.tournament.json",
  [string]$Seed = "",
  [string]$StudioRoot = $(if (Test-Path 'E:\') { 'E:\YouTubeStudio' } elseif (Test-Path 'D:\') { 'D:\YouTubeStudio' } else { Join-Path $env:USERPROFILE 'YouTubeStudio' }),
  [string]$Concurrency = "2",
  [switch]$SimulateOnly,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'
$ModuleDir = Split-Path -Parent $PSScriptRoot
$RepoRoot = (Resolve-Path (Join-Path $ModuleDir '..\..')).Path

function Section($t) { Write-Host ""; Write-Host "===== $t =====" -ForegroundColor Cyan }
function Stop-Run($msg) { Write-Host "STOPPED: $msg" -ForegroundColor Red; try { Stop-Transcript | Out-Null } catch {}; exit 1 }

$StudioDrive = $StudioRoot.Substring(0, 2)
if (-not (Test-Path "$StudioDrive\")) { Write-Host "STOPPED: drive $StudioDrive not found. Is the external drive connected? Or pass -StudioRoot D:\YouTubeStudio" -ForegroundColor Red; exit 1 }

$TourFile = if ([System.IO.Path]::IsPathRooted($Tournament)) { $Tournament } else { Join-Path $ModuleDir $Tournament }
if (-not (Test-Path $TourFile)) { Write-Host "STOPPED: tournament file $TourFile not found." -ForegroundColor Red; exit 1 }
$TourId = (Get-Content $TourFile -Raw | ConvertFrom-Json).id
$RacesDir = Join-Path $StudioRoot 'races'
$OutDir = Join-Path $RacesDir $TourId
$TmpDir = Join-Path $StudioRoot 'tmp'
$NpmCache = Join-Path $StudioRoot 'cache\npm'
$RemotionCache = Join-Path $StudioRoot 'cache\remotion'
New-Item -ItemType Directory -Force -Path $OutDir, $TmpDir, $NpmCache, $RemotionCache | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Start-Transcript -Path (Join-Path $RacesDir "run-tournament-$TourId-$stamp.log") | Out-Null

Section 'DISK'
$info = Get-PSDrive -Name $StudioDrive.TrimEnd(':') -ErrorAction SilentlyContinue
$free = if ($info) { [math]::Round($info.Free / 1GB, 2) } else { 0 }
Write-Host ("{0} free: {1} GB" -f $StudioDrive, $free)
if ($free -lt 5) { Stop-Run "$StudioDrive has less than 5 GB free. A tournament needs several GB (round replays, clips and the joined video) plus cache." }

$env:npm_config_cache = $NpmCache
$env:npm_config_update_notifier = 'false'
$env:TEMP = $TmpDir
$env:TMP = $TmpDir
$env:TMPDIR = $TmpDir

$rootPkg = Join-Path $RepoRoot 'package.json'
$rootLock = Join-Path $RepoRoot 'package-lock.json'
$before = (Get-FileHash $rootPkg).Hash + (Get-FileHash $rootLock).Hash

Push-Location $ModuleDir
$exitCode = 0
try {
  if (-not (Test-Path (Join-Path $ModuleDir 'node_modules\remotion'))) {
    Section 'INSTALL (apps\animation only)'
    npm ci --workspaces=false --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Stop-Run "npm ci failed (exit $LASTEXITCODE)." }
  }
  $after = (Get-FileHash $rootPkg).Hash + (Get-FileHash $rootLock).Hash
  if ($before -ne $after) { Stop-Run "Root package.json or package-lock.json changed." }

  Section "TOURNAMENT $TourId"
  $runArgs = @('scripts\tournament.mjs', '--tournament', $TourFile, '--out', $OutDir, '--cache', $RemotionCache, '--concurrency', $Concurrency)
  if ($Seed) { $runArgs += @('--seed', $Seed) }
  if ($SimulateOnly) { $runArgs += '--simulate-only' }
  if ($Force) { $runArgs += '--force' }
  node @runArgs
  $exitCode = $LASTEXITCODE
} finally {
  Pop-Location
}
Section 'DONE'
Write-Host "Rounds, cards and clips: $OutDir"
if (-not $SimulateOnly) { Write-Host "Video: $OutDir\$TourId.mp4 (as listed in tournament.json)" }
try { Stop-Transcript | Out-Null } catch {}
exit $exitCode
