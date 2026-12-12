import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
  serviceRoleKey?: string;
}

export function getSupabaseServerConfig(): SupabaseEnvConfig | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim() || undefined;

  if (!url || !anonKey || url.includes('your-project-ref') || anonKey.includes('your-supabase')) {
    return null;
  }

  return { url, anonKey, serviceRoleKey };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseServerConfig() !== null;
}

/**
 * Creates a request-scoped Supabase client authenticated with the caller's JWT.
 * All database and Storage queries execute under PostgreSQL Row-Level Security (RLS).
 */
export function createRequestScopedSupabaseClient(accessToken: string): SupabaseClient | null {
  const cfg = getSupabaseServerConfig();
  if (!cfg) return null;

  return createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}

/**
 * Privileged service-role client used strictly for server-side background similarity workers
 * and trusted administrative provisioning. Never expose to browsers.
 */
export function createServiceRoleSupabaseClient(): SupabaseClient | null {
  const cfg = getSupabaseServerConfig();
  if (!cfg || !cfg.serviceRoleKey) return null;

  return createClient(cfg.url, cfg.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}
