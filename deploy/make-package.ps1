<#
  Tony: makes everything Filipe needs, in ONE folder (Desktop\accounts-migration), with one command.
  Close Accounts Manager completely first (the data cannot be copied while it is open).

  Practice run (what to send first; programme + a copy of today's data, labelled "practice"):
      powershell -ExecutionPolicy Bypass -File deploy\make-package.ps1

  Final move (the day you switch over, after the last entry on the PC; makes only the data, labelled "final",
  and removes the practice data from the folder so the two cannot be mixed up):
      powershell -ExecutionPolicy Bypass -File deploy\make-package.ps1 -Final

  Send the whole folder to Filipe by a private route (it holds the books). He starts with START-HERE-FILIPE.md.
#>
param([switch]$Final)
$ErrorActionPreference = "Stop"
$out = Join-Path ([Environment]::GetFolderPath("Desktop")) "accounts-migration"
New-Item -ItemType Directory -Force $out | Out-Null
$started = Get-Date

# the data first: it refuses to run while the app is open, so nothing else is touched if you forgot to close it
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "make-migration-bundle.ps1") -OutDir $out -Label $(if ($Final) { "final" } else { "practice" })
if ($LASTEXITCODE -ne 0) { throw "The data bundle was not made. See the message above." }

if (-not $Final) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "make-source-package.ps1") -OutDir $out
  if ($LASTEXITCODE -ne 0) { throw "The programme package was not made. See the message above." }
  Copy-Item (Join-Path $PSScriptRoot "START-HERE-FILIPE.md") (Join-Path $out "START-HERE-FILIPE.md") -Force
}

# tidy: remove what an earlier run left behind (and the practice data once the final data exists)
$old = @("accounts-manager-source-*", "accounts-data-*", "fingerprint-desktop-*", "MIGRATION.md", "README-DEPLOY.md")
if ($Final) { $old = @("accounts-data-practice-*", "fingerprint-desktop-practice-*") }
Get-ChildItem $out -File | Where-Object {
  $n = $_.Name
  $_.LastWriteTime -lt $started -and ($old | Where-Object { $n -like $_ })
} | Remove-Item -Force

Write-Host ""
Write-Host "Ready to send: $out"
Get-ChildItem $out | ForEach-Object { "  {0}  ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB) }
