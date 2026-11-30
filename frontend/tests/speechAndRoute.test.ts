import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHindiConfusableSpeech,
  buildRouteSummarySpeech,
  extractPlacesFromTranscript,
  formatSpokenFare,
} from '../src/services/speechEngine';
import {
  formatDisplayTime,
  getFareSummaryDetails,
  getRouteTimingSummary,
  getSegmentFrequencyLabel,
} from '../src/utils/routeAdapter';
import {
  buildFallbackGeometry,
  buildRouteTimeline,
  getMarkerStateAtSnapshot,
  isStepWalkingTransition,
} from '../src/utils/journeySimulation';
import type { PlanResponse, RouteFare, RouteGeometryResponse, RouteOption } from '../src/types/transit';

test('extracts origin and destination across Hindi, mixed-script, Kannada, and English', () => {
  assert.deepEqual(extractPlacesFromTranscript('बनशंकरी से आर आर नगर जाना है'), {
    origin: 'बनशंकरी',
    destination: 'आर आर नगर',
  });
  assert.deepEqual(extractPlacesFromTranscript('मुझे वनशंकरी से आर.आर. नगर तक जाना चाहता हूं'), {
    origin: 'वनशंकरी',
    destination: 'आर.आर. नगर',
  });
  assert.deepEqual(extractPlacesFromTranscript('Banashankari से R R नगर bus बताइए'), {
    origin: 'Banashankari',
    destination: 'R R नगर',
  });
  assert.deepEqual(extractPlacesFromTranscript('ಮೆಜೆಸ್ಟಿಕ್ನಿಂದ ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿಗೆ ಹೋಗಬೇಕು'), {
    origin: 'ಮೆಜೆಸ್ಟಿಕ್',
    destination: 'ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿ',
  });
  assert.deepEqual(extractPlacesFromTranscript('From Majestic to Electronic City please'), {
    origin: 'Majestic',
    destination: 'Electronic City',
  });
});

test('Hindi confirmation triggers on competing alternatives while preserving confident genuine requests', () => {
  // Genuine high-confidence Dwarka Nagar with NO competing RR/other stop in alternatives -> no hijack!
  const genuineDwarka = analyzeHindiConfusableSpeech(
    'बनशंकरी से द्वारका नगर जाना है',
    0.93,
    [{ transcript: 'बनशंकरी से द्वारका नगर जाना है', confidence: 0.93 }],
    { origin: 'बनशंकरी', destination: 'द्वारका नगर' },
    '',
    false,
  );
  assert.equal(genuineDwarka, null);

  // Genuine high-confidence Mansa Nagar with NO competing alternative -> preserved!
  const genuineMansa = analyzeHindiConfusableSpeech(
    'बनशंकरी से मानसा नगर जाना है',
    0.91,
    [{ transcript: 'बनशंकरी से मानसा नगर जाना है', confidence: 0.91 }],
    { origin: 'बनशंकरी', destination: 'मानसा नगर' },
    '',
    false,
  );
  assert.equal(genuineMansa, null);

  // High-confidence Dwarka Nagar WITH competing RR Nagar / mixed-script alternative -> offer Hindi confirmation!
  const competingRr = analyzeHindiConfusableSpeech(
    'बनशंकरी से द्वारका नगर जाना है',
    0.92,
    [
      { transcript: 'बनशंकरी से द्वारका नगर जाना है', confidence: 0.92 },
      { transcript: 'बनशंकरी से R R नगर जाना है' },
    ],
    { origin: 'बनशंकरी', destination: 'द्वारका नगर' },
    '',
    false,
  );
  assert.ok(competingRr);
  assert.equal(competingRr.field, 'destination');
  assert.equal(competingRr.hasRrAlternative, true);

  // Competing non-Dwarka/non-Mansa alternatives (e.g. "आरा नगर" vs "आर आर नगर") -> offer confirmation!
  const competingGeneric = analyzeHindiConfusableSpeech(
    'बनशंकरी से आरा नगर जाना है',
    0.72,
    [
      { transcript: 'बनशंकरी से आरा नगर जाना है', confidence: 0.72 },
      { transcript: 'बनशंकरी से आर आर नगर जाना है' },
    ],
    { origin: 'बनशंकरी', destination: 'आरा नगर' },
    '',
    false,
  );
  assert.ok(competingGeneric);
  assert.equal(competingGeneric.field, 'destination');
  assert.ok(competingGeneric.rrQuery.includes('आर आर नगर'));
});

test('partial fare breakdown stays consistent across card, details, and EN/HI/KN speech', () => {
  const partialFare: RouteFare = {
    currency: 'INR',
    status: 'partial',
    ticket_model: 'unavailable',
    total_paise: null,
    total_rupees: null,
    total_display: null,
    breakdown_display: 'Bus A ₹18 · Bus B fare unknown · Total unavailable',
    label: 'Total fare unavailable',
    basis: 'Bus A ₹18 · Bus B fare unknown · Total unavailable',
    matched_fare_ids: ['F18'],
    legs: [
      {
        leg_index: 0,
        route_id: 'RA',
        bus_number: 'A',
        service_class: 'Ordinary',
        status: 'priced',
        amount_paise: 1800,
        amount_rupees: 18,
        amount_display: '₹18',
        currency: 'INR',
        fare_id: 'F18',
        source: 'GTFS fare_rules',
      },
      {
        leg_index: 1,
        route_id: 'RB',
        bus_number: 'B',
        service_class: 'Standard',
        status: 'unavailable',
        amount_paise: null,
        amount_rupees: null,
        amount_display: null,
        currency: 'INR',
        fare_id: null,
        source: null,
        reason: 'Missing fare rule',
      },
    ],
  };

  const details = getFareSummaryDetails(partialFare, false);
  assert.equal(details.headline, 'Total fare unavailable');
  assert.equal(details.breakdown, 'Bus A ₹18 · Bus B fare unknown · Total unavailable');

  const spokenEn = formatSpokenFare(partialFare, 'en-IN', false);
  const spokenHi = formatSpokenFare(partialFare, 'hi-IN', false);
  const spokenKn = formatSpokenFare(partialFare, 'kn-IN', false);
  assert.match(spokenEn, /Bus A ₹18.*Bus B fare unknown.*total unavailable/i);
  assert.match(spokenHi, /बस A ₹18.*बस B का किराया अज्ञात.*कुल किराया उपलब्ध नहीं/);
  assert.match(spokenKn, /ಬಸ್ ಎ ದರ 18 ರೂಪಾಯಿ.*ಬಸ್ ಬಿ ದರ ಲಭ್ಯವಿಲ್ಲ.*ಒಟ್ಟು ದರ ಲಭ್ಯವಿಲ್ಲ/);

  const route: RouteOption = {
    id: 'test-route',
    label: 'Bus A + Bus B',
    transfer_count: 1,
    stop_count: 10,
    fare: partialFare,
    segments: [
      { line_id: 'RA', line_name: 'A', route_short_name: 'A', stops: ['O', 'X'] },
      { line_id: 'RB', line_name: 'B', route_short_name: 'B', stops: ['X', 'D'] },
    ],
  };
  const planResp: PlanResponse = {
    origin: 'O',
    destination: 'D',
    service_date: '2026-11-28',
    routes: [route],
  };
  assert.match(buildRouteSummarySpeech(planResp, 'en-IN', false, 0), /Bus A ₹18/);
});

test('timing, wait breakdown, after-midnight formatting, and labeled bus frequency', () => {
  assert.equal(formatDisplayTime('24:30:00'), '12:30 am (+1d)');
  assert.equal(formatDisplayTime('11:28:13'), '11:28 am');

  const route: RouteOption = {
    id: '401-pair',
    label: 'Bus 401-KC + Bus 401-R',
    transfer_count: 1,
    stop_count: 24,
    departure_time: '11:28:13',
    arrival_time: '12:15:10',
    ride_minutes: 37,
    transfer_wait_minutes: 10,
    pre_board_wait_minutes: 0,
    scheduled_duration_minutes: 47,
    total_elapsed_from_search_minutes: 47,
    segments: [
      {
        line_id: 'L1',
        line_name: '401-KC',
        route_short_name: '401-KC',
        stops: ['KGR', 'ATG'],
        departures_on_date: 1,
        departures_from_time: 1,
        trip_frequency_label: 'Bus 401-KC: 1 scheduled trips on 2026-11-30',
      },
      {
        line_id: 'L2',
        line_name: '401-R',
        route_short_name: '401-R',
        stops: ['ATG', 'RRPB'],
        departures_on_date: 96,
        departures_from_time: 68,
        depart_after_time: '11:28',
        trip_frequency_label: 'Bus 401-R: 68 trips from 11:28 (96 total/day)',
      },
    ],
  };

  const timing = getRouteTimingSummary(route);
  assert.equal(timing.departureTime, '11:28 am');
  assert.equal(timing.arrivalTime, '12:15 pm');
  assert.equal(timing.rideMinutes, 37);
  assert.equal(timing.transferWaitMinutes, 10);
  assert.equal(timing.scheduledDurationMinutes, 47);

  assert.equal(
    getSegmentFrequencyLabel(route.segments[0]),
    'Bus 401-KC: 1 scheduled trips on 2026-11-30',
  );
  assert.equal(
    getSegmentFrequencyLabel(route.segments[1]),
    'Bus 401-R: 68 trips from 11:28 (96 total/day)',
  );
});

test('route timeline distinguishes walking transfers, animates bus along shape distance, and builds approximate fallback', () => {
  const walkTransferRoute: RouteOption = {
    id: 'xfer-walk-route',
    label: 'Bus 263 + Bus 227-T',
    transfer_count: 1,
    stop_count: 2,
    stops: ['Stop O', 'Bay A', 'Bay B', 'Dest Z'],
    transfers: [
      {
        from_stop_id: 'BAY_A',
        from_stop_name: 'Bay A',
        to_stop_id: 'BAY_B',
        to_stop_name: 'Bay B',
        min_transfer_time: 120,
        scheduled_wait_minutes: 6,
        walk_meters: 85,
        same_stop: false,
      },
    ],
    segments: [
      {
        line_id: 'R1',
        line_name: '263',
        route_short_name: '263',
        stops: ['Stop O', 'Bay A'],
        stop_ids: ['O', 'BAY_A'],
        stop_coordinates: [
          [12.9000, 77.4800],
          [12.9100, 77.4850],
        ],
      },
      {
        line_id: 'R2',
        line_name: '227-T',
        route_short_name: '227-T',
        stops: ['Bay B', 'Dest Z'],
        stop_ids: ['BAY_B', 'Z'],
        stop_coordinates: [
          [12.9108, 77.4855],
          [12.9300, 77.5150],
        ],
      },
    ],
  };

  assert.equal(isStepWalkingTransition(walkTransferRoute, 0), false);
  assert.equal(isStepWalkingTransition(walkTransferRoute, 1), true);
  assert.equal(isStepWalkingTransition(walkTransferRoute, 2), false);

  const fallback = buildFallbackGeometry(walkTransferRoute);
  assert.equal(fallback.has_approximate_leg, true);
  assert.equal(fallback.legs[0].geometry_source, 'stop_fallback');

  const roadGeometry: RouteGeometryResponse = {
    route_id: walkTransferRoute.id,
    shape_available: true,
    has_approximate_leg: false,
    bounds: [
      [12.9000, 77.4800],
      [12.9300, 77.5150],
    ],
    legs: [
      {
        leg_index: 0,
        geometry_source: 'shape_dist_traveled',
        is_approximate: false,
        total_distance_m: 1400,
        coordinates: [
          [12.9000, 77.4800],
          [12.9050, 77.4830],
          [12.9100, 77.4850],
        ],
        cum_distances_m: [0, 700, 1400],
        stops: [
          { stop_index: 0, stop_id: 'O', stop_sequence: 1, stop_name: 'Stop O', lat: 12.9000, lon: 77.4800, distance_along_leg_m: 0 },
          { stop_index: 1, stop_id: 'BAY_A', stop_sequence: 2, stop_name: 'Bay A', lat: 12.9100, lon: 77.4850, distance_along_leg_m: 1400 },
        ],
      },
      {
        leg_index: 1,
        geometry_source: 'shape_dist_traveled',
        is_approximate: false,
        total_distance_m: 3800,
        coordinates: [
          [12.9108, 77.4855],
          [12.9200, 77.5000],
          [12.9300, 77.5150],
        ],
        cum_distances_m: [0, 1900, 3800],
        stops: [
          { stop_index: 0, stop_id: 'BAY_B', stop_sequence: 1, stop_name: 'Bay B', lat: 12.9108, lon: 77.4855, distance_along_leg_m: 0 },
          { stop_index: 1, stop_id: 'Z', stop_sequence: 2, stop_name: 'Dest Z', lat: 12.9300, lon: 77.5150, distance_along_leg_m: 3800 },
        ],
      },
    ],
  };

  const tl = buildRouteTimeline(walkTransferRoute, roadGeometry);
  assert.equal(tl.walkingConnectors.length, 1);
  assert.equal(tl.hasApproximateLeg, false);

  // Mid-animation on Leg 1 follows the curved road midpoint (12.9050, 77.4830), NOT straight line!
  const midBus1 = getMarkerStateAtSnapshot(tl, {
    activeJourney: true,
    journeyCompleted: false,
    stopIndex: 0,
    isAnimating: true,
    fromStopIndex: 0,
    toStopIndex: 1,
    progress: 0.5,
    isWalking: false,
  });
  assert.equal(midBus1.mode, 'bus');
  assert.equal(midBus1.busNumber, '263');
  assert.ok(Math.abs((midBus1.lat ?? 0) - 12.9050) < 1e-5);
  assert.ok(Math.abs((midBus1.lon ?? 0) - 77.4830) < 1e-5);

  // Mid-animation across Bay A -> Bay B MUST be walk mode (never animating a bus along walking link)!
  const midWalk = getMarkerStateAtSnapshot(tl, {
    activeJourney: true,
    journeyCompleted: false,
    stopIndex: 1,
    isAnimating: true,
    fromStopIndex: 1,
    toStopIndex: 2,
    progress: 0.5,
    isWalking: true,
  });
  assert.equal(midWalk.mode, 'walk');
});
