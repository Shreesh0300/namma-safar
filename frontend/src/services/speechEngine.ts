import {
  AmbiguousDetail,
  Language,
  NearbyAlternative,
  PlanResponse,
  RouteFare,
  RouteOption,
  SpeechRecognitionResultLike,
  SpeechWindow,
} from '../types/transit';

export const ROUTE_LOAD_FALLBACK_ERROR = 'Couldn’t load your route. Please try again.';

export class PlannerApiError extends Error {
  status: number;
  code?: string;
  nearbyAlternatives?: NearbyAlternative[];
  detail?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PlannerApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    const alts = detail?.nearby_alternatives;
    if (Array.isArray(alts)) {
      this.nearbyAlternatives = alts as NearbyAlternative[];
    }
  }
}

export function getSpeechConstructor() {
  if (typeof window === 'undefined') return undefined;
  const win = window as SpeechWindow;
  return win.SpeechRecognition || win.webkitSpeechRecognition;
}

export function findBrowserVoice(
  voices: SpeechSynthesisVoice[],
  language: Language,
): SpeechSynthesisVoice | undefined {
  if (language === 'kn-IN') {
    const exactKn = voices.find((item) => item.lang.toLowerCase() === 'kn-in');
    if (exactKn) return exactKn;
    const prefixKn = voices.find((item) => item.lang.toLowerCase().startsWith('kn'));
    if (prefixKn) return prefixKn;
    return voices.find((item) => /kannada|ಕನ್ನಡ/i.test(item.name));
  }
  return (
    voices.find((item) => item.lang.toLowerCase() === language.toLowerCase()) ||
    voices.find((item) => item.lang.toLowerCase().startsWith(language.slice(0, 2).toLowerCase()))
  );
}

const KN_LETTER_PHONETICS: Record<string, string> = {
  A: 'ಎ', B: 'ಬಿ', C: 'ಸಿ', D: 'ಡಿ', E: 'ಈ', F: 'ಎಫ್', G: 'ಜಿ', H: 'ಎಚ್', I: 'ಐ',
  J: 'ಜೆ', K: 'ಕೆ', L: 'ಎಲ್', M: 'ಎಂ', N: 'ಎನ್', O: 'ಓ', P: 'ಪಿ', Q: 'ಕ್ಯೂ', R: 'ಆರ್',
  S: 'ಎಸ್', T: 'ಟಿ', U: 'ಯು', V: 'ವಿ', W: 'ಡಬ್ಲ್ಯೂ', X: 'ಎಕ್ಸ್', Y: 'ವೈ', Z: 'ಝೆಡ್',
};

const KN_MONTHS = [
  'ಜನವರಿ', 'ಫೆಬ್ರವರಿ', 'ಮಾರ್ಚ್', 'ಏಪ್ರಿಲ್', 'ಮೇ', 'ಜೂನ್',
  'ಜುಲೈ', 'ಆಗಸ್ಟ್', 'ಸೆಪ್ಟೆಂಬರ್', 'ಅಕ್ಟೋಬರ್', 'ನವೆಂಬರ್', 'ಡಿಸೆಂಬರ್',
];

export function cleanKannadaStopForSpeech(knName?: string | null, enName?: string | null): string {
  const raw = (knName || enName || '').replace(/[\u200b-\u200d\ufeff]/g, '').trim();
  if (!raw) return '';
  // Convert "(ಮೆಜೆಸ್ಟಿಕ್/ಕೆಬಿಎಸ್)" -> ", ಮೆಜೆಸ್ಟಿಕ್" so TTS does not read punctuation or acronyms awkwardly.
  const withoutParens = raw.replace(/\(([^)]+)\)/g, (_m, inner: string) => {
    const firstPart = inner.split('/')[0]?.trim();
    if (!firstPart || /^[A-Z0-9\s-]{2,6}$/.test(firstPart)) return '';
    return `, ${firstPart}`;
  });
  return withoutParens.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim();
}

export function formatBusNumberForKannadaSpeech(busNumber: string): string {
  const trimmed = busNumber.trim();
  if (!trimmed) return '';
  // Drop trailing depot-to-depot codes like "KBS-HNK" after the main route number.
  const primary = trimmed.split(/\s+/)[0] || trimmed;
  const parts = primary
    .split(/(-|\d+)/)
    .map((p) => p.trim())
    .filter((p) => p && p !== '-');
  const spokenParts: string[] = [];
  for (const part of parts) {
    if (/^\d+$/.test(part)) {
      spokenParts.push(part);
    } else if (/^nice$/i.test(part)) {
      spokenParts.push('ನೈಸ್');
    } else if (/^[A-Za-z]+$/.test(part)) {
      for (const ch of part.toUpperCase()) {
        spokenParts.push(KN_LETTER_PHONETICS[ch] || ch);
      }
    } else {
      spokenParts.push(part);
    }
  }
  return spokenParts.join(' ');
}

export function formatDateForKannadaSpeech(isoDate?: string | null): string {
  if (!isoDate) return '';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  const year = match[1];
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const monthName = KN_MONTHS[monthIdx];
  return monthName ? `${day} ${monthName} ${year}` : isoDate;
}

function cleanSpokenSegment(value: string) {
  return value
    .trim()
    .replace(/^[.,!?।]+|[.,!?।]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingOriginIntent(value: string) {
  return value
    .replace(/^(?:i want to go from|i need a bus from|take me from|bus from|go from|starting from|from|मैं|मुझे|मुझे तो|मैं तो|ನಾನು|ನನಗೆ)\s+/iu, '')
    .trim();
}

function stripTrailingHindiIntent(value: string): string {
  let cur = cleanSpokenSegment(value);
  for (;;) {
    const next = cur
      .replace(
        /(?:\s+(?:के\s+लिए\s+(?:बस|bus)|के\s+लिए|(?:बस|bus)\s+(?:बताइए|बताओ)|जाना\s+चाहता\s+हूँ|जाना\s+चाहता\s+हूं|जाना\s+चाहती\s+हूँ|जाना\s+चाहती\s+हूं|जाना\s+चाहते\s+हैं|जाना\s+है|जाना|पहुँचना\s+है|पहुंचना\s+है|चलना\s+है|तक|बस|please|jaana\s+hai|jana\s+hai|tak))+$/iu,
        '',
      )
      .trim();
    if (next === cur) break;
    cur = cleanSpokenSegment(next);
  }
  return cur;
}

export function extractPlacesFromTranscript(transcript: string): { origin: string; destination: string } | null {
  const cleaned = cleanSpokenSegment(transcript);
  if (!cleaned) return null;

  // Hindi / Hinglish in spoken order: "(मुझे/मैं/mujhe) X से|se Y (तक/जाना है/...)"
  const hiCleaned = cleaned
    .replace(/^(?:(?:मुझे|मैं|हमें|हमको|कृपया|प्लीज़|mujhe|main|mein|humein|please)\s+)+/iu, '')
    .trim();
  const hiMatch = hiCleaned.match(/^(.+?)\s+(?:से|se)\s+(.+)$/iu);
  if (hiMatch) {
    const origin = cleanSpokenSegment(hiMatch[1]);
    const destination = stripTrailingHindiIntent(hiMatch[2]);
    if (origin && destination) return { origin, destination };
  }

  // English / mixed script in spoken order: "(from) X to|towards|till|tak Y"
  const preparedEn = stripLeadingOriginIntent(cleaned);
  const enMatch = preparedEn.match(
    /^(.+?)\s+(?:to|towards|till|until|tak|तक)\s+(.+?)(?:\s+(?:please|bus route|bus|route|jaana hai|jana hai|जाना है|जाना चाहता हूँ|जाना चाहता हूं|जाना चाहती हूँ|जाना चाहती हूं))?$/iu,
  );
  if (enMatch) {
    const origin = cleanSpokenSegment(stripLeadingOriginIntent(enMatch[1]));
    const destination = stripTrailingHindiIntent(cleanSpokenSegment(enMatch[2]));
    if (origin && destination) return { origin, destination };
  }

  // Kannada in spoken order: supports attached suffixes ("ಮೆಜೆಸ್ಟಿಕ್ನಿಂದ", "ಸಿಟಿಯಿಂದ", "ಸಿಟಿಗೆ") and spaced forms.
  const knCleaned = cleaned.replace(/^(?:(?:ನಾನು|ನನಗೆ|ನಾವು|ದಯವಿಟ್ಟು)\s+)+/u, '').trim();
  const knNoVerb = knCleaned
    .replace(/(?:\s+(?:ಹೋಗಬೇಕು|ಹೋಗ್ಬೇಕು|ಹೋಗ್ತೀನಿ|ಹೋಗುತ್ತೇನೆ|ಹೋಗೋಣ|ಬಸ್ ಬೇಕು|ಬಸ್ ಯಾವುದು|ಬಸ್|ಕಡೆಗೆ))+$/u, '')
    .trim();
  const knMatch = knNoVerb.match(/^(.+?)(?:\u200c?(?:ಯಿಂದ|ನಿಂದ|ದಿಂದ)|\s+(?:ಇಂದ|ನಿಂದ))\s+(.+?)$/u);
  if (knMatch) {
    const origin = cleanSpokenSegment(knMatch[1]);
    const rawDest = cleanSpokenSegment(knMatch[2])
      .replace(/\s+(?:ಗೆ|ಕ್ಕೆ|ಇಗೆ|ವರೆಗೆ|ತನಕ)$/u, '')
      .replace(/(?:\u200c?(?:ಗೆ|ಕ್ಕೆ|ವರೆಗೆ|ತನಕ))$/u, '');
    const destination = cleanSpokenSegment(rawDest);
    if (origin && destination) return { origin, destination };
  }

  return null;
}

export function extractSingleDestinationPhrase(transcript: string): string {
  const cleaned = cleanSpokenSegment(transcript)
    .replace(/^(?:i want to go to|take me to|go to|bus to|towards|to)\s+/i, '')
    .replace(/^(?:(?:मुझे|मैं|हमें|कृपया|ನಾನು|ನನಗೆ|ದಯವಿಟ್ಟು)\s+)+/u, '');
  const withoutHi = stripTrailingHindiIntent(cleaned);
  const withKnDative = withoutHi
    .replace(/\s+(?:ಗೆ|ಕ್ಕೆ|ಇಗೆ|ವರೆಗೆ|ತನಕ)$/u, '')
    .replace(/(?:\u200c?(?:ಕ್ಕೆ|ವರೆಗೆ|ತನಕ))$/u, '');
  if (/(?:ಹೋಗಬೇಕು|ಹೋಗ್ಬೇಕು|ಬಸ್)/u.test(transcript)) {
    return cleanSpokenSegment(withKnDative.replace(/(?:\u200c?ಗೆ)$/u, ''));
  }
  return cleanSpokenSegment(withKnDative);
}

export function extractRecoveryStopPhrase(transcript: string): string {
  return cleanSpokenSegment(
    cleanSpokenSegment(transcript)
      .replace(/^(?:(?:i am at|i'm at|currently at|at|मैं|मुझे|अभी|अब|ನಾನು|ನನಗೆ|ಈಗ)\s+)+/iu, '')
      .replace(/\s+(?:पर हूँ|पर हूं|में हूँ|में हूं|स्टॉप पर हूँ|स्टॉप पर हूं|हूँ|हूं|ನಲ್ಲಿ ಇದ್ದೇನೆ|ಅಲ್ಲಿ ಇದ್ದೇನೆ|ಇದ್ದೇನೆ)$/u, '')
      .replace(/(?:\u200c?(?:ನಲ್ಲಿ|ಲ್ಲಿ))$/u, ''),
  );
}

const HINDI_CONFUSABLE_NAGAR_RE = /(द्वारका\s*नगर|द्वारिका\s*नगर|dwarka\s*nagar|dwaraka\s*nagara|मनसा\s*नगर|मानसा\s*नगर|mansa\s*nagar|manasa\s*nagara)/i;
const RR_NAGAR_ALT_RE =
  /(आर\.?\s*आर\.?\s*नगर|आरआर\s*नगर|आर\s*आर\b|आरआर\b|राजराजेश्वरी|राजा\s*राजेश्वरी|\br\.?\s*r\.?\s*nagara?\b|\brr\s*nagara?\b|r\.?\s*r\.?\s*नगर|rr\s*नगर|आर\.?\s*आर\.?\s*nagar)/i;

export type HindiConfusableAnalysis = {
  field: 'origin' | 'destination' | 'single';
  heardPhrase: string;
  rrQuery: string;
  hasRrAlternative: boolean;
  competingPhrases: string[];
};

function normalizeAlternativePhraseCompare(phrase: string): string {
  return phrase
    .toLowerCase()
    .replace(/[.।,!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPhraseForField(
  transcript: string,
  field: 'origin' | 'destination' | 'single',
  recoveryMode: boolean,
): string {
  const pair = extractPlacesFromTranscript(transcript);
  if (pair) {
    return field === 'origin' ? pair.origin : pair.destination;
  }
  return recoveryMode ? extractRecoveryStopPhrase(transcript) : extractSingleDestinationPhrase(transcript);
}

export function analyzeHindiConfusableSpeech(
  primaryTranscript: string,
  confidence: number,
  alternatives: SpeechRecognitionResultLike[] | undefined,
  parsedPlaces: { origin: string; destination: string } | null,
  singlePhrase: string,
  recoveryMode: boolean,
): HindiConfusableAnalysis | null {
  const alts = alternatives || [];
  const hasRrAlternative = alts.some((alt, idx) => idx > 0 && RR_NAGAR_ALT_RE.test(alt.transcript || ''));

  const targetField: 'origin' | 'destination' | 'single' = parsedPlaces
    ? HINDI_CONFUSABLE_NAGAR_RE.test(parsedPlaces.origin)
      ? 'origin'
      : 'destination'
    : recoveryMode
      ? 'origin'
      : 'single';

  const primaryPhrase = parsedPlaces
    ? targetField === 'origin'
      ? parsedPlaces.origin
      : parsedPlaces.destination
    : cleanSpokenSegment(singlePhrase || primaryTranscript);

  const primaryNorm = normalizeAlternativePhraseCompare(primaryPhrase);
  const competing: string[] = [];
  const seenComp = new Set<string>([primaryNorm]);

  for (let i = 1; i < alts.length; i += 1) {
    const rawAlt = cleanSpokenSegment(alts[i]?.transcript || '');
    if (!rawAlt) continue;
    const extracted = extractPhraseForField(rawAlt, targetField, recoveryMode);
    const cand = cleanSpokenSegment(extracted || rawAlt);
    const norm = normalizeAlternativePhraseCompare(cand);
    if (!cand || seenComp.has(norm)) continue;
    seenComp.add(norm);
    competing.push(cand);
  }

  const hasCompetingAlternatives = competing.length > 0;
  // Preserve genuine high-confidence Dwarka Nagar / Mansa Nagar requests when no competing alternatives exist.
  if (!hasRrAlternative && !hasCompetingAlternatives && confidence >= 0.85) {
    return null;
  }

  if (parsedPlaces) {
    if (HINDI_CONFUSABLE_NAGAR_RE.test(parsedPlaces.destination)) {
      const rrChoice = competing.find((c) => RR_NAGAR_ALT_RE.test(c)) || 'आर आर नगर';
      return {
        field: 'destination',
        heardPhrase: parsedPlaces.destination,
        rrQuery: rrChoice,
        hasRrAlternative,
        competingPhrases: competing,
      };
    }
    if (HINDI_CONFUSABLE_NAGAR_RE.test(parsedPlaces.origin)) {
      const rrChoice = competing.find((c) => RR_NAGAR_ALT_RE.test(c)) || 'आर आर नगर';
      return {
        field: 'origin',
        heardPhrase: parsedPlaces.origin,
        rrQuery: rrChoice,
        hasRrAlternative,
        competingPhrases: competing,
      };
    }
  }

  if (HINDI_CONFUSABLE_NAGAR_RE.test(singlePhrase || primaryTranscript)) {
    const rrChoice = competing.find((c) => RR_NAGAR_ALT_RE.test(c)) || 'आर आर नगर';
    return {
      field: recoveryMode ? 'origin' : 'single',
      heardPhrase: singlePhrase || primaryTranscript,
      rrQuery: rrChoice,
      hasRrAlternative,
      competingPhrases: competing,
    };
  }

  // General Hindi competing-alternatives case (e.g. "आर आर नगर" vs "आरा नगर" / "द्वारका नगर" in alternatives).
  if (hasCompetingAlternatives && primaryPhrase) {
    const altRr = competing.find((c) => RR_NAGAR_ALT_RE.test(c));
    return {
      field: targetField,
      heardPhrase: primaryPhrase,
      rrQuery: altRr || competing[0],
      hasRrAlternative: Boolean(altRr) || RR_NAGAR_ALT_RE.test(primaryPhrase),
      competingPhrases: competing,
    };
  }

  return null;
}

export type ParsedRouteApiOutcome =
  | { kind: 'ok'; result: PlanResponse }
  | { kind: 'ambiguous'; detail: AmbiguousDetail };

export function parseRouteApiPayload(status: number, ok: boolean, bodyText: string): ParsedRouteApiOutcome {
  let data: unknown = null;
  if (bodyText.trim()) {
    try {
      data = JSON.parse(bodyText);
    } catch {
      throw new Error(ROUTE_LOAD_FALLBACK_ERROR);
    }
  }

  if (!data || typeof data !== 'object') {
    throw new Error(ROUTE_LOAD_FALLBACK_ERROR);
  }

  const record = data as Record<string, unknown>;
  const detail = record.detail;

  if (
    status === 409 &&
    detail &&
    typeof detail === 'object' &&
    (detail as { code?: unknown }).code === 'AMBIGUOUS_STOP'
  ) {
    return { kind: 'ambiguous', detail: detail as AmbiguousDetail };
  }

  if (!ok) {
    if (typeof detail === 'string' && detail.trim()) {
      throw new PlannerApiError(detail, status);
    }
    if (detail && typeof detail === 'object' && 'message' in detail) {
      const detailRec = detail as Record<string, unknown>;
      const msg = String(detailRec.message || '').trim();
      const code = typeof detailRec.code === 'string' ? detailRec.code : undefined;
      if (msg) throw new PlannerApiError(msg, status, code, detailRec);
    }
    if ('message' in record) {
      const msg = String(record.message || '').trim();
      if (msg) throw new PlannerApiError(msg, status);
    }
    throw new PlannerApiError(ROUTE_LOAD_FALLBACK_ERROR, status);
  }

  if (!Array.isArray(record.routes)) {
    throw new Error(ROUTE_LOAD_FALLBACK_ERROR);
  }
  return { kind: 'ok', result: data as PlanResponse };
}

export function formatKannadaRupeesForSpeech(fare: RouteFare): string {
  if (fare.total_paise != null) {
    const rupees = Math.floor(fare.total_paise / 100);
    const paise = fare.total_paise % 100;
    return paise > 0 ? `${rupees} ರೂಪಾಯಿ ${paise} ಪೈಸೆ` : `${rupees} ರೂಪಾಯಿ`;
  }
  return (fare.total_display || '').replace('₹', '') + ' ರೂಪಾಯಿ';
}

export function formatSpokenFare(fare: RouteFare | undefined, language: Language, isRecovery: boolean): string {
  const remaining = isRecovery || Boolean(fare?.is_recovery_remaining);
  if (fare?.status === 'priced' && fare.total_display) {
    if (language === 'hi-IN') {
      return remaining
        ? `आगे की यात्रा का अनुमानित किराया ${fare.total_display} है।`
        : `अनुमानित किराया ${fare.total_display} है।`;
    }
    if (language === 'kn-IN') {
      const amountText = formatKannadaRupeesForSpeech(fare);
      return remaining
        ? `ಮುಂದಿನ ಪ್ರಯಾಣದ ಅಂದಾಜು ದರ ${amountText}.`
        : `ಅಂದಾಜು ದರ ${amountText}.`;
    }
    return remaining
      ? `Estimated remaining fare is ${fare.total_display}.`
      : `Estimated fare is ${fare.total_display}.`;
  }
  if (fare?.status === 'partial' && fare.legs?.length) {
    if (language === 'hi-IN') {
      const parts = fare.legs.map((leg) =>
        leg.status === 'priced' && leg.amount_display
          ? `बस ${leg.bus_number} ${leg.amount_display}`
          : `बस ${leg.bus_number} का किराया अज्ञात`,
      );
      return `${parts.join(', ')}, कुल किराया उपलब्ध नहीं है।`;
    }
    if (language === 'kn-IN') {
      const parts = fare.legs.map((leg) => {
        const bKn = formatBusNumberForKannadaSpeech(leg.bus_number);
        if (leg.status === 'priced' && leg.amount_paise != null) {
          const rs = Math.floor(leg.amount_paise / 100);
          return `ಬಸ್ ${bKn} ದರ ${rs} ರೂಪಾಯಿ`;
        }
        return `ಬಸ್ ${bKn} ದರ ಲಭ್ಯವಿಲ್ಲ`;
      });
      return `${parts.join(', ')}, ಒಟ್ಟು ದರ ಲಭ್ಯವಿಲ್ಲ.`;
    }
    const parts = fare.legs.map((leg) =>
      leg.status === 'priced' && leg.amount_display
        ? `Bus ${leg.bus_number} ${leg.amount_display}`
        : `Bus ${leg.bus_number} fare unknown`,
    );
    return `${parts.join(', ')}, total unavailable.`;
  }
  if (language === 'hi-IN') return 'किराया उपलब्ध नहीं है।';
  if (language === 'kn-IN') return 'ದರದ ಮಾಹಿತಿ ಲಭ್ಯವಿಲ್ಲ.';
  return 'Fare information is unavailable.';
}

export function buildRouteSummarySpeech(
  result: PlanResponse,
  language: Language,
  isRecovery: boolean,
  routeIndex = 0,
): string {
  const route = result.routes[routeIndex] || result.routes[0];
  if (!route) return '';
  const legs = route.segments;
  const datePart = result.service_date ? ` for ${result.service_date}` : '';
  const fareSentence = formatSpokenFare(route.fare, language, isRecovery);

  if (language === 'kn-IN') {
    const originKn = cleanKannadaStopForSpeech(result.origin_stop?.kannada_name, result.origin);
    const destKn = cleanKannadaStopForSpeech(result.destination_stop?.kannada_name, result.destination);
    const knDate = formatDateForKannadaSpeech(result.service_date);
    const datePrefix = knDate ? `${knDate} ರಂದು, ` : '';
    if (route.transfer_count === 0) {
      const seg = legs[0];
      const busKn = formatBusNumberForKannadaSpeech(seg.route_short_name || seg.line_name);
      return `${datePrefix}${originKn} ನಿಂದ ${destKn} ಗೆ ಬಸ್ ${busKn} ಸಿಗುತ್ತದೆ. ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳಿವೆ. ${fareSentence}`;
    }
    if (route.transfer_count >= 2 && legs.length >= 3) {
      const bus1Kn = formatBusNumberForKannadaSpeech(legs[0]?.route_short_name || legs[0]?.line_name || '');
      const bus2Kn = formatBusNumberForKannadaSpeech(legs[1]?.route_short_name || legs[1]?.line_name || '');
      const bus3Kn = formatBusNumberForKannadaSpeech(legs[2]?.route_short_name || legs[2]?.line_name || '');
      const x1Kn = cleanKannadaStopForSpeech(
        route.transfers?.[0]?.from_stop_kn,
        route.transfers?.[0]?.from_stop_name || route.transfer_stop,
      );
      const x2Kn = cleanKannadaStopForSpeech(
        route.transfers?.[1]?.from_stop_kn,
        route.transfers?.[1]?.from_stop_name || route.transfer_stop,
      );
      return `${datePrefix}${originKn} ನಿಂದ ಬಸ್ ${bus1Kn} ಹತ್ತಿ, ${x1Kn} ನಲ್ಲಿ ಬಸ್ ${bus2Kn} ಗೆ ಬದಲಾಯಿಸಿ, ನಂತರ ${x2Kn} ನಲ್ಲಿ ಬಸ್ ${bus3Kn} ಹತ್ತಿ ${destKn} ತಲುಪಿ. ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳಿವೆ. ${fareSentence}`;
    }
    const bus1Kn = formatBusNumberForKannadaSpeech(legs[0]?.route_short_name || legs[0]?.line_name || '');
    const bus2Kn = formatBusNumberForKannadaSpeech(legs[1]?.route_short_name || legs[1]?.line_name || '');
    const xferKn = cleanKannadaStopForSpeech(route.transfer_stop_kn, route.transfer_stop);
    return `${datePrefix}${originKn} ನಿಂದ ಬಸ್ ${bus1Kn} ಹತ್ತಿ, ${xferKn} ನಲ್ಲಿ ಬಸ್ ${bus2Kn} ಗೆ ಬದಲಾಯಿಸಿ ${destKn} ತಲುಪಿ. ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳಿವೆ. ${fareSentence}`;
  }

  if (route.transfer_count === 0) {
    const seg = legs[0];
    const bus = seg.route_short_name || seg.line_name;
    const dirText = seg.headsign ? ` towards ${seg.headsign}` : '';
    if (language === 'hi-IN') {
      return `${result.service_date || ''} के लिए ${result.origin} से ${result.destination} तक बस ${bus}${seg.headsign ? `, ${seg.headsign} की ओर` : ''} मिली है। कुल ${route.stop_count} स्टॉप हैं। ${fareSentence}`;
    }
    return `Scheduled BMTC service${datePart}: take bus ${bus}${dirText} from ${result.origin} to ${result.destination}. It has ${route.stop_count} stops. ${fareSentence}`;
  }

  if (route.transfer_count >= 2 && legs.length >= 3) {
    const bus1 = legs[0]?.route_short_name || legs[0]?.line_name || '';
    const bus2 = legs[1]?.route_short_name || legs[1]?.line_name || '';
    const bus3 = legs[2]?.route_short_name || legs[2]?.line_name || '';
    const x1 = route.transfers?.[0]?.from_stop_name || route.transfer_stop || '';
    const x2 = route.transfers?.[1]?.from_stop_name || '';
    if (language === 'hi-IN') {
      return `${result.service_date || ''} के लिए ${result.origin} से बस ${bus1} लें, ${x1} पर बस ${bus2} बदलें, फिर ${x2} पर बस ${bus3} से ${result.destination} जाएँ। कुल ${route.stop_count} स्टॉप हैं। ${fareSentence}`;
    }
    return `Scheduled BMTC service${datePart}: take bus ${bus1} from ${result.origin}, change at ${x1} to bus ${bus2}, then change at ${x2} to bus ${bus3} for ${result.destination}. Total ${route.stop_count} stops. ${fareSentence}`;
  }

  const bus1 = legs[0]?.route_short_name || legs[0]?.line_name || '';
  const bus2 = legs[1]?.route_short_name || legs[1]?.line_name || '';
  if (language === 'hi-IN') {
    return `${result.service_date || ''} के लिए ${result.origin} से बस ${bus1} लें, ${route.transfer_stop} पर उतरकर बस ${bus2} से ${result.destination} जाएँ। कुल ${route.stop_count} स्टॉप हैं। ${fareSentence}`;
  }
  return `Scheduled BMTC service${datePart}: take bus ${bus1} from ${result.origin}, change at ${route.transfer_stop} to bus ${bus2} for ${result.destination}. Total ${route.stop_count} stops. ${fareSentence}`;
}

export function buildRouteChoiceSpeech(route: RouteOption, language: Language, isRecovery: boolean): string {
  const fareSentence = formatSpokenFare(route.fare, language, isRecovery);
  if (language === 'kn-IN') {
    if (route.transfer_count === 0) {
      const busKn = formatBusNumberForKannadaSpeech(route.segments[0]?.route_short_name || route.label);
      return `ಬಸ್ ${busKn} ಆಯ್ಕೆಯಾಗಿದೆ. ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳು, ಬದಲಾವಣೆ ಇಲ್ಲ. ${fareSentence}`;
    }
    if (route.transfer_count >= 2 && route.segments.length >= 3) {
      const bus1Kn = formatBusNumberForKannadaSpeech(route.segments[0]?.route_short_name || '');
      const bus2Kn = formatBusNumberForKannadaSpeech(route.segments[1]?.route_short_name || '');
      const bus3Kn = formatBusNumberForKannadaSpeech(route.segments[2]?.route_short_name || '');
      const x1Kn = cleanKannadaStopForSpeech(route.transfers?.[0]?.from_stop_kn, route.transfers?.[0]?.from_stop_name);
      const x2Kn = cleanKannadaStopForSpeech(route.transfers?.[1]?.from_stop_kn, route.transfers?.[1]?.from_stop_name);
      return `ಬಸ್ ${bus1Kn}, ಬಸ್ ${bus2Kn} ಮತ್ತು ಬಸ್ ${bus3Kn} ಆಯ್ಕೆಯಾಗಿದೆ. ${x1Kn} ಮತ್ತು ${x2Kn} ನಲ್ಲಿ 2 ಬದಲಾವಣೆಗಳು, ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳು. ${fareSentence}`;
    }
    const bus1Kn = formatBusNumberForKannadaSpeech(route.segments[0]?.route_short_name || '');
    const bus2Kn = formatBusNumberForKannadaSpeech(route.segments[1]?.route_short_name || '');
    const xferKn = cleanKannadaStopForSpeech(route.transfer_stop_kn, route.transfer_stop);
    return `ಬಸ್ ${bus1Kn} ಮತ್ತು ಬಸ್ ${bus2Kn} ಆಯ್ಕೆಯಾಗಿದೆ. ${xferKn} ನಲ್ಲಿ 1 ಬದಲಾವಣೆ, ಒಟ್ಟು ${route.stop_count} ನಿಲ್ದಾಣಗಳು. ${fareSentence}`;
  }
  if (language === 'hi-IN') {
    return `${route.label}। ${route.stop_count} स्टॉप और ${route.transfer_count} बदलाव। ${fareSentence}`;
  }
  return `${route.label}. ${route.stop_count} stops and ${route.transfer_count} ${route.transfer_count === 1 ? 'change' : 'changes'}. ${fareSentence}`;
}
