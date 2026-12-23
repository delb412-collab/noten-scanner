// Browsertest: Bögen, Vorschläge, Taktstriche, Klammern und Schlüssel von Hand ändern, Takte teilen und verbinden.
// Aufruf: node test_boegen.js [app-url]   (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const LAENGE = { eighth: 1, quarter: 2, half: 4, whole: 8 };
const note = (s, o, typ = "quarter", { alter = 0, tie = "", slur = "", mehr = "", akkord = false } = {}) =>
  `<note>${akkord ? "<chord/>" : ""}<pitch><step>${s}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${o}</octave></pitch><duration>${LAENGE[typ]}</duration>` +
  `${tie ? `<tie type="${tie}"/>` : ""}<voice>1</voice><type>${typ}</type><notations>${tie ? `<tied type="${tie}"/>` : ""}` +
  `${slur ? `<slur type="${slur}" number="1"/>` : ""}${mehr}</notations></note>`;
const pause = (typ) => `<note><rest/><duration>${LAENGE[typ]}</duration><voice>1</voice><type>${typ}</type></note>`;
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>2</divisions><key><fifths>-1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
${note("C", 5)}${note("D", 5)}${note("E", 5)}${note("F", 5, "quarter", { alter: 1 })}</measure>
<measure number="2">${note("F", 5)}${note("G", 5)}${pause("quarter")}${note("A", 4)}</measure>
<measure number="3">${note("A", 4)}${note("A", 4)}${note("A", 4, "quarter", { mehr: "<articulations><staccato/></articulations>" })}${note("B", 4, "quarter", { alter: -1 })}</measure>
<measure number="4">${note("C", 5, "half")}${note("E", 5, "half", { akkord: true })}${note("C", 5, "half")}${note("E", 5, "half", { akkord: true })}</measure>
<measure number="5">${note("G", 4)}${note("A", 4)}${note("B", 4, "quarter", { alter: -1 })}${note("C", 5)}${note("D", 5)}${note("E", 5)}${note("F", 5)}${note("D", 5)}</measure>
<measure number="6">${note("C", 5, "half", { slur: "start" })}</measure>
<measure number="7">${note("D", 5, "quarter")}${note("E", 5, "quarter", { slur: "stop" })}</measure>
<measure number="8">${note("C", 5, "whole")}<barline location="right"><bar-style>light-heavy</bar-style></barline></measure>
</part></score-partwise>`;
const box = (x) => [x, 10, x + 200, 110];
const TAKTE = [{ nr: 5, seite: 0, box: box(10), status: "unsicher", gruende: ["Takt ist um eine Ganze zu lang"] },
               { nr: 6, seite: 0, box: box(220), status: "unsicher", gruende: ["Takt ist um eine Halbe zu kurz"] },
               { nr: 7, seite: 0, box: box(430), status: "unsicher", gruende: ["Takt ist um eine Halbe zu kurz"] },
               { nr: 8, seite: 0, box: box(640), status: "ok", gruende: [] }];

const ergebnis = [];
const pruefen = (ok, text) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + text);

(async () => {
  const browser = await chromium.launch();
  try {
    const oeffnen = async (geraet) => {
      const s = await (await browser.newContext({ ...devices[geraet], serviceWorkers: "block" })).newPage();
      s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));
      await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
      await s.goto(BASIS);
      await s.waitForFunction(() => typeof Partitur !== "undefined" && typeof vorgang === "function");
      await s.evaluate(async ([xml, takte]) => {
        await vorgang("meta", "readwrite", (st) => st.put({ musicxml: xml, takte, bestaetigt: [], bilder: [],
          meta: { titel: "Bogen-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" },
          anzeige: { nach: "c", oktave: "auto" }, geaendert: false }, "partitur"));
        await Partitur.wiederherstellen();
      }, [XML, TAKTE]);
      await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
      return s;
    };
    const s = await oeffnen("iPhone 13");
    /* Töne eines Takts mit Marken: ( Bindebogen beginnt, ) endet, ~ davor: übergebunden, ~ danach: Haltebogen beginnt, * Vorschlag */
    const lies = (nr) => s.evaluate((n) => NotenXML.noten(NotenXML.takt(Partitur._P.doc, n)).map((x) => {
      const hat = (name, art) => Array.from(x.el.querySelectorAll(`notations > ${name}`)).some((b) => b.getAttribute("type") === art);
      const klingt = (art) => Array.from(x.el.children).some((b) => b.tagName === "tie" && b.getAttribute("type") === art);
      if (klingt("start") !== hat("tied", "start") || klingt("stop") !== hat("tied", "stop")) return "WIDERSPRUCH";
      return (hat("tied", "stop") ? "~" : "") + (x.vorschlag ? "*" : "") + (x.pause ? "Pause" : x.schritt + x.oktave + ({ 1: "#", "-1": "b" }[x.alter] || "")) +
        (hat("slur", "stop") ? ")" : "") + (hat("slur", "start") ? "(" : "") + (hat("tied", "start") ? "~" : "");
    }).join(" "), nr);
    const waehlen = async (nr, stelle) => {
      await s.evaluate((n) => Array.from(document.querySelectorAll("#partitur-noten g.measure"))[n - 1].dispatchEvent(new MouseEvent("click", { bubbles: true })), nr);
      await s.click(`#takt-noten .notenchip:nth-child(${stelle})`);
    };
    const knopf = (id) => s.evaluate((q) => { const k = document.querySelector(q); return (k.disabled ? "gesperrt" : k.classList.contains("an") ? "an" : "aus"); }, id);
    const bogenzeile = () => s.evaluate(() => { const z = document.querySelector("#takt-bogen"); return z.classList.contains("versteckt") ? "" : [document.querySelector("#takt-bogen-text").textContent,
      document.querySelector("#takt-bogen-kuerzer").disabled ? "" : "−", document.querySelector("#takt-bogen-laenger").disabled ? "" : "+"].join("|"); });
    const fertig = () => s.waitForSelector("#partitur-noten:not([aria-busy])");              // das große Notenbild folgt nach einer kurzen Tipp-Pause
    const gezeichnet = async () => (await fertig(), s.evaluate(() => ["slur", "tie"].map((k) => new Set(Array.from(document.querySelectorAll(`#partitur-noten g.${k}[id]`)).map((g) => g.id)).size).join("/")));
    const zurueck = async (n) => { for (let i = 0; i < n; i++) await s.click("#takt-rueckgaengig"); };

    // ---------- Bindebogen: setzen, verlängern (über den Taktstrich), verkürzen, löschen ----------
    pruefen((await gezeichnet()) === "1/0", `Zu Beginn ein Bindebogen aus der Erkennung (${await gezeichnet()})`);
    await waehlen(1, 2);
    pruefen((await knopf("#takt-binden")) === "aus" && (await knopf("#takt-halten")) === "gesperrt", "Nächste Note höher: Bindebogen möglich, Haltebogen nicht");
    await s.click("#takt-binden");
    pruefen((await lies(1)) === "C5 D5( E5) F5#" && (await bogenzeile()) === "Bogen über 2 Noten||+", `Bindebogen gesetzt: ${await lies(1)}; ${await bogenzeile()}`);
    await s.click("#takt-bogen-laenger");
    await s.click("#takt-bogen-laenger");
    pruefen((await lies(1)) === "C5 D5( E5 F5#" && (await lies(2)) === "F5) G5 Pause A4" && (await bogenzeile()) === "Bogen über 4 Noten (bis Takt 2)|−|+", `Verlängert bis Takt 2: ${await lies(2)}; ${await bogenzeile()}`);
    await s.click("#takt-bogen-laenger");
    pruefen((await lies(2)) === "F5 G5) Pause A4" && (await bogenzeile()).endsWith("|−|"), `Vor der Pause ist Schluss: ${await lies(2)}; ${await bogenzeile()}`);
    pruefen((await gezeichnet()) === "2/0", `Im Notenbild jetzt zwei Bindebögen (${await gezeichnet()})`);
    await waehlen(2, 1);
    pruefen((await knopf("#takt-binden")) === "an" && (await bogenzeile()).startsWith("Bogen über 5 Noten (ab Takt 1)"), `Auch mitten im Bogen zu sehen: ${await bogenzeile()}`);
    await s.click("#takt-bogen-kuerzer");
    await s.click("#takt-binden");
    pruefen((await lies(1)) === "C5 D5 E5 F5#" && (await lies(2)) === "F5 G5 Pause A4", "Antippen löscht den Bogen, auch von der Mitte aus");
    await zurueck(6);

    // ---------- Haltebogen über den Taktstrich: Der zweite Ton klingt wie der erste ----------
    await waehlen(1, 4);
    pruefen((await knopf("#takt-halten")) === "aus", "Gleiche Stufe im nächsten Takt: Haltebogen möglich");
    await s.click("#takt-halten");
    pruefen((await lies(1)) === "C5 D5 E5 F5#~" && (await lies(2)) === "~F5# G5 Pause A4" && (await gezeichnet()) === "1/1", `Haltebogen: ${await lies(1)} | ${await lies(2)}`);
    pruefen(await s.evaluate(() => !NotenXML.takt(Partitur._P.doc, 2).querySelector("accidental")), "Die übergebundene Note bekommt kein eigenes Vorzeichen");
    await s.click('#takt-werkzeug [data-alter="0"]');
    pruefen((await lies(1)).endsWith("F5~") && (await lies(2)).startsWith("~F5 "), "Auflösen gilt für beide übergebundenen Noten");
    await s.click("#takt-hoch");
    pruefen((await lies(1)) === "C5 D5 E5 G5(" && (await lies(2)).startsWith("F5) "), `Andere Tonhöhe: Aus dem Haltebogen wird ein Bindebogen (${await lies(1)} | ${await lies(2)})`);
    await s.click("#takt-runter");
    pruefen((await lies(1)).endsWith("F5~") && (await lies(2)).startsWith("~F5 "), "Gleiche Tonhöhe: wieder ein Haltebogen");
    await s.click("#takt-halten");
    pruefen((await lies(1)) === "C5 D5 E5 F5" && (await lies(2)).startsWith("F5 "), "Haltebogen gelöst");
    await zurueck(5);

    // ---------- Gleiche Töne: Bindebogen ab drei Noten, oder wenn der zweite neu angestoßen wird ----------
    await waehlen(3, 1);
    await s.click("#takt-binden");
    pruefen((await lies(3)) === "A4( A4 A4) B4b", `Bindebogen über gleiche Töne beginnt mit drei Noten: ${await lies(3)}`);
    await s.click("#takt-binden");
    await waehlen(3, 2);
    await s.click("#takt-binden");
    pruefen((await lies(3)) === "A4 A4( A4) B4b", `Punkt auf der zweiten Note: Bindebogen über zwei gleiche (${await lies(3)})`);
    // Note löschen: Der Bogen rückt auf die nächste
    await s.click("#takt-bogen-laenger");
    await s.click("#takt-loeschen");
    pruefen((await lies(3)) === "A4 A4( B4b)", `Erste Bogennote gelöscht: ${await lies(3)}`);
    await zurueck(5);
    await waehlen(4, 2);
    await s.click("#takt-halten");
    pruefen((await lies(4)) === "C5 E5~ C5 ~E5" && (await gezeichnet()) === "1/1", `Akkord: Haltebogen nur am gewählten Ton (${await lies(4)})`);
    await s.click("#takt-rueckgaengig");

    // ---------- Vorschlag ----------
    await waehlen(1, 1);
    await s.click("#takt-vorschlag");
    await fertig();
    let z = await s.evaluate(() => ({ gruende: document.querySelector("#takt-gruende").textContent, folge: Array.from(NotenXML.takt(Partitur._P.doc, 1).querySelector("note").children).map((k) => k.tagName).join(" "),
      klein: ((koepfe) => koepfe.filter((k) => k < 0.8 * Math.max(...koepfe)).length)(Array.from(document.querySelectorAll("#partitur-noten g.notehead"), (k) => k.getBoundingClientRect().height)), chip: document.querySelector(".notenchip .name").textContent }));
    pruefen((await lies(1)).startsWith("*C5 D5") && z.klein === 1 && z.folge === "grace pitch voice type notations" && /Teiltakt/.test(z.gruende), `Vorschlag: ${await lies(1)}; ${z.chip}; ${z.gruende}; ${z.klein} klein; ${z.folge}`);
    await s.click('#takt-werkzeug [data-wert="16th"]');
    await s.click('#takt-werkzeug [data-wert="eighth"]');
    pruefen(await s.evaluate(() => { const n = NotenXML.takt(Partitur._P.doc, 1).querySelector("note"); return !n.querySelector("duration") && n.querySelector("type").textContent === "eighth"; }), "Ein Vorschlag bleibt auch mit anderem Notenwert ohne eigene Dauer");
    await s.click("#takt-vorschlag");
    pruefen((await lies(1)) === "C5 D5 E5 F5#" && (await s.evaluate(() => NotenXML.noten(NotenXML.takt(Partitur._P.doc, 1))[0].typ)) === "eighth", "Zurück zur Note mit eigener Dauer (Achtel)");
    await zurueck(4);
    // Eine Note mitten im Bogen wird zur Pause: Der Bogen endet beim Verkürzen auf einer Note, nicht auf der Pause
    await waehlen(1, 1);
    await s.click("#takt-binden");
    await s.click("#takt-bogen-laenger");
    await s.click("#takt-bogen-laenger");
    await waehlen(1, 3);
    await s.click("#takt-pause");
    await waehlen(1, 1);
    await s.click("#takt-bogen-kuerzer");
    pruefen((await lies(1)) === "C5( D5) Pause F5#" && (await bogenzeile()) === "Bogen über 2 Noten||", `Pause im Bogen: verkürzt bis zur Note davor (${await lies(1)})`);
    await zurueck(5);
    await waehlen(2, 2);
    pruefen((await knopf("#takt-vorschlag")) === "gesperrt", "Vor einer Pause gibt es keinen Vorschlag");

    // ---------- Schlüssel: Die Noten bleiben auf ihren Linien ----------
    const linien = () => s.evaluate(() => Array.from(document.querySelectorAll("#partitur-noten g.measure")).slice(0, 2).flatMap((m) => {
      const oben = m.querySelector("g.staff path").getBoundingClientRect().top;
      return Array.from(m.querySelectorAll("g.notehead")).map((k) => Math.round(k.getBoundingClientRect().top - oben));
    }).join(" "));
    await fertig();
    const vorher = await linien();
    await s.click("#takt-angaben");
    pruefen((await s.evaluate(() => { const w = document.querySelector("#dialog-angaben [name=schluessel]"); return w.options[w.selectedIndex].text; })) === "wie davor: Violinschlüssel", "Schlüssel steht im Fenster „Takt-/Tonart“");
    await s.click("#dialog-angaben button[value=nein]");
    await waehlen(1, 1);
    await s.click("#takt-angaben");
    await s.selectOption("#dialog-angaben [name=schluessel]", "F4");
    await s.click("#dialog-angaben button[value=ok]");
    await s.waitForTimeout(200);
    pruefen((await lies(1)) === "E3 F3 G3 A3#" && (await lies(3)) === "C3 C3 C3 D3" && (await linien()) === vorher, `Bassschlüssel: ${await lies(1)} | ${await lies(3)}, Köpfe an denselben Stellen (${(await linien()) === vorher})`);
    await s.click("#takt-rueckgaengig");
    pruefen((await lies(1)) === "C5 D5 E5 F5#", "Rückgängig: wieder Violinschlüssel");

    // ---------- Taktstriche: Wiederholung mit zwei Klammern ----------
    const striche = async (nr, { anfang, ende, klammer }) => {
      await waehlen(nr, 1);
      await s.click("#takt-striche");
      if (anfang) await s.check("#dialog-striche [name=anfang]");
      if (ende) await s.selectOption("#dialog-striche [name=ende]", ende);
      if (klammer !== undefined) await s.selectOption("#dialog-striche [name=klammer]", klammer);
      await s.click("#dialog-striche button[value=ok]");
      await s.waitForTimeout(150);
    };
    await striche(2, { anfang: true });
    await striche(3, { klammer: "1" });
    await striche(4, { klammer: "1", ende: "wiederholung" });
    await striche(5, { klammer: "2" });
    z = await s.evaluate(() => ({
      striche: Array.from(Partitur._P.doc.querySelectorAll("barline")).map((b) => b.parentNode.getAttribute("number") + b.getAttribute("location")[0] + ":" +
        Array.from(b.children).map((k) => k.tagName === "bar-style" ? k.textContent : k.tagName === "ending" ? k.getAttribute("number") + k.getAttribute("type") : k.getAttribute("direction")).join("+")).join(" "),
      ablauf: NotenXML.ablauf(Partitur._P.doc).map((i) => i + 1).join(" "), zeile: document.querySelector("#partitur-ablauf").textContent,
      gezeichnet: document.querySelectorAll("#partitur-noten g.voltaBracket").length }));
    pruefen(z.striche === "2l:heavy-light+forward 3l:1start 4r:light-heavy+1stop+backward 5l:2start 5r:2discontinue 8r:light-heavy", `Taktstriche: ${z.striche}`);
    pruefen(z.ablauf === "1 2 3 4 2 5 6 7 8" && z.gezeichnet === 2 && z.zeile.length > 5, `Gespielt wird ${z.ablauf}; ${z.zeile}; ${z.gezeichnet} Klammern im Notenbild`);
    await waehlen(4, 1);
    await s.click("#takt-striche");
    z = await s.evaluate(() => { const d = document.querySelector("#dialog-striche"); return [d.querySelector("[name=anfang]").checked, d.querySelector("[name=ende]").value, d.querySelector("[name=klammer]").value, document.querySelector("#striche-titel").textContent].join("|"); });
    pruefen(z === "false|wiederholung|1|Taktstriche: Takt 4", `Das Fenster zeigt, was gilt: ${z}`);
    await s.click("#dialog-striche button[value=ok]");
    pruefen(await s.evaluate(() => Partitur._P.rueckgaengig.length) === 4, "„Übernehmen“ ohne Änderung ändert nichts");
    await striche(4, { klammer: "", ende: "doppelt" });
    z = await s.evaluate(() => Array.from(Partitur._P.doc.querySelectorAll("ending")).map((e) => e.closest("measure").getAttribute("number") + e.getAttribute("type")).join(" ") + "|" + NotenXML.ablauf(Partitur._P.doc).length);
    pruefen(z === "3start 3discontinue 5start 5discontinue|8", `Klammer in Takt 4 weg, Doppelstrich statt Wiederholung: ${z}`);
    await zurueck(5);

    // ---------- Übersehener Taktstrich: Takt 5 (acht Viertel) teilen; erfundener: 6 und 7 verbinden ----------
    await waehlen(5, 1);
    await s.click("#takt-striche");
    pruefen(await s.isDisabled("#striche-teilen"), "Teilen geht erst, wenn die Note hinter dem Strich gewählt ist");
    await s.click("#dialog-striche button[value=nein]");
    await waehlen(5, 5);
    await s.click("#takt-striche");
    pruefen((await s.textContent("#striche-teilen")) === "Takt vor d'' (5. Note) teilen", await s.textContent("#striche-teilen"));
    await s.click("#striche-teilen");
    await s.waitForTimeout(200);
    const info = () => s.evaluate(() => Array.from(Partitur._P.takte.values()).sort((a, b) => a.nr - b.nr).map((t) => `${t.nr}:${t.status}:${t.box[0]}-${t.box[2]}`).join(" "));
    pruefen((await lies(5)) === "G4 A4 B4b C5" && (await lies(6)) === "D5 E5 F5 D5" && (await s.textContent("#takt-titel")) === "Takt 6", `Geteilt: ${await lies(5)} | ${await lies(6)}`);
    pruefen((await info()) === "5:ok:10-210 6:ok:10-210 7:unsicher:220-420 8:unsicher:430-630 9:ok:640-840", `Beide Hälften zeigen den Ausschnitt, der Hinweis ist weg: ${await info()}`);
    await waehlen(7, 1);
    await s.click("#takt-striche");
    await s.click("#striche-verbinden");
    await s.waitForTimeout(200);
    pruefen((await lies(7)) === "C5( D5 E5)" && (await s.evaluate(() => NotenXML.takte(Partitur._P.doc).length)) === 8, `Verbunden, der Bogen bleibt: ${await lies(7)}`);
    pruefen((await info()) === "5:ok:10-210 6:ok:10-210 7:ok:220-630 8:ok:640-840", `Ausschnitt über beide Takte: ${await info()}`);
    await waehlen(8, 1);
    await s.click("#takt-striche");
    pruefen(await s.isDisabled("#striche-verbinden"), "Hinter dem letzten Takt gibt es nichts zu verbinden");
    await s.click("#dialog-striche button[value=nein]");
    await zurueck(2);
    pruefen((await s.evaluate(() => NotenXML.takte(Partitur._P.doc).length)) === 8 && (await info()).startsWith("5:unsicher") && (await lies(5)).split(" ").length === 8, "Zweimal Rückgängig: alles wie am Anfang");

    // ---------- 320 px breit ----------
    const klein = await oeffnen("iPhone SE");
    await klein.evaluate(() => document.querySelectorAll("#partitur-noten g.measure")[5].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    const zuBreit = (sel) => klein.evaluate((q) => {
      const f = document.querySelector(q);
      return Array.from(f.querySelectorAll("button, select, #takt-bogen-text")).filter((b) => b.getBoundingClientRect().width && (b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > innerWidth))
        .map((b) => b.textContent.trim()).concat(f.scrollWidth > f.clientWidth ? ["Fenster"] : []);
    }, sel);
    const editor = await zuBreit("#dialog-takt");
    await klein.evaluate(() => { const f = document.querySelector("#dialog-takt"); f.scrollTop = f.scrollHeight; });
    await klein.screenshot({ path: path.join(__dirname, "ausgabe", "boegen_editor.png") });
    await klein.click("#takt-striche");
    const fenster = await zuBreit("#dialog-striche");
    await klein.screenshot({ path: path.join(__dirname, "ausgabe", "striche.png") });
    pruefen(!editor.length && !fenster.length, `Takt-Fenster und „Taktstriche“ passen auf 320 px${[...editor, ...fenster].map((x) => `; zu breit: ${x}`).join("")}`);
    const hoehe = await klein.evaluate(() => { const f = document.querySelector("#dialog-striche"); return [f.scrollHeight, f.clientHeight]; });
    pruefen(hoehe[0] <= hoehe[1], `… und ganz sichtbar, ohne zu blättern (${hoehe[0]} von ${hoehe[1]} px)`);
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n").slice(0, 3).join(" "));
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
