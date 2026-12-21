"""Gemeinsame Einstellungen der Server-Tests: Beim Laden von app.py keine Modelle im Hintergrund laden
(jedes Neuladen des Moduls startet sonst einen Aufwärm-Faden, der bis zum Ende der Tests rechnet)."""
import os

os.environ.setdefault("OHNE_AUFWAERMEN", "1")
