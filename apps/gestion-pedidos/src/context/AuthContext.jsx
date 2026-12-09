import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { supabase } from "../lib/supabase.js";
import { marcarPerf } from "../lib/perf.js";
import { borrarSnapshot } from "../utils/snapshotPedidos.js";

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      // Hito 2: la sesion esta resuelta. Si el JWT habia caducado, este tramo
      // incluye el refresh contra Supabase — justo lo que hay que confirmar.
      marcarPerf("sesion");
      if (!mounted) return;
      setSession(data?.session || null);
      setLoading(false);
    }).catch(() => {
      marcarPerf("sesion");
      if (mounted) setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, newSession) => {
      // PERF-27: al cerrar sesion por CUALQUIER camino (signOut explicito, el
      // 401 de api.js, otra pestaña) la silueta de pedidos se va con ella.
      if (event === "SIGNED_OUT") borrarSnapshot();
      setSession(newSession || null);
    });
    return () => {
      mounted = false;
      sub?.subscription?.unsubscribe?.();
    };
  }, []);

  const signIn = useCallback(async (email) => {
    if (!supabase) throw new Error("Autenticación no configurada");
    const normalized = String(email || "").toLowerCase().trim();
    const { error } = await supabase.auth.signInWithOtp({
      email: normalized,
      options: {
        emailRedirectTo: window.location.origin,
        shouldCreateUser: false,
      },
    });
    if (error) throw error;
  }, []);

  const signOut = useCallback(async () => {
    // Antes del await: aunque Supabase falle, el dispositivo queda limpio.
    borrarSnapshot();
    if (!supabase) return;
    await supabase.auth.signOut();
  }, []);

  return (
    <AuthCtx.Provider
      value={{
        session,
        user: session?.user || null,
        loading,
        signIn,
        signOut,
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error("useAuth debe usarse dentro de AuthProvider");
  return ctx;
}
