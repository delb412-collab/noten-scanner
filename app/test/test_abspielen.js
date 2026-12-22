// Browsertest: Abspielen – Tempo vom Blatt und Tempowechsel, Metronom und Vorzählen (auch mit Auftakt), Tempo ändern
// während des Spielens, Haltebögen und Vorschläge, lange Stücke werden nach und nach eingeplant, der Bildschirm bleibt an.
// Aufruf: node test_abspielen.js [app-url]   (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const AUSGABE = path.join(__dirname, "ausgabe");
fs.mkdirSync(AUSGABE, { recursive: true });
const NAMEN = { 0.5: "eighth", 1: "quarter", 1.5: "quarter", 2: "half", 3: "half", 4: "whole" };
const note = (schritt, viertel) => `<note><pitch><step>${schritt}</step><octave>5</octave></pitch><duration>${viertel * 2}</duration><type>${NAMEN[viertel]}</type>${
  viertel === 1.5 || viertel === 3 ? "<dot/>" : ""}<voice>1</voice></note>`;
const text = (t) => `<direction placement="above"><direction-type><words font-weight="bold">${t}</words></direction-type></direction>`;
const pausen = (n) => Array.from({ length: n }, (_, i) => (i ? "" : `<attributes><measure-style><multiple-rest>${n}</multiple-rest></measure-style></attributes>`)
  + '<note><rest measure="yes"/><duration>8</duration><voice>1</voice></note>');
/** takte: Inhalt je Takt; ein Auftakt trägt implicit="yes" und die Nummer 0. */
const stueck = (takte, taktart = "4/4", auftakt = false) => {
  const [b, t] = taktart.split("/");
  const kopf = `<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>${b}</beats><beat-type>${t}</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name></part-name></score-part></part-list><part id="P1">${
    takte.map((x, i) => `<measure number="${auftakt ? i : i + 1}"${auftakt && !i ? ' implicit="yes"' : ""}>${i ? "" : kopf}${x}</measure>`).join("")}</part></score-partwise>`;
};
const viertel = (s) => s.split("").map((x) => note(x, 1)).join("");

const ergebnis = [];
const pruefen = (ok, meldung) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + meldung);
const rund = (l) => l.map((x) => Math.round(x * 100) / 100).join(" ");

(async () => {
  const browser = await chromium.launch();
  try {
    const k = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
    const s = await k.newPage();
    s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));
    await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
    await s.addInitScript(() => {                               // Bildschirmsperre: mitzählen, wie oft sie gehalten wird
      window.wach = { jetzt: 0, insgesamt: 0 };
      Object.defineProperty(navigator, "wakeLock", { value: { request: async () => {
        window.wach.jetzt++; window.wach.insgesamt++;
        const hoerer = [];
        return { addEventListener: (_, f) => hoerer.push(f), release: async () => { window.wach.jetzt--; hoerer.forEach((f) => f()); } };
      } } });
    });
    await s.goto(BASIS);
    await s.waitForFunction(() => typeof Partitur !== "undefined" && typeof vorgang === "function");
    const laden = async (xml) => {
      await s.evaluate(async (t) => {
        document.querySelector("#partitur-noten").innerHTML = "";
        await vorgang("meta", "readwrite", (st) => st.put({ musicxml: t, takte: [], bestaetigt: [], bilder: [],
          meta: { titel: "Tempo-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" },
          anzeige: { nach: "c", oktave: "auto" }, geaendert: false }, "partitur"));
        await Partitur.wiederherstellen();
      }, xml);
      await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
    };
    const daten = () => s.evaluate(() => {
      const d = Partitur._abspielDaten();
      return { zeiten: d.noten.map((x) => x.zeit), dauern: d.noten.map((x) => x.dauer), takte: d.takteZeit.map((x) => x.t),
               schlaege: d.schlaege.map((x) => x.zeit), eins: d.schlaege.filter((x) => x.betont).map((x) => x.zeit) };
    });
    const menue = async () => {
      await s.click("#knopf-partitur-menue");
      const z = await s.evaluate(() => ({ tempo: document.querySelector("#wert-tempo").textContent, regler: document.querySelector("#dialog-menue [name=tempo]").value,
        blatt: document.querySelector("#tempo-blatt").classList.contains("versteckt") ? "" : document.querySelector("#tempo-blatt").textContent }));
      return z;
    };
    const zu = () => s.click("#dialog-menue button[value=zu]");

    // ---------- Tempo vom Blatt ----------
    await laden(stueck([viertel("CDEF"), viertel("GABC")]));
    let d = await daten();
    let m = await menue();
    pruefen(m.tempo === "♩ = 100" && !m.blatt && rund(d.zeiten.slice(0, 5)) === "0 0.6 1.2 1.8 2.4", `ohne Angabe ${m.tempo}: ${rund(d.zeiten.slice(0, 5))} s`);
    await zu();
    await laden(stueck([text("Allegro (120)") + viertel("CDEF"), viertel("GABC")]));
    d = await daten();
    m = await menue();
    pruefen(m.tempo === "♩ = 120" && m.regler === "120" && rund(d.zeiten.slice(0, 5)) === "0 0.5 1 1.5 2", `„Allegro (120)“: ${m.tempo}, ${rund(d.zeiten.slice(0, 5))} s`);
    await s.fill("#dialog-menue [name=tempo]", "60");
    await s.dispatchEvent("#dialog-menue [name=tempo]", "change");
    d = await daten();
    m = await s.evaluate(() => [document.querySelector("#wert-tempo").textContent, document.querySelector("#tempo-blatt").innerText]);
    pruefen(m[0] === "♩ = 60" && m[1] === "Tempo vom Blatt: ♩ = 120" && rund(d.zeiten.slice(0, 5)) === "0 1 2 3 4", `Regler auf 60: ${rund(d.zeiten.slice(0, 5))} s, Knopf „${m[1]}“`);
    await s.waitForTimeout(300);
    await s.screenshot({ path: path.join(AUSGABE, "60_menue_tempo.png") });
    await s.click("#tempo-blatt");
    pruefen((await s.textContent("#wert-tempo")) === "♩ = 120" && (await s.$eval("#tempo-blatt", (e) => e.classList.contains("versteckt"))), "zurück zum Tempo vom Blatt");
    await zu();
    await laden(stueck([text("Marsch") + ["C", "D", "E", "F", "G", "A"].map((x) => note(x, 0.5)).join(""), note("C", 1.5) + note("D", 1.5)], "6/8"));
    d = await daten();
    m = await menue();
    await zu();
    pruefen(m.tempo === "♩. = 112" && Math.abs(d.zeiten[6] - 120 / 112) < 0.01 && rund(d.schlaege) === rund([0, 1, 2, 3].map((x) => x * 60 / 112)) && d.eins.length === 2,
      `6/8 zählt in punktierten Vierteln: ${m.tempo}, zwei Schläge je Takt`);
    await laden(stueck([note("C", 2) + note("D", 2), note("E", 4)], "2/2"));
    d = await daten();
    m = await menue();
    await zu();
    pruefen(m.tempo === "Halbe = 100" && rund(d.schlaege) === "0 0.6 1.2 1.8", `2/2 zählt in Halben: ${m.tempo}, Schläge ${rund(d.schlaege)}`);
    // Tempowechsel; eine Angabe am Taktende gilt ab dem nächsten Takt; „Tempo I“ führt zurück
    await laden(stueck([text("Allegro = 120") + viertel("CDEF"), text("Langsam (60)") + viertel("GABC"), viertel("CDE") + text("Tempo I") + note("F", 1), viertel("GABC")]));
    d = await daten();
    pruefen(rund(d.takte) === "0 2 6 10" && rund(d.dauern.filter((_, i) => i % 4 === 0)) === "0.5 1 1 0.5", `Tempowechsel: Taktanfänge bei ${rund(d.takte)} s`);

    // ---------- Metronomangabe eintippen und löschen ----------
    await laden(stueck([viertel("CDEF"), viertel("GABC")]));
    const texte = async (nr) => {
      await s.evaluate((n) => document.querySelectorAll("#partitur-noten g.measure")[n - 1].dispatchEvent(new MouseEvent("click", { bubbles: true })), nr);
      await s.waitForSelector("#dialog-takt[open]");
      await s.click("#takt-texte");
      await s.waitForSelector("#dialog-text[open]");
    };
    await texte(1);
    await s.fill("#dialog-text [name=neu]", "Allegro = 80");
    await s.click("#dialog-text button[value=ok]");
    await s.waitForTimeout(200);
    let bild = await s.$$eval("#partitur-noten g.tempo", (l) => l.map((g) => g.textContent.replace(/\s+/g, " ").trim()).join("|"));
    d = await daten();
    pruefen(/Allegro.*= 80/.test(bild) && rund(d.zeiten.slice(0, 3)) === "0 0.75 1.5", `eingetippt: Notenbild „${bild}“, ${rund(d.zeiten.slice(0, 3))} s`);
    await s.click("#takt-texte");
    const liste = await s.$eval("#text-liste", (e) => e.innerText.replace(/\s+/g, " ").trim());
    await s.click("#text-liste button:text-is(\"Löschen\")");
    await s.click("#dialog-text button[value=nein]");
    bild = await s.$$eval("#partitur-noten g.tempo", (l) => l.length);
    pruefen(liste.startsWith("Allegro ♩ = 80") && bild === 0 && rund((await daten()).zeiten.slice(0, 2)) === "0 0.6", `in der Textliste: „${liste}“; gelöscht: wieder ♩ = 100`);
    const xml = await s.evaluate(() => {
      const doc = NotenXML.laden(NotenXML.alsText(Partitur._P.doc));
      return ["Tempo 96", "Halbe = 60", "♩. = 50", "Andante 70", "Tempo 9", "Allegro (32 Takte)", "Trio"].map((t) => {
        const el = NotenXML.textEinfuegen(doc, 1, t, null);
        const mt = el.querySelector("metronome");
        return mt ? Array.from(mt.children).map((c) => c.textContent || c.tagName).join(",") : "Text";
      }).join(" | ");
    });
    pruefen(xml === "quarter,96 | half,60 | quarter,beat-unit-dot,50 | quarter,70 | Text | Text | Text", "Schreibweisen: " + xml);
    await s.evaluate(() => document.querySelector("#dialog-takt").close());

    // ---------- Metronom und Vorzählen ----------
    await laden(stueck([note("G", 1), viertel("CDEF"), ...pausen(3), note("C", 4)], "4/4", true));
    d = await daten();
    pruefen(rund(d.takte) === "0 0.6 3 10.2" && rund(d.eins) === "0.6 3 5.4 7.8 10.2" && d.schlaege.length === 1 + 4 + 12 + 4,
      `Auftakt und Mehrtaktpause: Taktanfänge ${rund(d.takte)}, die Eins bei ${rund(d.eins)}`);
    const zaehlen = (nr) => s.evaluate((n) => {                  // Aufruf abfangen, statt wirklich zu spielen
      const sp = Partitur._spieler;
      let o = null;
      sp.spielen = async (_, optionen) => { o = optionen; };
      if (n === null) document.querySelector("#knopf-abspielen").click();
      else {
        document.querySelectorAll("#partitur-noten g.measure")[n].dispatchEvent(new MouseEvent("click", { bubbles: true }));
        document.querySelector("#takt-abspielen").click();
      }
      delete sp.spielen;
      return { ab: o.ab, zeiten: o.vorzaehlen.map((x) => x.zeit), eins: o.vorzaehlen.filter((x) => x.betont).length };
    }, nr);
    let v = await zaehlen(null);
    pruefen(v.zeiten.length === 0, "ohne Häkchen kein Vorzählen");
    await menue();
    await s.check("#dialog-menue [name=vorzaehlen]");
    await zu();
    v = await zaehlen(null);
    pruefen(v.zeiten.length === 7 && v.eins === 2 && Math.abs(v.zeiten[0] + 4.2) < 0.01 && Math.abs(v.zeiten[6] + 0.6) < 0.01, `vor dem Auftakt: 1 2 3 4 1 2 3 (${rund(v.zeiten)})`);
    v = await zaehlen(1);
    pruefen(Math.abs(v.ab - 0.6) < 0.01 && v.zeiten.length === 4 && Math.abs(v.zeiten[0] - (0.6 - 2.4)) < 0.01, `ab Takt 1: vier Schläge vor dem Einsatz (${rund(v.zeiten)})`);

    // ---------- wirklich spielen: langes Stück, Leiste, Tempo ändern, Notenbild neu, Stopp ----------
    await laden(stueck(Array.from({ length: 120 }, () => viertel("CDEF"))));
    await s.evaluate(() => { localStorage.setItem("vorzaehlen", "0"); });
    await s.click("#knopf-abspielen");
    await s.waitForSelector("#partitur-noten .note.spielt");
    let z = await s.evaluate(() => ({ knoten: Partitur._spieler.knoten.size, wach: window.wach.jetzt, leiste: !document.querySelector("#spiel-leiste").classList.contains("versteckt"),
      tempo: document.querySelector("#spiel-tempo").textContent, knopf: document.querySelector("#knopf-abspielen").textContent }));
    pruefen(z.knoten > 2 && z.knoten < 25, `480 Noten, aber nur ${z.knoten} Töne im Voraus eingeplant`);
    pruefen(z.wach === 1 && z.leiste && z.tempo === "♩ = 100" && z.knopf === "⏹ Stopp", `Bildschirm bleibt an, Leiste „${z.tempo}“`);
    await s.waitForTimeout(300);
    await s.screenshot({ path: path.join(AUSGABE, "61_abspielen_leiste.png") });
    const stelle = () => s.evaluate(() => Partitur._spieler.stelle() * Partitur._P.tempoTest / 60);
    await s.evaluate(() => { Partitur._P.tempoTest = 100; });
    const vorher = await stelle();
    for (let i = 0; i < 25; i++) await s.click("#tempo-mehr");
    await s.evaluate(() => { Partitur._P.tempoTest = 200; });
    const nachher = await stelle();
    pruefen((await s.textContent("#spiel-tempo")) === "♩ = 200" && nachher >= vorher - 0.7 && nachher < vorher + 6, `schneller beim Spielen: weiter an derselben Stelle (Schlag ${vorher.toFixed(1)} → ${nachher.toFixed(1)})`);
    await s.click("#spiel-metronom");
    pruefen(await s.evaluate(() => Partitur._spieler.metronom && Partitur._spieler.schlaeger.gain.value === 1 && document.querySelector("#dialog-menue [name=metronom]").checked
      && localStorage.getItem("metronom") === "1"), "Metronom beim Spielen eingeschaltet und gemerkt");
    await s.evaluate(() => { document.querySelector("#menue-groesser").click(); });      // zeichnet die Noten neu, wie beim Drehen des Handys
    await s.waitForTimeout(700);
    z = await s.evaluate(() => ({ markiert: document.querySelectorAll("#partitur-noten .note.spielt").length, laeuft: Partitur._spieler.laeuft, zoom: localStorage.getItem("notengroesse") }));
    pruefen(z.laeuft && z.markiert === 1 && z.zoom === "48", `Notenbild neu gezeichnet: ${z.markiert} Note bleibt markiert, Notengröße gemerkt`);
    await s.click("#knopf-abspielen");
    await s.waitForTimeout(100);
    z = await s.evaluate(() => ({ knoten: Partitur._spieler.knoten.size, wach: window.wach.jetzt, leiste: !document.querySelector("#spiel-leiste").classList.contains("versteckt"),
      markiert: document.querySelectorAll("#partitur-noten .spielt").length, knopf: document.querySelector("#knopf-abspielen").textContent }));
    pruefen(z.knoten === 0 && z.wach === 0 && !z.leiste && !z.markiert && z.knopf === "▶ Abspielen", "Stopp räumt alles auf, Bildschirm darf wieder ausgehen");

    // ---------- Haltebögen (ein langer Ton) und Vorschläge (kurz vor dem Schlag) ----------
    const bogen = (n, ...arten) => n.replace("<type>", arten.map((a) => `<tie type="${a}"/>`).join("") + "<type>")
      .replace("</note>", `<notations>${arten.map((a) => `<tied type="${a}"/>`).join("")}</notations></note>`);
    const vorschlag = (schritt) => `<note><grace/><pitch><step>${schritt}</step><octave>5</octave></pitch><voice>1</voice><type>16th</type></note>`;
    await laden(stueck([viertel("CD") + bogen(note("E", 2), "start"), bogen(note("E", 4), "stop", "start"), bogen(note("E", 1), "stop") + viertel("FGA"),
      vorschlag("D") + vorschlag("E") + note("F", 2) + vorschlag("G") + note("A", 2)]));
    const gehoert = (nr) => s.evaluate(async (n) => {             // alle Töne auf einmal einplanen lassen und mitschreiben
      const sp = Partitur._spieler, toene = [];
      sp.ton = (f, start, dauer, l) => {
        toene.push(["C", "", "D", "", "E", "F", "", "G", "", "A", "", "B"][(Math.round(69 + 12 * Math.log2(f / 440)) + 120) % 12]
          + " " + (start - sp.nullpunkt).toFixed(2) + "+" + dauer.toFixed(2));
        Spieler.prototype.ton.call(sp, f, start, dauer, l);
      };
      Spieler.VORAUS = 60;
      if (n === null) document.querySelector("#knopf-abspielen").click();
      else {
        document.querySelectorAll("#partitur-noten g.measure")[n].dispatchEvent(new MouseEvent("click", { bubbles: true }));
        document.querySelector("#takt-abspielen").click();
      }
      await new Promise((r) => setTimeout(r, 300));
      document.querySelector("#knopf-abspielen").click();
      delete sp.ton;
      Spieler.VORAUS = 2.5;
      return toene.join(" | ");
    }, nr);
    let ton = await gehoert(null);
    pruefen(ton === "C 0.00+0.60 | D 0.60+0.60 | E 1.20+4.20 | F 5.40+0.60 | G 6.00+0.60 | A 6.60+0.44 | D 7.04+0.08 | E 7.12+0.08 | F 7.20+1.12 | G 8.32+0.08 | A 8.40+1.20",
      "Haltebogen über drei Takte ist ein Ton, Vorschläge kommen vor dem Schlag: " + ton);
    d = await daten();
    pruefen(d.zeiten.length === 13 && rund(d.takte) === "0 2.4 4.8 7.2", `im Notenbild leuchten trotzdem alle ${d.zeiten.length} Noten`);
    ton = await gehoert(1);
    pruefen(ton.startsWith("E 2.40+3.00 | F 5.40"), "Einstieg mitten im Bogen: " + ton.slice(0, 27));
    ton = await gehoert(3);
    pruefen(ton.startsWith("D 7.04+0.08 | E 7.12+0.08 | F 7.20"), "Einstieg bei einem Takt mit Vorschlägen: " + ton.slice(0, 41));

    // ---------- bis zum Schluss, dann von selbst zurück; Neuladen behält das Tempo ----------
    await laden(stueck([viertel("CDEF")]));
    await s.evaluate(() => { const r = document.querySelector("#dialog-menue [name=tempo]"); r.value = 240; r.dispatchEvent(new Event("change")); });
    await s.click("#knopf-abspielen");
    await s.waitForFunction(() => !Partitur._spieler.laeuft && document.querySelector("#knopf-abspielen").textContent === "▶ Abspielen", null, { timeout: 8000 });
    pruefen(await s.$eval("#spiel-leiste", (e) => e.classList.contains("versteckt")), "am Ende von selbst zurückgesetzt");
    await s.waitForTimeout(100);
    await s.reload();
    await s.waitForFunction(() => typeof Partitur !== "undefined" && !document.querySelector("#letzte-partitur").classList.contains("versteckt"));
    await s.click("#knopf-letzte");
    await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
    m = await menue();
    pruefen(m.tempo === "♩ = 240", `nach dem Neustart der App noch ${m.tempo}`);
    await zu();
    await k.close();
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n")[0]);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
