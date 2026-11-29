const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  generateSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
} = require('./auth');
const { JsonStore, getRegistrationStatus } = require('./storage');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VALID_STATUSES = new Set(['pending', 'confirmed', 'rejected']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    const MAX_BYTES = 1024 * 1024;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        reject(new Error('BODY_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', reject);
  });
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    createdAt: user.createdAt,
  };
}

function isHttpsRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(proto === 'https' || (req.socket && req.socket.encrypted));
}

function isOrganizerRole(role) {
  return role === 'admin' || role === 'organizer';
}

function csvEscape(value) {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

function createAppServer(options = {}) {
  const store = new JsonStore(options.dbPath);

  function pruneExpiredSessions() {
    const now = Date.now();
    const before = store.data.sessions.length;
    store.data.sessions = store.data.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
    if (store.data.sessions.length !== before) {
      store.save();
    }
  }

  function createSessionForUser(userId) {
    pruneExpiredSessions();
    const token = generateSessionToken();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    store.data.sessions.push({ token, userId, expiresAt });
    store.save();
    return token;
  }

  function getAuthContext(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) return null;

    const session = store.data.sessions.find((s) => s.token === token);
    if (!session) return null;

    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      store.data.sessions = store.data.sessions.filter((s) => s.token !== token);
      store.save();
      return null;
    }

    const user = store.data.users.find((u) => u.id === session.userId);
    if (!user) return null;

    return { token, user };
  }

  function requireAuth(req, res) {
    const ctx = getAuthContext(req);
    if (!ctx) {
      sendJson(res, 401, { error: 'ავტორიზაცია აუცილებელია' });
      return null;
    }
    return ctx;
  }

  function requireOrganizer(req, res) {
    const ctx = requireAuth(req, res);
    if (!ctx) return null;
    if (!isOrganizerRole(ctx.user.role)) {
      sendJson(res, 403, {
        error: 'წვდომა აკრძალულია: ეს გვერდი მხოლოდ ორგანიზატორებისა და ადმინისტრატორებისთვისაა',
      });
      return null;
    }
    return ctx;
  }

  function filterParticipants(queryParams) {
    const search = cleanText(queryParams.get('q'), 100).toLowerCase();
    const statusFilter = cleanText(queryParams.get('status'), 30);
    const gradeFilter = cleanText(queryParams.get('grade'), 30);

    return store.data.participants
      .filter((p) => {
        if (statusFilter && statusFilter !== 'all' && p.status !== statusFilter) {
          return false;
        }
        if (gradeFilter && gradeFilter !== 'all' && p.grade !== gradeFilter) {
          return false;
        }
        if (search) {
          const haystack = [p.code, p.fullName, p.email, p.phone, p.city, p.school, p.grade]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(search)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  function serveStatic(pathname, res) {
    const safeRelative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const resolved = path.resolve(PUBLIC_DIR, safeRelative);
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    let targetPath = resolved;
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      // Fallback to SPA shell for unknown frontend routes
      targetPath = path.join(PUBLIC_DIR, 'index.html');
    }

    const ext = path.extname(targetPath);
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(targetPath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  }

  async function handleRequest(req, res) {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';

      // 0. Health check for Render / hosting
      if (method === 'GET' && pathname === '/healthz') {
        return sendJson(res, 200, { ok: true });
      }

      // 1. Public Olympiad & Auto-close Status
      if (method === 'GET' && pathname === '/api/public/status') {
        const status = getRegistrationStatus(store.data);
        return sendJson(res, 200, status);
      }

      // 2. Public Registration -> auto-login & enter profile
      if (method === 'POST' && pathname === '/api/auth/register') {
        const regStatus = getRegistrationStatus(store.data);
        if (!regStatus.isOpen) {
          const msgByReason = {
            manually_closed: 'რეგისტრაცია დროებით შეჩერებულია ორგანიზატორების მიერ',
            deadline_passed: 'რეგისტრაციის ვადა ამოიწურა — რეგისტრაცია ავტომატურად დაიხურა',
            limit_reached: 'მონაწილეთა მაქსიმალური რაოდენობა შეივსო — რეგისტრაცია ავტომატურად დაიხურა',
          };
          return sendJson(res, 403, {
            error: msgByReason[regStatus.reason] || 'რეგისტრაცია დახურულია',
            registrationStatus: regStatus,
          });
        }

        const body = await readJsonBody(req);
        const fullName = cleanText(body.fullName, 120);
        const email = normalizeEmail(body.email);
        const password = String(body.password || '');
        const phone = cleanText(body.phone, 40);
        const city = cleanText(body.city, 80);
        const school = cleanText(body.school, 160);
        const grade = cleanText(body.grade, 40);
        const consent = Boolean(body.consent);

        if (!fullName || !email || !phone || !city || !school || !grade) {
          return sendJson(res, 400, { error: 'გთხოვთ, შეავსოთ ყველა სავალდებულო ველი' });
        }
        if (!isValidEmail(email)) {
          return sendJson(res, 400, { error: 'ელ-ფოსტის ფორმატი არასწორია' });
        }
        if (password.length < 6) {
          return sendJson(res, 400, { error: 'პაროლი უნდა შეიცავდეს მინიმუმ 6 სიმბოლოს' });
        }
        if (!consent) {
          return sendJson(res, 400, { error: 'აუცილებელია პერსონალური მონაცემების დამუშავებაზე თანხმობა' });
        }

        const existingUser = store.data.users.find((u) => u.email === email);
        const existingParticipant = store.data.participants.find((p) => p.email === email);
        if (existingUser || existingParticipant) {
          return sendJson(res, 409, { error: 'ამ ელ-ფოსტით მონაწილე უკვე რეგისტრირებულია' });
        }

        const now = new Date().toISOString();
        const userId = crypto.randomUUID();
        const user = {
          id: userId,
          email,
          fullName,
          passwordHash: hashPassword(password),
          role: 'participant',
          createdAt: now,
        };

        const participant = {
          id: crypto.randomUUID(),
          userId,
          code: store.nextCode(),
          fullName,
          email,
          phone,
          city,
          school,
          grade,
          status: 'pending',
          organizerNote: '',
          createdAt: now,
          updatedAt: now,
        };

        store.data.users.push(user);
        store.data.participants.push(participant);
        store.save();

        const token = createSessionForUser(user.id);
        return sendJson(
          res,
          201,
          {
            user: sanitizeUser(user),
            profile: participant,
            registrationStatus: getRegistrationStatus(store.data),
          },
          { 'Set-Cookie': buildSessionCookie(token, undefined, { secure: isHttpsRequest(req) }) }
        );
      }

      // 3. Login
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const email = normalizeEmail(body.email);
        const password = String(body.password || '');

        if (!email || !password) {
          return sendJson(res, 400, { error: 'შეიყვანეთ ელ-ფოსტა და პაროლი' });
        }

        const user = store.data.users.find((u) => u.email === email);
        if (!user || !verifyPassword(password, user.passwordHash)) {
          return sendJson(res, 401, { error: 'ელ-ფოსტა ან პაროლი არასწორია' });
        }

        const token = createSessionForUser(user.id);
        const profile = store.data.participants.find((p) => p.userId === user.id) || null;

        return sendJson(
          res,
          200,
          {
            user: sanitizeUser(user),
            profile,
          },
          { 'Set-Cookie': buildSessionCookie(token, undefined, { secure: isHttpsRequest(req) }) }
        );
      }

      // 4. Logout
      if (method === 'POST' && pathname === '/api/auth/logout') {
        const ctx = getAuthContext(req);
        if (ctx) {
          store.data.sessions = store.data.sessions.filter((s) => s.token !== ctx.token);
          store.save();
        }
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildClearSessionCookie({ secure: isHttpsRequest(req) }) }
        );
      }

      // 5. Current authenticated user & own profile
      if (method === 'GET' && pathname === '/api/me') {
        const ctx = requireAuth(req, res);
        if (!ctx) return;

        const profile = store.data.participants.find((p) => p.userId === ctx.user.id) || null;
        return sendJson(res, 200, {
          user: sanitizeUser(ctx.user),
          profile,
        });
      }

      // 6. Participant updates own profile fields (while registration is open)
      if (method === 'PATCH' && pathname === '/api/me/profile') {
        const ctx = requireAuth(req, res);
        if (!ctx) return;

        const profile = store.data.participants.find((p) => p.userId === ctx.user.id);
        if (!profile) {
          return sendJson(res, 404, { error: 'მონაწილის პროფილი ვერ მოიძებნა' });
        }

        const regStatus = getRegistrationStatus(store.data);
        if (!regStatus.isOpen && !isOrganizerRole(ctx.user.role)) {
          return sendJson(res, 403, {
            error: 'რეგისტრაციის დასრულების შემდეგ მონაცემების შეცვლა დაბლოკილია',
          });
        }

        const body = await readJsonBody(req);
        const fullName = cleanText(body.fullName, 120);
        const phone = cleanText(body.phone, 40);
        const city = cleanText(body.city, 80);
        const school = cleanText(body.school, 160);
        const grade = cleanText(body.grade, 40);

        if (!fullName || !phone || !city || !school || !grade) {
          return sendJson(res, 400, { error: 'ყველა სავალდებულო ველი შევსებული უნდა იყოს' });
        }

        profile.fullName = fullName;
        profile.phone = phone;
        profile.city = city;
        profile.school = school;
        profile.grade = grade;
        profile.updatedAt = new Date().toISOString();
        ctx.user.fullName = fullName;
        store.save();

        return sendJson(res, 200, {
          user: sanitizeUser(ctx.user),
          profile,
        });
      }

      // 7. Admin/Organizer: List participants table
      if (method === 'GET' && pathname === '/api/admin/participants') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const items = filterParticipants(parsedUrl.searchParams);
        const summary = {
          total: store.data.participants.length,
          confirmed: store.data.participants.filter((p) => p.status === 'confirmed').length,
          pending: store.data.participants.filter((p) => p.status === 'pending').length,
          rejected: store.data.participants.filter((p) => p.status === 'rejected').length,
        };

        return sendJson(res, 200, {
          participants: items,
          summary,
          registrationStatus: getRegistrationStatus(store.data),
        });
      }

      // 8. Admin/Organizer: Export participants CSV
      if (method === 'GET' && pathname === '/api/admin/participants/export') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const items = filterParticipants(parsedUrl.searchParams);
        const statusLabels = {
          pending: 'მოლოდინში',
          confirmed: 'დადასტურებული',
          rejected: 'უარყოფილი',
        };

        const headerRow = [
          'კოდი',
          'სახელი და გვარი',
          'ელ-ფოსტა',
          'ტელეფონი',
          'ქალაქი',
          'სკოლა / სასწავლებელი',
          'კლასი / კურსი',
          'სტატუსი',
          'ორგანიზატორის შენიშვნა',
          'რეგისტრაციის თარიღი',
        ]
          .map(csvEscape)
          .join(',');

        const rows = items.map((p) =>
          [
            p.code,
            p.fullName,
            p.email,
            p.phone,
            p.city,
            p.school,
            p.grade,
            statusLabels[p.status] || p.status,
            p.organizerNote || '',
            p.createdAt,
          ]
            .map(csvEscape)
            .join(',')
        );

        const csvContent = `\uFEFF${[headerRow, ...rows].join('\r\n')}`;
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="monawileebi.csv"',
          'Cache-Control': 'no-store',
        });
        res.end(csvContent);
        return;
      }

      // 9. Admin/Organizer: Manually add a participant
      if (method === 'POST' && pathname === '/api/admin/participants') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const body = await readJsonBody(req);
        const fullName = cleanText(body.fullName, 120);
        const email = normalizeEmail(body.email);
        const phone = cleanText(body.phone, 40);
        const city = cleanText(body.city, 80);
        const school = cleanText(body.school, 160);
        const grade = cleanText(body.grade, 40);
        const status = VALID_STATUSES.has(body.status) ? body.status : 'confirmed';
        const organizerNote = cleanText(body.organizerNote, 300);
        const initialPassword = String(body.password || 'student123');

        if (!fullName || !email || !phone || !city || !school || !grade) {
          return sendJson(res, 400, { error: 'შეავსეთ მონაწილის ყველა სავალდებულო ველი' });
        }
        if (!isValidEmail(email)) {
          return sendJson(res, 400, { error: 'ელ-ფოსტის ფორმატი არასწორია' });
        }
        if (
          store.data.users.some((u) => u.email === email) ||
          store.data.participants.some((p) => p.email === email)
        ) {
          return sendJson(res, 409, { error: 'ამ ელ-ფოსტით მონაწილე უკვე არსებობს' });
        }

        const now = new Date().toISOString();
        const userId = crypto.randomUUID();
        store.data.users.push({
          id: userId,
          email,
          fullName,
          passwordHash: hashPassword(initialPassword),
          role: 'participant',
          createdAt: now,
        });

        const participant = {
          id: crypto.randomUUID(),
          userId,
          code: store.nextCode(),
          fullName,
          email,
          phone,
          city,
          school,
          grade,
          status,
          organizerNote,
          createdAt: now,
          updatedAt: now,
        };

        store.data.participants.push(participant);
        store.save();

        return sendJson(res, 201, { participant });
      }

      // 10. Admin/Organizer: Update participant by ID
      const participantMatch = pathname.match(/^\/api\/admin\/participants\/([^/]+)$/);
      if (participantMatch && method === 'PATCH') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const targetId = participantMatch[1];
        const participant = store.data.participants.find((p) => p.id === targetId);
        if (!participant) {
          return sendJson(res, 404, { error: 'მონაწილე ვერ მოიძებნა' });
        }

        const body = await readJsonBody(req);

        if (body.fullName !== undefined) {
          const v = cleanText(body.fullName, 120);
          if (!v) return sendJson(res, 400, { error: 'სახელი და გვარი ცარიელი ვერ იქნება' });
          participant.fullName = v;
        }
        if (body.phone !== undefined) {
          const v = cleanText(body.phone, 40);
          if (!v) return sendJson(res, 400, { error: 'ტელეფონი ცარიელი ვერ იქნება' });
          participant.phone = v;
        }
        if (body.city !== undefined) {
          const v = cleanText(body.city, 80);
          if (!v) return sendJson(res, 400, { error: 'ქალაქი ცარიელი ვერ იქნება' });
          participant.city = v;
        }
        if (body.school !== undefined) {
          const v = cleanText(body.school, 160);
          if (!v) return sendJson(res, 400, { error: 'სკოლა ცარიელი ვერ იქნება' });
          participant.school = v;
        }
        if (body.grade !== undefined) {
          const v = cleanText(body.grade, 40);
          if (!v) return sendJson(res, 400, { error: 'კლასი ცარიელი ვერ იქნება' });
          participant.grade = v;
        }
        if (body.status !== undefined) {
          if (!VALID_STATUSES.has(body.status)) {
            return sendJson(res, 400, { error: 'არასწორი სტატუსი' });
          }
          participant.status = body.status;
        }
        if (body.organizerNote !== undefined) {
          participant.organizerNote = cleanText(body.organizerNote, 300);
        }

        participant.updatedAt = new Date().toISOString();

        const linkedUser = store.data.users.find((u) => u.id === participant.userId);
        if (linkedUser) {
          linkedUser.fullName = participant.fullName;
        }

        store.save();
        return sendJson(res, 200, { participant });
      }

      // 11. Admin/Organizer: Delete participant by ID
      if (participantMatch && method === 'DELETE') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const targetId = participantMatch[1];
        const idx = store.data.participants.findIndex((p) => p.id === targetId);
        if (idx === -1) {
          return sendJson(res, 404, { error: 'მონაწილე ვერ მოიძებნა' });
        }

        const [removed] = store.data.participants.splice(idx, 1);
        store.data.users = store.data.users.filter(
          (u) => !(u.id === removed.userId && u.role === 'participant')
        );
        store.data.sessions = store.data.sessions.filter((s) => s.userId !== removed.userId);
        store.save();

        return sendJson(res, 200, { deletedId: targetId });
      }

      // 12. Admin/Organizer: Auto-close registration settings
      if (method === 'GET' && pathname === '/api/admin/settings') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        return sendJson(res, 200, {
          settings: store.data.settings,
          registrationStatus: getRegistrationStatus(store.data),
        });
      }

      if (method === 'PATCH' && pathname === '/api/admin/settings') {
        const ctx = requireOrganizer(req, res);
        if (!ctx) return;

        const body = await readJsonBody(req);
        if (body.deadline !== undefined) {
          const parsedDate = new Date(body.deadline);
          if (Number.isNaN(parsedDate.getTime())) {
            return sendJson(res, 400, { error: 'ვადის თარიღი არასწორია' });
          }
          store.data.settings.deadline = parsedDate.toISOString();
        }
        if (body.maxParticipants !== undefined) {
          if (body.maxParticipants === null || body.maxParticipants === '') {
            store.data.settings.maxParticipants = null;
          } else {
            const num = Number(body.maxParticipants);
            if (!Number.isInteger(num) || num < 1) {
              return sendJson(res, 400, { error: 'მონაწილეთა ლიმიტი უნდა იყოს დადებითი მთელი რიცხვი' });
            }
            store.data.settings.maxParticipants = num;
          }
        }
        if (body.manualClosed !== undefined) {
          store.data.settings.manualClosed = Boolean(body.manualClosed);
        }
        if (body.olympiadTitle !== undefined) {
          const v = cleanText(body.olympiadTitle, 140);
          if (v) store.data.settings.olympiadTitle = v;
        }
        if (body.eventDateText !== undefined) {
          const v = cleanText(body.eventDateText, 120);
          if (v) store.data.settings.eventDateText = v;
        }

        store.save();
        return sendJson(res, 200, {
          settings: store.data.settings,
          registrationStatus: getRegistrationStatus(store.data),
        });
      }

      // Unknown API route
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'API მისამართი ვერ მოიძებნა' });
      }

      // Static frontend files
      serveStatic(pathname, res);
    } catch (err) {
      if (err && err.message === 'INVALID_JSON') {
        return sendJson(res, 400, { error: 'მონაცემების ფორმატი არასწორია' });
      }
      if (err && err.message === 'BODY_TOO_LARGE') {
        return sendJson(res, 413, { error: 'მოთხოვნის ზომა დასაშვებზე დიდია' });
      }
      console.error('Server error:', err);
      return sendJson(res, 500, { error: 'სერვერის შიდა შეცდომა' });
    }
  }

  const server = http.createServer(handleRequest);
  return { server, store, handleRequest };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createAppServer();
  server.listen(port, host, () => {
    console.log(`Olympiad module listening on http://${host}:${port}`);
  });
}

module.exports = { createAppServer };
