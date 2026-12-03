import type { StudioSettings } from '../api';

/**
 * Settings as sent by GET/PUT /api/settings once secrets are masked: every secret field is ''
 * and `secretHints` maps its dotted path ('aiKeys.openai', 'openaiApiKey', ...) to '••••abcd'.
 */
export type SettingsWithSecrets = StudioSettings & {
  secretHints?: Record<string, string>;
  secretStorage?: { scheme: 'dpapi' | 'plain' | 'none'; protected: boolean; warning: string | null };
  /** Dotted secret paths to delete on save. */
  clearSecrets?: string[];
};

/** Dotted path of the secret behind an AI provider id. */
export function providerSecretPath(provId: string) {
  return `aiKeys.${provId}`;
}
