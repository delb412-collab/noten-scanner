# Notenleser (Versuchsstand)

Liest bereinigte Notenseiten und setzt sie neu (MusicXML + PDF). Baut auf
[homr](https://github.com/liebharc/homr) auf (Notenerkennung mit neuronalen Netzen, Lizenz AGPL-3.0)
und ergänzt eigene Prüfungen:

- Schlüssel am Zeilenanfang aus der Vorzeile übernehmen (statt erfundener Alt-/Tenorschlüssel)
- Taktprüfung: Geht ein Takt nicht auf, wird mit dem zweitwahrscheinlichsten Notenwert neu gelesen;
  Auftakte und ihre Ergänzungstakte werden erkannt; Sechzehntel/Achtel-Verwechslungen und
  fehlende Triolen werden über die Taktlänge korrigiert
- Taktwechsel: Die Soll-Länge gilt je Taktart-Abschnitt und wird von Zeile zu Zeile übernommen.
  Der erste Takt nach einer Taktangabe wird nie „repariert“ (z. B. ein einzelner 2/4-Takt im
  4/4-Stück); im MusicXML bekommt er seine eigene Taktart und der nächste Takt wieder die alte
- Taktangaben am Bild (`taktart_bei`, `taktarten_bild`): homr liest nur den Nenner, schätzt den Zähler aus
  den Takten danach (hinter der Angabe stehen aber oft nur Pausen) und wirft „3/4 nach 4/4“ als
  Wiederholung weg. Zähler, Nenner, C und ¢ werden deshalb im Bild gelesen; Ziffern in zwei Fassungen
  (Notenlinien verschieden weit entfernt), und nur wo sich beide einig sind, gilt das Bild. Angaben
  mitten in der Zeile, die homr ganz übersieht (vor allem C und ¢), werden hinter dem Taktstrich gesucht
  (`taktart_nach`). Widersprechen mindestens drei gleich lange Takte, gelten die Takte, und der erste wird
  markiert. Auf gesetzten Prüfseiten (fünf Notenschriften, auch als nachgestelltes Handyfoto) 543 von 550
  Angaben richtig, zwei falsche als unsicher erkannt; 143 von 145 übersehenen gefunden, an 677 Taktstrichen
  ohne Angabe keine erfunden. Was im Bild nicht lesbar ist: „1/2“ wird zu 2/4, gleiche Länge wie früher zur
  früheren Schreibweise (2/2 nach 4/4 -> 4/4)
- Zeilenanfang (`taktart_am_anfang`, `zeilenanfang_bild`): Hinter dem Schlüssel wird ebenso nach einer Taktangabe
  gesucht. Folgt sie im Bild gleich auf den Schlüssel, gibt es dort keine Vorzeichen: Eine handschriftlich gesetzte
  „4/4“ hielt homr für zwei b, und die ganze Zeile stand in der falschen Tonart. Die erfundene Tonart fällt weg, samt
  der Vorzeichen, die homr passend dazu gelesen hat. Gemessen an rund 600 Zeilenanfängen (Violin- und Bassschlüssel):
  534 von 543 Taktangaben gefunden (jeweils auch mit ungenauer Lage), keine erfunden, keine echte Tonart übergangen
- Tonart ohne Vorzeichen (`tonart_ohne_vorzeichen`): Steht am Zeilenanfang hinter dem Schlüssel nichts, obwohl
  der Druck die Tonart sonst in jeder Zeile wiederholt, gilt ab hier C-Dur (homr meldet das nicht zuverlässig)
- Taktstriche am Bild (`strichgruppen`): Doppel- und Schlussstriche werden am Bild bestimmt (in Fotos übersieht
  homr leicht den zweiten dünnen Strich). Ein Taktstrich reicht genau von der ersten bis zur fünften Linie, und
  rechts davon ist frei; an 840 Taktstrichen und 1470 Hälsen und Ziffern gemessen: 11 übersehen, keiner
  verwechselt. Was homr hinter dem letzten Strich einer Zeile als Note liest, obwohl dort nur Tonart und
  Taktart der nächsten Zeile stehen, fällt weg (`vorankuendigung_am_zeilenende`)
- Triolen: homrs eigene Regel (Triolen in jedem zu kurzen Takt entfernen) ist ersetzt – Triolen
  fallen nur weg, wenn der Takt danach genau die Länge seines Taktart-Abschnitts hat
- Neuer Teil mit Tonartwechsel mitten in der Zeile (Trio) wird erkannt
- Vorzeichen gelten bis zum Taktende (Prüfung mit den Alternativen des Decoders)
- Sichtbare Vorzeichen: homr schreibt nur die Tonhöhe (`<alter>`); ohne `<accidental>` zeichnet
  der Notensatz kein Vorzeichen. Sie werden nach Tonart und Taktregel eingetragen
- Pause mit Tonhöhe: homr macht daraus eine Note – hier bleibt es eine Pause
- Gegenprobe am Bild: Akkordnoten ohne Notenkopf (Hals, Tenutostrich, Dynamik) werden entfernt
- Zeilen mit vielen Mehrtaktpausen: Die dicken Balken verdecken die mittlere Notenlinie, die Zeile wurde
  ganz übersehen. Fehlt zwischen zwei und zwei Linien genau die mittlere, wird sie ergänzt
  (`notenscanner/linien.py`)
- Mehrtaktpausen am Bild (schon beim Lesen, damit die Taktprüfung davon weiß): moderner Balken
  mit Zahl darüber (auch „1“), Balken auf einer anderen Linie mit Zahl im System, alte
  Kirchenpausen-Blöcke mit Zahl darunter. Die Zahl im Bild gilt vor homrs Schätzung
- Faulenzer (Taktwiederholung): homr kennt dieses Zeichen nicht und liest dort Pausen, Unsinn, eine
  falsche Taktangabe oder lässt den Takt aus. Das Zeichen wird im Bild gesucht (Schrägstrich
  zwischen einem Punkt links oben und einem rechts unten; geprüft mit fünf Notenschriften und
  echten Vereinsnoten, auch nach simuliertem Handyfoto), homrs Lesung zwischen den Taktstrichen
  ersetzt und der Takt bekommt die Noten des Vortakts (Abspielen, Transponieren, andere
  Notenprogramme). Angezeigt wird er weiter als Faulenzer. Zweitakt-Faulenzer (auf dem
  Taktstrich) werden ausgeschrieben, weil der Notensatz sie aus MusicXML nicht richtig zeichnet
- Viertel- oder Achtelpause: Geht ein Takt um eine Achtel nicht auf, entscheidet die Höhe des
  Pausenzeichens im Bild (Viertelpause ≈ 3, Achtelpause ≈ 2 Linienabstände)
- Artikulationen (Staccato, Tenuto, Akzent, Marcato) am Bild (`bildpruefung.Zeichenfinder`): homr
  verwechselt oft Punkt und Strich, liest Punkte als Keil und übersieht Striche unter dem System
  sowie den Strich unter einem Akzent („≥“). Am Notenkopf (Lage aus homrs Notenkopf-Maske, damit
  kein Vorzeichen als Kopf gilt) wird ober- und unterhalb nach kleinen Zeichen gesucht und deren
  Form bestimmt; zusammengewachsene Zeichen werden zerlegt, ein an einer Notenlinie hängender
  Linienrest wird abgeschnitten. Zeigt das Bild ein Zeichen klar, entscheidet es; findet es
  nichts, bleibt homrs Lesart. Nicht gezählt werden: Zeichen auf der Halsseite (außer Akzenten),
  Stücke auf einer Notenlinie, Hilfslinien, Bogenenden, Punktreihen und Textpunkte („rit.“),
  der Punkt einer Fermate, die Zahl einer Triolenklammer. Den Keil entscheidet das Bild nicht
  (alte Drucke haben echte Keile, Fotos lassen Punkte länglich aussehen); Fermaten bleiben bei homr
- Kreuz-Notenköpfe (Stampfen, Klatschen; `kreuzkopf_bei`): homr liest dort eine gewöhnliche Note.
  An jeder Note wird geprüft, ob im Bild ein Kreuz steht (Tinte auf beiden Diagonalen bis in die
  Ecken, leere Ränder, kein Nachbarkopf); dann bekommt sie die Kopfform `<notehead>x</notehead>`
- Notenlage: Wo eine Note im Bild steht, weiß homr nur ungefähr (Aufmerksamkeit des Decoders). Je
  Zeile werden die Noten den Köpfen der Notenkopf-Maske zugeordnet; alle Prüfungen am Bild werden
  dadurch genauer. Vor allem Noten auf der Mittellinie legt homr manchmal Takte zu weit nach links: Sie
  kommen erst zwischen ihre Nachbarn (`_in_reihe`; Pausen liegen genau und zählen mit) und dann an den
  nächsten Kopf. Auf sieben gesetzten Prüfseiten lagen bei homr 242 von 721 Noten mehr als einen
  Linienabstand daneben, danach keine
- Leeres Zeilenende (`leeres_zeilenende`): Laufen die Notenlinien hinter dem letzten Taktstrich leer
  weiter, erfindet homr dort manchmal eine Note, und alle folgenden Takte verrutschen um einen. Wo Bild
  und Notenkopf-Maske leer sind, fällt sie weg
- Wiederholungszeichen und Volta-Klammern am Bild (`wiederholungen_suchen`, `volten_suchen`): homr
  schreibt den Wiederholungsanfang an den rechten Rand eines eigenen Takts (der Notensatz zeigt
  dann ein Wiederholungsende), übersieht Zeichen und nummeriert Volten falsch. Gesucht wird der
  dicke Taktstrich mit zwei Punkten daneben (auch wenn die Punkte am Strich kleben oder auf
  Linienresten sitzen) und die Klammerlinie mit Haken über der Zeile; die Zahl liest die
  Texterkennung. Findet das Bild Zeichen einer Art, ersetzen sie homrs Lesart dieser Art. Fehlt
  im Druck der Anfang zu einem Wiederholungsende, wird er hinter der vorigen 2. Volte ergänzt
  (sonst spränge die Wiederholung an den Stückanfang)
- Schlussstrich: homr schreibt ihn als zwei dicke Striche, hier wird er dünn und dick wie im Druck. So gilt auch der
  kürzere Takt vor „Fine“ (im nächsten Teil folgt ein Auftakt) nicht als Fehler
- Textangaben, Studierzeichen und Kopf (`texte_lesen`, `angaben_lesen`, `studierzeichen_suchen`,
  `kopf_lesen`): Die Texterkennung (rapidocr) liest die Seite einmal. Texte über und unter den
  Zeilen („Trio“, „Fine“, „D.C. al Fine“, „dolce“, „Lento ≈ 62“ → „Lento (62)“) kommen als
  `<words>` an die Note, bei der sie stehen; eingerahmte Buchstaben oder Zahlen als `<rehearsal>`
  an ihren Taktstrich. Nicht übernommen werden Urheber- und Verlagszeilen, die Fußzeile (auch eine
  Überschrift wie „Anmerkung“ mit Fließtext darunter), Zahlen und einzelne Buchstaben. Der größte Text über den Noten ist der Titel, ein Text mit einem
  Instrumentennamen die Stimme; daraus wird die Stimmung fürs Transponieren abgeleitet
  (`ZUSTAND["kopf"]`, der Server gibt es als `vorschlag` weiter)
- Metronomangaben (`metronome_suchen`): Die Texterkennung liest aus „♩ = 126“ nur „= 126“ oder „J = 126“.
  Ausgangspunkt ist deshalb das „=“: links davon steht die Note. Ob Halbe, Viertel oder Achtel und ob
  punktiert, entscheidet das Bild (Kopf hohl oder voll, Fähnchen, Punkt), auch in Klammern. In die
  Noten kommt `<metronome>` mit `<sound tempo>`. Ist die Note nicht klar, gilt die Zählzeit der
  Taktart, und der Server markiert den Takt als unsicher
- Sprungzeichen (`segno_suchen`, `coda_suchen`, `sprung_art`): Coda-Kopf (dünn und fett), das alte
  Segno in der Zeile und das heutige darüber werden an ihrer Form gefunden. Sie und Texte wie „Fine“,
  „D.C. al Fine“, „zur Coda“ bekommen ihre Bedeutung fürs Abspielen (`<sound>`)
- Gabeln (`gabeln_suchen`): zwei dünne gerade Striche, die an einer Spitze zusammenlaufen, werden als
  `<wedge>` von der ersten bis zur letzten Note darüber gesetzt. Steht davor „mf“, beginnt die Gabel an
  der Note mit dem „mf“.
  Bricht eine Gabel am Zeilenende ab, fehlt der einen Hälfte die Spitze: Dann wird in der Nachbarzeile nach zwei
  Strichen gesucht, die sich öffnen oder schließen, ohne sich zu treffen (`_gabel_haelfte`). Beide Hälften werden
  eine Gabel
- Lautstärken (`dynamik_suchen`, `dynamik_nach_bild`, `dynamik_ordnen`): homr liest sie mit den Noten,
  verliert aber von „p–f“ oft ein Zeichen, liest „mf“ manchmal als „mf“ und „f“ und übersieht manche.
  Unter jeder Zeile werden deshalb die Zeichengruppen gesucht (ohne Gabeln und Notenhälse, die daran
  kleben) und einzeln gelesen. Enthält eine Lesart die andere („f“ in „mf“), zählt die längere, sonst das
  Bild; Fehlendes kommt nur dazu, wenn es sicher gelesen ist. Ein Wort daneben („sempre p“, „p cresc.“)
  steht im selben Zeichen, ebenso zwei Angaben vor derselben Note („ff p“) – der Notensatz druckte sie
  sonst übereinander. Endet am Taktstrich eine Gabel, kommt das „ff“ rechtsbündig ans Taktende und das
  „p“ an die nächste Note, wie im Druck
- Offene Bindebögen (`boegen_richten`): homr liest jede Zeile für sich; ein Bogen über den
  Zeilenwechsel verliert sein Ende, und der Notensatz zieht ihn dann bis zur nächsten losen
  Marke über die halbe Seite. Ein offener Bogen wird so lang wie die geschlossenen Bögen an
  gleicher Stelle in gleich gebauten Takten, sonst reicht er bis zur nächsten Note anderer Höhe;
  geht beides nicht, fällt die Marke weg. Das ist eine Schätzung: der Bogen kann kürzer sein
  als im Druck
- Auftakt am Anfang ist Takt 0, damit die Taktnummern zu den gedruckten passen
- Logo/Text nach dem Schlussstrich wird verworfen, leere Takte an Wiederholungen entfernt
- Balken nach Taktart, damit Hälse einer Gruppe in dieselbe Richtung zeigen (`neusatz.py`)
- Alle Prüfungen am Bild sind eine Zugabe: schlagen sie fehl (z. B. Texterkennung nicht
  verfügbar), läuft die Erkennung ohne sie weiter und vermerkt es im Protokoll
- `kerne.py` stellt die Rechen-Fäden auf die Kerne ein, die der Container wirklich bekommt: Sonst
  bremsen sie sich gegenseitig aus (gemessen 25 bis 37 statt 20 Sekunden je Seite)

Messung (`pruefstand.py`, Noten mit Tonhöhe, Vorzeichen und Wert; Faulenzer zählen als „simile“):
fünf Entwicklungsseiten 99,5 %, eine neue, nie zum Entwickeln benutzte Seite („Lummerland“) vorher
92,6 %, jetzt 99,3 %.

Artikulationen (Grundwahrheit mit `# Artikulationen erfasst`, Aufruf mit `artikulation`):
„How Deep“ (Entwicklung) homr 76,0 % → 100 % (96/96, 1 falsch dazu statt 6);
„Lummerland“ (Foto) homr 59,7 % (65 falsch dazu) → beim ersten Test 73,9 % → nach Anpassung an
Foto-Punkte (länglich, an der Linie hängend) 92,0 % (11 falsch dazu) → mit Punkten direkt am
Kopf und dicken Strichen 95,5 % (168/176, 5 falsch dazu). Auf den übrigen Seiten
wurde jede Änderung am Bild nachgeprüft (Tiroler: 35 Punkte statt Keil, 2 Striche statt Keil).

Wiederholungszeichen und Volta-Klammern (von Hand ausgezählt, vier Seiten mit Wiederholungen):
vorher 33 von 55 richtig, jetzt 55 von 55; dazu ein ergänzter Wiederholungsanfang (Mars, Takt 88),
der im Druck fehlt. Auf den zwei Seiten ohne Wiederholungen kein Fehlfund. Texte und
Studierzeichen: auf den vier Seiten mit Studierzeichen alle 20 gefunden (am Bild nachgezählt), auf
keiner Seite ein falsches; Titel und Stimme auf vier von sechs Seiten richtig, einmal mit Lesefehler
(„Madi“ statt „Madl“), einmal nichts (handbeschriftete Kopie). Die Textangaben (52 auf sechs Seiten)
sind nicht einzeln ausgezählt; beim Durchsehen fielen Lesefehler der Texterkennung auf („Stampfl“,
„preterablty“) und Stichnoten-Hinweise, die mitgelesen werden („Th., Hr.“). Offene Bindebögen: 10
geschlossen, 2 lose Marken entfernt.

Kreuz-Notenköpfe und Metronomangaben sind auf künstlich gesetzten Seiten ausgezählt, sauber und als
nachgestelltes Handyfoto: Kreuzköpfe 240 von 240 und 236 von 240 (fünf Notenschriften, keine
Fehlfunde), Metronomangaben 60 von 60 (Leipzig, Bravura, Petaluma). Bei kleinerem oder beschädigtem
Druck waren höchstens 3 von 60 Metronomangaben falsch, die übrigen richtig oder als unklar markiert.

Lautstärken: 143 von 144 richtig und keine falsche dazu (homr allein 90) auf sieben gesetzten Seiten
(Leipzig, Bravura, Petaluma, Gootville; fünf davon als nachgestelltes Handyfoto, 64 der 144 aus zwei
Seiten voller Paare wie „p–f“ und „mf–ff“). Auf sechs Seiten ohne Lautstärken findet die Suche keine.
Gabeln: 51 von 51 mit richtigem Anfang und Ende auf fünf dieser Seiten; dazu zwölf über den
Zeilenwechsel auf zwei weiteren (nachgestellte Handyfotos), alle richtig. Auf 34 Bildern ohne solche Gabeln
wird keine falsch verbunden. Die Regeln sind an diesen Seiten entstanden, eine unabhängige Prüfseite fehlt.

**Wichtig zur Einordnung:** Die Bild-Regeln für Artikulation, Wiederholungen, Volten, Texte und Bögen
sind an diesen sechs Seiten entwickelt und an denselben Seiten gemessen. Eine unabhängige
Prüfseite gibt es dafür nicht; auf anderen Notenschriften werden die Zahlen schlechter sein.
Kreuzköpfe, Sprungzeichen, Gabeln, Lautstärken und Metronomangaben sind an echten Seiten noch nicht
ausgezählt.

Wegen homr steht dieser Teil unter der **AGPL-3.0**.

Benötigt: Python ≥ 3.11, `pip install git+https://github.com/liebharc/homr onnxruntime music21 verovio cairosvg pypdf rapidocr`,
einmalig `homr --init` (lädt ca. 150 MB Modelle).

    python notenleser.py --ziel=ausgabe seite1.png seite2.png
    python neusatz.py ausgabe/seite1.musicxml "Titel" "Instrument" Titel.pdf
