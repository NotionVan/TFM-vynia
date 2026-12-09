import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { computeMetricasCEO, fmtMetricasMsg } from "../api/_briefs.js";

const here = dirname(fileURLToPath(import.meta.url));
const webhookSrc = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");
const briefSrc = readFileSync(join(here, "..", "api", "cron", "telegram-brief.js"), "utf8");
const vercelJson = JSON.parse(readFileSync(join(here, "..", "deploy", "vercel.example.json"), "utf8"));

const HOY = "2026-07-04";
const pedidos = [
  // julio 2026 (mes actual, hasta dia 4)
  { fecha: "2026-07-01", clienteId: "a", importe: 20, estado: "Recogido" },
  { fecha: "2026-07-02", clienteId: "b", importe: 30, estado: "Recogido" },
  { fecha: "2026-07-03", clienteId: "a", importe: 10, estado: "No acude" },
  // junio 2026 (mes anterior): 2 hasta dia 4, 1 despues
  { fecha: "2026-06-02", clienteId: "a", importe: 15, estado: "Recogido" },
  { fecha: "2026-06-03", clienteId: "c", importe: 25, estado: "Recogido" },
  { fecha: "2026-06-20", clienteId: "b", importe: 40, estado: "Incidencia" },
  // julio 2025 (YoY)
  { fecha: "2025-07-10", clienteId: "z", importe: 12, estado: "Recogido" },
];
const altas = [
  { id: "a", alta: "2026-07-01" },
  { id: "b", alta: "2026-06-15" },
  { id: "c", alta: "2025-01-01" },
];

describe("computeMetricasCEO", () => {
  const k = computeMetricasCEO(pedidos, altas, HOY);

  it("mes actual: facturacion excluye No acude, ticket medio sobre validos", () => {
    expect(k.actual.pedidos).toBe(3);
    expect(k.actual.facturacion).toBe(50); // 20+30, el No acude de 10 fuera
    expect(k.actual.ticketMedio).toBe(25);
    expect(k.actual.clientesUnicos).toBe(2);
    expect(k.actual.noAcudePct).toBe(33.3);
  });

  it("mes anterior a misma altura (dia 4) vs completo", () => {
    expect(k.anteriorMismaAltura.pedidos).toBe(2);   // solo 02 y 03 de junio
    expect(k.anteriorMismaAltura.facturacion).toBe(40);
    expect(k.anteriorCompleto.pedidos).toBe(3);      // incluye el del dia 20
    expect(k.anteriorCompleto.facturacion).toBe(80); // Incidencia SI factura
    expect(k.anteriorCompleto.incidenciasPct).toBe(33.3);
  });

  it("comparativa YoY con el mismo mes del año pasado", () => {
    expect(k.mismoMesAñoPasado.pedidos).toBe(1);
    expect(k.mismoMesAñoPasado.facturacion).toBe(12);
  });

  it("nuevos clientes por fecha de alta", () => {
    expect(k.nuevosClientes).toBe(1);           // 'a' en julio
    expect(k.nuevosClientesMesAnterior).toBe(1); // 'b' en junio
  });

  it("recurrencia 90d: clientes con ≥2 pedidos entre los activos", () => {
    // ventana 90d desde 2026-07-04: a(3 pedidos), b(2), c(1) → 2/3 repiten
    expect(k.clientesActivos90d).toBe(3);
    expect(k.recurrencia90d).toBe(66.7);
  });

  it("defensivo: sin datos no divide por cero", () => {
    const vacio = computeMetricasCEO([], [], HOY);
    expect(vacio.actual.facturacion).toBe(0);
    expect(vacio.actual.ticketMedio).toBe(0);
    expect(vacio.recurrencia90d).toBe(0);
  });
});

describe("fmtMetricasMsg", () => {
  it("incluye comparativas, nuevos clientes y aclara que la caja del mostrador va aparte", () => {
    const k = computeMetricasCEO(pedidos, altas, HOY);
    const msg = fmtMetricasMsg(k, [{ nombre: "Brownie", unidades: 8, importe: 24 }]);
    expect(msg).toContain("julio 2026");
    expect(msg).toContain("50.00€");
    expect(msg).toContain("1 nuevos");
    expect(msg).toContain("Brownie: 8 uds");
    expect(msg).toContain("Métricas de encargos"); // /ceo = encargos; la caja SumUp se consulta con /caja
    expect(msg).toContain("/caja");
    expect(msg).toContain("+25%"); // 50 vs 40 a misma altura
  });
});

describe("cableado /ceo + cron mensual", () => {
  it("intent y comandos en el webhook", () => {
    expect(webhookSrc).toMatch(/"consulta_metricas"/);
    expect(webhookSrc).toMatch(/accion === "consulta_metricas"/);
    expect(webhookSrc).toContain('command: "ceo"');
  });

  it("cron mensual dia 1 con metricas del mes CERRADO (anclado al ultimo dia del mes anterior)", () => {
    expect(briefSrc).toMatch(/ceoBrief/);
    expect(briefSrc).toMatch(/addDays\(`\$\{madridToday\(\)\.slice\(0, 7\)\}-01`, -1\)/);
    const cron = vercelJson.crons.find(c => c.path.includes("mode=ceo"));
    expect(cron.schedule).toBe("30 5 1 * *");
  });
});
