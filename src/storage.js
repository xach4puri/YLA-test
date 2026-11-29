const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { hashPassword } = require('./auth');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

function defaultDeadlineISO() {
  // Default: 14 days from now at 23:59 local-like UTC offset
  const d = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return d.toISOString();
}

function createInitialData() {
  const now = new Date().toISOString();
  const adminId = crypto.randomUUID();
  const orgId = crypto.randomUUID();
  const p1UserId = crypto.randomUUID();
  const p2UserId = crypto.randomUUID();

  return {
    nextParticipantSeq: 3,
    settings: {
      olympiadTitle: 'ეროვნული სასწავლო ოლიმპიადა 2026',
      eventDateText: '2026 წლის 20 დეკემბერი',
      formatText: 'ონლაინ და საგამოცდო ცენტრებში',
      deadline: defaultDeadlineISO(),
      maxParticipants: 500,
      manualClosed: false,
    },
    users: [
      {
        id: adminId,
        email: 'admin@olympiad.ge',
        fullName: 'გიორგი ბერიძე',
        passwordHash: hashPassword('admin123'),
        role: 'admin',
        createdAt: now,
      },
      {
        id: orgId,
        email: 'organizer@olympiad.ge',
        fullName: 'ნინო კაპანაძე',
        passwordHash: hashPassword('org123'),
        role: 'organizer',
        createdAt: now,
      },
      {
        id: p1UserId,
        email: 'luka.maisuradze@example.ge',
        fullName: 'ლუკა მაისურაძე',
        passwordHash: hashPassword('student123'),
        role: 'participant',
        createdAt: now,
      },
      {
        id: p2UserId,
        email: 'mariam.gelashvili@example.ge',
        fullName: 'მარიამ გელაშვილი',
        passwordHash: hashPassword('student123'),
        role: 'participant',
        createdAt: now,
      },
    ],
    participants: [
      {
        id: crypto.randomUUID(),
        userId: p1UserId,
        code: 'OL-2026-0001',
        fullName: 'ლუკა მაისურაძე',
        email: 'luka.maisuradze@example.ge',
        phone: '+995 599 11 22 33',
        city: 'თბილისი',
        school: 'თბილისის №1 საჯარო სკოლა',
        grade: '11',
        status: 'confirmed',
        organizerNote: 'დოკუმენტები შემოწმებულია',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: crypto.randomUUID(),
        userId: p2UserId,
        code: 'OL-2026-0002',
        fullName: 'მარიამ გელაშვილი',
        email: 'mariam.gelashvili@example.ge',
        phone: '+995 577 44 55 66',
        city: 'ქუთაისი',
        school: 'ქუთაისის ფიზიკა-მათემატიკური სკოლა №41',
        grade: '10',
        status: 'pending',
        organizerNote: '',
        createdAt: now,
        updatedAt: now,
      },
    ],
    sessions: [],
  };
}

class JsonStore {
  /**
   * @param {string} [dbPath]
   */
  constructor(dbPath) {
    this.dbPath = dbPath || process.env.DB_PATH || DEFAULT_DB_PATH;
    this.data = this._loadOrInit();
  }

  _loadOrInit() {
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.dbPath)) {
      const initial = createInitialData();
      this._writeFile(initial);
      return initial;
    }
    const raw = fs.readFileSync(this.dbPath, 'utf8');
    return JSON.parse(raw);
  }

  _writeFile(payload) {
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.dbPath);
  }

  save() {
    this._writeFile(this.data);
  }

  nextCode() {
    const seq = this.data.nextParticipantSeq || 1;
    this.data.nextParticipantSeq = seq + 1;
    return `OL-2026-${String(seq).padStart(4, '0')}`;
  }
}

/**
 * Computes current registration availability based on manual toggle, deadline, and participant cap.
 * @param {object} data
 * @param {Date} [now]
 */
function getRegistrationStatus(data, now = new Date()) {
  const settings = data.settings;
  const registeredCount = data.participants.length;
  const maxParticipants =
    typeof settings.maxParticipants === 'number' && settings.maxParticipants > 0
      ? settings.maxParticipants
      : null;

  const deadlineDate = settings.deadline ? new Date(settings.deadline) : null;
  const deadlinePassed =
    deadlineDate && !Number.isNaN(deadlineDate.getTime()) ? now.getTime() >= deadlineDate.getTime() : false;
  const limitReached = maxParticipants !== null ? registeredCount >= maxParticipants : false;
  const manualClosed = Boolean(settings.manualClosed);

  let reason = 'open';
  if (manualClosed) {
    reason = 'manually_closed';
  } else if (deadlinePassed) {
    reason = 'deadline_passed';
  } else if (limitReached) {
    reason = 'limit_reached';
  }

  return {
    isOpen: reason === 'open',
    reason,
    olympiadTitle: settings.olympiadTitle,
    eventDateText: settings.eventDateText,
    formatText: settings.formatText,
    deadline: settings.deadline,
    maxParticipants,
    manualClosed,
    registeredCount,
    remainingSpots: maxParticipants !== null ? Math.max(0, maxParticipants - registeredCount) : null,
  };
}

module.exports = {
  DEFAULT_DB_PATH,
  JsonStore,
  getRegistrationStatus,
};
