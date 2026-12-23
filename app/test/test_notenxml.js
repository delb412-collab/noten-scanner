// Tests für notenxml.js und instrumente.js im Browser. Aufruf: node test_notenxml.js
const { chromium } = require("playwright");
const path = require("path");

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list>
<part id="P1">
<measure number="1"><attributes><divisions>2</divisions><key><fifths>-1</fifths></key><time><beats>2</beats><beat-type>4</beat-type></time>
<clef><sign>G</sign><line>2</line></clef></attributes>
<note><pitch><step>E</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><voice>1</voice></note>
<note><pitch><step>F</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><voice>1</voice></note>
<note><pitch><step>G</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><voice>1</voice></note>
<note><pitch><step>A</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><voice>1</voice></note>
</measure>
<measure number="2">
<note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice></note>
<note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice></note>
<note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><type>quarter</type><voice>1</voice></note>
</measure>
<measure number="3">
<note><pitch><step>C</step><octave>5</octave></pitch><duration>3</duration><type>quarter</type><dot/><voice>1</voice></note>
<note><pitch><step>D</step><octave>5</octave></pitch><duration>1</duration><type>eighth</type><voice>1</voice></note>
</measure>
</part></score-partwise>`;

(async () => {
  const browser = await chromium.launch();
  const ergebnis = [];
  try {
    const s = await browser.newPage();
    await s.setContent("<html><body></body></html>");
    await s.addScriptTag({ path: path.join(__dirname, "..", "quelle", "notenxml.js") });
    await s.addScriptTag({ path: path.join(__dirname, "..", "quelle", "instrumente.js") });
    const r = await s.evaluate((xml) => {
      const pr = [];
      const gleich = (a, b, text) => pr.push([JSON.stringify(a) === JSON.stringify(b), `${text}: ${JSON.stringify(a)}${JSON.stringify(a) === JSON.stringify(b) ? "" : " (erwartet " + JSON.stringify(b) + ")"}`]);
      const I = Instrumente, N = NotenXML;
      gleich([[4, 7], [-1, -2], [3, 5], [-8, -14], [2, 3], [0, 0], [-5, -9], [-12, -21], [7, 12], [-4, -7]].map(([a, b]) => I.intervallText(a, b)),
             ["P5", "-M2", "P4", "-M9", "m3", "", "-M6", "-M13", "P8", "-P5"], "Intervalle");
      gleich([I.umschreiben("b", "es").text, I.umschreiben("b", "c").text, I.umschreiben("b", "f").text,
              I.umschreiben("b-tief", "c-bass").text, I.umschreiben("es", "b").text, I.umschreiben("b", "b", 1).text],
             ["P5", "-M2", "P4", "-M9", "-P5", "P8"], "Umschreiben B→Es, B→C, B→F, Tenorhorn→Posaune, Es→B, B 8va");
      gleich([N.tonname("B", -1, 4), N.tonname("F", 1, 5), N.tonname("C", 0, 3), N.tonname("A", 0, 2), N.tonname("E", -1, 4),
              N.tonname("B", 0, 4), N.tonname("A", -1, 5), N.tonname("G", 0, 1)],
             ["b'", "fis''", "c", "A", "es'", "h'", "as''", "G,"], "Deutsche Tonnamen");
      const doc = N.laden(xml);
      gleich(N.noten(N.takt(doc, 1)).map((n) => n.dauer), [48, 48, 48, 48], "Dauern auf 96 je Viertel umgerechnet");
      gleich([N.pruefen(doc, 1).ok, N.pruefen(doc, 2).ok, N.pruefen(doc, 2).text, N.pruefen(doc, 3).ok],
             [true, false, "Zu lang um eine Viertel (2/4-Takt)", true], "Taktprüfung");
      // Falsch geordnete Datei (Stimme hinter dem Notenwert, Schlüssel vor der Tonart): Nach dem Laden stimmt die Reihenfolge
      const folge = (el) => Array.from(el.children).map((k) => k.tagName).join(" ");
      const schief = N.laden('<score-partwise><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><attributes><clef><sign>G</sign><line>2</line></clef>' +
        '<key><fifths>0</fifths></key><time><beats>1</beats><beat-type>4</beat-type></time></attributes><note><notations/><beam number="1">begin</beam><beam number="2">begin</beam><type>16th</type><staff>1</staff>' +
        '<voice>1</voice><tie type="stop"/><tie type="start"/><duration>1</duration><pitch><step>F</step><octave>4</octave></pitch><chord/></note></measure></part></score-partwise>');
      const [vorn, dahinter] = schief.querySelectorAll("attributes"), einzige = schief.querySelector("note");
      gleich([folge(vorn), folge(dahinter), folge(einzige), Array.from(einzige.querySelectorAll("tie")).map((t) => t.getAttribute("type")), Array.from(einzige.querySelectorAll("beam")).map((t) => t.getAttribute("number"))],
             ["divisions", "key time clef", "chord pitch duration tie tie voice type staff beam beam notations", ["stop", "start"], ["1", "2"]], "Reihenfolge nach dem MusicXML-Schema");
      N.taktartSetzen(schief, 1, { beats: 2, beatType: 2, symbol: "cut" });
      gleich([folge(vorn), folge(dahinter)], ["divisions", "key time clef"], "Neue Taktart steht wieder an ihrem Platz");
      N.balkenSetzen(doc);
      const balken = (m) => N.noten(N.takt(doc, m)).map((n) => Array.from(n.el.querySelectorAll("beam")).map((b) => b.getAttribute("number") + ":" + b.textContent).join(","));
      gleich(balken(1), ["1:begin", "1:end", "1:begin", "1:end"], "Achtel im 2/4-Takt je Viertel gebalkt");
      // Takt 2 reparieren: letzte Note löschen
      const t2 = N.noten(N.takt(doc, 2));
      N.loeschen(t2[2].el);
      gleich(N.pruefen(doc, 2).ok, true, "Nach Löschen passt Takt 2");
      // Notenwert ändern: Viertel -> Achtel + Punkt und Triole
      const t3 = N.noten(N.takt(doc, 3));
      N.notenwertSetzen(t3[0].el, "eighth", 1, false);
      N.notenwertSetzen(t3[1].el, "16th", 0, false);
      N.balkenTakt(N.takt(doc, 3), N.zustandBei(doc, 3));
      gleich(N.noten(N.takt(doc, 3)).map((n) => [n.typ, n.punkte, n.dauer]), [["eighth", 1, 72], ["16th", 0, 24]], "Punktierte Achtel + Sechzehntel");
      gleich(balken(3), ["1:begin", "1:end,2:backward hook"], "Balken mit Sechzehntel-Fähnchen");
      gleich(N.pruefen(doc, 3).text, "Auftakt bzw. Teiltakt (2/4)", "Letzter Takt darf kürzer sein (Ergänzung zum Auftakt)");
      N.loeschen(N.noten(N.takt(doc, 2))[1].el);
      gleich(N.pruefen(doc, 2).text, "Zu kurz um eine Viertel (2/4-Takt)", "Takt in der Mitte zu kurz");
      N.einfuegenNach(N.noten(N.takt(doc, 2))[0].el);
      N.notenwertSetzen(t3[0].el, "eighth", 0, true);
      gleich(N.info(t3[0].el).dauer, 32, "Triolenachtel = 32");
      // Tonhöhe: E5 einen Schritt hoch in F-Dur -> F5; h -> b nach Tonart
      const e5 = N.noten(N.takt(doc, 1))[0];
      N.stufe(e5.el, 1, -1);
      const f5 = N.info(e5.el);
      N.stufe(e5.el, 1, -1);
      N.stufe(e5.el, 1, -1);
      N.stufe(e5.el, 1, -1);
      const b5 = N.info(e5.el);
      gleich([f5.schritt + f5.oktave, b5.schritt + b5.alter + "/" + b5.oktave], ["F5", "B-1/5"], "Stufen hoch, Vorzeichen nach Tonart (F-Dur: b)");
      N.vorzeichen(e5.el, 0);
      gleich(N.info(e5.el).alter, 0, "Auflösungszeichen");
      // Pause und zurück
      N.pauseUmschalten(e5.el);
      const p = N.info(e5.el);
      const danach = N.info(N.noten(N.takt(doc, 1)).find((x) => !x.pause).el);           // die erste Note des Stücks: Es gibt keine davor
      N.pauseUmschalten(e5.el);
      gleich([p.pause, N.info(e5.el).schritt + N.info(e5.el).oktave], [true, danach.schritt + danach.oktave], "Note -> Pause -> Note (Höhe wie die nächste)");
      // Einfügen
      const anzahl = N.noten(N.takt(doc, 1)).length;
      N.einfuegenNach(e5.el);
      gleich(N.noten(N.takt(doc, 1)).length, anzahl + 1, "Note einfügen");
      // Schlüssel und Titel
      const kopie = doc.cloneNode(true);
      N.schluesselSetzen(kopie, "F", 4);
      N.titelSetzen(kopie, "Marsch", "Tuba");
      gleich([kopie.querySelector("clef sign").textContent, N.titelLesen(kopie), kopie.querySelector("part-name").textContent],
             ["F", "Marsch", "Tuba"], "Schlüssel und Titel");
      // Text hin und zurück
      const wieder = N.laden(N.alsText(doc));
      gleich(N.noten(N.takt(wieder, 1)).length, anzahl + 1, "Speichern und wieder laden");

      // ---------- Sichtbare Vorzeichen (homr schreibt nur <alter>, Verovio braucht <accidental>) ----------
      const V = (inhalt, fifths = 0, extra = "") => N.laden(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list>
<part id="P1"><measure number="1"${extra}><attributes><divisions>1</divisions><key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${inhalt}</measure>
<measure number="2"><note><pitch><step>F</step><octave>4</octave><alter>1</alter></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`);
      const n = (s, o, a) => `<note><pitch><step>${s}</step><octave>${o}</octave>${a !== undefined ? `<alter>${a}</alter>` : ""}</pitch><duration>1</duration><type>quarter</type></note>`;
      const zeichen = (d) => N.takte(d).map((m) => N.noten(m).map((x) => (x.el.querySelector("accidental") || { textContent: "-" }).textContent));
      let d1 = V(n("F", 4, 1) + n("F", 4, 1) + n("F", 4) + n("F", 5, 1));
      gleich(d1.querySelector("pitch").firstElementChild.nextElementSibling.tagName, "alter", "Reihenfolge step, alter, octave hergestellt");
      N.vorzeichenSetzen(d1);
      gleich(zeichen(d1), [["sharp", "-", "natural", "sharp"], ["sharp"]], "Vorzeichen gelten bis Taktende, je Oktave, neuer Takt neu");
      let d2 = V(n("F", 4, 1) + n("B", 4, -1) + n("B", 4) + n("C", 5), 1);
      N.vorzeichenSetzen(d2);
      gleich(zeichen(d2)[0], ["-", "flat", "natural", "-"], "G-Dur: Fis ohne Zeichen, B mit b, danach H mit Auflösung");
      // Stufe: Vorzeichen, das im Takt schon gilt, wird übernommen
      let d3 = V(n("F", 4, 1) + n("G", 4) + n("A", 4) + n("B", 4));
      const t3b = N.noten(N.takt(d3, 1));
      N.stufe(t3b[1].el, -1, 0);
      gleich(N.info(t3b[1].el).alter, 1, "G eine Stufe tiefer nach Fis im selben Takt -> Fis");
      N.stufe(t3b[2].el, -1, 0);
      N.stufe(t3b[2].el, -1, 0);
      gleich([N.info(t3b[2].el).schritt, N.info(t3b[2].el).alter], ["F", 1], "auch zwei Stufen tiefer -> Fis");
      // Taktprüfung: Auftakt (implicit) darf kürzer sein, mittendrin nicht
      let d4 = V(n("C", 5) + n("D", 5), 0, ' implicit="yes"');
      gleich(N.pruefen(d4, 1).ok, true, "Auftakt (implicit) darf kürzer sein");
      // Ganztaktpause -> Note bekommt einen Notenwert
      let d5 = N.laden(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${n("C", 5)}${n("D", 5)}${n("E", 5)}${n("F", 5)}</measure>
<measure number="2"><note><rest measure="yes"/><duration>4</duration></note></measure></part></score-partwise>`);
      const p5 = N.noten(N.takt(d5, 2))[0];
      gleich([p5.ganztakt, N.beschriftung(p5).wert], [true, "Takt"], "Ganztaktpause erkannt und beschriftet");
      N.pauseUmschalten(p5.el);
      gleich([N.info(p5.el).typ, N.info(p5.el).dauer], ["whole", 384], "Ganztaktpause -> Ganze Note");

      // ---------- Faulenzer (Taktwiederholung) ----------
      const F = N.laden(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${n("C", 5)}${n("D", 5)}${n("E", 5)}${n("F", 5)}</measure>
<measure number="2"><attributes><measure-style><measure-repeat type="start" slashes="1">1</measure-repeat></measure-style></attributes>${n("C", 5)}${n("D", 5)}${n("E", 5)}${n("F", 5)}</measure>
<measure number="3">${n("C", 5)}${n("D", 5)}${n("E", 5)}${n("F", 5)}</measure>
<measure number="4"><attributes><measure-style><measure-repeat type="stop"/></measure-style></attributes>${n("G", 5)}${n("G", 5)}${n("G", 5)}${n("G", 5)}</measure></part></score-partwise>`);
      gleich([1, 2, 3, 4].map((t) => N.faulenzer(F, t)), [null, "1", "2", null], "Faulenzer-Takte erkannt (auch der zweite in Folge)");
      gleich(N.pruefen(F, 2).text, "Faulenzer – wie Takt 1", "Taktprüfung meldet den Faulenzer");
      N.stufe(N.noten(N.takt(F, 1))[0].el, 1, 0);       // Vortakt ändern: C5 -> D5
      N.faulenzerAktualisieren(F);
      gleich([2, 3].map((t) => N.noten(N.takt(F, t))[0].schritt), ["D", "D"], "Wiederholungen folgen dem geänderten Vortakt");
      gleich(N.faulenzerAufloesen(F, 3), true, "Faulenzer im geänderten Takt aufgelöst");
      gleich([N.faulenzer(F, 2), N.faulenzer(F, 3), F.querySelectorAll("measure-repeat").length], [null, null, 0],
             "danach keine Taktwiederholung mehr, Noten bleiben");
      gleich(N.noten(N.takt(F, 3)).length, 4, "ausgeschriebene Noten vorhanden");

      // Artikulationen von Hand
      const A = N.laden(xml);
      const a0 = N.noten(N.takt(A, 2))[0].el;
      gleich([N.artikulationUmschalten(a0, "staccato"), N.artikulationen(a0)], [true, ["staccato"]], "Staccato gesetzt");
      gleich(N.artikulationUmschalten(a0, "tenuto"), true, "Tenuto dazu (Portato erlaubt)");
      gleich(N.artikulationen(a0), ["staccato", "tenuto"], "Staccato und Tenuto zusammen");
      N.artikulationUmschalten(a0, "staccatissimo");
      gleich(N.artikulationen(a0), ["tenuto", "staccatissimo"], "Keil ersetzt den Punkt");
      N.artikulationUmschalten(a0, "accent"); N.artikulationUmschalten(a0, "strong-accent");
      gleich(N.artikulationen(a0), ["tenuto", "strong-accent", "staccatissimo"], "Marcato ersetzt den Akzent");
      N.artikulationUmschalten(a0, "fermata");
      gleich(a0.querySelector("notations > fermata") !== null && a0.querySelector("articulations > fermata") === null, true,
             "Fermate direkt in <notations>");
      gleich(N.beschriftung(N.info(a0)).zeichen, "– ^ ▾ 𝄐", "Zeichen im Notenknopf");
      for (const x of ["tenuto", "strong-accent", "staccatissimo", "fermata"]) N.artikulationUmschalten(a0, x);
      gleich([N.artikulationen(a0), a0.querySelector("notations") === null], [[], true], "alles wieder aus, <notations> entfernt");
      const kinderVor = Array.from(a0.children).map((k) => k.tagName);
      N.artikulationUmschalten(a0, "accent");
      const reihe = Array.from(a0.children).map((k) => k.tagName);
      gleich(reihe.indexOf("notations") > reihe.indexOf("type") && reihe.length === kinderVor.length + 1, true,
             "<notations> an der richtigen Stelle (" + reihe.join(",") + ")");
      N.pauseUmschalten(a0);
      gleich(N.artikulationen(a0), [], "Pause statt Note: Akzent entfernt");
      gleich([N.artikulationUmschalten(a0, "staccato"), N.artikulationUmschalten(a0, "fermata"), N.artikulationen(a0)],
             [false, true, ["fermata"]], "Pause: nur Fermate möglich");
      gleich(N.laden(N.alsText(A)).querySelectorAll("fermata").length, 1, "Text hin und zurück");

      {
      // Ganze Takte: einfügen, löschen, Länge einer Mehrtaktpause
      const gz = (s_, o) => `<note><pitch><step>${s_}</step><octave>${o}</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note>`;
      const gp = '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
      const T = () => N.laden(`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><key><fifths>-1</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${gz("C", 5)}</measure>
<measure number="2"><barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline><attributes><key><fifths>2</fifths></key><measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>${gp}</measure>
<measure number="3">${gp}</measure>
<measure number="4">${gp}<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline></measure>
<measure number="5"><print new-system="yes"/>${gz("D", 5)}</measure>
<measure number="6">${gz("E", 5)}<barline location="right"><bar-style>light-heavy</bar-style></barline></measure>
</part></score-partwise>`);
      const nummern = (d) => N.takte(d).map((m) => m.getAttribute("number")).join(",");
      const striche = (d) => N.takte(d).map((m) => Array.from(m.querySelectorAll("barline")).map((b) =>
        b.getAttribute("location")[0] + (b.querySelector("repeat") ? (b.querySelector("repeat").getAttribute("direction") === "forward" ? "|:" : ":|") : "") +
        (b.querySelector("bar-style") ? "" : "") ).join("")).join(";");
      let D = T();
      gleich([N.taktBlock(D, 3), N.pausenLaenge(D, 2), N.pausenLaenge(D, 5)], [{ start: 1, ende: 3 }, 3, 0], "Mehrtaktpause ist ein Block");
      let erg = N.taktEinfuegenNach(D, 2);
      gleich([erg.nr, nummern(D), erg.karte.get(5), erg.karte.get(4)], [5, "1,2,3,4,5,6,7", 6, 4],
             "Takt hinter der Mehrtaktpause eingefügt, Folgetakte rücken eine Nummer weiter");
      gleich([N.noten(N.takt(D, 5))[0].ganztakt, striche(D).split(";")[3]], [true, "r:|"], "neuer Takt ist eine Ganztaktpause, Wiederholungsende bleibt vor ihm");
      D = T(); erg = N.taktEinfuegenNach(D, 6);
      gleich([erg.nr, striche(D).split(";")[5], striche(D).split(";")[6]], [7, "", "r"], "am Ende eingefügt: Schlussstrich wandert an den neuen letzten Takt");
      D = T(); erg = N.taktLoeschen(D, 3);
      gleich([nummern(D), erg.nr, erg.karte.get(5), N.noten(N.takt(D, 2))[0].schritt], ["1,2,3", 2, 2, "D"], "Mehrtaktpause als Ganzes gelöscht");
      gleich([N.zustandBei(D, 2).fifths, striche(D), N.takt(D, 2).querySelector("print") !== null], [2, ";;r", true],
             "Tonart und Zeilenumbruch des gelöschten Blocks bleiben; die Wiederholung, die nur aus ihm bestand, entfällt");
      D = T(); N.takt(D, 4).querySelector("barline").remove(); N.taktLoeschen(D, 2);
      gleich(striche(D), ";l|:;r", "Wiederholungsanfang des gelöschten Blocks wandert an den Folgetakt");
      D = T(); erg = N.taktLoeschen(D, 1);
      gleich([nummern(D), N.zustandBei(D, 1).fifths, N.takt(D, 1).querySelector("attributes > clef") !== null, N.takt(D, 1).querySelector("attributes > time") !== null],
             ["1,2,3,4,5", 2, true, true], "ersten Takt gelöscht: Schlüssel und Taktart wandern weiter, eigene Tonart des Folgetakts bleibt");
      D = T(); erg = N.mehrtaktpauseSetzen(D, 2, 5);
      gleich([nummern(D), N.pausenLaenge(D, 2), erg.karte.get(5), striche(D).split(";")[5], striche(D).split(";")[3]], ["1,2,3,4,5,6,7,8", 5, 7, "r:|", ""],
             "Mehrtaktpause verlängert: Wiederholungsende am neuen letzten Pausentakt");
      erg = N.mehrtaktpauseSetzen(D, 2, 1);
      gleich([nummern(D), N.pausenLaenge(D, 2), D.querySelectorAll("multiple-rest").length, striche(D).split(";")[1]], ["1,2,3,4", 1, 0, "l|:r:|"],
             "auf einen Takt gekürzt: keine Mehrtaktpause mehr, beide Zeichen am selben Takt");
      erg = N.mehrtaktpauseSetzen(D, 2, 2);
      gleich([nummern(D), N.pausenLaenge(D, 2), D.querySelector("multiple-rest").textContent], ["1,2,3,4,5", 2, "2"], "aus einer Ganztaktpause wird wieder eine Mehrtaktpause");
      gleich(N.mehrtaktpauseSetzen(D, 1, 3), null, "Takt mit Noten: keine Pausenlänge");
      gleich(N.taktLoeschen(N.laden(`<score-partwise><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1"><measure number="1">${gp}</measure></part></score-partwise>`), 1), null,
             "der letzte Takt lässt sich nicht löschen");
      // Anzeige: Volta-Ende am Ende einer Mehrtaktpause wandert für Verovio an den ersten Takt
      const V = N.laden(`<score-partwise><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">
<measure number="1"><barline location="left"><ending number="1" type="start"/></barline><attributes><divisions>1</divisions><measure-style><multiple-rest>3</multiple-rest></measure-style></attributes>${gp}</measure>
<measure number="2">${gp}</measure>
<measure number="3">${gp}<barline location="right"><ending number="1" type="stop"/><repeat direction="backward"/></barline></measure>
<measure number="4"><barline location="left"><ending number="2" type="start"/></barline>${gz("C", 5)}</measure></part></score-partwise>`);
      const A2 = N.fuerVerovio(V);
      gleich([A2 !== V, N.takt(A2, 1).querySelectorAll('barline[location="right"] > ending').length, N.takt(A2, 3).querySelectorAll("ending").length,
              N.takt(A2, 3).querySelectorAll("repeat").length, N.takt(V, 3).querySelectorAll("ending").length], [true, 1, 0, 1, 1],
             "Anzeige-Kopie: Volta-Ende am ersten Takt, Wiederholung bleibt, Original unverändert");
      const ohneName = T(); ohneName.querySelector("part-name").textContent = "";
      gleich(N.fuerVerovio(ohneName) === ohneName, true, "ohne solche Stelle keine Kopie");
      // Name der Stimme: als Zeile unter dem Titel statt als Beschriftung neben der ersten Zeile
      const S = T(); N.titelSetzen(S, "Marsch", "1. Trompete in B");
      const A4 = N.fuerVerovio(S);
      gleich([A4 !== S, A4.querySelector("work > work-number").textContent, A4.querySelector("work").firstElementChild.tagName,
              A4.querySelector("part-name").getAttribute("print-object"), S.querySelector("work-number"), S.querySelector("part-name").getAttribute("print-object"),
              N.fuerVerovio(A4) === A4],
             [true, "1. Trompete in B", "work-number", "no", null, null, true],
             "Anzeige-Kopie: Stimme als Untertitel, Beschriftung der Zeile aus; Original unverändert");
      gleich([N.fuerVerovio(S, "für Es-Stimme").querySelector("work-number").textContent, N.fuerVerovio(ohneName, "für Es-Stimme").querySelector("work-number").textContent],
             ["1. Trompete in B – für Es-Stimme", "für Es-Stimme"], "umgeschriebenes Blatt: sagt, für wen es ist");
      // Komponist
      const kopf = (d) => Array.from(d.documentElement.children).map((x) => x.tagName + (x.tagName === "identification" ? `(${Array.from(x.children).map((c) => c.tagName + ":" + c.textContent)})` : "")).join(" ");
      N.titelSetzen(S, "Marsch", "Tuba", "Karel Vacek");
      const mit = kopf(S);
      N.titelSetzen(S, "Marsch", "Tuba", "K. Vacek & Co.");
      const anders = kopf(S), wieder = kopf(N.laden(N.alsText(S)));
      N.titelSetzen(S, "Marsch", "Tuba", "");
      gleich([mit.startsWith("work identification(creator:Karel Vacek"), anders.startsWith("work identification(creator:K. Vacek & Co."), anders === wieder, /creator/.test(kopf(S))],
             [true, true, true, false], "Komponist steht an der vorgesehenen Stelle, lässt sich ändern und entfernen");
      // Texte und Studierzeichen
      const wort = (t, art = "words") => `<direction placement="above"><direction-type><${art}>${t}</${art}></direction-type></direction>`;
      const X = N.laden(`<score-partwise><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">
<measure number="1"><attributes><divisions>1</divisions><measure-style><multiple-rest>2</multiple-rest></measure-style></attributes>${wort("Lento")}${gp}</measure>
<measure number="2">${wort("B", "rehearsal")}${gp}</measure>
<measure number="3"><direction><direction-type><dynamics><f/></dynamics></direction-type></direction>${gz("C", 5)}<note><chord/><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note></measure></part></score-partwise>`);
      gleich(N.texte(X, 2).map((t) => t.text + (t.zeichen ? "*" : "")), ["Lento", "B*"], "Texte einer Mehrtaktpause: alle Takte des Blocks, Studierzeichen erkannt");
      gleich(N.texte(X, 3).map((t) => [t.text, t.dynamik, t.note]), [["f", true, 1]], "Lautstärke in der Liste, mit der Note, ab der sie gilt");
      const A3 = N.fuerVerovio(X);
      gleich([A3 !== X, Array.from(N.takt(A3, 1).children).map((k) => k.tagName).join(" "), N.takt(A3, 2).querySelector("direction") === null,
              N.takt(X, 2).querySelector("direction") !== null, N.fuerVerovio(A3) === A3],
             [true, "direction direction attributes note", true, true, true],
             "Anzeige-Kopie: Texte der Mehrtaktpause stehen vor der Pausen-Angabe, Original unverändert");
      const Me = T(); Me.querySelector("part-name").textContent = "";
      N.textEinfuegen(Me, 1, "Allegro = 126", null);
      const A5 = N.fuerVerovio(Me);
      gleich([A5.querySelector("words").textContent, Me.querySelector("words").textContent, N.fuerVerovio(A5) === A5], ["Allegro\u00a0", "Allegro", true],
             "Anzeige-Kopie: Abstand zwischen „Allegro“ und der Metronomnote, Original unverändert");
      const akkordton = N.takt(X, 3).querySelectorAll("note")[1];
      N.textEinfuegen(X, 3, "  Trio ", akkordton);
      N.textEinfuegen(X, 3, "dolce", null);
      N.textEinfuegen(X, 3, "12", null);
      gleich(Array.from(N.takt(X, 3).children).map((k) => k.tagName + (k.querySelector("words, rehearsal") ? ":" + k.querySelector("words, rehearsal").textContent : "")).join(" "),
             "direction direction:Trio direction:dolce direction:12 note note", "Text steht vor der Hauptnote, auch wenn ein Akkordton gewählt war");
      N.textEntfernen(N.texte(X, 3)[0].el);
      gleich(N.texte(X, 3).some((t) => t.dynamik), false, "Lautstärke gelöscht");
      gleich(N.texte(X, 3).map((t) => [t.text, t.zeichen, t.el.querySelector("words") ? t.el.querySelector("words").getAttribute("font-weight") || t.el.querySelector("words").getAttribute("font-style") : "Rahmen"].join("/")),
             ["Trio/false/bold", "dolce/false/italic", "12/true/Rahmen"], "großer Anfang fett, kleiner kursiv, Zahl als Studierzeichen");
      N.textEntfernen(N.texte(X, 3)[1].el);
      gleich([N.texte(X, 3).map((t) => t.text).join(","), N.textEinfuegen(X, 3, "   ", null), N.textEinfuegen(X, 99, "x", null)], ["Trio,12", null, null],
             "Text entfernt; leerer Text und unbekannter Takt werden abgelehnt");
      gleich(["A", "B2", "17", "AB", "Trio", "a", "1234", "A."].map(N.istStudierzeichen), [true, true, true, true, false, false, false, false], "was als Studierzeichen gilt");
      }
      {
      // ---------- Abspielfolge: Wiederholungen, Volten, Sprünge ----------
      const gz = (s) => `<note><pitch><step>${s}</step><octave>5</octave></pitch><duration>4</duration><type>whole</type><voice>1</voice></note>`;
      const gp = '<note><rest measure="yes"/><duration>4</duration><voice>1</voice></note>';
      const VOR = '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>';
      const ZUR = (mal) => `<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"${mal ? ` times="${mal}"` : ""}/></barline>`;
      const V = (nr, art, ort, wdh) => `<barline location="${ort}"><ending number="${nr}" type="${art}"/>${wdh ? '<repeat direction="backward"/>' : ""}</barline>`;
      const R = (inhalt, klang) => `<direction placement="above"><direction-type>${inhalt}</direction-type><sound ${klang}/></direction>`;
      const SEGNO = R("<segno/>", 'segno="segno"'), CODA = R("<coda/>", 'coda="coda"'), ZUCODA = R("<coda/>", 'tocoda="coda"');
      const FINE = R("<words>Fine</words>", 'fine="yes"');
      const DC = (t = "D.C. al Fine") => R(`<words>${t}</words>`, 'dacapo="yes"'), DS = (t = "D.S. al Coda") => R(`<words>${t}</words>`, 'dalsegno="segno"');
      const T = "C";
      // jeder Eintrag ist der Inhalt eines Takts; @ = die Note, davor/danach Zeichen
      const stueck = (takte) => N.laden(`<score-partwise><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">${
        takte.map((t, i) => `<measure number="${i + 1}">${t.replace("@", gz(T))}</measure>`).join("")}</part></score-partwise>`);
      const folge = (takte) => N.ablauf(stueck(takte)).map((i) => i + 1).join(" ");
      gleich(folge([VOR + "@", "@" + ZUR(), "@"]), "1 2 1 2 3", "Wiederholung mit Anfangszeichen");
      gleich(folge(["@", "@" + ZUR(), "@"]), "1 2 1 2 3", "Wiederholung ohne Anfangszeichen: zurück zum Stückanfang");
      gleich(folge([VOR + "@", "@" + ZUR(3), "@"]), "1 2 1 2 1 2 3", "dreimal spielen (times=3)");
      gleich(folge([VOR + "@", V(1, "start", "left") + "@" + V(1, "stop", "right", true), V(2, "start", "left") + "@" + V(2, "discontinue", "right"), "@"]),
             "1 2 1 3 4", "Volten: beim zweiten Mal die zweite Klammer");
      gleich(folge([VOR + "@", V("1, 2", "start", "left") + "@" + V("1, 2", "stop", "right", true).replace("<repeat", '<repeat times="3"'), V(3, "start", "left") + "@" + V(3, "discontinue", "right"), "@"]),
             "1 2 1 2 1 3 4", "Klammer „1, 2“ und Klammer 3");
      gleich(folge([VOR + "@", V(1, "start", "left") + "@" + V(1, "stop", "right", true), V(2, "start", "left") + "@" + V(2, "discontinue", "right"), "@", "@" + ZUR(), "@"]),
             "1 2 1 3 4 5 4 5 6", "zweites Wiederholungsende ohne Anfang: zurück hinter die zweite Klammer");
      gleich(folge([VOR + "@", "@" + ZUR() + FINE, "@", "@" + DC()]), "1 2 1 2 3 4 1 2", "D.C. al Fine: nach dem Sprung ohne Wiederholung bis Fine");
      gleich(folge([VOR + "@", "@" + ZUR() + FINE, "@", "@" + DC("D.C. al Fine mit Wiederholung")]), "1 2 1 2 3 4 1 2 1 2", "D.C. al Fine mit Wiederholung");
      const volten = [VOR + "@", V(1, "start", "left") + "@" + V(1, "stop", "right", true), V(2, "start", "left") + "@" + FINE + V(2, "discontinue", "right"), "@", "@"];
      gleich(folge([...volten.slice(0, 4), "@" + DC()]), "1 2 1 3 4 5 1 3", "D.C. mit Volten: nach dem Sprung gleich die zweite Klammer");
      gleich(folge([...volten.slice(0, 4), "@" + DC("D.C. al Fine con rep.")]), "1 2 1 3 4 5 1 2 1 3", "D.C. con rep.: Volten wie beim ersten Mal");
      const coda = (text) => ["@", SEGNO + "@", VOR + "@", V(1, "start", "left") + "@" + V(1, "stop", "right", true),
                              V(2, "start", "left") + "@" + V(2, "discontinue", "right") + ZUCODA, "@" + DS(text), CODA + "@", "@"];
      gleich(folge(coda("D.S. al Coda")), "1 2 3 4 3 5 6 2 3 5 7 8", "D.S. al Coda: vom Segno bis zum Coda-Kopf, dann zur Coda");
      gleich(folge(coda("D.S. al Coda mit Wiederholung")), "1 2 3 4 3 5 6 2 3 4 3 5 7 8", "D.S. al Coda mit Wiederholung");
      gleich(folge(["@", SEGNO + "@", "@" + FINE, "@", "@" + DS("D.S. al Fine")]), "1 2 3 4 5 2 3", "D.S. al Fine");
      gleich(folge(["@", "@" + FINE, "@" + DC(), "@", "@"]), "1 2 3 1 2 4 5", "Trio hinter dem D.C.: nach dem Fine geht es dort weiter");
      gleich(folge(["@", "@" + FINE, VOR + "@" + ZUR() + DC(), VOR + "@", "@" + ZUR()]), "1 2 3 3 1 2 4 5 4 5", "… und im Trio gelten Wiederholungen wieder");
      gleich(folge(["@", "@" + FINE, "@", "@" + DS("D.S. al Fine")]), "1 2 3 4", "D.S. ohne Segno: kein Sprung, Fine gilt nicht");
      gleich(folge(["@", "@" + FINE, "@"]), "1 2 3", "Fine ohne Sprung wird überspielt");
      gleich(folge(["@", "@" + ZUCODA, "@", CODA + "@"]), "1 2 3 4", "Coda-Kopf ohne Sprung wird überspielt");
      gleich(folge([SEGNO + "@", "@" + DS("D.S. al Fine") + FINE, SEGNO + "@", "@" + FINE, "@" + DS("D.S. al Fine")]), "1 2 1 2 3 4 5 3 4",
             "zwei Stücke auf einer Seite: D.S. springt zum nächstgelegenen Segno davor");
      gleich(folge(["@", "@" + DC("D.C."), "@"]), "1 2 1 2 3", "D.C. ohne Fine: einmal von vorn, dann weiter");
      const P2 = stueck([VOR + `<attributes><measure-style><multiple-rest>2</multiple-rest></measure-style></attributes>${gp}`, gp + ZUR(), "@"]);
      gleich([N.spielBloecke(P2).map((b) => `${b.nr}-${b.bis}`).join(" "), N.ablauf(P2).join(" ")], ["1-2 3-3", "0 0 1"],
             "Mehrtaktpause ist ein Block; das Wiederholungsende an ihrem letzten Takt zählt");
      gleich(N.ablaufText(stueck(coda("D.S. al Coda"))), "1–4 · 3 · 5–6 · 2–3 · 5 · 7–8", "Abspielfolge zum Nachlesen");
      gleich(N.ablauf(stueck([VOR + "@" + ZUR(), VOR + "@" + ZUR() + DC("D.C."), "@"])).length < 60, true, "keine Endlosschleife");
      // Sprungtexte von Hand: Bedeutung erkannt, am Taktende, rechtsbündig
      gleich(["Fine", "D.C. al Fine (o.W.)", "D.S. al Coda", "zur Coda", "Coda", "(bei Gesang 2 x D.S.)", "vor Fine rit.", "Trio"].map(N.sprungArt),
             ["fine", "dacapo", "dalsegno", "zurCoda", "coda", "", "", ""], "Bedeutung von Sprungtexten");
      const S = stueck(["@", "@", "@"]);
      N.textEinfuegen(S, 2, "D.S. al Fine", N.takt(S, 2).querySelector("note"));
      N.zeichenEinfuegen(S, 1, "segno");
      N.zeichenEinfuegen(S, 3, "zurCoda");
      const reihe = (nr) => Array.from(N.takt(S, nr).children).map((k) => k.tagName + (k.querySelector("sound") ? ":" + k.querySelector("sound").getAttributeNames()[0] : "")).join(" ");
      gleich([reihe(1), reihe(2), reihe(3), N.takt(S, 2).querySelector("words").getAttribute("halign")],
             ["attributes direction:segno note", "note direction:dalsegno", "note direction:tocoda", "right"], "Ziele am Taktanfang, Absprünge am Taktende");
      gleich(N.texte(S, 3).map((t) => t.text + "/" + t.sprung), ["⊕ zur Coda/zurCoda"], "Coda-Kopf in der Textliste");
      const A = stueck(["@", "@" + '<direction><direction-type><words>Fine</words></direction-type></direction>', "@" + '<direction><direction-type><words>D.C. al Fine</words></direction-type></direction>']);
      gleich([N.spruengeAuszeichnen(A), N.ablaufText(A)], [2, "1–3 · 1–2"], "ältere Datei: Sprungtexte ohne Abspiel-Angabe werden ausgezeichnet");
      // ---------- Gabeln ----------
      const K = (art, nr = 1) => `<direction placement="below"><direction-type><wedge type="${art}" number="${nr}"/></direction-type></direction>`;
      const G = stueck([K("crescendo") + "@", "@" + K("stop"), K("diminuendo", 2) + "@" + K("stop", 2), "@"]);
      gleich([N.texte(G, 1).map((t) => `${t.text}/${t.gabel}/${t.bis}`), N.texte(G, 3).map((t) => `${t.text}/${t.bis}`), N.texte(G, 2).length],
             [["< Crescendo/crescendo/2"], ["> Decrescendo/3"], 0], "Gabeln in der Textliste (nur ihr Anfang, mit dem Takt ihres Endes)");
      N.textEntfernen(N.texte(G, 1)[0].el);
      gleich([G.getElementsByTagName("wedge").length, N.texte(G, 3).length], [2, 1], "Löschen nimmt Anfang und Ende der Gabel weg, die andere bleibt");
      const neu = N.gabelEinfuegen(G, 4, "crescendo", null);
      const reiheG = (nr) => Array.from(N.takt(G, nr).children).map((k) => k.tagName === "direction" ? k.querySelector("wedge").getAttribute("type") + k.querySelector("wedge").getAttribute("number") : k.tagName).join(" ");
      gleich([reiheG(4), N.texte(G, 4)[0].bis, N.gabelVerlaengern(neu)], ["crescendo1 note stop1", 4, false], "neue Gabel über den Takt; nach dem letzten Takt geht es nicht weiter");
      const H = stueck(["@", "@", "@"]);
      const h1 = N.gabelEinfuegen(H, 1, "crescendo", null);
      N.gabelEinfuegen(H, 1, "diminuendo", null);              // überschneidet sich: bekommt eine andere Nummer
      gleich([Array.from(N.takt(H, 1).querySelectorAll("wedge")).map((w) => w.getAttribute("type") + w.getAttribute("number")).join(" "),
              N.gabelVerlaengern(h1), N.texte(H, 1).map((t) => t.bis).join(",")],
             ["crescendo1 diminuendo2 stop1 stop2", true, "2,1"], "überschneidende Gabeln bekommen verschiedene Nummern; verlängern rückt das richtige Ende");
      // Lautstärke: p, Crescendo über Takt 2 bis zum f in Takt 3, dort sfz-Akzent
      const DY = (z) => `<direction placement="below"><direction-type><dynamics><${z}/></dynamics></direction-type></direction>`;
      const L = stueck([DY("p") + "@", K("crescendo") + "@" + K("stop"), DY("f") + DY("sfz") + "@", K("diminuendo") + "@" + K("stop")]);
      const ang = N.lautstaerkeAngaben(L);
      gleich(ang.map((l) => l.map((e) => `${e.art}@${e.t}`).join(" ")), ["stufe@0", "cresc@0 ende@4", "stufe@0 akzent@0", "dim@0 ende@4"],
             "Dynamik und Gabeln mit ihrer Zeit im Takt (Viertel)");
      const pegel = N.pegelVerlauf(ang, [4, 4, 4, 4]);
      const r2 = (x) => Math.round(x * 100) / 100;
      gleich([pegel(0, 0), pegel(1, 0), pegel(1, 2), pegel(2, 0), pegel(2, 1), pegel(3, 0), pegel(3, 2)].map(r2),
             [0.65, 0.65, 0.93, 1.68, 1.2, 1.2, 1.06], "Lautstärke: p, Crescendo bis f, Akzent nur auf der Note, Decrescendo ohne Ziel ein Drittel leiser");
      gleich(N.pegelVerlauf(N.lautstaerkeAngaben(stueck(["@", "@"])), [4, 4])(1, 2), 1, "ohne Angaben: gleich laut");
      // Lautstärke setzen
      gleich(["mf", "sfz", "p-f", " mf – ff ", "p/f", "F", "pf", "fp-f", "p-f-p", "fine", ""].map((t) => (N.dynamikLesen(t) || ["–"]).join("+")),
             ["mf", "sfz", "p+f", "mf+ff", "p+f", "–", "–", "–", "–", "–", "–"], "was als Lautstärke gilt (ein großes F ist ein Studierzeichen)");
      const D = stueck(["@", "@", "@"]);
      const m2 = N.takt(D, 2);
      const zweite = m2.querySelector("note").cloneNode(true);
      const vorschlag = N.laden(`<score-partwise><part><measure number="1"><note><grace/><pitch><step>B</step><octave>4</octave></pitch><type>eighth</type></note></measure></part></score-partwise>`).querySelector("note");
      m2.append(m2.ownerDocument.importNode(vorschlag, true), zweite);
      const reiheD = (nr) => Array.from(N.takt(D, nr).children).map((c) => c.tagName === "direction" ? c.querySelector("dynamics, words").textContent + Array.from(c.querySelectorAll("dynamics > *")).map((z) => z.tagName).join("+") : c.tagName + (c.querySelector("grace") ? "(Vorschlag)" : "")).join(" ");
      N.dynamikSetzen(D, 2, "p", m2.querySelector("note"));
      N.textEinfuegen(D, 2, "mf", zweite);
      const erst = reiheD(2);
      N.dynamikSetzen(D, 2, "p-f", m2.querySelectorAll("note")[1]);          // Vorschlag gewählt: gilt für die Note danach
      gleich([erst, reiheD(2)], ["p note note(Vorschlag) mf note", "p note note(Vorschlag) –p+other-dynamics+f note"], "Lautstärke setzen (auch eingetippt); die alte an derselben Note wird ersetzt");
      gleich([N.texte(D, 2).map((t) => `${t.text}/${t.note}`), N.dynamikBei(zweite).map((l) => l.text), N.beschriftung(N.noten(m2)[2]).zeichen], [["p/1", "p–f/2"], ["p–f"], "p–f"],
             "Liste, Note und Notenleiste zeigen sie");
      N.dynamikEntfernen(zweite);
      gleich([reiheD(2), N.dynamikSetzen(D, 9, "p", null), N.dynamikSetzen(D, 1, "laut", null)], ["p note note(Vorschlag) note", null, null], "gelöscht wird nur die an dieser Note; unbekannter Takt und Text: nichts");
      N.dynamikSetzen(D, 1, "ff", null);
      gleich(reiheD(1), "attributes ff note", "ohne gewählte Note: Taktanfang, hinter den Taktangaben");
      // „p–f“: erst p, bei der Wiederholung f – auch dahinter; „ff p“ nach einer Gabel: Gabel bis ff, dann p
      const PF = `<direction><direction-type><dynamics><p/><other-dynamics>–</other-dynamics><f/></dynamics></direction-type></direction>`;
      const FFP = `<direction><direction-type><dynamics><ff/><other-dynamics>\u2002</other-dynamics><p/></dynamics></direction-type></direction>`;
      const W = N.lautstaerkeAngaben(stueck([PF + "@", "@", "@", K("crescendo") + "@" + K("stop"), FFP + "@"]));
      const naechster = N.pegelAblauf(W, [4, 4, 4, 4, 4]);
      gleich([0, 1, 0, 1, 2, 3, 4].map((b) => naechster(b)).map((l) => `${r2(l(0))}-${r2(l(3.999))}`),
             ["0.65-0.65", "0.65-0.65", "1.2-1.2", "1.2-1.2", "1.2-1.2", "1.2-1.4", "0.65-0.65"], "„p–f“: beim ersten Mal p, bei der Wiederholung und danach f; Gabel bis zum ff, dann p");
      gleich(N.texte(stueck([FFP + "@"]), 1).map((t) => t.text), ["ff p"], "zwei Lautstärken an einer Note in der Liste");
      // dasselbe, wie der Server es schreibt: „ff“ rechtsbündig am Taktende, „p“ an der nächsten Note
      const ENDE = stueck([DY("mf") + K("crescendo") + "@" + K("stop") + DY("ff").replace("<dynamics>", '<dynamics halign="right">'), DY("p") + K("diminuendo") + "@" + K("stop")]);
      const pe = N.pegelAblauf(N.lautstaerkeAngaben(ENDE), [4, 4]);
      gleich([[0, 0], [0, 2], [0, 3.999], [1, 0]].map(([b, z]) => r2(pe(b)(z))), [1, 1.2, 1.4, 0.65], "Gabel bis zum „ff“ am Taktende, danach p");
      gleich(N.texte(ENDE, 1).map((t) => `${t.text}/${t.note}`), ["mf/1", "< Crescendo/undefined", "ff/0"], "das „ff“ steht in der Liste am Taktende");
      const ANDERS = stueck([DY("mf") + K("crescendo") + "@" + DY("ff") + K("stop"), DY("p") + K("diminuendo") + "@" + K("stop")]);
      const pa = N.pegelAblauf(N.lautstaerkeAngaben(ANDERS), [4, 4]);
      gleich([[0, 0], [0, 2], [0, 3.999], [1, 0]].map(([b, z]) => r2(pa(b)(z))), [1, 1.2, 1.4, 0.65], "ebenso, wenn das „ff“ vor dem Ende der Gabel steht");
      // Ein Wort daneben („sempre p“, „p cresc.“) gehört zur Lautstärke
      const WORT = `<direction><direction-type><dynamics><p/><other-dynamics>\u00a0cresc.</other-dynamics></dynamics></direction-type></direction>`;
      const B = stueck([WORT + "@", "@", "@"]);
      const teile = (nr) => N.dynamikBei(N.takt(B, nr).querySelector("note")).map((l) => [l.text, l.laut, l.davor, l.danach].join("|")).join(" / ");
      const vorherB = teile(1);
      N.dynamikSetzen(B, 1, "mf", N.takt(B, 1).querySelector("note"));
      N.textEinfuegen(B, 2, "sempre  p", null);
      N.textEinfuegen(B, 3, "poco f", null);
      gleich([vorherB, teile(1), teile(2), teile(3)], ["p cresc.|p||cresc.", "mf cresc.|mf||cresc.", "sempre p|p|sempre|", "poco f|f|poco|"],
             "Wort neben der Lautstärke: bleibt beim Ändern stehen, eingetippt wird beides ein Zeichen");
      gleich(N.lautstaerkeAngaben(B).map((l) => l.map((e) => `${e.art}${e.stufe}`).join()), ["stufe1", "stufe0.65", "stufe1.2"], "gespielt wird die Lautstärke daneben");
      N.dynamikSetzen(B, 1, "p–f", N.takt(B, 1).querySelector("note"));
      gleich([teile(1), N.lautstaerkeAngaben(B)[0].map((e) => e.folge)], ["p–f cresc.|p–f||cresc.", [[0.65, 1.2]]], "„p–f“ mit Wort: erst p, dann f");
      N.dynamikEntfernen(N.takt(B, 1).querySelector("note"));
      const alsText = (t) => { const X = stueck(["@"]); N.textEinfuegen(X, 1, t, null); return X.querySelector("words, dynamics").tagName; };
      gleich([teile(1), ...["a tempo", "Trio f", "dolce", "p 3", "f"].map(alsText)], ["", "words", "words", "words", "words", "dynamics"], "gewöhnlicher Text bleibt Text");
      }
      // ---------- Gabeln, Wiederholungstakte, Bögen und Schlüssel beim Umbauen von Takten ----------
      {
      const note = (ton, { typ = "quarter", d = 1, mehr = "", vor = "", tie = "" } = {}) => `<note>${vor}<pitch><step>${ton[0]}</step><octave>${ton[1]}</octave></pitch>${vor ? "" : `<duration>${d}</duration>`}${tie}<voice>1</voice><type>${typ}</type>${mehr ? `<notations>${mehr}</notations>` : ""}</note>`;
      const keil = (art) => `<direction><direction-type><wedge type="${art}" number="1"/></direction-type></direction>`;
      const wort = (w) => `<direction><direction-type><words>${w}</words></direction-type></direction>`;
      const wdh = (art) => `<attributes><measure-style><measure-repeat type="${art}">1</measure-repeat></measure-style></attributes>`;
      const stueck = (takte) => N.laden(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>T</part-name></score-part></part-list><part id="P1">${takte.map((t, i) =>
        `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>"}${t}</measure>`).join("")}</part></score-partwise>`);
      /* Takte als Text: Töne, < Beginn und ! Ende einer Gabel, "Text", % Beginn und %! Ende der Wiederholung, ( ) Bindebogen */
      const lies = (d) => N.takte(d).map((m) => Array.from(m.children).map((k) => {
        const w = k.querySelector("wedge"), r = k.querySelector("measure-repeat");
        if (k.tagName === "attributes") return r ? (r.getAttribute("type") === "start" ? "%" : "%!") : "";
        if (k.tagName === "direction") return w ? (w.getAttribute("type") === "stop" ? "!" : "<") : `"${k.textContent}"`;
        if (k.tagName !== "note") return "";
        const b = (art) => k.querySelector(`slur[type="${art}"]`);
        return (b("stop") ? ")" : "") + (k.querySelector("grace") ? "*" : "") + (k.querySelector("rest") ? "–" : k.querySelector("step").textContent + k.querySelector("octave").textContent) + (b("start") ? "(" : "");
      }).filter(Boolean).join(" ")).join(" | ");
      const el = (d, nr, i) => N.noten(N.takt(d, nr))[i].el;
      const G = () => stueck([note("C5") + keil("crescendo") + note("D5"), note("E5") + note("F5"), note("G5") + keil("stop") + note("A5")]);
      const weg = (nr) => { const d = G(); N.taktLoeschen(d, nr); N.gabelnRichten(d); return lies(d); };
      gleich([weg(1), weg(2), weg(3)], ["< E5 F5 | G5 ! A5", "C5 < D5 | G5 ! A5", "C5 < D5 | E5 F5 !"], "Takt mit einer halben Gabel gelöscht: Sie beginnt danach bzw. endet davor");
      const leer = stueck([keil("crescendo") + note("C5") + keil("stop") + note("D5"), note("E5") + keil("stop")]);
      el(leer, 1, 0).remove();
      N.gabelnRichten(leer);
      gleich(lies(leer), "D5 | E5", "Gabel ohne Note darüber und einzelnes Ende verschwinden");
      const T = stueck([keil("crescendo") + note("C5") + keil("stop") + wort("solo") + note("D5"), note("E5") + note("F5")]);
      const zwei = N.taktTeilen(T, 1, el(T, 1, 1)).nr;
      const geteilt = lies(T);
      N.taktVerbinden(T, 1);
      gleich([zwei, geteilt, lies(T)], [2, '< C5 ! | "solo" D5 | E5 F5', '< C5 ! "solo" D5 | E5 F5'], "Takt teilen: Der Text geht mit seiner Note, das Gabelende bleibt; verbinden macht es rückgängig");
      // Wiederholungstakte (%)
      const F = () => stueck([note("C5") + note("D5"), wdh("start") + note("C5") + wort("cresc.") + note("D5"), wdh("stop") + note("E5") + note("F5"), note("G5") + note("A5")]);
      const f1 = F();
      N.taktLoeschen(f1, 3);
      N.stufe(el(f1, 1, 0), 1, 0);
      N.faulenzerAktualisieren(f1);
      gleich(lies(f1), '% D5 "cresc." D5 | %! G5 A5'.replace("%", "D5 D5 | %"), "Takt hinter einem Wiederholungstakt gelöscht: Der nächste wird keiner, der Text im Wiederholungstakt bleibt an seiner Note");
      const f2 = F();
      N.einfuegenNach(el(f2, 1, 1));
      N.faulenzerAktualisieren(f2);
      const mehr = lies(f2);
      N.loeschen(el(f2, 1, 2));
      N.loeschen(el(f2, 1, 1));
      N.faulenzerAktualisieren(f2);
      gleich([mehr, lies(f2)], ['C5 D5 D5 | % C5 "cresc." D5 D5 | %! E5 F5 | G5 A5', 'C5 | % C5 "cresc." | %! E5 F5 | G5 A5'], "Wiederholungstakt folgt auch, wenn der Takt davor mehr oder weniger Noten bekommt");
      // Bindebogen: über Vorschlag und Taktstrich, nie bis zu einer Pause; verschwindet, wenn nur eine Note bleibt
      const B = stueck([note("C5") + note("D5"), note("B4", { typ: "eighth", vor: "<grace/>" }) + note("E5") + note("F5"), "<note><rest/><duration>2</duration><voice>1</voice><type>half</type></note>"]);
      const stand = [];
      N.bindebogenUmschalten(B, el(B, 1, 1));
      stand.push(lies(B));
      N.bindebogenLaenge(B, el(B, 1, 1), 1);
      const b = N.boegenBei(B, el(B, 2, 1)).binden;
      stand.push(lies(B), [b.noten, b.von, b.bis, b.kuerzer, b.laenger]);
      N.taktLoeschen(B, 2);
      N.boegenRichten(B);
      stand.push(lies(B));
      gleich(stand, ["C5 D5( | *B4 )E5 F5 | –", "C5 D5( | *B4 E5 )F5 | –", [3, 1, 2, true, false], "C5 D5 | –"], "Bindebogen über den Vorschlag im nächsten Takt, länger, Takt mit seinem Ende gelöscht");
      // Schlüssel: gilt bis zum nächsten; „wie davor“ nimmt ihn wieder weg
      const S = stueck([note("C5") + note("E5"), note("G5") + note("A5"), "<attributes><clef><sign>F</sign><line>4</line></clef></attributes>" + note("C3") + note("E3"), note("G3") + note("A3")]);
      const vorher = lies(S), a = N.angabenBei(S, 2);
      N.schluesselAendern(S, 2, "F4");
      const nachher = lies(S), c = N.angabenBei(S, 3);
      N.schluesselAendern(S, 2, null);
      gleich([[a.gilt.schluessel, a.neuerSchluessel, a.schluesselBis], nachher, [c.vorher.schluessel, c.gilt.schluessel, c.schluesselBis], lies(S) === vorher, N.schluesselAendern(S, 2, null)],
             [["G2", false, 2], "C5 E5 | B3 C4 | C3 E3 | G3 A3", ["F4", "F4", 4], true, false], "Schlüssel für einen Abschnitt: Noten behalten ihre Linien, danach unverändert; zurück ist alles wie vorher");
      // Vorschlag: keine eigene Dauer, auch nach einem neuen Notenwert
      const V = stueck([note("C5") + note("D5") + note("E5")]);
      N.vorschlagUmschalten(V, el(V, 1, 0));
      N.notenwertSetzen(el(V, 1, 0), "16th", 1, true);
      gleich([lies(V), N.pruefen(V, 1).ok, !!el(V, 1, 0).querySelector("duration, dot, time-modification"), N.boegenBei(V, el(V, 1, 2)).vorschlagGeht], ["*C5 D5 E5", true, false, false],
             "Vorschlag zählt im Takt nicht mit; die letzte Note kann keiner sein");
      N.loeschen(el(V, 1, 2));
      N.loeschen(el(V, 1, 1));
      gleich([lies(V), N.pruefen(V, 1).ok], ["*C5", true], "Nur noch ein Vorschlag: im einzigen Takt des Stücks ein Teiltakt");
      // Letzte Note gelöscht: Ganztaktpause; „+ Note“ macht daraus eine Viertel, so hoch wie die letzte Note davor
      const L = stueck([note("C5") + note("D5"), "<attributes><key><fifths>-2</fifths></key></attributes>" + note("B4", { typ: "half", d: 2 }), note("G5", { typ: "eighth", vor: "<grace/>" }), note("E5") + note("F5")]);
      N.loeschen(el(L, 2, 0));
      const leerer = N.noten(N.takt(L, 2))[0];
      const eins = [leerer.ganztakt, leerer.dauer, N.pruefen(L, 2).text, N.pruefen(L, 3).text];
      const erste = N.einfuegenNach(leerer.el), zweite = N.einfuegenNach(erste);
      gleich([eins, erste === leerer.el, zweite === erste, lies(L).split(" | ")[1], N.pruefen(L, 2).ok], [[true, 192, "Ganztaktpause", "Zu kurz um eine Halbe (2/4-Takt)"], true, false, "D5 D5", true],
             "Einzige Note gelöscht: Ganztaktpause; „+ Note“ füllt den Takt mit Vierteln in der Lage davor");
      const hoehe = (schluessel, tonart, rest) => { const X = stueck([`<attributes><key><fifths>${tonart}</fifths></key><clef><sign>${schluessel[0]}</sign><line>${schluessel[1]}</line></clef></attributes>` + '<note><rest measure="yes"/><duration>2</duration><voice>1</voice></note>', ...rest]);
        N.pauseUmschalten(el(X, 1, 0)); const i = N.noten(N.takt(X, 1))[0]; return `${i.schritt}${i.oktave}${{ 1: "#", "-1": "b" }[i.alter] || ""} ${i.typ}`; };
      gleich([hoehe("G2", -2, []), hoehe("F4", 0, []), hoehe("F4", 2, []), hoehe("C4", 3, []), hoehe("F4", 1, [note("F2") + note("G2")])], ["B4b half", "D3 half", "D3 half", "A3 half", "F2# half"],
             "Erste Note im leeren Stück: Mittellinie des Schlüssels, Vorzeichen nach der Tonart; sonst wie die nächste Note");
      // Akkord: Notenwert, Pause und Zeichen gelten für alle Töne, gleich welcher gewählt ist
      const dazu = (ton) => note(ton).replace("<note>", "<note><chord/>");
      const akkord = () => stueck([note("C5", { mehr: "<fermata/>" }) + dazu("E5") + dazu("G5") + note("D5")]);
      const K = akkord();
      N.notenwertSetzen(el(K, 1, 1), "eighth", 1, false);
      gleich(N.noten(N.takt(K, 1)).map((x) => `${x.schritt} ${x.typ} ${x.punkte} ${x.dauer}`), ["C eighth 1 72", "E eighth 1 72", "G eighth 1 72", "D quarter 0 96"], "Notenwert am mittleren Akkordton: der ganze Akkord");
      const an = N.artikulationUmschalten(el(K, 1, 2), "accent"), haupt = N.artikulationen(el(K, 1, 0)), aus = N.artikulationUmschalten(el(K, 1, 1), "accent");
      gleich([an, haupt, aus, N.artikulationen(el(K, 1, 0))], [true, ["accent", "fermata"], false, ["fermata"]], "Artikulation am Akkordton steht an der Hauptnote und geht von jedem Ton aus wieder weg");
      N.artikulationUmschalten(el(K, 1, 0), "accent");
      const dahinter = N.einfuegenNach(el(K, 1, 1));
      gleich([N.noten(N.takt(K, 1)).findIndex((x) => x.el === dahinter), N.artikulationen(dahinter)], [3, []], "„+ Note“ am Akkordton: neue Note hinter dem Akkord");
      gleich(N.artikulationen(N.einfuegenNach(el(K, 1, 0))), ["accent"], "„+ Note“ übernimmt die Artikulation, nicht die Fermate");
      N.loeschen(el(K, 1, 0));
      gleich([N.noten(N.takt(K, 1)).slice(0, 2).map((x) => [x.schritt, x.akkord]), N.artikulationen(el(K, 1, 0))], [[["E", false], ["G", true]], ["accent", "fermata"]], "Hauptnote gelöscht: Der nächste Ton bekommt ihre Zeichen");
      const Q = akkord();
      N.kreuzUmschalten(el(Q, 1, 0));
      const stille = N.pauseUmschalten(el(Q, 1, 2));
      gleich([N.noten(N.takt(Q, 1)).map((x) => [x.pause, x.akkord, x.kreuz]), stille === el(Q, 1, 0), N.artikulationen(stille)], [[[true, false, false], [false, false, false]], true, ["fermata"]],
             "Pause am letzten Akkordton: aus dem ganzen Akkord wird eine Pause, ohne Kreuzkopf");
      }
      return pr;
    }, XML);
    for (const [ok, text] of r) ergebnis.push((ok ? "OK    " : "FEHLER") + "  " + text);
  } catch (fehler) {
    ergebnis.push("ABBRUCH: " + fehler.message);
  } finally {
    await browser.close();
    console.log(ergebnis.join("\n"));
    if (!ergebnis.length || ergebnis.some((z) => /^(FEHLER|JS-FEHLER|ABBRUCH)/.test(z))) process.exitCode = 1;
  }
})();
