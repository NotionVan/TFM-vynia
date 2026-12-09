// ============================================================
// CORS para las Edge Functions que llama la web (navegador).
//
// Un `fetch` desde traza.example.com con `Authorization` y `content-type: json` hace antes una
// petición previa `OPTIONS`. Sin respuesta CORS el navegador aborta y la función NO llega a
// ejecutarse (ni deja rastro en sus logs). El bot (Telegram, servidor a servidor) no la hace,
// y por eso una prueba con `curl` pasa mientras la web falla: la subida de foto desde la web
// (21-sep-2026) salió con este hueco.
//
// Uso, por FUERA de conSentry para que hasta el 500 de Sentry lleve las cabeceras:
//   Deno.serve(conCors(conSentry('nombre-funcion', async (req) => { ... })))
//
// Origen `*`: estas funciones autentican por cabecera (JWT o x-trz-api-key), no por cookie,
// así que un origen ajeno no gana nada que no tenga ya con la clave. Es el patrón de la
// documentación de Supabase y evita listar cada preview de Vercel.
// ============================================================

type Handler = (req: Request) => Response | Promise<Response>

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-trz-api-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
}

export function conCors(handler: Handler): Handler {
  return async (req) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    const res = await handler(req)
    const headers = new Headers(res.headers)
    for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  }
}
