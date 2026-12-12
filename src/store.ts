import crypto from 'node:crypto';
import type { AlertLevel } from './analysis.js';

export interface ParentRecord {
  id: number;
  email: string;
  pw: string;
}

export interface SessionRecord {
  token: string;
  parent_id: number;
  expires: number;
}

export interface ChildRecord {
  id: number;
  parent_id: number;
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

export interface PairCodeRecord {
  code: string;
  child_id: number;
  expires: number;
}

export interface DeviceRecord {
  token: string;
  child_id: number;
  created: number;
  last_seen: number;
}

export interface UsageRecord {
  child_id: number;
  day: string;
  app: string;
  minutes: number;
  opens: number;
}

export interface HourlyRecord {
  child_id: number;
  day: string;
  hour: number;
  minutes: number;
}

export interface EventRecord {
  child_id: number;
  kind: 'sms' | 'call';
  direction: 'in' | 'out' | 'missed';
  number: string;
  at: string;
  duration: number;
}

export interface ReportRecord {
  id: number;
  child_id: number;
  created: string;
  platform: string;
  kind: 'message' | 'age-inappropriate';
  text: string;
  image: string | null;
}

export interface AlertRecord {
  id: number;
  child_id: number;
  created: string;
  level: AlertLevel;
  category: string;
  platform: string;
  title: string;
  why: string;
  source: string;
  report_id: number | null;
  dedupe: string;
  reviewed: number;
}

export interface ContactRecord {
  id: number;
  child_id: number;
  kind: 'trusted' | 'blocked' | 'emergency';
  name: string;
  number: string;
}

export interface UploadRecord {
  data: Buffer;
  contentType: string;
}

export class Store {
  parents: ParentRecord[] = [];
  sessions = new Map<string, SessionRecord>();
  children: ChildRecord[] = [];
  pairCodes = new Map<string, PairCodeRecord>();
  devices = new Map<string, DeviceRecord>();
  usage = new Map<string, UsageRecord>();
  hourly = new Map<string, HourlyRecord>();
  events = new Map<string, EventRecord>();
  reports: ReportRecord[] = [];
  alerts: AlertRecord[] = [];
  contacts: ContactRecord[] = [];
  uploads = new Map<string, UploadRecord>();

  private nextParentId = 1;
  private nextChildId = 1;
  private nextReportId = 1;
  private nextAlertId = 1;
  private nextContactId = 1;

  hasParent(): boolean {
    return this.parents.length > 0;
  }

  getParentByEmail(email: string): ParentRecord | undefined {
    return this.parents.find((p) => p.email === email);
  }

  createParent(email: string, pwHash: string): number {
    const id = this.nextParentId++;
    this.parents.push({ id, email, pw: pwHash });
    return id;
  }

  createSession(tokenHashHex: string, parentId: number, expires: number): void {
    this.sessions.set(tokenHashHex, { token: tokenHashHex, parent_id: parentId, expires });
  }

  getValidSession(tokenHashHex: string, nowSec: number): SessionRecord | undefined {
    const s = this.sessions.get(tokenHashHex);
    if (!s || s.expires <= nowSec) return undefined;
    return s;
  }

  deleteSession(tokenHashHex: string): void {
    this.sessions.delete(tokenHashHex);
  }

  getChildrenForParent(parentId: number): ChildRecord[] {
    return this.children
      .filter((c) => c.parent_id === parentId)
      .sort((a, b) => a.id - b.id);
  }

  getChildForParent(childId: number, parentId: number): ChildRecord | undefined {
    return this.children.find((c) => c.id === childId && c.parent_id === parentId);
  }

  getChildById(childId: number): ChildRecord | undefined {
    return this.children.find((c) => c.id === childId);
  }

  createChild(parentId: number, name: string, age: number, os: 'android' | 'ios'): number {
    const id = this.nextChildId++;
    this.children.push({
      id,
      parent_id: parentId,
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
    });
    return id;
  }

  deleteChild(childId: number): void {
    const images = this.reports
      .filter((r) => r.child_id === childId && r.image)
      .map((r) => r.image as string);
    for (const img of images) {
      this.uploads.delete(img);
    }
    this.children = this.children.filter((c) => c.id !== childId);
    for (const [k, v] of this.pairCodes) {
      if (v.child_id === childId) this.pairCodes.delete(k);
    }
    for (const [k, v] of this.devices) {
      if (v.child_id === childId) this.devices.delete(k);
    }
    for (const [k, v] of this.usage) {
      if (v.child_id === childId) this.usage.delete(k);
    }
    for (const [k, v] of this.hourly) {
      if (v.child_id === childId) this.hourly.delete(k);
    }
    for (const [k, v] of this.events) {
      if (v.child_id === childId) this.events.delete(k);
    }
    this.reports = this.reports.filter((r) => r.child_id !== childId);
    this.alerts = this.alerts.filter((a) => a.child_id !== childId);
    this.contacts = this.contacts.filter((c) => c.child_id !== childId);
  }

  createPairCode(code: string, childId: number, expires: number, nowSec: number): void {
    for (const [k, v] of this.pairCodes) {
      if (v.child_id === childId || v.expires < nowSec) {
        this.pairCodes.delete(k);
      }
    }
    this.pairCodes.set(code, { code, child_id: childId, expires });
  }

  consumePairCode(code: string, nowSec: number): PairCodeRecord | undefined {
    const row = this.pairCodes.get(code);
    if (!row || row.expires <= nowSec) return undefined;
    this.pairCodes.delete(code);
    return row;
  }

  createDevice(tokenHashHex: string, childId: number, nowSec: number): void {
    this.devices.set(tokenHashHex, {
      token: tokenHashHex,
      child_id: childId,
      created: nowSec,
      last_seen: nowSec,
    });
  }

  getDeviceAndChild(tokenHashHex: string, nowSec: number): ChildRecord | undefined {
    const dev = this.devices.get(tokenHashHex);
    if (!dev) return undefined;
    const child = this.getChildById(dev.child_id);
    if (!child) return undefined;
    dev.last_seen = nowSec;
    return child;
  }

  deleteDevicesForChild(childId: number): void {
    for (const [k, v] of this.devices) {
      if (v.child_id === childId) this.devices.delete(k);
    }
  }

  getDeviceStatsForChild(childId: number): { count: number; lastSeen: number | null } {
    let count = 0;
    let lastSeen: number | null = null;
    for (const dev of this.devices.values()) {
      if (dev.child_id === childId) {
        count++;
        if (lastSeen === null || dev.last_seen > lastSeen) {
          lastSeen = dev.last_seen;
        }
      }
    }
    return { count, lastSeen };
  }

  upsertUsage(childId: number, day: string, app: string, minutes: number, opens: number): void {
    this.usage.set(`${childId}|${day}|${app}`, { child_id: childId, day, app, minutes, opens });
  }

  upsertHourly(childId: number, day: string, hour: number, minutes: number): void {
    this.hourly.set(`${childId}|${day}|${hour}`, { child_id: childId, day, hour, minutes });
  }

  insertEventIgnore(
    childId: number,
    kind: 'sms' | 'call',
    direction: 'in' | 'out' | 'missed',
    number: string,
    at: string,
    duration: number
  ): void {
    const key = `${childId}|${kind}|${direction}|${number}|${at}`;
    if (!this.events.has(key)) {
      this.events.set(key, { child_id: childId, kind, direction, number, at, duration });
    }
  }

  createReport(
    childId: number,
    created: string,
    platform: string,
    kind: 'message' | 'age-inappropriate',
    text: string,
    image: string | null
  ): number {
    const id = this.nextReportId++;
    this.reports.push({ id, child_id: childId, created, platform, kind, text, image });
    return id;
  }

  insertAlertIgnore(
    childId: number,
    created: string,
    level: AlertLevel,
    category: string,
    platform: string,
    title: string,
    why: string,
    source: string,
    reportId: number | null,
    dedupe: string
  ): void {
    const exists = this.alerts.some((a) => a.child_id === childId && a.dedupe === dedupe);
    if (exists) return;
    this.alerts.push({
      id: this.nextAlertId++,
      child_id: childId,
      created,
      level,
      category,
      platform,
      title,
      why,
      source,
      report_id: reportId,
      dedupe,
      reviewed: 0,
    });
  }

  addContact(
    childId: number,
    kind: 'trusted' | 'blocked' | 'emergency',
    name: string,
    number: string
  ): number {
    const id = this.nextContactId++;
    this.contacts.push({ id, child_id: childId, kind, name, number });
    return id;
  }

  deleteContact(id: number, childId: number): void {
    this.contacts = this.contacts.filter((c) => !(c.id === id && c.child_id === childId));
  }

  markAlertReviewed(id: number, childId: number): void {
    const alert = this.alerts.find((a) => a.id === id && a.child_id === childId);
    if (alert) alert.reviewed = 1;
  }
}

export function hashPassword(password: string, salt?: Buffer): string {
  const usedSalt = salt || crypto.randomBytes(16);
  const digest = crypto.pbkdf2Sync(password, usedSalt, 600_000, 32, 'sha256');
  return `${usedSalt.toString('hex')}:${digest.toString('hex')}`;
}

export function checkPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const salt = Buffer.from(parts[0], 'hex');
  const candidate = hashPassword(password, salt);
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(stored, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
