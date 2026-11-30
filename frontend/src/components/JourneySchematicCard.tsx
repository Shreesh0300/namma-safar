import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Footprints,
  IndianRupee,
  MapPin,
  Mic,
  Navigation,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Volume2,
} from 'lucide-react';
import {
  getLanguageConfig,
  Language,
  NearbyAlternative,
  RouteGeometryResponse,
  RouteOption,
  SimulationSnapshot,
  StopCandidate,
} from '../types/transit';
import { GeometryLoadStatus, RouteMapPreview } from './RouteJourneyMap';
import {
  formatApproximateWalk,
  formatDisplayTime,
  formatStopMeta,
  getFareHeadline,
  getFareSummaryDetails,
  getRouteTimingSummary,
  getSegmentFrequencyLabel,
  getServiceTierInfo,
  getTransferFareBreakdown,
  isRouteAcOrVajra,
} from '../utils/routeAdapter';

interface JourneySchematicCardProps {
  language: Language;
  routes: RouteOption[];
  selectedRoute: number;
  onSelectRoute: (index: number) => void;
  /** Called when rider explicitly clicks a card — selects the route AND opens the expanded map. */
  onSelectRouteAndOpen: (index: number) => void;
  /** Registers each card's button element so focus can return to it after the modal closes. */
  onRegisterCardRef?: (index: number, el: HTMLButtonElement | null) => void;
  origin: string;
  destination: string;
  originStopId: string | null;
  destinationStopId: string | null;
  serviceDate: string;
  recoveryMode: boolean;
  onEnterRecovery: () => void;
  onExitRecovery: () => void;
  onOriginChange: (val: string) => void;
  onOriginFocus: (focused: boolean) => void;
  originFocused: boolean;
  originSuggestions: StopCandidate[];
  onPickOriginSuggestion: (stop: StopCandidate) => void;
  ambiguousOrigin: StopCandidate[];
  onPickAmbiguousOrigin: (stop: StopCandidate) => void;
  onRunRecoverySearch: (currentStopName?: string) => void;
  onMicForRecovery: () => void;
  activeJourney: boolean;
  journeyCompleted: boolean;
  stopIndex: number;
  isAnimating: boolean;
  routeGeometry: RouteGeometryResponse | null;
  geometryStatus: GeometryLoadStatus;
  getSimulationSnapshot: () => SimulationSnapshot;
  subscribeSimulation: (listener: (snap: SimulationSnapshot) => void) => () => void;
  onOpenExpandedMap: () => void;
  expandButtonRef: React.RefObject<HTMLButtonElement>;
  showMapPreview?: boolean;
  onStartJourney: () => void;
  onAdvanceStop: () => void;
  spokenScript: string;
  isSpeaking: boolean;
  onSpeakGuide: () => void;
  onStopSpeaking: () => void;
  loading: boolean;
  error: string;
  notice: string;
  scheduleNote: string;
  nearbyAlternatives?: NearbyAlternative[];
  onSelectNearbyAlternative?: (alt: NearbyAlternative) => void;
}

export const JourneySchematicCard: React.FC<JourneySchematicCardProps> = ({
  language,
  routes,
  selectedRoute,
  onSelectRoute,
  onSelectRouteAndOpen,
  onRegisterCardRef,
  origin,
  destination,
  originStopId,
  serviceDate,
  recoveryMode,
  onEnterRecovery,
  onExitRecovery,
  onOriginChange,
  onOriginFocus,
  originFocused,
  originSuggestions,
  onPickOriginSuggestion,
  ambiguousOrigin,
  onPickAmbiguousOrigin,
  onRunRecoverySearch,
  onMicForRecovery,
  activeJourney,
  journeyCompleted,
  stopIndex,
  isAnimating,
  routeGeometry,
  geometryStatus,
  getSimulationSnapshot,
  subscribeSimulation,
  onOpenExpandedMap,
  expandButtonRef,
  showMapPreview = true,
  onStartJourney,
  onAdvanceStop,
  spokenScript,
  isSpeaking,
  onSpeakGuide,
  onStopSpeaking,
  loading,
  error,
  notice,
  scheduleNote,
  nearbyAlternatives = [],
  onSelectNearbyAlternative,
}) => {
  const strings = getLanguageConfig(language);
  const [expandedStops, setExpandedStops] = useState<boolean>(true);
  const activeRoute = routes[selectedRoute] || routes[0];

  const renderNearbyAlternativesBox = (forEmptyState: boolean) => {
    if (!nearbyAlternatives || nearbyAlternatives.length === 0) return null;
    return (
      <div
        className="ambiguity-panel nearby-alternatives-panel"
        style={{
          borderColor: 'rgba(15, 118, 110, 0.35)',
          background: '#F0FDFA',
          marginBottom: forEmptyState ? 0 : 14,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 700, color: '#0F766E' }}>
            {forEmptyState
              ? 'NEARBY SERVED PLATFORMS & WALKABLE STOPS (APPROX. WALK DISTANCE)'
              : 'FASTER OPPOSITE-PLATFORM / WALKABLE OPTIONS'}
          </span>
          <span className="font-mono-code" style={{ fontSize: 10, color: '#4A5056' }}>
            Uses your chosen date · click to inspect
          </span>
        </div>

        <div className="candidate-list" style={{ maxHeight: 260 }}>
          {nearbyAlternatives.map((alt, idx) => {
            const xferText =
              alt.best_transfer_count === 0
                ? 'Direct'
                : alt.best_transfer_count === 1
                  ? '1 transfer'
                  : `${alt.best_transfer_count} transfers`;
            return (
              <button
                key={`${alt.alt_origin_stop.stop_id}-${alt.alt_destination_stop.stop_id}-${idx}`}
                type="button"
                className="candidate-card"
                style={{ borderColor: 'rgba(15, 118, 110, 0.25)' }}
                onClick={() => onSelectNearbyAlternative?.(alt)}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                  <strong>{alt.note}</strong>
                  <span className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 700, color: '#0F766E' }}>
                    {alt.walk_verified ? 'Verified walk · ' : ''}
                    {xferText} · {alt.best_stop_count} stops
                    {alt.best_fare_display ? ` · ${alt.best_fare_display}` : ''}
                    {alt.best_arrival_time ? ` · Arr ${formatDisplayTime(alt.best_arrival_time)}` : ''}
                  </span>
                </div>
                <small>
                  {alt.alt_origin_stop.stop_name}
                  {alt.origin_walk_meters > 0 ? ` (${formatApproximateWalk(alt.origin_walk_meters)})` : ''}
                  {' → '}
                  {alt.alt_destination_stop.stop_name}
                  {alt.destination_walk_meters > 0 ? ` (${formatApproximateWalk(alt.destination_walk_meters)})` : ''}
                  {' · '}
                  {alt.best_route_label}
                  {alt.best_departure_time && alt.best_arrival_time
                    ? ` · ${formatDisplayTime(alt.best_departure_time)} → ${formatDisplayTime(alt.best_arrival_time)}`
                    : ''}
                </small>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderAmberRecoveryBanner = () => (
    <div className="amber-recovery-panel">
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 36, height: 36, borderRadius: 11, background: '#D97706', color: '#FFF', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
            <ShieldAlert size={19} />
          </span>
          <div>
            <div className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: '#B45309' }}>
              LIVE GTFS RECOVERY PROTOCOL · /api/recover
            </div>
            <h3 className="font-display" style={{ margin: '2px 0 0', fontSize: 17, fontWeight: 700 }}>
              {strings.missedStopActiveTitle}
            </h3>
          </div>
        </div>

        <button
          type="button"
          onClick={onExitRecovery}
          style={{
            borderRadius: 9,
            border: '1px solid rgba(217,119,6,0.35)',
            background: '#FFFFFF',
            color: '#92400E',
            padding: '6px 11px',
            fontSize: 12,
            fontWeight: 600,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            cursor: 'pointer',
          }}
        >
          <RotateCcw size={13} />
          Back to Normal Route
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderRadius: 10, background: 'rgba(255,255,255,0.75)', border: '1px solid rgba(217,119,6,0.25)', padding: '8px 12px', fontSize: 12 }}>
        <span className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, color: '#B45309' }}>
          DESTINATION KEPT:
        </span>
        <strong style={{ color: '#111315' }}>{destination || 'Select destination below'}</strong>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <label className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 700, color: '#92400E' }}>
          WHERE ARE YOU NOW? (SEARCH STOP OR TAP MIC)
        </label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <div className="autocomplete-field-wrap" style={{ flex: '1 1 220px' }}>
            <div className="stop-well" style={{ background: '#FFFFFF', borderColor: 'rgba(217,119,6,0.4)' }}>
              <div className="stop-input-row" style={{ marginTop: 0 }}>
                <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#D97706', flexShrink: 0 }} />
                <input
                  className="stop-input"
                  value={origin}
                  onFocus={() => onOriginFocus(true)}
                  onBlur={() => window.setTimeout(() => onOriginFocus(false), 160)}
                  onChange={(e) => onOriginChange(e.target.value)}
                  placeholder="e.g. Silk Board, सिल्क बोर्ड, ಸಿಲ್ಕ್ ಬೋರ್ಡ್"
                  aria-label="Current stop for recovery"
                />
                {originStopId && <span className="selected-id-pill">Selected</span>}
              </div>
            </div>

            {originFocused && !originStopId && originSuggestions.length > 0 && (
              <div className="suggestions-dropdown" role="listbox" aria-label="Recovery current stop suggestions">
                {originSuggestions.map((item) => (
                  <button
                    key={item.stop_id}
                    type="button"
                    className="suggestion-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onPickOriginSuggestion(item);
                    }}
                  >
                    <strong>
                      {item.stop_name}
                      {item.kannada_name && <em> ({item.kannada_name})</em>}
                    </strong>
                    <small>{formatStopMeta(item) || item.stop_id}</small>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onMicForRecovery}
            style={{
              borderRadius: 11,
              border: '1px solid #14171A',
              background: '#14171A',
              color: '#FFFFFF',
              padding: '0 13px',
              minHeight: 42,
              fontFamily: 'var(--font-mono)',
              fontSize: 11,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              cursor: 'pointer',
            }}
          >
            <Mic size={14} color="#E05A2B" /> Speak Stop
          </button>

          <button
            type="button"
            disabled={loading || (!origin.trim() && !originStopId) || !destination.trim()}
            onClick={() => onRunRecoverySearch()}
            className="cta-terracotta"
            style={{ padding: '0 16px', minHeight: 42, fontSize: 12.5 }}
          >
            <span>{loading ? 'Searching…' : 'Find recovery route'}</span>
            <ArrowRight size={14} />
          </button>
        </div>

        {ambiguousOrigin.length > 0 && (
          <div className="ambiguity-panel" style={{ background: '#FFFFFF' }}>
            <div className="ambiguity-group">
              <div className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, color: '#92400E' }}>
                CHOOSE EXACT CURRENT STOP FOR “{origin}”
              </div>
              <div className="candidate-list">
                {ambiguousOrigin.map((cand) => (
                  <button
                    key={cand.stop_id}
                    type="button"
                    className="candidate-card"
                    onClick={() => onPickAmbiguousOrigin(cand)}
                  >
                    <strong>{cand.stop_name}</strong>
                    <small>{formatStopMeta(cand) || cand.stop_id}</small>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="error-banner">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </div>
  );

  if (routes.length === 0) {
    if (!recoveryMode && nearbyAlternatives.length === 0) {
      return null;
    }
    return (
      <section className="tactile-card" style={{ overflow: 'hidden' }}>
        {recoveryMode && renderAmberRecoveryBanner()}
        {nearbyAlternatives.length > 0 && (
          <div style={{ padding: 20 }}>
            {renderNearbyAlternativesBox(true)}
          </div>
        )}
      </section>
    );
  }

  const leg1 = activeRoute.segments[0];
  const primaryBus = leg1?.route_short_name || leg1?.line_name || activeRoute.label;
  const activeTiming = getRouteTimingSummary(activeRoute);
  const activeFareDetails = getFareSummaryDetails(activeRoute.fare, recoveryMode);
  const transferBreakdown = getTransferFareBreakdown(activeRoute.fare);
  const routeAc = isRouteAcOrVajra(activeRoute);

  return (
    <section className="tactile-card results-section" style={{ overflow: 'hidden' }}>
      {/* Top Route Comparison Tabs + Missed-Stop Trigger */}
      <div className="journey-card-head-tabs">
        <div className="route-options route-options-row">
          {routes.map((route, idx) => {
            const isSelected = idx === selectedRoute;
            const isTransfer = route.transfer_count > 0;
            const fareSummary = getFareSummaryDetails(route.fare, recoveryMode);
            const cardTiming = getRouteTimingSummary(route);
            const routeTier = isRouteAcOrVajra(route);
            return (
              <button
                key={route.id}
                type="button"
                ref={(el) => onRegisterCardRef?.(idx, el)}
                onClick={() => onSelectRouteAndOpen(idx)}
                className={`route-card ${isSelected ? 'selected' : ''} ${isTransfer ? 'transfer' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                  <span
                    className="font-mono-code"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      color: routeTier ? '#1D4ED8' : isTransfer ? '#D97706' : '#0F766E',
                    }}
                  >
                    {isTransfer
                      ? `${route.transfer_count} ${route.transfer_count === 1 ? 'change' : 'changes'}${route.transfer_stop ? ` · ${route.transfer_stop}` : ''}`
                      : routeTier
                        ? 'Direct · AC/Vajra'
                        : 'Direct'}
                  </span>
                  <span className="font-mono-code" style={{ fontSize: 11, fontWeight: 700, color: '#111315' }}>
                    {cardTiming.arrivalTime ? `Arr ${cardTiming.arrivalTime}` : `${route.stop_count} stops`}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}>
                  <strong style={{ fontSize: 13.5, color: '#111315' }}>{route.label}</strong>
                  {(cardTiming.departureTime || cardTiming.arrivalTime) && (
                    <span className="font-mono-code" style={{ fontSize: 10.5, color: '#4A5056' }}>
                      {cardTiming.departureTime} → {cardTiming.arrivalTime} · {cardTiming.rideMinutes}m ride
                      {isTransfer ? ` · ${cardTiming.transferWaitMinutes}m wait` : ''}
                      {` · ${route.stop_count} stops`}
                    </span>
                  )}
                  <span className={route.fare?.status === 'priced' ? 'fare-pill-badge' : 'fare-pill-badge unavailable'} style={{ alignSelf: 'flex-start' }}>
                    {fareSummary.headline}
                  </span>
                  {route.fare?.status === 'partial' && fareSummary.breakdown && (
                    <span className="font-mono-code" style={{ fontSize: 10, color: '#92400E', lineHeight: 1.35 }}>
                      {fareSummary.breakdown}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => (recoveryMode ? onExitRecovery() : onEnterRecovery())}
          className={recoveryMode ? 'recovery-trigger-btn active' : 'recovery-trigger-btn'}
        >
          <AlertTriangle size={15} />
          <span>{recoveryMode ? 'Recovery Open' : 'I missed my stop'}</span>
        </button>
      </div>

      {/* Amber Recovery Panel */}
      {recoveryMode && renderAmberRecoveryBanner()}

      {/* Selected Route Summary Header & Telemetry Strip */}
      <div style={{ borderBottom: '1px solid #E6E2D8', padding: '18px 20px' }}>
        <div className="results-heading" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14 }}>
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <span
                className="font-mono-code"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  borderRadius: 999,
                  background: routeAc ? 'rgba(29,78,216,0.1)' : activeRoute.transfer_count > 0 ? 'rgba(217,119,6,0.12)' : 'rgba(15,118,110,0.1)',
                  color: routeAc ? '#1D4ED8' : activeRoute.transfer_count > 0 ? '#B45309' : '#0F766E',
                  padding: '3px 10px',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                <CheckCircle2 size={13} />
                <span>
                  {activeRoute.transfer_count === 0
                    ? 'Direct BMTC Route'
                    : `${activeRoute.transfer_count} ${activeRoute.transfer_count === 1 ? 'Transfer' : 'Transfers'} via ${activeRoute.transfer_stop}`}
                </span>
              </span>
              <span className="font-mono-code result-count" style={{ fontSize: 11, color: '#787F87' }}>
                {routes.length} {routes.length === 1 ? 'option' : 'options'} · GTFS SCHEDULE
              </span>
            </div>

            <h3 className="font-display" style={{ margin: '7px 0 0', fontSize: 20, fontWeight: 700, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <span>{origin}</span>
              <ArrowRight size={17} color="#E05A2B" />
              <span>{destination}</span>
            </h3>

            {(scheduleNote || transferBreakdown) && (
              <p style={{ margin: '4px 0 0', fontSize: 12, color: '#4A5056' }}>
                {transferBreakdown ? `${transferBreakdown} · ` : ''}
                {scheduleNote || (serviceDate ? `Service date ${serviceDate}` : 'Static BMTC GTFS schedule')}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => (isSpeaking ? onStopSpeaking() : onSpeakGuide())}
            className={isSpeaking ? 'cta-terracotta' : 'cta-terracotta'}
            style={{
              padding: '10px 15px',
              fontSize: 12,
              background: isSpeaking ? '#14171A' : '#E05A2B',
              boxShadow: isSpeaking ? '0 0 0 2px #2DD4BF' : undefined,
            }}
          >
            <Volume2 size={15} />
            <span>{isSpeaking ? strings.stopAudioBtn : strings.speakInstructionsBtn}</span>
          </button>
        </div>

        {/* Key Telemetry Strip (Strictly Real Backend Fields) */}
        <div className="telemetry-strip">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
            <Clock size={17} color="#0F766E" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="font-mono-code" style={{ fontSize: 9.5, color: '#787F87' }}>DEPART → ARRIVE & WAIT</div>
              <div className="font-mono-code" style={{ fontSize: 13, fontWeight: 700 }}>
                {activeTiming.departureTime && activeTiming.arrivalTime
                  ? `${activeTiming.departureTime} → ${activeTiming.arrivalTime}`
                  : `${activeRoute.stop_count} stops`}
              </div>
              <div style={{ fontSize: 10.5, color: '#4A5056', marginTop: 2, lineHeight: 1.4 }}>
                {activeTiming.rideMinutes}m riding
                {activeRoute.transfer_count > 0 ? ` · ${activeTiming.transferWaitMinutes}m transfer wait` : ''}
                {` · ${activeTiming.scheduledDurationMinutes}m trip`}
                {activeTiming.preBoardWaitMinutes > 0
                  ? ` (excludes ${activeTiming.preBoardWaitMinutes}m pre-board wait · ${activeTiming.totalElapsedMinutes}m from ${activeRoute.depart_after_time || 'search'})`
                  : ' (from boarding)'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
            <Bus size={17} color="#E05A2B" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="font-mono-code" style={{ fontSize: 9.5, color: '#787F87' }}>SCHEDULED TRIPS BY BUS</div>
              <div className="font-mono-code" style={{ fontSize: 11.5, fontWeight: 700, display: 'flex', flexDirection: 'column', gap: 2 }}>
                {activeRoute.segments.map((seg, idx) => (
                  <span key={`${seg.line_id}-freq-${idx}`}>
                    {getSegmentFrequencyLabel(seg) || `Bus ${seg.route_short_name || seg.line_name}: ${seg.departures_on_date ?? 1} scheduled`}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
            <IndianRupee size={17} color="#0F766E" style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <div className="font-mono-code" style={{ fontSize: 9.5, color: '#787F87' }}>
                {recoveryMode || activeRoute.fare?.is_recovery_remaining ? 'REMAINING FARE' : 'ESTIMATED ADULT FARE'}
              </div>
              <div className="font-mono-code" style={{ fontSize: 13, fontWeight: 700 }}>
                {activeFareDetails.headline}
              </div>
              {activeFareDetails.breakdown && (
                <div className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 600, color: activeRoute.fare?.status === 'partial' ? '#92400E' : '#111315', marginTop: 2 }}>
                  {activeFareDetails.breakdown}
                </div>
              )}
              {activeFareDetails.sourceNote && (
                <div style={{ fontSize: 10, color: '#787F87', marginTop: 2 }}>{activeFareDetails.sourceNote}</div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Compact Selected-Route Map Preview */}
      {showMapPreview && (
        <RouteMapPreview
          language={language}
          route={activeRoute}
          geometry={routeGeometry}
          geometryStatus={geometryStatus}
          activeJourney={activeJourney}
          journeyCompleted={journeyCompleted}
          stopIndex={stopIndex}
          isAnimating={isAnimating}
          getSimulationSnapshot={getSimulationSnapshot}
          subscribeSimulation={subscribeSimulation}
          onStartJourney={onStartJourney}
          onAdvanceStop={onAdvanceStop}
          onEnterRecovery={onEnterRecovery}
          onRunRecoveryStop={onRunRecoverySearch}
          isSpeaking={isSpeaking}
          onSpeakGuide={onSpeakGuide}
          onStopSpeaking={onStopSpeaking}
          onOpenExpanded={onOpenExpandedMap}
          expandButtonRef={expandButtonRef}
        />
      )}

      {/* Vertical Transit Spine & Interactive Walkthrough */}
      <div style={{ padding: '18px 20px' }}>
        {renderNearbyAlternativesBox(false)}
        {activeRoute.segments.map((seg, segIdx) => {
          const isTransferLeg = segIdx > 0;
          const xferInfo =
            segIdx > 0
              ? activeRoute.transfers?.[segIdx - 1] ?? (segIdx === 1 ? activeRoute.transfer_details ?? undefined : undefined)
              : undefined;
          const xferName =
            xferInfo
              ? xferInfo.from_stop_name === xferInfo.to_stop_name
                ? xferInfo.from_stop_name
                : `${xferInfo.from_stop_name} -> ${xferInfo.to_stop_name}`
              : activeRoute.transfer_stop;
          const xferNameKn =
            xferInfo
              ? xferInfo.from_stop_kn && xferInfo.from_stop_kn !== xferInfo.from_stop_name
                ? xferInfo.from_stop_kn
                : undefined
              : activeRoute.transfer_stop_kn && activeRoute.transfer_stop_kn !== activeRoute.transfer_stop
                ? activeRoute.transfer_stop_kn
                : undefined;
          const segStartGlobalIdx = activeRoute.segments
            .slice(0, segIdx)
            .reduce((acc, prevSeg, prevIdx) => {
              const nextXfer =
                activeRoute.transfers?.[prevIdx] ??
                (prevIdx === 0 ? activeRoute.transfer_details ?? undefined : undefined);
              const overlap = nextXfer?.same_stop ? 1 : 0;
              return acc + (prevSeg.stops?.length || 0) - overlap;
            }, 0);
          const legFare = activeRoute.fare?.legs[segIdx];
          const busNumber = seg.route_short_name || seg.line_name;
          const tier = getServiceTierInfo(legFare?.service_class, busNumber);
          const pillClass =
            tier.tone === 'cobalt'
              ? 'bus-badge-pill cobalt'
              : isTransferLeg
                ? 'bus-badge-pill amber'
                : 'bus-badge-pill';
          const legStops = seg.stops || [];
          const legStopsKn = seg.stops_kn || [];

          return (
            <div key={`${seg.line_id}-${segIdx}`}>
              {isTransferLeg && xferName && (
                <div style={{ margin: '14px 0', borderRadius: 12, border: '2px dashed rgba(217,119,6,0.55)', background: '#FFFBEB', padding: 13 }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                    <span style={{ width: 32, height: 32, borderRadius: 9, background: '#D97706', color: '#FFF', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                      <Footprints size={16} />
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span className="font-mono-code" style={{ fontSize: 11.5, fontWeight: 700, color: '#B45309' }}>
                          CHANGE BUS{activeRoute.segments.length > 2 ? ` ${segIdx}` : ''} AT {xferName}
                          {xferNameKn ? ` (${xferNameKn})` : ''}
                        </span>
                        {xferInfo && (
                          <span className="font-mono-code" style={{ borderRadius: 6, background: 'rgba(217,119,6,0.16)', color: '#92400E', padding: '2px 7px', fontSize: 10.5, fontWeight: 600 }}>
                            {xferInfo.same_stop
                              ? `Same stop transfer · ${
                                  xferInfo.scheduled_wait_minutes != null
                                    ? `${xferInfo.scheduled_wait_minutes}m wait`
                                    : `>= ${Math.max(1, Math.round((xferInfo.min_transfer_time || 0) / 60))}m wait`
                                }`
                              : `Walk ~${xferInfo.walk_meters || 0}m (${xferInfo.from_stop_name} -> ${xferInfo.to_stop_name})${
                                  xferInfo.scheduled_wait_minutes != null ? ` · ${xferInfo.scheduled_wait_minutes}m wait` : ''
                                }`}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: 14 }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      border: '2px solid #FFFFFF',
                      background: isTransferLeg ? '#D97706' : '#0F766E',
                      boxShadow: '0 2px 6px rgba(0,0,0,0.14)',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Navigation size={12} color="#FFFFFF" />
                  </span>
                  <span
                    style={{
                      width: 3,
                      flex: 1,
                      marginTop: 4,
                      borderRadius: 99,
                      background: isTransferLeg ? 'rgba(217,119,6,0.35)' : 'rgba(15,118,110,0.35)',
                    }}
                  />
                </div>

                <div style={{ flex: 1, paddingBottom: 18 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 700, color: '#0F766E' }}>
                      BOARD AT
                      {seg.boarding_stop?.stop_code ? ` · STOP #${seg.boarding_stop.stop_code}` : ''}
                    </span>
                    {seg.sample_departure_time && seg.sample_arrival_time && (
                      <span className="font-mono-code" style={{ fontSize: 11, color: '#4A5056', fontWeight: 600 }}>
                        {formatDisplayTime(seg.sample_departure_time)} → {formatDisplayTime(seg.sample_arrival_time)}
                        {seg.ride_minutes != null ? ` · ${seg.ride_minutes}m ride` : ''}
                      </span>
                    )}
                  </div>

                  <h4 className="font-display" style={{ margin: '3px 0 0', fontSize: 16, fontWeight: 700 }}>
                    {seg.boarding_stop?.stop_name || legStops[0]}
                  </h4>
                  {seg.boarding_stop?.kannada_name && (
                    <div style={{ fontSize: 12, color: '#4A5056' }}>{seg.boarding_stop.kannada_name}</div>
                  )}

                  {/* Leg Bus Card */}
                  <div style={{ marginTop: 10, borderRadius: 12, border: '1px solid #E6E2D8', background: '#F7F5F0', padding: 12 }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <span className={pillClass}>
                          <Bus size={14} />
                          {busNumber}
                        </span>
                        {seg.headsign && (
                          <span style={{ fontSize: 12, fontWeight: 600, color: '#4A5056' }}>
                            Towards {seg.headsign}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="font-mono-code" style={{ borderRadius: 6, background: '#14171A', color: tier.tone === 'cobalt' ? '#93C5FD' : '#2DD4BF', padding: '3px 8px', fontSize: 10, fontWeight: 700 }}>
                          {tier.label}
                        </span>
                        {legFare && (
                          <span className={legFare.status === 'priced' ? 'fare-pill-badge' : 'fare-pill-badge unavailable'}>
                            {activeRoute.fare?.ticket_model === 'single_transfer_ticket'
                              ? 'Covered by transfer'
                              : legFare.status === 'priced' && legFare.amount_display
                                ? legFare.amount_display
                                : 'Fare N/A'}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Intermediate Stops List */}
                    {legStops.length > 0 && (
                      <div style={{ marginTop: 10, borderTop: '1px solid #E6E2D8', paddingTop: 9 }}>
                        <button
                          type="button"
                          onClick={() => setExpandedStops(!expandedStops)}
                          className="font-mono-code"
                          style={{
                            width: '100%',
                            border: 0,
                            background: 'transparent',
                            padding: 0,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            fontSize: 11,
                            fontWeight: 600,
                            color: '#4A5056',
                            cursor: 'pointer',
                          }}
                        >
                          <span>{seg.stop_count ?? Math.max(0, legStops.length - 1)} stops along this leg</span>
                          {expandedStops ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>

                        {expandedStops && (
                          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {legStops.map((stop, idx) => {
                              const globalIdx = segStartGlobalIdx + idx;
                              const isCurrentPos =
                                (activeJourney || journeyCompleted || isAnimating) &&
                                globalIdx === stopIndex;
                              const knStop = legStopsKn[idx];
                              const canQuickRecover = idx > 0 && idx < legStops.length - 1;
                              return (
                                <div
                                  key={`${stop}-${idx}`}
                                  style={{
                                    borderRadius: 9,
                                    border: isCurrentPos ? '1.5px solid #D97706' : '1px solid #E6E2D8',
                                    background: isCurrentPos ? '#FFFBEB' : '#FFFFFF',
                                    padding: '7px 10px',
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    fontSize: 12,
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: isCurrentPos ? '#D97706' : '#0F766E' }} />
                                    <div>
                                      <strong style={{ color: isCurrentPos ? '#92400E' : '#111315' }}>{stop}</strong>
                                      {isCurrentPos && (
                                        <span className="font-mono-code" style={{ marginLeft: 7, fontSize: 9.5, fontWeight: 700, color: '#D97706' }}>
                                          SIMULATED POSITION
                                        </span>
                                      )}
                                      {knStop && knStop !== stop && (
                                        <div style={{ fontSize: 10.5, color: '#787F87' }}>{knStop}</div>
                                      )}
                                    </div>
                                  </div>

                                  {canQuickRecover && (
                                    <button
                                      type="button"
                                      onClick={() => onRunRecoverySearch(stop)}
                                      className="font-mono-code"
                                      style={{
                                        borderRadius: 6,
                                        border: '1px solid rgba(217,119,6,0.35)',
                                        background: '#FFFBEB',
                                        color: '#B45309',
                                        padding: '3px 8px',
                                        fontSize: 10,
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                      }}
                                    >
                                      Passed? Recover
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Alighting Stop Node */}
              <div style={{ display: 'flex', gap: 14, marginBottom: segIdx < activeRoute.segments.length - 1 ? 8 : 0 }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <span
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: '50%',
                      border: '2px solid #FFFFFF',
                      background: segIdx === activeRoute.segments.length - 1 ? '#E05A2B' : '#D97706',
                      boxShadow: '0 2px 6px rgba(0,0,0,0.14)',
                      display: 'grid',
                      placeItems: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <MapPin size={13} color="#FFFFFF" />
                  </span>
                </div>
                <div style={{ flex: 1 }}>
                  <span className="font-mono-code" style={{ fontSize: 10.5, fontWeight: 700, color: '#E05A2B' }}>
                    ALIGHT AT
                    {seg.alighting_stop?.stop_code ? ` · STOP #${seg.alighting_stop.stop_code}` : ''}
                  </span>
                  <h4 className="font-display" style={{ margin: '3px 0 0', fontSize: 16, fontWeight: 700 }}>
                    {seg.alighting_stop?.stop_name || legStops[legStops.length - 1]}
                  </h4>
                  {seg.alighting_stop?.kannada_name && (
                    <div style={{ fontSize: 12, color: '#4A5056' }}>{seg.alighting_stop.kannada_name}</div>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {/* Demo Stop Walkthrough Controls (Preserved Existing Feature) */}
        <div style={{ marginTop: 18, borderTop: '1px solid #E6E2D8', paddingTop: 16 }}>
          {!activeJourney ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {journeyCompleted && (
                <div
                  style={{
                    borderRadius: 12,
                    border: '1px solid rgba(15,118,110,0.35)',
                    background: '#F0FDFA',
                    padding: '10px 13px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    fontSize: 12.5,
                    color: '#0F766E',
                    fontWeight: 700,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={15} />
                    <span>
                      Arrived at {activeRoute.stops[activeRoute.stops.length - 1]} · Journey simulation complete
                    </span>
                  </span>
                  <span className="font-mono-code" style={{ fontSize: 11 }}>
                    Stop {activeRoute.stops.length} of {activeRoute.stops.length}
                  </span>
                </div>
              )}
              <button
                type="button"
                className="cta-terracotta start-button"
                onClick={onStartJourney}
                style={{ width: '100%', padding: '12px 16px', fontSize: 13.5 }}
              >
                <Play size={15} fill="currentColor" />
                <span>Start demo journey</span>
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, borderRadius: 12, border: '1px solid #E6E2D8', background: '#FAF8F4', padding: 13 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 6, fontSize: 11.5, color: '#4A5056' }}>
                <span>Journey simulation · Simulated stop walkthrough (not live GPS)</span>
                <strong className="font-mono-code" style={{ color: '#111315' }}>
                  Stop {stopIndex + 1} of {activeRoute.stops.length}
                </strong>
              </div>
              <div style={{ fontSize: 12, color: '#4A5056' }}>
                Current stop: <strong style={{ color: '#111315' }}>{activeRoute.stops[stopIndex]}</strong>
                {stopIndex + 1 < activeRoute.stops.length && (
                  <>
                    {' · '}Next stop: <strong style={{ color: '#111315' }}>{activeRoute.stops[stopIndex + 1]}</strong>
                  </>
                )}
              </div>
              <div style={{ height: 6, borderRadius: 99, background: '#E6E2D8', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    borderRadius: 99,
                    background: '#D97706',
                    width: `${(stopIndex / Math.max(1, activeRoute.stops.length - 1)) * 100}%`,
                    transition: 'width 0.25s ease',
                  }}
                />
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="cta-terracotta start-button"
                  onClick={onAdvanceStop}
                  aria-busy={isAnimating}
                  style={{ flex: '1 1 180px', padding: '10px 14px', fontSize: 12.5 }}
                >
                  <span>Simulate next stop</span>
                  <ArrowRight size={14} />
                </button>
                <button
                  type="button"
                  className="missed-button"
                  onClick={onEnterRecovery}
                  style={{
                    flex: '1 1 150px',
                    borderRadius: 11,
                    border: '1px solid rgba(217,119,6,0.45)',
                    background: '#FFFBEB',
                    color: '#92400E',
                    padding: '10px 14px',
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  I missed my stop
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Spoken Route Summary Preview Box */}
        {spokenScript && (
          <div style={{ marginTop: 14, borderRadius: 12, border: '1px solid #E6E2D8', background: '#FAF8F4', padding: 13 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span className="font-mono-code" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10, fontWeight: 700, color: '#4A5056' }}>
                <Sparkles size={13} color="#E05A2B" />
                VOICE GUIDANCE SUMMARY ({language.toUpperCase()})
              </span>
              <button
                type="button"
                onClick={() => (isSpeaking ? onStopSpeaking() : onSpeakGuide())}
                className="font-mono-code"
                style={{ border: 0, background: 'transparent', color: '#E05A2B', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
              >
                {isSpeaking ? 'Stop Audio' : 'Read Aloud →'}
              </button>
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 12.5, lineHeight: 1.5, color: '#111315', fontWeight: 500 }}>
              “{spokenScript}”
            </p>
          </div>
        )}

        {notice && (
          <p className="data-notice" style={{ margin: '12px 0 0', display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 11, color: '#787F87', lineHeight: 1.45 }}>
            <ShieldCheck size={14} color="#0F766E" style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{notice}</span>
          </p>
        )}
      </div>
    </section>
  );
};
