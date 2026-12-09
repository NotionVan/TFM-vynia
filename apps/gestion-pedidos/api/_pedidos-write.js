// ─── Camino ÚNICO de escritura de pedidos (Fase 3 auditoria) ───
//
// El flujo crear-cliente + crear-pedido + crear-registros es el mas incidentado
// del proyecto (INC-001/002/006/007). Antes existia TRIPLICADO: frontend
// (src/api.js → pedidos.js + registros.js), y el bot (crearPedidoNotion en
// telegram-webhook.js) que reimplementaba una version SIN las defensas ganadas
// en los incidentes (sin verify-and-repair de FIX-50, sin alerta FEAT-63,
// findOrCreateCliente accent-sensitive que creaba duplicados — causa de FIX-54).
//
// Este modulo es la UNICA implementacion. registros.js y el webhook lo consumen.
// Prefijo `_` → no cuenta como funcion serverless.

import {
  notion, _rawClient, delay, loadCatalog, deleteCachedPrefix, withBudgetRetry,
  PROP_UNIDADES, PROP_TELEFONO_CLIENTE, DB_REGISTROS, DB_CLIENTES, DS_PEDIDOS, normalizeTel, logError,} from "./_notion.js";
import { notifyTelegram, esc } from "./_notify.js";
import { resolveClienteExistente } from "./_queries.js";

// ─── Cliente: find-or-create por telefono + nombre (fin de duplicados) ───
//
// resolveClienteExistente busca primero por TELEFONO (identificador fuerte) y
// luego por NOMBRE accent/case-insensitive (FIX-52). Antes el bot usaba
// title.equals accent-sensitive → creaba duplicados (causa de FIX-54).
//
// opts.fillPhone: si el cliente existe SIN telefono y el pedido trae uno valido,
// completa la ficha (solo cuando el humano lo autoriza — boton "okfill").
//
// VYNIA-GESTION-PEDIDOS-E: un match por NOMBRE con `telefonoConflicto` (mismo
// nombre, telefono guardado DISTINTO al de este pedido) NUNCA se reusa — podria
// ser una persona real distinta con el mismo nombre. Fusionar ahi ataba el
// pedido a la ficha equivocada (nombre correcto, telefono de otra persona). Se
// crea una ficha nueva con el telefono real de este pedido: peor caso, un
// nombre duplicado revisable a mano; nunca un pedido atado al cliente que no es.
//
// Devuelve { id, created, nombre, phoneFilled?, matchedBy?, telefonoConflicto? }.
// `nombre` es el REAL en la BD (para el resumen "Cliente existente: Rosa Fuertes").
export async function findOrCreateCliente(nombre, telefono, { fillPhone = false } = {}) {
  const clean = String(nombre || "").trim();
  if (!clean) throw new Error("nombre de cliente requerido");

  // Teléfono canónico = número nacional sin prefijo de país (el teléfono es el
  // id del cliente). Se guarda normalizado para que todas las fichas nuevas
  // tengan el mismo formato y la deduplicación por teléfono sea trivial.
  const nat = normalizeTel(telefono);

  const existente = await resolveClienteExistente(clean, telefono);
  if (existente && !existente.telefonoConflicto) {
    if (fillPhone && !existente.telefono && nat.length >= 6) {
      await notion.pages.update({
        page_id: existente.id,
        properties: { [PROP_TELEFONO_CLIENTE]: { phone_number: nat } },
      });
      return { id: existente.id, created: false, nombre: existente.nombre, phoneFilled: true };
    }
    return { id: existente.id, created: false, nombre: existente.nombre, matchedBy: existente.matchedBy };
  }

  const props = { title: { title: [{ text: { content: clean } }] } };
  if (nat.length >= 6) props[PROP_TELEFONO_CLIENTE] = { phone_number: nat };
  const created = await notion.pages.create({ parent: { database_id: DB_CLIENTES }, properties: props });
  return {
    id: created.id, created: true, nombre: clean,
    ...(existente?.telefonoConflicto ? { telefonoConflicto: true, conflictoConId: existente.id } : {}),
  };
}

// ─── Crear la pagina de pedido (raw fetch con template) ───
//
// Notion-Version 2025-09-03 + parent data_source_id para soportar
// template:{type:"default"} (el SDK v2 no lo soporta). Antes duplicado
// identico en pedidos.js:194 y telegram-webhook.js:239.
export async function createPedidoPageRaw(properties) {
  const resp = await fetch("https://api.notion.com/v1/pages", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${process.env.NOTION_TOKEN}`,
      "Content-Type": "application/json",
      "Notion-Version": "2025-09-03",
    },
    body: JSON.stringify({
      parent: { type: "data_source_id", data_source_id: DS_PEDIDOS },
      properties,
      template: { type: "default" },
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.message || `Notion API error ${resp.status} creando pedido`);
  }
  return resp.json();
}

// ─── Crear registros (lineas) con verify-and-repair + alerta ───
//
// EXTRAIDO tal cual de handlePostBatch — es el codigo con TODAS las defensas:
// batches de 3 en paralelo, withBudgetRetry (aborta antes del timeout de
// Vercel), verify-and-repair de la relation Pedidos (FIX-50: Notion la descarta
// en silencio por race), y alerta Telegram FEAT-63 si el pedido queda
// incompleto. Input: lineas [{ productoNombre, cantidad }].
//
// budgetMs: presupuesto de tiempo desde AHORA (el caller lo ajusta segun lo que
// ya haya gastado — el webhook gasta STT+intent+page antes, asi que pasa menos).
export async function createRegistrosBatch(pedidoPageId, lineas, { budgetMs = 55000, alertOnIncomplete = true } = {}) {
  if (!pedidoPageId) throw new Error("pedidoPageId requerido");
  if (!Array.isArray(lineas) || lineas.length === 0) throw new Error("lineas debe ser un array no vacio");

  const fnStart = Date.now();
  const FUNCTION_DEADLINE = budgetMs;

  const catalog = await loadCatalog();
  const nameToId = {};
  for (const c of catalog) nameToId[c.nombre.toLowerCase().trim()] = c.id;

  const failed = [];
  const toCreate = [];
  for (const linea of lineas) {
    const { productoNombre, cantidad } = linea;
    if (!productoNombre || !cantidad || typeof cantidad !== "number" || cantidad <= 0) {
      failed.push(productoNombre || "?");
      continue;
    }
    const productoPageId = nameToId[productoNombre.toLowerCase().trim()];
    if (!productoPageId) {
      failed.push(productoNombre);
      continue;
    }
    toCreate.push({ productoNombre, cantidad, productoPageId });
  }

  let created = 0;
  const regs = []; // registros creados [{ id, nombre }] — insumo de la verificación diferida (FEAT-89)
  let repairedCount = 0;
  let repairFailCount = 0;
  const repairFailedNames = [];
  const repairErrors = [];
  for (let i = 0; i < toCreate.length; i += 3) {
    const batch = toCreate.slice(i, i + 3);
    const budgetRemaining = FUNCTION_DEADLINE - (Date.now() - fnStart);

    const results = await Promise.allSettled(batch.map(item =>
      withBudgetRetry(
        () => _rawClient.pages.create({
          parent: { database_id: DB_REGISTROS },
          properties: {
            title: { title: [{ text: { content: item.productoNombre } }] },
            [PROP_UNIDADES]: { number: item.cantidad },
            Pedidos: { relation: [{ id: pedidoPageId }] },
            Productos: { relation: [{ id: item.productoPageId }] },
          },
        }),
        budgetRemaining
      )
    ));
    for (let j = 0; j < results.length; j++) {
      const r = results[j];
      if (r.status === "rejected") {
        logError("registros.create_item_failed", r.reason, { producto: batch[j].productoNombre });
        failed.push(batch[j].productoNombre);
        continue;
      }
      created++;
      const regId = r.value?.id;
      if (!regId) continue;
      regs.push({ id: regId, nombre: batch[j].productoNombre });

      // Verify-and-repair de la relation Pedidos (FIX-50)
      try {
        await delay(300);
        const budgetVerify = FUNCTION_DEADLINE - (Date.now() - fnStart);
        const page = await withBudgetRetry(
          () => _rawClient.pages.retrieve({ page_id: regId }),
          budgetVerify
        );
        const rel = page?.properties?.Pedidos?.relation || [];

        if (rel.length === 0) {
          console.warn(`[registros] relation Pedidos vacía tras create, reparando ${regId} (pedido ${pedidoPageId})`);
          try {
            const budgetUpdate = FUNCTION_DEADLINE - (Date.now() - fnStart);
            await withBudgetRetry(
              () => _rawClient.pages.update({
                page_id: regId,
                properties: { Pedidos: { relation: [{ id: pedidoPageId }] } },
              }),
              budgetUpdate
            );
            await delay(300);
            const budgetVerify2 = FUNCTION_DEADLINE - (Date.now() - fnStart);
            const page2 = await withBudgetRetry(
              () => _rawClient.pages.retrieve({ page_id: regId }),
              budgetVerify2
            );
            const rel2 = page2?.properties?.Pedidos?.relation || [];
            if (rel2.length === 0) {
              logError("registros.repair_failed", new Error("relation Pedidos sigue vacía tras repair"), { regId, pedidoPageId });
              repairFailCount++;
              repairFailedNames.push(batch[j].productoNombre);
            } else {
              console.log(`[registros] relation Pedidos reparada ${regId}`);
              repairedCount++;
            }
          } catch (updateErr) {
            logError("registros.repair_update_failed", updateErr, { regId, pedidoPageId });
            repairFailCount++;
            repairFailedNames.push(batch[j].productoNombre);
          }
        }
      } catch (verifyErr) {
        console.warn(`[registros] verify retrieve falló para ${regId}:`, verifyErr?.message || verifyErr);
        repairErrors.push({ id: regId, error: verifyErr?.message || String(verifyErr) });
      }
    }
    if (i + 3 < toCreate.length) await delay(200);
  }

  const durationMs = Date.now() - fnStart;
  // Log legacy (backward compat para grep en Vercel logs)
  console.log(`[registros batch] Done in ${durationMs}ms: ${created} created, ${failed.length} failed`);
  console.log(JSON.stringify({
    event: "registros.batch_complete",
    pedidoPageId,
    total: lineas.length,
    created,
    failed: failed.length,
    repaired: repairedCount,
    repairFailed: repairFailCount,
    failedNames: failed,
    repairFailedNames,
    durationMs,
  }));
  deleteCachedPrefix("pedidos:");

  // FEAT-63: alerta Telegram inmediata si el pedido queda incompleto — el
  // patron de incidente mas repetido del proyecto (INC-001/002/006/007) era
  // exactamente este fallo quedandose solo en logs que nadie mira.
  if (alertOnIncomplete && (failed.length > 0 || repairFailCount > 0 || created === 0)) {
    const parts = [`<b>⚠️ Pedido con productos incompletos</b>`, `Creados ${created}/${lineas.length}.`];
    if (failed.length) parts.push(`❌ Fallidos: ${esc(failed.join(", "))}`);
    if (repairFailCount) parts.push(`🔗 Sin vinculo verificado: ${esc(repairFailedNames.join(", "))}`);
    parts.push(`Revisar el pedido en la app y reañadir lo que falte.`);
    await notifyTelegram(parts.join("\n")).catch(() => {});
  }

  const result = { created, failed, repaired: repairedCount, repairFailed: repairFailCount, repairFailedNames, regs };
  if (repairFailCount > 0) {
    result._warning = `${repairFailCount} registro(s) creados pero sin vínculo verificado al pedido (relation repair falló). Verificar en Notion: ${repairFailedNames.join(", ")}`;
  }
  return result;
}

// ─── Verificación diferida de la relation Pedidos (FEAT-89) ───
//
// El verify-and-repair inmediato de arriba comprueba a los ~300ms, pero Notion
// puede REVERTIR la relation SEGUNDOS después de verificada (gap INC-007, caso
// real pedido #2550 el 2026-07-21: verificación OK y relación perdida después).
// Esta segunda pasada corre DESPUÉS de responder al usuario (bot: tras el
// mensaje de "pedido creado"; webapp: en background via waitUntil), así que el
// waitMs no degrada la UX. Query inversa única: ¿qué registros apuntan al
// pedido? Los que falten se reparan; si aún así se pierden, alerta Telegram
// (y el caller del bot avisa a Elena en su chat). NUNCA lanza.
export async function verificarRegistrosDiferido(pedidoPageId, regs, { waitMs = 8000, alert = true } = {}) {
  if (!pedidoPageId || !Array.isArray(regs) || regs.length === 0) {
    return { ok: true, missing: [], repaired: 0 };
  }
  try {
    await delay(waitMs);
    const linkedIds = async () => {
      const q = await notion.databases.query({
        database_id: DB_REGISTROS,
        filter: { property: "Pedidos", relation: { contains: pedidoPageId } },
        page_size: 100,
      });
      return new Set(q.results.map(r => r.id));
    };

    let set = await linkedIds();
    const missing = regs.filter(r => !set.has(r.id));
    if (missing.length === 0) return { ok: true, missing: [], repaired: 0 };

    console.warn(`[registros] verificación diferida: ${missing.length} registro(s) desvinculados del pedido ${pedidoPageId}, reparando`);
    for (const r of missing) {
      try {
        await notion.pages.update({
          page_id: r.id,
          properties: { Pedidos: { relation: [{ id: pedidoPageId }] } },
        });
      } catch (e) {
        logError("registros.deferred_repair_failed", e, { regId: r.id, pedidoPageId });
      }
    }
    await delay(1500);
    set = await linkedIds();
    const still = missing.filter(r => !set.has(r.id));
    const repaired = missing.length - still.length;
    deleteCachedPrefix("pedidos:");

    if (still.length === 0) {
      console.log(JSON.stringify({ event: "registros.deferred_repaired", pedidoPageId, repaired }));
      return { ok: true, missing: [], repaired };
    }

    const nombres = still.map(r => r.nombre);
    logError("registros.deferred_verify_failed", new Error("relation Pedidos perdida tras verificación diferida"), { pedidoPageId, nombres });
    if (alert) {
      await notifyTelegram([
        `<b>⚠️ Pedido con productos desvinculados (verificación diferida)</b>`,
        `Sin vínculo al pedido: ${esc(nombres.join(", "))}`,
        `Revisar el pedido en la app y reañadir lo que falte.`,
      ].join("\n")).catch(() => {});
    }
    return { ok: false, missing: nombres, repaired };
  } catch (e) {
    // Best-effort: un fallo aquí nunca debe romper el flujo que ya respondió
    logError("registros.deferred_verify_error", e, { pedidoPageId });
    return { ok: true, missing: [], repaired: 0, error: e?.message };
  }
}

// ─── Dual-write Estado + checkboxes (source of truth = Estado status) ───
export async function cambiarEstadoDualWrite(pageId, nuevoEstado) {
  await notion.pages.update({
    page_id: pageId,
    properties: {
      "Estado": { status: { name: nuevoEstado } },
      "Recogido": { checkbox: nuevoEstado === "Recogido" },
      "No acude": { checkbox: nuevoEstado === "No acude" },
      "Incidencia": { checkbox: nuevoEstado === "Incidencia" },
    },
  });
  deleteCachedPrefix("pedidos:");
}

export async function marcarPagado(pageId, pagado) {
  await notion.pages.update({
    page_id: pageId,
    properties: { "Pagado al reservar": { checkbox: !!pagado } },
  });
  deleteCachedPrefix("pedidos:");
}
