@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

rem ==== Flipbook one-click start ====
rem First run: installs Python / Node.js / FFmpeg with winget if missing,
rem then the backend and frontend packages. Later runs just start the app.

set "WINGET_ARGS=--exact --silent --accept-source-agreements --accept-package-agreements"

rem ---------- Python 3.11+ ----------
call :find_python
if not defined PY (
  call :need_winget || goto :fail
  echo [setup] Installing Python 3.12 with winget...
  winget install --id Python.Python.3.12 --scope user %WINGET_ARGS%
  call :refresh_path
  call :find_python
)
if not defined PY (
  echo [!] Python is still not available. Install Python 3.12 from https://www.python.org, then run start.bat again.
  goto :fail
)
echo [ok] Python: !PY!

rem ---------- Node.js ----------
where npm >nul 2>nul
if errorlevel 1 (
  call :need_winget || goto :fail
  echo [setup] Installing Node.js LTS with winget. Click "Yes" if Windows asks for permission...
  winget install --id OpenJS.NodeJS.LTS %WINGET_ARGS%
  call :refresh_path
  if exist "%ProgramFiles%\nodejs\npm.cmd" set "PATH=%ProgramFiles%\nodejs;!PATH!"
)
where npm >nul 2>nul || (
  echo [!] Node.js is still not available. Install the LTS version from https://nodejs.org, then run start.bat again.
  goto :fail
)
echo [ok] Node.js found

rem ---------- FFmpeg (only the Mock test model needs it) ----------
where ffmpeg >nul 2>nul
if errorlevel 1 (
  where winget >nul 2>nul && (
    echo [setup] Installing FFmpeg with winget...
    winget install --id Gyan.FFmpeg %WINGET_ARGS%
    call :refresh_path
  )
)
where ffmpeg >nul 2>nul && (echo [ok] FFmpeg found) || (echo [i] FFmpeg not found: the Mock test model will not work, everything else will.)

rem ---------- backend ----------
cd /d "%~dp0backend"
if exist ".venv\Scripts\python.exe" (
  rem An earlier interrupted install can leave pip broken: rebuild the environment then
  ".venv\Scripts\python.exe" -m pip --version >nul 2>nul || (
    echo [setup] Python environment is broken, rebuilding it...
    rmdir /s /q ".venv"
  )
)
if not exist ".venv\Scripts\python.exe" (
  echo [setup] Creating Python environment...
  !PY! -m venv .venv || goto :fail
)
rem Reinstall packages whenever requirements.txt changed since the last install
fc /b "requirements.txt" ".venv\requirements.installed" >nul 2>nul
if errorlevel 1 (
  echo [setup] Installing backend packages...
  ".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt || goto :fail
  copy /y "requirements.txt" ".venv\requirements.installed" >nul
)
if not exist "config.toml" copy "config.example.toml" "config.toml" >nul

rem ---------- frontend ----------
cd /d "%~dp0frontend"
fc /b "package.json" "node_modules\.package.installed" >nul 2>nul
if errorlevel 1 (
  echo [setup] Installing frontend packages, this takes a minute the first time...
  call npm install || goto :fail
  copy /y "package.json" "node_modules\.package.installed" >nul
)

echo.
echo Starting. Two windows will open: keep them open while you work.
cd /d "%~dp0backend"
start "Flipbook backend (port 8700)" cmd /k ".venv\Scripts\python.exe -m uvicorn app.main:app --port 8700 --reload --reload-dir app --timeout-graceful-shutdown 3"
cd /d "%~dp0frontend"
start "Flipbook frontend (port 5173)" cmd /k "npm run dev"

timeout /t 8 /nobreak >nul
start "" http://localhost:5173
exit /b 0


:find_python
set "PY="
for %%C in ("py -3.13" "py -3.12" "py -3.11" "python") do (
  if not defined PY (
    %%~C -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)" >nul 2>nul && set "PY=%%~C"
  )
)
if not defined PY if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY="%LOCALAPPDATA%\Programs\Python\Python312\python.exe""
exit /b 0

:need_winget
where winget >nul 2>nul && exit /b 0
echo [!] winget is not available on this Windows, so I cannot install the missing tools automatically.
echo     Install "App Installer" from the Microsoft Store, or install Python 3.12 and Node.js LTS by hand.
exit /b 1

:refresh_path
rem Pick up PATH changes made by the installers without reopening the window
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"`) do set "PATH=%%P"
exit /b 0

:fail
echo.
echo [!] Setup stopped. Read the message above, fix it, then run start.bat again.
pause
exit /b 1
