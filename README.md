# read-later

Kleine Leseliste als Express-Demo: Links speichern, als gelesen markieren, löschen.

**Ohne Anmeldung:** nur lokal oder hinter einem Login (z. B. Reverse Proxy) betreiben.

## Starten

    npm ci
    npm start        # http://localhost:3003
    npm test

## Docker

    docker compose up --build

Fertiges Image (nach dem ersten Workflow-Lauf, Package auf "Public" stellen):

    docker run -p 127.0.0.1:3003:3003 -v read-later:/app/data ghcr.io/DEINNAME/read-later:latest

## Veröffentlichen

Öffentliches Repository `read-later` auf GitHub anlegen, dann:

    git init -b main
    git add .
    git commit -m "Erste Version"
    git remote add origin https://github.com/DEINNAME/read-later.git
    git push -u origin main

## Lizenz

GNU GPL v3.0 (nur Version 3), siehe [LICENSE](LICENSE).
