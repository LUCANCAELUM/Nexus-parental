import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import * as analysis from './src/analysis.js';
import * as platforms from './src/platforms.js';
import {
  BadError,
  SOCIAL,
  dayField,
  intField,
  nowStr,
  textField,
  todayISO,
  wholeHourInside,
} from './src/service.js';
import { tokenHash } from './src/store.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const STATIC_DIR = path.resolve(process.cwd(), 'static');
const FIREBASE_CONFIG_PATH = path.resolve(process.cwd(), 'firebase-applet-config.json');

interface FirebaseConfig {
  projectId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
}

const firebaseConfig: FirebaseConfig = JSON.parse(fs.readFileSync(FIREBASE_CONFIG_PATH, 'utf8'));

interface PairedChildSnapshot {
  parentUid: string;
  childId: string;
  name: string;
  age: number;
  os: 'android' | 'ios';
  whatsapp_limit: number;
  social_limit: number;
  quiet_start: string;
  quiet_end: string;
  school_start: string;
  school_end: string;
  night_alerts: number;
  school_alerts: number;
  unknown_alerts: number;
  limit_alerts: number;
}

interface PairCodeEntry {
  code: string;
  expires: number;
  snapshot: PairedChildSnapshot;
}

interface DeviceEntry {
  tokenHash: string;
  created: number;
  lastSeen: number;
  snapshot: PairedChildSnapshot;
}

interface PendingSyncItem {
  syncId: string;
  childId: string;
  type: 'report' | 'usage' | 'events';
  payload: Record<string, unknown>;
}

const pairCodes = new Map<string, PairCodeEntry>();
const devices = new Map<string, DeviceEntry>();
const pendingByParent = new Map<string, PendingSyncItem[]>();
const uploads = new Map<string, { data: Buffer; contentType: string; parentUid: string }>();
const dailyReportCounts = new Map<string, number>();
const FAILS = new Map<string, number[]>();

const MAGIC: Record<string, { sig: Buffer; ext: string }> = {
  'image/png': { sig: Buffer.from([0x89, 0x50, 0x4e, 0x47]), ext: 'png' },
  'image/jpeg': { sig: Buffer.from([0xff, 0xd8, 0xff]), ext: 'jpg' },
};

function nowSec(): number {
  return Date.now() / 1000;
}

function throttle(key: string, limit = 8, windowSec = 600): void {
  const cutoff = nowSec() - windowSec;
  const hits = (FAILS.get(key) || []).filter((t) => t > cutoff);
  FAILS.set(key, hits);
  if (hits.length >= limit) {
    throw new BadError('Too many attempts. Wait ten minutes.', 429);
  }
}

function recordFail(key: string): void {
  const hits = FAILS.get(key) || [];
  hits.push(nowSec());
  FAILS.set(key, hits);
}

async function verifyFirebaseUser(req: Request): Promise<{ uid: string; email: string }> {
  const auth = req.headers.authorization || '';
  const idToken = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!idToken) {
    throw new BadError('Please sign in with Google', 401);
  }
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
    firebaseConfig.apiKey
  )}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idToken }),
  });
  if (!res.ok) {
    throw new BadError('Invalid or expired authentication session', 401);
  }
  const data = (await res.json()) as {
    users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
  };
  const user = data.users?.[0];
  if (!user || !user.localId) {
    throw new BadError('Invalid or expired authentication session', 401);
  }
  if (!user.emailVerified) {
    throw new BadError('Please verify your Google email address first', 403);
  }
  return { uid: user.localId, email: user.email || '' };
}

function requireDeviceEntry(req: Request): DeviceEntry {
  const auth = req.headers.authorization || '';
  const key = auth.startsWith('Bearer ') ? tokenHash(auth.slice(7).trim()) : '';
  if (!key) throw new BadError('This device is not paired', 401);
  const dev = devices.get(key);
  if (!dev) throw new BadError('This device is not paired', 401);
  dev.lastSeen = nowSec();
  return dev;
}

function requireJsonObject(req: Request): Record<string, unknown> {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadError('expected a JSON object');
  }
  return body as Record<string, unknown>;
}

function enqueueSync(parentUid: string, item: PendingSyncItem): void {
  const list = pendingByParent.get(parentUid) || [];
  list.push(item);
  pendingByParent.set(parentUid, list);
}

const STATIC_FILES: Record<string, { file: string; ctype: string }> = {
  '/': { file: 'index.html', ctype: 'text/html; charset=utf-8' },
  '/child': { file: 'child.html', ctype: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', ctype: 'text/javascript; charset=utf-8' },
  '/child.js': { file: 'child.js', ctype: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', ctype: 'text/css; charset=utf-8' },
};

const app = express();
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://www.gstatic.com https://apis.google.com; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.gstatic.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:;"
  );
  next();
});

app.use(express.json({ limit: '5mb' }));

app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: 'request too large' });
    return;
  }
  if (err instanceof SyntaxError) {
    res.status(400).json({ error: 'invalid JSON' });
    return;
  }
  next(err);
});

for (const [route, meta] of Object.entries(STATIC_FILES)) {
  app.get(route, (_req, res) => {
    const filePath = path.join(STATIC_DIR, meta.file);
    res.setHeader('Content-Type', meta.ctype);
    res.send(fs.readFileSync(filePath));
  });
}

app.get('/firebase-applet-config.json', (_req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(fs.readFileSync(FIREBASE_CONFIG_PATH));
});

app.get('/api/meta', (_req, res) => {
  res.json({
    platforms: platforms.PLATFORMS,
    social: SOCIAL,
    advice: analysis.ADVICE,
    ai_enabled: analysis.aiEnabled(),
  });
});

app.get('/api/device/me', (req, res) => {
  const dev = requireDeviceEntry(req);
  const c = dev.snapshot;
  res.json({
    name: c.name,
    age: c.age,
    os: c.os,
    whatsapp_limit: c.whatsapp_limit,
    social_limit: c.social_limit,
    quiet_start: c.quiet_start,
    quiet_end: c.quiet_end,
    ai_enabled: analysis.aiEnabled(),
  });
});

app.get('/api/sync/pending', async (req, res, next) => {
  try {
    const user = await verifyFirebaseUser(req);
    const items = pendingByParent.get(user.uid) || [];
    const deviceSummary: Record<string, { devices: number; lastSeen: number | null }> = {};
    for (const dev of devices.values()) {
      if (dev.snapshot.parentUid === user.uid) {
        const cid = dev.snapshot.childId;
        const prev = deviceSummary[cid] || { devices: 0, lastSeen: null };
        prev.devices += 1;
        if (prev.lastSeen === null || dev.lastSeen > prev.lastSeen) {
          prev.lastSeen = dev.lastSeen;
        }
        deviceSummary[cid] = prev;
      }
    }
    res.json({ items, devices: deviceSummary });
  } catch (err) {
    next(err);
  }
});

app.get('/api/screenshot', async (req, res, next) => {
  try {
    const user = await verifyFirebaseUser(req);
    const id = typeof req.query.id === 'string' ? req.query.id : '';
    const upload = uploads.get(id);
    if (!upload || upload.parentUid !== user.uid) {
      throw new BadError('Not found', 404);
    }
    res.setHeader('Content-Type', upload.contentType);
    res.send(upload.data);
  } catch (err) {
    next(err);
  }
});

// Require X-Nexus header on all POST API calls
app.use('/api', (req, _res, next) => {
  if (req.method === 'POST' && req.headers['x-nexus'] !== '1') {
    next(new BadError('missing X-Nexus header', 403));
    return;
  }
  next();
});

app.post('/api/sync/ack', async (req, res, next) => {
  try {
    const user = await verifyFirebaseUser(req);
    const data = requireJsonObject(req);
    const ids = Array.isArray(data.syncIds) ? new Set(data.syncIds.map(String)) : new Set<string>();
    const current = pendingByParent.get(user.uid) || [];
    pendingByParent.set(
      user.uid,
      current.filter((item) => !ids.has(item.syncId))
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post('/api/analyze', async (req, res, next) => {
  try {
    await verifyFirebaseUser(req);
    const data = requireJsonObject(req);
    const text = textField(data, 'text', 5000, false);
    if (!text) throw new BadError('Enter message text to check');
    const [level, category, why] = analysis.ruleCheck(text);
    res.json({ level, category, why });
  } catch (err) {
    next(err);
  }
});

app.post('/api/pair-code', async (req, res, next) => {
  try {
    const user = await verifyFirebaseUser(req);
    const data = requireJsonObject(req);
    const childId = textField(data, 'childId', 128);
    const name = textField(data, 'name', 60);
    const age = intField(data.age, 'age', 3, 17);
    const os = data.os === 'ios' ? 'ios' : data.os === 'android' ? 'android' : null;
    if (!os) throw new BadError('os must be android or ios');

    const snapshot: PairedChildSnapshot = {
      parentUid: user.uid,
      childId,
      name,
      age,
      os,
      whatsapp_limit: intField(data.whatsapp_limit ?? 90, 'whatsapp_limit', 10, 1440),
      social_limit: intField(data.social_limit ?? 180, 'social_limit', 10, 1440),
      quiet_start: typeof data.quiet_start === 'string' ? data.quiet_start : '21:30',
      quiet_end: typeof data.quiet_end === 'string' ? data.quiet_end : '06:00',
      school_start: typeof data.school_start === 'string' ? data.school_start : '17:00',
      school_end: typeof data.school_end === 'string' ? data.school_end : '19:00',
      night_alerts: data.night_alerts ? 1 : 0,
      school_alerts: data.school_alerts ? 1 : 0,
      unknown_alerts: data.unknown_alerts ? 1 : 0,
      limit_alerts: data.limit_alerts ? 1 : 0,
    };

    const now = nowSec();
    for (const [k, v] of pairCodes) {
      if (v.snapshot.childId === childId || v.expires < now) {
        pairCodes.delete(k);
      }
    }
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 8; i++) {
      code += alphabet[crypto.randomInt(alphabet.length)];
    }
    pairCodes.set(code, { code, expires: now + 900, snapshot });
    res.json({ code });
  } catch (err) {
    next(err);
  }
});

app.post('/api/unpair', async (req, res, next) => {
  try {
    const user = await verifyFirebaseUser(req);
    const data = requireJsonObject(req);
    const childId = textField(data, 'childId', 128);
    for (const [k, v] of devices) {
      if (v.snapshot.parentUid === user.uid && v.snapshot.childId === childId) {
        devices.delete(k);
      }
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

app.post('/api/pair', (req, res) => {
  const data = requireJsonObject(req);
  const ip = req.ip || 'unknown';
  throttle(`pair-${ip}`);
  const code = textField(data, 'code', 12).toUpperCase().replace(/-/g, '');
  const entry = pairCodes.get(code);
  if (!entry || entry.expires <= nowSec()) {
    recordFail(`pair-${ip}`);
    throw new BadError('That code is wrong or has expired', 401);
  }
  pairCodes.delete(code);
  const token = crypto.randomBytes(32).toString('base64url');
  const tHash = tokenHash(token);
  const now = nowSec();
  devices.set(tHash, {
    tokenHash: tHash,
    created: now,
    lastSeen: now,
    snapshot: entry.snapshot,
  });
  res.json({ token });
});

app.post('/api/device/report', async (req, res, next) => {
  try {
    const dev = requireDeviceEntry(req);
    const c = dev.snapshot;
    const data = requireJsonObject(req);
    const platform = data.platform;
    if (typeof platform !== 'string' || !(platform in platforms.PLATFORMS)) {
      throw new BadError('unknown platform');
    }
    const kind = data.kind === undefined ? 'message' : data.kind;
    if (kind !== 'message' && kind !== 'age-inappropriate') {
      throw new BadError('unknown report type');
    }
    const body = textField(data, 'text', 5000, false);

    const imageB64 = data.image;
    const imageType = data.image_type;
    let raw: Buffer | null = null;
    if (imageB64) {
      if (typeof imageType !== 'string' || !(imageType in MAGIC) || typeof imageB64 !== 'string') {
        throw new BadError('screenshot must be PNG or JPEG');
      }
      const cleaned = imageB64.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
        throw new BadError('screenshot is damaged');
      }
      raw = Buffer.from(cleaned, 'base64');
      const magic = MAGIC[imageType];
      if (raw.length > 3_000_000 || !raw.subarray(0, magic.sig.length).equals(magic.sig)) {
        throw new BadError('screenshot must be a PNG or JPEG under 3 MB');
      }
    }
    if (!body && !raw) {
      throw new BadError('Add some text or a screenshot');
    }

    const dayKey = `${c.childId}:${todayISO()}`;
    const count = dailyReportCounts.get(dayKey) || 0;
    if (count >= 30) {
      throw new BadError('Daily report limit reached. Talk to a parent directly.', 429);
    }
    dailyReportCounts.set(dayKey, count + 1);

    let imageId = '';
    if (raw && typeof imageType === 'string') {
      imageId = `${crypto.randomBytes(16).toString('hex')}.${MAGIC[imageType].ext}`;
      uploads.set(imageId, { data: raw, contentType: imageType, parentUid: c.parentUid });
    }

    const created = nowStr();
    const reportId = `rep-${crypto.randomBytes(8).toString('hex')}`;
    let [level, category, why] = analysis.ruleCheck(body);
    if (kind === 'age-inappropriate' && level === 'LOW') {
      level = 'MEDIUM';
      category = 'Age-inappropriate content';
    }
    if (raw && !body) {
      why = 'Screenshot shared. The rules cannot read images, so open it and judge for yourself.';
      level = 'MEDIUM';
    }

    const alertsToQueue: Array<Record<string, unknown>> = [
      {
        alertId: `alert-${crypto.randomBytes(8).toString('hex')}`,
        created,
        level,
        category,
        platform,
        title: `${c.name} shared something from ${platform}`,
        why,
        source: 'child,rules',
        reportId,
        dedupe: `report-${reportId}`,
      },
    ];

    let ai = 'not requested';
    if (data.use_ai === true) {
      ai = 'unavailable';
      if (analysis.aiEnabled()) {
        try {
          const [alevel, acat, awhy] = await analysis.aiCheck(
            body,
            raw && typeof imageB64 === 'string' ? imageB64 : null,
            typeof imageType === 'string' ? imageType : null
          );
          alertsToQueue.push({
            alertId: `alert-${crypto.randomBytes(8).toString('hex')}`,
            created,
            level: alevel,
            category: acat,
            platform,
            title: `AI assessment of the shared ${platform} item`,
            why: awhy,
            source: 'child,ai',
            reportId,
            dedupe: `ai-${reportId}`,
          });
          ai = 'done';
        } catch (err) {
          console.warn('AI check failed:', err instanceof Error ? err.name : String(err));
          ai = 'failed';
        }
      }
    }

    enqueueSync(c.parentUid, {
      syncId: crypto.randomBytes(8).toString('hex'),
      childId: c.childId,
      type: 'report',
      payload: {
        report: {
          reportId,
          created,
          platform,
          kind,
          text: body,
          imageId,
        },
        alerts: alertsToQueue,
      },
    });

    res.json({ ok: true, ai });
  } catch (err) {
    next(err);
  }
});

app.post('/api/device/usage', (req, res) => {
  const dev = requireDeviceEntry(req);
  const c = dev.snapshot;
  const data = requireJsonObject(req);
  const rows = data.days === undefined ? [] : data.days;
  const hours = data.hours === undefined ? [] : data.hours;
  if (!Array.isArray(rows) || !Array.isArray(hours) || rows.length > 800 || hours.length > 1500) {
    throw new BadError('days and hours must be lists of a reasonable size');
  }

  const totals = new Map<string, { day: string; app: string; minutes: number; opens: number }>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BadError('invalid usage row');
    }
    const r = row as Record<string, unknown>;
    const appName = typeof r.app === 'string' && r.app in platforms.PLATFORMS ? r.app : 'Other apps';
    const day = dayField(r.date);
    const key = `${day}|${appName}`;
    const prev = totals.get(key) || { day, app: appName, minutes: 0, opens: 0 };
    const mins = intField(r.minutes, 'minutes', 0, 1440);
    const opens = intField(r.opens === undefined ? 0 : r.opens, 'opens', 0, 100_000);
    totals.set(key, {
      day,
      app: appName,
      minutes: Math.min(1440, prev.minutes + mins),
      opens: prev.opens + opens,
    });
  }

  const cleanHours: Array<{ day: string; hour: number; minutes: number }> = [];
  for (const row of hours) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BadError('invalid hour row');
    }
    const r = row as Record<string, unknown>;
    cleanHours.push({
      day: dayField(r.date),
      hour: intField(r.hour, 'hour', 0, 23),
      minutes: intField(r.minutes, 'minutes', 0, 60),
    });
  }

  const created = nowStr();
  const alertsToQueue: Array<Record<string, unknown>> = [];
  if (c.limit_alerts) {
    const byDay = new Map<string, Record<string, number>>();
    for (const entry of totals.values()) {
      const m = byDay.get(entry.day) || {};
      m[entry.app] = entry.minutes;
      byDay.set(entry.day, m);
    }
    for (const [day, used] of byDay) {
      if ((used.WhatsApp || 0) > c.whatsapp_limit) {
        alertsToQueue.push({
          alertId: `wa-limit-${day}`,
          created,
          level: 'MEDIUM',
          category: 'Excessive usage',
          platform: 'WhatsApp',
          title: `WhatsApp limit exceeded on ${day}`,
          why: `More than the ${c.whatsapp_limit} minute limit. Screen time says nothing about content.`,
          source: 'device',
          reportId: '',
          dedupe: `wa-limit-${day}`,
        });
      }
      const socialSum = SOCIAL.reduce((acc, a) => acc + (used[a] || 0), 0);
      if (socialSum > c.social_limit) {
        alertsToQueue.push({
          alertId: `social-limit-${day}`,
          created,
          level: 'LOW',
          category: 'Excessive usage',
          platform: 'Social media',
          title: `Social media limit exceeded on ${day}`,
          why: `More than the ${c.social_limit} minute combined limit.`,
          source: 'device',
          reportId: '',
          dedupe: `social-limit-${day}`,
        });
      }
    }
  }

  for (const h of cleanHours) {
    if (h.minutes < 5) continue;
    const hh = String(h.hour).padStart(2, '0');
    if (c.night_alerts && wholeHourInside(h.hour, c.quiet_start, c.quiet_end)) {
      alertsToQueue.push({
        alertId: `night-${h.day}`,
        created,
        level: 'MEDIUM',
        category: 'Late-night use',
        platform: 'Device',
        title: `Phone in use during quiet hours, ${h.day}`,
        why: `Communication apps were open around ${hh}:00.`,
        source: 'device',
        reportId: '',
        dedupe: `night-${h.day}`,
      });
    }
    const jsDay = new Date(`${h.day}T00:00:00Z`).getUTCDay();
    const schoolDay = [0, 1, 2, 3, 4].includes(jsDay);
    if (c.school_alerts && schoolDay && wholeHourInside(h.hour, c.school_start, c.school_end)) {
      alertsToQueue.push({
        alertId: `school-${h.day}`,
        created,
        level: 'LOW',
        category: 'Schedule',
        platform: 'Device',
        title: `Apps used during homework time, ${h.day}`,
        why: `Communication apps were open around ${hh}:00.`,
        source: 'device',
        reportId: '',
        dedupe: `school-${h.day}`,
      });
    }
  }

  enqueueSync(c.parentUid, {
    syncId: crypto.randomBytes(8).toString('hex'),
    childId: c.childId,
    type: 'usage',
    payload: {
      usage: Array.from(totals.values()),
      hours: cleanHours,
      alerts: alertsToQueue,
    },
  });

  res.json({ saved: totals.size });
});

app.post('/api/device/events', (req, res) => {
  const dev = requireDeviceEntry(req);
  const c = dev.snapshot;
  if (c.os !== 'android') {
    throw new BadError('Call and SMS metadata is not supported for iPhone', 409);
  }
  const data = requireJsonObject(req);
  const events = data.events;
  if (!Array.isArray(events) || events.length > 2000) {
    throw new BadError('events must be a list');
  }
  const allowed = new Set(['kind', 'direction', 'number', 'at', 'duration']);
  const clean: Array<Record<string, unknown>> = [];
  for (const e of events) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      throw new BadError('Only metadata is accepted: kind, direction, number, at, duration');
    }
    const ev = e as Record<string, unknown>;
    for (const k of Object.keys(ev)) {
      if (!allowed.has(k)) {
        throw new BadError('Only metadata is accepted: kind, direction, number, at, duration');
      }
    }
    if ((ev.kind !== 'sms' && ev.kind !== 'call') || (ev.direction !== 'in' && ev.direction !== 'out' && ev.direction !== 'missed')) {
      throw new BadError('invalid kind or direction');
    }
    const number = textField(ev, 'number', 20);
    if (!/^(\+?[0-9 ]{3,20}|[A-Za-z0-9-]{2,11})$/.test(number)) {
      throw new BadError('invalid number');
    }
    if (typeof ev.at !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(ev.at)) {
      throw new BadError('at must be an ISO date and time');
    }
    const isoNoTz = ev.at.replace(' ', 'T').slice(0, 16);
    dayField(isoNoTz.slice(0, 10));
    const atFormatted = `${isoNoTz.slice(0, 10)} ${isoNoTz.slice(11, 16)}`;
    const duration = intField(ev.duration === undefined ? 0 : ev.duration, 'duration', 0, 86400);
    clean.push({ kind: ev.kind, direction: ev.direction, number, at: atFormatted, duration });
  }

  enqueueSync(c.parentUid, {
    syncId: crypto.randomBytes(8).toString('hex'),
    childId: c.childId,
    type: 'events',
    payload: { events: clean },
  });

  res.json({ saved: clean.length });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof BadError) {
    res.status(err.code).json({ error: err.message });
    return;
  }
  console.error('Server error:', err);
  res.status(500).json({ error: 'Something went wrong on the server' });
});

app.listen(PORT, HOST, () => {
  console.log(`Nexus Communication Intelligence listening on http://${HOST}:${PORT}`);
});
