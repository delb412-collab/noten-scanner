"""Notensatz: MusicXML -> PDF (A4) über Verovio, optional transponiert."""
from __future__ import annotations

import base64
import io
import os
import re
import tempfile
import threading
from xml.sax.saxutils import escape

OPTIONEN = {"pageWidth": 2100, "pageHeight": 2970, "scale": 45, "adjustPageHeight": False,
            "footer": "none", "header": "auto", "breaks": "auto", "pageMarginLeft": 100,
            "pageMarginRight": 100, "pageMarginTop": 80, "pageMarginBottom": 80,
            "justifyVertically": True,      # volle Seiten bis unten nutzen
            "defaultBottomMargin": 1.5}     # sonst sitzt die Note von „♩ = 126“ auf der obersten Linie
A4 = (210 / 25.4 * 96, 297 / 25.4 * 96)     # Breite und Höhe in CSS-Pixeln
KOMPONIST = "identification/creator[@type='composer']"


def fuer_verovio(musicxml: str) -> str:
    """Verovio fasst eine Mehrtaktpause zu einem Takt zusammen: Vom ersten Takt des Blocks liest es nur,
    was vor der Pausen-Angabe steht, von den übrigen nur den Taktstrich. Zweierlei geht dabei verloren:
    - Endet im letzten Takt eine Volta-Klammer, bleibt sie offen, und die zweite Volte bekommt die
      falsche Nummer. Das Ende der Klammer wandert deshalb an den ersten Takt des Blocks.
    - Textangaben und Studierzeichen im Block verschwinden. Sie wandern vor die Pausen-Angabe.
    Außerdem setzt Verovio den Namen der Stimme links neben die erste Zeile; ein langer Name („Trumpet 2,
    Flugelhorn 2“) nimmt ihr die halbe Breite. Er steht deshalb wie auf gedruckten Stimmen als kleinere
    Zeile unter dem Titel. Und vor der Note einer Metronomangabe fehlt der Abstand („Allegro♩ = 126“).
    Das gilt nur für den Satz; die gespeicherte Datei bleibt, wie MusicXML es verlangt."""
    import xml.etree.ElementTree as ET
    try:
        wurzel = ET.fromstring(musicxml.encode("utf-8") if isinstance(musicxml, str) else musicxml)
    except ET.ParseError:
        return musicxml
    geaendert = False
    namen = [pn for pn in wurzel.iter("part-name") if (pn.text or "").strip() and pn.get("print-object") != "no"]
    if namen or (wurzel.findtext(KOMPONIST) or "").strip():
        work = wurzel.find("work")
        if work is None:
            work = ET.Element("work")
            wurzel.insert(0, work)
        if work.find("work-number") is None:              # Verovio setzt sie als Untertitel
            zeile = ET.Element("work-number")
            zeile.text = namen[0].text.strip() if namen else "\u00a0"      # Platz für den Komponisten
            work.insert(0, zeile)
        for pn in namen:
            pn.set("print-object", "no")
        geaendert = True
    for angabe in wurzel.iter("direction"):
        for wort, danach in zip(angabe, list(angabe)[1:]):
            worte = wort.findall("words")
            if worte and (worte[-1].text or "").strip() and danach.find("metronome") is not None and not worte[-1].text[-1].isspace():
                worte[-1].text += "\u00a0"
                geaendert = True
    for teil in wurzel.iter("part"):
        takte = teil.findall("measure")
        for k, takt in enumerate(takte):
            mr = takt.find("attributes/measure-style/multiple-rest")
            if mr is None or not (mr.text or "").strip().isdigit():
                continue
            n = min(int(mr.text), len(takte) - k)
            if n < 2:
                continue
            for quelle in [b for b in takte[k + n - 1].findall("barline") if b.get("location", "right") == "right"]:
                enden = quelle.findall("ending")
                if not enden:
                    continue
                ziel = next((b for b in takt.findall("barline") if b.get("location", "right") == "right"), None)
                if ziel is None:
                    ziel = ET.SubElement(takt, "barline", location="right")
                for e in enden:
                    quelle.remove(e)
                    ziel.insert(0, e)
                if len(quelle) == 0:
                    takte[k + n - 1].remove(quelle)
                geaendert = True
            angabe = next(a for a in takt.findall("attributes") if a.find("measure-style/multiple-rest") is not None)
            stelle = list(takt).index(angabe)
            texte = [(takt, d) for d in list(takt)[stelle + 1:] if d.tag == "direction"]
            texte += [(m, d) for m in takte[k + 1:k + n] for d in m.findall("direction")]
            for eltern, d in texte:
                eltern.remove(d)
                takt.insert(stelle, d)
                stelle += 1
                geaendert = True
    return ET.tostring(wurzel, encoding="unicode", xml_declaration=True) if geaendert else musicxml


_schriften = {"schloss": threading.Lock(), "angemeldet": None}


def schriften_anmelden() -> int:
    """Verovio legt seine Schriften (Leipzig für Notenzeichen, Liberation für Text) nur so bei, wie ein Browser sie
    liest; Cairo sucht beim System. Ohne Anmeldung steht im PDF ein leeres Kästchen statt der Note in „♩ = 126“, und
    auf einem Server ohne Schriften kommt aller Text in einer zu breiten Ersatzschrift ohne Kursiv.
    Rückgabe: Zahl der angemeldeten Schriften (0: Der Satz läuft trotzdem, nur mit den Schriften des Systems)."""
    import ctypes
    import ctypes.util
    import verovio
    with _schriften["schloss"]:
        if _schriften["angemeldet"] is not None:
            return _schriften["angemeldet"]
        _schriften["angemeldet"] = 0
        try:
            fc = ctypes.CDLL(ctypes.util.find_library("fontconfig") or "libfontconfig.so.1")
            fc.FcConfigAppFontAddFile.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
            ordner = tempfile.mkdtemp(prefix="notenschriften-")
            for name in ("Leipzig", "Liberation"):
                with open(os.path.join(os.path.dirname(verovio.__file__), "data", name + ".css"), encoding="utf-8") as f:
                    teile = re.findall(r"url\(data:[^,)]*;base64,([^)]+)\)", f.read())
                for i, teil in enumerate(teile):
                    pfad = os.path.join(ordner, f"{name}{i}.woff2")
                    with open(pfad, "wb") as f:
                        f.write(base64.b64decode(teil.strip("\"' ")))
                    _schriften["angemeldet"] += bool(fc.FcConfigAppFontAddFile(None, os.fsencode(pfad)))
        except (OSError, AttributeError, ValueError) as fehler:
            print(f"Schriften für den PDF-Satz fehlen: {type(fehler).__name__}: {fehler}", flush=True)
        return _schriften["angemeldet"]


# Diese Zeichen fehlen der Textschrift: (Zeichen der Notenschrift, Ersatz aus der Textschrift)
NOTENZEICHEN = {"♩": ("\ueca5", "♪"), "♬": ("\ueca7", "♫"), "♭": ("♭", "b"), "♮": ("♮", ""), "♯": ("♯", "#")}


def _zeichen_im_text(svg: str) -> str:
    """„F♯“ oder „♩“ mitten im Text ließe Cairo weg, weil die Textschrift sie nicht kennt: Sie kommen aus der
    Notenschrift. In zentrierten und rechtsbündigen Zeilen (Titel, „Trompete in B♭“) rückt CairoSVG jedes Stück
    einzeln zurecht, ein Schriftwechsel gäbe dort Zeichensalat – da steht die Schreibweise mit Buchstaben."""
    muster = re.compile("[" + "".join(NOTENZEICHEN) + "]")

    def zeile(m):
        fest = 'text-anchor="middle"' in m[0] or 'text-anchor="end"' in m[0]

        def ersatz(z):
            note, buchstabe = NOTENZEICHEN[z[0]]
            return buchstabe if fest else f'<tspan font-family="Leipzig">{note}</tspan>'
        return re.sub(r">[^<>]+<", lambda t: muster.sub(ersatz, t[0]), m[0])
    return re.sub(r"<text\b.*?</text>", zeile, svg, flags=re.S) if muster.search(svg) else svg


def _umbrechen(tk, optionen: dict) -> int:
    """Auf Seiten verteilen. Spart etwas kleinerer Druck eine Seite, dann so: Ein Blatt weniger zum Umblättern zählt am
    Notenständer mehr als 4, 8 oder höchstens 12 % Größe (die Zeile ist dann noch 6,4 statt 7,2 mm hoch).
    Rückgabe: Seitenzahl."""
    seiten = tk.getPageCount()
    if seiten < 2:
        return seiten
    for groesser in (1.04, 1.08, 1.12, 1):                 # das Blatt wächst, die Noten bleiben: gedruckt sind sie kleiner
        tk.setOptions({**optionen, "pageWidth": round(optionen["pageWidth"] * groesser),
                       "pageHeight": round(optionen["pageHeight"] * groesser)})
        tk.redoLayout()
        if tk.getPageCount() < seiten:
            break
    return tk.getPageCount()


def _kopfangaben(musicxml: str) -> tuple[str, str, str]:
    """Titel, Stimme und Komponist, wie fuer_verovio sie hinterlässt; leer, was fehlt."""
    import xml.etree.ElementTree as ET
    try:
        wurzel = ET.fromstring(musicxml)
    except ET.ParseError:
        return "", "", ""
    titel, stimme, komponist = (" ".join((wurzel.findtext(pfad) or "").split()) for pfad in
                                ("work/work-title", "work/work-number", KOMPONIST))
    return titel, stimme, komponist


def _kopf_ergaenzen(svg: str, seite: int, seiten: int, angaben: tuple[str, str, str]) -> str:
    """Verovio druckt auf Seite 1 nur Titel und Stimme und danach nur „– 2 –“. Dazu kommen der Komponist (rechts, auf
    Höhe der Stimme) und auf den Folgeseiten Titel und Stimme: So gehören lose Blätter immer zu ihrem Stück."""
    titel, stimme, komponist = angaben
    kopf = re.search(r'(?<=class="pgHead autogenerated">)\s*<text\b.*?</text>', svg, re.S)
    mitte = kopf and re.search(r'\bx="([\d.]+)"', kopf[0])
    if not mitte or (seite == 1 and not komponist):
        return svg
    y = max(map(float, re.findall(r'\by="([\d.]+)"', kopf[0])))

    def zeile(text, x, anker, breite):
        groesse = min(324, int(breite / 0.45 / len(text)))      # 324: so groß setzt Verovio die Stimme
        return f'<text x="{x:g}" y="{y:g}" text-anchor="{anker}" font-size="{groesse}px">{escape(text)}</text>'
    x = float(mitte[1])
    if seite == 1:
        platz = x - 324 * 0.45 * len(stimme) / 2 - 300          # neben der Stimme, die in der Mitte steht
        neu = kopf[0] + zeile(komponist, 2 * x, "end", max(2000, platz))
    else:
        neu = zeile(" · ".join(t for t in (titel, stimme, f"Seite {seite} von {seiten}") if t), x, "middle", 18000)
    return svg[:kopf.start()] + neu + svg[kopf.end():]


def pdf_erzeugen(musicxml: str, transponieren: str = "") -> bytes:
    import cairosvg
    import verovio
    from pypdf import PdfReader, PdfWriter
    schriften_anmelden()
    tk = verovio.toolkit()
    # Der Pfad zu Schriften und Symbolen gilt in Verovio nur für den Thread, der das Modul geladen hat.
    # Der Server rechnet in Hintergrund-Threads, deshalb hier ausdrücklich setzen.
    tk.setResourcePath(os.path.join(os.path.dirname(verovio.__file__), "data"))
    optionen = dict(OPTIONEN)
    if transponieren:
        optionen["transpose"] = transponieren
    tk.setOptions(optionen)
    noten = fuer_verovio(musicxml)
    if not tk.loadData(noten):
        raise ValueError("Die Noten konnten nicht gelesen werden")
    schreiber = PdfWriter()
    seiten = _umbrechen(tk, optionen)
    for i in range(1, seiten + 1):
        svg = _kopf_ergaenzen(tk.renderToSVG(i), i, seiten, _kopfangaben(noten))
        # Verovio gibt die Seite in Bildschirmgröße aus (scale); ohne Angabe wäre das Blatt 250 x 354 mm groß
        pdf = cairosvg.svg2pdf(bytestring=_zeichen_im_text(svg).encode("utf-8"), output_width=A4[0], output_height=A4[1])
        for seite in PdfReader(io.BytesIO(pdf)).pages:
            schreiber.add_page(seite)
    puffer = io.BytesIO()
    schreiber.write(puffer)
    return puffer.getvalue()
