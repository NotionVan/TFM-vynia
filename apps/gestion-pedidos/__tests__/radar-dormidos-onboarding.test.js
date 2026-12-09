import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { computeDormidos, fmtDormidosMsg, fmtHorarioSemanaMsg } from "../api/_briefs.js";

const here = dirname(fileURLToPath(import.meta.url));
const webhookSrc = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");
const briefSrc = readFileSync(join(here, "..", "api", "cron", "telegram-brief.js"), "utf8");
const vercelJson = JSON.parse(readFileSync(join(here, "..", "deploy", "vercel.example.json"), "utf8"));

const HOY = "2026-07-04";
// Cliente quincenal que dejo de venir hace 45 dias
const dormido = {
  id: "c1", nombre: "Rosa Fuertes", telefono: "612345678",
  fechas: ["2026-03-01", "2026-03-15", "2026-04-01", "2026-04-15", "2026-05-20"],
  importeTotal: 120.505,
};

describe("computeDormidos — deteccion de clientes dormidos", () => {
  it("detecta un recurrente quincenal que lleva >2x su cadencia sin pedir", () => {
    const out = computeDormidos([dormido], HOY);
    expect(out).toHaveLength(1);
    expect(out[0].nombre).toBe("Rosa Fuertes");
    expect(out[0].cadenciaDias).toBe(16); // gaps [14,14,17,35] (par) → mediana (14+17)/2 = 15.5 → round 16
    expect(out[0].diasSinPedir).toBe(45);
    expect(out[0].ultimoPedido).toBe("2026-05-20");
    expect(out[0].importeTotal).toBe(120.51); // redondeado a 2 decimales
  });

  it("NO marca a un cliente al dia (pidio dentro de su cadencia)", () => {
    const activo = { ...dormido, fechas: [...dormido.fechas, "2026-06-25"] };
    expect(computeDormidos([activo], HOY)).toHaveLength(0);
  });

  it("suelo de 21 dias: un cliente semanal que falta 15 dias NO salta (evita falsas alarmas)", () => {
    const semanal = {
      id: "c2", nombre: "Ana", telefono: null, importeTotal: 50,
      fechas: ["2026-05-29", "2026-06-05", "2026-06-12", "2026-06-19"], // cadencia 7d, sin pedir 15d
    };
    expect(computeDormidos([semanal], HOY)).toHaveLength(0); // 15 < max(14, 21)
    const semanal22 = { ...semanal, fechas: ["2026-05-22", "2026-05-29", "2026-06-05", "2026-06-12"] }; // 22d sin pedir
    expect(computeDormidos([semanal22], HOY)).toHaveLength(1);
  });

  it("ignora esporadicos: <3 pedidos o cadencia >60 dias", () => {
    const dosPedidos = { id: "a", nombre: "X", fechas: ["2026-01-01", "2026-02-01"], importeTotal: 10 };
    const trimestral = { id: "b", nombre: "Y", fechas: ["2025-09-01", "2025-12-01", "2026-03-01"], importeTotal: 10 };
    expect(computeDormidos([dosPedidos, trimestral], HOY)).toHaveLength(0);
  });

  it("ignora perdidos antiguos: >180 dias sin pedir no se repite en cada radar", () => {
    const perdido = {
      id: "c", nombre: "Z", importeTotal: 10,
      fechas: ["2025-10-01", "2025-10-15", "2025-11-01", "2025-12-01"],
    };
    expect(computeDormidos([perdido], HOY)).toHaveLength(0);
  });

  it("ordena por importe acumulado desc y capea a 12", () => {
    const base = { fechas: dormido.fechas };
    const muchos = Array.from({ length: 20 }, (_, i) => ({
      ...base, id: `c${i}`, nombre: `Cliente ${i}`, telefono: null, importeTotal: i * 10,
    }));
    const out = computeDormidos(muchos, HOY);
    expect(out).toHaveLength(12);
    expect(out[0].importeTotal).toBe(190);
    expect(out[0].importeTotal).toBeGreaterThan(out[11].importeTotal);
  });

  it("defensivo: lista vacia, null, fechas duplicadas", () => {
    expect(computeDormidos([], HOY)).toEqual([]);
    expect(computeDormidos(null, HOY)).toEqual([]);
    const dup = { ...dormido, fechas: [...dormido.fechas, "2026-05-20", "2026-05-20"] };
    expect(computeDormidos([dup], HOY)).toHaveLength(1); // dedupe interno
  });
});

describe("fmtDormidosMsg", () => {
  it("con dormidos: lista con cadencia, dias y link wa.me de reactivacion", () => {
    const msg = fmtDormidosMsg(computeDormidos([dormido], HOY));
    expect(msg).toContain("Rosa Fuertes");
    expect(msg).toContain("wa.me/34612345678");
    expect(msg).toContain(encodeURIComponent("Te echamos de menos").slice(0, 20));
  });

  it("sin dormidos: heartbeat positivo (no silencio)", () => {
    expect(fmtDormidosMsg([])).toContain("Nadie dormido");
  });
});

describe("onboarding del bot (FEAT-66)", () => {
  it("comandos nativos registrados via setMyCommands en setup", () => {
    expect(webhookSrc).toMatch(/setMyCommands/);
    for (const c of ["hoy", "manana", "produccion", "facturacion", "sobra", "dormidos", "ayuda"]) {
      expect(webhookSrc).toContain(`command: "${c}"`);
    }
  });

  it("fast-path de comandos SIN llamada a la IA (cmdIntent corta classifyIntent)", () => {
    expect(webhookSrc).toMatch(/commandToIntent/);
    expect(webhookSrc).toMatch(/cmdIntent \|\| await classifyIntent/);
  });

  it("/start responde bienvenida y soporta sufijo @botname", () => {
    expect(webhookSrc).toMatch(/BIENVENIDA/);
    expect(webhookSrc).toMatch(/accion === "start"/);
    expect(webhookSrc).toMatch(/\(\?:@\\w\+\)\?/);
  });

  it("chat privado no autorizado: aviso al grupo con user_id (dedupe warm), no silencio", () => {
    expect(webhookSrc).toMatch(/_unauthNotified/);
    expect(webhookSrc).toMatch(/Chat no autorizado con el bot/);
    expect(webhookSrc).toMatch(/TG_USERS en api\/_telegram\.js/); // FIX-86: el alta se hace en la fuente unica
  });
});

describe("consulta de horario semanal (FEAT-68)", () => {
  const semana = [
    { dia: 0, abierto: true, apertura: "9:00", cierre: "14:00", apertura2: "17:00", cierre2: "20:00" },
    { dia: 1, abierto: true, apertura: "9:00", cierre: "14:00", apertura2: null, cierre2: null },
    null, // dia sin pagina en la BD
    { dia: 3, abierto: false, apertura: null, cierre: null, apertura2: null, cierre2: null },
    { dia: 4, abierto: true, apertura: "9:00", cierre: "14:00", apertura2: null, cierre2: null },
    { dia: 5, abierto: false },
    { dia: 6, abierto: false },
  ];

  it("formatea horario partido, simple, cerrado y dias sin datos", () => {
    const msg = fmtHorarioSemanaMsg(semana, 1);
    expect(msg).toContain("Lunes: 9:00–14:00 y 17:00–20:00");
    expect(msg).toContain("<b>Martes (hoy)</b>: 9:00–14:00");
    expect(msg).toContain("Miércoles: cerrado"); // null → cerrado
    expect(msg).toContain("Jueves: cerrado");
    expect(msg).toContain("Sábado: cerrado");
  });

  it("intent y comando /horario cableados en el webhook", () => {
    expect(webhookSrc).toMatch(/"consulta_horario"/);
    expect(webhookSrc).toMatch(/accion === "consulta_horario"/);
    expect(webhookSrc).toMatch(/horario: \{ accion: "consulta_horario" \}/);
    expect(webhookSrc).toContain('command: "horario"');
  });
});

describe("radar como cron quincenal", () => {
  it("mode=dormidos con heartbeat y registrado en vercel.json (dias 1 y 15)", () => {
    expect(briefSrc).toMatch(/dormidosBrief/);
    expect(briefSrc).toMatch(/mode === "dormidos"/);
    const cron = vercelJson.crons.find(c => c.path.includes("mode=dormidos"));
    expect(cron.schedule).toBe("0 6 1,15 * *");
  });
});
