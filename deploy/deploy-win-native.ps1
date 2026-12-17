<#
.SYNOPSIS
    One-click Windows Server native deployment script (PostgreSQL + Node.js + Nginx without Docker).
.DESCRIPTION
    Coexists with Docker Compose deployment (deploy/deploy.ps1). Designed for Alibaba Cloud Windows Server
    instances where WSL2 / nested virtualization is unavailable.

    Features:
    - Auto-detects Windows PostgreSQL installation (PATH, Program Files, or Windows Service PathName)
      and creates the target database (default: dummy) if missing.
    - Auto-initializes .env with strong random secrets on first run.
    - Registers boot-persistent, hidden, auto-restarting Windows Scheduled Tasks (Dummy-Node-App & Dummy-Nginx)
      when run as Administrator (with ExecutionTimeLimit = 0 so tasks never get killed after 72h).
    - Prevents accidental port collision if Docker containers (dummy-app / dummy-nginx) are running locally.
    - Supports -Action deploy | status | stop | uninstall, -Pull, and -ForceNpm.
.EXAMPLE
    .\deploy\deploy-win-native.ps1
    .\deploy\deploy-win-native.ps1 -Pull
    .\deploy\deploy-win-native.ps1 -Pull -ForceNpm
    .\deploy\deploy-win-native.ps1 -Action status
    .\deploy\deploy-win-native.ps1 -Action stop
#>
[CmdletBinding()]
param(
    [ValidateSet('deploy', 'status', 'stop', 'uninstall')]
    [string]$Action = 'deploy',
    [switch]$Pull,
    [switch]$ForceNpm,
    [string]$PgHost = '127.0.0.1',
    [int]$PgPort = 5432,
    [string]$PgUser = 'postgres',
    [string]$PgPassword = '',
    [string]$PgDb = 'dummy',
    [string]$PgBinDir = '',
    [int]$HealthTimeoutSec = 90
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvPath = Join-Path $RepoRoot '.env'
$EnvExamplePath = Join-Path $RepoRoot '.env.example'
$NginxDir = Join-Path $RepoRoot 'deploy\nginx'
$NginxExe = Join-Path $NginxDir 'nginx.exe'
$NodeTaskName = 'Dummy-Node-App'
$NginxTaskName = 'Dummy-Nginx'

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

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

function Convert-SecureStringToPlainText {
    param([System.Security.SecureString]$SecureValue)
    if (-not $SecureValue) { return '' }
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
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

function Parse-DatabaseUrl {
    param([string]$Url)
    if (-not $Url) { return $null }
    try {
        $uri = [System.Uri]$Url
        $user = 'postgres'
        $pass = ''
        if ($uri.UserInfo) {
            $colonIdx = $uri.UserInfo.IndexOf(':')
            if ($colonIdx -ge 0) {
                $user = [System.Uri]::UnescapeDataString($uri.UserInfo.Substring(0, $colonIdx))
                $pass = [System.Uri]::UnescapeDataString($uri.UserInfo.Substring($colonIdx + 1))
            } else {
                $user = [System.Uri]::UnescapeDataString($uri.UserInfo)
            }
        }
        $dbName = $uri.AbsolutePath.TrimStart('/')
        if (-not $dbName) { $dbName = 'dummy' }
        $port = if ($uri.Port -gt 0) { $uri.Port } else { 5432 }
        return @{
            Host     = $uri.Host
            Port     = $port
            User     = $user
            Password = $pass
            Database = $dbName
        }
    } catch {
        return $null
    }
}

function Find-PgBinDir {
    param([string]$ExplicitDir, [hashtable]$EnvMap)

    $candidates = New-Object System.Collections.Generic.List[string]
    if ($ExplicitDir) { $candidates.Add($ExplicitDir) }
    if ($EnvMap -and $EnvMap.ContainsKey('PG_BIN_DIR') -and $EnvMap['PG_BIN_DIR']) {
        $candidates.Add($EnvMap['PG_BIN_DIR'])
    }

    $cmd = Get-Command psql.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) {
        $candidates.Add((Split-Path -Parent $cmd.Source))
    }

    $pgServices = Get-CimInstance Win32_Service -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like 'postgresql*' }
    foreach ($svc in $pgServices) {
        if ($svc.PathName -match '"([^"]+pg_ctl\.exe)"') {
            $candidates.Add((Split-Path -Parent $Matches[1]))
        } elseif ($svc.PathName -match '([^\s"]+pg_ctl\.exe)') {
            $candidates.Add((Split-Path -Parent $Matches[1]))
        }
    }

    $progFilesDirs = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
    foreach ($pf in $progFilesDirs) {
        $pgBase = Join-Path $pf 'PostgreSQL'
        if (Test-Path $pgBase) {
            $verDirs = Get-ChildItem -Path $pgBase -Directory -ErrorAction SilentlyContinue |
                Sort-Object Name -Descending
            foreach ($dir in $verDirs) {
                $candidates.Add((Join-Path $dir.FullName 'bin'))
            }
        }
    }

    foreach ($dir in $candidates) {
        if ($dir -and (Test-Path (Join-Path $dir 'psql.exe'))) {
            return $dir
        }
    }
    return $null
}

function Get-RunningDummyDockerContainers {
    $dockerCmd = Get-Command docker -ErrorAction SilentlyContinue
    if (-not $dockerCmd) { return @() }
    try {
        $names = & docker ps --format '{{.Names}}' 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $names) { return @() }
        return @($names | Where-Object { $_ -in @('dummy-app', 'dummy-nginx', 'dummy-pg') })
    } catch {
        return @()
    }
}

function Test-TcpPortOpen {
    param([string]$TargetHost, [int]$TargetPort, [int]$TimeoutMs = 3000)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($TargetHost, $TargetPort, $null, $null)
        if (-not $async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($async)
        return $true
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Get-HostNodePidsOnPort {
    param([int]$Port)
    $result = @()
    $listeners = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    if (-not $listeners) { return $result }
    $pids = $listeners | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($procId in $pids) {
        $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($proc -and $proc.ProcessName -eq 'node') {
            $result += $procId
        }
    }
    return $result
}

function Invoke-LocalRest {
    param(
        [string]$Uri,
        [int]$TimeoutSec = 3
    )
    $irmCmd = Get-Command Invoke-RestMethod
    if ($irmCmd.Parameters.ContainsKey('NoProxy')) {
        return Invoke-RestMethod -Uri $Uri -TimeoutSec $TimeoutSec -NoProxy
    }
    $req = [System.Net.HttpWebRequest]::Create($Uri)
    $req.Method = 'GET'
    $req.Timeout = $TimeoutSec * 1000
    $req.ReadWriteTimeout = $TimeoutSec * 1000
    $req.Proxy = $null
    $resp = $req.GetResponse()
    try {
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        try {
            $body = $reader.ReadToEnd()
        } finally {
            $reader.Dispose()
        }
        if (-not $body) { return $null }
        return ($body | ConvertFrom-Json)
    } finally {
        $resp.Dispose()
    }
}

function Wait-TaskNotRunning {
    param(
        [string]$TaskName,
        [int]$TimeoutSec = 8
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        $task = try { Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { $null }
        if (-not $task -or $task.State -ne 'Running') {
            return $true
        }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

function Stop-NginxService {
    $task = try { Get-ScheduledTask -TaskName $NginxTaskName -ErrorAction SilentlyContinue } catch { $null }
    if ($task) {
        try { Stop-ScheduledTask -TaskName $NginxTaskName -ErrorAction SilentlyContinue } catch { }
        $null = Wait-TaskNotRunning -TaskName $NginxTaskName -TimeoutSec 5
    }

    $runningNginx = @(Get-Process -Name 'nginx' -ErrorAction SilentlyContinue)
    if ($runningNginx.Count -gt 0) {
        if (Test-Path $NginxExe) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $null = & $NginxExe -p $NginxDir -c conf/nginx.conf -s quit 2>&1
            } finally {
                $ErrorActionPreference = $prevEap
            }
            Start-Sleep -Milliseconds 400
        }
        $stillNginx = @(Get-Process -Name 'nginx' -ErrorAction SilentlyContinue)
        if ($stillNginx.Count -gt 0) {
            Stop-Process -Name 'nginx' -Force -ErrorAction SilentlyContinue
        }
        $deadline = (Get-Date).AddSeconds(5)
        while ((Get-Date) -lt $deadline) {
            if (@(Get-Process -Name 'nginx' -ErrorAction SilentlyContinue).Count -eq 0) { break }
            Start-Sleep -Milliseconds 200
        }
        Write-Host '  Stopped host nginx.exe.' -ForegroundColor Yellow
    }

    $pidFile = Join-Path $NginxDir 'logs\nginx.pid'
    if (Test-Path $pidFile) {
        Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
    }
}

function Stop-NodeService {
    param([int]$AppPort)

    $task = try { Get-ScheduledTask -TaskName $NodeTaskName -ErrorAction SilentlyContinue } catch { $null }
    if ($task) {
        try { Stop-ScheduledTask -TaskName $NodeTaskName -ErrorAction SilentlyContinue } catch { }
        $null = Wait-TaskNotRunning -TaskName $NodeTaskName -TimeoutSec 6
    }

    $stoppedAny = $false
    foreach ($procId in @(Get-HostNodePidsOnPort -Port $AppPort)) {
        Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        Write-Host "  Stopped host node.exe (PID $procId) on port $AppPort." -ForegroundColor Yellow
        $stoppedAny = $true
    }

    $repoNodeProcs = @(try {
        Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and $_.CommandLine -like '*app.js*' -and $_.CommandLine -like "*$RepoRoot*" }
    } catch { })
    foreach ($p in $repoNodeProcs) {
        Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
        $stoppedAny = $true
    }

    if ($stoppedAny -or $task) {
        $deadline = (Get-Date).AddSeconds(6)
        while ((Get-Date) -lt $deadline) {
            if (@(Get-HostNodePidsOnPort -Port $AppPort).Count -eq 0) { break }
            Start-Sleep -Milliseconds 250
        }
        $null = Wait-TaskNotRunning -TaskName $NodeTaskName -TimeoutSec 4
    }
}

function Get-DepsHash {
    $pkgPath = Join-Path $RepoRoot 'package.json'
    $lockPath = Join-Path $RepoRoot 'package-lock.json'
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($p in @($pkgPath, $lockPath)) {
        if (Test-Path $p) {
            $parts.Add((Get-FileHash -Path $p -Algorithm SHA256).Hash)
        } else {
            $parts.Add('MISSING')
        }
    }
    return ($parts -join ':')
}

function Test-ProdDepsInstalled {
    param([string]$NodeExe)
    $nmLock = Join-Path $RepoRoot 'node_modules\.package-lock.json'
    $rootLock = Join-Path $RepoRoot 'package-lock.json'
    $rootPkg = Join-Path $RepoRoot 'package.json'
    if (-not ((Test-Path $nmLock) -and (Test-Path $rootLock) -and (Test-Path $rootPkg))) {
        return $false
    }
    $checkJs = @'
const fs = require('fs');
try {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const root = JSON.parse(fs.readFileSync('package-lock.json', 'utf8')).packages || {};
    const inst = JSON.parse(fs.readFileSync('node_modules/.package-lock.json', 'utf8')).packages || {};
    const pkgDeps = pkg.dependencies || {};
    const lockDeps = (root[''] && root[''].dependencies) || {};
    for (const [k, v] of Object.entries(pkgDeps)) {
        if (lockDeps[k] !== v) process.exit(2);
    }
    for (const [k, v] of Object.entries(root)) {
        if (!k || !k.startsWith('node_modules/') || v.dev || v.optional) continue;
        const cur = inst[k];
        if (!cur || cur.version !== v.version || !fs.existsSync(k)) process.exit(3);
    }
    process.exit(0);
} catch (_) {
    process.exit(1);
}
'@
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $null = & $NodeExe -e $checkJs 2>&1
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prevEap
    }
}

function Stop-NativeServices {
    param([int]$AppPort)
    Stop-NginxService
    Stop-NodeService -AppPort $AppPort
}

function Register-SystemTask {
    param(
        [string]$TaskName,
        [string]$Description,
        [string]$Execute,
        [string]$Argument,
        [string]$WorkingDirectory
    )
    $actionObj = New-ScheduledTaskAction -Execute $Execute -Argument $Argument -WorkingDirectory $WorkingDirectory
    $triggerObj = New-ScheduledTaskTrigger -AtStartup
    $principalObj = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settingsObj = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -Priority 4 `
        -RestartCount 999 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew

    Register-ScheduledTask `
        -TaskName $TaskName `
        -Description $Description `
        -Action $actionObj `
        -Trigger $triggerObj `
        -Principal $principalObj `
        -Settings $settingsObj `
        -Force | Out-Null
}

function Ensure-FirewallRule {
    param([string]$RuleName, [int]$Port)
    $null = & netsh advfirewall firewall show rule name="$RuleName" 2>&1
    if ($LASTEXITCODE -ne 0) {
        $null = & netsh advfirewall firewall add rule name="$RuleName" dir=in action=allow protocol=TCP localport=$Port 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-Host "  Added Windows Firewall rule: $RuleName (TCP $Port)." -ForegroundColor Cyan
        }
    }
}

function Remove-FirewallRule {
    param([string]$RuleName)
    $null = & netsh advfirewall firewall show rule name="$RuleName" 2>&1
    if ($LASTEXITCODE -eq 0) {
        $null = & netsh advfirewall firewall delete rule name="$RuleName" 2>&1
        if ($LASTEXITCODE -eq 0) {
            Write-Host "  Removed Windows Firewall rule: $RuleName." -ForegroundColor Cyan
        }
    }
}

function Show-NativeStatus {
    param([int]$AppPort, [hashtable]$EnvMap)
    Write-Host '=== Dummy Windows Native Status ===' -ForegroundColor Cyan
    Write-Host ('Administrator   : ' + (Test-IsAdmin))

    $pgServices = @(try { Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue } catch { })
    if ($pgServices.Count -gt 0) {
        foreach ($svc in $pgServices) {
            Write-Host ("PostgreSQL Svc  : $($svc.Name) [$($svc.Status)]")
        }
    } else {
        Write-Host 'PostgreSQL Svc  : Not installed as Windows Service (may use remote/Docker PG)'
    }

    $pgBin = Find-PgBinDir -ExplicitDir $PgBinDir -EnvMap $EnvMap
    Write-Host ('PostgreSQL Bin  : ' + $(if ($pgBin) { $pgBin } else { 'Not found' }))

    foreach ($taskName in @($NodeTaskName, $NginxTaskName)) {
        $task = try { Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch { $null }
        if ($task) {
            Write-Host ("Scheduled Task  : $taskName [$($task.State)]")
        } else {
            Write-Host ("Scheduled Task  : $taskName [Not registered]")
        }
    }

    $nodePids = @(Get-HostNodePidsOnPort -Port $AppPort)
    Write-Host ("Host node.exe   : " + $(if ($nodePids.Count -gt 0) { "Running (PID: $($nodePids -join ', '))" } else { "Not listening on port $AppPort" }))

    $nginxProcs = @(Get-Process -Name 'nginx' -ErrorAction SilentlyContinue)
    Write-Host ("Host nginx.exe  : " + $(if ($nginxProcs.Count -gt 0) { "Running ($($nginxProcs.Count) processes)" } else { 'Not running' }))

    $dockerNames = @(Get-RunningDummyDockerContainers)
    if ($dockerNames.Count -gt 0) {
        Write-Host ("Docker Running  : " + ($dockerNames -join ', ')) -ForegroundColor Yellow
    }

    foreach ($probeUrl in @("http://127.0.0.1/api/version", "http://127.0.0.1:$AppPort/api/version")) {
        try {
            $v = Invoke-LocalRest -Uri $probeUrl -TimeoutSec 2
            if ($v -and $v.PSObject.Properties['display'] -and $v.display) {
                Write-Host ("Live Endpoint   : $probeUrl -> OK ($($v.display))") -ForegroundColor Green
                break
            }
        } catch {
            # try next URL
        }
    }
}

Push-Location $RepoRoot
try {
    $envMap = Read-DotEnv -Path $EnvPath
    $appPort = 5000
    if ($envMap.ContainsKey('PORT') -and ($envMap['PORT'] -match '^\d+$')) {
        $appPort = [int]$envMap['PORT']
    }

    if ($Action -eq 'status') {
        Show-NativeStatus -AppPort $appPort -EnvMap $envMap
        return
    }

    if ($Action -eq 'stop') {
        Write-Host 'Stopping Windows native dummy services...' -ForegroundColor Cyan
        Stop-NativeServices -AppPort $appPort
        Write-Host 'Done.' -ForegroundColor Green
        return
    }

    if ($Action -eq 'uninstall') {
        Write-Host 'Stopping and unregistering Windows native scheduled tasks...' -ForegroundColor Cyan
        Stop-NativeServices -AppPort $appPort
        foreach ($taskName in @($NginxTaskName, $NodeTaskName)) {
            $task = try { Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch { $null }
            if ($task) {
                Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
                Write-Host "  Unregistered task: $taskName" -ForegroundColor Yellow
            }
        }
        Write-Host 'Uninstall complete.' -ForegroundColor Green
        return
    }

    # --- Action: deploy ---
    Write-Host '[1/7] Checking Docker container collision...' -ForegroundColor Cyan
    $runningDocker = @(Get-RunningDummyDockerContainers)
    $conflictingDocker = @($runningDocker | Where-Object { $_ -in @('dummy-app', 'dummy-nginx') })
    if ($conflictingDocker.Count -gt 0) {
        throw "Docker containers ($($conflictingDocker -join ', ')) are currently running on ports 80/5000. To switch to Windows native mode, stop them first with: docker compose stop app nginx"
    }

    Write-Host '[2/7] Checking Node.js (>= 22.13) and .env...' -ForegroundColor Cyan
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        throw 'node.exe not found in PATH. Please install Node.js v22.13+ (LTS).'
    }
    $nodeExe = $nodeCmd.Source
    $nodeVerRaw = (& $nodeExe -v).Trim()
    if ($nodeVerRaw -match '^v(\d+)\.(\d+)') {
        $maj = [int]$Matches[1]
        $min = [int]$Matches[2]
        if ($maj -lt 22 -or ($maj -eq 22 -and $min -lt 13)) {
            throw "Node.js $nodeVerRaw is too old. Requires Node.js >= v22.13.0 for built-in node:sqlite."
        }
    }
    Write-Host "  Node.js: $nodeVerRaw ($nodeExe)" -ForegroundColor Gray

    if (-not (Test-Path $EnvPath)) {
        if (-not (Test-Path $EnvExamplePath)) {
            throw 'Missing both .env and .env.example.'
        }
        $resolvedPgPass = $PgPassword
        if (-not $resolvedPgPass) {
            if ([Environment]::UserInteractive) {
                $sec = Read-Host "Enter PostgreSQL password for user '$PgUser' on ${PgHost}:${PgPort}" -AsSecureString
                $resolvedPgPass = Convert-SecureStringToPlainText -SecureValue $sec
            }
            if (-not $resolvedPgPass) {
                throw 'No .env found and no -PgPassword provided. Re-run with -PgPassword "<your_postgres_password>".'
            }
        }
        $encodedPass = [System.Uri]::EscapeDataString($resolvedPgPass)
        $authSecret = New-RandomHex -ByteCount 32
        $dbUrl = "postgresql://${PgUser}:${encodedPass}@${PgHost}:${PgPort}/${PgDb}"
        $templateRaw = Get-Content -Path $EnvExamplePath -Raw -Encoding UTF8
        [System.IO.File]::WriteAllText($EnvPath, $templateRaw, (New-Object System.Text.UTF8Encoding($false)))
        $initUpdates = [ordered]@{
            'POSTGRES_USER'      = $PgUser
            'POSTGRES_PASSWORD'  = $resolvedPgPass
            'POSTGRES_DB'        = $PgDb
            'PG_PORT'            = "$PgPort"
            'DATABASE_URL'       = $dbUrl
            'BETTER_AUTH_SECRET' = $authSecret
            'JWT_SECRET'         = $authSecret
            'AUTH_ALLOW_SIGNUP'  = 'true'
        }
        Set-DotEnvValues -Path $EnvPath -Updates $initUpdates
        Write-Host '  Created .env with generated BETTER_AUTH_SECRET and PostgreSQL DATABASE_URL.' -ForegroundColor Green
        Write-Host '  Tip: Update BETTER_AUTH_URL, PASSKEY_RP_ID, and CORS_ORIGINS in .env for your production domain.' -ForegroundColor Yellow
        $envMap = Read-DotEnv -Path $EnvPath
    } else {
        Write-Host '  Found existing .env; checking required PostgreSQL / Better Auth keys...' -ForegroundColor Gray
        $envMap = Read-DotEnv -Path $EnvPath
        $updates = [ordered]@{}

        $rawDbUrl = ''
        if ($envMap.ContainsKey('AUTH_DATABASE_URL') -and $envMap['AUTH_DATABASE_URL']) {
            $rawDbUrl = $envMap['AUTH_DATABASE_URL']
        } elseif ($envMap.ContainsKey('DATABASE_URL') -and $envMap['DATABASE_URL']) {
            $rawDbUrl = $envMap['DATABASE_URL']
        }

        $needDbSetup = ($PSBoundParameters.ContainsKey('PgPassword') -and [bool]$PgPassword) `
            -or (-not $rawDbUrl) `
            -or ($rawDbUrl -match 'replace_with_') `
            -or ($null -eq (Parse-DatabaseUrl -Url $rawDbUrl))

        if ($needDbSetup) {
            $resolvedPgPass = $PgPassword
            if (-not $resolvedPgPass) {
                if ([Environment]::UserInteractive) {
                    $sec = Read-Host "Enter PostgreSQL password for user '$PgUser' on ${PgHost}:${PgPort}" -AsSecureString
                    $resolvedPgPass = Convert-SecureStringToPlainText -SecureValue $sec
                }
                if (-not $resolvedPgPass) {
                    throw 'Existing .env is missing a valid DATABASE_URL and no -PgPassword was provided. Re-run with -PgPassword "<your_postgres_password>".'
                }
            }
            $encodedPass = [System.Uri]::EscapeDataString($resolvedPgPass)
            $dbUrl = "postgresql://${PgUser}:${encodedPass}@${PgHost}:${PgPort}/${PgDb}"
            $updates['POSTGRES_USER'] = $PgUser
            $updates['POSTGRES_PASSWORD'] = $resolvedPgPass
            $updates['POSTGRES_DB'] = $PgDb
            $updates['PG_PORT'] = "$PgPort"
            $updates['DATABASE_URL'] = $dbUrl
            if ($envMap.ContainsKey('AUTH_DATABASE_URL')) {
                $updates['AUTH_DATABASE_URL'] = $dbUrl
            }
        }

        $existingAuthSecret = if ($envMap.ContainsKey('BETTER_AUTH_SECRET')) { $envMap['BETTER_AUTH_SECRET'] } else { '' }
        $existingJwtSecret = if ($envMap.ContainsKey('JWT_SECRET')) { $envMap['JWT_SECRET'] } else { '' }
        if ((-not $existingAuthSecret) -or ($existingAuthSecret.Length -lt 16) -or ($existingAuthSecret -match 'replace_with_')) {
            $newSecret = New-RandomHex -ByteCount 32
            $updates['BETTER_AUTH_SECRET'] = $newSecret
            if ((-not $existingJwtSecret) -or ($existingJwtSecret.Length -lt 16) -or ($existingJwtSecret -match 'replace_with_')) {
                $updates['JWT_SECRET'] = $newSecret
            }
        }

        if (-not $envMap.ContainsKey('AUTH_ALLOW_SIGNUP')) {
            $updates['AUTH_ALLOW_SIGNUP'] = 'true'
        }

        if ($updates.Count -gt 0) {
            Set-DotEnvValues -Path $EnvPath -Updates $updates
            Write-Host '  Updated existing .env with missing PostgreSQL / Better Auth settings.' -ForegroundColor Green
            $envMap = Read-DotEnv -Path $EnvPath
        } else {
            Write-Host '  Existing .env is complete.' -ForegroundColor Gray
        }
    }

    if ($envMap.ContainsKey('PORT') -and ($envMap['PORT'] -match '^\d+$')) {
        $appPort = [int]$envMap['PORT']
    }
    $dbUrlValue = ''
    if ($envMap.ContainsKey('AUTH_DATABASE_URL') -and $envMap['AUTH_DATABASE_URL']) {
        $dbUrlValue = $envMap['AUTH_DATABASE_URL']
    } elseif ($envMap.ContainsKey('DATABASE_URL') -and $envMap['DATABASE_URL']) {
        $dbUrlValue = $envMap['DATABASE_URL']
    }
    $dbInfo = Parse-DatabaseUrl -Url $dbUrlValue
    if (-not $dbInfo) {
        throw 'Invalid or missing DATABASE_URL in .env.'
    }

    Write-Host "[3/7] Checking PostgreSQL ($($dbInfo.Host):$($dbInfo.Port) / $($dbInfo.Database))..." -ForegroundColor Cyan
    $pgServices = @(try { Get-Service -Name 'postgresql*' -ErrorAction SilentlyContinue } catch { })
    foreach ($svc in $pgServices) {
        if ($svc.Status -ne 'Running') {
            Write-Host "  Starting Windows service $($svc.Name)..." -ForegroundColor Yellow
            Start-Service -Name $svc.Name
        }
    }

    $pgBin = Find-PgBinDir -ExplicitDir $PgBinDir -EnvMap $envMap
    if ($pgBin) {
        $psqlExe = Join-Path $pgBin 'psql.exe'
        $prevPgPass = $env:PGPASSWORD
        $env:PGPASSWORD = $dbInfo.Password
        try {
            $pingOut = & $psqlExe -h $dbInfo.Host -p $dbInfo.Port -U $dbInfo.User -d postgres -tAc 'SELECT 1' 2>&1
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to connect to PostgreSQL at $($dbInfo.Host):$($dbInfo.Port) as $($dbInfo.User): $pingOut`nTip: To update the PostgreSQL password in .env, re-run: .\deploy\deploy-win-native.ps1 -PgPassword `"<password>`""
            }
            $escapedDb = $dbInfo.Database.Replace("'", "''")
            $exists = (& $psqlExe -h $dbInfo.Host -p $dbInfo.Port -U $dbInfo.User -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$escapedDb'" 2>&1)
            if (($exists -join '').Trim() -ne '1') {
                Write-Host "  Creating PostgreSQL database '$($dbInfo.Database)'..." -ForegroundColor Yellow
                $quotedDb = '"' + $dbInfo.Database.Replace('"', '""') + '"'
                $createOut = & $psqlExe -h $dbInfo.Host -p $dbInfo.Port -U $dbInfo.User -d postgres -c "CREATE DATABASE $quotedDb ENCODING 'UTF8';" 2>&1
                if ($LASTEXITCODE -ne 0) {
                    throw "Failed to create database '$($dbInfo.Database)': $createOut"
                }
                Write-Host "  Database '$($dbInfo.Database)' created." -ForegroundColor Green
            } else {
                Write-Host "  PostgreSQL database '$($dbInfo.Database)' is ready." -ForegroundColor Gray
            }
        } finally {
            $env:PGPASSWORD = $prevPgPass
        }
    } else {
        Write-Host '  psql.exe not found locally; verifying TCP reachability to PostgreSQL...' -ForegroundColor Gray
        if (-not (Test-TcpPortOpen -TargetHost $dbInfo.Host -TargetPort $dbInfo.Port)) {
            throw "Cannot reach PostgreSQL at $($dbInfo.Host):$($dbInfo.Port). Please install/start PostgreSQL first."
        }
    }

    Write-Host '[4/7] Updating source and dependencies...' -ForegroundColor Cyan
    if ($Pull) {
        $scriptHashBefore = (Get-FileHash -Path $PSCommandPath -Algorithm SHA256).Hash
        & git pull --ff-only
        if ($LASTEXITCODE -ne 0) {
            throw 'git pull failed. Please resolve local changes first.'
        }
        $scriptHashAfter = (Get-FileHash -Path $PSCommandPath -Algorithm SHA256).Hash
        if ($scriptHashAfter -ne $scriptHashBefore) {
            Write-Host '  deploy-win-native.ps1 updated by git pull; re-launching updated script...' -ForegroundColor Yellow
            $relaunchParams = @{}
            foreach ($key in $PSBoundParameters.Keys) {
                if ($key -ne 'Pull') {
                    $relaunchParams[$key] = $PSBoundParameters[$key]
                }
            }
            & $PSCommandPath @relaunchParams
            return
        }
    } else {
        Write-Host '  Skipping git pull (pass -Pull to auto-pull).' -ForegroundColor Gray
    }

    $clientBundle = Join-Path $RepoRoot 'public\js\auth-client.js'
    $depsStampPath = Join-Path $RepoRoot 'node_modules\.dummy-deps.sha256'
    $depsHash = Get-DepsHash
    $hasClientBundle = Test-Path $clientBundle
    $depsUpToDate = $false

    if (-not $ForceNpm -and $hasClientBundle -and (Test-Path (Join-Path $RepoRoot 'node_modules'))) {
        if ((Test-Path $depsStampPath) -and (([string](Get-Content -Path $depsStampPath -Raw -Encoding UTF8)).Trim() -eq $depsHash) -and (Test-Path (Join-Path $RepoRoot 'node_modules\.package-lock.json'))) {
            $depsUpToDate = $true
        } elseif (Test-ProdDepsInstalled -NodeExe $nodeExe) {
            $depsUpToDate = $true
            [System.IO.File]::WriteAllText($depsStampPath, $depsHash, (New-Object System.Text.UTF8Encoding($false)))
        }
    }

    if ($depsUpToDate) {
        Write-Host '  Dependencies unchanged; skipping npm install (pass -ForceNpm to force).' -ForegroundColor Gray
    } else {
        # Stop running Node before npm ci/install to avoid Windows file locks inside node_modules
        Stop-NodeService -AppPort $appPort

        $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
        if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
        if (-not $npmCmd) { throw 'npm not found in PATH.' }
        if ($hasClientBundle) {
            if (-not $ForceNpm -and (Test-Path (Join-Path $RepoRoot 'node_modules'))) {
                Write-Host '  Updating production dependencies incrementally (npm install --omit=dev)...' -ForegroundColor Gray
                & $npmCmd.Source install --omit=dev --no-audit --no-fund --prefer-offline
                if ($LASTEXITCODE -ne 0) {
                    & $npmCmd.Source ci --omit=dev --no-audit --no-fund --prefer-offline
                    if ($LASTEXITCODE -ne 0) { throw 'npm install/ci failed.' }
                }
            } else {
                Write-Host '  Installing production dependencies (npm ci --omit=dev)...' -ForegroundColor Gray
                & $npmCmd.Source ci --omit=dev --no-audit --no-fund --prefer-offline
                if ($LASTEXITCODE -ne 0) {
                    & $npmCmd.Source install --omit=dev --no-audit --no-fund --prefer-offline
                    if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
                }
            }
        } else {
            & $npmCmd.Source ci --no-audit --no-fund --prefer-offline
            if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
            & $npmCmd.Source run build:client
            if ($LASTEXITCODE -ne 0) { throw 'npm run build:client failed.' }
        }
        if (Test-Path (Join-Path $RepoRoot 'node_modules')) {
            [System.IO.File]::WriteAllText($depsStampPath, $depsHash, (New-Object System.Text.UTF8Encoding($false)))
        }
    }

    Write-Host "[5/7] Starting Node.js backend on port $appPort..." -ForegroundColor Cyan
    $isAdmin = Test-IsAdmin
    $nodeStartTime = Get-Date
    Stop-NodeService -AppPort $appPort

    if ($isAdmin) {
        Register-SystemTask `
            -TaskName $NodeTaskName `
            -Description 'Dummy Node.js Express + Better Auth service (auto-start at boot, auto-restart on crash)' `
            -Execute $nodeExe `
            -Argument 'app.js' `
            -WorkingDirectory $RepoRoot
        Start-ScheduledTask -TaskName $NodeTaskName
        Start-Sleep -Milliseconds 600
        $startedTask = try { Get-ScheduledTask -TaskName $NodeTaskName -ErrorAction SilentlyContinue } catch { $null }
        if ($startedTask -and $startedTask.State -ne 'Running' -and @(Get-HostNodePidsOnPort -Port $appPort).Count -eq 0) {
            Start-ScheduledTask -TaskName $NodeTaskName
        }
        Remove-FirewallRule -RuleName "Dummy Node (TCP-In $appPort)"
        Ensure-FirewallRule -RuleName 'Dummy Web HTTP (TCP-In 80)' -Port 80
        Ensure-FirewallRule -RuleName 'Dummy Web HTTPS (TCP-In 443)' -Port 443
        Write-Host "  Registered & started boot-persistent task '$NodeTaskName' (SYSTEM, hidden)." -ForegroundColor Green
    } else {
        Start-Process -FilePath $nodeExe -ArgumentList 'app.js' -WorkingDirectory $RepoRoot -WindowStyle Hidden
        Write-Host '  Started hidden background node.exe (run as Administrator to enable boot auto-start & crash auto-restart).' -ForegroundColor Yellow
    }

    Write-Host '[6/7] Checking and starting host deploy/nginx/nginx.exe...' -ForegroundColor Cyan
    $nginxActive = $false
    if (Test-Path $NginxExe) {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $testOut = & $NginxExe -p $NginxDir -c conf/nginx.conf -t 2>&1
            $testExit = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $prevEap
        }
        if ($testExit -ne 0) {
            throw "Nginx config validation failed: $testOut"
        }
        if ($isAdmin) {
            Register-SystemTask `
                -TaskName $NginxTaskName `
                -Description 'Dummy Nginx reverse proxy on port 80/443 (auto-start at boot)' `
                -Execute $NginxExe `
                -Argument "-p `"$NginxDir`" -c conf/nginx.conf" `
                -WorkingDirectory $NginxDir
        }
        $runningNginx = @(Get-Process -Name 'nginx' -ErrorAction SilentlyContinue)
        if ($runningNginx.Count -gt 0) {
            $reloaded = $false
            $nginxTask = if ($isAdmin) { try { Get-ScheduledTask -TaskName $NginxTaskName -ErrorAction SilentlyContinue } catch { $null } } else { $null }
            # nginx started by SYSTEM scheduled task rejects Administrator's OpenEvent("Global\ngx_reload_*") with Access Denied
            if (-not ($nginxTask -and $nginxTask.State -eq 'Running')) {
                $prevEap = $ErrorActionPreference
                $ErrorActionPreference = 'Continue'
                try {
                    $null = & $NginxExe -p $NginxDir -c conf/nginx.conf -s reload 2>&1
                    if ($LASTEXITCODE -eq 0) { $reloaded = $true }
                } finally {
                    $ErrorActionPreference = $prevEap
                }
            }
            if ($reloaded) {
                Write-Host '  Reloaded running host nginx.exe.' -ForegroundColor Green
            } else {
                Stop-NginxService
                if ($isAdmin) {
                    Start-ScheduledTask -TaskName $NginxTaskName
                    Write-Host "  Restarted boot-persistent task '$NginxTaskName' to apply Nginx config." -ForegroundColor Green
                } else {
                    Start-Process -FilePath $NginxExe -ArgumentList "-p `"$NginxDir`" -c conf/nginx.conf" -WorkingDirectory $NginxDir -WindowStyle Hidden
                    Write-Host '  Restarted hidden background nginx.exe.' -ForegroundColor Green
                }
            }
        } elseif ($isAdmin) {
            $pidFile = Join-Path $NginxDir 'logs\nginx.pid'
            if (Test-Path $pidFile) {
                Remove-Item -Path $pidFile -Force -ErrorAction SilentlyContinue
            }
            Start-ScheduledTask -TaskName $NginxTaskName
            Write-Host "  Registered & started boot-persistent task '$NginxTaskName'." -ForegroundColor Green
        } else {
            Start-Process -FilePath $NginxExe -ArgumentList "-p `"$NginxDir`" -c conf/nginx.conf" -WorkingDirectory $NginxDir -WindowStyle Hidden
            Write-Host '  Started hidden background nginx.exe.' -ForegroundColor Green
        }
        $nginxActive = $true
    } else {
        Write-Host "  deploy/nginx/nginx.exe not found (skipping Nginx; app will be served directly on port $appPort)." -ForegroundColor Yellow
    }

    Write-Host '[7/7] Verifying health endpoints...' -ForegroundColor Cyan
    $deadline = (Get-Date).AddSeconds($HealthTimeoutSec)
    $versionResp = $null
    $healthy = $false
    $lastStage = ''
    $lastError = ''

    while ((Get-Date) -lt $deadline) {
        try {
            $lastStage = "http://127.0.0.1:$appPort/api/version"
            $v = Invoke-LocalRest -Uri $lastStage -TimeoutSec 3
            $lastStage = "http://127.0.0.1:$appPort/api/auth/jwks"
            $j = Invoke-LocalRest -Uri $lastStage -TimeoutSec 3
            if ($null -ne $v -and $null -ne $j) {
                if ($nginxActive) {
                    $lastStage = 'http://127.0.0.1/api/version'
                    $null = Invoke-LocalRest -Uri $lastStage -TimeoutSec 3
                }
                $versionResp = $v
                $healthy = $true
                break
            }
            $lastError = 'Endpoint returned empty body'
        } catch {
            $lastError = $_.Exception.Message
            Start-Sleep -Seconds 1
        }
    }

    if (-not $healthy) {
        $diagLines = New-Object System.Collections.Generic.List[string]
        if ($lastStage) {
            $diagLines.Add("Last failed check: $lastStage ($lastError)")
        }
        $nodePidsNow = @(Get-HostNodePidsOnPort -Port $appPort)
        $diagLines.Add("Port $appPort node.exe PIDs: $(if ($nodePidsNow.Count -gt 0) { $nodePidsNow -join ', ' } else { 'none' })")
        if ($isAdmin) {
            $taskNow = try { Get-ScheduledTask -TaskName $NodeTaskName -ErrorAction SilentlyContinue } catch { $null }
            $taskInfo = try { Get-ScheduledTaskInfo -TaskName $NodeTaskName -ErrorAction SilentlyContinue } catch { $null }
            if ($taskNow -and $taskInfo) {
                $diagLines.Add("Task '$NodeTaskName': State=$($taskNow.State), LastTaskResult=$($taskInfo.LastTaskResult), LastRunTime=$($taskInfo.LastRunTime)")
            }
        }
        $startupErrLog = Join-Path $RepoRoot 'logs\startup-error.log'
        if ((Test-Path $startupErrLog) -and ((Get-Item $startupErrLog).LastWriteTime -ge $nodeStartTime.AddSeconds(-5))) {
            $tailText = (Get-Content -Path $startupErrLog -Tail 20 -Encoding UTF8) -join "`n"
            if ($tailText) {
                $diagLines.Add("Recent logs/startup-error.log:`n$tailText")
            }
        }
        throw ("Timed out waiting for service health ($lastStage).`n" + ($diagLines -join "`n"))
    }

    $localBase = if ($nginxActive) { 'http://localhost' } else { "http://localhost:$appPort" }
    Write-Host ''
    Write-Host '=== Windows Native Deployment Successful ===' -ForegroundColor Green
    if ($versionResp -and $versionResp.PSObject.Properties['display'] -and $versionResp.display) {
        Write-Host ('Service Version : ' + $versionResp.display) -ForegroundColor Green
    }
    Write-Host "App Store       : $localBase/apps" -ForegroundColor Green
    Write-Host "Web Admin/Login : $localBase/admin" -ForegroundColor Green
    Write-Host "Account Center  : $localBase/account" -ForegroundColor Green
    Write-Host "Device Auth     : $localBase/device" -ForegroundColor Green
    if ($isAdmin) {
        Write-Host "Auto-Start      : Enabled via Windows Task Scheduler ($NodeTaskName)" -ForegroundColor Green
    }
} finally {
    Pop-Location
}
