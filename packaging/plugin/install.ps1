# Windows PowerShell 5.1. Not yet tested on Windows.
param([ValidateSet('auto','claude','codex')][string]$Target='auto',[string]$Marketplace='',[string]$Plugin='',[switch]$NoLaunch,[switch]$VerboseOutput)
$ErrorActionPreference = 'Stop'

$WORDS = @{}
foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'words.conf')) {
  $i = $line.IndexOf('=')
  if ($i -gt 0) { $WORDS[$line.Substring(0, $i)] = $line.Substring($i + 1) }
}
$WORDS.CodexMcpFail = 'Could not register the Counterphase MCP server for Codex.'
$WORDS.CodexMcpDisabled = "A Codex MCP server named 'counterphase' already exists but is disabled. Nothing was changed. Enable or remove it, then run this again."

if (-not $Marketplace) {
  foreach ($d in @($PSScriptRoot,(Split-Path -Parent $PSScriptRoot),(Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))) {
    if ($d -and ((Test-Path -LiteralPath (Join-Path $d '.claude-plugin\marketplace.json')) -or (Test-Path -LiteralPath (Join-Path $d '.agents\plugins\marketplace.json')))) { $Marketplace = $d; break }
  }
}
if (-not $Marketplace) { [Console]::Error.WriteLine($WORDS.NoMarketWin); exit 1 }

$marketName = 'counterphase-trial'
foreach ($rel in @('.agents\plugins\marketplace.json','.claude-plugin\marketplace.json')) {
  $p = Join-Path $Marketplace $rel
  if (Test-Path -LiteralPath $p) {
    $m = Get-Content -LiteralPath $p -Raw | ConvertFrom-Json
    $marketName = $m.name
    if (-not $Plugin -and $m.plugins.Count) { $Plugin = $m.plugins[0].name }
    if (-not $marketName -or -not $Plugin) { [Console]::Error.WriteLine($WORDS.NoMarketWin); exit 1 }
    break
  }
}
if (-not $Plugin) { $Plugin = 'counterphase' }

function Invoke-Q([string]$c,[string[]]$a) {
  $ErrorActionPreference = 'Continue'
  if ($VerboseOutput) { & $c @a | Out-Host; return ($LASTEXITCODE -eq 0) }
  $o = & $c @a 2>&1
  if ($LASTEXITCODE -ne 0) { if ($o) { [Console]::Error.WriteLine(($o | Out-String).TrimEnd()) }; return $false }
  return $true
}

if ($Target -eq 'auto') {
  if (Get-Command claude -ErrorAction SilentlyContinue) { $Target = 'claude' }
  elseif (Get-Command codex -ErrorAction SilentlyContinue) { $Target = 'codex' }
  else { [Console]::Error.WriteLine($WORDS.NoCli); exit 1 }
}
$tty = (-not [Console]::IsInputRedirected) -and (-not [Console]::IsOutputRedirected)

if ($Target -eq 'claude') {
  if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { [Console]::Error.WriteLine($WORDS.MissingClaude); exit 1 }
  if (-not (Invoke-Q 'claude' @('plugin','install',$Plugin,'--marketplace',$Marketplace,'--json'))) { [Console]::Error.WriteLine($WORDS.ClaudeFail); exit 1 }
  Write-Output $WORDS.ClaudeOk
  if (-not $NoLaunch -and $tty) { Write-Output $WORDS.ClaudeStart; & claude $WORDS.SetupPrompt; exit $LASTEXITCODE }
  Write-Output $WORDS.ClaudeNext; exit 0
}

if (-not (Get-Command codex -ErrorAction SilentlyContinue)) { [Console]::Error.WriteLine($WORDS.MissingCodex); exit 1 }
if (-not (Invoke-Q 'codex' @('plugin','marketplace','add',$Marketplace))) { [Console]::Error.WriteLine($WORDS.CodexFail); exit 1 }
if (-not (Invoke-Q 'codex' @('plugin','add',"$Plugin@$marketName"))) { [Console]::Error.WriteLine($WORDS.CodexFail); exit 1 }

$mcpArgs = $null
$mcpPsMarket = Join-Path $Marketplace 'plugin\counterphase.ps1'
$mcpPsPkg = Join-Path $Marketplace 'packaging\plugin\counterphase.ps1'
$mcpPsHere = Join-Path $PSScriptRoot 'counterphase.ps1'
$mcpShMarket = Join-Path $Marketplace 'plugin\counterphase.sh'
$mcpShHere = Join-Path $PSScriptRoot 'counterphase.sh'
$mcpMjs = Join-Path $Marketplace 'web\counterphase.mjs'
if (Test-Path -LiteralPath $mcpPsMarket) { $mcpArgs = @('powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',$mcpPsMarket,'mcp') }
elseif (Test-Path -LiteralPath $mcpPsPkg) { $mcpArgs = @('powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',$mcpPsPkg,'mcp') }
elseif (Test-Path -LiteralPath $mcpPsHere) { $mcpArgs = @('powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',$mcpPsHere,'mcp') }
elseif (Test-Path -LiteralPath $mcpShMarket) { $mcpArgs = @('sh',$mcpShMarket,'mcp') }
elseif (Test-Path -LiteralPath $mcpShHere) { $mcpArgs = @('sh',$mcpShHere,'mcp') }
elseif (Test-Path -LiteralPath $mcpMjs) { $mcpArgs = @('node',$mcpMjs,'mcp') }

# PowerShell 5.1 wraps native stderr in ErrorRecords. Compare the message alone.
$ErrorActionPreference = 'Continue'
$mcpOut = & codex mcp get counterphase --json 2>&1
$mcpExit = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$mcpText = ($mcpOut -join "`n").TrimEnd()

if ($mcpExit -eq 1 -and $mcpText -ceq $WORDS.CodexMcpNotfound) {
  if (-not $mcpArgs) { [Console]::Error.WriteLine($WORDS.CodexMcpLauncher); exit 1 }
  if (-not (Invoke-Q 'codex' (@('mcp','add','counterphase','--') + $mcpArgs))) {
    [Console]::Error.WriteLine($WORDS.CodexMcpFail); exit 1
  }
} elseif ($mcpExit -eq 0) {
  $mcpObj = $null
  try { $mcpObj = $mcpText | ConvertFrom-Json } catch {}
  if (-not $mcpObj) { [Console]::Error.WriteLine($WORDS.CodexMcpConflict); exit 1 }
  if ($mcpObj.enabled -eq $false) { [Console]::Error.WriteLine($WORDS.CodexMcpDisabled); exit 1 }
  $t = $mcpObj.transport
  $ok = ($mcpObj.name -eq 'counterphase') -and ($mcpObj.enabled -is [bool] -and $mcpObj.enabled) -and
        ($t.type -eq 'stdio') -and ($t.command -eq $mcpArgs[0]) -and ($t.args.Count -eq ($mcpArgs.Length - 1))
  if ($ok) { for ($i = 0; $i -lt $t.args.Count; $i++) { if ($t.args[$i] -ne $mcpArgs[$i + 1]) { $ok = $false; break } } }
  if (-not $ok) { [Console]::Error.WriteLine($WORDS.CodexMcpConflict); exit 1 }
} else {
  [Console]::Error.WriteLine($WORDS.CodexMcpLookup); exit 1
}
Write-Output $WORDS.CodexOk
if (-not $NoLaunch -and $tty) { Write-Output $WORDS.CodexStart; & codex $WORDS.SetupPrompt; exit $LASTEXITCODE }
Write-Output $WORDS.CodexNext
