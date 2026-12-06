const express = require('express');
const mongoose = require('mongoose');
const Trip = require('../models/Trip');
const { optionalAuth } = require('../middleware/auth');
const { checkDbStatus } = require('../config/db');
const {
  listLocalTrips,
  findLocalTripById,
  saveLocalTrip,
  deleteLocalTrip,
} = require('../services/localTripExpenseStore');

const router = express.Router();

// @route   GET /api/trips
// @desc    Get saved trips (filtered by user or guestId)
// @access  Public / Optional Auth
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const { guestId } = req.query;
    const userEmail = req.user && req.user.email ? req.user.email : guestId;
    const isRealObjectId = req.user && mongoose.Types.ObjectId.isValid(String(req.user._id || req.user.id || ''));

    if (checkDbStatus()) {
      let query = {};
      if (isRealObjectId && userEmail) {
        query = { $or: [{ user: req.user._id }, { guestId: userEmail }] };
      } else if (isRealObjectId) {
        query = { user: req.user._id };
      } else if (userEmail) {
        query = { guestId: userEmail };
      }

      const trips = await Trip.find(query).sort({ createdAt: -1 }).limit(25);
      return res.status(200).json({ success: true, count: trips.length, data: trips });
    }

    const trips = listLocalTrips({
      userId: req.user ? (req.user._id || req.user.id) : null,
      guestId: userEmail || null,
    });
    res.status(200).json({ success: true, count: trips.length, data: trips });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/trips
// @desc    Save a new trip itinerary (with full summary, transport, dates, & notes)
// @access  Public / Optional Auth
router.post('/', optionalAuth, async (req, res, next) => {
  try {
    const {
      sourceCity,
      destination,
      days,
      budget,
      travelStyle,
      persons,
      stayPreference,
      selectedTransport,
      returnTransport,
      travelDate,
      customNotes,
      language,
      summary,
      itineraryHtml,
      guestId,
    } = req.body;

    if (!sourceCity || !destination || !days || budget === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Please provide sourceCity, destination, days, and budget',
      });
    }

    const rawUserId = req.user ? (req.user._id || req.user.id) : null;
    const validDbUserId = rawUserId && mongoose.Types.ObjectId.isValid(String(rawUserId)) ? rawUserId : undefined;
    const resolvedGuestId = guestId || (req.user && req.user.email) || 'guest_default';

    const tripData = {
      user: validDbUserId,
      guestId: resolvedGuestId,
      sourceCity,
      destination,
      days: Number(days),
      budget: Number(budget),
      travelStyle: travelStyle || 'comfort',
      persons: Number(persons) || 1,
      stayPreference: stayPreference || 'hotel',
      selectedTransport: selectedTransport || null,
      returnTransport: returnTransport || null,
      travelDate: travelDate || '',
      customNotes: customNotes || '',
      language: language || 'English',
      summary: summary || {},
      itineraryHtml: itineraryHtml || '',
    };

    if (checkDbStatus()) {
      const trip = await Trip.create(tripData);
      return res.status(201).json({ success: true, data: trip });
    }

    const saved = saveLocalTrip({
      ...tripData,
      user: rawUserId ? String(rawUserId) : undefined,
    });
    res.status(201).json({ success: true, data: saved });
  } catch (error) {
    next(error);
  }
});

// @route   GET /api/trips/:id
// @desc    Get trip by ID
// @access  Public / Optional Auth
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    if (checkDbStatus() && mongoose.Types.ObjectId.isValid(req.params.id)) {
      const trip = await Trip.findById(req.params.id);
      if (!trip) {
        return res.status(404).json({ success: false, message: 'Trip not found' });
      }
      return res.status(200).json({ success: true, data: trip });
    }

    const trip = findLocalTripById(req.params.id);
    if (!trip) {
      return res.status(404).json({ success: false, message: 'Trip not found' });
    }
    res.status(200).json({ success: true, data: trip });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/trips/:id
// @desc    Delete a saved trip
// @access  Public / Optional Auth
router.delete('/:id', optionalAuth, async (req, res, next) => {
  try {
    if (checkDbStatus() && mongoose.Types.ObjectId.isValid(req.params.id)) {
      const trip = await Trip.findById(req.params.id);
      if (!trip) {
        return res.status(404).json({ success: false, message: 'Trip not found' });
      }
      await trip.deleteOne();
      return res.status(200).json({ success: true, message: 'Trip deleted successfully' });
    }

    deleteLocalTrip(req.params.id);
    res.status(200).json({ success: true, message: 'Trip deleted from saved trips' });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
