// Authentication middleware for the Read Later server
// This file exports a single function that can be used as Express middleware.

const BASIC_AUTH_USERNAME = process.env.BASIC_AUTH_USERNAME;
const BASIC_AUTH_PASSWORD = process.env.BASIC_AUTH_PASSWORD;

if (!BASIC_AUTH_USERNAME || !BASIC_AUTH_PASSWORD) {
  console.error('ERROR: BASIC_AUTH_USERNAME and BASIC_AUTH_PASSWORD environment variables are required.');
  console.error('Copy .env.example to .env and set your own credentials.');
  process.exit(1);
}

function basicAuthMiddleware(req, res, next) {
  // Allow /health without authentication (for monitoring/probes)
  if (req.path === '/health') {
    return next();
  }

  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="Read Later"');
    return res.status(401).json({ error: 'Authentication required' });
  }

  const encodedCredentials = authHeader.slice(6);
  try {
    const decoded = Buffer.from(encodedCredentials, 'base64').toString('utf8');
    const [username, ...passwordParts] = decoded.split(':');
    const password = passwordParts.join(':');
    if (username === BASIC_AUTH_USERNAME && password === BASIC_AUTH_PASSWORD) {
      return next();
    }
  } catch (err) {
    // Base64 decode failed
  }

  res.set('WWW-Authenticate', 'Basic realm="Read Later"');
  return res.status(401).json({ error: 'Invalid credentials' });
}

module.exports = { basicAuthMiddleware };
