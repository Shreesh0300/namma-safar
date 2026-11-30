import {
  RouteGeometryLeg,
  RouteGeometryResponse,
  RouteOption,
  SimulationSnapshot,
  TransferDetails,
} from '../types/transit';

export type TimelineStop = {
  globalIndex: number;
  legIndex: number;
  localStopIndex: number;
  stopId: string;
  stopName: string;
  stopNameKn?: string;
  stopCode?: string | null;
  lat: number | null;
  lon: number | null;
  busNumber: string;
  distanceAlongLegM: number;
  isOrigin: boolean;
  isDestination: boolean;
  isTransferAlight: boolean;
  isTransferBoard: boolean;
  transferNote?: string;
};

export type TimelineTransition = {
  fromIndex: number;
  toIndex: number;
  kind: 'bus' | 'walk';
  legIndex: number;
  busNumber: string;
  walkMeters: number;
  fromDistM: number;
  toDistM: number;
  fromCoord: [number, number] | null;
  toCoord: [number, number] | null;
};

export type TimelineLeg = {
  legIndex: number;
  busNumber: string;
  headsign?: string | null;
  tripId?: string | null;
  isTransferLeg: boolean;
  isAcOrVajra: boolean;
  geometrySource: 'shape_dist_traveled' | 'shape_order_matched' | 'stop_fallback';
  isApproximate: boolean;
  coordinates: Array<[number, number]>;
  cumDistancesM: number[];
  totalDistanceM: number;
  startGlobalIndex: number;
  endGlobalIndex: number;
};

export type WalkingConnector = {
  transferIndex: number;
  fromGlobalIndex: number;
  toGlobalIndex: number;
  fromName: string;
  toName: string;
  walkMeters: number;
  scheduledWaitMinutes?: number | null;
  coordinates: Array<[number, number]>;
};

export type RouteTimeline = {
  routeId: string;
  stops: TimelineStop[];
  transitions: TimelineTransition[];
  legs: TimelineLeg[];
  walkingConnectors: WalkingConnector[];
  hasApproximateLeg: boolean;
  bounds: [[number, number], [number, number]] | null;
};

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const p1 = toRad(lat1);
  const p2 = toRad(lat2);
  const dp = toRad(lat2 - lat1);
  const dl = toRad(lon2 - lon1);
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
}

export function getTransferForGap(route: RouteOption, segIdx: number): TransferDetails | undefined {
  if (segIdx <= 0) return undefined;
  return route.transfers?.[segIdx - 1] ?? (segIdx === 1 ? route.transfer_details ?? undefined : undefined);
}

export function getSegmentStartIndices(route: RouteOption): number[] {
  const starts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < route.segments.length; i += 1) {
    if (i > 0) {
      const prevLen = route.segments[i - 1].stops?.length || 0;
      const xfer = getTransferForGap(route, i);
      const overlap = xfer?.same_stop ? 1 : 0;
      cursor += prevLen - overlap;
    }
    starts.push(cursor);
  }
  return starts;
}

export function isStepWalkingTransition(route: RouteOption, fromStopIdx: number): boolean {
  const starts = getSegmentStartIndices(route);
  for (let i = 1; i < starts.length; i += 1) {
    const xfer = getTransferForGap(route, i);
    if (xfer && !xfer.same_stop && fromStopIdx === starts[i] - 1) {
      return true;
    }
  }
  return false;
}

export function buildFallbackGeometry(route: RouteOption): RouteGeometryResponse {
  const allLats: number[] = [];
  const allLon: number[] = [];

  const legs: RouteGeometryLeg[] = route.segments.map((seg, legIdx) => {
    const segCoords = seg.stop_coordinates || [];
    const stopsCount = seg.stops.length;
    const coords: Array<[number, number]> = [];
    const cumM: number[] = [];
    const distByStop: number[] = [];
    let acc = 0;
    let prev: [number, number] | null = null;

    const geoStops = seg.stops.map((stopName, sIdx) => {
      let lat: number | null = segCoords[sIdx]?.[0] ?? null;
      let lon: number | null = segCoords[sIdx]?.[1] ?? null;
      if ((lat == null || lon == null) && sIdx === 0 && seg.boarding_stop) {
        lat = seg.boarding_stop.stop_lat ?? null;
        lon = seg.boarding_stop.stop_lon ?? null;
      } else if ((lat == null || lon == null) && sIdx === stopsCount - 1 && seg.alighting_stop) {
        lat = seg.alighting_stop.stop_lat ?? null;
        lon = seg.alighting_stop.stop_lon ?? null;
      }

      if (lat != null && lon != null) {
        if (prev) acc += haversineMeters(prev[0], prev[1], lat, lon);
        coords.push([lat, lon]);
        cumM.push(acc);
        prev = [lat, lon];
        allLats.push(lat);
        allLon.push(lon);
      }
      distByStop.push(acc);

      return {
        stop_index: sIdx,
        stop_id: seg.stop_ids?.[sIdx] || `stop-${legIdx}-${sIdx}`,
        stop_sequence: seg.stop_sequences?.[sIdx] ?? sIdx + 1,
        stop_name: stopName,
        kannada_name: seg.stops_kn?.[sIdx] || null,
        stop_code:
          sIdx === 0
            ? seg.boarding_stop?.stop_code || null
            : sIdx === stopsCount - 1
              ? seg.alighting_stop?.stop_code || null
              : null,
        lat,
        lon,
        distance_along_leg_m: acc,
      };
    });

    if (coords.length === 1) {
      coords.push([coords[0][0], coords[0][1]]);
      cumM.push(cumM[0]);
    }

    return {
      leg_index: legIdx,
      trip_id: seg.trip_id || null,
      shape_id: null,
      geometry_source: 'stop_fallback',
      is_approximate: true,
      total_distance_m: cumM.length > 0 ? cumM[cumM.length - 1] : 0,
      coordinates: coords,
      cum_distances_m: cumM,
      stops: geoStops,
    };
  });

  const bounds: [[number, number], [number, number]] | null =
    allLats.length > 0 && allLon.length > 0
      ? [
          [Math.min(...allLats), Math.min(...allLon)],
          [Math.max(...allLats), Math.max(...allLon)],
        ]
      : null;

  return {
    route_id: route.id,
    shape_available: false,
    has_approximate_leg: true,
    bounds,
    legs,
  };
}

export function interpolatePolylineAtDistance(
  coords: Array<[number, number]>,
  cumDistancesM: number[],
  targetDistM: number,
): [number, number] | null {
  if (coords.length === 0) return null;
  if (coords.length === 1 || cumDistancesM.length !== coords.length) {
    return coords[0];
  }
  const n = coords.length;
  if (targetDistM <= cumDistancesM[0]) return coords[0];
  if (targetDistM >= cumDistancesM[n - 1]) return coords[n - 1];

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumDistancesM[mid] <= targetDistM) lo = mid;
    else hi = mid;
  }

  const d0 = cumDistancesM[lo];
  const d1 = cumDistancesM[hi];
  if (d1 <= d0 + 1e-6) return coords[lo];
  const t = Math.max(0, Math.min(1, (targetDistM - d0) / (d1 - d0)));
  return [
    coords[lo][0] + t * (coords[hi][0] - coords[lo][0]),
    coords[lo][1] + t * (coords[hi][1] - coords[lo][1]),
  ];
}

export function buildRouteTimeline(
  route: RouteOption,
  geometry?: RouteGeometryResponse | null,
): RouteTimeline {
  const effectiveGeo =
    geometry && geometry.legs.length === route.segments.length
      ? geometry
      : buildFallbackGeometry(route);
  const segStarts = getSegmentStartIndices(route);

  const stops: TimelineStop[] = [];
  const legs: TimelineLeg[] = [];
  const walkingConnectors: WalkingConnector[] = [];

  const allLats: number[] = [];
  const allLons: number[] = [];

  route.segments.forEach((seg, legIdx) => {
    const legGeo = effectiveGeo.legs[legIdx];
    const busNumber = seg.route_short_name || seg.line_name;
    const legFare = route.fare?.legs?.[legIdx];
    const cls = `${legFare?.service_class || ''} ${busNumber}`.toUpperCase();
    const isAc = /VAJRA|VAYU|\bAC\b|KIA|^V-|^AC-/.test(cls);

    const startGlobal = segStarts[legIdx];
    const segLen = seg.stops.length;
    const endGlobal = startGlobal + segLen - 1;

    for (const [lat, lon] of legGeo.coordinates) {
      allLats.push(lat);
      allLons.push(lon);
    }

    legs.push({
      legIndex: legIdx,
      busNumber,
      headsign: seg.headsign,
      tripId: seg.trip_id,
      isTransferLeg: legIdx > 0,
      isAcOrVajra: isAc,
      geometrySource: legGeo.geometry_source,
      isApproximate: legGeo.is_approximate,
      coordinates: legGeo.coordinates,
      cumDistancesM: legGeo.cum_distances_m,
      totalDistanceM: legGeo.total_distance_m,
      startGlobalIndex: startGlobal,
      endGlobalIndex: endGlobal,
    });

    const xferPrev = getTransferForGap(route, legIdx);
    const xferNext = getTransferForGap(route, legIdx + 1);
    const prevOverlap = legIdx > 0 && xferPrev?.same_stop ? 1 : 0;

    for (let localIdx = prevOverlap; localIdx < segLen; localIdx += 1) {
      const globalIdx = startGlobal + localIdx;
      const gStop = legGeo.stops[localIdx];
      const lat = gStop?.lat ?? seg.stop_coordinates?.[localIdx]?.[0] ?? null;
      const lon = gStop?.lon ?? seg.stop_coordinates?.[localIdx]?.[1] ?? null;
      if (lat != null && lon != null) {
        allLats.push(lat);
        allLons.push(lon);
      }

      const isTransferBoard = legIdx > 0 && !xferPrev?.same_stop && localIdx === 0;
      const isTransferAlight = legIdx < route.segments.length - 1 && localIdx === segLen - 1;
      stops.push({
        globalIndex: globalIdx,
        legIndex: legIdx,
        localStopIndex: localIdx,
        stopId: gStop?.stop_id || seg.stop_ids?.[localIdx] || `stop-${legIdx}-${localIdx}`,
        stopName: seg.stops[localIdx],
        stopNameKn: seg.stops_kn?.[localIdx],
        stopCode:
          gStop?.stop_code ??
          (localIdx === 0
            ? seg.boarding_stop?.stop_code
            : localIdx === segLen - 1
              ? seg.alighting_stop?.stop_code
              : null),
        lat,
        lon,
        busNumber,
        distanceAlongLegM: gStop?.distance_along_leg_m ?? 0,
        isOrigin: globalIdx === 0,
        isDestination: globalIdx === route.stops.length - 1,
        isTransferAlight,
        isTransferBoard,
        transferNote: isTransferAlight
          ? xferNext?.same_stop
            ? `Change to Bus ${route.segments[legIdx + 1]?.route_short_name || route.segments[legIdx + 1]?.line_name}`
            : `Get off Bus ${busNumber} · Walk ~${xferNext?.walk_meters ?? 0}m`
          : isTransferBoard
            ? `Board Bus ${busNumber}`
            : undefined,
      });
    }

    if (legIdx > 0 && xferPrev && !xferPrev.same_stop) {
      const prevLegGeo = effectiveGeo.legs[legIdx - 1];
      const fromGeoStop = prevLegGeo.stops[prevLegGeo.stops.length - 1];
      const toGeoStop = legGeo.stops[0];
      const fromLat = fromGeoStop?.lat ?? route.segments[legIdx - 1].alighting_stop?.stop_lat ?? null;
      const fromLon = fromGeoStop?.lon ?? route.segments[legIdx - 1].alighting_stop?.stop_lon ?? null;
      const toLat = toGeoStop?.lat ?? seg.boarding_stop?.stop_lat ?? null;
      const toLon = toGeoStop?.lon ?? seg.boarding_stop?.stop_lon ?? null;
      const walkCoords: Array<[number, number]> =
        fromLat != null && fromLon != null && toLat != null && toLon != null
          ? [
              [fromLat, fromLon],
              [toLat, toLon],
            ]
          : [];
      walkingConnectors.push({
        transferIndex: legIdx - 1,
        fromGlobalIndex: startGlobal - 1,
        toGlobalIndex: startGlobal,
        fromName: xferPrev.from_stop_name,
        toName: xferPrev.to_stop_name,
        walkMeters: xferPrev.walk_meters ?? 0,
        scheduledWaitMinutes: xferPrev.scheduled_wait_minutes,
        coordinates: walkCoords,
      });
    }
  });

  // Build step-by-step transitions for 0 -> totalStops - 1
  const transitions: TimelineTransition[] = [];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const currStop = stops[i];
    const nextStop = stops[i + 1];
    const walkConn = walkingConnectors.find((w) => w.fromGlobalIndex === i && w.toGlobalIndex === i + 1);
    if (walkConn) {
      transitions.push({
        fromIndex: i,
        toIndex: i + 1,
        kind: 'walk',
        legIndex: nextStop.legIndex,
        busNumber: nextStop.busNumber,
        walkMeters: walkConn.walkMeters,
        fromDistM: 0,
        toDistM: 0,
        fromCoord: walkConn.coordinates[0] ?? (currStop.lat != null && currStop.lon != null ? [currStop.lat, currStop.lon] : null),
        toCoord: walkConn.coordinates[1] ?? (nextStop.lat != null && nextStop.lon != null ? [nextStop.lat, nextStop.lon] : null),
      });
    } else {
      // Check if bridging across a same-stop transfer hub onto nextStop's leg
      const activeLegIdx = nextStop.legIndex;
      const geoLeg = effectiveGeo.legs[activeLegIdx];
      const legMeta = legs[activeLegIdx];
      const fromDistM =
        currStop.legIndex === activeLegIdx
          ? currStop.distanceAlongLegM
          : (geoLeg.stops[0]?.distance_along_leg_m ?? 0);
      const toDistM = nextStop.distanceAlongLegM;
      transitions.push({
        fromIndex: i,
        toIndex: i + 1,
        kind: 'bus',
        legIndex: activeLegIdx,
        busNumber: legMeta.busNumber,
        walkMeters: 0,
        fromDistM,
        toDistM,
        fromCoord:
          interpolatePolylineAtDistance(legMeta.coordinates, legMeta.cumDistancesM, fromDistM) ??
          (currStop.lat != null && currStop.lon != null ? [currStop.lat, currStop.lon] : null),
        toCoord:
          interpolatePolylineAtDistance(legMeta.coordinates, legMeta.cumDistancesM, toDistM) ??
          (nextStop.lat != null && nextStop.lon != null ? [nextStop.lat, nextStop.lon] : null),
      });
    }
  }

  const bounds: [[number, number], [number, number]] | null =
    allLats.length > 0 && allLons.length > 0
      ? [
          [Math.min(...allLats), Math.min(...allLons)],
          [Math.max(...allLats), Math.max(...allLons)],
        ]
      : null;

  return {
    routeId: route.id,
    stops,
    transitions,
    legs,
    walkingConnectors,
    hasApproximateLeg: legs.some((l) => l.isApproximate),
    bounds,
  };
}

export function getMarkerStateAtSnapshot(
  timeline: RouteTimeline,
  snapshot: SimulationSnapshot,
): {
  lat: number | null;
  lon: number | null;
  mode: 'bus' | 'walk';
  busNumber: string;
  legIndex: number;
  effectiveStopIndex: number;
} {
  const maxIdx = Math.max(0, timeline.stops.length - 1);
  if (timeline.stops.length === 0) {
    return { lat: null, lon: null, mode: 'bus', busNumber: '', legIndex: 0, effectiveStopIndex: 0 };
  }

  if (snapshot.isAnimating && snapshot.fromStopIndex < maxIdx) {
    const tr = timeline.transitions[snapshot.fromStopIndex];
    if (tr) {
      const p = Math.max(0, Math.min(1, snapshot.progress));
      if (tr.kind === 'walk') {
        if (tr.fromCoord && tr.toCoord) {
          return {
            lat: tr.fromCoord[0] + p * (tr.toCoord[0] - tr.fromCoord[0]),
            lon: tr.fromCoord[1] + p * (tr.toCoord[1] - tr.fromCoord[1]),
            mode: 'walk',
            busNumber: tr.busNumber,
            legIndex: tr.legIndex,
            effectiveStopIndex: snapshot.fromStopIndex,
          };
        }
      } else {
        const leg = timeline.legs[tr.legIndex];
        const targetDist = tr.fromDistM + p * (tr.toDistM - tr.fromDistM);
        const pt = leg ? interpolatePolylineAtDistance(leg.coordinates, leg.cumDistancesM, targetDist) : null;
        if (pt) {
          return {
            lat: pt[0],
            lon: pt[1],
            mode: 'bus',
            busNumber: tr.busNumber,
            legIndex: tr.legIndex,
            effectiveStopIndex: snapshot.fromStopIndex,
          };
        }
      }
    }
  }

  const settledIdx = Math.max(0, Math.min(maxIdx, snapshot.stopIndex));
  const stop = timeline.stops[settledIdx];
  const leg = timeline.legs[stop.legIndex];
  const roadPt = leg ? interpolatePolylineAtDistance(leg.coordinates, leg.cumDistancesM, stop.distanceAlongLegM) : null;
  return {
    lat: roadPt?.[0] ?? stop.lat,
    lon: roadPt?.[1] ?? stop.lon,
    mode: 'bus',
    busNumber: stop.busNumber,
    legIndex: stop.legIndex,
    effectiveStopIndex: settledIdx,
  };
}
