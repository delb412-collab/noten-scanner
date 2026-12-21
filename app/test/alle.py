"""Alle Browser-Tests der App auf einmal: baut die App, startet den Testserver und lässt die Tests
nebeneinander laufen. Endet mit Fehler-Code, sobald ein Test scheitert oder abbricht.

Aufruf:  python app/test/alle.py [--ohne-bauen] [test_texte.js …]     (braucht Playwright für Node)

test_partitur.js fehlt hier: Der Test braucht zusätzlich einen laufenden Erkennungs-Server und ein Foto.
"""
import argparse
import os
import socket
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HIER = Path(__file__).resolve().parent
OHNE = {"test_partitur.js"}


def freier_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def einer(name: str, adresse: str) -> tuple[str, int, str, float]:
    t0 = time.time()
    try:
        r = subprocess.run(["node", str(HIER / name), adresse], cwd=HIER, capture_output=True, text=True, timeout=600)
        return name, r.returncode, r.stdout + r.stderr, time.time() - t0
    except subprocess.TimeoutExpired:
        return name, 1, "ABBRUCH: nach 10 Minuten nicht fertig", time.time() - t0


def main() -> int:
    p = argparse.ArgumentParser(description="Alle Browser-Tests der App")
    p.add_argument("--ohne-bauen", action="store_true", help="vorhandenes app/www benutzen")
    p.add_argument("tests", nargs="*", help="nur diese Tests (Dateinamen)")
    a = p.parse_args()
    if not a.ohne_bauen:
        umgebung = {k: v for k, v in os.environ.items() if k != "SERVER_ADRESSE"}
        subprocess.run([sys.executable, str(HIER.parent / "bauen.py")], check=True, env=umgebung)
    if not (HIER / "fotos" / "foto1.jpg").exists():
        subprocess.run([sys.executable, str(HIER / "fotos_erzeugen.py")], check=True)
    (HIER / "ausgabe").mkdir(exist_ok=True)
    tests = a.tests or sorted(t.name for t in HIER.glob("test*.js") if t.name not in OHNE)
    port = freier_port()
    adresse = f"http://127.0.0.1:{port}/"
    server = subprocess.Popen([sys.executable, str(HIER / "server.py"), str(port)])
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(adresse, timeout=2).close()
                break
            except OSError:
                time.sleep(0.1)
        with ThreadPoolExecutor(max_workers=max(1, min(4, (os.cpu_count() or 2) - 1))) as pool:
            ergebnisse = list(pool.map(lambda t: einer(t, adresse), tests))
    finally:
        server.terminate()
    schlecht = 0
    for name, code, ausgabe, dauer in ergebnisse:
        zeilen = ausgabe.splitlines()
        gut = sum(z.startswith("OK") for z in zeilen)
        print(f"{'ok    ' if code == 0 else 'FEHLER'}  {name:24s} {gut:4d} Prüfungen gut, {dauer:5.1f} s")
        if code:
            schlecht += 1
            for z in zeilen:
                if not z.startswith("OK"):
                    print("          " + z[:300])
    print("Alle Browser-Tests bestanden." if not schlecht else f"{schlecht} von {len(ergebnisse)} Tests gescheitert.")
    return 1 if schlecht else 0


if __name__ == "__main__":
    sys.exit(main())
