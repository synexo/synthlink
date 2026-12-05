# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-full.ps1 -- DEVELOPMENT ONLY: the whole real-modem batch, one after
# another, for a milestone.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-full.ps1 -Port COM10 -Ata 192.168.100.3
#   ... -Netstalgia "sip:NUMBER@sip.netstalgia.online;user=NAME"   (adds its part; password prompted)
#   ... -Sets clean,degraded                                       (only those)
#
# Sets, in order (each its own run folder, zip and pass table):
#   clean      test-all.ps1, plans\all-protocols.txt: every protocol, V.8 and not
#   degraded   test-all.ps1, plans\degraded.txt: every protocol at 20 dB more loss,
#              in noise, and across a simulated internet
#   internet   test-internet.ps1, plans\internet.txt: the internet ladder
#   m24        test-all.ps1, plans\m24-check.txt: retrains and renegotiation mid-call
#   outbound   test-outbound.ps1 -Parts ata: SynthLink calling the Conexant (needs -Ata)
#   bulk       test-outbound.ps1 -Parts bulk: 60 s of lines echoed, V.8 and not, V.42
#              on and off (needs -Ata; about 35 min)
#   netstalgia test-outbound.ps1 -Parts netstalgia (needs -Netstalgia), only the
#              cases matching -NsOnly (default the V.34 and V.90 menus: 3 calls);
#              -NsHold s and -NsSend '5:n,55:ESC' hold each call and type timed keys
# About three and a half hours with every set. At the end it lists the zips: send them all.
# Run from the synthlink folder, synthmodem stopped. Windows PowerShell 5.1.

param(
  [string]$Port = 'COM10',
  [string]$Ata = '',
  [string]$Netstalgia = '',
  [string]$Sets = 'clean,degraded,internet,m24,outbound,bulk,netstalgia',
  [string]$NsOnly = 'V.34 menu|V.90 menu',
  [int]$NsHold = 45,
  [string]$NsSend = ''
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$sip = Join-Path $root 'tools\sip'
if (-not (Test-Path (Join-Path $sip 'runtests.ps1'))) { throw "Run this from the synthlink folder" }
$runs = Join-Path $sip 'runs'
New-Item -ItemType Directory -Force -Path $runs | Out-Null
$before = @(Get-ChildItem -Path $runs -Filter '*.zip' | ForEach-Object { $_.Name })
$want = $Sets.Split(',') | ForEach-Object { $_.Trim() }
$t0 = Get-Date

function Step([string]$name, [scriptblock]$run) {
  if ($want -notcontains $name) { return }
  Write-Host "`n===== $name =====" -ForegroundColor Cyan
  try { & $run } catch { Write-Host "  $name stopped: $_" -ForegroundColor Red }
}

Step 'clean'    { & (Join-Path $sip 'test-all.ps1') -Port $Port -Plan 'tools\sip\plans\all-protocols.txt' }
Step 'degraded' { & (Join-Path $sip 'test-all.ps1') -Port $Port -Plan 'tools\sip\plans\degraded.txt' }
Step 'internet' { & (Join-Path $sip 'test-internet.ps1') -Port $Port }
Step 'm24'      { & (Join-Path $sip 'test-all.ps1') -Port $Port -Plan 'tools\sip\plans\m24-check.txt' }
Step 'outbound' {
  if (-not $Ata) { Write-Host '  skipped: no -Ata'; return }
  & (Join-Path $sip 'test-outbound.ps1') -Port $Port -Ata $Ata -Parts ata
}
Step 'bulk' {
  if (-not $Ata) { Write-Host '  skipped: no -Ata'; return }
  & (Join-Path $sip 'test-outbound.ps1') -Port $Port -Ata $Ata -Parts bulk
}
Step 'netstalgia' {
  if (-not $Netstalgia) { Write-Host '  skipped: no -Netstalgia'; return }
  & (Join-Path $sip 'test-outbound.ps1') -Port $Port -Netstalgia $Netstalgia -Parts netstalgia -Only $NsOnly -NsHold $NsHold -NsSend $NsSend
}

$new = @(Get-ChildItem -Path $runs -Filter '*.zip' | Where-Object { $before -notcontains $_.Name } | Sort-Object Name)
Write-Host ("`nDone in {0:N0} min. Send these:" -f ((Get-Date) - $t0).TotalMinutes)
$new | ForEach-Object { Write-Host "  $($_.FullName)" }
