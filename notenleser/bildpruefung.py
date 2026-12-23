"""Prüfungen der Notenerkennung am Bild (bereinigte Seite):
  - Mehrtaktpausen: dicker Balken auf der Mittellinie, Zahl mittig darüber (auch „1“).
  - Pausenform: Höhe eines Pausenzeichens (Viertel- oder Achtelpause).
  - Faulenzer (Taktwiederholungszeichen), auch über einen Taktstrich (zwei Takte).
  - Wiederholungszeichen (dicker Taktstrich mit zwei Punkten) und Volta-Klammern mit ihrer Zahl.
  - Texte: Titel und Stimme im Kopf der Seite, Vortrags- und Tempoangaben, eingerahmte Studierzeichen.
  - Metronomangaben („Allegro ♩ = 126“): Note am Bild (voll, hohl, punktiert, Fähnchen), Wort und Zahl als Text.
  - Gegenprobe Notenkopf: Gibt es an der Stelle einer Note wirklich einen Notenkopf?
"""
import re, sys
import cv2, numpy as np
import xml.etree.ElementTree as ET
sys.path.insert(0, __import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), '..'))
import kerne  # noqa: F401 – Einstellungen für onnxruntime, bevor rapidocr es lädt
from notenscanner.verarbeitung import notenlinien_masse
from notenscanner.linien import notensysteme_finden

_ocr = None


OCR_FEHLER = ""


def _ocr_holen():
    global _ocr
    if _ocr is None:
        import logging
        from rapidocr import RapidOCR
        _ocr = RapidOCR()
        logging.getLogger("RapidOCR").setLevel(logging.ERROR)
    return _ocr


def _ocr_aufruf(bild, suchen=True):
    """Texterkennung auf ein Graubild. suchen=False: Das Bild ist schon genau eine Textzeile. Beide Schalter stehen
    immer dabei – rapidocr behält sie sonst vom letzten Aufruf, und die nächste Seite bliebe ohne Text."""
    return _ocr_holen()(cv2.cvtColor(bild, cv2.COLOR_GRAY2BGR), use_det=suchen, use_cls=suchen, use_rec=True)


def _ocr_lesen(bild):
    """Text in einem kleinen Bildausschnitt lesen (rapidocr). Fehlt die Texterkennung oder schlägt
    sie fehl, kommt "" zurück – die Erkennung der Noten läuft dann ohne diese Zugabe weiter."""
    global OCR_FEHLER
    if OCR_FEHLER:
        return ""
    try:
        h, w = bild.shape
        f = 72 / max(h, 1)
        gross = cv2.resize(bild, None, fx=f, fy=f, interpolation=cv2.INTER_CUBIC)
        gross = cv2.copyMakeBorder(gross, 30, 30, 30, 30, cv2.BORDER_CONSTANT, value=255)
        erg = _ocr_aufruf(gross)
        return " ".join(getattr(erg, "txts", None) or [])
    except Exception as fehler:
        OCR_FEHLER = f"{type(fehler).__name__}: {fehler}"
        return ""


def _linien_nachfuehren(maske, systeme, ab):
    """Die berechneten Notenlinien liegen an den Zeilenenden manchmal bis zu einem halben Linienabstand
    daneben (die Kurve stützt sich dort auf wenige Messstellen, etwa neben Schlüssel und Vorzeichen).
    Dann bleiben die Linien beim Entfernen stehen und alles, was „über“ oder „in“ der Zeile gemessen
    wird, verrutscht. Hier wird je Zeile in schmalen Streifen nachgemessen, um wie viel alle fünf Linien
    gemeinsam versetzt sind, und der Verlauf entsprechend berichtigt. Rückgabe: größter Versatz je System."""
    h, w = maske.shape
    breite = max(8, int(2 * ab))
    spiel = int(0.6 * ab)
    groesste = []
    for system in systeme:
        zentren, versatz = [], []
        for x0 in range(0, w, breite):
            x1 = min(w, x0 + breite)
            mitte = (x0 + x1) / 2
            ys = [float(linie["verlauf"](mitte)) for linie in system]
            a, b = int(ys[0] - spiel) - 2, int(ys[4] + spiel) + 3
            if a < 0 or b > h:
                continue
            profil = maske[a:b, x0:x1].sum(axis=1).astype(float)
            bester, wert = 0, -1.0
            for d in sorted(range(-spiel, spiel + 1), key=abs):       # bei Gleichstand der kleinere Versatz
                summe = sum(profil[int(round(y + d)) - a] for y in ys)
                if summe > wert + 0.5:
                    bester, wert = d, summe
            if wert >= 0.75 * 5 * (x1 - x0):                          # hier stehen wirklich fünf Linien
                zentren.append(mitte)
                versatz.append(bester)
        if len(zentren) < 3:
            groesste.append(0)
            continue
        roh = np.array(versatz, dtype=float)
        glatt = np.array([np.median(roh[max(0, i - 2):i + 3]) for i in range(len(roh))])
        groesste.append(float(np.abs(glatt).max()))
        if not np.any(np.abs(glatt) >= 1):
            continue
        stellen = np.array(zentren)
        for linie in system:
            linie["verlauf"] = (lambda x, f=linie["verlauf"], sx=stellen, sd=glatt: f(x) + np.interp(x, sx, sd))
    return groesste


class Seite:
    def __init__(self, bild):
        self.bild = bild
        self.maske = (bild < 128).astype(np.uint8)
        dicke, luecke = notenlinien_masse(self.maske)[:2]
        self.ab = dicke + luecke
        self.systeme = notensysteme_finden(self.maske, self.ab, dicke)
        self.nachgefuehrt = _linien_nachfuehren(self.maske, self.systeme, self.ab)

    @property
    def ohne(self):
        """Die ganze Seite als Maske ohne Notenlinien: In den Linienzonen bleibt nur, was zu einem
        senkrechten Lauf gehört, der länger ist als eine Linie dick (Zeichen, die die Linie kreuzen)."""
        if getattr(self, "_ohne", None) is None:
            m = self.maske
            h, w = m.shape
            dicke = max(2, int(round(self.ab * 0.12)) + 1)
            lang = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((dicke + 2, 1), np.uint8))
            zone = np.zeros_like(m)
            xs = np.arange(w)
            for system in self.systeme:
                for linie in system:
                    ys = np.floor(np.asarray(linie["verlauf"](xs), dtype=float)).astype(int)
                    for d in range(-dicke, dicke + 2):     # lückenlos (Rundung auf .5 ließ sonst Zeilen aus)
                        zone[np.clip(ys + d, 0, h - 1), xs] = 1
            self._ohne = np.where(zone > 0, m & lang, m).astype(np.uint8)
        return self._ohne

    def linien_da(self, k):
        """Für jede Spalte: Stehen dort die Notenlinien von System k? (Eine Zeile kann aus zwei Stücken
        bestehen – etwa wenn das Trio nach einer Lücke neu ansetzt –, und rechts neben dem Zeilenende
        stehen oft Angaben wie „D.S. al Coda“ auf Höhe der Linien: die gehören nicht „in“ die Zeile.)"""
        if not hasattr(self, "_linien_da"):
            self._linien_da = {}
        if k not in self._linien_da:
            h, w = self.maske.shape
            xs = np.arange(w)
            treffer = np.zeros(w, np.int32)
            spiel = max(2, int(round(0.25 * self.ab)))     # am Zeilenrand liegt die berechnete Linie oft etwas daneben
            for linie in self.systeme[k]:
                ys = np.clip(np.round(np.asarray(linie["verlauf"](xs), dtype=float)).astype(int), spiel, h - 1 - spiel)
                da = np.zeros(w, bool)
                for d in range(-spiel, spiel + 1):
                    da |= self.maske[ys + d, xs] > 0
                treffer += da
            breite = max(5, int(2 * self.ab))
            da = np.convolve((treffer >= 4).astype(float), np.ones(breite) / breite, mode="same") > 0.7
            # kurze Stücke (Text, der zufällig auf Linienhöhe Tinte hat) zählen nicht
            start = None
            for x in range(w + 1):
                if x < w and da[x]:
                    start = x if start is None else start
                elif start is not None:
                    if x - start < 6 * self.ab:
                        da[start:x] = False
                    start = None
            self._linien_da[k] = da
        return self._linien_da[k]

    def x_bereich(self, k):
        """Linkes und rechtes Ende der Notenlinien von System k (über alle Stücke der Zeile)."""
        idx = np.flatnonzero(self.linien_da(k))
        return (int(idx[0]), int(idx[-1])) if idx.size else (0, self.maske.shape[1] - 1)

    def ausserhalb(self, x, y, rand=0.3):
        """Liegt der Punkt außerhalb der Notenzeilen (darüber, darunter oder neben einem Zeilenende)?"""
        k = self.system_bei(x, y)
        oben, unten = float(self.systeme[k][0]["verlauf"](x)), float(self.systeme[k][4]["verlauf"](x))
        if not (oben - rand * self.ab <= y <= unten + rand * self.ab):
            return True
        da = self.linien_da(k)
        a, b = max(0, int(x - self.ab)), min(len(da), int(x + self.ab) + 1)
        return not da[a:b].any()

    def system_ueber(self, x, y):
        """Das System, zu dem ein Zeichen bei (x, y) gehört: steht es auf Höhe einer Zeile (daneben), diese –
        sonst die nächste Zeile darunter (Zeichen stehen über ihrer Zeile), unter der letzten diese."""
        reihen = sorted(range(len(self.systeme)), key=lambda k: float(self.systeme[k][2]["verlauf"](x)))
        for k in reihen:
            if y <= float(self.systeme[k][4]["verlauf"](x)) + 0.3 * self.ab:
                return k
        return reihen[-1]

    def system_bei(self, x, y):
        """Nummer des Systems, dessen Mittellinie bei x am nächsten an y liegt."""
        return min(range(len(self.systeme)), key=lambda k: abs(float(self.systeme[k][2]["verlauf"](x)) - y))

    def linien_bei(self, x, y):
        """Notenlinien (y oben..unten) des Systems, dessen Mittellinie bei x am nächsten an y liegt."""
        bestes = self.systeme[self.system_bei(x, y)]
        return [float(li["verlauf"](x)) for li in bestes]

    def ohne_linien(self, a, b, xa, xb, ys):
        """Ausschnitt als Maske, Notenlinien entfernt; Pixel, die zu einem Zeichen gehören (senkrechter
        Lauf länger als die Liniendicke), bleiben erhalten."""
        m = self.maske[a:b, xa:xb].copy()
        dicke = max(2, int(round(self.ab * 0.12)) + 1)
        for y in ys:
            r0, r1 = int(round(y - dicke)) - a, int(round(y + dicke)) - a + 1
            if r1 <= 0 or r0 >= m.shape[0]:
                continue
            r0, r1 = max(0, r0), min(m.shape[0], r1)
            for x in range(m.shape[1]):
                spalte = self.maske[a:b, xa + x]
                for yy in range(r0, r1):
                    if not spalte[yy]:
                        continue
                    o = yy
                    while o > 0 and spalte[o - 1]:
                        o -= 1
                    u = yy
                    while u + 1 < len(spalte) and spalte[u + 1]:
                        u += 1
                    if u - o + 1 <= dicke + 1:
                        m[o:u + 1, x] = 0
        return m

    def zahl_ueber(self, x0, x1, ys, oben=True, y0=None, y1=None):
        """Zahl über (bzw. unter) dem Zeichen im Bereich x0..x1 (z. B. dem Balken einer
        Mehrtaktpause, senkrecht y0..y1), waagrecht mittig darüber. Ohne y0/y1: über bzw. unter dem
        Notensystem. Rückgabe: (Zahl oder None, Ziffern gefunden, wie sicher gelesen: 0..1)."""
        ab = self.ab
        if oben:
            a, b = ys[0] - 4.2 * ab, (y0 - 0.1 * ab) if y0 is not None else ys[1] - 0.15 * ab
        else:
            a, b = (y1 + 0.1 * ab) if y1 is not None else ys[3] + 0.15 * ab, ys[4] + 3.8 * ab
        a, b = int(max(0, a)), int(min(self.bild.shape[0], b))
        xa, xb = int(max(0, x0 - 1.2 * ab)), int(min(self.bild.shape[1], x1 + 1.2 * ab))
        if b <= a or xb <= xa:
            return None, False, 0.0
        m = self.ohne_linien(a, b, xa, xb, ys)
        # lange waagrechte Striche weg (Klammern, Rahmen); der Querstrich der „4“ und der Fuß der „2“ sind kürzer
        lang = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((1, int(3.2 * ab)), np.uint8))
        m = m & ~(lang > 0)
        n, lab, stats, _ = cv2.connectedComponentsWithStats(m, 8)
        mitte = (x0 + x1) / 2 - xa
        # breiter als eine Ziffer: In manchen Schriften berühren sich die Ziffern („23“)
        teile = [i for i in range(1, n) if 0.8 * ab <= stats[i, 3] <= 4.3 * ab and stats[i, 4] >= 0.3 * ab * ab
                 and stats[i, 2] <= 5 * ab and stats[i, 4] < 0.85 * stats[i, 2] * stats[i, 3]]
        if not teile:
            return None, False, 0.0
        haupt = min(teile, key=lambda i: abs(stats[i, 0] + stats[i, 2] / 2 - mitte))
        gruppe, offen = [haupt], True
        while offen:                                   # was auf derselben Höhe dicht daneben steht, gehört dazu
            links, rechts = min(stats[i, 0] for i in gruppe), max(stats[i, 0] + stats[i, 2] for i in gruppe)
            offen = [i for i in teile if i not in gruppe and max(stats[i, 0] - rechts, links - stats[i, 0] - stats[i, 2]) < 0.8 * ab
                     and min(stats[i, 1] + stats[i, 3], stats[haupt, 1] + stats[haupt, 3]) - max(stats[i, 1], stats[haupt, 1])
                     >= 0.6 * min(stats[i, 3], stats[haupt, 3])]
            gruppe += offen
        gx0 = min(stats[i, 0] for i in gruppe); gx1 = max(stats[i, 0] + stats[i, 2] for i in gruppe)
        gy0 = min(stats[i, 1] for i in gruppe); gy1 = max(stats[i, 1] + stats[i, 3] for i in gruppe)
        if abs((gx0 + gx1) / 2 - mitte) > max(1.5 * ab, (x1 - x0) / 2):
            return None, False, 0.0                    # nicht mittig über dem Balken
        ziffern = np.where(np.isin(lab, gruppe), 0, 255).astype(np.uint8)[gy0:gy1, gx0:gx1]

        def zahl(text):
            z = re.sub(r"[^0-9]", "", re.sub(r"[Oo]", "0", re.sub(r"[lI|]", "1", text)))
            return int(z) if z and len(z) <= 3 and 1 <= int(z) <= 200 else None
        # Der Ausschnitt ist genau eine Zahl: direkt lesen. Die Suche nach Text davor (_ocr_lesen) verschluckt bei den
        # fetten Ziffern des Notendrucks oft eine; sie ist nur noch der zweite Versuch.
        text, sicher = _ocr_zeile(ziffern, mit_wert=True)
        if zahl(text) is None or sicher < 0.5:
            zweite = zahl(_ocr_lesen(ziffern))
            if zweite is not None:
                return zweite, True, 0.9 if zweite == zahl(text) else 0.5
        return zahl(text), True, sicher if zahl(text) is not None else 0.0

    def zahl_bei(self, x, ys, oben, breite=3.2):
        """Zahl über bzw. unter dem System bei x (ältere Schnittstelle)."""
        return self.zahl_ueber(x - breite * self.ab / 2, x + breite * self.ab / 2, ys, oben)[0]


def mehrtaktbalken(seite, x, ys, von=None, bis=None):
    """Balken einer Mehrtaktpause nahe x: dicker, waagrechter, gefüllter Balken auf der Mittellinie
    (moderne Schreibweise); von, bis: Grenzen des Taktes, falls bekannt. Rückgabe (x0, x1, y0, y1) oder None."""
    ab = seite.ab
    a, b = int(max(0, ys[1] - 0.6 * ab)), int(min(seite.bild.shape[0], ys[3] + 0.6 * ab))
    xa, xb = int(max(0, x - 6 * ab)), int(min(seite.bild.shape[1], x + 8 * ab))
    if von is not None and bis is not None:
        xa, xb = int(max(0, von + 2)), int(min(seite.bild.shape[1], bis - 1))      # der ganze Takt, sonst fehlt ein Stück
    if b <= a or xb <= xa:
        return None
    m = seite.maske[a:b, xa:xb]
    kern = np.ones((max(2, int(round(0.35 * ab))), max(3, int(round(1.5 * ab)))), np.uint8)
    dick = cv2.morphologyEx(m, cv2.MORPH_OPEN, kern)   # nur dicke, breite Flächen bleiben
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dick, 8)
    kandidaten = []
    for i in range(1, n):
        bx, by, bw, bh, fl = stats[i]
        mitte_y = a + by + bh / 2
        if (bw >= 2.0 * ab and bh <= 1.3 * ab and ys[1] - 0.3 * ab <= mitte_y <= ys[3] + 0.3 * ab
                and fl >= 0.75 * bw * bh):
            kandidaten.append((abs(xa + bx + bw / 2 - x), xa + bx, xa + bx + bw, a + by, a + by + bh))
    if not kandidaten:
        return None
    return min(kandidaten)[1:]


def kirchenpause(seite, x, ys):
    """Alte Schreibweise: gefüllter Block über einen (2 Takte) oder zwei Zwischenräume (4 Takte),
    mehrere Blöcke nebeneinander für größere Zahlen. Rückgabe (x0, x1) aller Blöcke nahe x oder None."""
    ab = seite.ab
    a, b = int(max(0, ys[0] - 0.3 * ab)), int(min(seite.bild.shape[0], ys[4] + 0.3 * ab))
    xa, xb = int(max(0, x - 3 * ab)), int(min(seite.bild.shape[1], x + 3 * ab))
    if b <= a or xb <= xa:
        return None
    m = seite.maske[a:b, xa:xb]
    k = max(2, int(round(0.45 * ab)))
    dick = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((k, k), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dick, 8)
    bloecke = []
    for i in range(1, n):
        bx, by, bw, bh, fl = stats[i]
        if 0.8 * ab <= bh <= 2.3 * ab and 0.4 * ab <= bw <= 1.6 * ab and fl >= 0.85 * bw * bh:
            bloecke.append((xa + bx, xa + bx + bw, a + by, a + by + bh))
    if not bloecke:
        return None
    naechster = min(bloecke, key=lambda q: abs((q[0] + q[1]) / 2 - x))
    gruppe = [q for q in bloecke if abs((q[0] + q[1]) / 2 - (naechster[0] + naechster[1]) / 2) <= 3 * ab]
    return (min(q[0] for q in gruppe), max(q[1] for q in gruppe),
            min(q[2] for q in gruppe), max(q[3] for q in gruppe))


def mehrtaktpause_bei(seite, x, y, von=None, bis=None):
    """Mehrtaktpause an der Stelle einer gelesenen Pause? Erkennt den modernen Balken (Zahl meist
    darüber, auch „1“) und die alten Blöcke (Zahl meist darunter). Ohne solches Zeichen zählt nur
    eine Zahl ab 2 unter dem System (über dem System könnte es eine Volten-Nummer sein).
    von, bis: Grenzen des Taktes, falls bekannt (sonst gewönne bei zwei Mehrtaktpausen nebeneinander zweimal dieselbe).
    Rückgabe: None = keine Mehrtaktpause; sonst (Anzahl oder None wenn unlesbar, x0, x1, wie sicher: 0..1)."""
    ab = seite.ab
    ys = seite.linien_bei(x, y)
    balken = mehrtaktbalken(seite, x, ys, von, bis)
    if balken is not None:
        x0, x1, y0, y1 = balken
        n, gefunden, sicher = seite.zahl_ueber(x0, x1, ys, True, y0, y1)
        if n is None and not gefunden:
            n, gefunden, sicher = seite.zahl_ueber(x0, x1, ys, False, y0, y1)
        return n, x0, x1, sicher
    block = kirchenpause(seite, x, ys)
    if block is not None:
        x0, x1, y0, y1 = block
        n, gefunden, sicher = seite.zahl_ueber(x0, x1, ys, False, y0, y1)
        if n is None and not gefunden:
            n, gefunden, sicher = seite.zahl_ueber(x0, x1, ys, True, y0, y1)
    else:
        x0, x1 = x - 0.8 * ab, x + 0.8 * ab
        n, gefunden, sicher = seite.zahl_ueber(x0, x1, ys, False)
    if n is not None and n >= 2:
        return n, x0, x1, sicher
    return None


def faulenzer_suchen(seite):
    """Faulenzer (Taktwiederholungszeichen) auf der ganzen Seite: dicker, nach rechts ansteigender
    Schrägstrich (oder zwei) mit einem Punkt links oben und einem rechts unten, mitten im System.
    Gesucht wird von den Punktpaaren aus – das klappt bei steilen und flachen, dicken und dünnen
    Zeichen (geprüft mit fünf Notenschriften und echten Vereinsnoten). Steht das Zeichen auf einem
    Taktstrich, ist es ein Zweitakt-Faulenzer.
    Rückgabe: Liste von {x, y, system, taktstrich}."""
    if not seite.systeme:
        return []
    import math
    ab = seite.ab
    ohne = Kopfpruefer(seite).ohne
    # lange senkrechte Striche (Taktstriche, Hälse) getrennt halten: Ein Taktstrich durch das Zeichen
    # (Zweitakt-Faulenzer) würde die Schrägstriche sonst zu einem systemhohen Gebilde verbinden
    senkrecht = cv2.morphologyEx(ohne, cv2.MORPH_OPEN, np.ones((max(3, int(round(2.8 * ab))), 1), np.uint8))
    ohne = ohne & (1 - senkrecht)
    n, lab, st, cent = cv2.connectedComponentsWithStats(ohne, 8)
    punkte = []
    for i in range(1, n):
        x, y, w, h, fl = st[i]
        if not (0.05 * ab * ab <= fl <= 0.75 * ab * ab and 0.18 * ab <= w <= 1.0 * ab and 0.18 * ab <= h <= 1.0 * ab):
            continue
        if fl < 0.5 * w * h or not (0.45 <= w / h <= 2.2):
            continue
        px, py = cent[i]
        linien = seite.linien_bei(px, py)
        if not (linien[0] - 0.4 * ab <= py <= linien[4] + 0.4 * ab):
            continue
        punkte.append((float(px), float(py), i, seite.system_bei(px, py)))
    punkte.sort()
    funde = []
    for a, (lx, ly, li, ls) in enumerate(punkte):
        for rx, ry, ri, rs in punkte[a + 1:]:
            if rx - lx > 3.2 * ab:
                break
            if rs != ls or not (0.6 * ab <= rx - lx <= 3.2 * ab and 0.25 * ab <= ry - ly <= 1.9 * ab):
                continue
            treffer = set()                            # Zeichen, die die Verbindung der Punkte kreuzen
            for t in np.linspace(0.15, 0.85, 25):
                qx, qy = int(round(lx + t * (rx - lx))), int(round(ly + t * (ry - ly)))
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        if 0 <= qy + dy < lab.shape[0] and 0 <= qx + dx < lab.shape[1]:
                            k = lab[qy + dy, qx + dx]
                            if k and k not in (li, ri):
                                treffer.add(int(k))
            teile = list(treffer)
            if not teile:
                continue
            mx_, my_ = int(round((lx + rx) / 2)), int(round((ly + ry) / 2))
            fenster = senkrecht[max(0, my_ - int(ab)):my_ + int(ab), max(0, mx_ - int(0.7 * ab)):mx_ + int(0.7 * ab) + 1]
            taktstrich = bool(fenster.any())             # Taktstrich mitten durch: Zweitakt-Faulenzer
            x0 = min(st[k, 0] for k in teile); x1 = max(st[k, 0] + st[k, 2] for k in teile)
            y0 = min(st[k, 1] for k in teile); y1 = max(st[k, 1] + st[k, 3] for k in teile)
            if (y1 - y0) > 3.5 * ab or (x1 - x0) > 3.5 * ab:
                continue
            # jeder Strich für sich: lang gestreckt, nach rechts ansteigend, gefüllt (kein hohler Notenkopf)
            striche_gut, alle_x, alle_y = True, [], []
            for k in teile:
                ys_, xs_ = np.nonzero(lab[st[k, 1]:st[k, 1] + st[k, 3], st[k, 0]:st[k, 0] + st[k, 2]] == k)
                xs_, ys_ = xs_ + st[k, 0], ys_ + st[k, 1]
                alle_x.append(xs_); alle_y.append(ys_)
                if len(xs_) < 0.05 * ab * ab:
                    continue                           # Krümel (z. B. Rest einer Notenlinie)
                cx_, cy_ = xs_.mean(), ys_.mean()
                ew, ev = np.linalg.eigh(np.cov(np.vstack([xs_ - cx_, ys_ - cy_])))
                streck = math.sqrt(ew[1] / max(ew[0], 1e-6))
                winkel = math.degrees(math.atan2(-ev[1, 1], ev[0, 1])) % 180
                huelle = cv2.convexHull(np.column_stack([xs_, ys_]).astype(np.int32))
                voll = len(xs_) / max(1.0, cv2.contourArea(huelle))
                dicke = len(xs_) / max(1.0, math.hypot(xs_.max() - xs_.min(), ys_.max() - ys_.min())) / ab
                if not (15 <= winkel <= 85 and streck >= 2.2 and voll >= 0.6 and dicke >= 0.12):
                    striche_gut = False
            xs_, ys_ = np.concatenate(alle_x), np.concatenate(alle_y)
            hoehe, breite = (ys_.max() - ys_.min() + 1) / ab, (xs_.max() - xs_.min() + 1) / ab
            cx, cy = xs_.mean(), ys_.mean()
            mx, my = (lx + rx) / 2, (ly + ry) / 2
            linien = seite.linien_bei(mx, my)
            if (striche_gut and 1.35 <= hoehe <= 3.2 and breite <= (2.8 if len(teile) == 1 else 3.4)
                    and abs(cx - mx) <= 0.7 * ab and abs(cy - my) <= 0.8 * ab and abs(my - linien[2]) <= 1.2 * ab):
                funde.append(dict(x=float(mx), y=float(my), system=ls, taktstrich=taktstrich))
    ergebnis = []                                      # mehrere Punktpaare am selben Zeichen zusammenfassen
    for f in sorted(funde, key=lambda f: (f["system"], f["x"])):
        if ergebnis and ergebnis[-1]["system"] == f["system"] and abs(ergebnis[-1]["x"] - f["x"]) < 1.5 * ab:
            ergebnis[-1]["taktstrich"] = ergebnis[-1]["taktstrich"] or f["taktstrich"]
            continue
        ergebnis.append(f)
    for f in ergebnis:                                 # Taktstriche links und rechts (Ausdehnung des Takts)
        f["von"], f["bis"] = _taktgrenzen(seite, senkrecht, f["x"], f["y"], ab)
    return ergebnis


def _taktgrenzen(seite, senkrecht, x, y, ab):
    """x der nächsten Taktstriche links und rechts von x (Striche über das ganze System); ein
    Taktstrich genau unter dem Zeichen (Zweitakt-Faulenzer) zählt nicht. Ohne Fund: ±4 Linienabstände."""
    linien = seite.linien_bei(x, y)
    a, b = int(linien[0] + 0.3 * ab), int(linien[4] - 0.3 * ab)
    xa, xb = int(max(0, x - 16 * ab)), int(min(senkrecht.shape[1], x + 16 * ab))
    if b <= a or xb <= xa:
        return x - 4 * ab, x + 4 * ab
    spalten = np.nonzero(senkrecht[a:b, xa:xb].mean(axis=0) >= 0.9)[0] + xa
    links = [c for c in spalten if c < x - 0.8 * ab]
    rechts = [c for c in spalten if c > x + 0.8 * ab]
    return (float(max(links)) if links else x - 4 * ab), (float(min(rechts)) if rechts else x + 4 * ab)


# ----------------------------------------------------------------------------------------------
# Texte: Titel und Stimme im Kopf, Vortrags- und Tempoangaben, Studierzeichen
# ----------------------------------------------------------------------------------------------
INSTRUMENT_WORTE = ("trompete", "flügelhorn", "fluegelhorn", "flugelhorn", "tenorhorn", "bariton", "posaune", "tuba",
                    "horn", "klarinette", "flöte", "floete", "sax", "piston", "kornett", "cornet", "bass", "oboe",
                    "fagott", "euphonium", "schlagzeug", "trommel", "direktion", "trumpet", "trombone", "clarinet",
                    "flute", "bugel", "stimme")
_ERLAUBT = re.compile(r"^[A-Za-zÀ-ÖØ-öø-ÿ0-9 .,!?:;'’\"()\-–/&+=♭#]+$")


_NICHT_MUSIK = re.compile(r"(©|\bcopyright\b|\brechte\b|\brights\b|verlag|\bedition\b|artikel|\bdruck\b|\bnr\b|www\.|"
                          r"\bmusik\s*:|\bmusic\s*:|\btext\s*:|\bworte\s*:|\bwords\s*:|bearb|\barr\b|\barr\.|arrang|"
                          r"\bkomp|\bcompos|\bby\b|\bmelodie\b)", re.IGNORECASE)
_VON_NAME = re.compile(r"\bvon\s+[A-ZÄÖÜ]")           # „von Willy Trapp“


def texte_lesen(seite):
    """Alle Texte der Seite in einem Durchgang (rapidocr): Liste {x0, y0, x1, y1, text, sicher}.
    Fehlt die Texterkennung, kommt eine leere Liste zurück (die Notenerkennung läuft ohne sie weiter)."""
    global OCR_FEHLER
    if getattr(seite, "_texte", None) is not None:
        return seite._texte
    seite._texte = []
    if OCR_FEHLER:
        return seite._texte
    try:
        erg = _ocr_aufruf(seite.bild)
        boxen, worte, werte = getattr(erg, "boxes", None), getattr(erg, "txts", None), getattr(erg, "scores", None)
        if boxen is None or worte is None:
            return seite._texte
        for box, wort, wert in zip(boxen, worte, werte if werte is not None else [1.0] * len(worte)):
            box = np.asarray(box, dtype=float)
            seite._texte.append(dict(x0=float(box[:, 0].min()), y0=float(box[:, 1].min()), x1=float(box[:, 0].max()),
                                     y1=float(box[:, 1].max()), text=str(wort).strip(), sicher=float(wert)))
    except Exception as fehler:
        OCR_FEHLER = f"{type(fehler).__name__}: {fehler}"
    return seite._texte


def _buchstaben(text):
    return sum(1 for z in text if z.isalpha())


def _oberkante(seite):
    """y der obersten Notenlinie der ersten Zeile (bei Seitenmitte)."""
    mitte = seite.bild.shape[1] / 2
    return min(float(system[0]["verlauf"](mitte)) for system in seite.systeme)


def kopf_lesen(seite, texte=None):
    """Titel und Stimme aus dem Kopf der Seite: der größte Text über den Noten ist der Titel, ein Text
    mit einem Instrumentennamen die Stimme. Rückgabe {titel, stimme, instrument} (leer, wenn unklar);
    instrument ist die Stimmung für das Transponieren (b, es, f, c, c-bass, b-tief …)."""
    texte = texte_lesen(seite) if texte is None else texte
    if not seite.systeme:
        return {}
    ab, oben = seite.ab, _oberkante(seite)
    kopf = [t for t in texte if t["y1"] < oben - 1.0 * ab and _buchstaben(t["text"]) >= 3 and t["sicher"] >= 0.8
            and _ERLAUBT.match(t["text"])]
    if not kopf:
        return {}
    stimme = next((t for t in sorted(kopf, key=lambda t: (t["y0"], t["x0"]))
                   if any(w in t["text"].lower() for w in INSTRUMENT_WORTE) and len(t["text"]) <= 32
                   and not re.search(r"[+=!?]|//", t["text"])), None)
    rest = [t for t in kopf if t is not stimme and ":" not in t["text"]]
    titel = max(rest, key=lambda t: t["y1"] - t["y0"]) if rest else None
    # Der Titel ist deutlich größer als gewöhnlicher Text der Seite
    hoehen = sorted(t["y1"] - t["y0"] for t in texte if _buchstaben(t["text"]) >= 3)
    if titel is not None and hoehen and (titel["y1"] - titel["y0"]) < 1.25 * hoehen[len(hoehen) // 2]:
        titel = None
    aus = {}
    if titel is not None:
        name = re.sub(r"^\d+\.\s*", "", titel["text"]).strip(" .:-–")
        if name.isupper():
            name = " ".join(w.capitalize() if len(w) > 3 or i == 0 else w.lower() for i, w in enumerate(name.split()))
        if _buchstaben(name) >= 3 and not re.search(r"[+=]|//", name):
            aus["titel"] = name
    if stimme is not None:
        aus["stimme"] = stimme["text"].strip(" /,;:-–")
        aus["instrument"] = instrument_aus_text(aus["stimme"])
    return aus


def instrument_aus_text(text):
    """Stimmung eines Instruments aus der Stimmenbezeichnung („1. Trompete in B“, „Altsaxophon Es“)."""
    t = " " + text.lower().replace("♭", "b") + " "
    stimmung = None
    if re.search(r"\b(in\s+)?(bb|b)\b(?!\w)", t.replace("1. b", "")) or " in b" in t or t.rstrip().endswith(" b"):
        stimmung = "b"
    if re.search(r"\b(in\s+)?(es|eb)\b", t):
        stimmung = "es"
    if re.search(r"\bin\s+f\b", t) or t.rstrip().endswith(" f"):
        stimmung = "f"
    if re.search(r"\bin\s+c\b", t) or t.rstrip().endswith(" c"):
        stimmung = "c"
    tief = any(w in t for w in ("tenorhorn", "bariton", "euphonium", "tenorsax"))
    bass = any(w in t for w in ("tuba", "bass"))
    if "baritonsax" in t:
        return "es-tief"
    if "altsax" in t or "es-horn" in t or "althorn" in t:
        return "es"
    if any(w in t for w in ("posaune", "trombone", "fagott")):
        return "b-tief" if stimmung == "b" else "c-bass"
    if bass:
        return "b-bass" if stimmung == "b" else ("es-tief" if stimmung == "es" else "c-bass")
    if tief:
        return "c-bass" if stimmung == "c" else "b-tief"
    if stimmung:
        return stimmung
    if any(w in t for w in ("flöte", "floete", "flute", "oboe")):
        return "c"
    if "horn" in t and "flügel" not in t and "fluegel" not in t and "flugel" not in t:
        return "f"
    return "b"                                           # Trompete, Flügelhorn, Klarinette …


def _metronom_note(seite, x1, y):
    """Die Note einer Metronomangabe links vom „=“ (x1: dessen linker Rand, y: dessen Mitte): der lange, dünne Hals
    dicht davor, links unten daran der Kopf (voll oder hohl), rechts oben vielleicht ein Fähnchen, dahinter ein Punkt.
    Rückgabe {x0, y0, y1, wert, punkt} – wert "" heißt: Da steht eine Note, ihr Wert ist aber nicht klar – oder None."""
    ab, m = seite.ab, seite.maske
    links, oben = max(0, int(x1 - 4.4 * ab)), max(0, int(y - 3.6 * ab))
    n, lab, st, mitte = cv2.connectedComponentsWithStats(m[oben:int(y + 1.7 * ab), links:int(x1 - 0.1 * ab)], connectivity=8)
    for i in sorted(range(1, n), key=lambda i: -(st[i][0] + st[i][2])):  # von rechts: die nächste vor dem „=“
        bx, by, b, h, _ = st[i]
        if h < 1.5 * ab or x1 - links - (bx + b) > 2.5 * ab:
            continue                                    # zu klein, oder bis zum „=“ wäre mehr Platz als für einen Punkt
        z = np.pad((lab[by:by + h, bx:bx + b] == i).astype(np.uint8), 1)
        # Hals: die Spalten, in denen die Tinte fast über die ganze Höhe durchläuft (im Foto steht er leicht schief)
        lauf, laengste = np.zeros(b + 2, int), np.zeros(b + 2, int)
        for zeile in cv2.dilate(z, np.ones((1, 3), np.uint8)):
            lauf = (lauf + 1) * zeile
            laengste = np.maximum(laengste, lauf)
        hals = np.flatnonzero(laengste >= max(0.55 * h, 1.2 * ab))
        if hals.size:                                   # eine Klammer davor hat auch ein gerades Stück: der letzte zählt
            hals = hals[int(np.flatnonzero(np.diff(hals, prepend=-9) > 1)[-1]):]
        if hals.size == 0 or hals[-1] - hals[0] > 0.35 * ab + 2:
            continue
        ha, hb = int(hals[0]) + 1, max(int(hals[0]) + 1, int(hals[-1]) - 1)
        # Kopf: unten links am Hals. Seine Höhe steht in den Spalten dicht am Hals – weiter links klebt manchmal „(“.
        unten = 1 + int(0.5 * h)
        nah = np.flatnonzero(z[unten:, max(1, ha - int(0.25 * h)):max(2, ha - int(0.04 * h))].any(axis=1))
        if nah.size == 0 or unten + nah[-1] < 0.85 * h:
            continue                                    # da sitzt nichts: ein Buchstabe oder ein Strich
        ka, kh = unten + int(nah[0]), int(nah[-1] - nah[0] + 1)
        spalten = np.flatnonzero(z[ka:ka + kh, :hb + 1].any(axis=0))
        kb = min(hb + 1 - int(spalten[0]), int(1.45 * kh), int(0.52 * h))
        if not (0.16 * h <= kh <= 0.5 * h and kb >= 0.22 * h):
            continue
        kopf = z[ka:ka + kh, hb + 1 - kb:hb + 1]
        # voll oder hohl: ein Loch im Kopf – oder, wenn sein Rand im Druck gerissen ist, nirgends dicke Tinte
        kopf = np.pad(kopf, 1)
        konturen, baum = cv2.findContours(kopf, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        loch = 0.0
        for kontur, eintrag in zip(konturen, baum[0]):
            if eintrag[3] < 0:
                continue
            flaeche = cv2.contourArea(kontur) / (kh * kb)
            loch = max(loch, flaeche)
            if flaeche < 0.05:                          # ein weißer Fleck im Druck: zumalen
                cv2.drawContours(kopf, [kontur], -1, 1, cv2.FILLED)
        dick = float(cv2.distanceTransform(kopf, cv2.DIST_L2, 5).max()) / kh
        kopfart = "half" if loch >= 0.05 or dick <= 0.27 else "quarter" if dick >= 0.33 and loch <= 0.03 else ""
        # Fähnchen: Tinte rechts vom Hals, solange sie nicht nur ein Fleck ist
        spalte = min(b + 1, hb + 1 + max(1, int(0.07 * h)))
        kanten = np.diff(np.concatenate([[0], z[1:1 + int(0.7 * h), spalte], [0]]).astype(int))
        fahnen = sum(1 for u, o in zip(np.flatnonzero(kanten == 1), np.flatnonzero(kanten == -1)) if o - u >= max(2, 0.03 * h))
        wert = kopfart if fahnen == 0 else "eighth" if fahnen == 1 and kopfart == "quarter" else ""
        kopf_mitte = by + ka - 1 + kh / 2
        punkt = any(j != i and 0.16 * ab <= st[j][2] <= 0.7 * ab and 0.16 * ab <= st[j][3] <= 0.7 * ab
                    and st[j][4] >= 0.55 * st[j][2] * st[j][3] and st[j][0] >= bx + hb - 1
                    and abs(mitte[j][1] - kopf_mitte) <= max(0.5 * kh, 0.3 * ab) for j in range(1, n))
        return dict(x0=links + bx + hb - kb, y0=oben + by, y1=oben + by + h, wert=wert, punkt=punkt)
    return None


def _ocr_zeile(bild, mit_wert=False):
    """Eine Textzeile in einem engen Ausschnitt lesen: ohne die Suche nach Text (_ocr_lesen), nur das Lesen selbst.
    mit_wert: (Text, Sicherheit) statt nur des Texts."""
    global OCR_FEHLER
    text, wert = "", 0.0
    if not OCR_FEHLER and min(bild.shape) >= 4:
        try:
            rand = max(3, bild.shape[0] // 8)
            bild = cv2.copyMakeBorder(bild, rand, rand, 2 * rand, 2 * rand, cv2.BORDER_CONSTANT, value=255)
            erg = _ocr_aufruf(bild, suchen=False)
            text = " ".join(getattr(erg, "txts", None) or [])
            wert = min(map(float, getattr(erg, "scores", None) or [0.0]))
        except Exception as fehler:
            OCR_FEHLER = f"{type(fehler).__name__}: {fehler}"
    return (text, wert) if mit_wert else text


TAKTNENNER, TAKTZAEHLER = (2, 4, 8, 16), (1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 15)


def taktart_bei(seite, x, y):
    """Taktangabe an der Stelle (x, y): (Zähler, Nenner, Zeichen, wie sicher gelesen: 0..1) oder None, wenn dort nichts
    Lesbares steht. Zeichen: "common" für C, "cut" für ¢, sonst "". homr liest nur den Nenner und schätzt den Zähler
    aus den Takten danach – das geht nicht, wenn dort nur Pausen stehen, und „3/4 nach 4/4“ hält es für dasselbe.
    Die Stelle kennt homr nur ungefähr (in engen Zeilen bis zu anderthalb Linienabstände daneben)."""
    beste = None
    for d in (0, -0.7, 0.7, -1.4, 1.4, 2.0):
        erg = _taktart_an(seite, x + d * seite.ab, y)
        if erg and (beste is None or erg[3] > beste[3]):
            beste = erg
        if beste and beste[3] >= 0.8:
            break
    return beste


def _taktart_an(seite, x, y):
    ab = seite.ab
    ys = seite.linien_bei(x, y)
    h, w = seite.maske.shape
    a, b = int(max(0, ys[0] - 1.3 * ab)), int(min(h, ys[4] + 1.3 * ab))
    xa, xb = int(max(0, x - 3.6 * ab)), int(min(w, x + 3.6 * ab))
    if b - a < 5 * ab or xb - xa < 4 * ab:
        return None
    mit, ohne = seite.maske[a:b, xa:xb].copy(), seite.ohne_linien(a, b, xa, xb, ys)
    linie = [int(round(v - a)) for v in ys]
    x0, dicke = x - xa, max(2, int(round(ab * 0.12)) + 1)

    # Was jenseits eines Taktstrichs steht (Fähnchen der letzten Note), gehört nicht dazu. Er ist im Foto etwas schief,
    # aber schmal, und zur Taktangabe hin ist daneben nichts – anders als bei den Bögen von 6 und 8 oder den Hälsen
    # der 4, die übereinander auch eine volle Spalte ergeben. Die Taktangabe steht rechts von ihm.
    frei = [r for r in range(linie[0], linie[4]) if min(abs(r - v) for v in linie) > dicke]
    links, rechts, nah = 0, mit.shape[1], int(0.35 * ab)
    for c in np.flatnonzero(cv2.dilate(mit, np.ones((1, 3), np.uint8))[linie[0]:linie[4]].mean(axis=0) > 0.92):
        davor = c < x0 + 0.9 * ab
        schmal = mit[frei, max(0, c - nah):c + nah + 1].sum(axis=1) <= 0.35 * ab
        rand = [int(np.flatnonzero(mit[r, c:] == 0)[0]) if davor else int(np.flatnonzero(mit[r, :c + 1][::-1] == 0)[0])
                for r in frei if mit[r, c] and not mit[r, c:].all() and not mit[r, :c + 1].all()]
        dick = int(np.median(rand)) if rand else 0
        daneben = ohne[frei, c + dick + 1:c + dick + 1 + nah] if davor else ohne[frei, max(0, c - dick - nah):max(0, c - dick)]
        if schmal.mean() > 0.6 and daneben.size and daneben.mean() < 0.04:
            links, rechts = (max(links, c + dick), rechts) if davor else (links, min(rechts, c - dick + 1))
    for m in (mit, ohne):
        m[:, :links], m[:, rechts:] = 0, 0

    def spalten(o, u, luecke=0.3):
        """Zusammenhängende Tinte (Lücken bis luecke Linienabstände) in den Zeilen o..u, die x am nächsten liegt: (von, bis)."""
        da = np.flatnonzero(ohne[max(0, o):u].any(axis=0))
        gruppen = np.split(da, np.flatnonzero(np.diff(da) > luecke * ab + 1) + 1) if len(da) else []
        abstand = {(int(g[0]), int(g[-1])): max(g[0] - x0, x0 - g[-1], 0) for g in gruppen}
        beste = min(abstand, key=abstand.get, default=None)
        return beste if beste is not None and abstand[beste] < 1.0 * ab else None

    # „C“ reicht nur von der zweiten bis zur vierten Linie; bei „¢“ ragt bloß der Strich darüber hinaus. (Bogen und
    # Punkt des C hängen nur an den Notenlinien zusammen: größere Lücke.)
    innen = spalten(linie[1], linie[3], 0.7)
    if innen and 1.2 * ab <= innen[1] - innen[0] <= 2.8 * ab and innen[0] > 0 and innen[1] < mit.shape[1] - 1:
        breite = innen[1] - innen[0]
        bogen = mit[linie[1]:linie[3], innen[0]:innen[0] + int(0.45 * breite) + 1]
        hohl = mit[linie[2] + dicke:linie[2] + int(0.45 * ab), innen[0] + int(0.4 * breite):innen[1] - int(0.3 * breite)]
        rand = [np.flatnonzero(ohne[o:u, innen[0]:innen[1] + 1].any(axis=0)) for o, u in (
            (int(linie[0] + 0.25 * ab), int(linie[1] - 0.35 * ab)), (int(linie[3] + 0.35 * ab), int(linie[4] - 0.25 * ab)))]
        # was über das C hinausragt, ist nur der Strich in der Mitte – am Rand wäre es ein Notenhals
        if (all(not len(r) or r[-1] - r[0] <= 0.45 * ab and 0.25 * breite < (r[0] + r[-1]) / 2 < 0.8 * breite for r in rand)
                and bogen.any(axis=1).mean() > 0.8 and hohl.size and hohl.mean() < 0.6):      # kein Notenkopf
            kern = mit[linie[1]:linie[3], innen[0] + breite // 3:innen[1] - breite // 4].mean(axis=0)
            return (2, 2, "cut", 0.9) if len(kern) and kern.max() > 0.9 else (4, 4, "common", 0.9)

    def ziffer(oben):
        """(Zahl, Sicherheit) über bzw. unter der Mittellinie. Ober- und Unterkante der Ziffern liegen auf den Notenlinien:
        Ganz ohne Linien fehlen ihnen Stücke, mit Linien stören die Stummel. Deshalb zwei Fassungen, in denen Linien
        nur zwischen der Tinte der Ziffer stehen bleiben; sind sich beide einig, stimmt es fast immer."""
        o, u = (0, linie[2]) if oben else (linie[2], b - a)
        lage = spalten(o, u)
        if lage is None or not 0.3 * ab <= lage[1] - lage[0] <= 3.4 * ab:
            return None, 0.0
        zeilen = np.flatnonzero(ohne[o:u, lage[0]:lage[1] + 1].any(axis=1)) + o
        o1 = max(0, min(zeilen[0], linie[0 if oben else 2]) - dicke // 2)
        u1 = min(b - a, max(zeilen[-1], linie[2 if oben else 4]) + dicke // 2 + 1)
        m, z = mit[o1:u1, lage[0]:lage[1] + 1], ohne[o1:u1, lage[0]:lage[1] + 1]
        k = max(3, int(0.55 * ab))
        eng = cv2.morphologyEx(np.pad(z, ((0, 0), (k, k))), cv2.MORPH_CLOSE, np.ones((1, k), np.uint8))[:, k:-k]
        nah = cv2.dilate(z, np.ones((3, 1), np.uint8))
        weit = np.maximum.accumulate(nah, axis=1) & np.maximum.accumulate(nah[:, ::-1], axis=1)[:, ::-1]
        gelesen = {}
        for fassung in (z | (eng & m), z | (weit & m)):
            text, sicher = _ocr_zeile(np.where(fassung > 0, 0, 255).astype(np.uint8), mit_wert=True)
            zahl = re.sub(r"[^0-9]", "", re.sub(r"[Oo]", "0", re.sub(r"[lI|]", "1", text)))
            zahl = re.sub(r"^(4|11|41)2$", "12", zahl)              # „12“: Die 1 berührt oft die 2
            if zahl and int(zahl) in (TAKTZAEHLER if oben else TAKTNENNER):
                gelesen.setdefault(int(zahl), []).append(sicher)
        if not gelesen:
            return None, 0.0
        zahl = max(gelesen, key=lambda n: (len(gelesen[n]), max(gelesen[n])))
        einig = len(gelesen[zahl]) == 2
        return zahl, max(gelesen[zahl]) if einig else 0.7 * max(gelesen[zahl]) / len(gelesen)

    (zaehler, s1), (nenner, s2) = ziffer(True), ziffer(False)
    if zaehler is None or nenner is None:
        return None
    # 2/8 gibt es fast nie: eher ist die 1 von „12/8“ verloren gegangen
    return zaehler, nenner, "", min(s1, s2) * (0.7 if (zaehler, nenner) == (2, 8) or zaehler == 1 else 1)


def taktart_nach(seite, x0, y, stuecke=1):
    """Steht rechts von x0 (Taktstrich) als Nächstes eine Taktangabe? stuecke: so viele Zeichen dürfen davor stehen,
    dieses mitgezählt (Vorzeichen einer neuen Tonart). Rückgabe (x der Mitte, Ergebnis wie taktart_bei, Zahl der Zeichen
    davor) oder None."""
    ab, w = seite.ab, seite.maske.shape[1]
    ys = seite.linien_bei(x0 + ab, y)
    a, xa, xb = int(ys[0] - 0.4 * ab), int(x0 + 2), int(min(w, x0 + 3.6 * ab + 2.2 * ab * stuecke))
    if a < 0 or xb - xa < 1.5 * ab:
        return None
    m = seite.ohne[a:int(ys[4] + 0.4 * ab), xa:xb]
    spalten = cv2.morphologyEx(np.pad(m.any(axis=0).astype(np.uint8), int(ab))[None], cv2.MORPH_CLOSE,
                               np.ones((1, max(3, int(0.45 * ab))), np.uint8))[0][int(ab):-int(ab)]
    kanten = np.flatnonzero(np.diff(np.concatenate([[0], spalten, [0]])))
    for davor, (c0, c1) in enumerate(list(zip(kanten[::2], kanten[1::2]))[:stuecke]):
        zeilen = np.flatnonzero(m[:, c0:c1].any(axis=1))
        mitte = a + (zeilen[0] + zeilen[-1]) / 2 if len(zeilen) else 0
        # Ein C reicht von der zweiten bis zur vierten Linie, Ziffern füllen die ganze Zeile
        if c1 < len(spalten) and 0.9 * ab <= c1 - c0 <= 3.1 * ab and len(zeilen) and zeilen[-1] - zeilen[0] > 1.7 * ab and abs(mitte - ys[2]) < 0.4 * ab:
            erg = _taktart_an(seite, xa + (c0 + c1) / 2, y)
            if erg and erg[3] >= 0.9:
                return xa + (c0 + c1) / 2, erg, davor
    return None


def _schluessel_rand(seite, x, y):
    """Rechter Rand des Schlüssels bei x (bis zur ersten Lücke) und ob der Rand sicher ist: Der Schlüssel steht am Anfang
    der Notenlinien und ist nicht breiter als üblich – sonst kleben in engen Drucken schon Vorzeichen daran. homrs Lage
    x ist nur ungefähr richtig."""
    ab = seite.ab
    ys = seite.linien_bei(x, y)
    h, w = seite.maske.shape
    anfang = seite.x_bereich(seite.system_bei(x, y))[0]
    a, b, xa, xb = int(max(0, ys[0])), int(min(h, ys[4] + 1)), int(max(0, anfang - ab)), int(min(w, max(x, anfang) + 7 * ab))
    m = seite.ohne_linien(a, b, xa, xb, ys)
    spalten, luecke = m.any(axis=0), max(2, int(0.25 * ab))

    def ende(i):
        while i < len(spalten) and spalten[i:i + luecke].any():
            i += 1
        return i

    def naechstes(i):
        return i + int(np.argmax(spalten[i:])) if spalten[i:].any() else len(spalten)
    i = naechstes(0)
    while i < len(spalten) and ende(i) - i < 1.6 * ab:   # das erste Zeichen, das so breit ist wie ein Schlüssel
        i = naechstes(ende(i))
    e = ende(i)
    if i < len(spalten) and xa + i <= anfang + 2 * ab and xa + i - 1.5 * ab <= x <= xa + e + 1.5 * ab:
        p = naechstes(e)                               # die zwei Punkte des Bassschlüssels gehören dazu
        if p < e + 0.6 * ab and ende(p) - p < 0.8 * ab:
            zeilen = np.flatnonzero(np.diff(np.concatenate([[0], m[:, p:ende(p)].any(axis=1).astype(np.int8), [0]])))
            if (zeilen[1::2] - zeilen[::2]).max() < 0.8 * ab:
                e = ende(p)
        return xa + e, e - i <= 3.3 * ab
    return xa + ende(int(min(len(spalten), max(0, x - xa + 0.7 * ab)))), False


def taktart_am_anfang(seite, x, y):
    """Taktangabe am Zeilenanfang hinter dem Schlüssel bei x und den Vorzeichen: {"taktart_danach": wie taktart_nach,
    "ohne_vorzeichen": True, wenn die Taktangabe sicher gleich auf den Schlüssel folgt}; einmal je Zeile gesucht."""
    k = seite.system_bei(x, y)
    if not hasattr(seite, "_anfang"):
        seite._anfang = {}
    if k not in seite._anfang:
        rand, sicher = _schluessel_rand(seite, x, y)
        fund = taktart_nach(seite, rand, y, 8)
        seite._anfang[k] = {"taktart_danach": fund, "ohne_vorzeichen": bool(fund and fund[2] == 0 and sicher)}
    return seite._anfang[k]


def vorzeichen_hinter_schluessel(seite, x, x2, y):
    """Steht zwischen dem Schlüssel bei x und dem nächsten Zeichen bei x2 (Taktangabe, Note) etwas, das ein Kreuz, ein
    b oder ein Auflöser sein kann? Im Zweifel True."""
    ab = seite.ab
    ys = seite.linien_bei(x, y)
    h, w = seite.maske.shape
    a, b = int(max(0, ys[0] - 1.5 * ab)), int(min(h, ys[4] + 1.5 * ab))
    xa, xb = int(max(0, x - 2 * ab)), int(min(w, x2 + ab))
    if b - a < 5 * ab or xb - xa < 3 * ab:
        return True
    rand, sicher = _schluessel_rand(seite, x, y)
    if not sicher:
        return True
    rechts = rand - xa
    _, _, st, _ = cv2.connectedComponentsWithStats(seite.ohne_linien(a, b, xa, xb, ys), connectivity=8)
    return any(s[3] >= 1.2 * ab and s[2] <= 1.8 * ab and rechts <= s[0] and s[0] + s[2] <= x2 - xa - 0.7 * ab for s in st[1:])


def _anfang_bis(text, stueck):
    """Der Anfang von text, der stueck am ähnlichsten ist: „Tempo di Valse d. = 60“ und „Tempo !p Valse (“ (die
    zweite Lesart nur des vorderen Stücks) ergeben „Tempo di Valse“."""
    from difflib import SequenceMatcher
    text = re.split(r"[=≈~二]", text)[0]
    if not stueck.strip():
        return re.sub(r"[\s(]+\S{0,2}\.?\s*$", "", text)
    return max((text[:i] for i in range(len(text) + 1)), key=lambda t: (SequenceMatcher(None, t, stueck).ratio(), -len(t)))


def metronome_suchen(seite, texte):
    """Metronomangaben („♩ = 120“, „Allegro ♩. = 66“, „Moderato (♩ = 96)“). Die Texterkennung liest davon Wort und
    Zahl, die Note aber nur als Buchstabensalat – deshalb geht die Suche vom „=“ aus (zwei kurze Striche
    übereinander, außerhalb der Zeilen): rechts muss eine Zahl stehen, links eine Note.
    Liste wie texte_lesen, text ist das Wort davor; dazu metronom {wert, punkt, zahl, klammer} und teile (die Texte,
    die damit erledigt sind)."""
    ab, m = seite.ab, seite.maske
    n, _, st, mitte = cv2.connectedComponentsWithStats(m, connectivity=8)
    b, h = st[:, 2], st[:, 3]
    striche = np.flatnonzero((b >= 0.4 * ab) & (b <= 1.8 * ab) & (h >= 0.05 * ab) & (h <= 0.4 * ab) & (b >= 2.5 * h) & (st[:, 4] >= 0.6 * b * h))
    links, rechts, hoehe = st[striche, 0], st[striche, 0] + st[striche, 2], mitte[striche, 1]
    aus = []
    for k in range(len(striche)):                       # auf schlechten Kopien sind das Tausende Linienstücke
        gemeinsam = np.minimum(rechts, rechts[k]) - np.maximum(links, links[k])
        gesamt = np.maximum(rechts, rechts[k]) - np.minimum(links, links[k])
        darunter = hoehe - hoehe[k]
        for j in np.flatnonzero((darunter >= 0.18 * ab) & (darunter <= 0.9 * ab) & (gemeinsam >= 0.75 * gesamt)):
            x0, x1, y = int(min(links[k], links[j])), int(max(rechts[k], rechts[j])), float(hoehe[k] + hoehe[j]) / 2
            if not seite.ausserhalb((x0 + x1) / 2, y):
                continue
            note = _metronom_note(seite, x0, y)
            if note is None:
                continue
            zeile = [t for t in texte if t["y0"] - 0.3 * ab <= y <= t["y1"] + 0.3 * ab]
            zahl, ende = _metronom_zahl(seite, x0, x1, y, zeile)
            if not zahl:
                continue
            # Wort davor: der Text, der bis an die Note reicht. Schließt er sie ein („Marschtempo d = 108“), wird
            # nur das Stück vor der Note noch einmal gelesen.
            wort, klammer, anfang = "", ")" in ende["text"], note["x0"]
            vorne = [t for t in zeile if t["x0"] < note["x0"] - 0.8 * ab and t["x1"] > note["x0"] - 2.5 * ab]
            teile = [t for t in zeile if note["x0"] - 0.8 * ab <= t["x0"] and t["x1"] <= max(ende["x1"], x1) + 0.3 * ab]
            if vorne:
                v = min(vorne, key=lambda t: t["x0"])
                text = v["text"]
                if v["x1"] > note["x0"] + 0.3 * ab:
                    a, b = max(0, int(v["y0"])), int(v["y1"]) + 1
                    stueck = _ocr_zeile(seite.bild[a:b, max(0, int(v["x0"]) - 2):max(1, int(note["x0"]) - 1)])
                    klammer = klammer or stueck.rstrip().endswith("(")
                    text = _anfang_bis(text, stueck)
                klammer = klammer or text.rstrip().endswith("(")
                text = re.sub(r"\s+", " ", text).strip(" (=")
                if _buchstaben(text) >= 3 and _ERLAUBT.match(text) and not sprung_art(text) and not _NICHT_MUSIK.search(text):
                    wort, anfang = text, v["x0"]
                    teile += [t for t in vorne if t["x0"] >= v["x0"]]
                elif v["x1"] > note["x0"] + 0.3 * ab:
                    teile.append(v)
            if ende["teil"] is not None and not any(t is ende["teil"] for t in teile):
                teile.append(ende["teil"])
            aus.append(dict(x0=float(anfang), y0=float(min(note["y0"], ende["y0"])), x1=float(ende["x1"]), y1=float(max(note["y1"], ende["y1"])),
                            text=wort, sicher=1.0, teile=teile,
                            metronom=dict(wert=note["wert"], punkt=note["punkt"], zahl=zahl, klammer=klammer)))
    return aus


def _metronom_zahl(seite, x0, x1, y, zeile):
    """Zahl hinter dem „=“ (x0..x1) einer Metronomangabe: aus den Texten der Zeile, sonst das Stück rechts davon noch
    einmal lesen. Rückgabe (Zahl oder None, {x1, y0, y1, text, teil})."""
    ab = seite.ab

    def zahl_in(text):
        z = re.match(r"\D{0,5}?(\d{2,3})(?!\d)", text)
        return int(z[1]) if z and 30 <= int(z[1]) <= 300 else None
    for t in sorted(zeile, key=lambda t: t["x0"]):
        if t["x1"] < x1 + 0.8 * ab or t["x0"] > x1 + 1.6 * ab:
            continue
        rest = re.split(r"[=≈~二]", t["text"])[-1] if t["x0"] < x1 else t["text"].lstrip("=≈~二 ")
        zahl = zahl_in(rest)
        if zahl:
            return zahl, dict(x1=t["x1"], y0=t["y0"], y1=t["y1"], text=rest, teil=t)
    a, b = max(0, int(y - 1.3 * ab)), int(y + 1.3 * ab)
    spalten = np.flatnonzero(seite.maske[a:b, int(x1) + 1:int(x1 + 7 * ab)].any(axis=0))
    if spalten.size == 0:
        return None, {}
    luecke = np.flatnonzero(np.diff(spalten) > 1.1 * ab)  # bis zur ersten größeren Lücke
    bis = int(spalten[luecke[0]] if luecke.size else spalten[-1]) + int(x1) + 2
    text = _ocr_zeile(seite.bild[a:b, int(x1) + 1:bis + 2]).replace("O", "0").replace("o", "0").replace("l", "1").replace("I", "1")
    return zahl_in(text), dict(x1=bis, y0=a, y1=b, text=text, teil=None)


_DYNAMIK = re.compile(r"^[pmfrsz]+(?:[\s.]+[pmfrsz]+)*\.?$")
SICHER_LAUT = 0.75                                      # so sicher muss eine nur am Bild gefundene Lautstärke gelesen sein
_LAUT = r"(?:p{1,4}|f{1,4}|m[pf]|sf{1,2}z|sfp|sf|rfz?|fz|fp)"
_LAUT_TEXT = re.compile(rf"(?:([^\W\d_][^\W\d_.]*\.?(?: [^\W\d_]+\.?)*) )?({_LAUT})(?:-({_LAUT}))?(?: ([^\W\d_].*))?")


def lautstaerke_im_text(text):
    """„mf“, „p – f“, „sempre p“, „p dolce“: (Wort davor, Zeichen, Wort dahinter) – die Zeichen sind eins oder, bei „p–f“
    (beim ersten Mal leise, bei der Wiederholung laut), zwei. None, wenn der Text keine Lautstärke ist."""
    text = re.sub(r"\s*[-–—−⁻‐一~_]+\s*", "-", re.sub(r"\s+", " ", text).strip(" ,:;"))
    m = _LAUT_TEXT.fullmatch(text)
    if not m or _DYNAMIK.match(m.group(1) or "-") or _DYNAMIK.match(m.group(4) or "-"):
        return None                                     # auch „ff p“ nicht: Das sind zwei Angaben nebeneinander
    return m.group(1) or "", [z for z in m.group(2, 3) if z], m.group(4) or ""


def dynamik_suchen(seite, hoechstens=80):
    """Lautstärken unter den Notenzeilen („mf“, „p–f“, „sempre p“) als Zeichengruppen im Bild suchen und lesen: Liste
    {system, x, x1, y, zeichen, davor, danach, sicher}; davor, danach = das Wort daneben („sempre“, „cresc.“). homr liest
    Lautstärken mit den Noten, verliert aber von „p–f“ oft ein Zeichen, liest „mf“ manchmal als „mf“ und „f“ und
    überliest manche ganz."""
    if getattr(seite, "_dynamik", None) is not None:
        return seite._dynamik
    ab = seite.ab
    seite._dynamik = funde = []
    if not seite.systeme:
        return funde
    texte = [t for t in texte_lesen(seite) if _buchstaben(t["text"]) >= 3 and not lautstaerke_im_text(t["text"])
             and re.search(r"[^\W\d_pmfrsz]", t["text"], re.I)]
    maske = seite.ohne.copy()
    for g in gabeln_suchen(seite):                      # Gabeln weg: Ein „p“ oder „f“ klebt oft an ihrem Ende
        maske[max(0, int(g["y"] - 1.2 * ab)):int(g["y"] + 1.2 * ab), max(0, int(g["x0"])):int(g["x1"]) + 1] = 0
    n, marken, stats, _ = cv2.connectedComponentsWithStats(maske, connectivity=8)
    # Noten mit Hals, Bögen und lange Striche scheiden aus. Klebt ein „f“ an einem Notenhals, bleibt es ohne die
    # langen senkrechten Striche übrig (höher als ein Notenkopf, schmaler als ein Balken).
    gross = (stats[:, cv2.CC_STAT_HEIGHT] > 3.6 * ab) | (stats[:, cv2.CC_STAT_WIDTH] > 5 * ab)
    gross[0] = False
    haelse = cv2.dilate(cv2.morphologyEx(maske, cv2.MORPH_OPEN, np.ones((int(1.8 * ab), 1), np.uint8)), np.ones((1, 3), np.uint8))
    n2, marken2, stats2, _ = cv2.connectedComponentsWithStats(np.where(gross[marken] & (haelse == 0), maske, 0), connectivity=8)
    marken = np.where(marken2 > 0, marken2 + n, marken)
    mitte = seite.bild.shape[1] / 2
    folge = sorted(range(len(seite.systeme)), key=lambda k: float(seite.systeme[k][0]["verlauf"](mitte)))
    teile = {k: [] for k in folge}
    for i in range(1, n + n2):
        if i == n or i < n and gross[i]:
            continue
        x, y, b, h, flaeche = (int(v) for v in (stats[i] if i < n else stats2[i - n]))
        if flaeche < 0.03 * ab * ab or i > n and not (1.4 * ab <= h <= 3.6 * ab and b <= 3.5 * ab):
            continue
        cx, cy = x + b / 2, y + h / 2
        im_text = any(t["x0"] - 0.3 * ab <= cx <= t["x1"] + 0.3 * ab and t["y0"] <= cy <= t["y1"] for t in texte)
        for k, danach in zip(folge, folge[1:] + [None]):
            unten = float(seite.systeme[k][4]["verlauf"](cx))
            platz = float(seite.systeme[danach][0]["verlauf"](cx)) - unten if danach is not None else 14 * ab
            if y > unten - 0.1 * ab and unten + 0.7 * ab < cy < unten + min(9 * ab, 0.7 * platz):
                teile[k].append((x, x + b, y, y + h, i, im_text))
                break
    gruppen = []
    for k, liste in teile.items():
        offen = sorted(liste)
        while offen:
            # um das größte Zeichen herum: was auf derselben Höhe mit höchstens 1,5 Linienabständen Lücke folgt
            haupt = max(offen, key=lambda t: t[3] - t[2])
            if haupt[3] - haupt[2] < 0.9 * ab:
                break
            drin = [haupt]
            while True:
                x0, x1 = min(t[0] for t in drin), max(t[1] for t in drin)
                neu = [t for t in offen if t not in drin and t[0] - x1 < 1.5 * ab and x0 - t[1] < 1.5 * ab
                       and min(t[3], haupt[3]) - max(t[2], haupt[2]) >= 0.5 * (t[3] - t[2])]
                if not neu:
                    break
                drin += neu
            offen = [t for t in offen if t not in drin]
            if x1 - x0 <= 16 * ab and not all(t[5] for t in drin):       # nur Text („dolce“) ist keine Lautstärke
                gruppen.append((k, sorted(drin)))

    def lesen(gruppe):
        c, d = min(t[0] for t in gruppe), max(t[1] for t in gruppe)
        a, b = min(t[2] for t in gruppe), max(t[3] for t in gruppe)
        text, sicher = _ocr_zeile(np.where(np.isin(marken[a:b, c:d], [t[4] for t in gruppe]), 0, 255).astype(np.uint8), mit_wert=True)
        if re.fullmatch(r"[pmfrsz\s\W]+", text, re.I):
            text = text.lower()                         # in manchen Schriften sieht das p wie ein P aus
        return (c, d, a, b, sicher, lautstaerke_im_text(text), text)

    for k, gruppe in gruppen[:hoechstens]:
        gelesen = [lesen(gruppe)]
        if not gelesen[0][5] and gelesen[0][1] - gelesen[0][0] > 2 * ab:
            # „f mf“ dicht nebeneinander (Ende einer Gabel, nächste Note): an der größten Lücke trennen. Stehen dort
            # nur Buchstaben von Lautstärken („fmf“), genügt eine schmale.
            luecken = [(gruppe[i][0] - max(t[1] for t in gruppe[:i]), i) for i in range(1, len(gruppe))]
            weite, i = max(luecken, default=(0, 0))
            schmal = re.fullmatch(r"[pmfsz\s]+", gelesen[0][6])
            gelesen = [lesen(gruppe[:i]), lesen(gruppe[i:])] if weite >= (0.05 if schmal else 0.25) * ab else []
            if schmal and not all(g[5] for g in gelesen):
                gelesen = []
        for c, d, a, b, sicher, laut, _ in gelesen:
            if not laut:
                continue
            davor, zeichen, danach = laut
            funde.append(dict(system=k, x=float(c), x1=float(d), y=(a + b) / 2, zeichen=zeichen, davor=davor, danach=danach, sicher=sicher))
    return funde


def angaben_lesen(seite, texte=None):
    """Vortrags- und Tempoangaben über, unter und neben den Notenzeilen („Trio“, „dolce“, „D.C. al Fine“):
    Liste {system, x, x1, y0, y1, oben, neben, text, fett, sprung, abstand (zur Zeile, in Linienabständen), metronom}.
    sprung sagt, was die Angabe fürs Abspielen bedeutet (siehe sprung_art); metronom {wert, punkt, zahl, klammer}
    haben nur Metronomangaben (siehe metronome_suchen), sonst ist es None. Nicht dabei: der Kopf der
    Seite, die Fußzeile, Zahlen (Taktnummern, Pausenzahlen, Volten) und einzelne Buchstaben (die liest die
    Texterkennung auch aus Notenköpfen heraus)."""
    texte = texte_lesen(seite) if texte is None else texte
    if not seite.systeme:
        return []
    ab = seite.ab
    breite = seite.bild.shape[1]
    folge = sorted(range(len(seite.systeme)), key=lambda k: float(seite.systeme[k][0]["verlauf"](breite / 2)))
    luecken = [float(seite.systeme[b][0]["verlauf"](breite / 2)) - float(seite.systeme[a][4]["verlauf"](breite / 2))
               for a, b in zip(folge, folge[1:])]
    normal = sorted(luecken)[len(luecken) // 2] if luecken else 0.0
    # über diesen Zeilen steht ein Kopf (Titel, Stimme, Komponist): die erste und jede nach einer großen Lücke
    kopfzeilen = {folge[0]} | {b for (a, b), l in zip(zip(folge, folge[1:]), luecken) if l > 1.5 * normal and l > 9 * ab}
    kopf = kopf_lesen(seite, texte)
    aus = []
    metronome = metronome_suchen(seite, texte)
    erledigt = {id(t) for m_ in metronome for t in m_["teile"]}
    for t in [t for t in texte if id(t) not in erledigt] + metronome:
        metronom = t.get("metronom")
        text = re.sub(r"\s+", " ", t["text"]).strip()
        text = re.sub(r"^D\.?\s*([CS])\.?\s*a[l1I]\b\.?", lambda m_: f"D.{m_.group(1)}. al", text)   # „D.S.a1“
        sprung = sprung_art(text)
        if not metronom:
            if (_buchstaben(text) < 3 and not sprung) or t["sicher"] < 0.85 or not _ERLAUBT.match(text.replace("≈", "=")):
                continue
            if _DYNAMIK.match(text.replace("-", " ")):  # „f mf“, „sfz“, „p-f“: Lautstärke, kein Text
                continue
            if any((f["davor"] or f["danach"]) and f["sicher"] >= SICHER_LAUT and t["y0"] < f["y"] < t["y1"]
                   and min(f["x1"], t["x1"]) - max(f["x"], t["x0"]) > 0.7 * (t["x1"] - t["x0"]) for f in dynamik_suchen(seite)):
                continue                                # „sempre p“, „p cresc.“: Das Wort kommt mit der Lautstärke
            if text in (kopf.get("stimme"), ) or (kopf.get("titel") and kopf["titel"].lower() in text.lower() and t["y1"] < _oberkante(seite)):
                continue
            if _NICHT_MUSIK.search(text) or _VON_NAME.search(text) or len(text) > 60:
                continue                                # Urheber-, Verlags- und Rechtevermerke
        cx, cy = (t["x0"] + t["x1"]) / 2, (t["y0"] + t["y1"]) / 2
        # nächstes System: Abstand zur obersten bzw. untersten Linie
        beste, drueber, neben = None, None, False
        for k, system in enumerate(seite.systeme):
            o, u = float(system[0]["verlauf"](cx)), float(system[4]["verlauf"](cx))
            if o - 0.3 * ab <= cy <= u + 0.3 * ab:
                if seite.ausserhalb(cx, cy) and t["x0"] > seite.x_bereich(k)[1] - ab:
                    # rechts neben dem Zeilenende („D.S. al Coda“, „mit Wiederholung“): gehört zum Schluss der Zeile.
                    # Die unterste Textzeile gilt als die nächste zur Notenzeile (so bleibt die Reihenfolge im Satz).
                    beste, drueber, neben = (u - cy, k, True), None, True
                else:
                    beste = drueber = None              # mitten im System: kein Text
                break
            abstand, ist_oben = (o - t["y1"], True) if cy < o else (t["y0"] - u, False)
            if beste is None or abstand < beste[0]:
                beste = (abstand, k, ist_oben)
            if ist_oben and (drueber is None or abstand < drueber[0]):
                drueber = (abstand, k, True)
        if beste is None:
            continue
        # Tempo und Charakter („Trio“, „Scherzo“) stehen über ihrer Zeile – auch wenn die Zeile darüber näher
        # ist. Für „Fine“ und „D.C. …“ gilt das nicht: sie stehen oft unter dem Ende ihrer Zeile.
        if (metronom or text[:1].isupper() and not sprung) and drueber is not None and drueber[0] <= 7.5 * ab:
            beste = drueber
        abstand, k, ist_oben = beste
        if abstand > (7.5 if ist_oben else 6.0) * ab:
            continue
        if not ist_oben and k == folge[-1] and any(
                0 <= u["y0"] - t["y1"] < 3.5 * ab and u["x1"] - u["x0"] > 15 * ab and _buchstaben(u["text"]) >= 12 for u in texte):
            continue                                    # unter der letzten Zeile beginnt die Fußzeile: eine
                                                        # Überschrift („Anmerkung“) mit Fließtext direkt darunter
        if ist_oben and not neben and k in kopfzeilen and not metronom:
            # Über einer Kopfzeile steht links das Tempo. Weiter rechts gehört fast alles zum Kopf (Untertitel,
            # Komponist) – außer was dicht über den Linien steht und Notentext-Größe hat („piu mosso“, „Solo“).
            # Ein Name am rechten Rand („Vorname Nachname“) bleibt auch dann draußen.
            dicht = -0.3 * ab <= abstand <= 2.6 * ab and t["y1"] - t["y0"] <= 4.5 * ab
            name = t["x1"] > 0.88 * breite and len(re.findall(r"\b[A-ZÄÖÜ][a-zäöüß]+", text)) >= 2
            if any(w_ in text.lower() for w_ in INSTRUMENT_WORTE) or (t["x0"] > 0.35 * breite and (not dicht or name)):
                continue
        m = re.match(r"^(.*?[A-Za-zäöü.])\s*[≈=~]\s*(\d{2,3})\s*$", text)
        if m:                                           # Tempoangabe: das Notensymbol liest die Texterkennung nicht
            text = f"{m.group(1).strip()} ({m.group(2)})"
        if not sprung:
            text = text.rstrip(" .") + ("." if text.rstrip().endswith(".") and not text.rstrip().endswith(" .") else "")
        fett = ist_oben and text[:1].isupper()
        aus.append(dict(system=k, x=t["x0"], x1=t["x1"], y0=t["y0"], y1=t["y1"], oben=ist_oben, neben=neben, text=text,
                        fett=fett, sprung=sprung, abstand=abstand / ab, metronom=metronom))
    return aus


def studierzeichen_suchen(seite):
    """Eingerahmte Buchstaben oder Zahlen (Kasten oder Kreis) über den Notenzeilen: Liste {system, x, text}.
    Der Rahmen ist eine geschlossene Linie mit einem Zeichen darin; gelesen wird nur das Innere."""
    ab = seite.ab
    h, w = seite.maske.shape
    konturen, baum = cv2.findContours(seite.maske, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if baum is None:
        return []
    aus = []
    for i, kontur in enumerate(konturen):
        if baum[0][i][3] < 0:                           # nur Löcher (Inneres eines Rahmens)
            continue
        x, y, bw, bh = cv2.boundingRect(kontur)
        if not (1.2 * ab <= bw <= 4.2 * ab and 1.2 * ab <= bh <= 4.2 * ab and 0.6 <= bw / bh <= 1.7):
            continue
        if cv2.contourArea(kontur) < 0.6 * bw * bh:
            continue
        cx, cy = x + bw / 2, y + bh / 2
        k = seite.system_bei(cx, cy + 3 * ab)
        oben = float(seite.systeme[k][0]["verlauf"](cx))
        mitte_x = w / 2
        erste = min(range(len(seite.systeme)), key=lambda j: float(seite.systeme[j][0]["verlauf"](mitte_x)))
        if not (0.2 * ab <= oben - (y + bh) <= (4.5 if k == erste else 7.0) * ab):
            continue                                    # (über der ersten Zeile beginnt bald der Kopf der Seite)
        # Der Rahmen steht frei über der Zeile. Zwei Hälse mit Balken und Notenlinie schließen auch ein Feld
        # ein, ein hohler Notenkopf ebenfalls – die hängen aber an Notenlinien oder Hälsen. Berührt ein echter
        # Rahmen den Taktstrich darunter, zählt er nur, wenn er groß ist und nicht an der Zeile darüber hängt.
        _, ey, _, eh = cv2.boundingRect(konturen[baum[0][i][3]])
        frei = eh <= bh + 2.2 * ab and ey + eh <= oben - 0.1 * ab
        if not frei:
            drueber = [float(sy[4]["verlauf"](cx)) for sy in seite.systeme if float(sy[4]["verlauf"](cx)) < y + 0.5 * ab]
            haengt = bool(drueber) and y - max(drueber) < 1.0 * ab
            if haengt or min(bw, bh) < 1.7 * ab or cv2.contourArea(kontur) < 0.7 * bw * bh:
                continue
        innen = seite.maske[y + 2:y + bh - 2, x + 2:x + bw - 2]
        loch = np.zeros((bh, bw), np.uint8)
        cv2.drawContours(loch, [kontur - np.array([[x, y]])], -1, 1, -1)
        tinte = innen & loch[2:bh - 2, 2:bw - 2]
        ys, xs = np.nonzero(tinte)
        if len(ys) < 0.03 * bw * bh or ys.max() - ys.min() < 0.6 * ab:
            continue                                    # leeres Loch (Buchstabe O, Notenkopf)
        ausschnitt = np.where(loch[2:bh - 2, 2:bw - 2] > 0, seite.bild[y + 2:y + bh - 2, x + 2:x + bw - 2], 255).astype(np.uint8)
        text = re.sub(r"[\s.,:;'’\"()\[\]|_-]", "", _ocr_lesen(ausschnitt))
        if re.fullmatch(r"[A-Z]{1,2}|\d{1,3}|[A-Z]\d", text) and (frei or text.isalpha()):
            aus.append(dict(system=k, x=float(cx), text=text))
    return aus


# ----------------------------------------------------------------------------------------------
# Wiederholungszeichen und Volta-Klammern
# ----------------------------------------------------------------------------------------------
# ---------- Sprungzeichen: Coda-Kopf und Segno ----------

def sprung_art(text):
    """Was ein Text fürs Abspielen bedeutet: "fine", "dacapo" (D.C.), "dalsegno" (D.S.), "zurCoda", "coda"
    – oder "" für gewöhnlichen Text. Eine Bemerkung in Klammern („(bei Gesang 2 x D.S.)“) ist kein
    Sprung. (Dieselbe Regel steht in der App: notenxml.js, sprungArt.)"""
    t = (text or "").strip().lower()
    if not t or re.fullmatch(r"\(.*\)", t):
        return ""
    if re.search(r"(^|[^a-zäöü])d\.?\s?c\.?(?![a-zäöü])|da\s*capo", t):
        return "dacapo"
    if re.search(r"(^|[^a-zäöü])d\.?\s?s\.?(?![a-zäöü])|dal\s*segno", t):
        return "dalsegno"
    if re.fullmatch(r"\W*fine\W*", t):
        return "fine"
    if re.fullmatch(r"\W*(zur|zum|to|al|alla|vai\s+alla?)\s+(coda|kopf)\W*", t):
        return "zurCoda"
    if re.fullmatch(r"\W*coda\W*", t):
        return "coda"
    return ""


def _loecher(maske, ab, klein=0.012, gross=2.6):
    """Von Tinte umschlossene weiße Flächen: Liste (x, y, Breite, Höhe, Fläche) in Pixeln, nach x sortiert."""
    konturen, baum = cv2.findContours(maske, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    aus = []
    if baum is None:
        return aus
    for kontur, eintrag in zip(konturen, baum[0]):
        if eintrag[3] < 0:
            continue
        x, y, b, h = cv2.boundingRect(kontur)
        flaeche = cv2.contourArea(kontur)
        if b <= gross * ab and h <= gross * ab and flaeche >= klein * ab * ab:
            aus.append((x, y, b, h, flaeche))
    aus.sort()
    return aus


def coda_suchen(seite):
    """Coda-Köpfe (⊕): vier Löcher im Viereck, getrennt durch ein Kreuz aus durchgehender Tinte, das über
    die Löcher hinausragt. Das trifft die dünne (heutige) und die fette (alte) Form und hängt nicht daran,
    dass das Zeichen frei steht (am Zeilenanfang berührt es oft den Schlüssel). Gesucht wird nur außerhalb
    der Notenzeilen – im Liniengitter gäbe es solche Felder überall. Sind die Streifen der fetten Form im
    Druck oder Foto zugelaufen, bleibt eine dicke Scheibe mit dünnen Armen links und rechts.
    Liste {x, y, x0, x1, y0, y1, system}."""
    import bisect
    m, ab = seite.maske, seite.ab
    h_bild, w_bild = m.shape
    L = [l for l in _loecher(m, ab, klein=0.01) if seite.ausserhalb(l[0] + l[2] / 2, l[1] + l[3] / 2)]
    xs = [l[0] for l in L]

    def nahe(p):
        """Löcher, die als Nachbar von p in Frage kommen (x in der Nähe)."""
        return L[bisect.bisect_left(xs, p[0] - 2.7 * ab):bisect.bisect_right(xs, p[0] + p[2] + 0.6 * ab)]

    def neben(p, q, waagrecht):
        """q liegt dicht rechts von p (bzw. dicht darunter), auf gleicher Höhe und etwa gleich groß."""
        (px, py, pb, ph, pf), (qx, qy, qb, qh, qf) = p, q
        if not 1 / 3 <= qf / pf <= 3:
            return False
        if waagrecht:
            luecke, gemeinsam = qx - (px + pb), min(py + ph, qy + qh) - max(py, qy)
            return (-0.35 * min(pb, qb) <= luecke <= 0.5 * ab and qx + qb / 2 > px + pb / 2
                    and gemeinsam >= 0.6 * min(ph, qh) and min(ph, qh) >= 0.6 * max(ph, qh))
        luecke, gemeinsam = qy - (py + ph), min(px + pb, qx + qb) - max(px, qx)
        return (-0.35 * min(ph, qh) <= luecke <= 0.5 * ab and qy + qh / 2 > py + ph / 2
                and gemeinsam >= 0.6 * min(pb, qb) and min(pb, qb) >= 0.6 * max(pb, qb))

    def lauf(x, y, dx, dy):
        """Länge der Tinte von (x, y) aus in eine Richtung (3 Pixel breit)."""
        n = 0
        while 0 < x < w_bild - 1 and 0 < y < h_bild - 1:
            streifen = m[y - 1:y + 2, x] if dx else m[y, x - 1:x + 2]
            if not streifen.any():
                break
            n += 1
            x, y = x + dx, y + dy
        return n

    def hals_neben(rand, seite_x, y0, y1):
        """Läuft dicht neben den Löchern ein Strich an ihrer ganzen Höhe entlang und dahinter weiter? (Ein Ring ist rund.)"""
        for x in range(rand + seite_x, rand + seite_x * (2 + int(0.25 * ab)), seite_x):
            if m[y0:y1, max(0, x - 1):x + 2].any(axis=1).mean() > 0.95 and max(lauf(x, y0 - 1, 0, -1), lauf(x, y1, 0, 1)) >= 0.6 * ab:
                return True
        return False

    funde = []
    for a in L:                                         # a = das Loch links oben
        for b in (q for q in nahe(a) if q is not a and neben(a, q, True)):
            for c in (q for q in nahe(a) if q is not a and q is not b and neben(a, q, False)):
                for d in (q for q in nahe(b) if q not in (a, b, c) and neben(c, q, True) and neben(b, q, False)):
                    x0, x1 = min(a[0], c[0]), max(b[0] + b[2], d[0] + d[2])
                    y0, y1 = min(a[1], b[1]), max(c[1] + c[3], d[1] + d[3])
                    if not (0.5 * ab <= x1 - x0 <= 4.2 * ab and 1.0 * ab <= y1 - y0 <= 4.6 * ab):
                        continue
                    vier = (a, b, c, d)                 # gleich groß – im Gitter aus Balken und Hälsen sind sie es nicht
                    if any(min(q[i] for q in vier) < 0.55 * max(q[i] for q in vier) for i in (2, 3)):
                        continue
                    sx = int(round((max(a[0] + a[2], c[0] + c[2]) + min(b[0], d[0])) / 2))
                    sy = int(round((max(a[1] + a[3], b[1] + b[3]) + min(c[1], d[1])) / 2))
                    if m[y0:y1, sx - 1:sx + 2].max(axis=1).mean() < 0.9 or m[sy - 1:sy + 2, x0:x1].max(axis=0).mean() < 0.9:
                        continue                        # kein durchgehendes Kreuz zwischen den Löchern
                    arme = [lauf(sx, y0 - 1, 0, -1), lauf(sx, y1, 0, 1), lauf(x0 - 1, sy, -1, 0), lauf(x1, sy, 1, 0)]
                    if min(arme) < 0.12 * ab or sum(1 for n in arme if n >= 0.3 * ab) < 3:
                        continue                        # Ring und Arme: das Kreuz ragt auf allen Seiten hinaus
                    if hals_neben(x0, -1, y0, y1) and hals_neben(x1 - 1, 1, y0, y1):
                        continue                        # Balken von Zweiunddreißigsteln: links und rechts laufen Hälse weiter
                    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
                    if any(abs(f["x"] - cx) < ab and abs(f["y"] - cy) < ab for f in funde):
                        continue
                    funde.append(dict(x=cx, y=cy, x0=x0 - arme[2], x1=x1 + arme[3], y0=y0 - arme[0], y1=y1 + arme[1],
                                      system=seite.system_ueber(cx, cy)))

    # Die fette Form alter Stiche (schwarze Scheibe mit zwei weißen Streifen): Sind die Streifen im Druck
    # oder Foto zugelaufen, fehlen die Löcher. Dann bleibt eine dicke Scheibe (größer als jeder Notenkopf),
    # aus der auf halber Höhe links und rechts ein dünner Arm ragt.
    def kern(groesse):
        n = max(3, int(round(groesse * ab)) | 1)
        return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (n, n))
    dick = cv2.morphologyEx(cv2.morphologyEx(m, cv2.MORPH_CLOSE, kern(0.3)), cv2.MORPH_OPEN, kern(1.6))
    n, _, stats, zentren = cv2.connectedComponentsWithStats(dick, connectivity=8)
    for i in range(1, n):
        x, y, b, h, flaeche = stats[i]
        cx, cy = float(zentren[i][0]), float(zentren[i][1])
        if not (1.7 * ab <= b <= 3.6 * ab and 1.7 * ab <= h <= 3.6 * ab and 0.7 <= b / h <= 1.4 and flaeche >= 0.68 * b * h):
            continue
        if not seite.ausserhalb(cx, cy) or any(abs(f["x"] - cx) < 1.5 * ab and abs(f["y"] - cy) < 1.5 * ab for f in funde):
            continue
        sx, sy = int(round(cx)), int(round(cy))

        def arm(x0, y0, dx, dy):
            """Dünner Arm ab dem Rand der Scheibe: Länge, solange die Tinte quer dazu schmal bleibt."""
            laenge, xx, yy = 0, x0, y0
            while 1 < xx < w_bild - 2 and 1 < yy < h_bild - 2 and laenge < 2 * ab:
                quer = m[max(0, yy - int(0.5 * ab)):yy + int(0.5 * ab) + 1, xx] if dx else m[yy, max(0, xx - int(0.5 * ab)):xx + int(0.5 * ab) + 1]
                if not quer.any() or quer.sum() > 0.45 * ab:         # der Arm liegt nicht immer genau auf der Mitte
                    break
                laenge += 1
                xx, yy = xx + dx, yy + dy
            return laenge
        arme = [arm(sx, y - 2, 0, -1), arm(sx, y + h + 1, 0, 1), arm(x - 2, sy, -1, 0), arm(x + b + 1, sy, 1, 0)]
        if min(arme[2], arme[3]) < 0.2 * ab:            # links und rechts; oben und unten stößt oft etwas an
            continue                                    # (am Zeilenanfang der Schlüssel, darüber die Zeile davor)
        funde.append(dict(x=cx, y=cy, x0=x - arme[2], x1=x + b + arme[3], y0=y - arme[0], y1=y + h + arme[1],
                          system=seite.system_ueber(cx, cy)))
    return funde


def segno_suchen(seite):
    """Segno-Zeichen in beiden Formen. Liste {x, y, x0, x1, y0, y1, system, stil}:
    - stil "alt": In alten deutschen Stichen steht ein geflochtenes S über die ganze Höhe der Zeile (am
      Zeilenanfang hinter den Vorzeichen, am Absprung auf dem Taktstrich). Erkennbar an seiner Säule aus
      kleinen Löchern – die bleibt auch, wenn das Zeichen ein Vorzeichen oder den Taktstrich berührt.
    - stil "neu": das heutige Zeichen über der Zeile – ein S mit Schrägstrich und zwei Punkten. Es ist
      punktsymmetrisch (um 180° gedreht deckt es sich), aber nicht spiegelsymmetrisch."""
    ab = seite.ab
    funde = []
    # --- alte Form: Lochsäule in der Zeile
    ohne = seite.ohne
    L = _loecher(ohne, ab, klein=0.012, gross=1.3)
    for k, system in enumerate(seite.systeme):
        x_von, x_bis = seite.x_bereich(k)
        im = []
        for (x, y, b, h, flaeche) in L:
            cx, cy = x + b / 2, y + h / 2
            if x_von - ab <= cx <= x_bis + ab:
                dy = cy - float(system[2]["verlauf"](cx))
                if abs(dy) <= 3.2 * ab:
                    im.append((cx, dy, flaeche))
        im.sort()
        i = 0
        while i < len(im):
            gruppe = [t for t in im[i:] if t[0] - im[i][0] <= 1.7 * ab]
            ys = [t[1] for t in gruppe]
            gut = len(gruppe) >= 5 and 1.8 * ab <= max(ys) - min(ys) <= 5.6 * ab and abs(max(ys) + min(ys)) / 2 <= 1.0 * ab
            # zwei Spalten von Löchern mit nennenswerter Fläche – keine Fehlstellen in einem dicken Taktstrich
            gut = gut and max(t[0] for t in gruppe) - min(t[0] for t in gruppe) >= 0.35 * ab and sum(t[2] for t in gruppe) >= 0.5 * ab * ab
            if gut:
                x0, x1 = int(min(t[0] for t in gruppe) - 0.5 * ab), int(max(t[0] for t in gruppe) + 0.5 * ab) + 1
                mitte = float(system[2]["verlauf"]((x0 + x1) / 2))
                y0, y1 = int(mitte - 2.4 * ab), int(mitte + 2.4 * ab)
                feld = ohne[max(0, y0):y1, max(0, x0):x1]
                # ein dichter Block über die ganze Höhe der Zeile (kein Akkord, kein Balkengitter)
                gut = feld.size > 0 and feld.any(axis=1).mean() >= 0.85 and feld.mean() >= 0.4
            if gut:
                funde.append(dict(x=(x0 + x1) / 2, y=mitte, x0=x0, x1=x1, y0=mitte - 2.9 * ab, y1=mitte + 2.9 * ab, system=k, stil="alt"))
                i += len(gruppe)
            else:
                i += 1
    # --- heutige Form: über (oder unter) der Zeile
    m = seite.maske
    n, marken, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    b_, h_, f_ = stats[:, cv2.CC_STAT_WIDTH], stats[:, cv2.CC_STAT_HEIGHT], stats[:, cv2.CC_STAT_AREA]
    punkte = [i for i in range(1, n) if 0.18 * ab <= b_[i] <= 0.8 * ab and 0.18 * ab <= h_[i] <= 0.8 * ab and f_[i] >= 0.55 * b_[i] * h_[i]]
    for i in range(1, n):
        x, y, b, h = stats[i, cv2.CC_STAT_LEFT], stats[i, cv2.CC_STAT_TOP], b_[i], h_[i]
        if not (1.7 * ab <= h <= 5.2 * ab and 1.0 * ab <= b <= 4.2 * ab and 0.45 <= b / h <= 1.25):
            continue
        cx, cy = x + b / 2, y + h / 2
        if not seite.ausserhalb(cx, cy, rand=0.5):
            continue
        teil = marken[y:y + h, x:x + b] == i
        gedreht, gespiegelt = teil[::-1, ::-1], teil[:, ::-1]
        punktsym = (teil & gedreht).sum() / max(1, (teil | gedreht).sum())
        spiegelsym = (teil & gespiegelt).sum() / max(1, (teil | gespiegelt).sum())
        if punktsym < 0.4 or spiegelsym > 0.62:           # (handschriftliche Notenschriften sind weniger genau)
            continue
        # Schrägstrich von links unten nach rechts oben: beste von einigen Geraden zwischen den Ecken
        schraeg = 0.0
        ts = np.linspace(0.05, 0.95, 24)
        for links in (0.0, 0.12, 0.25):
            for rechts in (1.0, 0.88, 0.75):
                px = np.clip(np.round((links + ts * (rechts - links)) * (b - 1)).astype(int), 0, b - 1)
                py = np.clip(np.round((1 - ts) * (h - 1)).astype(int), 0, h - 1)
                treffer = [teil[max(0, qy - 1):qy + 2, max(0, qx - 1):qx + 2].any() for qx, qy in zip(px, py)]
                schraeg = max(schraeg, float(np.mean(treffer)))
        if schraeg < 0.75:
            continue
        # die zwei Punkte liegen sich gegenüber (ihr Mittelpunkt ist die Mitte des Zeichens)
        nah = [(stats[j, cv2.CC_STAT_LEFT] + b_[j] / 2, stats[j, cv2.CC_STAT_TOP] + h_[j] / 2) for j in punkte
               if abs(stats[j, cv2.CC_STAT_LEFT] + b_[j] / 2 - cx) <= b / 2 + 0.9 * ab and abs(stats[j, cv2.CC_STAT_TOP] + h_[j] / 2 - cy) <= h / 2]
        paar = any(abs((p[0] + q[0]) / 2 - cx) <= 0.45 * ab and abs((p[1] + q[1]) / 2 - cy) <= 0.45 * ab
                   and abs(p[0] - q[0]) + abs(p[1] - q[1]) >= 0.8 * ab for a_, p in enumerate(nah) for q in nah[a_ + 1:])
        if not paar and not (punktsym >= 0.7 and schraeg >= 0.9 and len(nah) >= 1):
            continue
        funde.append(dict(x=cx, y=cy, x0=x, x1=x + b, y0=y, y1=y + h, system=seite.system_ueber(cx, cy), stil="neu"))
    return funde


# ---------- Kreuz-Notenköpfe (Stampfer, Klatschen) ----------

def _kreuz_masken(seite):
    """Für die Kreuzkopf-Prüfung (einmal je Seite): die Maske leicht verbreitert (für die Diagonalen) und
    die Maske ohne dünne lange waagrechte Linien (Noten- und Hilfslinien) für die Stellen, die leer sein müssen."""
    if getattr(seite, "_kreuz", None) is None:
        ab = seite.ab
        m = seite.maske
        dicke = max(2, int(round(ab * 0.12)) + 1)
        breit = cv2.dilate(m, np.ones((3, 3), np.uint8)).astype(bool)
        waag = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((1, max(3, int(1.0 * ab))), np.uint8)).astype(bool)
        dick = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((dicke + 2, 1), np.uint8)).astype(bool)
        hals = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((max(3, int(1.6 * ab)), 1), np.uint8)).astype(bool)
        ohne_waag = m.astype(bool) & ~(waag & ~dick)                # ohne Noten- und Hilfslinien
        ohne_linien = ohne_waag & ~hals                             # … und ohne Hälse
        seite._kreuz = (breit, ohne_linien, hals, ohne_waag)
    return seite._kreuz


def kreuzkopf_bei(seite, x, y, suche_x=0.9, suche_y=0.35):
    """Steht bei (x, y) – gesucht im Umkreis von suche_x bzw. suche_y Linienabständen – ein Notenkopf in
    Kreuzform (×)? In Blasmusik-Stimmen steht er für Stampfen oder Klatschen. Ein Kreuz hat Tinte auf
    beiden Diagonalen bis in die Ecken, aber keine an der senkrechten und waagrechten Mittellinie außer
    in der Mitte; ein voller oder hohler Kopf hat dort Tinte (Füllung oder Ring), an den Ecken nicht.
    Noten- und Hilfslinien zählen bei den leeren Stellen nicht. Rückgabe {x, y, b, h} oder None."""
    ab = seite.ab
    breit, ohne_linien, hals, ohne_waag = _kreuz_masken(seite)
    hb, wb = breit.shape
    cx = x + np.arange(-suche_x, suche_x + 1e-6, 0.1) * ab
    cy = y + np.arange(-suche_y, suche_y + 1e-6, 0.1) * ab
    groessen = np.array([1.0, 1.15, 1.3, 1.45]) * ab
    CX, CY, W = np.meshgrid(cx, cy, groessen, indexing="ij")
    CX, CY, W = CX.ravel(), CY.ravel(), W.ravel()
    H = 0.82 * W
    X0, Y0 = CX - W / 2, CY - H / 2

    def werte(maske, us, vs):
        px = np.clip(np.round(X0[:, None] + us[None, :] * W[:, None]).astype(int), 0, wb - 1)
        py = np.clip(np.round(Y0[:, None] + vs[None, :] * H[:, None]).astype(int), 0, hb - 1)
        return maske[py, px]

    t = np.linspace(0.04, 0.96, 19)
    d1 = werte(breit, t, t).mean(axis=1)
    d2 = werte(breit, t, 1 - t).mean(axis=1)
    # Tinte bis in alle vier Ecken (je an einer von drei Stellen nahe dem Ende der Diagonale)
    nah, fern = np.array([0.04, 0.08, 0.12]), np.array([0.96, 0.92, 0.88])
    ecken = np.minimum.reduce([werte(breit, us, vs).any(axis=1)
                               for us, vs in ((nah, nah), (fern, nah), (nah, fern), (fern, fern))])
    mitte = werte(breit, np.array([0.5, 0.45, 0.55, 0.5, 0.5]), np.array([0.5, 0.5, 0.5, 0.45, 0.55])).mean(axis=1)
    # an den äußeren Teilen der Mittellinien leer (die Kreuzung selbst darf im Foto zu einem Fleck zulaufen;
    # ein Rest der Notenlinie am Arm ist erlaubt)
    rand = np.r_[np.linspace(0.04, 0.22, 5), np.linspace(0.78, 0.96, 5)]
    senkrecht = werte(ohne_linien, np.full(10, 0.5), rand).mean(axis=1)
    waagrecht = werte(ohne_linien, rand, np.full(10, 0.5)).mean(axis=1)
    gut = (np.minimum(d1, d2) >= 0.85) & ecken & (mitte >= 0.6) & (senkrecht <= 0.2) & (waagrecht <= 0.2)
    if not gut.any():
        return None
    wert = np.minimum(d1, d2) - senkrecht - waagrecht - 0.02 * np.hypot(CX - x, CY - y) / ab
    # Ein Kreuz besteht nur aus seinen zwei Strichen: Fast alle Tinte im Feld liegt nah an den Diagonalen.
    # (Zwei hohle Köpfe als Sekunde ergeben mit ihren Ringen auch ein Kreuzmuster – aber mit viel Tinte daneben.)
    for i in np.argsort(-np.where(gut, wert, -9))[:12]:
        if not gut[i]:
            break
        x0, y0, w, h = int(round(X0[i])), int(round(Y0[i])), int(round(W[i])), int(round(H[i]))
        feld = ohne_linien[max(0, y0):y0 + h, max(0, x0):x0 + w]
        if feld.sum() < 4:
            continue
        py, px = np.nonzero(feld)
        px, py = px + max(0, x0) - X0[i], py + max(0, y0) - Y0[i]
        laenge = np.hypot(W[i], H[i])
        abstand = np.minimum(np.abs(px * H[i] - py * W[i]), np.abs(px * H[i] - (H[i] - py) * W[i])) / laenge
        if (abstand > 0.2 * ab).mean() > 0.15:
            continue
        # Ein Kopf steht für sich: Rings ums Feld (ohne Linien und Hälse) kaum Tinte. Bei einer Sekunde
        # liegt dort der zweite Kopf, und zusammen füllen beide das Feld zu mehr als der Hälfte.
        r = int(round(0.3 * ab))
        umfeld = ohne_linien[max(0, y0 - r):y0 + h + r, max(0, x0 - r):x0 + w + r]
        ring = (umfeld.sum() - feld.sum()) / max(1, umfeld.size - feld.size)
        if ring > 0.12 or ohne_waag[max(0, y0):y0 + h, max(0, x0):x0 + w].mean() > 0.5:
            continue
        # Der Hals setzt an einer Ecke an; ein langer senkrechter Strich durchs Innere gehört zu etwas anderem
        # (Auflösungszeichen, Kreuz-Vorzeichen, Taktstrich)
        innen = hals[max(0, y0):y0 + h, max(0, x0 + int(0.15 * w)):x0 + int(0.85 * w)]
        if innen.size and innen.any(axis=1).mean() > 0.5 and innen.any(axis=0).sum() >= 2:
            continue
        return dict(x=float(CX[i]), y=float(CY[i]), b=float(W[i]), h=float(H[i]))
    return None


# ---------- Crescendo- und Decrescendo-Gabeln ----------

def _gabel_aus_teil(teil, ab, ohne_spitze=False):
    """Prüft einen zusammenhängenden Teil (bool-Feld) auf eine Gabel. Oberkante und Unterkante der Tinte werden
    je Spalte als Geraden angepasst (zuerst im mittleren Stück, dann nach außen, solange beide Kanten auf ihrer
    Geraden bleiben): So bleiben Buchstaben, die an einem Ende kleben (p < f), außen vor, und die an der Spitze
    zusammengelaufenen Striche eines Fotos stören nicht. ohne_spitze: die Hälfte einer Gabel, die über den
    Zeilenwechsel geht – beide Enden sind offen. Gibt (c0, c1, art, mitte) oder einen Ablehnungsgrund."""
    h, b = teil.shape
    oben, unten = np.full(b, np.nan), np.full(b, np.nan)
    laeufe, dickster = np.zeros(b, int), np.zeros(b)
    for c in range(b):
        spalte = teil[:, c]
        if not spalte.any():
            continue
        d = np.diff(np.r_[0, spalte.astype(np.int8), 0])
        anf, end = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
        oben[c], unten[c] = anf[0], end[-1]
        laeufe[c], dickster[c] = len(anf), (end - anf).max()
    # Spalten, wie sie in einer Gabel vorkommen: zwei dünne Striche oder (an der Spitze) einer
    passend = ((laeufe == 2) & (dickster <= 0.35 * ab)) | ((laeufe == 1) & (dickster <= 0.6 * ab))
    bester, start = (0, 0), None
    for c in range(b + 1):
        if c < b and passend[c]:
            start = c if start is None else start
        elif start is not None:
            if c - start > bester[1] - bester[0]:
                bester = (start, c)
            start = None
    if bester[1] - bester[0] < 2.0 * ab:
        return "zu kurz"
    # Geraden im mittleren Stück anpassen, dann wachsen lassen
    lang = bester[1] - bester[0]
    k0, k1 = bester[0] + lang // 5, bester[1] - lang // 5
    xs = np.arange(k0, k1)
    go, gu = np.polyfit(xs, oben[k0:k1], 1), np.polyfit(xs, unten[k0:k1], 1)
    grenze = max(2.0, 0.12 * ab)

    def liegt(c):
        return (passend[c] and abs(oben[c] - np.polyval(go, c)) <= grenze
                and abs(unten[c] - np.polyval(gu, c)) <= grenze)

    def wachsen(c, schritt, ende):
        fehl, letzte = 0, c
        while c != ende and fehl <= 2:
            if liegt(c):
                letzte, fehl = c, 0
            else:
                fehl += 1
            c += schritt
        return letzte
    c0, c1 = wachsen(k0, -1, bester[0] - 1), wachsen(k1 - 1, 1, bester[1]) + 1
    if c1 - c0 < 2.0 * ab:
        return "zu kurz nach Anpassung"
    xs = np.arange(c0, c1)
    drin = np.array([liegt(c) for c in xs])
    if drin.mean() < 0.85:
        return "Kanten nicht gerade"
    go, gu = np.polyfit(xs[drin], oben[c0:c1][drin], 1), np.polyfit(xs[drin], unten[c0:c1][drin], 1)
    weite_a, weite_b = np.polyval(gu, c0) - np.polyval(go, c0), np.polyval(gu, c1 - 1) - np.polyval(go, c1 - 1)
    offen, spitze = max(weite_a, weite_b), min(weite_a, weite_b)
    if ohne_spitze:
        passt = 0.45 * ab <= offen <= 1.9 * ab and spitze >= 0.15 * ab and offen - spitze >= 0.15 * ab
    else:
        passt = 0.45 * ab <= offen <= 1.9 * ab and spitze <= 0.5 * ab and offen - spitze >= 0.35 * ab
    if not passt:
        return f"Öffnung passt nicht ({offen / ab:.2f}/{spitze / ab:.2f})"
    if abs(go[0] + gu[0]) / 2 > 0.08:
        return "schief"
    aufgehend = weite_b > weite_a
    haelfte = laeufe[c0:c1] if ohne_spitze else laeufe[(c0 + c1) // 2:c1] if aufgehend else laeufe[c0:(c0 + c1) // 2]
    if (haelfte == 2).mean() < 0.75:                    # zum offenen Ende hin zwei getrennte Striche
        return "offenes Ende nicht zweistrichig"
    mitte = float(np.mean((oben[c0:c1] + unten[c0:c1]) / 2))
    return c0, c1, "crescendo" if aufgehend else "diminuendo", mitte


def _gabel_teile(seite):
    """Zusammenhängende Teile ohne Notenlinien und ohne lange senkrechte Striche (Hälse, Taktstriche)."""
    ab = seite.ab
    m = seite.ohne
    hals = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((max(3, int(1.6 * ab)), 1), np.uint8))
    m2 = (m & (1 - hals)).astype(np.uint8)
    return cv2.connectedComponentsWithStats(m2, connectivity=8)


def _gabel_haelfte(seite, teile, g, k):
    """Die andere Hälfte der Gabel g in der Nachbarzeile k, wenn g am Zeilenwechsel unterbrochen ist: zwei dünne
    Striche, die sich öffnen (Crescendo, am Anfang der nächsten Zeile) oder schließen (Decrescendo, am Ende der Zeile
    davor), ohne sich zu treffen. Auf derselben Seite der Notenzeile wie g; sonst None."""
    ab = seite.ab
    n, marken, stats, _ = teile
    links, rechts = seite.x_bereich(k)

    def abstand(system, x, y):
        """Abstand zur Notenzeile; über ihr negativ."""
        o, u = float(seite.systeme[system][0]["verlauf"](x)), float(seite.systeme[system][4]["verlauf"](x))
        return y - o if y < o else y - u if y > u else 0.0
    oben = abstand(g["system"], (g["x0"] + g["x1"]) / 2, g["y"]) < 0
    striche = []
    for i in range(1, n):
        x, y, b, h, _ = (int(v) for v in stats[i])
        # hinter Schlüssel und Vorzeichen (bis zu sieben) bzw. kurz vor dem letzten Taktstrich
        am_rand = x <= links + 14 * ab if g["art"] == "crescendo" else x + b >= rechts - 3 * ab
        d = abstand(k, x + b / 2, y + h / 2)
        if am_rand and b >= 1.5 * ab and h <= 2.6 * ab and 0.5 * ab < (-d if oben else d) < 9 * ab:
            striche.append((x, y, x + b, y + h, i))
    beste = None
    for nr, a in enumerate(striche):
        for b in striche[nr:]:                          # zwei einzelne Striche – oder einer: Ein „f“ verbindet sie
            x0, y0, x1, y1 = min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])
            if x1 - x0 < 2 * ab or y1 - y0 > 2.6 * ab or min(a[2], b[2]) - max(a[0], b[0]) < 0.7 * (x1 - x0):
                continue
            ergebnis = _gabel_aus_teil(np.isin(marken[y0:y1, x0:x1], (a[4], b[4])), ab, ohne_spitze=True)
            if isinstance(ergebnis, str) or ergebnis[2] != g["art"]:
                continue
            c0, c1, art, mitte = ergebnis
            if beste is None or c1 - c0 > beste["x1"] - beste["x0"]:
                beste = dict(art=art, x0=float(x0 + c0), x1=float(x0 + c1), y=y0 + mitte, system=k)
    return beste


def gabeln_suchen(seite):
    """Gabeln (< Crescendo, > Decrescendo): zwei dünne gerade Striche, die an einer Spitze zusammenlaufen
    und sich zum anderen Ende hin öffnen. Liste {art: "crescendo"|"diminuendo", x0, x1, y, system}. Geht eine Gabel
    über den Zeilenwechsel, stehen beide Hälften in der Liste: die erste mit weiter = zweite Hälfte, die zweite
    mit fortsetzung = True."""
    if getattr(seite, "_gabeln", None) is not None:
        return seite._gabeln
    ab = seite.ab
    seite._gabeln = funde = []
    n, marken, stats, _ = teile = _gabel_teile(seite)
    for i in range(1, n):
        x, y, b, h, flaeche = stats[i]
        if not (2.0 * ab <= b and 0.35 * ab <= h <= 2.6 * ab and b >= 1.8 * h and flaeche <= 0.5 * b * h):
            continue
        ergebnis = _gabel_aus_teil(marken[y:y + h, x:x + b] == i, ab)
        if isinstance(ergebnis, str):
            continue
        c0, c1, art, mitte = ergebnis
        cx, cy = x + (c0 + c1) / 2, y + mitte
        funde.append(dict(art=art, x0=float(x + c0), x1=float(x + c1), y=cy, system=seite.system_bei(cx, cy)))
    folge = sorted(range(len(seite.systeme)), key=lambda k: float(seite.systeme[k][2]["verlauf"](seite.bild.shape[1] / 2)))
    for g in list(funde):
        platz = folge.index(g["system"])
        links, rechts = seite.x_bereich(g["system"])
        if g["art"] == "crescendo" and g["x1"] >= rechts - 3 * ab and platz + 1 < len(folge):
            andere = _gabel_haelfte(seite, teile, g, folge[platz + 1])
            erste, zweite = g, andere
        elif g["art"] == "diminuendo" and g["x0"] <= links + 14 * ab and platz:
            andere = _gabel_haelfte(seite, teile, g, folge[platz - 1])
            erste, zweite = andere, g
        else:
            continue
        if andere is not None:
            erste["weiter"], zweite["fortsetzung"] = zweite, True
            funde.append(andere)
    return funde


def taktstriche(seite, k, mit_anteil=False):
    """Senkrechte Striche über das ganze System k: Liste (x0, x1) (Spaltenbereiche); mit_anteil: dazu
    der Tintenanteil jeder Spalte über die Systemhöhe."""
    ab = seite.ab
    h, w = seite.maske.shape
    system = seite.systeme[k]
    xs = np.arange(w)
    oben = np.asarray(system[0]["verlauf"](xs), dtype=float)
    unten = np.asarray(system[4]["verlauf"](xs), dtype=float)
    spalten = np.cumsum(seite.maske, axis=0, dtype=np.int32)          # Tinte je Spalte bis Zeile y
    a = np.clip(np.round(oben + 0.15 * ab).astype(int), 1, h - 1)
    b = np.clip(np.round(unten - 0.15 * ab).astype(int), 1, h - 1)
    gueltig = b > a
    anteil = np.zeros(w)
    anteil[gueltig] = (spalten[b[gueltig], xs[gueltig]] - spalten[a[gueltig] - 1, xs[gueltig]]) / (b[gueltig] - a[gueltig] + 1)
    voll = anteil >= 0.93
    striche, x = [], 0
    while x < w:
        if voll[x]:
            x1 = x
            while x1 + 1 < w and voll[x1 + 1]:
                x1 += 1
            striche.append((x, x1))
            x = x1 + 1
        else:
            x += 1
    return (striche, anteil) if mit_anteil else striche


def strichgruppen(seite, k):
    """Taktstriche von System k im Bild, eng nebeneinander stehende zusammen: Liste {x0, x1, art} von links nach rechts,
    art = "einfach", "doppelt" (zwei dünne), "schluss" (dünn, dick) oder "anders" (Wiederholungen, dicke Striche).
    Ein Taktstrich reicht genau von der ersten bis zur fünften Linie, und rechts von ihm ist frei; links kann ein
    Fähnchen anstoßen. Notenhälse, die durch alle Linien laufen, haben an einem Ende einen Kopf oder Balken neben sich
    oder ragen hinaus. (An 840 Taktstrichen und 1470 anderen Strichen gemessen: 11 übersehen, keiner verwechselt.)"""
    zwischen = seite.__dict__.setdefault("_strichgruppen", {})
    if k in zwischen:
        return zwischen[k]
    ab, ohne = seite.ab, seite.ohne
    h, w = seite.maske.shape
    xs = np.arange(w)
    oben, unten = (np.asarray(seite.systeme[k][i]["verlauf"](xs), dtype=float) for i in (0, 4))
    spalten = np.cumsum(cv2.dilate(seite.maske, np.ones((1, 3), np.uint8)), axis=0, dtype=np.int32)       # etwas schief ist erlaubt
    a = np.clip(np.round(oben).astype(int), 1, h - 1)
    b = np.clip(np.round(unten).astype(int), 1, h - 1)
    voll = np.where(b > a, (spalten[b, xs] - spalten[a - 1, xs]) / np.maximum(1, b - a + 1), 0) >= 0.97
    kanten = np.flatnonzero(np.diff(np.concatenate([[0], voll.astype(int), [0]])))
    nah = max(2, int(0.13 * ab))

    def tinte(z0, z1, s0, s1):
        """Anteil der Bildzeilen z0..z1, in denen zwischen den Spalten s0 und s1 etwas steht (ohne Notenlinien)."""
        teil = ohne[max(0, z0):max(0, z1), max(0, s0):max(0, s1)]
        return float(teil.any(axis=1).mean()) if teil.size else 0.0

    gruppen = []
    for x0, x1 in zip(kanten[::2] + 1, kanten[1::2] - 2):              # ohne die Verbreiterung
        if not max(2, 0.09 * ab) <= x1 - x0 + 1 <= 0.9 * ab:
            continue
        o, u, rand = int(oben[x0]), int(unten[x0]), int(0.45 * ab)
        if tinte(o - int(0.8 * ab), o - int(0.3 * ab), x0, x1 + 1) > 0.6 or tinte(u + int(0.3 * ab), u + int(0.8 * ab), x0, x1 + 1) > 0.6:
            continue
        seiten = [(x0 - 1 - nah, x0 - 1), (x1 + 2, x1 + 2 + nah)]
        links, rechts = (tinte(o + int(0.2 * ab), u - int(0.2 * ab), *s) for s in seiten)
        (ol, or_), (ul, ur) = ([tinte(z - rand, z + rand, *s) for s in seiten] for z in (o, u))
        if links > 0.36 or rechts > 0.08 or ol > 0.45 or max(or_, ul, ur) > 0.25:
            continue
        if gruppen and x0 - gruppen[-1][-1][1] <= 0.95 * ab:
            gruppen[-1].append((x0, x1))
        else:
            gruppen.append([(x0, x1)])
    aus = []
    for g in gruppen:
        dick = tuple(bool(x1 - x0 + 1 >= 0.33 * ab) for x0, x1 in g)
        art = {(False,): "einfach", (False, False): "doppelt", (False, True): "schluss"}.get(dick, "anders")
        aus.append(dict(x0=int(g[0][0]), x1=int(g[-1][1]), art=art))
    zwischen[k] = aus
    return aus


def leeres_zeilenende(seite, k):
    """Laufen die Notenlinien von System k hinter dem letzten Taktstrich weiter, ohne dass dort etwas steht?
    Rückgabe: x des Taktstrichs, sonst None. (Eine Vorankündigung – neue Tonart, neuer Schlüssel – ist Tinte.)"""
    ab = seite.ab
    ende = seite.x_bereich(k)[1]
    striche = taktstriche(seite, k)
    if not striche or not 1.2 * ab < ende - striche[-1][1] < 8 * ab:
        return None
    x = striche[-1][1]
    oben, unten = (float(seite.systeme[k][i]["verlauf"](x)) for i in (0, 4))
    feld = seite.ohne[max(0, int(oben - 2 * ab)):int(unten + 0.3 * ab), int(x + 0.35 * ab):int(ende)]
    return float(x) if feld.sum() < 0.15 * ab * ab else None


def _punkte_neben(seite, punkte, anteil, k, kante, richtung):
    """Wie _punkte_fenster, mit zwei Annahmen über den ausgefransten Rand des Strichs (ein mit dem Strich
    verschmolzener Punkte-Klecks füllt selbst über die Hälfte der Systemhöhe)."""
    return any(_punkte_fenster(seite, punkte, anteil, k, kante, richtung, schwelle) for schwelle in (0.5, 0.75))


def _punkte_fenster(seite, punkte, anteil, k, kante, richtung, schwelle):
    """Stehen direkt neben dem Strich (kante = äußerste Spalte der Strichgruppe, richtung +1 rechts,
    -1 links) die zwei Punkte eines Wiederholungszeichens? Alte Drucke setzen sie auf die Linien, neue
    in die Zwischenräume, manche lassen sie zu einem Klecks verschmelzen – deshalb zählt die Form:
    zwei gleich große Punkte übereinander (oder ein schmaler, in der Mitte symmetrischer Klecks) um
    die Mittellinie, und in ihrer Spalte sonst nichts."""
    ab = seite.ab
    h, w = punkte.shape
    # Rand des Strichs: Spalten, die noch überwiegend Tinte über die Systemhöhe haben, gehören dazu
    x = int(kante)
    while 0 < x + richtung < w - 1 and anteil[x + richtung] >= schwelle and abs(x + richtung - kante) < 0.5 * ab:
        x += richtung
    x0, x1 = (x + 1, x + 1 + int(1.35 * ab)) if richtung > 0 else (x - int(1.35 * ab), x)
    x0, x1 = max(0, x0), min(w, x1)
    if x1 - x0 < 3:
        return False
    m = float(seite.systeme[k][2]["verlauf"]((x0 + x1) / 2))
    a0, a1 = int(max(0, m - 1.9 * ab)), int(min(h, m + 1.9 * ab))
    teil = np.ascontiguousarray(punkte[a0:a1, x0:x1])
    # Spalten direkt am Strich, die auch oben und unten im System Tinte haben, gehören noch zum Strich
    r1, r2 = int(round(m - 1.4 * ab)) - a0, int(round(m + 1.4 * ab)) - a0
    spalten = range(teil.shape[1]) if richtung > 0 else range(teil.shape[1] - 1, -1, -1)
    for c in spalten:
        aussen = np.concatenate([teil[:max(0, r1), c], teil[max(0, r2):, c]])
        if len(aussen) and aussen.mean() >= 0.5:
            teil[:, c] = 0
        else:
            break
    n, lab, st, mitte = cv2.connectedComponentsWithStats(teil, 8)
    mindest = 0.05 * ab * ab

    def spalte_frei(i_liste, flaeche):
        """In den Spalten der Punkte steht sonst (fast) nichts."""
        c0 = min(st[i, 0] for i in i_liste)
        c1 = max(st[i, 0] + st[i, 2] for i in i_liste)
        fremd = (teil[:, max(0, c0 - 1):c1 + 1] > 0) & ~np.isin(lab[:, max(0, c0 - 1):c1 + 1], i_liste)
        return fremd.sum() <= 0.3 * flaeche

    # (ein Punkt im Zwischenraum, der die Linie berührt, behält beim Entfernen der Linie einen Stummel:
    #  deshalb bis einen Linienabstand hoch)
    punktartig = [i for i in range(1, n) if 0.2 * ab <= st[i, 2] <= 0.85 * ab and 0.2 * ab <= st[i, 3] <= 1.0 * ab
                  and st[i, 4] >= mindest and st[i, 4] >= 0.45 * st[i, 2] * st[i, 3]]
    for o in punktartig:
        for u in punktartig:
            dy = mitte[u][1] - mitte[o][1]
            if not (0.7 * ab <= dy <= 1.5 * ab and abs(mitte[u][0] - mitte[o][0]) <= 0.35 * ab):
                continue
            if abs(a0 + (mitte[o][1] + mitte[u][1]) / 2 - m) > 0.75 * ab:
                continue
            if max(st[o, 4], st[u, 4]) > 3.0 * min(st[o, 4], st[u, 4]):
                continue
            if spalte_frei([o, u], min(st[o, 4], st[u, 4])):
                return True
    # zu einem Klecks verschmolzene Punkte
    for i in range(1, n):
        bx, by, bw, bh, fl = (int(v) for v in st[i])
        if not (1.5 * ab <= bh <= 2.5 * ab and 0.25 * ab <= bw <= 0.9 * ab and fl >= 2 * mindest):
            continue
        if abs(a0 + by + bh / 2 - m) > 0.3 * ab or a0 + by < m - 1.35 * ab or a0 + by + bh > m + 1.35 * ab:
            continue
        # dicht am Strich und ganz im Fenster (eine Achtelpause vor dem Strich steht weiter weg)
        nah = bx if richtung > 0 else teil.shape[1] - (bx + bw)
        fern = teil.shape[1] - (bx + bw) if richtung > 0 else bx
        if nah > 0.7 * ab or fern < 1:
            continue
        stueck = lab[by:by + bh, bx:bx + bw] == i
        oben, unten = stueck[:bh // 2], stueck[bh - bh // 2:]
        fo, fu = int(oben.sum()), int(unten.sum())
        if min(fo, fu) == 0 or max(fo, fu) > 1.8 * min(fo, fu):
            continue
        xo = np.nonzero(oben.any(axis=0))[0]; xu = np.nonzero(unten.any(axis=0))[0]
        if abs(xo.mean() - xu.mean()) > 0.25 * ab or max(len(xo), len(xu)) > 1.6 * min(len(xo), len(xu)):
            continue
        if spalte_frei([i], fl):
            return True
    return False


def wiederholungen_suchen(seite, ohne=None):
    """Wiederholungszeichen: dicker Taktstrich (meist mit dünnem daneben) und zwei Punkte übereinander um
    die Mittellinie. Punkte rechts davon = Anfang, links davon = Ende (beides = Ende und Anfang).
    Rückgabe: Liste {system, x, x0, x1, art: "anfang"|"ende"}."""
    ab = seite.ab
    if ohne is None:
        ohne = Kopfpruefer(seite).ohne
    # auch blasse Punkte (alter Druck): graue Pixel zählen mit, außer direkt an einer Notenlinie
    h, w = seite.maske.shape
    zone = np.zeros((h, w), bool)
    xs = np.arange(w)
    rand = max(2, int(round(0.12 * ab)) + 2)
    for system in seite.systeme:
        for linie in system:
            ys = np.floor(np.asarray(linie["verlauf"](xs), dtype=float)).astype(int)
            for d in range(-rand, rand + 1):
                zone[np.clip(ys + d, 0, h - 1), xs] = True
    punkte = ((ohne > 0) | ((seite.bild < 185) & (seite.maske == 0) & ~zone)).astype(np.uint8)
    funde = []
    for k in range(len(seite.systeme)):
        striche, anteil = taktstriche(seite, k, mit_anteil=True)
        gruppen = []
        for a, b in striche:
            if gruppen and a - gruppen[-1][-1][1] <= 1.3 * ab:
                gruppen[-1].append((a, b))
            else:
                gruppen.append([(a, b)])
        for g in gruppen:
            if not any(b - a + 1 >= 0.28 * ab for a, b in g):
                continue                                               # kein dicker Strich dabei
            gx0, gx1 = g[0][0], g[-1][1]
            if gx1 - gx0 > 2.6 * ab:
                continue
            for art, kante, richtung in (("ende", gx0, -1), ("anfang", gx1, 1)):
                if _punkte_neben(seite, punkte, anteil, k, kante, richtung):
                    funde.append(dict(system=k, x=(gx0 + gx1) / 2, x0=float(gx0), x1=float(gx1), art=art))
    return funde


def _haken(m, x, y, ab):
    """Länge (in Linienabständen) eines senkrechten Strichs, der bei (x, y) von einer Klammerlinie nach
    unten geht; die Linie darf dort etwas höher oder tiefer liegen, der Haken leicht abgesetzt sein."""
    h, w = m.shape
    a0, a1 = int(max(0, y - 0.5 * ab)), int(min(h, y + 2.8 * ab))
    b0, b1 = int(max(0, x - 0.6 * ab)), int(min(w, x + 0.6 * ab))
    best = 0
    for c in range(b0, b1):
        sp = m[a0:a1, c]
        lauf = laengster = 0
        for v in sp:
            lauf = lauf + 1 if v else 0
            laengster = max(laengster, lauf)
        best = max(best, laengster)
    return best / ab


def volten_suchen(seite):
    """Volta-Klammern: lange dünne waagrechte Linie über dem System, an einem Ende ein Haken nach unten,
    ein Ende über einem Taktstrich (oder am Zeilenanfang). Rückgabe: Liste {system, x0, x1, y, nummer,
    haken_links, haken_rechts}."""
    ab = seite.ab
    h, w = seite.maske.shape
    m = seite.maske
    lang = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((1, int(2.5 * ab)), np.uint8))
    n, lab, st, _ = cv2.connectedComponentsWithStats(lang, 8)
    striche_je = {}
    funde = []
    for i in range(1, n):
        x, y, bw, bh, fl = (int(v) for v in st[i])
        if bw < 4.0 * ab or bh > 1.5 * ab:                           # (Höhe: eine lange Linie liegt leicht schräg)
            continue
        cx, cy = x + bw / 2, y + bh / 2
        k = seite.system_bei(cx, cy + 3 * ab)          # das System darunter
        ys0 = float(seite.systeme[k][0]["verlauf"](cx))
        if not (1.4 * ab <= ys0 - cy <= 7.5 * ab):
            continue
        if bw > 70 * ab:
            continue                                                   # Notenlinie, Trennstrich
        spalten = lab[y:y + bh, x:x + bw] == i
        dicke = float(np.median(spalten.sum(axis=0)))                 # echte Strichdicke (Linie darf schräg liegen)
        if dicke > 0.42 * ab:
            continue                                                   # Balken
        hl, hr = _haken(m, x, cy, ab), _haken(m, x + bw - 1, cy, ab)
        if max(hl, hr) < 0.8:
            continue
        # Balken einer Notengruppe: auch zwischen den Enden hängen Hälse an der Linie
        # (die Zahl der Volte am linken Ende darf die Linie berühren – erst dahinter prüfen)
        innen0, innen1 = int(x + min(3.6 * ab, 0.4 * bw)), int(x + bw - 1.0 * ab)
        hals, vorher = False, False
        for c in range(innen0, innen1):
            sp = np.nonzero(spalten[:, c - x])[0]
            a0 = int(y + sp.max() + 1) if len(sp) else int(cy)
            jetzt = bool(m[a0:a0 + int(0.7 * ab), c].all())
            hals = hals or (jetzt and vorher)                          # mindestens zwei Spalten breit
            vorher = jetzt
        if hals:
            continue
        # Rahmen (Tempoangabe, Studierzeichen): unten geschlossen
        bis = int(min(cy + 3.6 * ab, ys0 - 0.5 * ab))               # nicht bis in die Notenlinien hinein
        unten = lang[int(cy + 0.8 * ab):bis, int(x + 0.3 * ab):int(x + bw - 0.3 * ab)]
        if unten.size and (unten.any(axis=0).mean() >= 0.7):
            continue
        if k not in striche_je:
            striche_je[k] = taktstriche(seite, k)
        striche = striche_je[k]
        anfang_system = min((a for a, b in striche), default=x) if striche else x
        nah_l = min((abs((a + b) / 2 - x) for a, b in striche), default=1e9) / ab
        nah_r = min((abs((a + b) / 2 - (x + bw)) for a, b in striche), default=1e9) / ab
        zeilenanfang = x < anfang_system + 1.0 * ab or x < 0.12 * w
        if not (nah_l <= 1.0 or nah_r <= 1.0 or zeilenanfang):
            continue
        funde.append(dict(system=k, x0=float(x), x1=float(x + bw), y=float(cy), haken_links=round(hl, 2),
                          haken_rechts=round(hr, 2), nah_l=round(nah_l, 2), nah_r=round(nah_r, 2), laenge=round(bw / ab, 1)))
    for f in funde:
        f["nummer"] = _volta_nummer(seite, f)
    # ohne lesbare Zahl nur, wenn die Klammer lang ist und einen kräftigen Haken hat
    funde = [f for f in funde if f["nummer"] is not None
             or (f["laenge"] >= 8 and max(f["haken_links"], f["haken_rechts"]) >= 1.5 and min(f["nah_l"], f["nah_r"]) <= 0.6)]
    return sorted(funde, key=lambda f: (f["system"], f["x0"]))


def _volta_nummer(seite, f):
    """Zahl unter dem linken Ende der Klammer („1.“, „2.“) per Texterkennung; None, wenn unlesbar."""
    ab = seite.ab
    h, w = seite.bild.shape
    a0, a1 = int(f["y"] + 0.35 * ab), int(min(h, f["y"] + 2.9 * ab))
    b0, b1 = int(max(0, f["x0"] + 0.3 * ab)), int(min(w, f["x0"] + 3.6 * ab))
    if a1 <= a0 or b1 <= b0:
        return None
    teil = seite.bild[a0:a1, b0:b1]
    text = _ocr_lesen(teil)
    text = text.replace("l", "1").replace("I", "1").replace("|", "1").replace("i", "1").replace("Z", "2").replace("z", "2")
    z = re.findall(r"[1-4]", text)
    return int(z[0]) if z else None


class Zeichenfinder:
    """Kleine Zeichen über und unter Notenköpfen (Artikulationen) finden und nach ihrer Form bestimmen:
    st Punkt (Staccato), sz Keil (Staccatissimo), te Strich (Tenuto), ak Akzent (>), ma Marcato (^/v),
    fe Fermate. Notenlinien und lange senkrechte Striche (Hälse, Taktstriche) sind vorher entfernt.
    Zusammengewachsene Zeichen (Strich + Akzent „≥“, Strich + Punkt) werden zerlegt."""

    KURZ = ("st", "sz", "te")

    def __init__(self, seite, kopf=None):
        """kopf: wahlweise kopf(x, y, suche) – Anteil erkannter Notenkopf-Pixel (Segmentierungsnetz) in
        einem kopfgroßen Fenster; damit werden Notenköpfe nicht mit Vorzeichen verwechselt."""
        self.seite = seite
        self.kopf = kopf
        ab = self.ab = seite.ab
        self.kp = Kopfpruefer(seite)
        ohne = self.kp.ohne
        senkrecht = cv2.morphologyEx(ohne, cv2.MORPH_OPEN, np.ones((max(3, int(round(1.6 * ab))), 1), np.uint8))
        self.maske = ohne & (1 - senkrecht)
        self.senk = senkrecht
        self.alles = ohne                               # zum Prüfen, ob ein Zeichen frei steht
        self.n, self.lab, self.st, self.mitte = cv2.connectedComponentsWithStats(self.maske, 8)
        self._formen = {}
        self._mitte_ohne_rest = {}

    def kopf_x(self, x, y):
        """Mitte des Notenkopfs nahe x – homrs Lage liegt manchmal gut einen Linienabstand daneben:
        das nächstgelegene Maximum im Umkreis von 1,9 Linienabständen, bevorzugt in der Notenkopf-Maske
        (sonst im Füllgrad, ab 0,45)."""
        ab = self.ab
        d = np.arange(-1.9, 1.901, 0.1)
        if self.kopf is not None:
            f, schwelle = np.array([self.kopf(x + t * ab, y, 0.0) for t in d]), 0.3
        else:
            f, schwelle = np.array([self.kp.fuellung(x + t * ab, y, suchbreite=0) for t in d]), 0.45
        g = np.convolve(np.pad(f, 1, mode="edge"), [0.25, 0.5, 0.25], mode="valid")
        spitzen = [i for i in range(len(g)) if g[i] >= schwelle and (i == 0 or g[i] >= g[i - 1])
                   and (i == len(g) - 1 or g[i] >= g[i + 1])]
        if not spitzen:
            return x
        i = min(spitzen, key=lambda j: abs(d[j]))
        j0 = j1 = i                                    # Plateau: dessen Mitte (höchstens ±0,4 ab)
        while j0 > 0 and g[j0 - 1] >= g[i] - 0.02 and i - j0 < 4:
            j0 -= 1
        while j1 < len(g) - 1 and g[j1 + 1] >= g[i] - 0.02 and j1 - i < 4:
            j1 += 1
        return float(x + (d[j0] + d[j1]) / 2 * ab)

    def frei(self, k, ausser=()):
        """Steht die Komponente frei (etwas Weiß ringsum)? Bruchstücke von Köpfen, Balken und Hälsen nicht.
        Komponenten in `ausser` (z. B. das zweite Zeichen von „≥“) stören nicht."""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        r = max(2, int(round(0.2 * ab)))
        a0, a1 = max(0, y - r), min(self.alles.shape[0], y + h + r)
        b0, b1 = max(0, x - r), min(self.alles.shape[1], x + w + r)
        lab = self.lab[a0:a1, b0:b1]
        fenster = self.alles[a0:a1, b0:b1].astype(bool) & (lab != k)
        if ausser:
            fenster &= ~np.isin(lab, list(ausser))
        return fenster.sum() <= max(2, 0.03 * (a1 - a0) * (b1 - b0))

    def _form_teil(self, teil):
        """Form eines Zeichens aus seiner Maske (ohne Fermate): Kürzel oder None."""
        ab = self.ab
        h, w = teil.shape
        fl = int(teil.sum())
        bw, bh = w / ab, h / ab
        if fl < 0.04 * ab * ab or bw > 2.6 or bh > 1.6:
            return None
        fuell = fl / max(1, w * h)
        breiten = teil.sum(axis=1)
        viertel = max(1, h // 4)
        oben_b, unten_b = breiten[:viertel].mean(), breiten[-viertel:].mean()
        spitz = max(oben_b, unten_b) / max(1.0, min(oben_b, unten_b))     # Keil: ein Ende schmal
        if 0.26 <= bw <= 0.7 and 0.24 <= bh <= 0.7 and 0.6 <= bw / max(bh, 1e-6) <= 1.7 and fuell >= 0.5:
            return "st"
        if 0.26 <= bw <= 0.7 and 0.24 <= bh <= 0.95 and bw / max(bh, 1e-6) >= 0.45 and fuell >= 0.55 and spitz < 1.4:
            return "st"                                   # längliches, aber symmetrisches Oval (Foto)
        if 0.45 <= bh <= 1.1 and bw <= 0.5 and bh / max(bw, 1e-6) >= 1.6 and fuell >= 0.4:
            # Keil: verjüngt sich zu einem Ende (ein Halsrest ist überall gleich breit)
            return "sz" if spitz >= 1.6 else None
        if 0.6 <= bw <= 2.1 and 0.14 <= bh <= 0.5 and (bw / max(bh, 1e-6) >= 3.0 and fuell >= 0.55
                                                        or bw / max(bh, 1e-6) >= 2.3 and fuell >= 0.65
                                                        or bw / max(bh, 1e-6) >= 2.0 and fuell >= 0.72):
            return "te"
        if 0.6 <= bw <= 1.9 and 0.3 <= bh <= 1.3 and fuell <= 0.65 and self._spitze(teil):
            return "ak"
        if 0.45 <= bw <= 1.3 and 0.45 <= bh <= 1.4 and fuell <= 0.65 and 0.6 <= bw / bh <= 1.6:
            if self._spitze(teil.T) or self._spitze(teil.T[::-1]):
                return "ma"
        return None

    @staticmethod
    def _spitze(teil):
        """Winkel ">": zwei gerade Arme von links oben und links unten treffen sich rechts in halber Höhe;
        links in der Mitte offen. (Bogenstücke haben die Spitze oben oder unten, nicht in der Mitte.)
        Für Marcato "^"/"v" wird die gedrehte Maske geprüft."""
        h, w = teil.shape
        if h < 4 or w < 4:
            return False
        belegt = teil.any(axis=1)
        rechts = np.where(belegt, w - 1 - np.argmax(teil[:, ::-1], axis=1), -1)
        links = np.where(belegt, np.argmax(teil, axis=1), w)
        spitze = np.nonzero(rechts >= 0.85 * (w - 1))[0]
        if not len(spitze) or not 0.3 <= spitze.mean() / (h - 1) <= 0.7:
            return False
        q = max(1, h // 4)
        oben, unten = [r for r in range(q) if belegt[r]], [r for r in range(h - q, h) if belegt[r]]
        if not oben or not unten:
            return False
        if min(links[oben]) > 0.35 * w or min(links[unten]) > 0.45 * w:
            return False
        if max(rechts[oben]) > 0.75 * w or max(rechts[unten]) > 0.75 * w:
            return False                                 # die Arme enden links deutlich vor der Spitze
        mitte = [r for r in range(int(0.4 * h), int(0.6 * h) + 1) if belegt[r]]
        return bool(mitte) and min(links[mitte]) >= 0.3 * w

    def form(self, k):
        """Form einer Komponente: Kürzel oder None."""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        art = self._form_teil(self.lab[y:y + h, x:x + w] == k)
        if art is None and 1.0 * ab <= w <= 2.6 * ab and 0.4 * ab <= h <= 1.4 * ab and fl / max(1, w * h) <= 0.6:
            # Fermate: Bogen, darunter (oder darüber) ein Punkt in der Mitte
            cx = x + w / 2
            for j in range(1, self.n):
                if j == k:
                    continue
                px, py = self.mitte[j]
                if (abs(px - cx) <= 0.35 * ab and y - 0.2 * ab <= py <= y + h + 0.2 * ab
                        and self.st[j, 4] <= 0.6 * ab * ab):
                    return "fe"
        return art

    def formen(self, k):
        """Kürzel einer Komponente als Liste von oben nach unten. Ist sie keine einzelne Form, wird ein
        Strich am oberen oder unteren Rand abgetrennt und der Rest bestimmt („≥“ = Akzent über Strich)."""
        if k in self._formen:
            return self._formen[k]
        art = self.form(k)
        ergebnis = [art] if art else []
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        if not art and 1.0 * ab <= w <= 2.2 * ab and 0.5 * ab <= h <= 1.8 * ab:
            teil = self.lab[y:y + h, x:x + w] == k
            breite = teil.sum(axis=1)
            for oben in (True, False):
                reihen = list(range(h) if oben else range(h - 1, -1, -1))
                vorlauf = 0                                   # Randpixel und schräge Kante überspringen
                while vorlauf < 3 and breite[reihen[vorlauf]] < 0.75 * w:
                    vorlauf += 1
                n = 0
                for r in reihen[vorlauf:]:
                    if breite[r] < 0.75 * w:
                        break
                    n += 1
                if not (max(2, 0.1 * ab) <= n <= 0.4 * ab):
                    continue
                schnitt = vorlauf + n + 1
                rest = teil[schnitt:] if oben else teil[:h - schnitt]
                ys, xs = np.nonzero(rest)
                if len(ys) == 0:
                    continue
                if xs.max() - xs.min() + 1 <= 0.35 * w and len(ys) <= 0.3 * fl and 0.14 * ab <= n <= 0.5 * ab:
                    ergebnis = ["te"]                         # Strich mit kleinem Anhängsel (Foto)
                    break
                if ys.max() - ys.min() + 1 < 0.25 * ab:
                    continue
                art2 = self._form_teil(rest[ys.min():ys.max() + 1, xs.min():xs.max() + 1])
                if art2 in ("ak", "ma", "st"):
                    ergebnis = ["te", art2] if oben else [art2, "te"]
                    break
        if not ergebnis or ergebnis in (["st"], ["sz"]):
            # Punkt an einer Notenlinie: Linienrest abschneiden – für die Form und für die Lage
            # (mit dem Stummel sieht ein runder Punkt wie ein Keil aus)
            rest = self._linienrest_weg(k)
            if rest is not None and self._form_teil(rest[0]) == "st":   # nur Punkte (Bogenenden würden zu Strichen)
                ergebnis = ["st"]
                self._mitte_ohne_rest[k] = rest[1]
        self._formen[k] = ergebnis
        return ergebnis

    def mitte_von(self, k):
        """Mitte einer Komponente (ohne angehängten Linienrest, falls abgeschnitten)."""
        return self._mitte_ohne_rest.get(k, tuple(self.mitte[k]))

    def _linienrest_weg(self, k):
        """Berührt ein Zeichen eine Notenlinie, bleibt beim Entfernen der Linie ein Stummel daran hängen
        (die Linie wird nur dort entfernt, wo nichts anderes sie kreuzt) – ein runder Punkt sieht dann wie
        ein Keil aus. Zeilen in der Linienzone an den Enden abschneiden: (Maske, Mitte) des Rests."""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        if h > 1.25 * ab or w > 0.8 * ab:                     # Punkt mit Stummel (oben und unten), nichts Größeres
            return None
        cx, cy = self.mitte[k]
        linien = self.seite.linien_bei(cx, cy)
        dicke = max(2, int(round(ab * 0.12)) + 1)            # wie die Linienzone im Kopfprüfer
        in_zone = [any(-dicke <= y + r - int(np.floor(lin)) <= dicke + 1 for lin in linien) for r in range(h)]
        oben, unten = 0, h
        while oben < h and in_zone[oben]:
            oben += 1
        while unten > oben and in_zone[unten - 1]:
            unten -= 1
        if (oben == 0 and unten == h) or unten - oben < 3 or (h - (unten - oben)) > 0.55 * h:
            return None
        rest = self.lab[y + oben:y + unten, x:x + w] == k
        ys, xs = np.nonzero(rest)
        if not len(ys):
            return None
        return (rest[ys.min():ys.max() + 1, xs.min():xs.max() + 1],
                (float(x + xs.mean()), float(y + oben + ys.mean())))

    def hals(self, x, y_oben, y_unten):
        """Halsrichtung am Notenkopf: "hoch" (Hals rechts nach oben), "runter" (links nach unten) oder None."""
        ab = self.ab
        h, w = self.senk.shape

        def menge(x0, x1, y0, y1):
            x0, x1, y0, y1 = int(max(0, x0)), int(min(w, x1)), int(max(0, y0)), int(min(h, y1))
            return int(self.senk[y0:y1, x0:x1].sum()) if x1 > x0 and y1 > y0 else 0
        hoch = menge(x - 0.2 * ab, x + 1.2 * ab, y_oben - 3.2 * ab, y_oben - 0.3 * ab)
        runter = menge(x - 1.2 * ab, x + 0.2 * ab, y_unten + 0.3 * ab, y_unten + 3.2 * ab)
        if hoch >= ab and hoch > 1.5 * runter:
            return "hoch"
        if runter >= ab and runter > 1.5 * hoch:
            return "runter"
        return None

    def _seitlich_frei(self, k, ausser=()):
        """Links und rechts (je 0,5 Linienabstände) auf gleicher Höhe nichts, was mindestens halb so groß
        ist: kein Nachbar in einer Punktreihe, kein Text („rit.“). Kleine Druckflecken stören nicht, der
        eigene Notenkopf (ausser) auch nicht."""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        h_, w_ = self.lab.shape
        a0, a1 = int(max(0, y - 0.3 * ab)), int(min(h_, y + h + 0.3 * ab))
        b0, b1 = int(max(0, x - 0.5 * ab)), int(min(w_, x + w + 0.5 * ab))
        andere = set(np.unique(self.lab[a0:a1, b0:b1])) - {0, k} - set(ausser)
        return not any(self.st[j, 4] >= 0.5 * fl for j in andere)

    def _fermatenpunkt(self, k, richtung):
        """Liegt direkt jenseits des Punkts (vom Kopf weg) ein kurzer Bogen, mittig darüber? Dann ist es
        der Punkt einer Fermate."""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        cx = self.mitte[k][0]
        h_, w_ = self.lab.shape
        a0, a1 = (y - 0.7 * ab, y) if richtung < 0 else (y + h, y + h + 0.7 * ab)
        a0, a1 = int(max(0, a0)), int(min(h_, a1))
        b0, b1 = int(max(0, cx - 0.4 * ab)), int(min(w_, cx + 0.4 * ab))
        if a1 <= a0 or b1 <= b0:
            return False
        for j in set(np.unique(self.lab[a0:a1, b0:b1])) - {0, k}:
            jx, jy, jw, jh, jf = (int(v) for v in self.st[j])
            if 1.0 * ab <= jw <= 2.8 * ab and jh <= 1.6 * ab and abs(self.mitte[j][0] - cx) <= 0.4 * ab:
                return True
        return False

    def _in_klammer(self, k):
        """Steht die Komponente zwischen zwei langen waagrechten Teilen auf gleicher Höhe – wie die Zahl
        in einer Triolenklammer?"""
        ab = self.ab
        x, y, w, h, fl = (int(v) for v in self.st[k])
        cy = self.mitte[k][1]
        h_, w_ = self.lab.shape
        a0, a1 = int(max(0, cy - 0.6 * ab)), int(min(h_, cy + 0.6 * ab))
        seiten = []
        for b0, b1 in ((x - 1.2 * ab, x), (x + w, x + w + 1.2 * ab)):
            b0, b1 = int(max(0, b0)), int(min(w_, b1))
            ks = set(np.unique(self.lab[a0:a1, b0:b1])) - {0, k} if b1 > b0 else set()
            seiten.append(any(self.st[j, 2] >= 1.5 * ab and self.st[j, 3] <= 1.0 * ab
                              and abs(self.mitte[j][1] - cy) <= 0.6 * ab for j in ks))
        return all(seiten)

    def _spalte_frei(self, xs, y0, y1, ausser):
        """Zwischen Kopf und Zeichen nichts außer Notenlinien und Hälsen (ausser: Zeichen-Komponenten)."""
        ab = self.ab
        h, w = self.lab.shape
        a0, a1 = int(max(0, min(y0, y1))), int(min(h, max(y0, y1)))
        b0, b1 = int(max(0, xs - 0.35 * ab)), int(min(w, xs + 0.35 * ab))
        if a1 <= a0 or b1 <= b0:
            return True
        lab = self.lab[a0:a1, b0:b1]
        tinte = (lab > 0) & ~np.isin(lab, list(ausser))
        return tinte.sum() <= max(3, 0.02 * (a1 - a0) * (b1 - b0))

    def zeichen_bei(self, x, y_oben, y_unten, kopf_suchen=True):
        """Artikulationszeichen am Notenkopf (bzw. Akkord von y_oben bis y_unten) bei x: Liste von
        (Kürzel, Abstand, Komponente). Punkt, Keil und Strich stehen auf der Kopfseite gegenüber dem
        Hals, genau über bzw. unter dem Kopf, im System in einem Zwischenraum (nicht auf einer Linie);
        außerhalb des Systems auch weiter weg, wenn dazwischen nichts steht. Akzent, Marcato und Fermate
        auch auf der Halsseite und weiter weg. Nicht gewertet: Bruchstücke des Kopfes (zu nah) und
        Hilfslinien zwischen einem Kopf außerhalb des Systems und dem System."""
        ab = self.ab
        h, w = self.lab.shape
        xo = self.kopf_x(x, y_oben) if kopf_suchen else x
        xu = (self.kopf_x(x, y_unten) if y_unten != y_oben else xo) if kopf_suchen else x
        hals = self.hals((xo + xu) / 2, y_oben, y_unten)
        linien = self.seite.linien_bei(x, (y_oben + y_unten) / 2)
        funde = []
        for seite_ in ("oben", "unten"):
            xs, yk, r = (xo, y_oben, -1) if seite_ == "oben" else (xu, y_unten, 1)
            a, b = sorted((yk + r * 0.55 * ab, yk + r * 4.4 * ab))
            a, b = int(max(0, a)), int(min(h, b))
            x0, x1 = int(max(0, xs - 1.0 * ab)), int(min(w, xs + 1.0 * ab))
            if b <= a or x1 <= x0:
                continue
            kopfseite = hals is None or (hals == "hoch" and seite_ == "unten") or (hals == "runter" and seite_ == "oben")
            kandidaten = []
            for k in set(np.unique(self.lab[a:b, x0:x1])) - {0}:
                k = int(k)
                cx, cy = self.mitte[k]
                if not (a - 0.5 * ab <= cy <= b + 0.5 * ab and abs(cx - xs) <= 1.0 * ab):
                    continue
                arten = self.formen(k)
                cx, cy = self.mitte_von(k)
                if arten and a <= cy <= b and abs(cx - xs) <= 0.75 * ab:
                    kandidaten.append((abs(cy - yk) / ab, k, arten))
            zeichen = {k for _, k, _ in kandidaten}
            kopf_ks = {int(self.lab[int(min(h - 1, max(0, yk + t * ab))), int(min(w - 1, max(0, xs)))])
                       for t in (-0.3, 0.0, 0.3)} - {0}          # der Kopf selbst stört nicht
            gefunden = set()
            for abstand, k, arten in sorted(kandidaten):
                sx, sy, sw, sh, fl = (int(v) for v in self.st[k])
                cx, cy = self.mitte_von(k)
                nah = (yk - (sy + sh)) / ab if seite_ == "oben" else (sy - yk) / ab
                if nah < 0.6:                                        # Teil des Kopfes
                    continue
                if (seite_ == "unten" and yk < linien[0] - 0.75 * ab and cy < linien[0]) or \
                        (seite_ == "oben" and yk > linien[4] + 0.75 * ab and cy > linien[4]):
                    continue                                         # Hilfslinien
                # außerhalb des Systems (bis 1,6 ab jenseits der Randlinie) bei einem Kopf im System
                aussen = (linien[0] - 1.6 * ab <= cy < linien[0] - 0.3 * ab or linien[4] + 0.3 * ab < cy <= linien[4] + 1.6 * ab)
                im_system = linien[0] - 0.6 * ab <= yk <= linien[4] + 0.6 * ab
                kante = sy + sh if seite_ == "oben" else sy
                frei_weit = aussen and im_system and self._spalte_frei(xs, yk + r * 0.75 * ab, kante, zeichen | kopf_ks)
                for art in arten:
                    if art in self.KURZ:
                        if not kopfseite or not self.frei(k, (zeichen - {k}) | kopf_ks):
                            continue                                 # (der eigene Kopf darf direkt daneben liegen)
                        if not (abstand <= 2.6 or (frei_weit and abstand <= 4.2 and self._seitlich_frei(k, kopf_ks))):
                            continue
                        if len(arten) == 1:
                            if min(abs(cy - l) for l in linien) < 0.25 * ab:
                                continue                             # auf einer Linie: Rest von Linie/Bogen
                            if art == "st" and (not self._seitlich_frei(k, kopf_ks) or self._fermatenpunkt(k, r)):
                                continue                             # Punktreihe, Text, Fermatenpunkt
                        if art == "st" and abs(cx - xs) > 0.5 * ab:
                            continue
                    elif not (abstand <= 3.6 or (frei_weit and abstand <= 4.4)) or self._in_klammer(k):
                        continue
                    gruppe = "kurz" if art in self.KURZ else "lang"
                    if art != "fe" and gruppe in gefunden:
                        continue                                 # je Seite ein Punkt/Strich, ein Akzent
                    if art != "fe":
                        gefunden.add(gruppe)
                    funde.append((art, abstand, k))
        return funde


def pausen_form(seite, x, y):
    """Höhe und Oberkante (in Linienabständen; Oberkante gemessen ab der obersten Notenlinie) des
    Zeichens an der Stelle (x, y), ohne Notenlinien. Viertelpausen sind etwa 3 Linienabstände hoch,
    Achtelpausen etwa 2."""
    ab = seite.ab
    ys = seite.linien_bei(x, y)
    a, e = int(max(0, ys[0] - 2 * ab)), int(min(seite.bild.shape[0], ys[4] + 2 * ab))
    xa, xb = int(max(0, x - 1.5 * ab)), int(min(seite.bild.shape[1], x + 1.5 * ab))
    if e <= a or xb <= xa:
        return None
    m = seite.ohne_linien(a, e, xa, xb, ys)
    n, lab, st, _ = cv2.connectedComponentsWithStats(m, 8)
    beste = None
    for i in range(1, n):
        if st[i, 4] < 0.2 * ab * ab:
            continue
        cx, cy = xa + st[i, 0] + st[i, 2] / 2, a + st[i, 1] + st[i, 3] / 2
        d = abs(cx - x) + 0.3 * abs(cy - y)
        if beste is None or d < beste[0]:
            beste = (d, st[i, 3] / ab, (a + st[i, 1] - ys[0]) / ab)
    return None if beste is None else beste[1:]


def _imgpos(note):
    for kind in note:
        if kind.tag is ET.Comment and "imgpos" in (kind.text or ""):
            return tuple(int(v) for v in re.findall(r"\d+", kind.text))
    return None


def mehrtaktpausen(wurzel, seite, protokoll=print):
    """Für fertige MusicXML-Dateien (Aufruf von Hand): Takt mit nur einer Pause, an deren Stelle
    ein Mehrtaktbalken mit Zahl steht -> Mehrtaktpause mit dieser Zahl. Im Notenleser selbst
    geschieht das schon beim Lesen (notenleser.mehrtaktpausen_bild)."""
    for teil in wurzel.iter("part"):
        for takt in list(teil.findall("measure")):
            noten = takt.findall("note")
            if len(noten) != 1 or noten[0].find("rest") is None:
                continue
            pos = _imgpos(noten[0])
            if pos is None:
                continue
            erg = mehrtaktpause_bei(seite, *pos)
            if getattr(seite, "debug", False):
                protokoll(f"  [debug] Takt {takt.get('number')}: Pause bei {pos}, Mehrtaktpause {erg}")
            if not erg or not erg[0] or erg[0] < 2:
                continue
            n = erg[0]
            mr = takt.find("attributes/measure-style/multiple-rest")
            if mr is not None:
                if mr.text != str(n):
                    protokoll(f"Mehrtaktpause: {n} statt {mr.text} Takte (Takt {takt.get('number')})")
                    mr.text = str(n)
                continue
            attr = takt.find("attributes")
            if attr is None:
                attr = ET.Element("attributes")
                takt.insert(0, attr)
            stil = ET.SubElement(attr, "measure-style")
            ET.SubElement(stil, "multiple-rest").text = str(n)
            noten[0].find("rest").set("measure", "yes")
            protokoll(f"Mehrtaktpause erkannt: {n} Takte (Takt {takt.get('number')})")
    return wurzel


if __name__ == "__main__":
    bild = cv2.imread(sys.argv[1], 0)
    seite = Seite(bild)
    seite.debug = True
    baum = ET.parse(sys.argv[2], parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    mehrtaktpausen(baum.getroot(), seite)
    if len(sys.argv) > 3:
        baum.write(sys.argv[3], encoding="utf-8", xml_declaration=True)


# ----------------------------------------------------------------------------------------------
# Gegenprobe: Gibt es an der Stelle einer gelesenen Note wirklich einen Notenkopf?
# ----------------------------------------------------------------------------------------------
STUFEN = "CDEFGAB"
UNTERSTE_LINIE = {"clef_G2": ("E", 4), "clef_F4": ("G", 2), "clef_C3": ("F", 3), "clef_C4": ("D", 3),
                  "clef_G1": ("G", 4), "clef_F3": ("B", 2), "clef_C1": ("C", 4), "clef_C2": ("A", 3),
                  "clef_C5": ("B", 2), "clef_F5": ("D", 2)}


def _stufe(step, octave):
    return int(octave) * 7 + STUFEN.index(step)


class Kopfpruefer:
    """Füllgrad (Anteil schwarzer Pixel ohne Notenlinien) in einem kopfgroßen Fenster."""

    def __init__(self, seite):
        self.seite = seite
        self.ohne = seite.ohne
        self.integral = cv2.integral(self.ohne)

    def fuellung(self, x, y, suchbreite=1.2):
        ab = self.seite.ab
        hw, hh = 0.6 * ab, 0.38 * ab
        h, w = self.ohne.shape
        y0, y1 = int(max(0, y - hh)), int(min(h, y + hh))
        if y1 <= y0:
            return 0.0
        beste = 0.0
        for xm in np.arange(x - suchbreite * ab, x + suchbreite * ab + 1, max(1.0, ab / 8)):
            x0, x1 = int(max(0, xm - hw)), int(min(w, xm + hw))
            if x1 <= x0:
                continue
            I = self.integral
            summe = I[y1, x1] - I[y0, x1] - I[y1, x0] + I[y0, x0]
            beste = max(beste, summe / ((x1 - x0) * (y1 - y0)))
        return float(beste)

    def soll_y(self, x, y_hinweis, pitch, schluessel):
        """Erwartete y-Lage einer Tonhöhe im System, das y_hinweis am nächsten liegt."""
        ys = self.seite.linien_bei(x, y_hinweis)
        ab = (ys[4] - ys[0]) / 4
        unten = UNTERSTE_LINIE.get(schluessel, ("E", 4))
        k = _stufe(pitch[0], pitch[1:]) - _stufe(*unten)
        return ys[4] - k * ab / 2
