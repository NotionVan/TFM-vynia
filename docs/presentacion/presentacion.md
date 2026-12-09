---
marp: true
lang: es
theme: default
paginate: true
size: 16:9
style: |
  section { font-family: "Helvetica Neue", Arial, sans-serif; background: #f6f1ea; color: #1b1c39; padding: 40px 70px 84px; font-size: 24px; }
  h1 { color: #1b1c39; font-size: 1.75em; margin-bottom: 0.4em; }
  h2 { color: #4f6867; }
  strong { color: #4f6867; }
  code { background: #e6dccf; }
  table { font-size: 0.78em; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; }
  .caja { background: #fff; border: 1px solid #d9cdbd; border-radius: 10px; padding: 12px 18px; }
  footer { color: #7a7a7a; font-size: 0.6em; bottom: 24px; }
footer: "TFM · Máster en Desarrollo con IA · BIG School"
---

<!-- _paginate: false -->

# Plataforma de gestión y trazabilidad para un obrador artesano

## Una foto y una confirmación: dos aplicaciones construidas con IA como socio de desarrollo

Trabajo de Fin de Máster · Máster en Desarrollo con IA · BIG School

Repositorio: `NotionVan/TFM-vynia`

---

# 1. El problema: tres papeles y una persona con las manos ocupadas

Un obrador pequeño vive de **tres papeles** que se llevaban a mano o en herramientas dispersas:

- **El encargo del cliente**, que llega por WhatsApp (texto, audio, captura).
- **La hoja de producción** del día: qué hornear y cuánto.
- **El cuaderno de trazabilidad** que exige sanidad: ingredientes, lotes, temperaturas.

> Quien amasa no puede teclear formularios. Cualquier flujo de más de **una foto y una confirmación** no se usa.

Además, el obrador es **100 % sin gluten**: un error de trazabilidad no es un fallo de papeleo, es un riesgo para el cliente.

---

# 2. La solución: dos aplicaciones que se hablan

<div class="cols">
<div class="caja">

### Gestión de pedidos
Encargos, estados, producción diaria, seguimiento público por teléfono y un **bot de Telegram** que entiende texto, voz y capturas.

</div>
<div class="caja">

### Trazabilidad
Albaranes por foto, recetas desde PDF, lotes, cierre del día e **informe inmutable** para inspección.

</div>
</div>

El bot de pedidos recibe la **foto del albarán** o de la **hoja de cierre** y la envía a la API de trazabilidad. La trazabilidad **lee la producción** de los pedidos mediante un adaptador desacoplado.

**Regla de oro:** la IA extrae y propone; **una persona confirma** antes de guardar nada.

---

# 3. Demo: el recorrido en el obrador

| Paso | Qué hace la persona | Qué hace el sistema |
|---|---|---|
| 1 | Reenvía al bot la **captura de WhatsApp** de un encargo | Visión de Claude lee productos, fecha y teléfono |
| 2 | Pulsa **botones** si falta algo (producto, cantidad, fecha) | Una pregunta cada vez, sin teclear |
| 3 | Pulsa «Confirmar» | Crea el pedido y **verifica** que los productos quedaron enlazados |
| 4 | Manda la **foto de un albarán** | Extracción, borrador persistente, cola de revisión |
| 5 | Al cerrar, foto de la **hoja de fin de jornada** | Cierre en borrador → confirmación → informe del día |

<small>Ejemplos con personas y proveedores ficticios.</small>

---

# 4. Arquitectura

```
 Persona ─► Bot Telegram ─┐                    ┌─► Claude (visión y lenguaje)
 Cliente ─► Seguimiento ──┼─► API de pedidos ──┤
 Web pedidos (React) ─────┘   (serverless)     └─► Notion (pedidos, clientes)
                                  │
                       albarán / hoja de cierre
                                  ▼
                   Edge Functions (Supabase, Deno) ─► Claude
                                  │
                                  ▼
                    Postgres + RLS (multi-tenant) ◄── Web de trazabilidad
                                  ▲                      (React + TS)
              Adaptador ProductionSource ◄── lee producción de los pedidos
```

Contratos explícitos entre piezas: el bot es **cliente** de la API de trazabilidad con su clave, nunca con la clave de servicio.

---

# 5. Stack

| Capa | Pedidos | Trazabilidad |
|---|---|---|
| Frontend | React 19, Vite 6 | React 19, TypeScript, Vite |
| Backend | Funciones serverless (Vercel) | Edge Functions en Deno |
| Datos | Notion como base operativa | Postgres con RLS multi-tenant |
| Identidad | Supabase Auth (enlace mágico) | Supabase Auth |
| IA | Claude (visión y lenguaje), Groq Whisper (voz) | Claude (visión) |
| Calidad | Vitest + Testing Library, CI, Sentry | `node:test`, tests SQL, CI, Sentry |

Decisión deliberada: **sin librerías de más**. Un stack sencillo que una persona sola puede mantener.

---

# 6. Uso de IA en el desarrollo: el método

Claude Code como **programador de pareja**, bajo un método explícito:

1. **Especificación previa** de cada cambio: qué se construye y qué cuenta como terminado.
2. **Pruebas antes de dar nada por hecho**: cada corrección lleva su test de regresión.
3. **Mutaciones**: se rompe el código a propósito para comprobar que el test se pone en rojo.
4. **Revisión adversarial** de seguridad por un segundo agente en los cambios sensibles.
5. **Registro** de incidentes y decisiones: lo que se aprende no se queda en el chat.

El humano **decide y valida**; la IA prepara, ejecuta y propone.

---

# 7. La IA nunca guarda sin confirmación humana

<div class="cols">
<div class="caja">

### En el producto
- Extracción → **borrador persistente** en base de datos (confirmable pasadas 24 h).
- Dato ilegible = **«ilegible»**, jamás inventado.
- Registros de cumplimiento **inmutables**: las correcciones pasan por una función con autor, motivo y valores anteriores.

</div>
<div class="caja">

### En el desarrollo
- Un agente no se da la razón a sí mismo: **otro agente revisa**.
- Un test que no falla ante el bug que dice vigilar **no es un test**.
- Lo que un subagente afirma es una **hipótesis** hasta verificarlo.

</div>
</div>

---

# 8. Calidad: cifras reales

| Medida | Resultado |
|---|---|
| Pruebas de la app de pedidos (Vitest) | **1.664** en 110 ficheros, todas en verde |
| Pruebas de la web de trazabilidad (`node:test`) | **102**, todas en verde |
| Pruebas del adaptador de sincronización | **6**, todas en verde |
| Migraciones SQL con RLS en todas las tablas | **51** |
| Tests SQL de RLS e inmutabilidad | Incluidos en el repositorio |
| Análisis de secretos (`gitleaks`) | **0 hallazgos** |

Además: CI en GitHub Actions en cada cambio (pruebas, build, tipos y `npm audit` en pedidos), errores a Sentry y copia nocturna de las bases de datos. En la copia pública, el CI no usa secretos.

---

# 9. Fiabilidad: que un fallo no pase en silencio

- **Heartbeat** diario: si el mensaje de «todo bien» no llega, el sistema está roto.
- **Verificación diferida** de los productos de un pedido y aviso si algo no quedó enlazado.
- **Reconciliación nocturna** de registros huérfanos, con casos ambiguos señalados en vez de reparados al azar.
- **Idempotencia**: reenviar la misma foto no duplica el borrador.
- **Escritura por persona**: estar en el grupo del bot permite consultar, no escribir.

> Un resultado que parece correcto puede estar vacío por dentro: por eso se mide el efecto, no el aviso de éxito.

---

# 10. Seguridad y datos

- **Multi-tenant** desde la primera migración: `tenant_id` y política RLS en todas las tablas.
- Secretos fuera del repositorio; **claves distintas** por función (el bot nunca usa la clave de servicio).
- Rutas públicas con **límite de peticiones**; el seguimiento no expone identificadores internos.
- Revisión adversarial con hallazgos reales corregidos antes de publicar.
- Este repositorio es una **copia limpia**: datos de clientes, proveedores y credenciales sustituidos por ficticios.

---

# 11. Retos y aprendizajes

- **La IA se equivoca con aplomo**: las fechas relativas («para el viernes») se calculan en código, no en el modelo.
- **Preguntar bien vale más que adivinar**: botones en lugar de teclear, y una pregunta cada vez.
- **Los datos externos cambian sin avisar** (una propiedad que deja de llegar por API): cada lectura crítica lleva alternativa y alarma.
- **Medir antes de optimizar**: varias mejoras se descartaron al medir que no aportaban.
- **El mayor riesgo no es técnico**: es que una decisión dicha de pasada no llegue a quedar escrita.

---

# 12. Próximos pasos y conclusiones

- Publicar la **demo** con datos sintéticos (URL en el README cuando esté disponible).
- Firmar los enlaces ocultos del bot para cerrar la confianza en el borrador.
- Retención y poda de las métricas del bot.
- Informe semanal automático sobre dónde se atasca el flujo de pedidos.
- Probar el modelo multi-tenant con un segundo obrador.

**Conclusión:** dos aplicaciones en uso real, y una IA que multiplica la velocidad **si hay método**: especificar, probar, revisar y registrar. El diseño parte de la persona con las manos ocupadas.

---

<!-- _paginate: false -->

# Gracias

Código, documentación y diapositivas en el repositorio:
**`github.com/NotionVan/TFM-vynia`**

Trabajo de Fin de Máster · Máster en Desarrollo con IA · BIG School
