/* Noten-Scanner – Notenerkennung, Partitur-Ansicht, Korrektur, Abspielen, Transponieren, Bibliothek.
 * Die Erkennung läuft auf dem Vereins-Server (Google Cloud Run), alles andere im Browser.
 * Verwendet aus app.js: $, melden, fragen, herunterladen, worker, zustand, fertigeSeiten, VERSION. */
"use strict";

const Partitur = (() => {
  const P = {
    doc: null,              // MusicXML (DOM) – gelesen bzw. korrigiert, nicht transponiert
    takte: new Map(),       // Taktnummer -> {status, gruende, seite, box}
    bestaetigt: new Set(),  // vom Benutzer als richtig bestätigte Takte
    meta: { titel: "", stimme: "", instrument: "c", komponist: "" },
    quelle: null,           // {art: "scan"|"bibliothek", auftrag, id, stand (Änderungszeit in der Bibliothek)}
    marke: null,            // bei jedem Öffnen eine neue: Ist nach langem Warten noch dasselbe Stück offen?
    bilder: [],             // Seitenbilder (Blob) für die Original-Ausschnitte
    anzeige: { nach: null, oktave: 0, tempo: null },     // tempo: vom Nutzer gewählt, null = wie auf dem Blatt
    zoom: 40,
    rueckgaengig: [],
    geaendert: false,       // noch nicht in der Bibliothek gespeichert
    handarbeit: false,      // davon etwas, das der Nutzer selbst korrigiert oder bestätigt hat
  };
  let vrv = null;           // Verovio für die ganze Partitur
  let vrvTakt = null;       // Verovio für die Vorschau eines Takts
  const spieler = new Spieler();
  let editorTakt = null;
  let editorAuswahl = 0;
  let idZuTakt = new Map(); // Verovio-ID eines Takts -> Taktnummer

  /* ---------- Server ---------- */

  const VOREINGESTELLT = "__SERVER__";          // beim Bauen eingetragen (Vereins-Server bei Google Cloud Run)
  const HF = /\.hf\.space$/i;

  function server() {
    let adresse = "";
    let kennwort = "";
    try {
      adresse = (localStorage.getItem("server-adresse") || "").trim().replace(/\/+$/, "");
      kennwort = localStorage.getItem("server-kennwort") || "";
    } catch (_) { /* kein Speicher */ }
    // Umzug des Vereins-Servers: eine früher gemerkte Hugging-Face-Adresse gilt nicht mehr
    if (HF.test(adresse) && VOREINGESTELLT.startsWith("https://") && !HF.test(VOREINGESTELLT)) adresse = "";
    if (!adresse && VOREINGESTELLT.startsWith("https://")) adresse = VOREINGESTELLT;
    return { adresse, kennwort };
  }

  async function anfrage(pfad, optionen = {}) {
    const { adresse, kennwort } = server();
    if (!adresse) throw new Error("Bitte in den Einstellungen die Server-Adresse eintragen.");
    // prozentkodiert, denn Zeichen wie „€“ kann eine Kopfzeile sonst nicht übertragen
    const kopf = { ...(optionen.headers || {}), "X-Kennwort": encodeURIComponent(kennwort.trim()) };
    let antwort;
    try {
      antwort = await fetch(adresse + pfad, { ...optionen, headers: kopf });
    } catch (_) {
      throw new Error("Der Server ist nicht erreichbar. Internetverbindung und Server-Adresse prüfen.");
    }
    if (!antwort.ok) {
      let text = `Fehler ${antwort.status}`;
      try { text = (await antwort.json()).detail || text; } catch (_) { /* keine JSON-Antwort */ }
      if (antwort.status === 401) text = "Das Vereinskennwort stimmt nicht (Einstellungen).";
      const f = new Error(text);
      f.status = antwort.status;
      throw f;
    }
    return antwort;
  }

  async function json(pfad, optionen) {
    return (await anfrage(pfad, optionen)).json();
  }

  /** Wartet, bis der Server antwortet (ein schlafender Server braucht beim ersten Mal bis zu 1–2 Minuten).
   *  Die Abfrage wartet auf dem Server bis zu 20 s auf „bereit“ – solange sie offen ist, lädt Cloud Run
   *  die Erkennung mit voller Kraft. Bibliothek und PDF brauchen die Erkennung nicht (erkennung = false). */
  async function serverWecken(melde, abbrechen = () => false, erkennung = true) {
    const { adresse } = server();
    if (!adresse) throw new Error("Bitte in den Einstellungen die Server-Adresse eintragen.");
    const ende = Date.now() + 240000;
    let versuche = 0;
    while (Date.now() < ende && !abbrechen()) {
      const t0 = Date.now();
      try {
        const a = await fetch(adresse + "/api/status" + (erkennung ? "?warten=20" : ""), { cache: "no-store" });
        if (a.ok) {
          const s = await a.json();
          if (s.bereit || !erkennung) return s;
          melde("Server startet, Notenerkennung wird geladen …");
        } else {
          melde("Server wird geweckt … (beim ersten Mal 1–2 Minuten)");
        }
      } catch (_) {
        melde(versuche < 2 ? "Verbindung zum Server …" : "Server wird geweckt … (beim ersten Mal 1–2 Minuten)");
      }
      versuche++;
      const rest = 3000 - (Date.now() - t0);         // ältere Server warten nicht: dann wie früher alle 3 s
      if (rest > 0) await new Promise((r) => setTimeout(r, rest));
    }
    if (!abbrechen()) throw new Error("Der Server antwortet nicht. Bitte später noch einmal versuchen.");
  }

  /* ---------- Bildschirme ---------- */

  function zeigen(name) {
    if (name !== "#partitur") zeichnenFertig();
    for (const b of ["#start", "#partitur", "#bibliothek"]) $(b).classList.toggle("versteckt", b !== name);
    window.scrollTo(0, 0);
  }

  function zumStart() {
    bildschirm = null;
    zeigen("#start");
    letzteZeigen();
    laufZeigen();
  }

  /** Partitur-Bildschirm ohne Noten: Warten auf eine Erkennung oder ein Stück aus der Bibliothek (besitzer). */
  function warteseite(besitzer, titel) {
    bildschirm = besitzer;
    $("#partitur").classList.add("ohne-noten");
    $("#partitur-titel").textContent = titel;
    $("#partitur-noten").innerHTML = "";
    zeigen("#partitur");
  }

  const DAUER_HINWEIS = "Das dauert je Seite etwa eine halbe Minute. Du kannst die App solange verlassen – die Erkennung läuft auf dem Server weiter.";
  function fortschritt(text, an = true, detail = "", anteil = 0) {
    $("#partitur-fortschritt").classList.toggle("versteckt", !an);
    $("#partitur-fortschritt-balken").classList.toggle("versteckt", !anteil);
    $("#partitur-fortschritt-balken").value = anteil || 0;
    $("#partitur-fortschritt-text").textContent = text || "";
    $("#partitur-fortschritt-detail").textContent = an ? detail : "";
    $("#partitur").classList.toggle("laedt", an);       // solange keine leere Notenkarte
  }

  /* ---------- Verovio laden ---------- */

  let verovioVersprechen = null;
  function verovioLaden() {
    if (!verovioVersprechen) {
      verovioVersprechen = new Promise((fertig, fehler) => {
        const s = document.createElement("script");
        s.src = "verovio/verovio-toolkit-wasm.js?v=__VEROVIO__";
        s.onerror = () => { verovioVersprechen = null; fehler(new Error("Notensatz konnte nicht geladen werden (Internet?)")); };
        s.onload = () => {
          const bereit = () => {
            vrv = new verovio.toolkit();
            vrvTakt = new verovio.toolkit();
            fertig();
          };
          if (verovio.module.calledRun) bereit();
          else verovio.module.onRuntimeInitialized = bereit;
        };
        document.head.appendChild(s);
      });
    }
    return verovioVersprechen;
  }

  /* ---------- Erkennen (vom Scan) ---------- */

  async function pngVonSeite(seite) {
    return new Promise((fertig, fehler) => {
      const id = "png-" + seite.id + "-" + Date.now();
      warten.set(id, { fertig, fehler });
      worker.postMessage({ typ: "png", id, seite: seite.seite.slice(0) });
    });
  }
  const warten = new Map();

  /** Der Hintergrund-Worker wurde neu gestartet oder ist abgestürzt: offene Anfragen abbrechen. */
  function workerAbbruch() {
    for (const w of warten.values()) w.fehler(new Error("Die Seitenaufbereitung wurde unterbrochen – bitte noch einmal versuchen."));
    warten.clear();
  }

  function workerAntwort(n) {
    // von app.js aufgerufen
    const w = warten.get(n.id);
    if (!w) return false;
    warten.delete(n.id);
    if (n.typ === "png_fertig") w.fertig(new Blob([n.png], { type: "image/png" }));
    else w.fehler(new Error(n.text || "Fehler"));
    return true;
  }

  // Eine Erkennung gehört nicht zum Bildschirm: Sie läuft auf dem Server weiter, wenn man zurückgeht, das Handy
  // weglegt oder das iPhone die App beendet. Seitenbilder, Auftragsnummer und Ergebnis liegen deshalb auf dem
  // Gerät, bis die Noten geöffnet oder verworfen sind. Es gibt immer nur eine.
  let lauf = null;          // {id, seiten, name, bilder, gesendet, ergebnis, fehler, unterbrochen; dazu text, anteil, treibt}
  let bildschirm = null;    // wem der Partitur-Bildschirm gerade gehört: P, der Erkennung oder einem ladenden Stück

  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const neueNummer = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

  function laufSichern() {
    const l = lauf;
    return vorgang("meta", "readwrite", (s) => (l
      ? s.put({ id: l.id, seiten: l.seiten, name: l.name, bilder: l.bilder, gesendet: l.gesendet, ergebnis: l.ergebnis,
                fehler: l.fehler, unterbrochen: l.unterbrochen }, "erkennung")
      : s.delete("erkennung")));
  }

  /** Zwischenstand auf der Karte der Startseite und – falls sie gerade zu sehen ist – auf der Warteseite. */
  function laufZeigen() {
    const l = lauf;
    const karte = $("#erkennung");
    karte.classList.toggle("versteckt", !l);
    if (!l) return;
    const fertig = !!l.ergebnis && !l.fehler;
    const text = l.fehler || (l.text || "") + (l.anteil ? ` (${Math.round(l.anteil * 100)}\u00a0%)` : "");
    karte.classList.toggle("fehler", !!l.fehler);             // ohne Kreisel, siehe app.css
    karte.classList.toggle("fertig", fertig);
    $("#erkennung-titel").textContent = l.fehler ? "Erkennung unterbrochen" : fertig ? "Noten fertig erkannt" : "Noten werden erkannt";
    $("#erkennung-text").textContent = fertig ? l.name || ((l.ergebnis.vorschlag || {}).titel || "") : text;
    $("#knopf-erkennung").textContent = l.fehler ? "Weiter" : fertig ? "Öffnen" : "Ansehen";
    if (bildschirm !== l) return;
    fortschritt(l.fehler ? "" : text, !l.fehler, DAUER_HINWEIS, l.anteil);
    if (l.fehler) {
      const feld = $("#partitur-noten");
      feld.innerHTML = `<p class="hinweis fehler">${textSicher(l.fehler)}</p><button class="knopf gross" type="button">Noch einmal versuchen</button>`;
      feld.querySelector("button").addEventListener("click", laufAnsehen);
    }
  }

  function laufStand(l, text, anteil = 0) {
    if (lauf !== l) return;
    l.text = text;
    l.anteil = anteil;
    laufZeigen();
  }

  /** Warteseite zeigen; ein fertiges Ergebnis öffnen, eine unterbrochene Erkennung fortsetzen. */
  function laufAnsehen() {
    const l = lauf;
    if (!l) return;
    abspielStopp();
    warteseite(l, l.name || "Noten erkennen");
    l.fehler = "";
    laufZeigen();
    if (l.ergebnis) laufOeffnen(l);
    else laufTreiben(l);
  }

  async function erkennen() {
    const seiten = fertigeSeiten();
    if (!seiten.length) return;
    if (!server().adresse) {
      melden("Bitte zuerst den Vereins-Server eintragen.");
      einstellungenOeffnen();            // aus app.js
      return;
    }
    const kennung = JSON.stringify(seiten.map((s) => [s.id, s.einstellungenGenutzt]));
    if (lauf && lauf.seiten === kennung) {                    // läuft schon oder ist fertig: nicht noch einmal
      lauf.name = eigenerName();
      laufAnsehen();
      return;
    }
    if (!(await laufVerwerfen())) return;
    const l = lauf = { id: neueNummer(), seiten: kennung, name: eigenerName(), bilder: null, gesendet: 0, ergebnis: null, fehler: "" };
    l.treibt = true;                                          // erst die Seitenbilder, dann der Server
    laufAnsehen();
    laufStand(l, "Seiten werden vorbereitet …");
    try {
      const bilder = [];
      for (const s of seiten) bilder.push(await pngVonSeite(s));
      l.bilder = bilder;
    } catch (fehler) {
      if (lauf !== l) return;
      lauf = null;                                            // nichts zum Fortsetzen da
      laufZeigen();
      if (bildschirm === l) {
        fortschritt("", false);
        $("#partitur-noten").innerHTML = `<p class="hinweis fehler">${textSicher(fehler.message)}</p>`;
      } else melden(fehler.message);
      return;
    }
    l.treibt = false;
    if (lauf !== l) return;
    await laufSichern();
    laufTreiben(l);
  }

  async function laufSchicken(l) {
    await serverWecken((t) => laufStand(l, t), () => lauf !== l);
    if (lauf !== l) return;
    laufStand(l, "Seiten werden hochgeladen …");
    const daten = new FormData();
    l.bilder.forEach((b, k) => daten.append("seiten", b, `seite_${k + 1}.png`));
    daten.append("titel", l.name);                            // leer: der Server nimmt den Titel vom Blatt
    daten.append("stimme", "");
    daten.append("auftrag", l.id);
    l.gesendet++;
    await laufSichern();                                      // bricht es jetzt ab, wird erst nachgefragt, dann neu geschickt
    const { auftrag } = await json("/api/lesen", { method: "POST", body: daten });
    if (auftrag !== l.id) {                                   // älterer Server: vergibt die Nummer selbst
      l.id = auftrag;
      if (lauf === l) await laufSichern();
    }
  }

  /** Bringt eine Erkennung bis zum Ergebnis: schicken, nachfragen, Netzausfälle überstehen. Hat der Server den
   *  Auftrag vergessen (neu gestartet), bekommt er die Seiten noch einmal. */
  async function laufTreiben(l) {
    if (l.treibt || l.ergebnis) return;
    l.treibt = true;
    l.fehler = "";
    l.unterbrochen = false;
    laufStand(l, "Verbindung zum Server …");
    verovioLaden().catch(() => { /* nebenbei; beim Öffnen gibt es dann eine Meldung */ });
    let aussetzer = 0;
    let vorige = "";
    try {
      while (lauf === l && !l.ergebnis) {
        if (!l.gesendet) {
          await laufSchicken(l);
          continue;
        }
        // Der Server antwortet, sobald sich etwas tut (spätestens nach 20 s); ältere Server sofort – dann
        // wie früher alle 2 s fragen.
        const t0 = Date.now();
        let a;
        try {
          a = await json(`/api/auftrag/${l.id}?warten=20`);
          aussetzer = 0;
        } catch (f) {
          if (f.status === 404 && l.gesendet < 3) {
            await laufSchicken(l);
            continue;
          }
          const voruebergehend = !f.status || f.status === 429 || f.status >= 500;
          if (!voruebergehend || ++aussetzer > 15) throw f;   // etwa 30 s kein Netz
          laufStand(l, "Verbindung unterbrochen – neuer Versuch …");
          await pause(2000);
          continue;
        }
        if (a.status === "fehler") throw Object.assign(new Error(a.text), { status: 500, vonVorn: true });
        if (a.status === "fertig") {
          l.ergebnis = a.ergebnis;
          break;
        }
        const stand = JSON.stringify([a.status, a.text, a.fortschritt]);
        if (stand === vorige && Date.now() - t0 < 1000) await pause(2000);
        vorige = stand;
        laufStand(l, a.text, a.fortschritt);
      }
    } catch (f) {
      l.fehler = f.message;
      l.unterbrochen = !f.status;                             // kein Netz: geht von selbst weiter, siehe verbinden()
      if (f.vonVorn) l.id = neueNummer();
      if (f.vonVorn || f.status === 404) l.gesendet = 0;
    } finally {
      l.treibt = false;
    }
    if (lauf !== l) return;                                   // inzwischen verworfen
    await laufSichern();
    if (l.ergebnis && bildschirm === l) await laufOeffnen(l);
    else {
      laufZeigen();
      if (l.ergebnis) melden("Die Noten sind fertig erkannt.");
    }
  }

  async function laufOeffnen(l) {
    if (!(await ersetzenErlaubt())) {                         // die Noten bleiben auf der Startseite liegen
      zumStart();
      return;
    }
    try {
      laufStand(l, "Noten werden gesetzt …");
      await verovioLaden();
      if (lauf !== l || bildschirm !== l) { laufZeigen(); return; }
      // Titel, Stimme und Instrument stehen meist im Kopf der Seite: Der Server liest sie mit. Ein selbst
      // eingetippter Name geht vor.
      const v = l.ergebnis.vorschlag || {};
      const instrument = Instrumente.LISTE.some((i) => i.id === v.instrument) ? v.instrument : "b";
      oeffnen({
        musicxml: l.ergebnis.musicxml, takte: l.ergebnis.takte, bilder: l.bilder,
        meta: { titel: l.name || v.titel || "Neues Stück", stimme: v.stimme || "", instrument, komponist: "" },
        quelle: { art: "scan", auftrag: l.id },
      });
      P.geaendert = true;
      lauf = null;
      laufZeigen();
      const dieselben = l.seiten === JSON.stringify(fertigeSeiten().map((s) => [s.id, s.einstellungenGenutzt]));
      if (!l.name && v.titel && dieselben && !eigenerName()) {   // gleich zeigen, nicht erst nach dem Speichern
        $("#pdf-name").value = v.titel;
        $("#pdf-name").dispatchEvent(new Event("change"));
      }
      const gelesen = [!l.name && v.titel ? `„${v.titel}“` : "", v.stimme || ""].filter(Boolean).join(" – ");
      if (gelesen) melden(`Vom Blatt gelesen: ${gelesen}. Ändern kannst du das beim Speichern.`);
      await merken();
      await laufSichern();                                    // erst jetzt darf das Zwischenlager leer werden
    } catch (fehler) {
      l.fehler = fehler.message;
      laufZeigen();
    }
  }

  /** Erkennung abbrechen oder ihr ungeöffnetes Ergebnis wegwerfen (mit Rückfrage). false: doch nicht. */
  async function laufVerwerfen() {
    const l = lauf;
    if (!l) return true;
    if (!l.fehler && !(await (l.ergebnis ? fragen("Die fertig erkannten Noten sind noch nicht geöffnet. Trotzdem wegwerfen?", "Wegwerfen", "Behalten")
      : fragen("Die laufende Notenerkennung abbrechen?", "Erkennung abbrechen", "Weiterlaufen lassen")))) return false;
    if (lauf === l) {
      lauf = null;
      await laufSichern();
      laufZeigen();
    }
    if (l.gesendet) anfrage(`/api/auftrag/${l.id}`, { method: "DELETE" }).catch(() => { /* dann läuft sie eben zu Ende */ });
    return true;
  }

  /** Beim Start der App: eine Erkennung von vorhin wieder aufnehmen. */
  async function laufLaden() {
    const e = await vorgang("meta", "readonly", (s) => s.get("erkennung"));
    if (!e || !e.bilder || lauf) return;
    lauf = e;
    laufZeigen();
    if (!e.fehler || e.unterbrochen) laufTreiben(e);
  }

  /** Das Gerät merkt sich nur ein Stück. Steckt darin Handarbeit, die nicht in der Bibliothek ist, vorher fragen. */
  async function ersetzenErlaubt() {
    if (speicherVorgang) {                                    // geht das Speichern schief, gibt es die Korrekturen nur hier
      melden("Das vorige Stück wird noch gespeichert …");
      await speicherVorgang;
    }
    const e = P.doc ? P : await vorgang("meta", "readonly", (s) => s.get("partitur"));
    if (!e || !e.handarbeit) return true;
    return fragen(`In „${(e.meta && e.meta.titel) || "Ohne Titel"}“ sind Korrekturen, die noch nicht in der Bibliothek gespeichert sind. `
      + "Beim Öffnen des anderen Stücks gehen sie verloren. Trotzdem öffnen?", "Trotzdem öffnen");
  }

  /** Der Name, den der Nutzer selbst eingetippt hat – "" beim vorbelegten „Noten 10.11.2026“. */
  function eigenerName() {
    const name = $("#pdf-name").value.trim();
    return /^Noten \d{1,2}\.\d{1,2}\.\d{4}$/.test(name) ? "" : name;
  }

  function textSicher(t) {
    return String(t).replace(/[&<>"]/g, (z) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[z]));
  }

  /* ---------- Öffnen und Zeichnen ---------- */

  function oeffnen({ musicxml, takte, bilder, meta, quelle, bestaetigt, anzeige }) {
    abspielStopp();
    P.doc = NotenXML.laden(musicxml);
    P.marke = {};
    NotenXML.balkenSetzen(P.doc);
    NotenXML.vorzeichenSetzen(P.doc);
    NotenXML.spruengeAuszeichnen(P.doc);             // „D.C. al Fine“ als Text ohne Abspiel-Angabe (ältere Stücke)
    bilderVergessen();
    P.takte = new Map((takte || []).map((t) => [t.nr, t]));
    P.bestaetigt = new Set(bestaetigt || []);
    P.bilder = bilder || [];
    P.meta = { titel: "", stimme: "", instrument: "b", komponist: "", ...meta };
    P.quelle = quelle;
    P.anzeige = { nach: P.meta.instrument, oktave: "auto", tempo: null, ...anzeige };
    P.rueckgaengig = [];
    P.geaendert = false;
    P.handarbeit = false;
    kopfSetzen();
    stueckZeigen();
  }

  /** Titel, Stimme und Komponist in die Noten schreiben: Von dort kommen sie ins PDF und in andere Notenprogramme. */
  function kopfSetzen() {
    NotenXML.titelSetzen(P.doc, P.meta.titel, P.meta.stimme, P.meta.komponist);
  }

  function stueckZeigen() {
    bildschirm = P;
    $("#partitur-titel").textContent = P.meta.titel || "Partitur";
    fortschritt("", false);
    $("#partitur").classList.remove("ohne-noten");
    zeigen("#partitur");
    zeichnen();
  }

  /** MusicXML für die Anzeige: bei Bedarf mit anderem Schlüssel (Transposition in den Bassschlüssel). */
  function anzeigeText() {
    const u = umschrift();
    const quelle = Instrumente.finden(P.meta.instrument);
    const fremd = fuerWen();
    let doc = NotenXML.fuerVerovio(P.doc, fremd && "für " + fremd);     // Kopie nur, wenn etwas anzupassen ist
    if (u.schluessel[0] !== quelle.schluessel[0] || u.schluessel[1] !== quelle.schluessel[1]) {
      if (doc === P.doc) doc = P.doc.cloneNode(true);
      NotenXML.schluesselSetzen(doc, u.schluessel[0], u.schluessel[1]);
    }
    return NotenXML.alsText(doc);
  }

  /** Umgeschrieben für ein anderes Instrument? Dann dessen Name („Es-Stimme“); er steht auch auf dem gedruckten Blatt. */
  function fuerWen() {
    const nach = P.anzeige.nach || P.meta.instrument;
    return nach === P.meta.instrument ? "" : Instrumente.finden(nach).kurz;
  }

  function umschrift() {
    return Instrumente.umschreiben(P.meta.instrument, P.anzeige.nach || P.meta.instrument, oktaveFuerAnzeige());
  }

  function oktaveFuerAnzeige() {
    if (P.anzeige.oktave !== "auto") return Number(P.anzeige.oktave) || 0;
    const nach = P.anzeige.nach || P.meta.instrument;
    if (nach === P.meta.instrument) return 0;
    // Lage so wählen, dass die Noten im Mittel um die Mittellinie des neuen Systems liegen
    const midis = [];
    const basis = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    for (const p of P.doc.querySelectorAll("note > pitch")) {
      const st = p.querySelector("step"), ok = p.querySelector("octave"), al = p.querySelector("alter");
      if (st && ok) midis.push(12 * (Number(ok.textContent) + 1) + basis[st.textContent.trim()] + (al ? Number(al.textContent) : 0));
    }
    if (!midis.length) return 0;
    midis.sort((a, b) => a - b);
    const median = midis[Math.floor(midis.length / 2)];
    const verschiebung = Instrumente.umschreiben(P.meta.instrument, nach, 0).halbtoene;
    const k = Math.round((Instrumente.mittellinie(nach) - (median + verschiebung)) / 12);
    return Math.max(-2, Math.min(2, k));
  }

  let zeichnenUhr = 0;

  /** Nach dem Ändern einer Note: Der Takt selbst ist im Fenster sofort zu sehen; das ganze Notenbild (bei langen Stücken
   *  dauert es) folgt, sobald kurz nicht getippt wird. */
  function zeichnenBald() {
    clearTimeout(zeichnenUhr);
    zeichnenUhr = setTimeout(zeichnen, 300);
    $("#partitur-noten").setAttribute("aria-busy", "true");
  }

  /** Steht noch etwas aus, jetzt zeichnen – bevor jemand das Notenbild braucht (Blättern, Abspielen, anderer Bildschirm). */
  function zeichnenFertig() {
    if (zeichnenUhr) zeichnen();
  }

  function zeichnen() {
    clearTimeout(zeichnenUhr);
    zeichnenUhr = 0;
    $("#partitur-noten").removeAttribute("aria-busy");
    if (!vrv || !P.doc) return;
    const feld = $("#partitur-noten");
    const breite = Math.max(300, feld.clientWidth || 360);
    const u = umschrift();
    vrv.setOptions({
      pageWidth: Math.round(breite * 100 / P.zoom), pageHeight: 60000, scale: P.zoom, adjustPageHeight: true,
      breaks: "auto", footer: "none", header: "auto", svgViewBox: true, transpose: u.text,
      pageMarginLeft: 20, pageMarginRight: 20, pageMarginTop: 20, pageMarginBottom: 20,
      defaultBottomMargin: 1.5,                        // sonst sitzt die Note von „♩ = 126“ auf der obersten Linie
      expandNever: true,                               // die Abspielfolge bestimmt NotenXML.ablauf
    });
    vrv.resetXmlIdSeed(1);                             // gleiche Noten, gleiche Kennungen: Beim Abspielen läuft die
    vrv.loadData(anzeigeText());                       // Markierung nach dem Drehen des Handys weiter
    let svg = "";
    for (let i = 1; i <= vrv.getPageCount(); i++) svg += vrv.renderToSVG(i);
    feld.innerHTML = svg;
    ablaufZeigen();
    idZuTakt = new Map();
    for (const g of feld.querySelectorAll("g.measure")) {
      const n = Number(vrv.getElementAttr(g.id).n);
      idZuTakt.set(g.id, n);
    }
    const stueck = NotenXML.ueberblick(P.doc);
    markieren(stueck);
    pruefLeiste(stueck);
    const anders = P.anzeige.nach && P.anzeige.nach !== P.meta.instrument;
    $("#partitur-transposition").textContent = (u.text || anders)
      ? "Angezeigt für: " + Instrumente.finden(P.anzeige.nach || P.meta.instrument).kurz + (u.text && !anders ? " (Oktave verschoben)" : "")
      : "";
  }

  /** Unter den Noten steht, in welcher Reihenfolge gespielt wird – sobald es Wiederholungen oder
   *  Sprünge gibt. So sieht man, ob die Zeichen richtig verstanden wurden. */
  function ablaufZeigen() {
    const feld = $("#partitur-ablauf");
    let text = "";
    try {
      const bloecke = NotenXML.spielBloecke(P.doc);
      const folge = NotenXML.ablauf(P.doc, bloecke);
      if (folge.some((b, i) => b !== i) || folge.length !== bloecke.length) text = NotenXML.ablaufText(P.doc);
    } catch (_) { text = ""; }
    feld.textContent = text ? "Abspielfolge (Takte): " + (text.length > 260 ? text.slice(0, 260) + " …" : text) : "";
    feld.classList.toggle("versteckt", !text);
  }

  function markieren(stueck = NotenXML.ueberblick(P.doc)) {
    const feld = $("#partitur-noten");
    for (const r of feld.querySelectorAll("rect.takt-hinterlegung")) r.remove();
    for (const g of feld.querySelectorAll("g.measure")) {
      const n = idZuTakt.get(g.id);
      const t = P.takte.get(n);
      let art = null;
      if (!P.bestaetigt.has(n)) {
        if ((t && t.status === "unsicher") || !NotenXML.pruefen(P.doc, n, stueck).ok) art = "unsicher";
        else if (t && t.status === "korrigiert") art = "korrigiert";
      }
      g.classList.toggle("takt-unsicher", art === "unsicher");
      g.classList.toggle("takt-korrigiert", art === "korrigiert");
      if (!art) continue;
      bandSetzen(g, "takt-hinterlegung " + art);
    }
    rahmenSetzen();
  }

  function bandSetzen(g, klasse) {
    const band = taktBand(g);
    if (!band) return null;
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("class", klasse);
    rect.setAttribute("x", band.x);
    rect.setAttribute("y", band.y);
    rect.setAttribute("width", band.breite);
    rect.setAttribute("height", band.hoehe);
    rect.setAttribute("rx", band.rund);
    return g.insertBefore(rect, g.firstChild);
  }

  /** Den Takt, der im Fenster offen ist, in der Partitur umranden. */
  function rahmenSetzen() {
    const feld = $("#partitur-noten");
    for (const r of feld.querySelectorAll("rect.takt-rahmen")) r.remove();
    if (!$("#dialog-takt").open) return null;
    const g = Array.from(feld.querySelectorAll("g.measure")).find((x) => idZuTakt.get(x.id) === editorTakt);
    return g ? bandSetzen(g, "takt-rahmen") || g : null;
  }

  /** Den offenen Takt in den Streifen blättern, der zwischen Kopfzeile und Fenster frei bleibt. */
  function taktZeigen() {
    const r = rahmenSetzen();
    if (!r) return;
    const takt = r.getBoundingClientRect(), oben = $("#partitur .kopf").getBoundingClientRect().bottom, unten = $("#dialog-takt").getBoundingClientRect().top;
    if (takt.top >= oben && takt.bottom <= unten) return;
    window.scrollBy({ top: (takt.top + takt.bottom - oben - unten) / 2, behavior: "smooth" });
  }

  /** Band eines Takts für die farbige Hinterlegung: so breit wie die Notenlinien des Takts, oben und
   *  unten anderthalb Zwischenräume Rand – in jeder Zeile gleich hoch, ohne die Nachbarzeile zu berühren.
   *  (Die Umrandung des Taktinhalts taugt nicht: Bögen, Zahlen und hohe Noten machen sie riesig.) */
  function taktBand(g) {
    const staff = g.querySelector("g.staff");
    if (!staff) return null;
    const linien = Array.from(staff.children).filter((k) => k.tagName.toLowerCase() === "path");
    if (linien.length < 2) return null;
    let oben, unten;
    try { oben = linien[0].getBBox(); unten = linien[linien.length - 1].getBBox(); } catch (_) { return null; }
    const raum = Math.abs(unten.y - oben.y) / (linien.length - 1);
    if (!(raum > 0) || !(oben.width > 0)) return null;
    return { x: oben.x, breite: oben.width, y: Math.min(oben.y, unten.y) - 1.5 * raum,
             hoehe: Math.abs(unten.y - oben.y) + 3 * raum, rund: raum * 0.6 };
  }

  function offeneTakte(stueck = NotenXML.ueberblick(P.doc)) {
    const liste = [];
    for (const m of stueck.alle) {
      const n = Number(m.getAttribute("number"));
      if (P.bestaetigt.has(n)) continue;
      const t = P.takte.get(n);
      if ((t && t.status === "unsicher") || !NotenXML.pruefen(P.doc, n, stueck).ok) liste.push(n);
    }
    return liste;
  }

  function pruefLeiste(stueck) {
    const offen = offeneTakte(stueck);
    const leiste = $("#partitur-pruefen");
    leiste.classList.toggle("versteckt", !offen.length);
    $("#partitur-pruefen-text").textContent = offen.length === 1 ? "1 Takt bitte prüfen" : `${offen.length} Takte bitte prüfen`;
  }

  function zumNaechsten() {
    const offen = offeneTakte();
    if (!offen.length) return;
    const nach = offen.find((n) => editorTakt === null || n > editorTakt) ?? offen[0];
    taktOeffnen(nach);
  }

  /* ---------- Takt bearbeiten ---------- */

  function taktAusKlick(ereignis) {
    const g = ereignis.target.closest && ereignis.target.closest("g.measure");
    if (!g) return;
    if (spieler.laeuft) abspielen(idZuTakt.get(g.id));      // beim Abspielen: dort weiterspielen
    else taktOeffnen(idZuTakt.get(g.id));
  }

  function taktOeffnen(n) {
    if (n === undefined || n === null) return;
    zeichnenFertig();
    const d = $("#dialog-takt"), anderer = n !== editorTakt || !d.open;
    editorTakt = n;
    editorAuswahl = 0;
    editorZeichnen();
    if (!d.open) d.show();
    if (anderer) d.scrollTop = 0;                       // mit Original und Gelesenem anfangen, nicht bei den Knöpfen
    taktZeigen();
  }

  function editorZeichnen() {
    const n = editorTakt;
    const m = NotenXML.takt(P.doc, n);
    if (!m) return;
    const block = NotenXML.taktBlock(P.doc, n);
    const alleTakte = NotenXML.takte(P.doc);
    const bis = block && block.ende > block.start ? Number(alleTakte[block.ende].getAttribute("number")) : n;
    $("#takt-titel").textContent = bis !== n ? `Takt ${n}–${bis}` : "Takt " + n;
    const pausen = NotenXML.pausenLaenge(P.doc, n);
    $("#takt-pausen").classList.toggle("versteckt", !pausen);
    $("#takt-pausen-zahl").textContent = String(pausen || 1);
    $("#takt-pausen-wort").textContent = pausen === 1 ? "Takt" : "Takte";
    $("#takt-pausen-weniger").disabled = pausen <= 1;
    $("#takt-entfernen").disabled = alleTakte.length < 2 || (block && block.ende - block.start + 1 >= alleTakte.length);
    const texte = NotenXML.texte(P.doc, n).length;
    $("#takt-texte").textContent = texte ? `Text (${texte}) …` : "Text …";
    const pruefung = NotenXML.pruefen(P.doc, n);
    const info = P.takte.get(n);
    const zeilen = [];
    zeilen.push(`<li class="${pruefung.ok ? "gut" : "schlecht"}">${pruefung.ok ? "✓" : "✗"} ${textSicher(pruefung.text)}</li>`);
    for (const g of (info && info.gruende) || []) zeilen.push(`<li>${textSicher(g)}</li>`);
    if (P.bestaetigt.has(n)) zeilen.push(`<li class="gut">Von dir als richtig bestätigt</li>`);
    $("#takt-gruende").innerHTML = zeilen.join("");
    const noten = NotenXML.noten(m);
    if (editorAuswahl >= noten.length) editorAuswahl = Math.max(0, noten.length - 1);
    originalZeigen(info);
    taktVorschau(n);
    const leiste = $("#takt-noten");
    leiste.innerHTML = "";
    noten.forEach((x, i) => {
      const b = NotenXML.beschriftung(x);
      const knopf = document.createElement("button");
      knopf.type = "button";
      knopf.className = "notenchip" + (i === editorAuswahl ? " gewaehlt" : "") + (x.akkord ? " akkord" : "");
      knopf.innerHTML = `<span class="wert">${b.wert}</span><span class="name">${textSicher(b.name)}</span>` +
        (b.zeichen ? `<span class="art">${textSicher(b.zeichen)}</span>` : "");
      knopf.addEventListener("click", () => { editorAuswahl = i; editorZeichnen(); });
      leiste.appendChild(knopf);
    });
    const chip = leiste.children[editorAuswahl];
    if (chip) {                                         // gewählte Note in die Mitte der Leiste holen, wenn sie nicht zu sehen ist
      const c = chip.getBoundingClientRect(), l = leiste.getBoundingClientRect();
      if (c.left < l.left || c.right > l.right) leiste.scrollLeft += (c.left + c.right - l.left - l.right) / 2;
    }
    const gewaehlt = noten[editorAuswahl];
    for (const k of document.querySelectorAll("#takt-werkzeug [data-wert]")) {
      k.classList.toggle("an", !!gewaehlt && k.dataset.wert === gewaehlt.typ);
    }
    $("#takt-punkt").classList.toggle("an", !!gewaehlt && gewaehlt.punkte > 0);
    $("#takt-triole").classList.toggle("an", !!gewaehlt && gewaehlt.triole);
    $("#takt-kreuz").classList.toggle("an", !!gewaehlt && gewaehlt.kreuz);
    $("#takt-kreuz").disabled = !gewaehlt || gewaehlt.pause;
    $("#takt-pause small").textContent = gewaehlt && gewaehlt.pause ? "Note" : "Pause";
    $("#takt-pause").setAttribute("aria-label", gewaehlt && gewaehlt.pause ? "Pause in Note umwandeln" : "Note in Pause umwandeln");
    for (const k of document.querySelectorAll("#takt-hoch, #takt-runter, #takt-werkzeug [data-alter]")) {
      k.disabled = !gewaehlt || gewaehlt.pause;
    }
    for (const k of document.querySelectorAll("#takt-werkzeug [data-alter]")) {
      k.classList.toggle("an", !!gewaehlt && !gewaehlt.pause && Number(k.dataset.alter) === gewaehlt.alter);
    }
    const arten = gewaehlt ? NotenXML.artikulationen(NotenXML.akkordVon(gewaehlt.el)[0]) : [];
    for (const k of document.querySelectorAll("#takt-werkzeug [data-artikulation]")) {
      k.classList.toggle("an", arten.includes(k.dataset.artikulation));
      k.setAttribute("aria-pressed", arten.includes(k.dataset.artikulation) ? "true" : "false");
      k.disabled = !gewaehlt || (gewaehlt.pause && k.dataset.artikulation !== "fermata");
    }
    const b = gewaehlt && !gewaehlt.pause ? NotenXML.boegenBei(P.doc, gewaehlt.el) : null;
    for (const [id, an, geht] of [["#takt-halten", b && b.halten, b && b.haltenGeht], ["#takt-binden", b && b.binden, b && b.bindenGeht],
                                  ["#takt-vorschlag", gewaehlt && gewaehlt.vorschlag, b && b.vorschlagGeht]]) {
      $(id).classList.toggle("an", !!an);
      $(id).setAttribute("aria-pressed", String(!!an));
      $(id).disabled = !geht;
    }
    const bogen = b && b.binden;
    $("#takt-bogen").classList.toggle("versteckt", !bogen);
    if (bogen) {
      const wo = bogen.von === bogen.bis ? "" : bogen.von < n ? ` (ab Takt ${bogen.von})` : ` (bis Takt ${bogen.bis})`;
      $("#takt-bogen-text").textContent = `Bogen über ${bogen.noten} Noten${wo}`;
      $("#takt-bogen-kuerzer").disabled = !bogen.kuerzer;
      $("#takt-bogen-laenger").disabled = !bogen.laenger;
    }
    $("#takt-rueckgaengig").disabled = !P.rueckgaengig.length;
  }

  /** Position eines Takts im Notenbild (1, 2, …). Verovio wählt Takte nach Position aus, nicht nach
   *  Nummer – und eine Mehrtaktpause ist dort nur ein Takt. Liegt n in einer Mehrtaktpause, zählt sie. */
  function taktPosition(n) {
    const alle = Array.from($("#partitur-noten").querySelectorAll("g.measure"));
    let pos = 0;
    alle.forEach((g, i) => { if (idZuTakt.get(g.id) <= n) pos = i + 1; });
    return Math.max(1, pos);
  }

  function taktVorschau(n) {
    if (!vrvTakt) return;
    vrvTakt.setOptions({ pageWidth: 2400, adjustPageHeight: true, adjustPageWidth: true, scale: 60, footer: "none",
                         header: "none", svgViewBox: true, transpose: umschrift().text, pageMarginTop: 10,
                         pageMarginBottom: 10, pageMarginLeft: 10, pageMarginRight: 10, defaultBottomMargin: 1.5 });
    const pos = taktPosition(n);
    vrvTakt.select({ measureRange: `${pos}-${pos}` });
    vrvTakt.loadData(anzeigeText());
    $("#takt-vorschau").innerHTML = vrvTakt.renderToSVG(1);
    const kopf = vorschauNoten()[editorAuswahl];
    if (kopf) kopf.classList.add("gewaehlt");
  }

  /** Noten und Pausen im Bild „Gelesen“, in derselben Reihenfolge wie in der Notenleiste; leer, wenn sie sich nicht zuordnen
   *  lassen (Mehrtaktpause, Wiederholungstakt). */
  function vorschauNoten() {
    const kopf = Array.from($("#takt-vorschau").querySelectorAll("g.note, g.rest, g.mRest")), m = NotenXML.takt(P.doc, editorTakt);
    return m && NotenXML.noten(m).length === kopf.length ? kopf : [];
  }

  /** Note im Bild antippen: Gewählt wird die nächste am Finger; seitlich zählt der Abstand mehr als in der Höhe. */
  function noteAusBild(ereignis) {
    let beste = -1, kleinster = Infinity;
    vorschauNoten().forEach((g, i) => {
      const r = (g.querySelector("g.notehead") || g).getBoundingClientRect();
      const abstand = Math.hypot(ereignis.clientX - (r.left + r.right) / 2, 0.4 * (ereignis.clientY - (r.top + r.bottom) / 2));
      if (abstand < kleinster) { kleinster = abstand; beste = i; }
    });
    if (beste < 0 || beste === editorAuswahl) return;
    editorAuswahl = beste;
    editorZeichnen();
  }

  let ausschnittNr = 0;
  /** Ausschnitt ohne die weißen Zeilen oben und unten: [y0, y1]. So bleibt im Fenster mehr Platz für die Knöpfe. */
  function ohneRand(bild, [x0, y0, x1, y1]) {
    const b = 360, f = b / (x1 - x0), h = Math.max(1, Math.round((y1 - y0) * f));
    const klein = document.createElement("canvas");
    klein.width = b;
    klein.height = h;
    const c = klein.getContext("2d", { willReadFrequently: true });
    c.fillStyle = "#fff";
    c.fillRect(0, 0, b, h);
    c.drawImage(bild, x0, y0, x1 - x0, y1 - y0, 0, 0, b, h);
    const punkte = c.getImageData(0, 0, b, h).data;
    const leer = (y) => { for (let x = 0; x < b; x++) if (punkte[4 * (y * b + x)] < 160) return false; return true; };
    let oben = 0, unten = h;
    while (oben < h && leer(oben)) oben++;
    while (unten > oben && leer(unten - 1)) unten--;
    if (unten - oben < 10) return [y0, y1];                // nichts zu erkennen: lieber alles zeigen
    return [y0 + Math.max(0, oben - 10) / f, y0 + Math.min(h, unten + 10) / f];
  }

  async function originalZeigen(info) {
    const leinwand = $("#takt-original");
    const box = info && info.box;
    const nr = ++ausschnittNr;
    let bild = null;
    if (box) bild = await seitenbild(info.seite || 0);
    if (nr !== ausschnittNr) return;               // inzwischen ein anderer Takt gewählt
    leinwand.classList.toggle("versteckt", !bild);
    $("#takt-original-fehlt").classList.toggle("versteckt", !!bild);
    if (!bild) return;
    const [x0, , x1] = box, [y0, y1] = ohneRand(bild, box);
    const breite = leinwand.clientWidth || 340;
    const faktor = (breite * (window.devicePixelRatio || 1)) / (x1 - x0);
    leinwand.width = Math.round((x1 - x0) * faktor);
    leinwand.height = Math.round((y1 - y0) * faktor);
    const c = leinwand.getContext("2d");
    c.fillStyle = "#fff";
    c.fillRect(0, 0, leinwand.width, leinwand.height);
    c.drawImage(bild, x0, y0, x1 - x0, y1 - y0, 0, 0, leinwand.width, leinwand.height);
  }

  const bildCache = new Map();
  function bilderVergessen() {
    for (const bild of bildCache.values()) URL.revokeObjectURL(bild.src);
    bildCache.clear();
  }

  async function seitenbild(k) {
    if (bildCache.has(k)) return bildCache.get(k);
    let blob = P.bilder[k] || null;
    try {
      if (!blob && P.quelle && P.quelle.art === "bibliothek" && P.quelle.id) {
        blob = await (await anfrage(`/api/bibliothek/${P.quelle.id}/seite/${k}`)).blob();
      } else if (!blob && P.quelle && P.quelle.auftrag) {
        blob = await (await anfrage(`/api/auftrag/${P.quelle.auftrag}/seite/${k}`)).blob();
      }
    } catch (_) { blob = null; }
    if (!blob) return null;
    const bild = new Image();
    bild.src = URL.createObjectURL(blob);
    try { await bild.decode(); } catch (_) { return null; }
    bildCache.set(k, bild);
    return bild;
  }

  /** Stand vor einer Änderung, um sie zurücknehmen zu können. umbau: Sie betrifft mehrere Takte oder ihre Nummern. */
  function standVorher(umbau = false) {
    return { xml: NotenXML.alsText(P.doc), takt: editorTakt, auswahl: editorAuswahl, bestaetigt: P.bestaetigt.has(editorTakt),
             umbau: umbau && { takte: Array.from(P.takte.values()), bestaetigt: Array.from(P.bestaetigt) } };
  }

  function standMerken(stand) {
    P.rueckgaengig.push(stand);
    if (P.rueckgaengig.length > 50) P.rueckgaengig.shift();
  }

  /** Letzte Änderung zurücknehmen und zeigen, wo sie war: Sie kann in einem anderen Takt liegen als dem offenen. */
  function ruecknehmen() {
    const alt = P.rueckgaengig.pop();
    if (!alt) return;
    const anderer = alt.takt !== editorTakt;
    P.doc = NotenXML.laden(alt.xml);
    if (alt.umbau) {                                    // auch die Zuordnung zurück
      P.takte = new Map(alt.umbau.takte.map((t) => [t.nr, t]));
      P.bestaetigt = new Set(alt.umbau.bestaetigt);
    } else if (alt.bestaetigt) P.bestaetigt.add(alt.takt);
    else P.bestaetigt.delete(alt.takt);                 // „Stimmt so“ galt dem geänderten Takt
    editorTakt = alt.takt;
    editorAuswahl = alt.auswahl;
    kopfSetzen();                                       // der Titel kann inzwischen beim Speichern geändert worden sein
    P.geaendert = P.handarbeit = true;
    if (alt.umbau) zeichnen(); else zeichnenBald();
    editorZeichnen();
    if (anderer) {
      $("#dialog-takt").scrollTop = 0;
      melden(`Takt ${alt.takt}: Änderung zurückgenommen`);
    }
    taktZeigen();
    merken();
  }

  function aendern(aktion) {
    const m = NotenXML.takt(P.doc, editorTakt);
    if (!m) return;
    const liste = NotenXML.noten(m);
    const n = liste[editorAuswahl];
    if (!n) return;
    standMerken(standVorher());
    const z = NotenXML.zustandBei(P.doc, editorTakt);
    if (NotenXML.faulenzerAufloesen(P.doc, editorTakt)) melden("Faulenzer aufgelöst – der Takt wird ausgeschrieben");
    aktion(n, z, liste);
    NotenXML.boegenRichten(P.doc);
    NotenXML.balkenTakt(m, z);
    NotenXML.faulenzerAktualisieren(P.doc);          // Wiederholungen folgen dem geänderten Vortakt
    NotenXML.gabelnRichten(P.doc);
    NotenXML.vorzeichenSetzen(P.doc);                // überall: Ein Haltebogen reicht in den nächsten Takt
    P.bestaetigt.delete(editorTakt);
    P.geaendert = P.handarbeit = true;
    editorZeichnen();
    zeichnenBald();
    merken();
  }

  /** Ganze Takte einfügen, löschen oder die Länge einer Pause ändern. Die Takte danach bekommen neue
   *  Nummern – Bildausschnitt, Markierung und „bestätigt“ wandern mit. danach(ergebnis): Nacharbeit vor dem Zeichnen. */
  function taktUmbauen(aktion, meldung, danach) {
    if (editorTakt === null) return;
    const vorher = standVorher(true), ergebnis = aktion();
    if (!ergebnis) return;
    standMerken(vorher);
    const neu = new Map();
    for (const [nr, t] of P.takte) {
      const n = ergebnis.karte.get(nr);
      if (n !== undefined) neu.set(n, { ...t, nr: n });
    }
    P.takte = neu;
    P.bestaetigt = new Set(Array.from(P.bestaetigt).map((n) => ergebnis.karte.get(n)).filter((n) => n !== undefined));
    NotenXML.boegenRichten(P.doc);
    NotenXML.gabelnRichten(P.doc);
    if (danach) danach(ergebnis);
    NotenXML.vorzeichenSetzen(P.doc);
    editorTakt = ergebnis.nr;
    editorAuswahl = 0;
    P.geaendert = P.handarbeit = true;
    zeichnen();
    editorZeichnen();
    taktZeigen();
    merken();
    if (meldung) melden(meldung);
  }

  /* Textangaben und Studierzeichen eines Takts: ansehen, löschen, hinzufügen. false: Es war nichts zu ändern. */
  function textAendern(aktion) {
    const vorher = standVorher();
    if (aktion() === false) return false;
    standMerken(vorher);
    P.geaendert = P.handarbeit = true;
    zeichnen();
    editorZeichnen();
    merken();
    return true;
  }

  const SPRUNG_BEDEUTUNG = { segno: "Ziel für D.S.", coda: "hier beginnt die Coda", zurCoda: "von hier zur Coda (nach D.S./D.C.)",
                             fine: "Schluss (nach D.C./D.S.)", dacapo: "zurück an den Anfang", dalsegno: "zurück zum Segno" };

  function textListeZeichnen() {
    const liste = $("#text-liste");
    const texte = NotenXML.texte(P.doc, editorTakt);
    liste.innerHTML = texte.length ? "" : `<li class="klein">In diesem Takt steht noch kein Text.</li>`;
    texte.forEach((t) => {
      const li = document.createElement("li");
      const wort = document.createElement("span");
      wort.textContent = t.text;
      if (t.zeichen) wort.className = "rahmen";
      if (t.dynamik) wort.className = "lautstaerke";
      const hinweis = SPRUNG_BEDEUTUNG[t.sprung] || (t.gabel ? (t.bis && t.bis !== editorTakt ? `bis Takt ${t.bis}` : "in diesem Takt") : "")
        || (t.dynamik ? dynamikHinweis(t) : "");
      if (hinweis) {
        const klein = document.createElement("small");
        klein.textContent = hinweis;
        wort.appendChild(klein);
      }
      const weg = document.createElement("button");
      weg.type = "button";
      weg.className = "knopf";
      weg.textContent = "Löschen";
      weg.setAttribute("aria-label", `„${t.text}“ löschen`);
      weg.addEventListener("click", () => {
        textAendern(() => NotenXML.textEntfernen(t.el));
        textListeZeichnen();
      });
      li.append(wort);
      if (t.gabel) {                                  // Gabel einen Takt weiterführen
        const laenger = document.createElement("button");
        laenger.type = "button";
        laenger.className = "knopf";
        laenger.textContent = "+1 Takt";
        laenger.setAttribute("aria-label", `${t.text} einen Takt länger`);
        laenger.addEventListener("click", () => {
          const ok = textAendern(() => !!NotenXML.gabelVerlaengern(t.el));
          textListeZeichnen();
          melden(ok ? "Gabel um einen Takt verlängert" : "Danach folgt kein Takt mehr");
        });
        li.append(laenger);
      }
      li.append(weg);
      liste.appendChild(li);
    });
    const note = gewaehlteNote();                         // gedrückt: was an der gewählten Note steht
    const da = note ? NotenXML.dynamikBei(note).map((l) => l.laut) : [];
    for (const k of document.querySelectorAll("#text-dynamik button")) {
      const an = da.includes(k.dataset.dynamik);
      k.classList.toggle("an", an);
      k.setAttribute("aria-pressed", String(an));
    }
  }

  /** Wo eine Lautstärke gilt und was „p–f“ bedeutet. */
  function dynamikHinweis(t) {
    const wo = !t.note ? "am Taktende" : t.note === 1 ? "ab der 1. Note" : `ab der ${t.note}. Note`;
    const folge = NotenXML.dynamikLesen(t.laut);
    return folge && folge.length === 2 ? `${wo}: erst ${folge[0]}, bei der Wiederholung ${folge[1]}` : wo;
  }

  /** Das Element der Note, die im Takt-Editor gewählt ist. */
  function gewaehlteNote() {
    const m = editorTakt === null ? null : NotenXML.takt(P.doc, editorTakt);
    const note = m && NotenXML.noten(m)[editorAuswahl];
    return note ? note.el : null;
  }

  function texteOeffnen() {
    if (editorTakt === null) return;
    const d = $("#dialog-text");
    $("#text-titel").textContent = $("#takt-titel").textContent + ": Texte";
    d.querySelector("[name=neu]").value = "";
    textListeZeichnen();
    d.returnValue = "";
    d.showModal();
  }

  function texteSchliessen() {
    const d = $("#dialog-text");
    const neu = d.querySelector("[name=neu]").value.trim();
    if (d.returnValue !== "ok" || !neu || editorTakt === null) return;
    textAendern(() => NotenXML.textEinfuegen(P.doc, editorTakt, neu, gewaehlteNote()));
    melden(NotenXML.istStudierzeichen(neu) ? `Studierzeichen ${neu} gesetzt` : `„${neu}“ eingetragen`);
  }

  /* Taktart und Tonart ab einem Takt: Was die Erkennung falsch gelesen hat, lässt sich hier richtigstellen. */
  const TAKTARTEN = ["2/4", "3/4", "4/4", "4/4 common", "2/2 cut", "6/8", "3/8", "9/8", "12/8", "5/4", "6/4", "5/8", "7/8", "2/2", "3/2"];

  function taktartLesen(wert) {
    const [, beats, beatType, symbol] = /^(\d+)\/(\d+) ?(\w*)$/.exec(wert);
    return { beats: Number(beats), beatType: Number(beatType), symbol };
  }

  function angabenOeffnen() {
    const a = editorTakt === null ? null : NotenXML.angabenBei(P.doc, editorTakt);
    if (!a) return;
    const d = $("#dialog-angaben"), taktart = d.querySelector("[name=taktart]"), tonart = d.querySelector("[name=tonart]");
    const schluessel = d.querySelector("[name=schluessel]"), name = (s) => NotenXML.SCHLUESSEL[s] || `Schlüssel ${s}`;
    $("#angaben-titel").textContent = `Takt-/Tonart ab Takt ${a.takt}`;
    taktart.innerHTML = tonart.innerHTML = schluessel.innerHTML = "";
    if (a.vorher) {
      schluessel.add(new Option("wie davor: " + name(a.vorher.schluessel), ""));
      taktart.add(new Option("wie davor: " + NotenXML.taktartText(a.vorher), ""));
      tonart.add(new Option("wie davor: " + NotenXML.tonartText(a.vorher.fifths, true), ""));
    }
    const jetzt = `${a.gilt.beats}/${a.gilt.beatType}${a.gilt.symbol ? " " + a.gilt.symbol : ""}`;
    for (const w of TAKTARTEN.includes(jetzt) ? TAKTARTEN : [jetzt, ...TAKTARTEN]) taktart.add(new Option(NotenXML.taktartText(taktartLesen(w)), w));
    for (const f of [0, -1, -2, -3, -4, -5, -6, -7, 1, 2, 3, 4, 5, 6, 7]) tonart.add(new Option(NotenXML.tonartText(f), String(f)));
    for (const s of new Set([...Object.keys(NotenXML.SCHLUESSEL), a.gilt.schluessel])) schluessel.add(new Option(name(s), s));
    schluessel.value = a.vorher && !a.neuerSchluessel ? "" : a.gilt.schluessel;
    taktart.value = a.vorher && !a.neueTaktart ? "" : jetzt;
    tonart.value = a.vorher && !a.neueTonart ? "" : String(a.gilt.fifths);
    // Reichweite, gleiche zusammengefasst: „Taktart bis Takt 9, Tonart und Schlüssel bis zum Schluss“
    const weiten = new Map();
    for (const [was, n] of [["Taktart", a.taktartBis], ["Tonart", a.tonartBis], ["Schlüssel", a.schluesselBis]]) weiten.set(n, [...(weiten.get(n) || []), was]);
    const bis = (n) => (n === a.letzter ? "bis zum Schluss" : `bis Takt ${n}`);
    $("#angaben-bis").textContent = "So weit reicht eine Änderung: " +
      Array.from(weiten, ([n, was]) => (weiten.size > 1 ? was.join(" und ") + " " : "") + bis(n)).join(", ") + ".";
    $("#angaben-original").classList.toggle("versteckt", !umschrift().text);
    d.returnValue = "";
    d.showModal();
  }

  function angabenSchliessen() {
    const d = $("#dialog-angaben");
    if (d.returnValue !== "ok" || editorTakt === null) return;
    const [taktart, tonart, schluessel] = ["taktart", "tonart", "schluessel"].map((n) => d.querySelector(`[name=${n}]`).value);
    const a = NotenXML.angabenBei(P.doc, editorTakt);
    const vorher = standVorher(true);
    const passte = new Set();
    const stueck = NotenXML.ueberblick(P.doc);
    for (let n = a.takt; n <= a.taktartBis; n++) if (NotenXML.pruefen(P.doc, n, stueck).ok) passte.add(n);
    const neueTaktart = NotenXML.taktartSetzen(P.doc, editorTakt, taktart ? taktartLesen(taktart) : null);
    const neueTonart = NotenXML.tonartSetzen(P.doc, editorTakt, tonart === "" ? null : Number(tonart));
    const neuerSchluessel = NotenXML.schluesselAendern(P.doc, editorTakt, schluessel || null);
    if (!neueTaktart && !neueTonart && !neuerSchluessel) return;
    standMerken(vorher);
    if (neueTaktart) laengenNeuBewerten(a.takt, a.taktartBis, passte);
    P.geaendert = P.handarbeit = true;
    zeichnen();
    editorZeichnen();
    merken();
    const z = NotenXML.zustandBei(P.doc, a.takt);
    melden(`Ab Takt ${a.takt}: ` + [neueTaktart && NotenXML.taktartText(z), neueTonart && NotenXML.tonartText(z.fifths),
                                    neuerSchluessel && (NotenXML.SCHLUESSEL[z.schluessel] || z.schluessel)].filter(Boolean).join(", "));
  }

  /* Taktstriche: Wiederholung, Doppel- und Schlussstrich, Klammern; Takt teilen oder mit dem nächsten verbinden. */
  function stricheOeffnen() {
    const s = editorTakt === null ? null : NotenXML.stricheBei(P.doc, editorTakt);
    if (!s) return;
    const d = $("#dialog-striche"), klammer = d.querySelector("[name=klammer]");
    $("#striche-titel").textContent = `Taktstriche: ${$("#takt-titel").textContent}`;
    d.querySelector("[name=anfang]").checked = s.anfang;
    d.querySelector("[name=ende]").value = s.ende;
    klammer.innerHTML = "";
    for (const k of new Set(["", "1", "2", "3", "1, 2", s.klammer])) klammer.add(new Option(k ? k.replace(/, /g, ". und ") + "." : "keine", k));
    klammer.value = s.klammer;
    const m = NotenXML.takt(P.doc, editorTakt), noten = NotenXML.noten(m), n = noten[editorAuswahl], teilen = $("#striche-teilen");
    const geht = n && editorAuswahl > 0 && !m.querySelector("backup, forward") && noten.slice(0, editorAuswahl).some((x) => !x.vorschlag && !n.akkord);
    teilen.disabled = !geht;
    teilen.textContent = geht ? `Takt vor ${n.pause ? "der Pause" : NotenXML.beschriftung(n).name} (${editorAuswahl + 1}. Note) teilen` : "Teilen: spätere Note wählen";
    $("#striche-verbinden").disabled = s.letzter || NotenXML.pausenLaenge(P.doc, editorTakt) > 1;
    d.returnValue = "";
    d.showModal();
  }

  function stricheSchliessen() {
    const d = $("#dialog-striche");
    if (d.returnValue !== "ok" || editorTakt === null) return;
    const neu = { anfang: d.querySelector("[name=anfang]").checked, ende: d.querySelector("[name=ende]").value, klammer: d.querySelector("[name=klammer]").value };
    if (textAendern(() => NotenXML.stricheSetzen(P.doc, editorTakt, neu))) melden("Taktstriche geändert");
  }

  /** Takt vor der gewählten Note teilen: Beide Hälften zeigen denselben Ausschnitt aus dem Foto. */
  function taktTeilen() {
    const note = NotenXML.noten(NotenXML.takt(P.doc, editorTakt))[editorAuswahl], info = P.takte.get(editorTakt);
    $("#dialog-striche").close();
    taktUmbauen(() => NotenXML.taktTeilen(P.doc, editorTakt, note && note.el), "Takt geteilt – hier geht es mit der zweiten Hälfte weiter", ({ nr }) => {
      if (info) P.takte.set(nr, { ...info, nr });
      umbauBewerten(nr - 1, nr);
    });
  }

  function taktVerbinden() {
    const a = P.takte.get(editorTakt), b = P.takte.get(editorTakt + 1);
    $("#dialog-striche").close();
    taktUmbauen(() => NotenXML.taktVerbinden(P.doc, editorTakt), "Mit dem nächsten Takt verbunden", ({ nr }) => {
      // Ausschnitt aus dem Foto: beide Takte, wenn sie in derselben Zeile stehen
      if (a && b && a.box && b.box && (a.seite || 0) === (b.seite || 0) && a.box[1] < b.box[3] && b.box[1] < a.box[3]) {
        P.takte.set(nr, { ...a, nr, box: [Math.min(a.box[0], b.box[0]), Math.min(a.box[1], b.box[1]), Math.max(a.box[2], b.box[2]), Math.max(a.box[3], b.box[3])] });
      }
      umbauBewerten(nr, nr);
    });
  }

  function umbauBewerten(von, bis) {
    for (let n = von; n <= bis; n++) {
      P.bestaetigt.delete(n);
      NotenXML.balkenTakt(NotenXML.takt(P.doc, n), NotenXML.zustandBei(P.doc, n));
    }
    laengenNeuBewerten(von, bis, new Set());
  }

  /** Neue Taktart: Die Hinweise der Erkennung zur Taktlänge entfallen, wo der Takt jetzt aufgeht. Ein bestätigter Takt,
   *  der vorher passte und jetzt nicht mehr, ist wieder offen. */
  function laengenNeuBewerten(von, bis, passte) {
    const stueck = NotenXML.ueberblick(P.doc);
    for (let n = von; n <= bis; n++) {
      const t = P.takte.get(n);
      if (!NotenXML.pruefen(P.doc, n, stueck).ok) {
        if (passte.has(n)) P.bestaetigt.delete(n);
        continue;
      }
      const gruende = ((t && t.gruende) || []).filter((g) => !/^(Takt ist um|Taktart) /.test(g));
      if (!t || gruende.length === t.gruende.length) continue;
      const offen = gruende.some((g) => !g.startsWith("Automatisch korrigiert"));
      P.takte.set(n, { ...t, gruende, status: offen ? "unsicher" : gruende.length ? "korrigiert" : "ok" });
    }
  }

  function editorVerbinden() {
    $("#takt-texte").addEventListener("click", texteOeffnen);
    $("#takt-striche").addEventListener("click", stricheOeffnen);
    $("#striche-teilen").addEventListener("click", taktTeilen);
    $("#striche-verbinden").addEventListener("click", taktVerbinden);
    $("#dialog-striche").addEventListener("close", stricheSchliessen);
    $("#takt-halten").addEventListener("click", () => aendern((n) => NotenXML.haltebogenUmschalten(P.doc, n.el)));
    $("#takt-binden").addEventListener("click", () => aendern((n) => NotenXML.bindebogenUmschalten(P.doc, n.el)));
    $("#takt-bogen-kuerzer").addEventListener("click", () => aendern((n) => NotenXML.bindebogenLaenge(P.doc, n.el, -1)));
    $("#takt-bogen-laenger").addEventListener("click", () => aendern((n) => NotenXML.bindebogenLaenge(P.doc, n.el, 1)));
    $("#takt-vorschlag").addEventListener("click", () => aendern((n) => NotenXML.vorschlagUmschalten(P.doc, n.el)));
    $("#takt-angaben").addEventListener("click", angabenOeffnen);
    $("#dialog-angaben").addEventListener("close", angabenSchliessen);
    $("#dialog-text").addEventListener("close", texteSchliessen);
    enterSchliesst($("#dialog-text"), "ok");
    for (const k of document.querySelectorAll("#text-spruenge button")) {
      k.addEventListener("click", () => {
        if (editorTakt === null) return;
        textAendern(() => (k.dataset.zeichen ? NotenXML.zeichenEinfuegen(P.doc, editorTakt, k.dataset.zeichen)
          : NotenXML.textEinfuegen(P.doc, editorTakt, k.dataset.text, null)));
        textListeZeichnen();
        melden(`„${k.textContent.trim()}“ gesetzt`);
      });
    }
    for (const k of document.querySelectorAll("#text-dynamik button")) {      // setzen, ersetzen; noch einmal: löschen
      k.addEventListener("click", () => {
        if (editorTakt === null) return;
        const note = gewaehlteNote();
        const da = note ? NotenXML.dynamikBei(note) : [];
        const vorher = da.map((l) => l.text).join(" ");
        const zeichen = k.dataset.dynamik;
        const weg = da.map((l) => l.laut).join(" ") === zeichen;
        textAendern(() => (weg ? NotenXML.dynamikEntfernen(note) : NotenXML.dynamikSetzen(P.doc, editorTakt, zeichen, note)));
        textListeZeichnen();
        melden(weg ? `„${vorher}“ gelöscht` : `„${zeichen}“ gesetzt${vorher ? ` (statt „${vorher}“)` : ""}`);
      });
    }
    for (const k of document.querySelectorAll("#text-gabeln button")) {
      k.addEventListener("click", () => {
        if (editorTakt === null) return;
        textAendern(() => NotenXML.gabelEinfuegen(P.doc, editorTakt, k.dataset.gabel, gewaehlteNote()));
        textListeZeichnen();
        melden(`${k.dataset.gabel === "crescendo" ? "Crescendo" : "Decrescendo"}-Gabel bis zum Taktende gesetzt`);
      });
    }
    $("#takt-einfuegen").addEventListener("click", () =>
      taktUmbauen(() => NotenXML.taktEinfuegenNach(P.doc, editorTakt), "Leerer Takt eingefügt – jetzt die Noten eintragen"));
    $("#takt-entfernen").addEventListener("click", () =>
      taktUmbauen(() => NotenXML.taktLoeschen(P.doc, editorTakt), "Takt gelöscht – „Rückgängig“ holt ihn zurück"));
    for (const [id, schritt] of [["#takt-pausen-weniger", -1], ["#takt-pausen-mehr", 1]]) {
      $(id).addEventListener("click", () =>
        taktUmbauen(() => NotenXML.mehrtaktpauseSetzen(P.doc, editorTakt, NotenXML.pausenLaenge(P.doc, editorTakt) + schritt)));
    }
    $("#takt-vorschau").addEventListener("click", noteAusBild);
    $("#takt-hoch").addEventListener("click", () => aendern((n, z) => NotenXML.stufe(n.el, 1, z.fifths)));
    $("#takt-runter").addEventListener("click", () => aendern((n, z) => NotenXML.stufe(n.el, -1, z.fifths)));
    for (const k of document.querySelectorAll("#takt-werkzeug [data-alter]")) {
      k.addEventListener("click", () => aendern((n) => NotenXML.vorzeichen(n.el, Number(k.dataset.alter))));
    }
    for (const k of document.querySelectorAll("#takt-werkzeug [data-wert]")) {
      k.addEventListener("click", () => aendern((n) => NotenXML.notenwertSetzen(n.el, k.dataset.wert, n.punkte, n.triole)));
    }
    for (const k of document.querySelectorAll("#takt-werkzeug [data-artikulation]")) {
      k.addEventListener("click", () => aendern((n) => NotenXML.artikulationUmschalten(n.el, k.dataset.artikulation)));
    }
    $("#takt-punkt").addEventListener("click", () => aendern((n) => NotenXML.notenwertSetzen(n.el, n.typ, n.punkte ? 0 : 1, n.triole)));
    $("#takt-triole").addEventListener("click", () => aendern((n) => NotenXML.notenwertSetzen(n.el, n.typ, n.punkte, !n.triole)));
    $("#takt-kreuz").addEventListener("click", () => aendern((n) => NotenXML.kreuzUmschalten(n.el)));
    const waehlen = (el) => { editorAuswahl = NotenXML.noten(el.parentNode).findIndex((x) => x.el === el); };
    $("#takt-pause").addEventListener("click", () => aendern((n) => waehlen(NotenXML.pauseUmschalten(n.el))));
    $("#takt-neu").addEventListener("click", () => aendern((n) => waehlen(NotenXML.einfuegenNach(n.el))));
    $("#takt-loeschen").addEventListener("click", () => aendern((n) => {
      NotenXML.loeschen(n.el);
      editorAuswahl = Math.max(0, editorAuswahl - 1);
    }));
    $("#takt-rueckgaengig").addEventListener("click", ruecknehmen);
    $("#takt-richtig").addEventListener("click", () => {
      P.bestaetigt.add(editorTakt);
      P.geaendert = P.handarbeit = true;
      markieren();
      pruefLeiste();
      merken();
      const offen = offeneTakte();
      if (offen.length) taktOeffnen(offen.find((n) => n > editorTakt) ?? offen[0]);
      else { $("#dialog-takt").close(); melden("Alle markierten Takte sind geprüft."); }
    });
    $("#takt-weiter").addEventListener("click", zumNaechsten);
    $("#takt-abspielen").addEventListener("click", () => {
      const n = editorTakt;
      $("#dialog-takt").close();
      if (n !== null) abspielen(n);
    });
    // „close“ kommt zeitversetzt: nicht zurücksetzen, wenn inzwischen schon ein anderer Takt offen ist
    $("#dialog-takt").addEventListener("close", () => { if (!$("#dialog-takt").open) { editorTakt = null; rahmenSetzen(); } });
  }

  /* ---------- Abspielen ---------- */

  let spiel = null;         // was gerade gespielt wird: notenZumAbspielen() und der Einsatz (ab, in Sekunden)

  /** Einstellung, die dieses Gerät sich merkt (Vorzählen, Metronom, Notengröße); ohne wert: lesen. */
  function gemerkt(name, wert) {
    try {
      if (wert === undefined) return localStorage.getItem(name);
      localStorage.setItem(name, String(wert));
    } catch (_) { /* kein Speicher */ }
    return null;
  }

  /** Tempo in Schlägen je Minute (jetzt): vom Nutzer gewählt, sonst wie auf dem Blatt (blatt), sonst 100.
   *  mass: Taktart und Zählzeit je Spielblock; faktoren: Tempowechsel im Stück gegenüber dem Anfang. */
  function tempoLesen(bloecke) {
    const mass = NotenXML.zeitmass(P.doc, bloecke);
    const { schlag, tempo } = mass[0];
    const basis = tempo || 100 * schlag.viertel;
    const blatt = tempo ? Math.round(tempo / schlag.viertel) : null;
    return { mass, schlag, blatt, jetzt: P.anzeige.tempo || blatt || 100, faktoren: mass.map((z) => (z.tempo || basis) / basis) };
  }

  function tempoZeigen() {
    const { schlag, jetzt, blatt } = tempoLesen();
    for (const feld of ["#wert-tempo", "#spiel-tempo"]) $(feld).textContent = `${schlag.zeichen} = ${jetzt}`;
    $("#dialog-menue [name=tempo]").value = jetzt;
    $("#tempo-blatt").textContent = `Tempo vom Blatt: ${schlag.zeichen} = ${blatt}`;
    $("#tempo-blatt").classList.toggle("versteckt", !blatt || blatt === jetzt);
  }

  /** wert: Schläge je Minute, null = wie auf dem Blatt. Läuft das Stück gerade, geht es im neuen Tempo weiter. */
  function tempoSetzen(wert) {
    P.anzeige.tempo = wert === null ? null : Math.min(240, Math.max(30, wert));
    tempoZeigen();
    neuAnsetzen();
    merken();
  }

  /** Ohne Angabe: starten bzw. stoppen (Knopf). Mit Taktnummer: ab diesem Takt spielen – auch wenn
   *  schon gespielt wird (Antippen eines Takts während des Abspielens). */
  function abspielen(abTakt) {
    const start = typeof abTakt === "number" ? abTakt : null;
    const lief = spieler.laeuft;
    if (start === null && lief) { abspielStopp(); return; }
    if (!vrv || !P.doc) return;
    const daten = notenZumAbspielen();
    if (!daten.noten.length) return;
    let tk = daten.takteZeit[0];
    const von = start !== null ? start : editorTakt;
    if (von !== null) {
      // eine Mehrtaktpause ist im Notenbild ein Takt: der letzte Takt mit Nummer <= von
      const takte = Array.from($("#partitur-noten").querySelectorAll("g.measure")).filter((x) => idZuTakt.get(x.id) <= von);
      const g = takte[takte.length - 1];
      tk = (g && daten.takteZeit.find((x) => x.id === g.id)) || tk;
    }
    abspielStart(daten, tk.t, !lief && gemerkt("vorzaehlen") === "1" ? vorzaehler(tk) : []);
  }

  /** Schläge des Vorzählens: ein Takt (mindestens zwei Schläge) in der Taktart des Einsatzes. Vor einem Auftakt
   *  zählt auch der angefangene Takt mit („1 2 3 4 1 2 3“ vor einem Viertel Auftakt). */
  function vorzaehler({ t, viertel, mass, fehlt }) {
    const ganz = mass.laenge * (mass.laenge < 2 * mass.schlag.viertel ? 2 : 1) + fehlt;
    const aus = [];
    for (let q = 0; q < ganz - 0.01; q += mass.schlag.viertel) aus.push({ zeit: t - (ganz - q) * viertel, betont: q % mass.laenge < 0.01 });
    return aus;
  }

  /** An der Wiedergabe hat sich etwas geändert (Tempo, Transposition): an derselben Stelle weiterspielen. */
  function neuAnsetzen() {
    if (!spieler.laeuft || !spiel) return;
    const jetzt = Math.max(spieler.stelle(), spiel.ab);
    const k = Math.max(0, spiel.takteZeit.findLastIndex((x) => x.t <= jetzt));
    const alt = spiel.takteZeit[k];
    const daten = notenZumAbspielen();
    const neu = daten.takteZeit[k];
    if (neu) abspielStart(daten, neu.t + (alt.dauer ? (jetzt - alt.t) / alt.dauer : 0) * neu.dauer);
  }

  async function abspielStart(daten, ab, vorzaehlen = []) {
    spiel = { ...daten, ab };
    markierungLoeschen();
    let letzteZeile = null;
    const beginnt = spieler.spielen(daten.noten, {
      ab, vorzaehlen, schlaege: daten.schlaege,
      beiNote: (id, an) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.toggle("spielt", an);
        const zeile = an && el.closest("g.system");
        if (zeile && zeile.id !== letzteZeile) {
          letzteZeile = zeile.id;
          zeile.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      },
      fertig: abspielStopp,
    });
    abspielZeigen(true);
    try {
      await beginnt;
    } catch (_) {
      abspielStopp();
      melden("Der Ton lässt sich gerade nicht einschalten. Bitte noch einmal versuchen.");
    }
  }

  function abspielStopp() {
    spieler.stoppen();
    if (!spiel) return;
    spiel = null;
    markierungLoeschen();
    abspielZeigen(false);
  }

  function abspielZeigen(an) {
    $("#knopf-abspielen").textContent = an ? "⏹ Stopp" : "▶ Abspielen";
    $("#spiel-leiste").classList.toggle("versteckt", !an);
    if (an) tempoZeigen();
    bildschirmAnlassen();
  }

  // Beim Abspielen soll das iPhone nicht nach 30 Sekunden den Bildschirm sperren
  let wachhalter = null;
  let wachhalterWechsel = false;
  async function bildschirmAnlassen() {
    if (wachhalterWechsel || !navigator.wakeLock) return;
    wachhalterWechsel = true;
    try {
      while (spieler.laeuft !== !!wachhalter) {               // während des Wartens kann sich das wieder ändern
        const w = wachhalter || await navigator.wakeLock.request("screen");
        if (wachhalter) { wachhalter = null; await w.release(); continue; }
        wachhalter = w;
        w.addEventListener("release", () => { if (wachhalter === w) wachhalter = null; });
      }
    } catch (_) { /* geht nicht überall und nicht im Hintergrund */ }
    wachhalterWechsel = false;
  }

  /** Alles fürs Abspielen, Zeiten in Sekunden: noten in Abspielreihenfolge, schlaege (Metronom), takteZeit (Anfang,
   *  Dauer und Zählzeit jedes Takts). Verovio liefert die Zeiten für das Stück, wie es dasteht (jeder Takt einmal).
   *  Die Reihenfolge mit Wiederholungen, Volten und Sprüngen (D.C., D.S., Fine, Coda) bestimmt NotenXML.ablauf –
   *  jede Note behält dabei ihre Kennung aus dem Notenbild. */
  function notenZumAbspielen() {
    zeichnenFertig();                                   // gespielt und markiert wird, was gezeichnet ist
    const zeitmap = vrv.renderToTimemap({ includeMeasures: true });
    const ereignisse = typeof zeitmap === "string" ? JSON.parse(zeitmap) : zeitmap;
    const verschiebung = Instrumente.klingend(P.anzeige.nach || P.meta.instrument);
    // Blöcke in der Reihenfolge des Notenbilds (eine Mehrtaktpause ist ein Block), Zeiten in Vierteln
    const linear = [];
    let schluss = 0;
    let verovioTempo = 120;                         // nur um die Notendauern (ms) in Viertel umzurechnen
    for (const e of ereignisse) {
      if (e.tempo) verovioTempo = e.tempo;
      schluss = Math.max(schluss, e.qstamp);
      if (e.measureOn) linear.push({ id: e.measureOn, t: e.qstamp, noten: [] });
      if (!linear.length) continue;
      const b = linear[linear.length - 1];
      for (const id of e.on || []) {
        const w = vrv.getMIDIValuesForElement(id);
        if (!w || w.pitch === undefined) continue;
        const lang = (w.duration * verovioTempo) / 60000;
        b.noten.push({ id, note: id, q: e.qstamp - b.t, lang, midi: w.pitch + verschiebung, ...spielweise(id) });
        schluss = Math.max(schluss, e.qstamp + lang);
      }
    }
    const bloecke = NotenXML.spielBloecke(P.doc);
    const passend = bloecke.length === linear.length;
    const tempo = tempoLesen(bloecke);
    linear.forEach((b, i) => {                      // hinter dem Schlusstakt fängt keiner mehr an: seine Länge steht in den Noten
      b.laenge = i + 1 < linear.length ? linear[i + 1].t - b.t : Math.max(schluss - b.t, passend ? tempo.mass[i].dauer : 0);
      vorschlaegeOrdnen(b.noten);
    });
    // Faulenzer: Verovio spielt Wiederholungstakte nicht – die Noten des Vortakts dort einsetzen
    for (let i = 1; i < linear.length; i++) {
      const g = document.getElementById(linear[i].id);
      const zeichen = g && g.querySelector(".mRpt");
      if (zeichen) linear[i].noten = linear[i - 1].noten.map((x) => ({ ...x, id: zeichen.id || x.id }));
    }
    const folge = passend ? NotenXML.ablauf(P.doc, bloecke) : linear.map((_, i) => i);
    // Lautstärke: Dynamik (p, mf, f …) und Gabeln, in der Reihenfolge des Notenbilds; „p–f“ nach dem Durchgang
    const pegel = passend ? NotenXML.pegelAblauf(NotenXML.lautstaerkeAngaben(P.doc, bloecke), linear.map((b) => b.laenge)) : null;
    const noten = [], schlaege = [], takteZeit = [];
    const gebunden = haltebogen();
    let zeit = 0;
    for (const i of folge) {
      const b = linear[i];
      const mass = tempo.mass[passend ? i : 0];
      const viertel = 60 / (tempo.jetzt * tempo.schlag.viertel * (passend ? tempo.faktoren[i] : 1));      // Sekunden
      const fehlt = mass.auftakt ? Math.max(0, mass.laenge - b.laenge) : 0;                              // vor dem Auftakt
      const laut = pegel ? pegel(i) : null;
      takteZeit.push({ id: b.id, t: zeit, dauer: b.laenge * viertel, viertel, mass, fehlt });
      for (const { q, lang, davor, vorschlag, ...x } of b.noten) {
        const eintrag = { ...x, zeit: zeit + q * viertel, dauer: Math.max(0.05, lang * viertel) };
        if (gebunden.has(x.note)) eintrag.bindung = gebunden.get(x.note);
        const f = laut ? laut(q) : 1;
        if (Math.abs(f - 1) > 0.005) eintrag.lautstaerke = (eintrag.lautstaerke || 0.22) * f;
        if (vorschlag) vorziehen(eintrag, davor, noten);
        noten.push(eintrag);
      }
      for (let q = 0; q < fehlt + b.laenge - 0.01; q += mass.schlag.viertel) {
        if (q >= fehlt - 0.01) schlaege.push({ zeit: zeit + (q - fehlt) * viertel, betont: q % mass.laenge < 0.01 });
      }
      zeit += b.laenge * viertel;
    }
    noten.sort((a, b) => a.zeit - b.zeit);
    return { noten, schlaege, takteZeit };
  }

  /** Haltebögen im Notenbild: Kennung der zweiten Note -> Kennung der ersten. */
  function haltebogen() {
    const aus = new Map();
    for (const g of document.querySelectorAll("#partitur-noten g.tie[id]")) {
      const { startid, endid } = angaben(g.id);
      if (startid && endid) aus.set(endid.replace("#", ""), startid.replace("#", ""));
    }
    return aus;
  }

  /** Vorschläge (noten eines Takts, nach q geordnet): Verovio zieht ihre Zeit der Hauptnote ab, ohne Strich durch den
   *  Vorschlag sogar die Hälfte. Bläser spielen sie kurz vor dem Schlag: Die Hauptnote bekommt ihren Platz zurück, die
   *  Vorschläge stehen danach auf ihrem Schlag, und davor sagt, der wievielte sie sind (1 = unmittelbar davor). */
  function vorschlaegeOrdnen(noten) {
    for (let i = 0; i < noten.length; i++) {
      if (!noten[i].vorschlag) continue;
      let k = i + 1;
      while (k < noten.length && noten[k].vorschlag) k++;
      const gruppe = noten.slice(i, k);
      const ende = gruppe[gruppe.length - 1].q + gruppe[gruppe.length - 1].lang;
      const haupt = noten.slice(k).filter((x) => Math.abs(x.q - ende) < 0.02);        // leer: Pause oder Taktende
      const geliehen = haupt.length && (gruppe[0].vorschlag === "acc" || gruppe[0].q < 0.001);
      const schlag = geliehen ? gruppe[0].q : haupt.length ? haupt[0].q : ende;
      for (const x of haupt) { x.lang += x.q - schlag; x.q = schlag; }
      const stellen = [...new Set(gruppe.map((x) => x.q))];                          // ein Akkord ist ein Vorschlag
      for (const x of gruppe) { x.davor = stellen.length - stellen.indexOf(x.q); x.q = schlag; }
      i = k - 1;
    }
  }

  /** Einen Vorschlag vor seinen Schlag legen. Die Zeit geht der Note davor ab, höchstens ihre Hälfte. */
  function vorziehen(eintrag, davor, noten) {
    const vorher = noten[noten.length - 1];
    if (vorher && vorher.zu === eintrag.zeit) eintrag.dauer = vorher.dauer;            // der nächste derselben Gruppe
    else eintrag.dauer = Math.min(0.08, vorher ? (eintrag.zeit - vorher.zeit) / 2 / davor : 0.08);
    eintrag.zu = eintrag.zeit;                      // gehört zu diesem Schlag: beim Einstieg dort mitspielen
    eintrag.zeit -= davor * eintrag.dauer;
    for (const x of noten.slice(-6)) if (x.zeit < eintrag.zeit - 0.001) x.dauer = Math.min(x.dauer, eintrag.zeit - x.zeit);
  }

  // Artikulation beim Abspielen: Staccato/Keil kürzer, Akzent/Marcato lauter (MEI-Namen von Verovio)
  const SPIELWEISE = { stacc: { kurz: 0.5 }, stacciss: { kurz: 0.3 }, spicc: { kurz: 0.3 },
                       acc: { lautstaerke: 0.3 }, marc: { lautstaerke: 0.34 } };
  function spielweise(id) {
    const el = document.getElementById(id);
    if (!el) return {};
    const akkord = el.closest("g.chord");
    const artics = Array.from(el.querySelectorAll("g.artic"));
    if (akkord) artics.push(...Array.from(akkord.children).filter((c) => c.classList.contains("artic")));
    const ergebnis = {};
    for (const a of artics) {
      for (const name of String(angaben(a.id).artic || "").split(/\s+/)) Object.assign(ergebnis, SPIELWEISE[name] || {});
    }
    const kopf = angaben(id);
    if (kopf["head.shape"] === "x") ergebnis.geraeusch = true;      // Kreuzkopf (Stampfen, Klatschen)
    const vorschlag = kopf.grace || (akkord && angaben(akkord.id).grace);
    if (vorschlag) ergebnis.vorschlag = vorschlag;                  // „unacc“: Strich durch das Fähnchen, „acc“: ohne
    return ergebnis;
  }

  /** Angaben eines Elements im Notenbild, wie Verovio sie kennt (MEI). */
  function angaben(id) {
    try {
      const a = vrv.getElementAttr(id) || {};
      return typeof a === "string" ? JSON.parse(a) : a;
    } catch (_) { return {}; }
  }

  function markierungLoeschen() {
    for (const el of document.querySelectorAll("#partitur-noten .spielt")) el.classList.remove("spielt");
  }

  /* ---------- Transponieren ---------- */

  function transponierenOeffnen() {
    const d = $("#dialog-transponieren");
    for (const auswahl of [d.querySelector("[name=von]"), d.querySelector("[name=nach]")]) {
      if (!auswahl.options.length) {
        for (const i of Instrumente.LISTE) auswahl.add(new Option(i.name, i.id));
      }
    }
    d.querySelector("[name=von]").value = P.meta.instrument;
    d.querySelector("[name=nach]").value = P.anzeige.nach || P.meta.instrument;
    (d.querySelector(`[name=oktave][value="${P.anzeige.oktave}"]`) || d.querySelector("[name=oktave][value=auto]")).checked = true;
    d.returnValue = "";
    d.showModal();
  }

  function transponierenSchliessen() {
    const d = $("#dialog-transponieren");
    if (d.returnValue !== "ok") return;
    const von = d.querySelector("[name=von]").value;
    if (von !== P.meta.instrument) { P.meta.instrument = von; P.geaendert = true; }
    P.anzeige.nach = d.querySelector("[name=nach]").value;
    const okt = d.querySelector("[name=oktave]:checked").value;
    P.anzeige.oktave = okt === "auto" ? "auto" : Number(okt);
    zeichnen();
    neuAnsetzen();
    merken();
  }

  /* ---------- PDF und MusicXML ---------- */

  function dateiName(zusatz = "") {
    const name = [P.meta.titel || "Noten", P.meta.stimme, zusatz].filter(Boolean).join(" – ");
    return name.normalize("NFC").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 120);
  }

  /** Teilen-Menü öffnen, sonst herunterladen. Das iPhone öffnet das Menü nur kurz nach einem Fingertipp: Hat das
   *  Erstellen länger gedauert, braucht es einen neuen. */
  async function teilen(datei) {
    if (!(navigator.canShare && navigator.canShare({ files: [datei] }))) { herunterladen(datei); return; }
    try {
      await navigator.share({ files: [datei], title: datei.name });
    } catch (f) {
      if (f.name === "NotAllowedError") {
        if (await fragen(`„${datei.name}“ ist fertig.`, "Teilen / Sichern …", "Schließen")) await teilen(datei);
      } else if (f.name !== "AbortError") herunterladen(datei);
    }
  }

  async function pdfErstellen() {
    const knopf = $("#knopf-partitur-pdf");
    knopf.disabled = true;
    const alt = knopf.textContent;
    knopf.textContent = "PDF wird erstellt …";
    try {
      await serverWecken((t) => { knopf.textContent = t.length > 30 ? "Server wird geweckt …" : t; }, undefined, false);
      const u = umschrift();
      const name = dateiName(fuerWen());
      const antwort = await anfrage("/api/pdf", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ musicxml: anzeigeText(), transponieren: u.text, dateiname: name }),
      });
      const datei = new File([await antwort.blob()], name + ".pdf", { type: "application/pdf" });
      await teilen(datei);
    } catch (fehler) {
      melden(fehler.message);
    } finally {
      knopf.disabled = false;
      knopf.textContent = alt;
    }
  }

  async function musicxmlTeilen() {
    const name = dateiName();
    const datei = new File([NotenXML.alsText(P.doc)], name + ".musicxml", { type: "application/vnd.recordare.musicxml+xml" });
    await teilen(datei);
  }

  /* ---------- Bibliothek ---------- */

  function speichernOeffnen() {
    const d = $("#dialog-speichern");
    const auswahl = d.querySelector("[name=instrument]");
    if (!auswahl.options.length) for (const i of Instrumente.LISTE) auswahl.add(new Option(i.name, i.id));
    d.querySelector("[name=titel]").value = P.meta.titel || "";
    d.querySelector("[name=stimme]").value = P.meta.stimme || "";
    d.querySelector("[name=komponist]").value = P.meta.komponist || "";
    auswahl.value = P.meta.instrument;
    const offen = offeneTakte().length;
    $("#speichern-hinweis").textContent = offen ? `Noch ${takteText(offen)} nicht geprüft – du kannst trotzdem speichern und später korrigieren.` : "";
    d.returnValue = "";
    d.showModal();
    vorschlaegeFuellen();
  }

  const takteText = (n) => (n === 1 ? "1 Takt" : `${n} Takte`);

  /** Was in der Bibliothek schon vorkommt, beim Eintippen vorschlagen: Gleich benannte Stimmen stehen dort beisammen. */
  async function vorschlaegeFuellen() {
    if (!bibliotheksListe.length) await listeHolen();
    for (const feld of ["titel", "stimme", "komponist"]) {
      const werte = new Set(bibliotheksListe.map((s) => String(s[feld] || "").trim()).filter(Boolean));
      $("#vorschlaege-" + feld).replaceChildren(...Array.from(werte).sort((a, b) => a.localeCompare(b, "de", { numeric: true })).map((w) => new Option("", w)));
    }
  }

  let speicherVorgang = null;       // läuft gerade ein Speichern? (Versprechen, das nie scheitert)
  function speichernSchliessen() {
    const d = $("#dialog-speichern");
    if (d.returnValue !== "ok") return;
    if (speicherVorgang) { melden("Das vorige Speichern läuft noch – bitte gleich noch einmal."); return; }
    P.meta.titel = d.querySelector("[name=titel]").value.trim() || P.meta.titel || "Ohne Titel";
    P.meta.stimme = d.querySelector("[name=stimme]").value.trim();
    P.meta.komponist = d.querySelector("[name=komponist]").value.trim();
    P.meta.instrument = d.querySelector("[name=instrument]").value;
    kopfSetzen();
    $("#partitur-titel").textContent = P.meta.titel;
    speicherVorgang = speichern().finally(() => { speicherVorgang = null; });
  }

  /** Das offene Stück in die Bibliothek legen. Bis ein schlafender Server antwortet, vergeht Zeit: Was der Nutzer
   *  bis dahin ändert, gilt weiter als ungespeichert, und ein anderes Stück bleibt unberührt. */
  async function speichern() {
    const { marke, bilder, handarbeit, quelle } = P;
    const sid = quelle && quelle.art === "bibliothek" ? quelle.id : null;
    const takte = Array.from(P.takte.values()).map((t) => ({ ...t, bestaetigt: P.bestaetigt.has(t.nr) }));
    const stueck = { ...P.meta, musicxml: NotenXML.alsText(P.doc), auftrag: (quelle && quelle.auftrag) || "", unsicher: offeneTakte().length,
                     korrigiert: takte.filter((t) => t.status === "korrigiert").length, takte, stand: (sid && quelle.stand) || "" };
    const senden = (id, inhalt) => json("/api/bibliothek" + (id ? "?sid=" + encodeURIComponent(id) : ""), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inhalt) });
    P.geaendert = P.handarbeit = false;
    melden("Wird in der Bibliothek gespeichert …");
    try {
      let antwort;
      try {
        antwort = await senden(sid, stueck);
      } catch (f) {
        if (f.status === 409 && (await fragen(`„${stueck.titel}“ hat inzwischen jemand anderes geändert. Deine Fassung speichern und die andere ersetzen?`,
                                              "Meine speichern", "Abbrechen"))) antwort = await senden(sid, { ...stueck, stand: "" });
        else if (f.status === 404 && sid) antwort = await senden(null, stueck);      // inzwischen gelöscht: neu anlegen
        else throw f;
      }
      let eintrag = antwort.eintrag || { ...P.meta, id: antwort.id, geaendert: "" };      // ältere Server: ohne
      if (!sid && !antwort.bilder && bilder.length) {
        const daten = new FormData();
        bilder.forEach((b, k) => daten.append("seiten", b, `seite_${k + 1}.png`));
        ({ eintrag } = await (await anfrage(`/api/bibliothek/${antwort.id}/seiten`, { method: "POST", body: daten })).json());
      }
      await kopieMerken(antwort.id, { meta: eintrag, musicxml: stueck.musicxml, takte });
      if (P.marke === marke) {
        P.quelle = { art: "bibliothek", id: antwort.id, stand: eintrag.geaendert };
        await merken();
      }
      melden(`„${stueck.titel}“ ist in der Bibliothek gespeichert.`);
    } catch (fehler) {
      if (P.marke === marke) {
        P.geaendert = true;
        P.handarbeit = P.handarbeit || handarbeit;
      }
      melden(fehler.message);
    }
  }

  // Die Liste und die geöffneten Stücke liegen auch auf dem Gerät: So ist die Bibliothek sofort da, selbst wenn der
  // Server noch schläft oder der Probenraum kein Netz hat. Neueres vom Server ersetzt die Kopien.
  const KOPIEN = 60;
  let bibliotheksListe = [];
  let kopien = [];                  // Kennungen der Stücke auf dem Gerät, zuletzt benutzte zuerst
  let ohneNetz = false;

  function listeMerken() {
    return vorgang("meta", "readwrite", (s) => s.put({ adresse: server().adresse, zeit: Date.now(), liste: bibliotheksListe, kopien }, "bibliothek"));
  }

  async function listeHolen() {
    const e = await vorgang("meta", "readonly", (s) => s.get("bibliothek"));
    if (!e || e.adresse !== server().adresse) return null;
    bibliotheksListe = e.liste;
    kopien = e.kopien;
    return e;
  }

  async function kopienStreichen(weg) {
    if (!weg.length) return;
    kopien = kopien.filter((k) => !weg.includes(k));
    await vorgang("meta", "readwrite", (s) => { for (const k of weg) s.delete("stueck-" + k); });
  }

  /** Neuen oder geänderten Eintrag in die Liste nehmen: zuletzt Geändertes zuerst. */
  function listeErgaenzen(eintrag) {
    bibliotheksListe = [eintrag, ...bibliotheksListe.filter((s) => s.id !== eintrag.id)].sort((a, b) => String(b.geaendert).localeCompare(String(a.geaendert)));
  }

  /** daten: {meta, musicxml, takte} wie vom Server; meta steht auch in der Liste. */
  async function kopieMerken(sid, daten) {
    if (!bibliotheksListe.length) await listeHolen();
    listeErgaenzen({ ...daten.meta, id: sid });
    kopien = [sid, ...kopien.filter((k) => k !== sid)];
    await kopienStreichen(kopien.slice(KOPIEN));
    await vorgang("meta", "readwrite", (s) => s.put(daten, "stueck-" + sid));
    await listeMerken();
  }

  /** „2026-12-22 18:05:31“ -> „22.12.2026, 18:05“ */
  function datumText(t) {
    const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d)/.exec(t || "");
    return m ? `${m[3]}.${m[2]}.${m[1]}, ${m[4]}` : t || "";
  }

  async function bibliothekOeffnen() {
    bildschirm = null;
    zeigen("#bibliothek");
    const feld = $("#bibliothek-liste");
    const stand = $("#bibliothek-stand");
    const korb = $("#bibliothek-papierkorb").classList;
    stand.textContent = "";
    korb.add("versteckt");
    if (!server().adresse) {
      feld.innerHTML = `<p class="hinweis">Für die Vereins-Bibliothek bitte in den Einstellungen den Server eintragen.</p>`;
      return;
    }
    const alt = await listeHolen();
    ohneNetz = false;
    const zwischenstand = (t) => {
      if (alt) stand.textContent = `Stand vom ${new Date(alt.zeit).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" })} – wird aktualisiert …`;
      else feld.innerHTML = `<p class="hinweis"><span class="kreisel"></span> ${textSicher(t)}</p>`;
    };
    if (alt) bibliothekZeichnen();
    zwischenstand("Bibliothek wird geladen …");
    try {
      await serverWecken(zwischenstand, () => $("#bibliothek").classList.contains("versteckt"), false);
      if ($("#bibliothek").classList.contains("versteckt")) return;
      bibliotheksListe = await json("/api/bibliothek");
      const da = new Set(bibliotheksListe.map((s) => s.id));
      await kopienStreichen(kopien.filter((k) => !da.has(k)));
      await listeMerken();
      stand.textContent = "";
      korb.remove("versteckt");
      bibliothekZeichnen();
    } catch (fehler) {
      if (!alt || fehler.status) {                            // kein Netz ist verschmerzbar, ein falsches Kennwort nicht
        stand.textContent = "";
        feld.innerHTML = `<p class="hinweis fehler">${textSicher(fehler.message)}</p>`;
        return;
      }
      ohneNetz = true;
      stand.textContent = "Kein Kontakt zum Server. Öffnen lassen sich die Stücke, die auf diesem Gerät liegen.";
      bibliothekZeichnen();
    }
  }

  function vereinfachen(t) {
    return String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  /** Nur die Wörter, zum Vergleichen: „Fuchsgraben-Polka“ und „Fuchsgraben Polka“ sind dasselbe Stück. */
  function nurWorte(t) {
    return vereinfachen(t).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function bibliothekZeichnen() {
    const suche = nurWorte($("#bibliothek-suche").value);     // jedes Wort muss vorkommen: „fuchsgraben tuba“
    const feld = $("#bibliothek-liste");
    const liste = bibliotheksListe.filter((s) => {
      const text = nurWorte(`${s.titel} ${s.stimme} ${s.komponist}`);
      return suche.split(" ").every((wort) => text.includes(wort));
    });
    if (!liste.length) {
      feld.innerHTML = `<p class="leer">${bibliotheksListe.length ? "Nichts gefunden." : "Noch keine Stücke in der Bibliothek."}</p>`;
      return;
    }
    feld.innerHTML = "";
    const stuecke = new Map();                                // Titel -> Stimmen, zuletzt Geändertes zuerst
    for (const s of liste) {
      const titel = nurWorte(s.titel) || s.id;                // ohne Titel gehört nichts zusammen
      stuecke.set(titel, [...(stuecke.get(titel) || []), s]);
    }
    for (const [titel, stimmen] of stuecke) {
      feld.appendChild(stimmen.length === 1 ? stueckKnopf(stimmen[0], stimmen[0].titel || "Ohne Titel", [stimmen[0].stimme, stimmen[0].komponist])
        : gruppeZeichnen(titel, stimmen, !!suche));
    }
  }

  function stueckKnopf(s, name, zusatz) {
    const knopf = document.createElement("button");
    knopf.type = "button";
    knopf.className = "stueck";
    const unsicher = Number(s.unsicher) > 0 ? `<span class="marke">${takteText(Number(s.unsicher))} ungeprüft</span>` : "";
    knopf.innerHTML = `<strong>${textSicher(name)}</strong>
      <span class="klein">${textSicher(zusatz.filter(Boolean).join(" · "))}</span>
      <span class="klein grau">${textSicher(datumText(s.geaendert))}</span>${unsicher}`;
    knopf.disabled = ohneNetz && !kopien.includes(s.id);
    knopf.addEventListener("click", () => stueckLaden(s.id));
    return knopf;
  }

  const offeneGruppen = new Set();                            // bleiben offen, wenn man aus einer Stimme zurückkommt

  /** Mehrere Stimmen eines Stücks: ein Eintrag zum Aufklappen, darin nach Instrumenten geordnet. */
  function gruppeZeichnen(schluessel, stimmen, gesucht) {
    const g = document.createElement("details");
    g.className = "gruppe";
    g.open = gesucht || offeneGruppen.has(schluessel);
    const komponist = (stimmen.find((s) => s.komponist) || {}).komponist;
    const offen = stimmen.filter((s) => Number(s.unsicher) > 0).length;
    const kopf = document.createElement("summary");
    kopf.innerHTML = `<span class="gruppe-kopf"><strong>${textSicher(stimmen[0].titel)}</strong>
      <span class="klein">${textSicher([`${stimmen.length} Stimmen`, komponist].filter(Boolean).join(" · "))}</span>${
      offen ? `<span class="marke">${offen} davon mit ungeprüften Takten</span>` : ""}</span>`;
    kopf.addEventListener("click", () => {                    // g.open ist hier noch der Zustand vor dem Tippen
      if (g.open) offeneGruppen.delete(schluessel); else offeneGruppen.add(schluessel);
    });
    // „2. Flügelhorn“ -> „flugelhorn 2“: erst das Instrument, dann die Nummer
    const ordnung = (s) => vereinfachen(s.stimme).replace(/^(\d+)\.?\s*(.*)$/, "$2 $1");
    g.append(kopf, ...[...stimmen].sort((a, b) => ordnung(a).localeCompare(ordnung(b), "de", { numeric: true }))
      .map((s) => stueckKnopf(s, s.stimme || "Ohne Angabe der Stimme", [])));
    return g;
  }

  async function papierkorbOeffnen() {
    const feld = $("#papierkorb-liste");
    const hinweis = (t) => { feld.innerHTML = `<li class="klein">${textSicher(t)}</li>`; };
    hinweis("Wird geladen …");
    $("#dialog-papierkorb").showModal();
    try {
      const weg = await json("/api/papierkorb");
      if (weg.length) feld.innerHTML = "";
      else hinweis("Der Papierkorb ist leer.");
      for (const s of weg) {
        const li = document.createElement("li");
        li.innerHTML = `<span>${textSicher([s.titel || "Ohne Titel", s.stimme].filter(Boolean).join(" – "))}<small>gelöscht am ${textSicher(datumText(s.geloescht))}</small></span>`;
        const knopf = document.createElement("button");
        knopf.type = "button";
        knopf.className = "knopf";
        knopf.textContent = "Zurückholen";
        knopf.setAttribute("aria-label", `„${s.titel}“ zurückholen`);
        knopf.addEventListener("click", async () => {
          knopf.disabled = true;
          try {
            const { eintrag } = await json(`/api/bibliothek/${encodeURIComponent(s.id)}/zurueckholen`, { method: "POST" });
            knopf.replaceWith("✓ wieder da");
            listeErgaenzen(eintrag);
            await listeMerken();
            bibliothekZeichnen();
          } catch (fehler) {
            knopf.disabled = false;
            li.querySelector("small").textContent = fehler.message;
          }
        });
        li.appendChild(knopf);
        feld.appendChild(li);
      }
    } catch (fehler) { hinweis(fehler.message); }
  }

  function ausBibliothek(sid, daten) {
    const takte = daten.takte || [];
    oeffnen({ musicxml: daten.musicxml, takte, bilder: [], bestaetigt: takte.filter((t) => t.bestaetigt).map((t) => t.nr),
              meta: daten.meta, quelle: { art: "bibliothek", id: sid, stand: daten.meta.geaendert } });
  }

  /** Liegt das Stück auf dem Gerät, öffnet es sofort; der Server sagt dann noch, ob es eine neuere Fassung gibt. */
  async function stueckLaden(sid) {
    if (!(await ersetzenErlaubt())) return;
    const ich = { stueck: sid };
    warteseite(ich, "Partitur");
    fortschritt("Stück wird geladen …");
    const vomServer = json("/api/bibliothek/" + encodeURIComponent(sid)).then((daten) => ({ daten }), (fehler) => ({ fehler }));
    try {
      const [kopie] = await Promise.all([vorgang("meta", "readonly", (s) => s.get("stueck-" + sid)), verovioLaden()]);
      let marke = null;                                       // gesetzt: Die Kopie ist offen
      if (kopie && bildschirm === ich) {
        ausBibliothek(sid, kopie);
        ({ marke } = P);
        await merken();
      }
      const { daten, fehler } = await vomServer;
      if (daten) await kopieMerken(sid, daten);
      if (!kopie) {
        if (fehler) throw fehler;
        if (bildschirm !== ich) return;                       // inzwischen zurückgegangen
        ausBibliothek(sid, daten);
        await merken();
      } else if (marke && bildschirm === P && P.marke === marke) {
        if (fehler) melden(fehler.status === 404 ? "Dieses Stück ist nicht mehr in der Bibliothek." : fehler.status ? fehler.message
          : "Kein Kontakt zum Server – gezeigt wird die Fassung auf diesem Gerät.");
        else if (daten.meta.geaendert !== kopie.meta.geaendert) {
          if (P.geaendert || spieler.laeuft || editorTakt !== null) {
            melden("In der Bibliothek liegt eine neuere Fassung. Öffne das Stück noch einmal, um sie zu sehen.");
          } else {
            ausBibliothek(sid, daten);
            await merken();
            melden("Neuere Fassung aus der Bibliothek geladen.");
          }
        }
      }
    } catch (fehler) {
      if (bildschirm !== ich) return;
      fortschritt("", false);
      $("#partitur-noten").innerHTML = `<p class="hinweis fehler">${textSicher(fehler.message)}</p>`;
    }
  }

  async function loeschen() {
    const { marke, quelle } = P;
    if (!quelle || quelle.art !== "bibliothek") return;
    if (!(await fragen(`„${P.meta.titel}“ aus der Vereins-Bibliothek löschen? Das gilt für alle im Verein. Aus dem Papierkorb der Bibliothek lässt es sich 30 Tage lang zurückholen.`, "Löschen"))) return;
    try {
      await anfrage("/api/bibliothek/" + encodeURIComponent(quelle.id), { method: "DELETE" });
      melden("Gelöscht.");
      await kopienStreichen([quelle.id]);
      bibliotheksListe = bibliotheksListe.filter((s) => s.id !== quelle.id);
      await listeMerken();
      if (P.marke !== marke) return;                // inzwischen ist ein anderes Stück offen
      P.quelle = { art: "scan" };
      P.geaendert = true;                           // nur noch auf diesem Gerät vorhanden
      await merken();
      if (bildschirm === P) bibliothekOeffnen();
    } catch (fehler) {
      melden(fehler.message);
    }
  }

  /* ---------- Merken (damit nichts verloren geht, wenn das iPhone die App beendet) ---------- */

  async function merken() {
    if (!P.doc) return;
    const eintrag = { musicxml: NotenXML.alsText(P.doc), takte: Array.from(P.takte.values()),
                      bestaetigt: Array.from(P.bestaetigt), meta: P.meta, quelle: P.quelle, bilder: P.bilder,
                      anzeige: P.anzeige, geaendert: P.geaendert, handarbeit: P.handarbeit };
    await vorgang("meta", "readwrite", (s) => s.put(eintrag, "partitur"));
  }

  async function wiederherstellen() {
    const e = await vorgang("meta", "readonly", (s) => s.get("partitur"));
    if (!e || !e.musicxml) return false;
    await verovioLaden();
    oeffnen({ musicxml: e.musicxml, takte: e.takte, bilder: e.bilder || [], meta: e.meta, quelle: e.quelle,
              bestaetigt: e.bestaetigt, anzeige: e.anzeige });
    P.geaendert = !!e.geaendert;
    P.handarbeit = !!e.handarbeit;
    return true;
  }

  async function zurueck() {
    abspielStopp();
    if ($("#dialog-takt").open) $("#dialog-takt").close();
    if (bildschirm !== P) {                           // Warteseite: P ist noch das vorige Stück
      if (bildschirm && bildschirm.stueck) bibliothekOeffnen();
      else zumStart();                                // die Erkennung läuft weiter
      return;
    }
    if (P.quelle && P.quelle.art === "bibliothek" && !P.geaendert) { bibliothekOeffnen(); return; }
    if (P.geaendert && P.doc && !(await fragen("Die Änderungen sind noch nicht in der Bibliothek gespeichert. Trotzdem zurück? (Sie bleiben auf diesem Gerät erhalten.)",
                                                 "Zurück", "Hier bleiben"))) return;
    zumStart();
  }

  /* ---------- Einstellungen ---------- */

  function einstellungenFuellen() {
    const { adresse, kennwort } = server();
    $("#server-adresse").value = adresse;
    $("#server-kennwort").value = kennwort;
    $("#server-status").textContent = "";
  }

  function serverFelderMerken() {
    try {
      // nur eine eigene Adresse merken – die voreingestellte folgt so einem Umzug des Servers
      const adresse = $("#server-adresse").value.trim().replace(/\/+$/, "");
      if (adresse && adresse !== VOREINGESTELLT) localStorage.setItem("server-adresse", adresse);
      else localStorage.removeItem("server-adresse");
      localStorage.setItem("server-kennwort", $("#server-kennwort").value);
    } catch (_) { /* egal */ }
  }

  async function serverTesten() {
    serverFelderMerken();
    const status = $("#server-status");
    status.textContent = "Verbindung wird geprüft …";
    try {
      await serverWecken((t) => { status.textContent = t; });
      await json("/api/anmelden", { method: "POST" });
      status.textContent = "✓ Verbunden – Kennwort stimmt.";
    } catch (fehler) {
      status.textContent = "✗ " + fehler.message;
    }
  }

  /* ---------- Start ---------- */

  function verbinden() {
    $("#knopf-erkennen").addEventListener("click", erkennen);
    $("#knopf-letzte").addEventListener("click", async () => {
      if (P.doc) { stueckZeigen(); return; }        // noch im Speicher (vielleicht wird es gerade gespeichert)
      try { await wiederherstellen(); } catch (f) { melden(f.message); }
    });
    $("#knopf-bibliothek").addEventListener("click", bibliothekOeffnen);
    $("#partitur-zurueck").addEventListener("click", zurueck);
    $("#bibliothek-zurueck").addEventListener("click", zumStart);
    $("#knopf-erkennung").addEventListener("click", laufAnsehen);
    $("#erkennung-verwerfen").addEventListener("click", laufVerwerfen);
    // Nach einem Netzausfall von selbst weitermachen: wenn das Netz wieder da ist oder die App wieder nach vorn kommt
    const fortsetzen = () => { if (!document.hidden && lauf && lauf.unterbrochen) laufTreiben(lauf); };
    window.addEventListener("online", fortsetzen);
    document.addEventListener("visibilitychange", () => {
      fortsetzen();
      if (document.hidden || !spieler.laeuft) return;
      bildschirmAnlassen();                         // die Freigabe endet, sobald die App in den Hintergrund geht
      spieler.vorbereiten().catch(() => { /* der Stopp-Knopf hilft */ });
    });
    $("#bibliothek-suche").addEventListener("input", bibliothekZeichnen);
    $("#bibliothek-papierkorb").addEventListener("click", papierkorbOeffnen);
    $("#partitur-noten").addEventListener("click", taktAusKlick);
    $("#knopf-abspielen").addEventListener("click", () => abspielen());
    const metronom = (an) => {
      spieler.metronom = an;
      gemerkt("metronom", an ? "1" : "0");
      $("#dialog-menue [name=metronom]").checked = an;
      $("#spiel-metronom").setAttribute("aria-pressed", String(an));
    };
    metronom(gemerkt("metronom") === "1");
    $("#spiel-metronom").addEventListener("click", () => metronom(!spieler.metronom));
    $("#dialog-menue [name=metronom]").addEventListener("change", (e) => metronom(e.target.checked));
    $("#dialog-menue [name=vorzaehlen]").addEventListener("change", (e) => gemerkt("vorzaehlen", e.target.checked ? "1" : "0"));
    $("#tempo-weniger").addEventListener("click", () => tempoSetzen(tempoLesen().jetzt - 4));
    $("#tempo-mehr").addEventListener("click", () => tempoSetzen(tempoLesen().jetzt + 4));
    $("#tempo-blatt").addEventListener("click", () => tempoSetzen(null));
    $("#knopf-transponieren").addEventListener("click", transponierenOeffnen);
    $("#dialog-transponieren").addEventListener("close", transponierenSchliessen);
    $("#knopf-partitur-pdf").addEventListener("click", pdfErstellen);
    $("#knopf-speichern").addEventListener("click", speichernOeffnen);
    $("#dialog-speichern").addEventListener("close", speichernSchliessen);
    enterSchliesst($("#dialog-speichern"), "ok");
    $("#knopf-pruefen-weiter").addEventListener("click", zumNaechsten);
    $("#knopf-partitur-menue").addEventListener("click", () => {
      $("#menue-loeschen").classList.toggle("versteckt", !(P.quelle && P.quelle.art === "bibliothek"));
      $("#dialog-menue [name=vorzaehlen]").checked = gemerkt("vorzaehlen") === "1";
      tempoZeigen();
      $("#dialog-menue").showModal();
    });
    $("#dialog-menue [name=tempo]").addEventListener("input", (e) => {          // beim Ziehen nur anzeigen …
      P.anzeige.tempo = Number(e.target.value);
      tempoZeigen();
    });
    $("#dialog-menue [name=tempo]").addEventListener("change", (e) => tempoSetzen(Number(e.target.value)));      // … beim Loslassen gilt es
    $("#menue-musicxml").addEventListener("click", () => { $("#dialog-menue").close(); musicxmlTeilen(); });
    $("#menue-loeschen").addEventListener("click", () => { $("#dialog-menue").close(); loeschen(); });
    const groesse = (zoom) => { P.zoom = Math.min(80, Math.max(24, zoom)); gemerkt("notengroesse", P.zoom); zeichnen(); };
    P.zoom = Math.min(80, Math.max(24, Number(gemerkt("notengroesse")) || P.zoom));
    $("#menue-groesser").addEventListener("click", () => groesse(P.zoom + 8));
    $("#menue-kleiner").addEventListener("click", () => groesse(P.zoom - 8));
    $("#server-testen").addEventListener("click", serverTesten);
    $("#server-adresse").addEventListener("change", serverFelderMerken);
    $("#server-kennwort").addEventListener("change", serverFelderMerken);
    editorVerbinden();
    let breiteVorher = 0;
    window.addEventListener("resize", () => {
      const b = $("#partitur-noten").clientWidth;
      if (!$("#partitur").classList.contains("versteckt") && Math.abs(b - breiteVorher) > 40) { breiteVorher = b; zeichnen(); }
    });
  }

  async function letzteZeigen() {
    const e = await vorgang("meta", "readonly", (s) => s.get("partitur"));
    const da = !!(e && e.musicxml);
    $("#letzte-partitur").classList.toggle("versteckt", !da);
    if (da) $("#letzte-titel").textContent = [e.meta && e.meta.titel, e.meta && e.meta.stimme].filter(Boolean).join(" – ") || "Ohne Titel";
  }

  return { verbinden, workerAntwort, workerAbbruch, wiederherstellen, einstellungenFuellen, serverFelderMerken,
           letzteZeigen, laufLaden, _P: P, _abspielNoten: () => notenZumAbspielen().noten, _abspielDaten: notenZumAbspielen, _spieler: spieler };
})();
