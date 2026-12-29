// Authentication middleware for the Read Later server
// Accepts Basic Auth everywhere and, for the e-reader, a session cookie set by the login form.

const crypto = require('crypto');
const { loginPage, safeTarget } = require('./routes/loginPage');

const BASIC_AUTH_USERNAME = process.env.BASIC_AUTH_USERNAME;
const BASIC_AUTH_PASSWORD = process.env.BASIC_AUTH_PASSWORD;

if (!BASIC_AUTH_USERNAME || !BASIC_AUTH_PASSWORD) {
  console.error('ERROR: BASIC_AUTH_USERNAME and BASIC_AUTH_PASSWORD environment variables are required.');
  console.error('Copy .env.example to .env and set your own credentials.');
  process.exit(1);
}

const SESSION_COOKIE = 'readlater_session';
const SESSION_MS = 365 * 24 * 60 * 60 * 1000; // 1 year

// Derived from the credentials: sessions survive restarts, and changing the
// username or password invalidates them. scrypt slows down offline guessing.
const SESSION_KEY = crypto.scryptSync(
  JSON.stringify([BASIC_AUTH_USERNAME, BASIC_AUTH_PASSWORD]), 'readlater-session', 32);

// Constant-time string comparison
function safeEqual(a, b) {
  const hash = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function checkCredentials(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') return false;
  const userOk = safeEqual(username, BASIC_AUTH_USERNAME);
  const passwordOk = safeEqual(password, BASIC_AUTH_PASSWORD);
  return userOk && passwordOk;
}

function sign(expires) {
  return crypto.createHmac('sha256', SESSION_KEY).update(expires).digest('base64url');
}

function setSessionCookie(req, res) {
  const expires = String(Date.now() + SESSION_MS);
  res.cookie(SESSION_COOKIE, `${expires}.${sign(expires)}`, {
    maxAge: SESSION_MS,
    path: '/ereader',
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
  });
}

function hasValidSession(req) {
  const prefix = `${SESSION_COOKIE}=`;
  return (req.headers.cookie || '').split(';').some((part) => {
    const cookie = part.trim();
    if (!cookie.startsWith(prefix)) return false;
    const [expires, signature] = cookie.slice(prefix.length).split('.');
    return !!signature && safeEqual(signature, sign(expires)) && Number(expires) > Date.now();
  });
}

function basicAuthMiddleware(req, res, next) {
  // Allow /health (monitoring/probes) and the favicon without authentication
  if (['/health', '/favicon.ico', '/favicon.svg'].includes(req.path)) {
    return next();
  }

  // The session cookie is only valid for the e-reader, not for e.g. /upload
  const isReader = /^\/ereader(\/|$)/i.test(req.path);
  if (isReader && hasValidSession(req)) {
    return next();
  }

  const authHeader = req.headers['authorization'];
  // Browsers with Basic Auth show their popup because of WWW-Authenticate. All
  // others (or after cancelling the popup) see the body: a login form for the e-reader.
  const deny = (error) => {
    res.set('WWW-Authenticate', 'Basic realm="Read Later"');
    if (isReader && (req.method === 'GET' || req.method === 'HEAD')) {
      res.set('Cache-Control', 'no-store');
      return res.status(401).send(loginPage(safeTarget(req.originalUrl)));
    }
    return res.status(401).json({ error });
  };

  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return deny('Authentication required');
  }

  const encodedCredentials = authHeader.slice(6);
  try {
    const decoded = Buffer.from(encodedCredentials, 'base64').toString('utf8');
    const [username, ...passwordParts] = decoded.split(':');
    const password = passwordParts.join(':');
    if (checkCredentials(username, password)) {
      return next();
    }
  } catch (err) {
    // Base64 decode failed
  }

  return deny('Invalid credentials');
}

module.exports = { basicAuthMiddleware, checkCredentials, setSessionCookie };
