// Browsertest: Sprünge (Fine, D.C., D.S., Segno, Coda) – im Takt-Editor setzen, Anzeige im Notenbild,
// Abspielfolge unter den Noten und beim Abspielen. Aufruf: node test_spruenge.js [app-url]
// (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const AUSGABE = path.join(__dirname, "ausgabe");
fs.mkdirSync(AUSGABE, { recursive: true });
const ganze = (s) => `<note><pitch><step>${s}</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note>`;
const KOPF = '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const stueck = (takte) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name></part-name></score-part></part-list><part id="P1">${
  takte.map((t, i) => `<measure number="${i + 1}">${i ? "" : KOPF}${t}</measure>`).join("")}</part></score-partwise>`;
const TOENE = ["C", "D", "E", "F", "G", "A"];
const MIDI = { C: 72, D: 74, E: 76, F: 77, G: 79, A: 81 };
const SCHLUSS = '<barline location="right"><bar-style>light-heavy</bar-style></barline>';

const ergebnis = [];
const pruefen = (ok, meldung) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + meldung);

(async () => {
  const browser = await chromium.launch();
  try {
    const k = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
    const s = await k.newPage();
    s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));
    await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
    await s.goto(BASIS);
    await s.waitForFunction(() => typeof Partitur !== "undefined" && typeof vorgang === "function");
    const laden = async (xml) => {
      await s.evaluate(async (text) => {
        if (document.querySelector("#dialog-takt").open) document.querySelector("#dialog-takt").close();
        document.querySelector("#partitur-noten").innerHTML = "";
        await vorgang("meta", "readwrite", (st) => st.put({ musicxml: text, takte: [], bestaetigt: [], bilder: [],
          meta: { titel: "Sprung-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" },
          anzeige: { nach: "c", oktave: "auto" }, geaendert: false }, "partitur"));
        await Partitur.wiederherstellen();
      }, xml);
      await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
    };
    const takt = async (nr) => {
      await s.evaluate((n) => Array.from(document.querySelectorAll("#partitur-noten g.measure"))[n - 1]
        .dispatchEvent(new MouseEvent("click", { bubbles: true })), nr);
      await s.waitForFunction((n) => document.querySelector("#dialog-takt").open && document.querySelector("#takt-titel").textContent === "Takt " + n, nr);
    };
    const chip = async (nr, name) => {
      await takt(nr);
      await s.click("#takt-texte");
      await s.waitForSelector("#dialog-text[open]");
      await s.click(`#text-spruenge button:text-is("${name}")`);
      await s.waitForTimeout(250);
      await s.click("#dialog-text button[value=nein]");
      await s.waitForTimeout(150);
    };
    const folge = () => s.evaluate(() => Partitur._abspielNoten().map((x) => x.midi).join(" "));
    const ablauf = () => s.$eval("#partitur-ablauf", (p) => (p.classList.contains("versteckt") ? "" : p.textContent));
    const toene = (namen) => namen.split("").map((n) => MIDI[n]).join(" ");

    // ---------- D.C. al Fine mit Trio dahinter ----------
    await laden(stueck(TOENE.slice(0, 5).map((t, i) => ganze(t) + (i === 4 ? SCHLUSS : ""))));
    pruefen((await ablauf()) === "" && (await folge()) === toene("CDEFG"), "ohne Zeichen: keine Abspielfolge angezeigt, gespielt wird der Reihe nach");
    await chip(2, "Fine");
    pruefen((await ablauf()) === "" && (await folge()) === toene("CDEFG"), "„Fine“ allein ändert nichts");
    await chip(3, "D.C. al Fine");
    await s.screenshot({ path: path.join(AUSGABE, "40_sprung_dialog.png") });
    let z = await s.evaluate(() => {
      const m = NotenXML.takte(Partitur._P.doc);
      const art = (takt) => Array.from(takt.children).map((c) => c.tagName + (c.querySelector("sound") ? ":" + c.querySelector("sound").getAttributeNames().join(",") : "")).join(" ");
      return { t2: art(m[1]), t3: art(m[2]), bild: Array.from(document.querySelectorAll("#partitur-noten g.dir")).map((g) => g.textContent.trim()).join("|") };
    });
    pruefen(z.t2 === "note direction:fine" && z.t3 === "note direction:dacapo", `Angaben stehen am Taktende mit Abspiel-Angabe (Takt 2: ${z.t2}; Takt 3: ${z.t3})`);
    pruefen(z.bild.includes("Fine") && z.bild.includes("D.C. al Fine"), "im Notenbild: " + z.bild);
    pruefen((await ablauf()) === "Abspielfolge (Takte): 1–3 · 1–2 · 4–5", "unter den Noten: " + (await ablauf()));
    pruefen((await folge()) === toene("CDECDFG"), "gespielt: Takt 1–3, von vorn bis Fine, dann das Trio (Takt 4–5)");
    // Liste im Dialog erklärt die Bedeutung; Löschen nimmt den Sprung weg, Rückgängig holt ihn zurück
    await takt(3);
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    const eintrag = await s.$eval("#text-liste li > span", (x) => x.textContent);
    pruefen(/D\.C\. al Fine/.test(eintrag) && /zurück an den Anfang/.test(eintrag), "Liste im Dialog: " + eintrag);
    await s.click("#text-liste li button");
    await s.waitForTimeout(250);
    await s.click("#dialog-text button[value=nein]");
    pruefen((await ablauf()) === "" && (await folge()) === toene("CDEFG"), "Sprung gelöscht: wieder der Reihe nach");
    await s.click("#takt-rueckgaengig");
    await s.waitForTimeout(250);
    pruefen((await folge()) === toene("CDECDFG"), "Rückgängig: der Sprung gilt wieder");
    // „Ab hier“ im Trio: Start beim ersten Vorkommen des Takts
    await takt(4);
    await s.click("#takt-abspielen");
    await s.waitForTimeout(600);
    z = await s.evaluate(() => {
      const el = document.querySelector("#partitur-noten .spielt");
      return { laeuft: Partitur._spieler.laeuft, takt: el ? Array.from(document.querySelectorAll("#partitur-noten g.measure")).indexOf(el.closest("g.measure")) + 1 : 0 };
    });
    pruefen(z.laeuft && z.takt === 4, `„Ab hier“ in Takt 4 spielt Takt ${z.takt}`);
    await s.click("#knopf-abspielen");

    // ---------- D.S. al Coda: Segno, Coda-Kopf, Text von Hand ----------
    await laden(stueck(TOENE.map((t, i) => ganze(t) + (i === 5 ? SCHLUSS : ""))));
    await chip(2, "Segno");
    await chip(3, "⊕ zur Coda");
    await chip(5, "⊕ Coda");
    await takt(4);
    await s.click("#takt-texte");
    await s.fill("#dialog-text [name=neu]", "D.S. al Coda");
    await s.click("#dialog-text button[value=ok]");
    await s.waitForTimeout(300);
    z = await s.evaluate(() => ({
      xml: ["segno", "coda", "sound[segno]", "sound[tocoda]", "sound[coda]", "sound[dalsegno]"].map((q) => Partitur._P.doc.querySelectorAll(q).length).join(","),
      zeichen: document.querySelectorAll("#partitur-noten g.repeatMark, #partitur-noten g.dir").length,
      t3: Array.from(NotenXML.takt(Partitur._P.doc, 3).children).map((c) => c.tagName).join(" "),
      t5: Array.from(NotenXML.takt(Partitur._P.doc, 5).children).map((c) => c.tagName).join(" "),
    }));
    pruefen(z.xml === "1,2,1,1,1,1" && z.t3 === "note direction" && z.t5 === "direction note",
            `Segno, zwei Coda-Köpfe und D.S. im Notentext (${z.xml}); „zur Coda“ am Taktende, „Coda“ am Taktanfang`);
    pruefen(z.zeichen >= 4, `Zeichen im Notenbild: ${z.zeichen}`);
    pruefen((await ablauf()) === "Abspielfolge (Takte): 1–4 · 2–3 · 5–6", "unter den Noten: " + (await ablauf()));
    pruefen((await folge()) === toene("CDEFDEGA"), "gespielt: 1–4, vom Segno bis zum Coda-Kopf, dann die Coda");
    await s.screenshot({ path: path.join(AUSGABE, "41_segno_coda.png") });

    // ---------- älteres Stück: Text ohne Abspiel-Angabe wird beim Öffnen ausgezeichnet ----------
    const wort = (t) => `<direction placement="above"><direction-type><words>${t}</words></direction-type></direction>`;
    await laden(stueck([ganze("C"), ganze("D") + wort("Fine"), ganze("E") + wort("D.C. al Fine (o.W.)") + SCHLUSS]));
    pruefen((await folge()) === toene("CDECD") && (await ablauf()).endsWith("1–3 · 1–2"), "Text „D.C. al Fine (o.W.)“ aus einer älteren Datei gilt beim Abspielen: " + (await ablauf()));
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n")[0]);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
