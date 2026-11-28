<#
Applies the six existing migrations missing from the old local database.
The order was rehearsed against a restore of seefix-dbo-2026-11-26.sql and
compared with prod-backup-20261017-000107.dump plus the later map migration.

Plan only:
  .\scripts\upgrade-local-backend-schema.ps1

Apply to the local database after setting PGPASSWORD in this shell:
  .\scripts\upgrade-local-backend-schema.ps1 -Apply

Each migration commits separately. A failed run leaves earlier migrations in
place; correct the error and rerun. A full pre-upgrade archive is made first.
#>
param(
  [string]$HostName = '127.0.0.1',
  [int]$Port = 5432,
  [string]$Database = 'seefixdb',
  [string]$Username = 'postgres',
  [string]$PgBin = 'C:\Program Files\PostgreSQL\16\bin',
  [string]$BackupDirectory = '',
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$apiRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$workspaceRoot = Split-Path $apiRoot -Parent
$migrationRoot = Join-Path $apiRoot 'db\migrations'
if (-not $BackupDirectory) { $BackupDirectory = Join-Path $workspaceRoot 'seefix-db' }

if ($HostName -notin @('127.0.0.1', 'localhost', '::1')) {
  throw 'This upgrade script accepts only a local PostgreSQL host.'
}
if (-not $Database -or -not $Username -or $Port -lt 1 -or $Port -gt 65535) {
  throw 'Supply a valid database, username, and port.'
}

$migrations = @(
  '2026-10-14-report-client-id.sql',
  '2026-10-16-v2-cache-domain-versions.sql',
  '2026-10-16-v2-rate-limits.sql',
  '2026-10-16-v2-search-buildings.sql',
  '2026-10-16-v2-workflow-assistant.sql',
  '2026-10-17-report-map-location.sql'
)
foreach ($name in $migrations) {
  if (-not (Test-Path -LiteralPath (Join-Path $migrationRoot $name) -PathType Leaf)) {
    throw "Missing migration: $name"
  }
}

Write-Output "Target: $HostName`:$Port/$Database"
Write-Output 'Migration order:'
$migrations | ForEach-Object { Write-Output "  $_" }
if (-not $Apply) {
  Write-Output 'Plan only. Run with -Apply to back up and upgrade this local database.'
  return
}

if (-not $env:PGPASSWORD) { throw 'Set PGPASSWORD in this shell before using -Apply.' }
$psql = Join-Path $PgBin 'psql.exe'
$pgDump = Join-Path $PgBin 'pg_dump.exe'
$preflightSql = Join-Path $PSScriptRoot 'preflight-local-schema.sql'
if (-not (Test-Path -LiteralPath $psql -PathType Leaf) -or -not (Test-Path -LiteralPath $pgDump -PathType Leaf)) {
  throw "psql.exe and pg_dump.exe are required in $PgBin"
}
if (-not (Test-Path -LiteralPath $preflightSql -PathType Leaf)) {
  throw "Preflight SQL was not found at $preflightSql"
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js is required for the final schema verification.'
}

$preflight = & $psql -X -w -v ON_ERROR_STOP=1 -h $HostName -p $Port -U $Username -d $Database -At `
  -f $preflightSql
if ($LASTEXITCODE -ne 0) { throw 'Could not connect to the target database. No migration was applied.' }
if ($preflight -ne "$Database|t") {
  throw "Expected dbo.Reports in $Database; preflight returned [$preflight]. No migration was applied."
}

New-Item -ItemType Directory -Path $BackupDirectory -Force | Out-Null
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss')
$backup = Join-Path $BackupDirectory "$Database-pre-backend-upgrade-$stamp.dump"
if (Test-Path -LiteralPath $backup) { throw "Backup path already exists: $backup" }
Write-Output "Creating backup: $backup"
& $pgDump -w -Fc -h $HostName -p $Port -U $Username -d $Database -f $backup
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $backup) -or (Get-Item -LiteralPath $backup).Length -eq 0) {
  throw 'Backup failed. No migration was applied.'
}

foreach ($name in $migrations) {
  Write-Output "Applying: $name"
  & $psql -X -w -q -v ON_ERROR_STOP=1 -h $HostName -p $Port -U $Username -d $Database `
    -f (Join-Path $migrationRoot $name)
  if ($LASTEXITCODE -ne 0) {
    throw "Migration failed: $name. Earlier files may have committed. Backup: $backup"
  }
}

$oldPgHost = $env:PGHOST
$oldPgPort = $env:PGPORT
$oldPgUser = $env:PGUSER
$oldPgDatabase = $env:PGDATABASE
try {
  $env:PGHOST = $HostName
  $env:PGPORT = [string]$Port
  $env:PGUSER = $Username
  $env:PGDATABASE = $Database
  & node (Join-Path $PSScriptRoot 'verify-backend-schema.js')
  if ($LASTEXITCODE -ne 0) { throw "Schema verification failed. Backup: $backup" }
} finally {
  $env:PGHOST = $oldPgHost
  $env:PGPORT = $oldPgPort
  $env:PGUSER = $oldPgUser
  $env:PGDATABASE = $oldPgDatabase
}
Write-Output "Upgrade complete. Backup: $backup"
