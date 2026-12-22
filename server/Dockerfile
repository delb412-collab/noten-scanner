# Noten-Scanner Server (Docker, CPU) – für Google Cloud Run oder Hugging Face Spaces
FROM python:3.13-slim

# git holt homr, libcairo2 braucht der PDF-Satz (OpenCV ist die Fassung ohne Fenster und braucht nichts weiter)
RUN apt-get update \
 && apt-get install -y --no-install-recommends git libcairo2 \
 && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 user
WORKDIR /home/user/app

COPY requirements.txt .
# Modelle der Notenerkennung (ca. 150 MB) schon beim Bauen laden, damit der Start schnell geht
# (die Modelle der Texterkennung bringt das Paket rapidocr selbst mit)
RUN pip install --no-cache-dir -r requirements.txt && homr --init

COPY --chown=user . .
USER user
# ORT_DISABLE_TELEMETRY: onnxruntime schickt sonst Nutzungsdaten an Microsoft
# TZ: „geändert am …“ in der Bibliothek nach hiesiger Uhr
ENV HOME=/home/user PYTHONUNBUFFERED=1 OMP_NUM_THREADS=2 ORT_DISABLE_TELEMETRY=1 TZ=Europe/Berlin
EXPOSE 7860
# Cloud Run gibt den Port in PORT vor (8080), Hugging Face erwartet 7860
CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-7860}"]
