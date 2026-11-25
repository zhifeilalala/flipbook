@echo off
setlocal
cd /d "%~dp0"

rem ==== Flipbook: save, then push to GitHub (double-click) ====
set "REMOTE=https://github.com/zhifeilalala/flipbook.git"

call "%~dp0git-save.bat" nopause

git remote get-url origin >nul 2>nul
if errorlevel 1 (
  git remote add origin "%REMOTE%"
) else (
  git remote set-url origin "%REMOTE%"
)
git branch -M main

echo.
echo [..] Pushing to %REMOTE%
echo      If a GitHub sign-in window opens, sign in there yourself.
git push -u origin main
if errorlevel 1 (
  echo.
  echo [!] Push failed. Common causes: not signed in to GitHub, no access to this repo,
  echo     or the GitHub repo already has commits ^(e.g. a README^) - then run: git pull --rebase origin main
) else (
  echo.
  echo [ok] Pushed. https://github.com/zhifeilalala/flipbook
)
echo.
pause
