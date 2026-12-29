'use strict';

// Login form for e-readers without Basic Auth support. Mounted before the auth middleware.

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { checkCredentials, setSessionCookie } = require('../auth');

const router = express.Router();

function loginPage(back, message = '') {
  const safeBack = back.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in</title>
<style>
  body { background: #fff; color: #111; font-family: Georgia, serif; font-size: 20px; margin: 0; padding: 24px 16px; }
  form { max-width: 20em; margin: 0 auto; }
  h1 { font-size: 26px; }
  label { display: block; margin: 0 0 18px; }
  input, button { display: block; width: 100%; box-sizing: border-box; margin-top: 4px; padding: 12px; font: inherit; color: #111; background: #fff; border: 2px solid #111; }
  .error { font-weight: bold; }
</style>
</head>
<body>
<form method="post" action="/ereader/login">
  <h1>Read Later</h1>
  ${message ? `<p class="error">${message}</p>` : ''}
  <input type="hidden" name="back" value="${safeBack}">
  <label>Username <input type="text" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" required></label>
  <label>Password <input type="password" name="password" autocomplete="current-password" required></label>
  <button type="submit">Sign in</button>
</form>
</body>
</html>`;
}

// Only redirect to pages of the reader (no open redirect)
function safeTarget(back) {
  return typeof back === 'string' && back.startsWith('/ereader/') ? back : '/ereader/';
}

// Brute-force protection: only failed attempts count
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).send(loginPage('/ereader/', 'Too many attempts. Please try again later.'));
  }
});

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.send(loginPage(safeTarget(req.query.back)));
});

router.post('/', loginLimiter, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
  const { username, password, back } = req.body || {};
  res.set('Cache-Control', 'no-store');
  if (!checkCredentials(username, password)) {
    return res.status(401).send(loginPage(safeTarget(back), 'Wrong username or password.'));
  }
  setSessionCookie(req, res);
  res.redirect(303, safeTarget(back));
});

module.exports = router;
