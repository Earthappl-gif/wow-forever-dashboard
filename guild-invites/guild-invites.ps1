# Sends the invites saved by the Guild Invite Log add-on to the officers' Google Sheet.
# -Install : puts the add-on in the game folder, asks for the sheet script's web address, and makes Windows
#            run this script every 10 minutes while you are signed in.
# -Remove  : stops that and deletes the add-on.
# The address is stored only on this PC, encrypted by Windows for your user account.
param([switch]$Install, [switch]$Remove, [string]$Game, [string]$Store)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$task = 'WoW Forever guild invites'
if (-not $Store) { $Store = Join-Path $env:LOCALAPPDATA 'WoWForeverDashboard' }
$cfg = Join-Path $Store 'guild-invites.xml'
$logFile = Join-Path $Store 'guild-invites.log'

function Find-Game {
  $tries = @()
  foreach ($k in 'HKLM:\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft', 'HKLM:\SOFTWARE\Blizzard Entertainment\World of Warcraft') {
    $p = (Get-ItemProperty $k -ErrorAction SilentlyContinue).InstallPath
    if ($p) { $tries += $p; $tries += (Split-Path -Parent $p.TrimEnd('\')) }
  }
  $tries += Join-Path ${env:ProgramFiles(x86)} 'World of Warcraft'
  foreach ($t in $tries) { $f = Join-Path $t '_forever_'; if (Test-Path $f) { return $f } }
  return $null
}

function Send-Invites($game, $address, $since) {
  $files = @(Get-ChildItem -Path (Join-Path $game 'WTF/Account/*/SavedVariables/GuildInviteLog.lua') -ErrorAction SilentlyContinue)
  if (-not $files) { return @{ text = 'The add-on has not saved anything yet. Log in with the add-on on, then log out.'; until = $since } }
  $newest = ($files | Sort-Object LastWriteTimeUtc | Select-Object -Last 1).LastWriteTimeUtc.Ticks
  if ($newest -le $since) { return $null }
  $invites = @(foreach ($f in $files) {
    foreach ($m in [regex]::Matches([IO.File]::ReadAllText($f.FullName, [Text.Encoding]::UTF8), '"(\d{9,11})\|([^|"]+)\|([^|"]+)"')) {
      [pscustomobject]@{ member = $m.Groups[2].Value; by = $m.Groups[3].Value; date = [DateTimeOffset]::FromUnixTimeSeconds([long]$m.Groups[1].Value).ToString('yyyy-MM-dd') }
    }
  })
  if ($invites.Count -eq 0) { return @{ text = 'The guild log had no invites in it.'; until = $newest } }
  $body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -Compress -Depth 4 @{ invites = $invites }))
  $r = Invoke-RestMethod -Uri $address -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 60
  if (-not $r.ok) { throw "The sheet script did not accept the invites. $($r.error)" }
  return @{ text = "$($invites.Count) invites read, $($r.added) new in the sheet."; until = $newest }
}

if ($Remove) {
  Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue
  $game = if ($Game) { $Game } else { Find-Game }
  if ($game) { $a = Join-Path $game 'Interface/AddOns/GuildInviteLog'; if (Test-Path $a) { Remove-Item -Recurse -Force $a } }
  Remove-Item -Force -ErrorAction SilentlyContinue $cfg
  Write-Host 'Removed. The invites already in the sheet stay there.'
  return
}

if ($Install) {
  try {
    $game = if ($Game) { $Game } else { Find-Game }
    if (-not $game) { $game = (Read-Host 'Where is World of Warcraft Forever? Paste the folder that ends in _forever_').Trim('" ') }
    if (-not (Test-Path $game)) { throw "This folder does not exist: $game" }
    $here = Split-Path -Parent $MyInvocation.MyCommand.Path
    $addons = Join-Path $game 'Interface/AddOns'
    New-Item -ItemType Directory -Force -Path $addons, $Store | Out-Null
    Copy-Item -Recurse -Force (Join-Path $here 'GuildInviteLog') $addons
    Copy-Item -Force (Join-Path $here 'guild-invites.ps1') (Join-Path $Store 'guild-invites.ps1')
    Write-Host 'The add-on is in your game folder.' -ForegroundColor Green
    $address = (Read-Host 'Paste the web app address of the sheet script and press Enter').Trim()
    if ($address -notmatch '^https://script\.google\.com/macros/s/[\w-]+/exec$') { throw 'That is not a web app address. It starts with https://script.google.com/macros/s/ and ends with /exec.' }
    @{ address = (ConvertTo-SecureString $address -AsPlainText -Force); game = $game; until = [long]0 } | Export-Clixml $cfg
    # conhost --headless keeps a black window from popping up every 10 minutes.
    $act = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $Store 'guild-invites.ps1'))
    $trg = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 10)
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
    Register-ScheduledTask -TaskName $task -Action $act -Trigger $trg -Settings $set -Description 'Sends guild invites from the Guild Invite Log add-on to your Google Sheet.' -Force | Out-Null
    Write-Host 'Done. Restart the game, log in and log out once. After that it works by itself.' -ForegroundColor Green
  } catch { Write-Host ('Something went wrong: ' + $_) -ForegroundColor Red }
  Read-Host 'Press Enter to close' | Out-Null
  return
}

if (-not (Test-Path $cfg)) { return }
$c = Import-Clixml $cfg
try {
  $address = (New-Object System.Management.Automation.PSCredential('sheet', $c.address)).GetNetworkCredential().Password
  $r = Send-Invites $c.game $address ([long]$c.until)
  if (-not $r) { return }   # nothing new since the last time
  if ($r.until -ne $c.until) { $c.until = $r.until; $c | Export-Clixml $cfg }
  $text = $r.text
} catch { $text = 'Failed, trying again in 10 minutes: ' + $_ }
Set-Content -Path $logFile -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm') + ' ' + $text) -Encoding UTF8
