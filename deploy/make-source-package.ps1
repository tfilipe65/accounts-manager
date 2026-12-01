<#
  Packs the program (source code and the server setup) for Filipe. No company data and no secrets are in it.

      powershell -ExecutionPolicy Bypass -File deploy\make-source-package.ps1

  Makes accounts-manager-source-<date>.tar.gz (and its .sha256) in "accounts-migration" on the Desktop. It contains every
  file of the project that git knows about or would commit (git's own ignore list keeps out the Excel files, the .env
  files, the company profiles and the build folders).
#>
param(
  [string]$OutDir = (Join-Path ([Environment]::GetFolderPath("Desktop")) "accounts-migration")
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
  if (-not (Get-Command tar -ErrorAction SilentlyContinue)) { throw "tar.exe is needed (it comes with Windows 10 and 11)." }
  New-Item -ItemType Directory -Force $OutDir | Out-Null
  $stamp = Get-Date -Format "yyyyMMdd-HHmm"
  $commit = (git rev-parse --short HEAD).Trim()
  $files = git ls-files --cached --others --exclude-standard
  # Only what the SERVER needs: no editor settings, no design documents, no desktop shell, no desktop-only tools
  # (the workbook importers and the company profile builder hold details of real companies).
  $files = $files | Where-Object {
    $_ -notmatch '^(\.claude|docs|src-tauri|desktop)/' -and
    $_ -notmatch '^scripts/(build-seed|import-workbook|import-property-manager|export-workbook|export-property-manager|port-test-company|rebuild-company|prepare-desktop)\.'
  }
  # belt and braces: refuse anything that looks like company data or a secret
  $bad = $files | Where-Object { $_ -match '\.(xlsb|xlsx|xlsm)$' -or $_ -match '(^|/)\.env($|\.local$)' -or $_ -match '^db/(profiles|workbook-export)/' -or $_ -match 'admin\.json$' -or $_ -match 'auth-secret' }
  if ($bad) { throw "These files must not be shipped: $($bad -join ', ')" }

  $stage = Join-Path $env:TEMP "accounts-source-$stamp"
  $root = Join-Path $stage "accounts-manager"
  New-Item -ItemType Directory -Force $root | Out-Null
  foreach ($f in $files) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
    $dest = Join-Path $root $f
    New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
    Copy-Item -LiteralPath $f $dest -Force
  }
  $archive = Join-Path $OutDir "accounts-manager-source-$stamp-$commit.tar.gz"
  & tar -czf $archive -C $stage accounts-manager
  if ($LASTEXITCODE -ne 0) { throw "tar failed" }
  Remove-Item $stage -Recurse -Force
  $hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
  [IO.File]::WriteAllText("$archive.sha256", "$hash  $(Split-Path -Leaf $archive)`n", (New-Object Text.UTF8Encoding($false)))

  $dirty = git status --porcelain
  Write-Host "Made $archive  ($([math]::Round((Get-Item $archive).Length / 1MB, 1)) MB, $($files.Count) files, based on commit $commit)"
  if ($dirty) { Write-Host "Note: it includes changes that are not committed yet." }
} finally {
  Pop-Location
}
