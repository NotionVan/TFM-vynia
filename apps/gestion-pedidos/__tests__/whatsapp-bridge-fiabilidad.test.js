import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { waLink } from "../api/_queries.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = p => readFileSync(join(here, "..", ...p.split("/")), "utf8");
const webhookSrc = read("api/telegram-webhook.js");
const briefSrc = read("api/cron/telegram-brief.js");
const backupSrc = read("api/cron/backup-daily.js");
const registrosSrc = read("api/registros.js");
const pedidosWriteSrc = read("api/_pedidos-write.js");
const queriesSrc = read("api/_queries.js");

describe("waLink server-side (puente WhatsApp)", () => {
  it("normaliza igual que el frontend: prefijo 34, quita separadores, respeta +", () => {
    expect(waLink("612 345 678")).toBe("https://wa.me/34612345678");
    expect(waLink("+34612345678")).toBe("https://wa.me/34612345678");
    expect(waLink("34612345678")).toBe("https://wa.me/34612345678");
    expect(waLink("612-345-678")).toBe("https://wa.me/34612345678");
  });

  it("añade el mensaje prellenado URL-encoded", () => {
    const link = waLink("612345678", "¡Hola! Tu pedido está listo");
    expect(link).toContain("?text=");
    expect(link).toContain(encodeURIComponent("¡Hola! Tu pedido está listo"));
  });

  it("devuelve null sin telefono (el caller omite el link)", () => {
    expect(waLink(null)).toBeNull();
    expect(waLink("")).toBeNull();
    expect(waLink("   ")).toBeNull();
  });

  it("hardening: solo digitos en el numero final, null si queda corto", () => {
    expect(waLink('612"onclick=345678')).toBe("https://wa.me/34612345678");
    expect(waLink("abc")).toBeNull();
    expect(waLink("12x3")).toBeNull();
  });
});

describe("FEAT-62: backup vigilado", () => {
  it("backup-daily importa notifyTelegram y alerta en ambos paths de error", () => {
    expect(backupSrc).toMatch(/import \{ notifyTelegram \}/);
    expect(backupSrc).toMatch(/backup nocturno FALLO[\s\S]*Lectura de Notion/);
    expect(backupSrc).toMatch(/backup nocturno FALLO[\s\S]*Subida a Blob/);
  });

  it("heartbeat SIEMPRE en exito (OK o con ANOMALIAS)", () => {
    expect(backupSrc).toMatch(/backup nocturno OK/);
    expect(backupSrc).toMatch(/backup nocturno con ANOMALÍAS/);
  });

  it("integridad vs ayer: umbral 50% tamaño y 20% por BD con minimo 20 records", () => {
    expect(backupSrc).toMatch(/todaySizeBytes < yBlob\.size \* 0\.5/);
    expect(backupSrc).toMatch(/yCount >= 20 && todayCount < yCount \* 0\.8/);
  });

  it("la comparacion de counts es no-fatal (download fallido degrada, no rompe)", () => {
    expect(backupSrc).toMatch(/backup\.integrity_download_failed/);
    expect(backupSrc).toMatch(/backup\.integrity_failed/);
  });

  it("las alertas Telegram nunca rompen el backup (catch en cada notify)", () => {
    const notifies = backupSrc.match(/notifyTelegram\([^;]+\)\.catch\(\(\) => \{\}\)/g) || [];
    expect(notifies.length).toBeGreaterThanOrEqual(4);
  });
});

describe("FEAT-63: alerta inmediata de pedidos rotos", () => {
  it("createRegistrosBatch alerta si failed>0, repairFailed>0 o created=0 (compartido app+bot)", () => {
    expect(pedidosWriteSrc).toMatch(/import \{ notifyTelegram, esc \}/);
    expect(pedidosWriteSrc).toMatch(/failed\.length > 0 \|\| repairFailCount > 0 \|\| created === 0/);
    expect(pedidosWriteSrc).toMatch(/Pedido con productos incompletos/);
  });

  it("la alerta no rompe el flujo (catch)", () => {
    expect(pedidosWriteSrc).toMatch(/notifyTelegram\(parts\.join\("\\n"\)\)\.catch\(\(\) => \{\}\)/);
  });
});

describe("FEAT-64: puente WhatsApp en briefs y bot", () => {
  it("brief matinal: recogidas con hora llevan link wa.me prellenado", () => {
    expect(briefSrc).toMatch(/waLink\(p\.telefono, `¡Buenos días!/);
    expect(briefSrc).toMatch(/avisar 📲/);
  });

  it("aviso de cierre: pendientes con link wa.me de recordatorio", () => {
    expect(briefSrc).toMatch(/sigue pendiente de recoger/);
  });

  it("bot: wa.me al marcar Listo para recoger (solo ese estado)", () => {
    expect(webhookSrc).toMatch(/estado === "Listo para recoger"[\s\S]{0,200}waLink\(pedido\.telefono/);
  });

  it("bot: confirmacion wa.me al crear pedido (helper compartido en ambos paths)", () => {
    expect(webhookSrc).toMatch(/function buildCreatedMsg/);
    // 3 ocurrencias: 1 definicion + 2 call sites (boton inline y reply-ok fallback)
    const uses = webhookSrc.match(/buildCreatedMsg\(ref, (resultado\.)?created, (resultado\.)?failed\)/g) || [];
    expect(uses.length).toBe(3);
  });
});

describe("FEAT-65: excedente en 1 tap", () => {
  it("intent consulta_excedente definido y enrutado", () => {
    expect(webhookSrc).toMatch(/"consulta_excedente"/);
    expect(webhookSrc).toMatch(/accion === "consulta_excedente"/);
  });

  it("disponible = plan - pedidos, solo positivos, texto en <code> copiable", () => {
    expect(webhookSrc).toMatch(/uds - \(pedidoPorProducto\[nombre\] \|\| 0\)/);
    expect(webhookSrc).toMatch(/\.filter\(p => p\.disponible > 0\)/);
    expect(webhookSrc).toMatch(/<code>\$\{anuncio\}<\/code>/);
  });

  it("el encabezado del anuncio depende de la fecha (review P2: no decir 'Hoy' para mañana)", () => {
    expect(webhookSrc).toMatch(/¡Hoy en Vynia nos queda disponible!/);
    expect(webhookSrc).toMatch(/¡Mañana en Vynia tendremos disponible!/);
    expect(webhookSrc).toMatch(/fecha === hoyISO/);
  });

  it("querySurplusFecha usa BD Planificacion con Unidades SIN espacio trailing (schema distinto a Registros)", () => {
    expect(queriesSrc).toMatch(/DB_PLANIFICACION/);
    expect(queriesSrc).toMatch(/properties\["Unidades"\]\?\.number/);
  });
});

describe("anomalias 0€ en brief matinal", () => {
  it("detecta pedidos a 0€ de hoy y mañana", () => {
    expect(briefSrc).toMatch(/Pedidos a 0€/);
    expect(briefSrc).toMatch(/queryPedidosFecha\(addDays\(hoy, 1\)\)/);
  });
});
