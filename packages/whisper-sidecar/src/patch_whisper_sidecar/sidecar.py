"""faster-whisper STT WebSocket sidecar.

Model load is eager-validated (the model directory must exist) but the actual
weights load lazily on first request so the socket binds quickly.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading

import numpy as np

from .diarise import Diariser, resolve_model, sherpa_embedder

logger = logging.getLogger("patch_whisper_sidecar")

SAMPLE_RATE = 16_000


def _resolve_model_path(model_path: str | None) -> str:
    if not model_path:
        raise RuntimeError(
            "WHISPER_MODEL_PATH is not set. The faster-whisper sidecar requires the "
            "medium.en model directory on disk (NO SILENT FALLBACK)."
        )
    if not os.path.isdir(model_path):
        raise RuntimeError(
            f"WHISPER_MODEL_PATH does not point at a directory on disk: {model_path} "
            "(NO SILENT FALLBACK)."
        )
    # faster-whisper CTranslate2 layout ships a model.bin.
    if not os.path.isfile(os.path.join(model_path, "model.bin")):
        raise RuntimeError(
            f"WHISPER_MODEL_PATH missing model.bin (not a faster-whisper model dir?): "
            f"{model_path} (NO SILENT FALLBACK)."
        )
    return model_path


class _Engine:
    def __init__(self, model_path: str) -> None:
        self._model_path = model_path
        self._model = None

    def _ensure_loaded(self) -> None:
        if self._model is not None:
            return
        from faster_whisper import WhisperModel

        logger.info("loading faster-whisper model from %s", self._model_path)
        # int8 on CPU is the documented real-time config for medium.en.
        self._model = WhisperModel(self._model_path, device="cpu", compute_type="int8")
        logger.info("faster-whisper model ready")

    def transcribe(self, pcm: np.ndarray, prompt: str | None = None) -> str:
        self._ensure_loaded()
        assert self._model is not None
        audio = pcm.astype(np.float32) / 32768.0
        segments, _info = self._model.transcribe(
            audio, language="en", beam_size=1, initial_prompt=prompt or None
        )
        return "".join(seg.text for seg in segments).strip()

    def transcribe_segments(
        self, pcm: np.ndarray, prompt: str | None = None
    ) -> list[tuple[float, float, str]]:
        self._ensure_loaded()
        assert self._model is not None
        audio = pcm.astype(np.float32) / 32768.0
        segments, _info = self._model.transcribe(
            audio, language="en", beam_size=1, initial_prompt=prompt or None
        )
        return [(s.start, s.end, s.text.strip()) for s in segments if s.text.strip()]


class WhisperSidecar:
    def __init__(self, model_path: str | None = None, diariser: Diariser | None = None) -> None:
        resolved = _resolve_model_path(model_path or os.environ.get("WHISPER_MODEL_PATH"))
        self._engine = _Engine(resolved)
        self._diariser = diariser
        self._diarise_model = os.environ.get("DIARISE_MODEL_PATH")
        self._voiceprint = os.environ.get("VOICEPRINT_PATH")

    def _get_diariser(self) -> Diariser:
        if self._diariser is None:
            self._diariser = Diariser(
                sherpa_embedder(resolve_model(self._diarise_model)), self._voiceprint
            )
        return self._diariser

    def _enrol(self, pcm: np.ndarray) -> float:
        return self._get_diariser().enrol(pcm)

    def _diarised(self, session: str, pcm: np.ndarray, prompt: str | None = None) -> list[dict]:
        spans = self._engine.transcribe_segments(pcm, prompt)
        voices = self._get_diariser().label(session, pcm, [(a, b) for a, b, _ in spans])
        return [
            {"start": a, "end": b, "text": t, "voice": v} for (a, b, t), v in zip(spans, voices)
        ]

    async def warmup(self) -> None:
        await asyncio.to_thread(self._engine._ensure_loaded)

    async def _handle(self, websocket) -> None:  # noqa: ANN001
        pending: dict | None = None
        async for raw in websocket:
            if isinstance(raw, bytes):
                if pending is None:
                    logger.warning("whisper: binary frame with no pending request")
                    continue
                request_id = pending["requestId"]
                session = pending.get("diarise")
                prompt = pending.get("prompt")
                enrol = bool(pending.get("enrol"))
                pending = None
                pcm = np.frombuffer(raw, dtype="<i2")
                try:
                    if enrol:
                        seconds = await asyncio.to_thread(self._enrol, pcm)
                        await websocket.send(
                            json.dumps({"requestId": request_id, "enrolled": True, "seconds": seconds})
                        )
                        continue
                    if session:
                        segs = await asyncio.to_thread(self._diarised, str(session), pcm, prompt)
                        text = " ".join(s["text"] for s in segs)
                        await websocket.send(
                            json.dumps({"requestId": request_id, "text": text, "segments": segs})
                        )
                        continue
                    text = await asyncio.to_thread(self._engine.transcribe, pcm, prompt)
                    await websocket.send(json.dumps({"requestId": request_id, "text": text}))
                except Exception as exc:
                    logger.exception("whisper: transcription failed for %s", request_id)
                    await websocket.send(
                        json.dumps({"requestId": request_id, "error": str(exc)})
                    )
            else:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    logger.warning("whisper: dropping non-JSON text frame")
                    continue
                if "requestId" in msg:
                    pending = msg

    async def serve(self, path: str) -> None:
        import websockets

        logger.info("whisper sidecar listening on %s", path)
        async with websockets.unix_serve(self._handle, path, max_size=None):
            os.chmod(path, 0o600)
            await asyncio.Future()


def _exit_with_parent() -> None:
    """The host holds the other end of stdin: end of file means it is gone, however it went."""
    while os.read(0, 4096):
        pass
    os._exit(0)


def main() -> None:
    logging.basicConfig(
        level=os.environ.get("WHISPER_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    # A socket in the host's private run folder, never a port: another user could take one first.
    path = os.environ.get("WHISPER_SIDECAR_SOCKET")
    if not path:
        raise RuntimeError("WHISPER_SIDECAR_SOCKET is not set: the sidecar listens on a Unix socket")
    if os.environ.get("PATCH_SIDECAR_EXIT_ON_STDIN_EOF") == "1":
        threading.Thread(target=_exit_with_parent, daemon=True).start()
    sidecar = WhisperSidecar()
    asyncio.run(sidecar.serve(path))
