'use strict';
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPE = { casual: 'Casual', sick: 'Sick', earned: 'Earned' };
const ROLE = { hr: 'People team', manager: 'Team lead', employee: 'Team member' };
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const D = (s) => new Date(s + 'T00:00:00');
const fmtD = (s) => D(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDay = (s) => D(s).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtClock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
const fmtT = (s) => new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const initials = (n) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const S = { me: null, tab: 'home', year: null, month: null, launch: true, toDecide: 0 };

const ICON = {
  home: 'M3 11l9-7 9 7v9h-6v-6H9v6H3z',
  leave: 'M4 6h16v14H4zM4 10h16M9 3v5M15 3v5',
  attendance: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2',
  approvals: 'M4 12l5 5L20 6',
  team: 'M8 11a3 3 0 100-6 3 3 0 000 6zM2 20c0-3 3-5 6-5s6 2 6 5M16 11a3 3 0 100-6M17 15c3 0 5 2 5 5',
  people: 'M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-4-4',
  holidays: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  employees: 'M3 5h18v14H3zM7 10h4M7 14h6M16 9v6',
  audit: 'M5 6h14M5 12h14M5 18h9',
  policy: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h6M9 17h6',
  access: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
};
const icon = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, {
    method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && S.me) { S.me = null; render(); }
  if (!r.ok) throw new Error(data.error || 'That did not work. Try again.');
  return data;
}
let toastTimer;
function toast(msg, kind) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show ' + (kind || '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = kind || ''), kind === 'err' ? 6000 : 3200);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, 'err'); } };

async function boot() {
  try { S.me = await api('/me'); S.year = S.me.today.slice(0, 4); S.month = S.me.today.slice(0, 7); } catch { S.me = null; }
  render();
}

function tabsFor(u) {
  const t = [['home', 'Home'], ['leave', 'Leave'], ['attendance', 'Attendance']];
  if (u.role !== 'employee') t.push(['approvals', 'Approvals']);
  if (u.role === 'manager') t.push(['team', 'My team']);
  t.push(['people', 'People'], ['holidays', 'Holidays']);
  if (u.role === 'hr') t.push(['employees', 'Employees'], ['audit', 'Audit log']);
  if (S.me.is_admin) t.push(['access', 'Access']);
  t.push(['policy', 'Leave policy']);
  return t;
}

async function render() {
  if (!S.me) return renderSignin();
  if (S.me.must_change) return renderGate();
  const u = S.me.user;
  $('#app').innerHTML = `<div class="shell">
    <aside class="side">
      <div class="brand"><img src="/logo.png" alt="TuTr" width="92" height="37"><span>People</span></div>
      <nav class="nav" aria-label="Sections"><div class="nav-marker"></div>
        ${tabsFor(u).map(([k, l]) => `<button data-tab="${k}">${icon(k)}<span>${l}</span>${k === 'approvals' ? '<i class="count" id="navCount" hidden></i>' : ''}</button>`).join('')}
      </nav>
      <div class="me">
        <button class="who" data-tab="profile" title="Open your profile"><b>${esc(u.name)}</b><span>${esc(u.designation)}</span></button>
        <button class="btn small quiet" data-act="logout">Sign out</button>
      </div>
    </aside>
    <main id="view"></main></div>`;
  go(S.tab);
}

async function go(tab) {
  const u = S.me.user;
  const allowed = tabsFor(u).map((t) => t[0]).concat('profile');
  S.tab = allowed.includes(tab) ? tab : 'home';
  let active = null;
  document.querySelectorAll('.nav button').forEach((b) => {
    const on = b.dataset.tab === S.tab; b.classList.toggle('on', on);
    if (on) { active = b; b.setAttribute('aria-current', 'page'); } else b.removeAttribute('aria-current');
  });
  const marker = $('.nav-marker');
  if (marker) { marker.style.opacity = active ? 1 : 0; if (active) { marker.style.height = active.offsetHeight + 'px'; marker.style.transform = `translateY(${active.offsetTop}px)`; } }
  const view = $('#view');
  try { view.innerHTML = `<div class="view">${await VIEWS[S.tab]()}</div>`; }
  catch (e) { view.innerHTML = `<div class="panel"><p>${esc(e.message)}</p></div>`; }
  // Bars grow from zero once the view is in the page.
  requestAnimationFrame(() => document.querySelectorAll('.bar i[data-w]').forEach((i) => (i.style.width = i.dataset.w + '%')));
  const c = $('#navCount'); if (c) { c.hidden = !S.toDecide; c.textContent = S.toDecide; }
}

/* ---------- sign in ---------- */
async function renderSignin() {
  const info = await fetch('/api/users').then((r) => r.json()).catch(() => ({ demo: false, users: [] }));
  const demo = info.demo ? `<div class="demo"><h3>Demo accounts</h3>
      <p class="sub">Demo mode is on. Pick a sample person to look around without a password.</p>
      <div class="who">${info.users.map((u) => `<button data-act="demo" data-id="${u.id}" title="${esc(u.designation)}">${esc(u.name)}<span class="sub"> ${esc(ROLE[u.role])}</span></button>`).join('')}</div></div>` : '';
  $('#app').innerHTML = `<div class="signin">
    <div class="signin-art" aria-hidden="true"><div class="streaks" id="streaks"></div><p>TuTr Hyperloop, IITM Research Park, Chennai</p></div>
    <div class="signin-panel">
      <img class="signin-logo" src="/logo.png" alt="TuTr" width="150" height="60">
      <h1>Leave, attendance and records for the TuTr team</h1>
      ${info.google_client_id ? '<div id="gbtn" class="gbtn"></div><p class="or">or use your password</p>'
        : info.demo ? '<p class="sub gnote">Sign in with Google appears here once a Google client ID is set. See the README.</p>' : ''}
      <form id="loginForm">
        <div><label for="li_e">Work email</label><input id="li_e" name="email" type="email" autocomplete="username" required></div>
        <div><label for="li_p">Password</label><input id="li_p" name="password" type="password" autocomplete="current-password" required></div>
        <button class="btn go" type="submit">Sign in</button>
      </form>
      <p class="sub" style="margin-top:16px">Forgot your password? Ask the People team to reset it.</p>
      ${demo}
    </div></div>`;
  if (info.google_client_id) {
    const g = document.createElement('script');
    g.src = 'https://accounts.google.com/gsi/client'; g.async = true;
    g.onload = () => {
      google.accounts.id.initialize({ client_id: info.google_client_id, callback: guard(async (resp) => {
        await api('/google-login', 'POST', { credential: resp.credential }); S.tab = 'home'; S.launch = true; boot();
      }) });
      const el = $('#gbtn'); if (el) google.accounts.id.renderButton(el, { theme: 'outline', size: 'large', text: 'signin_with', shape: 'rectangular', width: 320 });
    };
    document.head.appendChild(g);
  }
  // Speed lines stacked along a forward lean, like the mark in the TuTr logo.
  const box = $('#streaks'), n = 26, w = [34, 20, 44, 26, 52, 18, 38, 28, 46, 22];
  let html = '';
  for (let i = 0; i < n; i++) {
    const lean = (n - i) * 1.5, width = w[i % w.length];
    const cls = i % 7 === 3 ? 'o' : i % 5 === 1 ? 'w' : '';
    html += `<i class="${cls}" style="top:${(i / n) * 100}%;left:${6 + lean + (i % 3) * 3}%;width:${width}%;animation-delay:${i * 28}ms"></i>`;
  }
  box.innerHTML = html;
}

function renderGate() {
  $('#app').innerHTML = `<div class="gate"><div class="panel">
    <img src="/logo.png" alt="TuTr">
    <h2>Set your own password</h2>
    <p class="sub" style="margin:6px 0 16px">You signed in with a temporary password. Choose one only you know, at least ${S.me.min_password} characters.</p>
    <form id="pwForm" style="display:grid;gap:14px">
      <div><label for="pw_c">Temporary password</label><input id="pw_c" name="current" type="password" autocomplete="current-password" required></div>
      <div><label for="pw_n">New password</label><input id="pw_n" name="next" type="password" autocomplete="new-password" minlength="${S.me.min_password}" required></div>
      <div class="row spread"><button class="btn quiet" type="button" data-act="logout">Sign out</button><button class="btn go" type="submit">Save password</button></div>
    </form></div></div>`;
}

/* ---------- shared pieces ---------- */
function balances(bals, grid) {
  return `<div class="${grid ? 'balgrid' : ''}">${bals.map((b) => `<div class="bal">
    <div class="top"><span>${TYPE[b.type]} leave</span><span class="n">${b.available}<small>of ${b.entitled} days left</small></span></div>
    <div class="bar"><i class="u" data-w="${100 * b.used / b.entitled}"></i><i class="p" data-w="${100 * b.pending / b.entitled}"></i></div>
    <div class="sub">${b.used} used${b.pending ? ', ' + b.pending + ' waiting for approval' : ''}</div></div>`).join('')}</div>`;
}

function requestRows(list, mode) {
  if (!list.length) return `<p class="empty">${mode === 'mine' ? 'You have not asked for any leave yet.' : 'No requests here.'}</p>`;
  return `<div class="scroll"><table><thead><tr>
    ${mode === 'inbox' ? '<th>Who</th>' : ''}<th>Type</th><th>Dates</th><th>Days</th><th>Reason</th><th>Status</th><th>Decision</th><th></th>
  </tr></thead><tbody>${list.map((r) => `<tr>
    ${mode === 'inbox' ? `<td><b>${esc(r.employee)}</b><div class="sub">${esc(r.department)}</div></td>` : ''}
    <td>${TYPE[r.type]}</td>
    <td class="nowrap">${fmtD(r.start_date)}${r.end_date !== r.start_date ? '<br>to ' + fmtD(r.end_date) : ''}</td>
    <td>${r.days}</td><td>${esc(r.reason)}</td>
    <td><span class="chip ${r.status}">${r.status[0].toUpperCase() + r.status.slice(1)}</span></td>
    <td class="sub">${r.status === 'pending' ? 'Waiting for ' + esc(r.approver)
      : (r.decided_by ? esc(r.decided_by) + ', ' + fmtT(r.decided_at) : '') + (r.decision_comment ? '<br>“' + esc(r.decision_comment) + '”' : '')}</td>
    <td><div class="actions">
      ${r.can_decide ? `<button class="btn go small" data-act="decide" data-d="approve" data-id="${r.id}" data-who="${esc(r.employee)}">Approve</button>
        <button class="btn small danger" data-act="decide" data-d="reject" data-id="${r.id}" data-who="${esc(r.employee)}">Reject</button>` : ''}
      ${r.can_cancel ? `<button class="btn small" data-act="cancel" data-id="${r.id}">Cancel leave</button>` : ''}
    </div></td></tr>`).join('')}</tbody></table></div>`;
}

/* ---------- the day track ---------- */
const T0 = 8 * 60, T1 = 20 * 60;
const mins = (d) => d.getHours() * 60 + d.getMinutes();
const pct = (m) => Math.max(3, Math.min(100, ((m - T0) / (T1 - T0)) * 100));
function elapsedText(a) {
  const end = a.clock_out ? new Date(a.clock_out) : new Date();
  const m = Math.max(0, Math.round((end - new Date(a.clock_in)) / 60000));
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
function trackVars(a) {
  if (!a) return { from: 3, to: 3 };
  const from = pct(mins(new Date(a.clock_in)));
  return { from, to: Math.max(from, pct(mins(a.clock_out ? new Date(a.clock_out) : new Date()))) };
}
function track(h) {
  const a = h.attendance, v = trackVars(a), running = a && !a.clock_out;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  let state, actions = '';
  if (h.on_leave_today) state = 'You are on leave today. Enjoy the break.';
  else if (!a) {
    state = h.holiday_today ? `Today is a holiday: ${esc(h.holiday_today)}.` : h.workday ? 'You have not clocked in yet.' : 'It is the weekend. Clock in only if you are working.';
    actions = `<button class="btn go orange" data-act="clock-in" data-mode="office">Clock in at the office</button>
               <button class="btn ghost" data-act="clock-in" data-mode="wfh">Clock in from home</button>`;
  } else if (running) {
    state = `<b id="elapsed">${elapsedText(a)}</b>on the clock since ${fmtClock(a.clock_in)}${a.mode === 'wfh' ? ', working from home' : ''}`;
    actions = '<button class="btn go orange" data-act="clock-out">Clock out</button>';
  } else state = `<b>${elapsedText(a)}</b>today, ${fmtClock(a.clock_in)} to ${fmtClock(a.clock_out)}. See you tomorrow.`;
  const ticks = [[9, '9 am'], [12, '12 pm'], [15, '3 pm'], [18, '6 pm']];
  const cls = (running ? 'running ' : '') + (S.launch && a ? 'launch' : '');
  S.launch = false;
  return `<section class="track-card">
    <h1>${hello}, ${esc(S.me.user.name.split(' ')[0])}</h1>
    <p class="date">${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
    <div class="rail-wrap">
      <div class="rail ${cls}" id="rail" style="--from:${v.from}%;--to:${v.to}%"><i class="fill"></i><i class="wake"></i><i class="pod"></i></div>
      <div class="ticks" aria-hidden="true">${ticks.map(([hh, l]) => `<span style="left:${pct(hh * 60)}%">${l}</span>`).join('')}</div>
    </div>
    <div class="track-foot"><p class="state">${state}</p><div class="row">${actions}</div></div>
  </section>`;
}
setInterval(() => {
  const a = S.home && S.home.attendance, rail = $('#rail');
  if (S.tab !== 'home' || !a || a.clock_out || !rail) return;
  rail.style.setProperty('--to', trackVars(a).to + '%');
  const e = $('#elapsed'); if (e) e.textContent = elapsedText(a);
}, 30000);

/* ---------- views ---------- */
const VIEWS = {
  async home() {
    const [h, me] = await Promise.all([api('/home'), api('/me')]);
    S.home = h; S.me = me; S.toDecide = h.to_decide;
    const bals = me.balances[me.today.slice(0, 4)];
    return `${track(h)}
    ${h.to_decide ? `<div class="notice"><span><b>${h.to_decide} leave request${h.to_decide > 1 ? 's are' : ' is'} waiting for your decision.</b></span>
        <button class="btn" data-tab="approvals">Review requests</button></div>` : ''}
    <div class="cols">
      <div class="panel"><div class="panel-head"><h2>Leave left this year</h2><button class="btn small" data-tab="leave">Ask for leave</button></div>
        ${balances(bals)}${h.my_pending ? `<p class="sub" style="margin-top:14px">${h.my_pending} of your requests ${h.my_pending > 1 ? 'are' : 'is'} waiting for ${esc(me.approver)}.</p>` : ''}</div>
      <div class="panel"><h2>Away today</h2>
        ${h.away.length ? `<ul class="list">${h.away.map((p) => `<li><span><b>${esc(p.name)}</b><br><span class="sub">${esc(p.designation)}</span></span>
          <span class="when">back after<br>${fmtDay(p.back_on)}</span></li>`).join('')}</ul>`
          : `<p class="empty">${me.user.role === 'hr' ? 'Everyone is in today.' : 'Nobody in your department is on leave today.'}</p>`}</div>
      <div class="panel"><div class="panel-head"><h2>Next holidays</h2><button class="btn small quiet" data-tab="holidays">See all</button></div>
        ${h.holidays.length ? `<ul class="list">${h.holidays.map((x) => `<li><b>${esc(x.name)}</b><span class="when">${fmtDay(x.date)}</span></li>`).join('')}</ul>`
          : '<p class="empty">No holidays are listed yet.</p>'}</div>
    </div>
    <div class="cols two">
      <div class="panel"><div class="panel-head"><h2>Announcements</h2>${me.user.role === 'hr' ? '<button class="btn small" data-act="ann-new">Post announcement</button>' : ''}</div>
        ${h.announcements.length ? h.announcements.map((a) => `<article class="ann"><h3>${esc(a.title)}</h3><p>${esc(a.body)}</p>
          <div class="row spread sub"><span>${esc(a.by)}, ${fmtT(a.created_at)}</span>
          ${me.user.role === 'hr' ? `<button class="btn small quiet" data-act="ann-del" data-id="${a.id}" data-name="${esc(a.title)}">Remove</button>` : ''}</div></article>`).join('')
          : '<p class="empty">No announcements right now.</p>'}</div>
      <div class="panel"><h2>Birthdays and work anniversaries</h2>
        ${h.celebrations.length ? `<ul class="list">${h.celebrations.map((c) => `<li class="${c.days === 0 ? 'today' : ''}"><span><b>${esc(c.name)}</b><br>
          <span class="sub">${c.kind === 'birthday' ? 'Birthday' : `${c.years} year${c.years > 1 ? 's' : ''} at TuTr`}</span></span>
          <span class="when">${c.days === 0 ? '<b>Today</b>' : c.days === 1 ? 'Tomorrow' : fmtDay(c.date)}</span></li>`).join('')}</ul>`
          : '<p class="empty">No birthdays or work anniversaries in the next 30 days.</p>'}</div>
    </div>`;
  },

  async leave() {
    S.me = await api('/me');
    const mine = await api('/leave/mine');
    const years = Object.keys(S.me.balances);
    if (!years.includes(S.year)) S.year = years[0];
    return `<div class="page-head"><div><h1>Leave</h1><p class="sub">Your requests go to ${esc(S.me.approver)}.</p></div>
      <div class="row">${years.map((y) => `<button class="btn small" data-act="year" data-y="${y}" ${y === S.year ? 'aria-pressed="true" style="border-color:var(--ink)"' : ''}>${y}</button>`).join('')}</div></div>
    <div class="panel">${balances(S.me.balances[S.year], true)}</div>
    <div class="panel"><h2>Ask for leave</h2>
      <form id="applyForm" class="fields">
        <div><label for="f_type">Leave type</label><select id="f_type" name="type">${Object.entries(TYPE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
        <div><label for="f_s">First day</label><input id="f_s" type="date" name="start_date" required></div>
        <div><label for="f_e">Last day</label><input id="f_e" type="date" name="end_date" required></div>
        <div class="wide"><label for="f_r">Reason</label><input id="f_r" name="reason" maxlength="300" required></div>
        <div class="wide row spread"><span class="sub">Weekends and company holidays inside the dates are not counted.</span>
          <button class="btn go" type="submit">Send request</button></div>
      </form></div>
    <div class="panel"><h2>Your requests</h2>${requestRows(mine, 'mine')}</div>`;
  },

  async attendance() {
    const u = S.me.user;
    const [att, team] = await Promise.all([api('/attendance/mine?month=' + S.month), u.role === 'employee' ? null : api('/attendance/today')]);
    const first = D(att.month + '-01'), lead = (first.getDay() + 6) % 7, s = att.summary;
    const LABEL = { present: 'Office', wfh: 'Home', leave: 'Leave', absent: 'No record', off: '', upcoming: '', today: 'Today' };
    const cell = (d) => `<div class="day ${d.status}" title="${fmtDay(d.date)}"><b>${Number(d.date.slice(8))}</b>
      ${d.status === 'holiday' ? esc(d.holiday) : d.clock_in ? `${fmtClock(d.clock_in)}${d.clock_out ? '<br>' + fmtClock(d.clock_out) : ''}` : LABEL[d.status]}</div>`;
    const STATE = { in: 'In the office', wfh: 'Working from home', done: 'Clocked out', leave: 'On leave', not_in: 'Not in yet' };
    return `<div class="page-head"><div><h1>Attendance</h1><p class="sub">${first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</p></div>
      <div class="row"><button class="btn small" data-act="month" data-step="-1">Previous month</button>
        <button class="btn small" data-act="month" data-step="1" ${att.month >= S.me.today.slice(0, 7) ? 'disabled' : ''}>Next month</button></div></div>
    <div class="panel"><div class="stats" style="margin-bottom:20px">
        <div><b>${s.present}</b><span>days in the office</span></div><div><b>${s.wfh}</b><span>days from home</span></div>
        <div><b>${s.leave}</b><span>days on leave</span></div><div><b>${s.absent}</b><span>days with no record</span></div>
        <div><b>${s.avg_hours == null ? '0' : s.avg_hours}</b><span>hours a day on average</span></div></div>
      <div class="cal">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => `<div class="dow">${x}</div>`).join('')}
        ${'<div class="blank"></div>'.repeat(lead)}${att.days.map(cell).join('')}</div></div>
    ${team ? `<div class="panel"><div class="panel-head"><h2>${u.role === 'hr' ? 'Everyone today' : 'Your team today'}</h2>
      ${u.role === 'hr' ? `<a class="btn small" href="/api/export/attendance.csv?month=${att.month}" download>Download ${first.toLocaleDateString('en-IN', { month: 'long' })} attendance</a>` : ''}</div>
      ${team.length ? `<div class="scroll"><table><thead><tr><th>Name</th>${u.role === 'hr' ? '<th>Department</th>' : ''}<th>Status</th><th>In</th><th>Out</th></tr></thead><tbody>
      ${team.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="sub">${esc(p.designation)}</div></td>${u.role === 'hr' ? `<td>${esc(p.department)}</td>` : ''}
        <td><span class="chip ${p.status}">${STATE[p.status]}</span></td><td>${p.clock_in ? fmtClock(p.clock_in) : ''}</td><td>${p.clock_out ? fmtClock(p.clock_out) : ''}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="empty">Nobody reports to you.</p>'}</div>` : ''}`;
  },

  async approvals() {
    const all = await api('/leave/inbox');
    const todo = all.filter((r) => r.can_decide), rest = all.filter((r) => !r.can_decide);
    S.toDecide = todo.length;
    const hr = S.me.user.role === 'hr';
    return `<div class="page-head"><div><h1>Approvals</h1><p class="sub">${hr
      ? 'You decide leave for team leads and for teams without an active lead. You can see every request.' : 'Leave requests from the people who report to you.'}</p></div></div>
    <div class="panel"><h2>Waiting for you</h2>${todo.length ? requestRows(todo, 'inbox') : '<p class="empty">Nothing is waiting for you. You are all caught up.</p>'}</div>
    <div class="panel"><div class="panel-head"><h2>${hr ? 'All other requests' : 'Earlier requests'}</h2>
      ${hr ? `<a class="btn small" href="/api/export/leave.csv?year=${S.me.today.slice(0, 4)}" download>Download ${S.me.today.slice(0, 4)} leave</a>` : ''}</div>${requestRows(rest, 'inbox')}</div>`;
  },

  async team() {
    const team = await api('/team');
    return `<div class="page-head"><div><h1>My team</h1><p class="sub">Leave left this year for each person. Salaries are not shown to team leads.</p></div></div>
    <div class="panel">${team.length ? `<div class="scroll"><table><thead><tr>
      <th>Name</th><th>Role</th><th>Phone</th><th>Email</th><th>Casual</th><th>Sick</th><th>Earned</th></tr></thead><tbody>
      ${team.map((e) => `<tr class="${e.active ? '' : 'off'}"><td><b>${esc(e.name)}</b><div class="sub">${esc(e.emp_code)}${e.active ? '' : ', inactive'}</div></td><td>${esc(e.designation)}</td>
        <td class="nowrap">${esc(e.phone)}</td><td>${esc(e.email)}</td>${e.balances.map((b) => `<td>${b.available} of ${b.entitled}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>` : '<p class="empty">Nobody reports to you yet.</p>'}</div>`;
  },

  async people() {
    const list = await api('/directory');
    const depts = [...new Set(list.map((p) => p.department))];
    return `<div class="page-head"><div><h1>People</h1><p class="sub">${list.length} people at TuTr</p></div>
      <input class="search" id="peopleSearch" type="search" placeholder="Search by name, role or team" aria-label="Search people"></div>
    ${depts.map((d) => `<section class="dept"><h2>${esc(d)}</h2><div class="people">
      ${list.filter((p) => p.department === d).map((p) => `<div class="person ${p.role !== 'employee' ? 'lead' : ''}" data-q="${esc((p.name + ' ' + p.designation + ' ' + p.department).toLowerCase())}">
        <div class="ini" aria-hidden="true">${esc(initials(p.name))}</div>
        <div><b>${esc(p.name)}</b><span class="sub">${esc(p.designation)}</span>
          <a class="sub" href="mailto:${esc(p.email)}">${esc(p.email)}</a>
          ${p.phone ? `<span class="sub">${esc(p.phone)}</span>` : ''}${p.manager ? `<span class="sub">Reports to ${esc(p.manager)}</span>` : ''}</div></div>`).join('')}
    </div></section>`).join('')}<p class="empty" id="noPeople" hidden>Nobody matches that search.</p>`;
  },

  async holidays() {
    const list = await api('/holidays'), hr = S.me.user.role === 'hr', t = S.me.today;
    return `<div class="page-head"><div><h1>Holidays</h1><p class="sub">Company holidays are not counted as leave days.</p></div></div>
    ${hr ? `<div class="panel"><h2>Add a holiday</h2><form id="holForm" class="fields">
        <div><label for="h_d">Date</label><input id="h_d" type="date" name="date" required></div>
        <div><label for="h_n">Name</label><input id="h_n" name="name" maxlength="60" required></div>
        <div style="align-self:end"><button class="btn go" type="submit">Add holiday</button></div></form></div>` : ''}
    <div class="panel">${list.length ? list.map((x) => `<div class="hol ${x.date < t ? 'past' : ''}">
        <div class="d"><b>${Number(x.date.slice(8))}</b><span>${D(x.date).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</span></div>
        <div class="grow"><b>${esc(x.name)}</b><div class="sub">${D(x.date).toLocaleDateString('en-IN', { weekday: 'long' })}</div></div>
        ${hr ? `<button class="btn small quiet" data-act="hol-del" data-date="${x.date}" data-name="${esc(x.name)}">Remove</button>` : ''}</div>`).join('')
      : '<p class="empty">No holidays are listed yet.</p>'}</div>`;
  },

  async employees() {
    const list = await api('/employees');
    S.employees = list;
    return `<div class="page-head"><div><h1>Employees</h1><p class="sub">People are never deleted. Someone who leaves is marked inactive and can no longer sign in.</p></div>
      <button class="btn go" data-act="emp-new">Add employee</button></div>
    <div class="panel"><div class="scroll"><table><thead><tr><th>Name</th><th>Team</th><th>Access</th><th>Reports to</th><th>Salary a month</th><th>Leave left</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map((e) => `<tr class="${e.active ? '' : 'off'}"><td class="name"><b>${esc(e.name)}</b><div class="sub">${esc(e.emp_code)}, ${esc(e.designation)}</div></td>
        <td>${esc(e.department)}</td><td class="nowrap">${ROLE[e.role]}</td><td>${esc(e.manager || 'Leadership')}</td>
        <td class="nowrap">${inr(e.salary)}</td><td class="nowrap">${e.balances.map((b) => `${TYPE[b.type][0]} ${b.available}`).join(', ')}</td>
        <td><span class="chip ${e.active ? 'active' : ''}">${e.active ? 'Active' : 'Inactive'}</span>${e.date_left ? `<div class="sub">left ${fmtD(e.date_left)}</div>` : ''}</td>
        <td><div class="actions line"><button class="btn small" data-act="emp-edit" data-id="${e.id}">Edit</button>
          ${e.active && e.id !== S.me.user.id ? `<button class="btn small" data-act="emp-reset" data-id="${e.id}" data-who="${esc(e.name)}">Reset password</button>
            <button class="btn small danger" data-act="emp-off" data-id="${e.id}" data-who="${esc(e.name)}">Deactivate</button>` : ''}
          ${e.active ? '' : `<button class="btn small" data-act="emp-on" data-id="${e.id}">Reactivate</button>`}</div></td></tr>`).join('')}
      </tbody></table></div></div>`;
  },

  async audit() {
    const log = await api('/audit');
    const kv = (o) => o ? Object.entries(o).map(([k, v]) => `${esc(k.replace(/_/g, ' '))}: ${esc(v === null ? 'none' : v)}`).join(', ') : '';
    const NAME = { 'employee.add': 'Added employee', 'employee.edit': 'Edited employee', 'employee.deactivate': 'Deactivated employee', 'employee.reactivate': 'Reactivated employee',
      'leave.apply': 'Asked for leave', 'leave.approve': 'Approved leave', 'leave.reject': 'Rejected leave', 'leave.cancel': 'Cancelled leave',
      'password.change': 'Changed own password', 'password.reset': 'Reset a password', 'holiday.add': 'Added holiday', 'holiday.remove': 'Removed holiday', 'profile.update': 'Updated own details',
      'access.change': 'Changed access', 'announcement.post': 'Posted announcement', 'announcement.remove': 'Removed announcement',
      'export.leave': 'Downloaded leave export', 'export.attendance': 'Downloaded attendance export' };
    return `<div class="page-head"><div><h1>Audit log</h1><p class="sub">Who did what, and when. Entries cannot be edited or deleted by anyone.</p></div></div>
    <div class="panel"><div class="scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Before</th><th>After</th></tr></thead><tbody>
      ${log.map((a) => `<tr><td class="nowrap">${fmtT(a.at)}</td><td>${esc(a.actor_name === 'system' ? 'Setup' : a.actor_name)}</td>
        <td><b>${esc(NAME[a.action] || a.action)}</b>${a.entity_id ? `<div class="sub">${esc(a.entity.replace('_', ' '))} ${a.entity_id}</div>` : ''}</td>
        <td class="kv">${kv(a.before)}</td><td class="kv">${kv(a.after)}</td></tr>`).join('')}
      </tbody></table></div></div>`;
  },

  async profile() {
    S.me = await api('/me');
    const u = S.me.user;
    const f = (name, label, value, attrs = '') => `<div><label for="pf_${name}">${label}</label><input id="pf_${name}" name="${name}" value="${esc(value)}" ${attrs}></div>`;
    return `<div class="page-head"><div><h1>${esc(u.name)}</h1><p class="sub">${esc(u.designation)}, ${esc(u.department)}</p></div></div>
    <div class="panel"><h2>Your details</h2>
      <p class="sub" style="margin:-6px 0 16px">Keep these up to date yourself. Only you and the People team can see them, except your birthday if you choose to share it.</p>
      <form id="profileForm" class="fields">
        ${f('phone', 'Phone', u.phone, 'maxlength="20" autocomplete="tel"')}
        ${f('personal_email', 'Personal email', u.personal_email, 'type="email" maxlength="120"')}
        ${f('date_of_birth', 'Date of birth', u.date_of_birth, `type="date" max="${S.me.today}"`)}
        <div class="wide">${f('address', 'Home address', u.address, 'maxlength="200" autocomplete="street-address"')}</div>
        ${f('emergency_name', 'Emergency contact name', u.emergency_name, 'maxlength="80"')}
        ${f('emergency_phone', 'Emergency contact phone', u.emergency_phone, 'maxlength="20"')}
        <div><label for="pf_bg">Blood group</label><select id="pf_bg" name="blood_group"><option value="">Not given</option>
          ${S.me.blood_groups.map((g) => `<option ${g === u.blood_group ? 'selected' : ''}>${g}</option>`).join('')}</select></div>
        <div class="wide row spread"><label class="check"><input type="checkbox" name="show_birthday" ${u.show_birthday ? 'checked' : ''}> Show my birthday to colleagues (day and month only)</label>
          <button class="btn go" type="submit">Save details</button></div>
      </form></div>
    <div class="cols two"><div class="panel"><h2>Work details</h2><dl class="profile">
      <dt>Employee code</dt><dd>${esc(u.emp_code)}</dd><dt>Work email</dt><dd>${esc(u.email)}</dd>
      <dt>Reports to</dt><dd>${esc(u.manager || 'Leadership')}</dd><dt>Leave approved by</dt><dd>${esc(S.me.approver)}</dd>
      <dt>Access</dt><dd>${ROLE[u.role]}${S.me.is_admin ? ', admin' : ''}</dd>
      <dt>Joined</dt><dd>${fmtD(u.date_joined)}</dd><dt>Salary a month</dt><dd>${inr(u.salary)}</dd></dl>
      <p class="sub" style="margin-top:16px">To correct a work detail, ask the People team.</p></div>
    <div class="panel"><h2>Change password</h2>${S.me.demo ? '<p class="empty">You are in a demo session. Sign in with your email and password to change it.</p>' : `
      <form id="pwForm" style="display:grid;gap:14px;max-width:340px">
        <div><label for="pw_c">Current password</label><input id="pw_c" name="current" type="password" autocomplete="current-password" required></div>
        <div><label for="pw_n">New password</label><input id="pw_n" name="next" type="password" autocomplete="new-password" minlength="${S.me.min_password}" required></div>
        <div><button class="btn go" type="submit">Save password</button></div></form>`}</div></div>`;
  },

  async access() {
    const list = await api('/access');
    return `<div class="page-head"><div><h1>Access</h1><p class="sub">Choose what each person can do here. Only an admin can change this, and every change is logged.</p></div></div>
    <div class="panel prose"><ul>
      <li><b>Team member</b> sees their own leave, attendance and details, and the people directory.</li>
      <li><b>Team lead</b> also approves leave and sees attendance for the people who report to them.</li>
      <li><b>People team</b> also manages employee records, holidays, announcements and exports, and sees the audit log.</li>
      <li><b>Admin</b> is an extra right on top of any of these: deciding everyone's access.</li></ul></div>
    <div class="panel"><div class="scroll"><table><thead><tr><th>Name</th><th>Team</th><th>Access</th><th>Admin</th></tr></thead><tbody>
      ${list.map((p) => `<tr><td class="name"><b>${esc(p.name)}</b><div class="sub">${esc(p.designation)}</div></td><td>${esc(p.department)}</td>
        <td><select class="accessRole" data-id="${p.id}" aria-label="Access for ${esc(p.name)}" style="max-width:190px">
          ${Object.entries(ROLE).map(([k, l]) => `<option value="${k}" ${k === p.role ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td><label class="check"><input type="checkbox" class="accessAdmin" data-id="${p.id}" ${p.is_admin ? 'checked' : ''}> Can manage access</label></td></tr>`).join('')}
      </tbody></table></div></div>`;
  },

  async policy() {
    const e = S.me.entitlement;
    return `<div class="page-head"><div><h1>Leave policy</h1><p class="sub">The rules this system applies. Items marked to confirm are pilot defaults.</p></div></div>
    <div class="panel prose"><h2>What you get</h2><ul>
      <li>${e.casual} days of casual leave, ${e.sick} days of sick leave and ${e.earned} days of earned leave each calendar year. To confirm with TuTr leadership.</li>
      <li>Leave is counted in whole days. Saturdays, Sundays and company holidays inside your dates are not counted.</li>
      <li>Unused leave does not carry over, and joiners get the full year. To confirm.</li></ul></div>
    <div class="panel prose"><h2>Asking and approving</h2><ul>
      <li>Your team lead approves your leave. Team leads' leave is approved by the People team. Nobody can approve their own leave.</li>
      <li>You cannot ask for more days than you have left, counting days already waiting for approval.</li>
      <li>Two requests cannot overlap, and a request cannot run across the year end.</li>
      <li>Only sick leave can be backdated, by up to 7 days.</li>
      <li>You can cancel a request while it is waiting, or approved leave before its first day. The days return to your balance.</li>
      <li>When a team lead leaves, their team's waiting requests move to the People team.</li></ul></div>
    <div class="panel prose"><h2>Privacy and records</h2><ul>
      <li>You see your own leave, attendance and salary. Team leads see leave and attendance for their own team, never salaries.</li>
      <li>Colleagues in your department can see that you are away, not the type of leave or the reason.</li>
      <li>Your birthday shows to colleagues as day and month only, and only if you leave that switched on in your profile.</li>
      <li>Every change to a record or a leave request is logged with who made it and when. The log cannot be edited.</li></ul></div>`;
  },
};

/* ---------- dialogs ---------- */
function empDialog(e) {
  const mgrs = S.employees.filter((x) => x.role === 'manager' && x.active && (!e || x.id !== e.id));
  const v = e || { name: '', email: '', phone: '', designation: '', role: 'employee', department_id: '', manager_id: '', salary: '', date_joined: S.me.today };
  const d = $('#dlg');
  d.innerHTML = `<h2>${e ? 'Edit ' + esc(e.name) : 'Add employee'}</h2>
    <form id="empForm" class="fields two" data-id="${e ? e.id : ''}">
      <div><label>Name<input name="name" value="${esc(v.name)}" required></label></div>
      <div><label>Work email<input name="email" type="email" value="${esc(v.email)}" required></label></div>
      <div><label>Phone<input name="phone" value="${esc(v.phone)}"></label></div>
      <div><label>Job title<input name="designation" value="${esc(v.designation)}"></label></div>
      <div><label>Team<select name="department_id" required>${S.depts.map((x) => `<option value="${x.id}" ${x.id === v.department_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
      <div><label>Access${S.me.is_admin ? '' : ' (set by an admin)'}<select name="role" ${S.me.is_admin ? '' : 'disabled'}>${Object.entries(ROLE).map(([k, l]) => `<option value="${k}" ${k === v.role ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      <div><label>Reports to<select name="manager_id"><option value="">Leadership (People team approves leave)</option>${mgrs.map((x) => `<option value="${x.id}" ${x.id === v.manager_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
      <div><label>Salary a month, in rupees<input name="salary" type="number" min="0" step="1" value="${esc(v.salary)}" required></label></div>
      <div><label>Date of joining<input name="date_joined" type="date" value="${esc(v.date_joined)}" required></label></div>
      <div class="wide dlg-actions"><button type="button" class="btn quiet" data-act="dlg-close">Cancel</button><button class="btn go" type="submit">${e ? 'Save changes' : 'Add employee'}</button></div>
    </form>`;
  d.showModal();
}
function decideDialog(id, decision, who) {
  const d = $('#dlg'), yes = decision === 'approve';
  d.innerHTML = `<h2>${yes ? 'Approve' : 'Reject'} leave for ${esc(who)}</h2>
    <form id="decForm" data-id="${id}" data-d="${decision}">
      <label for="dc">${yes ? 'Note for ' + esc(who.split(' ')[0]) + ' (optional)' : 'Why are you rejecting it? They will see this.'}</label>
      <textarea id="dc" name="comment" rows="3" maxlength="300" ${yes ? '' : 'required'}></textarea>
      <div class="dlg-actions"><button type="button" class="btn quiet" data-act="dlg-close">Cancel</button>
        <button class="btn ${yes ? 'go' : 'danger'}" type="submit">${yes ? 'Approve leave' : 'Reject leave'}</button></div>
    </form>`;
  d.showModal();
}
function confirmDialog(title, text, label, onYes) {
  const d = $('#dlg');
  d.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="dlg-actions">
    <button class="btn quiet" data-act="dlg-close">Keep it</button><button class="btn danger" id="yesBtn">${esc(label)}</button></div>`;
  $('#yesBtn').onclick = guard(async () => { d.close(); await onYes(); });
  d.showModal();
}
function secretDialog(name, email, secret) {
  const d = $('#dlg');
  d.innerHTML = `<h2>Temporary password for ${esc(name)}</h2>
    <p>Share this with them privately. It is shown only once, and they must set their own password when they sign in with ${esc(email)}.</p>
    <div class="secret" id="secret">${esc(secret)}</div>
    <div class="dlg-actions"><button class="btn" id="copyBtn">Copy password</button><button class="btn go" data-act="dlg-close">Done</button></div>`;
  $('#copyBtn').onclick = guard(async () => { await navigator.clipboard.writeText(secret); toast('Password copied.', 'ok'); });
  d.showModal();
}

/* ---------- events ---------- */
document.addEventListener('click', guard(async (ev) => {
  const tabBtn = ev.target.closest('[data-tab]');
  if (tabBtn) return go(tabBtn.dataset.tab);
  const b = ev.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, id = Number(b.dataset.id);
  if (a === 'demo') { await api('/demo-login', 'POST', { employee_id: id }); S.tab = 'home'; S.launch = true; return boot(); }
  if (a === 'logout') { await api('/logout', 'POST'); S.me = null; S.home = null; return render(); }
  if (a === 'dlg-close') return $('#dlg').close();
  if (a === 'year') { S.year = b.dataset.y; return go('leave'); }
  if (a === 'month') {
    const [y, m] = S.month.split('-').map(Number), n = new Date(y, m - 1 + Number(b.dataset.step), 1);
    S.month = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`; return go('attendance');
  }
  if (a === 'clock-in') { await api('/attendance/clock-in', 'POST', { mode: b.dataset.mode }); S.launch = true; toast('Clocked in. Have a good day.', 'ok'); return go('home'); }
  if (a === 'clock-out') return confirmDialog('Clock out for today?', 'You can clock in only once a day, so clock out when you are done.', 'Clock out',
    async () => { await api('/attendance/clock-out', 'POST'); toast('Clocked out.', 'ok'); go('home'); });
  if (a === 'decide') return decideDialog(id, b.dataset.d, b.dataset.who);
  if (a === 'cancel') return confirmDialog('Cancel this leave?', 'If it was already approved, the days return to your balance.', 'Cancel leave',
    async () => { await api(`/leave/${id}/cancel`, 'POST'); toast('Leave cancelled.', 'ok'); go(S.tab); });
  if (a === 'emp-new' || a === 'emp-edit') {
    S.depts = S.depts || await api('/departments');
    return empDialog(a === 'emp-edit' ? S.employees.find((e) => e.id === id) : null);
  }
  if (a === 'emp-off') return confirmDialog(`Deactivate ${b.dataset.who}?`, 'They will be signed out and can no longer sign in. Their waiting leave requests are cancelled. Their records are kept.', 'Deactivate',
    async () => { await api(`/employees/${id}/deactivate`, 'POST'); toast('Deactivated.', 'ok'); go('employees'); });
  if (a === 'emp-on') { await api(`/employees/${id}/reactivate`, 'POST'); toast('Reactivated.', 'ok'); return go('employees'); }
  if (a === 'emp-reset') return confirmDialog(`Reset the password for ${b.dataset.who}?`, 'They will be signed out and need the new temporary password to get back in.', 'Reset password',
    async () => { const r = await api(`/employees/${id}/reset-password`, 'POST'); secretDialog(r.name, r.email, r.temp_password); });
  if (a === 'ann-new') {
    const d = $('#dlg');
    d.innerHTML = `<h2>Post an announcement</h2><form id="annForm" style="display:grid;gap:14px">
      <div><label for="an_t">Title</label><input id="an_t" name="title" maxlength="100" required></div>
      <div><label for="an_b">Message</label><textarea id="an_b" name="body" rows="5" maxlength="1500" required></textarea></div>
      <div class="dlg-actions"><button type="button" class="btn quiet" data-act="dlg-close">Cancel</button><button class="btn go" type="submit">Post to everyone</button></div></form>`;
    return d.showModal();
  }
  if (a === 'ann-del') return confirmDialog(`Remove "${b.dataset.name}"?`, 'People will no longer see this announcement on their home page.', 'Remove announcement',
    async () => { await api('/announcements/' + id, 'DELETE'); toast('Announcement removed.', 'ok'); go('home'); });
  if (a === 'hol-del') return confirmDialog(`Remove ${b.dataset.name}?`, 'That day will count as a working day again for new leave requests.', 'Remove holiday',
    async () => { await api('/holidays/' + b.dataset.date, 'DELETE'); toast('Holiday removed.', 'ok'); go('holidays'); });
}));

document.addEventListener('submit', guard(async (ev) => {
  ev.preventDefault();
  const f = ev.target, data = Object.fromEntries(new FormData(f));
  if (f.id === 'loginForm') { await api('/login', 'POST', data); S.tab = 'home'; S.launch = true; return boot(); }
  if (f.id === 'pwForm') { await api('/password', 'POST', data); toast('Password saved.', 'ok'); return boot(); }
  if (f.id === 'applyForm') {
    const r = await api('/leave', 'POST', data);
    toast(`Request sent to ${r.approver} for ${r.days} day${r.days > 1 ? 's' : ''}.`, 'ok'); S.year = r.start_date.slice(0, 4); return go('leave');
  }
  if (f.id === 'decForm') {
    await api(`/leave/${f.dataset.id}/decide`, 'POST', { decision: f.dataset.d, comment: data.comment });
    $('#dlg').close(); toast(f.dataset.d === 'approve' ? 'Leave approved. Balance updated.' : 'Leave rejected.', 'ok'); return go('approvals');
  }
  if (f.id === 'profileForm') {
    data.show_birthday = f.elements.show_birthday.checked;
    await api('/me/profile', 'PATCH', data); toast('Details saved.', 'ok'); return go('profile');
  }
  if (f.id === 'annForm') { await api('/announcements', 'POST', data); $('#dlg').close(); toast('Announcement posted.', 'ok'); return go('home'); }
  if (f.id === 'holForm') { await api('/holidays', 'POST', data); toast('Holiday added.', 'ok'); return go('holidays'); }
  if (f.id === 'empForm') {
    data.salary = Number(data.salary); data.department_id = Number(data.department_id);
    if (!data.role) data.role = f.dataset.id ? S.employees.find((e) => e.id === Number(f.dataset.id)).role : 'employee';
    data.manager_id = data.manager_id ? Number(data.manager_id) : null;
    if (f.dataset.id) { await api(`/employees/${f.dataset.id}`, 'PATCH', data); $('#dlg').close(); toast('Changes saved.', 'ok'); return go('employees'); }
    const r = await api('/employees', 'POST', data);
    await go('employees'); return secretDialog(r.name, r.email, r.temp_password);
  }
}));

document.addEventListener('change', async (ev) => {
  const el = ev.target, isRole = el.classList.contains('accessRole'), isAdmin = el.classList.contains('accessAdmin');
  if (!isRole && !isAdmin) return;
  try {
    await api('/access/' + el.dataset.id, 'POST', isRole ? { role: el.value } : { is_admin: el.checked });
    toast('Access updated.', 'ok'); S.me = await api('/me'); render();
  } catch (e) { toast(e.message, 'err'); go('access'); }
});

document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'peopleSearch') return;
  const q = ev.target.value.trim().toLowerCase(); let shown = 0;
  document.querySelectorAll('.person').forEach((p) => { const hit = p.dataset.q.includes(q); p.hidden = !hit; if (hit) shown++; });
  document.querySelectorAll('.dept').forEach((d) => (d.hidden = !d.querySelector('.person:not([hidden])')));
  $('#noPeople').hidden = shown > 0;
});

boot();
