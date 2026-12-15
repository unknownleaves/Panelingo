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
Write-Host "Downloading Panelingo (about 100 MB, this can take a minute or two)..." -ForegroundColor Cyan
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

# Opera lists the folder of every loaded extension in its settings files.
function Test-Loaded {
  foreach ($d in @(Get-ChildItem (Join-Path $env:APPDATA 'Opera Software') -Directory -ErrorAction SilentlyContinue)) {
    foreach ($p in @('Secure Preferences', 'Preferences', 'Default\Secure Preferences', 'Default\Preferences')) {
      $f = Join-Path $d.FullName $p
      if ((Test-Path $f) -and ((Get-Content $f -Raw -ErrorAction SilentlyContinue) -match 'Local\\\\Panelingo"')) { return $true }
    }
  }
  return $false
}
if (Test-Loaded) {
  Write-Host "Panelingo was already in Opera, so it's updated. It reloads itself within a minute." -ForegroundColor Green
  return
}

# ---------- 2. Open Opera's Extensions page ----------
# A running Opera comes first, in case both Opera and Opera GX are installed.
$opera = @(
  @(Get-Process opera -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } | Where-Object { $_ } | Select-Object -First 1)
  "$env:LOCALAPPDATA\Programs\Opera\opera.exe"
  "$env:LOCALAPPDATA\Programs\Opera GX\opera.exe"
  "$env:ProgramFiles\Opera\opera.exe"
  "${env:ProgramFiles(x86)}\Opera\opera.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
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
if (-not ('PlScreen' -as [type])) {
  Add-Type -TypeDefinition @"
using System; using System.Text; using System.Threading; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PlScreen {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  public static void RealPixels() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { } }
  public static RECT Rect(IntPtr h) { RECT r; GetWindowRect(h, out r); return r; }
  // Full-size visible browser windows of the given processes, front to back.
  public static IntPtr[] Windows(int[] pids) {
    List<IntPtr> found = new List<IntPtr>(); List<int> want = new List<int>(pids);
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      uint pid; GetWindowThreadProcessId(h, out pid);
      StringBuilder c = new StringBuilder(128); GetClassName(h, c, 128);
      if (want.Contains((int)pid) && IsWindowVisible(h) && c.ToString().StartsWith("Chrome_WidgetWin")) found.Add(h);
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
  // The request assistive tools send, which makes the browser describe its pages to other programs.
  public static void Wake(IntPtr top) {
    List<IntPtr> all = new List<IntPtr>(); all.Add(top);
    EnumChildWindows(top, delegate(IntPtr h, IntPtr p) { all.Add(h); return true; }, IntPtr.Zero);
    foreach (IntPtr h in all) { IntPtr r; SendMessageTimeout(h, 0x3D, IntPtr.Zero, new IntPtr(1), 2, 500, out r); SendMessageTimeout(h, 0x3D, IntPtr.Zero, new IntPtr(-4), 2, 500, out r); }
  }
  public static bool Front(IntPtr h) {
    for (int i = 0; i < 4; i++) {
      if (GetForegroundWindow() == h) return true;
      keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); // a tap of Alt lets this script change the front window
      if (i == 2) { ShowWindow(h, 6); Thread.Sleep(300); }
      ShowWindow(h, i == 2 ? 9 : 5); SetForegroundWindow(h); Thread.Sleep(350);
    }
    return GetForegroundWindow() == h;
  }
  public static void Maximize(IntPtr h) { ShowWindow(h, 3); }
  public static void Click(int x, int y) {
    SetCursorPos(x, y); Thread.Sleep(120);
    mouse_event(2, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(60); mouse_event(4, 0, 0, 0, UIntPtr.Zero);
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

# ---------- Reading the screen (used when Opera doesn't describe its page to Windows) ----------
function Wait-WinRT($op, [type]$type) {
  $m = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $task = $m.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(20000) | Out-Null
  return $task.Result
}
function Get-ScreenWords($hwnd) {
  Add-Type -AssemblyName System.Drawing, System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  $r = [PlScreen]::Rect($hwnd); $w = $r.R - $r.L; $h = $r.B - $r.T
  if ($w -lt 400 -or $h -lt 300) { return @() }
  $k = [Math]::Min(2.0, 9000 / [Math]::Max($w, $h))   # enlarged, because small lettering reads better
  $shot = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($shot); $g.CopyFromScreen($r.L, $r.T, 0, 0, $shot.Size); $g.Dispose()
  $big = New-Object System.Drawing.Bitmap $shot, ([int]($w * $k)), ([int]($h * $k))
  $png = Join-Path $env:TEMP ('panelingo-' + [guid]::NewGuid() + '.png')
  $big.Save($png, [System.Drawing.Imaging.ImageFormat]::Png); $big.Dispose(); $shot.Dispose()
  $stream = $null
  try {
    $file = Wait-WinRT ([Windows.Storage.StorageFile]::GetFileFromPathAsync($png)) ([Windows.Storage.StorageFile])
    $stream = Wait-WinRT ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $dec = Wait-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Wait-WinRT ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (-not $engine) { throw 'Windows text recognition is not installed.' }
    $res = Wait-WinRT ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    foreach ($line in $res.Lines) { foreach ($word in $line.Words) {
      $b = $word.BoundingRect
      [pscustomobject]@{ Text = $word.Text; X = $r.L + $b.X / $k; Y = $r.T + $b.Y / $k; W = $b.Width / $k; H = $b.Height / $k }
    } }
  } finally {
    if ($stream) { try { ([System.IDisposable]$stream).Dispose() } catch { } }
    Remove-Item $png -Force -ErrorAction SilentlyContinue
  }
}
# Two words next to each other on one row, e.g. "Load" + "unpacked".
function Find-Words($words, [string]$first, [string]$second) {
  foreach ($a in @($words | Where-Object { $_.Text -match "^$first" })) {
    $b = $words | Where-Object { $_.Text -match "^$second" -and [Math]::Abs($_.Y - $a.Y) -lt $a.H -and $_.X -gt $a.X -and ($_.X - $a.X - $a.W) -lt 3 * $a.H } | Select-Object -First 1
    if ($b) { return [pscustomobject]@{ X = $a.X; Y = [Math]::Min($a.Y, $b.Y); W = $b.X + $b.W - $a.X; H = [Math]::Max($a.H, $b.H) } }
  }
  return $null
}
function Get-BrowserHwnds { [PlScreen]::Windows([int[]]@(Get-Process opera -ErrorAction SilentlyContinue | ForEach-Object Id)) }

# Returns $true once 'Load unpacked' has been pressed.
function Invoke-LoadByName {
  foreach ($h in @(Get-BrowserHwnds)) { [PlScreen]::Wake($h) }
  $script:toggled = $false
  $hit = Wait-Until {
    foreach ($w in @(Get-OperaWindows)) {
      $b = Find-Named $w @('Load unpacked') $BTN
      if ($b) { return $b }
      if (-not $script:toggled) {
        $dev = Find-Named $w @('Developer mode')
        if ($dev) {
          try {
            $tp = $dev.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
            if ($tp.Current.ToggleState -ne 'On') { [OsUia]::Toggle($dev) }
            $script:toggled = $true
          } catch { }
        }
      }
    }
  } 8
  if (-not $hit) { return $false }
  [OsUia]::Invoke($hit)
  return $true
}
function Invoke-LoadByScreen {
  $flipped = $false
  for ($try = 0; $try -lt 3; $try++) {
    foreach ($h in @(Get-BrowserHwnds)) {
      $r = [PlScreen]::Rect($h)
      if (($r.R - $r.L) -lt 400 -or ($r.B - $r.T) -lt 300) { continue }
      if (-not [PlScreen]::Front($h)) { continue }
      [PlScreen]::Maximize($h); Start-Sleep -Milliseconds 900
      $words = @(Get-ScreenWords $h)
      $script:lastWords = $words
      $load = Find-Words $words 'Load' 'unpack'
      if (-not $load -and -not $flipped) {
        $dev = Find-Words $words 'Developer' 'mode'
        if ($dev) {
          Write-Host "Turning on Developer mode..." -ForegroundColor Cyan
          [PlScreen]::Click([int]($dev.X + $dev.W * 1.3), [int]($dev.Y + $dev.H / 2))   # the switch sits just right of its label
          $flipped = $true
          Start-Sleep -Milliseconds 1200
          $words = @(Get-ScreenWords $h); $script:lastWords = $words
          $load = Find-Words $words 'Load' 'unpack'
        }
      }
      if ($load) { [PlScreen]::Click([int]($load.X + $load.W / 2), [int]($load.Y + $load.H / 2)); return $true }
    }
    Start-Sleep -Seconds 1
  }
  return $false
}

# The folder picker is a standard Windows dialog (class #32770) owned by Opera.
function Find-FolderDialog {
  $c = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, '#32770')
  $d = @(Get-OperaWindows | Where-Object { $_.Current.ClassName -eq '#32770' })
  if (-not $d) { $d = @(Get-OperaWindows | ForEach-Object { $_.FindFirst($TS::Children, $c) } | Where-Object { $_ }) }
  $d | Select-Object -First 1
}

# ---------- 3. Developer mode + Load unpacked ----------
[PlScreen]::RealPixels()
Write-Host "Opening Opera's Extensions page..." -ForegroundColor Cyan
Start-Process $opera 'opera://extensions'
Start-Sleep -Seconds 3
$manual = "To finish by hand: on Opera's Extensions page click 'Load unpacked', press Ctrl+V, then click 'Select Folder'."
Write-Host "Looking for 'Load unpacked'..." -ForegroundColor Cyan
$pressed = Invoke-LoadByName
$byScreen = -not $pressed
if (-not $pressed) {
  Write-Host "Opera isn't listing its buttons, so reading the screen instead. Please don't touch the mouse..." -ForegroundColor Cyan
  try { $pressed = Invoke-LoadByScreen } catch { Write-Host ("Screen reading failed: " + $_.Exception.Message) -ForegroundColor DarkGray }
}
if (-not $pressed) {
  if ($script:lastWords) { Write-Host ("Words seen: " + (($script:lastWords | Select-Object -First 60 | ForEach-Object { $_.Text }) -join ' ')) -ForegroundColor DarkGray }
  Set-Clipboard -Value $dest
  throw "Couldn't press 'Load unpacked'. Copy this output to Claude. $manual"
}
Write-Host "Loading the extension..." -ForegroundColor Cyan

$dlg = Wait-Until { Find-FolderDialog } 8
if (-not $dlg -and -not $byScreen) {
  Write-Host "That press didn't register, so clicking it on screen instead..." -ForegroundColor Cyan
  try { if (Invoke-LoadByScreen) { $dlg = Wait-Until { Find-FolderDialog } 12 } } catch { Write-Host ("Screen reading failed: " + $_.Exception.Message) -ForegroundColor DarkGray }
}
if (-not $dlg) { throw "The folder window didn't open. Copy this output to Claude. $manual" }
Start-Sleep -Milliseconds 600

$idCond = { param($id) New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, $id) }
$box = Wait-Until {
  $dlg.FindAll($TS::Descendants, (& $idCond '1152')) | Where-Object {
    try { $_.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) | Out-Null; $true } catch { $false } } | Select-Object -First 1
} 8
if (-not $box) { throw "Couldn't find the folder box in the dialog. $manual" }
$box.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($dest)
Start-Sleep -Milliseconds 300
$ok = $dlg.FindFirst($TS::Descendants, (& $idCond '1'))
if ($ok) { [OsUia]::Invoke($ok) } else { $box.SetFocus(); [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }

# ---------- 4. Confirm ----------
Write-Host "Confirming..." -ForegroundColor Cyan
$card = Wait-Until { Test-Loaded } 30

Write-Host ""
if ($card) {
  Write-Host "Panelingo is installed." -ForegroundColor Green
  Write-Host "Open a comic page and press Alt+T (or click the Panelingo icon and flip the switch)."
} else { Write-Host "Opera didn't confirm the install - if an error shows on the Extensions page, copy it to Claude." -ForegroundColor Yellow }
