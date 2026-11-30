from __future__ import annotations

from bisect import bisect_left
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from difflib import SequenceMatcher
import math
from pathlib import Path
import re
from statistics import median
from typing import Any, Optional
from zoneinfo import ZoneInfo

from app.gtfs_common import (
    DEFAULT_DB_PATH,
    DEFAULT_TIMEZONE,
    SOURCE_LICENCE,
    SOURCE_README_URL,
    compact_text,
    expand_query_variants,
    format_inr,
    format_iso_date,
    format_seconds_hhmm,
    haversine_meters,
    indic_to_latin,
    is_rr_locality_query,
    normalize_text,
    open_sqlite,
    paise_to_rupees_decimal,
    parse_departure_time_seconds,
    parse_service_date,
)


class PlannerError(Exception):
    """Domain error with HTTP status code and structured detail payload."""

    def __init__(self, status_code: int, code: str, message: str, extra: Optional[dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.extra = extra or {}

    def to_detail(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        payload.update(self.extra)
        return payload


@dataclass(frozen=True)
class StopRecord:
    stop_id: str
    stop_name: str
    kannada_name: Optional[str]
    stop_code: Optional[str]
    stop_desc: Optional[str]
    platform_code: Optional[str]
    parent_station: Optional[str]
    location_type: str
    stop_lat: Optional[float]
    stop_lon: Optional[float]
    trip_count: int
    route_count: int
    sample_routes: list[str]
    sample_headsigns: list[str]
    duplicate_name_count: int = 1

    def to_dict(self) -> dict[str, Any]:
        return {
            "stop_id": self.stop_id,
            "display_name": self.stop_name,
            "stop_name": self.stop_name,
            "kannada_name": self.kannada_name,
            "stop_code": self.stop_code,
            "stop_desc": self.stop_desc,
            "platform_code": self.platform_code,
            "parent_station": self.parent_station,
            "stop_lat": self.stop_lat,
            "stop_lon": self.stop_lon,
            "trip_count": self.trip_count,
            "route_count": self.route_count,
            "sample_routes": self.sample_routes,
            "sample_headsigns": self.sample_headsigns,
            "duplicate_name_count": self.duplicate_name_count,
        }


def _split_preview(value: Optional[str]) -> list[str]:
    if not value:
        return []
    return [item.strip() for item in value.split(",") if item.strip()]


def _row_to_stop_record(row: Any, duplicate_name_count: int = 1) -> StopRecord:
    return StopRecord(
        stop_id=row["stop_id"],
        stop_name=row["stop_name"],
        kannada_name=row["kannada_name"] or None,
        stop_code=row["stop_code"] or None,
        stop_desc=row["stop_desc"] or None,
        platform_code=row["platform_code"] or None,
        parent_station=row["parent_station"] or None,
        location_type=row["location_type"] or "",
        stop_lat=row["stop_lat"],
        stop_lon=row["stop_lon"],
        trip_count=int(row["trip_count"] or 0),
        route_count=int(row["route_count"] or 0),
        sample_routes=_split_preview(row["sample_routes"]),
        sample_headsigns=_split_preview(row["sample_headsigns"]),
        duplicate_name_count=duplicate_name_count,
    )


def get_gtfs_health(db_path: Path = DEFAULT_DB_PATH) -> dict[str, Any]:
    """Return GTFS readiness, metadata, counts, and attribution without raising when DB is missing."""
    if not db_path.exists():
        return {
            "status": "setup_required",
            "mode": "unconfigured",
            "gtfs_ready": False,
            "message": "BMTC GTFS database has not been imported yet. Run the importer documented in README.md.",
            "data_notice": "GTFS database not found. Import the Bengaluru BMTC feed before planning journeys.",
        }
    try:
        conn = open_sqlite(db_path, read_only=True)
    except Exception as exc:
        return {
            "status": "setup_required",
            "mode": "unconfigured",
            "gtfs_ready": False,
            "message": f"GTFS database could not be opened: {exc}",
            "data_notice": "GTFS database is unavailable. Re-run the importer to rebuild it.",
        }

    try:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        required = {"metadata", "agency", "routes", "stops", "trips", "stop_times"}
        if not required.issubset(tables):
            return {
                "status": "setup_required",
                "mode": "unconfigured",
                "gtfs_ready": False,
                "message": "GTFS database schema is incomplete. Re-run the GTFS importer.",
                "data_notice": "GTFS database is incomplete. Re-run the importer to rebuild it.",
            }

        meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM metadata")}
        agencies = [dict(row) for row in conn.execute("SELECT agency_id, agency_name, agency_url, agency_timezone, agency_lang FROM agency")]
        attributions = [
            dict(row)
            for row in conn.execute(
                "SELECT attribution_id, organization_name, is_producer, is_operator, is_authority, attribution_url FROM attributions"
            )
        ] if "attributions" in tables else []
        feed_info = [dict(row) for row in conn.execute("SELECT * FROM feed_info")] if "feed_info" in tables else []

        service_start = format_iso_date(meta.get("service_start_date"))
        service_end = format_iso_date(meta.get("service_end_date"))
        fare_ready = False
        fare_attr_count = int(meta.get("fare_attribute_count", 0))
        fare_rule_count = int(meta.get("fare_rule_count", 0))
        if "fare_attributes" in tables and "fare_rules" in tables:
            if fare_attr_count == 0:
                fare_attr_count = int(conn.execute("SELECT COUNT(*) FROM fare_attributes").fetchone()[0])
            if fare_rule_count == 0:
                fare_rule_count = int(conn.execute("SELECT COUNT(*) FROM fare_rules").fetchone()[0])
            fare_ready = fare_attr_count > 0 and fare_rule_count > 0

        shape_count = int(meta.get("shape_count", 0))
        shape_point_count = int(meta.get("shape_point_count", 0))
        if "shapes" in tables and shape_point_count == 0:
            shape_point_count = int(conn.execute("SELECT COUNT(*) FROM shapes").fetchone()[0])
            if shape_point_count > 0 and shape_count == 0:
                shape_count = int(conn.execute("SELECT COUNT(DISTINCT shape_id) FROM shapes").fetchone()[0])
        shape_ready = "shapes" in tables and shape_point_count > 0

        return {
            "status": "ok",
            "mode": "gtfs",
            "gtfs_ready": True,
            "fare_ready": fare_ready,
            "shape_ready": shape_ready,
            "agency": agencies[0]["agency_name"] if agencies else "BMTC",
            "agency_timezone": meta.get("agency_timezone", DEFAULT_TIMEZONE),
            "counts": {
                "routes": int(meta.get("route_count", 0)),
                "stops": int(meta.get("stop_count", 0)),
                "boardable_stops": int(meta.get("boardable_stop_count", 0)),
                "trips": int(meta.get("trip_count", 0)),
                "patterns": int(meta.get("pattern_count", 0)),
                "stop_times": int(meta.get("stop_time_count", 0)),
                "shapes": shape_count,
                "shape_points": shape_point_count,
                "fare_attributes": fare_attr_count,
                "fare_rules": fare_rule_count,
            },
            "service_date_range": {
                "start_date": service_start,
                "end_date": service_end,
                "feed_start_date": format_iso_date(meta.get("feed_start_date")),
                "feed_end_date": format_iso_date(meta.get("feed_end_date")),
            },
            "imported_at": meta.get("imported_at"),
            "zip_sha256": meta.get("zip_sha256"),
            "source_url": meta.get("source_url"),
            "source_readme_url": meta.get("source_readme_url", SOURCE_README_URL),
            "licence": meta.get("licence", SOURCE_LICENCE),
            "attributions": attributions,
            "feed_info": feed_info,
            "data_notice": (
                "Community-maintained static BMTC GTFS schedule data (ODbL, via reclaimchennai/India_GTFS & Vonter/bmtc-gtfs). "
                "SafarSaathi is independent and not affiliated with BMTC; schedules do not include live vehicle locations."
            ),
        }
    finally:
        conn.close()


def require_db(db_path: Path = DEFAULT_DB_PATH):
    health = get_gtfs_health(db_path)
    if not health.get("gtfs_ready"):
        raise PlannerError(
            status_code=503,
            code="GTFS_NOT_READY",
            message=health.get("message", "GTFS database is not ready."),
        )
    return open_sqlite(db_path, read_only=True), health


def _attach_duplicate_counts(conn: Any, rows: list[Any]) -> list[StopRecord]:
    if not rows:
        return []
    names = list({r["stop_name"] for r in rows})
    placeholders = ",".join("?" for _ in names)
    counts: dict[str, int] = {}
    for crow in conn.execute(
        f"SELECT stop_name, COUNT(*) AS cnt FROM stops WHERE trip_count > 0 AND location_type != '1' AND stop_name IN ({placeholders}) GROUP BY stop_name",
        names,
    ):
        counts[crow["stop_name"]] = int(crow["cnt"])
    return [_row_to_stop_record(r, duplicate_name_count=counts.get(r["stop_name"], 1)) for r in rows]


def list_locations(conn: Any, limit: int = 25000) -> list[str]:
    """Return sorted distinct boardable stop names for backward-compatible /api/locations."""
    rows = conn.execute(
        """
        SELECT DISTINCT stop_name
        FROM stops
        WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
        ORDER BY stop_name ASC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    return [r[0] for r in rows]


_GENERIC_AREA_TOKENS = frozenset(
    {
        "nagar",
        "nagara",
        "pur",
        "pura",
        "halli",
        "palya",
        "palaya",
        "layout",
        "stage",
        "phase",
        "block",
        "bus",
        "station",
        "stand",
        "stop",
        "road",
        "circle",
        "cross",
        "main",
        "town",
        "city",
        "colony",
        "extension",
        "extn",
    }
)


def _collapse_single_initials(tokens: list[str]) -> list[str]:
    """Collapse consecutive single-letter alphabetic tokens (e.g. ['r', 'r'] -> ['rr'])."""
    merged: list[str] = []
    i = 0
    while i < len(tokens):
        if len(tokens[i]) == 1 and tokens[i].isalpha() and i + 1 < len(tokens) and len(tokens[i + 1]) == 1 and tokens[i + 1].isalpha():
            run = [tokens[i]]
            i += 1
            while i < len(tokens) and len(tokens[i]) == 1 and tokens[i].isalpha():
                run.append(tokens[i])
                i += 1
            merged.append("".join(run))
        else:
            merged.append(tokens[i])
            i += 1
    return merged


def _distinctive_tokens(norm_text: str) -> list[str]:
    collapsed = _collapse_single_initials(norm_text.split())
    return [tok for tok in collapsed if tok and tok not in _GENERIC_AREA_TOKENS]


_haversine_meters = haversine_meters


def _fuzzy_match_distinctive_stop_norms(
    variants: list[str],
    norm_to_ids: dict[str, list[str]],
    threshold: float = 0.74,
) -> list[str]:
    """Match stop names only when distinctive tokens genuinely align, preventing wrong '*Nagar' swaps."""
    variant_cores: list[tuple[str, list[str]]] = []
    for v in variants:
        dtoks = _distinctive_tokens(v)
        if dtoks:
            variant_cores.append((" ".join(dtoks), dtoks))
    if not variant_cores:
        return []

    stop_cores: dict[str, tuple[str, list[str]]] = {}
    for s_norm in norm_to_ids:
        s_dtoks = _distinctive_tokens(s_norm)
        if s_dtoks:
            stop_cores[s_norm] = (" ".join(s_dtoks), s_dtoks)

    scored: list[tuple[float, str]] = []
    for s_norm, (s_core, s_dtoks) in stop_cores.items():
        s_chars = set(s_core)
        best_ratio = 0.0
        for q_core, q_dtoks in variant_cores:
            # Very short abbreviations (e.g. 'rr', 'kr', 'mg') must match as whole tokens, never fuzzy edits.
            if all(len(t) <= 2 for t in q_dtoks):
                if all(qt in s_dtoks for qt in q_dtoks):
                    best_ratio = max(best_ratio, 0.98)
                continue
            # Cheap length & character-overlap guard to avoid running SequenceMatcher on all 10k stops.
            if abs(len(q_core) - len(s_core)) > max(5, len(q_core)):
                if not any(abs(len(qt) - len(st)) <= 3 and len(set(qt) & set(st)) >= 2 for qt in q_dtoks for st in s_dtoks):
                    continue
            elif len(set(q_core) & s_chars) < max(2, len(set(q_core)) // 2):
                continue

            full_core_ratio = SequenceMatcher(None, q_core, s_core).ratio()
            token_ratios: list[float] = []
            for qt in q_dtoks:
                if len(qt) <= 2:
                    token_ratios.append(1.0 if qt in s_dtoks else 0.0)
                else:
                    best_tok = max((SequenceMatcher(None, qt, st).ratio() for st in s_dtoks), default=0.0)
                    token_ratios.append(best_tok)
            min_tok_ratio = min(token_ratios) if token_ratios else 0.0
            if min_tok_ratio >= threshold and full_core_ratio >= threshold - 0.12:
                best_ratio = max(best_ratio, (full_core_ratio + min_tok_ratio) / 2.0)
            elif full_core_ratio >= threshold:
                best_ratio = max(best_ratio, full_core_ratio)
        if best_ratio >= threshold:
            scored.append((best_ratio, s_norm))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [item[1] for item in scored[:12]]


def search_stops(conn: Any, query: str, limit: int = 10) -> list[StopRecord]:
    """Search boardable GTFS stops using aliases, spelling variations, translations, and safe fuzzy fallback."""
    bounded_limit = max(1, min(limit, 25))
    raw = (query or "").strip()
    if not raw:
        rows = conn.execute(
            """
            SELECT * FROM stops
            WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
            ORDER BY trip_count DESC, stop_name ASC
            LIMIT ?
            """,
            (bounded_limit,),
        ).fetchall()
        return _attach_duplicate_counts(conn, rows)

    variants = expand_query_variants(raw)
    if not variants:
        return []
    compact_variants = [v.replace(" ", "") for v in variants if v.replace(" ", "")]
    primary_variant = variants[0]
    raw_norm = normalize_text(raw)
    rr_locality = is_rr_locality_query(raw)
    prefers_rajarajeshwari = "rajarajeshwari" in " ".join(variants) or "rajeshwari" in " ".join(variants)

    # Fetch exact stop_id/stop_code/name/translation candidates plus LIKE matches bounded cleanly.
    like_clauses: list[str] = ["s.stop_id = ?", "s.stop_code = ?"]
    params: list[Any] = [raw, raw]
    for v in variants:
        like_clauses.append("s.stop_name_norm LIKE ?")
        params.append(f"%{v}%")
        like_clauses.append("s.kannada_name_norm LIKE ?")
        params.append(f"%{v}%")
    for cv in compact_variants:
        like_clauses.append("s.stop_name_compact LIKE ?")
        params.append(f"%{cv}%")

    if rr_locality:
        for rr_pat in ("%rr %", "%r r %", "%rajarajeshwari%", "%rajeshwarinagar%"):
            like_clauses.append("s.stop_name_norm LIKE ?")
            params.append(rr_pat)

    like_clauses.append(
        """
        EXISTS (
            SELECT 1 FROM translations t
            WHERE t.table_name = 'stops'
              AND t.field_name = 'stop_name'
              AND t.record_id = s.stop_id
              AND t.translation_norm LIKE ?
        )
        """
    )
    params.append(f"%{raw_norm}%")

    sql = f"""
        SELECT s.*
        FROM stops s
        WHERE s.trip_count > 0
          AND COALESCE(s.location_type, '') != '1'
          AND ({' OR '.join(like_clauses)})
        ORDER BY s.trip_count DESC, LENGTH(s.stop_name) ASC
        LIMIT 140
    """
    candidates = conn.execute(sql, params).fetchall()

    # Translation lookup for stops matched via translations table.
    cand_ids = [r["stop_id"] for r in candidates]
    translations_by_stop: dict[str, list[str]] = defaultdict(list)
    if cand_ids:
        placeholders = ",".join("?" for _ in cand_ids)
        for trow in conn.execute(
            f"""
            SELECT record_id, translation_norm
            FROM translations
            WHERE table_name = 'stops' AND field_name = 'stop_name' AND record_id IN ({placeholders})
            """,
            cand_ids,
        ):
            translations_by_stop[trow["record_id"]].append(trow["translation_norm"])

    # Safe fuzzy fallback when LIKE produced zero candidates (never matching only on generic "Nagar").
    fuzzy_matched_ids: set[str] = set()
    if not candidates:
        all_rows = conn.execute(
            """
            SELECT stop_id, stop_name_norm, kannada_name_norm
            FROM stops
            WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
            """
        ).fetchall()
        norm_to_ids: dict[str, list[str]] = defaultdict(list)
        for r in all_rows:
            if r["stop_name_norm"]:
                norm_to_ids[r["stop_name_norm"]].append(r["stop_id"])
            if r["kannada_name_norm"]:
                norm_to_ids[r["kannada_name_norm"]].append(r["stop_id"])
        close_norms = _fuzzy_match_distinctive_stop_norms(variants, norm_to_ids)
        matched_ids: list[str] = []
        for cn in close_norms:
            for sid in norm_to_ids[cn]:
                if sid not in matched_ids:
                    matched_ids.append(sid)
        fuzzy_matched_ids = set(matched_ids[:40])
        if matched_ids:
            placeholders = ",".join("?" for _ in matched_ids[:40])
            candidates = conn.execute(
                f"SELECT * FROM stops WHERE stop_id IN ({placeholders}) ORDER BY trip_count DESC",
                matched_ids[:40],
            ).fetchall()

    variant_distinctive = [set(_distinctive_tokens(v)) for v in variants if _distinctive_tokens(v)]

    def _has_token_boundary_or_prefix(snorm: str, stop_dtoks: list[str]) -> bool:
        if any(f" {v} " in f" {snorm} " for v in variants):
            return True
        for dt in variant_distinctive:
            if all(
                any(
                    st == qt or (len(qt) >= 3 and (st.startswith(qt) or qt.startswith(st)))
                    for st in stop_dtoks
                )
                for qt in dt
            ):
                return True
        return False

    def score_row(row: Any) -> Optional[tuple[int, int, int, int, str, str]]:
        sid = row["stop_id"]
        scode = row["stop_code"] or ""
        snorm = row["stop_name_norm"] or ""
        scompact = row["stop_name_compact"] or ""
        knorm = row["kannada_name_norm"] or ""
        t_norms = translations_by_stop.get(sid, [])
        stop_toks_collapsed = _collapse_single_initials(snorm.split())
        stop_toks = set(stop_toks_collapsed)
        stop_dtoks = [t for t in stop_toks_collapsed if t not in _GENERIC_AREA_TOKENS]

        if sid == raw or (scode and scode == raw):
            tier = 0
        elif snorm == primary_variant or knorm == raw_norm or raw_norm in t_norms:
            tier = 1
        elif snorm in variants or scompact in compact_variants or any(v in t_norms for v in variants):
            tier = 2
        elif rr_locality:
            has_rr_tok = "rr" in stop_toks
            has_rj = "rajarajeshwari" in stop_toks or "rajeshwarinagara" in stop_toks
            if prefers_rajarajeshwari:
                if has_rj:
                    tier = 2
                elif snorm.startswith("rr nagara") or snorm.startswith("rr nagar"):
                    tier = 3
                elif has_rr_tok:
                    tier = 4
                else:
                    return None
            else:
                if snorm.startswith("rr nagara") or snorm.startswith("rr nagar"):
                    tier = 2
                elif "rr nagara" in snorm or "rr nagar" in snorm:
                    # Keep multi-trip petrol bunk / named RR Nagara stops ahead of 1-trip resort stops,
                    # and place Rajarajeshwari/RR landmarks cleanly right after RR Nagara Petrol Bunk.
                    tier = 3 if int(row["trip_count"] or 0) >= 5 else 4
                elif has_rj or has_rr_tok:
                    tier = 3
                else:
                    return None
        elif any(snorm.startswith(v) or scompact.startswith(cv) for v, cv in zip(variants, compact_variants)):
            tier = 3
        elif any(dt.issubset(stop_toks) for dt in variant_distinctive):
            tier = 3
        elif any(f" {v}" in f" {snorm}" for v in variants):
            tier = 4
        else:
            tier = 5

        distinctive_hits = max(
            (len(dt & stop_toks) for dt in variant_distinctive),
            default=0,
        )

        # Reject accidental mid-word SQL LIKE artifacts (e.g. 'ara nagar' matching 'mahadeshw[ara nagar]a').
        if (
            tier == 5
            and sid not in fuzzy_matched_ids
            and variant_distinctive
            and distinctive_hits == 0
            and not _has_token_boundary_or_prefix(snorm, stop_dtoks)
            and knorm != raw_norm
            and not any(raw_norm in tn for tn in t_norms)
        ):
            return None

        return (tier, -distinctive_hits, -int(row["trip_count"] or 0), len(row["stop_name"]), row["stop_name"], sid)

    scored_rows: list[tuple[tuple[int, int, int, int, str, str], Any]] = []
    for row in candidates:
        key = score_row(row)
        if key is not None:
            scored_rows.append((key, row))
    scored_rows.sort(key=lambda item: item[0])
    ranked = [item[1] for item in scored_rows[:bounded_limit]]
    return _attach_duplicate_counts(conn, ranked)


def resolve_stop_input(
    conn: Any,
    query: Optional[str],
    stop_id: Optional[str],
    role_label: str,
) -> tuple[Optional[StopRecord], list[StopRecord]]:
    """
    Resolve a stop_id or free-text stop query using shared stop-resolution logic.
    Returns (resolved_stop, ambiguous_candidates).
    """
    if stop_id:
        row = conn.execute("SELECT * FROM stops WHERE stop_id = ?", (stop_id.strip(),)).fetchone()
        if not row:
            raise PlannerError(
                status_code=404,
                code="STOP_NOT_FOUND",
                message=f"Could not find {role_label} stop ID '{stop_id}'.",
            )
        if row["location_type"] == "1" or int(row["trip_count"] or 0) == 0:
            raise PlannerError(
                status_code=400,
                code="UNSERVICED_STOP",
                message=f"'{row['stop_name']}' ({stop_id}) is a station container or has no scheduled bus departures in this feed.",
            )
        return _attach_duplicate_counts(conn, [row])[0], []

    text = (query or "").strip()
    if not text:
        raise PlannerError(status_code=400, code="MISSING_STOP", message=f"Please enter a {role_label} stop.")

    candidates = search_stops(conn, text, limit=15)
    if not candidates:
        raise PlannerError(
            status_code=404,
            code="STOP_NOT_FOUND",
            message=f"I couldn't match '{text}' to a BMTC stop in the imported feed.",
            extra={"role": role_label, "query": text},
        )

    variants = expand_query_variants(text)
    compact_variants = [v.replace(" ", "") for v in variants]
    raw_norm = normalize_text(text)

    # Check translations for exact translation matches among candidates.
    cand_ids = [c.stop_id for c in candidates]
    placeholders = ",".join("?" for _ in cand_ids)
    exact_trans_ids: set[str] = set()
    for trow in conn.execute(
        f"""
        SELECT record_id, translation_norm
        FROM translations
        WHERE table_name = 'stops' AND field_name = 'stop_name' AND record_id IN ({placeholders})
        """,
        cand_ids,
    ):
        if trow["translation_norm"] == raw_norm or trow["translation_norm"] in variants:
            exact_trans_ids.add(trow["record_id"])

    exact_matches = [
        c
        for c in candidates
        if c.stop_id == text
        or (c.stop_code and c.stop_code == text)
        or normalize_text(c.stop_name) in variants
        or compact_text(c.stop_name) in compact_variants
        or (c.kannada_name and normalize_text(c.kannada_name) == raw_norm)
        or c.stop_id in exact_trans_ids
    ]

    if is_rr_locality_query(text) and len(candidates) > 1:
        return None, candidates[:10]

    if len(exact_matches) == 1:
        return exact_matches[0], []
    if len(exact_matches) > 1:
        return None, exact_matches[:10]

    if len(candidates) == 1:
        return candidates[0], []
    return None, candidates[:10]


def _current_utc_now() -> datetime:
    """Return current UTC datetime (extracted for deterministic clock testing)."""
    return datetime.now(timezone.utc)


def resolve_active_services(conn: Any, requested_date: Optional[str]) -> tuple[str, str, set[str]]:
    """Resolve active GTFS service_ids for requested_date (or current date in agency timezone)."""
    meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM metadata")}
    agency_tz = meta.get("agency_timezone") or DEFAULT_TIMEZONE
    service_start = meta.get("service_start_date") or ""
    service_end = meta.get("service_end_date") or ""

    if requested_date and requested_date.strip():
        try:
            target_yyyymmdd = parse_service_date(requested_date)
        except ValueError as exc:
            raise PlannerError(status_code=400, code="INVALID_DATE", message=str(exc)) from exc
    else:
        target_yyyymmdd = _current_utc_now().astimezone(ZoneInfo(agency_tz)).strftime("%Y%m%d")

    iso_target = format_iso_date(target_yyyymmdd) or target_yyyymmdd
    iso_start = format_iso_date(service_start)
    iso_end = format_iso_date(service_end)

    if service_start and service_end and (target_yyyymmdd < service_start or target_yyyymmdd > service_end):
        raise PlannerError(
            status_code=404,
            code="DATE_OUT_OF_RANGE",
            message=(
                f"No schedule is available for {iso_target}. "
                f"This GTFS feed covers {iso_start} to {iso_end}."
            ),
            extra={
                "service_date": iso_target,
                "feed_start_date": iso_start,
                "feed_end_date": iso_end,
            },
        )

    weekday_cols = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    weekday_idx = datetime.strptime(target_yyyymmdd, "%Y%m%d").weekday()
    weekday_col = weekday_cols[weekday_idx]

    active_services: set[str] = set()
    for row in conn.execute(
        f"SELECT service_id FROM calendar WHERE start_date <= ? AND end_date >= ? AND {weekday_col} = 1",
        (target_yyyymmdd, target_yyyymmdd),
    ):
        active_services.add(row["service_id"])

    for row in conn.execute(
        "SELECT service_id, exception_type FROM calendar_dates WHERE date = ?",
        (target_yyyymmdd,),
    ):
        if int(row["exception_type"]) == 1:
            active_services.add(row["service_id"])
        elif int(row["exception_type"]) == 2:
            active_services.discard(row["service_id"])

    if not active_services:
        raise PlannerError(
            status_code=404,
            code="NO_ACTIVE_SERVICE",
            message=f"No scheduled bus service operates on {iso_target} in this GTFS feed.",
            extra={
                "service_date": iso_target,
                "feed_start_date": iso_start,
                "feed_end_date": iso_end,
            },
        )

    return target_yyyymmdd, iso_target, active_services


def resolve_departure_context(
    conn: Any,
    requested_date: Optional[str],
    requested_time: Optional[str],
) -> tuple[str, str, set[str], int, str]:
    """
    Resolve active service_ids plus common depart-at-or-after time (seconds since service midnight).
    When both service_date and departure_time are omitted/blank, default to current agency-timezone time.
    """
    target_yyyymmdd, iso_target, active_services = resolve_active_services(conn, requested_date)
    meta = {row["key"]: row["value"] for row in conn.execute("SELECT key, value FROM metadata")}
    agency_tz = meta.get("agency_timezone") or DEFAULT_TIMEZONE
    now_local = _current_utc_now().astimezone(ZoneInfo(agency_tz))

    if requested_time is not None and requested_time.strip():
        try:
            depart_after_sec, depart_after_str = parse_departure_time_seconds(requested_time)
        except ValueError as exc:
            raise PlannerError(status_code=400, code="INVALID_TIME", message=str(exc)) from exc
    elif not (requested_date and requested_date.strip()):
        depart_after_sec = now_local.hour * 3600 + now_local.minute * 60
        depart_after_str = f"{now_local.hour:02d}:{now_local.minute:02d}"
    else:
        depart_after_sec = 0
        depart_after_str = "00:00"

    return target_yyyymmdd, iso_target, active_services, depart_after_sec, depart_after_str


def _load_stop_dict(conn: Any, stop_ids: set[str]) -> dict[str, dict[str, Any]]:
    if not stop_ids:
        return {}
    id_list = list(stop_ids)
    result: dict[str, dict[str, Any]] = {}
    for start in range(0, len(id_list), 500):
        chunk = id_list[start : start + 500]
        placeholders = ",".join("?" for _ in chunk)
        for r in conn.execute(
            f"SELECT stop_id, stop_name, stop_code, stop_lat, stop_lon, zone_id, parent_station, kannada_name FROM stops WHERE stop_id IN ({placeholders})",
            chunk,
        ):
            result[r["stop_id"]] = {
                "stop_id": r["stop_id"],
                "stop_name": r["stop_name"],
                "stop_code": r["stop_code"] or None,
                "stop_lat": r["stop_lat"],
                "stop_lon": r["stop_lon"],
                "zone_id": r["zone_id"] or "",
                "parent_station": r["parent_station"] or "",
                "kannada_name": r["kannada_name"] or None,
            }
    return result


def _load_pattern_sequences(conn: Any, pattern_ids: list[int]) -> dict[int, list[tuple[int, str, int, int]]]:
    if not pattern_ids:
        return {}
    sequences: dict[int, list[tuple[int, str, int, int]]] = defaultdict(list)
    for start in range(0, len(pattern_ids), 500):
        chunk = pattern_ids[start : start + 500]
        placeholders = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"""
            SELECT pattern_id, stop_sequence, stop_id, pickup_type, drop_off_type
            FROM pattern_stops
            WHERE pattern_id IN ({placeholders})
            ORDER BY pattern_id, stop_sequence
            """,
            chunk,
        ):
            sequences[int(row["pattern_id"])].append(
                (int(row["stop_sequence"]), row["stop_id"], int(row["pickup_type"]), int(row["drop_off_type"]))
            )
    return sequences


def _fetch_leg_trips(
    conn: Any,
    pattern_id: int,
    board_seq: int,
    alight_seq: int,
    active_services: set[str],
) -> list[tuple[str, int, str, int, str]]:
    """Return active trips sorted by departure time at board_seq: (trip_id, dep_sec, dep_time, arr_sec, arr_time)."""
    svc_list = sorted(active_services)
    placeholders = ",".join("?" for _ in svc_list)
    rows = conn.execute(
        f"""
        SELECT
            t.trip_id,
            st_b.departure_sec,
            st_b.departure_time,
            st_a.arrival_sec,
            st_a.arrival_time
        FROM trips t
        JOIN stop_times st_b ON st_b.trip_id = t.trip_id AND st_b.stop_sequence = ?
        JOIN stop_times st_a ON st_a.trip_id = t.trip_id AND st_a.stop_sequence = ?
        WHERE t.pattern_id = ?
          AND t.service_id IN ({placeholders})
          AND st_b.departure_sec IS NOT NULL
          AND st_a.arrival_sec IS NOT NULL
          AND st_b.pickup_type != 1
          AND st_a.drop_off_type != 1
        ORDER BY st_b.departure_sec ASC, t.trip_id ASC
        """,
        [board_seq, alight_seq, pattern_id, *svc_list],
    ).fetchall()
    return [
        (r["trip_id"], int(r["departure_sec"]), r["departure_time"], int(r["arrival_sec"]), r["arrival_time"])
        for r in rows
    ]


def _format_bus_number(route_short: str, route_long: str, route_id: str) -> str:
    return (route_short or "").strip() or (route_long or "").strip() or route_id


def _classify_service_class(route_desc: Optional[str], route_short_name: Optional[str]) -> tuple[str, str]:
    """Identify BMTC/GTFS service tier from route metadata without guessing."""
    desc = (route_desc or "").strip().lower()
    short = (route_short_name or "").strip().upper()
    if "vayu vajra" in desc or short.startswith("KIA"):
        return "vayu_vajra", "Vayu Vajra (AC Airport)"
    if "vajra vistara" in desc:
        return "vajra_vistara", "Vajra Vistara (AC)"
    if "vajra" in desc or short.startswith("V-"):
        return "vajra", "Vajra (AC)"
    if "express vistara" in desc:
        return "express_vistara", "Express Vistara"
    if "divya darshana" in desc:
        return "divya_darshana", "Divya Darshana"
    if "ordinary express" in desc:
        return "ordinary_express", "Ordinary Express"
    if "ordinary" in desc:
        return "ordinary", "Ordinary"
    if "express" in desc or "vistara" in desc:
        return "express", "Express"
    if "ac" in desc.split() or short.startswith("AC-"):
        return "ac", "AC"
    return "unknown", "Standard"


def _is_premium_service_class(service_class: str) -> bool:
    return service_class in {"vayu_vajra", "vajra", "vajra_vistara", "express_vistara", "divya_darshana", "ac", "express"}


def _has_fare_tables(conn: Any) -> bool:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    return "fare_attributes" in tables and "fare_rules" in tables


def _fare_id_bound_classes(conn: Any, fare_id: str) -> set[str]:
    rows = conn.execute(
        """
        SELECT DISTINCT r.route_desc, r.route_short_name
        FROM fare_rules fr
        JOIN routes r ON r.route_id = fr.route_id
        WHERE fr.fare_id = ? AND fr.route_id != ''
        LIMIT 50
        """,
        (fare_id,),
    ).fetchall()
    return {_classify_service_class(r["route_desc"], r["route_short_name"])[0] for r in rows}


def _is_generic_rule_allowed(conn: Any, fare_id: str, service_class: str) -> bool:
    """Prevent route-less (route_id='') ordinary fare rules from leaking onto premium/airport/AC routes."""
    bound_classes = _fare_id_bound_classes(conn, fare_id)
    if bound_classes:
        if service_class == "unknown":
            return False
        if _is_premium_service_class(service_class):
            return service_class in bound_classes
        return not all(_is_premium_service_class(c) for c in bound_classes) and (
            service_class in bound_classes or "ordinary" in bound_classes
        )
    return not _is_premium_service_class(service_class)


def _is_bmtc_stage_tariff_feed(conn: Any) -> bool:
    """Detect whether this SQLite DB uses BMTC stage fare IDs so synthetic small fixtures stay strict."""
    attr_cnt = int(
        conn.execute(
            "SELECT COUNT(*) FROM fare_attributes WHERE fare_id IN ('F10', 'F18', 'F20', 'F25', 'F30')"
        ).fetchone()[0]
    )
    if attr_cnt < 3:
        return False
    has_ordinary = conn.execute(
        "SELECT 1 FROM routes WHERE lower(COALESCE(route_desc, '')) LIKE '%ordinary%' LIMIT 1"
    ).fetchone()
    return has_ordinary is not None


# Verified modal BMTC 2-km fare-stage tariff slabs (paise) derived from BMTC GTFS fare_rules & fare_attributes.
_BMTC_STAGE_TARIFF_SLABS: dict[str, tuple[tuple[tuple[int, int], ...], int]] = {
    "ordinary": (
        ((1, 1000), (2, 1800), (3, 2500), (4, 3000), (6, 3500), (10, 3800), (14, 4000), (18, 4300)),
        4500,
    ),
    "ordinary_express": (
        ((1, 1000), (2, 1800), (3, 2500), (4, 3000), (5, 3200), (8, 4000), (11, 4500), (15, 5000), (18, 5500)),
        6500,
    ),
    "express": (
        ((1, 1000), (2, 1800), (3, 2500), (4, 3000), (5, 3200), (8, 4000), (11, 4500), (15, 5000), (18, 5500)),
        6500,
    ),
    "express_vistara": (
        ((1, 1500), (3, 2000), (4, 2700), (7, 4000), (8, 4200), (11, 4500), (15, 5300), (17, 6400), (23, 7200)),
        7500,
    ),
    "vajra": (
        ((1, 2000), (2, 2500), (3, 3000), (5, 4000), (7, 4500), (9, 5000), (11, 5500), (14, 6000), (18, 6500), (20, 7000), (24, 7500)),
        8000,
    ),
    "vajra_vistara": (
        ((1, 2000), (2, 2500), (3, 3000), (6, 4000), (7, 4500), (8, 5000), (10, 6500), (15, 8500)),
        9500,
    ),
}


def _compute_polyline_road_km(leg_stop_ids: list[str], stop_info: dict[str, dict[str, Any]]) -> Optional[float]:
    if len(leg_stop_ids) < 2:
        return None
    total_km = 0.0
    prev_lat: Optional[float] = None
    prev_lon: Optional[float] = None
    for sid in leg_stop_ids:
        info = stop_info.get(sid) or {}
        lat = info.get("stop_lat")
        lon = info.get("stop_lon")
        if lat is None or lon is None or (float(lat) == 0.0 and float(lon) == 0.0):
            return None
        f_lat = float(lat)
        f_lon = float(lon)
        if prev_lat is not None and prev_lon is not None:
            total_km += _haversine_meters(prev_lat, prev_lon, f_lat, f_lon) / 1000.0
        prev_lat = f_lat
        prev_lon = f_lon
    return total_km * 1.2


def _get_sibling_platform_stops(
    conn: Any,
    stop_id: str,
    sinfo: dict[str, Any],
) -> tuple[list[str], list[str]]:
    """Return (sibling_stop_ids, sibling_zone_ids) for opposite-side / parent-station platforms within 500m."""
    parent = (sinfo.get("parent_station") or "").strip()
    sname = (sinfo.get("stop_name") or "").strip()
    lat = sinfo.get("stop_lat")
    lon = sinfo.get("stop_lon")

    if parent:
        rows = conn.execute(
            """
            SELECT stop_id, stop_lat, stop_lon, zone_id, parent_station
            FROM stops
            WHERE stop_id != ? AND (parent_station = ? OR stop_name = ?)
            """,
            (stop_id, parent, sname),
        ).fetchall()
    elif sname:
        rows = conn.execute(
            """
            SELECT stop_id, stop_lat, stop_lon, zone_id, parent_station
            FROM stops
            WHERE stop_id != ? AND stop_name = ?
            """,
            (stop_id, sname),
        ).fetchall()
    else:
        return [], []

    ordered: list[tuple[int, float, str, str]] = []
    for r in rows:
        same_parent = bool(parent and (r["parent_station"] or "").strip() == parent)
        dist = 0.0
        if lat is not None and lon is not None and r["stop_lat"] is not None and r["stop_lon"] is not None:
            dist = _haversine_meters(float(lat), float(lon), float(r["stop_lat"]), float(r["stop_lon"]))
            if not same_parent and dist > 500.0:
                continue
        elif not same_parent:
            continue
        ordered.append((0 if same_parent else 1, dist, r["stop_id"], r["zone_id"] or ""))

    ordered.sort(key=lambda item: (item[0], item[1], item[2]))
    sibling_ids: list[str] = []
    sibling_zones: list[str] = []
    seen_zones: set[str] = set()
    own_zone = (sinfo.get("zone_id") or "").strip()
    if own_zone:
        seen_zones.add(own_zone)
    for _, _, sib_id, z in ordered:
        sibling_ids.append(sib_id)
        if z and z not in seen_zones:
            seen_zones.add(z)
            sibling_zones.append(z)
    return sibling_ids, sibling_zones


def _route_series_key(bus_number: str) -> str:
    """Extract leading alphanumeric series number (e.g. '401', '375', 'V-500') for route-variant comparison."""
    cleaned = (bus_number or "").strip().upper().split()[0]
    m = re.match(r"^([A-Z]+-\d+|\d+|[A-Z]+)", cleaned)
    return m.group(1) if m else cleaned


def _find_variant_leg_fare(
    conn: Any,
    route_id: str,
    bus_number: str,
    service_class: str,
    leg_stop_ids: list[str],
    orig_stop_candidates: list[str],
    dest_stop_candidates: list[str],
    orig_zones: list[str],
    dest_zones: list[str],
    traversed_zones: list[str],
    stop_info: dict[str, dict[str, Any]],
) -> Optional[tuple[Any, str, str]]:
    """Find an exact GTFS fare rule on a same-class route variant serving the same stop pair and distance."""
    if service_class == "unknown" or not orig_zones or not dest_zones:
        return None
    if not orig_stop_candidates or not dest_stop_candidates:
        return None

    o_ph = ",".join("?" for _ in orig_stop_candidates)
    d_ph = ",".join("?" for _ in dest_stop_candidates)
    pids_o = {
        int(r[0])
        for r in conn.execute(
            f"SELECT DISTINCT pattern_id FROM pattern_stops WHERE stop_id IN ({o_ph})",
            orig_stop_candidates,
        )
    }
    if not pids_o:
        return None
    pids_d = {
        int(r[0])
        for r in conn.execute(
            f"SELECT DISTINCT pattern_id FROM pattern_stops WHERE stop_id IN ({d_ph})",
            dest_stop_candidates,
        )
    }
    shared_pids = sorted(pids_o & pids_d)
    if not shared_pids:
        return None

    cand_routes: dict[str, tuple[str, list[int]]] = {}
    for start in range(0, len(shared_pids), 300):
        chunk = shared_pids[start : start + 300]
        ph = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"""
            SELECT p.pattern_id, p.route_id, r.route_short_name, r.route_desc
            FROM patterns p
            JOIN routes r ON r.route_id = p.route_id
            WHERE p.pattern_id IN ({ph})
              AND p.route_id != ?
            """,
            [*chunk, route_id],
        ):
            r2_class, _ = _classify_service_class(row["route_desc"], row["route_short_name"])
            if r2_class != service_class:
                continue
            r2_id = row["route_id"]
            if r2_id not in cand_routes:
                cand_routes[r2_id] = (_format_bus_number(row["route_short_name"], "", r2_id), [])
            cand_routes[r2_id][1].append(int(row["pattern_id"]))

    if not cand_routes:
        return None

    base_series = _route_series_key(bus_number)
    target_stops = len(leg_stop_ids) - 1
    orig_set = set(orig_stop_candidates)
    dest_set = set(dest_stop_candidates)
    cand_pids = [pid for _, plist in cand_routes.values() for pid in plist[:2]]
    seqs = _load_pattern_sequences(conn, cand_pids)

    eligible_routes: dict[str, tuple[int, int, str]] = {}
    for r2_id, (r2_bus, plist) in cand_routes.items():
        same_series = 0 if _route_series_key(r2_bus) == base_series else 1
        best_diff: Optional[int] = None
        for pid in plist[:2]:
            seq = seqs.get(pid, [])
            oi_list = [idx for idx, (_, sid, _, _) in enumerate(seq) if sid in orig_set]
            di_list = [idx for idx, (_, sid, _, _) in enumerate(seq) if sid in dest_set]
            for oi in oi_list:
                for di in di_list:
                    span = abs(di - oi)
                    diff = abs(span - target_stops)
                    if best_diff is None or diff < best_diff:
                        best_diff = diff
        if best_diff is None:
            continue
        if same_series == 0 or best_diff <= max(3, int(round(target_stops * 0.25))):
            eligible_routes[r2_id] = (same_series, best_diff, r2_bus)

    if not eligible_routes:
        return None

    # Query fare_rules strictly filtered by indexed route_id IN (...)!
    r2_ids = list(eligible_routes.keys())
    all_oz = list(dict.fromkeys([z for z in orig_zones if z]))
    all_dz = list(dict.fromkeys([z for z in dest_zones if z]))
    oz_ph = ",".join("?" for _ in all_oz)
    dz_ph = ",".join("?" for _ in all_dz)
    trav_set = {z for z in traversed_zones if z}
    zone_pool = trav_set | set(all_oz) | set(all_dz)

    best_match: Optional[tuple[tuple[Any, ...], Any, str, str]] = None
    for start in range(0, len(r2_ids), 200):
        chunk = r2_ids[start : start + 200]
        r_ph = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"""
            SELECT
                fr.fare_id, fr.route_id, fr.origin_id, fr.destination_id, fr.contains_id,
                fa.price_paise, fa.currency_type, fa.transfers, fa.transfer_duration
            FROM fare_rules fr
            JOIN fare_attributes fa ON fa.fare_id = fr.fare_id
            WHERE fr.route_id IN ({r_ph})
              AND (
                (fr.origin_id IN ({oz_ph}) AND fr.destination_id IN ({dz_ph}))
                OR (fr.origin_id IN ({dz_ph}) AND fr.destination_id IN ({oz_ph}))
              )
            """,
            [*chunk, *all_oz, *all_dz, *all_dz, *all_oz],
        ).fetchall()
        grouped: dict[tuple[str, str, str, str], list[Any]] = defaultdict(list)
        for row in rows:
            grouped[(row["fare_id"], row["route_id"], row["origin_id"], row["destination_id"])].append(row)
        for (_fid, r2_id, oid, did), g_rows in grouped.items():
            contains_vals = {r["contains_id"] for r in g_rows if r["contains_id"]}
            has_unrestricted = any(not r["contains_id"] for r in g_rows)
            if contains_vals and not has_unrestricted:
                if any(not z for z in traversed_zones) or not zone_pool.issubset(contains_vals):
                    continue
            same_series, stop_diff, r2_bus = eligible_routes[r2_id]
            is_forward = 0 if (oid in all_oz and did in all_dz) else 1
            sample = g_rows[0]
            sk = (
                same_series,
                is_forward,
                stop_diff,
                int(sample["price_paise"]),
                sample["fare_id"],
            )
            src = f"GTFS fare_rules ({r2_bus} equivalent)"
            if best_match is None or sk < best_match[0]:
                best_match = (sk, sample, src, r2_bus)

    if best_match is None:
        return None
    return best_match[1], best_match[2], best_match[3]


def _estimate_bmtc_stage_fare(
    conn: Any,
    service_class: str,
    service_class_label: str,
    leg_stop_ids: list[str],
    stop_info: dict[str, dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """Fallback ONLY on BMTC stage feeds when service class and stage distance are both established."""
    tariff = _BMTC_STAGE_TARIFF_SLABS.get(service_class)
    if tariff is None or not _is_bmtc_stage_tariff_feed(conn):
        return None
    road_km = _compute_polyline_road_km(leg_stop_ids, stop_info)
    if road_km is None:
        return None
    stages = max(1, math.ceil(road_km / 2.0))
    slabs, cap_paise = tariff
    paise = cap_paise
    for max_stage, slab_paise in slabs:
        if stages <= max_stage:
            paise = slab_paise
            break
    rupees_dec = paise_to_rupees_decimal(paise)
    stage_word = "stage" if stages == 1 else "stages"
    source = f"BMTC {service_class_label} 2-km stage tariff (~{road_km:.1f} km, {stages} {stage_word})"
    return {
        "paise": paise,
        "rupees": float(rupees_dec),
        "display": format_inr(paise),
        "fare_id": f"BMTC-EST-{service_class.upper()}-S{stages}",
        "stages": stages,
        "estimated_km": round(road_km, 1),
        "source": source,
    }


def _match_leg_fare(
    conn: Any,
    route_id: str,
    bus_number: str,
    route_desc: Optional[str],
    leg_stop_ids: list[str],
    stop_info: dict[str, dict[str, Any]],
    leg_index: int,
    fare_tables_available: bool,
) -> dict[str, Any]:
    service_class, service_class_label = _classify_service_class(route_desc, bus_number)
    boarding = stop_info[leg_stop_ids[0]]
    alighting = stop_info[leg_stop_ids[-1]]

    def unavailable(reason: str) -> dict[str, Any]:
        return {
            "leg_index": leg_index,
            "route_id": route_id,
            "bus_number": bus_number,
            "service_class": service_class_label,
            "service_class_key": service_class,
            "boarding_stop": boarding["stop_name"],
            "alighting_stop": alighting["stop_name"],
            "status": "unavailable",
            "amount_paise": None,
            "amount_rupees": None,
            "amount_display": None,
            "currency": "INR",
            "fare_id": None,
            "transfers_allowed": None,
            "transfer_duration": None,
            "is_estimate": False,
            "fare_stages": None,
            "estimated_km": None,
            "source": None,
            "reason": reason,
        }

    def priced_payload(
        paise: int,
        fare_id: Optional[str],
        currency: str,
        transfers: Any,
        transfer_duration: Any,
        source: str,
        is_estimate: bool = False,
        fare_stages: Optional[int] = None,
        estimated_km: Optional[float] = None,
    ) -> dict[str, Any]:
        rupees_dec = paise_to_rupees_decimal(paise)
        return {
            "leg_index": leg_index,
            "route_id": route_id,
            "bus_number": bus_number,
            "service_class": service_class_label,
            "service_class_key": service_class,
            "boarding_stop": boarding["stop_name"],
            "alighting_stop": alighting["stop_name"],
            "status": "priced",
            "amount_paise": paise,
            "amount_rupees": float(rupees_dec),
            "amount_display": format_inr(paise),
            "currency": currency or "INR",
            "fare_id": fare_id,
            "transfers_allowed": transfers,
            "transfer_duration": transfer_duration,
            "is_estimate": is_estimate,
            "fare_stages": fare_stages,
            "estimated_km": estimated_km,
            "source": source,
            "reason": None,
        }

    if not fare_tables_available:
        return unavailable("GTFS fare tables are not imported; re-run the GTFS importer to load fares.")

    origin_zone = boarding.get("zone_id") or ""
    dest_zone = alighting.get("zone_id") or ""
    traversed_zones = [stop_info[sid].get("zone_id") or "" for sid in leg_stop_ids]

    sib_o_ids, sib_o_zones = _get_sibling_platform_stops(conn, leg_stop_ids[0], boarding)
    sib_d_ids, sib_d_zones = _get_sibling_platform_stops(conn, leg_stop_ids[-1], alighting)

    orig_zones_ordered = [z for z in ([origin_zone, *sib_o_zones] if origin_zone else sib_o_zones) if z]
    dest_zones_ordered = [z for z in ([dest_zone, *sib_d_zones] if dest_zone else sib_d_zones) if z]
    origin_candidates = [*orig_zones_ordered, ""]
    dest_candidates = [*dest_zones_ordered, ""]
    o_ph = ",".join("?" for _ in origin_candidates)
    d_ph = ",".join("?" for _ in dest_candidates)

    rows = conn.execute(
        f"""
        SELECT
            fr.fare_id, fr.route_id, fr.origin_id, fr.destination_id, fr.contains_id,
            fa.price_paise, fa.currency_type, fa.transfers, fa.transfer_duration
        FROM fare_rules fr
        JOIN fare_attributes fa ON fa.fare_id = fr.fare_id
        WHERE fr.route_id IN (?, '')
          AND fr.origin_id IN ({o_ph})
          AND fr.destination_id IN ({d_ph})
        """,
        [route_id, *origin_candidates, *dest_candidates],
    ).fetchall()

    orig_allowed_set = set(orig_zones_ordered) | {origin_zone}
    dest_allowed_set = set(dest_zones_ordered) | {dest_zone}
    trav_middle = set(traversed_zones[1:-1]) if len(traversed_zones) > 2 else set()
    any_missing_mid_zone = any(not z for z in traversed_zones[1:-1]) if len(traversed_zones) > 2 else False

    def match_grouped(
        raw_rows: list[Any],
        tier_base: int,
        reverse_mode: bool = False,
    ) -> list[tuple[tuple[Any, ...], Any, str, bool]]:
        grouped: dict[tuple[str, str, str, str], list[Any]] = defaultdict(list)
        for row in raw_rows:
            grouped[(row["fare_id"], row["route_id"], row["origin_id"], row["destination_id"])].append(row)

        out: list[tuple[tuple[Any, ...], Any, str, bool]] = []
        for (fare_id, rule_route_id, orig_id, dest_id), group_rows in grouped.items():
            contains_vals = {r["contains_id"] for r in group_rows if r["contains_id"]}
            has_unrestricted = any(not r["contains_id"] for r in group_rows)
            if contains_vals and not has_unrestricted:
                if reverse_mode:
                    # Reverse lookup checks all known endpoint/middle zones without letting unzoned sibling bypass.
                    if any_missing_mid_zone or not orig_zones_ordered or not dest_zones_ordered:
                        continue
                    needed = trav_middle | ({origin_zone} if origin_zone else {orig_zones_ordered[0]}) | ({dest_zone} if dest_zone else {dest_zones_ordered[0]})
                    if not needed.issubset(contains_vals):
                        continue
                else:
                    used_sib_o = bool(orig_id and orig_id != origin_zone)
                    used_sib_d = bool(dest_id and dest_id != dest_zone)
                    eff_o = orig_id if (used_sib_o and not origin_zone) else origin_zone
                    eff_d = dest_id if (used_sib_d and not dest_zone) else dest_zone
                    if any_missing_mid_zone or not eff_o or not eff_d:
                        continue
                    if not (trav_middle | {eff_o, eff_d}).issubset(contains_vals):
                        continue

            if rule_route_id == "" and not _is_generic_rule_allowed(conn, fare_id, service_class):
                continue

            if not reverse_mode:
                exact_orig = (orig_id == origin_zone) if origin_zone else False
                exact_dest = (dest_id == dest_zone) if dest_zone else False
                used_sibling = (orig_id in sib_o_zones and orig_id != origin_zone) or (
                    dest_id in sib_d_zones and dest_id != dest_zone
                )
            else:
                exact_orig = (dest_id == origin_zone) if origin_zone else False
                exact_dest = (orig_id == dest_zone) if dest_zone else False
                used_sibling = False

            sample = group_rows[0]
            route_tier = tier_base if rule_route_id == route_id else (tier_base + 3)
            sib_pen = 1 if used_sibling else 0
            spec_o = 0 if (exact_orig or orig_id) else 1
            spec_d = 0 if (exact_dest or dest_id) else 1
            spec_c = 0 if (contains_vals and not has_unrestricted) else 1
            sort_key = (route_tier, sib_pen, spec_o, spec_d, spec_c, int(sample["price_paise"]), fare_id)

            if reverse_mode:
                src = "GTFS fare_rules (reverse direction)"
            elif used_sibling:
                src = "GTFS fare_rules (platform zone)"
            else:
                src = "GTFS fare_rules"
            out.append((sort_key, sample, src, False))
        return out

    matched = match_grouped(rows, tier_base=0, reverse_mode=False)

    # Tier 2: Check reverse direction on the same route_id if no route-specific forward rule matched.
    has_route_forward = any(m[1]["route_id"] == route_id for m in matched)
    if not has_route_forward and orig_zones_ordered and dest_zones_ordered:
        has_route_rules = conn.execute("SELECT 1 FROM fare_rules WHERE route_id = ? LIMIT 1", (route_id,)).fetchone()
        if has_route_rules:
            rev_rows = conn.execute(
                f"""
                SELECT
                    fr.fare_id, fr.route_id, fr.origin_id, fr.destination_id, fr.contains_id,
                    fa.price_paise, fa.currency_type, fa.transfers, fa.transfer_duration
                FROM fare_rules fr
                JOIN fare_attributes fa ON fa.fare_id = fr.fare_id
                WHERE fr.route_id = ?
                  AND fr.origin_id IN ({d_ph})
                  AND fr.destination_id IN ({o_ph})
                """,
                [route_id, *dest_candidates, *origin_candidates],
            ).fetchall()
            matched.extend(match_grouped(rev_rows, tier_base=1, reverse_mode=True))

    if matched:
        matched.sort(key=lambda item: item[0])
        chosen = matched[0][1]
        return priced_payload(
            paise=int(chosen["price_paise"]),
            fare_id=chosen["fare_id"],
            currency=chosen["currency_type"] or "INR",
            transfers=chosen["transfers"],
            transfer_duration=chosen["transfer_duration"],
            source=matched[0][2],
            is_estimate=matched[0][3],
        )

    # Tier 5: Same-class GTFS route variant serving the same stop pair & comparable corridor length.
    variant_match = _find_variant_leg_fare(
        conn=conn,
        route_id=route_id,
        bus_number=bus_number,
        service_class=service_class,
        leg_stop_ids=leg_stop_ids,
        orig_stop_candidates=[leg_stop_ids[0], *sib_o_ids],
        dest_stop_candidates=[leg_stop_ids[-1], *sib_d_ids],
        orig_zones=orig_zones_ordered,
        dest_zones=dest_zones_ordered,
        traversed_zones=traversed_zones,
        stop_info=stop_info,
    )
    if variant_match is not None:
        v_row, v_src, _ = variant_match
        return priced_payload(
            paise=int(v_row["price_paise"]),
            fare_id=v_row["fare_id"],
            currency=v_row["currency_type"] or "INR",
            transfers=v_row["transfers"],
            transfer_duration=v_row["transfer_duration"],
            source=v_src,
            is_estimate=True,
        )

    # Tier 6: Documented BMTC 2-km stage tariff estimate (ONLY when BMTC feed + established class + coordinates).
    stage_est = _estimate_bmtc_stage_fare(conn, service_class, service_class_label, leg_stop_ids, stop_info)
    if stage_est is not None:
        return priced_payload(
            paise=int(stage_est["paise"]),
            fare_id=stage_est["fare_id"],
            currency="INR",
            transfers=0,
            transfer_duration=None,
            source=stage_est["source"],
            is_estimate=True,
            fare_stages=stage_est["stages"],
            estimated_km=stage_est["estimated_km"],
        )

    has_route_rules = conn.execute("SELECT 1 FROM fare_rules WHERE route_id = ? LIMIT 1", (route_id,)).fetchone()
    if service_class == "unknown":
        return unavailable("Service class and GTFS fare rules are missing for this BMTC-API route.")
    if service_class in {"vayu_vajra", "divya_darshana", "ac"}:
        return unavailable(f"No GTFS fare rule matched this {service_class_label} airport/special service corridor.")
    if not has_route_rules:
        return unavailable("Route is not present in GTFS fare_rules.txt and BMTC fare stages could not be established.")
    return unavailable("No GTFS fare rule matched this boarding and alighting zone pair.")


def _find_shared_transfer_fare(
    conn: Any,
    l1: dict[str, Any],
    l2: dict[str, Any],
    leg1_fare: dict[str, Any],
    leg2_fare: dict[str, Any],
    stop_info: dict[str, dict[str, Any]],
    dep1_sec: Optional[int],
    dep2_sec: Optional[int],
) -> Optional[dict[str, Any]]:
    """Check whether GTFS fare_attributes/fare_rules explicitly supports one ticket across both legs."""
    transfer_attrs = conn.execute(
        """
        SELECT fare_id, price_paise, currency_type, transfers, transfer_duration
        FROM fare_attributes
        WHERE transfers IS NULL OR transfers >= 1
        ORDER BY price_paise ASC, fare_id ASC
        """
    ).fetchall()
    if not transfer_attrs:
        return None

    origin_zone = stop_info[l1["stop_ids"][0]].get("zone_id") or ""
    dest_zone = stop_info[l2["stop_ids"][-1]].get("zone_id") or ""
    _, sib_o_zones = _get_sibling_platform_stops(conn, l1["stop_ids"][0], stop_info[l1["stop_ids"][0]])
    _, sib_d_zones = _get_sibling_platform_stops(conn, l2["stop_ids"][-1], stop_info[l2["stop_ids"][-1]])
    combined_zones = [stop_info[sid].get("zone_id") or "" for sid in (l1["stop_ids"] + l2["stop_ids"])]
    class1 = leg1_fare["service_class_key"]
    class2 = leg2_fare["service_class_key"]

    orig_zones = [z for z in ([origin_zone, *sib_o_zones] if origin_zone else sib_o_zones) if z]
    dest_zones = [z for z in ([dest_zone, *sib_d_zones] if dest_zone else sib_d_zones) if z]
    origin_candidates = [*orig_zones, ""]
    dest_candidates = [*dest_zones, ""]
    o_ph = ",".join("?" for _ in origin_candidates)
    d_ph = ",".join("?" for _ in dest_candidates)

    candidates: list[tuple[tuple[int, int, int, int, str], Any]] = []
    for fa in transfer_attrs:
        tdur = fa["transfer_duration"]
        if tdur is not None and int(tdur) > 0:
            if dep1_sec is None or dep2_sec is None or dep2_sec < dep1_sec or (dep2_sec - dep1_sec) > int(tdur):
                continue

        fid = fa["fare_id"]
        rows = conn.execute(
            f"""
            SELECT route_id, origin_id, destination_id, contains_id
            FROM fare_rules
            WHERE fare_id = ?
              AND route_id IN (?, ?, '')
              AND origin_id IN ({o_ph})
              AND destination_id IN ({d_ph})
            """,
            [fid, l1["route_id"], l2["route_id"], *origin_candidates, *dest_candidates],
        ).fetchall()
        if not rows:
            continue

        by_route: dict[str, list[Any]] = defaultdict(list)
        for r in rows:
            by_route[r["route_id"]].append(r)

        explicit_both = l1["route_id"] in by_route and l2["route_id"] in by_route
        generic_rows = by_route.get("", [])

        def rules_satisfy_zones(rule_rows: list[Any]) -> tuple[bool, int, int, int]:
            by_od: dict[tuple[str, str], list[Any]] = defaultdict(list)
            for rr in rule_rows:
                by_od[(rr["origin_id"], rr["destination_id"])].append(rr)
            best_score: Optional[tuple[int, int, int]] = None
            for (oid, did), od_rows in by_od.items():
                contains_vals = {x["contains_id"] for x in od_rows if x["contains_id"]}
                has_unrestricted = any(not x["contains_id"] for x in od_rows)
                if contains_vals and not has_unrestricted:
                    if any(not z for z in combined_zones) or not set(combined_zones).issubset(contains_vals):
                        continue
                sc = (1 if oid else 0, 1 if did else 0, 1 if (contains_vals and not has_unrestricted) else 0)
                if best_score is None or sc > best_score:
                    best_score = sc
            if best_score is None:
                return False, 0, 0, 0
            return True, best_score[0], best_score[1], best_score[2]

        if explicit_both:
            ok1, o1, d1, c1 = rules_satisfy_zones(by_route[l1["route_id"]])
            ok2, o2, d2, c2 = rules_satisfy_zones(by_route[l2["route_id"]])
            if ok1 and ok2:
                sort_key = (0, -(min(o1, o2)), -(min(d1, d2)), -(min(c1, c2)), int(fa["price_paise"]), fid)
                candidates.append((sort_key, fa))
                continue

        if generic_rows:
            if class1 != class2 and (_is_premium_service_class(class1) or _is_premium_service_class(class2)):
                continue
            if not _is_generic_rule_allowed(conn, fid, class1) or not _is_generic_rule_allowed(conn, fid, class2):
                continue
            ok_g, og, dg, cg = rules_satisfy_zones(generic_rows)
            if ok_g:
                sort_key = (1, -og, -dg, -cg, int(fa["price_paise"]), fid)
                candidates.append((sort_key, fa))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    chosen = candidates[0][1]
    paise = int(chosen["price_paise"])
    return {
        "fare_id": chosen["fare_id"],
        "price_paise": paise,
        "price_rupees": float(paise_to_rupees_decimal(paise)),
        "price_display": format_inr(paise),
        "currency": chosen["currency_type"] or "INR",
        "transfers_allowed": chosen["transfers"],
        "transfer_duration": chosen["transfer_duration"],
    }


def _format_leg_fare_breakdown(leg_fares: list[dict[str, Any]], include_total_unavailable: bool = False) -> str:
    parts = [
        f"Bus {lf['bus_number']} {lf['amount_display']}"
        if lf["status"] == "priced" and lf.get("amount_display")
        else f"Bus {lf['bus_number']} fare unknown"
        for lf in leg_fares
    ]
    if include_total_unavailable:
        parts.append("Total unavailable")
    return " · ".join(parts)


def _price_direct_itinerary(leg_fare: dict[str, Any], is_recovery: bool) -> dict[str, Any]:
    if leg_fare["status"] == "priced":
        total_display = leg_fare["amount_display"]
        src = leg_fare.get("source") or "GTFS fare_rules"
        is_est = bool(leg_fare.get("is_estimate"))
        basis = (
            f"{src} · {leg_fare['service_class']} · adult remaining journey"
            if is_recovery and is_est
            else (
                f"{src} · {leg_fare['service_class']} · estimated single journey"
                if is_est
                else f"{src} ({leg_fare['fare_id']}) · {leg_fare['service_class']} · adult single journey"
            )
        )
        return {
            "currency": leg_fare["currency"],
            "status": "priced",
            "ticket_model": "single_ticket",
            "total_paise": leg_fare["amount_paise"],
            "total_rupees": leg_fare["amount_rupees"],
            "total_display": total_display,
            "breakdown_display": f"Bus {leg_fare['bus_number']} {total_display}",
            "label": (
                f"Estimated remaining fare {total_display}"
                if is_recovery
                else f"Estimated fare {total_display}"
            ),
            "basis": basis,
            "matched_fare_ids": [leg_fare["fare_id"]] if leg_fare.get("fare_id") else [],
            "is_estimate": is_est,
            "source": src,
            "is_recovery_remaining": is_recovery,
            "legs": [leg_fare],
        }
    return {
        "currency": "INR",
        "status": "unavailable",
        "ticket_model": "unavailable",
        "total_paise": None,
        "total_rupees": None,
        "total_display": None,
        "breakdown_display": f"Bus {leg_fare['bus_number']} fare unknown",
        "label": "Fare unavailable",
        "basis": leg_fare["reason"] or "No matching GTFS fare rule.",
        "matched_fare_ids": [],
        "is_estimate": False,
        "source": "GTFS fare_rules",
        "is_recovery_remaining": is_recovery,
        "legs": [leg_fare],
    }


def _price_multi_leg_itinerary(
    leg_fares: list[dict[str, Any]],
    is_recovery: bool,
    single_transfer_basis: Optional[str] = None,
) -> dict[str, Any]:
    """Aggregate per-leg GTFS/tariff fares cleanly; never invent or sum an incomplete partial fare."""
    priced_legs = [lf for lf in leg_fares if lf["status"] == "priced"]
    missing_legs = [lf for lf in leg_fares if lf["status"] != "priced"]

    if len(priced_legs) == len(leg_fares) and priced_legs:
        total_paise = sum(int(lf["amount_paise"]) for lf in priced_legs)
        total_display = format_inr(total_paise)
        sources = list(dict.fromkeys(lf.get("source") or "GTFS fare_rules" for lf in leg_fares))
        is_est = any(bool(lf.get("is_estimate")) for lf in leg_fares)
        source_str = " + ".join(sources)
        basis = single_transfer_basis or (
            f"{len(leg_fares)} separate tickets (no multi-leg transfer discount in GTFS fare_attributes)"
        )
        if is_est:
            est_notes = [lf.get("source") for lf in leg_fares if lf.get("is_estimate") and lf.get("source")]
            if est_notes:
                basis = f"{basis} · Estimate: {' + '.join(dict.fromkeys(est_notes))}"
        return {
            "currency": priced_legs[0]["currency"],
            "status": "priced",
            "ticket_model": "separate_tickets",
            "total_paise": total_paise,
            "total_rupees": float(paise_to_rupees_decimal(total_paise)),
            "total_display": total_display,
            "breakdown_display": _format_leg_fare_breakdown(leg_fares, include_total_unavailable=False),
            "label": (
                f"Estimated remaining fare {total_display}"
                if is_recovery
                else f"Estimated fare {total_display}"
            ),
            "basis": basis,
            "matched_fare_ids": [lf["fare_id"] for lf in priced_legs if lf.get("fare_id")],
            "is_estimate": is_est,
            "source": source_str,
            "is_recovery_remaining": is_recovery,
            "legs": leg_fares,
        }

    if priced_legs and missing_legs:
        breakdown = _format_leg_fare_breakdown(leg_fares, include_total_unavailable=True)
        missing_reasons = "; ".join(
            dict.fromkeys(f"Bus {lf['bus_number']}: {lf['reason']}" for lf in missing_legs if lf.get("reason"))
        )
        basis = breakdown if not missing_reasons else f"{breakdown} ({missing_reasons})"
        sources = list(dict.fromkeys(lf.get("source") for lf in priced_legs if lf.get("source")))
        return {
            "currency": priced_legs[0]["currency"],
            "status": "partial",
            "ticket_model": "unavailable",
            "total_paise": None,
            "total_rupees": None,
            "total_display": None,
            "breakdown_display": breakdown,
            "label": "Total fare unavailable",
            "basis": basis,
            "matched_fare_ids": [lf["fare_id"] for lf in priced_legs if lf.get("fare_id")],
            "is_estimate": any(bool(lf.get("is_estimate")) for lf in priced_legs),
            "source": " + ".join(sources) if sources else "GTFS fare_rules",
            "is_recovery_remaining": is_recovery,
            "legs": leg_fares,
        }

    breakdown = _format_leg_fare_breakdown(leg_fares, include_total_unavailable=True)
    return {
        "currency": "INR",
        "status": "unavailable",
        "ticket_model": "unavailable",
        "total_paise": None,
        "total_rupees": None,
        "total_display": None,
        "breakdown_display": breakdown,
        "label": "Fare unavailable",
        "basis": "No matching GTFS fare rules for any bus leg.",
        "matched_fare_ids": [],
        "is_estimate": False,
        "source": "GTFS fare_rules",
        "is_recovery_remaining": is_recovery,
        "legs": leg_fares,
    }


def _price_transfer_itinerary(
    conn: Any,
    l1: dict[str, Any],
    l2: dict[str, Any],
    leg1_fare: dict[str, Any],
    leg2_fare: dict[str, Any],
    stop_info: dict[str, dict[str, Any]],
    dep1_sec: Optional[int],
    dep2_sec: Optional[int],
    fare_tables_available: bool,
    is_recovery: bool,
) -> dict[str, Any]:
    if fare_tables_available:
        shared = _find_shared_transfer_fare(conn, l1, l2, leg1_fare, leg2_fare, stop_info, dep1_sec, dep2_sec)
        if shared is not None:
            total_display = shared["price_display"]
            duration_note = (
                f" within {int(shared['transfer_duration']) // 60} min"
                if shared["transfer_duration"] and int(shared["transfer_duration"]) > 0
                else ""
            )
            return {
                "currency": shared["currency"],
                "status": "priced",
                "ticket_model": "single_transfer_ticket",
                "total_paise": shared["price_paise"],
                "total_rupees": shared["price_rupees"],
                "total_display": total_display,
                "breakdown_display": f"Single transfer ticket {total_display}",
                "label": (
                    f"Estimated remaining fare {total_display}"
                    if is_recovery
                    else f"Estimated fare {total_display}"
                ),
                "basis": (
                    f"One ticket covers both legs (GTFS fare rule {shared['fare_id']}{duration_note})"
                ),
                "matched_fare_ids": [shared["fare_id"]],
                "is_estimate": False,
                "source": "GTFS fare_rules",
                "is_recovery_remaining": is_recovery,
                "legs": [leg1_fare, leg2_fare],
            }

    return _price_multi_leg_itinerary(
        [leg1_fare, leg2_fare],
        is_recovery=is_recovery,
        single_transfer_basis="Two separate tickets (no transfer discount in GTFS fare_attributes)",
    )


def _batch_fetch_pattern_stop_times(
    conn: Any,
    needed_seqs_by_pid: dict[int, set[int]],
    active_services: set[str],
    min_time_sec: int = 0,
    max_time_sec: Optional[int] = None,
) -> dict[tuple[int, int], list[tuple[str, Optional[int], str, Optional[int], str, int, int]]]:
    """
    Fetch stop_times in batches per pattern_id & active_services to avoid thousands of per-leg queries.
    Returns mapping (pattern_id, stop_sequence) -> [(trip_id, dep_sec, dep_time, arr_sec, arr_time, pickup_type, drop_off_type)].
    """
    out: dict[tuple[int, int], list[tuple[str, Optional[int], str, Optional[int], str, int, int]]] = defaultdict(list)
    pids = [pid for pid, seqs in needed_seqs_by_pid.items() if seqs]
    if not pids or not active_services:
        return out

    svc_list = sorted(active_services)
    svc_ph = ",".join("?" for _ in svc_list)
    time_clauses = []
    time_params: list[int] = []
    if min_time_sec > 0:
        time_clauses.append("(st.departure_sec >= ? OR st.arrival_sec >= ?)")
        time_params.extend([min_time_sec, min_time_sec])
    if max_time_sec is not None:
        time_clauses.append("(st.departure_sec <= ? OR st.arrival_sec <= ?)")
        time_params.extend([max_time_sec, max_time_sec])
    extra_sql = (" AND " + " AND ".join(time_clauses)) if time_clauses else ""

    for start in range(0, len(pids), 25):
        chunk = pids[start : start + 25]
        seq_union = sorted({s for pid in chunk for s in needed_seqs_by_pid[pid]})
        if not seq_union:
            continue
        p_ph = ",".join("?" for _ in chunk)
        s_ph = ",".join("?" for _ in seq_union)
        rows = conn.execute(
            f"""
            SELECT
                t.pattern_id,
                t.trip_id,
                st.stop_sequence,
                st.departure_sec,
                st.departure_time,
                st.arrival_sec,
                st.arrival_time,
                st.pickup_type,
                st.drop_off_type
            FROM trips t
            JOIN stop_times st ON st.trip_id = t.trip_id
            WHERE t.pattern_id IN ({p_ph})
              AND t.service_id IN ({svc_ph})
              AND st.stop_sequence IN ({s_ph})
              {extra_sql}
            """,
            [*chunk, *svc_list, *seq_union, *time_params],
        ).fetchall()
        for r in rows:
            pid = int(r["pattern_id"])
            seq_no = int(r["stop_sequence"])
            if seq_no in needed_seqs_by_pid.get(pid, ()):
                out[(pid, seq_no)].append(
                    (
                        r["trip_id"],
                        int(r["departure_sec"]) if r["departure_sec"] is not None else None,
                        r["departure_time"] or "",
                        int(r["arrival_sec"]) if r["arrival_sec"] is not None else None,
                        r["arrival_time"] or "",
                        int(r["pickup_type"] or 0),
                        int(r["drop_off_type"] or 0),
                    )
                )
    return out


def _leg_trips_from_batch(
    batch: dict[tuple[int, int], list[tuple[str, Optional[int], str, Optional[int], str, int, int]]],
    pid: int,
    board_seq: int,
    alight_seq: int,
) -> list[tuple[str, int, str, int, str]]:
    boards = {
        row[0]: (row[1], row[2])
        for row in batch.get((pid, board_seq), ())
        if row[1] is not None and row[5] != 1
    }
    if not boards:
        return []
    trips: list[tuple[str, int, str, int, str]] = []
    for trip_id, _dsec, _dtime, asec, atime, _ptype, dtype in batch.get((pid, alight_seq), ()):
        if asec is None or dtype == 1:
            continue
        b = boards.get(trip_id)
        if b is not None and b[0] is not None:
            trips.append((trip_id, b[0], b[1], asec, atime))
    trips.sort(key=lambda t: (t[1], t[3], t[0]))
    return trips


def _choose_best_direct_trip(
    leg_trips: list[tuple[str, int, str, int, str]],
    depart_after_sec: int,
) -> tuple[Optional[tuple[str, int, str, int, str]], int, int]:
    """Return (earliest_arriving_trip, total_on_date, eligible_from_time)."""
    total_on_date = len(leg_trips)
    eligible = [t for t in leg_trips if t[1] >= depart_after_sec]
    if not eligible:
        return None, total_on_date, 0
    best = min(eligible, key=lambda t: (t[3], t[1], t[0]))
    return best, total_on_date, len(eligible)


def _choose_best_transfer_pair(
    trips1: list[tuple[str, int, str, int, str]],
    trips2: list[tuple[str, int, str, int, str]],
    min_wait: int,
    depart_after_sec: int,
) -> tuple[Optional[tuple[tuple[str, int, str, int, str], tuple[str, int, str, int, str]]], int, int, int, int]:
    """
    Find the feasible (trip1, trip2) pair with the earliest scheduled destination arrival
    at or after depart_after_sec, respecting min_wait, breaking arrival ties by shorter transfer wait.
    """
    elig1 = [t for t in trips1 if t[1] >= depart_after_sec]
    elig2 = sorted([t for t in trips2 if t[1] >= depart_after_sec], key=lambda t: (t[1], t[3], t[0]))
    if not elig1 or not elig2:
        return None, len(trips1), len(elig1), len(trips2), len(elig2)

    m = len(elig2)
    suf1: list[int] = [0] * m
    suf2: list[Optional[int]] = [None] * m

    def leg2_rank(idx: int) -> tuple[int, int, str]:
        t = elig2[idx]
        return (t[3], t[1], t[0])

    best_idx = m - 1
    second_idx: Optional[int] = None
    suf1[m - 1] = best_idx
    suf2[m - 1] = None
    for i in range(m - 2, -1, -1):
        cand_rank = leg2_rank(i)
        if cand_rank < leg2_rank(best_idx):
            if elig2[best_idx][0] != elig2[i][0]:
                second_idx = best_idx
            best_idx = i
        elif elig2[i][0] != elig2[best_idx][0]:
            if second_idx is None or cand_rank < leg2_rank(second_idx):
                second_idx = i
        suf1[i] = best_idx
        suf2[i] = second_idx

    elig2_deps = [t[1] for t in elig2]
    best_pair: Optional[tuple[tuple[str, int, str, int, str], tuple[str, int, str, int, str]]] = None
    best_score: Optional[tuple[int, int, int, str, str]] = None

    for t1 in elig1:
        req_dep = t1[3] + min_wait
        idx = bisect_left(elig2_deps, req_dep)
        if idx >= m:
            continue
        chosen_j: Optional[int] = suf1[idx]
        if chosen_j is not None and elig2[chosen_j][0] == t1[0]:
            chosen_j = suf2[idx]
        if chosen_j is None:
            continue
        t2 = elig2[chosen_j]
        wait_sec = t2[1] - t1[3]
        score = (t2[3], wait_sec, t1[1], t1[0], t2[0])
        if best_score is None or score < best_score:
            best_score = score
            best_pair = (t1, t2)

    return best_pair, len(trips1), len(elig1), len(trips2), len(elig2)


def _compute_route_timing(
    segments: list[dict[str, Any]],
    depart_after_sec: int,
    depart_after_str: str,
    walk_meters: int = 0,
) -> dict[str, Any]:
    dep0 = segments[0].get("sample_departure_sec")
    arr_last = segments[-1].get("sample_arrival_sec")
    ride_minutes = sum(int(seg.get("ride_minutes") or 0) for seg in segments)
    transfer_wait_minutes = 0
    for idx in range(len(segments) - 1):
        arr_prev = segments[idx].get("sample_arrival_sec")
        dep_next = segments[idx + 1].get("sample_departure_sec")
        if arr_prev is not None and dep_next is not None:
            transfer_wait_minutes += max(0, round((int(dep_next) - int(arr_prev)) / 60))

    pre_board_wait_minutes = 0
    scheduled_duration_minutes = ride_minutes + transfer_wait_minutes
    total_elapsed_from_search_minutes = scheduled_duration_minutes
    if dep0 is not None and arr_last is not None:
        dep0_int = int(dep0)
        arr_last_int = int(arr_last)
        pre_board_wait_minutes = max(0, round((dep0_int - depart_after_sec) / 60))
        scheduled_duration_minutes = max(0, round((arr_last_int - dep0_int) / 60))
        total_elapsed_from_search_minutes = max(0, round((arr_last_int - depart_after_sec) / 60))

    return {
        "departure_time": segments[0].get("sample_departure_time"),
        "arrival_time": segments[-1].get("sample_arrival_time"),
        "departure_sec": int(dep0) if dep0 is not None else 10**9,
        "arrival_sec": int(arr_last) if arr_last is not None else 10**9,
        "depart_after_time": depart_after_str,
        "pre_board_wait_minutes": pre_board_wait_minutes,
        "ride_minutes": ride_minutes,
        "transfer_wait_minutes": transfer_wait_minutes,
        "scheduled_duration_minutes": scheduled_duration_minutes,
        "total_elapsed_from_search_minutes": total_elapsed_from_search_minutes,
        "walk_meters": walk_meters,
    }


def _build_segment_payload(
    route_id: str,
    bus_number: str,
    route_long_name: str,
    direction_id: str,
    headsign: str,
    leg_stop_ids: list[str],
    stop_info: dict[str, dict[str, Any]],
    sample_dep_time: Optional[str],
    sample_arr_time: Optional[str],
    departures_on_date: int,
    sample_dep_sec: Optional[int] = None,
    sample_arr_sec: Optional[int] = None,
    departures_from_time: Optional[int] = None,
    depart_after_str: Optional[str] = None,
    iso_date: Optional[str] = None,
    trip_id: Optional[str] = None,
    board_seq: Optional[int] = None,
    alight_seq: Optional[int] = None,
    stop_sequences: Optional[list[int]] = None,
) -> dict[str, Any]:
    stop_names = [stop_info[sid]["stop_name"] for sid in leg_stop_ids]
    boarding = stop_info[leg_stop_ids[0]]
    alighting = stop_info[leg_stop_ids[-1]]
    line_name = f"{bus_number} (Towards {headsign})" if headsign else bus_number
    ride_minutes: Optional[int] = None
    if sample_dep_sec is not None and sample_arr_sec is not None and sample_arr_sec >= sample_dep_sec:
        ride_minutes = max(0, round((sample_arr_sec - sample_dep_sec) / 60))
    from_cnt = departures_on_date if departures_from_time is None else departures_from_time
    if depart_after_str and from_cnt != departures_on_date:
        freq_label = f"Bus {bus_number}: {from_cnt} trips from {depart_after_str} ({departures_on_date} total/day)"
    else:
        day_label = f" on {iso_date}" if iso_date else "/day"
        freq_label = f"Bus {bus_number}: {departures_on_date} scheduled trips{day_label}"
    return {
        "line_id": route_id,
        "line_name": line_name,
        "route_short_name": bus_number,
        "route_long_name": route_long_name or None,
        "headsign": headsign or None,
        "direction_id": direction_id or None,
        "trip_id": trip_id,
        "board_seq": board_seq,
        "alight_seq": alight_seq,
        "boarding_stop": boarding,
        "alighting_stop": alighting,
        "stops": stop_names,
        "stops_kn": [stop_info[sid]["kannada_name"] or stop_info[sid]["stop_name"] for sid in leg_stop_ids],
        "stop_ids": leg_stop_ids,
        "stop_sequences": stop_sequences if stop_sequences is not None else [],
        "stop_coordinates": [[stop_info[sid]["stop_lat"], stop_info[sid]["stop_lon"]] for sid in leg_stop_ids],
        "intermediate_stops": stop_names[1:-1],
        "stop_count": len(leg_stop_ids) - 1,
        "sample_departure_time": sample_dep_time,
        "sample_arrival_time": sample_arr_time,
        "sample_departure_sec": sample_dep_sec,
        "sample_arrival_sec": sample_arr_sec,
        "ride_minutes": ride_minutes,
        "departures_on_date": departures_on_date,
        "departures_from_time": from_cnt,
        "depart_after_time": depart_after_str,
        "trip_frequency_label": freq_label,
    }


def _find_direct_routes(
    conn: Any,
    origin_id: str,
    dest_id: str,
    active_services: set[str],
    iso_date: str,
    is_recovery: bool = False,
    depart_after_sec: int = 0,
    depart_after_str: str = "00:00",
    limit: Optional[int] = 3,
) -> list[dict[str, Any]]:
    svc_list = sorted(active_services)
    placeholders = ",".join("?" for _ in svc_list)
    rows = conn.execute(
        f"""
        SELECT DISTINCT
            p.pattern_id, p.route_id, p.direction_id, p.trip_headsign,
            r.route_short_name, r.route_long_name, r.route_desc
        FROM pattern_stops ps1
        JOIN pattern_stops ps2
          ON ps1.pattern_id = ps2.pattern_id
         AND ps1.stop_sequence < ps2.stop_sequence
        JOIN patterns p ON p.pattern_id = ps1.pattern_id
        JOIN routes r ON r.route_id = p.route_id
        WHERE ps1.stop_id = ?
          AND ps1.pickup_type != 1
          AND ps2.stop_id = ?
          AND ps2.drop_off_type != 1
          AND EXISTS (
            SELECT 1 FROM trips t
            WHERE t.pattern_id = p.pattern_id
              AND t.service_id IN ({placeholders})
          )
        """,
        [origin_id, dest_id, *svc_list],
    ).fetchall()
    if not rows:
        return []

    pattern_ids = [int(r["pattern_id"]) for r in rows]
    sequences = _load_pattern_sequences(conn, pattern_ids)

    parsed_candidates: list[tuple[Any, int, int, int, int, int]] = []
    needed_seqs: dict[int, set[int]] = defaultdict(set)
    for r in rows:
        pid = int(r["pattern_id"])
        seq = sequences.get(pid, [])
        origin_indices = [idx for idx, (_, sid, ptype, _) in enumerate(seq) if sid == origin_id and ptype != 1]
        dest_indices = [idx for idx, (_, sid, _, dtype) in enumerate(seq) if sid == dest_id and dtype != 1]
        best_pair: Optional[tuple[int, int]] = None
        for oi in origin_indices:
            for di in dest_indices:
                if oi < di:
                    if best_pair is None or (di - oi) < (best_pair[1] - best_pair[0]):
                        best_pair = (oi, di)
        if best_pair is None:
            continue
        oi, di = best_pair
        b_seq = seq[oi][0]
        a_seq = seq[di][0]
        needed_seqs[pid].add(b_seq)
        needed_seqs[pid].add(a_seq)
        parsed_candidates.append((r, pid, oi, di, b_seq, a_seq))

    if not parsed_candidates:
        return []

    batch = _batch_fetch_pattern_stop_times(conn, needed_seqs, active_services)

    deduped: dict[tuple[Any, ...], dict[str, Any]] = {}
    all_needed_stop_ids: set[str] = set()

    for r, pid, oi, di, b_seq, a_seq in parsed_candidates:
        leg_trips = _leg_trips_from_batch(batch, pid, b_seq, a_seq)
        if not leg_trips:
            continue
        best_trip, total_on_date, elig_cnt = _choose_best_direct_trip(leg_trips, depart_after_sec)
        if best_trip is None:
            continue

        seq = sequences[pid]
        leg_stop_ids = [entry[1] for entry in seq[oi : di + 1]]
        all_needed_stop_ids.update(leg_stop_ids)

        bus_number = _format_bus_number(r["route_short_name"], r["route_long_name"], r["route_id"])
        direction_id = r["direction_id"] or ""
        headsign = r["trip_headsign"] or ""
        sig = (bus_number, direction_id, headsign, tuple(leg_stop_ids))

        existing = deduped.get(sig)
        stop_seqs = [entry[0] for entry in seq[oi : di + 1]]
        if existing is None:
            deduped[sig] = {
                "route_id": r["route_id"],
                "bus_number": bus_number,
                "route_long_name": r["route_long_name"] or "",
                "route_desc": r["route_desc"] or "",
                "direction_id": direction_id,
                "headsign": headsign,
                "trip_id": best_trip[0],
                "board_seq": b_seq,
                "alight_seq": a_seq,
                "stop_sequences": stop_seqs,
                "leg_stop_ids": leg_stop_ids,
                "stop_count": len(leg_stop_ids) - 1,
                "sample_dep_sec": best_trip[1],
                "sample_dep_time": best_trip[2],
                "sample_arr_sec": best_trip[3],
                "sample_arr_time": best_trip[4],
                "departures_on_date": total_on_date,
                "departures_from_time": elig_cnt,
            }
        else:
            existing["departures_on_date"] += total_on_date
            existing["departures_from_time"] += elig_cnt
            if (best_trip[3], best_trip[1]) < (existing["sample_arr_sec"], existing["sample_dep_sec"]):
                existing["route_id"] = r["route_id"]
                existing["route_long_name"] = r["route_long_name"] or ""
                existing["route_desc"] = r["route_desc"] or ""
                existing["trip_id"] = best_trip[0]
                existing["board_seq"] = b_seq
                existing["alight_seq"] = a_seq
                existing["stop_sequences"] = stop_seqs
                existing["sample_dep_sec"] = best_trip[1]
                existing["sample_dep_time"] = best_trip[2]
                existing["sample_arr_sec"] = best_trip[3]
                existing["sample_arr_time"] = best_trip[4]

    if not deduped:
        return []

    stop_info = _load_stop_dict(conn, all_needed_stop_ids)
    ordered = sorted(
        deduped.values(),
        key=lambda item: (
            item["sample_arr_sec"],
            item["stop_count"],
            item["sample_dep_sec"],
            item["bus_number"],
            item["direction_id"],
            item["headsign"],
            tuple(item["leg_stop_ids"]),
        ),
    )
    if limit is not None:
        ordered = ordered[:limit]

    fare_tables_available = _has_fare_tables(conn)
    results: list[dict[str, Any]] = []
    for item in ordered:
        seg = _build_segment_payload(
            route_id=item["route_id"],
            bus_number=item["bus_number"],
            route_long_name=item["route_long_name"],
            direction_id=item["direction_id"],
            headsign=item["headsign"],
            leg_stop_ids=item["leg_stop_ids"],
            stop_info=stop_info,
            sample_dep_time=item["sample_dep_time"],
            sample_arr_time=item["sample_arr_time"],
            departures_on_date=item["departures_on_date"],
            sample_dep_sec=item["sample_dep_sec"],
            sample_arr_sec=item["sample_arr_sec"],
            departures_from_time=item["departures_from_time"],
            depart_after_str=depart_after_str,
            iso_date=iso_date,
            trip_id=item["trip_id"],
            board_seq=item["board_seq"],
            alight_seq=item["alight_seq"],
            stop_sequences=item["stop_sequences"],
        )
        leg_fare = _match_leg_fare(
            conn=conn,
            route_id=item["route_id"],
            bus_number=item["bus_number"],
            route_desc=item["route_desc"],
            leg_stop_ids=item["leg_stop_ids"],
            stop_info=stop_info,
            leg_index=0,
            fare_tables_available=fare_tables_available,
        )
        fare = _price_direct_itinerary(leg_fare, is_recovery=is_recovery)
        label = f"Bus {item['bus_number']} · Towards {item['headsign']}" if item["headsign"] else f"Bus {item['bus_number']}"
        timing = _compute_route_timing([seg], depart_after_sec, depart_after_str, walk_meters=0)
        results.append(
            {
                "id": f"direct:{item['route_id']}:{item['direction_id']}:{item['stop_count']}",
                "label": label,
                "segments": [seg],
                "stops": seg["stops"],
                "stops_kn": seg["stops_kn"],
                "transfer_count": 0,
                "transfer_stop": None,
                "transfer_stop_kn": None,
                "transfer_stop_id": None,
                "transfer_details": None,
                "stop_count": item["stop_count"],
                "service_date": iso_date,
                "fare": fare,
                **timing,
            }
        )
    return results


def _find_transfer_routes(
    conn: Any,
    origin_id: str,
    dest_id: str,
    active_services: set[str],
    iso_date: str,
    is_recovery: bool = False,
    depart_after_sec: int = 0,
    depart_after_str: str = "00:00",
    limit: Optional[int] = 3,
    max_arrival_sec: Optional[int] = None,
) -> list[dict[str, Any]]:
    svc_list = sorted(active_services)
    placeholders = ",".join("?" for _ in svc_list)

    # Active patterns starting at origin_id (with pickup allowed).
    leg1_meta_rows = conn.execute(
        f"""
        SELECT DISTINCT
            p.pattern_id, p.route_id, p.direction_id, p.trip_headsign,
            r.route_short_name, r.route_long_name, r.route_desc
        FROM pattern_stops ps
        JOIN patterns p ON p.pattern_id = ps.pattern_id
        JOIN routes r ON r.route_id = p.route_id
        WHERE ps.stop_id = ?
          AND ps.pickup_type != 1
          AND EXISTS (
            SELECT 1 FROM trips t
            WHERE t.pattern_id = p.pattern_id
              AND t.service_id IN ({placeholders})
          )
        """,
        [origin_id, *svc_list],
    ).fetchall()
    if not leg1_meta_rows:
        return []

    # Active patterns ending at dest_id (with drop-off allowed).
    leg2_meta_rows = conn.execute(
        f"""
        SELECT DISTINCT
            p.pattern_id, p.route_id, p.direction_id, p.trip_headsign,
            r.route_short_name, r.route_long_name, r.route_desc
        FROM pattern_stops ps
        JOIN patterns p ON p.pattern_id = ps.pattern_id
        JOIN routes r ON r.route_id = p.route_id
        WHERE ps.stop_id = ?
          AND ps.drop_off_type != 1
          AND EXISTS (
            SELECT 1 FROM trips t
            WHERE t.pattern_id = p.pattern_id
              AND t.service_id IN ({placeholders})
          )
        """,
        [dest_id, *svc_list],
    ).fetchall()
    if not leg2_meta_rows:
        return []

    leg1_meta = {int(r["pattern_id"]): r for r in leg1_meta_rows}
    leg2_meta = {int(r["pattern_id"]): r for r in leg2_meta_rows}
    all_pids = list(set(leg1_meta.keys()) | set(leg2_meta.keys()))
    sequences = _load_pattern_sequences(conn, all_pids)

    # Map transfer_arr_stop_id -> shortest leg1 options per (pattern_id, transfer_arr_stop_id).
    # Keep per-stop shortest options (and allow alternate arrival indices on loops if needed).
    leg1_by_stop: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for pid, meta in leg1_meta.items():
        seq = sequences.get(pid, [])
        origin_indices = [idx for idx, (_, sid, ptype, _) in enumerate(seq) if sid == origin_id and ptype != 1]
        if not origin_indices:
            continue
        best_for_stop: dict[str, tuple[int, int, int]] = {}
        for oi in origin_indices:
            for ai in range(oi + 1, len(seq)):
                _, x_sid, _, dtype = seq[ai]
                if dtype == 1 or x_sid == origin_id or x_sid == dest_id:
                    continue
                hops = ai - oi
                prev = best_for_stop.get(x_sid)
                if prev is None or hops < prev[0]:
                    best_for_stop[x_sid] = (hops, oi, ai)
        bus1 = _format_bus_number(meta["route_short_name"], meta["route_long_name"], meta["route_id"])
        for x_sid, (hops, oi, ai) in best_for_stop.items():
            leg1_by_stop[x_sid].append(
                {
                    "pid": pid,
                    "route_id": meta["route_id"],
                    "bus": bus1,
                    "route_long_name": meta["route_long_name"] or "",
                    "route_desc": meta["route_desc"] or "",
                    "dir": meta["direction_id"] or "",
                    "head": meta["trip_headsign"] or "",
                    "oi": oi,
                    "ai": ai,
                    "board_seq": seq[oi][0],
                    "alight_seq": seq[ai][0],
                    "stops": hops,
                    "stop_ids": [entry[1] for entry in seq[oi : ai + 1]],
                    "stop_sequences": [entry[0] for entry in seq[oi : ai + 1]],
                }
            )

    # Map transfer_board_stop_id -> shortest leg2 options per (pattern_id, transfer_board_stop_id).
    leg2_by_stop: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for pid, meta in leg2_meta.items():
        seq = sequences.get(pid, [])
        dest_indices = [idx for idx, (_, sid, _, dtype) in enumerate(seq) if sid == dest_id and dtype != 1]
        if not dest_indices:
            continue
        best_for_stop: dict[str, tuple[int, int, int]] = {}
        for di in dest_indices:
            for bi in range(0, di):
                _, x_sid, ptype, _ = seq[bi]
                if ptype == 1 or x_sid == origin_id or x_sid == dest_id:
                    continue
                hops = di - bi
                prev = best_for_stop.get(x_sid)
                if prev is None or hops < prev[0]:
                    best_for_stop[x_sid] = (hops, bi, di)
        bus2 = _format_bus_number(meta["route_short_name"], meta["route_long_name"], meta["route_id"])
        for x_sid, (hops, bi, di) in best_for_stop.items():
            leg2_by_stop[x_sid].append(
                {
                    "pid": pid,
                    "route_id": meta["route_id"],
                    "bus": bus2,
                    "route_long_name": meta["route_long_name"] or "",
                    "route_desc": meta["route_desc"] or "",
                    "dir": meta["direction_id"] or "",
                    "head": meta["trip_headsign"] or "",
                    "bi": bi,
                    "di": di,
                    "board_seq": seq[bi][0],
                    "alight_seq": seq[di][0],
                    "stops": hops,
                    "stop_ids": [entry[1] for entry in seq[bi : di + 1]],
                    "stop_sequences": [entry[0] for entry in seq[bi : di + 1]],
                }
            )

    if not leg1_by_stop or not leg2_by_stop:
        return []

    # Load transfers.txt rules for stops reached on leg 1.
    forbidden_same_stop: set[str] = set()
    same_stop_min_transfer: dict[str, int] = {}
    explicit_transfers: dict[str, list[tuple[str, int]]] = defaultdict(list)

    leg1_stop_ids = list(leg1_by_stop.keys())
    for start in range(0, len(leg1_stop_ids), 500):
        chunk = leg1_stop_ids[start : start + 500]
        ph = ",".join("?" for _ in chunk)
        for trow in conn.execute(
            f"SELECT from_stop_id, to_stop_id, transfer_type, min_transfer_time FROM transfers WHERE from_stop_id IN ({ph})",
            chunk,
        ):
            f_sid = trow["from_stop_id"]
            t_sid = trow["to_stop_id"]
            ttype = int(trow["transfer_type"] or 0)
            mtt = int(trow["min_transfer_time"] or 0)
            if f_sid == t_sid:
                if ttype == 3:
                    forbidden_same_stop.add(f_sid)
                else:
                    same_stop_min_transfer[f_sid] = max(same_stop_min_transfer.get(f_sid, 0), mtt)
            else:
                if ttype != 3 and t_sid in leg2_by_stop:
                    explicit_transfers[f_sid].append((t_sid, mtt))

    # Build candidate (leg1, leg2, min_wait) combinations sorted by total stops travelled.
    candidates: list[tuple[int, str, str, str, str, dict[str, Any], dict[str, Any], int]] = []
    for arr_sid, l1_list in leg1_by_stop.items():
        targets: list[tuple[str, int]] = []
        if arr_sid in leg2_by_stop and arr_sid not in forbidden_same_stop:
            targets.append((arr_sid, same_stop_min_transfer.get(arr_sid, 0)))
        for to_sid, mtt in explicit_transfers.get(arr_sid, []):
            targets.append((to_sid, mtt))
        if not targets:
            continue

        for board_sid, min_wait in targets:
            l2_list = leg2_by_stop.get(board_sid, [])
            for l1 in l1_list:
                for l2 in l2_list:
                    # Never emit a nonsensical self-transfer onto the same route & direction.
                    if l1["route_id"] == l2["route_id"] and l1["dir"] == l2["dir"]:
                        continue
                    total_stops = l1["stops"] + l2["stops"]
                    candidates.append(
                        (total_stops, l1["bus"], l2["bus"], arr_sid, board_sid, l1, l2, min_wait)
                    )

    if not candidates:
        return []

    candidates.sort(
        key=lambda c: (
            c[0],
            c[1],
            c[2],
            c[3],
            c[4],
            tuple(c[5]["stop_ids"]),
            tuple(c[6]["stop_ids"]),
        )
    )

    needed_seqs: dict[int, set[int]] = defaultdict(set)
    for _total_stops, _b1, _b2, _arr_sid, _board_sid, l1, l2, _min_wait in candidates:
        needed_seqs[l1["pid"]].add(l1["board_seq"])
        needed_seqs[l1["pid"]].add(l1["alight_seq"])
        needed_seqs[l2["pid"]].add(l2["board_seq"])
        needed_seqs[l2["pid"]].add(l2["alight_seq"])

    batch = _batch_fetch_pattern_stop_times(
        conn,
        needed_seqs,
        active_services,
        min_time_sec=depart_after_sec,
        max_time_sec=(max_arrival_sec - 1) if max_arrival_sec is not None else None,
    )
    leg1_prep_cache: dict[tuple[int, int, int], Optional[tuple[list[tuple[str, int, str, int, str]], int, int, int]]] = {}
    leg2_prep_cache: dict[
        tuple[int, int, int],
        Optional[tuple[list[tuple[str, int, str, int, str]], list[int], list[int], list[Optional[int]], int, int]],
    ] = {}

    def get_leg1_prep(leg: dict[str, Any]) -> Optional[tuple[list[tuple[str, int, str, int, str]], int, int, int]]:
        key = (leg["pid"], leg["board_seq"], leg["alight_seq"])
        if key in leg1_prep_cache:
            return leg1_prep_cache[key]
        trips = _leg_trips_from_batch(batch, leg["pid"], leg["board_seq"], leg["alight_seq"])
        elig = [t for t in trips if t[1] >= depart_after_sec and (max_arrival_sec is None or t[3] < max_arrival_sec)]
        if not elig:
            leg1_prep_cache[key] = None
            return None
        min_arr = min(t[3] for t in elig)
        val = (elig, min_arr, len(trips), len(elig))
        leg1_prep_cache[key] = val
        return val

    def get_leg2_prep(
        leg: dict[str, Any],
    ) -> Optional[tuple[list[tuple[str, int, str, int, str]], list[int], list[int], list[Optional[int]], int, int]]:
        key = (leg["pid"], leg["board_seq"], leg["alight_seq"])
        if key in leg2_prep_cache:
            return leg2_prep_cache[key]
        trips = _leg_trips_from_batch(batch, leg["pid"], leg["board_seq"], leg["alight_seq"])
        elig = sorted(
            [t for t in trips if t[1] >= depart_after_sec and (max_arrival_sec is None or t[3] < max_arrival_sec)],
            key=lambda t: (t[1], t[3], t[0]),
        )
        if not elig:
            leg2_prep_cache[key] = None
            return None
        m = len(elig)
        suf1 = [0] * m
        suf2: list[Optional[int]] = [None] * m
        best_i = m - 1
        second_i: Optional[int] = None
        suf1[m - 1] = best_i
        for i in range(m - 2, -1, -1):
            ri = (elig[i][3], elig[i][1], elig[i][0])
            rb = (elig[best_i][3], elig[best_i][1], elig[best_i][0])
            if ri < rb:
                if elig[best_i][0] != elig[i][0]:
                    second_i = best_i
                best_i = i
            elif elig[i][0] != elig[best_i][0]:
                if second_i is None or ri < (elig[second_i][3], elig[second_i][1], elig[second_i][0]):
                    second_i = i
            suf1[i] = best_i
            suf2[i] = second_i
        deps = [t[1] for t in elig]
        val = (elig, deps, suf1, suf2, len(trips), len(elig))
        leg2_prep_cache[key] = val
        return val

    # Note: for total_count on day when min_time_sec > 0, query un-time-filtered count only for the winning top legs!
    # Pass 1: exact O(log M) earliest-arrival lower-bound scoring across all structural pairs.
    prelim_by_bus_pair: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for total_stops, _bus1, _bus2, arr_sid, board_sid, l1, l2, min_wait in candidates:
        p1 = get_leg1_prep(l1)
        if p1 is None:
            continue
        p2 = get_leg2_prep(l2)
        if p2 is None:
            continue

        elig1, min_arr1, _l1_all_filtered, l1_from_time = p1
        elig2, deps2, suf1, suf2, _l2_all_filtered, l2_from_time = p2

        req_lb = min_arr1 + min_wait
        idx_lb = bisect_left(deps2, req_lb)
        if idx_lb >= len(elig2):
            continue
        lb_arr = elig2[suf1[idx_lb]][3]
        if max_arrival_sec is not None and lb_arr >= max_arrival_sec:
            continue

        # Exact pair selection over elig1 using prebuilt suffix minimum array (O(len(elig1) log len(elig2))).
        best_pair: Optional[tuple[tuple[str, int, str, int, str], tuple[str, int, str, int, str]]] = None
        best_score: Optional[tuple[int, int, int, str, str]] = None
        for t1 in elig1:
            req_dep = t1[3] + min_wait
            idx = bisect_left(deps2, req_dep)
            if idx >= len(elig2):
                continue
            j: Optional[int] = suf1[idx]
            if j is not None and elig2[j][0] == t1[0]:
                j = suf2[idx]
            if j is None:
                continue
            t2 = elig2[j]
            if max_arrival_sec is not None and t2[3] >= max_arrival_sec:
                continue
            wait_sec = t2[1] - t1[3]
            sc = (t2[3], wait_sec, t1[1], t1[0], t2[0])
            if best_score is None or sc < best_score:
                best_score = sc
                best_pair = (t1, t2)

        if best_pair is None:
            continue

        t1_c, t2_c = best_pair
        bus_pair_sig = (l1["bus"], l1["dir"], l2["bus"], l2["dir"])
        entry = {
            "total_stops": total_stops,
            "arr_sec": t2_c[3],
            "dep_sec": t1_c[1],
            "wait_sec": t2_c[1] - t1_c[3],
            "walk_meters": 0 if arr_sid == board_sid else 1,
            "l1": l1,
            "l2": l2,
            "t1": t1_c,
            "t2": t2_c,
            "l1_from_time": l1_from_time,
            "l2_from_time": l2_from_time,
            "arr_sid": arr_sid,
            "board_sid": board_sid,
            "min_wait": min_wait,
        }
        prev = prelim_by_bus_pair.get(bus_pair_sig)
        if prev is None or (
            (entry["arr_sec"], entry["walk_meters"], entry["total_stops"], entry["wait_sec"], entry["dep_sec"], arr_sid, board_sid)
            < (prev["arr_sec"], prev["walk_meters"], prev["total_stops"], prev["wait_sec"], prev["dep_sec"], prev["arr_sid"], prev["board_sid"])
        ):
            prelim_by_bus_pair[bus_pair_sig] = entry

    if not prelim_by_bus_pair:
        return []

    verified = prelim_by_bus_pair
    transfer_stop_ids: set[str] = set()
    for v in verified.values():
        if v["arr_sid"] != v["board_sid"]:
            transfer_stop_ids.add(v["arr_sid"])
            transfer_stop_ids.add(v["board_sid"])
    if transfer_stop_ids:
        xfer_stop_info = _load_stop_dict(conn, transfer_stop_ids)
        for v in verified.values():
            if v["arr_sid"] != v["board_sid"]:
                s_from = xfer_stop_info.get(v["arr_sid"], {})
                s_to = xfer_stop_info.get(v["board_sid"], {})
                if (
                    s_from.get("stop_lat") is not None
                    and s_from.get("stop_lon") is not None
                    and s_to.get("stop_lat") is not None
                    and s_to.get("stop_lon") is not None
                ):
                    v["walk_meters"] = int(
                        round(
                            _haversine_meters(
                                float(s_from["stop_lat"]),
                                float(s_from["stop_lon"]),
                                float(s_to["stop_lat"]),
                                float(s_to["stop_lon"]),
                            )
                        )
                    )
                else:
                    v["walk_meters"] = 0

    ordered = sorted(
        verified.values(),
        key=lambda v: (
            v["arr_sec"],
            v["walk_meters"],
            v["total_stops"],
            v["wait_sec"],
            v["dep_sec"],
            v["l1"]["bus"],
            v["l2"]["bus"],
            v["l1"]["head"],
            v["l2"]["head"],
            tuple(v["l1"]["stop_ids"]),
            tuple(v["l2"]["stop_ids"]),
        ),
    )
    if limit is not None:
        ordered = ordered[:limit]

    # Fetch exact full-day trip counts & stop details ONLY for the kept top itineraries.
    full_day_counts: dict[tuple[int, int, int], int] = {}
    for v in ordered:
        for leg, from_key in ((v["l1"], "l1_from_time"), (v["l2"], "l2_from_time")):
            lk = (leg["pid"], leg["board_seq"], leg["alight_seq"])
            if lk not in full_day_counts:
                if depart_after_sec == 0 and max_arrival_sec is None:
                    full_day_counts[lk] = v[from_key]
                else:
                    full_day_counts[lk] = len(
                        _fetch_leg_trips(conn, leg["pid"], leg["board_seq"], leg["alight_seq"], active_services)
                    )
        v["l1_count"] = full_day_counts[(v["l1"]["pid"], v["l1"]["board_seq"], v["l1"]["alight_seq"])]
        v["l2_count"] = full_day_counts[(v["l2"]["pid"], v["l2"]["board_seq"], v["l2"]["alight_seq"])]

    needed_stops: set[str] = set()
    for v in ordered:
        needed_stops.update(v["l1"]["stop_ids"])
        needed_stops.update(v["l2"]["stop_ids"])
    stop_info = _load_stop_dict(conn, needed_stops)

    fare_tables_available = _has_fare_tables(conn)
    results: list[dict[str, Any]] = []
    for v in ordered:
        l1 = v["l1"]
        l2 = v["l2"]
        t1 = v["t1"]
        t2 = v["t2"]

        seg1 = _build_segment_payload(
            route_id=l1["route_id"],
            bus_number=l1["bus"],
            route_long_name=l1["route_long_name"],
            direction_id=l1["dir"],
            headsign=l1["head"],
            leg_stop_ids=l1["stop_ids"],
            stop_info=stop_info,
            sample_dep_time=t1[2],
            sample_arr_time=t1[4],
            departures_on_date=v["l1_count"],
            sample_dep_sec=t1[1],
            sample_arr_sec=t1[3],
            departures_from_time=v["l1_from_time"],
            depart_after_str=depart_after_str,
            iso_date=iso_date,
            trip_id=t1[0],
            board_seq=l1["board_seq"],
            alight_seq=l1["alight_seq"],
            stop_sequences=l1["stop_sequences"],
        )
        seg2 = _build_segment_payload(
            route_id=l2["route_id"],
            bus_number=l2["bus"],
            route_long_name=l2["route_long_name"],
            direction_id=l2["dir"],
            headsign=l2["head"],
            leg_stop_ids=l2["stop_ids"],
            stop_info=stop_info,
            sample_dep_time=t2[2],
            sample_arr_time=t2[4],
            departures_on_date=v["l2_count"],
            sample_dep_sec=t2[1],
            sample_arr_sec=t2[3],
            departures_from_time=v["l2_from_time"],
            depart_after_str=depart_after_str,
            iso_date=iso_date,
            trip_id=t2[0],
            board_seq=l2["board_seq"],
            alight_seq=l2["alight_seq"],
            stop_sequences=l2["stop_sequences"],
        )

        leg1_fare = _match_leg_fare(
            conn=conn,
            route_id=l1["route_id"],
            bus_number=l1["bus"],
            route_desc=l1["route_desc"],
            leg_stop_ids=l1["stop_ids"],
            stop_info=stop_info,
            leg_index=0,
            fare_tables_available=fare_tables_available,
        )
        leg2_fare = _match_leg_fare(
            conn=conn,
            route_id=l2["route_id"],
            bus_number=l2["bus"],
            route_desc=l2["route_desc"],
            leg_stop_ids=l2["stop_ids"],
            stop_info=stop_info,
            leg_index=1,
            fare_tables_available=fare_tables_available,
        )
        fare = _price_transfer_itinerary(
            conn=conn,
            l1=l1,
            l2=l2,
            leg1_fare=leg1_fare,
            leg2_fare=leg2_fare,
            stop_info=stop_info,
            dep1_sec=t1[1],
            dep2_sec=t2[1],
            fare_tables_available=fare_tables_available,
            is_recovery=is_recovery,
        )

        arr_name = stop_info[v["arr_sid"]]["stop_name"]
        board_name = stop_info[v["board_sid"]]["stop_name"]
        arr_name_kn = stop_info[v["arr_sid"]]["kannada_name"] or arr_name
        board_name_kn = stop_info[v["board_sid"]]["kannada_name"] or board_name
        if v["arr_sid"] == v["board_sid"]:
            merged_stops = seg1["stops"] + seg2["stops"][1:]
            merged_stops_kn = seg1["stops_kn"] + seg2["stops_kn"][1:]
            transfer_label = arr_name
            transfer_label_kn = arr_name_kn
        else:
            merged_stops = seg1["stops"] + seg2["stops"]
            merged_stops_kn = seg1["stops_kn"] + seg2["stops_kn"]
            transfer_label = arr_name if arr_name == board_name else f"{arr_name} -> {board_name}"
            transfer_label_kn = arr_name_kn if arr_name_kn == board_name_kn else f"{arr_name_kn}, {board_name_kn}"

        xfer_obj = {
            "from_stop_id": v["arr_sid"],
            "from_stop_name": arr_name,
            "from_stop_kn": arr_name_kn,
            "to_stop_id": v["board_sid"],
            "to_stop_name": board_name,
            "to_stop_kn": board_name_kn,
            "min_transfer_time": v["min_wait"],
            "scheduled_wait_minutes": max(0, round(v["wait_sec"] / 60)),
            "scheduled_wait_sec": v["wait_sec"],
            "walk_meters": v["walk_meters"],
            "same_stop": v["arr_sid"] == v["board_sid"],
        }
        timing = _compute_route_timing([seg1, seg2], depart_after_sec, depart_after_str, walk_meters=v["walk_meters"])

        results.append(
            {
                "id": f"transfer:{l1['route_id']}:{v['arr_sid']}:{v['board_sid']}:{l2['route_id']}:{v['total_stops']}",
                "label": f"Bus {l1['bus']} + Bus {l2['bus']}",
                "segments": [seg1, seg2],
                "stops": merged_stops,
                "stops_kn": merged_stops_kn,
                "transfer_count": 1,
                "transfer_stop": transfer_label,
                "transfer_stop_kn": transfer_label_kn,
                "transfer_stop_id": v["arr_sid"],
                "transfer_details": xfer_obj,
                "transfers": [xfer_obj],
                "stop_count": v["total_stops"],
                "service_date": iso_date,
                "fare": fare,
                **timing,
            }
        )
    return results


def _find_two_transfer_routes(
    conn: Any,
    origin_id: str,
    dest_id: str,
    active_services: set[str],
    iso_date: str,
    is_recovery: bool = False,
    depart_after_sec: int = 0,
    depart_after_str: str = "00:00",
    limit: Optional[int] = 3,
) -> list[dict[str, Any]]:
    """Find feasible 2-transfer (3-leg) GTFS routes ranked by destination arrival when direct and 1-transfer paths are absent."""
    svc_list = sorted(active_services)
    svc_ph = ",".join("?" for _ in svc_list)

    def fetch_touching(stop_id: str, is_pickup: bool) -> list[Any]:
        col = "ps.pickup_type != 1" if is_pickup else "ps.drop_off_type != 1"
        return conn.execute(
            f"""
            SELECT DISTINCT
                p.pattern_id, p.route_id, p.direction_id, p.trip_headsign,
                r.route_short_name, r.route_long_name, r.route_desc
            FROM pattern_stops ps
            JOIN patterns p ON p.pattern_id = ps.pattern_id
            JOIN routes r ON r.route_id = p.route_id
            WHERE ps.stop_id = ?
              AND {col}
              AND EXISTS (
                SELECT 1 FROM trips t
                WHERE t.pattern_id = p.pattern_id
                  AND t.service_id IN ({svc_ph})
              )
            """,
            [stop_id, *svc_list],
        ).fetchall()

    leg1_meta_rows = fetch_touching(origin_id, is_pickup=True)
    if not leg1_meta_rows:
        return []
    leg3_meta_rows = fetch_touching(dest_id, is_pickup=False)
    if not leg3_meta_rows:
        return []

    leg1_meta = {int(r["pattern_id"]): r for r in leg1_meta_rows}
    leg3_meta = {int(r["pattern_id"]): r for r in leg3_meta_rows}
    seqs13 = _load_pattern_sequences(conn, list(set(leg1_meta.keys()) | set(leg3_meta.keys())))

    leg1_by_arr: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for pid, meta in leg1_meta.items():
        seq = seqs13.get(pid, [])
        origin_indices = [idx for idx, (_, sid, ptype, _) in enumerate(seq) if sid == origin_id and ptype != 1]
        if not origin_indices:
            continue
        best_for_stop: dict[str, tuple[int, int, int]] = {}
        for oi in origin_indices:
            for ai in range(oi + 1, len(seq)):
                _, x_sid, _, dtype = seq[ai]
                if dtype == 1 or x_sid == origin_id or x_sid == dest_id:
                    continue
                hops = ai - oi
                prev = best_for_stop.get(x_sid)
                if prev is None or hops < prev[0]:
                    best_for_stop[x_sid] = (hops, oi, ai)
        bus1 = _format_bus_number(meta["route_short_name"], meta["route_long_name"], meta["route_id"])
        for x_sid, (hops, oi, ai) in best_for_stop.items():
            leg1_by_arr[x_sid].append(
                {
                    "pid": pid,
                    "route_id": meta["route_id"],
                    "bus": bus1,
                    "route_long_name": meta["route_long_name"] or "",
                    "route_desc": meta["route_desc"] or "",
                    "dir": meta["direction_id"] or "",
                    "head": meta["trip_headsign"] or "",
                    "board_seq": seq[oi][0],
                    "alight_seq": seq[ai][0],
                    "stops": hops,
                    "stop_ids": [entry[1] for entry in seq[oi : ai + 1]],
                    "stop_sequences": [entry[0] for entry in seq[oi : ai + 1]],
                }
            )

    leg3_by_board: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for pid, meta in leg3_meta.items():
        seq = seqs13.get(pid, [])
        dest_indices = [idx for idx, (_, sid, _, dtype) in enumerate(seq) if sid == dest_id and dtype != 1]
        if not dest_indices:
            continue
        best_for_stop: dict[str, tuple[int, int, int]] = {}
        for di in dest_indices:
            for bi in range(0, di):
                _, x_sid, ptype, _ = seq[bi]
                if ptype == 1 or x_sid == origin_id or x_sid == dest_id:
                    continue
                hops = di - bi
                prev = best_for_stop.get(x_sid)
                if prev is None or hops < prev[0]:
                    best_for_stop[x_sid] = (hops, bi, di)
        bus3 = _format_bus_number(meta["route_short_name"], meta["route_long_name"], meta["route_id"])
        for x_sid, (hops, bi, di) in best_for_stop.items():
            leg3_by_board[x_sid].append(
                {
                    "pid": pid,
                    "route_id": meta["route_id"],
                    "bus": bus3,
                    "route_long_name": meta["route_long_name"] or "",
                    "route_desc": meta["route_desc"] or "",
                    "dir": meta["direction_id"] or "",
                    "head": meta["trip_headsign"] or "",
                    "board_seq": seq[bi][0],
                    "alight_seq": seq[di][0],
                    "stops": hops,
                    "stop_ids": [entry[1] for entry in seq[bi : di + 1]],
                    "stop_sequences": [entry[0] for entry in seq[bi : di + 1]],
                }
            )

    if not leg1_by_arr or not leg3_by_board:
        return []

    # Map allowed transfer links at Junction 1 (arr1 -> board2) and Junction 2 (arr2 -> board3).
    forbidden_same: set[str] = set()
    same_min: dict[str, int] = {}
    board2_links: dict[str, list[tuple[str, int]]] = defaultdict(list)
    arr2_links: dict[str, list[tuple[str, int]]] = defaultdict(list)

    arr1_keys = list(leg1_by_arr.keys())
    for start in range(0, len(arr1_keys), 450):
        chunk = arr1_keys[start : start + 450]
        ph = ",".join("?" for _ in chunk)
        for trow in conn.execute(
            f"SELECT from_stop_id, to_stop_id, transfer_type, min_transfer_time FROM transfers WHERE from_stop_id IN ({ph})",
            chunk,
        ):
            f_sid = trow["from_stop_id"]
            t_sid = trow["to_stop_id"]
            ttype = int(trow["transfer_type"] or 0)
            mtt = int(trow["min_transfer_time"] or 0)
            if f_sid == t_sid:
                if ttype == 3:
                    forbidden_same.add(f_sid)
                else:
                    same_min[f_sid] = max(same_min.get(f_sid, 0), mtt)
            elif ttype != 3 and t_sid not in (origin_id, dest_id):
                board2_links[t_sid].append((f_sid, mtt))

    for arr1_sid in arr1_keys:
        if arr1_sid not in forbidden_same:
            board2_links[arr1_sid].append((arr1_sid, same_min.get(arr1_sid, 0)))

    board3_keys = list(leg3_by_board.keys())
    for start in range(0, len(board3_keys), 450):
        chunk = board3_keys[start : start + 450]
        ph = ",".join("?" for _ in chunk)
        for trow in conn.execute(
            f"SELECT from_stop_id, to_stop_id, transfer_type, min_transfer_time FROM transfers WHERE to_stop_id IN ({ph})",
            chunk,
        ):
            f_sid = trow["from_stop_id"]
            t_sid = trow["to_stop_id"]
            ttype = int(trow["transfer_type"] or 0)
            mtt = int(trow["min_transfer_time"] or 0)
            if f_sid == t_sid:
                if ttype == 3:
                    forbidden_same.add(t_sid)
                else:
                    same_min[t_sid] = max(same_min.get(t_sid, 0), mtt)
            elif ttype != 3 and f_sid not in (origin_id, dest_id):
                arr2_links[f_sid].append((t_sid, mtt))

    for b3_sid in board3_keys:
        if b3_sid not in forbidden_same:
            arr2_links[b3_sid].append((b3_sid, same_min.get(b3_sid, 0)))

    b2_stop_list = list(board2_links.keys())
    a2_stop_list = list(arr2_links.keys())
    if not b2_stop_list or not a2_stop_list:
        return []

    # Collect candidate middle patterns touching both board2 and arr2 stops via chunked indexed queries.
    pids_with_b2: set[int] = set()
    for start in range(0, len(b2_stop_list), 450):
        chunk = b2_stop_list[start : start + 450]
        ph = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"SELECT DISTINCT pattern_id FROM pattern_stops WHERE stop_id IN ({ph}) AND pickup_type != 1",
            chunk,
        ):
            pids_with_b2.add(int(row[0]))

    pids_with_a2: set[int] = set()
    for start in range(0, len(a2_stop_list), 450):
        chunk = a2_stop_list[start : start + 450]
        ph = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"SELECT DISTINCT pattern_id FROM pattern_stops WHERE stop_id IN ({ph}) AND drop_off_type != 1",
            chunk,
        ):
            pids_with_a2.add(int(row[0]))

    shared_mid_pids = sorted(pids_with_b2 & pids_with_a2)
    if not shared_mid_pids:
        return []

    mid_meta: dict[int, Any] = {}
    for start in range(0, len(shared_mid_pids), 400):
        chunk = shared_mid_pids[start : start + 400]
        mph = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"""
            SELECT DISTINCT
                p.pattern_id, p.route_id, p.direction_id, p.trip_headsign,
                r.route_short_name, r.route_long_name, r.route_desc
            FROM patterns p
            JOIN routes r ON r.route_id = p.route_id
            WHERE p.pattern_id IN ({mph})
              AND EXISTS (
                SELECT 1 FROM trips t
                WHERE t.pattern_id = p.pattern_id
                  AND t.service_id IN ({svc_ph})
              )
            """,
            [*chunk, *svc_list],
        ):
            mid_meta[int(row["pattern_id"])] = row

    if not mid_meta:
        return []

    mid_seqs = _load_pattern_sequences(conn, list(mid_meta.keys()))
    b2_set = set(b2_stop_list)
    a2_set = set(a2_stop_list)

    # Sort leg1 / leg3 buckets by shortest hops so we keep top options per junction stop cleanly.
    for arr_sid in leg1_by_arr:
        leg1_by_arr[arr_sid].sort(key=lambda x: (x["stops"], x["bus"], tuple(x["stop_ids"])))
    for b3_sid in leg3_by_board:
        leg3_by_board[b3_sid].sort(key=lambda x: (x["stops"], x["bus"], tuple(x["stop_ids"])))

    candidates: list[tuple[int, str, str, str, dict[str, Any], dict[str, Any], dict[str, Any], str, str, int, str, str, int]] = []
    for pid, meta in mid_meta.items():
        seq = mid_seqs.get(pid, [])
        b2_indices = [(idx, sid) for idx, (_, sid, ptype, _) in enumerate(seq) if ptype != 1 and sid in b2_set]
        a2_indices = [(idx, sid) for idx, (_, sid, _, dtype) in enumerate(seq) if dtype != 1 and sid in a2_set]
        if not b2_indices or not a2_indices:
            continue

        # Keep shortest valid (b2 -> a2) segment per stop pair on this middle pattern.
        best_mid_pairs: dict[tuple[str, str], tuple[int, int, int]] = {}
        for bi, b2_sid in b2_indices:
            for ai, a2_sid in a2_indices:
                if bi < ai and b2_sid != a2_sid:
                    hops2 = ai - bi
                    prev = best_mid_pairs.get((b2_sid, a2_sid))
                    if prev is None or hops2 < prev[0]:
                        best_mid_pairs[(b2_sid, a2_sid)] = (hops2, bi, ai)

        bus2 = _format_bus_number(meta["route_short_name"], meta["route_long_name"], meta["route_id"])
        for (b2_sid, a2_sid), (hops2, bi, ai) in best_mid_pairs.items():
            l2 = {
                "pid": pid,
                "route_id": meta["route_id"],
                "bus": bus2,
                "route_long_name": meta["route_long_name"] or "",
                "route_desc": meta["route_desc"] or "",
                "dir": meta["direction_id"] or "",
                "head": meta["trip_headsign"] or "",
                "board_seq": seq[bi][0],
                "alight_seq": seq[ai][0],
                "stops": hops2,
                "stop_ids": [entry[1] for entry in seq[bi : ai + 1]],
                "stop_sequences": [entry[0] for entry in seq[bi : ai + 1]],
            }
            for arr1_sid, min_wait1 in board2_links[b2_sid]:
                l1_opts = leg1_by_arr.get(arr1_sid, [])[:3]
                for b3_sid, min_wait2 in arr2_links[a2_sid]:
                    if arr1_sid == b3_sid:
                        continue
                    l3_opts = leg3_by_board.get(b3_sid, [])[:3]
                    for l1 in l1_opts:
                        if l1["route_id"] == l2["route_id"] and l1["dir"] == l2["dir"]:
                            continue
                        for l3 in l3_opts:
                            if l3["route_id"] == l2["route_id"] and l3["dir"] == l2["dir"]:
                                continue
                            total_stops = l1["stops"] + l2["stops"] + l3["stops"]
                            candidates.append(
                                (
                                    total_stops,
                                    l1["bus"],
                                    l2["bus"],
                                    l3["bus"],
                                    l1,
                                    l2,
                                    l3,
                                    arr1_sid,
                                    b2_sid,
                                    min_wait1,
                                    a2_sid,
                                    b3_sid,
                                    min_wait2,
                                )
                            )

    if not candidates:
        return []

    candidates.sort(
        key=lambda c: (
            c[0],
            c[1],
            c[2],
            c[3],
            c[7],
            c[8],
            c[10],
            c[11],
        )
    )

    needed_seqs: dict[int, set[int]] = defaultdict(set)
    for item in candidates[:600]:
        _, _b1, _b2, _b3, l1, l2, l3, _a1, _b2s, _m1, _a2, _b3s, _m2 = item
        needed_seqs[l1["pid"]].add(l1["board_seq"])
        needed_seqs[l1["pid"]].add(l1["alight_seq"])
        needed_seqs[l2["pid"]].add(l2["board_seq"])
        needed_seqs[l2["pid"]].add(l2["alight_seq"])
        needed_seqs[l3["pid"]].add(l3["board_seq"])
        needed_seqs[l3["pid"]].add(l3["alight_seq"])

    batch = _batch_fetch_pattern_stop_times(conn, needed_seqs, active_services)
    leg_trips_cache: dict[tuple[int, int, int], list[tuple[str, int, str, int, str]]] = {}

    def get_trips(leg: dict[str, Any]) -> list[tuple[str, int, str, int, str]]:
        key = (leg["pid"], leg["board_seq"], leg["alight_seq"])
        cached = leg_trips_cache.get(key)
        if cached is None:
            cached = _leg_trips_from_batch(batch, leg["pid"], leg["board_seq"], leg["alight_seq"])
            if not cached and leg["pid"] not in needed_seqs:
                cached = _fetch_leg_trips(conn, leg["pid"], leg["board_seq"], leg["alight_seq"], active_services)
            leg_trips_cache[key] = cached
        return cached

    verified: dict[tuple[Any, ...], dict[str, Any]] = {}
    inspected = 0

    for item in candidates:
        total_stops, _b1, _b2, _b3, l1, l2, l3, arr1_sid, b2_sid, min_wait1, a2_sid, b3_sid, min_wait2 = item
        if inspected >= 600 and verified:
            break

        bus_triple_sig = (l1["bus"], l1["dir"], l2["bus"], l2["dir"], l3["bus"], l3["dir"])
        inspected += 1

        trips1_all = get_trips(l1)
        trips2_all = get_trips(l2)
        trips3_all = get_trips(l3)
        if not trips1_all or not trips2_all or not trips3_all:
            continue

        trips1 = [t for t in trips1_all if t[1] >= depart_after_sec]
        trips2 = [t for t in trips2_all if t[1] >= depart_after_sec]
        trips3 = sorted([t for t in trips3_all if t[1] >= depart_after_sec], key=lambda t: (t[1], t[3], t[0]))
        if not trips1 or not trips2 or not trips3:
            continue

        # Build suffix min over trips3 so each (t1, t2) gets the earliest-arriving trip3 in O(1).
        m3 = len(trips3)
        suf3_1: list[int] = [0] * m3
        suf3_2: list[Optional[int]] = [None] * m3
        best3 = m3 - 1
        second3: Optional[int] = None
        suf3_1[m3 - 1] = best3
        for idx in range(m3 - 2, -1, -1):
            if (trips3[idx][3], trips3[idx][1], trips3[idx][0]) < (trips3[best3][3], trips3[best3][1], trips3[best3][0]):
                if trips3[best3][0] != trips3[idx][0]:
                    second3 = best3
                best3 = idx
            elif trips3[idx][0] != trips3[best3][0]:
                if second3 is None or (trips3[idx][3], trips3[idx][1], trips3[idx][0]) < (trips3[second3][3], trips3[second3][1], trips3[second3][0]):
                    second3 = idx
            suf3_1[idx] = best3
            suf3_2[idx] = second3

        t2_deps = [t[1] for t in trips2]
        t3_deps = [t[1] for t in trips3]
        best_chain: Optional[tuple[tuple[str, int, str, int, str], tuple[str, int, str, int, str], tuple[str, int, str, int, str]]] = None
        best_score: Optional[tuple[int, int, int, str]] = None

        for t1 in trips1:
            req_dep2 = t1[3] + min_wait1
            idx2 = bisect_left(t2_deps, req_dep2)
            for j2 in range(idx2, len(trips2)):
                t2 = trips2[j2]
                if t2[0] == t1[0]:
                    continue
                req_dep3 = t2[3] + min_wait2
                idx3 = bisect_left(t3_deps, req_dep3)
                if idx3 >= m3:
                    continue
                j3: Optional[int] = suf3_1[idx3]
                if j3 is not None and trips3[j3][0] == t2[0]:
                    j3 = suf3_2[idx3]
                if j3 is None:
                    continue
                t3 = trips3[j3]
                total_wait = (t2[1] - t1[3]) + (t3[1] - t2[3])
                sc = (t3[3], total_wait, t1[1], t1[0])
                if best_score is None or sc < best_score:
                    best_score = sc
                    best_chain = (t1, t2, t3)

        if best_chain is None:
            continue

        t1_c, t2_c, t3_c = best_chain
        entry = {
            "total_stops": total_stops,
            "arr_sec": t3_c[3],
            "dep_sec": t1_c[1],
            "wait_sec": (t2_c[1] - t1_c[3]) + (t3_c[1] - t2_c[3]),
            "l1": l1,
            "l2": l2,
            "l3": l3,
            "t1": t1_c,
            "t2": t2_c,
            "t3": t3_c,
            "l1_count": len(trips1_all),
            "l1_from_time": len(trips1),
            "l2_count": len(trips2_all),
            "l2_from_time": len(trips2),
            "l3_count": len(trips3_all),
            "l3_from_time": len(trips3),
            "arr1_sid": arr1_sid,
            "b2_sid": b2_sid,
            "min_wait1": min_wait1,
            "a2_sid": a2_sid,
            "b3_sid": b3_sid,
            "min_wait2": min_wait2,
        }
        prev = verified.get(bus_triple_sig)
        if prev is None or (
            (entry["arr_sec"], entry["total_stops"], entry["wait_sec"], entry["dep_sec"])
            < (prev["arr_sec"], prev["total_stops"], prev["wait_sec"], prev["dep_sec"])
        ):
            verified[bus_triple_sig] = entry

    if not verified:
        return []

    ordered = sorted(
        verified.values(),
        key=lambda v: (
            v["arr_sec"],
            v["total_stops"],
            v["wait_sec"],
            v["dep_sec"],
            v["l1"]["bus"],
            v["l2"]["bus"],
            v["l3"]["bus"],
            v["l1"]["head"],
            v["l2"]["head"],
            v["l3"]["head"],
        ),
    )
    if limit is not None:
        ordered = ordered[:limit]

    needed_stops: set[str] = set()
    for v in ordered:
        needed_stops.update(v["l1"]["stop_ids"])
        needed_stops.update(v["l2"]["stop_ids"])
        needed_stops.update(v["l3"]["stop_ids"])
    stop_info = _load_stop_dict(conn, needed_stops)
    fare_tables_available = _has_fare_tables(conn)

    results: list[dict[str, Any]] = []
    for v in ordered:
        legs_raw = [
            (v["l1"], v["t1"], v["l1_count"], v["l1_from_time"]),
            (v["l2"], v["t2"], v["l2_count"], v["l2_from_time"]),
            (v["l3"], v["t3"], v["l3_count"], v["l3_from_time"]),
        ]
        segments: list[dict[str, Any]] = []
        leg_fares: list[dict[str, Any]] = []
        for idx, (leg, trip, dep_cnt, from_cnt) in enumerate(legs_raw):
            segments.append(
                _build_segment_payload(
                    route_id=leg["route_id"],
                    bus_number=leg["bus"],
                    route_long_name=leg["route_long_name"],
                    direction_id=leg["dir"],
                    headsign=leg["head"],
                    leg_stop_ids=leg["stop_ids"],
                    stop_info=stop_info,
                    sample_dep_time=trip[2],
                    sample_arr_time=trip[4],
                    departures_on_date=dep_cnt,
                    sample_dep_sec=trip[1],
                    sample_arr_sec=trip[3],
                    departures_from_time=from_cnt,
                    depart_after_str=depart_after_str,
                    iso_date=iso_date,
                    trip_id=trip[0],
                    board_seq=leg["board_seq"],
                    alight_seq=leg["alight_seq"],
                    stop_sequences=leg["stop_sequences"],
                )
            )
            leg_fares.append(
                _match_leg_fare(
                    conn=conn,
                    route_id=leg["route_id"],
                    bus_number=leg["bus"],
                    route_desc=leg["route_desc"],
                    leg_stop_ids=leg["stop_ids"],
                    stop_info=stop_info,
                    leg_index=idx,
                    fare_tables_available=fare_tables_available,
                )
            )

        fare = _price_multi_leg_itinerary(leg_fares, is_recovery=is_recovery)

        def build_xfer(from_sid: str, to_sid: str, min_wait: int, wait_s: int) -> tuple[dict[str, Any], str, str, int]:
            fn = stop_info[from_sid]["stop_name"]
            tn = stop_info[to_sid]["stop_name"]
            fkn = stop_info[from_sid]["kannada_name"] or fn
            tkn = stop_info[to_sid]["kannada_name"] or tn
            lbl = fn if fn == tn else f"{fn} -> {tn}"
            lbl_kn = fkn if fkn == tkn else f"{fkn}, {tkn}"
            walk_m = 0
            if from_sid != to_sid:
                sf = stop_info.get(from_sid, {})
                st_rec = stop_info.get(to_sid, {})
                if sf.get("stop_lat") is not None and sf.get("stop_lon") is not None and st_rec.get("stop_lat") is not None and st_rec.get("stop_lon") is not None:
                    walk_m = int(round(_haversine_meters(float(sf["stop_lat"]), float(sf["stop_lon"]), float(st_rec["stop_lat"]), float(st_rec["stop_lon"]))))
            detail = {
                "from_stop_id": from_sid,
                "from_stop_name": fn,
                "from_stop_kn": fkn,
                "to_stop_id": to_sid,
                "to_stop_name": tn,
                "to_stop_kn": tkn,
                "min_transfer_time": min_wait,
                "scheduled_wait_minutes": max(0, round(wait_s / 60)),
                "scheduled_wait_sec": wait_s,
                "walk_meters": walk_m,
                "same_stop": from_sid == to_sid,
            }
            return detail, lbl, lbl_kn, walk_m

        w1_sec = v["t2"][1] - v["t1"][3]
        w2_sec = v["t3"][1] - v["t2"][3]
        x1_detail, x1_lbl, x1_lbl_kn, w1_m = build_xfer(v["arr1_sid"], v["b2_sid"], v["min_wait1"], w1_sec)
        x2_detail, x2_lbl, x2_lbl_kn, w2_m = build_xfer(v["a2_sid"], v["b3_sid"], v["min_wait2"], w2_sec)
        timing = _compute_route_timing(segments, depart_after_sec, depart_after_str, walk_meters=w1_m + w2_m)

        merged_stops = list(segments[0]["stops"])
        merged_stops_kn = list(segments[0]["stops_kn"])
        for seg, xd in ((segments[1], x1_detail), (segments[2], x2_detail)):
            if xd["same_stop"]:
                merged_stops.extend(seg["stops"][1:])
                merged_stops_kn.extend(seg["stops_kn"][1:])
            else:
                merged_stops.extend(seg["stops"])
                merged_stops_kn.extend(seg["stops_kn"])

        l1, l2, l3 = v["l1"], v["l2"], v["l3"]
        results.append(
            {
                "id": f"transfer2:{l1['route_id']}:{v['arr1_sid']}:{l2['route_id']}:{v['a2_sid']}:{l3['route_id']}:{v['total_stops']}",
                "label": f"Bus {l1['bus']} + Bus {l2['bus']} + Bus {l3['bus']}",
                "segments": segments,
                "stops": merged_stops,
                "stops_kn": merged_stops_kn,
                "transfer_count": 2,
                "transfer_stop": f"{x1_lbl} & {x2_lbl}",
                "transfer_stop_kn": f"{x1_lbl_kn}, {x2_lbl_kn}",
                "transfer_stop_id": v["arr1_sid"],
                "transfer_details": x1_detail,
                "transfers": [x1_detail, x2_detail],
                "stop_count": v["total_stops"],
                "service_date": iso_date,
                "fare": fare,
                **timing,
            }
        )
    return results


def _find_nearby_stops(conn: Any, anchor: StopRecord, max_walk_meters: int = 550) -> list[tuple[StopRecord, int, str]]:
    """Return nearby served boardable stops ordered by same-name/station first, then straight-line distance."""
    results: list[tuple[StopRecord, int, str]] = []
    seen_ids = {anchor.stop_id}

    def classify_and_add(rows: list[Any], fallback_rel: str) -> None:
        if not rows:
            return
        recs = _attach_duplicate_counts(conn, rows)
        for rec in recs:
            if rec.stop_id in seen_ids:
                continue
            seen_ids.add(rec.stop_id)
            if (
                anchor.stop_lat is not None
                and anchor.stop_lon is not None
                and rec.stop_lat is not None
                and rec.stop_lon is not None
            ):
                dist = int(round(_haversine_meters(anchor.stop_lat, anchor.stop_lon, rec.stop_lat, rec.stop_lon)))
            else:
                dist = 0 if (anchor.parent_station and rec.parent_station == anchor.parent_station) else max_walk_meters + 1
            if dist > max_walk_meters:
                continue
            if rec.stop_name == anchor.stop_name or (anchor.parent_station and rec.parent_station == anchor.parent_station):
                rel = "opposite_platform"
            else:
                rel = fallback_rel
            results.append((rec, dist, rel))

    # 1. Exact same stop name or same parent station (opposite-side platforms)
    if anchor.parent_station:
        station_rows = conn.execute(
            """
            SELECT * FROM stops
            WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
              AND stop_id != ?
              AND (parent_station = ? OR stop_name = ?)
            """,
            (anchor.stop_id, anchor.parent_station, anchor.stop_name),
        ).fetchall()
    else:
        station_rows = conn.execute(
            """
            SELECT * FROM stops
            WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
              AND stop_id != ?
              AND stop_name = ?
            """,
            (anchor.stop_id, anchor.stop_name),
        ).fetchall()
    classify_and_add(station_rows, "opposite_platform")

    # 2. Other served stops in walking bounding box (~550m)
    if anchor.stop_lat is not None and anchor.stop_lon is not None:
        deg_margin = 0.006
        near_rows = conn.execute(
            """
            SELECT * FROM stops
            WHERE trip_count > 0 AND COALESCE(location_type, '') != '1'
              AND stop_id != ?
              AND stop_lat BETWEEN ? AND ?
              AND stop_lon BETWEEN ? AND ?
            ORDER BY trip_count DESC
            LIMIT 40
            """,
            (
                anchor.stop_id,
                anchor.stop_lat - deg_margin,
                anchor.stop_lat + deg_margin,
                anchor.stop_lon - deg_margin,
                anchor.stop_lon + deg_margin,
            ),
        ).fetchall()
        classify_and_add(near_rows, "nearby_stop")

    results.sort(key=lambda item: (0 if item[2] == "opposite_platform" else 1, item[1], -item[0].trip_count, item[0].stop_id))
    return results


def _find_nearby_alternatives(
    conn: Any,
    origin_stop: StopRecord,
    dest_stop: StopRecord,
    active_services: set[str],
    iso_date: str,
    max_transfer_allowed: int,
    is_recovery: bool = False,
    depart_after_sec: int = 0,
    depart_after_str: str = "00:00",
    baseline_best: Optional[dict[str, Any]] = None,
) -> list[dict[str, Any]]:
    """Suggest verified opposite-side platforms or nearby walkable stops offering earlier arrival or fewer transfers."""
    orig_near = _find_nearby_stops(conn, origin_stop, max_walk_meters=550)
    dest_near = _find_nearby_stops(conn, dest_stop, max_walk_meters=550)
    if not orig_near and not dest_near:
        return []

    candidate_pairs: list[tuple[int, int, StopRecord, int, str, StopRecord, int, str]] = []
    seen_pairs: set[tuple[str, str]] = set()

    for d_rec, d_dist, d_rel in dest_near[:4]:
        key = (origin_stop.stop_id, d_rec.stop_id)
        if key not in seen_pairs and d_rec.stop_id != origin_stop.stop_id:
            seen_pairs.add(key)
            candidate_pairs.append(
                (0 if d_rel == "opposite_platform" else 1, d_dist, origin_stop, 0, "exact", d_rec, d_dist, d_rel)
            )

    for o_rec, o_dist, o_rel in orig_near[:4]:
        key = (o_rec.stop_id, dest_stop.stop_id)
        if key not in seen_pairs and o_rec.stop_id != dest_stop.stop_id:
            seen_pairs.add(key)
            candidate_pairs.append(
                (0 if o_rel == "opposite_platform" else 1, o_dist, o_rec, o_dist, o_rel, dest_stop, 0, "exact")
            )

    for o_rec, o_dist, o_rel in orig_near[:2]:
        if o_rel != "opposite_platform" or o_dist > 150:
            continue
        for d_rec, d_dist, d_rel in dest_near[:2]:
            if d_rel != "opposite_platform" or d_dist > 150 or o_rec.stop_id == d_rec.stop_id:
                continue
            key = (o_rec.stop_id, d_rec.stop_id)
            if key not in seen_pairs:
                seen_pairs.add(key)
                candidate_pairs.append((0, o_dist + d_dist, o_rec, o_dist, o_rel, d_rec, d_dist, d_rel))

    candidate_pairs.sort(key=lambda item: (item[0], item[1]))
    suggestions: list[dict[str, Any]] = []

    for _prio, total_walk, alt_o, o_walk, o_rel, alt_d, d_walk, d_rel in candidate_pairs[:12]:
        # Verify origin walking buffer before boarding; arrival walk is added to total destination arrival comparison.
        o_walk_sec = math.ceil(o_walk / 1.2) if o_walk > 0 else 0
        d_walk_sec = math.ceil(d_walk / 1.2) if d_walk > 0 else 0
        walk_minutes = max(1, math.ceil(total_walk / 72.0)) if total_walk > 0 else 0
        eff_dep_sec = depart_after_sec + o_walk_sec
        eff_dep_str = format_seconds_hhmm(eff_dep_sec) if o_walk_sec > 0 else depart_after_str

        alt_routes = _find_direct_routes(
            conn,
            alt_o.stop_id,
            alt_d.stop_id,
            active_services,
            iso_date,
            is_recovery=is_recovery,
            depart_after_sec=eff_dep_sec,
            depart_after_str=eff_dep_str,
            limit=3,
        )
        if not alt_routes and max_transfer_allowed >= 1:
            alt_routes = _find_transfer_routes(
                conn,
                alt_o.stop_id,
                alt_d.stop_id,
                active_services,
                iso_date,
                is_recovery=is_recovery,
                depart_after_sec=eff_dep_sec,
                depart_after_str=eff_dep_str,
                limit=3,
            )
        if not alt_routes and max_transfer_allowed >= 2:
            alt_routes = _find_two_transfer_routes(
                conn,
                alt_o.stop_id,
                alt_d.stop_id,
                active_services,
                iso_date,
                is_recovery=is_recovery,
                depart_after_sec=eff_dep_sec,
                depart_after_str=eff_dep_str,
                limit=3,
            )
        if not alt_routes:
            continue

        best = min(
            alt_routes,
            key=lambda r: (
                int(r.get("arrival_sec") or 10**9) + d_walk_sec,
                r["transfer_count"],
                r["stop_count"],
            ),
        )
        alt_arr_with_walk = int(best.get("arrival_sec") or 10**9) + d_walk_sec
        if baseline_best is not None:
            base_arr = int(baseline_best.get("arrival_sec") or 10**9)
            if best["transfer_count"] >= baseline_best["transfer_count"] and alt_arr_with_walk >= base_arr - 120:
                continue

        walk_verified = (
            (o_rel == "exact" or (origin_stop.stop_lat is not None and alt_o.stop_lat is not None))
            and (d_rel == "exact" or (dest_stop.stop_lat is not None and alt_d.stop_lat is not None))
        )

        if o_rel != "exact" and d_rel != "exact":
            changed_side = "both"
            relation = "opposite_platform"
            note = (
                f"Verified ~{o_walk}m (~{max(1, math.ceil(o_walk / 72.0))} min) walk to "
                f"{alt_o.stop_name} (#{alt_o.stop_code or alt_o.stop_id}) "
                f"and ~{d_walk}m walk from {alt_d.stop_name} (#{alt_d.stop_code or alt_d.stop_id})"
            )
        elif d_rel != "exact":
            changed_side = "destination"
            relation = d_rel
            prefix = "Opposite-side platform" if d_rel == "opposite_platform" else "Nearby stop"
            note = (
                f"{prefix}: ~{d_walk}m (~{walk_minutes} min) walk from "
                f"{alt_d.stop_name} (#{alt_d.stop_code or alt_d.stop_id})"
            )
        else:
            changed_side = "origin"
            relation = o_rel
            prefix = "Opposite-side platform" if o_rel == "opposite_platform" else "Nearby stop"
            note = (
                f"{prefix}: ~{o_walk}m (~{walk_minutes} min) walk to "
                f"{alt_o.stop_name} (#{alt_o.stop_code or alt_o.stop_id})"
            )

        first_seg = best["segments"][0] if best.get("segments") else {}
        suggestions.append(
            {
                "alt_origin_stop": alt_o.to_dict(),
                "alt_destination_stop": alt_d.to_dict(),
                "origin_walk_meters": o_walk,
                "destination_walk_meters": d_walk,
                "total_walk_meters": total_walk,
                "walk_minutes": walk_minutes,
                "walk_verified": walk_verified,
                "changed_side": changed_side,
                "relation": relation,
                "best_transfer_count": best["transfer_count"],
                "best_route_label": best["label"],
                "best_stop_count": best["stop_count"],
                "best_fare_display": best.get("fare", {}).get("total_display"),
                "best_departure_time": best.get("departure_time"),
                "best_arrival_time": best.get("arrival_time"),
                "best_arrival_sec": alt_arr_with_walk,
                "best_scheduled_duration_minutes": best.get("scheduled_duration_minutes"),
                "best_departures_on_date": first_seg.get("departures_on_date"),
                "note": note,
            }
        )

    suggestions.sort(
        key=lambda s: (
            s["best_transfer_count"],
            s["best_arrival_sec"],
            0 if s["relation"] == "opposite_platform" else 1,
            0 if s["changed_side"] != "both" else 1,
            s["total_walk_meters"],
            s["best_stop_count"],
        )
    )
    return suggestions[:4]


def _enrich_ambiguous_candidates(
    conn: Any,
    candidates: list[StopRecord],
    resolved_peer: Optional[StopRecord],
    active_services: Optional[set[str]],
    iso_date: Optional[str],
    depart_after_sec: int,
    depart_after_str: str,
    is_origin: bool,
) -> list[dict[str, Any]]:
    """
    Serialize ambiguous stop candidates with direct-connection hints when the opposite stop is known,
    so duplicate-name boarding points clearly expose direct options like Bus 227-T.
    """
    enriched: list[tuple[tuple[int, int, int], dict[str, Any]]] = []
    for idx, cand in enumerate(candidates):
        payload = cand.to_dict()
        direct_hints: list[dict[str, Any]] = []
        platform_hint: Optional[str] = None
        has_active_direct = False
        has_any_direct = False

        if resolved_peer is not None and active_services and iso_date and cand.stop_id != resolved_peer.stop_id:
            o_id = cand.stop_id if is_origin else resolved_peer.stop_id
            d_id = resolved_peer.stop_id if is_origin else cand.stop_id
            directs_now = _find_direct_routes(
                conn,
                o_id,
                d_id,
                active_services,
                iso_date,
                depart_after_sec=depart_after_sec,
                depart_after_str=depart_after_str,
                limit=5,
            )
            source_routes = directs_now
            if directs_now:
                has_active_direct = True
                has_any_direct = True
            else:
                directs_all = _find_direct_routes(
                    conn,
                    o_id,
                    d_id,
                    active_services,
                    iso_date,
                    depart_after_sec=0,
                    depart_after_str="00:00",
                    limit=5,
                )
                if directs_all:
                    source_routes = directs_all
                    has_any_direct = True

            seen_buses: set[str] = set()
            merged_preview: list[str] = []
            for rt in source_routes:
                seg = rt["segments"][0]
                bus = seg["route_short_name"]
                if bus not in seen_buses:
                    seen_buses.add(bus)
                    merged_preview.append(bus)
                direct_hints.append(
                    {
                        "bus_number": bus,
                        "headsign": seg.get("headsign"),
                        "departure_time": rt.get("departure_time"),
                        "arrival_time": rt.get("arrival_time"),
                        "departures_on_date": seg.get("departures_on_date"),
                        "departures_from_time": seg.get("departures_from_time") if has_active_direct else 0,
                        "fare_display": rt.get("fare", {}).get("total_display"),
                    }
                )
            for existing_bus in payload.get("sample_routes", []):
                if existing_bus not in seen_buses:
                    merged_preview.append(existing_bus)
                    seen_buses.add(existing_bus)
            if merged_preview:
                payload["sample_routes"] = merged_preview[:10]

            if direct_hints:
                top = direct_hints[0]
                buses_str = ", ".join(dict.fromkeys(h["bus_number"] for h in direct_hints[:3]))
                if has_active_direct:
                    dep_disp = (top.get("departure_time") or "")[:5]
                    cnt = top.get("departures_from_time") or top.get("departures_on_date") or 1
                    platform_hint = f"Direct bus {buses_str} to destination (next {dep_disp}, {cnt} trip{'s' if cnt != 1 else ''})"
                else:
                    platform_hint = f"Direct bus {buses_str} runs earlier on {iso_date} (no trips at or after {depart_after_str})"

        payload["direct_routes_to_peer"] = direct_hints
        payload["has_direct_to_peer"] = has_active_direct
        payload["has_any_direct_to_peer"] = has_any_direct
        payload["platform_hint"] = platform_hint
        enriched.append(((0 if has_active_direct else (1 if has_any_direct else 2), -len(direct_hints), idx), payload))

    enriched.sort(key=lambda item: item[0])
    return [item[1] for item in enriched]


def plan_journey(
    conn: Any,
    origin_query: Optional[str],
    destination_query: Optional[str],
    origin_stop_id: Optional[str] = None,
    destination_stop_id: Optional[str] = None,
    service_date: Optional[str] = None,
    departure_time: Optional[str] = None,
    is_recovery: bool = False,
) -> dict[str, Any]:
    """Shared deterministic GTFS planner used by both /api/plan and /api/recover."""
    origin_stop: Optional[StopRecord] = None
    origin_candidates: list[StopRecord] = []
    origin_err: Optional[PlannerError] = None
    dest_stop: Optional[StopRecord] = None
    dest_candidates: list[StopRecord] = []
    dest_err: Optional[PlannerError] = None

    try:
        origin_stop, origin_candidates = resolve_stop_input(
            conn, origin_query, origin_stop_id, "current stop" if is_recovery else "starting point"
        )
    except PlannerError as exc:
        origin_err = exc

    try:
        dest_stop, dest_candidates = resolve_stop_input(conn, destination_query, destination_stop_id, "destination")
    except PlannerError as exc:
        dest_err = exc

    if origin_err is not None and dest_err is not None:
        raise origin_err
    if origin_err is not None:
        if origin_err.code == "STOP_NOT_FOUND":
            if dest_stop is not None:
                origin_err.extra["resolved_destination"] = dest_stop.to_dict()
            if dest_candidates:
                origin_err.extra["destination_candidates"] = [c.to_dict() for c in dest_candidates]
        raise origin_err
    if dest_err is not None:
        if dest_err.code == "STOP_NOT_FOUND":
            if origin_stop is not None:
                dest_err.extra["resolved_origin"] = origin_stop.to_dict()
            if origin_candidates:
                dest_err.extra["origin_candidates"] = [c.to_dict() for c in origin_candidates]
        raise dest_err

    if origin_candidates or dest_candidates:
        ambig_services: Optional[set[str]] = None
        ambig_iso: Optional[str] = None
        ambig_dep_sec = 0
        ambig_dep_str = "00:00"
        try:
            _, ambig_iso, ambig_services, ambig_dep_sec, ambig_dep_str = resolve_departure_context(
                conn, service_date, departure_time
            )
        except PlannerError:
            pass

        enriched_origin = _enrich_ambiguous_candidates(
            conn, origin_candidates, dest_stop, ambig_services, ambig_iso, ambig_dep_sec, ambig_dep_str, is_origin=True
        )
        enriched_dest = _enrich_ambiguous_candidates(
            conn, dest_candidates, origin_stop, ambig_services, ambig_iso, ambig_dep_sec, ambig_dep_str, is_origin=False
        )
        raise PlannerError(
            status_code=409,
            code="AMBIGUOUS_STOP",
            message="Multiple boarding stops match your selection. Please choose the exact stop.",
            extra={
                "origin_query": origin_query,
                "destination_query": destination_query,
                "resolved_origin": origin_stop.to_dict() if origin_stop else None,
                "resolved_destination": dest_stop.to_dict() if dest_stop else None,
                "origin_candidates": enriched_origin,
                "destination_candidates": enriched_dest,
                "service_date": ambig_iso,
                "departure_time": ambig_dep_str,
            },
        )

    assert origin_stop is not None and dest_stop is not None
    if origin_stop.stop_id == dest_stop.stop_id:
        raise PlannerError(
            status_code=400,
            code="SAME_STOP",
            message="Starting point and destination must be different stops.",
        )

    _, iso_date, active_services, depart_after_sec, depart_after_str = resolve_departure_context(
        conn, service_date, departure_time
    )

    direct_routes = _find_direct_routes(
        conn,
        origin_stop.stop_id,
        dest_stop.stop_id,
        active_services,
        iso_date,
        is_recovery=is_recovery,
        depart_after_sec=depart_after_sec,
        depart_after_str=depart_after_str,
        limit=10,
    )
    direct_arr_cap: Optional[int] = None
    if len(direct_routes) >= 3:
        direct_arr_cap = int(direct_routes[2].get("arrival_sec") or 10**9)

    transfer_routes = _find_transfer_routes(
        conn,
        origin_stop.stop_id,
        dest_stop.stop_id,
        active_services,
        iso_date,
        is_recovery=is_recovery,
        depart_after_sec=depart_after_sec,
        depart_after_str=depart_after_str,
        limit=3,
        max_arrival_sec=direct_arr_cap,
    )

    combined = direct_routes + transfer_routes
    combined.sort(
        key=lambda r: (
            int(r.get("arrival_sec") or 10**9),
            r["transfer_count"],
            int(r.get("walk_meters") or 0),
            r["stop_count"],
            int(r.get("departure_sec") or 10**9),
            r["label"],
        )
    )
    routes = combined[:3]

    nearby_alternatives: list[dict[str, Any]] = []
    if not routes:
        two_xfer = _find_two_transfer_routes(
            conn,
            origin_stop.stop_id,
            dest_stop.stop_id,
            active_services,
            iso_date,
            is_recovery=is_recovery,
            depart_after_sec=depart_after_sec,
            depart_after_str=depart_after_str,
            limit=3,
        )
        routes = two_xfer[:3]
        nearby_alternatives = _find_nearby_alternatives(
            conn,
            origin_stop,
            dest_stop,
            active_services,
            iso_date,
            max_transfer_allowed=1 if routes else 2,
            is_recovery=is_recovery,
            depart_after_sec=depart_after_sec,
            depart_after_str=depart_after_str,
            baseline_best=routes[0] if routes else None,
        )
    elif (
        routes[0]["transfer_count"] > 0
        or int(routes[0].get("pre_board_wait_minutes") or 0) >= 25
        or int(routes[0].get("transfer_wait_minutes") or 0) >= 15
    ):
        nearby_alternatives = _find_nearby_alternatives(
            conn,
            origin_stop,
            dest_stop,
            active_services,
            iso_date,
            max_transfer_allowed=0 if routes[0]["transfer_count"] > 0 else 1,
            is_recovery=is_recovery,
            depart_after_sec=depart_after_sec,
            depart_after_str=depart_after_str,
            baseline_best=routes[0],
        )

    if not routes:
        raise PlannerError(
            status_code=404,
            code="NO_ROUTE_FOUND",
            message=(
                f"No direct, 1-transfer, or 2-transfer scheduled BMTC route was found from "
                f"{origin_stop.stop_name} to {dest_stop.stop_name} on {iso_date} at or after {depart_after_str}."
            ),
            extra={
                "origin": origin_stop.stop_name,
                "destination": dest_stop.stop_name,
                "origin_stop": origin_stop.to_dict(),
                "destination_stop": dest_stop.to_dict(),
                "service_date": iso_date,
                "departure_time": depart_after_str,
                "nearby_alternatives": nearby_alternatives,
            },
        )

    payload: dict[str, Any] = {
        "origin": origin_stop.stop_name,
        "destination": dest_stop.stop_name,
        "origin_stop": origin_stop.to_dict(),
        "destination_stop": dest_stop.to_dict(),
        "service_date": iso_date,
        "departure_time": depart_after_str,
        "routes": routes,
        "mode": "gtfs",
        "schedule_note": (
            f"Scheduled BMTC service for {iso_date}, departing at or after {depart_after_str} "
            "(Bengaluru time). Live vehicle arrivals are not included."
        ),
        "notice": (
            f"Scheduled BMTC service for {iso_date} (>= {depart_after_str}) from community-maintained GTFS data (ODbL). "
            "Verify route signage before boarding; SafarSaathi is not affiliated with BMTC."
        ),
    }
    if nearby_alternatives:
        payload["nearby_alternatives"] = nearby_alternatives
    return payload
