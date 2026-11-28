<#
One-command local schema upgrade for PostgreSQL 16 on 127.0.0.1:5432.
Keeps the existing seefixdb rows. Creates a full backup before applying the
six existing migrations, then checks the complete backend schema contract.

Run from seefix-api:
  .\scripts\upgrade-seefixdb-5432.ps1
#>
$ErrorActionPreference = 'Stop'
$pgBin = 'C:\Program Files\PostgreSQL\16\bin'
$psql = Join-Path $pgBin 'psql.exe'
$upgrade = Join-Path $PSScriptRoot 'upgrade-local-backend-schema.ps1'
if (-not (Test-Path -LiteralPath $psql -PathType Leaf)) {
  throw "PostgreSQL 16 psql.exe was not found at $psql"
}
if (-not (Test-Path -LiteralPath $upgrade -PathType Leaf)) {
  throw "Upgrade script was not found at $upgrade"
}

$oldPassword = [Environment]::GetEnvironmentVariable('PGPASSWORD', 'Process')
$passwordPointer = [IntPtr]::Zero
try {
  $securePassword = Read-Host 'Password for local postgres on port 5432' -AsSecureString
  if ($securePassword.Length -eq 0) { throw 'No password entered.' }
  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)

  $versionNumber = & $psql -X -w -At -h 127.0.0.1 -p 5432 -U postgres -d seefixdb `
    -c 'SHOW server_version_num;'
  if ($LASTEXITCODE -ne 0) { throw 'Could not connect to seefixdb on port 5432.' }
  if ([int]$versionNumber -lt 160000 -or [int]$versionNumber -ge 170000) {
    throw "Expected PostgreSQL 16 on port 5432; found server_version_num=$versionNumber. No migration was applied."
  }

  Write-Output "Confirmed PostgreSQL 16 on 127.0.0.1:5432/seefixdb."
  & $upgrade -HostName '127.0.0.1' -Port 5432 -Database 'seefixdb' `
    -Username 'postgres' -PgBin $pgBin -Apply
  if (-not $?) { throw 'Schema upgrade failed. Check the preceding error and backup path.' }
} finally {
  if ($passwordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
  }
  if ($null -eq $oldPassword) { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
  else { $env:PGPASSWORD = $oldPassword }
}
