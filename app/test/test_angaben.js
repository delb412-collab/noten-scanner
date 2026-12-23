// Browsertest: Taktart und Tonart ab einem Takt ändern. Das gedruckte Notenbild bleibt gleich, Töne ohne eigenes
// Vorzeichen folgen der neuen Tonart, Ganztaktpausen der neuen Taktart; Hinweise zur Taktlänge, Rückgängig, Anzeige.
// Aufruf: node test_angaben.js [app-url]   (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const LAENGE = { quarter: 1, half: 2, whole: 4 };
const note = (s, o, typ = "quarter", alter = 0, tie = "") => `<note><pitch><step>${s}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${o}</octave></pitch>` +
  `<duration>${LAENGE[typ]}</duration>${tie ? `<tie type="${tie}"/>` : ""}<voice>1</voice><type>${typ}</type>${tie ? `<notations><tied type="${tie}"/></notations>` : ""}</note>`;
const pause = '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
const mehrtakt = (n) => `<attributes><measure-style><multiple-rest>${n}</multiple-rest></measure-style></attributes>`;
// Takt 2: fis mit Vorzeichen, danach dasselbe f mit Auflöser. Takt 3 → 4: Haltebogen in einen Takt mit neuer Tonart (G-Dur).
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${note("B", 4)}${note("E", 5)}${note("A", 4)}${note("C", 5)}</measure>
<measure number="2">${note("F", 5, "quarter", 1)}${note("F", 5)}${note("B", 4)}${note("E", 4)}</measure>
<measure number="3">${note("G", 4, "half")}${note("B", 4, "half", 0, "start")}</measure>
<measure number="4"><attributes><key><fifths>1</fifths></key></attributes>${note("B", 4, "quarter", 0, "stop")}${note("B", 4)}${note("F", 5, "quarter", 1)}${note("G", 4)}</measure>
<measure number="5">${note("C", 5)}${note("D", 5)}${note("E", 5)}</measure>
<measure number="6">${note("C", 5)}${note("D", 5)}${note("E", 5)}</measure>
<measure number="7">${mehrtakt(3)}${pause}</measure><measure number="8">${pause}</measure><measure number="9">${pause}</measure>
<measure number="10"><attributes><time symbol="cut"><beats>2</beats><beat-type>2</beat-type></time></attributes>${note("C", 5, "whole")}</measure>
<measure number="11">${pause}<barline location="right"><bar-style>light-heavy</bar-style></barline></measure>
</part></score-partwise>`;
const TAKTE = [
  { nr: 5, seite: 0, box: [10, 10, 200, 100], status: "unsicher", gruende: ["Taktart 3/4? Die Takte sind anders lang", "Takt ist um eine Viertel zu kurz"] },
  { nr: 6, seite: 0, box: [10, 10, 200, 100], status: "unsicher", gruende: ["Takt ist um eine Viertel zu kurz", "Tonhöhe unsicher gelesen"] },
];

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
        await vorgang("meta", "readwrite", (st) => st.put({ musicxml: xml, takte, bestaetigt: [10], bilder: [],
          meta: { titel: "Angaben-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" },
          anzeige: { nach: "c", oktave: "auto" }, geaendert: false }, "partitur"));
        await Partitur.wiederherstellen();
      }, [XML, TAKTE]);
      await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
      return s;
    };
    const s = await oeffnen("iPhone 13");
    // Lage aller Töne: Takt → „B4b E5 …“; sichtbare Vorzeichen; Dauern der Pausen; Angaben
    const stand = () => s.evaluate(() => {
      const P = Partitur._P, aus = { toene: {}, zeichen: {}, pausen: {}, angaben: {} };
      for (const m of NotenXML.takte(P.doc)) {
        const nr = m.getAttribute("number"), n = NotenXML.noten(m);
        aus.toene[nr] = n.filter((x) => !x.pause).map((x) => x.schritt + x.oktave + ({ "-1": "b", 1: "#" }[x.alter] || "")).join(" ");
        aus.zeichen[nr] = n.map((x) => x.el.querySelector("accidental")).filter(Boolean).map((a) => a.textContent).join(" ");
        aus.pausen[nr] = n.filter((x) => x.ganztakt).map((x) => x.dauer / NotenXML.TEILE).join(" ");
        aus.angaben[nr] = Array.from(m.querySelectorAll("attributes > key, attributes > time, attributes > clef")).map((a) =>
          a.tagName === "key" ? a.textContent.trim() : a.tagName === "clef" ? "G" : (a.getAttribute("symbol") || "") + a.children[0].textContent + "/" + a.children[1].textContent).join(" ");
      }
      aus.offen = Array.from(document.querySelectorAll("#partitur-noten g.takt-unsicher")).length;
      aus.info = Array.from(P.takte.values()).map((t) => `${t.nr}:${t.status}:${t.gruende.length}`).join(" ");
      aus.bestaetigt = Array.from(P.bestaetigt).join(" ");
      return aus;
    });
    const takt = async (nr) => {
      await s.evaluate((n) => {
        const nummern = [1, 2, 3, 4, 5, 6, 7, 10, 11];       // die Mehrtaktpause (7–9) ist im Notenbild ein Takt
        document.querySelectorAll("#partitur-noten g.measure")[nummern.indexOf(n)].dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }, nr);
      await s.click("#takt-angaben");
      await s.waitForSelector("#dialog-angaben[open]");
      return s.evaluate(() => {
        const wahl = (n) => { const w = document.querySelector(`#dialog-angaben [name=${n}]`); return w.options[w.selectedIndex].text; };
        return { titel: document.querySelector("#angaben-titel").textContent, taktart: wahl("taktart"), tonart: wahl("tonart"),
                 bis: document.querySelector("#angaben-bis").textContent, original: document.querySelector("#angaben-original").getBoundingClientRect().width > 0,
                 erste: document.querySelector("#dialog-angaben [name=taktart]").options[0].text };
      });
    };
    const setzen = async (taktart, tonart) => {
      if (taktart !== null) await s.selectOption("#dialog-angaben [name=taktart]", taktart);
      if (tonart !== null) await s.selectOption("#dialog-angaben [name=tonart]", tonart);
      await s.click("#dialog-angaben button[value=ok]");
      await s.waitForTimeout(200);
      return stand();
    };
    const anfang = await stand();

    // ---------- Fenster zeigt, was gilt ----------
    let d = await takt(2);
    pruefen(d.titel === "Takt-/Tonart ab Takt 2" && d.taktart === "wie davor: 4/4" && d.tonart === "wie davor: ohne ♭/♯"
            && d.bis === "So weit reicht eine Änderung: Taktart bis Takt 9, Tonart bis Takt 3, Schlüssel bis zum Schluss." && !d.original, `Fenster in Takt 2: ${JSON.stringify(d)}`);
    let z = await setzen(null, null);
    pruefen(JSON.stringify(z) === JSON.stringify(anfang) && await s.evaluate(() => !Partitur._P.rueckgaengig.length && !Partitur._P.geaendert),
            "„Übernehmen“ ohne Änderung ändert nichts");

    // ---------- Tonart ab Takt 1: zwei b statt keiner ----------
    d = await takt(1);
    pruefen(d.taktart === "4/4" && d.erste === "2/4", `Am Anfang des Stücks gibt es kein „wie davor“ (zuerst: ${d.erste})`);
    z = await setzen(null, "-2");
    pruefen(z.toene[1] === "B4b E5b A4 C5" && z.toene[2] === "F5# F5 B4b E4b" && z.toene[3] === "G4 B4b", `Töne ohne Vorzeichen folgen der Tonart: ${z.toene[1]} | ${z.toene[2]} | ${z.toene[3]}`);
    pruefen(JSON.stringify(z.zeichen) === JSON.stringify(anfang.zeichen) && z.zeichen[2] === "sharp natural", `Gedruckte Vorzeichen bleiben, wo sie sind: Takt 2 ${z.zeichen[2]}`);
    pruefen(z.toene[4] === "B4b B4 F5# G4" && z.toene[5] === anfang.toene[5], `Nächste Tonart unberührt, nur der übergebundene Ton klingt weiter: ${z.toene[4]}`);
    pruefen(z.angaben[1] === "-2 4/4 G" && z.angaben[4] === "1", `Angaben in Takt 1: ${z.angaben[1]}, in Takt 4: ${z.angaben[4]}`);
    pruefen(await s.evaluate(() => document.querySelectorAll("#partitur-noten g.keySig")[0].querySelectorAll("use").length) === 2, "Im Notenbild stehen zwei b am Zeilenanfang");
    await s.click("#takt-rueckgaengig");
    await s.waitForTimeout(200);
    pruefen(JSON.stringify(await stand()) === JSON.stringify(anfang), "Rückgängig stellt alles wieder her");

    // ---------- Tonartwechsel entfernen: „wie davor“ ----------
    d = await takt(4);
    pruefen(d.tonart === "1 ♯ (G-Dur, e-Moll)" && d.bis.endsWith("Taktart bis Takt 9, Tonart und Schlüssel bis zum Schluss."), `Takt 4: ${d.tonart}; ${d.bis}`);
    z = await setzen(null, "");
    pruefen(z.toene[4] === "B4 B4 F5 G4" && z.zeichen[4] === "" && z.angaben[4] === "", `Tonartwechsel in Takt 4 entfernt: ${z.toene[4]}`);

    // ---------- Taktart 3/4 ab Takt 5 ----------
    await takt(5);
    z = await setzen("3/4", null);
    pruefen(z.angaben[5] === "3/4" && [7, 8, 9].every((n) => z.pausen[n] === "3") && z.pausen[11] === "4", `Pausentakte 7–9 dauern 3 Viertel (${z.pausen[7]}), Takt 11 weiter ${z.pausen[11]}`);
    pruefen(z.info === "5:ok:0 6:unsicher:1" && z.offen === 1, `Hinweise zur Taktlänge entfallen, die unsichere Tonhöhe bleibt (${z.info}, ${z.offen} Takt gelb)`);
    pruefen(await s.evaluate(() => document.querySelector("#takt-gruende").textContent.includes("Takt passt (3/4)")), "Der Editor zeigt „Takt passt (3/4)“");
    const spiel = await s.evaluate(() => NotenXML.zeitmass(Partitur._P.doc, NotenXML.spielBloecke(Partitur._P.doc)).map((b) => b.laenge).join(" "));
    pruefen(spiel.startsWith("4 4 4 4 3 3 "), `Abspielen zählt 3/4 (Längen der Blöcke: ${spiel})`);

    // ---------- ¢ in Takt 10 ist in Wahrheit C mit zwei Halben; bestätigter Takt, der nicht mehr passt, wird wieder offen ----------
    d = await takt(10);
    pruefen(d.taktart === "¢ (2/2)", `Takt 10: ${d.taktart}`);
    z = await setzen("4/4 common", null);
    pruefen(z.angaben[10] === "common4/4" && z.bestaetigt === "10", `Taktart C gesetzt (${z.angaben[10]}), gleich lang: Takt 10 bleibt bestätigt`);
    pruefen(await s.evaluate(() => !!Array.from(document.querySelectorAll("#partitur-noten g.meterSig use")).find((u) => /E08A/i.test(u.getAttribute("xlink:href") || u.getAttribute("href")))), "Das C steht im Notenbild");
    await takt(10);
    z = await setzen("2/4", null);
    pruefen(z.bestaetigt === "" && z.pausen[11] === "2", `2/4: Takt 10 passt nicht mehr und ist wieder offen, Pause in Takt 11 dauert ${z.pausen[11]}`);
    await takt(10);
    z = await setzen("", null);
    pruefen(z.angaben[10] === "" && z.pausen[11] === "3", `„wie davor“: keine Taktangabe in Takt 10, Pause in Takt 11 dauert ${z.pausen[11]}`);

    // ---------- Mehrtaktpause: die Angabe kommt an ihren Anfang ----------
    d = await takt(7);
    z = await setzen("6/8", "-3");
    pruefen(d.titel === "Takt-/Tonart ab Takt 7" && z.angaben[7] === "-3 6/8" && await s.evaluate(() => {
      const a = NotenXML.takt(Partitur._P.doc, 7).querySelector("attributes");
      return Array.from(a.children).map((k) => k.tagName).join(" ") === "key time measure-style" && !!NotenXML.fuerVerovio(Partitur._P.doc);
    }), `Mehrtaktpause ab Takt 7: ${z.angaben[7]}`);
    const vorPause = await s.evaluate(() => { const m = document.querySelectorAll("#partitur-noten g.measure")[6]; return ["keySig", "meterSig", "multiRest"].map((k) => !!m.querySelector("g." + k)); });
    pruefen(vorPause.every(Boolean), `Tonart, Taktart und Pause stehen im Notenbild (${vorPause.join(", ")})`);

    // ---------- Umgeschriebene Anzeige: Hinweis, welches Blatt gemeint ist ----------
    await s.evaluate(() => { document.querySelector("#dialog-takt").close(); Partitur._P.anzeige.nach = "b"; });
    await s.evaluate(() => window.dispatchEvent(new Event("resize")));
    d = await takt(1);
    pruefen(d.original && d.tonart === "ohne ♭/♯ (C-Dur, a-Moll)", `Umgeschrieben für B: Es zählt die Tonart des Blatts (${d.tonart})`);
    await s.click("#dialog-angaben button[value=nein]");

    // ---------- 320 px breit ----------
    const klein = await oeffnen("iPhone SE");
    await klein.evaluate(() => document.querySelectorAll("#partitur-noten g.measure")[1].dispatchEvent(new MouseEvent("click", { bubbles: true })));
    // Was nicht passt: Knöpfe über den Rand hinaus, abgeschnittene Beschriftungen, zu lange Texte in den Auswahlfeldern
    const zuBreit = (sel) => klein.evaluate((q) => {
      const f = document.querySelector(q), r = f.getBoundingClientRect(), aus = [];
      if (f.scrollWidth > f.clientWidth || r.left < 0 || r.right > innerWidth) aus.push("Fenster");
      for (const b of f.querySelectorAll("button")) {
        if (b.getBoundingClientRect().width && (b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > innerWidth)) aus.push(b.textContent.trim());
      }
      const stift = document.createElement("canvas").getContext("2d");
      for (const w of f.querySelectorAll("select")) {
        const stil = getComputedStyle(w);
        stift.font = `${stil.fontSize} ${stil.fontFamily}`;
        const platz = w.clientWidth - parseFloat(stil.paddingLeft) - parseFloat(stil.paddingRight) - 20;        // 20: der Pfeil
        aus.push(...Array.from(w.options).filter((o) => stift.measureText(o.text).width > platz).map((o) => o.text));
      }
      return aus;
    }, sel);
    const editor = await zuBreit("#dialog-takt");
    await klein.evaluate(() => { const f = document.querySelector("#dialog-takt"); f.scrollTop = f.scrollHeight; });
    await klein.screenshot({ path: path.join(__dirname, "ausgabe", "angaben_editor.png") });
    await klein.click("#takt-angaben");
    const neu = await zuBreit("#dialog-angaben");
    pruefen(!editor.length && !neu.length, `Takt-Fenster und neues Fenster passen auf 320 px${[...editor, ...neu].map((x) => `; zu breit: ${x}`).join("")}`);
    const hoehe = await klein.evaluate(() => { const f = document.querySelector("#dialog-angaben"); return [f.scrollHeight, f.clientHeight]; });
    pruefen(hoehe[0] <= hoehe[1], `… und ganz sichtbar, ohne zu blättern (${hoehe[0]} von ${hoehe[1]} px)`);
    await klein.screenshot({ path: path.join(__dirname, "ausgabe", "angaben.png") });
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n").slice(0, 3).join(" "));
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
