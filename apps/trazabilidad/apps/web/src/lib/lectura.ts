// Lectura de la foto en segundo plano (23-sep-2026).
//
// La web ya no espera a que el modelo lea la foto: `extraer-documento` (con
// `modo: 'fondo'`) responde en cuanto existe el borrador y la lectura sigue en
// el servidor. Mientras tanto el borrador tiene foto pero no `extraccion_bruta`
// —la Edge Function guarda SIEMPRE un sobre al acabar, también si el modelo
// falla—, así que ese hueco es el estado «leyendo». Sin columna nueva.
import { useEffect, useRef } from 'react';

/** Pasado este tiempo sin sobre, la lectura se da por interrumpida (la función no pasa de ~2,5 min). */
export const LECTURA_TOPE_MS = 3 * 60 * 1000;

/**
 * Lo que suele tardar una lectura, para decírselo a quien espera. Medido el
 * 23-sep-2026 con `scripts/medir-extraccion.ts`: p50 12,8 s / p90 14,6 s en
 * documentos de 3 a 7 líneas; la salida crece con las líneas y un albarán real
 * llega a 12, así que se anuncian 20 s (antes de las `$defs`, 22 s de p50 y
 * 45 s medidos en producción por el reintento).
 */
export const SEGUNDOS_LECTURA_TIPICOS = 20;

export type EstadoLectura = 'lista' | 'leyendo' | 'interrumpida';

type ConLectura = { foto_path: string | null; extraccion_bruta: unknown; creado_en: string };

export function estadoLectura(r: ConLectura, ahora: number = Date.now()): EstadoLectura {
  if (r.extraccion_bruta != null || !r.foto_path) return 'lista';
  return ahora - Date.parse(r.creado_en) < LECTURA_TOPE_MS ? 'leyendo' : 'interrumpida';
}

/** Llama a `fn` cada `cadaMs` mientras `activo`; nunca solapa dos llamadas. */
export function useSondeo(activo: boolean, fn: () => Promise<void>, cadaMs = 2000): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    let t: ReturnType<typeof setTimeout>;
    const vuelta = async () => {
      try {
        await ref.current();
      } catch (e) {
        console.error('[sondeo-lectura]', e);
      }
      if (vivo) t = setTimeout(vuelta, cadaMs);
    };
    t = setTimeout(vuelta, cadaMs);
    return () => {
      vivo = false;
      clearTimeout(t);
    };
  }, [activo, cadaMs]);
}
