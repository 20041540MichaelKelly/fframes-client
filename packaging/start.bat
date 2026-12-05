@echo off
rem Start fframes-client locally (Windows). Needs Python 3 or Node.js.
cd /d "%~dp0app"
if "%PORT%"=="" set PORT=8080
echo fframes-client -^> http://localhost:%PORT%/   (close this window to stop)
start "" "http://localhost:%PORT%/"
where py >nul 2>nul && (py -3 -m http.server %PORT% --bind 127.0.0.1 & goto :eof)
where python >nul 2>nul && (python -m http.server %PORT% --bind 127.0.0.1 & goto :eof)
where node >nul 2>nul && (node ..\serve.mjs %PORT% & goto :eof)
echo Please install Python 3 or Node.js, or use the hosted app.
pause
