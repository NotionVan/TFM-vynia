// ============================================================
// Edge Function: avisar-correccion (038)
//
// Vacía la cola `avisos_correccion` mandando cada aviso al panel de Javi, que
// lo empuja a su Telegram. Orden de Javi del 17-oct-2026: *«quiero un aviso por
// Telegram de cada corrección (quién, qué, motivo, valor viejo y nuevo), por el
// canal de avisos que ya existe»*.
//
//   POST /functions/v1/avisar-correccion
//   Authorization: Bearer <JWT de la sesión>      → barre el obrador de quien llama
//   {}                                           (sin cuerpo: no hace falta)
//
//   POST /functions/v1/avisar-correccion
//   x-avisos-cron-secret: <AVISOS_CRON_SECRET>    → vía de SERVICIO (pg_cron)
//   {}                                           (sin cuerpo, y NO se lee)
//
// Dos vías y ninguna más. `x-trz-api-key` (la del bot) NO se acepta: **el bot no
// corrige nada** (`grep corregir_` sobre su repo: cero), así que sería una vía de
// autenticación sin un solo llamante.
//
// La vía de servicio la añadió la segunda revisión de Rosi, que señaló que el
// «límite conocido» de más abajo no tenía arreglo sin ella: la función solo
// aceptaba JWT de sesión, así que un cron no podía llamarla y el último aviso de
// una tanda se quedaba esperando a la siguiente corrección. Lo que puede hacer
// quien tenga ese secreto, dicho entero: **entregar avisos que ya están en la
// cola y marcarlos**. No acepta `tenant_id` ni ningún otro parámetro (barre lo
// que haya pendiente), no elige destino (lo fija el panel) y no puede crear un
// aviso. Es un secreto DEDICADO y no el `service_role` a propósito: con el
// service_role se puede hacer cualquier cosa en la base.
//
// Devuelve { ok, enviados, fallidos, pendientes, estado } en la vía web (contrato
// intacto) y { ok, via, obradores, enviados, fallidos, por_obrador } en la de
// servicio.
//
// ---------- POR QUÉ EL PANEL Y NO TELEGRAM DIRECTAMENTE ----------
// `POST <PANEL_AVISOS_URL>` con la cabecera `x-panel-token` es el canal de
// avisos que YA existe y que ya usan las rutinas del cerebro. Lo importante de
// ese endpoint, y la razón de elegirlo: **el destino NO viaja en el cuerpo**.
// El panel manda siempre a `TELEGRAM_ALLOWED_CHAT_ID`, que es el chat privado
// de Javi — así que esto no puede acabar escribiendo a nadie más, ni por un bug
// ni por un token filtrado. Un `sendMessage` propio de Telegram sí llevaría el
// `chat_id` en el cuerpo. Se descartó el grupo «Vynia — Alertas» del bot de
// pedidos por lo contrario: ahí está Elena, y el encargo dice solo a Javi.
//
// ---------- DEGRADACIÓN CON GRACIA, QUE AQUÍ ES EL REQUISITO ----------
// La corrección YA ESTÁ ESCRITA cuando esta función corre. Así que nada de lo
// que pase aquí puede deshacerla ni hacerla fallar:
//   · sin secretos configurados → no-op, `200` con `estado: 'sin_configurar'` y
//     un aviso a Sentry (un canal de avisos mudo es exactamente INC-005);
//   · el panel no responde, responde mal o tarda → el aviso se queda SIN
//     marcar y se reintentará en el próximo barrido, con su `ultimo_error`
//     guardado y su aviso en Sentry;
//   · esta función devuelve 500 → la web ni se enterará: la llama
//     fire-and-forget.
// Lo que NUNCA hace: dar un aviso por enviado sin haberlo enviado. La marca se
// pone después del `200` del panel, no antes.
//
// ---------- LOS DOS DISPAROS, Y QUÉ FALTA PARA EL SEGUNDO ----------
// 1) La WEB, tras cada corrección. Vacía TODA la cola del obrador y no solo el
//    aviso recién creado, así el siguiente disparo recoge lo que se quedó atrás.
// 2) Un CRON, por la vía de servicio. Cubre el hueco que dejaba el disparo de la
//    web: si una corrección es la última que se hace y su disparo falla, su aviso
//    se quedaba pendiente hasta la siguiente corrección —en la tabla, sin
//    perderse, y en Sentry, pero sin salir solo—. Ahora lo recoge el cron.
//
// ⚠ EL CRON NO ESTÁ PROGRAMADO, y no es un olvido: darlo de alta es tocar
// producción y lo hace Javi. Lo que hace falta, con su procedimiento exacto
// (`pg_cron` + `pg_net` + Vault, las tres ya instaladas en el proyecto — medido,
// no supuesto), está en `docs/contrato-avisos-correccion.md` §«El cron». Mientras
// no exista, la vía de servicio no la usa nadie y la función se comporta igual
// que antes: sin `AVISOS_CRON_SECRET` dado de alta, `secretoValido` devuelve
// false y solo vale el JWT.
// ============================================================

import { createClient } from 'npm:@supabase/supabase-js@2'
import { conSentry, avisar } from '../_shared/sentry.ts'
import { conCors } from '../_shared/cors.ts'
import { type Aviso, barrerCola, claveFallidos, esFalloDelCanal, FINGERPRINT_FALLIDOS, leerCola, MIN_LONGITUD_SECRETO, repartoPresupuesto, secretoValido, tenantsPendientes, unaVezPorInstancia, urlPanelValida } from './logica.ts'

// 10 y no 20: la reserva de la cola (5 min) tiene que superar el peor barrido, y
// 20 × 8 s = 160 s no cabía ni en el límite de la plataforma (plan free: 150 s de
// wall clock y 150 s de request idle timeout → 504). La cadena de márgenes está
// escrita en la cabecera de `srv_avisos_correccion_pendientes` (038).
const TOPE_POR_LLAMADA = 10
const TIMEOUT_PANEL_MS = 8000
// Techo DURO del barrido. El tope de arriba acota el caso esperable (10 × 8 s =
// 80 s); esto lo garantiza aunque el panel vaya lento o alguien suba el tope. Se
// queda por debajo de los 150 s del worker a propósito: así el que corta es un
// número nuestro —con su log y su respuesta— y no la plataforma matando el
// proceso a mitad y dejando avisos reservados sin marcar.
const PRESUPUESTO_BARRIDO_MS = 100_000
// Tope de la RPC que marca la entrega. Es un `UPDATE` de una fila por su clave
// primaria: si tarda más que esto, la base tiene un problema y lo que importa es
// no quedarse colgado DENTRO de la ventana de reserva (ver `marcar`, abajo).
const TIMEOUT_MARCAR_MS = 10_000
// Vía de servicio (pg_cron). Cabecera PROPIA y no `Authorization`: así no se
// puede confundir con un JWT ni acabar en un log que recorte `Bearer …`.
const CABECERA_CRON = 'x-avisos-cron-secret'
// Obradores por pasada del cron. Hoy hay 2 (vynia y demo) y solo uno genera
// correcciones, así que 5 sobra; lo que no entre entra en la pasada siguiente.
const TOPE_TENANTS_POR_PASADA = 5
// Desde cuántos intentos fallidos un aviso se considera «insistente» y se dice
// en Sentry. NO es un tope: nada se abandona (la RPC usa backoff). Lo aplica
// ella; aquí se pasa para que el valor viva del lado que decide la política.
const AVISAR_DESDE_INTENTOS = 5

// Estado de INSTANCIA (no global): evita repetir en Sentry lo que ya se dijo.
// Ver `unaVezPorInstancia` en logica.ts, que explica el límite.
const dichos = unaVezPorInstancia()

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}
function jsonError(mensaje: string, status = 400): Response {
  return json({ ok: false, status, error: mensaje }, status)
}


Deno.serve(conCors(conSentry('avisar-correccion', async (req) => {
  if (req.method !== 'POST') return jsonError('metodo_invalido: usa POST', 405)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  // 1) ¿quién llama? Dos vías, y la de servicio NO acepta parámetros (ver abajo).
  const authHeader = req.headers.get('authorization')
  const secretoCron = Deno.env.get('AVISOS_CRON_SECRET')
  const esServicio = await secretoValido(req.headers.get(CABECERA_CRON), secretoCron)

  // Un secreto DEMASIADO CORTO se trata como no configurado (`secretoValido`,
  // 3.ª revisión), y eso deja la vía de servicio cerrada. Callarlo sería
  // INC-005 otra vez por el otro lado: Javi daría de alta el secreto, montaría
  // el cron, y el cron devolvería 401 para siempre sin que nada dijera por qué.
  // Así que se dice, una vez por instancia, y con la LONGITUD como único dato
  // —nunca el valor: de un secreto se mide el tamaño, no se mira el contenido.
  if (secretoCron && secretoCron.length < MIN_LONGITUD_SECRETO) {
    const clave = 'secreto_cron_corto'
    if (!dichos.yaDicho(clave)) {
      dichos.marcarDicho(clave)
      await avisar(
        'avisar-correccion',
        `AVISOS_CRON_SECRET está dado de alta pero tiene menos de ${MIN_LONGITUD_SECRETO} caracteres: la vía de servicio NO se abre y el cron responderá 401. Regenéralo con openssl rand -hex 32.`,
        { longitud: secretoCron.length, minimo: MIN_LONGITUD_SECRETO },
        ['avisar-correccion', 'secreto-cron-corto'],
      )
    }
  }

  let tenants: string[] = []
  if (esServicio) {
    // ---------- VÍA DE SERVICIO (pg_cron) ----------
    // Lo que puede hacer quien tenga el secreto, dicho entero: entregar los
    // avisos que YA están en la cola y marcarlos. No acepta `tenant_id`, ni
    // destino, ni cuerpo —el cuerpo no se lee en ningún momento—; el destino lo
    // decide el panel (`TELEGRAM_ALLOWED_CHAT_ID`), no esta función. No puede
    // crear avisos (eso solo pasa dentro de la transacción de una corrección) ni
    // escribir en ninguna otra tabla.
    // ⚠ Lo que SÍ devuelve, dicho con precisión porque la primera versión de
    // este comentario decía «ni leer datos de obradores» y no era exacto (lo
    // afinó la revisión): la respuesta lleva **los UUID de los obradores con
    // cola pendiente** y, de cada uno, sus contadores (`pendientes`,
    // `insistentes`, `en_vuelo`) y su estado. Nunca el `titulo` ni las `lineas`
    // de un aviso, o sea nunca contenido de una corrección. Es un censo de
    // obradores, no sus datos.
    // Es un secreto DEDICADO y no el `service_role`: con el service_role se
    // puede hacer cualquier cosa en la base, y esto solo necesita poder barrer.
    //
    // ⚠ LÍMITE de esta consulta, que importa cuando haya más obradores: 500
    // filas sin `order`, así que el orden es indefinido. Si un obrador acumulara
    // más de 500 avisos pendientes, podría llenar la ventana y los demás no
    // aparecerían — o sea inanición, justo lo contrario del «un obrador nuevo
    // entra solo» de arriba. Hoy es inalcanzable (2 obradores, y solo uno genera
    // correcciones), y cerrarlo del todo pide una `srv_` que devuelva los tenants
    // DISTINTOS con cola. Queda escrito en vez de prometido.
    const { data: filas, error: errT } = await supabase
      .from('avisos_correccion').select('tenant_id').is('enviado_en', null).limit(500)
    if (errT) return jsonError(`cola_no_legible: ${errT.message}`, 500)
    tenants = tenantsPendientes(filas, TOPE_TENANTS_POR_PASADA)
    if (tenants.length === 0) {
      return json({ ok: true, via: 'servicio', obradores: 0, enviados: 0, fallidos: 0, estado: 'nada_pendiente' })
    }
  } else {
    // ---------- VÍA WEB (la de siempre) ----------
    if (!authHeader?.startsWith('Bearer ')) {
      return jsonError('sin_sesion: falta el JWT de la sesión (o el secreto de servicio)', 401)
    }
    // ¿de qué obrador es quien llama? Del JWT, NUNCA del cuerpo: aceptar un
    // `tenant_id` de quien llama convertiría esto en un barrido de la cola de
    // cualquier obrador. Mismo patrón que el flujo web de `extraer-documento`.
    const anon = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!)
    const { data: userData, error: errUser } = await anon.auth.getUser(authHeader.slice(7))
    if (errUser || !userData?.user) return jsonError('sin_sesion: sesión no válida', 401)
    const { data: perfil } = await supabase
      .from('perfiles').select('tenant_id').eq('user_id', userData.user.id).eq('activo', true).single()
    if (!perfil) return jsonError('sin_perfil: el usuario no tiene perfil activo en ningún obrador', 401)
    tenants = [perfil.tenant_id as string]
  }

  // ---------- Un obrador ----------
  // Extraído a su propia función por la vía de servicio: el cron barre VARIOS
  // obradores en una pasada y la web solo el de quien llama. La lógica es la
  // misma para los dos, así que es la misma función.
  async function barrerObrador(tenantId: string, presupuestoMs: number) {
    // 2) los secretos del canal. Si faltan, NO se rompe nada: se dice y se avisa.
    const panelUrl = Deno.env.get('PANEL_AVISOS_URL')
    const panelToken = Deno.env.get('PANEL_AVISOS_TOKEN')
    // `https:` obligatorio. La URL es un secreto que pone Javi, así que esto no
    // es SSRF (no viene de quien llama) — pero un `http://` por error mandaría el
    // `x-panel-token` en claro, y eso sí es barato de evitar. Se trata como
    // «sin configurar» a propósito: el mismo camino que no rompe la corrección.
    const urlValida = urlPanelValida(panelUrl)
    if (!panelUrl || !panelToken || !urlValida) {
      // Un canal de avisos sin configurar que calla es indistinguible de uno que
      // funciona y no tenía nada que decir (INC-005), así que esto SÍ va a Sentry
      // — pero UNA VEZ por instancia, no en cada corrección. Lo pidió la revisión
      // de Rosi: con los secretos sin dar de alta, una tarde de correcciones eran
      // decenas de eventos idénticos. Las siguientes quedan en el log de la
      // función, que es donde mirará quien esté depurando esto.
      const clave = `sin_configurar:${tenantId}`
      const detalle = {
        tenant_id: tenantId,
        tiene_url: Boolean(panelUrl),
        url_https: urlValida,
        tiene_token: Boolean(panelToken),
      }
      if (!dichos.yaDicho(clave)) {
        dichos.marcarDicho(clave)
        await avisar('avisar-correccion', 'avisos de corrección sin configurar: PANEL_AVISOS_URL (https) / PANEL_AVISOS_TOKEN', detalle)
      } else {
        console.log(JSON.stringify({ event: 'avisos_correccion.sin_configurar', ...detalle }))
      }
      return { ok: true, enviados: 0, fallidos: 0, estado: 'sin_configurar' as const, corte: true }
    }

    // 3) la cola. RESERVA, no solo lee: la RPC escribe `reclamado_en`, así que
    //    dos barridos simultáneos se reparten los avisos en vez de mandar los
    //    mismos dos veces (038, tras la revisión de Rosi).
    const { data: cola, error: errCola } = await supabase.rpc('srv_avisos_correccion_pendientes', {
      p_tenant: tenantId,
      p_limite: TOPE_POR_LLAMADA,
      p_avisar_desde_intentos: AVISAR_DESDE_INTENTOS,
    })
    if (errCola) {
      // ⚠ Este `return` era un `500` antes del refactor a `barrerObrador`, y al
      // convertirlo en un resultado del bucle pasó a salir con **200 y sin un
      // solo rastro**: ni log, ni Sentry. Lo cazó la revisión de
      // `calidad-seguridad` ejecutándolo contra un PostgREST que contesta lo que
      // contesta cuando la RPC no existe (`PGRST202`), que es exactamente el
      // escenario de «038 mergeada y sin aplicar» — el de la 018.
      // Era el peor silencio posible: la web llama fire-and-forget, así que el
      // `500` era el único sitio donde constaba; y por la vía de servicio, peor,
      // porque `pg_net` no mira el status y el contrato dice que un `200`
      // significa que funciona.
      // Ahora: a Sentry (es INC-005 de libro) y la respuesta recupera su `500`.
      await avisar('avisar-correccion', 'no se pudo leer la cola de avisos de corrección', {
        tenant_id: tenantId, error: errCola.message,
      }, ['avisar-correccion', 'cola-no-legible'])
      return { ok: false, enviados: 0, fallidos: 0, estado: 'cola_no_legible' as const, error: errCola.message, httpStatus: 500 }
    }
    const { avisos, insistentes, en_vuelo, avisar_desde_intentos, forma_rara } = leerCola(cola)

    // La RPC devolvió algo que no se reconoce. Tratarlo como «cola vacía» en
    // silencio sería el peor fallo posible: la cola se llenaría para siempre y
    // nadie se enteraría. Así que se dice (una vez por instancia, por no repetir).
    if (forma_rara) {
      const clave = `forma_rara:${tenantId}`
      if (!dichos.yaDicho(clave)) {
        dichos.marcarDicho(clave)
        await avisar('avisar-correccion', 'srv_avisos_correccion_pendientes devolvió una forma que no reconozco; la cola se está tratando como vacía', {
          tenant_id: tenantId, claves: Object.keys((cola ?? {}) as Record<string, unknown>).slice(0, 10),
        })
      }
    }

    // Los que insisten en fallar. NO están abandonados —con el backoff nada se
    // abandona— pero que lleven tantos intentos es información de Javi, no ruido.
    if (insistentes > 0) {
      const clave = `insistentes:${tenantId}:${insistentes}`
      if (!dichos.yaDicho(clave)) {
        dichos.marcarDicho(clave)
        await avisar('avisar-correccion', `${insistentes} aviso(s) de corrección llevan ${avisar_desde_intentos}+ intentos fallidos y siguen sin salir`, {
          tenant_id: tenantId, insistentes, avisar_desde_intentos,
        })
      }
    }

    if (avisos.length === 0) {
      // ⚠ «Sin candidatos» no es «nada pendiente»: puede ser que otro barrido los
      // tenga reservados, o que estén esperando su backoff. Decir
      // `nada_pendiente` con 18 avisos sin entregar en la tabla es la misma clase
      // de silencio que persigue todo este diseño (lo señaló la revisión).
      return {
        ok: true, enviados: 0, fallidos: 0, insistentes, en_vuelo,
        estado: en_vuelo > 0 ? 'reservados_en_vuelo' : 'nada_pendiente',
      }
    }

    // 4) el barrido. La decisión de qué para y qué no vive en `logica.ts`, que es
    //    donde se puede probar sin red (el CI solo le hacía `deno check`).
    const { enviados, fallidos, canalCaido, yaMarcados, sinIntentar, cortadoPorTiempo } = await barrerCola(avisos as Aviso[], {
      presupuestoMs,
      entregar: async (aviso) => {
        try {
          const res = await fetch(panelUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-panel-token': panelToken },
            body: JSON.stringify({ titulo: aviso.titulo, lineas: aviso.lineas }),
            signal: AbortSignal.timeout(TIMEOUT_PANEL_MS),
          })
          if (res.ok) return { detalle: null, canalCaido: false }
          // ⚠ El CUERPO del panel no se guarda en la BD, y es a propósito: iría a
          // `avisos_correccion.ultimo_error`, que `authenticated` (o sea Elena)
          // puede leer bajo RLS. La versión anterior guardaba 200 caracteres
          // descansando en que el panel «sanea el token antes de devolver texto»
          // — una promesa de OTRO repo. Ahora en la BD queda solo el status.
          // El cuerpo va al LOG de la función (`console.log`), no a Sentry: la
          // versión anterior de este comentario decía «al extra de Sentry» y era
          // falso —lo cazó la segunda revisión de Rosi leyendo las dos líneas de
          // abajo—. Se deja en el log a propósito: es superficie de Javi igual
          // (Dashboard → Functions → Logs), no gasta cuota de Sentry por cada
          // respuesta rara del panel, y el diagnóstico no depende de nadie.
          const txt = await res.text().catch(() => '')
          if (txt) {
            console.log(JSON.stringify({
              event: 'avisos_correccion.respuesta_panel', status: res.status, cuerpo: txt.slice(0, 200),
            }))
          }
          // 5xx y 401/403/407/429 = el canal (token rotado, proxy, ritmo); el
          // resto de 4xx = el problema es de ESTE aviso. Ver `esFalloDelCanal`.
          return { detalle: `HTTP ${res.status}`, canalCaido: esFalloDelCanal(res.status) }
        } catch (err) {
          // timeout o red: no hay nada que ganar insistiendo
          return {
            detalle: err instanceof Error ? `${err.name}: ${err.message}` : 'fallo de red',
            canalCaido: true,
          }
        }
      },
      marcar: async (aviso, ok, detalle) => {
        // ⚠ El `abortSignal` NO es decoración. `entregar` tenía su timeout y
        // esto no, así que el «techo duro» que promete el presupuesto no se
        // sostenía: la revisión de `calidad-seguridad` lo midió con un `marcar`
        // que se arrastra 250 s y el barrido se fue a 258 s — con dos así se
        // pasa de los 300 s de la reserva, y entonces otro barrido re-reserva lo
        // que este tiene en la mano y a Javi le suena dos veces, que es lo único
        // que la reserva existe para evitar. Hoy lo tapa la plataforma (150 s de
        // wall clock en plan free); el día que esto pase a un plan de pago
        // (400 s), el que sostiene el margen es este número.
        const { data, error } = await supabase
          .rpc('srv_marcar_aviso_correccion', {
            p_aviso_id: aviso.id,
            p_tenant: tenantId,
            p_ok: ok,
            p_error: detalle,
          })
          .abortSignal(AbortSignal.timeout(TIMEOUT_MARCAR_MS))
        return { marcado: (data ?? null) as boolean | null, error: error?.message ?? null }
      },
      avisarSentry: (mensaje, extra) => avisar('avisar-correccion', mensaje, { tenant_id: tenantId, ...extra }),
      log: (linea) => console.log(JSON.stringify(linea)),
    })

    if (fallidos.length > 0) {
      // Dos cosas distintas, las dos de la segunda revisión de Rosi:
      //  · `fingerprint` FIJO → una sola issue en Sentry. Antes el número iba en
      //    el mensaje, así que «…entregar 1 aviso(s)» y «…entregar 3 aviso(s)»
      //    eran issues distintas, cada una con su alerta de «new issue».
      //  · dedupe por INSTANCIA con la causa dentro de la clave → un canal roto
      //    no manda un evento por barrido (una tarde de correcciones serían
      //    decenas idénticos), pero un fallo NUEVO sí grita: si cambia el status
      //    o el motivo, la clave cambia y vuelve a salir. Callarse del todo sería
      //    INC-005; repetirse es gastar cuota sin añadir información.
      const clave = claveFallidos(tenantId, canalCaido, fallidos)
      const detalle = {
        tenant_id: tenantId,
        enviados,
        canal_caido: canalCaido,
        fallidos: fallidos.slice(0, 5),
        total_fallidos: fallidos.length,
        sin_intentar: sinIntentar,
        cortado_por_tiempo: cortadoPorTiempo,
      }
      if (!dichos.yaDicho(clave)) {
        dichos.marcarDicho(clave)
        await avisar(
          'avisar-correccion',
          `no se pudieron entregar ${fallidos.length} aviso(s) de corrección`,
          detalle,
          FINGERPRINT_FALLIDOS,
        )
      } else {
        console.log(JSON.stringify({ event: 'avisos_correccion.fallidos_repetidos', ...detalle }))
      }
    }

    console.log(JSON.stringify({
      event: 'avisos_correccion.barrido', tenant_id: tenantId,
      pendientes: avisos.length, enviados, fallidos: fallidos.length,
      ya_marcados: yaMarcados, insistentes, en_vuelo, canal_caido: canalCaido,
      sin_intentar: sinIntentar, cortado_por_tiempo: cortadoPorTiempo,
    }))

    // `ok` exige además que no haya quedado nada sin intentar: un barrido que
    // entrega 3 de 10 y responde `ok: true` deja a quien lo llama creyendo que la
    // cola está vacía. No es un fallo (los demás siguen en la cola), y por eso el
    // estado lo dice con su propio nombre en vez de mentir en una dirección o en
    // la otra.
    return {
      ok: fallidos.length === 0 && sinIntentar === 0,
      enviados,
      fallidos: fallidos.length,
      pendientes: avisos.length,
      sin_intentar: sinIntentar,
      insistentes,
      estado: fallidos.length > 0
        ? (canalCaido ? 'canal_caido' : 'con_fallos')
        : (cortadoPorTiempo ? 'cortado_por_tiempo' : 'entregados'),
      // Un canal caído no tiene arreglo pasando al obrador siguiente: es el mismo
      // panel para todos. Por eso el barrido del cron se para aquí.
      corte: canalCaido || cortadoPorTiempo,
    }
  }

  // ---------- El barrido ----------
  // El presupuesto es de la PASADA, no de cada obrador: con 5 obradores y uno
  // por uno a 100 s cada uno, la pasada se iría a 500 s y la plataforma mataría
  // el worker a los 150 s (plan free) justo después de reservar avisos del
  // último obrador sin llegar a entregarlos. Así que cada obrador recibe lo que
  // QUEDA del presupuesto común.
  // Y si lo que queda no da ni para un envío, el bucle para ANTES de llamar:
  // `barrerObrador` lo primero que hace es reservar la cola, así que entrar con
  // el tiempo agotado sería reservar avisos para no entregarlos —y dejarlos
  // bloqueados sus 5 minutos—. Eso es peor que no haber entrado.
  const t0Pasada = Date.now()
  const porObrador: Record<string, unknown> = {}
  let enviadosTotal = 0
  let fallidosTotal = 0
  let todoOk = true
  let obradoresSinTocar = 0
  for (const t of tenants) {
    const { queda, entra } = repartoPresupuesto(
      Date.now() - t0Pasada, PRESUPUESTO_BARRIDO_MS, TIMEOUT_PANEL_MS)
    if (!entra) {
      obradoresSinTocar = tenants.length - Object.keys(porObrador).length
      console.log(JSON.stringify({
        event: 'avisos_correccion.pasada_sin_tiempo',
        obradores_sin_tocar: obradoresSinTocar, ms: Date.now() - t0Pasada,
      }))
      break
    }
    const r = await barrerObrador(t, queda)
    porObrador[t] = r
    enviadosTotal += r.enviados
    fallidosTotal += r.fallidos
    if (!r.ok) todoOk = false
    // Si el canal está caído, el tiempo se agotó o no hay secretos, seguir con
    // el obrador siguiente solo gastaría tiempo del worker: el panel es el mismo
    // para todos. Lo que quede se queda en la cola, que es donde tiene que estar.
    if ('corte' in r && r.corte) {
      obradoresSinTocar = tenants.length - Object.keys(porObrador).length
      break
    }
  }

  if (!esServicio) {
    // La web espera la forma de siempre (un solo obrador): no se le cambia el
    // contrato por esto. `dispararAvisoCorreccion` la llama fire-and-forget y no
    // lee la respuesta, pero el contrato no se rompe porque nadie lo esté mirando.
    const suyo = porObrador[tenants[0]]
    // Hoy es inalcanzable (el primer obrador siempre entra: `queda` arranca en el
    // presupuesto entero), pero depende de que `PRESUPUESTO_BARRIDO_MS` sea mayor
    // que `TIMEOUT_PANEL_MS`. Si alguien cambia una de las dos constantes, esto
    // devolvería `undefined` como cuerpo —un `200` con la palabra «undefined»— y
    // nadie se enteraría. Un error explícito cuesta tres líneas.
    if (!suyo) return jsonError('sin_barrido: el presupuesto del barrido no daba ni para un envío', 500)
    // `httpStatus` solo lo trae el camino que de verdad es un error del servidor
    // (la cola ilegible). Sin esto la web recibía un `200` por un fallo que antes
    // del refactor era un `500`: ver el comentario de `cola_no_legible`.
    const { httpStatus, ...cuerpo } = suyo as Record<string, unknown>
    return json(cuerpo, typeof httpStatus === 'number' ? httpStatus : 200)
  }
  // Si NINGÚN obrador se pudo leer, la pasada entera falló: no se responde 200.
  // (Si solo falló alguno, se sigue respondiendo 200 con su estado dentro: los
  // demás sí se barrieron, y `ok: false` ya lo dice.)
  const barridos = Object.values(porObrador) as Record<string, unknown>[]
  const ningunoLegible = barridos.length > 0 && barridos.every((r) => r.estado === 'cola_no_legible')
  return json({
    ok: todoOk && obradoresSinTocar === 0,
    via: 'servicio',
    obradores: Object.keys(porObrador).length,
    obradores_pendientes: tenants.length,
    obradores_sin_tocar: obradoresSinTocar,
    enviados: enviadosTotal,
    fallidos: fallidosTotal,
    por_obrador: porObrador,
  }, ningunoLegible ? 500 : 200)
})))
