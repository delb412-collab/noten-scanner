#!/bin/sh
# Stellt den Inhalt des Server-Abbilds zusammen (für Google Cloud Run und Hugging Face Spaces;
# wird von den GitHub-Abläufen cloudrun.yml und server.yml genutzt).
# Aufruf: sh server/space_zusammenstellen.sh <zielordner>
set -e
ZIEL="${1:-space}"
rm -rf "$ZIEL"
mkdir -p "$ZIEL/notenleser" "$ZIEL/notenscanner"
cp server/app.py server/erkennung.py server/ablage.py server/satz.py server/aufwaermen.png \
   server/requirements.txt server/Dockerfile server/README.md "$ZIEL/"
cp notenleser/notenleser.py notenleser/bildpruefung.py notenleser/kerne.py "$ZIEL/notenleser/"
cp notenscanner/__init__.py notenscanner/verarbeitung.py notenscanner/linien.py notenscanner/seite.py "$ZIEL/notenscanner/"
echo "Space-Inhalt in $ZIEL zusammengestellt"
