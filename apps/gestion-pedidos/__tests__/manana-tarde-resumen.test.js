import { describe, it, expect } from "vitest";
import { splitMananaTarde, CORTE_MANANA_TARDE_HHMM } from "../api/_briefs.js";
import { fmtPedidosList } from "../api/telegram-webhook.js";

// ─── FEAT-92: separar el resumen de pedidos del día en mañana/tarde ───
// Petición de Elena vía /fallo el 12-ago-2026 (issue Sentry
// VYNIA-GESTION-PEDIDOS-A): "separar en el resumen de los pedidos del día
// los que son por la mañana y los que son por la tarde". Sin criterio de
// corte confirmado por Elena/Javi — CORTE_MANANA_TARDE_HHMM es una
// PROPUESTA (14:00), no una decisión cerrada.

describe("CORTE_MANANA_TARDE_HHMM — criterio provisional", () => {
  it("es una constante única, fácil de cambiar en un solo sitio", () => {
    expect(CORTE_MANANA_TARDE_HHMM).toBe("14:00");
  });
});

describe("splitMananaTarde — reparto puro por hora de corte", () => {
  it("reparte pedidos con hora antes/después del corte en manana/tarde", () => {
    const pedidos = [
      { id: 1, hora: "09:30" },
      { id: 2, hora: "13:59" },
      { id: 3, hora: "14:00" },
      { id: 4, hora: "18:00" },
    ];
    const { manana, tarde, sinHora } = splitMananaTarde(pedidos);
    expect(manana.map(p => p.id)).toEqual([1, 2]);
    expect(tarde.map(p => p.id)).toEqual([3, 4]); // el corte exacto (14:00) cae en tarde
    expect(sinHora).toEqual([]);
  });

  it("pedidos sin hora van a sinHora, no se pierden", () => {
    const pedidos = [{ id: 1, hora: null }, { id: 2, hora: "10:00" }, { id: 3 }];
    const { manana, sinHora } = splitMananaTarde(pedidos);
    expect(manana.map(p => p.id)).toEqual([2]);
    expect(sinHora.map(p => p.id)).toEqual([1, 3]);
  });

  it("ordena cada bucket por hora ascendente, independientemente del orden de entrada", () => {
    const pedidos = [{ id: "b", hora: "11:00" }, { id: "a", hora: "09:00" }, { id: "d", hora: "20:00" }, { id: "c", hora: "16:00" }];
    const { manana, tarde } = splitMananaTarde(pedidos);
    expect(manana.map(p => p.id)).toEqual(["a", "b"]);
    expect(tarde.map(p => p.id)).toEqual(["c", "d"]);
  });

  it("acepta un corte custom distinto del default", () => {
    const pedidos = [{ id: 1, hora: "10:00" }, { id: 2, hora: "11:30" }];
    const { manana, tarde } = splitMananaTarde(pedidos, "11:00");
    expect(manana.map(p => p.id)).toEqual([1]);
    expect(tarde.map(p => p.id)).toEqual([2]);
  });

  it("defensivo: lista vacía o undefined", () => {
    expect(splitMananaTarde([])).toEqual({ manana: [], tarde: [], sinHora: [] });
    expect(splitMananaTarde(undefined)).toEqual({ manana: [], tarde: [], sinHora: [] });
  });
});

describe("fmtPedidosList — resumen '/hoy' separado en Mañana/Tarde (comportamiento real)", () => {
  const base = { numPedido: null, estado: "Sin empezar", importe: 0, cliente: "Cliente" };

  it("sin pedidos → mensaje simple, sin secciones", () => {
    expect(fmtPedidosList("2026-08-12", [])).toBe("Sin pedidos para el 2026-08-12.");
  });

  it("separa en secciones 🌅 Mañana / 🌇 Tarde / Sin hora asignada", () => {
    const pedidos = [
      { ...base, cliente: "Ana", hora: "09:00" },
      { ...base, cliente: "Bea", hora: "17:00" },
      { ...base, cliente: "Caro", hora: null },
    ];
    const msg = fmtPedidosList("2026-08-12", pedidos);
    expect(msg).toContain("🌅 Mañana");
    expect(msg).toContain("🌇 Tarde");
    expect(msg).toContain("Sin hora asignada");
    // Cada cliente aparece bajo su seccion correcta (orden: manana, tarde, sin hora)
    const idxManana = msg.indexOf("🌅 Mañana");
    const idxTarde = msg.indexOf("🌇 Tarde");
    const idxSinHora = msg.indexOf("Sin hora asignada");
    const idxAna = msg.indexOf("Ana");
    const idxBea = msg.indexOf("Bea");
    const idxCaro = msg.indexOf("Caro");
    expect(idxManana).toBeLessThan(idxAna);
    expect(idxAna).toBeLessThan(idxTarde);
    expect(idxTarde).toBeLessThan(idxBea);
    expect(idxBea).toBeLessThan(idxSinHora);
    expect(idxSinHora).toBeLessThan(idxCaro);
  });

  it("omite una sección si queda vacía (todos con hora de mañana)", () => {
    const pedidos = [{ ...base, cliente: "Ana", hora: "09:00" }];
    const msg = fmtPedidosList("2026-08-12", pedidos);
    expect(msg).toContain("🌅 Mañana");
    expect(msg).not.toContain("🌇 Tarde");
    expect(msg).not.toContain("Sin hora asignada");
  });

  it("el encabezado menciona el criterio como provisional/a validar", () => {
    const pedidos = [{ ...base, cliente: "Ana", hora: "09:00" }];
    const msg = fmtPedidosList("2026-08-12", pedidos);
    expect(msg).toMatch(/corte 14:00/);
    expect(msg.toLowerCase()).toContain("provisional");
  });

  it("respeta el tope global de 25 líneas mostradas y avisa del resto", () => {
    const pedidos = Array.from({ length: 30 }, (_, i) => ({ ...base, cliente: `C${i}`, hora: "09:00" }));
    const msg = fmtPedidosList("2026-08-12", pedidos);
    expect(msg).toContain("… y 5 más");
  });
});
