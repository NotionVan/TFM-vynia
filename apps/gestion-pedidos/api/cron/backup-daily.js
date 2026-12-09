import { put, list, del } from "@vercel/blob";
import pLimit from "p-limit";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  notion,
  DB_PEDIDOS,
  DB_CLIENTES,
  DB_PRODUCTOS,
  DB_REGISTROS,
  DB_PLANIFICACION,
  DB_HORARIO,
  logError,
} from "../_notion.js";
import { verifyCronOrUser } from "../_auth.js";
import { notifyTelegram } from "../_notify.js";
import { flushSentry } from "../_sentry.js";

// Concurrency cap for DB exports: 3 respects Notion's ~3 req/s initial-query
// rate limit. Pagination within each DB stays sequential (next_cursor depends
// on previous response). Total time ≈ max(per-DB time) for the slowest bucket.
const DB_CONCURRENCY = 3;

// ─── App version (read once at module load) ───
let APP_VERSION = "unknown";
try {
  const here = dirname(fileURLToPath(import.meta.url));
  const pkgPath = join(here, "..", "..", "package.json");
  APP_VERSION = JSON.parse(readFileSync(pkgPath, "utf8")).version || "unknown";
} catch {
  // package.json not bundled in function — harmless, metadata falls back
}

// ─── DBs to export (in order; sequential to respect Notion ~3 req/s) ───
const DATABASES = [
  { key: "pedidos", id: DB_PEDIDOS },
  { key: "clientes", id: DB_CLIENTES },
  { key: "productos", id: DB_PRODUCTOS },
  { key: "registros", id: DB_REGISTROS },
  { key: "planificacion", id: DB_PLANIFICACION },
  { key: "horario", id: DB_HORARIO },
];

const RETENTION_DAYS = 30;
const BACKUP_PREFIX = "backups/";

// ─── Notion paginated query — returns ALL records + stats ───
// Pagination stays sequential: next_cursor requires prior response.
async function queryAllRecords(database_id) {
  const records = [];
  let cursor;
  let pages = 0;
  do {
    const resp = await notion.databases.query({
      database_id,
      start_cursor: cursor,
      page_size: 100,
    });
    pages++;
    for (const r of resp.results) {
      records.push({
        id: r.id,
        created_time: r.created_time,
        last_edited_time: r.last_edited_time,
        archived: r.archived || false,
        properties: r.properties,
        url: r.url,
        parent: r.parent,
      });
    }
    cursor = resp.has_more ? resp.next_cursor : undefined;
  } while (cursor);
  return { records, pages };
}

// ─── UTC date YYYY-MM-DD ───
function utcDate(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

// ─── Cleanup old backups (non-fatal) ───
async function cleanupOldBackups(todayMs) {
  const cutoffMs = todayMs - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const { blobs } = await list({ prefix: BACKUP_PREFIX });
  let deleted = 0;
  let retained = 0;
  for (const b of blobs) {
    const m = b.pathname.match(/vynia-backup-(\d{4}-\d{2}-\d{2})\.json$/);
    if (!m) {
      retained++;
      continue;
    }
    const fileMs = Date.parse(`${m[1]}T00:00:00Z`);
    if (Number.isFinite(fileMs) && fileMs < cutoffMs) {
      await del(b.url);
      deleted++;
    } else {
      retained++;
    }
  }
  return { deleted_count: deleted, retained_count: retained };
}

// ─── Integridad vs backup de ayer (FEAT-62) ───
// Un put() exitoso no garantiza que el backup no sea un JSON degradado.
// Comparamos tamaño total y counts por BD contra el blob de ayer: caida
// >50% de tamaño o >20% en cualquier BD (con ≥20 records ayer) es anomalia.
// No-fatal: si ayer no existe o la descarga falla, se degrada a "sin comparar".
async function integrityCheck(todaySizeBytes, todayCounts) {
  const issues = [];
  let yesterdayInfo = null;
  try {
    const yDate = utcDate(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const { blobs } = await list({ prefix: `${BACKUP_PREFIX}vynia-backup-${yDate}.json` });
    const yBlob = blobs[0];
    if (!yBlob) return { issues, compared: false, reason: "sin backup de ayer" };
    yesterdayInfo = { size_bytes: yBlob.size };

    if (yBlob.size > 0 && todaySizeBytes < yBlob.size * 0.5) {
      issues.push(`tamaño total ${Math.round(todaySizeBytes / 1024)}KB < 50% del de ayer (${Math.round(yBlob.size / 1024)}KB)`);
    }

    // Counts por BD: descargar el blob de ayer (store privado — token Bearer).
    // Si la descarga falla, el check de tamaño ya hecho sigue valiendo.
    try {
      const resp = await fetch(yBlob.url, {
        headers: { authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
      });
      if (resp.ok) {
        const yData = await resp.json();
        for (const [key, todayCount] of Object.entries(todayCounts)) {
          const yCount = yData?.databases?.[key]?.count;
          if (typeof yCount === "number" && yCount >= 20 && todayCount < yCount * 0.8) {
            issues.push(`${key}: ${todayCount} records hoy vs ${yCount} ayer (caida >20%)`);
          }
        }
        yesterdayInfo.counts = Object.fromEntries(
          Object.keys(todayCounts).map(k => [k, yData?.databases?.[k]?.count ?? null]),
        );
      }
    } catch (dlErr) {
      console.warn(JSON.stringify({ event: "backup.integrity_download_failed", message: dlErr?.message }));
    }
    return { issues, compared: true, yesterday: yesterdayInfo };
  } catch (err) {
    console.warn(JSON.stringify({ event: "backup.integrity_failed", message: err?.message }));
    return { issues, compared: false, reason: err?.message };
  }
}

export default async function handler(req, res) {
  const started = Date.now();

  // ─── Method check: GET (cron) or POST (manual) only ───
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // ─── Auth: Bearer CRON_SECRET (Vercel cron) OR valid Supabase JWT in allow-list (manual) ───
  const auth = await verifyCronOrUser(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
  const { triggerType, triggeredBy } = auth;

  console.log(JSON.stringify({
    event: "backup.start",
    trigger_type: triggerType,
    triggered_by: triggeredBy,
    timestamp: new Date().toISOString(),
  }));

  // ─── Parallel reads with concurrency cap (fail fast on any error) ───
  // p-limit throws on first rejection via Promise.all — partial writes never hit Blob.
  const exported = {};
  let totalRecords = 0;
  try {
    const limit = pLimit(DB_CONCURRENCY);
    await Promise.all(
      DATABASES.map(({ key, id }) =>
        limit(async () => {
          const dbStart = Date.now();
          const { records, pages } = await queryAllRecords(id);
          const durationMs = Date.now() - dbStart;
          exported[key] = { database_id: id, count: records.length, records };
          totalRecords += records.length;
          console.log(JSON.stringify({
            event: "database_export_complete",
            database: key,
            count: records.length,
            duration_ms: durationMs,
            pages_fetched: pages,
          }));
        }),
      ),
    );
  } catch (err) {
    logError("backup.error", err, { phase: "notion_read", stack: err?.stack });
    await notifyTelegram(`<b>Vynia — backup nocturno FALLO</b>\n❌ Lectura de Notion: ${(err?.message || "").slice(0, 200)}`).catch(() => {});
    await flushSentry();
    return res.status(500).json({ error: "Notion read failed", detail: err?.message });
  }

  // ─── Build JSON payload ───
  const backupDate = utcDate();
  const filename = `vynia-backup-${backupDate}.json`;
  const payload = {
    metadata: {
      backup_date: new Date().toISOString(),
      backup_version: "1",
      app_version: APP_VERSION,
      databases_exported: DATABASES.map((d) => d.key),
      total_records: totalRecords,
      trigger_type: triggerType,
      triggered_by: triggeredBy,
    },
    databases: exported,
  };
  const body = JSON.stringify(payload);
  const sizeBytes = Buffer.byteLength(body, "utf8");

  // ─── Upload to Vercel Blob (overwrite same-day backup on manual triggers) ───
  let blobUrl;
  try {
    const result = await put(`${BACKUP_PREFIX}${filename}`, body, {
      access: "private",
      contentType: "application/json",
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    blobUrl = result.url;
    console.log(JSON.stringify({
      event: "backup.uploaded",
      filename,
      url: blobUrl,
      size_bytes: sizeBytes,
    }));
  } catch (err) {
    logError("backup.error", err, { phase: "blob_upload", stack: err?.stack });
    await notifyTelegram(`<b>Vynia — backup nocturno FALLO</b>\n❌ Subida a Blob: ${(err?.message || "").slice(0, 200)}`).catch(() => {});
    await flushSentry();
    return res.status(500).json({ error: "Blob upload failed", detail: err?.message });
  }

  // ─── Cleanup old backups (non-fatal: warn, don't fail) ───
  let cleanup;
  try {
    cleanup = await cleanupOldBackups(Date.now());
    console.log(JSON.stringify({
      event: "backup.cleanup",
      ...cleanup,
    }));
  } catch (err) {
    console.warn(JSON.stringify({
      event: "backup.cleanup_failed",
      message: err?.message || String(err),
    }));
    cleanup = { error: err?.message || String(err), deleted_count: 0, retained_count: null };
  }

  const dbCounts = {};
  for (const { key } of DATABASES) dbCounts[key] = exported[key].count;

  // ─── Integridad vs ayer + heartbeat Telegram (FEAT-62) ───
  const integrity = await integrityCheck(sizeBytes, dbCounts);
  console.log(JSON.stringify({ event: "backup.integrity", ...integrity }));

  const durationS = Math.round((Date.now() - started) / 1000);
  const mb = (sizeBytes / (1024 * 1024)).toFixed(1);
  if (integrity.issues.length > 0) {
    await notifyTelegram([
      `<b>Vynia — backup nocturno con ANOMALÍAS</b>`,
      `Subido pero sospechoso vs ayer:`,
      ...integrity.issues.map(i => `⚠️ ${i}`),
      ``,
      `${totalRecords} records · ${mb}MB · ${durationS}s — revisar en Vercel Blob`,
    ].join("\n")).catch(() => {});
  } else {
    await notifyTelegram(
      `<b>Vynia — backup nocturno OK</b>\n✅ ${totalRecords} records · ${mb}MB · ${durationS}s${integrity.compared ? "" : " (sin backup de ayer para comparar)"}`,
    ).catch(() => {});
  }

  return res.status(200).json({
    success: true,
    backup: {
      filename,
      url: blobUrl,
      size_bytes: sizeBytes,
      total_records: totalRecords,
      databases: dbCounts,
    },
    integrity,
    cleanup,
    duration_ms: Date.now() - started,
  });
}
