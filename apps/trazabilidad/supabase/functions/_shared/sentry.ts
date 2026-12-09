// ============================================================
// Sentry para Edge Functions (Deno) — solo errores, sin tracing.
//
// Uso en cada función:
//   import { conSentry } from '../_shared/sentry.ts'
//   Deno.serve(conSentry('nombre-funcion', async (req) => { ... }))
//
// Captura cualquier excepción no controlada del handler, hace flush
// explícito ANTES de responder (el runtime puede congelar la función
// tras devolver la Response) y responde 500 en JSON como el resto de
// errores de estas funciones. El DSN es clave publicable, no secreto;
// SENTRY_DSN en secrets lo puede sobreescribir o vaciar para apagarlo.
// ============================================================

import * as Sentry from 'npm:@sentry/deno@10'

const DSN =
  Deno.env.get('SENTRY_DSN') ??
  'https://examplePublicKey1@o0.ingest.de.sentry.io/0'

Sentry.init({
  dsn: DSN,
  environment: 'production',
  sendDefaultPii: false,
  // Solo errores: nada de performance.
  tracesSampleRate: 0,
})

type Handler = (req: Request) => Response | Promise<Response>

// Aviso explícito para un fallo ESPERADO que aun así alguien tiene que ver.
//
// conSentry solo captura las excepciones que ESCAPAN del handler. Un
// `return jsonError(…, 502)` es un fallo controlado y por eso nunca llegaba a
// Sentry: el sync de pedidos podía morir a diario (token caducado, propiedad
// renombrada en Notion) y no lo sabía nadie (auditoría 7-sep, hallazgo 1).
// Esto es para esos: se manda como mensaje de nivel error, con contexto, y se
// hace flush ANTES de devolver la Response, por el mismo motivo que arriba.
// `fingerprint` (opcional) fija la AGRUPACIÓN de la issue en Sentry. Sin él,
// Sentry agrupa por el texto del mensaje, así que un mensaje con un número
// dentro —«no se pudieron entregar 3 aviso(s)»— abre una issue NUEVA por cada
// número: 1, 2, 3… El ruido no es el volumen de eventos, es el de issues, y una
// issue nueva vuelve a disparar la alerta de «new issue». Con un fingerprint
// estable, todas caen en la misma y el número queda donde tiene que estar: en el
// contador de eventos y en los `extra`. Lo pidió la segunda revisión de Rosi.
export async function avisar(
  funcion: string,
  mensaje: string,
  extra?: Record<string, unknown>,
  fingerprint?: string[],
): Promise<void> {
  Sentry.withScope((scope) => {
    scope.setTag('edge_function', funcion)
    if (extra) scope.setExtras(extra)
    if (fingerprint && fingerprint.length > 0) scope.setFingerprint(fingerprint)
    Sentry.captureMessage(mensaje, 'error')
  })
  await Sentry.flush(2000)
}

export function conSentry(funcion: string, handler: Handler): Handler {
  Sentry.setTag('edge_function', funcion)
  return async (req) => {
    try {
      return await handler(req)
    } catch (err) {
      Sentry.captureException(err)
      await Sentry.flush(2000)
      console.error(`[${funcion}] error no controlado:`, err)
      return new Response(
        JSON.stringify({ ok: false, status: 500, error: 'error_interno: fallo no controlado' }),
        { status: 500, headers: { 'content-type': 'application/json' } },
      )
    }
  }
}
