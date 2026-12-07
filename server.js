// TuTr People: HRMS pilot for TuTr Hyperloop.
// Employee records, leave, attendance, holidays and a directory. Every rule is
// enforced here on the server, inside a database transaction, never in the browser.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8050);
const DB_PATH = process.env.HRMS_DB || path.join(__dirname, 'data', 'tutr.db');
// Weekly off days, 0 = Sunday. Saturday and Sunday by default.
const WEEKLY_OFF = (process.env.HRMS_WEEKLY_OFF || '0,6').split(',').map(Number);
// Demo mode adds a one-click "sign in as" list. Never turn it on for real data.
const DEMO = process.env.HRMS_DEMO === '1';
const SESSION_HOURS = 12;
const MIN_PASSWORD = 10;
const ENTITLEMENT = { casual: 12, sick: 10, earned: 18 };
const TYPES = Object.keys(ENTITLEMENT);
const ROLES = ['employee', 'manager', 'hr'];
const SICK_BACKDATE_DAYS = 7;

if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS department (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS employee (
  id INTEGER PRIMARY KEY,
  emp_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  department_id INTEGER NOT NULL REFERENCES department(id),
  designation TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('employee','manager','hr')),
  manager_id INTEGER REFERENCES employee(id),
  salary INTEGER NOT NULL DEFAULT 0 CHECK (salary >= 0),
  date_joined TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  date_left TEXT,
  password_hash TEXT,
  must_change INTEGER NOT NULL DEFAULT 1,
  CHECK (manager_id IS NULL OR manager_id <> id)
);
CREATE TABLE IF NOT EXISTS holiday (
  date TEXT PRIMARY KEY, name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS attendance (
  employee_id INTEGER NOT NULL REFERENCES employee(id),
  date TEXT NOT NULL,
  clock_in TEXT NOT NULL,
  clock_out TEXT,
  mode TEXT NOT NULL DEFAULT 'office' CHECK (mode IN ('office','wfh')),
  PRIMARY KEY (employee_id, date)
);
CREATE TABLE IF NOT EXISTS leave_balance (
  employee_id INTEGER NOT NULL REFERENCES employee(id),
  year INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('casual','sick','earned')),
  entitled INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (employee_id, year, type),
  CHECK (used >= 0 AND used <= entitled)
);
CREATE TABLE IF NOT EXISTS leave_request (
  id INTEGER PRIMARY KEY,
  employee_id INTEGER NOT NULL REFERENCES employee(id),
  type TEXT NOT NULL CHECK (type IN ('casual','sick','earned')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days INTEGER NOT NULL CHECK (days > 0),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','cancelled')),
  applied_at TEXT NOT NULL,
  decided_by INTEGER REFERENCES employee(id),
  decided_at TEXT,
  decision_comment TEXT,
  CHECK (end_date >= start_date),
  CHECK (decided_by IS NULL OR decided_by <> employee_id OR status = 'cancelled')
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  before TEXT,
  after TEXT
);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS employee_no_delete BEFORE DELETE ON employee
  BEGIN SELECT RAISE(ABORT, 'employees are never deleted, only marked inactive'); END;
`);

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const forbidden = (msg) => new HttpError(403, msg);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const q = (sql) => db.prepare(sql);
const pad = (n) => String(n).padStart(2, '0');
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const nowIso = () => new Date().toISOString();
function parseDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return d;
}
function addDays(s, n) {
  const d = parseDate(s); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const isWeeklyOff = (s) => WEEKLY_OFF.includes(parseDate(s).getUTCDay());
const holidayOn = (s) => q('SELECT name FROM holiday WHERE date = ?').get(s);
// Working days in the period. Weekly offs and company holidays are not counted.
function countDays(start, end) {
  let n = 0;
  for (let s = start; s <= end; s = addDays(s, 1)) {
    if (!isWeeklyOff(s) && !holidayOn(s)) n++;
  }
  return n;
}
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPassword(pw, stored) {
  if (!stored || !pw) return false;
  const [s, h] = stored.split(':');
  return crypto.timingSafeEqual(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 32), Buffer.from(h, 'hex'));
}
const tempPassword = () => crypto.randomBytes(9).toString('base64url');
function audit(actor, action, entity, entityId, before, after) {
  q(`INSERT INTO audit_log (at, actor_id, actor_name, action, entity, entity_id, before, after)
     VALUES (?,?,?,?,?,?,?,?)`).run(
    nowIso(), actor ? actor.id : null, actor ? actor.name : 'system', action, entity, entityId,
    before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after));
}
const getEmp = (id) => q('SELECT * FROM employee WHERE id = ?').get(id);
function hrAdmin(exceptId) {
  return q(`SELECT * FROM employee WHERE role = 'hr' AND active = 1 AND id <> ? ORDER BY id LIMIT 1`)
    .get(exceptId ?? 0);
}
// Who decides this person's leave.
// Reporting manager if there is an active one in the system. Otherwise the HR
// administrator (this covers the two managers, who report to the managing
// director, and teams whose manager has left). The HR administrator's own
// leave goes to the managing director outside the system: null here.
function approverFor(emp) {
  if (emp.role === 'hr') return null;
  if (emp.manager_id) {
    const m = getEmp(emp.manager_id);
    if (m && m.active && m.role === 'manager' && m.id !== emp.id) return m;
  }
  return hrAdmin(emp.id) || null;
}
function ensureBalances(empId, year) {
  for (const t of TYPES) {
    q(`INSERT OR IGNORE INTO leave_balance (employee_id, year, type, entitled, used) VALUES (?,?,?,?,0)`)
      .run(empId, year, t, ENTITLEMENT[t]);
  }
}
function balancesFor(empId, year) {
  ensureBalances(empId, year);
  const rows = q('SELECT type, entitled, used FROM leave_balance WHERE employee_id = ? AND year = ?')
    .all(empId, year);
  const pend = q(`SELECT type, COALESCE(SUM(days),0) AS d FROM leave_request
                  WHERE employee_id = ? AND status = 'pending' AND substr(start_date,1,4) = ?
                  GROUP BY type`).all(empId, String(year));
  const pmap = Object.fromEntries(pend.map((p) => [p.type, p.d]));
  return TYPES.map((t) => {
    const r = rows.find((x) => x.type === t);
    const pending = pmap[t] || 0;
    return { type: t, entitled: r.entitled, used: r.used, pending, available: r.entitled - r.used - pending };
  });
}
function deptName(id) { const d = q('SELECT name FROM department WHERE id = ?').get(id); return d ? d.name : ''; }
function empView(e, withSalary) {
  const m = e.manager_id ? getEmp(e.manager_id) : null;
  const v = {
    id: e.id, emp_code: e.emp_code, name: e.name, email: e.email, phone: e.phone,
    department_id: e.department_id, department: deptName(e.department_id),
    designation: e.designation, role: e.role, manager_id: e.manager_id,
    manager: m ? m.name : null, date_joined: e.date_joined, active: !!e.active, date_left: e.date_left,
  };
  if (withSalary) v.salary = e.salary;
  return v;
}
function approverLabel(emp) {
  const a = approverFor(emp);
  return a ? a.name : 'Managing director (outside this system)';
}
function requestView(r, viewer) {
  const owner = getEmp(r.employee_id);
  const ap = r.status === 'pending' ? approverFor(owner) : null;
  const decider = r.decided_by ? getEmp(r.decided_by) : null;
  return {
    id: r.id, employee_id: r.employee_id, employee: owner.name, department: deptName(owner.department_id),
    type: r.type, start_date: r.start_date, end_date: r.end_date, days: r.days, reason: r.reason,
    status: r.status, applied_at: r.applied_at,
    approver: r.status === 'pending' ? approverLabel(owner) : null,
    decided_by: decider ? decider.name : null, decided_at: r.decided_at, decision_comment: r.decision_comment,
    can_decide: !!(viewer && ap && ap.id === viewer.id && owner.id !== viewer.id),
    can_cancel: !!(viewer && viewer.id === owner.id &&
      (r.status === 'pending' || (r.status === 'approved' && r.start_date > today()))),
  };
}

// ---------- seed (sample people only, no real staff data) ----------
function seed() {
  if (q('SELECT COUNT(*) AS n FROM employee').get().n > 0) return;
  const initial = tempPassword();
  const hash = hashPassword(initial);
  tx(() => {
    for (const [id, name] of [[1, 'People and Administration'], [2, 'Propulsion'], [3, 'Levitation'], [4, 'Pod Systems']]) {
      q('INSERT INTO department (id, name) VALUES (?,?)').run(id, name);
    }
    const people = [
      [1, 'Meenakshi Raman', 1, 'Head of People and Administration', 'hr', null, 95000, '2022-06-01'],
      [2, 'Senthil Kumar', 2, 'Propulsion Lead', 'manager', null, 140000, '2022-02-15'],
      [3, 'Lakshmi Narayanan', 3, 'Levitation Lead', 'manager', null, 145000, '2022-09-05'],
      [4, 'Arun Prakash', 2, 'LIM Design Engineer', 'employee', 2, 78000, '2023-01-16'],
      [5, 'Divya Subramanian', 2, 'Power Electronics Engineer', 'employee', 2, 84000, '2023-07-24'],
      [6, 'Karthik Rajan', 2, 'Test Engineer', 'employee', 2, 62000, '2024-03-04'],
      [7, 'Priya Venkatesh', 3, 'Magnetics Engineer', 'employee', 3, 81000, '2023-05-15'],
      [8, 'Mohammed Irfan', 3, 'Controls Engineer', 'employee', 3, 88000, '2022-11-07'],
      [9, 'Revathi Balan', 3, 'Simulation Engineer', 'employee', 3, 69000, '2024-08-19'],
      [10, 'Anand Krishnan', 4, 'Pod Systems Lead', 'manager', null, 138000, '2022-04-11'],
      [11, 'Sneha Iyer', 4, 'Mechanical Design Engineer', 'employee', 10, 76000, '2023-09-04'],
      [12, 'Vikram Nair', 4, 'Embedded Systems Engineer', 'employee', 10, 82000, '2024-01-08'],
      [13, 'Farah Khan', 4, 'Structures Analyst', 'employee', 10, 71000, '2025-02-17'],
    ];
    const t = today();
    const year = Number(t.slice(0, 4));
    for (const [id, name, dept, desig, role, mgr, salary, joined] of people) {
      const email = name.toLowerCase().replace(/[^a-z]+/g, '.') + '@tutr.example';
      q(`INSERT INTO employee (id, emp_code, name, email, phone, department_id, designation, role,
           manager_id, salary, date_joined, password_hash, must_change) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1)`)
        .run(id, 'TT' + String(id).padStart(3, '0'), name, email, '98400 100' + pad(id), dept, desig, role, mgr, salary, joined, hash);
      ensureBalances(id, year);
      audit(null, 'employee.add', 'employee', id, null, { name, role, department: deptName(dept) });
    }
    // Fixed-date national holidays only. HR adds the rest from the Holidays page.
    for (const [date, name] of [
      [`${year}-12-25`, 'Christmas'], [`${year + 1}-01-01`, "New Year's Day"], [`${year + 1}-01-26`, 'Republic Day'],
      [`${year + 1}-05-01`, 'May Day'], [`${year + 1}-08-15`, 'Independence Day'], [`${year + 1}-10-02`, 'Gandhi Jayanti'],
      [`${year + 1}-12-25`, 'Christmas'],
    ]) q('INSERT OR IGNORE INTO holiday (date, name) VALUES (?,?)').run(date, name);

    // A few requests so each role has something to look at.
    const mk = (empId, type, from, to, reason, approverId, comment) => {
      let s = addDays(t, from), e = addDays(t, to);
      if (s.slice(0, 4) !== e.slice(0, 4)) e = s; // keep inside one leave year
      const days = countDays(s, e);
      if (!days) return;
      const y = Number(s.slice(0, 4)); ensureBalances(empId, y);
      const r = q(`INSERT INTO leave_request (employee_id, type, start_date, end_date, days, reason, applied_at)
                   VALUES (?,?,?,?,?,?,?)`).run(empId, type, s, e, days, reason, nowIso());
      const id = Number(r.lastInsertRowid);
      audit(getEmp(empId), 'leave.apply', 'leave_request', id, null, { type, start_date: s, end_date: e, days });
      if (!approverId) return;
      q('UPDATE leave_balance SET used = used + ? WHERE employee_id = ? AND year = ? AND type = ?').run(days, empId, y, type);
      q(`UPDATE leave_request SET status = 'approved', decided_by = ?, decided_at = ?, decision_comment = ? WHERE id = ?`)
        .run(approverId, nowIso(), comment, id);
      audit(getEmp(approverId), 'leave.approve', 'leave_request', id, { status: 'pending' }, { status: 'approved', days_deducted: days });
    };
    mk(4, 'casual', 14, 16, 'Family function in Madurai');
    mk(2, 'earned', 21, 22, 'Personal work');
    mk(11, 'earned', 30, 34, 'Wedding in Kochi');
    mk(7, 'earned', 8, 10, 'Travel to native place', 3, 'Approved. Hand over the test rig notes.');
    mk(12, 'casual', 0, 1, 'Personal work', 10, 'Approved.');
    mk(9, 'sick', -1, 0, 'Fever', 3, 'Get well soon.');

    // Three weeks of attendance so the calendar is not empty.
    const onLeave = (id, d) => q(`SELECT 1 FROM leave_request WHERE employee_id = ? AND status = 'approved'
                                  AND start_date <= ? AND end_date >= ?`).get(id, d, d);
    const at = (d, h, m) => new Date(new Date(`${d}T00:00:00`).getTime() + (h * 60 + m) * 60000);
    for (let k = 0; k <= 21; k++) {
      const d = addDays(t, -k);
      if (isWeeklyOff(d) || holidayOn(d)) continue;
      for (const [id] of people) {
        if (onLeave(id, d) || (id * 7 + k * 13) % 23 === 0) continue;
        const cin = at(d, 9, (id * 11 + k * 17) % 50);
        const mode = (id + k) % 6 === 0 ? 'wfh' : 'office';
        if (k === 0) {
          // Today: leave the HR head and one engineer to clock in live.
          if (id === 1 || id === 4 || id % 3 === 0 || cin > new Date()) continue;
          q('INSERT INTO attendance (employee_id, date, clock_in, mode) VALUES (?,?,?,?)').run(id, d, cin.toISOString(), mode);
        } else {
          q('INSERT INTO attendance (employee_id, date, clock_in, clock_out, mode) VALUES (?,?,?,?,?)')
            .run(id, d, cin.toISOString(), at(d, 18, (id * 5 + k * 7) % 45).toISOString(), mode);
        }
      }
    }
  });
  if (DB_PATH !== ':memory:') {
    const f = path.join(path.dirname(DB_PATH), 'initial-password.txt');
    fs.writeFileSync(f, initial + '\n', { mode: 0o600 });
    console.log(`Sample accounts created. Their shared first password is in ${f}`);
  }
}
seed();

// ---------- sessions ----------
// Email and password sign-in. The session lives on the server and the browser
// only holds an HttpOnly cookie, so nobody can claim to be someone else.
const sessions = new Map(); // sid -> { id, demo, exp }
const SID_RE = /(?:^|;\s*)sid=([a-f0-9]{48})/;
function startSession(res, empId, demo) {
  const sid = crypto.randomBytes(24).toString('hex');
  sessions.set(sid, { id: empId, demo, exp: Date.now() + SESSION_HOURS * 3600e3 });
  res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
}
function currentSession(req) {
  const m = SID_RE.exec(req.headers.cookie || '');
  const s = m && sessions.get(m[1]);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(m[1]); return null; }
  const e = getEmp(s.id);
  if (!e || !e.active) { sessions.delete(m[1]); return null; }
  return { user: e, demo: s.demo };
}
function endSessionsFor(empId) { for (const [k, s] of sessions) if (s.id === empId) sessions.delete(k); }
const loginFails = new Map(); // email -> { n, until }

// ---------- validation ----------
function validateEmployee(body, selfId) {
  const out = {};
  out.name = String(body.name || '').trim();
  if (out.name.length < 2 || out.name.length > 80) throw bad('Name is required.');
  out.email = String(body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw bad('A valid email is required.');
  out.phone = String(body.phone || '').trim().slice(0, 20);
  out.designation = String(body.designation || '').trim().slice(0, 80);
  out.role = body.role;
  if (!ROLES.includes(out.role)) throw bad('Role must be employee, manager or hr.');
  out.department_id = Number(body.department_id);
  if (!q('SELECT 1 FROM department WHERE id = ?').get(out.department_id)) throw bad('Choose a department.');
  out.salary = Number(body.salary);
  if (!Number.isInteger(out.salary) || out.salary < 0) throw bad('Salary must be a whole number of rupees.');
  out.date_joined = String(body.date_joined || '');
  if (!parseDate(out.date_joined)) throw bad('Date of joining must be a valid date.');
  out.manager_id = body.manager_id ? Number(body.manager_id) : null;
  if (out.manager_id) {
    const m = getEmp(out.manager_id);
    if (!m || !m.active || m.role !== 'manager') throw bad('Reporting manager must be an active manager.');
    if (selfId && m.id === selfId) throw bad('An employee cannot report to themselves.');
  }
  return out;
}

// ---------- routes ----------
const routes = [];
const route = (method, re, roles, handler) => routes.push({ method, re, roles, handler });
const ANY = null;

route('GET', /^\/api\/users$/, 'public', () => ({
  demo: DEMO,
  users: !DEMO ? [] : q(`SELECT id, name, role, designation, department_id FROM employee WHERE active = 1 ORDER BY
     CASE role WHEN 'hr' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, department_id, name`).all()
    .map((u) => ({ id: u.id, name: u.name, role: u.role, designation: u.designation, department: deptName(u.department_id) })),
}));

route('POST', /^\/api\/login$/, 'public', ({ body, res }) => {
  const email = String(body.email || '').trim().toLowerCase();
  const f = loginFails.get(email);
  if (f && f.until > Date.now()) throw new HttpError(429, 'Too many wrong attempts. Try again in 5 minutes.');
  const e = q('SELECT * FROM employee WHERE email = ?').get(email);
  if (!e || !e.active || !checkPassword(String(body.password || ''), e.password_hash)) {
    const n = (f ? f.n : 0) + 1;
    loginFails.set(email, { n, until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
    throw new HttpError(401, 'That email and password do not match.');
  }
  loginFails.delete(email);
  startSession(res, e.id, false);
  return { ok: true };
});

route('POST', /^\/api\/demo-login$/, 'public', ({ body, res }) => {
  if (!DEMO) throw forbidden('Demo sign-in is turned off.');
  const e = getEmp(Number(body.employee_id));
  if (!e || !e.active) throw forbidden('This person cannot sign in.');
  startSession(res, e.id, true);
  return { ok: true };
});

route('POST', /^\/api\/logout$/, 'public', ({ req, res }) => {
  const m = SID_RE.exec(req.headers.cookie || '');
  if (m) sessions.delete(m[1]);
  res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  return { ok: true };
});

route('POST', /^\/api\/password$/, ANY, ({ user, body, session }) => tx(() => {
  if (session.demo) throw bad('Demo sign-in cannot change passwords. Sign in with email and password.');
  const next = String(body.next || '');
  if (!checkPassword(String(body.current || ''), user.password_hash)) throw bad('Your current password is not right.');
  if (next.length < MIN_PASSWORD) throw bad(`Use at least ${MIN_PASSWORD} characters.`);
  if (checkPassword(next, user.password_hash)) throw bad('Choose a password you have not used here before.');
  q('UPDATE employee SET password_hash = ?, must_change = 0 WHERE id = ?').run(hashPassword(next), user.id);
  audit(user, 'password.change', 'employee', user.id, null, null);
  return { ok: true };
}));

route('GET', /^\/api\/me$/, ANY, ({ user, session }) => {
  const y = Number(today().slice(0, 4));
  return {
    user: empView(user, true), approver: approverLabel(user), today: today(),
    demo: session.demo, must_change: !session.demo && !!user.must_change, min_password: MIN_PASSWORD,
    entitlement: ENTITLEMENT, weekly_off: WEEKLY_OFF,
    balances: { [y]: balancesFor(user.id, y), [y + 1]: balancesFor(user.id, y + 1) },
  };
});

route('GET', /^\/api\/departments$/, ANY, () => q('SELECT id, name FROM department ORDER BY id').all());

route('GET', /^\/api\/leave\/mine$/, ANY, ({ user }) =>
  q('SELECT * FROM leave_request WHERE employee_id = ? ORDER BY id DESC').all(user.id)
    .map((r) => requestView(r, user)));

route('POST', /^\/api\/leave$/, ANY, ({ user, body }) => tx(() => {
  const type = body.type;
  if (!TYPES.includes(type)) throw bad('Choose casual, sick or earned leave.');
  const s = String(body.start_date || ''), e = String(body.end_date || '');
  if (!parseDate(s) || !parseDate(e)) throw bad('Start and end must be valid dates.');
  if (e < s) throw bad('The leave cannot end before it starts.');
  const t = today();
  const earliest = type === 'sick' ? addDays(t, -SICK_BACKDATE_DAYS) : t;
  if (s < earliest) {
    throw bad(type === 'sick'
      ? `Sick leave can be backdated by at most ${SICK_BACKDATE_DAYS} days.`
      : 'Leave cannot start in the past. Only sick leave can be backdated.');
  }
  if (s.slice(0, 4) !== e.slice(0, 4)) throw bad('A request cannot cross the year end. Apply separately for each year.');
  const year = Number(s.slice(0, 4)), thisYear = Number(t.slice(0, 4));
  if (year > thisYear + 1) throw bad('Leave can be applied for this year or the next only.');
  const reason = String(body.reason || '').trim().slice(0, 300);
  if (!reason) throw bad('Give a reason for the leave.');
  if (!approverFor(user)) {
    throw bad('Your leave is approved by the managing director, who is not in this system. Apply on paper for now.');
  }
  const days = countDays(s, e);
  if (days === 0) throw bad('That period has no working days. Weekends and holidays are not counted.');
  const clash = q(`SELECT id, start_date, end_date, status FROM leave_request
                   WHERE employee_id = ? AND status IN ('pending','approved')
                     AND start_date <= ? AND end_date >= ?`).get(user.id, e, s);
  if (clash) throw new HttpError(409, `This overlaps your ${clash.status} request from ${clash.start_date} to ${clash.end_date}.`);
  const bal = balancesFor(user.id, year).find((b) => b.type === type);
  if (days > bal.available) {
    throw new HttpError(409, `Not enough ${type} leave: you asked for ${days} day(s) and ${bal.available} are available for ${year}` +
      (bal.pending ? ` (${bal.pending} already waiting for approval).` : '.'));
  }
  const r = q(`INSERT INTO leave_request (employee_id, type, start_date, end_date, days, reason, applied_at)
               VALUES (?,?,?,?,?,?,?)`).run(user.id, type, s, e, days, reason, nowIso());
  const id = Number(r.lastInsertRowid);
  audit(user, 'leave.apply', 'leave_request', id, null, { type, start_date: s, end_date: e, days, reason });
  return requestView(q('SELECT * FROM leave_request WHERE id = ?').get(id), user);
}));

route('POST', /^\/api\/leave\/(\d+)\/cancel$/, ANY, ({ user, params }) => tx(() => {
  const r = q('SELECT * FROM leave_request WHERE id = ?').get(Number(params[0]));
  if (!r || r.employee_id !== user.id) throw forbidden('You can cancel only your own leave.');
  if (r.status === 'pending') {
    q(`UPDATE leave_request SET status = 'cancelled', decided_at = ? WHERE id = ?`).run(nowIso(), r.id);
    audit(user, 'leave.cancel', 'leave_request', r.id, { status: 'pending' }, { status: 'cancelled' });
  } else if (r.status === 'approved') {
    if (r.start_date <= today()) throw new HttpError(409, 'Approved leave can be cancelled only before it starts.');
    q(`UPDATE leave_balance SET used = used - ? WHERE employee_id = ? AND year = ? AND type = ?`)
      .run(r.days, r.employee_id, Number(r.start_date.slice(0, 4)), r.type);
    q(`UPDATE leave_request SET status = 'cancelled' WHERE id = ?`).run(r.id);
    audit(user, 'leave.cancel', 'leave_request', r.id, { status: 'approved' }, { status: 'cancelled', days_restored: r.days });
  } else {
    throw new HttpError(409, `This request is already ${r.status}.`);
  }
  return { ok: true };
}));

// Manager: requests from own team only. HR administrator: every request.
route('GET', /^\/api\/leave\/inbox$/, ['manager', 'hr'], ({ user }) => {
  const rows = user.role === 'hr'
    ? q('SELECT * FROM leave_request WHERE employee_id <> ? ORDER BY id DESC').all(user.id)
    : q(`SELECT r.* FROM leave_request r JOIN employee e ON e.id = r.employee_id
         WHERE e.manager_id = ? ORDER BY r.id DESC`).all(user.id);
  return rows.map((r) => requestView(r, user));
});

route('POST', /^\/api\/leave\/(\d+)\/decide$/, ['manager', 'hr'], ({ user, params, body }) => tx(() => {
  const decision = body.decision;
  if (decision !== 'approve' && decision !== 'reject') throw bad('Decision must be approve or reject.');
  const comment = String(body.comment || '').trim().slice(0, 300);
  if (decision === 'reject' && !comment) throw bad('Give a reason when you reject a request.');
  const r = q('SELECT * FROM leave_request WHERE id = ?').get(Number(params[0]));
  if (!r) throw new HttpError(404, 'No such request.');
  const owner = getEmp(r.employee_id);
  if (owner.id === user.id) throw forbidden('Nobody can approve their own leave.');
  const ap = approverFor(owner);
  if (!ap || ap.id !== user.id) throw forbidden('You can decide leave only for your own team.');
  if (r.status !== 'pending') throw new HttpError(409, `This request is already ${r.status}.`);
  if (decision === 'approve') {
    const year = Number(r.start_date.slice(0, 4));
    ensureBalances(owner.id, year);
    const b = q('SELECT entitled, used FROM leave_balance WHERE employee_id = ? AND year = ? AND type = ?')
      .get(owner.id, year, r.type);
    if (r.days > b.entitled - b.used) {
      throw new HttpError(409, `Cannot approve: ${owner.name} has only ${b.entitled - b.used} day(s) of ${r.type} leave left.`);
    }
    // Balance and status change in the same transaction.
    q('UPDATE leave_balance SET used = used + ? WHERE employee_id = ? AND year = ? AND type = ?')
      .run(r.days, owner.id, year, r.type);
    q(`UPDATE leave_request SET status = 'approved', decided_by = ?, decided_at = ?, decision_comment = ? WHERE id = ?`)
      .run(user.id, nowIso(), comment, r.id);
    audit(user, 'leave.approve', 'leave_request', r.id, { status: 'pending', used: b.used },
      { status: 'approved', employee: owner.name, type: r.type, days_deducted: r.days, used: b.used + r.days, comment });
  } else {
    q(`UPDATE leave_request SET status = 'rejected', decided_by = ?, decided_at = ?, decision_comment = ? WHERE id = ?`)
      .run(user.id, nowIso(), comment, r.id);
    audit(user, 'leave.reject', 'leave_request', r.id, { status: 'pending' },
      { status: 'rejected', employee: owner.name, comment });
  }
  return requestView(q('SELECT * FROM leave_request WHERE id = ?').get(r.id), user);
}));

// Manager: own team, without salary. HR: not used (see /api/employees).
route('GET', /^\/api\/team$/, ['manager'], ({ user }) => {
  const y = Number(today().slice(0, 4));
  return q('SELECT * FROM employee WHERE manager_id = ? ORDER BY active DESC, name').all(user.id)
    .map((e) => ({ ...empView(e, false), balances: balancesFor(e.id, y) }));
});

route('GET', /^\/api\/employees$/, ['hr'], () => {
  const y = Number(today().slice(0, 4));
  return q('SELECT * FROM employee ORDER BY active DESC, department_id, name').all()
    .map((e) => ({ ...empView(e, true), balances: balancesFor(e.id, y) }));
});

route('POST', /^\/api\/employees$/, ['hr'], ({ user, body }) => tx(() => {
  const v = validateEmployee(body, null);
  if (q('SELECT 1 FROM employee WHERE email = ?').get(v.email)) throw new HttpError(409, 'That email is already in use.');
  const next = q('SELECT COALESCE(MAX(id),0) + 1 AS n FROM employee').get().n;
  const temp = tempPassword();
  const r = q(`INSERT INTO employee (emp_code, name, email, phone, department_id, designation, role,
                 manager_id, salary, date_joined, password_hash, must_change) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`)
    .run('TT' + String(next).padStart(3, '0'), v.name, v.email, v.phone, v.department_id, v.designation,
      v.role, v.manager_id, v.salary, v.date_joined, hashPassword(temp));
  const id = Number(r.lastInsertRowid);
  ensureBalances(id, Number(today().slice(0, 4)));
  audit(user, 'employee.add', 'employee', id, null, v);
  return { ...empView(getEmp(id), true), temp_password: temp };
}));

route('PATCH', /^\/api\/employees\/(\d+)$/, ['hr'], ({ user, params, body }) => tx(() => {
  const e = getEmp(Number(params[0]));
  if (!e) throw new HttpError(404, 'No such employee.');
  const v = validateEmployee(body, e.id);
  if (e.id === user.id && v.role !== 'hr') throw bad('You cannot remove your own HR administrator role.');
  if (q('SELECT 1 FROM employee WHERE email = ? AND id <> ?').get(v.email, e.id)) throw new HttpError(409, 'That email is already in use.');
  const before = {}, after = {};
  for (const k of Object.keys(v)) if (v[k] !== e[k]) { before[k] = e[k]; after[k] = v[k]; }
  if (!Object.keys(after).length) return empView(e, true);
  q(`UPDATE employee SET name=?, email=?, phone=?, department_id=?, designation=?, role=?, manager_id=?,
       salary=?, date_joined=? WHERE id=?`)
    .run(v.name, v.email, v.phone, v.department_id, v.designation, v.role, v.manager_id, v.salary, v.date_joined, e.id);
  audit(user, 'employee.edit', 'employee', e.id, before, after);
  return empView(getEmp(e.id), true);
}));

route('POST', /^\/api\/employees\/(\d+)\/deactivate$/, ['hr'], ({ user, params }) => tx(() => {
  const e = getEmp(Number(params[0]));
  if (!e) throw new HttpError(404, 'No such employee.');
  if (e.id === user.id) throw bad('You cannot deactivate yourself.');
  if (!e.active) throw new HttpError(409, 'Already inactive.');
  q('UPDATE employee SET active = 0, date_left = ? WHERE id = ?').run(today(), e.id);
  endSessionsFor(e.id);
  const pending = q(`SELECT id FROM leave_request WHERE employee_id = ? AND status = 'pending'`).all(e.id);
  for (const p of pending) {
    q(`UPDATE leave_request SET status = 'cancelled', decided_at = ?, decision_comment = ? WHERE id = ?`)
      .run(nowIso(), 'Cancelled automatically: employee marked inactive.', p.id);
    audit(user, 'leave.cancel', 'leave_request', p.id, { status: 'pending' }, { status: 'cancelled', why: 'employee deactivated' });
  }
  const rerouted = q(`SELECT COUNT(*) AS n FROM leave_request r JOIN employee x ON x.id = r.employee_id
                      WHERE x.manager_id = ? AND r.status = 'pending'`).get(e.id).n;
  audit(user, 'employee.deactivate', 'employee', e.id, { active: true },
    { active: false, date_left: today(), own_pending_cancelled: pending.length, team_pending_moved_to_hr: rerouted });
  return empView(getEmp(e.id), true);
}));

route('POST', /^\/api\/employees\/(\d+)\/reactivate$/, ['hr'], ({ user, params }) => tx(() => {
  const e = getEmp(Number(params[0]));
  if (!e) throw new HttpError(404, 'No such employee.');
  if (e.active) throw new HttpError(409, 'Already active.');
  q('UPDATE employee SET active = 1, date_left = NULL WHERE id = ?').run(e.id);
  audit(user, 'employee.reactivate', 'employee', e.id, { active: false, date_left: e.date_left }, { active: true });
  return empView(getEmp(e.id), true);
}));

route('GET', /^\/api\/audit$/, ['hr'], () =>
  q('SELECT * FROM audit_log ORDER BY id DESC LIMIT 500').all().map((a) => ({
    ...a, before: a.before ? JSON.parse(a.before) : null, after: a.after ? JSON.parse(a.after) : null,
  })));

route('POST', /^\/api\/employees\/(\d+)\/reset-password$/, ['hr'], ({ user, params }) => tx(() => {
  const e = getEmp(Number(params[0]));
  if (!e) throw new HttpError(404, 'No such employee.');
  if (e.id === user.id) throw bad('Change your own password from your profile.');
  const temp = tempPassword();
  q('UPDATE employee SET password_hash = ?, must_change = 1 WHERE id = ?').run(hashPassword(temp), e.id);
  endSessionsFor(e.id);
  audit(user, 'password.reset', 'employee', e.id, null, null);
  return { name: e.name, email: e.email, temp_password: temp };
}));

// ---------- home, attendance, directory, holidays ----------
const hoursBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 360000) / 10;
const attView = (a) => a && ({ date: a.date, clock_in: a.clock_in, clock_out: a.clock_out, mode: a.mode,
  hours: a.clock_out ? hoursBetween(a.clock_in, a.clock_out) : null });
const onApprovedLeave = (empId, d) => !!q(`SELECT 1 FROM leave_request WHERE employee_id = ? AND status = 'approved'
  AND start_date <= ? AND end_date >= ?`).get(empId, d, d);

route('GET', /^\/api\/home$/, ANY, ({ user }) => {
  const t = today();
  const hol = holidayOn(t);
  // Colleagues away today: names only, never the leave type or reason.
  const away = q(`SELECT e.id, e.name, e.designation, e.department_id, r.end_date FROM leave_request r
                  JOIN employee e ON e.id = r.employee_id
                  WHERE r.status = 'approved' AND r.start_date <= ? AND r.end_date >= ? AND e.active = 1 AND e.id <> ?
                  ORDER BY e.name`).all(t, t, user.id)
    .filter((a) => user.role === 'hr' || a.department_id === user.department_id)
    .map((a) => ({ name: a.name, designation: a.designation, back_on: a.end_date }));
  let toDecide = 0;
  if (user.role !== 'employee') {
    for (const r of q(`SELECT employee_id FROM leave_request WHERE status = 'pending' AND employee_id <> ?`).all(user.id)) {
      const ap = approverFor(getEmp(r.employee_id));
      if (ap && ap.id === user.id) toDecide++;
    }
  }
  return {
    today: t, now: nowIso(),
    workday: !isWeeklyOff(t) && !hol, holiday_today: hol ? hol.name : null,
    on_leave_today: onApprovedLeave(user.id, t),
    attendance: attView(q('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(user.id, t)) || null,
    away, to_decide: toDecide,
    my_pending: q(`SELECT COUNT(*) AS n FROM leave_request WHERE employee_id = ? AND status = 'pending'`).get(user.id).n,
    holidays: q('SELECT date, name FROM holiday WHERE date >= ? ORDER BY date LIMIT 4').all(t),
  };
});

route('POST', /^\/api\/attendance\/clock-in$/, ANY, ({ user, body }) => tx(() => {
  const t = today();
  const mode = body.mode === 'wfh' ? 'wfh' : 'office';
  if (q('SELECT 1 FROM attendance WHERE employee_id = ? AND date = ?').get(user.id, t)) {
    throw new HttpError(409, 'You have already clocked in today.');
  }
  if (onApprovedLeave(user.id, t)) throw new HttpError(409, 'You are on approved leave today. Cancel the leave first if you are working.');
  q('INSERT INTO attendance (employee_id, date, clock_in, mode) VALUES (?,?,?,?)').run(user.id, t, nowIso(), mode);
  return attView(q('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(user.id, t));
}));

route('POST', /^\/api\/attendance\/clock-out$/, ANY, ({ user }) => tx(() => {
  const t = today();
  const a = q('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(user.id, t);
  if (!a) throw new HttpError(409, 'Clock in first.');
  if (a.clock_out) throw new HttpError(409, 'You have already clocked out today.');
  q('UPDATE attendance SET clock_out = ? WHERE employee_id = ? AND date = ?').run(nowIso(), user.id, t);
  return attView(q('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(user.id, t));
}));

route('GET', /^\/api\/attendance\/mine$/, ANY, ({ user, url }) => {
  const t = today();
  const m = url.searchParams.get('month') || '';
  const month = /^\d{4}-\d{2}$/.test(m) && parseDate(m + '-01') ? m : t.slice(0, 7);
  const rows = Object.fromEntries(q(`SELECT * FROM attendance WHERE employee_id = ? AND substr(date,1,7) = ?`)
    .all(user.id, month).map((a) => [a.date, a]));
  const days = [];
  const sum = { present: 0, wfh: 0, leave: 0, absent: 0, hours: 0, counted: 0 };
  for (let d = month + '-01'; d.slice(0, 7) === month; d = addDays(d, 1)) {
    const a = rows[d], hol = holidayOn(d);
    let status;
    if (a) status = a.mode === 'wfh' ? 'wfh' : 'present';
    else if (hol) status = 'holiday';
    else if (isWeeklyOff(d)) status = 'off';
    else if (onApprovedLeave(user.id, d)) status = 'leave';
    else if (d > t || d < user.date_joined) status = 'upcoming';
    else if (d === t) status = 'today';
    else status = 'absent';
    if (status in sum) sum[status]++;
    const v = attView(a);
    if (v && v.hours != null) { sum.hours += v.hours; sum.counted++; }
    days.push({ date: d, status, holiday: hol ? hol.name : null, ...(v || {}) });
  }
  return { month, days, summary: { present: sum.present, wfh: sum.wfh, leave: sum.leave, absent: sum.absent,
    avg_hours: sum.counted ? Math.round(sum.hours / sum.counted * 10) / 10 : null } };
});

// Manager: own team today. HR administrator: everyone today.
route('GET', /^\/api\/attendance\/today$/, ['manager', 'hr'], ({ user }) => {
  const t = today();
  const people = user.role === 'hr'
    ? q('SELECT * FROM employee WHERE active = 1 ORDER BY department_id, name').all()
    : q('SELECT * FROM employee WHERE active = 1 AND manager_id = ? ORDER BY name').all(user.id);
  return people.map((e) => {
    const a = q('SELECT * FROM attendance WHERE employee_id = ? AND date = ?').get(e.id, t);
    return { id: e.id, name: e.name, designation: e.designation, department: deptName(e.department_id),
      status: a ? (a.clock_out ? 'done' : a.mode === 'wfh' ? 'wfh' : 'in') : onApprovedLeave(e.id, t) ? 'leave' : 'not_in',
      clock_in: a ? a.clock_in : null, clock_out: a ? a.clock_out : null };
  });
});

// Everyone can look up colleagues. Phone numbers only for HR, your own team and yourself. Never salary.
route('GET', /^\/api\/directory$/, ANY, ({ user }) =>
  q('SELECT * FROM employee WHERE active = 1 ORDER BY department_id, CASE role WHEN \'employee\' THEN 1 ELSE 0 END, name').all()
    .map((e) => {
      const m = e.manager_id ? getEmp(e.manager_id) : null;
      const v = { id: e.id, name: e.name, designation: e.designation, department: deptName(e.department_id),
        email: e.email, manager_id: e.manager_id, manager: m ? m.name : null, role: e.role };
      if (user.role === 'hr' || e.manager_id === user.id || e.id === user.id) v.phone = e.phone;
      return v;
    }));

route('GET', /^\/api\/holidays$/, ANY, () =>
  q('SELECT date, name FROM holiday WHERE date >= ? ORDER BY date').all(today().slice(0, 4) + '-01-01'));

route('POST', /^\/api\/holidays$/, ['hr'], ({ user, body }) => tx(() => {
  const date = String(body.date || ''), name = String(body.name || '').trim().slice(0, 60);
  if (!parseDate(date)) throw bad('Choose a valid date.');
  if (!name) throw bad('Give the holiday a name.');
  if (holidayOn(date)) throw new HttpError(409, 'There is already a holiday on that date.');
  q('INSERT INTO holiday (date, name) VALUES (?,?)').run(date, name);
  audit(user, 'holiday.add', 'holiday', null, null, { date, name });
  return { date, name };
}));

route('DELETE', /^\/api\/holidays\/(\d{4}-\d{2}-\d{2})$/, ['hr'], ({ user, params }) => tx(() => {
  const h = holidayOn(params[0]);
  if (!h) throw new HttpError(404, 'No holiday on that date.');
  q('DELETE FROM holiday WHERE date = ?').run(params[0]);
  audit(user, 'holiday.remove', 'holiday', null, { date: params[0], name: h.name }, null);
  return { ok: true };
}));

// ---------- server ----------
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const OPEN_WHILE_PASSWORD_PENDING = new Set(['/api/me', '/api/password', '/api/logout']);
function send(res, status, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(s);
}
function sendStatic(req, res, pathname) {
  if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
  let file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC + path.sep) || !MIME[path.extname(file)] || !fs.existsSync(file)) file = path.join(PUBLIC, 'index.html');
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext], 'Cache-Control': ext === '.woff2' ? 'public, max-age=604800' : 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'",
  });
  res.end(fs.readFileSync(file));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 100_000) { reject(new HttpError(413, 'Too large.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { const o = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(o && typeof o === 'object' ? o : {}); }
      catch { reject(bad('Body must be JSON.')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (!url.pathname.startsWith('/api/')) return sendStatic(req, res, url.pathname);
    const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
    if (!r) throw new HttpError(404, 'Not found.');
    let body = {};
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw forbidden('Cross-site request refused.');
      if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON.');
      body = await readBody(req);
    }
    let session = null;
    if (r.roles !== 'public') {
      session = currentSession(req);
      if (!session) throw new HttpError(401, 'Please sign in.');
      if (Array.isArray(r.roles) && !r.roles.includes(session.user.role)) throw forbidden('Your role cannot do this.');
      if (session.user.must_change && !session.demo && !OPEN_WHILE_PASSWORD_PENDING.has(url.pathname)) {
        throw forbidden('Set your own password before you continue.');
      }
    }
    const out = r.handler({ req, res, url, session, user: session && session.user, body, params: r.re.exec(url.pathname).slice(1) });
    send(res, 200, out);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Something went wrong on the server.' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`TuTr People running at http://localhost:${PORT}${DEMO ? ' (demo sign-in on)' : ''}`);
});
