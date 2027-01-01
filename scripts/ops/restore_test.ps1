<#
  Restore test: restores a pg_dump custom-format backup (.dump) with pg_restore
  into the database given by -DatabaseUrl.

  WARNING: -DatabaseUrl must point to an EMPTY, THROWAWAY database. The restore
  writes into it as-is (no --clean), so never aim it at a live database.

  Works in Windows PowerShell 5.1 and PowerShell 7. Needs pg_restore on PATH.
  The password in -DatabaseUrl is passed to pg_restore through PGPASSWORD only.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$DatabaseUrl,
  [Parameter(Mandatory = $true)]
  [string]$BackupFile
)

$ErrorActionPreference = "Stop"

# Splits the password out of a postgres:// URL (URL-decoded); keeps everything else, e.g. ?sslmode=.
function Split-DatabaseUrl([string]$Url) {
  if ($Url -match '^([A-Za-z][A-Za-z0-9+.-]*://)([^/?#]*)@(.*)$') {
    $user, $pass = $Matches[2] -split ':', 2
    $userInfo = if ($user) { "$user@" } else { "" }
    $password = if ($pass) { [Uri]::UnescapeDataString($pass) } else { $null }
    return @{ Url = "$($Matches[1])$userInfo$($Matches[3])"; Password = $password }
  }
  return @{ Url = $Url; Password = $null }
}

if (-not (Get-Command pg_restore -CommandType Application -ErrorAction SilentlyContinue)) {
  throw "pg_restore was not found on PATH. Install the PostgreSQL client tools and try again."
}

# Native tools resolve relative paths against the process directory, not PowerShell's location.
$BackupFile = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupFile)
if (-not (Test-Path -LiteralPath $BackupFile -PathType Leaf)) {
  throw "Backup file not found: $BackupFile"
}
$db = Split-DatabaseUrl $DatabaseUrl

Write-Host "Running restore test from: $BackupFile"
Write-Host "WARNING: restoring into the database from -DatabaseUrl without --clean; it must be an EMPTY, THROWAWAY database."
$previousPassword = $env:PGPASSWORD
try {
  if ($db.Password) { $env:PGPASSWORD = $db.Password }
  # Windows PowerShell 5.1 turns native stderr into terminating errors under "Stop" in some hosts.
  $ErrorActionPreference = "Continue"
  & pg_restore --exit-on-error --no-owner --dbname $db.Url $BackupFile
  $exitCode = $LASTEXITCODE
}
finally {
  $ErrorActionPreference = "Stop"
  $env:PGPASSWORD = $previousPassword   # $null removes the variable again
}

if ($exitCode -ne 0) {
  throw "pg_restore failed (exit code $exitCode). The target database may be partially restored; recreate it before retrying."
}
Write-Host "Restore test finished successfully (into the throwaway database)."
