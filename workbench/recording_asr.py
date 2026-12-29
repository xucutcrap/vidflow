"""Process entry point. Only this script imports the isolated ASR dependencies."""
import json
import os
from pathlib import Path
import sys
import wave

import numpy as np
from faster_whisper import WhisperModel
from huggingface_hub.errors import LocalEntryNotFoundError
from opencc import OpenCC


def main(audio, *, reference=False, progress=None):
    def report(seconds, total, count):
        if progress:
            temp = progress.with_suffix(".tmp")
            temp.write_text(json.dumps(dict(done=seconds, total=total, segments=count)))
            temp.replace(progress)

    local = Path(sys.prefix).parent / "asr-small"
    model_name = os.getenv("VIDEO_FACTORY_ASR_MODEL") or (str(local) if (local / "model.bin").is_file() else "small")
    language = os.getenv("VIDEO_FACTORY_ASR_LANGUAGE", "").strip() or None
    config = {"device": "cpu", "compute_type": "int8", "cpu_threads": 4}
    if reference:
        # This path is only used for an already installed model, never download
        # missing weights while supplementing a reference on the local machine.
        model_name = str(local)
    try:
        model = WhisperModel(model_name, local_files_only=True, **config)
    except LocalEntryNotFoundError:
        if reference:
            raise
        model = WhisperModel(model_name, **config)
    with wave.open(audio, "rb") as source:
        if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (16000, 1, 2):
            raise ValueError("ASR input must be 16 kHz, mono, signed 16-bit PCM.")
        samples = np.frombuffer(source.readframes(source.getnframes()), dtype="<i2").astype(np.float32) / 32768
    duration = len(samples) / 16000
    report(0, duration, 0)
    segments, info = model.transcribe(samples, language=language, word_timestamps=True, vad_filter=reference)
    result = []
    for index, segment in enumerate(segments, 1):
        result.append({"text": segment.text, "start": segment.start, "end": segment.end, "words": [
            {"id": f"{index}-{i}", "text": word.word, "begin_time": round(word.start * 1000),
             "end_time": round(word.end * 1000), "probability": word.probability}
            for i, word in enumerate(segment.words or (), 1)
        ]})
        report(min(duration, segment.end), duration, index)
    converter = OpenCC("t2s")
    simplified = [{**segment, "text": converter.convert(segment["text"]),
                   "words": [{**word, "text": converter.convert(word["text"])}
                                       for word in segment["words"]]} for segment in result]
    print(json.dumps({"config": {"engine": "faster-whisper", "model": model_name, "language": info.language,
                                "device": "cpu", "computeType": "int8", "vad": reference},
                      "segments": result, "simplifiedSegments": simplified}, ensure_ascii=False))


if __name__ == "__main__":
    progress = Path(sys.argv[sys.argv.index("--progress") + 1]) if "--progress" in sys.argv[2:] else None
    main(sys.argv[1], reference="--reference" in sys.argv[2:], progress=progress)
