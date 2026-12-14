# Installs the built app (dist\Umbra) for the current user and adds Start menu
# and desktop shortcuts. Re-run after a rebuild to update it.
$ErrorActionPreference = "Stop"
$src = Join-Path $PSScriptRoot "dist\Umbra"
if (-not (Test-Path (Join-Path $src "Umbra.exe"))) { throw "Build it first: python build.py" }

$dest = Join-Path $env:LOCALAPPDATA "Programs\Umbra"
Get-Process -Name Umbra -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$dest*" } | Stop-Process
if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item (Join-Path $src "*") $dest -Recurse

$shell = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath("Programs"), [Environment]::GetFolderPath("Desktop"))) {
  $lnk = $shell.CreateShortcut((Join-Path $dir "Umbra.lnk"))
  $lnk.TargetPath = Join-Path $dest "Umbra.exe"
  $lnk.WorkingDirectory = $dest
  $lnk.Save()
}
# umbra:// links (Copy Umbra link) open in the app.
$exe = Join-Path $dest "Umbra.exe"
$key = "HKCU:\Software\Classes\umbra"
New-Item -Path "$key\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $key -Name "(default)" -Value "URL:Umbra link"
Set-ItemProperty -Path $key -Name "URL Protocol" -Value ""
New-Item -Path "$key\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$key\DefaultIcon" -Name "(default)" -Value "`"$exe`",0"
Set-ItemProperty -Path "$key\shell\open\command" -Name "(default)" -Value "`"$exe`" `"%1`""

Write-Host "Installed to $dest - find Umbra in the Start menu or on your desktop."
