const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { checkDbStatus, waitForDbInit } = require('../config/db');
const {
  findLocalUserByEmail,
  saveLocalUser,
  verifyLocalPassword,
} = require('../services/localUserStore');

const router = express.Router();

const generateToken = (id) => {
  return jwt.sign(
    { id },
    process.env.JWT_SECRET || 'smarttour_super_secret_jwt_key_2026_change_in_production',
    { expiresIn: '30d' }
  );
};

// @route   POST /api/auth/register
// @desc    Register a new user (Full Name, Email, Password, Confirm Password) - Instant access, NO OTP
// @access  Public
router.post('/register', async (req, res, next) => {
  try {
    const { name, email, password, confirmPassword, phone } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password.' });
    }

    const cleanEmail = String(email).toLowerCase().trim();
    const userName = (name || '').trim() || cleanEmail.split('@')[0];

    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match. Please re-enter.' });
    }

    if (String(password).length < 4) {
      return res.status(400).json({ success: false, message: 'Password must be at least 4 characters long.' });
    }

    const dbReady = await waitForDbInit(2000);

    // 1. Database Mode (MongoDB)
    if (dbReady) {
      const existingUser = await User.findOne({ email: cleanEmail });
      if (existingUser) {
        return res.status(400).json({
          success: false,
          message: 'An account with this email already exists. Please use Login instead.',
        });
      }

      const user = await User.create({
        name: userName,
        email: cleanEmail,
        password,
        phone: phone || '',
        isVerified: true,
      });

      // Mirror cleanly to persistent local store as fallback
      await saveLocalUser({
        id: String(user._id),
        name: user.name,
        email: user.email,
        passwordHash: user.password,
        phone: user.phone,
      });

      const token = generateToken(user._id);

      return res.status(200).json({
        success: true,
        message: 'Account created successfully! Welcome to SmartTour.',
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role || 'user',
        },
      });
    }

    // 2. Persistent Disk Fallback Mode (when MongoDB is not connected)
    const existingLocal = findLocalUserByEmail(cleanEmail);
    if (existingLocal) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email already exists. Please use Login instead.',
      });
    }

    const newUser = await saveLocalUser({
      id: 'mem_' + cleanEmail,
      name: userName,
      email: cleanEmail,
      password,
      phone: phone || '',
    });

    const token = generateToken(newUser.id);
    return res.status(200).json({
      success: true,
      message: 'Account created successfully! Welcome to SmartTour.',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        role: 'user',
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/login
// @desc    Authenticate returning user: compare password with saved password - Instant access, NO OTP
// @access  Public
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please enter your email and password.' });
    }

    const cleanEmail = String(email).toLowerCase().trim();
    const dbReady = await waitForDbInit(2000);

    // 1. Check MongoDB when connected
    if (dbReady) {
      let user = await User.findOne({ email: cleanEmail }).select('+password');

      // Seamless sync: if user registered earlier while DB was connecting/standalone, check persistent local store
      if (!user) {
        const fallbackLocal = findLocalUserByEmail(cleanEmail);
        if (fallbackLocal) {
          const okLocal = await verifyLocalPassword(fallbackLocal, password);
          if (!okLocal) {
            return res.status(401).json({
              success: false,
              message: 'Incorrect password. Please check your password and try again.',
            });
          }

          // Migrate seamlessly into MongoDB without double-hashing
          const now = new Date();
          const insertDoc = {
            name: fallbackLocal.name,
            email: cleanEmail,
            password: fallbackLocal.passwordHash || password,
            phone: fallbackLocal.phone || '',
            avatar: '',
            isVerified: true,
            otp: null,
            otpExpires: null,
            createdAt: now,
            updatedAt: now,
          };
          const inserted = await User.collection.insertOne(insertDoc);
          const migratedId = inserted.insertedId;
          await saveLocalUser({
            id: String(migratedId),
            name: fallbackLocal.name,
            email: cleanEmail,
            passwordHash: insertDoc.password,
            phone: fallbackLocal.phone || '',
          });

          const token = generateToken(migratedId);
          return res.status(200).json({
            success: true,
            message: 'Login successful!',
            token,
            user: {
              id: migratedId,
              name: fallbackLocal.name,
              email: cleanEmail,
              role: 'user',
            },
          });
        }

        return res.status(401).json({
          success: false,
          message: 'No account found with this email. Please click "Sign In" to register first.',
        });
      }

      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        return res.status(401).json({
          success: false,
          message: 'Incorrect password. Please check your password and try again.',
        });
      }

      // Keep local fallback store updated too
      await saveLocalUser({
        id: String(user._id),
        name: user.name,
        email: user.email,
        passwordHash: user.password,
        phone: user.phone,
      });

      const token = generateToken(user._id);

      return res.status(200).json({
        success: true,
        message: 'Login successful!',
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role || 'user',
        },
      });
    }

    // 2. Persistent Disk Fallback Mode
    const stored = findLocalUserByEmail(cleanEmail);
    if (!stored) {
      return res.status(401).json({
        success: false,
        message: 'No account found with this email. Please click "Sign In" to register first.',
      });
    }

    const ok = await verifyLocalPassword(stored, password);
    if (!ok) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Please check your password and try again.',
      });
    }

    const token = generateToken(stored.id);
    return res.status(200).json({
      success: true,
      message: 'Login successful!',
      token,
      user: {
        id: stored.id,
        name: stored.name,
        email: stored.email,
        role: 'user',
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/auth/me
// @desc    Get current logged in user profile
// @access  Private
router.get('/me', protect, async (req, res, next) => {
  try {
    if (!checkDbStatus() || String(req.user.id || '').startsWith('mem_')) {
      return res.status(200).json({ success: true, data: req.user });
    }
    const user = await User.findById(req.user.id);
    res.status(200).json({ success: true, data: user || req.user });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
