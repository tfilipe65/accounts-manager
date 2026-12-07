<#
  Copies the LIVE server's backups to this PC, so this PC holds an independent copy of the books.
  (The server writes a consistent dated backup of each company every day, plus before big operations. It never
  copies the running databases: only those backup files, the administrator file and the company list.)

      powershell -ExecutionPolicy Bypass -File deploy\pull-server-backups.ps1

  Needs the SSH key to be loaded (ssh-add, once after a PC restart). Read-only on the server.
  Lands in C:\dev\backups\server-copy\<date>\ ; each run is a new dated folder, nothing is overwritten.
  To use one: sign in to the server as administrator, open the company, Settings > Backup > Restore from a file.
#>
param([string]$Dest = "C:\dev\backups\server-copy")
$ErrorActionPreference = "Stop"
$server = "algbuild@ftp.algarvebuilders.net"
$key = Join-Path $env:USERPROFILE ".ssh\claude-code"
if (-not (Test-Path $key)) { throw "SSH key not found at $key." }
& ssh-add -l *> $null
if ($LASTEXITCODE -ne 0) { throw "The SSH key is not loaded. Run:  ssh-add `$env:USERPROFILE\.ssh\claude-code   (then try again)" }

$out = Join-Path $Dest (Get-Date -Format "yyyy-MM-dd_HHmm")
New-Item -ItemType Directory -Force $out | Out-Null
& scp -i $key -o BatchMode=yes -r "${server}:accounts-data/backups" $out
if ($LASTEXITCODE -ne 0) { throw "Copy of the backups failed." }
foreach ($f in @("admin.json", "companies.json")) {
  & scp -i $key -o BatchMode=yes "${server}:accounts-data/$f" $out
  if ($LASTEXITCODE -ne 0) { throw "Copy of $f failed." }
}
$files = Get-ChildItem $out -Recurse -File
Write-Host ("Copied {0} files ({1:N1} MB) to {2}" -f $files.Count, (($files | Measure-Object Length -Sum).Sum / 1MB), $out) -ForegroundColor Green
Get-ChildItem (Join-Path $out "backups") -Directory | ForEach-Object {
  $newest = Get-ChildItem $_.FullName -File | Sort-Object LastWriteTime | Select-Object -Last 1
  "  {0,-24} newest: {1}" -f $_.Name, $newest.Name
}
