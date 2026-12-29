# Windows entry point (the PowerShell every Windows has); does the same as counterphase.sh.
#   powershell -NoProfile -ExecutionPolicy Bypass -File counterphase.ps1 plan [--verbose]
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Shared messages come from words.conf, the same file counterphase.sh reads.
$WORDS = @{}
foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'words.conf')) {
  $i = $line.IndexOf('=')
  if ($i -gt 0) { $WORDS[$line.Substring(0, $i)] = $line.Substring($i + 1) }
}

function Format-Wrapped([string]$text, [int]$width = 72) {
  $outLines = New-Object System.Collections.Generic.List[string]
  foreach ($line in ($text -split "`r?`n")) {
    if ($line.Length -le $width -or $line -match '^\s*(?:/|[A-Za-z]:\\|"|https?://|sh |ssh |powershell )') {
      $outLines.Add($line)
      continue
    }
    $indent = ''
    if ($line -match '^( +)') { $indent = $Matches[1] }
    $words = $line.Substring($indent.Length) -split ' '
    $cur = $indent
    foreach ($w in $words) {
      if ($cur -eq $indent) { $cur = $indent + $w }
      elseif ($cur.Length + 1 + $w.Length -le $width) { $cur = "$cur $w" }
      else { $outLines.Add($cur); $cur = $indent + $w }
    }
    if ($cur -ne $indent -or $words.Count -eq 0) { $outLines.Add($cur) }
  }
  return ($outLines -join "`n")
}
function Write-Wrapped([string]$text) { Write-Output (Format-Wrapped $text) }
function Write-ErrWrapped([string]$text) { [Console]::Error.WriteLine((Format-Wrapped $text)) }

$conf = @{}
foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'release.conf')) {
  if ($line -match '^([A-Za-z0-9_]+)=(.*)$') { $conf[$Matches[1]] = $Matches[2].Trim() }
}
$installer = Join-Path $PSScriptRoot 'installer.mjs'
$selfPath = Join-Path $PSScriptRoot 'counterphase.ps1'
$root = if ($env:COUNTERPHASE_INSTALL_DIR) { $env:COUNTERPHASE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Counterphase Program' }
$callArgs = @($args)
if ($callArgs.Count -gt 0 -and $callArgs[0] -eq 'setup-plan') { $callArgs[0] = 'plan' }
$command = if ($callArgs.Count) { [string]$callArgs[0] } else { '' }

if (@('setup-check', 'plan', 'install', 'update', 'status', 'uninstall', 'rollback') -notcontains $command) {
  $launcher = Join-Path $root 'bin\counterphase.cmd'
  if (Test-Path -LiteralPath $launcher) { & $launcher @callArgs; exit $LASTEXITCODE }
  if (@('agent-event', 'session-stop', 'session-start') -contains $command) { exit 0 }
  if (@('help', '--help', '-h') -contains $command) {
    Write-Output "Counterphase is not installed yet.`nUsage: powershell -NoProfile -ExecutionPolicy Bypass -File `"$selfPath`" <command>"
    Write-Output '  plan       Show what would be downloaded and where it goes. Changes nothing'
    Write-Output '  install    Download, check and install Counterphase for your user'
    Write-Output '  status     Show what is installed'
    Write-Output '  uninstall  Remove Counterphase and keep your data. With --delete-data,'
    Write-Output '             remove your data too'
    Write-Output 'Options: --yes (you have agreed), --verbose (show full details)'
    exit 0
  }
  [Console]::Error.WriteLine("Counterphase is not installed yet.`nSee what would be installed with:`n  powershell -NoProfile -ExecutionPolicy Bypass -File `"$selfPath`" plan")
  exit 1
}

function Normalize-WinPath([string]$p) {
  $full = [IO.Path]::GetFullPath($p)
  $driveRoot = [IO.Path]::GetPathRoot($full)
  if ($full.Length -gt $driveRoot.Length) { $full = $full.TrimEnd('\', '/') }
  return $full
}

function Test-IsSameOrParent([string]$candidate, [string]$target) {
  if (-not $candidate -or -not $target) { return $false }
  $c = Normalize-WinPath $candidate
  $t = Normalize-WinPath $target
  if ($c -ieq $t) { return $true }
  $prefix = if ($c.EndsWith('\')) { $c } else { "$c\" }
  return $t.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
}

function Resolve-DataDir {
  if ($env:COUNTERPHASE_DATA_DIR) { return [IO.Path]::GetFullPath($env:COUNTERPHASE_DATA_DIR) }
  $dataBase = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
  return [IO.Path]::GetFullPath((Join-Path $dataBase 'Counterphase Server'))
}

function Test-SafeDataDir([string]$dir, [string]$programRoot) {
  if (-not $dir) { return $false }
  $dirItem = Get-Item -LiteralPath $dir -Force -ErrorAction SilentlyContinue
  if (-not $dirItem -or -not $dirItem.PSIsContainer -or ($dirItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $markerItem = Get-Item -LiteralPath (Join-Path $dir 'counterphase.db') -Force -ErrorAction SilentlyContinue
  if (-not $markerItem -or $markerItem.PSIsContainer -or ($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $full = Normalize-WinPath $dirItem.FullName
  if ($full -ieq [IO.Path]::GetPathRoot($full)) { return $false }
  foreach ($protected in @($HOME, $env:USERPROFILE, $env:LOCALAPPDATA, $programRoot)) {
    if ($protected -and (Test-IsSameOrParent $full $protected)) { return $false }
  }
  return $true
}

function Test-SafeProgramRoot([string]$programRoot) {
  if (-not $programRoot) { return $false }
  $item = Get-Item -LiteralPath $programRoot -Force -ErrorAction SilentlyContinue
  if (-not $item -or -not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $full = Normalize-WinPath $item.FullName
  if ($full -ieq [IO.Path]::GetPathRoot($full)) { return $false }
  foreach ($protected in @($HOME, $env:USERPROFILE, $env:LOCALAPPDATA)) {
    if ($protected -and (Test-IsSameOrParent $full $protected)) { return $false }
  }
  return $true
}

function Complete-UninstallCleanup([string]$programRoot) {
  if (-not (Test-Path -LiteralPath $programRoot)) { return $true }
  if ((Test-Path -LiteralPath (Join-Path $programRoot 'current')) -or (Test-Path -LiteralPath (Join-Path $programRoot 'install.json'))) { return $false }
  if (-not (Test-SafeProgramRoot $programRoot)) { return $false }
  for ($attempt = 0; $attempt -lt 15; $attempt++) {
    Remove-Item -LiteralPath $programRoot -Recurse -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $programRoot)) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return (-not (Test-Path -LiteralPath $programRoot))
}

function Test-Node([string]$path) {
  try { $text = & $path --version } catch { return $false }
  return ($text -match '^v(\d+)\.(\d+)\.') -and ([int]$Matches[1] -gt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -ge 18))
}
$candidates = @()
$current = Join-Path $root 'current'
if (Test-Path -LiteralPath $current) { $candidates += Join-Path $root "versions\$((Get-Content -LiteralPath $current -TotalCount 1).Trim())\runtime\bin\node.exe" }
$found = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($found) { $candidates += $found.Path }
foreach ($node in $candidates) {
  if ((Test-Path -LiteralPath $node) -and (Test-Node $node)) {
    $prevFlag = $env:COUNTERPHASE_UNINSTALL_PARENT
    try {
      if ($command -eq 'uninstall') { $env:COUNTERPHASE_UNINSTALL_PARENT = '1' }
      & $node $installer @callArgs
      $rc = $LASTEXITCODE
    } finally {
      $env:COUNTERPHASE_UNINSTALL_PARENT = $prevFlag
    }
    if ($command -eq 'uninstall' -and $rc -eq 0 -and (Test-Path -LiteralPath $root)) {
      if (-not (Complete-UninstallCleanup $root)) {
        Write-ErrWrapped "Counterphase could not finish deleting this folder:`n  $root`nDelete that folder after closing any open window."
        exit 1
      }
    }
    exit $rc
  }
}

if ($command -eq 'setup-check') {
  $command = 'plan'
  $callArgs[0] = 'plan'
}

if (@('plan', 'install') -notcontains $command) {
  if ($command -eq 'uninstall' -and ($callArgs -contains '--delete-data')) {
    $dataDir = Resolve-DataDir
    if (Test-SafeDataDir $dataDir $root) {
      if ($callArgs -notcontains '--yes') {
        Write-Output "Counterphase is already removed. Delete all remaining data in:`n  $dataDir`nThis cannot be undone."
        if ([Console]::IsInputRedirected) { Write-Output "Nothing was changed. Ask the user first. After they agree, run the`nsame command with --yes." }
        else { Write-Output "Nothing was changed. To delete your data, run this again with --yes." }
        exit 3
      }
      Remove-Item -LiteralPath $dataDir -Recurse -Force
      Write-Output "Counterphase was already removed. Your data is deleted:`n  $dataDir`nWindows does not store Counterphase passwords or API keys yet, so no`ncredential store entries remain."
      exit 0
    }
  }
  Write-Wrapped $WORDS.NotInstalled
  if ($command -eq 'status') { exit 0 }
  exit 3
}

# From here on there is no usable Node.
$testSource = $null
$testKey = $null
$agreed = $callArgs -contains '--yes'
$verbose = ($callArgs -contains '--verbose') -or ($callArgs -contains '-v')
for ($i = 0; $i -lt $callArgs.Count - 1; $i++) {
  if ($callArgs[$i] -eq '--test-source') { $testSource = [string]$callArgs[$i + 1] }
  if ($callArgs[$i] -eq '--test-key') { $testKey = [string]$callArgs[$i + 1] }
}
$version = $conf['NODE_VERSION']
$minVersion = $conf['MIN_VERSION']
$isTest = [bool]($testSource -or $testKey)
if ($isTest) {
  if (-not $testSource -or $testSource -notmatch '^http://127\.0\.0\.1:\d+/?$') { Write-ErrWrapped $WORDS.BadTestSource; exit 1 }
  if (-not $testKey -or -not (Test-Path -LiteralPath $testKey -PathType Leaf)) { Write-ErrWrapped $WORDS.NeedTestKey; exit 1 }
  $releaseBase = if ($testSource.EndsWith('/')) { $testSource } else { "$testSource/" }
  $nodeUrl = $releaseBase + 'node.exe'
  $releaseKeys = ''
} else {
  $releaseUrl = $conf['RELEASE_URL']
  $releaseKeys = $conf['RELEASE_PUBLIC_KEYS']
  if (-not $releaseUrl -or -not $releaseKeys) { Write-ErrWrapped $WORDS.NoOfficialUrl; exit 1 }
  if ($releaseUrl -notmatch '^https://') { Write-ErrWrapped $WORDS.BadOfficialUrl; exit 1 }
  $releaseBase = if ($releaseUrl.EndsWith('/')) { $releaseUrl } else { "$releaseUrl/" }
  $nodeUrl = "https://nodejs.org/dist/v$version/win-x64/node.exe"
}
$machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($machine -ne 'AMD64') { Write-ErrWrapped "There is no Counterphase release for this computer ($machine)."; exit 1 }
$nodeSize = 0L
if ($conf['NODE_SIZE_win32_x64'] -match '^[1-9]\d*$') { $nodeSize = [int64]$conf['NODE_SIZE_win32_x64'] }

function Format-MB([int64]$bytes) {
  if ($bytes -lt 1000000) { return 'less than 1 MB' }
  return "$([int64][Math]::Round($bytes / 1000000.0)) MB"
}

function Compare-SemVer([string]$a, [string]$b) {
  $x = $a.Split('.') | ForEach-Object { [int]$_ }
  $y = $b.Split('.') | ForEach-Object { [int]$_ }
  if ($x[0] -ne $y[0]) { return $x[0] - $y[0] }
  if ($x[1] -ne $y[1]) { return $x[1] - $y[1] }
  return $x[2] - $y[2]
}

function Invoke-SafeFetch([string]$uri, [string]$outFile, [int]$timeoutSec, [bool]$allowRedirect, [bool]$requireHttps) {
  $params = @{ Uri = $uri; OutFile = $outFile; UseBasicParsing = $true; TimeoutSec = $timeoutSec; PassThru = $true }
  if (-not $allowRedirect) { $params.MaximumRedirection = 0 }
  try {
    $resp = Invoke-WebRequest @params
    if ($requireHttps -and $resp.BaseResponse -and $resp.BaseResponse.ResponseUri -and $resp.BaseResponse.ResponseUri.Scheme -ne 'https') {
      return @{ ok = $false; err = 'The download left https and was stopped.' }
    }
    return @{ ok = $true; err = '' }
  } catch {
    return @{ ok = $false; err = $_.Exception.Message }
  }
}

function Fail-Fetch([string]$plain, [string]$detail) {
  Write-ErrWrapped $plain
  if ($verbose) {
    Write-ErrWrapped $WORDS.ClosedOff
    if ($detail) { Write-ErrWrapped "Details: $detail" }
  }
  exit 1
}

function Test-OpensslEd25519([string]$workDir) {
  $ssl = Get-Command openssl -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $ssl) { return $null }
  $tvPem = Join-Path $workDir 'tv.pem'
  $tvMsg = Join-Path $workDir 'tv.msg'
  $tvSig = Join-Path $workDir 'tv.sig'
  $tvBad = Join-Path $workDir 'tv-bad.sig'
  [IO.File]::WriteAllText($tvPem, "-----BEGIN PUBLIC KEY-----`nMCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=`n-----END PUBLIC KEY-----`n", [Text.Encoding]::ASCII)
  [IO.File]::WriteAllBytes($tvMsg, [byte[]]@())
  [IO.File]::WriteAllBytes($tvSig, [Convert]::FromBase64String('5VZDAMNgrHKQhuLMgG6CioSHfx645dl02HPgZSJJAVVfuIIVkKM7rMYeOXAc+bRr0lv18FlbviRlUUFDjnoQCw=='))
  [IO.File]::WriteAllBytes($tvBad, [Convert]::FromBase64String('5VZDAMNgrHKQhuLMgG6CioSHfx645dl02HPgZSJJAVVfuIIVkKM7rMYeOXAc+bRr0lv18FlbviRlUUFDjnoQCA=='))
  $ErrorActionPreference = 'Continue'
  & $ssl.Path pkeyutl -verify -pubin -inkey $tvPem -rawin -in $tvMsg -sigfile $tvSig *> $null
  $goodRc = $LASTEXITCODE
  & $ssl.Path pkeyutl -verify -pubin -inkey $tvPem -rawin -in $tvMsg -sigfile $tvBad *> $null
  $badRc = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($goodRc -eq 0 -and $badRc -ne 0) { return $ssl.Path }
  return $null
}

function Test-OpensslKeyVerify([string]$sslPath, [string]$keyFile, [string]$signedFile, [string]$sigFile) {
  $ErrorActionPreference = 'Continue'
  $info = (& $sslPath pkey -pubin -in $keyFile -text -noout 2>$null | Select-Object -First 1)
  if (-not $info -or ($info -notmatch 'ed25519')) { $ErrorActionPreference = 'Stop'; return $false }
  & $sslPath pkeyutl -verify -pubin -inkey $keyFile -rawin -in $signedFile -sigfile $sigFile *> $null
  $rc = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  return ($rc -eq 0)
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('counterphase-' + [Guid]::NewGuid().ToString('N'))
$code = 1
try {
  New-Item -ItemType Directory -Path $work | Out-Null

  $verifiedManifest = $false
  $manifestVersion = ''
  $cpSize = 0L

  # Check the signed release before asking (plan always; install when asking or --verbose).
  if ($command -eq 'plan' -or -not $agreed -or $verbose) {
    $mFile = Join-Path $work 'manifest.json'
    $sFile = Join-Path $work 'manifest.json.sig'
    $r1 = Invoke-SafeFetch ($releaseBase + 'manifest.json') $mFile 30 (-not $isTest) (-not $isTest)
    if (-not $r1.ok) { Fail-Fetch $WORDS.ReleaseUnreachable $r1.err }
    $r2 = Invoke-SafeFetch ($releaseBase + 'manifest.json.sig') $sFile 30 (-not $isTest) (-not $isTest)
    if (-not $r2.ok) { Fail-Fetch $WORDS.ReleaseUnreachable $r2.err }

    if ((Get-Item -LiteralPath $mFile).Length -gt 262144 -or (Get-Item -LiteralPath $sFile).Length -gt 262144) {
      Write-ErrWrapped $WORDS.ManifestTooLarge
      exit 1
    }

    $sslPath = Test-OpensslEd25519 $work
    if ($sslPath) {
      $sigText = ((Get-Content -LiteralPath $sFile -Raw) -replace '\s+', '')
      if ($sigText -notmatch '^[A-Za-z0-9+/]{86}==$') { Write-ErrWrapped $WORDS.BadSignature; exit 1 }
      $sigBin = Join-Path $work 'sig.bin'
      $signedBin = Join-Path $work 'signed.bin'
      [IO.File]::WriteAllBytes($sigBin, [Convert]::FromBase64String($sigText))
      $prefixBytes = [Text.Encoding]::ASCII.GetBytes("counterphase release manifest v1`n")
      $manifestBytes = [IO.File]::ReadAllBytes($mFile)
      $combined = New-Object byte[] ($prefixBytes.Length + $manifestBytes.Length)
      [Array]::Copy($prefixBytes, 0, $combined, 0, $prefixBytes.Length)
      [Array]::Copy($manifestBytes, 0, $combined, $prefixBytes.Length, $manifestBytes.Length)
      [IO.File]::WriteAllBytes($signedBin, $combined)

      $sigOk = $false
      if ($isTest) {
        $sigOk = Test-OpensslKeyVerify $sslPath $testKey $signedBin $sigBin
      } else {
        $keyPem = Join-Path $work 'key.pem'
        foreach ($rawKey in ($releaseKeys -split ',')) {
          $ck = $rawKey.Trim()
          if (-not $ck) { continue }
          [IO.File]::WriteAllText($keyPem, "-----BEGIN PUBLIC KEY-----`n$ck`n-----END PUBLIC KEY-----`n", [Text.Encoding]::ASCII)
          if (Test-OpensslKeyVerify $sslPath $keyPem $signedBin $sigBin) { $sigOk = $true; break }
        }
      }
      if (-not $sigOk) { Write-ErrWrapped $WORDS.BadSignature; exit 1 }

      # Signature verified: only now parse manifest.json.
      $verRe = '^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$'
      $manifest = $null
      try { $manifest = Get-Content -LiteralPath $mFile -Raw | ConvertFrom-Json } catch { $manifest = $null }
      if (-not $manifest -or $manifest.format -ne 'counterphase-release-1' -or ($manifest.version -notmatch $verRe)) {
        Write-ErrWrapped $WORDS.UnknownReleaseFormat; exit 1
      }
      if ($minVersion) {
        if ($minVersion -notmatch $verRe) {
          Write-ErrWrapped "Counterphase couldn't read the plugin's release settings. Reinstall the plugin."; exit 1
        }
        if ((Compare-SemVer $manifest.version $minVersion) -lt 0) {
          Write-ErrWrapped "This download offers Counterphase $($manifest.version), but this plugin only accepts $minVersion or newer. Nothing was changed. If this keeps happening, report it on GitHub."; exit 1
        }
      }
      $entry = $manifest.platforms.'win32-x64'
      if (-not $entry) { Write-ErrWrapped 'There is no Counterphase release for this computer (win32-x64).'; exit 1 }
      if (($entry.name -notmatch '^[a-z0-9][a-z0-9._-]{0,100}\.tar\.gz$') -or ($entry.sha256 -notmatch '^[0-9a-f]{64}$') -or ([int64]$entry.size -le 0) -or ([int64]$entry.size -gt 314572800)) {
        Write-ErrWrapped $WORDS.BadReleaseDesc; exit 1
      }
      $manifestVersion = [string]$manifest.version
      $cpSize = [int64]$entry.size
      $verifiedManifest = $true
    }
  }

  function Write-NodeDetails {
    Write-Wrapped 'Counterphase needs Node to install, and this computer has none that is new enough.'
    $nodeHost = ([Uri]$nodeUrl).Host
    if ($nodeSize -gt 0) { Write-Wrapped "  First      official Node $version, $(Format-MB $nodeSize), from $nodeHost" }
    else { Write-Wrapped "  First      official Node $version from $nodeHost" }
    Write-Wrapped '             checked, kept in a temporary folder and removed afterwards'
    if ($verifiedManifest) {
      Write-Wrapped "  Then       Counterphase $manifestVersion, $(Format-MB $cpSize), with its own Node,"
      Write-Wrapped '             signature checked'
    } else {
      Write-Wrapped '  Then       Counterphase itself, signature and exact size checked'
      Write-Wrapped '             after Node is fetched'
    }
    if ($root.Length -le 59) { Write-Output "  Goes to    $root" }
    else { Write-Output "  Goes to:`n    $root" }
    Write-Wrapped '  No administrator rights, nothing else is changed, no start at login.'
  }

  if ($command -eq 'plan') {
    $testNote = if ($isTest) { ' This is a test release.' } else { '' }
    Write-Wrapped $WORDS.NotInstalledPlan
    if ($verifiedManifest -and $nodeSize -gt 0) {
      $totalMb = Format-MB ($nodeSize + $cpSize)
      Write-Wrapped "For the user: Counterphase is in beta. The download for this computer is $totalMb (Node $(Format-MB $nodeSize) and Counterphase $(Format-MB $cpSize)).$testNote"
    } elseif ($verifiedManifest) {
      Write-Wrapped "For the user: Counterphase is in beta. The download for this computer is $(Format-MB $cpSize) plus a temporary Node download.$testNote"
    } else {
      Write-Wrapped "For the user: Counterphase is in beta. $($WORDS.SizeCheckedAfterNode)$testNote"
    }
    if ($verbose) {
      Write-Output ''
      Write-Output 'Only for who asks:'
      Write-NodeDetails
    }
    exit 0
  }

  $rest = @($callArgs)
  $question = 'Continue?'
  if ($verbose) { Write-NodeDetails }
  elseif (-not $agreed) {
    if ($verifiedManifest -and $nodeSize -gt 0) {
      $question = "Install Counterphase $manifestVersion ($(Format-MB ($nodeSize + $cpSize)), includes temporary Node)?"
    } elseif ($verifiedManifest) {
      $question = "Install Counterphase $manifestVersion ($(Format-MB $cpSize), plus temporary Node)?"
    } else {
      $question = $WORDS.InstallNoNodeSummaryWin
    }
  }
  if (-not $agreed) {
    if ([Console]::IsInputRedirected) {
      if (-not $verbose) { Write-Wrapped $question }
      Write-Wrapped $WORDS.AskUserFirst
      exit 3
    }
    if ((Read-Host "$question [y/N]") -notmatch '^(y|yes)$') { Write-Wrapped $WORDS.NothingChanged; exit 3 }
    $rest += '--yes'
  }

  $node = Join-Path $work 'node.exe'
  $nodeRes = Invoke-SafeFetch $nodeUrl $node 1200 (-not $isTest) (-not $isTest)
  if (-not $nodeRes.ok) { Fail-Fetch $WORDS.NodeFetchFailedWin $nodeRes.err }
  if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne $conf['NODE_SHA256_win32_x64']) {
    Write-ErrWrapped $WORDS.NodeBadHash
    exit 1
  }
  & $node $installer @rest
  $code = $LASTEXITCODE
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
