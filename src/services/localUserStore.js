const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'users-store.json');

let usersCache = null;

function ensureLoaded() {
  if (usersCache) return usersCache;
  usersCache = new Map();
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const u of parsed) {
          if (u && u.email) {
            usersCache.set(String(u.email).toLowerCase().trim(), u);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[localUserStore] Could not read store:', err.message);
  }
  return usersCache;
}

function persistStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const list = Array.from(ensureLoaded().values());
    const tmpPath = STORE_PATH + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.warn('[localUserStore] Could not write store:', err.message);
  }
}

function findLocalUserByEmail(email) {
  if (!email) return null;
  const key = String(email).toLowerCase().trim();
  return ensureLoaded().get(key) || null;
}

function findLocalUserById(id) {
  if (!id) return null;
  const target = String(id);
  for (const u of ensureLoaded().values()) {
    if (String(u.id) === target || String(u._id) === target) {
      return u;
    }
  }
  return null;
}

async function saveLocalUser({ id, name, email, password, passwordHash, phone }) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  if (!cleanEmail) throw new Error('Email is required');

  let finalHash = passwordHash || '';
  if (!finalHash && password) {
    const salt = await bcrypt.genSalt(10);
    finalHash = await bcrypt.hash(password, salt);
  }

  const existing = findLocalUserByEmail(cleanEmail);
  const record = {
    id: id || (existing && existing.id) || `mem_${cleanEmail}`,
    _id: id || (existing && existing._id) || `mem_${cleanEmail}`,
    name: (name || (existing && existing.name) || cleanEmail.split('@')[0]).trim(),
    email: cleanEmail,
    passwordHash: finalHash || (existing && existing.passwordHash) || '',
    phone: phone !== undefined ? phone : ((existing && existing.phone) || ''),
    isVerified: true,
    createdAt: (existing && existing.createdAt) || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  ensureLoaded().set(cleanEmail, record);
  persistStore();
  return record;
}

async function verifyLocalPassword(userRecord, enteredPassword) {
  if (!userRecord || !enteredPassword) return false;
  if (userRecord.passwordHash) {
    return bcrypt.compare(enteredPassword, userRecord.passwordHash);
  }
  if (userRecord.password) {
    return userRecord.password === enteredPassword;
  }
  return false;
}

function getAllLocalUsers() {
  return Array.from(ensureLoaded().values());
}

module.exports = {
  findLocalUserByEmail,
  findLocalUserById,
  saveLocalUser,
  verifyLocalPassword,
  getAllLocalUsers,
  STORE_PATH,
};
