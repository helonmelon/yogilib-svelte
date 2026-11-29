# Yogilib live preview for Windows.
# Runs `npm run dev` hidden in the background and, every minute, pulls new
# commits for the current branch. After a pull it reinstalls packages when
# package.json or package-lock.json changed, then restarts the dev server.
#
# Run from the project folder:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 start
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 status
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\preview-windows.ps1 stop
#
# Share it once with: tailscale serve --bg 5173   (never tailscale funnel)

param(
  [ValidateSet('start', 'stop', 'status', 'loop')]
  [string]$Command = 'status'
)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$Port = 5173
$IntervalSeconds = 60
$DevMarker = 'yogilib-preview-dev'
$DevLog = Join-Path $Root 'preview-dev.log'
$UpdaterLog = Join-Path $Root 'preview-updater.log'

function Write-Log([string]$Message) {
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -Path $UpdaterLog -Value $line
  Write-Host $line
}

function Get-Updater {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='pwsh.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*preview-windows.ps1*loop*' }
}

function Get-DevShell {
  Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
    Where-Object { $_.CommandLine -like "*$DevMarker*" }
}

function Test-DevListening {
  [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Stop-Dev {
  foreach ($p in @(Get-DevShell)) {
    taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null
  }
  # Also stop a dev server started by hand (only a node.exe running vite).
  foreach ($c in @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
    if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -like '*vite*') {
      taskkill.exe /PID $p.ProcessId /T /F 2>&1 | Out-Null
    }
  }
  for ($i = 0; $i -lt 10 -and (Test-DevListening); $i++) { Start-Sleep -Seconds 1 }
  Start-Sleep -Seconds 1
}

function Start-Dev {
  if (Test-DevListening) {
    Write-Log "Port $Port is used by another program. Close it, then run start again."
    return $false
  }
  $cmdLine = '/d /s /c "title ' + $DevMarker + ' & npm run dev > preview-dev.log 2>&1"'
  Start-Process -FilePath 'cmd.exe' -ArgumentList $cmdLine -WorkingDirectory $Root -WindowStyle Hidden
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if (Test-DevListening) {
      Write-Log "Dev server running on http://127.0.0.1:$Port/"
      return $true
    }
    if (-not @(Get-DevShell)) { break }
  }
  Write-Log "Dev server did not start. See $DevLog"
  return $false
}

function Install-Packages {
  Write-Log 'Installing packages (npm ci)...'
  npm.cmd ci 2>&1 | Add-Content -Path $UpdaterLog
  if ($LASTEXITCODE -ne 0) {
    Write-Log 'npm ci failed. See preview-updater.log.'
    return $false
  }
  return $true
}

function Update-Once {
  git fetch --quiet origin 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Log 'git fetch failed (offline?). Will retry.'; return }
  $upstream = git rev-parse --verify --quiet '@{u}' 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $upstream) { Write-Log 'This branch has no upstream on GitHub. Not updating.'; return }
  $local = git rev-parse HEAD
  if ($local -eq $upstream) {
    if (-not (Test-DevListening)) { Write-Log 'Dev server was not running. Restarting.'; [void](Start-Dev) }
    return
  }
  git merge-base --is-ancestor HEAD '@{u}' 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Log 'Local commits differ from GitHub. Not updating automatically.'; return }
  $changed = @(git diff --name-only HEAD '@{u}')
  git merge --ff-only --quiet '@{u}' 2>&1 | Add-Content -Path $UpdaterLog
  if ($LASTEXITCODE -ne 0) { Write-Log 'Pull blocked by local file changes. Not updating automatically.'; return }
  Write-Log ('Pulled {0} -> {1} ({2} files changed)' -f $local.Substring(0, 7), $upstream.Substring(0, 7), $changed.Count)
  Stop-Dev
  if ($changed -contains 'package.json' -or $changed -contains 'package-lock.json') {
    if (-not (Install-Packages)) { return }
  }
  [void](Start-Dev)
}

switch ($Command) {
  'start' {
    foreach ($p in @(Get-Updater)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-Dev
    Write-Log 'Starting preview.'
    git pull --ff-only 2>&1 | Add-Content -Path $UpdaterLog
    if ($LASTEXITCODE -ne 0) { Write-Log 'git pull did not complete; continuing with the files on disk.' }
    if (-not (Install-Packages)) { exit 1 }
    if (-not (Start-Dev)) { exit 1 }
    $loopArgs = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $PSCommandPath + '" loop'
    Start-Process -FilePath 'powershell.exe' -ArgumentList $loopArgs -WorkingDirectory $Root -WindowStyle Hidden
    Write-Log "Auto-update on: checking GitHub every $IntervalSeconds seconds. You can close this window."
  }
  'loop' {
    Write-Log ('Auto-update loop running on branch {0}.' -f (git rev-parse --abbrev-ref HEAD))
    while ($true) {
      Start-Sleep -Seconds $IntervalSeconds
      try { Update-Once } catch { Write-Log ('Update error: {0}' -f $_) }
    }
  }
  'stop' {
    foreach ($p in @(Get-Updater)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-Dev
    Write-Log 'Preview stopped.'
  }
  'status' {
    $branch = git rev-parse --abbrev-ref HEAD
    $commit = git log -1 --format='%h %s'
    Write-Host ('Branch:      {0}' -f $branch)
    Write-Host ('Commit:      {0}' -f $commit)
    Write-Host ('Dev server:  {0}' -f $(if (Test-DevListening) { "running on port $Port" } else { 'not running' }))
    Write-Host ('Auto-update: {0}' -f $(if (@(Get-Updater)) { 'on' } else { 'off' }))
    if (Test-Path $UpdaterLog) {
      Write-Host ''
      Write-Host 'Recent activity:'
      Get-Content $UpdaterLog -Tail 8
    }
  }
}
