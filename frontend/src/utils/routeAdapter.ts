import { RouteFare, RouteOption, RouteSegment, StopCandidate } from '../types/transit';

export function getBengaluruTodayIso(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function getBengaluruCurrentHHMM(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const h = parts.find((p) => p.type === 'hour')?.value || '09';
  const m = parts.find((p) => p.type === 'minute')?.value || '00';
  return `${h === '24' ? '00' : h}:${m}`;
}

export function getErrorMessage(error: unknown): string {
  if (typeof error === 'object' && error && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return 'Something went wrong. Please try again.';
}

export function formatStopMeta(candidate: StopCandidate): string {
  const parts: string[] = [];
  if (candidate.stop_code) parts.push(`#${candidate.stop_code}`);
  if (candidate.platform_code) parts.push(`Platform ${candidate.platform_code}`);
  if (candidate.platform_hint) {
    parts.push(candidate.platform_hint);
  } else if (candidate.sample_routes.length > 0) {
    parts.push(`Buses: ${candidate.sample_routes.slice(0, 3).join(', ')}`);
  }
  if (candidate.sample_headsigns.length > 0) {
    parts.push(`Towards ${candidate.sample_headsigns.slice(0, 2).join(', ')}`);
  }
  if ((candidate.duplicate_name_count ?? 1) > 1 && candidate.stop_lat != null && candidate.stop_lon != null) {
    parts.push(`${candidate.stop_lat.toFixed(4)}, ${candidate.stop_lon.toFixed(4)}`);
  }
  return parts.join(' · ');
}

export function formatShortTime(timeStr?: string | null): string {
  if (!timeStr) return '';
  const parts = timeStr.split(':');
  return parts.length >= 2 ? `${parts[0]}:${parts[1]}` : timeStr;
}

export function formatDisplayTime(timeStr?: string | null): string {
  if (!timeStr) return '';
  const parts = timeStr.split(':').map((p) => Number(p));
  if (parts.length < 2 || Number.isNaN(parts[0]) || Number.isNaN(parts[1])) {
    return formatShortTime(timeStr);
  }
  const rawHour = parts[0];
  const min = parts[1];
  const nextDay = rawHour >= 24 ? ' (+1d)' : '';
  const normHour = ((rawHour % 24) + 24) % 24;
  const suffix = normHour >= 12 ? 'pm' : 'am';
  const h12 = normHour % 12 === 0 ? 12 : normHour % 12;
  return `${h12}:${String(min).padStart(2, '0')} ${suffix}${nextDay}`;
}

export function computeTripDurationMinutes(depStr?: string | null, arrStr?: string | null): number | null {
  if (!depStr || !arrStr) return null;
  const parseSec = (value: string): number | null => {
    const parts = value.split(':').map((p) => Number(p));
    if (parts.length < 2 || parts.some((n) => Number.isNaN(n))) return null;
    return parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
  };
  const d = parseSec(depStr);
  const a = parseSec(arrStr);
  if (d == null || a == null || a < d) return null;
  return Math.round((a - d) / 60);
}

export function getRouteTimingSummary(route: RouteOption) {
  const firstSeg = route.segments[0];
  const lastSeg = route.segments[route.segments.length - 1];
  const depRaw = route.departure_time ?? firstSeg?.sample_departure_time ?? null;
  const arrRaw = route.arrival_time ?? lastSeg?.sample_arrival_time ?? null;
  const rideMinutes =
    route.ride_minutes ??
    route.segments.reduce(
      (sum, seg) => sum + (seg.ride_minutes ?? computeTripDurationMinutes(seg.sample_departure_time, seg.sample_arrival_time) ?? 0),
      0,
    );
  const transferWaitMinutes =
    route.transfer_wait_minutes ??
    (route.transfers
      ? route.transfers.reduce((sum, x) => sum + (x.scheduled_wait_minutes ?? 0), 0)
      : Math.max(
          0,
          (computeTripDurationMinutes(depRaw, arrRaw) ?? rideMinutes) - rideMinutes,
        ));
  const preBoardWaitMinutes = route.pre_board_wait_minutes ?? 0;
  const scheduledDurationMinutes =
    route.scheduled_duration_minutes ??
    computeTripDurationMinutes(depRaw, arrRaw) ??
    rideMinutes + transferWaitMinutes;
  const totalElapsedMinutes =
    route.total_elapsed_from_search_minutes ??
    scheduledDurationMinutes + preBoardWaitMinutes;
  return {
    departureTime: formatDisplayTime(depRaw),
    arrivalTime: formatDisplayTime(arrRaw),
    rideMinutes,
    transferWaitMinutes,
    preBoardWaitMinutes,
    scheduledDurationMinutes,
    totalElapsedMinutes,
    walkMeters: route.walk_meters ?? 0,
  };
}

export function getSegmentFrequencyLabel(seg: RouteSegment): string | null {
  if (seg.trip_frequency_label) return seg.trip_frequency_label;
  if (seg.departures_on_date == null) return null;
  const bus = seg.route_short_name || seg.line_name;
  if (seg.departures_from_time != null && seg.departures_from_time !== seg.departures_on_date && seg.depart_after_time) {
    return `Bus ${bus}: ${seg.departures_from_time} trips from ${seg.depart_after_time} (${seg.departures_on_date} total/day)`;
  }
  return `Bus ${bus}: ${seg.departures_on_date} scheduled trips/day`;
}

export function getFareHeadline(fare: RouteFare | undefined, isRecovery: boolean): string {
  if (!fare || fare.status === 'unavailable') {
    return 'Fare unavailable';
  }
  if (fare.status === 'partial' || !fare.total_display) {
    return 'Total fare unavailable';
  }
  if (isRecovery || fare.is_recovery_remaining) {
    return `Estimated remaining fare ${fare.total_display}`;
  }
  return `Estimated fare ${fare.total_display}`;
}

export function getTransferFareBreakdown(fare: RouteFare | undefined): string | null {
  if (!fare || fare.legs.length === 0) {
    return null;
  }
  if (fare.status === 'partial') {
    if (fare.breakdown_display) return fare.breakdown_display;
    const parts = fare.legs.map((leg) =>
      leg.status === 'priced' && leg.amount_display
        ? `Bus ${leg.bus_number} ${leg.amount_display}`
        : `Bus ${leg.bus_number} fare unknown`,
    );
    return `${parts.join(' · ')} · Total unavailable`;
  }
  if (fare.legs.length <= 1) {
    return fare.breakdown_display || null;
  }
  if (fare.ticket_model === 'single_transfer_ticket') {
    const buses = fare.legs.map((leg) => `Bus ${leg.bus_number}`).join(' + ');
    return `${buses} · One ticket covers both legs`;
  }
  const legParts = fare.legs.map(
    (leg) =>
      `Bus ${leg.bus_number} ${leg.status === 'priced' && leg.amount_display ? leg.amount_display : 'fare unknown'}`,
  );
  if (fare.ticket_model === 'separate_tickets') {
    return `${legParts.join(' · ')} (${fare.legs.length} separate tickets)`;
  }
  return legParts.join(' · ');
}

export function getFareSummaryDetails(
  fare: RouteFare | undefined,
  isRecovery: boolean,
): { headline: string; breakdown: string | null; sourceNote: string | null } {
  const headline = getFareHeadline(fare, isRecovery);
  const breakdown = getTransferFareBreakdown(fare);
  if (!fare) {
    return { headline, breakdown: null, sourceNote: null };
  }
  if (fare.is_estimate && fare.source) {
    return {
      headline,
      breakdown,
      sourceNote: `Estimate source: ${fare.source}`,
    };
  }
  return {
    headline,
    breakdown,
    sourceNote: fare.basis || null,
  };
}

export function formatApproximateWalk(meters: number): string {
  if (meters <= 0) return 'Same stop';
  return `~${Math.round(meters)}m walk`;
}

export type ServiceTierTone = 'emerald' | 'cobalt' | 'amber';

export function getServiceTierInfo(
  serviceClass?: string | null,
  busNumber?: string | null,
): { label: string; tone: ServiceTierTone } {
  const cls = (serviceClass || '').trim();
  const bus = (busNumber || '').trim().toUpperCase();
  if (
    /vayu|vajra|\bac\b/i.test(cls) ||
    bus.startsWith('V-') ||
    bus.startsWith('KIA') ||
    bus.startsWith('AC-')
  ) {
    return { label: cls || 'Vajra AC', tone: 'cobalt' };
  }
  if (/express/i.test(cls)) {
    return { label: cls, tone: 'emerald' };
  }
  return { label: cls || 'Standard BMTC', tone: 'emerald' };
}

export function isRouteAcOrVajra(route?: RouteOption): boolean {
  if (!route) return false;
  return route.segments.some((seg, idx) => {
    const legFare = route.fare?.legs[idx];
    const bus = seg.route_short_name || seg.line_name;
    return getServiceTierInfo(legFare?.service_class, bus).tone === 'cobalt';
  });
}
