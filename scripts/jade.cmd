@echo off
rem Jade CLI launcher for Windows (Python 3.10+, standard library only).
setlocal
set "PYTHONPATH=%~dp0..\cli;%PYTHONPATH%"
if defined JADE_PYTHON (
  "%JADE_PYTHON%" -m jade_cli %*
) else (
  where py >nul 2>nul && (py -3 -m jade_cli %*) || (python -m jade_cli %*)
)
exit /b %ERRORLEVEL%
