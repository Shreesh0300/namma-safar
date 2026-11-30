import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  AlertTriangle,
  ArrowRight,
  Bus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Footprints,
  MapPin,
  Maximize2,
  Navigation,
  Play,
  Route as RouteIcon,
  Volume2,
  X,
} from 'lucide-react';
import {
  Language,
  RouteGeometryResponse,
  RouteOption,
  SimulationSnapshot,
} from '../types/transit';
import {
  buildRouteTimeline,
  getMarkerStateAtSnapshot,
  getTransferForGap,
  RouteTimeline,
} from '../utils/journeySimulation';

export type GeometryLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export type SharedMapSimulationProps = {
  language: Language;
  route: RouteOption;
  geometry: RouteGeometryResponse | null;
  geometryStatus: GeometryLoadStatus;
  activeJourney: boolean;
  journeyCompleted: boolean;
  stopIndex: number;
  isAnimating: boolean;
  getSimulationSnapshot: () => SimulationSnapshot;
  subscribeSimulation: (listener: (snap: SimulationSnapshot) => void) => () => void;
  onStartJourney: () => void;
  onAdvanceStop: () => void;
  onEnterRecovery: () => void;
  onRunRecoveryStop?: (stopName: string) => void;
  isSpeaking?: boolean;
  onSpeakGuide?: () => void;
  onStopSpeaking?: () => void;
};

type MapLocalization = {
  simHint: string;
  expandLabel: string;
  fullRouteLabel: string;
  followBusLabel: string;
  currentLabel: string;
  nextLabel: string;
  arrivedLabel: string;
};

function getMapLocalization(language: Language): MapLocalization {
  if (language === 'hi-IN') {
    return {
      simHint: 'यात्रा सिमुलेशन (लाइव GPS नहीं)',
      expandLabel: 'Expand map',
      fullRouteLabel: 'Full route',
      followBusLabel: 'Follow bus',
      currentLabel: 'वर्तमान स्टॉप / Current stop',
      nextLabel: 'अगला स्टॉप / Next stop',
      arrivedLabel: 'आप गंतव्य पर पहुँच गए हैं',
    };
  }
  if (language === 'kn-IN') {
    return {
      simHint: 'ಪ್ರಯಾಣ ಸಿಮ್ಯುಲೇಶನ್ (ಲೈವ್ GPS ಅಲ್ಲ)',
      expandLabel: 'Expand map',
      fullRouteLabel: 'Full route',
      followBusLabel: 'Follow bus',
      currentLabel: 'ಪ್ರಸ್ತುತ ನಿಲ್ದಾಣ / Current stop',
      nextLabel: 'ಮುಂದಿನ ನಿಲ್ದಾಣ / Next stop',
      arrivedLabel: 'ನೀವು ಗಮ್ಯಸ್ಥಾನವನ್ನು ತಲುಪಿದ್ದೀರಿ',
    };
  }
  return {
    simHint: 'Simulated stop walkthrough (not live GPS)',
    expandLabel: 'Expand map',
    fullRouteLabel: 'Full route',
    followBusLabel: 'Follow bus',
    currentLabel: 'Current stop',
    nextLabel: 'Next stop',
    arrivedLabel: 'Arrived at destination',
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeEndpointIcon(kind: 'origin' | 'destination' | 'transfer', label?: string): L.DivIcon {
  const color = kind === 'origin' ? '#0F766E' : kind === 'destination' ? '#E05A2B' : '#D97706';
  const shortTag = label || (kind === 'origin' ? 'BOARD' : kind === 'destination' ? 'DEST' : 'XFER');
  return L.divIcon({
    className: 'ns-map-div-icon',
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    html: `<div class="ns-endpoint-pin" style="--pin-color:${color}" title="${escapeHtml(shortTag)}"><span></span></div>`,
  });
}

function makeVehicleIcon(mode: 'bus' | 'walk', busNumber: string): L.DivIcon {
  if (mode === 'walk') {
    return L.divIcon({
      className: 'ns-map-div-icon ns-bus-marker-wrap',
      iconSize: [78, 30],
      iconAnchor: [39, 15],
      html: `<div class="ns-vehicle-badge walk">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="13" cy="4" r="2"/><path d="M10 10l3-2 3 3"/><path d="M10 21l2-7 3 2 1 5"/><path d="M7 16l3-3"/>
        </svg>
        <span>WALK</span>
      </div>`,
    });
  }
  const safeBus = escapeHtml((busNumber || 'BUS').slice(0, 14));
  return L.divIcon({
    className: 'ns-map-div-icon ns-bus-marker-wrap',
    iconSize: [96, 32],
    iconAnchor: [48, 16],
    html: `<div class="ns-vehicle-badge bus">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>
      </svg>
      <span>${safeBus}</span>
    </div>`,
  });
}

function getLegColor(legIdx: number, isAcOrVajra: boolean): string {
  if (isAcOrVajra) return '#1D4ED8';
  if (legIdx === 0) return '#0F766E';
  if (legIdx === 1) return '#D97706';
  return '#7C3AED';
}

type LeafletCanvasProps = {
  timeline: RouteTimeline;
  interactive: boolean;
  viewMode: 'full' | 'follow';
  stopIndex: number;
  activeJourney: boolean;
  getSimulationSnapshot: () => SimulationSnapshot;
  subscribeSimulation: (listener: (snap: SimulationSnapshot) => void) => () => void;
  mapRole: 'preview' | 'expanded';
  heightPx: number;
  onTileIssueChange?: (count: number) => void;
};

const LeafletRouteCanvas: React.FC<LeafletCanvasProps> = ({
  timeline,
  interactive,
  viewMode,
  stopIndex,
  activeJourney,
  getSimulationSnapshot,
  subscribeSimulation,
  mapRole,
  heightPx,
  onTileIssueChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const routeGroupRef = useRef<L.LayerGroup | null>(null);
  const stopsGroupRef = useRef<L.LayerGroup | null>(null);
  const busGroupRef = useRef<L.LayerGroup | null>(null);
  const busMarkerRef = useRef<L.Marker | null>(null);
  const lastVehicleVisualRef = useRef<string>('');
  const timelineRef = useRef<RouteTimeline>(timeline);
  const viewModeRef = useRef<'full' | 'follow'>(viewMode);
  const tileErrCountRef = useRef<number>(0);

  timelineRef.current = timeline;
  viewModeRef.current = viewMode;

  function syncTelemetryDataset(
    snap: SimulationSnapshot,
    pos: { lat: number | null; lon: number | null; mode: 'bus' | 'walk'; effectiveStopIndex: number },
  ) {
    const el = containerRef.current;
    if (!el) return;
    el.dataset.mapRole = mapRole;
    el.dataset.stopIndex = String(pos.effectiveStopIndex);
    el.dataset.isAnimating = snap.isAnimating ? 'true' : 'false';
    el.dataset.animProgress = snap.progress.toFixed(3);
    el.dataset.markerMode = pos.mode;
    el.dataset.geometrySource = timelineRef.current.legs[0]?.geometrySource || 'stop_fallback';
    el.dataset.approximate = timelineRef.current.hasApproximateLeg ? 'true' : 'false';
    if (pos.lat != null && pos.lon != null) {
      el.dataset.busLat = pos.lat.toFixed(6);
      el.dataset.busLon = pos.lon.toFixed(6);
    }
  }

  function applyBusPosition(
    snap: SimulationSnapshot,
    shouldPanFollow: boolean,
    isContinuousTick = false,
  ) {
    const tl = timelineRef.current;
    const busGroup = busGroupRef.current;
    const map = mapRef.current;
    if (!busGroup || !map) return;

    const pos = getMarkerStateAtSnapshot(tl, snap);
    syncTelemetryDataset(snap, pos);

    if (pos.lat == null || pos.lon == null) {
      busGroup.clearLayers();
      busMarkerRef.current = null;
      lastVehicleVisualRef.current = '';
      return;
    }

    const visualKey = `${pos.mode}:${pos.busNumber}`;
    if (!busMarkerRef.current || !busGroup.hasLayer(busMarkerRef.current)) {
      busGroup.clearLayers();
      const marker = L.marker([pos.lat, pos.lon], {
        icon: makeVehicleIcon(pos.mode, pos.busNumber),
        zIndexOffset: 900,
        interactive: false,
      });
      marker.addTo(busGroup);
      busMarkerRef.current = marker;
      lastVehicleVisualRef.current = visualKey;
    } else {
      busMarkerRef.current.setLatLng([pos.lat, pos.lon]);
      if (lastVehicleVisualRef.current !== visualKey) {
        busMarkerRef.current.setIcon(makeVehicleIcon(pos.mode, pos.busNumber));
        lastVehicleVisualRef.current = visualKey;
      }
    }

    if (shouldPanFollow && viewModeRef.current === 'follow') {
      if (isContinuousTick) {
        map.panTo([pos.lat, pos.lon], { animate: false });
        return;
      }
      const focusCoords: Array<[number, number]> = [[pos.lat, pos.lon]];
      for (let offset = 1; offset <= 2; offset += 1) {
        const s = tl.stops[Math.min(tl.stops.length - 1, pos.effectiveStopIndex + offset)];
        if (s?.lat != null && s?.lon != null) {
          focusCoords.push([s.lat, s.lon]);
        }
      }
      if (focusCoords.length > 1) {
        const fb = L.latLngBounds(focusCoords);
        map.fitBounds(fb, {
          padding: [48, 48],
          maxZoom: 16,
          animate: false,
        });
      } else {
        map.setView([pos.lat, pos.lon], 15, { animate: false });
      }
    }
  }

  // Initialize Leaflet map instance once per canvas mount.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    tileErrCountRef.current = 0;
    onTileIssueChange?.(0);

    const map = L.map(el, {
      center: [12.9716, 77.5946],
      zoom: 12,
      zoomControl: interactive,
      attributionControl: true,
      zoomAnimation: false,
      fadeAnimation: false,
      markerZoomAnimation: false,
      dragging: interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive,
      boxZoom: interactive,
      keyboard: interactive,
      touchZoom: interactive,
    });

    const tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    });
    tileLayer.on('tileerror', () => {
      tileErrCountRef.current += 1;
      onTileIssueChange?.(tileErrCountRef.current);
      if (containerRef.current) {
        containerRef.current.dataset.tileErrors = String(tileErrCountRef.current);
      }
    });
    tileLayer.addTo(map);

    const routeGroup = L.layerGroup().addTo(map);
    const stopsGroup = L.layerGroup().addTo(map);
    const busGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    routeGroupRef.current = routeGroup;
    stopsGroupRef.current = stopsGroup;
    busGroupRef.current = busGroup;

    // Force Leaflet size invalidation once laid out (important inside modal transitions).
    const rafId = window.requestAnimationFrame(() => {
      map.invalidateSize();
    });

    // Re-sync Leaflet viewport safely when orientation rotates or height changes after mount.
    let lastSize = {
      w: Math.round(el.getBoundingClientRect().width),
      h: Math.round(el.getBoundingClientRect().height),
    };
    let resizeRaf: number | null = null;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (!rect || rect.width <= 0 || rect.height <= 0) return;
            const nextW = Math.round(rect.width);
            const nextH = Math.round(rect.height);
            if (nextW === lastSize.w && nextH === lastSize.h) return;
            lastSize = { w: nextW, h: nextH };
            if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
            resizeRaf = window.requestAnimationFrame(() => {
              const currentMap = mapRef.current;
              const tl = timelineRef.current;
              if (!currentMap) return;
              currentMap.invalidateSize({ animate: false });
              if (viewModeRef.current === 'full' && tl.bounds) {
                currentMap.fitBounds(tl.bounds, {
                  padding: interactive ? [30, 30] : [20, 20],
                  maxZoom: 16,
                  animate: false,
                });
              } else {
                applyBusPosition(getSimulationSnapshot(), true);
              }
            });
          })
        : null;
    if (ro) ro.observe(el);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (resizeRaf !== null) window.cancelAnimationFrame(resizeRaf);
      ro?.disconnect();
      busMarkerRef.current = null;
      lastVehicleVisualRef.current = '';
      routeGroup.clearLayers();
      stopsGroup.clearLayers();
      busGroup.clearLayers();
      try {
        map.stop();
      } catch {
        // Ignore if already stopped during unmount.
      }
      map.remove();
      mapRef.current = null;
      routeGroupRef.current = null;
      stopsGroupRef.current = null;
      busGroupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interactive]);

  // Draw route polylines, walking connectors, and stop markers/labels cleanly when timeline, viewMode, or stopIndex changes.
  useEffect(() => {
    const map = mapRef.current;
    const routeGroup = routeGroupRef.current;
    const stopsGroup = stopsGroupRef.current;
    if (!map || !routeGroup || !stopsGroup) return;

    routeGroup.clearLayers();
    stopsGroup.clearLayers();

    // 1. Draw bus leg polylines (approximate legs use dashed stroke to stay visually honest).
    timeline.legs.forEach((leg) => {
      if (leg.coordinates.length < 2) return;
      const color = getLegColor(leg.legIndex, leg.isAcOrVajra);
      L.polyline(leg.coordinates, {
        color: '#FFFFFF',
        weight: 8,
        opacity: 0.72,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(routeGroup);

      L.polyline(leg.coordinates, {
        color,
        weight: 5,
        opacity: 0.94,
        dashArray: leg.isApproximate ? '7 8' : undefined,
        lineCap: 'round',
        lineJoin: 'round',
      }).addTo(routeGroup);
    });

    // 2. Draw walking connectors distinctly (never looks like a bus road segment).
    timeline.walkingConnectors.forEach((wc) => {
      if (wc.coordinates.length < 2) return;
      L.polyline(wc.coordinates, {
        color: '#B45309',
        weight: 4,
        opacity: 0.92,
        dashArray: '3 7',
        lineCap: 'round',
      }).addTo(routeGroup);

      const midLat = (wc.coordinates[0][0] + wc.coordinates[1][0]) * 0.5;
      const midLon = (wc.coordinates[0][1] + wc.coordinates[1][1]) * 0.5;
      L.circleMarker([midLat, midLon], {
        radius: 4,
        color: '#92400E',
        weight: 2,
        fillColor: '#FEF3C7',
        fillOpacity: 1,
      })
        .bindTooltip(`Walk ~${wc.walkMeters}m (${wc.fromName} → ${wc.toName})`, {
          direction: 'top',
          permanent: interactive && viewMode === 'full',
          className: 'ns-map-tooltip walk',
        })
        .addTo(stopsGroup);
    });

    // 3. Draw stop markers cleanly without overcrowding 50-96 stop labels in Full route.
    const total = timeline.stops.length;
    const currIdx = Math.max(0, Math.min(total - 1, stopIndex));

    timeline.stops.forEach((st, idx) => {
      if (st.lat == null || st.lon == null) return;
      const isEndpointOrTransfer =
        st.isOrigin || st.isDestination || st.isTransferAlight || st.isTransferBoard;
      const isCurr = idx === currIdx;
      const isNext = idx === currIdx + 1 || idx === currIdx + 2;

      if (isEndpointOrTransfer) {
        const pinKind = st.isOrigin
          ? 'origin'
          : st.isDestination
            ? 'destination'
            : 'transfer';
        const marker = L.marker([st.lat, st.lon], {
          icon: makeEndpointIcon(pinKind, st.stopName),
          zIndexOffset: st.isDestination ? 700 : 650,
        });
        const labelPrefix = st.isOrigin
          ? `Board Bus ${st.busNumber}`
          : st.isDestination
            ? 'Destination'
            : st.transferNote || 'Transfer';
        const tooltipHtml = `<strong>${escapeHtml(labelPrefix)}</strong><br/>${escapeHtml(st.stopName)}`;
        const showPermanentLabel =
          viewMode === 'full'
            ? true
            : isCurr || isNext || st.isTransferAlight || st.isTransferBoard;
        if (showPermanentLabel) {
          marker.bindTooltip(tooltipHtml, {
            direction: st.isDestination ? 'bottom' : 'top',
            offset: st.isDestination ? [0, 8] : [0, -8],
            permanent: interactive || st.isOrigin || st.isDestination || st.isTransferAlight,
            className: `ns-map-tooltip ${pinKind}`,
          });
        }
        marker.addTo(stopsGroup);
      } else {
        const dotColor = isCurr
          ? '#D97706'
          : isNext && viewMode === 'follow'
            ? '#0F766E'
            : '#4A5056';
        const dot = L.circleMarker([st.lat, st.lon], {
          radius: isCurr ? 6 : viewMode === 'follow' && isNext ? 5 : 3.5,
          color: '#FFFFFF',
          weight: isCurr ? 2 : 1.5,
          fillColor: dotColor,
          fillOpacity: isCurr || viewMode === 'follow' ? 0.98 : 0.72,
        });
        if (interactive && viewMode === 'follow' && (isCurr || isNext)) {
          dot.bindTooltip(
            `#${idx + 1} ${escapeHtml(st.stopName)}${isCurr ? ' (Current)' : ''}`,
            {
              direction: 'top',
              permanent: true,
              className: isCurr ? 'ns-map-tooltip current' : 'ns-map-tooltip',
            },
          );
        } else if (interactive) {
          dot.bindTooltip(`#${idx + 1} ${escapeHtml(st.stopName)}`, { direction: 'top' });
        }
        dot.addTo(stopsGroup);
      }
    });

    // 4. Sync bus marker & camera framing.
    const snap = getSimulationSnapshot();
    if (viewMode === 'full' && timeline.bounds) {
      map.invalidateSize();
      map.fitBounds(timeline.bounds, {
        padding: interactive ? [38, 38] : [20, 20],
        maxZoom: 16,
        animate: false,
      });
      applyBusPosition(snap, false);
    } else {
      map.invalidateSize();
      applyBusPosition(snap, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline, viewMode, stopIndex, activeJourney, interactive]);

  // Subscribe to shared rAF animation ticks cleanly without React re-renders.
  useEffect(() => {
    const unsubscribe = subscribeSimulation((snap) => {
      applyBusPosition(snap, viewModeRef.current === 'follow', true);
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribeSimulation]);

  return (
    <div
      ref={containerRef}
      className="ns-leaflet-canvas"
      style={{ height: heightPx }}
      aria-label={interactive ? 'Interactive BMTC route map' : 'Compact route map preview'}
    />
  );
};

interface RouteMapPreviewProps extends SharedMapSimulationProps {
  onOpenExpanded: () => void;
  expandButtonRef: React.RefObject<HTMLButtonElement>;
  compact?: boolean;
}

export const RouteMapPreview: React.FC<RouteMapPreviewProps> = ({
  language,
  route,
  geometry,
  geometryStatus,
  activeJourney,
  journeyCompleted,
  stopIndex,
  isAnimating,
  getSimulationSnapshot,
  subscribeSimulation,
  onOpenExpanded,
  expandButtonRef,
  compact = false,
}) => {
  const [tileErrors, setTileErrors] = useState(0);
  const loc = useMemo(() => getMapLocalization(language), [language]);
  const timeline = useMemo(() => buildRouteTimeline(route, geometry), [route, geometry]);
  const isApprox =
    geometryStatus === 'error' ||
    timeline.hasApproximateLeg ||
    (!geometry && geometryStatus !== 'loading');
  const displayStop = timeline.stops[Math.max(0, Math.min(timeline.stops.length - 1, stopIndex))];

  return (
    <div className="ns-map-preview-card" data-testid="route-map-preview">
      <div className="ns-map-preview-header">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className="font-mono-code ns-sim-badge">
            <Compass size={12} />
            <span>Journey simulation</span>
          </span>

          {geometryStatus === 'loading' ? (
            <span className="font-mono-code ns-geo-chip loading">Loading road path…</span>
          ) : isApprox ? (
            <span className="font-mono-code ns-geo-chip approx" title="Showing stop-to-stop straight segments">
              <AlertTriangle size={11} />
              <span>Approximate stop-to-stop line</span>
            </span>
          ) : (
            <span className="font-mono-code ns-geo-chip exact">
              <RouteIcon size={11} />
              <span>Real BMTC road path</span>
            </span>
          )}

          {tileErrors > 0 && (
            <span className="font-mono-code ns-geo-chip approx">Basemap tiles unavailable</span>
          )}
        </div>

        <button
          ref={expandButtonRef}
          type="button"
          onClick={onOpenExpanded}
          className="ns-expand-map-btn"
        >
          <Maximize2 size={13} />
          <span>{loc.expandLabel}</span>
        </button>
      </div>

      {/* Clickable/keyboard-accessible map preview area (separate from Expand map button) */}
      <div
        role="button"
        tabIndex={0}
        onClick={onOpenExpanded}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenExpanded();
          }
        }}
        className="ns-map-preview-trigger"
        aria-label={`Expand map for ${route.label}`}
      >
        <LeafletRouteCanvas
          timeline={timeline}
          interactive={false}
          viewMode="full"
          stopIndex={stopIndex}
          activeJourney={activeJourney}
          getSimulationSnapshot={getSimulationSnapshot}
          subscribeSimulation={subscribeSimulation}
          mapRole="preview"
          heightPx={compact ? 182 : 214}
          onTileIssueChange={setTileErrors}
        />

        <div className="ns-map-preview-overlay-pill font-mono-code">
          <span>
            {activeJourney || isAnimating
              ? `Stop ${stopIndex + 1} of ${timeline.stops.length} · ${displayStop?.stopName || ''}`
              : journeyCompleted
                ? `Arrived · ${displayStop?.stopName || ''}`
                : `${timeline.stops.length} stops · Click to expand`}
          </span>
        </div>
      </div>

      <div className="ns-map-legend font-mono-code">
        <span>
          <i style={{ background: '#0F766E' }} /> Boarding / Leg 1
        </span>
        {route.transfer_count > 0 && (
          <span>
            <i style={{ background: '#D97706' }} /> Transfer / Leg 2
          </span>
        )}
        {timeline.walkingConnectors.length > 0 && (
          <span>
            <i className="walk" /> Walk link
          </span>
        )}
        <span>
          <i style={{ background: '#E05A2B' }} /> Destination
        </span>
      </div>
    </div>
  );
};

interface ExpandedRouteMapModalProps extends SharedMapSimulationProps {
  isOpen: boolean;
  onClose: () => void;
  returnFocusRef: React.RefObject<HTMLButtonElement>;
  /** Preserves desktop side-by-side layout when false (default). */
  isMobile?: boolean;
}

export const ExpandedRouteMapModal: React.FC<ExpandedRouteMapModalProps> = ({
  isOpen,
  onClose,
  returnFocusRef,
  isMobile = false,
  language,
  route,
  geometry,
  geometryStatus,
  activeJourney,
  journeyCompleted,
  stopIndex,
  isAnimating,
  getSimulationSnapshot,
  subscribeSimulation,
  onStartJourney,
  onAdvanceStop,
  onEnterRecovery,
  onRunRecoveryStop,
  isSpeaking = false,
  onSpeakGuide,
  onStopSpeaking,
}) => {
  const [viewMode, setViewMode] = useState<'full' | 'follow'>('full');
  const [mobileStopsOpen, setMobileStopsOpen] = useState(false);
  const [mobileViewportH, setMobileViewportH] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerHeight : 800,
  );
  const [tileErrors, setTileErrors] = useState(0);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeStopItemRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);

  const loc = useMemo(() => getMapLocalization(language), [language]);
  const timeline = useMemo(() => buildRouteTimeline(route, geometry), [route, geometry]);

  // Collapse the mobile ordered stop list whenever the modal opens fresh on a route.
  useEffect(() => {
    if (!isOpen) {
      setMobileStopsOpen(false);
    }
  }, [isOpen]);

  // Keep mobile map height comfortable across portrait and rotated landscape viewports.
  useEffect(() => {
    if (!isOpen || !isMobile || typeof window === 'undefined') return undefined;
    const syncHeight = () => {
      const nextH = window.visualViewport?.height || window.innerHeight;
      setMobileViewportH(Math.round(nextH));
    };
    syncHeight();
    window.addEventListener('resize', syncHeight);
    window.visualViewport?.addEventListener('resize', syncHeight);
    return () => {
      window.removeEventListener('resize', syncHeight);
      window.visualViewport?.removeEventListener('resize', syncHeight);
    };
  }, [isOpen, isMobile]);

  // Focus dialog controls when opening; return focus to Expand map button / card when closing.
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      const raf = window.requestAnimationFrame(() => {
        closeBtnRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(raf);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      const raf = window.requestAnimationFrame(() => {
        const el = returnFocusRef.current;
        if (el && el.isConnected && el.getClientRects().length > 0) {
          el.focus();
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }
    return undefined;
  }, [isOpen, returnFocusRef]);

  // Escape key closes expanded dialog reliably.
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Keep current stop visible inside scrollable stop list without jitter.
  useEffect(() => {
    if (!isOpen || (isMobile && !mobileStopsOpen) || !activeStopItemRef.current) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    activeStopItemRef.current.scrollIntoView({
      block: 'nearest',
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, [isOpen, isMobile, mobileStopsOpen, stopIndex]);

  if (!isOpen) return null;

  const totalStops = timeline.stops.length;
  const boundedIdx = Math.max(0, Math.min(totalStops - 1, stopIndex));
  const currentStop = timeline.stops[boundedIdx];
  const nextStop = boundedIdx + 1 < totalStops ? timeline.stops[boundedIdx + 1] : null;
  const upcomingTrans = boundedIdx < timeline.transitions.length ? timeline.transitions[boundedIdx] : null;
  const isApprox =
    geometryStatus === 'error' ||
    timeline.hasApproximateLeg ||
    (!geometry && geometryStatus !== 'loading');
  const mapHeightPx = isMobile
    ? Math.max(205, Math.min(300, Math.round(mobileViewportH * 0.35)))
    : 440;
  const showStopsDrawer = !isMobile || mobileStopsOpen;

  return (
    <div
      className={isMobile ? 'ns-map-modal-backdrop mobile' : 'ns-map-modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="expanded-journey-map-title"
      data-testid="expanded-map-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={isMobile ? 'ns-map-modal-card mobile' : 'ns-map-modal-card'}>
        {/* Dialog Top Bar */}
        <div className="ns-map-modal-header">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <span className="font-mono-code ns-sim-badge">
                <Compass size={12} />
                <span>Journey simulation</span>
              </span>
              {isApprox ? (
                <span className="font-mono-code ns-geo-chip approx">
                  <AlertTriangle size={11} />
                  <span>Approximate stop-to-stop line</span>
                </span>
              ) : geometryStatus === 'loading' ? (
                <span className="font-mono-code ns-geo-chip loading">Loading real road path…</span>
              ) : (
                <span className="font-mono-code ns-geo-chip exact">
                  <RouteIcon size={11} />
                  <span>Real BMTC road geometry</span>
                </span>
              )}
              {tileErrors > 0 && (
                <span className="font-mono-code ns-geo-chip approx">
                  Map tiles unavailable · Route overlay active
                </span>
              )}
            </div>
            <h3
              id="expanded-journey-map-title"
              className="font-display ns-map-modal-title"
              style={{ margin: 0, fontSize: isMobile ? 15.5 : 18, fontWeight: 700, color: '#111315' }}
            >
              {route.label} · {timeline.stops[0]?.stopName} → {timeline.stops[totalStops - 1]?.stopName}
            </h3>
          </div>

          <div className="ns-map-modal-actions" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <div className="lang-pill-switch" role="group" aria-label="Map camera mode">
              <button
                type="button"
                onClick={() => setViewMode('full')}
                className={viewMode === 'full' ? 'lang-pill-btn active' : 'lang-pill-btn'}
                aria-pressed={viewMode === 'full'}
              >
                {loc.fullRouteLabel}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('follow')}
                className={viewMode === 'follow' ? 'lang-pill-btn active' : 'lang-pill-btn'}
                aria-pressed={viewMode === 'follow'}
              >
                {loc.followBusLabel}
              </button>
            </div>

            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close expanded map"
              className="ns-close-map-btn"
            >
              <X size={18} />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Main Dialog Content Grid: Interactive Map + Simulation HUD / Stop List */}
        <div className={isMobile ? 'ns-map-modal-body mobile' : 'ns-map-modal-body'}>
          <div className="ns-map-stage-col">
            <LeafletRouteCanvas
              timeline={timeline}
              interactive
              viewMode={viewMode}
              stopIndex={stopIndex}
              activeJourney={activeJourney}
              getSimulationSnapshot={getSimulationSnapshot}
              subscribeSimulation={subscribeSimulation}
              mapRole="expanded"
              heightPx={mapHeightPx}
              onTileIssueChange={setTileErrors}
            />

            {/* Readable HUD + Simulation Controls */}
            <div className="ns-sim-hud">
              <div className="ns-sim-hud-top">
                <div style={{ minWidth: 0 }}>
                  <div className="font-mono-code" style={{ fontSize: 11, fontWeight: 700, color: '#0F766E' }}>
                    Stop {boundedIdx + 1} of {totalStops}
                    {currentStop?.busNumber ? ` · Bus ${currentStop.busNumber}` : ''}
                    {isAnimating && upcomingTrans?.kind === 'walk' ? ' · Walking transfer' : ''}
                  </div>
                  <div style={{ fontSize: 13.5, marginTop: 3, color: '#111315', overflowWrap: 'anywhere' }}>
                    <span style={{ color: '#4A5056' }}>{loc.currentLabel}: </span>
                    <strong>{currentStop?.stopName}</strong>
                  </div>
                  <div style={{ fontSize: 12.5, marginTop: 2, color: '#4A5056', overflowWrap: 'anywhere' }}>
                    {nextStop ? (
                      <>
                        <span>{loc.nextLabel}: </span>
                        <strong style={{ color: '#111315' }}>{nextStop.stopName}</strong>
                        {upcomingTrans?.kind === 'walk' && (
                          <span className="font-mono-code" style={{ marginLeft: 6, color: '#B45309', fontWeight: 700 }}>
                            (~{upcomingTrans.walkMeters}m walk)
                          </span>
                        )}
                      </>
                    ) : (
                      <strong style={{ color: '#0F766E' }}>
                        {journeyCompleted ? loc.arrivedLabel : 'Final stop'}
                      </strong>
                    )}
                  </div>
                </div>

                {journeyCompleted && (
                  <span className="font-mono-code ns-arrived-chip">
                    <CheckCircle2 size={14} />
                    <span>Arrived · Simulation ended</span>
                  </span>
                )}
              </div>

              <div style={{ height: 6, borderRadius: 99, background: '#E6E2D8', overflow: 'hidden' }}>
                <div
                  className="ns-sim-progress-bar"
                  style={{
                    height: '100%',
                    borderRadius: 99,
                    background: journeyCompleted ? '#0F766E' : '#D97706',
                    width: `${(boundedIdx / Math.max(1, totalStops - 1)) * 100}%`,
                    transition: 'width 0.25s ease',
                  }}
                />
              </div>

              <div className="ns-sim-actions-row" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {!activeJourney ? (
                  <button
                    type="button"
                    className="cta-terracotta"
                    onClick={onStartJourney}
                    style={{ flex: '1 1 190px', padding: '10px 15px', fontSize: 13, minHeight: isMobile ? 44 : undefined }}
                  >
                    <Play size={14} fill="currentColor" />
                    <span>Start demo journey</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cta-terracotta"
                    onClick={onAdvanceStop}
                    aria-busy={isAnimating}
                    style={{ flex: '1 1 190px', padding: '10px 15px', fontSize: 13, minHeight: isMobile ? 44 : undefined }}
                  >
                    <span>Simulate next stop</span>
                    <ArrowRight size={14} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onEnterRecovery();
                  }}
                  style={{
                    borderRadius: 11,
                    border: '1px solid rgba(217,119,6,0.45)',
                    background: '#FFFBEB',
                    color: '#92400E',
                    padding: '10px 13px',
                    fontSize: 12.5,
                    fontWeight: 700,
                    cursor: 'pointer',
                    minHeight: isMobile ? 44 : undefined,
                  }}
                >
                  I missed my stop
                </button>

                {onSpeakGuide && onStopSpeaking && (
                  <button
                    type="button"
                    onClick={() => (isSpeaking ? onStopSpeaking() : onSpeakGuide())}
                    style={{
                      borderRadius: 11,
                      border: '1px solid #D8D3C8',
                      background: '#FFFFFF',
                      color: '#111315',
                      padding: '10px 13px',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      minHeight: isMobile ? 44 : undefined,
                    }}
                  >
                    <Volume2 size={14} color="#0F766E" />
                    <span>{isSpeaking ? 'Stop Voice' : 'Hear Guide'}</span>
                  </button>
                )}
              </div>

              <div className="font-mono-code" style={{ fontSize: 10.5, color: '#787F87' }}>
                {loc.simHint}
              </div>
            </div>
          </div>

          {isMobile && (
            <button
              type="button"
              data-testid="mobile-all-stops-toggle"
              aria-expanded={mobileStopsOpen}
              onClick={() => setMobileStopsOpen((prev) => !prev)}
              className="ns-mobile-stops-toggle"
            >
              <span className="font-mono-code" style={{ fontSize: 12, fontWeight: 700, color: '#111315' }}>
                All stops ({totalStops})
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#4A5056' }}>
                <span>{mobileStopsOpen ? 'Hide' : `Stop ${boundedIdx + 1} of ${totalStops}`}</span>
                {mobileStopsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </span>
            </button>
          )}

          {/* Complete Ordered Stop List */}
          {showStopsDrawer && (
          <aside className={isMobile ? 'ns-map-stops-drawer mobile' : 'ns-map-stops-drawer'} aria-label="Ordered journey stops">
            <div className="ns-map-stops-head font-mono-code">
              <span>ORDERED STOPS ({totalStops})</span>
              <span>ESC TO CLOSE</span>
            </div>
            <div className="ns-map-stops-scroll">
              {route.segments.map((seg, segIdx) => {
                const legTimeline = timeline.legs[segIdx];
                const xfer = getTransferForGap(route, segIdx);
                const legStops = seg.stops || [];
                const busNum = seg.route_short_name || seg.line_name;
                return (
                  <div key={`${seg.line_id}-${segIdx}`} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {segIdx > 0 && xfer && (
                      <div className="ns-map-drawer-xfer font-mono-code">
                        <Footprints size={13} color="#B45309" />
                        <span>
                          {xfer.same_stop
                            ? `Transfer at ${xfer.from_stop_name} (${xfer.scheduled_wait_minutes ?? 0}m wait)`
                            : `Walk ~${xfer.walk_meters || 0}m: ${xfer.from_stop_name} → ${xfer.to_stop_name}`}
                        </span>
                      </div>
                    )}

                    <div className="ns-map-drawer-leg-pill font-mono-code">
                      <Bus size={13} />
                      <span>
                        Bus {busNum}
                        {seg.headsign ? ` · Towards ${seg.headsign}` : ''}
                      </span>
                    </div>

                    {legStops.map((stName, localIdx) => {
                      const prevOverlap = segIdx > 0 && xfer?.same_stop ? 1 : 0;
                      const gIdx =
                        localIdx < prevOverlap
                          ? (legTimeline?.startGlobalIndex ?? 0) - 1
                          : (legTimeline?.startGlobalIndex ?? 0) + localIdx;
                      const isCurrent = gIdx === boundedIdx && (activeJourney || journeyCompleted || isAnimating);
                      const isVisited = (activeJourney || journeyCompleted) && gIdx < boundedIdx;
                      const knName = seg.stops_kn?.[localIdx];
                      const canQuickRecover = localIdx > 0 && localIdx < legStops.length - 1 && onRunRecoveryStop;

                      return (
                        <div
                          key={`${segIdx}-${localIdx}-${stName}`}
                          ref={isCurrent ? activeStopItemRef : undefined}
                          className={`ns-drawer-stop-row ${isCurrent ? 'current' : isVisited ? 'visited' : ''}`}
                        >
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
                            <span className="font-mono-code ns-drawer-stop-num">
                              {gIdx + 1}
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontSize: 12.5, fontWeight: isCurrent ? 700 : 600, color: '#111315' }}>
                                {stName}
                              </div>
                              {knName && knName !== stName && (
                                <div style={{ fontSize: 10.5, color: '#787F87' }}>{knName}</div>
                              )}
                              {localIdx === 0 && (
                                <div className="font-mono-code" style={{ fontSize: 9.5, color: '#0F766E', fontWeight: 700 }}>
                                  <Navigation size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                                  Board Bus {busNum}
                                </div>
                              )}
                              {localIdx === legStops.length - 1 && (
                                <div className="font-mono-code" style={{ fontSize: 9.5, color: '#E05A2B', fontWeight: 700 }}>
                                  <MapPin size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />
                                  {segIdx === route.segments.length - 1 ? 'Destination' : `Get off Bus ${busNum}`}
                                </div>
                              )}
                            </div>
                          </div>

                          {canQuickRecover && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onRunRecoveryStop?.(stName);
                              }}
                              className="font-mono-code ns-drawer-recover-btn"
                            >
                              Recover
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </aside>
          )}
        </div>
      </div>
    </div>
  );
};
