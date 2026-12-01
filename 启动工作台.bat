@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
set "LOCALFORGE_LAUNCH_SILENT="
if /i "%~1"=="--silent" set "LOCALFORGE_LAUNCH_SILENT=1"
node.exe --import ./scripts/start-workbench.mjs "%CD%\server\dist\index.js"
set "launch_result=%errorlevel%"
popd
if not "%launch_result%"=="0" if not defined LOCALFORGE_LAUNCH_SILENT pause
exit /b %launch_result%
