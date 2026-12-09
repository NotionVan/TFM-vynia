import { describe, it, expect } from "vitest";
import { weekdayIndexMadrid, parseNombreDia, proximoDiaSemana, tablaDiasProximos, addDays } from "../api/_dates.js";

// ─── FIX-66: bug real (2026-07-12, pedido de Raquel Almeida) ───
// El bot le pidió al LLM que calculase él mismo la fecha de "el viernes" y se
// equivocó (17-jul viernes → lo puso el sábado 18-jul). Estas funciones son
// la corrección DETERMINISTA: el código decide la fecha, el LLM solo dice qué
// día de la semana mencionó el cliente.

describe("weekdayIndexMadrid — día de la semana en Europe/Madrid", () => {
  it("2026-07-17 es viernes (el caso real del bug)", () => {
    expect(weekdayIndexMadrid("2026-07-17")).toBe(5);
  });
  it("2026-07-18 es sábado", () => {
    expect(weekdayIndexMadrid("2026-07-18")).toBe(6);
  });
  it("2026-07-12 es domingo", () => {
    expect(weekdayIndexMadrid("2026-07-12")).toBe(0);
  });
  it("2026-07-13 es lunes", () => {
    expect(weekdayIndexMadrid("2026-07-13")).toBe(1);
  });
});

describe("parseNombreDia — nombre de día → índice, tolerante a acentos/mayúsculas", () => {
  it("nombres exactos en minúsculas", () => {
    expect(parseNombreDia("viernes")).toBe(5);
    expect(parseNombreDia("domingo")).toBe(0);
    expect(parseNombreDia("miercoles")).toBe(3);
  });
  it("con tilde y mayúsculas", () => {
    expect(parseNombreDia("Viernes")).toBe(5);
    expect(parseNombreDia("MIÉRCOLES")).toBe(3);
    expect(parseNombreDia("Sábado")).toBe(6);
  });
  it("abreviatura de 3 letras", () => {
    expect(parseNombreDia("vie")).toBe(5);
    expect(parseNombreDia("lun")).toBe(1);
  });
  it("texto vacío, null o que no matchea → null", () => {
    expect(parseNombreDia(null)).toBeNull();
    expect(parseNombreDia("")).toBeNull();
    expect(parseNombreDia("mañana")).toBeNull();
    expect(parseNombreDia("2026-07-17")).toBeNull();
  });
});

describe("proximoDiaSemana — próxima fecha (>= desde) de ese día de la semana", () => {
  it("el caso real del bug: domingo 12-jul + 'viernes' → 2026-07-17 (NO 18)", () => {
    expect(proximoDiaSemana("2026-07-12", parseNombreDia("viernes"))).toBe("2026-07-17");
  });
  it("si 'desde' ya es ese día de la semana, devuelve 'desde' (hoy)", () => {
    expect(proximoDiaSemana("2026-07-17", parseNombreDia("viernes"))).toBe("2026-07-17");
  });
  it("cruza el fin de semana correctamente (viernes → próximo lunes)", () => {
    expect(proximoDiaSemana("2026-07-17", parseNombreDia("lunes"))).toBe("2026-07-20");
  });
  it("cruza cambio de mes", () => {
    // 2026-07-31 es viernes; "el domingo" siguiente cae en agosto
    expect(weekdayIndexMadrid("2026-07-31")).toBe(5);
    expect(proximoDiaSemana("2026-07-31", parseNombreDia("domingo"))).toBe("2026-08-02");
  });
});

describe("tablaDiasProximos — grounding para el prompt del LLM", () => {
  it("incluye hoy/mañana/pasado mañana etiquetados y el nombre de día correcto", () => {
    const tabla = tablaDiasProximos("2026-07-12");
    const filas = tabla.split("\n");
    expect(filas[0]).toBe("domingo (hoy): 2026-07-12");
    expect(filas[1]).toBe("lunes (mañana): 2026-07-13");
    expect(filas[2]).toBe("martes (pasado mañana): 2026-07-14");
    expect(filas[5]).toBe("viernes: 2026-07-17");
  });
  it("por defecto cubre 8 días", () => {
    expect(tablaDiasProximos("2026-07-12").split("\n")).toHaveLength(8);
  });
  it("respeta el parámetro `dias`", () => {
    expect(tablaDiasProximos("2026-07-12", 3).split("\n")).toHaveLength(3);
  });
  it("todas las fechas de la tabla son consecutivas (addDays)", () => {
    const filas = tablaDiasProximos("2026-07-12", 4).split("\n").map(f => f.split(": ")[1]);
    expect(filas).toEqual([
      "2026-07-12", addDays("2026-07-12", 1), addDays("2026-07-12", 2), addDays("2026-07-12", 3),
    ]);
  });
});
