// Configuración de entorno de la web, SIN importar nada de Supabase, para que
// main.tsx pueda comprobarla antes de cargar la app.
//
// A qué proyecto Supabase apunta esta web lo dicen SOLO estas dos variables:
// en Vercel para producción y previews, en `apps/web/.env.local` para
// desarrollo (ver `apps/web/.env.example`). Son claves PUBLICABLES: viajan en
// el bundle por diseño, no son secretos.
//
// Hasta el 21-sep-2026 `lib/supabase.ts` llevaba aquí un fallback a la URL y a
// la clave de PRODUCCIÓN. Era cómodo y era una trampa: un preview sin variables
// o un desarrollo local hablaba con la BD real de Vynia sin avisar — y para
// enseñar la app a un tercero eso es escribir en registros de compliance
// inmutables. Sin variables, ahora la web se niega a arrancar y dice qué falta.
//
// ⚠️ En Vercel las variables VITE_SUPABASE_* existen hoy solo en el entorno
// Production (comprobado el 21-sep-2026). Los previews de rama NO las tienen: hay
// que añadirlas en Vercel → Settings → Environment Variables → Preview para que
// un preview arranque.

export const SUPABASE_URL: string | undefined = import.meta.env.VITE_SUPABASE_URL?.trim() || undefined;
export const SUPABASE_PUBLISHABLE_KEY: string | undefined =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || undefined;

const faltan = [
  !SUPABASE_URL && 'VITE_SUPABASE_URL',
  !SUPABASE_PUBLISHABLE_KEY && 'VITE_SUPABASE_PUBLISHABLE_KEY',
].filter(Boolean);

export const errorDeEntorno: string | null =
  faltan.length === 0
    ? null
    : `Falta configurar ${faltan.join(' y ')} en las variables de entorno de este despliegue. ` +
      'La web no arranca sin ellas para no apuntar por defecto a una base de datos que no es la tuya.';
