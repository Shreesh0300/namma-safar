from __future__ import annotations

from bisect import bisect_right
import math
from typing import Any, Optional

from app.gtfs_common import haversine_meters


def _dedupe_coords_with_meta(
    pts: list[tuple[float, float, float]],
    min_step_m: float = 0.4,
) -> tuple[list[list[float]], list[float], list[float]]:
    """
    Collapse nearly-identical consecutive shape points while keeping endpoint fidelity.
    Returns ([[lat, lon], ...], raw_markers, cum_distances_m).
    """
    if not pts:
        return [], [], []
    coords: list[list[float]] = [[round(pts[0][0], 6), round(pts[0][1], 6)]]
    raw_markers: list[float] = [pts[0][2]]
    cum_m: list[float] = [0.0]

    prev_lat, prev_lon = pts[0][0], pts[0][1]
    acc_m = 0.0
    last_idx = len(pts) - 1
    for i in range(1, len(pts)):
        lat, lon, raw_m = pts[i]
        step = haversine_meters(prev_lat, prev_lon, lat, lon)
        if i < last_idx and step < min_step_m and raw_m <= raw_markers[-1] + 1e-6:
            continue
        if i < last_idx and step < min_step_m:
            continue
        acc_m += step
        coords.append([round(lat, 6), round(lon, 6)])
        raw_markers.append(raw_m)
        cum_m.append(round(acc_m, 2))
        prev_lat, prev_lon = lat, lon

    if len(coords) == 1:
        coords.append([coords[0][0], coords[0][1]])
        raw_markers.append(raw_markers[0])
        cum_m.append(cum_m[0])
    return coords, raw_markers, cum_m


def _map_marker_to_cum_m(marker: float, markers: list[float], cum_m: list[float]) -> float:
    if not markers or not cum_m:
        return 0.0
    if marker <= markers[0]:
        return cum_m[0]
    if marker >= markers[-1]:
        return cum_m[-1]
    idx = bisect_right(markers, marker) - 1
    idx = max(0, min(idx, len(markers) - 2))
    lo = markers[idx]
    hi = markers[idx + 1]
    if hi <= lo + 1e-9:
        return cum_m[idx]
    t = max(0.0, min(1.0, (marker - lo) / (hi - lo)))
    return round(cum_m[idx] + t * (cum_m[idx + 1] - cum_m[idx]), 2)


def _polyline_arc_lengths(pts: list[tuple[float, float]]) -> list[float]:
    if not pts:
        return []
    arcs = [0.0]
    acc = 0.0
    for i in range(1, len(pts)):
        acc += haversine_meters(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1])
        arcs.append(acc)
    return arcs


def _project_point_to_segment_m(
    p_lat: float,
    p_lon: float,
    a_lat: float,
    a_lon: float,
    b_lat: float,
    b_lon: float,
) -> tuple[float, float, float, float]:
    """Project (p_lat, p_lon) onto segment (A -> B), returning (proj_lat, proj_lon, t, dist_m)."""
    cos_lat = max(0.2, math.cos(math.radians((a_lat + b_lat) * 0.5)))
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * cos_lat

    dx = (b_lon - a_lon) * m_per_deg_lon
    dy = (b_lat - a_lat) * m_per_deg_lat
    px = (p_lon - a_lon) * m_per_deg_lon
    py = (p_lat - a_lat) * m_per_deg_lat
    len_sq = dx * dx + dy * dy
    if len_sq <= 1e-9:
        return a_lat, a_lon, 0.0, haversine_meters(p_lat, p_lon, a_lat, a_lon)
    t = max(0.0, min(1.0, (px * dx + py * dy) / len_sq))
    proj_lat = a_lat + t * (b_lat - a_lat)
    proj_lon = a_lon + t * (b_lon - a_lon)
    return proj_lat, proj_lon, t, haversine_meters(p_lat, p_lon, proj_lat, proj_lon)


def _interpolate_along_dist_shape(
    shape_pts: list[tuple[float, float, float]],
    target_dist: float,
) -> tuple[float, float, int]:
    """Interpolate (lat, lon, left_idx) on distance-ordered shape points at target_dist."""
    if target_dist <= shape_pts[0][2]:
        return shape_pts[0][0], shape_pts[0][1], 0
    if target_dist >= shape_pts[-1][2]:
        return shape_pts[-1][0], shape_pts[-1][1], len(shape_pts) - 1

    # Binary search right boundary among shape_pts distances.
    lo = 0
    hi = len(shape_pts) - 1
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if shape_pts[mid][2] <= target_dist:
            lo = mid
        else:
            hi = mid

    d0 = shape_pts[lo][2]
    d1 = shape_pts[hi][2]
    if d1 <= d0 + 1e-9:
        return shape_pts[lo][0], shape_pts[lo][1], lo
    t = max(0.0, min(1.0, (target_dist - d0) / (d1 - d0)))
    lat = shape_pts[lo][0] + t * (shape_pts[hi][0] - shape_pts[lo][0])
    lon = shape_pts[lo][1] + t * (shape_pts[hi][1] - shape_pts[lo][1])
    return lat, lon, lo


def _interpolate_along_arc_shape(
    coords: list[tuple[float, float]],
    arcs: list[float],
    target_arc: float,
) -> tuple[float, float, int]:
    if target_arc <= arcs[0]:
        return coords[0][0], coords[0][1], 0
    if target_arc >= arcs[-1]:
        return coords[-1][0], coords[-1][1], len(coords) - 1

    idx = bisect_right(arcs, target_arc) - 1
    idx = max(0, min(idx, len(coords) - 2))
    a0 = arcs[idx]
    a1 = arcs[idx + 1]
    if a1 <= a0 + 1e-9:
        return coords[idx][0], coords[idx][1], idx
    t = max(0.0, min(1.0, (target_arc - a0) / (a1 - a0)))
    lat = coords[idx][0] + t * (coords[idx + 1][0] - coords[idx][0])
    lon = coords[idx][1] + t * (coords[idx + 1][1] - coords[idx][1])
    return lat, lon, idx


def _slice_by_shape_dist(
    shape_rows: list[tuple[float, float, Optional[float]]],
    slice_stops: list[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    """
    Slice shape points strictly between boarding and alighting shape_dist_traveled values.
    Returns None if shape_dist_traveled values are missing or fail physical plausibility checks.
    """
    if len(shape_rows) < 2 or len(slice_stops) < 2:
        return None
    if any(r[2] is None for r in shape_rows):
        return None

    shape_pts: list[tuple[float, float, float]] = [(r[0], r[1], float(r[2])) for r in shape_rows]
    for i in range(len(shape_pts) - 1):
        if shape_pts[i][2] > shape_pts[i + 1][2] + 1e-6:
            return None
    shape_span = shape_pts[-1][2] - shape_pts[0][2]
    if shape_span <= 0.0:
        return None

    d_board = slice_stops[0].get("shape_dist_traveled")
    d_alight = slice_stops[-1].get("shape_dist_traveled")
    if d_board is None or d_alight is None:
        return None
    d_board_f = float(d_board)
    d_alight_f = float(d_alight)
    if d_alight_f < d_board_f - 1e-6:
        return None

    tol = max(100.0, 0.05 * shape_span)
    if d_board_f < shape_pts[0][2] - tol or d_alight_f > shape_pts[-1][2] + tol:
        return None

    d_start = max(shape_pts[0][2], min(shape_pts[-1][2], d_board_f))
    d_end = max(d_start, min(shape_pts[-1][2], d_alight_f))

    # Sanity-check endpoint positions against stop coordinates if available.
    b_lat, b_lon, idx_start = _interpolate_along_dist_shape(shape_pts, d_start)
    a_lat, a_lon, idx_end = _interpolate_along_dist_shape(shape_pts, d_end)
    for pt_lat, pt_lon, st in ((b_lat, b_lon, slice_stops[0]), (a_lat, a_lon, slice_stops[-1])):
        if st.get("lat") is not None and st.get("lon") is not None:
            if haversine_meters(pt_lat, pt_lon, float(st["lat"]), float(st["lon"])) > 1500.0:
                return None

    raw_slice: list[tuple[float, float, float]] = [(b_lat, b_lon, d_start)]
    for i in range(idx_start, min(idx_end + 1, len(shape_pts))):
        pt_lat, pt_lon, pt_d = shape_pts[i]
        if pt_d > d_start + 1e-6 and pt_d < d_end - 1e-6:
            raw_slice.append((pt_lat, pt_lon, pt_d))
    raw_slice.append((a_lat, a_lon, d_end))

    coords, marker_dists, cum_m = _dedupe_coords_with_meta(raw_slice)
    if len(coords) < 2:
        return None

    # Compute distance along leg for every boarded stop, handling occasional null intermediate distances cleanly.
    raw_stop_dists: list[Optional[float]] = []
    for idx, st in enumerate(slice_stops):
        if idx == 0:
            raw_stop_dists.append(d_start)
        elif idx == len(slice_stops) - 1:
            raw_stop_dists.append(d_end)
        else:
            sd = st.get("shape_dist_traveled")
            raw_stop_dists.append(float(sd) if sd is not None else None)

    slice_coords_tups = [(c[0], c[1]) for c in coords]
    stop_distances_m: list[float] = []
    last_cum = 0.0
    for idx, sd in enumerate(raw_stop_dists):
        st = slice_stops[idx]
        if sd is not None and d_start - 1e-6 <= sd <= d_end + 1e-6 and (not stop_distances_m or sd >= d_start):
            mapped = _map_marker_to_cum_m(max(d_start, min(d_end, sd)), marker_dists, cum_m)
        elif st.get("lat") is not None and st.get("lon") is not None and len(slice_coords_tups) >= 2:
            # Project onto the already-sliced road polyline forward from last_cum.
            best_m = last_cum
            best_err = float("inf")
            for seg_j in range(len(slice_coords_tups) - 1):
                if cum_m[seg_j + 1] + 1e-6 < last_cum:
                    continue
                _, _, t, err = _project_point_to_segment_m(
                    float(st["lat"]),
                    float(st["lon"]),
                    slice_coords_tups[seg_j][0],
                    slice_coords_tups[seg_j][1],
                    slice_coords_tups[seg_j + 1][0],
                    slice_coords_tups[seg_j + 1][1],
                )
                cand_m = cum_m[seg_j] + t * (cum_m[seg_j + 1] - cum_m[seg_j])
                if cand_m >= last_cum - 1e-6 and err < best_err:
                    best_err = err
                    best_m = max(last_cum, cand_m)
            mapped = round(best_m, 2)
        else:
            mapped = last_cum
        mapped = max(last_cum, min(cum_m[-1], mapped))
        stop_distances_m.append(round(mapped, 2))
        last_cum = mapped
    stop_distances_m[0] = 0.0
    stop_distances_m[-1] = cum_m[-1]

    return {
        "geometry_source": "shape_dist_traveled",
        "is_approximate": False,
        "coordinates": coords,
        "cum_distances_m": cum_m,
        "total_distance_m": cum_m[-1],
        "stop_distances_m": stop_distances_m,
    }


def _slice_by_order_matching(
    shape_rows: list[tuple[float, float, Optional[float]]],
    full_stops: list[dict[str, Any]],
    slice_start_idx: int,
    slice_end_idx: int,
) -> Optional[dict[str, Any]]:
    """
    Monotonically match the full trip stop sequence forward along shape segments using O(K * M) DP,
    then slice only the [slice_start_idx .. slice_end_idx] portion so loops never backtrack or wrap.
    """
    if len(shape_rows) < 2 or len(full_stops) < 2:
        return None
    if not (0 <= slice_start_idx < slice_end_idx < len(full_stops)):
        return None

    shape_coords = [(float(r[0]), float(r[1])) for r in shape_rows]
    arcs = _polyline_arc_lengths(shape_coords)
    if arcs[-1] <= 0.0:
        return None

    m_segs = len(shape_coords) - 1
    k_stops = len(full_stops)
    if any(st.get("lat") is None or st.get("lon") is None for st in full_stops):
        return None

    # Compute projection cost + arc position onto each shape segment per stop.
    err_matrix: list[list[float]] = []
    arc_matrix: list[list[float]] = []
    for s_idx, st in enumerate(full_stops):
        slat = float(st["lat"])
        slon = float(st["lon"])
        errs: list[float] = []
        s_arcs: list[float] = []
        exp_frac = s_idx / max(1, k_stops - 1)
        for j in range(m_segs):
            a_lat, a_lon = shape_coords[j]
            b_lat, b_lon = shape_coords[j + 1]
            _, _, t, err = _project_point_to_segment_m(slat, slon, a_lat, a_lon, b_lat, b_lon)
            seg_len = arcs[j + 1] - arcs[j]
            # Tiny 1e-3 meter tie-breaker keeps identical loop start/end overlapping stops ordered cleanly.
            bias = 1e-3 * abs((j / max(1, m_segs - 1)) - exp_frac)
            errs.append(err + bias)
            s_arcs.append(arcs[j] + t * seg_len)
        err_matrix.append(errs)
        arc_matrix.append(s_arcs)

    # Prefix-min DP enforcing monotonic non-decreasing shape segment index j_0 <= j_1 <= ... <= j_{K-1}.
    backptr: list[list[int]] = [[0] * m_segs for _ in range(k_stops)]
    prev_dp = list(err_matrix[0])

    for s_idx in range(1, k_stops):
        curr_dp = [0.0] * m_segs
        best_val = prev_dp[0]
        best_j = 0
        for j in range(m_segs):
            if prev_dp[j] < best_val:
                best_val = prev_dp[j]
                best_j = j
            curr_dp[j] = best_val + err_matrix[s_idx][j]
            backptr[s_idx][j] = best_j
        prev_dp = curr_dp

    end_j = min(range(m_segs), key=lambda j: prev_dp[j])
    chosen_js = [0] * k_stops
    chosen_js[k_stops - 1] = end_j
    for s_idx in range(k_stops - 1, 0, -1):
        chosen_js[s_idx - 1] = backptr[s_idx][chosen_js[s_idx]]

    # Verify stop-to-shape match quality across the boarded slice.
    slice_errs = [err_matrix[s][chosen_js[s]] for s in range(slice_start_idx, slice_end_idx + 1)]
    if not slice_errs or max(slice_errs) > 2000.0:
        return None

    matched_arcs: list[float] = []
    running_arc = 0.0
    for s_idx in range(k_stops):
        cand_arc = max(running_arc, arc_matrix[s_idx][chosen_js[s_idx]])
        matched_arcs.append(cand_arc)
        running_arc = cand_arc

    start_arc = matched_arcs[slice_start_idx]
    end_arc = matched_arcs[slice_end_idx]
    if end_arc <= start_arc + 1e-6:
        return None

    b_lat, b_lon, idx_start = _interpolate_along_arc_shape(shape_coords, arcs, start_arc)
    a_lat, a_lon, idx_end = _interpolate_along_arc_shape(shape_coords, arcs, end_arc)

    raw_slice: list[tuple[float, float, float]] = [(b_lat, b_lon, start_arc)]
    for i in range(idx_start, min(idx_end + 1, len(shape_coords))):
        if arcs[i] > start_arc + 1e-6 and arcs[i] < end_arc - 1e-6:
            raw_slice.append((shape_coords[i][0], shape_coords[i][1], arcs[i]))
    raw_slice.append((a_lat, a_lon, end_arc))

    coords, marker_arcs, cum_m = _dedupe_coords_with_meta(raw_slice)
    if len(coords) < 2:
        return None

    stop_distances_m = [
        _map_marker_to_cum_m(matched_arcs[s], marker_arcs, cum_m)
        for s in range(slice_start_idx, slice_end_idx + 1)
    ]
    stop_distances_m[0] = 0.0
    stop_distances_m[-1] = cum_m[-1]

    return {
        "geometry_source": "shape_order_matched",
        "is_approximate": False,
        "coordinates": coords,
        "cum_distances_m": cum_m,
        "total_distance_m": cum_m[-1],
        "stop_distances_m": stop_distances_m,
    }


def _build_stop_fallback(slice_stops: list[dict[str, Any]]) -> dict[str, Any]:
    """Build an explicitly labeled stop-to-stop approximate polyline when shape geometry is unavailable."""
    valid_pts: list[tuple[int, float, float]] = []
    for idx, st in enumerate(slice_stops):
        if st.get("lat") is not None and st.get("lon") is not None:
            valid_pts.append((idx, float(st["lat"]), float(st["lon"])))

    if not valid_pts:
        return {
            "geometry_source": "stop_fallback",
            "is_approximate": True,
            "coordinates": [],
            "cum_distances_m": [],
            "total_distance_m": 0.0,
            "stop_distances_m": [0.0 for _ in slice_stops],
        }

    coords: list[list[float]] = []
    cum_m: list[float] = []
    acc = 0.0
    prev_lat: Optional[float] = None
    prev_lon: Optional[float] = None
    dist_by_idx: dict[int, float] = {}
    for idx, lat, lon in valid_pts:
        if prev_lat is not None and prev_lon is not None:
            acc += haversine_meters(prev_lat, prev_lon, lat, lon)
        coords.append([round(lat, 6), round(lon, 6)])
        cum_m.append(round(acc, 2))
        dist_by_idx[idx] = round(acc, 2)
        prev_lat, prev_lon = lat, lon

    if len(coords) == 1:
        coords.append([coords[0][0], coords[0][1]])
        cum_m.append(cum_m[0])

    stop_distances_m: list[float] = []
    last_d = 0.0
    for idx in range(len(slice_stops)):
        d = dist_by_idx.get(idx, last_d)
        stop_distances_m.append(d)
        last_d = d

    return {
        "geometry_source": "stop_fallback",
        "is_approximate": True,
        "coordinates": coords,
        "cum_distances_m": cum_m,
        "total_distance_m": cum_m[-1],
        "stop_distances_m": stop_distances_m,
    }


def _load_stops_by_ids(conn: Any, stop_ids: list[str]) -> dict[str, dict[str, Any]]:
    unique_ids = list(dict.fromkeys(sid for sid in stop_ids if sid))
    if not unique_ids:
        return {}
    out: dict[str, dict[str, Any]] = {}
    for start in range(0, len(unique_ids), 450):
        chunk = unique_ids[start : start + 450]
        ph = ",".join("?" for _ in chunk)
        for row in conn.execute(
            f"SELECT stop_id, stop_name, kannada_name, stop_code, stop_lat, stop_lon FROM stops WHERE stop_id IN ({ph})",
            chunk,
        ):
            out[row["stop_id"]] = {
                "stop_id": row["stop_id"],
                "stop_name": row["stop_name"],
                "kannada_name": row["kannada_name"] or None,
                "stop_code": row["stop_code"] or None,
                "lat": float(row["stop_lat"]) if row["stop_lat"] is not None else None,
                "lon": float(row["stop_lon"]) if row["stop_lon"] is not None else None,
            }
    return out


def compute_itinerary_geometry(
    conn: Any,
    legs: list[dict[str, Any]],
    route_id: Optional[str] = None,
) -> dict[str, Any]:
    """
    Compute exact road geometry slices for each bus leg of a selected itinerary.
    Supports both valid shape_dist_traveled slicing and forward monotonic stop-to-shape matching,
    gracefully degrading to clearly labeled approximate stop-to-stop geometry if shapes are absent.
    """
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    has_shapes_table = "shapes" in tables
    st_cols = {row[1] for row in conn.execute("PRAGMA table_info(stop_times)").fetchall()}
    has_st_dist = "shape_dist_traveled" in st_cols

    legs_out: list[dict[str, Any]] = []
    all_lats: list[float] = []
    all_lons: list[float] = []

    for leg_idx, leg in enumerate(legs):
        trip_id = (leg.get("trip_id") or "").strip()
        board_seq = leg.get("board_seq")
        alight_seq = leg.get("alight_seq")
        req_stop_ids: list[str] = [str(s) for s in (leg.get("stop_ids") or []) if s]
        req_seqs: list[int] = [int(q) for q in (leg.get("stop_sequences") or [])]

        shape_id: Optional[str] = None
        full_stops: list[dict[str, Any]] = []
        slice_start_idx = 0
        slice_end_idx = -1

        if trip_id:
            trow = conn.execute(
                "SELECT trip_id, route_id, direction_id, COALESCE(shape_id, '') AS shape_id FROM trips WHERE trip_id = ?",
                (trip_id,),
            ).fetchone()
            if trow:
                shape_id = trow["shape_id"] or None
                dist_expr = "st.shape_dist_traveled" if has_st_dist else "NULL AS shape_dist_traveled"
                st_rows = conn.execute(
                    f"""
                    SELECT
                        st.stop_sequence,
                        st.stop_id,
                        {dist_expr},
                        s.stop_name,
                        s.kannada_name,
                        s.stop_code,
                        s.stop_lat,
                        s.stop_lon
                    FROM stop_times st
                    JOIN stops s ON s.stop_id = st.stop_id
                    WHERE st.trip_id = ?
                    ORDER BY st.stop_sequence ASC
                    """,
                    (trip_id,),
                ).fetchall()
                for idx, r in enumerate(st_rows):
                    seq_no = int(r["stop_sequence"])
                    full_stops.append(
                        {
                            "stop_sequence": seq_no,
                            "stop_id": r["stop_id"],
                            "stop_name": r["stop_name"],
                            "kannada_name": r["kannada_name"] or None,
                            "stop_code": r["stop_code"] or None,
                            "lat": float(r["stop_lat"]) if r["stop_lat"] is not None else None,
                            "lon": float(r["stop_lon"]) if r["stop_lon"] is not None else None,
                            "shape_dist_traveled": float(r["shape_dist_traveled"]) if r["shape_dist_traveled"] is not None else None,
                        }
                    )

                if full_stops:
                    if board_seq is not None and alight_seq is not None:
                        b_indices = [i for i, st in enumerate(full_stops) if st["stop_sequence"] == int(board_seq)]
                        a_indices = [i for i, st in enumerate(full_stops) if st["stop_sequence"] == int(alight_seq)]
                        if b_indices and a_indices and b_indices[0] < a_indices[0]:
                            slice_start_idx = b_indices[0]
                            slice_end_idx = a_indices[0]
                    if slice_end_idx <= slice_start_idx and len(req_stop_ids) >= 2:
                        for i in range(len(full_stops) - len(req_stop_ids) + 1):
                            if all(full_stops[i + off]["stop_id"] == req_stop_ids[off] for off in range(len(req_stop_ids))):
                                slice_start_idx = i
                                slice_end_idx = i + len(req_stop_ids) - 1
                                break

        if slice_end_idx <= slice_start_idx:
            # Fallback to requested stop_ids from stops table.
            stop_map = _load_stops_by_ids(conn, req_stop_ids)
            full_stops = []
            for idx, sid in enumerate(req_stop_ids):
                info = stop_map.get(sid) or {
                    "stop_id": sid,
                    "stop_name": sid,
                    "kannada_name": None,
                    "stop_code": None,
                    "lat": None,
                    "lon": None,
                }
                seq_val = req_seqs[idx] if idx < len(req_seqs) else idx + 1
                full_stops.append({**info, "stop_sequence": seq_val, "shape_dist_traveled": None})
            slice_start_idx = 0
            slice_end_idx = len(full_stops) - 1

        slice_stops = full_stops[slice_start_idx : slice_end_idx + 1] if slice_end_idx >= slice_start_idx else []

        shape_rows: list[tuple[float, float, Optional[float]]] = []
        if has_shapes_table and shape_id and len(slice_stops) >= 2:
            raw_sh = conn.execute(
                """
                SELECT shape_pt_lat, shape_pt_lon, shape_dist_traveled
                FROM shapes
                WHERE shape_id = ?
                ORDER BY shape_pt_sequence ASC
                """,
                (shape_id,),
            ).fetchall()
            shape_rows = [
                (
                    float(r["shape_pt_lat"]),
                    float(r["shape_pt_lon"]),
                    float(r["shape_dist_traveled"]) if r["shape_dist_traveled"] is not None else None,
                )
                for r in raw_sh
            ]

        sliced: Optional[dict[str, Any]] = None
        if shape_rows and len(slice_stops) >= 2:
            sliced = _slice_by_shape_dist(shape_rows, slice_stops)
            if sliced is None:
                sliced = _slice_by_order_matching(shape_rows, full_stops, slice_start_idx, slice_end_idx)
        if sliced is None:
            sliced = _build_stop_fallback(slice_stops)

        for lat, lon in sliced["coordinates"]:
            all_lats.append(lat)
            all_lons.append(lon)

        stops_payload: list[dict[str, Any]] = []
        for idx, st in enumerate(slice_stops):
            if st.get("lat") is not None and st.get("lon") is not None:
                all_lats.append(float(st["lat"]))
                all_lons.append(float(st["lon"]))
            stops_payload.append(
                {
                    "stop_index": idx,
                    "stop_id": st["stop_id"],
                    "stop_sequence": st["stop_sequence"],
                    "stop_name": st["stop_name"],
                    "kannada_name": st["kannada_name"],
                    "stop_code": st["stop_code"],
                    "lat": st["lat"],
                    "lon": st["lon"],
                    "distance_along_leg_m": sliced["stop_distances_m"][idx] if idx < len(sliced["stop_distances_m"]) else 0.0,
                }
            )

        legs_out.append(
            {
                "leg_index": leg_idx,
                "trip_id": trip_id or None,
                "shape_id": shape_id,
                "geometry_source": sliced["geometry_source"],
                "is_approximate": sliced["is_approximate"],
                "total_distance_m": sliced["total_distance_m"],
                "coordinates": sliced["coordinates"],
                "cum_distances_m": sliced["cum_distances_m"],
                "stops": stops_payload,
            }
        )

    bounds = None
    if all_lats and all_lons:
        bounds = [
            [round(min(all_lats), 6), round(min(all_lons), 6)],
            [round(max(all_lats), 6), round(max(all_lons), 6)],
        ]

    has_approx = any(leg["is_approximate"] for leg in legs_out)
    shape_avail = any(not leg["is_approximate"] and len(leg["coordinates"]) >= 2 for leg in legs_out)

    return {
        "route_id": route_id,
        "shapes_table_present": has_shapes_table,
        "shape_available": shape_avail,
        "has_approximate_leg": has_approx,
        "bounds": bounds,
        "legs": legs_out,
    }
