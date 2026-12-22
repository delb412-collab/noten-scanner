"""Einstellungen für die Rechenbibliotheken – vor onnxruntime, homr und rapidocr laden.

Rechen-Fäden passend zu den Kernen, die dieser Prozess wirklich benutzen darf:

onnxruntime startet von sich aus einen Faden je Prozessorkern des Rechners. Hat ein Container weniger Kerne
zugeteilt (Cloud Run: 2), bremsen sich die Fäden gegenseitig aus: gemessen 25 bis 37 statt 20 Sekunden je Seite.

Keine Nutzungsdaten an Microsoft: onnxruntime schickt sonst welche (siehe Privacy.md im Paket).
"""
import math
import os

os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")


def zuteilung(ordner="/sys/fs/cgroup"):
    """Rechenleistung, die der Container zugeteilt bekommt, in Kernen (None: unbegrenzt oder unbekannt)."""
    def lesen(name):
        with open(os.path.join(ordner, name)) as f:
            return f.read().split()
    try:
        menge, zeitraum = lesen("cpu.max")                          # cgroup 2: „200000 100000“ oder „max 100000“
    except (OSError, ValueError):
        try:
            (menge,), (zeitraum,) = lesen("cpu/cpu.cfs_quota_us"), lesen("cpu/cpu.cfs_period_us")   # cgroup 1
        except (OSError, ValueError):
            return None
    return None if menge in ("max", "-1") else int(menge) / int(zeitraum)


def anzahl(ordner="/sys/fs/cgroup"):
    kerne = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
    grenze = zuteilung(ordner)
    return max(1, min(kerne, math.ceil(grenze))) if grenze else kerne


def einstellen(n=None):
    """onnxruntime und OpenCV auf die verfügbaren Kerne einstellen – vor dem Laden von homr aufrufen. Auf einem
    eigenen Rechner ohne Begrenzung bleibt es bei der Vorgabe von onnxruntime (ein Faden je echtem Kern)."""
    n = n or anzahl()
    if n > 2 and n >= (os.cpu_count() or 1):
        return n
    import cv2
    import onnxruntime as ort
    cv2.setNumThreads(n)
    if not hasattr(ort.InferenceSession, "faeden"):
        class Sitzung(ort.InferenceSession):
            faeden = n

            def __init__(self, modell, sess_options=None, *args, **kwargs):
                sess_options = sess_options or ort.SessionOptions()
                if not sess_options.intra_op_num_threads:           # 0: Vorgabe
                    sess_options.intra_op_num_threads = Sitzung.faeden
                super().__init__(modell, sess_options, *args, **kwargs)
        ort.InferenceSession = Sitzung
    ort.InferenceSession.faeden = n
    return n
