import { describe, it, expect } from "vitest";
import { parseIntentJSON } from "../api/telegram-webhook.js";

// Bug real (2026-07-06): el clasificador hacía JSON.parse crudo de la respuesta
// del modelo; cuando Haiku respondía en prosa ("Entiendo, …") reventaba con
// "Unexpected token 'E'" y el error crudo llegaba a Elena.
describe("parseIntentJSON — robusto ante prosa del modelo", () => {
  it("parsea JSON puro", () => {
    expect(parseIntentJSON('{"accion":"consulta_pedidos","fecha":"2026-07-06"}'))
      .toMatchObject({ accion: "consulta_pedidos", fecha: "2026-07-06" });
  });

  it("extrae el JSON embebido en prosa (no revienta)", () => {
    const raw = 'Entiendo, apunto el pedido. {"accion":"crear_pedido","cliente":"Ana"}';
    expect(parseIntentJSON(raw)).toMatchObject({ accion: "crear_pedido", cliente: "Ana" });
  });

  it("quita fences de markdown ```json ... ```", () => {
    // classifyIntent ya quita los fences; parseIntentJSON tolera restos
    expect(parseIntentJSON('{"accion":"ayuda"}')).toEqual({ accion: "ayuda" });
  });

  it("prosa PURA sin JSON → fallback {accion:'otro'} (NO lanza)", () => {
    expect(parseIntentJSON("Entiendo, ¿me repites el pedido con el cliente?")).toEqual({ accion: "otro" });
  });

  it("vacío / null → {accion:'otro'}", () => {
    expect(parseIntentJSON("")).toEqual({ accion: "otro" });
    expect(parseIntentJSON(null)).toEqual({ accion: "otro" });
    expect(parseIntentJSON(undefined)).toEqual({ accion: "otro" });
  });

  it("objeto sin 'accion' → {accion:'otro'}", () => {
    expect(parseIntentJSON('{"cliente":"Ana"}')).toEqual({ accion: "otro" });
  });
});
