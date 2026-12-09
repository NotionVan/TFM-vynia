import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { shouldFireClosing } from "../api/cron/telegram-brief.js";
import { notaUtil } from "../api/_queries.js";
import { detectaFranjaEntrega, splitMananaTarde, CORTE_MANANA_TARDE_HHMM } from "../api/_briefs.js";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "api", "cron", "telegram-brief.js"), "utf8");
const vercelJson = JSON.parse(readFileSync(join(here, "..", "deploy", "vercel.example.json"), "utf8"));

describe("telegram-brief — shouldFireClosing (aviso a la hora de cierre real)", () => {
  const horario = { abierto: true, cierre: "14:00", cierre2: null };

  it("no dispara si el dia esta cerrado", () => {
    expect(shouldFireClosing({ ...horario, abierto: false }, "14:10")).toBe(false);
  });

  it("no dispara antes del cierre", () => {
    expect(shouldFireClosing(horario, "13:59")).toBe(false);
  });

  it("dispara en la ventana [cierre, cierre+30min)", () => {
    expect(shouldFireClosing(horario, "14:00")).toBe(true);
    expect(shouldFireClosing(horario, "14:29")).toBe(true);
  });

  it("no dispara pasada la ventana (evita duplicados en slots posteriores)", () => {
    expect(shouldFireClosing(horario, "14:30")).toBe(false);
    expect(shouldFireClosing(horario, "18:00")).toBe(false);
  });

  it("usa cierre2 (segundo tramo) cuando existe — horario partido", () => {
    const partido = { abierto: true, cierre: "14:00", cierre2: "20:00" };
    expect(shouldFireClosing(partido, "14:10")).toBe(false); // cierre de mediodia NO dispara
    expect(shouldFireClosing(partido, "20:10")).toBe(true);  // cierre final SI
  });

  it("defensivo: horario null, horas malformadas", () => {
    expect(shouldFireClosing(null, "14:10")).toBe(false);
    expect(shouldFireClosing({ abierto: true, cierre: null, cierre2: null }, "14:10")).toBe(false);
    expect(shouldFireClosing({ abierto: true, cierre: "no-es-hora" }, "14:10")).toBe(false);
  });
});

describe("telegram-brief — contratos", () => {
  it("auth dual unificada: verifyCronOrUser de _auth.js (Fase 2: sin copias locales)", () => {
    expect(src).toMatch(/import \{ verifyCronOrUser \} from "\.\.\/_auth\.js"/);
    expect(src).toMatch(/await verifyCronOrUser\(req\)/);
    expect(src).not.toMatch(/function isValidCronSecret/);
  });

  it("modo morning respeta la BD Horario: silencio en dia cerrado sin pedidos, aviso si cerrado CON pedidos", () => {
    expect(src).toMatch(/morningBrief/);
    expect(src).toMatch(/queryHorarioHoy/);
    expect(src).toMatch(/shouldFireClosing/);
    expect(src).toMatch(/dia cerrado sin pedidos/);
    expect(src).toMatch(/figura CERRADO pero hay/);
  });

  it("vercel.json registra ambos crons con schedules correctos", () => {
    const paths = vercelJson.crons.map(c => c.path);
    expect(paths).toContain("/api/cron/telegram-brief?mode=morning");
    expect(paths).toContain("/api/cron/telegram-brief?mode=closing");
    const morning = vercelJson.crons.find(c => c.path.includes("mode=morning"));
    const closing = vercelJson.crons.find(c => c.path.includes("mode=closing"));
    expect(morning.schedule).toBe("0 5 * * *");
    expect(closing.schedule).toBe("*/30 10-20 * * *"); // FIX-56: ampliada para cubrir cierres de mediodia (~14:00)
    // Crons previos preservados
    expect(paths).toContain("/api/cron/backup-daily");
    expect(paths).toContain("/api/cron/reconcile-orphans");
  });
});

describe("notaUtil — nota útil quitando el marcador del bot (FEAT-76)", () => {
  it("preserva la instrucción real del cliente", () => {
    expect(notaUtil("Sin nueces")).toBe("Sin nueces");
    expect(notaUtil("Por la tarde")).toBe("Por la tarde");
  });
  it("quita el marcador 'Creado via bot Telegram' y separadores sobrantes", () => {
    expect(notaUtil("Sin nueces · Creado via bot Telegram")).toBe("Sin nueces");
    expect(notaUtil("Creado via bot Telegram · Para las 10")).toBe("Para las 10");
    expect(notaUtil("Creado via bot Telegram")).toBe(""); // solo marcador → nada útil
  });
  it("vacío / null / solo espacios → ''", () => {
    expect(notaUtil("")).toBe("");
    expect(notaUtil(null)).toBe("");
    expect(notaUtil("   ")).toBe("");
  });
});

describe("morningBrief — notas de pedidos referenciando el pedido (FEAT-76)", () => {
  it("el brief incluye una sección de notas con nº de pedido + cliente + nota", () => {
    expect(src).toMatch(/Notas de pedidos/);
    expect(src).toMatch(/notaUtil\(p\.notas\)/);         // usa la nota limpia
    expect(src).toMatch(/p\.numPedido/);                  // referencia el pedido
    expect(src).toMatch(/esc\(nota\)/);                   // escapa HTML de la nota (FIX-55)
  });
});

describe("detectaFranjaEntrega — franja mañana/tarde de las notas (FEAT-77)", () => {
  it("detecta la mañana con artículo (y variantes)", () => {
    expect(detectaFranjaEntrega("Por la mañana")).toBe("mañana");
    expect(detectaFranjaEntrega("entrega por la MAÑANA")).toBe("mañana");
    expect(detectaFranjaEntrega("lo recoge a primera hora")).toBe("mañana");
    expect(detectaFranjaEntrega("durante la manana")).toBe("mañana"); // sin tilde
  });
  it("detecta la tarde y el mediodía", () => {
    expect(detectaFranjaEntrega("Por la tarde")).toBe("tarde");
    expect(detectaFranjaEntrega("pasará a última hora")).toBe("tarde");
    expect(detectaFranjaEntrega("lo quiere a mediodía")).toBe("mediodía");
    expect(detectaFranjaEntrega("a mediodia")).toBe("mediodía");
  });
  it("NO confunde 'mañana' = día siguiente (sin artículo) ni notas sin franja", () => {
    expect(detectaFranjaEntrega("lo recoge mañana")).toBe(null);
    expect(detectaFranjaEntrega("mañana sin nueces")).toBe(null);
    expect(detectaFranjaEntrega("Sin nueces")).toBe(null);
    expect(detectaFranjaEntrega("")).toBe(null);
    expect(detectaFranjaEntrega(null)).toBe(null);
  });
  it("el brief matinal sube la franja a la sección de Recogidas (contrato)", () => {
    expect(src).toMatch(/detectaFranjaEntrega\(notaUtil\(p\.notas\)\)/); // sobre la nota limpia
    expect(src).toMatch(/<b>Recogidas:<\/b>/);                          // sección unificada
    expect(src).toMatch(/por la \$\{franja\}/);                         // wa.me con la franja
  });
});

// FEAT-92: separar el resumen de pedidos del día en mañana/tarde (petición de
// Elena vía /fallo, 12-ago-2026, issue Sentry VYNIA-GESTION-PEDIDOS-A).
describe("morningBrief — Recogidas separadas en 🌅 Mañana / 🌇 Tarde (FEAT-92)", () => {
  it("usa splitMananaTarde (criterio de corte compartido, no reinventado en el cron)", () => {
    expect(src).toMatch(/import \{[^}]*splitMananaTarde[^}]*\} from "\.\.\/_briefs\.js"/);
    expect(src).toMatch(/splitMananaTarde\(activos\.filter\(p => p\.hora\)\)/);
  });

  it("renderiza dos bloques con cabecera 🌅 Mañana y 🌇 Tarde", () => {
    expect(src).toMatch(/<b>🌅 Mañana<\/b>/);
    expect(src).toMatch(/<b>🌇 Tarde<\/b>/);
  });

  it("dentro de cada bloque, los pedidos con franja 'tarde' van al bloque tarde y el resto (mañana/mediodía) al bloque mañana", () => {
    expect(src).toMatch(/manFranja = conFranja\.filter\(x => x\.franja !== "tarde"\)/);
    expect(src).toMatch(/tarFranja = conFranja\.filter\(x => x\.franja === "tarde"\)/);
  });

  it("el encabezado de Recogidas advierte que el corte es un criterio provisional a validar", () => {
    expect(src).toMatch(/criterio provisional a validar/);
  });
});

describe("splitMananaTarde — comportamiento real (compartido bot + brief)", () => {
  it("clasifica por CORTE_MANANA_TARDE_HHMM y deja aparte los sin hora", () => {
    const pedidos = [
      { id: 1, hora: "08:00" },
      { id: 2, hora: "14:00" },
      { id: 3, hora: null },
    ];
    const { manana, tarde, sinHora } = splitMananaTarde(pedidos);
    expect(manana.map(p => p.id)).toEqual([1]);
    expect(tarde.map(p => p.id)).toEqual([2]); // >= corte -> tarde
    expect(sinHora.map(p => p.id)).toEqual([3]);
  });

  it("CORTE_MANANA_TARDE_HHMM es explícito y documentado como propuesta, no cerrado", () => {
    expect(CORTE_MANANA_TARDE_HHMM).toBe("14:00");
    const briefsSrc = readFileSync(join(here, "..", "api", "_briefs.js"), "utf8");
    expect(briefsSrc).toMatch(/PROPUESTA/);
  });
});
