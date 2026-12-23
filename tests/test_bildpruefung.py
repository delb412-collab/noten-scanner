"""Tests für die Bildprüfungen des Notenlesers (notenleser/bildpruefung.py), die ohne homr laufen:
Faulenzer (Taktwiederholung) und Pausenform. Die Seiten werden hier gezeichnet."""
from __future__ import annotations

import os
import sys

import cv2
import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "notenleser"))
import bildpruefung as bp  # noqa: E402

AB = 20                      # Linienabstand in Pixeln
SYSTEME = [300, 700, 1100]   # y der obersten Linie


def _seite():
    bild = np.full((1500, 2000), 255, np.uint8)
    for y0 in SYSTEME:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in (80, 400, 720, 1040, 1360, 1680, 1920):              # Taktstriche
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    return bild


def _faulenzer(bild, x, y0, schraeg=1, winkel=55, dicke=8):
    """Faulenzer mit Mitte auf der Mittellinie: Schrägstrich(e) und zwei Punkte."""
    import math
    mitte = y0 + 2 * AB
    laenge = 2.1 * AB
    dx, dy = math.cos(math.radians(winkel)) * laenge / 2, math.sin(math.radians(winkel)) * laenge / 2
    for k in range(schraeg):
        versatz = (k - (schraeg - 1) / 2) * 0.9 * AB
        cv2.line(bild, (int(x + versatz - dx), int(mitte + dy)), (int(x + versatz + dx), int(mitte - dy)), 0, dicke)
    breite = (schraeg - 1) * 0.45 * AB
    cv2.circle(bild, (int(x - breite - 0.75 * AB), int(mitte - 0.45 * AB)), 4, 0, -1)
    cv2.circle(bild, (int(x + breite + 0.75 * AB), int(mitte + 0.45 * AB)), 4, 0, -1)


def _note(bild, x, y, hohl=False, punkt=False):
    cv2.ellipse(bild, (x, y), (12, 8), -25, 0, 360, 0, 2 if hohl else -1)
    cv2.line(bild, (x + 11, y - 3), (x + 11, y - 3 * AB), 0, 2)
    if punkt:
        cv2.circle(bild, (x + 24, y - 4), 3, 0, -1)


def test_faulenzer_gefunden_und_nichts_anderes():
    bild = _seite()
    y0 = SYSTEME[0]
    _faulenzer(bild, 560, y0)                                # Eintakt, steil (alter Druck)
    _faulenzer(bild, 880, SYSTEME[1], winkel=28, dicke=7)    # flach (handschriftliche Notenschrift)
    _faulenzer(bild, 1040, SYSTEME[2], schraeg=2)            # Zweitakt auf dem Taktstrich
    # Störer: punktierte halbe Noten, Viertelnoten, Achtelpause-ähnliche Striche
    for x in (450, 1150, 1500):
        _note(bild, x, y0 + 3 * AB, hohl=True, punkt=True)
    for x in (1100, 1200, 1300):
        _note(bild, x, SYSTEME[1] + 2 * AB)
    cv2.line(bild, (300, SYSTEME[2] + 3 * AB), (312, SYSTEME[2] + AB), 0, 2)
    seite = bp.Seite(bild)
    funde = sorted(bp.faulenzer_suchen(seite), key=lambda f: (f["y"], f["x"]))
    assert [(round(f["x"] / 10) * 10, f["taktstrich"]) for f in funde] == [(560, False), (880, False), (1040, True)]
    eintakt = funde[0]
    assert 395 <= eintakt["von"] <= 405 and 715 <= eintakt["bis"] <= 725     # Ausdehnung bis zu den Taktstrichen
    zweitakt = funde[2]
    assert 715 <= zweitakt["von"] <= 725 and 1355 <= zweitakt["bis"] <= 1365  # beide Takte


def test_keine_faulenzer_auf_normaler_seite():
    bild = _seite()
    for y0 in SYSTEME:
        for x in range(150, 1880, 70):
            _note(bild, x, y0 + (x // 70 % 5) * AB // 2 + AB, hohl=(x // 70) % 3 == 0, punkt=(x // 70) % 4 == 0)
    assert bp.faulenzer_suchen(bp.Seite(bild)) == []


def test_linienzone_lueckenlos():
    """Notenlinien genau auf einer halben Pixelzeile: Die Linienentfernung darf keine Zeile auslassen."""
    bild = np.full((400, 600), 255, np.uint8)
    for k in range(5):
        bild[100 + k * 20:102 + k * 20, 20:580] = 0                         # 2 px dick, Mitte auf .5
    seite = bp.Seite(bild)
    ohne = bp.Kopfpruefer(seite).ohne
    assert ohne[95:190, 40:560].sum() == 0


# ------------------------------------------------------------------------------------------------
# Artikulationen (Zeichenfinder)
# ------------------------------------------------------------------------------------------------
Y0 = 300                                    # oberste Linie; Linien bei 300 (F5) … 380 (E4)
NOTE_Y = {"F5": 300, "E5": 310, "D5": 320, "C5": 330, "B4": 340, "A4": 350, "G4": 360, "F4": 370, "E4": 380}


def _system():
    bild = np.full((700, 2400), 255, np.uint8)
    for k in range(5):
        cv2.line(bild, (40, Y0 + k * AB), (2360, Y0 + k * AB), 0, 2)
    return bild


def _kopf(bild, x, ton, hoch=True):
    y = NOTE_Y[ton]
    cv2.ellipse(bild, (x, y), (11, 8), -25, 0, 360, 0, -1)
    if hoch:
        cv2.line(bild, (x + 10, y - 3), (x + 10, y - 3 * AB), 0, 2)
    else:
        cv2.line(bild, (x - 10, y + 3), (x - 10, y + 3 * AB), 0, 2)
    return y


def _akzent(bild, x, y):
    """Akzent ">" wie im Notensatz: dünne Arme, etwa 1,2 × 0,9 Linienabstände."""
    cv2.line(bild, (x - 12, y - 9), (x + 12, y), 0, 2)
    cv2.line(bild, (x - 12, y + 9), (x + 12, y), 0, 2)


def test_artikulationen_erkannt():
    bild = _system()
    faelle = {}
    # Punkt, Strich, Akzent unter Noten mit Hals nach oben
    y = _kopf(bild, 120, "A4"); cv2.circle(bild, (120, 370), 4, 0, -1); faelle["punkt"] = (120, y)
    y = _kopf(bild, 300, "A4"); cv2.line(bild, (288, 370), (312, 370), 0, 5); faelle["strich"] = (300, y)
    y = _kopf(bild, 480, "A4"); _akzent(bild, 480, 400); faelle["akzent"] = (480, y)
    # „≥“: Akzent über Strich, zusammengewachsen, über einer Note mit Hals nach unten
    y = _kopf(bild, 660, "C5", hoch=False); _akzent(bild, 660, 271); cv2.rectangle(bild, (647, 280), (673, 284), 0, -1)
    faelle["akzent_strich"] = (660, y)
    # Punkt an der untersten Linie (beim Entfernen der Linie bleibt ein Stummel hängen)
    y = _kopf(bild, 840, "G4"); cv2.circle(bild, (840, 386), 5, 0, -1); faelle["punkt_an_linie"] = (840, y)
    # Strich unter dem System bei einer Note im System (weiter weg als sonst)
    y = _kopf(bild, 1020, "C5"); cv2.line(bild, (1008, 400), (1032, 400), 0, 5); faelle["strich_weit"] = (1020, y)
    # Keil unter dem System: Spitze zur Note
    y = _kopf(bild, 1200, "A4")
    cv2.fillPoly(bild, [np.array([[1200, 388], [1196, 406], [1204, 406]], np.int32)], 0); faelle["keil"] = (1200, y)
    # Punkt dicht am Kopf (im Zwischenraum direkt darunter)
    y = NOTE_Y["A4"]                                             # großer Kopf, Punkt im Zwischenraum darunter
    cv2.ellipse(bild, (1380, y), (12, 11), -20, 0, 360, 0, -1)
    cv2.line(bild, (1391, y - 3), (1391, y - 3 * AB), 0, 2)
    cv2.circle(bild, (1380, 370), 5, 0, -1); faelle["punkt_dicht"] = (1380, y)
    # kräftiger, kurzer Strich
    y = _kopf(bild, 1560, "A4"); cv2.rectangle(bild, (1549, 366), (1571, 375), 0, -1); faelle["strich_dick"] = (1560, y)
    seite = bp.Seite(bild)
    zf = bp.Zeichenfinder(seite)
    arten = {name: {a for a, _, _ in zf.zeichen_bei(x, y, y)} for name, (x, y) in faelle.items()}
    assert arten["punkt_dicht"] == {"st"}
    assert arten["strich_dick"] == {"te"}
    assert arten["punkt"] == {"st"}
    assert arten["strich"] == {"te"}
    assert arten["akzent"] == {"ak"}
    assert arten["akzent_strich"] == {"ak", "te"}
    assert arten["punkt_an_linie"] == {"st"}
    assert arten["strich_weit"] == {"te"}
    assert "sz" in arten["keil"] and "st" not in arten["keil"]


def test_keine_falschen_punkte():
    """Punktreihe (alter Druck), Punkt eines Textes und Fermatenpunkt sind kein Staccato; ein Bogen
    ist weder Strich noch Akzent."""
    bild = _system()
    faelle = {}
    y = _kopf(bild, 120, "B4", hoch=False)                     # vier Punkte im Bogen
    for dx, dy in ((-15, 4), (-5, 0), (5, 0), (15, 4)):
        cv2.circle(bild, (120 + dx, 284 + dy), 3, 0, -1)
    faelle["punktreihe"] = (120, y)
    y = _kopf(bild, 300, "B4", hoch=False)                     # „t.“ – Buchstabe direkt neben dem Punkt
    cv2.line(bild, (292, 272), (292, 290), 0, 3); cv2.line(bild, (287, 278), (297, 278), 0, 2)
    cv2.circle(bild, (300, 287), 3, 0, -1)
    faelle["textpunkt"] = (300, y)
    y = _kopf(bild, 480, "B4", hoch=False)                     # Fermate: Bogen mit Punkt
    cv2.ellipse(bild, (480, 282), (18, 12), 0, 180, 360, 0, 3); cv2.circle(bild, (480, 279), 3, 0, -1)
    faelle["fermate"] = (480, y)
    y = _kopf(bild, 660, "A4")                                  # Bogen unter zwei Noten
    _kopf(bild, 760, "A4")
    cv2.ellipse(bild, (710, 372), (52, 12), 0, 20, 160, 0, 3)
    faelle["bogen"] = (660, y)
    seite = bp.Seite(bild)
    zf = bp.Zeichenfinder(seite)
    arten = {name: {a for a, _, _ in zf.zeichen_bei(x, y, y)} for name, (x, y) in faelle.items()}
    assert "st" not in arten["punktreihe"]
    assert "st" not in arten["textpunkt"]
    assert "st" not in arten["fermate"]
    assert not arten["bogen"] & {"st", "te", "ak", "ma"}


# ------------------------------------------------------------------------------------------------
# Wiederholungszeichen und Volta-Klammern
# ------------------------------------------------------------------------------------------------
def _wiederholung(bild, x, y0, anfang=True, auf_linien=False):
    """Dicker und dünner Strich mit zwei Punkten. auf_linien: Punkte auf den Linien (alter Druck)."""
    dick, duenn = (x, x + 9), (x + 16, x + 18)
    if not anfang:
        dick, duenn = (x + 9, x + 18), (x, x + 2)
    cv2.rectangle(bild, (dick[0], y0), (dick[1], y0 + 4 * AB), 0, -1)
    cv2.rectangle(bild, (duenn[0], y0), (duenn[1], y0 + 4 * AB), 0, -1)
    px = x + 30 if anfang else x - 12
    for dy in ((2.0, 3.0) if auf_linien else (1.5, 2.5)):
        cv2.circle(bild, (px, int(y0 + dy * AB)), 4, 0, -1)


def _volta(bild, x0, x1, y0, hoch=3.5, rechts=True):
    y = int(y0 - hoch * AB)
    cv2.line(bild, (x0, y), (x1, y), 0, 3)
    cv2.line(bild, (x0, y), (x0, y + 2 * AB), 0, 3)
    if rechts:
        cv2.line(bild, (x1, y), (x1, y + 2 * AB), 0, 3)


def test_wiederholungen_und_volten_gefunden():
    bild = _seite()
    a, b, c = SYSTEME
    _wiederholung(bild, 400, a, anfang=True)                   # neuer Druck: Punkte in den Zwischenräumen
    _wiederholung(bild, 1352, a, anfang=False)
    _wiederholung(bild, 720, b, anfang=True, auf_linien=True)  # alter Druck: Punkte auf den Linien
    _wiederholung(bild, 1672, b, anfang=False, auf_linien=True)
    _volta(bild, 1042, 1356, a)                                # 1. Volte über dem Takt vor dem Wiederholungsende
    _volta(bild, 1364, 1676, a, rechts=False)                  # 2. Volte, rechts offen
    seite = bp.Seite(bild)
    zeichen = sorted((f["system"], f["art"], round(f["x"] / 20) * 20) for f in bp.wiederholungen_suchen(seite))
    oben, mitte = seite.system_bei(1000, a + 2 * AB), seite.system_bei(1000, b + 2 * AB)
    assert zeichen == sorted([(oben, "anfang", 400), (oben, "ende", 1360), (mitte, "anfang", 720), (mitte, "ende", 1680)])
    volten = sorted((round(f["x0"] / 10) * 10, round(f["x1"] / 10) * 10, f["haken_rechts"] >= 0.8) for f in bp.volten_suchen(seite))
    assert volten == [(1040, 1360, True), (1360, 1680, False)]


def test_keine_falschen_wiederholungen_und_volten():
    """Kein Wiederholungszeichen: Schlussstrich, Doppelstrich, punktierter Zweiklang vor einem Taktstrich,
    Faulenzer. Keine Volte: Balken einer Notengruppe, Rahmen einer Tempoangabe, kurze Triolenklammer."""
    bild = _seite()
    a, b, c = SYSTEME
    cv2.rectangle(bild, (1040 - 12, a), (1040 - 10, a + 4 * AB), 0, -1)       # Doppelstrich
    cv2.rectangle(bild, (1920 - 14, c), (1920, c + 4 * AB), 0, -1)            # Schlussstrich (dünn + dick)
    cv2.rectangle(bild, (1920 - 22, c), (1920 - 20, c + 4 * AB), 0, -1)
    for y in (a + int(1.5 * AB), a + int(2.5 * AB)):                           # Zweiklang mit Punkten vor dem Strich
        cv2.ellipse(bild, (690, y), (11, 8), -25, 0, 360, 0, -1)
        cv2.circle(bild, (708, y), 3, 0, -1)
    _faulenzer(bild, 560, b)
    # Balken über vier Noten, über dem System (Hälse hängen daran)
    cv2.rectangle(bild, (460, b - 4 * AB), (640, b - 4 * AB + 9), 0, -1)
    for x in (460, 520, 580, 640):
        cv2.line(bild, (x, b - 4 * AB), (x, b - AB), 0, 2)
    # Rahmen einer Tempoangabe über einem Taktstrich
    cv2.rectangle(bild, (720, c - 5 * AB), (980, c - 3 * AB), 0, 3)
    # kurze Triolenklammer
    cv2.line(bild, (1100, c - 3 * AB), (1180, c - 3 * AB), 0, 2)
    cv2.line(bild, (1100, c - 3 * AB), (1100, c - 3 * AB + 12), 0, 2)
    cv2.line(bild, (1180, c - 3 * AB), (1180, c - 3 * AB + 12), 0, 2)
    seite = bp.Seite(bild)
    assert bp.wiederholungen_suchen(seite) == []
    assert bp.volten_suchen(seite) == []


# ---------- Sprungzeichen: Coda-Kopf und Segno ----------

def _coda(bild, x, y, fett=False, streifen=True):
    """Coda-Kopf mit Mitte (x, y): dünn (Ring mit Kreuz) oder fett (Scheibe mit zwei weißen Streifen)."""
    if not fett:
        cv2.ellipse(bild, (x, y), (int(0.9 * AB), int(1.2 * AB)), 0, 0, 360, 0, 3)
    else:
        cv2.ellipse(bild, (x, y), (int(1.15 * AB), int(1.3 * AB)), 0, 0, 360, 0, -1)
        if streifen:
            for dx in (-0.25, 0.25):
                cv2.rectangle(bild, (int(x + dx * AB) - 1, y - AB), (int(x + dx * AB) + 1, y + AB), 255, -1)
    cv2.line(bild, (x - int(1.7 * AB), y), (x + int(1.7 * AB), y), 0, 3)
    cv2.line(bild, (x, y - int(1.8 * AB)), (x, y + int(1.8 * AB)), 0, 2)


def _segno_neu(bild, x, y):
    """Heutiges Segno mit Mitte (x, y): S, Schrägstrich von links unten nach rechts oben, zwei Punkte."""
    r = int(0.75 * AB)
    h = np.zeros((8 * AB, 8 * AB), np.uint8)
    m = 4 * AB
    cv2.ellipse(h, (m, m - r), (r, r), 0, 90, 300, 255, 4)                # oberer Bogen des S
    h |= h[::-1, ::-1]                                                     # der untere ist sein Gegenstück
    cv2.line(h, (m - AB, m + int(1.6 * AB)), (m + AB, m - int(1.6 * AB)), 255, 3)
    cv2.circle(h, (m - int(1.4 * AB), m - int(0.35 * AB)), 4, 255, -1)   # frei stehend, einander gegenüber
    cv2.circle(h, (m + int(1.4 * AB), m + int(0.35 * AB)), 4, 255, -1)
    teil = bild[y - m:y + m, x - m:x + m]
    teil[h > 0] = 0


def _segno_alt(bild, x, y0):
    """Altes Segno in der Zeile (Mitte x): ein dichter Block über die ganze Höhe mit zwei Spalten kleiner Löcher."""
    mitte = y0 + 2 * AB
    cv2.ellipse(bild, (x, mitte), (AB, int(2.9 * AB)), 0, 0, 360, 0, -1)
    for dy in (-1.6, -0.8, 0.0, 0.8, 1.6):
        for dx in (-0.4, 0.4):
            if abs(dy) < 1.5 or dx < 0:
                cv2.ellipse(bild, (int(x + dx * AB), int(mitte + dy * AB)), (4, 5), 0, 0, 360, 255, -1)


def test_coda_und_segno_gefunden():
    bild = _seite()
    a, b, c = SYSTEME
    _coda(bild, 1040, a - 3 * AB)                              # dünn, über einem Taktstrich
    _coda(bild, 110, b - 3 * AB, fett=True)                    # fett, am Zeilenanfang über dem Schlüssel
    _coda(bild, 1360, b - 3 * AB, fett=True, streifen=False)   # fett, Streifen zugelaufen (Foto)
    _segno_neu(bild, 720, a - 3 * AB)
    _segno_alt(bild, 180, c)                                   # hinter dem Zeilenanfang
    _segno_alt(bild, 1920, c)                                  # am Zeilenende auf dem Taktstrich
    seite = bp.Seite(bild)
    oben, mitte, unten = (seite.system_bei(1000, y + 2 * AB) for y in SYSTEME)
    koepfe = sorted((f["system"], round(f["x"] / 10) * 10) for f in bp.coda_suchen(seite))
    assert koepfe == sorted([(oben, 1040), (mitte, 110), (mitte, 1360)])
    segni = sorted((f["system"], round(f["x"] / 10) * 10, f["stil"]) for f in bp.segno_suchen(seite))
    assert segni == sorted([(oben, 720, "neu"), (unten, 180, "alt"), (unten, 1920, "alt")])


def test_keine_falschen_coda_und_segno():
    """Kein Coda-Kopf: Gitter aus Balken und Hälsen über der Zeile (auch eng, drei Balken), „88“, Kreuz-Vorzeichen, hohle Noten auf
    Hilfslinien. Kein Segno: Faulenzer (in der Zeile), dicker Taktstrich mit Fehlstellen, Akkord aus
    hohlen Noten, ein „Z“ und ein „%“ über der Zeile."""
    bild = _seite()
    a, b, c = SYSTEME
    # Sechzehntelgruppe über der Zeile: zwei Balken, vier Hälse bis zur obersten Linie
    for dy in (0, 14):
        cv2.rectangle(bild, (460, a - 4 * AB + dy), (640, a - 4 * AB + dy + 8), 0, -1)
    for x in (460, 520, 580, 640):
        cv2.line(bild, (x, a - 4 * AB), (x, a), 0, 2)
    # Zweiunddreißigstel: drei Balken und enge Hälse, dazwischen Löcher wie in einem Coda-Kopf
    for dy in (0, 15, 30):
        cv2.rectangle(bild, (1560, a - 4 * AB + dy), (1560 + 7 * 30, a - 4 * AB + dy + 9), 0, -1)
    for i in range(8):
        cv2.line(bild, (1560 + 30 * i, a - 4 * AB), (1560 + 30 * i, a + 2 * AB), 0, 2)
    cv2.putText(bild, "88", (800, a - 2 * AB), cv2.FONT_HERSHEY_DUPLEX, 1.6, 0, 3, cv2.LINE_AA)
    for x in (1100, 1118):                                     # Kreuz-Vorzeichen über der Zeile
        cv2.line(bild, (x, a - 4 * AB), (x, a - 2 * AB), 0, 2)
    for y in (a - int(3.4 * AB), a - int(2.6 * AB)):
        cv2.line(bild, (1090, y + 4), (1128, y - 4), 0, 4)
    for x, y in ((1400, a - AB), (1424, a - AB - AB // 2)):    # Sekunde aus hohlen Noten auf Hilfslinien
        cv2.ellipse(bild, (x, y), (12, 8), -25, 0, 360, 0, 2)
        cv2.line(bild, (x - 20, a - AB), (x + 20, a - AB), 0, 2)
    _faulenzer(bild, 560, b)
    cv2.rectangle(bild, (1040, b), (1052, b + 4 * AB), 0, -1)  # dicker Taktstrich mit Fehlstellen
    for dy in (0.5, 1.2, 2.0, 2.8, 3.5):
        cv2.circle(bild, (1046, int(b + dy * AB)), 2, 255, -1)
    for i in range(5):                                         # fünf hohle Noten übereinander
        cv2.ellipse(bild, (1500, b + i * AB), (12, 8), -25, 0, 360, 0, 2)
    cv2.putText(bild, "Z", (300, c - 2 * AB), cv2.FONT_HERSHEY_DUPLEX, 2.4, 0, 4, cv2.LINE_AA)
    cv2.putText(bild, "%", (500, c - 2 * AB), cv2.FONT_HERSHEY_DUPLEX, 2.2, 0, 3, cv2.LINE_AA)
    seite = bp.Seite(bild)
    assert bp.coda_suchen(seite) == []
    assert bp.segno_suchen(seite) == []


def test_sprung_art_und_zeilenenden():
    assert [bp.sprung_art(t) for t in ("Fine", "fine.", "D.C. al Fine (o.W.)", "D. C.", "Da Capo", "D.S. al Coda", "DS al Fine",
                                       "dal segno", "zur Coda", "al Coda", "Coda", "CODA")] == \
        ["fine", "fine", "dacapo", "dacapo", "dacapo", "dalsegno", "dalsegno", "dalsegno", "zurCoda", "zurCoda", "coda", "coda"]
    assert [bp.sprung_art(t) for t in ("vor Fine rit.", "(bei Gesang 2 x D.S.)", "Trio", "dolce", "Finale", "decresc.", "")] == [""] * 7
    # Eine Zeile aus zwei Stücken (Lücke vor dem Trio) und der Platz rechts neben dem Zeilenende
    bild = _seite()
    y0 = SYSTEME[1]
    bild[y0 - 5:y0 + 4 * AB + 6, 900:1040] = 255
    bild[SYSTEME[2] - 5:SYSTEME[2] + 4 * AB + 6, 1700:] = 255
    seite = bp.Seite(bild)
    k, unten = seite.system_bei(500, y0 + 2 * AB), seite.system_bei(500, SYSTEME[2] + 2 * AB)
    assert not seite.ausserhalb(500, y0 + 2 * AB) and not seite.ausserhalb(1500, y0 + 2 * AB)      # beide Stücke der Zeile
    assert seite.ausserhalb(970, y0 + 2 * AB)                                                       # die Lücke dazwischen
    assert seite.ausserhalb(1850, SYSTEME[2] + 2 * AB) and not seite.ausserhalb(1600, SYSTEME[2] + 2 * AB)
    assert seite.ausserhalb(500, y0 - 3 * AB)                                                       # über der Zeile
    assert 70 <= seite.x_bereich(k)[0] <= 90 and 1910 <= seite.x_bereich(k)[1] <= 1930
    assert 1680 <= seite.x_bereich(unten)[1] <= 1705
    assert seite.system_ueber(500, y0 - 3 * AB) == k and seite.system_ueber(1850, SYSTEME[2] + 2 * AB) == unten


# ---------- Kreuz-Notenköpfe (Stampfer) ----------

def _kreuzkopf(bild, x, y, dick=2, hals=0):
    """Kreuzkopf mit Mitte (x, y); hals=1: Hals nach oben an der rechten Ecke, -1: nach unten an der linken."""
    bx, by = int(0.55 * AB), int(0.45 * AB)
    cv2.line(bild, (x - bx, y - by), (x + bx, y + by), 0, dick)
    cv2.line(bild, (x - bx, y + by), (x + bx, y - by), 0, dick)
    if hals == 1:
        cv2.line(bild, (x + bx, y - by), (x + bx, y - 3 * AB), 0, 2)
    elif hals == -1:
        cv2.line(bild, (x - bx, y + by), (x - bx, y + 3 * AB), 0, 2)


def test_kreuzkoepfe_und_andere_koepfe():
    bild = _seite()
    a, b, c = SYSTEME
    kreuze = [(160, a + 2 * AB, 2, 1),          # auf der Mittellinie, dünn, Hals nach oben
              (240, a + AB // 2, 4, -1),        # im Zwischenraum, kräftig, Hals nach unten
              (320, a + 5 * AB, 2, 1),          # unter der Zeile auf einer Hilfslinie
              (480, a - AB, 3, -1)]             # über der Zeile auf einer Hilfslinie
    for x, y, dick, hals in kreuze:
        if y > a + 4 * AB or y < a:
            cv2.line(bild, (x - int(0.9 * AB), y), (x + int(0.9 * AB), y), 0, 2)
        _kreuzkopf(bild, x, y, dick, hals)
    andere = []
    for i, (x, hohl) in enumerate(((600, False), (680, True), (760, False), (840, True))):     # volle und hohle Köpfe
        y = a + (1 + i % 2) * AB if i < 2 else a + int(1.5 * AB)
        cv2.ellipse(bild, (x, y), (12, 8), -25, 0, 360, 0, 2 if hohl else -1)
        cv2.line(bild, (x + 11, y - 3), (x + 11, y - 3 * AB), 0, 2)
        andere.append((x, y))
    for dx, dy in ((0, 0), (22, -AB // 2)):                                                 # Sekunde aus hohlen Köpfen
        cv2.ellipse(bild, (1100 + dx, b + 2 * AB + dy), (12, 8), -25, 0, 360, 0, 3)
    cv2.line(bild, (1111, b + 2 * AB - 3), (1111, b - AB), 0, 2)
    andere += [(1100, b + 2 * AB), (1122, b + int(1.5 * AB))]
    x = 1300                                                                              # Auflösungszeichen vor einem Kopf
    cv2.line(bild, (x - 6, b + AB), (x - 6, b + 3 * AB + 4), 0, 2)
    cv2.line(bild, (x + 6, b + 2 * AB - 4), (x + 6, b + 4 * AB), 0, 2)
    for yy in (b + int(1.9 * AB), b + int(2.7 * AB)):
        cv2.line(bild, (x - 6, yy + 3), (x + 6, yy - 3), 0, 4)
    cv2.ellipse(bild, (x + 30, b + int(2.5 * AB)), (13, 9), -25, 0, 360, 0, 3)
    andere.append((x + 30, b + int(2.5 * AB)))
    seite = bp.Seite(bild)
    for x, y, _, _ in kreuze:
        fund = bp.kreuzkopf_bei(seite, x + 12, y)                   # homrs Lage liegt etwas daneben
        assert fund and abs(fund["x"] - x) <= 0.25 * AB and abs(fund["y"] - y) <= 0.25 * AB, (x, y, fund)
    for x, y in andere:
        assert bp.kreuzkopf_bei(seite, x, y) is None, (x, y)


def _mehrtaktpause(bild, x0, x1, y0, zahl, schrift=cv2.FONT_HERSHEY_TRIPLEX):
    """Dicker Balken auf der mittleren Linie, die Zahl mittig über der Zeile (sie berührt sie fast)."""
    cv2.rectangle(bild, (x0, y0 + 2 * AB - 7), (x1, y0 + 2 * AB + 7), 0, -1)
    for x in (x0, x1):
        cv2.line(bild, (x, y0 + AB), (x, y0 + 3 * AB), 0, 2)
    (b, _), _ = cv2.getTextSize(str(zahl), schrift, 1.7, 4)
    cv2.putText(bild, str(zahl), ((x0 + x1 - b) // 2, y0 - 4), schrift, 1.7, 0, 4)


def test_zeile_mit_vielen_mehrtaktpausen():
    """Die Balken verdecken die mittlere Notenlinie fast überall. Die Zeile wird trotzdem gefunden, die Zahlen gelesen."""
    pytest.importorskip("rapidocr")
    bild = _seite()
    zahlen = {SYSTEME[0]: (4, 23, 8, 16, 32), SYSTEME[2]: (12, 2, 27, 40, 9)}
    felder = [(110, 370), (430, 690), (750, 1010), (1070, 1330), (1390, 1650)]
    for y0, reihe in zahlen.items():
        for (x0, x1), z in zip(felder, reihe):
            _mehrtaktpause(bild, x0, x1, y0, z)
        _mehrtaktpause(bild, 1710, 1890, y0, 6)
    seite = bp.Seite(bild)
    assert sorted(round(float(s[2]["verlauf"](1000))) for s in seite.systeme) == pytest.approx([y0 + 2 * AB for y0 in SYSTEME], abs=2)
    for y0, reihe in zahlen.items():
        gelesen = [bp.mehrtaktpause_bei(seite, (x0 + x1) / 2, y0 + 2 * AB) for x0, x1 in felder]
        assert [g and g[0] for g in gelesen] == list(reihe), gelesen
        assert all(g[3] >= 0.5 for g in gelesen), gelesen


def _taktangabe(bild, x, y0, oben="", unten=""):
    """Taktangabe mit Mitte x: zwei Zahlen, die je zwei Zwischenräume füllen, oder „C“ bzw. „¢“ um die Mittellinie."""
    m = y0 + 2 * AB
    if oben in ("C", "¢"):
        cv2.ellipse(bild, (x, m), (int(0.8 * AB), AB - 2), 0, 45, 315, 0, 5)
        cv2.circle(bild, (x + int(0.5 * AB), m - int(0.55 * AB)), 5, 0, -1)
        if oben == "¢":
            cv2.line(bild, (x, m - int(1.5 * AB)), (x, m + int(1.5 * AB)), 0, 3)
        return
    for zahl, unterkante in ((oben, m), (unten, m + 2 * AB)):
        (b, _), _ = cv2.getTextSize(str(zahl), cv2.FONT_HERSHEY_TRIPLEX, 1.8, 4)
        cv2.putText(bild, str(zahl), (x - b // 2, unterkante - 1), cv2.FONT_HERSHEY_TRIPLEX, 1.8, 0, 4)


def test_taktangaben_am_bild():
    """Zähler, Nenner, C und ¢ werden gelesen, auch wenn die Stelle ungenau ist oder ein Fähnchen am Taktstrich hängt.
    Hinter einem Taktstrich ohne Taktangabe wird keine gemeldet."""
    pytest.importorskip("rapidocr")
    bild, y0 = _seite(), SYSTEME[0]
    angaben = {400: (3, 4), 720: (6, 8), 1040: (12, 8), 1360: "C", 1680: "¢"}
    for strich, a in angaben.items():
        _taktangabe(bild, strich + 45, y0, *(a if isinstance(a, tuple) else (a,)))
        _note(bild, strich + 130, y0 + 2 * AB)
    cv2.line(bild, (702, y0 - 10), (719, y0 + 25), 0, 3)                   # Fähnchen der Note davor
    # Zeile 2: nichts davon ist eine Taktangabe
    for strich, y, hohl in ((400, 2, False), (720, 4, True), (1040, 1, False)):
        _note(bild, strich + 40, SYSTEME[1] + y * AB, hohl=hohl, punkt=True)
    m = SYSTEME[1] + 2 * AB
    cv2.ellipse(bild, (1400, m), (13, 10), -20, 0, 360, 0, -1)             # punktierte Note, Hals nach unten
    cv2.line(bild, (1388, m), (1388, m + 4 * AB), 0, 2)
    cv2.circle(bild, (1424, m - 10), 4, 0, -1)
    cv2.ellipse(bild, (1722, m), (17, 10), 0, 0, 360, 0, 4)                # ganze Note
    seite = bp.Seite(bild)
    soll = {"C": (4, 4, "common"), "¢": (2, 2, "cut")}
    for strich, a in angaben.items():
        wahr = soll.get(a) or a + ("",)
        for daneben in (0, -8, 12):
            erg = bp.taktart_bei(seite, strich + 45 + daneben, y0 + 2 * AB)
            assert erg and erg[:3] == wahr and erg[3] >= 0.8, (a, daneben, erg)
        gefunden = bp.taktart_nach(seite, strich + 1, y0 + 2 * AB)
        assert gefunden and gefunden[1][:3] == wahr and abs(gefunden[0] - strich - 45) < 0.4 * AB, (a, gefunden)
    for strich in (400, 720, 1040, 1360, 1680):
        assert bp.taktart_nach(seite, strich + 1, SYSTEME[1] + 2 * AB) is None, strich


def _zeilenanfang(bild, y0, vorzeichen=0, angabe=(), geklebt=False):
    """Schlüssel bei x = 120, dahinter Vorzeichen (b), Taktangabe und eine Note."""
    cv2.ellipse(bild, (120, y0 + 2 * AB), (20, 55), 0, 0, 360, 0, 6)
    cv2.line(bild, (104, y0 + 3 * AB), (136, y0 + int(0.6 * AB)), 0, 6)
    x = 150 if geklebt else 170
    for i in range(vorzeichen):
        cv2.line(bild, (x, y0 + 8), (x, y0 + 50), 0, 2)
        cv2.ellipse(bild, (x + 7, y0 + 42), (6 if not geklebt else 11, 8), 0, 0, 360, 0, 2)
        x += 24
    if angabe:
        _taktangabe(bild, x + 20, y0, *angabe)
    _note(bild, x + 110, y0 + 2 * AB)


def test_taktangabe_am_zeilenanfang():
    """Hinter dem Schlüssel: Taktangabe mit und ohne Vorzeichen davor, auch wenn die Lage des Schlüssels ungenau ist.
    Kleben die Vorzeichen in einem engen Druck am Schlüssel, darf daraus nicht „keine Vorzeichen“ werden."""
    pytest.importorskip("rapidocr")
    a, b, c = SYSTEME
    for daneben in (-25, 0, 25):
        bild = _seite()
        _zeilenanfang(bild, a, 2, (3, 4))
        _zeilenanfang(bild, b, 0, (6, 8))
        _zeilenanfang(bild, c, 1)
        seite = bp.Seite(bild)
        mit, ohne, nichts = (bp.taktart_am_anfang(seite, 120 + daneben, y + 2 * AB) for y in SYSTEME)
        assert mit["taktart_danach"][1][:2] == (3, 4) and not mit["ohne_vorzeichen"], (daneben, mit)
        assert ohne["taktart_danach"][1][:2] == (6, 8) and ohne["ohne_vorzeichen"], (daneben, ohne)
        assert nichts == {"taktart_danach": None, "ohne_vorzeichen": False}, (daneben, nichts)
    bild = _seite()
    _zeilenanfang(bild, a, 2, (3, 4), geklebt=True)
    assert not bp.taktart_am_anfang(bp.Seite(bild), 120, a + 2 * AB)["ohne_vorzeichen"]


def test_strichgruppen():
    """Taktstriche von Hälsen unterscheiden, die durch alle fünf Linien laufen; Doppel- und Schlussstrich erkennen."""
    bild = _seite()
    a, b, c = SYSTEME
    cv2.line(bild, (729, a), (729, a + 4 * AB), 0, 2)                      # zweiter dünner Strich: Doppelstrich
    cv2.rectangle(bild, (1910, c), (1920, c + 4 * AB), 0, -1)              # dünn und dick: Schlussstrich
    cv2.line(bild, (1899, c), (1899, c + 4 * AB), 0, 2)
    for x, oben, unten, kopf in ((500, a - 30, a + 4 * AB, a + 4 * AB), (860, a, a + 4 * AB + 30, a), (1500, b, b + 4 * AB, b)):
        cv2.line(bild, (x, oben), (x, unten), 0, 2)
        cv2.ellipse(bild, (x + (13 if kopf == oben or kopf == a else -13), kopf), (13, 9), -20, 0, 360, 0, -1)
    seite = bp.Seite(bild)
    lage = {round(float(s[0]["verlauf"](1000)) / 100): k for k, s in enumerate(seite.systeme)}
    gruppen = [[(g["x0"] // 10 * 10, g["art"]) for g in bp.strichgruppen(seite, lage[y // 100])] for y in SYSTEME]
    einfach = [(x, "einfach") for x in (390, 710, 1030, 1350, 1670, 1910)]
    assert [g for g in gruppen[1] if g[0] > 100] == einfach
    assert [g for g in gruppen[0] if g[0] > 100] == [(x, "doppelt" if x == 710 else art) for x, art in einfach]
    assert [g for g in gruppen[2] if g[0] > 100] == einfach[:-1] + [(1890, "schluss")]


def test_mehrtaktpause_nur_im_eigenen_takt():
    """Zwei Mehrtaktpausen nebeneinander: Mit den Grenzen des Taktes zählt die richtige, auch bei ungenauer Stelle."""
    pytest.importorskip("rapidocr")
    bild, y0 = _seite(), SYSTEME[1]
    _mehrtaktpause(bild, 470, 650, y0, 8)
    _mehrtaktpause(bild, 790, 970, y0, 12)
    seite = bp.Seite(bild)
    assert bp.mehrtaktpause_bei(seite, 640, y0 + 2 * AB)[0] == 8
    assert bp.mehrtaktpause_bei(seite, 730, y0 + 2 * AB, 721, 1039)[0] == 12
    assert bp.mehrtaktpause_bei(seite, 700, y0 + 2 * AB, 401, 719)[0] == 8


def _gabel(bild, x0, x1, y, oeffnung=1.0 * AB, crescendo=True, dicke=2):
    """Gabel: Spitze links (Crescendo) bzw. rechts (Decrescendo), offenes Ende mit oeffnung."""
    spitze, offen = (x0, x1) if crescendo else (x1, x0)
    cv2.line(bild, (spitze, y), (offen, int(y - oeffnung / 2)), 0, dicke)
    cv2.line(bild, (spitze, y), (offen, int(y + oeffnung / 2)), 0, dicke)


def test_gabeln_gefunden():
    bild = _seite()
    unter = [(SYSTEME[0], 120, 380, True, 1.0 * AB), (SYSTEME[0], 760, 1300, False, 1.2 * AB),
             (SYSTEME[1], 420, 600, True, 0.8 * AB), (SYSTEME[2], 1100, 1880, True, 1.5 * AB)]
    for y0, x0, x1, cresc, oeffnung in unter:
        _gabel(bild, x0, x1, y0 + 4 * AB + 3 * AB, oeffnung, cresc)
    _gabel(bild, 1400, 1650, SYSTEME[1] - 3 * AB, 1.0 * AB, False, dicke=3)          # über der Zeile, kräftig
    # „p“ klebt am offenen Ende einer Decrescendo-Gabel, „f“ hinter einer Crescendo-Gabel
    cv2.putText(bild, "p", (740, SYSTEME[0] + 7 * AB + 6), cv2.FONT_HERSHEY_TRIPLEX, 1.1, 0, 2)
    cv2.putText(bild, "f", (1885, SYSTEME[2] + 7 * AB + 8), cv2.FONT_HERSHEY_TRIPLEX, 1.1, 0, 2)
    funde = sorted(bp.gabeln_suchen(bp.Seite(bild)), key=lambda g: (g["y"], g["x0"]))
    erwartet = sorted([(y0 + 7 * AB, x0, x1, "crescendo" if c else "diminuendo") for y0, x0, x1, c, _ in unter]
                      + [(SYSTEME[1] - 3 * AB, 1400, 1650, "diminuendo")])
    assert len(funde) == len(erwartet), funde
    for f, (y, x0, x1, art) in zip(funde, erwartet):
        assert f["art"] == art and abs(f["y"] - y) < AB, (f, art, y)
        assert abs(f["x0"] - x0) < 1.0 * AB and abs(f["x1"] - x1) < 1.0 * AB, (f, x0, x1)
    systeme = [f["system"] for f in funde]
    assert len(set(systeme)) == 3


def _gabel_offen(bild, x0, x1, y, weite0, weite1):
    """Hälfte einer am Zeilenwechsel unterbrochenen Gabel: beide Enden offen."""
    for seite in (-1, 1):
        cv2.line(bild, (x0, int(y + seite * weite0 / 2)), (x1, int(y + seite * weite1 / 2)), 0, 2)


def test_gabel_ueber_den_zeilenwechsel():
    """Bricht eine Gabel am Zeilenende ab und läuft in der nächsten Zeile weiter, gehören beide Hälften zusammen."""
    bild = _seite()
    y = [y0 + 7 * AB for y0 in SYSTEME]
    _gabel(bild, 1400, 1900, y[0], 0.6 * AB, True)                       # Crescendo bis zum Ende der 1. Zeile …
    _gabel_offen(bild, 170, 520, y[1], 0.4 * AB, 1.0 * AB)               # … und weiter in der 2. (hinter dem Schlüssel)
    cv2.putText(bild, "f", (516, y[1] + 12), cv2.FONT_HERSHEY_TRIPLEX, 1.1, 0, 2)          # „f“ verbindet die Striche
    _gabel_offen(bild, 1500, 1905, y[1], 1.0 * AB, 0.4 * AB)             # Decrescendo am Ende der 2. Zeile …
    _gabel(bild, 170, 700, y[2], 0.6 * AB, False)                        # … und weiter in der 3.
    _gabel(bild, 1500, 1900, y[2], 1.0 * AB, True)                       # letzte Zeile: nichts mehr danach
    funde = bp.gabeln_suchen(bp.Seite(bild))
    erste = sorted((g for g in funde if "weiter" in g), key=lambda g: g["y"])
    assert [g["art"] for g in erste] == ["crescendo", "diminuendo"], funde
    for g, (x0, x1), ende, zeile in ((erste[0], (1400, 1900), 520, 1), (erste[1], (1500, 1905), 700, 2)):
        assert abs(g["x0"] - x0) < AB and abs(g["x1"] - x1) < AB and abs(g["y"] - y[zeile - 1]) < AB, g
        assert abs(g["weiter"]["x1"] - ende) < AB and abs(g["weiter"]["y"] - y[zeile]) < AB and g["weiter"]["fortsetzung"], g
        assert g["weiter"]["system"] != g["system"] and g["weiter"]["art"] == g["art"]
    assert len(funde) == 5 and sum("fortsetzung" in g for g in funde) == 2


def test_gabel_am_zeilenende_ohne_fortsetzung():
    """Eine Gabel bis zum Zeilenende, in der nächsten Zeile etwas anderes: Sie bleibt, wie sie ist."""
    bild = _seite()
    y = [y0 + 7 * AB for y0 in SYSTEME]
    _gabel(bild, 1400, 1900, y[0], 1.0 * AB, True)
    _gabel_offen(bild, 170, 520, y[1], 1.0 * AB, 0.4 * AB)               # schließt sich statt sich weiter zu öffnen
    _gabel(bild, 170, 500, y[2], 1.0 * AB, False)                        # Decrescendo am Anfang der 3. Zeile …
    cv2.ellipse(bild, (1700, y[1]), (200, 16), 0, 0, 180, 0, 2)          # … davor nur ein Bogen
    funde = bp.gabeln_suchen(bp.Seite(bild))
    assert sorted(g["art"] for g in funde) == ["crescendo", "diminuendo"], funde
    assert not any("weiter" in g or "fortsetzung" in g for g in funde), funde


def test_keine_falschen_gabeln():
    bild = _seite()
    y0 = SYSTEME[0]
    # Bindebögen (gekrümmt), Akzente (zu klein), Volta-Linie (keine Öffnung), Balken (dick), Tenuto, Wellenlinie
    cv2.ellipse(bild, (600, y0 + 6 * AB), (220, 22), 0, 0, 180, 0, 2)
    cv2.ellipse(bild, (1300, y0 - 2 * AB), (300, 30), 0, 180, 360, 0, 3)
    for x in (200, 900, 1500):
        cv2.line(bild, (x, y0 + 6 * AB), (x + 18, y0 + 6 * AB + 6), 0, 2)
        cv2.line(bild, (x + 18, y0 + 6 * AB + 6), (x, y0 + 6 * AB + 12), 0, 2)
    cv2.line(bild, (420, SYSTEME[1] - 3 * AB), (1000, SYSTEME[1] - 3 * AB), 0, 2)
    cv2.line(bild, (420, SYSTEME[1] - 3 * AB), (420, SYSTEME[1] - 1 * AB), 0, 2)
    cv2.line(bild, (1100, SYSTEME[1] + 6 * AB), (1300, SYSTEME[1] + 5 * AB), 0, 9)     # Balken
    xs = np.arange(300, 900)
    welle = (SYSTEME[2] + 6 * AB + 6 * np.sin(xs / 9)).astype(np.int32)
    cv2.polylines(bild, [np.stack([xs, welle], 1)], False, 0, 2)
    # zwei Striche, die auseinanderlaufen, aber nicht zusammentreffen (Wiederholungsklammern o. Ä.)
    cv2.line(bild, (1200, SYSTEME[2] + 6 * AB), (1600, SYSTEME[2] + 6 * AB - 25), 0, 2)
    cv2.line(bild, (1200, SYSTEME[2] + 6 * AB + 2 * AB), (1600, SYSTEME[2] + 6 * AB + 2 * AB + 25), 0, 2)
    assert bp.gabeln_suchen(bp.Seite(bild)) == []


def _metronomnote(bild, x, y, art="quarter", punkt=False, klammer=False, f=0.8):
    """Kleine Note, wie sie in „♩ = 126“ steht: x ist der Hals, y die Mitte des Kopfs."""
    achsen = (int(12 * f), int(9 * f))
    cv2.ellipse(bild, (int(x - 10 * f), y), achsen, -25, 0, 360, 0, 2 if art == "half" else -1)
    cv2.line(bild, (x, y), (x, int(y - 62 * f)), 0, 2)
    if art == "eighth":
        pts = np.array([[x, y - 62 * f], [x + 5 * f, y - 48 * f], [x + 15 * f, y - 34 * f], [x + 12 * f, y - 16 * f]], np.int32)
        cv2.polylines(bild, [pts], False, 0, 4)
    if art == "16th":
        for k in (62, 44):
            cv2.line(bild, (x, int(y - k * f)), (int(x + 14 * f), int(y - (k - 10) * f)), 0, 3)
    if punkt:
        cv2.circle(bild, (int(x + 11 * f), y + 1), 4, 0, -1)
    if klammer:                                              # klebt am Kopf, wie im Druck üblich
        cv2.ellipse(bild, (int(x - 8 * f), int(y - 14 * f)), (int(16 * f), int(26 * f)), 0, 100, 250, 0, 2)


def _gleich(bild, x, y, breite=20):
    for dy in (-4, 4):
        cv2.line(bild, (x, y + dy), (x + breite, y + dy), 0, 3)


def _text(text, x0, x1, y):
    return dict(x0=float(x0), x1=float(x1), y0=y - 18.0, y1=y + 18.0, text=text, sicher=0.99)


def test_metronomangaben_gefunden(monkeypatch):
    monkeypatch.setattr(bp, "_ocr_zeile", lambda bild: gelesen.pop(0))
    bild = _seite()
    y = [SYSTEME[0] - 60, SYSTEME[1] - 60, SYSTEME[2] - 60]
    _metronomnote(bild, 130, y[0] + 12); _gleich(bild, 160, y[0])                                        # ♩ = 120
    _metronomnote(bild, 640, y[0] + 12, "half", punkt=True); _gleich(bild, 680, y[0])                    # Walzer 𝅗𝅥. = 60
    _metronomnote(bild, 300, y[1] + 12, "eighth"); _gleich(bild, 345, y[1])                              # Langsam ♪ = 88
    _metronomnote(bild, 900, y[1] + 12, "quarter", klammer=True); _gleich(bild, 930, y[1])               # Trio (♩ = 96)
    _metronomnote(bild, 300, y[2] + 12, "half"); _gleich(bild, 330, y[2])                                # Coda 𝅗𝅥 = 108
    gelesen = ["Walzer", "Tri0 (", "= 1o8"]
    texte = [_text("= 120", 158, 260, y[0]), _text("Walzer d. = 60", 480, 760, y[0]), _text("Langsam", 120, 270, y[1]), _text("= 88", 342, 440, y[1]),
             _text("Trio (J= 96)", 790, 1040, y[1]), _text("Coda", 180, 270, y[2]), _text("dolce", 1200, 1300, y[2])]
    cv2.putText(bild, "108", (365, y[2] + 12), cv2.FONT_HERSHEY_DUPLEX, 1.0, 0, 2)                       # die Zahl hat die Texterkennung übersehen
    angaben = bp.angaben_lesen(bp.Seite(bild), texte)
    funde = [(a["system"], a["text"], *a["metronom"].values()) for a in angaben if a["metronom"]]
    assert sorted(funde) == [(0, "", "quarter", False, 120, False), (0, "Walzer", "half", True, 60, False),
                             (1, "Langsam", "eighth", False, 88, False), (1, "Trio", "quarter", False, 96, True), (2, "", "half", False, 108, False)]
    # Was zu einer Metronomangabe gehört, steht nicht noch einmal als Text da; ein Sprungwort bleibt für sich
    assert sorted(a["text"] for a in angaben if not a["metronom"]) == ["Coda", "dolce"]
    assert gelesen == []


def test_metronomangabe_mit_unklarer_note_und_keine_falschen(monkeypatch):
    monkeypatch.setattr(bp, "_ocr_zeile", lambda bild: "")
    bild = _seite()
    y0 = SYSTEME[0] - 60
    _metronomnote(bild, 130, y0 + 12, "16th"); _gleich(bild, 170, y0)                                    # zwei Fähnchen: gibt es nicht
    _gleich(bild, 700, y0)                                                                               # „Takt = 120“: keine Note davor
    _metronomnote(bild, 1200, y0 + 12); _gleich(bild, 1230, y0)                                          # keine Zahl dahinter
    _metronomnote(bild, 1500, y0 + 12)                                                                   # kein „=“
    for x in (500, 900):                                                                                 # Striche und Noten in der Zeile
        _note(bild, x, SYSTEME[1] + 2 * AB)
        _gleich(bild, x + 30, SYSTEME[1] + AB + 10)
    texte = [_text("= 120", 168, 270, y0), _text("Takt = 120", 600, 800, y0), _text("= 120", 1528, 1620, y0), _text("= 66", 528, 600, SYSTEME[1] + 30)]
    angaben = bp.angaben_lesen(bp.Seite(bild), texte)
    assert sorted((a["text"], a["metronom"]) for a in angaben) == [
        ("", dict(wert="", punkt=False, zahl=120, klammer=False)), ("Takt (120)", None)]


def test_lautstaerke_im_text():
    """Was als Lautstärke gilt: einzelne Zeichen, „p–f“ (erstes Mal leise, bei der Wiederholung laut), ein Wort davor
    oder dahinter – aber keine gewöhnlichen Wörter, keine Studierzeichen und nicht zwei Angaben nebeneinander."""
    for text, erwartet in {"mf": ("", ["mf"], ""), "p-f": ("", ["p", "f"], ""), "mf – ff": ("", ["mf", "ff"], ""),
                           "p一f": ("", ["p", "f"], ""), "sempre p": ("sempre", ["p"], ""), "p subito": ("", ["p"], "subito"),
                           "poco a poco f": ("poco a poco", ["f"], ""), " sfz,": ("", ["sfz"], "")}.items():
        assert bp.lautstaerke_im_text(text) == erwartet, text
    for text in ("ff p", "fmf", "dolce", "Fine", "F", "P", "pf", "f 3", "rit.", "a tempo", ""):
        assert bp.lautstaerke_im_text(text) is None, text


def _buchstabe(bild, x, y, zeichen):
    """Schräger Strich als Ersatz für p, f, m oder den Bindestrich ab x, Oberkante y. Rückgabe: rechter Rand."""
    if zeichen == "-":
        cv2.line(bild, (x, y + 26), (x + 12, y + 26), 0, 3)
        return x + 13
    schraeg, hoch, dicke = {"p": (10, 44, 6), "f": (20, 44, 6), "m": (24, 20, 8)}[zeichen]
    cv2.line(bild, (x + 4, y + 44 if zeichen != "m" else y + 38), (x + 4 + schraeg, y + (44 if zeichen != "m" else 38) - hoch), 0, dicke)
    return x + 8 + schraeg


def _wie_ocr(bild, mit_wert=False):
    """Liest die Ersatzbuchstaben an ihrer Form wieder zurück."""
    n, _, teile, _ = cv2.connectedComponentsWithStats((bild < 128).astype(np.uint8), connectivity=8)
    text = "".join("-" if h < 8 else "p" if b < 21 else "f" if h > 35 else "m" for _, _, b, h, _ in sorted(map(tuple, teile[1:])))
    return (text, 0.97) if mit_wert else text


def test_lautstaerken_gefunden(monkeypatch):
    bild = _seite()

    def schreiben(x, y, text, luecke=5):
        for z in text:
            x = _buchstabe(bild, x, y, z) + (9 if z == "-" else luecke)
        return x

    tief = [y0 + 4 * AB + 50 for y0 in SYSTEME]
    schreiben(100, tief[0], "mf")
    schreiben(450, tief[0], "p-f", luecke=9)
    x = schreiben(800, tief[0], "f") + 3                       # „f mf“ dicht nebeneinander: Ende einer Gabel, nächste Note
    schreiben(x, tief[0], "mf")
    cv2.ellipse(bild, (511, SYSTEME[1] + 2 * AB), (12, 8), -25, 0, 360, 0, 2)
    cv2.line(bild, (500, SYSTEME[1] + 2 * AB), (500, tief[1] + 8), 0, 2)      # der Hals reicht bis an das „f“
    schreiben(472, tief[1], "f")
    _gabel(bild, 800, 1000, tief[1] + 22, crescendo=False)                    # das „p“ klebt am Ende der Gabel
    schreiben(1001, tief[1], "p")
    for x in (150, 220, 290):                                                  # tiefe Noten sind keine Lautstärken
        _note(bild, x, SYSTEME[2] + 5 * AB)
        cv2.line(bild, (x - 18, SYSTEME[2] + 5 * AB), (x + 18, SYSTEME[2] + 5 * AB), 0, 2)
    schreiben(1100, tief[2], "mpfp")                                            # steht hier für „dolce“
    monkeypatch.setattr(bp, "texte_lesen", lambda seite: [dict(text="dolce", x0=1095, x1=1240, y0=tief[2] - 5, y1=tief[2] + 50)])
    monkeypatch.setattr(bp, "_ocr_zeile", _wie_ocr)
    seite = bp.Seite(bild)
    funde = sorted((round(float(seite.systeme[f["system"]][0]["verlauf"](1000))) // 100, f["x"], "–".join(f["zeichen"]))
                   for f in bp.dynamik_suchen(seite))
    assert [(z, t) for z, _, t in funde] == [(3, "mf"), (3, "p–f"), (3, "f"), (3, "mf"), (7, "f"), (7, "p")], funde
    assert abs(funde[0][1] - 100) <= 6 and abs(funde[1][1] - 450) <= 6 and abs(funde[2][1] - 800) <= 6, funde


def test_leeres_zeilenende():
    """Notenlinien, die hinter dem letzten Taktstrich leer weiterlaufen – nicht: Strich am Ende, neue Tonart dahinter."""
    bild = np.full((1500, 2000), 255, np.uint8)
    for i, y0 in enumerate(SYSTEME):
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in (80, 660, 1240, 1840) + ((1920,) if i == 1 else ()):
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
        for x in range(150, 1800, 97):
            _note(bild, x, y0 + 3 * AB)
        _buchstabe(bild, 1850, y0 + 4 * AB + 40, "f")          # darunter darf etwas stehen
    cv2.line(bild, (1866, SYSTEME[2] + 5), (1866, SYSTEME[2] + 50), 0, 3)
    cv2.circle(bild, (1872, SYSTEME[2] + 44), 7, 0, 3)
    seite = bp.Seite(bild)
    enden = {round(float(s[0]["verlauf"](1000))) // 100: bp.leeres_zeilenende(seite, k) for k, s in enumerate(seite.systeme)}
    assert abs(enden[3] - 1841) <= 2 and enden[7] is None and enden[11] is None, enden
