import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthProvider';
import {
  cache,
  claveCompuesta,
  enVuelo,
  generacionVigente,
  invalidar,
  trasEscritura,
  vaciarCache,
  type Entrada,
} from './consulta-cache';

// Caché de LECTURAS en memoria (stale-while-revalidate), sin dependencias
// nuevas. Pensada para listas y catálogos que se repintan al cambiar de
// pestaña y vuelven a pedir exactamente lo mismo que ya se había leído hace
// unos segundos (Dashboard, Catálogo, Recepciones, Cierres, Lotes, Recetas,
// pendientes de Informes). Los DETALLES (abrir un albarán, una receta, un
// cierre) NO pasan por aquí: siguen leyendo siempre en fresco.
//
// La caché en sí (el Map, la generación, invalidar/vaciarCache/
// trasEscritura) vive en `lib/consulta-cache.ts` — lógica PURA sin React,
// para poder probarla con `scripts/probar-consulta.mjs` sin arrastrar JSX.
// Este fichero es solo el hook de React (`useConsulta`) que la usa. Se
// reexportan `invalidar`/`trasEscritura`/`vaciarCache` para que nada de lo
// que ya importaba de aquí tenga que cambiar.
export { invalidar, trasEscritura, vaciarCache };

// Reglas duras (por qué):
// - SOLO memoria (un Map de módulo). Nunca localStorage/sessionStorage: es
//   dato de negocio de un obrador concreto, no debe sobrevivir al cierre de
//   pestaña ni quedar en el disco del navegador.
// - La clave que compone useConsulta lleva el id de usuario de la sesión
//   (auth/AuthProvider) delante de la clave que pasa quien llama, así que dos
//   usuarios (o el mismo navegador tras cerrar sesión y entrar con otro)
//   nunca comparten entrada. `vaciarCache()` se llama en el evento
//   SIGNED_OUT de `supabase.auth.onAuthStateChange` (ver AuthProvider) como
//   cinturón de seguridad si algo se queda vivo un instante de más.
// - Las peticiones en vuelo para la MISMA clave se deduplican: si dos
//   componentes (o dos renders) piden lo mismo a la vez, solo hay una
//   petición de red.
// - Cada lectura captura la generación vigente (lib/consulta-cache.ts) al
//   lanzarse; si al resolver ya no coincide, alguien invalidó mientras
//   estaba en vuelo y esta respuesta no es de fiar — no se escribe ni en
//   `cache` ni en el estado del hook, se pide otra vez (ver `useConsulta`).

export type ResultadoConsulta<T> = {
  /** El último dato disponible (guardado o recién llegado). `undefined` hasta
   * la primera respuesta, o si `clave` es `null`. */
  datos: T | undefined;
  /** Solo `true` cuando no hay NADA guardado todavía y se está esperando la
   * primera respuesta. Una revalidación en segundo plano con dato guardado
   * nunca la pone a `true`. */
  cargando: boolean;
  error: Error | null;
  /** Fuerza una nueva llamada a `fn` para la clave actual, ignorando lo
   * guardado (pero sin borrarlo de pantalla mientras llega la respuesta). */
  recargar: () => void;
};

/**
 * Lectura con caché en memoria de tipo stale-while-revalidate: si hay dato
 * guardado para `clave`, se devuelve al instante; SIEMPRE se revalida (llama
 * a `fn`) al montar y cada vez que cambia `clave`. `clave === null` desactiva
 * la consulta (p. ej. mientras aún no se conoce el usuario o un id del que
 * depende).
 */
export function useConsulta<T>(clave: string | null, fn: () => Promise<T>): ResultadoConsulta<T> {
  const { session } = useAuth();
  const userId = session?.user.id ?? null;
  const claveReal = clave === null ? null : claveCompuesta(userId, clave);

  // La función puede recrearse en cada render de quien llama (closures sobre
  // props/estado locales): se guarda en un ref para que el efecto de abajo
  // no dependa de su identidad y no dispare una revalidación en cada render.
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const previa = claveReal ? (cache.get(claveReal) as Entrada | undefined) : undefined;
  const [datos, setDatos] = useState<T | undefined>(previa?.datos as T | undefined);
  const [cargando, setCargando] = useState<boolean>(claveReal !== null && previa === undefined);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);

  const ejecutar = useCallback((claveEjecucion: string): Promise<T> => {
    const existente = enVuelo.get(claveEjecucion) as Promise<T> | undefined;
    if (existente) return existente;
    const promesa = fnRef.current();
    enVuelo.set(claveEjecucion, promesa);
    void promesa.finally(() => {
      if (enVuelo.get(claveEjecucion) === promesa) enVuelo.delete(claveEjecucion);
    });
    return promesa;
  }, []);

  useEffect(() => {
    if (claveReal === null) {
      setDatos(undefined);
      setCargando(false);
      setError(null);
      return;
    }
    let cancelado = false;
    const entradaCacheada = cache.get(claveReal) as Entrada | undefined;
    if (entradaCacheada) {
      setDatos(entradaCacheada.datos as T);
      setCargando(false);
    } else {
      setCargando(true);
    }
    setError(null);

    // Generación vigente AL LANZAR esta lectura. Si al resolver ya no
    // coincide con la generación global, alguien invalidó (en cualquier
    // pantalla) mientras estaba en vuelo: esta respuesta ya no es de fiar
    // (puede traer el dato de justo antes de esa escritura). No se escribe
    // en `cache` ni en el estado del hook — se pide otra vez.
    const generacionAlLanzar = generacionVigente();

    ejecutar(claveReal).then(
      (resultado) => {
        if (cancelado) return;
        if (generacionVigente() !== generacionAlLanzar) {
          setTick((t) => t + 1);
          return;
        }
        cache.set(claveReal, { datos: resultado });
        setDatos(resultado);
        setCargando(false);
      },
      (err: unknown) => {
        if (cancelado) return;
        if (generacionVigente() !== generacionAlLanzar) {
          setTick((t) => t + 1);
          return;
        }
        setError(err instanceof Error ? err : new Error(String(err)));
        setCargando(false);
      },
    );

    return () => {
      cancelado = true;
    };
    // claveReal ya incluye clave + userId: no hace falta repetirlos. `tick`
    // es el disparador de recargar(). `ejecutar` es estable (useCallback []).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claveReal, tick, ejecutar]);

  const recargar = useCallback(() => setTick((t) => t + 1), []);

  return { datos, cargando, error, recargar };
}
