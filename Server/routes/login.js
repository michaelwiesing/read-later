'use strict';

// Login form for e-readers without Basic Auth support. Mounted before the auth middleware.

const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { checkCredentials, setSessionCookie } = require('../auth');
const { loginPage, safeTarget } = require('./loginPage');

const router = express.Router();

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
