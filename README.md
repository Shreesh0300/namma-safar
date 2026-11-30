# SafarSaathi — Bengaluru voice-first bus companion

SafarSaathi is an **independent commuter project** built for Bengaluru voice-first bus guidance (English, Hindi, and Kannada) using **community-maintained Bengaluru BMTC GTFS schedule data**. It is **not** an official BMTC application.

## Dataset Source, Attribution & Licence

- **Feed:** Bengaluru (BMTC) static GTFS (`karnataka/bengaluru/bus.zip`)
- **Distribution repository:** [`reclaimchennai/India_GTFS`](https://github.com/reclaimchennai/India_GTFS/blob/main/karnataka/README.md)
- **Download URL:** `https://github.com/reclaimchennai/India_GTFS/raw/refs/heads/main/karnataka/bengaluru/bus.zip`
- **Upstream producer:** [`Vonter/bmtc-gtfs`](https://github.com/Vonter/bmtc-gtfs) (plus routes compiled by reclaim.city)
- **Transit operator / authority:** Bengaluru Metropolitan Transport Corporation (BMTC), `https://mybmtc.karnataka.gov.in/english`
- **Licence:** Open Database License (**ODbL**) — attribution details are also stored in [backend/data/gtfs/ATTRIBUTION.md](backend/data/gtfs/ATTRIBUTION.md) and inside the imported SQLite database (`attributions`, `feed_info`, `metadata`).

## Current Limitations

- **Static scheduled service & estimated adult fares:** Route search checks active service calendars (`calendar.txt` / `calendar_dates.txt` in `Asia/Kolkata` timezone) and scheduled trip stop sequences/times (`stop_times.txt`, `transfers.txt`). Adult single-journey fares are priced from GTFS `fare_attributes.txt` and `fare_rules.txt` (`4,080` of `5,359` BMTC routes have mobile-ticketing fare matrices; routes/leg pairs absent from `fare_rules.txt` show `Fare unavailable` rather than guessing per-stop or per-km formulas). SafarSaathi does **not** include live GPS locations or real-time arrival predictions.
- **Simulated stop walkthrough:** Clicking **Start demo journey** and **Simulate next stop** steps through the scheduled stop sequence manually for demonstration; it does not track the commuter's live GPS position.
- **Voice input/output:** Uses browser Web Speech APIs (`SpeechRecognition` / `speechSynthesis`) with `en-IN`, `hi-IN`, and `kn-IN` recognition locales, Hindi/Kannada phrase & case-suffix parsing, and Devanagari/Kannada stop transliteration. When the browser has no `kn-IN` speech voice installed (common on default Windows installs), Kannada audio automatically falls back to `POST /api/tts/kn` (`edge-tts` neural voice) instead of mispronouncing Kannada through an English/Hindi voice (requires internet access, or install Windows **Kannada** speech voices under Settings → Time & language → Speech).
- **Direct + 1-transfer scope:** Returns up to 3 distinct itineraries (direct routes first; otherwise 1-transfer itineraries across matching `stop_id` or `transfers.txt` links).

## Quick Start with Docker (One Command)

No `.env` file or secret API keys are required. From the repository root:

```bash
docker compose up --build
```

Then open **http://localhost:3000** in Chrome.

- **Automatic first-run GTFS setup:** On first start with an empty Docker volume, the backend binds immediately and automatically downloads & imports the public BMTC GTFS feed in the background while keeping the UI accessible (`namma_gtfs_data` persists the SQLite database across restarts).
- **Optional environment variables:** See [`.env.example`](.env.example) if you want to customize `APP_PORT`, database paths, CORS origins, or the fallback Kannada voice. No OpenAI/Google/paid API keys are needed.

## Requirements

- Python 3.10+ (verified on Python 3.13)
- Node.js 18+
- Google Chrome recommended for browser speech recognition and speech synthesis

## Setup & GTFS Import (Windows)

### 1. Create the Python environment and install backend dependencies

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

### 2. Download and import the Bengaluru BMTC GTFS feed (one command)

From the repository root (`c:\safarsaathi_mvp`):

```powershell
backend\.venv\Scripts\python.exe backend\app\gtfs_importer.py
```

Or from `backend\`:

```powershell
.venv\Scripts\python.exe -m app.gtfs_importer
```

To import or **upgrade an existing database** from your local `backend\data\gtfs\bus.zip` without re-downloading (for example, to load GTFS fare tables into an older `bmtc.sqlite`):

```powershell
backend\.venv\Scripts\python.exe backend\app\gtfs_importer.py --skip-download
```

The importer downloads to a temporary `.part` file, verifies ZIP integrity and SHA-256 checksum, streams GTFS CSVs into a staging SQLite database, builds indexed pattern and stop tables, and atomically replaces `backend\data\gtfs\bmtc.sqlite` only after the full import succeeds. Normal app startup uses the imported SQLite database directly without re-downloading or rebuilding it.

### 3. Start the app

Double-click `run_windows.bat`, or open two terminals:

**Terminal 1 — Backend API (`http://127.0.0.1:8000`)**

```powershell
cd backend
.venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --reload --port 8000
```

**Terminal 2 — Frontend (`http://localhost:5173`)**

```powershell
cd frontend
npm install
npm run dev
```

## API Overview

- `GET /api/health` — Reports GTFS readiness (`gtfs_ready`), fare readiness (`fare_ready`), route/stop/trip/stop_time/fare counts, service date range, import timestamp, ZIP SHA-256, and attribution metadata. Returns `status: "setup_required"` if the database has not been imported yet (data-dependent endpoints return `503`).
- `GET /api/stops/search?q=...&limit=10` — Debounced stop autocomplete returning `stop_id`, `display_name`, `kannada_name` (from `translations.txt`), `stop_code`, `stop_lat`/`stop_lon`, `route_count`, `sample_routes`, `sample_headsigns`, and `duplicate_name_count`. Supports English, Hindi, and Kannada aliases and common Bengaluru spelling variants.
- `GET /api/locations` — Backward-compatible sorted list of distinct boardable stop names.
- `POST /api/plan` — Accepts `{ origin, origin_stop_id?, destination, destination_stop_id?, service_date? }`. Uses exact `stop_id` when supplied or resolves names via shared stop resolution (returning `409 AMBIGUOUS_STOP` with candidate stops when multiple boarding points match, e.g. `"Majestic"` or `"Central Silk Board"`). Each returned route includes a structured `fare` object (`currency`, `status`, `ticket_model`, `total_paise`, `total_rupees`, `total_display`, `basis`, `matched_fare_ids`, and per-leg `legs`). Distinguishes out-of-range dates (`DATE_OUT_OF_RANGE`), dates with no active service (`NO_ACTIVE_SERVICE`), and dates with no matching route (`NO_ROUTE_FOUND`).
- `POST /api/recover` — Accepts `{ current_stop, current_stop_id?, destination, destination_stop_id?, service_date? }` and shares the same GTFS planner and fare calculator as `/api/plan`, marking fares as estimated remaining fare from the current stop.
- `POST /api/tts/kn` — Kannada-only neural speech synthesis fallback (`audio/mpeg` via `edge-tts`) used automatically when `speechSynthesis.getVoices()` has no `kn-IN` voice.

## Verification & Tests

Run the offline backend test suite (uses synthetic local GTFS fixtures; no network required):

```powershell
backend\.venv\Scripts\python.exe -m unittest discover -s backend/tests -v
```

Run the frontend TypeScript check and production build:

```powershell
cd frontend
npm run build
```

## Sample Journeys (Bengaluru GTFS)

- **Direct:** `Kempegowda Bus Station(Majestic/KBS)` (`ZL5yEBlN`, Stop #29086) → `Electronic City` (`5X5TGqzP`, Stop #37036)
- **One transfer:** `Yeshwanthapura Bus Station` (`NM2mMltk`) → `White field Bus Stand` (`Bv2Ha4s7`) via `Mekhri Circle`
- **Missed-stop recovery:** Start a journey, click **I missed my stop**, select your current stop (e.g. `Central Silk Board`, `qg3wD8Qt`), and click **Find recovery route**.
