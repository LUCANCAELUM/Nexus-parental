export const CONNECTED = 'CONNECTED';
export const PARTIAL = 'PARTIALLY SUPPORTED';
export const PERMISSION = 'PERMISSION REQUIRED';
export const UNSUPPORTED = 'UNSUPPORTED';

export interface PlatformInfo {
  api: string;
  android: string;
  ios: string;
  permission: string;
  metadata: string;
  content: string;
  family: string;
  guide: string;
}

function appPlatform(api: string, content: string, family: string, guide: string): PlatformInfo {
  return {
    api,
    android: 'Screen time and opens (Usage Access)',
    ios: 'Nothing collected by this app. Child reports only',
    permission: 'Usage Access, granted on the child\'s phone',
    metadata: 'Minutes, opens, hour of day',
    content,
    family,
    guide,
  };
}

export const PLATFORMS: Record<string, PlatformInfo> = {
  SMS: {
    api: 'No third-party parental API',
    android: 'Needs the default SMS app role. Not built into the companion',
    ios: 'No access to messages',
    permission: 'Default SMS role and Google Play review',
    metadata: 'Sender, time, direction',
    content: 'Never accepted by the server',
    family: 'System block list',
    guide: 'Agree that suspicious texts get reported and never answered.',
  },
  Calls: {
    api: 'No third-party parental API',
    android: 'Needs the default Phone app role. Not built into the companion',
    ios: 'No call log',
    permission: 'Default Phone role and Google Play review',
    metadata: 'Number, time, direction, duration',
    content: 'No recording or interception',
    family: 'System block list',
    guide: 'Keep trusted and emergency contacts up to date.',
  },
  WhatsApp: appPlatform(
    'Business Platform is for businesses, not a child\'s account',
    'End-to-end encrypted. No access',
    'WhatsApp parent-managed and teen accounts',
    'Set up WhatsApp\'s own teen or parent-managed account controls. Never share verification codes.'
  ),
  Instagram: appPlatform(
    'No API for a child\'s supervision data',
    'No access to messages or account',
    'Meta Family Center',
    'Set up supervision in Meta Family Center with your child.'
  ),
  Facebook: appPlatform(
    'No API for a child\'s supervision data',
    'No access to Messenger',
    'Meta Family Center',
    'Set up supervision in Meta Family Center with your child.'
  ),
  TikTok: appPlatform(
    'No parental-data API for third parties',
    'No access to messages or account',
    'TikTok Family Pairing',
    'Use Family Pairing for time limits and who can message.'
  ),
  Snapchat: appPlatform(
    'No parental-data API for third parties',
    'No access to Snaps or chats',
    'Snapchat Family Center',
    'Use Family Center to see friends and limit who can contact them.'
  ),
  Telegram: appPlatform(
    'Client and bot APIs are not parental tools',
    'No access to chats',
    'No parent controls found',
    'Review privacy settings together: calls, groups, phone number.'
  ),
  X: appPlatform(
    'No parental API',
    'No access to messages',
    'No parent controls found',
    'Review protected posts and message settings together.'
  ),
  Discord: appPlatform(
    'No parental-data API for third parties',
    'No access to messages',
    'Discord Family Center',
    'Use Family Center to see new friends and servers.'
  ),
  YouTube: appPlatform(
    'Data API does not give Nexus a child\'s watch history',
    'No watch history in Nexus',
    'Supervised accounts in Google Family Link',
    'Use a supervised account and choose a content level.'
  ),
  'Other apps': appPlatform(
    'Depends on the app',
    'No content access',
    'System parental controls',
    'Check each app\'s safety settings before approving it.'
  ),
};

export function platformStatus(platform: string, childOs: string, hasData: boolean): string {
  if (platform === 'SMS' || platform === 'Calls') {
    if (childOs !== 'android') return UNSUPPORTED;
    return hasData ? CONNECTED : PERMISSION;
  }
  if (childOs !== 'android') return PARTIAL;
  return hasData ? PARTIAL : PERMISSION;
}
