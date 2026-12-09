import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { seenBefore, IDEM_TTL_MS } from "../api/_idempotency.js";

const here = dirname(fileURLToPath(import.meta.url));
const webhookSrc = readFileSync(join(here, "..", "api", "telegram-webhook.js"), "utf8");

describe("seenBefore — dedup warm (Fase 3, funcion real importada)", () => {
  it("primera vez false (registra); repeticion dentro del TTL true", () => {
    const m = new Map();
    expect(seenBefore(m, "update-1")).toBe(false); // 1ª: procesar
    expect(seenBefore(m, "update-1")).toBe(true);  // reintento: cortar
    expect(seenBefore(m, "update-1")).toBe(true);  // sigue cortado
  });

  it("claves distintas no se pisan", () => {
    const m = new Map();
    expect(seenBefore(m, "a")).toBe(false);
    expect(seenBefore(m, "b")).toBe(false);
    expect(seenBefore(m, "a")).toBe(true);
  });

  it("tras expirar el TTL, la clave vuelve a procesarse", () => {
    const m = new Map();
    expect(seenBefore(m, "x", 50)).toBe(false);
    m.set("x", Date.now() - 100); // simular que paso el TTL de 50ms
    expect(seenBefore(m, "x", 50)).toBe(false); // re-procesa (y re-registra)
  });

  it("key null/undefined nunca deduplica (no rompe si falta update_id)", () => {
    const m = new Map();
    expect(seenBefore(m, null)).toBe(false);
    expect(seenBefore(m, undefined)).toBe(false);
    expect(m.size).toBe(0);
  });

  it("poda perezosa: no crece sin limite (>200 purga expiradas)", () => {
    const m = new Map();
    for (let i = 0; i < 205; i++) m.set(`old-${i}`, Date.now() - IDEM_TTL_MS - 1000); // todas expiradas
    seenBefore(m, "trigger-prune"); // >200 → purga
    expect(m.size).toBeLessThan(205);
  });
});

describe("Idempotencia — cableado en el webhook (contrato)", () => {
  it("capa 1: dedup de update_id antes de procesar", () => {
    expect(webhookSrc).toMatch(/import \{ seenBefore \} from "\.\/_idempotency\.js"/);
    expect(webhookSrc).toMatch(/seenBefore\(_seenUpdates, req\.body\?\.update_id\)/);
    expect(webhookSrc).toMatch(/duplicate: true/);
  });

  it("capa 2: dedup por refHash en AMBOS caminos de confirmacion (boton y reply-ok)", () => {
    const uses = webhookSrc.match(/seenBefore\(_createdRefs, refKey\)/g) || [];
    expect(uses.length).toBe(2); // callback ✅/okfill + fallback reply "ok"
  });

  it("FIX P2 (review): libera el refHash si crearPedidoNotion LANZA (reintento posible)", () => {
    const deletes = webhookSrc.match(/_createdRefs\.delete\(refKey\)/g) || [];
    expect(deletes.length).toBe(2); // ambos call sites, en el catch
    // el patron es try { crear } catch { delete; throw }
    expect(webhookSrc).toMatch(/catch \(e\) \{\s*_createdRefs\.delete\(refKey\);\s*throw e;/);
  });
});

describe("Ref oculto y okfill (v2.33 — contratos)", () => {
  it("el ref viaja en un enlace oculto (entities), no visible en el texto", () => {
    expect(webhookSrc).toMatch(/function refHiddenLink/);
    expect(webhookSrc).toMatch(/const REF_URL = "https:\/\/pedidos\.example\.com\/r\/"/);
    // el resumen de confirmacion usa el enlace oculto, NO la linea ref: visible
    expect(webhookSrc).toMatch(/refHiddenLink\(ref\)/);
    expect(webhookSrc).not.toMatch(/`\$\{REF_PREFIX\}\$\{encodeRef\(ref\)\}`/);
  });

  it("decodeRefFromMessage lee de entities (text_link) con fallback al texto viejo", () => {
    expect(webhookSrc).toMatch(/function decodeRefFromMessage/);
    expect(webhookSrc).toMatch(/e\.type === "text_link"/);
    expect(webhookSrc).toMatch(/e\.url\.startsWith\(REF_URL\)/);
    expect(webhookSrc).toMatch(/return decodeRefFromText\(message\?\.text\)/); // fallback
  });

  it("okfill: boton extra 'Confirmar + guardar tel' solo si existe sin telefono", () => {
    expect(webhookSrc).toMatch(/callback_data: "okfill"/);
    expect(webhookSrc).toMatch(/data === "ok" \|\| data === "okfill"/);
    expect(webhookSrc).toMatch(/fillPhone: data === "okfill"/);
    expect(webhookSrc).toMatch(/SIN teléfono guardado/);
  });

  it("la confirmacion resuelve el cliente por telefono+nombre (resolveClienteExistente)", () => {
    expect(webhookSrc).toMatch(/resolveClienteExistente\(ref\.cliente, ref\.telefono\)/);
    expect(webhookSrc).toMatch(/cliente NUEVO/);
    expect(webhookSrc).toMatch(/por teléfono/);
  });
});

describe("FIX-57 + FIX-60: facturacion/caja por RANGO = caja SumUp del mostrador", () => {
  it("el intent acepta desde/hasta y facturacion+caja resuelven a la caja SumUp (dia o rango)", () => {
    // el prompt pide desde+hasta para periodos
    expect(webhookSrc).toMatch(/"desde":"YYYY-MM-DD o null","hasta":"YYYY-MM-DD o null"/);
    expect(webhookSrc).toMatch(/RANGOS: cuando la facturacion sea de un PERIODO/);
    // facturacion y caja comparten handler → caja del mostrador (SumUp)
    expect(webhookSrc).toMatch(/intent\.accion === "consulta_facturacion" \|\| intent\.accion === "consulta_caja"/);
    expect(webhookSrc).toMatch(/cajaSumUpRango\(intent\.desde, intent\.hasta\)/); // periodo
    expect(webhookSrc).toMatch(/cajaSumUp\(fecha\)/);                              // un dia
    // FIX-60: la facturacion ya NO cuenta encargos de Notion
    expect(webhookSrc).not.toMatch(/Facturación del \$\{fecha\}/);
    expect(webhookSrc).not.toMatch(/queryPedidosRango\(intent\.desde, intent\.hasta\)/);
  });
});

describe("FIX-62: captura de WhatsApp sin nombre → cliente por teléfono", () => {
  it("el prompt instruye extraer el teléfono de la CABECERA de la captura", () => {
    expect(webhookSrc).toMatch(/CAPTURAS DE WHATSAPP/);
    expect(webhookSrc).toMatch(/CABECERA/);
    expect(webhookSrc).toMatch(/con el telefono basta/);
  });
  it("handleCrearPedidoIntent resuelve el cliente por teléfono cuando falta el nombre", () => {
    // FIX-63: sin gate de lineasOk — el lookup corre aunque los productos no matcheen
    expect(webhookSrc).toMatch(/if \(!intent\.cliente && intent\.telefono\)/);
    expect(webhookSrc).toMatch(/queryClienteByTelefono\(intent\.telefono\)/);
    expect(webhookSrc).toMatch(/import \{[\s\S]*queryClienteByTelefono[\s\S]*\} from "\.\/_queries\.js"/);
  });
});
