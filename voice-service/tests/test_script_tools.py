import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from script_tools import clean_script, segment_script, to_srt


def test_clean_and_segment_script_deterministically():
    text = clean_script("Hello!!! [pause] there.\n\nAnd another sentence.")
    assert text == "Hello! there.\n\nAnd another sentence."
    segments = segment_script(text)
    assert [item["text"] for item in segments] == ["Hello! there.", "And another sentence."]
    assert segments[1]["start"] > segments[0]["end"]


def test_srt_has_valid_timestamps_and_text():
    result = to_srt([{"text": "Hello world", "estimatedSeconds": 1.2}], [1.5])
    assert "00:00:00,000 --> 00:00:01,500" in result
    assert "Hello world" in result
