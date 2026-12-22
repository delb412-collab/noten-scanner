"""Die Versionsnummer der Handy-App entscheidet, ob installierte Handys eine neue Fassung holen."""
import importlib.util
from pathlib import Path

BAUEN = Path(__file__).resolve().parents[1] / "app" / "bauen.py"


def _bauen():
    plan = importlib.util.spec_from_file_location("bauen", BAUEN)
    modul = importlib.util.module_from_spec(plan)
    plan.loader.exec_module(modul)
    return modul


def test_neue_server_adresse_ist_eine_neue_fassung(monkeypatch):
    bauen = _bauen()
    monkeypatch.delenv("SERVER_ADRESSE", raising=False)
    ohne = bauen.version()
    assert ohne == bauen.version()                       # gleicher Stand, gleiche Nummer: niemand lädt umsonst neu
    monkeypatch.setenv("SERVER_ADRESSE", "https://noten-scanner-1.europe-west1.run.app")
    assert bauen.version() != ohne


def test_geaenderte_datei_ist_eine_neue_fassung(monkeypatch, tmp_path):
    bauen = _bauen()
    for datei in bauen.QUELLE.iterdir():
        (tmp_path / datei.name).write_bytes(datei.read_bytes())
    vorher = bauen.version()
    monkeypatch.setattr(bauen, "QUELLE", tmp_path)
    assert bauen.version() == vorher
    (tmp_path / "app.css").write_text("/* anders */")
    assert bauen.version() != vorher
