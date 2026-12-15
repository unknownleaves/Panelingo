# Panelingo installer / updater for Opera on Windows.
# Downloads the latest version into %LOCALAPPDATA%\Panelingo, then drives Opera's
# Extensions page (Developer mode + Load unpacked) so nothing has to be clicked by hand.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes big downloads crawl on Windows PowerShell
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# ---------- 1. Download and unpack ----------
$dest = Join-Path $env:LOCALAPPDATA 'Panelingo'
$tmp  = Join-Path $env:TEMP ("panelingo-" + [guid]::NewGuid())
$zip  = "$tmp.zip"
Write-Host "Downloading Panelingo (about 55 MB, this can take a minute)..." -ForegroundColor Cyan
Invoke-WebRequest -UseBasicParsing 'https://github.com/unknownleaves/Panelingo/archive/refs/heads/main.zip' -OutFile $zip
Write-Host "Unpacking..." -ForegroundColor Cyan
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$app = Join-Path (Get-ChildItem $tmp -Directory | Select-Object -First 1).FullName 'src'
foreach ($f in @('manifest.json', 'content.js', 'models\det.onnx', 'models\rec-main.onnx', 'models\rec-ko.onnx', 'ort\ort-wasm-simd-threaded.wasm')) {
  if (-not (Test-Path (Join-Path $app $f))) { throw "Missing $f - the download was incomplete. Run the line again." }
}
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Path (Join-Path $app '*') -Destination $dest -Recurse -Force
Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Installed to $dest" -ForegroundColor Green
Set-Clipboard -Value $dest

$already = $false
Get-ChildItem (Join-Path $env:APPDATA 'Opera Software') -Directory -ErrorAction SilentlyContinue | ForEach-Object {
  foreach ($p in @('Secure Preferences', 'Preferences', 'Default\Secure Preferences', 'Default\Preferences')) {
    $f = Join-Path $_.FullName $p
    if ((Test-Path $f) -and ((Get-Content $f -Raw -ErrorAction SilentlyContinue) -match 'Local\\\\Panelingo')) { $already = $true }
  }
}
if ($already) {
  Write-Host "Panelingo was already in Opera, so it's updated. It reloads itself within a minute." -ForegroundColor Green
  return
}

# ---------- 2. Open Opera's Extensions page ----------
$opera = @(
  "$env:LOCALAPPDATA\Programs\Opera\opera.exe",
  "$env:LOCALAPPDATA\Programs\Opera GX\opera.exe",
  "$env:ProgramFiles\Opera\opera.exe",
  "${env:ProgramFiles(x86)}\Opera\opera.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $opera) { throw "Opera not found. Install Opera, then run this again." }

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
if (-not ('OsUia' -as [type])) {
  Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes -TypeDefinition @"
using System; using System.Threading; using System.Runtime.InteropServices; using System.Windows.Automation;
public static class OsUia {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  // Invoke on a background thread so a modal dialog opened by the click can't freeze the script.
  public static void Invoke(AutomationElement e) {
    ThreadPool.QueueUserWorkItem(_ => { try { ((InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern)).Invoke(); } catch {} });
  }
  public static void Toggle(AutomationElement e) {
    ThreadPool.QueueUserWorkItem(_ => { try { ((TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern)).Toggle(); } catch {} });
  }
}
"@
}
$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$True_ = [System.Windows.Automation.Condition]::TrueCondition

function Wait-Until([scriptblock]$test, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { $r = & $test; if ($r) { return $r }; Start-Sleep -Milliseconds 400 }
  return $null
}
function Get-OperaWindows {
  $ids = @(Get-Process opera -ErrorAction SilentlyContinue | ForEach-Object Id)
  $AE::RootElement.FindAll($TS::Children, $True_) | Where-Object { $ids -contains $_.Current.ProcessId }
}
# Fast search: Windows does the matching natively (exact names, a few spellings).
function Find-Named($root, [string[]]$names, $controlType = $null) {
  if (-not $root) { return $null }
  $variants = @()
  foreach ($n in $names) { $variants += $n; $variants += $n.ToUpper(); $variants += (Get-Culture).TextInfo.ToTitleCase($n) }
  [System.Windows.Automation.Condition[]]$conds = @($variants | Select-Object -Unique | ForEach-Object { [System.Windows.Automation.PropertyCondition]::new($AE::NameProperty, [string]$_) })
  $cond = if ($conds.Count -gt 1) { [System.Windows.Automation.OrCondition]::new($conds) } else { $conds[0] }
  if ($controlType) { $cond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@($cond, [System.Windows.Automation.PropertyCondition]::new($AE::ControlTypeProperty, $controlType))) }
  try { return $root.FindFirst($TS::Descendants, $cond) } catch { return $null }
}
function Show-Buttons($root) {
  try {
    $c = New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
    $names = $root.FindAll($TS::Descendants, $c) | ForEach-Object { $_.Current.Name } | Where-Object { $_ } | Select-Object -Unique -First 40
    Write-Host ("Buttons Opera showed: " + ($names -join ' | ')) -ForegroundColor DarkGray
  } catch {}
}
$BTN = [System.Windows.Automation.ControlType]::Button
# Opera GX doesn't put the tab title in the window title, so find the window by what's on the page.
function Find-ExtWindow {
  foreach ($w in @(Get-OperaWindows)) {
    if ($w.Current.Name -match 'Extensions') { return $w }
    if (Find-Named $w @('Load unpacked', 'Developer mode', 'My extensions', 'Extensions')) { return $w }
  }
  return $null
}

Write-Host "Opening Opera's Extensions page..." -ForegroundColor Cyan
Start-Process $opera 'opera://extensions'
Start-Sleep -Seconds 2
$win = Wait-Until { Find-ExtWindow } 20
if ($win) { Write-Host "Found the Extensions page." -ForegroundColor Cyan }
if (-not $win) {
  # Fallback: focus any Opera window and use its Extensions shortcut.
  $any = Wait-Until { Get-OperaWindows | Where-Object { $_.Current.Name } | Select-Object -First 1 } 10
  if ($any) {
    [OsUia]::SetForegroundWindow([IntPtr]$any.Current.NativeWindowHandle) | Out-Null
    Start-Sleep -Milliseconds 500
    [System.Windows.Forms.SendKeys]::SendWait('^+e')
    $win = Wait-Until { Find-ExtWindow } 10
  }
}
if (-not $win) {
  foreach ($w in @(Get-OperaWindows)) { Write-Host ("Opera window: '" + $w.Current.Name + "' class " + $w.Current.ClassName) -ForegroundColor DarkGray }
  throw "Couldn't find Opera's Extensions page. Copy this output to Claude. (Manual fallback: on the Extensions page click 'Load unpacked', press Ctrl+V, then 'Select Folder'.)"
}
$hwnd = [IntPtr]$win.Current.NativeWindowHandle
[OsUia]::ShowWindow($hwnd, 9) | Out-Null
[OsUia]::SetForegroundWindow($hwnd) | Out-Null

# ---------- 3. Developer mode + Load unpacked ----------
Write-Host "Looking for 'Load unpacked'..." -ForegroundColor Cyan
$load = Wait-Until { Find-Named $win @('Load unpacked') $BTN } 6
if (-not $load) {
  Write-Host "Turning on Developer mode..." -ForegroundColor Cyan
  $dev = Wait-Until { Find-Named $win @('Developer mode') } 10
  if ($dev) {
    try {
      $state = $dev.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState
      if ($state -ne 'On') { [OsUia]::Toggle($dev) }
    } catch { [OsUia]::Invoke($dev) }
  }
  $load = Wait-Until { Find-Named $win @('Load unpacked') $BTN } 10
}
if (-not $load) {
  Show-Buttons $win
  throw "Couldn't find the 'Load unpacked' button. Copy this output to Claude. (Manual fallback: click 'Load unpacked', press Ctrl+V, then 'Select Folder'.)"
}

Write-Host "Loading the extension..." -ForegroundColor Cyan
[OsUia]::Invoke($load)

# The folder picker is a standard Windows dialog (class #32770) owned by Opera.
$dlg = Wait-Until {
  $c = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, '#32770')
  $d = @(Get-OperaWindows | Where-Object { $_.Current.ClassName -eq '#32770' })
  if (-not $d) { $d = @(Get-OperaWindows | ForEach-Object { $_.FindFirst($TS::Children, $c) } | Where-Object { $_ }) }
  $d | Select-Object -First 1
} 15
if (-not $dlg) { throw "The folder window didn't open." }
Start-Sleep -Milliseconds 600

$idCond = { param($id) New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, $id) }
$box = Wait-Until {
  $dlg.FindAll($TS::Descendants, (& $idCond '1152')) | Where-Object {
    try { $_.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) | Out-Null; $true } catch { $false } } | Select-Object -First 1
} 8
if (-not $box) { throw "Couldn't find the folder box in the dialog." }
$box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($dest)
Start-Sleep -Milliseconds 300
$ok = $dlg.FindFirst($TS::Descendants, (& $idCond '1'))
if ($ok) { [OsUia]::Invoke($ok) } else { $box.SetFocus(); [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }

# ---------- 4. Confirm ----------
Write-Host "Confirming..." -ForegroundColor Cyan
$card = Wait-Until { Find-Named $win @('Panelingo') } 15

Write-Host ""
if ($card) {
  Write-Host "Panelingo is installed." -ForegroundColor Green
  Write-Host "Open a comic page and press Alt+T (or click the Panelingo icon and flip the switch)."
} else { Write-Host "Opera didn't confirm the install - if an error shows on the Extensions page, copy it to Claude." -ForegroundColor Yellow }
