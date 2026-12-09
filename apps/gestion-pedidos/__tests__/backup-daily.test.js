import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

// ─── Module mocks (hoisted) ───
const _blobPut = vi.fn();
const _blobList = vi.fn();
const _blobDel = vi.fn();
vi.mock("@vercel/blob", () => ({
  put: (...args) => _blobPut(...args),
  list: (...args) => _blobList(...args),
  del: (...args) => _blobDel(...args),
}));

const _notionQuery = vi.fn();
vi.mock("../api/_notion.js", () => ({
  logError: (event, err, fields) => {},
  notion: { databases: { query: (...args) => _notionQuery(...args) } },
  DB_PEDIDOS: "pedidos-id",
  DB_CLIENTES: "clientes-id",
  DB_PRODUCTOS: "productos-id",
  DB_REGISTROS: "registros-id",
  DB_PLANIFICACION: "planificacion-id",
  DB_HORARIO: "horario-id",
}));

let _verifyAuth = vi.fn();
// Mock parcial: isValidCronSecret REAL (es la logica timing-safe bajo test),
// verifyAuth mockeado, y verifyCronOrUser reconstruido sobre ambos — asi los
// tests de auth siguen ejercitando el codigo real de _auth.js (Fase 2).
vi.mock("../api/_auth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    verifyAuth: (...args) => _verifyAuth(...args),
    verifyCronOrUser: async (req) => {
      const h = req.headers?.authorization || req.headers?.Authorization || "";
      if (actual.isValidCronSecret(h)) return { ok: true, triggerType: "cron", triggeredBy: "vercel-cron" };
      const r = await _verifyAuth(req);
      if (!r.ok) return { ok: false, status: r.status, error: r.error };
      return { ok: true, triggerType: "manual", triggeredBy: r.email };
    },
  };
});

// Env vars MUST be set before the handler module is imported (module-level reads).
process.env.CRON_SECRET = "test-cron-secret-value-abc-123";
process.env.BLOB_READ_WRITE_TOKEN = "test-blob-token";

const { default: handler } = await import("../api/cron/backup-daily.js");

// ─── Test helpers ───
function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    headers: {},
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    setHeader(k, v) { this.headers[k] = v; return this; },
  };
  return res;
}

function mockReq({ method = "POST", auth = null } = {}) {
  return {
    method,
    headers: auth ? { authorization: auth } : {},
  };
}

function resetAllMocks() {
  _blobPut.mockReset();
  _blobList.mockReset();
  _blobDel.mockReset();
  _notionQuery.mockReset();
  _verifyAuth.mockReset();
  // Default happy paths
  _blobPut.mockResolvedValue({
    url: "https://blob.example/backups/vynia-backup-test.json",
    pathname: "backups/vynia-backup-test.json",
  });
  _blobList.mockResolvedValue({ blobs: [] });
  _blobDel.mockResolvedValue(undefined);
  _notionQuery.mockResolvedValue({ results: [], has_more: false });
}

describe("Endpoint exists on disk", () => {
  it("api/cron/backup-daily.js file is present", () => {
    expect(fs.existsSync("api/cron/backup-daily.js")).toBe(true);
  });
});

describe("vercel.json configuration", () => {
  const cfg = JSON.parse(fs.readFileSync("deploy/vercel.example.json", "utf8"));

  it("has crons entry for backup-daily with schedule '0 2 * * *'", () => {
    expect(cfg.crons).toBeDefined();
    expect(Array.isArray(cfg.crons)).toBe(true);
    const entry = cfg.crons.find((c) => c.path === "/api/cron/backup-daily");
    expect(entry).toBeDefined();
    expect(entry.schedule).toBe("0 2 * * *");
  });

  it("preserves existing functions section (maxDuration 60)", () => {
    expect(cfg.functions).toBeDefined();
    expect(cfg.functions["api/**/*.js"]).toEqual({ maxDuration: 60 });
  });

  it("overrides maxDuration to 300 specifically for backup-daily (v2.18.1 FIX-44)", () => {
    expect(cfg.functions["api/cron/backup-daily.js"]).toEqual({ maxDuration: 300 });
    // Specific override must come BEFORE the wildcard in the object
    // (Vercel resolves by specificity; specific-first order is the safe convention).
    const keys = Object.keys(cfg.functions);
    const specificIdx = keys.indexOf("api/cron/backup-daily.js");
    const wildcardIdx = keys.indexOf("api/**/*.js");
    expect(specificIdx).toBeGreaterThanOrEqual(0);
    expect(wildcardIdx).toBeGreaterThanOrEqual(0);
    expect(specificIdx).toBeLessThan(wildcardIdx);
  });

  it("preserves other top-level keys (rewrites, headers, cleanUrls)", () => {
    expect(cfg.rewrites).toBeDefined();
    expect(cfg.headers).toBeDefined();
    expect(cfg.cleanUrls).toBe(true);
  });
});

describe("Method gating", () => {
  beforeEach(resetAllMocks);

  it.each(["PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"])(
    "rejects %s with 405 and Allow header",
    async (method) => {
      const res = mockRes();
      await handler(mockReq({ method }), res);
      expect(res.statusCode).toBe(405);
      expect(res.headers.Allow).toBe("GET, POST");
    },
  );
});

describe("Auth: CRON_SECRET path (Vercel cron)", () => {
  beforeEach(resetAllMocks);

  it("accepts exact CRON_SECRET with Bearer prefix", async () => {
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.backup.filename).toMatch(/^vynia-backup-\d{4}-\d{2}-\d{2}\.json$/);
    // verifyAuth NOT called when CRON_SECRET matches
    expect(_verifyAuth).not.toHaveBeenCalled();
  });

  it("rejects wrong CRON_SECRET (wrong value, same length) — falls through to JWT path and fails 401", async () => {
    _verifyAuth.mockResolvedValue({ ok: false, status: 401, error: "Invalid token" });
    const wrongSameLen = "x".repeat(process.env.CRON_SECRET.length);
    const res = mockRes();
    await handler(mockReq({ auth: `Bearer ${wrongSameLen}` }), res);
    expect(res.statusCode).toBe(401);
    expect(_verifyAuth).toHaveBeenCalledOnce();
  });

  it("rejects CRON_SECRET with WRONG LENGTH without throwing — falls through to JWT", async () => {
    _verifyAuth.mockResolvedValue({ ok: false, status: 401, error: "Invalid token" });
    const res = mockRes();
    await handler(mockReq({ auth: "Bearer short" }), res);
    expect(res.statusCode).toBe(401);
    expect(_verifyAuth).toHaveBeenCalledOnce();
  });
});

describe("Auth: Supabase JWT path (manual trigger)", () => {
  beforeEach(resetAllMocks);

  it("rejects 401 when no Authorization header at all", async () => {
    _verifyAuth.mockResolvedValue({
      ok: false,
      status: 401,
      error: "Missing or malformed Authorization header",
    });
    const res = mockRes();
    await handler(mockReq(), res);
    expect(res.statusCode).toBe(401);
  });

  it("accepts valid JWT for email in allow-list (manual trigger)", async () => {
    _verifyAuth.mockResolvedValue({
      ok: true,
      user: { id: "u1", email: "admin@example.com" },
      email: "admin@example.com",
    });
    const res = mockRes();
    await handler(mockReq({ auth: "Bearer valid.jwt.javi" }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it("rejects JWT whose email is NOT in allow-list with 403", async () => {
    _verifyAuth.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Email not allowed",
    });
    const res = mockRes();
    await handler(mockReq({ auth: "Bearer valid.jwt.impostor" }), res);
    expect(res.statusCode).toBe(403);
  });
});

describe("Backup flow (happy path)", () => {
  beforeEach(resetAllMocks);

  it("queries 6 databases sequentially and uploads a single blob", async () => {
    _notionQuery.mockResolvedValue({
      results: [
        {
          id: "rec1",
          created_time: "2026-01-01T00:00:00Z",
          last_edited_time: "2026-01-02T00:00:00Z",
          archived: false,
          properties: { Name: { title: [] } },
          url: "https://notion.so/rec1",
          parent: { type: "database_id", database_id: "abc" },
        },
      ],
      has_more: false,
    });

    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );

    expect(res.statusCode).toBe(200);
    expect(_notionQuery).toHaveBeenCalledTimes(6);
    // Each call hits one of our 6 DB IDs
    const ids = _notionQuery.mock.calls.map((c) => c[0].database_id).sort();
    expect(ids).toEqual(
      ["clientes-id", "horario-id", "pedidos-id", "planificacion-id", "productos-id", "registros-id"].sort(),
    );
    expect(_blobPut).toHaveBeenCalledOnce();
    const [pathname, body, opts] = _blobPut.mock.calls[0];
    expect(pathname).toMatch(/^backups\/vynia-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(opts.contentType).toBe("application/json");
    expect(opts.addRandomSuffix).toBe(false);
    // Body should be valid JSON with expected shape
    const parsed = JSON.parse(body);
    expect(parsed.metadata.trigger_type).toBe("cron");
    expect(parsed.metadata.triggered_by).toBe("vercel-cron");
    expect(parsed.metadata.total_records).toBe(6); // 1 record × 6 DBs
    expect(Object.keys(parsed.databases).sort()).toEqual(
      ["clientes", "horario", "pedidos", "planificacion", "productos", "registros"],
    );
    expect(res.body.backup.total_records).toBe(6);
  });

  it("slim record strips Notion metadata, keeping contract fields only", async () => {
    _notionQuery.mockResolvedValue({
      results: [{
        id: "rec1",
        created_time: "2026-01-01T00:00:00Z",
        last_edited_time: "2026-01-02T00:00:00Z",
        archived: false,
        properties: { X: 1 },
        url: "https://notion.so/rec1",
        parent: { type: "database_id" },
        // Extra fields that should NOT appear in the backup
        created_by: { id: "u1" },
        last_edited_by: { id: "u1" },
        cover: null,
        icon: null,
        public_url: null,
        object: "page",
      }],
      has_more: false,
    });
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    const body = JSON.parse(_blobPut.mock.calls[0][1]);
    const sample = body.databases.pedidos.records[0];
    expect(Object.keys(sample).sort()).toEqual(
      ["archived", "created_time", "id", "last_edited_time", "parent", "properties", "url"],
    );
  });

  it("manual trigger records email in metadata", async () => {
    _verifyAuth.mockResolvedValue({
      ok: true,
      user: { email: "admin@example.com" },
      email: "admin@example.com",
    });
    const res = mockRes();
    await handler(mockReq({ auth: "Bearer valid.jwt" }), res);
    const body = JSON.parse(_blobPut.mock.calls[0][1]);
    expect(body.metadata.trigger_type).toBe("manual");
    expect(body.metadata.triggered_by).toBe("admin@example.com");
  });
});

describe("Concurrency (v2.18.1 FIX-44)", () => {
  beforeEach(resetAllMocks);

  it("runs 6 database exports in parallel with concurrency cap of 3", async () => {
    let active = 0;
    let maxActive = 0;
    _notionQuery.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      // Hold the concurrency window open long enough for the limiter to fill
      await new Promise((r) => setTimeout(r, 30));
      active--;
      return { results: [], has_more: false };
    });

    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );

    expect(res.statusCode).toBe(200);
    // More than 1 concurrent ⇒ parallelism is real (not sequential fallback)
    expect(maxActive).toBeGreaterThan(1);
    // Must not exceed the cap
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("logs database_export_complete per DB with count, duration_ms, pages_fetched", async () => {
    _notionQuery.mockResolvedValue({ results: [], has_more: false });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(200);
    // Collect only the per-DB completion logs
    const dbLogs = logSpy.mock.calls
      .map((args) => { try { return JSON.parse(args[0]); } catch { return null; } })
      .filter((o) => o && o.event === "database_export_complete");
    expect(dbLogs).toHaveLength(6);
    for (const log of dbLogs) {
      expect(log).toHaveProperty("database");
      expect(log).toHaveProperty("count");
      expect(log).toHaveProperty("duration_ms");
      expect(log).toHaveProperty("pages_fetched");
      expect(typeof log.duration_ms).toBe("number");
      expect(log.pages_fetched).toBeGreaterThanOrEqual(1);
    }
    logSpy.mockRestore();
  });
});

describe("Error handling", () => {
  beforeEach(resetAllMocks);

  it("500 on Notion read failure (fail-fast, no partial backup)", async () => {
    _notionQuery.mockRejectedValueOnce(new Error("Notion is down"));
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toMatch(/Notion read failed/);
    expect(_blobPut).not.toHaveBeenCalled();
  });

  it("500 on Blob upload failure", async () => {
    _blobPut.mockRejectedValueOnce(new Error("Blob service unavailable"));
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(500);
    expect(res.body.error).toMatch(/Blob upload failed/);
  });

  it("200 when cleanup fails AFTER successful upload (non-fatal)", async () => {
    _blobList.mockRejectedValueOnce(new Error("list failed"));
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.cleanup.error).toMatch(/list failed/);
  });
});

describe("Cleanup retention logic", () => {
  beforeEach(resetAllMocks);

  it("deletes blobs older than 30 days, keeps newer ones and non-matching names", async () => {
    const now = Date.now();
    const d = (offset) => new Date(now + offset * 86400000).toISOString().slice(0, 10);
    _blobList.mockResolvedValueOnce({
      blobs: [
        { pathname: `backups/vynia-backup-${d(-40)}.json`, url: "u-old" },
        { pathname: `backups/vynia-backup-${d(-10)}.json`, url: "u-recent" },
        { pathname: `backups/vynia-backup-${d(-31)}.json`, url: "u-boundary-del" },
        { pathname: "backups/README.md", url: "u-noname" },
      ],
    });
    const res = mockRes();
    await handler(
      mockReq({ method: "GET", auth: `Bearer ${process.env.CRON_SECRET}` }),
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(_blobDel).toHaveBeenCalledTimes(2);
    const deletedUrls = _blobDel.mock.calls.map((c) => c[0]).sort();
    expect(deletedUrls).toEqual(["u-boundary-del", "u-old"]);
    expect(res.body.cleanup.deleted_count).toBe(2);
    // README-like file is retained (non-matching regex)
    expect(res.body.cleanup.retained_count).toBe(2);
  });
});
