# WoW Forever dashboard launcher.
# Fetches your characters from Blizzard every 10 minutes and shows them in the dashboard page.
# Your Client ID and secret are stored only on this PC, encrypted by Windows for your user account.
$ErrorActionPreference = 'Stop'
trap {
  Write-Host ''
  Write-Host ('Something went wrong: ' + $_) -ForegroundColor Red
  Write-Host 'Make sure you extracted the zip first (right-click, Extract All) and started it from that folder.'
  Read-Host 'Press Enter to close'
  exit 1
}
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cfg = Join-Path $env:APPDATA 'wow-forever-dashboard.xml'
$region = 'eu'; $locale = 'en_GB'

# The dashboard always lives in the same folder, so its address never changes:
#   file:///C:/Users/<you>/AppData/Local/WoWForeverDashboard/index.html
$home2 = Join-Path $env:LOCALAPPDATA 'WoWForeverDashboard'
New-Item -ItemType Directory -Force -Path $home2 | Out-Null
Copy-Item -Force (Join-Path $dir 'wow-forever-dashboard.html') (Join-Path $home2 'index.html')
foreach ($f in @('lw-specializations.html')) { $src = Join-Path $dir $f; if (Test-Path $src) { Copy-Item -Force $src (Join-Path $home2 $f) } }
Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $home2 'bis-tracker.html')  # Best in Slot page was removed
$namesFile = Join-Path $home2 'characters.txt'
if (-not (Test-Path $namesFile)) {
  $src = Join-Path $dir 'characters.txt'
  if (Test-Path $src) { Copy-Item $src $namesFile } else { Set-Content -Path $namesFile -Value "Ter Apel`r`nKwark Tas" -Encoding UTF8 }
}
$page = Join-Path $home2 'index.html'
$url = ([Uri]$page).AbsoluteUri

# A desktop shortcut that starts the dashboard.
try {
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'WoW Forever dashboard.lnk'
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($lnk)
  $sc.TargetPath = Join-Path $dir 'Start dashboard.bat'
  $sc.WorkingDirectory = $dir
  $sc.Save()
} catch { }
# A second shortcut that just opens the newest dashboard page in your browser (data stays as fresh
# as the Start dashboard window keeps it).
try {
  $lnk2 = Join-Path ([Environment]::GetFolderPath('Desktop')) 'WoW Forever dashboard page.url'
  Set-Content -Path $lnk2 -Value ("[InternetShortcut]`r`nURL=" + $url) -Encoding ASCII
} catch { }

if (Test-Path $cfg) {
  $cred = Import-Clixml $cfg
} else {
  Write-Host ''
  Write-Host 'First-time setup. You only do this once.' -ForegroundColor Yellow
  Write-Host 'Copy them from https://develop.battle.net/access/clients'
  Write-Host 'Tip: right-click in this window to paste.'
  Write-Host ''
  $id = (Read-Host 'Paste your Client ID and press Enter').Trim()
  $sec = Read-Host 'Paste your Client secret and press Enter (it stays hidden)' -AsSecureString
  $cred = New-Object System.Management.Automation.PSCredential($id, $sec)
  $cred | Export-Clixml $cfg
}
$basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($cred.UserName + ':' + $cred.GetNetworkCredential().Password.Trim()))

$script:token = $null; $script:tokenUntil = Get-Date
function Get-Token {
  if ($script:token -and (Get-Date) -lt $script:tokenUntil) { return $script:token }
  try {
    $t = Invoke-RestMethod -Uri 'https://oauth.battle.net/token' -Method Post -Body @{ grant_type = 'client_credentials' } -Headers @{ Authorization = "Basic $basic" }
  } catch {
    Remove-Item $cfg -ErrorAction SilentlyContinue
    Write-Host ''
    Write-Host 'Blizzard did not accept that Client ID or secret.' -ForegroundColor Red
    Write-Host 'Double-click "Start dashboard" again to type them in once more.'
    Read-Host 'Press Enter to close'
    exit 1
  }
  $script:token = $t.access_token
  $script:tokenUntil = (Get-Date).AddSeconds([int]$t.expires_in - 300)
  return $script:token
}

function Call($path, $ns) {
  $uri = "https://$region.api.blizzard.com${path}?namespace=$ns-forever-$region&locale=$locale"
  try {
    $data = Invoke-RestMethod -Uri $uri -Headers @{ Authorization = 'Bearer ' + (Get-Token) }
    return @{ status = 200; data = $data }
  } catch {
    $code = 0
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    return @{ status = $code; data = $null }
  }
}

# ---------- Guild roster history ----------
# Blizzard only shows who is in the guild right now, so every refresh we compare the roster
# with the last one and write down who joined and who left. The history lives in
#   %LOCALAPPDATA%\WoWForeverDashboard\guild-history.json
# Nothing else writes or deletes that file, so it keeps growing from the day you install this.
$histFile = Join-Path $home2 'guild-history.json'

function Write-FileSafely($path, $text) {
  $tmp = $path + '.tmp'
  Set-Content -Path $tmp -Value $text -Encoding UTF8
  Move-Item -Force $tmp $path
}

function Read-GuildHistory {
  if (Test-Path $histFile) {
    try {
      $h = Get-Content $histFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($null -ne $h -and $null -ne $h.guilds) { return $h }
    } catch { }
    # Never throw a history away: keep the unreadable file next to the new one.
    Copy-Item -Force $histFile ($histFile + '.unreadable-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  }
  return [pscustomobject]@{ version = 1; guilds = @() }
}

function New-GuildEvent($type, $m, $now, $after) {
  [pscustomobject]@{ t = $now; after = $after; type = $type; id = $m.id; name = $m.name; oldName = $null; level = $m.level; classId = $m.classId; rank = $m.rank }
}

function Update-GuildHistory($chars) {
  # Which guilds are our characters in? Take the address Blizzard gives in the character profile.
  $guilds = [ordered]@{}
  foreach ($c in $chars) {
    if ($c.status -ne 200 -or -not $c.prof -or -not $c.prof.guild) { continue }
    $g = $c.prof.guild
    $path = $null
    if ($g.key -and $g.key.href) { try { $path = ([Uri]$g.key.href).AbsolutePath } catch { } }
    if (-not $path -and $g.realm -and $g.realm.slug -and $g.name) {
      $path = '/data/wow/guild/' + $g.realm.slug + '/' + (($g.name.ToLower().Trim()) -replace '\s+', '-')
    }
    if ($path) { $guilds[$path.TrimEnd('/')] = [string]$g.name }
  }
  $hist = Read-GuildHistory
  $now = (Get-Date).ToUniversalTime().ToString('o')
  $errors = @()
  foreach ($path in $guilds.Keys) {
    $r = Call "$path/roster" 'profile'
    $list = @()
    if ($r.status -eq 200 -and $r.data -and $r.data.members) { $list = @($r.data.members | Where-Object { $_ }) }
    if ($list.Count -eq 0) {
      # A failed or empty answer must not look like everyone left.
      $errors += ('Could not read the roster of ' + $guilds[$path] + ' (Blizzard answered ' + $r.status + ').')
      Write-Host ('  Guild {0}: Blizzard answered {1}, roster not checked this time' -f $guilds[$path], $r.status) -ForegroundColor Yellow
      continue
    }
    $gh = @($hist.guilds) | Where-Object { $_.key -eq $path } | Select-Object -First 1
    $first = $false
    if (-not $gh) {
      $gh = [pscustomobject]@{ key = $path; name = $guilds[$path]; since = $now; lastCheck = $null; count = 0; members = @(); events = @() }
      $hist.guilds = @($hist.guilds) + $gh
      $first = $true
    }
    if ($r.data.guild -and $r.data.guild.name) { $gh.name = [string]$r.data.guild.name }
    $after = $gh.lastCheck
    $byId = @{}
    foreach ($m in @($gh.members)) { $byId[[string]$m.id] = $m }
    $events = New-Object System.Collections.ArrayList
    foreach ($e in @($gh.events)) { [void]$events.Add($e) }
    $seen = @{}
    foreach ($row in $list) {
      $ch = $row.character
      if (-not $ch -or $null -eq $ch.id) { continue }
      $id = [string]$ch.id
      $seen[$id] = $true
      $classId = $null; if ($ch.playable_class) { $classId = $ch.playable_class.id }
      $raceId = $null; if ($ch.playable_race) { $raceId = $ch.playable_race.id }
      $m = $byId[$id]
      if (-not $m) {
        $m = [pscustomobject]@{ id = $ch.id; name = [string]$ch.name; level = $ch.level; classId = $classId; raceId = $raceId; rank = $row.rank; firstSeen = $now; lastSeen = $now; leftAt = $null; inGuild = $true; before = $first }
        $byId[$id] = $m
        if (-not $first) { [void]$events.Add((New-GuildEvent 'join' $m $now $after)) }
      } else {
        if ($ch.name -and $m.name -ne [string]$ch.name) {
          $ev = New-GuildEvent 'rename' $m $now $after
          $ev.oldName = $m.name; $ev.name = [string]$ch.name
          [void]$events.Add($ev)
          $m.name = [string]$ch.name
        }
        if ($null -ne $ch.level) { $m.level = $ch.level }
        if ($null -ne $classId) { $m.classId = $classId }
        if ($null -ne $raceId) { $m.raceId = $raceId }
        $m.rank = $row.rank
        $m.lastSeen = $now
        if (-not $m.inGuild) { $m.inGuild = $true; $m.leftAt = $null; [void]$events.Add((New-GuildEvent 'join' $m $now $after)) }
      }
    }
    $joined = 0; $left = 0
    foreach ($id in @($byId.Keys)) {
      $m = $byId[$id]
      if ($m.inGuild -and -not $seen.ContainsKey($id)) {
        $m.inGuild = $false; $m.leftAt = $now
        [void]$events.Add((New-GuildEvent 'leave' $m $now $after)); $left++
      }
    }
    foreach ($e in $events) { if ($e.t -eq $now -and $e.type -eq 'join') { $joined++ } }
    $gh.members = @($byId.Values | Sort-Object name)
    $gh.events = @($events)
    $gh.lastCheck = $now
    $gh.count = $list.Count
    if ($first) { Write-Host ('  Guild {0}: {1} members. History starts now.' -f $gh.name, $list.Count) -ForegroundColor Green }
    else { Write-Host ('  Guild {0}: {1} members, {2} joined, {3} left since last check' -f $gh.name, $list.Count, $joined, $left) -ForegroundColor Green }
  }
  if ($guilds.Count -gt 0 -and $errors.Count -lt $guilds.Count) {
    Write-FileSafely $histFile ($hist | ConvertTo-Json -Depth 8)
  }
  $view = [pscustomobject]@{ updatedIso = $now; errors = $errors; guilds = @($hist.guilds) }
  Write-FileSafely (Join-Path $home2 'guild.js') ('window.WOWF_GUILD = ' + ($view | ConvertTo-Json -Depth 8 -Compress) + ';')
}

$opened = $false
while ($true) {
  $names = Get-Content $namesFile | ForEach-Object { $_.Trim() } | Where-Object { $_ }
  $chars = @()
  $problem = $null
  foreach ($n in $names) {
    $slug = ($n.ToLower() -replace '\s+', '-')
    $p = Call "/profile/wow/character/$slug" 'profile'
    $c = @{ name = $n; status = $p.status; prof = $p.data }
    if ($p.status -eq 200) {
      $c.equip = (Call "/profile/wow/character/$slug/equipment" 'profile').data
      $c.profs = (Call "/profile/wow/character/$slug/professions" 'profile').data
      $c.pvp   = (Call "/profile/wow/character/$slug/pvp-summary" 'profile').data
      $c.media = (Call "/profile/wow/character/$slug/character-media" 'profile').data
      Write-Host ("  {0}: OK, level {1}" -f $n, $p.data.level) -ForegroundColor Green
    } else {
      Write-Host ("  {0}: Blizzard answered {1}" -f $n, $p.status) -ForegroundColor Yellow
      if ($p.status -ne 404) {
        $g = (Call '/data/wow/playable-race/index' 'static').status
        $r = (Call '/data/wow/ruleset/index' 'dynamic').status
        $problem = "Please send this line to Claude: character $($p.status), game data $g, rulesets $r (from the Start dashboard window)."
        Write-Host "  $problem" -ForegroundColor Yellow
      }
    }
    $chars += $c
  }
  try { Update-GuildHistory $chars } catch { Write-Host ('  Guild history: could not update (' + $_ + ')') -ForegroundColor Yellow }
  $obj = @{ updated = (Get-Date).ToString('HH:mm'); updatedIso = (Get-Date).ToUniversalTime().ToString('o'); source = 'launcher'; chars = $chars; problem = $problem }
  $json = $obj | ConvertTo-Json -Depth 30 -Compress
  Set-Content -Path (Join-Path $home2 'data.js') -Value ("window.WOWF_DATA = " + $json + ";") -Encoding UTF8
  Write-Host ("Updated at {0}. Next update in 10 minutes. Keep this window open (minimise it); close it to stop." -f (Get-Date).ToString('HH:mm'))
  if (-not $opened) {
    Start-Process $page
    Write-Host ''
    Write-Host 'Your dashboard address (bookmark it, it never changes):' -ForegroundColor Cyan
    Write-Host "  $url" -ForegroundColor Cyan
    Write-Host "Characters list: $namesFile"
    Write-Host ''
    $opened = $true
  }
  Start-Sleep -Seconds 600
}
