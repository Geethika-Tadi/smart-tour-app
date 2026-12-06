const express = require('express');
const mongoose = require('mongoose');
const Expense = require('../models/Expense');
const { optionalAuth } = require('../middleware/auth');
const { checkDbStatus } = require('../config/db');
const {
  listLocalExpenses,
  saveLocalExpense,
  deleteLocalExpense,
} = require('../services/localTripExpenseStore');

const router = express.Router();

// @route   GET /api/expenses
// @desc    Get all expenses (optionally filtered by tripId or user/guestId)
// @access  Public / Optional Auth
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const { tripId, guestId } = req.query;
    const rawUserId = req.user ? (req.user._id || req.user.id) : null;
    const isRealObjectId = rawUserId && mongoose.Types.ObjectId.isValid(String(rawUserId));
    const resolvedGuest = guestId || (req.user && req.user.email) || null;

    if (checkDbStatus()) {
      const query = {};
      if (isRealObjectId) query.user = rawUserId;
      if (tripId && mongoose.Types.ObjectId.isValid(String(tripId))) {
        query.tripId = tripId;
      }

      const expenses = await Expense.find(query).sort({ createdAt: -1 });
      return res.status(200).json({ success: true, count: expenses.length, data: expenses });
    }

    const filtered = listLocalExpenses({
      userId: rawUserId ? String(rawUserId) : null,
      guestId: resolvedGuest,
      tripId: tripId || null,
    });
    res.status(200).json({ success: true, count: filtered.length, data: filtered });
  } catch (error) {
    next(error);
  }
});

// @route   POST /api/expenses
// @desc    Add a new expense
// @access  Public / Optional Auth
router.post('/', optionalAuth, async (req, res, next) => {
  try {
    const { name, amount, category, person, tripId, guestId } = req.body;

    if (!name || amount === undefined) {
      return res.status(400).json({ success: false, message: 'Please provide expense name and amount' });
    }

    const rawUserId = req.user ? (req.user._id || req.user.id) : null;
    const validDbUserId = rawUserId && mongoose.Types.ObjectId.isValid(String(rawUserId)) ? rawUserId : undefined;
    const validDbTripId = tripId && mongoose.Types.ObjectId.isValid(String(tripId)) ? tripId : undefined;

    const expenseData = {
      user: validDbUserId,
      tripId: validDbTripId,
      name,
      amount: Number(amount),
      category: category || 'Other',
      person: person || 'Me',
    };

    if (checkDbStatus()) {
      const expense = await Expense.create(expenseData);
      return res.status(201).json({ success: true, data: expense });
    }

    const savedExp = saveLocalExpense({
      ...expenseData,
      user: rawUserId ? String(rawUserId) : undefined,
      guestId: guestId || (req.user && req.user.email) || '',
      tripId: tripId || undefined,
    });
    res.status(201).json({ success: true, data: savedExp });
  } catch (error) {
    next(error);
  }
});

// @route   DELETE /api/expenses/:id
// @desc    Delete an expense
// @access  Public / Optional Auth
router.delete('/:id', optionalAuth, async (req, res, next) => {
  try {
    if (checkDbStatus() && mongoose.Types.ObjectId.isValid(req.params.id)) {
      const expense = await Expense.findById(req.params.id);
      if (!expense) {
        return res.status(404).json({ success: false, message: 'Expense not found' });
      }
      await expense.deleteOne();
      return res.status(200).json({ success: true, message: 'Expense deleted' });
    }

    deleteLocalExpense(req.params.id);
    res.status(200).json({ success: true, message: 'Expense deleted from saved expenses' });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
