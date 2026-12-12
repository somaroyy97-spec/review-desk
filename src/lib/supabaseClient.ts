import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const isClientSupabaseConfigured =
  Boolean(url && anonKey) &&
  !url.includes('your-project-ref') &&
  !anonKey.includes('your-supabase');

export const supabaseClient: SupabaseClient | null = isClientSupabaseConfigured
  ? createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
