"""Tests für den Notentext nach der Erkennung: offene Bindebögen, Textangaben in Mehrtaktpausen
(Aufbereitung für den Notensatz) und der Titel-Vorschlag aus dem Kopf der Seite."""
from __future__ import annotations

import bisect
import io
import os
import sys
import types
import xml.etree.ElementTree as ET

import pytest

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, ".."))
sys.path.insert(0, os.path.join(HIER, "..", "..", "notenleser"))


def _note(ton="C", typ="quarter", marken=""):
    inhalt = "<rest/>" if ton == "P" else f"<pitch><step>{ton}</step><octave>5</octave></pitch>"
    notation = f"<notations>{marken}</notations>" if marken else ""
    return f"<note>{inhalt}<duration>4</duration><voice>1</voice><type>{typ}</type>{notation}</note>"


AUF, ZU = '<slur type="start" number="1"/>', '<slur type="stop" number="1"/>'


def _stueck(*takte):
    innen = "".join(f'<measure number="{i + 1}">{t}</measure>' for i, t in enumerate(takte))
    return ET.fromstring(f'<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list>'
                         f'<part id="P1">{innen}</part></score-partwise>')


def _boegen(wurzel):
    """Je Takt die Folge der Bogenmarken, z. B. "C( D) E F"."""
    aus = []
    for takt in wurzel.iter("measure"):
        teile = []
        for n in takt.findall("note"):
            name = "P" if n.find("rest") is not None else n.findtext("pitch/step")
            teile.append(name + "".join(")" if b.get("type") == "stop" else "(" for b in n.findall("notations/slur")))
        aus.append(" ".join(teile))
    return aus


def test_offene_boegen_werden_geschlossen_oder_entfernt():
    pytest.importorskip("homr")
    import notenleser as nl
    nl.ZUSTAND["protokoll"] = []
    wurzel = _stueck(
        # Vorbild: Bogen von der zweiten Note über den Taktstrich zur ersten des nächsten Takts
        _note("C") + _note("D", marken=AUF) + _note("E") + _note("F"),
        _note("G", marken=ZU) + _note("A") + _note("A") + _note("A"),
        # gleicher Takt, das Ende fehlt (Zeilenwechsel): wird wie das Vorbild geschlossen
        _note("C") + _note("D", marken=AUF) + _note("E") + _note("F"),
        _note("G") + _note("A") + _note("A") + _note("A"),
        # kein Vorbild: bis zur nächsten Note
        _note("C", "half", marken=AUF) + _note("D", "half"),
        # Anfang vor einer Pause, das nächste Ende erst drei Takte weiter hinter einer Pause: kein Paar –
        # beide Marken fallen weg (sonst zöge der Notensatz einen Bogen über die ganze Zeile)
        _note("E", "half", marken=AUF) + _note("P", "half"),
        _note("C", "whole"),
        _note("C", "whole"),
        _note("P", "half") + _note("G", "half", marken=ZU),
        # Stückende: nichts mehr zum Schließen
        _note("C", "whole", marken=AUF),
    )
    nl.boegen_richten(wurzel)
    assert _boegen(wurzel) == ["C D( E F", "G) A A A", "C D( E F", "G) A A A", "C( D)", "E P", "C", "C", "P G", "C"]
    assert any("Bindebögen" in z for z in nl.ZUSTAND["protokoll"])
    # Ein zweiter Lauf ändert nichts mehr
    vorher = ET.tostring(wurzel)
    nl.boegen_richten(wurzel)
    assert ET.tostring(wurzel) == vorher


def test_haltebogen_ende_steht_vor_anfang():
    pytest.importorskip("homr")
    import notenleser as nl
    wurzel = _stueck(_note("C", "whole", '<tied type="start"/>'),
                     _note("C", "whole", '<tied type="start"/><tied type="stop"/>'),
                     _note("C", "whole", '<tied type="stop"/>'))
    nl.boegen_richten(wurzel)
    mitte = list(wurzel.iter("measure"))[1]
    assert [t.get("type") for t in mitte.iter("tied")] == ["stop", "start"]


PAUSE = '<note><rest measure="yes"/><duration>16</duration><voice>1</voice></note>'
ANGABEN = ('<attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type>'
           '</time><clef><sign>G</sign><line>2</line></clef></attributes>')


def _text(wort, art="words"):
    return f'<direction placement="above"><direction-type><{art}>{wort}</{art}></direction-type></direction>'


def test_texte_in_mehrtaktpausen_bleiben_sichtbar():
    import satz
    mehrtakt = '<attributes><measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>'
    xml = ('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
           f'<measure number="1">{ANGABEN}{mehrtakt}{_text("Lento")}{PAUSE}</measure>'
           f'<measure number="2">{_text("B", "rehearsal")}{PAUSE}</measure><measure number="3">{PAUSE}</measure>'
           f'<measure number="4">{_text("dolce")}{_note("C", "whole")}</measure></part></score-partwise>')
    neu = satz.fuer_verovio(xml)
    takte = list(ET.fromstring(neu).iter("measure"))
    folge = [k.tag for k in takte[0]]
    # beide Texte stehen jetzt im ersten Takt vor der Pausen-Angabe; der Text an der Note bleibt, wo er war
    assert folge == ["attributes", "direction", "direction", "attributes", "note"]
    assert takte[1].find("direction") is None and takte[3].find("direction") is not None
    assert satz.fuer_verovio(neu) == neu                         # nichts mehr zu tun
    verovio = pytest.importorskip("verovio")
    tk = verovio.toolkit()
    tk.setResourcePath(os.path.join(os.path.dirname(verovio.__file__), "data"))

    def bild(text):
        tk.loadData(text)
        return tk.renderToSVG(1)
    assert "Lento" not in bild(xml)                              # der Grund für die Aufbereitung
    svg = bild(neu)
    assert "Lento" in svg and "dolce" in svg and 'class="reh' in svg


def test_reihenfolge_nach_dem_musicxml_schema():
    """homr schreibt die Stimme hinter den Notenwert und den Schlüssel vor die Tonart. MuseScore 3 meldet solche
    Dateien als ungültig. Gleichnamige Elemente behalten ihre Folge, Kommentare (imgpos) gehen nicht verloren."""
    import notenleser as nl
    wurzel = ET.fromstring(
        '<score-partwise><part><measure><attributes><clef/><key/><time/><divisions/></attributes>'
        '<note><chord/><pitch/><duration/><type>16th</type><!--imgpos 5 7--><dot/><voice/><beam number="1"/><beam number="2"/><staff/>'
        '<notations/><tie type="stop"/><tie type="start"/><stem/><accidental/></note></measure></part></score-partwise>',
        parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    nl.elemente_ordnen(wurzel)
    note, angaben = wurzel.find(".//note"), wurzel.find(".//attributes")
    assert [k.tag for k in angaben] == ["divisions", "key", "time", "clef"]
    assert note[0].tag is ET.Comment and "imgpos" in note[0].text
    assert [k.tag for k in note[1:]] == ["chord", "pitch", "duration", "tie", "tie", "voice", "type", "dot", "accidental", "stem",
                                         "staff", "beam", "beam", "notations"]
    assert [k.get("type") for k in note.findall("tie")] == ["stop", "start"]
    assert [k.get("number") for k in note.findall("beam")] == ["1", "2"]


def test_abstand_vor_der_metronomnote():
    import satz
    angabe = ('<direction><direction-type><words>Allegro</words></direction-type><direction-type><metronome>'
              '<beat-unit>quarter</beat-unit><per-minute>126</per-minute></metronome></direction-type></direction>')
    xml = ('<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
           f'<measure number="1">{ANGABEN}{angabe}{_text("dolce")}{_note("C", "whole")}</measure></part></score-partwise>')
    neu = satz.fuer_verovio(xml)
    assert [w.text for w in ET.fromstring(neu).iter("words")] == ["Allegro\u00a0", "dolce"]
    assert satz.fuer_verovio(neu) == neu                         # nichts mehr zu tun


def test_stimme_steht_unter_dem_titel():
    import satz
    xml = ('<score-partwise version="4.0"><work><work-title>Marsch</work-title></work><part-list><score-part id="P1">'
           '<part-name>1. Trompete in B</part-name></score-part></part-list><part id="P1">'
           f'<measure number="1">{ANGABEN}{_note("C", "whole")}</measure></part></score-partwise>')
    neu = satz.fuer_verovio(xml)
    wurzel = ET.fromstring(neu)
    assert [k.tag for k in wurzel.find("work")] == ["work-number", "work-title"]
    assert wurzel.findtext("work/work-number") == "1. Trompete in B"
    assert wurzel.find(".//part-name").get("print-object") == "no" and wurzel.findtext(".//part-name") == "1. Trompete in B"
    assert satz.fuer_verovio(neu) == neu                         # nichts mehr zu tun
    assert satz.fuer_verovio(xml.replace("1. Trompete in B", "")) == xml.replace("1. Trompete in B", "")   # ohne Stimme: unverändert
    verovio = pytest.importorskip("verovio")
    tk = verovio.toolkit()
    tk.setResourcePath(os.path.join(os.path.dirname(verovio.__file__), "data"))
    tk.setOptions({"header": "auto"})
    tk.loadData(neu)
    svg = tk.renderToSVG(1)
    assert "1. Trompete in B" in svg and "Marsch" in svg and 'class="label"' not in svg      # keine Zeilen-Beschriftung


def test_titel_vorschlag_vom_seitenkopf(monkeypatch, tmp_path):
    import erkennung
    seite = ('<score-partwise><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>'
             f'<part id="P1"><measure number="1">{ANGABEN}{_note("C", "whole")}</measure></part></score-partwise>')
    monkeypatch.setattr(erkennung, "seite_lesen", lambda pfad, melden=None: (seite, []))
    monkeypatch.setattr(erkennung, "seiten_masse", lambda pfad: {"breite": 100, "hoehe": 100, "ab": 20.0, "systeme": []})
    kopf = {"titel": "Lummerland", "stimme": "1. Trompete Bb", "instrument": "b"}
    monkeypatch.setitem(sys.modules, "notenleser", types.SimpleNamespace(ZUSTAND={"kopf": kopf}))
    erg = erkennung.stueck_lesen(["a.png", "b.png"])
    assert erg["vorschlag"] == kopf
    wurzel = ET.fromstring(erg["musicxml"])
    assert wurzel.findtext("work/work-title") == "Lummerland" and wurzel.findtext(".//part-name") == "1. Trompete Bb"
    # Was der Nutzer eingetippt hat, geht vor; der Vorschlag wird trotzdem mitgeliefert
    erg = erkennung.stueck_lesen(["a.png"], titel="Mein Titel")
    assert ET.fromstring(erg["musicxml"]).findtext("work/work-title") == "Mein Titel"
    assert erg["vorschlag"]["titel"] == "Lummerland"
    # Ohne lesbaren Kopf: kein Vorschlag, kein Titel
    monkeypatch.setitem(sys.modules, "notenleser", types.SimpleNamespace(ZUSTAND={"kopf": {}}))
    erg = erkennung.stueck_lesen(["a.png"])
    assert erg["vorschlag"] == {} and ET.fromstring(erg["musicxml"]).find("work") is None


# ---------- Texterkennung: Kopf, Textangaben, Studierzeichen (gezeichnete Seite) ----------

AB = 20
ZEILEN = (700, 1100, 1500)                       # oberste Linie der drei Notenzeilen
STRICHE = (80, 540, 1000, 1460, 1920)


def _seite_mit_text():
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)

    def text(wort, x, y, groesse=1.6, dick=2):
        cv2.putText(bild, wort, (x, y), cv2.FONT_HERSHEY_DUPLEX, groesse, 0, dick, cv2.LINE_AA)
    text("Testmarsch", 620, 330, 4.0, 5)             # Titel: der größte Text über den Noten
    text("1. Trompete in B", 90, 470)                # Stimme
    text("Hans Mustermann", 1450, 560, 1.4)          # Komponist: rechts im Kopf, kein Notentext
    text("Allegro", 100, 650)                        # Tempo links über der ersten Zeile
    text("dolce", 1050, 670, 1.5)                    # dicht über der ersten Zeile, rechts
    text("Trio", 560, 1060, 1.7, 3)
    text("D.C. al Fine", 1500, 1070, 1.5)
    text("rit.", 1050, 1640, 1.5)                    # unter der dritten Zeile
    for x, y, zeichen in ((1005, 1020, "A"), (85, 1420, "12")):      # Studierzeichen im Kasten
        cv2.rectangle(bild, (x, y), (x + (62 if len(zeichen) == 1 else 84), y + 62), 0, 3)
        cv2.putText(bild, zeichen, (x + 12, y + 50), cv2.FONT_HERSHEY_DUPLEX, 1.7, 0, 3, cv2.LINE_AA)
    return bild


def test_kopf_texte_und_studierzeichen_vom_bild():
    pytest.importorskip("homr")
    pytest.importorskip("rapidocr")
    import bildpruefung as bp
    import notenleser as nl
    seite = bp.Seite(_seite_mit_text())
    texte = bp.texte_lesen(seite)
    if bp.OCR_FEHLER:
        pytest.skip("Texterkennung nicht verfügbar: " + bp.OCR_FEHLER)
    assert bp.kopf_lesen(seite, texte) == {"titel": "Testmarsch", "stimme": "1. Trompete in B", "instrument": "b"}
    angaben = {a["text"]: a for a in bp.angaben_lesen(seite, texte)}
    assert set(angaben) == {"Allegro", "dolce", "Trio", "D.C. al Fine", "rit."}        # der Komponist ist nicht dabei
    assert angaben["Allegro"]["fett"] and not angaben["dolce"]["fett"] and not angaben["rit."]["oben"]
    assert sorted(z["text"] for z in bp.studierzeichen_suchen(seite)) == ["12", "A"]

    # Vier Takte je Zeile; der erste der dritten Zeile ist eine Mehrtaktpause (Takt 9–10), danach 11–13
    takte = []
    for z, y0 in enumerate(ZEILEN):
        for i in range(4):
            nr = 4 * z + i + 1
            x, y = (STRICHE[i] + STRICHE[i + 1]) // 2, y0 + 2 * AB
            kopf = '<print new-system="yes"/>' if i == 0 and z else ""
            if nr == 9:
                takte.append(f'<measure number="9">{kopf}<attributes><measure-style><multiple-rest>2</multiple-rest>'
                             f'<!-- imgpos: {x}, {y} --></measure-style></attributes>{PAUSE}</measure><measure number="10">{PAUSE}</measure>')
                continue
            takte.append(f'<measure number="{nr + (1 if nr > 9 else 0)}">{kopf}<note><pitch><step>C</step><octave>5</octave></pitch>'
                         f'<duration>16</duration><voice>1</voice><type>whole</type><!-- imgpos: {x}, {y} --></note></measure>')
    wurzel = ET.fromstring('<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
                           + "".join(takte) + "</part></score-partwise>", parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
    wurzel = nl.texte_einsetzen(wurzel)
    assert nl.ZUSTAND["kopf"]["titel"] == "Testmarsch"
    gefunden = {}
    for takt in wurzel.iter("measure"):
        for d in takt.findall("direction"):
            el = d.find("direction-type/words")
            art = "Text"
            if el is None:
                el, art = d.find("direction-type/rehearsal"), "Zeichen"
            gefunden[el.text] = (int(takt.get("number")), art, d.get("placement"))
    assert gefunden == {"Allegro": (1, "Text", "above"), "dolce": (3, "Text", "above"), "Trio": (6, "Text", "above"),
                        "A": (7, "Zeichen", "above"), "D.C. al Fine": (8, "Text", "above"),
                        "12": (9, "Zeichen", "above"), "rit.": (12, "Text", "below")}
    assert any("am Bild gelesen" in z for z in nl.ZUSTAND["protokoll"])
    # Im Notensatz ist auch das Zeichen an der Mehrtaktpause zu sehen
    import satz
    verovio = pytest.importorskip("verovio")
    tk = verovio.toolkit()
    tk.setResourcePath(os.path.join(os.path.dirname(verovio.__file__), "data"))
    tk.loadData(satz.fuer_verovio(ET.tostring(wurzel, encoding="unicode").replace(
        '<measure number="1">', '<measure number="1">' + ANGABEN, 1)))
    svg = tk.renderToSVG(1)
    assert svg.count('class="reh') == 2 and "Trio" in svg


def test_sprungzeichen_und_sprungtexte_vom_bild():
    """Segno, Coda-Köpfe und „D.S. al ⊕“ auf einer gezeichneten Seite: Jedes Zeichen kommt an seinen Takt
    und bekommt seine Bedeutung fürs Abspielen – Ziele am Taktanfang, Absprünge am Taktende."""
    pytest.importorskip("homr")
    pytest.importorskip("rapidocr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen                 # die Zeichen-Vorlagen der Bildprüfungs-Tests
    import bildpruefung as bp
    import notenleser as nl
    assert zeichnen.AB == AB
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    zeichnen._segno_neu(bild, 540, ZEILEN[0] - 3 * AB)               # Ziel: über dem Taktstrich vor Takt 2
    zeichnen._coda(bild, 1460, ZEILEN[0] - 3 * AB)                   # Absprung: über dem Taktstrich nach Takt 3
    cv2.putText(bild, "D.S. al", (1560, ZEILEN[1] - 50), cv2.FONT_HERSHEY_DUPLEX, 1.6, 0, 2, cv2.LINE_AA)
    zeichnen._coda(bild, 1800, ZEILEN[1] - 65)                       # „D.S. al ⊕“ über dem Ende von Takt 8
    zeichnen._segno_alt(bild, 1920, ZEILEN[1])                       # das Segno beim Absprung: kein Ziel
    zeichnen._coda(bild, 110, ZEILEN[2] - 3 * AB, fett=True)         # Anfang der Coda: über dem Zeilenanfang
    cv2.putText(bild, "Coda", (200, ZEILEN[2] - 40), cv2.FONT_HERSHEY_DUPLEX, 1.6, 0, 2, cv2.LINE_AA)
    seite = bp.Seite(bild)
    if not bp.texte_lesen(seite) and bp.OCR_FEHLER:
        pytest.skip("Texterkennung nicht verfügbar: " + bp.OCR_FEHLER)
    takte = []
    for z, y0 in enumerate(ZEILEN):
        for i in range(4):
            x, y = (STRICHE[i] + STRICHE[i + 1]) // 2, y0 + 2 * AB
            kopf = '<print new-system="yes"/>' if i == 0 and z else ""
            takte.append(f'<measure number="{4 * z + i + 1}">{kopf}<note><pitch><step>C</step><octave>5</octave></pitch>'
                         f'<duration>16</duration><voice>1</voice><type>whole</type><!-- imgpos: {x}, {y} --></note></measure>')
    wurzel = ET.fromstring('<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
                           + "".join(takte) + "</part></score-partwise>", parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
    wurzel = nl.texte_einsetzen(wurzel)
    gefunden = {}
    for takt in wurzel.iter("measure"):
        kinder = [k for k in takt if k.tag in ("note", "direction")]
        for k in kinder:
            if k.tag != "direction":
                continue
            typ = k.find("direction-type")[0]
            klang = k.find("sound")
            gefunden.setdefault(int(takt.get("number")), []).append((
                typ.tag if typ.tag != "words" else typ.text, "" if klang is None else next(iter(klang.attrib)),
                "Anfang" if kinder.index(k) < kinder.index(takt.find("note")) else "Ende"))
    gefunden = {nr: sorted(liste) for nr, liste in gefunden.items()}
    assert gefunden == {2: [("segno", "segno", "Anfang")], 3: [("coda", "tocoda", "Ende")],
                        8: [("D.S. al Coda", "dalsegno", "Ende")],
                        9: sorted([("coda", "coda", "Anfang"), ("Coda", "", "Anfang")])}, gefunden
    d = next(d for d in wurzel.iter("direction") if d.find("direction-type/words") is not None and "D.S." in d.find("direction-type/words").text)
    assert d.find("direction-type/words").get("halign") == "right"       # endet am Taktstrich, wie im Druck
    assert any("Segno" in z and "Coda-Kopf" in z for z in nl.ZUSTAND["protokoll"])


def _viertel_takte(zeilen=2, je_zeile=4):
    """Takte mit vier Viertelnoten an bekannter Stelle (imgpos), vier Takte je Zeile."""
    takte, lagen = [], {}
    for z in range(zeilen):
        for i in range(je_zeile):
            nr = z * je_zeile + i + 1
            kopf = '<print new-system="yes"/>' if i == 0 and z else ""
            noten = ""
            for k, versatz in enumerate((60, 170, 280, 390)):
                x, y = STRICHE[i] + versatz, ZEILEN[z] + 2 * AB
                lagen[(nr, k + 1)] = x
                noten += (f'<note><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice>'
                          f'<type>quarter</type><!-- imgpos: {x}, {y} --></note>')
            takte.append(f'<measure number="{nr}">{kopf}{noten}</measure>')
    wurzel = ET.fromstring('<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
                           + "".join(takte) + "</part></score-partwise>", parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    return wurzel, lagen


def test_gabeln_vom_bild_an_die_noten():
    """Gabeln auf einer gezeichneten Seite: Anfang vor die Note, unter der die Gabel beginnt; Ende vor die
    Note, an der sie aufhört, oder ans Taktende, wenn sie hinter der letzten Note aufhört. Bei „<>“ an
    derselben Note steht das Ende der ersten Gabel vor dem Anfang der zweiten."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    wurzel, lage = _viertel_takte()
    unten, oben = ZEILEN[0] + 7 * AB, ZEILEN[1] - 3 * AB
    zeichnen._gabel(bild, lage[(1, 1)] - 10, STRICHE[2] - 15, unten, crescendo=True)          # Takt 1 bis Ende Takt 2
    zeichnen._gabel(bild, lage[(3, 2)] - 10, lage[(3, 4)] - 5, unten, crescendo=False)        # Takt 3, bis zur 4. Note
    zeichnen._gabel(bild, lage[(6, 1)] - 10, lage[(6, 3)] - 8, oben, crescendo=True)          # „<>“ über Takt 6
    zeichnen._gabel(bild, lage[(6, 3)] + 8, STRICHE[2] - 15, oben, crescendo=False)
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild), kopf={})
    wurzel = nl.gabeln_einsetzen(wurzel)
    folge = {}
    for takt in wurzel.iter("measure"):
        teile = []
        for el in takt:
            if el.tag == "note":
                teile.append("N")
            elif el.tag == "direction":
                keil = el.find("direction-type/wedge")
                teile.append({"crescendo": "<", "diminuendo": ">", "stop": "|"}[keil.get("type")] + el.get("placement")[0])
        folge[int(takt.get("number"))] = " ".join(teile)
    assert folge[1] == "<b N N N N"
    assert folge[2] == "N N N N |b"
    assert folge[3] == "N >b N N |b N"
    assert folge[6] == "<a N N |a >a N N |a"
    assert all(folge[nr] == "N N N N" for nr in (4, 5, 7, 8)), folge
    assert any("Gabeln am Bild gelesen: 2× Crescendo, 2× Decrescendo" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]


def test_gabel_bis_zum_taktstrich_dicht_hinter_der_letzten_note():
    """Steht die letzte Note (Sechzehntel) dicht am Taktstrich, ist der Abstand zu ihr klein, obwohl die Gabel bis zum
    Taktstrich geht: Ende am Taktende. Hört sie mitten im Takt kurz hinter einer Note auf, gilt sie bis zu dieser."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    wurzel, lage = _viertel_takte()
    dicht = STRICHE[1] - 28                              # letzte Note von Takt 1: gut einen Linienabstand vor dem Strich
    note = wurzel.findall(".//measure")[0].findall("note")[3]
    next(k for k in note if k.tag is ET.Comment).text = f" imgpos: {dicht}, {ZEILEN[0] + 2 * AB} "
    unten = ZEILEN[0] + 7 * AB
    zeichnen._gabel(bild, lage[(1, 1)] - 10, dicht + 14, unten, crescendo=True)
    zeichnen._gabel(bild, lage[(3, 1)] - 10, lage[(3, 3)] + 14, unten, crescendo=False)
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild), kopf={})
    wurzel = nl.gabeln_einsetzen(wurzel)
    folge = [" ".join("N" if el.tag == "note" else {"crescendo": "<", "diminuendo": ">", "stop": "|"}[el.find("direction-type/wedge").get("type")]
                      for el in takt if el.tag in ("note", "direction")) for takt in wurzel.iter("measure")]
    assert folge[0] == "< N N N N |" and folge[2] == "> N N | N N", folge


def test_gabel_ueber_den_zeilenwechsel_an_die_noten():
    """Ein Crescendo ab Takt 4, das in der nächsten Zeile bis zur 3. Note von Takt 5 weiterläuft, ist eine Gabel. Hat die
    Erkennung in der zweiten Zeile keine Noten, endet sie am Ende der ersten."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    _, lage = _viertel_takte()
    zeichnen._gabel(bild, lage[(4, 1)] - 10, 1905, ZEILEN[0] + 7 * AB, 0.6 * AB, crescendo=True)
    zeichnen._gabel_offen(bild, lage[(5, 1)] - 10, lage[(5, 3)] - 8, ZEILEN[1] + 7 * AB, 0.4 * AB, 1.1 * AB)
    seite = bp.Seite(bild)

    def setzen(wurzel):
        nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
        folge = {}
        for takt in nl.gabeln_einsetzen(wurzel).iter("measure"):
            folge[int(takt.get("number"))] = " ".join(
                "N" if el.tag == "note" else {"crescendo": "<", "diminuendo": ">", "stop": "|"}[el.find("direction-type/wedge").get("type")]
                for el in takt if el.tag in ("note", "direction"))
        return {nr: f for nr, f in folge.items() if f != "N N N N"}
    assert setzen(_viertel_takte()[0]) == {4: "< N N N N", 5: "N N | N N"}
    assert any("1× Crescendo" in z for z in nl.ZUSTAND["protokoll"])
    wurzel = _viertel_takte()[0]
    teil = wurzel.find("part")
    for takt in teil.findall("measure")[4:]:
        teil.remove(takt)
    assert setzen(wurzel) == {4: "< N N N N |"}


def test_notenlage_nach_den_koepfen_im_bild():
    """homrs Lage einer Note (aus der Aufmerksamkeit des Decoders) kann mehrere Linienabstände danebenliegen.
    Nachgeschärft wird sie an den Köpfen der Notenkopf-Maske auf der Tonhöhe der Note – in der Reihenfolge
    der Noten, sodass gleich hohe Nachbarn ihre Köpfe behalten."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    import bildpruefung as bp
    import notenleser as nl
    from homr.transformer.vocabulary import EncodedSymbol
    bild = np.full((1200, 1000), 255, np.uint8)
    y0 = 700
    for k in range(5):
        cv2.line(bild, (50, y0 + k * AB), (950, y0 + k * AB), 0, 2)
    ton_y = {"E4": y0 + 4 * AB, "G4": y0 + 3 * AB, "B4": y0 + 2 * AB, "D5": y0 + AB}
    wahr = [("E4", 200), ("G4", 300), ("G4", 400), ("B4", 500), ("D5", 600), ("G4", 700)]
    homr_x = [205, 290, 520, 495, 610, 760]               # dritte Note 6, letzte 3 Linienabstände daneben
    maske = np.zeros_like(bild)
    for ton, x in wahr:
        cv2.ellipse(bild, (x, ton_y[ton]), (12, 9), -20, 0, 360, 0, -1)
        cv2.ellipse(maske, (x, ton_y[ton]), (12, 9), -20, 0, 360, 1, -1)
    stimme = [EncodedSymbol("clef_G2")]
    for (ton, _), x in zip(wahr, homr_x):
        s = EncodedSymbol("note_4", ton, "_")
        s.image_coordinates = (float(x), float(ton_y[ton] + 3))
        stimme.append(s)
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild), kopf_maske=maske, zu_eingabe=lambda p: p)
    [ergebnis] = nl.notenlage_schaerfen([stimme], None)
    neu = [round(s.image_coordinates[0]) for s in ergebnis[1:]]
    assert all(abs(n - x) <= 3 for n, (_, x) in zip(neu, wahr)), neu
    assert any("2 Noten um mehr als einen Linienabstand" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]


def _laut(zeichen, x, y):
    """Lautstärke, wie homr sie schreibt (mit Lage im Bild)."""
    d = ET.fromstring(f'<direction placement="below"><direction-type><dynamics><{zeichen}/></dynamics></direction-type></direction>')
    d.append(ET.Comment(f" imgpos: {x}, {y} "))
    return d


def _laut_folge(wurzel):
    """Je Takt: N für eine Note, sonst die Lautstärke, wie sie gedruckt wird."""
    folge = {}
    for takt in wurzel.iter("measure"):
        teile = ["N" if el.tag == "note" else "".join(z.text if z.tag == "other-dynamics" else z.tag for z in el.find("direction-type/dynamics"))
                 for el in takt if el.tag == "note" or el.tag == "direction"]
        folge[int(takt.get("number"))] = "|".join(teile)
    return folge


def test_mehrtaktpause_unsichere_zahl_wird_markiert(monkeypatch):
    """Es gilt die Zahl im Bild. Ist sie nicht lesbar oder unsicher und homr liest eine andere, ist der Takt markiert."""
    pytest.importorskip("homr")
    import bildpruefung as bp
    import notenleser as nl
    from homr.transformer.configs import Config
    from homr.transformer.vocabulary import EncodedSymbol
    monkeypatch.setattr(nl, "_bildpos", lambda s: (100.0, 200.0))

    def lesen(rhythmus, ergebnis):
        monkeypatch.setattr(bp, "mehrtaktpause_bei", lambda seite, x, y, von, bis: ergebnis)
        nl.ZUSTAND.update(seite=types.SimpleNamespace(systeme=[], ab=AB), mehrtakt_cache={}, protokoll=[])
        zeichen = [EncodedSymbol("barline"), EncodedSymbol(rhythmus, "_", "_", "_", "_", "upper"), EncodedSymbol("barline")]
        s = nl.mehrtaktpausen_bild(zeichen, Config())[1]
        return s.rhythm, getattr(s, "unsicher", None)
    assert lesen("rest_10m", (4, 0, 90, 0.99)) == ("rest_4m", None)
    assert lesen("rest_4m", (4, 0, 90, 0.3)) == ("rest_4m", None)                      # beide gleich: sicher genug
    assert lesen("rest_10m", (4, 0, 90, 0.5)) == ("rest_4m", "Mehrtaktpause: 4 oder 10 Takte?")
    assert lesen("rest_10m", (None, 0, 90, 0.0)) == ("rest_10m", "Mehrtaktpause, Anzahl im Bild nicht lesbar")
    assert lesen("rest_1", (None, 0, 90, 0.0)) == ("rest_1", "Mehrtaktpause, Anzahl im Bild nicht lesbar")
    assert lesen("rest_1", None) == ("rest_1", None)                                   # gewöhnliche Pause


def _zeichen(*namen, taktart=None):
    """Zeichenliste für eine Zeile: „note_4“, „barline“ …; „T3/4“ ist eine am Bild gelesene Taktangabe, „T/4“ eine, von
    der nur der Nenner bekannt ist. Mit „@x“ dahinter steht die Lage im Bild fest."""
    from homr.transformer.vocabulary import EncodedSymbol
    aus = []
    for name in namen:
        name, _, x = name.partition("@")
        art = {"TC": (4, 4, "common"), "T¢": (2, 2, "cut")}.get(name)
        if name[0] == "T" and not art and name[1] != "/":
            art = tuple(int(z) for z in name[1:].split("/")) + ("",)
        if name[0] == "T":
            s = EncodedSymbol(f"timeSignature/{art[1] if art else name[2:]}")
            s.taktart = art
        elif name.startswith(("note", "rest")):
            s = EncodedSymbol(name, "C5" if name[0] == "n" else "_", "_", "_", "_", "upper")
        else:
            s = EncodedSymbol(name)
        s.image_coordinates = (float(x), float(ZEILEN[0] + 2 * AB)) if x else None
        s.tokens = (0,) * 6
        aus.append(s)
    return aus


def _namen(zeichen):
    art = lambda s: {"common": "TC", "cut": "T¢"}.get(s.taktart[2], f"T{s.taktart[0]}/{s.taktart[1]}") if getattr(s, "taktart", None) else s.rhythm.replace("timeSignature", "T")
    return " ".join(art(s) for s in zeichen)


def test_taktart_mit_gleichem_nenner_bleibt():
    """„3/4 nach 4/4“ ist für homr dieselbe Taktangabe (es kennt nur den Nenner). Weg fällt nur, was sich nicht ändert."""
    pytest.importorskip("homr")
    import notenleser as nl
    v, v3, v2, strich = ["note_4"] * 4, ["note_4"] * 3, ["note_4"] * 2, ["barline"]
    lesen = lambda *namen: _namen([s for a in nl._ohne_wiederholte_angaben([[s] for s in _zeichen(*namen)]) for s in a if s.rhythm[0] == "t"])
    assert lesen("T4/4", *v, *strich, "T3/4", *v3, *strich, "T3/4", *v3, *strich, "T4/4", *v) == "T4/4 T3/4 T4/4"
    # nur Pausen dahinter: Die Angabe im Bild genügt
    assert lesen("T4/4", *v, *strich, "T3/4", "rest_8m", *strich, "T4/4", "rest_10m") == "T4/4 T3/4 T4/4"
    # im Bild nicht lesbar: Es zählt die Länge der Takte
    assert lesen("T/4", *v, *strich, *v, *strich, "T/4", *v3, *strich, *v3, *strich, "T/4", *v3) == "T/4 T/4"
    assert lesen("TC", *v, *strich, "T¢", *v, *strich, "T¢", *v, *strich, "TC", *v) == "TC T¢ TC"
    # Vorankündigung am Zeilenende, gleich darauf am Anfang der nächsten Zeile noch einmal
    assert lesen("T4/4", *v, *strich, "T2/4", "T2/4", *v2, *strich, *v2) == "T4/4 T2/4"


def test_soll_laenge_nach_der_taktangabe_im_bild():
    """Die Taktlänge kommt aus der Angabe im Bild; widersprechen ihr mindestens drei gleich lange Takte, gilt sie nicht."""
    pytest.importorskip("homr")
    from collections import Counter
    from fractions import Fraction as F
    import notenleser as nl

    def soll(*namen, geerbt=None):
        nl.ZUSTAND.update(protokoll=[], taktdauern=Counter(), soll_zuletzt=geerbt, zeilen_soll={}, zeile=1, taktart_cache=[], seite=None, debug=False)
        zeile = _zeichen(*namen)
        return dict(nl.soll_festlegen(zeile)), zeile
    v, s = ["note_4"], ["barline"]
    # Der einzige Takt nach der Angabe ist falsch gelesen (eine Viertel fehlt): Das Bild entscheidet
    assert soll("T4/4", *v * 3, *s)[0] == {1: F(1)}
    assert soll("T3/4", "rest_8m", *s, "T4/4", "rest_10m", *s, geerbt=F(1)) [0] == {1: F(3, 4), 2: F(1)}
    # 2/4 nur für einen Takt, die Rückkehr zu 4/4 hat homr übersehen: Die Takte danach gelten
    assert soll("T2/4", *v * 2, *s, *v * 4, *s, *v * 4, *s, *v * 4, *s)[0] == {1: F(1)}
    # Im Bild 3/4 gelesen, aber alle vier Takte sind 4/4: die Angabe gilt nicht, der erste Takt wird markiert
    laengen, zeile = soll("T3/4", *(v * 4 + s) * 4)
    assert laengen == {1: F(1)} and zeile[0].taktart is None and "Taktart 3/4?" in zeile[1].unsicher
    assert any("Taktart im Bild 3/4" in z for z in nl.ZUSTAND["protokoll"])


def _mit_taktart(*takte):
    """Stück aus (Taktart oder None, Viertel im Takt, Zeichen oder None = nicht am Bild gelesen)."""
    aus = []
    for angabe, viertel, zeichen in takte:
        zeit = ""
        if angabe:
            symbol = f' symbol="{zeichen}"' if zeichen else ""
            vermerk = "" if zeichen is None else "<!-- am Bild gelesen -->"
            zeit = f"<time{symbol}><beats>{angabe[0]}</beats><beat-type>{angabe[1]}</beat-type>{vermerk}</time>"
        erster = "<attributes><divisions>4</divisions></attributes>" if not aus else ""
        aus.append(erster + (f"<attributes>{zeit}</attributes>" if zeit else "") + _note() * viertel)
    innen = "".join(f'<measure number="{i + 1}">{x}</measure>' for i, x in enumerate(aus))
    return ET.fromstring(f"<part>{innen}</part>", parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))


def test_taktarten_am_bild_bleiben_wie_gedruckt():
    pytest.importorskip("homr")
    import notenleser as nl

    def ordnen(*takte):
        nl.ZUSTAND["protokoll"] = []
        teil = _mit_taktart(*takte)
        nl.taktarten_ordnen(teil)
        assert not any(k.tag is ET.Comment for k in teil.iter()), "Vermerk nicht entfernt"
        assert all(len(t.findall("attributes/time")) <= 1 for t in teil)
        zeiten = [t.find("attributes/time") for t in teil]
        return ["" if z is None else z.findtext("beats") + "/" + z.findtext("beat-type") + {"common": "C", "cut": "¢"}.get(z.get("symbol"), "") for z in zeiten]
    # C und ¢ bleiben; dieselbe Angabe noch einmal (nächste Zeile) entfällt; 2/2 wird nicht zu 4/4
    assert ordnen(((4, 4), 4, "common"), ((4, 4), 4, "common"), ((2, 2), 4, "cut"), (None, 4, None)) == ["4/4C", "", "2/2¢", ""]
    # 2/4 für einen Takt, danach wieder C, das homr übersehen hat
    assert ordnen(((4, 4), 4, "common"), ((2, 4), 2, ""), (None, 4, None), (None, 4, None)) == ["4/4C", "2/4", "4/4C", ""]
    # nicht am Bild gelesen: wie bisher
    assert ordnen(((4, 4), 4, None), ((2, 2), 4, None), ((3, 4), 3, None)) == ["4/4", "", "3/4"]
    # die Taktart im zweiten <attributes> des ersten Takts wird geändert, nicht verdoppelt
    assert ordnen(((1, 2), 2, None), (None, 2, None)) == ["2/4", ""]


def _zeile_im_bild(strich2=False, inhalt=lambda bild, y0: None):
    """Eine Notenzeile mit Taktstrichen bei STRICHE; strich2: der dritte ist ein Doppelstrich."""
    cv2, np = pytest.importorskip("cv2"), pytest.importorskip("numpy")
    import bildpruefung as bp
    bild, y0 = np.full((1500, 2000), 255, np.uint8), ZEILEN[0]
    for k in range(5):
        cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
    for x in STRICHE + ((STRICHE[2] - 10,) if strich2 else ()):
        cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    inhalt(bild, y0)
    return bp.Seite(bild), np.zeros_like(bild)


def test_taktstriche_und_uebersehene_taktangaben_am_bild(monkeypatch):
    """Auf dem Foto liest homr statt des Doppelstrichs einen einfachen, übersieht ein „C“ mitten in der Zeile und gibt
    die zweite von zwei Mehrtaktpausen an der Stelle der ersten an."""
    pytest.importorskip("homr")
    pytest.importorskip("rapidocr")
    from homr.transformer.configs import Config
    import notenleser as nl
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    monkeypatch.setattr(nl, "_bildpos", lambda s: s.image_coordinates)
    a, b, c, d = STRICHE[1:5]

    def malen(bild, y0):
        zeichnen._mehrtaktpause(bild, STRICHE[0] + 140, a - 120, y0, 8)
        zeichnen._mehrtaktpause(bild, a + 120, b - 120, y0, 12)
        zeichnen._taktangabe(bild, b + 45, y0, "C")
        zeichnen._note(bild, b + 130, y0 + 2 * AB)
        zeichnen._note(bild, c + 60, y0 + 2 * AB)
    seite, kopf = _zeile_im_bild(True, malen)
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf_maske=kopf, zu_eingabe=lambda p: p, mehrtakt_cache={}, taktart_cache=[])
    links = lambda x: x - 25                             # homr legt den Taktstrich etwas zu weit links ab
    zeile = _zeichen("clef_G2", f"rest_8m@{STRICHE[0] + 200}", f"barline@{links(a)}", f"rest_10m@{STRICHE[0] + 260}",
                     f"barline@{links(b)}", f"note_1@{b + 130}", f"barline@{links(c)}", f"note_1@{c + 60}", f"barline@{links(d)}")
    cfg = Config()
    zeile = nl.striche_bild(zeile, cfg)
    assert _namen(zeile) == "clef_G2 rest_8m barline rest_10m doublebarline note_1 barline note_1 barline"
    zeile = nl.taktarten_bild(nl.mehrtaktpausen_bild(zeile, cfg), cfg)
    assert _namen(zeile) == "clef_G2 rest_8m barline rest_12m doublebarline TC note_1 barline note_1 barline"
    assert _namen(nl.taktarten_bild(zeile, cfg)) == _namen(zeile)                # noch einmal: nichts doppelt
    assert not any("übersprungen" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]


def test_vorankuendigung_am_zeilenende_ist_keine_note(monkeypatch):
    """Hinter dem letzten Taktstrich steht nur die Tonart der nächsten Zeile: Die Note, die homr dort liest, fällt weg.
    Steht dort wirklich ein Notenkopf (Zeile ohne Taktstrich am Ende), bleibt alles."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    import notenleser as nl
    monkeypatch.setattr(nl, "_bildpos", lambda s: s.image_coordinates)
    ende = STRICHE[-2]

    def malen(bild, y0):
        cv2.rectangle(bild, (ende + 140, 0), (1999, 1499), 255, -1)               # kurz dahinter ist die Zeile zu Ende
        for k in range(2):
            cv2.line(bild, (ende + 30 + 22 * k, y0 + 10), (ende + 30 + 22 * k, y0 + 50), 0, 2)
            cv2.circle(bild, (ende + 36 + 22 * k, y0 + 44), 6, 0, 2)
    seite, kopf = _zeile_im_bild(False, malen)
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf_maske=kopf, zu_eingabe=lambda p: p)
    namen = ["clef_G2", f"note_1@{ende - 150}", f"barline@{ende - 25}", f"keySignature_-2@{ende + 40}", f"note_4.@{ende + 90}", f"barline@{ende - 300}"]
    assert _namen(nl.vorankuendigung_am_zeilenende(_zeichen(*namen))) == "clef_G2 note_1 barline"
    assert any("Hinter dem letzten Taktstrich" in z for z in nl.ZUSTAND["protokoll"])
    cv2.ellipse(kopf, (ende + 90, ZEILEN[0] + 2 * AB), (12, 9), 0, 0, 360, 1, -1)
    assert len(nl.vorankuendigung_am_zeilenende(_zeichen(*namen))) == len(namen)


def test_tonart_ohne_vorzeichen_am_zeilenanfang(monkeypatch):
    """Der Druck wiederholt die Tonart in jeder Zeile, hier steht hinter dem Schlüssel nichts: C-Dur. Stehen die
    Vorzeichen nur in der ersten Zeile oder steht etwas hinter dem Schlüssel, ändert sich nichts."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    from homr.transformer.configs import Config
    import notenleser as nl
    monkeypatch.setattr(nl, "_bildpos", lambda s: s.image_coordinates)

    def lesen(tonart=-2, je_zeile=True, vorzeichen=False, name="note_1"):
        def malen(bild, y0):
            cv2.ellipse(bild, (120, y0 + 2 * AB), (18, 55), 0, 0, 360, 0, 6)       # Schlüssel
            cv2.line(bild, (104, y0 + 3 * AB), (136, y0 + 12), 0, 6)
            if vorzeichen:
                cv2.line(bild, (170, y0 + 8), (170, y0 + 50), 0, 2)
                cv2.circle(bild, (176, y0 + 44), 6, 0, 2)
        seite, _ = _zeile_im_bild(False, malen)
        nl.ZUSTAND.update(protokoll=[], seite=seite, tonart=tonart, tonart_je_zeile=je_zeile, zeile=4)
        return _namen(nl.tonart_ohne_vorzeichen(_zeichen("clef_G2@120", f"{name}@300", "barline@500"), Config()))
    assert lesen() == "clef_G2 keySignature_0 note_1 barline" and nl.ZUSTAND["tonart"] == 0
    assert lesen(je_zeile=False) == lesen(tonart=0) == lesen(vorzeichen=True) == "clef_G2 note_1 barline"
    assert lesen(name="keySignature_-3") == "clef_G2 keySignature_-3 barline" and nl.ZUSTAND["tonart"] == -3 and nl.ZUSTAND["tonart_je_zeile"]


def test_erfundene_tonart_statt_der_taktangabe(monkeypatch):
    """homr hält eine handschriftlich gesetzte „4/4“ für zwei b und meldet keine Taktart. Im Bild folgt die Taktangabe
    gleich auf den Schlüssel: Sie wird eingesetzt, die Tonart verworfen. Stehen Vorzeichen da, bleibt die Tonart."""
    pytest.importorskip("homr")
    pytest.importorskip("rapidocr")
    from homr.transformer.configs import Config
    import notenleser as nl
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    monkeypatch.setattr(nl, "_bildpos", lambda s: s.image_coordinates)

    def lesen(*namen, vorzeichen=0, zeile=0, je_zeile=False):
        seite, _ = _zeile_im_bild(False, lambda bild, y0: zeichnen._zeilenanfang(bild, y0, vorzeichen, (3, 4)))
        nl.ZUSTAND.update(protokoll=[], seite=seite, tonart=0, tonart_je_zeile=je_zeile, zeile=zeile, taktart_cache=[])
        zeichen = _zeichen(*namen, "note_4@320", "note_4@400", "barline@500")
        zeichen[-3].pitch, zeichen[-3].lift = "E5", "b"                             # passend zur Tonart gelesen
        zeichen[-2].pitch, zeichen[-2].lift = "F5", "#"                             # ein Kreuz, das wirklich dasteht
        zeichen = nl.taktarten_bild(zeichen, Config())
        assert not any("übersprungen" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]
        return _namen(zeichen).replace("note_4 note_4 barline", " ".join(s.pitch + s.lift for s in zeichen if s.rhythm == "note_4"))
    kopf = ("clef_G2@120", "keySignature_-2@180")
    assert lesen(*kopf) == lesen(*kopf, zeile=3, je_zeile=True) == "clef_G2 keySignature_0 T3/4 E5_ F5#"
    assert lesen(*kopf, zeile=3) == "clef_G2 T3/4 E5_ F5#"                         # die Tonart steht nur in Zeile 1
    assert lesen(*kopf, "T/4@600") == "clef_G2 keySignature_0 T3/4 E5_ F5#"        # Lage der Taktangabe ganz falsch
    assert lesen(*kopf, vorzeichen=2) == "clef_G2 keySignature_-2 T3/4 E5b F5#"


def test_schlussstrich_duenn_und_dick():
    """homr schreibt jeden Schlussstrich als zwei dicke Striche. Richtig ist dünn-dick – auch damit der kürzere letzte Takt
    vor „Fine“ (Auftakt im nächsten Teil) nicht als unsicher gilt."""
    pytest.importorskip("homr")
    import notenleser  # noqa: F401  (setzt die Strichart beim Laden ein)
    from homr.transformer.vocabulary import EncodedSymbol
    from homr.music_xml_generator import XmlGeneratorArguments, generate_xml
    n = lambda: EncodedSymbol("note_4", "C5", "_", "_", "_", "upper")
    zeichen = ([EncodedSymbol("clef_G2"), EncodedSymbol("keySignature_0"), EncodedSymbol("timeSignature/4")]
               + [n() for _ in range(4)] + [EncodedSymbol("barline")] + [n() for _ in range(3)] + [EncodedSymbol("bolddoublebarline")]
               + [n()] + [EncodedSymbol("doublebarline")] + [n() for _ in range(4)] + [EncodedSymbol("bolddoublebarline")])
    wurzel = generate_xml(XmlGeneratorArguments(), [zeichen], "")
    assert [t.findtext("barline/bar-style") for t in wurzel.iter("measure")][:4] == [None, "light-heavy", "light-light", "light-heavy"]


def test_lautstaerken_vom_bild_an_die_noten():
    """homrs Lautstärken und die im Bild gefundenen werden abgeglichen: doppelt Gelesenes, „p–f“, Überlesenes, das Wort
    daneben – und zwei Angaben vor derselben Note stehen nebeneinander statt übereinander."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    unten = [y0 + 7 * AB for y0 in ZEILEN[:2]]

    def aufbauen():
        wurzel, lage = _viertel_takte()
        takte = {int(t.get("number")): t for t in wurzel.iter("measure")}

        def vor(nr, note, zeichen, versatz=0):
            takt = takte[nr]
            takt.insert(list(takt).index(takt.findall("note")[note - 1]), _laut(zeichen, lage[(nr, note)] + versatz, unten[(nr - 1) // 4]))
        vor(1, 1, "mf")                                        # „mf“ zweimal gelesen
        vor(1, 1, "f", 15)
        vor(2, 1, "f", 40)                                     # von „p–f“ nur das „f“
        vor(5, 1, "p", 60)                                     # „sempre p“
        vor(7, 1, "ff", -70)                                   # „ff“ am Ende der Gabel in Takt 6, homr setzt es vor Takt 7
        vor(7, 1, "p")
        vor(8, 1, "fz")                                        # das Bild sagt „sfz“
        return wurzel, lage

    wurzel, lage = aufbauen()
    seite = bp.Seite(bild)

    def fund(nr, note, zeichen, sicher, davor="", breite=30):
        x, z = lage[(nr, note)] - 10, (nr - 1) // 4
        return dict(system=seite.system_bei(x, ZEILEN[z]), x=float(x), x1=float(x + breite), y=float(unten[z]), zeichen=zeichen,
                    davor=davor, danach="", sicher=sicher)
    seite._dynamik = [fund(1, 1, ["mf"], 0.99), fund(2, 1, ["p", "f"], 0.9, breite=70), fund(3, 2, ["p"], 0.9), fund(4, 1, ["f"], 0.8),
                      fund(5, 1, ["p"], 0.95, davor="sempre", breite=90), fund(8, 1, ["sfz"], 0.8, breite=40)]
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
    folge = _laut_folge(nl.dynamik_ordnen(nl.dynamik_nach_bild(wurzel)))
    assert folge == {1: "mf|N|N|N|N", 2: "p–f|N|N|N|N", 3: "N|p|N|N|N",           # überlesenes „p“ kommt dazu
                     4: "N|N|N|N",                                                # zu unsicher
                     5: "sempre\u00a0p|N|N|N|N", 6: "N|N|N|N", 7: "ff\u2002p|N|N|N|N", 8: "sfz|N|N|N|N"}, folge
    assert any("Lautstärken am Bild geprüft" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]
    # Ohne Texterkennung bleibt, was homr gelesen hat – nur das Doppelte fällt weg
    wurzel, _ = aufbauen()
    seite._dynamik = []
    folge = _laut_folge(nl.dynamik_ordnen(nl.dynamik_nach_bild(wurzel)))
    assert (folge[1], folge[2], folge[3], folge[7]) == ("mf|N|N|N|N", "f|N|N|N|N", "N|N|N|N", "ff\u2002p|N|N|N|N"), folge


def test_lautstaerken_am_zeilenwechsel():
    """„ff“ am Ende einer Zeile, „p“ am Anfang der nächsten: homr setzt beide vor die erste Note der neuen Zeile. Es zählt
    die Zeile, nicht, was weiter links steht – sonst würde aus „bis ff, dann p“ ein „bis p, dann ff“."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    unten = [y0 + 7 * AB for y0 in ZEILEN[:2]]
    seite = bp.Seite(bild)
    ende = 1900.0                                              # rechts neben der letzten Note der ersten Zeile

    def lesen(zeichen, funde):
        wurzel, lage = _viertel_takte()
        takt = next(t for t in wurzel.iter("measure") if t.get("number") == "5")
        platz = list(takt).index(takt.find("note"))
        for i, z in enumerate(zeichen):
            takt.insert(platz + i, _laut(z, ende if z == "ff" else lage[(5, 1)], unten[0 if z == "ff" else 1]))
        x5 = float(lage[(5, 1)] - 10)
        seite._dynamik = [dict(system=seite.system_bei(x, ZEILEN[z]), x=x, x1=x + 30, y=float(unten[z]), zeichen=[n], davor="", danach="", sicher=0.95)
                          for n, x, z in (("ff", ende - 10, 0), ("p", x5, 1)) if n in funde]
        nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
        folge = _laut_folge(nl.dynamik_ordnen(nl.dynamik_nach_bild(wurzel)))
        return folge[4], folge[5]
    beide = ("N|N|N|N", "ff\u2002p|N|N|N|N")
    assert lesen(["ff", "p"], ["ff", "p"]) == beide             # beide gelesen, beide im Bild
    assert lesen(["ff", "p"], []) == beide                      # ohne Texterkennung
    assert lesen(["ff", "p"], ["p"]) == beide and lesen(["ff", "p"], ["ff"]) == beide
    assert lesen(["ff"], ["ff", "p"]) == beide                  # das „p“ überlesen
    assert lesen(["p"], ["ff", "p"]) == ("N|N|N|N|ff", "p|N|N|N|N")   # das „ff“ überlesen: ans Ende seiner Zeile


def test_lautstaerken_nebeneinander_statt_uebereinander():
    """„ff“ am Ende einer Gabel und „p“ an der nächsten Note: Das „ff“ steht rechtsbündig am Taktende, wie alles hinter der
    letzten Note eines Takts. Sonst werden beide ein Zeichen; dasselbe Zeichen zweimal bleibt einmal."""
    pytest.importorskip("homr")
    import notenleser as nl
    laut = '<direction><direction-type><dynamics><{}/></dynamics></direction-type>{}</direction>'
    keil = '<direction><direction-type><wedge type="{}" number="1"/></direction-type></direction>'
    n = "<note><rest/><duration>1</duration></note>"
    f, mf, ff, pp = (laut.format(z, "") for z in ("f", "mf", "ff", "pp"))
    p1 = laut.format("p", "<staff>1</staff>")                                    # homr schreibt das System dazu
    strich = '<barline location="right"><bar-style>light-heavy</bar-style></barline>'

    def ordnen(*takte):
        wurzel = ET.fromstring("<score-partwise><part id='P1'>" + "".join(f"<measure>{t}</measure>" for t in takte) + "</part></score-partwise>")
        aus = []
        for takt in nl.dynamik_ordnen(wurzel).iter("measure"):
            teile = []
            for el in takt:
                zeichen, gabel = el.find("direction-type/dynamics"), el.find("direction-type/wedge")
                if zeichen is not None:
                    teile.append("".join(z.text if z.tag == "other-dynamics" else z.tag for z in zeichen) + ("»" if zeichen.get("halign") == "right" else ""))
                else:
                    teile.append({"crescendo": "<", "diminuendo": ">", "stop": "|"}[gabel.get("type")] if gabel is not None else el.tag[0].upper())
            aus.append(" ".join(teile))
        return aus
    auf, ab_, ende = keil.format("crescendo"), keil.format("diminuendo"), keil.format("stop")
    assert ordnen(auf + n + n + ende, ff + p1 + ab_ + n + n + ende) == ["< N N | ff»", "p > N N |"]
    assert ordnen(auf + n + n + strich, ende + ff + p1 + n) == ["< N N | ff» B", "p N"]       # Gabel bis zur nächsten Note
    assert ordnen(auf + n + n + ende + ff, p1 + n) == ["< N N | ff»", "p N"]
    assert ordnen(n + n, f + auf + p1 + n + ende) == ["N N", "< f\u2002p N |"]                 # keine Gabel davor: zusammen
    assert ordnen(auf + n + ende + mf + p1 + n) == ["< N | mf\u2002p N"]                      # mitten im Takt: zusammen
    assert ordnen(n + ff, ff + n + mf + n + pp) == ["N", "ff N mf N pp»"]                      # doppelt nur einmal
    assert ordnen(auf + n + ende, ff + n) == ["< N |", "ff N"]                                 # der gewöhnliche Fall bleibt
    assert ordnen(auf + n + ende + ff + strich, n) == ["< N | ff» B", "N"]                     # einzeln am Taktende
    assert ordnen(n + f, mf + n) == ["N f»", "mf N"]                                           # auch ohne Gabel
    assert ordnen(auf + n + ff, ende + p1 + n) == ["< N ff» |", "p N"]                         # die Gabel endet vor dem „ff“
    assert ordnen(n + f + mf, n) == ["N f\u2002mf»", "N"]                                      # beide hinter der letzten Note
    assert ordnen(auf + n + ende + ff) == ["< N | ff»"]                                        # am Schluss des Stücks


def test_gabel_faengt_an_der_note_mit_der_lautstaerke_an():
    """„mf <“ an derselben Note: Im Druck beginnt die Gabel erst hinter dem „mf“, gemeint ist sie ab dieser Note."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    sys.path.insert(0, os.path.join(HIER, "..", "..", "tests"))
    import test_bildpruefung as zeichnen
    import bildpruefung as bp
    import notenleser as nl
    bild = np.full((2000, 2000), 255, np.uint8)
    for y0 in ZEILEN[:2]:
        for k in range(5):
            cv2.line(bild, (80, y0 + k * AB), (1920, y0 + k * AB), 0, 2)
        for x in STRICHE:
            cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)
    for mit, erwartet in ((True, "<NNNN|"), (False, "N<NNN|")):
        wurzel, lage = _viertel_takte()
        x, y = lage[(1, 1)], ZEILEN[0] + 7 * AB
        blatt = bild.copy()
        zeichnen._gabel(blatt, x + 45, STRICHE[1] - 15, y, crescendo=True)
        seite = bp.Seite(blatt)
        seite._dynamik = [dict(system=0, x=x - 12.0, x1=x + 32.0, y=float(y), zeichen=["mf"], davor="", danach="", sicher=0.99)] if mit else []
        nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
        takt = nl.gabeln_einsetzen(wurzel).find("part/measure")
        folge = "".join("N" if el.tag == "note" else {"crescendo": "<", "stop": "|"}[el.find("direction-type/wedge").get("type")] for el in takt)
        assert folge == erwartet, (mit, folge)


def test_notenlage_ausreisser_zwischen_die_nachbarn():
    """homr legt vor allem Noten auf der Mittellinie manchmal Takte zu weit nach links. Die Reihenfolge – auch mit den
    Pausen, deren Lage stimmt – zeigt, wohin sie gehören."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    import bildpruefung as bp
    import notenleser as nl
    from homr.transformer.vocabulary import EncodedSymbol
    assert nl._in_reihe([100, 200, 40, 400], 10) == ([100, 200, 300, 400], {2})
    assert nl._in_reihe([100, 200, 300], 10) == ([100, 200, 300], set())
    bild = np.full((1200, 1900), 255, np.uint8)
    y0 = 700
    for k in range(5):
        cv2.line(bild, (50, y0 + k * AB), (1850, y0 + k * AB), 0, 2)
    ton_y = {"E4": y0 + 4 * AB, "G4": y0 + 3 * AB, "B4": y0 + 2 * AB, "D5": y0 + AB, "F5": y0}
    wahr = [("G4", 200), (None, 320), ("B4", 480), ("D5", 640), ("B4", 800), ("F5", 960), ("B4", 1120), ("E4", 1280), (None, 1440), ("B4", 1600)]
    homr_x = [205, 322, 110, 634, 300, 1490, 830, 1262, 1441, 1100]
    maske, stimme = np.zeros_like(bild), [EncodedSymbol("clef_G2")]
    for (ton, x), hx in zip(wahr, homr_x):
        s = EncodedSymbol("note_4", ton, "_") if ton else EncodedSymbol("rest_4")
        s.image_coordinates = (float(hx), float(ton_y.get(ton, y0 + 2 * AB)))
        stimme.append(s)
        if ton:
            cv2.ellipse(bild, (x, ton_y[ton]), (12, 9), -20, 0, 360, 0, -1)
            cv2.ellipse(maske, (x, ton_y[ton]), (12, 9), -20, 0, 360, 1, -1)
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild), kopf_maske=maske, zu_eingabe=lambda p: p)
    [ergebnis] = nl.notenlage_schaerfen([stimme], None)
    neu = [round(s.image_coordinates[0]) for s in ergebnis[1:]]
    assert all(abs(n - x) <= 3 for n, (_, x) in zip(neu, wahr)), neu


def test_erfundene_note_am_leeren_zeilenende(monkeypatch):
    """Laufen die Notenlinien hinter dem letzten Taktstrich leer weiter, liest homr dort manchmal eine ganze Note. Sie
    fällt weg, samt dem „Taktstrich“ dahinter; steht dort etwas, bleibt alles."""
    pytest.importorskip("homr")
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    import bildpruefung as bp
    import notenleser as nl
    from homr.transformer.vocabulary import EncodedSymbol
    monkeypatch.setattr(nl, "_bildpos", lambda s: s.image_coordinates)
    y0 = 700
    bild = np.full((1200, 1000), 255, np.uint8)
    for k in range(5):
        cv2.line(bild, (50, y0 + k * AB), (950, y0 + k * AB), 0, 2)
    for x in (50, 460, 880):
        cv2.line(bild, (x, y0), (x, y0 + 4 * AB), 0, 2)

    def lesen(letzte="note_1", taktstrich=True):
        folge = [("clef_G2", None), ("note_2", 150), ("note_2", 300), ("barline", 460), ("note_2", 560), ("note_2", 720)]
        folge += ([("barline", 880)] if taktstrich else []) + [("dynamic_ff", 900), (letzte, 905), ("barline", 948)]
        symbole = []
        for name, x in folge:
            s = EncodedSymbol(name, "G4", "_") if name.startswith("note") else EncodedSymbol(name)
            s.image_coordinates = (float(x), float(y0 + 3 * AB)) if x else None
            symbole.append(s)
        return symbole
    ohne = ["clef_G2", "note_2", "note_2", "barline", "note_2", "note_2", "barline", "dynamic_ff"]
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild), kopf_maske=np.zeros_like(bild), zu_eingabe=lambda p: p)
    assert [s.rhythm for s in nl.leeres_zeilenende(lesen())] == ohne
    assert any("Am Zeilenende 1 Note entfernt" in z for z in nl.ZUSTAND["protokoll"]), nl.ZUSTAND["protokoll"]
    # homr hat den echten Taktstrich überlesen: Der Strich dahinter bleibt als Taktstrich
    assert [s.rhythm for s in nl.leeres_zeilenende(lesen("note_4", taktstrich=False))] == ohne[:6] + ["dynamic_ff", "barline"]
    # Eine wirkliche Note hinter dem Strich bleibt
    cv2.ellipse(bild, (910, y0 + 3 * AB), (12, 9), -20, 0, 360, 0, 2)
    nl.ZUSTAND.update(protokoll=[], seite=bp.Seite(bild))
    assert len(nl.leeres_zeilenende(lesen())) == len(lesen()) and not nl.ZUSTAND["protokoll"]


def _pdf_text(pdf):
    from pypdf import PdfReader
    leser = PdfReader(io.BytesIO(pdf))
    schriften = {str(f.get_object()["/BaseFont"]).split("+")[-1] for s in leser.pages for f in s["/Resources"].get("/Font", {}).values()}
    return " ".join(s.extract_text() for s in leser.pages), schriften


def test_pdf_bringt_seine_schriften_mit():
    """Im PDF steht die Note der Metronomangabe (Schrift Leipzig) und Text in Liberation – egal, was auf dem Server liegt."""
    import satz
    assert satz.schriften_anmelden() == 5
    xml = """<score-partwise version="4.0"><work><work-title>Böhmischer Traum</work-title></work><part-list><score-part id="P1">
      <part-name>1. Trompete in B♭</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions>
      <time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <direction placement="above"><direction-type><words font-weight="bold">Allegro </words></direction-type><direction-type><metronome>
      <beat-unit>quarter</beat-unit><per-minute>126</per-minute></metronome></direction-type></direction>
      <direction placement="below"><direction-type><words font-style="italic">wie ♩, in F♯</words></direction-type></direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
      </measure></part></score-partwise>"""
    text, schriften = _pdf_text(satz.pdf_erzeugen(xml))
    assert "= 126" in text and "Trompete in Bb" in text and "Böhmischer Traum" in text, text
    assert "Leipzig" in schriften and any("LiberationSerif-Italic" in s for s in schriften), schriften
    assert not any("DejaVu" in s for s in schriften), schriften


def test_pdf_fuers_notenpult():
    """Kein zweites Blatt für ein paar Takte, und jedes weitere Blatt sagt, wozu es gehört. Oben rechts der Komponist."""
    import satz
    import verovio
    from pypdf import PdfReader

    def noten(takte, stimme="1. Flügelhorn"):
        takt = "".join(f"<note><pitch><step>{s}</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type></note>" for s in "CDEFGFED")
        return f"""<score-partwise version="4.0"><work><work-title>Böhmischer Traum</work-title></work><identification><creator type="composer">Norbert Gälle &amp; Co.</creator>
          </identification><part-list><score-part id="P1"><part-name>{stimme}</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes>
          <divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>{takt}</measure>""" + "".join(
              f'<measure number="{n}">{takt}</measure>' for n in range(2, takte + 1)) + "</part></score-partwise>"

    def ohne_sparen(takte):
        tk = verovio.toolkit()
        tk.setOptions(satz.OPTIONEN)
        tk.loadData(satz.fuer_verovio(noten(takte)))
        return tk.getPageCount()
    knapp = 20 + bisect.bisect_left(range(20, 120), 2, key=ohne_sparen)      # der erste Takt, der nicht mehr passt
    for takte, seiten in ((knapp - 1, 1), (knapp, 1), (2 * knapp, 2)):
        blaetter = [s.extract_text() for s in PdfReader(io.BytesIO(satz.pdf_erzeugen(noten(takte)))).pages]
        assert len(blaetter) == seiten, (takte, len(blaetter))
        assert "Böhmischer Traum" in blaetter[0] and "Norbert Gälle & Co." in blaetter[0] and "Seite" not in blaetter[0]
        for k, text in enumerate(blaetter[1:], 2):
            assert f"Böhmischer Traum · 1. Flügelhorn · Seite {k} von {seiten}" in text, text
            assert "Norbert" not in text
    # ohne Stimme hat der Komponist trotzdem eine eigene Zeile, und ohne beides bleibt der Kopf, wie er ist
    ohne = satz._kopfangaben(satz.fuer_verovio(noten(1, stimme="")))
    assert ohne == ("Böhmischer Traum", "", "Norbert Gälle & Co.")
    assert satz._kopf_ergaenzen("<svg/>", 1, 1, ohne) == "<svg/>"


def test_metronomangaben_vom_bild_in_die_noten():
    """„Allegro ♩ = 126“, „(♩. = 66)“ und eine Angabe mit unklarer Note: Aus dem Bild wird eine echte Metronomangabe
    samt Tempo fürs Abspielen; ist die Note nicht klar, gilt die Zählzeit und der Takt kommt zum Nachsehen."""
    pytest.importorskip("homr")
    pytest.importorskip("rapidocr")
    cv2 = pytest.importorskip("cv2")
    import bildpruefung as bp
    import erkennung
    import notenleser as nl
    bild = _seite_mit_text()
    cv2.rectangle(bild, (90, 590), (1990, 690), 255, -1)       # Platz über der ersten Zeile
    cv2.rectangle(bild, (90, 1000), (1990, 1090), 255, -1)
    cv2.rectangle(bild, (70, 1400), (1990, 1490), 255, -1)

    def angabe(x, y, wort, zahl, punkt=False, unklar=False, klammer=False):
        if wort:
            cv2.putText(bild, wort, (x, y), cv2.FONT_HERSHEY_DUPLEX, 1.5, 0, 2, cv2.LINE_AA)
            x += cv2.getTextSize(wort + " ", cv2.FONT_HERSHEY_DUPLEX, 1.5, 2)[0][0]
        if klammer:
            cv2.putText(bild, "(", (x, y), cv2.FONT_HERSHEY_DUPLEX, 1.5, 0, 2, cv2.LINE_AA)
            x += 24
        cv2.ellipse(bild, (x + 10, y - 4), (11, 8), -25, 0, 360, 0, -1)
        cv2.line(bild, (x + 20, y - 6), (x + 20, y - 58), 0, 2)
        if unklar:                                             # zwei Fähnchen: so eine Angabe gibt es nicht
            for k in (58, 42):
                cv2.line(bild, (x + 20, y - k), (x + 32, y - k + 8), 0, 3)
        if punkt:
            cv2.circle(bild, (x + 32, y - 3), 4, 0, -1)
        x += 48
        for dy in (-20, -11):
            cv2.line(bild, (x, y + dy), (x + 20, y + dy), 0, 3)
        cv2.putText(bild, str(zahl) + (")" if klammer else ""), (x + 34, y), cv2.FONT_HERSHEY_DUPLEX, 1.3, 0, 2, cv2.LINE_AA)
    angabe(100, 670, "Allegro", 126)
    angabe(1010, 1075, "Trio", 66, punkt=True, klammer=True)
    angabe(560, 1475, "", 84, unklar=True)
    seite = bp.Seite(bild)
    texte = bp.texte_lesen(seite)
    if bp.OCR_FEHLER:
        pytest.skip("Texterkennung nicht verfügbar: " + bp.OCR_FEHLER)
    takte = []
    for nr in range(1, 13):
        i, y0 = (nr - 1) % 4, ZEILEN[(nr - 1) // 4]
        zeit = {1: "<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>",
                9: "<attributes><time><beats>6</beats><beat-type>8</beat-type></time></attributes>"}.get(nr, "")
        takte.append(f'<measure number="{nr}">{"<print new-system=" + chr(34) + "yes" + chr(34) + "/>" if nr > 1 and not i else ""}{zeit}<note><pitch><step>C</step><octave>5</octave></pitch>'
                     f'<duration>{12 if nr > 8 else 16}</duration><voice>1</voice><type>whole</type><!-- imgpos: {(STRICHE[i] + STRICHE[i + 1]) // 2}, {y0 + 40} --></note></measure>')
    wurzel = ET.fromstring('<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
                           + "".join(takte) + "</part></score-partwise>", parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    nl.ZUSTAND.update(protokoll=[], seite=seite, kopf={})
    wurzel = nl.texte_einsetzen(wurzel)
    gefunden = {}
    for takt in wurzel.iter("measure"):
        for d in takt.findall("direction"):
            m = d.find("direction-type/metronome")
            if m is not None:
                gefunden[int(takt.get("number"))] = (d.findtext("direction-type/words"), m.findtext("beat-unit"), m.find("beat-unit-dot") is not None,
                                                     m.findtext("per-minute"), m.get("parentheses"), d.find("sound").get("tempo"))
    assert gefunden == {1: ("Allegro", "quarter", False, "126", None, "126"), 7: ("Trio", "quarter", True, "66", "yes", "99"),
                        10: (None, "quarter", True, "84", None, "126")}, [t["text"] for t in texte]
    bewertung = {t["nr"]: t for t in erkennung.takte_bewerten(wurzel, [])}
    assert [nr for nr, t in bewertung.items() if t["status"] != "ok"] == [10]
    assert bewertung[10]["gruende"] == ["Tempo: Note vor „= 84“ im Bild nicht klar"]
