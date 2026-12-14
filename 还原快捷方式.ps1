# 还原被接管的 Cancri Code 快捷方式
$ErrorActionPreference = 'Stop'
$backupPath = Join-Path $PSScriptRoot 'data\shortcut-backup.json'
if (-not (Test-Path $backupPath)) { Write-Host '[!] 没有备份，无需还原' -ForegroundColor Yellow; exit 0 }
$sh = New-Object -ComObject WScript.Shell
$items = @(Get-Content $backupPath -Raw -Encoding UTF8 | ConvertFrom-Json)
$n = 0
foreach ($it in $items) {
  try {
    $lnk = $sh.CreateShortcut($it.Path)
    $lnk.TargetPath = $it.Target
    $lnk.Arguments = [string]$it.Args
    $lnk.WorkingDirectory = [string]$it.WorkDir
    if ($it.Icon) { $lnk.IconLocation = $it.Icon }
    $lnk.Description = ''
    $lnk.Save()
    Write-Host ('[OK] 已还原: ' + $it.Path) -ForegroundColor Green
    $n++
  } catch { Write-Host ('[!] 失败: ' + $it.Path + ' -- ' + $_.Exception.Message) -ForegroundColor Yellow }
}
Write-Host ('还原完成: ' + $n + ' 个') -ForegroundColor Cyan
