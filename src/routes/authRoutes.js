const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { checkDbStatus } = require('../config/db');

const router = express.Router();

const generateToken = (id) => {
  return jwt.sign(
    { id },
    process.env.JWT_SECRET || 'smarttour_super_secret_jwt_key_2026_change_in_production',
    { expiresIn: '30d' }
  );
};

// In-memory user storage for standalone or disconnected DB mode
const memoryUserStore = new Map();

// @route   POST /api/auth/register
// @desc    Register a new user (Full Name, Email, Password, Confirm Password) - Instant access, NO OTP
// @access  Public
router.post('/register', async (req, res, next) => {
  try {
    const { name, email, password, confirmPassword, phone } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please provide email and password.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const userName = (name || '').trim() || cleanEmail.split('@')[0];

    // Validate Confirm Password
    if (confirmPassword && password !== confirmPassword) {
      return res.status(400).json({ success: false, message: 'Passwords do not match. Please re-enter.' });
    }

    if (password.length < 4) {
      return res.status(400).json({ success: false, message: 'Password must be at least 4 characters long.' });
    }

    // 1. Standalone / Memory Mode (if MongoDB not connected)
    if (!checkDbStatus()) {
      const existing = memoryUserStore.get(cleanEmail);
      if (existing) {
        return res.status(400).json({
          success: false,
          message: 'An account with this email already exists. Please Sign In.'
        });
      }

      const newUser = {
        id: 'mem_' + cleanEmail,
        name: userName,
        email: cleanEmail,
        password,
        phone: phone || '',
        isVerified: true
      };
      memoryUserStore.set(cleanEmail, newUser);

      const token = generateToken(newUser.id);
      return res.status(200).json({
        success: true,
        message: 'Account created successfully! Welcome to SmartTour.',
        token,
        user: {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
          role: 'user'
        }
      });
    }

    // 2. Database Mode (MongoDB)
    let existingUser = await User.findOne({ email: cleanEmail });

    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email already exists. Please Sign In.'
      });
    }

    const user = await User.create({
      name: userName,
      email: cleanEmail,
      password,
      phone: phone || '',
      isVerified: true,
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
      }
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

    const cleanEmail = email.toLowerCase().trim();

    // 1. Standalone / Memory Mode
    if (!checkDbStatus()) {
      const stored = memoryUserStore.get(cleanEmail);
      if (!stored) {
        return res.status(401).json({
          success: false,
          message: 'No account found with this email. Please click "Create Account" to register.'
        });
      }

      if (stored.password !== password) {
        return res.status(401).json({
          success: false,
          message: 'Incorrect password. Please check your password and try again.'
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
          role: 'user'
        }
      });
    }

    // 2. Database Mode (MongoDB)
    const user = await User.findOne({ email: cleanEmail }).select('+password');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'No account found with this email. Please click "Create Account" to register.'
      });
    }

    // Compare with the password saved during registration
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Please check your password and try again.'
      });
    }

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
      }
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
    if (!checkDbStatus()) {
      return res.status(200).json({ success: true, data: req.user });
    }
    const user = await User.findById(req.user.id);
    res.status(200).json({ success: true, data: user });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
