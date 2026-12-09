import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { firmaLista } from "../src/hooks/usePedidos.js";

// PERF-24 (antes PERF-12): guarda de igualdad antes de `setPedidos` en el
// camino skipEnrich de `usePedidos.js`. Se replica el reducer aquí para poder
// probar el comportamiento, pero la firma se IMPORTA del módulo real, así que
// si producción cambia su criterio estos tests lo ven.
//
// El heurístico original comparaba longitud + primer y último id, y tenía un
// falso negativo grave: un cambio de estado en mitad de la lista no alteraba
// ninguna de las tres cosas y la respuesta buena se descartaba. Un pedido
// marcado como recogido desde otro dispositivo o desde el bot no llegaba nunca
// a la pantalla. Ese es el caso que da nombre al último bloque.

function mergeSkipEnrich(prev, mapped) {
  const prevMap = {};
  for (const p of prev) { prevMap[p.id] = p; }
  const mappedIds = new Set(mapped.map(p => p.id));
  const merged = mapped.map(p => {
    const existing = prevMap[p.id];
    if (existing && (existing.productos || existing.importe)) {
      return { ...p, productos: existing.productos, importe: existing.importe };
    }
    return p;
  });
  for (const p of prev) {
    if (!mappedIds.has(p.id)) merged.unshift(p);
  }
  if (prev.length === merged.length && prev.length > 0 && firmaLista(prev) === firmaLista(merged)) {
    return prev;
  }
  return merged;
}

const pedido = (id, extra = {}) => ({
  id, estado: "Sin empezar", pagado: false, fecha: "2026-09-07T10:00:00",
  numPedido: 100, notas: "", ...extra,
});

describe("la guarda conserva la referencia cuando NADA cambia", () => {
  it("misma lista → misma referencia (evita re-renders en cascada)", () => {
    const prev = [
      pedido("a", { importe: 10 }),
      pedido("b", { estado: "En preparación", importe: 20 }),
      pedido("c", { estado: "Recogido", importe: 30 }),
    ];
    const mapped = [
      pedido("a"),
      pedido("b", { estado: "En preparación" }),
      pedido("c", { estado: "Recogido" }),
    ];
    expect(mergeSkipEnrich(prev, mapped)).toBe(prev);
  });

  it("prev vacío no entra en la guarda", () => {
    const next = mergeSkipEnrich([], []);
    expect(Array.isArray(next)).toBe(true);
    expect(next.length).toBe(0);
  });
});

describe("la guarda NO se traga los cambios reales", () => {
  it("EL CASO QUE ANTES FALLABA: cambia el estado de un pedido del MEDIO", () => {
    const prev = [pedido("a"), pedido("b"), pedido("c")];
    const mapped = [pedido("a"), pedido("b", { estado: "Recogido" }), pedido("c")];
    const next = mergeSkipEnrich(prev, mapped);
    // Con el heurístico viejo esto devolvía `prev` y el cambio no se veía nunca.
    expect(next).not.toBe(prev);
    expect(next[1].estado).toBe("Recogido");
  });

  it("cambia `pagado` de un pedido del medio", () => {
    const prev = [pedido("a"), pedido("b"), pedido("c")];
    const mapped = [pedido("a"), pedido("b", { pagado: true }), pedido("c")];
    expect(mergeSkipEnrich(prev, mapped)).not.toBe(prev);
  });

  it("cambia la hora de entrega de un pedido del medio", () => {
    const prev = [pedido("a"), pedido("b"), pedido("c")];
    const mapped = [pedido("a"), pedido("b", { fecha: "2026-09-07T18:30:00" }), pedido("c")];
    expect(mergeSkipEnrich(prev, mapped)).not.toBe(prev);
  });

  it("aparece o cambia una nota", () => {
    const prev = [pedido("a"), pedido("b")];
    const mapped = [pedido("a"), pedido("b", { notas: "Sin nueces" })];
    expect(mergeSkipEnrich(prev, mapped)).not.toBe(prev);
  });
});

describe("los casos que el heurístico viejo ya cubría siguen cubiertos", () => {
  it("inserción → referencia nueva", () => {
    const prev = [pedido("a"), pedido("b")];
    const next = mergeSkipEnrich(prev, [pedido("a"), pedido("b"), pedido("c")]);
    expect(next).not.toBe(prev);
    expect(next.length).toBe(3);
  });

  it("cambia el primer id → referencia nueva", () => {
    const prev = [pedido("a"), pedido("b")];
    expect(mergeSkipEnrich(prev, [pedido("z"), pedido("b")])).not.toBe(prev);
  });

  it("cambia el último id → referencia nueva", () => {
    const prev = [pedido("a"), pedido("b")];
    expect(mergeSkipEnrich(prev, [pedido("a"), pedido("z")])).not.toBe(prev);
  });

  it("las entradas optimistas que la API aún no devuelve se preservan", () => {
    const prev = [pedido("opt-1", { optimistic: true }), pedido("a")];
    const next = mergeSkipEnrich(prev, [pedido("a"), pedido("b")]);
    expect(next).not.toBe(prev);
    expect(next.find(p => p.id === "opt-1")).toBeTruthy();
    expect(next.length).toBe(3);
  });
});

describe("firmaLista — la función real de producción", () => {
  it("no mira productos ni importe: en skipEnrich se heredan del estado previo", () => {
    // Si los mirara, cada revalidación parecería un cambio y la guarda no
    // serviría de nada.
    const a = [pedido("a", { productos: "2x Brownie", importe: 11 })];
    const b = [pedido("a", { productos: "", importe: 0 })];
    expect(firmaLista(a)).toBe(firmaLista(b));
  });

  it("distingue dos pedidos que solo difieren en el estado", () => {
    expect(firmaLista([pedido("a")])).not.toBe(firmaLista([pedido("a", { estado: "Recogido" })]));
  });

  it("es estable: la misma lista da la misma firma", () => {
    const lista = [pedido("a"), pedido("b", { pagado: true })];
    expect(firmaLista(lista)).toBe(firmaLista(lista));
  });
});

describe("contrato de código", () => {
  it("usePedidos.js usa la firma de contenido, no el heurístico de primer/último id", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "hooks", "usePedidos.js"), "utf8");
    expect(src).toMatch(/firmaLista\(prev\) === firmaLista\(merged\)/);
    // La forma vieja descartaba cambios de estado en mitad de la lista.
    expect(src).not.toMatch(/prev\[0\]\?\.id\s*===\s*merged\[0\]\?\.id/);
  });

  it("la guarda sigue aplicándose SOLO al camino de revalidación silenciosa", () => {
    const src = fs.readFileSync(path.join(process.cwd(), "src", "hooks", "usePedidos.js"), "utf8");
    const i = src.indexOf("if (skipEnrich)");
    const j = src.indexOf("firmaLista(prev)");
    expect(i).toBeGreaterThan(-1);
    expect(j).toBeGreaterThan(i);
  });
});
