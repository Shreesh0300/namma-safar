from __future__ import annotations

import math
import re
import sqlite3
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from typing import Optional

BACKEND_DIR = Path(__file__).resolve().parent.parent
DEFAULT_GTFS_DIR = BACKEND_DIR / "data" / "gtfs"
DEFAULT_ZIP_PATH = DEFAULT_GTFS_DIR / "bus.zip"
DEFAULT_DB_PATH = DEFAULT_GTFS_DIR / "bmtc.sqlite"

SOURCE_FEED_URL = "https://github.com/reclaimchennai/India_GTFS/raw/refs/heads/main/karnataka/bengaluru/bus.zip"
FALLBACK_FEED_URLS = (
    "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/karnataka/bengaluru/bus.zip",
    "https://maps.reclaim.city/gtfs/bengaluru.zip",
)
SOURCE_README_URL = "https://github.com/reclaimchennai/India_GTFS/blob/main/karnataka/README.md"
SOURCE_LICENCE = "ODbL"
DEFAULT_TIMEZONE = "Asia/Kolkata"

# Normalized query aliases preserving the original English/Hindi/Kannada prototype aliases
# and common Bengaluru commuter spelling variants.
STOP_ALIASES: dict[str, str] = {
    "majestic": "Kempegowda Bus Station(Majestic/KBS)",
    "kbs": "Kempegowda Bus Station(Majestic/KBS)",
    "kempegowda bus station": "Kempegowda Bus Station(Majestic/KBS)",
    "kempegowda bus stand": "Kempegowda Bus Station(Majestic/KBS)",
    "bmtc bus stand": "Kempegowda Bus Station(Majestic/KBS)",
    "city bus stand": "Kempegowda Bus Station(Majestic/KBS)",
    "मैजेस्टिक": "Kempegowda Bus Station(Majestic/KBS)",
    "केम्पेगौड़ा बस स्टेशन": "Kempegowda Bus Station(Majestic/KBS)",
    "ಮೆಜೆಸ್ಟಿಕ್": "Kempegowda Bus Station(Majestic/KBS)",
    "ಕೆಂಪೇಗೌಡ ಬಸ್ ನಿಲ್ದಾಣ": "Kempegowda Bus Station(Majestic/KBS)",
    "electronic city": "Electronic City",
    "electronic city phase 1": "Electronic City",
    "इलेक्ट्रॉनिक सिटी": "Electronic City",
    "ಎಲೆಕ್ಟ್ರಾನಿಕ್ ಸಿಟಿ": "Electronic City",
    "silk board": "Central Silk Board",
    "silk board junction": "Central Silk Board",
    "central silk board": "Central Silk Board",
    "सिल्क बोर्ड": "Central Silk Board",
    "ಸಿಲ್ಕ್ ಬೋರ್ಡ್": "Central Silk Board",
    "kr market": "KR Market",
    "k r market": "KR Market",
    "city market": "KR Market",
    "के आर मार्केट": "KR Market",
    "ಕೆ ಆರ್ ಮಾರ್ಕೆಟ್": "KR Market",
    "indiranagar": "Indiranagara",
    "इंदिरानगर": "Indiranagara",
    "ಇಂದಿರಾನಗರ": "Indiranagara",
    "whitefield": "White field Bus Stand",
    "white field": "White field Bus Stand",
    "व्हाइटफील्ड": "White field Bus Stand",
    "ವೈಟ್ ಫೀಲ್ಡ್": "White field Bus Stand",
    "ವೈಟ್ಫೀಲ್ಡ್": "White field Bus Stand",
    "ypr": "Yeshwanthapura Bus Station",
    "yeshwantpur": "Yeshwanthapura Bus Station",
    "yeshwanthpur": "Yeshwanthapura Bus Station",
    "yeshwanthapura": "Yeshwanthapura Bus Station",
    "kr puram": "CS-KR Puram Railway Station",
    "kr puram railway station": "CS-KR Puram Railway Station",
    "k r puram": "CS-KR Puram Railway Station",
    "केआर पुरम": "CS-KR Puram Railway Station",
    "के आर पुरम": "CS-KR Puram Railway Station",
    "ಕೆಆರ್ ಪುರಂ": "CS-KR Puram Railway Station",
    "ಕೆ ಆರ್ ಪುರಂ": "CS-KR Puram Railway Station",
    "mg road": "MG Road Metro Station",
    "m g road": "MG Road Metro Station",
    "एमजी रोड": "MG Road Metro Station",
    "ಎಂಜಿ ರೋಡ್": "MG Road Metro Station",
    "hebbal": "Hebbala",
    "हेब्बाल": "Hebbala",
    "हेब्बल": "Hebbala",
    "ಹೆಬ್ಬಾಳ": "Hebbala",
    "jayanagar": "Jayanagara",
    "जयनगर": "Jayanagara",
    "ಜಯನಗರ": "Jayanagara",
    "banashankari": "Banashankari Bus Station",
    "बनाशंकरी": "Banashankari Bus Station",
    "बनशंकरी": "Banashankari Bus Station",
    "बनसंकरी": "Banashankari Bus Station",
    "वनशंकरी": "Banashankari Bus Station",
    "ಬನಶಂಕರಿ": "Banashankari Bus Station",
    "shivajinagar": "Shivajinagara Bus Station",
    "शिवाजीनगर": "Shivajinagara Bus Station",
    "ಶಿವಾಜಿನಗರ": "Shivajinagara Bus Station",
    "ulsoor": "Halasuru",
    "madiwala": "Madivala",
    "मडीवाला": "Madivala",
    "ಮಡಿವಾಳ": "Madivala",
    "dairy circle": "Bengaluru Dairy Circle",
    "mantri square": "Mantri Mall",
    "manyata tech park": "Manyatha Tech Park",
    "manyata": "Manyatha Tech Park",
    "lalbagh": "Lalbagh Main Gate",
    "bellandur": "Bellanduru Gate SJP Road",
    "koramangala": "Koramangala",
    "कोरमंगला": "Koramangala",
    "ಕೊರಮಂಗಲ": "Koramangala",
    "ಕೋರಮಂಗಲ": "Koramangala",
    "yeshwanthpur": "Yeshwanthapura Bus Station",
    "यशवंतपुर": "Yeshwanthapura Bus Station",
    "ಯಶವಂತಪುರ": "Yeshwanthapura Bus Station",
    "marathahalli": "Marathahalli",
    "मराठाहल्ली": "Marathahalli",
    "मारतहल्ली": "Marathahalli",
    "ಮಾರತಹಳ್ಳಿ": "Marathahalli",
    "ಮಾರತ್ತಹಳ್ಳಿ": "Marathahalli",
    "mekhri circle": "Mekhri Circle",
    "मेखरी सर्कल": "Mekhri Circle",
    "ಮೆಖ್ರಿ ಸರ್ಕಲ್": "Mekhri Circle",
    "dwaraka nagara": "Dwaraka Nagara",
    "dwarka nagar": "Dwaraka Nagara",
    "द्वारका नगर": "Dwaraka Nagara",
    "दवारका नगर": "Dwaraka Nagara",
    "manasa nagara": "Manasa Nagara",
    "mansa nagar": "Manasa Nagara",
    "मनसा नगर": "Manasa Nagara",
    "मानसा नगर": "Manasa Nagara",
}

_PUNCT_RE = re.compile(r"[.,!?()\[\]{}:;\"'`~@#$%^&*+=/\\|-]+")
_SPACE_RE = re.compile(r"\s+")
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200d\ufeff]")

# Common Kannada-English suffix/spelling variations in BMTC stop names.
_WORD_EQUIVALENTS: dict[str, str] = {
    "whitefield": "white field",
    "yeshwantpur": "yeshwanthapura",
    "yeshwanthpur": "yeshwanthapura",
    "indiranagar": "indiranagara",
    "shivajinagar": "shivajinagara",
    "jayanagar": "jayanagara",
    "rajajinagar": "rajajinagara",
    "vijayanagar": "vijayanagara",
    "shantinagar": "shanthinagara",
    "shanthinagar": "shanthinagara",
    "hebbal": "hebbala",
    "bellandur": "bellanduru",
    "madiwala": "madivala",
    "ulsoor": "halasuru",
    "manyata": "manyatha",
    "kengeri": "kengeri",
    "marathalli": "marathahalli",
    "koramangla": "koramangala",
    "jpnagar": "jp nagara",
    "dwarka": "dwaraka",
    "mansa": "manasa",
    "vanashankari": "banashankari",
    "banasankari": "banashankari",
}


def normalize_text(value: Optional[str]) -> str:
    """Normalize text for case- and punctuation-insensitive matching while preserving Indic scripts."""
    if not value:
        return ""
    cleaned = _ZERO_WIDTH_RE.sub("", value)
    cleaned = _PUNCT_RE.sub(" ", cleaned)
    cleaned = _SPACE_RE.sub(" ", cleaned).strip().lower()
    return cleaned


def compact_text(value: Optional[str]) -> str:
    """Return normalized text with whitespace removed for spacing-insensitive matching."""
    return normalize_text(value).replace(" ", "")


_DEVANAGARI_RE = re.compile(r"[\u0900-\u097f]")
_KANNADA_RE = re.compile(r"[\u0c80-\u0cff]")

_INDIC_LOANWORDS: dict[str, str] = {
    "सिटी": "city",
    "स्टेशन": "station",
    "स्टैंड": "stand",
    "बस": "bus",
    "रोड": "road",
    "गेट": "gate",
    "सर्कल": "circle",
    "क्रॉस": "cross",
    "मेन": "main",
    "मार्केट": "market",
    "लेआउट": "layout",
    "पार्क": "park",
    "टेक": "tech",
    "मॉल": "mall",
    "मेट्रो": "metro",
    "ब्लॉक": "block",
    "फेज": "phase",
    "स्टेज": "stage",
    "ब्रिज": "bridge",
    "टेंपल": "temple",
    "कॉलेज": "college",
    "स्कूल": "school",
    "हॉस्पिटल": "hospital",
    "रेलवे": "railway",
    "स्टॉप": "stop",
    "नगर": "nagar",
    "नगरा": "nagara",
    "आर": "r",
    "आर्": "r",
    "आरआर": "rr",
    "राजराजेश्वरी": "rajarajeshwari",
    "राजा": "raja",
    "राज": "raj",
    "राजेश्वरी": "rajeshwari",
    "द्वारका": "dwaraka",
    "मनसा": "manasa",
    "पेट्रोल": "petrol",
    "बंक": "bunk",
    "पंप": "bunk",
    "मेडिकल": "medical",
    "मंदिर": "temple",
    "हिल्स": "hills",
    "रिसॉर्ट": "resort",
    "एयरपोर्ट": "airport",
    "बीटीएम": "btm",
    "एचएसआर": "hsr",
    "एमजी": "mg",
    "केआर": "kr",
    "केबीएस": "kbs",
    "जेपी": "jp",
    "ಸಿಟಿ": "city",
    "ಸ್ಟೇಷನ್": "station",
    "ಸ್ಟ್ಯಾಂಡ್": "stand",
    "ಬಸ್": "bus",
    "ನಿಲ್ದಾಣ": "bus station",
    "ರೋಡ್": "road",
    "ಗೇಟ್": "gate",
    "ಸರ್ಕಲ್": "circle",
    "ಕ್ರಾಸ್": "cross",
    "ಅಡ್ಡರಸ್ತೆ": "cross",
    "ಮಾರ್ಕೆಟ್": "market",
    "ಲೇಔಟ್": "layout",
    "ಪಾರ್ಕ್": "park",
    "ಟೆಕ್": "tech",
    "ಮಾಲ್": "mall",
    "ಮೆಟ್ರೋ": "metro",
    "ಬ್ಲಾಕ್": "block",
    "ಫೇಸ್": "phase",
    "ಸ್ಟೇಜ್": "stage",
    "ಬ್ರಿಡ್ಜ್": "bridge",
    "ಸೇತುವೆ": "bridge",
    "ಕಾಲೇಜ್": "college",
    "ಆಸ್ಪತ್ರೆ": "hospital",
    "ರೈಲ್ವೆ": "railway",
    "ನಗರ": "nagara",
    "ಆರ್": "r",
    "ಆರ್ಆರ್": "rr",
    "ರಾಜರಾಜೇಶ್ವರಿ": "rajarajeshwari",
    "ದ್ವಾರಕ": "dwaraka",
    "ಮಾನಸ": "manasa",
    "ಪೆಟ್ರೋಲ್": "petrol",
    "ಬಂಕ್": "bunk",
    "ಬಿಟಿಎಂ": "btm",
    "ಎಚ್‌ಎಸ್‌ಆರ್": "hsr",
    "ಎಚ್ಎಸ್ಆರ್": "hsr",
    "ಎಂಜಿ": "mg",
    "ಕೆಆರ್": "kr",
    "ಕೆಬಿಎಸ್": "kbs",
    "ಜೆಪಿ": "jp",
}

_DEVA_INDEP_VOWELS = {
    "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ऋ": "ri",
    "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au", "ऑ": "o", "ऍ": "e",
}
_DEVA_MATRAS = {
    "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri",
    "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ॉ": "o", "ॅ": "e",
}
_DEVA_CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "ळ": "l", "क़": "q", "ख़": "kh", "ग़": "g", "ज़": "z", "फ़": "f", "ड़": "d", "ढ़": "dh",
}
_KN_INDEP_VOWELS = {
    "ಅ": "a", "ಆ": "a", "ಇ": "i", "ಈ": "i", "ಉ": "u", "ಊ": "u", "ಋ": "ri",
    "ಎ": "e", "ಏ": "e", "ಐ": "ai", "ಒ": "o", "ಓ": "o", "ಔ": "au",
}
_KN_MATRAS = {
    "ಾ": "a", "ಿ": "i", "ೀ": "i", "ು": "u", "ೂ": "u", "ೃ": "ri",
    "ೆ": "e", "ೇ": "e", "ೈ": "ai", "ೊ": "o", "ೋ": "o", "ೌ": "au",
}
_KN_CONSONANTS = {
    "ಕ": "k", "ಖ": "kh", "ಗ": "g", "ಘ": "gh", "ಙ": "ng",
    "ಚ": "ch", "ಛ": "chh", "ಜ": "j", "ಝ": "jh", "ಞ": "ny",
    "ಟ": "t", "ಠ": "th", "ಡ": "d", "ಢ": "dh", "ಣ": "n",
    "ತ": "t", "ಥ": "th", "ದ": "d", "ಧ": "dh", "ನ": "n",
    "ಪ": "p", "ಫ": "ph", "ಬ": "b", "ಭ": "bh", "ಮ": "m",
    "ಯ": "y", "ರ": "r", "ಲ": "l", "ವ": "v", "ಶ": "sh", "ಷ": "sh", "ಸ": "s", "ಹ": "h", "ಳ": "l",
}


def _transliterate_indic_word(
    word: str,
    indep_vowels: dict[str, str],
    matras: dict[str, str],
    consonants: dict[str, str],
    halant: str,
    anusvara: str,
    labials: str,
    drop_final_schwa: bool,
) -> str:
    if word in _INDIC_LOANWORDS:
        return _INDIC_LOANWORDS[word]
    out: list[str] = []
    n = len(word)
    i = 0
    while i < n:
        ch = word[i]
        # Handle nukta combined consonants in Devanagari if present.
        if i + 1 < n and word[i + 1] == "\u093c" and (ch + "\u093c") in consonants:
            ch = ch + "\u093c"
            i += 1
        if ch in indep_vowels:
            out.append(indep_vowels[ch])
        elif ch in consonants:
            out.append(consonants[ch])
            nxt = word[i + 1] if i + 1 < n else ""
            if nxt == halant:
                i += 1
            elif nxt in matras:
                out.append(matras[nxt])
                i += 1
            else:
                if not (drop_final_schwa and i == n - 1):
                    out.append("a")
        elif ch == anusvara:
            nxt = word[i + 1] if i + 1 < n else ""
            if nxt == "" or nxt in labials:
                out.append("m")
            else:
                out.append("n")
        elif ch in ("ँ", "ಃ", "ः"):
            if ch == "ँ":
                out.append("n")
        elif ch.isascii() and ch.isalnum():
            out.append(ch.lower())
        i += 1
    result = "".join(out)
    # Common Bengaluru transliteration tweak: shv / sv -> shw / sw (e.g. Malleshwaram, Yeshwanthpur)
    result = result.replace("shva", "shwa").replace("shva", "shwa")
    return result


_MIXED_ASCII_INDIC_RE = re.compile(r"([a-z0-9])([\u0900-\u097f\u0c80-\u0cff])|([\u0900-\u097f\u0c80-\u0cff])([a-z0-9])")


def indic_to_latin(text: str) -> str:
    """Transliterate Devanagari or Kannada stop query text into normalized Latin search form."""
    norm = normalize_text(text)
    if not norm:
        return ""
    norm = _MIXED_ASCII_INDIC_RE.sub(
        lambda m: f"{m.group(1)} {m.group(2)}" if m.group(1) else f"{m.group(3)} {m.group(4)}",
        norm,
    )
    words_out: list[str] = []
    for word in norm.split():
        if _DEVANAGARI_RE.search(word):
            latin = _transliterate_indic_word(
                word, _DEVA_INDEP_VOWELS, _DEVA_MATRAS, _DEVA_CONSONANTS, "्", "ं", "पफबभम", drop_final_schwa=True
            )
            words_out.append(latin)
        elif _KANNADA_RE.search(word):
            latin = _transliterate_indic_word(
                word, _KN_INDEP_VOWELS, _KN_MATRAS, _KN_CONSONANTS, "್", "ಂ", "ಪಫಬಭಮ", drop_final_schwa=False
            )
            words_out.append(latin)
        else:
            words_out.append(word)
    return " ".join(w for w in words_out if w)


def _strip_indic_case_suffix(norm_query: str) -> str:
    """Strip common Kannada/Hindi case suffixes when attached to a spoken stop name."""
    cleaned = norm_query
    for sfx in ("ಯಿಂದ", "ನಿಂದ", "ದಿಂದ", "ಲ್ಲಿ", "ನಲ್ಲಿ", "ಗೆ", "ಕ್ಕೆ", "ವರೆಗೆ", "ತನಕ"):
        if cleaned.endswith(sfx) and len(cleaned) > len(sfx) + 1:
            return cleaned[: -len(sfx)].strip()
    tokens = cleaned.split()
    if len(tokens) >= 2 and tokens[-1] in ("से", "तक", "को", "में", "पर"):
        return " ".join(tokens[:-1]).strip()
    return cleaned


RR_LOCALITY_VARIANTS = frozenset(
    {
        "rr nagar",
        "rr nagara",
        "r r nagar",
        "r r nagara",
        "rajarajeshwari nagar",
        "rajarajeshwari nagara",
        "raja rajeshwari nagar",
        "raja rajeshwari nagara",
        "raj rajeshwari nagar",
        "raj rajeshwari nagara",
        "rajeshwari nagar",
        "rajeshwari nagara",
        "rajeshwarinagar",
        "rajeshwarinagara",
        "rajrajeshwari nagar",
        "rajrajeshwari nagara",
    }
)


def is_rr_locality_query(raw_query: str) -> bool:
    """Return True when the query is a locality-level request for RR / Rajarajeshwari Nagar."""
    norm = normalize_text(raw_query)
    if not norm:
        return False
    latin = indic_to_latin(_strip_indic_case_suffix(norm))
    collapsed = re.sub(r"\b([a-z])\s+([a-z])\b", r"\1\2", latin)
    return latin in RR_LOCALITY_VARIANTS or collapsed in RR_LOCALITY_VARIANTS


def expand_query_variants(raw_query: str) -> list[str]:
    """Generate ordered normalized query variants including aliases, transliteration, and spelling variations."""
    norm = normalize_text(raw_query)
    if not norm:
        return []

    variants: list[str] = []

    def add(candidate: str) -> None:
        c = normalize_text(candidate)
        if c and c not in variants:
            variants.append(c)

    def add_initial_variants(phrase: str) -> None:
        toks = phrase.split()
        merged: list[str] = []
        i = 0
        while i < len(toks):
            if len(toks[i]) == 1 and toks[i].isalpha() and i + 1 < len(toks) and len(toks[i + 1]) == 1 and toks[i + 1].isalpha():
                run = [toks[i]]
                i += 1
                while i < len(toks) and len(toks[i]) == 1 and toks[i].isalpha():
                    run.append(toks[i])
                    i += 1
                merged.append("".join(run))
            else:
                merged.append(toks[i])
                i += 1
        collapsed = " ".join(merged)
        if collapsed != phrase:
            add(collapsed)
            if collapsed.endswith("nagar") or " nagar " in f" {collapsed} ":
                add(collapsed.replace("nagar", "nagara"))
        if any(
            p in collapsed
            for p in (
                "rajarajeshwari nagar",
                "rajarajeshwari nagara",
                "rajrajeshwari nagar",
                "rajrajeshwari nagara",
                "raja rajeshwari nagar",
                "raja rajeshwari nagara",
                "raj rajeshwari nagar",
                "raj rajeshwari nagara",
                "rajeshwari nagar",
                "rajeshwari nagara",
            )
        ):
            add("rajarajeshwari")
            add("rajeshwarinagara")
            add("rr nagara")
            add("rr nagar")

    alias = STOP_ALIASES.get(norm)
    if alias:
        add(alias)
    add(norm)
    add_initial_variants(norm)

    # Preserve exact English variant sequence while adding Devanagari/Kannada support only for Indic queries.
    has_indic = bool(_DEVANAGARI_RE.search(norm) or _KANNADA_RE.search(norm))
    if has_indic:
        stemmed = _strip_indic_case_suffix(norm)
        if stemmed != norm:
            stemmed_alias = STOP_ALIASES.get(stemmed)
            if stemmed_alias:
                add(stemmed_alias)
            add(stemmed)
        for source_text in (norm, stemmed) if stemmed != norm else (norm,):
            latin = indic_to_latin(source_text)
            if latin:
                latin_alias = STOP_ALIASES.get(latin)
                if latin_alias:
                    add(latin_alias)
                add(latin)
                add_initial_variants(latin)
                # Try word-level spelling variants on transliterated text too (e.g. "jayanagar" -> "jayanagara").
                lat_tokens = latin.split()
                for tok_idx, tok in enumerate(lat_tokens):
                    if tok.endswith("nagar") or tok.endswith("pur"):
                        alt = list(lat_tokens)
                        alt[tok_idx] = tok + "a"
                        alt_joined = " ".join(alt)
                        add(alt_joined)
                        add_initial_variants(alt_joined)

    # Try word-level Bengaluru spelling variants (e.g. "indiranagar" -> "indiranagara").
    tokens = norm.split()
    replaced_tokens = [_WORD_EQUIVALENTS.get(tok, tok) for tok in tokens]
    if replaced_tokens != tokens:
        joined = " ".join(replaced_tokens)
        alias2 = STOP_ALIASES.get(joined)
        if alias2:
            add(alias2)
        add(joined)
        add_initial_variants(joined)

    # Also handle common suffix rules (e.g. "*nagar" -> "*nagara", "*pur" -> "*pura").
    suffix_tokens: list[str] = []
    for tok in replaced_tokens:
        if tok.endswith("nagar"):
            suffix_tokens.append(tok + "a")
        elif tok.endswith("pur"):
            suffix_tokens.append(tok + "a")
        else:
            suffix_tokens.append(tok)
    if suffix_tokens != replaced_tokens:
        joined_sfx = " ".join(suffix_tokens)
        add(joined_sfx)
        add_initial_variants(joined_sfx)

    return variants


def parse_gtfs_time_seconds(value: Optional[str]) -> Optional[int]:
    """Parse GTFS HH:MM:SS (including >= 24:00:00) into seconds since service midnight."""
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    parts = raw.split(":")
    if len(parts) != 3:
        raise ValueError(f"Invalid GTFS time value: {value!r}")
    hours, minutes, seconds = int(parts[0]), int(parts[1]), int(parts[2])
    if hours < 0 or not (0 <= minutes < 60) or not (0 <= seconds < 60):
        raise ValueError(f"Out-of-range GTFS time value: {value!r}")
    return hours * 3600 + minutes * 60 + seconds


def parse_departure_time_seconds(value: str) -> tuple[int, str]:
    """Parse commuter departure time (HH:MM or HH:MM:SS) into (seconds_since_midnight, HH:MM)."""
    raw = value.strip()
    parts = raw.split(":")
    if len(parts) not in (2, 3) or any(not p.isdigit() for p in parts):
        raise ValueError(f"Invalid departure_time '{value}'. Expected HH:MM or HH:MM:SS (24-hour).")
    hours = int(parts[0])
    minutes = int(parts[1])
    seconds = int(parts[2]) if len(parts) == 3 else 0
    if not (0 <= hours <= 35) or not (0 <= minutes < 60) or not (0 <= seconds < 60):
        raise ValueError(f"Out-of-range departure_time '{value}'. Expected valid 24-hour time.")
    total_sec = hours * 3600 + minutes * 60 + seconds
    return total_sec, f"{hours:02d}:{minutes:02d}"


def format_seconds_hhmm(seconds: Optional[int]) -> Optional[str]:
    """Format seconds since service midnight as HH:MM (preserving >= 24:00 for after-midnight trips)."""
    if seconds is None:
        return None
    hours = seconds // 3600
    minutes = (seconds % 3600) // 60
    return f"{hours:02d}:{minutes:02d}"


def parse_service_date(value: str) -> str:
    """Validate and normalize YYYY-MM-DD or YYYYMMDD date strings to YYYYMMDD."""
    cleaned = value.strip().replace("-", "")
    if len(cleaned) != 8 or not cleaned.isdigit():
        raise ValueError(f"Invalid service_date '{value}'. Expected YYYY-MM-DD or YYYYMMDD.")
    from datetime import datetime

    datetime.strptime(cleaned, "%Y%m%d")
    return cleaned


def format_iso_date(yyyymmdd: Optional[str]) -> Optional[str]:
    """Format YYYYMMDD as YYYY-MM-DD when valid."""
    if not yyyymmdd or len(yyyymmdd) != 8 or not yyyymmdd.isdigit():
        return yyyymmdd
    return f"{yyyymmdd[:4]}-{yyyymmdd[4:6]}-{yyyymmdd[6:8]}"


def parse_price_paise(value: Optional[str]) -> Optional[int]:
    """Parse a GTFS decimal price string into integer paise without float rounding."""
    if value is None:
        return None
    raw = value.strip()
    if not raw:
        return None
    paise = (Decimal(raw) * Decimal("100")).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    return int(paise)


def paise_to_rupees_decimal(paise: int) -> Decimal:
    """Convert integer paise to exact rupees Decimal."""
    return (Decimal(paise) / Decimal("100")).quantize(Decimal("0.01"))


def format_inr(paise: int) -> str:
    """Format integer paise as Indian Rupees without trailing .00 for whole rupees."""
    if paise % 100 == 0:
        return f"₹{paise // 100}"
    return f"₹{paise_to_rupees_decimal(paise):.2f}"


def haversine_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Compute great-circle distance in meters between two WGS84 coordinates."""
    radius = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * radius * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def open_sqlite(db_path: Path, read_only: bool = True) -> sqlite3.Connection:
    """Open a SQLite connection to the imported GTFS database."""
    if read_only:
        conn = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, check_same_thread=False)
    else:
        conn = sqlite3.connect(str(db_path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn
