from __future__ import annotations

import argparse
import csv
import hashlib
import io
import os
import sqlite3
import sys
import urllib.error
import urllib.request
import zipfile
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable, Optional

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.gtfs_common import (
    DEFAULT_DB_PATH,
    DEFAULT_TIMEZONE,
    DEFAULT_ZIP_PATH,
    FALLBACK_FEED_URLS,
    SOURCE_FEED_URL,
    SOURCE_LICENCE,
    SOURCE_README_URL,
    compact_text,
    normalize_text,
    parse_gtfs_time_seconds,
    parse_price_paise,
)

BATCH_SIZE = 25_000


class GTFSImportError(RuntimeError):
    """Raised when downloading, validating, or importing a GTFS archive fails."""


def sha256_file(path: Path) -> str:
    """Compute SHA-256 hex digest for a file in streaming chunks."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def _download_single_url(url: str, part_path: Path, timeout: int = 120) -> None:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "SafarSaathi-GTFS-Importer/1.0"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        with part_path.open("wb") as out:
            while chunk := response.read(1024 * 1024):
                out.write(chunk)


def download_gtfs_zip(
    zip_path: Path,
    url: str = SOURCE_FEED_URL,
    fallback_urls: tuple[str, ...] = FALLBACK_FEED_URLS,
    timeout: int = 120,
) -> str:
    """Download the GTFS ZIP atomically to zip_path and return the URL that succeeded."""
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = zip_path.with_name(f"{zip_path.name}.part.{os.getpid()}")

    candidate_urls = [url]
    if url == SOURCE_FEED_URL:
        candidate_urls.extend(u for u in fallback_urls if u != url)

    errors: list[str] = []
    succeeded_url: Optional[str] = None
    try:
        for candidate in candidate_urls:
            try:
                _download_single_url(candidate, part_path, timeout=timeout)
                if not zipfile.is_zipfile(part_path):
                    raise GTFSImportError(f"Downloaded payload from {candidate} is not a valid ZIP archive.")
                os.replace(part_path, zip_path)
                succeeded_url = candidate
                break
            except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, GTFSImportError) as exc:
                errors.append(f"{candidate}: {exc}")
                if part_path.exists():
                    part_path.unlink(missing_ok=True)
    finally:
        if part_path.exists():
            part_path.unlink(missing_ok=True)

    if not succeeded_url:
        raise GTFSImportError("Failed to download GTFS ZIP:\n  - " + "\n  - ".join(errors))
    return succeeded_url


def _iter_csv_rows(zf: zipfile.ZipFile, filename: str) -> Iterable[dict[str, str]]:
    with zf.open(filename) as raw:
        wrapper = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        reader = csv.DictReader(wrapper)
        for row in reader:
            yield {str(k).strip(): (v.strip() if isinstance(v, str) else "") for k, v in row.items() if k is not None}


def _to_int(value: Optional[str], default: int = 0) -> int:
    if value is None or value == "":
        return default
    return int(float(value))


def _to_optional_int(value: Optional[str]) -> Optional[int]:
    if value is None or value == "":
        return None
    return int(float(value))


def _to_optional_float(value: Optional[str]) -> Optional[float]:
    if value is None or value == "":
        return None
    return float(value)


def _create_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE agency (
            agency_id TEXT PRIMARY KEY,
            agency_name TEXT NOT NULL,
            agency_url TEXT,
            agency_timezone TEXT NOT NULL,
            agency_lang TEXT
        );

        CREATE TABLE feed_info (
            feed_publisher_name TEXT,
            feed_publisher_url TEXT,
            feed_lang TEXT,
            feed_start_date TEXT,
            feed_end_date TEXT,
            feed_version TEXT,
            feed_contact_email TEXT,
            feed_contact_url TEXT
        );

        CREATE TABLE attributions (
            attribution_id TEXT,
            organization_name TEXT,
            is_producer INTEGER DEFAULT 0,
            is_operator INTEGER DEFAULT 0,
            is_authority INTEGER DEFAULT 0,
            attribution_url TEXT
        );

        CREATE TABLE routes (
            route_id TEXT PRIMARY KEY,
            agency_id TEXT,
            route_short_name TEXT,
            route_long_name TEXT,
            route_desc TEXT,
            route_type INTEGER DEFAULT 3,
            route_url TEXT
        );

        CREATE TABLE stops (
            stop_id TEXT PRIMARY KEY,
            stop_code TEXT,
            stop_name TEXT NOT NULL,
            stop_name_norm TEXT NOT NULL,
            stop_name_compact TEXT NOT NULL,
            stop_desc TEXT,
            stop_lat REAL,
            stop_lon REAL,
            zone_id TEXT,
            location_type TEXT,
            parent_station TEXT,
            platform_code TEXT,
            wheelchair_boarding TEXT,
            kannada_name TEXT,
            kannada_name_norm TEXT,
            trip_count INTEGER NOT NULL DEFAULT 0,
            route_count INTEGER NOT NULL DEFAULT 0,
            sample_routes TEXT,
            sample_headsigns TEXT
        );

        CREATE TABLE translations (
            table_name TEXT NOT NULL,
            field_name TEXT NOT NULL,
            record_id TEXT NOT NULL,
            language TEXT NOT NULL,
            translation TEXT NOT NULL,
            translation_norm TEXT NOT NULL
        );

        CREATE TABLE calendar (
            service_id TEXT PRIMARY KEY,
            monday INTEGER NOT NULL,
            tuesday INTEGER NOT NULL,
            wednesday INTEGER NOT NULL,
            thursday INTEGER NOT NULL,
            friday INTEGER NOT NULL,
            saturday INTEGER NOT NULL,
            sunday INTEGER NOT NULL,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL
        );

        CREATE TABLE calendar_dates (
            service_id TEXT NOT NULL,
            date TEXT NOT NULL,
            exception_type INTEGER NOT NULL
        );

        CREATE TABLE transfers (
            from_stop_id TEXT NOT NULL,
            to_stop_id TEXT NOT NULL,
            transfer_type INTEGER NOT NULL DEFAULT 0,
            min_transfer_time INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE trips (
            trip_id TEXT PRIMARY KEY,
            route_id TEXT NOT NULL,
            service_id TEXT NOT NULL,
            pattern_id INTEGER,
            trip_headsign TEXT,
            trip_short_name TEXT,
            direction_id TEXT,
            shape_id TEXT
        );

        CREATE TABLE patterns (
            pattern_id INTEGER PRIMARY KEY,
            route_id TEXT NOT NULL,
            direction_id TEXT,
            trip_headsign TEXT
        );

        CREATE TABLE pattern_stops (
            pattern_id INTEGER NOT NULL,
            stop_sequence INTEGER NOT NULL,
            stop_id TEXT NOT NULL,
            pickup_type INTEGER NOT NULL DEFAULT 0,
            drop_off_type INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE stop_times (
            trip_id TEXT NOT NULL,
            stop_sequence INTEGER NOT NULL,
            stop_id TEXT NOT NULL,
            arrival_sec INTEGER,
            departure_sec INTEGER,
            arrival_time TEXT,
            departure_time TEXT,
            pickup_type INTEGER NOT NULL DEFAULT 0,
            drop_off_type INTEGER NOT NULL DEFAULT 0,
            shape_dist_traveled REAL
        );

        CREATE TABLE shapes (
            shape_id TEXT NOT NULL,
            shape_pt_sequence INTEGER NOT NULL,
            shape_pt_lat REAL NOT NULL,
            shape_pt_lon REAL NOT NULL,
            shape_dist_traveled REAL
        );

        CREATE TABLE fare_attributes (
            fare_id TEXT PRIMARY KEY,
            price_paise INTEGER NOT NULL,
            price_text TEXT NOT NULL,
            currency_type TEXT NOT NULL,
            payment_method INTEGER NOT NULL DEFAULT 0,
            transfers INTEGER,
            transfer_duration INTEGER,
            agency_id TEXT
        );

        CREATE TABLE fare_rules (
            fare_id TEXT NOT NULL,
            route_id TEXT NOT NULL DEFAULT '',
            origin_id TEXT NOT NULL DEFAULT '',
            destination_id TEXT NOT NULL DEFAULT '',
            contains_id TEXT NOT NULL DEFAULT ''
        );
        """
    )


def _create_indexes(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE INDEX idx_stops_name_norm ON stops(stop_name_norm);
        CREATE INDEX idx_stops_name_compact ON stops(stop_name_compact);
        CREATE INDEX idx_stops_kannada_norm ON stops(kannada_name_norm);
        CREATE INDEX idx_stops_zone ON stops(zone_id);
        CREATE INDEX idx_stops_trip_count ON stops(trip_count DESC);

        CREATE INDEX idx_translations_lookup ON translations(table_name, field_name, record_id);
        CREATE INDEX idx_translations_norm ON translations(translation_norm);

        CREATE INDEX idx_calendar_dates_date ON calendar_dates(date);
        CREATE INDEX idx_calendar_dates_service ON calendar_dates(service_id, date);

        CREATE INDEX idx_transfers_from ON transfers(from_stop_id, to_stop_id);
        CREATE INDEX idx_transfers_to ON transfers(to_stop_id, from_stop_id);

        CREATE INDEX idx_trips_route ON trips(route_id);
        CREATE INDEX idx_trips_service ON trips(service_id);
        CREATE INDEX idx_trips_pattern_service ON trips(pattern_id, service_id);

        CREATE INDEX idx_pattern_stops_stop ON pattern_stops(stop_id, pattern_id, stop_sequence);
        CREATE INDEX idx_pattern_stops_pid_seq ON pattern_stops(pattern_id, stop_sequence);

        CREATE INDEX idx_stop_times_stop_trip ON stop_times(stop_id, trip_id, stop_sequence);

        CREATE INDEX idx_shapes_id_seq ON shapes(shape_id, shape_pt_sequence);

        CREATE INDEX idx_fare_rules_lookup ON fare_rules(route_id, origin_id, destination_id);
        CREATE INDEX idx_fare_rules_fare_id ON fare_rules(fare_id);
        """
    )


def _build_patterns_and_stop_stats(conn: sqlite3.Connection) -> tuple[int, int]:
    """Deduplicate trip stop sequences into patterns and compute per-stop service summaries."""
    trip_meta: dict[str, tuple[str, str, str]] = {}
    for row in conn.execute("SELECT trip_id, route_id, COALESCE(direction_id, ''), COALESCE(trip_headsign, '') FROM trips"):
        trip_meta[row[0]] = (row[1], row[2], row[3])

    route_short_names: dict[str, str] = {}
    for row in conn.execute("SELECT route_id, COALESCE(NULLIF(route_short_name, ''), NULLIF(route_long_name, ''), route_id) FROM routes"):
        route_short_names[row[0]] = row[1]

    pattern_ids: dict[tuple[str, str, str, tuple[tuple[str, int, int], ...]], int] = {}
    pattern_rows: list[tuple[int, str, str, str]] = []
    pattern_stop_rows: list[tuple[int, int, str, int, int]] = []
    trip_pattern_updates: list[tuple[int, str]] = []

    stop_trip_counts: dict[str, int] = defaultdict(int)
    stop_routes: dict[str, set[str]] = defaultdict(set)
    stop_headsigns: dict[str, set[str]] = defaultdict(set)

    current_trip: Optional[str] = None
    current_seq: list[tuple[int, str, int, int]] = []

    def flush_trip(tid: str, seq_rows: list[tuple[int, str, int, int]]) -> None:
        meta = trip_meta.get(tid)
        if not meta or not seq_rows:
            return
        route_id, direction_id, headsign = meta
        route_label = route_short_names.get(route_id, route_id)
        seen_in_trip: set[str] = set()
        sig_stops: list[tuple[str, int, int]] = []
        for _, sid, ptype, dtype in seq_rows:
            sig_stops.append((sid, ptype, dtype))
            if sid not in seen_in_trip:
                seen_in_trip.add(sid)
                stop_trip_counts[sid] += 1
                if len(stop_routes[sid]) < 12:
                    stop_routes[sid].add(route_label)
                if headsign and len(stop_headsigns[sid]) < 10:
                    stop_headsigns[sid].add(headsign)

        sig = (route_id, direction_id, headsign, tuple(sig_stops))
        pid = pattern_ids.get(sig)
        if pid is None:
            pid = len(pattern_ids) + 1
            pattern_ids[sig] = pid
            pattern_rows.append((pid, route_id, direction_id, headsign))
            for seq_num, sid, ptype, dtype in seq_rows:
                pattern_stop_rows.append((pid, seq_num, sid, ptype, dtype))
        trip_pattern_updates.append((pid, tid))

    cursor = conn.execute(
        "SELECT trip_id, stop_sequence, stop_id, pickup_type, drop_off_type FROM stop_times ORDER BY trip_id, stop_sequence"
    )
    for row in cursor:
        tid = row[0]
        if current_trip is not None and tid != current_trip:
            flush_trip(current_trip, current_seq)
            current_seq = []
        current_trip = tid
        current_seq.append((row[1], row[2], row[3], row[4]))
    if current_trip is not None and current_seq:
        flush_trip(current_trip, current_seq)

    conn.executemany("INSERT INTO patterns(pattern_id, route_id, direction_id, trip_headsign) VALUES (?, ?, ?, ?)", pattern_rows)
    conn.executemany(
        "INSERT INTO pattern_stops(pattern_id, stop_sequence, stop_id, pickup_type, drop_off_type) VALUES (?, ?, ?, ?, ?)",
        pattern_stop_rows,
    )
    conn.executemany("UPDATE trips SET pattern_id = ? WHERE trip_id = ?", trip_pattern_updates)

    # Compute accurate total route counts per stop using pattern_stops -> patterns.
    route_counts_by_stop: dict[str, int] = {}
    for row in conn.execute(
        """
        SELECT ps.stop_id, COUNT(DISTINCT p.route_id)
        FROM pattern_stops ps
        JOIN patterns p ON p.pattern_id = ps.pattern_id
        GROUP BY ps.stop_id
        """
    ):
        route_counts_by_stop[row[0]] = row[1]

    stop_updates = []
    for sid, tcount in stop_trip_counts.items():
        routes_preview = ", ".join(sorted(stop_routes[sid])[:6])
        heads_preview = ", ".join(sorted(stop_headsigns[sid])[:4])
        stop_updates.append((tcount, route_counts_by_stop.get(sid, len(stop_routes[sid])), routes_preview, heads_preview, sid))

    conn.executemany(
        "UPDATE stops SET trip_count = ?, route_count = ?, sample_routes = ?, sample_headsigns = ? WHERE stop_id = ?",
        stop_updates,
    )
    return len(pattern_rows), len(stop_updates)


def import_gtfs_zip(
    zip_path: Path = DEFAULT_ZIP_PATH,
    db_path: Path = DEFAULT_DB_PATH,
    source_url: str = SOURCE_FEED_URL,
    downloaded_from: Optional[str] = None,
    post_load_hook: Optional[Callable[[sqlite3.Connection], None]] = None,
) -> dict[str, object]:
    """Import a GTFS ZIP archive into a staging SQLite database and swap atomically on success."""
    if not zip_path.exists():
        raise GTFSImportError(f"GTFS ZIP not found at '{zip_path}'.")
    if not zipfile.is_zipfile(zip_path):
        raise GTFSImportError(f"File at '{zip_path}' is not a valid ZIP archive.")

    db_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_db_path = db_path.with_name(f"{db_path.name}.tmp.{os.getpid()}")
    if tmp_db_path.exists():
        tmp_db_path.unlink()

    zip_sha = sha256_file(zip_path)
    imported_at = datetime.now(timezone.utc).isoformat()
    conn: Optional[sqlite3.Connection] = None

    try:
        with zipfile.ZipFile(zip_path, "r") as zf:
            names = set(zf.namelist())
            required_files = {"agency.txt", "routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
            missing = sorted(required_files - names)
            if missing:
                raise GTFSImportError(f"GTFS archive is missing required files: {', '.join(missing)}")
            if "calendar.txt" not in names and "calendar_dates.txt" not in names:
                raise GTFSImportError("GTFS archive must include calendar.txt, calendar_dates.txt, or both.")

            conn = sqlite3.connect(str(tmp_db_path))
            conn.execute("PRAGMA journal_mode = OFF")
            conn.execute("PRAGMA synchronous = OFF")
            conn.execute("PRAGMA temp_store = MEMORY")
            _create_schema(conn)

            # 1. Agency
            agency_rows = [
                (
                    r.get("agency_id") or "AGENCY",
                    r.get("agency_name") or "Unknown Agency",
                    r.get("agency_url", ""),
                    r.get("agency_timezone") or DEFAULT_TIMEZONE,
                    r.get("agency_lang", ""),
                )
                for r in _iter_csv_rows(zf, "agency.txt")
            ]
            if not agency_rows:
                raise GTFSImportError("agency.txt has no records.")
            conn.executemany(
                "INSERT INTO agency(agency_id, agency_name, agency_url, agency_timezone, agency_lang) VALUES (?, ?, ?, ?, ?)",
                agency_rows,
            )
            agency_timezone = agency_rows[0][3] or DEFAULT_TIMEZONE

            # 2. Optional feed_info.txt
            feed_start: Optional[str] = None
            feed_end: Optional[str] = None
            if "feed_info.txt" in names:
                fi_rows = []
                for r in _iter_csv_rows(zf, "feed_info.txt"):
                    if r.get("feed_start_date"):
                        feed_start = r["feed_start_date"]
                    if r.get("feed_end_date"):
                        feed_end = r["feed_end_date"]
                    fi_rows.append(
                        (
                            r.get("feed_publisher_name", ""),
                            r.get("feed_publisher_url", ""),
                            r.get("feed_lang", ""),
                            r.get("feed_start_date", ""),
                            r.get("feed_end_date", ""),
                            r.get("feed_version", ""),
                            r.get("feed_contact_email", ""),
                            r.get("feed_contact_url", ""),
                        )
                    )
                if fi_rows:
                    conn.executemany(
                        """
                        INSERT INTO feed_info(
                            feed_publisher_name, feed_publisher_url, feed_lang,
                            feed_start_date, feed_end_date, feed_version,
                            feed_contact_email, feed_contact_url
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        fi_rows,
                    )

            # 3. Optional attributions.txt
            if "attributions.txt" in names:
                attr_rows = [
                    (
                        r.get("attribution_id", ""),
                        r.get("organization_name", ""),
                        _to_int(r.get("is_producer"), 0),
                        _to_int(r.get("is_operator"), 0),
                        _to_int(r.get("is_authority"), 0),
                        r.get("attribution_url", ""),
                    )
                    for r in _iter_csv_rows(zf, "attributions.txt")
                ]
                if attr_rows:
                    conn.executemany(
                        """
                        INSERT INTO attributions(
                            attribution_id, organization_name, is_producer,
                            is_operator, is_authority, attribution_url
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        attr_rows,
                    )

            # 4. Optional translations.txt (relevant stop-name translations)
            kannada_stop_names: dict[str, str] = {}
            if "translations.txt" in names:
                trans_batch = []
                for r in _iter_csv_rows(zf, "translations.txt"):
                    table_name = r.get("table_name", "")
                    field_name = r.get("field_name", "")
                    record_id = r.get("record_id", "")
                    language = r.get("language", "")
                    translation = r.get("translation", "")
                    if table_name == "stops" and field_name == "stop_name" and record_id and translation:
                        trans_batch.append(
                            (table_name, field_name, record_id, language, translation, normalize_text(translation))
                        )
                        if language.lower().startswith("kn") and record_id not in kannada_stop_names:
                            kannada_stop_names[record_id] = translation
                if trans_batch:
                    conn.executemany(
                        """
                        INSERT INTO translations(table_name, field_name, record_id, language, translation, translation_norm)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        trans_batch,
                    )

            # 5. Stops
            stop_rows = []
            for r in _iter_csv_rows(zf, "stops.txt"):
                sid = str(r["stop_id"])
                sname = r["stop_name"]
                kn_name = kannada_stop_names.get(sid, "")
                stop_rows.append(
                    (
                        sid,
                        r.get("stop_code", ""),
                        sname,
                        normalize_text(sname),
                        compact_text(sname),
                        r.get("stop_desc", ""),
                        _to_optional_float(r.get("stop_lat")),
                        _to_optional_float(r.get("stop_lon")),
                        r.get("zone_id", ""),
                        r.get("location_type", ""),
                        r.get("parent_station", ""),
                        r.get("platform_code", ""),
                        r.get("wheelchair_boarding", ""),
                        kn_name,
                        normalize_text(kn_name),
                    )
                )
            if not stop_rows:
                raise GTFSImportError("stops.txt has no records.")
            conn.executemany(
                """
                INSERT INTO stops(
                    stop_id, stop_code, stop_name, stop_name_norm, stop_name_compact,
                    stop_desc, stop_lat, stop_lon, zone_id, location_type,
                    parent_station, platform_code, wheelchair_boarding, kannada_name, kannada_name_norm
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                stop_rows,
            )

            # 6. Routes
            route_rows = [
                (
                    str(r["route_id"]),
                    r.get("agency_id", ""),
                    r.get("route_short_name", ""),
                    r.get("route_long_name", ""),
                    r.get("route_desc", ""),
                    _to_int(r.get("route_type"), 3),
                    r.get("route_url", ""),
                )
                for r in _iter_csv_rows(zf, "routes.txt")
            ]
            if not route_rows:
                raise GTFSImportError("routes.txt has no records.")
            conn.executemany(
                """
                INSERT INTO routes(route_id, agency_id, route_short_name, route_long_name, route_desc, route_type, route_url)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                route_rows,
            )

            # 7. Calendar & calendar_dates
            service_dates_seen: list[str] = []
            cal_count = 0
            if "calendar.txt" in names:
                cal_rows = []
                for r in _iter_csv_rows(zf, "calendar.txt"):
                    sdate = r["start_date"]
                    edate = r["end_date"]
                    service_dates_seen.extend((sdate, edate))
                    cal_rows.append(
                        (
                            str(r["service_id"]),
                            _to_int(r["monday"]),
                            _to_int(r["tuesday"]),
                            _to_int(r["wednesday"]),
                            _to_int(r["thursday"]),
                            _to_int(r["friday"]),
                            _to_int(r["saturday"]),
                            _to_int(r["sunday"]),
                            sdate,
                            edate,
                        )
                    )
                cal_count = len(cal_rows)
                if cal_rows:
                    conn.executemany(
                        """
                        INSERT INTO calendar(
                            service_id, monday, tuesday, wednesday, thursday,
                            friday, saturday, sunday, start_date, end_date
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        cal_rows,
                    )

            cd_count = 0
            if "calendar_dates.txt" in names:
                cd_rows = []
                for r in _iter_csv_rows(zf, "calendar_dates.txt"):
                    exc_type = _to_int(r["exception_type"])
                    if exc_type == 1:
                        service_dates_seen.append(r["date"])
                    cd_rows.append((str(r["service_id"]), r["date"], exc_type))
                cd_count = len(cd_rows)
                if cd_rows:
                    conn.executemany(
                        "INSERT INTO calendar_dates(service_id, date, exception_type) VALUES (?, ?, ?)",
                        cd_rows,
                    )

            if cal_count == 0 and cd_count == 0:
                raise GTFSImportError("Neither calendar.txt nor calendar_dates.txt contains any service rows.")

            # 8. Optional transfers.txt
            if "transfers.txt" in names:
                transfer_rows = [
                    (
                        str(r["from_stop_id"]),
                        str(r["to_stop_id"]),
                        _to_int(r.get("transfer_type"), 0),
                        _to_int(r.get("min_transfer_time"), 0),
                    )
                    for r in _iter_csv_rows(zf, "transfers.txt")
                ]
                if transfer_rows:
                    conn.executemany(
                        "INSERT INTO transfers(from_stop_id, to_stop_id, transfer_type, min_transfer_time) VALUES (?, ?, ?, ?)",
                        transfer_rows,
                    )

            # 9. Trips (stream in batches)
            trip_count = 0
            trip_batch = []
            for r in _iter_csv_rows(zf, "trips.txt"):
                trip_batch.append(
                    (
                        str(r["trip_id"]),
                        str(r["route_id"]),
                        str(r["service_id"]),
                        r.get("trip_headsign", ""),
                        r.get("trip_short_name", ""),
                        r.get("direction_id", ""),
                        r.get("shape_id", ""),
                    )
                )
                trip_count += 1
                if len(trip_batch) >= BATCH_SIZE:
                    conn.executemany(
                        """
                        INSERT INTO trips(trip_id, route_id, service_id, trip_headsign, trip_short_name, direction_id, shape_id)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        trip_batch,
                    )
                    trip_batch.clear()
            if trip_batch:
                conn.executemany(
                    """
                    INSERT INTO trips(trip_id, route_id, service_id, trip_headsign, trip_short_name, direction_id, shape_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    trip_batch,
                )
            if trip_count == 0:
                raise GTFSImportError("trips.txt has no records.")

            # 10. Stop times (stream in batches, then index by (trip_id, stop_sequence))
            stop_time_count = 0
            st_batch = []
            for r in _iter_csv_rows(zf, "stop_times.txt"):
                arr_raw = r.get("arrival_time", "")
                dep_raw = r.get("departure_time", "")
                arr_sec = parse_gtfs_time_seconds(arr_raw)
                dep_sec = parse_gtfs_time_seconds(dep_raw)
                if arr_sec is None:
                    arr_sec = dep_sec
                if dep_sec is None:
                    dep_sec = arr_sec
                st_batch.append(
                    (
                        str(r["trip_id"]),
                        int(r["stop_sequence"]),
                        str(r["stop_id"]),
                        arr_sec,
                        dep_sec,
                        arr_raw or dep_raw,
                        dep_raw or arr_raw,
                        _to_int(r.get("pickup_type"), 0),
                        _to_int(r.get("drop_off_type"), 0),
                        _to_optional_float(r.get("shape_dist_traveled")),
                    )
                )
                stop_time_count += 1
                if len(st_batch) >= BATCH_SIZE:
                    conn.executemany(
                        """
                        INSERT INTO stop_times(
                            trip_id, stop_sequence, stop_id, arrival_sec, departure_sec,
                            arrival_time, departure_time, pickup_type, drop_off_type, shape_dist_traveled
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        st_batch,
                    )
                    st_batch.clear()
            if st_batch:
                conn.executemany(
                    """
                    INSERT INTO stop_times(
                        trip_id, stop_sequence, stop_id, arrival_sec, departure_sec,
                        arrival_time, departure_time, pickup_type, drop_off_type, shape_dist_traveled
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    st_batch,
                )
            if stop_time_count == 0:
                raise GTFSImportError("stop_times.txt has no records.")

            # 10b. Optional shapes.txt (stream in batches for accurate road polyline display)
            shape_point_count = 0
            distinct_shapes: set[str] = set()
            if "shapes.txt" in names:
                sh_batch = []
                for r in _iter_csv_rows(zf, "shapes.txt"):
                    sh_id = str(r.get("shape_id", "")).strip()
                    lat = _to_optional_float(r.get("shape_pt_lat"))
                    lon = _to_optional_float(r.get("shape_pt_lon"))
                    if not sh_id or lat is None or lon is None:
                        continue
                    sh_seq = _to_int(r.get("shape_pt_sequence"), 0)
                    sh_dist = _to_optional_float(r.get("shape_dist_traveled"))
                    sh_batch.append((sh_id, sh_seq, lat, lon, sh_dist))
                    distinct_shapes.add(sh_id)
                    shape_point_count += 1
                    if len(sh_batch) >= BATCH_SIZE:
                        conn.executemany(
                            """
                            INSERT INTO shapes(shape_id, shape_pt_sequence, shape_pt_lat, shape_pt_lon, shape_dist_traveled)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            sh_batch,
                        )
                        sh_batch.clear()
                if sh_batch:
                    conn.executemany(
                        """
                        INSERT INTO shapes(shape_id, shape_pt_sequence, shape_pt_lat, shape_pt_lon, shape_dist_traveled)
                        VALUES (?, ?, ?, ?, ?)
                        """,
                        sh_batch,
                    )
            shape_count = len(distinct_shapes)

            # 11. Optional fare_attributes.txt and fare_rules.txt (stream in batches)
            fare_attribute_count = 0
            if "fare_attributes.txt" in names:
                fa_rows = []
                for r in _iter_csv_rows(zf, "fare_attributes.txt"):
                    fare_id = str(r["fare_id"])
                    price_raw = r.get("price", "")
                    price_paise = parse_price_paise(price_raw)
                    if price_paise is None:
                        continue
                    fa_rows.append(
                        (
                            fare_id,
                            price_paise,
                            price_raw,
                            r.get("currency_type") or "INR",
                            _to_int(r.get("payment_method"), 0),
                            _to_optional_int(r.get("transfers")),
                            _to_optional_int(r.get("transfer_duration")),
                            r.get("agency_id", ""),
                        )
                    )
                fare_attribute_count = len(fa_rows)
                if fa_rows:
                    conn.executemany(
                        """
                        INSERT INTO fare_attributes(
                            fare_id, price_paise, price_text, currency_type,
                            payment_method, transfers, transfer_duration, agency_id
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        fa_rows,
                    )

            fare_rule_count = 0
            if "fare_rules.txt" in names:
                fr_batch = []
                for r in _iter_csv_rows(zf, "fare_rules.txt"):
                    fr_batch.append(
                        (
                            str(r["fare_id"]),
                            str(r.get("route_id", "")),
                            str(r.get("origin_id", "")),
                            str(r.get("destination_id", "")),
                            str(r.get("contains_id", "")),
                        )
                    )
                    fare_rule_count += 1
                    if len(fr_batch) >= BATCH_SIZE:
                        conn.executemany(
                            """
                            INSERT INTO fare_rules(fare_id, route_id, origin_id, destination_id, contains_id)
                            VALUES (?, ?, ?, ?, ?)
                            """,
                            fr_batch,
                        )
                        fr_batch.clear()
                if fr_batch:
                    conn.executemany(
                        """
                        INSERT INTO fare_rules(fare_id, route_id, origin_id, destination_id, contains_id)
                        VALUES (?, ?, ?, ?, ?)
                        """,
                        fr_batch,
                    )

            if post_load_hook is not None:
                post_load_hook(conn)

            # Build stop_times trip-order index first so pattern extraction streams in O(1) memory.
            conn.execute("CREATE INDEX idx_stop_times_trip_seq ON stop_times(trip_id, stop_sequence)")
            pattern_count, boardable_stop_count = _build_patterns_and_stop_stats(conn)
            _create_indexes(conn)

            service_start = feed_start or (min(service_dates_seen) if service_dates_seen else "")
            service_end = feed_end or (max(service_dates_seen) if service_dates_seen else "")
            if service_dates_seen:
                if not service_start or min(service_dates_seen) < service_start:
                    service_start = min(service_dates_seen)
                if not service_end or max(service_dates_seen) > service_end:
                    service_end = max(service_dates_seen)

            meta_rows = [
                ("source_url", source_url),
                ("source_readme_url", SOURCE_README_URL),
                ("downloaded_from", downloaded_from or f"local:{zip_path.name}"),
                ("zip_sha256", zip_sha),
                ("imported_at", imported_at),
                ("agency_timezone", agency_timezone),
                ("feed_start_date", feed_start or service_start),
                ("feed_end_date", feed_end or service_end),
                ("service_start_date", service_start),
                ("service_end_date", service_end),
                ("route_count", str(len(route_rows))),
                ("stop_count", str(len(stop_rows))),
                ("boardable_stop_count", str(boardable_stop_count)),
                ("trip_count", str(trip_count)),
                ("pattern_count", str(pattern_count)),
                ("stop_time_count", str(stop_time_count)),
                ("shape_count", str(shape_count)),
                ("shape_point_count", str(shape_point_count)),
                ("fare_attribute_count", str(fare_attribute_count)),
                ("fare_rule_count", str(fare_rule_count)),
                ("licence", SOURCE_LICENCE),
            ]
            conn.executemany("INSERT INTO metadata(key, value) VALUES (?, ?)", meta_rows)
            conn.execute("ANALYZE")
            conn.commit()
            conn.close()
            conn = None

        os.replace(tmp_db_path, db_path)
        return {
            "db_path": str(db_path),
            "zip_path": str(zip_path),
            "zip_sha256": zip_sha,
            "imported_at": imported_at,
            "routes": len(route_rows),
            "stops": len(stop_rows),
            "boardable_stops": boardable_stop_count,
            "trips": trip_count,
            "patterns": pattern_count,
            "stop_times": stop_time_count,
            "shapes": shape_count,
            "shape_points": shape_point_count,
            "fare_attributes": fare_attribute_count,
            "fare_rules": fare_rule_count,
            "service_start_date": service_start,
            "service_end_date": service_end,
            "agency_timezone": agency_timezone,
        }
    except Exception as exc:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        if tmp_db_path.exists():
            tmp_db_path.unlink(missing_ok=True)
        if isinstance(exc, GTFSImportError):
            raise
        raise GTFSImportError(f"GTFS import failed: {exc}") from exc


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Download and/or import Bengaluru BMTC GTFS data into a local SQLite database."
    )
    parser.add_argument("--zip", dest="zip_path", type=Path, default=DEFAULT_ZIP_PATH, help="Path to GTFS bus.zip")
    parser.add_argument("--db", dest="db_path", type=Path, default=DEFAULT_DB_PATH, help="Output SQLite database path")
    parser.add_argument("--url", dest="url", default=SOURCE_FEED_URL, help="GTFS ZIP download URL")
    parser.add_argument(
        "--skip-download",
        action="store_true",
        help="Import from the existing local --zip file without downloading.",
    )
    args = parser.parse_args(argv)

    downloaded_from: Optional[str] = None
    if not args.skip_download:
        print(f"Downloading BMTC GTFS feed to {args.zip_path} ...")
        downloaded_from = download_gtfs_zip(args.zip_path, url=args.url)
        print(f"Downloaded from {downloaded_from}")
    else:
        print(f"Using existing local GTFS archive at {args.zip_path} ...")

    print(f"Importing GTFS feed into {args.db_path} ...")
    summary = import_gtfs_zip(
        zip_path=args.zip_path,
        db_path=args.db_path,
        source_url=args.url,
        downloaded_from=downloaded_from,
    )
    print(
        "Import complete: "
        f"{summary['routes']} routes, {summary['stops']} stops ({summary['boardable_stops']} boardable), "
        f"{summary['trips']} trips ({summary['patterns']} patterns), {summary['stop_times']} stop_times, "
        f"{summary['shapes']} shapes ({summary['shape_points']} pts), "
        f"{summary['fare_attributes']} fare_attributes, {summary['fare_rules']} fare_rules | "
        f"service {summary['service_start_date']}..{summary['service_end_date']} | sha256={summary['zip_sha256']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
