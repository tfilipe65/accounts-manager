# Exports the sheets of the Casas Algarve Lda workbook ("Accounts Manager_Casas Algarve.xlsb") to TSV files in
# db\workbook-export\casas-algarve (git-ignored). scripts\import-casas-algarve.mjs reads them.
#   powershell -ExecutionPolicy Bypass -File scripts\export-casas-algarve.ps1
# The workbook is COPIED first and the copy is opened read-only, so the original in Dropbox is never opened or changed.
# Each exported line starts with the Excel row number, then the columns from A.
# Override with $env:CASAS_PATH / $env:CASAS_EXPORT_DIR.
$ErrorActionPreference = "Stop"
$path = if ($env:CASAS_PATH) { $env:CASAS_PATH } else { "C:\Users\tony\Dropbox\CA ACCOUNTS\Accounts Manager_Casas Algarve.xlsb" }
$outDir = if ($env:CASAS_EXPORT_DIR) { $env:CASAS_EXPORT_DIR } else { Join-Path $PSScriptRoot "..\db\workbook-export\casas-algarve" }
New-Item -ItemType Directory -Force $outDir | Out-Null
$copy = Join-Path ([System.IO.Path]::GetTempPath()) ("casas-export-" + [guid]::NewGuid().ToString("N") + ".xlsb")
Copy-Item -LiteralPath $path $copy -Force

$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false; $excel.DisplayAlerts = $false; $excel.AutomationSecurity = 3; $excel.EnableEvents = $false
$wb = $excel.Workbooks.Open($copy, 0, $true)
try {
  foreach ($name in @("Properties","Customer_Data","Supplier_Data","Income","Expense","BANK","Opening","Journal")) {
    $ws = $wb.Worksheets.Item($name)
    $ur = $ws.UsedRange
    $r0 = $ur.Row; $c0 = $ur.Column
    $nr = [Math]::Min($ur.Rows.Count, 5000); $nc = [Math]::Min($ur.Columns.Count, 45)
    $vals = $ws.Range($ws.Cells.Item($r0,$c0), $ws.Cells.Item($r0+$nr-1, $c0+$nc-1)).Value2
    $sb = New-Object System.Text.StringBuilder
    for ($r = 1; $r -le $nr; $r++) {
      $parts = New-Object string[] $nc
      $any = $false
      for ($c = 1; $c -le $nc; $c++) {
        $v = $vals[$r,$c]
        if ($null -eq $v) { $parts[$c-1] = "" } else { $any = $true; $parts[$c-1] = ([string]$v).Replace("`t"," ").Replace("`r"," ").Replace("`n"," ") }
      }
      if ($any) { [void]$sb.AppendLine(("{0}`t" -f ($r0 + $r - 1)) + ($parts -join "`t")) }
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
