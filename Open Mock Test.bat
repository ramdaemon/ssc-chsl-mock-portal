@echo off
title SSC CHSL Mock Test Portal
cd /d "%~dp0"
where python >nul 2>&1
if errorlevel 1 (
    start "" "%~dp0index.html"
    exit /b 0
)
python -c "import http.server,threading,urllib.request,webbrowser,sys; p=8765; s=None; exec('try:\n s=http.server.ThreadingHTTPServer((\'127.0.0.1\',p),http.server.SimpleHTTPRequestHandler)\nexcept OSError:\n try:\n  if urllib.request.urlopen(f\'http://127.0.0.1:{p}/index.html\',timeout=1).status==200:\n   webbrowser.open(f\'http://127.0.0.1:{p}/\'); sys.exit(0)\n except Exception: pass\n for c in range(8766,8776):\n  try:\n   s=http.server.ThreadingHTTPServer((\'127.0.0.1\',c),http.server.SimpleHTTPRequestHandler); p=c; break\n  except OSError: pass\nif s is None: webbrowser.open(\'index.html\'); sys.exit(0)\nurl=f\'http://127.0.0.1:{p}/\'\nprint(f\'Client-side Mock Test Portal running at {url}\')\nprint(\'Keep this window open while practicing. Close it when finished.\')\nthreading.Timer(0.25,lambda:webbrowser.open(url)).start()\ns.serve_forever()')"
if errorlevel 1 (
    start "" "%~dp0index.html"
)
