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
foreach ($f in 'bis-tracker.html','lw-specializations.html') { $src = Join-Path $dir $f; if (Test-Path $src) { Copy-Item -Force $src (Join-Path $home2 $f) } }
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
  $obj = @{ updated = (Get-Date).ToString('HH:mm'); chars = $chars; problem = $problem }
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
