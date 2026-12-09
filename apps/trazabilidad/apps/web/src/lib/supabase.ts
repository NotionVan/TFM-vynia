import { createClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import { errorDeEntorno, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './entorno';

// A qué proyecto Supabase apunta esta web lo dicen SOLO las variables de
// entorno (ver `lib/entorno.ts`, que explica por qué ya no hay fallback a la
// URL y la clave de producción). main.tsx comprueba `errorDeEntorno` ANTES de
// cargar la app, así que el `throw` de aquí es la red de seguridad para un
// import que se salte esa comprobación, no el camino normal.
const url = SUPABASE_URL;
const publishableKey = SUPABASE_PUBLISHABLE_KEY;
if (errorDeEntorno || !url || !publishableKey) throw new Error(errorDeEntorno ?? 'Falta la configuración de Supabase.');

export const supabase = createClient<Database>(url, publishableKey, {
  auth: {
    persistSession: true, // sesión larga en localStorage (requisito T47: Elena sin re-login)
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

// Lectura que NO se traga el error (auditoría 7-sep, hallazgo 03).
//
// El patrón `const { data } = await supabase.from(...)` descarta el error y
// cae a vacío: si falla la consulta, la pantalla se pinta igual y miente. Un
// albarán al que no se le pudieron cargar las líneas se ve exactamente igual
// que uno que no traía ninguna, y la foto que falta no se distingue de la que
// nunca se subió — justo en la pantalla donde el trabajo consiste en
// contrastar la foto contra lo que leyó el modelo.
//
// `consulta` es a las lecturas lo que `rpc()` (lib/rpcs.ts) a las escrituras:
// lanza. El mensaje dice QUÉ no se pudo cargar, para que quien lo lea sepa qué
// le falta de la pantalla; el detalle de Postgres va a consola, que no es
// lenguaje de obrador. Mismo criterio que `mensajeUtil` y que `contar()` del
// Dashboard, que ya lanzaba.
type Respuesta<T> = PromiseLike<{ data: T | null; error: { message: string } | null }>;

// Clase propia para que quien recoja pueda distinguir «no pude leer esto» de
// cualquier otro fallo del mismo bloque, y decir en pantalla la verdad exacta.
export class ErrorConsulta extends Error {}

export async function consulta<T>(que: string, peticion: Respuesta<T>): Promise<T | null> {
  const { data, error } = await peticion;
  if (error) {
    console.error(`[consulta] ${que}:`, error.message);
    throw new ErrorConsulta(`No se pudo cargar ${que}.`);
  }
  return data;
}
