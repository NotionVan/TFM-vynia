import type { Session } from '@supabase/supabase-js';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { vaciarCache } from '../lib/consulta';

type AuthState = {
  session: Session | null;
  cargando: boolean;
};

const AuthContext = createContext<AuthState>({ session: null, cargando: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setCargando(false);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((evento, nuevaSesion) => {
      setSession(nuevaSesion);
      setCargando(false);
      // Cinturón de seguridad de la caché de lecturas (lib/consulta.ts): la
      // clave de cada entrada ya lleva el id de usuario, pero al cerrar
      // sesión no debe quedar NADA en memoria — ni por un instante — de un
      // obrador que ya no es el que está delante de la pantalla.
      if (evento === 'SIGNED_OUT') vaciarCache();
    });
    return () => subscription.unsubscribe();
  }, []);

  return <AuthContext.Provider value={{ session, cargando }}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  return useContext(AuthContext);
}
