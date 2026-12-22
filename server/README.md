---
title: Noten-Scanner Server
emoji: 🎺
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
license: agpl-3.0
---

# Noten-Scanner – Server

Notenerkennung, Notensatz (PDF) und Vereins-Bibliothek für die Noten-Scanner-App.
Wird automatisch aus dem GitHub-Repository des Vereins aktualisiert (Ordner `server/`,
`notenleser/`, `notenscanner/`).

**Betrieb bei Google Cloud Run** (empfohlen): Anleitung in [GOOGLE_CLOUD.md](GOOGLE_CLOUD.md).
Dort setzt der GitHub-Ablauf `cloudrun.yml` die Umgebung selbst: `VEREIN_KENNWORT`,
`BIBLIOTHEK_ORDNER=/bibliothek` (Cloud-Storage-Eimer als Ordner), `ERLAUBTE_URSPRUENGE` und
`EIGENE_ADRESSE` (damit hält sich der Server während einer Erkennung selbst wach).

Gut zu wissen:
- Nach 20 falschen Kennwörtern in zehn Minuten ist für diesen Absender so lange Pause.
- Gelöschte Stücke bleiben 30 Tage im Papierkorb (`PAPIERKORB_TAGE` in `ablage.py`).
- Zeiten stehen in deutscher Zeit (`TZ` im `Dockerfile`).
- Der PDF-Satz bringt seine Schriften selbst mit (aus dem Paket Verovio), auf dem Rechner muss dafür
  nichts installiert sein außer Cairo.

**Betrieb als Hugging Face Space** (Docker-Spaces nur noch mit Bezahl-Abo) – Einstellungen im
Space (Settings → Variables and secrets):

| Name | Art | Bedeutung |
|---|---|---|
| `VEREIN_KENNWORT` | Secret | Kennwort, das die App mitschickt |
| `HF_TOKEN` | Secret | Zugriffsschlüssel (Schreiben) für die private Bibliothek |
| `BIBLIOTHEK_REPO` | Variable | z. B. `name/noten-bibliothek` (privates Dataset, wird angelegt) |
| `ERLAUBTE_URSPRUENGE` | Variable | Adresse der App, z. B. `https://name.github.io` |

Die Notenerkennung baut auf [homr](https://github.com/liebharc/homr) auf (AGPL-3.0); dieser
Server steht deshalb ebenfalls unter der AGPL-3.0.
