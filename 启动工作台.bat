@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "node_modules\" (
  echo 正在安装锁文件中记录的依赖...
  call npm ci --include=dev --no-audit --no-fund
  if errorlevel 1 goto :failed
)
if not exist "server\dist\index.js" goto :build
if exist "client\dist\index.html" goto :start

:build
echo 正在构建前端和服务端...
call npm run build
if errorlevel 1 goto :failed

:start
set "NODE_ENV=production"
set "LOCALFORGE_OPEN=1"
node server\dist\index.js
if errorlevel 1 goto :failed
popd
exit /b 0

:failed
echo 启动未完成，请查看上方信息。
pause
popd
exit /b 1
