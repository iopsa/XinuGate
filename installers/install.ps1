# XinuGate installer for Windows (no administrator rights required).
#
# Downloads a release binary from Gitea, verifies its SHA-256 checksum,
# installs it under %LOCALAPPDATA%\Programs\xinugate, adds that folder to the
# user PATH and prints the first-run setup steps. No service is started.
#
#   iwr https://gitea.com/xinu/XinuGate/raw/branch/main/installers/install.ps1 | iex
#
# Environment overrides:
#   $env:VERSION = "v0.2.0"   Pin a release (default: latest Gitea release)
#   $env:XINUGATE_NOAVX = "1" Force the -noavx build on amd64
$ErrorActionPreference = 'Stop'

$Base = if ($env:XINUGATE_GITEA_BASE) { $env:XINUGATE_GITEA_BASE } else { 'https://gitea.com' }
$Repo = if ($env:XINUGATE_GITEA_REPO) { $env:XINUGATE_GITEA_REPO } else { 'xinu/XinuGate' }
$ApiBase = "$Base/api/v1/repos/$Repo"
$ReleaseBase = "$Base/$Repo/releases"
$Headers = @{ 'User-Agent' = 'xinugate-installer' }

function Normalize-Version([string]$value) {
    $version = $value.Trim()
    if (-not $version.StartsWith('v')) { $version = "v$version" }
    if ($version -notmatch '^v\d+\.\d+\.\d+([-.][0-9A-Za-z.-]+)?$') {
        throw "Invalid version: $version"
    }
    return $version
}

function Get-LatestVersion {
    try {
        $release = Invoke-RestMethod -Uri "$ApiBase/releases/latest" -Headers $Headers
    } catch {
        throw "Unable to query the latest XinuGate release from Gitea: $_"
    }
    if (-not $release.tag_name) { throw 'Latest release response did not include tag_name' }
    return (Normalize-Version ([string]$release.tag_name))
}

if ($env:VERSION) {
    $Version = Normalize-Version $env:VERSION
} else {
    $Version = Get-LatestVersion
}

switch ($env:PROCESSOR_ARCHITECTURE) {
    'AMD64' { $goArch = 'amd64' }
    'ARM64' { $goArch = 'arm64' }
    default { throw "Unsupported Windows architecture: $($env:PROCESSOR_ARCHITECTURE)" }
}

$noavx = $false
if ($goArch -eq 'amd64' -and $env:XINUGATE_NOAVX -match '^(?i:1|true|yes|on)$') {
    $noavx = $true
}
if ($goArch -eq 'amd64' -and -not $noavx) {
    try {
        if (-not [System.Runtime.Intrinsics.X86.Avx2]::IsSupported) { $noavx = $true }
    } catch {
        # Windows PowerShell 5.1 runs on .NET Framework, which does not expose
        # the hardware intrinsic API. Assume a modern CPU and use the standard build.
    }
}

$asset = "xinugate-$Version-windows-${goArch}.exe"
if ($noavx) { $asset = "$asset-noavx" }

$workDir = Join-Path ([System.IO.Path]::GetTempPath()) ("xinugate-install-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $workDir | Out-Null
try {
    Write-Host "Downloading $asset from $ReleaseBase ..."
    $assetPath = Join-Path $workDir $asset
    $sumsPath = Join-Path $workDir 'SHA256SUMS.txt'
    Invoke-WebRequest -Uri "$ReleaseBase/download/$Version/$asset" -OutFile $assetPath -Headers $Headers
    Invoke-WebRequest -Uri "$ReleaseBase/download/$Version/SHA256SUMS.txt" -OutFile $sumsPath -Headers $Headers

    $expected = $null
    foreach ($line in (Get-Content -Path $sumsPath)) {
        $parts = $line -split '\s+', 2
        if ($parts.Count -eq 2 -and ($parts[1] -eq $asset -or $parts[1] -eq "*$asset")) {
            $expected = $parts[0].ToLowerInvariant()
            break
        }
    }
    if (-not $expected) { throw "No SHA-256 entry for $asset in SHA256SUMS.txt" }
    if ($expected -notmatch '^[0-9a-f]{64}$') { throw "Invalid SHA-256 entry for $asset" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $assetPath).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "SHA-256 mismatch for ${asset}: expected $expected, got $actual" }
    Write-Host "SHA-256 verified for $asset"

    $binDir = Join-Path $env:LOCALAPPDATA 'Programs\xinugate'
    # Keep the data directory in sync with XinuGate's APPDATA default.
    $dataDir = Join-Path $env:APPDATA 'xinugate'
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null

    $target = Join-Path $binDir 'xinugate.exe'
    $tempTarget = Join-Path $binDir ('.xinugate-new-' + [guid]::NewGuid().ToString('N') + '.exe')
    try {
        Copy-Item -Path $assetPath -Destination $tempTarget -Force
        Move-Item -Path $tempTarget -Destination $target -Force
    } finally {
        if (Test-Path $tempTarget) { Remove-Item -Path $tempTarget -Force -ErrorAction SilentlyContinue }
    }

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath -notmatch [regex]::Escape($binDir)) {
        if ([string]::IsNullOrEmpty($userPath)) {
            $newPath = $binDir
        } else {
            $newPath = $userPath.TrimEnd(';') + ';' + $binDir
        }
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Host "Added $binDir to the user PATH (restart your terminal)."
    }

    Write-Host ''
    Write-Host "Installed XinuGate $Version to $target"
    Write-Host "Data directory: $dataDir"
    Write-Host ''
    Write-Host 'First-run setup (no service was started):'
    Write-Host '  1. Optionally set credentials before the first run:'
    Write-Host '       $env:INITIAL_PASSWORD = "choose-a-login-key"'
    Write-Host '       $env:XINUGATE_API_KEY = "choose-a-client-key"'
    Write-Host '  2. Run XinuGate once with the data directory:'
    Write-Host ('       $env:DATA_DIR = "' + $dataDir + '"; & "' + $target + '"')
    Write-Host '     It prints the login key and client API key on first run.'
    Write-Host '  3. Open http://127.0.0.1:20128/ and finish setup in the Web UI.'
} finally {
    Remove-Item -Recurse -Force -Path $workDir -ErrorAction SilentlyContinue
}
