<#
  Packs the company data of the DESKTOP Accounts Manager for the move to the web server.

  Run it on the PC where the desktop app is installed, with the app CLOSED:
      powershell -ExecutionPolicy Bypass -File deploy\make-migration-bundle.ps1

  It makes three files in the folder "accounts-migration" on the Desktop:
      accounts-data-<date>.tar.gz       the company data (every company, the administrator login, the company list)
      accounts-data-<date>.tar.gz.sha256   to check the file arrived whole
      fingerprint-desktop-<date>.txt    what the data looks like now; the server must show exactly the same
  Send them to Filipe by a private route (not plain e-mail: it holds the books).

  Nothing is changed on this PC. The desktop data stays where it is.
#>
param(
  [string]$DataDir = (Join-Path $env:LOCALAPPDATA "net.algarvebuilders.accounts-manager"),
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath("Desktop")) "accounts-migration"),
  # ONLY for trying this script out on a copy of the data. Never use it on the real data: a copy of an open database can be broken.
  [switch]$SkipAppCheck,
  # "practice" or "final": part of the file names, so nobody mixes them up
  [string]$Label = "practice"
)
$ErrorActionPreference = "Stop"

# 1. The databases allow one program at a time, and a copy of an open database can be broken: the app must be closed.
if (-not $SkipAppCheck -and (Get-Process -Name "accounts-manager" -ErrorAction SilentlyContinue)) { throw "Accounts Manager is still open. Close it completely (File > Exit, or from the tray), then run this again." }
$nodes = Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "*Accounts Manager*" }
if (-not $SkipAppCheck -and $nodes) { throw "The program's background server is still running. Wait a few seconds after closing the app and run this again." }
if (-not (Test-Path (Join-Path $DataDir "companies"))) { throw "No company data found in $DataDir" }
if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { throw "tar.exe is needed (it comes with Windows 10 and 11)." }

New-Item -ItemType Directory -Force $OutDir | Out-Null
$stamp = "$Label-" + (Get-Date -Format "yyyyMMdd-HHmm")
$archive = Join-Path $OutDir "accounts-data-$stamp.tar.gz"
$finger = Join-Path $OutDir "fingerprint-desktop-$stamp.txt"

# 2. The fingerprint first (it opens and closes every database cleanly), then the copy.
#    Written as plain UTF-8 with Unix line ends, so the server can compare it with its own, byte for byte.
Write-Host "Reading every company to make the fingerprint..."
$repo = Split-Path -Parent $PSScriptRoot
$lines = & node (Join-Path $repo "scripts\verify-data.mjs") $DataDir
if ($LASTEXITCODE -ne 0) { throw "A company could not be read. Do not migrate until that is understood." }
[IO.File]::WriteAllText($finger, (($lines | ForEach-Object { "$_" }) -join "`n") + "`n", (New-Object Text.UTF8Encoding($false)))
if (Select-String -Path $finger -Pattern "COULD NOT BE READ" -Quiet) { throw "A company could not be read (see $finger). Do not migrate until that is understood." }

# 3. What goes: the companies (databases), the administrator login and the company list.
#    What stays: the old browser cache, the log, the old login secret (the server has its own) and the dated backups.
$stage = Join-Path $env:TEMP "accounts-migration-$stamp"
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item (Join-Path $DataDir "companies") (Join-Path $stage "companies") -Recurse -Force
foreach ($f in @("admin.json", "companies.json")) {
  if (Test-Path (Join-Path $DataDir $f)) { Copy-Item (Join-Path $DataDir $f) $stage -Force } else { Write-Warning "$f not found in $DataDir" }
}
& tar -czf $archive -C $stage .
if ($LASTEXITCODE -ne 0) { throw "tar failed" }
Remove-Item $stage -Recurse -Force

$hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText("$archive.sha256", "$hash  $(Split-Path -Leaf $archive)`n", (New-Object Text.UTF8Encoding($false)))

Write-Host ""
Write-Host "Done. In $OutDir :"
Get-ChildItem $OutDir | Where-Object { $_.Name -like "*$stamp*" } | ForEach-Object { "  {0}  ({1:N1} MB)" -f $_.Name, ($_.Length / 1MB) }
Write-Host ""
Write-Host "Fingerprint (the server must show exactly this):"
Get-Content $finger
