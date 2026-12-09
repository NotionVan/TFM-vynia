import { createClient } from "@supabase/supabase-js";

// Build-time substitutions from vite.config.js define.
// In test/SSR environments where the define didn't run, typeof is "undefined".
const SUPABASE_URL =
  typeof __SUPABASE_URL__ !== "undefined" ? __SUPABASE_URL__ : "";
const SUPABASE_PUBLISHABLE_KEY =
  typeof __SUPABASE_PUBLISHABLE_KEY__ !== "undefined"
    ? __SUPABASE_PUBLISHABLE_KEY__
    : "";

export const supabase =
  SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storage:
            typeof window !== "undefined" ? window.localStorage : undefined,
          flowType: "pkce",
        },
      })
    : null;

export async function getAuthToken() {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
}
