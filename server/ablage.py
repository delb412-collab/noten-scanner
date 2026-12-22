"""Vereins-Bibliothek: Stücke (Metadaten, MusicXML, Seitenbilder) dauerhaft ablegen.

LokaleAblage: ein Ordner – bei Google Cloud Run ein eingebundener Cloud-Storage-Eimer, sonst die Platte
des eigenen Rechners. HFAblage: privates Dataset-Repository bei Hugging Face (für einen Space, dessen
Platte bei jedem Neustart leer ist). Beide haben dieselbe Schnittstelle.
"""
from __future__ import annotations

import json
import os
import threading
import time
import uuid

ERGEBNIS_AUFHEBEN = 3 * 24 * 3600           # fertige Erkennungen, die noch nicht abgeholt sind: 3 Tage
PAPIERKORB_TAGE = 30                        # so lange lässt sich ein gelöschtes Stück zurückholen
ZEITFORMAT = "%Y-%m-%d %H:%M:%S"
ERLAUBTE_FELDER = ("titel", "stimme", "instrument", "komponist", "notiz", "seiten", "unsicher", "korrigiert")


def _meta_saeubern(meta: dict) -> dict:
    sauber = {k: meta[k] for k in ERLAUBTE_FELDER if k in meta}
    for k in ("titel", "stimme", "instrument", "komponist", "notiz"):
        if k in sauber:
            sauber[k] = str(sauber[k])[:200]
    return sauber


class Veraltet(Exception):
    """Jemand anderes hat das Stück gespeichert, seit es geladen wurde."""


class Ablage:
    def _index(self) -> dict: ...                   # Inhaltsverzeichnis: Kennung -> Eintrag, auch der gelöschten Stücke
    def laden(self, sid: str) -> tuple[dict, str]: ...
    def seite(self, sid: str, k: int) -> bytes: ...

    def liste(self) -> list[dict]:
        return sorted((m for m in self._index().values() if not m.get("geloescht")),
                      key=lambda m: m.get("geaendert", ""), reverse=True)

    def papierkorb(self) -> list[dict]:
        frist = self._frist()
        return sorted((m for m in self._index().values() if m.get("geloescht", "") > frist),
                      key=lambda m: m["geloescht"], reverse=True)

    def speichern(self, meta: dict, musicxml: str | None, seiten: list[bytes] | None, sid: str | None = None,
                  takte: list | None = None, stand: str = "") -> dict:
        """Rückgabe: der Eintrag in der Liste. Was None ist, bleibt beim vorhandenen Stück, wie es ist. stand:
        „geaendert“ der Fassung, die der Nutzer bearbeitet hat – ist inzwischen eine andere gespeichert, kommt
        Veraltet (ohne Angabe wird überschrieben)."""

    def loeschen(self, sid: str) -> None:
        """In den Papierkorb legen. Was dort länger als PAPIERKORB_TAGE liegt, verschwindet dabei endgültig."""

    def zurueckholen(self, sid: str) -> dict: ...
    def takte(self, sid: str) -> list: ...

    # Fertige Erkennungen, bis die App sie abholt. Zugabe: Ohne diese Ablage gibt es sie nur im Speicher des Servers.
    def ergebnis_merken(self, aid: str, ergebnis: dict) -> None: ...
    def ergebnis_holen(self, aid: str) -> dict | None: ...
    def ergebnis_vergessen(self, aid: str) -> None: ...

    @staticmethod
    def _neue_id() -> str:
        return time.strftime("%Y%m%d") + "-" + uuid.uuid4().hex[:8]

    @staticmethod
    def _gueltig(sid: str) -> bool:
        return bool(sid) and all(c.isalnum() or c == "-" for c in sid) and len(sid) < 64

    @classmethod
    def _aus(cls, index: dict, sid: str, geloescht: bool = False) -> dict:
        """Eintrag eines Stücks (geloescht: eines Stücks im Papierkorb), sonst KeyError."""
        eintrag = index.get(sid) if cls._gueltig(sid) else None
        if eintrag is None or bool(eintrag.get("geloescht")) != geloescht:
            raise KeyError(sid)
        return eintrag

    @staticmethod
    def _frist() -> str:
        """Was bis zu diesem Zeitpunkt gelöscht wurde, ist abgelaufen."""
        return time.strftime(ZEITFORMAT, time.localtime(time.time() - PAPIERKORB_TAGE * 24 * 3600))

    @classmethod
    def _abgelaufen(cls, index: dict) -> list[str]:
        frist = cls._frist()
        return [sid for sid, m in index.items() if m.get("geloescht") and m["geloescht"] <= frist]


class LokaleAblage(Ablage):
    """Ordner mit index.json (Inhaltsverzeichnis) und stuecke/<id>/ (Noten, Seitenbilder, meta.json).

    Der Ordner kann ein eingebundener Google-Speicher sein (gcsfuse, bei Cloud Run). Jedes Stück trägt
    seine Angaben deshalb noch einmal bei sich: Fehlt das Inhaltsverzeichnis, ist es beschädigt oder
    hat ein zweiter Server es überschrieben, wird es beim Öffnen aus den Stücken ergänzt."""

    def __init__(self, ordner: str):
        self.ordner = ordner
        os.makedirs(os.path.join(ordner, "stuecke"), exist_ok=True)
        self.sperre = threading.Lock()
        self._abgleichen()

    def _index_pfad(self):
        return os.path.join(self.ordner, "index.json")

    def _index(self) -> dict:
        try:
            with open(self._index_pfad(), encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return {}

    def _index_schreiben(self, index: dict):
        inhalt = json.dumps(index, ensure_ascii=False, indent=1)
        tmp = self._index_pfad() + ".tmp"
        try:
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(inhalt)
            os.replace(tmp, self._index_pfad())
        except OSError:                                 # gcsfuse: Umbenennen kann scheitern. Direkt schreiben ist
            with open(self._index_pfad(), "w", encoding="utf-8") as f:     # dort sicher (neue Fassung erst am Ende)
                f.write(inhalt)
            try:
                os.remove(tmp)
            except OSError:
                pass

    def _abgleichen(self):
        """Stücke, die im Inhaltsverzeichnis fehlen, wieder eintragen. Es wird nur ergänzt, nie gestrichen,
        und nur die Ordnerliste angesehen (im Google-Speicher kostet jeder Zugriff Zeit)."""
        try:
            index, heil = self._index(), True
        except ValueError:                              # beschädigt: beiseitelegen und neu aufbauen
            index, heil = {}, False
            with open(self._index_pfad(), "rb") as f, open(self._index_pfad() + ".defekt", "wb") as g:
                g.write(f.read())
        neu = dict(index)
        for sid in sorted(os.listdir(os.path.join(self.ordner, "stuecke"))):
            if sid in neu or not self._gueltig(sid):
                continue
            ordner = os.path.join(self.ordner, "stuecke", sid)
            if not os.path.exists(os.path.join(ordner, "stueck.musicxml")):
                continue                                # nur halb gespeichert oder halb gelöscht
            try:
                with open(os.path.join(ordner, "meta.json"), encoding="utf-8") as f:
                    neu[sid] = {**json.load(f), "id": sid}
            except (OSError, ValueError):
                neu[sid] = {"titel": f"Wiedergefunden {sid}", "id": sid}
        self._ausleeren(neu)
        if neu != index or not heil:
            self._index_schreiben(neu)

    def laden(self, sid):
        eintrag = self._aus(self._index(), sid)
        try:
            with open(os.path.join(self.ordner, "stuecke", sid, "stueck.musicxml"), encoding="utf-8") as f:
                return eintrag, f.read()
        except FileNotFoundError:
            raise KeyError(sid)

    def seite(self, sid, k):
        if not self._gueltig(sid):
            raise KeyError(sid)
        pfad = os.path.join(self.ordner, "stuecke", sid, f"seite_{int(k)}.png")
        if not os.path.exists(pfad):
            raise KeyError(sid)
        with open(pfad, "rb") as f:
            return f.read()

    def takte(self, sid):
        if not self._gueltig(sid):
            raise KeyError(sid)
        try:
            with open(os.path.join(self.ordner, "stuecke", sid, "takte.json"), encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return []

    def speichern(self, meta, musicxml, seiten, sid=None, takte=None, stand=""):
        with self.sperre:
            index = self._index()
            if sid is not None and stand not in ("", self._aus(index, sid).get("geaendert")):
                raise Veraltet(sid)
            sid = sid or self._neue_id()
            ordner = os.path.join(self.ordner, "stuecke", sid)
            os.makedirs(ordner, exist_ok=True)
            if musicxml is not None:
                with open(os.path.join(ordner, "stueck.musicxml"), "w", encoding="utf-8") as f:
                    f.write(musicxml)
            if takte is not None:
                with open(os.path.join(ordner, "takte.json"), "w", encoding="utf-8") as f:
                    json.dump(takte, f, ensure_ascii=False)
            alt = index.get(sid, {})
            if seiten is not None:                      # erst die neuen Bilder schreiben, dann überzählige löschen
                for k, daten in enumerate(seiten):
                    with open(os.path.join(ordner, f"seite_{k}.png"), "wb") as f:
                        f.write(daten)
                behalten = {f"seite_{k}.png" for k in range(len(seiten))}
                for name in os.listdir(ordner):
                    if name.startswith("seite_") and name not in behalten:
                        os.remove(os.path.join(ordner, name))
            eintrag = {**alt, **_meta_saeubern(meta), "id": sid,
                       "erstellt": alt.get("erstellt", time.strftime(ZEITFORMAT)),
                       "geaendert": time.strftime(ZEITFORMAT)}
            if seiten is not None:
                eintrag["bilder"] = len(seiten)
            self._eintragen(index, eintrag)
            return eintrag

    def _eintragen(self, index, eintrag):
        """Angaben zum Stück ablegen: bei ihm selbst (siehe _abgleichen) und im Inhaltsverzeichnis."""
        with open(os.path.join(self.ordner, "stuecke", eintrag["id"], "meta.json"), "w", encoding="utf-8") as f:
            json.dump(eintrag, f, ensure_ascii=False, indent=1)
        index[eintrag["id"]] = eintrag
        self._index_schreiben(index)

    def loeschen(self, sid):
        with self.sperre:
            index = self._index()
            eintrag = {**self._aus(index, sid), "geloescht": time.strftime(ZEITFORMAT)}
            self._ausleeren(index)
            if os.path.isdir(os.path.join(self.ordner, "stuecke", sid)):
                self._eintragen(index, eintrag)
            else:                                       # der Ordner fehlt schon: nichts mehr zum Zurückholen
                del index[sid]
                self._index_schreiben(index)

    def zurueckholen(self, sid):
        with self.sperre:
            index = self._index()
            eintrag = {k: v for k, v in self._aus(index, sid, geloescht=True).items() if k != "geloescht"}
            self._eintragen(index, eintrag)
            return eintrag

    def _ausleeren(self, index):
        """Abgelaufene Stücke im Papierkorb endgültig löschen und aus index streichen."""
        for sid in self._abgelaufen(index):
            ordner = os.path.join(self.ordner, "stuecke", sid)
            try:
                if os.path.isdir(ordner):
                    for name in os.listdir(ordner):
                        os.remove(os.path.join(ordner, name))
                    os.rmdir(ordner)
                del index[sid]
            except OSError:                             # dann beim nächsten Mal
                pass

    def _ergebnis_pfad(self, aid):
        return os.path.join(self.ordner, "auftraege", aid + ".json") if self._gueltig(aid) else None

    def ergebnis_merken(self, aid, ergebnis):
        pfad = self._ergebnis_pfad(aid)
        if pfad is None:
            return
        os.makedirs(os.path.dirname(pfad), exist_ok=True)
        with open(pfad, "w", encoding="utf-8") as f:
            json.dump(ergebnis, f, ensure_ascii=False)
        for name in os.listdir(os.path.dirname(pfad)):              # nie abgeholte Ergebnisse
            alt = os.path.join(os.path.dirname(pfad), name)
            if time.time() - os.path.getmtime(alt) > ERGEBNIS_AUFHEBEN:
                os.remove(alt)

    def ergebnis_holen(self, aid):
        try:
            with open(self._ergebnis_pfad(aid) or "", encoding="utf-8") as f:
                return json.load(f)
        except (FileNotFoundError, ValueError):                     # ValueError: nur halb geschrieben
            return None

    def ergebnis_vergessen(self, aid):
        try:
            os.remove(self._ergebnis_pfad(aid) or "")
        except FileNotFoundError:
            pass


class HFAblage(Ablage):
    """Bibliothek in einem privaten Hugging-Face-Dataset. Das Inhaltsverzeichnis wird beim Start
    einmal geladen und danach im Speicher gehalten (nur dieser Server schreibt)."""

    def __init__(self, repo_id: str, token: str, cache: str = "/tmp/bibliothek"):
        from huggingface_hub import HfApi
        self.api = HfApi(token=token)
        self.repo = repo_id
        self.token = token
        self.cache = cache
        self.sperre = threading.Lock()
        os.makedirs(cache, exist_ok=True)
        self.api.create_repo(repo_id, repo_type="dataset", private=True, exist_ok=True)
        self.index = self._index_laden()

    def _datei(self, pfad: str) -> str:
        from huggingface_hub import hf_hub_download
        return hf_hub_download(self.repo, pfad, repo_type="dataset", token=self.token, cache_dir=self.cache)

    def _index_laden(self) -> dict:
        """Inhaltsverzeichnis laden. Nur wenn es noch keines gibt (neue Bibliothek), ist es leer –
        bei jedem anderen Fehler (Netz, Hugging Face nicht erreichbar) wird abgebrochen. Sonst würde
        das nächste Speichern ein fast leeres Verzeichnis schreiben und alle Stücke "vergessen"."""
        from huggingface_hub.errors import RemoteEntryNotFoundError
        try:
            pfad = self._datei("index.json")
        except RemoteEntryNotFoundError:               # nur "Datei gibt es (noch) nicht", nicht "offline"
            return {}
        with open(pfad, encoding="utf-8") as f:
            return json.load(f)

    def _index(self):
        return self.index

    def _vorhanden(self, pfad: str) -> str:
        """Datei aus der Bibliothek; fehlt sie dort, KeyError (-> 404 statt Serverfehler)."""
        from huggingface_hub.errors import RemoteEntryNotFoundError
        try:
            return self._datei(pfad)
        except RemoteEntryNotFoundError:
            raise KeyError(pfad)

    def laden(self, sid):
        eintrag = self._aus(self.index, sid)
        with open(self._vorhanden(f"stuecke/{sid}/stueck.musicxml"), encoding="utf-8") as f:
            return eintrag, f.read()

    def seite(self, sid, k):
        if not self._gueltig(sid) or sid not in self.index or int(k) < 0:
            raise KeyError(sid)
        with open(self._vorhanden(f"stuecke/{sid}/seite_{int(k)}.png"), "rb") as f:
            return f.read()

    def takte(self, sid):
        if not self._gueltig(sid) or sid not in self.index:
            raise KeyError(sid)
        try:
            with open(self._vorhanden(f"stuecke/{sid}/takte.json"), encoding="utf-8") as f:
                return json.load(f)
        except KeyError:                               # ältere Stücke ohne Taktbewertung
            return []

    def speichern(self, meta, musicxml, seiten, sid=None, takte=None, stand=""):
        from huggingface_hub import CommitOperationAdd, CommitOperationDelete
        with self.sperre:
            if sid is not None and stand not in ("", self._aus(self.index, sid).get("geaendert")):
                raise Veraltet(sid)
            sid = sid or self._neue_id()
            alt = self.index.get(sid, {})
            eintrag = {**alt, **_meta_saeubern(meta), "id": sid,
                       "erstellt": alt.get("erstellt", time.strftime(ZEITFORMAT)),
                       "geaendert": time.strftime(ZEITFORMAT)}
            ops = []
            if musicxml is not None:
                ops.append(CommitOperationAdd(f"stuecke/{sid}/stueck.musicxml", musicxml.encode("utf-8")))
            if takte is not None:
                ops.append(CommitOperationAdd(f"stuecke/{sid}/takte.json", json.dumps(takte, ensure_ascii=False).encode("utf-8")))
            if seiten is not None:
                for k in range(len(seiten), int(alt.get("bilder", 0))):
                    ops.append(CommitOperationDelete(f"stuecke/{sid}/seite_{k}.png"))
                for k, daten in enumerate(seiten):
                    ops.append(CommitOperationAdd(f"stuecke/{sid}/seite_{k}.png", daten))
                eintrag["bilder"] = len(seiten)
            self._sichern({**self.index, sid: eintrag}, ops, f"Stück {eintrag.get('titel', sid)} gespeichert")
            return eintrag

    def _sichern(self, neuer_index: dict, ops: list, meldung: str):
        """Änderungen und das neue Inhaltsverzeichnis in einem Zug hochladen."""
        from huggingface_hub import CommitOperationAdd
        ops = [*ops, CommitOperationAdd("index.json", json.dumps(neuer_index, ensure_ascii=False, indent=1).encode("utf-8"))]
        self.api.create_commit(self.repo, ops, commit_message=meldung, repo_type="dataset")
        self.index = neuer_index

    def loeschen(self, sid):
        from huggingface_hub import CommitOperationDelete
        with self.sperre:
            eintrag = {**self._aus(self.index, sid), "geloescht": time.strftime(ZEITFORMAT)}
            weg = self._abgelaufen(self.index)
            bleibt = {k: v for k, v in self.index.items() if k not in weg}
            self._sichern({**bleibt, sid: eintrag}, [CommitOperationDelete(f"stuecke/{k}/") for k in weg], f"Stück {sid} gelöscht")

    def zurueckholen(self, sid):
        with self.sperre:
            eintrag = {k: v for k, v in self._aus(self.index, sid, geloescht=True).items() if k != "geloescht"}
            self._sichern({**self.index, sid: eintrag}, [], f"Stück {sid} zurückgeholt")
            return eintrag


def ablage_aus_umgebung() -> Ablage:
    repo = os.environ.get("BIBLIOTHEK_REPO")
    token = os.environ.get("HF_TOKEN")
    if repo and token:
        return HFAblage(repo, token)
    return LokaleAblage(os.environ.get("BIBLIOTHEK_ORDNER", os.path.join(os.path.dirname(__file__), "bibliothek")))
