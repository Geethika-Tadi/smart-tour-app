const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { checkDbStatus } = require('../config/db');
const { findLocalUserById } = require('../services/localUserStore');

async function resolveUserFromTokenId(id) {
  const strId = String(id || '');
  if (!strId) return null;

  if (checkDbStatus() && !strId.startsWith('mem_')) {
    const dbUser = await User.findById(strId).select('-password');
    if (dbUser) return dbUser;
  }

  const local = findLocalUserById(strId);
  if (local) {
    return {
      _id: local._id || local.id,
      id: local.id,
      name: local.name,
      email: local.email,
      isVerified: true,
      role: 'user',
    };
  }
  return null;
}

// Protect routes - requires valid JWT
const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    try {
      token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(
        token,
        process.env.JWT_SECRET || 'smarttour_super_secret_jwt_key_2026_change_in_production'
      );
      req.user = await resolveUserFromTokenId(decoded.id);
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'User session expired, please login again' });
      }
      return next();
    } catch (error) {
      return res.status(401).json({ success: false, message: 'Not authorized, token failed' });
    }
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Not authorized, no token provided' });
  }
};

// Optional auth - populates req.user if token is present, continues if not
const optionalAuth = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    try {
      token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.verify(
        token,
        process.env.JWT_SECRET || 'smarttour_super_secret_jwt_key_2026_change_in_production'
      );
      req.user = await resolveUserFromTokenId(decoded.id);
    } catch (error) {
      // Ignore token errors for optional auth
    }
  }

  next();
};

module.exports = { protect, optionalAuth };
