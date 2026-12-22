// Browsertest: Eine Notenerkennung übersteht alles, was am Handy passiert – zurückgehen, App beenden, Netzausfall,
// Neustart des Servers –, stört dabei kein anderes Stück und lässt sich abbrechen. Der Server ist nachgestellt.
// Aufruf: node test_erkennung.js [app-url]   (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const FOTO = path.join(__dirname, "fotos", "foto1.jpg");
const BILDER = path.join(__dirname, "ausgabe");
const SERVER = "http://vereinsserver.test";
const KENNWORT = "Blech & 5 €";
const KOPF = '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const stueck = (name) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>${name}</part-name></score-part></part-list><part id="P1">
<measure number="1">${KOPF}<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note></measure></part></score-partwise>`;
const fertig = (titel) => ({ status: "fertig", text: "Fertig", fortschritt: 1, ergebnis: { musicxml: stueck(titel),
  takte: [{ nr: 1, seite: 0, box: null, status: "unsicher", gruende: ["Test"] }], seiten: [], protokoll: [], vorschlag: { titel } } });
const laeuft = (zeile) => ({ status: "laeuft", text: `Zeile ${zeile} von 10 wird gelesen …`, fortschritt: 0.4 + zeile * 0.03 });

const ergebnis = [];
const pruefen = (ok, meldung) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + meldung);
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  try {
    const k = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
    const s = await k.newPage();
    s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));

    // ---------- nachgestellter Server: lange Abfragen, Aufträge im Speicher ----------
    const srv = { auftraege: new Map(), gesendet: [], geloescht: [], kennwoerter: new Set(), netz: true };
    const stand = (a) => { for (const id of srv.auftraege.keys()) srv.auftraege.set(id, a); };
    await s.route(SERVER + "/**", async (route) => {
      const r = route.request(), url = new URL(r.url()), cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
      const json = (o, status = 200) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(o) }).catch(() => {});
      if (!srv.netz) return route.abort().catch(() => {});
      if (r.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (r.headers()["x-kennwort"] !== undefined) srv.kennwoerter.add(r.headers()["x-kennwort"]);
      if (url.pathname === "/api/status") return json({ bereit: true });
      if (url.pathname === "/api/lesen") {
        const id = (r.postDataBuffer().toString("latin1").match(/name="auftrag"\r\n\r\n([0-9a-f]+)/) || [])[1];
        srv.gesendet.push(id);
        srv.auftraege.set(id, laeuft(1));
        return json({ auftrag: id });
      }
      const id = (url.pathname.match(/^\/api\/auftrag\/(\w+)$/) || [])[1];
      if (id && r.method() === "DELETE") { srv.geloescht.push(id); srv.auftraege.delete(id); return json({ ok: true }); }
      if (id) {
        const vorher = srv.auftraege.get(id);
        for (let i = 0; i < 30 && srv.auftraege.get(id) === vorher && vorher && vorher.status === "laeuft" && srv.netz; i++) await warte(50);
        if (!srv.netz) return route.abort().catch(() => {});
        return srv.auftraege.has(id) ? json(srv.auftraege.get(id)) : json({ detail: "Auftrag nicht gefunden" }, 404);
      }
      return json({ detail: "gibt es nicht" }, 404);
    });
    await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
    await s.addInitScript(([adresse, kennwort]) => {
      localStorage.setItem("server-adresse", adresse);
      localStorage.setItem("server-kennwort", kennwort);
      const st = window.setTimeout;                            // lange Pausen (Netzausfall) im Test verkürzen
      window.setTimeout = (f, ms, ...a) => st(f, ms === 2000 ? 100 : ms, ...a);
    }, [SERVER, KENNWORT]);

    const seite = () => s.evaluate(() => ({
      offen: ["start", "partitur", "bibliothek"].find((b) => !document.getElementById(b).classList.contains("versteckt")),
      karte: document.getElementById("erkennung").classList.contains("versteckt") ? "" : document.getElementById("erkennung").innerText.replace(/\s+/g, " ").trim(),
      warte: document.getElementById("partitur-fortschritt").classList.contains("versteckt") ? "" : document.getElementById("partitur-fortschritt-text").textContent,
      balken: document.getElementById("partitur-fortschritt-balken").value,
      titel: document.getElementById("partitur-titel").textContent, noten: !!document.querySelector("#partitur-noten svg"),
      werkzeuge: document.getElementById("partitur-werkzeuge").offsetParent !== null || getComputedStyle(document.getElementById("partitur-werkzeuge")).display !== "none",
      meldung: document.getElementById("meldung").textContent }));
    const bis = async (bedingung, was) => {
      let z;
      for (let i = 0; i < 200; i++) { z = await seite(); if (bedingung(z)) return z; await warte(50); }
      throw new Error(`${was} – kam nicht: ${JSON.stringify(z)}`);
    };
    const gespeichert = (name) => s.evaluate((n) => vorgang("meta", "readonly", (st) => st.get(n)), name);
    const lagerLeer = async () => { for (let i = 0; i < 60; i++) { if (!(await gespeichert("erkennung"))) return true; await warte(50); } return false; };
    const benennen = async (name) => { await s.fill("#pdf-name", name); await s.dispatchEvent("#pdf-name", "change"); };
    const neuLaden = async () => { await s.reload(); await s.waitForFunction(() => typeof Partitur !== "undefined" && document.querySelectorAll(".seite").length === 1); };

    await s.goto(BASIS);
    await s.setInputFiles("#eingabe-fotos", [FOTO]);
    await s.waitForFunction(() => document.querySelectorAll(".seite").length === 1 && !document.querySelector(".seite .kreisel"), null, { timeout: 120000 });

    // ---------- Fortschritt, zurückgehen, im Hintergrund fertig ----------
    await s.click("#knopf-erkennen");
    let z = await bis((x) => x.warte.includes("Zeile 1 von 10"), "Fortschritt");
    stand(laeuft(4));
    z = await bis((x) => x.warte.includes("Zeile 4 von 10"), "nächste Zeile");
    pruefen(z.warte.includes("(52\u00a0%)") && Math.abs(z.balken - 0.52) < 0.01 && !z.werkzeuge, `Warteseite: „${z.warte}“, Balken ${z.balken}, keine Werkzeuge`);
    await s.screenshot({ path: path.join(BILDER, "50_warteseite.png") });
    await s.click("#partitur-zurueck");
    stand(laeuft(7));
    z = await bis((x) => x.karte.includes("Zeile 7"), "Karte auf der Startseite");
    pruefen(z.offen === "start" && z.karte.includes("Noten werden erkannt"), `Zurück ohne Rückfrage, die Karte läuft mit: „${z.karte}“`);
    await s.screenshot({ path: path.join(BILDER, "51_karte_laeuft.png") });
    stand(fertig("Erster Marsch"));
    z = await bis((x) => x.karte.includes("fertig"), "fertig im Hintergrund");
    pruefen(z.offen === "start" && !z.noten && z.meldung === "Die Noten sind fertig erkannt.", `Fertig, ohne den Bildschirm zu wechseln: „${z.karte}“`);
    await s.screenshot({ path: path.join(BILDER, "52_karte_fertig.png") });
    await neuLaden();
    stand(null);                                               // das Ergebnis liegt schon auf dem Handy
    z = await bis((x) => x.karte.includes("fertig"), "Karte nach Neustart der App");
    await s.click("#knopf-erkennung");
    z = await bis((x) => x.noten, "Noten nach „Öffnen“");
    pruefen(z.titel === "Erster Marsch" && z.werkzeuge && (await lagerLeer()) && (await gespeichert("partitur")).bilder.length === 1,
            "Nach einem Neustart der App geöffnet, das Zwischenlager ist leer, Seitenbild ist dabei");
    pruefen([...srv.kennwoerter].join() === encodeURIComponent(KENNWORT), `Kennwort mit €-Zeichen kommt an: ${[...srv.kennwoerter].join()}`);

    // ---------- App wird mitten in der Erkennung beendet ----------
    await s.evaluate(() => { for (const b of ["start", "partitur"]) document.getElementById(b).classList.toggle("versteckt", b !== "start"); });
    srv.gesendet.length = 0; srv.auftraege.clear();
    await benennen("Zweiter Marsch");
    await s.click("#knopf-erkennen");
    await bis((x) => x.warte.includes("Zeile 1"), "zweite Erkennung");
    await neuLaden();
    stand(laeuft(5));
    z = await bis((x) => x.karte.includes("Zeile 5"), "Karte nach Neustart");
    pruefen(srv.gesendet.length === 1 && z.offen === "start", `Nach dem Neustart der App geht es weiter, ohne neu hochzuladen: „${z.karte}“`);

    // ---------- Server startet neu ----------
    const nummer = srv.gesendet[0];
    srv.auftraege.clear();
    for (let i = 0; i < 100 && srv.gesendet.length < 2; i++) await warte(50);
    pruefen(srv.gesendet.length === 2 && srv.gesendet[1] === nummer, "Server neu gestartet: Die App schickt die Seiten von selbst noch einmal");

    // ---------- Netz weg und wieder da ----------
    await s.click("#knopf-erkennung");
    srv.netz = false;
    z = await bis((x) => /unterbrochen – neuer Versuch/.test(x.warte), "Netz weg");
    await s.waitForSelector("#partitur-noten .hinweis.fehler", { timeout: 20000 });
    await s.screenshot({ path: path.join(BILDER, "53_unterbrochen.png") });
    pruefen(/nicht erreichbar/.test(await s.textContent("#partitur-noten")), "Länger kein Netz: Meldung und Knopf „" + (await s.textContent("#partitur-noten button")) + "“");
    srv.netz = true;
    stand(laeuft(8));
    await s.evaluate(() => window.dispatchEvent(new Event("online")));
    z = await bis((x) => x.warte.includes("Zeile 8"), "weiter nach Netzausfall");
    pruefen(srv.gesendet.length === 2, "Netz wieder da: geht von selbst weiter, ohne neu hochzuladen");

    // ---------- Währenddessen ein anderes Stück ansehen und korrigieren ----------
    await s.click("#partitur-zurueck");
    await s.click("#knopf-letzte");
    await bis((x) => x.noten && x.titel === "Erster Marsch", "letztes Stück");
    stand(laeuft(9));
    await warte(400);
    z = await seite();
    pruefen(z.noten && !z.warte, "Ein anderes Stück ist offen: Der Fortschritt der Erkennung stört nicht");
    await s.evaluate(() => document.querySelector("#partitur-noten g.measure").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await s.waitForSelector("#dialog-takt[open]");
    await s.click("#takt-richtig");                            // Handarbeit: Takt bestätigt
    await s.waitForSelector("#dialog-takt:not([open])", { state: "attached" });
    stand(fertig("Zweiter Marsch"));
    await bis((x) => x.meldung === "Die Noten sind fertig erkannt.", "Meldung fertig");
    z = await seite();
    pruefen(z.titel === "Erster Marsch" && z.noten, "Fertige Erkennung ersetzt das offene Stück nicht");
    await s.click("#partitur-zurueck");
    await s.click("#dialog-frage button[value=ja]");            // „Trotzdem zurück?“
    await s.click("#knopf-erkennung");
    await s.waitForSelector("#dialog-frage[open]");
    const frage = await s.textContent("#frage-text");
    await s.click("#dialog-frage button[value=nein]");
    z = await bis((x) => x.offen === "start", "zurück zur Startseite");
    pruefen(/„Erster Marsch“/.test(frage) && z.karte.includes("fertig") && (await gespeichert("partitur")).bestaetigt.length === 1,
            `Ungespeicherte Korrekturen: Rückfrage, und bei „Nein“ bleibt beides da („${frage.slice(0, 60)}…“)`);
    await s.click("#knopf-erkennung");
    await s.click("#dialog-frage button[value=ja]");
    z = await bis((x) => x.noten && x.titel === "Zweiter Marsch", "zweites Stück geöffnet");
    pruefen(!z.karte || z.offen === "partitur", "Nach „Ja“ sind die neuen Noten offen");

    // ---------- Abbrechen ----------
    await s.click("#partitur-zurueck");
    await s.click("#dialog-frage button[value=ja]");
    srv.gesendet.length = 0; srv.auftraege.clear(); srv.geloescht.length = 0;
    await benennen("Dritter Marsch");
    await s.click("#knopf-erkennen");
    await bis((x) => x.warte.includes("Zeile 1"), "dritte Erkennung");
    await s.click("#partitur-zurueck");
    await s.click("#knopf-erkennen");                          // dieselben Seiten noch einmal: nur ansehen
    z = await bis((x) => x.offen === "partitur" && x.warte.includes("Zeile 1"), "dieselbe Erkennung");
    pruefen(srv.gesendet.length === 1, "Zweimal auf „Noten erkennen“: läuft nur einmal");
    await s.click("#partitur-zurueck");
    await s.click("#erkennung-verwerfen");
    await s.click("#dialog-frage button[value=ja]");
    z = await bis((x) => !x.karte, "verworfen");
    await warte(200);
    pruefen(srv.geloescht.join() === srv.gesendet.join() && srv.gesendet.length === 1 && (await lagerLeer()), "Abgebrochen: Karte weg, der Server hört auch auf");

    // ---------- Der Server meldet einen Fehler ----------
    await s.click("#knopf-erkennen");
    await bis((x) => x.warte.includes("Zeile 1"), "vierte Erkennung");
    stand({ status: "fehler", text: "Die Erkennung ist fehlgeschlagen: Test", fortschritt: 0 });
    await s.waitForSelector("#partitur-noten .hinweis.fehler");
    pruefen(/fehlgeschlagen: Test/.test(await s.textContent("#partitur-noten")), "Fehler vom Server steht auf der Warteseite");
    await s.click("#partitur-noten button");
    await bis((x) => srv.gesendet.length === 3 && x.warte.includes("Zeile 1"), "neuer Versuch");
    stand(fertig("Dritter Marsch"));
    z = await bis((x) => x.noten && x.titel === "Dritter Marsch", "Ergebnis nach neuem Versuch");
    pruefen(srv.gesendet.length === 3 && new Set(srv.gesendet).size === 3, "„Noch einmal versuchen“ beginnt von vorn; das Ergebnis öffnet sich auf der Warteseite von selbst");
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n")[0]);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
