export type Language = 'en-IN' | 'hi-IN' | 'kn-IN';

export type VoiceState = 'idle' | 'listening' | 'parsing' | 'speaking';

export type DirectRouteHint = {
  bus_number: string;
  headsign?: string | null;
  departure_time?: string | null;
  arrival_time?: string | null;
  departures_on_date?: number;
  departures_from_time?: number;
  fare_display?: string | null;
};

export type StopCandidate = {
  stop_id: string;
  display_name: string;
  stop_name: string;
  kannada_name?: string | null;
  stop_code?: string | null;
  stop_desc?: string | null;
  platform_code?: string | null;
  parent_station?: string | null;
  stop_lat?: number | null;
  stop_lon?: number | null;
  trip_count: number;
  route_count: number;
  sample_routes: string[];
  sample_headsigns: string[];
  duplicate_name_count?: number;
  direct_routes_to_peer?: DirectRouteHint[];
  has_direct_to_peer?: boolean;
  has_any_direct_to_peer?: boolean;
  platform_hint?: string | null;
};

export type SegmentEndpoint = {
  stop_id: string;
  stop_name: string;
  stop_code?: string | null;
  stop_lat?: number | null;
  stop_lon?: number | null;
  zone_id?: string | null;
  kannada_name?: string | null;
};

export type RouteSegment = {
  line_id: string;
  line_name: string;
  route_short_name?: string;
  route_long_name?: string | null;
  headsign?: string | null;
  direction_id?: string | null;
  trip_id?: string | null;
  board_seq?: number | null;
  alight_seq?: number | null;
  boarding_stop?: SegmentEndpoint;
  alighting_stop?: SegmentEndpoint;
  stops: string[];
  stops_kn?: string[];
  stop_ids?: string[];
  stop_sequences?: number[];
  stop_coordinates?: Array<[number | null, number | null]>;
  intermediate_stops?: string[];
  stop_count?: number;
  sample_departure_time?: string | null;
  sample_arrival_time?: string | null;
  sample_departure_sec?: number | null;
  sample_arrival_sec?: number | null;
  ride_minutes?: number | null;
  departures_on_date?: number;
  departures_from_time?: number;
  depart_after_time?: string | null;
  trip_frequency_label?: string | null;
};

export type GeometryStopPoint = {
  stop_index: number;
  stop_id: string;
  stop_sequence: number;
  stop_name: string;
  kannada_name?: string | null;
  stop_code?: string | null;
  lat: number | null;
  lon: number | null;
  distance_along_leg_m: number;
};

export type RouteGeometryLeg = {
  leg_index: number;
  trip_id?: string | null;
  shape_id?: string | null;
  geometry_source: 'shape_dist_traveled' | 'shape_order_matched' | 'stop_fallback';
  is_approximate: boolean;
  total_distance_m: number;
  coordinates: Array<[number, number]>;
  cum_distances_m: number[];
  stops: GeometryStopPoint[];
};

export type RouteGeometryResponse = {
  route_id?: string | null;
  shapes_table_present?: boolean;
  shape_available: boolean;
  has_approximate_leg: boolean;
  bounds: [[number, number], [number, number]] | null;
  legs: RouteGeometryLeg[];
};

export type SimulationSnapshot = {
  activeJourney: boolean;
  journeyCompleted: boolean;
  stopIndex: number;
  isAnimating: boolean;
  fromStopIndex: number;
  toStopIndex: number;
  progress: number;
  isWalking: boolean;
};

export type TransferDetails = {
  from_stop_id: string;
  from_stop_name: string;
  from_stop_kn?: string;
  to_stop_id: string;
  to_stop_name: string;
  to_stop_kn?: string;
  min_transfer_time: number;
  scheduled_wait_minutes?: number | null;
  scheduled_wait_sec?: number | null;
  walk_meters?: number | null;
  same_stop: boolean;
};

export type NearbyAlternative = {
  alt_origin_stop: StopCandidate;
  alt_destination_stop: StopCandidate;
  origin_walk_meters: number;
  destination_walk_meters: number;
  total_walk_meters: number;
  walk_minutes?: number;
  walk_verified?: boolean;
  changed_side: 'origin' | 'destination' | 'both';
  relation: 'opposite_platform' | 'same_station' | 'nearby_stop';
  best_transfer_count: number;
  best_route_label: string;
  best_stop_count: number;
  best_fare_display?: string | null;
  best_departure_time?: string | null;
  best_arrival_time?: string | null;
  best_scheduled_duration_minutes?: number | null;
  best_departures_on_date?: number | null;
  note: string;
};

export type FareLeg = {
  leg_index: number;
  route_id: string;
  bus_number: string;
  service_class: string;
  service_class_key?: string;
  boarding_stop?: string;
  alighting_stop?: string;
  status: 'priced' | 'unavailable';
  amount_paise: number | null;
  amount_rupees: number | null;
  amount_display: string | null;
  currency: string;
  fare_id: string | null;
  is_estimate?: boolean;
  fare_stages?: number | null;
  estimated_km?: number | null;
  source: string | null;
  reason?: string | null;
};

export type RouteFare = {
  currency: string;
  status: 'priced' | 'partial' | 'unavailable';
  ticket_model: 'single_ticket' | 'single_transfer_ticket' | 'separate_tickets' | 'unavailable';
  total_paise: number | null;
  total_rupees: number | null;
  total_display: string | null;
  breakdown_display?: string | null;
  label: string;
  basis: string;
  matched_fare_ids: string[];
  is_estimate?: boolean;
  source?: string | null;
  is_recovery_remaining?: boolean;
  legs: FareLeg[];
};

export type RouteOption = {
  id: string;
  label: string;
  segments: RouteSegment[];
  stops: string[];
  stops_kn?: string[];
  transfer_count: number;
  transfer_stop?: string | null;
  transfer_stop_kn?: string | null;
  transfer_stop_id?: string | null;
  transfer_details?: TransferDetails | null;
  transfers?: TransferDetails[];
  stop_count: number;
  service_date?: string;
  departure_time?: string | null;
  arrival_time?: string | null;
  departure_sec?: number;
  arrival_sec?: number;
  depart_after_time?: string | null;
  pre_board_wait_minutes?: number;
  ride_minutes?: number;
  transfer_wait_minutes?: number;
  scheduled_duration_minutes?: number;
  total_elapsed_from_search_minutes?: number;
  walk_meters?: number;
  fare?: RouteFare;
};

export type PlanResponse = {
  origin: string;
  destination: string;
  origin_stop?: StopCandidate;
  destination_stop?: StopCandidate;
  service_date?: string;
  departure_time?: string;
  routes: RouteOption[];
  nearby_alternatives?: NearbyAlternative[];
  mode?: string;
  schedule_note?: string;
  notice?: string;
  current_stop?: string;
  current_stop_detail?: StopCandidate;
};

export type AttributionInfo = {
  attribution_id?: string | null;
  organization_name?: string | null;
  is_producer?: number;
  is_operator?: number;
  is_authority?: number;
  attribution_url?: string | null;
};

export type FeedInfoRow = {
  feed_publisher_name?: string | null;
  feed_publisher_url?: string | null;
  feed_lang?: string | null;
  feed_start_date?: string | null;
  feed_end_date?: string | null;
  feed_version?: string | null;
};

export type HealthResponse = {
  status: string;
  mode: string;
  gtfs_ready: boolean;
  fare_ready?: boolean;
  shape_ready?: boolean;
  agency?: string;
  agency_timezone?: string;
  counts?: {
    routes: number;
    stops: number;
    boardable_stops?: number;
    trips: number;
    patterns?: number;
    stop_times?: number;
    shapes?: number;
    shape_points?: number;
    fare_attributes?: number;
    fare_rules?: number;
  };
  service_date_range?: {
    start_date?: string | null;
    end_date?: string | null;
    feed_start_date?: string | null;
    feed_end_date?: string | null;
  };
  imported_at?: string | null;
  zip_sha256?: string | null;
  licence?: string | null;
  attributions?: AttributionInfo[];
  feed_info?: FeedInfoRow[];
  data_notice?: string;
  message?: string;
};

export type AmbiguousDetail = {
  code: 'AMBIGUOUS_STOP';
  message: string;
  resolved_origin?: StopCandidate | null;
  resolved_destination?: StopCandidate | null;
  origin_candidates?: StopCandidate[];
  destination_candidates?: StopCandidate[];
  service_date?: string | null;
  departure_time?: string | null;
};

export type SpeechRecognitionResultLike = { transcript: string; confidence?: number };
export type SpeechRecognitionEventLike = { results: ArrayLike<ArrayLike<SpeechRecognitionResultLike>> };
export type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};
export type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

export type VoiceDemoShortcut = {
  id: string;
  category: 'route' | 'recovery';
  text: Record<Language, string>;
  hint: string;
};

export const DEMO_VOICE_SHORTCUTS: VoiceDemoShortcut[] = [
  {
    id: 'maj-ec1',
    category: 'route',
    hint: 'Majestic -> Electronic City',
    text: {
      'en-IN': 'Majestic to Electronic City',
      'hi-IN': 'मुझे मैजेस्टिक से इलेक्ट्रॉनिक सिटी जाना है',
      'kn-IN': 'ಮೆಜೆಸ್ಟಿಕ್ನಿಂದ ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿಗೆ ಹೋಗಬೇಕು',
    },
  },
  {
    id: 'ec1-maj',
    category: 'route',
    hint: 'Electronic City -> Majestic',
    text: {
      'en-IN': 'Electronic City to Majestic',
      'hi-IN': 'इलेक्ट्रॉनिक सिटी से मैजेस्टिक जाना है',
      'kn-IN': 'ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿಯಿಂದ ಮೆಜೆಸ್ಟಿಕ್ಗೆ ಹೋಗಬೇಕು',
    },
  },
  {
    id: 'krm-kng',
    category: 'route',
    hint: 'Koramangala -> Kengeri',
    text: {
      'en-IN': 'Koramangala to Kengeri',
      'hi-IN': 'मुझे कोरमंगला से केंगेरी जाना है',
      'kn-IN': 'ಕೊರಮಂಗಲದಿಂದ ಕೆಂಗೇರಿಗೆ ಹೋಗಬೇಕು',
    },
  },
  {
    id: 'silk-rec',
    category: 'recovery',
    hint: 'Missed-stop recovery check',
    text: {
      'en-IN': 'I missed my stop',
      'hi-IN': 'सिल्क बोर्ड',
      'kn-IN': 'ಸಿಲ್ಕ್ ಬೋರ್ಡ್',
    },
  },
];

export type LanguageConfig = {
  id: Language;
  label: string;
  native: string;
  shortTag: string;
  greeting: string;
  ask: string;
  listening: string;
  retry: string;
  brandTagline: string;
  pilotBadge: string;
  heroEyebrow: string;
  heroTitleLine1: string;
  heroTitleAccent: string;
  heroTitleLine3: string;
  heroSubtitle: string;
  voiceHeader: string;
  voiceSubheader: string;
  voiceReady: string;
  voiceParsing: string;
  voiceSpeaking: string;
  tapToSpeak: string;
  orManualEntry: string;
  startingPoint: string;
  currentStopLabel: string;
  destinationPoint: string;
  serviceDateLabel: string;
  departureTimeLabel: string;
  findRouteCta: string;
  findRecoveryCta: string;
  resetBtn: string;
  speakInstructionsBtn: string;
  stopAudioBtn: string;
  missedStopCta: string;
  missedStopActiveTitle: string;
  step1Title: string;
  step1Desc: string;
  step2Title: string;
  step2Desc: string;
  step3Title: string;
  step3Desc: string;
};

export const LANGS: LanguageConfig[] = [
  {
    id: 'en-IN',
    label: 'English',
    native: 'English',
    shortTag: 'EN',
    greeting: 'Hi! Where would you like to go?',
    ask: 'Tell me your starting point and destination.',
    listening: 'I’m listening…',
    retry: 'Sorry, I couldn’t hear that clearly. Please try again.',
    brandTagline: 'Voice-First BMTC Journey Companion',
    pilotBadge: 'Bengaluru Pilot',
    heroEyebrow: 'TRAVEL BENGALURU, JUST BY SPEAKING',
    heroTitleLine1: 'Your city.',
    heroTitleAccent: 'Your language.',
    heroTitleLine3: 'Your journey.',
    heroSubtitle:
      'Tell NammaSafar where you need to go in English, Hindi, or Kannada. Get BMTC bus numbers, boarding stops, fares, and missed-stop recovery.',
    voiceHeader: 'Talk to NammaSafar',
    voiceSubheader: 'Tap the mic and say your stops, e.g. “Majestic to Electronic City”',
    voiceReady: 'Microphone ready · EN / HI / KN',
    voiceParsing: 'Matching BMTC stops & GTFS schedule…',
    voiceSpeaking: 'Reading route guidance aloud…',
    tapToSpeak: 'Start voice input',
    orManualEntry: 'OR ENTER YOUR JOURNEY',
    startingPoint: 'STARTING POINT',
    currentStopLabel: 'CURRENT STOP',
    destinationPoint: 'DESTINATION',
    serviceDateLabel: 'SERVICE DATE',
    departureTimeLabel: 'DEPART AT OR AFTER',
    findRouteCta: 'Find my bus route',
    findRecoveryCta: 'Find recovery route',
    resetBtn: 'Reset',
    speakInstructionsBtn: 'Hear Guide',
    stopAudioBtn: 'Stop Voice',
    missedStopCta: 'I missed my stop',
    missedStopActiveTitle: 'Missed-Stop Recovery Active',
    step1Title: 'Speak your destination',
    step1Desc: 'Say where you want to go in English, Hindi, or Kannada—no route numbers needed.',
    step2Title: 'Hear your bus & fare',
    step2Desc: 'Know which BMTC bus to board, exact stop platforms, transfer points, and estimated fare.',
    step3Title: 'Travel with confidence',
    step3Desc: 'Walk through scheduled stops and recover calmly if you miss one.',
  },
  {
    id: 'hi-IN',
    label: 'Hindi',
    native: 'हिन्दी',
    shortTag: 'हिं',
    greeting: 'नमस्ते! आप कहाँ जाना चाहते हैं?',
    ask: 'अपना शुरुआती स्थान और मंज़िल बताइए।',
    listening: 'मैं सुन रहा हूँ…',
    retry: 'माफ़ कीजिए, आवाज़ साफ़ नहीं आई। फिर से बोलिए।',
    brandTagline: 'आवाज़-आधारित बीएमटीसी यात्रा साथी',
    pilotBadge: 'बेंगलुरु पायलट',
    heroEyebrow: 'बोलकर करें बेंगलुरु में बस यात्रा',
    heroTitleLine1: 'आपका शहर।',
    heroTitleAccent: 'आपकी भाषा।',
    heroTitleLine3: 'आपका सफ़र।',
    heroSubtitle:
      'नम्मासफ़र को अंग्रेज़ी, हिन्दी या कन्नड़ में बताएं कि आपको कहाँ जाना है। सही बीएमटीसी बस नंबर, किराया, बदलाव और स्टॉप छूटने पर मदद पाएं।',
    voiceHeader: 'नम्मासफ़र से बात करें',
    voiceSubheader: 'माइक दबाएं और बोलें: “मुझे मैजेस्टिक से इलेक्ट्रॉनिक सिटी जाना है”',
    voiceReady: 'माइक तैयार है · EN / HI / KN',
    voiceParsing: 'BMTC स्टॉप और रूट खोजे जा रहे हैं…',
    voiceSpeaking: 'यात्रा निर्देश बोलकर सुनाए जा रहे हैं…',
    tapToSpeak: 'बोलने के लिए दबाएं',
    orManualEntry: 'या अपना सफ़र नीचे लिखें',
    startingPoint: 'शुरुआती बस स्टॉप',
    currentStopLabel: 'मौजूदा स्टॉप',
    destinationPoint: 'मंज़िल स्टॉप',
    serviceDateLabel: 'यात्रा की तारीख',
    departureTimeLabel: 'प्रस्थान समय (या उसके बाद)',
    findRouteCta: 'मेरा बस रूट खोजें',
    findRecoveryCta: 'नया मार्ग खोजें',
    resetBtn: 'रीसेट',
    speakInstructionsBtn: 'निर्देश सुनें',
    stopAudioBtn: 'आवाज़ रोकें',
    missedStopCta: 'I missed my stop',
    missedStopActiveTitle: 'स्टॉप छूटने पर नया मार्ग',
    step1Title: 'अपनी मंज़िल बोलें',
    step1Desc: 'बिना किसी जटिल रूट नंबर के अपनी भाषा में जगह का नाम बोलें।',
    step2Title: 'बस और किराया सुनें',
    step2Desc: 'कौन सी बस पकड़नी है, कहाँ बदलना है और अनुमानित किराया जानें।',
    step3Title: 'बेफ़िक्र होकर सफ़र करें',
    step3Desc: 'यदि स्टॉप छूट जाए तो मौजूदा स्टॉप से अगला निर्धारित मार्ग तुरंत पाएँ।',
  },
  {
    id: 'kn-IN',
    label: 'Kannada',
    native: 'ಕನ್ನಡ',
    shortTag: 'ಕ',
    greeting: 'ನಮಸ್ಕಾರ! ನೀವು ಎಲ್ಲಿಗೆ ಹೋಗಬೇಕು?',
    ask: 'ನಿಮ್ಮ ಪ್ರಾರಂಭದ ಸ್ಥಳ ಮತ್ತು ಗಮ್ಯಸ್ಥಾನವನ್ನು ಹೇಳಿ.',
    listening: 'ಕೇಳಿಸಿಕೊಳ್ಳುತ್ತಿದ್ದೇನೆ…',
    retry: 'ಕ್ಷಮಿಸಿ, ಸ್ಪಷ್ಟವಾಗಿ ಕೇಳಿಸಲಿಲ್ಲ. ಮತ್ತೊಮ್ಮೆ ಹೇಳಿ.',
    brandTagline: 'ಧ್ವನಿ-ಆಧಾರಿತ ಬಿಎಂಟಿಸಿ ಪ್ರಯಾಣದ ಒಡನಾಡಿ',
    pilotBadge: 'ಬೆಂಗಳೂರು ಪೈಲಟ್',
    heroEyebrow: 'ಮಾತನಾಡುವ ಮೂಲಕ ಬೆಂಗಳೂರಿನಲ್ಲಿ ಪ್ರಯಾಣಿಸಿ',
    heroTitleLine1: 'ನಿಮ್ಮ ನಗರ.',
    heroTitleAccent: 'ನಿಮ್ಮ ಭಾಷೆ.',
    heroTitleLine3: 'ನಿಮ್ಮ ಪ್ರಯಾಣ.',
    heroSubtitle:
      'ನೀವು ಎಲ್ಲಿಗೆ ಹೋಗಬೇಕೆಂದು ಇಂಗ್ಲಿಷ್, ಹಿಂದಿ ಅಥವಾ ಕನ್ನಡದಲ್ಲಿ ನಮ್ಮಸಫರ್‌ಗೆ ಹೇಳಿ. ಬಿಎಂಟಿಸಿ ಬಸ್ ಸಂಖ್ಯೆ, ನಿಲ್ದಾಣ, ದರ ಮತ್ತು ಸ್ಟಾಪ್ ತಪ್ಪಿದರೆ ಮರುಮಾರ್ಗ ಪಡೆಯಿರಿ.',
    voiceHeader: 'ನಮ್ಮಸಫರ್‌ನೊಂದಿಗೆ ಮಾತನಾಡಿ',
    voiceSubheader: 'ಮೈಕ್ ಒತ್ತಿ ಹೇಳಿ: “ಮೆಜೆಸ್ಟಿಕ್ನಿಂದ ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿಗೆ ಹೋಗಬೇಕು”',
    voiceReady: 'ಮೈಕ್ ಸಿದ್ಧವಾಗಿದೆ · EN / HI / KN',
    voiceParsing: 'ಬಿಎಂಟಿಸಿ ನಿಲ್ದಾಣ ಮತ್ತು ಮಾರ್ಗ ಹುಡುಕಲಾಗುತ್ತಿದೆ…',
    voiceSpeaking: 'ಪ್ರಯಾಣದ ಮಾಹಿತಿಯನ್ನು ಓದಲಾಗುತ್ತಿದೆ…',
    tapToSpeak: 'ಮಾತನಾಡಲು ಒತ್ತಿರಿ',
    orManualEntry: 'ಅಥವಾ ನಿಲ್ದಾಣಗಳನ್ನು ನಮೂದಿಸಿ',
    startingPoint: 'ಪ್ರಾರಂಭದ ನಿಲ್ದಾಣ',
    currentStopLabel: 'ಪ್ರಸ್ತುತ ನಿಲ್ದಾಣ',
    destinationPoint: 'ತಲುಪಬೇಕಾದ ನಿಲ್ದಾಣ',
    serviceDateLabel: 'ಪ್ರಯಾಣದ ದಿನಾಂಕ',
    departureTimeLabel: 'ಹೊರಡುವ ಸಮಯ (ನಂತರ)',
    findRouteCta: 'ನನ್ನ ಬಸ್ ಮಾರ್ಗ ಹುಡುಕಿ',
    findRecoveryCta: 'ಪುನರಾರಂಭ ಮಾರ್ಗ ಹುಡುಕಿ',
    resetBtn: 'Reset',
    speakInstructionsBtn: 'ಮಾರ್ಗ ಕೇಳಿ',
    stopAudioBtn: 'ಧ್ವನಿ ನಿಲ್ಲಿಸಿ',
    missedStopCta: 'I missed my stop',
    missedStopActiveTitle: 'ತಪ್ಪಿದ ನಿಲ್ದಾಣದ ಮರುಮಾರ್ಗ',
    step1Title: 'ನಿಮ್ಮ ಗಮ್ಯಸ್ಥಾನವನ್ನು ಹೇಳಿ',
    step1Desc: 'ಯಾವುದೇ ಗೊಂದಲವಿಲ್ಲದೆ ಕನ್ನಡ, ಹಿಂದಿ ಅಥವಾ ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿ ಸ್ಥಳ ಹೇಳಿ.',
    step2Title: 'ಬಸ್ ಸಂಖ್ಯೆ ಮತ್ತು ದರ ಕೇಳಿ',
    step2Desc: 'ಯಾವ ಬಸ್ ಹತ್ತಬೇಕು, ಬದಲಾವಣೆ ಸ್ಥಳ ಮತ್ತು ಅಂದಾಜು ದರವನ್ನು ತಿಳಿಯಿರಿ.',
    step3Title: 'ಧೈರ್ಯವಾಗಿ ಪ್ರಯಾಣಿಸಿ',
    step3Desc: 'ನಿಲ್ದಾಣ ತಪ್ಪಿದರೆ ನೀವು ಈಗ ಇರುವ ನಿಲ್ದಾಣದಿಂದ ಮುಂದಿನ ಮಾರ್ಗವನ್ನು ತಕ್ಷಣ ಪಡೆಯಿರಿ.',
  },
];

export function getLanguageConfig(lang: Language): LanguageConfig {
  return LANGS.find((item) => item.id === lang) || LANGS[0];
}
