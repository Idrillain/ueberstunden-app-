# Überstunden-App

Private, lokal arbeitende PWA zur Erfassung von Überstunden.

## Enthaltene Funktionen

- Drei Kategorien:
  - Zusatz- und Vertretungsunterricht
  - Überstunden nach d1 (Konferenzen, PK, Gespräch, etc.)
  - Zusätzliche Pausenaufsicht
- Datum per Kalender oder manuell im Format `TT.MM.JJJJ`
- Vergangene und zukünftige Einträge
- Drittelstunden von 0,33 bis 10,00 für Kategorie 1 und 2
- Ganze Pausenaufsichten für Kategorie 3
- Bearbeiten und Löschen
- Monatsnavigation und getrennte Monats-Summen
- IndexedDB als Hauptspeicher
- Anforderung von persistentem Browser-Speicher
- Automatische lokale Sicherheitskopie im privaten App-Dateisystem (wenn unterstützt)
- JSON-Backup exportieren und importieren
- Einseitiges DIN-A4-PDF mit drei getrennten Tabellen und handschriftlichem Namensfeld
- Offline-Funktion über Service Worker
- Kein Tracking, keine Cloud, kein Benutzerkonto

## Wichtig: nicht einfach per Doppelklick als Datei verwenden

Die Kernfunktionen können teilweise auch lokal als Datei laufen. Für eine installierbare PWA, Offline-Cache und persistenten Speicher muss die App jedoch über **HTTPS** oder während der Entwicklung über `localhost` geöffnet werden.

### Lokal in VS Code testen

Am einfachsten mit einer lokalen Server-Erweiterung wie „Live Server“ oder einem anderen lokalen Webserver. Danach die angezeigte `http://localhost:...`-Adresse öffnen.

Falls Python installiert ist, geht im Projektordner auch:

```bash
python3 -m http.server 5500
```

Dann im Browser öffnen:

```text
http://localhost:5500
```

## An Kolleginnen und Kollegen verteilen

Die App benötigt **keinen eigenen Server mit Datenbank**. Es reicht statisches HTTPS-Hosting, z. B. GitHub Pages, Cloudflare Pages, Netlify oder vergleichbares Webhosting. Die Überstundendaten werden dabei nicht zum Hosting-Anbieter hochgeladen: Dort liegen nur die Programmdateien der App. Die Einträge bleiben im Browser des jeweiligen Geräts.

Nach dem Aufrufen der HTTPS-Adresse kann die App auf iPhone/Android zum Home-Bildschirm hinzugefügt werden.

## Datensicherheit

Die App versucht `navigator.storage.persist()` zu aktivieren. Wenn der Browser dies gewährt, werden die lokalen Daten nicht wegen normalem Speicherdruck automatisch entfernt. Bewusstes Löschen der Website-/App-Daten oder Verlust des Geräts kann lokale Daten trotzdem entfernen.

Darum gibt es zusätzlich:

1. automatische private lokale Sicherung (wenn OPFS unterstützt wird),
2. manuellen JSON-Export für Gerätewechsel und externe Sicherung.

## Migration vom bisherigen Prototyp

Beim ersten Start wird versucht, vorhandene Einträge aus dem bisherigen `localStorage`-Schlüssel `eintraege` nach IndexedDB zu übernehmen. Die alten `localStorage`-Daten werden dabei nicht gelöscht.
