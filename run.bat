@echo off
rem EroPdf launcher - sets up the venv on first run, then starts the app.
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
  echo First run: creating a virtual environment...
  py -3 -m venv .venv || python -m venv .venv || goto :nopython
  ".venv\Scripts\python.exe" -m pip install --upgrade pip >nul
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :nodeps
)

".venv\Scripts\python.exe" app.py
goto :eof

:nopython
echo Could not find Python 3. Install it from python.org and try again.
pause
goto :eof

:nodeps
echo Could not install the dependencies (flask, pymupdf).
pause
