# SPDX-License-Identifier: GPL-3.0-or-later
# tools/sip/test-trn.ps1 -- DEVELOPMENT ONLY: an A/B of our V.32bis start-up TRN
# length against the real modem. test-outbound.ps1's "V.8 ladder to a V.32bis
# answerer", -Times calls at each of -Lengths, our TRN in symbols (dial.js
# --v32-trn; 8192 is the default and the control), then one zip of the runs.
#
#   powershell -ExecutionPolicy Bypass -File tools\sip\test-trn.ps1 -Port COM10 -Ata 192.168.100.3
#
# Run from the synthlink folder. Windows PowerShell 5.1. Send the run-trn zip.

param(
  [string]$Port = 'COM10',
  [string]$Ata = '',
  [int]$Times = 2,
  [string]$Lengths = '8192,6144,4096,3072,2560,2048,1280'
)

$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
if (-not (Test-Path (Join-Path $root 'tools\sip\test-outbound.ps1'))) { throw "Run this from the synthlink folder" }
if (-not $Ata) { throw '-Ata <the ATA''s LAN address> is needed' }
$runs = Join-Path $root 'tools\sip\runs'
$stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'
$dirs = @()

foreach ($n in $Lengths.Split(',')) {
  $before = @(Get-ChildItem -Path $runs -Directory -Filter 'out-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  Write-Host "`n=== our TRN $n symbols ==="
  & (Join-Path $root 'tools\sip\test-outbound.ps1') -Port $Port -Ata $Ata -Parts ata `
      -Only '^V\.8 ladder to a V\.32bis answerer$' -Repeat $Times -DialExtra "--v32-trn $n"
  $new = @(Get-ChildItem -Path $runs -Directory -Filter 'out-*' | Where-Object { $before -notcontains $_.FullName } | ForEach-Object { $_.FullName })
  $dirs += $new
  Start-Sleep -Seconds 5
}

$zip = Join-Path $runs "run-trn-$stamp.zip"
Compress-Archive -Path $dirs -DestinationPath $zip -Force
Write-Host "`nDone. Send $zip"
