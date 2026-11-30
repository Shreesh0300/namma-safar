import { HealthResponse, RouteGeometryResponse, RouteOption, StopCandidate } from '../types/transit';
import {
  ParsedRouteApiOutcome,
  parseRouteApiPayload,
  ROUTE_LOAD_FALLBACK_ERROR,
} from './speechEngine';

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health');
  return (await res.json()) as HealthResponse;
}

export async function searchStopsApi(
  query: string,
  limit = 8,
  signal?: AbortSignal,
): Promise<StopCandidate[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const res = await fetch(`/api/stops/search?q=${encodeURIComponent(trimmed)}&limit=${limit}`, {
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { stops?: StopCandidate[] };
  return data.stops || [];
}

export type PlanOrRecoverParams = {
  origin: string;
  originStopId: string | null;
  destination: string;
  destinationStopId: string | null;
  serviceDate?: string;
  departureTime?: string;
  isRecovery: boolean;
};

export async function fetchPlanOrRecover(params: PlanOrRecoverParams): Promise<ParsedRouteApiOutcome> {
  const payload = params.isRecovery
    ? {
        current_stop: params.origin,
        current_stop_id: params.originStopId,
        destination: params.destination,
        destination_stop_id: params.destinationStopId,
        service_date: params.serviceDate || undefined,
        departure_time: params.departureTime || undefined,
      }
    : {
        origin: params.origin,
        origin_stop_id: params.originStopId,
        destination: params.destination,
        destination_stop_id: params.destinationStopId,
        service_date: params.serviceDate || undefined,
        departure_time: params.departureTime || undefined,
      };

  let response: Response;
  try {
    response = await fetch(params.isRecovery ? '/api/recover' : '/api/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(ROUTE_LOAD_FALLBACK_ERROR);
  }

  const bodyText = await response.text();
  return parseRouteApiPayload(response.status, response.ok, bodyText);
}

export async function synthesizeKannadaTtsBlob(
  text: string,
  signal?: AbortSignal,
  voice = 'kn-IN-SapnaNeural',
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch('/api/tts/kn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }),
      signal,
    });
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') throw err;
    throw new Error('Kannada TTS network request failed');
  }
  if (!res.ok) {
    let detailMsg = 'Kannada TTS fallback unavailable';
    try {
      const payload = (await res.json()) as { detail?: { message?: string } | string };
      if (typeof payload?.detail === 'string' && payload.detail.trim()) {
        detailMsg = payload.detail;
      } else if (payload?.detail && typeof payload.detail === 'object' && payload.detail.message) {
        detailMsg = payload.detail.message;
      }
    } catch {
      // Ignore parse failure on error body.
    }
    throw new Error(detailMsg);
  }
  return res.blob();
}

export async function fetchRouteGeometry(
  route: RouteOption,
  signal?: AbortSignal,
): Promise<RouteGeometryResponse> {
  const payload = {
    route_id: route.id,
    legs: route.segments.map((seg) => ({
      trip_id: seg.trip_id || undefined,
      route_id: seg.line_id || undefined,
      board_seq: seg.board_seq ?? undefined,
      alight_seq: seg.alight_seq ?? undefined,
      stop_ids: seg.stop_ids || [],
      stop_sequences: seg.stop_sequences || [],
    })),
  };

  const res = await fetch('/api/route-geometry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw new Error(`Route geometry request failed (${res.status})`);
  }
  return (await res.json()) as RouteGeometryResponse;
}
