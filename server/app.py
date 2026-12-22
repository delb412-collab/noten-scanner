"""Noten-Scanner Server: Notenerkennung, PDF-Satz und Vereins-Bibliothek.

Start lokal:   uvicorn app:app --port 7860
Umgebung:      VEREIN_KENNWORT (Pflicht im Internet), BIBLIOTHEK_ORDNER (Standard ./bibliothek; bei
               Google Cloud Run ein eingebundener Cloud-Storage-Eimer), BIBLIOTHEK_REPO + HF_TOKEN
               (Bibliothek bei Hugging Face), ERLAUBTE_URSPRUENGE (CORS, Standard "*"), EIGENE_ADRESSE
               (öffentliche Adresse dieses Servers; nur bei Cloud Run nötig, siehe Auftraege._wachhalten)
"""
from __future__ import annotations

import hmac
import ipaddress
import os
import queue
import re
import secrets
import shutil
import tempfile
import threading
import time
import traceback
import urllib.parse
import urllib.request
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel

import ablage as ablage_modul

VERSION = "1.1.0"
KENNWORT = os.environ.get("VEREIN_KENNWORT", "").strip()    # ein mitkopiertes Zeilenende gehört nicht dazu
MAX_SEITEN = 12
MAX_BYTES = 20 * 1024 * 1024
AUFBEWAHRUNG = 6 * 3600                     # Aufträge (und ihre Seitenbilder) 6 Stunden behalten
HIER = os.path.dirname(os.path.abspath(__file__))

app = FastAPI(title="Noten-Scanner Server", version=VERSION)
app.add_middleware(CORSMiddleware,
                   allow_origins=[u.strip() for u in os.environ.get("ERLAUBTE_URSPRUENGE", "*").split(",")],
                   allow_methods=["*"], allow_headers=["*"], expose_headers=["Content-Disposition"])


# Hugging Face setzt SPACE_ID in jedem Space, Google Cloud Run K_SERVICE in jedem Dienst
IM_INTERNET = bool(os.environ.get("SPACE_ID") or os.environ.get("K_SERVICE"))
LANG_WARTEN = 25                            # Sekunden, die eine Abfrage höchstens auf Neues wartet
EIGENE_ADRESSE = os.environ.get("EIGENE_ADRESSE", "").strip().rstrip("/")
WACH_SCHLUESSEL = secrets.token_urlsafe(24)  # nur dieser Server kennt ihn: Fremde können ihn nicht wach halten
WACH_ANFRAGE = 20                           # Sekunden je Anfrage an sich selbst
WACH_HOECHSTENS = 600                       # so lange nach dem letzten Fortschritt (eine Zeile dauert etwa 1 s)


class Bremse:
    """Gegen das Durchprobieren von Kennwörtern: Nach HOECHSTENS falschen Versuchen in ZEIT Sekunden wird derselbe
    Absender abgewiesen, bis die Versuche verjährt sind – auch mit dem richtigen Kennwort."""
    HOECHSTENS, ZEIT = 20, 600

    def __init__(self):
        self.falsch: dict[str, list[float]] = {}
        self.sperre = threading.Lock()

    @staticmethod
    def absender(request: Request) -> str:
        """Im Internet hängt der Vorschaltserver (Google, Hugging Face) die echte Adresse hinten an X-Forwarded-For an;
        was davor steht, kann der Absender frei erfinden. Bei IPv6 zählt das Netz (/64), denn das gehört einem allein."""
        kette = request.headers.get("x-forwarded-for", "") if IM_INTERNET else ""
        for teil in reversed(kette.split(",")):
            try:
                adresse = ipaddress.ip_address(teil.strip())
            except ValueError:
                continue
            if adresse.is_global:
                return str(adresse) if adresse.version == 4 else str(ipaddress.ip_network(f"{adresse}/64", strict=False))
        return request.client.host if request.client else ""

    def zu_viele(self, wer: str) -> bool:
        with self.sperre:
            ab = time.time() - self.ZEIT
            self.falsch = {k: neu for k, v in self.falsch.items() if (neu := [t for t in v if t > ab])}
            return len(self.falsch.get(wer, ())) >= self.HOECHSTENS

    def merken(self, wer: str):
        with self.sperre:
            self.falsch.setdefault(wer, []).append(time.time())


BREMSE = Bremse()


def pruefen(request: Request):
    if not KENNWORT:
        if IM_INTERNET:                             # nie offen im Internet: lieber gar nicht arbeiten
            raise HTTPException(503, "Auf dem Server ist kein Vereinskennwort (VEREIN_KENNWORT) eingerichtet")
        return
    # Die App schickt das Kennwort prozentkodiert: „€“ oder „’“ lassen sich in einer Kopfzeile sonst nicht übertragen
    gegeben = request.headers.get("x-kennwort", "")
    wer = BREMSE.absender(request)
    if BREMSE.zu_viele(wer):
        raise HTTPException(429, "Zu viele falsche Kennwörter. Bitte in zehn Minuten noch einmal versuchen.")
    if not any(hmac.compare_digest(wert.strip().encode("utf-8"), KENNWORT.encode("utf-8"))
               for wert in (gegeben, urllib.parse.unquote(gegeben))):
        if gegeben.strip():                             # gar keins eingetragen ist kein Rateversuch
            BREMSE.merken(wer)
        raise HTTPException(401, "Falsches Vereinskennwort")


# ------------------------------------------------------------------------------------------------
# Aufträge: Die Erkennung läuft nacheinander in einem Hintergrund-Thread (sie braucht viel Speicher)
# ------------------------------------------------------------------------------------------------
class Abgebrochen(BaseException):
    """Der Nutzer hat die Erkennung verworfen. (BaseException: kein „except Exception“ unterwegs fängt sie ab.)"""


class Auftraege:
    def __init__(self):
        self.liste: dict[str, dict] = {}
        self.schlange: queue.Queue = queue.Queue()
        self.bereit = threading.Event()
        self.startfehler = ""
        self.sperre = threading.Lock()
        self.bewegung = time.time()                     # wann sich zuletzt an einem Auftrag etwas getan hat
        self.waechter: set[int] = set()
        threading.Thread(target=self._arbeiter, daemon=True).start()

    def _aufwaermen(self):
        """Modelle laden, damit der erste echte Auftrag nicht doppelt so lange dauert."""
        if os.environ.get("OHNE_AUFWAERMEN"):           # Tests: kein Laden der Modelle im Hintergrund
            return
        import erkennung
        probe = os.path.join(HIER, "aufwaermen.png")
        if os.path.exists(probe):
            erkennung.seite_lesen(probe)

    def _arbeiter(self):
        try:
            self._aufwaermen()
        except Exception as fehler:                       # Server bleibt erreichbar, meldet den Fehler
            self.startfehler = f"{type(fehler).__name__}: {fehler}"
            traceback.print_exc()
        self.bereit.set()
        while True:
            aid = self.schlange.get()
            with self.sperre:
                a = self.liste.get(aid)
                if a is None:                           # inzwischen verworfen
                    continue
                a["status"] = "laeuft"
            try:
                a["ergebnis"] = self._lesen(a)
                self._dauerhaft("merken", aid, a["ergebnis"])   # vor „fertig“: danach rechnet Cloud Run gedrosselt
                a["status"], a["text"], a["fortschritt"] = "fertig", "Fertig", 1.0
            except Abgebrochen:
                with self.sperre:
                    self._weg(aid)
            except Exception as fehler:
                traceback.print_exc()
                a["status"], a["text"] = "fehler", f"Die Erkennung ist fehlgeschlagen: {fehler}"
            finally:
                a["fertig_um"] = self.bewegung = time.time()
            self._aufraeumen()

    def _lesen(self, a: dict) -> dict:
        import erkennung

        def melden(text, anteil):
            if a.get("abbrechen"):
                raise Abgebrochen
            a["text"], a["fortschritt"], self.bewegung = text, round(anteil, 3), time.time()
        return erkennung.stueck_lesen(a["seiten"], a["titel"], a["stimme"], melden)

    def _dauerhaft(self, was: str, *angaben):
        """Fertige Ergebnisse in der Bibliothek zwischenlagern (merken, holen, vergessen): Holt die App sie erst
        später ab, ist dieser Server vielleicht schon aus. Nur eine Zugabe – es darf nichts daran scheitern."""
        try:
            return getattr(ablage(), "ergebnis_" + was)(*angaben)
        except Exception:
            traceback.print_exc()
            return None

    def _weg(self, aid: str):
        """Auftrag und seine Seitenbilder löschen (self.sperre halten)."""
        a = self.liste.pop(aid, None)
        if a is not None:
            shutil.rmtree(a["ordner"], ignore_errors=True)

    def _aufraeumen(self):
        jetzt = time.time()
        with self.sperre:
            for aid, a in list(self.liste.items()):
                if a.get("fertig_um") and jetzt - a["fertig_um"] > AUFBEWAHRUNG:
                    self._weg(aid)

    def neu(self, seiten: list[bytes], titel: str, stimme: str, aid: str = "") -> str:
        """aid: Kennung von der App. Schickt sie denselben Auftrag noch einmal (die Antwort ging unterwegs
        verloren), wird er trotzdem nur einmal gelesen."""
        aid = aid or uuid.uuid4().hex[:12]
        with self.sperre:
            if aid not in self.liste:
                ordner = tempfile.mkdtemp(prefix=f"auftrag-{aid}-")
                pfade = []
                for k, daten in enumerate(seiten):
                    pfad = os.path.join(ordner, f"seite_{k}.png")
                    with open(pfad, "wb") as f:
                        f.write(daten)
                    pfade.append(pfad)
                self.bewegung = time.time()
                self.liste[aid] = {"id": aid, "status": "wartet", "text": "Wartet …", "fortschritt": 0.0,
                                   "seiten": pfade, "ordner": ordner, "titel": titel, "stimme": stimme,
                                   "erstellt": self.bewegung}
                self.schlange.put(aid)
            if EIGENE_ADRESSE:
                for versatz in {0, WACH_ANFRAGE // 2} - self.waechter:
                    self.waechter.add(versatz)
                    threading.Thread(target=self._wachhalten, args=(versatz,), daemon=True).start()
        return aid

    def _offen(self) -> bool:
        """Wartet oder läuft ein Auftrag, an dem sich in letzter Zeit etwas getan hat? (self.sperre halten)"""
        return (time.time() - self.bewegung < WACH_HOECHSTENS
                and any(a["status"] in ("wartet", "laeuft") for a in self.liste.values()))

    def offen(self) -> bool:
        with self.sperre:
            return self._offen()

    def _wachhalten(self, versatz: int):
        """Cloud Run rechnet nur mit voller Kraft, solange eine Anfrage offen ist. Legt der Musiker das Handy weg,
        fragt niemand mehr nach – deshalb hält der Server während der Erkennung selbst eine Anfrage an sich offen.
        Zwei solche Fäden laufen versetzt, damit zwischen zwei Anfragen keine Lücke entsteht. Schluss ist, sobald
        nichts mehr läuft oder ein Auftrag hängt (WACH_HOECHSTENS) – sonst würde das Rechenzeit kosten."""
        time.sleep(versatz)
        while True:
            with self.sperre:
                if not self._offen():
                    self.waechter.discard(versatz)
                    return
            try:
                anfrage = urllib.request.Request(f"{EIGENE_ADRESSE}/api/wach?warten={WACH_ANFRAGE}",
                                                 headers={"X-Wach": WACH_SCHLUESSEL})
                urllib.request.urlopen(anfrage, timeout=WACH_ANFRAGE + 30).close()
            except Exception:                           # nicht erreichbar oder abgewiesen: gleich noch einmal
                time.sleep(5)

    def abbrechen(self, aid: str):
        """Verworfen: Was wartet, fällt gleich weg; was läuft, hört beim nächsten Zwischenstand auf."""
        with self.sperre:
            a = self.liste.get(aid)
            if a is not None:
                a["abbrechen"] = True
                if a["status"] != "laeuft":
                    self._weg(aid)
        self._dauerhaft("vergessen", aid)

    def info(self, aid: str) -> dict:
        a = self.liste.get(aid)
        if a is None:                                   # vielleicht vor einem Neustart des Servers fertig geworden
            ergebnis = self._dauerhaft("holen", aid)
            if ergebnis is None:
                raise KeyError(aid)
            return {"id": aid, "status": "fertig", "text": "Fertig", "fortschritt": 1.0, "ergebnis": ergebnis}
        antwort = {k: a[k] for k in ("id", "status", "text", "fortschritt")}
        if a["status"] == "wartet":
            with self.sperre:
                alle = list(self.liste.values())
            vor = sum(1 for b in alle if b["status"] in ("wartet", "laeuft") and b["erstellt"] < a["erstellt"])
            antwort["text"] = "Wartet …" if vor == 0 else f"Wartet ({vor} {'Auftrag' if vor == 1 else 'Aufträge'} vorher)"
            if not self.bereit.is_set():
                antwort["text"] = "Server startet, Erkennung wird geladen …"
        if a["status"] == "fertig":
            antwort["ergebnis"] = a["ergebnis"]
        return antwort


AUFTRAEGE = Auftraege()
ABLAGE = None
ABLAGE_SPERRE = threading.Lock()


def ablage():
    """Bibliothek beim ersten Gebrauch öffnen (genau einmal, auch bei gleichzeitigen Anfragen –
    zwei Exemplare mit eigenem Inhaltsverzeichnis würden sich gegenseitig überschreiben)."""
    global ABLAGE
    with ABLAGE_SPERRE:
        if ABLAGE is None:
            try:
                ABLAGE = ablage_modul.ablage_aus_umgebung()
            except Exception as fehler:
                raise HTTPException(503, f"Bibliothek nicht erreichbar: {fehler}")
        return ABLAGE


def _datei_lesen(pfad: str) -> bytes:
    with open(pfad, "rb") as f:
        return f.read()


def _bildtyp(daten: bytes) -> str:
    return "image/jpeg" if daten[:3] == b"\xff\xd8\xff" else "image/png"


async def _seiten_lesen(seiten: list[UploadFile], nur_png: bool = False) -> list[bytes]:
    """Hochgeladene Seiten lesen; höchstens MAX_BYTES je Seite (nicht erst alles in den Speicher)."""
    if not seiten or len(seiten) > MAX_SEITEN:
        raise HTTPException(400, f"Bitte 1 bis {MAX_SEITEN} Seiten schicken")
    daten = []
    for s in seiten:
        inhalt = await s.read(MAX_BYTES + 1)
        if len(inhalt) > MAX_BYTES:
            raise HTTPException(413, "Eine Seite ist zu groß")
        png = inhalt[:8] == b"\x89PNG\r\n\x1a\n"
        if not (png or (not nur_png and inhalt[:3] == b"\xff\xd8\xff")):
            raise HTTPException(400, "Bitte Seiten als PNG schicken" if nur_png else "Bitte Seiten als PNG oder JPEG schicken")
        daten.append(inhalt)
    return daten


# ------------------------------------------------------------------------------------------------
# Schnittstelle
# ------------------------------------------------------------------------------------------------
@app.get("/api/status")
def status(warten: float = 0):
    """warten: bis zu so viele Sekunden auf „bereit“ warten. Solange eine Anfrage offen ist, rechnet Cloud Run
    mit voller Rechenleistung – so lädt die Erkennung beim Start nicht gedrosselt."""
    if warten > 0:
        AUFTRAEGE.bereit.wait(timeout=min(warten, LANG_WARTEN))
    return {"version": VERSION, "bereit": AUFTRAEGE.bereit.is_set(), "startfehler": AUFTRAEGE.startfehler,
            "kennwort": bool(KENNWORT)}


@app.post("/api/anmelden")
def anmelden(request: Request):
    pruefen(request)
    return {"ok": True}


@app.get("/api/wach")
def wach(request: Request, warten: float = 0):
    """Nur für den Server selbst (siehe Auftraege._wachhalten): bleibt offen, solange die Erkennung läuft."""
    if not hmac.compare_digest(request.headers.get("x-wach", "").encode("utf-8"), WACH_SCHLUESSEL.encode("utf-8")):
        raise HTTPException(404)
    ende = time.time() + min(max(warten, 0), LANG_WARTEN)
    while AUFTRAEGE.offen() and time.time() < ende:
        time.sleep(0.25)
    return {"offen": AUFTRAEGE.offen()}


@app.post("/api/lesen")
async def lesen(request: Request, seiten: list[UploadFile] = File(...), titel: str = Form(""), stimme: str = Form(""),
                auftrag: str = Form("")):
    """auftrag: von der App vergebene Kennung (12 bis 32 Zeichen 0–9, a–f), siehe Auftraege.neu."""
    pruefen(request)
    if auftrag and not re.fullmatch("[0-9a-f]{12,32}", auftrag):
        raise HTTPException(400, "Ungültige Auftragsnummer")
    daten = await _seiten_lesen(seiten)
    aid = AUFTRAEGE.neu(daten, titel[:200], stimme[:200], auftrag)
    return {"auftrag": aid}


@app.get("/api/auftrag/{aid}")
def auftrag(aid: str, request: Request, warten: float = 0):
    """warten: bis zu so viele Sekunden warten, bis sich am Auftrag etwas ändert (Fortschritt, fertig).
    Die App fragt so ohne Pause nach; bei Cloud Run läuft die Erkennung nur mit voller Kraft, solange
    eine Anfrage offen ist."""
    pruefen(request)
    try:
        info = AUFTRAEGE.info(aid)
        ende = time.time() + min(max(warten, 0), LANG_WARTEN)
        while info["status"] in ("wartet", "laeuft") and time.time() < ende:
            time.sleep(0.25)
            neu = AUFTRAEGE.info(aid)
            if neu != info:
                return neu
        return info
    except KeyError:
        raise HTTPException(404, "Auftrag nicht gefunden (abgelaufen oder Server neu gestartet)")


@app.delete("/api/auftrag/{aid}")
def auftrag_abbrechen(aid: str, request: Request):
    pruefen(request)
    AUFTRAEGE.abbrechen(aid)
    return {"ok": True}


@app.get("/api/auftrag/{aid}/seite/{k}")
def auftrag_seite(aid: str, k: int, request: Request):
    pruefen(request)
    a = AUFTRAEGE.liste.get(aid)
    if a is None or not 0 <= k < len(a["seiten"]):
        raise HTTPException(404, "Seite nicht gefunden")
    try:
        daten = _datei_lesen(a["seiten"][k])
    except OSError:                                 # gerade abgelaufen und aufgeräumt
        raise HTTPException(404, "Seite nicht gefunden")
    return Response(daten, media_type=_bildtyp(daten))


class SatzAnfrage(BaseModel):
    musicxml: str
    transponieren: str = ""
    dateiname: str = "Noten"


@app.post("/api/pdf")
def pdf(anfrage: SatzAnfrage, request: Request):
    pruefen(request)
    import satz
    if anfrage.transponieren and not all(c in "+-PMmAd0123456789" for c in anfrage.transponieren):
        raise HTTPException(400, "Ungültiges Intervall")
    try:
        daten = satz.pdf_erzeugen(anfrage.musicxml, anfrage.transponieren)
    except ValueError as fehler:
        raise HTTPException(400, str(fehler))
    name = "".join(c for c in anfrage.dateiname if c.isalnum() or c in " -_.")[:80].strip() or "Noten"
    # Kopfzeilen dürfen nur Latin-1 enthalten: einfacher Name als Ersatz, echter Name nach RFC 5987
    einfach = "".join(c if c.isascii() else "_" for c in name)
    kopf = f'attachment; filename="{einfach}.pdf"; filename*=UTF-8\'\'{urllib.parse.quote(name + ".pdf")}'
    return Response(daten, media_type="application/pdf", headers={"Content-Disposition": kopf})


@app.get("/api/bibliothek")
def bibliothek(request: Request):
    pruefen(request)
    return ablage().liste()


class Stueck(BaseModel):
    titel: str
    stimme: str = ""
    instrument: str = ""
    komponist: str = ""
    notiz: str = ""
    musicxml: str
    auftrag: str = ""
    unsicher: int = 0
    korrigiert: int = 0
    takte: list = []
    stand: str = ""                                 # „geaendert“ der Fassung, die der Nutzer bearbeitet hat


@app.post("/api/bibliothek")
def speichern(stueck: Stueck, request: Request, sid: str | None = None):
    pruefen(request)
    if len(stueck.musicxml) > 5_000_000:
        raise HTTPException(413, "Stück zu groß")
    seiten = None
    if stueck.auftrag:
        a = AUFTRAEGE.liste.get(stueck.auftrag)
        try:
            seiten = [_datei_lesen(pfad) for pfad in a["seiten"]] if a is not None else None
        except OSError:                             # gerade abgelaufen und aufgeräumt: die App reicht sie nach
            seiten = None
    meta = stueck.model_dump(exclude={"musicxml", "auftrag", "takte", "stand"})
    if seiten is not None:
        meta["seiten"] = len(seiten)
    try:
        eintrag = ablage().speichern(meta, stueck.musicxml, seiten, sid, takte=stueck.takte, stand=stueck.stand)
    except KeyError:
        raise HTTPException(404, "Stück nicht gefunden")
    except ablage_modul.Veraltet:
        raise HTTPException(409, "Das Stück hat inzwischen jemand anderes geändert – deine Fassung ist nicht gespeichert.")
    return {"id": eintrag["id"], "bilder": seiten is not None, "eintrag": eintrag}


@app.post("/api/bibliothek/{sid}/seiten")
async def stueck_seiten(sid: str, request: Request, seiten: list[UploadFile] = File(...)):
    """Seitenbilder nachreichen (falls der Erkennungsauftrag auf dem Server schon abgelaufen war)."""
    pruefen(request)
    daten = await _seiten_lesen(seiten, nur_png=True)
    try:
        eintrag = ablage().speichern({"seiten": len(daten)}, None, daten, sid)
    except KeyError:
        raise HTTPException(404, "Stück nicht gefunden")
    return {"ok": True, "eintrag": eintrag}


@app.get("/api/bibliothek/{sid}")
def stueck_laden(sid: str, request: Request):
    pruefen(request)
    try:
        meta, musicxml = ablage().laden(sid)
        takte = ablage().takte(sid)
    except KeyError:
        raise HTTPException(404, "Stück nicht gefunden")
    return {"meta": meta, "musicxml": musicxml, "takte": takte}


@app.get("/api/bibliothek/{sid}/seite/{k}")
def stueck_seite(sid: str, k: int, request: Request):
    pruefen(request)
    try:
        daten = ablage().seite(sid, k)
    except KeyError:
        raise HTTPException(404, "Seite nicht gefunden")
    return Response(daten, media_type=_bildtyp(daten))


@app.delete("/api/bibliothek/{sid}")
def stueck_loeschen(sid: str, request: Request):
    pruefen(request)
    try:
        ablage().loeschen(sid)
    except KeyError:
        raise HTTPException(404, "Stück nicht gefunden")
    return {"ok": True}


@app.get("/api/papierkorb")
def papierkorb(request: Request):
    pruefen(request)
    return ablage().papierkorb()


@app.post("/api/bibliothek/{sid}/zurueckholen")
def stueck_zurueckholen(sid: str, request: Request):
    pruefen(request)
    try:
        return {"ok": True, "eintrag": ablage().zurueckholen(sid)}
    except KeyError:
        raise HTTPException(404, "Das Stück ist nicht mehr im Papierkorb")


@app.get("/")
def start():
    return JSONResponse({"dienst": "Noten-Scanner Server", "version": VERSION,
                         "hinweis": "Die App findest du unter der GitHub-Pages-Adresse des Vereins."})
