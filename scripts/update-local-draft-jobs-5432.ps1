<#
One-command local setup for asynchronous Maintenance Request draft regeneration.
Targets only PostgreSQL 16 at 127.0.0.1:5432/seefixdb. Backs up first, applies
the single additive migration, then checks the API and Agent backends.

Run in PowerShell 5.1 or newer:
  cd C:\Development\seefixmanagement\seefix-api
  .\scripts\update-local-draft-jobs-5432.ps1
#>
$ErrorActionPreference = 'Stop'
$pgBin = 'C:\Program Files\PostgreSQL\16\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgDump = Join-Path $pgBin 'pg_dump.exe'
$apiRoot = Split-Path -Parent $PSScriptRoot
$workspace = Split-Path -Parent $apiRoot
$agentRoot = Join-Path $workspace 'seefix-agents'
$agentPython = Join-Path $agentRoot '.venv\Scripts\python.exe'
$migration = Join-Path $apiRoot 'db\migrations\2026-11-29-maintenance-request-draft-jobs.sql'
$backupDir = Join-Path $workspace 'seefix-db'

foreach ($file in @($psql, $pgDump, $agentPython, $migration)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file is missing: $file" }
}
if (-not (Test-Path -LiteralPath $backupDir -PathType Container)) {
  throw "Backup directory is missing: $backupDir"
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
  throw 'npm.cmd is not available. Install Node.js before running backend checks.'
}

$oldPassword = [Environment]::GetEnvironmentVariable('PGPASSWORD', 'Process')
$oldUrl = [Environment]::GetEnvironmentVariable('DATABASE_URL', 'Process')
$oldApiSsl = [Environment]::GetEnvironmentVariable('DATABASE_SSLMODE', 'Process')
$oldAgentSsl = [Environment]::GetEnvironmentVariable('SEEFIX_DATABASE_SSLMODE', 'Process')
$passwordPointer = [IntPtr]::Zero
$plainPassword = $null

try {
  if ([string]::IsNullOrEmpty($oldPassword)) {
    $securePassword = Read-Host 'Password for local postgres on port 5432' -AsSecureString
    if ($securePassword.Length -eq 0) { throw 'No password entered.' }
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    $env:PGPASSWORD = $plainPassword
  } else {
    $plainPassword = $oldPassword
  }

  $version = & $psql -X -w -At -h 127.0.0.1 -p 5432 -U postgres -d seefixdb -c 'SHOW server_version_num;'
  if ($LASTEXITCODE -ne 0) { throw 'Could not connect to local seefixdb on port 5432. No migration was applied.' }
  if ([int]$version -lt 160000 -or [int]$version -ge 170000) {
    throw "Expected PostgreSQL 16; server_version_num=$version. No migration was applied."
  }
  Write-Host 'Confirmed local PostgreSQL 16 at 127.0.0.1:5432/seefixdb.'

  $backup = Join-Path $backupDir ("seefixdb-pre-draft-jobs-{0}.dump" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Write-Host "Creating backup: $backup"
  & $pgDump -w -h 127.0.0.1 -p 5432 -U postgres -d seefixdb -Fc -f $backup
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $backup -PathType Leaf) -or (Get-Item -LiteralPath $backup).Length -eq 0) {
    throw 'Backup failed. No migration was applied.'
  }

  Write-Host 'Applying the draft-job migration (safe to run again)...'
  & $psql -X -v ON_ERROR_STOP=1 -w -h 127.0.0.1 -p 5432 -U postgres -d seefixdb -f $migration
  if ($LASTEXITCODE -ne 0) { throw "Migration failed. Restore from backup if needed: $backup" }

  # Child processes inherit these process-only settings. Existing .env files
  # cannot redirect these checks to a hosted or different local database.
  $encoded = [Uri]::EscapeDataString($plainPassword)
  $env:DATABASE_URL = "postgresql://postgres:${encoded}@127.0.0.1:5432/seefixdb"
  $env:DATABASE_SSLMODE = 'disable'
  $env:SEEFIX_DATABASE_SSLMODE = 'disable'

  Push-Location $apiRoot
  try {
    Write-Host 'Checking API syntax and database contract...'
    & npm.cmd run check
    if ($LASTEXITCODE -ne 0) { throw 'API syntax check failed.' }
    & npm.cmd run verify:db
    if ($LASTEXITCODE -ne 0) { throw 'API database contract check failed.' }
    Write-Host 'Running API tests...'
    & npm.cmd test
    if ($LASTEXITCODE -ne 0) { throw 'API tests failed.' }
  } finally { Pop-Location }

  Push-Location $agentRoot
  try {
    Write-Host 'Checking Agent database contract and tests...'
    & $agentPython scripts/verify_database_contract.py
    if ($LASTEXITCODE -ne 0) { throw 'Agent database contract check failed.' }
    & $agentPython -m unittest discover -s tests -q
    if ($LASTEXITCODE -ne 0) { throw 'Agent tests failed.' }
  } finally { Pop-Location }

  Write-Host 'PASS: Local DB migration, API checks, and Agent checks completed.'
  Write-Host "Backup: $backup"
  Write-Host 'The Node SeefixWorker has no changes for this feature.'
} finally {
  $plainPassword = $null
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  foreach ($item in @(
    @('PGPASSWORD', $oldPassword),
    @('DATABASE_URL', $oldUrl),
    @('DATABASE_SSLMODE', $oldApiSsl),
    @('SEEFIX_DATABASE_SSLMODE', $oldAgentSsl)
  )) {
    if ($null -eq $item[1]) { Remove-Item "Env:$($item[0])" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($item[0], $item[1], 'Process') }
  }
}
