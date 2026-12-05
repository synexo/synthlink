# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-outbound.ps1 -- DEVELOPMENT ONLY: SynthLink's modem DIALLING OUT
# (tools/sip/dial.js, the product's lib/sip), unattended. runtests.ps1 is the other
# way round (the real modem dials answer.js); this needs its own driver because
# here the real modem must answer, and echo.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-outbound.ps1 -Port COM10 -Ata 192.168.1.50
#   ... -Parts ata -Only 'ladder to a V.32bis|V.23 answerer'   (cases whose name matches)
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-outbound.ps1 -Parts netstalgia -Netstalgia "sip:NUMBER@sip.netstalgia.online;user=NAME"
#
# Part 'ata': dial.js calls the ATA on the LAN straight (sip:<AtaNumber>@<Ata>), the
# ATA rings the Conexant, this script answers it (ATA on RING) after setting its
# modulation, and echoes every byte it receives. dial.js sends a line and must get
# it back, and must get the Conexant's own line. AT#UD after every call.
# Part 'bulk' (not in the default): the same, but dial.js --bulk sends numbered lines
# for -BulkSecs and checks the echo line by line, a matrix at 14 400: our V.8 off, V.8
# offering V.34, V.8 offering V.32bis, and V.8 with --v32-mirror 1; each with and
# without V.42. call.log has good and damaged lines second by second. The lines start
# 8 s after CONNECT, once this script is echoing: a backlog written to the modem at
# once stalled this PC's RTP for 0.5-1 s in every no-V.42 call.
#   ... -Parts bulk -BulkSecs 60
# Part 'netstalgia': dial.js calls a Netstalgia board and must receive -MinBytes of
# its screen. -NsSend '5:n,55:ESC' instead types those keys at those seconds after
# CONNECT (no CR at 2 s) and holds every call -NsHold seconds, for captures.
# A dial string with ;user= and no ;pass= is asked for once here, kept
# in this process's environment (SIP_PASS) for dial.js, and removed at the end.
# Every call keeps dial.js's capture (rx.wav, tx.wav, call.log) in its folder:
#   tools\sip\runs\out-<date>\NN\  dial.out dial.err modem.txt <capture>\
#   tools\sip\runs\out-<date>\results.csv, and run-out-<date>.zip: send that.
# Run from the synthlink folder. Windows PowerShell 5.1. answer.js need not be
# stopped (dial.js binds 5062).

param(
  [string]$Port = 'COM10',
  [int]$Baud = 115200,
  [string]$Ata = '',
  [string]$AtaNumber = '1',
  [string]$Netstalgia = '',
  [string]$Parts = 'ata,netstalgia',
  [string]$DialExtra = '',
  [string]$Node = 'node',
  [string]$Diag = 'AT#UD',
  [int]$MinBytes = 200,
  [int]$PauseBetween = 5,
  [int]$Repeat = 1,
  [int]$BulkSecs = 60,
  [int]$NsHold = 45,
  [string]$NsSend = '',
  [string]$Only = ''
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
if (-not (Test-Path (Join-Path $root 'tools\sip\dial.js'))) { throw "Run this from the synthlink folder" }
$doAta = $Parts -match 'ata'
$doBulk = $Parts -match 'bulk'
$doNs = $Parts -match 'netstalgia'
if ($doBulk -and -not $Ata) { throw '-Ata <the ATA''s LAN address> is needed for part bulk' }
if ($doAta -and -not $Ata) { throw '-Ata <the ATA''s LAN address> is needed for part ata (or -Parts netstalgia)' }
if ($doNs -and -not $Netstalgia) { throw '-Netstalgia "<dial string>" is needed for part netstalgia (or -Parts ata)' }

# [name, Conexant AT commands after AT&F, dial.js options, the protocol we must reach]
$AtaCases = @(
  @('ANSam from a real answerer, V.8 to V.34',    '',            '--menu V34',              'V34',     2),
  @('analogue answerer, our 56k menu falls back', 'AT+MS=V34,1', '--menu V90',              'V34',     1),
  @('V.8 ladder to a V.32bis answerer',           'AT+MS=V32B,1','--menu V34',              'V32bis',  1),
  @('V.8 ladder to a V.32 answerer',              'AT+MS=V32,1', '--menu V34',              'V32bis',  2),
  @('V.8 ladder to a V.32bis answerer at 12000',  'AT+MS=V32B,1,4800,12000,4800,12000', '--menu V34', 'V32bis', 1),
  @('V.8 ladder to a V.32bis answerer at 9600',   'AT+MS=V32B,1,4800,9600,4800,9600',   '--menu V34', 'V32bis', 1),
  @('automode: plain ANS then AC (V.32bis)',      'AT+MS=V32B,0','--menu V34',              'V32bis',  2),
  @('automode: a V.32 answerer (interworking)',   'AT+MS=V32,0', '--menu V34',              'V32bis',  1),
  @('automode: USB1 (V.22bis)',                   'AT+MS=V22B,0','--menu V34',              'V22bis',  1),
  @('automode: USB1 (V.22)',                      'AT+MS=V22,0', '--menu V34',              'V22bis',  1),
  @('automode: V.23 answerer',                    'AT+MS=V23C,0','--menu V34',              'V23',     1),
  @('automode: V.21 answerer',                    'AT+MS=V21,0', '--menu V34',              'V21',     1),
  @('Bell 103 board from the Bell 103 menu',      'AT+MS=B103,0','--menu Bell103',          'Bell103', 1),
  @('our V.32bis without V.8 to ANSam (AA)',      '',            '--menu V32bis --v8 off',  'V32bis',  2),
  @('our V.22bis without V.8 to ANSam',           '',            '--menu V22bis --v8 off',  'V22bis',  1),
  @('our V.21 without V.8 to ANSam',              '',            '--menu V21 --v8 off',     'V21',     1)
)
# [name, Conexant AT commands, dial.js options, protocol, calls]; each with V.42 and without.
$BulkCases = @()
foreach ($b in @(
  @('our V.8 off',              '--menu V32bis --v8 off'),
  @('V.8 offering V.34',        '--menu V34'),
  @('V.8 offering V.32bis',     '--menu V32bis'),
  @('V.8 offering V.34, mirror','--menu V34 --v32-mirror 1'))) {
  $BulkCases += ,@("bulk 14400: $($b[0]), V.42",    'AT+MS=V32B,1', $b[1],             'V32bis', 2)
  $BulkCases += ,@("bulk 14400: $($b[0]), no V.42", 'AT+MS=V32B,1', "$($b[1]) --ec off", 'V32bis', 2)
}
$NsCases = @(
  @('V.34 menu',                                  '--menu V34',              'V34',     2),
  @('V.90 menu (does its JM offer PCM?)',         '--menu V90',              'V90|V34', 1),
  @('V.32bis menu with V.8',                      '--menu V32bis',           'V32bis',  1),
  @('V.22bis menu with V.8',                      '--menu V22bis',           'V22bis',  1),
  @('our V.32bis without V.8 to its ANSam (AA)',  '--menu V32bis --v8 off',  'V32bis',  2),
  @('our V.22bis without V.8',                    '--menu V22bis --v8 off',  'V22bis',  1),
  @('our V.21 without V.8',                       '--menu V21 --v8 off',     'V21',     1)
)

$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
$runDir = Join-Path $root "tools\sip\runs\out-$stamp"
New-Item -ItemType Directory -Force -Path $runDir | Out-Null
$csv = Join-Path $runDir 'results.csv'
'n,part,name,AT,dial,want,ok,result,protocol,bps,ec,bytes,modem,seconds' | Set-Content $csv

$sp = $null
if ($doAta -or $doBulk) {
  $sp = New-Object System.IO.Ports.SerialPort $Port, $Baud, 'None', 8, 'One'
  $sp.Handshake = 'RequestToSend'; $sp.DtrEnable = $true; $sp.RtsEnable = $true
  $sp.NewLine = "`r"; $sp.ReadTimeout = 200
  $sp.Open()
}
$script:log = $null
$script:buf = ''
function Note([string]$s) { if ($script:log) { Add-Content -Path $script:log -Value ("`n## " + (Get-Date -Format 'HH:mm:ss.fff') + ' ' + $s) } }
function Pull {
  $got = $sp.ReadExisting()
  if ($got) { $script:buf += $got; if ($script:log) { Add-Content -Path $script:log -Value $got -NoNewline } }
  return $got
}
function Send([string]$s) { if ($script:log) { Add-Content -Path $script:log -Value ("`n>> " + $s) }; $sp.Write($s + "`r") }
function WaitFor([string[]]$patterns, [double]$secs, $proc = $null) {
  $end = (Get-Date).AddSeconds($secs)
  while ((Get-Date) -lt $end) {
    Pull | Out-Null
    foreach ($p in $patterns) {
      $m = [regex]::Match($script:buf, $p)
      if ($m.Success) { $script:buf = $script:buf.Substring($m.Index + $m.Length); return $m.Value }
    }
    if ($proc -and $proc.HasExited) { return $null }
    Start-Sleep -Milliseconds 50
  }
  return $null
}
function Command([string]$cmd, [double]$secs = 5) { $script:buf = ''; Send $cmd; return WaitFor @('OK\r', 'ERROR') $secs }
function HangUp { Start-Sleep -Milliseconds 1200; $sp.Write('+++'); Start-Sleep -Milliseconds 1200; Command 'ATH0' 5 | Out-Null }

# dial.js, one call, its capture in $dir; returns the process.
function StartDial([string]$dialString, [string]$opts, [string]$dir) {
  $a = "tools/sip/dial.js `"$dialString`" $opts $DialExtra --capture-dir `"$dir`""
  Note ("dial.js " + ($a -replace ';pass=[^;"]*', ';pass=***'))   # the log goes into the zip
  return Start-Process -FilePath $Node -ArgumentList $a -WorkingDirectory $root -PassThru -NoNewWindow `
           -RedirectStandardOutput (Join-Path $dir 'dial.out') -RedirectStandardError (Join-Path $dir 'dial.err')
}
function DialResult([string]$dir) {
  $f = Join-Path $dir 'dial.err'
  $r = $null
  if (Test-Path $f) { $r = Select-String -Path $f -Pattern 'RESULT (\S+) (\S+) (\d+) (\S+) (\d+)' | Select-Object -Last 1 }
  if (-not $r) { return @{ result = 'no RESULT'; protocol = ''; bps = ''; ec = ''; bytes = '' } }
  $g = $r.Matches[0].Groups
  return @{ result = $g[1].Value; protocol = $g[2].Value; bps = $g[3].Value; ec = $g[4].Value; bytes = $g[5].Value }
}

$secret = $false
try {
  if ($doNs -and $Netstalgia -match ';user=' -and $Netstalgia -notmatch ';pass=' -and -not $env:SIP_PASS) {
    $ss = Read-Host -AsSecureString 'Netstalgia SIP password (kept in this process only)'
    $env:SIP_PASS = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))
    $secret = $true
  }
  $list = @()
  if ($doAta) { foreach ($c in $AtaCases) { if ($Only -and $c[0] -notmatch $Only) { continue }; for ($i = 0; $i -lt $c[4] * $Repeat; $i++) { $list += ,@('ata', $c[0], $c[1], $c[2], $c[3]) } } }
  if ($doBulk) { foreach ($c in $BulkCases) { if ($Only -and $c[0] -notmatch $Only) { continue }; for ($i = 0; $i -lt $c[4] * $Repeat; $i++) { $list += ,@('bulk', $c[0], $c[1], $c[2], $c[3]) } } }
  if ($doNs) { foreach ($c in $NsCases) { if ($Only -and $c[0] -notmatch $Only) { continue }; for ($i = 0; $i -lt $c[3] * $Repeat; $i++) { $list += ,@('netstalgia', $c[0], '', $c[1], $c[2]) } } }
  Write-Host "Outbound run $stamp`: $($list.Count) calls, into $runDir"

  $n = 0
  foreach ($c in $list) {
    $n++
    $part = $c[0]; $name = $c[1]; $at = $c[2]; $opts = $c[3]; $want = $c[4]
    $dir = Join-Path $runDir ('{0:D2}' -f $n)
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $script:log = Join-Path $dir 'modem.txt'
    $t0 = Get-Date
    $modem = ''
    Write-Host ("[{0}/{1}] {2}: {3}  ({4} {5})" -f $n, $list.Count, $part, $name, $at, $opts)
    if ($part -eq 'ata' -or $part -eq 'bulk') {
      $isBulk = $part -eq 'bulk'
      $sp.DiscardInBuffer()
      foreach ($cmd in (@('AT&F', 'ATS0=0') + $at.Split(';'))) { if ($cmd.Trim()) { Command $cmd.Trim() 5 | Out-Null } }
      $script:buf = ''
      $hello = "HELLO-FROM-SYNTHLINK-$n"; $back = "HELLO-FROM-CONEXANT-$n"
      $script_ = if ($isBulk) { "--bulk $BulkSecs --bulk-after 8" } else { "--say $hello --expect `"$hello|$back`" --hold 60" }
      $p = StartDial "sip:$AtaNumber@$Ata" "$opts $script_" $dir
      if (-not (WaitFor @('RING') 45 $p)) { $modem = 'no RING' }
      else {
        Send 'ATA'
        $r = WaitFor @('CONNECT[^\r\n]*', 'NO CARRIER', 'ERROR') 90 $p
        if ($r -and $r -like 'CONNECT*') {
          $modem = $r.Trim(); Note 'echoing'
          $said = $isBulk; $until = (Get-Date).AddSeconds($(if ($isBulk) { $BulkSecs + 60 } else { 75 })); $lost = $false
          while ((Get-Date) -lt $until -and -not $p.HasExited) {
            $got = Pull
            if ($script:buf -match 'NO CARRIER') { $lost = $true; break }
            if ($got) { $sp.Write($got) }
            if ($isBulk -and $script:buf.Length -gt 64) { $script:buf = $script:buf.Substring($script:buf.Length - 32) }
            if (-not $said -and ((Get-Date) - $t0).TotalSeconds -gt 3) { Start-Sleep -Seconds 2; $sp.Write("$back`r"); $said = $true }
            Start-Sleep -Milliseconds 30
          }
          if (-not $lost -and -not (WaitFor @('NO CARRIER') 10)) { HangUp }
        } elseif ($r) { $modem = $r } else { $modem = 'no CONNECT' }
      }
      for ($i = 0; $i -lt 300 -and -not $p.HasExited; $i++) { Start-Sleep -Milliseconds 100 }
      if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
      Start-Sleep -Milliseconds 500
      if ($Diag) { Command $Diag 8 | Out-Null }
    } else {
      $keys = if ($NsSend) { "--send-at $NsSend" } else { '--say ""' }
      $p = StartDial $Netstalgia "$opts $keys --min-bytes $MinBytes --hold $NsHold" $dir
      for ($i = 0; $i -lt (10 * ($NsHold + 105)) -and -not $p.HasExited; $i++) { Start-Sleep -Milliseconds 100 }
      if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
    }
    $d = DialResult $dir
    $ok = if ($d.result -eq 'pass' -and $d.protocol -match "^($want)$") { 'ok' } else { 'FAIL' }
    $secs = [int]((Get-Date) - $t0).TotalSeconds
    $row = @($n, $part, "`"$name`"", "`"$at`"", "`"$opts $DialExtra`"", $want, $ok, $d.result, $d.protocol, $d.bps, $d.ec, $d.bytes, "`"$modem`"", $secs) -join ','
    Add-Content -Path $csv -Value $row
    Write-Host ("   {0}: {1} {2} {3} {4} bytes; modem {5} ({6} s)" -f $ok, $d.protocol, $d.bps, $d.ec, $d.bytes, $modem, $secs)
    Start-Sleep -Seconds $PauseBetween
  }
} finally {
  if ($secret) { Remove-Item Env:SIP_PASS -ErrorAction SilentlyContinue }
  if ($sp) { $sp.Close() }
}
$zip = Join-Path $root "tools\sip\runs\run-out-$stamp.zip"
Compress-Archive -Path $runDir -DestinationPath $zip -Force
Write-Host "Done. Send $zip"
