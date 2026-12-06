const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const TRIPS_PATH = path.join(DATA_DIR, 'trips-store.json');
const EXPENSES_PATH = path.join(DATA_DIR, 'expenses-store.json');

function readJsonList(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    console.warn(`[localTripExpenseStore] Failed reading ${path.basename(filePath)}:`, err.message);
  }
  return [];
}

function writeJsonList(filePath, list) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.warn(`[localTripExpenseStore] Failed writing ${path.basename(filePath)}:`, err.message);
  }
}

function listLocalTrips({ userId, guestId } = {}) {
  const all = readJsonList(TRIPS_PATH);
  if (!userId && !guestId) return all.slice(0, 30);
  return all.filter((t) => {
    if (userId && String(t.user || '') === String(userId)) return true;
    if (guestId && String(t.guestId || '').toLowerCase() === String(guestId).toLowerCase()) return true;
    return false;
  }).slice(0, 30);
}

function findLocalTripById(id) {
  const all = readJsonList(TRIPS_PATH);
  return all.find((t) => String(t._id) === String(id)) || null;
}

function saveLocalTrip(tripObj) {
  const all = readJsonList(TRIPS_PATH);
  const record = {
    _id: tripObj._id || ('trip_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
    ...tripObj,
    createdAt: tripObj.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  all.unshift(record);
  writeJsonList(TRIPS_PATH, all.slice(0, 100));
  return record;
}

function deleteLocalTrip(id) {
  const all = readJsonList(TRIPS_PATH);
  const next = all.filter((t) => String(t._id) !== String(id));
  if (next.length === all.length) return false;
  writeJsonList(TRIPS_PATH, next);
  return true;
}

function listLocalExpenses({ userId, tripId, guestId } = {}) {
  const all = readJsonList(EXPENSES_PATH);
  return all.filter((e) => {
    if (tripId && String(e.tripId || '') !== String(tripId)) return false;
    if (userId && guestId) {
      return String(e.user || '') === String(userId) || String(e.guestId || '').toLowerCase() === String(guestId).toLowerCase();
    }
    if (userId && String(e.user || '') !== String(userId)) return false;
    if (guestId && String(e.guestId || '').toLowerCase() !== String(guestId).toLowerCase()) return false;
    return true;
  });
}

function saveLocalExpense(expObj) {
  const all = readJsonList(EXPENSES_PATH);
  const record = {
    _id: expObj._id || ('exp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
    ...expObj,
    createdAt: expObj.createdAt || new Date().toISOString(),
  };
  all.push(record);
  writeJsonList(EXPENSES_PATH, all.slice(-300));
  return record;
}

function deleteLocalExpense(id) {
  const all = readJsonList(EXPENSES_PATH);
  const next = all.filter((e) => String(e._id) !== String(id));
  if (next.length === all.length) return false;
  writeJsonList(EXPENSES_PATH, next);
  return true;
}

module.exports = {
  listLocalTrips,
  findLocalTripById,
  saveLocalTrip,
  deleteLocalTrip,
  listLocalExpenses,
  saveLocalExpense,
  deleteLocalExpense,
  TRIPS_PATH,
  EXPENSES_PATH,
};
