import { supabase } from '@/lib/supabase';

/** POST to an edge function with the user's session (or the anon key when signed out). */
export async function callFunction<T = { ok: boolean; msg?: string }>(name: string, body: Record<string, unknown>): Promise<T & { ok: boolean; msg?: string }> {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token || import.meta.env.VITE_SUPABASE_ANON_KEY || '';
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!json) return { ok: false, msg: `HTTP ${res.status}` } as T & { ok: boolean; msg?: string };
    return json;
  } catch (e) {
    return { ok: false, msg: e instanceof Error ? e.message : 'Request failed' } as T & { ok: boolean; msg?: string };
  }
}
