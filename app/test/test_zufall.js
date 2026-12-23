// Zufallstest: lange Folgen aller Bearbeitungen in beliebiger Reihenfolge, wie in partitur.js (aendern, taktUmbauen, textAendern).
// Nach jedem Schritt muss das Stück in sich stimmig sein: Bögen, Gabeln und Klammern haben Anfang und Ende, übergebundene Noten
// klingen gleich, Wiederholungstakte gleichen dem Takt davor, Speichern und Laden ändert nichts.
// Aufruf: node test_zufall.js [adresse] [Saat …]   Die Saat steht in der Fehlermeldung; dieselbe Saat ergibt dieselben Schritte.
const { chromium } = require("playwright");
const path = require("path");

const SCHRITTE = 300, SAATEN = process.argv.slice(3).map(Number);
if (!SAATEN.length) SAATEN.push(1, 2, 3, 4);

/* ---------- Ein Stück mit allem, was sich gegenseitig stören kann ---------- */
const DAUER = { "16th": 1, eighth: 2, quarter: 4, half: 8, whole: 16 };
function n(ton, typ = "quarter", { alter = 0, vorschlag = false, akkord = false, tie = "", slur = "", punkt = false, mehr = "" } = {}) {
  const dauer = DAUER[typ] * (punkt ? 1.5 : 1), nt = (tie ? `<tied type="${tie}"/>` : "") + (slur ? `<slur type="${slur}" number="1"/>` : "") + mehr;
  return `<note>${vorschlag ? "<grace/>" : ""}${akkord ? "<chord/>" : ""}<pitch><step>${ton[0]}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${ton[1]}</octave></pitch>` +
    `${vorschlag ? "" : `<duration>${dauer}</duration>`}${tie ? `<tie type="${tie}"/>` : ""}<voice>1</voice><type>${typ}</type>${punkt ? "<dot/>" : ""}${nt ? `<notations>${nt}</notations>` : ""}</note>`;
}
const pause = (typ) => `<note><rest/><duration>${DAUER[typ]}</duration><voice>1</voice><type>${typ}</type></note>`;
const ganz = (d = 16) => `<note><rest measure="yes"/><duration>${d}</duration><voice>1</voice></note>`;
const keil = (art) => `<direction placement="below"><direction-type><wedge type="${art}" number="1"/></direction-type></direction>`;
const laut = (z) => `<direction placement="below"><direction-type><dynamics><${z}/></dynamics></direction-type></direction>`;
const links = (innen) => `<barline location="left">${innen}</barline>`, rechts = (innen) => `<barline location="right">${innen}</barline>`;
const angabe = (innen) => `<attributes>${innen}</attributes>`;
const TAKTE = [
  angabe('<divisions>4</divisions><key><fifths>-2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>') + n("F5", "eighth") + n("E5", "eighth", { alter: 1 }),
  links('<bar-style>heavy-light</bar-style><repeat direction="forward"/>') + laut("mf") + n("D5", "quarter", { slur: "start" }) + n("C5") + n("B4", "quarter", { alter: -1, slur: "stop" }) + n("A4"),
  keil("crescendo") + n("G4", "half") + n("A4", "half", { tie: "start" }),
  n("A4", "quarter", { tie: "stop" }) + keil("stop") + n("B4", "eighth", { vorschlag: true }) + n("C5", "quarter", { alter: 1 }) + n("D5", "half", { mehr: "<fermata/>" }),
  n("D4", "eighth") + n("E4", "eighth", { alter: -1 }) + pause("quarter") + n("F4", "quarter", { mehr: "<articulations><staccato/></articulations>" }) + n("F4", "quarter", { mehr: "<articulations><accent/></articulations>" }),
  angabe('<measure-style><measure-repeat type="start">1</measure-repeat></measure-style>') + n("D4", "eighth") + n("E4", "eighth", { alter: -1 }) + pause("quarter") + n("F4") + n("F4"),
  n("D4", "eighth") + n("E4", "eighth", { alter: -1 }) + pause("quarter") + n("F4") + n("F4"),
  angabe('<measure-style><measure-repeat type="stop"/></measure-style>') + links('<ending number="1" type="start"/>') + n("B4", "half", { alter: -1 }) + n("D5", "half", { akkord: true }) + n("B4", "half", { alter: -1 }) + n("D5", "half", { akkord: true }) +
    rechts('<bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/>'),
  links('<ending number="2" type="start"/>') + n("G4", "whole") + rechts('<bar-style>light-light</bar-style><ending number="2" type="discontinue"/>'),
  angabe('<key><fifths>3</fifths></key><time><beats>3</beats><beat-type>4</beat-type></time><measure-style><multiple-rest>3</multiple-rest></measure-style>') + ganz(12), ganz(12), ganz(12),
  laut("p") + keil("diminuendo") + n("C5", "quarter", { alter: 1, punkt: true, slur: "start" }) + n("B4", "eighth") + n("A4", "quarter") + keil("stop"),
  n("G4", "16th", { alter: 1 }) + n("A4", "16th") + n("B4", "16th") + n("C5", "16th", { alter: 1 }) + n("D5", "half", { slur: "stop" }),
  angabe('<time><beats>6</beats><beat-type>8</beat-type></time><clef><sign>F</sign><line>4</line></clef>') + n("E3", "quarter", { punkt: true }) + n("E3", "quarter", { punkt: true, mehr: "<articulations><tenuto/></articulations>" }),
  n("A2", "half", { punkt: true }) + rechts("<bar-style>light-heavy</bar-style>"),
];
const XML = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Zufall</part-name></score-part></part-list><part id="P1">` +
  TAKTE.map((t, i) => `<measure number="${i}"${i ? "" : ' implicit="yes"'}>${t}</measure>`).join("") + "</part></score-partwise>";

function lauf([xml, schritte, saat]) {
  const N = NotenXML, fehler = [], zahl = {}, verlauf = [];
  let x = (saat * 7919 + 17) % 2147483648, doc = N.laden(xml);
  const zufall = (k) => { x = (x * 1103515245 + 12345) % 2147483648; return Math.floor(x / 2147483648 * k); };
  const aus = (liste) => liste[zufall(liste.length)];

  /* Was in jedem Zustand gelten muss */
  const maengel = () => {
    const f = [], alle = N.takte(doc), wo = (el) => "Takt " + el.closest("measure").getAttribute("number");
    const erste = alle[0].getAttribute("implicit") === "yes" ? 0 : 1;             // Takt 0 ist der Auftakt
    alle.forEach((m, i) => { if (Number(m.getAttribute("number")) !== erste + i) f.push(`Taktnummer ${m.getAttribute("number")} statt ${erste + i}`); });
    const folge = [];
    for (const m of alle) {
      if (!N.noten(m).length) f.push("leerer " + wo(m.firstElementChild || m));
      for (const t of N.noten(m)) { if (t.akkord && folge.length) folge[folge.length - 1].push(t); else folge.push([t]); }
    }
    const marken = (el, name, art) => Array.from(el.querySelectorAll(name)).filter((b) => b.getAttribute("type") === art).length;
    let bogen = null;
    folge.forEach((toene, i) => {
      for (const t of toene) {
        const [an, ab] = ["start", "stop"].map((art) => marken(t.el, "tie", art));
        if (an > 1 || ab > 1 || an !== marken(t.el, "tied", "start") || ab !== marken(t.el, "tied", "stop")) f.push("<tie> und <tied> verschieden, " + wo(t.el));
        if (t.pause && (an || ab || t.el.querySelector("slur"))) f.push("Bogen an einer Pause, " + wo(t.el));
        const partner = (nachbar, art) => (nachbar || []).some((p) => p.schritt === t.schritt && p.oktave === t.oktave && p.alter === t.alter && marken(p.el, "tie", art));
        if (an && !partner(folge[i + 1], "stop")) f.push("Haltebogen ohne Ende, " + wo(t.el));
        if (ab && !partner(folge[i - 1], "start")) f.push("Haltebogen ohne Anfang, " + wo(t.el));
        if (t.vorschlag ? t.el.querySelector("duration") : !(t.dauer > 0)) f.push("Dauer falsch, " + wo(t.el));
      }
      if (toene.length > 1 && (toene.some((t) => t.pause) || new Set(toene.map((t) => [t.typ, t.punkte, t.triole, t.dauer, t.vorschlag].join())).size > 1)) f.push("Akkord uneinheitlich, " + wo(toene[0].el));
      if (toene.slice(1).some((t) => N.artikulationen(t.el).length)) f.push("Zeichen an einem Akkordton statt an der Hauptnote, " + wo(toene[0].el));
      const [an, ab] = ["start", "stop"].map((art) => toene.reduce((s, t) => s + marken(t.el, "slur", art), 0));
      if (an > 1 || ab > 1) f.push("zwei Bögen an einer Note, " + wo(toene[0].el));
      if (ab) { if (bogen === null) f.push("Bindebogen ohne Anfang, " + wo(toene[0].el)); bogen = null; }
      if (an) { if (bogen !== null) f.push("Bindebogen im Bindebogen, " + wo(toene[0].el)); bogen = i; }
    });
    if (bogen !== null) f.push("Bindebogen ohne Ende, " + wo(folge[bogen][0].el));
    const gabel = new Map();
    let klammer = null, wdh = false;
    alle.forEach((m, i) => {
      for (const k of m.children) {
        if (k.tagName === "note") for (const g of gabel.values()) g.note = true;
        const w = k.tagName === "direction" ? k.querySelector("wedge") : null, nr = w && (w.getAttribute("number") || "1");
        if (w && w.getAttribute("type") !== "stop") { if (gabel.has(nr)) f.push("Gabel in der Gabel, " + wo(k)); gabel.set(nr, { note: false }); }
        else if (w) { if (!gabel.has(nr) || !gabel.get(nr).note) f.push("Gabel ohne Anfang oder ohne Note, " + wo(k)); gabel.delete(nr); }
        if (k.tagName === "barline" && !k.children.length) f.push("leerer Taktstrich, " + wo(k));
      }
      for (const e of m.querySelectorAll("ending")) {
        if (e.getAttribute("type") === "start") { if (klammer) f.push("Klammer in der Klammer, " + wo(e)); klammer = e.getAttribute("number"); }
        else { if (klammer !== e.getAttribute("number")) f.push("Klammer ohne Anfang, " + wo(e)); klammer = null; }
      }
      const r = m.querySelector("measure-repeat");
      if (r) wdh = r.getAttribute("type") === "start";
      const inhalt = (y) => N.noten(y).map((t) => [t.pause, t.schritt, t.oktave, t.alter, t.typ, t.punkte, t.dauer].join()).join(" ");
      if (wdh && i && inhalt(m) !== inhalt(alle[i - 1])) f.push("Wiederholungstakt weicht ab, " + wo(m.firstElementChild));
    });
    if (gabel.size) f.push("Gabel ohne Ende");
    if (klammer) f.push("Klammer ohne Ende");
    return f;
  };

  const aendern = (nr, tat) => {
    N.faulenzerAufloesen(doc, nr);
    const m = N.takt(doc, nr), liste = N.noten(m), i = zufall(liste.length), z = N.zustandBei(doc, nr);
    tat(liste[i], z, liste, i);
    N.boegenRichten(doc);
    N.balkenTakt(m, z);
    N.faulenzerAktualisieren(doc);
    N.gabelnRichten(doc);
    N.vorzeichenSetzen(doc);
  };
  const umbauen = (tat) => { if (!tat()) return; N.boegenRichten(doc); N.gabelnRichten(doc); N.vorzeichenSetzen(doc); };
  const taten = {
    hoch: (nr) => aendern(nr, (t, z) => N.stufe(t.el, 1, z.fifths)),
    runter: (nr) => aendern(nr, (t, z) => N.stufe(t.el, -1, z.fifths)),
    vorzeichen: (nr) => aendern(nr, (t) => N.vorzeichen(t.el, zufall(3) - 1)),
    notenwert: (nr) => aendern(nr, (t) => N.notenwertSetzen(t.el, aus(["whole", "half", "quarter", "eighth", "16th"]), zufall(2), !zufall(4))),
    pause: (nr) => aendern(nr, (t) => N.pauseUmschalten(t.el)),
    note: (nr) => aendern(nr, (t) => N.einfuegenNach(t.el)),
    loeschen: (nr) => aendern(nr, (t) => N.loeschen(t.el)),
    artikulation: (nr) => aendern(nr, (t) => { if (!t.pause) N.artikulationUmschalten(t.el, aus(N.ARTIKULATIONEN).name); }),
    haltebogen: (nr) => aendern(nr, (t) => { if (N.boegenBei(doc, t.el).haltenGeht) N.haltebogenUmschalten(doc, t.el); }),
    bindebogen: (nr) => aendern(nr, (t) => { if (N.boegenBei(doc, t.el).bindenGeht) N.bindebogenUmschalten(doc, t.el); }),
    laenger: (nr) => aendern(nr, (t) => { const b = N.boegenBei(doc, t.el).binden; if (b && b.laenger) N.bindebogenLaenge(doc, t.el, 1); }),
    kuerzer: (nr) => aendern(nr, (t) => { const b = N.boegenBei(doc, t.el).binden; if (b && b.kuerzer) N.bindebogenLaenge(doc, t.el, -1); }),
    vorschlag: (nr) => aendern(nr, (t) => { if (N.boegenBei(doc, t.el).vorschlagGeht) N.vorschlagUmschalten(doc, t.el); }),
    striche: (nr) => N.stricheSetzen(doc, nr, { anfang: !zufall(3), ende: aus(["einfach", "einfach", "doppelt", "schluss", "wiederholung"]), klammer: aus(["", "", "1", "2", "1, 2"]) }),
    taktart: (nr) => N.taktartSetzen(doc, nr, aus([null, { beats: 3, beatType: 4, symbol: "" }, { beats: 6, beatType: 8, symbol: "" }, { beats: 2, beatType: 2, symbol: "cut" }])),
    tonart: (nr) => N.tonartSetzen(doc, nr, zufall(3) ? zufall(15) - 7 : null),
    schluessel: (nr) => N.schluesselAendern(doc, nr, aus([null, "G2", "F4", "C3", "C4"])),
    teilen: (nr) => umbauen(() => N.taktTeilen(doc, nr, aus(N.noten(N.takt(doc, nr))).el)),
    verbinden: (nr) => umbauen(() => N.taktVerbinden(doc, nr)),
    taktDazu: (nr) => umbauen(() => N.taktEinfuegenNach(doc, nr)),
    taktWeg: (nr) => umbauen(() => N.taktLoeschen(doc, nr)),
    pausentakte: (nr) => umbauen(() => N.mehrtaktpauseSetzen(doc, nr, 1 + zufall(5))),
    gabel: (nr) => N.gabelEinfuegen(doc, nr, aus(["crescendo", "diminuendo"]), aus(N.noten(N.takt(doc, nr))).el),
    gabelLaenger: () => { const w = Array.from(doc.querySelectorAll("wedge")).filter((q) => q.getAttribute("type") !== "stop"); if (w.length) N.gabelVerlaengern(aus(w).closest("direction")); },
    lautstaerke: (nr) => N.dynamikSetzen(doc, nr, aus(["p", "f", "p–f", "sfz"]), aus(N.noten(N.takt(doc, nr))).el),
    text: (nr) => N.textEinfuegen(doc, nr, aus(["rit.", "Trio", "A", "D.C. al Fine", "Fine"]), null),
  };
  const namen = Object.keys(taten), anfang = maengel();
  if (anfang.length) return { fehler: ["schon am Anfang: " + anfang.join("; ")], zahl };
  for (let i = 0; i < schritte && fehler.length < 5; i++) {
    const davor = N.alsText(doc), name = aus(namen);
    // Ein Stück, das zu kurz oder zu lang geworden ist, wird wieder gestreckt oder gekürzt
    const alle = N.takte(doc), tat = alle.length < 8 ? "taktDazu" : alle.length > 30 ? "taktWeg" : name;
    const nr = Number(alle[N.taktBlock(doc, aus(alle).getAttribute("number")).start].getAttribute("number"));
    verlauf.push(`${tat} ${nr}`);
    zahl[tat] = (zahl[tat] || 0) + 1;
    let f = [];
    try {
      taten[tat](nr);
      f = maengel();
      N.fuerVerovio(doc);
      N.ablauf(doc);
      if (i % 10 === 0 && N.alsText(N.laden(N.alsText(doc))) !== N.alsText(doc)) f.push("Speichern und Laden verändert das Stück");
    } catch (e) {
      f.push(e.message + ((e.stack || "").split("\n")[1] || ""));
    }
    if (!f.length) continue;
    fehler.push(`Schritt ${i} (${verlauf.slice(-3).join(", ")}): ${f.slice(0, 3).join("; ")}`);
    doc = N.laden(davor);
  }
  return { fehler, zahl, takte: N.takte(doc).length };
}

(async () => {
  const browser = await chromium.launch(), ergebnis = [];
  try {
    await Promise.all(SAATEN.map(async (saat) => {
      const s = await browser.newPage();
      s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));
      await s.setContent("<html><body></body></html>");
      await s.addScriptTag({ path: path.join(__dirname, "..", "quelle", "notenxml.js") });
      const r = await s.evaluate(lauf, [XML, SCHRITTE, saat]);
      for (const f of r.fehler) ergebnis.push(`FEHLER  Saat ${saat}, ${f}`);
      if (!r.fehler.length) ergebnis.push(`OK      Saat ${saat}: ${SCHRITTE} Schritte aus ${Object.keys(r.zahl).length} Bearbeitungen, am Ende ${r.takte} Takte, alles stimmig`);
    }));
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n").slice(0, 3).join(" "));
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
