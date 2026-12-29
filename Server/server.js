const express = require('express');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const AdmZip = require('adm-zip');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { crc32 } = require('adm-zip/util/utils');
const sqlite3 = require('sqlite3').verbose();
require('dotenv').config();

// --- Security helpers ---

/**
 * Sanitize a filename string to prevent path traversal and invalid characters.
 * Removes `..`, slashes, backslashes, null bytes, and other dangerous chars.
 */
function sanitizeFilename(name) {
  if (typeof name !== 'string') return 'article';
  // Remove null bytes
  name = name.replace(/\0/g, '');
  // Remove path traversal sequences
  name = name.replace(/\.\./g, '');
  // Remove slashes and backslashes (including encoded variants)
  name = name.replace(/[\\/]/g, '');
  // Remove leading dots, slashes, or whitespace
  name = name.replace(/^[\.\s\\\/]+/, '');
  // Keep only safe characters: alphanumeric, whitespace, underscore, dash, dot, comma
  name = name.replace(/[^\w\s\-.]/g, '_');
  // Remove trailing whitespace/dots
  name = name.trim().replace(/[.]+$/, '');
  // Truncate to a safe length
  name = name.slice(0, 60);
  // Reject if empty after sanitization
  if (!name || name.length === 0) return 'article';
  return name;
}

/**
 * Validate that a resolved path stays within a given base directory.
 * Returns true if the path is safe.
 */
function isPathInsideBase(filePath, baseDir) {
  const resolved = path.resolve(baseDir, filePath);
  const resolvedBase = path.resolve(baseDir);
  // Allow the path itself or anything inside it
  return resolved.startsWith(resolvedBase + path.sep) || resolved === resolvedBase;
}

function isZipSymlink(entry) {
  if (entry.isSymbolicLink === true) return true;
  if (typeof entry.attr !== 'number') return false;
  const unixMode = entry.attr >>> 16;
  return (unixMode & 0o170000) === 0o120000;
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function readZipEntry(entry, maxBytes, limitMessage) {
  const header = entry.header;
  if (header.encrypted) {
    throw badRequest('Encrypted ZIP entries are not supported');
  }

  const declaredSize = header.size;
  if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
    throw badRequest(`Invalid size for ZIP entry "${entry.entryName}"`);
  }
  if (declaredSize > maxBytes) {
    throw badRequest(limitMessage);
  }

  let compressedData;
  try {
    compressedData = entry.getCompressedData();
  } catch (error) {
    throw badRequest(`Invalid ZIP entry "${entry.entryName}"`);
  }

  let data;
  if (header.method === 0) {
    data = compressedData;
  } else if (header.method === 8) {
    try {
      data = zlib.inflateRawSync(compressedData, { maxOutputLength: maxBytes + 1 });
    } catch (error) {
      if (error.code === 'ERR_BUFFER_TOO_LARGE') {
        throw badRequest(limitMessage);
      }
      throw badRequest(`Invalid compressed data in ZIP entry "${entry.entryName}"`);
    }
  } else {
    throw badRequest(`Unsupported compression method for ZIP entry "${entry.entryName}"`);
  }

  if (data.length > maxBytes) {
    throw badRequest(limitMessage);
  }
  if (data.length !== declaredSize) {
    throw badRequest(`Size mismatch in ZIP entry "${entry.entryName}"`);
  }
  if (crc32(data) !== header.crc) {
    throw badRequest(`CRC mismatch in ZIP entry "${entry.entryName}"`);
  }
  return data;
}

function pathExists(filePath) {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function replaceDirectory(tempDir, extractDir, contentDir) {
  const backupDir = path.join(contentDir, `.readlater-backup-${path.basename(tempDir)}`);
  const hadOriginal = pathExists(extractDir);
  if (hadOriginal) {
    fs.renameSync(extractDir, backupDir);
  }

  try {
    fs.renameSync(tempDir, extractDir);
  } catch (error) {
    if (hadOriginal) {
      try {
        fs.renameSync(backupDir, extractDir);
      } catch (restoreError) {
        console.error(`Could not restore original article from ${backupDir}:`, restoreError);
      }
    }
    throw error;
  }

  if (hadOriginal) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (cleanupError) {
      console.error(`Could not remove backup directory ${backupDir}:`, cleanupError);
    }
  }
}

const app = express();

// HTTPS is terminated by an upstream proxy. Trust one proxy hop so
// req.ip — and therefore the rate limiters — see the real client IP.
app.set('trust proxy', 1);

const PORT = process.env.PORT || 3003;

// --- Basic Auth Middleware ---
const BASIC_AUTH_USERNAME = process.env.BASIC_AUTH_USERNAME;
const BASIC_AUTH_PASSWORD = process.env.BASIC_AUTH_PASSWORD;

if (!BASIC_AUTH_USERNAME || !BASIC_AUTH_PASSWORD) {
  console.error('ERROR: BASIC_AUTH_USERNAME and BASIC_AUTH_PASSWORD environment variables are required.');
  console.error('Copy .env.example to .env and set your own credentials.');
  process.exit(1);
}

// Import authentication middleware from shared module
const { basicAuthMiddleware } = require('./auth');

// Login form, must be reachable without authentication
app.use('/ereader/login', require('./routes/login'));

// Apply auth middleware to ALL following routes
app.use(basicAuthMiddleware);

// --- Rate Limiting ---

// Strict limit for /upload endpoint: 10 requests per 15 minutes
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Upload rate limit exceeded. Please try again later.' }
});

// General limit for other endpoints: 100 requests per 15 minutes
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded. Please try again later.' }
});

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const CONTENT_DIR = path.join(__dirname, 'content');
const DB_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DB_DIR, 'readlater.db');

// Create data directory if it doesn't exist
if (!fs.existsSync(DB_DIR)) {
  fs.mkdirSync(DB_DIR, { recursive: true });
}

// Initialize database connection
const FAV_DB = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('Error opening database:', err);
    return;
  }
  console.log('Database connected at:', DB_PATH);
});

// Import and configure E-Reader router
const { router: ereaderRouter, configure: configureEreader } = require('./routes/ereader');
configureEreader(CONTENT_DIR, FAV_DB);

// Create directories if they don't exist
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}
if (!fs.existsSync(CONTENT_DIR)) {
  fs.mkdirSync(CONTENT_DIR, { recursive: true });
}

// Multer configuration for temporary ZIP storage
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 100 * 1024 * 1024 // 100 MB limit
  }
});

// Endpoint for ZIP upload — the rate limit runs before any body parsing,
// so rejected clients cannot make the server buffer large uploads.
app.post('/upload',
  uploadLimiter,
  express.raw({ type: 'application/zip', limit: '100mb' }), // raw body if not multipart
  upload.single('zip'),
  async (req, res) => {
  try {
    let zipBuffer;

    // Check if file was sent via multipart or raw body
    if (req.file) {
      zipBuffer = req.file.buffer;
    } else if (req.body && req.body.length > 0) {
      zipBuffer = req.body;
    } else {
      return res.status(400).json({
        error: 'No ZIP file found in request. Send either multipart/form-data with field "zip" or raw application/zip.'
      });
    }

    // Sanitize title — removes traversal sequences, dangerous chars, truncates
    const title = sanitizeFilename(req.query.title || 'article');

    const extractDir = path.join(CONTENT_DIR, title);

    // Validate the extract directory stays inside CONTENT_DIR
    if (!isPathInsideBase(title, CONTENT_DIR)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid title — path would escape content directory.'
      });
    }

    // --- ZIP security checks ---
    const zip = new AdmZip(zipBuffer);
    const zipEntries = zip.getEntries();

    // Check maximum number of entries
    const MAX_ENTRIES = 1000;
    if (zipEntries.length > MAX_ENTRIES) {
      return res.status(400).json({
        success: false,
        error: `ZIP contains too many entries (${zipEntries.length}, max ${MAX_ENTRIES}).`
      });
    }

    // Whitelist allowed file extensions
    const ALLOWED_EXTENSIONS = new Set([
      '.html', '.htm', '.css', '.js',
      '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.eot',
      '.json', '.xml', '.txt',
    ]);

    const MAX_TOTAL_SIZE = 100 * 1024 * 1024; // 100 MB
    const MAX_FILE_SIZE = 10 * 1024 * 1024;   // 10 MB
    const extractedFiles = zipEntries.map(e => e.entryName);

    for (const entry of zipEntries) {
      if (entry.isDirectory) continue;

      // Check extension whitelist
      const ext = path.extname(entry.entryName).toLowerCase();
      if (ext && !ALLOWED_EXTENSIONS.has(ext)) {
        return res.status(400).json({
          success: false,
          error: `Disallowed file type: "${entry.entryName}" (extension: "${ext}")`
        });
      }

      if (isZipSymlink(entry)) {
        return res.status(400).json({
          success: false,
          error: `Symlink detected in ZIP entry: "${entry.entryName}"`
        });
      }
    }

    // Stage on the content filesystem so replacement can use rename/rollback.
    const tempDir = fs.mkdtempSync(path.join(CONTENT_DIR, '.readlater-tmp-'));
    let totalSize = 0;

    try {
      for (const entry of zipEntries) {
        if (entry.isDirectory) continue;
        const destPath = path.resolve(tempDir, entry.entryName);
        const isSafe = destPath.startsWith(tempDir + path.sep) || destPath === tempDir;
        if (!isSafe) {
          return res.status(400).json({
            success: false,
            error: `Path traversal detected in ZIP entry: "${entry.entryName}"`
          });
        }

        const remainingTotal = MAX_TOTAL_SIZE - totalSize;
        const maxBytes = Math.min(MAX_FILE_SIZE, remainingTotal);
        const limitMessage = MAX_FILE_SIZE <= remainingTotal
          ? `File too large: "${entry.entryName}" (max ${MAX_FILE_SIZE / 1024 / 1024} MB)`
          : `ZIP total uncompressed size exceeds limit (max ${MAX_TOTAL_SIZE} bytes).`;
        const data = readZipEntry(entry, maxBytes, limitMessage);
        totalSize += data.length;

        const parentDir = path.dirname(destPath);
        if (!fs.existsSync(parentDir)) {
          fs.mkdirSync(parentDir, { recursive: true });
        }
        fs.writeFileSync(destPath, data);
      }

      replaceDirectory(tempDir, extractDir, CONTENT_DIR);

      console.log(`[${new Date().toISOString()}] ZIP "${title}" successfully received and extracted to ${extractDir}`);
      console.log(`Contained files: ${extractedFiles.join(', ')}`);
    } finally {
      if (pathExists(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }

    res.json({
      success: true,
      message: `Article "${title}" successfully received and extracted`,
      extractedFiles,
      extractDir,
      title
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    if (statusCode >= 500) {
      console.error('Error processing ZIP upload:', error);
    }
    res.status(statusCode).json({
      success: false,
      error: 'Error extracting: ' + error.message
    });
  }
});

// Health check — exempt from rate limiting (monitoring)
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Root redirect
app.get('/', generalLimiter, (req, res) => {
  res.redirect('/ereader/');
});

// Mount E-Reader routes with rate limiting
app.use('/ereader', generalLimiter, ereaderRouter);

// Serve static files from content directory with rate limiting
app.use('/content', generalLimiter, express.static(CONTENT_DIR, {
  maxAge: '1d',
  index: false
}));

// Serve favicon (SVG version) — exempt from rate limiting
app.get('/favicon.ico', (req, res) => {
  res.type('image/svg+xml').sendFile(path.join(__dirname, 'favicon.svg'));
});
app.get('/favicon.svg', (req, res) => {
  res.type('image/svg+xml').sendFile(path.join(__dirname, 'favicon.svg'));
});

// Start server
app.listen(PORT, () => {
  // Get local IP address (non-internal IPv4)
  const interfaces = os.networkInterfaces();
  let ipAddress = 'localhost';
  
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ipAddress = iface.address;
        break;
      }
    }
    if (ipAddress !== 'localhost') break;
  }
  
  console.log(`Server running on port ${PORT} at IP address ${ipAddress}`);
  console.log(`Upload endpoint: http://${ipAddress}:${PORT}/upload`);
  console.log(`E-Reader: http://${ipAddress}:${PORT}/ereader/`);
  console.log(`Articles are stored in: ${CONTENT_DIR}/<article-name>/`);
  console.log(`Example: POST /upload?title=My_Article`);
  console.log(`\nTip: Configure the URL http://${ipAddress}:${PORT}/upload in the addon`);
});

// Cleanup on SIGINT (Ctrl+C)
process.on('SIGINT', () => {
  console.log('\nServer shutting down...');
  FAV_DB.close((err) => {
    if (err) {
      console.error('Error closing database:', err);
    } else {
      console.log('Database closed.');
    }
    process.exit(0);
  });
});
