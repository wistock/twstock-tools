@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo 請先安裝 Node.js 20.11 以上: https://nodejs.org & pause & exit /b 1)
if exist ..\..\node_modules\@stocktools\kit goto ready
pushd ..\..
rem 有 package-lock.json 就照鎖定的版本裝（npm ci），確保跟發佈時測過的一樣
if exist package-lock.json (call npm ci --omit=dev --no-audit --no-fund) else (call npm install --omit=dev --no-audit --no-fund)
popd
if not exist ..\..\node_modules\@stocktools\kit (echo 安裝失敗，請檢查網路後再試 & pause & exit /b 1)
:ready
if not exist data\config.json node setup.mjs
set STOCKTOOLS_SUPERVISED=1
:run
node server.mjs %*
if %errorlevel%==42 goto run
echo.
echo 已關閉。要再開啟請重新雙擊 start.bat
pause
