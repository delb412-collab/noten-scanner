// Browsertest: Lautstärken (p, mf, p–f) und Gabeln (Crescendo, Decrescendo) – Anzeige im Notenbild, im Takt-Editor
// setzen, ersetzen, löschen und verlängern; beim Abspielen wird es lauter bzw. leiser. Aufruf: node test_gabeln.js [app-url]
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
          meta: { titel: "Gabel-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" },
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
    const texte = async (nr) => {
      await takt(nr);
      await s.click("#takt-texte");
      await s.waitForSelector("#dialog-text[open]");
    };
    const schliessen = async () => {
      await s.click("#dialog-text button[value=nein]");
      await s.waitForTimeout(200);
    };
    const imBild = async (sel) => { await s.waitForSelector("#partitur-noten:not([aria-busy])"); return s.$$eval(`#partitur-noten ${sel}`, (l) => l.length); };
    const gabeln = () => imBild("g.hairpin");
    const laut = () => s.evaluate(() => Partitur._abspielNoten().map((x) => Math.round((x.lautstaerke || 0.22) * 100)));
    const viertel = (t) => `<note><pitch><step>${t}</step><octave>5</octave></pitch><duration>1</duration><type>quarter</type><voice>1</voice></note>`;
    const vier = (t) => viertel(t).repeat(4);
    const keil = (art) => `<direction placement="below"><direction-type><wedge type="${art}" number="1"/></direction-type></direction>`;
    const dyn = (z) => `<direction placement="below"><direction-type><dynamics><${z}/></dynamics></direction-type></direction>`;

    // ---------- gelesene Gabel: p, Crescendo über Takt 2 bis zum f in Takt 3 ----------
    await laden(stueck([dyn("p") + vier("C"), keil("crescendo") + vier("D") + keil("stop"), dyn("f") + vier("E"), vier("F") + SCHLUSS]));
    pruefen((await gabeln()) === 1, "Gabel aus der Datei im Notenbild");
    let l = await laut();
    pruefen(l.slice(0, 4).every((x) => x === l[0]) && l[0] < 22 && l[4] === l[0] && l[4] < l[5] && l[5] < l[6] && l[6] < l[7] && l[7] < l[8]
            && l.slice(8, 16).every((x) => x === l[8]) && l[8] > 22,
            "Abspielen: p leise, in der Gabel lauter werdend bis zum f, danach gleich laut " + JSON.stringify(l));
    await texte(2);
    let eintrag = await s.$eval("#text-liste li > span", (x) => x.textContent);
    pruefen(/< Crescendo/.test(eintrag) && /in diesem Takt/.test(eintrag), "Liste im Dialog: " + eintrag);
    await s.click("#text-liste li button:text-is('+1 Takt')");
    await s.waitForTimeout(250);
    eintrag = await s.$eval("#text-liste li > span", (x) => x.textContent);
    pruefen(/bis Takt 3/.test(eintrag), "„+1 Takt“ verlängert die Gabel: " + eintrag);
    await s.click("#text-liste li button:text-is('Löschen')");
    await s.waitForTimeout(250);
    await schliessen();
    l = await laut();
    pruefen((await gabeln()) === 0 && l.slice(0, 8).every((x) => x === l[0]) && l[8] > l[7], "Gabel gelöscht: bis zum f gleich leise " + JSON.stringify(l));

    // ---------- von Hand: Decrescendo ab der dritten Note von Takt 1 ----------
    await laden(stueck([vier("C"), vier("D") + SCHLUSS]));
    await takt(1);
    await s.click("#takt-noten .notenchip >> nth=2");
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    await s.click('#text-gabeln button[data-gabel="diminuendo"]');
    await s.waitForTimeout(250);
    eintrag = await s.$eval("#text-liste li > span", (x) => x.textContent);
    await s.screenshot({ path: path.join(AUSGABE, "45_gabel_dialog.png") });
    await schliessen();
    const t1 = await s.evaluate(() => Array.from(NotenXML.takt(Partitur._P.doc, 1).children).map((c) => c.tagName === "direction" ? c.querySelector("wedge").getAttribute("type") : c.tagName).join(" "));
    pruefen(/> Decrescendo/.test(eintrag) && t1 === "attributes note note diminuendo note note stop", `Gabel ab der gewählten Note bis zum Taktende (${t1})`);
    l = await laut();
    pruefen((await gabeln()) === 1 && l[0] === 22 && l[1] === 22 && l[2] === 22 && l[3] < 22 && l[4] < l[3] && l.slice(4).every((x) => x === l[4]),
            "Abspielen: ab der dritten Note leiser werdend, danach leise " + JSON.stringify(l));
    await s.screenshot({ path: path.join(AUSGABE, "46_gabel_noten.png") });

    // ---------- Lautstärken von Hand: antippen, ersetzen, noch einmal antippen, eintippen ----------
    const WDH = '<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>';
    await laden(stueck([dyn("f") + vier("C"), vier("D") + WDH, vier("E") + SCHLUSS]));
    const liste = () => s.$$eval("#text-liste li > span", (l) => l.map((x) => x.textContent));
    const gedrueckt = () => s.$$eval("#text-dynamik button[aria-pressed=true]", (l) => l.map((x) => x.textContent).join(","));
    const zeichen = () => imBild("g.dynam");
    const tippen = async (z) => {
      await s.click(`#text-dynamik button[data-dynamik="${z}"]`);
      await s.waitForTimeout(250);
      return s.$eval("#meldung", (m) => m.textContent);
    };
    await takt(1);
    pruefen((await s.$eval("#takt-noten .notenchip", (c) => c.textContent)).includes("f") && /Text \(1\)/.test(await s.$eval("#takt-texte", (c) => c.textContent)),
            "gelesene Lautstärke steht in der Notenleiste und zählt am Knopf mit");
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    const zuerst = await gedrueckt();
    const m1 = await tippen("p–f");
    pruefen(zuerst === "f" && /„p–f“ gesetzt \(statt „f“\)/.test(m1) && (await gedrueckt()) === "p–f" && (await zeichen()) === 1 && /erst p, bei der Wiederholung f/.test((await liste()).join()),
            `„p–f“ ersetzt das f: ${m1} / ${await liste()}`);
    await s.screenshot({ path: path.join(AUSGABE, "47_lautstaerke_dialog.png") });
    await s.fill("#dialog-text [name=neu]", "mf");
    await schliessen();
    l = await laut();                                     // gespielt wird 1 2 1 2 3
    pruefen(l.length === 20 && l.slice(0, 8).every((x) => x === 14) && l.slice(8, 20).every((x) => x === 26),
            "Abspielen: beim ersten Mal p, bei der Wiederholung und danach f " + JSON.stringify(l));
    await takt(3);
    await s.click("#takt-noten .notenchip >> nth=2");
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    await s.fill("#dialog-text [name=neu]", "pp");
    await s.click("#dialog-text button[value=ok]");
    await s.waitForTimeout(300);
    l = await laut();
    pruefen(l.slice(16).join() === "26,26,11,11" && (await zeichen()) === 2, "eingetipptes „pp“ gilt ab der dritten Note von Takt 3 " + JSON.stringify(l.slice(16)));
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    pruefen(/ab der 3. Note/.test((await liste()).join()) && (await gedrueckt()) === "pp", "Dialog zeigt sie an der gewählten Note: " + (await liste()));
    const m3 = await tippen("pp");
    pruefen(/„pp“ gelöscht/.test(m3) && (await zeichen()) === 1 && (await gedrueckt()) === "", "noch einmal antippen löscht: " + m3);
    await schliessen();
    await s.click("#takt-rueckgaengig");
    await s.waitForTimeout(250);
    pruefen((await zeichen()) === 2, "„Rückgängig“ holt sie zurück");
    await s.click("#takt-texte");                          // ein Wort daneben: „sempre p“
    await s.waitForSelector("#dialog-text[open]");
    await s.fill("#dialog-text [name=neu]", "sempre p");
    await s.click("#dialog-text button[value=ok]");
    await s.waitForTimeout(300);
    l = await laut();
    const m4 = await s.evaluate(() => document.querySelector("#partitur-noten").textContent);
    await s.click("#takt-texte");
    await s.waitForSelector("#dialog-text[open]");
    const gedrueckt4 = await gedrueckt();
    const m5 = await tippen("mf");
    pruefen(l.slice(16).join() === "26,26,14,14" && /sempre/.test(m4) && gedrueckt4 === "p" && /„mf“ gesetzt \(statt „sempre p“\)/.test(m5) && /sempre mf/.test((await liste()).join()),
            `„sempre p“ wird gespielt, gedruckt und behält sein Wort: ${JSON.stringify(l.slice(16))} / ${gedrueckt4} / ${m5} / ${await liste()}`);
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n")[0]);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
