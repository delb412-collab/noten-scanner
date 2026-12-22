"""Tests für den Notentext nach der Erkennung: offene Bindebögen, Textangaben in Mehrtaktpausen
(Aufbereitung für den Notensatz) und der Titel-Vorschlag aus dem Kopf der Seite."""
from __future__ import annotations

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


def _pdf_text(pdf):
    import io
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
