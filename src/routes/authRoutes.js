const express = require('express');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { checkDbStatus } = require('../config/db');
const { sendOtpEmail } = require('../services/emailService');

const router = express.Router();

const generateToken = (id) => {
  return jwt.sign(
    { id },
    process.env.JWT_SECRET || 'smarttour_super_secret_jwt_key_2026_change_in_production',
    { expiresIn: '30d' }
  );
};

// Generate 6-digit numeric OTP
const generateOtp = () => {
  return Math.floor(100000 + Math.random() * 900000).toString();
};

// In-memory user / OTP storage for standalone or disconnected DB mode
const memoryUserStore = new Map();

// @route   POST /api/auth/register
// @desc    Register a new (1st time) user, validate confirm password & dispatch OTP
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
      return res.status(400).json({ success: false, message: 'Password must be at least 4 characters.' });
    }

    const otp = generateOtp();
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

    // 1. Standalone / Memory Mode
    if (!checkDbStatus()) {
      const existing = memoryUserStore.get(cleanEmail);
      if (existing && existing.isVerified) {
        return res.status(400).json({
          success: false,
          message: 'An account with this email already exists. Please Sign In.'
        });
      }

      memoryUserStore.set(cleanEmail, {
        name: userName,
        email: cleanEmail,
        password,
        phone: phone || '',
        otp,
        otpExpires,
        isVerified: false
      });

      const emailResult = await sendOtpEmail(cleanEmail, otp, userName);

      console.log('\n======================================================');
      console.log(`🔐 [REGISTRATION OTP FOR ${cleanEmail}]: ${otp}`);
      console.log('======================================================\n');

      return res.status(200).json({
        success: true,
        requireOtp: true,
        message: `Verification code sent for ${cleanEmail}`,
        email: cleanEmail,
        otpCode: otp,
        emailPreviewUrl: emailResult.previewUrl || null,
      });
    }

    // 2. Database Mode (MongoDB)
    let user = await User.findOne({ email: cleanEmail });

    if (user && user.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'An account with this email already exists. Please Sign In.'
      });
    }

    if (!user) {
      user = await User.create({
        name: userName,
        email: cleanEmail,
        password,
        phone: phone || '',
        isVerified: false,
        otp,
        otpExpires,
      });
    } else {
      // User created earlier but unverified: update details and issue fresh OTP
      user.name = userName;
      user.password = password;
      user.otp = otp;
      user.otpExpires = otpExpires;
      await user.save();
    }

    const emailResult = await sendOtpEmail(user.email, otp, user.name);

    console.log('\n======================================================');
    console.log(`🔐 [REGISTRATION OTP FOR ${user.email}]: ${otp}`);
    console.log('======================================================\n');

    return res.status(200).json({
      success: true,
      requireOtp: true,
      message: `Verification code sent for ${user.email}`,
      email: user.email,
      otpCode: otp,
      emailPreviewUrl: emailResult.previewUrl || null,
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/login
// @desc    Authenticate returning user by email & password directly into application
// @access  Public
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Please enter email and password.' });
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

      const token = generateToken('mem_' + cleanEmail);
      return res.status(200).json({
        success: true,
        message: 'Login successful!',
        token,
        user: {
          id: 'mem_' + cleanEmail,
          name: stored.name || cleanEmail.split('@')[0],
          email: cleanEmail,
          isVerified: true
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

    // Compare with existing saved password
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Please check your password and try again.'
      });
    }

    // Password matches! Directly log user into the application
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
        isVerified: user.isVerified
      }
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/verify-otp
// @desc    Verify 6-digit OTP and activate user account
// @access  Public
router.post('/verify-otp', async (req, res, next) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and 6-digit OTP are required.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const cleanOtp = String(otp).trim();

    // 1. Standalone / Memory Mode
    if (!checkDbStatus()) {
      const stored = memoryUserStore.get(cleanEmail);
      if (!stored) {
        const mockToken = generateToken('user_' + Date.now());
        return res.status(200).json({
          success: true,
          message: 'Account verified successfully!',
          token: mockToken,
          user: { id: 'user_' + Date.now(), name: cleanEmail.split('@')[0], email: cleanEmail, isVerified: true },
        });
      }

      if (stored.otp !== cleanOtp) {
        return res.status(400).json({ success: false, message: 'Invalid OTP code. Please check and re-enter.' });
      }

      stored.isVerified = true;
      delete stored.otp;
      delete stored.otpExpires;
      memoryUserStore.set(cleanEmail, stored);

      const token = generateToken('mem_' + cleanEmail);
      return res.status(200).json({
        success: true,
        message: 'Account verified successfully!',
        token,
        user: { id: 'mem_' + cleanEmail, name: stored.name, email: cleanEmail, isVerified: true }
      });
    }

    // 2. Database Mode (MongoDB)
    const user = await User.findOne({ email: cleanEmail });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (!user.otp || user.otp !== cleanOtp) {
      return res.status(400).json({ success: false, message: 'Invalid OTP code. Please check and try again.' });
    }

    if (user.otpExpires && user.otpExpires < Date.now()) {
      return res.status(400).json({ success: false, message: 'OTP has expired. Please request a new one.' });
    }

    user.isVerified = true;
    user.otp = undefined;
    user.otpExpires = undefined;
    await user.save();

    const token = generateToken(user._id);

    return res.status(200).json({
      success: true,
      message: 'Account verified and activated successfully!',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        isVerified: true
      },
    });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/auth/resend-otp
// @desc    Resend a fresh 6-digit OTP code to user's email
// @access  Public
router.post('/resend-otp', async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({ success: false, message: 'Email is required.' });
    }

    const cleanEmail = email.toLowerCase().trim();
    const otp = generateOtp();
    const otpExpires = new Date(Date.now() + 10 * 60 * 1000);

    if (!checkDbStatus()) {
      const stored = memoryUserStore.get(cleanEmail) || { name: cleanEmail.split('@')[0], email: cleanEmail };
      stored.otp = otp;
      stored.otpExpires = otpExpires;
      memoryUserStore.set(cleanEmail, stored);

      const emailResult = await sendOtpEmail(cleanEmail, otp, stored.name);
      return res.status(200).json({
        success: true,
        message: `New verification code generated for ${cleanEmail}`,
        otpCode: otp,
        emailPreviewUrl: emailResult.previewUrl || null,
      });
    }

    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    user.otp = otp;
    user.otpExpires = otpExpires;
    await user.save();

    const emailResult = await sendOtpEmail(user.email, otp, user.name);

    return res.status(200).json({
      success: true,
      message: `New verification code sent to ${user.email}`,
      otpCode: otp,
      emailPreviewUrl: emailResult.previewUrl || null,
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
