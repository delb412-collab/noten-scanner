/* Noten-Scanner – Bearbeiten von MusicXML im Browser.
 * Laden/Speichern, Taktprüfung, Ändern einzelner Noten, Balken nach Taktart, deutsche Tonnamen.
 * Alle Dauern werden beim Laden auf 96 Einheiten je Viertel umgerechnet, damit auch
 * Triolen und Zweiunddreißigstel ganzzahlig bleiben. */
"use strict";

const NotenXML = (() => {
  const TEILE = 96;                                   // divisions je Viertel
  const WERTE = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25, "32nd": 0.125, "64th": 0.0625 };
  const FAEHNCHEN = { eighth: 1, "16th": 2, "32nd": 3, "64th": 4 };
  const STUFEN = ["C", "D", "E", "F", "G", "A", "B"];
  const KREUZE = "FCGDAEB";

  function laden(text) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("Die Noten-Datei ist beschädigt");
    normalisieren(doc);
    return doc;
  }

  function alsText(doc) {
    return new XMLSerializer().serializeToString(doc);
  }

  function kinder(el, name) {
    const aus = [];
    for (let k = el.firstElementChild; k; k = k.nextElementSibling) if (k.tagName === name) aus.push(k);
    return aus;
  }

  function kind(el, name) {
    for (let k = el.firstElementChild; k; k = k.nextElementSibling) if (k.tagName === name) return k;
    return null;
  }

  function text(el, name, standard = "") {
    const k = el && kind(el, name);
    return k ? k.textContent.trim() : standard;
  }

  function setzeText(el, name, wert, vor = null) {
    let k = kind(el, name);
    if (!k) {
      k = el.ownerDocument.createElement(name);
      const vorEl = vor && vor.map((n) => kind(el, n)).find(Boolean);
      el.insertBefore(k, vorEl || null);
    }
    k.textContent = String(wert);
    return k;
  }

  /* ---------- Struktur ---------- */

  function teil(doc) {
    return doc.querySelector("part");
  }

  function takte(doc) {
    const t = teil(doc);
    return t ? kinder(t, "measure") : [];
  }

  function takt(doc, nr) {
    return takte(doc).find((m) => m.getAttribute("number") === String(nr)) || null;
  }

  /** Dauern auf TEILE je Viertel umrechnen (divisions kann sich im Stück ändern). */
  /* Reihenfolge der Kindelemente, wie das MusicXML-Schema sie verlangt. MuseScore 3 meldet andere Dateien beim Öffnen
     als ungültig. */
  const REIHENFOLGE = {
    note: ["grace", "cue", "chord", "pitch", "unpitched", "rest", "duration", "tie", "instrument", "footnote", "level", "voice",
           "type", "dot", "accidental", "time-modification", "stem", "notehead", "notehead-text", "staff", "beam", "notations",
           "lyric", "play", "listen"],
    attributes: ["footnote", "level", "divisions", "key", "time", "staves", "part-symbol", "instruments", "clef", "staff-details",
                 "transpose", "for-part", "directive", "measure-style"],
    barline: ["bar-style", "footnote", "level", "wavy-line", "segno", "coda", "fermata", "ending", "repeat"],
  };

  /** Element in eine Note, einen Taktstrich oder in <attributes> einsetzen, an den verlangten Platz (hinter gleichnamige). */
  function einordnen(ziel, el) {
    const folge = REIHENFOLGE[ziel.tagName], rang = folge.indexOf(el.tagName);
    ziel.insertBefore(el, Array.from(ziel.children).find((k) => folge.indexOf(k.tagName) > rang) || null);
  }

  /** Alle Kindelemente einer Note, eines Taktstrichs oder von <attributes> in die verlangte Reihenfolge bringen. */
  function ordnen(el) {
    const folge = REIHENFOLGE[el.tagName], rang = (k) => folge.indexOf(k.tagName), da = Array.from(el.children);
    if (da.some((k, i) => i && rang(k) < rang(da[i - 1]))) da.sort((a, b) => rang(a) - rang(b)).forEach((k) => el.appendChild(k));
  }

  function normalisieren(doc) {
    let faktor = TEILE;                               // MusicXML-Standard ohne Angabe: divisions = 1
    let gesehen = false;
    for (const m of takte(doc)) {
      for (const attr of kinder(m, "attributes")) {
        const div = kind(attr, "divisions");
        if (div) {
          faktor = TEILE / (Number(div.textContent) || 1);
          div.textContent = String(TEILE);
          gesehen = true;
        }
      }
      if (!gesehen) {
        let attr = kind(m, "attributes");
        if (!attr) { attr = m.ownerDocument.createElement("attributes"); m.insertBefore(attr, m.firstChild); }
        attr.insertBefore(Object.assign(m.ownerDocument.createElement("divisions"), { textContent: String(TEILE) }), attr.firstChild);
        gesehen = true;
      }
      for (const el of m.querySelectorAll("note > duration, backup > duration, forward > duration")) {
        el.textContent = String(Math.round(Number(el.textContent) * faktor));
      }
      for (const p of m.querySelectorAll("note > pitch")) {   // MusicXML: step, alter, octave
        const a = kind(p, "alter"), o = kind(p, "octave");
        if (a && o && a.previousElementSibling === o) p.insertBefore(a, o);
      }
      for (const el of m.children) if (REIHENFOLGE[el.tagName]) ordnen(el);
    }
  }

  /** Taktart, Tonart und Schlüssel, die in Takt nr gelten (vorn: schon an seinem Anfang, ohne Wechsel mitten im Takt). */
  function zustandBei(doc, nr, vorn = false) {
    const z = { ...ANFANGS };
    for (const m of takte(doc)) {
      for (const attr of vorn && m.getAttribute("number") === String(nr) ? vordereAttribute(m) : kinder(m, "attributes")) angabenLesen(z, attr);
      if (m.getAttribute("number") === String(nr)) break;
    }
    return z;
  }

  const ANFANGS = { beats: 4, beatType: 4, symbol: "", fifths: 0, schluessel: "G2" };

  function angabenLesen(z, attr) {
    const t = kind(attr, "time");
    if (t) { z.beats = Number(text(t, "beats", "4")); z.beatType = Number(text(t, "beat-type", "4")); z.symbol = t.getAttribute("symbol") || ""; }
    const k = kind(attr, "key");
    if (k) z.fifths = Number(text(k, "fifths", "0"));
    const c = kind(attr, "clef");
    if (c) z.schluessel = text(c, "sign", "G") + text(c, "line", "2");
  }

  /** Das ganze Stück in einem Durchgang, für viele Abfragen hintereinander: { alle: Takte, stelle: Nummer → Index, zustand: was
   *  in jedem Takt gilt, wdh: Indizes der Wiederholungstakte (%) }. Nach einer Änderung neu holen. */
  function ueberblick(doc) {
    const alle = takte(doc), stelle = new Map(), zustand = [], wdh = new Set();
    let z = ANFANGS;
    alle.forEach((m, i) => {
      if (!stelle.has(m.getAttribute("number"))) stelle.set(m.getAttribute("number"), i);
      z = { ...z };
      for (const attr of kinder(m, "attributes")) angabenLesen(z, attr);
      zustand.push(z);
    });
    for (const l of faulenzerLaeufe(doc)) for (let i = l.start; i <= l.ende; i++) wdh.add(i);
    return { alle, stelle, zustand, wdh };
  }

  function tonartAlter(fifths, schritt) {
    if (fifths > 0) return KREUZE.slice(0, fifths).includes(schritt) ? 1 : 0;
    if (fifths < 0) return KREUZE.split("").reverse().join("").slice(0, -fifths).includes(schritt) ? -1 : 0;
    return 0;
  }

  /* ---------- Noten lesen ---------- */

  function info(note) {
    const p = kind(note, "pitch");
    const tm = kind(note, "time-modification");
    return {
      el: note,
      pause: !!kind(note, "rest"),
      schritt: p ? text(p, "step") : null,
      oktave: p ? Number(text(p, "octave")) : null,
      alter: p ? Number(text(p, "alter", "0")) : 0,
      typ: text(note, "type", "quarter"),
      punkte: kinder(note, "dot").length,
      triole: tm ? Number(text(tm, "actual-notes")) === 3 && Number(text(tm, "normal-notes")) === 2 : false,
      akkord: !!kind(note, "chord"),
      vorschlag: !!kind(note, "grace"),
      stimme: text(note, "voice", "1"),
      dauer: Number(text(note, "duration", "0")),
      ganztakt: !!(kind(note, "rest") && kind(note, "rest").getAttribute("measure") === "yes"),
      kreuz: text(note, "notehead") === "x",
    };
  }

  /** Kopfform Kreuz (Stampfen, Klatschen) an- oder ausschalten; Rückgabe: jetzt Kreuz? Pausen haben keinen Kopf. */
  function kreuzUmschalten(note) {
    if (kind(note, "rest")) return false;
    const alt = kind(note, "notehead");
    if (alt && alt.textContent.trim() === "x") { alt.remove(); return false; }
    if (alt) alt.remove();
    const kopf = note.ownerDocument.createElement("notehead");
    kopf.textContent = "x";
    einordnen(note, kopf);
    return true;
  }

  function noten(m) {
    return kinder(m, "note").map(info);
  }

  /** Taktprüfung: Dauer je Stimme gegen die Taktart. */
  function pruefen(doc, nr, stueck = ueberblick(doc)) {
    const { alle, wdh } = stueck, k = stueck.stelle.get(String(nr)), m = alle[k];
    if (!m) return { ok: true, text: "" };
    const z = stueck.zustand[k];
    const soll = Math.round(TEILE * 4 * z.beats / z.beatType);
    if (m.querySelector("multiple-rest")) return { ok: true, soll, text: "Mehrtaktpause" };
    if (wdh.has(k)) return { ok: true, soll, text: `Faulenzer – wie Takt ${alle[k - 1].getAttribute("number")}` };
    const stimmen = {};
    let nurGanzpause = true;
    for (const n of noten(m)) {
      if (!n.ganztakt) nurGanzpause = false;
      if (n.akkord || n.vorschlag) continue;
      stimmen[n.stimme] = (stimmen[n.stimme] || 0) + n.dauer;
    }
    if (nurGanzpause) return { ok: true, soll, text: "Ganztaktpause" };
    if (!Object.keys(stimmen).length) stimmen[1] = 0;     // nur Vorschläge: Der Takt ist leer
    // Kürzer erlaubt: Auftakt (implicit), erster/letzter Takt, neue Taktart, an Wiederholung/Doppelstrich
    const strich = (t) => t && Array.from(t.querySelectorAll("barline")).some((b) =>
      b.querySelector("repeat") || ["light-light", "light-heavy", "heavy-light"].includes(text(b, "bar-style")));
    const grenze = m.getAttribute("implicit") === "yes" || k === 0 || k === alle.length - 1 ||
      !!m.querySelector("attributes > time") || strich(m) || strich(alle[k - 1]);
    const fehler = [];
    let teiltakt = false;
    for (const [v, ist] of Object.entries(stimmen)) {
      if (ist < soll && grenze) { teiltakt = true; continue; }
      if (ist !== soll) {
        const wer = Object.keys(stimmen).length > 1 ? (v === Object.keys(stimmen).sort()[0] ? " (obere Stimme)" : " (untere Stimme)") : "";
        fehler.push(`${ist > soll ? "Zu lang" : "Zu kurz"} um ${dauerName(Math.abs(ist - soll))}${wer}`);
      }
    }
    const taktart = `${z.beats}/${z.beatType}`;
    return fehler.length ? { ok: false, soll, text: fehler.join(", ") + ` (${taktart}-Takt)` }
                         : { ok: true, soll, text: teiltakt ? `Auftakt bzw. Teiltakt (${taktart})` : `Takt passt (${taktart})` };
  }

  function dauerName(d) {
    const namen = { 384: "eine Ganze", 288: "eine punktierte Halbe", 192: "eine Halbe", 144: "eine punktierte Viertel",
                    96: "eine Viertel", 72: "eine punktierte Achtel", 64: "eine Triolenviertel", 48: "eine Achtel",
                    32: "eine Triolenachtel", 24: "eine Sechzehntel", 12: "eine Zweiunddreißigstel" };
    if (namen[d]) return namen[d];
    return `${(d / TEILE).toLocaleString("de-DE", { maximumFractionDigits: 2 })} Viertel`;
  }

  /* ---------- Noten ändern ---------- */

  function dauerVon(typ, punkte, triole) {
    let d = WERTE[typ] * TEILE;
    let zusatz = d / 2;
    for (let i = 0; i < punkte; i++) { d += zusatz; zusatz /= 2; }
    if (triole) d = d * 2 / 3;
    return Math.round(d);
  }

  /** Alle Töne des Akkords, zu dem note gehört, die Hauptnote zuerst; bei einer einzelnen Note nur sie. */
  function akkordVon(note) {
    let erste = note;
    while (kind(erste, "chord") && erste.previousElementSibling && erste.previousElementSibling.tagName === "note") erste = erste.previousElementSibling;
    const toene = [erste];
    for (let n = erste.nextElementSibling; n && n.tagName === "note" && kind(n, "chord"); n = n.nextElementSibling) toene.push(n);
    return toene;
  }

  /** Notenwert setzen, immer für den ganzen Akkord. */
  function notenwertSetzen(note, typ, punkte, triole) {
    for (const ton of akkordVon(note)) wertSetzen(ton, typ, punkte, triole);
  }

  function wertSetzen(note, typ, punkte, triole) {
    const doc = note.ownerDocument, vorschlag = !!kind(note, "grace");
    let t = kind(note, "type");
    if (!t) { t = doc.createElement("type"); einordnen(note, t); }
    t.textContent = typ;
    if (vorschlag) punkte = triole = 0;                  // ein Vorschlag hat keine eigene Dauer
    for (const d of kinder(note, "dot")) d.remove();
    for (let i = 0; i < punkte; i++) einordnen(note, doc.createElement("dot"));
    const tm = kind(note, "time-modification");
    if (tm) tm.remove();
    if (triole) {
      const neu = doc.createElement("time-modification");
      setzeText(neu, "actual-notes", 3);
      setzeText(neu, "normal-notes", 2);
      einordnen(note, neu);
    }
    const r = kind(note, "rest");
    if (r) r.removeAttribute("measure");
    if (!vorschlag) setzeText(note, "duration", dauerVon(typ, punkte, triole), ["tie", "voice", "type"]);
  }

  function tonhoeheSetzen(note, schritt, oktave, alter) {
    const doc = note.ownerDocument;
    let p = kind(note, "pitch");
    const r = kind(note, "rest");
    if (r) {
      p = doc.createElement("pitch");
      note.replaceChild(p, r);
    }
    setzeText(p, "step", schritt);
    const a = kind(p, "alter");
    if (alter) {
      if (a) a.textContent = String(alter);
      else p.insertBefore(Object.assign(doc.createElement("alter"), { textContent: String(alter) }), kind(p, "octave"));
    } else if (a) {
      a.remove();
    }
    setzeText(p, "octave", oktave);
    const acc = kind(note, "accidental");
    if (acc) acc.remove();               // Darstellung der Vorzeichen übernimmt der Notensatz
  }

  /** Vorzeichen, das an dieser Stelle des Takts für den Ton gilt: das letzte Vorzeichen desselben Tons
   *  (Stufe und Oktave) weiter vorn im Takt, sonst das der Tonart. */
  function geltendesAlter(note, schritt, oktave, fifths) {
    let el = note.previousElementSibling;
    const staff = text(note, "staff", "1");
    while (el) {
      if (el.tagName === "note" && text(el, "staff", "1") === staff) {
        const p = kind(el, "pitch");
        if (p && text(p, "step") === schritt && Number(text(p, "octave")) === oktave) return Number(text(p, "alter", "0"));
      }
      el = el.previousElementSibling;
    }
    return tonartAlter(fifths, schritt);
  }

  /** Tonhöhe um eine Stufe hoch (+1) oder runter (-1); das Vorzeichen richtet sich nach Tonart und
   *  nach Vorzeichen, die vorher im selben Takt für diesen Ton stehen. */
  function stufe(note, richtung, fifths) {
    const n = info(note);
    if (n.pause) return;
    let i = STUFEN.indexOf(n.schritt) + richtung;
    let okt = n.oktave;
    if (i > 6) { i = 0; okt += 1; }
    if (i < 0) { i = 6; okt -= 1; }
    const s = STUFEN[i];
    tonhoeheSetzen(note, s, okt, geltendesAlter(note, s, okt, fifths));
  }

  /* ---------- Sichtbare Vorzeichen ---------- */

  const VORZEICHEN_NAME = { 1: "sharp", "-1": "flat", 0: "natural", 2: "double-sharp", "-2": "flat-flat" };

  /** Sichtbare Vorzeichen (<accidental>) eines Takts aus Tonart und Tonhöhen: Ohne sie zeichnet der
   *  Notensatz kein Vorzeichen. Ein Vorzeichen gilt für denselben Ton bis zum Taktende, übergebundene
   *  Noten bekommen keines. Gibt die am Taktende gültige Tonart zurück. */
  function vorzeichenTakt(m, fifths) {
    const stand = new Map();
    for (const el of Array.from(m.children)) {
      if (el.tagName === "attributes") {
        const k = kind(el, "key");
        if (k) fifths = Number(text(k, "fifths", String(fifths)));
        continue;
      }
      if (el.tagName !== "note") continue;
      for (const a of kinder(el, "accidental")) a.remove();
      const p = kind(el, "pitch");
      if (!p) continue;
      const schritt = text(p, "step"), alter = Number(text(p, "alter", "0"));
      const schl = `${text(el, "staff", "1")}|${schritt}|${text(p, "octave")}`;
      const gilt = stand.has(schl) ? stand.get(schl) : tonartAlter(fifths, schritt);
      if (kinder(el, "tie").some((t) => t.getAttribute("type") === "stop")) continue;
      if (alter !== gilt && VORZEICHEN_NAME[alter] !== undefined) {
        const z = el.ownerDocument.createElement("accidental");
        z.textContent = VORZEICHEN_NAME[alter];
        einordnen(el, z);
      }
      stand.set(schl, alter);
    }
    return fifths;
  }

  function vorzeichenSetzen(doc) {
    let fifths = 0;
    for (const m of takte(doc)) fifths = vorzeichenTakt(m, fifths);
  }

  function vorzeichen(note, alter) {
    const n = info(note);
    if (n.pause) return;
    for (const el of haltekette(note)) tonhoeheSetzen(el, n.schritt, n.oktave, alter);      // übergebundene Noten klingen gleich
  }

  /** Tonhöhe für eine neue Note an dieser Stelle: wie die letzte davor, sonst wie die nächste danach, sonst die Mittellinie. */
  function tonVorlage(note) {
    const doc = note.ownerDocument, m = note.parentNode, z = zustandBei(doc, m.getAttribute("number"));
    const alle = takte(doc).flatMap((x) => kinder(x, "note")), i = alle.indexOf(note), klingt = (x) => !!kind(x, "pitch");
    const v = alle.slice(0, i).reverse().find(klingt) || alle.slice(i + 1).find(klingt);
    const p = v ? info(v) : null;
    const [schritt, oktave] = p ? [p.schritt, p.oktave] : { G2: ["B", 4], F4: ["D", 3], C3: ["C", 4], C4: ["A", 3] }[z.schluessel] || ["B", 4];
    // ein Vorzeichen gilt nur bis zum Taktende, danach wieder die Tonart
    return { schritt, oktave, alter: p && v.parentNode === m ? p.alter : tonartAlter(z.fifths, schritt) };
  }

  /** Note zur Pause machen (den ganzen Akkord, gleich welcher Ton gewählt ist) oder umgekehrt. Rückgabe: die Pause oder Note. */
  function pauseUmschalten(note) {
    const doc = note.ownerDocument, toene = akkordVon(note);
    note = toene[0];
    const n = info(note);
    if (n.pause) {
      const v = tonVorlage(note);
      tonhoeheSetzen(note, v.schritt, v.oktave, v.alter);
      if (!kind(note, "type")) {                       // Ganztaktpause hatte keinen Notenwert
        const passend = [["whole", 0], ["half", 1], ["half", 0], ["quarter", 1], ["quarter", 0], ["eighth", 1], ["eighth", 0]]
          .find(([t, p]) => dauerVon(t, p, false) === n.dauer) || ["whole", 0];
        notenwertSetzen(note, passend[0], passend[1], false);
      }
    } else {
      boegenVor(doc, new Set(toene));                  // eine Pause trägt keine Bögen …
      for (const ton of toene.slice(1)) ton.remove();  // … und hat keine Akkordtöne
      const p = kind(note, "pitch");
      note.replaceChild(doc.createElement("rest"), p);
      if (kind(note, "grace")) { kind(note, "grace").remove(); notenwertSetzen(note, text(note, "type", "eighth"), 0, false); }
      for (const k of ["accidental", "notehead"]) if (kind(note, k)) kind(note, k).remove();
      for (const a of artikulationen(note)) if (a !== "fermata") artikulationEntfernen(note, a);
    }
    return note;
  }

  function loeschen(note) {
    boegenVor(note.ownerDocument, new Set([note]));
    if (kinder(note.parentNode, "note").length < 2) {    // die einzige Note: Der Takt wird leer
      ganztaktpause(note, zustandBei(note.ownerDocument, note.parentNode.getAttribute("number")));
      return;
    }
    const [haupt, naechste] = akkordVon(note);
    if (note === haupt && naechste) {                    // der nächste Akkordton wird Hauptnote und bekommt ihre Zeichen
      kind(naechste, "chord").remove();
      const nt = kind(note, "notations"), ziel = kind(naechste, "notations");
      if (nt && ziel) ziel.prepend(...nt.children);
      else if (nt) einordnen(naechste, nt);
    }
    note.remove();
  }

  function einfuegenNach(note) {
    if (info(note).ganztakt) {                           // leerer Takt: Aus der Pause wird die erste Note
      pauseUmschalten(note);
      notenwertSetzen(note, "quarter", 0, false);
      return note;
    }
    const kopie = note.cloneNode(true);
    const c = kind(kopie, "chord");
    if (c) c.remove();
    for (const b of kinder(kopie, "beam")) b.remove();
    for (const n of Array.from(kopie.querySelectorAll("tie, tied, slur, tuplet, fermata"))) n.remove();
    akkordVon(note).pop().after(kopie);                  // hinter den ganzen Akkord der Vorlage
    return kopie;
  }

  /* ---------- Ganze Takte: einfügen, löschen, Länge einer Mehrtaktpause ---------- */

  /** Block, zu dem Takt nr gehört: eine Mehrtaktpause (N Takte in der Datei) oder der Takt allein.
   *  {start, ende} als Indizes in takte(doc), oder null. */
  function taktBlock(doc, nr) {
    const alle = takte(doc);
    const i = alle.findIndex((m) => m.getAttribute("number") === String(nr));
    if (i < 0) return null;
    for (let k = 0; k <= i; k++) {
      const mr = alle[k].querySelector("attributes > measure-style > multiple-rest");
      const n = mr ? Math.max(1, Math.min(Number(mr.textContent) || 1, alle.length - k)) : 1;
      if (i <= k + n - 1) return { start: k, ende: k + n - 1 };
      k += n - 1;
    }
    return { start: i, ende: i };
  }

  /** Takte fortlaufend nummerieren (Auftakt bleibt Takt 0). Rückgabe: Map alte Nummer -> neue Nummer
   *  für die Takte, die es vorher schon gab (neue Takte tragen keine alte Nummer). */
  function nummerieren(doc, alteNummern) {
    const alle = takte(doc);
    const karte = new Map();
    const auftakt = alle.length && alle[0].getAttribute("implicit") === "yes";
    alle.forEach((m, k) => {
      const neu = auftakt ? k : k + 1;
      const alt = alteNummern.get(m);
      if (alt !== undefined) karte.set(alt, neu);
      m.setAttribute("number", String(neu));
    });
    return karte;
  }

  function alteNummern(doc) {
    return new Map(takte(doc).map((m) => [m, Number(m.getAttribute("number"))]));
  }

  function pausentakt(doc, vorlageNr) {
    const z = zustandBei(doc, vorlageNr);
    const m = doc.createElement("measure");
    m.setAttribute("number", "0");
    m.appendChild(ganztaktpause(doc.createElement("note"), z));
    return m;
  }

  /** <note> zur Ganztaktpause machen (z: was im Takt gilt). */
  function ganztaktpause(note, z) {
    const stimme = text(note, "voice", "1"), rest = note.ownerDocument.createElement("rest");
    rest.setAttribute("measure", "yes");
    note.replaceChildren(rest);
    setzeText(note, "duration", Math.round(TEILE * 4 * z.beats / z.beatType));
    setzeText(note, "voice", stimme);
    return note;
  }

  /** Angabe (Taktart, Tonart, Schlüssel …) an ihren Platz am Taktanfang setzen: in <attributes> vor der ersten Note,
   *  hinter Zeilenumbruch und linkem Taktstrich. */
  function attributEinsetzen(m, el) {
    let ziel = vordereAttribute(m).pop();
    if (!ziel) {
      ziel = m.ownerDocument.createElement("attributes");
      m.insertBefore(ziel, Array.from(m.children).find((k) => !["print", "barline"].includes(k.tagName) ||
        (k.tagName === "barline" && k.getAttribute("location") !== "left")) || null);
    }
    einordnen(ziel, el);
  }

  function hatAttribut(m, name) {
    return kinder(m, "attributes").some((a) => kind(a, name));
  }

  /** <attributes> am Taktanfang, vor der ersten Note. */
  function vordereAttribute(m) {
    const note = kind(m, "note");
    return kinder(m, "attributes").filter((a) => !note || a.compareDocumentPosition(note) & 4);        // 4 = note folgt auf a
  }

  function strich(m, ort) {
    return kinder(m, "barline").find((b) => (b.getAttribute("location") || "right") === ort) || null;
  }

  /** Taktstrich eines Takts; fehlt er, wird er angelegt. */
  function strichAnlegen(m, ort) {
    let b = strich(m, ort);
    if (!b) {
      b = m.ownerDocument.createElement("barline");
      b.setAttribute("location", ort);
      if (ort === "left") m.insertBefore(b, m.firstChild); else m.appendChild(b);
    }
    return b;
  }

  /** Inhalt eines Taktstrichs in den gleichartigen Taktstrich von ziel übernehmen. */
  function strichUebernehmen(b, ziel, ort) {
    const z = strichAnlegen(ziel, ort);
    for (const k of Array.from(b.children)) {
      if (k.tagName === "bar-style") for (const alt of kinder(z, "bar-style")) alt.remove();
      if (k.tagName === "repeat" && kinder(z, "repeat").some((r) => r.getAttribute("direction") === k.getAttribute("direction"))) k.remove();
      else einordnen(z, k);
    }
    b.remove();
  }

  /** Neuen Takt (Ganztaktpause) hinter Takt nr einfügen – bei einer Mehrtaktpause hinter dem ganzen
   *  Block. Rückgabe: {nr: Nummer des neuen Takts, karte: alte -> neue Nummern}. */
  function taktEinfuegenNach(doc, nr) {
    const block = taktBlock(doc, nr);
    if (!block) return null;
    const alle = takte(doc);
    const ref = alle[block.ende], danach = alle[block.ende + 1] || null;
    faulenzerAufloesen(doc, ref.getAttribute("number"));
    if (danach) faulenzerAufloesen(doc, danach.getAttribute("number"));
    const alt = alteNummern(doc);
    const neu = pausentakt(doc, ref.getAttribute("number"));
    ref.parentNode.insertBefore(neu, danach);
    // Schlussstrich bleibt am Ende des Stücks
    const rechts = strich(ref, "right");
    if (!danach && rechts && !kind(rechts, "repeat") && !kind(rechts, "ending")) strichUebernehmen(rechts, neu, "right");
    const karte = nummerieren(doc, alt);
    return { nr: Number(neu.getAttribute("number")), karte };
  }

  /** Takt nr löschen (eine Mehrtaktpause als Ganzes). Taktart, Tonart, Schlüssel, Zeilenumbruch und
   *  Wiederholungszeichen wandern in die Nachbartakte. Rückgabe: {nr: Takt, der an die Stelle rückt,
   *  karte} oder null (der letzte verbliebene Takt lässt sich nicht löschen). */
  function taktLoeschen(doc, nr) {
    const block = taktBlock(doc, nr);
    let alle = takte(doc);
    if (!block || block.ende - block.start + 1 >= alle.length) return null;
    faulenzerAufloesen(doc, alle[block.start].getAttribute("number"));
    if (alle[block.ende + 1]) faulenzerAufloesen(doc, alle[block.ende + 1].getAttribute("number"));
    alle = takte(doc);
    const erster = alle[block.start], letzter = alle[block.ende];
    const davor = alle[block.start - 1] || null, danach = alle[block.ende + 1] || null;
    const alt = alteNummern(doc);
    // Volte, die nur diesen Block umfasst, entfällt
    const l = strich(erster, "left"), r = strich(letzter, "right");
    const anfang = l ? kinder(l, "ending") : [], ende = r ? kinder(r, "ending") : [];
    for (const a of anfang) {
      const partner = ende.find((e) => e.getAttribute("number") === a.getAttribute("number"));
      if (partner) { a.remove(); partner.remove(); }
    }
    // ebenso eine Wiederholung, die nur aus diesem Block besteht
    const vor = l && kinder(l, "repeat").find((x) => x.getAttribute("direction") === "forward");
    const zurueck = r && kinder(r, "repeat").find((x) => x.getAttribute("direction") === "backward");
    if (vor && zurueck) {
      for (const [b, x] of [[l, vor], [r, zurueck]]) {
        x.remove();
        for (const st of kinder(b, "bar-style")) if (["heavy-light", "light-heavy"].includes(st.textContent.trim())) st.remove();
      }
    }
    if (danach) {
      if (l && l.children.length) strichUebernehmen(l, danach, "left");
      for (const p_ of kinder(erster, "print")) if (!kind(danach, "print")) danach.insertBefore(p_, danach.firstChild);
      // Angaben, die ab hier gelten (im gelöschten Block gesetzt), gelten weiter
      for (const m of alle.slice(block.start, block.ende + 1)) {
        for (const attr of kinder(m, "attributes")) {
          for (const name of ["divisions", "key", "time", "clef"]) {
            const el = kind(attr, name);
            if (el && !hatAttribut(danach, name)) attributEinsetzen(danach, el);
          }
          // hier endete eine Taktwiederholung (%): Die Marke rückt weiter, sonst wiederholten sich alle folgenden Takte
          const ende = attr.querySelector('measure-style > measure-repeat[type="stop"]');
          if (ende && !danach.querySelector("attributes > measure-style > measure-repeat")) attributEinsetzen(danach, ende.parentNode);
        }
      }
      if (erster.getAttribute("implicit") === "yes") danach.removeAttribute("implicit");
    }
    if (davor && r && r.children.length) strichUebernehmen(r, davor, "right");
    boegenVor(doc, new Set(alle.slice(block.start, block.ende + 1).flatMap((m) => kinder(m, "note"))));
    gabelnVor(doc, new Set(alle.slice(block.start, block.ende + 1)));
    for (const m of alle.slice(block.start, block.ende + 1)) m.remove();
    const karte = nummerieren(doc, alt);
    const bleibt = danach || davor;
    return { nr: Number(bleibt.getAttribute("number")), karte };
  }

  /** Länge der Pause ab Takt nr setzen (1 = einzelne Ganztaktpause). Geht für eine Mehrtaktpause und
   *  für einen Takt, der nur eine Ganztaktpause enthält. Rückgabe: {nr, karte} oder null. */
  function mehrtaktpauseSetzen(doc, nr, anzahl) {
    const block = taktBlock(doc, nr);
    if (!block || !(anzahl >= 1) || anzahl > 200) return null;
    const alle = takte(doc);
    const erster = alle[block.start];
    const nurPause = noten(erster).every((n) => n.pause && n.ganztakt) && noten(erster).length > 0;
    if (!nurPause) return null;
    const jetzt = block.ende - block.start + 1;
    anzahl = Math.round(anzahl);
    if (anzahl === jetzt) return { nr: Number(erster.getAttribute("number")), karte: nummerieren(doc, alteNummern(doc)) };
    const alt = alteNummern(doc);
    const rechts = strich(alle[block.ende], "right");
    let letzter = alle[block.ende];
    if (anzahl > jetzt) {
      for (let k = jetzt; k < anzahl; k++) {
        const neu = pausentakt(doc, erster.getAttribute("number"));
        letzter.parentNode.insertBefore(neu, letzter.nextSibling);
        letzter = neu;
      }
    } else {
      gabelnVor(doc, new Set(alle.slice(block.start + anzahl, block.ende + 1)));
      for (let k = jetzt; k > anzahl; k--) {
        const weg = letzter;
        letzter = takte(doc)[block.start + k - 2];
        weg.remove();
      }
    }
    if (rechts && rechts.parentNode !== letzter) {
      if (rechts.parentNode) rechts.remove();
      const ziel = strich(letzter, "right");
      if (ziel) ziel.remove();
      letzter.appendChild(rechts);
    }
    let stil = erster.querySelector("attributes > measure-style > multiple-rest");
    if (anzahl === 1) {
      if (stil) { const ms = stil.parentNode; stil.remove(); if (!ms.children.length) { const a = ms.parentNode; ms.remove(); if (!a.children.length) a.remove(); } }
    } else {
      if (!stil) {
        const ms = doc.createElement("measure-style");
        stil = doc.createElement("multiple-rest");
        ms.appendChild(stil);
        attributEinsetzen(erster, ms);
      }
      stil.textContent = String(anzahl);
    }
    const karte = nummerieren(doc, alt);
    return { nr: Number(erster.getAttribute("number")), karte };
  }

  /** Länge der Mehrtaktpause, in der Takt nr liegt (1 = einzelner Takt); 0, wenn der Takt Noten hat. */
  function pausenLaenge(doc, nr) {
    const block = taktBlock(doc, nr);
    if (!block) return 0;
    const erster = takte(doc)[block.start];
    const n = noten(erster);
    return n.length && n.every((x) => x.pause && x.ganztakt) ? block.ende - block.start + 1 : 0;
  }

  /* ---------- Taktart und Tonart ändern ---------- */

  const TONARTEN = { "-7": "Ces-Dur, as-Moll", "-6": "Ges-Dur, es-Moll", "-5": "Des-Dur, b-Moll", "-4": "As-Dur, f-Moll",
                     "-3": "Es-Dur, c-Moll", "-2": "B-Dur, g-Moll", "-1": "F-Dur, d-Moll", 0: "C-Dur, a-Moll", 1: "G-Dur, e-Moll",
                     2: "D-Dur, h-Moll", 3: "A-Dur, fis-Moll", 4: "E-Dur, cis-Moll", 5: "H-Dur, gis-Moll", 6: "Fis-Dur, dis-Moll",
                     7: "Cis-Dur, ais-Moll" };

  /** Tonart, wie man sie auf dem Blatt sieht: „2 ♭ (B-Dur, g-Moll)“, kurz: „2 ♭“. */
  function tonartText(fifths, kurz = false) {
    const zeichen = fifths ? `${Math.abs(fifths)} ${fifths < 0 ? "♭" : "♯"}` : "ohne ♭/♯";
    return kurz ? zeichen : `${zeichen} (${TONARTEN[fifths] || "?"})`;
  }

  /** Taktart, wie man sie auf dem Blatt sieht: „3/4“, „C (4/4)“, „¢ (2/2)“. */
  function taktartText(z) {
    const zeichen = { common: "C", cut: "¢" }[z.symbol];
    return zeichen ? `${zeichen} (${z.beats}/${z.beatType})` : `${z.beats}/${z.beatType}`;
  }

  /** Taktart und Tonart in Takt nr (bei einer Mehrtaktpause an ihrem Anfang): was gilt, was ohne eine neue Angabe gälte
   *  (vorher; null am Anfang des Stücks), ob sie dort neu angegeben sind und bis zu welchem Takt sie gelten. */
  function angabenBei(doc, nr) {
    const block = taktBlock(doc, nr);
    if (!block) return null;
    const alle = takte(doc), nummer = (k) => Number(alle[k].getAttribute("number"));
    const bis = (name) => {
      let k = block.start;
      while (k + 1 < alle.length && !hatAttribut(alle[k + 1], name)) k += 1;
      return nummer(k);
    };
    const neu = (name) => vordereAttribute(alle[block.start]).some((a) => kind(a, name));
    return { index: block.start, takt: nummer(block.start), letzter: nummer(alle.length - 1),
             gilt: zustandBei(doc, nummer(block.start), true), vorher: block.start ? zustandBei(doc, nummer(block.start - 1)) : null,
             neueTaktart: neu("time"), neueTonart: neu("key"), neuerSchluessel: neu("clef"),
             taktartBis: bis("time"), tonartBis: bis("key"), schluesselBis: bis("clef") };
  }

  function attributEntfernen(m, name) {
    for (const a of vordereAttribute(m)) {
      for (const el of kinder(a, name)) el.remove();
      if (!a.children.length) a.remove();
    }
  }

  /** Taktart ab Takt nr: neu = { beats, beatType, symbol } oder null (wie davor). Ganztaktpausen dauern danach so lange wie
   *  der neue Takt, die Noten bleiben. Gilt bis zur nächsten Taktangabe. false: Es war nichts zu ändern. */
  function taktartSetzen(doc, nr, neu) {
    const a = angabenBei(doc, nr);
    if (!a) return false;
    const gleich = (x, y) => x.beats === y.beats && x.beatType === y.beatType && (x.symbol || "") === (y.symbol || "");
    if (neu && a.vorher && gleich(neu, a.vorher)) neu = null;
    if (neu ? a.neueTaktart && gleich(neu, a.gilt) : !a.vorher || !a.neueTaktart) return false;
    const alle = takte(doc), m = alle[a.index];
    attributEntfernen(m, "time");
    if (neu) {
      const t = doc.createElement("time");
      if (neu.symbol) t.setAttribute("symbol", neu.symbol);
      setzeText(t, "beats", neu.beats);
      setzeText(t, "beat-type", neu.beatType);
      attributEinsetzen(m, t);
    }
    const z = neu || a.vorher;
    for (let k = a.index; k < alle.length && (k === a.index || !hatAttribut(alle[k], "time")); k++) {
      for (const n of kinder(alle[k], "note")) {
        if (n.querySelector('rest[measure="yes"]')) setzeText(n, "duration", Math.round(TEILE * 4 * z.beats / z.beatType));
      }
    }
    balkenSetzen(doc);
    return true;
  }

  /** Tonart ab Takt nr (neu = Quinten, −2 für zwei b) oder null (wie davor); gilt bis zur nächsten Tonart. Das Notenbild
   *  bleibt, wie es gedruckt ist: Töne ohne eigenes Vorzeichen folgen der neuen Tonart, Töne mit Vorzeichen (und
   *  dieselben Töne danach im Takt) behalten ihre Höhe. false: Es war nichts zu ändern. */
  function tonartSetzen(doc, nr, neu) {
    const a = angabenBei(doc, nr);
    if (!a) return false;
    if (neu !== null && a.vorher && neu === a.vorher.fifths) neu = null;
    if (neu === null ? !a.vorher || !a.neueTonart : a.neueTonart && neu === a.gilt.fifths) return false;
    const alt = a.gilt.fifths, ziel = neu === null ? a.vorher.fifths : neu;
    const alle = takte(doc);
    const ton = (el, p) => `${text(el, "staff", "1")}|${text(p, "step")}|${text(p, "octave")}`;
    const bogen = (el, art) => kinder(el, "tie").some((t) => t.getAttribute("type") === art);
    const gebunden = new Map();                          // Töne mit offenem Haltebogen: Der zweite klingt wie der erste
    for (let k = Math.max(0, a.index - 1); k < alle.length; k++) {
      const gilt = k >= a.index && (k === a.index || !hatAttribut(alle[k], "key")), gesetzt = new Set();
      for (const el of kinder(alle[k], "note")) {
        const p = kind(el, "pitch");
        if (!p) continue;
        const name = ton(el, p), schritt = text(p, "step");
        let alter = Number(text(p, "alter", "0"));
        if (k >= a.index && bogen(el, "stop") && gebunden.has(name)) alter = gebunden.get(name);
        else if (gilt && alter !== tonartAlter(alt, schritt)) gesetzt.add(name);
        else if (gilt && !gesetzt.has(name)) alter = tonartAlter(ziel, schritt);
        if (alter) setzeText(p, "alter", alter, ["octave"]);
        else if (kind(p, "alter")) kind(p, "alter").remove();
        if (bogen(el, "start")) gebunden.set(name, alter); else gebunden.delete(name);
      }
      if (k > a.index && !gilt) break;                   // der erste Takt danach nur wegen der Haltebögen
    }
    attributEntfernen(alle[a.index], "key");
    if (neu !== null) {
      const key = doc.createElement("key");
      setzeText(key, "fifths", neu);
      attributEinsetzen(alle[a.index], key);
    }
    faulenzerAktualisieren(doc);
    vorzeichenSetzen(doc);
    return true;
  }

  const SCHLUESSEL = { G2: "Violinschlüssel", F4: "Bassschlüssel", C4: "Tenorschlüssel", C3: "Altschlüssel" };

  /** Ton auf der untersten Notenlinie als Zahl (7 × Oktave + Stufe): Violinschlüssel e' = 30, Bassschlüssel G = 18. */
  function untersteLinie(schluessel) {
    return ({ G: 32, F: 24, C: 28 }[schluessel[0]] ?? 32) - 2 * (Number(schluessel[1] || 2) - 1);
  }

  /** Schlüssel ab Takt nr: neu = "G2", "F4" … oder null (wie davor); gilt bis zum nächsten Schlüssel. Die Noten bleiben auf
   *  ihren Linien und heißen danach anders; Töne ohne eigenes Vorzeichen folgen der Tonart. false: Es war nichts zu ändern. */
  function schluesselAendern(doc, nr, neu) {
    const a = angabenBei(doc, nr);
    if (!a) return false;
    if (neu !== null && a.vorher && neu === a.vorher.schluessel) neu = null;
    if (neu === null ? !a.vorher || !a.neuerSchluessel : a.neuerSchluessel && neu === a.gilt.schluessel) return false;
    const alle = takte(doc), schritte = untersteLinie(neu === null ? a.vorher.schluessel : neu) - untersteLinie(a.gilt.schluessel);
    let fifths = a.gilt.fifths, fertig = false;
    for (let k = a.index; k < alle.length && !fertig; k++) {
      const gesetzt = new Set();
      let vorn = k === a.index;
      for (const el of alle[k].children) {
        if (el.tagName === "attributes") {
          if (kind(el, "clef") && !vorn) { fertig = true; break; }
          if (kind(el, "key")) fifths = Number(text(kind(el, "key"), "fifths", "0"));
        }
        const p = el.tagName === "note" ? kind(el, "pitch") : null;
        if (el.tagName === "note") vorn = false;
        if (!p) continue;
        const schritt = text(p, "step"), name = `${text(el, "staff", "1")}|${schritt}|${text(p, "octave")}`;
        let alter = Number(text(p, "alter", "0"));
        const ton = STUFEN.indexOf(schritt) + 7 * Number(text(p, "octave")) + schritte;
        const stufe_ = STUFEN[((ton % 7) + 7) % 7];
        if (alter !== tonartAlter(fifths, schritt)) gesetzt.add(name);
        else if (!gesetzt.has(name)) alter = tonartAlter(fifths, stufe_);
        setzeText(p, "step", stufe_);
        setzeText(p, "octave", Math.floor(ton / 7));
        if (alter) setzeText(p, "alter", alter, ["octave"]); else if (kind(p, "alter")) kind(p, "alter").remove();
      }
    }
    attributEntfernen(alle[a.index], "clef");
    if (neu !== null) {
      const c = doc.createElement("clef");
      setzeText(c, "sign", neu[0]);
      setzeText(c, "line", neu[1]);
      attributEinsetzen(alle[a.index], c);
    }
    faulenzerAktualisieren(doc);
    boegenRichten(doc);
    vorzeichenSetzen(doc);
    return true;
  }

  /* ---------- Bögen und Vorschläge ---------- */

  /** Töne je Stimme nacheinander: { stimmen: [[{ toene: [Note, Akkordtöne …], pause, vorschlag, takt }, …], …], stelle: Note ->
   *  { folge, i } }. Faulenzer-Takte zählen als Pause: Dorthin reicht kein Bogen. */
  function tonfolgen(doc) {
    const stimmen = new Map(), stelle = new Map(), laeufe = faulenzerLaeufe(doc);
    takte(doc).forEach((m, k) => {
      const wdh = laeufe.some((l) => k >= l.start && k <= l.ende);
      for (const el of kinder(m, "note")) {
        const name = `${text(el, "staff", "1")}|${text(el, "voice", "1")}`;
        if (!stimmen.has(name)) stimmen.set(name, []);
        const folge = stimmen.get(name), letzter = folge[folge.length - 1];
        if (kind(el, "chord") && letzter && letzter.takt === k) letzter.toene.push(el);
        else folge.push({ toene: [el], pause: wdh || !!kind(el, "rest"), vorschlag: !!kind(el, "grace"), takt: k });
        stelle.set(el, { folge, i: folge.length - 1 });
      }
    });
    return { stimmen: Array.from(stimmen.values()), stelle };
  }

  function tonlage(el) {
    const p = kind(el, "pitch");
    return p ? text(p, "step") + text(p, "octave") : "";
  }

  /** Stelle des nächsten Tons nach i, ohne Vorschläge; −1, wenn eine Pause oder das Ende der Stimme kommt. */
  function naechsterTon(folge, i) {
    let j = i + 1;
    while (folge[j] && folge[j].vorschlag) j++;
    return folge[j] && !folge[j].pause && folge[j].takt - folge[i].takt <= 1 ? j : -1;
  }

  function notationen(el) {
    let nt = kind(el, "notations");
    if (!nt) { nt = el.ownerDocument.createElement("notations"); einordnen(el, nt); }
    return nt;
  }

  function hatMarke(el, name, art) {
    return kinder(el, "notations").some((nt) => kinder(nt, name).some((b) => b.getAttribute("type") === art));
  }

  /** Ende eines Halte- oder Bindebogens an eine Note schreiben oder entfernen (name = "tied" oder "slur", art = "start"
   *  oder "stop"). Trägt eine Note beides, steht „stop“ vor „start“. */
  function marke(el, name, art, an) {
    const stellen = kinder(el, "notations").map((nt) => [nt, name]);
    if (name === "tied") stellen.push([el, "tie"]);                          // <tied> wird gezeichnet, <tie> klingt
    for (const [eltern, tag] of stellen) for (const b of kinder(eltern, tag)) if (b.getAttribute("type") === art) b.remove();
    if (!an) return;
    for (const [eltern, tag] of name === "tied" ? [[notationen(el), name], [el, "tie"]] : [[notationen(el), name]]) {
      const b = el.ownerDocument.createElement(tag), anfang = kind(eltern, tag);
      b.setAttribute("type", art);
      if (tag === "slur") b.setAttribute("number", "1");
      if (art === "stop" && anfang) eltern.insertBefore(b, anfang);
      else if (eltern === el) einordnen(el, b);
      else eltern.appendChild(b);
    }
  }

  /** Bindebögen einer Stimme als Stellen in ihrer Folge: [{ von, bis }]. */
  function bindeboegen(folge) {
    const aus = [], offen = new Map();
    folge.forEach((e, i) => {
      const alle = e.toene.flatMap((el) => (kind(el, "notations") ? kinder(el, "notations").flatMap((nt) => kinder(nt, "slur")) : []));
      for (const b of alle) {
        const nr = b.getAttribute("number") || "1";
        if (b.getAttribute("type") === "stop" && offen.has(nr)) { aus.push({ von: offen.get(nr), bis: i }); offen.delete(nr); }
      }
      for (const b of alle) if (b.getAttribute("type") === "start") offen.set(b.getAttribute("number") || "1", i);
    });
    return aus;
  }

  function bogenWeg(folge, b) {
    for (const el of folge[b.von].toene) marke(el, "slur", "start", false);
    for (const el of folge[b.bis].toene) marke(el, "slur", "stop", false);
  }

  function bogenHin(folge, von, bis) {
    marke(folge[von].toene[0], "slur", "start", true);
    marke(folge[bis].toene[0], "slur", "stop", true);
  }

  /** Bindebogen, der bei Stelle i beginnt; sonst einer, der darüber liegt oder dort endet. */
  function bogenUeber(folge, i) {
    const alle = bindeboegen(folge);
    return alle.find((b) => b.von === i) || alle.find((b) => b.von < i && i <= b.bis) || null;
  }

  function alterVon(el) {
    return Number(text(kind(el, "pitch"), "alter", "0"));
  }

  /** Ein Bogen über genau zwei Noten (oder Akkorde) gleicher Höhe ist ein Haltebogen – außer die zweite wird neu angestoßen
   *  (Punkt, Strich, Akzent). Hinter dem Taktstrich braucht sie dafür kein eigenes Vorzeichen: cis ⌒ c klingt dort als cis
   *  weiter; steht ein neues Vorzeichen davor, sind es zwei Töne. */
  function istHaltebogen(folge, von, bis) {
    const a = folge[von], b = folge[bis];
    if (bis !== von + 1 || a.vorschlag || a.toene.length !== b.toene.length) return false;
    if (b.toene.some((el) => artikulationen(el).some((x) => x !== "fermata"))) return false;
    return a.toene.every((x) => {
      const y = b.toene.find((q) => tonlage(q) === tonlage(x));
      if (!y || alterVon(x) === alterVon(y)) return !!y;
      const m = y.parentNode;
      return a.takt !== b.takt && alterVon(y) === tonartAlter(zustandBei(m.ownerDocument, m.getAttribute("number")).fifths, text(kind(y, "pitch"), "step"));
    });
  }

  /** Kürzester Bindebogen ab Stelle von: bis zur nächsten Note, bei gleicher Höhe bis zur übernächsten; −1: geht nicht. */
  function kleinsterBogen(folge, von) {
    const bis = naechsterTon(folge, von);
    return bis >= 0 && istHaltebogen(folge, von, bis) ? naechsterTon(folge, bis) : bis;
  }

  /** Ende des Bogens b, wenn er um einen Ton kürzer wird (nie auf einer Pause oder einem Vorschlag); −1: kürzer geht nicht. */
  function kuerzeresEnde(folge, b) {
    let j = b.bis - 1;
    while (j > b.von && (folge[j].vorschlag || folge[j].pause)) j -= 1;
    return j > b.von && !istHaltebogen(folge, b.von, j) ? j : -1;
  }

  /** Ton der nächsten Note, an den sich el binden lässt (gleiche Stufe und Oktave), oder null. */
  function haltepartner(folge, i, el) {
    const j = naechsterTon(folge, i);
    return j === i + 1 && !folge[i].vorschlag && tonlage(el) ? folge[j].toene.find((x) => tonlage(x) === tonlage(el)) || null : null;
  }

  /** Alle Noten, die über Haltebögen mit dieser verbunden sind (sie selbst eingeschlossen). */
  function haltekette(el) {
    const { stelle } = tonfolgen(el.ownerDocument), s = stelle.get(el), aus = [el];
    if (!s) return aus;
    for (let i = s.i, x = el; hatMarke(x, "tied", "start"); i++) {
      x = haltepartner(s.folge, i, x);
      if (!x) break;
      aus.push(x);
    }
    for (let i = s.i, x = el; i > 0 && hatMarke(x, "tied", "stop"); i--) {
      const davor = s.folge[i - 1].toene.find((y) => hatMarke(y, "tied", "start") && haltepartner(s.folge, i - 1, y) === x);
      if (!davor) break;
      aus.unshift(x = davor);
    }
    return aus;
  }

  /** Bevor Noten verschwinden (gelöscht, zur Pause gemacht): Bindebögen auf die übrigen Noten verkürzen, Haltebögen lösen. */
  function boegenVor(doc, weg) {
    const { stimmen, stelle } = tonfolgen(doc);
    const bleibt = (e) => e.toene.some((el) => !weg.has(el));
    for (const folge of stimmen) {
      for (const b of bindeboegen(folge)) {
        const rest = [];
        for (let i = b.von; i <= b.bis; i++) if (bleibt(folge[i]) && !folge[i].pause) rest.push(i);
        const beruehrt = [b.von, b.bis].some((i) => folge[i].toene.some((el) => weg.has(el)));
        if (!beruehrt) continue;
        bogenWeg(folge, b);
        if (rest.length > 1) {
          for (const [i, art] of [[rest[0], "start"], [rest[rest.length - 1], "stop"]]) marke(folge[i].toene.find((el) => !weg.has(el)), "slur", art, true);
        }
      }
    }
    for (const el of weg) {
      const s = stelle.get(el);
      if (!s) continue;
      const danach = haltepartner(s.folge, s.i, el), davor = s.i > 0 && s.folge[s.i - 1].toene.find((x) => haltepartner(s.folge, s.i - 1, x) === el);
      if (danach && hatMarke(el, "tied", "start")) marke(danach, "tied", "stop", false);
      if (davor && hatMarke(el, "tied", "stop")) marke(davor, "tied", "start", false);
      for (const art of ["start", "stop"]) for (const name of ["tied", "slur"]) marke(el, name, art, false);
    }
  }

  /** Nach einer Änderung: Haltebögen verbinden nur gleiche Töne, die aufeinander folgen. Passt die Höhe nicht mehr, ist der
   *  gedruckte Bogen ein Bindebogen; umgekehrt wird ein Bindebogen zwischen zwei gleichen Tönen zum Haltebogen (homr
   *  unterscheidet beide nur nach der gelesenen Höhe). Übergebundene Töne klingen wie der erste, lose Enden fallen weg. */
  function boegenRichten(doc) {
    const ohne = (el) => !kind(el, "notations") && !kind(el, "tie");            // die meisten Noten: schnell weiter
    for (const folge of tonfolgen(doc).stimmen) {
      for (const b of bindeboegen(folge)) {
        if (!istHaltebogen(folge, b.von, b.bis)) continue;
        bogenWeg(folge, b);
        for (const el of folge[b.von].toene) marke(el, "tied", "start", true);
        for (const el of folge[b.bis].toene) marke(el, "tied", "stop", true);
      }
      const gueltig = new Set();
      folge.forEach((e, i) => {
        for (const el of e.toene) {
          if (ohne(el) || (!hatMarke(el, "tied", "start") && !kinder(el, "tie").some((t) => t.getAttribute("type") === "start"))) continue;
          const partner = e.pause ? null : haltepartner(folge, i, el);
          if (partner) {
            marke(partner, "tied", "stop", true);
            gueltig.add(partner);
            const a = alterVon(el), p = kind(partner, "pitch");
            if (a) setzeText(p, "alter", a, ["octave"]); else if (kind(p, "alter")) kind(p, "alter").remove();
            continue;
          }
          marke(el, "tied", "start", false);
          const j = e.pause ? -1 : naechsterTon(folge, i);
          if (j >= 0 && !bindeboegen(folge).some((b) => b.von <= i && b.bis >= j)) bogenHin(folge, i, j);
        }
      });
      const boegen = bindeboegen(folge), von = new Set(boegen.map((b) => b.von)), bis = new Set(boegen.map((b) => b.bis));
      folge.forEach((e, i) => {                            // lose Enden
        for (const el of e.toene) {
          if (ohne(el)) continue;
          if (!gueltig.has(el)) marke(el, "tied", "stop", false);
          if (!von.has(i)) marke(el, "slur", "start", false);
          if (!bis.has(i)) marke(el, "slur", "stop", false);
        }
      });
    }
  }

  /** Bögen und Vorschlag an einer Note: { halten: Haltebogen zur nächsten Note, haltenGeht, binden: { noten, bis: Taktnummer,
   *  kuerzer, laenger } oder null, bindenGeht, vorschlagGeht }. */
  function boegenBei(doc, el) {
    const s = tonfolgen(doc).stelle.get(el);
    if (!s || s.folge[s.i].pause) return { halten: false, haltenGeht: false, binden: null, bindenGeht: false, vorschlagGeht: false };
    const { folge, i } = s, b = bogenUeber(folge, i), halten = hatMarke(el, "tied", "start");
    const danach = b ? naechsterTon(folge, b.bis) : -1;
    return {
      halten, haltenGeht: halten || !!haltepartner(folge, i, el),
      binden: b && { noten: folge.slice(b.von, b.bis + 1).filter((e) => !e.pause && !e.vorschlag).length, von: Number(takte(doc)[folge[b.von].takt].getAttribute("number")),
                     bis: Number(takte(doc)[folge[b.bis].takt].getAttribute("number")), kuerzer: kuerzeresEnde(folge, b) >= 0,
                     laenger: danach >= 0 && !bindeboegen(folge).some((x) => x.von > b.von && x.von < danach) },
      bindenGeht: !!b || kleinsterBogen(folge, i) >= 0,
      vorschlagGeht: folge[i].vorschlag || (!!folge[i + 1] && folge[i + 1].takt === folge[i].takt && !folge[i + 1].pause),
    };
  }

  /** Haltebogen zur nächsten Note setzen oder entfernen. */
  function haltebogenUmschalten(doc, el) {
    const { folge, i } = tonfolgen(doc).stelle.get(el), partner = haltepartner(folge, i, el), an = !hatMarke(el, "tied", "start");
    if (!partner) return;
    marke(el, "tied", "start", an);
    marke(partner, "tied", "stop", an);
  }

  /** Bindebogen ab der Note setzen; liegt schon einer über ihr, entfernen. */
  function bindebogenUmschalten(doc, el) {
    const { folge, i } = tonfolgen(doc).stelle.get(el), b = bogenUeber(folge, i);
    if (b) { bogenWeg(folge, b); return; }
    const bis = kleinsterBogen(folge, i);
    if (bis >= 0) bogenHin(folge, i, bis);
  }

  /** Bindebogen über der Note um einen Ton verlängern (+1) oder verkürzen (−1). */
  function bindebogenLaenge(doc, el, schritt) {
    const { folge, i } = tonfolgen(doc).stelle.get(el), b = bogenUeber(folge, i);
    const bis = !b ? -1 : schritt > 0 ? naechsterTon(folge, b.bis) : kuerzeresEnde(folge, b);
    if (bis < 0) return;
    bogenWeg(folge, b);
    bogenHin(folge, b.von, bis);
  }

  /** Note (samt Akkordtönen) zum Vorschlag machen – klein, ohne eigene Dauer, vor der nächsten Note – oder zurück. */
  function vorschlagUmschalten(doc, el) {
    const { folge, i } = tonfolgen(doc).stelle.get(el), toene = folge[i].toene;
    if (folge[i].vorschlag) {
      for (const x of toene) kind(x, "grace").remove();
      notenwertSetzen(toene[0], text(toene[0], "type", "eighth"), 0, false);
      return;
    }
    for (const x of toene) {
      const danach = haltepartner(folge, i, x), davor = i > 0 && folge[i - 1].toene.find((y) => haltepartner(folge, i - 1, y) === x);
      if (danach && hatMarke(x, "tied", "start")) marke(danach, "tied", "stop", false);
      if (davor && hatMarke(x, "tied", "stop")) marke(davor, "tied", "start", false);
      for (const art of ["start", "stop"]) marke(x, "tied", art, false);
      for (const k of ["duration", "dot", "time-modification"]) for (const y of kinder(x, k)) y.remove();
      if (["whole", "half", "quarter"].includes(text(x, "type", "quarter"))) { if (kind(x, "type")) kind(x, "type").textContent = "eighth"; }
      const grace = doc.createElement("grace");
      grace.setAttribute("slash", "yes");
      einordnen(x, grace);
    }
  }

  /* ---------- Taktstriche, Wiederholungen, Klammern ---------- */

  const hatWiederholung = (b, richtung) => !!b && kinder(b, "repeat").some((r) => r.getAttribute("direction") === richtung);

  /** Klammer (Volta) über jedem Takt der Datei: "1", "2", "1, 2" … oder "". */
  function klammern(doc) {
    let offen = "";
    return takte(doc).map((m) => {
      const l = strich(m, "left"), r = strich(m, "right");
      const anfang = l && kinder(l, "ending").find((e) => e.getAttribute("type") === "start");
      if (anfang) offen = (anfang.getAttribute("number") || "").split(/[^0-9]+/).filter(Boolean).join(", ");
      const hier = offen;
      if (r && kinder(r, "ending").some((e) => e.getAttribute("type") !== "start")) offen = "";
      return hier;
    });
  }

  /** Takt nr (Mehrtaktpause: der ganze Block): { anfang: Wiederholung beginnt, ende: "einfach" | "doppelt" | "schluss" |
   *  "wiederholung", klammer: "" | "1" | "2" … }. */
  function stricheBei(doc, nr) {
    const block = taktBlock(doc, nr);
    if (!block) return null;
    const alle = takte(doc), r = strich(alle[block.ende], "right"), art = r ? text(r, "bar-style") : "";
    return { anfang: hatWiederholung(strich(alle[block.start], "left"), "forward"),
             ende: hatWiederholung(r, "backward") ? "wiederholung" : art === "light-light" ? "doppelt" : /heavy/.test(art) ? "schluss" : "einfach",
             klammer: klammern(doc)[block.start], letzter: block.ende === alle.length - 1 };
  }

  /** Taktstriche und Klammer von Takt nr setzen (Felder wie in stricheBei). false: Es war nichts zu ändern. */
  function stricheSetzen(doc, nr, neu) {
    const block = taktBlock(doc, nr), jetzt = stricheBei(doc, nr);
    if (!jetzt || (neu.anfang === jetzt.anfang && neu.ende === jetzt.ende && neu.klammer === jetzt.klammer)) return false;
    const alle = takte(doc);
    const setzen = (m, ort, stil, richtung) => {
      const b = strichAnlegen(m, ort);
      for (const k of [...kinder(b, "bar-style"), ...kinder(b, "repeat")]) k.remove();
      if (stil) setzeText(b, "bar-style", stil, REIHENFOLGE.barline);
      if (richtung) {
        const w = doc.createElement("repeat");
        w.setAttribute("direction", richtung);
        einordnen(b, w);
      }
      if (!b.children.length) b.remove();
    };
    if (neu.anfang !== jetzt.anfang) setzen(alle[block.start], "left", neu.anfang ? "heavy-light" : "", neu.anfang ? "forward" : "");
    if (neu.ende !== jetzt.ende) {
      setzen(alle[block.ende], "right", { doppelt: "light-light", schluss: "light-heavy", wiederholung: "light-heavy" }[neu.ende] || "",
             neu.ende === "wiederholung" ? "backward" : "");
    }
    if (neu.klammer !== jetzt.klammer) klammernSchreiben(doc, klammern(doc).map((n, i) => (i >= block.start && i <= block.ende ? neu.klammer : n)));
    return true;
  }

  /** Klammern neu schreiben (nummern wie von klammern()); benachbarte Takte mit derselben Nummer liegen unter einer
   *  gemeinsamen. Offen (ohne Haken) endet sie, wenn dort weder eine Wiederholung noch die nächste Klammer kommt. */
  function klammernSchreiben(doc, nummern) {
    const alle = takte(doc), offen = new Set();
    alle.forEach((m, i) => {
      for (const b of kinder(m, "barline")) {
        for (const e of kinder(b, "ending")) { if (e.getAttribute("type") === "discontinue") offen.add(i); e.remove(); }
        if (!b.children.length) b.remove();
      }
    });
    const setzen = (m, ort, nr, art) => {
      const e = doc.createElement("ending");
      e.setAttribute("number", nr);
      e.setAttribute("type", art);
      einordnen(strichAnlegen(m, ort), e);
    };
    alle.forEach((m, i) => {
      if (!nummern[i]) return;
      if (nummern[i] !== nummern[i - 1]) setzen(m, "left", nummern[i], "start");
      if (nummern[i] === nummern[i + 1]) return;
      setzen(m, "right", nummern[i], !offen.has(i) && (hatWiederholung(strich(m, "right"), "backward") || nummern[i + 1]) ? "stop" : "discontinue");
    });
  }

  /** Takt nr vor der Note el teilen: Was ab dort kommt, wird ein eigener Takt (die Erkennung hat den Taktstrich übersehen).
   *  Rückgabe wie taktEinfuegenNach; null, wenn es dort nichts zu teilen gibt oder zwei Stimmen im Takt stehen. */
  function taktTeilen(doc, nr, el) {
    const m = takt(doc, nr);
    while (el && kind(el, "chord")) el = el.previousElementSibling;
    if (!m || !el || el.parentNode !== m || kind(m, "backup") || kind(m, "forward") || el === kind(m, "note")) return null;
    while (el.previousElementSibling && el.previousElementSibling.tagName === "note" && kind(el.previousElementSibling, "grace")) el = el.previousElementSibling;
    if (el === kind(m, "note")) return null;
    faulenzerAufloesen(doc, nr);
    const alle = takte(doc), danach = alle[alle.indexOf(m) + 1];
    if (danach) faulenzerAufloesen(doc, danach.getAttribute("number"));
    let ab = el;                                            // Angaben über der Note (Text, Lautstärke) gehen mit, ein Gabelende nicht
    for (let k = el.previousElementSibling; k && ["direction", "attributes"].includes(k.tagName); k = k.previousElementSibling) {
      const keil = keilVon(k);
      if (keil && keil.getAttribute("type") === "stop") break;
      ab = k;
    }
    const alt = alteNummern(doc), neu = doc.createElement("measure"), nummern = klammern(doc), stelle = alle.indexOf(m);
    neu.setAttribute("number", "0");
    for (let k = ab; k;) { const weiter = k.nextElementSibling; neu.appendChild(k); k = weiter; }
    m.parentNode.insertBefore(neu, m.nextSibling);
    nummern.splice(stelle + 1, 0, nummern[stelle]);
    klammernSchreiben(doc, nummern);
    const karte = nummerieren(doc, alt);
    return { nr: Number(neu.getAttribute("number")), karte };
  }

  /** Takt nr mit dem nächsten verbinden (die Erkennung hat einen Taktstrich erfunden). Rückgabe wie taktLoeschen; null, wenn
   *  kein Takt folgt oder einer der beiden eine Mehrtaktpause ist. */
  function taktVerbinden(doc, nr) {
    const block = taktBlock(doc, nr);
    let alle = takte(doc);
    if (!block || block.ende > block.start || !alle[block.start + 1]) return null;
    const folgeBlock = taktBlock(doc, alle[block.start + 1].getAttribute("number"));
    if (folgeBlock.ende > folgeBlock.start) return null;
    for (const k of [block.start, block.start + 1, block.start + 2]) if (alle[k]) faulenzerAufloesen(doc, alle[k].getAttribute("number"));
    alle = takte(doc);
    const m = alle[block.start], weg = alle[block.start + 1], alt = alteNummern(doc);
    alt.delete(weg);
    const nummern = klammern(doc);
    // zwei Ganztaktpausen bleiben eine; neben Noten hat eine Ganztaktpause keinen Platz
    const nurPause = (x) => noten(x).every((n) => n.ganztakt);
    if (nurPause(m) && !nurPause(weg)) for (const n of kinder(m, "note")) n.remove();
    else if (nurPause(weg)) for (const n of kinder(weg, "note")) n.remove();
    const r = strich(m, "right"), l = strich(weg, "left");
    if (r) r.remove();
    if (l) l.remove();
    for (const p of kinder(weg, "print")) p.remove();
    // eine neue Taktart gilt nicht mitten im Takt, sondern erst danach
    const zeit = weg.querySelector("attributes > time"), danach = alle[block.start + 2];
    if (zeit && danach && !hatAttribut(danach, "time")) attributEinsetzen(danach, zeit.cloneNode(true));
    attributEntfernen(weg, "time");
    for (const k of Array.from(weg.children)) m.appendChild(k);
    weg.remove();
    nummern[block.start] = nummern[block.start] || nummern[block.start + 1];
    nummern.splice(block.start + 1, 1);
    klammernSchreiben(doc, nummern);
    const karte = nummerieren(doc, alt);
    return { nr: Number(m.getAttribute("number")), karte };
  }

  /* ---------- Anpassung für den Notensatz (Verovio) ---------- */

  /** Verovio fasst eine Mehrtaktpause zu einem Takt zusammen: Vom ersten Takt des Blocks liest es nur,
   *  was vor der Pausen-Angabe steht, von den übrigen nur den Taktstrich. Endet im letzten Takt eine
   *  Volta-Klammer, bleibt sie offen (die zweite Volte bekommt die falsche Nummer); Textangaben und
   *  Studierzeichen im Block verschwinden. Für die Anzeige wandert deshalb das Ende der Klammer an den
   *  ersten Takt des Blocks und die Texte vor die Pausen-Angabe.
   *  Außerdem setzt Verovio den Namen der Stimme links neben die erste Zeile; ein langer Name nimmt ihr
   *  am Handy die halbe Breite. Er steht deshalb wie auf gedruckten Stimmen als kleinere Zeile unter dem
   *  Titel. Und vor der Note einer Metronomangabe fehlt der Abstand („Allegro♩ = 126“).
   *  Die gespeicherte Datei bleibt, wie MusicXML es verlangt.
   *  Rückgabe: doc selbst oder eine angepasste Kopie. */
  function fuerVerovio(doc, fuer = "") {
    const stimmen = (d) => Array.from(d.querySelectorAll("part-name"))
      .filter((pn) => pn.textContent.trim() && pn.getAttribute("print-object") !== "no");
    const rechts = (m) => kinder(m, "barline").find((b) => (b.getAttribute("location") || "right") === "right");
    const angabe = (m) => kinder(m, "attributes").find((a) => a.querySelector("measure-style > multiple-rest"));
    // Texte, die Verovio nicht lesen würde: hinter der Pausen-Angabe oder in den Folgetakten des Blocks
    const verdeckt = (block) => block.flatMap((m, i) => {
      const alle = kinder(m, "direction");
      if (i > 0) return alle;
      const a = angabe(m);
      return alle.filter((d) => a.compareDocumentPosition(d) & 4);     // 4 = d steht hinter a
    });
    const bloecke = (liste) => {
      const aus = [];
      liste.forEach((m, k) => {
        const mr = m.querySelector("attributes > measure-style > multiple-rest");
        const n = mr ? Math.min(Number(mr.textContent) || 1, liste.length - k) : 1;
        if (n >= 2) aus.push(liste.slice(k, k + n));
      });
      return aus;
    };
    const noetig = (block) => {
      const ende = rechts(block[block.length - 1]);
      return (ende && kind(ende, "ending")) || verdeckt(block).length > 0;
    };
    const vorMetronom = (d) => Array.from(d.querySelectorAll("direction-type > metronome"))
      .map((m) => m.parentNode.previousElementSibling && m.parentNode.previousElementSibling.lastElementChild)
      .filter((w) => w && w.tagName === "words" && /\S$/.test(w.textContent));
    if (!bloecke(takte(doc)).some(noetig) && !stimmen(doc).length && !vorMetronom(doc).length && !fuer) return doc;
    const kopie = doc.cloneNode(true);
    for (const w of vorMetronom(kopie)) w.textContent += "\u00a0";
    const namen = stimmen(kopie);
    if (namen.length || fuer) {
      const wurzel = kopie.documentElement;
      let work = kind(wurzel, "work");
      if (!work) {
        work = kopie.createElement("work");
        wurzel.insertBefore(work, wurzel.firstElementChild);
      }
      if (!kind(work, "work-number")) {                 // Verovio setzt sie als Untertitel
        const zeile = kopie.createElement("work-number");
        zeile.textContent = [namen.length ? namen[0].textContent.trim() : "", fuer].filter(Boolean).join(" – ");
        work.insertBefore(zeile, work.firstElementChild);
      }
      for (const pn of namen) pn.setAttribute("print-object", "no");
    }
    for (const block of bloecke(takte(kopie))) {
      const erster = block[0];
      const quelle = rechts(block[block.length - 1]);
      if (quelle && kind(quelle, "ending")) {
        let ziel = rechts(erster);
        if (!ziel) {
          ziel = kopie.createElement("barline");
          ziel.setAttribute("location", "right");
          erster.appendChild(ziel);
        }
        for (const e of kinder(quelle, "ending")) ziel.insertBefore(e, ziel.firstChild);
        if (!quelle.children.length) quelle.remove();
      }
      const a = angabe(erster);
      for (const d of verdeckt(block)) erster.insertBefore(d, a);
    }
    return kopie;
  }

  /* ---------- Abspielfolge: Wiederholungen, Volten, Sprünge ---------- */

  // Zusätze im Text eines Sprungs („D.S. al Coda mit Wiederholung“)
  const MIT_WIEDERHOLUNG = /mit\s*W(ie)?d(er)?h|\bm\.\s*W|con\s+rep|\bc\.\s*rep|with\s+rep/i;
  const AL_FINE = /\bfine\b/i;
  const AL_CODA = /coda|kopf|[⊕𝄌]/i;

  /** Das Stück in Blöcken, wie der Notensatz sie zeigt (eine Mehrtaktpause ist ein Block), mit allem,
   *  was die Abspielfolge bestimmt: Wiederholungszeichen, Volten und die Sprungangaben (<sound>).
   *  Ziele (Segno, Coda) gelten am Anfang des Blocks, Absprünge (Fine, zur Coda, D.C., D.S.) am Ende. */
  function spielBloecke(doc) {
    const alle = takte(doc);
    const aus = [];
    for (let k = 0; k < alle.length; k++) {
      const mr = alle[k].querySelector("attributes > measure-style > multiple-rest");
      const n = mr ? Math.max(1, Math.min(Number(mr.textContent) || 1, alle.length - k)) : 1;
      const teile = alle.slice(k, k + n);
      const l = strich(teile[0], "left"), r = strich(teile[n - 1], "right");
      const wdh = (b, richtung) => (b ? kinder(b, "repeat").find((x) => x.getAttribute("direction") === richtung) : null) || null;
      const volte = (b, arten) => (b ? kinder(b, "ending").find((e) => arten.includes(e.getAttribute("type"))) : null) || null;
      const zurueck = wdh(r, "backward"), anfang = volte(l, ["start"]);
      const block = {
        start: k, ende: k + n - 1, nr: Number(teile[0].getAttribute("number")), bis: Number(teile[n - 1].getAttribute("number")),
        wdhAnfang: !!wdh(l, "forward"),
        wdhEnde: zurueck ? { mal: Math.max(2, Number(zurueck.getAttribute("times")) || 2) } : null,
        volteAnfang: anfang ? (anfang.getAttribute("number") || "").split(/[^0-9]+/).filter(Boolean).map(Number) : null,
        volteEnde: !!volte(r, ["stop", "discontinue"]),
        segno: null, coda: null, fine: false, zurCoda: null, sprung: null,
      };
      // „mit Wiederholung“ steht oft als eigene Zeile unter dem Sprung: alle Texte des Blocks zählen
      const woerter = teile.map((m) => Array.from(m.querySelectorAll("direction-type > words")).map((w) => w.textContent).join(" ")).join(" ");
      for (const m of teile) {
        for (const s of Array.from(m.querySelectorAll("sound"))) {
          const text = s.parentNode && s.parentNode.tagName === "direction" ? s.parentNode.textContent : "";
          if (s.hasAttribute("segno")) block.segno = s.getAttribute("segno") || "segno";
          if (s.hasAttribute("coda")) block.coda = s.getAttribute("coda") || "coda";
          if (s.getAttribute("fine")) block.fine = true;
          if (s.hasAttribute("tocoda")) block.zurCoda = s.getAttribute("tocoda") || "coda";
          const dc = s.getAttribute("dacapo") === "yes", ds = s.hasAttribute("dalsegno");
          if (dc || ds) {
            const vorher = block.sprung || {};             // zwei Angaben am selben Takt: Zusätze gelten zusammen
            block.sprung = { art: dc ? "dacapo" : "dalsegno", ziel: ds ? s.getAttribute("dalsegno") || "segno" : "",
                             mitWdh: MIT_WIEDERHOLUNG.test(woerter), alFine: AL_FINE.test(text) || !!vorher.alFine,
                             alCoda: AL_CODA.test(text) || !!vorher.alCoda };
          }
        }
      }
      aus.push(block);
      k += n - 1;
    }
    return aus;
  }

  /** Reihenfolge, in der die Blöcke gespielt werden (Indizes in spielBloecke). Regeln:
   *  - Wiederholung zurück zum letzten Wiederholungsanfang; fehlt er, hinter die vorige Wiederholung
   *    (samt ihren Volten) bzw. an den Anfang. Volten nach der Nummer des Durchgangs.
   *  - D.C./D.S. gelten einmal. Danach wird ohne Wiederholungen gespielt (gleich die letzte Volte),
   *    außer der Text sagt „mit Wiederholung“. „Fine“ und „zur Coda“ gelten erst nach einem Sprung.
   *  - Steht der Sprung nicht am Ende (Trio folgt), geht es nach dem „Fine“ dort weiter. */
  function ablauf(doc, bloeckeFertig) {
    const B = bloeckeFertig || spielBloecke(doc);
    const folge = [];
    const gesprungen = new Map();                  // Wiederholungsende -> wie oft schon zurückgesprungen
    const erledigt = new Set();                    // Sprünge, die schon ausgeführt sind
    let nachSprung = false, mitWdh = false, fineGilt = false, codaGilt = false, sprungBei = -1;
    // erster Block hinter der Volte, die bei i beginnt
    const hinterVolte = (i) => {
      for (let j = i; j < B.length; j++) {
        if (B[j].volteEnde || B[j].wdhEnde) return j + 1;
        if (j > i && (B[j].volteAnfang || B[j].wdhAnfang)) return j;
      }
      return i + 1;
    };
    const letzteVolte = (i) => { const j = hinterVolte(i); return !(B[j] && B[j].volteAnfang); };
    const wdhZiel = (i) => {
      let vorige = -1;
      for (let j = i - 1; j >= 0; j--) if (B[j].wdhEnde) { vorige = j; break; }
      for (let j = i; j > vorige; j--) if (B[j].wdhAnfang) return j;
      let ziel = vorige + 1;                       // kein Anfang gesetzt: hinter der vorigen Wiederholung …
      while (ziel < i && B[ziel].volteAnfang) ziel = Math.min(i, hinterVolte(ziel));   // … und ihren Volten
      return ziel;
    };
    // Soll die Volte gespielt werden, die bei Block i beginnt? Sie gehört zum nächsten Wiederholungsende
    // ab hier – oder, liegt sie dahinter (2. Volte), zum letzten davor.
    const volteDran = (i) => {
      let ende = -1, dahinter = false;
      for (let j = i; j < B.length; j++) {
        if (B[j].wdhEnde) { ende = j; break; }
        if (B[j].volteEnde || (j > i && (B[j].volteAnfang || B[j].wdhAnfang))) break;
      }
      if (ende < 0) {
        dahinter = true;
        for (let j = i - 1; j >= 0; j--) if (B[j].wdhEnde) { ende = j; break; }
      }
      if (ende < 0) return true;                   // Volte ohne Wiederholung: einfach spielen
      if (nachSprung && !mitWdh) return dahinter && letzteVolte(i);     // ohne Wiederholung: nur die letzte
      const d = (gesprungen.get(ende) || 0) + 1;
      return B[i].volteAnfang.includes(d) || (letzteVolte(i) && d > Math.max(0, ...B[i].volteAnfang));
    };
    let i = 0;
    for (let schritte = 0; i < B.length && schritte < B.length * 12 + 50; schritte++) {
      const b = B[i];
      if (b.volteAnfang && !volteDran(i)) { i = hinterVolte(i); continue; }
      folge.push(i);
      if (b.wdhEnde && (!nachSprung || mitWdh)) {
        const n = gesprungen.get(i) || 0;
        if (n < b.wdhEnde.mal - 1) { gesprungen.set(i, n + 1); i = wdhZiel(i); continue; }
      }
      if (b.fine && fineGilt) {
        // Trio hinter dem Sprung, das noch nicht dran war: dort geht es weiter
        const rest = sprungBei + 1;
        if (rest > i && rest < B.length && !folge.includes(rest)) {
          i = rest; nachSprung = false; fineGilt = false; codaGilt = false; gesprungen.clear();
          continue;
        }
        break;
      }
      if (b.zurCoda && codaGilt) {
        let ziel = B.findIndex((x, j) => j > i && x.coda === b.zurCoda);
        if (ziel < 0) ziel = B.findIndex((x, j) => j > i && x.coda);
        if (ziel >= 0) { i = ziel; codaGilt = false; fineGilt = false; nachSprung = false; gesprungen.clear(); continue; }
      }
      if (b.sprung && !erledigt.has(i)) {
        let ziel = 0;
        if (b.sprung.art === "dalsegno") {
          ziel = -1;
          for (let j = i; j >= 0; j--) if (B[j].segno === b.sprung.ziel) { ziel = j; break; }
          if (ziel < 0) for (let j = i; j >= 0; j--) if (B[j].segno) { ziel = j; break; }
        }
        erledigt.add(i);
        if (ziel >= 0) {
          nachSprung = true; mitWdh = b.sprung.mitWdh; sprungBei = i; gesprungen.clear();
          const beides = b.sprung.alFine === b.sprung.alCoda;        // nichts oder beides genannt
          fineGilt = beides || b.sprung.alFine;
          codaGilt = beides || b.sprung.alCoda;
          i = ziel;
          continue;
        }
      }
      i++;
    }
    return folge;
  }

  /** Die Abspielfolge in Taktnummern zum Nachlesen: „1–8 · 1–10 · 11–18 · 1–10 · 19–40“. */
  function ablaufText(doc) {
    const B = spielBloecke(doc);
    const teile = [];
    let von = null, vorher = null;
    const zu = () => { if (von !== null) teile.push(B[von].nr === B[vorher].bis ? String(B[von].nr) : `${B[von].nr}–${B[vorher].bis}`); };
    for (const i of ablauf(doc, B)) {
      if (vorher !== null && i === vorher + 1) { vorher = i; continue; }
      zu();
      von = vorher = i;
    }
    zu();
    return teile.join(" · ");
  }

  /* ---------- Textangaben und Studierzeichen ---------- */

  /** Textangaben („Trio“, „rit.“, „D.C. al Fine“), Studierzeichen (eingerahmt), Sprungzeichen (Segno, Coda),
   *  Gabeln und Lautstärken eines Takts – bei einer Mehrtaktpause des ganzen Blocks.
   *  Rückgabe: [{ el, text, zeichen, sprung }] (el = das <direction>-Element; sprung = was die Angabe
   *  fürs Abspielen bedeutet: "", "segno", "coda", "zurCoda", "fine", "dacapo", "dalsegno"); bei einer
   *  Lautstärke auch note = vor der wievielten Note des Takts sie steht (0 = am Taktende). */
  function texte(doc, nr) {
    const block = taktBlock(doc, nr);
    if (!block) return [];
    const aus = [];
    for (const m of takte(doc).slice(block.start, block.ende + 1)) {
      const haupt = kinder(m, "note").filter((n) => !kind(n, "chord") && !kind(n, "grace"));
      for (const d of Array.from(m.children)) {
        for (const l of dynamikIn(d)) {
          const naechste = d.tagName === "note" ? haupt.indexOf(hauptnote(d))
            : haupt.findIndex((n) => d.compareDocumentPosition(n) & 4);                    // 4 = steht dahinter
          aus.push({ ...l, zeichen: false, sprung: "", dynamik: true, note: naechste + 1 });
        }
        const typ = d.tagName === "direction" ? kind(d, "direction-type") : null;
        if (!typ) continue;
        const klang = kind(d, "sound");
        const sprung = !klang ? "" : klang.hasAttribute("segno") ? "segno" : klang.hasAttribute("tocoda") ? "zurCoda"
          : klang.hasAttribute("coda") ? "coda" : klang.getAttribute("fine") ? "fine"
          : klang.getAttribute("dacapo") === "yes" ? "dacapo" : klang.hasAttribute("dalsegno") ? "dalsegno" : "";
        const keil = kind(typ, "wedge");
        if (keil) {                                   // Gabel: nur ihr Anfang steht in der Liste
          const art = keil.getAttribute("type");
          if (art === "crescendo" || art === "diminuendo") {
            const ende = gabelEnde(d);
            const bis = ende ? Number(ende.parentNode.getAttribute("number")) : null;
            aus.push({ el: d, text: art === "crescendo" ? "< Crescendo" : "> Decrescendo", zeichen: false, sprung: "", gabel: art, bis });
          }
          continue;
        }
        if (kind(typ, "segno")) { aus.push({ el: d, text: "Segno", zeichen: false, sprung: "segno" }); continue; }
        if (kind(typ, "coda")) { aus.push({ el: d, text: sprung === "zurCoda" ? "⊕ zur Coda" : "⊕ Coda", zeichen: false, sprung: sprung || "coda" }); continue; }
        const el = kind(typ, "rehearsal") || kind(typ, "words");
        const text = [el ? el.textContent.trim() : "", metronomText(d)].filter(Boolean).join(" ");
        if (text) aus.push({ el: d, text, zeichen: !!el && el.tagName === "rehearsal", sprung });
      }
    }
    return aus;
  }

  /** Was ein Text fürs Abspielen bedeutet: "fine", "dacapo" (D.C.), "dalsegno" (D.S.), "zurCoda",
   *  "coda" – oder "" für gewöhnlichen Text. Eine Bemerkung in Klammern („(bei Gesang 2 x D.S.)“)
   *  ist kein Sprung. (Dieselbe Regel steht im Notenleser: bildpruefung.py, sprung_art.) */
  function sprungArt(text) {
    const t = String(text || "").trim().toLowerCase();
    if (!t || /^\(.*\)$/.test(t)) return "";
    if (/(^|[^a-zäöü])d\.?\s?c\.?(?![a-zäöü])|da\s*capo/.test(t)) return "dacapo";
    if (/(^|[^a-zäöü])d\.?\s?s\.?(?![a-zäöü])|dal\s*segno/.test(t)) return "dalsegno";
    if (/^\W*fine\W*$/.test(t)) return "fine";
    if (/^\W*(zur|zum|to|al|alla|vai\s+alla?)\s+(coda|kopf)\W*$/.test(t)) return "zurCoda";
    if (/^\W*coda\W*$/.test(t)) return "coda";
    return "";
  }

  const KLANG = { fine: ["fine", "yes"], dacapo: ["dacapo", "yes"], dalsegno: ["dalsegno", "segno"],
                  segno: ["segno", "segno"], coda: ["coda", "coda"], zurCoda: ["tocoda", "coda"] };
  const AM_TAKTENDE = ["fine", "dacapo", "dalsegno", "zurCoda"];

  /** Die Sprungangabe für das Abspielen (und für andere Notenprogramme) an die Richtung hängen. */
  function sprungAuszeichnen(d, art) {
    for (const alt of kinder(d, "sound")) alt.remove();
    if (!KLANG[art]) return;
    const klang = d.ownerDocument.createElement("sound");
    klang.setAttribute(KLANG[art][0], KLANG[art][1]);
    d.appendChild(klang);
  }

  /** Texte, die einen Sprung bedeuten, aber noch keine Angabe fürs Abspielen tragen (ältere Stücke),
   *  nachträglich auszeichnen. Rückgabe: Anzahl. */
  function spruengeAuszeichnen(doc) {
    let n = 0;
    for (const d of Array.from(doc.querySelectorAll("measure > direction"))) {
      if (kind(d, "sound")) continue;
      const typ = kind(d, "direction-type");
      const el = typ && kind(typ, "words");
      const art = el ? sprungArt(el.textContent) : typ && kind(typ, "segno") ? "segno" : "";
      if (art) { sprungAuszeichnen(d, art); n++; }
    }
    return n;
  }

  /** Stelle im Takt für eine Angabe: am Taktende (vor dem rechten Taktstrich) oder vor einer Note. */
  function textStelle(m, amEnde, vorNote) {
    const rechts = strich(m, "right");
    if (amEnde) return rechts;
    let ziel = vorNote && vorNote.parentNode === m ? vorNote : kinder(m, "note")[0] || null;
    while (ziel && kind(ziel, "chord") && ziel.previousElementSibling && ziel.previousElementSibling.tagName === "note") {
      ziel = ziel.previousElementSibling;             // vor die Hauptnote des Akkords
    }
    return ziel || rechts;
  }

  /** Segno oder Coda-Kopf setzen: art = "segno", "coda" (Ziele, am Taktanfang) oder "zurCoda"
   *  (Absprung am Taktende). */
  function zeichenEinfuegen(doc, nr, art) {
    const block = taktBlock(doc, nr);
    if (!block || !["segno", "coda", "zurCoda"].includes(art)) return null;
    const alle = takte(doc);
    const m = art === "zurCoda" ? alle[block.ende] : alle[block.start];
    const d = doc.createElement("direction");
    d.setAttribute("placement", "above");
    const typ = doc.createElement("direction-type");
    typ.appendChild(doc.createElement(art === "segno" ? "segno" : "coda"));
    d.appendChild(typ);
    sprungAuszeichnen(d, art);
    m.insertBefore(d, textStelle(m, art === "zurCoda", null));
    return d;
  }

  /** Ein kurzes Zeichen aus Großbuchstaben oder Ziffern („A“, „B2“, „17“) ist ein Studierzeichen. */
  function istStudierzeichen(text) {
    return /^([A-Z]{1,2}\d?|\d{1,3})$/.test(text);
  }

  /** Text über die Note setzen (ohne Note: an den Taktanfang). Ein Studierzeichen wird eingerahmt, Text
   *  mit großem Anfangsbuchstaben fett (Tempo, Abschnitt), sonst kursiv (Vortrag). „Fine“, „D.C. …“
   *  und „D.S. …“ gelten am Taktende und stehen deshalb dort; beim Abspielen werden sie befolgt.
   *  Aus „Tempo 96“ oder „Allegro = 126“ wird eine Metronomangabe, aus „mf“ oder „p-f“ eine Lautstärke. */
  function textEinfuegen(doc, nr, text, vorNote) {
    text = String(text || "").replace(/\s+/g, " ").trim().slice(0, 60);
    let m = takt(doc, nr);
    if (!m || !text) return null;
    if (dynamikMitWort(text)) return dynamikSetzen(doc, nr, text, vorNote);
    const metronom = metronomLesen(text);
    if (metronom) {
      const z = zustandBei(doc, nr);
      const d = metronomAngabe(doc, { ...schlag(z.beats, z.beatType), ...metronom });
      m.insertBefore(d, textStelle(m, false, vorNote));
      return d;
    }
    const d = doc.createElement("direction");
    d.setAttribute("placement", "above");
    const typ = doc.createElement("direction-type");
    const el = doc.createElement(istStudierzeichen(text) ? "rehearsal" : "words");
    if (el.tagName === "words") {
      if (/^[A-ZÄÖÜ]/.test(text)) el.setAttribute("font-weight", "bold");
      else el.setAttribute("font-style", "italic");
    }
    el.textContent = text;
    typ.appendChild(el);
    d.appendChild(typ);
    const art = el.tagName === "words" ? sprungArt(text) : "";
    if (art) {
      sprungAuszeichnen(d, art);
      if (AM_TAKTENDE.includes(art)) el.setAttribute("halign", "right");     // endet am Taktstrich, wie im Druck
      const block = taktBlock(doc, nr);                // bei einer Mehrtaktpause: Ende bzw. Anfang des Blocks
      m = takte(doc)[AM_TAKTENDE.includes(art) ? block.ende : block.start];
    }
    m.insertBefore(d, textStelle(m, AM_TAKTENDE.includes(art), art ? null : vorNote));
    return d;
  }

  function textEntfernen(el) {
    if (!el || !el.parentNode) return;
    const ende = gabelEnde(el);                          // eine Gabel verschwindet ganz
    if (ende) ende.remove();
    el.remove();
  }

  /* ---------- Lautstärken (p, mf, ff, sfz, p–f) ---------- */

  /** „mf“, „sfz“ oder „p-f“ als Folge von Zeichen (["mf"], ["p", "f"]); null, wenn der Text keine Lautstärke ist. */
  function dynamikLesen(text) {
    const teile = String(text || "").trim().split(/\s*[-–—/]\s*/);
    const stufe = (z) => !!DYNAMIK[z] && !AKZENT.includes(z) && z !== "pf";
    if (teile.length === 1) return stufe(teile[0]) || AKZENT.includes(teile[0]) ? teile : null;
    return teile.length === 2 && teile.every(stufe) ? teile : null;
  }

  const DYNAMIK_WORT = /^(sempre|pi[uù]|meno|poco|a|molto|assai|ma|non|troppo|subito|sub\.?|dolce|cresc\.?|crescendo|decresc\.?|decrescendo|dim\.?|dimin\.?|diminuendo|espr\.?|espressivo|cantabile|leggiero|legg\.?|marc\.?|marcato|ten\.?|tenuto|stacc\.?|staccato|legato|sim\.?|simile)$/i;

  /** Wie dynamikLesen, auch mit einem Wort daneben („sempre p“, „p cresc.“): { davor, folge, danach } oder null. */
  function dynamikMitWort(text) {
    const folge = dynamikLesen(text);
    if (folge) return { davor: "", folge, danach: "" };
    const worte = String(text || "").trim().split(/\s+/);
    for (const [zeichen, davor, danach] of [[worte[0], [], worte.slice(1)], [worte[worte.length - 1], worte.slice(0, -1), []]]) {
      const gelesen = dynamikLesen(zeichen);
      if (gelesen && davor.concat(danach).every((w) => DYNAMIK_WORT.test(w))) return { davor: davor.join(" "), folge: gelesen, danach: danach.join(" ") };
    }
    return null;
  }

  /** Eine Lautstärke zerlegt: { text, laut, davor, danach } – text „sempre p“, laut nur die Zeichen („p“, „p–f“). */
  function dynamikTeile(dyn) {
    const teile = Array.from(dyn.children).map((z) => ({ text: z.tagName === "other-dynamics" ? z.textContent : z.tagName,
                                                         wort: z.tagName === "other-dynamics" && /[a-zäöüù]/i.test(z.textContent) }));
    const glatt = (l) => l.map((x) => (x.wort ? ` ${x.text} ` : x.text)).join("").replace(/\s+/g, " ").trim();
    const erstes = teile.findIndex((x) => !x.wort);
    return { text: glatt(teile), laut: glatt(teile.filter((x) => !x.wort)),
             davor: glatt(teile.slice(0, Math.max(0, erstes))), danach: glatt(teile.slice(Math.max(0, erstes)).filter((x) => x.wort)) };
  }

  /** Lautstärken in einer Richtung oder an einer Note: [{ el, text, laut, davor, danach }] (el = was beim Löschen
   *  verschwindet, übrige Angaben siehe dynamikTeile). */
  function dynamikIn(d) {
    const aus = [];
    const art = d.tagName === "direction" ? "direction-type" : d.tagName === "note" ? "notations" : "";
    for (const huelle of art ? kinder(d, art) : []) {
      for (const dyn of kinder(huelle, "dynamics")) {
        aus.push({ el: art === "notations" ? dyn : kinder(d, art).length > 1 ? huelle : d, ...dynamikTeile(dyn) });
      }
    }
    return aus;
  }

  /** Zu einem Akkordton oder Vorschlag die Note, vor der Angaben stehen. */
  function hauptnote(note) {
    let n = note;
    while (n && (n.tagName !== "note" || kind(n, "grace"))) n = n.tagName === "backup" ? null : n.nextElementSibling;
    n = n || note;                                       // Vorschläge am Taktende (Nachschlag): keine Note dahinter
    while (n && kind(n, "chord") && n.previousElementSibling && n.previousElementSibling.tagName === "note") n = n.previousElementSibling;
    return n;
  }

  /** Lautstärken, die an dieser Note oder Pause stehen (in Leserichtung). */
  function dynamikBei(note) {
    const n = hauptnote(note);
    const aus = n ? dynamikIn(n) : [];
    for (let d = n && n.previousElementSibling; d; d = d.previousElementSibling) {
      if (d.tagName === "backup" || d.tagName === "forward" || (d.tagName === "note" && !kind(d, "grace"))) break;
      aus.unshift(...dynamikIn(d));
    }
    return aus;
  }

  function dynamikEntfernen(note) {
    for (const l of dynamikBei(note)) l.el.remove();
  }

  /** Lautstärke („mf“, „sfz“, „p-f“, „sempre p“) an eine Note setzen (ohne Note: an den Taktanfang); was dort schon
   *  steht, wird ersetzt – ein Wort daneben bleibt („p cresc.“ mit „mf“ wird „mf cresc.“). */
  function dynamikSetzen(doc, nr, text, vorNote) {
    const m = takt(doc, nr);
    const angabe = dynamikMitWort(text);
    if (!m || !angabe) return null;
    const note = hauptnote(vorNote && vorNote.parentNode === m ? vorNote : kind(m, "note"));
    const alt = note ? dynamikBei(note) : [];
    if (!angabe.davor && !angabe.danach) {
      for (const seite of ["davor", "danach"]) angabe[seite] = alt.map((l) => l[seite]).filter(Boolean).join(" ");
    }
    for (const l of alt) l.el.remove();
    const d = doc.createElement("direction");
    d.setAttribute("placement", "below");
    const typ = doc.createElement("direction-type");
    const dyn = doc.createElement("dynamics");
    const sonst = (inhalt) => {
      const el = doc.createElement("other-dynamics");
      el.textContent = inhalt;
      dyn.appendChild(el);
    };
    if (angabe.davor) sonst(angabe.davor + "\u00a0");
    angabe.folge.forEach((z, i) => {
      if (i) sonst("–");
      dyn.appendChild(doc.createElement(z));
    });
    if (angabe.danach) sonst("\u00a0" + angabe.danach);
    typ.appendChild(dyn);
    d.appendChild(typ);
    m.insertBefore(d, textStelle(m, false, note));
    return d;
  }

  /* ---------- Gabeln (Crescendo, Decrescendo) ---------- */

  function keilVon(d) {
    const typ = d && kind(d, "direction-type");
    return typ ? kind(typ, "wedge") : null;
  }

  /** Zum Anfang einer Gabel (direction mit <wedge type="crescendo|diminuendo">) die Richtung mit ihrem
   *  Ende: die nächste Ende-Marke mit derselben Nummer; null, wenn keine folgt. */
  function gabelEnde(d) {
    const keil = keilVon(d);
    if (!keil || !["crescendo", "diminuendo"].includes(keil.getAttribute("type"))) return null;
    const nummer = keil.getAttribute("number") || "1";
    const alle = Array.from(d.ownerDocument.getElementsByTagName("wedge"));
    for (const k of alle.slice(alle.indexOf(keil) + 1)) {
      if ((k.getAttribute("number") || "1") !== nummer) continue;
      return k.getAttribute("type") === "stop" ? k.parentNode.parentNode : null;
    }
    return null;
  }

  function keilRichtung(doc, art, nummer) {
    const d = doc.createElement("direction");
    d.setAttribute("placement", "below");
    const typ = doc.createElement("direction-type");
    const keil = doc.createElement("wedge");
    keil.setAttribute("type", art);
    keil.setAttribute("number", String(nummer));
    typ.appendChild(keil);
    d.appendChild(typ);
    return d;
  }

  /** Nummern so vergeben, dass sich die neue Gabel mit keiner anderen derselben Nummer überschneidet. */
  function gabelNummerieren(anfang, ende) {
    const alle = Array.from(anfang.ownerDocument.getElementsByTagName("wedge"));
    const a = alle.indexOf(keilVon(anfang)), e = alle.indexOf(keilVon(ende));
    const belegt = new Set();
    const offen = new Set();
    alle.forEach((k, i) => {
      if (i === a || i === e) return;
      const nr = k.getAttribute("number") || "1";
      if (i < a) { if (k.getAttribute("type") === "stop") offen.delete(nr); else offen.add(nr); }
      else if (i < e) belegt.add(nr);
    });
    let nr = 1;
    while (offen.has(String(nr)) || belegt.has(String(nr))) nr++;
    keilVon(anfang).setAttribute("number", String(nr));
    keilVon(ende).setAttribute("number", String(nr));
  }

  /** Alle Gabeln der Reihe nach: [{ anfang, ende: <direction> oder null (halbe Gabel), leer: keine Note darüber }]. */
  function gabeln(doc) {
    const offen = new Map(), aus = [];
    for (const m of takte(doc)) for (const k of Array.from(m.children)) {
      if (k.tagName === "note") for (const g of offen.values()) g.leer = false;
      const keil = k.tagName === "direction" ? keilVon(k) : null;
      if (!keil) continue;
      const nr = keil.getAttribute("number") || "1";
      if (keil.getAttribute("type") !== "stop") {
        offen.set(nr, { anfang: k, ende: null, leer: true });
        aus.push(offen.get(nr));
      } else if (offen.has(nr)) {
        offen.get(nr).ende = k;
        offen.delete(nr);
      } else aus.push({ anfang: null, ende: k, leer: true });
    }
    return aus;
  }

  /** Halbe Gabeln und solche ohne Note darüber entfernen (nach dem Löschen von Noten und Takten). */
  function gabelnRichten(doc) {
    for (const g of gabeln(doc)) if (!g.anfang || !g.ende || g.leer) for (const d of [g.anfang, g.ende]) if (d) d.remove();
  }

  /** Bevor Takte verschwinden (weg: Set): Eine Gabel, die über ihren Rand reicht, endet davor oder beginnt danach. */
  function gabelnVor(doc, weg) {
    const alle = takte(doc);
    for (const { anfang, ende } of gabeln(doc)) {
      if (!anfang || !ende || weg.has(anfang.parentNode) === weg.has(ende.parentNode)) continue;
      if (weg.has(ende.parentNode)) {
        const m = alle.slice(0, alle.indexOf(ende.parentNode)).reverse().find((x) => !weg.has(x));
        m.insertBefore(ende, textStelle(m, true, null));
      } else {
        const m = alle.slice(alle.indexOf(anfang.parentNode)).find((x) => !weg.has(x));
        m.insertBefore(anfang, textStelle(m, false, null));
      }
    }
  }

  /** Gabel setzen: art "crescendo" oder "diminuendo", von der gewählten Note (ohne: vom Taktanfang)
   *  bis zum Ende des Takts (bei einer Mehrtaktpause: des Blocks). */
  function gabelEinfuegen(doc, nr, art, vorNote) {
    const block = taktBlock(doc, nr);
    if (!block || !["crescendo", "diminuendo"].includes(art)) return null;
    const alle = takte(doc);
    const m = alle[block.start], letzter = alle[block.ende];
    const anfang = keilRichtung(doc, art, 1), ende = keilRichtung(doc, "stop", 1);
    letzter.insertBefore(ende, textStelle(letzter, true, null));
    m.insertBefore(anfang, textStelle(m, false, vorNote));
    gabelNummerieren(anfang, ende);
    return anfang;
  }

  /** Gabel um einen Takt verlängern: ihr Ende rückt ans Ende des nächsten Takts. false, wenn keiner folgt. */
  function gabelVerlaengern(anfang) {
    const ende = gabelEnde(anfang);
    if (!ende) return false;
    const doc = anfang.ownerDocument;
    const alle = takte(doc);
    const i = alle.indexOf(ende.parentNode);
    // ein Ende vor der ersten Note gilt schon für den Anfang dieses Takts: dann reicht dieser Takt
    const vorNoten = !Array.from(ende.parentNode.children).slice(0, Array.from(ende.parentNode.children).indexOf(ende)).some((k) => k.tagName === "note");
    const ziel = vorNoten ? alle[i] : alle[i + 1];
    if (!ziel) return false;
    const block = taktBlock(doc, Number(ziel.getAttribute("number")));
    const letzter = block ? alle[block.ende] : ziel;
    ende.remove();
    letzter.insertBefore(ende, textStelle(letzter, true, null));
    gabelNummerieren(anfang, ende);
    return true;
  }

  /* ---------- Tempo und Taktschläge ---------- */

  /** Zählzeit einer Taktart, mit ihrer Länge in Vierteln: 6/8 zählt in punktierten Vierteln, 2/2 in Halben. */
  function schlag(beats, beatType) {
    const einheit = beatType === 2 ? "half" : beatType >= 8 && beats % 3 !== 0 ? "eighth" : "quarter";
    const punkt = beatType >= 8 && beats % 3 === 0;
    return { einheit, punkt, viertel: WERTE[einheit] * (punkt ? 1.5 : 1), zeichen: ZEICHEN[einheit] + (punkt ? "." : "") };
  }

  /** „♩ = 126“ aus einer Metronomangabe, sonst "". */
  function metronomText(d) {
    const m = d.querySelector("direction-type > metronome");
    if (!m || !kind(m, "per-minute")) return "";
    return `${ZEICHEN[text(m, "beat-unit", "quarter")] || "♩"}${kind(m, "beat-unit-dot") ? "." : ""} = ${text(m, "per-minute")}`;
  }

  /** Getippte Metronomangabe („Tempo 96“, „Allegro 126“, „Allegro = 126“, „♩. = 60“, „Halbe = 72“) oder null.
   *  Ohne Notenwert zählt die Zählzeit der Taktart. */
  function metronomLesen(t) {
    const m = /^(?:tempo\s+|(.*?)[\s(]*(♩|♪|viertel|halbe|achtel)?(\.)?\s*=\s*(?:ca\.?\s*)?)(\d{2,3})\)?$/i.exec(t)
      || (tempoWort(t) && /^(\D+?)\s*()()(\d{2,3})$/.exec(t));
    if (!m || m[4] < 30 || m[4] > 300) return null;
    const einheit = { "♩": "quarter", viertel: "quarter", halbe: "half", "♪": "eighth", achtel: "eighth" }[(m[2] || "").toLowerCase()];
    return { wort: (m[1] || "").trim(), zahl: Number(m[4]), ...(einheit ? { einheit, punkt: !!m[3] } : {}) };
  }

  function metronomAngabe(doc, { wort, zahl, einheit, punkt }) {
    const neu = (name, inhalt = null, eltern = null) => {
      const el = doc.createElement(name);
      if (inhalt !== null) el.textContent = String(inhalt);
      if (eltern) eltern.appendChild(el);
      return el;
    };
    const d = neu("direction");
    d.setAttribute("placement", "above");
    if (wort) neu("words", wort, neu("direction-type", null, d)).setAttribute("font-weight", "bold");
    const m = neu("metronome", null, neu("direction-type", null, d));
    neu("beat-unit", einheit, m);
    if (punkt) neu("beat-unit-dot", null, m);
    neu("per-minute", zahl, m);
    neu("sound", null, d).setAttribute("tempo", String(zahl * WERTE[einheit] * (punkt ? 1.5 : 1)));
    return d;
  }

  // Tempowörter ohne Zahl: übliche Schläge je Minute. Es zählt nur der Anfang der Angabe („Allegro con brio“).
  const TEMPO_WORT = [
    [/^(grave|largo)\b/i, 50], [/^(larghetto|adagio|lento|langsam|getragen|ruhig)\b/i, 66], [/^andante\b/i, 76],
    [/^andantino\b/i, 84], [/^(moderato|mäßig)\b/i, 96], [/^allegretto\b/i, 112], [/^allegro\s+moderato\b/i, 116],
    [/^(allegro|lebhaft|schnell)\b/i, 126], [/^(vivace|vivo)\b/i, 144], [/^presto\b/i, 168],
    [/^((tempo\s+di\s+)?mar(cia|sch|ch)|(im\s+)?marschtempo)\b/i, 112], [/^(tempo\s+di\s+)?(valse|walzer|waltz)\b/i, 168],
  ];
  const tempoWort = (t) => (TEMPO_WORT.find(([muster]) => muster.test(t)) || [null, 0])[1];

  /** Tempo aus einer Angabe über den Noten in Vierteln je Minute, sonst null. s: Zählzeit, jetzt: bisheriges Tempo. */
  function tempoAus(d, s, jetzt, erstes) {
    const m = d.querySelector("direction-type > metronome");
    const zahl = m && /\d{2,3}/.exec(text(m, "per-minute"));
    if (zahl) return Number(zahl[0]) * (WERTE[text(m, "beat-unit", "quarter")] || 1) * (kind(m, "beat-unit-dot") ? 1.5 : 1);
    const klang = kinder(d, "sound").find((x) => Number(x.getAttribute("tempo")) > 0);
    if (klang) return Number(klang.getAttribute("tempo"));
    const w = Array.from(d.querySelectorAll("direction-type > words")).map((x) => x.textContent.trim()).join(" ");
    if (!w || w.length > 40) return null;
    const wort = tempoWort(w);
    const z = (wort ? /(\d{2,3})(?:\s*[-–]\s*\d{2,3})?\)?$/ : /(?:[=≈~(]|^tempo)\s*(?:ca\.?\s*)?(\d{2,3})(?:\s*[-–]\s*\d{2,3})?\)?$/i).exec(w);
    if (z && z[1] >= 30 && z[1] <= 300) return Number(z[1]) * s.viertel;                       // „Allegro (126)“
    if (/^tempo\s*(i|1|primo)\b/i.test(w)) return erstes;
    const mosso = /^(?:un\s+)?(?:poco\s+)?(pi[uù]|meno)\s+mosso/i.exec(w);
    if (mosso) return (jetzt || 100 * s.viertel) * (/^m/i.test(mosso[1]) ? 0.88 : 1.12);
    return wort ? wort * s.viertel : null;
  }

  /** Je Spielblock (Liste wie spielBloecke), Längen in Vierteln: laenge eines Takts nach der Taktart, wirkliche dauer
   *  des Blocks, Zählzeit, Tempo in Vierteln je Minute (null: steht nicht da) und ob es ein Auftakt sein kann.
   *  Eine Tempoangabe in der hinteren Hälfte eines Takts gilt ab dem nächsten. */
  function zeitmass(doc, bloecke) {
    const alle = takte(doc);
    let beats = 4, beatType = 4, tempo = null, erstes = null, danach = null;
    return (bloecke || spielBloecke(doc)).map((b) => {
      tempo = danach || tempo;
      danach = null;
      let dauer = 0;
      for (const m of alle.slice(b.start, b.ende + 1)) {
        let pos = 0, bis = 0;
        for (const el of Array.from(m.children)) {
          if (el.tagName === "attributes" && kind(el, "time")) {
            beats = Number(text(kind(el, "time"), "beats", "4")) || 4;
            beatType = Number(text(kind(el, "time"), "beat-type", "4")) || 4;
          } else if (el.tagName === "note") {
            if (!kind(el, "chord") && !kind(el, "grace")) pos += Number(text(el, "duration", "0")) || 0;
          } else if (el.tagName === "backup" || el.tagName === "forward") {
            pos += (el.tagName === "forward" ? 1 : -1) * (Number(text(el, "duration", "0")) || 0);
          } else if (el.tagName === "direction") {
            const neu = tempoAus(el, schlag(beats, beatType), tempo, erstes);
            if (!neu) continue;
            erstes = erstes || neu;
            if (pos * 2 < TEILE * 4 * beats / beatType) tempo = neu; else danach = neu;
          }
          bis = Math.max(bis, pos);
        }
        dauer += bis / TEILE;
      }
      return { laenge: 4 * beats / beatType, dauer, schlag: schlag(beats, beatType), tempo,
               auftakt: b.start === 0 || alle[b.start].getAttribute("implicit") === "yes" };
    });
  }

  /* ---------- Lautstärke beim Abspielen: Dynamik und Gabeln ---------- */

  // Lautstärke je Dynamikzeichen, mf = 1; Akzent-Zeichen (sf, sfz …) gelten nur für die Note an der Stelle
  const DYNAMIK = { pppp: 0.32, ppp: 0.4, pp: 0.5, p: 0.65, mp: 0.82, mf: 1, f: 1.2, ff: 1.4, fff: 1.55, ffff: 1.65, fp: 0.65, sfp: 0.65, pf: 1.2 };
  const AKZENT = ["sf", "sfz", "sffz", "fz", "rf", "rfz", "sfzp", "fp", "sfp"];

  /** Dynamik und Gabeln je Spielblock (Liste wie spielBloecke) mit ihrer Zeit im Block in Vierteln:
   *  [[{t, art: "stufe"|"akzent"|"cresc"|"dim"|"ende", stufe?, folge?, nummer?}], …]; folge steht bei „p–f“:
   *  die Lautstärke beim ersten Mal und bei der Wiederholung (stufe ist die erste). */
  function lautstaerkeAngaben(doc, bloecke) {
    const alle = takte(doc);
    return (bloecke || spielBloecke(doc)).map((b) => {
      const aus = [];
      let vorher = 0;                                    // Dauer der vorigen Takte im Block (Mehrtaktpause)
      for (const m of alle.slice(b.start, b.ende + 1)) {
        let pos = 0, laenge = 0;
        const dynamik = (dyn, t) => {
          const gelesen = dynamikLesen(dynamikTeile(dyn).laut);
          if (gelesen && gelesen.length === 2) {
            const folge = gelesen.map((name) => DYNAMIK[name]);
            aus.push({ t, art: "stufe", stufe: folge[0], folge });
            return;
          }
          for (const name of gelesen || Array.from(dyn.children).map((z) => z.tagName)) {
            if (AKZENT.includes(name)) aus.push({ t, art: "akzent" });
            if (DYNAMIK[name]) aus.push({ t, art: "stufe", stufe: DYNAMIK[name] });
          }
        };
        for (const el of Array.from(m.children)) {
          if (el.tagName === "note") {
            for (const nt of kinder(el, "notations")) for (const dyn of kinder(nt, "dynamics")) dynamik(dyn, (vorher + pos) / TEILE);
            if (!kind(el, "chord") && !kind(el, "grace")) pos += Number(text(el, "duration", "0")) || 0;
          } else if (el.tagName === "backup") {
            pos -= Number(text(el, "duration", "0")) || 0;
          } else if (el.tagName === "forward") {
            pos += Number(text(el, "duration", "0")) || 0;
          } else if (el.tagName === "direction") {
            const t = (vorher + pos + (Number(text(el, "offset", "0")) || 0)) / TEILE;
            for (const typ of kinder(el, "direction-type")) {
              for (const dyn of kinder(typ, "dynamics")) dynamik(dyn, t);
              const keil = kind(typ, "wedge");
              if (keil) {
                const art = { crescendo: "cresc", diminuendo: "dim", stop: "ende" }[keil.getAttribute("type")];
                if (art) aus.push({ t, art, nummer: keil.getAttribute("number") || "1" });
              }
            }
          }
          laenge = Math.max(laenge, pos);
        }
        vorher += laenge;
      }
      return aus;
    });
  }

  /** Lautstärkeverlauf aus lautstaerkeAngaben und den Blocklängen (in Vierteln, Reihenfolge des Notenbilds):
   *  Funktion (Block, Zeit im Block in Vierteln) -> Faktor (mf = 1). Eine Gabel führt zur Dynamik, die an
   *  ihrem Ende steht; ohne solche wird es ein Drittel lauter bzw. leiser. */
  function pegelVerlauf(angaben, laengen) {
    const anfang = [];
    const ereignisse = [];
    let versatz = 0;
    angaben.forEach((liste, i) => {
      anfang.push(versatz);
      for (const e of liste) ereignisse.push({ ...e, T: versatz + e.t });
      versatz += laengen[i] || 0;
    });
    const rang = { ende: 0, stufe: 1, akzent: 2, cresc: 3, dim: 3 };
    ereignisse.sort((a, b) => a.T - b.T || rang[a.art] - rang[b.art]);
    const stuecke = [];                                  // ab T: von L0 bis T1 auf L1, danach L1
    const akzente = [];
    let L = 1;
    ereignisse.forEach((e, k) => {
      if (e.art === "stufe") {
        L = e.stufe;
        stuecke.push({ T: e.T, L0: L, T1: e.T, L1: L });
      } else if (e.art === "akzent") {
        akzente.push(e.T);
      } else if (e.art === "cresc" || e.art === "dim") {
        const rest = ereignisse.slice(k + 1);
        const ende = rest.find((x) => x.art === "ende" && x.nummer === e.nummer);
        const T1 = ende ? ende.T : (rest.find((x) => x.art === "stufe") || { T: e.T + 4 }).T;
        const ziel = rest.find((x) => x.art === "stufe" && x.T >= T1 - 0.26 && x.T <= T1 + 1.01);
        const L1 = ziel ? ziel.stufe : Math.min(1.6, Math.max(0.4, e.art === "cresc" ? L * 1.3 : L / 1.3));
        if (T1 > e.T) stuecke.push({ T: e.T, L0: L, T1, L1 });
        L = L1;
      }
    });
    return (block, t) => {
      const T = (anfang[block] || 0) + t;
      let s = null;
      for (const x of stuecke) { if (x.T <= T + 1e-6) s = x; else break; }
      let f = !s ? 1 : T >= s.T1 ? s.L1 : s.L0 + ((s.L1 - s.L0) * (T - s.T)) / (s.T1 - s.T);
      if (akzente.some((a) => Math.abs(a - T) < 0.02)) f *= 1.4;
      return f;
    };
  }

  /** Wie pegelVerlauf, aber entlang der Wiedergabe: Die Rückgabe wird für jeden gespielten Block der Reihe nach
   *  aufgerufen und liefert dessen Lautstärke als Funktion der Zeit im Block. Bei „p–f“ gilt beim ersten Mal das p,
   *  ab der Wiederholung das f – bis zur nächsten Angabe, auch hinter dem wiederholten Teil. */
  function pegelAblauf(angaben, laengen) {
    const mal = angaben.map(() => 0);
    const fertig = new Map();
    return (block) => {
      mal[block]++;
      const stand = angaben.map((liste, i) => (liste.some((e) => e.folge) ? Math.min(2, Math.max(1, mal[i])) : 0));
      const schluessel = stand.join("");
      if (!fertig.has(schluessel)) {
        const jetzt = angaben.map((liste, i) => liste.map((e) => (e.folge ? { ...e, stufe: e.folge[stand[i] - 1] } : e)));
        fertig.set(schluessel, pegelVerlauf(jetzt, laengen));
      }
      const pegel = fertig.get(schluessel);
      return (t) => pegel(block, t);
    };
  }

  /* ---------- Artikulationen ---------- */

  // MusicXML-Name, Anzeige und Zeichen; die Fermate steht direkt in <notations>, die anderen in <articulations>
  const ARTIKULATIONEN = [
    { name: "staccato", text: "Staccato", zeichen: "·" },
    { name: "tenuto", text: "Tenuto", zeichen: "–" },
    { name: "accent", text: "Akzent", zeichen: ">" },
    { name: "strong-accent", text: "Marcato", zeichen: "^" },
    { name: "staccatissimo", text: "Keil", zeichen: "▾" },
    { name: "fermata", text: "Fermate", zeichen: "𝄐" },
  ];
  const ART_NAMEN = ARTIKULATIONEN.map((a) => a.name);
  // schließen sich gegenseitig aus (Punkt oder Keil, Akzent oder Marcato)
  const ART_GEGEN = { staccato: ["staccatissimo"], staccatissimo: ["staccato"], accent: ["strong-accent"],
                      "strong-accent": ["accent"] };

  /** Artikulationen einer Note (Namen aus ARTIKULATIONEN, feste Reihenfolge). */
  function artikulationen(note) {
    const da = new Set();
    for (const nt of kinder(note, "notations")) {
      for (const a of kinder(nt, "articulations")) for (const x of Array.from(a.children)) da.add(x.tagName);
      if (kinder(nt, "fermata").length) da.add("fermata");
    }
    return ART_NAMEN.filter((x) => da.has(x));
  }

  function artikulationEntfernen(note, name) {
    for (const nt of kinder(note, "notations")) {
      if (name === "fermata") for (const f of kinder(nt, "fermata")) f.remove();
      for (const a of kinder(nt, "articulations")) {
        if (name !== "fermata") for (const x of kinder(a, name)) x.remove();
        if (!a.children.length) a.remove();
      }
      if (!nt.children.length) nt.remove();
    }
  }

  /** Artikulation an- oder ausschalten (im Akkord an der Hauptnote); Rückgabe: jetzt an? Punkt/Keil und Akzent/Marcato schließen
   *  sich aus. Pausen tragen nur eine Fermate. */
  function artikulationUmschalten(note, name) {
    if (!ART_NAMEN.includes(name)) return false;
    note = akkordVon(note)[0];
    if (artikulationen(note).includes(name)) {
      artikulationEntfernen(note, name);
      return false;
    }
    if (kind(note, "rest") && name !== "fermata") return false;
    for (const g of ART_GEGEN[name] || []) artikulationEntfernen(note, g);
    const doc = note.ownerDocument;
    let nt = kind(note, "notations");
    if (!nt) { nt = doc.createElement("notations"); einordnen(note, nt); }
    if (name === "fermata") {
      nt.appendChild(doc.createElement("fermata"));
    } else {
      let a = kind(nt, "articulations");
      if (!a) { a = doc.createElement("articulations"); nt.appendChild(a); }
      a.appendChild(doc.createElement(name));
    }
    return true;
  }

  /* ---------- Faulenzer (Taktwiederholung) ---------- */

  /** Wiederholungs-Läufe: [{start, ende}] als Indizes in takte(doc) (MusicXML measure-repeat). */
  function faulenzerLaeufe(doc) {
    const alle = takte(doc), laeufe = [];
    let start = -1;
    alle.forEach((m, i) => {
      for (const mr of m.querySelectorAll("attributes > measure-style > measure-repeat")) {
        if (mr.getAttribute("type") === "start") {
          if (start >= 0) laeufe.push({ start, ende: i - 1 });
          start = i;
        } else if (start >= 0) {
          laeufe.push({ start, ende: i - 1 });
          start = -1;
        }
      }
    });
    if (start >= 0) laeufe.push({ start, ende: alle.length - 1 });
    return laeufe.filter((l) => l.start > 0 && l.ende >= l.start);
  }

  /** Nummer des Takts, den Takt nr wiederholt (Faulenzer), sonst null. */
  function faulenzer(doc, nr) {
    const alle = takte(doc);
    const i = alle.findIndex((m) => m.getAttribute("number") === String(nr));
    if (i < 0) return null;
    return faulenzerLaeufe(doc).some((l) => i >= l.start && i <= l.ende) ? alle[i - 1].getAttribute("number") : null;
  }

  /** Noten der Faulenzer-Takte aus dem jeweils vorigen Takt neu übernehmen (nach einer Änderung dort). */
  function faulenzerAktualisieren(doc) {
    const alle = takte(doc);
    for (const l of faulenzerLaeufe(doc)) {
      for (let i = l.start; i <= l.ende; i++) {
        const m = alle[i], quelle = alle[i - 1];
        const alt = Array.from(m.children).filter((k) => ["note", "backup", "forward"].includes(k.tagName));
        let letzte = null;
        for (const k of Array.from(quelle.children)) {
          if (!["note", "backup", "forward"].includes(k.tagName)) continue;
          const kopie = k.cloneNode(true), platz = alt.shift();
          for (const x of Array.from(kopie.querySelectorAll("tie, tied, slur"))) x.remove();
          // Note für Note ersetzen: Text, Lautstärke und Gabel dieses Takts bleiben an ihrer Stelle
          if (platz) platz.replaceWith(kopie);
          else if (letzte) letzte.after(kopie);
          else m.insertBefore(kopie, strich(m, "right"));
          letzte = kopie;
        }
        for (const k of alt) k.remove();
      }
    }
  }

  /** Taktwiederholung um Takt nr aufheben: Die Takte des Laufs zeigen danach ihre Noten (wenn ein
   *  Faulenzer-Takt selbst geändert wird, ist er keine reine Wiederholung mehr). */
  function faulenzerAufloesen(doc, nr) {
    const alle = takte(doc);
    const i = alle.findIndex((m) => m.getAttribute("number") === String(nr));
    const lauf = faulenzerLaeufe(doc).find((l) => i >= l.start && i <= l.ende);
    if (!lauf) return false;
    for (const k of [lauf.start, lauf.ende + 1]) {
      const m = alle[k];
      if (!m) continue;
      for (const mr of Array.from(m.querySelectorAll("attributes > measure-style > measure-repeat"))) {
        const stil = mr.parentNode;
        mr.remove();
        if (!stil.children.length) stil.remove();
      }
    }
    return true;
  }

  /* ---------- Balken ---------- */

  function gruppenLaenge(z) {
    if (z.beatType === 8 && z.beats % 3 === 0) return 3 * TEILE / 2;        // 6/8, 9/8, 12/8
    if (z.beatType === 2) return 2 * TEILE;                                    // Alla breve: halbe Takte
    return 4 * TEILE / z.beatType;                                             // x/4: je Viertel
  }

  function balkenTakt(m, z) {
    for (const b of m.querySelectorAll("note > beam")) b.remove();
    for (const s of m.querySelectorAll("note > stem")) s.remove();
    const laenge = gruppenLaenge(z);
    const proStimme = {};
    const zeit = {};
    for (const note of kinder(m, "note")) {
      const n = info(note);
      if (n.akkord) continue;
      const t = zeit[n.stimme] || 0;
      if (!n.vorschlag) zeit[n.stimme] = t + n.dauer;
      (proStimme[n.stimme] = proStimme[n.stimme] || []).push({ ...n, start: t });
    }
    for (const liste of Object.values(proStimme)) {
      let gruppe = [];
      const abschliessen = () => {
        if (gruppe.length >= 2) balkenSchreiben(gruppe);
        gruppe = [];
      };
      for (const n of liste) {
        const balkbar = !n.pause && !n.vorschlag && FAEHNCHEN[n.typ];
        if (!balkbar) { abschliessen(); continue; }
        if (gruppe.length && Math.floor(n.start / laenge) !== Math.floor(gruppe[0].start / laenge)) abschliessen();
        gruppe.push(n);
      }
      abschliessen();
    }
  }

  function balkenSchreiben(gruppe) {
    const doc = gruppe[0].el.ownerDocument;
    const tiefe = Math.max(...gruppe.map((n) => FAEHNCHEN[n.typ]));
    for (let stufe = 1; stufe <= tiefe; stufe++) {
      for (let i = 0; i < gruppe.length; i++) {
        if (FAEHNCHEN[gruppe[i].typ] < stufe) continue;
        const vorher = i > 0 && FAEHNCHEN[gruppe[i - 1].typ] >= stufe;
        const nachher = i + 1 < gruppe.length && FAEHNCHEN[gruppe[i + 1].typ] >= stufe;
        let wert;
        if (stufe === 1) wert = i === 0 ? "begin" : i === gruppe.length - 1 ? "end" : "continue";
        else if (vorher && nachher) wert = "continue";
        else if (nachher) wert = "begin";
        else if (vorher) wert = "end";
        else wert = i === 0 ? "forward hook" : "backward hook";
        const b = doc.createElement("beam");
        b.setAttribute("number", String(stufe));
        b.textContent = wert;
        einordnen(gruppe[i].el, b);
      }
    }
  }

  function balkenSetzen(doc) {
    const { alle, zustand } = ueberblick(doc);
    alle.forEach((m, i) => balkenTakt(m, zustand[i]));
  }

  /* ---------- Schlüssel (für Transposition in den Bassschlüssel) ---------- */

  function schluesselSetzen(doc, zeichen, linie) {
    let vorhanden = false;
    for (const c of doc.querySelectorAll("attributes > clef")) {
      setzeText(c, "sign", zeichen);
      setzeText(c, "line", linie);
      const okt = kind(c, "clef-octave-change");
      if (okt) okt.remove();
      vorhanden = true;
    }
    if (!vorhanden) {
      const erster = takte(doc)[0];
      if (!erster) return;
      const c = doc.createElement("clef");
      setzeText(c, "sign", zeichen);
      setzeText(c, "line", linie);
      attributEinsetzen(erster, c);
    }
  }

  /* ---------- Titel ---------- */

  function titelSetzen(doc, titel, stimme, komponist = "") {
    const wurzel = doc.documentElement;
    let work = kind(wurzel, "work");
    if (!work) {
      work = doc.createElement("work");
      wurzel.insertBefore(work, wurzel.firstElementChild);
    }
    setzeText(work, "work-title", titel || "");
    for (const pn of doc.querySelectorAll("part-name, score-instrument > instrument-name")) pn.textContent = stimme || "";
    let angaben = kind(wurzel, "identification");
    const alt = angaben && kinder(angaben, "creator").find((c) => c.getAttribute("type") === "composer");
    if (!komponist) {
      if (alt) alt.remove();
      return;
    }
    if (!angaben) {
      angaben = doc.createElement("identification");
      const davor = ["work", "movement-number", "movement-title"];
      wurzel.insertBefore(angaben, Array.from(wurzel.children).find((k) => !davor.includes(k.tagName)));
    }
    const eintrag = alt || angaben.insertBefore(doc.createElement("creator"), angaben.firstElementChild);
    eintrag.setAttribute("type", "composer");
    eintrag.textContent = komponist;
  }

  function titelLesen(doc) {
    const wt = doc.querySelector("work > work-title");
    return wt ? wt.textContent.trim() : "";
  }

  /* ---------- Deutsche Tonnamen ---------- */

  function tonname(schritt, alter, oktave) {
    const grund = { C: "c", D: "d", E: "e", F: "f", G: "g", A: "a", B: "h" }[schritt];
    let name;
    if (alter === -1) name = { E: "es", A: "as", B: "b" }[schritt] || grund + "es";
    else if (alter === -2) name = { E: "eses", A: "asas", B: "heses" }[schritt] || grund + "eses";
    else if (alter === 1) name = grund + "is";
    else if (alter === 2) name = grund + "isis";
    else name = grund;
    // Helmholtz: c (kleine Oktave) = C3, c' = C4, c'' = C5 …
    if (oktave >= 3) return name + "'".repeat(oktave - 3);
    return name.charAt(0).toUpperCase() + name.slice(1) + ",".repeat(Math.max(0, 2 - oktave));
  }

  const ZEICHEN = { whole: "Ganze", half: "Halbe", quarter: "♩", eighth: "♪", "16th": "16tel", "32nd": "32tel", "64th": "64tel" };

  function beschriftung(n) {
    const zeichen = [n.kreuz ? "×" : "", n.el ? artikulationen(n.el).map((a) => ARTIKULATIONEN.find((x) => x.name === a).zeichen).join(" ") : "",
      n.el && !n.akkord && !n.vorschlag ? dynamikBei(n.el).map((l) => l.text).join(" ") : ""].filter(Boolean).join(" ");
    if (n.pause && n.ganztakt) return { wert: "Takt", name: "Ganztaktpause", zeichen };
    const wert = (ZEICHEN[n.typ] || "?") + ".".repeat(n.punkte) + (n.triole ? "³" : "");
    if (n.pause) return { wert, name: "Pause", zeichen };
    return { wert, name: tonname(n.schritt, n.alter, n.oktave) + (n.vorschlag ? " (Vorschlag)" : ""), zeichen };
  }

  return {
    TEILE, laden, alsText, takte, takt, noten, info, pruefen, ueberblick, zustandBei, tonartAlter,
    akkordVon, notenwertSetzen, tonhoeheSetzen, stufe, vorzeichen, pauseUmschalten, loeschen, einfuegenNach,
    balkenSetzen, balkenTakt, schluesselSetzen, titelSetzen, titelLesen, tonname, beschriftung, dauerVon,
    vorzeichenTakt, vorzeichenSetzen, geltendesAlter, faulenzer, faulenzerAktualisieren, faulenzerAufloesen,
    ARTIKULATIONEN, artikulationen, artikulationUmschalten, fuerVerovio,
    taktBlock, taktEinfuegenNach, taktLoeschen, mehrtaktpauseSetzen, pausenLaenge,
    TONARTEN, SCHLUESSEL, tonartText, taktartText, angabenBei, taktartSetzen, tonartSetzen, schluesselAendern,
    boegenBei, boegenRichten, haltebogenUmschalten, bindebogenUmschalten, bindebogenLaenge, vorschlagUmschalten,
    stricheBei, stricheSetzen, taktTeilen, taktVerbinden,
    texte, textEinfuegen, textEntfernen, istStudierzeichen,
    spielBloecke, ablauf, ablaufText,
    sprungArt, spruengeAuszeichnen, zeichenEinfuegen,
    kreuzUmschalten,
    dynamikLesen, dynamikBei, dynamikSetzen, dynamikEntfernen,
    gabelEinfuegen, gabelVerlaengern, gabelEnde, gabelnRichten, lautstaerkeAngaben, pegelVerlauf, pegelAblauf, schlag, zeitmass,
  };
})();
