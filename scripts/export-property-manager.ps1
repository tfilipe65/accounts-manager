# Exports the sheets of "Property Manager.xlsb" (the Client Account workbook) to TSV files in
# db\workbook-export\property-manager (git-ignored). scripts\import-property-manager.mjs reads them.
#   powershell -ExecutionPolicy Bypass -File scripts\export-property-manager.ps1
# The workbook is COPIED first and the copy is opened read-only, so the original in Dropbox is never opened or changed.
# Each exported line starts with the Excel row number, then the columns from A.
# Override with $env:PM_PATH / $env:PM_EXPORT_DIR.
$ErrorActionPreference = "Stop"
$path = if ($env:PM_PATH) { $env:PM_PATH } else { "C:\Users\tony\Dropbox\CA ACCOUNTS\CLIENTS ACCOUNT\Property Manager.xlsb" }
$outDir = if ($env:PM_EXPORT_DIR) { $env:PM_EXPORT_DIR } else { Join-Path $PSScriptRoot "..\db\workbook-export\property-manager" }
New-Item -ItemType Directory -Force $outDir | Out-Null
$copy = Join-Path ([System.IO.Path]::GetTempPath()) ("pm-export-" + [guid]::NewGuid().ToString("N") + ".xlsb")
Copy-Item $path $copy -Force

$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false; $excel.DisplayAlerts = $false; $excel.AutomationSecurity = 3; $excel.EnableEvents = $false
$wb = $excel.Workbooks.Open($copy, 0, $true)
try {
  foreach ($name in @("Properties","Customer_Data","Supplier_Data","Income","Expense","BANK","Opening","Journal","SOA")) {
    $ws = $wb.Worksheets.Item($name)
    $ur = $ws.UsedRange
    $r0 = $ur.Row; $c0 = $ur.Column
    $nr = [Math]::Min($ur.Rows.Count, 5000); $nc = [Math]::Min($ur.Columns.Count, 45)
    $rng = $ws.Range($ws.Cells.Item($r0,$c0), $ws.Cells.Item($r0+$nr-1, $c0+$nc-1))
    $vals = $rng.Value2
    $sb = New-Object System.Text.StringBuilder
    for ($r = 1; $r -le $nr; $r++) {
      $parts = New-Object string[] $nc
      $any = $false
      for ($c = 1; $c -le $nc; $c++) {
        $v = $vals[$r,$c]
        if ($null -eq $v) { $parts[$c-1] = "" } else { $parts[$c-1] = ([string]$v).Replace("`t"," ").Replace("`r"," ").Replace("`n"," "); $any = $true }
      }
      if ($any) { [void]$sb.AppendLine(("{0}`t" -f ($r0+$r-1)) + ($parts -join "`t")) }
    }
    [System.IO.File]::WriteAllText((Join-Path $outDir "$name.tsv"), $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
    Write-Output "$name : rows=$nr cols=$nc"
  }
} finally {
  $wb.Close($false)
  $excel.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
  Remove-Item $copy -Force -ErrorAction SilentlyContinue
}
