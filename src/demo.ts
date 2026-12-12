import * as service from './service.js';
import { hashPassword, type Store } from './store.js';

export const EMAIL = 'demo@nexus.example';
export const PASSWORD = 'demo-password-123';

function isoDayOffset(daysBack: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() - daysBack);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export async function seed(store: Store): Promise<void> {
  if (store.hasParent()) return;
  const parentId = store.createParent(EMAIL, hashPassword(PASSWORD));
  const amaniId = store.createChild(parentId, 'Amani (demo)', 14, 'android');
  const barakaId = store.createChild(parentId, 'Baraka (demo)', 11, 'ios');
  const amani = store.getChildById(amaniId)!;
  const baraka = store.getChildById(barakaId)!;

  store.addContact(amani.id, 'emergency', 'Mum', '+254700000001');

  const base: Record<string, number> = {
    WhatsApp: 80,
    TikTok: 60,
    Instagram: 30,
    YouTube: 35,
    Discord: 20,
  };
  const days: Array<{ date: string; app: string; minutes: number; opens: number }> = [];
  const hours: Array<{ date: string; hour: number; minutes: number }> = [];

  for (let back = 13; back >= 0; back--) {
    const day = isoDayOffset(back);
    const entries = Object.entries(base);
    entries.forEach(([app, m], i) => {
      days.push({
        date: day,
        app,
        minutes: m + ((back * 7 + i * 11) % 30),
        opens: Math.floor(m / 3),
      });
    });
    const hourSamples: Array<[number, number]> = [
      [7, 10],
      [13, 25],
      [17, 30],
      [20, 40],
      [22, back % 3 === 0 ? 15 : 0],
    ];
    for (const [hour, m] of hourSamples) {
      hours.push({ date: day, hour, minutes: m });
    }
  }
  service.ingestUsage(store, amani, { days, hours });

  const events: Array<Record<string, unknown>> = [];
  const twoDaysAgo = isoDayOffset(2);
  for (let i = 0; i < 3; i++) {
    const mm = String(i * 12).padStart(2, '0');
    events.push({
      kind: 'call',
      direction: 'missed',
      number: '+254700000412',
      at: `${twoDaysAgo}T16:${mm}:00`,
    });
  }
  for (let back = 0; back < 6; back++) {
    const day = isoDayOffset(2 + back);
    events.push({
      kind: 'call',
      direction: 'in',
      number: '+254700000001',
      at: `${day}T12:00:00`,
      duration: 240,
    });
    events.push({
      kind: 'sms',
      direction: 'in',
      number: '+254700000001',
      at: `${day}T09:00:00`,
    });
  }
  service.ingestEvents(store, amani, { events });

  await service.submitReport(store, amani, {
    platform: 'Discord',
    text: 'add me on the other app. dont tell your parents we talk',
  });
  await service.submitReport(store, amani, {
    platform: 'SMS',
    text: 'I sent you KSh 2,500 by mistake, please send it back now',
  });
  await service.submitReport(store, baraka, {
    platform: 'WhatsApp',
    text: 'nobody wants you in the team, loser',
  });
}
