import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { consulta, supabase } from '../lib/supabase';
import {
  aplicarIdentidad,
  guardarMarcaCache,
  IDENTIDAD_NEUTRA,
  identidadDe,
  leerMarcaCache,
  type Identidad,
  type MarcaGuardada,
} from '../lib/marca';
import { useAuth } from './AuthProvider';

const MarcaContext = createContext<Identidad>(IDENTIDAD_NEUTRA);

// Lee de la BD de qué obrador es quien ha entrado (RLS: `tenants` solo devuelve
// el propio) y lo reparte por la app. Va DENTRO de AuthProvider.
export function MarcaProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const [guardada, setGuardada] = useState<MarcaGuardada | null>(() => leerMarcaCache());

  useEffect(() => {
    if (!userId) return;
    let cancelado = false;
    void (async () => {
      try {
        const filas = await consulta('tu obrador', supabase.from('tenants').select('nombre, slug').limit(1));
        const t = filas?.[0];
        if (!t || cancelado) return;
        const nueva = { nombre: t.nombre, slug: t.slug, user_id: userId };
        guardarMarcaCache(nueva);
        setGuardada(nueva);
      } catch {
        // Sin nombre de obrador la app funciona con la marca neutra: la
        // cabecera dice «Traza» y no se enseña nada de ningún obrador.
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [userId]);

  // Con sesión, solo vale la marca guardada para ESE usuario. Sin sesión (login)
  // vale la del último que entró en este navegador.
  const vigente = guardada && (!userId || guardada.user_id === userId) ? guardada : null;
  const identidad = useMemo(
    () => (vigente ? identidadDe(vigente.nombre, vigente.slug) : IDENTIDAD_NEUTRA),
    [vigente],
  );

  useEffect(() => {
    aplicarIdentidad(identidad);
  }, [identidad]);

  return <MarcaContext.Provider value={identidad}>{children}</MarcaContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useMarca(): Identidad {
  return useContext(MarcaContext);
}
