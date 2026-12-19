@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title 脑链空间 · 推送到 GitHub

rem ============================================================
rem  第一次双击：问你仓库地址 + 用户名，答案存进 .repo.txt
rem  以后双击：直接推
rem  想换仓库：删掉 .repo.txt 再双击
rem ============================================================

set "REPO="
set "GHUSER="
set "BRANCH="
set "GITCMD="
set "BAD="

if exist ".repo.txt" (
  set "LN=0"
  for /f "usebackq delims=" %%l in (".repo.txt") do (
    set /a LN+=1
    if !LN!==1 set "REPO=%%l"
    if !LN!==2 set "GHUSER=%%l"
  )
)

if not defined REPO (
  echo.
  echo 先在 GitHub 网页上建一个空仓库：
  echo    https://github.com/new
  echo    名字随便，比如 brain-chain-space
  echo    不要勾 README / .gitignore / license（勾了会冲突）
  echo.
  set /p "REPO=仓库地址（https://github.com/用户名/仓库名.git）: "
  if not defined REPO (
    echo [警告] 地址不能为空。
    pause
    exit /b 1
  )
)
if not defined GHUSER (
  set /p "GHUSER=GitHub 用户名: "
  if not defined GHUSER set "GHUSER=unknown"
)
>".repo.txt" echo !REPO!
>>".repo.txt" echo !GHUSER!

echo ============================================
echo  脑链空间  ^>  !REPO!
echo ============================================

rem ---- 找 git：真安装优先，便携版兜底 ----
where git >nul 2>&1
if not errorlevel 1 set "GITCMD=git"
if not defined GITCMD if exist "C:\Program Files\Git\cmd\git.exe" set "GITCMD=C:\Program Files\Git\cmd\git.exe"
if not defined GITCMD if exist "E:\HARNESS\tools\niugit\mingw64\bin\git.exe" set "GITCMD=E:\HARNESS\tools\niugit\mingw64\bin\git.exe"
if not defined GITCMD if exist "E:\HARNESS\tools\bin\git.cmd" set "GITCMD=E:\HARNESS\tools\bin\git.cmd"
if not defined GITCMD (
  echo [警告] 没找到 git。装一个再跑：
  echo         winget install --id Git.Git -e
  pause
  exit /b 1
)
for /f "delims=" %%v in ('call "%GITCMD%" --version 2^>nul') do set "GITVER=%%v"
echo [0/6] git = !GITCMD!
echo       !GITVER!

rem ---- 1. 本地仓库 ----
call "%GITCMD%" rev-parse --git-dir >nul 2>&1
if errorlevel 1 (
  echo [1/6] git init
  call "%GITCMD%" init -b main
) else (
  echo [1/6] 本地仓库已存在
)
call "%GITCMD%" config user.name >nul 2>&1
if errorlevel 1 call "%GITCMD%" config user.name "!GHUSER!"
call "%GITCMD%" config user.email >nul 2>&1
if errorlevel 1 call "%GITCMD%" config user.email "!GHUSER!@users.noreply.github.com"
call "%GITCMD%" config core.quotepath false >nul 2>&1

rem ---- 2. 守卫 data/：里面是你的私人记忆，绝不上传 ----
echo [2/6] 守卫 data/（私人记忆）
if not exist ".gitignore" (
  echo        [警告] .gitignore 不见了，重建
  >".gitignore" echo data/*
  >>".gitignore" echo ^!data/说明.txt
  >>".gitignore" echo .chrome/
  >>".gitignore" echo .chrome2/
  >>".gitignore" echo .edge/
  >>".gitignore" echo .tmp_*
  >>".gitignore" echo *.log
  >>".gitignore" echo .repo.txt
  >>".gitignore" echo .tmp_staged.txt
)
findstr /l /x /c:".repo.txt" ".gitignore" >nul 2>&1
if errorlevel 1 >>".gitignore" echo .repo.txt
findstr /l /x /c:".tmp_staged.txt" ".gitignore" >nul 2>&1
if errorlevel 1 >>".gitignore" echo .tmp_staged.txt

call "%GITCMD%" add -A >nul 2>&1
call "%GITCMD%" reset -q -- data >nul 2>&1
call "%GITCMD%" rm -r --cached -q -- data >nul 2>&1
call "%GITCMD%" add -f "data/说明.txt" >nul 2>&1

rem  data/ 下只允许 1 个被跟踪的文件（说明.txt）
for /f "delims=" %%f in ('call "%GITCMD%" ls-files --cached -- data') do (
  if /i not "%%f"=="data/说明.txt" set "BAD=%%f"
)
if defined BAD (
  echo.
  echo        [x] 拦住：data/ 里还有不是 说明.txt 的文件被跟踪，例如：
  echo            !BAD!
  echo.
  echo        手动清干净再跑：
  echo            git rm -r --cached data
  echo            git add -f "data/说明.txt"
  pause
  exit /b 1
)
echo        ok - data/ 只上传 说明.txt

rem ---- 3. origin ----
echo [3/6] 设置 origin
call "%GITCMD%" remote remove origin >nul 2>&1
call "%GITCMD%" remote add origin "!REPO!"

echo [4/6] 探测远端默认分支
for /f "tokens=2" %%b in ('call "%GITCMD%" ls-remote --symref origin HEAD 2^>nul ^| findstr /b "ref:"') do set "BRANCH=%%b"
if not defined BRANCH set "BRANCH=refs/heads/main"
echo        branch = !BRANCH!

echo [5/6] 提交
call "%GITCMD%" add -A >nul 2>&1
call "%GITCMD%" reset -q -- data >nul 2>&1
call "%GITCMD%" rm -r --cached -q -- data >nul 2>&1
call "%GITCMD%" add -f "data/说明.txt" >nul 2>&1
call "%GITCMD%" commit -m "update" >nul 2>&1
if errorlevel 1 echo        没有新改动，直接推已有提交

echo [6/6] push   user = !GHUSER!   password = 你的 PAT
echo.
call "%GITCMD%" push --force origin "HEAD:!BRANCH!"
if errorlevel 1 (
  echo.
  echo [警告] 推送失败，按下面四条对：
  echo     认证失败  : 用户名 !GHUSER!，密码必须是 PAT 不是账号密码
  echo                 生成 https://github.com/settings/tokens   勾 repo
  echo     网络问题  : 开代理 / VPN 再跑一次
  echo     仓库不存在: 先在 https://github.com/new 建空仓库（别勾 README）
  echo     地址写错  : 删掉 .repo.txt 重新跑，会重新问你
  pause
  exit /b 1
)

echo.
echo 完成: !REPO!   branch !BRANCH!
pause
