<#
  One command to put the committed Accounts Manager on the office server (accounts.algarvebuilders.net), the same way as the
  other apps: it needs the SSH key to be loaded (ssh-add, once after a PC restart).

      powershell -ExecutionPolicy Bypass -File deploy\deploy-server.ps1

  1. checks that everything is committed and pushed (only committed work is deployed),
  2. packs the program and uploads it,
  3. runs update-cpanel.sh on the server: builds beside the live copy, swaps, restarts, checks, rolls back if it does not answer.
  The company data on the server is never touched.
#>
$ErrorActionPreference = "Stop"
$server = "algbuild@ftp.algarvebuilders.net"
$key = Join-Path $env:USERPROFILE ".ssh\claude-code"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

if (-not (Test-Path $key)) { throw "SSH key not found at $key." }
& ssh-add -l *> $null
if ($LASTEXITCODE -ne 0) { throw "The SSH key is not loaded. Run:  ssh-add `$env:USERPROFILE\.ssh\claude-code   (then try again)" }

$dirty = git status --porcelain --untracked-files=no
if ($dirty) { throw "There are changes that are not committed yet. Commit them first, then run this again." }
git fetch -q origin main
$ahead = (git rev-list --count "origin/main..HEAD").Trim()
if ($ahead -ne "0") { throw "$ahead commit(s) are not pushed to GitHub yet. Push first." }

$tmp = Join-Path $env:TEMP "accounts-deploy"
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $tmp | Out-Null
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "make-source-package.ps1") -OutDir $tmp
if ($LASTEXITCODE -ne 0) { throw "Could not pack the program." }
$tar = (Get-ChildItem $tmp -Filter "accounts-manager-source-*.tar.gz" | Select-Object -First 1).FullName

Write-Host "Uploading $(Split-Path -Leaf $tar) ..."
& scp -i $key -o BatchMode=yes $tar "${server}:accounts-release.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "Upload failed." }
& scp -i $key -o BatchMode=yes (Join-Path $PSScriptRoot "update-cpanel.sh") "${server}:deploy-accounts.sh"
if ($LASTEXITCODE -ne 0) { throw "Upload of the update script failed." }

Write-Host "Building and switching on the server (a few minutes; the live site keeps running until the swap) ..."
& ssh -i $key -o BatchMode=yes $server "chmod +x ~/deploy-accounts.sh && ~/deploy-accounts.sh"
if ($LASTEXITCODE -ne 0) { throw "The update did not finish (exit code $LASTEXITCODE). If it said it put the previous version back, the site is as before." }
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "Done. Open https://accounts.algarvebuilders.net and press Ctrl+F5." -ForegroundColor Green
