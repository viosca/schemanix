param(
    [string]$Otp = "",
    [switch]$WebAuth,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$AidConnectorDir = Split-Path -Parent $RepoRoot | Join-Path -ChildPath "aid-connector"

$Packages = @(
    @{ Name = "aid-connector"; Dir = $AidConnectorDir },
    @{ Name = "@schemanix/core"; Dir = (Join-Path $RepoRoot "packages\core") },
    @{ Name = "@schemanix/shell"; Dir = (Join-Path $RepoRoot "packages\shell") },
    @{ Name = "@schemanix/driver-aid"; Dir = (Join-Path $RepoRoot "packages\driver-aid") },
    @{ Name = "@schemanix/driver-mediawiki"; Dir = (Join-Path $RepoRoot "packages\driver-mediawiki") },
    @{ Name = "@schemanix/cli"; Dir = (Join-Path $RepoRoot "packages\cli") },
    @{ Name = "@schemanix/web"; Dir = (Join-Path $RepoRoot "packages\web") },
    @{ Name = "@schemanix/mcp"; Dir = (Join-Path $RepoRoot "packages\mcp") },
    @{ Name = "schemanix"; Dir = (Join-Path $RepoRoot "packages\schemanix") }
)

Write-Host "Checking package manifests and dependency pins..."
foreach ($pkg in $Packages) {
    $pkgJsonPath = Join-Path $pkg.Dir "package.json"
    if (-not (Test-Path $pkgJsonPath)) {
        Write-Error "Missing package.json at $pkgJsonPath"
        exit 1
    }
    $meta = Get-Content $pkgJsonPath -Raw | ConvertFrom-Json
    foreach ($section in @("dependencies", "peerDependencies", "devDependencies")) {
        $deps = $meta.$section
        if ($null -ne $deps) {
            foreach ($prop in $deps.PSObject.Properties) {
                if (($prop.Name -like "@schemanix/*" -or $prop.Name -eq "aid-connector") -and $prop.Value -eq "*") {
                    Write-Error "Unpinned '*' dependency '$($prop.Name)' found in $pkgJsonPath ($section)"
                    exit 1
                }
            }
        }
    }
}

foreach ($pkg in $Packages) {
    $meta = Get-Content (Join-Path $pkg.Dir "package.json") -Raw | ConvertFrom-Json
    $name = $meta.name
    $version = $meta.version

    Write-Host "`n=== $name@$version ($($pkg.Dir)) ==="
    Push-Location $pkg.Dir
    try {
        if ($DryRun) {
            npm pack --dry-run
            if ($LASTEXITCODE -ne 0) {
                Write-Error "npm pack --dry-run failed for $name"
                exit $LASTEXITCODE
            }
            continue
        }

        $existing = ""
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            $existing = (npm view "$name@$version" version 2>$null | Out-String).Trim()
            $viewCode = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }
        if ($viewCode -eq 0 -and $existing -eq $version) {
            Write-Host "Skipping $name@$version (already published on npm)."
            continue
        }

        $publishArgs = @("publish", "--access", "public")
        if ($Otp) {
            $publishArgs += "--otp=$Otp"
        } elseif ($WebAuth) {
            $publishArgs += "--auth-type=web"
        }

        Write-Host "Publishing $name@$version ..."
        & npm @publishArgs
        if ($LASTEXITCODE -ne 0) {
            Write-Error "npm publish failed for $name@$version with exit code $LASTEXITCODE"
            exit $LASTEXITCODE
        }
        Write-Host "Published $name@$version."
    } finally {
        Pop-Location
    }
}

Write-Host "`nAll $($Packages.Count) packages processed successfully!"
