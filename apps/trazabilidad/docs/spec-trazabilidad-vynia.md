# Spec — Trazabilidad Vynia

> **Fuente:** sesión con Elena (5 jul 2026) + investigación. Guardado en el workspace el 2026-07-06.
> Este documento es la base del `CLAUDE.md` / spec del repo del producto.

**Objetivo:** sustituir la app de Nutrigestión por una plataforma propia de trazabilidad y registros APPCC. Se mantienen las 2 visitas presenciales anuales como revisión técnica externa. El inspector acepta todo en digital.

**Requisitos origen:** Trazabilidad de proveedores y producción en obrador

## Contexto de negocio y dominio (léelo primero, Claude)

### Qué es Vynia

- Obrador y tienda de pastelería/panadería **100% sin gluten** en una ciudad española. Producción propia diaria. Tres canales: venta directa en mostrador, encargos (pedidos), y venta B2B a cafeterías con producto envasado y lote en factura.
- Producto típico: bollitos, hogazas, chapatas, brownies, tartas. Temporada alta oct–ene (Navidad y roscones de Reyes).
- Todo el obrador es sin gluten con ingredientes certificados. No hay contaminación cruzada interna; el riesgo residual es recibir un lote de proveedor contaminado. Por eso importan los certificados sin gluten por ingrediente (con caducidad) y el check de etiquetado en recepción.

### Personas

- **Elena** — la obradora y usuaria principal. Perfil no técnico, trabaja con las manos ocupadas (harina, frío, prisa). Su interfaz es el **bot de Telegram**: foto, nota de voz o texto en lenguaje natural. Si un flujo requiere más de una foto y una confirmación, no lo usará.
- **Javi** — único desarrollador y mantenedor (NotionVan, consultoría IA + Notion para PYMEs). Usuario de la web de gestión.
- **la técnica externa** — técnica APPCC externa. Hace las 2 visitas presenciales anuales que se mantienen. Es quien resuelve dudas legales (etiquetado "descongelado", analítica de gluten).
- **Inspector de sanidad** — consumidor final del informe por día. Acepta todo en digital.
- **Nutrigestión** — la app APPCC de pago que este sistema sustituye. Sin permanencia.

### Ecosistema técnico existente (NO es este proyecto, pero conecta con él)

- **App de gestión de pedidos Vynia** (repo privado de la app de pedidos): React 19 + Vite 6 en Vercel, con **Notion como backend de datos** y su propio proyecto Supabase. Gestiona pedidos, clientes, producción diaria y caja (SumUp). Este proyecto de trazabilidad es un producto separado: Supabase nuevo + repo nuevo (ver Desarrollo).
- **Bot de Telegram `obrador_alertas_bot`** (grupo "Vynia — Alertas"): ya operativo en producción. Entiende texto, voz y fotos; **nada se escribe sin confirmación por botones**; envía resúmenes automáticos (07:00, cierre, backup 02:00, reconciliación 03:30); nunca escribe a clientes, solo prepara enlaces de WhatsApp. **El bot actúa como cliente de la nueva API de trazabilidad** — se le añade una connection string, no se duplica.
- **"NotionVan" / "sync producción"** en este spec = el sistema de gestión en Notion donde ya se registra la producción diaria (producto + cantidad + fecha). Es la fuente del sync de `producciones`. ⚠️ **CORREGIDO (preguntas a Elena, 6 jul 2026):** en Notion solo están los **pedidos**; la producción real diaria es mayor (venta de mostrador). La fuente primaria de `producciones` pasa a ser la **foto de la hoja de fin de jornada** (por producto: nº según pedidos + sobrante; la suma = producción del día). Notion queda como catálogo de productos y contraste de pedidos.
- Convención de deploy de la casa: `vercel --prod --yes` (el push a main no despliega).

### Vocabulario del dominio

- **Obrador**: taller de producción artesanal.
- **Albarán**: nota de entrega del proveedor. Trae producto, nº de lote y caducidad. Excepción: Mercadona da ticket sin lote → el lote va en la etiqueta física del producto (de ahí el flujo de doble foto).
- **Lote de proveedor** vs **lote interno de producción** (producto + fecha): son cosas distintas y ambos viven en el modelo.
- **Elaboración intermedia**: preparación propia (p. ej. una crema) hecha un día y usada otro en un producto final → BOM recursivo de dos niveles con lote interno propio.
- **APPCC**: plan de autocontrol sanitario. En Vynia los registros diarios son solo 4: temperatura de arcón congelador, vitrina y nevera + cloro del agua.
- **Trazabilidad inversa** (de un lote de ingrediente → qué productos y días afecta, para retiradas) vs **hacia delante** (de una producción → a qué cafetería se entregó, con factura).
- **Escandallo**: coste real por producto (precios de albarán × BOM). Está en backlog, NO en F1–F3.

### Restricciones de diseño no negociables

- Usuaria no técnica, captura móvil-primero vía Telegram, todo en español.
- Registros de compliance **inmutables** con audit trail (correcciones con histórico, nunca edición silenciosa). Retención 4–5 años.
- Multi-tenant desde la migración 001. Vynia = tenant fundador; la ambición es venderlo como producto NotionVan a otros obradores.
- Volumen bajo (un obrador, pocos registros/día) pero **cero tolerancia a fricción**. Optimizar para minutos de Elena, no para escala.

## Decisiones cerradas (sesión con Elena, 5 jul 2026)

- **Recetas:** existen todas en PDF, incluidas elaboraciones intermedias → pipeline de extracción (PDF → IA → BOM) con validación humana receta a receta.
- **BOM de dos niveles:** producto final → puede incluir elaboración intermedia → ingredientes. La trazabilidad debe resolver la cadena completa (chapata del martes → crema del lunes → lotes abiertos el lunes).
- **Regla de lote:** por defecto, cada ingrediente usa su lote abierto activo. Si un mismo día se agota un lote y se abre otro, Elena indica por el bot qué productos llevan cada lote (asignación manual por producción).
- **Recepción:** lote y caducidad vienen en el albarán, salvo compras en Mercadona. ⚠️ El ticket de Mercadona NO lleva lote: el lote está en la etiqueta del producto. Flujo: foto del ticket (compra) + foto de la etiqueta (lote y caducidad).
- **Registros APPCC actuales:** temperaturas de arcón congelador, vitrina y nevera + cloro del agua. Nada más.
- **Alérgenos:** fichas técnicas en PDF por ingrediente + comprobación de etiquetado en recepción. Se digitaliza como documento vinculado al ingrediente + check en el flujo de recepción.
- **Nutrigestión:** sin permanencia de contrato. Pendiente: confirmar si Elena puede exportar el histórico.
- **Venta B2B confirmada:** se vende a cafeterías. Hoy ya se registra cliente + lote, el producto va envasado con su lote y la factura indica lote y fecha de entrega. La app debe digitalizar este flujo (trazabilidad hacia delante) → entra en F2.
- **Analíticas de gluten:** descartadas por decisión de Elena — obrador 100% sin gluten, ingredientes certificados, sin contaminación cruzada. Recomendación registrada: valorar una analítica anual de verificación con la técnica externa como respaldo de la declaración "sin gluten" (Regl. 828/2014); el riesgo residual es un lote de proveedor contaminado, y la defensa es esta trazabilidad + certificados.
- **Congelación confirmada:** el dulce sobrante semanal se congela y se descongela el siguiente día de apertura. Ya se etiqueta en congelador con fecha de producción y lote, indicando que proviene de un lote anterior. La app digitaliza este flujo → entra en F2. ⚠️ Verificar con la técnica externa si la venta de producto descongelado exige la mención "descongelado" en el etiquetado (Anexo VI, Regl. 1169/2011).

## Decisiones cerradas (preguntas a Elena, 6 jul 2026)

- **Un solo lote abierto por ingrediente:** nunca hay dos paquetes del mismo ingrediente abiertos a la vez → la app puede exigirlo (no se abre lote sin agotar el anterior) y el motor de trazabilidad asume lote activo único por ingrediente y fecha.
- **Nunca se repite producto el mismo día:** una sola tanda por producto y día → el lote interno (producto + fecha) es unívoco y la BD puede exigir unicidad.
- **Mercadona, compra típica: 6–10 productos con lote** → el flujo del bot debe ser borrador persistente multi-foto (etiquetas en cualquier orden, cuando le venga bien) con UNA única confirmación final.
- **Correcciones de registros confirmados: Elena y Javi** — ambos pueden corregir, siempre con autor propio e histórico (nunca edición silenciosa). Las correcciones sencillas desde el bot; las complejas desde la web.
- **Producción diaria — CAMBIO DE FUENTE:** en Notion solo están los **pedidos**, no la producción completa. Elena enviará al final de la jornada **una foto de la hoja de producción** que ya usa (por producto: nº según pedidos + sobrante; la suma = producción del día) → extracción IA + una confirmación, igual que los albaranes. Notion pasa a ser catálogo de productos + contraste de pedidos. El **sobrante** llega gratis en la misma foto → se guarda desde F1 (alimenta congelación en F2 y mermas en F4, sin construir esas features ahora).
- **Albaranes siempre de una página** → una sola foto por albarán; sin soporte multipágina en F1 (la multi-foto queda solo para el caso Mercadona).

## Ampliación de requisitos (Javi, 6 jul 2026)

- **Ficha («parte») de alérgenos y composición por ingrediente:** de cada ingrediente debe poder verse su composición (la lista de ingredientes de su etiqueta) y sus alérgenos. Ejemplo: *leche sin lactosa → composición: leche, lactasa, vitaminas → no apta para alérgicos a la leche de vaca*.
  - **Datos (F1):** `ingredientes` gana `composicion` (texto), `alergenos` (multiselección de los 14 alérgenos UE del Regl. 1169/2011) y `nota_alergenos` (texto libre). Se rellenan desde la pantalla de catálogo; la nota "no apto para alérgicos a X" se deriva de los alérgenos marcados.
  - **Ficha imprimible + extracción automática desde la ficha técnica PDF (F3):** la «parte» presentable por ingrediente vive en la pantalla Documentos; la extracción con visión LLM de composición/alérgenos desde las fichas técnicas reutiliza el pipeline de albaranes/recetas, siempre con confirmación humana.
  - **Derivada natural (backlog, ya prevista):** alérgenos por PRODUCTO agregando los de sus ingredientes vía BOM — es la mitad del trabajo de la feature de etiquetado del producto final (Regl. 1169/2011) que ya está en el backlog.

## Ampliación de requisitos (Javi, 7 jul 2026)

- **Búsqueda por lote con trazabilidad inversa — REQUISITO DURO DE F1:** ante el inspector debe poderse buscar cualquier lote — nº de lote de **proveedor** o lote **interno de producción** — y ver de un vistazo qué recepciones, elaboraciones, producciones y días tocó (y en F2, a qué cafeterías se entregó). El informe por día responde "enséñame el día X"; esto responde "¿dónde está el lote Y?", que es la pregunta de una retirada. Sin esto no se cancela Nutrigestión. Implementación: consulta inversa del motor (T79) + buscador web con expansión e informes enlazados (T80); sin cambios de esquema. El modo inspección (F3) lo hereda en solo lectura.

## Arquitectura

| Pieza | Rol |
| --- | --- |
| Bot Telegram (existente) | Captura en obrador: fotos de albarán/ticket/etiqueta, abrir lote, asignar lote a producción, preguntas diarias de temperaturas y cloro |
| Web (React 19 + Vite, Vercel) | Gestión y consulta: revisión OCR, recetario, lotes, informes, modo inspección |
| Supabase | BD, auth, RLS. Registros inmutables con audit trail (correcciones con histórico, nunca edición silenciosa) |
| Notion (NotionVan) | Origen de la producción diaria y catálogo de productos (sync) |
| Visión LLM | Extracción de albaranes, tickets, etiquetas y PDFs de recetas. Siempre con confirmación humana antes de guardar |

## Modelo de datos (Supabase)

- `proveedores`
- `ingredientes` — vinculado a ficha técnica (PDF) y certificado sin gluten con caducidad + **composición** (lista de ingredientes según su etiqueta) y **alérgenos declarados** (multiselección de los 14 de la UE + nota libre, p. ej. «no apta para alérgicos a la leche de vaca») *(añadido 6 jul 2026)*
- `recepciones` — albarán o ticket: foto original, proveedor, fecha, estado de revisión, check etiquetado OK (alérgenos)
- `lotes` — ingrediente, nº lote, caducidad, recepción origen, fecha apertura, estado (cerrado / abierto / agotado)
- `recetas` + `receta_ingredientes` — BOM con referencia recursiva para elaboraciones intermedias
- `elaboraciones` — lotes internos de intermedias: fecha de elaboración + lotes de ingredientes usados
- `producciones` — producción diaria capturada por **foto de la hoja de fin de jornada** (por producto: nº según pedidos + sobrante; la suma = cantidad producida), con contraste vs pedidos de Notion + **lote interno propio** (producto + fecha) + campo `sobrante`. *(Corregido 6 jul 2026; antes: sync directo desde NotionVan.)*
- `entregas` — ventas B2B: cliente, fecha, lotes de producción entregados, nº factura (trazabilidad hacia delante)
- `congelaciones` — lote interno de producción, cantidad, fecha de congelación, fecha de descongelación. Regla: nunca recongelar (la app lo bloquea)
- `produccion_lotes` — asignación producción → lote cuando hay override manual (caso dos lotes el mismo día)
- `registros_appcc` — tipo (temperatura arcón / vitrina / nevera / cloro), valor, fecha-hora, autor
- `documentos` — certificados plagas, formación, fichas técnicas, con caducidad y recordatorios
- `incidencias` — no conformidades con acción correctiva
- `audit_log` — toda mutación registrada

## Flujos del bot

1. **Recepción:** foto albarán (o ticket + etiqueta Mercadona) → extracción IA → resumen para confirmar/corregir → alta de lotes. Incluye check "etiquetado sin gluten OK".
2. **Abrir lote:** "abro harina panificable" → marca lote activo (fecha apertura).
3. **Cambio de lote intradía:** "los bollitos de hoy llevan el lote X, las chapatas el Y" → escribe en `produccion_lotes`.
4. **Registro diario:** el bot pregunta cada mañana temperaturas (×3) y cloro. Alerta si no hay respuesta antes de una hora límite.
5. **Congelar / descongelar:** "congelo 6 bollitos del lote de hoy" / "descongelo los bollitos del día X" → escribe en `congelaciones` y genera la etiqueta de congelador (lote + fecha producción + fecha congelación).
6. **Cierre de producción del día** *(añadido 6 jul 2026)*: foto de la hoja de fin de jornada (por producto: pedidos + sobrante) → extracción IA → resumen con contraste vs pedidos de Notion (discrepancias marcadas, no bloqueantes) → una confirmación → alta de `producciones` del día con su lote interno y asignación de lotes por defecto. Si a la hora de cierre no ha llegado la foto, el bot lo recuerda.

## Pantallas web

1. **Dashboard** — lotes activos, caducidades próximas, recepciones pendientes de revisar, registros del día
2. **Recepciones** — cola de revisión OCR (extracción vs foto original), alta manual
3. **Lotes** — vista por ingrediente, estados, histórico
4. **Recetario** — editor BOM de dos niveles + validación de recetas extraídas de PDF
5. **Producción** — diario sync NotionVan + ajustes
6. **Informes** — por día (inspección) y por lote (trazabilidad inversa), export PDF
7. **Registros APPCC** — temperaturas y cloro, con gráfica y huecos visibles
8. **Documentos** — fichas técnicas, certificados, caducidades + **ficha por ingrediente** («parte» imprimible con composición y alérgenos; los datos se rellenan desde F1, la ficha se pule en F3)
9. **Modo inspección** — vista de solo lectura, limpia, para enseñar al inspector

## Fases

| Fase | Contenido | Criterio de salida |
| --- | --- | --- |
| **F1 — Trazabilidad (MVP)** | Recepción por foto + lotes + recetario cargado (pipeline PDF) + sync producción + informe por día + **búsqueda por lote (proveedor e interno) con trazabilidad inversa** *(añadida 7 jul 2026)* | Elena genera el informe de un día real sin ayuda, y Javi localiza cualquier lote y muestra qué producciones y días afecta |
| **F2 — Registros diarios** | Temperaturas + cloro vía bot, alertas de omisión, ~~trazabilidad inversa~~ *(movida a F1, 7 jul 2026)*, alertas caducidad, entregas B2B con lote (trazabilidad hacia delante), congelación/descongelación | 2 semanas de registros sin huecos |
| **F3 — Documental y pulido** | Fichas técnicas/certificados con caducidades, incidencias, modo inspección, PDF oficial | Simulacro de inspección completo |
| **Convivencia** | Nutrigestión + sistema propio en paralelo 1-2 meses desde F2 estable | Confianza de Elena + histórico exportado |
| **Cancelación** | Baja de la app. Mantener visitas presenciales | — |

## Desarrollo

- **Herramienta:** Claude Code con suscripción Max 20x. Este documento es la base del `CLAUDE.md` / spec del repo.
- **Repo y proyecto Supabase: DECIDIDO → proyecto Supabase nuevo + repo nuevo.** Vynia es el tenant nº 1 de un producto independiente, no un módulo de su app de pedidos. Justificación y análisis:

### Decisión: proyecto nuevo vs integrar en el Supabase existente

| Criterio | 🆕 Proyecto Supabase nuevo | ♻️ Integrar en el existente (app de pedidos) |
| --- | --- | --- |
| Velocidad F1 | Algo más lento: auth, env vars y proyecto desde cero | ✅ Más rápido: auth, cliente y bot ya conectados |
| Backups y restore | ✅ Independientes. Un restore de pedidos jamás toca registros sanitarios (que son inmutables y con retención de 4-5 años) | ❌ Restore a nivel de proyecto: recuperar pedidos revierte también la trazabilidad. Inaceptable para datos de compliance |
| Productización | ✅ Multi-tenant desde la primera migración. Vender a otro obrador = alta de tenant, sin tocar nada de Vynia | ❌ Extraerlo después = migrar datos de compliance de clientes en caliente. El refactor más caro posible |
| Seguridad / blast radius | ✅ Un fallo de RLS en pedidos no expone datos sanitarios de terceros (y viceversa) | ❌ Superficie compartida; RLS más enredado al mezclar dominios |
| Acoplamiento evolutivo | ✅ Ciclos de despliegue y migraciones independientes | ❌ Migraciones de trazabilidad conviven con la BD operativa en producción diaria |
| Coste | ⚠️ Free tier suficiente para MVP; si escala a producto, plan Pro propio (~25$/mes) que pagarían los tenants | ✅ Cero coste adicional |
| Auth | ⚠️ Elena tendrá dos logins (pedidos y trazabilidad) hasta unificar con SSO propio si algún día compensa | ✅ Un solo login |

**Por qué gana el proyecto nuevo:** los dos únicos puntos a favor de integrar son velocidad inicial y un login único — comodidades. En contra hay tres razones estructurales: backups/restore incompatibles entre datos operativos y datos de compliance, productización bloqueada, y blast radius compartido. Con la vista puesta en vender esto como producto NotionVan, la decisión es un proyecto propio con Vynia como tenant fundador.

**Implicaciones prácticas:**

- **Repo nuevo** (`trazabilidad` o similar) con su propio `CLAUDE.md`, CI/CD y versionado. Es un producto, se trata como tal.
- **Multi-tenant desde la migración 001:** columna `tenant_id` + RLS por tenant en todas las tablas. Vynia = tenant 1. Añadirlo después es rehacer todas las políticas.
- **El bot de Telegram existente actúa como cliente de la nueva API** (una connection string más en sus env vars). No se duplica el bot. Si el producto se vende, cada tenant tendrá su canal de captura propio.
- **La web de trazabilidad es una app nueva en Vercel**, no páginas dentro de la app de pedidos.
- **Sync con NotionVan (producción diaria) como adaptador aislado:** para Vynia lee de Notion; para futuros tenants será entrada manual o su propia integración. El core no debe asumir Notion.
- **Enfoque:** spec-driven. F1 se descompone en tareas antes de escribir código. Registros inmutables y audit trail se implementan desde la primera migración, no después.

## Backlog — lo que no estábamos viendo (investigación 5 jul 2026)

### ⚖️ Obligaciones legales a verificar

- **~~Trazabilidad hacia delante (art. 18, Regl. 178/2002)~~** → CONFIRMADA y movida a alcance F2 (ver Decisiones cerradas).
- **~~Verificación "sin gluten" (Regl. 828/2014)~~** → descartada por decisión de Elena (ver Decisiones cerradas). Queda como recomendación: analítica anual de verificación.
- **Etiquetado del producto final (Regl. 1169/2011):** si se envasa producto o se vende a terceros, la etiqueta debe llevar denominación, alérgenos, lote y fecha. Feature asociada: generación e impresión de etiquetas por lote de producción (con QR).
- **Lote de producción propio:** asignar identificador de lote interno a cada producción diaria (producto + fecha). Es lo que enlaza informe, etiqueta y retirada. 🚨 Entra en el modelo de datos de F1 — gratis ahora, caro después.
- **Temperatura en recepción de refrigerados:** las guías APPCC piden comprobar temperatura al recibir mercancía refrigerada. Es un campo más en el flujo de recepción que ya existe.
- **~~Congelación/descongelación~~** → CONFIRMADA y movida a alcance F2 (ver Decisiones cerradas). Pendiente solo la mención "descongelado" en etiquetado → consultar a la técnica externa.
- **Protocolo de retirada + simulacro anual:** el informe inverso ya lo cubre técnicamente; documentar el protocolo y ejecutar un simulacro de trazabilidad al año (los planes APPCC suelen exigirlo).

### 💰 Valor de negocio casi gratis (los datos ya estarán en la BD)

- **Escandallo / coste real por producto:** precios de albaranes × BOM = coste por unidad y margen real. Es la feature estrella de herramientas como Recipok; aquí sale sola.
- **Stock teórico y compra sugerida:** entradas (albaranes) − consumos (producción × BOM) = stock estimado + alertas de stock crítico.
- **Registro de mermas:** producto descartado/caducado con causa y responsable — afina el coste real y cierra la trazabilidad.

### 🛡️ Robustez (no repetir el error de depender de una app)

- **Export automático mensual:** snapshot PDF/CSV de todos los registros a Google Drive. Si la app cae, los registros existen igualmente ante una inspección.
- **Incidencias de frío** (corte de luz, avería de equipo): tipo específico en `incidencias` con decisión sobre el producto afectado.
- **Sondas de temperatura automáticas (opcional, F4):** sensores wifi (~30-50€/u) que registran solos y alertan de noche → elimina el registro manual diario.
- **Retención de histórico:** criterio conservador de 4-5 años.

> ✂️ **Disciplina de alcance:** de todo lo anterior, solo entra en F1-F3: (1) lote de producción propio en el modelo de datos, (2) campo de temperatura en recepción, (3) export mensual, (4) entregas B2B con lote en F2 — obligación legal confirmada. El resto es F4/backlog. Un MVP que intenta hacer escandallos y stock antes de tener la trazabilidad fina, no llega a septiembre.

## Pendientes

- [x] Elena: preguntar a Nutrigestión si se puede exportar el histórico de registros → **HECHO (7 jul 2026):** exportado COMPLETO vía Claude Chrome (solo lectura) y verificado: 86 ingredientes con alérgenos, 39 recetas, 219 entradas, 269 producciones, 965 registros diarios, 41 PDFs (planes APPCC + fichas técnicas reales). En `data/santa-food-historico/`. Pendiente menor: fecha de renovación (no está en la app; buscar en email/banco)
- [ ] Elena: confirmar con la técnica externa que las 2 visitas anuales se mantienen sin la suscripción a la app
- [x] Javi: decidir repo → DECIDIDO: proyecto Supabase nuevo + repo nuevo, multi-tenant desde el día 1 (ver sección Desarrollo)
- [ ] Javi: recopilar los PDFs de recetas, 5-10 albaranes reales variados y 3-5 fotos de hojas de fin de jornada (nueva fuente de producción) para probar la extracción
- [x] Elena: ¿se vende a otros establecimientos? → SÍ, a cafeterías. Trazabilidad hacia delante en alcance (F2)
- [x] Elena: ¿analíticas de gluten? → No se hacen; descartadas (obrador 100% sin gluten). Recomendación: valorar analítica anual con la técnica externa
- [x] Elena: ¿se congela producto propio? → SÍ, dulce sobrante semanal con etiquetado propio. En alcance (F2)
- [ ] Elena y la técnica externa: ¿la venta de producto descongelado exige la mención "descongelado" en etiqueta? (Anexo VI, Regl. 1169/2011)
