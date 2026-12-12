import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const isClientSupabaseConfigured =
  Boolean(url && anonKey) &&
  !url.includes('your-project-ref') &&
  !anonKey.includes('your-supabase');

/**
 * Browser Supabase client configured strictly with persistSession: false so
 * authentication tokens are NEVER stored in localStorage.
 * Production HTTP sessions use HttpOnly, SameSite=Lax cookies managed by /api/auth/*.
 */
export const supabaseClient: SupabaseClient | null = isClientSupabaseConfigured
  ? createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: true,
      },
    })
  : null;
