@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

rem ==== Flipbook: save everything to git (double-click) ====
rem Committer is "huai". Keys, database and generated videos (backend/data, config.toml) are never committed.

where git >nul 2>nul
if errorlevel 1 (
  echo [setup] Git not found, installing with winget...
  winget install --id Git.Git --exact --silent --accept-source-agreements --accept-package-agreements
  set "PATH=%PATH%;C:\Program Files\Git\cmd"
)
where git >nul 2>nul
if errorlevel 1 (
  echo [!] Git is still not available. Install it from https://git-scm.com and run this again.
  goto :end
)

if not exist ".git" (
  git init -b main || goto :end
  echo [ok] New git repository created
)

git config user.name "huai"
git config core.autocrlf false
git config --get user.email >nul 2>nul || git config user.email "huai@localhost"

git add -A

rem Safety check: never commit secrets or local data
git diff --cached --name-only | findstr /i /c:"backend/data/" /c:"secret.key" /c:"backend/config.toml" /c:".venv/" /c:"node_modules/" >nul
if not errorlevel 1 (
  echo [!] Secrets or local data were about to be committed. Nothing was committed. Check .gitignore.
  git reset -q
  goto :end
)

git diff --cached --quiet
if not errorlevel 1 (
  echo [ok] Nothing changed since the last save.
  goto :end
)

if exist ".git-commit-msg.txt" (
  git commit -q -F ".git-commit-msg.txt" && del ".git-commit-msg.txt"
) else (
  git commit -q -m "Save progress %DATE% %TIME:~0,5%"
)
if errorlevel 1 goto :end
echo.
git log -1 --format="[ok] Saved: %%h  %%s  (by %%an)"
git log --oneline | find /c /v "" > "%TEMP%\fb_count.txt"
set /p N=<"%TEMP%\fb_count.txt"
echo [ok] !N! commit(s) in total

:end
if /i "%~1"=="nopause" exit /b 0
echo.
pause
