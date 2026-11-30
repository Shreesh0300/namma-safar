@echo off
cd /d "%~dp0"
start "SafarSaathi API" cmd /k "cd backend && python -m venv .venv && call .venv\Scripts\activate && python -m pip install -r requirements.txt && python -m uvicorn app.main:app --reload --port 8000"
start "SafarSaathi Frontend" cmd /k "cd frontend && npm install && npm run dev"
echo SafarSaathi is starting. Open http://localhost:5173 when Vite is ready.
echo If backend\data\gtfs\bmtc.sqlite is not imported yet, run: backend\.venv\Scripts\python.exe backend\app\gtfs_importer.py
