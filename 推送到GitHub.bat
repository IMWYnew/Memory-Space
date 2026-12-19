@echo off
chcp 65001 >nul
setlocal
title 脑链空间 · 推送到 GitHub
cd /d "%~dp0"

echo ==========================================================
echo    脑链空间 · 推送到 GitHub
echo ==========================================================
echo.

if not exist ".git" (
  echo [错误] 这个目录里没有 .git，请把本脚本放在项目根目录再双击。
  echo.
  pause
  exit /b 1
)

echo 先在 GitHub 网页上新建一个空仓库（不要勾选 README / .gitignore / license）。
echo 然后把仓库地址粘贴到下面。
echo.

set "REPO_URL="
set /p "REPO_URL=仓库地址（https://github.com/用户名/仓库名.git）: "
if "%REPO_URL%"=="" (
  echo [取消] 没有输入仓库地址。
  pause
  exit /b 1
)

set "GH_USER="
set /p "GH_USER=GitHub 用户名: "
set "GH_TOKEN="
set /p "GH_TOKEN=Personal Access Token（ghp_ 开头，粘贴后回车即可）: "

if "%GH_USER%"=="" (
  echo [取消] 没有输入用户名。
  pause
  exit /b 1
)
if "%GH_TOKEN%"=="" (
  echo [取消] 没有输入 Token。
  pause
  exit /b 1
)

echo.
echo 清理旧的 origin ...
git remote remove origin 2>nul
git remote add origin "%REPO_URL%"

set "PUSH_URL=https://%GH_USER%:%GH_TOKEN%@%REPO_URL:https://=%"

echo 正在推送，请稍候 ...
echo.
git -c credential.helper= push "%PUSH_URL%" HEAD:main
if errorlevel 1 goto FAIL

echo.
echo ==========================================================
echo    [成功] 已经推上去了
echo    %REPO_URL%
echo ==========================================================
echo.
echo 提示：仓库地址里不要带 token，token 只在这一次推送里用过，没有写进 .git/config。
echo.
pause
exit /b 0

:FAIL
echo.
echo ==========================================================
echo    [失败] 推送没有成功
echo ==========================================================
echo 按顺序排查：
echo   1. Token 是否勾了 repo 权限（经典 token）或 Contents: Read and write（细粒度 token）
echo   2. Token 是否已过期
echo   3. 仓库地址是否写错、仓库是否已经存在同名文件
echo   4. 网络能不能打开 github.com（需要代理就把代理开成全局）
echo.
pause
exit /b 1
