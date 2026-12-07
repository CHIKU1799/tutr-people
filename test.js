// Rule checks against a throwaway database. Run: npm test
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 8059, JWKS_PORT = 8058;
const http = require('node:http');
const crypto = require('node:crypto');
// A stand-in for Google's key server, so the token checks can be tested offline.
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwksServer = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }));
}).listen(JWKS_PORT, '127.0.0.1');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function googleToken(claims, key = privateKey) {
  const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64({ iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, email_verified: true, ...claims });
  return `${head}.${body}.${crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key).toString('base64url')}`;
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaveri-hrms-test-'));
const BASE = `http://127.0.0.1:${PORT}/api`;
let pass = 0, fail = 0;
const ok = (cond, name, extra) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + JSON.stringify(extra)}`); };

function client() {
  let cookie = '';
  const call = async (p, method = 'GET', body) => {
    const r = await fetch(BASE + p, {
      method, headers: { 'Content-Type': 'application/json', cookie },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  return call;
}
async function as(id) { const c = client(); await c('/demo-login', 'POST', { employee_id: id }); return c; }
const iso = (d) => d.toISOString().slice(0, 10);
// A Monday at least `weeks` weeks ahead, kept inside the current year when possible.
function monday(weeks) {
  const d = new Date(); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 7 * weeks + ((8 - d.getUTCDay()) % 7));
  return d;
}
const plus = (d, n) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() + n); return x; };

async function main() {
  const hr = await as(1), senthil = await as(2), lakshmi = await as(3);
  const arun = await as(4), divya = await as(5), karthik = await as(6), irfan = await as(8);
  const anon = client();
  let r;

  ok((await anon('/me')).status === 401, 'not signed in: blocked');
  ok((await arun('/employees')).status === 403, 'employee cannot list employees');
  ok((await arun('/leave/inbox')).status === 403, 'employee cannot see approvals');
  ok((await arun('/audit')).status === 403, 'employee cannot read audit log');
  ok((await senthil('/employees')).status === 403, 'manager cannot list all employees');
  ok((await senthil('/audit')).status === 403, 'manager cannot read audit log');

  r = await senthil('/team');
  ok(r.data.length === 3 && r.data.every((e) => e.manager_id === 2), 'manager sees only own team');
  ok(r.data.every((e) => !('salary' in e)), 'manager never sees salary');
  r = await senthil('/leave/inbox');
  ok(r.data.every((x) => [4, 5, 6].includes(x.employee_id)), 'manager inbox holds only own team');
  r = await arun('/leave/mine');
  ok(r.data.every((x) => x.employee_id === 4), 'employee sees only own leave');

  // Use next year so the seeded requests and the year end never get in the way.
  const base = monday(8);
  const mon = iso(base), wed = iso(plus(base, 2)), sat = iso(plus(base, 5)), nextMon = iso(plus(base, 7));
  const year = mon.slice(0, 4);
  const apply = (c, type, s, e) => c('/leave', 'POST', { type, start_date: s, end_date: e, reason: 'test' });

  ok((await apply(divya, 'casual', wed, mon)).status === 400, 'rejects end before start');
  ok((await apply(divya, 'casual', '2020-01-06', '2020-01-07')).status === 400, 'rejects leave in the past');
  ok((await apply(divya, 'sick', mon, iso(plus(base, 14)))).status === 409, 'rejects more than balance (11 sick days of 10)');
  ok((await apply(divya, 'casual', iso(plus(base, 6)), iso(plus(base, 6)))).status === 400, 'rejects a weekend-only request');

  r = await apply(divya, 'casual', mon, nextMon);
  ok(r.status === 200 && r.data.days === 6, 'Mon to next Mon counts 6 days (weekend skipped)', r.data);
  const dReq = r.data.id;
  ok(r.data.approver === 'Senthil Kumar', 'employee request goes to reporting manager');
  ok((await apply(divya, 'earned', wed, wed)).status === 409, 'rejects overlap with pending request');
  ok((await apply(divya, 'casual', iso(plus(base, 14)), iso(plus(base, 22)))).status === 409, 'pending days are held (6 + 7 > 12)');

  ok((await divya(`/leave/${dReq}/decide`, 'POST', { decision: 'approve' })).status === 403, 'employee cannot approve own leave');
  ok((await lakshmi(`/leave/${dReq}/decide`, 'POST', { decision: 'approve' })).status === 403, 'other manager cannot approve');
  ok((await hr(`/leave/${dReq}/decide`, 'POST', { decision: 'approve' })).status === 403, 'HR cannot override an active manager');
  ok((await senthil(`/leave/${dReq}/decide`, 'POST', { decision: 'reject' })).status === 400, 'reject needs a reason');

  r = await senthil(`/leave/${dReq}/decide`, 'POST', { decision: 'approve', comment: 'ok' });
  ok(r.status === 200 && r.data.status === 'approved', 'own manager approves');
  r = await divya('/me');
  let b = r.data.balances[year].find((x) => x.type === 'casual');
  ok(b.used === 6 && b.available === 6, 'balance drops on approval', b);
  ok((await senthil(`/leave/${dReq}/decide`, 'POST', { decision: 'approve' })).status === 409, 'cannot approve twice');
  ok((await apply(divya, 'sick', wed, wed)).status === 409, 'rejects overlap with approved request');
  ok((await arun(`/leave/${dReq}/cancel`, 'POST')).status === 403, "cannot cancel someone else's leave");
  ok((await divya(`/leave/${dReq}/cancel`, 'POST')).status === 200, 'owner cancels approved future leave');
  r = await divya('/me');
  b = r.data.balances[year].find((x) => x.type === 'casual');
  ok(b.used === 0 && b.available === 12, 'cancel restores balance', b);

  // Manager's own leave goes to HR, never to self.
  r = await apply(senthil, 'casual', mon, wed);
  ok(r.status === 200 && r.data.approver === 'Meenakshi Raman', "manager's leave goes to HR administrator");
  const sReq = r.data.id;
  ok((await senthil(`/leave/${sReq}/decide`, 'POST', { decision: 'approve' })).status === 403, 'manager cannot approve own leave');
  ok((await lakshmi(`/leave/${sReq}/decide`, 'POST', { decision: 'approve' })).status === 403, "peer manager cannot approve a manager's leave");
  ok((await hr(`/leave/${sReq}/decide`, 'POST', { decision: 'approve' })).status === 200, "HR approves manager's leave");
  ok((await apply(hr, 'casual', mon, wed)).status === 400, 'HR leave is sent to the MD outside the system');

  // Two pending requests that together exceed the balance cannot both be filed.
  r = await apply(irfan, 'sick', mon, iso(plus(base, 7)));
  ok(r.status === 200 && r.data.days === 6, 'irfan files 6 sick days');
  ok((await apply(irfan, 'sick', iso(plus(base, 8)), iso(plus(base, 14)))).status === 409, 'second request of 5 sick days refused (10 total)');
  ok((await lakshmi(`/leave/${r.data.id}/decide`, 'POST', { decision: 'reject', comment: 'audit week' })).data.status === 'rejected', 'manager rejects with reason');

  // HR: records.
  r = await hr('/employees', 'POST', { name: 'Test Person', email: 'test.person@kaveri.example', phone: '1', designation: 'Helper',
    role: 'employee', department_id: 2, manager_id: 2, salary: 20000, date_joined: '2026-01-05' });
  ok(r.status === 200, 'HR adds employee', r.data);
  const newId = r.data.id;
  ok((await hr('/employees', 'POST', { name: 'Dup', email: 'test.person@kaveri.example', role: 'employee', department_id: 2, salary: 1, date_joined: '2026-01-05' })).status === 409, 'duplicate email refused');
  ok((await hr(`/employees/${newId}`, 'PATCH', { name: 'Test Person', email: 'test.person@kaveri.example', phone: '1', designation: 'Helper',
    role: 'employee', department_id: 2, manager_id: newId, salary: 20000, date_joined: '2026-01-05' })).status === 400, 'cannot report to self');
  ok((await hr('/employees/1/deactivate', 'POST')).status === 400, 'HR cannot deactivate self');

  // Manager leaves: team pending moves to HR, manager's session dies.
  r = await apply(karthik, 'earned', mon, wed);
  const kReq = r.data.id;
  r = await apply(senthil, 'earned', iso(plus(base, 14)), iso(plus(base, 15)));
  const sPending = r.data.id;
  ok((await hr('/employees/2/deactivate', 'POST')).status === 200, 'HR deactivates a manager');
  ok((await senthil('/me')).status === 401, 'inactive person is signed out');
  ok((await client()('/demo-login', 'POST', { employee_id: 2 })).status === 403, 'inactive person cannot sign in');
  r = await hr('/leave/inbox');
  ok(r.data.find((x) => x.id === kReq).can_decide === true, "leaver's team requests move to HR");
  ok(r.data.find((x) => x.id === sPending).status === 'cancelled', "leaver's own pending requests are cancelled");
  ok((await hr(`/leave/${kReq}/decide`, 'POST', { decision: 'approve' })).status === 200, 'HR decides orphaned request');
  r = await hr('/employees');
  ok(r.data.some((e) => e.id === 2 && e.active === false), 'deactivated employee is kept, not deleted');


  // Password sign-in.
  const first = fs.readFileSync(path.join(dir, 'initial-password.txt'), 'utf8').trim();
  const farah = client();
  ok((await farah('/login', 'POST', { email: 'farah.khan@tutr.example', password: 'wrong-password' })).status === 401, 'wrong password refused');
  ok((await farah('/login', 'POST', { email: 'farah.khan@tutr.example', password: first })).status === 200, 'first password signs in');
  ok((await farah('/me')).data.must_change === true, 'first sign-in must set a new password');
  ok((await farah('/leave/mine')).status === 403, 'everything else is blocked until the password is changed');
  ok((await farah('/password', 'POST', { current: first, next: 'short' })).status === 400, 'short password refused');
  ok((await farah('/password', 'POST', { current: first, next: 'a-much-longer-passphrase' })).status === 200, 'password changed');
  ok((await farah('/leave/mine')).status === 200, 'access opens after the change');
  ok((await client()('/login', 'POST', { email: 'farah.khan@tutr.example', password: first })).status === 401, 'old password stops working');
  r = await hr('/employees/13/reset-password', 'POST');
  ok(r.status === 200 && r.data.temp_password.length >= 10, 'HR resets a password');
  ok((await farah('/me')).status === 401, 'reset signs the person out');
  ok((await arun('/employees/13/reset-password', 'POST')).status === 403, 'employee cannot reset passwords');
  for (let i = 0; i < 5; i++) await anon('/login', 'POST', { email: 'sneha.iyer@tutr.example', password: 'nope' });
  ok((await anon('/login', 'POST', { email: 'sneha.iyer@tutr.example', password: 'nope' })).status === 429, 'five wrong attempts lock the account for a while');

  // Attendance, directory, holidays.
  r = await hr('/home');
  if (r.data.workday) {
    ok((await hr('/attendance/clock-in', 'POST', { mode: 'office' })).status === 200, 'clock in');
    ok((await hr('/attendance/clock-in', 'POST', { mode: 'office' })).status === 409, 'cannot clock in twice');
    ok((await hr('/attendance/clock-out', 'POST')).status === 200, 'clock out');
    ok((await hr('/attendance/clock-out', 'POST')).status === 409, 'cannot clock out twice');
  }
  ok((await arun('/attendance/today')).status === 403, "employee cannot see others' attendance");
  r = await lakshmi('/attendance/today');
  ok(r.data.length === 3, 'manager sees attendance of own team only', r.data.length);
  r = await arun('/directory');
  ok(r.data.every((e) => !('salary' in e)), 'directory never shows salary');
  ok(r.data.filter((e) => 'phone' in e).length === 1, 'employee sees only their own phone in the directory');
  ok((await arun('/holidays', 'POST', { date: '2027-03-08', name: 'Test' })).status === 403, 'employee cannot add a holiday');
  ok((await hr('/holidays', 'POST', { date: mon, name: 'Founders day' })).status === 200, 'HR adds a holiday');
  r = await apply(arun, 'casual', mon, mon);
  ok(r.status === 400, 'leave on a holiday only has no working days', r.data);
  ok((await hr('/holidays/' + mon, 'DELETE')).status === 200, 'HR removes a holiday');


  // Own details and birthdays.
  r = await arun('/me/profile', 'PATCH', { phone: '90000 00004', date_of_birth: '1994-' + iso(new Date()).slice(5), emergency_name: 'Prakash R', emergency_phone: '90000 11111',
    blood_group: 'O+', show_birthday: true, salary: 999999, role: 'hr' });
  ok(r.status === 200 && r.data.emergency_name === 'Prakash R' && r.data.blood_group === 'O+', 'employee updates own details', r.data);
  ok(r.data.salary !== 999999 && r.data.role === 'employee', 'own-details form cannot change salary or access');
  ok((await arun('/me/profile', 'PATCH', { date_of_birth: '2999-01-01' })).status === 400, 'future date of birth refused');
  ok((await arun('/me/profile', 'PATCH', { blood_group: 'ZZ' })).status === 400, 'unknown blood group refused');
  r = await divya('/home');
  const bday = r.data.celebrations.find((c) => c.name === 'Arun Prakash' && c.kind === 'birthday');
  ok(bday && bday.days === 0, "colleagues see today's birthday", r.data.celebrations);
  ok(JSON.stringify(r.data.celebrations).indexOf('1994') === -1, 'year of birth is never shared');
  await arun('/me/profile', 'PATCH', { date_of_birth: '1994-' + iso(new Date()).slice(5), show_birthday: false });
  r = await divya('/home');
  ok(!r.data.celebrations.some((c) => c.name === 'Arun Prakash' && c.kind === 'birthday'), 'birthday can be hidden');
  r = await lakshmi('/team');
  ok(r.data.every((e) => !('date_of_birth' in e) && !('address' in e)), 'team lead does not see personal details');

  // Announcements.
  ok((await arun('/announcements', 'POST', { title: 'x', body: 'y' })).status === 403, 'employee cannot post announcements');
  r = await hr('/announcements', 'POST', { title: 'Town hall on Friday', body: 'At 4 pm in the main bay.' });
  ok(r.status === 200, 'People team posts an announcement');
  ok((await arun('/home')).data.announcements[0].title === 'Town hall on Friday', 'everyone sees the announcement');
  ok((await hr('/announcements/' + r.data.id, 'DELETE')).status === 200, 'People team removes an announcement');

  // Access: only an admin decides what people can do.
  ok((await arun('/access')).status === 403, 'employee cannot open access');
  ok((await lakshmi('/access/4', 'POST', { role: 'hr' })).status === 403, 'team lead cannot change access');
  ok((await hr('/access/12', 'POST', { role: 'hr' })).status === 200, 'admin gives People team access');
  const vikram = await as(12);
  ok((await vikram('/employees')).status === 200, 'new People team member can open employee records');
  ok((await vikram('/access')).status === 403, 'People team without admin cannot open access');
  r = await vikram('/employees');
  const sneha = r.data.find((e) => e.id === 11);
  ok((await vikram('/employees/11', 'PATCH', { ...sneha, role: 'hr' })).status === 403, 'People team without admin cannot change access through records');
  ok((await vikram('/employees/11', 'PATCH', { ...sneha, designation: 'Senior Mechanical Design Engineer' })).status === 200, 'but can still edit records');
  ok((await vikram('/employees', 'POST', { name: 'New Lead', email: 'new.lead@tutr.example', role: 'manager', department_id: 2, salary: 1, date_joined: '2026-01-05' })).status === 403, 'and cannot create someone with elevated access');
  ok((await hr('/access/1', 'POST', { is_admin: false })).status === 400, 'the last admin cannot be removed');
  ok((await hr('/access/12', 'POST', { is_admin: true })).status === 200, 'admin makes a second admin');
  ok((await hr('/access/1', 'POST', { is_admin: false })).status === 200, 'then the first can step down');
  ok((await hr('/access')).status === 403, 'and loses the access page');
  ok((await vikram('/access/1', 'POST', { is_admin: true })).status === 200, 'second admin restores it');

  // Exports.
  ok((await arun('/export/leave.csv')).status === 403, 'employee cannot download exports');
  r = await fetch(`http://127.0.0.1:${PORT}/api/export/leave.csv`);
  ok(r.status === 401, 'exports need a sign-in');

  // Google sign-in, checked against the stand-in key server.
  const g = client();
  ok((await g('/google-login', 'POST', { credential: googleToken({ email: 'karthik.rajan@tutr.example' }) })).status === 200, 'Google sign-in with a known work email');
  r = await g('/me');
  ok(r.data.user.name === 'Karthik Rajan' && r.data.must_change === false, 'Google session opens without a temporary password step', r.data);
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'stranger@gmail.com' }) })).status === 403, 'unknown Google account refused');
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'karthik.rajan@tutr.example', aud: 'someone-else' }) })).status === 401, 'token for another app refused');
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'karthik.rajan@tutr.example', exp: 1 }) })).status === 401, 'expired token refused');
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'karthik.rajan@tutr.example', email_verified: false }) })).status === 403, 'unverified email refused');
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'karthik.rajan@tutr.example' }, other) })).status === 401, 'forged signature refused');
  ok((await client()('/google-login', 'POST', { credential: googleToken({ email: 'senthil.kumar@tutr.example' }) })).status === 403, 'inactive person cannot use Google sign-in');

  r = await hr('/audit');
  const acts = new Set(r.data.map((a) => a.action));
  ok(['employee.add', 'employee.deactivate', 'leave.apply', 'leave.approve', 'leave.reject', 'leave.cancel'].every((a) => acts.has(a)), 'audit log has every action type', [...acts]);
  ok(r.data.every((a) => a.actor_name && a.at), 'every audit entry has who and when');

  // Direct database tampering is blocked by triggers.
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'hrms.db'));
  const throws = (sql) => { try { db.exec(sql); return false; } catch { return true; } };
  ok(throws('DELETE FROM audit_log'), 'audit log rows cannot be deleted');
  ok(throws(`UPDATE audit_log SET actor_name = 'x'`), 'audit log rows cannot be edited');
  ok(throws('DELETE FROM employee WHERE id = 9'), 'employee rows cannot be deleted');
  db.close();
}

const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  env: { ...process.env, PORT: String(PORT), HRMS_DB: path.join(dir, 'hrms.db'), HRMS_DEMO: '1', HRMS_GOOGLE_CLIENT_ID: CLIENT_ID, HRMS_GOOGLE_JWKS_URL: `http://127.0.0.1:${JWKS_PORT}/certs` }, stdio: ['ignore', 'pipe', 'inherit'],
});
child.stdout.once('data', async () => {
  try { await main(); } catch (e) { fail++; console.error(e); }
  child.kill(); jwksServer.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
});
