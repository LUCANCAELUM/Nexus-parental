import crypto from 'node:crypto';
import * as analysis from './analysis.js';
import * as platforms from './platforms.js';
import type { AlertLevel } from './analysis.js';
import type { ChildRecord, Store } from './store.js';

export class BadError extends Error {
  code: number;
  constructor(message: string, code = 400) {
    super(message);
    this.code = code;
  }
}

export const SOCIAL = Object.keys(platforms.PLATFORMS).filter(
  (p) => p !== 'SMS' && p !== 'Calls' && p !== 'WhatsApp' && p !== 'Other apps'
);

const MAGIC: Record<string, { sig: Buffer; ext: string }> = {
  'image/png': { sig: Buffer.from([0x89, 0x50, 0x4e, 0x47]), ext: 'png' },
  'image/jpeg': { sig: Buffer.from([0xff, 0xd8, 0xff]), ext: 'jpg' },
};

function formatDateISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayISO(): string {
  return formatDateISO(new Date());
}

export function nowStr(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatDateISO(d)} ${hh}:${mm}`;
}

function addDaysISO(baseIso: string, deltaDays: number): string {
  const [y, m, d] = baseIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function textField(
  data: Record<string, unknown>,
  key: string,
  limit: number,
  required = true
): string {
  const raw = data[key] === undefined ? '' : data[key];
  if (typeof raw !== 'string') {
    throw new BadError(`${key} must be text`);
  }
  const value = raw.trim();
  if (required && !value) {
    throw new BadError(`${key} is required`);
  }
  if (value.length > limit) {
    throw new BadError(`${key} is too long (max ${limit})`);
  }
  return value;
}

export function intField(value: unknown, key: string, low: number, high: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) {
    throw new BadError(`${key} must be a whole number from ${low} to ${high}`);
  }
  return value;
}

export function dayField(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new BadError('date must be YYYY-MM-DD');
  }
  const [y, m, d] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getUTCFullYear() !== y ||
    parsed.getUTCMonth() !== m - 1 ||
    parsed.getUTCDate() !== d
  ) {
    throw new BadError('date must be YYYY-MM-DD');
  }
  const minDay = addDaysISO(todayISO(), -60);
  const maxDay = addDaysISO(todayISO(), 1);
  if (value < minDay || value > maxDay) {
    throw new BadError('date is out of range');
  }
  return value;
}

export function digits(numberStr: string | null | undefined): string {
  return (numberStr || '').replace(/\D/g, '').slice(-9);
}

export function addAlert(
  store: Store,
  childId: number,
  level: AlertLevel,
  category: string,
  platform: string,
  title: string,
  why: string,
  source: string,
  dedupe: string,
  reportId: number | null = null
): void {
  store.insertAlertIgnore(childId, nowStr(), level, category, platform, title, why, source, reportId, dedupe);
}

export function wholeHourInside(hour: number, start: string, end: string): boolean {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const a = toMin(start);
  const b = toMin(end);
  const lo = hour * 60;
  const hi = hour * 60 + 60;
  const spans: Array<[number, number]> = a <= b ? [[a, b]] : [[a, 1440], [0, b]];
  return spans.some(([s, e]) => lo >= s && hi <= e);
}

export function ingestUsage(store: Store, child: ChildRecord, data: Record<string, unknown>): number {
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

  const cleanHours: Array<[string, number, number]> = [];
  for (const row of hours) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BadError('invalid hour row');
    }
    const r = row as Record<string, unknown>;
    cleanHours.push([
      dayField(r.date),
      intField(r.hour, 'hour', 0, 23),
      intField(r.minutes, 'minutes', 0, 60),
    ]);
  }

  const cid = child.id;
  for (const entry of totals.values()) {
    store.upsertUsage(cid, entry.day, entry.app, entry.minutes, entry.opens);
  }
  for (const [day, hour, minutes] of cleanHours) {
    store.upsertHourly(cid, day, hour, minutes);
  }

  if (child.limit_alerts) {
    const distinctDays = new Set(Array.from(totals.values()).map((t) => t.day));
    for (const day of distinctDays) {
      const used: Record<string, number> = {};
      for (const u of store.usage.values()) {
        if (u.child_id === cid && u.day === day) {
          used[u.app] = u.minutes;
        }
      }
      if ((used.WhatsApp || 0) > child.whatsapp_limit) {
        addAlert(
          store,
          cid,
          'MEDIUM',
          'Excessive usage',
          'WhatsApp',
          `WhatsApp limit exceeded on ${day}`,
          `More than the ${child.whatsapp_limit} minute limit. Screen time says nothing about content.`,
          'device',
          `wa-limit-${day}`
        );
      }
      const socialSum = SOCIAL.reduce((acc, a) => acc + (used[a] || 0), 0);
      if (socialSum > child.social_limit) {
        addAlert(
          store,
          cid,
          'LOW',
          'Excessive usage',
          'Social media',
          `Social media limit exceeded on ${day}`,
          `More than the ${child.social_limit} minute combined limit.`,
          'device',
          `social-limit-${day}`
        );
      }
    }
  }

  for (const [day, hour, minutes] of cleanHours) {
    if (minutes < 5) continue;
    const hh = String(hour).padStart(2, '0');
    if (child.night_alerts && wholeHourInside(hour, child.quiet_start, child.quiet_end)) {
      addAlert(
        store,
        cid,
        'MEDIUM',
        'Late-night use',
        'Device',
        `Phone in use during quiet hours, ${day}`,
        `Communication apps were open around ${hh}:00.`,
        'device',
        `night-${day}`
      );
    }
    const jsDay = new Date(`${day}T00:00:00Z`).getUTCDay();
    const schoolDay = [0, 1, 2, 3, 4].includes(jsDay);
    if (child.school_alerts && schoolDay && wholeHourInside(hour, child.school_start, child.school_end)) {
      addAlert(
        store,
        cid,
        'LOW',
        'Schedule',
        'Device',
        `Apps used during homework time, ${day}`,
        `Communication apps were open around ${hh}:00.`,
        'device',
        `school-${day}`
      );
    }
  }

  return totals.size;
}

const ALLOWED_EVENT_KEYS = new Set(['kind', 'direction', 'number', 'at', 'duration']);

export function ingestEvents(store: Store, child: ChildRecord, data: Record<string, unknown>): number {
  const events = data.events;
  if (child.os !== 'android') {
    throw new BadError('Call and SMS metadata is not supported for iPhone', 409);
  }
  if (!Array.isArray(events) || events.length > 2000) {
    throw new BadError('events must be a list');
  }

  const clean: Array<['sms' | 'call', 'in' | 'out' | 'missed', string, string, number]> = [];
  for (const e of events) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) {
      throw new BadError('Only metadata is accepted: kind, direction, number, at, duration');
    }
    const ev = e as Record<string, unknown>;
    for (const k of Object.keys(ev)) {
      if (!ALLOWED_EVENT_KEYS.has(k)) {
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
    const parsedAt = new Date(ev.at);
    if (Number.isNaN(parsedAt.getTime())) {
      throw new BadError('at must be an ISO date and time');
    }
    const isoNoTz = ev.at.replace(' ', 'T').slice(0, 16);
    dayField(isoNoTz.slice(0, 10));
    const atFormatted = `${isoNoTz.slice(0, 10)} ${isoNoTz.slice(11, 16)}`;
    const duration = intField(ev.duration === undefined ? 0 : ev.duration, 'duration', 0, 86400);
    clean.push([ev.kind, ev.direction, number, atFormatted, duration]);
  }

  for (const [kind, direction, number, at, duration] of clean) {
    store.insertEventIgnore(child.id, kind, direction, number, at, duration);
  }
  scanNumbers(store, child);
  return clean.length;
}

export function scanNumbers(store: Store, child: ChildRecord): void {
  const cid = child.id;
  const contacts = store.contacts.filter((c) => c.child_id === cid);
  const known = new Set(
    contacts
      .filter((c) => (c.kind === 'trusted' || c.kind === 'emergency') && digits(c.number))
      .map((c) => digits(c.number))
  );
  const blocked = new Set(
    contacts.filter((c) => c.kind === 'blocked' && digits(c.number)).map((c) => digits(c.number))
  );

  const incoming = new Map<string, Array<{ number: string; at: string }>>();
  const childEvents = Array.from(store.events.values())
    .filter((e) => e.child_id === cid && e.direction !== 'out')
    .sort((a, b) => a.at.localeCompare(b.at));

  for (const e of childEvents) {
    const n = digits(e.number);
    if (blocked.has(n)) {
      addAlert(
        store,
        cid,
        'MEDIUM',
        'Unwanted contact',
        e.kind === 'call' ? 'Calls' : 'SMS',
        `Blocked number made contact: ${e.number}`,
        'A number on your blocked list reached the phone.',
        'metadata',
        `blocked-${n}-${e.at.slice(0, 10)}`
      );
    } else if (e.kind === 'call' && !known.has(n)) {
      const list = incoming.get(n) || [];
      list.push({ number: e.number, at: e.at });
      incoming.set(n, list);
    }
  }

  if (!child.unknown_alerts) return;

  for (const [n, calls] of incoming) {
    const times = calls.map((c) => new Date(c.at.replace(' ', 'T') + ':00Z').getTime());
    for (let i = 0; i <= times.length - 3; i++) {
      if (times[i + 2] - times[i] <= 3600_000) {
        addAlert(
          store,
          cid,
          'LOW',
          'Unwanted contact',
          'Calls',
          `Unknown number called repeatedly: ${calls[i].number}`,
          'Three or more calls within an hour. It may be harmless, such as a delivery rider.',
          'metadata',
          `repeat-${n}-${calls[i].at.slice(0, 10)}`
        );
      }
    }
  }
}

export async function submitReport(
  store: Store,
  child: ChildRecord,
  data: Record<string, unknown>
): Promise<{ ok: true; ai: string }> {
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
    // Validate strict base64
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

  const cid = child.id;
  const today = todayISO();
  const recentCount = store.reports.filter((r) => r.child_id === cid && r.created >= today).length;
  if (recentCount >= 30) {
    throw new BadError('Daily report limit reached. Talk to a parent directly.', 429);
  }

  let imageName: string | null = null;
  if (raw && typeof imageType === 'string') {
    imageName = `${crypto.randomBytes(16).toString('hex')}.${MAGIC[imageType].ext}`;
    store.uploads.set(imageName, { data: raw, contentType: imageType });
  }

  const rid = store.createReport(cid, nowStr(), platform, kind, body, imageName);
  let [level, category, why] = analysis.ruleCheck(body);
  if (kind === 'age-inappropriate' && level === 'LOW') {
    level = 'MEDIUM';
    category = 'Age-inappropriate content';
  }
  if (raw && !body) {
    why = 'Screenshot shared. The rules cannot read images, so open it and judge for yourself.';
    level = 'MEDIUM';
  }

  addAlert(
    store,
    cid,
    level,
    category,
    platform,
    `${child.name} shared something from ${platform}`,
    why,
    'child,rules',
    `report-${rid}`,
    rid
  );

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
        addAlert(
          store,
          cid,
          alevel,
          acat,
          platform,
          `AI assessment of the shared ${platform} item`,
          awhy,
          'child,ai',
          `ai-${rid}`,
          rid
        );
        ai = 'done';
      } catch (err) {
        console.warn('AI check failed:', err instanceof Error ? err.name : String(err));
        ai = 'failed';
      }
    }
  }

  return { ok: true, ai };
}

export function dashboard(store: Store, child: ChildRecord) {
  const cid = child.id;
  const today = todayISO();
  const since = addDaysISO(today, -27);
  const week = addDaysISO(today, -6);

  const usage = Array.from(store.usage.values())
    .filter((u) => u.child_id === cid && u.day >= since)
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(({ day, app, minutes, opens }) => ({ day, app, minutes, opens }));

  const contacts = store.contacts.filter((c) => c.child_id === cid);
  const names = new Map<string, string>();
  for (const c of contacts) {
    const d = digits(c.number);
    if (d) names.set(d, c.name);
  }

  const events = Array.from(store.events.values())
    .filter((e) => e.child_id === cid && e.at >= since)
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ kind, direction, number, at, duration }) => ({
      kind,
      direction,
      number,
      at,
      duration,
      name: names.get(digits(number)) || null,
    }));

  const hours = Array<number>(24).fill(0);
  for (const h of store.hourly.values()) {
    if (h.child_id === cid && h.day >= week) {
      hours[h.hour] += h.minutes;
    }
  }

  const reportById = new Map(store.reports.map((r) => [r.id, r]));
  const rankMap: Record<AlertLevel, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  const alerts = store.alerts
    .filter((a) => a.child_id === cid)
    .sort((a, b) => {
      const rDiff = rankMap[a.level] - rankMap[b.level];
      if (rDiff !== 0) return rDiff;
      return b.created.localeCompare(a.created);
    })
    .map((a) => {
      const rep = a.report_id ? reportById.get(a.report_id) : undefined;
      const [actions, say] = analysis.ADVICE[a.level];
      return {
        ...a,
        evidence: rep ? rep.text : null,
        image: rep ? rep.image : null,
        actions,
        say,
      };
    });

  const have = new Set<string>(usage.map((u) => u.app));
  for (const e of events) {
    have.add(e.kind === 'sms' ? 'SMS' : 'Calls');
  }

  const matrix = Object.entries(platforms.PLATFORMS).map(([name, info]) => ({
    ...info,
    name,
    status: platforms.platformStatus(name, child.os, have.has(name)),
  }));

  const devStats = store.getDeviceStatsForChild(cid);

  return {
    child,
    today,
    usage,
    events,
    hours,
    alerts,
    platforms: matrix,
    social: SOCIAL,
    ai_enabled: analysis.aiEnabled(),
    devices: devStats.count,
    last_seen: devStats.lastSeen,
    contacts: contacts.map(({ id, kind, name, number }) => ({ id, kind, name, number })),
  };
}

export function reportText(store: Store, child: ChildRecord, period: 'weekly' | 'monthly'): string {
  const days = period === 'monthly' ? 28 : 7;
  const today = todayISO();
  const start = addDaysISO(today, -(days - 1));
  const prior = addDaysISO(today, -(2 * days - 1));
  const cid = child.id;

  const appTotals = new Map<string, number>();
  let before = 0;
  let hasBefore = false;
  for (const u of store.usage.values()) {
    if (u.child_id !== cid) continue;
    if (u.day >= start) {
      appTotals.set(u.app, (appTotals.get(u.app) || 0) + u.minutes);
    } else if (u.day >= prior && u.day < start) {
      before += u.minutes;
      hasBefore = true;
    }
  }
  const usage = Array.from(appTotals.entries())
    .map(([app, m]) => ({ app, m }))
    .sort((a, b) => b.m - a.m);

  const eventGroups = new Map<string, { kind: string; direction: string; n: number; d: number }>();
  for (const e of store.events.values()) {
    if (e.child_id === cid && e.at >= start) {
      const k = `${e.kind}|${e.direction}`;
      const prev = eventGroups.get(k) || { kind: e.kind, direction: e.direction, n: 0, d: 0 };
      prev.n += 1;
      prev.d += e.duration;
      eventGroups.set(k, prev);
    }
  }
  const events = Array.from(eventGroups.values());

  const alerts = store.alerts
    .filter((a) => a.child_id === cid && a.created >= start)
    .sort((a, b) => a.created.localeCompare(b.created));
  const reports = store.reports.filter((r) => r.child_id === cid && r.created >= start).length;
  const current = usage.reduce((acc, u) => acc + u.m, 0);

  const out: string[] = [
    `NEXUS ${period.toUpperCase()} COMMUNICATION SAFETY REPORT`,
    `${child.name}, ${child.age} · ${start} to ${today}`,
    '',
    'APPLICATION USE (minutes)',
  ];
  if (usage.length) {
    out.push(...usage.map((u) => `  ${u.app}: ${u.m}`));
  } else {
    out.push('  No usage data received.');
  }
  out.push('', 'CALLS AND SMS');
  if (events.length) {
    out.push(
      ...events.map(
        (e) => `  ${e.kind} ${e.direction}: ${e.n}${e.d ? ` (${Math.floor(e.d / 60)} min)` : ''}`
      )
    );
  } else {
    out.push('  No data received.');
  }
  out.push('', `ITEMS REPORTED BY CHILD: ${reports}`, '', 'SAFETY ALERTS');
  if (alerts.length) {
    out.push(...alerts.map((a) => `  [${a.level}] ${a.title}`));
  } else {
    out.push('  None recorded. This does not prove nothing happened.');
  }
  out.push('', 'RECOMMENDED');
  const levels = new Set(alerts.map((a) => a.level));
  const top: AlertLevel = levels.has('HIGH') ? 'HIGH' : levels.has('MEDIUM') ? 'MEDIUM' : 'LOW';
  if (alerts.length) {
    out.push(...analysis.ADVICE[top][0].map((x) => `  - ${x}`));
  } else {
    out.push('  - Keep talking with your child.');
  }
  out.push('', 'POSITIVE SIGNS');
  const good: string[] = [];
  if (reports > 0) {
    good.push('Your child chose to share something. Thank them.');
  }
  if (hasBefore && current < before) {
    good.push(`App time fell from ${before} to ${current} minutes against the previous period.`);
  }
  if (good.length) {
    out.push(...good.map((g) => `  - ${g}`));
  } else {
    out.push('  - Not enough data to say.');
  }
  return out.join('\n') + '\n';
}
