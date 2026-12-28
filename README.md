# ReadLater

Ein Projekt zum Speichern und späteren Lesen von Artikeln. Besteht aus einem Server und einem Mozilla Firefox Addon.

## Beschreibung

ReadLater ermöglicht es, Artikel als ZIP-Dateien an einen lokalen Server zu senden, der diese entpackt und für das spätere Lesen bereitstellt. Das Mozilla Addon fängt Artikel ein und sendet sie an den Server.

An die Clients, die als eReader zum Einsatz kommen sollen keine besonderen Anforderungen gestellt werden. Daher soll auf Javascript verzichtet werden. Als Auflösung kann ungefähr von 520*690 Pixeln ausgegangen werden. Eine schwarz weiße Darstellung der Inhalte muss ausreichen.

### Komponenten

- **Server** (`Server/`): Express-basierter Server, der ZIP-Dateien empfängt, entpackt und in einem Content-Verzeichnis speichert
- **Mozilla Addon** (`MozillaAddon/`): Firefox-Erweiterung zum Erfassen und Senden von Artikeln an den Server, aktuell in einem Proof-of-Concept Stand

## Voraussetzungen

- Node.js >= 18.0.0
- npm

## Installation

```bash
cd Server
npm install
```

## Starten des Servers

Vorher `Server/.env.example` nach `Server/.env` kopieren und eigene Zugangsdaten setzen. Die npm-Befehle im Ordner `Server/` ausführen.

### Produktionsmodus

```bash
npm start
```

Der Server startet auf Port 3003 (oder dem in `PORT` Umgebungsvariable angegebenen Port) und gibt die lokale IP-Adresse aus.

### Entwicklungsmodus

```bash
npm run dev
```

Dies startet den Server mit automatischem Neuladen bei Änderungen an den Dateien (verwendet `--watch` Flag). Der Server wird automatisch neu gestartet, sobald Sie Änderungen am Code vornehmen.

## Tests

```bash
cd Server
npm ci
npm test
```

Die Tests starten den Server in einem temporären Ordner, deine Artikel bleiben unberührt. Auf GitHub laufen sie vor jedem Image-Build.

## Endpunkte

- **POST `/upload`**: Empfängt eine ZIP-Datei (entweder als multipart/form-data mit Feld `zip` oder als raw `application/zip` Body). Optional kann ein Titel als Query-Parameter angegeben werden: `?title=Meine_Seite`
- **GET `/health`**: Gesundheitscheck, gibt den aktuellen Status zurück
- **GET `/ereader/`**: E-Reader Oberflächenzugriff
- **GET `/content/<article-name>/`**: Direkter Zugriff auf entpackte Artikeldateien

## Konfiguration

Der Server erstellt automatisch folgende Verzeichnisse:
- `Server/uploads/` - Temporäre Uploads
- `Server/content/` - Entpackte Artikel

### Server-URL im Addon konfigurieren

Die URL für das Addon lautet: `http://<server-ip>:3003/upload`

Diese kann in den Addon-Einstellungen (options.html) konfiguriert werden.

## Addon vorbereiten

`Readability.js` liegt nicht im Repository. Nach dem Klonen einmal laden (benötigt `curl` und eine POSIX-Shell, unter Windows z. B. Git Bash):

```bash
sh MozillaAddon/fetch-deps.sh
```

Danach in Firefox `about:debugging` öffnen, "Dieser Firefox" wählen und über "Temporäres Add-on laden" die `MozillaAddon/manifest.json` auswählen. Das Addon ist ein Proof of Concept und wird derzeit nicht veröffentlicht.

### Fremdkomponente

- [Readability.js](https://github.com/mozilla/readability), Copyright (c) 2010 Arc90 Inc, Apache License 2.0 (Text: `MozillaAddon/LICENSE-Apache-2.0.txt`), unverändert übernommen.
- Der Stand ist in `fetch-deps.sh` auf einen Commit festgelegt. Für ein Update `COMMIT` anpassen (Dependabot erkennt ihn nicht).
- Wird das Addon doch weitergegeben, müssen Dateikopf und Lizenztext im Paket enthalten und Quelle samt Stand angegeben sein.

## Verwendung

1. Server starten: `npm run dev` (Entwicklung) oder `npm start` (Produktion)
2. Addon im Firefox Browser installieren
3. Addon-Einstellungen öffnen und die Server-URL konfigurieren
4. Artikel im Browser erfassen und an den Server senden
5. Artikel sind dann unter `http://<server-ip>:3003/ereader/` verfügbar

## Projektstruktur

```
ReadLater/
├── Server/
│   ├── server.js          # Hauptserver-Datei
│   ├── routes/            # Express-Routen
│   │   └── ereader.js     # E-Reader Routen
│   ├── package.json       # Node.js Abhängigkeiten
│   ├── content/           # Entpackte Artikel (automatisch erstellt)
│   └── uploads/           # Temporäre Uploads (automatisch erstellt)
└── MozillaAddon/
    ├── manifest.json      # Addon-Manifest
    ├── background.js      # Hintergrund-Skripte
    ├── options.html       # Einstellungen Seite
    ├── options.js         # Einstellungen Logik
    ├── reader.js          # Reader-Funktionalität
    └── Readability.js     # Artikel-Extraktionsbibliothek
```

## Container

GitHub baut aus `Server/` das Image `ghcr.io/michaelwiesing/read-later` (Push auf `main` oder Tag `v*.*.*`).

```bash
podman run -d --name read-later -p 3003:3003 --env-file Server/.env \
  -v readlater-uploads:/app/uploads -v readlater-content:/app/content -v readlater-data:/app/data \
  ghcr.io/michaelwiesing/read-later:latest
```

Alternativ: `podman-compose up -d`. In `Server/.env` die Werte ohne Anführungszeichen schreiben.

## Lizenz

GPL-3.0, siehe [LICENSE](LICENSE). `Readability.js` steht unter Apache-2.0, siehe "Fremdkomponente".
