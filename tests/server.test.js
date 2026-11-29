const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const http = require('node:http');

const { createAppServer } = require('../src/server');

function createTestHarness() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olympiad-test-'));
  const dbPath = path.join(tempDir, 'db.json');
  const { handleRequest } = createAppServer({ dbPath });

  async function request(pathname, { method = 'GET', body, cookie, headers: extraHeaders } = {}) {
    const reqStream = new PassThrough();
    const req = new http.IncomingMessage(reqStream);
    req.url = pathname;
    req.method = method;
    req.headers = { 'content-type': 'application/json', ...(extraHeaders || {}) };
    if (cookie) req.headers.cookie = cookie;

    const res = new http.ServerResponse(req);
    const chunks = [];
    let statusCode = 200;
    const responseHeaders = {};

    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        responseHeaders[k.toLowerCase()] = v;
      }
      return origWriteHead(code, hdrs);
    };

    res.write = (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };

    const done = new Promise((resolve) => {
      res.end = (chunk) => {
        if (chunk) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        statusCode = res.statusCode || statusCode;
        const setCookieHeader =
          responseHeaders['set-cookie'] || res.getHeader('set-cookie');
        const cookieStr = Array.isArray(setCookieHeader)
          ? setCookieHeader[0]
          : setCookieHeader;
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // non-JSON response (CSV or HTML)
        }
        resolve({
          status: statusCode,
          json,
          text,
          setCookie: cookieStr ? String(cookieStr) : null,
          cookie: cookieStr ? String(cookieStr).split(';')[0] : null,
        });
      };
    });

    const handlerPromise = handleRequest(req, res);
    if (body !== undefined) {
      req.push(JSON.stringify(body));
    }
    req.push(null);

    await handlerPromise;
    return done;
  }

  return {
    request,
    cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
  };
}

test('serves Georgian HTML and protects admin table from participants', async () => {
  const app = createTestHarness();
  try {
    const health = await app.request('/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const html = await app.request('/');
    assert.equal(html.status, 200);
    assert.ok(html.text.includes('lang="ka"'));
    assert.ok(html.text.includes('მონაწილის რეგისტრაცია'));

    const pub = await app.request('/api/public/status');
    assert.equal(pub.status, 200);
    assert.equal(pub.json.isOpen, true);
    assert.equal(pub.json.participants, undefined);

    // Unauthenticated admin access must fail with 401
    const unauthAdmin = await app.request('/api/admin/participants');
    assert.equal(unauthAdmin.status, 401);

    // Register new participant
    const reg = await app.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'დავით აბაშიძე',
        email: 'davit@example.ge',
        password: 'password123',
        phone: '+995 555 12 34 56',
        city: 'ბათუმი',
        school: 'ბათუმის №2 საჯარო სკოლა',
        grade: '11',
        consent: true,
      },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.cookie);
    assert.equal(reg.json.user.role, 'participant');
    assert.equal(reg.json.profile.fullName, 'დავით აბაშიძე');
    assert.equal(reg.json.profile.status, 'pending');

    // Auto-logged session works for /api/me
    const me = await app.request('/api/me', { cookie: reg.cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.profile.code, reg.json.profile.code);

    // Participant can update own profile while registration is open
    const updated = await app.request('/api/me/profile', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: {
        fullName: 'დავით აბაშიძე',
        phone: '+995 555 99 88 77',
        city: 'ბათუმი',
        school: 'ბათუმის №3 საჯარო სკოლა',
        grade: '12',
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.profile.grade, '12');

    // Participant is forbidden from viewing the admin table or CSV export
    const forbiddenTable = await app.request('/api/admin/participants', {
      cookie: reg.cookie,
    });
    assert.equal(forbiddenTable.status, 403);

    const forbiddenExport = await app.request('/api/admin/participants/export', {
      cookie: reg.cookie,
    });
    assert.equal(forbiddenExport.status, 403);
  } finally {
    app.cleanup();
  }
});

test('organizer can manage participants table, export CSV, and configure auto-close', async () => {
  const app = createTestHarness();
  try {
    const login = await app.request('/api/auth/login', {
      method: 'POST',
      body: { email: 'organizer@olympiad.ge', password: 'org123' },
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.role, 'organizer');
    const orgCookie = login.cookie;

    // View participants table
    const list = await app.request('/api/admin/participants', { cookie: orgCookie });
    assert.equal(list.status, 200);
    assert.equal(list.json.participants.length, 2);

    // Manually add participant
    const added = await app.request('/api/admin/participants', {
      method: 'POST',
      cookie: orgCookie,
      body: {
        fullName: 'ანა კვარაცხელია',
        email: 'ana@example.ge',
        phone: '+995 591 00 11 22',
        city: 'ზუგდიდი',
        school: 'ზუგდიდის №1 სკოლა',
        grade: '9',
        status: 'confirmed',
        organizerNote: 'ოლიმპიადის პრიზიორი',
      },
    });
    assert.equal(added.status, 201);
    const addedId = added.json.participant.id;

    // Update participant status
    const patched = await app.request(`/api/admin/participants/${addedId}`, {
      method: 'PATCH',
      cookie: orgCookie,
      body: { status: 'rejected', organizerNote: 'დუბლიკატი' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.participant.status, 'rejected');

    // CSV export includes BOM and Georgian headers
    const csv = await app.request('/api/admin/participants/export', { cookie: orgCookie });
    assert.equal(csv.status, 200);
    assert.ok(csv.text.startsWith('\uFEFF'));
    assert.ok(csv.text.includes('სახელი და გვარი'));
    assert.ok(csv.text.includes('ანა კვარაცხელია'));

    // Auto-close by deadline in the past
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const setPast = await app.request('/api/admin/settings', {
      method: 'PATCH',
      cookie: orgCookie,
      body: { deadline: pastIso },
    });
    assert.equal(setPast.status, 200);
    assert.equal(setPast.json.registrationStatus.isOpen, false);
    assert.equal(setPast.json.registrationStatus.reason, 'deadline_passed');

    const blockedReg = await app.request('/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'გიორგი ლომიძე',
        email: 'giorgi@example.ge',
        password: 'password123',
        phone: '+995 599 00 00 00',
        city: 'გორი',
        school: 'გორის №5 სკოლა',
        grade: '10',
        consent: true,
      },
    });
    assert.equal(blockedReg.status, 403);

    // Reopen deadline, then test auto-close by maxParticipants limit (currently 3 participants)
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const setCap = await app.request('/api/admin/settings', {
      method: 'PATCH',
      cookie: orgCookie,
      body: { deadline: futureIso, maxParticipants: 3 },
    });
    assert.equal(setCap.status, 200);
    assert.equal(setCap.json.registrationStatus.isOpen, false);
    assert.equal(setCap.json.registrationStatus.reason, 'limit_reached');

    // Delete participant frees a spot and reopens registration
    const del = await app.request(`/api/admin/participants/${addedId}`, {
      method: 'DELETE',
      cookie: orgCookie,
    });
    assert.equal(del.status, 200);

    const statusAfterDelete = await app.request('/api/public/status');
    assert.equal(statusAfterDelete.status, 200);
    assert.equal(statusAfterDelete.json.isOpen, true);
    assert.equal(statusAfterDelete.json.remainingSpots, 1);

    // Behind HTTPS proxy (e.g. Render), session cookie sets Secure flag
    const httpsLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'x-forwarded-proto': 'https' },
      body: { email: 'admin@olympiad.ge', password: 'admin123' },
    });
    assert.equal(httpsLogin.status, 200);
    assert.ok(httpsLogin.setCookie && httpsLogin.setCookie.includes('; Secure'));
  } finally {
    app.cleanup();
  }
});
