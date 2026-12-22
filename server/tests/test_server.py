"""Tests für den Server: Kennwort, Bibliothek (lokal und Hugging-Face-Ablage mit Attrappe),
Taktbewertung, Seiten zusammenfügen, PDF. Die eigentliche Notenerkennung wird hier ersetzt
(sie wird im Ende-zu-Ende-Test mit echten Seiten geprüft)."""
from __future__ import annotations

import importlib
import io
import json
import os
import sys
import threading
import time

import pytest

HIER = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HIER, ".."))

KLEINE_PARTITUR = """<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list>
<part id="P1">
<measure number="1"><attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time>
<clef><sign>G</sign><line>2</line></clef></attributes>
<note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 300, 400 --><!-- sicher: r=0.95; p=0.99 --></note>
</measure>
<measure number="2">
<note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 500, 400 --><!-- sicher: r=0.95; p=0.99 --></note>
<note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 560, 400 --><!-- sicher: r=0.30; p=0.99 --></note>
</measure>
<measure number="3">
<note><pitch><step>F</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 700, 400 --><!-- sicher: r=0.95; p=0.99 --></note>
<note><pitch><step>G</step><octave>5</octave></pitch><duration>4</duration><type>half</type><voice>1</voice><!-- imgpos: 760, 400 --><!-- sicher: r=0.95; p=0.99 --></note>
</measure>
<measure number="4">
<note><pitch><step>A</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 900, 400 --><!-- sicher: r=0.95; p=0.99; korrektur=Notenwert über die Taktprüfung geändert --></note>
<note><rest/><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 960, 400 --></note>
</measure>
<measure number="5">
<note><pitch><step>B</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 1100, 400 --></note>
</measure>
</part></score-partwise>"""

MASSE = [{"breite": 2480, "hoehe": 3508, "ab": 20.0, "systeme": [[360.0, 380.0, 400.0, 420.0, 440.0]]}]


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("VEREIN_KENNWORT", "geheim")
    monkeypatch.setenv("BIBLIOTHEK_ORDNER", str(tmp_path / "bibliothek"))
    monkeypatch.delenv("BIBLIOTHEK_REPO", raising=False)
    import erkennung

    def falsches_lesen(pfade, titel="", stimme="", melden=None):
        if melden:
            melden("Seite 1 von 1 wird gelesen …", 0.0)
        wurzel = erkennung.zusammenfuegen([KLEINE_PARTITUR] * len(pfade), titel, stimme)
        takte = erkennung.takte_bewerten(wurzel, MASSE * len(pfade))
        return {"musicxml": erkennung.aufraeumen(wurzel), "takte": takte,
                "seiten": [{"breite": 2480, "hoehe": 3508}] * len(pfade), "protokoll": []}

    monkeypatch.setattr(erkennung, "stueck_lesen", falsches_lesen)
    import app as app_modul
    app_modul = importlib.reload(app_modul)
    monkeypatch.setattr(app_modul.Auftraege, "_aufwaermen", lambda self: None)
    app_modul.AUFTRAEGE = app_modul.Auftraege()
    from fastapi.testclient import TestClient
    return TestClient(app_modul.app)


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
KOPF = {"X-Kennwort": "geheim"}


def _warten(client, aid):
    for _ in range(100):
        a = client.get(f"/api/auftrag/{aid}", headers=KOPF).json()
        if a["status"] in ("fertig", "fehler"):
            return a
        time.sleep(0.05)
    raise AssertionError("Auftrag wurde nicht fertig")


def test_kennwort_wird_verlangt(client):
    assert client.get("/api/status").json()["kennwort"] is True
    assert client.post("/api/anmelden").status_code == 401
    assert client.post("/api/anmelden", headers={"X-Kennwort": "falsch"}).status_code == 401
    assert client.post("/api/anmelden", headers=KOPF).status_code == 200
    assert client.get("/api/bibliothek").status_code == 401


def test_lesen_nur_bilder(client):
    r = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("a.txt", b"hallo", "text/plain"))])
    assert r.status_code == 400


def test_auftrag_und_bibliothek(client):
    r = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s1.png", PNG, "image/png")),
                                                        ("seiten", ("s2.png", PNG, "image/png"))],
                    data={"titel": "Marsch", "stimme": "1. Trompete"})
    aid = r.json()["auftrag"]
    a = _warten(client, aid)
    assert a["status"] == "fertig"
    erg = a["ergebnis"]
    assert len(erg["takte"]) == 10 and {t["seite"] for t in erg["takte"]} == {0, 1}
    assert "new-page" in erg["musicxml"] and "Marsch" in erg["musicxml"]
    assert client.get(f"/api/auftrag/{aid}/seite/1", headers=KOPF).content == PNG

    neu = client.post("/api/bibliothek", headers=KOPF, json={
        "titel": "Marsch", "stimme": "1. Trompete", "instrument": "b", "musicxml": erg["musicxml"],
        "auftrag": aid, "unsicher": 2, "takte": erg["takte"]}).json()
    assert neu["bilder"] is True
    liste = client.get("/api/bibliothek", headers=KOPF).json()
    assert len(liste) == 1 and liste[0]["titel"] == "Marsch" and liste[0]["seiten"] == 2
    stueck = client.get(f"/api/bibliothek/{neu['id']}", headers=KOPF).json()
    assert stueck["musicxml"] == erg["musicxml"] and len(stueck["takte"]) == 10
    assert client.get(f"/api/bibliothek/{neu['id']}/seite/0", headers=KOPF).content == PNG
    # ändern ohne neue Bilder
    client.post(f"/api/bibliothek?sid={neu['id']}", headers=KOPF, json={"titel": "Marsch (korrigiert)", "musicxml": "<x/>"})
    assert client.get("/api/bibliothek", headers=KOPF).json()[0]["titel"] == "Marsch (korrigiert)"
    assert client.get(f"/api/bibliothek/{neu['id']}/seite/1", headers=KOPF).status_code == 200
    # Bilder nachreichen
    assert client.post(f"/api/bibliothek/{neu['id']}/seiten", headers=KOPF,
                       files=[("seiten", ("x.png", PNG, "image/png"))]).status_code == 200
    assert client.get(f"/api/bibliothek/{neu['id']}/seite/1", headers=KOPF).status_code == 404
    # ungültige IDs
    assert client.get("/api/bibliothek/../../etc", headers=KOPF).status_code == 404
    assert client.get("/api/bibliothek/gibtsnicht", headers=KOPF).status_code == 404
    assert client.delete(f"/api/bibliothek/{neu['id']}", headers=KOPF).status_code == 200
    assert client.get("/api/bibliothek", headers=KOPF).json() == []


def test_takte_bewerten():
    import erkennung
    wurzel = erkennung.zusammenfuegen([KLEINE_PARTITUR])
    takte = {t["nr"]: t for t in erkennung.takte_bewerten(wurzel, MASSE)}
    assert takte[1]["status"] == "ok"                      # erster Takt: Auftakt erlaubt
    assert takte[2]["status"] == "unsicher" and "Notenwert unsicher gelesen" in takte[2]["gruende"]
    assert takte[3]["status"] == "unsicher" and any("zu lang" in g for g in takte[3]["gruende"])
    assert takte[4]["status"] == "korrigiert"
    assert takte[5]["status"] == "ok"                      # letzter Takt darf kurz sein
    x0, y0, x1, y1 = takte[2]["box"]
    assert x0 < 500 < 560 < x1 and y0 < 360 and y1 > 440
    # Ausschnitt = ganzer Takt: von hinter der letzten Note des Vortakts (x=300) bis vor die erste des
    # Folgetakts (x=700) – auch eine am Taktrand übersehene Note wäre im Bild
    assert 300 < x0 <= 330 and 670 <= x1 < 700
    # am Zeilenanfang und -ende großzügig (Schlüssel, Wiederholungszeichen)
    assert takte[1]["box"][0] <= 300 - 2.5 * 20 and takte[5]["box"][2] >= 1100 + 2.5 * 20


def test_pdf(client):
    import erkennung
    from pypdf import PdfReader
    xml = erkennung.aufraeumen(erkennung.zusammenfuegen([KLEINE_PARTITUR], "Test"))
    for intervall in ("", "P5", "-M2"):
        r = client.post("/api/pdf", headers=KOPF, json={"musicxml": xml, "transponieren": intervall, "dateiname": "Test"})
        assert r.status_code == 200 and r.content[:4] == b"%PDF"
    for seite in PdfReader(io.BytesIO(r.content)).pages:
        assert [round(float(x) / 72 * 25.4) for x in seite.mediabox[2:]] == [210, 297]      # A4: nichts wird abgeschnitten
    assert client.post("/api/pdf", headers=KOPF, json={"musicxml": xml, "transponieren": "rm -rf"}).status_code == 400


def test_hf_ablage_mit_attrappe(tmp_path, monkeypatch):
    """Die Hugging-Face-Ablage gegen eine Attrappe der huggingface_hub-Schnittstelle."""
    import huggingface_hub
    dateien: dict[str, bytes] = {}
    commits = []

    class Attrappe:
        def __init__(self, token=None):
            self.token = token

        def create_repo(self, repo_id, repo_type=None, private=None, exist_ok=False):
            assert repo_type == "dataset" and private is True

        def create_commit(self, repo_id, operations, commit_message="", repo_type=None):
            commits.append(commit_message)
            for op in operations:
                if isinstance(op, huggingface_hub.CommitOperationAdd):
                    dateien[op.path_in_repo] = op.path_or_fileobj
                else:
                    for k in [k for k in dateien if k == op.path_in_repo or k.startswith(op.path_in_repo)]:
                        del dateien[k]

    from huggingface_hub.errors import LocalEntryNotFoundError, RemoteEntryNotFoundError
    offline = {"an": False}

    def herunterladen(repo_id, pfad, repo_type=None, token=None, cache_dir=None):
        if offline["an"]:
            raise LocalEntryNotFoundError("keine Verbindung und nichts im Zwischenspeicher")
        if pfad not in dateien:
            fehler = RemoteEntryNotFoundError.__new__(RemoteEntryNotFoundError)
            fehler.args = (f"404 {pfad}",)
            raise fehler
        ziel = tmp_path / pfad.replace("/", "_")
        ziel.write_bytes(dateien[pfad])
        return str(ziel)

    monkeypatch.setattr(huggingface_hub, "HfApi", Attrappe)
    monkeypatch.setattr(huggingface_hub, "hf_hub_download", herunterladen)
    import ablage
    a = ablage.HFAblage("verein/noten-bibliothek", "tok", cache=str(tmp_path / "cache"))
    assert a.liste() == []
    sid = a.speichern({"titel": "Polka", "stimme": "Tuba"}, "<score/>", [PNG, PNG], takte=[{"nr": 1}])["id"]
    assert "index.json" in dateien and f"stuecke/{sid}/seite_1.png" in dateien
    assert a.laden(sid) == (a.index[sid], "<score/>") and a.takte(sid) == [{"nr": 1}]
    a.speichern({"titel": "Polka"}, "<score2/>", [PNG], sid)
    assert f"stuecke/{sid}/seite_1.png" not in dateien and a.seite(sid, 0) == PNG
    b = ablage.HFAblage("verein/noten-bibliothek", "tok", cache=str(tmp_path / "cache"))   # Neustart
    assert [s["titel"] for s in b.liste()] == ["Polka"]
    with pytest.raises(KeyError):
        b.seite(sid, 5)                                  # fehlende Seite -> 404, kein Serverfehler
    # Netzfehler beim Start: NICHT als leere Bibliothek behandeln (sonst überschreibt das nächste
    # Speichern das Verzeichnis und alle Stücke wären "vergessen")
    offline["an"] = True
    with pytest.raises(LocalEntryNotFoundError):
        ablage.HFAblage("verein/noten-bibliothek", "tok", cache=str(tmp_path / "cache"))
    offline["an"] = False
    b.loeschen(sid)                                      # Papierkorb: noch alles da, nur nicht mehr in der Liste
    assert b.liste() == [] and [m["titel"] for m in b.papierkorb()] == ["Polka"] and f"stuecke/{sid}/seite_0.png" in dateien
    for nicht_mehr in (b.laden, b.loeschen, lambda s: b.speichern({}, "<x/>", None, s)):
        with pytest.raises(KeyError):
            nicht_mehr(sid)
    c = ablage.HFAblage("verein/noten-bibliothek", "tok", cache=str(tmp_path / "cache"))   # Neustart
    assert c.zurueckholen(sid) == c.liste()[0] and c.papierkorb() == [] and c.laden(sid)[1] == "<score2/>"
    with pytest.raises(KeyError):
        c.zurueckholen(sid)
    zweites = c.speichern({"titel": "Marsch"}, "<m/>", None)["id"]
    c.loeschen(sid)
    monkeypatch.setattr(ablage, "PAPIERKORB_TAGE", -1)   # als wären die 30 Tage um
    assert c.papierkorb() == []
    c.loeschen(zweites)                                  # räumt Abgelaufenes auf
    assert not any(k.startswith(f"stuecke/{sid}/") for k in dateien) and f"stuecke/{zweites}/stueck.musicxml" in dateien
    assert list(json.loads(dateien["index.json"])) == [zweites]
    with pytest.raises(KeyError):
        b.laden("../x")


def test_bibliothek_heilt_sich_selbst(tmp_path, monkeypatch):
    """Fehlt das Inhaltsverzeichnis, ist es beschädigt oder hat ein zweiter Server es überschrieben, kommen die
    Stücke beim nächsten Öffnen wieder; gestrichen wird dabei nichts."""
    import ablage
    a = ablage.LokaleAblage(str(tmp_path))
    ids = [a.speichern({"titel": f"Marsch {k}", "stimme": "Tenorhorn"}, f"<x>{k}</x>", [PNG, PNG])["id"] for k in range(3)]
    index = tmp_path / "index.json"
    vorher = json.loads(index.read_text(encoding="utf-8"))

    index.unlink()                                                      # verloren
    assert json.loads((ablage.LokaleAblage(str(tmp_path)), index.read_text(encoding="utf-8"))[1]) == vorher
    index.write_text('{"halb": {"titel"', encoding="utf-8")             # beschädigt: Rest bleibt zum Nachsehen da
    b = ablage.LokaleAblage(str(tmp_path))
    assert {m["titel"] for m in b.liste()} == {"Marsch 0", "Marsch 1", "Marsch 2"}
    assert (tmp_path / "index.json.defekt").read_text(encoding="utf-8").startswith('{"halb"')
    index.write_text(json.dumps({ids[0]: vorher[ids[0]]}), encoding="utf-8")   # von einem zweiten Server überschrieben
    assert len(ablage.LokaleAblage(str(tmp_path)).liste()) == 3

    (tmp_path / "stuecke" / "20260101-halb").mkdir()                    # nur halb gespeichert: kein Eintrag
    os.remove(tmp_path / "stuecke" / ids[1] / "meta.json")              # älteres Stück ohne eigene Angaben
    index.write_text(json.dumps({"20250101-weg": {"id": "20250101-weg", "titel": "Ordner fehlt"}}), encoding="utf-8")
    c = ablage.LokaleAblage(str(tmp_path))
    titel = {m["id"]: m["titel"] for m in c.liste()}
    assert titel == {ids[0]: "Marsch 0", ids[1]: "Wiedergefunden " + ids[1], ids[2]: "Marsch 2", "20250101-weg": "Ordner fehlt"}
    with pytest.raises(KeyError):                                       # Eintrag ohne Ordner: „nicht gefunden“, löschbar
        c.laden("20250101-weg")
    c.loeschen("20250101-weg")
    assert len(c.liste()) == 3 and c.papierkorb() == []

    # Gelöschtes bleibt im Papierkorb, auch wenn das Inhaltsverzeichnis verloren geht; nach 30 Tagen ist es weg
    c.loeschen(ids[2])
    index.unlink()
    d = ablage.LokaleAblage(str(tmp_path))
    assert [m["id"] for m in d.papierkorb()] == [ids[2]] and len(d.liste()) == 2
    assert (tmp_path / "stuecke" / ids[2] / "seite_1.png").exists()
    monkeypatch.setattr(ablage, "PAPIERKORB_TAGE", -1)
    d = ablage.LokaleAblage(str(tmp_path))                              # der nächste Start räumt auf
    assert not (tmp_path / "stuecke" / ids[2]).exists() and ids[2] not in index.read_text(encoding="utf-8")
    assert d.papierkorb() == [] and len(d.liste()) == 2
    monkeypatch.undo()

    # weniger Seiten als vorher: überzählige Bilder verschwinden, die übrigen sind die neuen
    c.speichern({"titel": "Marsch 0"}, "<x>neu</x>", [PNG + b"neu"], ids[0])
    assert c.laden(ids[0])[0]["bilder"] == 1 and c.seite(ids[0], 0) == PNG + b"neu"
    with pytest.raises(KeyError):
        c.seite(ids[0], 1)


def test_bibliothek_ohne_umbenennen(tmp_path, monkeypatch):
    """Im eingebundenen Google-Speicher kann das Umbenennen scheitern – gespeichert wird trotzdem."""
    import ablage
    a = ablage.LokaleAblage(str(tmp_path))

    def kaputt(von, nach):
        raise OSError(5, "Input/output error")

    monkeypatch.setattr(ablage.os, "replace", kaputt)
    sid = a.speichern({"titel": "Polka"}, "<x/>", None)["id"]
    assert [m["titel"] for m in a.liste()] == ["Polka"] and a.laden(sid)[1] == "<x/>"
    assert not (tmp_path / "index.json.tmp").exists()


@pytest.mark.parametrize("merkmal", [("SPACE_ID", "verein/noten-scanner"), ("K_SERVICE", "noten-scanner")])
def test_im_internet_nie_ohne_kennwort(tmp_path, monkeypatch, merkmal):
    """Auf Hugging Face (SPACE_ID) oder Google Cloud Run (K_SERVICE) ohne Vereinskennwort: keine Aufträge,
    keine Bibliothek."""
    monkeypatch.delenv("VEREIN_KENNWORT", raising=False)
    monkeypatch.setenv(*merkmal)
    monkeypatch.setenv("BIBLIOTHEK_ORDNER", str(tmp_path / "bibliothek"))
    import app as app_modul
    app_modul = importlib.reload(app_modul)
    monkeypatch.setattr(app_modul.Auftraege, "_aufwaermen", lambda self: None)
    from fastapi.testclient import TestClient
    c = TestClient(app_modul.app)
    assert c.get("/api/status").status_code == 200
    assert c.get("/api/bibliothek").status_code == 503
    assert c.post("/api/lesen", files=[("seiten", ("s.png", PNG, "image/png"))]).status_code == 503
    monkeypatch.delenv(merkmal[0])
    importlib.reload(app_modul)


def test_abfragen_warten_auf_neues(client, monkeypatch):
    """Mit ?warten= antwortet der Server, sobald sich am Auftrag etwas ändert (bei Cloud Run rechnet die
    Erkennung nur mit voller Kraft, solange eine Anfrage offen ist) – und nicht länger als nötig."""
    import app as app_modul
    import erkennung
    weiter = threading.Event()
    vorher = erkennung.stueck_lesen

    def langsam(pfade, titel="", stimme="", melden=None):
        melden("Seite 1 von 1 wird gelesen …", 0.0)
        weiter.wait(5)
        melden("Seite 1 von 1 wird gelesen …", 0.5)
        weiter.clear()
        weiter.wait(5)
        return vorher(pfade, titel, stimme)

    monkeypatch.setattr(erkennung, "stueck_lesen", langsam)
    assert client.get("/api/status?warten=5").json()["bereit"] is True
    aid = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s.png", PNG, "image/png"))]).json()["auftrag"]
    for _ in range(100):                                 # bis der Auftrag läuft
        if client.get(f"/api/auftrag/{aid}", headers=KOPF).json()["status"] == "laeuft":
            break
        time.sleep(0.02)
    t0 = time.time()
    a = client.get(f"/api/auftrag/{aid}?warten=0.6", headers=KOPF).json()
    assert a["status"] == "laeuft" and a["fortschritt"] == 0.0 and 0.5 < time.time() - t0 < 2.0   # nichts Neues: wartet
    threading.Timer(0.3, weiter.set).start()
    t0 = time.time()
    a = client.get(f"/api/auftrag/{aid}?warten=20", headers=KOPF).json()
    assert a["fortschritt"] == 0.5 and time.time() - t0 < 3.0        # Neues: sofort zurück
    threading.Timer(0.3, weiter.set).start()
    a = client.get(f"/api/auftrag/{aid}?warten=20", headers=KOPF).json()
    assert a["status"] == "fertig" and "ergebnis" in a
    assert app_modul.LANG_WARTEN <= 30                    # unter den üblichen Zeitgrenzen von Proxys


def _lesen_mit_pausen(monkeypatch):
    """Ersetzt die Erkennung: Jeder Auftrag wartet zwischen seinen Zwischenständen auf „weiter“."""
    import erkennung
    vorher, weiter, gelesen = erkennung.stueck_lesen, threading.Semaphore(0), []

    def langsam(pfade, titel="", stimme="", melden=None):
        gelesen.append(titel)
        for anteil in (0.0, 0.5, 0.9):
            melden("Zeile wird gelesen …", anteil)
            assert weiter.acquire(timeout=10)
        return vorher(pfade, titel, stimme)

    monkeypatch.setattr(erkennung, "stueck_lesen", langsam)
    return weiter, gelesen


def _schicken(client, titel, auftrag=""):
    r = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s.png", PNG, "image/png"))],
                    data={"titel": titel, "auftrag": auftrag})
    assert r.status_code == 200, r.text
    return r.json()["auftrag"]


def _bis(bedingung):
    for _ in range(200):
        if bedingung():
            return True
        time.sleep(0.02)
    return False


def test_auftrag_abbrechen_und_doppelt_schicken(client, monkeypatch):
    """Verworfene Aufträge halten den Server nicht auf; derselbe Auftrag zweimal geschickt läuft nur einmal."""
    import app as app_modul
    weiter, gelesen = _lesen_mit_pausen(monkeypatch)
    liste = app_modul.AUFTRAEGE.liste
    a, b, c = "a" * 12, "b" * 12, "c" * 12
    assert _schicken(client, "A", a) == a and _schicken(client, "A", a) == a       # Antwort verloren, noch einmal
    _schicken(client, "B", b), _schicken(client, "C", c)
    assert _bis(lambda: gelesen == ["A"]) and len(liste) == 3
    assert client.get(f"/api/auftrag/{c}", headers=KOPF).json()["text"] == "Wartet (2 Aufträge vorher)"
    ordner = liste[a]["ordner"]
    assert client.delete(f"/api/auftrag/{b}", headers=KOPF).status_code == 200     # wartet noch: sofort weg
    assert b not in liste and client.get(f"/api/auftrag/{b}", headers=KOPF).status_code == 404
    client.delete(f"/api/auftrag/{a}", headers=KOPF)                               # läuft: hört beim nächsten Schritt auf
    weiter.release()
    assert _bis(lambda: gelesen == ["A", "C"]) and a not in liste and not os.path.exists(ordner)
    for _ in range(3):
        weiter.release()
    assert _warten(client, c)["status"] == "fertig" and gelesen == ["A", "C"]
    assert client.delete("/api/auftrag/gibtsnicht", headers=KOPF).status_code == 200
    assert client.delete(f"/api/auftrag/{c}").status_code == 401
    schlecht = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s.png", PNG, "image/png"))], data={"auftrag": "../x"})
    assert schlecht.status_code == 400


def test_ergebnis_uebersteht_neustart(client):
    """Die App holt das Ergebnis erst ab, als der Server schon neu gestartet ist (Cloud Run schaltet ihn ab)."""
    import app as app_modul
    aid = _schicken(client, "Marsch")
    fertig = _warten(client, aid)
    app_modul.AUFTRAEGE, app_modul.ABLAGE = app_modul.Auftraege(), None            # neuer Server, dieselbe Bibliothek
    wieder = client.get(f"/api/auftrag/{aid}?warten=5", headers=KOPF).json()
    assert wieder["status"] == "fertig" and wieder["ergebnis"] == fertig["ergebnis"]
    assert client.get("/api/bibliothek", headers=KOPF).json() == []                # kein Stück der Bibliothek
    # nie abgeholte Ergebnisse verschwinden nach drei Tagen, abgebrochene sofort
    import ablage
    pfad = app_modul.ablage()._ergebnis_pfad(aid)
    os.utime(pfad, (time.time() - ablage.ERGEBNIS_AUFHEBEN - 60,) * 2)
    zweiter = _schicken(client, "Polka")
    _warten(client, zweiter)
    assert not os.path.exists(pfad) and client.get(f"/api/auftrag/{aid}", headers=KOPF).status_code == 404
    client.delete(f"/api/auftrag/{zweiter}", headers=KOPF)
    assert os.listdir(os.path.dirname(pfad)) == []


def test_server_haelt_sich_waehrend_der_erkennung_wach(client, monkeypatch):
    """Cloud Run rechnet nur während offener Anfragen: Auch wenn niemand mehr nachfragt, bleibt eine offen –
    aber nur, solange wirklich etwas läuft."""
    import app as app_modul
    weiter, _ = _lesen_mit_pausen(monkeypatch)
    anfragen, offen = [], []

    class Antwort:
        def close(self): ...

    def an_sich_selbst(anfrage, timeout):
        anfragen.append(anfrage.full_url)
        offen.append(1)
        r = client.get(anfrage.full_url.replace("https://server.test", ""), headers=dict(anfrage.header_items()))
        offen.pop()
        assert r.status_code == 200
        return Antwort()

    monkeypatch.setattr(app_modul.urllib.request, "urlopen", an_sich_selbst)
    monkeypatch.setattr(app_modul, "WACH_ANFRAGE", 0.6)
    _schicken(client, "ohne Adresse")                                              # eigener Rechner: kein Wachhalten
    for _ in range(3):
        weiter.release()
    assert _bis(lambda: not app_modul.AUFTRAEGE.offen()) and not anfragen

    monkeypatch.setattr(app_modul, "EIGENE_ADRESSE", "https://server.test")
    aid = _schicken(client, "mit Adresse")
    assert _bis(lambda: len(anfragen) >= 4)                                        # immer wieder, ohne dass die App fragt
    assert all(offen or time.sleep(0.01) or offen for _ in range(50))              # und ohne Lücke
    for _ in range(3):
        weiter.release()
    assert _warten(client, aid)["status"] == "fertig"
    assert _bis(lambda: not app_modul.AUFTRAEGE.waechter)                          # fertig: Schluss damit
    n = len(anfragen)
    time.sleep(0.3)
    assert len(anfragen) == n

    monkeypatch.setattr(app_modul, "WACH_HOECHSTENS", 0.3)                         # hängt ein Auftrag, ebenfalls
    _schicken(client, "hängt")
    assert _bis(lambda: app_modul.AUFTRAEGE.waechter) and _bis(lambda: not app_modul.AUFTRAEGE.waechter)
    for _ in range(3):
        weiter.release()
    assert client.get("/api/wach?warten=5").status_code == 404                     # Fremde können ihn nicht wach halten
    assert client.get("/api/wach?warten=5", headers=KOPF).status_code == 404


def test_kennwort_mit_sonderzeichen(client, monkeypatch):
    import app as app_modul
    monkeypatch.setattr(app_modul, "KENNWORT", "Blech & 5 € „laut“ %41")
    def anmelden(wert):
        return client.post("/api/anmelden", headers={"X-Kennwort": wert}).status_code
    assert anmelden("Blech%20%26%205%20%E2%82%AC%20%E2%80%9Elaut%E2%80%9C%20%2541") == 200     # so schickt es die App
    assert anmelden("Blech%20%26%205%20%E2%82%AC%20%E2%80%9Elaut%E2%80%9C%20A") == 401
    assert anmelden("") == 401 and anmelden("%") == 401


def test_zwischenstand_je_zeile(monkeypatch):
    """Bei mehreren Seiten steht die Seite davor, und der Fortschritt läuft über das ganze Stück."""
    import types

    import erkennung

    def seite_lesen(pfad, melden=None):
        melden("Zeile 1 von 2 wird gelesen …", 0.4)
        melden("Zeile 2 von 2 wird gelesen …", 0.6)
        return KLEINE_PARTITUR, []

    monkeypatch.setattr(erkennung, "seite_lesen", seite_lesen)
    monkeypatch.setattr(erkennung, "seiten_masse", lambda pfad: MASSE[0])
    monkeypatch.setitem(sys.modules, "notenleser", types.SimpleNamespace(ZUSTAND={"kopf": {}}))
    stand = []
    erkennung.stueck_lesen(["a.png", "b.png"], melden=lambda t, a: stand.append((t, round(a, 2))))
    assert stand == [("Seite 1 von 2: Zeile 1 von 2 wird gelesen …", 0.2), ("Seite 1 von 2: Zeile 2 von 2 wird gelesen …", 0.29),
                     ("Seite 2 von 2: Zeile 1 von 2 wird gelesen …", 0.69), ("Seite 2 von 2: Zeile 2 von 2 wird gelesen …", 0.78),
                     ("Takte werden geprüft …", 0.98)]
    stand.clear()
    erkennung.stueck_lesen(["a.png"], melden=lambda t, a: stand.append(t))
    assert stand[0] == "Zeile 1 von 2 wird gelesen …"


def test_seitengroesse_bildtyp_und_dateiname(client, monkeypatch):
    import app as app_modul
    monkeypatch.setattr(app_modul, "MAX_BYTES", 100)
    gross = PNG + b"\x00" * 200
    r = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s.png", gross, "image/png"))])
    assert r.status_code == 413
    jpeg = b"\xff\xd8\xff\xe0" + b"\x00" * 40
    aid = client.post("/api/lesen", headers=KOPF, files=[("seiten", ("s.jpg", jpeg, "image/jpeg"))]).json()["auftrag"]
    _warten(client, aid)
    r = client.get(f"/api/auftrag/{aid}/seite/0", headers=KOPF)
    assert r.headers["content-type"] == "image/jpeg" and r.content == jpeg
    import erkennung
    xml = erkennung.aufraeumen(erkennung.zusammenfuegen([KLEINE_PARTITUR], "Test"))
    r = client.post("/api/pdf", headers=KOPF, json={"musicxml": xml, "dateiname": "Böhmischer Traum – Łódź"})
    assert r.status_code == 200
    kopf = r.headers["content-disposition"]
    assert "filename*=UTF-8''B%C3%B6hmischer" in kopf and kopf.isascii()


def test_auftakt_und_mehrtaktpause():
    """Auftakt = Takt 0 bleibt beim Zusammenfügen erhalten; Korrektur an einer Mehrtaktpause wird
    als „korrigiert“ gemeldet und hat einen Bildausschnitt."""
    import erkennung
    xml = KLEINE_PARTITUR.replace('<measure number="1">', '<measure number="0" implicit="yes">')
    xml = xml.replace('<measure number="5">', '<measure number="5"><attributes><measure-style><multiple-rest>3</multiple-rest>'
                      '<!-- imgpos: 1150, 400 --><!-- sicher: korrektur=Mehrtaktpause im Bild gelesen: 3 --></measure-style></attributes>'
                      ).replace('<note><pitch><step>B</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice><!-- imgpos: 1100, 400 --></note>',
                                '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>')
    wurzel = erkennung.zusammenfuegen([xml, xml])
    nummern = [t.get("number") for t in wurzel.iter("measure")]
    assert nummern[:3] == ["0", "1", "2"] and nummern[-1] == "9"
    assert [t.get("implicit") for t in wurzel.iter("measure")].count("yes") == 1
    takte = {t["nr"]: t for t in erkennung.takte_bewerten(wurzel, MASSE * 2)}
    assert takte[0]["status"] == "ok"
    assert takte[4]["status"] == "korrigiert" and takte[4]["box"] is not None


def test_abbild_ist_vollstaendig(tmp_path):
    """Jedes eigene Modul, das der Server lädt, gehört ins Server-Abbild, und eine Änderung daran löst die Abläufe
    aus. Vergisst man eines, fällt das sonst erst beim Bereitstellen auf."""
    import ast
    import pathlib
    import subprocess
    projekt = pathlib.Path(HIER).parents[1]
    ziel = tmp_path / "abbild"
    subprocess.run(["sh", "server/space_zusammenstellen.sh", str(ziel)], cwd=projekt, check=True, capture_output=True)
    da = {str(p.relative_to(ziel)) for p in ziel.rglob("*.py")}
    assert {"app.py", "notenleser/notenleser.py", "notenscanner/verarbeitung.py"} <= da
    for datei in sorted(da):
        paket = os.path.dirname(datei)
        for knoten in ast.walk(ast.parse((ziel / datei).read_text(encoding="utf-8"))):
            if isinstance(knoten, ast.Import):
                namen = [a.name for a in knoten.names]
            elif isinstance(knoten, ast.ImportFrom):
                namen = [(paket + "." if knoten.level else "") + (knoten.module or knoten.names[0].name)]
            else:
                continue
            for name in namen:
                pfad = name.replace(".", "/") + ".py"
                for quelle, im_abbild in ((f"server/{pfad}", pfad), (f"notenleser/{pfad}", f"notenleser/{pfad}"), (pfad, pfad)):
                    assert not (projekt / quelle).is_file() or im_abbild in da, f"{datei} braucht {quelle}"
    for ablauf in ("cloudrun.yml", "server.yml"):
        text = (projekt / ".github" / "workflows" / ablauf).read_text(encoding="utf-8")
        assert '"server/**"' in text and '"notenscanner/**"' in text
        assert [p for p in da if p.startswith("notenleser/") and f'"{p}"' not in text] == [], ablauf


def test_zwei_bearbeiter(client):
    """Wer eine alte Fassung bearbeitet hat, überschreibt die neue nicht unbemerkt."""
    def speichern(stand, noten, sid=None):
        return client.post("/api/bibliothek", params={"sid": sid} if sid else {}, headers=KOPF,
                           json={"titel": "Polka", "musicxml": noten, "stand": stand})
    a = speichern("", "<x>1</x>").json()
    sid, erster = a["id"], a["eintrag"]["geaendert"]
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).json()["meta"] == a["eintrag"]
    time.sleep(1.1)                                         # „geaendert“ zählt in Sekunden
    neu = speichern(erster, "<x>2</x>", sid)
    assert neu.status_code == 200 and neu.json()["eintrag"]["geaendert"] != erster
    veraltet = speichern(erster, "<x>3</x>", sid)
    assert veraltet.status_code == 409 and "jemand anderes" in veraltet.json()["detail"]
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).json()["musicxml"] == "<x>2</x>"
    assert speichern("", "<x>3</x>", sid).status_code == 200  # bewusst überschrieben
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).json()["musicxml"] == "<x>3</x>"
    # Seitenbilder nachreichen ändert die Änderungszeit: Die App bekommt den neuen Stand gesagt
    time.sleep(1.1)
    seiten = client.post(f"/api/bibliothek/{sid}/seiten", headers=KOPF, files=[("seiten", ("s.png", PNG, "image/png"))]).json()
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).json()["musicxml"] == "<x>3</x>"       # Noten unberührt
    assert speichern(seiten["eintrag"]["geaendert"], "<x>4</x>", sid).status_code == 200


def test_papierkorb(client):
    """Löschen gilt für den ganzen Verein – deshalb lässt es sich 30 Tage lang rückgängig machen."""
    neu = client.post("/api/bibliothek", headers=KOPF, json={"titel": "Polka", "stimme": "Tuba", "musicxml": "<x/>", "takte": [{"nr": 1}]}).json()
    sid = neu["id"]
    client.post(f"/api/bibliothek/{sid}/seiten", headers=KOPF, files=[("seiten", ("s.png", PNG, "image/png"))])
    vorher = client.get(f"/api/bibliothek/{sid}", headers=KOPF).json()
    assert client.get("/api/papierkorb", headers=KOPF).json() == []
    assert client.post(f"/api/bibliothek/{sid}/zurueckholen", headers=KOPF).status_code == 404          # nicht gelöscht
    assert client.delete(f"/api/bibliothek/{sid}", headers=KOPF).status_code == 200
    assert client.get("/api/bibliothek", headers=KOPF).json() == []
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).status_code == 404
    assert client.delete(f"/api/bibliothek/{sid}", headers=KOPF).status_code == 404
    # wer es noch offen hat und speichert, legt es neu an (die App macht das bei 404 von selbst)
    assert client.post(f"/api/bibliothek?sid={sid}", headers=KOPF, json={"titel": "Polka", "musicxml": "<y/>"}).status_code == 404
    korb = client.get("/api/papierkorb", headers=KOPF).json()
    assert [(m["id"], m["titel"], m["stimme"]) for m in korb] == [(sid, "Polka", "Tuba")] and korb[0]["geloescht"]
    # nur mit Kennwort
    assert client.get("/api/papierkorb").status_code == 401 and client.post(f"/api/bibliothek/{sid}/zurueckholen").status_code == 401
    zurueck = client.post(f"/api/bibliothek/{sid}/zurueckholen", headers=KOPF).json()
    assert zurueck["eintrag"] == vorher["meta"] and "geloescht" not in zurueck["eintrag"]
    assert client.get(f"/api/bibliothek/{sid}", headers=KOPF).json() == vorher
    assert client.get(f"/api/bibliothek/{sid}/seite/0", headers=KOPF).content == PNG
    assert client.get("/api/papierkorb", headers=KOPF).json() == []


def test_seitenbilder_schon_weggeraeumt(client):
    """Sind die Bilder des Auftrags gerade abgelaufen, wird trotzdem gespeichert – die App schickt sie dann nach."""
    import app as app_modul
    aid = client.post("/api/lesen", files=[("seiten", ("s.png", PNG, "image/png"))], headers=KOPF).json()["auftrag"]
    assert _warten(client, aid)["status"] == "fertig"
    os.remove(app_modul.AUFTRAEGE.liste[aid]["seiten"][0])
    a = client.post("/api/bibliothek", json={"titel": "X", "musicxml": "<x/>", "auftrag": aid}, headers=KOPF)
    assert a.status_code == 200 and a.json()["bilder"] is False


def test_kennwort_raten_wird_gebremst(client, monkeypatch):
    import app as app_modul
    monkeypatch.setattr(app_modul, "IM_INTERNET", True)
    monkeypatch.setattr(app_modul.Bremse, "HOECHSTENS", 3)

    def anmelden(kennwort, kette):
        return client.post("/api/anmelden", headers={"X-Kennwort": kennwort, "X-Forwarded-For": kette}).status_code
    for k in range(3):                                      # vorn darf der Absender erfinden, was er will
        assert anmelden(f"falsch{k}", f"1.2.3.{k}, 93.184.216.34") == 401
    assert anmelden("falsch", "9.9.9.9, 93.184.216.34") == 429
    assert anmelden("geheim", "93.184.216.34") == 429       # auch ein Treffer verrät sich jetzt nicht mehr
    assert anmelden("geheim", "93.184.216.35") == 200       # alle anderen merken nichts davon
    assert anmelden("geheim", "2a00:1450:4001:80b::200e") == 200
    for _ in range(9):                                      # noch gar kein Kennwort eingetragen: kein Rateversuch
        assert anmelden("", "93.184.216.35") == 401
    assert anmelden("geheim", "93.184.216.35") == 200
    echt = time.time
    monkeypatch.setattr(app_modul.time, "time", lambda: echt() + app_modul.Bremse.ZEIT + 1)
    assert anmelden("geheim", "93.184.216.34") == 200       # nach zehn Minuten geht es wieder
