import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  Bus,
  Calendar,
  CheckCircle2,
  CircleHelp,
  Clock,
  Database,
  HelpCircle,
  Languages,
  MapPin,
  Mic,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { AcousticCommandDeck } from './components/AcousticCommandDeck';
import { JourneySchematicCard } from './components/JourneySchematicCard';
import { MobileCommuterView, MobileTab } from './components/MobileCommuterView';
import { ExpandedRouteMapModal, GeometryLoadStatus } from './components/RouteJourneyMap';
import {
  analyzeHindiConfusableSpeech,
  buildRouteChoiceSpeech,
  buildRouteSummarySpeech,
  cleanKannadaStopForSpeech,
  extractPlacesFromTranscript,
  extractRecoveryStopPhrase,
  extractSingleDestinationPhrase,
  findBrowserVoice,
  formatBusNumberForKannadaSpeech,
  formatDateForKannadaSpeech,
  getSpeechConstructor,
  parseRouteApiPayload,
  PlannerApiError,
} from './services/speechEngine';
import {
  fetchHealth,
  fetchPlanOrRecover,
  fetchRouteGeometry,
  searchStopsApi,
  synthesizeKannadaTtsBlob,
} from './services/transitApi';
import {
  getLanguageConfig,
  HealthResponse,
  LANGS,
  Language,
  NearbyAlternative,
  PlanResponse,
  RouteGeometryResponse,
  RouteOption,
  SimulationSnapshot,
  SpeechRecognitionLike,
  SpeechRecognitionResultLike,
  StopCandidate,
  VoiceDemoShortcut,
  VoiceState,
} from './types/transit';
import {
  formatStopMeta,
  getBengaluruCurrentHHMM,
  getBengaluruTodayIso,
  getErrorMessage,
} from './utils/routeAdapter';
import { isStepWalkingTransition } from './utils/journeySimulation';

// Preserve exported helpers from App.tsx for automated regression scripts.
export {
  analyzeHindiConfusableSpeech,
  buildRouteChoiceSpeech,
  buildRouteSummarySpeech,
  cleanKannadaStopForSpeech,
  extractPlacesFromTranscript,
  extractRecoveryStopPhrase,
  extractSingleDestinationPhrase,
  findBrowserVoice,
  formatBusNumberForKannadaSpeech,
  formatDateForKannadaSpeech,
  parseRouteApiPayload,
  PlannerApiError,
};

export default function App() {
  const [language, setLanguage] = useState<Language>('en-IN');
  const [mobileTab, setMobileTab] = useState<MobileTab>('pass');
  const [showGtfsModal, setShowGtfsModal] = useState<boolean>(false);

  // Shared journey & stop selection state
  const [origin, setOrigin] = useState('');
  const [originStopId, setOriginStopId] = useState<string | null>(null);
  const [destination, setDestination] = useState('');
  const [destinationStopId, setDestinationStopId] = useState<string | null>(null);
  const [serviceDate, setServiceDate] = useState(() => getBengaluruTodayIso());
  const [departureTime, setDepartureTime] = useState(() => getBengaluruCurrentHHMM());
  const departureTimeDirtyRef = useRef(false);

  const [originSuggestions, setOriginSuggestions] = useState<StopCandidate[]>([]);
  const [destSuggestions, setDestSuggestions] = useState<StopCandidate[]>([]);
  const [originFocused, setOriginFocused] = useState(false);
  const [destFocused, setDestFocused] = useState(false);
  const [ambiguousOrigin, setAmbiguousOrigin] = useState<StopCandidate[]>([]);
  const [ambiguousDest, setAmbiguousDest] = useState<StopCandidate[]>([]);

  // Shared plan, stop details, recovery, and walkthrough state
  const [routes, setRoutes] = useState<RouteOption[]>([]);
  const [nearbyAlternatives, setNearbyAlternatives] = useState<NearbyAlternative[]>([]);
  const [lastPlanResult, setLastPlanResult] = useState<PlanResponse | null>(null);
  const [selectedRoute, setSelectedRoute] = useState(0);
  const [activeJourney, setActiveJourney] = useState(false);
  const [journeyCompleted, setJourneyCompleted] = useState(false);
  const [stopIndex, setStopIndex] = useState(0);
  const [isAnimating, setIsAnimating] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);

  // Selected-route geometry & expanded map view state
  const [routeGeometry, setRouteGeometry] = useState<RouteGeometryResponse | null>(null);
  const [geometryStatus, setGeometryStatus] = useState<GeometryLoadStatus>('idle');
  const [mapExpanded, setMapExpanded] = useState(false);
  const desktopExpandBtnRef = useRef<HTMLButtonElement>(null);
  const mobileExpandBtnRef = useRef<HTMLButtonElement>(null);
  // Per-shell card focus refs so mobile & desktop never overwrite each other across breakpoints
  const desktopCardRefsRef = useRef<Map<number, HTMLButtonElement | null>>(new Map());
  const mobileCardRefsRef = useRef<Map<number, HTMLButtonElement | null>>(new Map());
  // Tracks whether the expanded modal was opened via explicit card click vs Expand map button
  const openedViaCardRef = useRef<boolean>(false);
  const modalReturnFocusRef = useRef<HTMLButtonElement | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767px)').matches
      : false,
  );

  // Voice & TTS state
  const [listening, setListening] = useState(false);
  const [voiceTarget, setVoiceTarget] = useState<'full' | 'origin' | 'destination'>('full');
  const voiceTargetRef = useRef<'full' | 'origin' | 'destination'>('full');
  const originStateRef = useRef({ text: '', stopId: null as string | null });
  const destStateRef = useRef({ text: '', stopId: null as string | null });
  const recoveryModeRef = useRef(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechRate, setSpeechRate] = useState(0.94);
  const [speechProgressIndex, setSpeechProgressIndex] = useState(0);
  const [lastSpokenText, setLastSpokenText] = useState('');
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [transcript, setTranscript] = useState('');
  const [status, setStatus] = useState('Ready when you are');
  const [error, setError] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [pendingConfirm, setPendingConfirm] = useState<'plan' | 'recovery' | null>(null);
  const [hindiChoice, setHindiChoice] = useState<{
    field: 'origin' | 'destination' | 'single';
    heardPhrase: string;
    rrQuery: string;
    heardLabel: string;
    rrLabel: string;
    recovery: boolean;
  } | null>(null);
  const [voiceBackendNote, setVoiceBackendNote] = useState('');
  const [notice, setNotice] = useState('');
  const [scheduleNote, setScheduleNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [gtfsHealth, setGtfsHealth] = useState<HealthResponse | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recognitionSessionSeqRef = useRef(0);
  const originAbortRef = useRef<AbortController | null>(null);
  const destAbortRef = useRef<AbortController | null>(null);
  const originSeqRef = useRef(0);
  const destSeqRef = useRef(0);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeAudioUrlRef = useRef<string | null>(null);
  const lastKannadaAudioRef = useRef<{ text: string; url: string } | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsSeqRef = useRef(0);
  const speechTimerRef = useRef<number | null>(null);

  const geometryAbortRef = useRef<AbortController | null>(null);
  const geometrySeqRef = useRef(0);

  const activeRouteRef = useRef<RouteOption | undefined>(undefined);
  const activeJourneyRef = useRef(false);
  const journeyCompletedRef = useRef(false);
  const stopIndexRef = useRef(0);
  const languageRef = useRef<Language>('en-IN');
  const voiceEnabledRef = useRef(true);
  const speechRateRef = useRef(0.94);
  const animStateRef = useRef<{
    active: boolean;
    fromStopIndex: number;
    toStopIndex: number;
    startTimeMs: number;
    durationMs: number;
    isWalking: boolean;
  } | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const simSubscribersRef = useRef<Set<(snap: SimulationSnapshot) => void>>(new Set());

  const currentLanguage = useMemo(() => getLanguageConfig(language), [language]);
  const activeRoute = routes[selectedRoute];

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    originStateRef.current = { text: origin, stopId: originStopId };
    destStateRef.current = { text: destination, stopId: destinationStopId };
    recoveryModeRef.current = recoveryMode;
  }, [origin, originStopId, destination, destinationStopId, recoveryMode]);

  useEffect(() => {
    activeRouteRef.current = activeRoute;
    activeJourneyRef.current = activeJourney;
    journeyCompletedRef.current = journeyCompleted;
    stopIndexRef.current = stopIndex;
    languageRef.current = language;
    voiceEnabledRef.current = voiceEnabled;
    speechRateRef.current = speechRate;
  }, [activeRoute, activeJourney, journeyCompleted, stopIndex, language, voiceEnabled, speechRate]);

  function getSimulationSnapshot(): SimulationSnapshot {
    const anim = animStateRef.current;
    if (anim && anim.active) {
      const raw =
        anim.durationMs > 0
          ? Math.min(1, Math.max(0, (performance.now() - anim.startTimeMs) / anim.durationMs))
          : 1;
      const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      return {
        activeJourney: activeJourneyRef.current,
        journeyCompleted: journeyCompletedRef.current,
        stopIndex: stopIndexRef.current,
        isAnimating: true,
        fromStopIndex: anim.fromStopIndex,
        toStopIndex: anim.toStopIndex,
        progress: eased,
        isWalking: anim.isWalking,
      };
    }
    return {
      activeJourney: activeJourneyRef.current,
      journeyCompleted: journeyCompletedRef.current,
      stopIndex: stopIndexRef.current,
      isAnimating: false,
      fromStopIndex: stopIndexRef.current,
      toStopIndex: stopIndexRef.current,
      progress: 0,
      isWalking: false,
    };
  }

  function emitSimulationSnapshot() {
    const snap = getSimulationSnapshot();
    simSubscribersRef.current.forEach((cb) => {
      cb(snap);
    });
  }

  function subscribeSimulation(listener: (snap: SimulationSnapshot) => void): () => void {
    simSubscribersRef.current.add(listener);
    return () => {
      simSubscribersRef.current.delete(listener);
    };
  }

  function cancelSimulationAnimation(resetPosition = false) {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    animStateRef.current = null;
    setIsAnimating(false);
    if (resetPosition) {
      activeJourneyRef.current = false;
      journeyCompletedRef.current = false;
      stopIndexRef.current = 0;
      setActiveJourney(false);
      setJourneyCompleted(false);
      setStopIndex(0);
    }
    emitSimulationSnapshot();
  }

  function handleServiceDateChange(nextDate: string) {
    setServiceDate(nextDate);
    if (!departureTimeDirtyRef.current && nextDate === getBengaluruTodayIso()) {
      setDepartureTime(getBengaluruCurrentHHMM());
    }
  }

  function handleDepartureTimeChange(nextTime: string) {
    departureTimeDirtyRef.current = Boolean(nextTime);
    setDepartureTime(nextTime);
  }

  const voiceState: VoiceState = listening
    ? 'listening'
    : loading
      ? 'parsing'
      : speaking
        ? 'speaking'
        : 'idle';

  function clearSpeechProgressTimer() {
    if (speechTimerRef.current !== null) {
      window.clearInterval(speechTimerRef.current);
      speechTimerRef.current = null;
    }
  }

  function startKaraokeProgress(text: string, rate: number) {
    clearSpeechProgressTimer();
    const words = text.trim().split(/\s+/).filter(Boolean);
    setSpeechProgressIndex(0);
    if (words.length <= 1) return;
    const msPerWord = Math.max(180, Math.round(320 / Math.max(0.6, rate)));
    let step = 0;
    speechTimerRef.current = window.setInterval(() => {
      step += 1;
      setSpeechProgressIndex(Math.min(step, words.length - 1));
      if (step >= words.length) {
        clearSpeechProgressTimer();
      }
    }, msPerWord);
  }

  function stopAudioPlayback() {
    ttsSeqRef.current += 1;
    clearSpeechProgressTimer();
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (activeAudioRef.current) {
      const prevAudio = activeAudioRef.current;
      prevAudio.onplaying = null;
      prevAudio.onended = null;
      prevAudio.onerror = null;
      prevAudio.pause();
      activeAudioRef.current = null;
    }
    if (activeAudioUrlRef.current && activeAudioUrlRef.current !== lastKannadaAudioRef.current?.url) {
      URL.revokeObjectURL(activeAudioUrlRef.current);
    }
    activeAudioUrlRef.current = null;
    setSpeaking(false);
    setSpeechProgressIndex(0);
  }

  function playKannadaAudioUrl(text: string, url: string, rateOverride: number, seq: number) {
    if (seq !== ttsSeqRef.current) return;
    const playbackRate = rateOverride < 0.9 ? 0.9 : 1.0;
    const audio = new Audio(url);
    activeAudioUrlRef.current = url;
    activeAudioRef.current = audio;
    audio.playbackRate = playbackRate;
    audio.onplaying = () => {
      if (seq !== ttsSeqRef.current) return;
      setSpeaking(true);
      startKaraokeProgress(text, playbackRate);
    };
    audio.onended = () => {
      if (seq !== ttsSeqRef.current) return;
      clearSpeechProgressTimer();
      setSpeaking(false);
      setSpeechProgressIndex(0);
      activeAudioRef.current = null;
    };
    audio.onerror = () => {
      if (seq !== ttsSeqRef.current) return;
      clearSpeechProgressTimer();
      setSpeaking(false);
      activeAudioRef.current = null;
      setVoiceBackendNote(
        'ಕನ್ನಡ ಧ್ವನಿ ಪ್ಲೇ ಆಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು “ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ” ಒತ್ತಿರಿ ಅಥವಾ Windows ನಲ್ಲಿ Kannada ಧ್ವನಿ ಪರಿಶೀಲಿಸಿ.',
      );
    };
    void audio.play().catch((playErr: unknown) => {
      if (seq !== ttsSeqRef.current) return;
      clearSpeechProgressTimer();
      setSpeaking(false);
      activeAudioRef.current = null;
      const errName = (playErr as { name?: string })?.name || '';
      if (errName === 'NotAllowedError') {
        setVoiceBackendNote(
          'ಬ್ರೌಸರ್ ಸ್ವಯಂ-ಧ್ವನಿಯನ್ನು ನಿರ್ಬಂಧಿಸಿದೆ. ಕನ್ನಡ ಧ್ವನಿಯನ್ನು ಕೇಳಲು “ಮಾರ್ಗ ಕೇಳಿ” ಅಥವಾ “ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ” ಒತ್ತಿರಿ.',
        );
      } else {
        setVoiceBackendNote(
          'ಕನ್ನಡ ಧ್ವನಿ ಪ್ಲೇ ಆಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು “ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ” ಒತ್ತಿರಿ ಅಥವಾ Windows ನಲ್ಲಿ Kannada ಧ್ವನಿ ಪರಿಶೀಲಿಸಿ.',
        );
      }
    });
  }

  function speakKannadaViaBackend(text: string, rateOverride: number, seq: number) {
    if (seq !== ttsSeqRef.current) return;
    setSpeaking(true);
    startKaraokeProgress(text, 0.94);

    if (lastKannadaAudioRef.current && lastKannadaAudioRef.current.text === text) {
      playKannadaAudioUrl(text, lastKannadaAudioRef.current.url, rateOverride, seq);
      return;
    }

    const controller = new AbortController();
    ttsAbortRef.current = controller;

    void synthesizeKannadaTtsBlob(text, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted || seq !== ttsSeqRef.current) return;
        if (lastKannadaAudioRef.current) {
          URL.revokeObjectURL(lastKannadaAudioRef.current.url);
        }
        const url = URL.createObjectURL(blob);
        lastKannadaAudioRef.current = { text, url };
        playKannadaAudioUrl(text, url, rateOverride, seq);
      })
      .catch((err) => {
        if (seq !== ttsSeqRef.current || (err as { name?: string })?.name === 'AbortError') return;
        clearSpeechProgressTimer();
        setSpeaking(false);
        setVoiceBackendNote(
          'ಈಗ ಕನ್ನಡ ಧ್ವನಿ ಸೇವೆ ಲಭ್ಯವಿಲ್ಲ (ಆಫ್‌ಲೈನ್ ಅಥವಾ ಸರ್ವರ್ ದೋಷ). ದಯವಿಟ್ಟು “ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ” ಒತ್ತಿರಿ ಅಥವಾ Windows ನಲ್ಲಿ Kannada ಧ್ವನಿ ಸೇರಿಸಿ.',
        );
      });
  }

  function speak(text: string, targetLanguage: Language, enabled: boolean, rateOverride = speechRate) {
    stopAudioPlayback();
    setVoiceBackendNote('');
    if (!enabled || !text.trim()) return;

    setLastSpokenText(text);
    const seq = ttsSeqRef.current;

    const voices =
      availableVoices.length > 0
        ? availableVoices
        : typeof window !== 'undefined' && 'speechSynthesis' in window
          ? window.speechSynthesis.getVoices()
          : [];

    if (targetLanguage === 'kn-IN') {
      const knVoice = findBrowserVoice(voices, 'kn-IN');
      if (knVoice && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          setSpeaking(true);
          startKaraokeProgress(text, rateOverride);
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = knVoice.lang || 'kn-IN';
          utterance.voice = knVoice;
          utterance.rate = rateOverride;
          utterance.onend = () => {
            if (seq !== ttsSeqRef.current) return;
            clearSpeechProgressTimer();
            setSpeaking(false);
          };
          utterance.onerror = (event) => {
            if (seq !== ttsSeqRef.current) return;
            clearSpeechProgressTimer();
            if (event.error === 'canceled' || event.error === 'interrupted') {
              setSpeaking(false);
              return;
            }
            speakKannadaViaBackend(text, rateOverride, seq);
          };
          window.speechSynthesis.speak(utterance);
          return;
        } catch {
          clearSpeechProgressTimer();
          speakKannadaViaBackend(text, rateOverride, seq);
          return;
        }
      }

      // Browser has no Kannada voice: use backend Kannada-only neural TTS fallback.
      speakKannadaViaBackend(text, rateOverride, seq);
      return;
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      setSpeaking(true);
      startKaraokeProgress(text, rateOverride);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = targetLanguage;
      utterance.rate = rateOverride;
      const voice = findBrowserVoice(voices, targetLanguage);
      if (voice) utterance.voice = voice;
      utterance.onend = () => {
        if (seq !== ttsSeqRef.current) return;
        clearSpeechProgressTimer();
        setSpeaking(false);
      };
      utterance.onerror = () => {
        if (seq !== ttsSeqRef.current) return;
        clearSpeechProgressTimer();
        setSpeaking(false);
      };
      window.speechSynthesis.speak(utterance);
    } catch {
      clearSpeechProgressTimer();
      setSpeaking(false);
    }
  }

  useEffect(() => {
    let active = true;
    let pollTimer: number | null = null;
    let pollCount = 0;

    const loadHealth = () => {
      fetchHealth()
        .then((data) => {
          if (!active) return;
          setGtfsHealth(data);
          if (data.gtfs_ready) {
            setError((prev) =>
              prev && prev.toLowerCase().includes('gtfs') ? '' : prev,
            );
            setConfirmText((prev) =>
              prev && prev.toLowerCase().includes('gtfs') ? '' : prev,
            );
            setStatus((prev) =>
              prev === 'GTFS setup required' || prev === 'Importing BMTC GTFS…'
                ? 'Ready when you are'
                : prev,
            );
            return;
          }
          if (data.status === 'importing') {
            setStatus('Importing BMTC GTFS…');
            if (data.message) setConfirmText(data.message);
            if (pollCount < 60) {
              pollCount += 1;
              pollTimer = window.setTimeout(loadHealth, 4000);
            }
          } else if (data.message) {
            setError(data.message);
            setStatus('GTFS setup required');
          }
        })
        .catch(() => {
          // Backend health check failure will surface on route search if unreachable.
        });
    };

    loadHealth();

    const syncVoices = () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        setAvailableVoices(window.speechSynthesis.getVoices());
      }
    };
    syncVoices();
    if (typeof window !== 'undefined') {
      window.speechSynthesis?.addEventListener?.('voiceschanged', syncVoices);
    }

    return () => {
      active = false;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
      terminateActiveRecognition();
      stopAudioPlayback();
      if (lastKannadaAudioRef.current) {
        URL.revokeObjectURL(lastKannadaAudioRef.current.url);
        lastKannadaAudioRef.current = null;
      }
      if (typeof window !== 'undefined') {
        window.speechSynthesis?.removeEventListener?.('voiceschanged', syncVoices);
      }
      originAbortRef.current?.abort();
      destAbortRef.current?.abort();
      geometryAbortRef.current?.abort();
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    speak(currentLanguage.greeting, language, voiceEnabled);
    // Speak only when the user changes the selected language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language]);

  function handleLanguageSwitch(nextLang: Language) {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      setStatus('Ready when you are');
    }
    setLanguage(nextLang);
    setError('');
  }

  async function runStopAutocomplete(
    query: string,
    seqRef: React.MutableRefObject<number>,
    abortRef: React.MutableRefObject<AbortController | null>,
    onSuccess: (items: StopCandidate[]) => void,
  ) {
    const trimmed = query.trim();
    if (!trimmed) {
      abortRef.current?.abort();
      seqRef.current += 1;
      onSuccess([]);
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++seqRef.current;

    try {
      const stops = await searchStopsApi(trimmed, 8, controller.signal);
      if (reqId !== seqRef.current) return;
      onSuccess(stops);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
  }

  useEffect(() => {
    if (!originFocused || originStopId) return;
    const timer = window.setTimeout(() => {
      void runStopAutocomplete(origin, originSeqRef, originAbortRef, setOriginSuggestions);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [origin, originFocused, originStopId]);

  useEffect(() => {
    if (!destFocused || destinationStopId) return;
    const timer = window.setTimeout(() => {
      void runStopAutocomplete(destination, destSeqRef, destAbortRef, setDestSuggestions);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [destination, destFocused, destinationStopId]);

  useEffect(() => {
    geometryAbortRef.current?.abort();
    geometryAbortRef.current = null;
    const reqSeq = ++geometrySeqRef.current;

    if (!activeRoute) {
      setRouteGeometry(null);
      setGeometryStatus('idle');
      setMapExpanded(false);
      return;
    }

    const controller = new AbortController();
    geometryAbortRef.current = controller;
    setRouteGeometry(null);
    setGeometryStatus('loading');

    void fetchRouteGeometry(activeRoute, controller.signal)
      .then((geo) => {
        if (controller.signal.aborted || reqSeq !== geometrySeqRef.current) return;
        setRouteGeometry(geo);
        setGeometryStatus('ready');
      })
      .catch((err) => {
        if (controller.signal.aborted || reqSeq !== geometrySeqRef.current) return;
        if ((err as { name?: string })?.name === 'AbortError') return;
        setRouteGeometry(null);
        setGeometryStatus('error');
      });

    return () => {
      controller.abort();
    };
  }, [activeRoute]);

  function getActiveSummaryText(result = lastPlanResult, routeIdx = selectedRoute, isRec = recoveryMode): string {
    if (result && result.routes.length > 0) {
      return buildRouteSummarySpeech(result, language, isRec, routeIdx);
    }
    return lastSpokenText || currentLanguage.greeting;
  }

  function speakRouteSummary(result: PlanResponse, isRecovery: boolean, routeIdx = 0) {
    const spoken = buildRouteSummarySpeech(result, language, isRecovery, routeIdx);
    if (spoken) speak(spoken, language, voiceEnabled);
  }

  async function findRoute(
    nextOrigin = origin,
    nextDestination = destination,
    isRecovery = recoveryMode,
    nextOriginStopId: string | null = originStopId,
    nextDestStopId: string | null = destinationStopId,
    nextServiceDate = serviceDate,
    nextDepartureTime = departureTime,
  ) {
    setError('');
    setConfirmText('');
    setPendingConfirm(null);
    setHindiChoice(null);
    setNotice('');
    setScheduleNote('');
    setAmbiguousOrigin([]);
    setAmbiguousDest([]);
    setNearbyAlternatives([]);
    cancelSimulationAnimation(true);
    geometryAbortRef.current?.abort();
    setRouteGeometry(null);
    setGeometryStatus('idle');
    setLoading(true);

    try {
      const outcome = await fetchPlanOrRecover({
        origin: nextOrigin,
        originStopId: nextOriginStopId,
        destination: nextDestination,
        destinationStopId: nextDestStopId,
        serviceDate: nextServiceDate,
        departureTime: nextDepartureTime,
        isRecovery,
      });

      if (outcome.kind === 'ambiguous') {
        const detail = outcome.detail;
        if (detail.resolved_origin) {
          setOrigin(detail.resolved_origin.display_name);
          setOriginStopId(detail.resolved_origin.stop_id);
        }
        if (detail.resolved_destination) {
          setDestination(detail.resolved_destination.display_name);
          setDestinationStopId(detail.resolved_destination.stop_id);
        }
        setAmbiguousOrigin(detail.origin_candidates || []);
        setAmbiguousDest(detail.destination_candidates || []);
        setRoutes([]);
        setLastPlanResult(null);
        setStatus('Select exact stop');
        const ambigSpeech =
          language === 'hi-IN'
            ? 'इस नाम से कई बस स्टॉप मिले हैं। कृपया नीचे दी गई सूची में से सही स्टॉप चुनें।'
            : language === 'kn-IN'
              ? 'ಈ ಹೆಸರಿನ ಹಲವು ಬಸ್ ನಿಲ್ದಾಣಗಳಿವೆ. ದಯವಿಟ್ಟು ಕೆಳಗಿನ ಪಟ್ಟಿಯಿಂದ ಸರಿಯಾದ ನಿಲ್ದಾಣವನ್ನು ಆಯ್ಕೆ ಮಾಡಿ.'
              : 'Multiple boarding stops matched. Please choose the exact stop from the list.';
        speak(ambigSpeech, language, voiceEnabled);
        return;
      }

      const result = outcome.result;
      setLastPlanResult(result);
      setOrigin(result.origin);
      setDestination(result.destination);
      if (result.origin_stop) setOriginStopId(result.origin_stop.stop_id);
      if (result.destination_stop) setDestinationStopId(result.destination_stop.stop_id);
      if (result.service_date) setServiceDate(result.service_date);
      if (result.departure_time) setDepartureTime(result.departure_time);
      setRoutes(result.routes);
      setNearbyAlternatives(result.nearby_alternatives || []);
      setSelectedRoute(0);
      cancelSimulationAnimation(true);
      setMapExpanded(false);
      setRecoveryMode(isRecovery);
      setMobileTab('pass');
      setScheduleNote(result.schedule_note || '');
      const rawNotice =
        result.notice ||
        'Scheduled routes from community-maintained BMTC GTFS data (ODbL). Not an official BMTC app.';
      setNotice(rawNotice.replace(/SafarSaathi/g, 'NammaSafar'));
      setStatus(isRecovery ? 'Recovery route ready' : 'Scheduled route options ready');
      speakRouteSummary(result, isRecovery, 0);
    } catch (err) {
      const msg = getErrorMessage(err);
      setRoutes([]);
      setLastPlanResult(null);
      cancelSimulationAnimation(true);
      setMapExpanded(false);
      if (err instanceof PlannerApiError) {
        if (err.nearbyAlternatives && err.nearbyAlternatives.length > 0) {
          setNearbyAlternatives(err.nearbyAlternatives);
        }
        const resolvedOrig = err.detail?.resolved_origin as StopCandidate | undefined;
        if (resolvedOrig?.stop_id) {
          setOrigin(resolvedOrig.display_name || resolvedOrig.stop_name);
          setOriginStopId(resolvedOrig.stop_id);
        }
        const resolvedDest = err.detail?.resolved_destination as StopCandidate | undefined;
        if (resolvedDest?.stop_id) {
          setDestination(resolvedDest.display_name || resolvedDest.stop_name);
          setDestinationStopId(resolvedDest.stop_id);
        }
      }
      setError(msg);
      setStatus('Could not find a route');
      speak(msg, language, voiceEnabled);
    } finally {
      setLoading(false);
    }
  }

  function pickAmbiguousOrigin(candidate: StopCandidate) {
    setOrigin(candidate.display_name);
    setOriginStopId(candidate.stop_id);
    setAmbiguousOrigin([]);
    if (ambiguousDest.length === 0 && (destinationStopId || destination.trim())) {
      void findRoute(candidate.display_name, destination, recoveryMode, candidate.stop_id, destinationStopId);
    }
  }

  function pickAmbiguousDestination(candidate: StopCandidate) {
    setDestination(candidate.display_name);
    setDestinationStopId(candidate.stop_id);
    setAmbiguousDest([]);
    if (ambiguousOrigin.length === 0 && (originStopId || origin.trim())) {
      void findRoute(origin, candidate.display_name, recoveryMode, originStopId, candidate.stop_id);
    }
  }

  async function handleTranscript(
    text: string,
    confidence = 1,
    alternatives?: SpeechRecognitionResultLike[],
    targetOverride?: 'full' | 'origin' | 'destination',
  ) {
    const cleaned = text.trim();
    const targetMode = targetOverride || voiceTargetRef.current;
    voiceTargetRef.current = 'full';
    setVoiceTarget('full');
    setTranscript(cleaned);
    setHindiChoice(null);
    setError('');
    if (!cleaned) {
      setError(currentLanguage.retry);
      return;
    }

    const activeOrigin = originStateRef.current.text;
    const activeOriginId = originStateRef.current.stopId;
    const activeDest = destStateRef.current.text;
    const activeDestId = destStateRef.current.stopId;
    const activeRecovery = recoveryModeRef.current;

    if (
      targetMode === 'full' &&
      /(missed my stop|missed the stop|wrong bus|wrong stop|ಮಿಸ್|ತಪ್ಪು ಬಸ್|ಸ್ಟಾಪ್ ಮಿಸ್|स्टॉप छूट|गलत बस)/i.test(
        cleaned,
      )
    ) {
      setRecoveryMode(true);
      setOrigin('');
      setOriginStopId(null);
      setPendingConfirm(null);
      setRoutes([]);
      setNearbyAlternatives([]);
      setLastPlanResult(null);
      setMobileTab('recovery');
      const msg =
        language === 'hi-IN'
          ? 'कोई बात नहीं। अभी आप किस स्टॉप पर हैं, बताइए—मैं नया मार्ग ढूँढता हूँ।'
          : language === 'kn-IN'
            ? 'ತೊಂದರೆಯಿಲ್ಲ. ನೀವು ಈಗ ಇರುವ ನಿಲ್ದಾಣವನ್ನು ಹೇಳಿ, ನಾನು ಮುಂದಿನ ಮಾರ್ಗವನ್ನು ಹುಡುಕುತ್ತೇನೆ.'
            : 'Tell me the stop where you are now. I’ll look for a scheduled route to your destination.';
      setConfirmText(msg);
      speak(
        language === 'en-IN'
          ? 'No problem. Tell me the stop where you are now, and I will find another route.'
          : msg,
        language,
        voiceEnabled,
      );
      return;
    }

    // Destination-only or Origin-only voice correction keeps the other confirmed stop & its GTFS ID intact.
    if (targetMode === 'destination') {
      const parsedPair = extractPlacesFromTranscript(cleaned);
      const nextDestPhrase = parsedPair?.destination || extractSingleDestinationPhrase(cleaned) || cleaned;
      setDestination(nextDestPhrase);
      setDestinationStopId(null);
      setAmbiguousDest([]);

      if (language === 'hi-IN') {
        const hindiCheck = analyzeHindiConfusableSpeech(
          cleaned,
          confidence,
          alternatives,
          null,
          nextDestPhrase,
          false,
        );
        if (hindiCheck) {
          setHindiChoice({
            field: 'destination',
            heardPhrase: hindiCheck.heardPhrase,
            rrQuery: hindiCheck.rrQuery,
            heardLabel: `“${hindiCheck.heardPhrase}” खोजें`,
            rrLabel: hindiCheck.competingPhrases[0] && hindiCheck.rrQuery === hindiCheck.competingPhrases[0]
              ? (/आर|raj|rr/i.test(hindiCheck.rrQuery) ? 'आर आर नगर (RR Nagar) चुनें' : `“${hindiCheck.rrQuery}” चुनें`)
              : 'आर आर नगर (RR Nagar) चुनें',
            recovery: activeRecovery,
          });
          const clarifyMsg = hindiCheck.hasRrAlternative || hindiCheck.competingPhrases.length > 0
            ? `शुरुआती स्टॉप (${activeOrigin || '—'}) सुरक्षित है। मंज़िल के लिए “${hindiCheck.heardPhrase}” या “${hindiCheck.rrQuery}”?`
            : `मैंने मंज़िल “${hindiCheck.heardPhrase}” सुनी — क्या आप यही चाहते हैं या “आर आर नगर”?`;
          setConfirmText(clarifyMsg);
          speak(clarifyMsg, language, voiceEnabled);
          return;
        }
      }

      if (activeOrigin.trim() || activeOriginId) {
        await findRoute(activeOrigin, nextDestPhrase, activeRecovery, activeOriginId, null);
      } else {
        setConfirmText(`मंज़िल ${nextDestPhrase} चुनी गई। अब शुरुआती स्टॉप चुनें।`);
      }
      return;
    }

    if (targetMode === 'origin') {
      const parsedPair = extractPlacesFromTranscript(cleaned);
      const nextOrigPhrase = parsedPair?.origin || extractRecoveryStopPhrase(cleaned) || cleaned;
      setOrigin(nextOrigPhrase);
      setOriginStopId(null);
      setAmbiguousOrigin([]);
      if (activeDest.trim() || activeDestId) {
        await findRoute(nextOrigPhrase, activeDest, activeRecovery, null, activeDestId);
      } else {
        setConfirmText(`शुरुआती स्टॉप ${nextOrigPhrase} चुना गया। अब मंज़िल बताएं।`);
      }
      return;
    }

    const found = extractPlacesFromTranscript(cleaned);
    const recPhrase = activeRecovery ? (extractRecoveryStopPhrase(cleaned) || cleaned) : '';
    const singlePhrase = !found && !activeRecovery ? extractSingleDestinationPhrase(cleaned) : '';

    if (language === 'hi-IN') {
      const hindiCheck = analyzeHindiConfusableSpeech(
        cleaned,
        confidence,
        alternatives,
        found,
        recPhrase || singlePhrase,
        activeRecovery,
      );
      if (hindiCheck) {
        if (found) {
          setOrigin(found.origin);
          setOriginStopId(null);
          setDestination(found.destination);
          setDestinationStopId(null);
        } else if (activeRecovery) {
          setOrigin(recPhrase);
          setOriginStopId(null);
        } else {
          setDestination(singlePhrase);
          setDestinationStopId(null);
        }
        setAmbiguousOrigin([]);
        setAmbiguousDest([]);
        const rrBtnLabel = /आर|raj|rr/i.test(hindiCheck.rrQuery)
          ? 'आर आर नगर (RR Nagar) चुनें'
          : `“${hindiCheck.rrQuery}” चुनें`;
        setHindiChoice({
          field: hindiCheck.field,
          heardPhrase: hindiCheck.heardPhrase,
          rrQuery: hindiCheck.rrQuery,
          heardLabel: `“${hindiCheck.heardPhrase}” खोजें`,
          rrLabel: rrBtnLabel,
          recovery: activeRecovery,
        });
        const altDisplay = /आर|raj|rr/i.test(hindiCheck.rrQuery) ? 'आर आर नगर' : hindiCheck.rrQuery;
        const clarifyMsg =
          hindiCheck.hasRrAlternative || hindiCheck.competingPhrases.length > 0
            ? `आवाज़ में “${hindiCheck.heardPhrase}” और “${altDisplay}” दोनों सुने गए। आप किस स्टॉप के लिए मार्ग चाहते हैं?`
            : `मैंने “${hindiCheck.heardPhrase}” सुना — क्या आप यही चाहते हैं या “आर आर नगर (RR Nagar)”?`;
        setConfirmText(clarifyMsg);
        speak(clarifyMsg, language, voiceEnabled);
        return;
      }
    }

    if (found) {
      setOrigin(found.origin);
      setOriginStopId(null);
      setDestination(found.destination);
      setDestinationStopId(null);
      setAmbiguousOrigin([]);
      setAmbiguousDest([]);
      if (confidence < 0.55) {
        setPendingConfirm('plan');
        const confirmMsg =
          language === 'hi-IN'
            ? `मैंने ${found.origin} से ${found.destination} सुना। क्या यह सही है?`
            : language === 'kn-IN'
              ? `ನಾನು ${found.origin} ನಿಂದ ${found.destination} ಎಂದು ಕೇಳಿಸಿಕೊಂಡೆ. ಇದು ಸರಿಯೇ?`
              : `I heard ${found.origin} to ${found.destination}. Is that correct?`;
        setConfirmText(confirmMsg);
        speak(confirmMsg, language, voiceEnabled);
      } else {
        await findRoute(found.origin, found.destination, false, null, null);
      }
      return;
    }

    if (activeRecovery) {
      const recStop = recPhrase || cleaned;
      setOrigin(recStop);
      setOriginStopId(null);
      if (activeDest.trim() || activeDestId) {
        if (confidence < 0.55) {
          setPendingConfirm('recovery');
          const confirmMsg =
            language === 'hi-IN'
              ? `मैंने आपका मौजूदा स्टॉप ${recStop} सुना। ${activeDest} तक मार्ग ढूँढें?`
              : language === 'kn-IN'
                ? `ನೀವು ಈಗ ${recStop} ನಲ್ಲಿ ಇದ್ದೀರಿ ಎಂದು ಕೇಳಿಸಿತು. ${activeDest} ಗೆ ಮಾರ್ಗ ಹುಡುಕಲೇ?`
                : `I heard your current stop is ${recStop}. Find a recovery route to ${activeDest}?`;
          setConfirmText(confirmMsg);
          speak(
            language === 'en-IN' ? `I heard ${recStop}. Should I find a recovery route?` : confirmMsg,
            language,
            voiceEnabled,
          );
        } else {
          await findRoute(recStop, activeDest, true, null, activeDestId);
        }
      } else {
        const askDest =
          language === 'hi-IN'
            ? `आपका मौजूदा स्टॉप ${recStop} चुना गया। अब अपनी मंज़िल बताइए।`
            : language === 'kn-IN'
              ? `ನಿಮ್ಮ ಪ್ರಸ್ತುತ ನಿಲ್ದಾಣ ${recStop}. ದಯವಿಟ್ಟು ತಲುಪಬೇಕಾದ ಸ್ಥಳವನ್ನು ತಿಳಿಸಿ.`
              : `I heard ${recStop} as your current stop. Now enter your destination below.`;
        setConfirmText(askDest);
        speak(
          language === 'en-IN' ? `I heard ${recStop}. Please enter your destination below.` : askDest,
          language,
          voiceEnabled,
        );
      }
      return;
    }

    const singleQuery = singlePhrase || extractSingleDestinationPhrase(cleaned);
    // If origin is already locked and user spoke only a destination phrase, keep confirmed origin!
    if ((activeOrigin.trim() || activeOriginId) && singleQuery) {
      setDestination(singleQuery);
      setDestinationStopId(null);
      await findRoute(activeOrigin, singleQuery, false, activeOriginId, null);
      return;
    }

    try {
      const hits = await searchStopsApi(singleQuery, 5);
      if (hits.length > 0) {
        const singleStop = hits.length === 1 ? hits[0] : null;
        const placeName = singleStop ? singleStop.display_name : singleQuery;
        const placeKn = singleStop
          ? cleanKannadaStopForSpeech(singleStop.kannada_name, singleStop.display_name)
          : singleQuery;
        setDestination(placeName);
        setDestinationStopId(singleStop ? singleStop.stop_id : null);
        const msg =
          language === 'hi-IN'
            ? `मंज़िल ${placeName} समझ आई। कृपया शुरुआती स्टॉप चुनें और मार्ग ढूँढें।`
            : language === 'kn-IN'
              ? `ನೀವು ತಲುಪಬೇಕಾದ ಸ್ಥಳ ${placeKn}. ದಯವಿಟ್ಟು ಪ್ರಾರಂಭದ ನಿಲ್ದಾಣವನ್ನು ಆಯ್ಕೆ ಮಾಡಿ.`
              : `I heard ${placeName} as your destination. Choose your starting point, then find your route.`;
        setConfirmText(msg);
        speak(
          language === 'en-IN'
            ? `I heard ${placeName} as your destination. Please choose your starting point too.`
            : msg,
          language,
          voiceEnabled,
        );
        return;
      }
    } catch {
      // Fall through to prompt below.
    }

    const fallbackMsg =
      language === 'hi-IN'
        ? 'दोनों स्टॉप समझ नहीं आए। कृपया “मैजेस्टिक से इलेक्ट्रॉनिक सिटी जाना है” बोलें या नीचे लिखें।'
        : language === 'kn-IN'
          ? 'ಎರಡೂ ನಿಲ್ದಾಣಗಳು ಸ್ಪಷ್ಟವಾಗಲಿಲ್ಲ. “ಮೆಜೆಸ್ಟಿಕ್ನಿಂದ ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿಗೆ ಹೋಗಬೇಕು” ಎಂದು ಹೇಳಿ ಅಥವಾ ಕೆಳಗೆ ನಮೂದಿಸಿ.'
          : 'I could not identify both places. Try saying “Majestic to Electronic City”, or enter the places below.';
    setConfirmText(fallbackMsg);
    speak(
      language === 'en-IN'
        ? 'I could not identify both places. Please say your starting point and destination, or enter them below.'
        : fallbackMsg,
      language,
      voiceEnabled,
    );
  }

  function terminateActiveRecognition() {
    recognitionSessionSeqRef.current += 1;
    const prev = recognitionRef.current;
    if (prev) {
      prev.onresult = null;
      prev.onerror = null;
      prev.onend = null;
      try {
        prev.stop();
      } catch {
        // Ignore if recognition already stopped.
      }
      recognitionRef.current = null;
    }
  }

  function startListening(targetMode: 'full' | 'origin' | 'destination' = 'full') {
    terminateActiveRecognition();
    const sessionSeq = recognitionSessionSeqRef.current;
    setError('');
    setConfirmText('');
    if (targetMode === 'full') {
      setTranscript('');
    }
    voiceTargetRef.current = targetMode;
    setVoiceTarget(targetMode);
    stopAudioPlayback();
    const SpeechRecognition = getSpeechConstructor();
    if (!SpeechRecognition) {
      voiceTargetRef.current = 'full';
      setVoiceTarget('full');
      setError(
        'Voice input is not supported in this browser. Open NammaSafar in the latest Google Chrome, or type your locations below.',
      );
      return;
    }
    try {
      const recognition = new SpeechRecognition();
      let gotResult = false;
      let hadError = false;
      recognition.lang = language;
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 5;
      recognition.onresult = (event) => {
        if (sessionSeq !== recognitionSessionSeqRef.current) return;
        gotResult = true;
        // Combine multi-chunk results faithfully while preserving all alternatives from result segments.
        const combinedPrimaryParts: string[] = [];
        let confSum = 0;
        let confCount = 0;
        const altBuckets: string[][] = [];
        for (let r = 0; r < event.results.length; r += 1) {
          const resList = event.results[r];
          if (!resList || resList.length === 0) continue;
          const p0 = resList[0];
          if (p0?.transcript) {
            combinedPrimaryParts.push(p0.transcript.trim());
            if (typeof p0.confidence === 'number') {
              confSum += p0.confidence;
              confCount += 1;
            }
          }
          for (let a = 0; a < resList.length; a += 1) {
            const altT = resList[a]?.transcript?.trim();
            if (!altT) continue;
            if (!altBuckets[a]) altBuckets[a] = [];
            altBuckets[a].push(altT);
          }
        }
        const rawPrimary = combinedPrimaryParts.join(' ').trim();
        const alternatives: SpeechRecognitionResultLike[] = altBuckets
          .map((parts, idx) => ({
            transcript: parts.join(' ').trim(),
            confidence: idx === 0 && confCount > 0 ? confSum / confCount : undefined,
          }))
          .filter((item) => Boolean(item.transcript));
        const finalConfidence = confCount > 0 ? confSum / confCount : 1;
        void handleTranscript(rawPrimary, finalConfidence, alternatives, targetMode);
      };
      recognition.onerror = (event) => {
        if (sessionSeq !== recognitionSessionSeqRef.current) return;
        hadError = true;
        voiceTargetRef.current = 'full';
        setVoiceTarget('full');
        const messages: Record<string, string> = {
          'not-allowed': 'Microphone permission is blocked. Allow microphone access in your browser settings.',
          'no-speech': currentLanguage.retry,
          'audio-capture': 'No microphone was found. Check your microphone and try again.',
          network: 'Speech recognition needs a network connection in this browser. You can type your locations instead.',
        };
        setError(messages[event.error] || currentLanguage.retry);
        setListening(false);
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }
        setStatus('Voice input unavailable');
      };
      recognition.onend = () => {
        if (sessionSeq !== recognitionSessionSeqRef.current) return;
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }
        setListening(false);
        if (!gotResult && !hadError) {
          voiceTargetRef.current = 'full';
          setVoiceTarget('full');
          setError(currentLanguage.retry);
          setStatus('Voice input unavailable');
          return;
        }
        setStatus((prev) => (prev.startsWith('Listening') ? 'Ready when you are' : prev));
      };
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
      setStatus(
        targetMode === 'destination'
          ? 'Listening for destination…'
          : targetMode === 'origin'
            ? 'Listening for origin…'
            : 'Listening…',
      );
    } catch {
      if (sessionSeq !== recognitionSessionSeqRef.current) return;
      voiceTargetRef.current = 'full';
      setVoiceTarget('full');
      setError('Could not start the microphone. Please check browser permission and try again.');
      setListening(false);
    }
  }

  function stopListening() {
    terminateActiveRecognition();
    voiceTargetRef.current = 'full';
    setVoiceTarget('full');
    setListening(false);
    setStatus('Ready when you are');
  }

  function handleMicClick() {
    if (listening) {
      stopListening();
    } else {
      startListening();
    }
  }

  function handleSwapStops() {
    stopAudioPlayback();
    setOrigin(destination);
    setOriginStopId(destinationStopId);
    setDestination(origin);
    setDestinationStopId(originStopId);
    setAmbiguousOrigin([]);
    setAmbiguousDest([]);
    setRecoveryMode(false);
  }

  function startJourney() {
    if (!activeRoute || activeRoute.stops.length < 2) return;
    cancelSimulationAnimation(false);
    activeJourneyRef.current = true;
    journeyCompletedRef.current = false;
    stopIndexRef.current = 0;
    setActiveJourney(true);
    setJourneyCompleted(false);
    setStopIndex(0);
    setStatus('Simulated journey in progress');
    emitSimulationSnapshot();
    const firstLeg = activeRoute.segments[0];
    const bus = firstLeg?.route_short_name || firstLeg?.line_name || '';
    const startName = activeRoute.stops[0] || origin;
    const nextName = activeRoute.stops[1];
    const startKn = cleanKannadaStopForSpeech(activeRoute.stops_kn?.[0], startName);
    const nextKn = cleanKannadaStopForSpeech(activeRoute.stops_kn?.[1], nextName);
    const busKn = formatBusNumberForKannadaSpeech(bus);
    const message =
      language === 'hi-IN'
        ? `आपकी सिम्युलेटेड यात्रा ${startName} से बस ${bus} में शुरू होती है। अगला स्टॉप ${nextName} है।`
        : language === 'kn-IN'
          ? `ಪ್ರಯಾಣ ${startKn} ನಿಂದ ಬಸ್ ${busKn} ನಲ್ಲಿ ಶುರುವಾಗುತ್ತದೆ. ಮುಂದಿನ ನಿಲ್ದಾಣ ${nextKn}.`
          : `Simulated journey starting at ${startName} on bus ${bus}. Next stop is ${nextName}.`;
    speak(message, language, voiceEnabled);
  }

  function announceArrivalAtStop(route: RouteOption, nextIdx: number) {
    const lang = languageRef.current;
    const vEnabled = voiceEnabledRef.current;
    const lastIdx = route.stops.length - 1;
    const destName = route.stops[lastIdx] || destStateRef.current.text;
    if (nextIdx >= lastIdx) {
      activeJourneyRef.current = false;
      journeyCompletedRef.current = true;
      setActiveJourney(false);
      setJourneyCompleted(true);
      setStatus('Simulated arrival at destination');
      const destKn = cleanKannadaStopForSpeech(route.stops_kn?.[lastIdx], destName);
      const message =
        lang === 'hi-IN'
          ? `आप ${destName} पहुँच गए हैं। आपकी यात्रा शुभ हो।`
          : lang === 'kn-IN'
            ? `ನೀವು ${destKn} ತಲುಪಿದ್ದೀರಿ. ನಿಮ್ಮ ಪ್ರಯಾಣ ಸುಖಕರವಾಗಿರಲಿ.`
            : `You have reached ${destName}. Have a safe journey.`;
      speak(message, lang, vEnabled, speechRateRef.current);
      return;
    }

    const currName = route.stops[nextIdx];
    const nextName = route.stops[nextIdx + 1];
    const currKn = cleanKannadaStopForSpeech(route.stops_kn?.[nextIdx], currName);
    const nextKn = cleanKannadaStopForSpeech(route.stops_kn?.[nextIdx + 1], nextName);
    const message =
      lang === 'hi-IN'
        ? `अगला स्टॉप ${nextName} है। आप अभी ${currName} पर हैं।`
        : lang === 'kn-IN'
          ? `ನೀವು ಈಗ ${currKn} ನಲ್ಲಿ ಇದ್ದೀರಿ. ಮುಂದಿನ ನಿಲ್ದಾಣ ${nextKn}.`
          : `Next stop: ${nextName}. Simulated position: ${currName}.`;
    speak(message, lang, vEnabled, speechRateRef.current);
  }

  function advanceStop() {
    const route = activeRouteRef.current;
    if (!route || !activeJourneyRef.current) return;
    if (animStateRef.current?.active) return;

    const current = stopIndexRef.current;
    const next = current + 1;
    if (next >= route.stops.length) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    if (prefersReducedMotion) {
      stopIndexRef.current = next;
      setStopIndex(next);
      emitSimulationSnapshot();
      announceArrivalAtStop(route, next);
      return;
    }

    const isWalking = isStepWalkingTransition(route, current);
    const durationMs = isWalking ? 650 : 900;
    const startTimeMs = performance.now();

    animStateRef.current = {
      active: true,
      fromStopIndex: current,
      toStopIndex: next,
      startTimeMs,
      durationMs,
      isWalking,
    };
    setIsAnimating(true);
    emitSimulationSnapshot();

    const stepFrame = (now: number) => {
      const anim = animStateRef.current;
      if (!anim || !anim.active || activeRouteRef.current?.id !== route.id) {
        rafIdRef.current = null;
        return;
      }
      const raw = (now - anim.startTimeMs) / anim.durationMs;
      if (raw < 1) {
        emitSimulationSnapshot();
        rafIdRef.current = window.requestAnimationFrame(stepFrame);
        return;
      }

      animStateRef.current = null;
      rafIdRef.current = null;
      stopIndexRef.current = anim.toStopIndex;
      setIsAnimating(false);
      setStopIndex(anim.toStopIndex);
      emitSimulationSnapshot();
      announceArrivalAtStop(route, anim.toStopIndex);
    };

    rafIdRef.current = window.requestAnimationFrame(stepFrame);
  }

  function useMissedStopFlow() {
    cancelSimulationAnimation(true);
    geometryAbortRef.current?.abort();
    setRouteGeometry(null);
    setGeometryStatus('idle');
    setMapExpanded(false);
    setRecoveryMode(true);
    setPendingConfirm(null);
    const uiMsg =
      language === 'hi-IN'
        ? 'अभी आप किस बस स्टॉप पर हैं, चुनें और फिर नया मार्ग खोजें।'
        : language === 'kn-IN'
          ? 'ನೀವು ಈಗ ಇರುವ ನಿಲ್ದಾಣವನ್ನು ಹುಡುಕಿ ಆಯ್ಕೆ ಮಾಡಿ, ನಂತರ ಮಾರ್ಗ ಹುಡುಕಿ.'
          : 'Search and select the stop where you are now, then choose Find recovery route.';
    setConfirmText(uiMsg);
    setOrigin('');
    setOriginStopId(null);
    setOriginSuggestions([]);
    setAmbiguousOrigin([]);
    setRoutes([]);
    setLastPlanResult(null);
    setError('');
    speak(
      language === 'en-IN'
        ? 'That is okay. Tell me where you are now, and I will find a scheduled route.'
        : uiMsg,
      language,
      voiceEnabled,
    );
  }

  function handleRunRecoverySearch(overrideStopName?: string) {
    const queryStop = (overrideStopName ?? origin).trim();
    if (!queryStop && !originStopId) return;
    if (overrideStopName) {
      setOrigin(overrideStopName);
      setOriginStopId(null);
      setRecoveryMode(true);
      void findRoute(overrideStopName, destination, true, null, destinationStopId);
    } else {
      void findRoute(origin, destination, true, originStopId, destinationStopId);
    }
  }

  function chooseRoute(index: number) {
    cancelSimulationAnimation(true);
    setSelectedRoute(index);
    const route = routes[index];
    if (route) {
      speak(buildRouteChoiceSpeech(route, language, recoveryMode), language, voiceEnabled);
    }
  }

  /** Called when the rider explicitly clicks a route card — selects AND opens the expanded map. */
  function chooseRouteAndOpen(index: number) {
    chooseRoute(index);
    openedViaCardRef.current = true;
    const targetMap = isMobileViewport ? mobileCardRefsRef.current : desktopCardRefsRef.current;
    modalReturnFocusRef.current = targetMap.get(index) ?? null;
    setMapExpanded(true);
  }

  function openExpandedMapFromPreview() {
    openedViaCardRef.current = false;
    modalReturnFocusRef.current = null;
    setMapExpanded(true);
  }

  function handleReset() {
    stopAudioPlayback();
    cancelSimulationAnimation(true);
    geometryAbortRef.current?.abort();
    setRouteGeometry(null);
    setGeometryStatus('idle');
    setMapExpanded(false);
    setOrigin('');
    setOriginStopId(null);
    setDestination('');
    setDestinationStopId(null);
    setOriginSuggestions([]);
    setDestSuggestions([]);
    setAmbiguousOrigin([]);
    setAmbiguousDest([]);
    setRoutes([]);
    setNearbyAlternatives([]);
    setLastPlanResult(null);
    setError('');
    setConfirmText('');
    setPendingConfirm(null);
    setHindiChoice(null);
    setVoiceBackendNote('');
    setNotice('');
    setScheduleNote('');
    setRecoveryMode(false);
    setTranscript('');
    departureTimeDirtyRef.current = false;
    setServiceDate(getBengaluruTodayIso());
    setDepartureTime(getBengaluruCurrentHHMM());
    setStatus('Ready when you are');
  }

  function handleRunShortcut(sc: VoiceDemoShortcut) {
    if (sc.id === 'silk-rec') {
      if (!destination.trim()) {
        setDestination('Electronic City');
        setDestinationStopId('5X5TGqzP');
      }
      setRecoveryMode(true);
      if (language === 'en-IN') {
        void handleTranscript('I missed my stop', 1);
      } else {
        setTranscript(sc.text[language]);
        setOrigin(sc.text[language]);
        setOriginStopId(null);
        void findRoute(sc.text[language], destination.trim() || 'Electronic City', true, null, destinationStopId || '5X5TGqzP');
      }
      return;
    }
    void handleTranscript(sc.text[language], 1);
  }

  function handleChooseHeardHindiStop() {
    if (!hindiChoice) return;
    const choice = hindiChoice;
    setHindiChoice(null);
    setConfirmText('');
    if (choice.field === 'single') {
      setDestination(choice.heardPhrase);
      setDestinationStopId(null);
      if (origin.trim() || originStopId) {
        void findRoute(origin, choice.heardPhrase, false, originStopId, null);
      } else {
        void searchStopsApi(choice.heardPhrase, 5).then((hits) => {
          if (hits.length > 0) setAmbiguousDest(hits);
        });
      }
      return;
    }
    void findRoute(origin, destination, choice.recovery, originStopId, destinationStopId);
  }

  function handleSwitchHindiChoiceToRr() {
    if (!hindiChoice) return;
    const choice = hindiChoice;
    setHindiChoice(null);
    setConfirmText('');
    if (choice.field === 'origin') {
      setOrigin(choice.rrQuery);
      setOriginStopId(null);
      if (destination.trim() || destinationStopId) {
        void findRoute(choice.rrQuery, destination, choice.recovery, null, destinationStopId);
      } else {
        void searchStopsApi(choice.rrQuery, 8).then((hits) => {
          if (hits.length > 0) setAmbiguousOrigin(hits);
        });
      }
      return;
    }
    setDestination(choice.rrQuery);
    setDestinationStopId(null);
    if (origin.trim() || originStopId) {
      void findRoute(origin, choice.rrQuery, choice.recovery, originStopId, null);
    } else {
      void searchStopsApi(choice.rrQuery, 8).then((hits) => {
        if (hits.length > 0) setAmbiguousDest(hits);
      });
    }
  }

  function handleSelectNearbyAlternative(alt: NearbyAlternative) {
    setOrigin(alt.alt_origin_stop.display_name);
    setOriginStopId(alt.alt_origin_stop.stop_id);
    setDestination(alt.alt_destination_stop.display_name);
    setDestinationStopId(alt.alt_destination_stop.stop_id);
    void findRoute(
      alt.alt_origin_stop.display_name,
      alt.alt_destination_stop.display_name,
      recoveryMode,
      alt.alt_origin_stop.stop_id,
      alt.alt_destination_stop.stop_id,
    );
  }

  function handleRetrySpeech() {
    const retryText = lastSpokenText || getActiveSummaryText(lastPlanResult, selectedRoute, recoveryMode);
    if (retryText) {
      speak(retryText, language, true);
    }
  }

  const headerStatusText = gtfsHealth?.gtfs_ready
    ? 'BMTC GTFS ready'
    : gtfsHealth
      ? 'Setup needed'
      : 'Connecting…';

  const currentSpokenSummary = getActiveSummaryText(lastPlanResult, selectedRoute, recoveryMode);

  const mobileViewProps = {
    mobileTab,
    onChangeMobileTab: setMobileTab,
    language,
    onChangeLanguage: handleLanguageSwitch,
    gtfsHealth,
    onOpenGtfsModal: () => setShowGtfsModal(true),
    origin,
    originStopId,
    destination,
    destinationStopId,
    serviceDate,
    onServiceDateChange: handleServiceDateChange,
    departureTime,
    onDepartureTimeChange: handleDepartureTimeChange,
    originFocused,
    destFocused,
    onOriginFocus: setOriginFocused,
    onDestFocus: setDestFocused,
    onOriginChange: (v: string) => {
      setOrigin(v);
      setOriginStopId(null);
      setAmbiguousOrigin([]);
    },
    onDestChange: (v: string) => {
      setDestination(v);
      setDestinationStopId(null);
      setAmbiguousDest([]);
    },
    originSuggestions,
    destSuggestions,
    onPickOriginSuggestion: (item: StopCandidate) => {
      setOrigin(item.display_name);
      setOriginStopId(item.stop_id);
      setOriginSuggestions([]);
      setOriginFocused(false);
      setAmbiguousOrigin([]);
    },
    onPickDestSuggestion: (item: StopCandidate) => {
      setDestination(item.display_name);
      setDestinationStopId(item.stop_id);
      setDestSuggestions([]);
      setDestFocused(false);
      setAmbiguousDest([]);
    },
    ambiguousOrigin,
    ambiguousDest,
    onPickAmbiguousOrigin: pickAmbiguousOrigin,
    onPickAmbiguousDest: pickAmbiguousDestination,
    onSwapStops: handleSwapStops,
    onFindRoute: () => void findRoute(origin, destination, recoveryMode, originStopId, destinationStopId),
    onReset: handleReset,
    loading,
    error,
    confirmText,
    pendingConfirm,
    onConfirmPending: () => {
      if (pendingConfirm === 'recovery') {
        void findRoute(origin, destination, true, originStopId, destinationStopId);
      } else {
        void findRoute();
      }
    },
    hindiChoicePrompt: hindiChoice ? { heardLabel: hindiChoice.heardLabel, rrLabel: hindiChoice.rrLabel } : null,
    onChooseHeardStop: handleChooseHeardHindiStop,
    onSwitchToRrNagar: handleSwitchHindiChoiceToRr,
    transcript,
    voiceBackendNote,
    onRetrySpeech: handleRetrySpeech,
    notice,
    routes,
    nearbyAlternatives,
    onSelectNearbyAlternative: handleSelectNearbyAlternative,
    selectedRoute,
    onSelectRoute: chooseRoute,
    onSelectRouteAndOpen: chooseRouteAndOpen,
    onRegisterCardRef: (idx: number, el: HTMLButtonElement | null) => {
      mobileCardRefsRef.current.set(idx, el);
    },
    onUseNowTime: () => {
      departureTimeDirtyRef.current = false;
      setDepartureTime(getBengaluruCurrentHHMM());
    },
    listeningTarget: voiceTarget,
    recoveryMode,
    onEnterRecovery: useMissedStopFlow,
    onExitRecovery: () => setRecoveryMode(false),
    onRunRecoveryStop: handleRunRecoverySearch,
    activeJourney,
    journeyCompleted,
    stopIndex,
    isAnimating,
    routeGeometry,
    geometryStatus,
    getSimulationSnapshot,
    subscribeSimulation,
    onOpenExpandedMap: openExpandedMapFromPreview,
    expandButtonRef: mobileExpandBtnRef,
    showMapPreview: isMobileViewport && !mapExpanded,
    onStartJourney: startJourney,
    onAdvanceStop: advanceStop,
    voiceState,
    listening,
    speaking,
    voiceEnabled,
    onToggleVoiceEnabled: () => {
      const next = !voiceEnabled;
      if (!next) stopAudioPlayback();
      setVoiceEnabled(next);
    },
    spokenScript: currentSpokenSummary,
    onMicClick: () => handleMicClick(),
    onRepeatDestinationMic: () => {
      if (listening && voiceTargetRef.current === 'destination') {
        stopListening();
      } else {
        startListening('destination');
      }
    },
    onSpeakGuide: () => speak(currentSpokenSummary, language, true),
    onStopSpeaking: stopAudioPlayback,
    onRunShortcut: handleRunShortcut,
  };

  return (
    <div className="app-shell">
      {/* NATIVE RESPONSIVE MOBILE EXPERIENCE (< 768px — NO FAKE BEZEL) */}
      <MobileCommuterView {...mobileViewProps} />

      {/* DESKTOP & TABLET TRANSIT STUDIO (>= 768px) */}
      <div className="desktop-shell" style={{ display: undefined, flex: 1, flexDirection: 'column' }}>
        <header className="civic-header">
          <div className="civic-header-inner">
            <a
              href="#top"
              className="brand-group"
              aria-label="NammaSafar home"
            >
              <span className="brand-emblem">
                <Bus size={21} color="#E05A2B" strokeWidth={2.3} />
                <span className="brand-emblem-star">✦</span>
              </span>
              <span>
                <span className="brand-title-row">
                  <strong className="brand-title">NammaSafar</strong>
                  <span className="brand-indic-chip">नम्मासफ़र · ನಮ್ಮಸಫರ್</span>
                </span>
                <p className="brand-tagline">{currentLanguage.brandTagline}</p>
              </span>
            </a>

            <div className="header-right-controls">
              <button
                type="button"
                onClick={() => setShowGtfsModal(true)}
                className="gtfs-pill-btn online-indicator"
              >
                <span className={gtfsHealth?.gtfs_ready ? 'status-dot-green' : 'status-dot-amber'} />
                <span>{currentLanguage.pilotBadge}</span>
                <span style={{ color: '#D8D3C8' }}>·</span>
                <span style={{ color: '#0F766E' }}>{headerStatusText}</span>
              </button>

              <div className="lang-pill-switch" role="group" aria-label="Header language shortcut">
                {LANGS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={`Set interface language ${item.native}`}
                    onClick={() => handleLanguageSwitch(item.id)}
                    className={language === item.id ? 'lang-pill-btn active' : 'lang-pill-btn'}
                    aria-pressed={language === item.id}
                  >
                    {item.native}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </header>

        <main id="top" className="studio-main">
          <div>
            <div className="studio-grid">
              {/* LEFT 5 COLUMNS: EDITORIAL HERO + MANUAL JOURNEY PLANNER */}
              <div className="studio-left-col">
                <div className="hero-block">
                  <div className="hero-eyebrow">
                    <Sparkles size={14} />
                    <span>{currentLanguage.heroEyebrow}</span>
                  </div>

                  <h1 className="hero-h1">
                    <span>{currentLanguage.heroTitleLine1} </span>
                    <span className="hero-accent">{currentLanguage.heroTitleAccent}</span>
                    <span style={{ display: 'block', marginTop: 4 }}>{currentLanguage.heroTitleLine3}</span>
                  </h1>

                  <p className="hero-subtitle">{currentLanguage.heroSubtitle}</p>

                  <div className="trust-badges">
                    <span className="trust-pill">
                      <ShieldCheck size={14} color="#0F766E" />
                      Community BMTC GTFS
                    </span>
                    <span className="trust-pill">
                      <Languages size={14} color="#E05A2B" />
                      English · हिन्दी · ಕನ್ನಡ
                    </span>
                    <span className="trust-pill" style={{ color: '#0F766E' }}>
                      <CheckCircle2 size={14} />
                      Missed-Stop Recovery
                    </span>
                  </div>
                </div>

                {/* TACTILE MANUAL JOURNEY PLANNER TICKET */}
                <section className="tactile-card" aria-label="Manual stop planner">
                  <div className="ticket-form-header">
                    <span className="font-mono-code" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', color: '#4A5056' }}>
                      {currentLanguage.orManualEntry}
                    </span>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="font-mono-code"
                      style={{
                        border: 0,
                        background: 'transparent',
                        borderRadius: 8,
                        padding: '4px 9px',
                        fontSize: 11,
                        fontWeight: 700,
                        color: '#787F87',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        cursor: 'pointer',
                      }}
                    >
                      <RotateCcw size={12} />
                      <span>Reset</span>
                    </button>
                  </div>

                  <div className="ticket-form-body journey-fields">
                    <div className="stops-pair-stack">
                      {/* Starting Point / Current Stop */}
                      <div className="autocomplete-field-wrap autocomplete-wrap">
                        <div className="stop-well">
                          <div className="stop-well-top">
                            <label htmlFor="desktop-origin-input" className="stop-well-label" style={{ color: recoveryMode ? '#D97706' : '#0F766E' }}>
                              ● {recoveryMode ? currentLanguage.currentStopLabel : currentLanguage.startingPoint}
                            </label>
                            {originStopId ? (
                              <span className="selected-id-pill">Selected</span>
                            ) : (
                              <span className="font-mono-code" style={{ fontSize: 10, color: '#787F87' }}>GTFS STOP</span>
                            )}
                          </div>
                          <div className="stop-input-row">
                            <input
                              id="desktop-origin-input"
                              className="stop-input"
                              value={origin}
                              onFocus={() => setOriginFocused(true)}
                              onBlur={() => window.setTimeout(() => setOriginFocused(false), 160)}
                              onChange={(e) => {
                                setOrigin(e.target.value);
                                setOriginStopId(null);
                                setAmbiguousOrigin([]);
                              }}
                              placeholder="e.g. Majestic, Indiranagar, Banashankari"
                            />
                          </div>
                        </div>

                        {originFocused && !originStopId && originSuggestions.length > 0 && (
                          <div className="suggestions-dropdown" role="listbox" aria-label="Starting stop suggestions">
                            {originSuggestions.map((item) => (
                              <button
                                key={item.stop_id}
                                type="button"
                                className="suggestion-item"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  setOrigin(item.display_name);
                                  setOriginStopId(item.stop_id);
                                  setOriginSuggestions([]);
                                  setOriginFocused(false);
                                  setAmbiguousOrigin([]);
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
                        onClick={handleSwapStops}
                        className="swap-fab"
                        aria-label="Swap starting point and destination"
                        title="Swap origin and destination"
                      >
                        <ArrowUpDown size={15} />
                      </button>

                      {/* Destination */}
                      <div className="autocomplete-field-wrap autocomplete-wrap">
                        <div className="stop-well dest">
                          <div className="stop-well-top">
                            <label htmlFor="desktop-dest-input" className="stop-well-label" style={{ color: '#E05A2B' }}>
                              ◎ {currentLanguage.destinationPoint}
                            </label>
                            {destinationStopId ? (
                              <span className="selected-id-pill">Selected</span>
                            ) : (
                              <span className="font-mono-code" style={{ fontSize: 10, color: '#787F87' }}>GTFS STOP</span>
                            )}
                          </div>
                          <div className="stop-input-row">
                            <MapPin size={15} color="#E05A2B" style={{ flexShrink: 0 }} />
                            <input
                              id="desktop-dest-input"
                              className="stop-input"
                              value={destination}
                              onFocus={() => setDestFocused(true)}
                              onBlur={() => window.setTimeout(() => setDestFocused(false), 160)}
                              onChange={(e) => {
                                setDestination(e.target.value);
                                setDestinationStopId(null);
                                setAmbiguousDest([]);
                              }}
                              placeholder="Where do you want to go?"
                            />
                            <button
                              type="button"
                              onClick={() => startListening('destination')}
                              title={
                                origin.trim()
                                  ? `Speak destination only (keep ${origin})`
                                  : 'Speak destination'
                              }
                              aria-label="Speak destination only"
                              style={{
                                border: 0,
                                background: listening && voiceTarget === 'destination' ? '#E05A2B' : 'transparent',
                                color: listening && voiceTarget === 'destination' ? '#FFFFFF' : '#E05A2B',
                                borderRadius: 8,
                                width: 28,
                                height: 28,
                                display: 'grid',
                                placeItems: 'center',
                                cursor: 'pointer',
                                flexShrink: 0,
                              }}
                            >
                              <Mic size={14} />
                            </button>
                          </div>
                        </div>

                        {destFocused && !destinationStopId && destSuggestions.length > 0 && (
                          <div className="suggestions-dropdown" role="listbox" aria-label="Destination stop suggestions">
                            {destSuggestions.map((item) => (
                              <button
                                key={item.stop_id}
                                type="button"
                                className="suggestion-item"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  setDestination(item.display_name);
                                  setDestinationStopId(item.stop_id);
                                  setDestSuggestions([]);
                                  setDestFocused(false);
                                  setAmbiguousDest([]);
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
                    </div>

                    {/* Service Date (IST) & Common Depart At Or After Time */}
                    <div className="date-schedule-grid">
                      <div className="date-well">
                        <label htmlFor="desktop-service-date">
                          <Calendar size={12} color="#E05A2B" />
                          <span>{currentLanguage.serviceDateLabel} (IST)</span>
                        </label>
                        <input
                          id="desktop-service-date"
                          type="date"
                          value={serviceDate}
                          onChange={(e) => handleServiceDateChange(e.target.value)}
                          aria-label="Service date"
                          className="date-input"
                        />
                      </div>

                      <div className="date-well">
                        <label htmlFor="desktop-departure-time" style={{ justifyContent: 'space-between', width: '100%' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Clock size={12} color="#0F766E" />
                            <span>{currentLanguage.departureTimeLabel}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              departureTimeDirtyRef.current = false;
                              setDepartureTime(getBengaluruCurrentHHMM());
                            }}
                            style={{ border: 0, background: 'transparent', padding: 0, fontSize: 10, fontWeight: 700, color: '#0F766E', cursor: 'pointer' }}
                          >
                            Now
                          </button>
                        </label>
                        <input
                          id="desktop-departure-time"
                          type="time"
                          value={departureTime}
                          onChange={(e) => handleDepartureTimeChange(e.target.value)}
                          aria-label="Depart at or after time"
                          className="date-input"
                        />
                      </div>
                    </div>

                    {/* Inline Ambiguous Stop Picker (409 AMBIGUOUS_STOP) */}
                    {(ambiguousOrigin.length > 0 || ambiguousDest.length > 0) && (
                      <div className="ambiguity-panel">
                        {ambiguousOrigin.length > 0 && (
                          <div className="ambiguity-group">
                            <p className="font-mono-code" style={{ margin: 0, fontSize: 10.5, fontWeight: 700, color: '#92400E' }}>
                              CHOOSE EXACT {recoveryMode ? 'CURRENT' : 'BOARDING'} STOP FOR “{origin}”
                            </p>
                            <div className="candidate-list">
                              {ambiguousOrigin.map((cand) => (
                                <button
                                  key={cand.stop_id}
                                  type="button"
                                  className="candidate-card"
                                  onClick={() => pickAmbiguousOrigin(cand)}
                                >
                                  <strong>{cand.stop_name}</strong>
                                  <small>{formatStopMeta(cand) || `Stop ID: ${cand.stop_id}`}</small>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {ambiguousDest.length > 0 && (
                          <div className="ambiguity-group">
                            <p className="font-mono-code" style={{ margin: 0, fontSize: 10.5, fontWeight: 700, color: '#92400E' }}>
                              CHOOSE EXACT DESTINATION STOP FOR “{destination}”
                            </p>
                            <div className="candidate-list">
                              {ambiguousDest.map((cand) => (
                                <button
                                  key={cand.stop_id}
                                  type="button"
                                  className="candidate-card"
                                  onClick={() => pickAmbiguousDestination(cand)}
                                >
                                  <strong>{cand.stop_name}</strong>
                                  <small>{formatStopMeta(cand) || `Stop ID: ${cand.stop_id}`}</small>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {error && (
                      <div className="error-banner">
                        <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                        <span>{error}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      className="cta-terracotta find-button"
                      disabled={loading || (!origin.trim() && !originStopId) || (!destination.trim() && !destinationStopId)}
                      onClick={() => void findRoute(origin, destination, recoveryMode, originStopId, destinationStopId)}
                      style={{ width: '100%', padding: '13px 16px', fontSize: 14 }}
                    >
                      <span>
                        {loading
                          ? 'Finding routes…'
                          : recoveryMode
                            ? 'Find recovery route'
                            : 'Find my bus route'}
                      </span>
                      <ArrowRight size={17} />
                    </button>

                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderRadius: 11, background: '#FAF8F4', padding: '9px 12px', fontSize: 12, color: '#4A5056' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <HelpCircle size={15} color="#0F766E" style={{ flexShrink: 0 }} />
                        <span>Speak slowly or choose exact stops from suggestions.</span>
                      </span>
                    </div>
                  </div>
                </section>
              </div>

              {/* RIGHT 7 COLUMNS: TALK TO NAMMASAFAR VOICE DECK + JOURNEY CARD & RECOVERY */}
              <div className="studio-right-col">
                {/* ACOUSTIC COMMAND DECK (LIVE SpeechRecognition + Kannada Neural TTS) */}
                <AcousticCommandDeck
                  language={language}
                  onChangeLanguage={handleLanguageSwitch}
                  voiceState={voiceState}
                  listening={listening}
                  speaking={speaking}
                  voiceEnabled={voiceEnabled}
                  onToggleVoiceEnabled={() => {
                    const nextEnabled = !voiceEnabled;
                    if (!nextEnabled) stopAudioPlayback();
                    setVoiceEnabled(nextEnabled);
                  }}
                  speechRate={speechRate}
                  onToggleSpeechRate={() => setSpeechRate((r) => (r < 0.9 ? 0.94 : 0.85))}
                  statusText={status}
                  origin={origin}
                  destination={destination}
                  hasRouteLoaded={routes.length > 0}
                  recoveryMode={recoveryMode}
                  spokenScript={currentSpokenSummary}
                  speechProgressIndex={speechProgressIndex}
                  transcript={transcript}
                  confirmText={confirmText}
                  pendingConfirm={pendingConfirm}
                  onConfirmPending={() => {
                    if (pendingConfirm === 'recovery') {
                      void findRoute(origin, destination, true, originStopId, destinationStopId);
                    } else {
                      void findRoute();
                    }
                  }}
                  hindiChoicePrompt={
                    hindiChoice ? { heardLabel: hindiChoice.heardLabel, rrLabel: hindiChoice.rrLabel } : null
                  }
                  onChooseHeardStop={handleChooseHeardHindiStop}
                  onSwitchToRrNagar={handleSwitchHindiChoiceToRr}
                  error={error}
                  voiceBackendNote={voiceBackendNote}
                  onRetrySpeech={handleRetrySpeech}
                  onMicClick={handleMicClick}
                  onRepeatDestinationMic={origin.trim() ? () => startListening('destination') : undefined}
                  onSpeakGuide={() => speak(currentSpokenSummary, language, true)}
                  onStopSpeaking={stopAudioPlayback}
                  onRunShortcut={handleRunShortcut}
                />

                <JourneySchematicCard
                  language={language}
                  routes={routes}
                  selectedRoute={selectedRoute}
                  onSelectRoute={chooseRoute}
                  onSelectRouteAndOpen={chooseRouteAndOpen}
                  onRegisterCardRef={(idx, el) => { desktopCardRefsRef.current.set(idx, el); }}
                  origin={origin}
                  destination={destination}
                  originStopId={originStopId}
                  destinationStopId={destinationStopId}
                  serviceDate={serviceDate}
                  recoveryMode={recoveryMode}
                  onEnterRecovery={useMissedStopFlow}
                  onExitRecovery={() => setRecoveryMode(false)}
                  onOriginChange={(val) => {
                    setOrigin(val);
                    setOriginStopId(null);
                    setAmbiguousOrigin([]);
                  }}
                  onOriginFocus={setOriginFocused}
                  originFocused={originFocused}
                  originSuggestions={originSuggestions}
                  onPickOriginSuggestion={(item) => {
                    setOrigin(item.display_name);
                    setOriginStopId(item.stop_id);
                    setOriginSuggestions([]);
                    setOriginFocused(false);
                    setAmbiguousOrigin([]);
                  }}
                  ambiguousOrigin={ambiguousOrigin}
                  onPickAmbiguousOrigin={pickAmbiguousOrigin}
                  onRunRecoverySearch={handleRunRecoverySearch}
                  onMicForRecovery={startListening}
                  activeJourney={activeJourney}
                  journeyCompleted={journeyCompleted}
                  stopIndex={stopIndex}
                  isAnimating={isAnimating}
                  routeGeometry={routeGeometry}
                  geometryStatus={geometryStatus}
                  getSimulationSnapshot={getSimulationSnapshot}
                  subscribeSimulation={subscribeSimulation}
                  onOpenExpandedMap={openExpandedMapFromPreview}
                  expandButtonRef={desktopExpandBtnRef}
                  showMapPreview={!isMobileViewport && !mapExpanded}
                  onStartJourney={startJourney}
                  onAdvanceStop={advanceStop}
                  spokenScript={currentSpokenSummary}
                  isSpeaking={speaking}
                  onSpeakGuide={() => speak(currentSpokenSummary, language, true)}
                  onStopSpeaking={stopAudioPlayback}
                  loading={loading}
                  error={error}
                  notice={notice}
                  scheduleNote={scheduleNote}
                  nearbyAlternatives={nearbyAlternatives}
                  onSelectNearbyAlternative={handleSelectNearbyAlternative}
                />
              </div>
            </div>

            {/* 3-STEP EXPLANATION STRIP */}
            <section className="steps-strip" aria-label="How NammaSafar works">
              {[
                { num: '01', title: currentLanguage.step1Title, desc: currentLanguage.step1Desc, color: '#E05A2B' },
                { num: '02', title: currentLanguage.step2Title, desc: currentLanguage.step2Desc, color: '#0F766E' },
                { num: '03', title: currentLanguage.step3Title, desc: currentLanguage.step3Desc, color: '#D97706' },
              ].map((step) => (
                <div key={step.num} className="tactile-card step-card">
                  <span className="step-num-badge" style={{ backgroundColor: step.color }}>{step.num}</span>
                  <div>
                    <h3 className="font-display" style={{ margin: 0, fontSize: 14.5, fontWeight: 700 }}>{step.title}</h3>
                    <p style={{ margin: '5px 0 0', fontSize: 12.5, lineHeight: 1.5, color: '#4A5056' }}>{step.desc}</p>
                  </div>
                </div>
              ))}
            </section>
          </div>
        </main>

        <footer className="civic-footer">
          <div className="civic-footer-inner">
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <strong style={{ color: '#111315' }}>© 2026 NammaSafar</strong>
              <span>·</span>
              <span>Independent commuter project using community BMTC GTFS data ({gtfsHealth?.licence || 'ODbL'})</span>
            </div>
            <div className="font-mono-code" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, fontSize: 11 }}>
              <button
                type="button"
                onClick={() => setShowGtfsModal(true)}
                style={{ border: 0, background: 'transparent', padding: 0, color: '#0F766E', fontWeight: 700, cursor: 'pointer' }}
              >
                Inspect GTFS Metadata
              </button>
              <span>·</span>
              <span>Not affiliated with BMTC · No live bus GPS</span>
            </div>
          </div>
        </footer>
      </div>

      {/* EXPANDED INTERACTIVE ROUTE MAP & JOURNEY SIMULATION DIALOG */}
      {activeRoute && routes.length > 0 && (() => {
        const activeCardMap = isMobileViewport ? mobileCardRefsRef.current : desktopCardRefsRef.current;
        if (openedViaCardRef.current) {
          modalReturnFocusRef.current = activeCardMap.get(selectedRoute) ?? null;
        }
        return (
        <ExpandedRouteMapModal
          isOpen={mapExpanded}
          onClose={() => setMapExpanded(false)}
          returnFocusRef={openedViaCardRef.current && modalReturnFocusRef.current ? modalReturnFocusRef : (isMobileViewport ? mobileExpandBtnRef : desktopExpandBtnRef)}
          isMobile={isMobileViewport}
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
          onStartJourney={startJourney}
          onAdvanceStop={advanceStop}
          onEnterRecovery={useMissedStopFlow}
          onRunRecoveryStop={handleRunRecoverySearch}
          isSpeaking={speaking}
          onSpeakGuide={() => speak(currentSpokenSummary, language, true)}
          onStopSpeaking={stopAudioPlayback}
        />
        );
      })()}

      {/* LIVE GTFS TRANSPARENCY MODAL */}
      {showGtfsModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="BMTC GTFS Metadata">
          <div className="modal-card">
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, borderBottom: '1px solid #E6E2D8', paddingBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ width: 38, height: 38, borderRadius: 11, background: '#0F766E', color: '#FFFFFF', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                  <Database size={18} />
                </span>
                <div>
                  <div className="font-mono-code" style={{ fontSize: 10, fontWeight: 700, color: '#0F766E' }}>
                    LIVE /api/health TELEMETRY
                  </div>
                  <h3 className="font-display" style={{ margin: '2px 0 0', fontSize: 18, fontWeight: 700 }}>
                    Community BMTC GTFS Feed ({gtfsHealth?.licence || 'ODbL'})
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGtfsModal(false)}
                aria-label="Close modal"
                style={{ border: 0, background: 'transparent', padding: 4, cursor: 'pointer', color: '#787F87' }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12.5, color: '#4A5056', lineHeight: 1.5 }}>
              <p style={{ margin: 0 }}>
                {(gtfsHealth?.data_notice ||
                  'Community-maintained static BMTC GTFS schedule data (ODbL). NammaSafar is independent and not affiliated with BMTC.'
                ).replace(/SafarSaathi/g, 'NammaSafar')}
              </p>

              <div className="font-mono-code" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, borderRadius: 12, background: '#F7F5F0', padding: 12, fontSize: 11 }}>
                <div>
                  <div style={{ fontSize: 9.5, color: '#787F87' }}>STATUS / MODE</div>
                  <strong style={{ color: '#0F766E' }}>{gtfsHealth?.gtfs_ready ? 'READY' : 'SETUP NEEDED'} ({gtfsHealth?.mode || 'unknown'})</strong>
                </div>
                <div>
                  <div style={{ fontSize: 9.5, color: '#787F87' }}>SERVICE WINDOW</div>
                  <strong style={{ color: '#111315' }}>
                    {gtfsHealth?.service_date_range?.start_date && gtfsHealth?.service_date_range?.end_date
                      ? `${gtfsHealth.service_date_range.start_date} .. ${gtfsHealth.service_date_range.end_date}`
                      : 'Unavailable'}
                  </strong>
                </div>
                <div>
                  <div style={{ fontSize: 9.5, color: '#787F87' }}>ROUTES / TRIPS</div>
                  <strong style={{ color: '#111315' }}>
                    {gtfsHealth?.counts ? `${gtfsHealth.counts.routes.toLocaleString()} routes · ${gtfsHealth.counts.trips.toLocaleString()} trips` : '—'}
                  </strong>
                </div>
                <div>
                  <div style={{ fontSize: 9.5, color: '#787F87' }}>STOPS / FARE RULES</div>
                  <strong style={{ color: '#111315' }}>
                    {gtfsHealth?.counts
                      ? `${(gtfsHealth.counts.boardable_stops ?? gtfsHealth.counts.stops).toLocaleString()} stops · ${(gtfsHealth.counts.fare_rules ?? 0).toLocaleString()} rules`
                      : '—'}
                  </strong>
                </div>
              </div>

              {gtfsHealth?.attributions && gtfsHealth.attributions.length > 0 && (
                <div style={{ fontSize: 11.5 }}>
                  <strong style={{ color: '#111315' }}>Feed Attributions:</strong>{' '}
                  {gtfsHealth.attributions.map((a) => a.organization_name).filter(Boolean).join(', ')}
                </div>
              )}

              {gtfsHealth?.zip_sha256 && (
                <div className="font-mono-code" style={{ fontSize: 10, color: '#787F87', wordBreak: 'break-all' }}>
                  SHA-256: {gtfsHealth.zip_sha256}
                </div>
              )}
            </div>

            <div style={{ marginTop: 18, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                onClick={() => setShowGtfsModal(false)}
                className="font-mono-code"
                style={{ border: 0, borderRadius: 10, background: '#14171A', color: '#FFFFFF', padding: '9px 16px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
