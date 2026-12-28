#!/bin/sh
# Lädt Readability.js (Apache-2.0) in einem festen Stand nach.
set -eu
cd "$(dirname "$0")"
COMMIT=d7949dc47dd9ed9ee1d3b34ffdcf3bce28cde435
curl -fsSL -o Readability.js.tmp \
  "https://raw.githubusercontent.com/mozilla/readability/$COMMIT/Readability.js"
mv Readability.js.tmp Readability.js
echo "Readability.js geladen (Stand $COMMIT)"
