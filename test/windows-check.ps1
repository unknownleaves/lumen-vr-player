# Runs on GitHub's Windows machine before every release: installs the new build and checks that it really opens.
#   pwsh test/windows-check.ps1 -Installer dist\Lumen-VR-Player-Setup-1.9.0.exe
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$exe = "$env:LOCALAPPDATA\Programs\lumen-vr-player\lumen-vr-player.exe"
$script:failed = 0
Add-Type @"
using System; using System.Runtime.InteropServices;
public class W { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); }
"@
function Check($name, $ok) { if ($ok) { Write-Host "ok    $name" } else { Write-Host "::error::FAILED $name"; $script:failed++ } }
function Procs { @(Get-Process lumen-vr-player -ErrorAction SilentlyContinue) }
function Win { Procs | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
function Log { $f = Get-ChildItem $env:APPDATA -Filter lumen.log -Recurse -Depth 3 -ErrorAction SilentlyContinue | Select-Object -First 1; if ($f) { Get-Content $f.FullName } }
function ReadyCount { @(Log | Where-Object { $_ -match ' ready ' }).Count }
function WaitFor([scriptblock]$what, $seconds) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $what) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }
function Setup($file) { $p = Start-Process $file -ArgumentList '/S', '/currentuser' -Wait -PassThru; return $p.ExitCode }

Write-Host '--- fresh install'
Check 'installer finishes' ((Setup $Installer) -eq 0)
Start-Process $exe
Check 'page becomes ready' (WaitFor { (ReadyCount) -ge 1 } 45)
$w = Win; Check 'window is visible' ($w -and [W]::IsWindowVisible($w.MainWindowHandle))

Write-Host '--- open again while minimised'
$h = $w.MainWindowHandle
[void][W]::ShowWindow($h, 6); Start-Sleep 2
Check 'window minimised' ([W]::IsIconic($h))
Start-Process $exe
Check 'opening again brings it back' (WaitFor { -not [W]::IsIconic($h) } 10)

Write-Host '--- close'
[void](Win).CloseMainWindow()
Check 'nothing keeps running after closing' (WaitFor { (Procs).Count -eq 0 } 12)
Start-Process $exe
Check 'opens right after closing' (WaitFor { (ReadyCount) -ge 2 } 45)

Write-Host '--- update over the previous release'
Procs | Stop-Process -Force; Start-Sleep 2
$rel = Invoke-RestMethod 'https://api.github.com/repos/unknownleaves/lumen-vr-player/releases/latest' -Headers @{ 'User-Agent' = 'lumen-check'; Authorization = "Bearer $env:GH_TOKEN" }
$old = $rel.assets | Where-Object name -like '*Setup*.exe' | Select-Object -First 1
$oldFile = "$env:TEMP\lumen-previous.exe"
Invoke-WebRequest $old.browser_download_url -OutFile $oldFile
Check "previous release $($rel.tag_name) installs" ((Setup $oldFile) -eq 0)
Check 'update installs over it' ((Setup $Installer) -eq 0)
$n = ReadyCount
Start-Process $exe
Check 'opens after the update' (WaitFor { (ReadyCount) -gt $n } 45)
Write-Host "installed version: $((Get-Item $exe).VersionInfo.ProductVersion)"
Procs | Stop-Process -Force
Write-Host '--- log'; Log | Select-Object -Last 15
exit $script:failed
