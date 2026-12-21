#!/usr/bin/env bash
# Richtet bei Google Cloud alles für den Server des Noten-Scanners ein – einmalig, in der Google
# Cloud Shell (Cloud Console, Symbol „>_“ oben rechts). Anleitung: server/GOOGLE_CLOUD.md
#
#   git clone https://github.com/NAME/noten-scanner
#   bash noten-scanner/server/cloudrun_einrichten.sh
#
# Wahlweise mit Angaben:  bash cloudrun_einrichten.sh NAME/noten-scanner [Region]
# (Standard-Region: europe-west1 in Belgien). Das Skript darf mehrmals laufen: Was schon da ist,
# bleibt, wie es ist. Es legt an:
#   - Ablage für die Server-Abbilder (Artifact Registry), alte Abbilder räumt Google selbst weg
#   - Speicher für die Vereins-Bibliothek (Cloud Storage, nicht öffentlich)
#   - zwei Dienstkonten: eines, unter dem der Server läuft, und eines für die Bereitstellung
#   - Anmeldung aus GitHub ohne Schlüssel (nur für den Zweig main des Repositorys)
#   - eine Kostenwarnung per E-Mail (Budget 2 im Monat, in der Währung des Rechnungskontos)
# shellcheck disable=SC1111  # deutsche Anführungszeichen sind hier Text
set -euo pipefail
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

REPO="${1:-}"
REGION="${2:-europe-west1}"
DIENST=noten-scanner

schritt() { printf '\n== %s\n' "$*"; }
abbruch() { printf '\nFEHLER: %s\n' "$*" >&2; exit 1; }
# Rechte für gerade angelegte Konten greifen bei Google oft erst nach einigen Sekunden
nochmal() {
  local i
  for i in 1 2 3 4 5; do
    "$@" >/dev/null 2>&1 && return 0
    echo "   (Google braucht noch einen Moment – Versuch $i, warte 10 Sekunden)"
    sleep 10
  done
  "$@" >/dev/null
}

# --- Repository und Projekt --------------------------------------------------------------------
if [ -z "$REPO" ]; then
  ADRESSE=$(git -C "$(dirname "$0")" config --get remote.origin.url 2>/dev/null || true)
  REPO=$(printf '%s' "$ADRESSE" | sed -E 's#^.*github\.com[:/]+##; s#\.git$##; s#/+$##')
fi
printf '%s' "$REPO" | grep -Eq '^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$' \
  || abbruch "GitHub-Repository unbekannt. Aufruf: bash $0 NAME/noten-scanner"
# genaue Schreibweise von GitHub holen (Google vergleicht sie Zeichen für Zeichen)
ECHT=$(curl -fsS "https://api.github.com/repos/$REPO" 2>/dev/null \
  | python3 -c 'import json, sys; print(json.load(sys.stdin)["full_name"])' 2>/dev/null || true)
[ -n "$ECHT" ] && REPO="$ECHT"

PROJEKT="${GOOGLE_CLOUD_PROJECT:-}"
[ -n "$PROJEKT" ] || PROJEKT=$(gcloud config get-value project 2>/dev/null || true)
[ -n "$PROJEKT" ] && [ "$PROJEKT" != "(unset)" ] \
  || abbruch "Kein Projekt gewählt. Oben in der Cloud Console das Projekt auswählen (oder: gcloud config set project PROJEKT-ID) und das Skript neu starten."
NUMMER=$(gcloud projects describe "$PROJEKT" --format='value(projectNumber)') \
  || abbruch "Projekt $PROJEKT nicht gefunden."
echo "Projekt: $PROJEKT (Nummer $NUMMER), Region: $REGION, GitHub: $REPO"

# --- Abrechnung --------------------------------------------------------------------------------
schritt "Abrechnung prüfen"
gcloud services enable cloudbilling.googleapis.com --project "$PROJEKT"
ABRECHNUNG=$(gcloud billing projects describe "$PROJEKT" --format='value(billingEnabled,billingAccountName.basename())')
AKTIV=$(printf '%s' "$ABRECHNUNG" | cut -f1)
KONTO=$(printf '%s' "$ABRECHNUNG" | cut -s -f2)
[ "$AKTIV" = "True" ] \
  || abbruch "Für das Projekt $PROJEKT ist noch kein Rechnungskonto verknüpft (Menü ☰ → Abrechnung). Ohne Rechnungskonto gibt es Cloud Run nicht – die kostenlose Stufe gilt trotzdem."
echo "Rechnungskonto verknüpft."

# --- Dienste -----------------------------------------------------------------------------------
schritt "Dienste einschalten (dauert etwa eine Minute)"
gcloud services enable run.googleapis.com artifactregistry.googleapis.com iam.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com storage.googleapis.com \
  cloudresourcemanager.googleapis.com billingbudgets.googleapis.com --project "$PROJEKT"

# --- Ablage für die Server-Abbilder ------------------------------------------------------------
schritt "Ablage für Server-Abbilder (Artifact Registry)"
if ! gcloud artifacts repositories describe "$DIENST" --location "$REGION" --project "$PROJEKT" >/dev/null 2>&1; then
  gcloud artifacts repositories create "$DIENST" --repository-format docker --location "$REGION" \
    --description "Server-Abbilder des Noten-Scanners" --project "$PROJEKT"
fi
# nur die zwei neuesten Abbilder behalten (sonst wächst der Speicher mit jeder Änderung)
REGELN=$(mktemp)
cat > "$REGELN" <<'JSON'
[{"name": "aeltere-loeschen", "action": {"type": "Delete"}, "condition": {"tagState": "any", "olderThan": "1d"}},
 {"name": "neueste-behalten", "action": {"type": "Keep"}, "mostRecentVersions": {"keepCount": 2}}]
JSON
gcloud artifacts repositories set-cleanup-policies "$DIENST" --location "$REGION" --project "$PROJEKT" \
  --policy "$REGELN" --no-dry-run >/dev/null
rm -f "$REGELN"

# --- Speicher für die Bibliothek ---------------------------------------------------------------
schritt "Speicher für die Vereins-Bibliothek (Cloud Storage)"
EIMER="$PROJEKT-bibliothek"
if ! gcloud storage buckets describe "gs://$EIMER" --project "$PROJEKT" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$EIMER" --location "$REGION" --project "$PROJEKT" \
    --uniform-bucket-level-access --public-access-prevention
fi

# --- Dienstkonten und Rechte -------------------------------------------------------------------
schritt "Dienstkonten"
SERVER_SA="noten-scanner-server@$PROJEKT.iam.gserviceaccount.com"
DEPLOY_SA="noten-scanner-deploy@$PROJEKT.iam.gserviceaccount.com"
konto() {
  gcloud iam service-accounts describe "$1@$PROJEKT.iam.gserviceaccount.com" --project "$PROJEKT" >/dev/null 2>&1 \
    || gcloud iam service-accounts create "$1" --display-name "$2" --project "$PROJEKT"
}
konto noten-scanner-server "Noten-Scanner: Server"
konto noten-scanner-deploy "Noten-Scanner: Bereitstellung aus GitHub"

schritt "Rechte vergeben"
# Server: Dateien im Bibliotheks-Speicher lesen und schreiben – sonst nichts
nochmal gcloud storage buckets add-iam-policy-binding "gs://$EIMER" --project "$PROJEKT" \
  --member "serviceAccount:$SERVER_SA" --role roles/storage.objectUser
# Bereitstellung: Abbilder hochladen, den Dienst ändern und ihn unter dem Server-Konto starten
nochmal gcloud artifacts repositories add-iam-policy-binding "$DIENST" --location "$REGION" --project "$PROJEKT" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/artifactregistry.writer
nochmal gcloud projects add-iam-policy-binding "$PROJEKT" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/run.admin --condition None
nochmal gcloud iam service-accounts add-iam-policy-binding "$SERVER_SA" --project "$PROJEKT" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/iam.serviceAccountUser

# --- Anmeldung aus GitHub ----------------------------------------------------------------------
schritt "Anmeldung aus GitHub ohne Schlüssel (Workload Identity Federation)"
if ! gcloud iam workload-identity-pools describe github --location global --project "$PROJEKT" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create github --location global --display-name "GitHub" --project "$PROJEKT"
fi
ZUORDNUNG="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref"
BEDINGUNG="assertion.repository == '$REPO' && assertion.ref == 'refs/heads/main'"
if gcloud iam workload-identity-pools providers describe github --location global \
     --workload-identity-pool github --project "$PROJEKT" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers update-oidc github --location global \
    --workload-identity-pool github --project "$PROJEKT" \
    --attribute-mapping "$ZUORDNUNG" --attribute-condition "$BEDINGUNG" >/dev/null
else
  gcloud iam workload-identity-pools providers create-oidc github --location global \
    --workload-identity-pool github --project "$PROJEKT" --display-name "GitHub Actions" \
    --issuer-uri "https://token.actions.githubusercontent.com" \
    --attribute-mapping "$ZUORDNUNG" --attribute-condition "$BEDINGUNG"
fi
nochmal gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" --project "$PROJEKT" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$NUMMER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"

# --- Kostenwarnung -----------------------------------------------------------------------------
schritt "Kostenwarnung per E-Mail"
if [ -n "$KONTO" ]; then
  if gcloud billing budgets list --billing-account "$KONTO" --format='value(displayName)' 2>/dev/null | grep -qx "Noten-Scanner"; then
    echo "Budget „Noten-Scanner“ gibt es schon."
  elif gcloud billing budgets create --billing-account "$KONTO" --display-name "Noten-Scanner" \
         --budget-amount 2 --threshold-rule percent=0.5 --threshold-rule percent=1.0 >/dev/null 2>&1; then
    echo "Budget angelegt: E-Mail, wenn im Monat 1 bzw. 2 (Währung des Rechnungskontos) erreicht sind."
    echo "(Nur eine Warnung – Google schaltet dabei nichts ab.)"
  else
    echo "Hinweis: Das Budget ließ sich nicht anlegen. Bitte von Hand: Menü ☰ → Abrechnung → Budgets und Benachrichtigungen."
  fi
fi

# --- Ergebnis ----------------------------------------------------------------------------------
cat <<TEXT

==================================================================================================
Fertig. Jetzt im GitHub-Repository $REPO unter
Settings → Secrets and variables → Actions → Reiter „Variables“ → „New repository variable“ eintragen:

  GCP_PROJEKT        =  $PROJEKT
  GCP_PROJEKTNUMMER  =  $NUMMER
TEXT
[ "$REGION" = "europe-west1" ] || echo "  GCP_REGION         =  $REGION"
cat <<TEXT

Danach unter Actions → „Server zu Google Cloud Run“ → „Run workflow“ starten (dauert etwa 15 Minuten).
Der Server ist dann erreichbar unter:  https://$DIENST-$NUMMER.$REGION.run.app
==================================================================================================
TEXT
