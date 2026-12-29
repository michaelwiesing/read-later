'use strict';

// Version and build time for the HTML source. build-info.json is written by the Dockerfile.

const fs = require('fs');
const path = require('path');

function readBuildInfo() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build-info.json'), 'utf8'));
  } catch {
    return {}; // started without a container build, e.g. npm start
  }
}

const info = readBuildInfo();
const version = info.version || 'dev';
const revision = info.revision ? ` (${info.revision.slice(0, 7)})` : '';
const built = info.built ? `, built ${info.built}` : '';

// Meta tag content, restricted to harmless characters
const BUILD_INFO = `ReadLater ${version}${revision}${built}`.replace(/[^\w .,:()+-]/g, '');

module.exports = { BUILD_INFO };
