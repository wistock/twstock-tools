# Windows 啟動流程（由 start.bat 呼叫）：沒有 Node.js 就問一次、同意後自動安裝官方 LTS 版 → 安裝套件 → 第一次跑設定精靈 → 啟動。
# 中文提示放在這裡而不是 start.bat：cmd 讀 UTF-8 批次檔會把中文切壞、當成指令執行，造成視窗閃退。
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $ServerArgs = @())
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$App = Split-Path -Parent $PSScriptRoot
$Root = Split-Path -Parent (Split-Path -Parent $App)
Set-Location $App
# 任何沒預料到的錯誤都停在畫面上，不讓視窗直接關掉
trap { Write-Host "發生錯誤：$($_.Exception.Message)" -ForegroundColor Red; Read-Host '按 Enter 關閉視窗' | Out-Null; exit 1 }

function Stop-WithPause([string] $msg, [int] $code = 1) {
  if ($msg) { Write-Host $msg -ForegroundColor Yellow }
  Read-Host '按 Enter 關閉視窗' | Out-Null
  exit $code
}

function Update-PathFromSystem {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u, $env:Path) | Where-Object { $_ }) -join ';'
  $pf = Join-Path $env:ProgramFiles 'nodejs'
  if ((Test-Path (Join-Path $pf 'node.exe')) -and ($env:Path -notlike "*$pf*")) { $env:Path = "$pf;$env:Path" }
}

# 從 nodejs.org 下載最新 LTS 的 MSI，比對官方 SHASUMS256 後用 msiexec 安裝（Windows 會跳出「是否允許變更」）
function Install-NodeLts {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } elseif ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  # Windows PowerShell 5.1 的 Invoke-RestMethod 把 JSON 陣列當成一個物件輸出，要先 ForEach-Object 攤開
  $rel = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $ver = ($rel | ForEach-Object { $_ } | Where-Object { $_.lts } | Select-Object -First 1).version
  if ($ver -isnot [string] -or $ver -notmatch '^v\d+\.\d+\.\d+$') { throw '查不到 Node.js 最新 LTS 版本' }
  $name = "node-$ver-$arch.msi"
  $msi = Join-Path $env:TEMP $name
  Write-Host "下載 Node.js $ver（$arch）……"
  Invoke-WebRequest "https://nodejs.org/dist/$ver/$name" -OutFile $msi -UseBasicParsing
  $sums = (Invoke-WebRequest "https://nodejs.org/dist/$ver/SHASUMS256.txt" -UseBasicParsing).Content
  $want = ($sums -split "`n" | Where-Object { $_ -match "\s$([regex]::Escape($name))\s*$" } | Select-Object -First 1) -replace '\s.*$', ''
  $got = (Get-FileHash $msi -Algorithm SHA256).Hash
  if (-not $want -or $got -ne $want.ToUpper()) { Remove-Item $msi -Force; throw '下載的安裝檔和官方檢查碼不符，已刪除' }
  Write-Host '安裝中：Windows 跳出「是否允許此應用程式變更您的裝置」時請按「是」……'
  $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$msi`"", '/passive', '/norestart') -Verb RunAs -Wait -PassThru
  Remove-Item $msi -Force -ErrorAction SilentlyContinue
  if ($p.ExitCode -notin 0, 3010) { throw "安裝程式結束代碼 $($p.ExitCode)" }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host ''
  Write-Host '這台電腦還沒有安裝 Node.js（本工具需要它才能執行；免費、由 Node.js 官方提供）。'
  $ans = Read-Host '要現在自動安裝嗎？直接按 Enter＝同意，輸入 n＝取消'
  if ($ans -notmatch '^\s*n') {
    try { Install-NodeLts } catch { Write-Host "自動安裝沒有完成：$($_.Exception.Message)" -ForegroundColor Yellow }
    Update-PathFromSystem
  }
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    try { Start-Process 'https://nodejs.org/' } catch {}
    Stop-WithPause '請到 https://nodejs.org 下載 LTS 版安裝（已幫你開啟網頁），裝好後重新雙擊 start.bat'
  }
  Write-Host '✅ Node.js 安裝完成' -ForegroundColor Green
}

# 有 package-lock.json 就照鎖定的版本裝（npm ci），確保跟發佈時測過的一樣
if (-not (Test-Path (Join-Path $Root 'node_modules\@stocktools\kit'))) {
  Push-Location $Root
  if (Test-Path 'package-lock.json') { & npm ci --omit=dev --no-audit --no-fund } else { & npm install --omit=dev --no-audit --no-fund }
  Pop-Location
  if (-not (Test-Path (Join-Path $Root 'node_modules\@stocktools\kit'))) { Stop-WithPause '安裝失敗，請檢查網路後再試' }
}

if (-not (Test-Path 'data\config.json')) {
  & node setup.mjs
  # 設定精靈沒完成（例如不同意免責說明）就不啟動
  if (-not (Test-Path 'data\config.json')) { Stop-WithPause '設定沒有完成，未啟動。要重新設定請再雙擊一次 start.bat' }
}
$env:STOCKTOOLS_SUPERVISED = '1'
do { & node server.mjs @ServerArgs; $code = $LASTEXITCODE } while ($code -eq 42)
Write-Host ''
Stop-WithPause '已關閉。要再開啟請重新雙擊 start.bat' 0
