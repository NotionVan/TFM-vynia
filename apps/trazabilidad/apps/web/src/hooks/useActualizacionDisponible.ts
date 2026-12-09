import { useEffect, useState } from 'react';
import { VERSION_ACTUAL, type SelloVersion } from '../constants/version';

const INTERVALO_MS = 60_000;

// Detecta si el servidor sirve un build más nuevo que el que corre ahora mismo.
// Sondea /version.json (sin caché) al arrancar, cada minuto y cada vez que la
// pestaña vuelve a primer plano. Compara el commit; nunca alerta por un fallo de
// red (offline / manifiesto ausente se ignoran en silencio). Una vez detectada
// la versión nueva, deja de sondear DE VERDAD (interval + listeners).
export function useActualizacionDisponible() {
  const [ultima, setUltima] = useState<SelloVersion | null>(null);

  useEffect(() => {
    // En dev no hay manifiesto real (el plugin solo emite en build).
    if (VERSION_ACTUAL.commit === 'dev') return;

    let vivo = true;
    let detectado = false;
    let intervalo: ReturnType<typeof setInterval> | undefined;

    function parar() {
      if (intervalo) clearInterval(intervalo);
      intervalo = undefined;
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', alVolver);
    }

    async function comprobar() {
      if (detectado) return;
      try {
        const r = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
        if (!r.ok) return;
        const data = (await r.json()) as Partial<SelloVersion>;
        if (!vivo || detectado || typeof data?.commit !== 'string' || !data.commit) return;
        if (data.commit !== VERSION_ACTUAL.commit) {
          detectado = true;
          setUltima(data as SelloVersion);
          parar(); // detectada: deja de sondear (interval + listeners)
        }
      } catch {
        // sin red o sin manifiesto: se ignora, jamás banner por error
      }
    }

    function alVolver() {
      if (document.visibilityState === 'visible') void comprobar();
    }

    void comprobar();
    intervalo = setInterval(() => void comprobar(), INTERVALO_MS);
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);

    return () => {
      vivo = false;
      parar();
    };
  }, []);

  return { actual: VERSION_ACTUAL, ultima, actualizacionDisponible: ultima !== null };
}
