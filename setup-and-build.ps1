$ErrorActionPreference = 'Continue'
Set-Location $PSScriptRoot

$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"

Write-Host "== node version ==" ; node -v
npm config set ignore-scripts false

Write-Host "== npm install (including qrcode) ==" 
npm install --foreground-scripts
npm install-scripts approve electron 2>$null

$exe = "node_modules\electron\dist\electron.exe"
if (-not (Test-Path $exe)) {
    Write-Host "== download electron binary ==" 
    node node_modules\electron\install.js
}

if (-not (Test-Path $exe)) {
    Write-Host "Standard download failed, trying manual download..." -ForegroundColor Yellow
    $ver = (Get-Content node_modules\electron\package.json | ConvertFrom-Json).version
    $zip = Join-Path $env:TEMP "electron-v$ver-win32-x64.zip"
    if (-not (Test-Path $zip)) {
        Invoke-WebRequest "https://npmmirror.com/mirrors/electron/$ver/electron-v$ver-win32-x64.zip" -OutFile $zip
    }
    Expand-Archive $zip -DestinationPath node_modules\electron\dist -Force
    [IO.File]::WriteAllText((Join-Path $PWD "node_modules\electron\path.txt"), "electron.exe")
}

if (-not (Test-Path $exe)) {
    Write-Host "FAILED: electron.exe still missing. Send me the output above." -ForegroundColor Red
    exit 1
}
Write-Host "Electron OK." -ForegroundColor Green

Write-Host "== build exe ==" 
npm run dist

Write-Host ""
Write-Host "Done. Look in: $PWD\dist" -ForegroundColor Green
Get-ChildItem dist -Filter *.exe -ErrorAction SilentlyContinue | Select-Object Name
