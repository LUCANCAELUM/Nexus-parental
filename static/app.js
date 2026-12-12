/* Nexus parent dashboard — prototype design system + Firebase Auth + Cloud Firestore + Express device sync. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hm = (m) =>
  m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m` : `${Math.round(m)}m`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const cls = (s) => String(s || '').replace(/ /g, '_');

const SRC = {
  off: 'Official integration',
  dev: 'Device usage',
  meta: 'Metadata',
  child: 'Child-submitted',
  ai: 'AI assessment',
};
const src = (...k) => k.map((x) => `<span class="src ${x}"><i></i>${SRC[x]}</span>`).join(' ');

function alertSources(sourceStr) {
  const s = String(sourceStr || '').toLowerCase();
  const out = [];
  if (s.includes('child')) out.push('child');
  if (s.includes('ai') || s.includes('rules')) out.push('ai');
  if (s.includes('device')) out.push('dev');
  if (s.includes('meta')) out.push('meta');
  if (s.includes('off')) out.push('off');
  return out.length ? out : ['ai'];
}

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const GUEST_KEY = 'nexus_guest_v1';
let app;
let auth;
let db;
let googleProvider;
let metaCache = null;
let guestStore = null;

const st = {
  authReady: false,
  user: null,
  view: 'overview',
  children: [],
  child: null,
  dash: null,
  plat: 'WhatsApp',
  lvl: 'ALL',
  period: 'weekly',
  err: '',
  addingChild: false,
  confirmDeleteChild: false,
  loggingUsage: false,
  screenshotUrls: new Map(),
};

function createDefaultGuestStore() {
  const amaniId = 'guest-amani';
  const barakaId = 'guest-baraka';
  const amani = {
    id: amaniId,
    name: 'Amani',
    age: 14,
    os: 'android',
    whatsapp_limit: 90,
    social_limit: 180,
    quiet_start: '21:30',
    quiet_end: '06:00',
    school_start: '17:00',
    school_end: '19:00',
    night_alerts: 1,
    school_alerts: 0,
    unknown_alerts: 1,
    limit_alerts: 1,
    devicesCount: 0,
    lastSeen: 0,
  };
  const baraka = {
    id: barakaId,
    name: 'Baraka',
    age: 11,
    os: 'ios',
    whatsapp_limit: 60,
    social_limit: 90,
    quiet_start: '20:30',
    quiet_end: '06:30',
    school_start: '17:00',
    school_end: '19:00',
    night_alerts: 1,
    school_alerts: 1,
    unknown_alerts: 1,
    limit_alerts: 1,
    devicesCount: 0,
    lastSeen: 0,
  };

  const usage = [];
  const weekPattern = [
    ['WhatsApp', [96, 118, 71, 64, 80, 77, 104], 49],
    ['TikTok', [88, 102, 55, 49, 61, 58, 93], 24],
    ['Instagram', [34, 41, 22, 25, 19, 30, 38], 14],
    ['YouTube', [52, 75, 31, 28, 40, 33, 47], 8],
    ['Snapchat', [18, 22, 12, 9, 15, 11, 20], 12],
    ['Telegram', [6, 9, 4, 5, 3, 8, 12], 4],
    ['Discord', [41, 56, 14, 10, 18, 16, 49], 7],
  ];
  for (const [appName, minsArr, avgOpens] of weekPattern) {
    minsArr.forEach((minutes, idx) => {
      usage.push({
        day: isoDayOffset(6 - idx),
        app: appName,
        minutes,
        opens: avgOpens,
      });
    });
  }
  const prevTotals = [
    ['WhatsApp', 540],
    ['TikTok', 470],
    ['Instagram', 232],
    ['YouTube', 330],
    ['Snapchat', 101],
    ['Telegram', 21],
    ['Discord', 178],
  ];
  for (const [appName, minutes] of prevTotals) {
    usage.push({ day: isoDayOffset(10), app: appName, minutes, opens: 20 });
  }

  const rawHours = [14, 6, 1, 0, 0, 2, 18, 31, 9, 6, 8, 12, 38, 41, 22, 19, 44, 61, 58, 66, 81, 92, 57, 33];
  const hourly = rawHours.map((minutes, hour) => ({
    day: todayISO(),
    hour,
    minutes: Math.min(60, Math.round(minutes * 0.6)),
  }));

  const events = [];
  const smsInArr = [9, 6, 11, 8, 7, 10, 12];
  const smsOutArr = [4, 2, 5, 3, 3, 4, 6];
  const callInArr = [4, 5, 2, 3, 2, 3, 5];
  const callOutArr = [3, 4, 1, 2, 2, 1, 4];
  const callMissArr = [1, 2, 0, 3, 1, 1, 2];
  const callMinsArr = [31, 46, 9, 14, 12, 10, 38];

  for (let i = 0; i < 7; i++) {
    const day = isoDayOffset(6 - i);
    for (let n = 0; n < smsInArr[i]; n++) {
      const sender =
        i === 4 && n === 0
          ? '+254 7•• ••• 908'
          : i === 5 && n === 0
          ? '+254 7•• ••• 120'
          : '+254 7•• ••• 002';
      events.push({ kind: 'sms', direction: 'in', number: sender, at: `${day} 14:${String(10 + n).padStart(2, '0')}`, duration: 0 });
    }
    for (let n = 0; n < smsOutArr[i]; n++) {
      events.push({ kind: 'sms', direction: 'out', number: '+254 7•• ••• 002', at: `${day} 15:${String(10 + n).padStart(2, '0')}`, duration: 0 });
    }
    const perCallSec = callInArr[i] + callOutArr[i] > 0 ? Math.round((callMinsArr[i] * 60) / (callInArr[i] + callOutArr[i])) : 0;
    for (let n = 0; n < callInArr[i]; n++) {
      events.push({ kind: 'call', direction: 'in', number: '+254 7•• ••• 001', at: `${day} 18:${String(10 + n).padStart(2, '0')}`, duration: perCallSec });
    }
    for (let n = 0; n < callOutArr[i]; n++) {
      events.push({ kind: 'call', direction: 'out', number: '+254 7•• ••• 003', at: `${day} 13:${String(10 + n).padStart(2, '0')}`, duration: perCallSec });
    }
    for (let n = 0; n < callMissArr[i]; n++) {
      events.push({ kind: 'call', direction: 'missed', number: '+254 7•• ••• 412', at: `${day} 16:${String(15 + n * 13).padStart(2, '0')}`, duration: 0 });
    }
  }

  const amaniReports = [
    {
      id: 'rep-groom-1',
      created: `${isoDayOffset(1)} 21:48`,
      platform: 'Discord',
      kind: 'message',
      text: 'Screenshot Amani shared: "add me on the other app" … "dont tell your parents we talk"',
      imageId: '',
    },
    {
      id: 'rep-phish-1',
      created: `${isoDayOffset(2)} 14:12`,
      platform: 'SMS',
      kind: 'message',
      text: 'Text Amani reported: "I sent you KSh 2,500 by mistake, please send it back now before 3pm"',
      imageId: '',
    },
  ];
  const barakaReports = [
    {
      id: 'rep-bully-1',
      created: `${isoDayOffset(4)} 18:30`,
      platform: 'WhatsApp',
      kind: 'message',
      text: 'Screenshot Baraka shared: "nobody wants you in the team" … "remove him"',
      imageId: '',
    },
  ];

  const amaniAlerts = [
    {
      id: 'al-1',
      created: `${isoDayOffset(1)} 21:48`,
      level: 'HIGH',
      category: 'Possible grooming indicators',
      platform: 'Discord',
      title: 'New contact asked to move apps and keep it secret',
      why: 'Two warning signs appear together: a request to continue on another app, and a request not to tell anyone. This is an indicator, not proof.',
      source: 'child,ai',
      reportId: 'rep-groom-1',
      reviewed: 0,
    },
    {
      id: 'al-2',
      created: `${isoDayOffset(2)} 14:12`,
      level: 'MEDIUM',
      category: 'Phishing / financial scam',
      platform: 'SMS',
      title: 'Fake "money sent by mistake" text',
      why: 'It creates urgency and asks for money back. Reversal scams often look like this.',
      source: 'child,ai',
      reportId: 'rep-phish-1',
      reviewed: 0,
    },
    {
      id: 'al-3',
      created: '4 nights',
      level: 'MEDIUM',
      category: 'Late-night use',
      platform: 'WhatsApp',
      title: 'Phone active after quiet hours began',
      why: 'WhatsApp was in use after 21:30 on four of the last seven nights. Screen time says nothing about what was said.',
      source: 'device',
      reportId: '',
      reviewed: 0,
    },
    {
      id: 'al-4',
      created: `${isoDayOffset(3)} 16:05`,
      level: 'LOW',
      category: 'Unwanted contact',
      platform: 'Calls',
      title: 'Unknown number called three times',
      why: 'Repeated calls from a number that is not a saved contact. It may be harmless, such as a delivery rider.',
      source: 'meta',
      reportId: '',
      reviewed: 0,
    },
  ];

  const barakaAlerts = [
    {
      id: 'al-5',
      created: `${isoDayOffset(4)} 18:30`,
      level: 'MEDIUM',
      category: 'Cyberbullying indicators',
      platform: 'WhatsApp',
      title: 'Group messages mocking Baraka',
      why: 'Repeated put-downs aimed at one person, and a call to exclude them.',
      source: 'child,ai',
      reportId: 'rep-bully-1',
      reviewed: 0,
    },
  ];

  return {
    children: [amani, baraka],
    byChild: {
      [amaniId]: {
        usage,
        hourly,
        events,
        reports: amaniReports,
        alerts: amaniAlerts,
        contacts: [
          { id: 'ct-1', kind: 'emergency', name: 'Dad', number: '+254 7•• ••• 001' },
          { id: 'ct-2', kind: 'trusted', name: 'Mum', number: '+254 7•• ••• 002' },
          { id: 'ct-3', kind: 'trusted', name: 'Aunt Wanjiru', number: '+254 7•• ••• 003' },
          { id: 'ct-4', kind: 'trusted', name: 'School office', number: '' },
          { id: 'ct-5', kind: 'blocked', name: '+254 7•• ••• 908', number: '+254 7•• ••• 908' },
        ],
      },
      [barakaId]: {
        usage: [],
        hourly: [],
        events: [],
        reports: barakaReports,
        alerts: barakaAlerts,
        contacts: [
          { id: 'ct-b1', kind: 'emergency', name: 'Mum', number: '+254 7•• ••• 002' },
          { id: 'ct-b2', kind: 'trusted', name: 'Dad', number: '+254 7•• ••• 001' },
        ],
      },
    },
  };
}

function getGuestStore() {
  if (guestStore) return guestStore;
  try {
    const raw = localStorage.getItem(GUEST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.children) && parsed.byChild) {
        guestStore = parsed;
        return guestStore;
      }
    }
  } catch {
    // ignore corrupt storage
  }
  guestStore = createDefaultGuestStore();
  return guestStore;
}

function saveGuestStore() {
  try {
    if (guestStore) localStorage.setItem(GUEST_KEY, JSON.stringify(guestStore));
  } catch {
    // ignore storage quota errors
  }
}

function localRuleCheck(text) {
  const rules = [
    ['HIGH', 'Possible grooming indicators', /don'?t tell|our secret|send (me )?(a )?(pic|photo)|are you alone/i, 'It asks for secrecy or personal photos. This is an indicator, not proof.'],
    ['HIGH', 'Threat or blackmail', /or else|i will (post|share|hurt)|i'll (post|share|hurt)|kill/i, 'Contains threatening or coercive wording.'],
    ['MEDIUM', 'Phishing or suspicious link', /https?:|bit\.ly|www\.|\bpin\b|password|\bcode\b|prize|won|send (it|the money) back/i, 'Contains a link, urgency, or request for money/codes.'],
    ['MEDIUM', 'Cyberbullying indicators', /stupid|ugly|loser|nobody (likes|wants)|hate you/i, 'Contains repeated put-downs or exclusion language.'],
    ['MEDIUM', 'Move to another platform', /add me on|message me on|move to/i, 'Asks to move the conversation onto another app.'],
  ];
  const hit = rules.find((r) => r[2].test(text));
  if (hit) return { level: hit[0], category: hit[1], why: hit[3] };
  return {
    level: 'LOW',
    category: 'No pattern matched',
    why: 'The indicator rules found nothing specific. A child choosing to share it still matters, so read it together.',
  };
}

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid || null,
      email: auth?.currentUser?.email || null,
      emailVerified: auth?.currentUser?.emailVerified ?? null,
      isAnonymous: auth?.currentUser?.isAnonymous ?? null,
      tenantId: auth?.currentUser?.tenantId || null,
      providerInfo:
        auth?.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

async function api(path, opts = {}) {
  const headers = {};
  if (opts.body) {
    headers['Content-Type'] = 'application/json';
    headers['X-Nexus'] = '1';
  }
  if (opts.auth && auth?.currentUser) {
    const idToken = await auth.currentUser.getIdToken();
    headers['Authorization'] = `Bearer ${idToken}`;
  }
  const res = await fetch(path, {
    method: opts.body ? 'POST' : 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const ctype = res.headers.get('content-type') || '';
  const data = ctype.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function nowStr() {
  const d = new Date();
  return `${todayISO()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function isoDayOffset(daysBack) {
  const d = new Date();
  d.setDate(d.getDate() - daysBack);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shortDayLabel(iso) {
  try {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, { weekday: 'short' });
  } catch {
    return iso.slice(5);
  }
}

function digits(num) {
  return String(num || '').replace(/\D/g, '').slice(-9);
}

function makeDocId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

const VIEWS = {
  overview: 'Overview',
  sms: 'SMS Safety',
  calls: 'Call Intelligence',
  whatsapp: 'WhatsApp Safety',
  social: 'Social Media',
  threats: 'AI Threat Detection',
  reports: 'Communication Reports',
  settings: 'Safety Settings',
  integrations: 'Integrations',
};

const APPS = {
  SMS: 'SM',
  Calls: 'Ph',
  WhatsApp: 'WA',
  Instagram: 'IG',
  Facebook: 'Fb',
  TikTok: 'TT',
  Snapchat: 'Sc',
  Telegram: 'Tg',
  X: 'X',
  Discord: 'Dc',
  YouTube: 'YT',
  'Other apps': '+',
};

/* ---------- interactive SVG bar charts ---------- */
function bars(labels, series, { fmt = (v) => v, limit: limitVal, night, height = 190 } = {}) {
  const W = 600;
  const H = height;
  const L = 36;
  const B = 20;
  const n = labels.length || 1;
  const stack = labels.map((_, i) => sum(series.map((s) => s.v[i] || 0)));
  const top = Math.max(...stack, limitVal || 0, 1) * 1.12;
  const y = (v) => H - B - (v / top) * (H - B - 8);
  const step = (W - L) / n;
  const bw = Math.min(34, step * 0.62);
  let o = '';
  [0, 0.5, 1].forEach((f) => {
    const v = Math.max(...stack, limitVal || 0) * f;
    o += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 5}" y="${y(v) + 3}" text-anchor="end">${Math.round(v)}</text>`;
  });
  labels.forEach((l, i) => {
    const x = L + i * step + (step - bw) / 2;
    let base = 0;
    if (night && night(i)) {
      o += `<rect x="${L + i * step}" y="0" width="${step}" height="${H - B}" fill="var(--night)"/>`;
    }
    series.forEach((s) => {
      const v = s.v[i] || 0;
      if (!v) return;
      const h = y(base) - y(base + v);
      o += `<rect class="hit" x="${x}" y="${y(base + v)}" width="${bw}" height="${Math.max(1, h - 2)}" rx="3" fill="${s.c}" data-tip="${esc(l + ' · ' + s.n + ': ' + fmt(v))}"/>`;
      base += v;
    });
    if (n <= 12 || i % 3 === 0) {
      o += `<text x="${x + bw / 2}" y="${H - 5}" text-anchor="middle">${esc(l)}</text>`;
    }
  });
  if (limitVal) {
    o += `<line x1="${L}" x2="${W}" y1="${y(limitVal)}" y2="${y(limitVal)}" stroke="var(--high)" stroke-width="2" stroke-dasharray="5 4"/><text x="${L + 4}" y="${y(limitVal) - 5}">limit ${esc(fmt(limitVal))}</text>`;
  }
  const legend =
    series.length > 1
      ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.c}"></i>${esc(s.n)}</span>`).join('')}</div>`
      : '';
  const table = `<details class="small mute"><summary>Table view</summary><div class="scroll"><table><tr><th></th>${series.map((s) => `<th>${esc(s.n)}</th>`).join('')}</tr>${labels.map((l, i) => `<tr><td>${esc(l)}</td>${series.map((s) => `<td>${esc(fmt(s.v[i] || 0))}</td>`).join('')}</tr>`).join('')}</table></div></details>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart">${o}</svg>${legend}${table}`;
}

const panel = (title, sources, body) =>
  `<section class="panel"><div class="row between"><h2>${title}</h2><span class="row">${sources ? src(...sources) : ''}</span></div>${body}</section>`;

const stat = (label, val, sub, na) =>
  `<div class="stat ${na ? 'na' : ''}"><span class="small mute">${esc(label)}</span><strong>${esc(val)}</strong><span class="small mute">${esc(sub || '')}</span></div>`;

const badge = (status) => `<span class="tag ${cls(status)}">${esc(status)}</span>`;

function hourChart(d) {
  const qs = Number(String(d.child.quiet_start || '21:30').slice(0, 2));
  const qe = Number(String(d.child.quiet_end || '06:00').slice(0, 2));
  const hourLabels = [...Array(24).keys()].map((h) => String(h).padStart(2, '0'));
  const nightFn = (h) => Boolean(d.child.night_alerts) && (qs > qe ? h >= qs || h < qe : h >= qs && h < qe);
  return (
    bars(hourLabels, [{ n: 'Minutes, all communication apps', v: d.hours, c: 'var(--s1)' }], {
      fmt: hm,
      night: nightFn,
    }) +
    `<p class="small mute">Shaded hours are quiet hours (${esc(d.child.quiet_start)} to ${esc(d.child.quiet_end)}). Shading starts at the top of the hour.</p>`
  );
}

function alertHTML(a, open) {
  const imgUrl = a.imageId ? st.screenshotUrls.get(a.imageId) : null;
  const srcs = alertSources(a.source);
  return `<details class="alert" ${open ? 'open' : ''}><summary><span class="tag ${a.level}">${a.level}</span><span class="t">${esc(a.title)}</span><span class="small mute">${esc(a.platform)} · ${esc(a.created)}</span></summary>
  <div class="b">
    <div class="row">${src(...srcs)}<span class="small mute">Category: ${esc(a.category)}</span></div>
    <p>${esc(a.why)}</p>
    ${a.evidence ? `<div class="quote">${esc(a.evidence)}</div>` : ''}
    ${a.imageId ? (imgUrl ? `<img src="${imgUrl}" alt="Screenshot the child shared" style="max-width:260px;border-radius:8px;border:1px solid var(--line)">` : `<p class="small mute">Screenshot attached (${esc(a.imageId)})</p>`) : ''}
    <div><h3>What to do</h3><ul>${(a.actions || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div><h3>How to open the conversation</h3><p>${esc(a.say)}</p></div>
    <div class="row">${!a.reviewed ? `<button data-act="review" data-id="${esc(a.id)}">Mark reviewed</button>` : '<span class="small ok">Reviewed</span>'}</div>
  </div></details>`;
}

const alertList = (list, openFirst) =>
  list.length
    ? list.map((a, i) => alertHTML(a, openFirst && !i)).join('')
    : '<p class="mute">No alerts here. That means nothing was detected in what Nexus can see, not that nothing happened.</p>';

const iosNote = (what) =>
  panel(
    `${what} on iPhone`,
    null,
    `<p>Apple does not let Nexus read ${what.toLowerCase()} from ${esc(st.child?.name || 'your child')}'s iPhone, so there are no numbers or charts to show here. You can view screen time in Apple's own Screen Time on your iPhone through Family Sharing.</p>
    <p class="small mute">${esc(st.child?.name || 'Your child')} can still report a message or screenshot at <code>/child</code>, and app limits still work on the device.</p>`
  );

/* ---------- Firestore data access & sync ---------- */
async function ensureUserProfile(user) {
  const uid = user.uid;
  const userPath = `users/${uid}`;
  const privPath = `users/${uid}/private/info`;
  const displayName = String(user.displayName || user.email || 'Parent').slice(0, 100);
  const email = String(user.email || '').slice(0, 200);

  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) {
      await setDoc(doc(db, 'users', uid), {
        uid,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'users', uid), {
        displayName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, userPath);
  }

  try {
    const privSnap = await getDoc(doc(db, 'users', uid, 'private', 'info'));
    if (!privSnap.exists()) {
      await setDoc(doc(db, 'users', uid, 'private', 'info'), {
        uid,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'users', uid, 'private', 'info'), {
        email,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, privPath);
  }
}

async function syncPendingDeviceData() {
  if (!st.user) return;
  try {
    const res = await api('/api/sync/pending', { auth: true });
    const items = res.items || [];
    const uid = st.user.uid;
    const ackIds = [];

    for (const item of items) {
      const childExists = st.children.some((c) => c.id === item.childId);
      if (!childExists) {
        ackIds.push(item.syncId);
        continue;
      }
      const cid = item.childId;
      const batch = writeBatch(db);

      if (item.type === 'report') {
        const rep = item.payload.report;
        const repRef = doc(db, 'children', cid, 'reports', rep.reportId);
        batch.set(repRef, {
          parentId: uid,
          created: String(rep.created).slice(0, 16),
          platform: String(rep.platform).slice(0, 32),
          kind: rep.kind === 'age-inappropriate' ? 'age-inappropriate' : 'message',
          text: String(rep.text || '').slice(0, 5000),
          imageId: String(rep.imageId || '').slice(0, 64),
          createdAt: serverTimestamp(),
        });
        for (const al of item.payload.alerts || []) {
          const alRef = doc(db, 'children', cid, 'alerts', al.alertId);
          batch.set(alRef, {
            parentId: uid,
            created: String(al.created).slice(0, 16),
            level: al.level,
            category: String(al.category).slice(0, 80),
            platform: String(al.platform).slice(0, 32),
            title: String(al.title).slice(0, 160),
            why: String(al.why).slice(0, 600),
            source: String(al.source).slice(0, 40),
            reportId: String(al.reportId || '').slice(0, 128),
            dedupe: String(al.dedupe).slice(0, 128),
            reviewed: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } else if (item.type === 'usage') {
        for (const u of item.payload.usage || []) {
          const uidKey = `${u.day}_${String(u.app).replace(/[^a-zA-Z0-9_-]/g, '_')}`;
          batch.set(doc(db, 'children', cid, 'usage', uidKey), {
            parentId: uid,
            day: u.day,
            app: String(u.app).slice(0, 32),
            minutes: Math.trunc(u.minutes),
            opens: Math.trunc(u.opens),
            updatedAt: serverTimestamp(),
          });
        }
        for (const h of item.payload.hours || []) {
          const hidKey = `${h.day}_${h.hour}`;
          batch.set(doc(db, 'children', cid, 'hourly', hidKey), {
            parentId: uid,
            day: h.day,
            hour: Math.trunc(h.hour),
            minutes: Math.trunc(h.minutes),
            updatedAt: serverTimestamp(),
          });
        }
        for (const al of item.payload.alerts || []) {
          const alRef = doc(db, 'children', cid, 'alerts', al.alertId);
          const existingAl = await getDoc(alRef);
          if (existingAl.exists()) continue;
          batch.set(alRef, {
            parentId: uid,
            created: String(al.created).slice(0, 16),
            level: al.level,
            category: String(al.category).slice(0, 80),
            platform: String(al.platform).slice(0, 32),
            title: String(al.title).slice(0, 160),
            why: String(al.why).slice(0, 600),
            source: String(al.source).slice(0, 40),
            reportId: '',
            dedupe: String(al.dedupe).slice(0, 128),
            reviewed: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      } else if (item.type === 'events') {
        for (const ev of item.payload.events || []) {
          const eid = makeDocId('ev');
          batch.set(doc(db, 'children', cid, 'events', eid), {
            parentId: uid,
            kind: ev.kind,
            direction: ev.direction,
            number: String(ev.number).slice(0, 20),
            at: String(ev.at).slice(0, 16),
            duration: Math.trunc(ev.duration || 0),
            createdAt: serverTimestamp(),
          });
        }
      }

      try {
        await batch.commit();
        ackIds.push(item.syncId);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `children/${cid}`);
      }
    }

    if (ackIds.length) {
      await api('/api/sync/ack', { auth: true, body: { syncIds: ackIds } });
    }

    for (const [cid, info] of Object.entries(res.devices || {})) {
      const child = st.children.find((c) => c.id === cid);
      if (child && (child.devicesCount !== info.devices || child.lastSeen !== (info.lastSeen || 0))) {
        try {
          await updateDoc(doc(db, 'children', cid), {
            devicesCount: info.devices,
            lastSeen: info.lastSeen || 0,
            updatedAt: serverTimestamp(),
          });
          child.devicesCount = info.devices;
          child.lastSeen = info.lastSeen || 0;
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `children/${cid}`);
        }
      }
    }
  } catch (err) {
    console.warn('Device sync skipped:', err.message);
  }
}

async function loadScreenshots(reports) {
  const idToken = await auth.currentUser.getIdToken();
  for (const r of reports) {
    if (r.imageId && !st.screenshotUrls.has(r.imageId)) {
      try {
        const res = await fetch(`/api/screenshot?id=${encodeURIComponent(r.imageId)}`, {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (res.ok) {
          const blob = await res.blob();
          st.screenshotUrls.set(r.imageId, URL.createObjectURL(blob));
        }
      } catch {
        // ignore missing ephemeral screenshot
      }
    }
  }
}

function assembleDash(child, raw) {
  const usage = [...(raw.usage || [])].sort((a, b) => a.day.localeCompare(b.day));
  const contacts = [...(raw.contacts || [])];
  const contactMap = new Map();
  for (const c of contacts) {
    const d = digits(c.number);
    if (d) contactMap.set(d, c);
  }
  const events = [...(raw.events || [])]
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((e) => {
      const match = contactMap.get(digits(e.number));
      return { ...e, name: match?.name || null, contactKind: match?.kind || null };
    });

  const hours = Array(24).fill(0);
  for (const h of raw.hourly || []) {
    if (h.hour >= 0 && h.hour <= 23) hours[h.hour] += h.minutes;
  }

  const reports = [...(raw.reports || [])];
  const reportById = new Map(reports.map((r) => [r.id, r]));
  const rankMap = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const adviceMap = metaCache?.advice || {};
  const alerts = [...(raw.alerts || [])]
    .sort((a, b) => {
      const diff = (rankMap[a.level] ?? 9) - (rankMap[b.level] ?? 9);
      return diff !== 0 ? diff : String(b.created).localeCompare(String(a.created));
    })
    .map((a) => {
      const rep = a.reportId ? reportById.get(a.reportId) : null;
      const [actions, say] = adviceMap[a.level] || [[], ''];
      return {
        ...a,
        evidence: a.evidence || (rep ? rep.text : null),
        imageId: rep ? rep.imageId : '',
        actions,
        say,
      };
    });

  const have = new Set(usage.map((u) => u.app));
  for (const e of events) {
    have.add(e.kind === 'sms' ? 'SMS' : 'Calls');
  }
  const platformsObj = metaCache?.platforms || {};
  const matrix = Object.entries(platformsObj).map(([name, info]) => {
    let status = 'PERMISSION REQUIRED';
    if (name === 'SMS' || name === 'Calls') {
      status = child.os !== 'android' ? 'UNSUPPORTED' : have.has(name) ? 'CONNECTED' : 'PERMISSION REQUIRED';
    } else if (child.os !== 'android') {
      status = 'PARTIALLY SUPPORTED';
    } else {
      status = have.has(name) ? 'PARTIALLY SUPPORTED' : 'PERMISSION REQUIRED';
    }
    return { ...info, name, status };
  });

  return {
    child,
    today: todayISO(),
    usage,
    events,
    hours,
    alerts,
    reports,
    platforms: matrix,
    social: metaCache?.social || ['Instagram', 'Facebook', 'TikTok', 'Snapchat', 'Telegram', 'X', 'Discord', 'YouTube', 'Other apps'],
    ai_enabled: Boolean(metaCache?.ai_enabled),
    devices: child.devicesCount || 0,
    last_seen: child.lastSeen || null,
    contacts,
  };
}

async function loadDash() {
  if (!st.child) {
    st.dash = null;
    return;
  }
  if (!metaCache) {
    try {
      metaCache = await api('/api/meta');
    } catch {
      metaCache = { platforms: {}, social: [], advice: {}, ai_enabled: false };
    }
  }

  if (!st.user) {
    const store = getGuestStore();
    const raw = store.byChild[st.child.id] || { usage: [], hourly: [], events: [], reports: [], alerts: [], contacts: [] };
    st.dash = assembleDash(st.child, raw);
    return;
  }

  const uid = st.user.uid;
  const cid = st.child.id;
  await syncPendingDeviceData();

  const since = isoDayOffset(27);
  const week = isoDayOffset(6);

  let usage = [];
  let hourly = [];
  let events = [];
  let reports = [];
  let alerts = [];
  let contacts = [];

  try {
    const uSnap = await getDocs(
      query(collection(db, 'children', cid, 'usage'), where('parentId', '==', uid), limit(250))
    );
    usage = uSnap.docs.map((d) => d.data()).filter((u) => u.day >= since);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/usage`);
  }

  try {
    const hSnap = await getDocs(
      query(collection(db, 'children', cid, 'hourly'), where('parentId', '==', uid), limit(300))
    );
    hourly = hSnap.docs.map((d) => d.data()).filter((h) => h.day >= week);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/hourly`);
  }

  try {
    const eSnap = await getDocs(
      query(collection(db, 'children', cid, 'events'), where('parentId', '==', uid), limit(250))
    );
    events = eSnap.docs.map((d) => d.data()).filter((e) => e.at >= since);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/events`);
  }

  try {
    const rSnap = await getDocs(
      query(collection(db, 'children', cid, 'reports'), where('parentId', '==', uid), limit(100))
    );
    reports = rSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/reports`);
  }

  try {
    const aSnap = await getDocs(
      query(collection(db, 'children', cid, 'alerts'), where('parentId', '==', uid), limit(150))
    );
    alerts = aSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/alerts`);
  }

  try {
    const cSnap = await getDocs(
      query(collection(db, 'children', cid, 'contacts'), where('parentId', '==', uid), limit(100))
    );
    contacts = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, `children/${cid}/contacts`);
  }

  await loadScreenshots(reports);
  st.dash = assembleDash(st.child, { usage, hourly, events, reports, alerts, contacts });
}

async function refreshChildren() {
  if (!st.user) {
    const store = getGuestStore();
    st.children = store.children;
    if (st.child) {
      st.child = st.children.find((c) => c.id === st.child.id) || st.children[0] || null;
    } else if (st.children[0]) {
      st.child = st.children[0];
    }
    if (st.child) await loadDash();
    else st.dash = null;
    return;
  }

  const uid = st.user.uid;
  try {
    const q = query(collection(db, 'children'), where('parentId', '==', uid), limit(25));
    const snap = await getDocs(q);
    st.children = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'children');
  }

  if (st.child) {
    st.child = st.children.find((c) => c.id === st.child.id) || st.children[0] || null;
  } else if (st.children[0]) {
    st.child = st.children[0];
  }

  if (st.child) await loadDash();
  else st.dash = null;
}

/* ---------- helpers for weekly windows ---------- */
function last7Days(d) {
  const out = [];
  for (let i = 6; i >= 0; i--) out.push(isoDayOffset(i));
  return out;
}

function appSeriesForDays(d, appName, days) {
  return days.map((day) => (d.usage.find((u) => u.day === day && u.app === appName) || {}).minutes || 0);
}

function appPrevWeekTotal(d, appName) {
  const start = isoDayOffset(13);
  const end = isoDayOffset(7);
  return sum(d.usage.filter((u) => u.app === appName && u.day >= start && u.day <= end).map((u) => u.minutes));
}

function appOpensWeek(d, appName, days) {
  const first = days[0];
  return sum(d.usage.filter((u) => u.app === appName && u.day >= first).map((u) => u.opens || 0));
}

/* ---------- views ---------- */
function viewOverview(d) {
  const android = d.child.os === 'android';
  const days = last7Days(d);
  const labels = days.map(shortDayLabel);
  const wa = appSeriesForDays(d, 'WhatsApp', days);
  const socialTotal = days.map((day) =>
    sum(d.social.map((a) => (d.usage.find((u) => u.day === day && u.app === a) || {}).minutes || 0))
  );
  const smsIn = days.map((day) => d.events.filter((e) => e.kind === 'sms' && e.direction === 'in' && e.at.startsWith(day)).length);
  const smsOut = days.map((day) => d.events.filter((e) => e.kind === 'sms' && e.direction === 'out' && e.at.startsWith(day)).length);
  const callIn = days.map((day) => d.events.filter((e) => e.kind === 'call' && e.direction === 'in' && e.at.startsWith(day)).length);
  const callOut = days.map((day) => d.events.filter((e) => e.kind === 'call' && e.direction === 'out' && e.at.startsWith(day)).length);
  const callMiss = days.map((day) => d.events.filter((e) => e.kind === 'call' && e.direction === 'missed' && e.at.startsWith(day)).length);

  const unresolved = d.alerts.filter((a) => !a.reviewed);
  const attentionList = unresolved.length ? unresolved : d.alerts;
  const topAlert = attentionList[0];

  const hasUsage = d.usage.some((u) => u.day >= days[0]);
  const hasHours = sum(d.hours) > 0;
  const hasSms = sum(smsIn) + sum(smsOut) > 0;
  const hasCalls = sum(callIn) + sum(callOut) + sum(callMiss) > 0;

  const logUsagePanel =
    android && st.loggingUsage
      ? panel(
          `Log screen-time entry · ${esc(d.child.name)}`,
          ['dev'],
          `<div class="row">
            <input id="uday" type="date" value="${todayISO()}">
            <select id="uapp">${Object.keys(APPS)
              .filter((k) => k !== 'SMS' && k !== 'Calls')
              .map((a) => `<option>${esc(a)}</option>`)
              .join('')}</select>
            <input id="umins" type="number" min="0" max="1440" value="45" placeholder="Minutes" style="width:100px">
            <input id="uopens" type="number" min="0" max="10000" value="12" placeholder="Opens" style="width:90px">
            <button class="primary" data-act="saveusage">Save usage</button>
            <button data-act="toggleusage">Cancel</button>
          </div>`
        )
      : '';

  const unknownAlertsCount = d.alerts.filter((a) => /unwanted|unknown/i.test(a.category)).length;
  const scamAlertsCount = d.alerts.filter((a) => /phishing|scam|link/i.test(a.category)).length;
  const bullyAlertsCount = d.alerts.filter((a) => /cyber|bullying/i.test(a.category)).length;

  const insightCopy = topAlert
    ? android
      ? `${d.child.name}'s top item to review is "${topAlert.title}" (${topAlert.platform}, ${topAlert.level}). Handle high-priority reports calmly together before bringing up screen-time habits.`
      : `${d.child.name} shared "${topAlert.title}" (${topAlert.platform}). Choosing to share something takes trust—thank ${d.child.name} for bringing it to you first.`
    : `${d.child.name} currently has no flagged items across submitted reports or device activity. Remember that absence of alerts only reflects what Nexus can see.`;

  return `<div class="stats">
    ${android ? stat('Messages and calls', sum(smsIn) + sum(smsOut) + sum(callIn) + sum(callOut) + sum(callMiss), 'SMS and calls, 7 days') : stat('Messages and calls', 'Not available', 'iPhone', 1)}
    ${android ? stat('WhatsApp', hm(sum(wa)), '7 days on screen') : stat('WhatsApp', 'Not readable', 'iPhone', 1)}
    ${android ? stat('Social media', hm(sum(socialTotal)), '7 days on screen') : stat('Social media', 'Not readable', 'iPhone', 1)}
    ${stat('Unknown contacts', unknownAlertsCount, android ? 'repeat caller alerts' : 'reports only')}
    ${stat('Suspicious links or scams', scamAlertsCount, 'from reports')}
    ${stat('Bullying reports', bullyAlertsCount, 'from reports')}
  </div>
  ${panel(
    'Needs your attention',
    ['ai'],
    alertList(attentionList.slice(0, 3), true) +
      (d.alerts.length > 0 ? `<a href="#threats" data-view="threats" style="color:var(--acc)">See all ${d.alerts.length} alerts</a>` : '')
  )}
  ${
    android
      ? `<div class="grid">
    ${panel(
      'WhatsApp and social, minutes a day',
      ['dev'],
      hasUsage
        ? bars(labels, [
            { n: 'WhatsApp', v: wa, c: 'var(--s1)' },
            { n: 'Other social', v: socialTotal, c: 'var(--s2)' },
          ], { fmt: hm })
        : '<p class="mute">No screen-time data logged yet. Pair the Android companion or log daily app usage below.</p>'
    )}
    ${panel(
      'Time of day, 7 days',
      ['dev'],
      hasHours ? hourChart(d) : '<p class="mute">No hourly activity recorded yet. Paired Android devices send hourly screen-time buckets automatically.</p>'
    )}
    ${panel(
      'SMS trend',
      ['meta'],
      hasSms
        ? bars(labels, [
            { n: 'Received', v: smsIn, c: 'var(--s1)' },
            { n: 'Sent', v: smsOut, c: 'var(--s2)' },
          ])
        : '<p class="mute">No SMS metadata received yet.</p>'
    )}
    ${panel(
      'Call trend',
      ['meta'],
      hasCalls
        ? bars(labels, [
            { n: 'Incoming', v: callIn, c: 'var(--s1)' },
            { n: 'Outgoing', v: callOut, c: 'var(--s2)' },
            { n: 'Missed', v: callMiss, c: 'var(--s3)' },
          ])
        : '<p class="mute">No call metadata received yet.</p>'
    )}
  </div>`
      : iosNote('Usage and call data')
  }
  ${panel(
    'AI safety insight',
    ['ai'],
    `<p>${esc(insightCopy)}</p><p class="small mute">Assessment findings are indicators to check, never proof. Nexus does not read private message content.</p>`
  )}
  <div class="row">
    ${android ? '<button data-act="toggleusage">Log daily app usage</button>' : ''}
    <button data-act="syncnow">${android ? 'Sync device updates' : 'Sync child reports'}</button>
  </div>
  ${logUsagePanel}`;
}

function viewSms(d) {
  if (d.child.os !== 'android') return iosNote('SMS messages') + reportBox('SMS');
  const events = d.events.filter((e) => e.kind === 'sms');
  const days = last7Days(d);
  const labels = days.map(shortDayLabel);
  const inD = days.map((day) => events.filter((e) => e.direction === 'in' && e.at.startsWith(day)).length);
  const outD = days.map((day) => events.filter((e) => e.direction === 'out' && e.at.startsWith(day)).length);
  const unknownNumbers = new Set(events.filter((e) => e.direction === 'in' && !e.name).map((e) => e.number));
  const unknownCount = events.filter((e) => e.direction === 'in' && !e.name).length;
  const reportedScams = d.alerts.filter((a) => a.platform === 'SMS' && /scam|phishing|link/i.test(a.category)).length;

  return `${panel(
    'Access on this phone',
    ['meta'],
    `<div class="row">${badge('PERMISSION REQUIRED')}<span class="small">SMS metadata is visible only if ${esc(d.child.name)}'s Android device sets Nexus as its default SMS app.</span></div>
    <p class="small mute">Without that role there is no message log at all. Google Play has no parental-control exception for SMS access, so plan for review and possible refusal. Message text is not copied to this dashboard.</p>`
  )}
  <div class="stats">
    ${stat('Received', sum(inD), '7 days')}
    ${stat('Sent', sum(outD), '7 days')}
    ${stat('From unknown senders', unknownCount, `${unknownNumbers.size} distinct numbers`)}
    ${stat('Reported as scam', reportedScams, `by ${d.child.name}`)}
  </div>
  ${panel(
    'Messages by day',
    ['meta'],
    sum(inD) + sum(outD) > 0
      ? bars(labels, [
          { n: 'Received', v: inD, c: 'var(--s1)' },
          { n: 'Sent', v: outD, c: 'var(--s2)' },
        ])
      : '<p class="mute">No SMS metadata received in the last 7 days.</p>'
  )}
  ${panel(
    'Recent senders',
    ['meta'],
    `<div class="scroll"><table><tr><th>Time</th><th>Sender</th><th>Direction</th><th>Flag</th></tr>${
      events
        .slice(0, 20)
        .map((e) => {
          const flag =
            e.contactKind === 'blocked'
              ? '<td class="HIGH">Blocked sender</td>'
              : e.contactKind === 'trusted' || e.contactKind === 'emergency'
              ? '<td>Trusted</td>'
              : '<td class="MEDIUM">Unknown sender</td>';
          return `<tr><td>${esc(e.at)}</td><td>${esc(e.name || e.number)}</td><td>${e.direction === 'in' ? 'Received' : 'Sent'}</td>${flag}</tr>`;
        })
        .join('') || '<tr><td colspan="4" class="mute">No SMS metadata received yet.</td></tr>'
    }</table></div>`
  )}
  ${alertList(d.alerts.filter((a) => a.platform === 'SMS'))}
  ${reportBox('SMS')}`;
}

function viewCalls(d) {
  const events = d.events.filter((e) => e.kind === 'call');
  const lists = panel('Trusted and blocked', null, renderContacts(d));
  if (d.child.os !== 'android') return iosNote('Call history') + lists;
  const days = last7Days(d);
  const labels = days.map(shortDayLabel);
  const inD = days.map((day) => events.filter((e) => e.direction === 'in' && e.at.startsWith(day)).length);
  const outD = days.map((day) => events.filter((e) => e.direction === 'out' && e.at.startsWith(day)).length);
  const missD = days.map((day) => events.filter((e) => e.direction === 'missed' && e.at.startsWith(day)).length);
  const mins = days.map((day) => Math.round(sum(events.filter((e) => e.at.startsWith(day)).map((e) => e.duration || 0)) / 60));

  const timelineItems =
    events
      .slice(0, 20)
      .map((e) => {
        const who = esc(e.name || e.number);
        const dur = e.duration ? ` · ${hm(e.duration / 60)}` : '';
        const em = e.contactKind === 'emergency' ? ' · emergency contact' : '';
        const spanCls = e.direction === 'missed' && !e.name ? ' class="MEDIUM"' : '';
        return `<div><time>${esc(e.at)}</time><span${spanCls}>${who} · ${esc(e.direction)}${dur}${em}</span></div>`;
      })
      .join('') || '<div class="mute">No call metadata received yet.</div>';

  return `<div class="row">${badge('PERMISSION REQUIRED')}<span class="small mute">Needs Nexus as the default Phone app, subject to Google Play review. Calls are never recorded.</span></div>
  <div class="stats">
    ${stat('Incoming', sum(inD), '7 days')}
    ${stat('Outgoing', sum(outD), '7 days')}
    ${stat('Missed', sum(missD), '7 days')}
    ${stat('Talk time', hm(sum(mins)), '7 days')}
  </div>
  <div class="grid">
    ${panel(
      'Calls by day',
      ['meta'],
      sum(inD) + sum(outD) + sum(missD) > 0
        ? bars(labels, [
            { n: 'Incoming', v: inD, c: 'var(--s1)' },
            { n: 'Outgoing', v: outD, c: 'var(--s2)' },
            { n: 'Missed', v: missD, c: 'var(--s3)' },
          ])
        : '<p class="mute">No call metadata received in the last 7 days.</p>'
    )}
    ${panel(
      'Minutes on calls',
      ['meta'],
      sum(mins) > 0 ? bars(labels, [{ n: 'Minutes', v: mins, c: 'var(--s1)' }], { fmt: hm }) : '<p class="mute">No call duration data in the last 7 days.</p>'
    )}
  </div>
  ${panel('Call activity timeline', ['meta'], `<div class="tl">${timelineItems}</div>`)}
  ${alertList(d.alerts.filter((a) => a.platform === 'Calls'))}
  ${lists}`;
}

function renderContacts(d) {
  const chipList = (kind, emptyMsg = 'None yet') => {
    const items = d.contacts.filter((c) => c.kind === kind);
    return items.length
      ? items
          .map(
            (c) =>
              `<button data-act="delcontact" data-id="${esc(c.id)}" aria-label="Remove ${esc(c.name)}">${esc(c.name)}${c.number ? ' · ' + esc(c.number) : ''} ×</button>`
          )
          .join('')
      : `<span class="mute">${emptyMsg}</span>`;
  };
  return `<h3>Trusted contacts</h3><div class="row">${chipList('trusted')}</div>
  <h3>Blocked numbers</h3><div class="row">${chipList('blocked')}</div>
  <h3>Emergency contacts</h3><div class="row">${chipList('emergency')}</div>
  <div class="row">
    <input id="cname" placeholder="Name" maxlength="60">
    <input id="cnum" placeholder="Number (optional)" maxlength="20">
    <select id="ckind"><option value="trusted">Trusted</option><option value="blocked">Blocked</option><option value="emergency">Emergency</option></select>
    <button data-act="addcontact">Add</button>
  </div>
  <p class="small mute">Emergency contacts ring first and are never blocked.</p>`;
}

function viewWhatsapp(d) {
  const android = d.child.os === 'android';
  const days = last7Days(d);
  const labels = days.map(shortDayLabel);
  const wa = appSeriesForDays(d, 'WhatsApp', days);
  const prevTotal = appPrevWeekTotal(d, 'WhatsApp');
  const opens = appOpensWeek(d, 'WhatsApp', days);
  const weekSum = sum(wa);
  const pct = prevTotal > 0 ? `${weekSum >= prevTotal ? 'up' : 'down'} ${Math.abs(Math.round((weekSum / prevTotal - 1) * 100))}% on last week` : '7 days';
  const overDays = wa.filter((x) => x > d.child.whatsapp_limit).length;

  return `<div class="row">${badge('PARTIALLY SUPPORTED')}<span class="small mute">Nexus cannot read, decrypt or intercept WhatsApp messages or calls.</span></div>
  ${
    android
      ? `<div class="stats">
    ${stat('Today', hm(wa[6]), 'limit ' + hm(d.child.whatsapp_limit))}
    ${stat('Daily average', hm(weekSum / 7), '7 days')}
    ${stat('This week', hm(weekSum), pct)}
    ${stat('Opens', opens, opens ? `about ${Math.round(opens / 7)} a day` : '7 days')}
    ${stat('Notification counts', 'Off', 'needs extra permission', 1)}
  </div>
  ${panel(
    'Minutes a day against the limit',
    ['dev'],
    bars(labels, [{ n: 'WhatsApp', v: wa, c: 'var(--s1)' }], { fmt: hm, limit: d.child.whatsapp_limit }) +
      `<div class="row"><label for="limit" class="small">Daily limit: <b id="lv">${hm(d.child.whatsapp_limit)}</b></label><input type="range" id="limit" min="30" max="180" step="5" value="${d.child.whatsapp_limit}" data-set="whatsapp_limit"></div>
      <p class="small mute">${overDays} of 7 days went over this limit.</p>`
  )}`
      : iosNote('WhatsApp usage')
  }
  ${panel(
    'WhatsApp’s own parent controls',
    ['off'],
    `<p>Teen accounts let a linked parent manage who can add the teen to groups and see profile details, and get group join and leave notices. Messages and calls stay unreadable. Children under 13 use parent-managed accounts. Rollout is gradual.</p>
    <p class="small mute">These live inside WhatsApp. Nexus explains them but cannot read them.</p>`
  )}
  ${panel(
    'Spotting suspicious links',
    null,
    `<ul><li>A prize, job or refund you did not expect.</li><li>A short or misspelt web address.</li><li>Pressure to act in minutes, or a request for a PIN or code.</li></ul><p>Never share a verification code, even with a friend.</p>`
  )}
  ${alertList(d.alerts.filter((a) => a.platform === 'WhatsApp'))}
  ${reportBox('WhatsApp')}`;
}

function viewSocial(d) {
  const android = d.child.os === 'android';
  const names = Object.keys(APPS);
  const p = st.plat;
  const days = last7Days(d);
  const labels = days.map(shortDayLabel);
  const platInfo = d.platforms.find((x) => x.name === p) || {};
  const u = android && p !== 'SMS' && p !== 'Calls' ? appSeriesForDays(d, p, days) : null;
  const uSum = u ? sum(u) : 0;
  const prevTotal = u ? appPrevWeekTotal(d, p) : 0;
  const opens = u ? appOpensWeek(d, p, days) : 0;
  const al = d.alerts.filter((a) => a.platform === p);

  const detail = panel(
    `<span class="row"><span class="ico">${APPS[p] || '+'}</span>${esc(p)} · ${esc(d.child.name)}</span>`,
    u && uSum > 0 ? ['dev'] : null,
    `<div class="row">${badge(platInfo.status)}</div>
    ${
      u
        ? `<div class="stats">
      ${stat('This week', hm(uSum), prevTotal ? `${uSum >= prevTotal ? 'up' : 'down'} ${Math.abs(Math.round((uSum / prevTotal - 1) * 100))}% on last week` : 'no earlier use')}
      ${stat('Daily average', hm(uSum / 7), '')}
      ${stat('Opens', opens, '7 days')}
    </div>
    ${uSum > 0 ? bars(labels, [{ n: p, v: u, c: 'var(--s1)' }], { fmt: hm, limit: p === 'WhatsApp' ? d.child.whatsapp_limit : 0 }) : `<p class="mute">No usage figures received for ${esc(p)} in the last 7 days.</p>`}`
        : `<p class="mute">${p === 'SMS' || p === 'Calls' ? `See the ${p === 'SMS' ? 'SMS Safety' : 'Call Intelligence'} section for metadata.` : 'Usage for iPhone is not readable by Nexus.'}</p>`
    }
    <div class="scroll"><table>
      <tr><th>Configured restrictions</th><td>${p === 'WhatsApp' ? hm(d.child.whatsapp_limit) + ' a day; ' : ''}${d.child.night_alerts ? `quiet ${esc(d.child.quiet_start)}–${esc(d.child.quiet_end)}` : 'no night block'}${p === 'SMS' || p === 'Calls' ? ' (emergency contacts exempt)' : ''}</td></tr>
      <tr><th>Content access</th><td>${esc(platInfo.content || '')}</td></tr>
      <tr><th>Integration limits</th><td>${esc(platInfo.api || '')}</td></tr>
      <tr><th>Family tool</th><td>${esc(platInfo.family || '')}</td></tr>
    </table></div>
    <h3>Privacy and safety guidance</h3><p>${esc(platInfo.guide || '')}</p>
    <h3>Recent alerts</h3>${alertList(al)}
    <div class="row"><button data-act="ageflag" data-p="${esc(p)}">Report age-inappropriate content</button><span id="flag" class="small" role="status"></span></div>`
  );

  return `<div class="plats">${names
    .map((n) => {
      const info = d.platforms.find((x) => x.name === n) || {};
      const v = android && n !== 'SMS' && n !== 'Calls' ? sum(appSeriesForDays(d, n, days)) : 0;
      return `<button class="plat" data-act="plat" data-p="${esc(n)}" aria-pressed="${p === n}"><span class="row"><span class="ico">${APPS[n]}</span><b>${esc(n)}</b></span>${badge(info.status)}<span class="small">${v ? hm(v) + ' this week' : 'No usage figure'}</span></button>`;
    })
    .join('')}</div>
  <div id="detail">${detail}</div>
  ${reportBox(p)}`;
}

function reportBox(app) {
  return panel(
    `${esc(st.child?.name || 'Your child')} reports something · ${esc(app)}`,
    ['child', 'ai'],
    `<p class="small mute">Real reports come from your child's own page at <code>/child</code>. You can also test the built-in indicator rules here before saving or reviewing.</p>
    <label for="msg" class="small">Message text to check</label>
    <textarea id="msg" placeholder="Example: You won a prize, click bit.ly/claim and enter your PIN"></textarea>
    <div class="row"><button class="primary" data-act="check" data-app="${esc(app)}">Check message indicators</button><span id="res" class="small" role="status"></span></div>`
  );
}

function viewThreats(d) {
  const counts = { ALL: d.alerts.length, HIGH: 0, MEDIUM: 0, LOW: 0 };
  d.alerts.forEach((a) => counts[a.level]++);
  const list = d.alerts.filter((a) => st.lvl === 'ALL' || a.level === st.lvl);
  return `<p class="mute">The analyst only looks at what Nexus is allowed to see: reports from ${esc(d.child.name)}, call and text metadata, and screen time. An alert is a prompt to talk, not a verdict.</p>
  <div class="row">${['ALL', 'HIGH', 'MEDIUM', 'LOW'].map((l) => `<button data-act="lvl" data-l="${l}" aria-pressed="${st.lvl === l}">${l === 'ALL' ? 'All' : l} (${counts[l]})</button>`).join('')}</div>
  ${alertList(list, true)}
  ${panel('Risk levels', null, `<p><span class="tag LOW">LOW</span> Something to be aware of.</p><p><span class="tag MEDIUM">MEDIUM</span> Possible concern. Check in soon.</p><p><span class="tag HIGH">HIGH</span> Serious possible safety concern. Act today.</p>`)}
  ${panel('Patterns it looks for', null, `<p>Threats, harassment, repeated bullying, blackmail, money pressure, suspicious links, phishing, impersonation, unwanted contact, possible grooming, requests for personal details, and pushes to move to a less moderated app.</p><p class="small mute">Two engines run on anything your child chooses to submit: a fast rule-based check built into this app (always on), and an optional AI assessment (${d.ai_enabled ? 'currently enabled on this server' : 'currently not configured on this server'}). Neither reads WhatsApp, Instagram or any other encrypted or private content.</p>`)}`;
}

function buildReportText(d, period) {
  const days = period === 'monthly' ? 28 : 7;
  const start = isoDayOffset(days - 1);
  const prior = isoDayOffset(2 * days - 1);
  const c = d.child;

  const appTotals = new Map();
  let before = 0;
  let hasBefore = false;
  for (const u of d.usage) {
    if (u.day >= start) {
      appTotals.set(u.app, (appTotals.get(u.app) || 0) + u.minutes);
    } else if (u.day >= prior && u.day < start) {
      before += u.minutes;
      hasBefore = true;
    }
  }
  const usageRows = Array.from(appTotals.entries()).sort((a, b) => b[1] - a[1]);
  const eventGroups = new Map();
  for (const e of d.events) {
    if (e.at >= start) {
      const k = `${e.kind} ${e.direction}`;
      const prev = eventGroups.get(k) || { n: 0, d: 0 };
      prev.n += 1;
      prev.d += e.duration || 0;
      eventGroups.set(k, prev);
    }
  }
  const alerts = d.alerts.filter((a) => a.created >= start);
  const reports = d.reports.filter((r) => r.created >= start).length;
  const current = usageRows.reduce((acc, [, m]) => acc + m, 0);

  const out = [
    `NEXUS ${period.toUpperCase()} COMMUNICATION SAFETY REPORT`,
    `${c.name}, ${c.age}, ${c.os === 'ios' ? 'iPhone' : 'Android'} · ${start} to ${todayISO()}`,
    '',
    'APPLICATION USE (minutes)',
    ...(usageRows.length ? usageRows.map(([appName, m]) => `  ${appName}: ${hm(m)} (${m} min)`) : ['  No usage data received.']),
    '',
    'CALLS AND SMS',
    ...(eventGroups.size
      ? Array.from(eventGroups.entries()).map(
          ([k, v]) => `  ${k}: ${v.n}${v.d ? ` (${Math.floor(v.d / 60)} min)` : ''}`
        )
      : ['  No data received.']),
    '',
    `ITEMS REPORTED BY CHILD: ${reports}`,
    '',
    'SAFETY ALERTS',
    ...(alerts.length ? alerts.map((a) => `  [${a.level}] ${a.title} (${a.platform}, ${a.created})`) : ['  None recorded. This does not prove nothing happened.']),
    '',
    'RECOMMENDED',
    ...(alerts.length ? (alerts[0].actions || []).map((x) => `  - ${x}`) : ['  - Keep talking with your child.']),
    '',
    'POSITIVE SIGNS',
  ];
  const good = [];
  if (reports > 0) good.push(`${c.name} chose to share something. Thank them.`);
  if (hasBefore && current < before) good.push(`App time fell from ${before} to ${current} minutes against the previous period.`);
  out.push(...(good.length ? good.map((g) => `  - ${g}`) : ['  - Keep regular, calm check-ins going.']));
  return out.join('\n') + '\n';
}

function viewReports(d) {
  const txt = buildReportText(d, st.period);
  const m = st.period === 'monthly';
  const android = d.child.os === 'android';

  const weekAgo = isoDayOffset(6);
  const priorStart = isoDayOffset(13);
  const appThis = new Map();
  const appLast = new Map();
  for (const u of d.usage) {
    if (u.day >= weekAgo) appThis.set(u.app, (appThis.get(u.app) || 0) + u.minutes);
    else if (u.day >= priorStart && u.day < weekAgo) appLast.set(u.app, (appLast.get(u.app) || 0) + u.minutes);
  }
  const appRows = Array.from(appThis.entries()).sort((a, b) => b[1] - a[1]);

  const fourWeeks = [3, 2, 1, 0].map((w) => {
    const start = isoDayOffset((w + 1) * 7 - 1);
    const end = isoDayOffset(w * 7);
    const mins = sum(d.usage.filter((u) => u.day >= start && u.day <= end).map((u) => u.minutes));
    return Math.round((mins / 60) * 10) / 10;
  });

  return `<div class="row">
    ${['weekly', 'monthly']
      .map((p) => `<button data-act="period" data-p="${p}" aria-pressed="${st.period === p}">${p === 'weekly' ? 'Weekly' : 'Monthly'}</button>`)
      .join('')}
    <button data-act="copy">Copy report</button>
    <button data-act="dl" data-p="${st.period}">Download .txt</button>
    <span id="cp" class="small" role="status"></span>
  </div>
  ${
    android
      ? panel(
          m ? 'Four-week screen time, hours' : 'App breakdown, minutes this week',
          ['dev'],
          m
            ? bars(['Week 1', 'Week 2', 'Week 3', 'This week'], [{ n: 'Hours', v: fourWeeks, c: 'var(--s1)' }], { fmt: (v) => `${v}h` })
            : `<div class="scroll"><table><tr><th>App</th><th>This week</th><th>Last week</th></tr>${
                appRows.map(([a, v]) => `<tr><td>${esc(a)}</td><td>${hm(v)}</td><td>${appLast.get(a) ? hm(appLast.get(a)) : '—'}</td></tr>`).join('') ||
                '<tr><td colspan="3" class="mute">No screen-time logged this week yet.</td></tr>'
              }</table></div>`
        )
      : iosNote('Screen time')
  }
  ${panel('Report text', null, `<pre class="quote" id="rep" style="white-space:pre-wrap;margin:0">${esc(txt)}</pre>`)}`;
}

function viewSettings(d) {
  const c = d.child;
  const toggle = (key, label, help) =>
    `<div class="set"><span>${esc(label)}<br><span class="small mute">${esc(help)}</span></span><button data-act="tog" data-k="${key}" aria-pressed="${!!c[key]}">${c[key] ? 'On' : 'Off'}</button></div>`;
  const android = c.os === 'android';
  return `<div class="grid">
  ${panel(
    'Alerts and rules',
    null,
    toggle('unknown_alerts', 'Unknown caller alerts', 'Android with the Phone role only') +
      toggle('limit_alerts', 'Safety notifications', 'Tell me when a daily usage limit is exceeded') +
      toggle('school_alerts', 'Social media school-night schedule', 'Sunday to Thursday, homework hours') +
      toggle('night_alerts', 'Night-time app restriction', 'Flag communication apps during quiet hours') +
      `<div class="row"><label for="qs">Quiet from</label><input type="time" id="qs" value="${esc(c.quiet_start)}"><label for="qe">to</label><input type="time" id="qe" value="${esc(c.quiet_end)}"></div>
       <div class="row"><label for="limit">WhatsApp daily limit: <b id="lv">${hm(c.whatsapp_limit)}</b></label><input type="range" id="limit" min="30" max="180" step="5" value="${Math.min(180, Math.max(30, c.whatsapp_limit))}" data-set="whatsapp_limit"></div>
       <div class="row"><label for="soclimit">Social media daily limit (minutes)</label><input type="number" id="soclimit" min="10" max="1440" value="${c.social_limit}" style="width:110px"></div>
       <div class="row">
         <button class="primary" data-act="savesettings">Save</button>
         ${
           st.confirmDeleteChild
             ? `<button data-act="confirmdeletechild" style="border-color:var(--high);color:var(--high)">Confirm remove ${esc(c.name)}</button><button data-act="canceldeletechild">Cancel</button>`
             : `<button data-act="askdeletechild">Remove child</button>`
         }
       </div>`
  )}
  ${panel(
    `What ${esc(c.name)} sees`,
    null,
    `<p>Hi ${esc(c.name)}. Your parent uses Nexus to help keep you safe.</p>
    <ul>
      ${android ? '<li>They can see how long apps are open, and who texts or calls and when.</li>' : '<li>They can set app limits. Nexus cannot read your usage, messages or calls.</li>'}
      <li>They cannot read your WhatsApp or other private chats.</li>
      <li>Anything you report is shared only when you press send.</li>
      ${c.night_alerts ? `<li>Quiet hours run from ${esc(c.quiet_start)} to ${esc(c.quiet_end)}.</li>` : ''}
      <li>Family emergency contacts can always reach you.</li>
    </ul>
    <p class="small mute">Suggested by age: ${c.age < 13 ? 'under 13, tighter limits and approved contacts, set together.' : '13 to 17, agreed limits with more say for the child.'}</p>
    <p class="small mute">Open <code>/child</code> on their phone, or share a pairing code from the Integrations page.</p>`
  )}
  </div>`;
}

function viewIntegrations(d) {
  const android = d.child.os === 'android';
  return `<p class="mute">Statuses describe what this build can do on ${esc(d.child.name)}'s ${android ? 'Android phone' : 'iPhone'}.</p>
  ${panel(
    'This child’s device',
    null,
    `<div class="row">${badge(d.devices ? 'CONNECTED' : 'PERMISSION REQUIRED')}<span>${d.devices ? 'A companion is paired. Last seen: ' + esc(d.last_seen ? new Date(d.last_seen * 1000).toLocaleString() : 'never') : 'No companion paired yet.'}</span></div>
  <div class="row"><button data-act="paircode">Generate a pairing code</button><span id="pc" class="small"></span>${d.devices ? '<button data-act="unpair">Remove paired device</button>' : ''}</div>
  <p class="small mute">A code is valid for 15 minutes. Enter it on the child’s companion app or at <code>/child</code> on their phone.</p>`
  )}
  ${panel(
    'Data sources',
    null,
    `<div class="row">${badge(android ? (d.devices ? 'CONNECTED' : 'PARTIALLY SUPPORTED') : 'PARTIALLY SUPPORTED')}<span>Device usage statistics ${android ? (d.devices ? '(companion paired)' : '(requires Android Usage Access)') : '(limits only; figures stay on the device)'}</span></div>
    <div class="row">${badge(d.devices ? 'CONNECTED' : 'PERMISSION REQUIRED')}<span>Child reports and screenshots (${d.devices ? 'ready at /child' : 'pair child device to enable /child'})</span></div>
    <p class="small mute">Android: screen time per app (Usage Access). iOS: Screen Time framework, usage shown only inside Apple's sealed view.</p>`
  )}
  ${panel(
    'Platform capability matrix',
    null,
    `<div class="scroll"><table class="matrix"><tr><th>Platform</th><th>Status here</th><th>Official API</th><th>Android</th><th>iOS</th><th>Permission</th><th>Metadata</th><th>Content limit</th><th>Parental mechanism</th></tr>
  ${d.platforms
    .map(
      (p) =>
        `<tr><td><b>${esc(p.name)}</b></td><td>${badge(p.status)}</td><td>${esc(p.api)}</td><td>${esc(p.android)}</td><td>${esc(p.ios)}</td><td>${esc(p.permission)}</td><td>${esc(p.metadata)}</td><td>${esc(p.content)}</td><td>${esc(p.family)}</td></tr>`
    )
    .join('')}
  </table></div><p class="small mute">Checked December 2026. Platform rules change often — verify again before relying on this for a release.</p>`
  )}`;
}

const RENDER = {
  overview: viewOverview,
  sms: viewSms,
  calls: viewCalls,
  whatsapp: viewWhatsapp,
  social: viewSocial,
  threats: viewThreats,
  reports: viewReports,
  settings: viewSettings,
  integrations: viewIntegrations,
};

/* ---------- shell ---------- */
function renderApp() {
  const tip = $('#tip');
  if (tip) tip.hidden = true;
  const d = st.dash;
  const nav = Object.entries(VIEWS)
    .map(([k, v]) => {
      const hi = k === 'threats' && d ? d.alerts.filter((a) => a.level === 'HIGH' && !a.reviewed).length : 0;
      return `<a href="#${k}" data-view="${k}" ${st.view === k ? 'aria-current="page"' : ''}>${v}${hi ? `<b>${hi} high</b>` : ''}</a>`;
    })
    .join('');

  const kidSwitch = st.children
    .map(
      (c) =>
        `<button data-act="kid" data-id="${esc(c.id)}" aria-pressed="${st.child && st.child.id === c.id}">${esc(c.name)}, ${c.age} · ${c.os === 'ios' ? 'iPhone' : 'Android'}</button>`
    )
    .join('');

  const addForm = st.addingChild
    ? `<section class="panel"><h2>Add a child</h2>
    <div class="row">
      <input id="newchildname" placeholder="Child's name" maxlength="60">
      <input id="newchildage" type="number" min="3" max="17" placeholder="Age (3-17)" style="width:110px">
      <select id="newchildos"><option value="android">Android</option><option value="ios">iPhone (iOS)</option></select>
      <button class="primary" data-act="savechild">Save child</button>
      <button data-act="cancelchild">Cancel</button>
    </div></section>`
    : '';

  const emptyState = `<section class="panel">
    <h2>Welcome to Nexus</h2>
    <p class="mute">Add a child profile to start monitoring app screen time, device pairing, and child safety reports, or load a sample family to explore the dashboard.</p>
    <div class="row">
      <button class="primary" data-act="addchild">+ Add child</button>
      <button data-act="seeddemo">Load sample family data</button>
    </div>
  </section>`;

  const authFooter = st.user
    ? `<div style="margin-top:20px;padding-top:14px;border-top:1px solid var(--line)" class="small mute">${esc(st.user.email || '')}</div>
       <div style="margin-top:8px"><button data-act="logout">Sign out</button></div>`
    : `<div style="margin-top:20px;padding-top:14px;border-top:1px solid var(--line)">
         <button data-act="googlelogin" style="width:100%">Sign in with Google</button>
         <div class="small mute" style="margin-top:6px">Optional · syncs family data &amp; live device pairing</div>
       </div>`;

  $('#root').innerHTML = `<div class="app"><aside><div class="brand">NEXUS<small>Communication Intelligence</small></div><nav>${nav}</nav>
    ${authFooter}</aside>
    <main><div class="top"><h1>${VIEWS[st.view]}</h1><div class="row"><span class="sample">${st.user ? 'Cloud synced' : 'Preview · sample data'}</span>${kidSwitch}<button data-act="addchild">+ Child</button></div></div>
    ${st.err ? `<p class="err">${esc(st.err)}</p>` : ''}
    ${addForm}
    ${d ? RENDER[st.view](d) : emptyState}</main></div>`;
}

async function seedSampleFamily() {
  if (!st.user || st.children.length > 0) return;
  const uid = st.user.uid;
  const amaniId = makeDocId('child');
  const barakaId = makeDocId('child');

  // Create child docs first so subcollection security rules (isChildParent) see existing parent docs
  try {
    await setDoc(doc(db, 'children', amaniId), {
      parentId: uid,
      name: 'Amani',
      age: 14,
      os: 'android',
      whatsapp_limit: 90,
      social_limit: 180,
      quiet_start: '21:30',
      quiet_end: '06:00',
      school_start: '17:00',
      school_end: '19:00',
      night_alerts: 1,
      school_alerts: 0,
      unknown_alerts: 1,
      limit_alerts: 1,
      devicesCount: 0,
      lastSeen: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'children', barakaId), {
      parentId: uid,
      name: 'Baraka',
      age: 11,
      os: 'ios',
      whatsapp_limit: 60,
      social_limit: 90,
      quiet_start: '20:30',
      quiet_end: '06:30',
      school_start: '17:00',
      school_end: '19:00',
      night_alerts: 1,
      school_alerts: 1,
      unknown_alerts: 1,
      limit_alerts: 1,
      devicesCount: 0,
      lastSeen: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `children/${amaniId}`);
  }

  const batch = writeBatch(db);

  // Contacts for Amani
  const contacts = [
    ['emergency', 'Dad', '+254700000001'],
    ['trusted', 'Mum', '+254700000002'],
    ['trusted', 'Aunt Wanjiru', '+254700000003'],
    ['blocked', '+254700000908', '+254700000908'],
  ];
  for (const [kind, name, number] of contacts) {
    batch.set(doc(db, 'children', amaniId, 'contacts', makeDocId('ct')), {
      parentId: uid,
      kind,
      name,
      number,
      createdAt: serverTimestamp(),
    });
  }

  // 7-day usage for Amani matching prototype proportions
  const weekPattern = [
    ['WhatsApp', [96, 118, 71, 64, 80, 77, 104], 49],
    ['TikTok', [88, 102, 55, 49, 61, 58, 93], 24],
    ['Instagram', [34, 41, 22, 25, 19, 30, 38], 14],
    ['YouTube', [52, 75, 31, 28, 40, 33, 47], 8],
    ['Discord', [41, 56, 14, 10, 18, 16, 49], 7],
  ];
  for (const [appName, minsArr, avgOpens] of weekPattern) {
    minsArr.forEach((minutes, idx) => {
      const day = isoDayOffset(6 - idx);
      batch.set(doc(db, 'children', amaniId, 'usage', `${day}_${appName}`), {
        parentId: uid,
        day,
        app: appName,
        minutes,
        opens: avgOpens,
        updatedAt: serverTimestamp(),
      });
    });
  }

  // Hourly distribution across the day including quiet hours
  const hourSamples = [
    [0, 12],
    [7, 25],
    [12, 34],
    [16, 42],
    [18, 51],
    [20, 60],
    [21, 58],
    [22, 44],
    [23, 24],
  ];
  for (const [hour, minutes] of hourSamples) {
    const day = todayISO();
    batch.set(doc(db, 'children', amaniId, 'hourly', `${day}_${hour}`), {
      parentId: uid,
      day,
      hour,
      minutes,
      updatedAt: serverTimestamp(),
    });
  }

  // Sample SMS & Call metadata events across the last week
  const eventSamples = [
    ['call', 'in', '+254700000001', 0, '18:02', 360],
    ['call', 'out', '+254700000003', 0, '13:40', 660],
    ['sms', 'in', '+254700000002', 0, '17:20', 0],
    ['sms', 'in', '+254700000120', 1, '09:03', 0],
    ['sms', 'in', '+254700000908', 2, '14:12', 0],
    ['call', 'missed', '+254700000412', 3, '16:41', 0],
    ['call', 'missed', '+254700000412', 3, '16:19', 0],
    ['call', 'missed', '+254700000412', 3, '16:05', 0],
  ];
  for (const [kind, direction, number, back, hhmm, duration] of eventSamples) {
    batch.set(doc(db, 'children', amaniId, 'events', makeDocId('ev')), {
      parentId: uid,
      kind,
      direction,
      number,
      at: `${isoDayOffset(back)} ${hhmm}`,
      duration,
      createdAt: serverTimestamp(),
    });
  }

  // Sample Alerts for Amani and Baraka
  batch.set(doc(db, 'children', amaniId, 'alerts', makeDocId('al')), {
    parentId: uid,
    created: nowStr(),
    level: 'HIGH',
    category: 'Possible grooming indicators',
    platform: 'Discord',
    title: 'New contact asked to move apps and keep it secret',
    why: 'Two warning signs appear together: a request to continue on another app, and a request not to tell anyone. This is an indicator, not proof.',
    source: 'child,ai',
    reportId: '',
    dedupe: `sample-groom-${todayISO()}`,
    reviewed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'children', amaniId, 'alerts', makeDocId('al')), {
    parentId: uid,
    created: nowStr(),
    level: 'MEDIUM',
    category: 'Phishing / financial scam',
    platform: 'SMS',
    title: 'Fake "money sent by mistake" text',
    why: 'It creates urgency and asks for money back. Reversal scams often look like this.',
    source: 'child,ai',
    reportId: '',
    dedupe: `sample-phish-${todayISO()}`,
    reviewed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'children', amaniId, 'alerts', makeDocId('al')), {
    parentId: uid,
    created: nowStr(),
    level: 'MEDIUM',
    category: 'Late-night use',
    platform: 'WhatsApp',
    title: 'Phone active after quiet hours began',
    why: 'WhatsApp was in use after 21:30. Screen time says nothing about what was said.',
    source: 'device',
    reportId: '',
    dedupe: `wa-limit-${todayISO()}`,
    reviewed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'children', amaniId, 'alerts', makeDocId('al')), {
    parentId: uid,
    created: nowStr(),
    level: 'LOW',
    category: 'Unwanted contact',
    platform: 'Calls',
    title: 'Unknown number called three times',
    why: 'Repeated calls from a number that is not a saved contact. It may be harmless, such as a delivery rider.',
    source: 'meta',
    reportId: '',
    dedupe: `sample-calls-${todayISO()}`,
    reviewed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'children', barakaId, 'alerts', makeDocId('al')), {
    parentId: uid,
    created: nowStr(),
    level: 'MEDIUM',
    category: 'Cyberbullying indicators',
    platform: 'WhatsApp',
    title: 'Group messages mocking Baraka',
    why: 'Repeated put-downs aimed at one person, and a call to exclude them.',
    source: 'child,ai',
    reportId: '',
    dedupe: `sample-bully-${todayISO()}`,
    reviewed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `children/${amaniId}`);
  }
}

async function deleteChildAndSubcollections(cid) {
  const uid = st.user.uid;
  const subs = ['contacts', 'usage', 'hourly', 'events', 'reports', 'alerts'];
  for (const sub of subs) {
    try {
      const snap = await getDocs(query(collection(db, 'children', cid, sub), where('parentId', '==', uid), limit(250)));
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      if (!snap.empty) await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `children/${cid}/${sub}`);
    }
  }
  try {
    await deleteDoc(doc(db, 'children', cid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `children/${cid}`);
  }
}

document.addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-view]');
  if (nav) {
    e.preventDefault();
    st.view = nav.dataset.view;
    st.plat = st.plat || 'WhatsApp';
    st.err = '';
    if (location.hash !== `#${st.view}`) history.replaceState(null, '', `#${st.view}`);
    renderApp();
    window.scrollTo(0, 0);
    return;
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const d = b.dataset;
  st.err = '';
  try {
    if (d.act === 'googlelogin') {
      await signInWithPopup(auth, googleProvider);
      return;
    }
    if (d.act === 'logout') {
      await signOut(auth);
      return;
    }
    if (d.act === 'seeddemo') {
      if (st.user) {
        await seedSampleFamily();
      } else {
        guestStore = createDefaultGuestStore();
        saveGuestStore();
      }
      await refreshChildren();
      renderApp();
      return;
    }
    if (d.act === 'addchild') {
      st.addingChild = !st.addingChild;
      renderApp();
      return;
    }
    if (d.act === 'cancelchild') {
      st.addingChild = false;
      renderApp();
      return;
    }
    if (d.act === 'savechild') {
      const name = $('#newchildname').value.trim().slice(0, 60);
      const age = parseInt($('#newchildage').value, 10);
      const os = $('#newchildos').value;
      if (!name || !Number.isInteger(age) || age < 3 || age > 17 || !['android', 'ios'].includes(os)) {
        st.err = 'Name (1-60 chars), age (3-17), and phone OS are required.';
        renderApp();
        return;
      }
      const cid = makeDocId('child');
      const childObj = {
        name,
        age,
        os,
        whatsapp_limit: 90,
        social_limit: 180,
        quiet_start: '21:30',
        quiet_end: '06:00',
        school_start: '17:00',
        school_end: '19:00',
        night_alerts: 1,
        school_alerts: 0,
        unknown_alerts: 1,
        limit_alerts: 1,
        devicesCount: 0,
        lastSeen: 0,
      };
      if (!st.user) {
        const store = getGuestStore();
        store.children.push({ id: cid, ...childObj });
        store.byChild[cid] = { usage: [], hourly: [], events: [], reports: [], alerts: [], contacts: [] };
        saveGuestStore();
      } else {
        try {
          await setDoc(doc(db, 'children', cid), {
            parentId: st.user.uid,
            ...childObj,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `children/${cid}`);
        }
      }
      st.addingChild = false;
      await refreshChildren();
      st.child = st.children.find((c) => c.id === cid) || st.child;
      if (st.child) await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'kid') {
      st.child = st.children.find((c) => c.id === d.id) || st.child;
      st.confirmDeleteChild = false;
      st.dash = null;
      renderApp();
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'toggleusage') {
      st.loggingUsage = !st.loggingUsage;
      renderApp();
      return;
    }
    if (d.act === 'saveusage') {
      const day = $('#uday').value;
      const appName = $('#uapp').value;
      const mins = parseInt($('#umins').value, 10);
      const opens = parseInt($('#uopens').value, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(mins) || mins < 0 || mins > 1440 || !Number.isInteger(opens) || opens < 0) {
        st.err = 'Valid date, minutes (0-1440), and opens are required.';
        renderApp();
        return;
      }
      const cid = st.child.id;
      if (!st.user) {
        const store = getGuestStore();
        const raw = store.byChild[cid] || (store.byChild[cid] = { usage: [], hourly: [], events: [], reports: [], alerts: [], contacts: [] });
        const existing = raw.usage.find((u) => u.day === day && u.app === appName);
        if (existing) {
          existing.minutes = mins;
          existing.opens = opens;
        } else {
          raw.usage.push({ day, app: appName, minutes: mins, opens });
        }
        if (st.child.limit_alerts && appName === 'WhatsApp' && mins > st.child.whatsapp_limit) {
          const alId = `wa-limit-${day}`;
          if (!raw.alerts.some((a) => a.id === alId)) {
            raw.alerts.push({
              id: alId,
              created: nowStr(),
              level: 'MEDIUM',
              category: 'Excessive usage',
              platform: 'WhatsApp',
              title: `WhatsApp limit exceeded on ${day}`,
              why: `More than the ${st.child.whatsapp_limit} minute limit. Screen time says nothing about content.`,
              source: 'device',
              reportId: '',
              reviewed: 0,
            });
          }
        }
        saveGuestStore();
      } else {
        const uidKey = `${day}_${appName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
        try {
          await setDoc(doc(db, 'children', cid, 'usage', uidKey), {
            parentId: st.user.uid,
            day,
            app: appName.slice(0, 32),
            minutes: mins,
            opens,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `children/${cid}/usage/${uidKey}`);
        }
        if (st.child.limit_alerts && appName === 'WhatsApp' && mins > st.child.whatsapp_limit) {
          const alId = `wa-limit-${day}`;
          try {
            const alRef = doc(db, 'children', cid, 'alerts', alId);
            const existingAl = await getDoc(alRef);
            if (!existingAl.exists()) {
              await setDoc(alRef, {
                parentId: st.user.uid,
                created: nowStr(),
                level: 'MEDIUM',
                category: 'Excessive usage',
                platform: 'WhatsApp',
                title: `WhatsApp limit exceeded on ${day}`,
                why: `More than the ${st.child.whatsapp_limit} minute limit. Screen time says nothing about content.`,
                source: 'device',
                reportId: '',
                dedupe: alId,
                reviewed: 0,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, `children/${cid}/alerts/${alId}`);
          }
        }
      }
      st.loggingUsage = false;
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'syncnow') {
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'plat') {
      st.plat = d.p;
      renderApp();
      const det = $('#detail');
      if (det) det.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (d.act === 'lvl') {
      st.lvl = d.l;
      renderApp();
      return;
    }
    if (d.act === 'period') {
      st.period = d.p;
      renderApp();
      return;
    }
    if (d.act === 'copy') {
      const txt = buildReportText(st.dash, st.period);
      const fail = () => {
        const el = $('#rep');
        if (el) {
          const r = document.createRange();
          r.selectNodeContents(el);
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        }
        const cp = $('#cp');
        if (cp) cp.textContent = 'Text selected. Press copy.';
      };
      try {
        await navigator.clipboard.writeText(txt);
        const cp = $('#cp');
        if (cp) cp.textContent = 'Copied';
      } catch {
        fail();
      }
      return;
    }
    if (d.act === 'dl') {
      const txt = buildReportText(st.dash, d.p);
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `nexus-${d.p}-report.txt`;
      a.click();
      URL.revokeObjectURL(a.href);
      return;
    }
    if (d.act === 'review') {
      const cid = st.child.id;
      if (!st.user) {
        const store = getGuestStore();
        const al = store.byChild[cid]?.alerts?.find((x) => x.id === d.id);
        if (al) al.reviewed = 1;
        saveGuestStore();
      } else {
        try {
          await updateDoc(doc(db, 'children', cid, 'alerts', d.id), {
            reviewed: 1,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `children/${cid}/alerts/${d.id}`);
        }
      }
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'paircode') {
      if (!st.user) {
        $('#pc').textContent = 'Sign in with Google in the sidebar to generate a live pairing code.';
        return;
      }
      const c = st.child;
      const r = await api('/api/pair-code', {
        auth: true,
        body: {
          childId: c.id,
          name: c.name,
          age: c.age,
          os: c.os,
          whatsapp_limit: c.whatsapp_limit,
          social_limit: c.social_limit,
          quiet_start: c.quiet_start,
          quiet_end: c.quiet_end,
          school_start: c.school_start,
          school_end: c.school_end,
          night_alerts: c.night_alerts,
          school_alerts: c.school_alerts,
          unknown_alerts: c.unknown_alerts,
          limit_alerts: c.limit_alerts,
        },
      });
      $('#pc').textContent = `Code: ${r.code} (15 minutes)`;
      return;
    }
    if (d.act === 'unpair') {
      if (!st.user) return;
      await api('/api/unpair', { auth: true, body: { childId: st.child.id } });
      try {
        await updateDoc(doc(db, 'children', st.child.id), {
          devicesCount: 0,
          lastSeen: 0,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `children/${st.child.id}`);
      }
      await refreshChildren();
      renderApp();
      return;
    }
    if (d.act === 'addcontact') {
      const name = $('#cname').value.trim().slice(0, 60);
      const number = $('#cnum').value.trim().slice(0, 20);
      const kind = $('#ckind').value;
      if (!name) {
        st.err = 'Contact name is required.';
        renderApp();
        return;
      }
      const cid = st.child.id;
      const ctId = makeDocId('ct');
      if (!st.user) {
        const store = getGuestStore();
        const raw = store.byChild[cid] || (store.byChild[cid] = { usage: [], hourly: [], events: [], reports: [], alerts: [], contacts: [] });
        raw.contacts.push({ id: ctId, kind, name, number });
        saveGuestStore();
      } else {
        try {
          await setDoc(doc(db, 'children', cid, 'contacts', ctId), {
            parentId: st.user.uid,
            kind,
            name,
            number,
            createdAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `children/${cid}/contacts/${ctId}`);
        }
      }
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'delcontact') {
      const cid = st.child.id;
      if (!st.user) {
        const store = getGuestStore();
        const raw = store.byChild[cid];
        if (raw) raw.contacts = raw.contacts.filter((c) => c.id !== d.id);
        saveGuestStore();
      } else {
        try {
          await deleteDoc(doc(db, 'children', cid, 'contacts', d.id));
        } catch (err) {
          handleFirestoreError(err, OperationType.DELETE, `children/${cid}/contacts/${d.id}`);
        }
      }
      await loadDash();
      renderApp();
      return;
    }
    if (d.act === 'ageflag') {
      $('#flag').textContent = `Noted for this session. Also report it inside ${d.p} itself.`;
      return;
    }
    if (d.act === 'savesettings') {
      const qs = $('#qs').value;
      const qe = $('#qe').value;
      const wal = parseInt($('#limit').value, 10);
      const soc = parseInt($('#soclimit').value, 10);
      if (!/^\d{2}:\d{2}$/.test(qs) || !/^\d{2}:\d{2}$/.test(qe) || !Number.isInteger(wal) || wal < 10 || wal > 1440 || !Number.isInteger(soc) || soc < 10 || soc > 1440) {
        st.err = 'Provide valid HH:MM quiet hours and limits (10-1440 min).';
        renderApp();
        return;
      }
      if (!st.user) {
        const store = getGuestStore();
        const target = store.children.find((c) => c.id === st.child.id);
        if (target) {
          target.quiet_start = qs;
          target.quiet_end = qe;
          target.whatsapp_limit = wal;
          target.social_limit = soc;
          saveGuestStore();
        }
      } else {
        try {
          await updateDoc(doc(db, 'children', st.child.id), {
            quiet_start: qs,
            quiet_end: qe,
            whatsapp_limit: wal,
            social_limit: soc,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `children/${st.child.id}`);
        }
      }
      await refreshChildren();
      renderApp();
      return;
    }
    if (d.act === 'tog') {
      const key = d.k;
      const val = st.dash.child[key] ? 0 : 1;
      if (!st.user) {
        const store = getGuestStore();
        const target = store.children.find((c) => c.id === st.child.id);
        if (target) {
          target[key] = val;
          saveGuestStore();
        }
      } else {
        try {
          await updateDoc(doc(db, 'children', st.child.id), {
            [key]: val,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `children/${st.child.id}`);
        }
      }
      await refreshChildren();
      renderApp();
      return;
    }
    if (d.act === 'askdeletechild') {
      st.confirmDeleteChild = true;
      renderApp();
      return;
    }
    if (d.act === 'canceldeletechild') {
      st.confirmDeleteChild = false;
      renderApp();
      return;
    }
    if (d.act === 'confirmdeletechild') {
      if (!st.user) {
        const store = getGuestStore();
        store.children = store.children.filter((c) => c.id !== st.child.id);
        delete store.byChild[st.child.id];
        saveGuestStore();
      } else {
        await deleteChildAndSubcollections(st.child.id);
      }
      st.confirmDeleteChild = false;
      st.child = null;
      await refreshChildren();
      renderApp();
      return;
    }
    if (d.act === 'check') {
      const text = ($('#msg')?.value || '').trim();
      if (!text) {
        $('#res').textContent = 'Enter a message first to test the indicator rules.';
        return;
      }
      if (!st.user) {
        const r = localRuleCheck(text);
        const store = getGuestStore();
        const raw = store.byChild[st.child.id];
        if (raw) {
          const repId = makeDocId('rep');
          raw.reports.push({ id: repId, created: nowStr(), platform: d.app || 'SMS', kind: 'message', text: text.slice(0, 240), imageId: '' });
          raw.alerts.push({
            id: makeDocId('al'),
            created: 'just now',
            level: r.level,
            category: r.category,
            platform: d.app || 'SMS',
            title: `${r.category} (new report)`,
            why: r.why,
            source: 'child,ai',
            reportId: repId,
            reviewed: 0,
          });
          saveGuestStore();
          await loadDash();
          renderApp();
          const resEl = $('#res');
          if (resEl) resEl.innerHTML = `<span class="tag ${esc(r.level)}">${esc(r.level)}</span> ${esc(r.category)}. Added to AI Threat Detection.`;
        }
        return;
      }
      const r = await api('/api/analyze', { auth: true, body: { text } });
      $('#res').innerHTML = `<span class="tag ${esc(r.level)}">${esc(r.level)}</span> ${esc(r.category)}: ${esc(r.why)}`;
      return;
    }
  } catch (err) {
    st.err = err.message;
    renderApp();
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'limit') {
    const lv = $('#lv');
    if (lv) lv.textContent = hm(+e.target.value);
  }
});

document.addEventListener('change', async (e) => {
  const k = e.target.dataset?.set;
  if (!k || !st.child) return;
  if (k === 'whatsapp_limit' && st.view === 'whatsapp') {
    const val = parseInt(e.target.value, 10);
    if (!Number.isInteger(val) || val < 10 || val > 1440) return;
    if (!st.user) {
      const store = getGuestStore();
      const target = store.children.find((c) => c.id === st.child.id);
      if (target) {
        target.whatsapp_limit = val;
        saveGuestStore();
      }
      await refreshChildren();
      renderApp();
      return;
    }
    try {
      await updateDoc(doc(db, 'children', st.child.id), {
        whatsapp_limit: val,
        updatedAt: serverTimestamp(),
      });
      await refreshChildren();
      renderApp();
    } catch (err) {
      st.err = err.message;
      renderApp();
    }
  }
});

document.addEventListener('pointermove', (e) => {
  const tip = $('#tip');
  if (!tip) return;
  const hit = e.target.closest ? e.target.closest('[data-tip]') : null;
  const d = hit?.dataset?.tip;
  tip.hidden = !d;
  if (d) {
    tip.textContent = d;
    tip.style.left = Math.min(e.clientX + 12, window.innerWidth - tip.offsetWidth - 8) + 'px';
    tip.style.top = Math.max(8, e.clientY - 32) + 'px';
  }
});

window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (VIEWS[h]) {
    st.view = h;
    renderApp();
    window.scrollTo(0, 0);
  }
});

async function boot() {
  const h = location.hash.slice(1);
  if (VIEWS[h]) st.view = h;

  const [firebaseConfig, meta] = await Promise.all([
    fetch('/firebase-applet-config.json').then((r) => r.json()),
    api('/api/meta').catch(() => ({ platforms: {}, social: [], advice: {}, ai_enabled: false })),
  ]);
  metaCache = meta;

  // Render immediately in local mode so signing in is completely optional
  await refreshChildren();
  renderApp();

  try {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
    googleProvider = new GoogleAuthProvider();

    await testConnection();

    onAuthStateChanged(auth, async (user) => {
      const wasSignedIn = Boolean(st.user);
      st.authReady = true;
      st.err = '';
      if (!user) {
        st.user = null;
        if (wasSignedIn) {
          st.child = null;
          await refreshChildren();
          renderApp();
        }
        return;
      }
      if (!user.emailVerified) {
        st.user = null;
        st.err = 'Signed-in Google email is not verified; continuing in local preview mode.';
        if (wasSignedIn) st.child = null;
        await refreshChildren();
        renderApp();
        return;
      }
      if (st.user?.uid === user.uid) return;
      st.user = user;
      st.child = null;
      try {
        await ensureUserProfile(user);
        await refreshChildren();
        renderApp();
      } catch (err) {
        st.err = err.message;
        renderApp();
      }
    });
  } catch (err) {
    console.warn('Cloud sync unavailable; running in local preview mode:', err);
  }
}

boot().catch((err) => {
  document.body.innerHTML = `<p style="color:#ff7a70;padding:20px">${esc(err.message)}</p>`;
});
