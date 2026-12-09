<#
.SYNOPSIS
    Backup PostgreSQL database from the dummy-pg Docker container to .\backups\.
.DESCRIPTION
    Uses `pg_dump -Fc -f` inside the container + `docker cp` so binary output is never corrupted
    by PowerShell redirection encoding on Windows PowerShell 5.1 / 7.
.EXAMPLE
    .\deploy\backup-pg.ps1
    .\deploy\backup-pg.ps1 -KeepDays 30
#>
[CmdletBinding()]
param(
    [int]$KeepDays = 14,
    [string]$ContainerName = 'dummy-pg'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$EnvPath = Join-Path $RepoRoot '.env'
$BackupDir = Join-Path $RepoRoot 'backups'

$pgUser = 'dummy'
$pgDb = 'dummy'

if (Test-Path $EnvPath) {
    foreach ($line in Get-Content -Path $EnvPath -Encoding UTF8) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
        $idx = $trimmed.IndexOf('=')
        if ($idx -gt 0) {
            $k = $trimmed.Substring(0, $idx).Trim()
            $v = $trimmed.Substring($idx + 1).Trim()
            if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
                $v = $v.Substring(1, $v.Length - 2)
            }
            if ($k -eq 'POSTGRES_USER' -and $v) { $pgUser = $v }
            if ($k -eq 'POSTGRES_DB' -and $v) { $pgDb = $v }
        }
    }
}

if (-not (Test-Path $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir | Out-Null
}

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmmss'
$fileName = "dummy_pg_$stamp.dump"
$localPath = Join-Path $BackupDir $fileName
$containerTmp = "/tmp/$fileName"

Write-Host "Dumping PostgreSQL ($pgDb as $pgUser) from container $ContainerName..." -ForegroundColor Cyan
& docker exec $ContainerName pg_dump -U $pgUser -Fc -f $containerTmp $pgDb
if ($LASTEXITCODE -ne 0) {
    throw "pg_dump failed inside container $ContainerName."
}

try {
    & docker cp "${ContainerName}:${containerTmp}" $localPath
    if ($LASTEXITCODE -ne 0) {
        throw "docker cp failed copying $containerTmp."
    }
} finally {
    & docker exec $ContainerName rm -f $containerTmp | Out-Null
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
