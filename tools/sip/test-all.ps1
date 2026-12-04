# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-all.ps1 -- DEVELOPMENT ONLY: every protocol against the real modem.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-all.ps1 -Port COM10
#
# Runs tools\sip\plans\all-protocols.txt through runtests.ps1: each protocol answer.js
# answers with, the Conexant forced to that one modulation, both WITH V.8 (automode 1)
# and WITHOUT it (automode 0, answer.js --v8 off), twice each; plus, once each, the
# old automode-0 caller against answer.js with V.8 on (our V.25 probe chain). A call
# passes when it connects, the typed line echoes, every /flood line arrives in order
# and exact, and /bye hangs up. At the end it writes summary.txt into the run's
# folder, adds it to the run's zip, and prints a table of protocol and way of
# starting (V.8, no V.8, probe), calls passed, and the rate each call came up at.
# Send the zip, as for any run.
#
# Run from the synthlink folder, synthmodem stopped. Windows PowerShell 5.1.

param(
  [string]$Port = 'COM10',
  [string]$Plan = 'tools\sip\plans\all-protocols.txt'
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$runner = Join-Path $root 'tools\sip\runtests.ps1'
if (-not (Test-Path $runner)) { throw "Run this from the synthlink folder (tools\sip\runtests.ps1 not found under $root)" }
$runs = Join-Path $root 'tools\sip\runs'
$before = @()
if (Test-Path $runs) { $before = @(Get-ChildItem -Path $runs -Directory | ForEach-Object { $_.Name }) }

& $runner -Port $Port -Plan $Plan

# The run this started: the one folder under runs\ that was not there before.
$runDir = Get-ChildItem -Path $runs -Directory | Where-Object { $before -notcontains $_.Name } |
  Sort-Object Name | Select-Object -Last 1
if (-not $runDir) { throw 'No new run folder under tools\sip\runs' }
$rows = Import-Csv (Join-Path $runDir.FullName 'results.csv')

# Per call: the protocol, whether it passed, and the rate from answer.js's call.log.
$calls = @()
foreach ($r in $rows) {
  $proto = ([regex]::Match($r.'answer options', '--proto (\S+)')).Groups[1].Value
  # How the call started: neither end with V.8, both with it, or the modem without
  # and answer.js with (its ANSam runs out, then the probe chain).
  $mode = 'V.8'
  if ($r.'answer options' -match '--v8 off' -or $proto -eq 'Bell103') { $mode = 'no V.8' }
  elseif ($r.AT -match 'AT\+MS=[^,;]+,0') { $mode = 'probe' }
  # The line, when the plan made it poorer (degraded.txt), keys a row of its own.
  $cond = ([regex]::Matches($r.'answer options', '--(rx-gain|tx-gain|noise|sim|jitter) \S+') | ForEach-Object { $_.Value -replace '^--', '' }) -join ' '
  $ok = ($r.connect -eq 'CONNECT') -and ($r.echo -eq 'ok') -and ($r.'flood ok' -eq 'ok') -and ($r.bye -eq 'ok')
  # Mid-call steps (m24-check.txt) pass only if the echo came back after them.
  if ($r.steps) { $cond = "$cond [$($r.steps)]".Trim(); $ok = $ok -and ($r.'mid-call' -match 'echo ok$') }
  $rate = ''
  $nn = '{0:D2}' -f [int]$r.n
  $log = Get-ChildItem -Path (Join-Path $runDir.FullName $nn) -Recurse -Filter 'call.log' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($log) {
    $text = Get-Content -Raw $log.FullName
    $m = [regex]::Match($text, 'CONNECT \S+ ([0-9]+) bps[^\r\n]*')
    if ($m.Success) { $rate = $m.Value.Substring(8) }
    $d = [regex]::Matches($text, 'data: we transmit (\d+), receive (\d+)')
    if ($d.Count) { $last = $d[$d.Count - 1]; $rate += " (tx $($last.Groups[1].Value) / rx $($last.Groups[2].Value))" }
    if ($text -match 'start-up failed at (\d+) baud') { $rate += ", fell back from $($Matches[1]) baud" }
  }
  $calls += ,[pscustomobject]@{ n = [int]$r.n; proto = $proto; mode = $mode; key = "$proto $mode $cond".Trim(); ok = $ok; result = $r.result; rate = $rate }
}

$out = @()
$out += "SynthLink against the real modem ($(Split-Path $Plan -Leaf)): run $($runDir.Name)"
$out += ''
$out += ('{0,-40} {1,-7} {2}' -f 'protocol', 'passed', 'each call')
$all = $true
foreach ($g in ($calls | Group-Object key)) {
  $passed = @($g.Group | Where-Object { $_.ok }).Count
  if ($passed -ne $g.Count) { $all = $false }
  $each = ($g.Group | ForEach-Object { if ($_.ok) { "ok $($_.rate)" } else { "FAIL $($_.result) $($_.rate)" } }) -join ' | '
  $out += ('{0,-40} {1,-7} {2}' -f $g.Name, "$passed of $($g.Count)", $each)
}
$out += ''
$out += $(if ($all) { 'Every call passed: connect, echo, flood exact, hang-up.' } else { 'Not every call passed: see the FAIL lines, and results.csv.' })

$summary = Join-Path $runDir.FullName 'summary.txt'
$out | Set-Content $summary
$out | ForEach-Object { Write-Host $_ }
$zip = Join-Path $runs "run-$($runDir.Name).zip"
if (Test-Path $zip) { Compress-Archive -Path $summary -DestinationPath $zip -Update }
Write-Host "Send $zip"
