<#
.SYNOPSIS
    One-click Windows deployment script for dummy (PostgreSQL + Node + Nginx via Docker Compose).
.DESCRIPTION
    1. Verifies Docker Engine is running.
    2. Auto-initializes .env with cryptographically random secrets on first run.
    3. Stops legacy host node.exe (port 5000) and host nginx.exe (port 80/443) if present.
    4. Optionally pulls latest code (-Pull).
    5. Runs `docker compose up -d --build` and waits until the full Nginx -> Node -> PostgreSQL chain returns HTTP 200.
    6. Prints portless localhost and LAN URLs plus Windows Firewall guidance for port 80.
.EXAMPLE
    .\deploy\deploy.ps1
    .\deploy\deploy.ps1 -Pull
#>
[CmdletBinding()]
param(
    [switch]$Pull,
    [bool]$StopHostServices = $true,
    [int]$HealthTimeoutSec = 90
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvPath = Join-Path $RepoRoot '.env'
$EnvExamplePath = Join-Path $RepoRoot '.env.example'

function New-RandomHex {
    param([int]$ByteCount = 32)
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Read-DotEnv {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) {
        return $map
    }
    foreach ($line in Get-Content -Path $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) {
            continue
        }
        $idx = $trimmed.IndexOf('=')
        if ($idx -gt 0) {
            $k = $trimmed.Substring(0, $idx).Trim()
            $v = $trimmed.Substring($idx + 1).Trim()
            if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
                $v = $v.Substring(1, $v.Length - 2)
            }
            $map[$k] = $v
        }
    }
    return $map
}

function Set-DotEnvValues {
    param(
        [string]$Path,
        [System.Collections.IDictionary]$Updates
    )
    $raw = if (Test-Path $Path) { Get-Content -Path $Path -Raw -Encoding UTF8 } else { '' }
    if ($null -eq $raw) { $raw = '' }
    foreach ($key in $Updates.Keys) {
        $val = [string]$Updates[$key]
        $escapedKey = [regex]::Escape($key)
        $pattern = "(?m)^\s*$escapedKey\s*=.*$"
        $replacement = "${key}=${val}"
        if ([regex]::IsMatch($raw, $pattern)) {
            $evaluator = [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $replacement }
            $raw = [regex]::Replace($raw, $pattern, $evaluator)
        } else {
            if ($raw.Length -gt 0 -and -not $raw.EndsWith("`n")) {
                $raw += "`r`n"
            }
            $raw += "${replacement}`r`n"
        }
    }
    [System.IO.File]::WriteAllText($Path, $raw, (New-Object System.Text.UTF8Encoding($false)))
}

function Format-BaseUrl {
    param([string]$HostName, [int]$Port)
    if ($Port -eq 80) {
        return "http://$HostName"
    }
    return "http://${HostName}:$Port"
}

Push-Location $RepoRoot
try {
    Write-Host '[1/6] Checking Docker Engine...' -ForegroundColor Cyan
    $null = & docker info 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw 'Docker Engine is not running or not reachable. Please start Docker first.'
    }

    Write-Host '[2/6] Checking .env configuration...' -ForegroundColor Cyan
    if (-not (Test-Path $EnvPath)) {
        if (-not (Test-Path $EnvExamplePath)) {
            throw 'Missing both .env and .env.example.'
        }
        $pgPass = New-RandomHex -ByteCount 24
        $authSecret = New-RandomHex -ByteCount 32
        $raw = Get-Content -Path $EnvExamplePath -Raw -Encoding UTF8
        $raw = $raw -replace 'replace_with_strong_random_password', $pgPass
        $raw = $raw -replace 'replace_with_at_least_32_random_hex_chars', $authSecret
        [System.IO.File]::WriteAllText($EnvPath, $raw, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host '  Created .env with generated random POSTGRES_PASSWORD and BETTER_AUTH_SECRET.' -ForegroundColor Green
        Write-Host '  Tip: For production HTTPS/Passkey, update BETTER_AUTH_URL, PASSKEY_RP_ID, and CORS_ORIGINS in .env.' -ForegroundColor Yellow
    } else {
        $existingMap = Read-DotEnv -Path $EnvPath
        $updates = [ordered]@{}
        $pgUser = if ($existingMap.ContainsKey('POSTGRES_USER') -and $existingMap['POSTGRES_USER']) { $existingMap['POSTGRES_USER'] } else { 'dummy' }
        $pgDb = if ($existingMap.ContainsKey('POSTGRES_DB') -and $existingMap['POSTGRES_DB']) { $existingMap['POSTGRES_DB'] } else { 'dummy' }
        $pgPort = if ($existingMap.ContainsKey('PG_PORT') -and ($existingMap['PG_PORT'] -match '^\d+$')) { $existingMap['PG_PORT'] } else { '5433' }
        $pgPass = if ($existingMap.ContainsKey('POSTGRES_PASSWORD')) { $existingMap['POSTGRES_PASSWORD'] } else { '' }
        if ((-not $pgPass) -or ($pgPass -match 'replace_with_')) {
            $pgPass = New-RandomHex -ByteCount 24
            $updates['POSTGRES_USER'] = $pgUser
            $updates['POSTGRES_PASSWORD'] = $pgPass
            $updates['POSTGRES_DB'] = $pgDb
            $updates['PG_PORT'] = $pgPort
        }
        $existingDbUrl = if ($existingMap.ContainsKey('DATABASE_URL')) { $existingMap['DATABASE_URL'] } else { '' }
        if ((-not $existingDbUrl) -or ($existingDbUrl -match 'replace_with_')) {
            $updates['DATABASE_URL'] = "postgresql://${pgUser}:${pgPass}@127.0.0.1:${pgPort}/${pgDb}"
        }
        $existingAuthSecret = if ($existingMap.ContainsKey('BETTER_AUTH_SECRET')) { $existingMap['BETTER_AUTH_SECRET'] } else { '' }
        $existingJwtSecret = if ($existingMap.ContainsKey('JWT_SECRET')) { $existingMap['JWT_SECRET'] } else { '' }
        if ((-not $existingAuthSecret) -or ($existingAuthSecret.Length -lt 16) -or ($existingAuthSecret -match 'replace_with_')) {
            $newSecret = New-RandomHex -ByteCount 32
            $updates['BETTER_AUTH_SECRET'] = $newSecret
            if ((-not $existingJwtSecret) -or ($existingJwtSecret.Length -lt 16) -or ($existingJwtSecret -match 'replace_with_')) {
                $updates['JWT_SECRET'] = $newSecret
            }
        }
        if (-not $existingMap.ContainsKey('AUTH_ALLOW_SIGNUP')) {
            $updates['AUTH_ALLOW_SIGNUP'] = 'true'
        }
        if ($updates.Count -gt 0) {
            Set-DotEnvValues -Path $EnvPath -Updates $updates
            Write-Host '  Updated existing .env with missing PostgreSQL / Better Auth settings.' -ForegroundColor Green
        } else {
            Write-Host '  Using existing .env.' -ForegroundColor Gray
        }
    }

    $envMap = Read-DotEnv -Path $EnvPath
    $appPort = 5000
    $httpPort = 80
    $httpsPort = 443
    if ($envMap.ContainsKey('PORT') -and ($envMap['PORT'] -match '^\d+$')) {
        $appPort = [int]$envMap['PORT']
    }
    if ($envMap.ContainsKey('HTTP_PORT') -and ($envMap['HTTP_PORT'] -match '^\d+$')) {
        $httpPort = [int]$envMap['HTTP_PORT']
    }
    if ($envMap.ContainsKey('HTTPS_PORT') -and ($envMap['HTTPS_PORT'] -match '^\d+$')) {
        $httpsPort = [int]$envMap['HTTPS_PORT']
    }

    if ($Pull) {
        Write-Host '[3/6] Pulling latest git changes...' -ForegroundColor Cyan
        & git pull --ff-only
        if ($LASTEXITCODE -ne 0) {
            throw 'git pull failed. Please resolve local changes or branch state first.'
        }
    } else {
        Write-Host '[3/6] Skipping git pull (pass -Pull to auto-pull).' -ForegroundColor Gray
    }

    Write-Host "[4/6] Checking legacy host processes on TCP ports $httpPort / $httpsPort / $appPort..." -ForegroundColor Cyan
    $hostNginx = Get-Process -Name 'nginx' -ErrorAction SilentlyContinue
    if ($hostNginx) {
        if ($StopHostServices) {
            Write-Host '  Stopping legacy host nginx.exe so dummy-nginx container can bind port 80/443...' -ForegroundColor Yellow
            Stop-Process -Name 'nginx' -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 500
        } else {
            throw 'Host nginx.exe is running. Stop it or run with -StopHostServices:$true.'
        }
    }

    $listeners = Get-NetTCPConnection -LocalPort $appPort -State Listen -ErrorAction SilentlyContinue
    if ($listeners) {
        $pids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($procId in $pids) {
            $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
            if (-not $proc) { continue }
            if ($proc.ProcessName -eq 'node') {
                if ($StopHostServices) {
                    Write-Host "  Stopping legacy host node.exe (PID $procId) holding port $appPort..." -ForegroundColor Yellow
                    Stop-Process -Id $procId -Force
                    Start-Sleep -Milliseconds 500
                } else {
                    throw "Host node.exe (PID $procId) is already listening on port $appPort."
                }
            }
        }
    }

    Write-Host '[5/6] Building and starting Docker Compose stack (postgres + app + nginx)...' -ForegroundColor Cyan
    & docker compose up -d --build
    if ($LASTEXITCODE -ne 0) {
        throw 'docker compose up -d --build failed.'
    }

    $probeBase = Format-BaseUrl -HostName '127.0.0.1' -Port $httpPort
    Write-Host "[6/6] Waiting for Nginx -> Node -> PostgreSQL at $probeBase/api/version and /api/auth/jwks..." -ForegroundColor Cyan
    $deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
    $versionResp = $null
    $stackOk = $false

    while ((Get-Date) -lt $deadline) {
        try {
            $v = Invoke-RestMethod -Uri "$probeBase/api/version" -TimeoutSec 3
            $j = Invoke-RestMethod -Uri "$probeBase/api/auth/jwks" -TimeoutSec 3
            if ($null -ne $v -and $null -ne $j) {
                $versionResp = $v
                $stackOk = $true
                break
            }
        } catch {
            Start-Sleep -Seconds 2
        }
    }

    if (-not $stackOk) {
        Write-Host 'Recent app & nginx container logs:' -ForegroundColor Red
        & docker compose logs --tail=30 app nginx
        throw "Timed out waiting for stack on $probeBase."
    }

    $localBase = Format-BaseUrl -HostName 'localhost' -Port $httpPort
    Write-Host ''
    Write-Host '=== Deployment Successful ===' -ForegroundColor Green
    & docker compose ps
    if ($versionResp -and $versionResp.display) {
        Write-Host ("Service Version : " + $versionResp.display) -ForegroundColor Green
    }
    Write-Host "Static Download : $localBase/" -ForegroundColor Green
    Write-Host "App Store       : $localBase/apps" -ForegroundColor Green
    Write-Host "Web Admin/Login : $localBase/admin" -ForegroundColor Green
    Write-Host "Account Center  : $localBase/account" -ForegroundColor Green
    Write-Host "Device Auth     : $localBase/device" -ForegroundColor Green

    $lanIps = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -match '^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[0-1])\.)' -and
            $_.InterfaceAlias -notmatch 'vEthernet|WSL|Default Switch|FlClash|Clash|Docker|Loopback'
        } |
        Select-Object -ExpandProperty IPAddress -Unique
    foreach ($ip in $lanIps) {
        $lanBase = Format-BaseUrl -HostName $ip -Port $httpPort
        Write-Host "LAN Access      : $lanBase/apps  |  $lanBase/admin" -ForegroundColor Green
    }

    $fwRuleName = "Dummy Web (TCP-In $httpPort)"
    $null = & netsh advfirewall firewall show rule name="$fwRuleName" 2>&1
    if ($LASTEXITCODE -ne 0) {
        $null = & netsh advfirewall firewall add rule name="$fwRuleName" dir=in action=allow protocol=TCP localport=$httpPort 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-Host "Firewall Rule   : Added inbound TCP $httpPort rule for LAN devices." -ForegroundColor Cyan
        } else {
            Write-Host "LAN Tip         : If other devices on Wi-Fi cannot reach port $httpPort, run in Admin PowerShell:" -ForegroundColor Yellow
            Write-Host "                  netsh advfirewall firewall add rule name=`"$fwRuleName`" dir=in action=allow protocol=TCP localport=$httpPort" -ForegroundColor Yellow
        }
    }
} finally {
    Pop-Location
}
