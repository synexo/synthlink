# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-internet.ps1 -- DEVELOPMENT ONLY: the real modem across a simulated
# internet.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-internet.ps1 -Port COM10
#
# Runs tools\sip\plans\internet.txt through runtests.ps1: for each protocol the
# Conexant calls with, a ladder of lines between the gateway and answer.js -- none,
# the product's playout buffer alone, then delay, jitter and loss through answer.js
# --sim (what server.js does with sipSimulateInternet) -- so a failure says which
# step broke it. A call passes when it connects, the typed line echoes, every /flood
# line arrives in order and exact, and /bye hangs up. At the end it writes
# summary.txt into the run's folder, adds it to the run's zip, and prints one row per
# protocol and line: passed or not, the rate, how answer.js's call ended, and the
# buffer's own figures (gaps it filled, packets too late, the depth it ran at).
# Send the zip, as for any run: each call's rx.wav, tx.wav and call.log are in it.
#
# Run from the synthlink folder, synthmodem stopped. Windows PowerShell 5.1. One
# call per line, about 25 calls: allow 45 minutes.

param(
  [string]$Port = 'COM10',
  [string]$Plan = 'tools\sip\plans\internet.txt'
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

$calls = @()
foreach ($r in $rows) {
  $opts = $r.'answer options'
  $proto = ([regex]::Match($opts, '--proto (\S+)')).Groups[1].Value
  # The line: what is left of the options once the protocol is taken out.
  $line = ($opts -replace '--proto \S+', '').Trim() -replace '\s+', ' '
  if (-not $line) { $line = 'plain' }
  $ok = ($r.connect -eq 'CONNECT') -or ($r.connect -like 'CONNECT*')
  $ok = $ok -and ($r.echo -eq 'ok') -and ($r.'flood ok' -eq 'ok') -and ($r.bye -eq 'ok')
  $rate = ''; $ended = ''; $buffer = ''; $dropped = ''
  $nn = '{0:D2}' -f [int]$r.n
  $log = Get-ChildItem -Path (Join-Path $runDir.FullName $nn) -Recurse -Filter 'call.log' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($log) {
    $text = Get-Content -Raw $log.FullName
    $m = [regex]::Match($text, 'CONNECT (\S+ [0-9]+) bps')
    if ($m.Success) { $rate = $m.Groups[1].Value }
    $d = [regex]::Matches($text, 'data: we transmit (\d+), receive (\d+)')
    if ($d.Count) { $last = $d[$d.Count - 1]; $rate += " (tx $($last.Groups[1].Value) / rx $($last.Groups[2].Value))" }
    $m = [regex]::Match($text, 'handshake failed: [^\r\n]*'); if ($m.Success) { $ended = $m.Value }
    $m = [regex]::Match($text, 'call ended: ([^\r\n]*)'); if ($m.Success -and -not $ended) { $ended = $m.Groups[1].Value }
    $m = [regex]::Match($text, 'jitter buffer: ([^\r\n]*)'); if ($m.Success) { $buffer = $m.Groups[1].Value }
    $m = [regex]::Match($text, 'simulated internet dropped (\d+)'); if ($m.Success) { $dropped = "sim dropped $($m.Groups[1].Value)" }
  }
  $calls += ,[pscustomobject]@{ n = [int]$r.n; proto = $proto; line = $line; ok = $ok; result = $r.result;
                                rate = $rate; ended = $ended; buffer = $buffer; dropped = $dropped }
}

$out = @()
$out += "SynthLink against the real modem across a simulated internet: run $($runDir.Name)"
$out += ''
$all = $true
foreach ($g in ($calls | Group-Object proto)) {
  $out += "== $($g.Name)"
  foreach ($c in $g.Group) {
    if (-not $c.ok) { $all = $false }
    $head = if ($c.ok) { 'ok  ' } else { 'FAIL' }
    $out += ('  {0:D2} {1} {2,-44} {3}' -f $c.n, $head, $c.line, $(if ($c.ok) { $c.rate } else { "$($c.result) $($c.rate)".Trim() }))
    $more = @($c.ended, $c.buffer, $c.dropped) | Where-Object { $_ }
    if ($more.Count) { $out += ('          ' + ($more -join '; ')) }
  }
}
$out += ''
$out += $(if ($all) { 'Every call passed: connect, echo, flood exact, hang-up.' } else { 'Not every call passed: see the FAIL lines, and results.csv.' })

$summary = Join-Path $runDir.FullName 'summary.txt'
$out | Set-Content $summary
$out | ForEach-Object { Write-Host $_ }
$zip = Join-Path $runs "run-$($runDir.Name).zip"
if (Test-Path $zip) { Compress-Archive -Path $summary -DestinationPath $zip -Update }
Write-Host "Send $zip"
