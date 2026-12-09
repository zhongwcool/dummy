<#
.SYNOPSIS
    Backup native Windows PostgreSQL database to .\backups\ using pg_dump.exe.
.DESCRIPTION
    Auto-discovers pg_dump.exe (PATH, Windows PostgreSQL service PathName, or C:\Program Files\PostgreSQL\*\bin),
    reads DATABASE_URL from .env, writes a binary custom-format .dump archive, and prunes old backups.
    Pass -RegisterDailyTask (as Administrator) to register a daily 03:00 AM Windows Scheduled Task.
.EXAMPLE
    .\deploy\backup-pg-native.ps1
    .\deploy\backup-pg-native.ps1 -KeepDays 30
    .\deploy\backup-pg-native.ps1 -RegisterDailyTask
#>
[CmdletBinding()]
param(
    [int]$KeepDays = 14,
    [string]$PgBinDir = '',
    [switch]$RegisterDailyTask
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvPath = Join-Path $RepoRoot '.env'
$BackupDir = Join-Path $RepoRoot 'backups'
$TaskName = 'Dummy-PG-Backup'

function Read-DotEnv {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) { return $map }
    foreach ($line in Get-Content -Path $Path -Encoding UTF8) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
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

function Find-PgDumpExe {
    param([string]$ExplicitDir, [hashtable]$EnvMap)

    $candidates = New-Object System.Collections.Generic.List[string]
    if ($ExplicitDir) { $candidates.Add($ExplicitDir) }
    if ($EnvMap -and $EnvMap.ContainsKey('PG_BIN_DIR') -and $EnvMap['PG_BIN_DIR']) {
        $candidates.Add($EnvMap['PG_BIN_DIR'])
    }

    $cmd = Get-Command pg_dump.exe -ErrorAction SilentlyContinue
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
        $exe = Join-Path $dir 'pg_dump.exe'
        if ($dir -and (Test-Path $exe)) {
            return $exe
        }
    }
    return $null
}

if ($RegisterDailyTask) {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Please run in Administrator PowerShell to register the daily scheduled backup task.'
    }
    $scriptPath = Join-Path $PSScriptRoot 'backup-pg-native.ps1'
    $actionObj = New-ScheduledTaskAction `
        -Execute 'powershell.exe' `
        -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -KeepDays $KeepDays" `
        -WorkingDirectory $RepoRoot
    $triggerObj = New-ScheduledTaskTrigger -Daily -At '03:00'
    $principalObj = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settingsObj = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask `
        -TaskName $TaskName `
        -Description 'Daily 03:00 PostgreSQL backup for dummy' `
        -Action $actionObj `
        -Trigger $triggerObj `
        -Principal $principalObj `
        -Settings $settingsObj `
        -Force | Out-Null
    Write-Host "Registered daily 03:00 AM backup task '$TaskName' (keep $KeepDays days)." -ForegroundColor Green
    return
}

$envMap = Read-DotEnv -Path $EnvPath
$dbUrl = ''
if ($envMap.ContainsKey('AUTH_DATABASE_URL') -and $envMap['AUTH_DATABASE_URL']) {
    $dbUrl = $envMap['AUTH_DATABASE_URL']
} elseif ($envMap.ContainsKey('DATABASE_URL') -and $envMap['DATABASE_URL']) {
    $dbUrl = $envMap['DATABASE_URL']
}
$dbInfo = Parse-DatabaseUrl -Url $dbUrl
if (-not $dbInfo) {
    throw 'Missing or invalid DATABASE_URL in .env.'
}

$pgDumpExe = Find-PgDumpExe -ExplicitDir $PgBinDir -EnvMap $envMap
if (-not $pgDumpExe) {
    throw 'pg_dump.exe not found. Install PostgreSQL or pass -PgBinDir "C:\Program Files\PostgreSQL\17\bin".'
}

if (-not (Test-Path $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir | Out-Null
}

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$localPath = Join-Path $BackupDir "dummy_pg_$stamp.dump"

Write-Host "Dumping PostgreSQL ($($dbInfo.Database) at $($dbInfo.Host):$($dbInfo.Port))..." -ForegroundColor Cyan
$prevPass = $env:PGPASSWORD
$env:PGPASSWORD = $dbInfo.Password
try {
    & $pgDumpExe -h $dbInfo.Host -p $dbInfo.Port -U $dbInfo.User -Fc -f $localPath $dbInfo.Database
    if ($LASTEXITCODE -ne 0) {
        throw 'pg_dump.exe exited with non-zero status.'
    }
} finally {
    $env:PGPASSWORD = $prevPass
}

$fileInfo = Get-Item $localPath
if ($fileInfo.Length -le 0) {
    throw "Backup file $localPath is empty."
}

$cutoff = (Get-Date).AddDays(-$KeepDays)
$pruned = Get-ChildItem -Path $BackupDir -Filter 'dummy_pg_*.dump' | Where-Object { $_.LastWriteTime -lt $cutoff }
foreach ($old in $pruned) {
    Remove-Item -Path $old.FullName -Force
}

Write-Host "Backup saved: $localPath ($($fileInfo.Length) bytes)" -ForegroundColor Green
