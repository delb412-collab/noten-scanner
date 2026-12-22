// Browser-Test: Eine neue Fassung der App kommt auf einem Handy an, das die alte schon gespeichert hat – auch wenn nur die
// Server-Adresse neu ist. Ein eigener kleiner Webserver liefert erst die gebaute App aus, dann dieselbe als neue Fassung.
// Aufruf: node test_fassung.js   (braucht app/www; die Adresse, die alle.py mitgibt, bleibt unbenutzt)
const { chromium, devices } = require("playwright");
const fs = require("fs");
const http = require("http");
const path = require("path");
const WWW = path.join(__dirname, "..", "www");
const AUSGABE = path.join(__dirname, "ausgabe");
fs.mkdirSync(AUSGABE, { recursive: true });
let schlecht = 0;
const pruefen = (ok, text) => { if (!ok) schlecht++; console.log((ok ? "OK      " : "FEHLER  ") + text); };

const ALT = fs.readFileSync(path.join(WWW, "app.js"), "utf8").match(/const VERSION = "([^"]+)"/)[1];
const NEU = ALT + "-neu";
const ADRESSE = "https://neuer-server.example";
const TYPEN = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".png": "image/png" };
const web = { neu: false, netz: true };
const dienst = http.createServer((frage, antwort) => {
  if (!web.netz) return frage.socket.destroy();
  const datei = path.join(WWW, decodeURIComponent(new URL(frage.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!datei.startsWith(WWW) || !fs.existsSync(datei)) { antwort.writeHead(404); return antwort.end(); }
  let inhalt = fs.readFileSync(datei);
  const typ = TYPEN[path.extname(datei)];
  if (web.neu && /text|manifest/.test(typ) && !datei.includes("verovio")) {
    inhalt = inhalt.toString("utf8").replaceAll(ALT, NEU).replace(/const VOREINGESTELLT = "[^"]*"/, `const VOREINGESTELLT = "${ADRESSE}"`);
  }
  antwort.writeHead(200, { "Content-Type": typ || "application/octet-stream", "Cache-Control": "max-age=600" });   // wie GitHub Pages
  antwort.end(inhalt);
});

(async () => {
  await new Promise((r) => dienst.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch();
  try {
    const k = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "allow" });
    const s = await k.newPage();
    s.setDefaultTimeout(15000);
    s.on("pageerror", (e) => { if (!/importScripts/.test(e.message)) pruefen(false, "JS-Fehler: " + e.message); });   // Pyodide fehlt hier
    await s.route(/cdn\.jsdelivr\.net/, (r) => r.abort());
    await s.clock.install();
    const stand = () => s.evaluate(async () => ({ version: VERSION, hinweis: !document.querySelector("#neue-fassung").classList.contains("versteckt"),
      caches: (await caches.keys()).filter((n) => !/pyodide-0\.27|verovio-6/.test(n)).sort().join(", ") }));
    const bis = (fn, wert) => s.waitForFunction(fn, wert, { polling: 100 });
    const zurueckInDieApp = () => s.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await s.goto(`http://127.0.0.1:${dienst.address().port}/`);
    await bis(() => navigator.serviceWorker.controller);
    let x = await stand();
    pruefen(x.version === ALT && !x.hinweis, "erster Besuch: App gespeichert, kein Hinweis");
    await s.evaluate(() => Promise.all(["noten-scanner-pyodide-0.1", "andere-app"].map((n) => caches.open(n))));
    await s.reload();
    await s.waitForTimeout(500);
    pruefen(!(await stand()).hinweis, "zweiter Besuch, nichts Neues: kein Hinweis");

    web.neu = true;
    await zurueckInDieApp();
    await s.waitForTimeout(500);
    pruefen(!(await stand()).hinweis, "gleich danach zurück in der App: noch keine Nachfrage beim Webserver");
    await s.clock.fastForward("01:01:00");
    await zurueckInDieApp();
    await bis(() => !document.querySelector("#neue-fassung").classList.contains("versteckt"));
    for (let i = 0; i < 50 && /pyodide/.test((await stand()).caches); i++) await new Promise((r) => setTimeout(r, 100));
    x = await stand();
    pruefen(x.version === ALT, "eine Stunde später: Hinweis auf die neue Fassung, die alte läuft weiter");
    pruefen(x.caches === `andere-app, noten-scanner-app-${NEU}`, "aufgeräumt: " + x.caches);
    await s.evaluate(() => scrollTo(0, 0));
    await s.screenshot({ path: path.join(AUSGABE, "80_neue_fassung.png") });

    web.netz = false;
    const antwort = await s.evaluate(async () => { const a = await fetch("worker.js?v=" + VERSION); return a.ok && (await a.text()).match(/const VERSION = "([^"]+)"/)[1]; });
    pruefen(antwort === NEU, "ohne Netz bekommt die noch offene alte Seite die neuere Datei statt eines Fehlers");
    await Promise.all([s.waitForEvent("load"), s.click("#knopf-neu-laden")]);
    x = await stand();
    pruefen(x.version === NEU && !x.hinweis, "„Jetzt laden“: neue Fassung läuft, auch ohne Netz");
    await s.click("#knopf-einstellungen");
    const adresse = await s.inputValue("#server-adresse");
    pruefen(adresse === ADRESSE, "neue Server-Adresse eingetragen: " + adresse);
  } catch (fehler) {
    pruefen(false, "ABBRUCH: " + fehler.message.split("\n")[0]);
  }
  await browser.close();
  dienst.close();
  process.exit(schlecht ? 1 : 0);
})();
