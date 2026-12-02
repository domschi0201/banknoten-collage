# Banknoten-Collage

PWA fürs iPhone: Vorder- und Rückseite einer Banknote fotografieren, automatisch zuschneiden und gerade ausrichten, als Collage (1600 px breit, JPEG) speichern. Alles läuft lokal im Browser, es wird nichts hochgeladen.

Einstellungen (Hintergrundfarbe, Abstände, Schatten) stehen oben in `processing.js` im Objekt `COLLAGE`, der Zuschnitt-Rand in `CROP_MARGIN`.
Nach Änderungen die Cache-Version in `sw.js` erhöhen, damit installierte Apps das Update laden.
