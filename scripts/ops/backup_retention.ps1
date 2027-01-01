<#
  Creates a pg_dump custom-format backup (sgb_daily_<timestamp>.dump) in -BackupDir,
  copies it to sgb_weekly_<timestamp>.dump on Sundays, then prunes old backups
  (by last write time). Pruning only happens after a successful backup.
  Works in Windows PowerShell 5.1 and PowerShell 7. Needs pg_dump on PATH.
  The password in -DatabaseUrl is passed to pg_dump through PGPASSWORD only.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$DatabaseUrl,
  [Parameter(Mandatory = $true)]
  [string]$BackupDir,
  [int]$KeepDailyDays = 30,
  [int]$KeepWeeklyWeeks = 12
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

if (-not (Get-Command pg_dump -CommandType Application -ErrorAction SilentlyContinue)) {
  throw "pg_dump was not found on PATH. Install the PostgreSQL client tools and try again."
}

# Native tools resolve relative paths against the process directory, not PowerShell's location.
$BackupDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupDir)
[System.IO.Directory]::CreateDirectory($BackupDir) | Out-Null

$now = Get-Date
$stamp = $now.ToString("yyyyMMdd_HHmmss")
$dailyFile = Join-Path $BackupDir "sgb_daily_$stamp.dump"
$partialFile = "$dailyFile.partial"
$db = Split-DatabaseUrl $DatabaseUrl

Write-Host "Creating backup: $dailyFile"
$previousPassword = $env:PGPASSWORD
try {
  if ($db.Password) { $env:PGPASSWORD = $db.Password }
  # Windows PowerShell 5.1 turns native stderr into terminating errors under "Stop" in some hosts.
  $ErrorActionPreference = "Continue"
  & pg_dump --format=custom --file $partialFile --dbname $db.Url
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = "Stop"

  if ($exitCode -ne 0 -or -not (Test-Path -LiteralPath $partialFile) -or (Get-Item -LiteralPath $partialFile).Length -eq 0) {
    throw "pg_dump failed (exit code $exitCode) or produced an empty file. No backup was kept and old backups were NOT pruned."
  }
  Move-Item -LiteralPath $partialFile -Destination $dailyFile
}
catch {
  Remove-Item -LiteralPath $partialFile -Force -ErrorAction SilentlyContinue
  throw
}
finally {
  $ErrorActionPreference = "Stop"
  $env:PGPASSWORD = $previousPassword   # $null removes the variable again
}

# Weekly copy first, so it exists before anything is pruned.
if ($now.DayOfWeek -eq [System.DayOfWeek]::Sunday) {
  $weeklyFile = Join-Path $BackupDir "sgb_weekly_$stamp.dump"
  Copy-Item -LiteralPath $dailyFile -Destination "$weeklyFile.partial"
  Move-Item -LiteralPath "$weeklyFile.partial" -Destination $weeklyFile
  Write-Host "Weekly backup snapshot created: $weeklyFile"
}

Write-Host "Applying retention policy..."
$dailyCutoff = $now.AddDays(-$KeepDailyDays)
$weeklyCutoff = $now.AddDays(-7 * $KeepWeeklyWeeks)
Get-ChildItem -LiteralPath $BackupDir -File |
  Where-Object {
    ($_.Name -like "sgb_daily_*.dump" -and $_.LastWriteTime -lt $dailyCutoff) -or
    ($_.Name -like "sgb_weekly_*.dump" -and $_.LastWriteTime -lt $weeklyCutoff)
  } |
  Remove-Item -Force

Write-Host "Backup and retention completed."
