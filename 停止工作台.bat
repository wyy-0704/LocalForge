@echo off
setlocal
chcp 65001 >nul
if not exist "%~dp0server\dist\windows-control.js" (
  echo 当前目录缺少停止组件，请先运行 npm run build。
  exit /b 1
)
node "%~dp0server\dist\windows-control.js"
exit /b %errorlevel%
