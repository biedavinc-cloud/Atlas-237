import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { IS_DEMO } from '@/lib/demo/mode';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://placeholder.supabase.co';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'placeholder-anon-key';

/** True when real backend calls can be made (always true inside the demo, which answers locally). */
export const isSupabaseConfigured = IS_DEMO || Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);

/**
 * In demo mode (see src/lib/demo/mode.ts) every call is served by an
 * in-memory client with sample data; nothing reaches the real project.
 */
// `let` + live binding: in demo mode the in-memory client (and its sample data, ~60 KB)
// is loaded on demand by loadDemoClient() before the app renders, instead of being in
// every visitor's bundle. Nothing reads `supabase` at module load, so the swap is safe.
export let supabase: SupabaseClient = IS_DEMO
  ? (null as unknown as SupabaseClient)
  : createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });

/** Demo only: installs the in-memory client. main.tsx awaits it before rendering. */
export async function loadDemoClient(): Promise<void> {
  if (!IS_DEMO) return;
  const { createDemoClient } = await import('@/lib/demo/client');
  supabase = createDemoClient() as unknown as SupabaseClient;
}
