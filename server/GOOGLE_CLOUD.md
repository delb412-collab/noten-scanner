# Vereins-Server bei Google Cloud Run

Die Handy-App liegt weiter kostenlos bei GitHub Pages. Der **Server** (Notenerkennung, PDF-Satz,
Vereins-Bibliothek) läuft bei **Google Cloud Run**. Er startet nur, wenn jemand ihn braucht, und
kostet in der Zeit dazwischen nichts. Nach dem Einrichten bringt GitHub jede Änderung am Server
von selbst zu Google.

## Was kostet das?

Google verlangt ein Rechnungskonto (Kreditkarte), aber für einen Verein reicht fast immer die
kostenlose Stufe:

| Teil | kostenlos pro Monat | Bedarf des Noten-Scanners |
|---|---|---|
| Cloud Run (Rechenzeit) | 180.000 vCPU-Sekunden, 360.000 GiB-Sekunden, 2 Mio. Anfragen | Der Server hat 2 Kerne und 4 GiB: Das reicht für rund **25 Stunden Rechenzeit im Monat**. Eine Seite braucht etwa eine halbe Minute. |
| Artifact Registry (Server-Abbild) | 0,5 GB | Ein Abbild ist ungefähr so groß. Die zwei neuesten werden behalten, das kostet höchstens wenige Cent. |
| Cloud Storage (Bibliothek) | in Europa nicht kostenlos | etwa 2 Cent je GB und Monat; eine Vereins-Bibliothek bleibt weit unter 1 GB |

Gerechnet wird nur, solange eine Anfrage läuft. Das Einrichtungsskript legt außerdem eine
**Kostenwarnung** an: Google schickt eine E-Mail, wenn in einem Monat 1 bzw. 2 (Euro, oder die
Währung eures Rechnungskontos) erreicht sind. Das ist nur eine Warnung, abgeschaltet wird dabei
nichts.

Preise: <https://cloud.google.com/run/pricing>, kostenlose Stufen:
<https://cloud.google.com/free/docs/free-cloud-features>

## Einrichten (einmalig, etwa 30 Minuten)

### 1. Projekt anlegen

1. <https://console.cloud.google.com> öffnen und mit dem Google-Konto anmelden (beim ersten Mal
   den Nutzungsbedingungen zustimmen).
2. Oben links auf die Projektauswahl klicken → **Neues Projekt** → Name z. B. `noten-scanner` →
   **Erstellen**. Danach das neue Projekt oben auswählen.

### 2. Rechnungskonto verknüpfen

Menü ☰ → **Abrechnung** → Rechnungskonto anlegen bzw. verknüpfen und Kreditkarte hinterlegen.
Neue Konten bekommen meist ein Startguthaben für 90 Tage. Läuft es ab, muss das Konto einmal auf
ein **vollständiges Konto** umgestellt werden, sonst hält Google den Server an. Auch danach
kostet nur, was über der kostenlosen Stufe liegt.

### 3. Einrichtungsskript in der Cloud Shell starten

Oben rechts auf das Symbol **>_** („Cloud Shell aktivieren“) klicken. Unten öffnet sich eine
Befehlszeile. Dort eingeben (`NAME` = euer GitHub-Name):

```
git clone https://github.com/NAME/noten-scanner
bash noten-scanner/server/cloudrun_einrichten.sh
```

Fragt Google nach einer **Autorisierung**, auf „Autorisieren“ klicken. Das Skript braucht ein bis
zwei Minuten und richtet alles ein:
- eine Ablage für die Server-Abbilder
- den Bibliotheks-Speicher (nicht öffentlich)
- zwei Dienstkonten
- die Anmeldung aus GitHub (ohne gespeicherten Schlüssel, nur für den Zweig `main`)
- die Kostenwarnung

Am Ende zeigt es **zwei Werte** an. Das Skript darf man gefahrlos noch einmal starten, wenn
etwas schiefging.

### 4. Die zwei Werte bei GitHub eintragen

Im GitHub-Repository: **Settings → Secrets and variables → Actions** → Reiter **Variables** →
**New repository variable**, zweimal:

- `GCP_PROJEKT` = die Projekt-ID (z. B. `noten-scanner-123456`)
- `GCP_PROJEKTNUMMER` = die Projektnummer (nur Ziffern)

Das Secret `VEREIN_KENNWORT` (Reiter *Secrets*) bleibt, wie es ist. Fehlt es, jetzt anlegen.

### 5. Server zum ersten Mal bauen

**Actions** → links **„Server zu Google Cloud Run“** → **Run workflow** (Zweig `main`). Das dauert
beim ersten Mal etwa 15 Minuten. Am Ende baut GitHub die Handy-App von selbst neu, damit sie die
Adresse des Servers kennt. Der Server meldet sich danach im Browser unter
`https://noten-scanner-PROJEKTNUMMER.europe-west1.run.app/api/status` mit `"bereit": true`.

### 6. In der App

Jedes Mitglied gibt unter ⚙︎ nur das **Vereinskennwort** ein. Die Server-Adresse steht schon
drin, die App bringt sie mit. Danach auf **Verbindung testen** tippen.

Wer die App schon vorher auf dem Handy hatte, sieht zuerst noch die alte Fassung: App öffnen, einen
Moment warten, ganz schließen (nach oben wegwischen) und wieder öffnen. Spätere Fassungen meldet
die App selbst, dann genügt ein Tipp auf **„Jetzt laden“**.

## Gut zu wissen

- **Erster Aufruf nach einer Pause:** Der Server muss erst starten und die Erkennung laden. Das
  dauert etwa eine halbe bis eine Minute, danach geht es zügig.
- **Bibliothek:** Sie liegt im Speicher `PROJEKT-ID-bibliothek`. Unter Menü ☰ → Cloud Storage →
  Buckets kann man die Dateien ansehen und herunterladen.
- **Versehentlich gelöscht:** In der App unter Bibliothek → **Papierkorb** lässt sich ein Stück
  30 Tage lang zurückholen.
- **Kosten ansehen:** Menü ☰ → Abrechnung → Berichte.
- **Fehlersuche:** Menü ☰ → Cloud Run → `noten-scanner` → Logs.
- **Abschalten:** Menü ☰ → Cloud Run → `noten-scanner` → Löschen. Wer gar nichts mehr will, löscht
  das ganze Projekt (IAM & Verwaltung → Einstellungen → Beenden). Danach fallen keine Kosten mehr an.
- **Hugging Face:** wird nicht mehr gebraucht, weil Docker-Spaces dort nur noch mit Bezahl-Abo
  laufen. Sobald `GCP_PROJEKT` eingetragen ist, läuft der alte Ablauf nicht mehr. Wer aufräumen
  möchte, löscht bei GitHub die Variable `HF_SPACE` und das Secret `HF_TOKEN` und bei Hugging Face
  den Zugriffsschlüssel (Settings → Access Tokens).

## Wenn etwas nicht klappt

| Meldung im Ablauf bei GitHub | Abhilfe |
|---|---|
| Fehler bei „Bei Google anmelden“ | `GCP_PROJEKT` und `GCP_PROJEKTNUMMER` prüfen (die Nummer nur aus Ziffern). Den Ablauf aus dem Zweig `main` starten. Das Einrichtungsskript noch einmal laufen lassen. |
| `Permission denied` beim Hochladen oder Bereitstellen | Das Einrichtungsskript noch einmal laufen lassen. Rechte brauchen bei Google manchmal einige Minuten. |
| „Der Server wird nicht bereit“ | In der Google Cloud Console unter Cloud Run → `noten-scanner` → Logs nachsehen. |
| Die App meldet „Vereinskennwort stimmt nicht“ | Das Kennwort in der App muss dem Secret `VEREIN_KENNWORT` entsprechen. Nach einer Änderung des Secrets den Ablauf neu starten. |
| Die App meldet „Zu viele falsche Kennwörter“ | Nach 20 falschen Versuchen nimmt der Server von diesem Anschluss zehn Minuten lang nichts an, auch nicht mit dem richtigen Kennwort. Warten, dann noch einmal versuchen. |

## Technik (für Bastler)

- Cloud Run, Region `europe-west1`: 2 vCPU, 4 GiB, höchstens eine Instanz, ohne Anfrage keine.
  Die Rechenzeit läuft nur während Anfragen. Darum hält die App beim Warten auf ein Ergebnis eine
  Anfrage offen (Long-Polling). So rechnet die Erkennung im Hintergrund mit voller Kraft.
- Legt jemand das Handy weg, rechnet der Server weiter: Er hält während einer Erkennung zusätzlich
  eine Anfrage an seine eigene Adresse offen (`EIGENE_ADRESSE`). Damit ist Schluss, sobald nichts
  mehr läuft oder sich zehn Minuten nichts getan hat.
- Fertige Ergebnisse liegen drei Tage im Eimer unter `auftraege/`. Die App holt sie dort ab, auch
  wenn Google den Server inzwischen abgeschaltet hat.
- Die Bibliothek ist ein Cloud-Storage-Eimer, eingebunden als Ordner `/bibliothek` (Cloud Storage
  FUSE). Deshalb gibt es höchstens eine Instanz.
- GitHub meldet sich über Workload Identity Federation an. Google vertraut nur Läufen aus dem Zweig
  `main` dieses Repositorys, gespeicherte Schlüssel gibt es keine.
- Abläufe: `.github/workflows/cloudrun.yml` (Server), `pages.yml` (App). Einrichtung:
  `server/cloudrun_einrichten.sh`.
