# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/runtests.ps1 -- DEVELOPMENT ONLY: a batch of real-modem calls, unattended.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\runtests.ps1 -Port COM10
#   powershell -ExecutionPolicy Bypass -File tools\sip\runtests.ps1 -Port COM10 -Plan my-plan.txt
#
# Run from the synthlink folder, with synthmodem stopped (answer.js takes 5060).
# For each test in the plan it starts a fresh `node tools/sip/answer.js ... --once`,
# then drives the modem on -Port the way you would at a terminal:
#   ATZ, ATX0 (and the test's own AT commands), ATDT, and on CONNECT:
#   /stats, an echo check, /flood N with every line checked, /stats, /bye.
# After each call it asks the modem for its own figures (AT#UD on a Conexant), waits
# for answer.js to exit, and keeps everything in one folder per run:
#   tools\sip\runs\<date>\NN\<capture>\  rx.wav tx.wav call.log  (answer.js's, as ever)
#   tools\sip\runs\<date>\NN\modem.txt   every byte to and from the modem
#   tools\sip\runs\<date>\NN\answer.txt  answer.js's console
#   tools\sip\runs\<date>\results.csv    one line per test
# and zips the run folder at the end: send that zip.
#
# A plan is a text file, one test per line, fields split by '|':
#   answer.js options | extra AT commands (';'-separated, optional) | flood kB | times | mid-call steps
# Mid-call steps (optional, ';'-separated) run after the echo check, before the flood:
# '/retrain', '/reneg BPS' (answer.js's end asks), 'ATO1' (the modem retrains, from
# command mode), 'wait S'; then the echo again.
# or, for the known-good reference (d-modem, through synthmodem):
#   synthmodem        | extra AT commands                           | hold s   | times
# which starts synthmodem (-SynthmodemDir, default ..\synthmodem) with its RTP tap
# (RTP_TAP_DIR) pointed at the test's folder, dials, holds the connection that long,
# hangs up, takes AT#UD and stops synthmodem and its VM. tools\sip\plans\ has plans.
#   --proto V34                        |                    | 16 | 4
#   --proto V34 --v34-rate 26400       |                    | 16 | 1
#   --proto V90                        |                    | 16 | 3
#   --proto V32bis                     | AT+MS=V32B,1,14400,14400 | 4 | 1
# Lines starting with '#' are skipped. Without -Plan the built-in one below runs.
# -RunDir D writes into D instead of a dated folder, and -NoZip leaves the zip to
# the caller (test-limits.ps1).
# tools\sip\test-all.ps1 runs plans\all-protocols.txt (every protocol, twice) and
# prints a pass table.
#
# Windows PowerShell 5.1 (powershell.exe) has System.IO.Ports built in; that is the
# one to use. Nothing here is part of SynthLink.

param(
  [string]$Port = 'COM10',
  [int]$Baud = 115200,
  [string]$Plan = '',
  [string]$Node = 'node',
  [string]$Dial = 'ATDT',
  [string]$Init = 'ATZ;ATX0',
  [string]$Diag = 'AT#UD',
  [int]$ConnectTimeout = 120,
  [int]$FloodTimeout = 120,
  [int]$PauseBetween = 5,
  [string]$SynthmodemDir = '',
  [string]$RunDir = '',
  [switch]$NoZip
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
if (-not (Test-Path (Join-Path $root 'tools\sip\answer.js'))) { throw "Run this from the synthlink folder (tools\sip\answer.js not found under $root)" }
if (-not $SynthmodemDir) { $SynthmodemDir = Join-Path (Split-Path $root -Parent) 'synthmodem' }

$defaultPlan = @'
--proto V34                  |  | 16 | 4
--proto V34 --v34-rate 26400 |  | 16 | 1
--proto V90                  |  | 16 | 3
'@

# ---- the plan -----------------------------------------------------------------
$lines = if ($Plan) { Get-Content $Plan } else { $defaultPlan -split "`r?`n" }
$tests = @()
foreach ($l in $lines) {
  $t = $l.Trim()
  if (-not $t -or $t.StartsWith('#')) { continue }
  $f = $t.Split('|') | ForEach-Object { $_.Trim() }
  while ($f.Count -lt 5) { $f += '' }
  $times = 1; if ($f[3]) { $times = [int]$f[3] }
  $kb = 16; if ($f[2]) { $kb = [int]$f[2] }
  for ($i = 0; $i -lt $times; $i++) { $tests += ,@{ args = $f[0]; at = $f[1]; kb = $kb; mid = $f[4] } }
}
if (-not $tests.Count) { throw 'The plan has no tests' }

$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
# -RunDir: a driver's own folder for this batch (test-limits.ps1); it zips the whole.
$runDir = if ($RunDir) { $RunDir } else { Join-Path $root "tools\sip\runs\$stamp" }
New-Item -ItemType Directory -Force -Path $runDir | Out-Null
$csv = Join-Path $runDir 'results.csv'
'n,answer options,AT,result,connect,echo,flood lines,flood ok,bye,seconds,capture,steps,mid-call' | Set-Content $csv
Write-Host "Run $stamp`: $($tests.Count) tests on $Port, into $runDir"

# ---- the modem ----------------------------------------------------------------
$sp = New-Object System.IO.Ports.SerialPort $Port, $Baud, 'None', 8, 'One'
$sp.Handshake = 'RequestToSend'
$sp.DtrEnable = $true
$sp.RtsEnable = $true
$sp.NewLine = "`r"
$sp.ReadTimeout = 200
$sp.Open()

$script:log = $null
$script:buf = ''
function Note([string]$s) { if ($script:log) { Add-Content -Path $script:log -Value ("## " + (Get-Date -Format 'HH:mm:ss.fff') + ' ' + $s) } }
function Pull {
  $got = $sp.ReadExisting()
  if ($got) { $script:buf += $got; if ($script:log) { Add-Content -Path $script:log -Value $got -NoNewline } }
}
function Send([string]$s) {
  if ($script:log) { Add-Content -Path $script:log -Value ("`n>> " + $s) }
  $sp.Write($s + "`r")
}
# Wait for any of the patterns; returns the one matched (and consumes the buffer up
# to it), or $null on timeout.
function WaitFor([string[]]$patterns, [double]$secs) {
  $end = (Get-Date).AddSeconds($secs)
  while ((Get-Date) -lt $end) {
    Pull
    foreach ($p in $patterns) {
      $m = [regex]::Match($script:buf, $p)
      if ($m.Success) { $script:buf = $script:buf.Substring($m.Index + $m.Length); return $m.Value }
    }
    Start-Sleep -Milliseconds 50
  }
  return $null
}
function Command([string]$cmd, [double]$secs = 5) {
  $script:buf = ''
  Send $cmd
  return WaitFor @('\r\nOK\r\n', 'OK\r', 'ERROR') $secs
}
function HangUp {
  # Back to command mode the Hayes way, then on-hook.
  Start-Sleep -Milliseconds 1200; $sp.Write('+++'); Start-Sleep -Milliseconds 1200
  Command 'ATH0' 5 | Out-Null
}

# ---- the tests ----------------------------------------------------------------
$n = 0
foreach ($t in $tests) {
  $n++
  $dir = Join-Path $runDir ('{0:D2}' -f $n)
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $script:log = Join-Path $dir 'modem.txt'
  $res = @{ result = ''; connect = ''; echo = ''; lines = 0; floodOk = ''; bye = ''; capture = ''; mid = '' }
  $t0 = Get-Date
  Write-Host ("[{0}/{1}] {2} {3}" -f $n, $tests.Count, $t.args, $t.at)

  $ansOut = Join-Path $dir 'answer.txt'
  $isSm = $t.args -eq 'synthmodem'
  if ($isSm) {
    # synthmodem with d-modem, its RTP tap writing into this test's folder.
    $env:RTP_TAP_DIR = $dir
    $smNode = Join-Path $SynthmodemDir 'win\nodejs\node.exe'
    if (-not (Test-Path $smNode)) { $smNode = $Node }
    $ansArgs = 'src/index.js'
    $ans = Start-Process -FilePath $smNode -ArgumentList $ansArgs -WorkingDirectory $SynthmodemDir -PassThru -NoNewWindow `
             -RedirectStandardOutput $ansOut -RedirectStandardError (Join-Path $dir 'answer.err')
    $readyText = 'SynthModem ready'; $readyTries = 900
  } else {
    # answer.js, fresh, for one call, its captures under this test's folder.
    $ansArgs = "tools/sip/answer.js $($t.args) --once --capture-dir `"$dir`""
    $ans = Start-Process -FilePath $Node -ArgumentList $ansArgs -WorkingDirectory $root -PassThru -NoNewWindow `
             -RedirectStandardOutput $ansOut -RedirectStandardError (Join-Path $dir 'answer.err')
    $readyText = 'answering with'; $readyTries = 100
  }
  $ready = $false
  for ($i = 0; $i -lt $readyTries -and -not $ready; $i++) {
    Start-Sleep -Milliseconds 100
    if ((Test-Path $ansOut) -and (Select-String -Path $ansOut -Pattern $readyText -Quiet)) { $ready = $true }
    if ($ans.HasExited) { break }
  }
  if (-not $ready) {
    $res.result = "$(if ($isSm) { 'synthmodem' } else { 'answer.js' }) did not start"
    Write-Host "   $($res.result): see $dir"
  } else {
    Note "started: $ansArgs"
    $sp.DiscardInBuffer()
    foreach ($c in ($Init.Split(';') + $t.at.Split(';'))) { if ($c.Trim()) { Command $c.Trim() 5 | Out-Null } }
    $script:buf = ''
    Send $Dial
    $r = WaitFor @('CONNECT[^\r\n]*', 'NO CARRIER', 'BUSY', 'NO DIALTONE', 'NO ANSWER', 'ERROR') $ConnectTimeout
    if (-not $r) {
      $res.result = "no result in $ConnectTimeout s"
      Note 'dial timed out: aborting'
      $sp.Write("`r"); WaitFor @('NO CARRIER', 'OK') 10 | Out-Null
      Command 'ATH0' 5 | Out-Null
    } elseif ($r -notlike 'CONNECT*') {
      $res.result = $r
    } elseif ($isSm) {
      # d-modem: no echo or flood behind it (synthmodem hands the line to a BBS), so
      # the connection is held, then dropped from this end.
      $res.result = 'CONNECT'; $res.connect = $r.Trim()
      Note "holding $($t.kb) s"
      $until = (Get-Date).AddSeconds($t.kb); $lost = $false
      while ((Get-Date) -lt $until) { Pull; if ($script:buf -match 'NO CARRIER') { $lost = $true; break }; Start-Sleep -Milliseconds 200 }
      if ($lost) { $res.bye = 'carrier lost while held' } else { $res.bye = 'held'; HangUp }
    } else {
      $res.result = 'CONNECT'; $res.connect = $r.Trim()
      # The waits below are for text at the line's rate: the banner alone is ten
      # seconds at 300 bit/s, so the slow modes get longer. ATX0's CONNECT carries
      # no rate, so the protocol answer.js was told to answer with says which.
      $slow = 1
      if ($t.args -match '--proto (V21|Bell103)\b') { $slow = 4 }
      elseif ($t.args -match '--proto (V22|V23)\b') { $slow = 3 }
      elseif ($t.args -match '--proto V22bis\b') { $slow = 2 }
      # The banner ends with the /bye help line.
      WaitFor @('/bye[^\r\n]*hang up[^\r\n]*\r?\n') (20 * $slow) | Out-Null
      Send '/stats'; WaitFor @('host: [^\r\n]*\r?\n') (10 * $slow) | Out-Null
      $probe = "echo check $n " + (Get-Random -Maximum 99999)
      Send $probe
      if (WaitFor @([regex]::Escape($probe)) (10 * $slow)) { $res.echo = 'ok' } else { $res.echo = 'FAIL' }
      if ($t.mid) {
        # Mid-call steps: '/retrain' or '/reneg BPS' (answer.js asks), 'ATO1' or any
        # AT command (the modem, from command mode: +++ first), 'wait S'. Then the
        # echo again, which is what says the call came through them.
        $said = @()
        foreach ($st in $t.mid.Split(';')) {
          $st = $st.Trim(); if (-not $st) { continue }
          if ($st -match '^wait (\d+)$') { Start-Sleep -Seconds ([int]$Matches[1]); continue }
          $script:buf = ''
          if ($st -like 'AT*') {
            Start-Sleep -Milliseconds 1200; $sp.Write('+++')
            if (-not (WaitFor @('OK') 5)) { $said += "$st (no OK to +++)"; continue }
            $script:buf = ''; Send $st
            $r2 = WaitFor @('CONNECT[^\r\n]*', 'NO CARRIER', 'ERROR') 60
            $said += "$st $(if ($r2) { $r2.Trim() } else { 'no result' })"
          } else {
            Send $st
            # /stats ends with its host line; a V.34 or V.90 retrain holds the reply ~15 s.
            if ($st -like '/stats*') { $r2 = WaitFor @('host: [^\r\n]*\r?\n') (10 * $slow); if ($r2) { $r2 = 'ok' } }
            else { $r2 = WaitFor @('(asked|refused)\r?\n') (45 * $slow) }
            $said += "$st $(if ($r2) { $r2.Trim() } else { 'no reply' })"
            Start-Sleep -Seconds 15
          }
        }
        $probe = "after $n " + (Get-Random -Maximum 99999)
        $script:buf = ''; Send $probe
        $res.mid = ($said -join '; ') + $(if (WaitFor @([regex]::Escape($probe)) (20 * $slow)) { '; echo ok' } else { '; echo FAIL' })
      }
      $script:buf = ''
      Send "/flood $($t.kb)"
      $end = WaitFor @('-- end of flood: \d+ lines --') $FloodTimeout
      # Everything since the command is what came back: count the lines and check
      # they are the numbered ones, in order, each exact.
      $text = Get-Content -Raw $script:log
      $from = $text.LastIndexOf(">> /flood")
      $seg = if ($from -ge 0) { $text.Substring($from) } else { '' }
      $want = 0; $good = $true; $count = 0
      foreach ($m in [regex]::Matches($seg, '(?m)^(\d{6}) (.*?)\r?$')) {
        $count++
        $want++
        if ([int]$m.Groups[1].Value -ne $want -or $m.Groups[2].Value -ne 'The quick brown fox jumps over the lazy dog 0123456789') { $good = $false }
      }
      $res.lines = $count
      if ($end) {
        $said = [int]([regex]::Match($end, '\d+').Value)
        $res.floodOk = if ($good -and $count -eq $said) { 'ok' } else { "FAIL ($count of $said)" }
      } else { $res.floodOk = "no end in $FloodTimeout s" }
      Send '/stats'; WaitFor @('host: [^\r\n]*\r?\n') (10 * $slow) | Out-Null
      Send '/bye'
      if (WaitFor @('NO CARRIER') 20) { $res.bye = 'ok' } else { $res.bye = 'no NO CARRIER'; HangUp }
    }
    # The modem's own view of the call.
    if ($Diag) { Start-Sleep -Milliseconds 500; Command $Diag 8 | Out-Null }
  }
  if ($isSm) {
    # synthmodem runs until stopped, with its VM under it: the whole tree goes.
    Start-Sleep -Seconds 2
    if (-not $ans.HasExited) { & taskkill /PID $ans.Id /T /F | Out-Null }
    Remove-Item Env:RTP_TAP_DIR -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
  } else {
    # answer.js leaves on its own once the call has ended (--once).
    for ($i = 0; $i -lt 150 -and -not $ans.HasExited; $i++) { Start-Sleep -Milliseconds 100 }
    if (-not $ans.HasExited) { Note 'answer.js still running: stopped'; Stop-Process -Id $ans.Id -Force }
  }
  $cap = Get-ChildItem -Path $dir -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cap) { $res.capture = $cap.Name }
  elseif ($isSm) { $tap = Get-ChildItem -Path $dir -Filter '*_ext.rtp' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($tap) { $res.capture = $tap.Name } }
  $secs = [int]((Get-Date) - $t0).TotalSeconds
  $row = @($n, "`"$($t.args)`"", "`"$($t.at)`"", "`"$($res.result)`"", "`"$($res.connect)`"", $res.echo, $res.lines, "`"$($res.floodOk)`"", $res.bye, $secs, $res.capture, "`"$($t.mid)`"", "`"$($res.mid)`"") -join ','
  Add-Content -Path $csv -Value $row
  Write-Host ("   {0} {1}  echo {2}  flood {3}  bye {4}  ({5} s)" -f $res.result, $res.connect, $res.echo, $res.floodOk, $res.bye, $secs)
  if ($res.mid) { Write-Host "   mid-call: $($res.mid)" }
  Start-Sleep -Seconds $PauseBetween
}

$sp.Close()
if ($NoZip) { return }
$zip = Join-Path $root "tools\sip\runs\run-$stamp.zip"
Compress-Archive -Path $runDir -DestinationPath $zip -Force
Write-Host "Done. Send $zip"
