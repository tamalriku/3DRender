from __future__ import annotations

import re
from dataclasses import dataclass

from config import MAX_SCRIPT_CHARS, MAX_SEGMENT_CHARS

STAGE_DIRECTIONS = re.compile(r"\[(?:pause|beat|laugh|sigh|breath|music|sfx|emphasis|whisper|shout)[^\]]*\]", re.I)
SPACE = re.compile(r"[ \t\u00a0]+")
PARAGRAPH = re.compile(r"\n\s*\n+")


@dataclass
class Segment:
    index: int
    text: str
    words: int
    estimated_seconds: float
    start: float
    end: float


def clean_script(text: str) -> str:
    if not isinstance(text, str):
        raise ValueError("Script text must be a string.")
    if len(text) > MAX_SCRIPT_CHARS:
        raise ValueError(f"Script must be no longer than {MAX_SCRIPT_CHARS:,} characters.")
    text = STAGE_DIRECTIONS.sub(" ", text.replace("\r\n", "\n").replace("\r", "\n"))
    lines = [SPACE.sub(" ", line).strip() for line in text.split("\n")]
    text = "\n".join(lines)
    text = re.sub(r"([,.!?;:])\1+", r"\1", text)
    text = re.sub(r"\s+([,.!?;:])", r"\1", text)
    text = PARAGRAPH.sub("\n\n", text).strip()
    return text


def segment_script(text: str, words_per_minute: int = 145, max_chars: int = MAX_SEGMENT_CHARS, silence_ms: int = 350) -> list[dict]:
    text = clean_script(text)
    if not text:
        return []
    if not 80 <= words_per_minute <= 260:
        raise ValueError("Speaking rate must be between 80 and 260 words per minute.")
    if not 80 <= max_chars <= MAX_SEGMENT_CHARS:
        raise ValueError(f"Segment size must be 80–{MAX_SEGMENT_CHARS} characters.")
    sentence_re = re.compile(r"(?<=[.!?…])\s+(?=[\"'“‘\[(]*[A-Z0-9\u00c0-\u024f])")
    parts = []
    for paragraph in text.split("\n\n"):
        sentences = sentence_re.split(paragraph.replace("\n", " "))
        current = ""
        for sentence in sentences:
            sentence = sentence.strip()
            if not sentence:
                continue
            if len(sentence) > max_chars:
                words = sentence.split()
                chunk = ""
                for word in words:
                    candidate = f"{chunk} {word}".strip()
                    if len(candidate) > max_chars and chunk:
                        parts.append(chunk)
                        chunk = word
                    else:
                        chunk = candidate
                if chunk:
                    if current:
                        parts.append(current)
                        current = ""
                    parts.append(chunk)
                continue
            candidate = f"{current} {sentence}".strip()
            if len(candidate) > max_chars and current:
                parts.append(current)
                current = sentence
            else:
                current = candidate
        if current:
            parts.append(current)
            current = ""
    cursor = 0.0
    segments = []
    for index, part in enumerate(parts):
        count = len(re.findall(r"\b[\w’'-]+\b", part))
        duration = count * 60 / words_per_minute
        start = cursor
        end = start + duration
        segments.append({"index": index, "text": part, "words": count,
                         "estimatedSeconds": round(duration, 2), "start": round(start, 2),
                         "end": round(end, 2)})
        cursor = end + silence_ms / 1000
    return segments


def script_stats(text: str, words_per_minute: int = 145) -> dict:
    clean = clean_script(text)
    words = len(re.findall(r"\b[\w’'-]+\b", clean))
    return {"characters": len(clean), "words": words,
            "estimatedSeconds": round(words * 60 / words_per_minute, 2)}


def to_srt(segments: list[dict], actual_durations: list[float] | None = None) -> str:
    def stamp(seconds: float) -> str:
        millis = max(0, round(seconds * 1000))
        hours, millis = divmod(millis, 3_600_000)
        minutes, millis = divmod(millis, 60_000)
        whole, millis = divmod(millis, 1000)
        return f"{hours:02}:{minutes:02}:{whole:02},{millis:03}"
    rows = []
    cursor = 0.0
    for i, segment in enumerate(segments):
        duration = actual_durations[i] if actual_durations and i < len(actual_durations) else float(segment.get("estimatedSeconds", 0))
        start = cursor
        end = start + max(0.1, duration)
        rows.extend((str(i + 1), f"{stamp(start)} --> {stamp(end)}", segment["text"], ""))
        cursor = end + 0.35
    return "\n".join(rows)
