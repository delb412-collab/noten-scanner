// Browsertest: Takt-Fenster – Note im Bild antippen, Gelesenes bleibt beim Blättern stehen, Original ohne leeren Rand,
// Knöpfe in ordentlichen Reihen, leerer Takt, der offene Takt ist über dem Fenster zu sehen, Rückgängig springt an die Stelle.
// Aufruf: node test_fenster.js [app-url]   (App vorher bauen, server.py starten)
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const DAUER = { "16th": 1, eighth: 2, quarter: 4, half: 8, whole: 16 };
const note = (ton, typ = "quarter", vor = "") => `<note>${vor}<pitch><step>${ton[0]}</step><octave>${ton[1]}</octave></pitch>${vor === "<grace/>" ? "" : `<duration>${DAUER[typ]}</duration>`}<voice>1</voice><type>${typ}</type></note>`;
const akkord = (ton, typ) => note(ton, typ, "<chord/>");
const pause = (typ) => `<note><rest/><duration>${DAUER[typ]}</duration><voice>1</voice><type>${typ}</type></note>`;
const TAKTE = [
  note("C5") + akkord("E5") + note("G5") + akkord("D5") + pause("quarter") + note("B4", "eighth", "<grace/>") + note("A4"),
  Array.from({ length: 16 }, (_, i) => note("CDEFGABC"[i % 8] + (i % 8 === 7 ? 6 : 5), "16th")).join(""),
  note("F5", "whole"),
  '<attributes><measure-style><multiple-rest>4</multiple-rest></measure-style></attributes>' + '<note><rest measure="yes"/><duration>16</duration><voice>1</voice></note>',
  ...Array(3).fill('<note><rest measure="yes"/><duration>16</duration><voice>1</voice></note>'),
  note("C5", "whole") + '<barline location="right"><bar-style>light-heavy</bar-style></barline>',
];
const stueck = (takte) => `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1">` +
  takte.map((t, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>"}${t}</measure>`).join("") + "</part></score-partwise>";
const XML = stueck(TAKTE);
const LANG = stueck(Array.from({ length: 60 }, (_, i) => ["C5", "D5", "E5", "F5"].map((t) => note(t)).join("") + (i === 39 ? note("G5") : "")));   // Takt 40 ist zu lang

const ergebnis = [];
const pruefen = (ok, text) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + text);

(async () => {
  const browser = await chromium.launch();
  try {
    const oeffnen = async (breite, hoehe, stueck = XML) => {
      const s = await (await browser.newContext({ viewport: { width: breite, height: hoehe }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: "block" })).newPage();
      s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));
      await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
      await s.goto(BASIS);
      await s.waitForFunction(() => typeof Partitur !== "undefined" && typeof vorgang === "function");
      await s.evaluate(async (xml) => {
        // Seite 1: ein Notensystem mit viel Weiß darüber und darunter; Seite 2: ganz weiß; Seite 3: überall etwas
        const seite = async (malen) => { const c = document.createElement("canvas"); c.width = 1000; c.height = 440; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 1000, 440); g.fillStyle = "#000"; malen(g);
          return new Promise((f) => c.toBlob(f, "image/png")); };
        const bilder = [await seite((g) => { for (let i = 0; i < 5; i++) g.fillRect(0, 160 + 30 * i, 1000, 4); g.fillRect(300, 130, 6, 90); }), await seite(() => {}), await seite((g) => { g.fillRect(100, 0, 8, 440); })];
        const takte = [0, 1, 2].map((k) => ({ nr: k + 1, seite: k, box: [0, 0, 1000, 440], status: "ok", gruende: [] }));
        await vorgang("meta", "readwrite", (st) => st.put({ musicxml: xml, takte, bestaetigt: [], bilder,
          meta: { titel: "Fenster-Test", stimme: "", instrument: "c", komponist: "" }, quelle: { art: "scan" }, anzeige: { nach: "c", oktave: "auto" }, geaendert: false }, "partitur"));
        await Partitur.wiederherstellen();
      }, stueck);
      await s.waitForSelector("#partitur-noten svg", { timeout: 30000 });
      return s;
    };
    const waehlen = async (s, stelle) => {
      await s.evaluate((n) => document.querySelectorAll("#partitur-noten g.measure")[n].dispatchEvent(new MouseEvent("click", { bubbles: true })), stelle);
      await s.waitForSelector("#dialog-takt[open]");
      await s.waitForTimeout(150);
    };
    const s = await oeffnen(390, 797);
    const gewaehlt = () => s.evaluate(() => {
      const c = document.querySelector("#takt-noten .notenchip.gewaehlt"), l = document.querySelector("#takt-noten").getBoundingClientRect(), r = c.getBoundingClientRect();
      const rot = document.querySelector("#takt-vorschau .gewaehlt");
      return { nr: Array.from(c.parentNode.children).indexOf(c), name: c.querySelector(".name").textContent, sichtbar: r.left >= l.left - 1 && r.right <= l.right + 1, rot: rot ? rot.getAttribute("class").split(" ")[0] : "" };
    });
    /* tippt auf den i-ten Notenkopf (oder die Pause) im Bild, etwas daneben */
    const tippen = async (i, dx = 0, dy = 0) => {
      const [x, y] = await s.evaluate((k) => { const g = document.querySelectorAll("#takt-vorschau g.note, #takt-vorschau g.rest")[k], r = (g.querySelector("g.notehead") || g).getBoundingClientRect(); return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; }, i);
      await s.touchscreen.tap(x + dx, y + dy);
      await s.waitForTimeout(60);
      return gewaehlt();
    };

    // ---------- Note im Bild antippen ----------
    await waehlen(s, 0);
    const reihe = [];
    for (const i of [6, 1, 2, 3, 4, 5, 0]) reihe.push(await tippen(i, 2, 3));
    pruefen(JSON.stringify(reihe.map((r) => r.nr)) === "[6,1,2,3,4,5,0]" && reihe.map((r) => r.name).join(" ") === "a' e'' g'' d'' Pause h' (Vorschlag) c''" && reihe[4].rot === "rest",
            `Antippen wählt Note, Akkordton (auch bei umgekehrter Reihenfolge), Pause und Vorschlag: ${reihe.map((r) => `${r.nr}:${r.name}`).join(", ")}`);
    // Der rote Kopf liegt auf der Höhe seines Namens: höherer Ton weiter oben
    const hoehen = await s.evaluate(() => Array.from(document.querySelectorAll("#takt-vorschau g.notehead")).slice(0, 4).map((k) => k.getBoundingClientRect().top));
    pruefen(hoehen[0] > hoehen[1] && hoehen[2] < hoehen[3], "Reihenfolge im Bild wie in der Notenleiste, auch in Akkorden (c'' e'' und g'' d'')");
    await waehlen(s, 1);
    const letzte = await tippen(15);
    const mitte = await tippen(7, 0, 25);
    pruefen(letzte.nr === 15 && letzte.sichtbar && mitte.nr === 7 && mitte.sichtbar, `Viele Noten: Die gewählte ist in der Leiste zu sehen (${letzte.nr}: ${letzte.name}, ${mitte.nr}: ${mitte.name})`);

    // ---------- Beim Blättern bleibt das Gelesene stehen ----------
    const oben = async (seite) => seite.evaluate(() => {
      const d = document.querySelector("#dialog-takt"), r = d.getBoundingClientRect();
      d.scrollTop = d.scrollHeight;
      return ["#takt-titel", "#takt-vorschau", "#takt-noten"].map((q) => { const e = document.querySelector(q), k = e.getBoundingClientRect(), t = document.elementFromPoint(k.left + 20, (k.top + k.bottom) / 2);
        return k.top >= r.top - 1 && k.bottom <= r.bottom && (e.contains(t) || t === e.parentNode); });
    });
    const steht = await oben(s);
    const ueberKopf = await s.evaluate(() => { const r = document.querySelector("#dialog-takt").getBoundingClientRect(), e = document.elementFromPoint(r.left + 60, r.top + 2); return !!e.closest(".blatt-kopf"); });
    pruefen(steht.every(Boolean) && ueberKopf, `Ganz nach unten geblättert: Titel, Bild und Notenleiste sind zu sehen ${JSON.stringify(steht)}, über der Kopfzeile schaut nichts heraus (${ueberKopf})`);
    const eckfarbe = await s.evaluate(async (d) => {
      const i = new Image(); i.src = "data:image/png;base64," + d; await i.decode();
      const c = document.createElement("canvas"); c.width = i.width; c.height = i.height; const g = c.getContext("2d"); g.drawImage(i, 0, 0);
      const r = document.querySelector("#dialog-takt").getBoundingClientRect(); return Math.min(...g.getImageData(2 * r.left + 1, 2 * r.top + 2, 1, 1).data.slice(0, 3));
    }, (await s.screenshot()).toString("base64"));
    pruefen(eckfarbe > 150, `Runde Ecken des Fensters sind nicht schwarz (${eckfarbe})`);
    await s.evaluate(() => document.querySelector("#takt-hoch").click());
    const geaendert = await gewaehlt();
    pruefen(geaendert.nr === 7 && geaendert.name === "d'''" && geaendert.rot === "note", `Änderung sofort im stehenden Bild: ${mitte.name} → ${geaendert.name}`);
    await s.click("#takt-rueckgaengig");

    // ---------- Original ohne leeren Rand ----------
    const original = async (stelle) => { await waehlen(s, stelle); await s.waitForTimeout(200); return s.evaluate(() => { const c = document.querySelector("#takt-original"); return c.classList.contains("versteckt") ? 0 : c.height / c.width; }); };
    const [voll, weiss, ueberall, ohne] = [await original(0), await original(1), await original(2), await original(3)];
    pruefen(voll > 0.17 && voll < 0.24 && Math.abs(weiss - 0.44) < 0.01 && Math.abs(ueberall - 0.44) < 0.01 && ohne === 0,
            `Original: weiße Zeilen weg (Höhe ${Math.round(voll * 100)} statt 44 % der Breite); leere oder volle Ausschnitte bleiben ganz (${Math.round(weiss * 100)}, ${Math.round(ueberall * 100)} %)`);

    // ---------- Leerer Takt ----------
    await waehlen(s, 2);
    await s.click("#takt-loeschen");
    const leer = await s.evaluate(() => [document.querySelector("#takt-gruende").textContent, document.querySelector("#takt-pause small").textContent]);
    await s.click("#takt-neu");
    const eine = await gewaehlt();
    await s.click("#takt-neu");
    const zwei = await gewaehlt();
    pruefen(leer[0].startsWith("✓ Ganztaktpause") && leer[1] === "Note" && eine.nr === 0 && eine.name === "c'''" && zwei.nr === 1 && zwei.name === "c'''",
            `Einzige Note gelöscht: ${leer.join(", ")}; „+ Note“ füllt ihn wieder: ${eine.name}, ${zwei.name}`);
    // Hinter einem Akkord eingefügt: Gewählt ist die neue Note, nicht ein Akkordton
    await waehlen(s, 0);
    await s.click("#takt-noten .notenchip:nth-child(1)");
    await s.click("#takt-neu");
    pruefen((await gewaehlt()).nr === 2 && (await s.$$eval("#takt-noten .notenchip", (l) => l.length)) === 8, "Hinter einem Akkord eingefügt: Die neue Note ist gewählt");

    // Akkordton gewählt: Notenwert, Zeichen und Pause gelten für den ganzen Akkord
    const chips = () => s.$$eval("#takt-noten .notenchip", (l) => l.map((c) => c.textContent.trim().replace(/\s+/g, " ")));
    await s.click("#takt-rueckgaengig");
    await s.click("#takt-noten .notenchip:nth-child(2)");
    await s.click("#takt-werkzeug [data-wert=eighth]");
    await s.click("#takt-werkzeug [data-artikulation=accent]");
    const beide = [(await chips()).slice(0, 2), await s.$eval("#takt-werkzeug [data-artikulation=accent]", (k) => k.classList.contains("an"))];
    await s.click("#takt-pause");
    const pausiert = [await chips(), await gewaehlt()];
    pruefen(beide[0].every((c) => c.includes("♪")) && beide[1] && pausiert[0].length === 6 && pausiert[1].nr === 0 && pausiert[1].name === "Pause" && pausiert[1].rot === "rest",
            `Am Akkordton geändert: beide Töne ${JSON.stringify(beide)}, dann eine Pause ${JSON.stringify(pausiert)}`);

    // ---------- Reihen und Kopfzeile bei 390, 320 px und quer ----------
    const klein = await oeffnen(320, 548);
    const quer = await oeffnen(797, 370);
    for (const [seite, name] of [[s, "390 px"], [klein, "320 px"]]) {
      await waehlen(seite, 3);                                                   // „Takt 4–7“: langer Titel
      const z = await seite.evaluate(() => {
        const d = document.querySelector("#dialog-takt"), zeilen = (q) => new Set(Array.from(document.querySelectorAll(q)).map((b) => Math.round(b.getBoundingClientRect().top))).size;
        const eng = Array.from(d.querySelectorAll("button")).filter((b) => b.id !== "takt-weiter" && b.getBoundingClientRect().width && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent.trim());
        return { titel: document.querySelector("#takt-titel").textContent, reihen: [".hoehe", ".werte", ".symbole", ".artikulation", ".boegen"].map((r) => zeilen(`#takt-werkzeug .reihe${r} > button`)).join(""), eng, breit: d.scrollWidth > d.clientWidth,
          kopf: document.querySelector(".blatt-kopf").scrollWidth <= document.querySelector(".blatt-kopf").clientWidth, zoom: getComputedStyle(document.querySelector("#takt-hoch")).touchAction };
      });
      pruefen(z.titel === "Takt 4–7" && z.reihen === "11111" && !z.eng.length && !z.breit && z.kopf && z.zoom === "manipulation", `${name}: jede Knopfreihe in einer Zeile, nichts abgeschnitten ${JSON.stringify(z)}`);
    }
    await waehlen(klein, 1);
    const kleinSteht = await oben(klein);
    const platz = await klein.evaluate(() => Math.round(document.querySelector("#dialog-takt").getBoundingClientRect().bottom - document.querySelector(".gelesen").getBoundingClientRect().bottom));
    pruefen(kleinSteht.every(Boolean) && platz >= 180, `320 px: Gelesenes bleibt stehen, darunter ${platz} px für die Knöpfe`);
    await klein.evaluate(() => { const d = document.querySelector("#dialog-takt"); d.scrollTop = document.querySelector("#takt-werkzeug").offsetTop - document.querySelector(".gelesen").offsetHeight - document.querySelector(".blatt-kopf").offsetHeight; });
    await klein.screenshot({ path: path.join(__dirname, "ausgabe", "fenster_klein.png") });
    await waehlen(s, 1);
    await s.screenshot({ path: path.join(__dirname, "ausgabe", "fenster.png") });

    // ---------- Langes Stück: Der offene Takt ist über dem Fenster zu sehen ----------
    for (const [breite, hoehe] of [[390, 797], [320, 548]]) {
      const l = await oeffnen(breite, hoehe, LANG);
      const lage = () => l.evaluate(() => {
        const r = document.querySelectorAll("rect.takt-rahmen"), d = document.querySelector("#dialog-takt");
        const k = r.length ? r[0].getBoundingClientRect() : { top: 0, bottom: 0 }, g = r.length ? r[0].closest("g.measure") : null;
        return { titel: document.querySelector("#takt-titel").textContent, rahmen: r.length, stelle: g ? Array.from(document.querySelectorAll("#partitur-noten g.measure")).indexOf(g) + 1 : 0,
          sichtbar: k.top >= document.querySelector("#partitur .kopf").getBoundingClientRect().bottom - 1 && k.bottom <= d.getBoundingClientRect().top + 1, geblaettert: Math.round(d.scrollTop), farbe: r.length ? getComputedStyle(r[0]).stroke : "" };
      });
      const gut = [];
      for (const n of [1, 30, 60]) {
        await waehlen(l, n - 1);
        await l.waitForTimeout(700);                                             // sanftes Blättern
        const z = await lage();
        gut.push([z.titel === `Takt ${n}` && z.stelle === n && z.rahmen === 1 && z.sichtbar && z.farbe === "rgb(29, 53, 87)", JSON.stringify(z)]);
      }
      pruefen(gut.every((g) => g[0]), `${breite} px, 60 Takte: Der offene Takt ist umrandet und über dem Fenster zu sehen, auch der letzte ${gut.filter((g) => !g[0]).map((g) => g[1]).join(" ")}`);
      if (breite === 390) await l.screenshot({ path: path.join(__dirname, "ausgabe", "fenster_lang.png") });
      await l.evaluate(() => { const d = document.querySelector("#dialog-takt"); d.scrollTop = d.scrollHeight; });
      const unten = (await lage()).geblaettert;
      await l.click("#takt-weiter");
      await l.waitForTimeout(700);
      const z = await lage();
      pruefen(unten > 100 && z.titel === "Takt 40" && z.stelle === 40 && z.sichtbar && z.geblaettert === 0, `„Nächster unsicherer“: ${z.titel}, Fenster fängt wieder oben an (${unten} → ${z.geblaettert})`);
      if (breite === 320) { await l.context().close(); continue; }

      // ---------- Rückgängig springt an die Stelle der Änderung ----------
      await l.click("#takt-noten .notenchip:nth-child(5)");
      await l.click("#takt-loeschen");
      await l.click("#takt-richtig");                                            // bestätigt; es ist kein Takt mehr offen, das Fenster schließt
      await l.waitForTimeout(100);
      const zu = await l.evaluate(() => [document.querySelector("#dialog-takt").open, document.querySelectorAll("rect.takt-rahmen").length, getComputedStyle(document.querySelector(".partitur-haupt")).paddingBottom]);
      pruefen(!zu[0] && zu[1] === 0 && parseInt(zu[2], 10) < 120, `Fenster zu: Rahmen und Platz darunter sind weg (${zu[2]})`);
      await waehlen(l, 9);
      await l.evaluate(() => document.querySelector("#takt-rueckgaengig").click());
      await l.waitForTimeout(1000);
      const r = { ...(await lage()), ...(await l.evaluate(() => ({ meldung: document.querySelector(".meldung").textContent, bestaetigt: Array.from(Partitur._P.bestaetigt), noten: document.querySelectorAll("#takt-noten .notenchip").length,
        chip: Array.from(document.querySelectorAll("#takt-noten .notenchip")).findIndex((c) => c.classList.contains("gewaehlt")) }))) };
      pruefen(r.titel === "Takt 40" && r.stelle === 40 && r.sichtbar && r.noten === 5 && r.chip === 4 && !r.bestaetigt.length && r.meldung === "Takt 40: Änderung zurückgenommen",
              `Rückgängig aus Takt 10: springt zur Änderung in ${r.titel}, Note wieder da und gewählt, „Stimmt so“ aufgehoben ${JSON.stringify(r)}`);
      await l.context().close();
    }

    await waehlen(quer, 1);
    pruefen((await quer.evaluate(() => getComputedStyle(document.querySelector(".gelesen")).position)) === "static", "Handy quer: Das Bild blättert mit, sonst bliebe kein Platz für die Knöpfe");
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n").slice(0, 3).join(" "));
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
