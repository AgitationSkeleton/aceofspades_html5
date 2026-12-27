# Runs a test (or any command) capped so it cannot take over the PC: pinned to the last N logical
# cores and at idle priority. Children inherit both when they start, but Chromium's GPU process
# (where SwiftShader draws all WebGL) does not keep them: it comes up on every core at AboveNormal
# priority (seen with chrome-headless-shell 1260: affinity 0xFFF, AboveNormal, ~8 of 12 cores in a
# Skirmish). So every 2 s the whole process tree is put back on the mask and at idle.
# Its output is printed when it ends.
#   powershell -ExecutionPolicy Bypass -File tests/capped.ps1 node tests/skirmish.mjs <outdir>
#   powershell -ExecutionPolicy Bypass -File tests/capped.ps1 -Cores 1 node tests/menus.mjs http://localhost:8781/
param(
  [int]$Cores = 2,
  [Parameter(Mandatory = $true, Position = 0)][string]$Exe,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$n = [Environment]::ProcessorCount
$Cores = [Math]::Max(1, [Math]::Min($Cores, $n))
# the last cores (away from core 0, where much of the system's own work lands)
$mask = 0
for ($i = $n - $Cores; $i -lt $n; $i++) { $mask = $mask -bor (1 -shl $i) }
$out = [System.IO.Path]::GetTempFileName()
$err = [System.IO.Path]::GetTempFileName()
$argList = @($Rest | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } })
$p = Start-Process -FilePath (Get-Command $Exe).Source -ArgumentList $argList -NoNewWindow -PassThru `
  -RedirectStandardOutput $out -RedirectStandardError $err
$null = $p.Handle   # (keeps the exit code readable)
# (set at once: the test loads its modules before it starts a browser, which then inherits these)
try { $p.ProcessorAffinity = [IntPtr]$mask } catch {}
try { $p.PriorityClass = 'Idle' } catch {}
$fixed = @{}
while (-not $p.WaitForExit(2000)) {
  # the tree under the test (parents are looked up in one query; ids of exited parents are not reused
  # within a run often enough to matter)
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId -ErrorAction SilentlyContinue)
  $tree = @{ [int]$p.Id = 1 }
  do {
    $grew = $false
    foreach ($q in $all) {
      if ($tree.ContainsKey([int]$q.ParentProcessId) -and -not $tree.ContainsKey([int]$q.ProcessId)) { $tree[[int]$q.ProcessId] = 1; $grew = $true }
    }
  } while ($grew)
  foreach ($id in $tree.Keys) {
    try {
      $c = [System.Diagnostics.Process]::GetProcessById($id)
      if ([int64]$c.ProcessorAffinity -ne $mask) { $c.ProcessorAffinity = [IntPtr]$mask; $fixed[$id] = 1 }
      if ($c.PriorityClass -ne 'Idle') { $c.PriorityClass = 'Idle'; $fixed[$id] = 1 }
    } catch {}
  }
}
Get-Content $out
Get-Content $err
if ($fixed.Count) { Write-Host "(capped.ps1: put $($fixed.Count) process(es) back on the cap)" }
Remove-Item $out, $err -ErrorAction SilentlyContinue
exit $p.ExitCode
