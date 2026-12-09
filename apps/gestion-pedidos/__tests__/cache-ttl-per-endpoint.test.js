import { describe, it, expect } from "vitest";
import { ttlForPath } from "../src/api.js";

// PERF-09: TTL per endpoint, aligned with server-side cache.
describe("ttlForPath (PERF-09)", () => {
  it("pedidos list → 10s", () => {
    expect(ttlForPath("/pedidos?filter=todos")).toBe(10000);
    expect(ttlForPath("/pedidos?filter=pendientes")).toBe(10000);
    expect(ttlForPath("/pedidos?fecha=2026-04-25")).toBe(10000);
  });

  it("pedidos by id (PATCH path) → 10s under pedidos rule", () => {
    expect(ttlForPath("/pedidos/abc-123")).toBe(10000);
  });

  it("produccion → 60s (incl. rango + surplus)", () => {
    expect(ttlForPath("/produccion?fecha=2026-04-25")).toBe(60000);
    expect(ttlForPath("/produccion?fecha=2026-04-25&rango=7")).toBe(60000);
    expect(ttlForPath("/produccion?surplus=true&fecha=2026-04-25")).toBe(60000);
  });

  it("catalogo (/registros?productos=true) → 300s", () => {
    expect(ttlForPath("/registros?productos=true")).toBe(300000);
  });

  it("registros generic (NOT catalogo) → default 45s", () => {
    expect(ttlForPath("/registros?pedidoId=abc")).toBe(45000);
    expect(ttlForPath("/registros?orphans=true")).toBe(45000);
  });

  it("tracking → 15s", () => {
    expect(ttlForPath("/tracking?tel=612345678")).toBe(15000);
  });

  it("horario → 300s", () => {
    expect(ttlForPath("/horario")).toBe(300000);
  });

  it("unknown path falls back to default 45s", () => {
    expect(ttlForPath("/some-unknown-endpoint")).toBe(45000);
    expect(ttlForPath("/health")).toBe(45000);
  });

  it("catalogo rule comes BEFORE generic /registros (order matters)", () => {
    // If the order were reversed, /registros?productos=true would match the
    // generic rule first. Verify catalogo TTL stays at 300s.
    expect(ttlForPath("/registros?productos=true")).toBe(300000);
    expect(ttlForPath("/registros?productos=true&_t=123")).toBe(300000);
  });
});
