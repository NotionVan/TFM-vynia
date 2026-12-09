# Corregir una receta ya validada (migración 031)

**Origen (21-sep-2026).** Elena abre la receta validada «banana bread con chocolate sin huevo y sin lactosa» y no puede cambiar nada: el Rendimiento aparece vacío y bloqueado. La receta se validó sin rendimiento —la columna se añadió en la 012 y `validar_receta` no exigía nada más que una línea—, y desde entonces toda receta validada es de solo lectura. La única salida era «Duplicar receta…», que pide otro nombre.

## Decisión: versión nueva, no «eliminar y revalidar»

Se pidió un proceso que permita modificar la receta «aunque sea necesario eliminarla y volver a validarla». Se implementa el **camino diseñado desde la 001** (`corregir_receta_validada`, T03 §6.5, esquema-001 §2.3/§5/D24): una **versión nueva** enlazada con `corrige_a`. Hace lo que se quería —cambiar y revalidar— sin destruir nada. Borrar no es viable:

| Lo que cuelga de una receta validada | Por qué borrarla lo rompe |
|---|---|
| `recetas` | El trigger `fn_recetas_endurecidas` prohíbe el `DELETE` (restricción #2: registros de compliance). |
| `producciones.receta_id` | La producción congela la receta al confirmar el cierre; FK sin `ON DELETE`, y la fila es inmutable. |
| `producto_mapeos.receta_id` | El mapeo activo del producto; solo se activa/desactiva, jamás se borra. |
| `elaboraciones.receta_id` | Las elaboraciones de una intermedia se registran contra la versión. |
| `informes_generados` | Snapshots append-only del papel del inspector: llevan el árbol expandido de esa receta. |
| `audit_log` | Historial de quién validó y cuándo. |

Y desactivarla (`activa = false`) tampoco sirve: el trigger `trg_receta_retirada` (021) apaga sus mapeos y los productos vuelven a «sin receta».

## Cómo funciona

Dos pasos, como el alta de una receta (borrador → validada):

1. **`corregir_receta_validada(receta, motivo)`** abre un **borrador** copia de la validada (líneas incluidas) con `corrige_a` y el motivo. **La validada sigue vigente**: ningún cierre, informe ni mapeo cambia. Si la validada no tenía rendimiento y su PDF sí lo traía, el borrador lo trae **propuesto** (Elena lo comprueba). Idempotente: si ya hay una corrección abierta, devuelve esa.
2. **`validar_receta(borrador)`** —la de siempre—, si el borrador es una corrección, hace en **una transacción**: marca la vieja `corregida_por`, valida la nueva, y **repunta los mapeos** producto→receta a la versión nueva. Devuelve un informe de impacto.

Cancelar = «Cancelar corrección» (`descartar_receta_borrador`): la validada queda exactamente como estaba.

### Qué pasa con cada cosa

| | Efecto |
|---|---|
| Nombre / slug | Una sola vigente. Los índices únicos de nombre y slug no cuentan el borrador de una corrección (coexiste con su original hasta el swap). Como mucho una corrección abierta por receta. |
| Mapeo producto→receta | Se desactiva el de la vieja y se crea el de la nueva (el par jamás se edita, T03 §4.6). Los **cierres futuros** congelan la versión nueva. |
| `producciones` de días pasados | **No se tocan** (`receta_id` sigue en la versión de entonces). |
| **Vista viva de un día pasado NO fijado** | ⚠ El motor sigue la cadena hasta la cabeza (T03 §6.5): ese día pasa a expandir la receta **nueva**. Es el comportamiento diseñado para *corregir errores*. Si lo que cambia son ingredientes de una receta con producción reciente, **fijar antes el informe de esos días**. |
| Informes fijados | No se tocan (append-only). El día muestra el badge de divergencia («difiere del fijado»). |
| Intermedias | Corregir una intermedia no obliga a tocar las finales que la usan: el motor resuelve su cabeza. Las copias nuevas de una final apuntan ya a la cabeza. |

La pantalla avisa de todo esto al validar la corrección (cuántas producciones y días fijados quedan afectados).

## «Asegurar que la validación se ha completado bien»

`validar_receta` **no bloquea** por falta de rendimiento (es texto informativo, ningún cálculo lo usa en F1; bloquear pararía a Elena). Ahora:

- La web **pregunta antes de validar** si falta el rendimiento o hay líneas sin cantidad («¿Validar igualmente?»).
- La RPC devuelve `avisos: ['sin_rendimiento','lineas_sin_cantidad']` para que quede dicho.
- Consulta de solo lectura para contar/listar lo que ya está validado con huecos: `supabase/consultas/recetas-validadas-con-huecos.sql`.

## Aplicar a producción (a mano — mergear NO aplica migraciones)

⚠ **La migración debe estar aplicada ANTES de que se despliegue la web nueva** (merge a `main` = deploy). Con la web nueva y sin la migración, «Corregir receta…» falla con «function not found» (el resto de la pantalla funciona). Con la migración y la web vieja no pasa nada: la respuesta de `validar_receta` solo gana claves.

1. Supabase → proyecto **`trazabilidad`** (`xxxxxxxxxxxxxxxxxxxx`; no el proyecto llamado «Vynia») → SQL Editor.
2. Pegar el contenido de `supabase/migrations/20260921180000_corregir_receta_validada.sql` y ejecutar. Supabase enseñará su aviso de «destructive operations» por los dos `DROP INDEX`: se recrean en la misma migración (son los índices únicos de nombre y slug de `recetas`, cambiados de predicado).
3. Registrar la migración (el SQL Editor no lo hace):
   ```sql
   insert into supabase_migrations.schema_migrations (version, name)
   values ('20260921180000', 'corregir_receta_validada');
   ```
4. Comprobar: `select version, name from supabase_migrations.schema_migrations order by version desc limit 3;` y `select proname from pg_proc where proname = 'corregir_receta_validada';` (1 fila).
5. Mergear el PR.

### Riesgo sobre la BD de Vynia

Bajo, y aditivo: no escribe ni mueve datos. (a) Dos índices únicos se recrean con un predicado **más estrecho** → no puede fallar por datos existentes; en una tabla de decenas de filas es instantáneo. (b) Un índice único nuevo sobre `corrige_a`: hoy es `null` en todas las filas. (c) `validar_receta` se sustituye: para un borrador normal se comporta igual (mismas comprobaciones y errores) y solo añade claves a su respuesta. (d) Función nueva con `revoke … from public, anon` y `grant … to authenticated, service_role`.

Retroceso: `drop function public.corregir_receta_validada(uuid,text,public.canal_captura);`, volver a ejecutar la definición de `validar_receta` de la 012, y recrear los índices con su predicado de la 017 (`where corregida_por is null and activa`) y borrar `recetas_una_correccion_abierta`. Solo es limpio mientras no se haya validado ninguna corrección; después, la versión vieja queda marcada `corregida_por` y eso es histórico de compliance, no se deshace.

## Uso paso a paso (caso del banana bread)

1. **Recetas** → en «Validadas» pulsar «banana bread con chocolate sin huevo y sin lactosa».
2. Pulsar **«Corregir receta…»** y escribir el motivo (p. ej. «faltaba el rendimiento»). Se abre una copia en «En revisión» con la marca «corrección de la validada».
3. Rellenar **Rendimiento** (y lo que falte: cantidades, ingredientes). Si el PDF traía el rendimiento, ya viene propuesto: comprobarlo.
4. **Guardar cambios** si se quiere ir parando; después **«Validar corrección»**. Sale el aviso de huecos si aún falta algo.
5. Listo: la nueva versión es la vigente, el producto asignado pasa a usarla, la anterior queda en el histórico. Si se arrepiente: **«Cancelar corrección»**.

## Qué se probó y qué no

Probado **ejecutando**: la suite SQL entera (los 19 ficheros de `run.sh`, con el nuevo; 331 comprobaciones, 0 fallos) contra un Postgres 14 local con las migraciones aplicadas en orden desde cero (`supabase/tests/corregir_receta_validada.sql`: 39 comprobaciones, incluidas inmutabilidad de la vieja, swap de mapeos, motor, divergencia del informe fijado, aislamiento de dos obradores y `anon`); `tsc` y `vite build` de la web. **No probado**: la pantalla contra Supabase real (no hay Supabase local sin Docker en el entorno de la sesión) ni la migración sobre la BD de Vynia. Quedan por hacer a mano en el preview de Vercel (con las variables de un obrador de prueba) los pasos 1–5 de arriba.
