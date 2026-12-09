// Demo pública (TFM): con VITE_DEMO=true la app arranca SIN login y con los datos en memoria;
// sin esa variable todo sigue como siempre (puerta de login y datos reales).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";

vi.mock("@number-flow/react", () => ({ default: ({ value }) => <span>{value}</span> }));

beforeEach(() => {
  vi.resetModules();
  // La demo no tiene backend: cualquier fetch contra /api/* sería un fallo.
  globalThis.fetch = vi.fn(() => Promise.reject(new Error("sin red en el test")));
  window.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia ??= () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  window.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  window.scrollTo = () => {};
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("esModoDemo", () => {
  it("solo es true con VITE_DEMO exactamente 'true'", async () => {
    const { esModoDemo } = await import("../src/lib/demo.js");
    expect(esModoDemo({ VITE_DEMO: "true" })).toBe(true);
    for (const v of [undefined, "", "false", "1", "TRUE", "yes"]) {
      expect(esModoDemo({ VITE_DEMO: v })).toBe(false);
    }
    expect(esModoDemo(undefined)).toBe(false);
    expect(esModoDemo({})).toBe(false);
  });
});

describe("App con VITE_DEMO=true", () => {
  it("salta el login, pinta los pedidos de ejemplo y no llama a /api", async () => {
    vi.stubEnv("VITE_DEMO", "true");
    const { default: App } = await import("../src/App.jsx");
    render(<App />);
    await waitFor(() => expect(screen.getAllByText(/María García/).length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /enlace|acceder|entrar/i })).toBeNull();
    const aApi = globalThis.fetch.mock.calls.filter(([u]) => String(u).includes("/api/"));
    expect(aApi).toEqual([]);
  });
});

describe("App sin VITE_DEMO", () => {
  it("sigue pidiendo login (supabase no configurado en test: pantalla de acceso)", async () => {
    vi.stubEnv("VITE_DEMO", "");
    const { default: App } = await import("../src/App.jsx");
    render(<App />);
    await waitFor(() => expect(screen.getByRole("button", { name: /enlace|acceder|entrar/i })).toBeTruthy());
    expect(screen.queryByText(/María García/)).toBeNull();
  });
});
