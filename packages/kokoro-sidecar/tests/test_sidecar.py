import asyncio
import json
import sys
import threading
from types import SimpleNamespace

import numpy as np
import pytest
import websockets

from patch_kokoro_sidecar.sidecar import KokoroSidecar


def model_dir(tmp_path):
    (tmp_path / "config.json").write_text("{}")
    (tmp_path / "kokoro-v1_0.pth").write_bytes(b"x")
    (tmp_path / "voices").mkdir()
    return str(tmp_path)


class GatedEngine:
    """Yields one short segment per gate, so a test decides when each is 'synthesised'."""

    def __init__(self, count: int) -> None:
        self.gates = [threading.Event() for _ in range(count)]
        self.made = 0

    def segments(self, text, voice=None):
        for gate in self.gates:
            assert gate.wait(5), "segment gate never opened"
            self.made += 1
            yield np.full(100, 0.5, dtype=np.float32)


def test_cancel_stops_synthesis_between_segments(tmp_path):
    s = KokoroSidecar(model_dir(tmp_path))
    engine = GatedEngine(3)
    s._engine = engine

    async def run():
        async with websockets.serve(s._handle, "127.0.0.1", 0) as srv:
            port = srv.sockets[0].getsockname()[1]
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                await ws.send(json.dumps({"requestId": "r1", "text": "one. two. three."}))
                engine.gates[0].set()
                # The first segment streams before the rest is synthesised.
                first = await asyncio.wait_for(ws.recv(), 5)
                assert isinstance(first, bytes)
                # A barge-in: the sidecar must read this while the request is still running.
                await ws.send(json.dumps({"requestId": "r1", "cancel": True}))
                await asyncio.sleep(0.2)
                for gate in engine.gates[1:]:
                    gate.set()
                frames = []
                while True:
                    frame = await asyncio.wait_for(ws.recv(), 5)
                    if isinstance(frame, str) and json.loads(frame).get("end"):
                        return frames
                    frames.append(frame)

    frames = asyncio.run(run())
    assert engine.made <= 2
    assert all(not isinstance(f, bytes) for f in frames)


def test_requests_stream_in_order_and_in_full(tmp_path):
    s = KokoroSidecar(model_dir(tmp_path))
    engine = GatedEngine(2)
    for gate in engine.gates:
        gate.set()
    s._engine = engine

    async def run():
        async with websockets.serve(s._handle, "127.0.0.1", 0) as srv:
            port = srv.sockets[0].getsockname()[1]
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                await ws.send(json.dumps({"requestId": "a", "text": "first"}))
                await ws.send(json.dumps({"requestId": "b", "text": "second"}))
                seen = []
                ends = 0
                while ends < 2:
                    frame = await asyncio.wait_for(ws.recv(), 5)
                    if isinstance(frame, bytes):
                        seen.append(len(frame))
                    else:
                        msg = json.loads(frame)
                        assert "error" not in msg
                        seen.append(msg["requestId"])
                        ends += 1
                return seen

    # Binary frames carry no requestId, so one request's audio must never interleave with the next's.
    assert asyncio.run(run()) == [200, 200, "a", 200, 200, "b"]


def test_a_voice_is_one_of_the_installed_ones_never_a_path(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(load=lambda file, weights_only: file))
    s = KokoroSidecar(model_dir(tmp_path))
    (tmp_path / "a_elsewhere.pt").write_bytes(b"x")
    voice = "a/../../a_elsewhere"
    (tmp_path / "voices" / "a").mkdir()
    with pytest.raises(RuntimeError) as refused:
        s._engine._load_voice_pack(voice)
    assert str(refused.value) == f"Kokoro voice '{voice}' is not installed."
