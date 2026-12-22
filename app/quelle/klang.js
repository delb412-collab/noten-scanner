/* Noten-Scanner – Abspielen im Browser (Web Audio, ohne Klangdateien, funktioniert offline).
 * Ein einfacher Blechbläser-Klang: Sägezahn durch einen Tiefpass, der beim Anblasen aufgeht. */
"use strict";

class Spieler {
  constructor() {
    this.ctx = null;
    this.knoten = new Set();       // eingeplante und klingende Töne
    this.laeuft = false;
    this.rahmen = 0;
    this.wecker = 0;
    this.nullpunkt = 0;            // Uhrzeit (ctx.currentTime) von Sekunde 0 des Stücks
    this.lauf = 0;
    this._metronom = false;
  }

  /** Das Metronom läuft immer mit, nur sein Regler steht auf 0 – so lässt es sich mitten im Stück einschalten. */
  set metronom(an) {
    this._metronom = !!an;
    if (this.schlaeger) this.schlaeger.gain.value = an ? 1 : 0;
  }

  get metronom() { return this._metronom; }

  async vorbereiten() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.haupt = this.ctx.createGain();
      this.haupt.gain.value = 0.5;
      const komp = this.ctx.createDynamicsCompressor();
      this.haupt.connect(komp).connect(this.ctx.destination);
      this.schlaeger = this.ctx.createGain();
      this.schlaeger.gain.value = this._metronom ? 1 : 0;
      this.schlaeger.connect(this.haupt);
    }
    // iPhone: auch bei Stummschalter abspielen (wo vom Browser unterstützt)
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (_) { /* egal */ }
    // „suspended“ vor dem ersten Ton, „interrupted“ auf dem iPhone nach einem Anruf
    if (this.ctx.state !== "running") await this.ctx.resume();
  }

  _merken(quelle, ausgang) {
    this.knoten.add(quelle);
    quelle.onended = () => { this.knoten.delete(quelle); ausgang.disconnect(); };
  }

  ton(frequenz, start, dauer, lautstaerke = 0.22) {
    const c = this.ctx;
    const osc = c.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = frequenz;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 0.8;
    const huelle = c.createGain();
    const ende = start + Math.max(0.06, dauer * 0.95);
    filter.frequency.setValueAtTime(frequenz * 1.2, start);
    filter.frequency.linearRampToValueAtTime(Math.min(9000, frequenz * 7), start + 0.06);
    filter.frequency.setTargetAtTime(Math.min(6000, frequenz * 3.5), start + 0.06, 0.15);
    huelle.gain.setValueAtTime(0.0001, start);
    huelle.gain.linearRampToValueAtTime(lautstaerke, start + 0.025);
    huelle.gain.setTargetAtTime(lautstaerke * 0.75, start + 0.03, 0.12);
    huelle.gain.setTargetAtTime(0.0001, ende, 0.03);
    osc.connect(filter).connect(huelle).connect(this.haupt);
    osc.start(start);
    osc.stop(ende + 0.25);
    this._merken(osc, huelle);
  }

  /** Kurzes dumpfes Geräusch (Stampfen, Klatschen) statt eines Tons: gefiltertes Rauschen. */
  geraeusch(start, lautstaerke = 0.22) {
    const c = this.ctx;
    if (!this.rauschen) {
      const n = Math.floor(c.sampleRate * 0.25);
      this.rauschen = c.createBuffer(1, n, c.sampleRate);
      const d = this.rauschen.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n / 6));
    }
    const quelle = c.createBufferSource();
    quelle.buffer = this.rauschen;
    const filter = c.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 700;
    const huelle = c.createGain();
    huelle.gain.value = lautstaerke * 3;
    quelle.connect(filter).connect(huelle).connect(this.haupt);
    quelle.start(start);
    quelle.stop(start + 0.25);
    this._merken(quelle, huelle);
  }

  /** Metronomschlag: ein kurzes „Tock“, auf der Eins höher und lauter. */
  schlag(start, betont, ausgang) {
    const osc = this.ctx.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = betont ? 1760 : 1175;
    const huelle = this.ctx.createGain();
    huelle.gain.setValueAtTime(betont ? 0.7 : 0.4, start);
    huelle.gain.exponentialRampToValueAtTime(0.001, start + 0.06);
    osc.connect(huelle).connect(ausgang);
    osc.start(start);
    osc.stop(start + 0.08);
    this._merken(osc, huelle);
  }

  /** Stelle im Stück in Sekunden (während des Vorzählens noch vor dem Einsatz). */
  stelle() {
    return this.ctx ? this.ctx.currentTime - this.nullpunkt : 0;
  }

  /** Haltebögen: Die gebundene Note klingt weiter, statt neu angeblasen zu werden. Beginnt das Abspielen mitten im
   *  Bogen oder kommt sie nach einem Sprung woanders her, setzt sie selbst ein. klang: Dauer des ganzen Tons. */
  static binden(noten) {
    const toene = [];
    for (const x of noten) {
      const vor = x.bindung && toene.findLast((t) => t.letzte === x.bindung);
      if (vor && vor.midi === x.midi && Math.abs(vor.zeit + vor.klang - x.zeit) < 0.03) {
        Object.assign(vor, { klang: x.zeit + x.dauer - vor.zeit, letzte: x.note, kurz: 1 });
      } else toene.push({ ...x, klang: x.dauer, letzte: x.note });
    }
    return toene;
  }

  /** noten: [{zeit (s), dauer (s), midi, id, kurz?, lautstaerke?, geraeusch?, note?, bindung?, zu?}], beiNote(id, an) für
   *  die Markierung. kurz: Anteil der Dauer, der klingt (Staccato); lautstaerke: z. B. für Akzente; geraeusch: Kreuzkopf;
   *  bindung: Haltebogen von der Note mit diesem note; zu: Schlag, vor den dieser Vorschlag gehört.
   *  ab: Einsatz (s); schlaege: [{zeit, betont}] fürs Metronom; vorzaehlen: ebenso, mit Zeiten vor dem Einsatz.
   *  Geplant wird immer nur ein kurzes Stück voraus: Hunderte Töne auf einmal bringen ein Handy ins Stocken. */
  async spielen(noten, { beiNote, fertig, ab = 0, schlaege = [], vorzaehlen = [] } = {}) {
    this.stoppen();
    const lauf = this.lauf;
    this.laeuft = true;
    try {
      await this.vorbereiten();
    } catch (fehler) {
      if (this.lauf === lauf) this.stoppen();
      throw fehler;
    }
    if (this.lauf !== lauf) return;                       // inzwischen gestoppt oder neu gestartet
    const dabei = (x) => (x.zu ?? x.zeit) >= ab - 0.001;
    const gespielt = noten.filter(dabei);
    const plan = [...vorzaehlen.map((s) => ({ ...s, art: "vor" })), ...schlaege.filter(dabei).map((s) => ({ ...s, art: "schlag" })),
                  ...Spieler.binden(gespielt)].sort((a, b) => a.zeit - b.zeit);
    const einsatz = Math.min(ab, plan.length ? plan[0].zeit : ab);
    this.nullpunkt = this.ctx.currentTime + 0.15 - einsatz;
    let n = 0;
    const planen = () => {
      const bis = this.stelle() + Spieler.VORAUS;
      for (; n < plan.length && plan[n].zeit <= bis; n++) {
        const x = plan[n];
        const wann = Math.max(this.ctx.currentTime, this.nullpunkt + x.zeit);
        if (x.art) this.schlag(wann, x.betont, x.art === "vor" ? this.haupt : this.schlaeger);
        else if (x.geraeusch) this.geraeusch(wann, x.lautstaerke);
        else this.ton(440 * Math.pow(2, (x.midi - 69) / 12), wann, x.klang * (x.kurz || 1), x.lautstaerke);
      }
    };
    planen();
    this.wecker = setInterval(planen, 300);
    const ereignisse = [];
    for (const x of gespielt) {
      ereignisse.push({ t: x.zeit, id: x.id, an: true });
      ereignisse.push({ t: x.zeit + x.dauer * 0.95, id: x.id, an: false });
    }
    ereignisse.sort((a, b) => a.t - b.t || (a.an ? 1 : -1));
    const ende = gespielt.reduce((t, x) => Math.max(t, x.zeit + x.dauer), ab);
    let i = 0;
    const schritt = () => {
      if (this.lauf !== lauf) return;
      const jetzt = this.stelle();
      for (; i < ereignisse.length && ereignisse[i].t <= jetzt; i++) if (beiNote) beiNote(ereignisse[i].id, ereignisse[i].an);
      if (jetzt > ende + 0.2) {
        this.stoppen();
        if (fertig) fertig();
        return;
      }
      this.rahmen = requestAnimationFrame(schritt);
    };
    this.rahmen = requestAnimationFrame(schritt);
  }

  stoppen() {
    this.laeuft = false;
    this.lauf++;
    cancelAnimationFrame(this.rahmen);
    clearInterval(this.wecker);
    for (const k of this.knoten) {
      try { k.stop(); } catch (_) { /* schon beendet */ }
    }
    this.knoten.clear();
  }
}
Spieler.VORAUS = 2.5;              // Sekunden – mehr als die eine Sekunde, auf die Browser Zeitgeber im Hintergrund drosseln
