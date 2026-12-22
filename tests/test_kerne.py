"""Rechen-Fäden: so viele, wie Kerne wirklich zugeteilt sind (nicht, wie viele der Rechner hat)."""
import os
import subprocess
import sys

import pytest

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, "..", "notenleser"))
import kerne


@pytest.mark.parametrize("dateien, erwartet", [
    ({"cpu.max": "200000 100000"}, 2),                                                          # cgroup 2
    ({"cpu.max": "150000 100000"}, 1.5),
    ({"cpu.max": "max 100000"}, None),
    ({"cpu/cpu.cfs_quota_us": "100000", "cpu/cpu.cfs_period_us": "100000"}, 1),                  # cgroup 1
    ({"cpu/cpu.cfs_quota_us": "-1", "cpu/cpu.cfs_period_us": "100000"}, None),
    ({}, None), ({"cpu.max": ""}, None),
])
def test_zuteilung(tmp_path, monkeypatch, dateien, erwartet):
    for name, inhalt in dateien.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(inhalt + "\n")
    monkeypatch.setattr(kerne.os, "sched_getaffinity", lambda _: set(range(8)), raising=False)
    assert kerne.zuteilung(str(tmp_path)) == erwartet
    assert kerne.anzahl(str(tmp_path)) == {None: 8, 1.5: 2}.get(erwartet, erwartet)


def test_modelle_bekommen_die_faeden():
    """In einem eigenen Prozess, weil onnxruntime dabei dauerhaft umgestellt wird."""
    pytest.importorskip("onnxruntime")
    pytest.importorskip("rapidocr")
    probe = f"""
import sys; sys.path.insert(0, {os.path.join(HIER, "..", "notenleser")!r})
import kerne, onnxruntime as ort
vorher = ort.InferenceSession
assert kerne.einstellen(n=10**6) == 10**6 and ort.InferenceSession is vorher      # eigener Rechner: unverändert
kerne.einstellen(n=2); kerne.einstellen(n=2)
from rapidocr import RapidOCR
import cv2, logging, numpy as np
logging.disable(logging.CRITICAL)
o = RapidOCR()
o(np.full((64, 64, 3), 255, np.uint8))                                          # lädt die Modelle
s = o.text_det.session.session
assert isinstance(s, vorher) and s.get_session_options().intra_op_num_threads == 2 and cv2.getNumThreads() == 2
wahl = ort.SessionOptions(); wahl.intra_op_num_threads = 1
assert ort.InferenceSession(s._model_path, wahl).get_session_options().intra_op_num_threads == 1
assert ort.InferenceSession(s._model_path, providers=["CPUExecutionProvider"]).get_session_options().intra_op_num_threads == 2
print("gut")
"""
    r = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True)
    assert r.stdout.strip().endswith("gut"), r.stdout + r.stderr
