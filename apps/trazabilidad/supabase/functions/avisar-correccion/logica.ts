// ============================================================
// Lógica del barrido de avisos, SIN red y SIN Deno.serve.
//
// Vive aparte de `index.ts` por un motivo que la revisión de Rosi dejó claro:
// mientras todo estuviera dentro del `Deno.serve`, el CI solo podía hacerle
// `deno check` —comprobar que los tipos cuadran— y eso no prueba ni una
// decisión. Aquí dentro está lo que de verdad hay que probar: que un 5xx para
// el barrido, que un 4xx NO lo para, que un aviso ya marcado por otra
// instancia no se cuenta como enviado dos veces, y que el canal sin configurar
// solo grita UNA vez.
//
// Regla de este fichero: nada de `fetch`, nada de `Deno.env`, nada de
// `createClient`. Todo entra por `deps`. Es lo que lo hace testeable sin
// credenciales y sin levantar nada.
// ============================================================

export type Aviso = { id: string; titulo: string; lineas: string[]; intentos: number }

/** Lo que devuelve `srv_avisos_correccion_pendientes` (038, tras la revisión). */
export type Cola = {
  avisos: Aviso[]
  /** Cuántos llevan ya muchos intentos fallidos. NO están abandonados: insisten. */
  insistentes: number
  /** Cuántos tiene reservados otro barrido ahora mismo. */
  en_vuelo: number
  avisar_desde_intentos: number
  /** true si la respuesta no tenía la forma esperada (se trató como vacía). */
  forma_rara: boolean
}

/**
 * `PANEL_AVISOS_URL` tiene que ser `https:`. La URL es un secreto que pone
 * Javi, así que esto no es SSRF (no viene de quien llama) — pero un `http://`
 * por error mandaría el `x-panel-token` en claro, y eso sí es barato de evitar.
 */
export function urlPanelValida(url: string | undefined | null): boolean {
  if (!url) return false
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Reparto del presupuesto de una pasada entre varios obradores.
 *
 * El presupuesto es de la PASADA, no de cada obrador: con 5 obradores a 100 s
 * cada uno la pasada se iría a 500 s, y en plan free la plataforma mata el
 * worker a los 150 s — justo después de que el último obrador haya RESERVADO
 * avisos que ya no va a entregar, dejándolos bloqueados su ventana de reserva.
 *
 * `entra` es false cuando lo que queda no da ni para un envío (`minimoMs`): el
 * barrido de un obrador empieza reservando, así que entrar con el tiempo
 * agotado es peor que no entrar.
 */
export function repartoPresupuesto(
  transcurridoMs: number,
  presupuestoMs: number,
  minimoMs: number,
): { queda: number; entra: boolean } {
  const queda = presupuestoMs - transcurridoMs
  return { queda, entra: queda >= minimoMs }
}

/**
 * Longitud mínima del secreto de servicio para que la vía se abra.
 *
 * 32 caracteres porque es lo que da el `openssl rand -hex 32` que manda el
 * procedimiento (64 caracteres hex, o sea el doble), así que el secreto bueno
 * pasa de sobra y el mínimo no es un número inventado: es el suelo por debajo
 * del cual lo que hay NO puede ser lo que el procedimiento pedía.
 */
export const MIN_LONGITUD_SECRETO = 32

/**
 * Compara dos secretos SIN que el tiempo delate el contenido.
 *
 * Por qué por hash y no carácter a carácter: comparar las cadenas tal cual
 * filtra la LONGITUD (y, con un `===` de JS, el prefijo), así que con suficientes
 * intentos se puede ir adivinando. Comparando los SHA-256 —32 bytes siempre, pase
 * lo que pase— el tiempo no depende ni de la longitud ni del contenido del
 * secreto. Es la técnica estándar (hash + comparación con XOR acumulado); no se
 * usa `crypto.subtle.timingSafeEqual` porque no existe en Deno ni se añade una
 * dependencia por esto.
 *
 * Devuelve false si falta cualquiera de los dos: un secreto sin configurar no
 * puede «coincidir» con nada, y menos con una cabecera vacía.
 *
 * ⚠ Y devuelve false si el secreto CONFIGURADO tiene menos de
 * `MIN_LONGITUD_SECRETO` caracteres: un secreto corto se trata como no
 * configurado, o sea la vía de servicio NO se abre (3.ª revisión de Rosi,
 * 17-oct-2026). El motivo: la comparación en tiempo constante protege de que
 * el tiempo delate el contenido, pero no protege de un secreto que se pueda
 * adivinar a la primera — un `AVISOS_CRON_SECRET=test` o `=1234` puesto en un
 * descuido abriría a cualquiera la vía que entrega avisos y marca la cola.
 * Fail-closed a propósito: ante un secreto así, el único comportamiento seguro
 * es el de antes de darlo de alta (solo JWT de sesión), que no rompe nada.
 * El corte se mira sobre `esperado`, nunca sobre `recibido`, así que no
 * introduce ningún canal lateral nuevo: el tiempo sigue sin depender de lo que
 * manda quien llama.
 */
export async function secretoValido(
  recibido: string | null | undefined,
  esperado: string | undefined,
): Promise<boolean> {
  if (!recibido || !esperado) return false
  if (esperado.length < MIN_LONGITUD_SECRETO) return false
  const sha = async (v: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))
  const [a, b] = await Promise.all([sha(recibido), sha(esperado)])
  let dif = a.length ^ b.length
  for (let i = 0; i < a.length; i++) dif |= a[i] ^ b[i]
  return dif === 0
}

/**
 * Obradores a barrer en una pasada del cron, a partir de lo que haya pendiente.
 *
 * La vía de servicio NO acepta `tenant_id` de quien llama, y no es manía: si lo
 * aceptara, el secreto del cron pasaría a poder barrer la cola de CUALQUIER
 * obrador (y adelantar al Telegram de Javi avisos de otro). Sin parámetros, el
 * secreto solo habilita «entrega lo que esté pendiente», que es exactamente lo
 * que un cron necesita poder hacer — y un obrador nuevo entra solo, sin tocar el
 * cron.
 *
 * `tope` existe porque una pasada del cron también vive dentro del límite de la
 * plataforma: con muchos obradores, lo que no entre en esta pasada entra en la
 * siguiente (nada se pierde, la cola es la cola).
 */
export function tenantsPendientes(filas: unknown, tope = 5): string[] {
  if (!Array.isArray(filas)) return []
  const vistos: string[] = []
  for (const f of filas) {
    const id = (f as { tenant_id?: unknown })?.tenant_id
    if (typeof id !== 'string' || id === '') continue
    if (!vistos.includes(id)) vistos.push(id)
    if (vistos.length >= tope) break
  }
  return vistos
}

/**
 * Lee la respuesta de la RPC con tolerancia a la forma: si algún día volviera
 * a devolver un array pelado (la forma que tenía antes de la revisión), esto
 * sigue funcionando en vez de reventar con `undefined is not iterable`.
 */
export function leerCola(crudo: unknown): Cola {
  const vacia = { avisos: [] as Aviso[], insistentes: 0, en_vuelo: 0, avisar_desde_intentos: 0 }
  if (Array.isArray(crudo)) {
    return { ...vacia, avisos: crudo as Aviso[], forma_rara: false }
  }
  const o = (crudo ?? {}) as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' ? v : 0)
  // ⚠ `forma_rara` existe porque tragarse una respuesta desconocida como «cola
  // vacía» es el peor fallo posible aquí: si algún día se renombra la clave,
  // cada barrido diría «nada pendiente» PARA SIEMPRE, con la cola llenándose y
  // —peor— con las filas ya reservadas por la RPC. Cero señal. Lo señaló la
  // revisión de `calidad-seguridad`, y la primera versión de este fichero tenía
  // además un test que consagraba el silencio.
  const forma_rara = !Array.isArray(o.avisos)
  return {
    avisos: Array.isArray(o.avisos) ? (o.avisos as Aviso[]) : [],
    insistentes: num(o.insistentes),
    en_vuelo: num(o.en_vuelo),
    avisar_desde_intentos: num(o.avisar_desde_intentos),
    forma_rara,
  }
}

/**
 * Un 4xx es «el problema es de ESTE aviso»… salvo los que son del CANAL.
 *
 * La primera versión repartía solo por `>= 500`, y la revisión lo tumbó: un
 * token del panel rotado o mal contesta **401/403**, y eso es sistémico — con
 * el reparto viejo no paraba el barrido, así que los 20 avisos de la tanda se
 * comían un intento en una sola pasada. Un 400 por cambio de contrato del
 * cuerpo sigue contando como problema del aviso, porque no se puede distinguir
 * de un cuerpo concreto mal formado; de ése protege el backoff, no el `break`.
 */
export function esFalloDelCanal(status: number): boolean {
  return status >= 500 || status === 401 || status === 403 || status === 407 || status === 429
}

/** Resultado de intentar entregar UN aviso. */
export type Entrega = { detalle: string | null; canalCaido: boolean }

export type DepsBarrido = {
  /** Manda el aviso al panel. Nunca lanza: devuelve el desenlace. */
  entregar: (aviso: Aviso) => Promise<Entrega>
  /**
   * `srv_marcar_aviso_correccion`. `marcado=false` significa «otra instancia
   * se me adelantó», que NO es un error. `error` es un fallo de la propia RPC.
   */
  marcar: (aviso: Aviso, ok: boolean, detalle: string | null) => Promise<{ marcado: boolean | null; error: string | null }>
  avisarSentry: (mensaje: string, extra: Record<string, unknown>) => Promise<void>
  log: (linea: Record<string, unknown>) => void
  /**
   * Presupuesto de tiempo del barrido en ms. Si se agota, se PARA y los avisos
   * que queden se dejan en la cola (reservados, visibles en `en_vuelo`, y
   * recogidos por el siguiente barrido pasado su backoff).
   *
   * Por qué existe, y no basta con el tope de avisos: el tope acota el peor caso
   * ESPERABLE (10 × 8 s = 80 s), pero no lo GARANTIZA — basta un panel lento,
   * un `marcar` que se arrastre o que mañana alguien suba el tope. Lo que la
   * reserva de la cola (5 min) necesita para no duplicar avisos es un techo
   * duro: con esto, el barrido no puede pasar de `presupuesto + un timeout de
   * envío`, porque el reloj se mira ANTES de empezar cada aviso.
   * Sin él, el margen depende de la plataforma (en plan free el worker muere a
   * los 150 s); con él, de un número de este fichero.
   */
  presupuestoMs?: number
  /** Reloj inyectable. Solo para poder probar el presupuesto sin esperar. */
  ahora?: () => number
}

export type Resultado = {
  enviados: number
  fallidos: { id: string; detalle: string }[]
  canalCaido: boolean
  yaMarcados: number
  /**
   * Cuántos avisos no se llegaron a intentar y por qué. `sinIntentar > 0` no es
   * un fallo —se quedan en la cola— pero tiene que SALIR en la respuesta y en el
   * log: un barrido que entrega 3 de 10 y responde «ok» sin más es la clase de
   * silencio que persigue todo este diseño.
   */
  sinIntentar: number
  cortadoPorTiempo: boolean
}

/**
 * Uno a uno y en orden: son pocos y el canal acaba en Telegram, que tiene
 * límite de ritmo. Un `Promise.all` de 20 mensajes es pedir un 429.
 */
export async function barrerCola(avisos: Aviso[], deps: DepsBarrido): Promise<Resultado> {
  let enviados = 0
  let yaMarcados = 0
  let canalCaido = false
  let cortadoPorTiempo = false
  let intentados = 0
  const fallidos: { id: string; detalle: string }[] = []
  const ahora = deps.ahora ?? (() => Date.now())
  const t0 = ahora()
  const presupuesto = deps.presupuestoMs ?? Infinity

  for (const aviso of avisos) {
    // El reloj se mira ANTES de entregar, no después: así el presupuesto es un
    // techo de verdad (lo más que puede durar es presupuesto + un timeout de
    // envío) y nunca se empieza una entrega que ya se sabe que no cabe.
    if (ahora() - t0 >= presupuesto) {
      cortadoPorTiempo = true
      deps.log({
        event: 'aviso.presupuesto_agotado',
        ms: ahora() - t0,
        presupuesto_ms: presupuesto,
        sin_intentar: avisos.length - intentados,
      })
      break
    }
    intentados++
    const { detalle, canalCaido: caido } = await deps.entregar(aviso)
    if (caido) canalCaido = true

    // La marca va DESPUÉS del envío, nunca antes: así un fallo deja el aviso
    // pendiente en vez de darlo por entregado.
    const { marcado, error } = await deps.marcar(aviso, detalle === null, detalle)
    if (error) {
      // Dos casos MUY distintos, y hasta la segunda revisión de Rosi los dos
      // decían «aviso enviado pero no se pudo marcar… (puede duplicarse)»:
      //   · si el envío salió bien, eso es verdad y es lo importante (el próximo
      //     barrido lo repetirá: mejor duplicado que perdido);
      //   · si el envío había FALLADO, era mentira dos veces — no se envió, y no
      //     puede duplicarse. Lo que de verdad pasa ahí es que el intento no se
      //     ha contado, así que el aviso vuelve con su backoff sin avanzar: un
      //     canal roto podría reintentarse eternamente sin que el contador de
      //     `intentos` lo delatara en `insistentes`.
      // Quien lea la issue en Sentry a las 3 de la mañana necesita saber cuál de
      // los dos es.
      await deps.avisarSentry(
        detalle === null
          ? 'aviso enviado pero no se pudo marcar como entregado (puede duplicarse)'
          : 'aviso NO enviado y además no se pudo apuntar el intento fallido (el contador de intentos no avanza)',
        { aviso_id: aviso.id, error, envio: detalle === null ? 'ok' : detalle },
      )
    } else if (marcado === false && detalle === null) {
      // Otra instancia lo marcó entre medias. Con el reclamo de la 038 esto
      // debería ser rarísimo; si pasa, es la red contra el duplicado haciendo
      // su trabajo y NO cuenta como enviado por este barrido.
      yaMarcados++
      deps.log({ event: 'aviso.ya_marcado', aviso_id: aviso.id })
    }

    if (detalle === null) {
      if (marcado !== false) enviados++
    } else {
      fallidos.push({ id: aviso.id, detalle })
    }

    // Si el canal está caído, PARAR. Insistir con los 19 restantes serían 19
    // timeouts seguidos, con el riesgo de agotar el tiempo de ejecución y que
    // los últimos avisos ni lleguen a marcar su intento. Los pendientes se
    // quedan en la cola, que es exactamente donde tienen que estar. Un 4xx NO
    // para: ese es el problema de un aviso concreto y los demás pueden salir.
    if (canalCaido) break
  }

  return {
    enviados,
    fallidos,
    canalCaido,
    yaMarcados,
    sinIntentar: avisos.length - intentados,
    cortadoPorTiempo,
  }
}

/**
 * Fingerprint FIJO de la issue de «avisos no entregados».
 *
 * Sin él, Sentry agrupa por el texto del mensaje, y el mensaje lleva el número
 * de fallidos dentro: «…entregar 1 aviso(s)» y «…entregar 3 aviso(s)» abrían
 * issues DISTINTAS, cada una con su alerta de «new issue». No lleva el tenant a
 * propósito: hoy el panel manda todo al mismo Telegram de Javi, así que una sola
 * issue por «el canal de avisos no entrega» es lo que se quiere mirar.
 */
export const FINGERPRINT_FALLIDOS = ['avisar-correccion', 'avisos-no-entregados']

/**
 * Clave de dedupe del aviso de fallidos, que es lo que decide si se repite.
 *
 * Lleva la CAUSA dentro (los detalles distintos, ordenados) para que un canal
 * roto no mande un evento por barrido —una tarde de correcciones serían decenas
 * idénticos— pero un fallo NUEVO sí grite: si cambia el status o el motivo, la
 * clave cambia y vuelve a salir. Callarse del todo sería INC-005; repetirse es
 * gastar cuota sin añadir información.
 */
export function claveFallidos(
  tenantId: string,
  canalCaido: boolean,
  fallidos: { detalle: string }[],
): string {
  const causas = [...new Set(fallidos.map((f) => f.detalle))].sort().join('|')
  return `fallidos:${tenantId}:${canalCaido}:${causas}`
}

/**
 * Un aviso a Sentry que solo sale UNA VEZ por instancia de la función.
 *
 * Lo pide la revisión de Rosi: el canal sin configurar mandaba un evento a
 * Sentry en CADA corrección, así que el día que Javi se olvide de dar de alta
 * los secretos, una tarde de correcciones son decenas de eventos idénticos
 * gastando cuota. Pero callarse del todo es INC-005. El equilibrio: gritar la
 * primera vez y después dejarlo en el log.
 *
 * ⚠ LÍMITE, dicho y no escondido: «una vez» es por INSTANCIA del runtime, no
 * global. Si Deno recicla el aislado, el siguiente barrido vuelve a avisar. Un
 * contador global exigiría estado compartido (una tabla, un KV) y para esto no
 * lo vale: lo que se busca es que no sean cientos, no que sea exactamente uno.
 */
export function unaVezPorInstancia() {
  const dichos = new Set<string>()
  return {
    yaDicho: (clave: string) => dichos.has(clave),
    marcarDicho: (clave: string) => { dichos.add(clave) },
  }
}
