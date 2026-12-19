@echo off
chcp 65001 >nul
title 脑链空间 · 本地服务
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 没找到 Node.js，请先安装：https://nodejs.org
  pause
  exit /b 1
)

node tools\serve.js

echo.
echo 服务已停止（关掉这个窗口即可）。
pause
