# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-limits.ps1 -- DEVELOPMENT ONLY: how much internet the real modem,
# the ATA and SynthLink take together, and how that compares with real lines.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-limits.ps1 -Port COM10 -Ata "jitter very high, adjust off"
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-limits.ps1 -Compare tools\sip\runs\limits-A,tools\sip\runs\limits-B
#
# Limits: per protocol, one impairment at a time is raised step by step (answer.js
# --sim, in order, as sipSimulateInternet) until a call fails twice; the last step
# passed is the limit. Profiles: typical lines (see $Profiles) once each. -Ata only
# labels the run: change the ATA by hand between runs, then -Compare their folders.
# -Buffer is answer.js --jitter, the product's sipJitterBufferMs. An hour or two
# for the default protocols (about 70 calls).
# Run from the synthlink folder, synthmodem stopped. Windows PowerShell 5.1.

param(
  [string]$Port = 'COM10',
  [string]$Ata = '',
  [string]$Protocols = 'auto,V34',
  [int]$Buffer = 60,
  [ValidateSet('both', 'limits', 'profiles')] [string]$Mode = 'both',
  [int]$Retry = 1,
  [string[]]$Compare = @()
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$runner = Join-Path $root 'tools\sip\runtests.ps1'
if (-not (Test-Path $runner)) { throw "Run this from the synthlink folder" }

# Each axis: a base line and the value stepped. jitter-ata is the caller's ATA
# buffer's limit (jitter toward it only); jitter-us is ours (-Buffer).
$Axes = [ordered]@{
  'jitter-ata' = @{ base = 'delay=40,dir=tx'; key = 'jitter'; steps = @(10, 20, 30, 40, 60, 80, 120) }
  'jitter-us'  = @{ base = 'delay=40,dir=rx'; key = 'jitter'; steps = @(20, 40, 60, 80, 120) }
  'loss'       = @{ base = 'delay=40,jitter=10'; key = 'loss'; steps = @(0.25, 0.5, 1, 2, 4) }
  'burst'      = @{ base = 'delay=40,jitter=10,loss=1'; key = 'burst'; steps = @(2, 3, 5, 8) }
  'delay'      = @{ base = 'jitter=10'; key = 'delay'; steps = @(50, 100, 150, 200, 300) }
}
# Typical one-way figures, assumed rather than measured: a starting point to
# replace with a caller's own (ping and a jitter test from their line).
$Profiles = [ordered]@{
  'fibre or cable, quiet'    = 'delay=15,jitter=5,loss=0.05'
  'cable or DSL, busy'       = 'delay=30,jitter=20,loss=0.3'
  'Wi-Fi to the ATA'         = 'delay=20,jitter=40,loss=0.5,burst=3'
  '4G/5G home internet'      = 'delay=40,jitter=30,loss=0.5,burst=2'
  'Starlink'                 = 'delay=40,jitter=30,loss=1,burst=5'
  'another continent'        = 'delay=120,jitter=15,loss=0.2'
}
$AT = @{ auto = 'AT&F;ATX0'; V90 = 'AT&F;ATX0'; V34 = 'AT&F;ATX0'; V32bis = 'AT&F;ATX0;AT+MS=V32B,1'; V22bis = 'AT&F;ATX0;AT+MS=V22B,1' }
$KB = @{ auto = 16; V90 = 16; V34 = 16; V32bis = 8; V22bis = 4 }

function Compare-Runs([string[]]$dirs) {
  $runs = @()
  foreach ($d in $dirs) {
    $label = (Get-Content (Join-Path $d 'label.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (-not $label) { $label = Split-Path $d -Leaf }
    $runs += ,@{ label = $label; rows = @(Import-Csv (Join-Path $d 'outcomes.csv')) }
  }
  $keys = @(); foreach ($r in $runs) { foreach ($x in $r.rows) { $k = "$($x.proto) | $($x.kind) | $($x.name)"; if ($keys -notcontains $k) { $keys += $k } } }
  $out = @('Compared: ' + (($runs | ForEach-Object { $_.label }) -join '  ||  '), '')
  foreach ($k in $keys) {
    $cells = foreach ($r in $runs) { $x = $r.rows | Where-Object { "$($_.proto) | $($_.kind) | $($_.name)" -eq $k } | Select-Object -First 1; if ($x) { $x.result } else { '-' } }
    $out += ('{0,-44} {1}' -f $k, ($cells -join '  ||  '))
  }
  $file = Join-Path (Split-Path $dirs[0] -Parent) ('compare-' + (Get-Date -Format 'yyyy-MM-dd_HH-mm-ss') + '.txt')
  $out | Set-Content $file; $out | ForEach-Object { Write-Host $_ }; Write-Host "Written $file"
}
if ($Compare.Count) { Compare-Runs @($Compare | ForEach-Object { $_ -split ',' } | Where-Object { $_ }); return }

$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
$top = Join-Path $root "tools\sip\runs\limits-$stamp"
New-Item -ItemType Directory -Force -Path $top | Out-Null
"ATA: $Ata; our buffer $Buffer ms" | Set-Content (Join-Path $top 'label.txt')
$script:n = 0

# One call; returns ok, the rate and how answer.js said it ended.
function Call([string]$proto, [string]$sim, [string]$tag) {
  $script:n++
  $dir = Join-Path $top ('{0:D3}-{1}' -f $script:n, ($tag -replace '[^A-Za-z0-9.=-]+', '_'))
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $opts = "--proto $proto --jitter $Buffer"; if ($sim) { $opts += " --sim $sim" }
  $plan = Join-Path $dir 'plan.txt'
  "$opts | $($AT[$proto]) | $($KB[$proto]) | 1" | Set-Content $plan
  Write-Host ("== {0} {1}" -f $proto, $(if ($sim) { $sim } else { 'no simulator' }))
  & $runner -Port $Port -Plan $plan -RunDir $dir -NoZip | Out-Host
  $row = Import-Csv (Join-Path $dir 'results.csv') | Select-Object -First 1
  $ok = ($row.connect -like 'CONNECT*') -and $row.echo -eq 'ok' -and $row.'flood ok' -eq 'ok' -and $row.bye -eq 'ok'
  $rate = ''; $ended = $row.result
  $log = Get-ChildItem -Path $dir -Recurse -Filter 'call.log' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($log) {
    $text = Get-Content -Raw $log.FullName
    $m = [regex]::Match($text, 'CONNECT (\S+ [0-9]+) bps'); if ($m.Success) { $rate = $m.Groups[1].Value }
    $d = [regex]::Matches($text, 'data: we transmit (\d+), receive (\d+)')
    if ($d.Count) { $l = $d[$d.Count - 1]; $rate += " (tx $($l.Groups[1].Value)/rx $($l.Groups[2].Value))" }
    $m = [regex]::Match($text, 'call ended: ([^\r\n]*)'); if ($m.Success) { $ended = $m.Groups[1].Value }
  }
  return [pscustomobject]@{ ok = $ok; rate = $rate; ended = $ended }
}

# A step passes on the first call, or on a retry (then marked flaky).
function Step([string]$proto, [string]$sim, [string]$tag) {
  $r = Call $proto $sim $tag; $tries = 1
  while (-not $r.ok -and $tries -le $Retry) { $r = Call $proto $sim "$tag-retry"; $tries++ }
  $r | Add-Member -NotePropertyName tries -NotePropertyValue $tries
  return $r
}

$outcomes = @(); $lines = @("SynthLink limits: $Ata; our buffer $Buffer ms; run limits-$stamp", '')
foreach ($proto in ($Protocols -split ',')) {
  $proto = $proto.Trim()
  $b = Step $proto '' "$proto-baseline"
  $lines += "== $proto  baseline: $(if ($b.ok) { 'ok ' + $b.rate } else { 'FAIL ' + $b.ended })"
  if (-not $b.ok) { $lines += '   no baseline: its ladders skipped'; continue }
  if ($Mode -ne 'profiles') {
    foreach ($axis in $Axes.Keys) {
      $a = $Axes[$axis]; $passed = 'none'; $trail = @()
      foreach ($v in $a.steps) {
        $sim = "$($a.base),$($a.key)=$v"
        $r = Step $proto $sim "$proto-$axis-$v"
        $trail += "$v " + $(if ($r.ok) { "ok $($r.rate)" + $(if ($r.tries -gt 1) { ' (flaky)' } else { '' }) } else { "FAIL $($r.ended)" })
        if ($r.ok) { $passed = "$v" } else { break }
      }
      $outcomes += [pscustomobject]@{ proto = $proto; kind = 'limit'; name = "$axis ($($a.key))"; result = $passed }
      $lines += ('   {0,-11} limit {1,-6} {2}' -f $axis, $passed, ($trail -join ' | '))
    }
  }
  if ($Mode -ne 'limits') {
    foreach ($p in $Profiles.Keys) {
      $r = Step $proto $Profiles[$p] "$proto-profile-$p"
      $res = if ($r.ok) { "ok $($r.rate)" + $(if ($r.tries -gt 1) { ' (flaky)' } else { '' }) } else { "FAIL $($r.ended)" }
      $outcomes += [pscustomobject]@{ proto = $proto; kind = 'profile'; name = $p; result = $res }
      $lines += ('   profile {0,-24} {1}' -f $p, $res)
    }
  }
  $lines += ''
}
$outcomes | Export-Csv -NoTypeInformation (Join-Path $top 'outcomes.csv')
$lines += 'Limits are the last step passed (one-way: jitter and delay in ms, loss in %, burst in packets of 20 ms).'
$lines | Set-Content (Join-Path $top 'summary.txt')
$lines | ForEach-Object { Write-Host $_ }
$zip = "$top.zip"
Compress-Archive -Path $top -DestinationPath $zip -Force
Write-Host "Send $zip"
