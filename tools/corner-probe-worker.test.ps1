# Run with Windows PowerShell 5.1 on a desktop session. Exercises the corner
# probe's embedded capture worker for real: it parses and compiles, then
# photographs a window this test owns (known colours, its own process and
# title), the same way the probe photographs Zen's corners.
$ErrorActionPreference = 'Stop'
$source = Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'corner-probe.js')
$worker = [regex]::Match($source, 'const capturePS = String.raw`([\s\S]*?)`;').Groups[1].Value
if (!$worker) { throw 'Embedded capture worker missing' }
$tokens = $null; $parseErrors = $null
$null = [System.Management.Automation.Language.Parser]::ParseInput($worker, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$csharp = [regex]::Match($worker, "Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@").Groups[1].Value
if (!$csharp) { throw 'Embedded Win32 declarations missing' }
Add-Type -TypeDefinition $csharp
Write-Host 'Worker parses and its Win32 declarations compile'

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$marker = 'ZZCORNERS-' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$dir = Join-Path ([IO.Path]::GetTempPath()) ('zen-corner-worker-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory $dir
[IO.File]::WriteAllText((Join-Path $dir 'capture.ps1'), $worker, (New-Object System.Text.UTF8Encoding($false)))

# Amber everywhere, a blue square in the middle.
$form = New-Object System.Windows.Forms.Form
$form.Text = $marker; $form.StartPosition = 'Manual'; $form.Location = New-Object System.Drawing.Point(120, 120)
$form.ClientSize = New-Object System.Drawing.Size(320, 240); $form.TopMost = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(255, 200, 0)
$blue = New-Object System.Windows.Forms.Panel
$blue.BackColor = [System.Drawing.Color]::FromArgb(0, 64, 255); $blue.Location = New-Object System.Drawing.Point(140, 100); $blue.Size = New-Object System.Drawing.Size(40, 40)
$form.Controls.Add($blue)
$form.Show(); $form.Activate()
for ($i = 0; $i -lt 20; $i++) { [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50 }

$shell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$process = Start-Process $shell -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $dir 'capture.ps1'), '-Directory', $dir) -PassThru -WindowStyle Hidden
try {
  $request = @{ id = 1; pid = $PID; marker = $marker; width = $form.ClientSize.Width; height = $form.ClientSize.Height
    rois = @(@{ name = 'winTL'; x = 0; y = 0; width = 16; height = 16 }, @{ name = 'middle'; x = 150; y = 110; width = 20; height = 20 }) }
  [IO.File]::WriteAllText((Join-Path $dir 'request-01.tmp'), ($request | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Move-Item (Join-Path $dir 'request-01.tmp') (Join-Path $dir 'request-01.json')
  $reply = Join-Path $dir 'response-01.json'
  $end = [DateTime]::UtcNow.AddSeconds(30)
  while (!(Test-Path $reply)) {
    if ($process.HasExited) { throw ('Worker exited: ' + (Get-Content -Raw (Join-Path $dir 'fatal.json') -ErrorAction SilentlyContinue)) }
    if ([DateTime]::UtcNow -gt $end) { throw 'Worker did not reply' }
    $form.Activate(); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 50
  }
  $answer = Get-Content -Raw -Encoding UTF8 $reply | ConvertFrom-Json
  if ($answer.error) { throw ('Worker refused: ' + $answer.error + ' at ' + $answer.failure.stage + ' ' + ($answer.identity | ConvertTo-Json -Compress)) }
  if (@($answer.files).Count -ne 2) { throw 'Expected two crops' }
  if (!$answer.geometry -or @($answer.geometry.client).Count -ne 4) { throw 'Window geometry missing' }
  foreach ($file in $answer.files) {
    $bitmap = New-Object System.Drawing.Bitmap((Join-Path $dir $file.name))
    try {
      $center = $bitmap.GetPixel([int]($bitmap.Width / 2), [int]($bitmap.Height / 2))
      $want = if ($file.roi -eq 'middle') { @(0, 64, 255) } else { @(255, 200, 0) }
      if ([Math]::Abs($center.R - $want[0]) + [Math]::Abs($center.G - $want[1]) + [Math]::Abs($center.B - $want[2]) -gt 12) {
        throw ("{0}: expected {1} at its centre, got {2},{3},{4}" -f $file.roi, ($want -join ','), $center.R, $center.G, $center.B)
      }
    } finally { $bitmap.Dispose() }
  }
  Write-Host ('Worker captured its window at scale ' + $answer.scale + ': ' + ($answer.geometry | ConvertTo-Json -Compress))
} finally {
  [IO.File]::WriteAllText((Join-Path $dir 'stop'), 'stop')
  if (!$process.WaitForExit(5000)) { $process.Kill() }
  $form.Close()
  Remove-Item -Recurse -Force $dir
}
