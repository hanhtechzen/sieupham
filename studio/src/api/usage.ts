import { req } from '../api';

export interface UsagePrice {
  input?: number;
  output?: number;
  perKChars?: number;
  perMinute?: number;
  source?: 'default' | 'override';
}

export interface UsageModelRow {
  provider: string;
  model: string;
  kind: 'llm' | 'tts' | 'stt' | 'vision';
  requests: number;
  inputTokens: number;
  outputTokens: number;
  characters: number;
  seconds: number;
  estimatedRequests: number;
  costUsd: number;
  price: UsagePrice | null;
  priced: boolean;
}

export interface UsageSummary {
  days: number;
  from: string;
  to: string;
  totals: { requests: number; inputTokens: number; outputTokens: number; characters: number; seconds: number; costUsd: number; estimatedRequests: number };
  perDay: Array<{ date: string; requests: number; inputTokens: number; outputTokens: number; costUsd: number }>;
  perProvider: Array<{ provider: string; requests: number; inputTokens: number; outputTokens: number; costUsd: number }>;
  perModel: UsageModelRow[];
  month: { month: string; costUsd: number; budgetUsd: number; pct: number; overBudget: boolean; nearBudget: boolean };
  prices: { overrides: Record<string, UsagePrice> };
}

export const usageApi = {
  summary: (days = 30) => req<UsageSummary>(`/api/usage?days=${days}`),
  updatePrices: (payload: { prices?: Record<string, UsagePrice | null>; monthlyBudgetUsd?: number }) =>
    req<{ prices: Record<string, UsagePrice>; monthlyBudgetUsd: number }>('/api/usage/prices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  reset: () => req<{ ok: boolean }>('/api/usage', { method: 'DELETE' }),
};
