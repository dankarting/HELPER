"""Text as a person reads it aloud in Hebrew, for the live call worker.

The same rules as src/speech-text.js (sayable), so a call says "שש וחצי בערב" and not "18:30", a phone number
digit by digit, "3 עד 5" and "תעודת זהות". src/speech-text-selftest.js runs both on the same lines and checks
they agree. SPEECH_WORDS=off keeps only the older rules (money, percent, full dates, a few abbreviations, emoji).
"""
import os
import re

HE_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"]
HOURS = ["שתים עשרה", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע", "עשר", "אחת עשרה"]
ONES = ["", "אחת", "שתיים", "שלוש", "ארבע", "חמש", "שש", "שבע", "שמונה", "תשע"]
TEENS = ["עשר", "אחת עשרה", "שתים עשרה", "שלוש עשרה", "ארבע עשרה", "חמש עשרה", "שש עשרה", "שבע עשרה", "שמונה עשרה", "תשע עשרה"]
TENS = ["", "", "עשרים", "שלושים", "ארבעים", "חמישים"]
PART_AFTER = re.compile(r'^\s*(?:בבוקר|בצהריים|אחר הצהריים|אחה["״]צ|בערב|בלילה)')
EMOJI = re.compile("[\U0001F000-\U0001FAFF☀-➿⬀-⯿️‍]")


def words_on() -> bool:
    return str(os.environ.get("SPEECH_WORDS") or "").lower() != "off"


def minute_words(m: int) -> str:
    if m < 10:
        return ONES[m]
    if m < 20:
        return TEENS[m - 10]
    return TENS[m // 10] + (f" ו{ONES[m % 10]}" if m % 10 else "")


def part_of_day(h: int) -> str:
    if h < 5:
        return "בלילה"
    if h < 12:
        return "בבוקר"
    if h < 15:
        return "בצהריים"
    if h < 18:
        return "אחר הצהריים"
    if h < 22:
        return "בערב"
    return "בלילה"


def clock_words(hh: str, mm: str, after: str = "") -> str:
    h, m = int(hh), int(mm)

    def name(x):
        return HOURS[x % 12]

    if m == 0:
        said = name(h)
    elif m == 15:
        said = f"{name(h)} ורבע"
    elif m == 30:
        said = f"{name(h)} וחצי"
    elif m == 45:
        said = f"רבע ל{name(h + 1)}"
    else:
        said = f"{name(h)} ו{minute_words(m)}"
    known = h >= 12 or h == 0 or len(hh) == 2
    if known and not PART_AFTER.match(after):
        return f"{said} {part_of_day(h + 1 if m == 45 else h)}"
    return said


def digits_aloud(*groups) -> str:
    return ", ".join(" ".join(g) for g in groups)


Q = '["״]'


def abbr(core: str, word: str):
    # Also after a one-letter prefix ("ורו"ח", "בת"א"), as Hebrew writes them.
    return (r"(?<![א-ת])([ובהלמכש]?)" + core + r"(?![א-ת])", r"\1" + word)


ABBREVIATIONS = [
    abbr("קמ" + Q + "ש", "קילומטר לשעה"),
    abbr("ק" + Q + "מ", "קילומטר"),
    abbr("ק" + Q + "ג", "קילו"),
    (r"(?<![א-ת])וכו['׳]", "וכולי"),
]
MORE_ABBREVIATIONS = [
    abbr("ת" + Q + "ז", "תעודת זהות"),
    abbr("עו" + Q + "ד", "עורך דין"),
    abbr("רו" + Q + "ח", "רואה חשבון"),
    abbr("בע" + Q + "מ", "בערבון מוגבל"),
    (r"(?<![א-ת])וכד['׳]", "וכדומה"),
    abbr("ביה" + Q + "ס", "בית הספר"),
    abbr("בי" + Q + "ס", "בית ספר"),
    abbr("ד" + Q + "ש", "דרישת שלום"),
    abbr("ת" + Q + "א", "תל אביב"),
    abbr("י-ם", "ירושלים"),
    abbr("ס" + Q + "מ", "סנטימטר"),
    abbr("מ" + Q + "ר", "מטר רבוע"),
    abbr("אחה" + Q + "צ", "אחר הצהריים"),
    abbr("לפנה" + Q + "צ", "לפני הצהריים"),
    abbr("ש" + Q + "ח", "שקלים"),
    abbr("אג['׳]", "אגורות"),
    (r"(?<![א-ת])נ\.ב\.", "נ ב"),
]


def sayable(text) -> str:
    t = str(text or "")
    more = words_on()
    if more:
        t = re.sub(r"\+972[-\s]?(5\d|7\d|[2-489])[-\s]?(\d{3})[-\s]?(\d{4})(?!\d)", lambda m: digits_aloud("0" + m[1], m[2], m[3]), t)
        t = re.sub(r"(?<![\d+])(0(?:5\d|7\d|[2-489]))-?(\d{3})-?(\d{4})(?!\d)", lambda m: digits_aloud(m[1], m[2], m[3]), t)
        t = re.sub(r"(\d),(?=\d{3}(?:,\d{3})*(?!\d))", r"\1", t)
    t = re.sub(r"₪\s?(\d+(?:[.,]\d+)*)", r"\1 שקל", t)
    t = re.sub(r'(\d)\s?(?:₪|ש"ח|ש״ח)', r"\1 שקל", t)
    t = re.sub(r"\$\s?(\d+(?:[.,]\d+)*)", r"\1 דולר", t)
    t = re.sub(r"€\s?(\d+(?:[.,]\d+)*)", r"\1 יורו", t)
    t = re.sub(r"(\d)\s?€", r"\1 יורו", t)
    t = re.sub(r"(\d)\s?%", r"\1 אחוז", t)
    t = re.sub(
        r"(?<![\d./])(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])[./](\d{4})(?![\d./]*\d)",
        lambda m: f"{int(m[1])} ב{HE_MONTHS[int(m[2]) - 1]} {m[3]}",
        t,
    )
    t = re.sub(r"(\d{1,2}:\d{2})\s?[-–]\s?(\d{1,2}:\d{2})", r"\1 עד \2", t)
    for pattern, word in ABBREVIATIONS:
        t = re.sub(pattern, word, t)
    if more:
        t = re.sub(
            r"(^|[\s(])((?:ב|עד |מ|ל|תאריך |יום [א-ת'׳]+,? )-?)(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])(?![\d./])",
            lambda m: f"{m[1]}{m[2]}{int(m[3])} ב{HE_MONTHS[int(m[4]) - 1]}",
            t,
        )
        t = re.sub(r"(^|\s)([בלמוהכש])-(?=\d{1,2}:\d{2})", r"\1\2", t)
        t = re.sub(r"(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])(?=(.{0,15}))", lambda m: clock_words(m[1], m[2], m[3]), t)
        t = re.sub(r" (בבוקר|בצהריים|אחר הצהריים|בערב|בלילה) עד ([^,.\d]{1,25}?) \1", r" עד \2 \1", t)
        t = re.sub(
            r"(?<![\d.\-])(\d+)\s?[-–]\s?(\d+)(?![\d.])",
            lambda m: f"{m[1]} עד {m[2]}" if int(m[2]) > int(m[1]) else m[0],
            t,
        )
        for pattern, word in MORE_ABBREVIATIONS:
            t = re.sub(pattern, word, t)
        t = re.sub(r"\s*(?:→|->|=>)\s*", " ואז ", t)
        t = re.sub(r"\s+&\s+", " ו", t)
        t = re.sub(r"(\d)\s*\+\s*(\d)", r"\1 ועוד \2", t)
        t = re.sub(r"\s+/\s+", " או ", t)
        t = re.sub(r"#(\d)", r"מספר \1", t)
    t = EMOJI.sub("", t)
    return re.sub(r"[ \t]{2,}", " ", t)


def speakable(text) -> str:
    """A line from the call's model, ready for the voice: no links or markup, numbers and times in words."""
    t = re.sub(r"https?://\S+", "קישור", str(text or ""))
    t = re.sub(r"[*_~`]", "", t)
    t = re.sub(r"^[•\-]\s*", "", t, flags=re.M)
    return " ".join(sayable(t).split()).strip()


if __name__ == "__main__":
    import json
    import sys

    lines = json.load(sys.stdin)
    print(json.dumps([sayable(x) for x in lines], ensure_ascii=False))
