# Checks the parts of install.ps1 that don't need Windows: syntax, the helper class, and word finding.
$ErrorActionPreference = 'Stop'
$src = Get-Content "$PSScriptRoot/../install.ps1" -Raw
$err = $null; $ast = [System.Management.Automation.Language.Parser]::ParseInput($src, [ref]$null, [ref]$err)
if ($err) { $err | ForEach-Object { "$($_.Extent.StartLineNumber): $($_.Message)" }; throw 'syntax errors' }
'syntax ok'
$code = [regex]::Match($src, "(?s)'PlScreen' -as.*?@`"\r?\n(.*?)\r?\n`"@").Groups[1].Value
Add-Type -TypeDefinition $code; [PlScreen].GetMethods().Name -contains 'Click'
$ast.FindAll({ $args[0] -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $args[0].Name -in 'Find-Words', 'Wait-Until', 'Test-Loaded' }, $true) | ForEach-Object { . ([scriptblock]::Create($_.Extent.Text)) }
function W($t, $x, $y, $w) { [pscustomobject]@{ Text = $t; X = $x; Y = $y; W = $w; H = 12 } }
# Positions from a real Opera GX Extensions page
$words = (W 'DEVELOPER' 1784 323 66), (W 'MODE' 1854 323 30), (W 'Load' 1262 372 28), (W 'unpacked' 1293 372 56), (W 'Pack' 1452 372 28), (W 'extension' 1483 372 55)
$l = Find-Words $words 'Load' 'unpack'; $d = Find-Words $words 'Developer' 'mode'
if ($l.X -ne 1262 -or $l.W -ne 87) { throw 'Load unpacked misplaced' }
$sw = $d.X + $d.W * 1.3; if ($sw -lt 1897 -or $sw -gt 1931) { throw "switch missed: $sw" }
if (Find-Words $words 'Load' 'extension') { throw 'false match' }
$env:APPDATA = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()); $dir = New-Item -ItemType Directory -Force (Join-Path $env:APPDATA 'Opera Software/Opera GX Stable')
if (Test-Loaded) { throw 'should not be loaded' }
Set-Content (Join-Path $dir 'Secure Preferences') '{"path":"C:\\Users\\x\\AppData\\Local\\Panelingo"}'
if (-not (Test-Loaded)) { throw 'should be loaded' }
'all ok'
