import { req } from '../api';

export type ScheduleKind = 'interval' | 'daily' | 'weekly' | 'watch';

export interface Schedule {
  id: string;
  name: string;
  workflowId: string;
  kind: ScheduleKind;
  intervalMinutes: number;
  time: string;
  weekdays: number[];
  folder: string;
  includeExisting: boolean;
  allowOverlap: boolean;
  enabled: boolean;
  lastRunAt: string | null;
  lastRunId: string | null;
  lastRunStatus: 'running' | 'done' | 'error' | 'cancelled' | null;
  running: boolean;
  nextRunAt: string | null;
  lastError: string;
  runCount: number;
  skippedCount?: number;
  processedCount: number;
  recentFiles: Array<{ path: string; at: string; runId: string }>;
  pendingFiles: string[];
  createdAt: string;
  updatedAt: string;
  message?: string;
}

export type ScheduleInput = Partial<Pick<Schedule, 'name' | 'workflowId' | 'kind' | 'intervalMinutes' | 'time' | 'weekdays' | 'folder' | 'includeExisting' | 'allowOverlap' | 'enabled'>>;

export type PublishPlatform = 'youtube' | 'facebook' | 'tiktok';

export interface PublishAccount {
  id: string;
  platform: PublishPlatform;
  name: string;
  status: 'pending' | 'connected' | 'error';
  statusMessage: string;
  createdAt: string;
  updatedAt: string;
  clientId: string;
  clientKey: string;
  channelId: string;
  channelTitle: string;
  pageId: string;
  pageName: string;
  graphVersion: string;
  displayName: string;
  accessTokenExpiresAt: string | null;
  hasClientSecret: boolean;
  hasRefreshToken: boolean;
  hasAccessToken: boolean;
  hasPageToken: boolean;
}

export interface PublishAccountInput {
  id?: string;
  platform?: PublishPlatform;
  name?: string;
  clientId?: string;
  clientSecret?: string;
  pageId?: string;
  pageToken?: string;
  graphVersion?: string;
  accessToken?: string;
  refreshToken?: string;
  clientKey?: string;
}

export interface PublishJob {
  id: string;
  kind: 'publish';
  platform: PublishPlatform;
  platformLabel: string;
  accountId: string;
  accountName: string;
  filePath: string;
  outputPath: string;
  title: string;
  description: string;
  tags: string[];
  privacy: string;
  publishAt: string | null;
  holdUntil: string | null;
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  progress: number;
  bytesSent: number;
  bytesTotal: number;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  error: string;
  url: string;
  result: { id: string; url: string; note?: string } | null;
  detail: string;
  logs: string[];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface PublishRequest {
  platform: PublishPlatform;
  accountId: string;
  filePath: string;
  title?: string;
  description?: string;
  tags?: string;
  privacy?: 'public' | 'unlisted' | 'private';
  publishAt?: string;
  thumbnailPath?: string;
  categoryId?: string;
  language?: string;
  audioLanguage?: string;
  madeForKids?: boolean;
}

const json = (body: unknown) => JSON.stringify(body ?? {});

export const automationExtra = {
  // Schedules
  listSchedules: () => req<{ schedules: Schedule[] }>('/api/schedules'),
  createSchedule: (input: ScheduleInput) => req<Schedule>('/api/schedules', { method: 'POST', body: json(input) }),
  updateSchedule: (id: string, input: ScheduleInput) => req<Schedule>(`/api/schedules/${id}`, { method: 'PUT', body: json(input) }),
  deleteSchedule: (id: string) => req<{ ok: boolean }>(`/api/schedules/${id}`, { method: 'DELETE' }),
  runScheduleNow: (id: string) => req<Schedule>(`/api/schedules/${id}/run-now`, { method: 'POST' }),
  toggleSchedule: (id: string, enabled?: boolean) =>
    req<Schedule>(`/api/schedules/${id}/toggle`, { method: 'POST', body: json(enabled === undefined ? {} : { enabled }) }),

  // Publish accounts
  listPublishAccounts: () => req<{ accounts: PublishAccount[] }>('/api/publish/accounts'),
  savePublishAccount: (input: PublishAccountInput) =>
    input.id
      ? req<PublishAccount>(`/api/publish/accounts/${input.id}`, { method: 'PUT', body: json(input) })
      : req<PublishAccount>('/api/publish/accounts', { method: 'POST', body: json(input) }),
  deletePublishAccount: (id: string) => req<{ ok: boolean }>(`/api/publish/accounts/${id}`, { method: 'DELETE' }),
  testPublishAccount: (id: string) =>
    req<{ ok: boolean; account: PublishAccount; channelTitle?: string; pageName?: string; displayName?: string }>(`/api/publish/accounts/${id}/test`, { method: 'POST' }),
  startYoutubeOAuth: (accountId: string) =>
    req<{ authUrl: string; redirectUri: string }>('/api/publish/youtube/oauth/start', { method: 'POST', body: json({ accountId }) }),

  // Publish queue
  publish: (input: PublishRequest) => req<PublishJob>('/api/publish', { method: 'POST', body: json(input) }),
  listPublishJobs: () => req<{ jobs: PublishJob[] }>('/api/publish/jobs'),
  controlPublishJob: (id: string, action: 'cancel' | 'retry' | 'remove') =>
    req<PublishJob>(`/api/publish/jobs/${id}/${action}`, { method: 'POST' }),
};

/** Opens a URL in the user's browser: desktop bridge when available, otherwise a new tab. */
export function openExternalUrl(url: string) {
  const desktop = (window as unknown as { studioDesktop?: { openPath?: (p: string) => Promise<unknown> } }).studioDesktop;
  if (desktop?.openPath) {
    desktop.openPath(url).catch(() => window.open(url, '_blank', 'noopener'));
    return;
  }
  window.open(url, '_blank', 'noopener');
}
