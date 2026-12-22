// Browsertest: Vereins-Bibliothek – sofort da (auch wenn der Server noch schläft oder kein Netz ist), neuere Fassungen,
// zwei Bearbeiter, langsames Speichern neben anderen Stücken, Löschen und Zurückholen, mehrere Stimmen eines Stücks, Teilen
// nach langem Warten. Der Server ist nachgestellt.
// Aufruf: node test_bibliothek.js [app-url]   (App vorher bauen und app/test/server.py starten)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const path = require("path");
const TESTWORKER = fs.readFileSync(path.join(__dirname, "worker-test.js"), "utf8");

const BASIS = process.argv[2] || "http://127.0.0.1:8765/";
const AUSGABE = path.join(__dirname, "ausgabe");
fs.mkdirSync(AUSGABE, { recursive: true });
const SERVER = "http://vereinsserver.test";
const KOPF = '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
const noten = (schritt) => `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name></part-name></score-part></part-list><part id="P1">
<measure number="1">${KOPF}<note><pitch><step>${schritt}</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note></measure></part></score-partwise>`;

const ergebnis = [];
const pruefen = (ok, meldung) => ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + meldung);
const warte = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch();
  try {
    const k = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
    const s = await k.newPage();
    s.on("pageerror", (e) => ergebnis.push("JS-FEHLER " + e.message));

    // ---------- nachgestellter Server ----------
    const srv = { stuecke: new Map(), korb: new Map(), netz: true, langsam: 0, uhr: 0, posts: [], kennwortOk: true };
    const zeit = () => `2026-12-22 18:0${Math.floor(++srv.uhr / 60)}:${String(srv.uhr % 60).padStart(2, "0")}`;
    const ablegen = (id, titel, xml, stimme = "") => srv.stuecke.set(id, { meta: { id, titel, stimme, komponist: "", instrument: "b", geaendert: zeit(), bilder: 0 }, musicxml: xml, takte: [] });
    ablegen("a1", "Alte Kameraden", noten("C"), "Tenorhorn");
    ablegen("b2", "Böhmischer Traum", noten("D"), "Flügelhorn");
    await s.route(SERVER + "/**", async (route) => {
      const r = route.request(), url = new URL(r.url()), cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*" };
      const json = (o, status = 200) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(o) }).catch(() => {});
      if (r.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      for (let t = 0; t < srv.langsam && srv.netz; t += 50) await warte(50);
      if (!srv.netz) return route.abort().catch(() => {});
      if (url.pathname === "/api/status") return json({ bereit: false });            // die Erkennung lädt noch – die Bibliothek braucht sie nicht
      if (!srv.kennwortOk) return json({ detail: "Falsches Vereinskennwort" }, 401);
      if (url.pathname === "/api/pdf") return route.fulfill({ status: 200, contentType: "application/pdf", headers: cors, body: "%PDF-1.4 Test" });
      if (url.pathname === "/api/bibliothek" && r.method() === "GET") return json(Array.from(srv.stuecke.values()).map((x) => x.meta).reverse());
      if (url.pathname === "/api/bibliothek") {
        const x = JSON.parse(r.postData()), sid = url.searchParams.get("sid");
        srv.posts.push({ sid, stand: x.stand, titel: x.titel, xml: x.musicxml });
        if (sid && !srv.stuecke.has(sid)) return json({ detail: "Stück nicht gefunden" }, 404);
        if (sid && x.stand && x.stand !== srv.stuecke.get(sid).meta.geaendert) return json({ detail: "Das Stück hat inzwischen jemand anderes geändert" }, 409);
        const id = sid || "neu" + srv.posts.length;
        ablegen(id, x.titel, x.musicxml, x.stimme);
        Object.assign(srv.stuecke.get(id), { takte: x.takte }).meta.komponist = x.komponist;
        return json({ id, bilder: false, eintrag: srv.stuecke.get(id).meta });
      }
      if (url.pathname === "/api/papierkorb") return json(Array.from(srv.korb.values()).map((x) => ({ ...x.meta, geloescht: "2026-12-22 19:00:00" })));
      const zurueck = url.pathname.match(/^\/api\/bibliothek\/([^/]+)\/zurueckholen$/);
      if (zurueck) {
        const x = srv.korb.get(zurueck[1]);
        if (!x) return json({ detail: "Das Stück ist nicht mehr im Papierkorb" }, 404);
        srv.korb.delete(zurueck[1]);
        srv.stuecke.set(zurueck[1], x);
        return json({ ok: true, eintrag: x.meta });
      }
      const sid = decodeURIComponent((url.pathname.match(/^\/api\/bibliothek\/([^/]+)$/) || [])[1] || "");
      if (!srv.stuecke.has(sid)) return json({ detail: "Stück nicht gefunden" }, 404);
      if (r.method() === "DELETE") { srv.korb.set(sid, srv.stuecke.get(sid)); srv.stuecke.delete(sid); return json({ ok: true }); }
      return json(srv.stuecke.get(sid));
    });
    await s.route("**/worker.js*", (route) => route.fulfill({ contentType: "text/javascript", body: TESTWORKER }));
    await s.addInitScript((adresse) => {
      localStorage.setItem("server-adresse", adresse);
      localStorage.setItem("server-kennwort", "x");
      const st = window.setTimeout, jetzt = Date.now;          // „vier Minuten kein Server“ im Test in Sekunden
      window.schnell = false;
      window.setTimeout = (f, ms, ...a) => st(f, window.schnell && ms > 1000 && ms <= 3000 ? 20 : ms, ...a);
      let vor = 0;
      Date.now = () => jetzt.call(Date) + (window.schnell ? (vor += 4000) : vor);
    }, SERVER);
    await s.goto(BASIS);
    const bereit = () => s.waitForFunction(() => typeof Partitur !== "undefined" && typeof vorgang === "function" && document.querySelector("#laden").classList.contains("versteckt"));
    await bereit();

    const sicht = () => s.evaluate(() => ({
      offen: ["start", "partitur", "bibliothek"].find((b) => !document.getElementById(b).classList.contains("versteckt")),
      titel: document.querySelector("#partitur-titel").textContent, noten: !!document.querySelector("#partitur-noten svg"),
      liste: Array.from(document.querySelectorAll("#bibliothek-liste .stueck")).map((x) => x.querySelector("strong").textContent + (x.disabled ? " (aus)" : "")).join(", "),
      feld: document.querySelector("#bibliothek-liste").innerText.replace(/\s+/g, " ").trim(), stand: document.querySelector("#bibliothek-stand").textContent,
      meldung: document.querySelector("#meldung").textContent, frage: document.querySelector("#dialog-frage").open ? document.querySelector("#dialog-frage").innerText.replace(/\s+/g, " ").trim() : "" }));
    const bis = async (bedingung, was) => {
      let z;
      for (let i = 0; i < 160; i++) { z = await sicht(); if (bedingung(z)) return z; await warte(50); }
      throw new Error(`${was} – kam nicht: ${JSON.stringify(z)}`);
    };
    const quelle = () => s.evaluate(() => ({ ...Partitur._P.quelle, geaendert: Partitur._P.geaendert, handarbeit: Partitur._P.handarbeit }));
    const hoeher = async () => {                              // Takt 1 antippen, Note eine Stufe höher
      await s.evaluate(() => document.querySelector("#partitur-noten g.measure").dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await s.click("#takt-hoch");
      await s.evaluate(() => document.querySelector("#dialog-takt").close());
    };
    const ton = () => s.evaluate(() => Partitur._P.doc.querySelector("step").textContent);
    const speichern = async () => { await s.click("#knopf-speichern"); await s.click("#dialog-speichern button[value=ok]"); };
    const oeffnen = (titel) => s.click(`#bibliothek-liste .stueck:has-text("${titel}")`);

    // ---------- erstes Mal: ohne auf die Notenerkennung zu warten ----------
    await s.click("#knopf-bibliothek");
    let z = await bis((x) => x.liste, "Liste");
    pruefen(z.liste === "Böhmischer Traum, Alte Kameraden" && z.feld.includes("22.12.2026, 18:00") && !z.stand, `Liste da, obwohl die Erkennung noch lädt: ${z.liste}`);
    await oeffnen("Alte Kameraden");
    z = await bis((x) => x.noten, "Noten");
    let q = await quelle();
    pruefen(z.titel === "Alte Kameraden" && q.id === "a1" && q.stand === "2026-12-22 18:00:01" && !q.geaendert, "Stück geöffnet: " + z.titel);
    await s.click("#partitur-zurueck");
    await bis((x) => x.offen === "bibliothek" && !x.stand, "zurück in der Bibliothek");

    // ---------- App neu gestartet, Server schläft: Liste und geöffnetes Stück sind trotzdem sofort da ----------
    srv.langsam = 2500;
    await s.reload();
    await bereit();
    let t0 = Date.now();
    await s.click("#knopf-bibliothek");
    z = await bis((x) => x.liste, "gemerkte Liste");
    pruefen(Date.now() - t0 < 1500 && /^Stand vom .* – wird aktualisiert …$/.test(z.stand), `gemerkte Liste nach ${Date.now() - t0} ms: „${z.stand}“`);
    await s.waitForTimeout(200);
    await s.screenshot({ path: path.join(AUSGABE, "70_bibliothek_gemerkt.png") });
    ablegen("a1", "Alte Kameraden", noten("G"), "Tenorhorn");   // hat gerade jemand anderes gespeichert
    t0 = Date.now();
    await oeffnen("Alte Kameraden");
    await bis((x) => x.noten, "Kopie");
    pruefen(Date.now() - t0 < 2200 && (await ton()) === "C", `Kopie vom Gerät nach ${Date.now() - t0} ms offen`);
    z = await bis((x) => /Neuere Fassung/.test(x.meldung), "neuere Fassung");
    pruefen((await ton()) === "G" && (await quelle()).stand === "2026-12-22 18:00:03", `der Server hatte eine neuere: „${z.meldung}“`);

    // ---------- speichern, während der Server langsam ist ----------
    await hoeher();
    await speichern();
    await hoeher();                                             // weiterarbeiten, während gespeichert wird
    await speichern();
    z = await bis((x) => x.meldung.includes("läuft noch"), "zweites Speichern");
    pruefen(srv.posts.length === 0, `zweimal „Speichern“: „${z.meldung}“`);
    await bis((x) => /ist in der Bibliothek gespeichert/.test(x.meldung), "gespeichert");
    q = await quelle();
    pruefen(srv.posts.length === 1 && srv.posts[0].sid === "a1" && srv.posts[0].xml.includes("<step>A</step>") && q.geaendert && q.handarbeit && (await ton()) === "B",
      "gespeichert ist der Stand von vorhin; was danach kam, gilt weiter als ungespeichert");
    await speichern();
    await s.click("#partitur-zurueck");                         // sofort weg und ein anderes Stück öffnen
    await bis((x) => x.offen === "bibliothek" && x.liste, "Bibliothek beim Speichern");
    await oeffnen("Böhmischer Traum");
    z = await bis((x) => x.meldung.includes("wird noch gespeichert"), "warten");
    pruefen(z.offen === "bibliothek", `anderes Stück öffnen wartet: „${z.meldung}“`);
    await bis((x) => x.offen === "partitur" && x.noten && x.titel === "Böhmischer Traum", "anderes Stück");
    q = await quelle();
    pruefen(q.id === "b2" && !q.geaendert && srv.posts.length === 2 && srv.posts[1].sid === "a1" && srv.stuecke.get("a1").musicxml.includes("<step>B</step>"),
      "das andere Stück behält seine eigene Nummer, das erste ist vollständig gespeichert");
    srv.langsam = 0;

    // ---------- zwei Bearbeiter ----------
    await hoeher();
    ablegen("b2", "Böhmischer Traum", noten("F"), "Flügelhorn");
    await speichern();
    z = await bis((x) => x.frage, "Rückfrage");
    pruefen(z.frage.includes("jemand anderes geändert") && /Abbrechen Meine speichern$/.test(z.frage), "Rückfrage: " + z.frage);
    await s.click("#dialog-frage button[value=nein]");
    await bis((x) => /jemand anderes/.test(x.meldung), "nicht gespeichert");
    q = await quelle();
    pruefen(q.geaendert && q.handarbeit && srv.stuecke.get("b2").musicxml.includes("<step>F</step>"), "abgebrochen: die andere Fassung bleibt, meine ist noch ungespeichert");
    await speichern();
    await bis((x) => x.frage, "Rückfrage");
    await s.click("#dialog-frage button[value=ja]");
    await bis((x) => /ist in der Bibliothek gespeichert/.test(x.meldung), "überschrieben");
    q = await quelle();
    pruefen(!q.geaendert && srv.stuecke.get("b2").musicxml.includes("<step>E</step>") && q.stand === srv.stuecke.get("b2").meta.geaendert, "„Meine speichern“ ersetzt sie");
    srv.stuecke.delete("b2");
    await hoeher();
    await speichern();
    await s.waitForFunction(() => Partitur._P.quelle.id && Partitur._P.quelle.id.startsWith("neu"), null, { timeout: 5000 });
    pruefen(srv.stuecke.size === 2 && !(await quelle()).geaendert, "inzwischen gelöscht: beim Speichern neu angelegt, nichts geht verloren");

    // ---------- Komponist steht in den Noten; Rückgängig nach dem Speichern ----------
    const posts = srv.posts.length;
    await s.click("#knopf-speichern");
    await s.fill("#dialog-speichern [name=komponist]", "Norbert Gälle");
    await s.click("#dialog-speichern button[value=ok]");
    for (let i = 0; i < 100 && srv.posts.length === posts; i++) await warte(50);
    await s.waitForFunction(() => !Partitur._P.geaendert);
    const vorher = await ton();
    await s.evaluate(() => document.querySelector("#partitur-noten g.measure").dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await s.click("#takt-rueckgaengig");
    await s.evaluate(() => document.querySelector("#dialog-takt").close());
    const komponist = await s.evaluate(() => { const c = Partitur._P.doc.querySelector("identification > creator[type=composer]"); return c && c.textContent; });
    pruefen(srv.posts[posts].xml.includes('<creator type="composer">Norbert Gälle</creator>') && komponist === "Norbert Gälle", "Komponist steht in den gespeicherten Noten, auch nach „Rückgängig“");
    pruefen((await ton()) !== vorher && (await quelle()).geaendert, "„Rückgängig“ nach dem Speichern gilt als ungespeicherte Änderung");
    await speichern();
    await s.waitForFunction(() => !Partitur._P.geaendert);

    // ---------- PDF: Das Teilen-Menü geht nur kurz nach einem Fingertipp auf ----------
    await s.evaluate(() => {
      window.geteilt = [];
      let erstes = true;
      navigator.canShare = () => true;
      navigator.share = async ({ files }) => { if (erstes) { erstes = false; throw new DOMException("zu spät", "NotAllowedError"); } window.geteilt.push(files[0].name); };
    });
    await s.click("#knopf-partitur-pdf");
    z = await bis((x) => x.frage, "PDF fertig");
    await s.click("#dialog-frage button[value=ja]");
    await s.waitForFunction(() => window.geteilt.length === 1, null, { timeout: 5000 });
    pruefen(/ist fertig\. Schließen Teilen \/ Sichern …$/.test(z.frage), `nach langem Warten: „${z.frage}“, dann geteilt`);

    // ---------- kein Netz ----------
    await s.click("#partitur-zurueck");
    await bis((x) => x.offen === "bibliothek" && !x.stand, "Bibliothek");
    ablegen("c3", "Castaldo", noten("A"));
    await s.click("#bibliothek-zurueck");
    await s.click("#knopf-bibliothek");
    await bis((x) => x.liste.includes("Castaldo") && !x.stand, "neues Stück in der Liste");
    await s.click("#bibliothek-zurueck");
    srv.netz = false;
    await s.evaluate(() => { window.schnell = true; });
    await s.click("#knopf-bibliothek");
    z = await bis((x) => /Kein Kontakt/.test(x.stand), "ohne Netz");
    await s.evaluate(() => { window.schnell = false; });
    pruefen(/Castaldo \(aus\)/.test(z.liste) && /Alte Kameraden(,|$)/.test(z.liste), `ohne Netz: ${z.liste}`);
    await s.waitForTimeout(200);
    await s.screenshot({ path: path.join(AUSGABE, "71_bibliothek_ohne_netz.png") });
    await oeffnen("Alte Kameraden");
    z = await bis((x) => x.noten && /auf diesem Gerät/.test(x.meldung), "Stück ohne Netz");
    pruefen((await ton()) === "B" && !(await quelle()).geaendert, `Stück ohne Netz geöffnet: „${z.meldung}“`);
    srv.netz = true;

    // ---------- löschen, falsches Kennwort ----------
    await s.click("#knopf-partitur-menue");
    await s.click("#menue-loeschen");
    const { frage } = await bis((x) => x.frage, "Rückfrage Löschen");
    await s.click("#dialog-frage button[value=ja]");
    z = await bis((x) => x.offen === "bibliothek" && !x.stand && x.liste && !x.liste.includes("Alte Kameraden"), "gelöscht");
    pruefen(!srv.stuecke.has("a1") && (await s.evaluate(async () => (await vorgang("meta", "readonly", (st) => st.get("stueck-a1"))) === undefined)), "gelöscht: auf dem Server, in der Liste und auf dem Gerät");
    pruefen(/für alle im Verein\. Aus dem Papierkorb .* 30 Tage lang zurückholen\./.test(frage), "Rückfrage nennt den Papierkorb");
    ablegen("d4", "Dorfmusik", noten("C"));
    srv.korb.set("d4", srv.stuecke.get("d4"));
    srv.stuecke.delete("d4");
    const korb = () => s.evaluate(() => Array.from(document.querySelectorAll("#papierkorb-liste li")).map((x) => x.innerText.replace(/\s+/g, " ").trim()));
    const korbBis = async (muster) => {
      for (let i = 0; i < 100 && !muster.test((await korb()).join(" | ")); i++) await warte(50);
      return (await korb()).join(" | ");
    };
    await s.click("#bibliothek-papierkorb");
    let inhalt = await korbBis(/Alte Kameraden/);
    pruefen(inhalt === "Alte Kameraden – Tenorhorn gelöscht am 22.12.2026, 19:00 Zurückholen | Dorfmusik gelöscht am 22.12.2026, 19:00 Zurückholen", "Papierkorb: " + inhalt);
    await s.waitForTimeout(200);
    await s.screenshot({ path: path.join(AUSGABE, "72_papierkorb.png") });
    await s.click("#papierkorb-liste li:has-text('Alte Kameraden') button");
    inhalt = await korbBis(/wieder da/);
    pruefen(/^Alte Kameraden .*✓ wieder da \| Dorfmusik .*Zurückholen$/.test(inhalt) && srv.stuecke.has("a1") && (await sicht()).liste.includes("Alte Kameraden"), "zurückgeholt: wieder auf dem Server und in der Liste");
    srv.korb.clear();                                           // hat inzwischen jemand anderes zurückgeholt
    await s.click("#papierkorb-liste li:has-text('Dorfmusik') button");
    inhalt = await korbBis(/nicht mehr im Papierkorb/);
    pruefen(/Dorfmusik Das Stück ist nicht mehr im Papierkorb Zurückholen$/.test(inhalt), "schon weg: „Das Stück ist nicht mehr im Papierkorb“");
    await s.click("#dialog-papierkorb button[value=zu]");
    await s.click("#bibliothek-papierkorb");
    pruefen((await korbBis(/leer/)) === "Der Papierkorb ist leer.", "leerer Papierkorb");
    await s.click("#dialog-papierkorb button[value=zu]");

    // ---------- mehrere Stimmen eines Stücks ----------
    ablegen("p1", "Fuchsgraben-Polka", noten("C"), "2. Flügelhorn");
    ablegen("p2", "Fuchsgraben Polka", noten("D"), "Tuba");       // anders geschrieben, trotzdem dasselbe Stück
    ablegen("p3", "Fuchsgraben-Polka", noten("E"), "1. Flügelhorn");
    srv.stuecke.get("p3").meta.unsicher = 3;
    srv.stuecke.get("p2").meta.komponist = "Karel Vacek";
    await s.click("#bibliothek-zurueck");
    await s.click("#knopf-bibliothek");
    z = await bis((x) => x.liste.includes("Tuba") && !x.stand, "Stimmen");
    const gruppe = () => s.evaluate(() => { const g = document.querySelector(".gruppe"); return g && { offen: g.open, kopf: g.querySelector("summary").innerText.replace(/\s+/g, " ").trim(),
      stimmen: Array.from(g.querySelectorAll(".stueck strong")).map((x) => x.textContent).join(", ") }; });
    let g = await gruppe();
    pruefen(g && !g.offen && g.kopf === "Fuchsgraben-Polka 3 Stimmen · Karel Vacek 1 davon mit ungeprüften Takten" && g.stimmen === "1. Flügelhorn, 2. Flügelhorn, Tuba",
      `ein Eintrag für alle Stimmen: „${g && g.kopf}“ (${g && g.stimmen})`);
    await s.click(".gruppe summary");
    await s.waitForTimeout(200);
    await s.screenshot({ path: path.join(AUSGABE, "73_stimmen.png") });
    await oeffnen("Tuba");
    z = await bis((x) => x.offen === "partitur" && x.noten, "Stimme");
    q = await quelle();
    await s.click("#knopf-speichern");
    const vorschlaege = await s.evaluate(() => ["titel", "stimme", "komponist"].map((f) => Array.from(document.querySelector(`#dialog-speichern [name=${f}]`).list.options).map((o) => o.value).join(", ")));
    await s.click("#dialog-speichern button[value=nein]");
    pruefen(vorschlaege[0].includes("Alte Kameraden") && vorschlaege[0].includes("Fuchsgraben-Polka") && vorschlaege[1] === "1. Flügelhorn, 2. Flügelhorn, Flügelhorn, Tenorhorn, Tuba" && vorschlaege[2] === "Karel Vacek, Norbert Gälle",
      `beim Speichern vorgeschlagen: ${vorschlaege.join(" / ")}`);
    await s.click("#partitur-zurueck");
    await bis((x) => x.offen === "bibliothek" && !x.stand && x.liste, "zurück");
    pruefen(q.id === "p2" && z.titel === "Fuchsgraben Polka" && (await gruppe()).offen, "Stimme geöffnet; nach dem Zurückgehen ist das Stück noch aufgeklappt");
    await s.click(".gruppe summary");
    await s.fill("#bibliothek-suche", "Tuba fuchs");
    z = await sicht();
    const einzeln = !(await gruppe()) && z.feld;
    await s.fill("#bibliothek-suche", "fuchsgraben");
    g = await gruppe();
    await s.fill("#bibliothek-suche", "");
    pruefen(/^Fuchsgraben Polka Tuba · Karel Vacek /.test(einzeln) && g.offen && !(await gruppe()).offen, "Suche nach Stimme und Titel zeigt nur diese Stimme, Suche nach dem Titel klappt alle auf");
    await s.click("#bibliothek-zurueck");
    srv.kennwortOk = false;
    await s.click("#knopf-bibliothek");
    z = await bis((x) => x.feld.includes("Vereinskennwort"), "falsches Kennwort");
    pruefen(!z.liste && !z.stand, `falsches Kennwort: „${z.feld}“`);
    await k.close();
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message.split("\n")[0]);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
