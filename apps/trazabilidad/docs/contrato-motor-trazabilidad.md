# Contrato JSON del motor de trazabilidad (T21/T22/T23/T79)

| | |
|---|---|
| **Migración** | `supabase/migrations/20260707140000_motor_trazabilidad.sql` |
| **Normativa** | `docs/resolucion-trazabilidad.md` (T03, APROBADO) — este doc solo describe la FORMA de la salida |
| **Suite** | `supabase/tests/motor.sql` (T24: casos §8 + tenant + anti-hueco + inversa) |
| **Seguridad** | Todas las funciones son `STABLE`, `SECURITY INVOKER` (el RLS del llamante acota el tenant) y de solo lectura. `EXECUTE` para `authenticated` y `service_role`. |

## `lote_vigente(ingrediente_id uuid, fecha date) → jsonb` (T21)

```jsonc
{"resultado": "lote", "lote": {LOTE}}          // exactamente 1 vigente
{"resultado": "sin_lote"}                       // 0 vigentes
{"resultado": "ambiguo", "candidatos": [{LOTE}, ...]}  // ≥ 2 (relevo intradía)
```

`{LOTE}` = `{tipo:"lote", lote_id, n_lote, caducidad, fecha_apertura, fecha_agotamiento, ingrediente_id, ingrediente, recepcion}`.

`recepcion` = `{recepcion_id, fecha, proveedor}` — **desde la migración 022**: de dónde vino el lote y cuándo entró. `fecha` y `proveedor` son nullables de verdad (la cabecera de una recepción admite ambos vacíos) y se devuelven como `null` explícito, nunca rellenados. Antes de la 022 el dato solo lo emitía `trazabilidad_lote` componiéndolo aparte; ahora lo trae `fn_lote_json`, así que **todo** `{LOTE}` lo lleva: el árbol de producción, el informe del día y el snapshot fijado. Ojo al aplicarla: cambia la forma del payload de `fn_informe_payload` y por tanto su hash, así que los días ya fijados marcarían divergencia.

Vigencia = `fecha_apertura ≤ D ∧ (fecha_agotamiento ∈ {null, ≥ D})`, sobre filas no corregidas. Jamás lee `estado`.

## `bom_expandido(receta_id uuid) → jsonb` (T22)

Array plano de la **cabeza de cadena** de la receta (sigue `corregida_por` hasta el final). No resuelve lotes ni valida nada.

```jsonc
[{"linea_id", "nivel": 1|2, "intermedia_id": null|uuid,   // uuid = a qué intermedia pertenece la línea de nivel 2
  "ingrediente_id", "ingrediente", "subreceta_id", "subreceta",
  "cantidad", "unidad", "linea_ilegal": false}, ...]
```

`linea_ilegal=true` solo en el caso defensivo (intermedia dentro de intermedia, imposible por BD).

## `trazabilidad_produccion(produccion_id uuid) → jsonb` (T23)

Devuelve `null` si la producción no existe o el RLS no la deja ver. Si la producción fue corregida, resuelve la **cabeza** de su cadena.

```jsonc
{
  "produccion": {"id", "producto_id", "producto", "fecha", "lote_interno", "cantidad"},
  "arbol":
    {"tipo": "faltante", "motivo": "sin_receta"}                       // motivo 1, sin hijos
  | {"tipo": "faltante", "motivo": "receta_no_validada", "receta_id", "receta"}  // motivo 2, sin expansión
  | {"tipo": "receta", "receta_id", "receta", "hijos": [NODO, ...]},   // cabeza de cadena validada
  "huecos": [{"motivo", "ingrediente_id"?, "receta_id"?, "candidatos"?}, ...]  // agregado plano (ambos niveles)
}
```

`NODO` (hijos de la receta, en orden de línea):

- **Hoja resuelta**: `{LOTE} + {origen: "override"|"por_defecto", fuera_de_vigencia?: true, cantidad?, unidad?}`.
  `fuera_de_vigencia` es la anotación no bloqueante de T03 §4.3 paso 1.
- **Hueco directo**: `{tipo:"faltante", motivo:"sin_lote"|"requiere_override"|"linea_sin_resolver", ingrediente_id?, ingrediente?, candidatos?: [{LOTE},...], cantidad?, unidad?}`.
- **Intermedia resuelta**: `{tipo:"elaboracion", receta_id, receta, elaboracion_id, fecha, lote_interno, cantidad?, unidad?, hijos:[...]}` — sus hijos son los `elaboracion_lotes` congelados: `{LOTE} + {origen:"elaboracion"}` o `{tipo:"faltante", motivo:"sin_lote", heredado:true, ...}` (§6.3).
- **Intermedia sin elaboración**: `{tipo:"faltante", motivo:"sin_elaboracion", receta_id, receta, ...}`.

El motivo 7 (`produccion_sin_registrar`) **no** lo emite el motor: es de `informe_dia` (T31), leyendo `cierres_dia.lineas_pendientes`.

## `trazabilidad_lote(texto) → jsonb` (T79)

```jsonc
{"resultados": [
  {"tipo": "produccion",     "detalle": <salida de trazabilidad_produccion>},      // lote interno exacto (case-insensitive)
  {"tipo": "elaboracion",    "detalle": {"elaboracion_id","receta","fecha","lote_interno","lotes":[...]}},
  {"tipo": "lote_proveedor", "detalle": {LOTE} + {
      "recepcion": {"recepcion_id","fecha","proveedor"},   // desde la 022 ya viene en {LOTE}; se compone igual y coincide

      "elaboraciones": [{"elaboracion_id","receta","fecha","lote_interno"}, ...],
      "producciones": [{"produccion_id","producto","fecha","lote_interno",
                        "via":"directo"|"intermedia", "origen":"por_defecto"|"override"|"elaboracion"}, ...]}}
]}
```

- Lote de proveedor: matching **parcial e insensible a formato** (se comparan solo alfanuméricos, sin mayúsculas/guiones/espacios: `"h 102"` encuentra `H-102`).
- `producciones` se calcula **re-ejecutando el motor** sobre las candidatas y comprobando que el lote aparece en el árbol: una sola fuente de reglas, cero divergencia directa/inversa.
- Sin resultados → `{"resultados": []}` — vacío honesto, nunca error.

## Decisiones de implementación (dentro del margen de T03)

- **Cabeza de cadena**: helpers `fn_receta_cabeza/fn_receta_familia/fn_lote_cabeza` con cota de 64 saltos (defensa ante ciclos que los triggers hacen imposibles).
- La **elaboración aplicable** se busca en toda la *familia* de versiones de la receta intermedia (una elaboración pudo registrarse contra una versión luego corregida).
- Los overrides cuya invariante de unicidad estuviera rota (≥ 2 activos) devuelven `requiere_override` con los overrides como candidatos (T03 §4.5: defensa, nunca elección).
- El orden de los hijos es el orden de creación de las líneas de la receta; el de candidatos, por `fecha_apertura`.
