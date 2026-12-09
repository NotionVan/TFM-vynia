import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock supabase-js so _auth.js can be imported without real credentials.
// Each test swaps _mockGetUser to simulate different token verification outcomes.
let _mockGetUser = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: (...args) => _mockGetUser(...args) },
  })),
}));

// Env vars must be set BEFORE importing _auth.js — admin client is lazy-init on first call.
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SECRET_KEY = "sb_secret_test_dummy";

const { withAuth, verifyAuth, isAllowedEmail, ALLOWED_EMAILS } = await import("../api/_auth.js");

function mockRes() {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(b) { this.body = b; return this; },
  };
  return res;
}

function mockReq(authHeader) {
  return {
    headers: authHeader ? { authorization: authHeader } : {},
  };
}

describe("ALLOWED_EMAILS config", () => {
  it("contains exactly the 2 expected authorized emails", () => {
    expect(ALLOWED_EMAILS).toEqual([
      "admin@example.com",
      "usuario@example.com",
    ]);
  });

  it("isAllowedEmail normalizes case and trims whitespace", () => {
    expect(isAllowedEmail("admin@example.com")).toBe(true);
    expect(isAllowedEmail("ADMIN@EXAMPLE.COM")).toBe(true);
    expect(isAllowedEmail("  admin@example.com  ")).toBe(true);
    expect(isAllowedEmail("usuario@example.com")).toBe(true);
    expect(isAllowedEmail("otro@ejemplo.com")).toBe(false);
    expect(isAllowedEmail("")).toBe(false);
    expect(isAllowedEmail(null)).toBe(false);
    expect(isAllowedEmail(undefined)).toBe(false);
  });
});

describe("verifyAuth", () => {
  beforeEach(() => { _mockGetUser = vi.fn(); });

  it("rejects when Authorization header is missing", async () => {
    const result = await verifyAuth(mockReq(null));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
  });

  it("rejects when Authorization header is malformed (no Bearer prefix)", async () => {
    const result = await verifyAuth(mockReq("InvalidScheme abc123"));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
  });

  it("rejects when token is empty after Bearer", async () => {
    const result = await verifyAuth(mockReq("Bearer    "));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
  });

  it("rejects with 401 when Supabase rejects the token (401)", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({ data: null, error: { message: "JWT expired", status: 401 } });
    const result = await verifyAuth(mockReq("Bearer invalid.token.here"));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(401);
    expect(_mockGetUser).toHaveBeenCalledWith("invalid.token.here");
  });

  // Hasta el 7-sep esto tambien devolvia 401, y el cliente reaccionaba
  // cerrando la sesion: una caida momentanea de Supabase dejaba a Elena
  // pidiendo un magic link por email. Un fallo de red NO es una credencial
  // invalida (auditoría 7-sep, hallazgo A2).
  it("returns 503, not 401, when the auth service itself is unreachable", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: null,
      error: Object.assign(new Error("fetch failed"), { name: "AuthRetryableFetchError" }),
    });
    const result = await verifyAuth(mockReq("Bearer un.token.valido"));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(503);
  });

  it("rejects with 403 when email is valid but not in allow-list", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "impostor@ejemplo.com" } },
      error: null,
    });
    const result = await verifyAuth(mockReq("Bearer valid.jwt.impostor"));
    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(result.error).toMatch(/not allowed/i);
  });

  it("accepts valid token for email in allow-list", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "admin@example.com" } },
      error: null,
    });
    const result = await verifyAuth(mockReq("Bearer valid.jwt.javi"));
    expect(result.ok).toBe(true);
    expect(result.email).toBe("admin@example.com");
    expect(result.user.id).toBe("u1");
  });

  it("accepts the second allowed email (elena)", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u2", email: "usuario@example.com" } },
      error: null,
    });
    const result = await verifyAuth(mockReq("Bearer valid.jwt.elena"));
    expect(result.ok).toBe(true);
    expect(result.email).toBe("usuario@example.com");
  });

  it("normalizes email case before comparing against allow-list", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "ADMIN@Example.COM" } },
      error: null,
    });
    const result = await verifyAuth(mockReq("Bearer valid.jwt.uppercase"));
    expect(result.ok).toBe(true);
    expect(result.email).toBe("admin@example.com");
  });

  it("accepts lowercase 'authorization' header (Node convention)", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "admin@example.com" } },
      error: null,
    });
    const req = { headers: { authorization: "Bearer tok" } };
    const result = await verifyAuth(req);
    expect(result.ok).toBe(true);
  });
});

describe("withAuth handler wrapper", () => {
  beforeEach(() => { _mockGetUser = vi.fn(); });

  it("returns 401 and does NOT call handler when no auth header", async () => {
    const handler = vi.fn();
    const wrapped = withAuth(handler);
    const res = mockRes();
    await wrapped(mockReq(null), res);
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it("returns 401 and does NOT call handler with invalid token", async () => {
    // Con status 401: es un rechazo de credencial, no un fallo de servicio.
    _mockGetUser = vi.fn().mockResolvedValue({ data: null, error: { message: "invalid", status: 401 } });
    const handler = vi.fn();
    const wrapped = withAuth(handler);
    const res = mockRes();
    await wrapped(mockReq("Bearer bad"), res);
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
  });

  it("returns 403 when email not in allow-list", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "noone@example.com" } },
      error: null,
    });
    const handler = vi.fn();
    const wrapped = withAuth(handler);
    const res = mockRes();
    await wrapped(mockReq("Bearer ok"), res);
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it("calls handler and injects req.auth when token is valid and email allowed", async () => {
    _mockGetUser = vi.fn().mockResolvedValue({
      data: { user: { id: "u1", email: "admin@example.com" } },
      error: null,
    });
    const handler = vi.fn((req, res) => res.status(200).json({ ok: true, email: req.auth.email }));
    const wrapped = withAuth(handler);
    const res = mockRes();
    const req = mockReq("Bearer good");
    await wrapped(req, res);
    expect(handler).toHaveBeenCalledOnce();
    expect(req.auth).toBeDefined();
    expect(req.auth.email).toBe("admin@example.com");
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, email: "admin@example.com" });
  });
});

describe("Public endpoints remain unprotected", () => {
  it("api/tracking.js does NOT wrap its handler with withAuth", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("api/tracking.js", "utf8");
    expect(src).not.toMatch(/from\s+["']\.\/_auth/);
    expect(src).not.toMatch(/withAuth\s*\(/);
    expect(src).toMatch(/export default async function handler/);
  });

  it("api/health.js does NOT wrap its handler with withAuth", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("api/health.js", "utf8");
    expect(src).not.toMatch(/from\s+["']\.\/_auth/);
    expect(src).not.toMatch(/withAuth\s*\(/);
    expect(src).toMatch(/export default async function handler/);
  });
});

describe("Protected endpoints wrap with withAuth", () => {
  const PROTECTED = [
    "api/pedidos.js",
    "api/pedidos/[id].js",
    "api/clientes.js",
    "api/registros.js",
    "api/produccion.js",
    "api/parse-order.js",
    "api/horario.js",
  ];

  it.each(PROTECTED)("%s uses withAuth as its default export", async (file) => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(file, "utf8");
    expect(src).toMatch(/from\s+["']\.\.?\/_auth(\.js)?["']/);
    expect(src).toMatch(/export default withAuth\s*\(\s*handler\s*\)/);
    // Must NOT also have direct `export default async function handler`
    expect(src).not.toMatch(/^export default async function handler/m);
  });
});

describe("Frontend api.js includes Authorization header when token available", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => vi.restoreAllMocks());

  it("adds Authorization: Bearer <token> when getAuthToken returns a token", async () => {
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: { auth: { signOut: vi.fn() } },
      getAuthToken: vi.fn().mockResolvedValue("fake-jwt-token-123"),
    }));
    const { notion, invalidateApiCache } = await import("../src/api.js");
    invalidateApiCache();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    vi.stubGlobal("fetch", fetchMock);

    await notion.loadAllPedidos();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer fake-jwt-token-123");
    expect(init.headers["Content-Type"]).toBe("application/json");
  });

  it("does NOT add Authorization header when getAuthToken returns null", async () => {
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: null,
      getAuthToken: vi.fn().mockResolvedValue(null),
    }));
    const { notion, invalidateApiCache } = await import("../src/api.js");
    invalidateApiCache();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    vi.stubGlobal("fetch", fetchMock);

    await notion.loadAllPedidos();

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("calls supabase.auth.signOut() when API returns 401", async () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    vi.doMock("../src/lib/supabase.js", () => ({
      supabase: { auth: { signOut } },
      getAuthToken: vi.fn().mockResolvedValue("expired-token"),
    }));
    const { notion, invalidateApiCache } = await import("../src/api.js");
    invalidateApiCache();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ error: "Invalid token" }),
    }));

    await expect(notion.loadAllPedidos()).rejects.toThrow("Invalid token");
    expect(signOut).toHaveBeenCalledOnce();
  });
});
